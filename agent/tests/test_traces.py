# T83: traces (docs/02 §2.13.1, docs/03 §3.7 `turnTraces`, docs/04 §4.11 "Traces, versioned config and health", docs/07 §7.11.2 TC-F16-01…14, 69).
# traced() keeps one span per node; every /v1/turn, /v1/receipt and /v1/categorize leaves one `turnTraces` row when it ends. The real HaikuModel runs against fake_anthropic.FakeAnthropic,
# the rows are on a throwaway mongod as sochitieu_agent (the role of agent/role.json), and a trace is the one place the text lives: logs still hold none of it.
import base64
import json
import logging
import secrets
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import bson
import pytest
from bson import ObjectId, json_util
from fastapi.testclient import TestClient
from pydantic import BaseModel
from pymongo.errors import OperationFailure

from agent.config import ConfigError, Settings
from agent.graph import traced
from agent.setup import main as setup_main
from agent.trace import BATCH, LIMIT, Trace, TraceStore, billed_failure, cap, clean, image_note
from agent.turn_queue import TurnQueue
from conftest import SECRET, mongo_uri
from fake_anthropic import MODEL, FakeAnthropic, window_over
from turn_helpers import NOW, ask, make_user, seed_stats, turn_body

JPEG = b'\xff\xd8\xff\xe0\x00\x10JFIF\x00' + b'photo of a receipt ' * 40
JPEG_B64 = base64.b64encode(JPEG).decode()
CLEAN = {'merchant': 'Highlands Coffee', 'address': None, 'date': '25/11/2026', 'currency': 'VND', 'total_payable': 100_000, 'items': [], 'confidence': 0.9}
LINES = [('Tổng cộng', 100_000), ('Tiền khách đưa', 200_000), ('Tiền thừa', 100_000)]
CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # two skills fit, none decides: the model picks (docs/07 §7.9.3)
PICK = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
STEPS = ['ingress', 'load_context', 'detect_language', 'rewrite_question', 'recall_memory', 'find_skills', 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']


class Clock:
    """A clock a node moves: `traced()` times a node by it, so a span's ms is whatever the test says."""

    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


@pytest.fixture
def desk(turn_app, world, auth):
    """A user with the fixture's November, an app whose model is the fake Anthropic, and the rows of turnTraces as the agent's own user reads them."""
    user = make_user(world)
    seed_stats(world, user)
    claude = FakeAnthropic()
    claude.script['choose'] = PICK
    app = turn_app(model=claude)
    return SimpleNamespace(user=user, app=app, client=TestClient(app), claude=claude, auth=auth, world=world, make=turn_app)


def traces_of(agent_db, **match):
    return list(agent_db['turnTraces'].find(match).sort('_id', 1))


def trace_of(agent_db, request_id):
    [row] = traces_of(agent_db, requestId=request_id)
    return row


def span_of(row, node):
    return next(span for span in row['spans'] if span['node'] == node)


# ---- TC-F16-01 … TC-F16-07: traced() ----

class Node:
    """A graph node as traced() wraps it: moves the clock, returns what it was given."""

    def __init__(self, clock, ms, update):
        self.clock, self.ms, self.update = clock, ms, update

    def __call__(self, state, deps):
        self.clock.now += self.ms / 1000
        return self.update


def start(clock, **state):
    trace = Trace('turn', 'turn-1', request_id='r-1', clock=clock)
    return trace, {'turnId': 'turn-1', 'steps': [], 'timingsMs': [], 'trace': trace, **state}


def test_traced_keeps_one_span_per_node_in_run_order_with_what_it_read_and_returned():
    """TC-F16-01 traced() records one span per node, in run order, with node, startMs, ms, status, input (the fields the node reads) and output (the fields it returned); the node names equal steps"""
    clock = Clock()
    trace, state = start(clock, trigger='chat', text='tháng này thu bao nhiêu', channel='web', unrelated='not read by ingress')
    ingress = traced(Node(clock, 250, {'text': 'tháng này thu bao nhiêu', 'blocked': None}), None, 'ingress')
    find = traced(Node(clock, 40, {'retrieval': 'direct', 'skillCode': 'thu_chi_ky'}), None, 'find_skills')
    state |= ingress(state)
    state |= find(state)

    assert [span['node'] for span in trace.spans] == state['steps'] == ['ingress', 'find_skills']
    assert trace.spans[0] == {'node': 'ingress', 'startMs': 0, 'ms': 250, 'status': 'ok', 'input': {'trigger': 'chat', 'channel': 'web', 'text': 'tháng này thu bao nhiêu'},
                              'output': {'text': 'tháng này thu bao nhiêu', 'blocked': None}}
    assert trace.spans[1]['startMs'] == 250 and trace.spans[1]['ms'] == 40
    assert trace.spans[1]['output'] == {'retrieval': 'direct', 'skillCode': 'thu_chi_ky'}
    assert 'unrelated' not in json.dumps(trace.spans) and 'steps' not in trace.spans[0]['output'] and 'timingsMs' not in trace.spans[0]['output']  # the answer's own bookkeeping is not a span's output


def test_a_node_that_raises_gets_a_span_with_its_class_and_message_and_the_error_goes_on():
    """TC-F16-02 A node that raises gets a span with status error and the class and message in error; the exception is not swallowed"""
    clock = Clock()
    trace, state = start(clock, trigger='chat')

    def broken(state, deps):
        clock.now += 0.5
        raise ValueError('boom')

    with pytest.raises(ValueError, match='boom'):
        traced(broken, None, 'find_skills')(state)
    [span] = trace.spans
    assert (span['node'], span['status'], span['error'], span['ms'], span['output']) == ('find_skills', 'error', 'ValueError: boom', 500, {})


class Choice(BaseModel):
    skill: str


def test_a_node_that_asked_the_model_keeps_the_messages_as_sent_the_schema_name_the_raw_answer_the_tokens_and_the_time():
    """TC-F16-03 A node that asked the model keeps the system and user messages exactly as sent, the JSON schema name, the raw answer text, its tokens and ms"""
    claude = FakeAnthropic()
    claude.script['choose'] = {'skill': 'so_du_vi'}
    model = claude.haiku()
    clock = Clock()
    trace, state = start(clock)

    def decide(state, deps):
        import time
        return {'picked': state['trace'].recording(model).ask('choose', Choice, 'SYSTEM: pick one', '{"question": "momo còn bao nhiêu"}', time.monotonic() + 5).value.skill}

    state |= traced(decide, None, 'decide')(state)
    [call] = span_of({'spans': trace.spans}, 'decide')['prompt']
    assert call['schema'] == 'choose'
    assert call['messages'] == [{'role': 'system', 'content': 'SYSTEM: pick one'}, {'role': 'user', 'content': '{"question": "momo còn bao nhiêu"}'}]
    assert call['raw'] == json.dumps({'skill': 'so_du_vi'}) and (call['promptTokens'], call['completionTokens']) == (120, 18) and isinstance(call['ms'], int)
    assert claude.requests[0]['messages'] == call['messages']  # exactly what the model got
    assert state['picked'] == 'so_du_vi'


def test_a_model_call_that_failed_is_kept_with_its_reason_and_what_the_model_said():
    """TC-F16-03 A call that failed is in the span too, with the reason as a short word and, for an answer that was not the asked JSON, the text the model said"""
    claude = FakeAnthropic()
    claude.script['choose'] = {'skill': 'x'}
    claude.fail = 'not_json'
    clock = Clock()
    trace, state = start(clock)

    def decide(state, deps):
        import time
        try:
            state['trace'].recording(claude.haiku()).ask('choose', Choice, 'SYS', 'USER', time.monotonic() + 5)
        except Exception:
            pass
        return {}

    traced(decide, None, 'decide')(state)
    [call] = trace.spans[0]['prompt']
    assert call['error'] == 'ModelFailed: not_json' and call['raw'] == 'Xin chào, mình là trợ lý.' and 'promptTokens' not in call


def test_a_node_that_asked_the_model_has_its_tokens_and_cost_and_the_row_their_sum_and_a_node_that_did_not_has_neither():
    """TC-F16-71 A span with model calls has tokens {prompt, completion} summed over its calls and costUsd at the Health page's price; a span with none has neither field; the row's costUsd is the sum"""
    claude = FakeAnthropic()
    claude.script['choose'] = [{'skill': 'so_du_vi'}, {'skill': 'so_du_vi'}, {'skill': 'thu_chi_ky'}]
    model = claude.haiku()
    clock = Clock()
    trace, state = start(clock)

    def asks(times, usages):
        def node(state, deps):
            import time
            for usage in usages[:times]:
                claude.usage = usage
                state['trace'].recording(model).ask('choose', Choice, 'SYS', 'USER', time.monotonic() + 5)
            return {}
        return node

    state |= traced(asks(0, []), None, 'ingress')(state)
    state |= traced(asks(2, [{'input_tokens': 1234, 'output_tokens': 56}, {'input_tokens': 1000, 'output_tokens': 44}]), None, 'rewrite_question')(state)
    state |= traced(asks(1, [{'input_tokens': 300, 'output_tokens': 7}]), None, 'decide')(state)
    ingress, rewrite, decide = trace.spans

    assert 'tokens' not in ingress and 'costUsd' not in ingress  # absent, not 0
    assert rewrite['tokens'] == {'prompt': 2234, 'completion': 100} and rewrite['costUsd'] == round((2234 * 0.10 + 100 * 0.50) / 1e6, 8) == 0.0002734
    assert decide['tokens'] == {'prompt': 300, 'completion': 7} and decide['costUsd'] == 0.0000335
    row = trace.finish(state=state)
    assert row['costUsd'] == round(rewrite['costUsd'] + decide['costUsd'], 8) == 0.0003069
    assert (row['promptTokens'], row['completionTokens']) == (2534, 107)


@pytest.mark.parametrize('fail', ['refusal', 'not_json', 'cut', 'wrong_shape'])
def test_a_call_billed_but_failed_leaves_its_span_and_row_without_a_cost_never_a_false_zero(fail):
    """TC-F16-71 A model call that answered but failed (refusal, not JSON, cut at max_tokens, wrong shape) is billed on the Health page, but the trace has no tokens for it: its span has no tokens or costUsd and the row no costUsd (absent, not $0); a priced span beside it keeps its own"""
    claude = FakeAnthropic()
    claude.script['choose'] = {'skill': 'x'}
    spend = []
    model = claude.haiku(SimpleNamespace(add=lambda prompt, completion, name=None: spend.append((prompt, completion))))
    trace, state = start(Clock())

    def node(failing):
        def ask(state, deps):
            import time
            claude.fail = fail if failing else None
            try:
                state['trace'].recording(model).ask('choose', Choice, 'SYS', 'USER', time.monotonic() + 5)
            except Exception:
                pass
            return {}
        return ask

    state |= traced(node(False), None, 'rewrite_question')(state)
    claude.usage = {'input_tokens': 5000, 'output_tokens': 4096}
    state |= traced(node(True), None, 'decide')(state)
    rewrite, decide = trace.spans
    assert spend == [(120, 18), (5000, 4096)]  # the Health page counts both calls
    assert rewrite['tokens'] == {'prompt': 120, 'completion': 18} and rewrite['costUsd'] == 0.000021
    assert 'tokens' not in decide and 'costUsd' not in decide and decide['prompt'][0]['error'] == 'ModelFailed: ' + ('refusal' if fail == 'refusal' else 'not_json')
    assert 'costUsd' not in trace.finish(state=state)


def test_a_billed_failure_is_matched_on_its_reason_word_so_a_detail_added_later_still_counts():
    """TC-F16-71 refusal and not_json are billed with or without a detail after the word; a status, a timeout or any other error is not"""
    assert billed_failure({'error': 'ModelFailed: refusal'}) and billed_failure({'error': 'ModelFailed: not_json'}) and billed_failure({'error': 'ModelFailed: not_json cut at max_tokens'})
    assert not any(billed_failure(call) for call in ({}, {'error': 'ModelFailed: status 400 invalid_request_error'}, {'error': 'ModelFailed: timeout'}, {'error': 'TypeError'}, {'error': 'refusal'}))


def test_a_call_that_got_no_reply_is_not_billed_and_costs_zero():
    """TC-F16-71 A call that timed out has no reply, so the Health page counts nothing and its span says 0 + 0 tokens and costUsd 0"""
    claude = FakeAnthropic()
    claude.fail = 'timeout'
    spend = []
    model = claude.haiku(SimpleNamespace(add=lambda prompt, completion, name=None: spend.append((prompt, completion))))
    trace, state = start(Clock())

    def decide(state, deps):
        import time
        try:
            state['trace'].recording(model).ask('choose', Choice, 'SYS', 'USER', time.monotonic() + 5)
        except Exception:
            pass
        return {}

    state |= traced(decide, None, 'decide')(state)
    assert spend == [] and trace.spans[0]['tokens'] == {'prompt': 0, 'completion': 0} and trace.spans[0]['costUsd'] == 0
    assert trace.finish(state=state)['costUsd'] == 0


def test_a_rules_only_trace_has_no_cost_on_any_span_and_zero_on_the_row():
    """TC-F16-71 A request that never asked the model has no tokens or costUsd on any span and costUsd 0 on the row"""
    clock = Clock()
    trace, state = start(clock)
    state |= traced(Node(clock, 3, {'skillCode': 'thu_chi_ky'}), None, 'find_skills')(state)
    assert all('tokens' not in span and 'costUsd' not in span for span in trace.spans)
    assert trace.finish(state=state)['costUsd'] == 0


def test_a_photo_is_never_kept_only_its_placeholder():
    """TC-F16-04 A receipt image in a prompt and in a request is stored as "[image, 412 KB, image/jpeg]"; no image bytes in any field"""
    photo = base64.b64encode(bytes(412 * 1024)).decode()
    url = f'data:image/jpeg;base64,{photo}'
    held = clean({'messages': [{'role': 'user', 'content': [{'type': 'image_url', 'image_url': {'url': url}}, {'type': 'text', 'text': 'read the receipt'}]}], 'other': {'deep': [url]}})
    assert held['messages'][0]['content'][0]['image_url']['url'] == '[image, 412 KB, image/jpeg]' and held['other']['deep'] == ['[image, 412 KB, image/jpeg]']
    assert photo not in json.dumps(held) and image_note(412 * 1024, 'image/png') == '[image, 412 KB, image/png]'
    assert held['messages'][0]['content'][1]['text'] == 'read the receipt'


def test_a_text_over_20_kb_is_cut_there_and_marked_and_one_at_or_under_is_not():
    """TC-F16-05 A text field over 20 KB is cut at 20 KB and marked truncated: true; one at or under 20 KB is untouched"""
    at, over = 'a' * LIMIT, 'a' * (LIMIT + 1)
    assert cap({'text': at}) == ({'text': at}, False)
    cut, was = cap({'span': {'input': {'text': over, 'other': 'short'}}})
    assert was and len(cut['span']['input']['text'].encode()) == LIMIT == 20 * 1024 and cut['span']['input']['truncated'] is True and cut['truncated'] is True
    assert cut['span']['input']['other'] == 'short'
    accented, _ = cap('ế' * LIMIT)  # three bytes each: cut on a letter, never in the middle of one
    assert len(accented.encode()) <= LIMIT and accented == 'ế' * (LIMIT // 3)
    row = clean({'spans': [{'input': {'text': 'x' * 30_000}}]})
    assert row['spans'][0]['input']['truncated'] is True and len(row['spans'][0]['input']['text']) == LIMIT


def test_a_tool_call_has_its_name_arguments_result_and_time_and_a_failed_one_its_error(desk, agent_db):
    """TC-F16-06 toolCalls entries are {tool, args, ok, ms, resultSummary, ids?, error?}; a failed call has ok: false and its error"""
    body = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='tools-1').json()
    [call] = span_of(trace_of(agent_db, 'tools-1'), 'act')['toolCalls']
    assert call['tool'] == 'get_period_summary' and call['ok'] is True and isinstance(call['ms'], int) and call['args'] == {'start': '2026-11-01', 'end': '2026-11-30'}
    assert call['resultSummary'] == '3 figures' and 'error' not in call
    assert body['text'] and desk.claude.requests == []

    tools = desk.app.state.deps.registry.tools
    tools['get_period_summary'] = replace(tools['get_period_summary'], handler=lambda ctx, args: 1 / 0)
    ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='tools-2')
    [failed] = span_of(trace_of(agent_db, 'tools-2'), 'act')['toolCalls']
    assert (failed['tool'], failed['ok'], failed['error'], failed['resultSummary']) == ('get_period_summary', False, 'ZeroDivisionError', '')


