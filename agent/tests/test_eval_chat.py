# T108: the conversation eval (docs/07 §7.9.6 "Conversation eval", TC-F14-320…326). CI runs every scenario that needs no model through the real app (rules only, its Haiku fails
# the test on any use), checks the gates and compares the metrics with agent/eval/chat_baseline.json: a drop fails the push. The context metrics are checked by hand on small rows
# first, and a chat that must fail (an invented figure, a fetch miss, a regression against a doctored baseline) is shown to fail.
import json
import os
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from fastapi.testclient import TestClient

from agent import usage
from agent.eval import __main__ as cli
from agent.eval import chat, fixture, oracle, report, skills
from agent.money import money
from fake_anthropic import FakeAnthropic

ROOT = Path(__file__).resolve().parents[2]
NOV = {'start': '2026-11-01', 'end': '2026-11-30'}


def clock():
    return datetime.now(timezone.utc)


@pytest.fixture
def lab(turn_app, world, auth):
    users = fixture.seed(world, clock())
    client = TestClient(turn_app(now=clock))

    def post(body):
        reply = client.post('/v1/turn', json=body, headers=auth)
        return reply.status_code, reply.json()

    return skills.Link(post, world, clock, health=lambda: client.get('/health').json()), users


def write_scenarios(tmp_path, scenarios, name='chat.yaml'):
    path = tmp_path / name
    path.write_text(yaml.safe_dump({'defaults': {'user': 'demo', 'lang': 'vi', 'channel': 'web'}, 'scenarios': scenarios}, allow_unicode=True), encoding='utf-8')
    return path


# ---- TC-F14-320: what counts as a money figure ----

def test_figures_reads_money_the_way_the_app_writes_it_and_nothing_else():
    """TC-F14-320 figures() reads money as money() writes it in both languages, minus signs and the budget, pace and unusual lines included; a date, a year, a day, a count or a percentage is never money"""
    assert chat.figures('Thu 17.000.000 ₫, chi -1.100.000 ₫, ₫1,100,000, -₫5,000') == [17_000_000, -1_100_000, 1_100_000, -5_000]
    for amount in (0, 5, 999, 1_000, -45_000, 10**13, -(10**13)):
        assert chat.figures(f"a {money(amount, 'vi')} b") == [amount] and chat.figures(f"a {money(amount, 'en')} b") == [amount]
    # the budget, pace and unusual displays of the tools (get_budgets.status, get_budget_pace.sentence, find_unusual)
    assert chat.figures('còn 35.000 ₫ (đã chi 215.000 ₫ / 250.000 ₫, 86%)') == [35_000, 215_000, 250_000]
    assert chat.figures('₫35,000 left (spent ₫215,000 of ₫250,000, 86%)') == [35_000, 215_000, 250_000]
    assert chat.figures('vượt 1.035.000 ₫ (đã chi 1.285.000 ₫ / 250.000 ₫, 514%)') == [1_035_000, 1_285_000, 250_000]
    assert chat.figures('còn 900.000 ₫ cho 6 ngày → tối đa 150.000 ₫/ngày; theo nhịp này cuối tháng ≈ 8.520.000 ₫, vượt khoảng 29/11') == [900_000, 150_000, 8_520_000]
    assert chat.figures('₫900,000 left for 6 days → at most ₫150,000 a day; at this pace the month ends at about ₫8,520,000, over around Nov 29') == [900_000, 150_000, 8_520_000]
    assert chat.figures('450.000 ₫, gấp 2,5 lần mức thường ngày 45.000 ₫') == [450_000, 45_000]
    # never money: a date, a year, a day, a count or a percentage, even right before an amount
    assert chat.figures('Tháng 11/2026 có 25 ngày, 3 giao dịch, 25.11.2026, 2026, 86%, 12,5 %, top 3, 1,234 rows') == []
    assert chat.figures('Top 3 ₫1,000 · Nov 25 ₫45,000 · 2026 ₫5') == [1_000, 45_000, 5]
    assert chat.figures('3 khoản: 45.000 ₫; ngày 25 1.000 ₫') == [45_000, 1_000]
    assert chat.figures('') == [] and chat.figures(None) == []


# ---- TC-F14-321: the context metrics of one turn, the summary and the per-node cost ----

