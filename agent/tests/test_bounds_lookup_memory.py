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
from test_agent_mode import DONE, step, tasks
from test_proposals import desk as proposal_desk  # noqa: F401 (a fixture: the real clock a pendingActions row needs)
from test_proposals import pending_rows, propose
from turn_helpers import ask, en_money, make_user, seed_stats, turn_row, vi_money

SHARED = json.loads((Path(__file__).resolve().parents[2] / 'shared' / 'fixtures' / 'amount-bounds.json').read_text(encoding='utf-8'))
WAYS = ['closed', 'open']  # the model gate closed (no request at all), or open with the fake Haiku answering
SKILLS = load_skills(default_registry())
NOVEMBER_ROWS = [(15_000_000, 'income'), (2_000_000, 'income'), (500_000, 'expense'), (300_000, 'expense'), (120_000, 'expense'), (60_000, 'expense'), (45_000, 'expense'),
                 (35_000, 'expense'), (25_000, 'expense'), (15_000, 'expense')]  # the fixture's confirmed rows of November 2026, biggest first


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
@pytest.mark.parametrize('text,flow,low,high,shown', [
    ('các khoản chi trên 100k tháng này', 'expense', 100_000, None, 'từ 100.000\u00a0₫'),
    ('giao dịch lớn hơn 1 triệu', None, 1_000_000, None, 'từ 1.000.000\u00a0₫'),
    ('các khoản dưới 40k tháng này', None, None, 40_000, 'đến 40.000\u00a0₫'),
    ('các khoản chi trên 50k dưới 400k tháng này', 'expense', 50_000, 400_000, 'từ 50.000\u00a0₫ đến 400.000\u00a0₫'),
    ('các khoản chi từ 50k đến 400k tháng này', 'expense', 50_000, 400_000, 'từ 50.000\u00a0₫ đến 400.000\u00a0₫'),
    ('chi 50k-400k tháng này', 'expense', 50_000, 400_000, 'từ 50.000\u00a0₫ đến 400.000\u00a0₫'),
    ('các khoản thu trên 1 triệu tháng này', 'income', 1_000_000, None, 'từ 1.000.000\u00a0₫'),
    ('thu nhập trên 1tr tháng này', 'income', 1_000_000, None, 'từ 1.000.000\u00a0₫')])
def test_tc_f17_108_a_question_with_an_amount_bound_lists_only_the_rows_past_it_and_names_it(desk, way, text, flow, low, high, shown):
    """TC-F17-108 BUG-061: a floor, a ceiling, both and a range go to the biggest rows with the bound, in both modes: every November row of the flow the words name past it (not 5 of
    them, not one below it), biggest first, the bound named as the first line; "giao dịch" is both flows (Lương and Thưởng are there, marked as income), "khoản thu" / "thu nhập" income"""
    body = say(desk, way, text)
    rows = [(amount, kind) for amount, kind in NOVEMBER_ROWS if (flow is None or kind == flow) and (low is None or amount >= low) and (high is None or amount <= high)]
    wanted = [vi_money(amount) for amount, _ in rows] or ['không có giao dịch nào']
    assert body['skill'] == 'top_khoan_chi' and amounts(body) == wanted, body['text']
    assert body['facts'][0] == {'id': 'filters', 'label': 'Điều kiện', 'display': shown} and f'- Điều kiện: {shown}' in body['text']
    heading = {'expense': 'Các khoản chi lớn nhất', None: 'Các giao dịch lớn nhất', 'income': 'Các khoản thu lớn nhất'}[flow]
    assert body['text'].startswith(heading), body['text']
    marked = [fact['label'].endswith(' (thu)') for fact in body['facts'][1:] if fact['id'] != 'none']
    assert marked == [flow is None and kind == 'income' for _, kind in rows]


