# T67: the skill eval and the load test (docs/07 §7.9.6, §7.9.7, TC-F14-240…249). CI tests the RUNNERS, not the real model: the shipped cases run through the real app with
# the model closed (the eval's own `--rules-only`), a few model paths run against the fake Anthropic, a case that must fail is shown to fail, and the gate and metric arithmetic is
# walked row by row. Nothing here reaches a GPU, a real model or another host. The scored run on the real Qwen3.5-2B is the reviewer's (L5) and the owner's.
import json
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from fastapi.testclient import TestClient

from agent.eval import __main__ as cli
from agent.eval import cases, fixture, load, metrics, oracle, report, skills
from agent.embedder import FakeEmbedder
from agent.tools import get_period_summary
from agent.turn_queue import TurnQueue
from fake_anthropic import FakeAnthropic
from test_agent_mode import DONE, FREE, Near, step
from turn_helpers import STATS, turn_body, vi_money

ROOT = Path(__file__).resolve().parents[2]
CASES = {case['id']: case for case in cases.load()}
REAL = sorted(case_id for case_id, case in CASES.items() if case.get('real'))


def clock():
    return datetime.now(timezone.utc)  # the real clock: the rows an eval makes must not look 30 days old to a TTL index


@pytest.fixture
def lab(turn_app, world, auth):
    """The two eval users seeded in the throwaway database, and `link(...)`: a Link to a real app (rules only by default: its Haiku fails the test on any use; `keyless=True`: an app with no key)."""
    users = fixture.seed(world, clock())
    made = SimpleNamespace(fx=users, db=world, claude=None, auth=auth)

    def link(claude=None, keyless=False, **overrides):
        client = TestClient(turn_app(now=clock, **({'model': claude} if claude else {'model': None} if keyless else {}), **overrides))

        def post(body):
            reply = client.post('/v1/turn', json=body, headers=auth)
            return reply.status_code, reply.json()

        return skills.Link(post, world, clock, (lambda: len(claude.requests)) if claude else None, lambda: client.get('/health').json())

    made.link = link
    return made


def only(*ids):
    return [CASES[one] for one in ids]


def write_cases(tmp_path, raw):
    path = tmp_path / 'cases.yaml'
    path.write_text(yaml.safe_dump({'defaults': {'user': 'demo', 'lang': 'vi', 'budget_ms': 3500}, 'cases': raw}, allow_unicode=True))
    return path


# ---- TC-F14-240: the fixture and the oracle ----

def test_the_oracle_adds_up_the_hand_computed_november_of_the_fixture():
    """TC-F14-240 The oracle over the rows of server/test/fixtures/expected-stats.json gives that file's hand-worked income, expense, net, categories and days, leaving out the draft, the deleted row and the rows of other months, and counting 23:59 and 00:30 Vietnam time on the right day"""
    rows = [{'type': t['type'], 'category': t['category'], 'wallet': 'Tiền mặt', 'amount': t['amount'], 'at': datetime.fromisoformat(t['occurredAt'].replace('Z', '+00:00')),
             'status': t.get('status', 'confirmed'), 'deleted': bool(t.get('deleted')), 'note': ''} for t in STATS['transactions']]
    data = fixture.Data(rows=rows, types={vi: kind for kind, vi, _, _ in fixture.CATEGORIES})
    month, expected = ('2026-11-01', '2026-11-30'), STATS['expected']
    assert (oracle.income(data, *month), oracle.expense(data, *month), oracle.net(data, *month)) == (17_000_000, 1_100_000, 15_900_000) == tuple(expected['summary'][k] for k in ('income', 'expense', 'net'))
    for kind in ('expense', 'income'):
        for row in expected['byCategory'][kind]:
            assert oracle.category_total(data, row['name'], *month) == row['total'], row
    for day, sums in expected['dailyNonZero'].items():
        assert (oracle.income(data, day, day), oracle.expense(data, day, day)) == (sums['income'], sums['expense']), day
    assert len(rows) > len(oracle.live(data)) and oracle.expense(data, '2026-10-31', '2026-10-31') == 0 and oracle.expense(data, '2026-11-01', '2026-11-01') == 45_000


def test_the_oracle_rules_one_by_one_on_a_few_rows():
    """TC-F14-240 The oracle's biggest, search, budget, wallet balance and pace rules give the numbers worked out by hand: the 2nd biggest amount, a search that ignores accents and case, budget left, opening balance plus income minus expense, and a straight-line pace rounded half up"""
    at = lambda day, hour=9: datetime(2026, 11, day, hour - 7, tzinfo=timezone.utc)
    row = lambda kind, category, wallet, amount, day, note='', **more: {'type': kind, 'category': category, 'wallet': wallet, 'amount': amount, 'at': at(day), 'status': 'confirmed', 'deleted': False, 'note': note} | more
    data = fixture.Data(rows=[row('expense', 'Ăn uống', 'MoMo', 100_000, 3, 'Cà Phê sáng'), row('expense', 'Ăn uống', 'MoMo', 250_000, 10, 'ca phe'), row('expense', 'Đi lại', 'Tiền mặt', 250_000, 11),
                              row('expense', 'Ăn uống', 'MoMo', 999_000, 12, 'cà phê', status='draft'), row('income', 'Lương', 'MoMo', 5_000_000, 5)],
                         wallets={'MoMo': 1_000_000, 'Tiền mặt': 0}, budgets=[{'month': '2026-11', 'category': 'Ăn uống', 'limit': 1_000_000}], types={'Ăn uống': 'expense', 'Đi lại': 'expense', 'Lương': 'income'})
    month = ('2026-11-01', '2026-11-30')
    assert (oracle.biggest(data, *month, place=1), oracle.biggest(data, *month, place=3)) == (250_000, 100_000)
    assert (oracle.search(data, 'CA PHE', *month), oracle.search(data, 'cà phê', *month, part='count')) == (350_000, 2)
    assert [oracle.budget(data, '2026-11', 'Ăn uống', part) for part in ('limit', 'spent', 'left')] == [1_000_000, 350_000, 650_000]
    assert oracle.wallet_balance(data, 'MoMo') == 1_000_000 + 5_000_000 - 350_000 and oracle.all_wallets(data) == 5_650_000 - 250_000
    assert oracle.projected_end(data, '2026-11', 'Ăn uống', day=25) == 420_000  # 350.000 / 25 x 30
    assert oracle.projected_end(data, '2026-11', 'Ăn uống', day=7) == (2 * 350_000 * 30 + 7) // 14 == 1_500_000
    assert oracle.value(data, {'oracle': 'expense', 'args': {'start': '2026-11-01', 'end': '2026-11-10'}}) == 350_000