def test_a_listed_tool_says_how_many_rows_it_returned(desk, agent_db):
    """TC-F16-06 resultSummary is a count ("3 transactions"), never the rows themselves"""
    ask(desk.client, desk.auth, desk.user, text='top 3 khoản chi lớn nhất tháng này', requestId='list-1')
    [call] = span_of(trace_of(agent_db, 'list-1'), 'act')['toolCalls']
    assert (call['tool'], call['ok'], call['resultSummary']) == ('list_transactions', True, '3 transactions')
    assert 'ids' in call and len(call['ids']) == 3  # the transaction ids a read returned stay on the call, as in agentTurns


def test_a_part_that_failed_while_the_request_still_answered_is_degraded_and_the_status_stays_ok(desk, agent_db):
    """TC-F16-07 A span that failed while the request still answered (model timeout, the rules answered; a tool that raised) adds degraded: [{node, reason}] and the status stays ok"""
    desk.claude.fail = 'timeout'
    body = ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId='degraded-1', allowLlm=True).json()
    assert body['card']['kind'] == 'ask_back'  # the model timed out and the turn asked back by rules
    row = trace_of(agent_db, 'degraded-1')
    assert (row['status'], row['reason']) == ('ok', None)
    assert row['degraded'] == [{'node': 'detect_language', 'reason': 'ModelFailed: timeout'}, {'node': 'decide', 'reason': 'ModelFailed: down'}]  # T88: the language call fails first; T91: it starts a short wait, so the choice makes no request and says `down` (TC-F18-22)
    assert (span_of(row, 'decide')['status'], span_of(row, 'decide')['error']) == ('degraded', 'ModelFailed: down')
    assert span_of(row, 'ingress')['status'] == 'ok'
    assert row['route'] == 'rules' and row['model'] is None and (row['promptTokens'], row['completionTokens']) == (0, 0)  # nothing the model said was used

    tools = desk.app.state.deps.registry.tools
    tools['get_period_summary'] = replace(tools['get_period_summary'], handler=lambda ctx, args: 1 / 0)
    ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='degraded-2')
    broken = trace_of(agent_db, 'degraded-2')
    assert broken['status'] == 'ok' and broken['degraded'] == [{'node': 'act', 'reason': 'get_period_summary: ZeroDivisionError'}] and span_of(broken, 'act')['status'] == 'degraded'


