# The client of the local model (docs/02 §2.11.4): vLLM's OpenAI-compatible API on this machine, asked for guided JSON in non-thinking
# mode. Everything it can answer is validated again with pydantic, and every way it can fail is one exception, ModelFailed: the node that
# asked falls back to the rules (docs/02 §2.11.3), so a stopped, slow or confused model never breaks a turn.
# What is asked and what comes back is never written to a log: only the reason a call failed, as a short word.
import time
from dataclasses import dataclass

import openai
from pydantic import BaseModel, ValidationError

TEMPERATURE = 0.2  # decide and the rewrite
WORDING_TEMPERATURE, WORDING_TOP_P = 0.7, 0.8  # the model card's settings, for the wording of an agent-mode answer
MAX_TOKENS = 512
CALL_SECONDS = 10  # one call never waits longer than this, whatever the turn has left
RECEIPT_CALL_SECONDS = 45  # one ask of a receipt read (docs/02 §2.11.4): a photo takes longer than a sentence; the read has 60 s in all
MIN_LEFT = 2  # with less of the turn's time left than this, the model is not asked
HEALTH_SECONDS = 5  # a health answer, or a failed call, is remembered this long


class ModelFailed(Exception):
    """The model gave nothing usable. `reason` is one short word: down, timeout, status, not_json or deadline."""

    def __init__(self, reason, raw=None):
        super().__init__(reason)
        self.reason = reason
        self.raw = raw  # what the model said, when it said something that was not the asked JSON (the trace keeps it; no log does)


@dataclass(frozen=True)
class Answer:
    value: BaseModel  # the reply, validated against the schema that was asked for
    prompt_tokens: int
    completion_tokens: int
    raw: str = ''  # the text the model answered, as it came (the trace keeps it)


class ChatModel:
    def __init__(self, base_url, model, *, http_client=None, health_seconds=HEALTH_SECONDS, clock=time.monotonic):
        self.model = model  # the name vLLM serves it under (--served-model-name)
        self.client = openai.OpenAI(base_url=base_url, api_key='none', max_retries=0, timeout=CALL_SECONDS, http_client=http_client)  # no key: it is on this machine
        self.health_seconds, self.clock = health_seconds, clock
        self.seen = None  # (healthy, when): the last answer and when it was given

    def healthy(self):
        """True when vLLM answers and serves our model. Asked at most once a window, and a call that failed counts as an answer."""
        now = self.clock()
        if self.seen and now - self.seen[1] < self.health_seconds:
            return self.seen[0]
        try:
            ok = any(one.id == self.model for one in self.client.models.list(timeout=2).data)
        except Exception:  # any failure is "down"
            ok = False
        self.seen = (ok, now)
        return ok

    def ask(self, task, schema, system, user, deadline, *, temperature=TEMPERATURE, top_p=None, max_tokens=MAX_TOKENS, call_seconds=CALL_SECONDS):
        """One guided-JSON completion. `task` names the schema, `schema` is the pydantic class the answer must fit, `deadline` is a
        time.monotonic() value (the turn's). `user` is a text, or the content parts of a message (a receipt read sends the image and its instructions as text, with no system
        message: the 2B model garbles a photo read whose instructions are in the system role). An empty `system` leaves the system message out.
        Raises ModelFailed. The wording asks with temperature 0.7 and top_p 0.8; a receipt read asks at temperature 0 with its own tokens and RECEIPT_CALL_SECONDS (tools/read_receipt.py)."""
        left = deadline - time.monotonic()
        if left < MIN_LEFT:
            raise ModelFailed('deadline')
        try:
            reply = self.client.chat.completions.create(
                model=self.model, temperature=temperature, max_tokens=max_tokens, timeout=min(left, call_seconds), **({} if top_p is None else {'top_p': top_p}),
                messages=[*([{'role': 'system', 'content': system}] if system else []), {'role': 'user', 'content': user}],
                response_format={'type': 'json_schema', 'json_schema': {'name': task, 'schema': schema.model_json_schema(), 'strict': True}},
                extra_body={'chat_template_kwargs': {'enable_thinking': False}})  # the 2B model loops when it thinks
        except openai.APITimeoutError:
            self.seen = (False, self.clock())  # the next turn does not wait for it too
            raise ModelFailed('timeout') from None
        except openai.APIConnectionError:
            self.seen = (False, self.clock())
            raise ModelFailed('down') from None
        except openai.OpenAIError:  # an error status (the SDK raises APIStatusError, a subclass)
            raise ModelFailed('status') from None
        try:
            raw = reply.choices[0].message.content or ''
            value = schema.model_validate_json(raw)
        except (ValidationError, IndexError, AttributeError):  # a reply cut at the token limit is not JSON either
            raise ModelFailed('not_json', locals().get('raw')) from None
        usage = reply.usage
        return Answer(value, getattr(usage, 'prompt_tokens', 0) or 0, getattr(usage, 'completion_tokens', 0) or 0, raw)
