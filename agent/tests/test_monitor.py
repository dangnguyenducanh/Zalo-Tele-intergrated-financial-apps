# Admin monitoring, errors and health (docs/02 §2.13.5, docs/07 §7.11.2 TC-F16-40 to 42, and the T85 parts of TC-F16-13, 14, 69): `python -m agent.monitor` with fake HTTP and a fake clock.
# No test reaches a network: the monitor takes its HTTP function and its clocks from the test (conftest's `hermetic` would fail a real connection to another host anyway).
import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import yaml
from pymongo.errors import OperationFailure

from agent.config import ConfigError
from agent.monitor import Monitor, MonitorSettings, main
from agent.setup import main as setup_main
from conftest import mongo_uri

ROOT = Path(__file__).resolve().parents[2]
PROD = 'https://made-up-prod.example.test'
LOCAL = 'http://127.0.0.1:8310/health'
AT = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)


class Fake:
    """http(url, timeout) → (status, body): what a test scripts per URL (a tuple, or an exception to raise); every call is recorded."""

    def __init__(self, **answers):
        self.answers = {
            f'{PROD}/api/health/agent': (200, {'agent': 'ok'}),
            f'{PROD}/api/health': (200, {'status': 'ok', 'db': 'up'}),
            LOCAL: (200, {'embedder': 'ok', 'model': 'claude-haiku-5-5', 'haiku': 'ok'}),
        }
        self.calls = []
        self.set(**answers)

    def set(self, **answers):
        self.answers |= {{'public': f'{PROD}/api/health/agent', 'express': f'{PROD}/api/health', 'local': LOCAL}[key]: value for key, value in answers.items()}

    def __call__(self, url, timeout):
        self.calls.append((url, timeout))
        answer = self.answers[url]
        if isinstance(answer, Exception):
            raise answer
        return answer


class Rows:
    def __init__(self):
        self.inserted = []

    def insert_one(self, row):
        self.inserted.append(row)


@pytest.fixture
def state(tmp_path):
    return tmp_path


def make(state, fake=None, rows=None, at=AT, **settings):
    clock = iter(x / 10 for x in range(0, 1000, 1))  # perf_counter: each reading is 0.1 s later
    return Monitor(MonitorSettings(mongodb_uri_agent='unused', prod_url=PROD, state_dir=str(state), **settings), rows if rows is not None else Rows(), http=fake or Fake(), now=lambda: at, clock=lambda: next(clock))


# ---- TC-F16-40: one row per cycle ----

def test_a_cycle_writes_one_row_with_the_five_parts_and_the_checks_made_the_way_the_spec_says(state):
    """TC-F16-40 monitor makes one agentHealthChecks row per cycle {at, parts: {agentPublic, agentLocal, express, mongo, embedder}, ms} (no vllm part: there is no local model): agentPublic from <PROD_URL>/api/health/agent, express and mongo from <PROD_URL>/api/health, agentLocal and embedder from the local /health (2 s timeouts)"""
    fake, rows = Fake(), Rows()
    row = make(state, fake, rows).cycle()
    assert rows.inserted == [row]
    assert row == {'at': AT, 'parts': {'agentPublic': 'ok', 'agentLocal': 'ok', 'express': 'ok', 'mongo': 'ok', 'embedder': 'ok'}, 'ms': row['ms']}
    assert isinstance(row['ms'], int) and row['ms'] == 100  # the fake perf clock moved 0.1 s between the first and the last reading
    assert fake.calls == [(f'{PROD}/api/health/agent', 2), (f'{PROD}/api/health', 2), (LOCAL, 2)]  # never the tunnel URL: it needs none
    assert list(row['parts']) == ['agentPublic', 'agentLocal', 'express', 'mongo', 'embedder']