# ---- TC-F16-08: the header ----

def test_the_header_of_a_turn_row(desk, agent_db):
    """TC-F16-08 turnId is the id the log lines print (the X-Request-Id), requestId the one Express sent, with kind, route, retrieval, ms, bytes and configVersions (the skill that answered, 0 = from code: T86); the bearer secret is nowhere in the row"""
    response = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='head-1', threadKey='web')
    body = response.json()
    row = trace_of(agent_db, 'head-1')
    assert row['turnId'] == response.headers['X-Request-Id'] and row['requestId'] == 'head-1'
    assert (row['kind'], row['trigger'], row['channel'], row['threadKey'], row['language'], row['userId']) == ('turn', 'chat', 'web', 'web', 'vi', desk.user)
    assert (row['route'], row['skillCode'], row['retrieval'], row['model'], row['status'], row['reason'], row['degraded']) == ('rules', 'thu_chi_ky', 'direct', None, 'ok', None, [])
    assert (row['promptTokens'], row['completionTokens'], row['configVersions'], row['actionId']) == (0, 0, {'skill:thu_chi_ky': 0}, None)
    assert isinstance(row['ms'], int) and row['ms'] >= 0 and row['createdAt'] == NOW
    assert isinstance(row['bytes'], int) and abs(row['bytes'] - len(bson.encode({key: one for key, one in row.items() if key not in ('_id', 'bytes')}))) < 32  # the size of the row, for the cap
    assert row['request']['text'] == 'tháng này thu bao nhiêu?' and row['request']['requestId'] == 'head-1' and row['response']['text'] == body['text']
    assert [span['node'] for span in row['spans']] == body['steps']
    assert SECRET not in json_util.dumps(row) and 'Bearer' not in json_util.dumps(row)


