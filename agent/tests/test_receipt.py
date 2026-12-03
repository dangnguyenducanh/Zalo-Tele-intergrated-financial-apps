# T71: the agent reads a receipt (docs/02 §2.6 steps 2-5 and §2.11.4, docs/04 §4.11 "Agent service API", docs/07 §7.9.2 *check_total* and *caps*, §7.9.3 *receipt path*).
# The real agent.llm.HaikuModel runs against fake_anthropic.FakeAnthropic, so the request we send and the answer we read are the real ones; no GPU, no weights, no socket.
# A read is four asks of the model at once (agent/tools/read_receipt.py): the direct read (`Reading`: the shop, the date, the items, the payable total as the model read
# it), a copy of the printed money lines with their labels, a verbatim transcript and the printed numbers. `reading()` below is what the fake model "sees" on the paper;
# `script_read()` turns it into the four answers. Which total is shown is code's call (`check_total`), never the model's.
import base64
import json
import logging
import time
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import anthropic
import pytest
from bson import json_util
from fastapi.testclient import TestClient

from agent import prompts
from agent.receipt_graph import RECEIPT_CAP, ReaderUnavailable, check_total, new_receipt_state
from agent.schemas import MAX_IMAGE_BASE64, ReceiptRequest
from agent.sync import tool_fields
from agent.tools import default_registry
from agent.tools.read_receipt import Lines, Numbers, Reading, Transcript
from agent.tools.registry import ToolContext
from agent.turn_queue import TurnQueue
from fake_anthropic import MODEL, FakeAnthropic, task_of, window_over
from turn_helpers import NOW, make_user

JPEG = b'\xff\xd8\xff\xe0\x00\x10JFIF\x00' + b'photo of a receipt ' * 40
PNG = b'\x89PNG\r\n\x1a\n' + b'photo of a receipt ' * 40
JPEG_B64 = base64.b64encode(JPEG).decode()
STEPS = ['ingress', 'read_receipt', 'check_total', 'reconcile', 'save_turn']
ROW_FIELDS = {'_id', 'userId', 'platform', 'fileRef', 'reader', 'total', 'merchant', 'date', 'itemsCount', 'reconciliation', 'confidence', 'ms', 'error', 'createdAt'}
COFFEE, ROLL = {'name': 'Cà phê sữa đá', 'quantity': 2, 'unitPrice': 29_000, 'amount': 58_000}, {'name': 'Bánh mì', 'quantity': 1, 'unitPrice': 42_000, 'amount': 42_000}


ASKS = 4  # the chat completions of one read: the direct read, the copied lines, the transcript, the numbers


def reading(total, *lines, **fields):
    """What is on the paper and what the direct read made of it: the total it read, the printed money lines (label, amount) and the line items."""
    return {'merchant': 'Highlands Coffee', 'address': None, 'date': '25/11/2026', 'currency': 'VND', 'total_payable': total, 'lines': [{'label': label, 'amount': amount} for label, amount in lines],
            'items': [], 'confidence': 0.9} | fields


def printed(amount):
    return f'{amount:,}'.replace(',', '.')


def answers(paper):
    """The four answers of the fake model to a `reading()`: the direct read (without the lines), the copy, a transcript with every line as printed, the numbers."""
    return {'receipt': {key: value for key, value in paper.items() if key != 'lines'}, 'lines': {'lines': paper['lines']},
            'transcript': {'text_lines': [f"{line['label']} {printed(line['amount'])}" for line in paper['lines']]}, 'numbers': {'numbers': [printed(line['amount']) for line in paper['lines']]}}


def script_read(claude, paper):
    claude.script.update(answers(paper))


CLEAN = reading(100_000, ('Tổng cộng', 100_000), ('Tiền khách đưa', 200_000), ('Tiền thừa', 100_000), items=[COFFEE, ROLL])


def check(total, *lines, transcript=None, numbers=(), **fields):
    """check_total over a paper whose transcript prints every line (or the given one)."""
    paper = reading(total, *lines, **fields)
    return check_total(Reading(**answers(paper)['receipt']), paper['lines'], answers(paper)['transcript']['text_lines'] if transcript is None else transcript, numbers)


def body_of(user, **fields):
    """A /v1/receipt body the way Express sends it."""
    return {'userId': str(user), 'image': JPEG_B64, 'mime': 'image/jpeg', 'platform': 'telegram', 'fileRef': 'AgACAgUAAxkBAAIB-photo', 'allowLlm': True} | fields


@pytest.fixture
def desk(turn_app, world, auth):
    """A user, an app whose model is the fake Anthropic (answering a clean receipt) and a clock a test can move."""
    user = make_user(world)
    claude, clock = FakeAnthropic(), {'now': NOW}
    script_read(claude, CLEAN)
    app = turn_app(model=claude, now=lambda: clock['now'])
    return SimpleNamespace(user=user, app=app, client=TestClient(app), claude=claude, auth=auth, clock=clock, world=world, make=turn_app)


