# T57 on a throwaway mongod: the three skills after the first eight (docs/02 §2.11.2 A2 and A3, §2.11.3 skill and tool tables, §2.11.8 "One comparison rule" and
# "No data leaks between users"; docs/07 §7.9.3 *pipeline path*, *two users*): why spending rose (`giai_thich_tang_chi`), the month-end forecast
# (`du_bao_cuoi_thang`) and the search (`tim_giao_dich`), with the tools find_unusual, pick_tip and search_transactions and the two arguments compare_periods gained.
# Every figure is worked out below from the raw rows with plain Python and written out by hand, never taken from the code under test.
import json
import unicodedata
from datetime import date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient

from agent import routing
from agent.skills import FOLDER, load_skills, read_skill
from agent.tools import default_registry
from test_new_tools import Spy
from test_new_tools import call as run_tool
from test_new_tools import category as make_category
from fake_anthropic import FakeAnthropic
from turn_helpers import NOW, ask, en_money, make_user, make_wallet, turn_row, vi_money

ROOT = Path(__file__).resolve().parents[2]
PACE = json.loads((ROOT / 'shared' / 'fixtures' / 'pace.json').read_text(encoding='utf-8'))['pace']
PIPELINE = ['ingress', 'load_context', 'detect_language', 'rewrite_question', 'recall_memory', 'find_skills', 'decide', 'act', 'generate_answer', 'guard_output', 'suggest_followups',
            'save_turn']
COMMAND = [step for step in PIPELINE if step != 'find_skills']  # a chat turn that names its skill skips the search
NEW = ['du_bao_cuoi_thang', 'giai_thich_tang_chi', 'tim_giao_dich']
MONTH = {'start': '2026-11-01', 'end': '2026-11-30', 'unit': 'month'}


# ---- the rows: written out once, summed by plain Python below ----

def row(category, amount, at, **fields):
    """A transaction as the oracle sees it: a confirmed expense unless `fields` say otherwise (kind, status, deleted, note, merchant). `at` is an instant in UTC."""
    return {'category': category, 'amount': amount, 'at': at, 'kind': 'expense', 'status': 'confirmed', 'deleted': False, 'note': '', 'merchant': None, **fields}


STORY = [
    # Mua sắm. The 90 days before 1/11 (3/8-31/10) hold 6 rows 100, 150, 200, 200, 250 and 300 thousand: the median is 200.000, so 3 times it is 600.000.
    row('Mua sắm', 100_000, '2026-08-10T05:00:00Z'), row('Mua sắm', 150_000, '2026-09-05T05:00:00Z'), row('Mua sắm', 200_000, '2026-09-20T05:00:00Z'),
    row('Mua sắm', 250_000, '2026-10-10T05:00:00Z'), row('Mua sắm', 300_000, '2026-10-20T05:00:00Z'), row('Mua sắm', 200_000, '2026-10-28T05:00:00Z'),
    row('Mua sắm', 780_000, '2026-11-11T05:00:00Z', note='Shopee'), row('Mua sắm', 600_000, '2026-11-20T05:00:00Z', note='Laptop'),  # 3.9 times the median; exactly 3 times
    row('Mua sắm', 999_000, '2026-11-15T05:00:00Z', status='draft'), row('Mua sắm', 888_000, '2026-11-16T05:00:00Z', deleted=True),  # neither is money
    # Ăn uống: only 4 rows in the 90 days before November, too few for a median, so the 400.000 of 12/11 is not flagged.
    row('Ăn uống', 50_000, '2026-10-10T05:00:00Z'), row('Ăn uống', 60_000, '2026-10-12T05:00:00Z'), row('Ăn uống', 40_000, '2026-10-15T05:00:00Z'),
    row('Ăn uống', 50_000, '2026-10-18T05:00:00Z'),
    row('Ăn uống', 55_000, '2026-11-05T05:00:00Z'), row('Ăn uống', 400_000, '2026-11-12T05:00:00Z'), row('Ăn uống', 45_000, '2026-11-20T05:00:00Z'),
    row('Ăn uống', 10_000, '2026-10-31T17:30:00Z'),  # 00:30 on 1/11 in Vietnam: November
    row('Đi lại', 100_000, '2026-10-05T05:00:00Z'), row('Đi lại', 120_000, '2026-11-08T05:00:00Z'),
    row('Giải trí', 200_000, '2026-10-10T05:00:00Z'), row('Giải trí', 50_000, '2026-10-25T16:30:00Z'),  # 23:30 on 25/10: inside 01-25/10
    row('Giải trí', 70_000, '2026-10-25T17:30:00Z'),  # 00:30 on 26/10: outside
    row('Lương', 15_000_000, '2026-11-01T05:00:00Z', kind='income'),
]


def vn_day(at):
    return (datetime.fromisoformat(at.replace('Z', '+00:00')) + timedelta(hours=7)).date()


def total(rows, category, first, last, kind='expense'):
    """What the confirmed, not deleted rows of one category add up to over the Vietnam days first..last (ISO texts)."""
    return sum(r['amount'] for r in rows if r['category'] == category and r['kind'] == kind and r['status'] == 'confirmed' and not r['deleted']
               and first <= vn_day(r['at']).isoformat() <= last)


def flow(rows, first, last, kind='expense'):
    names = {r['category'] for r in rows}
    return sum(total(rows, name, first, last, kind) for name in names)


def build(world, user, rows, scale=1):
    """The categories and the rows of `rows` for one user; amounts times `scale`. Returns {category name: id}."""
    ids = {name: make_category(world, user, name, kind='income' if name == 'Lương' else 'expense') for name in dict.fromkeys(r['category'] for r in rows)}
    docs = []
    for r in rows:
        doc = {'userId': user, 'walletId': ObjectId(), 'categoryId': ids[r['category']], 'type': r['kind'], 'amount': r['amount'] * scale, 'note': r['note'], 'status': r['status'],
               'occurredAt': datetime.fromisoformat(r['at'].replace('Z', '+00:00')), 'deletedAt': NOW if r['deleted'] else None}
        if r['merchant']:
            doc['receipt'] = {'merchant': r['merchant']}
        docs.append(doc)
    world['transactions'].insert_many(docs)
    return ids


def budget(world, user, category_id, limit, month='2026-11'):
    world['budgets'].insert_one({'userId': user, 'month': month, 'categoryId': category_id, 'limit': limit})


@pytest.fixture
def story(turn_app, world, auth):
    """A user with the STORY rows and a wallet, and a second user whose rows are the same on the same days, ten times the amount, under the same category names."""
    user, other = make_user(world), make_user(world)
    ids = build(world, user, STORY)
    build(world, other, STORY, scale=10)
    make_wallet(world, user, 'MoMo', 650_000, aliases=['mm'])
    model = FakeAnthropic()
    app = turn_app(model=model, now=lambda: NOW)
    return SimpleNamespace(user=user, other=other, ids=ids, client=TestClient(app), model=model, auth=auth, world=world, make=turn_app)


def say(story, text, who=None, **fields):
    return ask(story.client, story.auth, who or story.user, text=text, **fields).json()


def shown(body):
    return [(fact['label'], fact['display']) for fact in body['facts']]


def tool(mongo, agent_db, user, name, args, **kw):
    return run_tool(mongo, agent_db.name, user, name, args, **kw)


# ---- the oracle: the story's own numbers, checked against the hand-written ones the tests use ----

