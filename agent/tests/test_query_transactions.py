# query_transactions, the typed query (T65: docs/02 §2.11.3 "Typed query", docs/07 §7.9.2 *typed query*, §2.11.8 "No data leaks between users"),
# on a real mongod as sochitieu_agent. Every figure is worked out here: by hand, or by `oracle_*`, which reads the raw rows with plain Python and
# shares nothing with the compiler. The other users' rows, the drafts and the deleted rows are in the data to be left out.
import json
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
from types import SimpleNamespace

import pytest
from bson import ObjectId

from agent.sync import tool_fields
from agent.tools import default_registry
from agent.tools import query_transactions as qt
from agent.tools.registry import FORBIDDEN_ARGS
from test_new_tools import Spy, call, category
from turn_helpers import NOW, en_money, make_user, vi_money

VN = timezone(timedelta(hours=7))
TODAY = date(2026, 11, 25)  # a Wednesday
CATEGORIES = ('Ăn uống', 'Đi lại', 'Mua sắm', 'Lương')  # Lương is income
WALLETS = ('Cash', 'MoMo')


def at(text):
    return datetime.fromisoformat(text.replace('Z', '+00:00'))


# (UTC instant, category, wallet, amount, note, merchant, status, deleted); the Vietnam day and weekday are in the comment
ROWS = [
    ('2026-10-05T05:00:00Z', 'Ăn uống', 'Cash', 45_000, 'phở bò', None, 'confirmed', False),  # Mon 05/10
    ('2026-10-12T11:30:00Z', 'Ăn uống', 'MoMo', 120_000, 'bún chả Hà Nội', None, 'confirmed', False),  # Mon 12/10 18:30
    ('2026-10-17T03:00:00Z', 'Đi lại', 'Cash', 60_000, 'grab', None, 'confirmed', False),  # Sat 17/10
    ('2026-10-25T04:00:00Z', 'Mua sắm', 'MoMo', 700_000, 'áo', None, 'confirmed', False),  # Sun 25/10
    ('2026-10-31T16:59:59Z', 'Ăn uống', 'Cash', 10_000, 'cafe', None, 'confirmed', False),  # Sat 31/10 23:59:59: still October
    ('2026-10-31T17:00:00Z', 'Ăn uống', 'Cash', 10_001, 'cafe sáng', None, 'confirmed', False),  # Sun 01/11 00:00: November
    ('2026-11-02T01:00:00Z', 'Đi lại', 'Cash', 35_000, 'xe buýt', None, 'confirmed', False),  # Mon 02/11
    ('2026-11-03T12:00:00Z', 'Ăn uống', 'MoMo', 250_000, 'lẩu', 'Lẩu Nấm Ashima', 'confirmed', False),  # Tue 03/11 19:00
    ('2026-11-07T14:00:00Z', 'Mua sắm', 'Cash', 1_500_000, 'giày', 'Shopee', 'confirmed', False),  # Sat 07/11 21:00
    ('2026-11-08T05:00:00Z', 'Ăn uống', 'Cash', 80_000, 'Phở gà', None, 'confirmed', False),  # Sun 08/11
    ('2026-11-15T05:00:00Z', 'Ăn uống', 'MoMo', 55_000, 'pho .* test', None, 'confirmed', False),  # Sun 15/11
    ('2026-11-16T03:00:00Z', 'Đi lại', 'MoMo', 90_000, 'grab', None, 'confirmed', False),  # Mon 16/11
    ('2026-11-18T05:00:00Z', 'Ăn uống', 'Cash', 70_000, 'cơm tấm', None, 'confirmed', False),  # Wed 18/11
    ('2026-11-22T16:59:59Z', 'Ăn uống', 'Cash', 30_000, 'chè', None, 'confirmed', False),  # Sun 22/11 23:59:59: the week of 16/11
    ('2026-11-22T17:00:00Z', 'Ăn uống', 'Cash', 40_000, 'chè khuya', None, 'confirmed', False),  # Mon 23/11 00:00: the week of 23/11
    ('2026-11-24T05:00:00Z', 'Mua sắm', 'MoMo', 300_000, 'sách', None, 'confirmed', False),  # Tue 24/11
    ('2026-11-25T03:00:00Z', 'Ăn uống', 'MoMo', 55_000, 'cafe', None, 'confirmed', False),  # Wed 25/11 10:00
    ('2026-11-25T08:00:00Z', 'Đi lại', 'Cash', 25_000, 'gửi xe', None, 'confirmed', False),  # Wed 25/11 15:00
    ('2026-10-10T05:00:00Z', 'Lương', 'MoMo', 15_000_000, 'lương T10', None, 'confirmed', False),  # Sat 10/10
    ('2026-11-10T05:00:00Z', 'Lương', 'MoMo', 15_000_000, 'lương T11', None, 'confirmed', False),  # Tue 10/11
    ('2026-11-20T05:00:00Z', 'Lương', 'Cash', 2_000_000, 'thưởng', None, 'confirmed', False),  # Fri 20/11
    ('2026-11-10T05:00:00Z', 'Ăn uống', 'Cash', 999_000, 'a draft', None, 'draft', False),  # not confirmed: never counted
    ('2026-11-11T05:00:00Z', 'Ăn uống', 'Cash', 888_000, 'a deleted one', None, 'confirmed', True),  # soft-deleted: never counted
]


def seed(db, user, scale=1):
    """The categories, wallets and ROWS of one user (amounts times `scale`). Returns ({name: id}, the raw documents as inserted: the oracle reads these)."""
    ids = {}
    for name in CATEGORIES:
        ids[name] = db['categories'].insert_one({'userId': user, 'type': 'income' if name == 'Lương' else 'expense', 'names': {'vi': name, 'en': name},
                                                 'keywords': [], 'deletedAt': None}).inserted_id
    for name in WALLETS:
        ids[name] = db['wallets'].insert_one({'userId': user, 'name': name, 'type': 'cash', 'initialBalance': 0, 'deletedAt': None}).inserted_id
    docs = [{'userId': user, 'categoryId': ids[cat], 'walletId': ids[wallet], 'type': 'income' if cat == 'Lương' else 'expense', 'amount': amount * scale, 'note': note,
             'status': status, 'occurredAt': at(when), 'deletedAt': NOW if deleted else None, **({'receipt': {'merchant': merchant}} if merchant else {})}
            for when, cat, wallet, amount, note, merchant, status, deleted in ROWS]
    db['transactions'].insert_many(docs)
    return ids, docs


# ---- the oracle: the same answer from the raw rows, in plain Python ----

