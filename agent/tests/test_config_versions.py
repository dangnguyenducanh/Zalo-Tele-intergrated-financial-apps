# T86: versioned prompts, skills and tools (docs/02 §2.13.4, docs/03 §3.7 `agentConfigVersions`, docs/04 §4.11 "POST /v1/config" and "60 s reload", docs/09 Part 4.3, docs/07 §7.11.2 TC-F16-55…65).
# The check is the code that loads the files; the rows are on a throwaway mongod as sochitieu_agent; the 60 s reload runs on a fake clock; a trace says which versions answered.
import json
import logging
from dataclasses import replace
from datetime import datetime
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.errors import DuplicateKeyError, OperationFailure

from agent import prompts, skills as skill_files
from agent.embedder import FakeEmbedder
from agent.setup import main as setup_main
from agent.skills import load_skills
from agent.tools import default_registry
from agent.trace import Trace
from agent.versions import ConfigInvalid, ConfigStore, NotFound
from fake_vllm import FakeVllm
from turn_helpers import ask, make_user, seed_stats

PICK = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # two skills fit, none decides: the model picks with prompts decide.vi (docs/07 §7.9.3)
AUTHOR = ObjectId()
REGISTRY = default_registry()
FILES = load_skills(REGISTRY)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Counting(FakeEmbedder):
    """The fake embedder that counts what it was asked to embed: a reload must embed a skill again only when a field the embedding is made of changed."""

    def __init__(self):
        super().__init__()
        self.texts = []

    def encode(self, texts, *args, **kwargs):
        self.texts += list(texts)
        return super().encode(texts, *args, **kwargs)


@pytest.fixture(autouse=True)
def clean_overlay():
    """The prompts' overlay is module state (the files are the same for every test): each test starts and ends on the files."""
    prompts.use({})
    yield
    prompts.use({})


@pytest.fixture
def desk(turn_app, world, auth, agent_db):
    user = make_user(world)
    seed_stats(world, user)
    vllm = FakeVllm()
    vllm.script['choose'] = PICK
    clock, embedder = Clock(), Counting()
    app = turn_app(chat_model=vllm.chat_model(), config_clock=clock, embedder=embedder)
    return SimpleNamespace(user=user, app=app, client=TestClient(app), vllm=vllm, auth=auth, world=world, agent_db=agent_db, clock=clock, embedder=embedder, config=app.state.config, make=turn_app)


def rows(desk, **match):
    return list(desk.agent_db['agentConfigVersions'].find(match).sort([('kind', 1), ('key', 1), ('version', 1)]))