def test_the_stories_oracle_sums_are_the_hand_written_numbers():
    """TC-F14-170 The raw rows of the story add up, by Vietnam day, to the figures the other tests write out: November and October to the 25th per category, and the draft, the deleted row and the 26/10 row are out"""
    nov, october = ('2026-11-01', '2026-11-25'), ('2026-10-01', '2026-10-25')
    assert [total(STORY, name, *nov) for name in ('Mua sắm', 'Ăn uống', 'Đi lại', 'Giải trí')] == [1_380_000, 510_000, 120_000, 0]
    assert [total(STORY, name, *october) for name in ('Mua sắm', 'Ăn uống', 'Đi lại', 'Giải trí')] == [550_000, 200_000, 100_000, 250_000]
    assert (flow(STORY, *nov), flow(STORY, *october)) == (2_010_000, 1_100_000)
    assert [total(STORY, 'Mua sắm', f'2026-{m:02d}-01', f'2026-{m:02d}-31') for m in (8, 9, 10)] == [100_000, 350_000, 750_000]  # the 3 months before


# ---- giai_thich_tang_chi: the report ----

WHY_FACTS = [
    ('Chi so với cùng kỳ trước', f"{vi_money(2_010_000)} (01/11/2026–25/11/2026) so với {vi_money(1_100_000)} (01/10/2026–25/10/2026), tăng {vi_money(910_000)} (+82,7%)"),
    ('Thay đổi · Mua sắm', f"{vi_money(1_380_000)} so với {vi_money(550_000)}, tăng {vi_money(830_000)} (+150,9%)"),
    ('Thay đổi · Ăn uống', f"{vi_money(510_000)} so với {vi_money(200_000)}, tăng {vi_money(310_000)} (+155%)"),
    ('Thay đổi · Giải trí', f"{vi_money(0)} so với {vi_money(250_000)}, giảm {vi_money(250_000)} (-100%)"),
    ('Khoản bất thường · 11/11 · Mua sắm · Shopee', f"{vi_money(780_000)}, gấp 3,9 lần mức thường ngày {vi_money(200_000)}"),
    ('Gợi ý [R2]', f"Mua sắm tăng {vi_money(830_000)} (+150,9%) so với cùng kỳ và chưa có ngân sách; gợi ý đặt {vi_money(350_000)}/tháng, theo mức 3 tháng trước"),
]


def test_the_report_has_the_three_most_changed_categories_the_unusual_row_and_one_tip_with_a_budget_card(story, agent_db):
    """TC-F14-170 "sao tháng này tiêu nhiều vậy?" on Wed 25/11 answers 01-25/11 against 01-25/10 by rules: the total, the 3 categories that changed most (Đi lại, +20.000, is the fourth and left out), the one unusual row (780.000 against the median 200.000), rule R2's tip with a card whose limit (350.000, the median of the 3 months before) is worked out by code, and no write"""
    body = say(story, 'sao tháng này tiêu nhiều vậy?', requestId='why')
    row = turn_row(agent_db, story.user, 'why')
    assert (row['skill'], row['retrieval'], row['route'], row['guard']) == ('giai_thich_tang_chi', 'direct', 'rules', 'pass') and story.model.calls == 0
    assert body['route'] == 'rules' and body['steps'] == PIPELINE and shown(body) == WHY_FACTS
    assert [(call['tool'], call['ok']) for call in row['toolCalls']] == [('compare_periods', True), ('find_unusual', True), ('pick_tip', True)]
    assert row['toolCalls'][0]['args'] == {'start': '2026-11-01', 'end': '2026-11-30', 'unit': 'month', 'categoryIds': [], 'type': 'expense', 'top': 3}
    assert body['card'] == {'kind': 'budget_tip', 'categoryId': str(story.ids['Mua sắm']), 'limit': 350_000} and row['card'] == body['card']
    assert 'tháng này (11/2026)' in body['text'] and 'Nguồn' in body['text'] and body['sources'] == ['So sánh cùng kỳ 11/2026; trung vị 90 ngày của từng danh mục']
    assert 2 <= len(body['followups']) <= 3 and 'userId' not in str(row['toolCalls'])
    assert 'Thu' not in str(shown(body)) and '999.000' not in body['text'] and '888.000' not in body['text']  # no income line, no draft, no deleted row


def test_a_week_is_compared_with_the_same_days_of_the_week_before_and_agrees_with_the_comparison_skill(story):
    """TC-F14-177 "vì sao tuần này chi nhiều hơn" on Wed 25/11 compares 23-25/11 with 16-18/11, and its total line is word for word the line "tuần này so với tuần trước" gives: one comparison rule (docs/02 §2.11.8)"""
    why = say(story, 'vì sao tuần này chi nhiều hơn')
    versus = say(story, 'tuần này so với tuần trước')
    expense = f"{vi_money(0)} (23/11/2026–25/11/2026) so với {vi_money(0)} (16/11/2026–18/11/2026), cả hai kỳ đều không có khoản chi nào"
    assert dict(shown(why))['Chi so với cùng kỳ trước'] == dict(shown(versus))['Chi so với cùng kỳ trước'] == expense
    assert total(STORY, 'Mua sắm', '2026-11-23', '2026-11-25') == 0 == flow(STORY, '2026-11-16', '2026-11-18')  # worked out from the raw rows: nothing in either week
    month = say(story, 'sao tháng này tiêu nhiều vậy?')
    assert dict(shown(month))['Chi so với cùng kỳ trước'] == dict(shown(say(story, 'tháng này so với tháng trước?')))['Chi so với cùng kỳ trước']


def test_a_past_month_is_the_whole_month_against_the_whole_month_before(story):
    """TC-F14-177 "sao tháng 10 tiêu nhiều vậy" compares 01-31/10 with 01-30/09 as the rule says (not a month to date), the unusual rows are those of October and its categories are the ones that changed most"""
    body = say(story, 'sao tháng 10 tiêu nhiều vậy')
    october, september = flow(STORY, '2026-10-01', '2026-10-31'), flow(STORY, '2026-09-01', '2026-09-30')
    assert (october, september) == (1_370_000, 350_000)  # 750.000 Mua sắm + 200.000 Ăn uống + 100.000 Đi lại + 320.000 Giải trí (the row at 00:30 on 1/11 is November); 350.000 in September
    assert dict(shown(body))['Chi so với cùng kỳ trước'] == (
        f"{vi_money(1_370_000)} (01/10/2026–31/10/2026) so với {vi_money(350_000)} (01/09/2026–30/09/2026), tăng {vi_money(1_020_000)} (+291,4%)")
    assert [label for label, _ in shown(body) if label.startswith('Thay đổi')] == ['Thay đổi · Mua sắm', 'Thay đổi · Giải trí', 'Thay đổi · Ăn uống'] and 'tháng 10/2026' in body['text']


def test_the_english_report_is_the_same_numbers_in_english_words(story):
    """TC-F14-170 The same question in English ("why is my spending up this month?") gives the same figures with the English labels, money and the tip in English"""
    body = say(story, 'why is my spending up this month?', language='en')
    assert body['route'] == 'rules' and [label for label, _ in shown(body)] == ['Expense vs the period before', 'Change · Mua sắm', 'Change · Ăn uống', 'Change · Giải trí',
                                                                                'Unusual · 11/11 · Mua sắm · Shopee', 'Tip [R2]']
    assert dict(shown(body))['Change · Mua sắm'] == f"{en_money(1_380_000)} vs {en_money(550_000)}, up {en_money(830_000)} (+150.9%)"
    assert dict(shown(body))['Unusual · 11/11 · Mua sắm · Shopee'] == f"{en_money(780_000)}, 3.9 times the usual {en_money(200_000)}"
    assert dict(shown(body))['Tip [R2]'] == (f"Mua sắm is up {en_money(830_000)} (+150.9%) on the same days and has no budget; suggested {en_money(350_000)}/month, from the 3 months before")
    assert body['card']['limit'] == 350_000