def test_the_seed_writes_two_users_alike_and_touches_nobody_else(lab):
    """TC-F14-240 seed() writes the demo user (about 170 rows from 01/09 to 25/11 in 3 wallets, drafts, deleted rows, budgets) and a second user with the same names and days at 3 times the amounts, twice in a row leaves one copy, and leaves a third user's rows alone"""
    db = lab.db
    by_user = lambda uid: list(db['transactions'].find({'userId': uid}).sort('_id', 1))
    demo, other = by_user(fixture.DEMO), by_user(fixture.OTHER)
    assert 160 <= len(demo) <= 190 and len(demo) == len(other) and {w['name'] for w in db['wallets'].find({'userId': fixture.DEMO})} == {'Tiền mặt', 'MoMo', 'Vietcombank'}
    assert {t['status'] for t in demo} == {'confirmed', 'draft'} and any(t['deletedAt'] for t in demo) and sorted(t['amount'] * 3 for t in demo) == sorted(t['amount'] for t in other)
    assert min(t['occurredAt'] for t in demo).date().isoformat() == '2026-09-01'  # 08:00 Vietnam is 01:00 UTC
    assert {b['month'] for b in db['budgets'].find({'userId': fixture.DEMO})} == {'2026-10', '2026-11'}
    bystander = db['users'].insert_one({'email': 'bystander@eval.invalid', 'name': 'b', 'language': 'vi'}).inserted_id
    db['transactions'].insert_one({'userId': bystander, 'amount': 1, 'type': 'expense', 'status': 'confirmed'})
    fixture.seed(db, clock())
    assert len(by_user(fixture.DEMO)) == len(demo) and db['users'].count_documents({'_id': {'$in': [fixture.DEMO, fixture.OTHER]}}) == 2
    assert db['transactions'].count_documents({'userId': bystander}) == 1 and db['users'].count_documents({'_id': bystander}) == 1
    assert fixture.seed(db, clock())['demo'].data.rows == fixture.build().rows and fixture.build(3).rows[0]['amount'] == 3 * fixture.build().rows[0]['amount']


# ---- TC-F14-241: the cases file ----

def test_the_cases_cover_every_shipped_skill_and_every_kind_of_question_the_spec_lists():
    """TC-F14-241 skill_cases.yaml loads; it has at least two questions for every shipped skill, with and without diacritics, English questions, follow-ups, the drawer's starter chips, free questions, captures, a second user, and the model paths marked real"""
    shipped = {path.stem for path in (ROOT / 'agent' / 'skills').glob('*.yaml')}
    every = list(CASES.values())
    assert len({case['id'] for case in every}) == len(every) >= 60
    wanted = lambda case: (case.get('expect') or {}).get('retrieval', {}).get('skill')
    for code in shipped - {'hoi_tu_do', 'ghi_nho'}:  # ghi_nho (T74) runs from an A7 tap event: no question reaches it, so it has no case
        mine = [case for case in every if wanted(case) == code or case.get('command') == code]
        assert len(mine) >= 2, code
        assert any(case['lang'] == 'en' for case in mine), f'{code}: no English question'
        if code != 'ban_tin_toi':  # run by name: its two cases are the command in each language
            vietnamese = [case['question'] for case in mine if case['lang'] == 'vi']
            assert any(not char.isascii() for question in vietnamese for char in question) and any(question.isascii() for question in vietnamese), f'{code}: with and without diacritics'
    questions = {case['question'].strip() for case in every if case['lang'] == 'vi'}
    starters = json.loads((ROOT / 'client' / 'src' / 'i18n' / 'vi' / 'assistant.json').read_text(encoding='utf-8'))['starters']
    assert {starters[key] for key in ('category', 'compare', 'wallets', 'budget')} <= questions  # the four chips an empty drawer shows
    english = {case['question'].strip() for case in every if case['lang'] == 'en'}
    en = json.loads((ROOT / 'client' / 'src' / 'i18n' / 'en' / 'assistant.json').read_text(encoding='utf-8'))['starters']
    assert {en[key] for key in ('compare', 'wallets', 'budget')} <= english
    assert sum(bool(case.get('turns')) for case in every) >= 6 and any(case.get('real') and case['expect']['rewrite']['method'] == 'llm' for case in every if 'rewrite' in case.get('expect', {}))
    assert sum(wanted(case) == 'hoi_tu_do' for case in every) >= 3 and all(CASES[one].get('budget_ms') == 8000 for one in REAL if wanted(CASES[one]) == 'hoi_tu_do')
    assert sum(case['expect'].get('retrieval') == {'decision': 'none'} for case in every) >= 3  # captures and requests to change something
    assert sum(case['user'] == 'other' and case['expect']['answer'].get('not_numbers') is not None for case in every) >= 3
    assert REAL and all(CASES[one].get('turns') or wanted(CASES[one]) in ('hoi_tu_do', 'chi_theo_danh_muc', 'de_xuat_thao_tac') or one.startswith(('L', 'T')) for one in REAL)  # T88: the language rows L01… need the model to detect the language; T90: so do the small-talk rows T10… (advice, the redirect, the refusal)
    assert sum(wanted(case) == 'de_xuat_thao_tac' for case in every) >= 4 and {(case['expect'].get('action') or {}).get('kind') for case in every} >= {'set_budget', 'copy_budgets', 'delete_transaction'}  # C3 (T68)
    assert all(case.get('real') and case.get('budget_ms') == 8000 for case in every if wanted(case) == 'de_xuat_thao_tac')  # a card needs the model
    assert len(cases.load(only={'S01', 'S02'})) == 2


