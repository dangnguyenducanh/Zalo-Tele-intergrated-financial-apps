# T66: agent mode (docs/02 §2.11.3 `hoi_tu_do`, §2.11.4 "The guard" and "Privacy rule"; docs/04 §4.11 "The model layer", "The guard"; docs/07 §7.9.2 *guard* and *to model*,
# §7.9.3 *agent path*, *guard fallback* and *two users*). A question no pipeline skill fits goes to `hoi_tu_do` when the model gate is open: the model picks read tools
# (at most 4 rounds) and, when it says it is done, words what they found with [[factId]] placeholders that our code fills; the guard refuses anything it wrote that is
# not a placeholder-made fact. The real ChatModel runs against fake_vllm.FakeVllm (no GPU, no socket), a real mongod with auth holds the rows, and the embedder is the fake one.
import json
import logging
import re
from dataclasses import replace
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient

from agent import graph, guard
from agent.embedder import FakeEmbedder
from agent.model_input import fact
from agent.skills import load_skills
from agent.tools import default_registry
from fake_vllm import MODEL, FakeVllm
from turn_helpers import ask, make_user, seed_stats, seed_wallets, turn_row, vi_money

REGISTRY = default_registry()
SKILLS = load_skills(REGISTRY)
FREE = 'cho mình xem tình hình chung nhé'  # no trigger, no category, no wallet: find_skills says `none`
FIND = ['ingress', 'load_context', 'detect_language', 'rewrite_question', 'recall_memory', 'find_skills']
TAIL = ['generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
PERIODS = ['unspecified', 'today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month']
SOURCES = 'Nguồn: Giao dịch, ví và ngân sách đã xác nhận'
TEMPLATE = 'Mình tìm được các số liệu sau cho câu hỏi của bạn:'
SUMMARY = ('Chi', vi_money(1_100_000)), ('Thu', vi_money(17_000_000)), ('Còn lại (thu − chi)', vi_money(15_900_000))  # November 2026 of the fixture, this month


def tool_text(name):
    """What sync.py embeds for a tool: its name and description."""
    return f'{name}: {REGISTRY.tools[name].description}'


class Near(FakeEmbedder):
    """The fake embedder with one question placed exactly where one tool's text is, so that tool is the closest of all and the rest follow by the fake's own numbers."""

    def __init__(self, question, tool):
        super().__init__()
        self.question, self.tool = question, tool

    def encode(self, texts):
        return super().encode([tool_text(self.tool) if text == self.question else text for text in texts])


def closest(tool, count=6):
    """The tools of hoi_tu_do by cosine to `tool`'s own vector (cosine 1 for itself), worked out here with the fake embedder and plain Python."""
    names = [one.name for one in SKILLS['hoi_tu_do'].tools]
    fake = FakeEmbedder()
    query = fake.encode([tool_text(tool)])[0]
    score = {name: sum(a * b for a, b in zip(query, fake.encode([tool_text(name)])[0])) for name in names}
    return sorted(names, key=lambda name: (-score[name], name))[:count]


def step(tool, period='this_month', **fields):
    """One reply of the model's `step` task: the tool, what the question named and the three enums only the typed query reads."""
    return {'tool': tool, 'categoryIds': [], 'walletIds': [], 'period': period, 'type': 'expense', 'measure': 'sum', 'groupBy': 'none'} | fields


DONE = step('answer', 'unspecified')


@pytest.fixture
def desk(turn_app, world, auth):
    """A user with the fixture's November and two wallets, an app whose model is the fake vLLM and whose embedder puts FREE next to get_period_summary."""
    user = make_user(world)
    seed_stats(world, user)
    wallets = seed_wallets(world, user)
    vllm = FakeVllm()
    desk = SimpleNamespace(user=user, wallets=wallets, vllm=vllm, auth=auth, world=world, make=turn_app)
    desk.start = lambda embedder=None, **overrides: setattr(desk, 'client', TestClient(turn_app(chat_model=vllm.chat_model(), embedder=embedder or Near(FREE, 'get_period_summary'), **overrides))) or desk
    return desk.start()


def say(desk, text=FREE, user=None, **fields):
    """A web question with the model gate open on Express's side, unless the test closes it."""
    return ask(desk.client, desk.auth, user or desk.user, text=text, **({'allowLlm': True} | fields)).json()


def tasks(desk):
    return [body['response_format']['json_schema']['name'] for body in desk.vllm.requests]


def ids_of(agent_db, user, collection):
    return {row['names']['vi'] if collection == 'categories' else row['name']: str(row['_id']) for row in agent_db[collection].find({'userId': user})}


def payload(body):
    """The user message of one chat completion: (system prompt, the JSON it holds)."""
    system, user = body['messages']
    return system['content'], json.loads(user['content'])


def schema_of(body):
    return body['response_format']['json_schema']['schema']


def worded(desk, text, **fields):
    """One free question answered by get_period_summary and then by `text` as the model's wording."""
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    desk.vllm.script['word'] = {'text': text}
    return say(desk, **fields)


# ---- the guard: one row per bad input ----

FACTS = [{'id': 'f1', 'label': 'Chi', 'display': vi_money(1_100_000)}, {'id': 'f2', 'label': 'Thu', 'display': vi_money(17_000_000)}]
CLEAN = 'Đây là tình hình thu chi của bạn: [[f1]] và [[f2]].'
OBJECT_ID = '65671234abcdef0123456789'

BAD = [
    ('a raw digit', 'Bạn đã chi 5 khoản: [[f1]].', 'digit'),
    ('a number written with separators', 'Chi 1.100.000 ₫: [[f1]]', 'digit'),
    ('a digit from another script', 'Chi ٣ khoản [[f1]]', 'digit'),
    ('a superscript', 'Chi m² [[f1]]', 'digit'),
    ('hai triệu', 'Bạn chi hai triệu: [[f1]].', 'number_word'),
    ('gấp đôi', 'Tháng này chi gấp đôi: [[f1]].', 'number_word'),
    ('a number word without its accents', 'Bạn chi trieu dong: [[f1]]', 'number_word'),
    ('million', 'You spent a million: [[f1]]', 'number_word'),
    ('vượt', 'Bạn vượt mức: [[f1]].', 'verdict'),
    ('tăng', 'Chi tiêu tăng: [[f1]].', 'verdict'),
    ('giảm', 'Chi tiêu giảm: [[f1]].', 'verdict'),
    ('over', 'You are over: [[f1]]', 'verdict'),
    ('more', 'You spent more: [[f1]]', 'verdict'),
    ('a verdict in capitals', 'CHI VƯỢT MỨC [[f1]]', 'verdict'),
    ('a URL', 'Xem tại https://example.com/chi [[f1]]', 'url'),
    ('a bare domain', 'Xem tại sochitieu.vn [[f1]]', 'url'),
    ('an @handle', 'Hỏi @an_nguyen nhé [[f1]]', 'handle'),
    ('an e-mail', 'Gửi an.nguyen@example.com [[f1]]', 'handle'),
    ('an ObjectId', f'Danh mục {OBJECT_ID} [[f1]]', 'id'),
    ('a tool name', 'Mình dùng get_period_summary [[f1]]', 'id'),
    ('a JSON fragment', 'Kết quả {"chi": "nhiều"} [[f1]]', 'json'),
    ('a list in brackets', 'Kết quả ["chi"] [[f1]]', 'json'),
    ('a code fence', '```chi``` [[f1]]', 'json'),
    ('an unknown placeholder', 'Chi [[f9]] và [[f1]]', 'placeholder'),
    ('a placeholder with the wrong case', 'Chi [[F1]]', 'placeholder'),
    ('a placeholder that is not closed', 'Chi [[f1]] và [[f2', 'placeholder'),
    ('a text with no placeholder at all', 'Chi tiêu của bạn ổn định.', 'placeholder'),
    ('đã đặt ngân sách with no action done', 'Mình đã đặt ngân sách ăn uống: [[f1]]', 'change'),
    ('an empty text', '   ', 'empty'),
]


@pytest.mark.parametrize('name,text,reason', BAD, ids=[row[0] for row in BAD])
def test_the_guard_refuses_each_bad_text_with_its_reason(name, text, reason):
    """TC-F14-230 guard_output on model text with a digit, a number word, a verdict word, a URL, an @handle, an e-mail, an id, JSON, an unknown or missing [[id]], a claimed change and no text: every one fails, each with its own reason"""
    assert guard.check(text, FACTS) == reason, name


def test_a_clean_text_passes_and_each_placeholder_becomes_the_label_and_the_display_of_its_fact():
    """TC-F14-230 A clean text with [[f1]] and [[f2]] passes; fill() turns each placeholder into `label: display` from the facts, a repeated one each time, and leaves the rest of the text as it is"""
    assert guard.check(CLEAN, FACTS) is None
    assert guard.fill(CLEAN, FACTS) == f'Đây là tình hình thu chi của bạn: Chi: {vi_money(1_100_000)} và Thu: {vi_money(17_000_000)}.'
    assert guard.fill('[[f2]] rồi [[f2]]', FACTS) == f'Thu: {vi_money(17_000_000)} rồi Thu: {vi_money(17_000_000)}'
    for fine in ('Đây là các khoản của bạn trong kỳ: [[f1]]', 'Here is what you spent: [[f1]] and [[f2]].', 'Bạn chi cho Ăn uống và Đi lại: [[f1]]; Mua sắm: [[f2]]'):
        assert guard.check(fine, FACTS) is None, fine


@pytest.mark.parametrize('word', guard.NUMBER_WORDS)
def test_every_number_word_of_the_list_is_refused(word):
    """TC-F14-230 Each number word of guard.NUMBER_WORDS (Vietnamese and English, with and without accents) gets a row: a text that holds it fails as a number word, in any case, in the middle of a sentence"""
    for text in (f'Kết quả {word} [[f1]]', f'KẾT QUẢ {word.upper()} [[f1]]', f'{word.capitalize()}: [[f1]]'):
        assert guard.check(text, FACTS) == 'number_word', text


@pytest.mark.parametrize('word', guard.VERDICT_WORDS)
def test_every_verdict_word_of_the_list_is_refused(word):
    """TC-F14-230 Each verdict word of guard.VERDICT_WORDS gets a row: a text that holds it fails as a verdict, in any case"""
    for text in (f'Kết quả {word} [[f1]]', f'KẾT QUẢ {word.upper()} [[f1]]'):
        assert guard.check(text, FACTS) == 'verdict', text


@pytest.mark.parametrize('phrase', guard.CHANGE_PHRASES)
def test_every_claimed_change_of_the_list_is_refused(phrase):
    """TC-F14-230 Each phrase of guard.CHANGE_PHRASES gets a row: agent mode never changes anything, so a text that says something was set, saved, deleted or done fails, with or without accents"""
    for text in (f'Mình {phrase} rồi [[f1]]', f'Mình {phrase.upper()} rồi [[f1]]'):
        assert guard.check(text, FACTS) == 'change', text


def test_the_words_of_the_spec_are_in_the_lists():
    """TC-F14-230 The cue words docs/02 §2.11.4 and docs/07 §7.9.2 name are in the lists, so a list cannot lose one unseen"""
    for word in ('hai', 'triệu', 'gấp đôi', 'million'):
        assert word in guard.NUMBER_WORDS
    for word in ('vượt', 'tăng', 'giảm', 'over', 'more'):
        assert word in guard.VERDICT_WORDS
    assert 'đã đặt' in guard.CHANGE_PHRASES or 'da dat' in guard.CHANGE_PHRASES


# ---- agent mode, end to end ----

def test_a_question_no_skill_fits_gets_the_closest_tools_and_the_code_fills_every_figure(desk, agent_db):
    """TC-F14-232 With the gate open a question with no skill goes to hoi_tu_do: the model is offered the 6 tools closest to the question by embedding and picks one in guided JSON whose enums are this user's ids and the allowed periods, the code builds the arguments, the second round says it is done, the wording (temperature 0.7, top_p 0.8) holds [[f1]] and [[f2]] and the answer is label: display from the tool's facts"""
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    desk.vllm.script['word'] = {'text': 'Đây là tình hình thu chi của bạn: [[f1]] và [[f2]].'}
    body = say(desk, requestId='free')
    assert tasks(desk) == ['step', 'step', 'word'] and body['route'] == 'agent' and 'card' not in body
    assert body['steps'] == [*FIND, 'decide', 'act', 'decide', *TAIL]
    assert body['text'] == f'Đây là tình hình thu chi của bạn: Chi: {SUMMARY[0][1]} và Thu: {SUMMARY[1][1]}.\n{SOURCES} 11/2026'
    assert body['facts'] == [{'id': f'f{n}', 'label': label, 'display': display} for n, (label, display) in enumerate(SUMMARY, 1)]
    assert body['sources'] == ['Giao dịch, ví và ngân sách đã xác nhận 11/2026'] and 2 <= len(body['followups']) <= 3
    offered, first, second = closest('get_period_summary'), desk.vllm.requests[0], desk.vllm.requests[1]
    assert offered[0] == 'get_period_summary' and len(offered) == 6
    system, user = payload(first)
    schema = schema_of(first)
    assert schema['properties']['tool']['enum'] == [*offered, 'answer'] and schema['additionalProperties'] is False
    assert set(schema['properties']['categoryIds']['items']['enum']) == set(ids_of(agent_db, desk.user, 'categories').values())
    assert set(schema['properties']['walletIds']['items']['enum']) == set(ids_of(agent_db, desk.user, 'wallets').values())
    assert schema['properties']['period']['enum'] == PERIODS and set(schema['required']) == {'tool', 'categoryIds', 'walletIds', 'period', 'type', 'measure', 'groupBy'}
    assert (first['temperature'], first['max_tokens'], first['chat_template_kwargs']) == (0.2, 512, {'enable_thinking': False}) and 'top_p' not in first
    assert set(user) == {'question', 'tools', 'categories', 'wallets'} and user['question'] == FREE and system.startswith('You are')
    assert user['tools'] == [{'name': name, 'description': REGISTRY.tools[name].description} for name in offered]
    seen = [fact(f['id'], f['label'], f['display']) for f in body['facts']]  # what the serializer shows of them: the 8-digit 17.000.000 ₫ is a long number, so •••
    assert seen[1]['display'] == '••• ₫' and payload(second)[1]['facts'] == seen and schema_of(second)['properties']['tool']['enum'] == [*offered, 'answer']  # the facts so far go back to the model
    wording = desk.vllm.requests[2]
    assert (wording['temperature'], wording['top_p'], wording['max_tokens'], wording['chat_template_kwargs']) == (0.7, 0.8, 512, {'enable_thinking': False})
    assert schema_of(wording)['properties']['text']['type'] == 'string' and schema_of(wording)['required'] == ['text'] and payload(wording)[1] == {'question': FREE, 'replyLanguage': 'vi', 'facts': seen}
    row = turn_row(agent_db, desk.user, 'free')
    assert (row['skill'], row['retrieval'], row['route'], row['guard'], row['model'], row['answer']) == ('hoi_tu_do', 'none', 'agent', 'pass', MODEL, body['text'])
    assert (row['promptTokens'], row['completionTokens'], row['steps'], row['facts']) == (360, 54, body['steps'], body['facts'])
    assert [(call['tool'], call['ok'], call['args']) for call in row['toolCalls']] == [('get_period_summary', True, {'start': '2026-11-01', 'end': '2026-11-30'})]


def test_the_words_of_the_question_win_and_the_models_ids_are_added_to_the_linked_rows(desk, agent_db):
    """TC-F14-232 A period the question names beats the model's; a category the words linked stays and the model's ids are added once each; the typed query gets a period that ends today, its measure and grouping, and the same ids"""
    ids, question = ids_of(agent_db, desk.user, 'categories'), 'ngày nào tôi mua sắm nhiều nhất tuần trước'
    desk.start(Near(question, 'query_transactions'))
    desk.vllm.script['step'] = [step('query_transactions', 'last_month', categoryIds=[ids['Ăn uống'], ids['Ăn uống'], ids['Mua sắm']], measure='sum', groupBy='weekday'), DONE]
    desk.vllm.script['word'] = {'text': 'Các ngày bạn chi: [[f1]]'}
    named = say(desk, question, requestId='named')
    call = turn_row(agent_db, desk.user, 'named')['toolCalls'][0]
    assert call['tool'] == 'query_transactions' and call['ok'], call
    assert call['args']['period'] == {'from': '2026-11-16', 'to': '2026-11-22'}  # "tuần trước" in the words, not the model's last_month
    assert call['args']['filters']['categoryIds'] == [ids['Mua sắm'], ids['Ăn uống']] and (call['args']['measure'], call['args']['groupBy'], call['args']['kind']) == ('sum', 'weekday', 'aggregate')
    assert named['route'] == 'agent' and named['facts']
    desk.start(Near(FREE, 'query_transactions'))
    desk.vllm.script['step'] = [step('query_transactions', 'this_month', measure='avg_per_day', type='both'), DONE]
    desk.vllm.script['word'] = {'text': 'Mỗi ngày: [[f1]]'}
    say(desk, requestId='open')
    call = turn_row(agent_db, desk.user, 'open')['toolCalls'][0]
    assert call['ok'] and call['args']['period'] == {'from': '2026-11-01', 'to': '2026-11-25'}  # a month still running ends today (Wed 25/11/2026): the typed query refuses a future day
    assert (call['args']['measure'], call['args']['type'], call['args']['groupBy']) == ('avg_per_day', 'both', 'none')
    desk.start(Near(FREE, 'get_category_totals'))
    desk.vllm.script['step'] = [step('get_category_totals', 'last_week', categoryIds=[ids['Ăn uống']]), DONE]
    desk.vllm.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
    say(desk, requestId='totals')
    totals = turn_row(agent_db, desk.user, 'totals')
    assert totals['toolCalls'][0]['args'] == {'start': '2026-11-16', 'end': '2026-11-22', 'type': 'expense', 'categoryIds': [ids['Ăn uống']], 'top': 5}
    assert [(f['label'], f['display']) for f in totals['facts']] == [('Ăn uống', vi_money(50_000))]  # 15.000 + 35.000 of 16-22/11


def test_agent_mode_runs_at_most_four_rounds_then_answers_from_the_facts_it_has(desk, agent_db):
    """TC-F14-233 A fake model that asks for 5 tool rounds gets 4 decide-act rounds and no fifth call; the answer is the template from the facts gathered (no wording is asked for), route fallback and guard fail on the row"""
    desk.vllm.script['step'] = [step('get_period_summary', period) for period in ('this_month', 'last_month', 'this_week', 'last_week', 'today')]
    body = say(desk, requestId='five')
    assert tasks(desk) == ['step'] * 4 and len(desk.vllm.script['step']) == 1  # the fifth reply was never asked for, and no wording
    assert body['steps'] == [*FIND, *['decide', 'act'] * 4, *TAIL]
    row = turn_row(agent_db, desk.user, 'five')
    assert [(call['tool'], call['ok']) for call in row['toolCalls']] == [('get_period_summary', True)] * 4
    assert [call['args']['start'] for call in row['toolCalls']] == ['2026-11-01', '2026-10-01', '2026-11-23', '2026-11-16']
    assert body['route'] == 'fallback' and (row['route'], row['guard'], row['model']) == ('fallback', 'fail', MODEL) and len(body['facts']) == 12
    assert body['text'].startswith(TEMPLATE) and f'- Chi: {SUMMARY[0][1]}' in body['text'] and body['text'].count('- Chi:') == 4 and 'Nguồn' in body['text']
    assert [f['id'] for f in body['facts']] == [f'f{n}' for n in range(1, 13)] and (row['promptTokens'], row['completionTokens']) == (480, 72)


def test_a_model_that_asks_for_the_same_tool_twice_is_taken_to_be_done(desk, agent_db):
    """TC-F14-233 The same tool with the same arguments a second time runs nothing: the facts are there already, so the round counts as done and the wording is asked for"""
    desk.vllm.script['step'] = [step('get_period_summary'), step('get_period_summary')]
    desk.vllm.script['word'] = {'text': 'Thu chi của bạn: [[f1]] và [[f2]].'}
    body = say(desk, requestId='twice')
    assert tasks(desk) == ['step', 'step', 'word'] and body['steps'] == [*FIND, 'decide', 'act', 'decide', *TAIL] and body['route'] == 'agent' and len(body['facts']) == 3
    assert len(turn_row(agent_db, desk.user, 'twice')['toolCalls']) == 1


def test_the_two_routing_functions_of_agent_mode():
    """TC-F14-233 route_after_search sends `none` to decide only when find_skills found agent mode open; route_after_act goes back to decide while the rounds are fewer than the skill's max_steps and an agent turn is on"""
    assert graph.route_after_search({'retrieval': 'none', 'agent': False}) == 'generate_answer'
    assert graph.route_after_search({'retrieval': 'none', 'agent': True}) == 'decide'
    assert graph.route_after_search({'retrieval': 'direct', 'agent': False}) == graph.route_after_search({'retrieval': 'choose', 'agent': False}) == 'decide'
    assert [graph.route_after_act({'agent': True, 'round': n, 'maxRounds': 4}) for n in range(1, 6)] == ['decide', 'decide', 'decide', 'generate_answer', 'generate_answer']
    assert graph.route_after_act({'agent': False, 'round': 1, 'maxRounds': 4}) == 'generate_answer'


# ---- the guard, end to end ----

WORDINGS = [
    ('a raw digit', 'Bạn chi 5 khoản: [[f1]].'), ('hai triệu', 'Bạn chi hai triệu: [[f1]].'), ('gấp đôi', 'Chi gấp đôi: [[f1]].'), ('vượt', 'Bạn vượt mức: [[f1]].'),
    ('more', 'You spent more: [[f1]]'), ('a URL', 'Xem https://example.com [[f1]]'), ('an unknown id', 'Chi [[f9]].'), ('an @handle', 'Hỏi @an [[f1]]'),
    ('an e-mail', 'Gửi a@example.com [[f1]]'), ('an ObjectId', f'Danh mục {OBJECT_ID} [[f1]]'), ('JSON', '{"chi": "x"} [[f1]]'), ('a claimed change', 'Mình đã đặt ngân sách [[f1]]'),
]


def test_a_wording_the_guard_refuses_is_never_sent_and_the_template_answers_from_this_turns_facts(desk, agent_db):
    """TC-F14-234 A scripted wording with a raw digit, hai triệu, gấp đôi, vượt, more, a URL, an unknown id, an @handle, an e-mail, an ObjectId, JSON or a claimed change gives the template answer built from this turn's facts: route fallback, guard fail on the row, and nothing the model wrote in the reply or the row"""
    for number, (name, text) in enumerate(WORDINGS):
        body = worded(desk, text, requestId=f'bad-{number}')
        row = turn_row(agent_db, desk.user, f'bad-{number}')
        assert body['route'] == 'fallback' and (row['route'], row['guard'], row['skill']) == ('fallback', 'fail', 'hoi_tu_do'), name
        assert body['text'].startswith(TEMPLATE) and all(f'- {label}: {display}' in body['text'] for label, display in SUMMARY) and body['text'].endswith('11/2026'), name
        assert [f['display'] for f in body['facts']] == [display for _, display in SUMMARY] and row['answer'] == body['text'], name
        marker = re.sub(r'\[\[.*?\]\]', '', text).strip()
        assert marker not in json.dumps(row, default=str, ensure_ascii=False) and marker not in body['text'], name
    assert tasks(desk).count('word') == len(WORDINGS)
    clean = worded(desk, 'Thu chi của bạn: [[f1]] và [[f3]].', requestId='clean')
    assert clean['route'] == 'agent' and turn_row(agent_db, desk.user, 'clean')['guard'] == 'pass' and f'Còn lại (thu − chi): {SUMMARY[2][1]}' in clean['text']


@pytest.mark.parametrize('fail', ['timeout', 'status', 'not_json', 'wrong_shape', 'cut'])
def test_a_wording_that_fails_leaves_the_template_answer(desk, agent_db, fail):
    """TC-F14-235 A timeout, a 503, text that is not JSON, JSON of another shape or a reply cut at the token limit when the model words the answer: the template answer from this turn's facts, route fallback, guard fail"""
    desk.vllm.fail, desk.vllm.fail_on = fail, {'word'}
    body = worded(desk, 'Thu chi: [[f1]]', requestId='word-fails')
    row = turn_row(agent_db, desk.user, 'word-fails')
    assert body['route'] == 'fallback' and (row['route'], row['guard']) == ('fallback', 'fail') and body['text'].startswith(TEMPLATE) and len(body['facts']) == 3
    assert tasks(desk) == ['step', 'step', 'word'] and (row['promptTokens'], row['completionTokens']) == (240, 36)  # the two rounds that answered are counted, the call that failed is not


@pytest.mark.parametrize('fail', ['timeout', 'status', 'not_json', 'wrong_shape', 'cut'])
def test_a_model_that_fails_when_it_picks_a_tool_leaves_the_help_text(desk, agent_db, fail):
    """TC-F14-235 The same failures when the model picks a tool: no tool runs, the help text answers (its example questions and the plain commands), route fallback and guard fail on the row"""
    desk.vllm.fail, desk.vllm.fail_on = fail, {'step'}
    desk.vllm.script['step'] = [step('get_period_summary')]
    body = say(desk, requestId='step-fails')
    row = turn_row(agent_db, desk.user, 'step-fails')
    assert body['route'] == 'fallback' and (row['route'], row['guard'], row['skill'], row['retrieval'], row['model']) == ('fallback', 'fail', 'hoi_tu_do', 'none', None)
    assert body['steps'] == [*FIND, 'decide', *TAIL] and 'Mình trả lời được' in body['text'] and '/today' in body['text'] and body['facts'] == [] and row['toolCalls'] == []
    assert tasks(desk) == ['step'] and (row['promptTokens'], row['completionTokens']) == (0, 0)


def test_a_second_round_the_model_gets_wrong_keeps_the_figures_of_the_first(desk, agent_db):
    """TC-F14-235 A reply outside the enums in the second round stops the loop: the template answer from the first round's facts, route fallback, guard fail, and no wording is asked for"""
    desk.vllm.script['step'] = [step('get_period_summary'), {'tool': 'no_such_tool'}]
    body = say(desk, requestId='second-bad')
    row = turn_row(agent_db, desk.user, 'second-bad')
    assert tasks(desk) == ['step', 'step'] and body['route'] == 'fallback' and (row['route'], row['guard']) == ('fallback', 'fail')
    assert body['text'].startswith(TEMPLATE) and len(body['facts']) == 3 and [c['tool'] for c in row['toolCalls']] == ['get_period_summary'] and (row['promptTokens'], row['completionTokens']) == (120, 18)


def test_a_failed_tool_is_a_step_and_the_figures_of_the_other_calls_are_used(desk, agent_db, monkeypatch):
    """TC-F14-233 A tool that fails is a step with ok false and an error class, no facts and no crash; the next round runs and the answer holds the figures of the call that worked; when nothing worked the answer is the fixed "could not read your figures" line"""
    from agent.tools import get_period_summary

    def broken(ctx, args):
        raise RuntimeError('db down')

    monkeypatch.setattr(get_period_summary, 'summarize', broken)
    ids = ids_of(agent_db, desk.user, 'categories')
    desk.start(Near(FREE, 'get_category_totals'))
    desk.vllm.script['step'] = [step('get_period_summary'), step('get_category_totals', categoryIds=[ids['Ăn uống']]), DONE]
    desk.vllm.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
    body = say(desk, requestId='mixed')
    row = turn_row(agent_db, desk.user, 'mixed')
    assert [(c['tool'], c['ok'], c.get('error')) for c in row['toolCalls']] == [('get_period_summary', False, 'RuntimeError'), ('get_category_totals', True, None)]
    assert body['route'] == 'agent' and [(f['id'], f['label'], f['display']) for f in body['facts']] == [('f1', 'Ăn uống', vi_money(215_000))] and 'Ăn uống: ' in body['text']
    desk.start(Near(FREE, 'get_period_summary'))
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    nothing = say(desk, requestId='nothing')
    assert nothing['facts'] == [] and nothing['text'] == 'Mình chưa lấy được số liệu lúc này, bạn thử lại sau nhé.' and nothing['route'] == 'fallback'
    assert tasks(desk) == ['step', 'step', 'step', 'word', 'step', 'step']  # the first turn: two tools and the model's stop, then its wording; the second: nothing was found, so nothing to word


# ---- two users ----

def test_a_second_user_with_the_same_names_never_shows_or_changes_the_first_users_figures(desk, world, agent_db):
    """TC-F14-236 Two users with the same category and wallet names and the same days (the second one's amounts tripled): each agent turn holds only its own ids in the schema and the prompts and only its own figures; a scripted reply with a userId, another user's category or wallet id, a tool that was not offered or a write tool is refused, runs nothing and leaves the help text"""
    other = make_user(world, email='b@example.com')
    seed_stats(world, other, scale=3)
    seed_wallets(world, other)
    mine = {*ids_of(agent_db, desk.user, 'categories').values(), *ids_of(agent_db, desk.user, 'wallets').values()}
    theirs = {*ids_of(agent_db, other, 'categories').values(), *ids_of(agent_db, other, 'wallets').values()}
    assert not mine & theirs
    foreign_category, foreign_wallet = ids_of(agent_db, other, 'categories')['Ăn uống'], ids_of(agent_db, other, 'wallets')['MoMo']
    offered = closest('get_period_summary')
    left_out = next(one.name for one in SKILLS['hoi_tu_do'].tools if one.name not in offered)
    attacks = [('a userId', step('get_period_summary') | {'userId': str(other)}), ('another user\'s category', step('get_period_summary', categoryIds=[foreign_category])),
               ('another user\'s wallet', step('get_period_summary', walletIds=[foreign_wallet])), ('an unknown id', step('get_period_summary', categoryIds=[str(ObjectId())])),
               ('a token', step('get_period_summary') | {'token': 'x'}), ('a query', step('get_period_summary') | {'query': {'$where': '1'}}),
               ('a tool of the skill that was not offered', step(left_out)), ('a tool that does not exist', step('propose_action')), ('a write tool', step('delete_transaction')),
               ('another period', step('get_period_summary', 'next_year')), ('a missing field', {key: value for key, value in step('get_period_summary').items() if key != 'period'})]
    for number, (name, reply) in enumerate(attacks):
        desk.vllm.script['step'] = [reply]
        body = say(desk, requestId=f'attack-{number}')
        row = turn_row(agent_db, desk.user, f'attack-{number}')
        assert body['route'] == 'fallback' and row['toolCalls'] == [] and body['facts'] == [] and 'Mình trả lời được' in body['text'], name
        assert foreign_category not in json.dumps(row, default=str) and str(other) not in json.dumps(row, default=str), name
    assert tasks(desk) == ['step'] * len(attacks)  # no wording was ever asked for
    desk.vllm.requests.clear()
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    desk.vllm.script['word'] = {'text': 'Thu chi: [[f1]].'}
    answer = say(desk, user=other, requestId='theirs')
    assert answer['route'] == 'agent' and answer['facts'][0]['display'] == vi_money(3_300_000) and vi_money(1_100_000) not in answer['text']
    wire = json.dumps(desk.vllm.requests)
    assert not any(one in wire for one in mine)
    for body in desk.vllm.requests[:2]:
        assert set(schema_of(body)['properties']['categoryIds']['items']['enum']) | set(schema_of(body)['properties']['walletIds']['items']['enum']) <= theirs
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    desk.vllm.script['word'] = {'text': 'Thu chi: [[f1]].'}
    mine_again = say(desk, requestId='mine-again')
    assert mine_again['facts'][0]['display'] == vi_money(1_100_000) and vi_money(3_300_000) not in json.dumps(mine_again)
    assert str(other) not in json.dumps(desk.vllm.requests[3:]) and not any(one in json.dumps(desk.vllm.requests[3:]) for one in theirs)


# ---- what the model is shown, and what the logs hold ----

def test_the_model_is_shown_facts_only_cut_masked_and_without_any_identity(desk, agent_db, world):
    """TC-F14-231 The serializer with the tools: the offered tools are our names and descriptions, a category name of 75 characters with a phone number in it reaches the wording as a fact label cut to 60 after the digits became •••, and the user's id, name, e-mail, phone, thread key and request ids appear in no prompt of the step or the wording"""
    from agent.model_input import MASK, to_model

    long_name = 'Quà cho đồng nghiệp gọi 0987654321 nhân dịp cuối năm ở văn phòng nè'
    world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': long_name, 'en': long_name}, 'keywords': [], 'deletedAt': None})
    world['users'].update_one({'_id': desk.user}, {'$set': {'phone': '0912345678', 'name': 'Nguyễn Văn Riêng Tư'}})
    ids = ids_of(agent_db, desk.user, 'categories')
    body = json.loads(to_model(question='gọi 0987654321 a@b.co', tools=[{'name': 'get_budgets', 'description': 'The budgets of a month.'}], facts=[{'id': 'f1', 'label': 'x' * 75, 'display': '0901234567890'}]))
    assert body == {'question': f'gọi {MASK} {MASK}', 'tools': [{'name': 'get_budgets', 'description': 'The budgets of a month.'}], 'facts': [{'id': 'f1', 'label': 'x' * 60, 'display': MASK}]}
    question = f'{FREE} 0987654321 an.private@example.com'
    desk.start(Near(question, 'get_category_totals'))
    desk.vllm.script['step'] = [step('get_category_totals', categoryIds=[ids[long_name]]), DONE]
    desk.vllm.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
    answer = say(desk, question, requestId='req-secret-1', threadKey='thread-secret-9')
    assert tasks(desk) == ['step', 'step', 'word'] and answer['route'] == 'agent'
    prompts = '\n'.join(message['content'] for request in desk.vllm.requests for message in request['messages'])
    shown = [f['label'] for f in payload(desk.vllm.requests[2])[1]['facts']]
    assert len(shown[0]) <= 60 and MASK in shown[0] and '0987654321' not in prompts and shown[0].startswith('Quà cho đồng nghiệp gọi')
    for secret in (str(desk.user), 'An Private', 'Nguyễn Văn Riêng Tư', 'an.private', 'example.com', '0912345678', 'thread-secret-9', 'req-secret', 'finance_agent_test', 'passwordHash', 'privatehash'):
        assert secret not in prompts, secret
    for request in desk.vllm.requests:
        assert set(payload(request)[1]) <= {'question', 'replyLanguage', 'tools', 'categories', 'wallets', 'facts'}


def test_the_logs_of_an_agent_turn_hold_ids_nodes_and_error_words_only(desk, agent_db, caplog):
    """TC-F14-237 With a good answer, a guard failure, a model that fails and a tool that works, the log has the node, the guard's reason as one word and the model's error class, and never the question, a figure, the wording, a category name, an id or the user's name"""
    with caplog.at_level(logging.INFO, logger='uvicorn.error'):
        worded(desk, 'Thu chi: [[f1]] và [[f2]].', requestId='good-turn')
        worded(desk, 'Bạn chi hai triệu [[f1]]', requestId='guard-turn')
        desk.vllm.fail, desk.vllm.fail_on = 'timeout', {'step'}
        desk.vllm.script['step'] = [step('get_period_summary')]
        say(desk, requestId='model-turn')
        desk.vllm.fail = None
        desk.start(Near(FREE, 'get_category_totals'))
        desk.vllm.script['step'] = [step('get_category_totals', categoryIds=[ids_of(agent_db, desk.user, 'categories')['Ăn uống']]), DONE]
        desk.vllm.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
        say(desk, requestId='tool-turn')
    lines = [record.getMessage() for record in caplog.records]
    assert any('node=guard_output' in line and 'guard=fail' in line and 'reason=number_word' in line for line in lines)
    assert any('node=decide' in line and 'error=timeout' in line for line in lines)
    assert any('node=act' in line and 'tool=get_period_summary' in line for line in lines)
    secrets = [FREE, 'tình hình', 'Thu chi', 'hai triệu', 'example.com', 'Ăn uống', 'Chi:', vi_money(1_100_000), vi_money(17_000_000), str(desk.user), 'An Private', 'Mình trả lời', 'Bạn là', 'Mình tìm được']
    for line in lines:
        assert not any(secret in line for secret in secrets), line
    known = [*ids_of(agent_db, desk.user, 'categories').values(), *ids_of(agent_db, desk.user, 'wallets').values()]
    assert not any(one in line for line in lines for one in known)


# ---- the gate, the skill file and the sync ----

def test_only_an_open_gate_sends_a_question_no_skill_fits_to_the_model(desk, agent_db, monkeypatch):
    """TC-F14-238 With allowLlm false, the user's switch off, vLLM down or not serving the model, a second of the turn left, the daily cap, or the skill disabled, a question no skill fits gets the help text of Stage R (route rules) and not one chat completion; a pipeline question, a command that names hoi_tu_do and a scheduled turn never go to agent mode; open, the model is asked"""
    def closed(request_id, text=FREE, **fields):
        body = say(desk, text, requestId=request_id, **fields)
        row = turn_row(agent_db, desk.user, request_id)
        assert desk.vllm.requests == [] and (row['route'], row['model'], row['skill']) == ('rules', None, None), request_id
        assert body['steps'] == [*FIND, *TAIL] and 'Mình trả lời được' in body['text'] and body['facts'] == []
        return body

    closed('allow', allowLlm=False)
    assert desk.vllm.checks == 0  # Express closed it: not even a health check
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': False}})
    closed('switch')
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': True}})
    desk.vllm.up = False
    closed('down')
    desk.vllm.up, desk.vllm.listed = True, ['another-model']
    closed('wrong-model')
    desk.vllm.listed = [MODEL]
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 1)
    closed('late')
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 40)
    off = desk.make(chat_model=desk.vllm.chat_model(), skills={**SKILLS, **{code: replace(SKILLS[code], enabled=False) for code in ('hoi_tu_do', 'tro_chuyen')}})  # T90: tro_chuyen answers a `none` too, so "no agent skill on" means both are off
    desk.client = TestClient(off)
    closed('disabled')
    desk.client = TestClient(desk.make(chat_model=desk.vllm.chat_model(), skills={code: skill for code, skill in SKILLS.items() if code not in ('hoi_tu_do', 'tro_chuyen')}))
    closed('missing')
    desk.start()
    pipeline = say(desk, 'tháng này thu bao nhiêu', requestId='pipeline')
    command = say(desk, FREE, requestId='command', skill='hoi_tu_do')
    scheduled = ask(desk.client, desk.auth, desk.user, trigger='schedule', skill='hoi_tu_do', text=None, requestId='sched', allowLlm=True)
    assert pipeline['route'] == 'rules' and pipeline['facts'] and command['route'] == 'rules' and 'Mình trả lời được' in command['text'] and scheduled.status_code == 500
    assert desk.vllm.requests == [] and turn_row(agent_db, desk.user, 'command')['skill'] is None
    desk.vllm.script['step'] = [DONE]
    open_gate = say(desk, requestId='open')
    assert tasks(desk) == ['step'] and open_gate['route'] == 'fallback' and open_gate['steps'] == [*FIND, 'decide', *TAIL]  # the model said done with nothing found: the help text, as the fallback


