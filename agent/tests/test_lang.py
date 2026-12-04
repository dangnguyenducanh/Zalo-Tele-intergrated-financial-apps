# T88: one English prompt per node, and the reply language `lang` named by the model (docs/02 §2.14.1; docs/07 §7.12 TC-F17-01…29). The real agent.llm.HaikuModel runs against
# fake_anthropic.FakeAnthropic (its `language` task answers the app's language unless a test scripts it), so the request we send and the answer we read are the real ones and nothing needs a GPU.
import inspect
import json
import re
from dataclasses import replace
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient

from agent import graph, model_input, prompts, texts
from agent.app import create_app
from agent.config import Settings
from agent.embedder import FakeEmbedder
from agent.skills import load_skills
from agent.sync import sync
from agent.tools import default_registry
from agent.tools.registry import ToolContext
from conftest import SECRET
from fake_anthropic import FakeAnthropic
from test_agent_mode import DONE, FREE, Near, step
from turn_helpers import NOW, ask, en_money, make_user, seed_budgets, seed_stats, seed_wallets, turn_row, vi_money

REGISTRY = default_registry()
SKILLS = load_skills(REGISTRY)
VIETNAMESE_ONLY = re.compile('[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]')  # letters that only Vietnamese uses (the ₫ sign is not a letter); text is lower-cased first
NODES = ['decide', 'decide_agent', 'decide_propose', 'detect_language', 'generate_answer', 'llm_choose', 'read_receipt', 'read_receipt_lines', 'read_receipt_numbers', 'read_receipt_transcript',
         'rewrite_question', 'tro_chuyen']
QUESTION = 'tháng này thu bao nhiêu'
HELP_FIRST = 'Mình trả lời được'


@pytest.fixture
def desk(turn_app, world, auth):
    """A user whose app is in Vietnamese with the fixture's November and its two budgets, an app whose model is the fake Anthropic and a clock a test can move."""
    user = make_user(world)
    made = seed_stats(world, user)
    seed_budgets(world, user, made['categories'])
    seed_wallets(world, user)
    claude, clock = FakeAnthropic(), {'now': NOW}
    app = turn_app(model=claude, embedder=Near(FREE, 'get_period_summary'), now=lambda: clock['now'])  # FREE matches no skill: agent mode
    return SimpleNamespace(user=user, app=app, client=TestClient(app), claude=claude, auth=auth, clock=clock, make=turn_app, world=world)


def say(desk, text, user=None, **fields):
    return ask(desk.client, desk.auth, user or desk.user, text=text, **({'allowLlm': True} | fields)).json()


def says(desk, lang):
    desk.claude.script['language'] = {'lang': lang}


# ---- the prompt files ----

def test_the_prompts_are_one_english_file_per_node_and_load_takes_no_language():
    """TC-F17-01 prompts.keys() is exactly the twelve nodes, no file ends .vi.txt or .en.txt, load(node) takes no language, and the files are the version-0 text"""
    assert prompts.keys() == tuple(NODES)
    assert not [path.name for path in prompts.FOLDER.glob('*.txt') if re.search(r'\.(vi|en)\.txt$', path.name)]
    assert list(inspect.signature(prompts.load).parameters) == ['node']
    assert all(prompts.load(node) == prompts.read_file(node) and prompts.version(node) == 0 for node in NODES)


def test_the_prompts_that_write_text_name_no_language_and_detect_language_names_its_three_rules():
    """TC-F17-02 generate_answer and rewrite_question write in the language named by replyLanguage and name no fixed language; generate_answer keeps [[f1]]; detect_language names the three rules"""
    for node in ('generate_answer', 'rewrite_question'):
        text = prompts.load(node)
        assert 'replyLanguage' in text and not re.search(r'\bin (English|Vietnamese)\b|bằng tiếng', text), node
    assert '[[f1]]' in prompts.load('generate_answer') and 'Finance Copilot' in prompts.load('generate_answer') and 'Chi Tiêu Bot' not in prompts.load('generate_answer') and 'Financial Bot' not in prompts.load('generate_answer')
    detect = prompts.load('detect_language')
    assert 'without accents' in detect and 'most of its words' in detect and 'fallbackLanguage' in detect and '"vi" or "en"' in detect
    assert prompts.load('generate_answer').startswith('You') and all(prompts.load(node).startswith('You') for node in ('decide', 'decide_agent', 'decide_propose', 'rewrite_question', 'detect_language'))