def test_the_agents_own_port_and_the_trailing_slash_of_prod_url(state):
    """TC-F16-40 the local check goes to AGENT_LOCAL_PORT and PROD_URL's trailing slash is cut"""
    settings = MonitorSettings.from_env({'MONGODB_URI_AGENT': mongo_uri('u', 'PASTE_pw', '127.0.0.1:1', 'finance'), 'PROD_URL': f'{PROD}/', 'AGENT_LOCAL_PORT': '8399'})
    assert (settings.prod_url, settings.agent_local_port, settings.state_dir) == (PROD, 8399, '/state')
    fake = Fake()
    fake.answers['http://127.0.0.1:8399/health'] = (200, {'embedder': 'down'})
    row = Monitor(settings, Rows(), http=fake, now=lambda: AT).cycle()
    assert [url for url, _ in fake.calls] == [f'{PROD}/api/health/agent', f'{PROD}/api/health', 'http://127.0.0.1:8399/health']
    assert row['parts']['embedder'] == 'down' and 'vllm' not in row['parts']  # the field the local /health returns


def test_agent_public_is_unknown_when_the_route_answers_not_configured(state):
    """TC-F16-40 agentPublic is stored unknown when /api/health/agent answers not_configured"""
    row = make(state, Fake(public=(200, {'agent': 'not_configured'}))).cycle()
    assert row['parts']['agentPublic'] == 'unknown' and row['parts']['agentLocal'] == 'ok'


def test_healed_is_the_newest_heal_time_since_the_start_that_no_earlier_row_recorded(state):
    """TC-F16-40 a row's healed is the newest time in the heal state file (a read-only mount) that is later than monitor's start and that no earlier row recorded, and the next row has none"""
    monitor = make(state)
    assert 'healed' not in monitor.cycle()  # no file yet: the heal script has never healed
    (state / 'healed').write_text('2026-12-01T03:05:00Z\n2026-12-01T03:30:00Z\n')
    first = monitor.cycle()
    assert first['healed'] == datetime(2026, 12, 1, 3, 30, tzinfo=timezone.utc)
    assert 'healed' not in monitor.cycle()  # recorded once
    with (state / 'healed').open('a') as file:
        file.write('2026-12-01T03:45:00Z\nnot a time\n')
    assert monitor.cycle()['healed'] == datetime(2026, 12, 1, 3, 45, tzinfo=timezone.utc)
    assert 'healed' not in monitor.cycle()


def test_a_restart_does_not_bring_an_old_heal_back(state):
    """TC-F16-40 The heal file keeps every heal: a monitor that starts with heals of days ago in it copies none of them into its rows, and still records the first heal that happens after it started"""
    (state / 'healed').write_text('2026-11-27T10:00:00Z\n2026-11-30T23:59:00Z\n2026-12-01T02:59:59Z\n')  # all before this start (03:00 on 1 December)
    rows = Rows()
    monitor = make(state, rows=rows)
    assert all('healed' not in monitor.cycle() for _ in range(3))
    with (state / 'healed').open('a') as file:
        file.write('2026-12-01T03:20:00Z\n')  # a heal while monitor runs
    assert monitor.cycle()['healed'] == datetime(2026, 12, 1, 3, 20, tzinfo=timezone.utc)
    assert 'healed' not in monitor.cycle() and ['healed' in row for row in rows.inserted] == [False, False, False, True, False]
    again = make(state, rows=Rows(), at=AT + timedelta(minutes=30))  # monitor restarts at 03:30: the file still holds the heal of 03:20, which is before this start
    assert all('healed' not in again.cycle() for _ in range(2))


def test_a_missing_or_unreadable_state_dir_is_no_news_and_stops_nothing(tmp_path):
    """TC-F16-40 a state directory that is not there leaves healed out; the row is still written"""
    row = make(tmp_path / 'no-such-dir').cycle()
    assert 'healed' not in row and row['parts']['agentPublic'] == 'ok'


# ---- TC-F16-41: down, unknown, and a loop that never stops ----

REFUSED = ConnectionRefusedError('no')


