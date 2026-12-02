# T84: routing scores and model choices in the trace (docs/02 §2.13.2, docs/04 §4.11, docs/09 Part 4.2, docs/07 §7.11.2 TC-F16-23…30).
# `routing.ranking` returns, for every enabled skill that scored, what the fusion worked out (cosine, words, fused score, rank, why not chosen) and the decision with its reason;
# `routing.rank` keeps its two-value answer, so every decision of §7.9.2 is unchanged. find_skills, recall_memory and the nodes where the model chooses put what they looked at
# into their span's `retrieval`. The embedder is the fake one and the model the real ChatModel on fake_vllm.
import math
import os
from dataclasses import replace
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agent import routing
from agent.embedder import FakeEmbedder
from agent.skills import load_skills
from agent.tools import default_registry
from fake_vllm import MODEL, FakeVllm
from test_agent_mode import DONE, FREE, Near, step
from test_categorizer import KEYWORDS, Placed, make_categories, placed_at, text_of
from test_proposals import QUESTION as PROPOSAL, propose
from test_routing import CODES, DIMENSIONS, SKILLS, VECTORS, at_cosine, rank, unit
from turn_helpers import NOW, ask, make_user, seed_stats, seed_wallets

PICK = {'skill': 'so_du_vi', 'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}
CHOOSE = 'số dư tháng này tiêu bao nhiêu'  # so_du_vi by "số dư", thu_chi_ky by "tiêu" and "bao nhiêu": two skills fit, none decides
FIELDS = {'code', 'label', 'cosine', 'cosineRank', 'words', 'decisive', 'wordRank', 'score', 'rank', 'selected', 'why'}


def ranking(text, entities=(), skills=SKILLS, vectors=VECTORS, query=None, **options):
    entities = [{'kind': kind, 'id': 'x', 'name': kind} for kind in entities]
    return routing.ranking(text, entities, skills, vectors, query if query is not None else unit(DIMENSIONS - 1), **options)


def scores_of(row, node='find_skills'):
    return next(span for span in row['spans'] if span['node'] == node)['retrieval']


# ---- TC-F16-23, 24, 25, 26: routing.ranking ----

def test_every_enabled_skill_that_scored_has_its_cosine_words_fused_score_rank_and_the_reason():
    """TC-F16-23 routing.ranking returns, for every enabled skill that scored, code, label, cosine, cosineRank, words, decisive, wordRank, score, rank, selected and why"""
    result = ranking('hôm nay tiêu bao nhiêu', query=VECTORS['thu_chi_ky'])
    assert result.retrieval == 'direct' and len(result.skills) == len(SKILLS)  # the vectors are all there: every skill is in the semantic list, so every one scored
    first, second = result.skills[0], result.skills[1]
    assert all(set(one) == FIELDS for one in result.skills)
    assert (first['code'], first['label'], first['rank'], first['selected'], first['score'], first['cosine'], first['cosineRank'], first['why']) == ('thu_chi_ky', SKILLS['thu_chi_ky'].label_vi, 1, True, 1.0, 1.0, 1, None)
    assert first['words'] and all(isinstance(word, str) for word in first['words']) and first['wordRank'] == 1 and first['decisive'] is False  # the triggers that matched, in the question
    assert second['rank'] == 2 and second['selected'] is False and second['why'] and second['wordRank'] is None and second['words'] == []
    assert [one['rank'] for one in result.skills] == list(range(1, len(SKILLS) + 1)) and [one['score'] for one in result.skills] == sorted((one['score'] for one in result.skills), reverse=True)
    assert all(0 <= one['score'] <= 1 and (one['cosine'] is None or -1 <= one['cosine'] <= 1) for one in result.skills)
    assert sorted(one['cosineRank'] for one in result.skills) == list(range(1, len(SKILLS) + 1))
    assert ranking('hôm nay tiêu bao nhiêu', query=VECTORS['thu_chi_ky'], language='en').skills[0]['label'] == SKILLS['thu_chi_ky'].label_en


def test_without_a_vector_only_the_skills_the_words_matched_scored_and_their_cosine_is_none():
    """TC-F16-23 With no query vector (the embedder failed) only a skill with a word match scored, and its cosine and cosine rank are None"""
    result = routing.ranking('hôm nay tiêu bao nhiêu', [], SKILLS, VECTORS, None)
    assert result.retrieval == 'direct' and [one['code'] for one in result.skills][0] == 'thu_chi_ky'
    assert all(one['cosine'] is None and one['cosineRank'] is None and one['words'] for one in result.skills)
    assert routing.ranking('xin chào bạn', [], SKILLS, VECTORS, None).skills == []  # nothing scored: nothing to show


def test_a_skill_that_was_not_chosen_says_why_and_a_disabled_one_has_no_row_and_no_reason():
    """TC-F16-24 A skill that was not chosen has a why: "gap to #1 below 0.15" or "below the threshold"; a disabled skill is not ranked, so it has no row and no reason"""
    second_best = [a + b / 2 for a, b in zip(VECTORS['thu_chi_ky'], VECTORS['so_du_vi'])]
    close = ranking('số dư tháng này tiêu bao nhiêu', query=second_best)
    assert close.retrieval == 'choose'
    by_code = {one['code']: one for one in close.skills}
    assert by_code['thu_chi_ky']['rank'] == 1 and by_code['so_du_vi']['rank'] == 2 and by_code['so_du_vi']['why'] == 'gap to #1 below 0.15'
    assert not any(one['selected'] for one in close.skills)  # a choose has no winner yet: the model or an ask-back picks
    assert by_code['thu_chi_ky']['why'] == 'no clear winner'  # the first of a choose is not chosen either
    assert (by_code['chi_theo_danh_muc']['rank'], by_code['chi_theo_danh_muc']['why']) == (3, 'below the threshold')  # in the top 3 the model is offered, but no word and a cosine of 0 for it
    assert {one['why'] for one in close.skills[3:]} == {'below the threshold'}
    weak = ranking('xin chào bạn', query=at_cosine(0, routing.MIN_COSINE - 0.2))  # no word, a vector far from every skill: nothing is near, nothing is chosen
    assert weak.retrieval == 'none' and all(one['why'] == 'below the threshold' for one in weak.skills) and weak.skills
    only = {code: skill for code, skill in SKILLS.items() if code != 'thu_chi_ky'}
    gone = ranking('hôm nay tiêu bao nhiêu', skills=only, vectors={code: VECTORS[code] for code in only}, query=VECTORS['thu_chi_ky'])
    assert 'thu_chi_ky' not in [one['code'] for one in gone.skills]  # it was not passed in (find_skills passes the enabled ones): no row, no reason
    direct = ranking('hôm nay tiêu bao nhiêu', query=VECTORS['thu_chi_ky'])
    assert direct.skills[0]['selected'] and direct.skills[0]['why'] is None
    assert all(one['why'] in ('below the threshold', 'gap to #1 at least 0.15') and not one['selected'] for one in direct.skills[1:]) and direct.skills[1]['why'] == 'below the threshold'


@pytest.mark.parametrize('text,entities,query,expected', [
    ('hôm nay tiêu bao nhiêu', (), VECTORS['thu_chi_ky'], 'gap'),
    ('số dư tháng này tiêu bao nhiêu', (), [a + b / 2 for a, b in zip(VECTORS['thu_chi_ky'], VECTORS['so_du_vi'])], 'no clear winner'),
    ('ăn uống còn bao nhiêu', ('category',), None, 'decisive pair'),
    ('xin chào bạn', (), None, 'no match'),
])
def test_the_decision_keeps_its_reason(text, entities, query, expected):
    """TC-F16-26 The decision has its retrieval and the reason it was reached (gap, decisive pair, no clear winner, no match)"""
    result = ranking(text, entities, query=query)
    assert result.reason == expected and result.retrieval == ('direct' if expected in ('gap', 'decisive pair') else 'choose' if expected == 'no clear winner' else 'none')


def test_an_exact_trigger_an_anchor_and_a_single_skill_are_named_as_such():
    """TC-F16-26 The reasons exact trigger, anchor and single"""
    base = SKILLS['thu_chi_ky']
    week = replace(base, code='tong_ket_tuan', triggers=['tổng kết tuần'], pairs=[], anchored=False)
    month = replace(base, code='tong_ket_thang', triggers=['tổng kết'], pairs=[], anchored=False)
    two, vectors = {'tong_ket_tuan': week, 'tong_ket_thang': month}, {'tong_ket_tuan': unit(0), 'tong_ket_thang': unit(1)}
    assert routing.ranking('tổng kết tuần', [], two, vectors, unit(1)).reason == 'exact trigger'
    anchored = {'a': replace(base, code='a', triggers=['ngân sách'], pairs=[], anchored=True), 'b': replace(base, code='b', triggers=['bao nhiêu'], pairs=[], anchored=False)}
    assert routing.ranking('ngân sách còn bao nhiêu', [], anchored, {'a': unit(0), 'b': unit(1)}, unit(1)).reason == 'anchor'
    assert routing.ranking('số dư', [], {'so_du_vi': SKILLS['so_du_vi']}, {}, None).reason == 'exact trigger'
    only = routing.ranking('số dư bao nhiêu', [], {'so_du_vi': SKILLS['so_du_vi']}, {}, None)
    assert (only.retrieval, only.reason) == ('direct', 'single')


@pytest.mark.parametrize('text,entities,query', [
    ('hôm nay tiêu bao nhiêu', (), VECTORS['thu_chi_ky']),
    ('số dư tháng này tiêu bao nhiêu', (), [a + b / 2 for a, b in zip(VECTORS['thu_chi_ky'], VECTORS['so_du_vi'])]),
    ('tháng này ăn uống hết bao nhiêu', ('category',), VECTORS['thu_chi_ky']),
    ('momo còn bao nhiêu', ('wallet',), VECTORS['thu_chi_ky']),
    ('momo còn bao nhiêu', (), None),
    ('xin chào bạn', (), at_cosine(0, routing.MIN_COSINE)),
    ('xin chào bạn', (), unit(DIMENSIONS - 1)),
    ('tổng kết', (), unit(1)),
    ('còn bao nhiêu', ('category',), None),
])
def test_the_extra_fields_change_no_decision_and_no_score(text, entities, query):
    """TC-F16-25 The extra fields change no decision: rank() still answers (retrieval, [{code, score}] with at most 3) and equals what ranking() decided, with the same fused score and rank (RRF k = 60)"""
    kinds = [{'kind': kind, 'id': 'x', 'name': kind} for kind in entities]
    query = query if query is not None else None
    old = routing.rank(text, kinds, SKILLS, VECTORS, query)
    new = routing.ranking(text, kinds, SKILLS, VECTORS, query)
    assert old == (new.retrieval, new.candidates) and routing.RRF_K == 60 and math.isclose(routing.BEST, 2 / 61) and routing.GAP == 0.15
    assert len(old[1]) <= 3 and all(set(one) == {'code', 'score'} for one in old[1])  # the answer rank() has always given
    assert [one['code'] for one in old[1]] == [one['code'] for one in new.skills][:len(old[1])]
    assert [one['score'] for one in old[1]] == [one['score'] for one in new.skills][:len(old[1])]  # the same fused score, to the same three places
    assert [one['rank'] for one in new.skills] == list(range(1, len(new.skills) + 1))


# ---- the nodes' spans ----

@pytest.fixture
def desk(turn_app, world, auth):
    """A user with the fixture's November and two wallets, an app whose model is the fake vLLM, and the traces as the agent's own user reads them."""
    user = make_user(world)
    made = seed_stats(world, user)
    wallets = seed_wallets(world, user)
    vllm = FakeVllm()
    vllm.script['choose'] = PICK
    return SimpleNamespace(user=user, wallets=wallets, categories=made['categories'], vllm=vllm, auth=auth, world=world, make=turn_app,
                           client=TestClient(turn_app(chat_model=vllm.chat_model())))


def trace_of(agent_db, request_id):
    return agent_db['turnTraces'].find_one({'requestId': request_id})


def test_momo_con_bao_nhieu_scores_every_skill_and_selects_so_du_vi_with_its_reason(desk, agent_db):
    """TC-F16-29 "momo còn bao nhiêu": find_skills keeps every scored skill with cosine, words and fused score; so_du_vi is selected, with its reason"""
    ask(desk.client, desk.auth, desk.user, text='momo còn bao nhiêu', requestId='momo-1')
    found = scores_of(trace_of(agent_db, 'momo-1'))
    assert found['kind'] == 'skills' and all(set(one) == FIELDS for one in found['skills'])
    chosen = [one for one in found['skills'] if one['selected']]
    assert [one['code'] for one in chosen] == ['so_du_vi'] and chosen[0]['rank'] == 1 and chosen[0]['why'] is None and chosen[0]['decisive'] is True
    assert found['decision']['retrieval'] == 'direct' and found['decision']['reason'] == 'decisive pair' and found['decision']['followed'] == 'rules answered'
    assert len(found['skills']) >= 5 and all(isinstance(one['cosine'], float) and isinstance(one['cosineRank'], int) for one in found['skills'])  # the fake embedder ran: every skill has a cosine
    assert [one['code'] for one in found['skills']][0] == 'so_du_vi' and all(one['why'] for one in found['skills'] if not one['selected'])
    assert 'thu_chi_ky' in [one['code'] for one in found['skills']] and {'embedMs', 'rankMs'} <= set(found['decision'])


def test_the_decision_has_the_time_of_the_embedding_and_of_the_ranking(desk, agent_db):
    """TC-F16-26 The decision keeps embedMs and rankMs as whole milliseconds (embedMs is null when no question was embedded)"""
    ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='ms-1')
    decision = scores_of(trace_of(agent_db, 'ms-1'))['decision']
    assert isinstance(decision['embedMs'], int) and isinstance(decision['rankMs'], int) and decision['embedMs'] >= 0 and decision['rankMs'] >= 0