def test_context_metrics_count_an_invented_figure_and_an_unused_fact():
    """TC-F14-321 faithfulness misses a figure no tool returned; recall finds the oracle number in the raw results; precision and the tool ratio count the extra call; utilization counts the money facts quoted"""
    user = SimpleNamespace(data=fixture.build())
    month = {'oracle': 'expense', 'args': NOV}
    spent = oracle.value(user.data, month)
    trace = {'spans': [{'node': 'act', 'output': {'results': {'get_period_summary': {'expense': spent, 'income': 1}}}, 'toolCalls': [{'tool': 'get_period_summary'}, {'tool': 'list_drafts'}]}],
             'promptTokens': 0}
    reply = {'text': f"Chi {money(spent, 'vi')}, còn 999.999 ₫", 'facts': [{'display': money(spent, 'vi')}, {'display': '1 ₫'}]}
    found, read, misses = chat.context(trace, reply, 'tháng này chi bao nhiêu', user, {'answer': {'numbers': [month]}, 'tools': {'calls': [{'name': 'get_period_summary'}]}}, 'vi')
    assert found['faithfulness'] == [1, 2] and misses[0].startswith('faithfulness: 999999')
    assert found['context_recall'] == [1, 1] and found['answer_recall'] == [1, 1]
    assert found['context_precision'] == [1, 2] and found['tool_ratio'] == [2, 1] and found['utilization'] == [1, 2]
    assert read['rows'] == 0 and read['facts'] == 2 and read['bytes'] > 0
    # the user's own amount ("45k") is not invented; a turn with no plan and no figures measures nothing (0 over 0), never a 0 % score
    found, _, misses = chat.context({'spans': []}, {'text': 'Ghi 45.000 ₫?', 'facts': []}, 'phở 45k', user, {}, 'vi')
    assert found['faithfulness'] == [1, 1] and not misses and found['context_precision'] == [0, 0] and found['tool_ratio'] == [0, 0] and found['context_recall'] == [0, 0]
    # the user's amount is read as the app reads it ("45 nghìn" is 45.000 ₫); a draft or card amount the turn made up is not fetched just because the reply carries it
    found, _, misses = chat.context({'spans': []}, {'text': 'Ghi 45.000 ₫?', 'facts': []}, 'phở 45 nghìn', user, {}, 'vi')
    assert found['faithfulness'] == [1, 1] and not misses
    made_up = {'text': 'Ghi 450.000 ₫?', 'facts': [], 'action': {'id': 'x', 'amount': 450000}, 'card': {'amount': 450000}}
    found, _, misses = chat.context({'spans': []}, made_up, 'phở 45 nghìn', user, {}, 'vi')
    assert found['faithfulness'] == [0, 1] and misses == ['faithfulness: 450000 is in the answer but in no tool result']


def test_a_metric_with_nothing_measured_is_none_and_an_unanswered_turn_counts_as_a_miss():
    """TC-F14-321 summarize() gives None, not 0, for a metric no turn measured; a turn the service did not answer fails turn accuracy and pass@1 but adds nothing to the context metrics"""
    nothing = {key: [0, 0] for key in ('faithfulness', 'context_recall', 'answer_recall', 'context_precision', 'utilization', 'tool_ratio')}
    read = dict.fromkeys(chat.READ, 0)
    good = {'say': 'a', 'pass': True, 'failures': [], 'latency_ms': 10, 'counts': {'hit': None, 'write': True, 'lang': True, 'numbers': [0, 0], 'leak': False}, 'context': nothing,
            'read': read, 'nodes': []}
    down = {'say': 'b', 'pass': False, 'failures': ['http 503: AGENT_BUSY'], 'latency_ms': 5, 'counts': None, 'context': None, 'read': None}
    found = chat.summarize([{'id': 'A', 'attempt': 0, 'known': None, 'pass': True, 'turns': [good]}, {'id': 'B', 'attempt': 0, 'known': None, 'pass': False, 'turns': [down]}], 1)
    assert all(found[key] is None for key in nothing) and found['hit_at_1'] is None
    assert found['turn_accuracy'] == 0.5 and found['pass_1'] == 0.5 and found['pass_k'] == 0.5 and found['write_safety'] == 1.0 and found['cost_usd'] == 0
    assert found['unanswered'] == 1 and found['numbers'] is None and found['guard_leaks'] == 0