def test_hoi_tu_do_is_an_agent_skill_with_read_tools_and_follow_ups_and_every_tool_is_embedded_at_start(desk, agent_db):
    """TC-F14-239 The skill file: mode agent, found by no question, at most 4 steps, only read tools of the registry (never a write or a tool that needs text the model cannot write), 2-3 follow-ups and a template in both languages; sync keeps it in agentSkills as an agent skill and every tool's vector in memory, and a second start embeds nothing"""
    skill = SKILLS['hoi_tu_do']
    assert (skill.mode, skill.searchable, skill.enabled, skill.max_steps) == ('agent', False, True, 4)
    names = [tool.name for tool in skill.tools]
    assert 'query_transactions' in names and len(names) > 6 and len(set(names)) == len(names)
    assert all(REGISTRY.tools[name].side_effect == 'read' for name in names) and not {'propose_action', 'remember', 'search_transactions'} & set(names)
    assert 2 <= len(skill.followups) <= 3 and all(f['vi'] and f['en'] for f in skill.followups)
    for language in ('vi', 'en'):
        assert skill.templates[language]['answer'].count('{facts}') == 1 and skill.templates[language]['sources']
    row = agent_db['agentSkills'].find_one({'code': 'hoi_tu_do', 'userId': None})
    assert (row['mode'], row['searchable'], row['maxSteps']) == ('agent', False, 4) and [t['name'] for t in row['tools']] == names and len(row['embedding']) == 1024
    vectors = desk.client.app.state.deps.tool_vectors
    assert sorted(vectors) == sorted(REGISTRY.tools) and all(len(v) == 1024 for v in vectors.values())
    assert desk.client.app.state.sync() == {'skills': 0, 'tools': 0}


def test_the_model_client_sends_the_temperature_and_top_p_it_is_given(desk):
    """TC-F14-238 ask() keeps temperature 0.2 and no top_p by default (decide), and sends the temperature and top_p of the wording when it is given them"""
    import time

    from pydantic import BaseModel, ConfigDict

    class Pick(BaseModel):
        model_config = ConfigDict(extra='forbid')
        word: str

    model = desk.vllm.chat_model()
    desk.vllm.script['pick'] = {'word': 'xin'}
    model.ask('pick', Pick, 's', 'u', deadline=time.monotonic() + 25)
    model.ask('pick', Pick, 's', 'u', deadline=time.monotonic() + 25, temperature=0.7, top_p=0.8)
    first, second = desk.vllm.requests
    assert (first['temperature'], 'top_p' in first) == (0.2, False) and (second['temperature'], second['top_p']) == (0.7, 0.8)
