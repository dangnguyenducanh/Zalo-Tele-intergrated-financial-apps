# The receipt graph (docs/02 §2.6 and §2.11.3 "Two small graphs", docs/04 §4.11 "Receipts and categories"): POST /v1/receipt runs one photo through
#
#   ingress → read_receipt → check_total → reconcile → save_turn
#
# `ingress` counts today's reads (30 a user a Vietnam day); `read_receipt` runs the tool of that name, the only place the photo is shown to the model, and gets
# its four reads (tools/read_receipt.py: the direct read, a copy of the printed money lines, a transcript and the printed numbers); `check_total` is CODE: the
# amount to pay is shown only when §2.6's rules say so (the picker of the Qwen receipt service, which this reuses as it is, and its check that the paper prints
# the amount), never because the model said so; `reconcile` cleans the items and says whether they add up to the total; `save_turn`
# writes the one receiptReads row (never the image) and builds the reply: the receipt, or {error: NO_TOTAL | UNREADABLE}. A model that gives no answer at all
# (down, too slow, an error status, no time left) is not a read: ReaderUnavailable, a 503, no row. Decision D29: the gate of a receipt is Express's global
# one (`allowLlm`) and a model to ask; the user's own "Trợ lý" switch, the channel and the question caps do not apply.
# Logs: the turn id, the node, the time and an error word, as everywhere in this service; never the photo, a name, an item or a figure.
import logging
import time
from typing import Any, TypedDict

from bson import ObjectId
from langgraph.graph import END, START, StateGraph

from . import llm
from .graph import day_start, traced
from .receipts.picker import choose_total, fold, goods_subtotal_only, is_foot_line, is_money, printed_amounts, receipt_date
from .tools.period import VN
from .tools.registry import ToolContext
from .tools.scope import MAX_TIME_MS
from .trace import attach

log = logging.getLogger('uvicorn.error')
RECEIPT_CAP = 30  # reads per user per Vietnam day (docs/02 §2.11.4), counted from receiptReads
RECEIPT_SECONDS = 60  # the time a read has: Express waits 60 s for it
TOLERANCE = 1000  # VND: line items that add up to the total within this "match" (KIE's tolerance, the same as the Qwen receipt service)
DONG = {'', 'vnd', 'd', 'dong'}  # `currency` as it is printed, folded (fold): VND, VNĐ, đ, đồng; nothing printed is the dong too


class RateLimited(Exception):
    """The user has read 30 receipts today: 429 RATE_LIMITED."""


class ReaderUnavailable(Exception):
    """The model gave no answer (down, too slow, an error status, no time left): 503 AGENT_UNAVAILABLE. Nothing was read, so no row."""


class ReceiptState(TypedDict, total=False):
    turnId: str  # the request id the log lines carry
    userId: ObjectId
    platform: str
    fileRef: str
    image: str  # the photo as a data URL: held in memory for the model call, never written or logged
    started: float
    deadline: float
    trace: Any  # the request's trace (trace.py)
    assistantModel: str  # the user's choice (qwen | auto | haiku)
    models: Any  # llm.Ordered: Qwen and Haiku in the user's order (docs/02 §2.14.2)
    reader: str  # qwen | haiku: the model whose read the reply is made from
    model: str | None  # its served name
    reading: Any  # tools.read_receipt.Reading (the direct read); None when the model's reply was not the asked JSON
    lines: list  # the copy of the printed money lines: [{label, amount}]
    transcript: list  # the verbatim re-read, one text per printed line
    numbers: list  # the second re-read: the printed numbers as text
    error: str | None  # NO_TOTAL | UNREADABLE
    total: int | None
    items: list
    consistent: bool
    reply: dict
    steps: list
    timingsMs: list


