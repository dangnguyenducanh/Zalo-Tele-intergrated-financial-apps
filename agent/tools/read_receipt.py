# read_receipt (docs/02 §2.11.3 "Tools", §2.6): the one place a receipt photo is shown to the model. The tool has no argument the model could fill: the photo
# comes from the request (the context's `image`), so the model can neither pick another image nor ask for it. It reads the photo the way the Qwen receipt service
# (receipts/reader.py) does, because one question about everything on a 2B model puts the cash or the change in `total` and garbles the labels: four focused asks at
# temperature 0 at once, each with one job: the direct read (the shop, the date, the items and the amount to pay as `Reading`), a copy of the printed money lines
# with their labels, a verbatim transcript and a list of the printed numbers. They are only what the model read: which total that gives, and whether the paper really
# prints it, is code's call (receipt_graph.check_total with the picker), never the model's.
# A model that fails is not a crash and not an error class: the reason (down, timeout, status, not_json, deadline) comes back as data, because the graph answers
# differently for "no answer" (503) and "an answer that is not the asked JSON" (UNREADABLE). The direct read is the one that must be JSON; a copy, a transcript or a
# list of numbers that is not JSON (a page with no money lines can do that) shows nothing, and then the total is blank rather than guessed.
from concurrent.futures import ThreadPoolExecutor

from pydantic import BaseModel, ConfigDict, Field

from .. import llm, prompts
from ..llm import ModelFailed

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
    """The direct read of one photo. Every field is required, so the guided JSON always has every key. The order and the names are those of the Qwen receipt service's
    schema, which the 2B model reads the right amount from (it put the cash in the total once `total` came before the items): the total comes after the items, and
    the currency and the confidence after it. A reply cut at the token limit is not JSON at all:
    ponytail: 3000 tokens hold about 60 items, which is why that is the cap; a longer receipt is UNREADABLE, and the receipt eval says if that happens."""
    model_config = ConfigDict(extra='forbid')
    merchant: str | None = Field(max_length=100)
    address: str | None = Field(max_length=200)  # asked for like the service does, and not used
    date: str | None = Field(max_length=40)
    items: list[ReadItem] = Field(max_length=60)
    total_payable: int | None  # the amount to pay as the model read it; check_total decides whether it is shown
    currency: str = Field(max_length=8)
    confidence: float = Field(ge=0, le=1)


class Lines(BaseModel):
    """The copy: the printed money lines with their labels, what check_total checks the total against."""
    model_config = ConfigDict(extra='forbid')
    lines: list[ReadLine] = Field(max_length=60)


class Transcript(BaseModel):
    """A verbatim re-read, which shows what is really printed (the labels of the cash and the change, the amounts)."""
    model_config = ConfigDict(extra='forbid')
    text_lines: list[str] = Field(max_length=80)


class Numbers(BaseModel):
    """A second verbatim re-read, numbers only, for a total the transcript did not show."""
    model_config = ConfigDict(extra='forbid')
    numbers: list[str] = Field(max_length=80)


# task (the json_schema's name), its schema, its prompt file and the tokens its answer may take
ASKS = {'receipt': (Reading, 'read_receipt', 3000), 'lines': (Lines, 'read_receipt_lines', 3000), 'transcript': (Transcript, 'read_receipt_transcript', 2000),
        'numbers': (Numbers, 'read_receipt_numbers', 1500)}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')  # nothing for the model to fill: the image comes from the request


def handle(ctx, args):
    """Four chat completions with the photo, at once: ({'reading': Reading, 'lines': [{label, amount}], 'transcript': [text], 'numbers': [text], 'tokens': (prompt, completion)}, []),
    or ({'failed': reason}, []) when the model did not answer or the direct read was not the asked JSON."""
    def ask(task):
        schema, prompt, tokens = ASKS[task]
        user = [{'type': 'image_url', 'image_url': {'url': ctx.image}}, {'type': 'text', 'text': prompts.load(prompt)}]  # the instructions next to the image, no system message
        try:
            return ctx.model.ask(task, schema, '', user, ctx.deadline, temperature=0.0, max_tokens=tokens, call_seconds=llm.RECEIPT_CALL_SECONDS)
        except ModelFailed as failed:
            return failed

    with ThreadPoolExecutor(max_workers=len(ASKS)) as pool:
        answers = dict(zip(ASKS, pool.map(ask, ASKS)))
    for answer in answers.values():  # no answer at all (down, too slow, an error status, no time left) is no read, whichever ask it was
        if isinstance(answer, ModelFailed) and answer.reason != 'not_json':
            return {'failed': answer.reason}, []
    if isinstance(answers['receipt'], ModelFailed):
        return {'failed': 'not_json'}, []
    value = lambda task, field: [] if isinstance(answers[task], ModelFailed) else getattr(answers[task].value, field)  # an ask that was not the asked JSON shows nothing
    done = [one for one in answers.values() if not isinstance(one, ModelFailed)]
    return {'reading': answers['receipt'].value, 'lines': [line.model_dump() for line in value('lines', 'lines')], 'transcript': value('transcript', 'text_lines'),
            'numbers': value('numbers', 'numbers'), 'tokens': (sum(one.prompt_tokens for one in done), sum(one.completion_tokens for one in done))}, []
