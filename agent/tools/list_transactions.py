# list_transactions(start, end, type?, categoryIds?, walletIds?, minAmount?, maxAmount?, lookup?, order, limit ≤ 20): the user's confirmed rows over Vietnam days, newest or
# biggest first (docs/02 §2.11.3). "Biggest" sorts by value, not by date. At most 20 rows come back, however many are asked for. An amount bound ("trên 500k", BUG-061) is the
# first fact, so the answer names it, with "hiển thị 20/27" when more rows are past it than are shown. `lookup` is the words of a delete (BUG-062): a row whose note, receipt merchant
# or category name holds them, without accents or case (so a "grab" filed under Khác is found); it narrows with every other argument, and it is never a pattern and never reaches
# MongoDB. With no `type` both flows come back, and an income row says so.
from datetime import date, timedelta, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_serializer, model_validator

from ..money import money
from .get_period_summary import day_start
from .period import VN, normalize
from .registry import Limit
from .scope import MAX_MONEY, MAX_TIME_MS, ObjectIdText, category_name, confirmed, own_ids

NOTE_CHARS = 60  # a note in a label is cut here (docs/02 §2.11.4 privacy rule)
Money = Annotated[int, Field(ge=1, le=MAX_MONEY)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50, pattern=r'^[^\x00-\x1f\x7f]+$')]  # no control character: Mongo refuses a NUL in a pattern
TEXT = {'vi': {'none': 'Giao dịch', 'nothing': 'không có giao dịch nào', 'filters': 'Điều kiện', 'at_least': 'từ {}', 'at_most': 'đến {}', 'between': 'từ {} đến {}',
               'shown': 'hiển thị {}/{}', 'income': ' (thu)'},
        'en': {'none': 'Transactions', 'nothing': 'no transactions', 'filters': 'Conditions', 'at_least': 'at least {}', 'at_most': 'at most {}', 'between': '{} to {}',
               'shown': 'showing {} of {}', 'income': ' (income)'}}
SORT = {'biggest': [('amount', -1), ('occurredAt', -1), ('_id', -1)], 'latest': [('occurredAt', -1), ('_id', -1)]}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    start: date  # a Vietnam day, YYYY-MM-DD
    end: date  # included
    type: Literal['expense', 'income'] | None = None  # ignored when categoryIds are given: a category has its own type
    categoryIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)
    walletIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)
    minAmount: Money | None = None  # whole dong, both included: the bound the user's own words put on the amount (graph.py reads it, routing.amount_bounds)
    maxAmount: Money | None = None
    lookup: Text | None = None  # the words a delete names its row by: in the note, the merchant or the category's name; not `text`, which makes a skill a search (graph.plan_skill)
    order: Literal['biggest', 'latest'] = 'latest'
    limit: Limit = 5

    @model_validator(mode='after')
    def in_order(self):
        if self.start > self.end:
            raise ValueError('start is after end')
        if self.minAmount and self.maxAmount and self.minAmount > self.maxAmount:
            raise ValueError('minAmount is above maxAmount')
        return self

    @model_serializer(mode='wrap')
    def lean(self, handler):
        """The stored arguments (agentTurns.toolCalls) leave out a bound or a lookup that is not there, so a call reads as it did before they existed."""
        return {key: value for key, value in handler(self).items() if value is not None or key not in ('minAmount', 'maxAmount', 'lookup')}


def bounds_text(low, high, language):
    """'từ 500.000 ₫', 'đến 50.000 ₫', 'từ 100.000 ₫ đến 500.000 ₫' (or the English words), '' with no bound: how an answer names an amount bound."""
    t = TEXT.get(language, TEXT['vi'])
    low, high = (money(low, language) if low else None), (money(high, language) if high else None)
    return t['between'].format(low, high) if low and high else t['at_least'].format(low) if low else t['at_most'].format(high) if high else ''


def merchant(row):
    return (row.get('receipt') or {}).get('merchant')


def label(row, categories, language):
    """"15/11 · Mua sắm" or "21/11 · Đi lại · the note": the Vietnam day, the category and the note cut to 60 characters."""
    at = row['occurredAt'] if row['occurredAt'].tzinfo else row['occurredAt'].replace(tzinfo=timezone.utc)
    note = (row.get('note') or '').strip()
    note = note if len(note) <= NOTE_CHARS else note[:NOTE_CHARS - 1] + '…'
    return ' · '.join(part for part in (f'{at.astimezone(VN):%d/%m}', category_name(categories.get(row.get('categoryId'), {}), language), note) if part)


def handle(ctx, args):
    categories_asked, wallets_asked = own_ids(ctx, 'categories', args.categoryIds), own_ids(ctx, 'wallets', args.walletIds)
    match = {**confirmed(ctx), 'occurredAt': {'$gte': day_start(args.start), '$lt': day_start(args.end + timedelta(days=1))}}
    if categories_asked:
        match['categoryId'] = {'$in': categories_asked}
    elif args.type:
        match['type'] = args.type
    if wallets_asked:
        match['walletId'] = {'$in': wallets_asked}
    if args.minAmount or args.maxAmount:
        match['amount'] = {**({'$gte': args.minAmount} if args.minAmount else {}), **({'$lte': args.maxAmount} if args.maxAmount else {})}
    fields = {'amount': 1, 'type': 1, 'occurredAt': 1, 'categoryId': 1, 'note': 1, 'receipt.merchant': 1}
    total = None
    if args.lookup:
        wanted = normalize(args.lookup)
        names = {row['_id']: ' '.join([row.get('name') or '', *(row.get('names') or {}).values()]) for row in ctx.db['categories'].find(
            {'userId': ctx.user_id}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}
        # ponytail: the period's rows are folded here one by one, as search_transactions does; an indexed field of folded notes if a user ever has tens of thousands
        rows = ctx.db['transactions'].find(match, fields, max_time_ms=MAX_TIME_MS).sort(SORT[args.order])
        hits = [row for row in rows if any(wanted in normalize(part) for part in (row.get('note'), merchant(row), names.get(row.get('categoryId'))))]
        found, total = hits[:args.limit], len(hits)
    else:
        found = list(ctx.db['transactions'].find(match, fields, max_time_ms=MAX_TIME_MS).sort(SORT[args.order]).limit(args.limit))
        if (args.minAmount or args.maxAmount) and len(found) == args.limit:
            total = ctx.db['transactions'].count_documents(match, maxTimeMS=MAX_TIME_MS)
    categories = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, '_id': {'$in': [row.get('categoryId') for row in found]}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}  # a deleted one too
    text = TEXT.get(ctx.language, TEXT['vi'])
    bound = bounds_text(args.minAmount, args.maxAmount, ctx.language)
    cut = text['shown'].format(len(found), total) if bound and total and total > len(found) else ''  # S1: a bound list cut at the limit says how many there are
    head = [{'id': 'filters', 'label': text['filters'], 'display': ' · '.join(part for part in (bound, cut) if part)}] if bound else []
    both = not args.type and not categories_asked  # both flows: an income row is marked
    facts = [{'id': str(row['_id']), 'label': label({**row, 'note': row.get('note') or merchant(row)}, categories, ctx.language) + (text['income'] if both and row['type'] == 'income' else ''),
              'display': money(round(row['amount']), ctx.language)} for row in found]  # a receipt row with no note is named by its merchant
    data = [{'id': str(row['_id']), 'type': row['type'], 'amount': round(row['amount']), 'occurredAt': row['occurredAt'].isoformat()} for row in found]
    return {'transactions': data}, head + (facts or [{'id': 'none', 'label': text['none'], 'display': text['nothing']}])