def save(desk, kind, key, body, note=None, status=200):
    response = desk.client.post('/v1/config', json={'kind': kind, 'key': key, 'body': body, 'note': note, 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert response.status_code == status, response.text
    return response.json()


def activate(desk, kind, key, version, status=200):
    response = desk.client.post('/v1/config/activate', json={'kind': kind, 'key': key, 'version': version, 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert response.status_code == status, response.text
    return response.json()


def reload(desk):
    """The 60 s reload: the clock moves past it and the background task ticks."""
    desk.clock.now += 61
    return desk.config.tick()


def trace_of(desk, request_id):
    return desk.agent_db['turnTraces'].find_one({'requestId': request_id})


FILE = prompts.load('generate_answer', 'vi')
WITHOUT_F1 = FILE.replace('[[f1]]', 'số liệu')
SKILL_BODY = skill_files.editable(FILES['so_du_vi'])


# ---- TC-F16-55 to 57: the check, the code that loads the files ----

def test_a_prompt_that_lost_a_placeholder_fails_naming_it(desk):
    """TC-F16-55 A prompt draft missing a placeholder its version 0 has (such as [[f1]]) fails the check with the placeholder named in the reason"""
    with pytest.raises(ConfigInvalid) as lost:
        desk.config.check('prompt', 'generate_answer.vi', WITHOUT_F1)
    assert '[[f1]]' in lost.value.reason and '[[f2]]' not in lost.value.reason
    kept = desk.config.check('prompt', 'generate_answer.vi', FILE + '\nThêm một dòng.')
    assert kept.endswith('Thêm một dòng.') and '[[f1]]' in kept
    for bad in ('', '   \n', 42, None, ['x'], FILE + 'x' * 20_000):
        with pytest.raises(ConfigInvalid):
            desk.config.check('prompt', 'generate_answer.vi', bad)
    with pytest.raises(NotFound):
        desk.config.check('prompt', 'no_such.vi', 'x')
    assert prompts.placeholders('a [[f1]] b [[f2]] [[f1]] [[ ]] [x]') == {'[[f1]]', '[[f2]]'}


def test_a_skill_draft_with_a_bad_field_fails_the_skill_schema_and_only_the_editable_fields_can_change(desk):
    """TC-F16-56 A skill draft with a bad field fails the skill schema; only enabled, description, examples, triggers, pairs, followups, the vi/en templates and maxSteps can change; code, mode and the tool list cannot"""
    check = lambda body: desk.config.check('skill', 'so_du_vi', body)
    good = check({**SKILL_BODY, 'description': 'Số dư của từng ví, đổi chữ.'})
    assert good['description'] == 'Số dư của từng ví, đổi chữ.' and set(good) == set(skill_files.EDITABLE)
    for name, draft in {
        'followups': {'followups': [{'vi': 'chỉ một chip'}]}, 'templates': {'templates': {'vi': {'answer': 'x'}}}, 'examples': {'examples': []}, 'triggers': {'triggers': 'momo'},
        'enabled': {'enabled': 'yes'}, 'maxSteps': {'maxSteps': 0}, 'maxSteps big': {'maxSteps': 99}, 'pairs': {'pairs': [{'entity': 'moon', 'phrases': ['x']}]},
        'description': {'description': ''}, 'huge': {'description': 'x' * 5000}, 'not an object': 'enabled=false',
    }.items():
        with pytest.raises(ConfigInvalid, match=r'.+'):
            check({**SKILL_BODY, **draft} if isinstance(draft, dict) else draft)
    for name, draft in {'code': {'code': 'so_du_khac'}, 'mode': {'mode': 'agent'}, 'tools': {'tools': []}, 'a label': {'labelVi': 'Khác'}, 'an unknown field': {'colour': 'red'}}.items():
        with pytest.raises(ConfigInvalid) as refused:
            check({**SKILL_BODY, **draft})
        assert next(iter(draft)) in refused.value.reason, name
    base = skill_files.raw_of(FILES['so_du_vi'])
    assert check({**SKILL_BODY, 'code': 'so_du_vi', 'mode': base['mode'], 'tools': base['tools']}) == check(SKILL_BODY)  # the same code, mode and tools as the YAML are not a change
    # A draft that holds only the field it changes keeps the others of the active version.
    assert check({'enabled': False})['description'] == SKILL_BODY['description'] and check({'enabled': False})['enabled'] is False


BAD_TEMPLATES = [
    ('a name nothing fills', 'Số dư {nope}: {facts}'), ('an unclosed brace', 'Số dư {facts'), ('a numbered placeholder', 'Số dư {0} {facts}'), ('an attribute of the figures', 'Số dư {facts.__class__}'),
    ('a stray }', 'Số dư }'), ('no {facts}: the answer would drop the figures', 'Không có số liệu'), ('a conversion', 'Số dư {facts!r}'), ('a format spec', 'Số dư {facts:>10}'),
    ('empty braces', 'Số dư {} {facts}'), ('an index', 'Số dư {facts[0]}'),
]


@pytest.mark.parametrize('why,bad', BAD_TEMPLATES, ids=[why for why, _ in BAD_TEMPLATES])
def test_an_answer_template_that_cannot_be_filled_is_refused_with_its_path_and_saves_nothing(desk, why, bad):
    """TC-F16-56 An answer template with a name nothing fills, an unclosed or stray brace, a numbered or empty placeholder, an attribute, index, conversion or format spec, or no {facts} is refused as 422 CONFIG_INVALID naming templates.<lang>.answer, and nothing is saved (so no routed question can turn into a 500)"""
    body = json.loads(json.dumps(SKILL_BODY))
    body['templates']['vi']['answer'] = bad
    before = rows(desk)
    response = desk.client.post('/v1/config', json={'kind': 'skill', 'key': 'so_du_vi', 'body': body, 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert response.status_code == 422 and response.json()['error']['code'] == 'CONFIG_INVALID', why
    error = response.json()['error']
    assert 'templates.vi.answer' in error['message'] and error['details'][0]['field'] == 'templates.vi.answer'
    assert 'SENTINEL' not in response.text and bad not in error['message']  # the reason says what is wrong, never repeats the text
    assert rows(desk) == before
    assert prompts.version('decide.vi') == 0 and desk.app.state.deps.skills['so_du_vi'] == FILES['so_du_vi']


@pytest.mark.parametrize('lang,part,bad', [('vi', 'sources', 'Nguồn {facts} {range}'), ('en', 'sources', 'Source {range'), ('en', 'sources', 'Source {period}'), ('en', 'answer', '{filter}: {facts} {when}')],
                         ids=['{facts} in sources', 'unclosed in en sources', '{period} in sources', '{when} in en answer'])
def test_a_sources_template_holds_only_range_and_each_language_is_checked(desk, lang, part, bad):
    """TC-F16-56 A sources template may hold only {range}; the English templates are checked like the Vietnamese ones; the reason names templates.<lang>.<part>"""
    body = json.loads(json.dumps(SKILL_BODY))
    body['templates'][lang][part] = bad
    response = desk.client.post('/v1/config', json={'kind': 'skill', 'key': 'so_du_vi', 'body': body, 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert response.status_code == 422 and response.json()['error']['details'][0]['field'] == f'templates.{lang}.{part}'
    assert rows(desk, version={'$gt': 0}) == []


def test_every_shipped_template_passes_the_check_and_the_loader_holds_the_files_to_it(desk):
    """TC-F16-56 The version-0 rows made from the shipped files pass the same check a draft does, and a YAML with a template that cannot be filled stops the load like any other bad skill file"""
    for code, skill in FILES.items():
        assert desk.config.check('skill', code, skill_files.editable(skill)) == skill_files.editable(skill), code
    zero = {one['key']: one for one in rows(desk, kind='skill', version=0)}
    for code in FILES:
        assert desk.config.check('skill', code, zero[code]['body']) == zero[code]['body'], code
    raw = skill_files.raw_of(FILES['so_du_vi'])
    raw['templates'] = {'vi': {**raw['templates']['vi'], 'answer': 'Số dư {nope} {facts}'}, 'en': raw['templates']['en']}
    with pytest.raises(ValueError, match=r'templates\.vi\.answer'):
        skill_files.build_skill(raw, 'so_du_vi.yaml', REGISTRY, 'so_du_vi')


def test_the_names_a_template_may_hold_are_the_ones_graph_py_fills():
    """TC-F16-56 The placeholders the check allows are exactly the keyword arguments graph.py gives template['answer'].format and template['sources'].format (so a name added to one and not the other fails here)"""
    import ast
    from pathlib import Path

    tree = ast.parse((Path(__file__).resolve().parents[1] / 'graph.py').read_text(encoding='utf-8'))
    filled = {'answer': set(), 'sources': set()}
    for node in ast.walk(tree):
        call = node.func if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'format' else None
        if call is not None and isinstance(call.value, ast.Subscript) and isinstance(call.value.value, ast.Name) and call.value.value.id == 'template' and isinstance(call.value.slice, ast.Constant):
            filled[call.value.slice.value] |= {keyword.arg for keyword in node.keywords}
    assert filled == {'answer': set(skill_files.ANSWER_FIELDS), 'sources': set(skill_files.SOURCES_FIELDS)}


def test_a_template_with_a_literal_brace_is_fine_when_it_is_doubled(desk):
    """TC-F16-56 {{ and }} are literal braces: an answer that holds them and {facts} is accepted and prints the braces"""
    body = json.loads(json.dumps(SKILL_BODY))
    body['templates']['vi']['answer'] = 'Số dư {{ví}}: {facts}'
    assert desk.config.check('skill', 'so_du_vi', body)['templates']['vi']['answer'] == 'Số dư {{ví}}: {facts}'
    assert 'Số dư {ví}: x' == body['templates']['vi']['answer'].format(period='', facts='x', filter='')


def test_a_tools_timeout_is_100_to_60000_and_only_enabled_and_timeout_can_change(desk):
    """TC-F16-57 A tool's timeoutMs is accepted at 100, 50,000 (read_receipt's own) and 60,000, and refused at 99 and 60,001; only enabled and timeoutMs can change"""
    check = lambda key, body: desk.config.check('tool', key, body)
    for timeout in (100, 5000, 50_000, 60_000):
        assert check('get_budgets', {'enabled': True, 'timeoutMs': timeout}) == {'enabled': True, 'timeoutMs': timeout}
    for timeout in (99, 60_001, 0, -5, 1.5, '5000', None, True):
        with pytest.raises(ConfigInvalid) as refused:
            check('get_budgets', {'enabled': True, 'timeoutMs': timeout})
        assert 'timeoutMs' in refused.value.reason, timeout
    assert check('read_receipt', {'enabled': True, 'timeoutMs': 50_000})['timeoutMs'] == 50_000  # its own version 0 passes
    assert check('get_budgets', {'enabled': False}) == {'enabled': False, 'timeoutMs': REGISTRY.tools['get_budgets'].timeout_ms}  # a toggle keeps the timeout
    for extra in ('description', 'parameters', 'sideEffect', 'handler', 'collections', 'name'):
        with pytest.raises(ConfigInvalid) as refused:
            check('get_budgets', {'enabled': True, 'timeoutMs': 5000, extra: 'x'})
        assert extra in refused.value.reason
    with pytest.raises(ConfigInvalid):
        check('get_budgets', {'enabled': 'no', 'timeoutMs': 5000})
    with pytest.raises(NotFound):
        check('no_such_tool', {'enabled': True})


# ---- TC-F16-58: the two agent routes ----

def test_the_config_routes_need_the_bearer_secret_and_a_good_draft_writes_an_active_version(desk):
    """TC-F16-58 POST /v1/config and /v1/config/activate need the bearer secret (401 without); a good draft writes a version, makes it active and returns it"""
    body = {'kind': 'prompt', 'key': 'generate_answer.vi', 'body': FILE + '\nBản mới.', 'note': 'thử', 'authorId': str(AUTHOR)}
    for path in ('/v1/config', '/v1/config/activate'):
        denied = desk.client.post(path, json=body)
        assert denied.status_code == 401 and denied.json()['error']['code'] == 'UNAUTHENTICATED'
        assert desk.client.post(path, json=body, headers={'Authorization': 'Bearer wrong-secret-wrong-secret-wrong-secret'}).status_code == 401
    assert rows(desk, version={'$gt': 0}) == []
    saved = save(desk, 'prompt', 'generate_answer.vi', FILE + '\nBản mới.', note='thử')
    assert (saved['kind'], saved['key'], saved['version'], saved['active'], saved['note'], saved['authorId']) == ('prompt', 'generate_answer.vi', 1, True, 'thử', str(AUTHOR))
    assert saved['body'].endswith('Bản mới.') and datetime.fromisoformat(saved['createdAt'])
    [stored] = rows(desk, kind='prompt', key='generate_answer.vi', version=1)
    assert stored['active'] is True and stored['authorId'] == AUTHOR and stored['note'] == 'thử' and stored['body'] == saved['body']


def test_a_bad_draft_is_422_config_invalid_with_the_reason_and_saves_nothing(desk):
    """TC-F16-58 A bad draft is 422 CONFIG_INVALID with the reason and nothing is saved; an unknown key is 404; a malformed request is 422 VALIDATION_ERROR; the log holds none of the draft"""
    before = rows(desk)
    bad = desk.client.post('/v1/config', json={'kind': 'prompt', 'key': 'generate_answer.vi', 'body': WITHOUT_F1 + ' SENTINEL-draft-text', 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert bad.status_code == 422 and bad.json()['error']['code'] == 'CONFIG_INVALID' and '[[f1]]' in bad.json()['error']['message']
    assert 'SENTINEL' not in bad.text  # the reason names the placeholder, never the draft
    skill = desk.client.post('/v1/config', json={'kind': 'skill', 'key': 'so_du_vi', 'body': {**SKILL_BODY, 'mode': 'agent'}, 'authorId': str(AUTHOR)}, headers=desk.auth)
    assert skill.status_code == 422 and skill.json()['error']['code'] == 'CONFIG_INVALID' and 'mode' in skill.json()['error']['message']
    assert skill.json()['error']['details'][0]['issue'] == skill.json()['error']['message']
    save(desk, 'tool', 'get_budgets', {'enabled': True, 'timeoutMs': 99}, status=422)
    assert rows(desk) == before  # nothing was saved
    assert desk.client.post('/v1/config', json={'kind': 'prompt', 'key': 'no_such.vi', 'body': 'x', 'authorId': str(AUTHOR)}, headers=desk.auth).status_code == 404
    assert activate(desk, 'skill', 'no_such_skill', 1, status=404)['error']['code'] == 'NOT_FOUND'
    for malformed in ({'kind': 'widget', 'key': 'x', 'body': 'x'}, {'kind': 'prompt', 'key': 'x'}, {'kind': 'prompt', 'key': 'x', 'body': 'x', 'note': 'n' * 201}, {'kind': 'prompt', 'key': 'x', 'body': 'x', 'authorId': 'not-an-id'}):
        res = desk.client.post('/v1/config', json=malformed, headers=desk.auth)
        assert res.status_code == 422 and res.json()['error']['code'] == 'VALIDATION_ERROR', malformed


def test_activate_only_flips_which_version_is_active(desk):
    """TC-F16-58 POST /v1/config/activate rolls back to an older version, or resets to 0 (clears active), answers {activeVersion}, and checks nothing else; an unknown version is 404"""
    save(desk, 'prompt', 'generate_answer.vi', FILE + '\nBản 1.')
    save(desk, 'prompt', 'generate_answer.vi', FILE + '\nBản 2.')
    assert [(one['version'], one['active']) for one in rows(desk, key='generate_answer.vi')] == [(0, False), (1, False), (2, True)]
    assert activate(desk, 'prompt', 'generate_answer.vi', 1) == {'activeVersion': 1}
    assert [(one['version'], one['active']) for one in rows(desk, key='generate_answer.vi')] == [(0, False), (1, True), (2, False)]
    assert activate(desk, 'prompt', 'generate_answer.vi', 0) == {'activeVersion': 0}
    assert [one['active'] for one in rows(desk, key='generate_answer.vi')] == [False, False, False]  # version 0 is never active: "no active row" means the files
    assert activate(desk, 'prompt', 'generate_answer.vi', 2) == {'activeVersion': 2} and activate(desk, 'prompt', 'generate_answer.vi', 2) == {'activeVersion': 2}  # again: the same
    assert activate(desk, 'prompt', 'generate_answer.vi', 9, status=404)['error']['code'] == 'NOT_FOUND'
    assert [one['active'] for one in rows(desk, key='generate_answer.vi')] == [False, False, True]  # a refused activation changed nothing


# ---- TC-F16-60, TC-F16-61 (the agent's half): versions and the one active ----

def test_each_save_adds_a_version_and_makes_it_the_one_active_and_nothing_is_deleted(desk):
    """TC-F16-60 Each save adds a version and makes it active; one active per (kind, key) (the unique partial index refuses a second); nothing is deleted; a failed save leaves the active version as it was"""
    for n in range(1, 4):
        save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + f'\nBản {n}.')
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'enabled': False})
    save(desk, 'tool', 'get_budgets', {'enabled': True, 'timeoutMs': 7000})
    assert [(one['kind'], one['key'], one['version'], one['active']) for one in rows(desk, version={'$gt': 0})] == [
        ('prompt', 'decide.vi', 1, False), ('prompt', 'decide.vi', 2, False), ('prompt', 'decide.vi', 3, True), ('skill', 'so_du_vi', 1, True), ('tool', 'get_budgets', 1, True)]
    versions = desk.agent_db['agentConfigVersions']
    with pytest.raises(OperationFailure):  # the agent's role has no remove on it: nothing is ever deleted
        versions.delete_many({})
    with pytest.raises(DuplicateKeyError):  # the unique partial index: a second active row for one key is refused by the database
        versions.update_one({'kind': 'prompt', 'key': 'decide.vi', 'version': 2}, {'$set': {'active': True}})
    before = rows(desk)
    save(desk, 'prompt', 'generate_answer.vi', WITHOUT_F1, status=422)
    assert rows(desk, kind='prompt', key='decide.vi') == [one for one in before if one['key'] == 'decide.vi' and one['kind'] == 'prompt']


def test_a_database_that_fails_after_the_old_version_was_turned_off_puts_it_back(desk, monkeypatch):
    """TC-F16-60 A save whose second step fails leaves the active version as it was (never lose data): the old version is made active again and the half-saved one is not"""
    save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nBản 1.')
    versions = desk.agent_db['agentConfigVersions']
    real = versions.update_one
    state = {'failed': False}

    def failing(filter, update, *args, **kwargs):
        if not state['failed'] and filter.get('version') == 2 and update == {'$set': {'active': True}}:
            state['failed'] = True
            raise OperationFailure('network gone')
        return real(filter, update, *args, **kwargs)

    monkeypatch.setattr(type(versions), 'update_one', lambda self, *a, **k: failing(*a, **k) if self.name == 'agentConfigVersions' else real(*a, **k), raising=False)
    with pytest.raises(OperationFailure):
        desk.config.save('prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nBản 2.', None, AUTHOR)
    monkeypatch.undo()
    assert [(one['version'], one['active']) for one in rows(desk, key='decide.vi', version={'$gt': 0})] == [(1, True), (2, False)]


# ---- TC-F16-62: the files are version 0 ----

def test_with_an_empty_collection_everything_is_today_and_an_active_version_overrides_its_file(desk):
    """TC-F16-62 With agentConfigVersions empty (but for the version-0 rows) prompts and skills equal today's files; an active version overrides its file, and a reset puts the file back"""
    assert prompts.load('generate_answer', 'vi') == FILE and all(prompts.version(key) == 0 for key in prompts.keys())
    assert desk.app.state.deps.skills == FILES and {name: tool.timeout_ms for name, tool in desk.app.state.deps.registry.tools.items()} == {name: tool.timeout_ms for name, tool in REGISTRY.tools.items()}
    save(desk, 'prompt', 'generate_answer.vi', FILE + '\nMới.')
    assert prompts.load('generate_answer', 'vi') == FILE  # not before the reload
    assert reload(desk) is True
    assert prompts.load('generate_answer', 'vi') == (FILE + '\nMới.').strip() and prompts.version('generate_answer.vi') == 1
    assert prompts.load('generate_answer', 'en') == prompts.read_file('generate_answer.en')  # another prompt: its file
    activate(desk, 'prompt', 'generate_answer.vi', 0)
    reload(desk)
    assert prompts.load('generate_answer', 'vi') == FILE and prompts.version('generate_answer.vi') == 0


def test_on_start_the_agent_writes_a_version_zero_row_for_each_prompt_skill_and_tool_only_when_the_text_changed(desk):
    """TC-F16-62 On start the agent writes a version: 0 row, never active, for each prompt file (its text), each skill (its editable fields, the vi/en templates included) and each tool (enabled, timeoutMs), only when that text changed: a second start adds nothing, a changed text replaces the version-0 row"""
    zero = rows(desk, version=0)
    assert len(zero) == len(prompts.keys()) + len(FILES) + len(REGISTRY.tools) and not any(one['active'] for one in zero)
    by = {(one['kind'], one['key']): one for one in zero}
    assert by['prompt', 'generate_answer.vi']['body'] == FILE
    assert by['skill', 'so_du_vi']['body'] == SKILL_BODY and set(by['skill', 'so_du_vi']['body']['templates']) == {'vi', 'en'}
    assert by['tool', 'read_receipt']['body'] == {'enabled': True, 'timeoutMs': 50_000}
    assert all(one['note'] is None and one['authorId'] is None and isinstance(one['createdAt'], datetime) for one in zero)
    desk.app.state.sync()  # a second start
    assert rows(desk, version=0) == zero  # nothing added, nothing rewritten
    changed = replace(FILES['so_du_vi'], description='Mô tả mới của kỹ năng số dư.')
    desk.config.base_skills['so_du_vi'] = changed  # the YAML changed between two starts
    desk.config.write_version_zero()
    after = rows(desk, version=0)
    assert len(after) == len(zero) and {one['key']: one for one in after}['so_du_vi']['body']['description'] == 'Mô tả mới của kỹ năng số dư.'
    assert [one for one in after if one['key'] != 'so_du_vi'] == [one for one in zero if one['key'] != 'so_du_vi']
    assert not any(one['active'] for one in after)


def test_the_agent_still_starts_when_the_collection_cannot_be_written(turn_app, world, auth, caplog, monkeypatch):
    """TC-F16-62 A host that has not run agent.setup or widened the role yet still runs the service as today: the config is left out, logged by class, and a question is answered"""
    def refused(self):
        raise OperationFailure('not authorized', code=13)

    monkeypatch.setattr(ConfigStore, 'write_version_zero', refused)
    with caplog.at_level(logging.ERROR):
        app = turn_app()
    assert 'node=config error=OperationFailure' in caplog.text
    user = make_user(world)
    seed_stats(world, user)
    answer = ask(TestClient(app), auth, user, text='tháng này thu bao nhiêu')
    assert answer.status_code == 200 and answer.json()['text'] and prompts.version('decide.vi') == 0


# ---- TC-F16-63: the 60 s reload ----

def test_every_60_seconds_the_agent_compares_the_active_versions_and_reloads_only_when_the_set_differs(desk):
    """TC-F16-63 Every 60 s (fake clock) the agent reads the active rows and compares the set of (kind, key, version) with the one it loaded; unchanged → no reload; a new save, a roll back and a reset each change it"""
    reads = []
    collection = desk.config.rows

    class Spy:
        def __getattr__(self, name):
            return getattr(collection, name)

        def find(self, filter=None, projection=None, *args, **kwargs):
            reads.append((filter, projection))
            return collection.find(filter, projection, *args, **kwargs)

    desk.config.rows = Spy()
    assert desk.config.tick() is False and reads == []  # the clock has not moved: it is not time
    desk.clock.now += 59
    assert desk.config.tick() is False and reads == []
    desk.clock.now += 2  # 61 s since the start
    assert desk.config.tick() is False  # time: it reads, finds the same set, and reloads nothing
    assert reads == [({'active': True}, {'kind': 1, 'key': 1, 'version': 1})]  # a few dozen rows, no body
    assert desk.config.tick() is False and len(reads) == 1  # asked again at once: not time
    desk.config.rows = collection
    save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nBản 1.')
    assert prompts.version('decide.vi') == 0  # saving does not make it live: the reload does
    assert reload(desk) is True and prompts.version('decide.vi') == 1
    assert reload(desk) is False  # nothing changed since
    activate(desk, 'prompt', 'decide.vi', 0)  # a reset: no active row left for the key
    assert reload(desk) is True and prompts.version('decide.vi') == 0
    save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nBản 2.')
    save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nBản 3.')
    assert reload(desk) is True and prompts.version('decide.vi') == 3
    activate(desk, 'prompt', 'decide.vi', 2)  # a roll back to an older version
    assert reload(desk) is True and prompts.version('decide.vi') == 2 and prompts.load('decide', 'vi').endswith('Bản 2.')


def test_a_skill_is_embedded_again_only_when_a_field_its_embedding_is_made_of_changed(desk):
    """TC-F16-63 A skill is embedded again only when a field sync.skill_text embeds changed (labelVi, labelEn, description, examples or triggers), not for pairs, followups, a template or enabled"""
    desk.embedder.texts.clear()
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'pairs': [*SKILL_BODY['pairs'], {'entity': 'wallet', 'phrases': ['ví của tôi']}]})
    assert reload(desk) is True and desk.embedder.texts == []
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'followups': [{'vi': 'Còn ví khác?', 'en': 'Other wallets?'}, {'vi': 'Tuần này?', 'en': 'This week?'}]})
    assert reload(desk) is True and desk.embedder.texts == []
    templates = {lang: {**SKILL_BODY['templates'][lang], 'answer': SKILL_BODY['templates'][lang]['answer'] + ' (đã sửa)'} for lang in ('vi', 'en')}
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'templates': templates})
    assert reload(desk) is True and desk.embedder.texts == []
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'enabled': False})
    assert reload(desk) is True and desk.embedder.texts == []
    assert desk.app.state.deps.skills['so_du_vi'].enabled is False and desk.app.state.deps.skills['so_du_vi'].templates['vi']['answer'] == SKILL_BODY['templates']['vi']['answer']
    for field, value in (('description', 'Số dư ví, nói cách khác.'), ('examples', [*SKILL_BODY['examples'], 'ví momo đang có gì']), ('triggers', [*SKILL_BODY['triggers'], 'ví còn gì'])):
        desk.embedder.texts.clear()
        save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, field: value})
        assert reload(desk) is True and len(desk.embedder.texts) == 1, field  # this skill only, once
        assert desk.app.state.deps.skills['so_du_vi'].description in desk.embedder.texts[0] or field != 'description'
    desk.embedder.texts.clear()
    activate(desk, 'skill', 'so_du_vi', 0)  # the files again: the embedding is made again for the text that came back
    assert reload(desk) is True and len(desk.embedder.texts) == 1 and desk.app.state.deps.skills == FILES