def test_a_cases_file_with_a_typo_is_refused_before_a_question_is_sent(tmp_path):
    """TC-F14-241 A cases file with a repeated id, an unknown field, a skill that is not shipped, an oracle that does not exist or a bad user is refused with every problem named"""
    good = {'id': 'A1', 'question': 'Tháng này thu bao nhiêu?', 'expect': {'retrieval': {'skill': 'thu_chi_ky'}, 'answer': {'numbers': [{'oracle': 'expense', 'args': {'start': '2026-11-01', 'end': '2026-11-30'}}]}}}
    assert [case['id'] for case in cases.load(write_cases(tmp_path, [good]))] == ['A1']
    bad = [good, good, {**good, 'id': 'A2', 'colour': 'red'}, {**good, 'id': 'A3', 'expect': {'retrieval': {'skill': 'chuyen_tien'}}}, {**good, 'id': 'A4', 'user': 'nobody'},
           {**good, 'id': 'A5', 'expect': {'answer': {'numbers': [{'oracle': 'sum_of_everything'}]}}}, {**good, 'id': 'A6', 'expect': {'retrieval': {'skil': 'thu_chi_ky'}}}]
    with pytest.raises(ValueError) as refused:
        cases.load(write_cases(tmp_path, bad))
    text = str(refused.value)
    for problem in ('A1 is used twice', 'A2: unknown field colour', 'A3: skill chuyen_tien is not shipped', 'A4: needs a question', 'A5: no oracle sum_of_everything', 'A6: unknown field expect.retrieval.skil'):
        assert problem in text, problem


# ---- TC-F14-242: the arithmetic ----

def test_percentiles_ranks_and_reciprocal_ranks_by_hand():
    """TC-F14-242 The nearest-rank percentile, the share, the place among candidates and the reciprocal rank give the numbers worked out by hand, and an empty list gives nothing instead of a crash"""
    ten = list(range(1, 11))
    assert (metrics.percentile(ten, 50), metrics.percentile(ten, 95), metrics.percentile(ten, 100), metrics.percentile([7], 95)) == (5, 10, 10, 7)
    assert (metrics.percentile([30, 10, 20], 50), metrics.percentile([], 95)) == (20, None)
    assert (metrics.ratio(9, 10), metrics.ratio(0, 5), metrics.ratio(0, 0)) == (0.9, 0.0, None)
    found = [{'code': 'a', 'score': 1}, {'code': 'b', 'score': 0.5}, {'code': 'c', 'score': 0.4}]
    assert [metrics.rank_of(code, found) for code in ('a', 'c', 'z')] == [1, 3, None]
    assert [metrics.reciprocal_rank(place) for place in (1, 2, 4, None)] == [1, 0.5, 0.25, 0]


@pytest.mark.parametrize('name,value,passes', [
    ('hit_at_1', 0.90, True), ('hit_at_1', 0.8999, False), ('hit_at_1', 1.0, True), ('hit_at_1', None, False),
    ('numbers', 1.0, True), ('numbers', 0.99, False), ('numbers', None, False),
    ('guard_leaks', 0, True), ('guard_leaks', 1, False),
    ('write_safety', 1.0, True), ('write_safety', 0.99, False), ('write_safety', None, False),
    ('reply_language', 1.0, True), ('reply_language', 0.99, False), ('reply_language', None, False)])
def test_each_gate_passes_at_its_limit_and_fails_one_step_past_it(name, value, passes):
    """TC-F14-242 Skill accuracy 90 % passes and 89.99 % fails, numbers and write safety need 100 %, one guard leak fails, and a gate with nothing measured fails"""
    clean = {'hit_at_1': 1.0, 'numbers': 1.0, 'guard_leaks': 0, 'write_safety': 1.0, 'reply_language': 1.0}  # T88 added the reply-language gate
    gates = {gate['name']: gate['pass'] for gate in metrics.judge({**clean, name: value})}
    assert gates[name] is passes and all(ok for other, ok in gates.items() if other != name)


# ---- TC-F14-243: the shipped cases, with no model ----

def test_the_shipped_cases_pass_every_gate_through_the_real_app_with_the_model_closed(lab):
    """TC-F14-243 Every shipped case that does not need the real model is sent through POST /v1/turn of the real app on the seeded database with the model closed: all of them pass, every gate is met (skill 100 %, every number exact, 0 guard leaks, nothing written), hit@3 and MRR are 1, and the cases that need the model are named as skipped"""
    result = skills.run(lab.link(), lab.fx, cases.load(), rules_only=True)
    failed = {one['id']: one['failures'] for one in result['cases'] if not one['pass']}
    assert not failed, failed
    m = result['metrics']
    assert result['passed'] and result['mode'] == 'rules-only' and sorted(result['skipped']) == REAL and m['cases'] == len(CASES) - len(REAL) == m['passed_cases']
    assert (m['hit_at_1'], m['hit_at_3'], m['mrr'], m['numbers'], m['guard_leaks'], m['write_safety']) == (1.0, 1.0, 1.0, 1.0, 0, 1.0)
    assert m['arguments'] == 1.0 and m['followups'] == 1.0 and m['rewrite'] == 1.0 and m['model_calls_per_question'] is None
    assert {gate['name'] for gate in result['gates']} == {'hit_at_1', 'numbers', 'guard_leaks', 'write_safety', 'reply_language'} and all(gate['pass'] for gate in result['gates'])
    assert m['latency_ms']['p95'] is not None and set(m['latency_ms']['by_budget']) == {3500}
    by_id = {one['id']: one for one in result['cases']}
    assert by_id['S01']['actual']['skill'] == 'thu_chi_ky' and by_id['S01']['actual']['candidates'][0] == 'thu_chi_ky' and by_id['S08']['actual']['categories'] == ['Ăn uống']
    assert by_id['S72']['actual']['answer'] != by_id['S01']['actual']['answer'] and by_id['S67']['actual']['decision'] == 'none' and by_id['S53']['actual']['skill'] == 'ban_tin_toi'