def read(desk, user=None, **fields):
    return desk.client.post('/v1/receipt', json=body_of(user or desk.user, **fields), headers=desk.auth)


def through(desk, user=None, started=None, **fields):
    """The same read, through the compiled receipt graph itself: the final state shows the steps."""
    request = ReceiptRequest(**body_of(user or desk.user, **fields))
    return desk.app.state.receipt_graph.invoke(new_receipt_state(request, 'receipt-1', started))


def rows(agent_db, user=None):
    return list(agent_db['receiptReads'].find({'userId': user} if user else {}))


def code_of(response):
    return response.json()['error']['code']


def seed_reads(world, user, count, at, error=None):
    world['receiptReads'].insert_many([{'userId': user, 'platform': 'web', 'fileRef': f'old-{n}', 'reader': 'qwen', 'total': 50_000, 'merchant': 'Quán cũ', 'date': '', 'itemsCount': 0,
                                        'reconciliation': {'isConsistent': False}, 'confidence': 0.5, 'ms': 4000, 'error': error, 'createdAt': at} for n in range(count)])


# ---- TC-F14-270, TC-F14-271: check_total, the payable total only (docs/02 §2.6) ----

def test_check_total_accepts_a_total_on_a_total_line_a_payment_line_after_vat_and_a_missing_one_the_paper_shows():
    """TC-F14-270 check_total: the model's total is on a TỔNG CỘNG line; on a THANH TOÁN line after VAT; missing, while a payable line after the VAT line shows it: the payable total is returned"""
    assert check(100_000, ('Cà phê', 58_000), ('Bánh mì', 42_000), ('TỔNG CỘNG', 100_000), ('Tiền khách đưa', 200_000), ('Tiền thừa', 100_000)) == 100_000
    assert check(108_000, ('Tiền hàng', 100_000), ('VAT 8%', 8_000), ('THANH TOÁN', 108_000)) == 108_000
    assert check(108_000, ('Tiền hàng', 100_000), ('VAT 8%', 8_000), ('Thành tiền sau VAT', 108_000), ('THANH TOÁN', 108_000)) == 108_000
    assert check(None, ('Tiền hàng', 100_000), ('VAT 8%', 8_000), ('Cần thanh toán', 108_000)) == 108_000  # missing: the line that says "to pay" after the VAT
    assert check(None, ('Tiền hàng', 100_000), ('VAT 8%', 8_000), ('THANH TOÁN', 108_000)) == 108_000
    assert check(None, ('Tổng cộng', 86_000), ('Tiền mặt', 100_000), ('Tiền thừa', 14_000)) == 86_000
    assert check(45_000, ('Item', 45_000), ('TOTAL', 45_000)) == 45_000  # a receipt in English
    for currency in ('VND', 'vnd', 'đ', 'VNĐ', 'đồng', ''):  # the dong written the ways it is printed
        assert check(100_000, ('Tổng cộng', 100_000), currency=currency) == 100_000, currency


def test_check_total_never_guesses_a_year_a_date_a_phone_number_a_leading_zero_an_invoice_number_or_nothing():
    """TC-F14-271 check_total: a year, a date, a phone number, a number with a leading zero, an invoice number and nothing money-shaped give no total, and so do the rules of §2.6 (goods subtotal, change, cash, VAT below, two totals, another currency)"""
    paper = (('Tổng cộng', 86_000),)
    refused = {
        'year': (2026, ('Ngày 25/11/2026', 2026), *paper),
        'date': (25_112_026, ('Ngày', 25_112_026), *paper),
        'phone': (901_234_567, ('ĐT: 0901234567', 901_234_567), *paper),
        'leading zero': (4829, ('Số HĐ: 0004829', 4829), *paper),
        'invoice number': (4829, ('Số hóa đơn', 4829), *paper),
        'tax code': (310_123_456, ('MST', 310_123_456), *paper),
        'a total the paper does not print': (96_000, *paper),
        'nothing money-shaped': (None, ('Cảm ơn quý khách', 0)),
        'no lines at all': (None,),
        'zero': (0, ('Tổng cộng', 0)),
        'negative': (-86_000, ('Tổng cộng', -86_000)),
        'goods subtotal only': (100_000, ('Tổng tiền hàng', 100_000)),
        'the change': (14_000, ('Tổng cộng', 86_000), ('Tiền thừa', 14_000)),
        'the cash handed over': (100_000, ('Tổng cộng', 86_000), ('Tiền khách đưa', 100_000)),
        'a VAT line below that changes it': (100_000, ('Tổng cộng', 100_000), ('VAT 8%', 8_000)),
        'two totals that disagree': (86_000, ('Tổng cộng', 86_000), ('Tổng thanh toán', 96_000)),
        'a fee below it': (86_000, ('Tổng cộng', 86_000), ('Phí giao hàng', 10_000)),
        'a label that names no total': (86_000, ('Thành tiền', 86_000)),
        'the amount in words': (86_000, ('Số tiền bằng chữ', 86_000)),
        'missing, two payable lines that differ': (None, ('Cần thanh toán', 86_000), ('Tổng cộng', 96_000)),
    }
    for name, (total, *lines) in refused.items():
        assert check(total, *lines) is None, name
    assert check(25, ('Total (USD)', 25), currency='USD') is None and check(100_000, ('Tổng cộng', 100_000), currency='USD') is None  # another currency is never VND
    assert check(100_000, ('Tổng cộng', 100_000), currency='EUR') is None and check(100_000, ('Tổng cộng', 100_000), currency='???') is None


