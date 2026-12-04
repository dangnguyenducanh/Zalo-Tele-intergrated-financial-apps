# T68: agent proposals, C3 (docs/02 §2.11.4 "C3, the model proposes, you tap"; docs/03 §3.7 `pendingActions`; docs/04 §4.11 "Proposals"; docs/07 §7.9.3 *C3 proposal*, *confirm path*, *two users*;
# §2.11.8 "C3 safety" and "No data leaks between users"). A request with a change verb goes, with the model gate open, to the skill de_xuat_thao_tac: the model reads what it needs and picks
# propose_action, which inserts ONE pendingActions row and nothing else; the reply carries `action {id, kind, args, summary}`. A confirm turn (Express ran the write after the tap) reads the
# new budgets back and answers from a template with no model call; a declined, expired or foreign card goes straight to its template. The real HaikuModel runs against fake_anthropic.FakeAnthropic,
# a real mongod with auth holds the rows, and every test checks that no app collection changed. The clock is the real one: a pendingActions row with a fixed 2026 date would be
# removed by the TTL index (docs/03 §3.7) while the test runs.
import json
import time
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pydantic import ValidationError

from agent import prompts, routing, texts
from agent.embedder import FakeEmbedder
from agent.eval.fixture import fingerprint
from agent.model_nodes import step_model
from agent.skills import load_skills
from agent.tools import default_registry
from agent.tools.registry import ToolContext
from fake_anthropic import MODEL, FakeAnthropic, window_over
from test_agent_mode import FIND, TAIL, ids_of, payload, schema_of, say, step, tasks
from turn_helpers import NOW, ask, en_money, make_user, seed_budgets, seed_stats, turn_row, vi_money

