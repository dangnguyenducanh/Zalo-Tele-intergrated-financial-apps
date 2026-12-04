# The turn graph (docs/02 §2.11.3, docs/04 §4.11 "The graph"): one compiled LangGraph StateGraph that every
# POST /v1/turn runs through.
#
#   ingress → load_context ─┬─ chat ─→ detect_language → rewrite_question → recall_memory → find_skills ─┐
#                           ├─ schedule / event ───────────────────────────→ decide ←──┘ (a skill given: find_skills skipped)
#                           ├─ confirm ─→ act
#                           └─ blocked / declined / expired ─→ generate_answer
#      decide → act → generate_answer → guard_output → suggest_followups → save_turn      (agent mode: decide ⇄ act up to maxSteps rounds)
#
# `detect_language` (T88, docs/02 §2.14.1) names the language the turn answers in (`lang`): one small model call when the gate is open, else (or when it fails) the rules' reading of the
# words (routing.language_of), else the app's `language`; a confirm turn uses the
# `lang` of the card it confirms, a schedule or event turn `language`. Every template, chip, ask-back option and the model's wording of the turn is in `lang`.
# The model (T63, T66; Claude Haiku 5.5 since T91) is used in four places, and only when the gate is open (model_nodes.model_open): `rewrite_question` turns a follow-up into a
# question that stands alone, `decide` picks among the top 3 skills of a `choose`, and, when no skill fits (`none`), AGENT MODE runs the skill `hoi_tu_do`: `decide` and
# `act` go round at most `maxSteps` (4) times, the model picking one of the 6 closest read tools each round and our code building the arguments (agent_args), then
# `generate_answer` asks it to word the facts with [[factId]] placeholders and `guard_output` (guard.py) sends that wording only if it is clean; any failure, or a wording
# the guard refuses, sends the template answer built from the same facts (route `fallback`, guard `fail`). Anything else is rules and templates, and a `choose` that the
# model does not settle asks back with numbered options (askback.py). A bare 1-3 that answers an ask-back skips the search and goes straight to
# `decide` with what the option carries (routing.py ranks, lexicon.py links, sync.py embeds the skills at start). Every node: the state in, a
# partial state out, one log line with the turn id, node and time and nothing else.
# C3 (T68): a change request (routing.asks_to_change: a change verb or a budget statement, and no read marker) goes, with the gate open, to the skill de_xuat_thao_tac: the same decide ⇄ act rounds, the model reading
# transactions and then picking propose_action, which only inserts a pendingActions row; the reply is our own text and the response carries `action`. A confirm turn (Express ran the
# write after the user's tap) reads the new budgets back with no model and answers from a template, and a declined or expired card goes straight to its template.
# With the gate closed, or Haiku failing in the proposal skill, a change request gets one line instead: changes need the AI model, do it on the Budgets or Transactions page (BUG-056).
# Events (T74): `trigger: event` carries an `event` ({kind: category_tap, word, categoryId}, schemas.CategoryTap): it names no question, so it goes load_context → decide, where the one skill that
# handles it, `ghi_nho`, plans its tool (`remember`) from the event instead of from a question; the reply has no text, it is never capped and never counts against the question cap.
import logging
import time
from dataclasses import dataclass, field
from datetime import timezone
from itertools import zip_longest
from typing import Any, Callable, TypedDict

from bson import ObjectId
from langgraph.graph import END, START, StateGraph
from pymongo.errors import DuplicateKeyError

from . import askback, digest, followup, guard, lexicon, model_input, model_nodes, routing, texts
from .llm import HaikuTurn
from .trace import attach, result_summary
from .routing import cosine
from .tools.period import VN, count_in, day_period, default_period, find_period, meaning, period_in, unit_of, week_period, words_of
from .tools import list_transactions
from .tools.registry import MAX_LIMIT, ToolContext
from .tools.scope import MAX_TIME_MS, add_months

log = logging.getLogger('uvicorn.error')  # the container log (see app.py): ids, node names, times and error classes only
CAPS = {'web': 30, 'telegram': 20, 'zalo': 10, 'whatsapp': 5}  # chat questions per user per Vietnam day (docs/02 §2.11.4)
BUDGET_SECONDS = {'web': 40}  # the time a turn has: 40 s on the web, 25 s in chat
HISTORY = 6  # the turns of this thread that load_context carries (short-term memory)
MEMORY_COSINE = 0.6  # a memory row this close to the question is recalled (docs/02 §2.11.3 `recall_memory`)
MEMORY_LIMIT = 5
ACCEPTS = {'category': 'categoryIds', 'wallet': 'walletIds'}  # the tool argument that carries each kind of linked entity
AGENT_SKILL = 'hoi_tu_do'  # the skill of agent mode: where a question no skill fits goes while the model gate is open
SMALL_TALK = model_nodes.SMALL_TALK  # T90: greetings, "who are you", advice and anything that is not about the user's data; found by its own words, or chosen by `decide` for a `none`
PROPOSE_SKILL = 'de_xuat_thao_tac'  # C3: where a question with a change verb goes while the gate is open; it can only propose
EVENT_SKILL = 'ghi_nho'  # T74: the skill of an A7 tap event; no search finds it, only an event or a request to remember (BUG-063, `remembering`) runs it
BARE_SKILL = 'chi_theo_danh_muc'  # the skill a category and a period alone ("ăn uống tháng này") ask: that category's total over the period
BOUND_SKILL = 'top_khoan_chi'  # BUG-061: where a question with an amount bound ("các khoản chi trên 500k") goes when no skill's own words found it: the rows past the bound, biggest first
# BUG-062: the words of a delete request that are not the row's own (the verb aside: the skill's triggers): what is left ("grab") is looked up in the note and the merchant, any category.
LOOKUP_STOP = ['khoản', 'giao dịch', 'transaction', 'transactions', 'expense', 'expenses', 'income', 'entry', 'chi', 'thu', 'cái', 'món', 'the', 'my', 'of', 'from', 'for', 'on', 'in',
               'của', 'tôi', 'mình', 'em', 'giúp', 'giùm', 'dùm', 'hộ', 'nhé', 'nha', 'please', 'bạn', 'hãy', 'làm ơn', 'can', 'could', 'you', 'remove', 'one', 'that',
               'cuối cùng', 'gần nhất', 'mới nhất', 'latest', 'last', 'most recent', 'newest', 'recent', 'today', 'yesterday', 'this week', 'last week', 'this month', 'last month']  # English days: period.py reads them elsewhere
WITHHELD = '[withheld: a request to remember a password or a secret code]'  # what the turn's row, its trace and every later node see instead of such a message (S4)
BOUND_TOOLS = ('query_transactions', 'list_transactions')  # the read tools of agent mode that take an amount bound
ASKS = 2  # the model's asks to rewrite one follow-up (the second only when the first answer is no use)
TYPED = ('get_category_totals', 'list_transactions')  # the tools whose `type` the model's choice of flow sets (the others keep their own default: both flows)


class Duplicate(Exception):
    """The same requestId for this user arrived twice: the answer to the first one stands (409 DUPLICATE)."""


class ScheduledTurnFailed(Exception):
    """A scheduled turn could not run its skill (a tool failed, or the skill is unknown): the turn ends as a 500 and leaves no row, so Express skips this user's
    message this run instead of sending a help text or a "try again" line nobody asked for."""


class TurnState(TypedDict, total=False):
    turnId: str  # the id the log lines carry
    userId: ObjectId  # only ever from the request
    channel: str
    threadKey: str
    requestId: str
    trigger: str
    text: str | None  # the question as sent; ingress replaces it with the cleaned one
    actionId: ObjectId | None
    skill: str | None  # a command's skill, or the skill a scheduled message names
    language: str  # the app's language: the request's `language`, the fallback of the reply language
    lang: str  # the language this turn answers in (docs/02 §2.14.1): detect_language's, the card's for a confirm, else `language`
    today: Any  # the Vietnam date
    month: str | None
    allowLlm: bool
    haiku: Any  # llm.HaikuTurn: the model this request asks (None inside: no key), and which model answered last
    provider: str | None  # anthropic: of the model that answered
    event: dict | None  # a `trigger: event` turn's event: {kind, word, categoryId}
    deadline: float  # time.monotonic() value
    command: bool  # a chat turn with a skill given: it does not count against the daily limit
    blocked: str | None  # capped | too_long | empty
    user: dict | None
    categories: list
    wallets: list
    history: list
    pendingAction: dict | None
    standalone: str | None
    period: Any
    periodNamed: bool  # the words named the period (else it is the default month)
    count: int | None  # the N of "top N" or "N khoản" in the question
    entities: list  # the user's own categories and wallets the words named: {kind, id, name, type?}
    ties: list  # words that name more than one row: {phrase, entities}; linked to none
    reply: dict | None  # a bare 1-3 that answers an ask-back: {kind: run|expired|invalid, ...}
    queryVector: list | None  # the question's embedding, made once (recall_memory), used by find_skills
    embedMs: int | None  # the time that embedding took, for the trace
    memories: list
    candidates: list
    retrieval: str  # direct | choose | none
    skillCode: str | None
    askBack: dict | None  # {question, options, expiresAt}: stored on the turn's row for Express and for a reply
    filters: list  # the linked entities the skill's tools took
    skipped: list  # conditions of the question the skill could not use, in words
    plan: list
    toolCalls: list
    facts: list
    results: dict  # {tool name: the data it returned}: what digest.py judges the evening digest by (not stored: the facts and the tool calls are)
    answer: str
    sources: list
    action: dict | None
    card: dict | None
    followups: list
    route: str  # rules | agent (the model chose the skill or rewrote the question) | capped
    model: str | None  # the served name, when a model call answered
    promptTokens: int
    completionTokens: int
    rewritten: bool  # the question the rules read is the model's rewrite of a follow-up, not the user's own words
    agent: bool  # agent mode (T66): retrieval said none, the gate was open and the skill hoi_tu_do is on
    withheld: bool  # T106 (S4): a request to remember a password or a secret code: its words were replaced at ingress (WITHHELD), nothing is stored, the reply says why
    changeNeedsModel: bool  # BUG-056: the words ask for a change and the model cannot make the proposal (the gate is closed, or Haiku failed): the reply says so and names the page
    round: int  # the decide-act rounds of agent mode done so far
    maxRounds: int  # the skill's max_steps
    done: bool  # the model said the facts are enough (a repeat of a tool already run counts): only then is it asked to word them
    wording: str | None  # the model's wording of the facts, with [[factId]] placeholders, until guard_output has checked it
    guard: str
    steps: list
    timingsMs: list
    trace: Any  # the request's trace (trace.py): the spans traced() adds, the model calls and notes of the node that runs; None in a test that builds no trace