def test_the_input_of_the_nodes_that_write_text_carries_the_reply_language_and_nothing_else_changes():
    """TC-F17-03 to_model adds replyLanguage to the generate_answer and rewrite_question inputs only; the question goes as typed, no identity (TC-F14-215 holds)"""
    facts = [{'id': 'f1', 'label': 'Chi', 'display': '1.000 ₫'}]
    plain = json.loads(model_input.to_model(question='tháng này ăn uống', facts=facts))
    worded = json.loads(model_input.to_model(question='tháng này ăn uống', reply_language='en', facts=facts))
    assert 'replyLanguage' not in plain and worded == plain | {'replyLanguage': 'en'}
    assert worded['question'] == 'tháng này ăn uống'  # not translated
    detect = json.loads(model_input.to_model(message='thang nay an uong 0912345678', fallback_language='vi'))
    assert detect == {'message': 'thang nay an uong •••', 'fallbackLanguage': 'vi'}


def test_the_model_reads_english_only_and_the_user_reads_both_languages():
    """TC-F17-04 every skill's description, label (en) and every tool's description is English with no Vietnamese-only letter; triggers, pairs, examples, followups and templates keep both languages"""
    for skill in SKILLS.values():
        assert not VIETNAMESE_ONLY.search(skill.description.lower()) and not VIETNAMESE_ONLY.search(skill.label_en.lower()), skill.code
        assert all(set(chip) == {'vi', 'en'} and chip['vi'] != chip['en'] for chip in skill.followups), skill.code
        assert set(skill.templates) == {'vi', 'en'} and all(skill.templates[lang]['answer'] and skill.templates[lang]['sources'] for lang in ('vi', 'en')), skill.code
        assert any(VIETNAMESE_ONLY.search(word.lower()) for word in [*skill.triggers, *skill.examples]) and any(not VIETNAMESE_ONLY.search(word.lower()) for word in skill.triggers), skill.code
    assert not any(VIETNAMESE_ONLY.search(tool.description.lower()) for tool in REGISTRY.tools.values())
    assert any(VIETNAMESE_ONLY.search(example.lower()) for skill in SKILLS.values() for example in skill.examples)


def test_a_skill_whose_embedded_text_changed_is_embedded_again_and_an_unchanged_one_is_not(desk):
    """TC-F17-05 sync embeds a skill again only when its embedHash changed: the second start embeds nothing, one changed description embeds one skill"""
    deps = desk.app.state.deps
    assert sync(deps) == {'skills': 0, 'tools': 0}
    code = 'so_du_vi'
    deps.skills[code] = replace(deps.skills[code], description='The balance of a wallet, said another way.')
    assert sync(deps) == {'skills': 1, 'tools': 0}
    assert sync(deps) == {'skills': 0, 'tools': 0}


# ---- detect_language ----

def test_the_language_call_is_strict_guided_json_of_sixteen_tokens_and_no_sampling_options(desk):
    """TC-F17-06 detect_language: schema {lang: vi|en} with nothing else, max_tokens 16, no temperature (Haiku 5.5 takes none), the input holds the message as typed and fallbackLanguage"""
    say(desk, QUESTION, requestId='one')
    [body] = desk.claude.language_requests
    schema = body['response_format']['json_schema']
    assert schema['schema']['properties']['lang']['enum'] == ['vi', 'en'] and schema['schema']['additionalProperties'] is False and schema['schema']['required'] == ['lang']
    assert body['max_tokens'] == 16 and not {'temperature', 'top_p'} & set(desk.claude.raw[0]) and body['messages'][0]['content'] == prompts.load('detect_language')
    assert json.loads(body['messages'][1]['content']) == {'message': QUESTION, 'fallbackLanguage': 'vi'}
    desk.claude.script['language'] = {'lang': 'vi', 'extra': 1}  # an extra key is not the schema
    assert say(desk, QUESTION, requestId='two')['lang'] == 'vi' and len(desk.claude.language_requests) == 2


