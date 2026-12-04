# T106 (BUG-061…063): three answers that went wrong only with Claude on (docs/02 §2.11.3, §2.11.4). An amount bound ("trên 500k") is kept by the rules and by the model's step, a delete
# looks its row up by the words that name it in any category, and "nhớ giúp tôi …" is kept by the memory skill. Each is checked with the gate closed and with the gate open (the fake Haiku).
import json
import secrets
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from agent import graph, routing, texts
from agent.skills import load_skills
from agent.tools import default_registry, remember
from fake_anthropic import FakeAnthropic
from test_agent_mode import tasks
from test_proposals import desk as proposal_desk  # noqa: F401 (a fixture: the real clock a pendingActions row needs)
from test_proposals import pending_rows, propose
from turn_helpers import ask, en_money, make_user, seed_stats, turn_row, vi_money

SHARED = json.loads((Path(__file__).resolve().parents[2] / 'shared' / 'fixtures' / 'amount-bounds.json').read_text(encoding='utf-8'))
WAYS = ['closed', 'open']  # the model gate closed (no request at all), or open with the fake Haiku answering
SKILLS = load_skills(default_registry())
NOVEMBER = [500_000, 300_000, 120_000, 60_000, 45_000, 35_000, 25_000, 15_000]  # the fixture's confirmed expenses of November 2026, biggest first


@pytest.fixture
def desk(turn_app, world, auth, agent_db):
    user = make_user(world)
    made = seed_stats(world, user)
    claude = FakeAnthropic()
    return SimpleNamespace(user=user, claude=claude, auth=auth, world=world, agent_db=agent_db, categories=made['categories'], client=TestClient(turn_app(model=claude)))


def say(desk, way, text, **fields):
    """One question, the gate closed or open; the reply with the skill the turn's row keeps."""
    request = fields.pop('requestId', None) or f'r-{secrets.token_hex(4)}'
    body = ask(desk.client, desk.auth, desk.user, text=text, allowLlm=way == 'open', requestId=request, **fields).json()
    body['skill'] = turn_row(desk.agent_db, desk.user, request)['skill']
    assert tasks(desk) == []  # neither mode asks Haiku to choose, step or word: the words decide (an open gate only detects the language)
    if way == 'closed':
        assert desk.claude.raw == []
    return body


def amounts(body):
    return [fact['display'] for fact in body['facts'] if fact['id'] != 'filters']


# ---- BUG-061: an amount bound ----

@pytest.mark.parametrize('row', SHARED['rows'], ids=lambda row: row['text'])
def test_tc_f17_108_the_shared_table_of_amount_bounds(row):
    """TC-F17-108 amount_bounds gives every row of shared/fixtures/amount-bounds.json, the table Express's classify and moneyIn read too (server/test/ask.test.js): one rule on both sides"""
    assert routing.amount_bounds(row['text']) == (row['minAmount'], row['maxAmount'])


@pytest.mark.parametrize('way', WAYS)
@pytest.mark.parametrize('text,low,high,shown', [
    ('các khoản chi trên 100k tháng này', 100_000, None, 'từ 100.000 ₫'),
    ('giao dịch lớn hơn 1 triệu', 1_000_000, None, 'từ 1.000.000 ₫'),
    ('các khoản dưới 40k tháng này', None, 40_000, 'đến 40.000 ₫'),
    ('các khoản chi trên 50k dưới 400k tháng này', 50_000, 400_000, 'từ 50.000 ₫ đến 400.000 ₫')])
def test_tc_f17_108_a_question_with_an_amount_bound_lists_only_the_rows_past_it_and_names_it(desk, way, text, low, high, shown):
    """TC-F17-108 BUG-061: "trên 100k", "lớn hơn 1 triệu", "dưới 40k" and a floor with a ceiling go to the biggest expenses with the bound, in both modes: every November expense past it
    (not 5 of them, not one below it), biggest first, and the answer names the bound as its first line"""
    body = say(desk, way, text)
    wanted = [vi_money(amount) for amount in NOVEMBER if (low is None or amount >= low) and (high is None or amount <= high)]
    assert body['skill'] == 'top_khoan_chi' and amounts(body) == (wanted or ['không có giao dịch nào']), body['text']
    assert body['facts'][0] == {'id': 'filters', 'label': 'Điều kiện', 'display': shown} and f'- Điều kiện: {shown}' in body['text']


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_108_a_bound_in_english_and_a_count_with_a_bound(desk, way):
    """TC-F17-108 "expenses over 100k this month" names "at least ₫100,000" in English; "top 2 khoản chi trên 50k" keeps the count the user named"""
    english = say(desk, way, 'expenses over 100k this month', language='en')
    assert english['facts'][0]['display'] == f'at least {en_money(100_000)}' and amounts(english) == [en_money(amount) for amount in (500_000, 300_000, 120_000)]
    top = say(desk, way, 'top 2 khoản chi trên 50k tháng này')
    assert amounts(top) == [vi_money(500_000), vi_money(300_000)]


