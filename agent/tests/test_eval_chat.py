# The conversation eval (docs/07 §7.9.6 "Conversation eval"). CI runs every scenario that needs no model through the real app (rules only, its Haiku fails the test on any use),
# checks the gates and compares the metrics with agent/eval/chat_baseline.json: a drop fails the push. The context metrics are checked by hand on small rows first.
import json
import os
from pathlib import Path
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
import yaml
from fastapi.testclient import TestClient

from agent.eval import chat, fixture, oracle, report, skills
from agent.money import money

ROOT = Path(__file__).resolve().parents[2]


def clock():
    return datetime.now(timezone.utc)


@pytest.fixture
def lab(turn_app, world, auth):
    users = fixture.seed(world, clock())
    client = TestClient(turn_app(now=clock))

    def post(body):
        reply = client.post('/v1/turn', json=body, headers=auth)
        return reply.status_code, reply.json()

    return skills.Link(post, world, clock), users


def test_figures_reads_money_the_way_the_app_writes_it_and_nothing_else():
    """Vietnamese and English money, signs included; a year, a day or a count is not money"""
    assert chat.figures('Thu 17.000.000 ₫, chi -1.100.000 ₫, ₫1,100,000, -₫5,000') == [17_000_000, -1_100_000, 1_100_000, -5_000]
    assert chat.figures('Tháng 11/2026 có 25 ngày và 3 giao dịch') == []


def test_context_metrics_count_an_invented_figure_and_an_unused_fact():
    """faithfulness misses a figure no tool returned; recall finds the oracle number in the raw results; precision and the tool ratio count the extra call; utilization counts the money facts quoted"""
    user = SimpleNamespace(data=fixture.build())
    month = {'oracle': 'expense', 'args': {'start': '2026-11-01', 'end': '2026-11-30'}}
    spent = oracle.value(user.data, month)
    trace = {'spans': [{'node': 'act', 'output': {'results': {'get_period_summary': {'expense': spent, 'income': 1}}}, 'toolCalls': [{'tool': 'get_period_summary'}, {'tool': 'list_drafts'}]}],
             'promptTokens': 0}
    reply = {'text': f"Chi {money(spent, 'vi')}, còn 999.999 ₫", 'facts': [{'display': money(spent, 'vi')}, {'display': '1 ₫'}]}
    found, read, misses = chat.context(trace, reply, 'tháng này chi bao nhiêu', user, {'answer': {'numbers': [month]}, 'tools': {'calls': [{'name': 'get_period_summary'}]}}, 'vi')
    assert found['faithfulness'] == [1, 2] and misses[0].startswith('faithfulness: 999999')
    assert found['context_recall'] == [1, 1] and found['answer_recall'] == [1, 1]
    assert found['context_precision'] == [1, 2] and found['tool_ratio'] == [2, 1] and found['utilization'] == [1, 2]
    assert read['rows'] == 0 and read['facts'] == 2 and read['bytes'] > 0


def test_a_scenario_file_with_a_typo_is_refused_before_anything_is_sent(tmp_path):
    """an unknown field, a missing skill case, a repeated id and a scenario without turns each stop the load"""
    path = tmp_path / 'chat.yaml'
    path.write_text(yaml.safe_dump({'scenarios': [{'id': 'A', 'turns': [{'case': 'S01', 'oops': 1}]}, {'id': 'A', 'turns': [{'case': 'S999'}]}, {'id': 'B', 'turns': []}]}))
    with pytest.raises(ValueError) as refused:
        chat.load(path)
    assert all(part in str(refused.value) for part in ('unknown field oops', 'no skill case S999', 'A is used twice', 'B: needs turns'))


def test_compare_flags_a_drop_and_refuses_another_file():
    """a share that went down and context read that grew past 10 % are regressions, latency is ignored by default; another scenario file does not compare"""
    base = {'sha': 'x', 'mode': 'rules-only', 'k': 1, 'metrics': {'faithfulness': 1.0, 'read': {'rows': {'mean': 10}}, 'latency_ms': {'p50': 5}}}
    now = {'sha': 'x', 'mode': 'rules-only', 'k': 1, 'metrics': {'faithfulness': 0.9, 'read': {'rows': {'mean': 12}}, 'latency_ms': {'p50': 500}}}
    assert {row['metric'] for row in chat.compare(base, now)['regressions']} == {'faithfulness', 'read.rows.mean'}
    assert not chat.compare(base, {**now, 'sha': 'y'})['comparable']


def test_the_shipped_chats_pass_every_gate_and_no_metric_drops_against_the_baseline(lab):
    """every rules-only scenario passes turn by turn, faithfulness, write safety and reply language are 100 %, and no metric is worse than chat_baseline.json"""
    link, users = lab
    scenarios, sha = chat.load()
    result = chat.run(link, users, scenarios, rules_only=True, sha=sha)
    report.write(result, ROOT / 'test-results' / 'chat-eval')  # the full report beside the JUnit file: what each chat read, per node, and why a turn failed
    if os.environ.get('CHAT_EVAL_WRITE_BASELINE') == '1':  # a deliberate change: write the new baseline in the same PR
        chat.BASELINE.write_text(json.dumps(chat.baseline(result), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    failed = [(one['id'], turn['say'], turn['failures']) for one in result['runs'] for turn in one['turns'] if not turn['pass'] and not one['known']]
    assert not failed, failed
    assert result['passed'], [gate for gate in result['gates'] if not gate['pass']]
    diff = chat.compare(json.loads(chat.BASELINE.read_text(encoding='utf-8')), result)
    assert diff['comparable'], 'chat_cases.yaml changed: python -m agent.eval chat --rules-only --write-baseline, in the same PR'
    assert not diff['regressions'], diff['regressions']
