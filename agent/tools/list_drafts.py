# list_drafts(): the user's waiting drafts, newest first (docs/02 §2.11.3 "Tools"), for the evening digest. The one read of drafts instead of confirmed
# rows (scope.waiting). At most 20 come back (the registry's ceiling for a list); `total` says how many wait, so a longer pile is never hidden.
from pydantic import BaseModel, ConfigDict

from ..money import money
from .list_transactions import label
from .registry import MAX_LIMIT
from .scope import MAX_TIME_MS, waiting

TEXT = {'vi': {'waiting': 'Nháp đang chờ', 'expense': 'Nháp chi', 'income': 'Nháp thu'}, 'en': {'waiting': 'Waiting drafts', 'expense': 'Draft expense', 'income': 'Draft income'}}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')  # nothing for the model to fill: whose drafts, comes from the request


def handle(ctx, args):
    found = list(ctx.db['transactions'].find(waiting(ctx), {'amount': 1, 'type': 1, 'occurredAt': 1, 'categoryId': 1, 'note': 1}, max_time_ms=MAX_TIME_MS)
                 .sort([('occurredAt', -1), ('_id', -1)]).limit(MAX_LIMIT))
    total = ctx.db['transactions'].count_documents(waiting(ctx), maxTimeMS=MAX_TIME_MS)
    categories = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, '_id': {'$in': [row.get('categoryId') for row in found]}}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}  # a deleted one too
    text = TEXT.get(ctx.language, TEXT['vi'])
    facts = [{'id': 'drafts', 'label': text['waiting'], 'display': str(total)}] if total else []
    facts += [{'id': str(row['_id']), 'label': f"{text[row['type']]} · {label(row, categories, ctx.language)}", 'display': money(round(row['amount']), ctx.language)} for row in found]
    data = [{'id': str(row['_id']), 'type': row['type'], 'amount': round(row['amount']), 'occurredAt': row['occurredAt'].isoformat()} for row in found]
    return {'total': total, 'drafts': data}, facts
