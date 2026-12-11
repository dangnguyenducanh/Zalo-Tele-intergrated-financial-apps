# The conversation eval (docs/07 §7.9.6 "Conversation eval"): whole chats sent turn by turn in one thread, each turn judged like a skill case (skills.judge) and scored on how
# it used its context, from its own agentTurns row and turnTraces spans, against the oracle. No model judges anything: faithfulness, context recall, precision and utilization are
# exact counts (RAGAS's context metrics, measured instead of asked). The scenario shape, pass^k and the run-to-run diff follow the reference chatbot's conversation eval.
import hashlib
import json
import re
import time
import typing
import uuid
from pathlib import Path

import yaml
from bson import ObjectId

from ..tools.period import VN
from . import cases as skill_cases
from .. import usage
from ..schemas import TurnRequest
from .. import routing
from . import fixture, metrics, oracle, skills

CASES = Path(__file__).with_name('chat_cases.yaml')
BASELINE = Path(__file__).with_name('chat_baseline.json')
KEYS = {'id', 'user', 'lang', 'channel', 'real', 'note', 'known', 'turns'}
TURN = {'say', 'case', 'lang', 'command', 'expect'}
CHANNELS = typing.get_args(TurnRequest.model_fields['channel'].annotation)  # what POST /v1/turn takes
GATES = [('faithfulness', 'at least', 1.0), ('write_safety', 'at least', 1.0), ('reply_language', 'at least', 1.0), ('unanswered', 'at most', 0), ('guard_leaks', 'at most', 0)]
# With the model a chat may differ run to run, so pass^k is not the gate: the skill eval's outcome gates are (the right skill, every number), and every model call must have been
# answered, or the numbers are the rules' and not the model's (a refused key, BUG-057)
MODEL_GATES = [('model_errors', 'at most', 0)] + [gate for gate in metrics.GATES if gate[0] in ('hit_at_1', 'numbers')]
SCALE = {'k': 10**3, 'nghin': 10**3, 'ngan': 10**3, 'ng': 10**3, 'tr': 10**6, 'trieu': 10**6, 'cu': 10**6, 'm': 10**6}
# How money() writes: 1.100.000 ₫ (vi), ₫1,100,000 (en), minus in front. A vi figure's ₫ is never the ₫ of an en figure after it ("Top 3 ₫1,000" is 1,000, not 3). Only the sign
# makes a figure: a date, a year, a count or a percentage has none. The guard keeps every other digit out of an agent-mode answer, so a figure in another form cannot get through.
FIGURE = re.compile(r'(?<![\d.,₫])(-?)(?:₫(\d{1,3}(?:,\d{3})*)(?!\d|,\d)|(\d{1,3}(?:\.\d{3})*)\s?₫(?!\d))')
SAME = ('sha', 'mode', 'k', 'only')  # what two runs must share to be compared: the scenarios as sent (sha256, skill-case turns expanded), the mode, k and the scenarios picked by --only
READ = ('rows', 'bytes', 'facts', 'history', 'memories', 'prompt_tokens', 'model_calls')


def figures(text):
    """The money amounts written in a text, as ints, in order."""
    return [int(sign + re.sub(r'\D', '', en or vi)) for sign, en, vi in FIGURE.findall(text or '')]


def typed_amounts(text):
    """The money amounts a user typed, as ints: where routing.money_words finds them ("45k", "45 nghìn", "1tr5", "3,5tr", "2.500.000", "600.000 ₫"), read as Express's parser reads
    them (server/src/bot/parser.js readAmount)."""
    tokens, found = routing.tokens_of(text), set()
    for i, size in routing.money_words(text):
        word = ''.join(key or typed for typed, key in tokens[i:i + size])
        scaled = re.fullmatch(r'(\d+)(?:[.,](\d+))?(' + '|'.join(SCALE) + r')(\d{0,3})', word)
        found.add(round(float(f'{scaled[1]}.{scaled[2] or scaled[4] or 0}') * SCALE[scaled[3]]) if scaled else int(re.sub(r'\D', '', word) or 0))
    return found


