# The agent service's HTTP shell (docs/04 §4.11 "Agent service API"): /health without auth, a bearer check on
# every other path (so on all of /v1/), for http and websocket alike, Express's error shape, and a log line that holds
# ids and error classes only.
# POST /v1/turn (T45) runs the question engine of graph.py behind the queue of turn_queue.py; POST /v1/receipt (T71) runs receipt_graph.py behind the same
# queue; POST /v1/categorize (T74) runs categorize_graph behind it too. All of them inherit the bearer check, the error shape and the log line.
# Every one of the three leaves one `turnTraces` row when it ends, whatever the answer was (trace.py, docs/02 §2.13.1): a failed insert is logged by class and never changes the answer.
# The model (docs/02 §2.15): OPENROUTER_API_KEY (Haiku through OpenRouter) or else ANTHROPIC_API_KEY makes the one HaikuModel (llm.py); /health says whether there is a key and whether Anthropic refuses it, and nothing here needs one: with none the rules answer.
# When the service starts (the lifespan below) sync.py copies the skills and tools to MongoDB and embeds the new ones, and versions.py writes the version-0 rows of every prompt, skill and tool
# and loads the active saved versions; a background task looks again every 60 s (docs/02 §2.13.4). POST /v1/config and /v1/config/activate are how an admin's draft is checked, saved and
# made active (Express never writes those rows).
import hashlib
import http
import logging
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from hmac import compare_digest
from typing import Any, Literal

from bson import ObjectId
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from pymongo import MongoClient
from starlette.websockets import WebSocketClose

from .categorize_graph import Unavailable, build_categorize_graph, new_categorize_state
from .config import Settings
from .embedder import load_embedder
from .graph import Deps, Duplicate, build_graph, new_state
from .llm import HaikuModel, HaikuTurn
from .receipt_graph import RateLimited, ReaderUnavailable, build_receipt_graph, new_receipt_state
from .schemas import CategorizeRequest, ReceiptRequest, TurnRequest
from .skills import load_skills
from .sync import sync
from .tools import default_registry
from .trace import Trace, TraceStore, base64_size, image_note
from .turn_queue import Busy, TurnQueue
from .usage import Usage
from .versions import ConfigInvalid, ConfigStore, NotFound, public

log = logging.getLogger('uvicorn.error')  # the container log; uvicorn's own access log is off (Dockerfile)
REQUEST_ID = re.compile(r'[A-Za-z0-9:._-]{1,128}')  # Express sends the chat reference <platform>:<chatId>:<messageId>
RELOAD_LOOK_SECONDS = 5  # how often the background task asks the config store whether 60 seconds have passed


class ConfigDraft(BaseModel):
    """POST /v1/config from Express's POST /api/admin/config/:kind/:key: the admin's draft. `body` is a prompt's text, a skill's fields or a tool's `{enabled, timeoutMs}`; the check is versions.py's."""
    model_config = ConfigDict(extra='forbid')
    kind: Literal['prompt', 'skill', 'tool']
    key: str = Field(min_length=1, max_length=100, pattern=r'^[A-Za-z0-9_.-]+$')
    body: Any
    note: str | None = Field(None, max_length=200)
    authorId: str | None = Field(None, pattern=r'^[0-9a-f]{24}$')


class ConfigActivate(BaseModel):
    """POST /v1/config/activate: a roll back to an older version, or `version: 0` to reset to the files."""
    model_config = ConfigDict(extra='forbid')
    kind: Literal['prompt', 'skill', 'tool']
    key: str = Field(min_length=1, max_length=100, pattern=r'^[A-Za-z0-9_.-]+$')
    version: int = Field(ge=0, le=1_000_000)
    authorId: str | None = Field(None, pattern=r'^[0-9a-f]{24}$')


def error_response(status, code, message, details=None):
    """Express's error shape (docs/04 §4.5): { error: { code, message, details? } }."""
    body = {'code': code, 'message': message}
    if details:
        body['details'] = details
    return JSONResponse({'error': body}, status_code=status)


def same_secret(received, expected):
    """Constant time. Both sides are hashed first, so the length of the secret is not leaked and non-ASCII is fine."""
    if not received or not expected:
        return False
    return compare_digest(hashlib.sha256(received.encode()).digest(), hashlib.sha256(expected.encode()).digest())