def test_a_chat_turn_that_names_the_skill_with_empty_text_works_and_is_a_command(story, agent_db):
    """TC-F14-175 A chat turn with skill giai_thich_tang_chi and no text (T58's /visao) answers this month's report by rules, skips the question steps, is marked a command, and does not count against the daily limit"""
    for number, text in enumerate((None, '', '   ')):
        rid = f'visao-{number}'
        body = ask(story.client, story.auth, story.user, text=text, skill='giai_thich_tang_chi', requestId=rid, channel='telegram', threadKey='tg').json()
        row = turn_row(agent_db, story.user, rid)
        assert body['route'] == 'rules' and body['steps'] == COMMAND and shown(body) == WHY_FACTS, text
        assert (row['skill'], row['command'], row['question']) == ('giai_thich_tang_chi', True, None) and story.model.calls == 0
    assert body['card']['kind'] == 'budget_tip' and 'tháng này (11/2026)' in body['text']


def test_a_second_user_with_the_same_names_and_days_changes_no_number_and_reads_only_his_own(story, agent_db):
    """TC-F14-175 The other user's rows (same category names, same days, ten times the amount) change nothing in the first user's report, which is word for word the same after the other's question; his own report has his own numbers, and the card names his own category id"""
    before = say(story, 'sao tháng này tiêu nhiều vậy?', requestId='mine-1')
    theirs = say(story, 'sao tháng này tiêu nhiều vậy?', who=story.other, requestId='theirs')
    after = say(story, 'sao tháng này tiêu nhiều vậy?', requestId='mine-2')
    assert shown(before) == shown(after) == WHY_FACTS and before['card'] == after['card'] and before['text'] == after['text']
    assert dict(shown(theirs))['Thay đổi · Mua sắm'] == f"{vi_money(13_800_000)} so với {vi_money(5_500_000)}, tăng {vi_money(8_300_000)} (+150,9%)"
    assert theirs['card']['categoryId'] != before['card']['categoryId'] and theirs['card']['limit'] == 3_500_000
    own = {str(c['_id']) for c in agent_db['categories'].find({'userId': story.other})}
    assert theirs['card']['categoryId'] in own and before['card']['categoryId'] not in own


# ---- compare_periods: the two arguments the report needs ----

def test_compare_periods_with_top_adds_the_categories_that_changed_most_and_type_keeps_one_flow(mongo, world, agent_db):
    """TC-F14-170 compare_periods with top 3 and type expense answers the total and the 3 categories whose expense changed most (by the size of the change, either way), nothing for income; without top and type it answers the two flows as before"""
    user = make_user(world)
    build(world, user, STORY)
    plain = tool(mongo, agent_db, user, 'compare_periods', MONTH)
    assert [f['id'] for f in plain.facts] == ['expense', 'income'] and plain.ok
    result = tool(mongo, agent_db, user, 'compare_periods', {**MONTH, 'type': 'expense', 'top': 3})
    assert result.ok and result.args['top'] == 3 and result.args['type'] == 'expense'
    assert [f['label'] for f in result.facts] == ['Chi so với cùng kỳ trước', 'Thay đổi · Mua sắm', 'Thay đổi · Ăn uống', 'Thay đổi · Giải trí']
    assert [(c['now'], c['before']) for c in result.data['categories']] == [(1_380_000, 550_000), (510_000, 200_000), (0, 250_000)]
    assert [(c['now'], c['before']) for c in tool(mongo, agent_db, user, 'compare_periods', {**MONTH, 'type': 'expense', 'top': 1}).data['categories']] == [(1_380_000, 550_000)]
    income = tool(mongo, agent_db, user, 'compare_periods', {**MONTH, 'type': 'income', 'top': 2})
    assert [f['label'] for f in income.facts] == ['Thu so với cùng kỳ trước', 'Thay đổi · Lương'] and income.data['categories'][0]['now'] == 15_000_000


def test_a_category_that_is_not_the_users_fails_the_step_and_reads_nothing(mongo, world, agent_db):
    """TC-F14-175 compare_periods, find_unusual and pick_tip given another user's category id fail as NotYours and read nothing; search_transactions takes no id, so it refuses one; a userId is dropped before any of them sees it"""
    user, other = make_user(world), make_user(world)
    build(world, user, STORY)
    theirs = build(world, other, STORY)['Mua sắm']
    period = {'start': '2026-11-01', 'end': '2026-11-30'}
    for name, args in (('compare_periods', {**MONTH, 'top': 3}), ('find_unusual', period), ('pick_tip', MONTH)):
        assert tool(mongo, agent_db, user, name, {**args, 'categoryIds': [str(theirs)]}).error == 'NotYours', name
    assert tool(mongo, agent_db, user, 'search_transactions', {**period, 'text': 'pho', 'categoryIds': [str(theirs)]}).error == 'INVALID_ARGS'
    for name, args in (('find_unusual', period), ('pick_tip', MONTH), ('search_transactions', {**period, 'text': 'pho'})):
        dropped = tool(mongo, agent_db, user, name, {**args, 'userId': str(other)})
        assert dropped.ok and dropped.dropped == ['userId'] and 'userId' not in dropped.args, name


def test_a_category_named_in_the_question_limits_the_whole_report(story, agent_db):
    """TC-F14-170 "sao tháng này ăn uống tiêu nhiều vậy" reports Ăn uống alone: its total against 01-25/10, its own change line, its unusual rows (none: only 4 baseline rows) and a tip about it (R2, 510.000 against 200.000), with the filter named; the other categories' rise and Mua sắm's unusual 780.000 are not in it"""
    body = say(story, 'sao tháng này ăn uống tiêu nhiều vậy', requestId='food')
    row = turn_row(agent_db, story.user, 'food')
    assert shown(body) == [
        ('Chi · Ăn uống so với cùng kỳ trước', f"{vi_money(510_000)} (01/11/2026–25/11/2026) so với {vi_money(200_000)} (01/10/2026–25/10/2026), tăng {vi_money(310_000)} (+155%)"),
        ('Thay đổi · Ăn uống', f"{vi_money(510_000)} so với {vi_money(200_000)}, tăng {vi_money(310_000)} (+155%)"),
        ('Khoản bất thường', 'không có khoản nào'),
        ('Gợi ý [R2]', f"Ăn uống tăng {vi_money(310_000)} (+155%) so với cùng kỳ và chưa có ngân sách; gợi ý đặt {vi_money(200_000)}/tháng, theo mức 3 tháng trước")]
    assert [call['args']['categoryIds'] for call in row['toolCalls']] == [[str(story.ids['Ăn uống'])]] * 3 and ' · Ăn uống' in body['text'] and 'Bỏ qua' not in body['text']
    assert body['card'] == {'kind': 'budget_tip', 'categoryId': str(story.ids['Ăn uống']), 'limit': 200_000}  # Ăn uống spent 200.000 in October and nothing in August or September: the median of that one month


