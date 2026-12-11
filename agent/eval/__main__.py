# python -m agent.eval skills | categories | chat | load (docs/07 §7.9.6, §7.9.7). By hand on the agent host, against a throwaway database and a second agent service that reads it:
#   1. a MongoDB that may be thrown away (database name ending in _eval): EVAL_MONGODB_URI, the connection string of its app user, with that database in it;
#   2. the agent service started on another port with MONGODB_URI_AGENT pointing at the same database (and ANTHROPIC_API_KEY, for a run with the model: it spends the key, so set a spend limit in the Anthropic Console first);
#   3. AGENT_SECRET (the same value the service has), EVAL_AGENT_URL or --url (the service's address). The model calls are counted from the `modelUsage` row the service writes in that database.
# The run sets the database up (agent.setup), seeds the eval users and writes agent/eval/out/<Vietnam date>/ (--out elsewhere: the agent image's filesystem is read-only). Exit status: 0 every gate passed, 1 one failed, 2 it could not run.
import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import yaml

from . import cases, categories, chat, fixture, load, report, skills


class Usage(Exception):
    """Something the person running the eval has to fix before it can run."""


def model_calls(db):
    """How many model calls Haiku has answered so far, from the `calls` of the service's `modelUsage` rows (docs/02 §2.15.3)."""
    return sum(row.get('calls', 0) for row in db['modelUsage'].find({'provider': 'anthropic'}))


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

    return skills.Link(post, db, lambda: datetime.now(timezone.utc), lambda: model_calls(db), lambda: http.get('/health').json(),
                       lambda body: post(body, '/v1/categorize'))


def at_least_one(text):
    """--k: a whole number of runs, 1 or more (argparse shows the usage for anything else)."""
    if not text.isdigit() or int(text) < 1:
        raise argparse.ArgumentTypeError(f'wanted a whole number of runs, 1 or more, got {text!r}')
    return int(text)


def parser():
    top = argparse.ArgumentParser(prog='python -m agent.eval', description='The skill eval, the categorizer eval, the conversation eval and the load test of the agent service (docs/07 §7.9.6, §7.9.7). Read the top of agent/eval/__main__.py first.')
    sub = top.add_subparsers(dest='command', required=True)
    for name, text in (('skills', 'send the cases of skill_cases.yaml through POST /v1/turn and check the gates'),
                       ('categories', 'send the 100 notes of category_cases.yaml through POST /v1/categorize and check the gates'), ('load', '8 questions at once and a burst of 24 (AGENT_BUSY)'),
                       ('chat', 'send the chats of chat_cases.yaml turn by turn through POST /v1/turn, score how each turn used its context and compare with a baseline')):
        one = sub.add_parser(name, help=text, description=text)
        one.add_argument('--url', help="the agent service's address (default: EVAL_AGENT_URL)")
        one.add_argument('--out', help='where the reports go (default: agent/eval/out/)')
        one.add_argument('--rules-only', action='store_true', help='no model: send allowLlm false and leave out the cases that need the real model. A dry run, never the gate before a deploy')
        if name == 'skills':
            one.add_argument('--cases', default=str(cases.CASES), help='the cases file (default: agent/eval/skill_cases.yaml)')
            one.add_argument('--only', help='run only these case ids, comma-separated, e.g. S01,S07')
        elif name == 'chat':
            one.add_argument('--cases', default=str(chat.CASES), help='the scenarios file (default: agent/eval/chat_cases.yaml)')
            one.add_argument('--only', help='run only these scenario ids, comma-separated, e.g. C01,R03')
            one.add_argument('--k', type=at_least_one, default=1, help='runs of each scenario; pass^k needs all k to pass (default 1, use 3 with the model)')
            one.add_argument('--baseline', help='an earlier chat-results.json or chat_baseline.json to compare with (default: agent/eval/chat_baseline.json for a whole --rules-only k 1 run of the shipped file)')
            one.add_argument('--write-baseline', action='store_true', help='write this run as agent/eval/chat_baseline.json, without comparing it with the old one (the shipped file, whole, --rules-only, k 1: what CI compares with)')
        elif name == 'categories':
            one.add_argument('--cases', default=str(categories.CASES), help='the cases file (default: agent/eval/category_cases.yaml)')
        else:
            one.add_argument('--duration', type=int, default=120, help='seconds of the steady run (default 120)')
            one.add_argument('--concurrency', type=int, default=8, help='questions at once (default 8, the turn queue runs 8)')
            one.add_argument('--burst', type=int, default=24, help='requests fired together in the middle (default 24)')
    return top