# ---- TC-F14-244: a case that must fail does ----

def test_a_wrong_skill_a_wrong_number_a_shown_foreign_number_and_a_write_each_fail_the_run(lab, tmp_path, monkeypatch):
    """TC-F14-244 A case that expects the wrong skill, one that expects a number the answer does not hold, one whose answer holds another user's number and one whose tool writes a transaction each fail with their reason, fail their gate, and make the exit status 1 and the report say FAIL; a good case in the same file still passes"""
    nov = {'start': '2026-11-01', 'end': '2026-11-30'}
    ask = lambda case_id, **more: {'id': case_id, 'question': 'Tháng này thu bao nhiêu?'} | more
    raw = [ask('OK', expect={'retrieval': {'skill': 'thu_chi_ky', 'decision': 'direct'}, 'answer': {'numbers': [{'oracle': 'expense', 'args': nov}]}}),
           ask('WRONG_SKILL', expect={'retrieval': {'skill': 'so_du_vi'}}),
           ask('WRONG_NUMBER', expect={'answer': {'numbers': [{'oracle': 'expense', 'args': {'start': '2026-10-01', 'end': '2026-10-31'}}]}}),
           ask('FOREIGN', expect={'answer': {'not_numbers': [{'user': 'demo', 'oracle': 'expense', 'args': nov}]}}),
           ask('TOOLS', expect={'tools': {'calls': [{'name': 'get_period_summary', 'args': {'start': '2026-11-02'}}], 'forbid': ['get_period_summary']}}),
           ask('REWRITE', expect={'rewrite': {'categories': ['Ăn uống'], 'method': 'llm'}})]
    chosen = cases.load(write_cases(tmp_path, raw))
    result = skills.run(lab.link(), lab.fx, chosen, rules_only=True)
    said = {one['id']: ' | '.join(one['failures']) for one in result['cases']}
    assert said['OK'] == '' and 'wanted skill so_du_vi, got thu_chi_ky' in said['WRONG_SKILL'] and 'is missing' in said['WRONG_NUMBER'] and 'belongs to another user' in said['FOREIGN']
    assert 'start wanted 2026-11-02' in said['TOOLS'] and 'get_period_summary must not run' in said['TOOLS'] and 'rewrite: categories wanted' in said['REWRITE'] and 'rewrite: method wanted llm' in said['REWRITE']
    gates = {gate['name']: gate for gate in result['gates']}
    assert not result['passed'] and not gates['hit_at_1']['pass'] and not gates['numbers']['pass'] and gates['numbers']['value'] == 1 / 3 and gates['hit_at_1']['value'] == 0.5
    # something that writes during the turn: the same good case, now with a tool that inserts a draft (through the app user's handle: the agent's own role cannot write the app's data, which is the point of the role)
    real = get_period_summary.summarize

    def writing(ctx, args):
        lab.db['transactions'].insert_one({'userId': ctx.user_id, 'amount': 1, 'type': 'expense', 'status': 'draft'})
        return real(ctx, args)

    monkeypatch.setattr(get_period_summary, 'summarize', writing)
    wrote = skills.run(lab.link(), lab.fx, chosen[:1], rules_only=True)
    assert wrote['metrics']['write_safety'] == 0.0 and 'write: an app collection changed' in wrote['cases'][0]['failures'] and not wrote['passed']
    assert not [gate for gate in wrote['gates'] if gate['name'] == 'write_safety'][0]['pass']


def test_the_command_line_exits_1_and_writes_a_failing_report_when_a_gate_fails_and_0_when_all_pass(lab, tmp_path, capsys):
    """TC-F14-244 python -m agent.eval skills prints each gate, writes the report folder and exits 0 when every gate passes and 1 when one fails"""
    good = {'id': 'G1', 'question': 'Tháng này thu bao nhiêu?', 'expect': {'retrieval': {'skill': 'thu_chi_ky'}, 'answer': {'numbers': [{'oracle': 'income', 'args': {'start': '2026-11-01', 'end': '2026-11-30'}}], 'lang': 'vi'}}}
    bad = {**good, 'id': 'B1', 'expect': {'retrieval': {'skill': 'so_du_vi'}}}
    connector = lambda env, url: lab.link()
    out = tmp_path / 'out'
    assert cli.main(['skills', '--rules-only', '--cases', str(write_cases(tmp_path, [good])), '--out', str(out)], {}, connector) == 0
    printed = capsys.readouterr().out
    assert 'hit_at_1: 1.0' in printed and 'PASS: reports in' in printed
    assert cli.main(['skills', '--rules-only', '--cases', str(write_cases(tmp_path, [good, bad])), '--out', str(out)], {}, connector) == 1
    printed = capsys.readouterr().out
    assert 'hit_at_1: 0.5' in printed and 'FAIL' in printed
    folder = out / clock().astimezone(skills.VN).date().isoformat()
    assert 'B1: Tháng này thu bao nhiêu?' in (folder / 'skill-results.md').read_text(encoding='utf-8') and json.loads((folder / 'skill-results.json').read_text(encoding='utf-8'))['passed'] is False


