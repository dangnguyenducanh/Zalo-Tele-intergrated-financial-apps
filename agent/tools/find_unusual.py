# find_unusual(start, end): the confirmed expenses of a period that are more than 3 times the median of their category over the 90 Vietnam days before the
# period (docs/02 §2.11.2 A3, §2.11.3 "Tools"). A category needs at least 5 rows in those 90 days to have a median worth the name; with fewer, nothing of it
# is flagged. Drafts, deleted rows, income and other users' rows are never read (scope.confirmed). Whole dong, no float: the median is held doubled.
from datetime import date, timedelta

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..money import money
from .get_period_summary import day_start
from .list_transactions import label
from .registry import MAX_LIMIT
from .scope import MAX_TIME_MS, ObjectIdText, confirmed, own_ids

BASELINE_DAYS = 90
MIN_SAMPLES = 5
FACTOR = 3  # "more than 3 times the median"
SHOWN = 3  # the answer names the 3 biggest; the data keeps up to MAX_LIMIT
TEXT = {
    'vi': {'unusual': 'Khoản bất thường', 'none_label': 'Khoản bất thường', 'none': 'không có khoản nào', 'line': '{amount}, gấp {times} lần mức thường ngày {median}', 'point': ','},
    'en': {'unusual': 'Unusual', 'none_label': 'Unusual expenses', 'none': 'none', 'line': '{amount}, {times} times the usual {median}', 'point': '.'},
}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    start: date  # a Vietnam day, YYYY-MM-DD
    end: date  # included
    categoryIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)  # only these categories (none: all of them)

    @model_validator(mode='after')
    def in_order(self):
        if self.start > self.end:
            raise ValueError('start is after end')
        return self


def twice_median(amounts):
    """2 x the median, so a median between two amounts is still a whole number."""
    ordered, middle = sorted(amounts), len(amounts) // 2
    return 2 * ordered[middle] if len(ordered) % 2 else ordered[middle - 1] + ordered[middle]


def times_text(amount, twice, point):
    """amount / median with one decimal, rounded half up ("3,9"; "4" when the decimal is 0)."""
    tenths = (40 * amount + twice) // (2 * twice)
    return str(tenths // 10) + (f'{point}{tenths % 10}' if tenths % 10 else '')


def handle(ctx, args):
    # ponytail: reads the whole period into memory (a user's rows over at most a few hundred days); a $lookup per category if one user ever has tens of thousands
    asked = own_ids(ctx, 'categories', args.categoryIds)
    match = {**confirmed(ctx), 'type': 'expense', 'occurredAt': {'$gte': day_start(args.start), '$lt': day_start(args.end + timedelta(days=1))}}
    if asked:
        match['categoryId'] = {'$in': asked}
    found = list(ctx.db['transactions'].find(match, {'amount': 1, 'occurredAt': 1, 'categoryId': 1, 'note': 1}, max_time_ms=MAX_TIME_MS))
    ids = list({row.get('categoryId') for row in found})
    baseline = {row['_id']: [round(amount) for amount in row['amounts']] for row in ctx.db['transactions'].aggregate([
        {'$match': {**confirmed(ctx), 'type': 'expense', 'categoryId': {'$in': ids},
                    'occurredAt': {'$gte': day_start(args.start - timedelta(days=BASELINE_DAYS)), '$lt': day_start(args.start)}}},
        {'$group': {'_id': '$categoryId', 'amounts': {'$push': '$amount'}}}], maxTimeMS=MAX_TIME_MS)} if ids else {}
    medians = {cid: twice_median(amounts) for cid, amounts in baseline.items() if len(amounts) >= MIN_SAMPLES}
    flagged = sorted(((round(row['amount']), row) for row in found
                      if medians.get(row.get('categoryId')) and 2 * round(row['amount']) > FACTOR * medians[row['categoryId']]), key=lambda pair: (-pair[0], str(pair[1]['_id'])))[:MAX_LIMIT]
    categories = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, '_id': {'$in': [row['categoryId'] for _, row in flagged]}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}  # a deleted one too
    text = TEXT.get(ctx.language, TEXT['vi'])
    facts = [{'id': str(row['_id']), 'label': f"{text['unusual']} · {label(row, categories, ctx.language)}",
              'display': text['line'].format(amount=money(amount, ctx.language), times=times_text(amount, medians[row['categoryId']], text['point']),
                                             median=money((medians[row['categoryId']] + 1) // 2, ctx.language))} for amount, row in flagged[:SHOWN]]
    data = [{'id': str(row['_id']), 'categoryId': str(row['categoryId']), 'amount': amount, 'median': (medians[row['categoryId']] + 1) // 2,
             'occurredAt': row['occurredAt'].isoformat()} for amount, row in flagged]
    return {'unusual': data}, facts or [{'id': 'none', 'label': text['none_label'], 'display': text['none']}]