def test_a_receipt_and_a_category_suggestion_have_no_chat_fields_and_carry_the_request_id_they_were_sent(desk, agent_db):
    """TC-F16-08 trigger, channel, threadKey and language are null for a receipt and a category suggestion; requestId is the uuid Express sent, null only when a call sent none"""
    read = {'merchant': 'Highlands Coffee', 'address': None, 'date': '25/11/2026', 'currency': 'VND', 'total_payable': 100_000, 'items': [], 'confidence': 0.9}
    desk.claude.script.update({'receipt': read, 'lines': {'lines': [{'label': a, 'amount': b} for a, b in LINES]}, 'transcript': {'text_lines': ['Tổng cộng 100.000']}, 'numbers': {'numbers': ['100.000']}})
    body = {'userId': str(desk.user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'web', 'fileRef': 'upload', 'allowLlm': True}
    assert desk.client.post('/v1/receipt', json=body | {'requestId': 'uuid-1'}, headers=desk.auth).status_code == 200
    assert desk.client.post('/v1/receipt', json=body, headers=desk.auth).status_code == 200  # a caller that sent none
    sent, unsent = traces_of(agent_db, kind='receipt')
    assert sent['requestId'] == 'uuid-1' and unsent['requestId'] is None
    for row in (sent, unsent):
        assert (row['trigger'], row['channel'], row['threadKey'], row['language'], row['skillCode'], row['retrieval']) == (None, None, None, None, None, None)
        assert row['userId'] == desk.user and row['request']['platform'] == 'web'

    desk.world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': 'Ăn uống', 'en': 'Food'}, 'keywords': ['pho'], 'deletedAt': None})
    assert desk.client.post('/v1/categorize', json={'userId': str(desk.user), 'note': 'phở bò', 'allowLlm': False, 'requestId': 'uuid-2'}, headers=desk.auth).status_code == 200
    [suggested] = traces_of(agent_db, kind='categorize')
    assert suggested['requestId'] == 'uuid-2' and (suggested['trigger'], suggested['channel'], suggested['threadKey'], suggested['language']) == (None, None, None, None)
    assert suggested['request']['note'] == 'phở bò'


# ---- TC-F16-09: the size cap ----

def fill(agent_db, count, size=2000, start=0):
    agent_db['turnTraces'].insert_many([{'kind': 'turn', 'status': 'ok', 'requestId': f'old-{start + n}', 'pad': 'x' * size, 'createdAt': NOW + timedelta(seconds=start + n)} for n in range(count)])


def test_the_agent_cuts_the_oldest_traces_in_batches_of_500_until_under_the_cap_and_checks_once_a_minute(world, agent_db):
    """TC-F16-09 TRACE_MAX_MB: the agent (not monitor) reads the size with collStats after an insert, at most once a minute (fake clock); while turnTraces is bigger the oldest rows go in batches of 500; it stops when under the cap"""
    now = {'t': 1000.0}
    store = TraceStore(agent_db, 1000, clock=lambda: now['t'])  # a cap nothing reaches
    fill(agent_db, 1100)
    used = store.size_mb()
    assert BATCH == 500 and 1.9 < used < 3

    store.max_mb = used * 0.7  # one batch (45 %) is enough
    store.write({'kind': 'turn', 'status': 'ok', 'requestId': 'new-1', 'createdAt': NOW + timedelta(days=1)})
    assert agent_db['turnTraces'].count_documents({}) == 1101 - 500
    assert agent_db['turnTraces'].find_one({'requestId': 'old-0'}) is None and agent_db['turnTraces'].find_one({'requestId': 'old-499'}) is None  # the oldest went
    assert agent_db['turnTraces'].find_one({'requestId': 'old-500'}) is not None and agent_db['turnTraces'].find_one({'requestId': 'new-1'}) is not None

    store.max_mb = 0.01  # far under: but the size was read less than a minute ago
    now['t'] += 59
    store.write({'kind': 'turn', 'status': 'ok', 'requestId': 'new-2', 'createdAt': NOW + timedelta(days=1, seconds=1)})
    assert agent_db['turnTraces'].count_documents({}) == 1101 - 500 + 1  # nothing was looked at, nothing was cut
    now['t'] += 2
    store.write({'kind': 'turn', 'status': 'ok', 'requestId': 'new-3', 'createdAt': NOW + timedelta(days=1, seconds=2)})
    assert agent_db['turnTraces'].count_documents({}) == 0  # the batches of 500 took the 601 oldest and the last one, however few


def test_the_cap_stops_between_batches_when_under(world, agent_db):
    """TC-F16-09 A cap two batches away deletes two batches and keeps the rest, never everything"""
    store = TraceStore(agent_db, 1000, clock=lambda: 0.0)
    fill(agent_db, 1600)
    store.max_mb = store.size_mb() * 0.3  # 1600 → 1100 → 600 → 100 is the first count under 30 %
    store.enforce()
    assert agent_db['turnTraces'].count_documents({}) == 100
    assert sorted(row['requestId'] for row in agent_db['turnTraces'].find({}, {'requestId': 1})) == sorted(f'old-{n}' for n in range(1500, 1600))


def test_the_cap_is_a_setting_with_a_default_of_150(settings):
    """TC-F16-09 TRACE_MAX_MB is read from the environment, 150 by default; a bad value stops the start"""
    assert settings.trace_max_mb == 150
    env = {'AGENT_SECRET': SECRET, 'MONGODB_URI_AGENT': settings.mongodb_uri_agent}
    assert Settings.from_env(env).trace_max_mb == 150 and Settings.from_env(env | {'TRACE_MAX_MB': '1'}).trace_max_mb == 1 and Settings.from_env(env | {'TRACE_MAX_MB': '0.5'}).trace_max_mb == 0.5
    for bad in ('0', '-3', 'many', 'nan'):
        with pytest.raises(ConfigError, match='TRACE_MAX_MB'):
            Settings.from_env(env | {'TRACE_MAX_MB': bad})


# ---- TC-F16-10 … TC-F16-12: one row per request ----

def confirm_body(desk, user):
    action = desk.world['pendingActions'].insert_one({'userId': user, 'channel': 'web', 'threadKey': 'web', 'kind': 'set_budget', 'status': 'done', 'summary': 'Đặt ngân sách tháng 11: 2.000.000',
                                                    'args': {'categoryId': None, 'month': '2026-11', 'limit': 2_000_000}, 'expiresAt': NOW + timedelta(minutes=10), 'createdAt': NOW}).inserted_id
    return {'trigger': 'confirm', 'actionId': str(action), 'text': None}


@pytest.mark.parametrize('trigger', ['chat', 'confirm', 'schedule', 'event'])
def test_each_trigger_writes_exactly_one_row_when_the_request_ends_and_its_spans_match_the_steps(desk, agent_db, trigger):
    """TC-F16-10 Each trigger (chat, confirm, schedule, event) writes exactly one turnTraces row, when the request ends, and its spans match steps in order"""
    fields = {'chat': {'text': 'tháng này thu bao nhiêu?'}, 'confirm': confirm_body(desk, desk.user), 'schedule': {'trigger': 'schedule', 'skill': 'ban_tin_toi', 'text': None, 'channel': 'telegram', 'threadKey': 'tg'},
              'event': {'trigger': 'event', 'text': None, 'channel': 'telegram', 'threadKey': 'chat-1', 'event': {'kind': 'category_tap', 'word': 'pho', 'categoryId': str(ObjectId())}}}[trigger]
    request_id = f'one-{trigger}'
    response = ask(desk.client, desk.auth, desk.user, requestId=request_id, **fields)
    assert response.status_code == 200
    [row] = traces_of(agent_db, requestId=request_id)
    assert row['trigger'] == trigger and row['status'] == 'ok' and row['kind'] == 'turn'
    assert [span['node'] for span in row['spans']] == response.json()['steps'] and row['spans'][-1]['node'] == 'save_turn'
    assert agent_db['turnTraces'].count_documents({}) == 1
    assert all(isinstance(span['startMs'], int) and isinstance(span['ms'], int) and span['status'] in ('ok', 'degraded') for span in row['spans'])  # a tap on a category that is not the user's: its tool says no, the turn still answers
    assert row['response']['steps'] == response.json()['steps']


def test_a_turn_that_used_the_model_has_the_prompt_and_the_raw_answer_on_that_node_and_a_rules_turn_has_none(desk, agent_db):
    """TC-F16-11 A turn that used the model has prompt and the raw answer on that node; a rules-only turn (model stopped, route: rules) has none"""
    model = ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId='model-1', allowLlm=True).json()
    assert model['route'] == 'agent'
    row = trace_of(agent_db, 'model-1')
    decide = span_of(row, 'decide')
    [call] = decide['prompt']
    assert call['schema'] == 'choose' and json.loads(call['raw']) == PICK and [m['role'] for m in call['messages']] == ['system', 'user']
    assert 'số dư tháng này' in call['messages'][1]['content']  # the question, as the model got it
    assert [name for name in ('prompt' in span and span['node'] for span in row['spans']) if name] == ['detect_language', 'decide']  # T88: the language call is a model call too
    assert (row['route'], row['model'], row['promptTokens'], row['completionTokens'], row['skillCode'], row['retrieval']) == ('model', MODEL, 240, 36, 'so_du_vi', 'choose')
    assert decide['tokens'] == {'prompt': 120, 'completion': 18} and decide['costUsd'] == 0.000021 and row['costUsd'] == 0.000042  # TC-F16-71: detect_language's call is the other half

    desk.claude.requests.clear()
    rules = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='rules-1', allowLlm=False).json()
    assert rules['route'] == 'rules' and desk.claude.requests == []
    quiet = trace_of(agent_db, 'rules-1')
    assert quiet['route'] == 'rules' and all('prompt' not in span and 'costUsd' not in span for span in quiet['spans']) and quiet['model'] is None and quiet['costUsd'] == 0


