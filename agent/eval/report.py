# The reports of the evals (docs/07 §7.9.6): a Markdown file to read and a JSON file with everything, in the git-ignored agent/eval/out/<Vietnam date>/.
# Only aggregate numbers are ever copied into a PR: the files hold questions and answers of the synthetic user, but nothing of a real one.
import json
from pathlib import Path

OUT = Path(__file__).with_name('out')


def pct(value):
    return 'not measured' if value is None else f'{value:.1%}'


def ms(value):
    return '-' if value is None else f'{value:.0f} ms'


def write(result, out=None):
    """Writes <out>/<date>/{skill|load}-results.{md,json} and returns the folder."""
    folder = Path(out or OUT) / result['date']
    folder.mkdir(parents=True, exist_ok=True)
    name = 'skill' if result['kind'] == 'skills' else 'load'
    (folder / f'{name}-results.json').write_text(json.dumps(result, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
    (folder / f'{name}-results.md').write_text(skills_markdown(result) if result['kind'] == 'skills' else load_markdown(result), encoding='utf-8')
    return folder


def skills_markdown(result):
    m = result['metrics']
    lines = [f"# Skill eval of {result['date']} (Vietnam date)", '', f"**{'PASS' if result['passed'] else 'FAIL'}** · mode {result['mode']} · the fixture's today is {result['today']} · "
             f"{m['cases']} cases, {m['passed_cases']} passed", '']
    if result['mode'] == 'rules-only':
        lines += [f"> Rules only: the cases that need the real model were not run ({', '.join(result['skipped']) or 'none in this file'}). This is a dry run, never the gate before a deploy.", '']
    lines += ['## Gates (one miss fails the run)', '', '| Gate | Value | Limit | |', '|---|---|---|---|']
    for gate in result['gates']:
        value = gate['value'] if gate['name'] == 'guard_leaks' else pct(gate['value'])
        limit = gate['limit'] if gate['name'] == 'guard_leaks' else f"{gate['limit']:.0%}"
        lines.append(f"| {gate['name']} | {value} | {gate['kind']} {limit} | {'pass' if gate['pass'] else '**FAIL**'} |")
    calls = m['model_calls_per_question']
    lines += ['', '## Reported', '', '| Metric | Value |', '|---|---|', f"| hit@3 | {pct(m['hit_at_3'])} |", f"| MRR | {m['mrr']:.3f} |" if m['mrr'] is not None else '| MRR | not measured |',
              f"| rewrite accuracy | {pct(m['rewrite'])} |", f"| argument accuracy | {pct(m['arguments'])} |", f"| follow-up accuracy | {pct(m['followups'])} |",
              f"| p50 / p95 latency | {ms(m['latency_ms']['p50'])} / {ms(m['latency_ms']['p95'])} |", f"| model calls per question | {'unknown' if calls is None else f'{calls:.2f}'} |",
              '', '## Latency against budget_ms', '', '| budget | cases | p50 | p95 | over budget |', '|---|---|---|---|---|']
    lines += [f"| {budget} ms | {row['n']} | {ms(row['p50'])} | {ms(row['p95'])} | {row['over']} |" for budget, row in m['latency_ms']['by_budget'].items()]
    misses = [one for one in result['cases'] if not one['pass']]
    lines += ['', f'## Cases that failed ({len(misses)})', '']
    for one in misses:
        lines += [f"### {one['id']}: {one['question']}", *(f'- {failure}' for failure in one['failures']), '']
    return '\n'.join(lines) + '\n'


def load_markdown(result):
    steady, burst = result['latency'], result['burst_summary']
    lines = [f"# Load test of {result['date']} (Vietnam date)", '', f"**{'PASS' if result['passed'] else 'FAIL'}** · mode {result['mode']} · {result['concurrency']} at once for {result['duration_s']} s, "
             f"a burst of {result['burst']} in the middle", '', '## Checks', '', '| Check | | Detail |', '|---|---|---|']
    lines += [f"| {one['name']} | {'pass' if one['pass'] else '**FAIL**'} | {one['detail']} |" for one in result['checks']]
    lines += ['', '## Steady run', '', '| kind | questions | p50 | p95 | budget |', '|---|---|---|---|---|']
    lines += [f"| {kind} | {row['n']} | {ms(row['p50'])} | {ms(row['p95'])} | {row['budget_ms']} ms |" for kind, row in steady.items()]
    lines += ['', '## Burst', '', f"{burst['answered']} answered (p95 {ms(burst['answered_p95_ms'])}), {burst['busy']} refused with AGENT_BUSY (slowest {ms(burst['busy_slowest_ms'])}), {burst['other']} other.", '',
              '## GPU memory', '']
    for moment in ('before', 'after'):
        reading = result['gpu'][moment]
        lines.append(f"- {moment}: {'unknown (no nvidia-smi)' if reading is None else str(reading['used_mb']) + ' of ' + str(reading['total_mb']) + ' MiB used'}")
    return '\n'.join(lines) + '\n'
