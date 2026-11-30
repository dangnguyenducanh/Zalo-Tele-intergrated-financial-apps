# The bodies of POST /v1/turn (docs/02 §2.11.3 contract, docs/04 §4.11 "Agent service API") and POST /v1/receipt (T71). A bad body is 422.
import binascii
import re
from base64 import b64decode
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

OBJECT_ID = re.compile(r'[0-9a-f]{24}')
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # a receipt photo: the limit of KIE and of the Qwen service (docs/04 §4.8); Express sends what it holds (the web upload is 4.5 MB at most)
MAX_IMAGE_BASE64 = 4 * -(-MAX_IMAGE_BYTES // 3)  # the longest base64 text of such a photo
MAGIC = {'image/jpeg': b'\xff\xd8\xff', 'image/png': b'\x89PNG\r\n\x1a\n'}  # what the first bytes of each type are (Express reads them the same way: imageType)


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
    allowLlm: bool = False

    @field_validator('userId', 'actionId')
    @classmethod
    def object_id(cls, value):
        if value is not None and not OBJECT_ID.fullmatch(value):
            raise ValueError('not an ObjectId')
        return value


class ReceiptRequest(BaseModel):
    """The body of POST /v1/receipt (docs/04 §4.11 "Agent service API"). A bad body is 422, and the refusal names the field and the rule, never the value."""
    model_config = ConfigDict(extra='forbid')
    userId: str = Field(pattern=f'^{OBJECT_ID.pattern}$')  # pydantic's pattern is a search, so it is anchored
    image: str = Field(min_length=1, max_length=MAX_IMAGE_BASE64)  # base64 of the bytes Express already holds
    mime: Literal['image/jpeg', 'image/png']
    platform: Literal['web', 'telegram', 'zalo', 'whatsapp']
    fileRef: str = Field(min_length=1, max_length=256)  # the chat platform's reference of the photo, as in transactions.receipt.fileRef: it is never the image
    allowLlm: bool  # required: Express's global model gate (decision D29); false is a 503 with no model call

    @model_validator(mode='after')
    def photo_is_the_type_it_says(self):
        # ponytail: the type is checked by its first bytes and the size by the text's length; there is no Pillow here, so no pixel limit: a photo vLLM refuses as too large comes back as a failed call (503).
        try:
            data = b64decode(self.image, validate=True)
        except binascii.Error:
            raise ValueError('not base64') from None
        if not data.startswith(MAGIC[self.mime]):
            raise ValueError('not the type it says')
        return self