def test_check_total_asks_the_transcript_and_the_numbers_whether_the_paper_prints_the_amount():
    """TC-F14-313 check_total with the verbatim reads: a total that no transcript and no list of numbers prints is blank (most likely made up), one the numbers print is kept, one the transcript prints only as the goods subtotal is blank, and an amount the transcript prints as the cash handed over loses the total label the copy gave it"""
    paper = (('Tổng cộng', 100_000),)
    assert check(100_000, *paper, transcript=['Cà phê 58.000', 'Tổng cộng 100.000']) == 100_000
    assert check(100_000, *paper, transcript=['Cà phê 58.000', 'Bánh mì 42.000']) is None  # printed nowhere in the transcript, and the numbers say nothing
    assert check(100_000, *paper, transcript=[], numbers=['58.000', '100.000']) == 100_000  # the second re-read shows it
    assert check(100_000, *paper, transcript=['Cà phê 58.000'], numbers=['58.000', '42.000']) is None
    assert check(100_000, ('Tổng cộng', 100_000), transcript=['Tổng tiền hàng 100.000']) is None  # printed only as the goods subtotal: the total below it is torn off
    assert check(100_000, ('Cần thanh toán', 100_000), transcript=['Tiền khách đưa 100.000', 'Tiền thừa 0']) is None  # the transcript says that amount is the cash
    assert check(None, ('Cần thanh toán', 108_000), transcript=['Cần thanh toán 108.000']) == 108_000  # no total read: the copy shows it and the transcript prints it
    assert check(None, ('Cần thanh toán', 108_000), transcript=[], numbers=[]) is None  # ...but nothing prints it: blank
    assert check(385_300, ('Mặt hàng', 114_700), ('TỔNG TIỀN PHẢI T. TOÁN', 114_700), ('TIỀN TRẢ LẠI', 385_300)) is None  # a total that is only the change: the copy's payable line does not replace it (the direct read must agree)
    assert check(114_700, ('Mặt hàng', 114_700), ('TỔNG TIỀN PHẢI T. TOÁN', 114_700), ('TIỀN KHÁCH TRẢ', 114_700), ('TIỀN MẶT', 500_000), ('TIỀN TRẢ LẠI', 385_300)) == 114_700


# ---- TC-F14-272, TC-F14-273: receipt path ----

def test_a_clean_receipt_gives_the_total_the_items_and_one_row_and_items_that_do_not_add_up_are_flagged(desk, agent_db):
    """TC-F14-272 receipt path: a clean receipt goes ingress, read_receipt, check_total, reconcile, save_turn and gives {total, merchant, date, items, currency, confidence, reconciliation, model, ms}; items that do not add up keep the total and flag the reconciliation; one receiptReads row each"""
    state = through(desk)
    assert state['steps'] == STEPS and [t['node'] for t in state['timingsMs']] == STEPS
    reply = state['reply']
    assert reply == {'total': 100_000, 'merchant': 'Highlands Coffee', 'date': '25/11/2026', 'items': [COFFEE, ROLL], 'currency': 'VND', 'confidence': 0.9,
                     'reconciliation': {'isConsistent': True}, 'model': MODEL, 'ms': reply['ms']} and isinstance(reply['ms'], int) and reply['ms'] >= 0
    [row] = rows(agent_db)
    assert set(row) == ROW_FIELDS
    assert {key: row[key] for key in ROW_FIELDS - {'_id', 'ms'}} == {'userId': desk.user, 'platform': 'telegram', 'fileRef': 'AgACAgUAAxkBAAIB-photo', 'reader': 'haiku', 'total': 100_000, 'merchant': 'Highlands Coffee',
                                                                      'date': '25/11/2026', 'itemsCount': 2, 'reconciliation': {'isConsistent': True}, 'confidence': 0.9, 'error': None, 'createdAt': NOW}
    assert isinstance(row['ms'], int) and len(desk.claude.requests) == ASKS
    # the same through the web: a PNG this time, the same shape on the wire
    again = read(desk, image=base64.b64encode(PNG).decode(), mime='image/png', platform='web', fileRef='web-1')
    assert again.status_code == 200 and again.json() == reply | {'ms': again.json()['ms']}
    # items that add up to within 1.000 ₫ of the total are consistent; 90.000 against 100.000 is not, and the total stays
    script_read(desk.claude, CLEAN | {'items': [COFFEE, {**ROLL, 'amount': 41_500}]})
    assert read(desk).json()['reconciliation'] == {'isConsistent': True}
    script_read(desk.claude, CLEAN | {'items': [COFFEE, {**ROLL, 'amount': 32_000, 'unitPrice': 32_000}]})
    uneven = read(desk).json()
    assert uneven['total'] == 100_000 and uneven['reconciliation'] == {'isConsistent': False} and [item['amount'] for item in uneven['items']] == [58_000, 32_000]
    assert [row['reconciliation'] for row in rows(agent_db)[-1:]] == [{'isConsistent': False}] and len(rows(agent_db)) == 4


