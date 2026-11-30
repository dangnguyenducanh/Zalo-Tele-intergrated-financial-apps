# T74: the agent suggests one of the user's own categories and remembers what the user confirmed (docs/02 §2.11.4 "Category suggestion", docs/03 §3.7 `agentMemory` and
# `agentCategoryVectors`, docs/04 §4.11 "Agent service API" and "Receipts and categories", docs/07 §7.9.2 *categorizer choice*, *re-embedding* and §7.9.3 *memory write*).
# POST /v1/categorize ranks the user's expense categories by embedding and asks the model only for a near tie; an A7 tap arrives as a `trigger: event` turn whose skill `ghi_nho`
# runs `remember`. A real mongod with auth holds the rows, the real ChatModel runs against fake_vllm.FakeVllm (no GPU, no socket), and the embedder places chosen texts at chosen cosines.
import json
import logging
import math
import secrets
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient

from agent import prompts
from agent.embedder import DIMENSIONS, FakeEmbedder
from agent.graph import load_context, new_state
from agent.schemas import TurnRequest
from agent.skills import FOLDER, load_skills, read_skill
from agent.tools import default_registry
from agent.tools.suggest_category import category_text, sha
from agent.turn_queue import TurnQueue
from fake_vllm import MODEL, FakeVllm
from turn_helpers import NOW, ask, make_user, turn_body

