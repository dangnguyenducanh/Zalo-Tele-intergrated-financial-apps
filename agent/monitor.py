# python -m agent.monitor: the health checks of docs/02 §2.13.5, run from the GPU host as its own service of the compose project (docs/06 §6.13 "Monitoring").
# Every 60 s it checks the agent THE WAY EXPRESS REACHES IT (`GET <PROD_URL>/api/health/agent`), Express and MongoDB (`GET <PROD_URL>/api/health`) and the agent, vLLM and the
# embedder LOCALLY (`GET http://127.0.0.1:<port>/health`), and inserts one row into `agentHealthChecks` with the agent's MongoDB user (30-day TTL, no user data):
#   { at, parts: { agentPublic, agentLocal, express, mongo, vllm, embedder }: ok | down | unknown, ms, healed? }
# `down`: the check answered with an error, was refused or timed out (2 s). `unknown`: it could not be checked because a part it depends on is down (vLLM and the embedder when the agent
# is down, MongoDB when Express is), or the public route answered `not_configured`. It never needs the tunnel URL and holds no secret (not even AGENT_SECRET: compose passes it three variables).
# `healed` is the time of the newest tunnel heal in the state directory the heal script writes (tools/heal-agent-tunnel.sh, mounted read-only here) that happened since this process started and that no earlier row has recorded: the file keeps every heal, so a restart must not bring an old one back.
# Output is the §2.11.6 rule: times and states, never a URL's path, a question or a figure. One check that fails never stops the loop; a row that cannot be inserted is logged by class.
import argparse
import json
import logging
import os
import signal
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from pymongo import MongoClient
from pymongo.uri_parser import parse_uri

from .config import ConfigError

log = logging.getLogger('uvicorn.error')  # the container log, like the agent's
CHECK_SECONDS = 60
TIMEOUT_SECONDS = 2  # one check; a slower answer is `down`
PARTS = ('agentPublic', 'agentLocal', 'express', 'mongo', 'vllm', 'embedder')


@dataclass(frozen=True)
class MonitorSettings:
    mongodb_uri_agent: str
    prod_url: str  # Production's base URL, no trailing slash. Staging is never monitored
    agent_local_port: int = 8310
    state_dir: str = '/state'  # where the heal script's `healed` file is mounted (read-only)

    @classmethod
    def from_env(cls, env=os.environ):
        missing = [name for name in ('MONGODB_URI_AGENT', 'PROD_URL') if not env.get(name, '').strip()]
        if missing:
            raise ConfigError(f'{" and ".join(missing)} must be set in agent/.env for monitor')
        try:
            parse_uri(env['MONGODB_URI_AGENT'])
        except Exception:  # not chained and not echoed: the string holds the user's password
            raise ConfigError('MONGODB_URI_AGENT is not a MongoDB connection string') from None
        prod = env['PROD_URL'].strip().rstrip('/')
        parts = urlsplit(prod)
        if parts.scheme not in ('http', 'https') or not parts.hostname or parts.query or parts.fragment:
            raise ConfigError('PROD_URL must be an http(s) address such as https://<project>.vercel.app')
        try:
            port = int(env.get('AGENT_LOCAL_PORT', '').strip() or cls.agent_local_port)
            if not 0 < port < 65536:
                raise ValueError
        except ValueError:
            raise ConfigError('AGENT_LOCAL_PORT must be a port number (1-65535)') from None
        return cls(mongodb_uri_agent=env['MONGODB_URI_AGENT'], prod_url=prod, agent_local_port=port, state_dir=env.get('HEAL_STATE_DIR', '').strip() or cls.state_dir)


def fetch(url, timeout=TIMEOUT_SECONDS):
    """(status, json body or None) of a GET. An error status that answered is a status (503 with `{db: down}` is information); a refusal, a timeout or anything else raises."""
    try:
        with urlopen(Request(url, headers={'Accept': 'application/json'}), timeout=timeout) as response:  # noqa: S310 (http(s) only: MonitorSettings checks PROD_URL; the local URL is built here)
            status, raw = response.status, response.read(65536)
    except HTTPError as answered:  # an answer with an error status
        status, raw = answered.code, answered.read(65536)
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    return status, body if isinstance(body, dict) else None


