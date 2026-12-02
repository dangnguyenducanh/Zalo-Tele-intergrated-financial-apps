# Versioned prompts, skills and tools (docs/02 §2.13.4, docs/03 §3.7 `agentConfigVersions`, docs/04 §4.11 "POST /v1/config" and "60 s reload", docs/09 Part 4.3).
# The files in the repo are VERSION 0, "from code": a prompt file, a skill YAML, a tool in the registry. An admin saves a new version through POST /v1/config (Express never writes this
# collection) and makes an older one active again, or none (a reset to the files), through POST /v1/config/activate. Every 60 s the agent compares the set of active
# (kind, key, version) rows with the one it loaded and, when it differs, lays the active versions over the files: `prompts.use` for prompts, `deps.skills` and the registry's tools in
# place for skills and tools, and `sync` again so the stored rows follow and a skill whose embedded text changed is embedded again (by its hash). With no active row everything is the files.
# Nothing here prints a draft or a text: a log line holds `node=config` and an error class.
import logging
import re
import threading
import time
from dataclasses import replace

from pymongo.errors import DuplicateKeyError

from . import prompts
from . import skills as skill_files
from .sync import sync

log = logging.getLogger('uvicorn.error')
KINDS = ('prompt', 'skill', 'tool')
RELOAD_SECONDS = 60
TIMEOUT_RANGE = (100, 60_000)  # a tool's timeoutMs; read_receipt runs at 50,000
TOOL_FIELDS = ('enabled', 'timeoutMs')
RETRIES = 5


class ConfigInvalid(Exception):
    """A draft the check refused. `reason` names the field or placeholder and never repeats the draft; `field` is the field it is about when there is one."""

    def __init__(self, reason, field=None):
        super().__init__(reason)
        self.reason, self.field = reason, field


class NotFound(Exception):
    """No such prompt, skill or tool, or no such version of it."""


def public(row):
    """A row as the API answers it: ids and dates as text."""
    return {'kind': row['kind'], 'key': row['key'], 'version': row['version'], 'body': row['body'], 'active': row['active'], 'note': row.get('note'),
            'authorId': str(row['authorId']) if row.get('authorId') else None, 'createdAt': row['createdAt'].isoformat()}