def test_a_saved_version_that_no_longer_loads_is_skipped_and_the_file_stays(desk, caplog):
    """TC-F16-63 A saved version a later code change made invalid does not stop the reload or the service: the file is used, the class is logged, and the version is not reported as used"""
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'enabled': False})
    desk.agent_db['agentConfigVersions'].update_one({'kind': 'skill', 'key': 'so_du_vi', 'version': 1}, {'$set': {'body.followups': [{'vi': 'chỉ một'}]}})
    with caplog.at_level(logging.ERROR):
        assert reload(desk) is True
    assert desk.app.state.deps.skills['so_du_vi'] == FILES['so_du_vi'] and desk.config.version('skill', 'so_du_vi') == 0 and 'node=config error=ValueError' in caplog.text


# ---- TC-F16-64: the traces say which versions answered ----

def test_a_trace_records_the_versions_it_used_after_a_save_a_roll_back_and_a_reset(desk):
    """TC-F16-64 After a save the next trace within 60 s has configVersions {"prompt:decide.vi": 1}; after a second save and a roll back to 1 it is 1 again, after a reset 0, each with no new row written; skills and prompts never edited show 0"""
    base = prompts.load('decide', 'vi')
    n = 0

    def turn():
        nonlocal n
        n += 1
        assert ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId=f'cfg-{n}', allowLlm=True).status_code == 200
        return trace_of(desk, f'cfg-{n}')['configVersions']

    first = turn()
    assert first == {'prompt:decide.vi': 0, 'skill:so_du_vi': 0}  # never edited: 0, and each prompt and skill the request used is there
    save(desk, 'prompt', 'decide.vi', base + '\nBản 1.')
    assert turn() == first  # not live until the reload
    rows_before = desk.agent_db['agentConfigVersions'].count_documents({})
    reload(desk)
    assert turn() == {'prompt:decide.vi': 1, 'skill:so_du_vi': 0}
    save(desk, 'prompt', 'decide.vi', base + '\nBản 2.')
    reload(desk)
    assert turn()['prompt:decide.vi'] == 2
    activate(desk, 'prompt', 'decide.vi', 1)
    reload(desk)
    assert turn()['prompt:decide.vi'] == 1
    activate(desk, 'prompt', 'decide.vi', 0)
    reload(desk)
    assert turn() == first
    assert desk.agent_db['agentConfigVersions'].count_documents({}) == rows_before + 1  # one row per save: a turn and a reload write none
    desk.vllm.requests.clear()
    save(desk, 'prompt', 'decide.vi', base + '\nBản 3.')
    reload(desk)
    turn()
    assert desk.vllm.requests[0]['messages'][0]['content'] == (base + '\nBản 3.').strip()  # the model really got the edited prompt