def test_the_words_of_the_skills_own_triggers_never_link_a_category(story, agent_db):
    """TC-F14-170 "bất thường" is "bat thuong" without its accents, which is also the default category Thưởng: the question names no category, the tools get no category id and the report is of every category"""
    thuong = make_category(story.world, story.user, 'Thưởng', kind='income')
    body = say(story, 'khoản nào bất thường tháng này', requestId='odd')
    row = turn_row(agent_db, story.user, 'odd')
    assert [call['args']['categoryIds'] for call in row['toolCalls']] == [[]] * 3 and str(thuong) not in str(row['toolCalls']) and 'Bỏ qua' not in body['text']
    assert ('Khoản bất thường · 11/11 · Mua sắm · Shopee', f"{vi_money(780_000)}, gấp 3,9 lần mức thường ngày {vi_money(200_000)}") in shown(body)


# ---- find_unusual ----

def unusual(mongo, agent_db, user, **args):
    return tool(mongo, agent_db, user, 'find_unusual', {'start': '2026-11-01', 'end': '2026-11-30', **args})


def test_a_row_above_three_times_the_categorys_90_day_median_is_unusual_and_exactly_three_times_is_not(mongo, world, agent_db):
    """TC-F14-171 Against the median 200.000 of the 6 Mua sắm rows of the 90 days before November, 780.000 (3,9 times) is unusual, 600.000 (exactly 3 times) is not, and Ăn uống's 400.000 has only 4 rows to go on, so it is not either; the draft and the deleted row are never flagged and never counted"""
    user = make_user(world)
    ids = build(world, user, STORY)
    result = unusual(mongo, agent_db, user)
    assert result.ok and result.args == {'start': '2026-11-01', 'end': '2026-11-30', 'categoryIds': []}
    assert result.data['unusual'] == [{'id': result.data['unusual'][0]['id'], 'categoryId': str(ids['Mua sắm']), 'amount': 780_000, 'median': 200_000, 'occurredAt': result.data['unusual'][0]['occurredAt']}]
    assert [(f['label'], f['display']) for f in result.facts] == [('Khoản bất thường · 11/11 · Mua sắm · Shopee', f"{vi_money(780_000)}, gấp 3,9 lần mức thường ngày {vi_money(200_000)}")]
    just_over = make_user(world)
    build(world, just_over, [row('Mua sắm', 100_000, f'2026-10-{day:02d}T05:00:00Z') for day in range(1, 6)] + [row('Mua sắm', 300_001, '2026-11-02T05:00:00Z'), row('Mua sắm', 300_000, '2026-11-03T05:00:00Z')])
    assert [r['amount'] for r in unusual(mongo, agent_db, just_over).data['unusual']] == [300_001]  # 3 times 100.000 is 300.000: only a dong more counts


def test_the_median_of_an_even_count_is_the_mean_of_the_middle_two_and_five_samples_are_enough(mongo, world, agent_db):
    """TC-F14-171 Six baseline rows 100.000, 100.000, 100.000, 200.000, 200.000, 200.000 have the median 150.000, so 450.001 is unusual and 450.000 is not; with 5 rows the median is the middle one; with 4 nothing is flagged"""
    six, five, four = make_user(world), make_user(world), make_user(world)
    base = [100_000, 100_000, 100_000, 200_000, 200_000, 200_000]
    for user, amounts in ((six, base), (five, [100_000, 100_000, 100_000, 200_000, 200_000]), (four, base[:4])):
        build(world, user, [row('Mua sắm', amount, f'2026-10-{day:02d}T05:00:00Z') for day, amount in enumerate(amounts, 1)]
              + [row('Mua sắm', 450_001, '2026-11-02T05:00:00Z'), row('Mua sắm', 450_000, '2026-11-03T05:00:00Z'), row('Mua sắm', 300_001, '2026-11-04T05:00:00Z')])
    assert [(r['amount'], r['median']) for r in unusual(mongo, agent_db, six).data['unusual']] == [(450_001, 150_000)]
    assert [(r['amount'], r['median']) for r in unusual(mongo, agent_db, five).data['unusual']] == [(450_001, 100_000), (450_000, 100_000), (300_001, 100_000)]
    assert unusual(mongo, agent_db, four).data['unusual'] == [] and unusual(mongo, agent_db, four).facts == [
        {'id': 'none', 'label': 'Khoản bất thường', 'display': 'không có khoản nào'}]


def test_the_baseline_is_the_90_vietnam_days_before_the_period_and_nothing_else(mongo, world, agent_db):
    """TC-F14-171 Five 1-dong rows on 3/8 (the first of the 90 days before 1/11) pull the median down to 50.000,5 so 160.000 is unusual; the same rows on 2/8 are out of the window, so it is not; rows of the period itself, drafts, deleted rows, income and another user's rows never count"""
    inside, outside = make_user(world), make_user(world)
    base = [row('Mua sắm', 100_000, f'2026-10-{day:02d}T05:00:00Z') for day in range(1, 6)]
    for user, day in ((inside, '03'), (outside, '02')):
        build(world, user, base + [row('Mua sắm', 1, f'2026-08-{day}T05:00:00Z') for _ in range(5)] + [row('Mua sắm', 160_000, '2026-11-02T05:00:00Z')])
    assert [r['amount'] for r in unusual(mongo, agent_db, inside).data['unusual']] == [160_000]  # 10 rows: median (1 + 100.000) / 2 = 50.000,5; 3 times it is 150.001,5
    assert unusual(mongo, agent_db, outside).data['unusual'] == []
    noisy, rival = make_user(world), make_user(world)
    build(world, noisy, base + [row('Mua sắm', 1, '2026-10-20T05:00:00Z', status='draft') for _ in range(9)] + [row('Mua sắm', 1, '2026-10-21T05:00:00Z', deleted=True) for _ in range(9)]
          + [row('Mua sắm', 1, '2026-10-22T05:00:00Z', kind='income') for _ in range(9)] + [row('Mua sắm', 400_000, '2026-11-02T05:00:00Z')])
    build(world, rival, [row('Mua sắm', 1, f'2026-10-{day:02d}T05:00:00Z') for day in range(1, 20)])
    assert [r['amount'] for r in unusual(mongo, agent_db, noisy).data['unusual']] == [400_000]  # the median is still 100.000: 400.000 is 4 times


def test_the_unusual_rows_shown_are_the_three_biggest_and_the_data_keeps_up_to_twenty(mongo, world, agent_db):
    """TC-F14-171 Five unusual rows come back newest-biggest first in the data, and the answer shows the 3 biggest"""
    user = make_user(world)
    build(world, user, [row('Mua sắm', 100_000, f'2026-10-{day:02d}T05:00:00Z') for day in range(1, 6)] + [row('Mua sắm', 400_000 + 100_000 * n, f'2026-11-{n + 1:02d}T05:00:00Z') for n in range(5)])
    result = unusual(mongo, agent_db, user)
    assert [r['amount'] for r in result.data['unusual']] == [800_000, 700_000, 600_000, 500_000, 400_000]
    assert [f['display'].split(',')[0] for f in result.facts] == [vi_money(800_000), vi_money(700_000), vi_money(600_000)]


def test_find_unusual_reads_only_and_only_what_the_user_owns(mongo, world, agent_db):
    """TC-F14-171 Every query on transactions starts with the user's id and none of its commands writes"""
    user = make_user(world)
    build(world, user, STORY)
    spy = Spy()
    assert tool(mongo, agent_db, user, 'find_unusual', {'start': '2026-11-01', 'end': '2026-11-30'}, spy=spy).ok
    reads = [command for name, command in spy.commands if name in ('find', 'aggregate') and 'transactions' in (command.get('find') or command.get('aggregate') or '')]
    assert len(reads) >= 2 and all(str(user) in json.dumps(command, default=str) for command in reads)
    assert not {name for name, _ in spy.commands} & {'insert', 'update', 'delete', 'findAndModify'}