class Monitor:
    """One check cycle per call of `cycle()`. `http(url, timeout) → (status, body)` and the clocks are injected, so the tests use no network and no real time."""

    def __init__(self, settings, rows, *, http=fetch, now=lambda: datetime.now(timezone.utc), clock=time.perf_counter):
        self.settings, self.rows, self.http, self.now, self.clock = settings, rows, http, now, clock
        self.recorded = now()  # the newest heal time a row has carried, or this start: a heal from before it (the file keeps every one) is old news and is never copied into a row
        self.last = {}  # the states of the last row, to log only a change

    def probe(self, url):
        """(status, body); (None, None) for a check that was refused, timed out or failed some other way."""
        try:
            return self.http(url, TIMEOUT_SECONDS)
        except Exception:
            return None, None

    def parts(self):
        prod, local = self.settings.prod_url, f'http://127.0.0.1:{self.settings.agent_local_port}/health'
        parts = {}
        status, body = self.probe(f'{prod}/api/health/agent')  # the agent as users reach it
        parts['agentPublic'] = 'unknown' if status == 200 and body and body.get('agent') == 'not_configured' else 'ok' if status == 200 and body and body.get('agent') == 'ok' else 'down'
        status, body = self.probe(f'{prod}/api/health')  # Express answered with its own body: `db` says whether MongoDB did
        if status == 200 and body and body.get('db') == 'up':
            parts['express'], parts['mongo'] = 'ok', 'ok'
        elif status == 503 and body and body.get('db') == 'down':
            parts['express'], parts['mongo'] = 'ok', 'down'
        else:
            parts['express'], parts['mongo'] = 'down', 'unknown'  # Express did not answer: MongoDB could not be checked
        status, body = self.probe(local)  # the agent on the GPU host itself
        if status == 200:
            parts['agentLocal'] = 'ok'
            parts['vllm'], parts['embedder'] = (body.get(name) if body and body.get(name) in ('ok', 'down') else 'unknown' for name in ('vllm', 'embedder'))
        else:
            parts['agentLocal'], parts['vllm'], parts['embedder'] = 'down', 'unknown', 'unknown'
        return {name: parts[name] for name in PARTS}

    def healed(self):
        """The newest time in the heal script's `healed` file (one ISO time a line) that is later than this start and than any time an earlier row recorded, or None. A missing or unreadable file is no news."""
        try:
            lines = (Path(self.settings.state_dir) / 'healed').read_text().split()
        except OSError:
            return None
        times = []
        for line in lines:
            try:
                times.append(datetime.fromisoformat(line.replace('Z', '+00:00')))
            except ValueError:
                continue
        times = [one if one.tzinfo else one.replace(tzinfo=timezone.utc) for one in times]
        newest = max(times, default=None)
        if newest is None or newest <= self.recorded:
            return None
        self.recorded = newest
        return newest

    def cycle(self):
        """Check, write one row. Returns the row (inserted or not): a database that does not answer is logged by class and the next cycle goes on."""
        started = self.clock()
        row = {'at': self.now(), 'parts': self.parts()}
        row['ms'] = round((self.clock() - started) * 1000)
        healed = self.healed()
        if healed is not None:
            row['healed'] = healed
        try:
            self.rows.insert_one(row)
        except Exception as failed:
            log.error('node=monitor error=%s', type(failed).__name__)
        if row['parts'] != self.last:
            self.last = row['parts']
            log.info('node=monitor %s', ' '.join(f'{name}={state}' for name, state in row['parts'].items()))
        return row

    def run(self, stop, every=CHECK_SECONDS):
        """Cycle every `every` seconds until `stop` (a threading.Event) is set; a cycle that raises is logged by class and never ends the loop."""
        next_at = time.monotonic()
        while not stop.is_set():
            try:
                self.cycle()
            except Exception as failed:
                log.error('node=monitor error=%s', type(failed).__name__)
            next_at += every
            stop.wait(max(0.0, next_at - time.monotonic()))


def idle():
    """Wait until `docker stop` (SIGTERM) or Ctrl-C."""
    stop = threading.Event()
    for one in (signal.SIGTERM, signal.SIGINT):
        signal.signal(one, lambda *_: stop.set())
    stop.wait()


def main(argv=None, env=os.environ, wait=None):
    parser = argparse.ArgumentParser(
        prog='python -m agent.monitor',
        description='Check the agent as Express reaches it, Express and MongoDB, and the agent, vLLM and the embedder locally, every 60 seconds, and write one row to agentHealthChecks. '
        'Reads MONGODB_URI_AGENT, PROD_URL, AGENT_LOCAL_PORT (default 8310) and HEAL_STATE_DIR (default /state) from the environment.',
    )
    parser.add_argument('--once', action='store_true', help='run one check, print the states and exit (nothing is written to the database)')
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    try:
        settings = MonitorSettings.from_env(env)
    except ConfigError as problem:
        print(f'monitor: {problem}', file=sys.stderr)
        if not args.once:
            # Said once, then it waits: with `restart: unless-stopped` an exit would be restarted for ever, one message a few seconds. It ends on `docker stop`.
            (wait or idle)()
        return 1
    if args.once:
        class Nowhere:
            def insert_one(self, row):
                print(' '.join(f'{name}={state}' for name, state in row['parts'].items()))

        Monitor(settings, Nowhere()).cycle()
        return 0
    client = MongoClient(settings.mongodb_uri_agent, tz_aware=True, serverSelectionTimeoutMS=5000)
    stop = threading.Event()
    for one in (signal.SIGTERM, signal.SIGINT):  # `docker stop`: PID 1 gets no default handler, so ask for one
        signal.signal(one, lambda *_: stop.set())
    log.info('node=monitor started')
    Monitor(settings, client.get_default_database()['agentHealthChecks']).run(stop)
    client.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