class ConfigStore:
    def __init__(self, deps, clock=time.monotonic):
        self.deps, self.clock = deps, clock
        self.rows = deps.db['agentConfigVersions']
        self.base_skills = dict(deps.skills)  # the files, before any version is laid over them
        self.base_tools = dict(deps.registry.tools)
        self.loaded = None  # frozenset of the active (kind, key, version) the last reload saw
        self.versions = {}  # {(kind, key): version} that are really in use (a version that failed to load is not here)
        self.checked = None
        self.lock = threading.RLock()

    # ---- what exists, and what the files say (version 0) ----

    def keys(self, kind):
        return {'prompt': prompts.keys, 'skill': lambda: sorted(self.base_skills), 'tool': lambda: sorted(self.base_tools)}[kind]()

    def file_body(self, kind, key):
        if kind == 'prompt':
            return prompts.read_file(key)
        if kind == 'skill':
            return skill_files.editable(self.base_skills[key])
        tool = self.base_tools[key]
        return {'enabled': tool.enabled, 'timeoutMs': tool.timeout_ms}

    def version(self, kind, key):
        """The version in use: the active saved one, or 0 (the file). What a trace records."""
        return self.versions.get((kind, key), 0)

    def write_version_zero(self):
        """On start: the `version: 0` row of each prompt file, skill and tool, written, or replaced when its text changed (the row is unique per (kind, key, version)); never active.
        Express reads Mongo only, so this is how the pages show "from code"."""
        now = self.deps.now()
        self.retire_prompts()
        for kind in KINDS:
            for key in self.keys(kind):
                body = self.file_body(kind, key)
                found = self.rows.find_one({'kind': kind, 'key': key, 'version': 0}, {'body': 1})
                if found is not None and found['body'] == body:
                    continue
                self.rows.replace_one({'kind': kind, 'key': key, 'version': 0},
                                      {'kind': kind, 'key': key, 'version': 0, 'body': body, 'active': False, 'note': None, 'authorId': None, 'createdAt': now}, upsert=True)

    def retire_prompts(self):
        """T88 (docs/02 §2.14.1): the prompt keys of before (`generate_answer.vi`, `decide.en`, ...) have no file any more. Their rows, saved versions included, stay as history: inactive, marked
        `retired`, never loaded and never listed. Nothing is deleted, and a second start finds nothing left to change."""
        self.rows.update_many({'kind': 'prompt', 'key': {'$nin': list(prompts.keys())}, 'retired': {'$ne': True}}, {'$set': {'active': False, 'retired': True}})

    # ---- the check: the code that loads the files ----

    def active_body(self, kind, key):
        """The body in use now: the active saved version's, else the file's. A partial draft (an `enabled` toggle) is laid over it, so it keeps the edits already live."""
        row = self.rows.find_one({'kind': kind, 'key': key, 'active': True}, {'body': 1})
        return row['body'] if row else self.file_body(kind, key)

    def skill_in_use(self, key):
        base = self.base_skills[key]
        try:
            return skill_files.apply(base, self.active_body('skill', key), self.deps.registry)
        except (ValueError, KeyError, TypeError):  # a saved version that no longer loads: the draft starts from the file
            return base

    def check(self, kind, key, body):
        """The body a draft would be saved as, or ConfigInvalid / NotFound. Nothing is written."""
        if kind not in KINDS:
            raise ConfigInvalid('kind must be prompt, skill or tool')
        if key not in self.keys(kind):
            raise NotFound(key)
        if kind == 'prompt':
            try:
                return prompts.check(key, body)
            except prompts.PromptInvalid as bad:
                raise ConfigInvalid(str(bad), 'body') from None
        if kind == 'skill':
            try:
                return skill_files.editable(skill_files.apply(self.skill_in_use(key), body, self.deps.registry))
            except (ValueError, KeyError, TypeError) as bad:
                first = re.match(r'[A-Za-z]+(?:\.[A-Za-z]+)*', str(bad).split(': ', 1)[-1])  # every message starts with the field it is about (a path such as templates.vi.answer), after "skill so_du_vi: " when the loader wrote it
                raise ConfigInvalid(str(bad), first.group() if first and first.group().split('.')[0] in (*skill_files.EDITABLE, *skill_files.FIXED) else None) from None
        return self.check_tool(key, body)

    def check_tool(self, key, body):
        if not isinstance(body, dict):
            raise ConfigInvalid('a tool draft is an object with enabled and timeoutMs')
        for name in body:
            if name not in TOOL_FIELDS:
                raise ConfigInvalid(f'{name} cannot be edited: only enabled and timeoutMs can')
        merged = {**self.active_body('tool', key), **body}
        if type(merged['enabled']) is not bool:
            raise ConfigInvalid('enabled must be true or false', 'enabled')
        low, high = TIMEOUT_RANGE
        if type(merged['timeoutMs']) is not int or not low <= merged['timeoutMs'] <= high:
            raise ConfigInvalid(f'timeoutMs must be a whole number from {low} to {high:,} ms', 'timeoutMs')
        return {'enabled': merged['enabled'], 'timeoutMs': merged['timeoutMs']}

    # ---- save, roll back, reset ----

    def make_active(self, kind, key, version):
        """The one active row of (kind, key) becomes `version`. The unique partial index allows one active row, so the old one goes off first; if the new one cannot be turned on, the old
        one is put back (a failed save leaves the active version as it was). ponytail: two steps, so a reload that reads between them sees the file for a moment; a transaction when the cluster allows it."""
        match = {'kind': kind, 'key': key}
        for attempt in range(RETRIES):
            previous = self.rows.find_one({**match, 'active': True}, {'version': 1})
            self.rows.update_many({**match, 'active': True, 'version': {'$ne': version}}, {'$set': {'active': False}})
            try:
                self.rows.update_one({**match, 'version': version}, {'$set': {'active': True}})
                return
            except DuplicateKeyError:  # another admin's flip got in between: look again
                if attempt == RETRIES - 1:
                    raise
            except Exception:
                if previous is not None and previous['version'] != version:
                    self.rows.update_one({**match, 'version': previous['version']}, {'$set': {'active': True}})
                raise

    def save(self, kind, key, body, note, author_id):
        """Check the draft, write it as the next version of (kind, key) and make it the active one. → the row."""
        body = self.check(kind, key, body)
        with self.lock:
            for _ in range(RETRIES):
                top = self.rows.find_one({'kind': kind, 'key': key}, {'version': 1}, sort=[('version', -1)])
                row = {'kind': kind, 'key': key, 'version': (top['version'] if top else 0) + 1, 'body': body, 'active': False, 'note': note, 'authorId': author_id, 'createdAt': self.deps.now()}
                try:
                    self.rows.insert_one(row)  # inactive first: it cannot break the one-active rule
                    break
                except DuplicateKeyError:  # another save took this number
                    continue
            else:
                raise RuntimeError('no free version number')
            self.make_active(kind, key, row['version'])
        row['active'] = True
        return row

    def activate(self, kind, key, version, author_id=None):
        """Roll back to an older version, or reset to the files (version 0: no row is active). Only flips `active`; nothing is checked again and nothing is deleted. → {activeVersion}"""
        if kind not in KINDS or key not in self.keys(kind):
            raise NotFound(key)
        with self.lock:
            if version == 0:
                self.rows.update_many({'kind': kind, 'key': key, 'active': True}, {'$set': {'active': False}})
            elif self.rows.find_one({'kind': kind, 'key': key, 'version': version}, {'_id': 1}) is None:
                raise NotFound(f'{key} version {version}')
            else:
                self.make_active(kind, key, version)
        return {'activeVersion': version}

    # ---- going live ----

    def start(self):
        """When the service starts (after sync): the version-0 rows, and whatever is active already. A host that has not run `python -m agent.setup` or widened the role yet leaves this out,
        logged by class: the service then runs on the files, as before."""
        self.loaded = frozenset()
        self.checked = self.clock()
        try:
            self.write_version_zero()
            self.refresh()
        except Exception as failed:
            log.error('node=config error=%s', type(failed).__name__)

    def tick(self):
        """Called often, acts every 60 s: True when it reloaded. A database that does not answer keeps what is loaded."""
        now = self.clock()
        if self.checked is not None and now - self.checked < RELOAD_SECONDS:
            return False
        self.checked = now
        try:
            with self.lock:
                return self.refresh()
        except Exception as failed:
            log.error('node=config error=%s', type(failed).__name__)
            return False

    def refresh(self):
        """Read the active rows (kind, key, version: a few dozen, no body) and compare the set with the one loaded; when it differs, read them whole and load them. → whether it loaded."""
        wanted = frozenset((row['kind'], row['key'], row['version']) for row in self.rows.find({'active': True}, {'kind': 1, 'key': 1, 'version': 1}))
        if wanted == self.loaded:
            return False
        self.load(list(self.rows.find({'active': True})))
        self.loaded = wanted
        return True

    def load(self, active):
        """The active versions over the files. A version that no longer loads (a later code change made it invalid) is skipped, logged by class, and its file stays."""
        versions, overlay = {}, {}
        skills, tools = dict(self.base_skills), dict(self.base_tools)
        for row in active:
            kind, key, body = row['kind'], row['key'], row['body']
            try:
                if kind == 'prompt' and key in prompts.keys():
                    overlay[key] = (row['version'], prompts.check(key, body))
                elif kind == 'skill' and key in skills:
                    skills[key] = skill_files.apply(self.base_skills[key], body, self.deps.registry)
                elif kind == 'tool' and key in tools:
                    tool = self.check_tool_body(body)
                    tools[key] = replace(self.base_tools[key], enabled=tool['enabled'], timeout_ms=tool['timeoutMs'])
                else:
                    continue
                versions[(kind, key)] = row['version']
            except Exception as bad:
                log.error('node=config error=%s', type(bad).__name__)
        prompts.use(overlay)
        self.deps.skills.update(skills)  # in place: the graph and the routing hold this dict
        self.deps.registry.tools.update(tools)
        self.versions = versions
        sync(self.deps)  # the stored skill and tool rows follow, and a skill whose embedded text changed is embedded again

    @staticmethod
    def check_tool_body(body):
        """A saved tool body, checked the way a draft is (a version a later release made invalid is skipped)."""
        low, high = TIMEOUT_RANGE
        if not isinstance(body, dict) or type(body.get('enabled')) is not bool or type(body.get('timeoutMs')) is not int or not low <= body['timeoutMs'] <= high:
            raise ValueError('tool body')
        return body
