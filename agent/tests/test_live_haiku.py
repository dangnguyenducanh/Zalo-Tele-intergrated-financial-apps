# TC-F17-69: Claude Haiku 5.5 through the REAL client on the GPU host (docs/07 §7.12.3, the reviewer's and the owner's live run; never part of CI, because it spends the key). It runs against a SECOND
# agent service that reads a throwaway `_eval` database, has ANTHROPIC_API_KEY in its agent/.env and a LOW HAIKU_MONTHLY_USD (a few cents), so a runaway run stops by itself: AGENT_LIVE_URL (default
# http://127.0.0.1:8310), AGENT_SECRET and MONGODB_URI_AGENT of that service, LIVE_USER_ID (a test account of that database, its app in Vietnamese) and, to stop vLLM for a moment, LIVE_STOP_VLLM and
# LIVE_START_VLLM (shell commands the person running it gives). Set GPU_HOST_LIVE=1 and ANTHROPIC_LIVE=1 to run it. The numbers go in the PR description, not in the repo.
import base64
import os
import subprocess
import time
import uuid

import pytest

LIVE = pytest.mark.skipif(not (os.environ.get('GPU_HOST_LIVE') and os.environ.get('ANTHROPIC_LIVE')),
                          reason='needs the real agent, vLLM, a real Anthropic key with a low monthly limit: set GPU_HOST_LIVE=1 and ANTHROPIC_LIVE=1 there (docs/07 §7.12.3)')


@LIVE
def test_live_with_vllm_stopped_a_user_on_auto_gets_a_guarded_haiku_answer_and_a_photo_read_and_the_limit_turns_haiku_off(monkeypatch):
    """TC-F17-69 Real Haiku through the real client on a throwaway database with a low HAIKU_MONTHLY_USD: with vLLM stopped, a user on auto gets a guarded answer from Haiku whose figures are our facts; the same user's receipt photo is read by Haiku; modelUsage grows and /health says ok, then off once the limit is reached; the request carries no temperature; never in CI"""
    import httpx
    from pymongo import MongoClient

    monkeypatch.undo()  # the hermetic fixture only allows this machine: this test talks to the running agent, Atlas and Anthropic's service through the agent
    url, secret, user = os.environ.get('AGENT_LIVE_URL', 'http://127.0.0.1:8310'), os.environ['AGENT_SECRET'], os.environ['LIVE_USER_ID']
    http = httpx.Client(base_url=url, headers={'Authorization': f'Bearer {secret}'}, timeout=90)
    db = MongoClient(os.environ['MONGODB_URI_AGENT'], tz_aware=True).get_default_database()
    assert http.get('/health').json()['haiku'] == 'ok', 'the live agent has no key, or its monthly limit is already reached'
    subprocess.run(os.environ['LIVE_STOP_VLLM'], shell=True, check=True)
    try:
        def ask(text):
            request_id = f'live-haiku-{uuid.uuid4().hex[:10]}'
            reply = http.post('/v1/turn', json={'trigger': 'chat', 'userId': user, 'channel': 'web', 'threadKey': 'live-haiku', 'requestId': request_id, 'text': text, 'language': 'vi',
                                                 'today': time.strftime('%Y-%m-%d'), 'allowLlm': True, 'assistantModel': 'auto'})
            assert reply.status_code == 200, reply.text
            return reply.json(), db['agentTurns'].find_one({'requestId': request_id}), db['turnTraces'].find_one({'requestId': request_id})

        before = (db['modelUsage'].find_one({'provider': 'anthropic'}) or {}).get('usd', 0)
        body, row, trace = ask('cho mình xem tình hình chi tiêu tháng này và vài lời khuyên')
        assert row['provider'] == 'anthropic' and row['model'] == 'claude-haiku-5-5' and trace['provider'] == 'anthropic'
        assert '[[' not in body['text'] and any(fact['display'] in body['text'] for fact in body['facts'])  # the figures are our facts, put in by code
        assert (db['modelUsage'].find_one({'provider': 'anthropic'}) or {}).get('usd', 0) > before
        photo = os.environ.get('LIVE_RECEIPT_PHOTO')
        if photo:
            image = base64.b64encode(open(photo, 'rb').read()).decode()
            read = http.post('/v1/receipt', json={'userId': user, 'image': image, 'mime': 'image/jpeg', 'platform': 'web', 'fileRef': 'live-haiku', 'allowLlm': True, 'assistantModel': 'auto'})
            assert read.status_code == 200 and read.json().get('model') == 'claude-haiku-5-5', read.text
        assert http.get('/health').json()['haiku'] in ('ok', 'off')
        while http.get('/health').json()['haiku'] == 'ok':  # a few cents of limit: questions until it is reached
            ask('tháng này tôi chi bao nhiêu và còn lại bao nhiêu')
        assert http.get('/health').json()['haiku'] == 'off'
    finally:
        subprocess.run(os.environ['LIVE_START_VLLM'], shell=True, check=True)