@dataclass
class Deps:
    """What the nodes use: the database, the skills and tools, the clock and (from T46 and T63) the embedder and the model (Haiku; None: no model, the rules answer)."""
    db: Any
    skills: dict
    registry: Any
    now: Callable
    embedder: Any = None
    haiku: Any = None  # llm.HaikuModel, the only model; None: no key, so the rules answer (docs/02 §2.15)
    usage: Any = None  # usage.Usage: this month's Haiku spend
    vectors: dict = field(default_factory=dict)  # {skill code: embedding}, filled by sync.py when the service starts
    tool_vectors: dict = field(default_factory=dict)  # {tool name: embedding}, the same: agent mode offers the tools closest to the question


def new_state(request, turn_id, deps, started=None, trace=None):
    """The first state of a turn, from a TurnRequest. `started` is when the request arrived (its time budget runs from there). `trace` is the request's trace (trace.py)."""
    started = started if started is not None else time.monotonic()
    return TurnState(
        turnId=turn_id, userId=ObjectId(request.userId), channel=request.channel, threadKey=request.threadKey, requestId=request.requestId,
        trigger=request.trigger, text=request.text, actionId=ObjectId(request.actionId) if request.actionId else None, skill=request.skill or (EVENT_SKILL if request.event else None),
        language=request.language, lang=request.language, today=request.today, month=request.month, allowLlm=request.allowLlm, haiku=HaikuTurn(deps.haiku, trace), provider=None,
        event=request.event.model_dump() if request.event else None,
        deadline=started + BUDGET_SECONDS.get(request.channel, 25), command=False, blocked=None, user=None, categories=[], wallets=[],
        history=[], pendingAction=None, standalone=None, period=None, periodNamed=False, count=None, entities=[], ties=[], reply=None, queryVector=None,
        memories=[], candidates=[], retrieval='none', skillCode=None, askBack=None, filters=[], skipped=[], plan=[], toolCalls=[], facts=[], results={}, answer='', sources=[], action=None, card=None, followups=[], route='rules',
        model=None, promptTokens=0, completionTokens=0, rewritten=False, agent=False, withheld=False, changeNeedsModel=False, round=0, maxRounds=0, done=False, wording=None, guard='pass', steps=[], timingsMs=[], trace=trace)


# ---- helpers ----

def clean_text(text):
    """NFC, control characters out (a tab or newline becomes a space), runs of spaces folded; None when nothing is left."""
    return model_input.clean(text) or None


def day_start(now):
    """00:00 today, Vietnam time, as an aware UTC datetime."""
    local = now.astimezone(VN)
    return local.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


def pipeline_skills(deps, asked=False):
    """The skills this turn may run: enabled, and pipeline ones (the agent-mode skill is reached by `none` alone: agent_skill). `asked`: only those a free question may
    find; the evening digest is run by name (the cron, /tongket) and no question lands on it."""
    return {code: skill for code, skill in deps.skills.items() if skill.enabled and skill.mode == 'pipeline' and (skill.searchable or not asked)}


def ranked_skills(deps):
    """The skills a free question may find (T90): enabled and searchable, pipeline or agent mode. Today that is the pipeline ones and tro_chuyen; hoi_tu_do and the proposal skill are `searchable: false`
    (a `none` and a change verb send a turn there), and the evening digest is run by name."""
    return {code: skill for code, skill in deps.skills.items() if skill.enabled and skill.searchable and skill.mode in ('pipeline', 'agent')}


def agent_skill(deps, code=AGENT_SKILL):
    """The skill of agent mode (`code`: hoi_tu_do, or the proposal skill) when it is there and on, else None (then a question no skill fits gets the help text, as in Stage R)."""
    skill = deps.skills.get(code)
    return skill if skill and skill.enabled and skill.mode == 'agent' else None


def takes_bound(skill, deps):
    """True when a tool of the skill takes an amount bound (list_transactions, search_transactions, query_transactions)."""
    return any('minAmount' in deps.registry.tools[tool.name].args.model_fields for tool in skill.tools)


def remembering(state, deps):
    """BUG-063: a chat question (no command) whose words ask to remember something ("nhớ giúp tôi là …", routing.asks_to_remember), with the memory skill on: `ghi_nho` keeps it."""
    return state['trigger'] == 'chat' and not state['skill'] and EVENT_SKILL in pipeline_skills(deps) and (state.get('withheld') or routing.asks_to_remember(state['text'] or ''))


def followable(deps):
    """The skills a follow-up may carry: those a free question finds whose tools take no text of the user's. A search keeps the user's own words, which a
    rewrite could change."""
    return {code: skill for code, skill in pipeline_skills(deps, asked=True).items()
            if not any('text' in deps.registry.tools[tool.name].args.model_fields for tool in skill.tools)}


# ---- nodes ----

def ingress(state, deps):
    """Input guard (docs/02 §2.11.3): clean the text, insert the turn's row (unique per user and requestId: a repeat is a
    duplicate), then check the length and the daily cap. The row goes in first, so a double click runs once."""
    text = clean_text(state['text']) if state['trigger'] == 'chat' else None
    command = state['trigger'] == 'chat' and bool(state['skill'])
    too_long = text is not None and len(text) > texts.MAX_TEXT
    withheld = {}
    if text is not None and not too_long and not command and routing.asks_to_remember(text) and routing.holds_secret(text):  # S4: a password is never kept, logged or traced
        withheld = {'withheld': True, 'lang': routing.language_of(text) or state['language']}
        text = state['text'] = WITHHELD  # this node's own copy of the state is what its span shows (traced): the trace keeps the note, not the words
        if state.get('trace') is not None and isinstance(state['trace'].request, dict):
            state['trace'].request['text'] = WITHHELD
    now = deps.now()
    row = {'userId': state['userId'], 'channel': state['channel'], 'threadKey': state['threadKey'], 'requestId': state['requestId'],
           'trigger': state['trigger'], 'command': command, 'question': None if too_long else text, 'standalone': None, 'skill': None,
           'retrieval': 'none', 'toolCalls': [], 'facts': [], 'sources': [], 'followups': [], 'card': None, 'askBack': None, 'actionId': state['actionId'],
           'answer': None, 'route': None, 'guard': None, 'model': None, 'provider': None, 'lang': None, 'promptTokens': 0, 'completionTokens': 0, 'steps': [],
           'timingsMs': [], 'clearedAt': None, 'createdAt': now}
    try:
        deps.db['agentTurns'].insert_one(row)
    except DuplicateKeyError:
        raise Duplicate from None
    blocked = None
    if state['trigger'] == 'chat' and not command:
        # The row above counts itself, so over the cap means more than the cap. Commands never count and are never blocked (D16).
        used = deps.db['agentTurns'].count_documents(
            {'userId': state['userId'], 'channel': state['channel'], 'trigger': 'chat', 'command': {'$ne': True}, 'createdAt': {'$gte': day_start(now)}},
            maxTimeMS=MAX_TIME_MS)
        # ponytail: two turns racing at cap-1 can both pass, because count and insert are not one step; fine for a rate guard
        blocked = 'capped' if used > CAPS[state['channel']] else 'too_long' if too_long else 'empty' if text is None else None
    elif too_long:
        blocked = 'too_long'
    return {'text': None if too_long else text, 'command': command, 'blocked': blocked} | withheld


