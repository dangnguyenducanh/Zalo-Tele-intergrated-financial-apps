# A stand-in for api.anthropic.com's Messages API (docs/07 §7.12 "Hermetic or live"): the REAL agent.llm.HaikuModel runs against it through an httpx2 MockTransport (the transport of the
# `anthropic` SDK), so a test checks the request we send (model, output_config, effort, no temperature, the image block, the key header) and the answer we read, with no socket and no key.
# Every request is recorded, so a test can assert ZERO (a user on Qwen never reaches Anthropic). A request to any other host or path fails the test. Replies are scripted per task, as FakeVllm's are;
# the task is read from the title of the schema that was sent (pydantic names it after the node's class).
import json

import httpx2

MODEL = 'claude-haiku-5-5'
KEY = 'dummy-anthropic-key-for-tests'  # never a real key shape (the secret scan of TC-F17-62 looks for one)
TASKS = {'Language': 'language', 'Rewrite': 'rewrite', 'Wording': 'word', 'Choice': 'choose', 'Step': 'step', 'CategoryChoice': 'category', 'Reading': 'receipt', 'Lines': 'lines',
         'Transcript': 'transcript', 'Numbers': 'numbers', 'Pick': 'pick'}


class FakeAnthropic:
    def __init__(self):
        self.up = True  # False: the connection is refused
        self.requests = []  # the JSON body of every POST /v1/messages
        self.headers = []  # the headers of each of them
        self.timeouts = []  # the timeouts (connect, read, write, pool) each was sent with
        self.script = {}  # task → a dict (the JSON Haiku answers), a callable(body) → dict, or a list of them (used in order). `language` answers the app's language unless scripted
        self.fail = None  # 'timeout' | '400' | '401' | '429' | '500' | 'refusal' | 'not_json' | 'wrong_shape' | 'cut': what every message does instead of answering
        self.fail_on = None  # a set of tasks: only those fail; None: every one does
        self.usage = {'input_tokens': 200, 'output_tokens': 30}
        self.agent_choice = 'hoi_tu_do'  # what Haiku answers to the choice between hoi_tu_do and tro_chuyen unless a test says otherwise (T90)
        self.strangers = []  # (host, path) of a request to anything but the Messages API: a test asserts it stays empty

    def handler(self, request):
        if request.url.host != 'api.anthropic.com' or request.url.path != '/v1/messages' or request.method != 'POST':
            self.strangers.append((request.url.host, request.url.path))
            raise AssertionError(f'a request to {request.url.host}{request.url.path}')
        if not self.up:
            raise httpx2.ConnectError('refused', request=request)
        body = json.loads(request.content)
        self.requests.append(body)
        self.headers.append(dict(request.headers))
        self.timeouts.append(request.extensions.get('timeout'))
        task = TASKS[body['output_config']['format']['schema']['title']]
        fail = self.fail if self.fail_on is None or task in self.fail_on else None
        if fail == 'timeout':
            raise httpx2.ReadTimeout('too slow', request=request)
        if fail in ('400', '401', '429', '500'):
            return httpx2.Response(int(fail), json={'type': 'error', 'error': {'type': 'api_error', 'message': 'SENTINEL-error-text'}})
        pair = task == 'choose' and body['output_config']['format']['schema']['properties']['skill'].get('enum') == ['hoi_tu_do', 'tro_chuyen']
        reply = {'skill': self.agent_choice, 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'} if pair else self.script.get(task) if task in self.script or task != 'language' else (lambda sent: {'lang': json.loads(sent['messages'][-1]['content'])['fallbackLanguage']})
        if isinstance(reply, list):
            reply = reply.pop(0)
        if callable(reply):
            reply = reply(body)
        text = {'not_json': 'Xin chào, mình là trợ lý.', 'cut': '{"skill": "so_du', 'wrong_shape': json.dumps({'answer': 42}), 'refusal': ''}.get(fail) or json.dumps(reply)
        return httpx2.Response(200, json={
            'id': 'msg_1', 'type': 'message', 'role': 'assistant', 'model': MODEL, 'usage': self.usage, 'stop_sequence': None,
            'stop_reason': 'refusal' if fail == 'refusal' else 'max_tokens' if fail == 'cut' else 'end_turn', 'content': [{'type': 'text', 'text': text}]})

    @property
    def client(self):
        return httpx2.Client(transport=httpx2.MockTransport(self.handler))

    @property
    def prompts(self):
        """Every system text and user text sent, as one text: what a test searches for something that must not be there."""
        parts = []
        for body in self.requests:
            parts.append(body.get('system', ''))
            for message in body['messages']:
                content = message['content']
                parts += [content] if isinstance(content, str) else [block.get('text', '') for block in content if block['type'] == 'text']
        return '\n'.join(parts)