def test_tc_f17_108_the_card_example_lists_the_two_incomes(desk):
    """TC-F17-108 review B1: "giao dịch lớn hơn 1 triệu" over November lists Lương 15.000.000 ₫ and Thưởng 2.000.000 ₫, never the line that there are no transactions"""
    body = say(desk, 'closed', 'giao dịch lớn hơn 1 triệu')
    assert [(fact['label'], fact['display']) for fact in body['facts'][1:]] == [('05/11 · Lương (thu)', vi_money(15_000_000)), ('30/11 · Thưởng (thu)', vi_money(2_000_000))]


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_108_a_bound_in_english_and_a_count_with_a_bound(desk, way):
    """TC-F17-108 "expenses over 100k this month" names "at least ₫100,000" in English; "top 2 khoản chi trên 50k" keeps the count the user named"""
    english = say(desk, way, 'expenses over 100k this month', language='en')
    assert english['facts'][0]['display'] == f'at least {en_money(100_000)}' and amounts(english) == [en_money(amount) for amount in (500_000, 300_000, 120_000)]
    top = say(desk, way, 'top 2 khoản chi trên 50k tháng này')
    assert amounts(top) == [vi_money(500_000), vi_money(300_000)]


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_108_a_bound_list_cut_at_20_says_how_many(desk, way):
    """TC-F17-108 review S1: 28 November expenses are past 100k: 20 are listed and the first line says "hiển thị 20/28" ("showing 20 of 28" in English)"""
    wallet = desk.world['wallets'].find_one({'userId': desk.user})['_id']
    desk.world['transactions'].insert_many([{'userId': desk.user, 'walletId': wallet, 'categoryId': desk.categories['Mua sắm'], 'type': 'expense', 'amount': 200_000 + i,
                                              'occurredAt': datetime(2026, 11, 3, 3, i, tzinfo=timezone.utc), 'status': 'confirmed', 'deletedAt': None, 'note': ''} for i in range(25)])
    body = say(desk, way, 'các khoản chi trên 100k tháng này')
    assert len(amounts(body)) == 20 and body['facts'][0]['display'] == 'từ 100.000\u00a0₫ · hiển thị 20/28'
    english = say(desk, way, 'expenses over 100k this month', language='en')
    assert english['facts'][0]['display'] == f'at least {en_money(100_000)} · showing 20 of 28'


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_108_a_search_takes_the_bound(desk, way):
    """TC-F17-108 review B3: "tìm grab trên 100k" searches "grab" past 100.000 ₫ (the bound is no text to find): the 150.000 ₫ grab is found, the 60.000 ₫ one is not, the bound is named,
    and nothing says it was skipped"""
    wallet = desk.world['wallets'].find_one({'userId': desk.user})['_id']
    for note, amount in (('grab sân bay', 150_000), ('grab', 60_000)):
        desk.world['transactions'].insert_one({'userId': desk.user, 'walletId': wallet, 'categoryId': desk.categories['Đi lại'], 'type': 'expense', 'amount': amount,
                                               'occurredAt': datetime(2026, 11, 20, 3, tzinfo=timezone.utc), 'status': 'confirmed', 'deletedAt': None, 'note': note})
    body = say(desk, way, 'tìm grab trên 100k')
    assert body['skill'] == 'tim_giao_dich' and body['facts'][0]['label'] == 'Tìm “grab” (từ 100.000\u00a0₫)' and amounts(body)[1:] == [vi_money(150_000)], body['text']
    assert 'Bỏ qua' not in body['text']


def test_tc_f17_108_without_the_model_a_sum_with_a_bound_says_it_skipped_it(desk):
    """TC-F17-108 With the gate closed a sum past a bound ("tháng này tiêu bao nhiêu trên 100k") is the period summary, which takes no bound, so the answer says it was skipped"""
    body = say(desk, 'closed', 'tháng này tiêu bao nhiêu trên 100k')
    assert body['skill'] == 'thu_chi_ky' and 'Bỏ qua điều kiện: từ 100.000\u00a0₫' in body['text'], body['text']


@pytest.mark.parametrize('text,measure', [('tổng các khoản chi trên 100k tháng này là bao nhiêu', 'sum'), ('có bao nhiêu khoản chi trên 50k tháng này', 'count')])
def test_tc_f17_108_with_the_model_a_sum_or_count_with_a_bound_uses_the_bounded_query(desk, text, measure):
    """TC-F17-108 review S5: with the gate open a sum or a count past a bound goes to agent mode, which is offered only the tools that take the bound; the typed query gets the bound from
    the words (whatever the model wrote) and its answer names it"""
    desk.claude.script['step'] = [step('query_transactions', 'unspecified', measure=measure, minAmount=0), DONE]
    body = ask(desk.client, desk.auth, desk.user, text=text, allowLlm=True, requestId='agg').json()
    turn = turn_row(desk.agent_db, desk.user, 'agg')
    offered = desk.claude.requests[0]['response_format']['json_schema']['schema']['properties']['tool']['enum']
    assert turn['skill'] == 'hoi_tu_do' and set(offered) == {'query_transactions', 'list_transactions', 'answer'}
    low = routing.amount_bounds(text)[0]
    assert turn['toolCalls'][0]['args']['filters']['minAmount'] == low and any(fact['display'].startswith(f'từ {vi_money(low)}') for fact in turn['facts']), body['text']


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


def say_delete(desk, text, second, request, **fields):
    """A delete request with the gate open: the fake Haiku asks for the list first (guessing a flow and a period the read never takes), then answers `second`."""
    desk.claude.script['step'] = [propose('none', tool='list_transactions', type='income', period='last_month'), second]
    return ask(desk.client, desk.auth, desk.user, text=text, allowLlm=True, requestId=request, **fields).json()


