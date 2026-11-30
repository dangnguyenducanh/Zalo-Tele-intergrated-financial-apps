# read_receipt (docs/02 §2.11.3 "Tools", §2.6): the one place a receipt photo is shown to the model. The tool has no argument the model could fill: the photo
# comes from the request (the context's `image`), so the model can neither pick another image nor ask for it. It returns what the model read, as the
# guided JSON of `Reading`; which total that gives is code's call (receipt_graph.check_total), never the model's.
# A model that fails is not a crash and not an error class: the reason (down, timeout, status, not_json, deadline) comes back as data, because the graph
# answers differently for "no answer" (503) and "an answer that is not the asked JSON" (UNREADABLE).
from pydantic import BaseModel, ConfigDict, Field

from .. import llm, prompts
from ..llm import ModelFailed

ASK = 'Đọc hoá đơn này. Read this receipt.'  # the line next to the image; the instructions are the system prompt (agent/prompts/read_receipt.txt)


class ReadLine(BaseModel):
    model_config = ConfigDict(extra='forbid')
    label: str = Field(max_length=80)  # copied as printed, in the receipt's own language
    amount: int


class ReadItem(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(max_length=100)
    quantity: float | None
    unitPrice: int | None
    amount: int


class Reading(BaseModel):
    """What the model reads from one photo. Every field is required, so the guided JSON always has every key. A reply cut at the token limit is not JSON at all:
    ponytail: 1024 tokens hold about 20 lines and 20 items, which is why those are the caps; a longer receipt is UNREADABLE, and the receipt eval says if that happens."""
    model_config = ConfigDict(extra='forbid')
    merchant: str | None = Field(max_length=100)
    date: str | None = Field(max_length=40)
    currency: str = Field(max_length=8)
    total: int | None  # the amount to pay as the model read it; check_total decides whether it is shown
    lines: list[ReadLine] = Field(max_length=20)  # the printed money lines with their labels: what check_total checks the total against
    items: list[ReadItem] = Field(max_length=20)
    confidence: float = Field(ge=0, le=1)


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')  # nothing for the model to fill: the image comes from the request


def handle(ctx, args):
    """One chat completion with the photo: ({'reading': Reading, 'tokens': (prompt, completion)}, []), or ({'failed': reason}, [])."""
    user = [{'type': 'image_url', 'image_url': {'url': ctx.image}}, {'type': 'text', 'text': ASK}]
    try:
        answer = ctx.model.ask('receipt', Reading, prompts.load('read_receipt'), user, ctx.deadline, temperature=llm.WORDING_TEMPERATURE, top_p=llm.WORDING_TOP_P,
                               max_tokens=llm.RECEIPT_TOKENS, call_seconds=llm.RECEIPT_CALL_SECONDS)
    except ModelFailed as failed:
        return {'failed': failed.reason}, []
    return {'reading': answer.value, 'tokens': (answer.prompt_tokens, answer.completion_tokens)}, []