def test_a_question_nothing_fits_says_agent_mode_or_help_text_and_what_followed(desk, agent_db):
    """TC-F16-26 The decision for `none`: "no match → agent mode" when the model is on, "no match → help text" when it is not, and what followed"""
    desk.vllm.script['step'] = [DONE]
    app = desk.make(chat_model=desk.vllm.chat_model(), embedder=Near(FREE, 'get_period_summary'))
    client = TestClient(app)
    ask(client, desk.auth, desk.user, text=FREE, requestId='none-model', allowLlm=True)
    on = scores_of(trace_of(agent_db, 'none-model'))['decision']
    assert (on['retrieval'], on['reason'], on['followed']) == ('none', 'no match → hoi_tu_do or tro_chuyen', 'agent mode, the model chooses')  # T90: both agent skills are on, so decide chooses between them
    one = TestClient(desk.make(chat_model=desk.vllm.chat_model(), embedder=Near(FREE, 'get_period_summary'), skills={code: skill for code, skill in load_skills(default_registry()).items() if code != 'tro_chuyen'}))
    ask(one, desk.auth, desk.user, text=FREE, requestId='none-one', allowLlm=True)  # with tro_chuyen off the only agent skill answers, as before T90
    alone = scores_of(trace_of(agent_db, 'none-one'))['decision']
    assert (alone['reason'], alone['followed']) == ('no match → agent mode', 'agent mode')
    ask(client, desk.auth, desk.user, text=FREE, requestId='none-rules', allowLlm=False)
    off = scores_of(trace_of(agent_db, 'none-rules'))['decision']
    assert (off['retrieval'], off['reason'], off['followed']) == ('none', 'no match → help text', 'help text')


