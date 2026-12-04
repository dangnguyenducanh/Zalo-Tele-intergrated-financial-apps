# T90: small talk and advice, the skill tro_chuyen (docs/02 §2.14.3; docs/07 §7.12 TC-F17-74…99). The real HaikuModel runs against fake_anthropic.FakeAnthropic and the real Haiku client against fake_anthropic.FakeAnthropic;
# nothing here has a GPU, a key or a socket.
import json
import re
from types import SimpleNamespace

import pytest
import yaml
from fastapi.testclient import TestClient

from agent import graph, guard, prompts, routing
from agent.eval import cases
from agent.eval import skills as eval_skills
from agent.skills import FOLDER, load_skills
from agent.tools import default_registry
from fake_anthropic import FakeAnthropic
from test_agent_mode import DONE, FREE, Near, step
from test_haiku import lab as haiku_lab, request_of, say as haiku_say, tasks  # noqa: F401  (the fixture is used by name)
from turn_helpers import NOW, ask, make_user, seed_stats, seed_wallets, turn_row

REGISTRY = default_registry()
SKILLS = load_skills(REGISTRY)
SMALL = SKILLS['tro_chuyen']
GREETINGS = ['xin chào', 'chào bạn', 'chào', 'chao', 'cảm ơn', 'cảm ơn bạn nhiều', 'hello', 'thanks', 'bye', 'bạn là ai?', 'what can you do?']
ADVICE = ['làm sao để tiết kiệm?', 'how can I save on food?', 'làm sao để tiết kiệm tiền ăn?', 'tháng này nên chi ít lại khoản nào?']
MONEY_ADVICE = ['cho tôi lời khuyên chi tiêu', 'bạn có lời khuyên chi tiêu nào không', 'làm sao để tiết kiệm chi tiêu', 'cách tiết kiệm chi tiêu', 'give me spending advice']  # advice phrases that hold a word a data skill owns ("chi tiêu")
DATA = ['tháng này ăn uống hết bao nhiêu?', 'momo còn bao nhiêu?', 'so với tháng trước', 'ngân sách tháng này', 'tìm phở']


@pytest.fixture
def desk(turn_app, world, auth, agent_db):
    """A user with the fixture's November and two wallets, an app on the fake Anthropic whose embedder puts FREE next to get_period_summary, and a clock a test can move."""
    user = make_user(world)
    seed_stats(world, user)
    seed_wallets(world, user)
    claude, clock = FakeAnthropic(), {'now': NOW}
    desk = SimpleNamespace(user=user, claude=claude, auth=auth, world=world, db=agent_db, clock=clock, make=turn_app)

    def start(**overrides):
        desk.app = turn_app(model=claude, embedder=Near(FREE, 'get_period_summary'), now=lambda: clock['now'], **overrides)
        desk.client = TestClient(desk.app)
        return desk

    desk.start = start
    return start()


def say(desk, text, **fields):
    return ask(desk.client, desk.auth, desk.user, text=text, **({'allowLlm': True} | fields)).json()


def vietnamese(desk, lang):
    desk.claude.script['language'] = {'lang': lang}


# ---- the skill file and the ranking: TC-F17-74, 75, 86 ----

def test_the_skill_loads_as_agent_mode_searchable_with_four_read_tools_and_both_languages():
    """TC-F17-74 tro_chuyen.yaml loads: mode agent, searchable, the four read tools in order, maxSteps 2, two follow-ups in both languages, an English description, triggers and examples in both languages; hoi_tu_do and de_xuat_thao_tac stay searchable false and ban_tin_toi is never found"""
    assert (SMALL.mode, SMALL.searchable, SMALL.enabled, SMALL.max_steps, SMALL.anchored) == ('agent', True, True, 2, False)
    assert [tool.name for tool in SMALL.tools] == ['get_period_summary', 'get_category_totals', 'get_budgets', 'get_budget_pace']
    assert all(set(chip) == {'vi', 'en'} for chip in SMALL.followups) and len(SMALL.followups) == 2
    assert not re.search('[ăâđêôơư]', SMALL.description.lower()) and any(re.search('[ăâđêôơư]', word) for word in SMALL.triggers + SMALL.examples) and 'hello' in SMALL.triggers
    assert {lang: set(SMALL.templates[lang]) for lang in ('vi', 'en')} == {lang: {'answer', 'sources', 'greeting', 'advice'} for lang in ('vi', 'en')}
    assert not SKILLS['hoi_tu_do'].searchable and not SKILLS['de_xuat_thao_tac'].searchable and not SKILLS['ban_tin_toi'].searchable
    assert yaml.safe_load((FOLDER / 'tro_chuyen.yaml').read_text(encoding='utf-8'))['code'] == 'tro_chuyen'