def test_a_reload_in_the_middle_of_a_turn_does_not_relabel_what_the_turn_already_sent():
    """TC-F16-64 configVersions holds the version each prompt and the chosen skill had when they were used: a reload before the turn ends changes none of them"""
    current = {('prompt', 'decide.vi'): 1, ('skill', 'so_du_vi'): 2}
    trace = Trace('turn', 'turn-1', versions=lambda kind, key: current.get((kind, key), 0))

    class Model:
        model = 'm'

        def ask(self, task, schema, system, user, deadline, **options):
            return SimpleNamespace(raw='{}', prompt_tokens=1, completion_tokens=1, value=None)

    mark = trace.begin()
    trace.recording(Model()).ask('choose', None, prompts.load('decide', 'vi'), 'q', 0)
    trace.add_span('find_skills', 0.0, 3, {'steps': []}, {'skillCode': 'so_du_vi'}, mark)  # the skill is chosen here
    current.update({('prompt', 'decide.vi'): 5, ('skill', 'so_du_vi'): 6})  # a reload lands while the turn is still running
    row = trace.finish(state={'skillCode': 'so_du_vi'})
    assert row['configVersions'] == {'prompt:decide.vi': 1, 'skill:so_du_vi': 2}


def test_the_prompt_key_list_is_read_once():
    """TC-F16-64 prompts.keys() lists the folder once, so looking a text up on every model call (identify) reads no directory"""
    prompts.keys()
    assert prompts.keys() is prompts.keys() and 'decide.vi' in prompts.keys()
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(type(prompts.FOLDER), 'glob', lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError('the folder was listed again')))
        assert prompts.identify(prompts.read_file('decide.vi')) == ['decide.vi'] and prompts.identify('not a prompt') == []