def load_context(state, deps):
    """The user (only through the usersForAgent view: D15), their categories and wallets, this thread's last turns and the
    pending action a confirm points at. Every query has the user's id and a time limit."""
    uid, db = state['userId'], deps.db
    user = db['usersForAgent'].find_one({'_id': uid}, {'language': 1, 'assistantOn': 1}, max_time_ms=MAX_TIME_MS) or {}
    categories = list(db['categories'].find({'userId': uid, 'deletedAt': None}, {'type': 1, 'name': 1, 'names': 1, 'keywords': 1}, max_time_ms=MAX_TIME_MS))
    wallets = list(db['wallets'].find({'userId': uid, 'deletedAt': None}, {'name': 1, 'type': 1, 'aliases': 1}, max_time_ms=MAX_TIME_MS))
    thread = {'userId': uid, 'channel': state['channel'], 'threadKey': state['threadKey'], 'clearedAt': None,
              'requestId': {'$ne': state['requestId']}, 'answer': {'$ne': None}}
    recent = db['agentTurns'].find(thread, {'question': 1, 'standalone': 1, 'answer': 1, 'skill': 1, 'trigger': 1, 'toolCalls': 1, 'createdAt': 1},
                                  max_time_ms=MAX_TIME_MS).sort('createdAt', -1).limit(HISTORY)
    pending = None
    if state['trigger'] == 'confirm' and state['actionId']:
        pending = db['pendingActions'].find_one({'_id': state['actionId'], 'userId': uid}, {'status': 1, 'summary': 1, 'kind': 1, 'args': 1, 'lang': 1}, max_time_ms=MAX_TIME_MS)
    lang = (pending or {}).get('lang') if state['trigger'] == 'confirm' else None  # a confirm answers in the language of the turn that made the card (a card from before the field: `language`)
    return {'user': {'language': user.get('language', state['language']), 'assistantOn': user.get('assistantOn', True)},
            'categories': categories, 'wallets': wallets, 'history': list(recent)[::-1], 'pendingAction': pending, 'lang': lang if lang in ('vi', 'en') else state['language']}


def read_words(text, state, deps):
    """What the rules read in a question: the period its words name (`named`, or None) and the period it is about (`period`: the named one, else this month or the month the
    request names), the user's categories and wallets its words name and the words that name more than one row."""
    named = period_in(text, state['today'])
    entities, ties = lexicon.link(lexicon.without_anchors(find_period(words_of(text)).rest, ranked_skills(deps)), state['categories'], state['wallets'], state['lang'])
    return {'named': named, 'period': named or default_period(state['today'], state['month']), 'entities': entities, 'ties': ties}


def detect_language(state, deps):
    """The language this turn answers in (docs/02 §2.14.1). A chat turn that is a question gets one small model call when the gate is open (model_nodes.detect): `vi` or `en`, with
    the app's language handed back for a message too short to tell. A closed gate and a failed or odd answer use the rules' reading of the words (routing.language_of, BUG-054), and the app's
    language (`language`) when the words are too few to tell; a command (it names its skill: nothing to read) uses `language`. A schedule, an event and a confirm turn never come here. The
    language only changes what the assistant writes: Express's own replies keep the user's setting."""
    if state['withheld']:  # ingress read the language of the words it withheld
        return {}
    if state['skill'] or state['text'] is None or askback.DIGIT.fullmatch(state['text']):  # a bare 1-3 (an ask-back's answer) is too short to tell: no call
        return {'lang': state['language']}
    read = routing.language_of(state['text']) or state['language']
    if not model_nodes.model_open(state, deps):
        return {'lang': read}
    return {'lang': model_nodes.detect(state, deps) or read}  # the call is in the trace; the row's `model` and tokens are those of the nodes that shape the answer


def rewrite_question(state, deps):
    """The question as the rules read it: the period its words name (else this month, or the month the request names) and
    the user's own categories and wallets its words name. A bare 1-3 that answers this thread's ask-back is read as that
    option instead, unless the turn is a command (it names its skill, so its text is never a reply). A follow-up ("còn tuần trước?")
    is the one thing the model is asked here, and only when the text starts like one, the thread's last answer can be followed
    (followup.carried: the same user, thread and skill, categories and wallets that still exist, within 10 minutes) and the gate is open; the model
    writes a question that stands alone and the rules then read that question exactly as they read any other."""
    reply = None if state['skill'] else askback.read_reply(state, deps)
    if reply and reply['kind'] == 'run':
        return {'standalone': reply['question'], 'period': reply['period'], 'periodNamed': reply['named'], 'entities': reply['entities'],
                'skillCode': reply['skill'], 'retrieval': 'direct', 'reply': reply, 'count': count_in(reply['question'])}
    text, used = state['text'], {}
    carried = followup.carried(state, deps, followable(deps)) if not state['skill'] and followup.is_follow_up(text) else None
    if carried and model_nodes.model_open(state, deps):
        typed = read_words(text, state, deps)
        tokens = None
        for attempt in range(ASKS):  # the second ask is another try: the first one gave the same question, or one that lost what the user named
            question, spent = model_nodes.rewrite(state, deps, carried)
            if spent is None:  # the model failed: it is not asked again
                break
            tokens = [a + b for a, b in zip(tokens or (0, 0), spent)]
            if question and question != text and followup.kept(typed, read_words(question, state, deps), carried['period']):
                used |= {'rewritten': True, 'route': 'agent'}
                text = question
                break
        if tokens:  # the model ran: its tokens are counted whether or not its words are used
            used |= model_nodes.who(state) | {'promptTokens': state['promptTokens'] + tokens[0], 'completionTokens': state['completionTokens'] + tokens[1]}
    read = read_words(text, state, deps)
    return {'standalone': text, 'period': read['period'], 'periodNamed': read['named'] is not None, 'count': count_in(text), 'entities': read['entities'], 'ties': read['ties'],
            'reply': reply} | used


def recall_memory(state, deps):
    """Embeds the question once and reads the user's long-term memory rows close to it (cosine >= 0.6, at most 5, and their
    `lastUsedAt` is set). The vector stays in the state for find_skills. A command or an ask-back reply has no search, so
    it embeds nothing. If the embedder fails the rules still answer: find_skills then ranks by words alone.
    The trace keeps each memory it matched with its cosine (docs/02 §2.13.2) and how long the embedding took."""
    if state['skill'] or state['reply'] or not state['standalone'] or deps.embedder is None:
        return {'memories': [], 'queryVector': None}
    embedding = time.perf_counter()
    try:
        vector = deps.embedder.encode([state['standalone']])[0]
    except Exception as exc:  # the class only: the message may hold the user's text
        log.error('request=%s node=recall_memory error=%s', state['turnId'], type(exc).__name__)
        return {'memories': [], 'queryVector': None}
    embed_ms = round((time.perf_counter() - embedding) * 1000)
    rows = deps.db['agentMemory'].find({'userId': state['userId']}, {'text': 1, 'embedding': 1}, max_time_ms=MAX_TIME_MS)  # at most 200 a user
    close = sorted(((cosine(vector, row['embedding']), row) for row in rows if row.get('embedding')), key=lambda pair: -pair[0])
    close = [(score, row) for score, row in close if score >= MEMORY_COSINE][:MEMORY_LIMIT]
    if close:
        deps.db['agentMemory'].update_many({'userId': state['userId'], '_id': {'$in': [row['_id'] for _, row in close]}}, {'$set': {'lastUsedAt': deps.now()}})
    attach(state, retrieval={'kind': 'memory', 'memories': [{'text': row['text'], 'cosine': round(score, 3)} for score, row in close]})
    return {'queryVector': vector, 'memories': [{'text': row['text'], 'score': round(score, 3)} for score, row in close], 'embedMs': embed_ms}


def bare_category(state):
    """True when the question is nothing but one or more of the user's own categories and a period they named ("ăn uống tháng này"): no verb, no other word."""
    rest = find_period(words_of(state['standalone'] or '')).rest
    return state['periodNamed'] and any(entity['kind'] == 'category' for entity in state['entities']) and lexicon.only_names(rest, state['categories'], state['wallets'], state['lang'])