def test_a_category_and_a_period_alone_and_a_change_verb_have_their_own_reasons(desk, agent_db):
    """TC-F16-26 The reasons "bare category + period" and "change verb → de_xuat_thao_tac" and what followed"""
    ask(desk.client, desk.auth, desk.user, text='ăn uống tháng này', requestId='bare-1')
    bare = scores_of(trace_of(agent_db, 'bare-1'))['decision']
    assert (bare['retrieval'], bare['reason'], bare['followed']) == ('direct', 'bare category + period', 'rules answered')
    desk.vllm.script['step'] = [propose('none', tool='answer')]
    ask(desk.client, desk.auth, desk.user, text=PROPOSAL, requestId='change-1', allowLlm=True)
    change = scores_of(trace_of(agent_db, 'change-1'))['decision']
    assert change['reason'] == 'change verb → de_xuat_thao_tac' and change['followed'] == 'proposal skill'
    ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId='choose-1', allowLlm=True)
    choose = scores_of(trace_of(agent_db, 'choose-1'))['decision']
    assert (choose['retrieval'], choose['reason'], choose['followed']) == ('choose', 'no clear winner', 'model picks, else ask-back')


def test_a_skill_that_is_turned_off_is_not_among_the_scored_skills(turn_app, world, auth, agent_db):
    """TC-F16-24 A disabled skill is not ranked, so it never appears among the scores of a new trace"""
    user = make_user(world)
    seed_stats(world, user)
    skills = load_skills(default_registry())
    skills['so_du_vi'] = replace(skills['so_du_vi'], enabled=False)
    client = TestClient(turn_app(skills=skills))
    ask(client, auth, user, text='momo còn bao nhiêu', requestId='off-1')
    codes = [one['code'] for one in scores_of(trace_of(agent_db, 'off-1'))['skills']]
    assert 'so_du_vi' not in codes and 'thu_chi_ky' in codes


