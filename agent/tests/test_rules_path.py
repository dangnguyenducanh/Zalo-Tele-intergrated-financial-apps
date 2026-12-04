# T99 (BUG-054…056): what the rules answer when the model is not there to help (docs/02 §2.14.1, §2.11.3, §2.11.4). Every turn here runs twice: with the model gate closed
# (allowLlm false: no request at all) and with the gate open and Haiku failing every call (ModelFailed), and both must give the same honest answer.
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agent import routing, texts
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
                                         ('xoá khoản grab hôm nay?', False), ('which budget can I set', False), ('tháng này chi bao nhieu', False)])
def test_tc_f17_105_a_change_request_is_a_change_verb_without_a_read_marker(text, change):
    """TC-F17-105 asks_to_change: a change verb and no read marker (bao nhiêu, mấy, là gì, how much, how many, what, which, did I, a trailing "?")"""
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
