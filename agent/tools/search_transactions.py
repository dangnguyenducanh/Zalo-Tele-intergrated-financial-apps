# search_transactions(text, start, end, limit ≤ 20): the user's confirmed rows over Vietnam days whose note or receipt merchant contains `text`, newest first
# (docs/02 §2.11.3 "Tools"). The match is on the words without accents, case or Unicode form, so "pho" finds "Phở", "PHỞ" and a "phở" typed as p + h + o + horn + hook,
# and the text is only ever a literal: it is never a pattern and never reaches MongoDB. The count and the totals are of every match; the rows shown are `limit` of them.
from datetime import date, timedelta

from pydantic import BaseModel, ConfigDict, model_validator

from ..money import money
from .get_period_summary import day_start
from .list_transactions import label
from .period import normalize
from .query_transactions import Text
from .registry import Limit
from .scope import MAX_TIME_MS, confirmed

TEXT = {
    'vi': {'search': 'Tìm “{text}”', 'none': 'không có giao dịch nào', 'count': '{count} giao dịch', 'expense': 'chi {amount}', 'income': 'thu {amount}',
           'shown': ', hiển thị {shown} mới nhất', 'income_row': ' (thu)'},
    'en': {'search': 'Find “{text}”', 'none': 'no transactions', 'count': '{count} transactions', 'expense': 'expense {amount}', 'income': 'income {amount}',
           'shown': ', showing the {shown} newest', 'income_row': ' (income)'},
}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: Text  # what to find, as typed: 1-50 characters, no control character
    start: date  # a Vietnam day, YYYY-MM-DD
    end: date  # included
    limit: Limit = 5

    @model_validator(mode='after')
    def in_order(self):
        if self.start > self.end:
            raise ValueError('start is after end')
        return self


def handle(ctx, args):
    wanted = normalize(args.text)
    # ponytail: the period's rows are folded here, one by one, so a note in any Unicode form matches; an indexed field of folded notes if a user ever has tens of thousands
    cursor = ctx.db['transactions'].find(
        {**confirmed(ctx), 'occurredAt': {'$gte': day_start(args.start), '$lt': day_start(args.end + timedelta(days=1))}},
        {'amount': 1, 'type': 1, 'occurredAt': 1, 'categoryId': 1, 'note': 1, 'receipt.merchant': 1}, max_time_ms=MAX_TIME_MS).sort([('occurredAt', -1), ('_id', -1)])
    merchant = lambda row: (row.get('receipt') or {}).get('merchant')
    hits = [row for row in cursor if wanted and (wanted in normalize(row.get('note')) or wanted in normalize(merchant(row)))]
    categories = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, '_id': {'$in': [row.get('categoryId') for row in hits[:args.limit]]}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}  # a deleted one too
    text = TEXT.get(ctx.language, TEXT['vi'])
    totals = {kind: sum(round(row['amount']) for row in hits if row['type'] == kind) for kind in ('expense', 'income')}
    head = text['search'].format(text=args.text)
    if not hits:
        return {'transactions': []}, [{'id': 'matches', 'label': head, 'display': text['none']}]
    parts = ' · '.join(text[kind].format(amount=money(totals[kind], ctx.language)) for kind in ('expense', 'income') if any(row['type'] == kind for row in hits))
    count = f"{text['count'].format(count=len(hits))} ({parts})" + (text['shown'].format(shown=args.limit) if len(hits) > args.limit else '')
    facts = [{'id': 'matches', 'label': head, 'display': count}]
    for row in hits[:args.limit]:
        shown = {**row, 'note': row.get('note') or merchant(row)}  # a receipt row with no note is named by its merchant
        facts.append({'id': str(row['_id']), 'label': label(shown, categories, ctx.language) + (text['income_row'] if row['type'] == 'income' else ''),
                      'display': money(round(row['amount']), ctx.language)})
    data = [{'id': str(row['_id']), 'type': row['type'], 'amount': round(row['amount']), 'occurredAt': row['occurredAt'].isoformat()} for row in hits[:args.limit]]
    return {'count': len(hits), 'transactions': data}, facts