def check_total(reading, lines, transcript=(), numbers=()):
    """The amount to pay that a read shows, or None (§2.6's "payable total only": a blank costs the owner a few taps, a wrong amount becomes a draft).
    The rules are the picker's (receipts/picker.py): the model's total must be the amount of a copied line whose label names a total or an amount to pay, with
    nothing disputing it and nothing printed below it changing it; a year, a date, a phone number, a tax code or an invoice number is no such line, and neither
    are change, cash, savings, a goods subtotal, VAT, points or the amount in words. The verbatim transcript can take a total away (an amount it prints only as cash
    or change) and can only show the amount as the goods subtotal, never as the total (the total below it is torn off). When the model read no total, the copied
    lines can still show one: the single amount that passes the same rules. The amount must then be printed: in the transcript, or else in the list of numbers
    (a total that no re-read shows is most likely made up, such as the sum of the items of a torn receipt). Another currency is never VND."""
    if fold(reading.currency).strip(' .') not in DONG:
        return None
    total = choose_total(reading.total_payable, lines, transcript)
    if total is None and reading.total_payable is None:
        shown = {amount for amount in {line['amount'] for line in lines} if choose_total(amount, lines, transcript)}
        total = shown.pop() if len(shown) == 1 else None
    if total is None or goods_subtotal_only(total, transcript):
        return None
    return total if total in printed_amounts(transcript) or total in printed_amounts(numbers) else None


def clean_items(items):
    """The line items as the reply has them: a name and a money amount each, the foot of the receipt (the total, the cash, the change) left out, a quantity of
    1 when none is printed or it is not a count, a unit price only when it is money."""
    cleaned = []
    for item in items:
        name = item.name.strip()
        if name and is_money(item.amount) and not is_foot_line(name):
            quantity = item.quantity if item.quantity and 0 < item.quantity < 1e6 else 1
            cleaned.append({'name': name, 'quantity': int(quantity) if quantity == int(quantity) else quantity,
                            'unitPrice': item.unitPrice if is_money(item.unitPrice) else None, 'amount': item.amount})
    return cleaned


def new_receipt_state(request, turn_id, started=None, trace=None, models=None):
    """The first state of a read, from a ReceiptRequest. `started` is when the request arrived: its 60 seconds run from there. `trace` is the request's trace (trace.py). `models` is the
    request's llm.Ordered (the user's choice of Qwen and Haiku)."""
    started = started if started is not None else time.monotonic()
    return ReceiptState(turnId=turn_id, userId=ObjectId(request.userId), platform=request.platform, fileRef=request.fileRef,
                        image=f'data:{request.mime};base64,{request.image}', started=started, deadline=started + RECEIPT_SECONDS, assistantModel=request.assistantModel, models=models, reader='qwen', model=None,
                        reading=None, error=None,
                        lines=[], transcript=[], numbers=[], total=None, items=[], consistent=False, reply=None, steps=[], timingsMs=[], trace=trace)


# ---- nodes ----

def ingress(state, deps):
    """The daily cap: 30 reads a user a Vietnam day. A refused or a failed read is no read and leaves no row, so it does not count."""
    used = deps.db['receiptReads'].count_documents({'userId': state['userId'], 'createdAt': {'$gte': day_start(deps.now())}}, maxTimeMS=MAX_TIME_MS)
    # ponytail: the row is written when the read ends, so reads that start together at 29 can all pass (the queue holds 24 at most); fine for a GPU guard
    if used >= RECEIPT_CAP:
        raise RateLimited
    return {}