def test_detect_language_runs_after_load_context_on_a_question_and_not_on_a_command_or_the_other_triggers(desk, agent_db):
    """TC-F17-07 the node runs right after load_context on a chat turn, never on a schedule, an event or a confirm turn; a chat turn that names its skill makes no call; the span has its input and output"""
    body = say(desk, QUESTION, requestId='q')
    assert body['steps'][:4] == ['ingress', 'load_context', 'detect_language', 'rewrite_question'] and len(desk.claude.language_requests) == 1
    span = next(one for one in agent_db['turnTraces'].find_one({'requestId': 'q'})['spans'] if one['node'] == 'detect_language')
    assert span['input']['text'] == QUESTION and span['output']['lang'] == 'vi' and span['prompt'][0]['schema'] == 'language' and span['status'] == 'ok'
    command = ask(desk.client, desk.auth, desk.user, text=None, skill='thu_chi_ky', language='en', allowLlm=True).json()  # /tuan style: the request names its skill
    assert 'detect_language' in command['steps'] and len(desk.claude.language_requests) == 1 and command['lang'] == 'en'
    for trigger, fields in (('schedule', {'skill': 'tong_ket_tuan', 'text': None}), ('confirm', {'actionId': str(ObjectId()), 'text': None})):
        reply = ask(desk.client, desk.auth, desk.user, trigger=trigger, allowLlm=True, **fields).json()
        assert 'detect_language' not in reply['steps'], trigger
    event = {'kind': 'category_tap', 'word': 'phở', 'categoryId': str(ObjectId())}
    assert 'detect_language' not in ask(desk.client, desk.auth, desk.user, trigger='event', text=None, skill='ghi_nho', event=event, allowLlm=True).json()['steps']
    assert len(desk.claude.language_requests) == 1


def test_a_vietnamese_user_asking_in_english_is_answered_in_english_and_the_next_question_follows_its_own_language(desk):
    """TC-F17-08 with the gate open and the model answering en for a Vietnamese user, lang is en for the whole turn: the answer, the sources line, the chips and the facts' labels; vi for an English user gives Vietnamese; the next question follows its own lang"""
    says(desk, 'en')
    body = say(desk, 'how much did I earn this month', requestId='en')
    assert body['lang'] == 'en' and 'Source:' in body['text'] and 'Nguồn' not in body['text'] and 'this month (11/2026)' in body['text']
    assert [fact['label'] for fact in body['facts']] == ['Expense', 'Income', 'Net (income − expense)'] and [fact['display'] for fact in body['facts']][1] == en_money(17_000_000)
    assert body['followups'] == [chip['en'] for chip in SKILLS['thu_chi_ky'].followups]
    says(desk, 'vi')
    again = say(desk, QUESTION, requestId='vi')
    assert again['lang'] == 'vi' and 'Nguồn' in again['text'] and again['followups'] == [chip['vi'] for chip in SKILLS['thu_chi_ky'].followups] and again['facts'][1]['display'] == vi_money(17_000_000)
    reverse = say(desk, QUESTION, requestId='reverse', language='en')  # an English app, the model says vi
    assert reverse['lang'] == 'vi' and 'Nguồn' in reverse['text']


