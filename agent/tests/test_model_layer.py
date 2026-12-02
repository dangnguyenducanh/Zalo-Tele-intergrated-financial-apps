# T63: the model layer of the agent service (docs/02 §2.11.3 `decide` and `rewrite_question`, §2.11.4; docs/07 §7.9.2, §7.9.3).
# The real agent.llm.ChatModel runs against fake_vllm.FakeVllm (the OpenAI-compatible API on an httpx MockTransport), so the
# request we send and the answer we read are the real ones and nothing needs a GPU. The existing FakeChatModel of
# turn_helpers still fails the test on any use: every rules-only test of the earlier cards keeps running with it.
import json
import logging
import re
import time
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from bson import ObjectId
from fastapi.testclient import TestClient

from agent import graph
from agent.config import ConfigError, Settings
from agent.skills import load_skills
from agent.tools import default_registry
from fake_vllm import BASE_URL, MODEL, FakeVllm
from turn_helpers import NOW, ask, fixture_balance, make_user, seed_stats, seed_wallets, turn_row, vi_money

ROOT = Path(__file__).resolve().parents[2]
SKILLS = load_skills(default_registry())
CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # so_du_vi by "số dư", thu_chi_ky by "tiêu" and "bao nhiêu": two skills fit, none decides
LINKED = 'momo ăn uống số dư tiêu'  # a wallet and a category named, three skills fit (chi_theo_danh_muc among them)
FIND = ['ingress', 'load_context', 'detect_language', 'rewrite_question', 'recall_memory', 'find_skills']
PIPELINE = [*FIND, 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
ASK_BACK = [*FIND, 'decide', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
PERIODS = ['unspecified', 'today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month']


@pytest.fixture
def desk(turn_app, world, auth):
    """A user with the fixture's November and two wallets, an app whose model is the fake vLLM, and a clock a test can move."""
    user = make_user(world)
    seed_stats(world, user)
    wallets = seed_wallets(world, user)
    vllm, clock = FakeVllm(), {'now': NOW}
    app = turn_app(chat_model=vllm.chat_model(), now=lambda: clock['now'])
    return SimpleNamespace(user=user, wallets=wallets, app=app, client=TestClient(app), vllm=vllm, auth=auth, clock=clock, make=turn_app, world=world)


def say(desk, text, user=None, **fields):
    """A web question with the model gate open on Express's side, unless the test closes it."""
    return ask(desk.client, desk.auth, user or desk.user, text=text, **({'allowLlm': True} | fields)).json()


def after(desk, minutes):
    desk.clock['now'] = NOW + timedelta(minutes=minutes)


def ids_of(agent_db, user, collection):
    return {row['names']['vi'] if collection == 'categories' else row['name']: str(row['_id']) for row in agent_db[collection].find({'userId': user})}


def prompt_of(body):
    """The two messages of one chat completion: the system prompt and the user's JSON."""
    system, user = body['messages']
    assert (system['role'], user['role']) == ('system', 'user')
    return system['content'], json.loads(user['content'])


def asked_back(body):
    return body.get('card', {}).get('kind') == 'ask_back'


# Since T66 a question no skill fits (a follow-up nothing carries, "xin chào bạn") goes to agent mode when the gate is open. These tests are about the rewrite and the choice, so the
# model there says it has nothing to look up: the help text answers, with route fallback (docs/04 §4.11), and the tests count the calls of the task they are about.
AGENT_STOP = {'tool': 'answer', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified', 'type': 'expense', 'measure': 'sum', 'groupBy': 'none'}


def called(desk, task):
    """How many chat completions of `task` ('choose', 'rewrite', 'step', 'word') the fake vLLM got."""
    return sum(body['response_format']['json_schema']['name'] == task for body in desk.vllm.requests)


# ---- choose: the model picks among the top 3 ----

def test_when_two_skills_fit_and_the_gate_is_open_the_model_picks_one_of_the_top_three(desk, agent_db):
    """TC-F14-210 `decide` makes one guided-JSON call whose enums hold only the top 3 skills, the user's category and wallet ids and the allowed periods; the picked skill runs by its tools and the answer is its template"""
    closed = say(desk, CHOOSE, requestId='closed', allowLlm=False)
    offered = [option['skill'] for option in turn_row(agent_db, desk.user, 'closed')['askBack']['options']]
    assert asked_back(closed) and len(offered) == 3 and desk.vllm.requests == [] and desk.vllm.checks == 0
    desk.vllm.script['choose'] = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    body = say(desk, CHOOSE, requestId='open')
    assert len(desk.vllm.requests) == 1
    system, payload = prompt_of(desk.vllm.requests[0])
    schema = desk.vllm.requests[0]['response_format']['json_schema']['schema']
    assert schema['properties']['skill']['enum'] == offered or set(schema['properties']['skill']['enum']) == set(offered)
    assert set(schema['properties']['categoryIds']['items']['enum']) == set(ids_of(agent_db, desk.user, 'categories').values())
    assert set(schema['properties']['walletIds']['items']['enum']) == set(ids_of(agent_db, desk.user, 'wallets').values())
    assert schema['properties']['period']['enum'] == PERIODS and set(schema['required']) == {'skill', 'categoryIds', 'walletIds', 'period'}
    assert schema['additionalProperties'] is False
    assert [skill['code'] for skill in payload['skills']] == offered and payload['question'] == CHOOSE and system.startswith('You are')
    assert body['route'] == 'agent' and body['steps'] == PIPELINE and 'card' not in body
    assert [f['display'] for f in body['facts']] == [vi_money(fixture_balance()), vi_money(650_000), vi_money(0), vi_money(fixture_balance() + 650_000)]
    assert 'Số dư hiện tại' in body['text'] and 'Nguồn' in body['text'] and 2 <= len(body['followups']) <= 3
    row = turn_row(agent_db, desk.user, 'open')
    assert (row['skill'], row['retrieval'], row['route'], row['guard'], row['model']) == ('so_du_vi', 'choose', 'agent', 'pass', MODEL)
    assert (row['promptTokens'], row['completionTokens'], row['askBack'], row['card'], row['answer']) == (120, 18, None, None, body['text'])
    assert row['steps'] == PIPELINE and [(c['tool'], c['ok']) for c in row['toolCalls']] == [('get_wallet_balances', True)]
    desk.vllm.script['choose'] = {'skill': 'thu_chi_ky', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    other = say(desk, CHOOSE, requestId='other')
    assert [f['display'] for f in other['facts']] == [vi_money(1_100_000), vi_money(17_000_000), vi_money(15_900_000)] and 'tháng này (11/2026)' in other['text']


def test_the_model_fills_only_what_the_words_left_open_and_every_id_is_the_users_own(desk, agent_db):
    """TC-F14-210 A period the model names is used when the words named none and ignored when they did; its ids add to the linked rows once each; the answer still names the filter and what was skipped"""
    ids = ids_of(agent_db, desk.user, 'categories')
    wallet = ids_of(agent_db, desk.user, 'wallets')['MoMo']
    desk.vllm.script['choose'] = {'skill': 'chi_theo_danh_muc', 'categoryIds': [ids['Ăn uống'], ids['Ăn uống']], 'walletIds': [], 'period': 'last_week'}
    body = say(desk, LINKED, requestId='fill')
    assert body['route'] == 'agent' and [(f['label'], f['display']) for f in body['facts']] == [('Ăn uống', vi_money(50_000))]  # 15.000 + 35.000 of 16-22/11
    assert 'tuần trước (16/11/2026–22/11/2026)' in body['text'] and 'Bỏ qua điều kiện: ví MoMo' in body['text']
    row = turn_row(agent_db, desk.user, 'fill')
    assert row['toolCalls'][0]['args']['categoryIds'] == [ids['Ăn uống']] and row['toolCalls'][0]['args']['start'] == '2026-11-16'
    named = say(desk, f'{LINKED} tháng này', requestId='named')  # "tháng này" is in the words: the model is asked, its period is ignored
    assert len(desk.vllm.requests) == 2 and [(f['label'], f['display']) for f in named['facts']] == [('Ăn uống', vi_money(215_000))] and 'tháng này (11/2026)' in named['text']
    desk.vllm.script['choose'] = {'skill': 'chi_theo_danh_muc', 'categoryIds': [ids['Đi lại']], 'walletIds': [wallet], 'period': 'unspecified'}
    more = say(desk, 'chi theo danh mục số dư', requestId='more')  # no category or wallet in the words: the model's ids are used and said in the answer
    assert more['route'] == 'agent' and [(f['label'], f['display']) for f in more['facts']] == [('Đi lại', vi_money(85_000))] and 'Bỏ qua điều kiện: ví MoMo' in more['text']


# ---- follow-ups: the model only rewrites, and only what the previous turn carries ----

def test_a_follow_up_is_rewritten_into_a_question_that_stands_alone_and_answered(desk, agent_db):
    """TC-F14-211 "còn tuần trước?" after "tháng này ăn uống hết bao nhiêu?" in the same thread makes one rewrite call from the previous turn's skill, category and period, and the rules answer the standalone question; another thread carries nothing"""
    first = say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId='first')
    assert first['route'] == 'rules' and desk.vllm.requests == [] and desk.vllm.checks == 1 and len(desk.vllm.language_requests) == 1  # a question the rules read asks the model nothing but its language (T88)
    after(desk, 1)
    desk.vllm.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    body = say(desk, 'còn tuần trước?', requestId='follow')
    assert len(desk.vllm.requests) == 1
    system, payload = prompt_of(desk.vllm.requests[0])
    assert desk.vllm.requests[0]['response_format']['json_schema']['name'] == 'rewrite' and payload['question'] == 'còn tuần trước?'
    assert payload['previous'] == {'question': 'tháng này ăn uống hết bao nhiêu?', 'skill': 'Chi theo danh mục', 'categories': ['Ăn uống'], 'wallets': []}
    assert payload['facts'] == [{'id': 'period', 'label': 'Kỳ của câu hỏi trước', 'display': '11/2026'}] and 'stands alone' in system
    assert body['route'] == 'agent' and body['steps'] == PIPELINE and [(f['label'], f['display']) for f in body['facts']] == [('Ăn uống', vi_money(50_000))]
    assert 'tuần trước (16/11/2026–22/11/2026)' in body['text']
    row = turn_row(agent_db, desk.user, 'follow')
    assert (row['question'], row['standalone'], row['skill'], row['retrieval'], row['route'], row['model']) == (
        'còn tuần trước?', 'Tuần trước ăn uống hết bao nhiêu?', 'chi_theo_danh_muc', 'direct', 'agent', MODEL)
    assert (row['promptTokens'], row['completionTokens']) == (120, 18)
    desk.vllm.script['step'] = AGENT_STOP
    elsewhere = say(desk, 'còn tuần trước?', requestId='elsewhere', threadKey='another-thread')  # nothing to carry here: no rewrite call, the text is read as it is (and goes to agent mode)
    assert called(desk, 'rewrite') == 1 and elsewhere['route'] == 'fallback' and elsewhere['facts'] == [] and 'Mình trả lời được' in elsewhere['text']
    assert turn_row(agent_db, desk.user, 'elsewhere')['standalone'] == 'còn tuần trước?'


def test_a_follow_up_in_english_and_one_whose_rewrite_is_the_same_question_are_answered_too(desk, agent_db):
    """TC-F14-211 "and yesterday?" is a follow-up in English (the prompt is the English one); a model that gives the question back unchanged changes nothing and the route stays rules"""
    say(desk, 'how much did I spend on an uong this month', language='en', requestId='first')
    after(desk, 2)
    desk.vllm.script['rewrite'] = {'question': 'How much did I spend on an uong yesterday?'}
    body = say(desk, 'and yesterday?', language='en', requestId='follow')
    system, payload = prompt_of(desk.vllm.requests[0])
    assert system.startswith('You') and payload['previous']['skill'] == 'Spending by category' and payload['facts'][0]['label'] == 'Period of the previous question'
    assert [f['display'] for f in body['facts']] == ['₫0'] and body['route'] == 'agent' and 'yesterday (24/11/2026)' in body['text']
    desk.vllm.script['rewrite'] = {'question': 'and yesterday?'}
    desk.vllm.script['step'] = AGENT_STOP
    same = say(desk, 'and yesterday?', language='en', requestId='same')
    row = turn_row(agent_db, desk.user, 'same')
    assert (row['standalone'], row['skill'], row['model']) == ('and yesterday?', 'hoi_tu_do', MODEL) and same['route'] == 'fallback' and called(desk, 'rewrite') == 3  # the same words: asked twice (TC-F14-310), the rules read them as typed


def test_a_rewrite_that_loses_what_the_user_named_is_asked_again_and_never_used_as_it_is(desk, agent_db):
    """TC-F14-310 A rewrite that gives the follow-up back, drops the category the user named or the period it asked for, or keeps another period than the one the user left alone is refused by the rules; the model is asked once more (sampled), and a second no-good answer leaves the words as typed"""
    first = 'tháng này ăn uống hết bao nhiêu?'
    for number, (earlier, typed, bad, good, label) in enumerate([
            (first, 'còn đi lại thì sao?', 'còn đi lại thì sao?', 'Tháng này đi lại hết bao nhiêu?', 'Đi lại'),  # the follow-up given back
            (first, 'còn đi lại?', 'Tháng này ăn uống hết bao nhiêu?', 'Tháng này đi lại hết bao nhiêu?', 'Đi lại'),  # the category the user named is gone
            (first, 'còn tuần trước?', 'Tháng trước ăn uống hết bao nhiêu?', 'Tuần trước ăn uống hết bao nhiêu?', 'Ăn uống'),  # the period they named is another one
            ('tuần trước ăn uống hết bao nhiêu?', 'còn đi lại?', 'Tháng này đi lại hết bao nhiêu?', 'Tuần trước đi lại hết bao nhiêu?', 'Đi lại')]):  # the period they left alone changed
        say(desk, earlier, requestId=f'first-{number}')
        after(desk, 2 * number + 1)
        before = called(desk, 'rewrite')
        desk.vllm.script['rewrite'] = [{'question': bad}, {'question': good}]
        body = say(desk, typed, requestId=f'follow-{number}')
        row = turn_row(agent_db, desk.user, f'follow-{number}')
        assert called(desk, 'rewrite') - before == 2 and (row['standalone'], row['route'], row['skill']) == (good, 'agent', 'chi_theo_danh_muc') and [f['label'] for f in body['facts']] == [label]
        after(desk, 2 * number + 2)
    first_ask, second_ask = [b for b in desk.vllm.requests if b['response_format']['json_schema']['name'] == 'rewrite'][:2]
    assert first_ask['temperature'] == 0.2 and second_ask['temperature'] == 0.7 and second_ask['top_p'] == 0.8  # the second ask is the sampled one
    say(desk, first, requestId='first-bad')
    after(desk, 9)
    before = called(desk, 'rewrite')
    desk.vllm.script['rewrite'] = [{'question': 'Tháng này ăn uống hết bao nhiêu?'}, {'question': 'Tháng này ăn uống hết bao nhiêu?'}]
    desk.vllm.script['step'] = AGENT_STOP
    refused = say(desk, 'còn đi lại?', requestId='refused')
    row = turn_row(agent_db, desk.user, 'refused')
    assert called(desk, 'rewrite') - before == 2 and (row['standalone'], row['route'], row['skill'], row['model']) == ('còn đi lại?', 'fallback', 'hoi_tu_do', MODEL) and refused['facts'] == []
    after(desk, 10)
    say(desk, first, requestId='first-down')
    after(desk, 11)
    before = called(desk, 'rewrite')
    desk.vllm.fail, desk.vllm.fail_on = 'status', {'rewrite'}
    say(desk, 'còn đi lại?', requestId='down')
    assert called(desk, 'rewrite') - before == 1  # a model that failed is not asked again


@pytest.mark.parametrize('text,follow', [
    ('còn tuần trước?', True), ('Còn tháng trước', True), ('thế còn đi lại', True), ('vậy còn momo?', True), ('con thang truoc', True),
    ('and last week?', True), ('What about food', True), ('how about this week', True), ('also food', True),
    ('tuần trước?', False), ('tháng này thu bao nhiêu', False), ('momo còn bao nhiêu', False), ('how much did I spend', False), ('contacts', False), ('', False)])
def test_what_counts_as_a_follow_up_is_a_word_at_the_start(text, follow):
    """TC-F14-211 A follow-up starts with còn, thế còn, vậy còn, and, what about, how about or also (case and accents ignored); a question that merely has còn inside, or no marker, is not one"""
    from agent.followup import is_follow_up

    assert is_follow_up(text) is follow


def test_a_rewrite_that_brings_a_number_the_user_never_wrote_is_refused(desk, agent_db):
    """TC-F14-211 A rewritten question may use only the digits of what the user typed and of the previous question; "năm 2025" or "tháng 3" from the model changes nothing"""
    for number, wrote in enumerate(['Năm 2025 ăn uống hết bao nhiêu?', 'Tháng 3 ăn uống hết bao nhiêu?']):
        say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId=f'first-{number}')  # each follow-up has an answer to follow: a refused one leaves none
        after(desk, 2 * number + 1)
        desk.vllm.script['rewrite'] = {'question': wrote}
        desk.vllm.script['step'] = AGENT_STOP
        body = say(desk, 'còn tuần trước?', requestId=f'bad-{number}')
        row = turn_row(agent_db, desk.user, f'bad-{number}')
        assert (row['standalone'], row['route'], row['model']) == ('còn tuần trước?', 'fallback', MODEL) and body['facts'] == []  # it ran (its tokens are counted), its words were not used
        assert (row['promptTokens'], row['completionTokens']) == (360, 54)  # the rewrite asked twice (TC-F14-310) and the agent mode's one round that found nothing to look up
        after(desk, 2 * number + 2)
    assert called(desk, 'rewrite') == 4
    say(desk, 'tháng 10 ăn uống hết bao nhiêu?', requestId='first-oct')  # the digits the user did write, in the follow-up or in the question before it, are fine
    after(desk, 5)
    desk.vllm.script['rewrite'] = {'question': 'Tháng 9 ăn uống hết bao nhiêu?'}
    september = say(desk, 'còn tháng 9?', requestId='september')
    after(desk, 6)
    desk.vllm.script['rewrite'] = {'question': 'Tháng 10 đi lại hết bao nhiêu?'}
    say(desk, 'tháng 10 ăn uống hết bao nhiêu?', requestId='first-oct-2')
    after(desk, 7)
    october = say(desk, 'còn đi lại?', requestId='october')
    assert turn_row(agent_db, desk.user, 'september')['standalone'] == 'Tháng 9 ăn uống hết bao nhiêu?' and september['route'] == 'agent' and 'tháng 9/2026' in september['text']
    assert turn_row(agent_db, desk.user, 'october')['standalone'] == 'Tháng 10 đi lại hết bao nhiêu?' and october['route'] == 'agent' and 'tháng 10/2026' in october['text']


def test_a_rewrite_never_becomes_the_text_a_search_looks_for(desk, agent_db):
    """TC-F14-211 When a follow-up is rewritten into a search, the words searched are the user's own ("còn tuần trước?" has none), never the model's: the skill asks what to find"""
    say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId='first')
    after(desk, 1)
    desk.vllm.script['rewrite'] = {'question': 'Tìm bún chả tuần trước'}
    body = say(desk, 'còn tuần trước?', requestId='search')
    row = turn_row(agent_db, desk.user, 'search')
    assert row['standalone'] == 'Tìm bún chả tuần trước' and row['skill'] == 'tim_giao_dich' and row['toolCalls'] == [] and 'bún' not in body['text'] and 'còn' not in body['text']
    assert body['text'].startswith('Bạn muốn tìm gì?')


def start_thread(desk, text='tháng này ăn uống hết bao nhiêu?', **fields):
    say(desk, text, requestId='first', **fields)
    after(desk, 1)
    desk.vllm.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}