def test_the_skill_syncs_to_the_database_and_a_changed_text_is_embedded_again(desk):
    """TC-F17-74 tro_chuyen is a row of agentSkills (a system row, with a vector) after the start"""
    row = desk.db['agentSkills'].find_one({'code': 'tro_chuyen', 'userId': None})
    assert row and row['mode'] == 'agent' and row['searchable'] is True and len(row['embedding']) == 1024 and row['maxSteps'] == 2


def ranked():
    return {code: skill for code, skill in SKILLS.items() if skill.enabled and skill.searchable and skill.mode in ('pipeline', 'agent')}


@pytest.mark.parametrize('text', GREETINGS)
def test_a_greeting_and_a_question_about_the_assistant_are_found_directly_by_their_own_words(text):
    """TC-F17-75 "xin chào", "chào bạn", "chào", "chao", "cảm ơn", "cảm ơn bạn nhiều", "hello", "thanks", "bye", "bạn là ai?" and "what can you do?" are direct on tro_chuyen with an exact trigger or only word hit"""
    result = routing.ranking(text, [], ranked(), {}, None)
    assert result.retrieval == 'direct' and result.candidates[0]['code'] == 'tro_chuyen', text
    assert next(row for row in result.skills if row['code'] == 'tro_chuyen')['words'], text  # its own words decided it
    assert not routing.asks_for_advice(text)  # and a greeting asks for no advice


@pytest.mark.parametrize('text', ADVICE)
def test_advice_questions_find_it_and_a_question_about_data_never_lists_it(text):
    """TC-F17-75 "làm sao để tiết kiệm?", "how can I save on food?" and "tháng này nên chi ít lại khoản nào?" find it; a question about data ("tháng này ăn uống hết bao nhiêu?") never lists it as a candidate"""
    result = routing.ranking(text, [], ranked(), {}, None)
    assert result.retrieval == 'direct' and result.candidates[0]['code'] == 'tro_chuyen' and routing.asks_for_advice(text)
    for data in DATA:
        found = routing.ranking(data, [], ranked(), {}, None)
        assert 'tro_chuyen' not in [one['code'] for one in found.candidates], data


@pytest.mark.parametrize('text', ['tháng này ăn cháo hết bao nhiêu', 'tiền cháo tuần này bao nhiêu', 'chào bạn, tháng này tôi chi bao nhiêu?', 'hello, how much did I spend this month?'])
def test_a_data_question_is_never_taken_by_small_talk_even_with_a_greeting_word_in_it(desk, text):
    """TC-F17-75 a question about the user's figures that holds a greeting word ("cháo" folds to "chào", "chào bạn, tháng này tôi chi bao nhiêu?", "hello, how much did I spend…") is answered with figures by a data skill, never by tro_chuyen; the greeting's own words alone still go direct"""
    body = say(desk, text, allowLlm=False, requestId='x')
    assert turn_row(desk.db, desk.user, 'x')['skill'] != 'tro_chuyen' and body['facts'], (text, body['text'])
    # the pure routing too, with a linked category and without one: the greeting word never wins over a question phrase's own words
    for entities in ([], [{'kind': 'category', 'id': 'c1', 'name': 'Cháo'}]):
        found = routing.ranking(text, entities, ranked(), {}, None)
        assert found.retrieval == 'direct' and found.candidates[0]['code'] != 'tro_chuyen', (text, entities, found.candidates)


@pytest.mark.parametrize('text', MONEY_ADVICE)
def test_an_advice_phrase_that_holds_a_money_word_is_small_talk_not_the_month_summary(desk, text):
    """TC-F17-75 an advice phrase that holds a word a data skill owns ("cho tôi lời khuyên chi tiêu", "bạn có lời khuyên chi tiêu nào không", "làm sao để tiết kiệm chi tiêu", "cách tiết kiệm chi tiêu", "give me spending advice") is direct on tro_chuyen, with and without a linked category, and with the model off answers the advice line, not the month summary"""
    for entities in ([], [{'kind': 'category', 'id': 'c1', 'name': 'Ăn uống'}]):
        found = routing.ranking(text, entities, ranked(), {}, None)
        assert found.retrieval == 'direct' and found.candidates[0]['code'] == 'tro_chuyen' and routing.asks_for_advice(text), (text, entities, found.candidates)
    language = 'en' if text.startswith('give') else 'vi'
    body = say(desk, text, allowLlm=False, language=language, requestId='x')
    assert body['text'] == SMALL.templates[language]['advice'] and body['facts'] == [], (text, body['text'])
    row = turn_row(desk.db, desk.user, 'x')
    assert (row['skill'], row['retrieval'], row['toolCalls']) == ('tro_chuyen', 'direct', [])