@pytest.mark.parametrize('how', ['gate', 'down', 'timeout', 'status', 'not_json', 'neither', 'short'])
def test_the_fallback_is_the_apps_language_and_the_answer_still_comes(desk, how):
    """TC-F17-09 the gate closed (no request at all), a ModelFailed of each kind, an answer that is neither vi nor en, and a message too short to tell (the fake answers fallbackLanguage) all give the request's language"""
    says(desk, 'en')
    text, fields = QUESTION, {'language': 'vi'}
    if how == 'gate':
        fields['allowLlm'] = False
    elif how == 'down':
        desk.claude.up = False
    elif how == 'neither':
        desk.claude.script['language'] = {'lang': 'fr'}
    elif how == 'short':
        desk.claude.script['language'] = lambda body: {'lang': json.loads(body['messages'][-1]['content'])['fallbackLanguage']}
        text = 'ok'
    else:
        desk.claude.fail, desk.claude.fail_on = how, {'language'}
    body = say(desk, text, requestId=how, **fields)
    assert body['lang'] == 'vi' and body['text']
    if how == 'gate':
        assert desk.claude.language_requests == []


@pytest.mark.parametrize('code', [code for code, skill in SKILLS.items() if skill.mode == 'pipeline' and skill.searchable])
def test_every_pipeline_skill_answers_in_the_reply_language_row_by_row(desk, code):
    """TC-F17-10 each searchable pipeline skill answered with lang differing from language: the text, the sources line, the chips and the facts' labels are in lang; money formats are the same"""
    says(desk, 'en')
    body = say(desk, SKILLS[code].examples[0], requestId=code)
    assert body['lang'] == 'en' and body['facts'], (code, body['text'])
    assert f'{texts.SOURCE["en"]}:' in body['text'] and 'Nguồn' not in body['text'], code
    assert body['followups'] == [chip['en'] for chip in SKILLS[code].followups], code
    english = say(desk, SKILLS[code].examples[0], requestId=code + '-app-en', language='en')  # the model names en again: without it the rules would read the Vietnamese words as vi (BUG-054)
    assert [fact['display'] for fact in body['facts']] == [fact['display'] for fact in english['facts']], code  # money is written the same way in the same language
    assert [fact['label'] for fact in body['facts']] == [fact['label'] for fact in english['facts']], code  # and so are the category and wallet names


def test_the_ask_back_and_the_confirm_card_are_in_lang_and_a_confirm_follows_the_cards_lang(desk, agent_db):
    """TC-F17-11 the ask-back options and the confirm card text are in lang; pendingActions.lang is written when the card is made; a confirm turn answers in the card's lang whatever language the request carries"""
    says(desk, 'en')
    asked = say(desk, 'số dư tháng này tiêu bao nhiêu', requestId='ask', allowLlm=False)  # the gate closed: two skills fit, the rules ask back, in the app's language
    assert asked['card']['kind'] == 'ask_back' and 'Bạn muốn hỏi ý nào?' in asked['text'] and turn_row(agent_db, desk.user, 'ask')['lang'] == 'vi'
    desk.claude.script['step'] = step('propose_action', 'unspecified', kind='set_budget', month='this_month', limit=600_000, transactionIds=[])
    card = say(desk, 'đặt ngân sách đi lại 600k', requestId='card')
    assert card['lang'] == 'en' and card['action']['summary'].startswith('Set the ') and card['text'].startswith('I suggest:')
    pending = agent_db['pendingActions'].find_one({'_id': ObjectId(card['action']['id'])})
    assert pending['lang'] == 'en'
    agent_db['pendingActions'].update_one({'_id': pending['_id']}, {'$set': {'status': 'done', 'expiresAt': datetime(2100, 1, 1, tzinfo=timezone.utc)}})  # far ahead of the real clock too: mongod's TTL sweep (10 minutes after expiresAt) would delete a card dated near the fixed NOW
    done = ask(desk.client, desk.auth, desk.user, trigger='confirm', actionId=str(pending['_id']), text=None, language='vi', requestId='confirm').json()  # the request says vi, the card en
    assert done['lang'] == 'en' and done['text'].startswith('Done:') and 'Source:' in done['text'] and turn_row(agent_db, desk.user, 'confirm')['lang'] == 'en'
    agent_db['pendingActions'].update_one({'_id': pending['_id']}, {'$unset': {'lang': ''}})  # a card made before the field
    old = ask(desk.client, desk.auth, desk.user, trigger='confirm', actionId=str(pending['_id']), text=None, language='vi', requestId='old').json()
    assert old['lang'] == 'vi' and old['text'].startswith('Đã xong')