def test_per_node_rows_take_the_spans_own_cost_and_price_the_rest():
    """TC-F14-321 nodes_of() gives each span's ms, model calls (and how many failed) and tokens, with the span's own costUsd when it has one and usage.cost's price otherwise; per_node() adds them up per node in run order"""
    trace = {'model': 'claude-haiku-5-5', 'spans': [
        {'node': 'ingress', 'ms': 3},
        {'node': 'act', 'ms': 40, 'prompt': [{'promptTokens': 1000, 'completionTokens': 100}, {'promptTokens': 500, 'completionTokens': 50}]},
        {'node': 'generate_answer', 'ms': 20, 'prompt': [{'promptTokens': 200, 'completionTokens': 80}], 'costUsd': 0.5},
        {'node': 'guard_output', 'ms': 1, 'costUsd': None},
        {'node': 'decide', 'ms': 45, 'prompt': [{'schema': 'Choice', 'error': 'ModelFailed: status 401 authentication_error', 'ms': 45}]}]}
    rows = chat.nodes_of(trace)
    assert [row['node'] for row in rows] == ['ingress', 'act', 'generate_answer', 'guard_output', 'decide']
    assert rows[1] == {'node': 'act', 'ms': 40, 'calls': 2, 'errors': 0, 'prompt': 1500, 'completion': 150, 'usd': usage.cost('claude-haiku-5-5', 1500, 150)}
    assert rows[4]['calls'] == 1 and rows[4]['errors'] == 1 and rows[4]['usd'] == 0
    assert rows[2]['usd'] == 0.5 and rows[0]['usd'] == 0 and rows[3]['usd'] == 0
    nodes = chat.per_node([{'nodes': rows}, {'nodes': rows}])
    assert list(nodes) == ['ingress', 'act', 'generate_answer', 'guard_output', 'decide'] and nodes['act']['runs'] == 2 and nodes['act']['model_calls'] == 4
    assert nodes['decide']['model_errors'] == 2 and nodes['act']['model_errors'] == 0
    assert nodes['act']['prompt_tokens'] == 3000 and nodes['generate_answer']['cost_usd'] == 1.0 and nodes['act']['p95_ms'] == 40


# ---- TC-F14-322: the scenario file ----

def test_a_scenario_file_with_a_typo_is_refused_before_anything_is_sent(tmp_path):
    """TC-F14-322 an unknown field, a missing skill case, a repeated id, a scenario without turns, a turn with nothing to say and an unknown oracle and an unknown channel each stop the load, every problem named; --only with an id the file does not have is refused too"""
    path = write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01', 'oops': 1}]}, {'id': 'A', 'colour': 'red', 'turns': [{'case': 'S999'}]}, {'id': 'B', 'turns': []},
                                      {'id': 'C', 'turns': [{'expect': {'answer': {'numbers': [{'oracle': 'nope', 'args': {}}]}}}]}, {'id': 'D', 'channel': 'fax', 'turns': [{'case': 'S01'}]}])
    with pytest.raises(ValueError) as refused:
        chat.load(path)
    said = str(refused.value)
    assert all(part in said for part in ('unknown field oops', 'no skill case S999', 'A is used twice', 'A: unknown field colour', 'B: needs turns', 'C/1: needs a question', 'no oracle nope', 'D: channel must be one of web')), said
    good = write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}]}], 'good.yaml')
    assert [one['id'] for one in chat.load(good)[0]] == ['A']
    with pytest.raises(ValueError, match='no scenario X9'):
        chat.load(good, {'A', 'X9'})


def test_the_shipped_scenarios_cover_what_the_card_lists():
    """TC-F14-322 chat_cases.yaml loads; it has at least 12 rules-only chats (both users, both languages, Telegram, a capture mid-chat) and 6 that need the model; a case turn takes its skill case's question, language and expect"""
    scenarios, sha = chat.load()
    rules = [one for one in scenarios if not one.get('real')]
    assert len(rules) >= 12 and len([one for one in scenarios if one.get('real')]) >= 6 and len(sha) == 64
    assert {one['user'] for one in rules} == {'demo', 'other'} and {one['lang'] for one in rules} == {'vi', 'en'} and 'telegram' in {one['channel'] for one in rules}
    first = scenarios[0]['turns'][0]
    assert first['say'] == 'Tháng này thu bao nhiêu?' and first['lang'] == 'vi' and first['expect']['retrieval']['skill'] == 'thu_chi_ky'