def find_skills(state, deps):
    """The hybrid search of routing.py over the enabled pipeline skills: the top 3 with scores, and `direct`, `choose` or `none`. A `none` goes to agent mode (the skill
    hoi_tu_do) when the model gate is open (model_open: a closed gate never touches the model), else to the help text. The row keeps `none`.
    A change request (routing.asks_to_change: a change verb as in "đặt ngân sách đi lại 600k", or a budget statement naming a category and an amount as in "ngân sách ăn uống là 3tr", and
    no read marker such as "bao nhiêu" or "how much") goes to the proposal skill instead, whatever the search found, when the gate is open; with it shut no skill runs and the reply is
    the line that changes need the AI model (`changeNeedsModel`, BUG-056). A question that only mentions a verb ("tháng này đặt đồ ăn hết bao nhiêu") is answered by its read skill in
    both modes (T102). The row keeps what the search said. The words only route: whether a card is shown is Express's check (decision D27).
    T106: a request to remember ("nhớ giúp tôi là …") is `direct` for ghi_nho in both modes (BUG-063), and a question with an amount bound ("trên 500k") that no skill's own words found is
    `direct` for top_khoan_chi (BUG-061).
    The trace keeps the scores of every skill that scored and the decision with its reason, what followed, and the time of the embedding and of the ranking (docs/02 §2.13.2);
    none of it takes part in the decision."""
    skills = ranked_skills(deps)
    started = time.perf_counter()
    ranked = routing.ranking(state['standalone'] or '', state['entities'], skills, deps.vectors, state['queryVector'], state['lang'])
    rank_ms = round((time.perf_counter() - started) * 1000)
    retrieval, candidates, reason, rows = ranked.retrieval, ranked.candidates, ranked.reason, ranked.skills
    if retrieval == 'choose' and any(skills[one['code']].mode != 'pipeline' for one in candidates):  # an ask-back and the model's pick of the top 3 are for the skills that run by rules: small talk is not one of them
        candidates = [one for one in candidates if skills[one['code']].mode == 'pipeline']
        retrieval, reason = ('choose', reason) if candidates else ('none', 'no match')
    if retrieval == 'none' and BARE_SKILL in skills and bare_category(state):  # no skill matched, and the words are only a category and a period: its total, with no model
        retrieval, candidates, reason, rows = 'direct', [{'code': BARE_SKILL, 'score': 1.0}], 'bare category + period', chosen_row(rows, BARE_SKILL, skills, state['lang'])
    changing = routing.asks_to_change(state['text'], state['entities'])
    if not changing and remembering(state, deps):  # BUG-063: "nhớ giúp tôi là …" is kept by the memory skill in both modes, whatever the search found
        rows = chosen_row(rows, EVENT_SKILL, deps.skills, state['lang'])
        attach(state, retrieval={'kind': 'skills', 'skills': rows, 'decision': {'retrieval': 'direct', 'reason': 'memory verb → ghi_nho', 'followed': 'rules answered',
                                                                               'embedMs': state.get('embedMs'), 'rankMs': rank_ms}})
        return {'candidates': [{'code': EVENT_SKILL, 'score': 1.0}], 'retrieval': 'direct', 'skillCode': EVENT_SKILL, 'agent': False, 'maxRounds': 0}
    question = state['standalone'] or ''
    bounded, figures = not changing and any(routing.amount_bounds(question)), routing.reads_figures(question)
    if bounded and figures and agent_skill(deps) is not None and model_nodes.model_open(state, deps):  # S5: a sum or a count past a bound, with the model: the typed query takes the bound
        attach(state, retrieval={'kind': 'skills', 'skills': rows, 'decision': {'retrieval': retrieval, 'reason': 'amount bound + figures → hoi_tu_do', 'followed': 'agent mode',
                                                                               'embedMs': state.get('embedMs'), 'rankMs': rank_ms}})
        return {'candidates': candidates, 'retrieval': retrieval, 'skillCode': AGENT_SKILL, 'agent': True, 'maxRounds': deps.skills[AGENT_SKILL].max_steps}
    unbound = retrieval != 'direct' or (not figures and not takes_bound(skills[candidates[0]['code']], deps))  # nothing found it, or a list question found a skill that cannot use the bound
    if bounded and unbound and BOUND_SKILL in skills:  # BUG-061: "giao dịch lớn hơn 1 triệu": the rows past the bound, biggest first, of the flow the words name
        retrieval, candidates, reason, rows = 'direct', [{'code': BOUND_SKILL, 'score': 1.0}], 'amount bound', chosen_row(rows, BOUND_SKILL, skills, state['lang'])
    if changing and not model_nodes.model_open(state, deps):  # BUG-056: a change request with the model off: one line says what to do instead (a question that only mentions "đặt" or "set" is read by the rules)
        attach(state, retrieval={'kind': 'skills', 'skills': rows, 'decision': {'retrieval': retrieval, 'reason': 'change verb, model off', 'followed': 'change needs the model',
                                                                               'embedMs': state.get('embedMs'), 'rankMs': rank_ms}})
        return {'candidates': candidates, 'retrieval': retrieval, 'skillCode': None, 'agent': False, 'maxRounds': 0, 'changeNeedsModel': True}
    proposing = agent_skill(deps, PROPOSE_SKILL) is not None and changing and model_nodes.model_open(state, deps)
    direct = candidates[0]['code'] if retrieval == 'direct' else None
    offered = [code for code in (AGENT_SKILL, SMALL_TALK) if agent_skill(deps, code)] if retrieval == 'none' else []  # a `none` is answered by hoi_tu_do or tro_chuyen, whichever are on
    small = direct is not None and skills[direct].mode == 'agent'  # a skill of agent mode found by its own words (tro_chuyen): the model words it, or its templates do
    agent = proposing or ((bool(offered) or small) and model_nodes.model_open(state, deps))
    code = PROPOSE_SKILL if proposing else direct if retrieval == 'direct' else offered[0] if agent and len(offered) == 1 else None  # two on: `decide` chooses (None until then)
    if proposing:
        reason, followed = 'change verb → de_xuat_thao_tac', 'proposal skill'
    elif retrieval == 'none':
        reason, followed = (('no match → agent mode', 'agent mode') if len(offered) == 1 else ('no match → hoi_tu_do or tro_chuyen', 'agent mode, the model chooses')) if agent else ('no match → help text', 'help text')
    elif small:
        followed = 'small talk, the model words it' if agent else 'small talk, templates'
    else:
        followed = 'rules answered' if retrieval == 'direct' else 'model picks, else ask-back'
    attach(state, retrieval={'kind': 'skills', 'skills': rows, 'decision': {'retrieval': retrieval, 'reason': reason, 'followed': followed, 'embedMs': state.get('embedMs'), 'rankMs': rank_ms}})
    return {'candidates': candidates, 'retrieval': retrieval, 'skillCode': code, 'agent': agent, 'maxRounds': deps.skills[code].max_steps if agent and code else 0}


def chosen_row(rows, code, skills, language):
    """The rows of a search that found nothing, with `code` chosen by the bare-category rule: its row (made when the search gave it none) first and selected."""
    own = next((row for row in rows if row['code'] == code), None) or {
        'code': code, 'label': skills[code].label_vi if language == 'vi' else skills[code].label_en, 'cosine': None, 'cosineRank': None, 'words': [], 'decisive': False, 'wordRank': None, 'score': 1.0}
    chosen = {**own, 'score': 1.0, 'selected': True, 'why': None}
    return [{**chosen, 'rank': 1}, *({**row, 'rank': place} for place, row in enumerate((row for row in rows if row['code'] != code), 2))]


def plan_skill(skill, state, deps):
    """(plan, used, skipped, period): the skill's tool calls with the arguments each tool takes (its period and the unit period.py knows it by, the month,
    the count of a "top N", the linked categories and wallets), the linked entities some tool took, the conditions of the question no tool can use, in
    words (a linked entity, a named period, words that name two rows, a count over the limit, an amount bound: said in the answer, never dropped silently), and the period
    the answer is about (a month-only skill answers for a month, so a named week gives way to the month asked for, or this one). An amount bound ("trên 500k", BUG-061) goes to a tool
    that takes one, with every row past it (20) unless a count is named; the memory skill (`fact`, BUG-063) is given what the user asked to keep and reads no condition."""
    takes = [set(deps.registry.tools[tool.name].args.model_fields) for tool in skill.tools]
    uses = lambda argument: any(argument in fields for fields in takes)
    language, period, today = state['lang'], state['period'], state['today']
    searching = uses('text') or uses('fact')  # a search skill: the words of the question are the text to find, so a word that names a category or a wallet is part of it, not a condition (the memory skill too)
    question = state['standalone'] or state['text'] or ''
    search = lexicon.search_text(routing.without_bounds(question), skill.triggers) if uses('text') and not state['rewritten'] else None  # the model's words are never a search; a bound is no text (B3)
    used = [entity for entity in state['entities'] if uses(ACCEPTS[entity['kind']])]
    skipped = [] if searching else [texts.entity_label(entity, language) for entity in state['entities'] if entity not in used]
    skipped += [] if searching else [texts.tie_label(tie['entities'], language) for tie in state['ties']]
    if state['periodNamed'] and not (uses('start') or uses('fact') or (uses('month') and period.unit == 'month')):
        skipped.append(texts.describe(period, language))
        period = default_period(today, state['month']) if uses('month') else period
    if state['count'] and state['count'] > MAX_LIMIT and uses('limit'):
        skipped.append(texts.capped_count(state['count'], MAX_LIMIT, language))
    low, high = (None, None) if uses('fact') else routing.amount_bounds(question)
    if (low or high) and not uses('minAmount'):
        skipped.append(list_transactions.bounds_text(low, high, language))
    fact = routing.memory_text(state['text'] or '') if uses('fact') and not state['withheld'] else None  # remember cuts a long one at a word and says so
    if (uses('text') and not search) or (uses('fact') and not fact):
        return [], used, skipped, period  # nothing to find or to keep: no tool runs, and the skill's `empty` line asks what
    values = {'start': period.start.isoformat(), 'end': period.end.isoformat(), 'unit': unit_of(period), 'limit': state['count'] or (MAX_LIMIT if low or high else None), 'text': search,
              'minAmount': low, 'maxAmount': high, 'fact': fact,
              'month': f'{period.start:%Y-%m}' if period.unit == 'month' else f'{today:%Y-%m}'}  # a week or a day: the pace and the budgets are of today's month
    plan = []
    for tool, fields in zip(skill.tools, takes):
        args = tool_args(fields, values, used)
        if 'month' in args and tool.month_shift:
            args['month'] = add_months(args['month'], tool.month_shift)
        preset = tool.preset
        if (low or high) and 'minAmount' in fields and 'type' in preset:  # a bound list is of the flow the words name: "giao dịch" both, "khoản thu" income (T106 review, B1)
            flow = routing.flow_of(question)
            preset = {key: value for key, value in preset.items() if key != 'type'} | ({'type': flow} if flow else {})
        plan.append({'tool': tool.name, 'args': args, 'preset': preset})
    return plan, used, skipped, period


