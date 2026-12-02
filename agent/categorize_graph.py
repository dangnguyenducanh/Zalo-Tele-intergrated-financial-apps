# The categorize graph (docs/02 §2.11.4 "Category suggestion", docs/04 §4.11 "Receipts and categories"): POST /v1/categorize runs one draft through
#
#   nearest_category ─┬─ top two within 0.05 and the model gate open ─→ llm_choose ─┐
#                     └───────────────────────────────────────────────────────────┴─→ save_turn
#
# `nearest_category` runs the tool `suggest_category`: the note (with the merchant and the first items) is embedded, and the user's own expense categories are ranked by cosine against
# `agentCategoryVectors` and the hints of `agentMemory` (the tool's own file says what it re-embeds). The embedding's winner is the answer, unless the top two scores are within TIE: then, with
# the model gate open, `llm_choose` asks the model to pick among the user's own category ids (a guided-JSON enum, plus "none"), through the same serializer as every prompt. A model that
# fails, or answers an id outside its enum, leaves the embedding's winner standing; "none" is an answer (no suggestion). `save_turn` writes one `agentTurns` row and builds the reply.
# The row is `trigger: event`, in the thread `categorize`: never `chat`, so a suggestion never counts against the question cap, and never in a thread a user sees.
# No answer at all (the tool failed or ran out of time: the embedder down) is Unavailable, a 503, and no row. The note is the user's text: logs here hold ids, nodes, times and error words only.
import logging
import time
import uuid
from typing import Any, Literal, TypedDict

from bson import ObjectId
from langgraph.graph import END, START, StateGraph
from pydantic import ConfigDict, create_model

from . import model_input, model_nodes
from .graph import traced
from .llm import Models
from .tools.period import VN
from .tools.registry import ToolContext
from .tools.scope import MAX_TIME_MS
from .tools.suggest_category import Args, query_text
from .trace import attach

log = logging.getLogger('uvicorn.error')
TIE = 0.05  # the top two scores this close are "a tie": the model picks (docs/02 §2.11.4)
NONE = 'none'  # the model's way of saying that no category fits
SECONDS = 3  # the time a suggestion has: Express waits 3 s for it and shows nothing after that, so a later answer would be work for nobody
ALTERNATIVES = 2


class Unavailable(Exception):
    """The suggestion could not be made (the embedder or the database failed, or no time was left): 503 AGENT_UNAVAILABLE. Nothing was answered, so no row."""


class CategorizeState(TypedDict, total=False):
    turnId: str
    userId: ObjectId
    note: str
    merchant: str | None
    items: list
    allowLlm: bool
    assistantModel: str  # the user's choice (qwen | auto | haiku)
    models: Any  # llm.Ordered (docs/02 §2.14.2)
    provider: str | None
    started: float
    deadline: float
    trace: Any  # the request's trace (trace.py)
    ranked: list  # [{id, name, score}], the nearest first
    toolCalls: list
    choice: str | None  # the model's answer: a category id or NONE; None when it was not asked or its answer was not used
    model: str | None
    promptTokens: int
    completionTokens: int
    reply: dict
    steps: list
    timingsMs: list


def new_categorize_state(request, started=None, turn_id=None, trace=None, models=None):
    """The first state of a suggestion, from a CategorizeRequest. `started` is when the request arrived: its SECONDS run from there. `turn_id` is the id the log lines carry (the
    request's own, so the node lines and the http line of one suggestion match); a made-up one when none is given. `trace` is the request's trace (trace.py), `models` its llm.Ordered."""
    started = started if started is not None else time.monotonic()
    return CategorizeState(turnId=turn_id or uuid.uuid4().hex, userId=ObjectId(request.userId), note=request.note, merchant=request.merchant, items=request.items or [], allowLlm=request.allowLlm,
                           assistantModel=request.assistantModel, models=models, provider=None, started=started, deadline=started + SECONDS, ranked=[], toolCalls=[], choice=None, model=None, promptTokens=0, completionTokens=0, reply=None, steps=[], timingsMs=[], trace=trace)


def is_tie(ranked):
    """True when there are two categories and the first is no more than TIE ahead of the second (rounded, so a gap of exactly 0.05 is a tie whatever the float says)."""
    return len(ranked) >= 2 and round(ranked[0]['score'] - ranked[1]['score'], 6) <= TIE


# ---- nodes ----

def nearest_category(state, deps):
    """The ranking: run the tool, so the registry's checks and time limit apply and the call is kept on the turn's row. A tool that failed is Unavailable."""
    context = ToolContext(user_id=state['userId'], today=deps.now().astimezone(VN).date(), language='vi', deadline=state['deadline'], db=deps.db, now=deps.now(), embedder=deps.embedder)
    result = deps.registry.call('suggest_category', {'note': state['note'], 'merchant': state['merchant'], 'items': state['items']}, {}, context)
    call = {'tool': 'suggest_category', 'args': result.args, 'ok': result.ok, 'ms': result.ms} | ({'error': result.error} if result.error else {})
    if not result.ok:
        log.error('request=%s node=nearest_category error=%s', state['turnId'], result.error)
        raise Unavailable
    return {'ranked': result.data['ranked'], 'toolCalls': [call]}