# ---- pick_tip ----

def tip(mongo, agent_db, user, **args):
    return tool(mongo, agent_db, user, 'pick_tip', {**MONTH, **args})


def scene(world, rows, budgets=()):
    """A user with `rows` and the budgets of November (category name or None for the overall one, limit)."""
    user = make_user(world)
    ids = build(world, user, rows)
    for name, limit in budgets:
        budget(world, user, ids[name] if name else None, limit)
    return user, ids


CALM = [row('Ăn uống', 500_000, '2026-10-10T05:00:00Z'), row('Ăn uống', 500_000, '2026-11-10T05:00:00Z'),  # no change: no spike
        row('Mua sắm', 200_000, '2026-10-12T05:00:00Z'), row('Mua sắm', 200_000, '2026-11-12T05:00:00Z')]


def test_r2_a_category_up_100000_and_half_again_gets_a_budget_card_when_it_has_none(mongo, world, agent_db):
    """TC-F14-172 R2: the category with the biggest rise (at least 100.000 and at least 50 %, against a period before that had something) gets the tip; with no budget it carries a card whose limit is the median of the 3 months before rounded up to 50.000 (350.000 here, 100.000 when October is the only month with spending); no card when there is no history to compute it from"""
    user, ids = scene(world, STORY)
    result = tip(mongo, agent_db, user)
    assert result.ok and result.data['rule'] == 'R2' and result.data['card'] == {'kind': 'budget_tip', 'categoryId': str(ids['Mua sắm']), 'limit': 350_000}
    assert result.facts == [{'id': 'R2', 'label': 'Gợi ý [R2]', 'display': WHY_FACTS[-1][1]}]
    one_month, ids = scene(world, [row('Mua sắm', 100_000, '2026-10-10T05:00:00Z'), row('Mua sắm', 400_000, '2026-11-10T05:00:00Z')])
    assert tip(mongo, agent_db, one_month).data['card'] == {'kind': 'budget_tip', 'categoryId': str(ids['Mua sắm']), 'limit': 100_000}
    no_history, _ = scene(world, [row('Mua sắm', 100_000, '2026-11-02T05:00:00Z'), row('Mua sắm', 400_000, '2026-11-10T05:00:00Z')])
    nothing = tip(mongo, agent_db, no_history)  # no October: no spike to speak of (nothing to compare with), and no limit to propose
    assert nothing.data['card'] is None and nothing.data['rule'] == 'R5' and nothing.facts[0]['display'] == f"Mua sắm chi nhiều nhất ({vi_money(500_000)}) mà chưa có ngân sách tháng này"


def test_r2_thresholds_are_100000_and_half(mongo, world, agent_db):
    """TC-F14-172 A rise of 99.999 is no spike, nor is a rise of 100.000 that is under half of a big base (100.000 on 300.000), nor a rise from nothing; 100.000 on 200.000 is exactly half and counts, and so does 100.000 on 100.000"""
    for before, now, spike in ((100_000, 199_999, False), (300_000, 400_000, False), (0, 500_000, False), (200_000, 300_000, True), (100_000, 200_000, True)):
        rows = [row('Mua sắm', now, '2026-11-10T05:00:00Z')] + ([row('Mua sắm', before, '2026-10-10T05:00:00Z')] if before else [])
        user, _ = scene(world, rows, budgets=[('Mua sắm', 5_000_000)])
        assert (tip(mongo, agent_db, user).data['rule'] == 'R2') is spike, (before, now)


def test_r2_with_a_budget_already_set_is_a_tip_without_a_card_that_says_how_much_is_used(mongo, world, agent_db):
    """TC-F14-172 A spiking category that already has a budget gets the tip with the percent of the budget used and no card (nothing to propose)"""
    user, _ = scene(world, [row('Mua sắm', 100_000, '2026-10-10T05:00:00Z'), row('Mua sắm', 400_000, '2026-11-10T05:00:00Z')], budgets=[('Mua sắm', 1_000_000)])
    result = tip(mongo, agent_db, user)
    assert result.data['rule'] == 'R2' and result.data['card'] is None
    assert result.facts[0]['display'] == f"Mua sắm tăng {vi_money(300_000)} (+300%) so với cùng kỳ; ngân sách đã dùng 40%"


def test_r3_a_budget_on_pace_to_be_over_gets_the_tip_when_nothing_spiked(mongo, world, agent_db):
    """TC-F14-172 R3: with no spike, the budget whose month-end projection is over its limit gets the tip (500.000 spent by day 25 of 30 projects 600.000 against 550.000; 50.000 left over 6 days is 8.333 a day), and no card"""
    user, _ = scene(world, CALM, budgets=[('Ăn uống', 550_000), (None, 5_000_000)])
    result = tip(mongo, agent_db, user)
    assert result.data['rule'] == 'R3' and result.data['card'] is None
    assert result.facts == [{'id': 'R3', 'label': 'Gợi ý [R3]', 'display': f"Ngân sách Ăn uống: theo nhịp này cuối tháng ≈ {vi_money(600_000)}, vượt {vi_money(50_000)}; mỗi ngày còn tối đa {vi_money(8_333)}"}]
    exact, _ = scene(world, CALM, budgets=[('Ăn uống', 600_000)])  # the projection equals the limit: not over
    assert tip(mongo, agent_db, exact).data['rule'] == 'R5'
    early = tool(mongo, agent_db, scene(world, CALM, budgets=[('Ăn uống', 550_000)])[0], 'pick_tip', MONTH, today=date(2026, 11, 4))  # before day 5 there is no pace
    assert early.ok and early.data['rule'] != 'R3'


def test_r5_the_top_category_without_a_budget_gets_a_card_with_its_suggested_limit(mongo, world, agent_db):
    """TC-F14-172 R5: with no spike and no budget on pace to be over, the biggest spending category that has no budget gets the tip and a card (Mua sắm: 200.000 from October, the only month with spending); a category that has a budget is passed over"""
    user, ids = scene(world, CALM, budgets=[('Ăn uống', 700_000)])
    result = tip(mongo, agent_db, user)
    assert result.data['rule'] == 'R5' and result.data['card'] == {'kind': 'budget_tip', 'categoryId': str(ids['Mua sắm']), 'limit': 200_000}
    assert result.facts == [{'id': 'R5', 'label': 'Gợi ý [R5]', 'display': f"Mua sắm chi nhiều nhất ({vi_money(200_000)}) mà chưa có ngân sách; gợi ý đặt {vi_money(200_000)}/tháng, theo mức 3 tháng trước"}]
    every, _ = scene(world, CALM, budgets=[('Ăn uống', 700_000), ('Mua sắm', 700_000)])
    assert tip(mongo, agent_db, every).data == {'rule': None, 'card': None} and tip(mongo, agent_db, every).facts == []
    quiet = make_user(world)
    assert tip(mongo, agent_db, quiet).data == {'rule': None, 'card': None}  # nothing spent: no tip