def nothing_carried(desk, agent_db, text='còn tuần trước?', request_id='follow', user=None, **fields):
    desk.vllm.script['step'] = AGENT_STOP
    body = say(desk, text, requestId=request_id, user=user, **fields)
    row = turn_row(agent_db, user or desk.user, request_id)
    assert called(desk, 'rewrite') == 0 and (row['standalone'], row['route'], row['skill']) == (text, 'fallback', 'hoi_tu_do')  # no rewrite call, the text read as it is: agent mode finds nothing to look up
    assert body['facts'] == [] and 'Mình trả lời được' in body['text']  # the help text: nothing of the old turn is in it
    return body


def test_a_category_deleted_since_the_previous_turn_is_not_carried(desk, agent_db):
    """TC-F14-212 The previous turn's category was deleted: its carried id fails the check against the user's live categories, so there is no rewrite call"""
    start_thread(desk)
    desk.world['categories'].update_one({'userId': desk.user, 'names.vi': 'Ăn uống'}, {'$set': {'deletedAt': NOW}})
    nothing_carried(desk, agent_db)


def test_a_wallet_deleted_since_the_previous_turn_is_not_carried(desk, agent_db):
    """TC-F14-212 Same for a wallet the previous turn named"""
    start_thread(desk, 'momo còn bao nhiêu?')
    desk.world['wallets'].update_one({'userId': desk.user, 'name': 'MoMo'}, {'$set': {'deletedAt': NOW}})
    nothing_carried(desk, agent_db)