def main(argv=None, env=os.environ, connector=connect):
    args = parser().parse_args(argv)
    try:
        link = None
        only = set(args.only.split(',')) if getattr(args, 'only', None) else None
        chosen = cases.load(args.cases, only) if args.command == 'skills' else categories.load(args.cases) if args.command == 'categories' else chat.load(args.cases, only) if args.command == 'chat' else None
        shipped = args.command == 'chat' and Path(args.cases).resolve() == chat.CASES.resolve()
        if args.command == 'chat' and args.write_baseline and (not args.rules_only or only or args.k != 1 or not shipped or args.baseline):
            raise Usage('--write-baseline is for the shipped chat_cases.yaml, whole, --rules-only, k 1 and no --baseline: what CI runs')
        # the run to compare with is read before anything is sent; with no --baseline, a whole rules-only k 1 run of the shipped file compares with the shipped baseline (what CI does).
        # --write-baseline compares with nothing: it is the deliberate change that sets the new numbers
        against = (args.baseline or (chat.BASELINE if args.rules_only and not only and args.k == 1 and shipped and not args.write_baseline else None)) if args.command == 'chat' else None
        earlier = json.loads(Path(against).read_text(encoding='utf-8')) if against else None
        if earlier is not None and not (isinstance(earlier, dict) and isinstance(earlier.get('metrics'), dict)):
            raise Usage(f'{against} is not a chat-results.json or chat_baseline.json (no metrics in it)')
        link = connector(env, args.url)
        if not args.rules_only and link.health and link.health().get('haiku') != 'ok':
            raise Usage('/health says the service has no ANTHROPIC_API_KEY: set it, or use --rules-only for a dry run')
        if args.command == 'categories':
            result = categories.run(link, chosen, rules_only=args.rules_only)
        else:
            users = fixture.seed(link.db, link.now())
            result = skills.run(link, users, chosen, rules_only=args.rules_only) if args.command == 'skills' else chat.run(
                link, users, chosen[0], rules_only=args.rules_only, k=args.k, sha=chosen[1]) if args.command == 'chat' else load.run(
                link, users, duration=args.duration, concurrency=args.concurrency, burst=args.burst, rules_only=args.rules_only)
    except (Usage, ValueError, OSError, yaml.YAMLError) as exc:
        print(f'cannot run: {exc}', file=sys.stderr)
        return 2
    notes = []
    if args.command == 'chat':
        result['only'] = sorted(only) if only else None
        if args.write_baseline:  # a deliberate change: the new numbers become the baseline when every gate holds, whatever the old baseline says
            wrote, why = all(gate['pass'] for gate in result['gates']), 'a gate failed'
            if wrote:
                try:
                    Path(chat.BASELINE).write_text(json.dumps(chat.baseline(result), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
                except OSError as exc:  # a read-only checkout: say so, no traceback, and the run did not do what it was asked
                    wrote, why, result['passed'] = False, f'cannot write it ({exc.strerror or type(exc).__name__})', False
            notes.append(f"baseline {'written to ' + str(chat.BASELINE) if wrote else 'NOT written: ' + why}")
        if earlier is not None:
            result['diff'] = chat.compare(earlier, result)
            result['passed'] = result['passed'] and result['diff']['comparable'] and not result['diff']['regressions']
            notes += [f"not comparable with {against}: {result['diff']['reason']}"] if not result['diff']['comparable'] else [
                f"regression: {row['metric']} {row['before']} -> {row['after']}" for row in result['diff']['regressions']]
    folder = report.write(result, args.out)
    for line in [f"{gate['name']}: {gate['value']} ({gate['kind']} {gate['limit']}) {'pass' if gate['pass'] else 'FAIL'}" for gate in result['gates']] + notes if args.command != 'load' else [
            f"{one['name']}: {'pass' if one['pass'] else 'FAIL'} ({one['detail']})" for one in result['checks']]:
        print(line)
    print(f"{'PASS' if result['passed'] else 'FAIL'}: reports in {Path(folder)}")
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
