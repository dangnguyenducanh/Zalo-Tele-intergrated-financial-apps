# A stand-in for api.anthropic.com's Messages API (docs/07 §7.13 "Hermetic or live"): the REAL agent.llm.HaikuModel runs against it through an httpx2 MockTransport (the transport of the
# `anthropic` SDK), so a test checks the request we send (model, output_config, effort, no temperature, the image block, the key header) and the answer we read, with no socket and no key.
# Every request is recorded, so a test can assert ZERO (a closed gate, no key). A request to any other host or path fails the test. Replies are scripted per task; the task is read from the title of the
# schema that was sent (pydantic names it after the node's class).
#   `raw`      the JSON body of every POST /v1/messages exactly as the SDK sent it (output_config, system, content blocks).
#   `requests` the same calls in the chat shape the graph tests read ({messages: [system?, user], max_tokens, response_format: {json_schema: {name, schema}}}), but the language detections and the
#              choice between hoi_tu_do and tro_chuyen, which are in `language_requests` and `agent_choice_requests`, so the counts of the other tasks stay what they were.
import json

import httpx2

MODEL = 'claude-haiku-5-5'
KEY = 'dummy-anthropic-key-for-tests'  # never a real key shape (the secret scan of TC-F17-62 looks for one)
TASKS = {'Language': 'language', 'Rewrite': 'rewrite', 'Wording': 'word', 'Choice': 'choose', 'Step': 'step', 'CategoryChoice': 'category', 'Reading': 'receipt', 'Lines': 'lines',
         'Transcript': 'transcript', 'Numbers': 'numbers', 'Pick': 'pick'}
FAILS = {'status': '500'}  # a word the tests use for "an error status"
ERROR_TYPES = {'400': 'invalid_request_error', '401': 'authentication_error', '403': 'permission_error', '404': 'not_found_error', '409': 'conflict_error', '413': 'request_too_large', '429': 'rate_limit_error', '529': 'overloaded_error'}  # Anthropic's `error.type` per status; any other is api_error


def window_over(app):
    """The short wait that follows a timeout or a refused connection (agent.llm.DOWN_SECONDS) is over: the model asks again. A test calls it where "Anthropic is back" and the next call must go out."""
    app.state.deps.haiku.down_until = 0.0


def task_of(body):
    return TASKS[body['output_config']['format']['schema']['title']]


def chat_view(body, task):
    """One call as a chat completion: the system text (when there is one) and the user message as messages, the schema as the guided-JSON format."""
    schema = body['output_config']['format']['schema']
    return {'model': body['model'], 'max_tokens': body['max_tokens'], 'messages': [*([{'role': 'system', 'content': body['system']}] if body.get('system') else []), *body['messages']],
            'response_format': {'type': 'json_schema', 'json_schema': {'name': task, 'schema': schema, 'strict': True}}}


class FakeAnthropic:
    def __init__(self):
        self.up = True  # False: the connection is refused
        self.raw = []  # the JSON body of every POST /v1/messages
        self.requests = []  # the chat view of each, but the language detections and the choice of agent skill (below)
        self.language_requests = []  # the chat view of the `language` task (detect_language, docs/02 §2.14.1)
        self.agent_choice_requests = []  # the chat view of the choice between hoi_tu_do and tro_chuyen that a `none` makes with the gate open (T90)
        self.headers = []  # the headers of each of them
        self.timeouts = []  # the timeouts (connect, read, write, pool) each was sent with
        self.script = {}  # task → a dict (the JSON Haiku answers), a callable(body) → dict, or a list of them (used in order). `language` answers the app's language unless scripted
        self.fail = None  # 'timeout' | 'status' | an HTTP status as text ('400', '401', '429', '500'…) | 'refusal' | 'not_json' | 'wrong_shape' | 'cut': what every message does instead of answering
        self.fail_on = None  # a set of tasks: only those fail; None: every one does
        self.usage = {'input_tokens': 120, 'output_tokens': 18}
        self.agent_choice = 'hoi_tu_do'  # what Haiku answers to the choice between hoi_tu_do and tro_chuyen unless a test says otherwise (T90)
        self.strangers = []  # (host, path) of a request to anything but the Messages API: a test asserts it stays empty

    def handler(self, request):
        if (request.url.host, request.url.path) not in {('api.anthropic.com', '/v1/messages'), ('openrouter.ai', '/api/v1/messages')} or request.method != 'POST':
            self.strangers.append((request.url.host, request.url.path))
            raise AssertionError(f'a request to {request.url.host}{request.url.path}')
        if not self.up:
            raise httpx2.ConnectError('refused', request=request)
        body = json.loads(request.content)
        task = task_of(body)
        pair = task == 'choose' and body['output_config']['format']['schema']['properties']['skill'].get('enum') == ['hoi_tu_do', 'tro_chuyen']
        view = chat_view(body, task)
        self.raw.append(body)
        (self.language_requests if task == 'language' else self.agent_choice_requests if pair else self.requests).append(view)
        self.headers.append(dict(request.headers))
        self.timeouts.append(request.extensions.get('timeout'))
        fail = self.fail if self.fail_on is None or task in self.fail_on else None
        fail = FAILS.get(fail, fail)
        if fail == 'timeout':
            raise httpx2.ReadTimeout('too slow', request=request)
        if fail and fail.isdigit():  # the body Anthropic sends with an error status; its message must never reach a trace, a log or /health
            return httpx2.Response(int(fail), json={'type': 'error', 'error': {'type': ERROR_TYPES.get(fail, 'api_error'), 'message': 'SENTINEL-error-text'}})
        reply = {'skill': self.agent_choice, 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'} if pair else self.script[task] if task in self.script or task != 'language' else (lambda sent: {'lang': json.loads(sent['messages'][-1]['content'])['fallbackLanguage']})
        if isinstance(reply, list):
            reply = reply.pop(0)
        if callable(reply):
            reply = reply(view)  # a scripted function reads the chat view of the call
        text = {'not_json': 'Xin chào, mình là trợ lý.', 'cut': '{"skill": "so_du', 'wrong_shape': json.dumps({'answer': 42}), 'refusal': ''}.get(fail) or json.dumps(reply)
        return httpx2.Response(200, json={
            'id': 'msg_1', 'type': 'message', 'role': 'assistant', 'model': MODEL, 'usage': self.usage, 'stop_sequence': None,
            'stop_reason': 'refusal' if fail == 'refusal' else 'max_tokens' if fail == 'cut' else 'end_turn', 'content': [{'type': 'text', 'text': text}]})

    def haiku(self, usage=None):
        """The real HaikuModel on this fake, for a test that asks the model itself (no app)."""
        from agent.llm import HaikuModel

        return HaikuModel(KEY, MODEL, usage, http_client=self.client)

    @property
    def calls(self):
        """How many requests reached the Messages API other than the language detection (docs/02 §2.14.1: a question the rules answer still has its language asked while the gate is open): a turn that the
        rules answer asserts 0."""
        return len(self.requests) + len(self.agent_choice_requests)

    @property
    def client(self):
        return httpx2.Client(transport=httpx2.MockTransport(self.handler))

    @property
    def prompts(self):
        """Every system text and user text sent, as one text: what a test searches for something that must not be there."""
        parts = []
        for body in self.raw:
            parts.append(body.get('system', ''))
            for message in body['messages']:
                content = message['content']
                parts += [content] if isinstance(content, str) else [block.get('text', '') for block in content if block['type'] == 'text']
        return '\n'.join(parts)