def test_a_skill_disabled_since_the_previous_turn_is_not_carried(desk, agent_db):
    """TC-F14-212 The previous turn's skill is disabled now (and a skill that is not a pipeline skill is never one): no rewrite"""
    start_thread(desk)
    off = desk.make(chat_model=desk.vllm.chat_model(), now=lambda: desk.clock['now'], skills={**SKILLS, 'chi_theo_danh_muc': replace(SKILLS['chi_theo_danh_muc'], enabled=False)})
    desk.client = TestClient(off)
    nothing_carried(desk, agent_db)


def test_another_users_turn_in_the_same_thread_is_never_read(desk, world, agent_db):
    """TC-F14-212 Two users share a channel and a threadKey; the second one's "còn tuần trước?" finds nothing of the first one's turn, makes no rewrite call and shows nothing of it"""
    start_thread(desk)
    other = make_user(world, email='b@example.com')
    seed_stats(world, other, scale=3)
    nothing_carried(desk, agent_db, user=other, request_id='other')
    assert vi_money(215_000) not in turn_row(agent_db, other, 'other')['answer'] and vi_money(645_000) not in turn_row(agent_db, other, 'other')['answer']


def test_an_old_turn_and_a_turn_without_a_skill_are_not_followed_up(desk, agent_db):
    """TC-F14-212 Eleven minutes later, or after an answer that was only the help text, there is nothing to follow: no rewrite call"""
    start_thread(desk)
    after(desk, 11)
    nothing_carried(desk, agent_db, request_id='late')
    after(desk, 12)
    say(desk, 'xin chào bạn', requestId='help')  # no skill ran: the latest turn of the thread carries nothing
    after(desk, 13)
    nothing_carried(desk, agent_db, request_id='after-help')