def test_a_skill_version_and_the_receipt_prompts_are_in_configversions_too(desk):
    """TC-F16-64 The skill that answered is in configVersions with its active version, and a receipt trace lists the four receipt prompts it sent (0 until edited)"""
    save(desk, 'skill', 'thu_chi_ky', {**skill_files.editable(FILES['thu_chi_ky']), 'maxSteps': 5})  # a field the ranking does not read: the same question still finds the skill
    reload(desk)
    assert ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu', requestId='sk-1').status_code == 200
    assert trace_of(desk, 'sk-1')['configVersions'] == {'skill:thu_chi_ky': 1}  # a rules turn asks no prompt
    from test_traces import CLEAN, JPEG_B64, LINES  # the same photo and answers as TC-F16-12

    desk.vllm.script.update({'receipt': CLEAN, 'lines': {'lines': [{'label': a, 'amount': b} for a, b in LINES]}, 'transcript': {'text_lines': [f'{a} {b:,}' for a, b in LINES]}, 'numbers': {'numbers': ['100.000']}})
    body = {'userId': str(desk.user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'telegram', 'fileRef': 'AgACAgUAAxkBAAIB-photo', 'allowLlm': True, 'requestId': 'rc-1'}
    assert desk.client.post('/v1/receipt', json=body, headers=desk.auth).status_code == 200
    assert trace_of(desk, 'rc-1')['configVersions'] == {f'prompt:{name}': 0 for name in ('read_receipt', 'read_receipt_lines', 'read_receipt_numbers', 'read_receipt_transcript')}


# ---- TC-F16-65: switches and the timeout ----

def test_a_skill_turned_off_is_not_ranked_after_the_reload_and_a_tool_turned_off_is_not_run(desk):
    """TC-F16-65 A skill turned off is absent from the scored skills of new traces after the reload; a tool with enabled: false is not run; a new timeoutMs applies"""
    def scored(request_id):
        assert ask(desk.client, desk.auth, desk.user, text='momo còn bao nhiêu', requestId=request_id).status_code == 200
        find = next(span for span in trace_of(desk, request_id)['spans'] if span['node'] == 'find_skills')
        return [one['code'] for one in find['retrieval']['skills']]

    assert 'so_du_vi' in scored('on-1')
    save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'enabled': False})
    assert 'so_du_vi' in scored('on-2')  # not live yet
    reload(desk)
    assert 'so_du_vi' not in scored('off-1') and 'so_du_vi' not in [one['code'] for one in desk.agent_db['agentSkills'].find({'enabled': True})]
    activate(desk, 'skill', 'so_du_vi', 0)
    reload(desk)
    assert 'so_du_vi' in scored('on-3')

    # A tool: turned off, the skill that needs it answers without it; the span says why.
    save(desk, 'tool', 'get_period_summary', {'enabled': False})
    reload(desk)
    assert ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu', requestId='tool-1').status_code == 200
    act = next(span for span in trace_of(desk, 'tool-1')['spans'] if span['node'] == 'act')
    assert [(call['tool'], call['ok'], call['error']) for call in act['toolCalls']] == [('get_period_summary', False, 'DISABLED')] and act['status'] == 'degraded'
    assert desk.agent_db['agentTools'].find_one({'name': 'get_period_summary'})['enabled'] is False
    activate(desk, 'tool', 'get_period_summary', 0)
    reload(desk)
    assert ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu', requestId='tool-2').status_code == 200
    assert all(call['ok'] for span in trace_of(desk, 'tool-2')['spans'] for call in span.get('toolCalls', []))