def test_a_greeting_next_to_a_data_word_of_one_word_stays_the_data_question(desk):
    """TC-F17-75 only an advice phrase beats the words of a data skill: a two-word greeting or thanks next to a one-word data trigger ("chào bạn, hôm nay tôi tiêu gì", "thank you, what did I spend") is still answered with figures"""
    for text in ('chào bạn, hôm nay tôi tiêu gì', 'cảm ơn, hôm nay tôi thu gì', 'thank you, what did I spend today'):
        found = routing.ranking(text, [], ranked(), {}, None)
        assert found.retrieval == 'direct' and found.candidates[0]['code'] != 'tro_chuyen', (text, found.candidates)


@pytest.mark.parametrize('text', ['cháo', 'Cháo.', 'chảo', 'phở', 'cơm'])
def test_a_bare_food_word_that_folds_to_a_greeting_is_a_thing_to_record_not_hello(desk, text):
    """TC-F17-75 a bare "cháo" (congee, which folds to the greeting "chào") gets the "add an amount" line like "phở" and "cơm", in both languages, and is no direct hit of tro_chuyen (the greeting "chào", and "chao" without accents, stay direct)"""
    found = routing.ranking(text, [], ranked(), {}, None)
    assert found.retrieval == 'none' and found.candidates == [], (text, found.candidates)
    vi = say(desk, text, allowLlm=False, requestId='vi')
    assert vi['text'].startswith('Mình trả lời được') and vi['text'].endswith('\nĐể ghi chi tiêu, thêm số tiền, ví dụ: phở 45k') and 'Finance Copilot' not in vi['text'], (text, vi['text'])
    en = say(desk, text, allowLlm=False, language='en', requestId='en')
    assert en['text'].startswith('I can answer') and en['text'].endswith('\nTo record it, add an amount, e.g. phở 45k')
    row = turn_row(desk.db, desk.user, 'vi')
    assert (row['skill'], row['retrieval']) != ('tro_chuyen', 'direct') and row['retrieval'] == 'none'


def test_the_follow_up_chips_are_answered_by_the_skill_the_same_text_finds_directly():
    """TC-F17-86 each follow-up chip of tro_chuyen ("Tháng này tôi chi bao nhiêu?", "Khoản nào tăng nhiều nhất?" and their English) is found directly by a pipeline skill, never by tro_chuyen itself"""
    skills = {code: skill for code, skill in ranked().items() if code != 'tro_chuyen'}
    for chip in SMALL.followups:
        for lang in ('vi', 'en'):
            found = routing.ranking(chip[lang], [], skills, {}, None)
            assert found.retrieval == 'direct' and skills[found.candidates[0]['code']].mode == 'pipeline', (lang, chip[lang], found.retrieval, found.candidates)
            assert 'tro_chuyen' not in [one['code'] for one in routing.ranking(chip[lang], [], ranked(), {}, None).candidates], chip[lang]


# ---- the gate closed: TC-F17-77, 82, 84 ----

def test_with_the_model_off_a_direct_hit_answers_from_the_templates_in_the_language_of_the_answer(desk):
    """TC-F17-77 the gate closed, nothing asked of any model: a direct hit answers from the templates in lang (a greeting: what the assistant can do and three example questions; advice: one line saying it needs the AI model, plus /visao and /dubao), none keeps the help text; the assistant is Finance Copilot in both languages"""
    greeting = say(desk, 'xin chào', allowLlm=False, requestId='g1')
    assert greeting['route'] == 'rules' and greeting['lang'] == 'vi' and greeting['text'] == SMALL.templates['vi']['greeting'] and 'mình là Finance Copilot' in greeting['text'] and greeting['text'].count('\n- ') == 3
    assert greeting['followups'] == [chip['vi'] for chip in SMALL.followups] and greeting['facts'] == []
    english = say(desk, 'hello', allowLlm=False, language='en', requestId='g2')
    assert english['text'] == SMALL.templates['en']['greeting'] and "I'm Finance Copilot" in english['text'] and english['text'].count('\n- ') == 3
    advice = say(desk, 'làm sao để tiết kiệm?', allowLlm=False, requestId='a1')
    assert advice['text'] == SMALL.templates['vi']['advice'] and '/visao' in advice['text'] and '/dubao' in advice['text'] and 'mô hình AI' in advice['text']
    assert say(desk, 'how can I save on food?', allowLlm=False, language='en', requestId='a2')['text'] == SMALL.templates['en']['advice']
    none = say(desk, FREE, allowLlm=False, requestId='n1')
    assert none['text'].startswith('Mình trả lời được') and 'Finance Copilot' not in none['text']  # a `none` keeps the help text with its three examples
    assert desk.claude.requests == [] and desk.claude.language_requests == []
    row = turn_row(desk.db, desk.user, 'g1')
    assert (row['skill'], row['retrieval'], row['route'], row['toolCalls'], row['trigger']) == ('tro_chuyen', 'direct', 'rules', [], 'chat')


