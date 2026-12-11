# remember(word, categoryId | fact) (docs/02 §2.11.3 "Tools", docs/03 §3.7 `agentMemory`): the one tool that writes the agent's own memory, and only what the user confirmed by tapping or asked for in
# their own words. A chat request "nhớ giúp tôi là …" (BUG-063, routing.asks_to_remember) runs `ghi_nho` with `fact`: the words after the verb, stored as they were typed (kind
# `preference`, source `chat`, cut at a word past 200 characters and said so); `recall_memory` matches such rows into a later turn's trace, and no answer uses them yet. The
# A7 tap (a category under a draft that fell back to Khác) makes Express move the draft and add the word to the category's keywords, then send a `trigger: event` turn whose skill
# `ghi_nho` runs this. It stores the fact "word → category" with its embedding, so `suggest_category` finds the hint and `recall_memory` can too. The model never calls it: it is
# in no agent-mode skill's tool list, and the only skill that has it is run by name from an event Express sends.
# One row per fact (`userId`, `text` unique): the same tap again updates it. At most 200 rows a user: the one used longest ago goes first, a row never used before one used, and
# the row just written is the newest, so it stays.
# ponytail: a user who taps a different category for the same word keeps both hints until the older one ages out; the newest tap is the one `lastUsedAt` favours. Drop the older
# hint of the same word here if the eval shows the clash matters.
from datetime import datetime, timezone

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator

from .. import model_input
from .scope import MAX_TIME_MS, NotYours, ObjectIdText, category_name
from .suggest_category import HINT, candidates_filter, sha

MAX_ROWS = 200  # rows of memory per user (docs/03 §3.7)
MAX_FACT = 200  # characters of a fact the user asked to remember; a longer one is cut at a word
MAX_ASKED = 2000  # characters a fact may arrive with (a turn's text is far shorter)
NOTED = {'vi': 'Ghi chú', 'en': 'Note'}
SHORTENED = {'vi': 'Ghi chú (đã rút gọn)', 'en': 'Note (shortened)'}
EPOCH = datetime.min.replace(tzinfo=timezone.utc)


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    word: str | None = Field(None, min_length=1, max_length=40)  # the note's first word, as the keyword was added
    categoryId: ObjectIdText | None = None
    fact: str | None = Field(None, min_length=1, max_length=MAX_ASKED)  # what the user asked to remember, in their own words

    @model_validator(mode='after')
    def one_kind(self):
        tap = self.word is not None and self.categoryId is not None
        if tap == (self.fact is not None) or (not tap and (self.word or self.categoryId)):
            raise ValueError('either a word and a category, or a fact')
        return self

    @model_serializer(mode='wrap')
    def lean(self, handler):
        """The stored arguments hold the form that was used: a tap's word and category, or the fact."""
        return {key: value for key, value in handler(self).items() if value is not None}


def trim(db, user_id):
    """Keep at most MAX_ROWS rows for the user: drop the ones never used (oldest first), then the ones used longest ago."""
    rows = list(db['agentMemory'].find({'userId': user_id}, {'lastUsedAt': 1, 'createdAt': 1}, max_time_ms=MAX_TIME_MS))
    extra = len(rows) - MAX_ROWS
    if extra > 0:
        oldest = sorted(rows, key=lambda row: (row.get('lastUsedAt') is not None, row.get('lastUsedAt') or row.get('createdAt') or EPOCH, row.get('createdAt') or EPOCH, row['_id']))
        db['agentMemory'].delete_many({'userId': user_id, '_id': {'$in': [row['_id'] for row in oldest[:extra]]}})


def store(ctx, text, fields):
    """Upsert the row of `text` for the user with `fields`, embedded unless the same text is already stored with its embedding, then trim the user's rows."""
    now = ctx.now or datetime.now(timezone.utc)
    stored = ctx.db['agentMemory'].find_one({'userId': ctx.user_id, 'text': text}, {'embedHash': 1}, max_time_ms=MAX_TIME_MS)
    fields = {**fields, 'lastUsedAt': now}
    if not stored or stored.get('embedHash') != sha(text):
        fields |= {'embedding': ctx.embedder.encode([text])[0], 'embedHash': sha(text)}
    ctx.db['agentMemory'].update_one({'userId': ctx.user_id, 'text': text}, {'$set': fields, '$setOnInsert': {'createdAt': now}}, upsert=True)
    trim(ctx.db, ctx.user_id)  # ponytail: two writes at once at 200 rows can leave 201 for a moment; the next write trims it


def shorten(text):
    """A fact cut to MAX_FACT characters at the last whole word, with "…"."""
    head = text[:MAX_FACT - 1]
    return (head.rsplit(' ', 1)[0] if ' ' in head else head).rstrip() + '…'


def handle(ctx, args):
    """A fact: stores it as typed and returns ({'remembered': text}, [one fact that names it]). A tap: stores "word → category" and returns ({'remembered': text}, []). The category
    must be one of the user's own live expense categories (NotYours otherwise): the id comes from Express's event, and it is checked here as every id a tool takes is. A fact
    already stored is not embedded again."""
    if args.fact is not None:
        text = model_input.clean(args.fact)
        if not text:
            raise ValueError('no fact')
        cut = len(text) > MAX_FACT
        text = shorten(text) if cut else text
        store(ctx, text, {'kind': 'preference', 'source': 'chat'})
        return {'remembered': text}, [{'id': 'remembered', 'label': (SHORTENED if cut else NOTED).get(ctx.language, NOTED['vi']), 'display': text}]
    word = model_input.clean(args.word).lower()
    category = ctx.db['categories'].find_one({**candidates_filter(ctx.user_id), '_id': ObjectId(args.categoryId)}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)
    if category is None:
        raise NotYours
    if not word:  # only spaces or control characters
        raise ValueError('no word')
    text = f'{word} → {category_name(category, "vi")}'
    store(ctx, text, {'kind': HINT, 'source': 'a7_tap', 'categoryId': category['_id']})
    return {'remembered': text}, []
