# The skills of the agent service (docs/02 §2.11.3 "Skills"): one YAML file each in this folder, read when the service
# starts. A file that is wrong stops the start, so a bad skill never reaches a user. sync.py copies them to `agentSkills`
# and routing.py ranks them for a question.
import re
import string
from dataclasses import dataclass, field
from pathlib import Path

import yaml

FOLDER = Path(__file__).parent
LANGUAGES = ('vi', 'en')
DEFAULT_PERIODS = ('month', 'week', 'day')
ENTITIES = ('category', 'wallet')


@dataclass(frozen=True)
class SkillTool:
    name: str
    ord: int
    preset: dict = field(default_factory=dict)  # fixed arguments: they win over anything the model says
    month_shift: int = 0  # months added to the month a tool is given: suggest_budgets in the monthly report looks at the month after the one reported


@dataclass(frozen=True)
class Skill:
    code: str
    label_vi: str
    label_en: str
    description: str
    examples: list
    triggers: list
    mode: str  # pipeline: the tools run in order with no model; agent: the model picks tools
    tools: list
    followups: list  # 2-3 chips, each {vi, en}; none for a skill that never answers a user (ghi_nho, T74)
    templates: dict  # {vi|en: {answer, sources, empty?, greeting?, advice?, which?, failed?, secret?, answer_both?, answer_income?}}: `empty` is the line of a skill that had nothing to run (a search with no text to find); `greeting` and `advice` the lines of tro_chuyen with the model off
    max_steps: int = 4
    enabled: bool = True
    version: int = 1
    pairs: list = field(default_factory=list)  # [{entity: category|wallet, phrases: [...]}]: a phrase plus a linked entity is decisive
    anchored: bool = False  # every trigger is a word of this skill alone ("ngân sách", "tổng kết tuần"): one found in the question picks the skill
    default_period: str = 'month'  # the period of a question that names none: month (this month, or the month the request asks for), week (this week) or day (today)
    searchable: bool = True  # False: run by name only (the cron, /tongket), never found by a free question (the evening digest)


MAX_TEXT = 2000  # characters: a description, a trigger, a template, a follow-up chip
MAX_LIST = 100  # items in the list of examples, triggers, pairs or phrases
MAX_STEPS = 8  # rounds of agent mode: the model is asked once a round, so this is also the time a turn can take


def text_of(value):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= MAX_TEXT


def text_list(value):
    return isinstance(value, list) and 0 < len(value) <= MAX_LIST and all(text_of(one) for one in value)


# The names a template may hold. The answer and sources templates are filled by `str.format` in graph.py (`generate_answer` and `agent_answer`), with exactly these keyword arguments: a name
# that is not here would raise KeyError on every question the skill answers, and a template with no {facts} would answer without the user's figures. A test keeps the two in step with graph.py.
ANSWER_FIELDS = ('period', 'facts', 'filter')  # the period in words, the lines of figures, the " · name, name" of linked categories and wallets
SOURCES_FIELDS = ('range',)  # the days the answer read
NAME = re.compile(r'[A-Za-z_]+')


def check_template(text, allowed, required=()):
    """Raise ValueError (the problem, never the text) unless `text` can be filled with `str.format(**allowed)`: braces that close, only plain names from `allowed` (no `{0}`, no `{}`, no
    attribute or index such as `{facts.__class__}`, no conversion `!r`, no format spec `:>10`), and every name of `required` there. `{{` and `}}` are literal braces."""
    try:
        parts = list(string.Formatter().parse(text))
    except ValueError:  # a "{" or a "}" that is not closed or doubled
        raise ValueError('has a { or } that does not close: write {{ or }} for a brace that is meant literally') from None
    used = []
    for _, name, spec, conversion in parts:
        if name is None:
            continue
        if spec or conversion:
            raise ValueError('has a placeholder with a conversion or a format spec; only plain {name} is allowed')
        if not NAME.fullmatch(name):
            raise ValueError('has a numbered, empty or attribute or index placeholder; only plain names are allowed')
        if name not in allowed:
            raise ValueError(f'has the placeholder {{{name}}}, which is not filled here; the names are {", ".join("{" + one + "}" for one in allowed)}')
        used.append(name)
    for name in required:
        if name not in used:
            raise ValueError(f'must hold {{{name}}}')


