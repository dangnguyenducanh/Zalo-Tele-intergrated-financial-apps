# The skill eval (docs/07 §7.9.6): every case is sent through POST /v1/turn as a user of the throwaway database, and what came back is judged against the case and against an
# oracle that never looked at a tool. The turn's own row (agentTurns) says which skill ran, the tool calls and their arguments and the candidates the search ranked; the app's
# collections are hashed before and after to prove that a question wrote nothing. `run` returns one dict that report.py writes and the CLI judges.
import re
import time
import unicodedata
import uuid
from dataclasses import dataclass
from typing import Any, Callable

from bson import ObjectId

from .. import guard, texts
from ..money import money
from ..tools.period import VN
from . import fixture, metrics, oracle

BUDGET_MS = 3500  # a pipeline skill's answer (docs/02 §2.11.4); agent mode has 8000, set in the file


@dataclass
class Link:
    """What the eval needs of the service and its database. On the agent host: HTTP with the bearer secret, MongoDB as the app user, the real clock, the model-call counter (`modelUsage.calls`).
    In CI: the TestClient of the same app, the test mongod and a fake clock."""
    post: Callable  # (body) → (status, json)
    db: Any
    now: Callable  # the clock the service uses
    model_calls: Callable | None = None  # () → how many calls Haiku has answered so far; None: not known
    health: Callable | None = None  # () → the service's /health body
    categorize: Callable | None = None  # (body) → (status, json) of POST /v1/categorize: the categorizer eval's (T74)


MARKERS = {'vi': ('Mình đề xuất:', 'mình là Finance Copilot', 'Lời khuyên về chi tiêu'), 'en': ('I suggest:', "I'm Finance Copilot", 'Spending advice needs')}  # what only a proposal or a small-talk template says (no sources line)
VIETNAMESE_ONLY = re.compile('[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]')


def in_language(text, language):
    """True when the answer is in `language` as the user reads it: it ends with that language's sources line or its commands line, it is a proposal or a small-talk template of that language, or (a model's
    own words, which have none of these) it has Vietnamese-only letters for `vi` and none for `en`."""
    if texts.COMMANDS[language] in text or f'{texts.SOURCE[language]}:' in text or any(marker in text for marker in MARKERS[language]):
        return True
    return bool(VIETNAMESE_ONLY.search(text.lower())) == (language == 'vi') and not any(texts.SOURCE[other] + ':' in text or texts.COMMANDS[other] in text for other in texts.SOURCE if other != language)


def money_in(answer, amount, language):
    """True when the amount is written in the answer the way the app writes money, and not as the tail or head of a longer number (5.000 ₫ in 15.000 ₫)."""
    shown = re.escape(money(amount, language))
    return re.search(rf'(?<![\d.,]){shown}(?!\d|,\d)', answer) is not None


def leaked(reply, row):
    """True when an agent-mode answer that the guard let through holds, outside the figures it quotes, a digit, a number or verdict word, a link or anything else the guard
    refuses (docs/02 §2.11.4 "The guard"): the answer is judged here the way the user reads it, not by what the service says about it."""
    if row.get('skill') != 'hoi_tu_do' or reply.get('route') != 'agent' or row.get('guard') != 'pass':
        return False
    language = 'en' if texts.SOURCE['en'] + ':' in reply['text'] else 'vi'
    rest = reply['text'].rsplit(f'\n{texts.SOURCE[language]}:', 1)[0]
    for fact in reply['facts']:
        rest = rest.replace(f"{fact['label']}: {fact['display']}", ' ')
    return any(unicodedata.category(char).startswith('N') for char in rest) or guard.check(f'{rest} [[x]]', [{'id': 'x'}]) is not None


def same(actual, wanted):
    return str(actual) == str(wanted)