# ---- TC-F16-27: recall_memory ----

def remember(world, user, text, vector, at=NOW):
    world['agentMemory'].insert_one({'userId': user, 'text': text, 'embedding': vector, 'kind': 'hint', 'createdAt': at, 'lastUsedAt': at})


def test_recall_memory_keeps_each_matched_memory_with_its_cosine_at_0_6_and_up_at_most_five(desk, agent_db):
    """TC-F16-27 recall_memory keeps each memory row it matched with its cosine (used at 0.6 and above, at most 5)"""
    question = 'tháng này thu bao nhiêu?'
    app = desk.make(embedder=Placed({question: FakeEmbedder._vector(question)}))
    base = FakeEmbedder._vector(question)
    for index, cosine in enumerate((1.0, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7)):  # seven that match: the five nearest are used
        remember(desk.world, desk.user, f'memory {index}', placed_at(base, cosine, other=f'direction {index}'))
    remember(desk.world, desk.user, 'too far', placed_at(base, 0.59, other='far away'))  # under 0.6: not matched
    ask(TestClient(app), desk.auth, desk.user, text=question, requestId='memory-1')
    found = scores_of(trace_of(agent_db, 'memory-1'), 'recall_memory')
    assert found['kind'] == 'memory' and [one['text'] for one in found['memories']] == [f'memory {n}' for n in range(5)]
    assert [round(one['cosine'], 2) for one in found['memories']] == [1.0, 0.95, 0.9, 0.85, 0.8] and all(isinstance(one['cosine'], float) for one in found['memories'])


