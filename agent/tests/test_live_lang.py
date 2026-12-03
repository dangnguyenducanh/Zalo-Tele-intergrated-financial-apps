# TC-F17-24, 25, 26: the reply language on the REAL agent and the REAL Haiku 5.5 (docs/07 §7.12.3, the reviewer's live run on the agent host; never part of CI). They run against the agent that
# is already running on this host (`AGENT_LIVE_URL`, default http://127.0.0.1:8310) with its own secret and database user: AGENT_SECRET, MONGODB_URI_AGENT (agent/.env) and LIVE_USER_ID, the
# id of a test account of that database whose app is in Vietnamese. Set GPU_HOST_LIVE=1 to run them. TC-F17-25 is `python -m agent.eval skills` on a throwaway `_eval` database: it needs
# EVAL_MONGODB_URI and EVAL_AGENT_URL as well (docs/07 §7.9.6). The numbers of a run go in the PR description, not in the repo.
import os
import time
import uuid

import pytest

LIVE = pytest.mark.skipif(not os.environ.get('GPU_HOST_LIVE'), reason='needs the real agent (with a key) and bge-m3 on the agent host: set GPU_HOST_LIVE=1 there (docs/07 §7.12.3)')
SET = [('how much did I spend on food this month', 'en'), ('how much is left in my wallets', 'en'), ('tháng này thu bao nhiêu', 'vi'), ('thang nay an uong het bao nhieu', 'vi'),
       ('xin chao ban', 'vi'), ('tháng này spend bao nhiêu on food', 'vi')]
SHORT = ['ok', '55k', '?', '👍']  # too short to tell: the app's language (vi here)


def live_agent(monkeypatch):
    import httpx
    from pymongo import MongoClient

    monkeypatch.undo()  # the hermetic fixture only allows this machine: these tests talk to the running agent and to Atlas
    url, secret, user = os.environ.get('AGENT_LIVE_URL', 'http://127.0.0.1:8310'), os.environ['AGENT_SECRET'], os.environ['LIVE_USER_ID']
    db = MongoClient(os.environ['MONGODB_URI_AGENT'], tz_aware=True).get_default_database()
    http = httpx.Client(base_url=url, headers={'Authorization': f'Bearer {secret}'}, timeout=60)

    def ask(text, language='vi'):
        request_id = f'live-lang-{uuid.uuid4().hex[:10]}'
        body = {'trigger': 'chat', 'userId': user, 'channel': 'web', 'threadKey': 'live-lang', 'requestId': request_id, 'text': text, 'language': language, 'today': time.strftime('%Y-%m-%d'), 'allowLlm': True}
        answer = http.post('/v1/turn', json=body)
        assert answer.status_code == 200, answer.text
        return answer.json(), db['turnTraces'].find_one({'requestId': request_id})

    return http, ask


@LIVE
def test_live_haiku_names_the_language_of_each_message_and_the_short_ones_get_the_fallback(monkeypatch):
    """TC-F17-24 Real Haiku on the language set: accented and unaccented Vietnamese, English, mixed and the short messages each get the right lang, each short one the fallback"""
    _, ask = live_agent(monkeypatch)
    for text, wanted in SET:
        reply, trace = ask(text)
        assert reply['lang'] == wanted and trace['lang'] == wanted, text
    for text in SHORT:
        assert ask(text)[0]['lang'] == 'vi', text
        assert ask(text, 'en')[0]['lang'] == 'en', text


@LIVE
def test_live_the_skill_eval_with_the_merged_prompts_holds_every_gate_including_the_reply_language(monkeypatch):
    """TC-F17-25 The skill eval with the merged prompts: the gates of §7.9.6 hold and the reply-language gate (100 %) too, with English questions asked by a user whose app is Vietnamese"""
    from agent.eval.__main__ import main

    monkeypatch.undo()
    assert main(['skills']) == 0


@LIVE
def test_live_an_edit_of_generate_answer_is_used_for_both_languages_within_a_minute_and_rolled_back(monkeypatch):
    """TC-F17-26 An edit of generate_answer on the real model: ask in both languages, the trace shows prompt:generate_answer: 1 within 60 s and the answers still pass the guard; roll back, the next trace shows 0"""
    from agent import prompts

    http, ask = live_agent(monkeypatch)
    free = ['cho mình biết tình hình chi tiêu tháng này và vài lời khuyên', 'give me an overview of my spending this month and a few tips']  # no skill fits: agent mode, where the model words the facts
    saved = http.post('/v1/config', json={'kind': 'prompt', 'key': 'generate_answer', 'body': prompts.read_file('generate_answer') + '\nKeep it to two sentences.', 'note': 'live check', 'authorId': None})
    assert saved.status_code == 200 and saved.json()['active'] is True, saved.text
    try:
        stop = time.monotonic() + 75
        seen = set()
        while time.monotonic() < stop and len(seen) < 2:
            for text in free:
                reply, trace = ask(text)
                if trace['configVersions'].get('prompt:generate_answer') == saved.json()['version']:
                    seen.add(reply['lang'])
                    assert '[[' not in reply['text']
            time.sleep(5)
        assert seen == {'vi', 'en'}
    finally:
        assert http.post('/v1/config/activate', json={'kind': 'prompt', 'key': 'generate_answer', 'version': 0}).status_code == 200
    stop = time.monotonic() + 75
    while time.monotonic() < stop:
        if ask(free[0])[1]['configVersions'].get('prompt:generate_answer', 0) == 0:
            return
        time.sleep(5)
    pytest.fail('the rolled back prompt was not in use within 75 s')