def event_plan(state, deps):
    """The plan of an event turn: the tools of the event's skill, each given the event's own fields (a category tap: the word and the category), nothing from a question.
    The skill must be the event skill and enabled; anything else runs nothing. The ids in the event are Express's, and `remember` checks them again like any tool does."""
    skill = pipeline_skills(deps).get(state['skill'])
    if skill is None or skill.code != EVENT_SKILL:
        return {'skillCode': None, 'retrieval': 'none', 'plan': []}
    args = {'word': state['event']['word'], 'categoryId': state['event']['categoryId']}
    return {'skillCode': skill.code, 'retrieval': 'direct', 'plan': [{'tool': tool.name, 'args': args, 'preset': tool.preset} for tool in skill.tools]}


def tool_args(fields, values, entities):
    """The arguments of one tool: the `values` it takes (its field names, a value that is None left out) and the ids of the linked `entities` it accepts."""
    args = {key: value for key, value in values.items() if key in fields and value is not None}
    for kind, argument in ACCEPTS.items():
        ids = [entity['id'] for entity in entities if entity['kind'] == kind]
        if argument in fields and ids:
            args[argument] = ids
    return args


def decide(state, deps):
    """A pipeline skill runs its tools in order with no model. The skill is the one find_skills chose, the one an ask-back
    reply picked, or the one the request names (a command, a scheduled message); one that is unknown, disabled or not a
    pipeline skill runs nothing. When several skills fit (`choose`), the model picks among the top 3 if the gate is open (model_nodes.choose: its ids and
    period only fill what the words left open); with the gate closed, or when the model fails or answers outside its enums, the turn asks back instead.
    A question that names no period gets the skill's own: this week for the weekly report, else the month the request asks for or this one. In agent mode
    (find_skills found `none` with the gate open) it is one round of decide_agent."""
    if state['agent']:
        chosen, skill_note = {}, None
        if not state['skillCode']:  # `none` with the gate open and both agent skills on: one guided-JSON call picks hoi_tu_do or tro_chuyen (docs/02 §2.14.3); a failed or out-of-enum answer ends in the help text
            codes = [code for code in (AGENT_SKILL, SMALL_TALK) if agent_skill(deps, code)]
            picked = model_nodes.pick_agent_skill(state, deps, codes)
            skill_note = {'kind': 'choice', 'node': 'decide', 'picked': picked['skill'] if picked else None, 'arguments': {'why': 'no skill matched'},
                          'options': [{'id': code, 'label': skill_label(deps, code, state['lang']), 'cosine': cosine_of(state['queryVector'], deps.vectors.get(code))} for code in codes]}
            attach(state, retrieval=skill_note)
            if picked is None:  # as before T90: hoi_tu_do with the model failed, no tool and the help text, route `fallback`
                return {'skillCode': AGENT_SKILL, 'maxRounds': deps.skills[AGENT_SKILL].max_steps, 'plan': [], 'done': False}
            chosen = {'skillCode': picked['skill'], 'maxRounds': deps.skills[picked['skill']].max_steps}  # the call is in the trace; the row's model and tokens are those of the nodes that word the answer
            state = {**state, **chosen}
        ran = decide_agent(state, deps)
        trace = state.get('trace')
        if skill_note and trace is not None and trace.notes.get('retrieval') is not skill_note:  # the tool choice is the span's retrieval note; the skill choice rides in its arguments (and is in the span's prompt)
            trace.notes['retrieval']['arguments'] = {'skill': skill_note['picked'], 'skillOptions': [one['id'] for one in skill_note['options']], **trace.notes['retrieval']['arguments']}
        return chosen | ran
    if state['skillCode'] == SMALL_TALK:  # found by its own words with the model off: nothing to run, the templates answer
        return {'plan': []}
    if state['trigger'] == 'event':
        return event_plan(state, deps)
    code, picked = state['skillCode'] or state['skill'], None
    if state['retrieval'] == 'choose' and not code:
        asked = model_nodes.model_open(state, deps)
        picked = model_nodes.choose(state, deps, ranked_skills(deps)) if asked else None
        if asked:  # the model was asked: the trace keeps what it was offered, what it picked and what it filled in
            pick = picked['pick'] if picked else None
            options = [{'id': one['code'], 'label': skill_label(deps, one['code'], state['lang']), 'cosine': cosine_of(state['queryVector'], deps.vectors.get(one['code']))} for one in state['candidates'][:3]]
            attach(state, retrieval={'kind': 'choice', 'node': 'decide', 'options': options, 'picked': picked['skill'] if picked else None,
                                     'arguments': {'categoryIds': pick.categoryIds, 'walletIds': pick.walletIds, 'period': pick.period} if pick else {}})
        if picked is None:
            card, ask = askback.build(state, deps)
            return {'card': card, 'askBack': ask, 'plan': []}
        code, state = picked['skill'], {**state, **picked['state']}
    skill = pipeline_skills(deps).get(code) if code != EVENT_SKILL or remembering(state, deps) else None  # the event skill runs from an event, or a request to remember (BUG-063)
    if skill is None:
        return {'skillCode': None, 'retrieval': 'none', 'plan': []}
    if state['periodNamed']:
        period = state['period']
    elif skill.default_period == 'week':
        period = week_period(state['today'])
    elif skill.default_period == 'day':
        period = day_period(state['today'])
    else:
        period = state['period'] or default_period(state['today'], state['month'])
    plan, used, skipped, period = plan_skill(skill, {**state, 'period': period}, deps)
    ran = {'skillCode': skill.code, 'retrieval': 'direct', 'period': period, 'plan': plan, 'filters': used, 'skipped': skipped}
    if picked:  # the row keeps what retrieval said (`choose`) and that the model settled it
        ran |= {'retrieval': 'choose', 'route': 'agent', **model_nodes.who(state), 'promptTokens': state['promptTokens'] + picked['tokens'][0],
                'completionTokens': state['completionTokens'] + picked['tokens'][1]}
    return ran


def skill_label(deps, code, language):
    skill = deps.skills.get(code)
    return (skill.label_vi if language == 'vi' else skill.label_en) if skill else code


def cosine_of(query, vector):
    """The cosine of the question's embedding with another one, 3 places, or None when either is missing (no embedder, or a text that was never embedded)."""
    return None if query is None or vector is None else round(cosine(query, vector), 3)


def agent_args(pick, state, deps):
    """The arguments of the tool the model picked, worked out by code and never taken from it: the period the question names (else the model's choice, else the default month),
    the categories and wallets the words linked plus the model's own ids, the count of a "top N", the flow for the tools that have one and, for the typed query, its measure and
    grouping; a period still running ends today there, because the typed query refuses a day to come; the amount bound (agent_bounds) and, for the proposal skill's read, the words
    that name the row to delete (lookup_text: note or merchant, any category, BUG-062). Everything is validated again by the registry's pydantic model."""
    today = state['today']
    low, high = agent_bounds(pick, state)
    period = state['period'] if state['periodNamed'] or pick.period == 'unspecified' else meaning(*model_nodes.PERIOD_PHRASES[pick.period], today)
    entities = model_nodes.add_picked(state, pick)['entities']
    if pick.tool == 'propose_action':
        return proposal_args(pick, today, entities, model_nodes.candidates(state))
    if pick.tool == 'list_transactions' and state['skillCode'] == PROPOSE_SKILL:
        return delete_read(state, deps)
    if pick.tool == 'query_transactions':
        filters = tool_args({'categoryIds', 'walletIds', 'minAmount', 'maxAmount'}, {'minAmount': low, 'maxAmount': high}, entities)
        return {'kind': 'aggregate', 'measure': pick.measure, 'type': pick.type, 'period': {'from': period.start.isoformat(), 'to': min(period.end, today).isoformat()},
                'filters': filters, 'groupBy': pick.groupBy, **({'limit': state['count']} if state['count'] else {})}
    count = state['count'] or (MAX_LIMIT if state['skillCode'] == PROPOSE_SKILL or low or high else None)  # a proposal is shown every row it may mean, a bound every row past it, not the newest 5
    values = {'start': period.start.isoformat(), 'end': period.end.isoformat(), 'unit': unit_of(period), 'limit': count, 'top': state['count'], 'minAmount': low, 'maxAmount': high,
              'month': f'{period.start:%Y-%m}' if period.unit == 'month' else f'{today:%Y-%m}', 'type': pick.type if pick.tool in TYPED and pick.type != 'both' else None}
    return tool_args(set(deps.registry.tools[pick.tool].args.model_fields), values, entities)


def agent_bounds(pick, state):
    """(minAmount, maxAmount) of an agent-mode read (BUG-061): the bound the question's words put (routing.amount_bounds) wins; else the model's, kept only when it is an amount the
    user typed (routing.amounts_in: the check D27 makes of a budget's limit, so the model can never bring a number of its own); else none. A floor above the ceiling is none."""
    text = state['standalone'] or ''
    words, typed = routing.amount_bounds(text), routing.amounts_in(text)
    low, high = (said or (model if model in typed else None) for said, model in zip(words, (pick.minAmount, pick.maxAmount)))
    return (None, None) if low and high and low > high else (low, high)