def test_a_search_and_a_text_without_a_marker_are_not_followed_up(desk, agent_db):
    """TC-F14-212 A search is not followed up (its words are the user's own to keep), and a text that does not start with a follow-up word is a question of its own"""
    start_thread(desk, 'tìm phở')
    nothing_carried(desk, agent_db, request_id='search')
    start_thread_text = 'tháng này ăn uống hết bao nhiêu?'
    after(desk, 3)
    say(desk, start_thread_text, requestId='again')
    after(desk, 4)
    nothing_carried(desk, agent_db, text='tuần trước?', request_id='no-marker')


# ---- the gate ----

def test_a_closed_gate_never_calls_the_model_and_the_rules_answer_as_in_stage_r(desk, agent_db, monkeypatch):
    """TC-F14-213 With allowLlm false, the user's switch off, vLLM down or not serving the model, too little time left or the daily cap reached, a turn that needs the model makes no chat completion: the pair asks back, an unknown question gets the help text, a pipeline question is answered by rules; open, the model is called once"""
    def closed(request_id, **fields):
        body = say(desk, CHOOSE, requestId=request_id, **fields)
        row = turn_row(agent_db, desk.user, request_id)
        assert desk.vllm.requests == [] and (row['route'], row['model']) == ('rules', None), request_id
        return body

    assert asked_back(closed('allow', allowLlm=False)) and desk.vllm.checks == 0  # Express closed it: not even a health check
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': False}})
    assert asked_back(closed('switch')) and desk.vllm.checks == 0  # the user's own switch, read from the view
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': True}})
    desk.vllm.up = False
    assert asked_back(closed('down'))
    desk.vllm.up, desk.vllm.listed = True, ['another-model']
    assert asked_back(closed('wrong-model')) and desk.vllm.checks == 1  # asked once for the whole request: the language call's gate and the choice's share the answer
    desk.vllm.listed = [MODEL]
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 1)  # a turn with a second left is no time for a model
    assert asked_back(closed('late'))
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 40)
    monkeypatch.setitem(graph.CAPS, 'web', 0)
    capped = say(desk, CHOOSE, requestId='capped')
    assert desk.vllm.requests == [] and capped['route'] == 'capped' and 'câu hỏi hôm nay' in capped['text'] and capped['facts'] == [] and not asked_back(capped)  # the cap line, no tool, no model
    monkeypatch.setitem(graph.CAPS, 'web', 30)
    unknown = say(desk, 'cho mình xem tình hình chung nhé', requestId='unknown', allowLlm=False)  # nothing fits and the gate is shut: the help text, no call (open, it is agent mode: T66, TC-F14-232); T90: a greeting is small talk now and gets its template
    assert desk.vllm.requests == [] and 'Mình trả lời được' in unknown['text'] and unknown['route'] == 'rules'
    pipeline = say(desk, 'tháng này thu bao nhiêu', requestId='pipeline')
    assert pipeline['route'] == 'rules' and pipeline['facts'] and desk.vllm.requests == [] and desk.vllm.checks == 2  # a question the rules read asks the model only its language (T88): one more health check, no other call
    desk.vllm.script['choose'] = {'skill': 'thu_chi_ky', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    assert say(desk, CHOOSE, requestId='open')['route'] == 'agent' and len(desk.vllm.requests) == 1


def test_a_command_a_schedule_and_an_ask_back_reply_never_reach_the_model(desk, agent_db):
    """TC-F14-213 A turn that names its skill, a scheduled message and a bare 1-3 that answers an ask-back run their skill with the gate open and call no model"""
    say(desk, CHOOSE, requestId='ask', allowLlm=False)
    reply = say(desk, '1', requestId='reply')
    command = say(desk, '/visao', requestId='command', skill='giai_thich_tang_chi')
    scheduled = ask(desk.client, desk.auth, desk.user, trigger='schedule', skill='tong_ket_tuan', text=None, requestId='sched', allowLlm=True).json()
    assert reply['facts'] and command['route'] == 'rules' and scheduled['route'] == 'rules' and desk.vllm.requests == [] and desk.vllm.checks == 0


# ---- anything that goes wrong is the rules' answer ----

@pytest.mark.parametrize('fail', ['timeout', 'status', 'not_json', 'wrong_shape', 'cut'])
def test_a_model_that_fails_leaves_the_rules_answer_for_both_nodes(desk, agent_db, caplog, fail):
    """TC-F14-214 A timeout, a 503, text that is not JSON, JSON of another shape or a reply cut at the token limit: `choose` asks back and a follow-up is read as typed; the turn is a 200 with route rules, the log has the node and the class and nothing the user wrote"""
    desk.vllm.fail = fail
    desk.vllm.script['choose'] = desk.vllm.script['rewrite'] = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    with caplog.at_level(logging.INFO, logger='uvicorn.error'):
        picked = say(desk, CHOOSE, requestId='choose')
        after(desk, 1)
        say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId='first', allowLlm=False)
        after(desk, 2)
        followed = say(desk, 'còn tuần trước?', requestId='follow')
    assert asked_back(picked) and picked['route'] == 'rules' and followed['facts'] == [] and followed['route'] == 'fallback'  # the follow-up goes on to agent mode, whose model fails too
    for request_id, expected in (('choose', ('rules', None, 'pass', 0, 0)), ('follow', ('fallback', None, 'fail', 0, 0))):
        row = turn_row(agent_db, desk.user, request_id)
        assert (row['route'], row['model'], row['guard'], row['promptTokens'], row['completionTokens']) == expected
    assert turn_row(agent_db, desk.user, 'follow')['standalone'] == 'còn tuần trước?'
    reason = fail if fail in ('timeout', 'status') else 'not_json'
    lines = [r.getMessage() for r in caplog.records if 'error=' in r.getMessage()]
    assert any('node=decide' in l and f'error={reason}' in l for l in lines) and any('node=rewrite_question' in l and f'error={reason}' in l for l in lines)
    assert not any(word in r.getMessage() for r in caplog.records for word in ('số dư', 'tuần trước', 'Bạn là', 'so_du_vi'))