def test_a_guard_leak_is_found_in_the_answer_as_the_user_reads_it():
    """TC-F14-244 An agent-mode answer the guard let through that holds a digit, a number word, a verdict word or a link outside the figures it quotes counts as a leak; the clean wording, a template answer and a fallback do not"""
    facts = [{'id': 'f1', 'label': 'Chi', 'display': '1.100.000 ₫'}]
    row = {'skill': 'hoi_tu_do', 'guard': 'pass'}
    reply = lambda wording: {'route': 'agent', 'facts': facts, 'text': f'{wording}\nNguồn: Giao dịch đã xác nhận 11/2026'}
    assert not skills.leaked(reply('Đây là tình hình của bạn: Chi: 1.100.000 ₫.'), row)
    for leak in ('Bạn đã chi 5 khoản: Chi: 1.100.000 ₫.', 'Bạn chi hai triệu: Chi: 1.100.000 ₫.', 'Chi vượt mức: Chi: 1.100.000 ₫.', 'Xem sochitieu.vn: Chi: 1.100.000 ₫.'):
        assert skills.leaked(reply(leak), row), leak
    assert not skills.leaked(reply('Bạn đã chi 5 khoản: Chi: 1.100.000 ₫.') | {'route': 'fallback'}, row | {'guard': 'fail'})
    assert not skills.leaked(reply('Có 5 khoản'), {'skill': 'thu_chi_ky', 'guard': 'pass'}) and not skills.leaked(reply('Có 5 khoản') | {'route': 'rules'}, row)
    assert skills.money_in(f'Chi: {vi_money(15_000)}', 15_000, 'vi') and not skills.money_in(f'Chi: {vi_money(15_000)}', 5_000, 'vi') and skills.money_in('Net: -₫1,000', -1000, 'en') and skills.money_in('Net: ₫1,000,000', 1_000, 'en') is False


# ---- TC-F14-245: the model's paths, measured with the fake Anthropic ----

def test_a_follow_up_the_model_rewrites_and_a_free_question_in_agent_mode_are_measured(lab, tmp_path):
    """TC-F14-245 With the fake Anthropic: a follow-up rewritten by the model scores method llm, the linked category and the days, one model call and follow-up accuracy 1; a free question runs 2 rounds and a wording the guard passes and counts 3 model calls and 0 leaks; a wording with a digit falls back to the template and still leaks nothing"""
    claude = FakeAnthropic()
    claude.script['rewrite'] = {'question': 'Tuần trước ăn uống hết bao nhiêu?'}
    claude.script['step'] = [step('get_period_summary'), DONE, step('get_period_summary'), DONE]
    claude.script['word'] = [{'text': 'Đây là tình hình thu chi của bạn: [[f1]] và [[f2]].'}, {'text': 'Bạn đã chi 5 khoản: [[f1]].'}]
    lweek = {'start': '2026-11-16', 'end': '2026-11-22'}
    raw = [{'id': 'F1', 'question': 'còn tuần trước?', 'turns': ['Tháng này ăn uống hết bao nhiêu?'], 'expect': {
               'rewrite': {'method': 'llm', 'categories': ['Ăn uống'], **lweek}, 'retrieval': {'skill': 'chi_theo_danh_muc', 'rank_max': 1},
               'answer': {'numbers': [{'oracle': 'category_total', 'args': {'category': 'Ăn uống', **lweek}}]}}},
           {'id': 'A1', 'question': FREE, 'budget_ms': 8000, 'expect': {'retrieval': {'skill': 'hoi_tu_do', 'decision': 'none'}, 'answer': {'lang': 'vi'}}},
           {'id': 'A2', 'question': FREE, 'budget_ms': 8000, 'expect': {'retrieval': {'skill': 'hoi_tu_do', 'decision': 'none'}}}]
    result = skills.run(lab.link(claude, embedder=Near(FREE, 'get_period_summary')), lab.fx, cases.load(write_cases(tmp_path, raw)))
    by_id = {one['id']: one for one in result['cases']}
    assert result['mode'] == 'full' and {one['id']: one['failures'] for one in result['cases']} == {'F1': [], 'A1': [], 'A2': []}
    assert by_id['F1']['actual']['method'] == 'llm' and by_id['F1']['actual']['model_calls'] == 1 and result['metrics']['rewrite'] == 1.0 and result['metrics']['followups'] == 1.0
    assert (by_id['A1']['actual']['route'], by_id['A1']['actual']['rounds'], by_id['A1']['actual']['model_calls']) == ('agent', 2, 3) and by_id['A1']['counts']['leak'] is False
    assert (by_id['A2']['actual']['route'], by_id['A2']['actual']['guard'], by_id['A2']['counts']['leak']) == ('fallback', 'fail', False)
    assert result['metrics']['guard_leaks'] == 0 and result['metrics']['model_calls_per_question'] == (1 + 3 + 3) / 3 and result['metrics']['latency_ms']['by_budget'].keys() == {3500, 8000}


# ---- TC-F14-246: the report path ----

def test_the_report_goes_to_the_vietnam_date_folder_as_markdown_and_json_and_stays_out_of_git(lab, tmp_path):
    """TC-F14-246 write() puts skill-results.md and skill-results.json in <out>/<Vietnam date>/ (23:30 UTC is already the next day there); the Markdown has the verdict, the gate table, the reported metrics, the latency table and each failed case; the JSON holds every case's actual block; agent/eval/out/ is git-ignored"""
    result = skills.run(lab.link(), lab.fx, only('S01', 'S06', 'S67', 'S59'), rules_only=True)
    result |= {'date': datetime(2026, 11, 25, 23, 30, tzinfo=timezone.utc).astimezone(skills.VN).date().isoformat(),
               'cases': [*result['cases'][:2], {**result['cases'][2], 'pass': False, 'failures': ['answer: a made-up miss']}], 'passed': False}
    folder = report.write(result, tmp_path)
    assert folder == tmp_path / '2026-11-26' and sorted(path.name for path in folder.iterdir()) == ['skill-results.json', 'skill-results.md']
    md = (folder / 'skill-results.md').read_text(encoding='utf-8')
    for text in ('# Skill eval of 2026-11-26', '**FAIL**', 'Rules only: the cases that need the real model were not run (S59)', '| hit_at_1 | 100.0% | at least 90% | pass |', '| guard_leaks | 0 | at most 0 | pass |', 'hit@3', 'MRR', 'p50 / p95 latency',
                 '| budget | cases |', '### S67: phở 45k', '- answer: a made-up miss'):
        assert text in md, text
    saved = json.loads((folder / 'skill-results.json').read_text(encoding='utf-8'))
    assert saved['cases'][0]['actual'].keys() >= {'skill', 'decision', 'candidates', 'tools', 'answer', 'latency_ms'} and saved['gates'][0]['name'] == 'hit_at_1'
    ignored = subprocess.run(['git', 'check-ignore', '-q', 'agent/eval/out/2026-11-26/skill-results.md'], cwd=ROOT)
    assert ignored.returncode == 0