def llm_choose(state, deps):
    """The model's pick among the user's own categories, or nothing when the gate is shut or the model failed: then the embedding's winner stands. The gate is the one of a question's
    model calls (model_nodes.model_open: Express's `allowLlm`, the user's own switch, time left, vLLM answering); the daily question cap does not apply, a suggestion is not a question.
    The schema's enum holds only the ids of the user's own candidate categories (the nearest 60) and "none", so the model cannot name anything else; an answer outside it is a failed call."""
    user = deps.db['usersForAgent'].find_one({'_id': state['userId']}, {'assistantOn': 1}, max_time_ms=MAX_TIME_MS) or {}
    models = state.get('models') or Models(deps.chat_model, deps.haiku).turn(state['assistantModel'], state.get('trace'))
    gate = {**state, 'blocked': None, 'language': None, 'models': models, 'user': {'assistantOn': user.get('assistantOn', True)}}
    if not model_nodes.model_open(gate, deps):
        return {}
    shown = state['ranked'][:model_nodes.MAX_ROWS]  # ponytail: a user with more than 60 expense categories gives the model the 60 nearest
    schema = create_model('CategoryChoice', __config__=ConfigDict(extra='forbid'), categoryId=(Literal[tuple([row['id'] for row in shown] + [NONE])], ...))
    text = query_text_of(state)
    user_message = model_input.to_model(question=text, categories=[{'id': row['id'], 'name': row['name']} for row in shown])
    answer = model_nodes.call(gate, deps, 'llm_choose', 'category', schema, user_message, prompt='llm_choose')
    attach(state, retrieval={'kind': 'choice', 'node': 'llm_choose', 'options': [{'id': row['id'], 'label': row['name'], 'cosine': round(row['score'], 3)} for row in shown],  # what the model was offered
                             'picked': answer.value.categoryId if answer else None, 'arguments': {}})
    if answer is None:
        return {}
    return {'choice': answer.value.categoryId, 'model': answer.model, 'provider': answer.provider, 'promptTokens': answer.prompt_tokens, 'completionTokens': answer.completion_tokens}


def query_text_of(state):
    """The text of the draft, the same one that was embedded and that the model reads."""
    return query_text(Args(note=state['note'], merchant=state['merchant'], items=state['items']))


def save_turn(state, deps):
    """The one `agentTurns` row and the reply: {categoryId, score, method, alternatives}. `categoryId` and `score` are null when nothing is suggested (the model said none, the user has no
    category to suggest, or there was nothing to embed); `alternatives` are the next two nearest categories after the answer."""
    ranked, choice = state['ranked'], state['choice']
    picked = next((row for row in ranked if row['id'] == choice), None) if choice and choice != NONE else None
    winner = None if choice == NONE else picked or (ranked[0] if ranked else None)
    method = 'llm' if choice else 'embedding'
    shown = lambda row: {'categoryId': row['id'], 'score': round(row['score'], 3)}
    reply = {'categoryId': winner['id'] if winner else None, 'score': round(winner['score'], 3) if winner else None, 'method': method,
             'alternatives': [shown(row) for row in ranked[:3] if row is not winner][:ALTERNATIVES]}
    deps.db['agentTurns'].insert_one({
        'userId': state['userId'], 'channel': 'web', 'threadKey': 'categorize', 'requestId': f"categorize:{state['turnId']}", 'trigger': 'event', 'command': False,
        'question': query_text_of(state) or None, 'standalone': None, 'skill': None, 'retrieval': 'none', 'toolCalls': state['toolCalls'], 'facts': [], 'sources': [], 'followups': [],
        'card': None, 'askBack': None, 'actionId': None, 'answer': reply['categoryId'] or NONE, 'route': 'agent' if choice else 'rules', 'guard': 'pass', 'model': state['model'], 'provider': state['provider'],
        'promptTokens': state['promptTokens'], 'completionTokens': state['completionTokens'], 'steps': state['steps'], 'timingsMs': state['timingsMs'], 'clearedAt': None, 'createdAt': deps.now()})
    return {'reply': reply}


def after_nearest(state):
    return 'llm_choose' if state['allowLlm'] and is_tie(state['ranked']) else 'save_turn'


def build_categorize_graph(deps):
    graph = StateGraph(CategorizeState)
    for fn in (nearest_category, llm_choose, save_turn):
        graph.add_node(fn.__name__, traced(fn, deps))
    graph.add_edge(START, 'nearest_category')
    graph.add_conditional_edges('nearest_category', after_nearest, ['llm_choose', 'save_turn'])
    graph.add_edge('llm_choose', 'save_turn')
    graph.add_edge('save_turn', END)
    return graph.compile()