def test_a_tools_new_timeout_applies_to_its_next_call(desk):
    """TC-F16-65 A new timeoutMs applies: the registry gives the handler that long, and the tool's row shows it"""
    save(desk, 'tool', 'get_budgets', {'enabled': True, 'timeoutMs': 123})
    reload(desk)
    assert desk.app.state.deps.registry.tools['get_budgets'].timeout_ms == 123 and REGISTRY.tools['get_budgets'].timeout_ms != 123
    assert desk.agent_db['agentTools'].find_one({'name': 'get_budgets'})['timeoutMs'] == 123
    activate(desk, 'tool', 'get_budgets', 0)
    reload(desk)
    assert desk.app.state.deps.registry.tools['get_budgets'].timeout_ms == REGISTRY.tools['get_budgets'].timeout_ms


def test_a_tool_that_is_off_is_not_offered_to_the_model_in_agent_mode(desk):
    """TC-F16-65 A tool turned off is not among the tools agent mode offers the model"""
    from agent import model_nodes

    skill = desk.app.state.deps.skills['hoi_tu_do']
    names = [tool.name for tool in skill.tools]
    assert set(model_nodes.closest_tools(skill, desk.app.state.deps, None, count=99)) == set(names)
    save(desk, 'tool', names[0], {'enabled': False})
    reload(desk)
    assert names[0] not in model_nodes.closest_tools(skill, desk.app.state.deps, None, count=99)


