# A stand-in for vLLM's OpenAI-compatible API (docs/07 §7.9.2, §7.9.3): the REAL agent.llm.ChatModel runs against it through an
# httpx MockTransport, so a test checks the request we send (json_schema, non-thinking, temperature) and the answer we read, with
# no GPU, no socket and no weights. Replies are scripted per task (the json_schema's name: "choose", "rewrite"); every chat
# completion is recorded, so a test can count the calls and read the prompts.
import json

import httpx

MODEL = 'qwen3.5-2b'
BASE_URL = 'http://127.0.0.1:8300/v1'


class FakeVllm:
    def __init__(self):
        self.up = True  # False: the server refuses the connection
        self.listed = [MODEL]  # what GET /models says is served
        self.requests = []  # the JSON body of every POST /chat/completions, but the language detections (T88): those are in `language_requests`, so the counts of the other tasks stay what they were
        self.language_requests = []  # the bodies of the `language` task (detect_language, docs/02 §2.14.1)
        self.agent_choice_requests = []  # the bodies of the choice between hoi_tu_do and tro_chuyen that a `none` makes with the gate open (T90): the same counts for the other tasks as before
        self.agent_choice = 'hoi_tu_do'  # what the model answers to that choice unless a test says otherwise
        self.timeouts = []  # the timeouts (connect, read, write, pool) each of them was sent with
        self.checks = 0  # GET /models, the health check
        self.script = {}  # task → a dict (the JSON the model answers), a callable(body) → dict, or a list of them (used in order). `language` answers the app's language (`fallbackLanguage`) unless scripted
        self.fail = None  # 'timeout' | 'status' | 'not_json' | 'wrong_shape' | 'cut': what every chat completion does instead of answering
        self.fail_on = None  # a set of tasks ('step', 'word'): only those fail; None: every one does
        self.usage = {'prompt_tokens': 120, 'completion_tokens': 18, 'total_tokens': 138}

    def handler(self, request):
        if not self.up:
            raise httpx.ConnectError('refused', request=request)
        if request.method == 'GET' and request.url.path.endswith('/models'):
            self.checks += 1
            return httpx.Response(200, json={'object': 'list', 'data': [{'id': name, 'object': 'model'} for name in self.listed]})
        body = json.loads(request.content)
        task = body['response_format']['json_schema']['name']
        pair = task == 'choose' and body['response_format']['json_schema']['schema']['properties']['skill'].get('enum') == ['hoi_tu_do', 'tro_chuyen']
        (self.language_requests if task == 'language' else self.agent_choice_requests if pair else self.requests).append(body)
        if task != 'language' and not pair:
            self.timeouts.append(request.extensions.get('timeout'))
        fail = self.fail if self.fail_on is None or task in self.fail_on else None
        if fail == 'timeout':
            raise httpx.ReadTimeout('too slow', request=request)
        if fail == 'status':
            return httpx.Response(503, json={'error': {'message': 'overloaded'}})
        reply = {'skill': self.agent_choice, 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'} if pair else self.script[task] if task in self.script or task != 'language' else (lambda sent: {'lang': json.loads(sent['messages'][-1]['content'])['fallbackLanguage']})
        if isinstance(reply, list):
            reply = reply.pop(0)
        if callable(reply):
            reply = reply(body)
        return self.answered(reply, fail)

    def answered(self, reply, fail=None):
        content = {'not_json': 'Xin chào, mình là trợ lý.', 'cut': '{"skill": "so_du', 'wrong_shape': json.dumps({'answer': 42})}.get(fail) or json.dumps(reply)
        return httpx.Response(200, json={
            'id': 'cmpl-1', 'object': 'chat.completion', 'created': 0, 'model': MODEL, 'usage': self.usage,
            'choices': [{'index': 0, 'finish_reason': 'length' if fail == 'cut' else 'stop', 'message': {'role': 'assistant', 'content': content}}]})

    def chat_model(self, **kwargs):
        from agent.llm import ChatModel

        client = httpx.Client(transport=httpx.MockTransport(self.handler))
        return ChatModel(BASE_URL, MODEL, http_client=client, **({'health_seconds': 0} | kwargs))

    @property
    def prompts(self):
        """Every message sent to the model (the language detections too), as one text: what a test searches for something that must not be there."""
        return '\n'.join(message['content'] for body in [*self.requests, *self.language_requests, *self.agent_choice_requests] for message in body['messages'])