def test_recall_memory_with_nothing_matched_says_so_and_a_command_has_no_retrieval(desk, agent_db):
    """TC-F16-27 No memory near the question: an empty list; a command (a turn that names its skill) searches nothing and records no retrieval"""
    ask(desk.client, desk.auth, desk.user, text='tháng này thu bao nhiêu?', requestId='nomem-1')
    assert scores_of(trace_of(agent_db, 'nomem-1'), 'recall_memory') == {'kind': 'memory', 'memories': []}
    ask(desk.client, desk.auth, desk.user, text=None, skill='thu_chi_ky', requestId='cmd-1')
    row = trace_of(agent_db, 'cmd-1')
    assert 'retrieval' not in next(span for span in row['spans'] if span['node'] == 'recall_memory')


# ---- TC-F16-28: the nodes where the model chooses ----

def test_decide_keeps_the_skills_it_was_offered_with_their_cosine_what_it_picked_and_the_arguments_it_filled(desk, agent_db):
    """TC-F16-28 decide (among close skills) keeps the options with their cosine, the pick and the arguments it filled"""
    ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId='dec-1', allowLlm=True)
    choice = scores_of(trace_of(agent_db, 'dec-1'), 'decide')
    assert choice['kind'] == 'choice' and choice['node'] == 'decide' and choice['picked'] == 'so_du_vi'
    assert len(choice['options']) == 3 and all(set(one) == {'id', 'label', 'cosine'} and isinstance(one['cosine'], float) for one in choice['options'])
    assert 'so_du_vi' in [one['id'] for one in choice['options']]
    assert choice['arguments'] == {'categoryIds': [], 'walletIds': [], 'period': 'unspecified'}