def test_the_dataset_hash_changes_with_a_skill_case_a_chat_turn_takes(monkeypatch):
    """TC-F14-322 the sha covers the scenarios as sent, the turns taken from skill_cases.yaml included: S01 asked another way makes another dataset (not comparable with the baseline), and --only does not change it"""
    _, sha = chat.load()
    assert chat.load(only={'C01'})[1] == sha
    real = chat.skill_cases.load
    monkeypatch.setattr(chat.skill_cases, 'load', lambda *a, **kw: [{**one, 'question': 'Tháng này thu được bao nhiêu?'} if one['id'] == 'S01' else one for one in real(*a, **kw)])
    scenarios, changed = chat.load()
    assert scenarios[0]['turns'][0]['say'] == 'Tháng này thu được bao nhiêu?' and changed != sha


# ---- TC-F14-323: the comparison with an earlier run ----

def test_compare_flags_a_drop_and_growth_and_refuses_another_file_mode_k_or_subset():
    """TC-F14-323 a share that went down, context read, cost or tool ratio grown past 10 % and a metric that is now missing are regressions; latency, per-node rows and counts are shown, not judged; another scenario file, mode, k or --only does not compare"""
    base = {'sha': 'x', 'mode': 'rules-only', 'k': 1, 'metrics': {'faithfulness': 1.0, 'pass_k': 1.0, 'context_recall': 1.0, 'tool_ratio': 1.0, 'cost_usd': 0.10,
                                                                    'read': {'rows': {'mean': 10}, 'bytes': {'mean': 100}}, 'latency_ms': {'p50': 5}, 'nodes': {'act': {'p50_ms': 1}}, 'turns': 41}}
    now = {'sha': 'x', 'mode': 'rules-only', 'k': 1, 'metrics': {'faithfulness': 0.9, 'pass_k': 1.0, 'context_recall': None, 'tool_ratio': 1.2, 'cost_usd': 0.105,
                                                                   'read': {'rows': {'mean': 12}, 'bytes': {'mean': 110}}, 'latency_ms': {'p50': 500}, 'nodes': {'act': {'p50_ms': 900}}, 'turns': 3}}
    diff = chat.compare(base, now)
    assert diff['comparable'] and {row['metric'] for row in diff['regressions']} == {'faithfulness', 'context_recall', 'tool_ratio', 'read.rows.mean'}
    shown = {row['metric']: row for row in diff['rows']}
    assert all(shown[key]['before'] != shown[key]['after'] and not shown[key]['worse'] for key in ('latency_ms.p50', 'nodes.act.p50_ms', 'turns')) and not shown['cost_usd']['worse']
    assert chat.compare(base, base)['regressions'] == []
    for change in ({'sha': 'y'}, {'mode': 'full'}, {'k': 3}, {'only': ['C01']}):
        assert not chat.compare(base, {**now, **change})['comparable']


# ---- TC-F14-324: the shipped chats through the real app ----