def lookup_text(state, skill):
    """The words a delete request names its row by (BUG-062): the user's own message (never a rewrite) without its period, the skill's verbs, the words of LOOKUP_STOP, the bound and
    the money amounts ("xoá khoản grab 80k hôm nay" → "grab"); None when nothing is left ("delete my last expense")."""
    text = lexicon.search_text(routing.without_bounds(state['text'] or ''), [*skill.triggers, *LOOKUP_STOP])
    return ' '.join(word for word in text.split() if not routing.money_words(word)) or None


def delete_read(state, deps):
    """The proposal skill's read (BUG-062, T106 review B2), from the user's own words only, never from the model's guesses: their period (the one they named, else this month), the flow
    they name ("khoản chi" expense, "khoản" both), the words that name the row (lookup_text: in the note, the merchant or the category's name), their amount ("80k": exactly that; "trên
    50k": the bound), and a category or a wallet only when the words linked one and left no lookup words. Up to 20 rows: proposal_args and proposal_answer decide on how many came back."""
    text, period = state['text'] or '', state['period']
    lookup = lookup_text(state, deps.skills[PROPOSE_SKILL])
    low, high = routing.amount_bounds(text)
    amounts = routing.amounts_in(text)
    if not (low or high) and len(amounts) == 1:
        low = high = next(iter(amounts))
    named = [] if lookup else state['entities']
    values = {'start': period.start.isoformat(), 'end': period.end.isoformat(), 'limit': MAX_LIMIT, 'type': routing.flow_of(text), 'minAmount': low, 'maxAmount': high, 'lookup': lookup}
    return tool_args(set(deps.registry.tools['list_transactions'].args.model_fields), values, named)


def proposal_args(pick, today, entities, candidates):
    """The arguments of propose_action from the model's enums and the rows the words linked, or None when they do not make one proposal (kind none, a budget with no amount or with
    two categories, a delete that names no single transaction): the turn then ends with no card. The category is the one the words linked or the model named (none: the overall
    budget); a model's category next to the one the words linked is two, so a budget for a category the user did not name is never proposed (TC-F17-106); the months are today's or the next; a delete is
    made only when the read left exactly one candidate and the model named that one (T106 review B2: several are asked about, proposal_answer), and propose_action checks the id again."""
    month = f'{today:%Y-%m}' if pick.month == 'this_month' else add_months(f'{today:%Y-%m}', 1)
    categories = [entity['id'] for entity in entities if entity['kind'] == 'category']
    if pick.kind == 'set_budget' and pick.limit and len(categories) <= 1:
        return {'kind': 'set_budget', 'args': {'categoryId': categories[0] if categories else None, 'month': month, 'limit': pick.limit}}
    if pick.kind == 'copy_budgets':
        return {'kind': 'copy_budgets', 'args': {'from': add_months(month, -1), 'to': month}}
    if pick.kind == 'delete_transaction' and len(candidates) == 1 and list(pick.transactionIds) == candidates:
        return {'kind': 'delete_transaction', 'args': {'id': pick.transactionIds[0]}}
    return None


def decide_agent(state, deps):
    """One round of agent mode. The model is offered the 6 tools closest to the question and picks one (or `answer`: the facts are enough); our code builds the tool's arguments.
    The round plans nothing, and `done` says whether the model asked to stop: when it said so, or asked for a tool that already ran with these arguments, `done` is true and
    generate_answer asks it to word the facts; when it failed or answered outside its enums, `done` stays false and the template answers from the facts so far."""
    skill = deps.skills[state['skillCode']]
    if skill.code == SMALL_TALK and state['retrieval'] == 'direct' and not routing.asks_for_advice(state['standalone'] or ''):  # a greeting, thanks, "who are you": no figure to read and nothing to pick
        return {'plan': [], 'done': True}
    tools = model_nodes.closest_tools(skill, deps, state['queryVector'])
    if skill.code == AGENT_SKILL and any(routing.amount_bounds(state['standalone'] or '')):  # S5: a bound is answered only by a tool that takes it, never skipped in silence
        tools = [name for name in model_nodes.closest_tools(skill, deps, state['queryVector'], len(skill.tools)) if name in BOUND_TOOLS]
    if skill.code == PROPOSE_SKILL:  # a proposal reads once and then proposes: a tool that already ran is not offered again (the model read the list twice and proposed nothing)
        tools = [name for name in tools if not any(call['tool'] == name for call in state['toolCalls'])]
    picked = model_nodes.pick_tool(state, deps, tools, skill.code == PROPOSE_SKILL)
    attach(state, retrieval={'kind': 'choice', 'node': 'decide_propose' if skill.code == PROPOSE_SKILL else 'decide_agent',  # the tools it was offered (the closest to the question), what it picked and filled in
                             'options': [{'id': name, 'label': name, 'cosine': cosine_of(state['queryVector'], deps.tool_vectors.get(name))} for name in tools],
                             'picked': picked['pick'].tool if picked else None,
                             'arguments': {key: value for key, value in picked['pick'].model_dump().items() if key != 'tool'} if picked else {}})
    if picked is None:  # the model failed: a proposal cannot be made without it (BUG-056)
        return {'plan': [], 'done': False, 'changeNeedsModel': skill.code == PROPOSE_SKILL and routing.asks_to_change(state['text'], state['entities'])}
    pick, tokens = picked['pick'], picked['tokens']
    ran = {**model_nodes.who(state), 'promptTokens': state['promptTokens'] + tokens[0], 'completionTokens': state['completionTokens'] + tokens[1], 'plan': [], 'done': True}
    if pick.tool == model_nodes.ANSWER:
        return ran
    args = agent_args(pick, state, deps)
    if args is None or any(call['tool'] == pick.tool and all(call['args'].get(key) == value for key, value in args.items()) for call in state['toolCalls']):
        return ran
    return ran | {'plan': [{'tool': pick.tool, 'args': args, 'preset': next(tool.preset for tool in skill.tools if tool.name == pick.tool)}], 'done': False}


def confirm_plan(pending):
    """What a confirm turn reads back after Express did the write (docs/04 §4.11 "Confirm a proposed action"): the budgets of the month a budget change touched, so the reply shows
    the new state. Nothing for a card that is not `done`, and nothing for a deleted transaction (it is gone). The row's args come from our own propose_action."""
    args = (pending or {}).get('args') or {}
    if (pending or {}).get('status') != 'done':
        return []
    if pending.get('kind') == 'set_budget' and args.get('month'):
        return [{'tool': 'get_budgets', 'args': {'month': args['month'], 'categoryIds': [str(args['categoryId'])] if args.get('categoryId') else []}, 'preset': {}}]
    if pending.get('kind') == 'copy_budgets' and args.get('to'):
        return [{'tool': 'get_budgets', 'args': {'month': args['to']}, 'preset': {}}]
    return []


def act(state, deps):
    """Run the planned tools through the registry. A failed tool is a step with ok: false, never a crash. A confirm turn has no plan of its own: Express did the write before it
    called us, so it only reads the new budgets back (confirm_plan). A read that returned transactions keeps their ids in its call (`ids`): the proposal skill may delete only a row a
    tool of this turn returned, and Express checks the card against them. propose_action's result is the turn's `action`."""
    seen = frozenset(one for call in state['toolCalls'] for one in call.get('ids', []))
    context = ToolContext(user_id=state['userId'], today=state['today'], language=state['lang'], deadline=state['deadline'], db=deps.db,
                          channel=state['channel'], thread_key=state['threadKey'], now=deps.now(), seen=seen, embedder=deps.embedder)
    calls, facts, results, action = [], [], {}, None
    for step in confirm_plan(state['pendingAction']) if state['trigger'] == 'confirm' else state['plan']:
        result = deps.registry.call(step['tool'], step['args'], step['preset'], context)
        call = {'tool': step['tool'], 'args': result.args, 'ok': result.ok, 'ms': result.ms, 'resultSummary': result_summary(result.data, result.facts) if result.ok else ''}
        if result.error:
            call['error'] = result.error
        if result.ok and (ids := [row['id'] for row in result.data.get('transactions') or [] if row.get('id')]):
            call['ids'] = ids
        if result.ok and step['tool'] == 'propose_action':
            action = result.data['action']
        calls.append(call)
        facts += result.facts
        results[step['tool']] = result.data
        extra = f' error={result.error}' if result.error else ''
        log.info('request=%s node=act ms=%d tool=%s%s', state['turnId'], result.ms, step['tool'], extra)
        if result.dropped:
            log.info('request=%s node=act tool=%s guard=dropped_args', state['turnId'], step['tool'])
    if state['agent']:  # the rounds add up; a tool that failed adds no facts and the others' stand; facts get the short ids a [[placeholder]] names
        keep = state['skillCode'] == PROPOSE_SKILL  # ...except for a proposal: it words nothing, and the model points at a transaction by its fact's own id
        new = [fact if keep else {**fact, 'id': f'f{len(state["facts"]) + n}'} for n, fact in enumerate(facts, 1)]
        last = state['skillCode'] == SMALL_TALK and state['round'] + 1 >= state['maxRounds']  # small talk has read what it may: the model words it now instead of leaving the template (hoi_tu_do's rounds end the same way, with the template)
        return {'toolCalls': [*state['toolCalls'], *calls], 'facts': [*state['facts'], *new], 'results': {**state['results'], **results}, 'round': state['round'] + 1,
                'action': action or state['action'], 'done': state['done'] or last}
    return {'toolCalls': calls, 'facts': facts if all(c['ok'] for c in calls) else [], 'results': results}