def test_the_items_and_the_date_are_cleaned_by_code(desk):
    """TC-F14-272 receipt path: foot lines (the total, the cash, the change) and rows with no name or no money are left out of the items, a missing quantity is 1, a bad unit price is null, and the date is dd/mm/yyyy or empty"""
    items = [COFFEE, {'name': 'Tổng cộng', 'quantity': 1, 'unitPrice': None, 'amount': 100_000}, {'name': 'Tiền khách đưa', 'quantity': None, 'unitPrice': None, 'amount': 200_000},
             {'name': '   ', 'quantity': 1, 'unitPrice': None, 'amount': 5_000}, {'name': 'Túi nilon', 'quantity': None, 'unitPrice': -1, 'amount': 0},
             {'name': 'Kem đánh răng Colgate Total', 'quantity': 0, 'unitPrice': 15_000_000_000_000_000, 'amount': 42_000}]
    script_read(desk.claude, CLEAN | {'items': items})
    cleaned = read(desk).json()['items']
    assert cleaned == [COFFEE, {'name': 'Kem đánh răng Colgate Total', 'quantity': 1, 'unitPrice': None, 'amount': 42_000}]
    for printed_date, shown in {'2026-11-25': '25/11/2026', '25/11/26': '25/11/2026', 'Ngày 25 tháng 11 năm 2026': '25/11/2026', '31/02/2026': '', 'hôm qua': '', None: ''}.items():
        script_read(desk.claude, CLEAN | {'date': printed_date})
        assert read(desk).json()['date'] == shown, printed_date
    script_read(desk.claude, CLEAN | {'merchant': None})
    assert read(desk).json()['merchant'] == ''


def test_no_payable_total_is_no_total_and_a_reply_that_is_not_the_asked_json_is_unreadable(desk, agent_db):
    """TC-F14-273 receipt path: a total that is a year, no total and another currency answer {error: NO_TOTAL}; a reply that is not JSON, of another shape or cut at the token limit answers {error: UNREADABLE}; each runs all five steps and leaves one row that says why"""
    cases = {
        'a year': (reading(2026, ('Ngày 25/11/2026', 2026), ('Tổng cộng', 86_000), items=[COFFEE]), 'NO_TOTAL'),
        'no total': (reading(None, ('Cảm ơn quý khách', 0)), 'NO_TOTAL'),
        'dollars': (reading(25, ('Total', 25), currency='USD'), 'NO_TOTAL'),
    }
    for name, (script, error) in cases.items():
        script_read(desk.claude, script)
        state = through(desk, fileRef=name)
        assert state['steps'] == STEPS and state['reply'] == {'error': error}, name
        assert read(desk, fileRef=name).json() == {'error': error}, name
    assert len(rows(agent_db)) == 6 and {row['error'] for row in rows(agent_db)} == {'NO_TOTAL'}
    year = agent_db['receiptReads'].find_one({'fileRef': 'a year'})
    assert (year['total'], year['merchant'], year['itemsCount'], year['reconciliation'], year['confidence']) == (None, 'Highlands Coffee', 1, {'isConsistent': False}, 0.9)
    agent_db['receiptReads'].delete_many({})
    for how in ('not_json', 'wrong_shape', 'cut'):
        desk.claude.fail = how
        state = through(desk, fileRef=how)
        assert state['steps'] == STEPS and state['reply'] == {'error': 'UNREADABLE'}, how
        assert read(desk, fileRef=how).json() == {'error': 'UNREADABLE'}
    assert len(rows(agent_db)) == 6
    for row in rows(agent_db):
        assert (row['error'], row['total'], row['merchant'], row['itemsCount'], row['confidence'], row['reconciliation']) == ('UNREADABLE', None, None, 0, None, {'isConsistent': False})
    desk.claude.fail = None
    script_read(desk.claude, reading(100_000, ('Tổng cộng', 100_000), merchant='x' * 300, items=[{**COFFEE, 'name': 'y' * 300}]))
    assert through(desk)['reply'] == {'error': 'UNREADABLE'}  # the schema's own limits: a name of 300 characters is not the asked JSON