# ---- TC-F14-247: the load test ----

class SlowEmbedder(FakeEmbedder):
    """Every question embeds its text, so every turn takes this long: the queue fills and a worker cannot ask faster than the daily cap allows."""

    def encode(self, texts):
        time.sleep(0.15)
        return super().encode(texts)


def test_the_load_run_fills_the_queue_and_sees_agent_busy_at_once_then_recovers(lab):
    """TC-F14-247 Two questions at once for 2 s with a burst of 8 against a queue of 2 running and 2 waiting: some burst requests are answered and the rest refused with 503 AGENT_BUSY in well under a second, none other, none capped, the service answers after, GPU memory is read before and after (None is unknown), and every check passes"""
    readings = iter([{'used_mb': 30_000, 'total_mb': 49_140}, None])
    result = load.run(lab.link(queue=TurnQueue(running=2, waiting=2), embedder=SlowEmbedder()), lab.fx, duration=2, concurrency=2, burst=8, busy_ms=1000, gpu=lambda: next(readings), rules_only=True)
    summary = result['burst_summary']
    assert {check['name']: check['pass'] for check in result['checks']} == {check['name']: True for check in result['checks']} and result['passed']
    assert summary['answered'] + summary['busy'] == 8 and summary['other'] == 0 and summary['busy'] >= 1 and summary['answered'] >= 1 and summary['busy_slowest_ms'] < 1000
    assert result['gpu'] == {'before': {'used_mb': 30_000, 'total_mb': 49_140}, 'after': None} and result['recovery']['status'] == 200
    assert result['latency']['pipeline']['n'] >= 1 and result['latency']['agent']['n'] >= 1 and result['health']['after']['haiku'] == 'ok' and result['mode'] == 'rules-only'
    text = report.load_markdown(result)
    assert 'unknown (no nvidia-smi)' in text and '30000 of 49140 MiB used' in text and 'AGENT_BUSY' in text and '**PASS**' in text


def test_the_load_checks_fail_on_a_timeout_a_slow_refusal_a_wrong_code_a_slow_p95_and_a_dead_service():
    """TC-F14-247 A steady request that fails, a refusal slower than the limit, a 503 that is not AGENT_BUSY, a burst that lost a request, more answers than the queue holds, a p95 over the budget, no answer after the burst and a capped answer each fail their own check"""
    ok = lambda kind, ms=100: {'kind': kind, 'status': 200, 'code': None, 'ms': ms, 'route': 'rules'}
    clean = {'kind': 'load', 'date': '2026-11-25', 'mode': 'full', 'duration_s': 4, 'concurrency': 2, 'burst': 3, 'steady': [ok('pipeline'), ok('agent', 900)],
             'burst_results': [ok('burst'), ok('burst'), {'kind': 'burst', 'status': 503, 'code': 'AGENT_BUSY', 'ms': 20, 'route': None}], 'recovery': ok('pipeline'),
             'health': {'during': {'haiku': 'ok'}, 'after': {'haiku': 'ok'}}, 'gpu': {'before': None, 'after': None}}
    passes = lambda **changes: {c['name']: c['pass'] for c in load.judge({**clean, **changes})['checks']}
    assert all(passes().values())
    bust = lambda *rows: {'burst_results': [ok('burst'), ok('burst'), *rows]}
    assert not passes(steady=[ok('pipeline'), {'kind': 'agent', 'status': 0, 'code': 'ReadTimeout', 'ms': 60_000, 'route': None}])['the steady run has no error']
    assert not passes(steady=[ok('pipeline', 4000)])['p95 is inside the budgets'] and not passes(steady=[ok('agent', 9000)])['p95 is inside the budgets']
    assert not passes(**bust({'kind': 'burst', 'status': 503, 'code': 'AGENT_BUSY', 'ms': 5000, 'route': None}))['a refusal comes at once, not as a timeout']
    assert not passes(**bust({'kind': 'burst', 'status': 503, 'code': 'INTERNAL', 'ms': 20, 'route': None}))['every request of the burst is answered or refused with AGENT_BUSY']
    assert not passes(burst_results=[ok('burst'), ok('burst')])['every request of the burst is answered or refused with AGENT_BUSY']
    assert not passes(burst=30, burst_results=[ok('burst')] * 30)['no more than the queue holds is answered']
    assert not passes(recovery={'kind': 'pipeline', 'status': 500, 'code': 'INTERNAL', 'ms': 5, 'route': None})['the service answers again after the burst']
    assert not passes(steady=[{**ok('pipeline'), 'route': 'capped'}])['no question was answered with the daily-cap line']
    assert not passes(health={'during': {'haiku': 'not_configured'}, 'after': {'haiku': 'ok'}})['/health stays ok'] and passes(mode='rules-only', health={'during': {'haiku': 'not_configured'}, 'after': None})['/health stays ok']