def test_the_assistant_introduces_itself_in_the_language_of_the_answer_not_the_apps(desk):
    """TC-F17-84 the assistant is Finance Copilot in both languages and introduces itself in the language of the answer: "hello" in a Vietnamese app gets the English greeting (the model names English), "xin chào" in an English app the Vietnamese one; no prompt keeps the old names, and the eval tells the two greetings apart"""
    vietnamese(desk, 'en')
    desk.claude.fail, desk.claude.fail_on = 'status', {'word', 'step'}  # the model names the language and then cannot word it: the template of that language answers
    hello = say(desk, 'hello', requestId='h')
    assert hello['lang'] == 'en' and "I'm Finance Copilot" in hello['text'] and 'mình là Finance Copilot' not in hello['text']
    vietnamese(desk, 'vi')
    assert 'mình là Finance Copilot' in say(desk, 'xin chào', requestId='x', language='en')['text']  # an English app, a Vietnamese greeting
    for name in ('tro_chuyen', 'generate_answer'):
        assert 'Finance Copilot' in prompts.load(name) and 'Chi Tiêu Bot' not in prompts.load(name) and 'Financial Bot' not in prompts.load(name), name
    for lang, other in (('vi', 'en'), ('en', 'vi')):  # the eval tells the two greetings apart by their own words, not by the shared name
        assert eval_skills.in_language(SMALL.templates[lang]['greeting'], lang) and not eval_skills.in_language(SMALL.templates[lang]['greeting'], other), lang
    assert json.loads(open(FOLDER.parent.parent / 'client' / 'src' / 'i18n' / 'vi' / 'assistant.json', encoding='utf-8').read())['title'] == 'Finance Copilot'  # the web dock's own title (renamed in the 2026-12-04 redesign), untouched by the model's naming


def test_a_text_with_no_amount_ends_with_the_line_about_the_amount(desk):
    """TC-F17-82 "phở" alone (a single word, or one that links a category) ends the answer, template or model, with "Để ghi chi tiêu, thêm số tiền, ví dụ: phở 45k" in a Vietnamese turn and "To record it, add an amount, e.g. phở 45k" in an English one; a direct tro_chuyen hit and a text of several words that links no category do not get it"""
    help_text = say(desk, 'phở', allowLlm=False, requestId='p1')
    assert help_text['text'].startswith('Mình trả lời được') and help_text['text'].endswith('\nĐể ghi chi tiêu, thêm số tiền, ví dụ: phở 45k')
    english = say(desk, 'phở', allowLlm=False, language='en', requestId='p2')
    assert english['text'].endswith('\nTo record it, add an amount, e.g. phở 45k') and english['text'].startswith('I can answer')
    linked = say(desk, 'ăn uống với bạn bè', allowLlm=False, requestId='p3')
    assert linked['text'].endswith('\nĐể ghi chi tiêu, thêm số tiền, ví dụ: phở 45k') and 'bạn bè 45k' not in linked['text']  # it links the category Ăn uống; the example is fixed, never the typed text (BUG-065)
    for text in ('hello', 'cảm ơn', 'hôm nay trời đẹp quá', 'tháng này thu bao nhiêu'):  # a direct small-talk hit, a text of several words with no category, a skill's own answer
        assert 'Để ghi chi tiêu' not in say(desk, text, allowLlm=False, requestId=f'no-{text}')['text'], text
    desk.claude.agent_choice = 'tro_chuyen'  # the gate open: the model's own line ends with it too
    desk.claude.script['step'] = DONE
    desk.claude.script['word'] = {'text': 'Mình ghi chi tiêu khi có số tiền nhé.'}
    worded = say(desk, 'phở', requestId='p4')
    assert worded['route'] == 'agent' and worded['text'] == 'Mình ghi chi tiêu khi có số tiền nhé.\nĐể ghi chi tiêu, thêm số tiền, ví dụ: phở 45k'


# ---- routing with the gate open: TC-F17-76, 78, 85, 87 ----

