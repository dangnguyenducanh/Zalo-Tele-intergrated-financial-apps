# T89: Claude Haiku 5.5 next to Qwen (docs/02 §2.14.2, §2.14.4; docs/07 §7.12 TC-F17-30…53). The REAL agent.llm.HaikuModel runs against fake_anthropic.FakeAnthropic (the `anthropic` SDK over an httpx2
# MockTransport, recording every request), Qwen against fake_vllm.FakeVllm: nothing here has a key, a GPU or a socket, and a test that must never reach Anthropic asserts ZERO recorded requests.
import base64
import inspect
import json
import logging
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from types import SimpleNamespace

import anthropic
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo import MongoClient
from pymongo.errors import OperationFailure

from agent import graph, prompts
from agent.config import ConfigError, Settings
from agent.llm import ChatModel, HaikuModel, ModelFailed
from agent.model_input import note
from agent.model_nodes import Language, Wording, choice_model
from agent.schemas import ReceiptRequest
from agent.setup import main as setup_main
from agent.tools import read_receipt as receipt_tool
from agent.usage import Usage, cost
from conftest import DB, SECRET, mongo_uri
from fake_anthropic import KEY, MODEL as HAIKU, TASKS, FakeAnthropic
from fake_vllm import MODEL as QWEN, FakeVllm
from test_agent_mode import DONE, FREE, Near, step
from test_categorizer import NOTE, SCORES, categorize, category, id_of, make_categories, said, start as start_categorizer, text_of
from test_receipt import CLEAN, JPEG_B64, answers, body_of, reading
from turn_helpers import NOW, ask, make_user, seed_stats, seed_wallets, turn_row

CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # two skills fit: with the gate open the model picks
PICK = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
NO_TOTAL = reading(None, ('Tiền khách đưa', 200_000), ('Tiền thừa', 100_000))  # no payable total on the paper: check_total says NO_TOTAL


def tasks(fx):
    return [TASKS[body['output_config']['format']['schema']['title']] for body in fx.requests]


def request_of(fx, task):
    return next(body for body in fx.requests if TASKS[body['output_config']['format']['schema']['title']] == task)


@pytest.fixture
def lab(turn_app, world, auth, agent_db):
    """A user whose app is in Vietnamese with the fixture's November and two wallets, a fake vLLM, a fake Anthropic and `start(key=…)`: the app with (or without) a key on a clock a test can move."""
    user = make_user(world)
    seed_stats(world, user)
    seed_wallets(world, user)
    lab = SimpleNamespace(user=user, vllm=FakeVllm(), fx=FakeAnthropic(), auth=auth, world=world, db=agent_db, clock={'now': NOW}, make=turn_app)
    lab.fx.script['choose'] = lab.vllm.script['choose'] = PICK

    def start(key=KEY, **overrides):
        lab.app = turn_app(settings={'anthropic_api_key': key} if key else {}, anthropic_http_client=lab.fx.client, chat_model=lab.vllm.chat_model(), now=lambda: lab.clock['now'],
                           **({'embedder': Near(FREE, 'get_period_summary')} | overrides))
        lab.client = TestClient(lab.app)
        return lab

    lab.start = start
    return start()


def say(lab, text=CHOOSE, model='auto', user=None, **fields):
    return ask(lab.client, lab.auth, user or lab.user, text=text, **({'allowLlm': True, 'assistantModel': model} | fields)).json()


def never(lab):
    """Anthropic is never reached: no request, to any host."""
    assert lab.fx.requests == [] and lab.fx.strangers == []


# ---- the client: TC-F17-30, 31, 32 ----

def haiku_model(fx, usage=None):
    return HaikuModel(KEY, HAIKU, usage, http_client=fx.client)


def test_the_request_is_the_nodes_prompt_and_schema_with_low_effort_and_no_sampling_options(monkeypatch):
    """TC-F17-30 model claude-haiku-5-5, the node's system and user text, output_config.format from the node's schema, its max_tokens, effort low, no temperature and no top_p even when ask() is given them, max_retries 0, a timeout of the time left capped at the call's limit, a fixed base URL, ChatModel's signature"""
    monkeypatch.setenv('ANTHROPIC_BASE_URL', 'https://elsewhere.example')
    fx = FakeAnthropic()
    fx.script['word'] = {'text': 'Chi: [[f1]]'}
    model = haiku_model(fx)
    answer = model.ask('word', Wording, 'the system prompt', '{"question": "q"}', time.monotonic() + 4, temperature=0.7, top_p=0.8, max_tokens=512, call_seconds=10)
    [body] = fx.requests
    assert (body['model'], body['system'], body['max_tokens'], body['output_config']['effort']) == (HAIKU, 'the system prompt', 512, 'low')
    assert body['messages'] == [{'role': 'user', 'content': '{"question": "q"}'}] and 'temperature' not in body and 'top_p' not in body
    assert body['output_config']['format']['type'] == 'json_schema' and body['output_config']['format']['schema'] == anthropic.transform_schema(Wording.model_json_schema())
    assert model.client.max_retries == 0 and 0 < fx.timeouts[0]['read'] <= 4 and fx.strangers == [] and fx.headers[0]['host'] == 'api.anthropic.com'  # a stray ANTHROPIC_BASE_URL changes nothing
    assert (answer.value.text, answer.prompt_tokens, answer.completion_tokens, answer.model, answer.provider, answer.raw) == ('Chi: [[f1]]', 200, 30, HAIKU, 'anthropic', '{"text": "Chi: [[f1]]"}')
    assert list(inspect.signature(HaikuModel.ask).parameters) == list(inspect.signature(ChatModel.ask).parameters)
    model.ask('word', Wording, '', 'u', time.monotonic() + 60, call_seconds=3)
    assert 'system' not in fx.requests[1] and fx.timeouts[1]['read'] <= 3  # an empty system text leaves the system message out; the call's own limit caps the time left