def test_one_ask_that_is_not_the_asked_json_shows_nothing_and_one_that_gets_no_answer_is_no_read(desk, agent_db):
    """TC-F14-315 of the four asks: a copy that is not the asked JSON shows nothing (no label, so no total), a transcript or list of numbers that is not shows nothing and the other still shows the amount printed; a direct read that is not JSON is UNREADABLE; any ask that gets no answer (timeout, error status) makes the read a 503 with no row"""
    for task in ('lines', 'transcript', 'numbers'):
        desk.claude.fail, desk.claude.fail_on = 'not_json', {task}
        answer = read(desk, fileRef=task)
        assert answer.status_code == 200 and (answer.json() == {'error': 'NO_TOTAL'} if task == 'lines' else answer.json()['total'] == 100_000), task  # the transcript and the numbers back each other up
    desk.claude.fail, desk.claude.fail_on = 'not_json', {'receipt'}
    assert read(desk, fileRef='direct').json() == {'error': 'UNREADABLE'}
    assert [row['error'] for row in rows(agent_db)] == ['NO_TOTAL', None, None, 'UNREADABLE']
    before = len(rows(agent_db))
    for task in ('receipt', 'lines', 'transcript', 'numbers'):
        for how in ('timeout', 'status'):
            desk.claude.fail, desk.claude.fail_on = how, {task}
            window_over(desk.app)  # each ask is tried by itself: a timeout makes the next calls wait a few seconds (TC-F18-22)
            response = read(desk, fileRef=f'{task}-{how}')
            assert (response.status_code, code_of(response)) == (503, 'AGENT_UNAVAILABLE'), (task, how)
    assert len(rows(agent_db)) == before


# ---- TC-F14-274: caps ----

def test_thirty_reads_a_vietnam_day_per_user_and_the_thirty_first_is_rate_limited(desk, agent_db):
    """TC-F14-274 caps: with today's receiptReads at 29 (the first at 00:00 Vietnam time) one more read is allowed and the next is 429 RATE_LIMITED with no model call and no row; yesterday's 23:59, other users' rows and the next day do not count; NO_TOTAL and UNREADABLE reads count"""
    midnight = NOW.replace(hour=17, minute=0) - timedelta(days=1)  # 00:00 on 25/11 in Vietnam
    seed_reads(desk.world, desk.user, 20, midnight, error='NO_TOTAL')
    seed_reads(desk.world, desk.user, 9, NOW, error='UNREADABLE')
    seed_reads(desk.world, desk.user, 10, midnight - timedelta(minutes=1))  # 23:59 yesterday
    other = make_user(desk.world)
    seed_reads(desk.world, other, 30, NOW)
    assert RECEIPT_CAP == 30
    last = read(desk)
    assert last.status_code == 200 and last.json()['total'] == 100_000 and len(desk.claude.requests) == ASKS
    capped = read(desk)
    assert (capped.status_code, code_of(capped)) == (429, 'RATE_LIMITED') and len(desk.claude.requests) == ASKS
    assert capped.json()['error']['message'] and str(desk.user) not in capped.text
    assert agent_db['receiptReads'].count_documents({'userId': desk.user, 'createdAt': {'$gte': midnight}}) == 30
    assert read(desk, user=other).status_code == 429  # the other user is at 30 too
    third = make_user(desk.world)
    assert read(desk, user=third).status_code == 200  # a user with no reads of their own
    desk.clock['now'] = NOW + timedelta(hours=11, minutes=59)  # 23:59 on 25/11: still the same Vietnam day
    assert read(desk).status_code == 429
    desk.clock['now'] = NOW + timedelta(hours=12)  # 00:00 on 26/11
    assert read(desk).status_code == 200 and len(desk.claude.requests) == 3 * ASKS


# ---- TC-F14-275: the API ----