def help_answer(deps, language):
    """The help text: three example questions, one from each of the first enabled pipeline skills, and the plain commands."""
    examples = [example for row in zip_longest(*(one.examples for one in pipeline_skills(deps, asked=True).values())) for example in row if example]
    return {'answer': texts.help_text(examples, language), 'facts': [], 'sources': []}


def proposal_answer(state, deps):
    """The reply of the proposal skill: the card's summary in our own words and that nothing changes until the user confirms, and the pending row's `action` for Express to show;
    with no action (the model proposed nothing, or a check refused it) one line saying so, that a read failed, or, when Haiku failed, that a change needs the AI model (BUG-056); and when the
    last read found several rows and the model named none of them, the skill's `which` line with those rows, so the user can say which one (BUG-062). The model words nothing here, so the guard has nothing to refuse."""
    language, action = state['lang'], state['action']
    if action:
        return {'answer': texts.proposal(action['summary'], language), 'facts': [], 'sources': [], 'wording': None}
    failed = any(not call['ok'] for call in state['toolCalls'] if call['tool'] != 'propose_action')
    which, candidates = deps.skills[PROPOSE_SKILL].templates[language].get('which'), model_nodes.candidates(state)
    if which and len(candidates) > 1 and not failed and not state['changeNeedsModel']:
        rows = [fact for fact in state['facts'] if fact['id'] in candidates]  # a proposal's facts keep their transaction's id
        return {'answer': '\n'.join([which, *(f"- {fact['label']}: {fact['display']}" for fact in rows)]), 'facts': [], 'sources': [], 'wording': None}
    line = texts.failed(language) if failed else texts.change_needs_model(language) if state['changeNeedsModel'] else texts.no_proposal(language)
    return {'answer': line, 'facts': [], 'sources': [], 'wording': None}


def confirm_answer(state):
    """A confirm turn's reply, no model: for a card Express made `done`, its summary and the budgets read back after the write (when the read worked); for one the user declined, that
    nothing changed; for one that is gone, expired, pending, another user's or unknown, the line saying it is no longer valid."""
    language, pending = state['lang'], state['pendingAction'] or {}
    if pending.get('status') == 'declined':
        return {'answer': texts.declined(pending.get('summary'), language), 'facts': [], 'sources': []}
    if pending.get('status') != 'done':
        return {'answer': texts.expired(language), 'facts': [], 'sources': []}
    done = texts.done(pending.get('summary'), language)
    if not state['facts']:
        return {'answer': done, 'facts': [], 'sources': []}
    month = state['toolCalls'][0]['args']['month']
    sources = [texts.BUDGET_SOURCE[language].format(range=f'{month[5:]}/{month[:4]}')]
    lines = '\n'.join(f"- {fact['label']}: {fact['display']}" for fact in state['facts'])
    return {'answer': '\n'.join([done, lines, f'{texts.SOURCE[language]}: {sources[0]}']), 'sources': sources}


def agent_answer(state, deps):
    """The answer of agent mode. Always the template built from this turn's facts (the skill's, with its sources line: the days each tool read), or the fixed lines when there
    are none (a tool failed, or nothing was found); and, when the model said it was done and there are facts, its wording of them in `wording`. guard_output sends the wording
    if it is clean and this template otherwise."""
    if state['skillCode'] == PROPOSE_SKILL:
        return proposal_answer(state, deps)
    language, skill, facts = state['lang'], deps.skills[state['skillCode']], state['facts']
    small = state['skillCode'] == SMALL_TALK
    if not facts and not small:
        return {'answer': texts.failed(language), 'facts': [], 'sources': [], 'wording': None} if any(not call['ok'] for call in state['toolCalls']) else help_answer(deps, language) | {'wording': None}
    if facts:
        template = skill.templates[language]
        periods = [followup.period_of([call], state['today']) for call in state['toolCalls'] if call['ok']]
        spans = list(dict.fromkeys(texts.span(period) for period in periods if period))  # the days each tool read, once each
        sources = [template['sources'].format(range=', '.join(spans)).strip()]
        lines = '\n'.join(f"- {fact['label']}: {fact['display']}" for fact in facts)
        answer = '\n'.join([template['answer'].format(period='', facts=lines, filter=''), f'{texts.SOURCE[language]}: {"; ".join(sources)}'])
    elif any(not call['ok'] for call in state['toolCalls']):
        return {'answer': texts.failed(language), 'facts': [], 'sources': [], 'wording': None}
    else:  # small talk that read nothing (a greeting, or a question that is not about the user's data): the template of what was asked, which the model's wording replaces when it is clean
        answer, sources = small_talk_template(state, deps), []
    wording, tokens = model_nodes.word(state, deps) if state['done'] else (None, None)
    used = {**model_nodes.who(state), 'promptTokens': state['promptTokens'] + tokens[0], 'completionTokens': state['completionTokens'] + tokens[1]} if tokens else {}
    return {'answer': answer, 'sources': sources, 'wording': wording} | used


def small_talk_template(state, deps):
    """What tro_chuyen answers with no figure and no model (docs/02 §2.14.3): the greeting with what the assistant can do and three example questions, or, when the words ask for advice, one line saying advice
    needs the AI model, with /visao and /dubao. In the language of the answer; the assistant is Finance Copilot in both languages."""
    key = 'advice' if routing.asks_for_advice(state['standalone'] or '') else 'greeting'
    return deps.skills[SMALL_TALK].templates[state['lang']][key]


def generate_answer(state, deps):
    """The reply, from a template: the skill's for a skill that ran, the numbered question of an ask-back, a fixed line for
    everything else. In agent mode also the model's wording of the facts, for guard_output to check (agent_answer)."""
    language, blocked, pending, reply = state['lang'], state['blocked'], state['pendingAction'], state['reply']
    skill = deps.skills.get(state['skillCode'])
    if state['trigger'] == 'schedule' and (skill is None or any(not call['ok'] for call in state['toolCalls'])):
        raise ScheduledTurnFailed
    if state['trigger'] == 'event':  # nobody asked anything: the turn answers with no text, and the row's toolCalls say whether the fact was stored
        return {'answer': '', 'facts': [], 'sources': []}
    if state['agent']:
        return agent_answer(state, deps)
    if blocked == 'capped':
        return {'answer': texts.cap_line(CAPS[state['channel']], language), 'route': 'capped', 'facts': [], 'sources': []}
    if blocked == 'too_long':
        return {'answer': texts.too_long(language), 'facts': [], 'sources': []}
    if reply and reply['kind'] != 'run':  # a bare 1-3 whose ask-back ran out, or carries something that is gone
        line = texts.ask_back_expired(language) if reply['kind'] == 'expired' else texts.ask_back_gone(language)
        return {'answer': line, 'facts': [], 'sources': []}
    if state['trigger'] == 'confirm':
        return confirm_answer(state)
    if state['changeNeedsModel']:  # a change asked for with the gate closed (BUG-056)
        return {'answer': texts.change_needs_model(language), 'facts': [], 'sources': []}
    if state['card']:
        return {'answer': texts.ask_back(state['askBack']['question'], state['askBack']['options'], language), 'facts': [], 'sources': []}
    if state['skillCode'] == SMALL_TALK:  # found by its own words and the model is off: the template, in the language of the answer
        return {'answer': small_talk_template(state, deps), 'facts': [], 'sources': []}
    if skill and any(not call['ok'] for call in state['toolCalls']):  # the skill's own line when it has one (ghi_nho: the fact was not saved, S2)
        return {'answer': skill.templates[language].get('failed') or texts.failed(language), 'facts': [], 'sources': []}
    if skill and skill.code == digest.SKILL:
        verdict = digest.verdict(state['results'])
        if verdict != 'send':  # one line, or '' for nothing: Express sends nothing for an empty text
            return {'answer': texts.nudge(language) if verdict == 'nudge' else '', 'facts': [], 'sources': []}
    if skill and state['facts']:
        template, period = skill.templates[language], state['period']
        facts = '\n'.join(f"- {fact['label']}: {fact['display']}" for fact in state['facts'])
        sources = [template['sources'].format(range=texts.span(period))]
        filters = ' · ' + ', '.join(entity['name'] for entity in state['filters']) if state['filters'] else ''
        answer = template.get(f'answer_{flow_listed(state)}', template['answer']).format(period=texts.describe(period, language), facts=facts, filter=filters)
        skipped = [texts.skipped(state['skipped'], language)] if state['skipped'] else []
        drafts = [draft['id'] for draft in state['results'].get('list_drafts', {}).get('drafts', [])]  # a skill that listed the waiting drafts hands Express their ids
        card = state['results'].get('pick_tip', {}).get('card') or ({'kind': 'drafts', 'ids': drafts} if drafts else None)  # or the budget the tip proposes (a proposal: nothing is written)
        return {'answer': '\n'.join([answer, *skipped, f'{texts.SOURCE[language]}: {"; ".join(sources)}']), 'sources': sources, 'card': card}
    if skill and state['withheld'] and skill.templates[language].get('secret'):  # S4: nothing was stored and the reply says why, without the words
        return {'answer': skill.templates[language]['secret'], 'facts': [], 'sources': []}
    if skill and skill.templates[language].get('empty') and not state['plan']:  # the skill had nothing to run (a search with no text): its own line, not the help text
        return {'answer': skill.templates[language]['empty'], 'facts': [], 'sources': []}
    return help_answer(deps, language)