NOTE = 'cafe với bạn'
KEYWORDS = {'Ăn uống': ['pho', 'cafe'], 'Đi lại': ['grab'], 'Mua sắm': ['shopee'], 'Giải trí': ['phim']}
EVENT_STEPS = ['ingress', 'load_context', 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
ANSWER = {'categoryId', 'score', 'method', 'alternatives'}


def placed_at(base, cosine, other='another direction'):
    """A unit vector whose cosine with the unit vector `base` is `cosine` (to the float's last digits): `base` and a part of a vector perpendicular to it."""
    side = FakeEmbedder._vector(other)
    dot = sum(a * b for a, b in zip(side, base))
    perpendicular = [s - dot * b for s, b in zip(side, base)]
    length = math.sqrt(sum(x * x for x in perpendicular))
    return [cosine * b + math.sqrt(1 - cosine ** 2) * p / length for b, p in zip(base, perpendicular)]


class Placed(FakeEmbedder):
    """The fake embedder with chosen texts placed at chosen vectors; every other text has the fake's own vector. `calls` are the lists of texts it was asked to embed."""

    def __init__(self, placed=None):
        super().__init__()
        self.placed = dict(placed or {})

    def encode(self, texts):
        self.calls.append(list(texts))
        return [self.placed[text] if text in self.placed else self._vector(text) for text in texts]


def category(db, user, name, keywords=(), **fields):
    return db['categories'].insert_one({'userId': user, 'type': 'expense', 'names': {'vi': name, 'en': name}, 'keywords': list(keywords), 'deletedAt': None, **fields}).inserted_id


def make_categories(db, user, **extra):
    return {name: category(db, user, name, words) for name, words in KEYWORDS.items()} | extra


def text_of(name, keywords):
    return category_text({'names': {'vi': name}, 'keywords': list(keywords)})


@pytest.fixture
def desk(turn_app, world, auth):
    """A user with four expense categories, a fallback, an income category and a deleted one (none of the last three may ever be suggested), an app on the fake vLLM and a clock a test can move."""
    user = make_user(world)
    ids = make_categories(world, user, **{'Khác': category(world, user, 'Khác', isFallback=True), 'Lương': category(world, user, 'Lương', ['luong'], type='income'),
                                          'Cũ': category(world, user, 'Cũ', ['cu'], deletedAt=NOW)})
    desk = SimpleNamespace(user=user, ids=ids, vllm=FakeVllm(), auth=auth, world=world, make=turn_app, clock={'now': NOW}, texts={name: text_of(name, words) for name, words in KEYWORDS.items()})
    desk.vllm.script['category'] = lambda body: pytest.fail('the model was asked')
    return desk


def start(desk, scores=None, note=NOTE, **overrides):
    """The app, with the note embedded at `note`'s own vector and each named category's text placed at that cosine with it; sets desk.client and desk.embedder."""
    base = FakeEmbedder._vector(note)
    desk.embedder = Placed({note: base} | {desk.texts[name]: placed_at(base, cosine) for name, cosine in (scores or {}).items()})
    desk.client = TestClient(desk.make(embedder=desk.embedder, chat_model=desk.vllm.chat_model(), now=lambda: desk.clock['now'], **overrides))
    return desk


def categorize(desk, note=NOTE, user=None, **fields):
    """POST /v1/categorize. Another note is placed at NOTE's own vector, so the scores `start` set are the scores of every note a test sends (unless it places the note itself)."""
    desk.embedder.placed.setdefault(' '.join(note.split()), FakeEmbedder._vector(NOTE))
    return desk.client.post('/v1/categorize', json={'userId': str(user or desk.user), 'note': note, 'allowLlm': True} | fields, headers=desk.auth)


def said(response):
    assert response.status_code == 200, response.text
    return response.json()


def id_of(desk, name):
    return str(desk.ids[name])


def rows_of(agent_db, collection, user):
    return list(agent_db[collection].find({'userId': user}))


# ---- TC-F14-300: the choice by embedding ----

SCORES = {'Ăn uống': 0.80, 'Đi lại': 0.50, 'Mua sắm': 0.30, 'Giải trí': 0.10}


def test_the_nearest_of_the_users_own_expense_categories_wins_by_embedding_with_no_model_call(desk, world, agent_db):
    """TC-F14-300 With one category clearly nearest the answer is its id, its score, `embedding` and the next two as alternatives, from a model that is never asked, and a fallback, an income and a deleted category are never suggested even when a stored vector puts them first"""
    start(desk, SCORES)
    asked = len(desk.embedder.calls)
    perfect = FakeEmbedder._vector(NOTE)
    for name in ('Khác', 'Lương', 'Cũ'):  # a vector that would win, for the three that must never be suggested
        world['agentCategoryVectors'].insert_one({'userId': desk.user, 'categoryId': desk.ids[name], 'embedding': perfect, 'embedHash': 'x'})
    body = said(categorize(desk))
    assert set(body) == ANSWER and body['method'] == 'embedding'
    assert (body['categoryId'], body['score']) == (id_of(desk, 'Ăn uống'), 0.8)
    assert body['alternatives'] == [{'categoryId': id_of(desk, 'Đi lại'), 'score': 0.5}, {'categoryId': id_of(desk, 'Mua sắm'), 'score': 0.3}]
    assert desk.vllm.requests == [] and desk.vllm.checks == 0  # not even a health check: nothing was close
    [row] = rows_of(agent_db, 'agentTurns', desk.user)
    assert (row['trigger'], row['route'], row['guard'], row['model'], row['promptTokens'], row['answer']) == ('event', 'rules', 'pass', None, 0, id_of(desk, 'Ăn uống'))
    assert row['steps'] == ['nearest_category', 'save_turn'] and [(call['tool'], call['ok']) for call in row['toolCalls']] == [('suggest_category', True)]
    assert row['question'] == NOTE and row['skill'] is None and row['toolCalls'][0]['args']['note'] == NOTE
    assert not any(word in text for call in desk.embedder.calls[asked:] for text in call for word in ('Khác', 'Lương', 'Cũ'))  # their texts were never embedded


def test_a_tie_with_allow_llm_false_keeps_the_embedding_winner_and_asks_nobody(desk, agent_db):
    """TC-F14-300 Two categories 0.03 apart with allowLlm false: the embedding winner with method embedding, no model call and no health check; the alternatives are the next two"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.77, 'Mua sắm': 0.30, 'Giải trí': 0.10})
    body = said(categorize(desk, allowLlm=False))
    assert (body['categoryId'], body['method']) == (id_of(desk, 'Ăn uống'), 'embedding') and [a['categoryId'] for a in body['alternatives']] == [id_of(desk, 'Đi lại'), id_of(desk, 'Mua sắm')]
    assert desk.vllm.requests == [] and desk.vllm.checks == 0 and rows_of(agent_db, 'agentTurns', desk.user)[0]['steps'] == ['nearest_category', 'save_turn']


@pytest.mark.parametrize('closed', ['user switch off', 'vllm down', 'model not served'])
def test_a_closed_model_gate_leaves_the_embedding_winner_and_makes_no_chat_completion(desk, world, closed):
    """TC-F14-300 With a tie and allowLlm true, the user's "Trợ lý" switch off, vLLM down or not serving the model each leave the embedding winner and make no chat completion (the switch off not even a health check)"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.77})
    if closed == 'user switch off':
        world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': False}})
    desk.vllm.up = closed != 'vllm down'
    desk.vllm.listed = [] if closed == 'model not served' else [MODEL]
    body = said(categorize(desk))
    assert (body['categoryId'], body['method']) == (id_of(desk, 'Ăn uống'), 'embedding') and desk.vllm.requests == []
    assert desk.vllm.checks == (0 if closed == 'user switch off' else 1 if closed == 'model not served' else 0)


def test_a_category_has_no_say_when_nothing_is_there_to_compare(desk, agent_db):
    """TC-F14-300 A note of spaces, and a user with no expense category to suggest, answer categoryId null, score null and no alternatives, with the embedder asked for nothing"""
    start(desk, SCORES)
    asked = len(desk.embedder.calls)
    blank = said(categorize(desk, note='  \t '))
    assert blank == {'categoryId': None, 'score': None, 'method': 'embedding', 'alternatives': []} and len(desk.embedder.calls) == asked
    lonely = make_user(desk.world, email='lonely@example.com')
    category(desk.world, lonely, 'Khác', isFallback=True)
    category(desk.world, lonely, 'Lương', type='income')
    assert said(categorize(desk, user=lonely)) == blank and len(desk.embedder.calls) == asked
    assert len(rows_of(agent_db, 'agentTurns', desk.user)) == 1 and rows_of(agent_db, 'agentTurns', desk.user)[0]['answer'] == 'none'


def test_the_note_the_merchant_and_the_first_items_are_one_text_and_the_merchant_is_not_repeated(desk):
    """TC-F14-300 The text embedded is the note, then the merchant when the note does not already say it, then the first five item names, cleaned to one line of at most 500 characters"""
    start(desk, SCORES)
    categorize(desk, note='Highlands  Coffee', merchant='highlands coffee', items=[f'món {n}' for n in range(8)], allowLlm=False)
    assert desk.embedder.calls[-1][0] == 'Highlands Coffee món 0 món 1 món 2 món 3 món 4'
    categorize(desk, note='ăn tối', merchant='Quán Ngon\t', allowLlm=False)
    assert desk.embedder.calls[-1][0] == 'ăn tối Quán Ngon'
    categorize(desk, note='x' * 500, items=['y' * 100], allowLlm=False)
    assert len(desk.embedder.calls[-1][0]) == 500


# ---- TC-F14-301: the model picks among the user's own categories ----

def second_of(desk, name='Đi lại'):
    return {'categoryId': id_of(desk, name)}


def test_a_near_tie_asks_the_model_once_with_an_enum_of_only_this_users_category_ids(desk, world, agent_db):
    """TC-F14-301 Top two 0.05 apart (exactly) with allowLlm true: one guided-JSON call whose enum is this user's expense category ids and none (not the fallback, the income or the deleted one, not another user's), temperature 0.2, non-thinking, the real prompt, the note through the serializer; its pick is the answer with method llm and the other two of the top three as alternatives"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.75, 'Mua sắm': 0.30, 'Giải trí': 0.10}, note='cafe với bạn, mail an@example.com')
    other = make_user(world, email='b@example.com')
    foreign = make_categories(world, other)['Ăn uống']
    desk.vllm.script['category'] = second_of(desk)
    body = said(categorize(desk, note='cafe với bạn, mail an@example.com'))
    assert (body['categoryId'], body['method'], body['score']) == (id_of(desk, 'Đi lại'), 'llm', 0.75)
    assert [a['categoryId'] for a in body['alternatives']] == [id_of(desk, 'Ăn uống'), id_of(desk, 'Mua sắm')]
    [request] = desk.vllm.requests
    schema = request['response_format']['json_schema']['schema']
    assert request['response_format']['json_schema']['name'] == 'category' and request['temperature'] == 0.2 and request['max_tokens'] == 512
    assert request['chat_template_kwargs'] == {'enable_thinking': False}
    assert sorted(schema['properties']['categoryId']['enum']) == sorted([id_of(desk, name) for name in KEYWORDS] + ['none']) and str(foreign) not in json.dumps(schema)
    system, user = request['messages']
    assert system['content'] == prompts.load('llm_choose') and json.loads(user['content'])['question'] == 'cafe với bạn, mail •••'
    assert [row['name'] for row in json.loads(user['content'])['categories']] == ['Ăn uống', 'Đi lại', 'Mua sắm', 'Giải trí']  # nearest first
    assert 'an@example.com' not in desk.vllm.prompts and str(desk.user) not in desk.vllm.prompts
    [row] = rows_of(agent_db, 'agentTurns', desk.user)
    assert (row['trigger'], row['route'], row['model'], row['promptTokens'], row['completionTokens'], row['answer']) == ('event', 'agent', MODEL, 120, 18, id_of(desk, 'Đi lại'))
    assert row['steps'] == ['nearest_category', 'llm_choose', 'save_turn']


@pytest.mark.parametrize('gap,asked', [(0.05, 1), (0.04, 1), (0.06, 0), (0.30, 0)])
def test_the_model_is_asked_when_the_top_two_are_within_five_hundredths_and_not_before(desk, gap, asked):
    """TC-F14-301 A gap of 0.05 or less between the top two scores asks the model, a gap of 0.06 or more does not"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': round(0.80 - gap, 2), 'Mua sắm': 0.30})
    desk.vllm.script['category'] = {'categoryId': id_of(desk, 'Ăn uống')}
    said(categorize(desk))
    assert len(desk.vllm.requests) == asked


def test_none_is_an_answer_and_means_no_suggestion(desk):
    """TC-F14-301 The model answering none gives categoryId null, score null, method llm and the top two as alternatives"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.78, 'Mua sắm': 0.30})
    desk.vllm.script['category'] = {'categoryId': 'none'}
    body = said(categorize(desk))
    assert (body['categoryId'], body['score'], body['method']) == (None, None, 'llm')
    assert [a['categoryId'] for a in body['alternatives']] == [id_of(desk, 'Ăn uống'), id_of(desk, 'Đi lại')]


@pytest.mark.parametrize('how', ['timeout', 'status', 'not_json', 'cut', 'wrong_shape', 'another users id', 'unknown id', 'extra field'])
def test_a_model_that_fails_or_answers_outside_its_enum_leaves_the_embedding_winner(desk, world, how):
    """TC-F14-301 A timeout, an error status, text that is not JSON, a reply cut at the token limit, JSON of another shape, another user's category id, an id that does not exist and an extra field each leave the embedding winner, method embedding"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.78, 'Mua sắm': 0.30})
    foreign = make_categories(world, make_user(world, email='b@example.com'))['Giải trí']
    desk.vllm.script['category'] = {'another users id': {'categoryId': str(foreign)}, 'unknown id': {'categoryId': str(ObjectId())},
                                    'extra field': {'categoryId': id_of(desk, 'Đi lại'), 'userId': str(desk.user)}}.get(how, second_of(desk))
    desk.vllm.fail = how if how in ('timeout', 'status', 'not_json', 'cut', 'wrong_shape') else None
    body = said(categorize(desk))
    assert (body['categoryId'], body['method']) == (id_of(desk, 'Ăn uống'), 'embedding') and len(desk.vllm.requests) == 1
    assert body['alternatives'][0]['categoryId'] == id_of(desk, 'Đi lại')


# ---- TC-F14-302: the vectors, the text they are made of and the hints ----

def test_each_category_is_embedded_once_and_again_only_when_its_text_changes(desk, world, agent_db):
    """TC-F14-302 The first suggestion stores one vector per candidate category (1024 numbers, embedHash = SHA-256 of "name (name without accents): keywords"), the second embeds only the note, a changed keyword list or name re-embeds that category alone, and a deleted category gets none"""
    start(desk, SCORES)
    categorize(desk)
    assert desk.embedder.calls[-1][0] == NOTE and sorted(desk.embedder.calls[-1][1:]) == sorted(desk.texts.values())
    assert desk.texts['Ăn uống'] == 'Ăn uống (an uong): pho, cafe'
    before = {row['categoryId']: row for row in agent_db['agentCategoryVectors'].find({'userId': desk.user})}
    assert set(before) == {desk.ids[name] for name in KEYWORDS} and all(len(row['embedding']) == DIMENSIONS for row in before.values())
    assert {desk.ids[name]: sha(text) for name, text in desk.texts.items()} == {key: row['embedHash'] for key, row in before.items()}
    categorize(desk)
    assert desk.embedder.calls[-1] == [NOTE]
    world['categories'].update_one({'_id': desk.ids['Đi lại']}, {'$push': {'keywords': 'taxi'}})
    categorize(desk)
    assert desk.embedder.calls[-1] == [NOTE, 'Đi lại (di lai): grab, taxi']
    world['categories'].update_one({'_id': desk.ids['Mua sắm']}, {'$set': {'names.vi': 'Sắm sửa'}})
    categorize(desk)
    assert desk.embedder.calls[-1] == [NOTE, 'Sắm sửa (sam sua): shopee']
    after = {row['categoryId']: row for row in agent_db['agentCategoryVectors'].find({'userId': desk.user})}
    changed = {key for key in after if after[key]['embedHash'] != before[key]['embedHash']}
    assert changed == {desk.ids['Đi lại'], desk.ids['Mua sắm']} and all(after[key]['embedding'] == before[key]['embedding'] for key in after if key not in changed)
    world['categories'].update_one({'_id': desk.ids['Giải trí']}, {'$set': {'deletedAt': NOW}})
    body = said(categorize(desk))
    assert desk.embedder.calls[-1] == [NOTE] and id_of(desk, 'Giải trí') not in json.dumps(body)


def hint(world, user, text, vector, category, **fields):
    return world['agentMemory'].insert_one({'userId': user, 'text': text, 'kind': 'category_hint', 'source': 'a7_tap', 'categoryId': category, 'embedding': vector, 'embedHash': sha(text),
                                            'createdAt': NOW - timedelta(days=1), 'lastUsedAt': None, **fields}).inserted_id


def test_a_confirmed_hint_can_beat_a_categorys_vector_and_only_a_live_hint_of_this_user_counts(desk, world, agent_db):
    """TC-F14-302 A hint nearer than every category's vector sets its category's score and gets lastUsedAt; a weaker hint, a hint on a category outside the top three, another user's hint, a hint of a deleted, fallback or income category, a hint of another kind and one with no vector change nothing"""
    start(desk, SCORES)
    note = FakeEmbedder._vector(NOTE)
    other = make_user(world, email='b@example.com')
    strong = hint(world, desk.user, 'cafe → Đi lại', placed_at(note, 0.90), desk.ids['Đi lại'])
    weak = hint(world, desk.user, 'pho → Ăn uống', placed_at(note, 0.40), desk.ids['Ăn uống'])
    low = hint(world, desk.user, 'phim → Giải trí', placed_at(note, 0.20), desk.ids['Giải trí'])  # beats its category's 0.10, still the fourth place
    ignored = [hint(world, other, 'cafe → Khác', note, desk.ids['Giải trí']), hint(world, desk.user, 'cafe → Cũ', note, desk.ids['Cũ']), hint(world, desk.user, 'cafe → Khác', note, desk.ids['Khác']),
               hint(world, desk.user, 'cafe → Lương', note, desk.ids['Lương']), hint(world, desk.user, 'cafe alias', note, desk.ids['Mua sắm'], kind='alias'),
               hint(world, desk.user, 'cafe → none', None, desk.ids['Mua sắm'])]
    body = said(categorize(desk))
    assert (body['categoryId'], body['score'], body['method']) == (id_of(desk, 'Đi lại'), 0.9, 'embedding')
    assert [(a['categoryId'], a['score']) for a in body['alternatives']] == [(id_of(desk, 'Ăn uống'), 0.8), (id_of(desk, 'Mua sắm'), 0.3)]
    used = {row['_id']: row['lastUsedAt'] for row in agent_db['agentMemory'].find()}
    assert used[strong] == NOW and used[weak] is None and used[low] is None and all(used[one] is None for one in ignored)


# ---- TC-F14-303: remember, the memory write ----

def tap(desk, word='cafe', name='Ăn uống', **fields):
    """A /v1/turn event as Express sends it after an A7 tap."""
    body = {'trigger': 'event', 'userId': str(desk.user), 'channel': 'telegram', 'threadKey': 'chat-1', 'requestId': 'tap-' + secrets.token_hex(4), 'language': 'vi', 'today': '2026-11-25',
            'event': {'kind': 'category_tap', 'word': word, 'categoryId': str(desk.ids.get(name) or ObjectId())}} | fields
    return desk.client.post('/v1/turn', json=body, headers=desk.auth)


def test_a_confirmed_tap_stores_one_fact_with_its_embedding_and_a_repeat_updates_it(desk, agent_db):
    """TC-F14-303 An A7 tap event stores one agentMemory row "word → category" (word lower-cased, category as the user sees it) with kind, source, categoryId, its embedding and hash, createdAt and lastUsedAt; the same tap again updates that row without embedding it again; another category for the word is a second row"""
    start(desk, SCORES)
    text = 'cafe → Ăn uống'
    body = said(tap(desk, word=' Cafe '))
    assert body['text'] == '' and body['route'] == 'rules' and body['facts'] == [] and body['followups'] == [] and 'action' not in body and 'card' not in body and body['steps'] == EVENT_STEPS
    [row] = rows_of(agent_db, 'agentMemory', desk.user)
    assert {key: row[key] for key in row if key != '_id'} == {'userId': desk.user, 'text': text, 'kind': 'category_hint', 'source': 'a7_tap', 'categoryId': desk.ids['Ăn uống'],
                                                           'embedding': FakeEmbedder._vector(text), 'embedHash': sha(text), 'createdAt': NOW, 'lastUsedAt': NOW}
    assert desk.embedder.calls[-1] == [text]
    desk.clock['now'] = NOW + timedelta(hours=2)
    asked = len(desk.embedder.calls)
    said(tap(desk, word='cafe'))
    [again] = rows_of(agent_db, 'agentMemory', desk.user)
    assert again['_id'] == row['_id'] and again['createdAt'] == NOW and again['lastUsedAt'] == NOW + timedelta(hours=2) and len(desk.embedder.calls) == asked
    said(tap(desk, word='cafe', name='Đi lại'))
    assert sorted(one['text'] for one in rows_of(agent_db, 'agentMemory', desk.user)) == ['cafe → Ăn uống', 'cafe → Đi lại']


def test_a_stored_hint_is_what_the_next_suggestion_and_recall_memory_find(desk, agent_db):
    """TC-F14-303 After the tap the same note is suggested that category although its vector is far; recall_memory then finds the row for a question at cosine 0.7 of its text and sets its lastUsedAt"""
    start(desk, {'Ăn uống': 0.30, 'Đi lại': 0.50, 'Mua sắm': 0.20, 'Giải trí': 0.10})
    assert said(categorize(desk))['categoryId'] == id_of(desk, 'Đi lại')
    text = 'cafe → Ăn uống'
    desk.embedder.placed[text] = placed_at(FakeEmbedder._vector(NOTE), 0.95)  # the stored fact: the note's own words next to "Ăn uống"
    said(tap(desk))
    body = said(categorize(desk))
    assert (body['categoryId'], body['score']) == (id_of(desk, 'Ăn uống'), 0.95)
    question = 'cà phê hôm nay thế nào'
    desk.embedder.placed[question] = placed_at(desk.embedder.placed[text], 0.7)
    desk.clock['now'] = NOW + timedelta(hours=3)
    ask(desk.client, desk.auth, desk.user, text=question, requestId='q-1')
    assert agent_db['agentMemory'].find_one({'userId': desk.user})['lastUsedAt'] == NOW + timedelta(hours=3)


def seed_memory(world, user, count):
    """`count` rows for the user: the first half never used (the oldest first), the second half used (the longest ago first), named w0, w1, ..."""
    world['agentMemory'].insert_many([{'userId': user, 'text': f'w{n} → Ăn uống', 'kind': 'category_hint', 'source': 'a7_tap', 'embedding': None, 'embedHash': 'x',
                                       'createdAt': NOW - timedelta(days=30, minutes=count - n), 'lastUsedAt': None if n < count // 2 else NOW - timedelta(days=1, minutes=count - n)} for n in range(count)])


def test_at_two_hundred_rows_the_oldest_unused_goes_first_and_the_new_row_stays(desk, world, agent_db):
    """TC-F14-303 With 200 rows a 201st leaves 200: the never-used row made longest ago is the one dropped, and when every row has been used it is the one used longest ago; the new row stays, and another user's rows are untouched"""
    start(desk, SCORES)
    other = make_user(world, email='b@example.com')
    seed_memory(world, other, 5)
    seed_memory(world, desk.user, 200)
    said(tap(desk, word='mới'))
    texts = {row['text'] for row in rows_of(agent_db, 'agentMemory', desk.user)}
    assert len(texts) == 200 and 'mới → Ăn uống' in texts and 'w0 → Ăn uống' not in texts and {f'w{n} → Ăn uống' for n in range(1, 200)} <= texts
    world['agentMemory'].update_many({'userId': desk.user, 'lastUsedAt': None}, {'$set': {'lastUsedAt': NOW - timedelta(days=100)}})
    world['agentMemory'].update_one({'userId': desk.user, 'text': 'w77 → Ăn uống'}, {'$set': {'lastUsedAt': NOW - timedelta(days=200)}})
    said(tap(desk, word='thêm'))
    texts = {row['text'] for row in rows_of(agent_db, 'agentMemory', desk.user)}
    assert len(texts) == 200 and 'thêm → Ăn uống' in texts and 'mới → Ăn uống' in texts and 'w77 → Ăn uống' not in texts
    assert agent_db['agentMemory'].count_documents({'userId': other}) == 5


def test_a_tap_naming_a_category_that_is_not_the_users_own_live_expense_one_stores_nothing(desk, world, agent_db):
    """TC-F14-303 A category of another user, a deleted one, the fallback, an income category, an id that does not exist and a word of only spaces each store nothing; the turn answers 200 with no text and its tool call says it failed"""
    start(desk, SCORES)
    foreign = make_categories(world, make_user(world, email='b@example.com'))['Ăn uống']
    desk.ids['theirs'] = foreign
    for name, word, error in [('theirs', 'cafe', 'NotYours'), ('Cũ', 'cafe', 'NotYours'), ('Khác', 'cafe', 'NotYours'), ('Lương', 'cafe', 'NotYours'), ('nowhere', 'cafe', 'NotYours'), ('Ăn uống', ' ', 'ValueError')]:
        body = said(tap(desk, word=word, name=name))
        assert body['text'] == '', name
        row = agent_db['agentTurns'].find({'userId': desk.user, 'trigger': 'event'}).sort('_id', -1)[0]
        assert [(call['tool'], call['ok'], call.get('error')) for call in row['toolCalls']] == [('remember', False, error)], name
    assert agent_db['agentMemory'].count_documents({}) == 0


# ---- TC-F14-304: the tools and the skill ----

def test_the_two_tools_are_registered_with_their_side_effects_and_are_never_the_models(desk, agent_db):
    """TC-F14-304 suggest_category (read) and remember (write_agent) are in the registry and synced to agentTools with an embedding and their schema without userId; no agent-mode skill lists either, so the model never sees them; ghi_nho is the only skill that runs remember, a pipeline skill no question finds, with no follow-ups"""
    start(desk)
    registry, skills = default_registry(), load_skills(default_registry())
    assert (registry.tools['suggest_category'].side_effect, registry.tools['remember'].side_effect) == ('read', 'write_agent')
    rows = {row['name']: row for row in agent_db['agentTools'].find()}
    assert (rows['suggest_category']['sideEffect'], rows['remember']['sideEffect']) == ('read', 'write_agent') and all(len(rows[name]['embedding']) == DIMENSIONS for name in ('suggest_category', 'remember'))
    assert set(rows['suggest_category']['parameters']['properties']) == {'note', 'merchant', 'items'} and set(rows['remember']['parameters']['properties']) == {'word', 'categoryId'}
    assert rows['remember']['collections'] == ['agentMemory', 'categories'] and rows['suggest_category']['collections'] == ['categories', 'agentCategoryVectors', 'agentMemory']
    assert [code for code, skill in skills.items() if any(tool.name == 'remember' for tool in skill.tools)] == ['ghi_nho']
    assert not any(tool.name in ('remember', 'suggest_category') for skill in skills.values() if skill.mode == 'agent' for tool in skill.tools)
    ghi = skills['ghi_nho']
    assert (ghi.mode, ghi.searchable, ghi.enabled, ghi.followups, [tool.name for tool in ghi.tools]) == ('pipeline', False, True, [], ['remember'])
    assert ghi.templates['vi']['answer'] and ghi.templates['en']['sources']


def test_no_question_and_no_command_reaches_ghi_nho(desk, agent_db):
    """TC-F14-304 Asking for the skill by its words is not routed to it, and a chat turn that names it as a command runs no tool and writes nothing: only an event runs it"""
    start(desk, SCORES)
    for number, text in enumerate(['ghi nhớ lựa chọn danh mục', 'remember a category choice']):
        ask(desk.client, desk.auth, desk.user, text=text, requestId=f'free-{number}')
        assert agent_db['agentTurns'].find_one({'userId': desk.user, 'requestId': f'free-{number}'})['skill'] != 'ghi_nho'
    ask(desk.client, desk.auth, desk.user, text='', skill='ghi_nho', requestId='named')
    named = agent_db['agentTurns'].find_one({'userId': desk.user, 'requestId': 'named'})
    assert named['skill'] is None and named['toolCalls'] == [] and agent_db['agentMemory'].count_documents({}) == 0


def test_a_skill_file_may_have_no_follow_ups_but_not_one_or_four(tmp_path):
    """TC-F14-304 The skill loader accepts a file with no follow-ups (a skill that never answers a user) and still refuses one chip, four chips and a chip with no English text"""
    source = (FOLDER / 'ghi_nho.yaml').read_text(encoding='utf-8')
    chip = '  - {vi: "Một", en: "One"}\n'
    for chips, ok in [('followups: []\n', True), ('followups:\n' + chip, False), ('followups:\n' + chip * 4, False), ('followups:\n' + chip + '  - {vi: "Hai"}\n', False), ('followups:\n' + chip * 2, True)]:
        path = tmp_path / 'ghi_nho.yaml'
        path.write_text(source.replace('followups: []\n', chips), encoding='utf-8')
        if ok:
            assert read_skill(path, default_registry()).code == 'ghi_nho'
        else:
            with pytest.raises(ValueError, match='followups'):
                read_skill(path, default_registry())


# ---- TC-F14-305: the question cap ----

def test_suggestions_and_events_never_use_up_the_question_cap_or_show_in_the_drawer(desk, world, agent_db):
    """TC-F14-305 Forty suggestions and forty tap events leave the web question cap untouched (the next question is answered, not capped), their rows are trigger event in a thread of their own, and a user already at the cap of 30 still gets suggestions and still has taps remembered"""
    start(desk, SCORES)
    for number in range(40):
        categorize(desk, note=f'ghi chú {number}')
        tap(desk, word=f'w{number}')
    counted = {'userId': desk.user, 'channel': 'web', 'trigger': 'chat', 'command': {'$ne': True}, 'createdAt': {'$gte': NOW - timedelta(days=1)}}
    assert agent_db['agentTurns'].count_documents(counted) == 0 and agent_db['agentTurns'].count_documents({'userId': desk.user, 'trigger': 'event'}) == 80
    assert agent_db['agentTurns'].count_documents({'userId': desk.user, 'channel': 'web', 'threadKey': 'web'}) == 0  # the drawer's thread
    answer = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu', requestId='q-1').json()
    assert answer['route'] == 'rules' and 'Bạn đã dùng hết' not in answer['text']
    desk.world['agentTurns'].insert_many([{'userId': desk.user, 'channel': 'web', 'threadKey': 'web', 'requestId': f'old-{n}', 'trigger': 'chat', 'command': False, 'question': 'q', 'answer': 'a',
                                           'createdAt': NOW} for n in range(30)])
    assert 'Bạn đã dùng hết' in ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu', requestId='q-2').json()['text']  # the cap is real: with 30 asked today the next is refused
    assert said(categorize(desk))['categoryId'] == id_of(desk, 'Ăn uống') and said(tap(desk, word='cuối'))['text'] == ''
    assert agent_db['agentMemory'].count_documents({'userId': desk.user, 'text': 'cuối → Ăn uống'}) == 1


def test_a_suggestion_row_is_in_no_thread_a_question_reads(desk, agent_db):
    """TC-F14-305 A question in the web thread sees nothing of the suggestions made before it: its history is empty"""
    start(desk, SCORES)
    for number in range(3):
        categorize(desk, note=f'ghi chú {number}')
    deps = desk.client.app.state.deps
    state = new_state(TurnRequest(**turn_body(desk.user)), 'x', deps)
    assert load_context(state, deps)['history'] == []


# ---- TC-F14-306: two users ----

def test_two_users_with_the_same_names_never_see_each_others_categories_hints_or_vectors(desk, world, agent_db):
    """TC-F14-306 A second user with the same category names: each suggestion names only the asking user's ids, one user's hint does not move the other's answer, the model's enum and prompt hold only the asking user's ids and names, a tap names only the user's own category, and the vectors are kept per user"""
    start(desk, {'Ăn uống': 0.80, 'Đi lại': 0.78, 'Mua sắm': 0.30})
    other = make_user(world, email='b@example.com')
    theirs = make_categories(world, other, **{'Riêng của B': category(world, other, 'Riêng của B', ['riengb'])})
    world['agentMemory'].insert_one({'userId': other, 'text': 'cafe → Giải trí', 'kind': 'category_hint', 'source': 'a7_tap', 'categoryId': theirs['Giải trí'],
                                     'embedding': FakeEmbedder._vector(NOTE), 'embedHash': 'x', 'createdAt': NOW, 'lastUsedAt': None})
    desk.vllm.script['category'] = {'categoryId': id_of(desk, 'Đi lại')}
    mine = said(categorize(desk))
    assert mine['categoryId'] == id_of(desk, 'Đi lại') and mine['method'] == 'llm'
    for answer in mine['alternatives']:
        assert answer['categoryId'] in {id_of(desk, name) for name in KEYWORDS}
    enum = desk.vllm.requests[0]['response_format']['json_schema']['schema']['properties']['categoryId']['enum']
    assert set(enum) == {id_of(desk, name) for name in KEYWORDS} | {'none'} and 'Riêng của B' not in desk.vllm.prompts and str(theirs['Giải trí']) not in desk.vllm.prompts
    desk.vllm.requests.clear()
    his = said(categorize(desk, user=other))
    assert his['categoryId'] == str(theirs['Giải trí']) and his['score'] == 1.0 and desk.vllm.requests == []  # his own hint, at cosine 1, wins, and he has no tie
    assert not {id_of(desk, name) for name in KEYWORDS} & {his['categoryId'], *(a['categoryId'] for a in his['alternatives'])}
    assert {row['userId'] for row in agent_db['agentCategoryVectors'].find()} == {desk.user, other} and agent_db['agentCategoryVectors'].count_documents({'userId': desk.user}) == 4
    desk.ids['theirs'] = theirs['Ăn uống']
    refused = said(tap(desk, name='theirs'))
    assert refused['text'] == '' and agent_db['agentMemory'].count_documents({'userId': desk.user}) == 0 and agent_db['agentMemory'].count_documents({'userId': other}) == 1


# ---- TC-F14-307: the endpoint ----

def test_the_endpoint_needs_the_secret_a_good_body_and_waits_in_the_turns_queue(desk, agent_db):
    """TC-F14-307 /v1/categorize: no or a wrong bearer is 401; a body missing userId or allowLlm, with an unknown field, a bad id, a note over 500 characters, 21 items or an item over 100 characters is 422 VALIDATION_ERROR naming the field and never the value; a full queue is 503 AGENT_BUSY with nothing written; the queue is the turns' own"""
    start(desk, SCORES, queue=TurnQueue(running=1, waiting=0))
    body = {'userId': str(desk.user), 'note': NOTE, 'allowLlm': True}
    assert desk.client.post('/v1/categorize', json=body).status_code == 401 and desk.client.post('/v1/categorize', json=body, headers={'Authorization': 'Bearer wrong'}).status_code == 401
    bad = [{key: value for key, value in body.items() if key != 'userId'}, {key: value for key, value in body.items() if key != 'allowLlm'}, body | {'colour': 'purple'}, body | {'userId': 'not-an-id'},
           body | {'note': 'x' * 501}, body | {'items': ['a'] * 21}, body | {'items': ['y' * 101]}, body | {'merchant': 'm' * 101}, body | {'allowLlm': 'maybe'}]
    for one in bad:
        response = desk.client.post('/v1/categorize', json=one, headers=desk.auth)
        assert (response.status_code, response.json()['error']['code']) == (422, 'VALIDATION_ERROR'), one
        assert not any(value in response.text for value in ('purple', 'not-an-id', 'x' * 20, 'y' * 20, 'maybe')), one
    assert agent_db['agentTurns'].count_documents({}) == 0
    with desk.client.app.state.queue.slot():  # a turn is running
        busy = categorize(desk)
        assert (busy.status_code, busy.json()['error']['code']) == (503, 'AGENT_BUSY') and agent_db['agentTurns'].count_documents({}) == 0
        assert ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu').status_code == 503
    assert said(categorize(desk))['categoryId'] == id_of(desk, 'Ăn uống') and desk.client.app.state.queue.inside == 0


def test_an_embedder_that_fails_is_503_agent_unavailable_with_no_row_and_the_log_holds_no_note(desk, agent_db, caplog):
    """TC-F14-307 An embedder that raises is 503 AGENT_UNAVAILABLE with no agentTurns row, and the log of a suggestion holds ids, nodes, times and error words only: never the note, the merchant, an item or a category name"""
    start(desk, SCORES)
    with caplog.at_level(logging.DEBUG):
        said(categorize(desk, note='ghi chú bí mật', merchant='Quán Bí Mật', items=['món bí mật'], allowLlm=False))
        desk.embedder.encode = lambda texts: (_ for _ in ()).throw(RuntimeError('the GPU is gone: ' + texts[0]))
        down = categorize(desk, note='ghi chú bí mật khác')
    assert (down.status_code, down.json()['error']['code']) == (503, 'AGENT_UNAVAILABLE') and agent_db['agentTurns'].count_documents({}) == 1
    log = '\n'.join(record.getMessage() for record in caplog.records)
    assert 'bí mật' not in log and 'Ăn uống' not in log and 'nearest_category' in log and 'error=' in log


def test_a_suggestion_and_a_tap_write_nothing_of_the_apps(desk, world, agent_db):
    """TC-F14-307 Forty suggestions and forty taps change no row of users, categories, wallets, transactions or budgets (a hash of each collection is the same before and after), and write only agentTurns, agentMemory and agentCategoryVectors"""
    start(desk, SCORES)
    make_wallet_and_rows = [world['wallets'].insert_one({'userId': desk.user, 'name': 'Cash', 'deletedAt': None}).inserted_id]
    world['transactions'].insert_one({'userId': desk.user, 'walletId': make_wallet_and_rows[0], 'categoryId': desk.ids['Ăn uống'], 'type': 'expense', 'amount': 45000, 'status': 'draft', 'occurredAt': NOW, 'deletedAt': None})
    world['budgets'].insert_one({'userId': desk.user, 'month': '2026-11', 'categoryId': desk.ids['Ăn uống'], 'limit': 1000000})
    app = ('users', 'categories', 'wallets', 'transactions', 'budgets')
    fingerprint = lambda: {name: [json.dumps(doc, sort_keys=True, default=str) for doc in world[name].find().sort('_id', 1)] for name in app}
    before = fingerprint()
    for number in range(40):
        said(categorize(desk, note=f'ghi chú {number}'))
        said(tap(desk, word=f'w{number}'))
    assert fingerprint() == before
    assert agent_db['agentMemory'].count_documents({}) == 40 and agent_db['agentCategoryVectors'].count_documents({}) == 4 and agent_db['agentTurns'].count_documents({'trigger': 'event'}) == 80


# ---- TC-F14-309: the event turn ----

def test_an_event_turn_runs_ghi_nho_with_no_model_and_no_text_and_checks_its_body(desk, agent_db):
    """TC-F14-309 A trigger: event body needs its event and no other trigger may carry one, an unknown kind, an extra field, a bad category id and a word over 40 characters are 422, the same requestId twice is 409 with one row, and a good one answers steps ingress to save_turn with the skill ghi_nho, no model call and an empty text"""
    start(desk, SCORES)
    good = {'trigger': 'event', 'userId': str(desk.user), 'channel': 'telegram', 'threadKey': 'chat-1', 'requestId': 'evt-1', 'language': 'vi', 'today': '2026-11-25',
            'event': {'kind': 'category_tap', 'word': 'cafe', 'categoryId': id_of(desk, 'Ăn uống')}}
    post = lambda body: desk.client.post('/v1/turn', json=body, headers=desk.auth)
    without = {key: value for key, value in good.items() if key != 'event'}
    for body in [without, good | {'trigger': 'chat', 'text': 'x'}, good | {'event': {**good['event'], 'kind': 'other'}}, good | {'event': {**good['event'], 'userId': str(desk.user)}},
                 good | {'event': {**good['event'], 'categoryId': 'abc'}}, good | {'event': {**good['event'], 'word': 'w' * 41}}, good | {'event': {**good['event'], 'word': ''}}]:
        response = post(body)
        assert (response.status_code, response.json()['error']['code']) == (422, 'VALIDATION_ERROR'), body
    assert agent_db['agentTurns'].count_documents({}) == 0
    first = said(post(good))
    assert (first['route'], first['text'], first['steps']) == ('rules', '', EVENT_STEPS) and desk.vllm.requests == [] and desk.vllm.checks == 0
    again = post(good)
    assert (again.status_code, again.json()['error']['code']) == (409, 'DUPLICATE') and agent_db['agentTurns'].count_documents({}) == 1 and agent_db['agentMemory'].count_documents({}) == 1
    [row] = rows_of(agent_db, 'agentTurns', desk.user)
    assert (row['trigger'], row['skill'], row['retrieval'], row['question'], row['answer'], row['route'], row['model']) == ('event', 'ghi_nho', 'direct', None, None, 'rules', None)
    assert row['toolCalls'][0]['tool'] == 'remember' and row['toolCalls'][0]['args'] == {'word': 'cafe', 'categoryId': id_of(desk, 'Ăn uống')} and row['toolCalls'][0]['ok']
    assert row['steps'] == EVENT_STEPS and 'userId' not in str(row['toolCalls'])


def test_an_event_that_names_another_skill_runs_nothing(desk, agent_db):
    """TC-F14-309 An event that names a skill other than ghi_nho, or a skill that is switched off, runs no tool and writes nothing, and still answers 200 with no text"""
    start(desk, SCORES)
    body = said(tap(desk, skill='tong_ket_tuan'))
    assert body['text'] == '' and agent_db['agentMemory'].count_documents({}) == 0 and rows_of(agent_db, 'agentTurns', desk.user)[0]['toolCalls'] == []
    skills = load_skills(default_registry())
    start(desk, SCORES, skills={**skills, 'ghi_nho': replace(skills['ghi_nho'], enabled=False)})
    assert said(tap(desk))['text'] == '' and agent_db['agentMemory'].count_documents({}) == 0