def test_tc_f17_108_a_skill_with_no_bound_says_it_skipped_it(desk):
    """TC-F17-108 A skill whose tools take no bound ("tháng này chi bao nhiêu trên 100k" is the period summary) says the bound was not used instead of dropping it"""
    body = say(desk, 'closed', 'tháng này tiêu bao nhiêu trên 100k')
    assert body['skill'] == 'thu_chi_ky' and 'Bỏ qua điều kiện: từ 100.000 ₫' in body['text'], body['text']


def test_tc_f17_108_the_models_bound_counts_only_when_the_user_typed_that_amount():
    """TC-F17-108 agent_bounds (the step of agent mode): the words' bound wins; else the model's minAmount/maxAmount only when it is an amount of the user's message (D27's rule for a number
    the model writes); a floor above the ceiling is no bound"""
    pick = lambda low=0, high=0: SimpleNamespace(minAmount=low, maxAmount=high)
    state = lambda text: {'standalone': text}
    assert graph.agent_bounds(pick(777_000), state('các khoản chi trên 500k')) == (500_000, None)  # the words win
    assert graph.agent_bounds(pick(1_000_000), state('chi từ 1 triệu trở lên')) == (1_000_000, None)  # the user typed 1 triệu
    assert graph.agent_bounds(pick(2_000_000, 3_000), state('chi từ 1 triệu trở lên')) == (None, None)  # numbers of the model's own
    assert graph.agent_bounds(pick(0, 100_000), state('khoản 100k đến 1tr')) == (None, 100_000)
    assert graph.agent_bounds(pick(1_000_000, 100_000), state('khoản 100k đến 1tr')) == (None, None)


# ---- BUG-062: a delete finds its row by its words, in any category ----

def grab_rows(desk, *rows):
    """Rows of today (25/11/2026) whose note is "grab", in the given categories (a Khác category is made), and "grab" a keyword of Đi lại, as on staging: the lexicon links Đi lại."""
    other = desk.world['categories'].insert_one({'userId': desk.user, 'type': 'expense', 'names': {'vi': 'Khác', 'en': 'Other'}, 'keywords': [], 'deletedAt': None}).inserted_id
    desk.world['categories'].update_one({'_id': desk.categories['Đi lại']}, {'$set': {'keywords': ['grab']}})
    wallet = desk.world['wallets'].find_one({'userId': desk.user})['_id']
    at = datetime(2026, 11, 25, 3, 0, tzinfo=timezone.utc)
    return [str(desk.world['transactions'].insert_one({'userId': desk.user, 'walletId': wallet, 'categoryId': other if category == 'Khác' else desk.categories[category], 'type': 'expense',
                                                       'amount': amount, 'occurredAt': at, 'status': 'confirmed', 'deletedAt': None, 'note': note}).inserted_id)
            for note, amount, category in rows]


def delete_grab(body):
    """Round two: the model proposes the one grab row it was shown, or answers when it was shown none."""
    shown = [fact['id'] for fact in json.loads(body['messages'][-1]['content'])['facts'] if 'grab' in fact['label']]
    return propose('delete_transaction', transactionIds=shown) if len(shown) == 1 else propose('none', tool='answer')


def test_tc_f17_109_a_delete_finds_the_grab_row_in_another_category(proposal_desk, agent_db):
    """TC-F17-109 BUG-062: "xoá khoản grab hôm nay" while the grab row is in Khác and the words link Đi lại (and the model guesses Đi lại): the read looks "grab" up in the note, any
    category, so the row is shown and the model's delete makes one card; nothing is deleted"""
    desk = proposal_desk
    [grab] = grab_rows(desk, ('grab', 80_000, 'Khác'))
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense', period='today', categoryIds=[str(desk.categories['Đi lại'])]), delete_grab]
    body = ask(desk.client, desk.auth, desk.user, text='xoá khoản grab hôm nay', allowLlm=True, requestId='grab').json()
    read = turn_row(agent_db, desk.user, 'grab')['toolCalls'][0]
    assert read['args']['lookup'] == 'grab' and grab in read['ids']
    assert body['action']['kind'] == 'delete_transaction' and body['action']['args'] == {'id': grab} and len(pending_rows(agent_db)) == 1, body['text']
    assert desk.world['transactions'].find_one({'note': 'grab'})['deletedAt'] is None


def test_tc_f17_109_several_matches_ask_which_one_and_no_card(proposal_desk, agent_db):
    """TC-F17-109 Two grab rows today (Khác and Đi lại) and the model names neither: no card, and the reply asks which one with both rows listed, in the user's language"""
    desk = proposal_desk
    grab_rows(desk, ('grab về nhà', 80_000, 'Khác'), ('Grab sáng', 50_000, 'Đi lại'))
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense', period='today'), propose('none', tool='answer')]
    body = ask(desk.client, desk.auth, desk.user, text='xoá khoản grab hôm nay', allowLlm=True, requestId='two').json()
    lines = body['text'].split('\n')
    assert lines[0] == SKILLS['de_xuat_thao_tac'].templates['vi']['which'] and lines[0].startswith('Có nhiều giao dịch khớp, bạn muốn xoá khoản nào?')
    assert sorted(lines[1:]) == [f'- 25/11 · Khác · grab về nhà: {vi_money(80_000)}', f'- 25/11 · Đi lại · Grab sáng: {vi_money(50_000)}'] and body.get('action') is None
    assert pending_rows(agent_db) == []
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='expense', period='today'), propose('none', tool='answer')]
    english = ask(desk.client, desk.auth, desk.user, text='delete the grab of today', allowLlm=True, requestId='two-en', language='en').json()
    assert english['text'].startswith('Several transactions match') and turn_row(agent_db, desk.user, 'two-en')['toolCalls'][0]['args']['lookup'] == 'grab'


