# query_transactions(kind, measure, type, period, compareTo, filters, groupBy, order, orderBy, limit): the typed query (docs/02 §2.11.3 "Typed query").
# The model fills in a QueryIR (strict pydantic, below); this module checks it against the user and compiles it to a MongoDB aggregation. The model never
# writes MongoDB: the user, the confirmed and not-deleted conditions and the time limit are put there by this code, and a text filter is only ever an
# escaped literal. The limit is applied after the totals and the shares are worked out, so a top 3 still knows the whole.
import math
import re
from datetime import date, timedelta
from typing import Annotated, Literal

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from ..money import money
from .compare_periods import compare_range, days_text, percent
from .get_period_summary import day_start
from .list_transactions import label as row_label
from .registry import Limit
from .scope import MAX_MONEY, MAX_TIME_MS, ObjectIdText, category_name, confirmed, own_ids

MAX_DAYS = 400  # the longest period, both ends counted
TZ = 'Asia/Ho_Chi_Minh'
ADDITIVE = ('sum', 'count', 'avg_per_day')  # a total over every group and a share of it mean something
Money = Annotated[int, Field(ge=1, le=MAX_MONEY)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50, pattern=r'^[^\x00-\x1f\x7f]+$')]  # no control character: Mongo refuses a NUL in a pattern


class AfterToday(Exception):
    """The period ends after today (Vietnam time). The step fails; nothing is read."""


class Period(BaseModel):
    model_config = ConfigDict(extra='forbid')
    start: date = Field(alias='from')  # a Vietnam day, YYYY-MM-DD
    end: date = Field(alias='to')  # included


class Filters(BaseModel):
    model_config = ConfigDict(extra='forbid')
    categoryIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)  # a category has its own type, so `type` is ignored when these are given
    walletIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)
    weekdays: list[Annotated[int, Field(ge=1, le=7)]] = Field(default_factory=list, max_length=7)  # ISO: 1 Monday … 7 Sunday
    minAmount: Money | None = None
    maxAmount: Money | None = None
    text: Text | None = None  # a word of the note or of the merchant on a receipt, any case, as typed (never a pattern)

    @model_validator(mode='after')
    def amounts_in_order(self):
        if self.minAmount and self.maxAmount and self.minAmount > self.maxAmount:
            raise ValueError('minAmount is above maxAmount')
        return self


