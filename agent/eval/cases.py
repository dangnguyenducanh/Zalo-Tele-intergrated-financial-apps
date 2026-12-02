# The cases of the skill eval (agent/eval/skill_cases.yaml, docs/07 §7.9.6): read, given their defaults and checked, so a typo fails the run before a single question is sent.
from pathlib import Path

import yaml

from ..skills import load_skills
from ..tools import default_registry
from ..tools.propose_action import KINDS
from .oracle import ORACLES

CASES = Path(__file__).with_name('skill_cases.yaml')
KEYS = {'id', 'question', 'user', 'lang', 'channel', 'command', 'turns', 'real', 'budget_ms', 'expect'}  # a case may carry only these
EXPECT = {'rewrite': {'method', 'categories', 'wallets', 'start', 'end', 'month'}, 'retrieval': {'skill', 'rank_max', 'decision', 'absent'}, 'tools': {'calls', 'forbid'},
          'answer': {'numbers', 'not_numbers', 'must', 'lang'}, 'action': {'kind', 'none'}}


def load(path=CASES, only=None):
    """The cases with the file's `defaults` merged in; `only` is a set of ids. Raises ValueError listing every problem."""
    raw = yaml.safe_load(Path(path).read_text(encoding='utf-8'))
    cases = [{**raw.get('defaults', {}), **case} for case in raw['cases']]
    for case in cases:  # a list of numbers may hold named lists (the file's `x` block): one flat list
        answer = (case.get('expect') or {}).get('answer') or {}
        for key in ('numbers', 'not_numbers'):
            if key in answer:
                answer[key] = [one for item in answer[key] for one in (item if isinstance(item, list) else [item])]
    problems = check(cases)
    if problems:
        raise ValueError('skill cases: ' + '; '.join(problems))
    return [case for case in cases if not only or case['id'] in only]


def check(cases):
    """What is wrong with the cases, as a list of short sentences: an unknown field, a skill that is not shipped, an oracle that does not exist, a repeated id."""
    shipped = set(load_skills(default_registry()))
    problems, seen = [], set()
    for case in cases:
        where = case.get('id', '?')
        if where in seen:
            problems.append(f'{where} is used twice')
        seen.add(where)
        problems += [f'{where}: unknown field {key}' for key in set(case) - KEYS]
        if not case.get('question') or case.get('user') not in ('demo', 'other') or case.get('lang') not in ('vi', 'en'):
            problems.append(f'{where}: needs a question, a user (demo or other) and a lang (vi or en)')
        expect = case.get('expect') or {}
        for part, keys in EXPECT.items():
            problems += [f'{where}: unknown field expect.{part}.{key}' for key in set(expect.get(part) or {}) - keys]
        problems += [f'{where}: unknown expect.{key}' for key in set(expect) - set(EXPECT)]
        wanted = [(expect.get('retrieval') or {}).get('skill'), case.get('command')]
        problems += [f'{where}: skill {code} is not shipped' for code in wanted if code and code not in shipped]
        action = expect.get('action') or {}
        if action and (action.get('kind') is None) == (action.get('none') is None):
            problems.append(f'{where}: expect.action needs a kind (a card is proposed) or none: true, one of the two')
        if action.get('kind') is not None and action['kind'] not in KINDS:
            problems.append(f'{where}: expect.action.kind {action["kind"]} is not one of {", ".join(KINDS)}')
        answer = expect.get('answer') or {}
        if 'lang' in answer and answer['lang'] not in ('vi', 'en'):
            problems.append(f'{where}: expect.answer.lang must be vi or en')
        for spec in [*(answer.get('numbers') or []), *(answer.get('not_numbers') or [])]:
            if spec.get('oracle') not in ORACLES:
                problems.append(f'{where}: no oracle {spec.get("oracle")}')
    return problems