def test_the_rules_are_tried_in_the_order_r2_r3_r5_and_only_one_tip_comes_back(mongo, world, agent_db):
    """TC-F14-172 With a spike, a budget over pace and a category without a budget all at once, R2 wins; take the spike away and R3 wins; take the over-pace budget away and R5 is left"""
    spike = [row('Đi lại', 100_000, '2026-10-10T05:00:00Z'), row('Đi lại', 400_000, '2026-11-10T05:00:00Z')]
    all_three, _ = scene(world, CALM + spike, budgets=[('Ăn uống', 550_000)])
    assert tip(mongo, agent_db, all_three).data['rule'] == 'R2' and len(tip(mongo, agent_db, all_three).facts) == 1
    no_spike, _ = scene(world, CALM, budgets=[('Ăn uống', 550_000)])
    assert tip(mongo, agent_db, no_spike).data['rule'] == 'R3'
    no_pace, _ = scene(world, CALM, budgets=[('Ăn uống', 900_000)])
    assert tip(mongo, agent_db, no_pace).data['rule'] == 'R5'


def test_pick_tip_proposes_and_never_writes_and_the_limit_is_the_codes(mongo, world, agent_db):
    """TC-F14-172 The card is a proposal (kind, categoryId, limit: nothing else), the budgets collection is the same before and after, no command of the tool writes, and the tip names no money that is not a tool figure"""
    user, ids = scene(world, STORY)
    before = world['budgets'].count_documents({})
    spy = Spy()
    result = tool(mongo, agent_db, user, 'pick_tip', MONTH, spy=spy)
    assert set(result.data['card']) == {'kind', 'categoryId', 'limit'} and type(result.data['card']['limit']) is int and result.data['card']['limit'] % 50_000 == 0
    assert world['budgets'].count_documents({}) == before and not {name for name, _ in spy.commands} & {'insert', 'update', 'delete', 'findAndModify'}


# ---- the turn: the report at the other limits ----

def test_a_period_with_nothing_spent_gets_the_comparison_and_no_tip_and_no_unusual_row(story):
    """TC-F14-170 "sao hôm qua tiêu nhiều vậy" on a day with nothing (24/11) says so in the figures (nothing in either day), no unusual row, no tip, no card, and still sources and follow-ups"""
    body = say(story, 'sao hôm qua tiêu nhiều vậy')
    assert [label for label, _ in shown(body)] == ['Chi so với cùng kỳ trước', 'Khoản bất thường'] and 'card' not in body
    assert dict(shown(body))['Khoản bất thường'] == 'không có khoản nào' and 'Nguồn' in body['text'] and 2 <= len(body['followups']) <= 3


# ---- du_bao_cuoi_thang ----

YEAR_MONTH = {28: (2027, 2), 29: (2028, 2), 30: (2026, 11), 31: (2026, 12)}


def forecast_line(row_, month):
    """The sentence a fixture row says, put together by hand from its figures (the words of /dubao in docs/02 §2.11.2 A2)."""
    spent, limit, day = row_['input']['spent'], row_['input']['limit'], row_['input']['day']
    pace = row_['pace']
    head = (f"còn {vi_money(limit - spent)} cho {pace['daysLeft']} ngày → tối đa {vi_money(pace['perDay'])}/ngày" if pace['perDay'] is not None else 'đã vượt ngân sách')
    over = f", vượt khoảng {pace['overDay']:02d}/{month:02d}" if pace['overDay'] else ''
    return f"{head}; theo nhịp này cuối tháng ≈ {vi_money(pace['projectedEnd'])}{over}", day


def test_the_forecast_skill_says_what_the_shared_pace_fixture_says_for_every_row(turn_app, world, auth):
    """TC-F14-173 For each of the 19 rows of shared/fixtures/pace.json (the file Express's /dubao and the Budgets chip are tested on), a budget of its limit, spending of its amount and today at its day of a month of its length, the question "cuối tháng tiêu hết bao nhiêu nếu cứ thế này" answers that row's figures; before day 5 it says the forecast starts on day 5 (D13: two code paths, one fixture)"""
    app = turn_app()
    client = TestClient(app)
    assert len(PACE) == 19
    for entry in PACE:
        year, month = YEAR_MONTH[entry['input']['daysInMonth']]
        user = make_user(world)
        if entry['input']['spent']:
            world['transactions'].insert_one({'userId': user, 'walletId': ObjectId(), 'categoryId': ObjectId(), 'type': 'expense', 'amount': entry['input']['spent'], 'note': '', 'status': 'confirmed',
                                              'occurredAt': datetime(year, month, 1, 5, 0, tzinfo=NOW.tzinfo), 'deletedAt': None})
        budget(world, user, None, entry['input']['limit'], month=f'{year:04d}-{month:02d}')
        today = date(year, month, entry['input']['day'])
        body = ask(client, auth, user, text='cuối tháng tiêu hết bao nhiêu nếu cứ thế này', today=today.isoformat()).json()
        assert body['route'] == 'rules' and 'card' not in body
        if entry['pace'] is None:
            assert [f['display'] for f in body['facts']] == ['dự báo chỉ có từ ngày 5 của tháng'], entry['name']
        else:
            assert [(f['label'], f['display']) for f in body['facts']] == [('Dự báo · Tổng', forecast_line(entry, month)[0])], entry['name']


def test_the_forecast_without_a_forecast_says_why(story, agent_db):
    """TC-F14-173 No budget this month, or a month that is not the current one, answers one line that says why instead of the help text, with the skill, a source and follow-ups"""
    user = make_user(story.world)
    nothing = ask(story.client, story.auth, user, text='dự báo chi tiêu cuối tháng').json()
    assert [f['display'] for f in nothing['facts']] == ['chưa đặt ngân sách nào cho tháng này'] and 'Mình trả lời' not in nothing['text']
    budget(story.world, user, None, 2_000_000, month='2026-10')
    past = ask(story.client, story.auth, user, text='dự báo cuối tháng 10').json()
    assert [f['display'] for f in past['facts']] == ['chỉ dự báo được tháng hiện tại'] and 'tháng 10/2026' in past['text']
    assert 2 <= len(past['followups']) <= 3 and past['sources']


def test_the_forecast_in_english_and_with_a_category(story):
    """TC-F14-173 The forecast in English names the overall budget first; a category named in the question limits it to that category's budget (1.380.000 of 1.500.000 on day 25: 20.000 a day, 1.656.000 at the end, over on the 28th)"""
    budget(story.world, story.user, None, 8_000_000)
    budget(story.world, story.user, story.ids['Mua sắm'], 1_500_000)
    both = say(story, 'forecast for the month end', language='en')
    assert [f['label'] for f in both['facts']] == ['Forecast · Overall', 'Forecast · Mua sắm']
    assert both['facts'][0]['display'] == (f"{en_money(5_990_000)} left for 6 days → at most {en_money(998_333)} a day; at this pace the month ends at about {en_money(2_412_000)}")
    one = say(story, 'mua sắm dự báo cuối tháng')
    assert [(f['label'], f['display']) for f in one['facts']] == [(
        'Dự báo · Mua sắm', f"còn {vi_money(120_000)} cho 6 ngày → tối đa {vi_money(20_000)}/ngày; theo nhịp này cuối tháng ≈ {vi_money(1_656_000)}, vượt khoảng 28/11")]


# ---- tim_giao_dich ----

SEARCH = [
    row('Ăn uống', 45_000, '2026-11-20T05:00:00Z', note='Phở bò Hà Nội'),
    row('Ăn uống', 50_000, '2026-11-21T05:00:00Z', note=unicodedata.normalize('NFD', 'Phở gà')),  # typed or pasted in the decomposed Unicode form
    row('Ăn uống', 60_000, '2026-11-22T05:00:00Z', note='PHỞ 24'),
    row('Ăn uống', 5_000, '2026-10-05T05:00:00Z', note='phở cuối tháng trước'),
    row('Ăn uống', 77_000, '2026-11-18T05:00:00Z', note='phở nháp', status='draft'), row('Ăn uống', 88_000, '2026-11-19T05:00:00Z', note='phở đã xoá', deleted=True),
    row('Mua sắm', 35_000, '2026-11-23T05:00:00Z', merchant='CIRCLE K Nguyễn Huệ'), row('Mua sắm', 15_000, '2026-11-24T05:00:00Z', note='circle k nước ngọt'),
    row('Mua sắm', 99_000, '2026-11-17T05:00:00Z', note='Bún chả'),
    row('Lương', 2_000_000, '2026-11-02T05:00:00Z', kind='income', note='thưởng phở'),
]