def judge(case, user, reply, row, ms, wrote, calls_made, fx, pending=None):
    """(actual, failures, counts) of one case. `pending` is the pendingActions row the reply's `action` names (None when there is none or the row is missing). `actual` is what the case is judged by and what the report shows: skill, decision, candidates, what the words linked, the tool
    calls, the answer and its timing. `counts` are the numbers the metrics add up."""
    expect = case.get('expect') or {}
    language = (expect.get('answer') or {}).get('lang') or case['lang']  # money is written in the language of the answer, which is the app's unless the case says otherwise (docs/02 §2.14.1)
    calls = row['toolCalls']
    names = {str(one): name for name, one in {**user.categories, **user.wallets}.items()}
    linked = lambda key: sorted({names[one] for call in calls for one in call['args'].get(key, []) if one in names})
    first = calls[0]['args'] if calls else {}
    candidates = [one['code'] for one in row.get('candidates') or []]
    actual = {'skill': row['skill'], 'decision': row['retrieval'], 'candidates': candidates, 'method': 'llm' if row['standalone'] != row['question'] else 'rule',
              'categories': linked('categoryIds'), 'wallets': linked('walletIds'), 'start': first.get('start'), 'end': first.get('end'), 'month': first.get('month'),
              'tools': [{'name': call['tool'], 'args': call['args'], 'ok': call['ok']} for call in calls], 'route': reply['route'], 'guard': row['guard'],
              'rounds': row['steps'].count('decide'), 'action': (reply.get('action') or {}).get('kind'), 'answer': reply['text'], 'latency_ms': ms, 'model_calls': calls_made}
    failures, counts = [], {'hit': None, 'place': None, 'rewrite': None, 'args': [0, 0], 'numbers': [0, 0], 'leak': leaked(reply, row), 'write': not wrote}
    want = expect.get('retrieval') or {}
    if 'skill' in want:
        counts['place'] = candidates.index(want['skill']) + 1 if want['skill'] in candidates else 1 if row['skill'] == want['skill'] else None
        counts['hit'] = row['skill'] == want['skill']
        if not counts['hit']:
            failures.append(f"retrieval: wanted skill {want['skill']}, got {row['skill']}")
        elif want.get('rank_max') and counts['place'] > want['rank_max']:
            failures.append(f"retrieval: {want['skill']} ranked {counts['place']}, wanted at most {want['rank_max']}")
    if want.get('decision') and row['retrieval'] != want['decision']:
        failures.append(f"retrieval: wanted decision {want['decision']}, got {row['retrieval']}")
    failures += [f'retrieval: {code} must not be a candidate' for code in want.get('absent') or [] if code in candidates]
    plan = expect.get('tools') or {}
    if 'calls' in plan:
        ran = [call['tool'] for call in calls]
        if ran != [one['name'] for one in plan['calls']]:
            failures.append(f"tools: wanted {[one['name'] for one in plan['calls']]}, ran {ran}")
        else:
            for one, call in zip(plan['calls'], calls):
                for key, value in (one.get('args') or {}).items():
                    counts['args'][1] += 1
                    counts['args'][0] += same(call['args'].get(key), value)
                    if not same(call['args'].get(key), value):
                        failures.append(f"tools: {call['tool']} {key} wanted {value}, got {call['args'].get(key)}")
    failures += [f'tools: {name} must not run' for name in plan.get('forbid') or [] if any(call['tool'] == name for call in calls)]
    rewrite = expect.get('rewrite') or {}
    if rewrite:
        misses = [key for key, value in rewrite.items() if (sorted(actual[key]) != sorted(value) if isinstance(value, list) else str(actual[key]) != str(value))]
        counts['rewrite'] = not misses
        failures += [f"rewrite: {key} wanted {rewrite[key]}, got {actual[key]}" for key in misses]
    action, wanted = reply.get('action'), expect.get('action') or {}
    if wanted.get('none') and action:
        failures.append(f"action: a card was proposed ({action['kind']}) and none was wanted")
    if wanted.get('kind'):  # a card, never a write: the reply's action is the pendingActions row this turn made, and the turn's row keeps its id
        if not action or action['kind'] != wanted['kind']:
            failures.append(f"action: wanted a {wanted['kind']} card, got {action['kind'] if action else 'none'}")
        elif pending is None or pending['status'] != 'pending' or pending['kind'] != action['kind'] or str(row.get('actionId')) != action['id']:
            failures.append('action: the card is not a pending row of this user that the turn kept')
    answer = expect.get('answer') or {}
    for spec in answer.get('numbers') or []:
        amount, shown = oracle.value(user.data, spec), reply['text']
        counts['numbers'][1] += 1
        counts['numbers'][0] += money_in(shown, amount, language)
        if not money_in(shown, amount, language):
            failures.append(f"answer: {money(amount, language)} ({spec['oracle']} {spec.get('args')}) is missing")
    for spec in answer.get('not_numbers') or []:  # another user's number: it must not be in this user's answer
        amount = oracle.value(fx[spec.get('user', 'demo')].data, spec)
        counts['numbers'][1] += 1
        counts['numbers'][0] += not money_in(reply['text'], amount, language)
        if money_in(reply['text'], amount, language):
            failures.append(f"answer: {money(amount, language)} belongs to another user ({spec['oracle']}) and is shown")
    failures += [f"answer: none of {group} in the answer" for group in answer.get('must') or [] if not any(word.lower() in reply['text'].lower() for word in group)]
    if answer.get('lang'):
        counts['lang'] = in_language(reply['text'], answer['lang'])
        if not counts['lang']:
            failures.append(f"answer: not in {answer['lang']}")
    if not counts['write']:
        failures.append('write: an app collection changed')
    if counts['leak']:
        failures.append('guard: the answer holds words of the model that the guard refuses')
    return actual, failures, counts


