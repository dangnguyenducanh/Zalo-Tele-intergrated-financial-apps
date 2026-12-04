# T99 (BUG-054…056): what the rules answer when the model is not there to help (docs/02 §2.14.1, §2.11.3, §2.11.4). Every turn here runs twice: with the model gate closed
# (allowLlm false: no request at all) and with the gate open and Haiku failing every call (ModelFailed), and both must give the same honest answer.
import json
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agent import followup, routing, texts
from agent.tools.period import period_in
from fake_anthropic import FakeAnthropic
from turn_helpers import ask, en_money, make_user, seed_budgets, seed_stats, total_between, vi_money, vn_day_sums

WAYS = ['gate', 'failed']  # the gate closed, or open with Haiku raising ModelFailed on every call
TODAY = date(2026, 11, 25)


@pytest.fixture
def desk(turn_app, world, auth):
    user = make_user(world)
    made = seed_stats(world, user)
    seed_budgets(world, user, made['categories'])
    claude = FakeAnthropic()
    return SimpleNamespace(user=user, claude=claude, auth=auth, world=world, client=TestClient(turn_app(model=claude)))


def say(desk, way, text, **fields):
    """One question with the model out of the way: `gate` closes the gate, `failed` opens it and makes every Haiku call fail."""
    if way == 'failed':
        desk.claude.fail = 'status'
    body = ask(desk.client, desk.auth, desk.user, text=text, allowLlm=way == 'failed', **fields).json()
    if way == 'gate':
        assert desk.claude.raw == []
    return body


# ---- BUG-054: the reply language without the model ----

@pytest.mark.parametrize('text,lang', [
    ('model nào đang trả lời câu hỏi này?', 'vi'), ('tháng này tiêu bao nhiêu', 'vi'), ('ăn phở', 'vi'), ('chép ngân sách', 'vi'), ('MODEL NÀO', 'vi'),
    ('thang nay tieu bao nhieu', 'vi'), ('xin chao', 'vi'), ('chi tieu hom qua', 'vi'), ('ngan sach con lai', 'vi'),
    ('hello, how are you?', 'en'), ('How much did I spend this month?', 'en'), ('what is my budget', 'en'), ('hi there', 'en'), ('delete the grab of today', 'en'),
    ('how much did I spend on Ăn uống this month', 'en'), ('how much did I earn? bao nhiêu', 'en'),
    ('compare with october', 'en'), ('good morning', 'en'), ('any tips to save money', 'en'), ('salary november', 'en'), ('help me', 'en'), ('so du vi', 'vi'),
    ('phở', None), ('Hi', None), ('ok', None), ('55k', None), ('?', None), ('grab 50k', None), ('the phở', None), ('', None), (None, None)])
def test_tc_f17_100_the_rules_read_the_language_of_a_message(text, lang):
    """TC-F17-100 language_of: the language of most words, a word with a Vietnamese letter or tone mark or a Vietnamese word without accents counting vi and a plain English word en;
    one word or a tie → None (too short to tell)"""
    assert routing.language_of(text) == lang


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_101_without_the_model_the_reply_is_in_the_language_of_the_question(desk, way):
    """TC-F17-101 BUG-054: with the gate closed or Haiku failing, an English question of a Vietnamese-app user is answered in English and a Vietnamese one of an English-app user in Vietnamese;
    a message too short to tell keeps the app's language"""
    hello = say(desk, way, 'hello, how are you?', requestId='hello')
    assert hello['lang'] == 'en' and "I'm Finance Copilot" in hello['text'], hello['text']
    spend = say(desk, way, 'How much did I spend this month?', requestId='spend')
    assert spend['lang'] == 'en' and 'Source:' in spend['text'] and 'Nguồn' not in spend['text'], spend['text']
    model = say(desk, way, 'model nào đang trả lời câu hỏi này?', requestId='model', language='en')
    assert model['lang'] == 'vi' and model['text'].startswith('Mình'), model['text']
    plain = say(desk, way, 'thang nay tieu bao nhieu', requestId='plain', language='en')
    assert plain['lang'] == 'vi' and 'Nguồn' in plain['text']
    short = say(desk, way, 'ok', requestId='short', language='en')
    assert short['lang'] == 'en'


# ---- BUG-055: "từ D/M đến D/M" is one period ----