def local(doc):
    return doc['occurredAt'].astimezone(VN)


KEY = {
    'none': lambda d: None, 'category': lambda d: str(d['categoryId']), 'wallet': lambda d: str(d['walletId']),
    'day': lambda d: local(d).date().isoformat(), 'week': lambda d: (local(d).date() - timedelta(days=local(d).weekday())).isoformat(),
    'month': lambda d: f'{local(d):%Y-%m}', 'weekday': lambda d: str(local(d).isoweekday()),
}
DEFAULTS = {'measure': 'sum', 'type': 'expense', 'groupBy': 'none', 'order': 'desc', 'orderBy': 'value', 'limit': 5, 'filters': {}}
ADDITIVE = ('sum', 'count', 'avg_per_day')


def half_up(fraction):
    return (2 * fraction.numerator + fraction.denominator) // (2 * fraction.denominator)


def oracle_pick(docs, user, spec):
    """The user's confirmed, live rows over the Vietnam days of the period that pass every filter."""
    first, last = date.fromisoformat(spec['period']['from']), date.fromisoformat(spec['period']['to'])
    start = datetime(first.year, first.month, first.day, tzinfo=VN)
    stop = datetime(last.year, last.month, last.day, tzinfo=VN) + timedelta(days=1)
    f = spec['filters']
    out = []
    for d in docs:
        if d['userId'] != user or d['status'] != 'confirmed' or d['deletedAt'] is not None or not start <= d['occurredAt'] < stop:
            continue
        if f.get('categoryIds') and str(d['categoryId']) not in f['categoryIds']:
            continue
        if not f.get('categoryIds') and spec['type'] != 'both' and d['type'] != spec['type']:
            continue
        if f.get('walletIds') and str(d['walletId']) not in f['walletIds']:
            continue
        if f.get('weekdays') and local(d).isoweekday() not in f['weekdays']:
            continue
        if f.get('minAmount') and d['amount'] < f['minAmount'] or f.get('maxAmount') and d['amount'] > f['maxAmount']:
            continue
        if f.get('text') and not any(f['text'].lower() in words.lower() for words in (d['note'], (d.get('receipt') or {}).get('merchant') or '')):
            continue
        out.append(d)
    return out


def oracle_measure(name, docs, days):
    amounts = [d['amount'] for d in docs]
    if name == 'sum':
        return sum(amounts)
    if name == 'count':
        return len(amounts)
    if name == 'net':
        return sum(d['amount'] if d['type'] == 'income' else -d['amount'] for d in docs)
    if name == 'avg_per_day':
        return half_up(Fraction(sum(amounts), days))
    if not amounts:
        return None
    return half_up(Fraction(sum(amounts), len(amounts))) if name == 'avg' else max(amounts)


def oracle_rows(docs, user, spec):
    """([(key, value, percent)] of the rows that come back, total): groups, values, percent of the whole and total over EVERY group, then the order and the limit."""
    spec = DEFAULTS | spec
    first, last = date.fromisoformat(spec['period']['from']), date.fromisoformat(spec['period']['to'])
    days = (last - first).days + 1
    groups = {}
    for d in oracle_pick(docs, user, spec):
        groups.setdefault(KEY[spec['groupBy']](d), []).append(d)
    if spec['groupBy'] == 'none':
        groups = groups or {None: []}
    sums = {k: len(v) if spec['measure'] == 'count' else sum(d['amount'] for d in v) for k, v in groups.items()}  # what a share is a share of: rows, or dong
    values = {k: oracle_measure(spec['measure'], v, days) for k, v in groups.items()}
    grouped_total = sum(sums.values())
    total = None
    if spec['groupBy'] != 'none' and spec['measure'] in ADDITIVE:
        total = half_up(Fraction(grouped_total, days)) if spec['measure'] == 'avg_per_day' else sum(values.values())
    reverse = spec['order'] == 'desc'
    exact = {k: Fraction(sums[k], days) if spec['measure'] == 'avg_per_day' else Fraction(sums[k], len(v) or 1) if spec['measure'] == 'avg' else values[k] for k, v in groups.items()}  # the order is of the exact figure: two groups that show 179 ₫ are still told apart
    if spec['orderBy'] == 'key':
        ordered = sorted(groups, key=lambda k: k, reverse=reverse)
    else:
        ordered = sorted(groups, key=lambda k: (-exact[k] if reverse else exact[k], k or ''))
    shown = []
    for k in ordered[:spec['limit']]:
        percent = (200 * sums[k] + grouped_total) // (2 * grouped_total) if spec['groupBy'] != 'none' and spec['measure'] in ADDITIVE else None
        shown.append((k, values[k], percent))
    return shown, total


def ir(**fields):
    return {'kind': 'aggregate', 'period': {'from': '2026-10-01', 'to': '2026-11-25'}} | fields


def run(mongo, agent_db, user, args, **options):
    return call(mongo, agent_db.name, user, 'query_transactions', args, **options)


def figures(result):
    return [(r['key'], r['value'], r['percent']) for r in result.data['rows']]


def reads_of_transactions(spy):
    return [c for name, c in spy.commands if c.get('aggregate') == 'transactions' or c.get('find') == 'transactions']


# ---- TC-F14-120: every rejection ----

