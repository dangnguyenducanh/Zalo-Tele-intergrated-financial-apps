# The model of the service: Claude Haiku 5.5 through Anthropic's Messages API, the only one (docs/02 §2.15). HaikuModel is asked for the JSON schema of the node that asks and returns an `Answer`;
# everything it says is validated again with pydantic, and every way it can fail is one exception, ModelFailed: the node that asked answers from the rules and the templates instead (docs/02 §2.11.3),
# so a missing key, a slow or confused model never breaks a turn. HaikuTurn is the model as one request sees it: the gate's last question ("is there a key?") and the trace of every call.
# What is asked and what comes back is never written to a log: only the reason a call failed, as a short word. The Anthropic key is read once, in app.py, and appears in no message, log line or trace.
import logging
import re
import time
from dataclasses import dataclass

import anthropic
from pydantic import BaseModel, ValidationError

MAX_TOKENS = 512
CALL_SECONDS = 10  # one call never waits longer than this, whatever the turn has left
RECEIPT_CALL_SECONDS = 45  # one ask of a receipt read (docs/02 §2.6): a photo takes longer than a sentence; the read has 60 s in all
DOWN_SECONDS = 10  # after a call that timed out or could not connect, the next calls fail at once, with no request, for this long (the ChatModel of the old design did the same for a stopped Qwen)
MIN_LEFT = 2  # with less of the turn's time left than this, the model is not asked
logging.getLogger('anthropic').setLevel(logging.WARNING)  # the SDK's own DEBUG log writes the whole request, prompt included: off, even when someone turns DEBUG on for the rest
ANTHROPIC_URL = 'https://api.anthropic.com'  # fixed here, never read from ANTHROPIC_BASE_URL: no setting can send a prompt anywhere else
OPENROUTER_URL = 'https://openrouter.ai/api'  # OpenRouter's Anthropic-compatible Messages API, used when OPENROUTER_API_KEY is set (app.py); fixed here too
OPENROUTER_MODELS = {'claude-haiku-5-5': 'anthropic/claude-haiku-5.5'}  # OpenRouter's name of the model; the answer, the rows, the trace and /health keep Anthropic's
TRANSIENT = {408, 409, 429}  # 4xx statuses that say "not now" (a timeout, a conflict, a rate limit), not "this key cannot answer"; tools/set-agent-secret.sh keeps the same list
ERROR_TYPE = re.compile(r'[a-z_]{1,40}')  # the shape of Anthropic's `error.type` (invalid_request_error, authentication_error…): anything else in that place is not kept


def status_detail(failed):
    """"400 invalid_request_error": the status code and Anthropic's error type of an APIStatusError, never its message (which could hold some of what was sent)."""
    error = failed.body.get('error') if isinstance(failed.body, dict) else None
    kind = error.get('type') if isinstance(error, dict) else None
    return f"{failed.status_code} {kind if isinstance(kind, str) and ERROR_TYPE.fullmatch(kind) else 'error'}"


class ModelFailed(Exception):
    """The model gave nothing usable. `reason` is one short word: down, timeout, status, refusal, not_json or deadline. `detail` says which status: "400 invalid_request_error" (no message text)."""

    def __init__(self, reason, raw=None, detail=None):
        super().__init__(reason)
        self.reason, self.detail = reason, detail
        self.raw = raw  # what the model said, when it said something that was not the asked JSON (the trace keeps it; no log does)


@dataclass(frozen=True)
class Answer:
    value: BaseModel  # the reply, validated against the schema that was asked for
    prompt_tokens: int
    completion_tokens: int
    raw: str = ''  # the text the model answered, as it came (the trace keeps it)
    model: str = ''  # the served name of the model that answered (claude-haiku-5-5)
    provider: str | None = None  # anthropic


DATA_URL = re.compile(r'data:(image/[a-z+.-]+);base64,(.*)', re.S)


def blocks(user):
    """The content of the user message: a text as it is, or the parts of a receipt ask (the photo as a data URL, the instruction text) as an `image` block and a `text` block."""
    if isinstance(user, str):
        return user
    out = []
    for part in user:
        found = DATA_URL.fullmatch(part['image_url']['url']) if part.get('type') == 'image_url' else None
        out.append({'type': 'image', 'source': {'type': 'base64', 'media_type': found.group(1), 'data': found.group(2)}} if found else {'type': 'text', 'text': part['text']})
    return out