def test_receipt_needs_the_bearer_secret_and_a_valid_body_and_refuses_what_it_cannot_read(desk, auth, agent_db):
    """TC-F14-275 /v1/receipt: 401 with no or a wrong secret; 422 VALIDATION_ERROR for a missing field (allowLlm included), an unknown field, a mime that is not JPEG or PNG, a body that is not base64, bytes that are not the declared type and an image over the limit; the refusal never echoes the body; no row and no model call"""
    for headers in ({}, {'Authorization': 'Bearer wrong'}, {'Authorization': auth['Authorization'].replace('Bearer', 'Basic')}):
        response = desk.client.post('/v1/receipt', json=body_of(desk.user), headers=headers)
        assert (response.status_code, code_of(response)) == (401, 'UNAUTHENTICATED')
    good = body_of(desk.user)
    for field in good:
        assert desk.client.post('/v1/receipt', json={k: v for k, v in good.items() if k != field}, headers=auth).status_code == 422, field
    bad = {'userId': 'not-an-id', 'image': '', 'mime': 'image/gif', 'platform': 'fax', 'fileRef': '', 'allowLlm': 'maybe', 'extra': 1}
    bad_mimes = {'mime': 'application/pdf'}, {'mime': 'image/png'}, {'mime': 'image/jpeg', 'image': base64.b64encode(PNG).decode()}  # the bytes are the other type
    not_images = {'image': 'not base64 at all!'}, {'image': base64.b64encode(b'hello, I am text').decode()}, {'image': JPEG_B64[:-1]}, {'image': JPEG_B64 + '\n'}
    too_big = {'image': 'A' * (MAX_IMAGE_BASE64 + 4)}
    for fields in [{field: value} for field, value in bad.items()] + [{'userId': str(desk.user) + 'x'}, {'userId': 'x' + str(desk.user)}, {'fileRef': 'x' * 257}, *bad_mimes, *not_images, too_big]:
        refused = desk.client.post('/v1/receipt', json=good | fields, headers=auth)
        assert refused.status_code == 422 and code_of(refused) == 'VALIDATION_ERROR', list(fields)
        assert 'photo of a receipt' not in refused.text and JPEG_B64[:40] not in refused.text and 'AgACAgUAAxk' not in refused.text
    assert desk.client.post('/v1/receipt', content='not json', headers=auth | {'Content-Type': 'application/json'}).status_code == 422
    assert rows(agent_db) == [] and desk.claude.raw == []
    assert MAX_IMAGE_BASE64 == 13_981_016 and len(base64.b64encode(b'\xff\xd8\xff' + bytes(10 * 1024 * 1024 - 3))) == MAX_IMAGE_BASE64  # 10 MiB of photo, the limit of KIE (Anthropic itself reads about 5 MB: a larger photo is a failed call, docs/02 §2.15.1)
    for platform in ('web', 'telegram', 'zalo', 'whatsapp'):
        assert read(desk, platform=platform, fileRef=f'{platform}-1').status_code == 200
    assert sorted(row['platform'] for row in rows(agent_db)) == ['telegram', 'web', 'whatsapp', 'zalo'] and len(desk.claude.requests) == 4 * ASKS


# ---- TC-F14-276: the gate (decision D29) ----

def test_allow_llm_false_is_503_with_no_model_call_and_no_row_and_the_users_own_switch_does_not_apply(turn_app, world, auth, agent_db):
    """TC-F14-276 D29: allowLlm false is 503 AGENT_UNAVAILABLE with no model call (a model that fails the test on any touch) and no receiptReads row; a user whose "Trợ lý" switch is off is still read when allowLlm is true; no model configured is 503 too"""
    user, off = make_user(world), make_user(world, assistantOn=False)
    closed = TestClient(turn_app())  # any use of this model fails the test
    for who in (user, off):
        response = closed.post('/v1/receipt', json=body_of(who, allowLlm=False), headers=auth)
        assert (response.status_code, code_of(response)) == (503, 'AGENT_UNAVAILABLE') and response.json()['error']['message']
    assert rows(agent_db) == []
    claude = FakeAnthropic()
    script_read(claude, CLEAN)
    client = TestClient(turn_app(model=claude))
    shut = client.post('/v1/receipt', json=body_of(user, allowLlm=False), headers=auth)
    assert (shut.status_code, code_of(shut)) == (503, 'AGENT_UNAVAILABLE') and claude.raw == [] and rows(agent_db) == []
    for who in (user, off):  # Express's global gate is open: the user's own switch, the channel and the question caps are not asked
        for platform in ('web', 'zalo'):
            answered = client.post('/v1/receipt', json=body_of(who, platform=platform), headers=auth)
            assert answered.status_code == 200 and answered.json()['total'] == 100_000
    assert len(claude.requests) == 4 * ASKS and len(rows(agent_db, off)) == 2
    world['agentTurns'].insert_many([{'userId': off, 'channel': 'web', 'threadKey': 't', 'requestId': f'q{n}', 'trigger': 'chat', 'command': False, 'createdAt': NOW} for n in range(40)])
    assert client.post('/v1/receipt', json=body_of(off), headers=auth).status_code == 200  # 40 questions today do not touch the receipt cap
    nothing = TestClient(turn_app(model=None))
    assert nothing.post('/v1/receipt', json=body_of(user), headers=auth).status_code == 503 and len(rows(agent_db)) == 5