@pytest.mark.parametrize('text,start,end', [
    ('từ 1/11 đến 15/11 tôi tiêu bao nhiêu', date(2026, 11, 1), date(2026, 11, 15)),
    ('from 1/11 to 15/11 how much did I spend', date(2026, 11, 1), date(2026, 11, 15)),
    ('1/11 - 15/11 chi bao nhiêu', date(2026, 11, 1), date(2026, 11, 15)),
    ('1/11-15/11 chi bao nhiêu', date(2026, 11, 1), date(2026, 11, 15)),
    ('từ ngày 1/11 đến ngày 15/11', date(2026, 11, 1), date(2026, 11, 15)),
    ('tu 1/11 toi 15/11', date(2026, 11, 1), date(2026, 11, 15)),
    ('từ 1/11/2025 đến 15/11/2025', date(2025, 11, 1), date(2025, 11, 15)),
    ('từ 20/12 đến 5/1/2026', date(2025, 12, 20), date(2026, 1, 5)),
    ('từ 20/12/2025 đến 5/1', date(2025, 12, 20), date(2026, 1, 5)),
    ('từ 20/11 đến 30/11', date(2026, 11, 20), date(2026, 11, 30)),  # a range that runs past today stays this year
    ('từ 15/11 đến 1/11', date(2026, 11, 1), date(2026, 11, 15)),  # typed the wrong way round: the same days
    ('từ 15/11 đến 1/10', date(2026, 10, 1), date(2026, 11, 15)),  # the wrong way round over two months: the same year, not into 2027
    ('từ 1/11 đến 31/11 tôi tiêu bao nhiêu', date(2026, 11, 1), date(2026, 11, 30)),  # a day past the month's end is its last day
    ('từ 29/2 đến 3/3', date(2026, 2, 28), date(2026, 3, 3)),  # 2026 is no leap year
    ('từ 29/2/2024 đến 3/3/2024', date(2024, 2, 29), date(2024, 3, 3)),
    ('từ 31/2 đến 15/3', date(2026, 2, 28), date(2026, 3, 15)),
    ('từ 1/11 đến nay', date(2026, 11, 1), TODAY), ('từ 1/11 đến hôm nay', date(2026, 11, 1), TODAY), ('from 1/11 to today', date(2026, 11, 1), TODAY)])
def test_tc_f17_102_a_range_of_two_dates_is_one_period_with_both_days(text, start, end):
    """TC-F17-102 BUG-055: "từ D/M đến D/M", "from D/M to D/M", "D/M - D/M", "đến nay", with or without years, are one period of days, both ends included; a day past its month's
    end is the month's last day; a range typed the wrong way round is the same days"""
    period = period_in(text, TODAY)
    assert (period.start, period.end, period.unit, period.name) == (start, end, 'days', 'range')


def test_tc_f17_102_a_lone_date_and_a_date_that_does_not_exist_are_as_before():
    """TC-F17-102 a lone date is still that day (31/02 alone is still no date); a range over a new year is still read across it on any day; "so với" still skips what it names"""
    assert (period_in('1/11 tôi tiêu bao nhiêu', TODAY).start, period_in('1/11 tôi tiêu bao nhiêu', TODAY).name) == (date(2026, 11, 1), 'date')
    assert period_in('31/02 tôi tiêu bao nhiêu', TODAY) is None
    later = period_in('từ 20/12 đến 5/1', date(2027, 1, 3))
    assert (later.start, later.end) == (date(2026, 12, 20), date(2027, 1, 5))
    assert period_in('tháng này so với 1/11 - 15/11', TODAY).name == 'this_month'


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_103_a_question_over_a_range_is_answered_for_the_whole_range(desk, way):
    """TC-F17-103 BUG-055: "từ 1/11 đến 15/11 tôi tiêu bao nhiêu" answers 01/11–15/11 with the totals of those days, not the first day; English the same"""
    sums = total_between(vn_day_sums(), '2026-11-01', '2026-11-15')
    body = say(desk, way, 'từ 1/11 đến 15/11 tôi tiêu bao nhiêu', requestId='vi')
    assert 'từ 01/11/2026 đến 15/11/2026' in body['text'] and 'Nguồn: Giao dịch đã xác nhận 01/11/2026–15/11/2026' in body['text'], body['text']
    assert [fact['display'] for fact in body['facts']] == [vi_money(sums['expense']), vi_money(sums['income']), vi_money(sums['net'])]
    english = say(desk, way, 'from 1/11 to 15/11 how much did I spend', requestId='en', language='en')
    assert 'from 01/11/2026 to 15/11/2026' in english['text'] and english['facts'][0]['display'] == en_money(sums['expense']), english['text']


# ---- BUG-056: a change request without the model ----