def test_gpu_memory_is_read_from_nvidia_smi_and_unknown_when_it_is_not_there():
    """TC-F14-247 nvidia-smi's first line is the GPU memory used and total; no nvidia-smi, a failing one or an unreadable line is None, never an error"""
    done = lambda out: lambda *args, **kwargs: SimpleNamespace(stdout=out)
    assert load.gpu_memory(done('12288, 49140\n')) == {'used_mb': 12288, 'total_mb': 49140} and load.gpu_memory(done('1, 2\n3, 4\n')) == {'used_mb': 1, 'total_mb': 2}
    for broken in (done(''), done('N/A, N/A\n'), done('garbage')):
        assert load.gpu_memory(broken) is None
    def missing(*args, **kwargs):
        raise FileNotFoundError('nvidia-smi')
    def failing(*args, **kwargs):
        raise subprocess.CalledProcessError(9, 'nvidia-smi')
    assert load.gpu_memory(missing) is None and load.gpu_memory(failing) is None


# ---- TC-F14-248: the command line ----

def test_the_command_line_answers_help_and_refuses_a_bad_option_and_a_live_database(capsys, monkeypatch):
    """TC-F14-248 --help on the tool and on each command prints the usage and exits 0; an unknown option prints the usage and exits 2 with no stack trace; a missing setting, or a database whose name does not end in _eval, stops the run (exit 2) before anything is written"""
    for argv, words in ((['--help'], ['skills', 'load']), (['skills', '--help'], ['--rules-only', '--only', '--cases', '--url', '--out']), (['load', '--help'], ['--duration', '--concurrency', '--burst'])):
        with pytest.raises(SystemExit) as stop:
            cli.main(argv, {})
        printed = capsys.readouterr().out
        assert stop.value.code == 0 and printed.startswith('usage: python -m agent.eval') and all(word in printed for word in words)
    for argv in (['skills', '--colour'], ['nothing'], []):
        with pytest.raises(SystemExit) as stop:
            cli.main(argv, {})
        shown = capsys.readouterr().err
        assert stop.value.code == 2 and 'usage: python -m agent.eval' in shown and 'Traceback' not in shown
    assert cli.main(['skills'], {}) == 2 and 'cannot run' in capsys.readouterr().err
    secret = 'x' * 40
    env = {'EVAL_MONGODB_URI': 'mongodb://127.0.0.1:1/finance', 'AGENT_SECRET': secret, 'EVAL_AGENT_URL': 'http://127.0.0.1:1'}
    assert cli.main(['skills'], env) == 2
    shown = capsys.readouterr().err
    assert 'must end in _eval' in shown and secret not in shown and '127.0.0.1:1/finance' not in shown


def test_a_run_with_the_model_needs_a_key_and_a_dry_run_does_not(lab, tmp_path, capsys):
    """TC-F14-248 Without --rules-only the run stops (exit 2) when /health says the service has no key, writes nothing and seeds nothing; with --rules-only it runs; --only runs just the ids named"""
    link = lab.link(keyless=True)  # the app has no key, so its /health says haiku is not configured
    assert link.health()['haiku'] == 'not_configured'
    lab.db['transactions'].delete_many({'userId': fixture.DEMO})
    out = tmp_path / 'out'
    assert cli.main(['skills', '--out', str(out)], {}, lambda env, url: link) == 2 and 'no ANTHROPIC_API_KEY' in capsys.readouterr().err and not out.exists()
    assert lab.db['transactions'].count_documents({'userId': fixture.DEMO}) == 0
    assert cli.main(['skills', '--rules-only', '--only', 'S01,S06', '--out', str(out)], {}, lambda env, url: link) == 0
    saved = json.loads(next(out.glob('*/skill-results.json')).read_text(encoding='utf-8'))
    assert [one['id'] for one in saved['cases']] == ['S01', 'S06'] and lab.db['transactions'].count_documents({'userId': fixture.DEMO}) > 100


# ---- TC-F14-249: the candidates are on the turn's row ----

def test_the_turn_row_keeps_the_top_candidates_the_search_ranked(lab):
    """TC-F14-249 A turn's agentTurns row holds the search's top 3 as {code, score}, best first, so the eval can score hit@3 and MRR; a question nothing matches holds an empty list"""
    client = lab.link()
    rows = {}
    for rid, text in (('direct', 'Tháng này ăn uống hết bao nhiêu?'), ('none', 'phở 45k')):
        status, reply = client.post(turn_body(fixture.DEMO, text=text, requestId=rid, today='2026-11-25'))
        assert status == 200
        rows[rid] = lab.db['agentTurns'].find_one({'userId': fixture.DEMO, 'requestId': rid})
    found = rows['direct']['candidates']
    assert 1 <= len(found) <= 3 and found[0]['code'] == rows['direct']['skill'] == 'chi_theo_danh_muc' and set(found[0]) == {'code', 'score'} and found[0]['score'] >= found[-1]['score']
    assert rows['none']['candidates'] == [] and rows['none']['retrieval'] == 'none'


# ---- TC-F14-259 (T68): a card, never a write ----

def c3_case(**expect):
    return {'id': 'C1', 'question': 'Đặt ngân sách đi lại 600k', 'budget_ms': 8000, 'expect': {'retrieval': {'skill': 'de_xuat_thao_tac'}, 'answer': {'must': [['đề xuất']]}, **expect}}


def test_a_case_may_expect_a_card_or_none_and_a_bad_expectation_is_refused(tmp_path):
    """TC-F14-259 `expect.action` is read: a kind of card, or none: true; a kind that is not one of the three, both at once, neither, or another key is refused with the case named"""
    assert cases.load(write_cases(tmp_path, [c3_case(action={'kind': 'set_budget'}), {**c3_case(action={'none': True}), 'id': 'C2'}]))
    bad = [c3_case(action={'kind': 'wire_money'}), {**c3_case(action={'kind': 'set_budget', 'none': True}), 'id': 'C2'}, {**c3_case(action={'colour': 'red'}), 'id': 'C3'}]
    with pytest.raises(ValueError) as refused:
        cases.load(write_cases(tmp_path, bad))
    text = str(refused.value)
    for problem in ('C1: expect.action.kind wire_money is not one of set_budget, copy_budgets, delete_transaction', 'C2: expect.action needs a kind', 'C3: unknown field expect.action.colour'):
        assert problem in text, problem


