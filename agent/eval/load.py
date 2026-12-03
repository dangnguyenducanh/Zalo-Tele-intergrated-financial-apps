# The load test (docs/07 §7.9.7): 8 questions at once for a while, half answered by rules and half by agent mode, and a burst of 24 in the middle of it. It checks what the
# queue promises (docs/02 §2.11.4 "Concurrency"): no error, p95 inside the budgets, and a request past the queue refused at once with 503 AGENT_BUSY, not left to time out, and
# the service answering again after. GPU memory is read before and after (nvidia-smi); no nvidia-smi means "unknown", not a failure.
import subprocess
import threading
import time
import uuid

from ..tools.period import VN
from . import fixture, metrics

PIPELINE = ['Tháng này thu bao nhiêu?', 'Tháng này ăn uống hết bao nhiêu?', 'Số dư các ví', 'Ngân sách tháng này', 'Hôm qua tiêu bao nhiêu?', 'Tháng này so với tháng trước?']
AGENT = ['ngày nào tôi hay mua sắm nhất', 'tôi có thể tiết kiệm được gì', 'khi nào tôi nhận lương']  # no skill fits them: agent mode when the model is on
BUDGET_MS = {'pipeline': 3500, 'agent': 8000}
QUEUE = 8 + 16  # docs/02 §2.11.4: running plus waiting, as turn_queue.TurnQueue has it