def read_skill(path, registry):
    return build_skill(yaml.safe_load(path.read_text(encoding='utf-8')), path.name, registry, path.stem)


def build_skill(raw, where, registry, code):
    """A Skill from the dict a skill YAML holds (the files, and an admin's draft laid over a file: docs/02 §2.13.4). `where` names the file in a message and `code` is the one
    it must have. Every message names a field and never repeats its text."""
    if not isinstance(raw, dict):
        raise ValueError(f'{where}: a skill is an object with fields')
    if raw.get('code') != code:
        raise ValueError(f'{where}: code must be the file name ({code})')
    if raw.get('mode') not in ('pipeline', 'agent'):
        raise ValueError(f'{where}: mode must be pipeline or agent')
    tools = [SkillTool(t['name'], t['ord'], t.get('preset') or {}, t.get('monthShift', 0)) for t in sorted(raw.get('tools') or [], key=lambda t: t['ord'])]
    for tool in tools:
        if type(tool.month_shift) is not int:
            raise ValueError(f'{where}: monthShift of {tool.name} must be a whole number')
        if tool.name not in registry.tools:
            raise ValueError(f'{where}: tool {tool.name} is not in the registry')
    chips = raw.get('followups') or []
    if not isinstance(chips, list) or len(chips) not in (0, 2, 3) or any(not isinstance(f, dict) or not text_of(f.get(lang)) for f in chips for lang in LANGUAGES):
        raise ValueError(f'{where}: followups must be 2-3 chips with a vi and an en text (or none: a skill that never answers a user)')
    templates = raw.get('templates')
    if not isinstance(templates, dict):
        raise ValueError(f'{where}: templates must have a vi and an en text')
    for lang in LANGUAGES:
        template = templates.get(lang)
        template = template if isinstance(template, dict) else {}
        if not text_of(template.get('answer')) or not text_of(template.get('sources')):
            raise ValueError(f'{where}: templates.{lang} needs an answer and a sources line')
        for part, allowed, required in (('answer', ANSWER_FIELDS, ('facts',)), ('sources', SOURCES_FIELDS, ())):
            try:
                check_template(template[part], allowed, required)
            except ValueError as problem:
                raise ValueError(f'{where}: templates.{lang}.{part} {problem}') from None
        for extra in ('empty', 'greeting', 'advice', 'which', 'failed', 'secret'):  # `greeting` and `advice` (T90, tro_chuyen): what a `direct` hit answers with the model off; `which` (de_xuat_thao_tac): several rows match; `failed` and `secret` (ghi_nho)
            if extra in template and not text_of(template[extra]):
                raise ValueError(f'{where}: templates.{lang}.{extra} must be a line of text')
        for variant in ('answer_both', 'answer_income'):  # top_khoan_chi (T106): the heading of a bound list of both flows or of income
            if variant in template:
                try:
                    check_template(template[variant], ANSWER_FIELDS, ('facts',))
                except ValueError as problem:
                    raise ValueError(f'{where}: templates.{lang}.{variant} {problem}') from None
    if not text_of(raw.get('labelVi')) or not text_of(raw.get('labelEn')) or not text_of(raw.get('description')):
        raise ValueError(f'{where}: labelVi, labelEn and description must be text')
    for key in ('examples', 'triggers'):
        if not raw.get(key):
            raise ValueError(f'{where}: {key} is missing')
        if not text_list(raw[key]):
            raise ValueError(f'{where}: {key} must be a list of texts')
    pairs = raw.get('pairs') or []
    if not isinstance(pairs, list) or len(pairs) > MAX_LIST:
        raise ValueError(f'{where}: pairs must be a list')
    for pair in pairs:
        if not isinstance(pair, dict) or pair.get('entity') not in ENTITIES or not text_list(pair.get('phrases')):
            raise ValueError(f'{where}: a pair needs an entity (category or wallet) and phrases')
    if not isinstance(raw.get('anchored', False), bool):
        raise ValueError(f'{where}: anchored must be true or false')
    if not isinstance(raw.get('searchable', True), bool):
        raise ValueError(f'{where}: searchable must be true or false')
    if not isinstance(raw.get('enabled', True), bool):
        raise ValueError(f'{where}: enabled must be true or false')
    steps = raw.get('maxSteps', 4)
    if type(steps) is not int or not 1 <= steps <= MAX_STEPS:
        raise ValueError(f'{where}: maxSteps must be a whole number from 1 to {MAX_STEPS}')
    if raw.get('defaultPeriod', 'month') not in DEFAULT_PERIODS:
        raise ValueError(f'{where}: defaultPeriod must be month, week or day')
    return Skill(
        code=raw['code'], label_vi=raw['labelVi'], label_en=raw['labelEn'], description=raw['description'], examples=raw['examples'],
        triggers=raw['triggers'], mode=raw['mode'], tools=tools, followups=chips, templates=templates,
        max_steps=steps, enabled=raw.get('enabled', True), version=raw.get('version', 1), pairs=pairs,
        anchored=raw.get('anchored', False), default_period=raw.get('defaultPeriod', 'month'), searchable=raw.get('searchable', True))


