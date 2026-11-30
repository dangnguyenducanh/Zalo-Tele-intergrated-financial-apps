# python -m agent.eval skills | categories | load (docs/07 §7.9.6, §7.9.7). By hand on the GPU host, against a throwaway database and a second agent service that reads it:
#   1. a MongoDB that may be thrown away (database name ending in _eval): EVAL_MONGODB_URI, the connection string of its app user, with that database in it;
#   2. the agent service started on another port with MONGODB_URI_AGENT pointing at the same database (and VLLM_BASE_URL, for a run with the model);
#   3. AGENT_SECRET (the same value the service has), EVAL_AGENT_URL or --url (the service's address), VLLM_BASE_URL if the model calls should be counted.
# The run sets the database up (agent.setup), seeds the eval users and writes agent/eval/out/<Vietnam date>/ (--out elsewhere: the agent image's filesystem is read-only). Exit status: 0 every gate passed, 1 one failed, 2 it could not run.
import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import yaml

from . import cases, categories, fixture, load, report, skills


class Usage(Exception):
    """Something the person running the eval has to fix before it can run."""


def vllm_requests(base):
    """How many chat completions vLLM has answered so far, from its Prometheus page (vllm:request_success_total)."""
    import httpx

    text = httpx.get(base.split('/v1')[0] + '/metrics', timeout=10).text
    return sum(float(line.rsplit(' ', 1)[1]) for line in text.splitlines() if line.startswith('vllm:request_success_total'))


def connect(env, url=None):
    """The real thing: HTTP to the service and MongoDB as the app user. Refuses a database that does not end in _eval: this run deletes and rewrites its users' rows."""
    import httpx
    from pymongo import MongoClient
    from pymongo.errors import PyMongoError

    from ..setup import setup

    url, uri, secret = url or env.get('EVAL_AGENT_URL'), env.get('EVAL_MONGODB_URI'), env.get('AGENT_SECRET')
    missing = [name for name, value in (('--url or EVAL_AGENT_URL', url), ('EVAL_MONGODB_URI', uri), ('AGENT_SECRET', secret)) if not value]
    if missing:
        raise Usage(f"{' and '.join(missing)} must be set (see python -m agent.eval --help)")
    client = MongoClient(uri, tz_aware=True, serverSelectionTimeoutMS=5000)
    try:
        db = client.get_default_database()
        if not db.name.endswith('_eval'):
            raise Usage(f'EVAL_MONGODB_URI names the database {db.name}: the eval rewrites its users there, so the name must end in _eval (a throwaway database)')
        setup(db)
    except (PyMongoError, Usage) as exc:
        client.close()
        raise exc if isinstance(exc, Usage) else Usage(f'cannot use EVAL_MONGODB_URI: {type(exc).__name__}') from None
    http = httpx.Client(base_url=url, headers={'Authorization': f'Bearer {secret}'}, timeout=60)

    def post(body, path='/v1/turn'):
        reply = http.post(path, json=body)
        return reply.status_code, reply.json()

    base = env.get('VLLM_BASE_URL')
    return skills.Link(post, db, lambda: datetime.now(timezone.utc), (lambda: vllm_requests(base)) if base else None, lambda: http.get('/health').json(),
                       lambda body: post(body, '/v1/categorize'))


def parser():
    top = argparse.ArgumentParser(prog='python -m agent.eval', description='The skill eval, the categorizer eval and the load test of the agent service (docs/07 §7.9.6, §7.9.7). Read the top of agent/eval/__main__.py first.')
    sub = top.add_subparsers(dest='command', required=True)
    for name, text in (('skills', 'send the cases of skill_cases.yaml through POST /v1/turn and check the gates'),
                       ('categories', 'send the 100 notes of category_cases.yaml through POST /v1/categorize and check the gates'), ('load', '8 questions at once and a burst of 24 (AGENT_BUSY)')):
        one = sub.add_parser(name, help=text, description=text)
        one.add_argument('--url', help="the agent service's address (default: EVAL_AGENT_URL)")
        one.add_argument('--out', help='where the reports go (default: agent/eval/out/)')
        one.add_argument('--rules-only', action='store_true', help='no model: send allowLlm false and leave out the cases that need the real model. A dry run, never the gate before a deploy')
        if name == 'skills':
            one.add_argument('--cases', default=str(cases.CASES), help='the cases file (default: agent/eval/skill_cases.yaml)')
            one.add_argument('--only', help='run only these case ids, comma-separated, e.g. S01,S07')
        elif name == 'categories':
            one.add_argument('--cases', default=str(categories.CASES), help='the cases file (default: agent/eval/category_cases.yaml)')
        else:
            one.add_argument('--duration', type=int, default=120, help='seconds of the steady run (default 120)')
            one.add_argument('--concurrency', type=int, default=8, help='questions at once (default 8, vLLM --max-num-seqs)')
            one.add_argument('--burst', type=int, default=24, help='requests fired together in the middle (default 24)')
    return top


def main(argv=None, env=os.environ, connector=connect):
    args = parser().parse_args(argv)
    try:
        link = None
        chosen = cases.load(args.cases, set(args.only.split(',')) if args.only else None) if args.command == 'skills' else categories.load(args.cases) if args.command == 'categories' else None
        link = connector(env, args.url)
        if not args.rules_only and link.health and link.health().get('vllm') != 'ok':
            raise Usage('/health says vLLM is down: start it, or use --rules-only for a dry run')
        if args.command == 'categories':
            result = categories.run(link, chosen, rules_only=args.rules_only)
        else:
            users = fixture.seed(link.db, link.now())
            result = skills.run(link, users, chosen, rules_only=args.rules_only) if args.command == 'skills' else load.run(
                link, users, duration=args.duration, concurrency=args.concurrency, burst=args.burst, rules_only=args.rules_only)
    except (Usage, ValueError, OSError, yaml.YAMLError) as exc:
        print(f'cannot run: {exc}', file=sys.stderr)
        return 2
    folder = report.write(result, args.out)
    for line in [f"{gate['name']}: {gate['value']} ({gate['kind']} {gate['limit']}) {'pass' if gate['pass'] else 'FAIL'}" for gate in result['gates']] if args.command != 'load' else [
            f"{one['name']}: {'pass' if one['pass'] else 'FAIL'} ({one['detail']})" for one in result['checks']]:
        print(line)
    print(f"{'PASS' if result['passed'] else 'FAIL'}: reports in {Path(folder)}")
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