def test_a_reply_that_names_something_outside_the_enums_is_not_used(desk, agent_db, world):
    """TC-F14-214 The model's JSON is validated again: a skill that is not one of the three, another user's category or wallet id, an unknown period, a sixth id, an extra or a missing field → the ask-back, and nothing of the other user is read"""
    other = make_user(world, email='b@example.com')
    seed_stats(world, other)
    foreign = ids_of(agent_db, other, 'categories')['Ăn uống']
    mine = ids_of(agent_db, desk.user, 'categories')['Ăn uống']
    good = {'skill': 'chi_theo_danh_muc', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    bad = [good | {'skill': 'giai_thich_tang_chi'}, good | {'categoryIds': [foreign]}, good | {'walletIds': [str(ObjectId())]}, good | {'period': 'next_year'},
           good | {'categoryIds': [mine] * 6}, good | {'note': 'extra'}, {k: v for k, v in good.items() if k != 'period'}, good | {'skill': 'Chi theo danh mục'}]
    for number, reply in enumerate(bad):
        desk.vllm.script['choose'] = reply
        body = say(desk, LINKED, requestId=f'enum-{number}')
        row = turn_row(agent_db, desk.user, f'enum-{number}')
        assert asked_back(body) and (row['route'], row['skill']) == ('rules', None), reply
        assert foreign not in json.dumps(row['toolCalls'], default=str) and row['toolCalls'] == []
    desk.vllm.script['choose'] = good  # the same words with a clean reply are answered by the model's pick
    assert say(desk, LINKED, requestId='clean')['route'] == 'agent' and len(desk.vllm.requests) == len(bad) + 1


# ---- what the model is shown ----

def test_the_model_input_cuts_notes_hides_long_numbers_and_emails_and_holds_only_facts():
    """TC-F14-215 The serializer: the question and a note lose runs of 8+ digits (also with spaces or dots between groups) and e-mails to •••; a note is cut to 60 characters after that; ids stay whole; every period, date or figure is a {id, label, display} fact; nothing else can be put in"""
    from agent.model_input import MASK, hide, note, to_model

    assert MASK == '•••' and hide('gọi 0901234567 hoặc 0901 234 567 hay 090.123.4567 và a.b@x.com') == f'gọi {MASK} hoặc {MASK} hay {MASK} và {MASK}'
    assert hide('45k, 1.200.000 và 25/11/2026 và 7 số 1234567') == '45k, 1.200.000 và 25/11/2026 và 7 số 1234567'  # under 8 digits stays
    assert note('x' * 75) == 'x' * 60 and len(note('café ' * 40)) <= 60 and note('  tab\there \x00 control ') == 'tab here control'
    assert note('x' * 55 + '0123456789012') == 'x' * 55 + MASK and note('x' * 58 + '0123456789012') == 'x' * 58 + '••'  # hidden first, so a cut never leaves half of a number
    category_id = '65671234' + 'abcd' * 4  # an id with 8 digits in a row is not a number: ids pass through whole
    long_name = 'Ăn uống ' * 12
    body = json.loads(to_model(question='gọi 0901234567', categories=[{'id': category_id, 'name': long_name}], wallets=[], skills=[{'code': 'so_du_vi', 'label': 'Số dư', 'description': 'd'}],
                               facts=[{'id': 'period', 'label': 'Kỳ', 'display': 'tháng 11/2026'}, {'id': 'n1', 'label': 'Số', 'display': '0901234567890'}]))
    assert body['question'] == f'gọi {MASK}' and body['categories'] == [{'id': category_id, 'name': long_name[:60].rstrip()}] and body['skills'][0]['code'] == 'so_du_vi'
    assert body['facts'] == [{'id': 'period', 'label': 'Kỳ', 'display': 'tháng 11/2026'}, {'id': 'n1', 'label': 'Số', 'display': MASK}] and 'wallets' not in body
    with pytest.raises(TypeError):
        to_model(question='x', userId='65671234abcd', email='a@b.c')  # there is no way to hand over an identity


def test_both_nodes_show_the_model_no_identity_and_the_masked_question(desk, agent_db):
    """TC-F14-215 In the prompts of `decide` and `rewrite_question`: the question's long digits and e-mail are •••, a 75-character category name is cut to 60, and the user's id, name, e-mail, phone, thread key and request ids appear nowhere"""
    long_name = 'Quà tặng cho các bạn đồng nghiệp ở văn phòng nhân dịp cuối năm 2026 nè'
    desk.world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': long_name, 'en': long_name}, 'keywords': [], 'deletedAt': None})
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'phone': '0912345678', 'name': 'Nguyễn Văn Riêng Tư'}})
    desk.vllm.script['choose'] = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    desk.vllm.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    say(desk, f'{CHOOSE} 0987654321 an.private@example.com', requestId='req-secret-1', threadKey='thread-secret-9')
    after(desk, 1)
    say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId='req-secret-2', threadKey='thread-secret-9')
    after(desk, 2)
    say(desk, 'còn tuần trước? 0987654321 an.private@example.com', requestId='req-secret-3', threadKey='thread-secret-9')
    assert [b['response_format']['json_schema']['name'] for b in desk.vllm.requests] == ['choose', 'rewrite']
    prompts = desk.vllm.prompts
    assert long_name not in prompts and long_name[:60].rstrip() in prompts
    for secret in (str(desk.user), 'An Private', 'Nguyễn Văn Riêng Tư', 'an.private', 'example.com', '0987654321', '0912345678', 'thread-secret-9', 'req-secret', 'finance_agent_test', 'passwordHash', 'privatehash'):
        assert secret not in prompts, secret
    assert prompts.count('•••') >= 2
    for body in desk.vllm.requests:
        assert set(prompt_of(body)[1]) <= {'question', 'replyLanguage', 'previous', 'skills', 'categories', 'wallets', 'facts'}



