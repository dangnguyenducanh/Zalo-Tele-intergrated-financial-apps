# T52 on a throwaway mongod, as sochitieu_agent: scheduled turns and the evening digest `ban_tin_toi` (docs/02 §2.11.2 B1 and B4, §2.11.3; docs/07 §7.9.3
# *schedule path*). The digest runs the four tools summary, drafts, budget pace and streak with no model; it says everything, one nudge line or nothing.
# Figures are worked out by hand in the comments, never taken from the code under test.
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agent import graph
from agent.embedder import DIMENSIONS
from agent.skills import load_skills
from agent.tools import default_registry, get_period_summary
from test_new_tools import call, category, spend
from fake_anthropic import FakeAnthropic
from turn_helpers import NOW, ask, en_money, make_user, seed_budgets, seed_stats, turn_row, vi_money

SKILLS = load_skills(default_registry())
SCHEDULED = ['ingress', 'load_context', 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
COMMAND = ['ingress', 'load_context', 'detect_language', 'rewrite_question', 'recall_memory', 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups', 'save_turn']
TODAY = '2026-11-12'  # a Thursday, the 12th day of a 30-day month
NUDGE_VI = 'Hôm nay bạn chưa ghi khoản nào. Gõ nhanh một khoản chi hoặc thu để giữ chuỗi ghi chép nhé.'
NUDGE_EN = 'You have not logged anything today. Type an expense or an income to keep your logging streak going.'


def day(n):
    """Noon in Vietnam (05:00 UTC) on the n-th of November 2026."""
    return f'2026-11-{n:02d}T05:00:00Z'


@pytest.fixture
def desk(turn_app, world, auth):
    model = FakeAnthropic()
    return SimpleNamespace(world=world, client=TestClient(turn_app(model=model, now=lambda: NOW)), model=model, auth=auth, make=turn_app)


def ledger(world, user, scale=1, longer=False):
    """Five days of spending (8-12/11: 100.000 + 120.000 + 80.000 + 150.000 + 150.000 = 600.000, today's 150.000), an income on 06/11 (07/11 is empty, so the run
    stops there), the overall budget for November (2.500.000), and two waiting drafts: a 55.000 expense 'bún bò' on the 12th and a 1.000.000 income on the
    11th; a deleted draft is not waiting. `scale` multiplies every amount; `longer` adds an income on every other day from the 1st: a run of 12 days."""
    food, bonus = category(world, user, 'Ăn uống'), category(world, user, 'Thưởng', 'income')
    for n, amount in ((8, 100_000), (9, 120_000), (10, 80_000), (11, 150_000), (12, 150_000)):
        spend(world, user, food, amount * scale, day(n))
    for n in (1, 2, 3, 4, 5, 7) if longer else ():
        spend(world, user, bonus, 1_000, day(n), kind='income')  # incomes, so the month's spending stays what it was
    spend(world, user, bonus, 500_000 * scale, day(6), kind='income')
    world['budgets'].insert_one({'userId': user, 'month': '2026-11', 'categoryId': None, 'limit': 2_500_000 * scale})
    first = spend(world, user, food, 55_000 * scale, '2026-11-12T03:00:00Z', status='draft', note='bún bò')
    second = spend(world, user, bonus, 1_000_000 * scale, day(11), kind='income', status='draft')
    spend(world, user, food, 999_000, day(12), status='draft', deleted=True)
    return SimpleNamespace(food=food, bonus=bonus, drafts=[first, second])


def evening(desk, user, how='schedule', **fields):
    """/v1/turn for the digest: the cron's turn (trigger schedule) or /tongket (a chat turn that names the skill). Returns the answer's JSON."""
    base = {'trigger': 'schedule', 'skill': 'ban_tin_toi', 'text': None, 'today': TODAY, 'channel': 'telegram', 'threadKey': 'tg'}
    if how == 'chat':
        base['trigger'] = 'chat'
    return ask(desk.client, desk.auth, user, **base | fields).json()


def shown(body):
    return [(fact['label'], fact['display']) for fact in body['facts']]


PACE = ('Dự báo · Tổng', f"còn {vi_money(1_900_000)} cho 19 ngày → tối đa {vi_money(100_000)}/ngày; theo nhịp này cuối tháng ≈ {vi_money(1_500_000)}")
# 600.000 of 2.500.000 on day 12 of 30: 1.900.000 left for 19 days (the 12th counts) = 100.000 a day; 600.000 × 30 / 12 = 1.500.000 at the end; never over
DIGEST_FACTS = [
    ('Chi', vi_money(150_000)), ('Thu', vi_money(0)), ('Còn lại (thu − chi)', vi_money(-150_000)),
    ('Nháp đang chờ', '2'), ('Nháp chi · 12/11 · Ăn uống · bún bò', vi_money(55_000)), ('Nháp thu · 11/11 · Thưởng', vi_money(1_000_000)),
    PACE, ('Chuỗi ghi chép', '5 ngày')]


# ---- TC-F14-130: list_drafts ----

def test_list_drafts_gives_the_waiting_drafts_of_this_user_newest_first_with_how_many_wait(mongo, world, agent_db):
    """TC-F14-130 list_drafts lists the user's waiting drafts newest first, at most 20, with the number that wait; confirmed rows, deleted drafts and another user's drafts never show, and a note is cut to 60 characters"""
    user, other = make_user(world), make_user(world)
    food = category(world, user, 'Ăn uống')
    ids = [spend(world, user, food, 1_000 * n, day(n), status='draft', note='x' * 75 if n == 22 else '') for n in range(1, 23)]  # 22 drafts, one a day
    spend(world, user, food, 7_000, day(20))  # confirmed
    spend(world, user, food, 8_000, day(21), status='draft', deleted=True)
    spend(world, other, category(world, other, 'Ăn uống'), 9_999, day(21), status='draft')
    result = call(mongo, agent_db.name, user, 'list_drafts', {})
    assert result.ok and result.args == {} and result.data['total'] == 22
    assert [d['id'] for d in result.data['drafts']] == [str(one) for one in reversed(ids)][:20]  # the 22nd down to the 3rd
    assert len(result.facts) == 21 and result.facts[0] == {'id': 'drafts', 'label': 'Nháp đang chờ', 'display': '22'}
    assert result.facts[1] == {'id': str(ids[21]), 'label': 'Nháp chi · 22/11 · Ăn uống · ' + 'x' * 59 + '…', 'display': vi_money(22_000)}
    assert result.facts[-1]['display'] == vi_money(3_000)
    assert {d['id'] for d in result.data['drafts']}.isdisjoint({str(i) for i in ids[:2]})  # the two oldest are the ones left out
    assert 'userId' not in str(result.data)


def test_a_draft_says_its_kind_day_and_category_in_the_users_language_and_none_waiting_says_nothing(mongo, world, agent_db):
    """TC-F14-130 An expense and an income draft read "Nháp chi · 12/11 · Ăn uống · bún bò" and "Nháp thu · 11/11 · Thưởng" (in English "Draft expense", "Draft income", ₫55,000); a deleted category keeps its name; with nothing waiting there are no facts and the total is 0"""
    user = make_user(world)
    food, bonus, gone = category(world, user, 'Ăn uống'), category(world, user, 'Thưởng', 'income'), category(world, user, 'Cũ', deleted=True)
    a = spend(world, user, food, 55_000, '2026-11-12T03:00:00Z', status='draft', note='bún bò')  # 10:00 on 12/11 in Vietnam
    b = spend(world, user, bonus, 1_000_000, day(11), kind='income', status='draft')
    c = spend(world, user, gone, 7_000, day(10), status='draft')
    vi = call(mongo, agent_db.name, user, 'list_drafts', {})
    assert [(f['label'], f['display']) for f in vi.facts] == [
        ('Nháp đang chờ', '3'), ('Nháp chi · 12/11 · Ăn uống · bún bò', vi_money(55_000)), ('Nháp thu · 11/11 · Thưởng', vi_money(1_000_000)), ('Nháp chi · 10/11 · Cũ', vi_money(7_000))]
    assert [d['id'] for d in vi.data['drafts']] == [str(a), str(b), str(c)]
    assert [(d['type'], d['amount']) for d in vi.data['drafts']] == [('expense', 55_000), ('income', 1_000_000), ('expense', 7_000)]
    en = call(mongo, agent_db.name, user, 'list_drafts', {}, language='en')
    assert [(f['label'], f['display']) for f in en.facts] == [
        ('Waiting drafts', '3'), ('Draft expense · 12/11 · Ăn uống · bún bò', en_money(55_000)), ('Draft income · 11/11 · Thưởng', en_money(1_000_000)), ('Draft expense · 10/11 · Cũ', en_money(7_000))]
    nobody = call(mongo, agent_db.name, make_user(world), 'list_drafts', {})
    assert nobody.ok and nobody.facts == [] and nobody.data == {'total': 0, 'drafts': []}


# ---- TC-F14-131: get_streak ----

def test_the_streak_counts_consecutive_vietnam_days_with_a_confirmed_row_ending_today_or_yesterday(mongo, world, agent_db):
    """TC-F14-131 Rows on 08, 09 (23:59 +07), 10 (00:00 +07), 11 and 12/11 are a streak of 5 on the 12th and a gap on the 7th stops it; with nothing yet today the run that ends yesterday counts; drafts, deleted rows and later days never count"""
    user = make_user(world)
    food = category(world, user, 'Ăn uống')
    spend(world, user, food, 1_000, day(5))  # 05/11 and 06/11 are logged, 07/11 is not
    spend(world, user, food, 1_000, day(6))
    spend(world, user, food, 1_000, day(8))
    spend(world, user, food, 1_000, '2026-11-09T16:59:00Z')  # 23:59 on 09/11 +07
    spend(world, user, food, 1_000, '2026-11-09T17:00:00Z')  # 00:00 on 10/11 +07: a UTC day would put it on the 9th and break the run
    spend(world, user, food, 1_000, day(11))
    spend(world, user, food, 1_000, day(12), status='draft')  # a draft is no logging...
    spend(world, user, food, 1_000, day(12), deleted=True)  # ...and neither is a deleted row
    spend(world, user, food, 1_000, day(14))  # a later day than today
    today = call(mongo, agent_db.name, user, 'get_streak', {}, today=date(2026, 11, 12))
    assert today.ok and today.args == {} and today.data == {'days': 4, 'loggedToday': False}  # 11, 10, 09, 08: the 12th has nothing confirmed yet, the run ends yesterday
    assert today.facts == [{'id': 'streak', 'label': 'Chuỗi ghi chép', 'display': '4 ngày'}]
    spend(world, user, food, 2_000, day(12))
    logged = call(mongo, agent_db.name, user, 'get_streak', {}, today=date(2026, 11, 12))
    assert logged.data == {'days': 5, 'loggedToday': True} and logged.facts[0]['display'] == '5 ngày'
    assert call(mongo, agent_db.name, user, 'get_streak', {}, today=date(2026, 11, 13)).data == {'days': 5, 'loggedToday': False}  # the 13th is still open: the run to the 12th stands
    assert call(mongo, agent_db.name, user, 'get_streak', {}, today=date(2026, 11, 15)).data == {'days': 1, 'loggedToday': False}  # the 14th was logged, the 13th was not
    assert call(mongo, agent_db.name, user, 'get_streak', {}, today=date(2026, 11, 16)).data == {'days': 0, 'loggedToday': False}  # neither the 16th nor the 15th: no streak
    english = call(mongo, agent_db.name, user, 'get_streak', {}, language='en', today=date(2026, 11, 12))
    assert english.facts == [{'id': 'streak', 'label': 'Logging streak', 'display': '5 days'}]
    assert call(mongo, agent_db.name, user, 'get_streak', {}, language='en', today=date(2026, 11, 6)).facts[0]['display'] == '2 days'  # 05 and 06
    assert call(mongo, agent_db.name, make_user(world), 'get_streak', {}).data == {'days': 0, 'loggedToday': False}  # nothing: 0, not an error


def test_a_long_streak_is_counted_whole_and_another_users_days_never_lengthen_it(mongo, world, agent_db):
    """TC-F14-131 120 days in a row are 120, not a capped figure; a second user who logged every one of those days and 10 more gives this user nothing, and this user's days give the other one nothing"""
    mine, theirs = make_user(world), make_user(world)
    first = datetime(2026, 7, 14, 5, 0, tzinfo=timezone.utc)  # 120 days: 14/07 to 10/11/2026
    cat = category(world, mine, 'Ăn uống')
    for n in range(120):
        spend(world, mine, cat, 1_000, (first + timedelta(days=n)).isoformat().replace('+00:00', 'Z'))
    cat2 = category(world, theirs, 'Ăn uống')
    for n in range(-10, 120):
        spend(world, theirs, cat2, 1_000, (first + timedelta(days=n)).isoformat().replace('+00:00', 'Z'))
    assert (first + timedelta(days=119)).date() == date(2026, 11, 10)
    assert call(mongo, agent_db.name, mine, 'get_streak', {}, today=date(2026, 11, 10)).data == {'days': 120, 'loggedToday': True}
    assert call(mongo, agent_db.name, theirs, 'get_streak', {}, today=date(2026, 11, 10)).data == {'days': 130, 'loggedToday': True}
    assert call(mongo, agent_db.name, mine, 'get_streak', {}, today=date(2026, 11, 11)).data == {'days': 120, 'loggedToday': False}


# ---- TC-F14-132: the skill and the tools ----

def test_the_digest_skill_runs_its_four_tools_in_order_and_is_run_by_name_never_found_by_a_question(desk, world, agent_db):
    """TC-F14-132 ban_tin_toi is an enabled pipeline skill for today with get_period_summary, list_drafts, get_budget_pace and get_streak in order and 2-3 follow-ups, and list_drafts and get_streak are read tools with nothing the model can fill; no free question finds the digest, and the help text never offers it"""
    skill = SKILLS['ban_tin_toi']
    assert (skill.mode, skill.enabled, skill.default_period, skill.searchable) == ('pipeline', True, 'day', False)
    assert [tool.name for tool in skill.tools] == ['get_period_summary', 'list_drafts', 'get_budget_pace', 'get_streak'] and 2 <= len(skill.followups) <= 3
    assert all(SKILLS[code].searchable for code in SKILLS if code not in ('ban_tin_toi', 'hoi_tu_do', 'de_xuat_thao_tac', 'ghi_nho'))  # the free question (agent mode, T66) is reached by `none`, the proposal skill (T68) by a change verb, the memory skill (T74) by an event: never found by a question
    registry = default_registry()
    for name in ('list_drafts', 'get_streak'):
        tool = registry.tools[name]
        assert (tool.side_effect, tool.timeout_ms) == ('read', 5000) and tool.description and tool.args.model_json_schema().get('properties', {}) == {}
    assert registry.tools['list_drafts'].collections == ('transactions', 'categories') and registry.tools['get_streak'].collections == ('transactions',)
    rows = {row['name']: row for row in agent_db['agentTools'].find({'name': {'$in': ['list_drafts', 'get_streak']}})}
    assert sorted(rows) == ['get_streak', 'list_drafts'] and all(row['enabled'] and row['sideEffect'] == 'read' and len(row['embedding']) == DIMENSIONS for row in rows.values())
    stored = agent_db['agentSkills'].find_one({'code': 'ban_tin_toi'})
    assert stored['searchable'] is False and stored['defaultPeriod'] == 'day' and [t['name'] for t in stored['tools']] == [t.name for t in skill.tools] and stored['embedding']
    user = make_user(world)
    seed_stats(world, user)
    for n, text in enumerate(('bản tin tối', 'evening digest', 'bản tin tối hôm nay thế nào', 'digest')):
        body = ask(desk.client, desk.auth, user, text=text, requestId=f'q-{n}').json()
        assert body['route'] == 'rules' and turn_row(agent_db, user, f'q-{n}')['skill'] != 'ban_tin_toi' and not body['text'].startswith('Bản tin tối'), text
    assert ask(desk.client, desk.auth, user, text='cho mình xem tình hình chung nhé', requestId='hi').json()['text'].count('bản tin tối') == 0  # the help text offers 3 questions, none of them the digest
    assert turn_row(agent_db, user, 'hi')['skill'] is None
    assert desk.model.calls == 0


# ---- TC-F14-133: the digest with spending ----

def test_the_digest_has_todays_total_the_waiting_drafts_the_daily_limit_and_the_streak_and_returns_the_draft_ids(desk, agent_db):
    """TC-F14-133 trigger schedule with skill ban_tin_toi for a user with 150.000 spent today, 2 waiting drafts, a budget on day 12 and a 5-day streak skips rewrite_question, recall_memory and find_skills and says today's total, the 2 drafts, 100.000 ₫ a day and the streak; the draft ids come back in the card, newest first; 0 model calls"""
    user = make_user(desk.world)
    mine = ledger(desk.world, user)
    body = evening(desk, user, requestId='eve')
    assert body['route'] == 'rules' and body['steps'] == SCHEDULED and desk.model.calls == 0
    assert shown(body) == DIGEST_FACTS
    lines = [f'- {label}: {display}' for label, display in DIGEST_FACTS]
    assert body['text'] == '\n'.join(['Bản tin tối hôm nay (12/11/2026):', *lines,
                                      'Nguồn: Giao dịch đã xác nhận 12/11/2026; nháp đang chờ; ngân sách tháng này; chuỗi ghi chép'])
    assert body['card'] == {'kind': 'drafts', 'ids': [str(one) for one in mine.drafts]}
    assert body['sources'] == ['Giao dịch đã xác nhận 12/11/2026; nháp đang chờ; ngân sách tháng này; chuỗi ghi chép'] and 2 <= len(body['followups']) <= 3
    assert body['followups'] == [chip['vi'] for chip in SKILLS['ban_tin_toi'].followups]
    row = turn_row(agent_db, user, 'eve')
    assert (row['trigger'], row['skill'], row['retrieval'], row['route'], row['guard'], row['command']) == ('schedule', 'ban_tin_toi', 'direct', 'rules', 'pass', False)
    assert [(c['tool'], c['ok']) for c in row['toolCalls']] == [(t.name, True) for t in SKILLS['ban_tin_toi'].tools]
    assert row['toolCalls'][0]['args'] == {'start': TODAY, 'end': TODAY} and row['toolCalls'][2]['args'] == {'month': '2026-11', 'categoryIds': [], 'explain': False}
    assert row['card'] == body['card'] and row['answer'] == body['text'] and 'userId' not in str(row['toolCalls'])


def test_the_digest_in_english_and_the_chat_command_gives_the_same_text_and_the_same_card(desk, agent_db):
    """TC-F14-133 /tongket (a chat turn that names ban_tin_toi) says the same text and returns the same card as the cron's turn, without searching and without counting as a question; in English the labels are English and money is ₫55,000"""
    user = make_user(desk.world)
    ledger(desk.world, user)
    scheduled, command = evening(desk, user, requestId='cron'), evening(desk, user, how='chat', requestId='now')
    assert command['steps'] == COMMAND and (command['text'], command['facts'], command['card'], command['sources']) == (scheduled['text'], scheduled['facts'], scheduled['card'], scheduled['sources'])
    assert turn_row(agent_db, user, 'now')['command'] is True and turn_row(agent_db, user, 'now')['trigger'] == 'chat'
    english = evening(desk, user, language='en', requestId='cron-en')
    assert english['text'].splitlines()[0] == 'Evening digest for today (12/11/2026):'
    assert shown(english)[:5] == [('Expense', en_money(150_000)), ('Income', en_money(0)), ('Net (income − expense)', en_money(-150_000)), ('Waiting drafts', '2'),
                                  ('Draft expense · 12/11 · Ăn uống · bún bò', en_money(55_000))]
    assert shown(english)[-2] == ('Forecast · Overall', f"{en_money(1_900_000)} left for 19 days → at most {en_money(100_000)} a day; at this pace the month ends at about {en_money(1_500_000)}")
    assert shown(english)[-1] == ('Logging streak', '5 days') and english['card'] == scheduled['card']
    assert desk.model.calls == 0


def test_the_digest_without_a_budget_or_a_draft_is_today_and_the_streak_and_has_no_card(desk):
    """TC-F14-133 With spending today and no budget and no draft the digest is the three totals and the streak: no pace line, no draft lines, no card"""
    user = make_user(desk.world)
    spend(desk.world, user, category(desk.world, user, 'Ăn uống'), 45_000, day(12))
    body = evening(desk, user)
    assert shown(body) == [('Chi', vi_money(45_000)), ('Thu', vi_money(0)), ('Còn lại (thu − chi)', vi_money(-45_000)), ('Chuỗi ghi chép', '1 ngày')]
    assert 'card' not in body and body['text'].startswith('Bản tin tối hôm nay (12/11/2026):')


# ---- TC-F14-134: a quiet day ----

def test_a_day_with_something_logged_but_nothing_to_say_sends_nothing(desk, agent_db):
    """TC-F14-134 An income today and no expense, no waiting draft and no pace line answers an empty text with no facts, sources, chips or card, so Express sends nothing; the turn row keeps no answer, so it does not look like an answer that went to the chat"""
    user = make_user(desk.world)
    spend(desk.world, user, category(desk.world, user, 'Lương', 'income'), 15_000_000, day(12), kind='income')
    body = evening(desk, user, requestId='quiet')
    assert body['text'] == '' and body['facts'] == [] and body['sources'] == [] and body['followups'] == [] and 'card' not in body
    assert body['route'] == 'rules' and body['steps'] == SCHEDULED
    row = turn_row(agent_db, user, 'quiet')
    assert row['answer'] is None and row['route'] == 'rules' and row['facts'] == [] and [c['ok'] for c in row['toolCalls']] == [True] * 4  # the tools ran, they found nothing to say
    assert evening(desk, user, requestId='quiet') == {'error': {'code': 'DUPLICATE', 'message': 'This request was already answered'}}  # still one turn per requestId


def test_what_makes_a_quiet_day_a_digest_an_expense_a_waiting_draft_or_a_pace_line(desk):
    """TC-F14-134 The same income-only day is quiet before day 5 even with a budget (no pace yet), and becomes a digest with a budget on day 12 (a pace line), with a waiting draft (drafts always count) or with an expense"""
    def lonely(when=12):
        user = make_user(desk.world)
        spend(desk.world, user, category(desk.world, user, 'Lương', 'income'), 15_000_000, day(when), kind='income')
        return user

    early = lonely(when=3)
    desk.world['budgets'].insert_one({'userId': early, 'month': '2026-11', 'categoryId': None, 'limit': 2_500_000})
    assert evening(desk, early, today='2026-11-03')['text'] == ''  # day 3: no pace before day 5

    with_budget = lonely()
    desk.world['budgets'].insert_one({'userId': with_budget, 'month': '2026-11', 'categoryId': None, 'limit': 2_500_000})
    budget = evening(desk, with_budget)  # day 12, nothing spent: the pace line says 131.578 a day
    assert [label for label, _ in shown(budget)] == ['Chi', 'Thu', 'Còn lại (thu − chi)', 'Dự báo · Tổng', 'Chuỗi ghi chép'] and 'card' not in budget
    assert shown(budget)[1] == ('Thu', vi_money(15_000_000))

    with_draft = lonely()
    draft = spend(desk.world, with_draft, category(desk.world, with_draft, 'Ăn uống'), 55_000, day(12), status='draft', note='phở')
    waiting = evening(desk, with_draft)
    assert waiting['card'] == {'kind': 'drafts', 'ids': [str(draft)]} and ('Nháp đang chờ', '1') in shown(waiting)

    with_expense = lonely()
    spend(desk.world, with_expense, category(desk.world, with_expense, 'Ăn uống'), 45_000, day(12))
    assert shown(evening(desk, with_expense))[0] == ('Chi', vi_money(45_000))


# ---- TC-F14-135: nothing logged ----

def test_a_day_with_nothing_logged_and_no_draft_gets_one_nudge_line_in_the_users_language(desk, world, agent_db):
    """TC-F14-135 A user with nothing today, or only yesterday's rows, a deleted row or a deleted draft, gets one line (no facts, no sources, no card, no chips), in Vietnamese or English, even with a budget on day 12"""
    fresh = make_user(world)
    old = make_user(world)
    spend(world, old, category(world, old, 'Ăn uống'), 45_000, day(11))
    gone = make_user(world)
    cat = category(world, gone, 'Ăn uống')
    spend(world, gone, cat, 45_000, day(12), deleted=True)
    spend(world, gone, cat, 45_000, day(12), status='draft', deleted=True)
    world['budgets'].insert_one({'userId': gone, 'month': '2026-11', 'categoryId': None, 'limit': 2_500_000})
    for n, user in enumerate((fresh, old, gone)):
        body = evening(desk, user, requestId=f'nudge-{n}')
        assert (body['text'], body['facts'], body['sources'], body['followups'], body['route'], body['steps']) == (NUDGE_VI, [], [], [], 'rules', SCHEDULED)
        assert 'card' not in body and '\n' not in body['text'] and not any(ch.isdigit() for ch in body['text'])
        assert evening(desk, user, language='en')['text'] == NUDGE_EN
        assert turn_row(agent_db, user, f'nudge-{n}')['answer'] == NUDGE_VI and turn_row(agent_db, user, f'nudge-{n}')['facts'] == []


def test_waiting_drafts_alone_are_a_digest_not_a_nudge_and_the_streak_runs_to_yesterday(desk):
    """TC-F14-135 With a draft waiting and nothing confirmed today the digest lists the draft with 0 spent and counts the streak through yesterday (rows on 10 and 11/11: 2 days); the draft ids come back in the card"""
    user = make_user(desk.world)
    food = category(desk.world, user, 'Ăn uống')
    spend(desk.world, user, food, 30_000, day(10))
    spend(desk.world, user, food, 40_000, day(11))
    draft = spend(desk.world, user, food, 55_000, day(12), status='draft', note='bún bò')
    body = evening(desk, user)
    assert shown(body) == [('Chi', vi_money(0)), ('Thu', vi_money(0)), ('Còn lại (thu − chi)', vi_money(0)), ('Nháp đang chờ', '1'),
                           ('Nháp chi · 12/11 · Ăn uống · bún bò', vi_money(55_000)), ('Chuỗi ghi chép', '2 ngày')]
    assert body['card'] == {'kind': 'drafts', 'ids': [str(draft)]} and body['text'] != NUDGE_VI


# ---- TC-F14-136: the weekly and monthly reports ----

@pytest.fixture
def report_desk(desk, world):
    """The fixture's November (1.100.000 spent, 17.000.000 earned) with its two budgets, for the report tests."""
    user = make_user(world)
    seed_budgets(world, user, seed_stats(world, user)['categories'])
    return SimpleNamespace(user=user)


def test_the_sunday_report_by_schedule_says_what_the_chat_command_says(desk, report_desk, agent_db):
    """TC-F14-136 tong_ket_tuan on Sunday 29/11 by schedule has the text and facts of /tuan (the same skill by chat): the whole week 23-29/11 against 16-22/11, 300.000 spent against 50.000 (up 250.000, +500%), and skips the search nodes"""
    user = report_desk.user
    scheduled = ask(desk.client, desk.auth, user, trigger='schedule', skill='tong_ket_tuan', text=None, today='2026-11-29', channel='telegram', threadKey='tg').json()
    command = ask(desk.client, desk.auth, user, trigger='chat', skill='tong_ket_tuan', text=None, today='2026-11-29', channel='telegram', threadKey='tg').json()
    assert scheduled['steps'] == SCHEDULED and command['steps'] == COMMAND and scheduled['route'] == 'rules'
    assert (scheduled['text'], scheduled['facts'], scheduled['sources'], scheduled['followups']) == (command['text'], command['facts'], command['sources'], command['followups'])
    assert scheduled['text'].splitlines()[0] == 'Tổng kết tuần này (23/11/2026–29/11/2026), tính các giao dịch đã xác nhận:'
    line = next(f['display'] for f in scheduled['facts'] if f['label'].startswith('Chi so với'))
    assert line == f"{vi_money(300_000)} (23/11/2026–29/11/2026) so với {vi_money(50_000)} (16/11/2026–22/11/2026), tăng {vi_money(250_000)} (+500%)"
    assert desk.model.calls == 0 and 'card' not in scheduled


def test_the_day_one_report_by_schedule_is_the_month_that_ended_with_suggested_budgets_for_the_new_one(desk, report_desk, agent_db):
    """TC-F14-136 tong_ket_thang on Tue 01/12 with month 2026-11 (the month that just ended) reads November's totals and budgets and suggests December's limits from the 3 months before it, and its text is /thang's with the same month"""
    user = report_desk.user
    body = {'skill': 'tong_ket_thang', 'text': None, 'today': '2026-12-01', 'month': '2026-11', 'channel': 'telegram', 'threadKey': 'tg'}
    scheduled = ask(desk.client, desk.auth, user, trigger='schedule', requestId='day1', **body).json()
    command = ask(desk.client, desk.auth, user, trigger='chat', **body).json()
    assert scheduled['steps'] == SCHEDULED and (scheduled['text'], scheduled['facts']) == (command['text'], command['facts'])
    assert scheduled['text'].splitlines()[0] == 'Tổng kết tháng 11/2026, tính các giao dịch đã xác nhận:'
    assert [f['display'] for f in scheduled['facts'][:3]] == [vi_money(1_100_000), vi_money(17_000_000), vi_money(15_900_000)]  # the fixture's expected November summary
    assert [(f['label'], f['display']) for f in scheduled['facts'] if f['label'].startswith('Ngân sách ·')] == [
        ('Ngân sách · Tổng', f"còn {vi_money(900_000)} (đã chi {vi_money(1_100_000)} / {vi_money(2_000_000)}, 55%)"),
        ('Ngân sách · Ăn uống', f"còn {vi_money(35_000)} (đã chi {vi_money(215_000)} / {vi_money(250_000)}, 86%)")]
    assert [(f['label'], f['display']) for f in scheduled['facts'] if f['label'].startswith('Gợi ý')] == [
        ('Gợi ý ngân sách tháng 12/2026 · Mua sắm', vi_money(500_000)), ('Gợi ý ngân sách tháng 12/2026 · Hoá đơn', vi_money(300_000)),
        ('Gợi ý ngân sách tháng 12/2026 · Ăn uống', vi_money(250_000)), ('Gợi ý ngân sách tháng 12/2026 · Đi lại', vi_money(100_000))]  # November's totals, up to the next 50.000
    row = turn_row(agent_db, user, 'day1')
    assert [(c['tool'], c['args']['month']) for c in row['toolCalls'] if 'month' in c['args']] == [('get_budgets', '2026-11'), ('suggest_budgets', '2026-12')]
    assert desk.model.calls == 0


# ---- TC-F14-137: two users ----

def test_a_second_user_never_changes_a_line_of_the_digest_and_the_cards_hold_only_their_own_drafts(desk, mongo, agent_db):
    """TC-F14-137 With a second user on the same categories, days and budget but other amounts, a longer streak and other drafts, each digest keeps its own figures, drafts and streak (5 and 12 days), no amount of the other appears, each card holds only its own draft ids, and list_drafts and get_streak called for one never return the other's"""
    a, b = make_user(desk.world), make_user(desk.world)
    mine, theirs = ledger(desk.world, a), ledger(desk.world, b, scale=3, longer=True)  # b logged every day from 1/11: 12 days
    first, second = evening(desk, a), evening(desk, b)
    assert shown(first) == DIGEST_FACTS and first['card']['ids'] == [str(one) for one in mine.drafts]
    assert shown(second)[0] == ('Chi', vi_money(450_000)) and ('Chuỗi ghi chép', '12 ngày') in shown(second)
    assert second['card'] == {'kind': 'drafts', 'ids': [str(one) for one in theirs.drafts]} and set(first['card']['ids']).isdisjoint(second['card']['ids'])
    for amount in (450_000, 165_000, 3_000_000):  # 3 x today's spending, the draft and the draft income
        assert vi_money(amount) not in first['text']
    for amount in (150_000, 55_000, 1_000_000):
        assert vi_money(amount) not in second['text']
    assert [d['id'] for d in call(mongo, agent_db.name, a, 'list_drafts', {}).data['drafts']] == first['card']['ids']
    assert call(mongo, agent_db.name, a, 'get_streak', {}, today=date(2026, 11, 12)).data['days'] == 5


# ---- TC-F14-138: a scheduled turn that cannot run ----

def test_a_scheduled_turn_that_cannot_run_is_an_error_express_skips_never_a_help_text_or_a_try_again_line(desk, world, agent_db, monkeypatch):
    """TC-F14-138 A tool that fails, a skill that is unknown or missing makes a scheduled turn 500 INTERNAL with no row left behind (so Express skips that user this run), where a chat turn would answer the help text or "Mình chưa lấy được số liệu"; the same requestId can be sent again"""
    user = make_user(world)
    ledger(world, user)
    monkeypatch.setattr(get_period_summary, 'summarize', lambda ctx, args: 1 / 0)
    chat = evening(desk, user, how='chat', requestId='chat-broken')
    assert chat['text'].startswith('Mình chưa lấy được số liệu') and chat['route'] == 'rules'  # a person asked: the line tells them to try again
    broken = ask(desk.client, desk.auth, user, trigger='schedule', skill='ban_tin_toi', text=None, today=TODAY, channel='telegram', threadKey='tg', requestId='cron-broken')
    assert (broken.status_code, broken.json()['error']['code']) == (500, 'INTERNAL') and 'ZeroDivision' not in broken.text and 'Mình chưa' not in broken.text
    assert agent_db['agentTurns'].count_documents({'requestId': 'cron-broken'}) == 0
    monkeypatch.undo()
    for skill in ('khong_co_ky_nang', None, 'thu_chi_ky '):
        rid = f'cron-{skill}'
        failed = ask(desk.client, desk.auth, user, trigger='schedule', skill=skill, text=None, today=TODAY, channel='telegram', threadKey='tg', requestId=rid)
        assert failed.status_code == 500 and 'Mình trả lời' not in failed.text and 'Mình chưa' not in failed.text, skill
        assert agent_db['agentTurns'].count_documents({'requestId': rid}) == 0
    retry = ask(desk.client, desk.auth, user, trigger='schedule', skill='ban_tin_toi', text=None, today=TODAY, channel='telegram', threadKey='tg', requestId='cron-broken')
    assert retry.status_code == 200 and retry.json()['text'].startswith('Bản tin tối')
    assert ask(desk.client, desk.auth, user, trigger='schedule', skill='thu_chi_ky', text=None, today=TODAY).status_code == 200  # a pipeline skill other than the digest is fine


# ---- TC-F14-139: no question cap ----

def test_a_scheduled_turn_is_never_capped_and_never_counts_against_the_question_cap(desk, agent_db):
    """TC-F14-139 Three scheduled digests and a /tongket leave the 20th question of the day on Telegram answered and the 21st capped, as before; and a user who is over the cap still gets the digest by schedule and by /tongket"""
    user = make_user(desk.world)
    ledger(desk.world, user)
    cap = graph.CAPS['telegram']
    agent_db['agentTurns'].insert_many([{'userId': user, 'channel': 'telegram', 'threadKey': 'tg', 'trigger': 'chat', 'command': False, 'requestId': f'used-{i}',
                                        'createdAt': NOW - timedelta(minutes=i + 1)} for i in range(cap - 1)])  # 19 of 20 used
    for n in range(3):
        digest = evening(desk, user, requestId=f'digest-{n}')
        assert digest['route'] == 'rules' and digest['text'].startswith('Bản tin tối')
    assert evening(desk, user, how='chat')['route'] == 'rules'  # /tongket is a command
    assert agent_db['agentTurns'].count_documents({'userId': user, 'trigger': 'schedule'}) == 3
    question = lambda: ask(desk.client, desk.auth, user, text='hôm nay tiêu bao nhiêu', channel='telegram', threadKey='tg').json()['route']
    assert question() == 'rules'  # the 20th
    assert question() == 'capped'  # the 21st
    over = evening(desk, user)  # over the cap, the digest still goes out
    assert over['route'] == 'rules' and over['text'].startswith('Bản tin tối') and evening(desk, user, how='chat')['route'] == 'rules'