def test_a_receipt_leaves_a_receipt_row_with_its_four_asks_and_no_photo(desk, agent_db):
    """TC-F16-12 /v1/receipt writes a kind: receipt row with its own spans and no image bytes: the request and the prompts hold the placeholder"""
    desk.claude.script.update({'receipt': CLEAN, 'lines': {'lines': [{'label': a, 'amount': b} for a, b in LINES]},
                             'transcript': {'text_lines': [f'{a} {b:,}'.replace(',', '.') for a, b in LINES]}, 'numbers': {'numbers': ['100.000']}})
    body = {'userId': str(desk.user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'telegram', 'fileRef': 'AgACAgUAAxkBAAIB-photo', 'allowLlm': True, 'requestId': 'receipt-uuid'}
    response = desk.client.post('/v1/receipt', json=body, headers=desk.auth)
    assert response.status_code == 200 and response.json()['total'] == 100_000
    row = trace_of(agent_db, 'receipt-uuid')
    assert (row['kind'], row['status'], row['route'], row['model'], row['turnId']) == ('receipt', 'ok', 'model', MODEL, response.headers['X-Request-Id'])
    assert [span['node'] for span in row['spans']] == ['ingress', 'read_receipt', 'check_total', 'reconcile', 'save_turn']
    read = span_of(row, 'read_receipt')
    assert sorted(call['schema'] for call in read['prompt']) == ['lines', 'numbers', 'receipt', 'transcript'] and read['toolCalls'][0]['tool'] == 'read_receipt'
    assert (row['promptTokens'], row['completionTokens']) == (480, 72)  # four asks of 120 and 18
    assert read['tokens'] == {'prompt': 480, 'completion': 72} and read['costUsd'] == 0.000084 and row['costUsd'] == read['costUsd']  # TC-F16-71: priced in the receipt graph too
    assert '[image, 1 KB, image/jpeg]' in json.dumps(read['prompt']) and row['request']['image'] == '[image, 1 KB, image/jpeg]'
    assert JPEG_B64 not in json_util.dumps(row) and JPEG_B64[:60] not in json_util.dumps(row) and 'base64' not in json_util.dumps(row)
    assert row['response']['total'] == 100_000


def test_a_category_suggestion_leaves_a_categorize_row(desk, agent_db):
    """TC-F16-12 /v1/categorize writes a kind: categorize row with its own spans"""
    desk.world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': 'Ăn uống', 'en': 'Food'}, 'keywords': ['pho'], 'deletedAt': None})
    response = desk.client.post('/v1/categorize', json={'userId': str(desk.user), 'note': 'phở bò', 'merchant': 'Quán Phở', 'allowLlm': False}, headers=desk.auth)
    assert response.status_code == 200
    [row] = traces_of(agent_db, kind='categorize')
    assert [span['node'] for span in row['spans']] == ['nearest_category', 'save_turn'] and row['status'] == 'ok' and row['turnId'] == response.headers['X-Request-Id']
    assert span_of(row, 'nearest_category')['toolCalls'][0]['tool'] == 'suggest_category' and row['response'] == response.json()


# ---- the errors the agent answers itself ----

def test_a_duplicate_a_busy_agent_a_limit_and_a_crash_each_leave_a_row_with_their_code(turn_app, world, agent_db, auth):
    """TC-F16-10 An error the agent answers itself (DUPLICATE, AGENT_BUSY, RATE_LIMITED, INTERNAL) has its own row, with the code in status and a short word in reason"""
    user = make_user(world)
    seed_stats(world, user)
    app = turn_app(queue=TurnQueue(running=1, waiting=0))
    client = TestClient(app, raise_server_exceptions=False)
    assert ask(client, auth, user, requestId='dup-1').status_code == 200
    assert ask(client, auth, user, requestId='dup-1').status_code == 409
    first, again = traces_of(agent_db, requestId='dup-1')
    assert (first['status'], again['status'], again['reason']) == ('ok', 'DUPLICATE', 'Duplicate') and again['response'] == {'error': {'code': 'DUPLICATE', 'message': 'This request was already answered'}}
    assert span_of(again, 'ingress')['status'] == 'error' and span_of(again, 'ingress')['error'] == 'Duplicate'

    with app.state.queue.slot():  # the one slot is taken: the next question is refused before anything runs
        assert ask(client, auth, user, requestId='busy-1').status_code == 503
    [busy] = traces_of(agent_db, requestId='busy-1')
    assert (busy['status'], busy['reason'], busy['spans'], busy['route'], busy['skillCode']) == ('AGENT_BUSY', 'Busy', [], 'rules', None)

    registry = app.state.deps.registry
    registry.tools['get_period_summary'] = replace(registry.tools['get_period_summary'], handler=lambda ctx, args: 1 / 0)
    crashed = ask(client, auth, user, trigger='schedule', skill='ban_tin_toi', text=None, channel='telegram', threadKey='tg', requestId='crash-1')
    assert crashed.status_code == 500
    [crash] = traces_of(agent_db, requestId='crash-1')
    assert (crash['status'], crash['reason']) == ('INTERNAL', 'ScheduledTurnFailed') and span_of(crash, 'generate_answer')['status'] == 'error'
    assert crash['response']['error']['code'] == 'INTERNAL'


def test_a_receipt_that_cannot_be_read_and_one_over_the_daily_cap_leave_their_rows(desk, agent_db):
    """TC-F16-12 A closed gate, a reader that does not answer and the daily cap each leave a receipt row with AGENT_UNAVAILABLE or RATE_LIMITED; a read that is no read leaves no receiptReads row but does leave a trace"""
    body = {'userId': str(desk.user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'web', 'fileRef': 'upload', 'allowLlm': False}
    assert desk.client.post('/v1/receipt', json=body | {'requestId': 'closed'}, headers=desk.auth).status_code == 503
    assert (trace_of(agent_db, 'closed')['status'], trace_of(agent_db, 'closed')['reason'], trace_of(agent_db, 'closed')['request']['image']) == ('AGENT_UNAVAILABLE', 'ModelOff', '[image, 1 KB, image/jpeg]')

    desk.claude.fail = 'timeout'
    assert desk.client.post('/v1/receipt', json=body | {'allowLlm': True, 'requestId': 'down'}, headers=desk.auth).status_code == 503
    down = trace_of(agent_db, 'down')
    assert (down['status'], down['reason']) == ('AGENT_UNAVAILABLE', 'ReaderUnavailable') and span_of(down, 'read_receipt')['status'] == 'error' and span_of(down, 'read_receipt')['error'] == 'ReaderUnavailable'
    assert 'ModelFailed: timeout' in [call['error'] for call in down['spans'][1]['prompt']] and 'ingress' == down['spans'][0]['node']  # the four asks start together: the first to time out makes the others say `down` (TC-F18-22)
    assert desk.world['receiptReads'].count_documents({}) == 0

    desk.claude.fail = None
    desk.world['receiptReads'].insert_many([{'userId': desk.user, 'createdAt': NOW - timedelta(minutes=n)} for n in range(30)])
    assert desk.client.post('/v1/receipt', json=body | {'allowLlm': True, 'requestId': 'capped'}, headers=desk.auth).status_code == 429
    assert (trace_of(agent_db, 'capped')['status'], trace_of(agent_db, 'capped')['reason']) == ('RATE_LIMITED', 'RateLimited')


def test_a_trace_that_cannot_be_written_never_changes_the_answer(desk, agent_db, caplog, monkeypatch):
    """TC-F16-10 A failed trace insert is logged by class only and the caller still gets the same answer"""
    expected = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='same-1').json()

    def refuse(row):
        raise OperationFailure('not authorized to insert into turnTraces: the question tháng này thu bao nhiêu')

    monkeypatch.setattr(desk.app.state.traces, 'write', refuse)
    with caplog.at_level(logging.DEBUG, logger='uvicorn.error'):
        response = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='same-2')
    assert response.status_code == 200 and response.json() == expected | {'timingsMs': response.json()['timingsMs']}
    assert agent_db['turnTraces'].count_documents({'requestId': 'same-2'}) == 0
    assert 'node=trace error=OperationFailure' in caplog.text and 'not authorized' not in caplog.text and 'tháng này' not in caplog.text