# ---- the other user, the same names ----

def test_the_enums_and_the_follow_up_hold_only_the_askers_own_data(desk, world, agent_db):
    """TC-F14-217 A second user with the same category and wallet names: the schema and prompt of their `decide` hold their ids and none of the first user's, a model answer with the first user's id is refused, and their follow-up carries nothing of the first user's thread"""
    other = make_user(world, email='b@example.com')
    seed_stats(world, other, scale=3)
    seed_wallets(world, other)
    mine = {*ids_of(agent_db, desk.user, 'categories').values(), *ids_of(agent_db, desk.user, 'wallets').values()}
    theirs = {*ids_of(agent_db, other, 'categories').values(), *ids_of(agent_db, other, 'wallets').values()}
    assert not mine & theirs
    first = ids_of(agent_db, desk.user, 'categories')
    desk.vllm.script['choose'] = {'skill': 'chi_theo_danh_muc', 'categoryIds': [ids_of(agent_db, other, 'categories')['Ăn uống']], 'walletIds': [], 'period': 'unspecified'}
    stolen = say(desk, LINKED, requestId='stolen')  # the first user's model answer names the second user's category
    assert asked_back(stolen) and turn_row(agent_db, desk.user, 'stolen')['route'] == 'rules'
    desk.vllm.script['choose'] = {'skill': 'chi_theo_danh_muc', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    answer = say(desk, LINKED, user=other, requestId='theirs')
    schema = desk.vllm.requests[-1]['response_format']['json_schema']['schema']
    assert set(schema['properties']['categoryIds']['items']['enum']) | set(schema['properties']['walletIds']['items']['enum']) <= theirs
    assert not any(one in json.dumps(desk.vllm.requests[-1]) for one in mine) and [f['display'] for f in answer['facts']][:1] == [vi_money(645_000)]
    assert first['Ăn uống'] in json.dumps(desk.vllm.requests[0]) and not any(one in json.dumps(desk.vllm.requests[0]) for one in theirs)
    say(desk, 'tháng này ăn uống hết bao nhiêu?', requestId='mine-1', threadKey='shared')  # the first user's thread; the second user follows up in the same channel and thread
    after(desk, 1)
    calls = called(desk, 'rewrite')
    desk.vllm.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    desk.vllm.script['step'] = AGENT_STOP
    carried = say(desk, 'còn tuần trước?', user=other, requestId='theirs-follow', threadKey='shared')
    assert called(desk, 'rewrite') == calls and turn_row(agent_db, other, 'theirs-follow')['standalone'] == 'còn tuần trước?' and carried['facts'] == []


# ---- the client and its settings ----

def test_the_client_sends_a_non_thinking_guided_json_request_and_validates_the_answer_again(desk):
    """TC-F14-218 One chat completion: the served model, temperature 0.2, max_tokens 512, a strict json_schema made from the pydantic model, thinking off, a system and a user message; the reply is validated again, and the token counts come back"""
    from pydantic import BaseModel, ConfigDict

    from agent.llm import CALL_SECONDS, ModelFailed

    class Pick(BaseModel):
        model_config = ConfigDict(extra='forbid')  # as every schema of the graph is
        word: str

    model = desk.vllm.chat_model()
    desk.vllm.script['pick'] = {'word': 'xin'}
    answer = model.ask('pick', Pick, 'system text', 'user text', deadline=time.monotonic() + 25)
    assert answer.value == Pick(word='xin') and (answer.prompt_tokens, answer.completion_tokens) == (120, 18)
    body = desk.vllm.requests[0]
    assert (body['model'], body['temperature'], body['max_tokens']) == (MODEL, 0.2, 512)
    assert body['chat_template_kwargs'] == {'enable_thinking': False}
    assert body['response_format'] == {'type': 'json_schema', 'json_schema': {'name': 'pick', 'schema': Pick.model_json_schema(), 'strict': True}}
    assert body['messages'] == [{'role': 'system', 'content': 'system text'}, {'role': 'user', 'content': 'user text'}]
    assert desk.vllm.timeouts[0]['read'] <= CALL_SECONDS
    desk.vllm.script['pick'] = {'word': 'xin', 'extra': 1}
    with pytest.raises(ModelFailed) as extra:
        model.ask('pick', Pick, 's', 'u', deadline=time.monotonic() + 25)
    assert extra.value.reason == 'not_json'
    with pytest.raises(ModelFailed) as late:  # under 2 s left: no request at all
        model.ask('pick', Pick, 's', 'u', deadline=time.monotonic() + 1)
    assert late.value.reason == 'deadline' and len(desk.vllm.requests) == 2


def test_health_is_the_served_model_listed_and_it_is_remembered_for_a_few_seconds():
    """TC-F14-218 `healthy()` is true only when GET /models lists the model; the answer is kept for the health window; a call that failed marks the model down for that window at once"""
    from pydantic import BaseModel

    from agent.llm import ChatModel, ModelFailed

    class Pick(BaseModel):
        word: str

    vllm, now = FakeVllm(), [100.0]
    model = vllm.chat_model(health_seconds=5, clock=lambda: now[0])
    assert model.healthy() and model.healthy() and vllm.checks == 1
    vllm.up = False
    assert model.healthy() and vllm.checks == 1  # still the old answer
    now[0] += 5
    assert not model.healthy() and vllm.checks == 1  # refused: no listing came back
    vllm.up, vllm.listed = True, ['other']
    now[0] += 5
    assert not model.healthy() and vllm.checks == 2
    vllm.listed = [MODEL]
    now[0] += 5
    assert model.healthy() and vllm.checks == 3
    vllm.fail = 'timeout'
    vllm.script['pick'] = {'word': 'x'}
    with pytest.raises(ModelFailed) as slow:
        model.ask('pick', Pick, 's', 'u', deadline=time.monotonic() + 25)
    assert slow.value.reason == 'timeout' and not model.healthy() and vllm.checks == 3  # down for the window, with no new listing
    now[0] += 5
    assert model.healthy() and vllm.checks == 4 and isinstance(model, ChatModel)


def test_the_address_of_vllm_is_an_http_address_on_this_machine():
    """TC-F14-218 VLLM_BASE_URL is read from the environment; unset means no model; an address on another machine or not http(s) stops the start naming the variable only (prompts go to 127.0.0.1, never to a third party)"""
    base = {'AGENT_SECRET': 'a' * 32, 'MONGODB_URI_AGENT': 'mongodb://127.0.0.1:27017/finance'}
    assert Settings.from_env(base).vllm_base_url is None and Settings.from_env(base | {'VLLM_BASE_URL': ' '}).vllm_base_url is None
    for good in ('http://127.0.0.1:8300/v1', 'http://localhost:8300/v1', 'http://[::1]:8300/v1'):
        assert Settings.from_env(base | {'VLLM_BASE_URL': good}).vllm_base_url == good
    for bad in ('http://10.1.2.3:8300/v1', 'https://api.example.com/v1', 'ftp://127.0.0.1/v1', '127.0.0.1:8300', 'http:///v1'):
        with pytest.raises(ConfigError, match='VLLM_BASE_URL') as refused:
            Settings.from_env(base | {'VLLM_BASE_URL': bad})
        assert bad not in str(refused.value) and 'a' * 32 not in str(refused.value)


def test_the_service_builds_its_model_client_from_the_settings(settings):
    """TC-F14-218 With VLLM_BASE_URL in the settings the app has a ChatModel for the served name; without it no model, and the app starts either way"""
    from agent.app import create_app
    from agent.embedder import FakeEmbedder
    from agent.llm import ChatModel

    with_model = create_app(replace(settings, vllm_base_url=BASE_URL, llm_model='qwen-test'), FakeEmbedder())
    without = create_app(settings, FakeEmbedder())
    assert isinstance(with_model.state.deps.chat_model, ChatModel) and with_model.state.deps.chat_model.model == 'qwen-test' and without.state.deps.chat_model is None
    for app in (with_model, without):
        app.state.mongo.close()


def test_health_reports_vllm_ok_or_down_and_the_agent_answers_with_vllm_stopped(turn_app, world, auth):
    """TC-F14-219 /health says vllm ok while the model is served and down when it is stopped, not listed or not configured; no secret needed, only the four fields and (T89) haiku; a pipeline question is still answered with vLLM stopped"""
    vllm = FakeVllm()
    client = TestClient(turn_app(chat_model=vllm.chat_model()))
    user = make_user(world)
    seed_stats(world, user)
    health = client.get('/health')
    assert health.status_code == 200 and health.json() == {'vllm': 'ok', 'embedder': 'ok', 'model': MODEL, 'gpuFreeMb': None, 'haiku': 'not_configured'}
    vllm.up = False
    assert client.get('/health').json()['vllm'] == 'down'
    answer = ask(client, auth, user, text='tháng này thu bao nhiêu', allowLlm=True).json()
    assert answer['route'] == 'rules' and answer['facts'] and vllm.requests == []
    vllm.up, vllm.listed = True, []
    assert client.get('/health').json()['vllm'] == 'down'
    assert set(client.get('/health').json()) == {'vllm', 'embedder', 'model', 'gpuFreeMb', 'haiku'}
    assert TestClient(turn_app()).get('/health').json()['vllm'] == 'down'  # the default test app has a model object that must not be touched, and "down" is what it shows


# ---- the compose project ----

def compose():
    return yaml.safe_load((ROOT / 'agent' / 'docker-compose.yml').read_text(encoding='utf-8'))


def qwen_hash():
    lines = (ROOT / 'agent' / 'models.lock').read_text().splitlines()
    return next(line.partition('=')[2].strip() for line in lines if line.startswith('Qwen/Qwen3.5-2B='))


def test_the_compose_project_adds_a_pinned_loopback_vllm_that_logs_no_prompts():
    """TC-F14-216 agent/docker-compose.yml has a `vllm` service: the digest-pinned image of the receipts project, the Qwen revision of models.lock, the flags of docs/06 §6.13, loopback only, one fixed container name, request logging off; the agent does not need it to start"""
    project = compose()
    vllm, agent = project['services']['vllm'], project['services']['agent']
    receipts = yaml.safe_load((ROOT / 'agent' / 'receipts' / 'compose.yaml').read_text(encoding='utf-8'))['services']['vllm']
    command = [str(part) for part in vllm['command']]
    flag = lambda name: command[command.index(name) + 1]
    assert vllm['image'] == receipts['image'] and re.fullmatch(r'vllm/vllm-openai@sha256:[0-9a-f]{64}', vllm['image'])
    assert command[0] == 'Qwen/Qwen3.5-2B' and re.fullmatch(r'[0-9a-f]{40}', qwen_hash()) and flag('--revision') == qwen_hash()
    assert receipts['command'][receipts['command'].index('--revision') + 1] == qwen_hash()  # one revision for both projects
    assert flag('--served-model-name') == Settings.llm_model == MODEL and flag('--host') == '127.0.0.1' and flag('--port') == '8300'
    assert (flag('--max-model-len'), flag('--gpu-memory-utilization'), flag('--max-num-seqs')) == ('16384', '0.25', '8')
    assert flag('--limit-mm-per-prompt') == '{"image": 1}' and '--enable-auto-tool-choice' in command and flag('--tool-call-parser') == 'qwen3_coder'
    assert vllm['network_mode'] == 'host' and 'ports' not in vllm and vllm['container_name'] == receipts['container_name'] == 'sochitieu-vllm'
    assert '--enable-log-requests' not in command and '--disable-log-requests' not in command and '--no-enable-log-requests' in command  # the flag that keeps a prompt out of the log
    assert vllm['deploy']['resources']['reservations']['devices'][0]['capabilities'] == ['gpu'] and vllm['restart'] == 'unless-stopped'
    assert 'env_file' not in vllm  # the secrets are the agent's alone
    assert agent['depends_on']['vllm'] == {'condition': 'service_started', 'required': False}  # a stopped vLLM never stops the agent
    assert 'ports' not in agent and agent['network_mode'] == 'host'


def test_the_runbook_says_how_to_check_that_vllm_logs_no_prompts():
    """TC-F14-216 docs/06 §6.13 tells how to start vLLM next to the one of §6.6 and how to check its log for prompts"""
    text = (ROOT / 'docs' / '06-deployment.md').read_text(encoding='utf-8')
    assert 'no-enable-log-requests' in text and 'docker compose -p sochitieu-agent logs vllm' in text and 'VLLM_BASE_URL' in text