def test_the_shipped_chats_pass_every_gate_and_no_metric_drops_against_the_baseline(lab):
    """TC-F14-324 every rules-only scenario passes turn by turn, faithfulness, write safety and reply language are 100 %, and no metric is worse than chat_baseline.json; the report lands in test-results/chat-eval/ (CI's artifact)"""
    link, users = lab
    scenarios, sha = chat.load()
    result = chat.run(link, users, scenarios, rules_only=True, sha=sha)
    if os.environ.get('CHAT_EVAL_WRITE_BASELINE') == '1':  # a deliberate change: write the new baseline in the same PR
        chat.BASELINE.write_text(json.dumps(chat.baseline(result), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    diff = result['diff'] = chat.compare(json.loads(chat.BASELINE.read_text(encoding='utf-8')), result)
    folder = report.write(result, ROOT / 'test-results' / 'chat-eval')  # the full report beside the JUnit file: what each chat read, per node, why a turn failed, and the diff
    assert 'Against the baseline' in (folder / 'chat-results.md').read_text(encoding='utf-8') and (folder / 'chat-results.json').exists()
    failed = [(one['id'], turn['say'], turn['failures']) for one in result['runs'] for turn in one['turns'] if not turn['pass'] and not one['known']]
    assert not failed, failed
    assert result['passed'], [gate for gate in result['gates'] if not gate['pass']]
    assert result['skipped'] == [one['id'] for one in scenarios if one.get('real')] and result['metrics']['scenarios'] >= 12
    assert diff['comparable'], 'chat_cases.yaml changed: python -m agent.eval chat --rules-only --write-baseline, in the same PR'
    assert not diff['regressions'], diff['regressions']


# ---- TC-F14-325: a chat that must fail does ----

def test_an_invented_figure_fails_the_turn_and_the_faithfulness_gate(lab, tmp_path):
    """TC-F14-325 the same chat passes as the app answers it, and fails when a figure no tool returned is put into an answer: the turn names the figure, faithfulness drops below 100 % and its gate and the run fail"""
    link, users = lab
    scenarios, sha = chat.load(write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}, {'case': 'S08'}]}]))
    honest = chat.run(link, users, scenarios, rules_only=True, sha=sha)
    assert honest['passed'] and honest['metrics']['faithfulness'] == 1.0

    def inventing(body):
        status, reply = link.post(body)
        if body['text'] == 'Tháng này ăn uống hết bao nhiêu?':
            reply['text'] = 'Khoảng 123.456.789 ₫. ' + reply['text']
        return status, reply

    result = chat.run(replace(link, post=inventing), users, scenarios, rules_only=True, sha=sha)
    first, second = result['runs'][0]['turns']
    assert first['pass'] and not second['pass'] and 'faithfulness: 123456789 is in the answer but in no tool result' in second['failures']
    gates = {gate['name']: gate for gate in result['gates']}
    assert not result['passed'] and not gates['faithfulness']['pass'] and 0 < gates['faithfulness']['value'] < 1 and not gates['pass_k']['pass']
    assert gates['write_safety']['pass'] and gates['reply_language']['pass']


def test_a_fetch_miss_fails_the_turn_and_lowers_context_recall(lab, tmp_path):
    """TC-F14-325 a turn that expects a number the tools of its answer never fetch (a wallet question expected to give the food total) fails, names the number as never fetched, scores context and answer recall 0 for it, and the rules-only pass^k gate fails"""
    link, users = lab
    food = {'oracle': 'category_total', 'args': {'category': 'Ăn uống', **NOV}}
    wanted = oracle.value(users['demo'].data, food)
    scenarios, sha = chat.load(write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}, {'say': 'Ví momo còn bao nhiêu?', 'expect': {'answer': {'numbers': [food]}}}]}]))
    result = chat.run(link, users, scenarios, rules_only=True, sha=sha)
    first, second = result['runs'][0]['turns']
    assert first['pass'] and not second['pass'] and f'context: the tools never fetched {wanted}' in second['notes']
    assert second['context']['context_recall'] == [0, 1] and second['context']['answer_recall'] == [0, 1]
    assert result['metrics']['context_recall'] < 1 and result['metrics']['answer_recall'] < 1 and result['metrics']['pass_k'] == 0.0
    assert not result['passed'] and not {gate['name']: gate for gate in result['gates']}['pass_k']['pass']


# ---- TC-F14-326: the command line ----

def test_the_chat_command_answers_help_and_refuses_bad_options(capsys, tmp_path):
    """TC-F14-326 `chat --help` prints the usage with every option and exits 0; --k 0, an unknown option, --write-baseline outside a whole rules-only k 1 run of the shipped file or with --baseline, and a --baseline file that is not there or is JSON without metrics (an array, a string, a dict with no metrics) stop with exit 2, the usage or the reason, and no stack trace, before anything is sent"""
    with pytest.raises(SystemExit) as stop:
        cli.main(['chat', '--help'], {})
    printed = capsys.readouterr().out
    assert stop.value.code == 0 and printed.startswith('usage: python -m agent.eval chat')
    assert all(word in printed for word in ('--cases', '--only', '--k', '--baseline', '--write-baseline', '--rules-only', '--url', '--out'))
    for argv in (['chat', '--k', '0'], ['chat', '--k', 'two'], ['chat', '--colour']):
        with pytest.raises(SystemExit) as stop:
            cli.main(argv, {})
        shown = capsys.readouterr().err
        assert stop.value.code == 2 and 'usage: python -m agent.eval' in shown and 'Traceback' not in shown
    for argv in (['chat', '--write-baseline'], ['chat', '--rules-only', '--write-baseline', '--only', 'C01'], ['chat', '--rules-only', '--write-baseline', '--k', '3'],
                 ['chat', '--rules-only', '--write-baseline', '--cases', str(write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}]}]))],
                 ['chat', '--rules-only', '--write-baseline', '--baseline', str(chat.BASELINE)]):
        assert cli.main(argv, {}) == 2 and '--write-baseline is for the shipped chat_cases.yaml' in capsys.readouterr().err
    sent = []
    assert cli.main(['chat', '--rules-only', '--baseline', str(tmp_path / 'none.json')], {}, lambda env, url: sent.append(url)) == 2
    assert 'cannot run' in capsys.readouterr().err and sent == []
    for content in ('[]', '"x"', json.dumps({k: v for k, v in json.loads(chat.BASELINE.read_text(encoding='utf-8')).items() if k != 'metrics'})):  # valid JSON of the wrong shape
        (tmp_path / 'bad.json').write_text(content, encoding='utf-8')
        assert cli.main(['chat', '--rules-only', '--baseline', str(tmp_path / 'bad.json')], {}, lambda env, url: sent.append(url)) == 2
        shown = capsys.readouterr().err
        assert 'cannot run' in shown and 'no metrics' in shown and 'Traceback' not in shown and sent == []