@pytest.mark.parametrize('broken', ['begin', 'add_span'])
def test_a_trace_bookkeeping_bug_never_changes_the_answer_and_never_hides_a_node_error(desk, caplog, monkeypatch, broken):
    """TC-F16-10 (review round 1) a span that cannot be kept is logged by class only; the answer is the same, and a node that raised still raises its own error"""
    expected = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='b-1').json()
    monkeypatch.setattr(Trace, broken, lambda self, *a, **k: (_ for _ in ()).throw(RuntimeError('span broke on tháng này')))
    with caplog.at_level(logging.DEBUG, logger='uvicorn.error'):
        response = ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='b-2')
        clock = Clock()
        _, state = start(clock, trigger='chat')
        assert traced(Node(clock, 5, {}), None, 'find_skills')(state)['steps'] == ['find_skills']

        def raises(state, deps):
            raise ValueError('the node broke')

        with pytest.raises(ValueError, match='the node broke'):
            traced(raises, None, 'find_skills')(state)
    assert response.status_code == 200 and response.json() == expected | {'timingsMs': response.json()['timingsMs']}
    assert 'node=trace error=RuntimeError' in caplog.text and 'span broke' not in caplog.text and 'tháng này' not in caplog.text


# ---- TC-F16-13, TC-F16-14: setup and the role ----