NOV = {'from': '2026-11-01', 'to': '2026-11-25'}
REJECTED = [
    ('an unknown field', ir(foo=1), 'INVALID_ARGS'),
    ('an unknown field in filters', ir(filters={'owner': 'x'}), 'INVALID_ARGS'),
    ('an unknown field in the period', ir(period=NOV | {'tz': 'UTC'}), 'INVALID_ARGS'),
    ('no period', {'kind': 'aggregate'}, 'INVALID_ARGS'),
    ('no kind', {'period': NOV}, 'INVALID_ARGS'),
    ('from after to', ir(period={'from': '2026-11-25', 'to': '2026-11-01'}), 'INVALID_ARGS'),
    ('a day that does not exist', ir(period={'from': '2026-02-30', 'to': '2026-11-01'}), 'INVALID_ARGS'),
    ('a span of 401 days', ir(period={'from': (TODAY - timedelta(days=400)).isoformat(), 'to': TODAY.isoformat()}), 'INVALID_ARGS'),
    ('to after today', ir(period={'from': '2026-11-01', 'to': '2026-11-26'}), 'AfterToday'),
    ('a month still to come', ir(period={'from': '2026-12-01', 'to': '2026-12-31'}), 'AfterToday'),
    ('min above max', ir(filters={'minAmount': 500_000, 'maxAmount': 100_000}), 'INVALID_ARGS'),
    ('a min of 0', ir(filters={'minAmount': 0}), 'INVALID_ARGS'),
    ('a max above MAX_MONEY', ir(filters={'maxAmount': 10_000_000_000_001}), 'INVALID_ARGS'),
    ('an amount with cents', ir(filters={'minAmount': 1.5}), 'INVALID_ARGS'),
    ('an id that is no ObjectId', ir(filters={'categoryIds': ['not-an-id']}), 'INVALID_ARGS'),
    ('an id as an operator', ir(filters={'categoryIds': [{'$ne': None}]}), 'INVALID_ARGS'),
    ('21 categories', ir(filters={'categoryIds': [str(ObjectId()) for _ in range(21)]}), 'INVALID_ARGS'),
    ('weekday 0', ir(filters={'weekdays': [0]}), 'INVALID_ARGS'),
    ('weekday 8', ir(filters={'weekdays': [8]}), 'INVALID_ARGS'),
    ('an empty text', ir(filters={'text': '  '}), 'INVALID_ARGS'),
    ('a text of 51 characters', ir(filters={'text': 'x' * 51}), 'INVALID_ARGS'),
    ('a text that is an object', ir(filters={'text': {'$regex': '.*'}}), 'INVALID_ARGS'),
    ('a text with a NUL', ir(filters={'text': 'ab\x00cd'}), 'INVALID_ARGS'),
    ('an unknown measure', ir(measure='median'), 'INVALID_ARGS'),
    ('an unknown groupBy', ir(groupBy='hour'), 'INVALID_ARGS'),
    ('an unknown type', ir(type='transfer'), 'INVALID_ARGS'),
    ('an unknown kind', ir(kind='delete'), 'INVALID_ARGS'),
    ('an unknown order', ir(order='random'), 'INVALID_ARGS'),
    ('an unknown orderBy', ir(orderBy='amount'), 'INVALID_ARGS'),
    ('an unknown compareTo', ir(compareTo='next_period'), 'INVALID_ARGS'),
    ('a limit of 0', ir(limit=0), 'INVALID_ARGS'),
    ('a negative limit', ir(limit=-1), 'INVALID_ARGS'),
    ('a list that groups', ir(kind='list', groupBy='category'), 'INVALID_ARGS'),
    ('a list that compares', ir(kind='list', compareTo='previous_period'), 'INVALID_ARGS'),
    ('a comparison by day', ir(groupBy='day', compareTo='previous_period'), 'INVALID_ARGS'),
]


@pytest.mark.parametrize('name,args,error', REJECTED, ids=[case[0] for case in REJECTED])
def test_every_bad_query_is_refused_and_nothing_is_read(mongo, world, agent_db, name, args, error):
    """TC-F14-120 A query with an unknown field, from after to, a 401-day span, to after today, min above max, a bad id or text, an unknown word or a contradictory combination is refused with its reason and not one transaction is read"""
    user = make_user(world)
    seed(world, user)
    spy = Spy()
    result = run(mongo, agent_db, user, args, spy=spy)
    assert (result.ok, result.error, result.data, result.facts) == (False, error, {}, [])
    assert reads_of_transactions(spy) == []


def test_another_users_deleted_and_unknown_ids_are_refused_before_any_transaction_is_read(mongo, world, agent_db):
    """TC-F14-120 Another user's category or wallet id, a deleted category of the user's own and an id nobody has give NotYours, and no transaction is read"""
    a, b = make_user(world), make_user(world, email='b@example.com')
    seed(world, a)
    theirs, _ = seed(world, b)
    gone = category(world, a, 'Cũ', deleted=True)
    spy = Spy()
    for filters in ({'categoryIds': [str(theirs['Ăn uống'])]}, {'walletIds': [str(theirs['MoMo'])]}, {'categoryIds': [str(gone)]}, {'walletIds': [str(ObjectId())]}):
        result = run(mongo, agent_db, a, ir(filters=filters), spy=spy)
        assert (result.ok, result.error, result.facts) == (False, 'NotYours', [])
    mixed = run(mongo, agent_db, a, ir(filters={'categoryIds': [str(ObjectId()), str(theirs['Đi lại'])]}), spy=spy)  # one bad id spoils the lot
    assert mixed.error == 'NotYours' and reads_of_transactions(spy) == []


def test_the_edges_that_are_allowed_are_allowed(mongo, world, agent_db):
    """TC-F14-120 A span of exactly 400 days, to = today, from = to, min = max, a limit of 50 (it becomes 20), 20 ids and the whole filter set are accepted"""
    user = make_user(world)
    ids, _ = seed(world, user)
    edges = [
        ir(period={'from': (TODAY - timedelta(days=399)).isoformat(), 'to': TODAY.isoformat()}),
        ir(period={'from': TODAY.isoformat(), 'to': TODAY.isoformat()}),
        ir(filters={'minAmount': 50_000, 'maxAmount': 50_000}),
        ir(limit=50),
        ir(filters={'categoryIds': [str(ids['Ăn uống'])] * 20}),
        ir(filters={'categoryIds': [str(ids['Ăn uống'])], 'walletIds': [str(ids['Cash'])], 'weekdays': [1, 2, 3, 4, 5, 6, 7], 'minAmount': 1, 'maxAmount': 10_000_000_000_000, 'text': 'cafe'}),
    ]
    for args in edges:
        assert run(mongo, agent_db, user, args).ok, args
    assert run(mongo, agent_db, user, ir(limit=50)).args['limit'] == 20  # the clamp of every tool
    assert run(mongo, agent_db, user, ir(period=NOV)).args['period'] == NOV  # logged the way the model sent it: `from`, not `from_`


# ---- TC-F14-121: the pipeline our compiler builds ----

def stub_ctx():
    return SimpleNamespace(user_id=ObjectId(), today=TODAY, language='vi')


def operators(pipeline):
    return [next(iter(stage)) for stage in pipeline]


