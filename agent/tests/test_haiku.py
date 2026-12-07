# T89 and T91: Claude Haiku 5.5, the only model of the agent (docs/02 §2.14.2, §2.15; docs/07 §7.12 TC-F17-30…53, §7.13 TC-F18-01…60). The REAL agent.llm.HaikuModel runs against
# fake_anthropic.FakeAnthropic (the `anthropic` SDK over an httpx2 MockTransport, recording every request): nothing here has a real key or a socket, and a test that must never reach Anthropic
# asserts ZERO recorded requests.
import base64
import json
import logging
import subprocess
import threading
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import anthropic
import pytest
import yaml
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo import MongoClient
from pymongo.errors import OperationFailure

from agent import graph, llm, prompts
from agent.config import Settings
from agent.llm import DOWN_SECONDS, HaikuModel, HaikuTurn, ModelFailed
from agent.model_input import note
from agent.model_nodes import Language, Wording, choice_model
from agent.schemas import CategorizeRequest, ReceiptRequest, TurnRequest
from agent.setup import main as setup_main
from agent.tools import read_receipt as receipt_tool
from agent.usage import Usage, cost
from conftest import DB, SECRET, mongo_uri
from fake_anthropic import ERROR_TYPES, KEY, MODEL as HAIKU, TASKS, FakeAnthropic, task_of, window_over
from test_agent_mode import DONE, FREE, Near, step
from test_categorizer import NOTE, categorize, category, id_of, make_categories, said, start as start_categorizer, text_of
from test_receipt import CLEAN, JPEG_B64, answers, body_of, reading
from turn_helpers import NOW, ask, make_user, seed_stats, seed_wallets, turn_row

ROOT = Path(__file__).resolve().parents[2]
CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # two skills fit: with the gate open the model picks
PICK = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
NO_TOTAL = reading(None, ('Tiền khách đưa', 200_000), ('Tiền thừa', 100_000))  # no payable total on the paper: check_total says NO_TOTAL
OLD_NAME = 'vl' + 'lm'  # spelled in two pieces so that this file is not a hit of its own search