def read_receipt(state, deps):
    """Run the tool for each model of the user's order until one gives a total (docs/02 §2.14.2): the photo and the model go in the tool's context, not in its arguments. A model that gives no
    answer at all (down, too slow, an error status, a refusal) or whose reply is not the asked JSON, and a read that ends with no payable total (check_total: the same rules for both models,
    code and never the model's say), makes the next model of the order read the photo again from the start, with the same four asks, when 3 s of the 60 are left. Qwen alone is the order
    of a user on `qwen`. The result is the last read that answered; no read at all is UNREADABLE when a model answered with no JSON, else ReaderUnavailable."""
    models = state.get('models') or llm.Models(deps.chat_model, deps.haiku).turn(state['assistantModel'], state.get('trace'))  # a state made without them (a test): the user's order from the request
    calls, kept, unreadable = [], None, False
    names = models.names()
    for place, name in enumerate(names):
        if place and state['deadline'] - time.monotonic() < llm.FALLBACK_LEFT:
            break
        client = models.client(name)  # the four asks, with the photo as its placeholder, go in the trace
        context = ToolContext(user_id=state['userId'], today=deps.now().astimezone(VN).date(), language='vi', deadline=state['deadline'], db=deps.db, now=deps.now(),
                              image=state['image'], model=client)
        result = deps.registry.call('read_receipt', {}, {}, context)
        reason = result.error or result.data.get('failed')  # the registry's failure is an error class, the tool's own a reason word
        calls.append({'tool': 'read_receipt', 'args': {}, 'ok': not reason, 'ms': result.ms, 'resultSummary': '' if reason else 'photo read', **({'error': f'{reason} ({name})' if len(names) > 1 else reason} if reason else {})})
        later = names[place + 1] if place + 1 < len(names) else None
        if reason:
            log.error('request=%s node=read_receipt error=%s', state['turnId'], reason)
            unreadable = unreadable or reason == 'not_json'
            continue
        read = {key: result.data[key] for key in ('reading', 'lines', 'transcript', 'numbers')}
        kept = {**read, 'reader': name, 'model': client.model}
        if check_total(read['reading'], read['lines'], read['transcript'], read['numbers']) or later is None:
            break
        if state.get('trace') is not None:
            state['trace'].degraded.append({'node': 'read_receipt', 'reason': f'NO_TOTAL → {later}'})  # this read showed no payable total: the next model reads it again
    attach(state, toolCalls=calls)
    if kept:
        return kept
    if unreadable:
        return {'error': 'UNREADABLE'}
    raise ReaderUnavailable


def pick_total(state, deps):
    """check_total (the node is named for the rule): the amount to pay, or NO_TOTAL."""
    if state['error']:
        return {}
    total = check_total(state['reading'], state['lines'], state['transcript'], state['numbers'])
    return {'total': total} if total else {'error': 'NO_TOTAL'}


def reconcile(state, deps):
    """The items cleaned, and whether they add up to the total (within TOLERANCE). The items are kept when there is no total, for the row."""
    if state['reading'] is None:
        return {}
    items = clean_items(state['reading'].items)
    return {'items': items, 'consistent': bool(state['total'] and items) and abs(sum(item['amount'] for item in items) - state['total']) <= TOLERANCE}


def save_turn(state, deps):
    """The one receiptReads row (docs/03 §3.7): what was read, never the image. Then the reply."""
    reading, error, total = state['reading'], state['error'], state['total']
    ms = round((time.monotonic() - state['started']) * 1000)
    merchant, date = ((reading.merchant or '').strip(), receipt_date(reading.date)) if reading else (None, None)
    confidence = reading.confidence if reading else None
    deps.db['receiptReads'].insert_one({
        'userId': state['userId'], 'platform': state['platform'], 'fileRef': state['fileRef'], 'reader': state['reader'], 'total': total, 'merchant': merchant, 'date': date,
        'itemsCount': len(state['items']), 'reconciliation': {'isConsistent': state['consistent']}, 'confidence': confidence, 'ms': ms, 'error': error, 'createdAt': deps.now()})
    reply = {'error': error} if error else {
        'total': total, 'merchant': merchant, 'date': date, 'items': state['items'], 'currency': 'VND', 'confidence': confidence,
        'reconciliation': {'isConsistent': state['consistent']}, 'model': state['model'], 'ms': ms}
    return {'reply': reply}


NODES = [('ingress', ingress), ('read_receipt', read_receipt), ('check_total', pick_total), ('reconcile', reconcile), ('save_turn', save_turn)]


def build_receipt_graph(deps):
    graph = StateGraph(ReceiptState)
    for name, fn in NODES:
        graph.add_node(name, traced(fn, deps, name))
    graph.add_edge(START, 'ingress')
    for (before, _), (after, _) in zip(NODES, NODES[1:]):
        graph.add_edge(before, after)
    graph.add_edge('save_turn', END)
    return graph.compile()