@pytest.mark.parametrize('named', ['none', 'first', 'second'])
def test_tc_f17_109_several_matches_ask_which_one_and_never_make_a_card(proposal_desk, agent_db, named):
    """TC-F17-109 review B2: two grab rows today (Khác 80k, Đi lại 50k) and "xoá khoản grab hôm nay": whether the model names neither, the first or the second, there is no card and the
    reply asks which one with both rows listed"""
    desk = proposal_desk
    rows = grab_rows(desk, ('grab về nhà', 80_000, 'Khác'), ('Grab sáng', 50_000, 'Đi lại'))
    second = propose('none', tool='answer') if named == 'none' else propose('delete_transaction', transactionIds=[rows[0 if named == 'first' else 1]])
    body = say_delete(desk, 'xoá khoản grab hôm nay', second, 'two')
    lines = body['text'].split('\n')
    assert lines[0] == SKILLS['de_xuat_thao_tac'].templates['vi']['which'] and lines[0].startswith('Có nhiều giao dịch khớp, bạn muốn xoá khoản nào?'), body['text']
    assert sorted(lines[1:]) == [f'- 25/11 · Khác · grab về nhà: {vi_money(80_000)}', f'- 25/11 · Đi lại · Grab sáng: {vi_money(50_000)}'] and body.get('action') is None
    assert pending_rows(agent_db) == []


def test_tc_f17_109_the_amount_the_user_typed_narrows_to_one_row(proposal_desk, agent_db):
    """TC-F17-109 review B2: what the which-question advises works: "xoá khoản grab 80k hôm nay" reads only the 80k grab, so the model's pick of it makes its card, and a pick of the
    50k one (not a candidate any more) makes none"""
    desk = proposal_desk
    eighty, fifty = grab_rows(desk, ('grab về nhà', 80_000, 'Khác'), ('Grab sáng', 50_000, 'Đi lại'))
    wrong = say_delete(desk, 'xoá khoản grab 80k hôm nay', propose('delete_transaction', transactionIds=[fifty]), 'wrong')
    read = turn_row(agent_db, desk.user, 'wrong')['toolCalls'][0]
    assert (read['args']['lookup'], read['args']['minAmount'], read['args']['maxAmount'], read['ids']) == ('grab', 80_000, 80_000, [eighty])
    assert wrong.get('action') is None and pending_rows(agent_db) == []
    right = say_delete(desk, 'xoá khoản grab 80k hôm nay', propose('delete_transaction', transactionIds=[eighty]), 'right')
    assert right['action']['args'] == {'id': eighty} and len(pending_rows(agent_db)) == 1


def test_tc_f17_109_the_read_takes_the_users_words_never_the_models_guesses(proposal_desk, agent_db):
    """TC-F17-109 review B2: the read's period, flow and category are the user's: "hôm nay" (not the model's last month), no flow for "khoản" (not the model's income), no category for
    "grab" (it names the row); "xoá khoản ăn uống hôm qua" finds both rows of the category by its name; "xoá khoản taxi hôm nay" finds none and says nothing could be proposed"""
    desk = proposal_desk
    [grab] = grab_rows(desk, ('grab', 80_000, 'Khác'))
    body = say_delete(desk, 'xoá khoản grab hôm nay', delete_grab, 'grab')
    read = turn_row(agent_db, desk.user, 'grab')['toolCalls'][0]
    assert (read['args']['start'], read['args']['end'], read['args']['type'], read['args']['categoryIds'], read['ids']) == ('2026-11-25', '2026-11-25', None, [], [grab])
    assert body['action']['args'] == {'id': grab}
    food = say_delete(desk, 'xoá khoản ăn uống hôm qua', propose('none', tool='answer'), 'food')
    assert set(turn_row(agent_db, desk.user, 'food')['toolCalls'][0]['ids']) == {desk.pho, desk.coffee} and food['text'].startswith('Có nhiều giao dịch khớp')
    taxi = say_delete(desk, 'xoá khoản taxi hôm nay', propose('none', tool='answer'), 'taxi')
    assert taxi['text'] == texts.no_proposal('vi') and len(pending_rows(agent_db)) == 1


def test_tc_f17_109_in_english_several_matches_ask_which(proposal_desk, agent_db):
    """TC-F17-109 "delete the grab of today" with two grab rows asks which one in English"""
    desk = proposal_desk
    grab_rows(desk, ('grab về nhà', 80_000, 'Khác'), ('Grab sáng', 50_000, 'Đi lại'))
    english = say_delete(desk, 'delete the grab of today', propose('none', tool='answer'), 'two-en', language='en')
    assert english['text'].startswith('Several transactions match') and turn_row(agent_db, desk.user, 'two-en')['toolCalls'][0]['args']['lookup'] == 'grab'