class QueryIR(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['aggregate', 'list']
    measure: Literal['sum', 'count', 'avg', 'max', 'net', 'avg_per_day'] = 'sum'  # net = income − expense
    type: Literal['expense', 'income', 'both'] = 'expense'
    period: Period
    compareTo: Literal['none', 'previous_period', 'same_days_last_month'] = 'none'
    filters: Filters = Field(default_factory=Filters)
    groupBy: Literal['none', 'category', 'wallet', 'day', 'week', 'month', 'weekday'] = 'none'
    order: Literal['desc', 'asc'] = 'desc'
    orderBy: Literal['value', 'key'] = 'value'  # value: the measure (a list: the amount); key: the group (a list: the date)
    limit: Limit = 5

    @model_validator(mode='after')
    def consistent(self):
        days = (self.period.end - self.period.start).days + 1
        if days < 1:
            raise ValueError('from is after to')
        if days > MAX_DAYS:
            raise ValueError(f'more than {MAX_DAYS} days')
        if self.kind == 'list' and (self.groupBy != 'none' or self.compareTo != 'none'):
            raise ValueError('a list is neither grouped nor compared')
        if self.compareTo != 'none' and self.groupBy not in ('none', 'category', 'wallet'):
            raise ValueError('only a total, a category or a wallet can be compared')
        return self


Args = QueryIR

# ---- the compiler: QueryIR → aggregation ----

GROUP_KEY = {
    'none': None, 'category': '$categoryId', 'wallet': '$walletId',
    'day': {'$dateToString': {'format': '%Y-%m-%d', 'date': '$occurredAt', 'timezone': TZ}},
    'week': {'$dateToString': {'format': '%Y-%m-%d', 'timezone': TZ, 'date': {'$dateTrunc': {'date': '$occurredAt', 'unit': 'week', 'startOfWeek': 'monday', 'timezone': TZ}}}},
    'month': {'$dateToString': {'format': '%Y-%m', 'date': '$occurredAt', 'timezone': TZ}},
    'weekday': {'$isoDayOfWeek': {'date': '$occurredAt', 'timezone': TZ}},
}
MEASURE = {
    'sum': {'$sum': '$amount'}, 'avg_per_day': {'$sum': '$amount'},  # the sum; the days are divided in once the rows are back
    'count': {'$sum': 1}, 'avg': {'$avg': '$amount'}, 'max': {'$max': '$amount'},
    'net': {'$sum': {'$cond': [{'$eq': ['$type', 'income']}, '$amount', {'$multiply': ['$amount', -1]}]}},
}
# A whole percent of the total, rounded half up, in integer arithmetic (the sums are whole dong, far below 2^53): floor((200 × value + total) / (2 × total)).
SHARE = {'$cond': [{'$gt': ['$total', 0]}, {'$floor': {'$divide': [{'$add': [{'$multiply': ['$value', 200]}, '$total']}, {'$multiply': ['$total', 2]}]}}, 0]}


def where(ctx, ir, first, last):
    """The $match: always the user, confirmed and not deleted (scope.confirmed) over the Vietnam days first..last, then the filters. Nothing the model typed is a key or an operator."""
    f = ir.filters
    match = {**confirmed(ctx), 'occurredAt': {'$gte': day_start(first), '$lt': day_start(last + timedelta(days=1))}}
    if f.categoryIds:
        match['categoryId'] = {'$in': [ObjectId(one) for one in f.categoryIds]}
    elif ir.type != 'both':
        match['type'] = ir.type
    if f.walletIds:
        match['walletId'] = {'$in': [ObjectId(one) for one in f.walletIds]}
    if f.minAmount or f.maxAmount:
        match['amount'] = {**({'$gte': f.minAmount} if f.minAmount else {}), **({'$lte': f.maxAmount} if f.maxAmount else {})}
    if f.weekdays:
        match['$expr'] = {'$in': [{'$isoDayOfWeek': {'date': '$occurredAt', 'timezone': TZ}}, f.weekdays]}
    if f.text:  # ponytail: case-insensitive, accent as typed; accent-folded search is the search_transactions tool's job
        pattern = {'$regex': re.escape(f.text), '$options': 'i'}
        match['$or'] = [{'note': pattern}, {'receipt.merchant': pattern}]
    return match


def compile_pipeline(ctx, ir, first, last, limit):
    """The aggregation of `ir` over the days first..last. `limit` None gives every group, unordered: the other period of a comparison."""
    stages = [{'$match': where(ctx, ir, first, last)}]
    direction = -1 if ir.order == 'desc' else 1
    if ir.kind == 'list':
        by = {'amount': direction, 'occurredAt': -1, '_id': -1} if ir.orderBy == 'value' else {'occurredAt': direction, '_id': direction}
        return [*stages, {'$sort': by}, {'$limit': limit}, {'$project': {'amount': 1, 'type': 1, 'occurredAt': 1, 'note': 1, 'categoryId': 1, 'walletId': 1}}]
    stages.append({'$group': {'_id': GROUP_KEY[ir.groupBy], 'value': MEASURE[ir.measure]}})
    if limit is None:
        return stages
    if ir.groupBy != 'none' and ir.measure in ADDITIVE:  # the total over every group and each share of it, before the limit cuts the list
        stages += [{'$setWindowFields': {'output': {'total': {'$sum': '$value'}}}}, {'$addFields': {'percent': SHARE}}]
    by = {'value': direction, '_id': 1} if ir.orderBy == 'value' else {'_id': direction}
    return [*stages, {'$sort': by}, {'$limit': limit}]


def run(ctx, pipeline):
    return list(ctx.db['transactions'].aggregate(pipeline, maxTimeMS=MAX_TIME_MS))


# ---- the words of a reply ----

WEEKDAYS = {'vi': ['Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy', 'Chủ nhật'],
            'en': ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']}
TEXT = {
    'vi': {'period': 'Kỳ', 'previous': 'Kỳ trước', 'filters': 'Điều kiện', 'other': 'Khác', 'nothing': 'không có giao dịch nào', 'versus': 'so với', 'up': 'tăng', 'down': 'giảm',
           'same': 'không đổi', 'no_before': 'kỳ trước không có số liệu', 'week': 'Tuần từ {}', 'month': 'Tháng {}', 'rows': 'Giao dịch', 'at_least': 'từ {}',
           'at_most': 'đến {}', 'between': 'từ {} đến {}', 'containing': 'có chữ "{}"', 'types': {'expense': 'chi', 'income': 'thu', 'both': ''},
           'measures': {'sum': 'Tổng {type}', 'count': 'Số giao dịch {type}', 'avg': 'Trung bình mỗi giao dịch {type}', 'max': 'Giao dịch {type} lớn nhất',
                        'net': 'Còn lại (thu − chi)', 'avg_per_day': 'Trung bình mỗi ngày {type}'}},
    'en': {'period': 'Period', 'previous': 'Period before', 'filters': 'Conditions', 'other': 'Other', 'nothing': 'no transactions', 'versus': 'vs', 'up': 'up', 'down': 'down',
           'same': 'no change', 'no_before': 'no figure in the period before', 'week': 'Week of {}', 'month': 'Month {}', 'rows': 'Transactions', 'at_least': 'at least {}',
           'at_most': 'at most {}', 'between': '{} to {}', 'containing': 'containing "{}"', 'types': {'expense': 'expense', 'income': 'income', 'both': ''},
           'measures': {'sum': 'Total {type}', 'count': 'Number of {type} transactions', 'avg': 'Average {type} transaction', 'max': 'Largest {type} transaction',
                        'net': 'Net (income − expense)', 'avg_per_day': 'Average {type} per day'}},
}


def count_text(n, language):
    return f'{n} giao dịch' if language == 'vi' else f'{n} transaction' + ('' if n == 1 else 's')


def show(value, measure, language):
    """A figure the way a reply says it: dong, or a count of transactions; None (an average or a maximum of nothing) says there was nothing."""
    if value is None:
        return TEXT[language]['nothing']
    return count_text(value, language) if measure == 'count' else money(value, language)


def change_text(now, before, measure, language):
    """How `now` differs from `before` (the compare_periods wording, for any measure), or that there was nothing before, with no percentage."""
    t = TEXT[language]
    if not before:
        return t['no_before']
    if now == before:
        return t['same']
    change = now - before
    return f"{t['up'] if change > 0 else t['down']} {show(abs(change), measure, language)} ({'+' if change > 0 else '-'}{percent(abs(change), abs(before), language)})"


def figure_text(now, before, share, ir, language):
    """'300.000 ₫ (71%) so với 70.000 ₫, tăng 230.000 ₫ (+328,6%)': the figure, its share of the whole, and the other period's figure when comparing."""
    t = TEXT[language]
    text = show(now, ir.measure, language) + ('' if share is None else f' ({share}%)')
    if ir.compareTo == 'none' or now is None:
        return text
    if not before:
        return f"{text}, {t['no_before']}"
    return f"{text} {t['versus']} {show(before, ir.measure, language)}, {change_text(now, before, ir.measure, language)}"


def measure_name(ir, language):
    t = TEXT[language]
    return ' '.join(t['measures'][ir.measure].format(type='' if ir.filters.categoryIds else t['types'][ir.type]).split())


def group_label(ir, key, names, language):
    t = TEXT[language]
    if ir.groupBy in ('category', 'wallet'):
        return names.get(key) or t['other']
    if ir.groupBy == 'weekday':
        return WEEKDAYS[language][key - 1]
    if ir.groupBy == 'month':
        return t['month'].format(f'{key[5:]}/{key[:4]}')
    shown = f'{date.fromisoformat(key):%d/%m/%Y}'
    return t['week'].format(shown) if ir.groupBy == 'week' else shown


def number(value, measure, days):
    """A figure as whole dong (a count stays a count). Averages come back as a double and round half up; avg_per_day is the sum over the days of the period."""
    if value is None:
        return None
    if measure == 'avg_per_day':
        return (2 * round(value) + days) // (2 * days)
    return math.floor(value + 0.5) if measure == 'avg' else round(value)


def names_of(ctx, collection, ids):
    """{id: name} of the user's own rows named by `ids`, a deleted one too (its old rows keep their name)."""
    rows = ctx.db[collection].find({'userId': ctx.user_id, '_id': {'$in': list(ids)}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS) if ids else []
    return {row['_id']: category_name(row, ctx.language) for row in rows}


def names(ctx, ir, keys):
    """({categoryId: name}, {walletId: name}) of what a reply names: the ones the filters give and, when grouping by them, the groups that came back."""
    categories = [ObjectId(one) for one in ir.filters.categoryIds] + (keys if ir.groupBy == 'category' else [])
    wallets = [ObjectId(one) for one in ir.filters.walletIds] + (keys if ir.groupBy == 'wallet' else [])
    return names_of(ctx, 'categories', categories), names_of(ctx, 'wallets', wallets)


def filters_text(ir, categories, wallets, language):
    """The conditions a reply must name, '' when there are none: categories · wallets · weekdays · amounts · text."""
    f, t = ir.filters, TEXT[language]
    parts = [', '.join(categories[ObjectId(one)] for one in dict.fromkeys(f.categoryIds)), ', '.join(wallets[ObjectId(one)] for one in dict.fromkeys(f.walletIds)),
             ', '.join(WEEKDAYS[language][day - 1] for day in sorted(set(f.weekdays)))]
    low, high = (money(f.minAmount, language) if f.minAmount else None), (money(f.maxAmount, language) if f.maxAmount else None)
    parts.append(t['between'].format(low, high) if low and high else t['at_least'].format(low) if low else t['at_most'].format(high) if high else '')
    parts.append(t['containing'].format(f.text) if f.text else '')
    return ' · '.join(part for part in parts if part)


# ---- the handler ----

def head(ctx, ir, first, last, before, categories, wallets):
    """The facts every answer starts with: the period, the period before (when comparing) and the conditions."""
    t = TEXT[ctx.language]
    facts = [{'id': 'period', 'label': t['period'], 'display': days_text(first, last)}]
    if before:
        facts.append({'id': 'previous', 'label': t['previous'], 'display': days_text(*before)})
    conditions = filters_text(ir, categories, wallets, ctx.language)
    if conditions:
        facts.append({'id': 'filters', 'label': t['filters'], 'display': conditions})
    return facts


def aggregate(ctx, ir):
    first, last = ir.period.start, ir.period.end
    days = (last - first).days + 1
    rows = run(ctx, compile_pipeline(ctx, ir, first, last, ir.limit))
    before = compare_range(first, last, 'month' if ir.compareTo == 'same_days_last_month' else None) if ir.compareTo != 'none' else None
    nothing = None if ir.measure in ('avg', 'max') else 0  # what a group with no row says
    other = {row['_id']: number(row['value'], ir.measure, (before[1] - before[0]).days + 1) for row in run(ctx, compile_pipeline(ctx, ir, *before, None))} if before else {}
    if ir.groupBy == 'none' and not rows:
        rows = [{'_id': None, 'value': nothing}]
    keyed = [(row['_id'], None if row['_id'] is None else str(row['_id'])) for row in rows]
    categories, wallets = names(ctx, ir, [raw for raw, _ in keyed if raw is not None])
    shown = [{'key': key, 'label': group_label(ir, raw, categories if ir.groupBy == 'category' else wallets, ctx.language) if ir.groupBy != 'none' else measure_name(ir, ctx.language),
              'value': number(row['value'], ir.measure, days), 'percent': int(row['percent']) if 'percent' in row else None,
              'previous': other.get(raw, nothing) if before else None} for row, (raw, key) in zip(rows, keyed)]
    total = number(rows[0]['total'], ir.measure, days) if rows and 'total' in rows[0] else None
    facts = head(ctx, ir, first, last, before, categories, wallets)
    facts += [{'id': row['key'] or 'value', 'label': row['label'], 'display': figure_text(row['value'], row['previous'], row['percent'], ir, ctx.language)} for row in shown]
    if total is not None:
        facts.append({'id': 'total', 'label': measure_name(ir, ctx.language), 'display': show(total, ir.measure, ctx.language)})
    data = {'kind': 'aggregate', 'period': {'from': first.isoformat(), 'to': last.isoformat()},
            'previous': {'from': before[0].isoformat(), 'to': before[1].isoformat()} if before else None, 'rows': shown, 'total': total}
    return data, facts


def listing(ctx, ir):
    first, last = ir.period.start, ir.period.end
    found = run(ctx, compile_pipeline(ctx, ir, first, last, ir.limit))
    labelled = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, '_id': {'$in': [row.get('categoryId') for row in found]}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}  # a deleted one too
    t = TEXT[ctx.language]
    facts = head(ctx, ir, first, last, None, *names(ctx, ir, []))
    facts += [{'id': str(row['_id']), 'label': row_label(row, labelled, ctx.language), 'display': money(round(row['amount']), ctx.language)} for row in found]
    if not found:
        facts.append({'id': 'none', 'label': t['rows'], 'display': t['nothing']})
    data = {'kind': 'list', 'period': {'from': first.isoformat(), 'to': last.isoformat()},
            'transactions': [{'id': str(row['_id']), 'type': row['type'], 'amount': round(row['amount']), 'occurredAt': row['occurredAt'].isoformat(),
                              'categoryId': str(row['categoryId']), 'walletId': str(row['walletId'])} for row in found]}
    return data, facts


def handle(ctx, args):
    if args.period.end > ctx.today:
        raise AfterToday
    own_ids(ctx, 'categories', args.filters.categoryIds)  # every id is the user's own, or NotYours: nothing is read yet
    own_ids(ctx, 'wallets', args.filters.walletIds)
    return (listing if args.kind == 'list' else aggregate)(ctx, args)