def test_setup_creates_turn_traces_with_its_six_indexes_and_no_ttl(mongo, db):
    """TC-F16-13 python -m agent.setup creates turnTraces with the indexes createdAt, (status, createdAt), (userId, createdAt), (channel, threadKey, createdAt), requestId and turnId, and no TTL"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    found = {tuple(map(tuple, info['key'])): info for name, info in db['turnTraces'].index_information().items() if name != '_id_'}
    assert set(found) == {(('createdAt', 1),), (('status', 1), ('createdAt', -1)), (('userId', 1), ('createdAt', -1)), (('channel', 1), ('threadKey', 1), ('createdAt', 1)), (('requestId', 1),), (('turnId', 1),)}
    assert all('expireAfterSeconds' not in info and not info.get('unique') for info in found.values())
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0 and len(db['turnTraces'].index_information()) == 7  # a second run changes nothing


def test_the_agents_role_can_find_insert_remove_and_read_the_size_of_turn_traces_and_nothing_else(mongo, world, db, agent_db):
    """TC-F16-14 The agent's role can find, insert and remove on turnTraces (and collStats it) and still cannot update it, index it, drop it, change transactions or budgets, or read users"""
    agent_db['turnTraces'].insert_one({'_id': 'mine', 'status': 'ok', 'createdAt': NOW})
    assert agent_db['turnTraces'].find_one({'_id': 'mine'})['status'] == 'ok'
    assert agent_db.command('collStats', 'turnTraces')['size'] > 0
    assert agent_db['turnTraces'].delete_many({'_id': {'$in': ['mine']}}).deleted_count == 1

    def refused(action):
        with pytest.raises(OperationFailure) as error:
            action()
        assert error.value.code == 13

    agent_db['turnTraces'].insert_one({'_id': 'again', 'status': 'ok'})
    refused(lambda: agent_db['turnTraces'].update_one({'_id': 'again'}, {'$set': {'status': 'x'}}))
    refused(lambda: agent_db['turnTraces'].create_index('status'))
    refused(lambda: agent_db.drop_collection('turnTraces'))
    refused(lambda: agent_db.command('collStats', 'transactions'))
    refused(lambda: agent_db['transactions'].insert_one({'x': 1}))
    refused(lambda: agent_db['budgets'].delete_one({}))
    refused(lambda: agent_db['users'].find_one())
    role = mongo.role['privileges']
    assert {'actions': ['find', 'insert', 'remove', 'collStats'], 'collections': ['turnTraces']} in role