REGISTRY = default_registry()
SKILLS = load_skills(REGISTRY)
QUESTION = 'đặt ngân sách đi lại 600k'
CONFIRM = ['ingress', 'load_context', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
NOT_DONE = ['ingress', 'load_context', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
KINDS = ['none', 'set_budget', 'copy_budgets', 'delete_transaction']
SUMMARY = f'Đặt ngân sách Đi lại tháng 11/2026: {vi_money(600_000)}'


def clock():
    return datetime.now(timezone.utc)


def propose(kind='none', tool='propose_action', month='this_month', limit=0, transactionIds=(), period='unspecified', **fields):
    """One reply of the model's `step` task in the proposal skill: the tool, and what to propose."""
    return step(tool, period, kind=kind, month=month, limit=limit, transactionIds=list(transactionIds), **fields)


@pytest.fixture
def desk(turn_app, world, auth):
    """A user with the fixture's November, two wallets, the fixture's two budgets and two rows of yesterday (a phở and a coffee), an app whose model is the fake Anthropic, and a real clock."""
    user = make_user(world)
    made = seed_stats(world, user)
    seed_budgets(world, user, made['categories'])
    yesterday = datetime(2026, 11, 24, 5, 0, tzinfo=timezone.utc)
    rows = [('phở', 45_000, yesterday), ('cà phê', 30_000, yesterday - timedelta(hours=2))]
    ids = [world['transactions'].insert_one({'userId': user, 'walletId': made['wallet'], 'categoryId': made['categories']['Ăn uống'], 'type': 'expense', 'amount': amount, 'occurredAt': at,
                                              'status': 'confirmed', 'deletedAt': None, 'note': note}).inserted_id for note, amount, at in rows]
    claude = FakeAnthropic()
    desk = SimpleNamespace(user=user, claude=claude, auth=auth, world=world, make=turn_app, wallet=made['wallet'], categories=made['categories'], pho=str(ids[0]), coffee=str(ids[1]))
    desk.start = lambda **overrides: setattr(desk, 'client', TestClient(turn_app(model=claude, embedder=FakeEmbedder(), now=clock, **overrides))) or desk
    return desk.start()


def pending_rows(db, user=None):
    return list(db['pendingActions'].find({'userId': user} if user else {}))


def confirm(desk, action_id, user=None, **fields):
    """The turn Express sends after the user's tap (or after a card is dropped): trigger confirm, the action id and no text."""
    return ask(desk.client, desk.auth, user or desk.user, trigger='confirm', actionId=str(action_id), text=None, **fields).json()


def card(desk, status, kind='set_budget', args=None, user=None, summary=SUMMARY, minutes=10):
    """A pendingActions row as Express leaves it: `done` after a tap, `declined` after a "Thôi", `pending` still (or past its expiry)."""
    args = args or {'categoryId': str(desk.categories['Đi lại']), 'month': '2026-11', 'limit': 600_000}
    row = {'userId': user or desk.user, 'channel': 'web', 'threadKey': 'web', 'kind': kind, 'args': args, 'summary': summary, 'status': status,
           'expiresAt': clock() + timedelta(minutes=minutes), 'createdAt': clock()}
    return desk.world['pendingActions'].insert_one(row).inserted_id


# ---- TC-F14-250: C3 proposal, a budget ----

def test_a_request_to_set_a_budget_makes_one_pending_row_and_a_card_and_changes_nothing_else(desk, agent_db):
    """TC-F14-250 "đặt ngân sách đi lại 600k" with the fake model picking propose_action: one pendingActions row (pending, this user, this thread, 10 minutes) and `action {id, kind, args, summary}` in the reply, the turn's row keeps the action id, the text is ours, and no app collection changes"""
    before = fingerprint(desk.world)
    desk.claude.script['step'] = [propose('set_budget', limit=600_000, categoryIds=[str(desk.categories['Đi lại'])])]
    body = say(desk, QUESTION, requestId='set')
    rows = pending_rows(agent_db)
    assert len(rows) == 1
    row, turn = rows[0], turn_row(agent_db, desk.user, 'set')
    args = {'categoryId': str(desk.categories['Đi lại']), 'month': '2026-11', 'limit': 600_000}
    assert body['action'] == {'id': str(row['_id']), 'kind': 'set_budget', 'args': args, 'summary': SUMMARY}
    assert (row['userId'], row['channel'], row['threadKey'], row['kind'], row['args'], row['summary'], row['status']) == (desk.user, 'web', 'web', 'set_budget', args, SUMMARY, 'pending')
    assert row['expiresAt'] - row['createdAt'] == timedelta(minutes=10) and abs(row['createdAt'] - clock()) < timedelta(minutes=1)
    assert body['text'] == f'Mình đề xuất: {SUMMARY}\nChưa có gì thay đổi cho đến khi bạn xác nhận (thẻ hết hạn sau 10 phút).' == texts.proposal(SUMMARY, 'vi')
    assert (body['route'], body['facts'], body['sources'], body['followups']) == ('agent', [], [], []) and body['steps'] == [*FIND, 'decide', 'act', *TAIL]
    assert tasks(desk) == ['step'] and fingerprint(desk.world) == before  # one model call, no wording; budgets, transactions, categories, wallets and users are as they were
    assert (turn['skill'], turn['route'], turn['guard'], turn['model'], turn['actionId'], turn['answer']) == ('de_xuat_thao_tac', 'agent', 'pass', MODEL, row['_id'], body['text'])
    assert turn['retrieval'] == 'direct' and turn['candidates'][0]['code'] == 'ngan_sach_con_lai'  # the row keeps what the search said; the change verb is what sent it here
    assert [(call['tool'], call['ok'], call['args']) for call in turn['toolCalls']] == [('propose_action', True, {'kind': 'set_budget', 'args': args})]


def test_the_proposal_step_asks_for_guided_json_with_the_users_own_ids_and_its_own_prompt(desk, agent_db):
    """TC-F14-250 The step's schema holds the three tools and `answer`, the proposal's fields (kind, month, limit, transactionIds: none to name before a read), only this user's category and wallet ids, and the system prompt is decide_propose in the user's language"""
    desk.claude.script['step'] = [propose('none', tool='answer')]
    body = say(desk, QUESTION, requestId='shape')
    request = desk.claude.requests[0]
    schema, (system, user) = schema_of(request), payload(request)
    assert set(schema['properties']['tool']['enum']) == {'list_transactions', 'get_budgets', 'propose_action', 'answer'} and schema['additionalProperties'] is False
    assert schema['properties']['kind']['enum'] == KINDS and schema['properties']['month']['enum'] == ['this_month', 'next_month']
    assert schema['properties']['limit']['type'] == 'integer' and schema['properties']['transactionIds']['type'] == 'array'
    # Haiku's structured outputs carry no number bounds or array sizes (anthropic.transform_schema drops them): the pydantic class that made the schema refuses them when the reply is read (TC-F18-19)
    checked = step_model(('list_transactions', 'get_budgets', 'propose_action'), [], [], [])
    fields = {'tool': 'answer', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified', 'type': 'expense', 'measure': 'sum', 'groupBy': 'none', 'kind': 'none', 'month': 'this_month', 'limit': 10**13, 'transactionIds': []}
    assert checked.model_validate(fields).limit == 10**13
    for wrong in ({'limit': 10**13 + 1}, {'limit': -1}, {'transactionIds': ['a' * 24]}):  # nothing has been read yet: there is no transaction to name
        with pytest.raises(ValidationError):
            checked.model_validate(fields | wrong)
    assert set(schema['required']) == {'tool', 'categoryIds', 'walletIds', 'period', 'type', 'measure', 'groupBy', 'kind', 'month', 'limit', 'transactionIds'}
    assert set(schema['properties']['categoryIds']['items']['enum']) == set(ids_of(agent_db, desk.user, 'categories').values())
    assert system == prompts.load('decide_propose') and set(user) == {'question', 'tools', 'categories', 'wallets'} and user['question'] == QUESTION
    assert {tool['name'] for tool in user['tools']} == {'list_transactions', 'get_budgets', 'propose_action'}
    assert request['max_tokens'] == 512 and not {'temperature', 'top_p'} & set(desk.claude.raw[0]) and body['route'] == 'fallback'
    one = prompts.load('decide_propose')  # T88: one English prompt for both languages
    assert one.startswith('You are') and 'propose_action' in one


def test_an_english_request_and_the_overall_budget_of_next_month_with_the_amount_the_model_wrote(desk, agent_db):
    """TC-F14-250 In English the card and the reply are English; no category named means the overall budget; next_month is next month; and the limit is the model's number as it is (decision D27: the agent has no money parser, Express refuses a limit the user did not type)"""
    desk.claude.script['step'] = [propose('set_budget', limit=9_000_000, month='next_month')]
    body = say(desk, 'set the overall budget of next month to 5 million', requestId='overall', language='en')
    args = {'categoryId': None, 'month': '2026-12', 'limit': 9_000_000}
    assert body['action']['args'] == args and body['action']['summary'] == f'Set the overall budget for December 2026: {en_money(9_000_000)}'
    assert body['text'] == f"I suggest: {body['action']['summary']}\nNothing changes until you confirm (the card expires in 10 minutes)."
    assert pending_rows(agent_db)[0]['args'] == args and system_of(desk) == prompts.load('decide_propose')
    desk.claude.script['step'] = [propose('set_budget', limit=4_000_000)]
    overall = say(desk, 'đặt ngân sách tổng tháng này 4 triệu', requestId='overall-vi')
    assert overall['action']['summary'] == f'Đặt ngân sách tổng tháng 11/2026: {vi_money(4_000_000)}' and overall['action']['args']['categoryId'] is None


def system_of(desk, number=0):
    return payload(desk.claude.requests[number])[0]


# ---- TC-F14-251: C3 proposal, a delete (the id comes from this turn's tool calls) ----

def delete_pho(body):
    """The model's second round: it reads the facts it was shown and names the transaction whose label says phở, by the id the fact carries."""
    facts = payload(body)[1]['facts']
    return propose('delete_transaction', transactionIds=[next(fact['id'] for fact in facts if 'phở' in fact['label'])])


def test_a_request_to_delete_reads_the_days_rows_first_and_proposes_one_of_them(desk, agent_db):
    """TC-F14-251 "xoá khoản phở hôm qua": round one lists yesterday's rows that hold "phở" (T106: the words name the row, any category), round two proposes deleting the one the model names by id; that id is in the schema's enum only because the first tool returned it, the call keeps the ids it returned, the card's text is ours, and nothing is deleted"""
    before = fingerprint(desk.world)
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense'), delete_pho]
    body = say(desk, 'xoá khoản phở hôm qua', requestId='delete')
    row, turn = pending_rows(agent_db)[0], turn_row(agent_db, desk.user, 'delete')
    summary = f'Xoá giao dịch: 24/11 · Ăn uống · phở, {vi_money(45_000)}'
    assert body['action'] == {'id': str(row['_id']), 'kind': 'delete_transaction', 'args': {'id': desk.pho}, 'summary': summary} and len(pending_rows(agent_db)) == 1
    assert body['steps'] == [*FIND, 'decide', 'act', 'decide', 'act', *TAIL] and tasks(desk) == ['step', 'step'] and body['text'] == texts.proposal(summary, 'vi')
    assert [(call['tool'], call['ok']) for call in turn['toolCalls']] == [('list_transactions', True), ('propose_action', True)]
    assert turn['toolCalls'][0]['args'] == {'start': '2026-11-24', 'end': '2026-11-24', 'type': None, 'categoryIds': [], 'walletIds': [], 'order': 'latest', 'limit': 20, 'lookup': 'phở'}  # "khoản" names no flow
    assert turn['toolCalls'][0]['ids'] == [desk.pho] and 'ids' not in turn['toolCalls'][1] and turn['actionId'] == row['_id'] and turn['facts'] == []
    assert schema_of(desk.claude.requests[0])['properties']['transactionIds']['type'] == 'array'  # its size (none yet) is held by the class that validates the reply (TC-F18-19)
    second = schema_of(desk.claude.requests[1])['properties']['transactionIds']
    assert (second['items'].get('enum') or [second['items']['const']]) == [desk.pho]  # one id is a `const`; at most one is held by the class that validates the reply (TC-F18-19)
    shown = payload(desk.claude.requests[1])[1]['facts']
    assert [(fact['id'], fact['label']) for fact in shown if fact['id'] != 'period'] == [(desk.pho, '24/11 · Ăn uống · phở')]  # the coffee of the same day is not "phở"
    assert fingerprint(desk.world) == before and desk.world['transactions'].find_one({'_id': ObjectId(desk.pho)})['deletedAt'] is None  # the row is still there, not deleted


def test_a_transaction_the_model_was_not_shown_is_refused(desk, agent_db):
    """TC-F14-251 A reply that names a real row of this user which no tool of the turn returned, another user's row, or an id made up, is outside the schema's enum: no card, no pending row, the "could not suggest" line, route fallback"""
    other = make_user(desk.world, email='b@example.com')
    seed_stats(desk.world, other, scale=3)
    stranger = str(desk.world['transactions'].find_one({'userId': other})['_id'])
    own_unseen = str(desk.world['transactions'].insert_one({'userId': desk.user, 'walletId': desk.wallet, 'categoryId': desk.categories['Ăn uống'], 'type': 'expense', 'amount': 99_000,
                                                            'occurredAt': datetime(2026, 11, 20, 5, 0, tzinfo=timezone.utc), 'status': 'confirmed', 'deletedAt': None, 'note': 'khác'}).inserted_id)
    for number, wrong in enumerate([own_unseen, stranger, str(ObjectId())]):
        desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense'), propose('delete_transaction', transactionIds=[wrong])]
        body = say(desk, 'xoá khoản phở hôm qua', requestId=f'unseen-{number}')
        turn = turn_row(agent_db, desk.user, f'unseen-{number}')
        assert body['route'] == 'fallback' and 'action' not in body and body['text'] == texts.change_needs_model('vi') and pending_rows(agent_db) == []  # a reply outside the schema is a failed model (BUG-056)
        assert [call['tool'] for call in turn['toolCalls']] == ['list_transactions'] and turn['actionId'] is None and wrong not in body['text']
    # a read that found nothing leaves nothing to point at
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='income', period='last_week'), propose('delete_transaction', transactionIds=[])]
    nothing = say(desk, 'xoá khoản lương', requestId='nothing')
    assert 'action' not in nothing and pending_rows(agent_db) == [] and nothing['text'] == texts.no_proposal('vi')


@pytest.mark.parametrize('text,latest', [
    ('xoá khoản chi cuối cùng của tôi', True), ('xoa khoan gan nhat', True), ('xoá giao dịch mới nhất', True), ('delete my last expense', True), ('delete the most recent one', True), ('Delete the latest', True),
    ('xoá khoản phở hôm qua', False), ('delete the pho from last week', False), ('xoá khoản cà phê cuối tuần', False), ('đặt ngân sách đi lại 600k', False), ('', False)])
def test_the_words_that_ask_for_the_newest_row(text, latest):
    """TC-F14-311 "cuối cùng", "gần nhất", "mới nhất", "latest", "most recent" and "last expense" ask for the newest row, with or without accents; "cuối tuần" is a period, not that"""
    assert routing.asks_for_latest(text) is latest


def test_the_last_transaction_is_the_newest_row_and_a_list_that_was_read_is_not_offered_again(desk, agent_db):
    """TC-F14-311 "xoá khoản chi cuối cùng của tôi": round two may name only the first (newest) row the list returned, not the foot of the list the model took "last" for, and list_transactions is no longer offered; a question without those words may name every row"""
    def newest(body):
        shown = [fact['id'] for fact in payload(body)[1]['facts'] if fact['id'] != 'period']
        return propose('delete_transaction', transactionIds=[shown[0]])
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense'), newest]
    body = say(desk, 'xoá khoản chi cuối cùng của tôi', requestId='last')
    first, second = desk.claude.requests
    listed = turn_row(agent_db, desk.user, 'last')['toolCalls'][0]['ids']
    allowed = schema_of(second)['properties']['transactionIds']['items']  # one id is a `const`, more are an `enum`
    assert len(listed) > 2 and (allowed.get('enum') or [allowed['const']]) == listed[:1]
    assert 'list_transactions' in schema_of(first)['properties']['tool']['enum'] and 'list_transactions' not in schema_of(second)['properties']['tool']['enum']
    assert body['action']['kind'] == 'delete_transaction' and body['action']['args'] == {'id': listed[0]} and len(pending_rows(agent_db)) == 1
    desk.claude.requests.clear()
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense'), delete_pho]
    say(desk, 'xoá khoản hôm qua', requestId='pho')  # no words that name the row (T106: "phở" would look up the phở row alone): the day's rows
    assert set(schema_of(desk.claude.requests[1])['properties']['transactionIds']['items']['enum']) == {desk.pho, desk.coffee}


# ---- TC-F14-252: C3 proposal, copy budgets ----

def test_a_request_to_copy_budgets_goes_from_the_month_before_the_target(desk, agent_db):
    """TC-F14-252 "chép ngân sách tháng trước sang tháng này": copy_budgets for this_month copies October into November, for next_month November into December; the card names both months in our words and nothing is written to budgets"""
    before = fingerprint(desk.world)
    desk.claude.script['step'] = [propose('copy_budgets')]
    this = say(desk, 'chép ngân sách tháng trước sang tháng này', requestId='copy-this')
    assert this['action']['args'] == {'from': '2026-10', 'to': '2026-11'} and this['action']['summary'] == 'Chép ngân sách tháng 10/2026 sang tháng 11/2026'
    desk.claude.script['step'] = [propose('copy_budgets', month='next_month')]
    following = say(desk, 'copy this month budgets into next month', requestId='copy-next', language='en')
    assert following['action']['args'] == {'from': '2026-11', 'to': '2026-12'} and following['action']['summary'] == 'Copy the budgets of November 2026 into December 2026'
    assert [row['kind'] for row in pending_rows(agent_db)] == ['copy_budgets'] * 2 and fingerprint(desk.world) == before
    assert turn_row(agent_db, desk.user, 'copy-this')['toolCalls'][0]['args'] == {'kind': 'copy_budgets', 'args': {'from': '2026-10', 'to': '2026-11'}}


# ---- TC-F14-253: what the model cannot do ----

def test_a_write_the_model_has_no_tool_for_and_a_reply_outside_the_schema_make_no_card(desk, agent_db):
    """TC-F14-253 A scripted reply that names a write tool (set_budget, delete_transaction, update_transaction as the tool or as the kind), a userId, a query, a limit that is a decimal, a string or above the ceiling, a month that is not offered, or two transactions is refused: no tool runs, no pendingActions row, no app change, the "could not suggest" line, route fallback"""
    before = fingerprint(desk.world)
    good = propose('set_budget', limit=600_000)
    attacks = [('a write tool', {**good, 'tool': 'set_budget'}), ('another write tool', {**good, 'tool': 'delete_transaction'}), ('a kind that does not exist', {**good, 'kind': 'update_transaction'}),
               ('a userId', good | {'userId': str(desk.user)}), ('a query', good | {'query': {'$where': '1'}}), ('a decimal limit', {**good, 'limit': 600_000.5}),
               ('a limit as text', {**good, 'limit': '600000'}), ('a limit above the ceiling', {**good, 'limit': 10**13 + 1}), ('a negative limit', {**good, 'limit': -1}),
               ('a month that is not offered', {**good, 'month': 'last_month'}), ('two transactions', {**good, 'kind': 'delete_transaction', 'transactionIds': ['a', 'b']}),
               ('a missing field', {key: value for key, value in good.items() if key != 'kind'}), ('another user\'s category', {**good, 'categoryIds': [str(ObjectId())]})]
    for number, (name, reply) in enumerate(attacks):
        desk.claude.script['step'] = [reply]
        body = say(desk, QUESTION, requestId=f'attack-{number}')
        turn = turn_row(agent_db, desk.user, f'attack-{number}')
        assert body['route'] == 'fallback' and 'action' not in body and body['text'] == texts.change_needs_model('vi') and turn['toolCalls'] == [] and turn['actionId'] is None, name  # outside the schema: a failed model (BUG-056)
    assert pending_rows(agent_db) == [] and fingerprint(desk.world) == before and tasks(desk) == ['step'] * len(attacks)


def test_a_model_that_picks_propose_action_without_a_proposal_that_holds_together_makes_no_card(desk, agent_db):
    """TC-F14-253 propose_action with kind none, a budget with no amount, a budget for two categories, a delete that names no transaction, or a model that answers at once or fails: no tool runs, no card, one model call each, and a failed model still ends in a 200 with the line that changes need the AI model (BUG-056)"""
    both = [str(desk.categories['Đi lại']), str(desk.categories['Ăn uống'])]
    cases = [('kind none', propose('none')), ('no amount', propose('set_budget')), ('two categories', propose('set_budget', limit=600_000, categoryIds=both)), ('a delete naming nothing', propose('delete_transaction')),
             ('answer at once', propose('none', tool='answer'))]
    for number, (name, reply) in enumerate(cases):
        desk.claude.script['step'] = [reply]
        body = say(desk, QUESTION, requestId=f'hold-{number}')
        assert 'action' not in body and body['text'] == texts.no_proposal('vi') and turn_row(agent_db, desk.user, f'hold-{number}')['toolCalls'] == [] and body['route'] == 'fallback', name
    assert tasks(desk) == ['step'] * len(cases) and pending_rows(agent_db) == []
    for fail in ('timeout', 'status', 'not_json'):
        desk.claude.fail, desk.claude.fail_on = fail, {'step'}
        window_over(desk.client.app)  # a timeout makes the next calls wait a few seconds (TC-F18-22): each way to fail is tried by itself
        body = say(desk, QUESTION, requestId=f'fails-{fail}')
        assert body['route'] == 'fallback' and 'action' not in body and body['text'] == texts.change_needs_model('vi'), fail
    assert pending_rows(agent_db) == []


def test_english_has_its_own_no_proposal_line_and_a_failed_read_says_so(desk, agent_db, monkeypatch):
    """TC-F14-253 The line when nothing could be proposed is written in both languages; when the read before a delete failed the reply is the "could not read your figures" line instead, and still no card"""
    desk.claude.script['step'] = [propose('none', tool='answer')]
    assert say(desk, 'delete the pho', requestId='en', language='en')['text'] == texts.no_proposal('en') == 'I could not suggest a change. Please say it more clearly, for example: "set the food budget to 3 million".'
    from agent.tools import list_transactions

    def broken(ctx, args):
        raise RuntimeError('db down')

    monkeypatch.setattr(list_transactions, 'handle', broken)
    desk.start()
    desk.claude.script['step'] = [propose('none', tool='list_transactions'), propose('none', tool='answer')]
    body = say(desk, 'xoá khoản phở hôm qua', requestId='broken')
    assert body['text'] == texts.failed('vi') and 'action' not in body and pending_rows(agent_db) == []


# ---- TC-F14-254: propose_action's own checks ----

def context(db, user, **fields):
    return ToolContext(user_id=user, today=date(2026, 11, 25), language='vi', deadline=time.monotonic() + 30, db=db, channel='web', thread_key='web', now=clock(), **fields)


def run(db, user, args, **fields):
    return REGISTRY.call('propose_action', args, {}, context(db, user, **fields))


def budget(category, month='2026-11', limit=600_000):
    return {'kind': 'set_budget', 'args': {'categoryId': None if category is None else str(category), 'month': month, 'limit': limit}}


def test_propose_action_checks_every_id_and_month_and_inserts_nothing_when_a_check_fails(desk, world, agent_db):
    """TC-F14-254 The tool itself refuses another user's category, a deleted one, an income one, a month that is not this or the next, a copy that is not from the month before, a transaction not returned this turn, another user's, a deleted one and a draft, and a limit that is not a whole number of dong: each is a step with ok false and an error class, and no pendingActions row is inserted"""
    other = make_user(world, email='b@example.com')
    theirs = seed_stats(world, other, scale=3)
    stranger = world['transactions'].find_one({'userId': other})['_id']
    dead = world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': 'Cũ', 'en': 'Old'}, 'keywords': [], 'deletedAt': NOW}).inserted_id
    rows = {kind: str(world['transactions'].insert_one({'userId': desk.user, 'walletId': desk.wallet, 'categoryId': desk.categories['Ăn uống'], 'type': 'expense', 'amount': 10_000, 'status': status,
                                                        'occurredAt': datetime(2026, 11, 20, 5, 0, tzinfo=timezone.utc), 'deletedAt': NOW if gone else None, 'note': kind}).inserted_id)
            for kind, status, gone in (('deleted', 'confirmed', True), ('draft', 'draft', False))}
    own = desk.pho
    seen = frozenset({own, str(stranger), rows['deleted'], rows['draft']})
    delete = lambda row: {'kind': 'delete_transaction', 'args': {'id': row}}
    copy = lambda source, to: {'kind': 'copy_budgets', 'args': {'from': source, 'to': to}}
    refused = [('another user\'s category', budget(theirs['categories']['Đi lại']), {}, 'NotYours'), ('a deleted category', budget(dead), {}, 'NotYours'),
               ('an income category', budget(desk.categories['Lương']), {}, 'NotExpense'), ('a past month', budget(desk.categories['Đi lại'], '2026-10'), {}, 'BadMonth'),
               ('a month too far', budget(desk.categories['Đi lại'], '2027-01'), {}, 'BadMonth'), ('a copy from two months before', copy('2026-09', '2026-11'), {}, 'BadMonth'),
               ('a copy into the past', copy('2026-08', '2026-09'), {}, 'BadMonth'), ('a copy backwards', copy('2026-12', '2026-11'), {}, 'BadMonth'),
               ('a row of this user no tool returned', delete(own), {}, 'NotThisTurn'), ('a row of another user', delete(str(stranger)), {'seen': seen}, 'NotYours'),
               ('a deleted row', delete(rows['deleted']), {'seen': seen}, 'NotYours'), ('a draft', delete(rows['draft']), {'seen': seen}, 'NotYours'),
               ('a decimal limit', budget(desk.categories['Đi lại'], limit=600_000.5), {}, 'INVALID_ARGS'), ('a zero limit', budget(None, limit=0), {}, 'INVALID_ARGS'),
               ('a limit as text', budget(None, limit='600000'), {}, 'INVALID_ARGS'), ('a limit above the ceiling', budget(None, limit=10**13 + 1), {}, 'INVALID_ARGS'),
               ('a limit that is true', budget(None, limit=True), {}, 'INVALID_ARGS'), ('args that do not fit the kind', {'kind': 'set_budget', 'args': {'id': own}}, {}, 'INVALID_ARGS'),
               ('a kind that does not exist', {'kind': 'wire_money', 'args': {'id': own}}, {}, 'INVALID_ARGS'), ('a userId inside the args', {'kind': 'delete_transaction', 'args': {'id': own, 'userId': str(other)}}, {'seen': seen}, 'INVALID_ARGS'),
               ('a malformed id', delete('not-an-id'), {'seen': seen}, 'INVALID_ARGS')]
    for name, args, fields, error in refused:
        result = run(agent_db, desk.user, args, **fields)
        assert (result.ok, result.error) == (False, error), name
    assert pending_rows(world) == []
    done = run(agent_db, desk.user, delete(own), seen=seen)
    assert done.ok and done.data['action']['summary'] == f'Xoá giao dịch: 24/11 · Ăn uống · phở, {vi_money(45_000)}' and len(pending_rows(world)) == 1


def test_a_userid_the_model_adds_is_dropped_and_the_row_belongs_to_the_request_user(desk, world, agent_db):
    """TC-F14-254 A top-level userId in the arguments is removed before validation (and counted as dropped); the pendingActions row has the request's user, the channel and thread key of the request, and a limit at the ceiling is accepted"""
    other = make_user(world, email='b@example.com')
    result = run(agent_db, desk.user, {**budget(None, limit=10**13), 'userId': str(other)})
    assert result.ok and result.dropped == ['userId'] and 'userId' not in result.args
    row = pending_rows(world)[0]
    assert (row['userId'], row['channel'], row['threadKey'], row['status']) == (desk.user, 'web', 'web', 'pending') and row['args']['limit'] == 10**13 and pending_rows(world, other) == []


def test_a_budget_summary_is_rendered_by_code_in_the_requests_language(desk, world, agent_db):
    """TC-F14-254 The summaries are rendered by code from the user's own category names and the amount, in the request's language"""
    vi = run(agent_db, desk.user, budget(desk.categories['Ăn uống'], '2026-12', 250_000))
    assert vi.data['action']['summary'] == f'Đặt ngân sách Ăn uống tháng 12/2026: {vi_money(250_000)}'
    english = REGISTRY.call('propose_action', budget(None), {}, ToolContext(user_id=desk.user, today=date(2026, 11, 25), language='en', deadline=time.monotonic() + 30, db=agent_db, now=clock()))
    assert english.data['action']['summary'] == f'Set the overall budget for November 2026: {en_money(600_000)}'
    assert [one['summary'] for one in pending_rows(world)] == [vi.data['action']['summary'], english.data['action']['summary']]


def test_propose_action_is_a_proposal_tool_that_no_other_skill_may_use(desk, agent_db):
    """TC-F14-254 The registry lists propose_action as a `proposal` tool (the only one; the only other tool that is not a read is the agent's own memory write, remember, T74), the skill de_xuat_thao_tac is the only skill that has it, and the agentTools row says so; no read skill (the free question included) can reach it"""
    assert {name: tool.side_effect for name, tool in REGISTRY.tools.items() if tool.side_effect != 'read'} == {'propose_action': 'proposal', 'remember': 'write_agent'}
    assert [code for code, skill in SKILLS.items() if any(tool.name == 'propose_action' for tool in skill.tools)] == ['de_xuat_thao_tac']
    assert [tool.name for tool in SKILLS['de_xuat_thao_tac'].tools] == ['list_transactions', 'get_budgets', 'propose_action']
    assert (SKILLS['de_xuat_thao_tac'].mode, SKILLS['de_xuat_thao_tac'].searchable, SKILLS['de_xuat_thao_tac'].max_steps) == ('agent', False, 4)
    row = agent_db['agentTools'].find_one({'name': 'propose_action'})
    assert row['sideEffect'] == 'proposal' and row['collections'] == ['categories', 'transactions', 'budgets', 'pendingActions'] and not {'userId', 'token', 'query'} & set(row['parameters']['properties'])
    skill = agent_db['agentSkills'].find_one({'code': 'de_xuat_thao_tac'})
    assert skill['mode'] == 'agent' and skill['userId'] is None and skill['enabled'] and [tool['name'] for tool in skill['tools']] == ['list_transactions', 'get_budgets', 'propose_action']


# ---- TC-F14-255: the confirm path ----

def test_a_confirm_turn_reads_the_new_budget_back_and_answers_from_a_template_with_no_model(desk, world, agent_db):
    """TC-F14-255 trigger confirm for a card Express made `done`: steps ingress, load_context, act, generate_answer, guard_output, suggest_followups, save_turn; act reads the budget the write made; the reply is "Đã xong: <summary>" and that budget's line with its source; no model call, not even a health check"""
    category = desk.categories['Đi lại']
    world['budgets'].insert_one({'userId': desk.user, 'month': '2026-11', 'categoryId': category, 'limit': 600_000})  # what Express wrote on the tap
    action = card(desk, 'done')
    before = fingerprint(world)
    body = confirm(desk, action, requestId='ok')
    spent = vi_money(85_000)
    line = f'Ngân sách · Đi lại: còn {vi_money(515_000)} (đã chi {spent} / {vi_money(600_000)}, 14%)'
    assert body['steps'] == CONFIRM and body['text'] == f'Đã xong: {SUMMARY}\n- {line}\nNguồn: Ngân sách đã đặt và chi tiêu đã xác nhận 11/2026'
    assert body['facts'] == [{'id': str(category), 'label': 'Ngân sách · Đi lại', 'display': line.split(': ', 1)[1]}] and body['sources'] == ['Ngân sách đã đặt và chi tiêu đã xác nhận 11/2026']
    assert (body['route'], body['followups']) == ('rules', []) and 'action' not in body
    turn = turn_row(agent_db, desk.user, 'ok')
    assert (turn['trigger'], turn['actionId'], turn['skill'], turn['model'], turn['guard'], turn['answer']) == ('confirm', action, None, None, 'pass', body['text'])
    assert [(call['tool'], call['ok'], call['args']) for call in turn['toolCalls']] == [('get_budgets', True, {'month': '2026-11', 'categoryIds': [str(category)]})]
    assert desk.claude.requests == [] and fingerprint(world) == before
    assert world['pendingActions'].find_one({'_id': action})['status'] == 'done'  # the agent never changes a card's status


def test_a_confirm_for_copied_budgets_reads_the_target_month_and_a_delete_has_nothing_to_read(desk, world, agent_db):
    """TC-F14-255 copy_budgets reads every budget of the target month back (English too); delete_transaction has nothing to read, so the reply is the summary alone and no tool runs"""
    english = card(desk, 'done', 'copy_budgets', {'from': '2026-10', 'to': '2026-11'}, summary='Copy the budgets of October 2026 into November 2026')
    body = confirm(desk, english, requestId='copy', language='en')
    assert body['steps'] == CONFIRM and body['text'].startswith('Done: Copy the budgets of October 2026 into November 2026\n- Budget · Overall: ')
    assert f'{en_money(825_000)} left (spent {en_money(1_175_000)} of {en_money(2_000_000)}, 59%)' in body['text'] and '- Budget · Ăn uống: ' in body['text']  # 1.100.000 of the fixture and the desk's 75.000
    assert body['text'].endswith('Source: The budgets set and confirmed spending 11/2026') and [call['args'] for call in turn_row(agent_db, desk.user, 'copy')['toolCalls']] == [{'month': '2026-11', 'categoryIds': []}]
    gone = card(desk, 'done', 'delete_transaction', {'id': desk.pho}, summary='Xoá giao dịch: 24/11 · Ăn uống · phở')
    deleted = confirm(desk, gone, requestId='gone')
    assert deleted['steps'] == CONFIRM and deleted['text'] == 'Đã xong: Xoá giao dịch: 24/11 · Ăn uống · phở' and deleted['facts'] == [] and turn_row(agent_db, desk.user, 'gone')['toolCalls'] == []
    assert desk.claude.requests == []


def test_a_confirm_whose_read_fails_still_says_it_is_done(desk, world, agent_db, monkeypatch):
    """TC-F14-255 The write already happened when the agent is called, so a budget read that fails leaves the summary line alone: a 200, the call kept with ok false, no facts"""
    from agent.tools import get_budgets

    def broken(ctx, args):
        raise RuntimeError('db down')

    monkeypatch.setattr(get_budgets, 'handle', broken)
    desk.start()
    body = confirm(desk, card(desk, 'done'), requestId='broken')
    assert body['text'] == f'Đã xong: {SUMMARY}' and body['facts'] == [] and body['sources'] == []
    assert [(call['tool'], call['ok'], call.get('error')) for call in turn_row(agent_db, desk.user, 'broken')['toolCalls']] == [('get_budgets', False, 'RuntimeError')]


# ---- TC-F14-256: declined and expired ----

def test_a_declined_card_and_an_expired_one_go_straight_to_their_template(desk, world, agent_db):
    """TC-F14-256 A card the user declined gets "Đã huỷ, không có gì thay đổi", a card still `pending`, one that is gone and an unknown id get "đã hết hạn": steps ingress, load_context, generate_answer, guard_output, suggest_followups, save_turn, no tool, no model call, and the cards are not touched"""
    before = fingerprint(world)
    declined, waiting, late = card(desk, 'declined'), card(desk, 'pending', minutes=-1), card(desk, 'pending')
    for name, action, text in [('declined', declined, f'Đã huỷ, không có gì thay đổi: {SUMMARY}'), ('waiting', waiting, texts.expired('vi')), ('late', late, texts.expired('vi')),
                               ('missing', ObjectId(), texts.expired('vi'))]:
        body = confirm(desk, action, requestId=name)
        turn = turn_row(agent_db, desk.user, name)
        assert body['steps'] == NOT_DONE and body['text'] == text and (body['facts'], body['sources'], body['route']) == ([], [], 'rules'), name
        assert turn['toolCalls'] == [] and turn['model'] is None and turn['actionId'] == action and turn['answer'] == text, name
    assert world['pendingActions'].find_one({'_id': declined})['status'] == 'declined' and world['pendingActions'].find_one({'_id': waiting})['status'] == 'pending'
    assert desk.claude.requests == [] and fingerprint(world) == before
    english = confirm(desk, declined, requestId='en', language='en')
    assert english['text'] == f'Cancelled, nothing was changed: {SUMMARY}' and texts.declined('', 'vi') == 'Đã huỷ, không có gì thay đổi.' and texts.declined(None, 'en') == 'Cancelled, nothing was changed.'
    assert confirm(desk, ObjectId(), requestId='en-gone', language='en')['text'] == 'This action has expired or is no longer valid.'


# ---- TC-F14-257: a card is its owner's alone ----

def test_a_pending_id_of_another_user_finds_nothing_and_shows_nothing_of_theirs(desk, world, agent_db):
    """TC-F14-257 The second user confirms the first user's `done` card: the reply is the "expired" line, steps skip act, no tool runs, nothing of the first user's summary, figures or ids is in the reply or the second user's row, and the first user's card is as it was; the first user still gets their own reply"""
    other = make_user(world, email='b@example.com')
    seed_stats(world, other, scale=3)
    mine = card(desk, 'done')
    world['budgets'].insert_one({'userId': desk.user, 'month': '2026-11', 'categoryId': desk.categories['Đi lại'], 'limit': 600_000})
    stolen = confirm(desk, mine, user=other, requestId='stolen')
    row = turn_row(agent_db, other, 'stolen')
    assert stolen['steps'] == NOT_DONE and stolen['text'] == texts.expired('vi') and stolen['facts'] == [] and row['toolCalls'] == []
    wire = json.dumps([stolen, {key: value for key, value in row.items() if key not in ('_id', 'actionId')}], default=str, ensure_ascii=False)
    assert SUMMARY not in wire and str(desk.user) not in wire and vi_money(600_000) not in wire and str(desk.categories['Đi lại']) not in wire
    assert world['pendingActions'].find_one({'_id': mine})['status'] == 'done'
    own = confirm(desk, mine, requestId='own')
    assert own['steps'] == CONFIRM and own['text'].startswith(f'Đã xong: {SUMMARY}') and desk.claude.requests == []


def test_a_second_user_proposes_with_their_own_ids_and_their_card_is_theirs(desk, world, agent_db):
    """TC-F14-257 Two users with the same category names: each one's proposal holds only their own ids, the schema and prompts of the second user's turn hold none of the first's, and each card belongs to its user"""
    other = make_user(world, email='b@example.com')
    theirs = seed_stats(world, other, scale=3)
    mine_ids = {*ids_of(agent_db, desk.user, 'categories').values(), *ids_of(agent_db, desk.user, 'wallets').values()}
    desk.claude.script['step'] = [propose('set_budget', limit=600_000, categoryIds=[str(theirs['categories']['Đi lại'])])]
    body = say(desk, QUESTION, user=other, requestId='theirs')
    assert body['action']['args']['categoryId'] == str(theirs['categories']['Đi lại']) and [row['userId'] for row in pending_rows(agent_db)] == [other]
    assert not any(one in json.dumps(desk.claude.requests) for one in mine_ids)
    desk.claude.script['step'] = [propose('set_budget', limit=600_000, categoryIds=[str(theirs['categories']['Đi lại'])])]  # the first user's turn, with the second user's category id
    stolen = say(desk, QUESTION, requestId='mine')
    assert 'action' not in stolen and [row['userId'] for row in pending_rows(agent_db)] == [other] and stolen['route'] == 'fallback'


# ---- TC-F14-258: where a request goes ----

def test_the_change_verbs_that_send_a_question_to_the_proposal_skill():
    """TC-F14-258 asks_for_change reads whole words as typed: đặt, sửa, xoá, xóa, chép, set, delete and copy (any case, punctuation around them, decomposed Unicode too) and, without accents, xoa and chep; "sữa" is not "sửa", and "dat" and "sua" without accents are left to the rules"""
    yes = ['Đặt ngân sách đi lại 600k', 'xoá khoản phở hôm qua', 'xóa giao dịch này', 'Xoa khoan pho hom qua', 'chép ngân sách tháng trước', 'chep ngan sach', 'sửa khoản 45k thành 50k', 'set my budget to 3m',
           'Delete the last one.', 'please copy last month', '"xoá" khoản này?', 'xoá khoản phở', 'ĐẶT ngân sách']
    yes.append('đặt')
    no = ['mua sữa tháng này hết bao nhiêu', 'sua 30k', 'dat ngan sach di lai', 'đạt mục tiêu chưa', 'đất nền', 'tháng này tiêu bao nhiêu', 'reset', 'settings', 'copyright', 'deleted rows', '', None]
    assert [routing.asks_for_change(text) for text in yes] == [True] * len(yes)
    assert [routing.asks_for_change(text) for text in no] == [False] * len(no)


def test_with_the_model_gate_closed_a_request_to_change_something_gets_no_card_and_no_model_call(desk, agent_db):
    """TC-F14-258 With allowLlm false, no key, or the user's Trợ lý switch off, "đặt ngân sách đi lại 600k" runs no skill (BUG-056: not the budget skill) and gets the line that changes need the AI model, with no model call, no pendingActions row and no `action`; open again, it goes to the proposal skill; Anthropic failing under an open gate gives the same line and no card"""
    before = fingerprint(desk.world)
    closed = say(desk, QUESTION, requestId='closed', allowLlm=False)
    assert 'action' not in closed and turn_row(agent_db, desk.user, 'closed')['skill'] is None and closed['route'] == 'rules' and desk.claude.requests == []
    assert closed['text'] == texts.change_needs_model('vi')
    keyless = TestClient(desk.make(model=None, now=lambda: NOW))
    no_key = ask(keyless, desk.auth, desk.user, text=QUESTION, requestId='no-key', allowLlm=True).json()
    assert 'action' not in no_key and turn_row(agent_db, desk.user, 'no-key')['skill'] is None and no_key['route'] == 'rules' and no_key['text'] == texts.change_needs_model('vi')
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': False}})
    off = say(desk, QUESTION, requestId='off')
    assert 'action' not in off and turn_row(agent_db, desk.user, 'off')['skill'] is None and desk.claude.requests == [] and off['text'] == texts.change_needs_model('vi')
    desk.world['users'].update_one({'_id': desk.user}, {'$set': {'assistantOn': True}})
    desk.claude.up = False  # the gate is open and Anthropic does not answer: the proposal skill was chosen, and without the model it can propose nothing: the same line, never a card
    down = say(desk, QUESTION, requestId='down')
    assert 'action' not in down and down['route'] == 'fallback' and turn_row(agent_db, desk.user, 'down')['skill'] == 'de_xuat_thao_tac' and not pending_rows(agent_db)
    assert down['text'] == texts.change_needs_model('vi')
    desk.claude.up = True
    window_over(desk.client.app)  # a refused connection makes the next calls wait a few seconds (TC-F18-22)
    desk.claude.script['step'] = [propose('set_budget', limit=600_000, categoryIds=[str(desk.categories['Đi lại'])])]
    assert say(desk, QUESTION, requestId='open')['action']['kind'] == 'set_budget'
    assert len(pending_rows(agent_db)) == 1 and fingerprint(desk.world) == before


def test_a_question_without_a_change_verb_never_reaches_the_proposal_skill(desk, agent_db):
    """TC-F14-258 A free question with the gate open goes to the free-question skill (it cannot propose), a pipeline question to its skill, and the proposal skill is never found by a question, a command or the evening digest"""
    desk.claude.script['step'] = [step('get_period_summary'), step('answer', 'unspecified')]
    desk.claude.script['word'] = {'text': 'Thu chi: [[f1]].'}
    free = say(desk, 'cho mình xem tình hình chung nhé', requestId='free')
    assert turn_row(agent_db, desk.user, 'free')['skill'] == 'hoi_tu_do' and 'action' not in free and {'kind', 'month', 'limit', 'transactionIds'}.isdisjoint(schema_of(desk.claude.requests[0])['properties'])
    asked = say(desk, 'tháng này thu bao nhiêu', requestId='read')
    assert turn_row(agent_db, desk.user, 'read')['skill'] == 'thu_chi_ky' and 'action' not in asked and pending_rows(agent_db) == []
    named = ask(desk.client, desk.auth, desk.user, skill='de_xuat_thao_tac', text='/xoa', allowLlm=True).json()
    assert 'action' not in named and pending_rows(agent_db) == []  # a command that names it finds no pipeline skill: the help text


def test_a_change_verb_with_nothing_to_change_ends_with_the_line_and_the_free_skill_keeps_its_own_tools(desk, agent_db):
    """TC-F14-258 A read question that holds a verb ("copy" in "copyright") is still sent to the proposal skill when the gate is open, the model says `answer`, and the user gets the "could not suggest" line, never an invented card; the free-question skill's tools stay all read tools"""
    desk.claude.script['step'] = [propose('none', tool='answer')]
    body = say(desk, 'copy the pho of yesterday', requestId='verb', language='en')
    assert body['text'] == texts.no_proposal('en') and body['route'] == 'fallback' and turn_row(agent_db, desk.user, 'verb')['skill'] == 'de_xuat_thao_tac'
    assert all(REGISTRY.tools[tool.name].side_effect == 'read' for tool in SKILLS['hoi_tu_do'].tools)


# ---- TC-F14-259: the skill eval judges a card ----

def test_the_turn_graph_stops_after_a_proposal_and_the_confirm_routes_are_as_documented():
    """TC-F14-259 route_after_act ends the turn once an action exists, whatever rounds are left; route_after_context sends a confirm to act only for a card that is `done`, and a blocked or declined one to generate_answer"""
    from agent import graph

    assert graph.route_after_act({'agent': True, 'round': 1, 'maxRounds': 4, 'action': {'id': 'x'}}) == 'generate_answer'
    assert graph.route_after_act({'agent': True, 'round': 1, 'maxRounds': 4, 'action': None}) == 'decide'
    state = lambda status: {'blocked': None, 'trigger': 'confirm', 'pendingAction': {'status': status} if status else None}
    assert [graph.route_after_context(state(status)) for status in ('done', 'declined', 'pending', None)] == ['act', 'generate_answer', 'generate_answer', 'generate_answer']
    assert graph.confirm_plan({'status': 'done', 'kind': 'set_budget', 'args': {'month': '2026-11', 'categoryId': None}}) == [{'tool': 'get_budgets', 'args': {'month': '2026-11', 'categoryIds': []}, 'preset': {}}]
    assert graph.confirm_plan({'status': 'pending', 'kind': 'set_budget', 'args': {'month': '2026-11'}}) == [] and graph.confirm_plan(None) == []
    assert graph.confirm_plan({'status': 'done', 'kind': 'set_budget', 'args': {}}) == [] and graph.confirm_plan({'status': 'done', 'kind': 'delete_transaction', 'args': {'id': 'x'}}) == []


# ---- T102: budget statements and đổi/change reach the proposal skill; a read question that holds a change verb never does ----

@pytest.mark.parametrize('text,limit', [('tháng này chi 400 triệu ngân sách cho đi lại', 400_000_000), ('ngân sách đi lại là 3tr', 3_000_000),
                                        ('ngân sách đi lại tháng này 600k thôi', 600_000), ('đổi ngân sách đi lại thành 2tr', 2_000_000), ('change my Đi lại budget to 3tr', 3_000_000),
                                        ('ngân sách đi lại 3.000.000đ', 3_000_000), ('đặt ngân sách đi lại 10.000.000.000.000đ', 10**13)])
def test_tc_f17_106_a_budget_statement_and_doi_change_with_the_model_make_a_set_budget_card(desk, agent_db, text, limit):
    """TC-F17-106 T102: with the gate open and Haiku proposing set_budget, a budget statement with no verb and a request with đổi/change go to the proposal skill and make one set_budget card
    with the user's own number (Express checks it again, D27); nothing else is written"""
    before = fingerprint(desk.world)
    transport = str(desk.categories['Đi lại'])
    desk.claude.script['step'] = [propose('set_budget', limit=limit, categoryIds=[transport])]
    body = say(desk, text, requestId='statement')
    assert body['action']['kind'] == 'set_budget' and body['action']['args'] == {'categoryId': transport, 'month': '2026-11', 'limit': limit}, body['text']
    assert turn_row(agent_db, desk.user, 'statement')['skill'] == 'de_xuat_thao_tac' and len(pending_rows(agent_db)) == 1 and fingerprint(desk.world) == before


@pytest.mark.parametrize('failing', [False, True])
@pytest.mark.parametrize('text,skill', [('tháng này đặt đồ ăn hết bao nhiêu', 'thu_chi_ky'), ('ngân sách tôi đã đặt cho ăn uống là bao nhiêu', 'ngan_sach_con_lai'),
                                        ('how much did I set for my food budget', 'ngan_sach_con_lai'), ('ngân sách ăn uống còn bao nhiêu', 'ngan_sach_con_lai')])
def test_tc_f17_106_with_the_model_a_read_question_holding_dat_or_set_gets_its_read_skill(desk, agent_db, failing, text, skill):
    """TC-F17-106 T102 (seen on staging with Haiku failing): with the gate open, a read question that holds "đặt"/"set" is routed by asks_to_change like with the gate closed: its read
    skill answers with figures, whether Haiku answers or fails; never "Mình chưa đề xuất được thay đổi nào", no card, no row"""
    desk.claude.fail = 'status' if failing else None
    body = say(desk, text, requestId='read')
    assert turn_row(agent_db, desk.user, 'read')['skill'] == skill and body['facts'], body['text']
    assert body['text'] not in (texts.no_proposal(body['lang']), texts.change_needs_model(body['lang'])) and 'action' not in body and pending_rows(agent_db) == []


@pytest.mark.parametrize('failing', [False, True])
@pytest.mark.parametrize('text', ['ngân sách ăn uống 3tr là nhiều hay ít', 'ngân sách ăn uống 2 tuần', 'budget food 3tr ok', 'chi tiêu tháng này thay đổi thế nào so với tháng trước',
                                  'how did my spending change this month', 'tôi có nên đặt ngân sách ăn uống 3tr không', 'should I change my food budget',
                                  'ngân sách ăn uống 3tr thế nào', 'Ăn uống budget 3tr fine', 'đã đổi ngân sách ăn uống chưa', 'change in my budget this month'])
def test_tc_f17_106_with_the_model_a_budget_question_or_a_change_question_never_reaches_the_proposal_skill(desk, agent_db, failing, text):
    """TC-F17-106 review of #200: with the gate open, a budget question with a number or a count, "thay đổi" / "change" in a read question and a nên/should advice question are not
    change requests: the proposal skill does not run, whether Haiku answers or fails, and there is no card, no row and no change line"""
    desk.claude.fail = 'status' if failing else None
    desk.claude.script['step'] = [step('answer', 'unspecified')]
    desk.claude.script['word'] = {'text': 'Thu chi.'}
    body = say(desk, text, requestId='read')
    assert turn_row(agent_db, desk.user, 'read')['skill'] != 'de_xuat_thao_tac' and 'action' not in body and pending_rows(agent_db) == [], body['text']
    assert body['text'] not in (texts.no_proposal(body['lang']), texts.change_needs_model(body['lang']))


def test_tc_f17_106_a_set_budget_for_a_category_the_user_did_not_name_makes_no_card(desk, agent_db):
    """TC-F17-106 review of #200 (S1): the user named Đi lại and the model proposes the budget of Ăn uống: the agent makes no pendingActions row and no card (a proposal holds one
    category, and the words' own one is never replaced), for a budget statement and for a request with a verb"""
    before = fingerprint(desk.world)
    for number, text in enumerate(['ngân sách đi lại là 3tr', 'đặt ngân sách đi lại 3tr', 'đổi ngân sách đi lại thành 3tr']):
        desk.claude.script['step'] = [propose('set_budget', limit=3_000_000, categoryIds=[str(desk.categories['Ăn uống'])])]
        body = say(desk, text, requestId=f'wrong-{number}')
        assert 'action' not in body and body['text'] == texts.no_proposal('vi'), body['text']
    assert pending_rows(agent_db) == [] and fingerprint(desk.world) == before


@pytest.mark.parametrize('text,language', [('xoá khoản phở hôm qua?', 'vi'), ('can you delete the pho of yesterday?', 'en'), ('bạn xoá giúp mình khoản phở hôm qua?', 'vi')])
def test_tc_f17_106_with_the_model_a_request_ending_in_a_question_mark_makes_its_card(desk, agent_db, text, language):
    """TC-F17-106 T102 row 3 with the gate open: a delete request whose verb starts the message (polite words aside) and ends in "?" goes to the proposal skill, which reads the day's
    rows and proposes the one the model names: one delete_transaction card, nothing deleted"""
    before = fingerprint(desk.world)
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense'), delete_pho]
    body = say(desk, text, requestId='ask-delete', language=language)
    assert body['action']['kind'] == 'delete_transaction' and body['action']['args'] == {'id': desk.pho}, body['text']
    assert turn_row(agent_db, desk.user, 'ask-delete')['skill'] == 'de_xuat_thao_tac' and len(pending_rows(agent_db)) == 1 and fingerprint(desk.world) == before