def test_tc_f17_109_the_lookup_words_of_a_delete():
    """TC-F17-109 lookup_text keeps the words that name the row and drops the verb, the record words, the period, polite words, "the last" and money: "delete my last expense" has none"""
    skill = SimpleNamespace(triggers=['đặt', 'sửa', 'xoá', 'xóa', 'chép', 'set', 'delete', 'copy'])
    cases = {'xoá khoản grab hôm nay': 'grab', 'xoá khoản chi grab 80k hôm nay': 'grab', 'delete the pho from yesterday': 'pho', 'bạn xoá giúp mình khoản phở hôm qua?': 'phở',
             'xoá khoản ăn uống hôm qua': 'ăn uống', 'xoá giao dịch mới nhất': None, 'delete my last expense': None, 'xoá khoản grab gần nhất': 'grab'}
    assert {text: graph.lookup_text({'standalone': text}, skill) for text in cases} == cases


def test_tc_f17_109_with_the_gate_closed_a_delete_still_says_it_needs_the_model(desk):
    """TC-F17-109 With the gate closed "xoá khoản grab hôm nay" still gets the line that a change needs the AI model (BUG-056), no card"""
    body = say(desk, 'closed', 'xoá khoản grab hôm nay')
    assert body['text'] == texts.change_needs_model('vi') and body.get('action') is None


# ---- BUG-063: "nhớ giúp tôi …" is remembered ----

@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_110_a_request_to_remember_is_kept_and_said_so(desk, way, agent_db):
    """TC-F17-110 BUG-063: "nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng" runs ghi_nho in both modes, never the month summary: one agentMemory row (preference, from chat, embedded)
    holds the words after the verb, and the reply says they were saved; the same request again keeps one row; English too"""
    body = say(desk, way, 'nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng', requestId='keep')
    fact = 'tôi muốn tiết kiệm 5 triệu mỗi tháng'
    assert body['skill'] == 'ghi_nho' and body['text'] == f'Mình đã lưu điều này vào bộ nhớ của trợ lý:\n- Ghi chú: {fact}\nNguồn: Tin nhắn của bạn', body['text']
    say(desk, way, 'Nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng!', requestId='again')
    rows = list(agent_db['agentMemory'].find({'userId': desk.user}))
    assert [(row['text'], row['kind'], row['source'], len(row['embedding']) > 0) for row in rows] == [(fact, 'preference', 'chat', True)]
    english = say(desk, way, 'please remember that I want to save 5m a month', language='en', requestId='en')
    assert english['skill'] == 'ghi_nho' and english['text'] == "I saved this in the assistant's memory:\n- Note: I want to save 5m a month\nSource: Your message"
    assert turn_row(agent_db, desk.user, 'keep')['retrieval'] == 'direct'


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_110_nothing_to_remember_asks_what_and_a_question_is_no_memory(desk, way, agent_db):
    """TC-F17-110 "nhớ giúp mình nhé" asks what to remember and stores nothing; "nho 50k" (grapes), "nhớ tháng trước tiêu bao nhiêu không" and a change request are not memory requests"""
    empty = say(desk, way, 'nhớ giúp mình nhé')
    assert empty['skill'] == 'ghi_nho' and empty['text'].startswith('Bạn muốn mình ghi nhớ điều gì?') and agent_db['agentMemory'].count_documents({'userId': desk.user}) == 0
    asked = say(desk, way, 'nhớ tháng trước tiêu bao nhiêu không')
    assert asked['skill'] != 'ghi_nho'
    assert [routing.asks_to_remember(text) for text in ('nho 50k', 'mua nho 50k', 'can you remember how much I spent', 'Ghi nhớ: ví chính là MoMo', 'bạn hãy nhớ là tôi đi làm bằng grab')] == [
        False, False, False, True, True]


def test_tc_f17_110_remember_takes_a_tap_or_a_fact_never_both():
    """TC-F17-110 remember's arguments: a word with a category (an A7 tap), or a fact of 1-200 characters, never both and never neither"""
    remember.Args(word='cafe', categoryId='a' * 24)
    remember.Args(fact='tôi muốn tiết kiệm')
    for wrong in ({}, {'word': 'cafe'}, {'fact': 'x', 'word': 'cafe', 'categoryId': 'a' * 24}, {'fact': 'x', 'categoryId': 'a' * 24}, {'fact': ''}, {'fact': 'x' * 201}):
        with pytest.raises(ValidationError):
            remember.Args(**wrong)