@pytest.mark.parametrize('failure', [REFUSED, TimeoutError('slow'), OSError('dns'), (502, None), (500, {'error': 'x'}), (200, None), (200, {'agent': 'down'})], ids=['refused', 'timeout', 'other error', '502 page', '500', 'not JSON', 'agent: down'])
def test_a_public_check_that_failed_is_down(state, failure):
    """TC-F16-41 a check that answered with an error, was refused or timed out (2 s) is recorded down, the agent's own state in the answer included"""
    row = make(state, Fake(public=failure)).cycle()
    assert row['parts']['agentPublic'] == 'down'
    assert row['parts']['agentLocal'] == 'ok' and row['parts']['express'] == 'ok'  # the other parts are checked on their own


def test_the_embedder_is_unknown_when_the_agent_is_down(state):
    """TC-F16-41 a part that could not be checked because one it depends on is down is unknown: the embedder when the agent is down"""
    for failure in (REFUSED, TimeoutError('slow'), (503, None)):
        row = make(state, Fake(local=failure)).cycle()
        assert row['parts'] | {} == {'agentPublic': 'ok', 'agentLocal': 'down', 'express': 'ok', 'mongo': 'ok', 'embedder': 'unknown'}


def test_a_field_the_local_health_does_not_return_is_unknown_not_ok(state):
    """TC-F16-41 the embedder takes the field the local /health returns; a missing or strange one is unknown"""
    row = make(state, Fake(local=(200, {'embedder': 'loading'}))).cycle()
    assert (row['parts']['agentLocal'], row['parts']['embedder']) == ('ok', 'unknown')


def test_express_and_mongodb_are_split_from_the_one_health_call(state):
    """TC-F16-41 /api/health answering {db: up} is express ok and mongo ok; 503 {db: down} (Express answered) is express ok and mongo down; no answer is express down and mongo unknown"""
    cases = [
        ((200, {'status': 'ok', 'db': 'up'}), ('ok', 'ok')),
        ((503, {'status': 'error', 'db': 'down'}), ('ok', 'down')),
        (REFUSED, ('down', 'unknown')),
        (TimeoutError('slow'), ('down', 'unknown')),
        ((502, None), ('down', 'unknown')),
        ((200, None), ('down', 'unknown')),
    ]
    for answer, (express, mongo) in cases:
        parts = make(state, Fake(express=answer)).cycle()['parts']
        assert (parts['express'], parts['mongo']) == (express, mongo), answer


def test_one_failing_check_never_stops_the_cycle_or_the_loop(state, caplog):
    """TC-F16-41 a check that raises, a database that does not answer and a cycle that raises are logged by class; the next cycle goes on"""
    class Broken(Rows):
        def insert_one(self, row):
            raise RuntimeError('database says SENTINEL-user-text')

    rows = Broken()
    with caplog.at_level(logging.INFO):
        row = make(state, Fake(public=REFUSED, local=REFUSED, express=REFUSED), rows).cycle()  # every check fails and the insert raises: the row is still made
    assert row['parts'] == {'agentPublic': 'down', 'agentLocal': 'down', 'express': 'down', 'mongo': 'unknown', 'embedder': 'unknown'}
    assert 'error=RuntimeError' in caplog.text and 'SENTINEL' not in caplog.text

    # The loop: a cycle that raises is logged and the next one runs. A stop event ends it.
    import threading

    stop, runs = threading.Event(), []
    monitor = make(state)

    def cycle():
        runs.append(1)
        if len(runs) == 1:
            raise ValueError('boom')
        if len(runs) == 3:
            stop.set()

    monitor.cycle = cycle
    monitor.run(stop, every=0)
    assert len(runs) == 3


def test_the_log_holds_states_and_error_classes_and_never_a_url(state, caplog):
    """TC-F16-69 monitor's output has the states and the class of an error, no URL, no question and no token (the log line of a change only)"""
    with caplog.at_level(logging.INFO):
        monitor = make(state, Fake(public=(200, {'agent': 'ok'})))
        monitor.cycle()
        monitor.cycle()  # nothing changed: nothing logged
    lines = [r.getMessage() for r in caplog.records]
    assert lines == ['node=monitor agentPublic=ok agentLocal=ok express=ok mongo=ok embedder=ok']
    assert PROD not in caplog.text and 'http' not in caplog.text