def numbers_in(value):
    """Every int in a tool's raw result (nested dicts and lists) and every amount written in its strings."""
    if isinstance(value, bool):
        return set()
    if isinstance(value, int):
        return {value}
    if isinstance(value, str):
        return set(figures(value))
    if isinstance(value, dict):
        value = list(value.values())
    return set().union(*map(numbers_in, value)) if isinstance(value, list) else set()


def rows_in(results):
    """How many rows the tools returned: the length of every list at the top of a tool's data (what trace.result_summary counts)."""
    return sum(len(one) for data in results if isinstance(data, dict) for one in data.values() if isinstance(one, list))


def load(path=CASES, only=None):
    """(scenarios, sha256 of every scenario as it will be sent). A turn `{case: S08}` takes that skill case's question, lang, command and expect, so the hash covers what it took from
    skill_cases.yaml too: editing that case makes the run another dataset. Raises ValueError listing every problem."""
    raw = yaml.safe_load(Path(path).read_text(encoding='utf-8'))
    known = {one['id']: one for one in skill_cases.load()}
    if not isinstance(raw, dict) or not isinstance(raw.get('scenarios'), list):
        raise ValueError('chat scenarios: the file needs a `scenarios` list')
    scenarios, problems = [{**raw.get('defaults', {}), **one} for one in raw['scenarios']], []
    for scenario in scenarios:
        turns = []
        for n, turn in enumerate(scenario.get('turns') or [], 1):
            problems += [f"{scenario.get('id')}/{n}: unknown field {key}" for key in set(turn) - TURN]
            if 'case' in turn:
                if turn['case'] not in known:
                    problems.append(f"{scenario.get('id')}/{n}: no skill case {turn['case']}")
                    continue
                base = known[turn['case']]
                turn = {'say': base['question'], 'lang': base['lang'], 'expect': base.get('expect') or {}, **({'command': base['command']} if base.get('command') else {}), **turn}
            turns.append({'lang': scenario.get('lang'), **turn})
        scenario['turns'] = turns
    problems += check(scenarios) + [f'no scenario {one}' for one in sorted((only or set()) - {scenario.get('id') for scenario in scenarios})]
    if problems:
        raise ValueError('chat scenarios: ' + '; '.join(problems))
    sha = hashlib.sha256(json.dumps(scenarios, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()
    return [one for one in scenarios if not only or one['id'] in only], sha


def check(scenarios):
    """What is wrong with the scenarios: an unknown field, a repeated id, no turns, and every turn checked as a skill case is (skills, oracles, expect fields)."""
    problems, seen, flat_cases = [], set(), []
    for scenario in scenarios:
        where = scenario.get('id', '?')
        problems += [f'{where} is used twice'] if where in seen else []
        seen.add(where)
        problems += [f'{where}: unknown field {key}' for key in set(scenario) - KEYS]
        problems += [f"{where}: channel must be one of {', '.join(CHANNELS)}"] if scenario.get('channel', 'web') not in CHANNELS else []
        if not scenario.get('turns'):
            problems.append(f'{where}: needs turns')
        flat_cases += [{'id': f'{where}/{n}', 'question': turn.get('say'), 'user': scenario.get('user'), 'lang': turn.get('lang'), 'expect': turn.get('expect') or {},
                        **({'command': turn['command']} if turn.get('command') else {})} for n, turn in enumerate(scenario.get('turns') or [], 1)]
    for case in flat_cases:  # a list of numbers may hold named lists (the file's `x` block): one flat list, as the skill cases have it
        answer = case['expect'].get('answer') or {}
        for key in ('numbers', 'not_numbers'):
            if key in answer:
                answer[key] = [one for item in answer[key] for one in (item if isinstance(item, list) else [item])]
    return problems + skill_cases.check(flat_cases)


def context(trace, reply, question, user, expect, language):
    """The context metrics of one turn as [good, total] pairs (total 0: not measured), the context it read, and what it missed."""
    spans = (trace or {}).get('spans') or []
    out = lambda node: [span.get('output') or {} for span in spans if span['node'] == node]
    results = [data for one in out('act') for data in (one.get('results') or {}).values()]
    facts = reply.get('facts') or []
    text = reply.get('text') or ''
    fetched = numbers_in(results) | {n for fact in facts for n in figures(fact.get('display'))}  # not the reply's own draft or card: an amount the turn made up there is not fetched
    said = figures(text)
    asked = set(figures(question)) | typed_amounts(question)
    wanted = [oracle.value(user.data, spec) for spec in ((expect.get('answer') or {}).get('numbers') or [])]
    plan = [one['name'] for one in (expect.get('tools') or {}).get('calls') or []]
    calls = [call['tool'] for span in spans if span['node'] == 'act' for call in span.get('toolCalls') or []]
    money_facts = [fact for fact in facts if figures(fact.get('display'))]
    found = {
        'faithfulness': [sum(n in fetched or n in asked for n in said), len(said)],
        'context_recall': [sum(n in fetched for n in wanted), len(wanted)],
        'answer_recall': [sum(skills.money_in(text, n, language) for n in wanted), len(wanted)],
        'context_precision': [sum(name in plan for name in calls), len(calls)] if plan else [0, 0],
        'utilization': [sum(fact['display'] in text for fact in money_facts), len(money_facts)],
        'tool_ratio': [len(calls), len(plan)] if plan else [0, 0],  # calls made over the ideal number (LangChain's tool call ratio): lower is better, 1.0 is the plan
    }
    read = {'rows': rows_in(results), 'bytes': len(json.dumps(results, ensure_ascii=False, default=str).encode()) if results else 0, 'facts': len(facts),
            'history': max([len(one.get('history') or []) for one in out('load_context')] or [0]), 'memories': max([len(one.get('memories') or []) for one in out('recall_memory')] or [0]),
            'prompt_tokens': (trace or {}).get('promptTokens') or 0, 'model_calls': sum(len(span.get('prompt') or []) for span in spans)}
    misses = [f'faithfulness: {n} is in the answer but in no tool result' for n in said if n not in fetched and n not in asked]
    misses += [f'context: the tools never fetched {n}' for n in wanted if n not in fetched]
    return found, read, misses


def nodes_of(trace):
    """[{node, ms, calls, errors, prompt, completion, usd}] of one turn, one per span in run order: the per-node latency the traces show, with the model calls (`errors`: those that got
    no answer, a refused key or a timeout) and the tokens and estimated dollars of them (the span's own costUsd when the trace has it, usage.cost's price list otherwise)."""
    rows = []
    for span in (trace or {}).get('spans') or []:
        calls = span.get('prompt') or []
        prompt, completion = sum(c.get('promptTokens', 0) for c in calls), sum(c.get('completionTokens', 0) for c in calls)
        rows.append({'node': span['node'], 'ms': span.get('ms') or 0, 'calls': len(calls), 'errors': sum(bool(c.get('error')) for c in calls), 'prompt': prompt, 'completion': completion,
                     'usd': span['costUsd'] if span.get('costUsd') is not None else usage.cost((trace or {}).get('model'), prompt, completion)})
    return rows


def run(link, fx, scenarios, *, rules_only=False, k=1, sha=None):
    """Sends every scenario (without the `real` ones when `rules_only`) `k` times, each run in a thread of its own, and returns the result: runs, metrics, gates."""
    runs, skipped, run_id = [], [], uuid.uuid4().hex[:6]
    for scenario in scenarios:
        if rules_only and scenario.get('real'):
            skipped.append(scenario['id'])
            continue
        user = fx[scenario['user']]
        for attempt in range(k):
            thread, turns = f"chat-{run_id}-{scenario['id']}-{attempt}", []
            fixture.uncap(link.db, fx, link.now())
            for n, turn in enumerate(scenario['turns'], 1):
                rid, expect = f'{thread}-{n}', {**turn.get('expect', {})}
                expect['answer'] = {'lang': turn['lang'], **(expect.get('answer') or {})}  # every turn's reply language is checked, not only where a case says so
                before = fixture.fingerprint(link.db)
                started = time.perf_counter()
                status, reply = link.post({'trigger': 'chat', 'userId': str(user.id), 'channel': scenario.get('channel', 'web'), 'threadKey': thread, 'requestId': rid, 'text': turn['say'],
                                           'language': turn['lang'], 'today': fixture.TODAY.isoformat(), 'allowLlm': not rules_only} | ({'skill': turn['command']} if turn.get('command') else {}))
                ms = round((time.perf_counter() - started) * 1000)
                row = link.db['agentTurns'].find_one({'userId': user.id, 'requestId': rid})
                if status != 200 or row is None:
                    turns.append({'say': turn['say'], 'pass': False, 'failures': [f"http {status}: {(reply.get('error') or {}).get('code')}"], 'latency_ms': ms, 'counts': None, 'context': None, 'read': None})
                    continue
                wrote = fixture.fingerprint(link.db) != before
                pending = link.db['pendingActions'].find_one({'_id': ObjectId(reply['action']['id']), 'userId': user.id}) if reply.get('action') else None
                actual, failures, counts = skills.judge({'lang': turn['lang'], 'expect': expect}, user, reply, row, ms, wrote, None, fx, pending)
                trace = link.db['turnTraces'].find_one({'requestId': rid})
                found, read, misses = context(trace, reply, turn['say'], user, expect, expect['answer']['lang'])
                failures += [miss for miss in misses if miss.startswith('faithfulness')]  # an invented figure fails the turn; a fetch miss is already an answer miss
                turns.append({'say': turn['say'], 'pass': not failures, 'failures': failures, 'skill': actual['skill'], 'tools': [one['name'] for one in actual['tools']],
                              'route': actual['route'], 'answer': actual['answer'], 'latency_ms': ms, 'counts': counts, 'context': found, 'read': read, 'notes': misses,
                              'nodes': nodes_of(trace)})
            runs.append({'id': scenario['id'], 'attempt': attempt, 'known': scenario.get('known'), 'pass': all(one['pass'] for one in turns), 'turns': turns})
    found = summarize(runs, k)
    gates = metrics.judge(found, GATES + ([('pass_k', 'at least', 1.0)] if rules_only else MODEL_GATES))  # rules only: every chat must pass
    return {'kind': 'chat', 'mode': 'rules-only' if rules_only else 'full', 'k': k, 'sha': sha, 'today': fixture.TODAY.isoformat(), 'date': link.now().astimezone(VN).date().isoformat(),
            'runs': runs, 'skipped': skipped, 'metrics': found, 'gates': gates, 'passed': all(gate['pass'] for gate in gates)}


def summarize(runs, k):
    """pass@1, pass^k (a scenario whose `known` failure is written down is left out of both), turn accuracy, hit@1, the context metrics summed over every turn, context read
    (mean and p95 per turn), write safety, reply language, latency."""
    by_scenario = {}
    for one in runs:
        if not one['known']:
            by_scenario.setdefault(one['id'], []).append(one['pass'])
    scored = [one for one in runs if not one['known']]
    turns = [turn for one in runs for turn in one['turns']]
    answered = [turn for turn in turns if turn['counts']]
    hits = [turn['counts']['hit'] for turn in answered if turn['counts']['hit'] is not None]
    total = lambda key: metrics.ratio(sum(t['context'][key][0] for t in answered), sum(t['context'][key][1] for t in answered))
    times = [turn['latency_ms'] for turn in turns]
    read = {key: [turn['read'][key] for turn in answered] for key in READ}
    cost = sum(one['usd'] for turn in answered for one in turn.get('nodes') or [])
    return {
        'scenarios': len(by_scenario), 'runs': len(runs), 'known_failures': sorted({one['id'] for one in runs if one['known']}), 'turns': len(turns),
        'pass_1': metrics.ratio(sum(one['pass'] for one in scored), len(scored)),
        'pass_k': metrics.ratio(sum(len(passes) >= k and all(passes[:k]) for passes in by_scenario.values()), len(by_scenario)),
        'turn_accuracy': metrics.ratio(sum(turn['pass'] for turn in turns), len(turns)),
        'hit_at_1': metrics.ratio(sum(hits), len(hits)), 'unanswered': len(turns) - len(answered),
        'numbers': metrics.ratio(sum(t['counts']['numbers'][0] for t in answered), sum(t['counts']['numbers'][1] for t in answered)),
        'guard_leaks': sum(bool(turn['counts']['leak']) for turn in answered),
        **{key: total(key) for key in ('faithfulness', 'context_recall', 'answer_recall', 'context_precision', 'utilization', 'tool_ratio')},
        'write_safety': metrics.ratio(sum(turn['counts']['write'] for turn in answered), len(answered)),
        'reply_language': metrics.ratio(sum(bool(turn['counts'].get('lang')) for turn in answered), len(answered)),
        'read': {key: {'mean': round(sum(values) / len(values), 1) if values else None, 'p95': metrics.percentile(values, 95)} for key, values in read.items()},
        'latency_ms': {'p50': metrics.percentile(times, 50), 'p95': metrics.percentile(times, 95)},
        'nodes': per_node(answered), 'model_errors': sum(one.get('errors', 0) for turn in answered for one in turn.get('nodes') or []), 'cost_usd': round(cost, 6), 'cost_per_turn_usd': round(cost / len(answered), 8) if answered else None,
    }


def per_node(turns):
    """{node: {runs, p50_ms, p95_ms, model_calls, model_errors, prompt_tokens, completion_tokens, cost_usd}} over every turn, in the order the nodes first ran."""
    rows = {}
    for turn in turns:
        for one in turn.get('nodes') or []:
            rows.setdefault(one['node'], []).append(one)
    return {node: {'runs': len(items), 'p50_ms': metrics.percentile([i['ms'] for i in items], 50), 'p95_ms': metrics.percentile([i['ms'] for i in items], 95),
                   'model_calls': sum(i['calls'] for i in items), 'model_errors': sum(i.get('errors', 0) for i in items), 'prompt_tokens': sum(i['prompt'] for i in items), 'completion_tokens': sum(i['completion'] for i in items),
                   'cost_usd': round(sum(i['usd'] for i in items), 8)} for node, items in rows.items()}


def flat(found, prefix=''):
    """{'read.rows.mean': 3.2, 'faithfulness': 1.0, …}: the numeric leaves of a metrics dict."""
    leaves = {}
    for key, value in found.items():
        if isinstance(value, dict):
            leaves |= flat(value, f'{prefix}{key}.')
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            leaves[f'{prefix}{key}'] = value
    return leaves


def compare(base, now, *, shown_only=('latency_ms', 'nodes.', 'scenarios', 'runs', 'turns'), tolerance=0.10):
    """The run against an earlier one (the reference chatbot's compare_runs): only runs of the same scenario file, mode, k and --only compare. A share that went down, or one that is
    no longer measured, is a regression; context read, the tool-call ratio and the cost are lower-is-better and regress beyond `tolerance` (context read also by half a unit, so
    0 → 0.4 is noise), and so are failed model calls. Latency, the per-node rows and the counts change with the machine or the file: shown, never judged."""
    if [base.get(key) for key in SAME] != [now.get(key) for key in SAME]:
        return {'comparable': False, 'reason': 'different scenario file, mode, k or --only: run both the same way', 'rows': [], 'regressions': []}
    old, new, rows = flat(base['metrics']), flat(now['metrics']), []
    for key in sorted(old.keys() | new.keys()):
        a, b = old.get(key), new.get(key)
        lower = key.startswith(('read.', 'tool_ratio', 'cost_', 'model_errors', 'unanswered', 'guard_leaks'))
        worse = not key.startswith(shown_only) and a is not None and (b is None or (b > a * (1 + tolerance) + (0.5 if key.startswith('read.') else 0) if lower else b < a - 1e-9))
        rows.append({'metric': key, 'before': a, 'after': b, 'worse': worse})
    return {'comparable': True, 'rows': rows, 'regressions': [row for row in rows if row['worse']]}


def baseline(result):
    """What chat_baseline.json keeps of a run: what compare() reads."""
    return {key: result.get(key) for key in (*SAME, 'metrics')}
