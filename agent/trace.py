# What one agent request leaves behind (docs/02 §2.13.1, docs/04 §4.11 "Traces, versioned config and health", docs/09 Part 4.1): one `turnTraces` row, written when the request
# ends, with one span per graph node (what it read, what it returned, the prompt it sent to the model, the scores it ranked by, the tools it ran).
# A trace is NOT a log: it holds the user's text in full and only /api/admin/* reads it (admins only), while stdout keeps the §2.11.6 rule (ids, node names, times and error
# classes). So nothing here ever prints a value.
# Images are never stored: any data URL becomes "[image, 412 KB, image/jpeg]" before a span or a request is kept, and a text field over 20 KB is cut and marked `truncated`.
import logging
import re
import time
from dataclasses import asdict, is_dataclass
from datetime import date, datetime

import bson
from bson import ObjectId
from pydantic import BaseModel

from . import prompts, usage

log = logging.getLogger('uvicorn.error')
LIMIT = 20 * 1024  # bytes of one text field (docs/02 §2.13.1 "Size")
BATCH = 500  # the oldest rows deleted at a time when the collection is over its cap
CHECK_SECONDS = 60  # the size is read at most this often
DATA_URL = re.compile(r'data:([\w.+/-]+);base64,([A-Za-z0-9+/=\s]*)', re.S)
# The ModelFailed reasons llm.py raises after Anthropic answered (it counts their tokens on the Health page before it raises): the trace does not know those tokens, so a span or row with one shows no cost rather than a false $0.
BILLED_REASONS = {'refusal', 'not_json'}

# The state fields each node READS (a span's `input`; the fields it returned are its `output`). One table for the three graphs: a key that is not in a node's state is left out, so
# `save_turn` of the question graph and of the receipt graph share a line. The photo (`image`) is in no list, and is scrubbed anyway.
READS = {
    'ingress': ('userId', 'trigger', 'channel', 'threadKey', 'requestId', 'text', 'skill', 'actionId', 'platform', 'fileRef'),
    'load_context': ('userId', 'trigger', 'channel', 'threadKey', 'actionId', 'language'),
    'detect_language': ('text', 'skill', 'language', 'allowLlm'),
    'rewrite_question': ('text', 'skill', 'language', 'lang', 'history', 'allowLlm'),
    'recall_memory': ('standalone', 'skill', 'reply'),
    'find_skills': ('standalone', 'entities', 'ties', 'periodNamed', 'allowLlm'),
    'decide': ('skill', 'skillCode', 'retrieval', 'candidates', 'agent', 'round', 'toolCalls', 'period', 'periodNamed', 'entities', 'trigger', 'event'),
    'act': ('plan', 'trigger', 'round', 'agent'),
    'generate_answer': ('skillCode', 'trigger', 'blocked', 'agent', 'facts', 'toolCalls', 'period', 'skipped', 'card', 'askBack', 'action'),
    'guard_output': ('agent', 'skillCode', 'wording', 'facts'),
    'suggest_followups': ('skillCode', 'facts'),
    'save_turn': ('answer', 'route', 'guard', 'total', 'error', 'items', 'choice'),
    'read_receipt': ('platform', 'fileRef'),
    'check_total': ('reading', 'lines', 'transcript', 'numbers'),
    'reconcile': ('reading', 'total'),
    'nearest_category': ('note', 'merchant', 'items'),
    'llm_choose': ('ranked', 'allowLlm'),
}
BOOKKEEPING = frozenset({'steps', 'timingsMs', 'trace', 'image'})  # in no span's output: `steps` and `timingsMs` are the answer's own, the photo is never kept


def image_note(size, mime):
    """"[image, 412 KB, image/jpeg]": what stands for a photo of `size` bytes."""
    return f'[image, {max(1, round(size / 1024))} KB, {mime}]'


def base64_size(text):
    """The bytes a base64 text holds."""
    return len(text) * 3 // 4 - text.count('=', -2)