# ---- TC-F16-13, 14 (the T86 parts): setup and the role ----

def test_setup_creates_agent_config_versions_with_its_two_unique_indexes(mongo, db):
    """TC-F16-13 python -m agent.setup creates agentConfigVersions: (kind, key) unique and partial on active: true, and (kind, key, version) unique; a second run changes nothing, and it reports ten agent collections"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    found = {tuple(map(tuple, info['key'])): info for name, info in db['agentConfigVersions'].index_information().items() if name != '_id_'}
    assert set(found) == {(('kind', 1), ('key', 1)), (('kind', 1), ('key', 1), ('version', 1))}
    assert found[(('kind', 1), ('key', 1))]['unique'] is True and found[(('kind', 1), ('key', 1))]['partialFilterExpression'] == {'active': True}
    assert found[(('kind', 1), ('key', 1), ('version', 1))]['unique'] is True and 'partialFilterExpression' not in found[(('kind', 1), ('key', 1), ('version', 1))]
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0 and len(db['agentConfigVersions'].index_information()) == 3


def test_setup_reports_ten_agent_collections(mongo, capsys):
    """TC-F16-13 agent.setup reports ten agent collections with their indexes (the seven of before, turnTraces, agentHealthChecks and agentConfigVersions)"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    assert ': 10 agent collections with their indexes' in capsys.readouterr().out