def tracked(*paths):
    """What git tracks under these paths: a worktree can still hold ignored leftovers (a __pycache__ or .pytest_cache from an old run), which are not part of the code"""
    return subprocess.run(['git', 'ls-files', '--', *paths], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()


def tasks(fx):
    return [task_of(body) for body in fx.raw]


def request_of(fx, task):
    return next(body for body in fx.raw if task_of(body) == task)


@pytest.fixture
def lab(turn_app, world, auth, agent_db):
    """A user whose app is in Vietnamese with the fixture's November and two wallets, a fake Anthropic and `start(key=…)`: the app with (or without) a key on a clock a test can move."""
    user = make_user(world)
    seed_stats(world, user)
    seed_wallets(world, user)
    lab = SimpleNamespace(user=user, fx=FakeAnthropic(), auth=auth, world=world, db=agent_db, clock={'now': NOW}, make=turn_app)
    lab.fx.script['choose'] = PICK

    def start(key=KEY, **overrides):
        lab.app = turn_app(settings={'anthropic_api_key': key} if key else {}, anthropic_http_client=lab.fx.client, now=lambda: lab.clock['now'],
                           **({'embedder': Near(FREE, 'get_period_summary')} | overrides))
        lab.client = TestClient(lab.app)
        return lab

    lab.start = start
    return start()


def say(lab, text=CHOOSE, user=None, **fields):
    return ask(lab.client, lab.auth, user or lab.user, text=text, **({'allowLlm': True} | fields)).json()


def never(lab):
    """Anthropic is never reached: no request, to any host."""
    assert lab.fx.raw == [] and lab.fx.strangers == []


# ---- the client: TC-F17-30, 31, 32 ----

def haiku_model(fx, usage=None):
    return HaikuModel(KEY, HAIKU, usage, http_client=fx.client)


def test_the_request_is_the_nodes_prompt_and_schema_with_low_effort_and_no_sampling_options(monkeypatch):
    """TC-F17-30 model claude-haiku-5-5, the node's system and user text, output_config.format from the node's schema, its max_tokens, effort low, no temperature and no top_p (ask() takes none), max_retries 0, a timeout of the time left capped at the call's limit, the address of Anthropic whatever ANTHROPIC_BASE_URL says"""
    monkeypatch.setenv('ANTHROPIC_BASE_URL', 'https://elsewhere.example')
    fx = FakeAnthropic()
    fx.script['word'] = {'text': 'Chi: [[f1]]'}
    model = haiku_model(fx)
    answer = model.ask('word', Wording, 'the system prompt', '{"question": "q"}', time.monotonic() + 4, max_tokens=512, call_seconds=10)
    [body] = fx.raw
    assert (body['model'], body['system'], body['max_tokens'], body['output_config']['effort']) == (HAIKU, 'the system prompt', 512, 'low')
    assert body['messages'] == [{'role': 'user', 'content': '{"question": "q"}'}] and not {'temperature', 'top_p', 'thinking'} & set(body)
    assert body['output_config']['format']['type'] == 'json_schema' and body['output_config']['format']['schema'] == anthropic.transform_schema(Wording.model_json_schema())
    assert model.client.max_retries == 0 and 0 < fx.timeouts[0]['read'] <= 4 and fx.strangers == [] and fx.headers[0]['host'] == 'api.anthropic.com'  # a stray ANTHROPIC_BASE_URL changes nothing
    assert (answer.value.text, answer.prompt_tokens, answer.completion_tokens, answer.model, answer.provider, answer.raw) == ('Chi: [[f1]]', 120, 18, HAIKU, 'anthropic', '{"text": "Chi: [[f1]]"}')
    with pytest.raises(TypeError):
        model.ask('word', Wording, '', 'u', time.monotonic() + 60, temperature=0.7)  # Haiku 5.5 refuses a sampling option, so the client does not even accept one
    model.ask('word', Wording, '', 'u', time.monotonic() + 60, call_seconds=3)
    assert 'system' not in fx.raw[1] and fx.timeouts[1]['read'] <= 3  # an empty system text leaves the system message out; the call's own limit caps the time left


def test_an_openrouter_key_sends_the_same_request_to_openrouter_and_wins_over_an_anthropic_key(turn_app):
    """TC-F17-30 OPENROUTER_API_KEY (2026-12-07, the Anthropic key died): with both keys set the one Haiku client sends the same request to openrouter.ai/api/v1/messages (a fixed address, like Anthropic's),
    the model as anthropic/claude-haiku-5.5 and the OpenRouter key as the only credential; the answer still names claude-haiku-5-5 and provider anthropic, so the rows, the web's badge and the spend row are unchanged"""
    fx = FakeAnthropic()
    fx.script['word'] = {'text': 'Chi'}
    app = turn_app(model=None, anthropic_http_client=fx.client, settings={'openrouter_api_key': 'dummy-openrouter-key-for-tests', 'anthropic_api_key': KEY})
    answer = app.state.deps.haiku.ask('word', Wording, 'sys', 'u', time.monotonic() + 4)
    [body], [headers] = fx.raw, fx.headers
    assert (headers['host'], headers['authorization']) == ('openrouter.ai', 'Bearer dummy-openrouter-key-for-tests') and KEY not in json.dumps(headers) and fx.strangers == []
    assert (body['model'], body['output_config']['effort'], answer.value.text, answer.model, answer.provider) == ('anthropic/claude-haiku-5.5', 'low', 'Chi', HAIKU, 'anthropic')


def test_no_proxy_setting_of_the_environment_is_read_for_the_anthropic_call(monkeypatch):
    """TC-F17-30 with HTTPS_PROXY, HTTP_PROXY and ALL_PROXY set the client mounts no proxy (no setting sends the key and the prompts through another host), while the SDK's own default client would"""
    for name in ('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'ALL_PROXY'):
        monkeypatch.setenv(name, 'http://proxy.example:3128')
    assert anthropic.Anthropic(api_key=KEY)._client._mounts  # the control: the SDK's default client reads the proxy
    assert HaikuModel(KEY, HAIKU).client._client._mounts == {}


@pytest.mark.parametrize('fail,reason', [('down', 'down'), ('timeout', 'timeout'), ('400', 'status'), ('401', 'status'), ('429', 'status'), ('500', 'status'), ('refusal', 'refusal'),
                                         ('not_json', 'not_json'), ('wrong_shape', 'not_json'), ('cut', 'not_json'), ('enum', 'not_json'), ('deadline', 'deadline')])
def test_every_way_a_call_fails_is_one_model_failed_with_a_short_word(fail, reason, caplog):
    """TC-F17-31 a refused connection is down, a timeout timeout, 400, 401, 429 and 500 status, a refusal refusal, a text that is not the schema or names a value outside an enum not_json (the raw text kept), under the minimum time deadline with no request; nothing of the prompt, the answer or the key is in the exception or the log"""
    fx = FakeAnthropic()
    schema = choice_model(['so_du_vi'], ['a' * 24], [])
    fx.script['choose'] = {**PICK, 'skill': 'thu_chi_ky'}
    fx.up, fx.fail = fail != 'down', None if fail in ('down', 'enum', 'deadline') else fail
    deadline = time.monotonic() + (1 if fail == 'deadline' else 30)
    with caplog.at_level(logging.DEBUG), pytest.raises(ModelFailed) as failed:
        haiku_model(fx).ask('choose', schema, 'SENTINEL-system', 'SENTINEL-user', deadline)
    assert failed.value.reason == reason and str(failed.value) == reason
    assert (failed.value.raw is not None) == (reason == 'not_json') and (fx.raw == []) == (fail in ('down', 'deadline'))
    everything = caplog.text + repr(failed.value) + str(failed.value.__cause__) + repr(failed.value.__context__)
    assert KEY not in everything and 'SENTINEL' not in everything.replace('SENTINEL-error-text', '')


def test_a_receipt_ask_sends_the_photo_as_an_image_block_with_the_same_four_asks(lab):
    """TC-F17-32 a receipt ask sends the photo as a base64 image block plus the instruction text and no system message; the four asks are the same prompts and schemas; none carries a temperature"""
    lab.fx.script.update(answers(CLEAN))
    context = SimpleNamespace(image=f'data:image/jpeg;base64,{JPEG_B64}', model=haiku_model(lab.fx), deadline=time.monotonic() + 60)
    data, _ = receipt_tool.handle(context, None)
    assert data['reading'].total_payable == 100_000 and data['tokens'] == (480, 72) and sorted(tasks(lab.fx)) == ['lines', 'numbers', 'receipt', 'transcript']
    by_task = {task_of(b): b for b in lab.fx.raw}
    for task, (schema, prompt, tokens) in receipt_tool.ASKS.items():
        body = by_task[task]
        image, text = body['messages'][0]['content']
        assert image == {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': JPEG_B64}} and text == {'type': 'text', 'text': prompts.load(prompt)}
        assert 'system' not in body and 'temperature' not in body and body['max_tokens'] == tokens and body['output_config']['format']['schema'] == anthropic.transform_schema(schema.model_json_schema())


# ---- the month's spend: TC-F17-33 (no limit: TC-F18-09, 10) ----

def test_every_call_that_answered_adds_its_tokens_dollars_and_count_to_the_vietnam_month_by_one_atomic_upsert(lab):
    """TC-F17-33 one row {month, provider: anthropic} with inputTokens, outputTokens, usd and calls raised by one $inc upsert, usd by the price table row by row, two calls at once make one row and lose no count, a call that fails adds nothing, 23:59 of the last day is that month and 00:00 the next"""
    clock = {'now': datetime(2026, 11, 30, 16, 59, tzinfo=timezone.utc)}  # 23:59 on 30/11 in Vietnam
    usage = Usage(lab.db, lambda: clock['now'])
    model = haiku_model(lab.fx, usage)
    lab.fx.script['language'] = {'lang': 'vi'}
    lab.fx.usage = {'input_tokens': 1_000_000, 'output_tokens': 2_000_000}
    model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
    [row] = lab.db['modelUsage'].find({})
    assert (row['month'], row['provider'], row['inputTokens'], row['outputTokens'], row['calls']) == ('2026-11', 'anthropic', 1_000_000, 2_000_000, 1) and row['usd'] == pytest.approx(0.10 + 2 * 0.50) == cost(HAIKU, 1_000_000, 2_000_000)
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
    assert (row['inputTokens'], row['outputTokens'], row['calls']) == (1_000_400, 2_000_060, 3)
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
    row = lab.db['modelUsage'].find_one({})
    assert (row['inputTokens'], row['calls']) == (4 * 120, 4)


# ---- one model, no limit: TC-F18-01 … 10 ----

def test_the_only_model_client_is_haiku_and_nothing_of_the_old_ones_is_left_in_the_code():
    """TC-F18-01 agent.llm has HaikuModel, HaikuTurn, Answer and ModelFailed and no ChatModel, Models or Ordered; the openai SDK is neither imported nor pinned; the agent's source holds no trace of the local server, its settings or the fake of it"""
    names = {name for name in dir(llm) if not name.startswith('_')}
    assert {'HaikuModel', 'HaikuTurn', 'Answer', 'ModelFailed'} <= names and not {'ChatModel', 'Models', 'Ordered', 'CHOICES', 'TEMPERATURE'} & names
    assert 'openai' not in (ROOT / 'agent' / 'requirements.txt').read_text().lower() and 'openai' not in (ROOT / 'agent' / 'requirements-dev.txt').read_text().lower()
    code = ['agent', 'server/src', 'client/src', 'tools', '.github', '.env.example', 'package.json', 'playwright.config.ts', ':!agent/tests', ':!client/src/**/*.test.*']  # the tests that assert the absence name it
    hits = subprocess.run(['git', 'grep', '-il', OLD_NAME, '--', *code], cwd=ROOT, capture_output=True, text=True)
    assert hits.stdout.split() == [], 'the local model server is gone from the code'
    assert tracked(f'agent/tests/fake_{OLD_NAME}.py', 'agent/receipts') == []


def test_the_compose_project_has_no_model_server_and_only_the_agent_keeps_the_gpu_for_bge_m3():
    """TC-F18-02 agent/docker-compose.yml has the services agent, tunnel and monitor and no other (no vLLM); only the agent reserves the nvidia GPU (bge-m3 runs on it) and the tunnel and the monitor reserve none; the agent keeps its read-only root and dropped capabilities; the image installs torch the normal way, with no PyTorch CPU index"""
    compose = yaml.safe_load((ROOT / 'agent' / 'docker-compose.yml').read_text(encoding='utf-8'))
    assert set(compose['services']) == {'agent', 'tunnel', 'monitor'}
    for name, service in compose['services'].items():
        assert ('nvidia' in json.dumps(service)) == (name == 'agent'), name
    agent = compose['services']['agent']
    assert agent['deploy']['resources']['reservations']['devices'] == [{'driver': 'nvidia', 'count': 'all', 'capabilities': ['gpu']}]
    assert agent['read_only'] is True and agent['cap_drop'] == ['ALL'] and 'depends_on' not in agent
    dockerfile = (ROOT / 'agent' / 'Dockerfile').read_text(encoding='utf-8')
    assert 'pytorch.org' not in dockerfile and 'whl/cpu' not in dockerfile and 'pip install -r agent/requirements.txt -r agent/requirements-model.txt' in dockerfile
    assert 'nvidia' not in (ROOT / 'agent' / 'requirements-model.txt').read_text().lower()


def test_ci_has_no_receipt_service_step_and_the_picker_lives_in_the_agent():
    """TC-F18-03 .github/workflows/ci.yml has no step for agent/receipts, no receipts-pytest result and no requirements-ci.txt; nothing of agent/receipts is tracked by git; the picker is agent.receipt_picker (its tests run in the agent suite); the image ignores only secrets, caches and tests"""
    ci = (ROOT / '.github' / 'workflows' / 'ci.yml').read_text(encoding='utf-8')
    assert 'agent/receipts' not in ci and 'receipts-pytest' not in ci and 'requirements-ci' not in ci and 'npm run test:agent' in ci
    assert tracked('agent/receipts') == [] and (ROOT / 'agent' / 'receipt_picker.py').is_file() and (ROOT / 'agent' / 'tests' / 'test_picker.py').is_file()
    from agent.receipt_picker import choose_total  # noqa: F401  (the receipt graph's check_total reads it from here)
    ignored = (ROOT / 'agent' / '.dockerignore').read_text(encoding='utf-8').split()
    assert 'receipts' not in ignored and not any(line.startswith('!') for line in ignored)


def test_the_embedder_is_loaded_with_no_device_so_it_uses_cuda_when_there_is_one_and_the_cpu_otherwise(monkeypatch):
    """TC-F18-04 BgeM3Embedder asks sentence-transformers for the pinned revision and gives no device, so bge-m3 runs on the GPU when CUDA is there and falls back to the CPU by itself"""
    import sys
    import types

    loaded = []
    monkeypatch.setitem(sys.modules, 'sentence_transformers', types.SimpleNamespace(SentenceTransformer=lambda *args, **kwargs: loaded.append((args, kwargs))))
    from agent.embedder import BgeM3Embedder

    BgeM3Embedder('BAAI/bge-m3', 'a' * 40)
    assert loaded == [(('BAAI/bge-m3',), {'revision': 'a' * 40})]


def test_the_settings_are_a_key_a_model_name_and_nothing_of_the_old_design(monkeypatch):
    """TC-F18-05 HAIKU_MODEL defaults to claude-haiku-5-5; an unset key is fine; the key is repr=False and in no printed settings; Settings has no field for the local model's address or name or for a monthly limit, and a leftover value of those variables (even a bad one) changes nothing and does not stop the start"""
    base = {'AGENT_SECRET': SECRET, 'MONGODB_URI_AGENT': mongo_uri('agent', 'PASTE_pw', '127.0.0.1:1', 'finance')}
    plain = Settings.from_env(base)
    assert (plain.haiku_model, plain.anthropic_api_key) == ('claude-haiku-5-5', None)
    set_up = Settings.from_env({**base, 'ANTHROPIC_API_KEY': f'  {KEY} ', 'HAIKU_MODEL': 'claude-haiku-5-6'})
    assert (set_up.anthropic_api_key, set_up.haiku_model) == (KEY, 'claude-haiku-5-6') and KEY not in repr(set_up) and KEY not in str(set_up)
    assert not {name for name in Settings.__dataclass_fields__ if 'vllm' in name or 'llm_model' in name or 'monthly' in name}
    leftovers = {**base, f'{OLD_NAME.upper()}_BASE_URL': 'http://gpu.example.com:8300/v1', 'LLM_MODEL': 'qwen3.5-2b', 'HAIKU_MONTHLY_USD': 'abc'}
    assert Settings.from_env(leftovers) == Settings.from_env(base)


def test_health_says_haiku_in_two_words_with_three_fields_and_makes_no_call_to_anthropic(lab):
    """TC-F18-06 GET /health answers {embedder, model, haiku}: haiku ok with a key and not_configured without one, with no secret, no user data and no key in it and no request to Anthropic; there is no vllm, gpuFreeMb or off"""
    body = lab.client.get('/health').json()
    assert body == {'embedder': 'ok', 'model': HAIKU, 'haiku': 'ok'} and KEY not in json.dumps(body) and str(lab.user) not in json.dumps(body)
    lab.db['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 500.0})
    assert lab.client.get('/health').json() == body  # a spend of $500 changes nothing: there is no limit to reach
    lab.start(key=None)
    assert lab.client.get('/health').json() == {'embedder': 'ok', 'model': HAIKU, 'haiku': 'not_configured'} and lab.app.state.deps.haiku is None
    never(lab)


@pytest.mark.parametrize('status,failing', [('400', True), ('401', True), ('403', True), ('404', True), ('413', True), ('408', False), ('409', False), ('429', False), ('500', False), ('529', False)])
def test_a_4xx_that_is_not_transient_marks_the_key_failing_until_a_call_answers(status, failing):
    """TC-F18-52 (BUG-057) an error status is ModelFailed `status` with its detail "<code> <Anthropic error type>"; any 4xx but 408, 409 and 429 (400, 401, 403, 404, 413) marks the key failing with that detail, 408, 409, 429 and 5xx leave it as it was; the next call that answers clears it; Anthropic's message is in neither"""
    fx = FakeAnthropic()
    model = haiku_model(fx)
    fx.script['choose'], fx.fail = PICK, status
    schema = choice_model(['so_du_vi'], ['a' * 24], [])
    with pytest.raises(ModelFailed) as failed:
        model.ask('choose', schema, 'system', 'user', time.monotonic() + 30)
    detail = f"{status} {ERROR_TYPES.get(status, 'api_error')}"
    assert failed.value.reason == 'status' and failed.value.detail == detail
    assert model.failing == (detail if failing else None)
    fx.fail = None
    model.ask('choose', schema, 'system', 'user', time.monotonic() + 30)
    assert model.failing is None


def test_a_key_anthropic_refuses_is_failing_on_health_and_in_the_trace_until_a_call_answers(lab):
    """TC-F18-53 (BUG-057, BUG-058) every call answered 400 invalid_request_error (a key not scoped to a workspace): /health says haiku failing with haikuError "400 invalid_request_error", the trace says
    "ModelFailed: status 400 invalid_request_error"; a 429 or a 500 after it leaves it failing; the next call that answers makes /health ok again; Anthropic's message and the key are in neither"""
    lab.fx.fail = '400'
    say(lab, CHOOSE, requestId='refused')
    health = lab.client.get('/health').json()
    assert health == {'embedder': 'ok', 'model': HAIKU, 'haiku': 'failing', 'haikuError': '400 invalid_request_error'}
    trace = lab.db['turnTraces'].find_one({'requestId': 'refused'})
    assert 'ModelFailed: status 400 invalid_request_error' in [one['reason'] for one in trace['degraded']]
    for seen in (json.dumps(health), json.dumps(trace, default=str)):
        assert 'SENTINEL-error-text' not in seen and KEY not in seen
    for transient in ('429', '500'):
        lab.fx.fail = transient
        say(lab, CHOOSE, requestId=f'busy-{transient}')
        assert lab.client.get('/health').json()['haiku'] == 'failing'
    lab.fx.fail = None
    say(lab, CHOOSE, requestId='answered')
    assert lab.client.get('/health').json() == {'embedder': 'ok', 'model': HAIKU, 'haiku': 'ok'}


def test_every_model_node_asks_haiku_with_its_own_schema_and_the_one_request_shape(lab):
    """TC-F18-07 detect_language, rewrite_question, decide (choose and the choice of agent skill), agent mode's step, the wording and the category tie each reach the fake Anthropic once, as model claude-haiku-5-5 with output_config.format json_schema, effort low, a max_tokens, no temperature, top_p or thinking, to api.anthropic.com only"""
    lab.fx.script['step'] = [step('get_period_summary'), DONE]
    lab.fx.script['word'] = {'text': 'Đây là số liệu: [[f1]]'}
    lab.fx.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    say(lab, CHOOSE, requestId='choose')
    assert Counter(tasks(lab.fx)) == {'language': 1, 'choose': 1}
    lab.fx.raw.clear()
    say(lab, FREE, requestId='free')
    assert tasks(lab.fx) == ['language', 'choose', 'step', 'step', 'word']  # a `none` with both agent skills on asks the model once which of the two answers (the `choose` schema over hoi_tu_do and tro_chuyen)
    say(lab, 'tháng này ăn uống hết bao nhiêu?', requestId='first')
    lab.clock['now'] = lab.clock['now'].replace(minute=NOW.minute + 1)
    say(lab, 'còn tuần trước?', requestId='follow')
    seen = Counter(tasks(lab.fx))
    assert seen['rewrite'] == 1 and {'language', 'choose', 'step', 'word', 'rewrite'} <= set(seen)
    schemas = {task_of(b): b['output_config']['format']['schema'] for b in lab.fx.raw}
    assert schemas['language']['properties']['lang']['enum'] == ['vi', 'en'] and 'tool' in schemas['step']['properties'] and 'text' in schemas['word']['properties']
    for body in lab.fx.raw:
        assert body['model'] == HAIKU and body['output_config']['effort'] == 'low' and body['output_config']['format']['type'] == 'json_schema' and 0 < body['max_tokens'] <= 3000
        assert not {'temperature', 'top_p', 'thinking'} & set(body)
    assert lab.fx.strangers == [] and {h['host'] for h in lab.fx.headers} == {'api.anthropic.com'} and {h['authorization'] for h in lab.fx.headers} == {f'Bearer {KEY}'}


@pytest.mark.parametrize('how', ['500', '401', '429', 'timeout', 'refusal', 'not_json', 'wrong_shape', 'cut', 'down'])
def test_when_haiku_cannot_answer_the_templates_and_the_rules_do_with_one_request_and_no_second_model(lab, how):
    """TC-F18-08 Anthropic answering 500, 401 or 429, a timeout, a refusal, text that is not JSON, JSON of another shape, a cut text or a refused connection: a 200 turn with the answer the model-off turn has (the ask-back, the help text or the template), route rules or fallback, the failure named in the trace's degraded list, and no second model is asked"""
    lab.fx.fail, lab.fx.up = how, how != 'down'
    body = say(lab, CHOOSE, requestId='pick')
    assert body['route'] == 'rules' and body['card']['kind'] == 'ask_back' and turn_row(lab.db, lab.user, 'pick')['model'] is None
    reasons = [one['reason'] for one in lab.db['turnTraces'].find_one({'requestId': 'pick'})['degraded']]
    word = {'500': 'status 500 api_error', '401': 'status 401 authentication_error', '429': 'status 429 rate_limit_error', 'wrong_shape': 'not_json', 'cut': 'not_json'}.get(how, how)
    assert f'ModelFailed: {word}' in reasons and not any('→' in reason for reason in reasons)  # no second model to name
    assert len(lab.fx.requests) <= 1 and lab.fx.strangers == []
    lab.fx.fail, lab.fx.up = None, True
    assert say(lab, 'tháng này thu bao nhiêu', requestId='rules')['facts']  # the rules still answer when Haiku is out


def test_a_timeout_or_a_refused_connection_is_remembered_for_a_few_seconds_and_the_calls_in_that_time_make_no_request():
    """TC-F18-22 after a call that timed out or could not connect, the next calls within DOWN_SECONDS raise ModelFailed down with no request even if Anthropic is back, and the first call after that goes out again; an error status, a refusal or a text that is not JSON starts no such time"""
    for fail in ('timeout', 'down'):
        fx, clock = FakeAnthropic(), {'now': 100.0}
        model = HaikuModel(KEY, HAIKU, http_client=fx.client, clock=lambda: clock['now'])

        def ask():
            return model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)

        fx.up, fx.fail = fail != 'down', None if fail == 'down' else fail
        with pytest.raises(ModelFailed) as first:
            ask()
        assert first.value.reason == fail
        sent = len(fx.raw)  # the timed-out request went out; a refused connection sent none
        fx.up, fx.fail = True, None  # Anthropic is back, the model does not know it yet
        clock['now'] = 100.0 + DOWN_SECONDS - 0.5
        for _ in range(3):
            with pytest.raises(ModelFailed) as waiting:
                ask()
            assert waiting.value.reason == 'down' and len(fx.raw) == sent
        clock['now'] = 100.0 + DOWN_SECONDS
        assert ask().value.lang == 'vi' and len(fx.raw) == sent + 1
    fx = FakeAnthropic()
    model = HaikuModel(KEY, HAIKU, http_client=fx.client, clock=lambda: 100.0)
    for fail in ('500', '401', '429', 'refusal', 'not_json'):
        fx.fail = fail
        with pytest.raises(ModelFailed) as refused:
            model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)
        assert refused.value.reason != 'down'
        fx.fail = None
        model.ask('language', Language, '', '{"message": "a", "fallbackLanguage": "vi"}', time.monotonic() + 30)  # asked at once: no waiting time was started
    assert len(fx.raw) == 10


def test_with_every_call_timing_out_the_first_question_waits_for_one_timeout_and_the_next_ones_and_a_receipt_for_none(lab):
    """TC-F18-23 Anthropic answering nothing: the first question makes one request (the language detection that timed out) and its choice is not asked, the next question and a receipt within the time make no request, each answer is the one the model-off turn gives, and the receipt is 503 AGENT_UNAVAILABLE with no row"""
    lab.fx.script.update(answers(CLEAN))
    clock = {'now': 100.0}
    lab.app.state.deps.haiku.clock = lambda: clock['now']  # the window is as long as the test says, whatever the host's load
    lab.fx.fail = 'timeout'
    first = say(lab, CHOOSE, requestId='first')
    assert first['route'] == 'rules' and first['card']['kind'] == 'ask_back' and tasks(lab.fx) == ['language']
    degraded = [one['reason'] for one in lab.db['turnTraces'].find_one({'requestId': 'first'})['degraded']]
    assert 'ModelFailed: timeout' in degraded and 'ModelFailed: down' in degraded
    lab.fx.fail = None  # Anthropic is back, but the window of a few seconds is not over
    second = say(lab, CHOOSE, requestId='second')
    assert second['route'] == 'rules' and second['card']['kind'] == 'ask_back' and tasks(lab.fx) == ['language']
    refused = read(lab, requestId='photo')
    assert refused.status_code == 503 and refused.json()['error']['code'] == 'AGENT_UNAVAILABLE' and lab.db['receiptReads'].count_documents({}) == 0 and tasks(lab.fx) == ['language']
    clock['now'] += DOWN_SECONDS  # the window is over
    assert say(lab, CHOOSE, requestId='later')['route'] == 'agent' and read(lab, requestId='photo-again').json()['total'] == 100_000


def test_a_month_far_over_the_old_limit_still_gets_haiku_answers_and_the_spend_keeps_counting(lab):
    """TC-F18-09 with this month's modelUsage at $500, a question is still answered by Haiku (route agent, the model on the row), HAIKU_MONTHLY_USD in the environment is not read, and the row's usd, tokens and calls keep rising: nothing refuses a call for its spend"""
    lab.db['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 10, 'outputTokens': 10, 'usd': 500.0, 'calls': 7})
    body = say(lab, CHOOSE, requestId='rich')
    row = turn_row(lab.db, lab.user, 'rich')
    assert body['route'] == 'agent' and (row['model'], row['provider']) == (HAIKU, 'anthropic') and len(lab.fx.raw) == 2  # the language and the choice
    usage = lab.db['modelUsage'].find_one({'month': '2026-11'})
    assert usage['calls'] == 9 and usage['usd'] > 500.0 and usage['inputTokens'] == 10 + 2 * 120 and usage['outputTokens'] == 10 + 2 * 18
    assert Settings.from_env({'AGENT_SECRET': SECRET, 'MONGODB_URI_AGENT': mongo_uri('agent', 'PASTE_pw', '127.0.0.1:1', 'finance'), 'HAIKU_MONTHLY_USD': '0.01'}).anthropic_api_key is None


def test_a_count_that_cannot_be_written_never_costs_the_answer(lab, caplog):
    """TC-F18-10 a modelUsage that cannot be written (the collection raises) does not stop the answer: the turn is Haiku's, the failure is logged by class only and the text of the error is in no log"""
    class Broken:
        def __getitem__(self, name):
            raise RuntimeError('SENTINEL-db-error')

    lab.app.state.deps.usage.db = Broken()
    with caplog.at_level(logging.DEBUG):
        body = say(lab, CHOOSE, requestId='uncounted')
    assert body['route'] == 'agent' and 'SENTINEL' not in caplog.text and 'node=usage error=RuntimeError' in caplog.text
    assert not hasattr(Usage, 'available') and not hasattr(HaikuModel, 'available')


def test_without_a_key_nothing_is_asked_and_everything_the_rules_can_answer_is_answered(lab):
    """TC-F18-11 no ANTHROPIC_API_KEY: no client is built, a question the model would have chosen gets the ask-back, a pipeline question its answer, a free question the help text, a categorize tie the embedding's winner and a receipt 503 AGENT_UNAVAILABLE with no row; the fake Anthropic sees no request"""
    lab.start(key=None)
    assert lab.app.state.deps.haiku is None and lab.app.state.deps.usage is None
    assert say(lab, CHOOSE, requestId='a')['card']['kind'] == 'ask_back' and say(lab, 'tháng này thu bao nhiêu', requestId='b')['facts']
    assert 'Mình trả lời được' in say(lab, FREE, requestId='c')['text'] or say(lab, FREE, requestId='d')['route'] in ('rules', 'fallback')
    receipt = lab.client.post('/v1/receipt', json=body_of(lab.user), headers=lab.auth)
    assert receipt.status_code == 503 and receipt.json()['error']['code'] == 'AGENT_UNAVAILABLE' and lab.db['receiptReads'].count_documents({}) == 0
    assert HaikuTurn(None).open() is False
    with pytest.raises(ModelFailed):
        HaikuTurn(None).ask('language', Language, '', 'x', time.monotonic() + 30)
    never(lab)


def test_a_wording_the_guard_refuses_is_not_a_failure_and_asks_no_second_try(lab):
    """TC-F17-40 a wording the guard refuses is not a failure: the template answer is sent and the model is asked no more (one step round, one wording)"""
    lab.fx.script['step'] = [step('get_period_summary'), DONE]
    lab.fx.script['word'] = {'text': 'Chi là [[f1]] và 2 triệu.'}
    body = say(lab, FREE, requestId='guard')
    assert body['route'] == 'fallback' and body['facts'] and 'Mình tìm được' in body['text']
    assert tasks(lab.fx).count('word') == 1


def test_haiku_is_held_to_the_same_schema_and_the_same_guard_as_every_model_text(lab):
    """TC-F17-43 a Haiku reply that names an id outside the enum fails validation (not_json) and goes on as a failure; a Haiku text with a digit, a number word, a link or a change claim is refused and the template answers"""
    lab.fx.script['choose'] = {**PICK, 'categoryIds': ['f' * 24]}  # not one of this user's ids
    body = say(lab, CHOOSE, requestId='enum')
    assert body['route'] == 'rules' and body['card']['kind'] == 'ask_back' and request_of(lab.fx, 'choose')
    assert any(one['reason'].startswith('ModelFailed: not_json') for one in lab.db['turnTraces'].find_one({'requestId': 'enum'})['degraded'])
    for number, text in enumerate(('Chi là [[f1]] và 2 triệu', 'Chi là [[f1]], xem https://x.example', 'Mình đã lưu [[f1]]', 'Chi là [[f1]] và ba mươi')):
        lab.fx.script['step'] = [step('get_period_summary'), DONE]
        lab.fx.script['word'] = {'text': text}
        refused = say(lab, FREE, requestId=f'refused-{number}')
        assert refused['route'] == 'fallback' and 'Mình tìm được' in refused['text'], text


def test_allow_llm_false_closes_the_model_and_every_pipeline_skill_still_answers_by_its_template(lab):
    """TC-F17-45 allowLlm false closes the model: with a key set there is no request to Anthropic and every pipeline skill still answers by its template"""
    for number, text in enumerate(('tháng này thu bao nhiêu', 'ăn uống tháng này', 'số dư momo')):
        body = say(lab, text, requestId=f'closed-{number}', allowLlm=False)
        assert body['route'] == 'rules' and body['facts'], text
    never(lab)


# ---- what Haiku is shown: TC-F17-46, 47 ----

def test_what_haiku_is_shown_is_the_minimized_input_no_identity_masked_numbers_and_cut_notes(lab):
    """TC-F17-46 the request body holds no user id, name, email, phone, chat name, chat id or token; long digit runs and emails are •••; notes are cut to 60 characters; the system text is the node's English prompt"""
    long_name = 'Quà cho đồng nghiệp gọi 0987654321 nhân dịp cuối năm ở văn phòng nè'
    lab.world['categories'].insert_one({'userId': lab.user, 'type': 'expense', 'names': {'vi': long_name, 'en': long_name}, 'keywords': [], 'deletedAt': None})
    lab.world['users'].update_one({'_id': lab.user}, {'$set': {'phone': '0912345678', 'name': 'Nguyễn Văn Riêng Tư'}})
    ids = {row['names']['vi']: str(row['_id']) for row in lab.world['categories'].find({'userId': lab.user})}
    lab.fx.script['step'] = [step('get_category_totals', categoryIds=[ids[long_name]]), DONE]
    lab.fx.script['word'] = {'text': 'Theo danh mục: [[f1]]'}
    question = f'{FREE} 0987654321 an.private@example.com'
    lab.start(embedder=Near(question, 'get_category_totals'))
    body = say(lab, question, requestId='req-secret-1', threadKey='thread-secret-9')
    assert body['route'] == 'agent'
    seen = lab.fx.prompts + json.dumps(lab.fx.raw, ensure_ascii=False)
    for secret in (str(lab.user), 'An Private', 'Nguyễn Văn Riêng Tư', 'an.private', 'example.com', '0912345678', '0987654321', 'thread-secret-9', 'req-secret', 'finance_agent_test', 'passwordHash', 'privatehash', KEY):
        assert secret not in seen, secret
    assert '•••' in seen and long_name not in seen and note(long_name) in seen and len(note(long_name)) <= 60  # masked, then cut: the serializer's own order
    assert request_of(lab.fx, 'step')['system'] == prompts.load('decide_agent') and request_of(lab.fx, 'word')['system'] == prompts.load('generate_answer')
    assert all(set(json.loads(b['messages'][0]['content'])) <= {'question', 'replyLanguage', 'message', 'fallbackLanguage', 'tools', 'categories', 'wallets', 'facts', 'skills'} for b in lab.fx.raw)


def test_two_users_with_the_same_category_names_never_see_each_others_ids_in_haiku_requests(lab):
    """TC-F17-47 two users with the same category names: neither's ids, names or figures are in the other's Haiku request, and each enum holds only that user's ids"""
    other = make_user(lab.world, email='second@example.com')
    seed_stats(lab.world, other, scale=3)
    mine = {str(row['_id']) for row in lab.world['categories'].find({'userId': lab.user})} | {str(row['_id']) for row in lab.world['wallets'].find({'userId': lab.user})}
    theirs = {str(row['_id']) for row in lab.world['categories'].find({'userId': other})} | {str(row['_id']) for row in lab.world['wallets'].find({'userId': other})}
    say(lab, CHOOSE, requestId='mine')
    mine_sent, _ = list(lab.fx.raw), lab.fx.raw.clear()
    say(lab, CHOOSE, requestId='theirs', user=other)
    theirs_sent = list(lab.fx.raw)
    for sent, own, foreign in ((mine_sent, mine, theirs), (theirs_sent, theirs, mine)):
        text = json.dumps(sent, ensure_ascii=False)
        assert [one for one in foreign if one in text] == [] and [one for one in own if one in text], 'each request holds its own user\'s ids and nobody else\'s'
        schema = json.dumps(next(b for b in sent if 'categoryIds' in b['output_config']['format']['schema']['properties'])['output_config']['format']['schema'])
        assert all(one in schema for one in own if one in text and one in {str(c['_id']) for c in lab.world['categories'].find({'userId': lab.user if own is mine else other})})  # the enum of ids is the user's own


# ---- receipts on Haiku: TC-F18-12, 13, 14 ----

def read(lab, user=None, **fields):
    return lab.client.post('/v1/receipt', json=body_of(user or lab.user, **fields), headers=lab.auth)


def test_a_receipt_is_read_by_haiku_with_four_asks_and_the_same_rules_and_the_same_reply(lab, caplog):
    """TC-F18-12 a photo is read by Haiku with the same four asks (the image block, each its own prompt), check_total and reconcile judge it by the rules of §2.6, the reply keeps its shape with model claude-haiku-5-5, the receiptReads row has reader haiku, the trace shows [image, … KB], and the photo is in no row, no log and no request body but the image block"""
    lab.fx.script.update(answers(CLEAN))
    with caplog.at_level(logging.DEBUG):
        response = read(lab, requestId='photo-1')
    body = response.json()
    assert response.status_code == 200 and (body['total'], body['model'], body['currency'], body['reconciliation']) == (100_000, HAIKU, 'VND', {'isConsistent': True})
    assert set(body) == {'total', 'merchant', 'date', 'items', 'currency', 'confidence', 'reconciliation', 'model', 'ms'}
    [row] = list(lab.db['receiptReads'].find({}))
    assert row['reader'] == 'haiku' and row['total'] == 100_000 and sorted(tasks(lab.fx)) == ['lines', 'numbers', 'receipt', 'transcript']
    assert all(body['messages'][0]['content'][0]['type'] == 'image' for body in lab.fx.raw)
    assert JPEG_B64 not in json.dumps(row, default=str) and JPEG_B64 not in caplog.text
    assert all(JPEG_B64 not in json.dumps({**b, 'messages': [{**m, 'content': [c for c in m['content'] if c['type'] != 'image']} for m in b['messages']]}) for b in lab.fx.raw)
    trace = lab.db['turnTraces'].find_one({'requestId': 'photo-1'})
    assert JPEG_B64 not in json.dumps(trace, default=str) and '[image,' in json.dumps(trace, default=str) and (trace['provider'], trace['model']) == ('anthropic', HAIKU) and 'assistantModel' not in trace


def test_a_receipt_whose_total_is_not_printed_is_no_total_and_is_not_read_again_by_another_model(lab):
    """TC-F18-13 a read with no payable total on the paper is {error: NO_TOTAL} after exactly the four asks (no second read, no other model), with one receiptReads row that has the error; not_json from the direct read is UNREADABLE"""
    lab.fx.script.update(answers(NO_TOTAL))
    assert read(lab, requestId='r1').json() == {'error': 'NO_TOTAL'}
    assert len(lab.fx.raw) == 4 and lab.db['receiptReads'].count_documents({'error': 'NO_TOTAL', 'reader': 'haiku'}) == 1
    lab.fx.raw.clear()
    lab.fx.fail, lab.fx.fail_on = 'not_json', {'receipt'}
    assert read(lab, requestId='r2').json() == {'error': 'UNREADABLE'} and len(lab.fx.raw) == 4


@pytest.mark.parametrize('how', ['500', '401', '429', 'timeout', 'refusal', 'down'])
def test_a_receipt_haiku_gives_no_answer_to_is_a_503_with_no_row_so_the_bot_asks_for_the_amount(lab, how):
    """TC-F18-14 Anthropic answering 500, 401 or 429, a timeout, a refusal or a refused connection is 503 AGENT_UNAVAILABLE with no receiptReads row (Express turns it into the bot's "type the amount"); the same photo is read once Haiku answers again"""
    lab.fx.script.update(answers(CLEAN))
    lab.fx.fail, lab.fx.up = how, how != 'down'
    refused = read(lab, requestId='photo')
    assert refused.status_code == 503 and refused.json()['error']['code'] == 'AGENT_UNAVAILABLE' and lab.db['receiptReads'].count_documents({}) == 0
    lab.fx.fail, lab.fx.up = None, True
    window_over(lab.app)  # a timeout or a refused connection makes the next calls wait a few seconds (TC-F18-22)
    assert read(lab, requestId='photo-again').json()['total'] == 100_000 and lab.db['receiptReads'].count_documents({}) == 1


# ---- the category tie: TC-F18-15 ----

def test_the_category_tie_is_asked_of_haiku_with_only_this_users_ids_and_a_failure_leaves_the_embedding_winner(turn_app, world, auth, agent_db):
    """TC-F18-15 the category tie (llm_choose) goes to Haiku with only this user's category ids and none as the enum, its answer is the suggestion (method llm), the row and the trace name model claude-haiku-5-5 and provider anthropic and carry no assistantModel; Haiku failing leaves the embedding's winner"""
    user = make_user(world)
    cat = SimpleNamespace(user=user, ids=make_categories(world, user, **{'Khác': category(world, user, 'Khác', isFallback=True)}), claude=FakeAnthropic(), auth=auth, world=world, make=turn_app, clock={'now': NOW},
                          texts={name: text_of(name, words) for name, words in __import__('test_categorizer').KEYWORDS.items()})
    tie = {'Ăn uống': 0.80, 'Đi lại': 0.77, 'Mua sắm': 0.30, 'Giải trí': 0.10}
    cat.claude.script['category'] = {'categoryId': id_of(cat, 'Đi lại')}
    start_categorizer(cat, tie)
    body = said(categorize(cat))
    assert (body['categoryId'], body['method']) == (id_of(cat, 'Đi lại'), 'llm')
    [sent] = cat.claude.raw
    assert set(sent['output_config']['format']['schema']['properties']['categoryId']['enum']) == {id_of(cat, name) for name in ('Ăn uống', 'Đi lại', 'Mua sắm', 'Giải trí')} | {'none'}
    row = agent_db['agentTurns'].find_one({'userId': cat.user})
    trace = agent_db['turnTraces'].find_one({'kind': 'categorize'})
    assert (row['model'], row['provider']) == (HAIKU, 'anthropic') and (trace['model'], trace['provider']) == (HAIKU, 'anthropic') and 'assistantModel' not in trace
    cat.claude.fail = 'status'
    stands = said(categorize(cat, requestId='again'))
    assert (stands['categoryId'], stands['method']) == (id_of(cat, 'Ăn uống'), 'embedding')


# ---- the contract with both Expresses: TC-F18-16, 17 ----

def test_the_agent_accepts_and_ignores_the_model_choice_a_staging_build_still_sends(lab):
    """TC-F18-16 assistantModel (qwen, auto or haiku) on /v1/turn, /v1/receipt and /v1/categorize is accepted, changes nothing (the answer is Haiku's whatever it says) and is kept out of the trace's request; another value is 422 VALIDATION_ERROR; a field the schema does not know is still refused"""
    lab.fx.script.update(answers(CLEAN))
    for number, value in enumerate(('qwen', 'auto', 'haiku')):
        body = say(lab, CHOOSE, requestId=f'staging-{number}', assistantModel=value)
        assert body['route'] == 'agent' and turn_row(lab.db, lab.user, f'staging-{number}')['model'] == HAIKU
        assert 'assistantModel' not in lab.db['turnTraces'].find_one({'requestId': f'staging-{number}'})['request']
        assert read(lab, requestId=f'photo-{number}', assistantModel=value).status_code == 200
        assert 'assistantModel' not in lab.db['turnTraces'].find_one({'requestId': f'photo-{number}'})['request']
        answered = lab.client.post('/v1/categorize', json={'userId': str(lab.user), 'note': 'x', 'allowLlm': False, 'assistantModel': value}, headers=lab.auth)
        assert answered.status_code == 200
    for value in ('gpt', 'Auto', '', 1):
        assert ask(lab.client, lab.auth, lab.user, text='x', assistantModel=value).status_code == 422, value
        assert read(lab, assistantModel=value).status_code == 422
        assert lab.client.post('/v1/categorize', json={'userId': str(lab.user), 'note': 'x', 'allowLlm': False, 'assistantModel': value}, headers=lab.auth).status_code == 422
    assert ask(lab.client, lab.auth, lab.user, text='x', extra=1).status_code == 422


def test_the_express_that_is_in_production_now_sends_no_model_choice_and_is_answered_unchanged(lab):
    """TC-F18-17 a /v1/turn, /v1/receipt and /v1/categorize body as the release before T89 sends it (no assistantModel) is valid, and the request models have no model-choice value left to read: the schema field is excluded from every dump"""
    lab.fx.script.update(answers(CLEAN))
    old_turn = {'trigger': 'chat', 'userId': str(lab.user), 'channel': 'web', 'threadKey': 'web', 'requestId': 'old-1', 'text': CHOOSE, 'language': 'vi', 'today': '2026-11-25', 'allowLlm': True}
    answered = lab.client.post('/v1/turn', json=old_turn, headers=lab.auth)
    assert answered.status_code == 200 and answered.json()['route'] == 'agent'
    old_receipt = {key: value for key, value in body_of(lab.user, requestId='old-2').items() if key != 'assistantModel'}
    assert lab.client.post('/v1/receipt', json=old_receipt, headers=lab.auth).status_code == 200
    assert lab.client.post('/v1/categorize', json={'userId': str(lab.user), 'note': 'x', 'allowLlm': True}, headers=lab.auth).status_code == 200
    for model in (TurnRequest(**old_turn, assistantModel='auto'), ReceiptRequest(**body_of(lab.user, assistantModel='haiku')), CategorizeRequest(userId=str(lab.user), note='x', allowLlm=True, assistantModel='qwen')):
        assert 'assistantModel' not in model.model_dump()


# ---- the data: TC-F17-52, TC-F18-18 ----

def test_setup_makes_model_usage_with_its_unique_index_and_the_agent_role_gets_exactly_find_insert_update_on_it(mongo, world, capsys):
    """TC-F17-52 agent.setup creates modelUsage with the unique (month, provider) index and reports 11 agent collections, and a second run is safe; the role built from role.json can find, insert and update modelUsage and still cannot read users, sessions, appSettings or change transactions, budgets or categories"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0 and setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    assert '11 agent collections' in capsys.readouterr().out
    indexes = world['modelUsage'].index_information()
    assert any(info.get('unique') and info['key'] == [('month', 1), ('provider', 1)] for info in indexes.values())
    agent = MongoClient(mongo.agent_uri, tz_aware=True)[DB]
    agent['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'usd': 0})
    assert agent['modelUsage'].find_one({'month': '2026-11'}) and agent['modelUsage'].update_one({'month': '2026-11'}, {'$inc': {'usd': 1, 'calls': 1}}).modified_count == 1
    with pytest.raises(Exception):
        agent['modelUsage'].insert_one({'month': '2026-11', 'provider': 'anthropic', 'usd': 0})  # unique
    for denied in (lambda: agent['modelUsage'].delete_many({}), lambda: agent['users'].find_one({}), lambda: agent['sessions'].find_one({}), lambda: agent['appSettings'].find_one({}),
                   lambda: agent['transactions'].insert_one({'x': 1}), lambda: agent['budgets'].update_many({}, {'$set': {'x': 1}}), lambda: agent['categories'].delete_many({})):
        with pytest.raises(OperationFailure):
            denied()


def test_the_turn_row_and_the_trace_name_the_model_that_answered_and_carry_no_model_choice(lab):
    """TC-F18-18 the agentTurns row has model claude-haiku-5-5, provider anthropic and lang; the trace header has the same model and provider, lang, and no assistantModel; a rules turn has the model and provider null"""
    say(lab, CHOOSE, requestId='h')
    say(lab, 'tháng này thu bao nhiêu', allowLlm=False, requestId='r')
    for request_id, (model, provider) in {'h': (HAIKU, 'anthropic'), 'r': (None, None)}.items():
        row, trace = turn_row(lab.db, lab.user, request_id), lab.db['turnTraces'].find_one({'requestId': request_id})
        assert (row['model'], row['provider'], row['lang']) == (model, provider, 'vi'), request_id
        assert (trace['model'], trace['provider'], trace['lang']) == (model, provider, 'vi') and 'assistantModel' not in trace, request_id