def flow_listed(state):
    """'both' or 'income' when the turn's list was read with no flow or with income (a bound list of "giao dịch" or "khoản thu", T106), else None: the skill's `answer_both` or
    `answer_income` template then heads it, not the one that says expenses."""
    listed = [call['args'] for call in state['toolCalls'] if call['tool'] == 'list_transactions']
    if not listed:
        return None
    return {None: 'both', 'income': 'income'}.get(listed[0].get('type'))


def amount_line(state, answer):
    """T90 (docs/02 §2.14.3): a text that no skill found, has no number at all and is one word or links one of the user's categories ("phở") is a thing to record with no amount, so the answer, the help text,
    a model's line or a template, ends with how to add one. {'answer': answer + the line} or {} when it does not apply: a skill's own answer, a command, a `direct` greeting ("hello", "cảm ơn": it is no
    expense), a text of several words that links no category, an ask-back's digit, a capped or empty turn."""
    text = state['text'] or ''
    if (state['trigger'] != 'chat' or state['skill'] or state['blocked'] or state['reply'] or state['retrieval'] != 'none' or state['changeNeedsModel'] or not text or any(char.isdigit() for char in text)
            or not (len(text.split()) == 1 or any(entity['kind'] == 'category' for entity in state['entities']))):
        return {}
    return {'answer': f'{answer}\n{texts.amount_line(text, state["lang"])}'}


def guard_output(state, deps):
    """The guard of docs/02 §2.11.4. In every turn but agent mode nothing the model wrote reaches the answer (it picks a skill or rewrites a question that the rules read, and a
    search never uses its words), so there is nothing to refuse. In agent mode the model's wording is checked by guard.check against this turn's facts: clean, its [[ids]] become
    "label: display" and it is sent with the sources line, route `agent`; anything else, and no wording at all (the model failed, never said it was done, or there are no facts),
    leaves the template answer that generate_answer built, route `fallback` and guard `fail`. The log has the reason as one word, never the text."""
    if not state['agent']:
        log.info('request=%s node=guard_output guard=pass', state['turnId'])
        return {'guard': 'pass'} | amount_line(state, state['answer'])
    if state['skillCode'] == PROPOSE_SKILL:  # a proposal's text is ours and the model wrote none: `agent` when it made a card, `fallback` when it made none
        log.info('request=%s node=guard_output guard=pass', state['turnId'])
        return {'guard': 'pass', 'route': 'agent' if state['action'] else 'fallback'}
    wording = state['wording']
    reason = guard.check(wording, state['facts'], allow_verdicts=state['skillCode'] == SMALL_TALK) if wording is not None else 'no_wording'  # the small-talk skill alone may use verdict words (advice needs them)
    if reason is not None:
        log.info('request=%s node=guard_output guard=fail reason=%s', state['turnId'], reason)
        return {'guard': 'fail', 'route': 'fallback'} | amount_line(state, state['answer'])
    log.info('request=%s node=guard_output guard=pass', state['turnId'])
    sources = f'\n{texts.SOURCE[state["lang"]]}: {"; ".join(state["sources"])}' if state['sources'] else ''  # a greeting has none
    answer = f'{guard.fill(wording, state["facts"])}{sources}'
    return {'guard': 'pass', 'route': 'agent', 'answer': answer} | amount_line(state, answer)


def suggest_followups(state, deps):
    skill = deps.skills.get(state['skillCode'])
    chips = [chip[state['lang']] for chip in skill.followups] if skill and (state['facts'] or skill.code == SMALL_TALK) else []  # a greeting has no facts and still offers its two chips
    return {'followups': chips}


def save_turn(state, deps):
    """Complete the row that ingress inserted: the answer and everything that led to it."""
    done = {'standalone': state['standalone'], 'skill': state['skillCode'], 'retrieval': state['retrieval'], 'candidates': state['candidates'], 'toolCalls': state['toolCalls'],
            'facts': state['facts'], 'sources': state['sources'], 'followups': state['followups'], 'card': state['card'],
            'askBack': state['askBack'], 'answer': state['answer'] or None, 'route': state['route'], 'guard': state['guard'], 'model': state['model'], 'provider': state['provider'], 'lang': state['lang'], 'promptTokens': state['promptTokens'],
            'completionTokens': state['completionTokens'], 'steps': state['steps'], 'timingsMs': state['timingsMs']}
    if state['action']:  # the row keeps the id of the card this turn made (docs/03 §3.7)
        done['actionId'] = ObjectId(state['action']['id'])
    deps.db['agentTurns'].update_one({'userId': state['userId'], 'requestId': state['requestId']}, {'$set': done})
    return {}


# ---- routing: pure functions of the state, one unit test each ----

def route_after_context(state):
    if state['blocked']:
        return 'generate_answer'
    if state['trigger'] == 'chat':
        return 'detect_language'
    if state['trigger'] == 'confirm':
        return 'act' if (state['pendingAction'] or {}).get('status') == 'done' else 'generate_answer'
    return 'decide'  # schedule and event name their skill


def route_after_recall(state):
    kind = (state.get('reply') or {}).get('kind')
    if kind in ('expired', 'invalid'):
        return 'generate_answer'  # the ask-back a bare 1-3 answers has run out or carries something that is gone
    return 'decide' if state['skill'] or kind == 'run' else 'find_skills'  # a command names its skill, an ask-back reply its option: no search


def route_after_search(state):
    if state.get('changeNeedsModel'):
        return 'generate_answer'
    return 'generate_answer' if state['retrieval'] == 'none' and not state.get('agent') else 'decide'  # `none` goes to agent mode (hoi_tu_do) when find_skills found the model on


def route_after_decide(state):
    return 'act' if state['plan'] else 'generate_answer'


def route_after_act(state):
    if state.get('action'):
        return 'generate_answer'  # a proposal was made: the turn is done, whatever rounds are left
    return 'decide' if state.get('agent') and state['round'] < state['maxRounds'] else 'generate_answer'  # agent mode: another round while fewer than max_steps are done


NODES = [ingress, load_context, detect_language, rewrite_question, recall_memory, find_skills, decide, act, generate_answer, guard_output, suggest_followups, save_turn]


def keep(state, call, *args, **kwargs):
    """The trace's own bookkeeping: a bug in it is logged by class only and never costs the answer (docs/02 §2.13.1: a trace never changes what the user gets)."""
    try:
        return call(*args, **kwargs)
    except Exception as exc:
        log.error('request=%s node=trace error=%s', state['turnId'], type(exc).__name__)


def traced(fn, deps, name=None):
    """Wrap a node: record it in `steps`, time it, log one line (turn id, node, time). The node sees its own step, so
    save_turn stores the whole list; its own time cannot be known before the write, so the stored row shows 0 for it.
    `name` is the node's name when its function has another one (the receipt graph's check_total node: check_total is also the rule).
    With a trace in the state (trace.py) it also keeps the node's span: what it read, what it returned, the model calls and the notes it made, and the error of a node that raised
    (the exception still goes on: the span is written first, because no state comes back from a node that raised)."""
    name = name or fn.__name__

    def run(state):
        trace = state.get('trace')
        clock = trace.clock if trace is not None else time.perf_counter
        mark = (keep(state, trace.begin) or 0) if trace is not None else 0
        started = clock()
        seen = {**state, 'steps': [*state['steps'], name], 'timingsMs': [*state['timingsMs'], {'node': name, 'ms': 0}]}
        try:
            update = fn(seen, deps)
        except Exception as exc:
            if trace is not None:
                keep(state, trace.add_span, name, started, round((clock() - started) * 1000), seen, None, mark, error=exc)
            raise
        ms = round((clock() - started) * 1000)
        if trace is not None:
            keep(state, trace.add_span, name, started, ms, seen, update, mark)
        log.info('request=%s node=%s ms=%d', state['turnId'], name, ms)
        return {**update, 'steps': seen['steps'], 'timingsMs': [*state['timingsMs'], {'node': name, 'ms': ms}]}

    run.__name__ = name
    return run


def build_graph(deps):
    graph = StateGraph(TurnState)
    for fn in NODES:
        graph.add_node(fn.__name__, traced(fn, deps))
    graph.add_edge(START, 'ingress')
    graph.add_edge('ingress', 'load_context')
    graph.add_conditional_edges('load_context', route_after_context, ['detect_language', 'decide', 'act', 'generate_answer'])
    graph.add_edge('detect_language', 'rewrite_question')
    graph.add_edge('rewrite_question', 'recall_memory')
    graph.add_conditional_edges('recall_memory', route_after_recall, ['find_skills', 'decide', 'generate_answer'])
    graph.add_conditional_edges('find_skills', route_after_search, ['decide', 'generate_answer'])
    graph.add_conditional_edges('decide', route_after_decide, ['act', 'generate_answer'])
    graph.add_conditional_edges('act', route_after_act, ['decide', 'generate_answer'])
    graph.add_edge('generate_answer', 'guard_output')
    graph.add_edge('guard_output', 'suggest_followups')
    graph.add_edge('suggest_followups', 'save_turn')
    graph.add_edge('save_turn', END)
    return graph.compile()