def test_decide_with_a_model_that_failed_keeps_the_options_and_no_pick(desk, agent_db):
    """TC-F16-28 A model that failed leaves the options and picked None"""
    desk.vllm.fail = 'timeout'
    ask(desk.client, desk.auth, desk.user, text=CHOOSE, requestId='dec-2', allowLlm=True)
    choice = scores_of(trace_of(agent_db, 'dec-2'), 'decide')
    assert choice['picked'] is None and len(choice['options']) == 3 and choice['arguments'] == {}


def test_decide_agent_keeps_the_six_tools_it_was_offered_with_their_cosine_and_each_round_s_pick(desk, agent_db):
    """TC-F16-28 decide_agent keeps the 6 closest tools with their cosine, the tool it picked and the arguments it filled, a round at a time"""
    desk.vllm.script['step'] = [step('get_period_summary'), DONE]
    client = TestClient(desk.make(chat_model=desk.vllm.chat_model(), embedder=Near(FREE, 'get_period_summary')))
    ask(client, desk.auth, desk.user, text=FREE, requestId='agent-1', allowLlm=True)
    row = trace_of(agent_db, 'agent-1')
    rounds = [span['retrieval'] for span in row['spans'] if span['node'] == 'decide']
    assert [one['node'] for one in rounds] == ['decide_agent', 'decide_agent'] and [one['picked'] for one in rounds] == ['get_period_summary', 'answer']
    assert len(rounds[0]['options']) == 6 and rounds[0]['options'][0]['id'] == 'get_period_summary' and rounds[0]['options'][0]['cosine'] == pytest.approx(1.0)
    assert all(set(one) == {'id', 'label', 'cosine'} and isinstance(one['cosine'], float) for one in rounds[0]['options'])
    assert rounds[0]['arguments']['period'] == 'this_month' and rounds[0]['arguments']['categoryIds'] == [] and rounds[1]['arguments']['period'] == 'unspecified'