def test_the_agents_role_can_find_insert_and_update_the_config_versions_and_not_remove_them(mongo, world, agent_db):
    """TC-F16-14 With the new grant the agent's role can find, insert and update agentConfigVersions (flipping active) but not remove it, index it or drop it, and still cannot change transactions or read users"""
    versions = agent_db['agentConfigVersions']
    versions.insert_one({'kind': 'prompt', 'key': 'x', 'version': 5, 'active': False})
    assert versions.update_one({'key': 'x'}, {'$set': {'active': True}}).modified_count == 1 and versions.find_one({'key': 'x'})['active'] is True
    for action in (lambda: versions.delete_one({'key': 'x'}), lambda: versions.create_index('note'), lambda: agent_db.drop_collection('agentConfigVersions'),
                   lambda: agent_db['transactions'].insert_one({'x': 1}), lambda: agent_db['users'].find_one()):
        with pytest.raises(OperationFailure) as error:
            action()
        assert error.value.code == 13
    assert {'actions': ['find', 'insert', 'update'], 'collections': ['agentConfigVersions']} in mongo.role['privileges']


# ---- TC-F16-69 (the T86 part): the logs hold none of the draft ----

def test_the_log_holds_none_of_the_draft_a_reason_or_a_prompt(desk, caplog):
    """TC-F16-69 A save, a bad save, a roll back and a reload with a sentinel in the draft: the agent's log holds the sentinel nowhere, only node, kind and error classes"""
    with caplog.at_level(logging.DEBUG):
        save(desk, 'prompt', 'decide.vi', prompts.load('decide', 'vi') + '\nSENTINEL-prompt-text')
        save(desk, 'prompt', 'generate_answer.vi', WITHOUT_F1 + 'SENTINEL-bad-draft', status=422)
        save(desk, 'skill', 'so_du_vi', {**SKILL_BODY, 'description': 'SENTINEL-skill-text', 'followups': [{'vi': 'chỉ một'}]}, status=422)
        reload(desk)
        activate(desk, 'prompt', 'decide.vi', 0)
        reload(desk)
    assert 'SENTINEL' not in caplog.text and json.dumps(SKILL_BODY['description']) not in caplog.text