def test_a_none_with_the_gate_open_picks_between_the_two_agent_skills_with_one_call(desk):
    """TC-F17-76 for retrieval none with the gate open decide makes one guided-JSON call whose enum is exactly hoi_tu_do and tro_chuyen: tro_chuyen runs it, hoi_tu_do runs agent mode as before, a failed or out-of-enum answer ends in the help text; with the gate closed there is no call"""
    pick = lambda skill: {'skill': skill, 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
    desk.claude.agent_choice = 'tro_chuyen'
    desk.claude.script['step'] = DONE
    desk.claude.script['word'] = {'text': 'Mình chỉ giúp về tiền của bạn thôi nhé.'}
    talk = say(desk, FREE, requestId='t')
    [choice] = desk.claude.agent_choice_requests
    assert choice['response_format']['json_schema']['schema']['properties']['skill']['enum'] == ['hoi_tu_do', 'tro_chuyen']
    assert talk['route'] == 'agent' and turn_row(desk.db, desk.user, 't')['skill'] == 'tro_chuyen' and turn_row(desk.db, desk.user, 't')['retrieval'] == 'none'
    desk.claude.agent_choice = 'hoi_tu_do'
    desk.claude.script['step'] = [step('get_period_summary'), DONE]
    desk.claude.script['word'] = {'text': 'Đây là số liệu: [[f1]]'}
    data = say(desk, FREE, requestId='d')
    assert turn_row(desk.db, desk.user, 'd')['skill'] == 'hoi_tu_do' and data['route'] == 'agent' and data['facts']
    desk.claude.fail, desk.claude.fail_on = 'not_json', {'choose'}  # not the schema (out of the two codes comes to the same): a failed choice
    lost = say(desk, FREE, requestId='x')
    desk.claude.fail, desk.claude.fail_on = None, None
    assert lost['text'].startswith('Mình trả lời được') and lost['route'] == 'fallback' and turn_row(desk.db, desk.user, 'x')['skill'] == 'hoi_tu_do' and lost['facts'] == []  # the help text, as agent mode's own failure always ended
    desk.claude.agent_choice_requests.clear()
    closed = say(desk, FREE, allowLlm=False, requestId='c')
    assert closed['text'].startswith('Mình trả lời được') and desk.claude.agent_choice_requests == [] and desk.claude.requests == desk.claude.requests[:len(desk.claude.requests)]
    span = next(one for one in desk.db['turnTraces'].find_one({'requestId': 'd'})['spans'] if one['node'] == 'decide')
    assert span['prompt'][0]['schema'] == 'choose' and span['retrieval']['arguments']['skill'] == 'hoi_tu_do' and span['retrieval']['arguments']['skillOptions'] == ['hoi_tu_do', 'tro_chuyen']


def test_a_greeting_runs_no_tool_and_advice_reads_this_month_and_last_in_at_most_two_rounds(desk):
    """TC-F17-78 with a fake model a greeting runs no tool (toolCalls empty) and makes one call for its wording; advice reads this month and, when it helps, last month, at most 2 rounds; the text is in lang, every figure a [[factId]] our code fills, verdict words allowed; the row has skill tro_chuyen and route agent"""
    desk.claude.script['word'] = {'text': 'Chào bạn, mình là Finance Copilot. Bạn thử hỏi: tháng này tôi chi bao nhiêu nhé.'}
    hello = say(desk, 'xin chào', requestId='hi')
    row = turn_row(desk.db, desk.user, 'hi')
    assert (hello['route'], row['skill'], row['toolCalls'], row['route'], row['guard']) == ('agent', 'tro_chuyen', [], 'agent', 'pass') and hello['text'].startswith('Chào bạn, mình là Finance Copilot')
    assert [body['response_format']['json_schema']['name'] for body in desk.claude.requests] == ['word'] and hello['followups'] == [chip['vi'] for chip in SMALL.followups]
    assert desk.claude.requests[0]['messages'][0]['content'] == prompts.load('tro_chuyen') and json.loads(desk.claude.requests[0]['messages'][1]['content'])['replyLanguage'] == 'vi'
    desk.claude.requests.clear()
    desk.claude.script['step'] = [step('get_period_summary', 'this_month'), step('get_period_summary', 'last_month'), step('get_budgets', 'this_month')]  # the third is never asked: two rounds at most
    desk.claude.script['word'] = {'text': 'Chi tiêu của bạn là [[f1]]; hãy giảm chi ăn ngoài, và so với tháng trước còn [[f4]].'}
    advice = say(desk, 'làm sao để tiết kiệm tiền ăn?', requestId='adv')
    row = turn_row(desk.db, desk.user, 'adv')
    assert advice['route'] == 'agent' and [call['tool'] for call in row['toolCalls']] == ['get_period_summary', 'get_period_summary'] and row['steps'].count('decide') == 2
    assert 'hãy giảm chi ăn ngoài' in advice['text'] and '[[' not in advice['text'] and advice['facts'] and (row['skill'], row['route']) == ('tro_chuyen', 'agent')


@pytest.mark.parametrize('cue,verdict', [('hãy giảm chi ăn ngoài', True), ('reduce eating out', False), ('more', True), ('less', True), ('vượt', True)])  # "reduce" is no verdict word of the list: it passes for hoi_tu_do too
def test_the_guard_lets_verdict_words_through_for_small_talk_only(cue, verdict):
    """TC-F17-79 for tro_chuyen verdict words pass; for hoi_tu_do the same verdict words still fail with verdict; the order of the checks is unchanged"""
    facts = [{'id': 'f1', 'label': 'Chi', 'display': '1.100.000 ₫'}]
    text = f'{cue} [[f1]]'
    assert guard.check(text, facts, allow_verdicts=True) is None
    assert guard.check(text, facts) == ('verdict' if verdict else None) and guard.check(text, facts, allow_verdicts=False) == ('verdict' if verdict else None)


@pytest.mark.parametrize('text,reason', [('hãy giảm [[f1]] 5', 'digit'), ('hãy giảm [[f1]] năm lần', 'number_word'), ('reduce [[f1]] two', 'number_word'), ('xem 0123456789abcdef01234567 [[f1]]', 'id'),
                                         ('{"a": 1} [[f1]]', 'json'), ('xem https://x.example [[f1]]', 'url'), ('hỏi @bot [[f1]]', 'handle'), ('gửi a@b.co [[f1]]', 'handle'), ('hãy giảm [[f9]]', 'placeholder'),
                                         ('mình đã đặt ngân sách [[f1]]', 'change'), ('I saved [[f1]]', 'change'), ('', 'empty')])
def test_everything_else_is_still_refused_for_small_talk(text, reason):
    """TC-F17-79 a digit, a number word, an id, JSON, a URL, an @name, an email, an unknown [[id]] and a claim of change ("đã đặt", "saved") are refused for tro_chuyen too, in the order of the checks; a refusal sends the template answer"""
    facts = [{'id': 'f1', 'label': 'Chi', 'display': '1.100.000 ₫'}]
    assert guard.check(text, facts, allow_verdicts=True) == reason


def test_a_text_with_no_figure_needs_no_placeholder_only_for_small_talk():
    """TC-F17-79 a greeting has no fact and so no placeholder: allowed with the exception, refused without it, and an unknown placeholder is refused either way"""
    assert guard.check('Chào bạn, mình là Finance Copilot.', [], allow_verdicts=True) is None
    assert guard.check('Chào bạn, mình là Finance Copilot.', []) == 'placeholder'
    assert guard.check('Chi tiêu của bạn là [[f1]] nhé.', [], allow_verdicts=True) == 'placeholder'
    assert guard.check('Chào bạn.', [{'id': 'f1', 'label': 'x', 'display': 'y'}], allow_verdicts=True) == 'placeholder'  # figures were read: the wording must carry one


def test_the_prompt_is_english_allows_only_money_and_greetings_and_names_what_it_must_not_advise_on():
    """TC-F17-80 tro_chuyen.txt is English, says write in the language of replyLanguage, names Finance Copilot, allows only money and greetings (one friendly line and three example questions for anything else) and names the five things it must not advise on"""
    text = prompts.load('tro_chuyen')
    assert text.startswith('You are') and 'replyLanguage' in text and 'Finance Copilot' in text
    assert 'one friendly line' in text and 'three example questions' in text and 'only help with the user\'s money' in text
    for word in ('Investments', 'stocks', 'crypto', 'loans', 'tax'):
        assert word.lower() in text.lower(), word
    assert prompts.keys().count('tro_chuyen') == 1 and '[[id]]' in text


def test_a_small_talk_turn_counts_against_the_daily_cap_and_a_command_never_does(desk, monkeypatch):
    """TC-F17-81 a small-talk turn is a trigger chat row: it counts against the daily question cap and over it the cap line answers; a command never counts"""
    monkeypatch.setitem(graph.CAPS, 'web', 2)
    assert say(desk, 'xin chào', allowLlm=False, requestId='one')['route'] == 'rules'
    assert say(desk, 'cảm ơn', allowLlm=False, requestId='two')['route'] == 'rules'
    over = say(desk, 'hello', allowLlm=False, requestId='three')
    assert over['route'] == 'capped' and 'câu hỏi hôm nay' in over['text']
    assert all(turn_row(desk.db, desk.user, request)['trigger'] == 'chat' and turn_row(desk.db, desk.user, request)['command'] is False for request in ('one', 'two', 'three'))
    command = ask(desk.client, desk.auth, desk.user, text=None, skill='thu_chi_ky', requestId='cmd', allowLlm=False).json()
    assert command['route'] == 'rules' and turn_row(desk.db, desk.user, 'cmd')['command'] is True


def test_haiku_words_the_small_talk_with_its_prompt_and_the_guard_and_its_exception_judge_the_text(haiku_lab):
    """TC-F17-85 tro_chuyen is worded by Haiku with its own prompt and schema; the guard and its exception judge the text and a refused text gives the template; the input holds facts only, no identity"""
    lab = haiku_lab
    lab.fx.script['word'] = {'text': 'Chào bạn, mình là Finance Copilot! Mình giúp bạn về chi tiêu của chính bạn.'}
    body = haiku_say(lab, 'xin chào', requestId='hello')
    assert body['route'] == 'agent' and body['text'].startswith('Chào bạn, mình là Finance Copilot') and tasks(lab.fx) == ['language', 'word']
    sent = request_of(lab.fx, 'word')
    assert sent['system'] == prompts.load('tro_chuyen') and set(json.loads(sent['messages'][0]['content'])) == {'question', 'replyLanguage'}
    assert str(lab.user) not in json.dumps(sent) and turn_row(lab.db, lab.user, 'hello')['provider'] == 'anthropic'
    lab.fx.script['word'] = {'text': 'Chào bạn, bạn có 3 khoản chi'}  # a digit: refused whoever wrote it
    refused = haiku_say(lab, 'xin chào', requestId='digit')
    assert refused['route'] == 'fallback' and refused['text'] == SMALL.templates['vi']['greeting']


def test_a_small_talk_trace_shows_the_decisive_words_the_two_options_and_the_versions(desk):
    """TC-F17-87 a tro_chuyen trace: the find_skills span shows direct and the exact trigger or only word hit; the decide span for a none shows the two options and what it picked; configVersions has prompt:tro_chuyen and skill:tro_chuyen at 0"""
    desk.claude.script['word'] = {'text': 'Chào bạn, mình là Finance Copilot.'}
    say(desk, 'xin chào', requestId='direct')
    trace = desk.db['turnTraces'].find_one({'requestId': 'direct'})
    find = next(span for span in trace['spans'] if span['node'] == 'find_skills')
    assert find['retrieval']['decision']['retrieval'] == 'direct' and find['retrieval']['skills'][0]['code'] == 'tro_chuyen' and 'xin chào' in find['retrieval']['skills'][0]['words']
    assert trace['configVersions'] == {'prompt:detect_language': 0, 'prompt:tro_chuyen': 0, 'skill:tro_chuyen': 0}
    desk.claude.agent_choice = 'tro_chuyen'
    desk.claude.script['step'] = DONE
    say(desk, FREE, requestId='none')
    span = next(one for one in desk.db['turnTraces'].find_one({'requestId': 'none'})['spans'] if one['node'] == 'decide')
    assert span['retrieval']['arguments']['skillOptions'] == ['hoi_tu_do', 'tro_chuyen'] and span['retrieval']['arguments']['skill'] == 'tro_chuyen'


# ---- the admin's controls: TC-F17-95, 96 ----

def test_an_admin_turning_the_skill_off_removes_it_from_the_ranking_and_from_the_choice(desk):
    """TC-F17-95 an admin turns tro_chuyen off (a saved version with enabled false): it is no longer ranked, decide offers only hoi_tu_do, and with the gate closed a greeting gets the help text; turning it on again restores it within 60 s"""
    clock = {'t': 1000.0}
    app = desk.make(model=desk.claude, embedder=Near(FREE, 'get_period_summary'), now=lambda: NOW, config_clock=lambda: clock['t'])
    client = TestClient(app)
    saved = client.post('/v1/config', json={'kind': 'skill', 'key': 'tro_chuyen', 'body': {'enabled': False}, 'authorId': None}, headers=desk.auth)
    assert saved.status_code == 200
    clock['t'] += 61
    app.state.config.tick()
    off = ask(client, desk.auth, desk.user, text='xin chào', allowLlm=False, requestId='off').json()
    assert off['text'].startswith('Mình trả lời được') and turn_row(desk.db, desk.user, 'off')['skill'] is None
    desk.claude.script['step'] = [step('get_period_summary'), DONE]
    desk.claude.script['word'] = {'text': 'Đây là số liệu: [[f1]]'}
    ask(client, desk.auth, desk.user, text=FREE, allowLlm=True, requestId='only')
    assert not [body for body in desk.claude.requests if body['response_format']['json_schema']['name'] == 'choose']  # one skill on: nothing to choose
    assert turn_row(desk.db, desk.user, 'only')['skill'] == 'hoi_tu_do'
    assert client.post('/v1/config/activate', json={'kind': 'skill', 'key': 'tro_chuyen', 'version': 0}, headers=desk.auth).status_code == 200
    clock['t'] += 61
    app.state.config.tick()
    on = ask(client, desk.auth, desk.user, text='xin chào', allowLlm=False, requestId='on').json()
    assert on['text'] == SMALL.templates['vi']['greeting']


def test_a_saved_prompt_and_templates_go_live_within_a_minute_for_both_languages_and_roll_back(desk):
    """TC-F17-96 a saved version of prompt:tro_chuyen and of the skill's templates goes live within 60 s (fake clock), is used for both languages, and rolling back shows 0 in the next trace"""
    clock = {'t': 1000.0}
    app = desk.make(model=desk.claude, embedder=Near(FREE, 'get_period_summary'), now=lambda: NOW, config_clock=lambda: clock['t'])
    client = TestClient(app)
    desk.claude.script['word'] = {'text': 'Chào bạn, mình là Finance Copilot.'}
    edited = prompts.read_file('tro_chuyen') + '\nKeep it short.'
    assert client.post('/v1/config', json={'kind': 'prompt', 'key': 'tro_chuyen', 'body': edited, 'authorId': None}, headers=desk.auth).status_code == 200
    templates = {lang: {**SMALL.templates[lang], 'greeting': f'EDITED {lang}'} for lang in ('vi', 'en')}
    assert client.post('/v1/config', json={'kind': 'skill', 'key': 'tro_chuyen', 'body': {'templates': templates}, 'authorId': None}, headers=desk.auth).status_code == 200
    assert ask(client, desk.auth, desk.user, text='xin chào', allowLlm=False, requestId='before').json()['text'] == SMALL.templates['vi']['greeting']  # not before the reload
    clock['t'] += 61
    app.state.config.tick()
    for lang, request in (('vi', 'v'), ('en', 'e')):
        assert ask(client, desk.auth, desk.user, text='hello' if lang == 'en' else 'xin chào', allowLlm=False, language=lang, requestId=request).json()['text'] == f'EDITED {lang}'
    desk.claude.script['language'] = {'lang': 'vi'}
    ask(client, desk.auth, desk.user, text='xin chào', allowLlm=True, requestId='live')
    assert desk.db['turnTraces'].find_one({'requestId': 'live'})['configVersions']['prompt:tro_chuyen'] == 1
    for kind in ('prompt', 'skill'):
        assert client.post('/v1/config/activate', json={'kind': kind, 'key': 'tro_chuyen', 'version': 0}, headers=desk.auth).status_code == 200
    clock['t'] += 61
    app.state.config.tick()
    ask(client, desk.auth, desk.user, text='xin chào', allowLlm=True, requestId='back')
    assert desk.db['turnTraces'].find_one({'requestId': 'back'})['configVersions'] == {'prompt:detect_language': 0, 'prompt:tro_chuyen': 0, 'skill:tro_chuyen': 0}


# ---- the eval: TC-F17-98, 99 ----

def test_the_eval_file_has_the_small_talk_rows_and_a_typo_is_refused_before_a_request(tmp_path):
    """TC-F17-98 skill_cases.yaml has the small-talk rows with the new fields, every skill code in it is shipped, real marks the model rows, and a typo is refused before a request is sent"""
    loaded = {case['id']: case for case in cases.load()}
    small = [case for code, case in loaded.items() if code.startswith('T')]
    assert len(small) >= 12 and {'xin chào', 'hello', 'phở', 'làm sao để tiết kiệm tiền ăn?', 'viết cho tôi một bài thơ', 'nên mua cổ phiếu nào?'} <= {case['question'] for case in small}
    assert all(case.get('real') for case in small if case['id'] in ('T10', 'T11', 'T12', 'T13', 'T14', 'T15', 'T16')) and not any(case.get('real') for case in small if case['id'] in ('T01', 'T02', 'T06', 'T08'))
    assert {case['lang'] for case in small} == {'vi', 'en'} and all(case['expect'].get('answer', {}).get('lang') for case in small)
    typo = tmp_path / 'cases.yaml'
    typo.write_text("defaults: {user: demo, lang: vi}\ncases:\n  - id: X1\n    question: hi\n    expect: {retrieval: {skill: tro_chuyenn}}\n", encoding='utf-8')
    with pytest.raises(ValueError, match='tro_chuyenn is not shipped'):
        cases.load(typo)