# ---- TC-F14-277: the model down, time left, the queue ----

def test_a_model_that_is_down_slow_or_refusing_is_503_with_no_row_and_the_queue_is_the_turns(desk, agent_db):
    """TC-F14-277 Anthropic down, timing out or answering an error status is 503 AGENT_UNAVAILABLE with no row; a read that starts with under 2 s of its 60 s left makes no model call; with the queue full it is 503 AGENT_BUSY, before anything is written"""
    desk.claude.up = False
    down = read(desk)
    assert (down.status_code, code_of(down)) == (503, 'AGENT_UNAVAILABLE')
    desk.claude.up = True
    for how in ('timeout', 'status'):
        desk.claude.fail = how
        window_over(desk.app)  # the refused connection and the timeout each make the next calls wait a few seconds (TC-F18-22): Anthropic is asked again here
        response = read(desk)
        assert (response.status_code, code_of(response)) == (503, 'AGENT_UNAVAILABLE'), how
    desk.claude.fail = None
    sent = len(desk.claude.requests)  # the refused connection made no request and the error status made the four asks; the four asks of the timeout start together, and one that starts after the first timeout says `down` with no request (TC-F18-22)
    assert rows(agent_db) == [] and ASKS < sent <= 2 * ASKS
    with pytest.raises(ReaderUnavailable):
        through(desk, started=time.monotonic() - 59)  # 1 s of the 60 left
    assert len(desk.claude.requests) == sent and rows(agent_db) == []
    small = TestClient(desk.make(model=desk.claude, queue=TurnQueue(running=1, waiting=0)))
    with small.app.state.queue.slot():  # a turn is running
        busy = small.post('/v1/receipt', json=body_of(desk.user), headers=desk.auth)
        assert (busy.status_code, code_of(busy)) == (503, 'AGENT_BUSY') and len(desk.claude.requests) == sent
    assert small.post('/v1/receipt', json=body_of(desk.user), headers=desk.auth).status_code == 200 and len(rows(agent_db)) == 1
    assert small.app.state.queue.inside == 0  # the slot is given back after a read, a refusal or a failure


# ---- TC-F14-278: the tool ----

def test_read_receipt_is_a_read_tool_with_nothing_for_the_model_to_fill(desk, agent_db):
    """TC-F14-278 read_receipt is in the default registry as a read tool that reaches no collection, takes no argument the model may fill (the image comes from the request), is synced to agentTools with an embedding, and no skill lists it"""
    registry = default_registry()
    tool = registry.tools['read_receipt']
    assert (tool.side_effect, tool.collections, tool.hidden) == ('read', (), ()) and tool.args.model_fields == {} and tool.timeout_ms >= 45_000
    assert 'image' in tool.description and 'receipt' in tool.description.lower()
    assert tool_fields(tool)['parameters']['properties'] == {} and tool_fields(tool)['sideEffect'] == 'read'
    row = agent_db['agentTools'].find_one({'name': 'read_receipt'})
    assert row['sideEffect'] == 'read' and row['collections'] == [] and row['enabled'] is True and len(row['embedding']) == 1024 and row['parameters']['properties'] == {}
    assert agent_db['agentTools'].count_documents({}) == len(registry.tools)
    assert all(tool.name != 'read_receipt' for skill in desk.app.state.deps.skills.values() for tool in skill.tools)  # no question reaches it: only the receipt graph
    context = ToolContext(user_id=desk.user, today=NOW.date(), language='vi', deadline=time.monotonic() + 30, db=agent_db, image=f'data:image/jpeg;base64,{JPEG_B64}', model=desk.claude.haiku())
    refused = registry.call('read_receipt', {'userId': str(desk.user), 'image': 'data:image/png;base64,AAAA', 'path': '/etc/passwd'}, {}, context)
    assert (refused.ok, refused.error, refused.dropped) == (False, 'INVALID_ARGS', ['userId']) and desk.claude.requests == []  # the model cannot hand it another image
    done = registry.call('read_receipt', {}, {}, context)
    assert done.ok and done.data['reading'].total_payable == 100_000 and done.data['tokens'] == (ASKS * 120, ASKS * 18) and done.facts == [] and len(desk.claude.requests) == ASKS
    assert done.data['lines'] == CLEAN['lines'] and done.data['transcript'] and done.data['numbers']
    desk.claude.fail = 'timeout'
    failed = registry.call('read_receipt', {}, {}, context)
    assert failed.ok and failed.data == {'failed': 'timeout'}  # the reason is kept for the graph; the registry's own failures are error classes
    assert rows(agent_db) == []  # the tool writes nothing: the graph does