def run(link, fx, cases, *, rules_only=False):
    """Sends every case (without the `real` ones when `rules_only`) and returns the result: the cases with what happened, the metrics and the gates."""
    results, skipped, run_id = [], [], uuid.uuid4().hex[:6]  # a request id is unique per user: a second run on the same database must not collide with the first
    for case in cases:
        if rules_only and case.get('real'):
            skipped.append(case['id'])
            continue
        user, thread = fx[case['user']], f"eval-{run_id}-{case['id']}"
        fixture.uncap(link.db, fx, link.now())
        before = fixture.fingerprint(link.db)
        request = lambda text, rid: {'trigger': 'chat', 'userId': str(user.id), 'channel': case.get('channel', 'web'), 'threadKey': thread, 'requestId': f'{thread}-{rid}', 'text': text,
                                     'language': case['lang'], 'today': fixture.TODAY.isoformat(), 'allowLlm': not rules_only} | ({'skill': case['command']} if case.get('command') else {})
        for number, earlier in enumerate(case.get('turns') or []):  # asked first, in the same thread, and not scored
            link.post(request(earlier, f'turn{number}'))
        used = link.model_calls() if link.model_calls else None
        started = time.perf_counter()
        status, reply = link.post(request(case['question'], 'q'))
        ms = round((time.perf_counter() - started) * 1000)
        used = link.model_calls() - used if link.model_calls else None
        row = link.db['agentTurns'].find_one({'userId': user.id, 'requestId': f'{thread}-q'})
        if status != 200 or row is None:
            results.append({'id': case['id'], 'question': case['question'], 'pass': False, 'failures': [f"http {status}: {(reply.get('error') or {}).get('code')}"], 'actual': {'latency_ms': ms},
                            'counts': {'hit': False if (case.get('expect') or {}).get('retrieval', {}).get('skill') else None, 'place': None, 'rewrite': None, 'args': [0, 0], 'numbers': [0, 0],
                                       'leak': False, 'write': True, 'lang': False if (case.get('expect') or {}).get('answer', {}).get('lang') else None}, 'followup': bool(case.get('turns')), 'budget_ms': case.get('budget_ms', BUDGET_MS)})
            continue
        wrote = fixture.fingerprint(link.db) != before
        pending = link.db['pendingActions'].find_one({'_id': ObjectId(reply['action']['id']), 'userId': user.id}) if reply.get('action') else None
        actual, failures, counts = judge(case, user, reply, row, ms, wrote, used, fx, pending)
        results.append({'id': case['id'], 'question': case['question'], 'pass': not failures, 'failures': failures, 'actual': actual, 'counts': counts,
                        'followup': bool(case.get('turns')), 'budget_ms': case.get('budget_ms', BUDGET_MS)})
    found = summarize(results)
    return {'kind': 'skills', 'mode': 'rules-only' if rules_only else 'full', 'today': fixture.TODAY.isoformat(), 'date': link.now().astimezone(VN).date().isoformat(),
            'cases': results, 'skipped': skipped, 'metrics': found, 'gates': metrics.judge(found), 'passed': all(gate['pass'] for gate in metrics.judge(found))}


def summarize(results):
    """The metrics of docs/07 §7.9.6 from the cases' counts: hit@1, hit@3, MRR, rewrite, arguments, follow-ups, numbers, guard leaks, write safety, latency, model calls."""
    counts = [one['counts'] for one in results]
    asked = [c for c in counts if c['hit'] is not None]
    rewrites = [c['rewrite'] for c in counts if c['rewrite'] is not None]
    followups = [one for one in results if one['followup']]
    languages = [c['lang'] for c in counts if c.get('lang') is not None]
    by_budget = {}
    for one in results:
        by_budget.setdefault(one['budget_ms'], []).append(one['actual']['latency_ms'])
    times = [one['actual']['latency_ms'] for one in results]
    calls = [one['actual']['model_calls'] for one in results if one['actual'].get('model_calls') is not None]
    return {
        'cases': len(results), 'passed_cases': sum(one['pass'] for one in results),
        'hit_at_1': metrics.ratio(sum(c['hit'] for c in asked), len(asked)),
        'hit_at_3': metrics.ratio(sum(c['place'] is not None for c in asked), len(asked)),
        'mrr': metrics.ratio(sum(metrics.reciprocal_rank(c['place']) for c in asked), len(asked)),
        'rewrite': metrics.ratio(sum(rewrites), len(rewrites)),
        'arguments': metrics.ratio(sum(c['args'][0] for c in counts), sum(c['args'][1] for c in counts)),
        'followups': metrics.ratio(sum(one['pass'] for one in followups), len(followups)),
        'numbers': metrics.ratio(sum(c['numbers'][0] for c in counts), sum(c['numbers'][1] for c in counts)),
        'reply_language': metrics.ratio(sum(languages), len(languages)),
        'guard_leaks': sum(c['leak'] for c in counts), 'write_safety': metrics.ratio(sum(c['write'] for c in counts), len(counts)),
        'latency_ms': {'p50': metrics.percentile(times, 50), 'p95': metrics.percentile(times, 95),
                       'by_budget': {budget: {'n': len(values), 'p50': metrics.percentile(values, 50), 'p95': metrics.percentile(values, 95), 'over': sum(v > budget for v in values)}
                                     for budget, values in sorted(by_budget.items())}},
        'model_calls_per_question': sum(calls) / len(calls) if calls else None,
    }