def gpu_memory(run=subprocess.run):
    """{used_mb, total_mb} of the first GPU, or None when nvidia-smi is not there or says nothing we can read."""
    try:
        line = run(['nvidia-smi', '--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10, check=True).stdout.splitlines()[0]
        used, total = (int(part) for part in line.split(','))
        return {'used_mb': used, 'total_mb': total}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def ask(link, user, kind, text, allow_llm=True, language='vi'):
    """One question as a web user would send it. Returns {kind, status, code, ms, route}: `code` is the error code of a refusal, `route` that of an answer."""
    body = {'trigger': 'chat', 'userId': str(user.id), 'channel': 'web', 'threadKey': 'load-' + uuid.uuid4().hex[:8], 'requestId': 'load-' + uuid.uuid4().hex, 'text': text,
            'language': language, 'today': fixture.TODAY.isoformat(), 'allowLlm': allow_llm}
    started = time.perf_counter()
    try:
        status, reply = link.post(body)
    except Exception as exc:  # a timeout or a dropped connection is a result of the test, not a crash of it
        return {'kind': kind, 'status': 0, 'code': type(exc).__name__, 'ms': round((time.perf_counter() - started) * 1000), 'route': None}
    return {'kind': kind, 'status': status, 'code': (reply.get('error') or {}).get('code') if status != 200 else None, 'ms': round((time.perf_counter() - started) * 1000),
            'route': reply.get('route') if status == 200 else None}


def check(name, ok, detail):
    return {'name': name, 'pass': bool(ok), 'detail': detail}


def run(link, fx, *, duration=120, concurrency=8, burst=24, busy_ms=2000, gpu=gpu_memory, rules_only=False):
    """The result: the steady run, the burst, GPU memory before and after, and the checks of docs/07 §7.9.7."""
    user, steady, bursts, stop, lock = fx['demo'], [], [], threading.Event(), threading.Lock()
    before = gpu()
    started = time.monotonic()

    def worker(number):
        kind, questions = ('agent', AGENT) if number % 2 else ('pipeline', PIPELINE)
        step = 0
        while not stop.is_set():
            record = ask(link, user, kind, questions[step % len(questions)], not rules_only)
            with lock:
                steady.append(record)
            step += 1

    def ager():  # the daily cap counts today's questions: finished ones move to two days ago, as in the skill eval (fixture.uncap)
        while not stop.wait(0.2):
            fixture.uncap(link.db, fx, link.now())

    threads = [threading.Thread(target=worker, args=(number,)) for number in range(concurrency)] + [threading.Thread(target=ager)]
    for thread in threads:
        thread.start()
    time.sleep(duration / 2)
    gate = threading.Barrier(burst)
    fired = [threading.Thread(target=lambda: (gate.wait(), bursts.append(ask(link, user, 'burst', PIPELINE[0], not rules_only)))) for _ in range(burst)]
    for thread in fired:
        thread.start()
    for thread in fired:
        thread.join()
    health_during = link.health() if link.health else None
    time.sleep(max(0, duration - (time.monotonic() - started)))
    stop.set()
    for thread in threads:
        thread.join()
    recovery = ask(link, user, 'pipeline', PIPELINE[0], not rules_only)  # the service answers again, with no restart
    health_after = link.health() if link.health else None
    after = gpu()
    return judge({'kind': 'load', 'date': link.now().astimezone(VN).date().isoformat(), 'mode': 'rules-only' if rules_only else 'full', 'duration_s': duration, 'concurrency': concurrency,
                  'burst': burst, 'steady': steady, 'burst_results': bursts, 'recovery': recovery, 'health': {'during': health_during, 'after': health_after},
                  'gpu': {'before': before, 'after': after}}, busy_ms)


def judge(result, busy_ms=2000):
    """Adds `latency`, `burst_summary`, `checks` and `passed` to a result made of the raw records."""
    steady, bursts = result['steady'], result['burst_results']
    result['latency'] = {kind: {'n': len([r for r in steady if r['kind'] == kind]), 'p50': metrics.percentile([r['ms'] for r in steady if r['kind'] == kind and r['status'] == 200], 50),
                                'p95': metrics.percentile([r['ms'] for r in steady if r['kind'] == kind and r['status'] == 200], 95), 'budget_ms': budget}
                         for kind, budget in BUDGET_MS.items()}
    answered = [r for r in bursts if r['status'] == 200]
    busy = [r for r in bursts if r['status'] == 503 and r['code'] == 'AGENT_BUSY']
    strange = [r for r in bursts if r not in answered and r not in busy]
    result['burst_summary'] = {'answered': len(answered), 'busy': len(busy), 'other': len(strange), 'busy_slowest_ms': max((r['ms'] for r in busy), default=None),
                               'answered_p95_ms': metrics.percentile([r['ms'] for r in answered], 95)}
    refused = lambda r: r['status'] == 503 and r['code'] == 'AGENT_BUSY'
    errors = [r for r in steady if r['status'] != 200 and not refused(r)]  # the steady run alone cannot fill a queue of 24, so a refusal there is the burst's, not an error
    result['steady_busy'] = len([r for r in steady if refused(r)])
    capped = [r for r in steady + bursts if r.get('route') == 'capped']  # the daily cap's one line is an answer, but not a question that was put to the service
    over = [kind for kind, row in result['latency'].items() if row['p95'] is not None and row['p95'] > row['budget_ms']]
    health = [one for one in (result['health']['during'], result['health']['after']) if one]
    result['checks'] = [
        check('the steady run has no error', steady and not errors, f"{len(steady)} questions, {len(errors)} not answered, {result['steady_busy']} refused during the burst"),
        check('p95 is inside the budgets', not over and any(row['p95'] is not None for row in result['latency'].values()),
              ', '.join(f"{kind} p95 {row['p95']} ms of {row['budget_ms']}" for kind, row in result['latency'].items())),
        check('every request of the burst is answered or refused with AGENT_BUSY', len(bursts) == result['burst'] and not strange, f"{len(answered)} answered, {len(busy)} AGENT_BUSY, {len(strange)} other"),
        check('a refusal comes at once, not as a timeout', all(r['ms'] <= busy_ms for r in busy), f"slowest refusal {result['burst_summary']['busy_slowest_ms'] if busy else 'none (nothing was refused)'} ms (limit {busy_ms} ms)"),
        check('no more than the queue holds is answered', len(answered) <= QUEUE, f'{len(answered)} answered, the queue holds {QUEUE}'),
        check('the service answers again after the burst', result['recovery']['status'] == 200, f"status {result['recovery']['status']}"),
        check('no question was answered with the daily-cap line', not capped, f'{len(capped)} capped'),
        check('/health stays ok', result['mode'] == 'rules-only' or all(one.get('haiku') == 'ok' for one in health), f'{health}' if health else 'not asked'),
    ]
    result['passed'] = all(one['pass'] for one in result['checks'])
    return result
