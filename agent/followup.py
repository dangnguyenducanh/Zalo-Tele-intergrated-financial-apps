# Follow-ups (docs/02 §2.11.3 `rewrite_question`: "còn tháng trước?" → a question that stands alone). The model is asked only when two things
# are true, and both are decided here by rules: the text starts like a follow-up, and the thread's last answer can be followed. What that
# answer carried (its skill, categories, wallets and period) is read from its own `agentTurns` row, by user and thread, and checked again against
# today's data before the model sees any of it: a deleted category, a disabled skill, or a turn too old is nothing to follow.
from datetime import timedelta

from . import askback
from .tools.period import Period, month_period, to_key, words_of

WINDOW = timedelta(minutes=10)  # the follow-up window of docs/02 §2.11.1 rule 7: an answer to this thread in the last 10 minutes
MARKERS = [('con',), ('the', 'con'), ('vay', 'con'), ('and',), ('also',), ('what', 'about'), ('how', 'about')]  # còn, thế còn, vậy còn, and, also, what about, how about


def is_follow_up(text):
    """The text starts with a follow-up word, without regard to case or accents: "còn tuần trước?", "and last week?"."""
    keys = tuple(to_key(word) for word in words_of(text)[:2])
    return any(keys[:len(marker)] == marker for marker in MARKERS)


def kept(typed, rewritten, before):
    """Whether the model's question still says what the user typed, judged by the rules' own reading of both (graph.read_words): every category and wallet the user's
    words named is in it, the period their words named is its period, and when they named none its period is `before`, the one the previous answer used (None: that answer
    had none, a balance, and there is nothing to keep). A question that fails this would answer something else than what was asked."""
    ids = lambda read: {(one['kind'], one['id']) for one in read['entities']}
    wanted = typed['named'] or before
    return ids(typed) <= ids(rewritten) and (wanted is None or (rewritten['period'].start, rewritten['period'].end) == (wanted.start, wanted.end))


def period_of(calls, today=None):
    """The period the previous turn's tools were given (the first that has one), or None when it had none (a balance) or what it holds is no period
    this service would run. A whole month is a month: that is how a reply names it. Days that end `today` are "N ngày qua"; days that end before it are a range,
    named by their dates ("từ 01/11/2026 đến 15/11/2026", T102), never "N ngày qua"."""
    for call in calls:
        args = call.get('args') or {}
        if 'start' in args and 'end' in args:
            raw = {'start': args['start'], 'end': args['end'], 'unit': 'days', 'name': 'days'}
            period = askback.read_period(raw)
            if period is None:
                return False
            first, last = period.start, period.end
            whole = first.day == 1 and (last + timedelta(days=1)).day == 1 and (first.year, first.month) == (last.year, last.month)
            return (month_period(first.year, first.month, 'month') if whole else Period(first, last, 'day', 'days') if first == last
                    else Period(first, last, 'days', 'days' if last == today else 'range'))
        if 'month' in args:
            try:
                return month_period(int(args['month'][:4]), int(args['month'][5:7]), 'month')
            except (ValueError, TypeError):
                return False
    return None


def carried(state, deps, followable):
    """What the thread's last turn carries, or None when there is nothing to follow. `followable` is {code: Skill}: the skills a free question may find
    and whose tools take no text of the user's. The turn is read from `state['history']` (load_context: this user, this channel, this thread), and its
    categories and wallets must still be live rows of this user. Anything that fails makes it None, never a partial carry."""
    row = state['history'][-1] if state['history'] else None
    if row is None or row.get('trigger') != 'chat' or not row.get('skill') or deps.now() - row['createdAt'] > WINDOW:
        return None
    skill = followable.get(row['skill'])
    calls = row.get('toolCalls') or []
    mine = {'categoryIds': {str(c['_id']): c for c in state['categories']}, 'walletIds': {str(w['_id']): w for w in state['wallets']}}
    ids = {key: [i for call in calls for i in (call.get('args') or {}).get(key, [])] for key in mine}
    period = period_of(calls, state['today'])
    if skill is None or period is False or not calls or any(i not in mine[key] for key, found in ids.items() for i in found):
        return None
    return {'skill': skill, 'question': row.get('standalone') or row.get('question') or '', 'period': period,
            'categories': [mine['categoryIds'][i] for i in dict.fromkeys(ids['categoryIds'])], 'wallets': [mine['walletIds'][i] for i in dict.fromkeys(ids['walletIds'])]}