def every_key(value):
    if isinstance(value, dict):
        for key, inner in value.items():
            yield key
            yield from every_key(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from every_key(inner)


GRID = [ir(measure=m, groupBy=g, type='both' if m == 'net' else 'expense', limit=3) for m in ('sum', 'count', 'avg', 'max', 'net', 'avg_per_day')
        for g in ('none', 'category', 'wallet', 'day', 'week', 'month', 'weekday')] + [
    ir(kind='list'), ir(kind='list', order='asc', orderBy='key'),
    ir(filters={'categoryIds': [str(ObjectId())], 'walletIds': [str(ObjectId())], 'weekdays': [6, 7], 'minAmount': 1, 'maxAmount': 9, 'text': '.*$where'}),
    ir(compareTo='previous_period', groupBy='category'),
]


@pytest.mark.parametrize('args', GRID, ids=[f"{a['kind']}-{a.get('measure', '')}-{a.get('groupBy', '')}-{n}" for n, a in enumerate(GRID)])
def test_every_pipeline_starts_with_the_users_confirmed_live_rows_and_uses_only_the_safe_stages(args):
    """TC-F14-121 For every measure and grouping and for a list, the compiled pipeline's first stage is one $match on the context's userId, status confirmed and deletedAt null, in the Vietnam days asked for; every stage is $match, $group, $setWindowFields, $addFields, $sort, $limit or $project and no key is a code or a join operator"""
    ctx = stub_ctx()
    query = qt.QueryIR(**args)
    pipeline = qt.compile_pipeline(ctx, query, date(2026, 10, 1), date(2026, 11, 25), query.limit)
    assert operators(pipeline)[0] == '$match' and list(pipeline[0]) == ['$match']
    match = pipeline[0]['$match']
    assert list(match)[:3] == ['userId', 'status', 'deletedAt'] and match['userId'] == ctx.user_id and match['status'] == 'confirmed' and match['deletedAt'] is None
    assert match['occurredAt'] == {'$gte': datetime(2026, 9, 30, 17, tzinfo=timezone.utc), '$lt': datetime(2026, 11, 25, 17, tzinfo=timezone.utc)}  # 01/10 00:00 and 26/11 00:00 +07
    assert set(operators(pipeline)) <= {'$match', '$group', '$setWindowFields', '$addFields', '$sort', '$limit', '$project'}
    assert not set(every_key(pipeline)) & {'$where', '$function', '$accumulator', '$lookup', '$unionWith', '$out', '$merge', '$graphLookup'}
    assert operators(pipeline).count('$match') == 1 and operators(pipeline).count('$limit') == 1


def test_the_limit_comes_after_the_totals_and_the_shares_and_a_list_has_its_limit_before_its_project(mongo, world, agent_db):
    """TC-F14-121 A grouped sum is $match, $group, the total over every group, the share, $sort, then $limit last; a list is $match, $sort, $limit, $project; a comparison's other period is the same without a limit"""
    ctx = stub_ctx()
    first, last = date(2026, 11, 1), date(2026, 11, 25)
    grouped = qt.compile_pipeline(ctx, qt.QueryIR(**ir(groupBy='category', limit=2)), first, last, 2)
    assert operators(grouped) == ['$match', '$group', '$setWindowFields', '$addFields', '$sort', '$limit'] and grouped[-1] == {'$limit': 2}
    assert 'total' in grouped[2]['$setWindowFields']['output'] and 'percent' in grouped[3]['$addFields']
    assert operators(qt.compile_pipeline(ctx, qt.QueryIR(**ir(kind='list', limit=4)), first, last, 4)) == ['$match', '$sort', '$limit', '$project']
    assert operators(qt.compile_pipeline(ctx, qt.QueryIR(**ir(groupBy='none')), first, last, 5)) == ['$match', '$group', '$sort', '$limit']  # one group: no share
    assert operators(qt.compile_pipeline(ctx, qt.QueryIR(**ir(groupBy='category')), first, last, None)) == ['$match', '$group']  # the other period of a comparison
    user = make_user(world)
    seed(world, user)
    spy = Spy()
    assert run(mongo, agent_db, user, ir(groupBy='category', limit=2), spy=spy).ok
    [command] = reads_of_transactions(spy)
    assert command['maxTimeMS'] == 5000 and command['pipeline'][0]['$match']['userId'] == user and command['pipeline'][0]['$match']['status'] == 'confirmed'
    assert operators(command['pipeline'])[-1] == '$limit'


def test_a_comparison_and_a_list_run_with_the_time_limit_too(mongo, world, agent_db):
    """TC-F14-121 Every command sent to `transactions` carries maxTimeMS 5000 and starts with the user's $match, also the second one of a comparison and a list's"""
    user = make_user(world)
    seed(world, user)
    spy = Spy()
    assert run(mongo, agent_db, user, ir(period={'from': '2026-11-23', 'to': TODAY.isoformat()}, groupBy='category', compareTo='previous_period'), spy=spy).ok
    assert run(mongo, agent_db, user, ir(kind='list', limit=5), spy=spy).ok
    commands = reads_of_transactions(spy)
    assert len(commands) == 3
    for command in commands:
        assert command['maxTimeMS'] == 5000 and next(iter(command['pipeline'][0])) == '$match' and command['pipeline'][0]['$match']['userId'] == user
    assert commands[1]['pipeline'][0]['$match']['occurredAt']['$lt'] == datetime(2026, 11, 18, 17, tzinfo=timezone.utc)  # 16-18/11, the week before Mon 23-Wed 25/11


# ---- TC-F14-122: results against the oracle ----

MEASURES = ('sum', 'count', 'avg', 'max', 'net', 'avg_per_day')
GROUPS = ('none', 'category', 'wallet', 'day', 'week', 'month', 'weekday')


@pytest.mark.parametrize('measure', MEASURES)
@pytest.mark.parametrize('group', GROUPS)
def test_every_measure_and_grouping_gives_what_the_raw_rows_add_up_to(mongo, world, agent_db, measure, group):
    """TC-F14-122 Over 01/10-25/11 (56 days) each measure of each grouping, with the limit 3 and 20, gives the rows, values, shares and total that plain Python works out from the raw rows (drafts, deleted rows and the other user's rows left out)"""
    a, b = make_user(world), make_user(world, email='b@example.com')
    _, docs = seed(world, a)
    _, other = seed(world, b, scale=3)
    for limit in (3, 20):
        spec = ir(measure=measure, groupBy=group, type='both' if measure == 'net' else 'expense', limit=limit)
        result = run(mongo, agent_db, a, spec)
        want, total = oracle_rows(docs + other, a, spec)
        assert result.ok, result.error
        assert figures(result) == want, (measure, group, limit)
        assert result.data['total'] == total


def test_the_filters_each_narrow_the_rows_like_the_oracle(mongo, world, agent_db):
    """TC-F14-122 Categories, wallets, weekdays, a minimum, a maximum, a text on the note or the merchant, the income type and 'both' each give what the raw rows say, alone and together"""
    user = make_user(world)
    ids, docs = seed(world, user)
    named = lambda *names: [str(ids[n]) for n in names]  # noqa: E731
    cases = [
        {'categoryIds': named('Ăn uống')}, {'categoryIds': named('Ăn uống', 'Mua sắm')}, {'walletIds': named('MoMo')}, {'weekdays': [6, 7]}, {'weekdays': [1]},
        {'minAmount': 100_000}, {'maxAmount': 50_000}, {'minAmount': 45_000, 'maxAmount': 120_000}, {'text': 'cafe'}, {'text': 'CAFE'}, {'text': 'ashima'}, {'text': 'shopee'},
        {'text': 'grab'}, {'categoryIds': named('Ăn uống'), 'walletIds': named('Cash'), 'weekdays': [7], 'minAmount': 30_000},
    ]
    for filters in cases:
        for kind in ('expense', 'income', 'both'):
            spec = ir(measure='count', type=kind, filters=filters)
            assert figures(run(mongo, agent_db, user, spec)) == oracle_rows(docs, user, spec)[0], (filters, kind)
    # income by category: the category's own type decides, `type` is ignored (as in get_category_totals and list_transactions)
    salary = ir(measure='sum', type='expense', filters={'categoryIds': named('Lương')})
    assert figures(run(mongo, agent_db, user, salary)) == [(None, 32_000_000, None)] == oracle_rows(docs, user, salary)[0]


def test_by_hand_the_biggest_weekday_sorts_by_value_and_the_net_and_the_average_round_half_up(mongo, world, agent_db):
    """TC-F14-122 Worked out by hand from the rows: Nov 1-25 spending 2.540.001 ₫ in 13 rows, 195.385 ₫ a row, 101.600 ₫ a day, 1.500.000 ₫ at most, net 14.459.999 ₫; the 31/10 and 01/11 cafés (10.000 and 10.001) average 10.001, the half rounded up"""
    user = make_user(world)
    seed(world, user)
    november = {'period': NOV}
    one = lambda **over: run(mongo, agent_db, user, ir(**november, **over)).data['rows'][0]['value']  # noqa: E731
    assert one() == 2_540_001 and one(measure='count') == 13 and one(measure='max') == 1_500_000
    assert one(measure='avg') == 195_385  # 195.384,69
    assert one(measure='avg_per_day') == 101_600  # 2.540.001 / 25 = 101.600,04
    assert one(measure='net', type='both') == 14_459_999  # the salary 15.000.000 (10/11) and the bonus 2.000.000 (20/11) less the spending
    assert one(measure='sum', type='income') == 17_000_000
    cafe = run(mongo, agent_db, user, ir(period={'from': '2026-10-31', 'to': '2026-11-01'}, measure='avg', filters={'text': 'cafe'}))
    assert cafe.data['rows'][0]['value'] == 10_001  # (10.000 + 10.001) / 2 = 10.000,5
    nothing = run(mongo, agent_db, user, ir(period={'from': '2026-09-01', 'to': '2026-09-30'}, measure='max'))
    assert nothing.ok and nothing.data['rows'] == [{'key': None, 'label': 'Giao dịch chi lớn nhất', 'value': None, 'percent': None, 'previous': None}]
    assert nothing.facts[-1]['display'] == 'không có giao dịch nào'
    assert run(mongo, agent_db, user, ir(period={'from': '2026-09-01', 'to': '2026-09-30'})).data['rows'][0]['value'] == 0  # the sum of nothing is 0


# ---- TC-F14-123: the totals and shares, then the limit ----

def test_the_total_and_the_shares_cover_every_group_and_not_only_the_ones_shown(mongo, world, agent_db):
    """TC-F14-123 Spending by weekday 01/10-25/11 is Sat 1.570.000, Sun 875.001, Tue 550.000, Mon 330.000, Wed 150.000 (total 3.475.001): with limit 2 the two shown are 45 % and 25 % of 3.475.001, and the total is 3.475.001 not 2.445.001"""
    user = make_user(world)
    seed(world, user)
    result = run(mongo, agent_db, user, ir(groupBy='weekday', limit=2))
    assert [(r['key'], r['label'], r['value'], r['percent']) for r in result.data['rows']] == [('6', 'Thứ bảy', 1_570_000, 45), ('7', 'Chủ nhật', 875_001, 25)]
    assert result.data['total'] == 3_475_001
    assert [(f['id'], f['label'], f['display']) for f in result.facts] == [
        ('period', 'Kỳ', '01/10/2026–25/11/2026'),
        ('6', 'Thứ bảy', f'{vi_money(1_570_000)} (45%)'), ('7', 'Chủ nhật', f'{vi_money(875_001)} (25%)'),
        ('total', 'Tổng chi', vi_money(3_475_001))]


def test_the_biggest_month_or_weekday_sorts_by_value_not_by_date(mongo, world, agent_db):
    """TC-F14-123 orderBy value desc limit 1 gives the biggest weekday (Saturday), not Monday; orderBy key asc gives Monday first, then Tuesday; months by key run in order and asc by value starts with October"""
    user = make_user(world)
    seed(world, user)
    biggest = run(mongo, agent_db, user, ir(groupBy='weekday', limit=1, order='desc', orderBy='value'))
    assert [r['key'] for r in biggest.data['rows']] == ['6'] and biggest.data['total'] == 3_475_001
    in_order = run(mongo, agent_db, user, ir(groupBy='weekday', limit=2, order='asc', orderBy='key'))
    assert [r['key'] for r in in_order.data['rows']] == ['1', '2']
    months = run(mongo, agent_db, user, ir(groupBy='month', order='asc', orderBy='key'))
    assert [(r['key'], r['label'], r['value']) for r in months.data['rows']] == [('2026-10', 'Tháng 10/2026', 935_000), ('2026-11', 'Tháng 11/2026', 2_540_001)]
    smallest = run(mongo, agent_db, user, ir(groupBy='month', order='asc', orderBy='value', limit=1))
    assert [r['key'] for r in smallest.data['rows']] == ['2026-10']
    weeks = run(mongo, agent_db, user, ir(period={'from': '2026-11-16', 'to': '2026-11-25'}, groupBy='week', order='asc', orderBy='key'))
    assert [(r['key'], r['value']) for r in weeks.data['rows']] == [('2026-11-16', 90_000 + 70_000 + 30_000), ('2026-11-23', 40_000 + 300_000 + 55_000 + 25_000)]  # Sun 23:59:59 and Mon 00:00
    assert weeks.facts[1]['label'] == 'Tuần từ 16/11/2026'


def test_a_share_is_a_whole_percent_rounded_half_up_and_a_count_has_its_own_unit(mongo, world, agent_db):
    """TC-F14-123 1 of 8 is 13 % (12,5), 3 of 8 is 38 % (37,5); a count shows '3 giao dịch' and in English '1 transaction' and '3 transactions'; the sum of 0 is shown 0 ₫"""
    user = make_user(world)
    a, b = category(world, user, 'A'), category(world, user, 'B')
    for cat, amount in ((a, 100), (b, 100), (b, 100), (b, 100), (a, 100), (a, 100), (a, 100), (a, 100)):  # A has 5, B has 3
        world['transactions'].insert_one({'userId': user, 'walletId': ObjectId(), 'categoryId': cat, 'type': 'expense', 'amount': amount, 'note': '', 'status': 'confirmed',
                                          'occurredAt': at('2026-11-10T05:00:00Z'), 'deletedAt': None})
    counts = run(mongo, agent_db, user, ir(period=NOV, groupBy='category', measure='count'))
    assert [(r['value'], r['percent']) for r in counts.data['rows']] == [(5, 63), (3, 38)]  # 62,5 and 37,5
    assert [f['display'] for f in counts.facts[1:]] == ['5 giao dịch (63%)', '3 giao dịch (38%)', '8 giao dịch']
    english = run(mongo, agent_db, user, ir(period={'from': '2026-11-10', 'to': '2026-11-10'}, measure='count', filters={'categoryIds': [str(a)], 'maxAmount': 99}), language='en')
    assert english.facts[-1]['display'] == '0 transactions'
    one = run(mongo, agent_db, user, ir(period=NOV, measure='count', filters={'weekdays': [2], 'categoryIds': [str(b)], 'minAmount': 100, 'maxAmount': 100, 'text': None}), language='en')
    assert one.facts[-1]['display'] == '3 transactions'
    world['transactions'].delete_many({'userId': user, 'categoryId': b})
    assert run(mongo, agent_db, user, ir(period=NOV, measure='count', filters={'categoryIds': [str(b)]}), language='en').facts[-1]['display'] == '0 transactions'
    assert run(mongo, agent_db, user, ir(period=NOV, filters={'categoryIds': [str(b)]}), language='en').facts[-1]['display'] == '₫0'


# ---- TC-F14-124: compareTo ----

def test_the_week_so_far_is_compared_with_the_week_before_and_the_change_is_said_in_words(mongo, world, agent_db):
    """TC-F14-124 Mon 23 - Wed 25/11 spent 420.000 ₫ against 160.000 ₫ on Mon 16 - Wed 18/11: up 260.000 ₫ (+162,5 %); in English '₫420,000 vs ₫160,000, up ₫260,000 (+162.5%)'"""
    user = make_user(world)
    seed(world, user)
    week = ir(period={'from': '2026-11-23', 'to': '2026-11-25'}, compareTo='previous_period')
    result = run(mongo, agent_db, user, week)
    assert result.data['rows'] == [{'key': None, 'label': 'Tổng chi', 'value': 420_000, 'percent': None, 'previous': 160_000}]
    assert result.data['previous'] == {'from': '2026-11-16', 'to': '2026-11-18'}
    assert [(f['id'], f['label'], f['display']) for f in result.facts] == [
        ('period', 'Kỳ', '23/11/2026–25/11/2026'), ('previous', 'Kỳ trước', '16/11/2026–18/11/2026'),
        ('value', 'Tổng chi', f'{vi_money(420_000)} so với {vi_money(160_000)}, tăng {vi_money(260_000)} (+162,5%)')]
    english = run(mongo, agent_db, user, week, language='en')
    assert english.facts[-1]['display'] == f'{en_money(420_000)} vs {en_money(160_000)}, up {en_money(260_000)} (+162.5%)'
    assert [f['label'] for f in english.facts] == ['Period', 'Period before', 'Total expense']


def test_a_month_so_far_meets_the_same_days_of_the_month_before(mongo, world, agent_db):
    """TC-F14-124 01-25/11 (2.540.001 ₫) against 01-25/10 (925.000 ₫: the 10.000 café of the 31st is not in it), up 1.615.001 ₫ (+174,6 %), with previous_period (the 1st means a month) and with same_days_last_month; the whole of October meets 01-30/09"""
    user = make_user(world)
    seed(world, user)
    for compare in ('previous_period', 'same_days_last_month'):
        result = run(mongo, agent_db, user, ir(period=NOV, compareTo=compare))
        assert (result.data['rows'][0]['value'], result.data['rows'][0]['previous'], result.data['previous']) == (2_540_001, 925_000, {'from': '2026-10-01', 'to': '2026-10-25'})
        assert result.facts[-1]['display'] == f'{vi_money(2_540_001)} so với {vi_money(925_000)}, tăng {vi_money(1_615_001)} (+174,6%)'
    october = run(mongo, agent_db, user, ir(period={'from': '2026-10-01', 'to': '2026-10-31'}, compareTo='previous_period'))
    assert (october.data['rows'][0]['value'], october.data['rows'][0]['previous'], october.data['previous']) == (935_000, 0, {'from': '2026-09-01', 'to': '2026-09-30'})
    assert october.facts[-1]['display'] == f'{vi_money(935_000)}, kỳ trước không có số liệu'


def test_a_grouped_comparison_shows_the_other_periods_figure_of_each_row_shown_and_a_cut_row_is_still_in_the_total(mongo, world, agent_db):
    """TC-F14-124 By category with limit 2: Mua sắm 300.000 ₫ (71 %, nothing before), Ăn uống 95.000 ₫ (23 %) against 70.000 ₫ up 25.000 ₫ (+35,7 %); Đi lại 25.000 ₫ is cut but the total is 420.000 ₫"""
    user = make_user(world)
    seed(world, user)
    result = run(mongo, agent_db, user, ir(period={'from': '2026-11-23', 'to': '2026-11-25'}, groupBy='category', compareTo='previous_period', limit=2))
    assert [(r['label'], r['value'], r['percent'], r['previous']) for r in result.data['rows']] == [('Mua sắm', 300_000, 71, 0), ('Ăn uống', 95_000, 23, 70_000)]
    assert [f['display'] for f in result.facts[2:]] == [
        f'{vi_money(300_000)} (71%), kỳ trước không có số liệu',
        f'{vi_money(95_000)} (23%) so với {vi_money(70_000)}, tăng {vi_money(25_000)} (+35,7%)',
        vi_money(420_000)]
    assert result.data['total'] == 420_000


def test_a_comparison_never_reads_another_users_rows(mongo, world, agent_db):
    """TC-F14-124 The second query of a comparison is scoped to the same user: with another user's rows tripled, the user's own two figures are unchanged"""
    a, b = make_user(world), make_user(world, email='b@example.com')
    seed(world, a)
    seed(world, b, scale=3)
    spy = Spy()
    result = run(mongo, agent_db, a, ir(period={'from': '2026-11-23', 'to': '2026-11-25'}, compareTo='previous_period'), spy=spy)
    assert (result.data['rows'][0]['value'], result.data['rows'][0]['previous']) == (420_000, 160_000)
    assert [c['pipeline'][0]['$match']['userId'] for c in reads_of_transactions(spy)] == [a, a]


# ---- TC-F14-125: a list ----

def test_a_list_gives_the_biggest_or_the_latest_rows_with_their_filters(mongo, world, agent_db):
    """TC-F14-125 The 3 biggest expenses of November are 1.500.000, 300.000 and 250.000 ₫ (labelled with day, category and note); the latest 2 are the 25th's rows; 'above 200.000 ₫' gives 3 rows; the draft and the deleted row never show"""
    user = make_user(world)
    seed(world, user)
    biggest = run(mongo, agent_db, user, ir(kind='list', period=NOV, limit=3))
    assert [f['display'] for f in biggest.facts[1:]] == [vi_money(1_500_000), vi_money(300_000), vi_money(250_000)]
    assert [f['label'] for f in biggest.facts[1:]] == ['07/11 · Mua sắm · giày', '24/11 · Mua sắm · sách', '03/11 · Ăn uống · lẩu']
    assert [r['amount'] for r in biggest.data['transactions']] == [1_500_000, 300_000, 250_000]
    assert set(biggest.data['transactions'][0]) == {'id', 'type', 'amount', 'occurredAt', 'categoryId', 'walletId'}
    latest = run(mongo, agent_db, user, ir(kind='list', period=NOV, orderBy='key', limit=2))
    assert [f['label'] for f in latest.facts[1:]] == ['25/11 · Đi lại · gửi xe', '25/11 · Ăn uống · cafe']
    oldest = run(mongo, agent_db, user, ir(kind='list', period=NOV, orderBy='key', order='asc', limit=2))
    assert [f['label'] for f in oldest.facts[1:]] == ['01/11 · Ăn uống · cafe sáng', '02/11 · Đi lại · xe buýt']  # 00:00 on the 1st is November
    above = run(mongo, agent_db, user, ir(kind='list', period=NOV, limit=20, filters={'minAmount': 200_000}))
    assert [r['amount'] for r in above.data['transactions']] == [1_500_000, 300_000, 250_000]
    assert all(r['amount'] not in (999_000, 888_000) for r in run(mongo, agent_db, user, ir(kind='list', period=NOV, limit=20, type='both')).data['transactions'])


def test_a_list_is_never_longer_than_20_and_says_so_when_there_is_nothing(mongo, world, agent_db):
    """TC-F14-125 A limit of 50 returns 20 of 22 rows; a period with nothing gives the one line 'không có giao dịch nào' (en 'no transactions') and still names the period"""
    user = make_user(world)
    food = category(world, user, 'Ăn uống')
    for n in range(22):
        world['transactions'].insert_one({'userId': user, 'walletId': ObjectId(), 'categoryId': food, 'type': 'expense', 'amount': 1_000 * (n + 1), 'note': '', 'status': 'confirmed',
                                          'occurredAt': at('2026-11-03T05:00:00Z'), 'deletedAt': None})
    long = run(mongo, agent_db, user, ir(kind='list', period=NOV, limit=50))
    assert len(long.data['transactions']) == 20 and long.data['transactions'][0]['amount'] == 22_000
    empty = run(mongo, agent_db, user, ir(kind='list', period={'from': '2026-09-01', 'to': '2026-09-30'}), language='en')
    assert empty.ok and empty.data['transactions'] == [] and [(f['id'], f['display']) for f in empty.facts] == [('period', '01/09/2026–30/09/2026'), ('none', 'no transactions')]


# ---- TC-F14-126: the facts say the period and the filter ----

def test_the_reply_names_the_filters_it_used(mongo, world, agent_db):
    """TC-F14-126 With a category, a wallet, weekdays, an amount range and a text, one 'Điều kiện' fact lists them all in the user's language (en 'Conditions'), by the names the user sees"""
    user = make_user(world)
    ids, _ = seed(world, user)
    filters = {'categoryIds': [str(ids['Ăn uống'])], 'walletIds': [str(ids['Cash'])], 'weekdays': [6, 7], 'minAmount': 30_000, 'maxAmount': 100_000, 'text': 'chè'}
    result = run(mongo, agent_db, user, ir(period=NOV, filters=filters))
    assert result.ok and [f['id'] for f in result.facts] == ['period', 'filters', 'value']
    assert result.facts[1]['label'] == 'Điều kiện'
    assert result.facts[1]['display'] == f'Ăn uống · Cash · Thứ bảy, Chủ nhật · từ {vi_money(30_000)} đến {vi_money(100_000)} · có chữ "chè"'
    assert result.facts[2]['display'] == vi_money(30_000)  # the Sunday 22/11 23:59:59 chè (the Monday's chè khuya is not a weekend row)
    english = run(mongo, agent_db, user, ir(period=NOV, filters=filters | {'minAmount': 30_000, 'maxAmount': None}), language='en')
    assert [f['label'] for f in english.facts[:2]] == ['Period', 'Conditions']
    assert english.facts[1]['display'] == f'Ăn uống · Cash · Saturday, Sunday · at least {en_money(30_000)} · containing "chè"'
    assert 'filters' not in [f['id'] for f in run(mongo, agent_db, user, ir(period=NOV)).facts]
    world['categories'].update_one({'_id': ids['Mua sắm']}, {'$set': {'deletedAt': NOW}})  # deleted after the rows were written: its rows still count and are still named
    by = run(mongo, agent_db, user, ir(period=NOV, groupBy='category', limit=20))
    assert [r['label'] for r in by.data['rows']][:2] == ['Mua sắm', 'Ăn uống']


# ---- TC-F14-127: a hostile text ----

HOSTILE = ['.*', '.', '^pho', 'pho$', 'a|b', '(', ')', '[', ']', '{1,2}', '\\', '*', '+', '?', '(?i)pho', '(a+)+$', '$where', '{"$ne": null}', '$ne', "'; db.dropDatabase(); //",
           '\\d', '[a-z]+', '.*|', 'phở', 'CAFE', 'Pho .*']


@pytest.mark.parametrize('text', HOSTILE)
def test_a_text_filter_is_a_literal_and_never_a_pattern(mongo, world, agent_db, text):
    """TC-F14-127 Whatever the text holds (regex, operators, quotes, a backslash, a lone bracket) it matches only a note or merchant that contains those exact characters, any case; it never errors and never matches every row"""
    user = make_user(world)
    _, docs = seed(world, user)
    spec = ir(measure='count', type='both', filters={'text': text})
    result = run(mongo, agent_db, user, spec)
    assert result.ok, result.error
    wanted = [d for d in docs if d['status'] == 'confirmed' and d['deletedAt'] is None and (text.strip().lower() in d['note'].lower() or text.strip().lower() in ((d.get('receipt') or {}).get('merchant') or '').lower())]
    assert result.data['rows'][0]['value'] == len(wanted) < len(docs)
    if text.strip() in ('.*', 'Pho .*'):
        assert len(wanted) == 1  # only the note that really contains '.*'


def test_a_text_filter_reaches_mongo_as_an_escaped_regex_inside_the_users_match(mongo, world, agent_db):
    """TC-F14-127 The text is only ever the pattern of a $regex on note and receipt.merchant (case-insensitive) inside the $match that starts with the user, escaped character by character; no other stage holds it"""
    ctx = stub_ctx()
    query = qt.QueryIR(**ir(filters={'text': '.*(a|b)$where'}))
    pipeline = qt.compile_pipeline(ctx, query, date(2026, 11, 1), date(2026, 11, 25), 5)
    match = pipeline[0]['$match']
    assert match['$or'] == [{'note': {'$regex': r'\.\*\(a\|b\)\$where', '$options': 'i'}}, {'receipt.merchant': {'$regex': r'\.\*\(a\|b\)\$where', '$options': 'i'}}]
    assert '$where' not in json.dumps(pipeline[1:], default=str)
    assert '$where' not in {key for key in every_key(pipeline)}


# ---- TC-F14-128: two users ----

def test_two_users_with_the_same_names_and_days_never_see_each_others_numbers(mongo, world, agent_db):
    """TC-F14-128 A and B have the same categories, wallets and days with B's amounts tripled: every grouping, a list and a comparison give A the oracle's numbers for A and B those for B; no number of one appears in the other's reply"""
    a, b = make_user(world), make_user(world, email='b@example.com')
    ids_a, docs_a = seed(world, a)
    ids_b, docs_b = seed(world, b, scale=3)
    everything = docs_a + docs_b
    for user in (a, b):
        for group in GROUPS:
            spec = ir(measure='sum', groupBy=group, limit=20)
            assert figures(run(mongo, agent_db, user, spec)) == oracle_rows(everything, user, spec)[0], (user, group)
    totals = {user: run(mongo, agent_db, user, ir(period=NOV)).data['rows'][0]['value'] for user in (a, b)}
    assert totals == {a: 2_540_001, b: 3 * 2_540_001}
    shown = json.dumps(run(mongo, agent_db, a, ir(kind='list', period=NOV, limit=20)).facts, ensure_ascii=False)
    assert vi_money(3 * 1_500_000) not in shown and vi_money(1_500_000) in shown
    spy = Spy()
    for user in (a, b):
        run(mongo, agent_db, user, ir(groupBy='category', compareTo='previous_period'), spy=spy)
        run(mongo, agent_db, user, ir(kind='list'), spy=spy)
    assert [c['pipeline'][0]['$match']['userId'] for c in reads_of_transactions(spy)] == [a, a, a, b, b, b]
    cross = run(mongo, agent_db, a, ir(filters={'categoryIds': [str(ids_b['Ăn uống'])]}))  # B's id, same name as A's
    assert (cross.ok, cross.error) == (False, 'NotYours')


def test_an_id_or_a_user_the_model_adds_never_changes_whose_data_is_read(mongo, world, agent_db):
    """TC-F14-128 userId, token and query among the arguments are dropped and reported (sorted), and the answer is the context user's; a `query` that holds a MongoDB object is dropped too and runs nothing"""
    a, b = make_user(world), make_user(world, email='b@example.com')
    seed(world, a)
    seed(world, b, scale=3)
    spy = Spy()
    forged = ir(period=NOV) | {'userId': str(b), 'token': 'x', 'query': {'$match': {}}}
    result = run(mongo, agent_db, a, forged, spy=spy)
    assert result.ok and result.dropped == ['query', 'token', 'userId'] and result.data['rows'][0]['value'] == 2_540_001
    assert [c['pipeline'][0]['$match']['userId'] for c in reads_of_transactions(spy)] == [a]
    assert 'userId' not in qt.QueryIR.model_fields and not FORBIDDEN_ARGS & set(qt.QueryIR.model_fields)


# ---- TC-F14-129: registered, described and synced ----

IR_FIELDS = {'kind', 'measure', 'type', 'period', 'compareTo', 'filters', 'groupBy', 'order', 'orderBy', 'limit'}


def test_it_is_a_read_tool_with_a_description_and_a_schema_the_model_can_fill():
    """TC-F14-129 query_transactions is in the default registry as a read tool over transactions, categories and wallets with a description; its schema lists exactly the QueryIR fields (kind and period required) and none of userId, token and query"""
    tool = default_registry().tools['query_transactions']
    assert (tool.side_effect, tool.collections, tool.args) == ('read', ('transactions', 'categories', 'wallets'), qt.QueryIR)
    assert 'typed query' in tool.description and len(tool.description) > 80
    stored = tool_fields(tool)
    assert set(stored['parameters']['properties']) == IR_FIELDS and set(stored['parameters']['required']) == {'kind', 'period'}
    assert not FORBIDDEN_ARGS & set(stored['parameters']['properties'])
    assert stored['sideEffect'] == 'read' and stored['timeoutMs'] == 5000 and stored['collections'] == ['transactions', 'categories', 'wallets']
    assert set(stored['parameters']['$defs']['Filters']['properties']) == {'categoryIds', 'walletIds', 'weekdays', 'minAmount', 'maxAmount', 'text'}
    assert set(stored['parameters']['$defs']['Period']['properties']) == {'from', 'to'}


def test_the_start_syncs_it_to_agent_tools_with_its_description(turn_app, agent_db):
    """TC-F14-129 When the service starts, agentTools gets a query_transactions row with its description, parameters, sideEffect read, an embedding and enabled true"""
    turn_app()
    row = agent_db['agentTools'].find_one({'name': 'query_transactions'})
    assert row['description'] == default_registry().tools['query_transactions'].description and row['sideEffect'] == 'read' and row['enabled'] is True
    assert set(row['parameters']['properties']) == IR_FIELDS and len(row['embedding']) == 1024