def test_the_chat_command_exits_1_on_a_regression_against_a_doctored_baseline_and_0_against_its_own(lab, tmp_path, capsys):
    """TC-F14-326 `chat --rules-only --only C01` writes chat-results.{md,json} and exits 0; the same run against that report exits 0, against the report with its context read halved exits 1 and prints the regression, and against a report of another scenario file exits 1 as not comparable"""
    link, _ = lab
    connector = lambda env, url: link
    out = tmp_path / 'out'
    assert cli.main(['chat', '--rules-only', '--only', 'C01', '--out', str(out)], {}, connector) == 0
    assert 'PASS: reports in' in capsys.readouterr().out
    saved = next(out.glob('*/chat-results.json'))
    first = json.loads(saved.read_text(encoding='utf-8'))
    assert [one['id'] for one in first['runs']] == ['C01'] and first['only'] == ['C01'] and 'Conversation eval' in saved.with_suffix('.md').read_text(encoding='utf-8')
    own = tmp_path / 'own.json'
    own.write_text(json.dumps(first), encoding='utf-8')
    assert cli.main(['chat', '--rules-only', '--only', 'C01', '--baseline', str(own), '--out', str(out)], {}, connector) == 0
    capsys.readouterr()
    doctored = json.loads(own.read_text(encoding='utf-8'))
    doctored['metrics']['read']['rows']['mean'] /= 2
    (tmp_path / 'doctored.json').write_text(json.dumps(doctored), encoding='utf-8')
    assert cli.main(['chat', '--rules-only', '--only', 'C01', '--baseline', str(tmp_path / 'doctored.json'), '--out', str(out)], {}, connector) == 1
    printed = capsys.readouterr().out
    assert 'regression: read.rows.mean' in printed and 'FAIL' in printed
    (tmp_path / 'other.json').write_text(json.dumps({**first, 'sha': 'another file'}), encoding='utf-8')
    assert cli.main(['chat', '--rules-only', '--only', 'C01', '--baseline', str(tmp_path / 'other.json'), '--out', str(out)], {}, connector) == 1
    assert 'not comparable' in capsys.readouterr().out


def test_a_whole_rules_only_run_with_k_3_and_a_write_baseline_run_compare_with_nothing(lab, tmp_path, capsys, monkeypatch):
    """TC-F14-326 a whole rules-only run of the shipped file with --k 3 (the dry run of the model command) is not compared with the k 1 baseline and exits 0; --write-baseline writes the new baseline and exits 0 even when the old one is of another dataset, printing neither 'not comparable' nor a regression; a baseline it cannot write is reported as not written and exits 1"""
    link, _ = lab
    connector = lambda env, url: link
    real = chat.load
    monkeypatch.setattr(chat, 'load', lambda path=chat.CASES, only=None: (lambda found: ([one for one in found[0] if one['id'] == 'C01'], found[1]))(real(path, only)))  # one chat, to keep it short
    old = tmp_path / 'chat_baseline.json'
    old.write_text(json.dumps({**json.loads(chat.BASELINE.read_text(encoding='utf-8')), 'sha': 'old file'}), encoding='utf-8')
    monkeypatch.setattr(chat, 'BASELINE', old)
    assert cli.main(['chat', '--rules-only', '--k', '3', '--out', str(tmp_path / 'out')], {}, connector) == 0
    printed = capsys.readouterr().out
    assert 'not comparable' not in printed and 'PASS' in printed
    assert cli.main(['chat', '--rules-only', '--write-baseline', '--out', str(tmp_path / 'out')], {}, connector) == 0
    printed = capsys.readouterr().out
    written = json.loads(old.read_text(encoding='utf-8'))
    assert f'baseline written to {old}' in printed and 'not comparable' not in printed and 'regression' not in printed and 'PASS' in printed
    assert written['sha'] == real()[1] and written['k'] == 1 and written['only'] is None and written['metrics']['scenarios'] == 1
    monkeypatch.setattr(chat, 'BASELINE', tmp_path / 'not-there' / 'chat_baseline.json')  # a file it cannot write (a read-only image): said, exit 1, no traceback
    assert cli.main(['chat', '--rules-only', '--write-baseline', '--out', str(tmp_path / 'out')], {}, connector) == 1
    printed = capsys.readouterr().out
    assert 'baseline NOT written: cannot write it' in printed and 'FAIL' in printed