# ---- the command line and the settings ----

def test_monitor_answers_help_and_refuses_bad_settings_naming_the_variable(capsys):
    """TC-F16-69 python -m agent.monitor --help prints the usage; a missing or wrong setting is said once, naming the variable and never its value, and then it waits instead of exiting (restart: unless-stopped would restart an exit for ever)"""
    waits = []
    with pytest.raises(SystemExit) as out:
        main(['--help'], {}, wait=lambda: waits.append(1))
    assert out.value.code == 0 and 'usage: python -m agent.monitor' in capsys.readouterr().out
    with pytest.raises(SystemExit) as bad:
        main(['--nope'], {}, wait=lambda: waits.append(1))
    assert bad.value.code == 2 and 'usage:' in capsys.readouterr().err
    assert waits == []
    assert main([], {}, wait=lambda: waits.append(1)) == 1
    assert 'MONGODB_URI_AGENT and PROD_URL must be set' in capsys.readouterr().err and waits == [1]  # said once, then it waits
    secret = mongo_uri('agent', 'PASTE_SENTINEL-pw', '127.0.0.1:1', 'finance')  # built, not written out: the secret scan (TC-NF-05) reads a connection string with a password
    for env, text in [({'MONGODB_URI_AGENT': 'not a uri SENTINEL-pw', 'PROD_URL': PROD}, 'MONGODB_URI_AGENT is not'), ({'MONGODB_URI_AGENT': secret, 'PROD_URL': 'ftp://x'}, 'PROD_URL must be an http'),
                      ({'MONGODB_URI_AGENT': secret, 'PROD_URL': PROD, 'AGENT_LOCAL_PORT': 'abc'}, 'AGENT_LOCAL_PORT must be a port')]:
        assert main([], env, wait=lambda: waits.append(1)) == 1
        err = capsys.readouterr().err
        assert text in err and 'SENTINEL' not in err
    assert main(['--once'], {}, wait=lambda: waits.append('no')) == 1 and 'no' not in waits  # a one-off check exits with the problem: nothing to keep alive
    with pytest.raises(ConfigError):
        MonitorSettings.from_env({'MONGODB_URI_AGENT': secret})


# ---- TC-F16-42: the compose entry ----

def test_the_monitor_service_is_the_agent_image_with_no_gpu_no_docker_socket_and_the_state_dir_read_only():
    """TC-F16-42 agent/docker-compose.yml: monitor uses the agent image with python -m agent.monitor, no GPU, read-only, cap_drop ALL, no Docker socket, the heal state dir mounted read-only, and it needs no tunnel URL"""
    compose = yaml.safe_load((ROOT / 'agent' / 'docker-compose.yml').read_text())
    agent, monitor = compose['services']['agent'], compose['services']['monitor']
    assert monitor['image'] == agent['image'] and monitor['build'] == agent['build']
    assert monitor['command'] == ['python', '-m', 'agent.monitor']
    assert 'deploy' not in monitor and 'devices' not in json.dumps(monitor) and 'gpu' not in json.dumps(monitor).lower()
    assert monitor['read_only'] is True and monitor['cap_drop'] == ['ALL'] and 'no-new-privileges:true' in monitor['security_opt']
    assert 'docker.sock' not in json.dumps(monitor) and monitor.get('privileged') is not True
    assert [volume for volume in monitor['volumes'] if volume.endswith(':/state:ro')] and all(volume.endswith(':ro') for volume in monitor['volumes'])
    env = json.dumps(monitor['environment']) + json.dumps(monitor.get('command'))
    assert 'AGENT_SECRET' not in env and 'trycloudflare' not in env and 'AGENT_PUBLIC_URL' not in env and 'env_file' not in monitor  # it needs neither the secret nor the tunnel URL
    assert monitor['network_mode'] == 'host' and monitor['restart'] == 'unless-stopped'
    assert set(monitor['environment']) == {'MONGODB_URI_AGENT', 'PROD_URL', 'AGENT_LOCAL_PORT', 'HEAL_STATE_DIR'}


