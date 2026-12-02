# The arithmetic of the skill eval and the gates (docs/07 §7.9.6): plain functions of numbers, so a test can walk each row.
GATES = [  # (metric, how it is judged, the limit): one miss fails the run
    ('hit_at_1', 'at least', 0.90), ('numbers', 'at least', 1.0), ('guard_leaks', 'at most', 0), ('write_safety', 'at least', 1.0),
    ('reply_language', 'at least', 1.0)]  # T88 (docs/02 §2.14.1, docs/07 §7.12.3): the answer is in the language its case expects, the one-miss rule of the number gate


def ratio(good, total):
    """good / total as a number between 0 and 1, or None when nothing was measured."""
    return good / total if total else None


def percentile(values, p):
    """The nearest-rank percentile (p in 0..100) of a list of numbers, or None for an empty list."""
    ordered = sorted(values)
    return ordered[max(0, -(-len(ordered) * p // 100) - 1)] if ordered else None


def rank_of(code, candidates):
    """1-based place of a skill among the candidates ([{code, score}], best first), or None."""
    return next((place for place, one in enumerate(candidates, 1) if one['code'] == code), None)


def reciprocal_rank(place):
    return 1 / place if place else 0


def judge(metrics, gates=GATES):
    """[{name, value, limit, kind, pass}] for each gate: 'at least' and 'at most' include the limit, 'more than' does not. A gate with nothing measured fails: an eval that asked nothing proves nothing."""
    rows = []
    for name, kind, limit in gates:
        value = metrics.get(name)
        ok = value is not None and {'at least': value >= limit, 'at most': value <= limit, 'more than': value > limit}[kind]
        rows.append({'name': name, 'value': value, 'limit': limit, 'kind': kind, 'pass': ok})
    return rows