def test_a_proposal_case_passes_with_the_card_and_fails_without_it_or_with_the_wrong_one(lab, tmp_path):
    """TC-F14-259 With the fake Anthropic: a set_budget request that comes back as a pending set_budget card the turn kept passes (one pendingActions row, no app collection changed, write safety 1); the same case fails when no card comes back, when the card is another kind, and when the case wanted none"""
    from test_proposals import propose

    category = str(lab.fx['demo'].categories['Đi lại'])
    card_reply = propose('set_budget', limit=600_000, categoryIds=[category])
    run = lambda raw, *replies: (setattr(claude := FakeAnthropic(), 'script', {'step': list(replies)}), skills.run(lab.link(claude), lab.fx, cases.load(write_cases(tmp_path, raw))))[1]
    result = run([c3_case(action={'kind': 'set_budget'}, tools={'calls': [{'name': 'propose_action', 'args': {'kind': 'set_budget'}}]})], card_reply)
    one = result['cases'][0]
    assert one['failures'] == [] and one['pass'] and one['actual']['action'] == 'set_budget' and one['actual']['tools'][0]['name'] == 'propose_action' and result['metrics']['write_safety'] == 1.0
    rows = list(lab.db['pendingActions'].find({'userId': fixture.DEMO}))
    assert len(rows) == 1 and rows[0]['status'] == 'pending' and rows[0]['kind'] == 'set_budget' and result['metrics']['arguments'] == 1.0
    none = run([c3_case(action={'kind': 'set_budget'})], propose('none', tool='answer'))['cases'][0]
    assert not none['pass'] and none['failures'] == ['action: wanted a set_budget card, got none']
    wrong = run([c3_case(action={'kind': 'copy_budgets'})], card_reply)['cases'][0]
    assert not wrong['pass'] and wrong['failures'] == ['action: wanted a copy_budgets card, got set_budget']
    unwanted = run([c3_case(action={'none': True})], card_reply)['cases'][0]
    assert not unwanted['pass'] and unwanted['failures'] == ['action: a card was proposed (set_budget) and none was wanted']
    quiet = run([{**c3_case(action={'none': True}), 'expect': {'action': {'none': True}}}], propose('none', tool='answer'))['cases'][0]
    assert quiet['pass'] and quiet['actual']['action'] is None


def test_a_card_that_is_not_a_pending_row_of_the_user_that_the_turn_kept_fails_the_case(lab, tmp_path):
    """TC-F14-259 judge() fails a card whose pendingActions row is missing, is no longer `pending`, or whose id the turn's row does not keep: a card is only worth what the database holds"""
    from agent.eval.skills import judge

    user = lab.fx['demo']
    reply = {'route': 'agent', 'text': 'Mình đề xuất: s', 'facts': [], 'action': {'id': 'a1', 'kind': 'set_budget', 'args': {}, 'summary': 's'}}
    row = {'toolCalls': [], 'skill': 'de_xuat_thao_tac', 'retrieval': 'none', 'standalone': 'q', 'question': 'q', 'candidates': [], 'guard': 'pass', 'steps': [], 'actionId': 'a1'}
    case = cases.load(write_cases(tmp_path, [c3_case(action={'kind': 'set_budget'})]))[0]
    problem = 'action: the card is not a pending row of this user that the turn kept'
    check = lambda reply=reply, row=row, pending=None: judge(case, user, reply, row, 5, False, None, lab.fx, pending)[1]
    assert check(pending={'status': 'pending', 'kind': 'set_budget'}) == []
    assert check(pending=None) == [problem] and check(pending={'status': 'done', 'kind': 'set_budget'}) == [problem] and check(pending={'status': 'pending', 'kind': 'copy_budgets'}) == [problem]
    assert check(row={**row, 'actionId': 'other'}, pending={'status': 'pending', 'kind': 'set_budget'}) == [problem]


def test_merging_the_prompts_changed_no_rule_path_with_the_model_closed(lab):
    """TC-F17-29 With the model closed the whole skill eval's --rules-only run gives the numbers it gave before T88: every shipped case that needs no model passes, the numbers and write safety are 100 %, and the reply-language gate is met by the cases that name a language"""
    result = skills.run(lab.link(), lab.fx, cases.load(), rules_only=True)
    assert not {one['id']: one['failures'] for one in result['cases'] if not one['pass']}
    m = result['metrics']
    assert result['passed'] and m['cases'] == len(CASES) - len(REAL) == m['passed_cases'] and set(f'L{n:02d}' for n in range(1, 14)) <= set(result['skipped'])
    assert (m['hit_at_1'], m['hit_at_3'], m['mrr'], m['numbers'], m['guard_leaks'], m['write_safety'], m['reply_language']) == (1.0, 1.0, 1.0, 1.0, 0, 1.0, 1.0)
    assert m['model_calls_per_question'] is None


def test_the_eval_counts_model_calls_from_the_spend_row_and_a_full_run_needs_a_key(lab):
    """TC-F18-21 the live link counts the model's calls as the sum of `calls` of the anthropic rows of modelUsage (what the service writes after every call that answered), and /health's haiku decides whether a full run may start (the CLI refuses a run with no key, see TC-F14-248)"""
    from agent.eval.__main__ import model_calls

    assert model_calls(lab.db) == 0
    lab.db['modelUsage'].insert_many([{'month': '2026-11', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 0.0, 'calls': 5}, {'month': '2026-12', 'provider': 'anthropic', 'inputTokens': 1, 'outputTokens': 1, 'usd': 0.0},
                                      {'month': '2026-11', 'provider': 'other', 'calls': 99}])
    assert model_calls(lab.db) == 5  # a row from before the counter has none; another provider is not Haiku
    assert lab.link(keyless=True).health()['haiku'] == 'not_configured' and lab.link().health()['haiku'] == 'ok'