# ---- what an admin may change (docs/02 §2.13.4): `code`, `mode` and the tool list stay in the YAML ----

EDITABLE = ('enabled', 'description', 'examples', 'triggers', 'pairs', 'followups', 'templates', 'maxSteps')
FIXED = ('code', 'mode', 'tools')  # in a draft only when they are what the file has


def raw_of(skill):
    """The YAML dict of a Skill, as read_skill got it (every field)."""
    return {'code': skill.code, 'labelVi': skill.label_vi, 'labelEn': skill.label_en, 'description': skill.description, 'examples': skill.examples, 'triggers': skill.triggers,
            'mode': skill.mode, 'tools': [{'name': tool.name, 'ord': tool.ord, 'preset': tool.preset, 'monthShift': tool.month_shift} for tool in skill.tools],
            'followups': skill.followups, 'templates': skill.templates, 'maxSteps': skill.max_steps, 'enabled': skill.enabled, 'version': skill.version, 'pairs': skill.pairs,
            'anchored': skill.anchored, 'defaultPeriod': skill.default_period, 'searchable': skill.searchable}


def editable(skill):
    """The fields an admin may change, as a skill's version-0 row and an admin's draft hold them."""
    raw = raw_of(skill)
    return {key: raw[key] for key in EDITABLE}


def apply(skill, draft, registry):
    """`skill` with the fields of an admin's `draft` laid over it, checked by the same code that loads the files. The draft holds some or all of the editable fields (the others stay);
    `code`, `mode` and `tools` may be there only when they are the file's own. Raises ValueError with a message that names the field and never repeats its text."""
    if not isinstance(draft, dict):
        raise ValueError('a skill draft is an object with fields')
    base = raw_of(skill)
    for key in draft:
        if key in FIXED:
            if draft[key] != base[key]:
                raise ValueError(f'{key} cannot be changed here: code, mode and the tool list stay in the YAML')
        elif key not in EDITABLE:
            raise ValueError(f'{key} cannot be edited: only {", ".join(EDITABLE)} can')
    return build_skill({**base, **{key: value for key, value in draft.items() if key in EDITABLE}}, f'skill {skill.code}', registry, skill.code)


def load_skills(registry, folder=FOLDER):
    """{code: Skill} for every *.yaml in `folder`."""
    skills = (read_skill(path, registry) for path in sorted(folder.glob('*.yaml')))
    return {skill.code: skill for skill in skills}