@pytest.fixture
def shop(story):
    story.world['transactions'].delete_many({'userId': story.user})
    story.world['categories'].delete_many({'userId': story.user})
    build(story.world, story.user, SEARCH)
    build(story.world, story.other, [row('Ăn uống', 999_000, '2026-11-20T05:00:00Z', note='Phở của người khác')])
    return story


def test_the_search_finds_notes_without_accent_or_case_in_either_unicode_form_and_names_what_it_searched(shop, agent_db):
    """TC-F14-174 "tìm phở", "tìm pho", "tìm PHO" and "tìm pHỞ" each find the four November rows whose notes say Phở, PHỞ or phở (one typed in the decomposed Unicode form, one an income), newest first, with the count and the expense and income totals; the October row, the draft, the deleted row and another user's row are not found; the answer names the period and the text"""
    for number, text in enumerate(('tìm phở', 'tìm pho', 'tìm PHO', 'tìm pHỞ')):
        body = say(shop, text, requestId=f'find-{number}')
        row_ = turn_row(agent_db, shop.user, f'find-{number}')
        assert (row_['skill'], row_['retrieval'], row_['route']) == ('tim_giao_dich', 'direct', 'rules') and body['steps'] == PIPELINE and shop.model.calls == 0
        assert [d for _, d in shown(body)] == [f'4 giao dịch (chi {vi_money(155_000)} · thu {vi_money(2_000_000)})', vi_money(60_000), vi_money(50_000), vi_money(45_000),
                                               vi_money(2_000_000)], text
        assert [label for label, _ in shown(body)][1:] == ['22/11 · Ăn uống · PHỞ 24', '21/11 · Ăn uống · ' + unicodedata.normalize('NFD', 'Phở gà'), '20/11 · Ăn uống · Phở bò Hà Nội',
                                                           '02/11 · Lương · thưởng phở (thu)']
        assert 'tháng này (11/2026)' in body['text'] and 'Nguồn' in body['text'] and 'userId' not in str(row_['toolCalls'])
    assert shown(body)[0][0] == 'Tìm “pHỞ”'


def test_a_question_searches_the_merchant_of_a_receipt_too_and_drops_the_words_around_the_text(shop):
    """TC-F14-174 "đã mua gì ở Circle K tháng này" searches "Circle K" (the trigger words, the "ở" and the period are left out) in the note and in receipt.merchant: the receipt row and the note row are found, 50.000 ₫ in all"""
    body = say(shop, 'đã mua gì ở Circle K tháng này')
    assert shown(body)[0] == ('Tìm “Circle K”', f'2 giao dịch (chi {vi_money(50_000)})')
    assert [(label, display) for label, display in shown(body)[1:]] == [('24/11 · Mua sắm · circle k nước ngọt', vi_money(15_000)), ('23/11 · Mua sắm · CIRCLE K Nguyễn Huệ', vi_money(35_000))]


def test_the_period_and_the_count_come_from_the_question_and_a_longer_list_says_how_many_it_shows(shop):
    """TC-F14-174 "tìm phở tháng 10" finds only the October row; "tìm 2 khoản phở" shows the 2 newest of the 4 and says 4 were found; a search with no match says so"""
    october = say(shop, 'tìm phở tháng 10')
    assert [d for _, d in shown(october)] == [f'1 giao dịch (chi {vi_money(5_000)})', vi_money(5_000)] and 'tháng 10/2026' in october['text']
    two = say(shop, 'tìm 2 khoản phở')
    assert shown(two)[0][1] == f'4 giao dịch (chi {vi_money(155_000)} · thu {vi_money(2_000_000)}), hiển thị 2 mới nhất' and len(two['facts']) == 3
    nothing = say(shop, 'tìm sushi')
    assert shown(nothing) == [('Tìm “sushi”', 'không có giao dịch nào')]


def test_the_search_text_is_a_literal_never_a_pattern_and_a_second_user_sees_only_his_own(shop):
    """TC-F14-174 A text full of regex characters ("tìm (.*)", "tìm ph[ơ]") matches nothing and breaks nothing; the other user's search for "phở" finds only his own 999.000 row"""
    for text in ('tìm (.*)', 'tìm ph[ở]', 'tìm .*', 'tìm \\'):
        assert [d for _, d in shown(say(shop, text))][0] == 'không có giao dịch nào', text
    theirs = say(shop, 'tìm phở', who=shop.other)
    assert shown(theirs) == [('Tìm “phở”', f'1 giao dịch (chi {vi_money(999_000)})'), ('20/11 · Ăn uống · Phở của người khác', vi_money(999_000))]


def test_without_a_text_the_skill_asks_what_to_find_and_runs_no_tool(shop, agent_db):
    """TC-F14-174 "tìm" alone, a command turn that names the skill with no text, and a text of only trigger words each get "Bạn muốn tìm gì?" and no tool call, and the turn is still a rules answer from the skill"""
    for number, (text, fields) in enumerate((('tìm', {}), (None, {'skill': 'tim_giao_dich'}), ('tìm kiếm giao dịch', {}))):
        body = say(shop, text, requestId=f'ask-{number}', **fields)
        row_ = turn_row(agent_db, shop.user, f'ask-{number}')
        assert body['text'].startswith('Bạn muốn tìm gì?') and body['facts'] == [] and row_['toolCalls'] == [] and (row_['skill'], row_['route']) == ('tim_giao_dich', 'rules'), text
    assert say(shop, 'tìm', language='en')['text'].startswith('What do you want to find?')


def test_a_linked_category_word_is_part_of_the_text_not_a_skipped_condition(shop):
    """TC-F14-174 "tìm mua sắm" is a search for the words "mua sắm" even though they name a category: no "Bỏ qua điều kiện" line"""
    body = say(shop, 'tìm mua sắm')
    assert 'Bỏ qua' not in body['text'] and shown(body)[0][0] == 'Tìm “mua sắm”'


def test_search_transactions_arguments_are_checked(mongo, world, agent_db):
    """TC-F14-174 The tool refuses a missing or empty text, one over 50 characters, a control character, an extra field, an end before the start, and keeps limit at 20; a text that is only a combining mark finds nothing instead of everything"""
    user = make_user(world)
    build(world, user, SEARCH)
    args = {'start': '2026-11-01', 'end': '2026-11-30'}
    for bad in ({}, {'text': ''}, {'text': 'a' * 51}, {'text': 'a\x00b'}, {'text': 'pho', 'extra': 1}, {'text': 'pho', 'start': '2026-12-01'}):
        assert tool(mongo, agent_db, user, 'search_transactions', {**args, **bad}).error == 'INVALID_ARGS', bad
    assert tool(mongo, agent_db, user, 'search_transactions', {**args, 'text': 'pho', 'limit': 50}).args['limit'] == 20
    assert [f['display'] for f in tool(mongo, agent_db, user, 'search_transactions', {**args, 'text': '́'}).facts] == ['không có giao dịch nào']