@pytest.mark.parametrize('text', ['tháng này đặt đồ ăn hết bao nhiêu', 'đặt phòng khách sạn tốn bao nhiêu', 'ngân sách tôi đã đặt cho ăn uống là bao nhiêu',
                                  'how much did I set for my food budget', 'what budget did I set this month', 'đặt grab tuần này hết bao nhiêu tiền'])
def test_tc_f17_105_a_question_that_only_mentions_dat_or_set_is_still_answered_by_the_rules(desk, text):
    """TC-F17-105 BUG-056 review: a read question holding "đặt" or "set" (ordering food, a budget I set) is answered by the rules with figures when the gate is closed, as before, not with the change line"""
    body = say(desk, 'gate', text)
    assert body['text'] != texts.change_needs_model(body['lang']) and body['facts'], body['text']
    assert not routing.asks_to_change(text) and routing.asks_for_change(text)


@pytest.mark.parametrize('text,change', [('đặt ngân sách ăn uống 3 triệu', True), ('set my transport budget to 600k', True), ('chép ngân sách tháng trước sang tháng này', True),
                                         ('xoá khoản grab hôm nay', True), ('Đặt ngân sách đi lại 600k!', True), ('đặt ngân sách mấy tiền thì hợp lý', False),
                                         ('bạn đã đặt ngân sách chưa?', False), ('which budget can I set', False), ('tháng này chi bao nhieu', False)])
def test_tc_f17_105_a_change_request_is_a_change_verb_without_a_read_marker(text, change):
    """TC-F17-105 asks_to_change: a change verb and no read marker (bao nhiêu, mấy, là gì, how much, how many, what, which, did I, a trailing "?" when the verb does not start the message)"""
    assert routing.asks_to_change(text) is change


@pytest.mark.parametrize('way', WAYS)
@pytest.mark.parametrize('text,language,lang', [
    ('chép ngân sách tháng trước sang tháng này', 'vi', 'vi'), ('xoá khoản grab hôm nay', 'vi', 'vi'), ('đặt ngân sách đi lại 600k', 'en', 'vi'),
    ('delete the grab of today', 'vi', 'en'), ('copy last month budgets to this month', 'en', 'en')])
def test_tc_f17_104_a_change_request_without_the_model_says_so_and_names_the_page(desk, way, text, language, lang):
    """TC-F17-104 BUG-056: a change verb with the gate closed or Haiku failing gets the line that changes need the AI model, with the Budgets and Transactions pages, in the question's language;
    no other skill answers, no help text, no card, no pendingActions row"""
    body = say(desk, way, text, language=language)
    assert body['text'] == texts.change_needs_model(lang) and body['lang'] == lang and 'action' not in body, body['text']
    assert ('Ngân sách' in body['text'] and 'Giao dịch' in body['text']) if lang == 'vi' else ('Budgets' in body['text'] and 'Transactions' in body['text'])
    assert desk.world['pendingActions'].count_documents({}) == 0


# ---- T102 (BUG-052/055/056 follow-up): budget statements, đổi/change, a "?" after a request, "đến nay", a follow-up after a range ----

FOOD = [{'kind': 'category', 'id': 'food', 'name': 'Ăn uống'}]