def bearer_token(headers):
    scheme, _, token = headers.get('authorization', '').partition(' ')
    return token if scheme == 'Bearer' else None


class RequireSecret:
    """Only /health is open. Everything else needs the secret, also a path no route owns yet, so a route added later
    cannot be forgotten and the tunnel never shows a 404 to a stranger. Pure ASGI, not @app.middleware('http'), because
    that one never sees a websocket: a websocket route would otherwise be open."""

    def __init__(self, app, secret):
        self.app, self.secret = app, secret

    async def __call__(self, scope, receive, send):
        # A "lifespan" scope (start and stop of the server) is neither: it has no path and goes straight through.
        guarded = scope['type'] in ('http', 'websocket') and scope['path'] != '/health'
        if guarded and not same_secret(bearer_token(Headers(scope=scope)), self.secret):
            if scope['type'] == 'websocket':
                await WebSocketClose(1008)(scope, receive, send)  # refused before the handshake: the client sees a 403
            else:
                await error_response(401, 'UNAUTHENTICATED', 'Bad or missing agent secret')(scope, receive, send)
            return
        await self.app(scope, receive, send)


def create_app(settings=None, embedder=None, *, now=None, skills=None, queue=None, config_clock=None, anthropic_http_client=None):
    """The service. The keyword arguments are for tests: a fixed clock, other skills, a smaller queue, the clock of the 60 s config reload, an `httpx2` client whose transport
    stands in for api.anthropic.com (the real Haiku client runs against it)."""
    settings = settings or Settings.from_env()  # raises ConfigError: the service refuses to start
    embedder = embedder or load_embedder(settings)  # the real one loads bge-m3 here, so it is loaded when we answer
    # pymongo's own DEBUG log writes every command and reply (the user's question, the ids, the amounts): keep it off even
    # when someone turns DEBUG on for the rest. Our logs hold ids, node names, times and error classes only.
    logging.getLogger('pymongo').setLevel(logging.WARNING)
    registry = default_registry()
    skills = skills if skills is not None else load_skills(registry)  # a skill file that is wrong stops the start
    mongo = MongoClient(settings.mongodb_uri_agent, tz_aware=True)  # aware datetimes: no host time zone can move a day
    deps = Deps(db=mongo.get_default_database(), skills=skills, registry=registry, now=now or (lambda: datetime.now(timezone.utc)),
                embedder=embedder)
    if key := settings.openrouter_api_key or settings.anthropic_api_key:  # no key: no client is even built, so nothing can reach Anthropic, and the rules answer (docs/02 §2.15)
        deps.usage = Usage(deps.db, deps.now, settings.haiku_model)
        deps.haiku = HaikuModel(key, settings.haiku_model, deps.usage, openrouter=bool(settings.openrouter_api_key), http_client=anthropic_http_client)
    graph = build_graph(deps)
    receipt_graph = build_receipt_graph(deps)
    categorize_graph = build_categorize_graph(deps)
    queue = queue or TurnQueue()
    traces = TraceStore(deps.db, settings.trace_max_mb)
    config = ConfigStore(deps, **({'clock': config_clock} if config_clock else {}))

    def record(trace, **ending):
        """The request ended: write its row. Nothing that goes wrong here reaches the caller; the log has the class only."""
        try:
            app.state.traces.write(trace.finish(**ending))
        except Exception as exc:
            log.error('request=%s node=trace error=%s', trace.turn_id, type(exc).__name__)

    def refuse(trace, status, code, message, reason):
        """An error the agent answers itself (busy, a repeat, a limit, a reader that does not answer): the trace says so, then the caller gets Express's error shape."""
        record(trace, status=code, reason=reason, response={'error': {'code': code, 'message': message}})
        return error_response(status, code, message)

    def start():
        embedded = sync(deps)  # nothing is served until it is done; a database or an embedder that fails stops the start
        config.start()  # the version-0 rows and the active saved versions: left out, logged by class, when the host has not run setup or widened the role yet
        return embedded  # {skills, tools}: how many rows were embedded

    @asynccontextmanager
    async def lifespan(app):
        start()
        stop = threading.Event()

        def look():  # every 60 s the active versions are compared with the ones loaded (the store keeps the time; this only asks often)
            while not stop.wait(RELOAD_LOOK_SECONDS):
                config.tick()

        threading.Thread(target=look, name='config-reload', daemon=True).start()
        yield
        stop.set()
        mongo.close()

    # No /docs, /redoc or /openapi.json: the tunnel would show them without a secret.
    app = FastAPI(title='sochitieu-agent', docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.settings, app.state.embedder, app.state.mongo = settings, embedder, mongo
    app.state.deps, app.state.graph, app.state.queue, app.state.receipt_graph = deps, graph, queue, receipt_graph
    app.state.categorize_graph = categorize_graph
    app.state.traces, app.state.config = traces, config
    app.state.sync = start  # what the lifespan runs: tests that do not enter it call this

    # Added first, so it sits inside the logger below (the last one added is the outermost): a 401 is logged too.
    app.add_middleware(RequireSecret, secret=settings.agent_secret)

    @app.middleware('http')
    async def log_and_hide_errors(request: Request, call_next):
        request_id = request.headers.get('x-request-id', '')
        request_id = request_id if REQUEST_ID.fullmatch(request_id) else uuid.uuid4().hex
        request.state.request_id = request_id  # the turn's log lines carry it too
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception as exc:  # a bug: say nothing about it to the caller, log the class only
            log.error('request=%s node=http error=%s', request_id, type(exc).__name__)
            response = error_response(500, 'INTERNAL', 'Internal server error')
        response.headers['X-Request-Id'] = request_id
        log.info('request=%s node=http status=%s ms=%d', request_id, response.status_code,
                 (time.perf_counter() - started) * 1000)
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        code = {404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED'}.get(exc.status_code, 'BAD_REQUEST')
        message = (f'Route {request.method} {request.url.path} not found' if exc.status_code == 404
                   else http.HTTPStatus(exc.status_code).phrase)
        return error_response(exc.status_code, code, message)

    @app.exception_handler(RequestValidationError)
    async def invalid_input(request: Request, exc: RequestValidationError):
        # Path and rule only: the value that failed may be the user's text.
        details = [{'path': '.'.join(str(part) for part in e['loc'][1:]), 'issue': e['type']} for e in exc.errors()]
        return error_response(422, 'VALIDATION_ERROR', 'Invalid input', details)

    @app.post('/v1/turn')
    def turn(body: TurnRequest, request: Request):
        # A plain `def`: FastAPI runs it in a thread, so pymongo and the graph never block the event loop.
        started = time.monotonic()
        turn_id = request.state.request_id
        trace = Trace('turn', turn_id, request_id=body.requestId, user_id=ObjectId(body.userId), request=body.model_dump(mode='json'), trigger=body.trigger, channel=body.channel,
                      thread_key=body.threadKey, language=body.language, action_id=ObjectId(body.actionId) if body.actionId else None, now=deps.now(), versions=config.version)
        try:
            with queue.slot():
                state = graph.invoke(new_state(body, turn_id, deps, started, trace))
        except Busy:
            return refuse(trace, 503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment', 'Busy')
        except Duplicate:
            return refuse(trace, 409, 'DUPLICATE', 'This request was already answered', 'Duplicate')
        except Exception as crash:
            # A crash after ingress leaves a row with no answer, and the redelivery would then be refused as a duplicate.
            with suppress(Exception):
                deps.db['agentTurns'].delete_one({'userId': ObjectId(body.userId), 'requestId': body.requestId, 'answer': None})
            record(trace, status='INTERNAL', reason=type(crash).__name__, response={'error': {'code': 'INTERNAL', 'message': 'Internal server error'}})
            raise
        reply = {'route': state['route'], 'text': state['answer'], 'lang': state['lang'], 'facts': state['facts'], 'sources': state['sources'],
                 'followups': state['followups'], 'steps': state['steps'], 'timingsMs': state['timingsMs']}
        reply |= {key: state[key] for key in ('action', 'card') if state[key]}
        record(trace, response=reply, state=state)
        return reply

    @app.post('/v1/receipt')
    def receipt(body: ReceiptRequest, request: Request):
        # The gate of a receipt is Express's global one (`allowLlm`) and a key to ask Haiku with; the user's own switch and the question caps do not apply (docs/02 §2.15.2).
        # A closed gate is a 503 with no model call and no row, whatever else is wrong with the user (no receiptReads row: the trace is the only thing it leaves).
        turn_id = request.state.request_id
        sent = body.model_dump(mode='json') | {'image': image_note(base64_size(body.image), body.mime)}  # the photo is never stored: its placeholder is
        trace = Trace('receipt', turn_id, request_id=body.requestId, user_id=ObjectId(body.userId), request=sent, now=deps.now(), versions=config.version)
        haiku = HaikuTurn(deps.haiku, trace)
        if not body.allowLlm or not haiku.open():  # no key to read the photo with
            return refuse(trace, 503, 'AGENT_UNAVAILABLE', 'Receipt reading is not available', 'ModelOff')
        try:
            with queue.slot():  # the turns' queue
                state = receipt_graph.invoke(new_receipt_state(body, turn_id, time.monotonic(), trace, haiku))
        except Busy:
            return refuse(trace, 503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment', 'Busy')
        except RateLimited:
            return refuse(trace, 429, 'RATE_LIMITED', 'Too many receipts today, try again tomorrow', 'RateLimited')
        except ReaderUnavailable:
            return refuse(trace, 503, 'AGENT_UNAVAILABLE', 'The receipt reader is not answering', 'ReaderUnavailable')
        except Exception as crash:
            record(trace, status='INTERNAL', reason=type(crash).__name__, response={'error': {'code': 'INTERNAL', 'message': 'Internal server error'}})
            raise
        record(trace, response=state['reply'], state=state)
        return state['reply']

    @app.post('/v1/categorize')
    def categorize(body: CategorizeRequest, request: Request):
        # A suggestion is neither a question nor a receipt: no cap, and its row is `trigger: event`, so it never uses up the question cap. It waits in the same queue as the turns.
        turn_id = request.state.request_id
        trace = Trace('categorize', turn_id, request_id=body.requestId, user_id=ObjectId(body.userId), request=body.model_dump(mode='json'), now=deps.now(), versions=config.version)
        try:
            with queue.slot():
                state = categorize_graph.invoke(new_categorize_state(body, time.monotonic(), turn_id, trace, HaikuTurn(deps.haiku, trace)))
        except Busy:
            return refuse(trace, 503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment', 'Busy')
        except Unavailable:
            return refuse(trace, 503, 'AGENT_UNAVAILABLE', 'The category suggestion is not available', 'Unavailable')
        except Exception as crash:
            record(trace, status='INTERNAL', reason=type(crash).__name__, response={'error': {'code': 'INTERNAL', 'message': 'Internal server error'}})
            raise
        record(trace, response=state['reply'], state=state)
        return state['reply']

    @app.post('/v1/config')
    def save_config(body: ConfigDraft):
        """Check an admin's draft with the code that loads the files, write it as the next version and make it active (docs/04 §4.11). A bad draft is 422 CONFIG_INVALID with the reason (never the draft)."""
        try:
            row = config.save(body.kind, body.key, body.body, body.note, ObjectId(body.authorId) if body.authorId else None)
        except ConfigInvalid as bad:
            return error_response(422, 'CONFIG_INVALID', bad.reason, [{'field': bad.field, 'issue': bad.reason}] if bad.field else [{'issue': bad.reason}])
        except NotFound:
            return error_response(404, 'NOT_FOUND', 'No such prompt, skill or tool')
        return public(row)

    @app.post('/v1/config/activate')
    def activate_config(body: ConfigActivate):
        """Roll back to an older version, or reset to the files (version 0). Only flips which version is active."""
        try:
            return config.activate(body.kind, body.key, body.version, body.authorId)
        except NotFound:
            return error_response(404, 'NOT_FOUND', 'No such prompt, skill or tool, or no such version of it')

    @app.get('/health')
    def health():
        # `haiku` (docs/02 §2.15.2): `not_configured` without a key, `failing` while Anthropic refuses it (the last call ended with a 4xx that is not llm.TRANSIENT: 400, 401, 403, 404…; `haikuError` says "400 invalid_request_error"),
        # else `ok`. It makes no call to Anthropic: `failing` is what the last call said. `embedder` is `ok` once the service has started (it loads bge-m3, on the GPU when there is one, before it
        # serves). No user data and no secret here, ever.
        haiku = {'haiku': 'not_configured'} if deps.haiku is None else {'haiku': 'failing', 'haikuError': deps.haiku.failing} if deps.haiku.failing else {'haiku': 'ok'}
        return {'embedder': 'ok', 'model': settings.haiku_model, **haiku}

    return app