class HaikuModel:
    """Claude Haiku 5.5 (docs/02 §2.15.2). `usage` (usage.Usage) counts every call that answered, for the Health page's spend; nothing reads it to refuse a call."""
    provider = 'anthropic'

    def __init__(self, api_key, model, usage=None, *, openrouter=False, http_client=None, down_seconds=DOWN_SECONDS, clock=time.monotonic):
        self.model, self.usage = model, usage
        self.api_model = OPENROUTER_MODELS.get(model, model) if openrouter else model  # the name the request carries
        self.down_seconds, self.clock, self.down_until = down_seconds, clock, 0.0  # the short memory of "Anthropic is not answering": without it every question waits for its own timeout
        self.failing = None  # "401 authentication_error" while Anthropic refuses this key (BUG-057): set by a 4xx that is not TRANSIENT, cleared by the next call that answers; /health shows it
        self.client = anthropic.Anthropic(api_key=api_key, base_url=OPENROUTER_URL if openrouter else ANTHROPIC_URL, max_retries=0, timeout=CALL_SECONDS,
                                          http_client=http_client or anthropic.DefaultHttpxClient(trust_env=False))  # trust_env False: HTTPS_PROXY and the like are never read, so no setting sends the key and the prompts through another host

    def ask(self, task, schema, system, user, deadline, *, max_tokens=MAX_TOKENS, call_seconds=CALL_SECONDS):
        """One structured completion. `task` names the schema for the trace, `schema` is the pydantic class the answer must fit, `deadline` is a time.monotonic() value (the turn's). `user` is a text, or the
        content parts of a message (a receipt read sends the photo and its instructions as parts, with no system message). An empty `system` leaves the system message out. Haiku 5.5 refuses a
        `temperature` or `top_p`, so none is sent. Raises ModelFailed: down, timeout, status (any 4xx or 5xx, a bad key included, with the code and error type as `detail`), refusal, not_json (the text is not the schema; the raw text is kept for the trace) or deadline.
        A call that timed out or could not connect makes the next ones within DOWN_SECONDS raise `down` at once, with no request, so a turn does not wait for a second timeout and the next turns do not wait for one."""
        if self.clock() < self.down_until:
            raise ModelFailed('down')
        left = deadline - time.monotonic()
        if left < MIN_LEFT:
            raise ModelFailed('deadline')
        try:
            reply = self.client.messages.create(
                model=self.api_model, max_tokens=max_tokens, timeout=min(left, call_seconds), **({'system': system} if system else {}), messages=[{'role': 'user', 'content': blocks(user)}],
                output_config={'format': {'type': 'json_schema', 'schema': anthropic.transform_schema(schema.model_json_schema())}, 'effort': 'low'})
        except anthropic.APITimeoutError:
            self.down_until = self.clock() + self.down_seconds
            raise ModelFailed('timeout') from None
        except anthropic.APIConnectionError:
            self.down_until = self.clock() + self.down_seconds
            raise ModelFailed('down') from None
        except anthropic.APIStatusError as failed:  # an error status, a bad key included
            detail = status_detail(failed)
            if 400 <= failed.status_code < 500 and failed.status_code not in TRANSIENT:
                self.failing = detail  # every call will fail the same way until the key is fixed
            raise ModelFailed('status', detail=detail) from None
        except anthropic.AnthropicError:  # anything else the SDK raises
            raise ModelFailed('status') from None
        self.failing = None  # Anthropic answered: the key works
        used = reply.usage  # a reply that came is billed whatever it holds, so it is counted before it is read: a refusal, a cut text and a wrong shape count too (a call that raised above has no reply and adds nothing)
        in_tokens, out_tokens = getattr(used, 'input_tokens', 0) or 0, getattr(used, 'output_tokens', 0) or 0
        if self.usage is not None:
            self.usage.add(in_tokens, out_tokens, self.model)
        if reply.stop_reason == 'refusal':
            raise ModelFailed('refusal')
        raw = ''.join(block.text for block in reply.content if block.type == 'text')
        try:
            value = schema.model_validate_json(raw)  # a reply cut at the token limit is not JSON either
        except ValidationError:
            raise ModelFailed('not_json', raw) from None
        return Answer(value, in_tokens, out_tokens, raw, self.model, 'anthropic')


class HaikuTurn:
    """The model as one request sees it (docs/02 §2.15.2): Haiku, or nothing when the service has no key. `open()` is the gate's last question; `ask()` is Haiku's, and every call, answered or
    failed, goes into the request's `trace` (trace.py). `model` and `provider` are those of the answer given last. A text the guard refuses is not a failure and never reaches here."""

    def __init__(self, haiku, trace=None):
        self.haiku = haiku
        self.client = trace.recording(haiku) if trace is not None and haiku is not None else haiku
        self.model = self.provider = None

    def open(self):
        """A key is set, so Haiku can be asked."""
        return self.haiku is not None

    def ask(self, task, schema, system, user, deadline, **options):
        """Haiku's answer, or ModelFailed (`down` when there is no key). The model that answered is kept for the row."""
        if self.haiku is None:
            raise ModelFailed('down')
        answer = self.client.ask(task, schema, system, user, deadline, **options)
        self.model, self.provider = answer.model, answer.provider
        return answer
