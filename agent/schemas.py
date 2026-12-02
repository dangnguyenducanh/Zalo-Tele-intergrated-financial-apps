# The bodies of POST /v1/turn (docs/02 §2.11.3 contract, docs/04 §4.11 "Agent service API"), POST /v1/receipt (T71) and POST /v1/categorize (T74). A bad body is 422. Every schema refuses unknown
# fields, with one exception: `assistantModel` (T89's per-user model choice, removed by T91) is accepted and dropped (docs/02 §2.15.3).
import binascii
import re
from base64 import b64decode
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

OBJECT_ID = re.compile(r'[0-9a-f]{24}')
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # a receipt photo: the limit of KIE (docs/04 §4.8); Express sends what it holds (the web upload is 4.5 MB at most). Anthropic reads about 5 MB: a larger photo is a failed call (docs/02 §2.15.1)
MAX_IMAGE_BASE64 = 4 * -(-MAX_IMAGE_BYTES // 3)  # the longest base64 text of such a photo
LegacyModel = Literal['qwen', 'auto', 'haiku'] | None  # what T89's Express sent as the user's model choice; the value is never read
MAGIC = {'image/jpeg': b'\xff\xd8\xff', 'image/png': b'\x89PNG\r\n\x1a\n'}  # what the first bytes of each type are (Express reads them the same way: imageType)


class CategoryTap(BaseModel):
    """The body of the one event there is (T74, docs/04 §4.11 "Who calls what"): the user tapped a category under a fallback draft (A7), and Express has already moved the draft and
    added the keyword. `word` is the note's first word, as Express wrote it to the category's `keywords`; the agent's `remember` stores "word → category" as a hint."""
    model_config = ConfigDict(extra='forbid')
    kind: Literal['category_tap']
    word: str = Field(min_length=1, max_length=40)
    categoryId: str = Field(pattern=f'^{OBJECT_ID.pattern}$')


class TurnRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    trigger: Literal['chat', 'confirm', 'schedule', 'event']
    userId: str
    channel: Literal['web', 'telegram', 'zalo', 'whatsapp']
    threadKey: str = Field(min_length=1, max_length=128)
    requestId: str = Field(min_length=1, max_length=256)  # a chat reference or the drawer's id: any text, only unique per user
    text: str | None = Field(default=None, max_length=20000)  # ingress answers a text over 500 itself; this only stops absurd bodies
    actionId: str | None = None
    skill: str | None = Field(default=None, max_length=64)
    language: Literal['vi', 'en']
    today: date  # the Vietnam date
    month: str | None = Field(default=None, pattern=r'^[0-9]{4}-(0[1-9]|1[0-2])$')  # the period when the question names none
    event: CategoryTap | None = None  # what happened, for a `trigger: event` turn (and only for it)
    allowLlm: bool = False
    assistantModel: LegacyModel = Field(default=None, exclude=True)  # sent by a staging build of T89, ignored (docs/02 §2.15.3): it is kept out of the trace's request too

    @field_validator('userId', 'actionId')
    @classmethod
    def object_id(cls, value):
        if value is not None and not OBJECT_ID.fullmatch(value):
            raise ValueError('not an ObjectId')
        return value

    @model_validator(mode='after')
    def an_event_turn_has_its_event(self):
        if (self.trigger == 'event') != (self.event is not None):
            raise ValueError('an event turn carries an event and no other turn does')
        return self


class ReceiptRequest(BaseModel):
    """The body of POST /v1/receipt (docs/04 §4.11 "Agent service API"). A bad body is 422, and the refusal names the field and the rule, never the value."""
    model_config = ConfigDict(extra='forbid')
    userId: str = Field(pattern=f'^{OBJECT_ID.pattern}$')  # pydantic's pattern is a search, so it is anchored
    image: str = Field(min_length=1, max_length=MAX_IMAGE_BASE64)  # base64 of the bytes Express already holds
    mime: Literal['image/jpeg', 'image/png']
    platform: Literal['web', 'telegram', 'zalo', 'whatsapp']
    fileRef: str = Field(min_length=1, max_length=256)  # the chat platform's reference of the photo, as in transactions.receipt.fileRef: it is never the image
    allowLlm: bool  # required: Express's global model gate (decision D29); false is a 503 with no model call
    requestId: str | None = Field(default=None, min_length=1, max_length=256)  # the uuid Express makes for this call: the trace stores it so a stub trace and a row can be matched (docs/02 §2.13.1)
    assistantModel: LegacyModel = Field(default=None, exclude=True)  # as on /v1/turn: accepted and ignored

    @model_validator(mode='after')
    def photo_is_the_type_it_says(self):
        # ponytail: the type is checked by its first bytes and the size by the text's length; there is no Pillow here, so no pixel limit: a photo Anthropic refuses as too large comes back as a failed call (503).
        try:
            data = b64decode(self.image, validate=True)
        except binascii.Error:
            raise ValueError('not base64') from None
        if not data.startswith(MAGIC[self.mime]):
            raise ValueError('not the type it says')
        return self


class CategorizeRequest(BaseModel):
    """The body of POST /v1/categorize (docs/02 §2.11.4 "Category suggestion", docs/04 §4.11 "Agent service API"): what Express knows of a draft that fell back to Khác/Other.
    `allowLlm` is Express's model gate; false makes the answer the embedding's alone. A bad body is 422."""
    model_config = ConfigDict(extra='forbid')
    userId: str = Field(pattern=f'^{OBJECT_ID.pattern}$')
    note: str = Field(max_length=500)  # the draft's note; a receipt draft's note is its merchant
    merchant: str | None = Field(default=None, max_length=100)
    items: list[Annotated[str, StringConstraints(max_length=100)]] | None = Field(default=None, max_length=20)  # the receipt's item names
    allowLlm: bool  # required, as on /v1/receipt: a caller that forgets it gets a 422, not a quiet "rules only"
    requestId: str | None = Field(default=None, min_length=1, max_length=256)  # as on /v1/receipt: the uuid Express makes, kept on the trace
    assistantModel: LegacyModel = Field(default=None, exclude=True)  # as on /v1/turn: accepted and ignored