# ---- TC-F16-69 (the agent's half): logs hold none of the text ----

def test_the_log_holds_none_of_the_question_the_figure_or_the_prompt_whatever_the_turn_did(desk, agent_db, caplog):
    """TC-F16-69 An ok turn, a model failure, an agent error and a receipt with a sentinel question and amount: the agent's log holds none of them (TC-F14-97, 237 still hold); only the trace does"""
    secret_question = f'SENTINEL-{secrets.token_hex(4)} số dư tháng này tiêu bao nhiêu 7.654.321'
    with caplog.at_level(logging.DEBUG):
        ask(desk.client, desk.auth, desk.user, text=secret_question, requestId='log-1', allowLlm=True)  # the model picks
        desk.claude.fail = 'timeout'
        ask(desk.client, desk.auth, desk.user, text=secret_question, requestId='log-2', allowLlm=True)  # the model fails
        desk.claude.fail = None
        window_over(desk.app)  # the timeout makes the next calls wait a few seconds (TC-F18-22)
        ask(desk.client, desk.auth, desk.user, text=secret_question, requestId='log-2')  # a repeat: an error the agent answers itself
        desk.claude.script.update({'receipt': CLEAN | {'merchant': 'SENTINEL-SHOP'}, 'lines': {'lines': []}, 'transcript': {'text_lines': []}, 'numbers': {'numbers': []}})
        desk.client.post('/v1/receipt', json={'userId': str(desk.user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'web', 'fileRef': 'SENTINEL-REF', 'allowLlm': True, 'requestId': 'log-3'}, headers=desk.auth)
    for sentinel in ('SENTINEL', '7.654.321', 'tiêu bao nhiêu', JPEG_B64[:40]):
        assert sentinel not in caplog.text, sentinel
    assert secret_question in json_util.dumps(trace_of(agent_db, 'log-1'), ensure_ascii=False) and 'SENTINEL-SHOP' in json_util.dumps(trace_of(agent_db, 'log-3'))  # the trace is where the text lives