# ---- TC-F14-279: what is asked of the model, and nothing of the photo is kept or logged ----

def test_the_model_gets_the_image_four_times_with_its_own_prompt_and_no_sampling_options(desk):
    """TC-F14-279 the four Messages calls of a read: each has the photo as a base64 image block and its own instructions as text next to it (no system message), its own token limit, effort low, no temperature, guided JSON made from its schema; nothing of the user or the chat reference is in them"""
    assert read(desk).status_code == 200
    by_task = {task_of(body): body for body in desk.claude.raw}
    assert sorted(by_task) == ['lines', 'numbers', 'receipt', 'transcript'] and len(desk.claude.raw) == ASKS
    expected = {'receipt': (Reading, 'read_receipt', 3000), 'lines': (Lines, 'read_receipt_lines', 3000), 'transcript': (Transcript, 'read_receipt_transcript', 2000), 'numbers': (Numbers, 'read_receipt_numbers', 1500)}
    for task, (schema, prompt, tokens) in expected.items():
        request = by_task[task]
        [user] = request['messages']
        assert user['role'] == 'user' and 'system' not in request
        assert user['content'][0] == {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': JPEG_B64}}
        assert user['content'][1] == {'type': 'text', 'text': prompts.load(prompt)}
        assert (request['max_tokens'], request['model']) == (tokens, MODEL) and not {'temperature', 'top_p'} & set(request)
        guided = request['output_config']
        assert guided['effort'] == 'low' and guided['format']['type'] == 'json_schema' and guided['format']['schema'] == anthropic.transform_schema(schema.model_json_schema())
        assert str(desk.user) not in json.dumps(request) and 'AgACAgUAAxkBAAIB-photo' not in json.dumps(request)
    # the direct read asks for the total after the items, with the names and the order of the receipt schema this method grew from (a total before the items put the cash in it)
    assert list(Reading.model_json_schema()['properties']) == ['merchant', 'address', 'date', 'items', 'total_payable', 'currency', 'confidence']
    assert all(word in prompts.load('read_receipt') for word in ('VND', 'total_payable', 'items', 'cash handed over', 'currency', 'confidence'))
    assert 'transcribe' in prompts.load('read_receipt_transcript').lower() and 'every printed line' in prompts.load('read_receipt_lines')


def test_the_photo_is_never_stored_and_the_log_holds_ids_nodes_and_error_words_only(desk, agent_db, caplog):
    """TC-F14-279 After good reads, a read with no total and a model that fails: no collection holds the image, the receiptReads row has the documented fields only, and no log line holds the photo, the merchant, an item, a figure, the file reference or the user's id"""
    with caplog.at_level(logging.INFO, logger='uvicorn.error'):
        assert read(desk).status_code == 200
        script_read(desk.claude, reading(None, ('Cảm ơn quý khách', 0), items=[ROLL]))
        assert read(desk, fileRef='second-photo').json() == {'error': 'NO_TOTAL'}
        desk.claude.fail = 'timeout'
        assert read(desk, fileRef='third-photo').status_code == 503
        desk.claude.fail = 'not_json'
        window_over(desk.app)  # the timeout makes the next calls wait a few seconds (TC-F18-22)
        assert read(desk, fileRef='fourth-photo').json() == {'error': 'UNREADABLE'}
    dump = ''.join(json_util.dumps(list(desk.world[name].find())) for name in desk.world.list_collection_names() if not name.startswith('system.'))
    assert JPEG_B64[:60] not in dump and 'photo of a receipt' not in dump and 'data:image' not in dump
    assert {frozenset(row) for row in rows(agent_db)} == {frozenset(ROW_FIELDS)} and len(rows(agent_db)) == 3
    text = '\n'.join(record.getMessage() for record in caplog.records)
    for secret in (JPEG_B64[:30], 'Highlands', 'Bánh mì', 'Cà phê', '100000', '100.000', '86000', 'AgACAgUAAxk', 'second-photo', 'third-photo', str(desk.user), 'Tổng cộng', 'data:image'):
        assert secret not in text, secret
    lines = [record.getMessage() for record in caplog.records if record.name == 'uvicorn.error']
    nodes = {line.split('node=')[1].split()[0] for line in lines if 'node=' in line}
    assert {'ingress', 'read_receipt', 'check_total', 'reconcile', 'save_turn', 'http'} <= nodes
    assert any('node=read_receipt error=timeout' in line for line in lines) and any('node=read_receipt error=not_json' in line for line in lines)
    assert all(len(line) < 120 for line in lines)
