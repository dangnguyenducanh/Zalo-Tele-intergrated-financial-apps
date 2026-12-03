# TC-F16-68: versioned prompts on the REAL agent and model (docs/07 §7.11.2, the reviewer's live run on the GPU host; never part of CI).
# It runs against the agent that is already running on this host (`AGENT_LIVE_URL`, default http://127.0.0.1:8310) with its own secret and database user, so it needs the same settings as the
# service: AGENT_SECRET and MONGODB_URI_AGENT (agent/.env), and LIVE_USER_ID, the id of a test account of that database. Set GPU_HOST_LIVE=1 to run it. It leaves the prompt as it found it
# (version 0 in use). Nothing here asserts a wording: only which version each trace says was used, and that the answer still passed the guard (a text, no placeholder left).
import os
import time
import uuid

import pytest

LIVE = pytest.mark.skipif(not os.environ.get('GPU_HOST_LIVE'), reason='TC-F16-68 needs the real agent (with a key) and bge-m3 on the agent host: set GPU_HOST_LIVE=1 there (docs/07 §7.11.2)')
KEY = 'generate_answer'
QUESTIONS = ['cho mình biết tình hình chi tiêu tháng này và vài lời khuyên', 'so sánh chi tiêu tháng này với tháng trước giúp mình']  # nothing in the skills fits: agent mode, where the model words the facts


@LIVE
def test_live_an_edited_prompt_is_used_within_a_minute_and_a_roll_back_puts_the_file_back(monkeypatch):
    """TC-F16-68 Real agent and model: edit generate_answer, ask, the trace shows prompt:generate_answer: 1 within 60 s and the answer still passes the guard; roll back, the next trace shows 0"""
    import httpx
    from pymongo import MongoClient

    from agent import prompts

    monkeypatch.undo()  # the hermetic fixture only allows this machine: this test talks to the running agent and to Atlas
    url, secret, user = os.environ.get('AGENT_LIVE_URL', 'http://127.0.0.1:8310'), os.environ['AGENT_SECRET'], os.environ['LIVE_USER_ID']
    headers = {'Authorization': f'Bearer {secret}'}
    db = MongoClient(os.environ['MONGODB_URI_AGENT'], tz_aware=True).get_default_database()
    http = httpx.Client(base_url=url, headers=headers, timeout=60)

    def ask(request_id, text):
        body = {'trigger': 'chat', 'userId': user, 'channel': 'web', 'threadKey': 'live-config', 'requestId': request_id, 'text': text, 'language': 'vi', 'today': time.strftime('%Y-%m-%d'), 'allowLlm': True}
        answer = http.post('/v1/turn', json=body)
        assert answer.status_code == 200, answer.text
        return answer.json(), db['turnTraces'].find_one({'requestId': request_id})['configVersions']

    def until_seen(version, deadline_seconds=75):
        """Ask until a trace says the prompt it used had this version (the reload runs every 60 s)."""
        stop = time.monotonic() + deadline_seconds
        while time.monotonic() < stop:
            for text in QUESTIONS:
                reply, versions = ask(f'live-{uuid.uuid4().hex[:10]}', text)
                if versions.get(f'prompt:{KEY}') == version:
                    return reply
            time.sleep(5)
        pytest.fail(f'no trace showed prompt:{KEY} version {version} within {deadline_seconds} s')

    edited = prompts.read_file(KEY) + '\nSố liệu phải giữ nguyên từng chữ số.'
    saved = http.post('/v1/config', json={'kind': 'prompt', 'key': KEY, 'body': edited, 'note': 'live check', 'authorId': None})
    assert saved.status_code == 200 and saved.json()['active'] is True, saved.text
    version = saved.json()['version']
    try:
        reply = until_seen(version)
        assert reply['text'] and '[[' not in reply['text'] and ']]' not in reply['text']  # the guard let it through: figures are in place of their placeholders
    finally:
        assert http.post('/v1/config/activate', json={'kind': 'prompt', 'key': KEY, 'version': 0}).status_code == 200
    until_seen(0)