def test_decide_propose_keeps_its_options_pick_and_arguments(desk, agent_db):
    """TC-F16-28 decide_propose (a change card) keeps the options it was offered, the tool it picked and what it filled for the proposal"""
    category = str(desk.categories['Đi lại'])
    desk.vllm.script['step'] = [propose('set_budget', limit=600_000, categoryIds=[category])]
    ask(desk.client, desk.auth, desk.user, text=PROPOSAL, requestId='prop-1', allowLlm=True)
    row = trace_of(agent_db, 'prop-1')
    [choice] = [span['retrieval'] for span in row['spans'] if span['node'] == 'decide']
    assert choice['node'] == 'decide_propose' and choice['picked'] == 'propose_action' and any(one['id'] == 'propose_action' for one in choice['options'])
    assert choice['arguments']['kind'] == 'set_budget' and choice['arguments']['limit'] == 600_000 and choice['arguments']['categoryIds'] == [category]


def test_llm_choose_keeps_the_categories_it_was_offered_with_their_cosine_and_its_pick(turn_app, world, auth, agent_db):
    """TC-F16-28 llm_choose (a category tie in a suggestion) keeps the categories offered with their cosine, what it picked and the arguments"""
    user = make_user(world)
    ids = make_categories(world, user)
    texts = {name: text_of(name, words) for name, words in KEYWORDS.items()}
    note = 'cafe với bạn'
    base = FakeEmbedder._vector(note)
    embedder = Placed({note: base} | {texts[name]: placed_at(base, cosine) for name, cosine in {'Ăn uống': 0.80, 'Đi lại': 0.75, 'Mua sắm': 0.30, 'Giải trí': 0.10}.items()})
    vllm = FakeVllm()
    vllm.script['category'] = {'categoryId': str(ids['Đi lại'])}
    client = TestClient(turn_app(embedder=embedder, chat_model=vllm.chat_model()))
    response = client.post('/v1/categorize', json={'userId': str(user), 'note': note, 'allowLlm': True, 'requestId': 'cat-1'}, headers=auth)
    assert response.status_code == 200 and response.json()['method'] == 'llm'
    row = trace_of(agent_db, 'cat-1')
    choice = scores_of(row, 'llm_choose')
    assert choice['kind'] == 'choice' and choice['node'] == 'llm_choose' and choice['picked'] == str(ids['Đi lại']) and choice['arguments'] == {}
    assert [(one['label'], one['cosine']) for one in choice['options']] == [('Ăn uống', 0.8), ('Đi lại', 0.75), ('Mua sắm', 0.3), ('Giải trí', 0.1)] and choice['options'][0]['id'] == str(ids['Ăn uống'])
    assert row['model'] == MODEL and row['route'] == 'model'


# ---- TC-F16-30: the real bge-m3 (the reviewer's live run on the GPU host; never part of CI) ----

@pytest.mark.skipif(not os.environ.get('GPU_HOST_LIVE'), reason='TC-F16-30 needs the real bge-m3 on the GPU host: set GPU_HOST_LIVE=1 there (docs/07 §7.11.2, the reviewer\'s live run)')
def test_live_the_same_question_with_the_real_embedder_selects_so_du_vi_and_ranks_the_cosines():
    """TC-F16-30 "momo còn bao nhiêu" with the real bge-m3: so_du_vi is selected, the cosines are between 0 and 1 and ranked; no fixed numbers asserted"""
    from agent.config import Settings
    from agent.embedder import load_embedder
    from agent.sync import skill_text

    embedder = load_embedder(Settings.from_env())
    skills = {code: skill for code, skill in load_skills(default_registry()).items() if skill.searchable}
    vectors = dict(zip(skills, embedder.encode([skill_text(skill) for skill in skills.values()])))
    wallet = [{'kind': 'wallet', 'id': 'w1', 'name': 'MoMo'}]
    result = routing.ranking('momo còn bao nhiêu', wallet, skills, vectors, embedder.encode(['momo còn bao nhiêu'])[0])
    assert [one['code'] for one in result.skills if one['selected']] == ['so_du_vi']
    assert all(0 <= one['cosine'] <= 1 for one in result.skills)
    ranked = sorted(result.skills, key=lambda one: one['cosineRank'])
    assert [one['cosine'] for one in ranked] == sorted((one['cosine'] for one in result.skills), reverse=True)