def test_no_proxy_setting_of_the_environment_is_read_for_the_anthropic_call(monkeypatch):
    """TC-F17-30 with HTTPS_PROXY, HTTP_PROXY and ALL_PROXY set the client mounts no proxy (no setting sends the key and the prompts through another host), while the SDK's own default client would"""
    for name in ('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'ALL_PROXY'):
        monkeypatch.setenv(name, 'http://proxy.example:3128')
    assert anthropic.Anthropic(api_key=KEY)._client._mounts  # the control: the SDK's default client reads the proxy
    assert HaikuModel(KEY, HAIKU).client._client._mounts == {}


@pytest.mark.parametrize('fail,reason', [('down', 'down'), ('timeout', 'timeout'), ('400', 'status'), ('401', 'status'), ('429', 'status'), ('500', 'status'), ('refusal', 'refusal'),
                                         ('not_json', 'not_json'), ('wrong_shape', 'not_json'), ('cut', 'not_json'), ('enum', 'not_json'), ('deadline', 'deadline')])
def test_every_way_a_call_fails_is_one_model_failed_with_a_short_word(fail, reason, caplog):
    """TC-F17-31 a refused connection is down, a timeout timeout, 400, 401, 429 and 500 status, a refusal refusal, a text that is not the schema or names a value outside an enum not_json (the raw text kept), under the minimum time deadline with no request; nothing holds the key, the prompt or the answer"""
    fx = FakeAnthropic()
    schema = choice_model(['so_du_vi'], ['a' * 24], [])
    fx.script['choose'] = {**PICK, 'skill': 'thu_chi_ky'}
    fx.up, fx.fail = fail != 'down', None if fail in ('down', 'enum', 'deadline') else fail
    deadline = time.monotonic() + (1 if fail == 'deadline' else 30)
    with caplog.at_level(logging.DEBUG), pytest.raises(ModelFailed) as failed:
        haiku_model(fx).ask('choose', schema, 'SENTINEL-system', 'SENTINEL-user', deadline)
    assert failed.value.reason == reason and str(failed.value) == reason
    assert (failed.value.raw is not None) == (reason == 'not_json') and (fx.requests == []) == (fail in ('down', 'deadline'))
    everything = caplog.text + repr(failed.value) + str(failed.value.__cause__) + repr(failed.value.__context__)
    assert KEY not in everything and 'SENTINEL' not in everything.replace('SENTINEL-error-text', '')


def test_a_receipt_ask_sends_the_photo_as_an_image_block_with_the_same_four_asks(lab):
    """TC-F17-32 a receipt ask sends the photo as a base64 image block plus the instruction text and no system message; the four asks are the same prompts and schemas; none carries a temperature"""
    lab.fx.script.update(answers(CLEAN))
    context = SimpleNamespace(image=f'data:image/jpeg;base64,{JPEG_B64}', model=haiku_model(lab.fx), deadline=time.monotonic() + 60)
    data, _ = receipt_tool.handle(context, None)
    assert data['reading'].total_payable == 100_000 and data['tokens'] == (800, 120) and sorted(tasks(lab.fx)) == ['lines', 'numbers', 'receipt', 'transcript']
    by_task = {TASKS[b['output_config']['format']['schema']['title']]: b for b in lab.fx.requests}
    for task, (schema, prompt, tokens) in receipt_tool.ASKS.items():
        body = by_task[task]
        image, text = body['messages'][0]['content']
        assert image == {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': JPEG_B64}} and text == {'type': 'text', 'text': prompts.load(prompt)}
        assert 'system' not in body and 'temperature' not in body and body['max_tokens'] == tokens and body['output_config']['format']['schema'] == anthropic.transform_schema(schema.model_json_schema())


# ---- the month's spend and the limit: TC-F17-33, 34, 35, 36 ----

def test_every_call_that_answered_adds_its_tokens_and_dollars_to_the_vietnam_month_by_one_atomic_upsert(lab):
    """TC-F17-33 one row {month, provider: anthropic} with inputTokens, outputTokens and usd raised by one $inc upsert, usd by the price table row by row, two calls at once make one row and lose no count, a call that fails adds nothing, 23:59 of the last day is that month and 00:00 the next"""
    clock = {'now': datetime(2026, 11, 30, 16, 59, tzinfo=timezone.utc)}  # 23:59 on 30/11 in Vietnam
    usage = Usage(lab.db, 5, lambda: clock['now'])
    model = haiku_model(lab.fx, usage)
    lab.fx.script['language'] = {'lang': 'vi'}
    lab.fx.usage = {'input_tokens': 1_000_000, 'output_tokens': 2_000_000}
    model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
    [row] = lab.db['modelUsage'].find({})
    assert (row['month'], row['provider'], row['inputTokens'], row['outputTokens']) == ('2026-11', 'anthropic', 1_000_000, 2_000_000) and row['usd'] == pytest.approx(0.10 + 2 * 0.50) == cost(HAIKU, 1_000_000, 2_000_000)
    for tokens, expected in (((200, 30), 200 * 0.10 / 1e6 + 30 * 0.50 / 1e6), ((100_000, 0), 0.01), ((0, 100_000), 0.05)):
        assert cost(HAIKU, *tokens) == pytest.approx(expected)
    lab.fx.usage = {'input_tokens': 200, 'output_tokens': 30}
    gate = threading.Barrier(2)

    def once():
        gate.wait()
        model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)

    workers = [threading.Thread(target=once) for _ in range(2)]
    [worker.start() for worker in workers]
    [worker.join() for worker in workers]
    [row] = lab.db['modelUsage'].find({})
    assert (row['inputTokens'], row['outputTokens']) == (1_000_400, 2_000_060)
    lab.fx.fail = '500'
    with pytest.raises(ModelFailed):
        model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
    assert lab.db['modelUsage'].find_one({})['inputTokens'] == 1_000_400  # a call that did not answer adds nothing
    lab.fx.fail = None
    clock['now'] = datetime(2026, 11, 30, 17, 0, tzinfo=timezone.utc)  # 00:00 on 1/12
    model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
    assert sorted((row['month'], row['inputTokens']) for row in lab.db['modelUsage'].find({})) == [('2026-11', 1_000_400), ('2026-12', 200)]


def test_a_haiku_call_that_answered_with_a_refusal_or_invalid_json_is_still_counted(lab):
    """TC-F17-33 a call that answered (HTTP 200, `usage` present) but whose reply is a refusal, not JSON, the wrong shape or cut is billed, so it is counted too; only a call that fails before any reply adds nothing"""
    model = HaikuModel(KEY, HAIKU, lab.app.state.deps.usage, http_client=lab.fx.client)
    for fail in ('not_json', 'refusal', 'wrong_shape', 'cut'):
        lab.fx.fail = fail
        with pytest.raises(ModelFailed):
            model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
    assert lab.db['modelUsage'].find_one({})['inputTokens'] == 4 * 200


def test_haiku_is_available_under_the_limit_off_at_it_and_an_unreadable_month_counts_as_reached(lab, caplog):
    """TC-F17-34 under HAIKU_MONTHLY_USD Haiku is available, at or over it not (the fake sees no request) until the Vietnam month changes; an unreadable modelUsage counts as the limit reached, is logged by class only and crashes nothing"""
    app = lab.make(settings={'anthropic_api_key': KEY, 'haiku_monthly_usd': 0.01}, anthropic_http_client=lab.fx.client, chat_model=lab.vllm.chat_model(), now=lambda: lab.clock['now'], embedder=Near(FREE, 'get_period_summary'))
    client = TestClient(app)
    deps = app.state.deps
    assert deps.haiku.available() and deps.usage.limit == 0.01
    lab.db['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 0.0099})
    assert deps.haiku.available()
    lab.db['modelUsage'].update_one({'month': '2026-11'}, {'$set': {'usd': 0.01}})
    lab.vllm.up = False
    body = ask(client, lab.auth, lab.user, text=CHOOSE, allowLlm=True, assistantModel='auto').json()
    assert not deps.haiku.available() and body['card']['kind'] == 'ask_back' and lab.fx.requests == [] and lab.vllm.language_requests == []  # at the limit: Haiku is off and so the gate is
    lab.clock['now'] = datetime(2026, 11, 30, 17, 0, tzinfo=timezone.utc)  # the next Vietnam month
    assert deps.haiku.available()
    class Broken:
        def __getitem__(self, name):
            raise RuntimeError('SENTINEL-db-error')

    broken = Usage(Broken(), 5, lambda: NOW)
    with caplog.at_level(logging.DEBUG):
        assert broken.available() is False
        broken.add(1, 1)  # a count that cannot be written crashes nothing
    assert 'SENTINEL' not in caplog.text and 'RuntimeError' in caplog.text


def test_the_settings_of_haiku_and_the_key_that_is_never_shown(monkeypatch):
    """TC-F17-35 HAIKU_MODEL defaults to claude-haiku-5-5 and HAIKU_MONTHLY_USD to 5; one that is not a number above 0 stops the start naming the variable; an unset key is fine; the key is repr=False and in no printed settings; VLLM_BASE_URL must still be on this machine"""
    base = {'AGENT_SECRET': SECRET, 'MONGODB_URI_AGENT': mongo_uri('agent', 'PASTE_pw', '127.0.0.1:1', 'finance')}
    plain = Settings.from_env(base)
    assert (plain.haiku_model, plain.haiku_monthly_usd, plain.anthropic_api_key) == ('claude-haiku-5-5', 5, None)
    set_up = Settings.from_env({**base, 'ANTHROPIC_API_KEY': f'  {KEY} ', 'HAIKU_MODEL': 'claude-haiku-5-6', 'HAIKU_MONTHLY_USD': '2.5'})
    assert (set_up.anthropic_api_key, set_up.haiku_model, set_up.haiku_monthly_usd) == (KEY, 'claude-haiku-5-6', 2.5)
    assert KEY not in repr(set_up) and KEY not in str(set_up)
    for bad in ('abc', '0', '-1', 'nan', '5 dollars'):
        with pytest.raises(ConfigError, match='HAIKU_MONTHLY_USD'):
            Settings.from_env({**base, 'HAIKU_MONTHLY_USD': bad})
    with pytest.raises(ConfigError, match='VLLM_BASE_URL'):
        Settings.from_env({**base, 'VLLM_BASE_URL': 'http://gpu.example.com:8300/v1'})


def test_health_says_haiku_in_three_words_with_five_fields_and_makes_no_call_to_anthropic(lab):
    """TC-F17-36 GET /health answers haiku: not_configured without a key, off when this month's usd has reached the limit, ok otherwise; five fields and no secret, no user data and no key; the fake Anthropic sees no request"""
    assert lab.client.get('/health').json() == {'vllm': 'down', 'embedder': 'ok', 'model': 'qwen3.5-2b', 'gpuFreeMb': None, 'haiku': 'ok'} | {'vllm': 'ok'}
    lab.db['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 5.0})
    body = lab.client.get('/health').json()
    assert body['haiku'] == 'off' and set(body) == {'vllm', 'embedder', 'model', 'gpuFreeMb', 'haiku'} and KEY not in json.dumps(body) and str(lab.user) not in json.dumps(body)
    lab.world['modelUsage'].delete_many({})
    lab.start(key=None)
    assert lab.client.get('/health').json()['haiku'] == 'not_configured' and lab.app.state.deps.haiku is None
    never(lab)


# ---- the order of the models: TC-F17-37 … 45 ----

@pytest.mark.parametrize('how', ['down', 'timeout', 'status', 'not_json', 'deadline'])
def test_a_user_on_qwen_never_reaches_anthropic_whatever_qwen_does(lab, how, monkeypatch):
    """TC-F17-37 qwen: every Qwen failure (down, timeout, status, not_json, deadline) leaves the template or help answer and makes zero requests to the fake Anthropic, key or no key"""
    if how == 'down':
        lab.vllm.up = False
    elif how == 'deadline':
        monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 1)
    else:
        lab.vllm.fail = how
    body = say(lab, CHOOSE, model='qwen')
    assert body['route'] == 'rules' and body['card']['kind'] == 'ask_back'
    assert say(lab, 'tháng này thu bao nhiêu', model='qwen', requestId='rules')['facts']
    never(lab)
    lab.start(key=None)
    assert say(lab, CHOOSE, model='auto', requestId='nokey')['card']['kind'] == 'ask_back' and lab.app.state.deps.haiku is None and lab.fx.requests == []


@pytest.mark.parametrize('how', ['timeout', 'status', 'not_json', 'down'])
def test_on_auto_a_failing_qwen_is_covered_by_haiku_with_the_same_prompt_and_schema(lab, how):
    """TC-F17-38 auto, Qwen failing with each ModelFailed word: the same prompt text and the same JSON schema go to Haiku once, its answer is used, the row has model claude-haiku-5-5 and provider anthropic and the tokens, the trace has the degraded entry ModelFailed: <reason> → haiku and the model span's prompt is what Haiku was sent"""
    if how == 'down':
        lab.vllm.up = False
    else:
        lab.vllm.fail = how
    body = say(lab, CHOOSE, requestId='cover')
    assert body['route'] == 'agent' and [f['display'] for f in body['facts']] and 'card' not in body
    assert Counter(tasks(lab.fx)) == {'language': 1, 'choose': 1}
    sent = request_of(lab.fx, 'choose')
    assert sent['system'] == prompts.load('decide') and json.loads(sent['messages'][0]['content'])['question'] == CHOOSE
    if how != 'down':  # Qwen was asked first, with the very same text and the very same enums
        asked = next(b for b in lab.vllm.requests if b['response_format']['json_schema']['name'] == 'choose')
        assert [m['content'] for m in asked['messages']] == [sent['system'], sent['messages'][0]['content']]
        theirs, ours = asked['response_format']['json_schema']['schema']['properties'], sent['output_config']['format']['schema']['properties']
        assert (theirs['skill']['enum'], theirs['period']['enum']) == (ours['skill']['enum'], ours['period']['enum'])
    row = turn_row(lab.db, lab.user, 'cover')
    assert (row['model'], row['provider'], row['promptTokens'], row['completionTokens'], row['route']) == (HAIKU, 'anthropic', 200, 30, 'agent')
    trace = lab.db['turnTraces'].find_one({'requestId': 'cover'})
    reason = {'down': 'ModelFailed: down', 'timeout': 'ModelFailed: timeout', 'status': 'ModelFailed: status', 'not_json': 'ModelFailed: not_json'}[how]
    assert {'node': 'decide', 'reason': f'{reason} → haiku'} in trace['degraded'] and (trace['provider'], trace['model'], trace['assistantModel']) == ('anthropic', HAIKU, 'auto')
    decide = next(span for span in trace['spans'] if span['node'] == 'decide')
    answered = decide['prompt'][-1]
    assert [m['content'] for m in answered['messages']] == [sent['system'], sent['messages'][0]['content']] and json.loads(answered['raw']) == PICK


def test_haiku_is_asked_only_with_three_seconds_of_the_turn_left(lab, monkeypatch):
    """TC-F17-39 under 3 s of the turn's time left after Qwen failed Haiku is not asked and the template answers; with 3 s or more it is"""
    lab.vllm.fail = 'status'
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 2.6)  # Qwen is asked (the minimum is 2 s), then less than 3 s are left
    body = say(lab, CHOOSE, requestId='short')
    assert body['route'] == 'rules' and body['card']['kind'] == 'ask_back'
    never(lab)
    monkeypatch.setitem(graph.BUDGET_SECONDS, 'web', 40)
    assert say(lab, CHOOSE, requestId='long')['route'] == 'agent' and Counter(tasks(lab.fx)) == {'language': 1, 'choose': 1}


def test_a_wording_the_guard_refuses_is_not_a_failure_and_asks_no_second_model(lab):
    """TC-F17-40 a wording the guard refuses is not a failure: on auto the template answer is sent and no request goes to Haiku"""
    lab.vllm.script['step'] = [step('get_period_summary'), DONE]
    lab.vllm.script['word'] = {'text': 'Chi là [[f1]] và 2 triệu.'}
    body = say(lab, FREE, requestId='guard')
    assert body['route'] == 'fallback' and body['facts'] and 'Mình tìm được' in body['text']
    never(lab)


def test_on_haiku_haiku_is_asked_first_and_qwen_covers_it_and_when_both_fail_the_rules_answer(lab):
    """TC-F17-41 haiku: Haiku first; Anthropic answering 500, a timeout or a refusal → Qwen answers the same prompt (degraded → qwen); both failing gives the answer the turn has with the model off; Haiku's answer is used as is when it works and Qwen is not asked"""
    lab.vllm.script['choose'] = PICK
    for fail in ('500', 'timeout', 'refusal'):
        lab.fx.fail = fail
        body = say(lab, CHOOSE, model='haiku', requestId=f'qwen-{fail}')
        row = turn_row(lab.db, lab.user, f'qwen-{fail}')
        assert body['route'] == 'agent' and (row['model'], row['provider']) == (QWEN, 'local') and body['facts'], fail
        degraded = lab.db['turnTraces'].find_one({'requestId': f'qwen-{fail}'})['degraded']
        assert {'node': 'decide', 'reason': f'ModelFailed: {"status" if fail == "500" else fail} → qwen'} in degraded, fail
    lab.fx.fail, lab.vllm.fail = '500', 'status'
    both = say(lab, CHOOSE, model='haiku', requestId='both')
    assert both['route'] == 'rules' and both['card']['kind'] == 'ask_back'
    lab.fx.fail, lab.vllm.fail = None, None
    lab.vllm.requests.clear(), lab.vllm.language_requests.clear()
    works = say(lab, CHOOSE, model='haiku', requestId='haiku-works')
    assert works['route'] == 'agent' and lab.vllm.requests == [] and lab.vllm.language_requests == [] and turn_row(lab.db, lab.user, 'haiku-works')['provider'] == 'anthropic'


def test_every_model_node_follows_the_order_and_is_asked_of_haiku_exactly_once_with_its_own_enums(lab):
    """TC-F17-42 detect_language, rewrite_question, decide (choose), agent mode's step, the wording: on auto with Qwen failing, each is asked of Haiku exactly once, with its own schema"""
    lab.vllm.fail = 'status'
    lab.fx.script['step'] = [step('get_period_summary'), DONE]
    lab.fx.script['word'] = {'text': 'Đây là số liệu: [[f1]]'}
    lab.fx.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    say(lab, CHOOSE, requestId='choose')
    assert Counter(tasks(lab.fx)) == {'language': 1, 'choose': 1}
    lab.fx.requests.clear()
    say(lab, FREE, requestId='free')
    assert tasks(lab.fx) == ['language', 'choose', 'step', 'step', 'word']  # T90: a `none` with both agent skills on asks the model once which of the two answers (the `choose` schema over hoi_tu_do and tro_chuyen)
    schemas = {TASKS[b['output_config']['format']['schema']['title']]: b['output_config']['format']['schema'] for b in lab.fx.requests}
    assert schemas['language']['properties']['lang']['enum'] == ['vi', 'en'] and 'tool' in schemas['step']['properties'] and 'text' in schemas['word']['properties']
    lab.fx.requests.clear()
    say(lab, 'tháng này ăn uống hết bao nhiêu?', requestId='first')
    lab.clock['now'] = lab.clock['now'].replace(minute=NOW.minute + 1)
    say(lab, 'còn tuần trước?', requestId='follow')
    assert Counter(tasks(lab.fx)) == {'language': 2, 'rewrite': 1}


def test_haiku_is_held_to_the_same_schema_and_the_same_guard_as_qwen(lab):
    """TC-F17-43 a Haiku reply that names an id outside the enum fails validation (not_json) and goes on as a failure; a Haiku text with a digit, a number word, a link or a change claim is refused like Qwen's and the template answers"""
    lab.fx.script['choose'] = {**PICK, 'categoryIds': ['f' * 24]}  # not one of this user's ids
    lab.vllm.up = False  # Qwen is out, so the failure of Haiku is the end of the order
    body = say(lab, CHOOSE, model='haiku', requestId='enum')
    assert body['route'] == 'rules' and body['card']['kind'] == 'ask_back' and request_of(lab.fx, 'choose')
    assert any(one['reason'].startswith('ModelFailed: not_json') for one in lab.db['turnTraces'].find_one({'requestId': 'enum'})['degraded'])
    lab.vllm.up = True
    for number, text in enumerate(('Chi là [[f1]] và 2 triệu', 'Chi là [[f1]], xem https://x.example', 'Mình đã lưu [[f1]]', 'Chi là [[f1]] và ba mươi')):
        lab.fx.script['step'] = [step('get_period_summary'), DONE]
        lab.fx.script['word'] = {'text': text}
        refused = say(lab, FREE, model='haiku', requestId=f'refused-{number}')
        assert refused['route'] == 'fallback' and 'Mình tìm được' in refused['text'], text


def test_when_haiku_is_not_available_auto_and_haiku_behave_as_qwen(lab):
    """TC-F17-44 no key; Express sent qwen; the limit reached: auto and haiku behave as qwen with no request to the fake; with vLLM down and Haiku unavailable the model gate is closed and the rules answer"""
    lab.start(key=None)
    assert say(lab, CHOOSE, model='auto', requestId='a')['route'] == 'agent' and say(lab, CHOOSE, model='haiku', requestId='b')['route'] == 'agent' and lab.fx.requests == []  # Qwen answers both
    lab.vllm.up = False
    closed = say(lab, CHOOSE, model='auto', requestId='c')
    assert closed['route'] == 'rules' and lab.fx.requests == [] and len(lab.vllm.language_requests) == 2  # no third call: the gate was closed
    lab.start(key=KEY)
    assert say(lab, CHOOSE, model='qwen', requestId='d')['route'] == 'rules'  # Express sends qwen while the admin switch is off: Haiku is not asked although vLLM is down
    lab.db['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 5.0})
    assert say(lab, CHOOSE, model='auto', requestId='e')['route'] == 'rules' and say(lab, CHOOSE, model='haiku', requestId='f')['route'] == 'rules'
    never(lab)


def test_allow_llm_false_closes_both_models(lab):
    """TC-F17-45 allowLlm false closes both models: with haiku and a key set there is no request to vLLM and none to Anthropic, and every pipeline skill still answers by its template"""
    body = say(lab, 'tháng này thu bao nhiêu', model='haiku', allowLlm=False, requestId='rules')
    assert body['route'] == 'rules' and body['facts'] and say(lab, CHOOSE, model='haiku', allowLlm=False, requestId='ask')['card']['kind'] == 'ask_back'
    assert lab.vllm.requests == [] and lab.vllm.language_requests == [] and lab.vllm.checks == 0
    never(lab)


def test_what_haiku_is_shown_is_what_qwen_is_shown_no_identity_masked_numbers_and_cut_notes(lab):
    """TC-F17-46 the request body holds no user id, name, email, phone, chat name, chat id or token; long digit runs and emails are •••; notes are cut to 60 characters; the system text is the node's English prompt"""
    long_name = 'Quà cho đồng nghiệp gọi 0987654321 nhân dịp cuối năm ở văn phòng nè'
    lab.world['categories'].insert_one({'userId': lab.user, 'type': 'expense', 'names': {'vi': long_name, 'en': long_name}, 'keywords': [], 'deletedAt': None})
    lab.world['users'].update_one({'_id': lab.user}, {'$set': {'phone': '0912345678', 'name': 'Nguyễn Văn Riêng Tư'}})
    ids = {row['names']['vi']: str(row['_id']) for row in lab.world['categories'].find({'userId': lab.user})}
    lab.fx.script['step'] = [step('get_category_totals', categoryIds=[ids[long_name]]), DONE]
    lab.fx.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
    question = f'{FREE} 0987654321 an.private@example.com'
    lab.start(embedder=Near(question, 'get_category_totals'))
    body = say(lab, question, model='haiku', requestId='req-secret-1', threadKey='thread-secret-9')
    assert body['route'] == 'agent'
    seen = lab.fx.prompts + json.dumps(lab.fx.requests, ensure_ascii=False)
    for secret in (str(lab.user), 'An Private', 'Nguyễn Văn Riêng Tư', 'an.private', 'example.com', '0912345678', '0987654321', 'thread-secret-9', 'req-secret', 'finance_agent_test', 'passwordHash', 'privatehash', KEY):
        assert secret not in seen, secret
    assert '•••' in seen and long_name not in seen and note(long_name) in seen and len(note(long_name)) <= 60  # masked, then cut: the serializer's own order
    assert request_of(lab.fx, 'step')['system'] == prompts.load('decide_agent') and request_of(lab.fx, 'word')['system'] == prompts.load('generate_answer')
    assert all(set(json.loads(b['messages'][0]['content'])) <= {'question', 'replyLanguage', 'message', 'fallbackLanguage', 'tools', 'categories', 'wallets', 'facts', 'skills'} for b in lab.fx.requests)


def test_two_users_with_the_same_category_names_never_see_each_others_ids_in_haiku_requests(lab):
    """TC-F17-47 two users with the same category names: neither's ids, names or figures are in the other's Haiku request, and each enum holds only that user's ids"""
    other = make_user(lab.world, email='second@example.com')
    seed_stats(lab.world, other, scale=3)
    mine = {str(row['_id']) for row in lab.world['categories'].find({'userId': lab.user})} | {str(row['_id']) for row in lab.world['wallets'].find({'userId': lab.user})}
    theirs = {str(row['_id']) for row in lab.world['categories'].find({'userId': other})} | {str(row['_id']) for row in lab.world['wallets'].find({'userId': other})}
    say(lab, CHOOSE, model='haiku', requestId='mine')
    mine_sent, _ = list(lab.fx.requests), lab.fx.requests.clear()
    say(lab, CHOOSE, model='haiku', requestId='theirs', user=other)
    theirs_sent = list(lab.fx.requests)
    for sent, own, foreign in ((mine_sent, mine, theirs), (theirs_sent, theirs, mine)):
        text = json.dumps(sent, ensure_ascii=False)
        assert [one for one in foreign if one in text] == [] and [one for one in own if one in text], 'each request holds its own user\'s ids and nobody else\'s'
        schema = json.dumps(next(b for b in sent if 'categoryIds' in b['output_config']['format']['schema']['properties'])['output_config']['format']['schema'])
        assert all(one in schema for one in own if one in text and one in {str(c['_id']) for c in lab.world['categories'].find({'userId': lab.user if own is mine else other})})  # the enum of ids is the user's own


# ---- receipts: TC-F17-48, 49 ----

def read(lab, model='auto', user=None, **fields):
    return lab.client.post('/v1/receipt', json=body_of(user or lab.user, assistantModel=model, **fields), headers=lab.auth)


def test_a_receipt_on_auto_with_qwen_down_is_read_by_haiku_with_the_same_four_asks_and_the_same_rules(lab, caplog):
    """TC-F17-48 a receipt on auto with Qwen failing: Haiku reads with the same four asks, check_total and reconcile judge it by the rules of §2.6, the reply has model claude-haiku-5-5, the receiptReads row has reader haiku, the trace shows [image, … KB] and the photo is in no row, no log and no request body but the image block"""
    lab.vllm.fail = 'status'
    lab.fx.script.update(answers(CLEAN))
    with caplog.at_level(logging.DEBUG):
        response = read(lab, requestId='photo-1')
    body = response.json()
    assert response.status_code == 200 and (body['total'], body['model'], body['reconciliation']) == (100_000, HAIKU, {'isConsistent': True})
    [row] = list(lab.db['receiptReads'].find({}))
    assert row['reader'] == 'haiku' and row['total'] == 100_000 and sorted(tasks(lab.fx)) == ['lines', 'numbers', 'receipt', 'transcript']
    assert JPEG_B64 not in json.dumps(row, default=str) and JPEG_B64 not in caplog.text
    assert all(JPEG_B64 not in json.dumps({**b, 'messages': [{**m, 'content': [c for c in m['content'] if c['type'] != 'image']} for m in b['messages']]}) for b in lab.fx.requests)
    trace = lab.db['turnTraces'].find_one({'requestId': 'photo-1'})
    assert JPEG_B64 not in json.dumps(trace, default=str) and '[image,' in json.dumps(trace, default=str) and (trace['provider'], trace['assistantModel']) == ('anthropic', 'auto')


def test_a_read_with_no_total_is_read_again_by_the_second_model_and_each_choice_has_its_order(lab):
    """TC-F17-49 NO_TOTAL on auto is read once more by Haiku, both NO_TOTAL is NO_TOTAL with one row; haiku asks Haiku first and Qwen second; qwen makes no second read and no request to Anthropic; a read none of the order can give is 503 AGENT_UNAVAILABLE and no row"""
    lab.vllm.script.update(answers(NO_TOTAL))
    lab.fx.script.update(answers(CLEAN))
    first = read(lab, requestId='r1').json()
    row = lab.db['receiptReads'].find_one({})
    assert (first['total'], first['model'], row['reader']) == (100_000, HAIKU, 'haiku') and len(lab.vllm.requests) == 4 and len(lab.fx.requests) == 4
    lab.db['receiptReads'].delete_many({})
    lab.fx.script.update(answers(NO_TOTAL))
    both = read(lab, requestId='r2')
    assert both.json() == {'error': 'NO_TOTAL'} and lab.db['receiptReads'].count_documents({}) == 1
    lab.db['receiptReads'].delete_many({})
    lab.vllm.requests.clear(), lab.fx.requests.clear()
    lab.fx.script.update(answers(NO_TOTAL))
    lab.vllm.script.update(answers(CLEAN))
    second = read(lab, model='haiku', requestId='r3').json()
    assert second['total'] == 100_000 and second['model'] == QWEN and len(lab.fx.requests) == 4 and len(lab.vllm.requests) == 4 and lab.db['receiptReads'].find_one({})['reader'] == 'qwen'
    lab.db['receiptReads'].delete_many({})
    lab.vllm.script.update(answers(NO_TOTAL))
    lab.fx.requests.clear()
    assert read(lab, model='qwen', requestId='r4').json() == {'error': 'NO_TOTAL'} and lab.fx.requests == []
    lab.db['receiptReads'].delete_many({})
    lab.vllm.up, lab.fx.fail = False, '500'
    refused = read(lab, requestId='r5')
    assert refused.status_code == 503 and refused.json()['error']['code'] == 'AGENT_UNAVAILABLE' and lab.db['receiptReads'].count_documents({}) == 0


def test_a_user_on_qwen_has_no_receipt_read_by_haiku_and_no_model_at_all_is_a_503(lab):
    """TC-F17-49 a user on qwen with Qwen down gets AGENT_UNAVAILABLE and nothing goes to Anthropic; with no vLLM configured and no key every choice is a 503"""
    lab.vllm.up = False
    assert read(lab, model='qwen').status_code == 503 and lab.fx.requests == []
    app = lab.make(chat_model=None, now=lambda: NOW)
    assert TestClient(app).post('/v1/receipt', json=body_of(lab.user, assistantModel='auto'), headers=lab.auth).status_code == 503


# ---- the category tie: TC-F17-50 ----

@pytest.fixture
def cat(turn_app, world, auth):
    user = make_user(world)
    ids = make_categories(world, user, **{'Khác': category(world, user, 'Khác', isFallback=True)})
    return SimpleNamespace(user=user, ids=ids, vllm=FakeVllm(), auth=auth, world=world, make=turn_app, clock={'now': NOW}, texts={name: text_of(name, words) for name, words in __import__('test_categorizer').KEYWORDS.items()}, fx=FakeAnthropic())


def test_the_category_tie_follows_the_order_with_only_this_users_ids_and_never_tries_a_second_model_inside_three_seconds(cat, agent_db):
    """TC-F17-50 the category tie (llm_choose) follows the order with only this user's category ids as the enum; inside the categorizer's 3 s the second model is never tried and the embedding's answer stands"""
    tie = {'Ăn uống': 0.80, 'Đi lại': 0.77, 'Mua sắm': 0.30, 'Giải trí': 0.10}
    cat.fx.script['category'] = {'categoryId': id_of(cat, 'Đi lại')}
    start_categorizer(cat, tie, settings={'anthropic_api_key': KEY}, anthropic_http_client=cat.fx.client)
    body = said(categorize(cat, assistantModel='haiku'))
    assert (body['categoryId'], body['method']) == (id_of(cat, 'Đi lại'), 'llm')
    [sent] = cat.fx.requests
    enum = sent['output_config']['format']['schema']['properties']['categoryId']
    assert set(enum['enum']) == {id_of(cat, name) for name in ('Ăn uống', 'Đi lại', 'Mua sắm', 'Giải trí')} | {'none'}
    row = agent_db['agentTurns'].find_one({'userId': cat.user})
    assert (row['model'], row['provider']) == (HAIKU, 'anthropic') and agent_db['turnTraces'].find_one({'kind': 'categorize'})['assistantModel'] == 'haiku'
    cat.vllm.fail = 'status'
    cat.fx.requests.clear()
    stands = said(categorize(cat, assistantModel='auto', requestId='again'))
    assert (stands['categoryId'], stands['method']) == (id_of(cat, 'Ăn uống'), 'embedding') and cat.fx.requests == []  # Qwen failed, 3 s are not left for another model


# ---- the contract and the data: TC-F17-51, 52, 53 ----

def test_assistant_model_is_optional_and_defaults_to_qwen_and_nothing_else_is_accepted(lab):
    """TC-F17-51 assistantModel is optional on /v1/turn, /v1/receipt and /v1/categorize and defaults to qwen (an older Express still works); another value is 422 VALIDATION_ERROR; a field the schema does not know is still refused"""
    from agent.schemas import CategorizeRequest, TurnRequest
    assert ask(lab.client, lab.auth, lab.user, text='tháng này thu bao nhiêu').status_code == 200
    assert TurnRequest(**{'trigger': 'chat', 'userId': str(lab.user), 'channel': 'web', 'threadKey': 'w', 'requestId': 'a', 'language': 'vi', 'today': '2026-11-25'}).assistantModel == 'qwen'
    assert ReceiptRequest(**body_of(lab.user)).assistantModel == 'qwen' and CategorizeRequest(userId=str(lab.user), note='x', allowLlm=False).assistantModel == 'qwen'
    for value in ('gpt', 'Auto', '', None, 1):
        refused = ask(lab.client, lab.auth, lab.user, text='x', assistantModel=value)
        assert refused.status_code == 422 and refused.json()['error']['code'] == 'VALIDATION_ERROR', value
        assert read(lab, model=value).status_code == 422
        assert lab.client.post('/v1/categorize', json={'userId': str(lab.user), 'note': 'x', 'allowLlm': False, 'assistantModel': value}, headers=lab.auth).status_code == 422
    assert ask(lab.client, lab.auth, lab.user, text='x', extra=1).status_code == 422
    never(lab)


def test_setup_makes_model_usage_with_its_unique_index_and_the_agent_role_gets_exactly_find_insert_update_on_it(mongo, world, capsys):
    """TC-F17-52 agent.setup creates modelUsage with the unique (month, provider) index and reports 11 agent collections, and a second run is safe; the role built from role.json can find, insert and update modelUsage and still cannot read users, sessions, appSettings or change transactions, budgets or categories"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0 and setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    assert '11 agent collections' in capsys.readouterr().out
    indexes = world['modelUsage'].index_information()
    assert any(info.get('unique') and info['key'] == [('month', 1), ('provider', 1)] for info in indexes.values())
    agent = MongoClient(mongo.agent_uri, tz_aware=True)[DB]
    agent['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'usd': 0})
    assert agent['modelUsage'].find_one({'month': '2026-11'}) and agent['modelUsage'].update_one({'month': '2026-11'}, {'$inc': {'usd': 1}}).modified_count == 1
    with pytest.raises(Exception):
        agent['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'usd': 0})  # unique
    for denied in (lambda: agent['modelUsage'].delete_many({}), lambda: agent['users'].find_one({}), lambda: agent['sessions'].find_one({}), lambda: agent['appSettings'].find_one({}),
                   lambda: agent['transactions'].insert_one({'x': 1}), lambda: agent['budgets'].update_many({}, {'$set': {'x': 1}}), lambda: agent['categories'].delete_many({})):
        with pytest.raises(OperationFailure):
            denied()


def test_the_turn_row_and_the_trace_name_the_model_that_answered_the_provider_and_the_choice(lab):
    """TC-F17-53 the agentTurns row has model, provider (local, anthropic or null) and lang; the trace header has provider, assistantModel, lang and the model of the one that answered; a rules turn has them null"""
    say(lab, CHOOSE, model='haiku', requestId='h')
    lab.vllm.script['choose'] = PICK
    say(lab, CHOOSE, model='qwen', requestId='q')
    say(lab, 'tháng này thu bao nhiêu', model='auto', allowLlm=False, requestId='r')
    expected = {'h': (HAIKU, 'anthropic', 'haiku', 'vi'), 'q': (QWEN, 'local', 'qwen', 'vi'), 'r': (None, None, 'auto', 'vi')}
    for request_id, (model, provider, choice, lang) in expected.items():
        row, trace = turn_row(lab.db, lab.user, request_id), lab.db['turnTraces'].find_one({'requestId': request_id})
        assert (row['model'], row['provider'], row['lang']) == (model, provider, lang), request_id
        assert (trace['model'], trace['provider'], trace['assistantModel'], trace['lang']) == (model, provider, choice, lang), request_id
