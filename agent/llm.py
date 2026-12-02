# The clients of the two models (docs/02 §2.11.4, §2.14.2). ChatModel is the local one: vLLM's OpenAI-compatible API on this machine, asked for guided JSON in non-thinking mode. HaikuModel is
# Claude Haiku 5.5 through Anthropic's Messages API, asked for the same JSON schema; it has the same `ask()` and returns the same `Answer`. Everything either can answer is validated again with
# pydantic, and every way either can fail is one exception, ModelFailed: the node that asked falls back to the other model (Ordered, the user's choice) and then to the rules (docs/02 §2.11.3),
# so a stopped, slow or confused model never breaks a turn. What is asked and what comes back is never written to a log: only the reason a call failed, as a short word. The Anthropic key is read
# once, here, and appears in no message, log line or trace.
import logging
import re
import time
from dataclasses import dataclass

import anthropic
import openai
from pydantic import BaseModel, ValidationError

TEMPERATURE = 0.2  # decide and the rewrite
WORDING_TEMPERATURE, WORDING_TOP_P = 0.7, 0.8  # the model card's settings, for the wording of an agent-mode answer
MAX_TOKENS = 512
CALL_SECONDS = 10  # one call never waits longer than this, whatever the turn has left
RECEIPT_CALL_SECONDS = 45  # one ask of a receipt read (docs/02 §2.11.4): a photo takes longer than a sentence; the read has 60 s in all
MIN_LEFT = 2  # with less of the turn's time left than this, the model is not asked
HEALTH_SECONDS = 5  # a health answer, or a failed call, is remembered this long
FALLBACK_LEFT = 3  # a second model is asked only with this many seconds of the turn left (docs/02 §2.14.2)
CHOICES = ('qwen', 'auto', 'haiku')  # users.assistantModel
logging.getLogger('anthropic').setLevel(logging.WARNING)  # the SDK's own DEBUG log writes the whole request, prompt included: off, even when someone turns DEBUG on for the rest
ANTHROPIC_URL = 'https://api.anthropic.com'  # fixed here, never read from ANTHROPIC_BASE_URL: no setting can send a prompt anywhere else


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
    model: str = ''  # the served name of the model that answered (qwen3.5-2b or claude-haiku-5-5)
    provider: str | None = None  # local (our GPU host) or anthropic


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
        return Answer(value, getattr(usage, 'prompt_tokens', 0) or 0, getattr(usage, 'completion_tokens', 0) or 0, raw, self.model, 'local')


DATA_URL = re.compile(r'data:(image/[a-z+.-]+);base64,(.*)', re.S)


def blocks(user):
    """The content of the user message for Anthropic: a text as it is, or the parts of a receipt ask (the photo as a data URL, the instruction text) as an `image` block and a `text` block."""
    if isinstance(user, str):
        return user
    out = []
    for part in user:
        found = DATA_URL.fullmatch(part['image_url']['url']) if part.get('type') == 'image_url' else None
        out.append({'type': 'image', 'source': {'type': 'base64', 'media_type': found.group(1), 'data': found.group(2)}} if found else {'type': 'text', 'text': part['text']})
    return out


class HaikuModel:
    """Claude Haiku 5.5 behind the same `ask()` as ChatModel (docs/02 §2.14.2 "How Haiku is called"). `usage` (usage.Usage) counts every call that answered, for the monthly limit."""
    provider = 'anthropic'

    def __init__(self, api_key, model, usage=None, *, http_client=None):
        self.model, self.usage = model, usage
        self.client = anthropic.Anthropic(api_key=api_key, base_url=ANTHROPIC_URL, max_retries=0, timeout=CALL_SECONDS,
                                          http_client=http_client or anthropic.DefaultHttpxClient(trust_env=False))  # trust_env False: HTTPS_PROXY and the like are never read, so no setting sends the key and the prompts through another host

    def available(self):
        """True while this month's spend is under the limit (usage.Usage; no count to read means no limit that can be checked, so not available)."""
        return self.usage is not None and self.usage.available()

    def ask(self, task, schema, system, user, deadline, *, temperature=None, top_p=None, max_tokens=MAX_TOKENS, call_seconds=CALL_SECONDS):
        """One structured completion with the node's schema. Haiku 5.5 refuses a non-default temperature or top_p, so those options are accepted (the nodes send them for Qwen) and ignored.
        Raises ModelFailed: down, timeout, status (any 4xx or 5xx), refusal, not_json (the text is not the schema; the raw text is kept for the trace) or deadline."""
        left = deadline - time.monotonic()
        if left < MIN_LEFT:
            raise ModelFailed('deadline')
        try:
            reply = self.client.messages.create(
                model=self.model, max_tokens=max_tokens, timeout=min(left, call_seconds), **({'system': system} if system else {}), messages=[{'role': 'user', 'content': blocks(user)}],
                output_config={'format': {'type': 'json_schema', 'schema': anthropic.transform_schema(schema.model_json_schema())}, 'effort': 'low'})
        except anthropic.APITimeoutError:
            raise ModelFailed('timeout') from None
        except anthropic.APIConnectionError:
            raise ModelFailed('down') from None
        except anthropic.AnthropicError:  # an error status (the SDK raises APIStatusError, a subclass), a bad key included
            raise ModelFailed('status') from None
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