@pytest.mark.parametrize('text,entities,change', [
    ('tháng này chi 400 triệu ngân sách cho ăn uống', FOOD, True), ('ngân sách ăn uống là 3tr', FOOD, True), ('ngân sách di chuyển tháng này 600k thôi', FOOD, True),
    ('hạn mức ăn uống 2tr', FOOD, True), ('food budget 3tr', FOOD, True),
    ('ngân sách ăn uống là 3tr', [], False),  # no category of the user's: no proposal to make
    ('ngân sách ăn uống là bao nhiêu', FOOD, False), ('ngân sách ăn uống 3tr có đủ không', FOOD, False), ('ngân sách ăn uống là 3tr?', FOOD, False),
    ('ngân sách ăn uống tháng 12', FOOD, False), ('ngân sách ăn uống', FOOD, False), ('mua 100 ngân sách 50k ăn uống', FOOD, False),  # no amount; 100.000 ₫ of books
    ('đổi ngân sách di chuyển thành 2tr', [], True), ('change my food budget to 3tr', [], True), ('Đổi ngân sách ăn uống thành 3tr.', [], True),
    ('xoá khoản grab hôm nay?', [], True), ('can you delete the grab of today?', [], True), ('bạn xoá giúp mình khoản grab hôm nay?', [], True),
    ('đặt ngân sách ăn uống 3 triệu được không?', [], False),  # review round 2: không last is a yes/no question, on the verb path too ('bạn đã đặt ngân sách chưa?', [], False), ('tháng này đặt đồ ăn hết bao nhiêu', [], False),
    ('đổi tiền hết bao nhiêu', [], False), ('đói quá', [], False),
    # review of #200: read and advice questions, "thay đổi", "change" as a noun
    ('ngân sách ăn uống 3tr là nhiều hay ít', FOOD, False), ('ngân sách ăn uống 2 tuần', FOOD, False), ('budget food 3tr ok', FOOD, False), ('ngân sách ăn uống top 3', FOOD, False),
    ('chi tiêu tháng này thay đổi thế nào so với tháng trước', [], False), ('how did my spending change this month', [], False), ('thay đổi ngân sách ăn uống thành 3tr', FOOD, True),  # "thay đổi" is no verb, but the words are a budget statement
    ('thay đổi ngân sách ăn uống thành 3tr', [], False),
    ('tôi có nên đặt ngân sách ăn uống 3tr không', FOOD, False), ('should I change my food budget', FOOD, False), ('có nên đổi ngân sách không', [], False),
    # review round 2: "when" / "did I" with a verb, "change in", money with several separators, questions shaped unlike a statement
    ('đã đổi ngân sách ăn uống chưa', FOOD, False), ('đổi ngân sách lúc nào', [], False), ('đặt ngân sách khi nào', [], False), ('change in my budget this month', FOOD, False),
    ('ngân sách ăn uống tháng 11 đã dùng hết 2tr rồi', FOOD, False), ('ngân sách ăn uống 3tr thế nào', FOOD, False), ('ngân sách ăn uống 3tr là sao', FOOD, False),
    ('ngân sách ăn uống 3tr liệu có đủ', FOOD, False), ('Ăn uống budget 3tr fine', FOOD, False),
    ('ngân sách ăn uống 2.500.000đ', FOOD, True), ('Ngân sách ăn uống: 3.000.000đ', FOOD, True), ('đặt ngân sách đi lại 3.000.000đ', [], True)])
def test_tc_f17_106_a_budget_statement_and_doi_change_are_change_requests(text, entities, change):
    """TC-F17-106 T102: a budget noun + a category of the user's + one explicit money amount, with no read, advice or statement marker, is a change request; đổi (not "thay đổi")
    and change before a budget or a record are change verbs; a trailing "?" does not make a request a question when the verb starts it (polite words aside); nên/should are advice"""
    assert routing.asks_to_change(text, entities) is change