# ---- the three skills as files, routing of the eleven, follow-ups ----

def test_the_new_skills_are_pipeline_skills_with_the_tools_of_the_table_and_two_or_three_follow_ups_in_both_languages():
    """TC-F14-178 The folder holds the 8 v1 skills, the digest, the 3 new ones (and the agent skills and the memory skill ghi_nho of later cards); each new skill is an enabled pipeline skill with the tools of docs/02 §2.11.3, searchable, with 2-3 follow-ups in vi and en"""
    skills = load_skills(default_registry())
    assert sorted(skills) == sorted(['thu_chi_ky', 'tong_ket_tuan', 'tong_ket_thang', 'chi_theo_danh_muc', 'so_sanh_ky', 'top_khoan_chi', 'so_du_vi', 'ngan_sach_con_lai', 'ban_tin_toi', 'hoi_tu_do', 'de_xuat_thao_tac', 'ghi_nho', 'tro_chuyen', *NEW])
    assert {code: [tool.name for tool in skills[code].tools] for code in NEW} == {
        'du_bao_cuoi_thang': ['get_budget_pace'], 'giai_thich_tang_chi': ['compare_periods', 'find_unusual', 'pick_tip'], 'tim_giao_dich': ['search_transactions']}
    for code in NEW:
        skill = skills[code]
        assert skill.mode == 'pipeline' and skill.enabled and skill.searchable and skill.examples and skill.triggers
        assert 2 <= len(skill.followups) <= 3 and all(chip['vi'] and chip['en'] for chip in skill.followups)
    assert skills['tim_giao_dich'].templates['vi']['empty'] and skills['tim_giao_dich'].templates['en']['empty']


def test_a_template_with_an_empty_line_that_is_blank_is_refused_at_start(tmp_path):
    """TC-F14-178 A skill file whose `empty` line is blank or not text stops the start, as every other mistake in a skill file does"""
    source = (FOLDER / 'tim_giao_dich.yaml').read_text(encoding='utf-8')
    for bad in ("empty: ''", 'empty: 5'):
        broken = tmp_path / 'tim_giao_dich.yaml'
        broken.write_text(source.replace(next(line.strip() for line in source.splitlines() if line.strip().startswith('empty:')), bad, 1), encoding='utf-8')
        with pytest.raises(ValueError, match='empty'):
            read_skill(broken, default_registry())


ELEVEN = [  # the example of each of the 11 pipeline skills, then the ways a question may be worded that must not move
    ('hôm nay tiêu bao nhiêu?', 'thu_chi_ky'), ('tổng kết tuần trước', 'tong_ket_tuan'), ('tổng kết tháng 10', 'tong_ket_thang'),
    ('tháng này ăn uống hết bao nhiêu?', 'chi_theo_danh_muc'), ('tháng này so với tháng trước?', 'so_sanh_ky'), ('5 khoản chi lớn nhất tuần trước', 'top_khoan_chi'),
    ('momo còn bao nhiêu?', 'so_du_vi'), ('ngân sách ăn uống còn bao nhiêu', 'ngan_sach_con_lai'),
    ('cuối tháng tiêu hết bao nhiêu nếu cứ thế này', 'du_bao_cuoi_thang'), ('sao tháng này tiêu nhiều vậy?', 'giai_thich_tang_chi'), ('tìm phở', 'tim_giao_dich'),
    ('đã mua gì ở Circle K tháng này', 'tim_giao_dich'), ('/dubao', 'du_bao_cuoi_thang'), ('/visao', 'giai_thich_tang_chi'),
    ('dự báo', 'du_bao_cuoi_thang'), ('tháng này tiêu hết bao nhiêu theo nhịp này', 'du_bao_cuoi_thang'), ('vì sao tuần này chi nhiều', 'giai_thich_tang_chi'),
    ('tại sao tháng trước tiêu nhiều', 'giai_thich_tang_chi'), ('khoản nào bất thường tháng này', 'giai_thich_tang_chi'), ('tìm kiếm giao dịch cafe', 'tim_giao_dich'),
    ('tìm grab hôm qua', 'tim_giao_dich'), ('tổng kết tháng này', 'tong_ket_thang'), ('ngân sách tháng này', 'ngan_sach_con_lai'), ('hôm nay tiêu so với hôm qua', 'so_sanh_ky'),
    ('cuối tuần tiêu bao nhiêu', 'thu_chi_ky'), ('tháng 10 thu bao nhiêu', 'thu_chi_ky'), ('số dư các ví', 'so_du_vi'),
    ('forecast for the month end', 'du_bao_cuoi_thang'), ('why did I spend more this month', 'giai_thich_tang_chi'), ('find grab yesterday', 'tim_giao_dich'),
    ('how much did I spend yesterday', 'thu_chi_ky'), ('budget left', 'ngan_sach_con_lai'),
]


ENGLISH = {'forecast for the month end', 'why did I spend more this month', 'find grab yesterday', 'how much did I spend yesterday', 'budget left'}


@pytest.mark.parametrize('text,code', ELEVEN, ids=[f'{code}: {text}' for text, code in ELEVEN])
def test_each_question_finds_its_skill_directly_and_the_eight_v1_examples_have_not_moved(story, agent_db, text, code):
    """TC-F14-176 The example of each of the 11 pipeline skills, the commands /dubao and /visao typed in the drawer, and the neighbouring wordings (so với, ngân sách, tổng kết, cuối tuần, số dư, in English) are all found as `direct` with the skill they belonged to, by rules, with 0 model calls"""
    body = say(story, text, requestId='route', language='en' if text in ENGLISH else 'vi')
    row_ = turn_row(agent_db, story.user, 'route')
    assert (row_['skill'], row_['retrieval'], body['route']) == (code, 'direct', 'rules'), text
    assert story.model.calls == 0 and 'Mình trả lời' not in body['text'] and 'I can answer' not in body['text']
    if code != 'giai_thich_tang_chi':  # the report is the one skill that may carry a card (the budget tip)
        assert 'card' not in body, text


def test_two_skills_in_one_question_are_not_told_apart_by_their_words_and_are_a_choose():
    """TC-F14-176 "tìm khoản chi lớn nhất tháng này" has the anchor of two skills (tìm, lớn nhất): the ranking is `choose` with both among the candidates, so the turn asks which one and runs nothing"""
    skills = {code: skill for code, skill in load_skills(default_registry()).items() if skill.searchable}
    retrieval, candidates = routing.rank('tìm khoản chi lớn nhất tháng này', [], skills, {}, None)
    assert retrieval == 'choose' and {c['code'] for c in candidates} == {'tim_giao_dich', 'top_khoan_chi'}


def test_every_follow_up_of_the_new_skills_is_answered_by_the_same_skill_in_both_languages_with_the_same_arguments(story, agent_db):
    """TC-F14-178 Each follow-up chip of the 3 new skills, in vi and in en, finds its own skill by rules and runs the same tools with the same arguments"""
    skills = load_skills(default_registry())
    for code in NEW:
        for number, chip in enumerate(skills[code].followups):
            args = {}
            for language in ('vi', 'en'):
                rid = f'{code}-{language}-{number}'
                body = say(story, chip[language], language=language, requestId=rid)
                row_ = turn_row(agent_db, story.user, rid)
                assert (row_['skill'], row_['retrieval'], body['route']) == (code, 'direct', 'rules'), (language, chip)
                args[language] = [(call['tool'], call['args']) for call in row_['toolCalls']]
            assert args['vi'] == args['en'] and args['vi'], chip
    assert story.model.calls == 0