def test_the_monitor_never_blocks_the_other_services_from_starting():
    """TC-F16-42 the monitor's variables have empty defaults, so a host that has not set PROD_URL yet can still start the agent and the tunnel (monitor then stops with a message naming it)"""
    text = (ROOT / 'agent' / 'docker-compose.yml').read_text()
    monitor = text[text.index('\n  monitor:'):]
    assert '${PROD_URL:-}' in monitor and '${MONGODB_URI_AGENT:-}' in monitor and ':?' not in monitor


# ---- TC-F16-13, TC-F16-14 (the T85 parts): setup and the role ----

def test_setup_creates_agent_health_checks_with_a_30_day_ttl_on_at(mongo, db):
    """TC-F16-13 python -m agent.setup creates agentHealthChecks with a TTL index of 30 days on at, and a second run changes nothing"""
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0
    found = {tuple(map(tuple, info['key'])): info for name, info in db['agentHealthChecks'].index_information().items() if name != '_id_'}
    assert set(found) == {(('at', 1),)} and found[(('at', 1),)]['expireAfterSeconds'] == 30 * 24 * 60 * 60
    assert setup_main([], {'MONGODB_URI': mongo.app_uri}) == 0 and len(db['agentHealthChecks'].index_information()) == 2


def test_the_agents_role_can_insert_health_rows_and_nothing_more(mongo, world, agent_db):
    """TC-F16-14 With the new grant the agent's role can insert into agentHealthChecks (monitor's row) but not read, change or remove them, and still cannot change transactions or read users"""
    agent_db['agentHealthChecks'].insert_one({'at': AT, 'parts': {}, 'ms': 3})
    for action in (lambda: agent_db['agentHealthChecks'].find_one(), lambda: agent_db['agentHealthChecks'].update_one({}, {'$set': {'ms': 1}}),
                   lambda: agent_db['agentHealthChecks'].delete_many({}), lambda: agent_db['agentHealthChecks'].create_index('ms'),
                   lambda: agent_db['transactions'].insert_one({'x': 1}), lambda: agent_db['users'].find_one()):
        with pytest.raises(OperationFailure) as error:
            action()
        assert error.value.code == 13
    assert {'actions': ['insert'], 'collections': ['agentHealthChecks']} in mongo.role['privileges']


def test_the_monitor_writes_a_row_through_the_agents_user_into_the_real_collection(mongo, world, agent_db, db, state):
    """TC-F16-40 the row monitor makes is accepted by the throwaway mongod as the agent's own user, and Express's user reads it"""
    row = make(state, Fake(), agent_db['agentHealthChecks']).cycle()
    [stored] = list(db['agentHealthChecks'].find())
    assert stored['parts'] == row['parts'] and stored['ms'] == row['ms']
    assert stored['at'].replace(tzinfo=timezone.utc) == AT + timedelta(0)


def test_monitor_checks_five_parts_and_no_model_server(state):
    """TC-F18-20 PARTS is agentPublic, agentLocal, express, mongo and embedder: nothing for a model server, a local /health that says nothing of one is not "unknown", and the log line names the five"""
    from agent.monitor import PARTS

    assert PARTS == ('agentPublic', 'agentLocal', 'express', 'mongo', 'embedder')
    row = make(state, Fake(local=(200, {'embedder': 'ok', 'model': 'claude-haiku-5-5', 'haiku': 'not_configured'}))).cycle()
    assert row['parts'] == {'agentPublic': 'ok', 'agentLocal': 'ok', 'express': 'ok', 'mongo': 'ok', 'embedder': 'ok'}  # a missing key for Haiku is not a part that is down