def test_tc_f17_109_the_lookup_words_of_a_delete():
    """TC-F17-109 lookup_text keeps the words that name the row (from the user's own message) and drops the verb, the record words, the period, polite words, "the last", a bound and
    money: "delete my last expense" has none"""
    skill = SimpleNamespace(triggers=['đặt', 'sửa', 'xoá', 'xóa', 'chép', 'set', 'delete', 'copy'])
    cases = {'xoá khoản grab hôm nay': 'grab', 'xoá khoản chi grab 80k hôm nay': 'grab', 'delete the pho from yesterday': 'pho', 'bạn xoá giúp mình khoản phở hôm qua?': 'phở',
             'xoá khoản ăn uống hôm qua': 'ăn uống', 'xoá giao dịch mới nhất': None, 'delete my last expense': None, 'xoá khoản grab gần nhất': 'grab', 'xoá khoản grab trên 50k': 'grab'}
    assert {text: graph.lookup_text({'text': text, 'standalone': 'a rewrite never counts'}, skill) for text in cases} == cases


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
    """TC-F17-110 remember's arguments: a word with a category (an A7 tap), or a fact (cut to 200 characters by the handler), never both and never neither"""
    remember.Args(word='cafe', categoryId='a' * 24)
    remember.Args(fact='tôi muốn tiết kiệm')
    for wrong in ({}, {'word': 'cafe'}, {'fact': 'x', 'word': 'cafe', 'categoryId': 'a' * 24}, {'fact': 'x', 'categoryId': 'a' * 24}, {'fact': ''}, {'fact': 'x' * 2001}):
        with pytest.raises(ValidationError):
            remember.Args(**wrong)


@pytest.mark.parametrize('way', WAYS)
def test_tc_f17_110_a_save_that_fails_says_so(desk, way, agent_db, monkeypatch):
    """TC-F17-110 review S2: when the memory write fails the reply says it was not saved ("Mình chưa lưu được, bạn thử lại nhé."), not that the figures could not be read"""
    def broken(*_):
        raise RuntimeError('down')
    monkeypatch.setattr(remember, 'store', broken)
    body = say(desk, way, 'nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng')
    assert body['skill'] == 'ghi_nho' and body['text'] == 'Mình chưa lưu được, bạn thử lại nhé.' and agent_db['agentMemory'].count_documents({}) == 0
    assert say(desk, way, 'remember that I want to save 5m a month', language='en')['text'] == 'I could not save it, please try again.'


def test_tc_f17_110_a_long_fact_is_cut_at_a_word_and_says_so(desk, agent_db):
    """TC-F17-110 review S3: a fact over 200 characters is kept cut at the last whole word with "…", and the reply's line says it was shortened"""
    fact = ('tiết kiệm ' * 40).strip()
    body = say(desk, 'closed', f'nhớ giúp tôi là {fact}')
    [row] = agent_db['agentMemory'].find({'userId': desk.user})
    kept = row['text'].removesuffix('…')
    assert len(row['text']) <= 200 and row['text'].endswith('…') and fact.startswith(kept) and fact[len(kept)] == ' '  # whole words only
    assert f'- Ghi chú (đã rút gọn): {row["text"]}' in body['text']


@pytest.mark.parametrize('way', WAYS)
@pytest.mark.parametrize('text,language,line', [('nhớ giúp tôi mật khẩu ngân hàng là Abc@12345', 'vi', 'Mình không lưu mật khẩu'), ('remember my card number 4111111111111111', 'en', 'I do not keep passwords'),
                                                ('ghi nhớ mã PIN 8642', 'vi', 'Mình không lưu mật khẩu'), ('nhớ giúp tôi OTP 551234', 'vi', 'Mình không lưu mật khẩu')])
def test_tc_f17_110_a_secret_is_never_kept_echoed_or_traced(desk, way, agent_db, text, language, line):
    """TC-F17-110 review S4: a request to remember a password, a card number, a PIN or an OTP stores nothing, the reply says the assistant keeps no secret codes and does not repeat
    them, and neither the turn's row, its trace nor a model request holds the words (the trace keeps the withheld note)"""
    secret = text.split()[-1]
    body = say(desk, way, text, language=language)
    assert body['skill'] == 'ghi_nho' and body['text'].startswith(line) and secret not in body['text'] and agent_db['agentMemory'].count_documents({}) == 0
    assert secret not in json.dumps([*agent_db['agentTurns'].find({'userId': desk.user}, {'_id': 0}), *agent_db['turnTraces'].find({}, {'_id': 0})], default=str, ensure_ascii=False)
    assert graph.WITHHELD in json.dumps(list(agent_db['turnTraces'].find({}, {'_id': 0})), default=str, ensure_ascii=False)
    assert secret not in json.dumps(desk.claude.raw, ensure_ascii=False)
    assert routing.holds_secret('nhớ mua pin điện thoại') is False and routing.holds_secret('nhớ STK 0123456') is True
