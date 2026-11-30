# suggest_category(note, merchant?, items?) (docs/02 §2.11.4 "Category suggestion", docs/04 §4.11 "Receipts and categories"): the user's own categories ranked by how near they are, by
# embedding, to what a draft says. It reads the user's live expense categories (never the fallback "Khác", never an income one: the A7 offer is for an expense draft that fell back to
# Khác, and Express refuses a tap on any other), each one's vector in `agentCategoryVectors`, and the hints the user confirmed in `agentMemory`. The model has no part here: that is
# categorize_graph's `llm_choose`, and only for a near tie.
# It writes only the agent's own rows, as recall_memory does: a category whose text changed (`embedHash`) is embedded again before it is compared, and a hint that set a top score gets
# its `lastUsedAt`. The note and the stale categories go to the embedder in one call.
import hashlib
import re
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .. import model_input
from .period import normalize
from .registry import ToolContext
from .scope import MAX_TIME_MS, category_name

TOP = 3  # the places whose hints count as used
MAX_ITEMS = 5  # item names that go into the text embedded: the first few say what the receipt was for
MAX_TEXT = 500
HINT = 'category_hint'  # `agentMemory.kind` of a fact "word → category"


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    note: str = Field(default='', max_length=500)
    merchant: str | None = Field(default=None, max_length=100)
    items: list[Annotated[str, StringConstraints(max_length=100)]] = Field(default_factory=list, max_length=20)


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def candidates_filter(user_id):
    """The user's categories a suggestion may name: live, expense, and not the fallback. `isFallback` is absent on a user's own category, so `$ne: True`."""
    return {'userId': user_id, 'deletedAt': None, 'type': 'expense', 'isFallback': {'$ne': True}}


def category_text(category):
    """What a category is embedded as (docs/02 §2.11.4 "Embedding space"): its name as the user sees it (Vietnamese), the same without accents, and its keywords, which the app
    already stores without accents. A change of the name or the keywords changes the hash, and so the row is embedded again."""
    name = category_name(category, 'vi')
    return f"{name} ({normalize(name)}): {', '.join(category.get('keywords') or [])}".strip()


def query_text(args):
    """The one text a draft is embedded as: the note, then the merchant when the note does not already say it, then the first item names. NFC, no control characters, one line."""
    note = model_input.clean(args.note)
    merchant = model_input.clean(args.merchant)
    parts = [note, merchant if merchant and normalize(merchant) not in normalize(note) else '', *(model_input.clean(item) for item in args.items[:MAX_ITEMS])]
    return ' '.join(part for part in parts if part)[:MAX_TEXT].rstrip()


def vectors_of(ctx, categories, note_text):
    """({category id: vector}, the note's vector): the stored vectors whose `embedHash` still matches the category's text, and the others embedded now (with the note, one call) and stored."""
    stored = {row['categoryId']: row for row in ctx.db['agentCategoryVectors'].find({'userId': ctx.user_id, 'categoryId': {'$in': [one['_id'] for one in categories]}},
                                                                                   {'categoryId': 1, 'embedHash': 1, 'embedding': 1}, max_time_ms=MAX_TIME_MS)}
    texts = {one['_id']: category_text(one) for one in categories}
    stale = [one['_id'] for one in categories if stored.get(one['_id'], {}).get('embedHash') != sha(texts[one['_id']]) or not stored[one['_id']].get('embedding')]
    made = ctx.embedder.encode([note_text, *(texts[one] for one in stale)])
    for category_id, vector in zip(stale, made[1:]):
        ctx.db['agentCategoryVectors'].update_one({'userId': ctx.user_id, 'categoryId': category_id}, {'$set': {'embedding': vector, 'embedHash': sha(texts[category_id])}}, upsert=True)
        stored[category_id] = {'embedding': vector}
    return {one['_id']: stored[one['_id']]['embedding'] for one in categories}, made[0]


def handle(ctx: ToolContext, args):
    """({'ranked': [{id, name, score}, ...]}, []): every candidate category, nearest first, its score the cosine of the draft with the category's vector or with the nearest of the hints
    that point at it, whichever is higher. Empty when there is nothing to embed or the user has no category to suggest."""
    from ..routing import cosine  # here, not at the top: routing imports tools.period, so the package would import itself

    text = query_text(args)
    categories = list(ctx.db['categories'].find(candidates_filter(ctx.user_id), {'name': 1, 'names': 1, 'keywords': 1}, max_time_ms=MAX_TIME_MS)) if text else []
    if not categories:
        return {'ranked': []}, []
    vectors, note = vectors_of(ctx, categories, text)
    score = {category_id: cosine(note, vector) for category_id, vector in vectors.items()}
    by = {one['_id']: None for one in categories}  # the hint row that set a category's score, if one did
    for hint in ctx.db['agentMemory'].find({'userId': ctx.user_id, 'kind': HINT, 'categoryId': {'$in': list(score)}}, {'categoryId': 1, 'embedding': 1}, max_time_ms=MAX_TIME_MS):
        near = cosine(note, hint['embedding']) if hint.get('embedding') else -1
        if near > score[hint['categoryId']]:
            score[hint['categoryId']], by[hint['categoryId']] = near, hint['_id']
    ranked = sorted(categories, key=lambda one: (-score[one['_id']], category_name(one, 'vi'), str(one['_id'])))
    used = [by[one['_id']] for one in ranked[:TOP] if by[one['_id']]]
    if used and ctx.now:
        ctx.db['agentMemory'].update_many({'userId': ctx.user_id, '_id': {'$in': used}}, {'$set': {'lastUsedAt': ctx.now}})
    return {'ranked': [{'id': str(one['_id']), 'name': category_name(one, 'vi'), 'score': score[one['_id']]} for one in ranked]}, []