SHARED = json.loads((Path(__file__).resolve().parents[2] / 'shared' / 'fixtures' / 'budget-statements.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('row', SHARED['statements'], ids=lambda row: row['text'] or 'empty')
def test_tc_f17_106_the_shared_table_of_budget_statements(row):
    """TC-F17-106 states_a_budget gives every row of shared/fixtures/budget-statements.json, the table Express's isBudgetStatement reads too (TC-F14-318): one rule on both sides"""
    assert routing.states_a_budget(row['text'], row['category']) is row['statement']
    assert len(routing.money_words(row['text'])) == 1 or not row['statement']


@pytest.mark.parametrize('row', SHARED['changeVerbs'], ids=lambda row: row['text'])
def test_tc_f17_106_the_shared_table_of_change_verbs(row):
    """TC-F17-106 asks_for_change gives every change-verb row of shared/fixtures/budget-statements.json, as Express's hasChangeVerb does (TC-F14-318)"""
    assert routing.asks_for_change(row['text']) is row['verb']


READS = ['ngân sách ăn uống 3tr là nhiều hay ít', 'so sánh ngân sách ăn uống 2tr với chi tiêu', 'ngân sách ăn uống 3tr thì sao', 'ngân sách ăn uống 2 tuần',
         'ngân sách ăn uống tháng 10/2026', 'is my Ăn uống budget 3tr enough', 'ngân sách ăn uống 3 tháng gần đây', 'tôi vượt ngân sách ăn uống 500k',
         'ngân sách ăn uống còn bao nhiêu', 'ngân sách ăn uống tháng này', 'ngân sách ăn uống 3tr chưa',
         'chi tiêu tháng này thay đổi thế nào so với tháng trước', 'chi tiêu có thay đổi gì không', 'how did my spending change this month', 'thu nhập thay đổi thế nào',
         # review round 2
         'ngân sách ăn uống tháng 11 đã dùng hết 2tr rồi', 'ngân sách ăn uống 3tr thế nào', 'ngân sách ăn uống 3tr là sao', 'ngân sách ăn uống 3tr liệu có đủ', 'Ăn uống budget 3tr fine',
         'đã đổi ngân sách ăn uống chưa', 'đổi ngân sách lúc nào', 'đặt ngân sách khi nào', 'change in my budget this month']


@pytest.mark.parametrize('way', WAYS)
@pytest.mark.parametrize('text', READS)
def test_tc_f17_106_a_read_question_about_a_budget_or_a_change_is_not_a_change_request(desk, way, text):
    """TC-F17-106 review of #200: a budget question with a number, a count or a date, and a question about how spending changed ("thay đổi", "change"), get their answer with the gate
    closed or Haiku failing, never the change line (the 15 texts of review round 1 and the 9 of round 2, all answered on staging)"""
    body = say(desk, way, text)
    assert body['text'] != texts.change_needs_model(body['lang']), body['text']


@pytest.mark.parametrize('way', WAYS)
@pytest.mark.parametrize('text', ['tháng này chi 400 triệu ngân sách cho ăn uống', 'ngân sách ăn uống là 3tr', 'ngân sách đi lại tháng này 600k thôi', 'đổi ngân sách đi lại thành 2tr',
                                  'ngân sách ăn uống 2.500.000đ', 'đặt ngân sách đi lại 3.000.000đ',
                                  'change my food budget to 3tr', 'xoá khoản grab hôm nay?', 'can you delete the grab of today?'])
def test_tc_f17_106_without_the_model_a_budget_statement_and_a_polite_request_get_the_change_line(desk, way, text):
    """TC-F17-106 T102: with the gate closed or Haiku failing, a budget statement, đổi/change and a request ending in "?" get the line that changes need the AI model (not the budget
    left, not the help text), and no card"""
    body = say(desk, way, text)
    assert body['text'] == texts.change_needs_model(body['lang']) and 'action' not in body, body['text']
    assert desk.world['pendingActions'].count_documents({}) == 0


def test_tc_f17_102_a_range_to_now_starts_at_the_latest_such_day_not_after_today():
    """TC-F17-102 T102: "từ 20/12 đến nay" on 04/12/2026 is 20/12/2025–04/12/2026, the start's year as for a lone date, never a range into the future"""
    for text in ('từ 20/12 đến nay', 'từ 20/12 đến hôm nay', 'from 20/12 to today'):
        period = period_in(text, date(2026, 12, 4))
        assert (period.start, period.end, period.name) == (date(2025, 12, 20), date(2026, 12, 4), 'range'), text
    assert (period_in('từ 1/12 đến nay', date(2026, 12, 4)).start, period_in('từ 4/12 đến nay', date(2026, 12, 4)).start) == (date(2026, 12, 1), date(2026, 12, 4))


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_103_a_range_to_now_is_answered_for_the_days_up_to_today(desk, way):
    """TC-F17-103 T102: asked on 04/12/2026, "từ 20/12 đến nay tôi tiêu bao nhiêu" answers 20/12/2025–04/12/2026 with the totals of those days"""
    sums = total_between(vn_day_sums(), '2025-12-20', '2026-12-04')
    body = say(desk, way, 'từ 20/12 đến nay tôi tiêu bao nhiêu', today='2026-12-04')
    assert 'từ 20/12/2025 đến 04/12/2026' in body['text'], body['text']
    assert body['facts'][0]['display'] == vi_money(sums['expense'])


def test_tc_f17_107_a_follow_up_after_a_range_keeps_the_ranges_dates():
    """TC-F17-107 T102: the period a follow-up carries from a range answer is that range, named by its dates; days that end today are still "N ngày qua", one day a day, a whole month a month"""
    def carried(start, end):
        return followup.period_of([{'tool': 'get_period_summary', 'args': {'start': start, 'end': end, 'unit': None}}], TODAY)
    ranged = carried('2026-11-01', '2026-11-15')
    assert (ranged.start, ranged.end, ranged.name) == (date(2026, 11, 1), date(2026, 11, 15), 'range')
    assert texts.describe(ranged, 'vi') == 'từ 01/11/2026 đến 15/11/2026' and texts.describe(ranged, 'en') == 'from 01/11/2026 to 15/11/2026'
    assert texts.describe(carried('2026-11-19', '2026-11-25'), 'vi').startswith('7 ngày qua')
    assert carried('2026-11-20', '2026-11-20').name == 'days' and carried('2026-10-01', '2026-10-31').name == 'month'