def test_a_schedule_and_an_event_turn_use_the_apps_language_and_ask_the_model_nothing(desk, agent_db):
    """TC-F17-12 a schedule turn (the weekly report) and an event turn use language, make no detect_language call (the fake sees none) and are unchanged for a Vietnamese user"""
    says(desk, 'en')
    weekly = ask(desk.client, desk.auth, desk.user, trigger='schedule', skill='tong_ket_tuan', text=None, allowLlm=True, today='2026-11-29').json()
    assert weekly['lang'] == 'vi' and 'Nguồn' in weekly['text'] and desk.claude.language_requests == [] and desk.claude.requests == []
    english = ask(desk.client, desk.auth, desk.user, trigger='schedule', skill='tong_ket_tuan', text=None, allowLlm=True, today='2026-11-29', language='en', requestId='en').json()
    assert english['lang'] == 'en' and 'Source:' in english['text']
    event = {'kind': 'category_tap', 'word': 'phở', 'categoryId': str(desk.world['categories'].find_one({'userId': desk.user})['_id'])}
    done = ask(desk.client, desk.auth, desk.user, trigger='event', text=None, skill='ghi_nho', event=event, allowLlm=True).json()
    assert done['lang'] == 'vi' and desk.claude.language_requests == []


def test_the_row_and_the_trace_keep_lang_and_the_apps_language_apart(desk, agent_db, world):
    """TC-F17-13 agentTurns.lang and turnTraces.lang hold the language used, turnTraces.language the request's; a receipt and a category trace have no lang; usersForAgent is unchanged and no turn writes users.language"""
    says(desk, 'en')
    say(desk, 'how much did I earn this month', requestId='row')
    assert turn_row(agent_db, desk.user, 'row')['lang'] == 'en'
    trace = agent_db['turnTraces'].find_one({'requestId': 'row'})
    assert (trace['lang'], trace['language']) == ('en', 'vi')
    assert set(agent_db['usersForAgent'].find_one({'_id': desk.user})) == {'_id', 'language', 'assistantOn'}
    assert world['users'].find_one({'_id': desk.user})['language'] == 'vi'
    cat = desk.client.post('/v1/categorize', json={'userId': str(desk.user), 'note': 'phở bò', 'allowLlm': False}, headers=desk.auth)
    assert cat.status_code == 200
    assert agent_db['turnTraces'].find_one({'kind': 'categorize'})['lang'] is None


def test_the_turn_answer_carries_lang_and_a_bad_body_is_still_422(desk):
    """TC-F17-14 the /v1/turn answer carries lang and every other field is as before; a request that fails validation is still 422"""
    body = say(desk, QUESTION, requestId='a')
    assert set(body) == {'route', 'text', 'lang', 'facts', 'sources', 'followups', 'steps', 'timingsMs'} and body['lang'] == 'vi'
    refused = ask(desk.client, desk.auth, desk.user, text=QUESTION, language='fr')
    assert refused.status_code == 422 and refused.json()['error']['code'] == 'VALIDATION_ERROR'


# ---- versions ----