class Models:
    """The two models of the service, either of which may be missing (no vLLM address, no key)."""

    def __init__(self, qwen=None, haiku=None):
        self.qwen, self.haiku = qwen, haiku

    def turn(self, choice, trace=None):
        return Ordered(self, choice, trace)


class Ordered:
    """What one request asks, in the order the user chose (docs/02 §2.14.2): `qwen` Qwen only; `auto` Qwen, then Haiku when Qwen fails; `haiku` Haiku, then Qwen. Haiku is in the order only when it
    is available (a key, and this month's spend under the limit); Qwen only when it answers. Whatever is asked is asked with the same prompt and the same schema. A text the guard refuses is
    not a failure and never reaches here. `model` and `provider` are those of the answer given last; `trace` (trace.py) keeps every attempt, a failure that the other model covered as
    "ModelFailed: timeout → haiku"."""

    def __init__(self, models, choice, trace=None):
        self.models, self.choice, self.trace = models, choice if choice in CHOICES else 'qwen', trace
        self.model = self.provider = None
        self.up = {}

    def qwen_up(self):
        """Qwen answers: vLLM serves our model (ChatModel.healthy, which is itself asked at most every few seconds). Worked out once per request."""
        if 'qwen' not in self.up:
            try:
                self.up['qwen'] = self.models.qwen is not None and bool(self.models.qwen.healthy())
            except Exception:
                self.up['qwen'] = False
        return self.up['qwen']

    def haiku_up(self):
        """Haiku may be asked: the user did not choose `qwen`, a key is set and the month's limit is not reached. Worked out once per request."""
        if 'haiku' not in self.up:
            try:
                self.up['haiku'] = self.choice != 'qwen' and self.models.haiku is not None and bool(self.models.haiku.available())
            except Exception:
                self.up['haiku'] = False
        return self.up['haiku']

    def names(self):
        """The models of this request in the order they are asked: Qwen is always there when it exists (a receipt does not ask whether it is up), Haiku only when available."""
        order = {'qwen': ['qwen'], 'auto': ['qwen', 'haiku'], 'haiku': ['haiku', 'qwen']}[self.choice]
        return [name for name in order if (name == 'qwen' and self.models.qwen is not None) or (name == 'haiku' and self.haiku_up())]

    def open(self):
        """The gate's last question: at least one model of the order answers now."""
        return self.qwen_up() or self.haiku_up()

    def client(self, name):
        """The model of that name, wrapped for the trace when there is one."""
        model = self.models.qwen if name == 'qwen' else self.models.haiku
        return self.trace.recording(model) if self.trace is not None else model

    def covered(self, asked, failed, task, system, user, later):
        """A model failed, or was known to be down and not asked: the trace says so, with the model that is asked next."""
        if self.trace is None:
            return
        tail = f' → {later}' if later else ''
        if asked and self.trace.calls and self.trace.calls[-1].get('error'):
            self.trace.calls[-1]['error'] += tail
        elif not asked:
            self.trace.skipped(task, system, user, f'ModelFailed: {failed.reason}{tail}')

    def ask(self, task, schema, system, user, deadline, **options):
        """The first model of the order; on ModelFailed the next one, when the turn has FALLBACK_LEFT seconds. Raises the last ModelFailed."""
        names, failed = self.names(), None
        for place, name in enumerate(names):
            if place and deadline - time.monotonic() < FALLBACK_LEFT:
                break
            later = names[place + 1] if place + 1 < len(names) and deadline - time.monotonic() >= FALLBACK_LEFT else None
            asked = False
            try:
                if name == 'qwen' and not self.qwen_up():
                    raise ModelFailed('down')
                asked = True
                answer = self.client(name).ask(task, schema, system, user, deadline, **options)
            except ModelFailed as one:
                failed = one
                self.covered(asked, one, task, system, user, later)
                continue
            self.model, self.provider = answer.model, answer.provider
            return answer
        raise failed or ModelFailed('deadline')