def scrub(text):
    """A string that is a data URL is the photo: it becomes its placeholder. Anything else is returned as it is."""
    found = DATA_URL.fullmatch(text) if text.startswith('data:') else None
    return image_note(base64_size(found.group(2)), found.group(1)) if found else text


def plain(value):
    """A value as BSON and JSON keep it: ids and dates as text, models and dataclasses as dicts, sets as lists, a photo as its placeholder."""
    if isinstance(value, str):
        return scrub(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(key): plain(one) for key, one in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [plain(one) for one in value]
    if isinstance(value, BaseModel):
        return plain(value.model_dump())
    if is_dataclass(value) and not isinstance(value, type):
        return plain(asdict(value))
    if isinstance(value, (bytes, bytearray)):
        return f'[bytes, {len(value)} B]'
    return str(value)


def vector_note(value):
    """An embedding as "[vector, 1024 numbers]": a thousand floats tell an admin nothing."""
    return f'[vector, {len(value)} numbers]'


def cap(value):
    """(value, cut): every text over 20 KB cut there. A dict that holds a cut text, however deep, gets `truncated: true` beside it, so the page can say so."""
    if isinstance(value, str):
        data = value.encode('utf-8')
        return (data[:LIMIT].decode('utf-8', 'ignore'), True) if len(data) > LIMIT else (value, False)
    if isinstance(value, dict):
        kept, cut = {}, False
        for key, one in value.items():
            kept[key], was = cap(one)
            cut |= was
        if cut:
            kept['truncated'] = True
        return kept, cut
    if isinstance(value, list):
        kept, cut = [], False
        for one in value:
            made, was = cap(one)
            kept.append(made)
            cut |= was
        return kept, cut
    return value, False


def clean(value):
    """What a trace keeps of a value: plain, with no photo in it, and cut at 20 KB."""
    return cap(plain(value))[0]


def result_summary(data, facts):
    """"3 transactions", "2 wallets": how many rows a tool returned, never what is in them. A tool that returns figures only says how many."""
    counts = [f'{len(one)} {key}' for key, one in (data or {}).items() if isinstance(one, list)]
    return ', '.join(counts) or (f'{len(facts)} figures' if facts else 'done')


def reason_of(failed):
    """The reason a model call failed, the way a trace and the Errors page name it: "ModelFailed: timeout", "ModelFailed: status 400 invalid_request_error"."""
    reason, detail = getattr(failed, 'reason', None), getattr(failed, 'detail', None)
    return f"ModelFailed: {reason}{f' {detail}' if detail else ''}" if reason else type(failed).__name__


def billed_failure(call):
    """True for a call that failed after a reply came (billed, tokens unknown). Matches the reason word of "ModelFailed: not_json …", so a detail added later still counts."""
    error = call.get('error') or ''
    return error.startswith('ModelFailed: ') and error.removeprefix('ModelFailed: ').split(' ')[0] in BILLED_REASONS


def attach(state, **parts):
    """A node hands the wrapper something for its span (`retrieval`, `toolCalls`). Nothing happens when the request has no trace (a node called by itself in a test)."""
    trace = state.get('trace')
    if trace is not None:
        trace.notes.update(parts)


class Recording:
    """The model as a node sees it: `ask` works as before, and every call (what was sent, what came back, the tokens and the time) goes into the trace's list."""

    def __init__(self, model, trace):
        self._model, self._trace = model, trace

    def __getattr__(self, name):
        return getattr(self._model, name)

    def ask(self, task, schema, system, user, deadline, **options):
        started = time.perf_counter()
        # Which prompts this call carries (their files or their saved versions): the trace says which versions answered (docs/02 §2.13.1 `configVersions`).
        parts = [part.get('text') for part in user if isinstance(part, dict) and part.get('type') == 'text'] if isinstance(user, list) else []  # a receipt read puts its prompt next to the photo
        for text in (system, *parts):
            for key in prompts.identify(text):
                self._trace.used[('prompt', key)] = self._trace.versions('prompt', key)  # the version of the text that is being sent now: a reload later in the turn cannot relabel it
        call = {'schema': task, 'messages': [*([{'role': 'system', 'content': system}] if system else []), {'role': 'user', 'content': user}]}
        try:
            answer = self._model.ask(task, schema, system, user, deadline, **options)
        except Exception as failed:
            call |= {'error': reason_of(failed), 'ms': round((time.perf_counter() - started) * 1000)}
            if getattr(failed, 'raw', None):
                call['raw'] = failed.raw
            self._trace.calls.append(call)
            raise
        call |= {'raw': answer.raw, 'promptTokens': answer.prompt_tokens, 'completionTokens': answer.completion_tokens, 'ms': round((time.perf_counter() - started) * 1000)}
        self._trace.calls.append(call)
        self._trace.model = getattr(answer, 'model', None) or self._trace.model or getattr(self._model, 'model', None)  # the model that answered last
        self._trace.provider = getattr(answer, 'provider', None) or self._trace.provider
        return answer


class Trace:
    """One request's trace while it runs: the header it was born with, the spans `traced()` adds, the model calls and notes of the node that is running. `finish` makes the row."""

    def __init__(self, kind, turn_id, *, request_id=None, user_id=None, request=None, trigger=None, channel=None, thread_key=None, language=None, action_id=None, now=None,
                 clock=time.perf_counter, versions=None):
        self.kind, self.turn_id, self.request_id, self.user_id, self.request = kind, turn_id, request_id, user_id, request
        self.trigger, self.channel, self.thread_key, self.language, self.action_id = trigger, channel, thread_key, language, action_id
        self.clock, self.t0, self.created = clock, clock(), now
        self.spans, self.degraded, self.calls, self.notes, self.model = [], [], [], {}, None
        self.provider = None  # anthropic: of the model that answered last
        self.versions = versions or (lambda kind, key: 0)  # (kind, key) → the version in use (versions.ConfigStore.version); 0 = from code
        self.used = {}  # {(kind, key): version} of every prompt this request sent and the skill it chose, each noted when it was used: `configVersions` is this

    def recording(self, model):
        return Recording(model, self)

    def begin(self):
        """A node starts: what it asks of the model from here on is its own. Returns the mark `add_span` needs."""
        self.notes = {}
        return len(self.calls)

    def add_span(self, node, started, ms, seen, update, mark, error=None):
        """The span of a node that ended, whether it returned (`update`) or raised (`error`)."""
        span = {'node': node, 'startMs': round((started - self.t0) * 1000), 'ms': ms, 'status': 'ok',
                'input': {key: seen[key] for key in READS.get(node, ()) if key in seen},
                'output': {key: (vector_note(one) if key == 'queryVector' and one else one) for key, one in (update or {}).items() if key not in BOOKKEEPING}}
        if update and update.get('skillCode'):
            self.used.setdefault(('skill', update['skillCode']), self.versions('skill', update['skillCode']))  # the skill is chosen here (find_skills, decide): its version is the one in use at this moment
        calls = self.calls[mark:]
        if calls:
            span['prompt'] = calls
            # The node's tokens and what they cost at the Health page's price (usage.cost); `self.model` is set by now: Recording names it when a call answers. Neither field when a call was billed but its tokens are unknown.
            if not any(billed_failure(call) for call in calls):
                prompt, completion = sum(call.get('promptTokens', 0) for call in calls), sum(call.get('completionTokens', 0) for call in calls)
                span['tokens'] = {'prompt': prompt, 'completion': completion}
                span['costUsd'] = round(usage.cost(self.model, prompt, completion), 8)
        if 'retrieval' in self.notes:
            span['retrieval'] = self.notes['retrieval']
        tools = self.notes.get('toolCalls')
        if tools is None and update and 'toolCalls' in update:
            tools = update['toolCalls'][len(seen.get('toolCalls') or []):]  # agent mode adds to the earlier rounds' list: only this round's are this span's
        if tools:
            span['toolCalls'] = tools
        if error is not None:
            span |= {'status': 'error', 'error': f'{type(error).__name__}: {error}' if str(error) else type(error).__name__}
        else:
            reasons = [call['error'] for call in calls if call.get('error')] + [f"{one['tool']}: {one['error']}" for one in tools or [] if not one.get('ok', True)]
            if reasons:
                span |= {'status': 'degraded', 'error': reasons[0]}
                self.degraded += [{'node': node, 'reason': reason} for reason in dict.fromkeys(reasons)]
        self.spans.append(clean(span))

    def config_versions(self, state):
        """{ "prompt:decide.vi": 1, "skill:so_du_vi": 0 }: every prompt this request sent and the skill that answered, with the version that was in use (0 = from code). Tools are left out on
        purpose: a tool's switch and timeout act on the whole service, and `toolCalls` shows which ran."""
        used = dict(self.used)
        if state.get('skillCode'):
            used.setdefault(('skill', state['skillCode']), self.versions('skill', state['skillCode']))  # only when the choice was not seen as it was made
        return {f'{kind}:{key}': version for (kind, key), version in sorted(used.items())}

    def finish(self, *, status='ok', reason=None, response=None, state=None, now=None):
        """The row: the header, the spans and the bodies, as the page reads them. `state` is the graph's final state when there is one (a request that ended in an error has none)."""
        state = state or {}
        done = [call for call in self.calls if not call.get('error')]
        action = state.get('action') or {}
        action_id = ObjectId(action['id']) if action.get('id') else state.get('actionId') or self.action_id
        row = {'turnId': self.turn_id, 'requestId': self.request_id, 'kind': self.kind, 'trigger': self.trigger, 'userId': self.user_id, 'channel': self.channel,
               'threadKey': self.thread_key, 'language': self.language, 'lang': state.get('lang') if self.kind == 'turn' else None, 'provider': self.provider if done else None, 'route': 'model' if done else 'rules', 'skillCode': state.get('skillCode'),
               'retrieval': state.get('retrieval') if self.kind == 'turn' else None, 'model': self.model,
               'promptTokens': sum(call.get('promptTokens', 0) for call in self.calls), 'completionTokens': sum(call.get('completionTokens', 0) for call in self.calls),
               'costUsd': round(sum(span.get('costUsd', 0) for span in self.spans), 8),  # the sum of the spans' own, so the row and its spans never disagree
               'ms': round((self.clock() - self.t0) * 1000), 'status': status, 'reason': reason, 'degraded': clean(self.degraded), 'configVersions': self.config_versions(state),
               'request': clean(self.request), 'response': clean(response), 'actionId': action_id, 'spans': self.spans, 'createdAt': now or self.created}
        if any(billed_failure(call) for call in self.calls):
            del row['costUsd']  # a span left its billed call unpriced: a sum without it would understate the row
        row['bytes'] = len(bson.encode(row))
        return row


class TraceStore:
    """The `turnTraces` collection as the agent uses it: one insert per request, and the size cap (docs/02 §2.13.1): after an insert, at most once a minute, while the collection is
    bigger than `max_mb` the oldest rows are deleted, 500 at a time. The agent's role has find, insert, remove and collStats on it and nothing else."""

    def __init__(self, db, max_mb, clock=time.monotonic):
        self.db, self.max_mb, self.clock, self.checked = db, max_mb, clock, None

    def write(self, row):
        self.db['turnTraces'].insert_one(row)
        self.enforce()

    def size_mb(self):
        return self.db.command('collStats', 'turnTraces')['size'] / 2**20

    def enforce(self):
        now = self.clock()
        if self.checked is not None and now - self.checked < CHECK_SECONDS:
            return
        self.checked = now
        traces = self.db['turnTraces']
        while self.size_mb() > self.max_mb:
            oldest = [one['_id'] for one in traces.find({}, {'_id': 1}).sort([('createdAt', 1), ('_id', 1)]).limit(BATCH)]
            if not oldest:
                return
            traces.delete_many({'_id': {'$in': oldest}})
