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
    """Writes <out>/<date>/{skill|load|category}-results.{md,json} and returns the folder."""
    folder = Path(out or OUT) / result['date']
    folder.mkdir(parents=True, exist_ok=True)
    name = {'skills': 'skill', 'load': 'load', 'categories': 'category', 'chat': 'chat'}[result['kind']]
    (folder / f'{name}-results.json').write_text(json.dumps(result, ensure_ascii=False, indent=2, default=str), encoding='utf-8')
    markdown = {'skills': skills_markdown, 'load': load_markdown, 'categories': categories_markdown, 'chat': chat_markdown}[result['kind']]
    (folder / f'{name}-results.md').write_text(markdown(result), encoding='utf-8')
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


def categories_markdown(result):
    m = result['metrics']
    lines = [f"# Categorizer eval of {result['date']} (Vietnam date)", '', f"**{'PASS' if result['passed'] else 'FAIL'}** · mode {result['mode']} · {m['cases']} notes, {m['errors']} without an answer", '']
    if result['mode'] == 'rules-only':
        lines += ['> Rules only: `allowLlm` was false, so every answer is the embedding\'s. This is a dry run, never the gate before a deploy.', '']
    lines += ['## Gates (one miss fails the run)', '', '| Gate | Value | Limit | |', '|---|---|---|---|']
    for gate in result['gates']:
        value = gate['value'] if gate['name'] == 'foreign_ids' else 'not measured' if gate['value'] is None else f"{gate['value']:+.1%}"
        limit = gate['limit'] if gate['name'] == 'foreign_ids' else f"{gate['limit']:.0%}"
        lines.append(f"| {gate['name']} | {value} | {gate['kind']} {limit} | {'pass' if gate['pass'] else '**FAIL**'} |")
    lines += ['', '## Reported', '', '| Metric | Value |', '|---|---|', f"| keyword rules alone, top-1 | {pct(m['rules_accuracy'])} |", f"| suggestion alone, top-1 | {pct(m['suggestion_accuracy'])} |",
              f"| notes where the rules fall back to Khác | {m['fallbacks']} |", f"| suggestion right on those | {pct(m['fallback_suggestion_accuracy'])} |",
              f"| leaving Khác right on those | {pct(m['fallback_leave_accuracy'])} |", f"| answered by the embedding | {pct(m['by_embedding'])} |", f"| answered by the model | {pct(m['by_model'])} |",
              f"| p50 / p95 | {ms(m['latency_ms']['p50'])} / {ms(m['latency_ms']['p95'])} |"]
    wrong = [one for one in result['cases'] if one['rules'] == 'Khác' and one['suggested'] != one['label']]
    lines += ['', f'## Fallback notes the suggestion got wrong ({len(wrong)})', '', '| id | note | label | suggested | method |', '|---|---|---|---|---|']
    lines += [f"| {one['id']} | {one['note']} | {one['label']} | {one['suggested']} | {one['method'] or 'no answer'} |" for one in wrong]
    return '\n'.join(lines) + '\n'


def chat_markdown(result):
    m = result['metrics']
    lines = [f"# Conversation eval of {result['date']} (Vietnam date)", '', f"**{'PASS' if result['passed'] else 'FAIL'}** · mode {result['mode']} · k = {result['k']} · "
             f"{m['scenarios']} scenarios, {m['runs']} runs, {m['turns']} turns · scenario file {(result.get('sha') or '')[:12]}", '']
    if result['skipped']:
        lines += [f"> Not run (they need the real model): {', '.join(result['skipped'])}.", '']
    lines += ['## Gates (one miss fails the run)', '', '| Gate | Value | Limit | |', '|---|---|---|---|']
    for gate in result['gates']:  # an 'at most' gate is a count (failed model calls, unanswered turns, guard leaks), every other gate a share
        value, limit = (gate['value'], gate['limit']) if gate['kind'] == 'at most' else (pct(gate['value']), f"{gate['limit']:.0%}")
        lines.append(f"| {gate['name']} | {value} | {gate['kind']} {limit} | {'pass' if gate['pass'] else '**FAIL**'} |")
    ratio = m['tool_ratio']
    lines += ['', '## Outcome and context (no model judges: counted from the turn rows and traces)', '', '| Metric | Value |', '|---|---|',
              f"| pass@1 / pass^k | {pct(m['pass_1'])} / {pct(m['pass_k'])} |", f"| turn accuracy | {pct(m['turn_accuracy'])} |", f"| hit@1 (skill) | {pct(m['hit_at_1'])} |",
              f"| faithfulness (figures in the answer that a tool returned) | {pct(m['faithfulness'])} |", f"| context recall (oracle numbers the tools fetched) | {pct(m['context_recall'])} |",
              f"| answer recall (oracle numbers in the answer) | {pct(m['answer_recall'])} |", f"| context precision (calls the plan names) | {pct(m['context_precision'])} |",
              f"| tool-call ratio (calls / ideal, lower is better) | {'not measured' if ratio is None else f'{ratio:.2f}'} |", f"| context utilization (money facts quoted) | {pct(m['utilization'])} |",
              f"| model calls that got no answer | {m.get('model_errors', 0)} |", f"| p50 / p95 latency | {ms(m['latency_ms']['p50'])} / {ms(m['latency_ms']['p95'])} |", '', '## Context read per turn', '', '| | mean | p95 |', '|---|---|---|']
    lines += [f"| {key} | {row['mean']} | {row['p95']} |" for key, row in m['read'].items()]
    nodes = m.get('nodes') or {}
    if nodes:
        lines += ['', f"## Per node (all turns): latency, tokens and cost estimate · total ${m['cost_usd']:.4f}, ${m['cost_per_turn_usd']:.5f} a turn", '',
                  '| node | runs | p50 ms | p95 ms | model calls | failed | prompt tokens | completion tokens | cost USD |', '|---|---|---|---|---|---|---|---|---|']
        lines += [f"| {name} | {row['runs']} | {row['p50_ms']} | {row['p95_ms']} | {row['model_calls']} | {row.get('model_errors', 0)} | {row['prompt_tokens']} | {row['completion_tokens']} | {row['cost_usd']:.5f} |"
                  for name, row in nodes.items()]
    if result.get('diff'):
        diff = result['diff']
        lines += ['', '## Against the baseline', '']
        lines += [f"Not comparable: {diff['reason']}"] if not diff['comparable'] else [f"{len(diff['regressions'])} regressions.", '', '| Metric | Before | After | |', '|---|---|---|---|'] + [
            f"| {row['metric']} | {row['before']} | {row['after']} | {'**worse**' if row['worse'] else ''} |" for row in diff['rows'] if row['before'] != row['after']]
    lines += ['', '## Scenarios', '']
    for run in result['runs']:
        mark = 'pass' if run['pass'] else 'known: ' + run['known'] if run['known'] else '**FAIL**'
        lines += [f"### {run['id']} (run {run['attempt'] + 1}): {mark}", '']
        for turn in run['turns']:
            lines.append(f"- {'✓' if turn['pass'] else '✗'} `{turn['say']}` → {turn.get('skill')} {turn.get('tools') or ''} {turn['latency_ms']} ms")
            lines += [f'  - {failure}' for failure in turn['failures']] + [f'  - note: {note}' for note in turn.get('notes') or [] if note not in turn['failures']]
        lines.append('')
    return '\n'.join(lines) + '\n'