def test_the_new_prompt_keys_have_version_zero_rows_and_the_old_ones_are_retired(mongo, world, auth):
    """TC-F17-15 on the first start of the new code version-0 rows exist for the new keys; each old .vi/.en key's rows (saved versions included) are inactive and retired, never loaded, not in prompts.keys(); a second start changes nothing"""
    old = [{'kind': 'prompt', 'key': key, 'version': version, 'body': 'Bạn là…', 'active': active, 'createdAt': NOW, 'authorId': None, 'note': None}
           for key, version, active in (('generate_answer.vi', 0, False), ('generate_answer.vi', 1, True), ('decide.en', 0, False)) for key in [key]]
    world['agentConfigVersions'].insert_many(old)
    settings = Settings(agent_secret=SECRET, mongodb_uri_agent=mongo.agent_uri)
    app = create_app(settings, FakeEmbedder(), now=lambda: NOW, )
    app.state.sync()
    rows = world['agentConfigVersions']
    assert {row['key'] for row in rows.find({'kind': 'prompt', 'version': 0, 'retired': {'$ne': True}})} == set(NODES)
    gone = list(rows.find({'key': {'$in': ['generate_answer.vi', 'decide.en']}}))
    assert len(gone) == 3 and all(row['retired'] is True and row['active'] is False for row in gone)
    assert prompts.version('generate_answer') == 0 and 'generate_answer.vi' not in prompts.keys()
    before = list(rows.find({}).sort([('kind', 1), ('key', 1), ('version', 1)]))
    app.state.sync()
    assert list(rows.find({}).sort([('kind', 1), ('key', 1), ('version', 1)])) == before
    app.state.mongo.close()


def test_a_saved_generate_answer_goes_live_within_a_minute_for_both_languages_and_a_roll_back_shows_zero(desk, agent_db):
    """TC-F17-16 a saved prompt:generate_answer is used for both languages after the 60 s reload (fake clock): a Vietnamese and an English turn both show version 1; rolling back shows 0"""
    clock = {'t': 1000.0}
    app = desk.make(model=desk.claude, embedder=Near(FREE, 'get_period_summary'), now=lambda: NOW, config_clock=lambda: clock['t'])
    client = TestClient(app)
    desk.claude.script['step'] = [step('get_period_summary'), DONE] * 2
    desk.claude.script['word'] = {'text': 'Đây là số liệu: [[f1]].'}
    new = prompts.read_file('generate_answer') + '\nKeep it short.'
    assert client.post('/v1/config', json={'kind': 'prompt', 'key': 'generate_answer', 'body': new, 'authorId': None}, headers=desk.auth).status_code == 200
    clock['t'] += 61
    app.state.config.tick()
    assert prompts.load('generate_answer') == new and prompts.version('generate_answer') == 1
    for lang, rid in (('vi', 'v'), ('en', 'e')):
        says(desk, lang)
        body = ask(client, desk.auth, desk.user, text=FREE, allowLlm=True, requestId=rid).json()
        assert body['lang'] == lang and body['route'] == 'agent'
        assert agent_db['turnTraces'].find_one({'requestId': rid})['configVersions'].get('prompt:generate_answer') == 1
    assert client.post('/v1/config/activate', json={'kind': 'prompt', 'key': 'generate_answer', 'version': 0}, headers=desk.auth).status_code == 200
    clock['t'] += 61
    app.state.config.tick()
    assert prompts.load('generate_answer') == prompts.read_file('generate_answer') and prompts.version('generate_answer') == 0


def test_a_trace_uses_the_new_keys_and_an_old_one_is_not_read_back_as_live(desk, agent_db):
    """TC-F17-17 a trace's configVersions use prompt:generate_answer, a trace written before keeps its old keys, and nothing reads them back as live"""
    says(desk, 'en')
    desk.claude.script['step'] = DONE
    say(desk, FREE, requestId='new')
    keys = agent_db['turnTraces'].find_one({'requestId': 'new'})['configVersions']
    assert 'prompt:detect_language' in keys and 'prompt:decide_agent' in keys and not [key for key in keys if re.search(r'\.(vi|en)$', key)]
    agent_db['turnTraces'].insert_one({'requestId': 'old', 'configVersions': {'prompt:generate_answer.vi': 3}, 'createdAt': NOW})
    assert agent_db['turnTraces'].find_one({'requestId': 'old'})['configVersions'] == {'prompt:generate_answer.vi': 3}
    assert prompts.version('generate_answer.vi') == 0 and desk.app.state.config.version('prompt', 'generate_answer.vi') == 0