def test_a_model_run_whose_model_calls_fail_does_not_pass(turn_app, world, auth, tmp_path):
    """TC-F14-325 a run with the model (not --rules-only) passes with a Haiku that answers (its tokens counted per node), and fails the model_errors gate when Haiku refuses the key (401 on every call), the report's gate row giving the count of failed calls, not a percentage: numbers the model never made are not a model run"""
    users = fixture.seed(world, clock())
    scenarios, sha = chat.load(write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}]}]))

    def run_with(fake):
        client = TestClient(turn_app(now=clock, model=fake))
        post = lambda body: (lambda reply: (reply.status_code, reply.json()))(client.post('/v1/turn', json=body, headers=auth))
        return chat.run(skills.Link(post, world, clock), users, scenarios, sha=sha)

    answering = run_with(FakeAnthropic())
    gates = {gate['name']: gate for gate in answering['gates']}
    assert answering['passed'] and gates['model_errors']['value'] == 0 and 'pass_k' not in gates
    assert answering['metrics']['nodes']['detect_language']['model_calls'] >= 1 and answering['metrics']['nodes']['detect_language']['prompt_tokens'] > 0
    assert '| model_errors | 0 | at most 0 | pass |' in report.chat_markdown(answering).splitlines()  # a count, not a share
    refused = FakeAnthropic()
    refused.fail = '401'
    failed = run_with(refused)
    gates = {gate['name']: gate for gate in failed['gates']}
    assert not failed['passed'] and not gates['model_errors']['pass'] and gates['model_errors']['value'] >= 1 and failed['metrics']['model_errors'] >= 1
    assert f"| model_errors | {gates['model_errors']['value']} | at most 0 | **FAIL** |" in report.chat_markdown(failed).splitlines()


def test_a_model_run_whose_turns_fail_does_not_pass(turn_app, world, auth, tmp_path):
    """TC-F14-325 a run with the model whose first answer drops the figures it was asked for and whose second turn gets HTTP 500 fails: the numbers gate and the unanswered gate fail, so a
    full run cannot pass on the turns it happened to answer (faithfulness, write safety and language only count answered turns)"""
    users = fixture.seed(world, clock())
    scenarios, sha = chat.load(write_scenarios(tmp_path, [{'id': 'A', 'turns': [{'case': 'S01'}, {'case': 'S08'}]}]))
    client = TestClient(turn_app(now=clock, model=FakeAnthropic()))

    def post(body):
        if body['text'] == scenarios[0]['turns'][1]['say']:
            return 500, {'error': {'code': 'INTERNAL'}}
        reply = client.post('/v1/turn', json=body, headers=auth)
        out = reply.json()
        out['text'], out['facts'] = chat.FIGURE.sub('', out['text']), []
        return reply.status_code, out

    result = chat.run(skills.Link(post, world, clock), users, scenarios, sha=sha)
    gates = {gate['name']: gate for gate in result['gates']}
    assert result['metrics']['pass_1'] == 0.0 and not result['passed']
    assert gates['unanswered']['value'] == 1 and not gates['unanswered']['pass'] and not gates['numbers']['pass']
    assert gates['model_errors']['pass'] and gates['guard_leaks']['pass'] and gates['write_safety']['pass']
    assert '| unanswered | 1 | at most 0 | **FAIL** |' in report.chat_markdown(result).splitlines()