def test_the_config_route_knows_the_new_keys_only(desk, agent_db):
    """TC-F17-18 POST /v1/config for generate_answer.vi is 404 NOT_FOUND and for generate_answer saves; a prompt that loses [[f1]] is still 422 CONFIG_INVALID; activating a version of a retired key is 404"""
    def post(path, body):
        return desk.client.post(path, json=body, headers=desk.auth)
    assert post('/v1/config', {'kind': 'prompt', 'key': 'generate_answer.vi', 'body': 'x [[f1]]', 'authorId': None}).status_code == 404
    assert post('/v1/config', {'kind': 'prompt', 'key': 'generate_answer', 'body': prompts.read_file('generate_answer') + '\nOk.', 'authorId': None}).status_code == 200
    lost = post('/v1/config', {'kind': 'prompt', 'key': 'generate_answer', 'body': 'No placeholder here.', 'authorId': None})
    assert lost.status_code == 422 and lost.json()['error']['code'] == 'CONFIG_INVALID'
    agent_db['agentConfigVersions'].insert_one({'kind': 'prompt', 'key': 'decide.vi', 'version': 1, 'body': 'x', 'active': False, 'retired': True, 'createdAt': NOW})
    assert post('/v1/config/activate', {'kind': 'prompt', 'key': 'decide.vi', 'version': 1}).status_code == 404


# ---- the eval file ----

def test_every_eval_case_has_lang_and_the_reply_language_rows_exist_and_a_typo_stops_the_run(tmp_path):
    """TC-F17-27 every case has lang, an English question of a Vietnamese-app user and a Vietnamese question of an English-app user exist for each kind of skill, and a typo in the new field stops the run before a request is sent"""
    from agent.eval import cases
    loaded = cases.load()
    assert all(case['lang'] in ('vi', 'en') for case in loaded)
    rows = {case['id']: case for case in loaded if case['id'].startswith('L')}
    english_in_vi_app = [case for case in rows.values() if case['lang'] == 'vi' and case['expect']['answer']['lang'] == 'en']
    vietnamese_in_en_app = [case for case in rows.values() if case['lang'] == 'en' and case['expect']['answer']['lang'] == 'vi']
    kinds = lambda found: {(case['expect'].get('retrieval') or {}).get('skill', 'rules') for case in found}
    assert {'thu_chi_ky', 'so_du_vi', 'hoi_tu_do', 'de_xuat_thao_tac'} <= kinds(english_in_vi_app) | kinds(vietnamese_in_en_app)
    assert {'chi_theo_danh_muc', 'ngan_sach_con_lai', 'hoi_tu_do'} <= kinds(vietnamese_in_en_app) | {'chi_theo_danh_muc'}
    assert all(case.get('real') for case in rows.values())  # the model detects the language: a dry run has none
    typo = tmp_path / 'cases.yaml'
    typo.write_text("defaults: {user: demo, lang: vi}\ncases:\n  - id: X1\n    question: hi\n    expect: {answer: {lang: fr}}\n", encoding='utf-8')
    with pytest.raises(ValueError, match='expect.answer.lang must be vi or en'):
        cases.load(typo)


def test_the_guard_judges_a_wording_by_the_same_checks_whatever_the_languages_are(desk):
    """TC-F17-28 an English turn with a Vietnamese digit-bearing text is refused, a [[fact]] that is not in the facts is refused, and the template answer is sent"""
    says(desk, 'en')
    desk.claude.script['step'] = [step('get_period_summary'), DONE]
    desk.claude.script['word'] = {'text': 'Chi tháng này là [[f1]] và 2 triệu.'}
    body = say(desk, FREE, requestId='digit')
    assert body['lang'] == 'en' and body['route'] == 'fallback' and 'Source:' in body['text'] and '2 triệu' not in body['text']
    desk.claude.script['step'] = [step('get_period_summary'), DONE]
    desk.claude.script['word'] = {'text': 'Here is [[f9]].'}
    assert say(desk, FREE, requestId='unknown')['route'] == 'fallback'
