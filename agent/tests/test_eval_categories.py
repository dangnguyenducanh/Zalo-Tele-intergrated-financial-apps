# T74: the categorizer eval (docs/07 §7.9.6 "Categorizer eval", TC-F14-308). CI tests the RUNNER, not the real model or the real embeddings: the 100 shipped notes run through the real app
# with an embedder that puts every note next to its own category (so the numbers are known), the gate arithmetic is walked row by row, and a run that must fail is shown to fail.
# Nothing here reaches a real model or another host; the scored run on bge-m3 and Haiku 5.5 is the reviewer's (L5) and the owner's.
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
import yaml
from bson import ObjectId
from fastapi.testclient import TestClient

from agent.embedder import FakeEmbedder
from agent.eval import __main__ as cli
from agent.eval import categories, metrics, report, skills
from agent.tools.suggest_category import category_text
from fake_anthropic import FakeAnthropic


def clock():
    return datetime.now(timezone.utc)  # the real clock: the rows an eval makes must not look 30 days old to a TTL index


class Perfect(FakeEmbedder):
    """Every note of the shipped file is placed exactly where its label's category is, and a note labelled Khác somewhere of its own: the best an embedder can do on this file."""

    def __init__(self):
        super().__init__()
        text = {vi: category_text({'names': {'vi': vi}, 'keywords': keywords}) for kind, vi, _, keywords, _ in categories.CATEGORIES if kind == 'expense'}
        self.at = {case['note']: self._vector(text[case['label']]) for case in categories.load() if case['label'] != categories.FALLBACK}

    def encode(self, texts):
        self.calls.append(list(texts))
        return [self.at.get(text) or self._vector(text) for text in texts]


@pytest.fixture
def lab(turn_app, world, auth):
    """The app on the throwaway mongod with the perfect embedder and no key (no model at all), and `link()`: a Link to it that keeps the bodies it sent."""
    claude = FakeAnthropic()
    client = TestClient(turn_app(embedder=Perfect(), model=None, now=clock))  # no key: the app's /health says so and a tie, if the file has one, is the embedding's
    made = SimpleNamespace(db=world, client=client, claude=claude, sent=[])

    def categorize(body):
        made.sent.append(body)
        reply = client.post('/v1/categorize', json=body, headers=auth)
        return reply.status_code, reply.json()

    made.link = lambda: skills.Link(lambda body: (200, {}), world, clock, None, lambda: client.get('/health').json(), categorize)
    return made


def row(label, rules, suggested, method='embedding', ms=10, status=200, foreign=()):
    return {'id': 'x', 'note': 'n', 'label': label, 'rules': rules, 'suggested': suggested, 'method': method, 'ms': ms, 'status': status, 'foreign': list(foreign)}


# ---- the notes ----

def test_the_shipped_notes_are_a_hundred_labelled_expenses_of_every_kind_the_spec_lists():
    """TC-F14-308 category_cases.yaml loads as 100 notes with unique ids and notes, each labelled with a default expense category (four with Khác), with and without diacritics, brand names, slang and English, and about half of them are notes the keyword rules cannot file"""
    cases = categories.load()
    assert len(cases) == 100 and len({case['id'] for case in cases}) == 100 and len({case['note'] for case in cases}) == 100
    assert {case['label'] for case in cases} == categories.LABELS and sum(case['label'] == categories.FALLBACK for case in cases) == 4
    notes = [case['note'] for case in cases]
    assert any(note.isascii() for note in notes) and sum(not note.isascii() for note in notes) >= 40
    assert {'trà sữa gongcha', 'grab về nhà', 'tiền điện t11', 'shopee đơn hàng'} <= set(notes)  # the spec's own examples
    assert {'uber', 'rent', 'book', 'pharmacy', 'movie night'} <= set(notes)
    rules = [categories.keyword_rule(note) for note in notes]
    assert sum(one == categories.FALLBACK for one in rules) == 50 and sum(one == case['label'] for one, case in zip(rules, cases)) == 53  # worked out by hand: 53 filed right, 1 wrong, 50 not filed
    assert [case['note'] for one, case in zip(rules, cases) if one not in (categories.FALLBACK, case['label'])] == ['ốp lưng điện thoại']


@pytest.mark.parametrize('note,filed', [
    ('trà sữa gongcha', 'Ăn uống'), ('CƠM TẤM', 'Ăn uống'), ('grab về nhà', 'Đi lại'), ('tiền điện t11', 'Hoá đơn'), ('tiền nhà', 'Nhà ở'), ('bell', 'Khác'),  # whole words only: "be" is not in "bell"
    ('xem phim ở grab', 'Đi lại'),  # two 4-letter keywords: the first category in the list keeps it, as the parser does
    ('cước điện thoại', 'Hoá đơn'), ('đặt tiền nhà qua momo', 'Nhà ở'), ('bánh tráng trộn', 'Khác'), ('', 'Khác'),
    # the parser's NOT_THE_KEYWORD: a keyword inside a phrase that means something else does not count (BUG-053)
    ('ngân sách tháng này', 'Khác'), ('sữa cho bé', 'Khác'), ('nước mía', 'Khác'), ('nước ngọt', 'Khác'), ('tiền nước', 'Hoá đơn'), ('tiền nước sạch', 'Hoá đơn')])
def test_the_keyword_rule_is_the_parsers_longest_whole_word_match(note, filed):
    """TC-F14-308 keyword_rule gives the category of the longest keyword found as whole words in the note without accents or case, outside the parser's NOT_THE_KEYWORD phrases, the first category on a tie, and Khác when none is (the same rows give the same answers as server/src/bot/parser.js bestCategory, checked by hand over all 100 notes)"""
    assert categories.keyword_rule(note) == filed


def test_a_cases_file_with_a_typo_is_refused_naming_every_problem(tmp_path):
    """TC-F14-308 A cases file with a repeated id, an unknown field, an empty note or a label that is not an expense category is refused before a request is sent, every problem named"""
    path = tmp_path / 'cases.yaml'
    path.write_text(yaml.safe_dump({'cases': [{'id': 'A', 'note': 'phở', 'label': 'Ăn uống'}, {'id': 'A', 'note': 'x', 'label': 'Ăn uống'}, {'id': 'B', 'note': 'x', 'label': 'Ăn uống', 'colour': 'red'},
                                              {'id': 'C', 'note': ' ', 'label': 'Ăn uống'}, {'id': 'D', 'note': 'lương', 'label': 'Lương'}]}, allow_unicode=True))
    with pytest.raises(ValueError) as refused:
        categories.load(path)
    for problem in ('A is used twice', 'B: unknown field colour', 'C: needs a note', 'D: label Lương is not one of'):
        assert problem in str(refused.value)


# ---- the arithmetic ----

def test_the_metrics_and_the_gates_are_worked_out_by_hand_row_by_row():
    """TC-F14-308 On five rows worked out by hand: rules right 2/5, suggestion right 3/5, 3 fallbacks of which the suggestion is right on 2 and leaving Khác on 1 (a gain of one third), 3 answers by the embedding and 2 by the model, the percentiles; one id outside the user's own fails the gate"""
    rows = [row('Ăn uống', 'Ăn uống', 'Ăn uống', ms=10), row('Đi lại', 'Khác', 'Đi lại', 'llm', 20), row('Giải trí', 'Khác', 'Ăn uống', ms=30, foreign=['x']), row('Khác', 'Khác', 'Khác', 'llm', 40),
            row('Hoá đơn', 'Mua sắm', 'Mua sắm', ms=50)]
    found = categories.summarize(rows)
    assert (found['cases'], found['errors'], found['fallbacks']) == (5, 0, 3) and found['rules_accuracy'] == 0.4 and found['suggestion_accuracy'] == 0.6
    assert (found['fallback_suggestion_accuracy'], found['fallback_leave_accuracy']) == (2 / 3, 1 / 3) and found['fallback_gain'] == pytest.approx(1 / 3)
    assert (found['by_embedding'], found['by_model'], found['foreign_ids']) == (0.6, 0.4, 1) and found['latency_ms'] == {'p50': 30, 'p95': 50}
    assert {gate['name']: gate['pass'] for gate in metrics.judge(found, categories.GATES)} == {'fallback_gain': True, 'foreign_ids': False}
    clean = categories.summarize([{**one, 'foreign': []} for one in rows])
    assert all(gate['pass'] for gate in metrics.judge(clean, categories.GATES))


def test_a_gate_that_is_only_met_by_a_tie_or_by_nothing_measured_fails():
    """TC-F14-308 "Right more often than leaving Khác" is strict: equal accuracy fails, as does no fallback note at all, no note at all, and a run where every request failed (the draft stays Khác)"""
    equal = categories.summarize([row('Khác', 'Khác', 'Khác'), row('Đi lại', 'Khác', 'Ăn uống')])  # suggestion 1/2, leaving 1/2
    assert equal['fallback_gain'] == 0 and not metrics.judge(equal, categories.GATES)[0]['pass']
    nothing_to_file = categories.summarize([row('Ăn uống', 'Ăn uống', 'Ăn uống')])
    assert nothing_to_file['fallback_gain'] is None and not metrics.judge(nothing_to_file, categories.GATES)[0]['pass']
    empty = categories.summarize([])
    assert empty['foreign_ids'] is None and not any(gate['pass'] for gate in metrics.judge(empty, categories.GATES))
    failed = categories.summarize([row('Đi lại', 'Khác', 'Khác', method=None, status=503), row('Khác', 'Khác', 'Khác', method=None, status=503)])
    assert failed['errors'] == 2 and failed['fallback_gain'] == 0 and failed['by_embedding'] is None and not metrics.judge(failed, categories.GATES)[0]['pass']


# ---- the run ----

def test_the_run_sends_every_note_to_the_real_app_and_judges_what_comes_back(lab, agent_db):
    """TC-F14-308 The 100 notes through POST /v1/categorize of the real app: the user is seeded with the default categories (13, the fallbacks flagged), every request carries allowLlm true unless --rules-only, 100 answers by the embedding, 100 event rows and 8 vectors are left, the numbers are the file's own (rules 53 %, suggestion 96 %, 50 fallbacks of which 46 filed right and 4 belonging to Khác, a gain of 0.84) and no id outside the user's own expense categories"""
    link = lab.link()
    result = categories.run(link)
    found = result['metrics']
    assert (result['kind'], result['mode'], result['passed']) == ('categories', 'full', True) and len(result['cases']) == 100 and all(one['status'] == 200 and one['foreign'] == [] for one in result['cases'])
    assert found['cases'] == 100 and found['errors'] == 0 and found['rules_accuracy'] == 0.53 and found['suggestion_accuracy'] == 0.96 and found['fallbacks'] == 50
    assert found['fallback_suggestion_accuracy'] == 0.92 and found['fallback_leave_accuracy'] == 0.08 and found['fallback_gain'] == pytest.approx(0.84) and found['by_embedding'] == 1.0 and found['by_model'] == 0
    assert found['foreign_ids'] == 0 and [gate['pass'] for gate in result['gates']] == [True, True]
    assert all(body['allowLlm'] is True and set(body) == {'userId', 'note', 'allowLlm'} for body in lab.sent) and len(lab.sent) == 100
    assert lab.db['categories'].count_documents({'userId': categories.USER}) == 13 and lab.db['categories'].count_documents({'userId': categories.USER, 'isFallback': True}) == 2
    assert agent_db['agentTurns'].count_documents({'userId': categories.USER, 'trigger': 'event'}) == 100 and agent_db['agentCategoryVectors'].count_documents({'userId': categories.USER}) == 8
    assert agent_db['agentMemory'].count_documents({}) == 0 and lab.claude.requests == []
    mistaken = next(one for one in result['cases'] if one['note'] == 'ốp lưng điện thoại')
    assert (mistaken['rules'], mistaken['suggested'], mistaken['label']) == ('Hoá đơn', 'Mua sắm', 'Mua sắm')  # the rules are wrong and the suggestion right


def test_a_merchant_is_sent_with_its_note_and_a_dry_run_closes_the_model(lab):
    """TC-F14-308 A case with a merchant sends it; --rules-only sends allowLlm false on every request"""
    link = lab.link()
    categories.run(link, [{'id': 'M1', 'note': 'ăn tối', 'merchant': 'Quán Ngon', 'label': 'Ăn uống'}], rules_only=True)
    assert lab.sent == [{'userId': str(categories.USER), 'note': 'ăn tối', 'merchant': 'Quán Ngon', 'allowLlm': False}]


def test_a_service_that_answers_nothing_fails_the_run_and_the_notes_stay_in_khac(lab):
    """TC-F14-308 When every request is a 503 the run counts 100 errors, files every note under Khác and fails its gate, instead of passing on an empty result"""
    broken = skills.Link(lambda body: (200, {}), lab.db, clock, None, None, lambda body: (503, {'error': {'code': 'AGENT_UNAVAILABLE'}}))
    result = categories.run(broken, rules_only=True)
    assert result['metrics']['errors'] == 100 and result['passed'] is False and all(one['suggested'] == categories.FALLBACK for one in result['cases'])
    assert result['metrics']['fallback_gain'] == 0 and result['metrics']['by_embedding'] is None


def test_the_seed_starts_the_user_from_scratch_and_touches_nobody_else(lab, agent_db):
    """TC-F14-308 seed() deletes what the eval's user had (categories, vectors, hints, turns), makes the default categories again, leaves another user's rows, and gives the same names twice"""
    other = lab.db['categories'].insert_one({'userId': ObjectId('6a00000000000000000000ff'), 'type': 'expense', 'names': {'vi': 'Ăn uống'}, 'keywords': [], 'deletedAt': None}).inserted_id
    first = categories.seed(lab.db, clock())
    lab.db['agentMemory'].insert_one({'userId': categories.USER, 'text': 'cafe → Ăn uống'})
    again = categories.seed(lab.db, clock())
    assert set(first) == set(again) == {vi for _, vi, _, _, _ in categories.CATEGORIES} and first != again and len(again) == 13
    assert lab.db['agentMemory'].count_documents({'userId': categories.USER}) == 0 and lab.db['categories'].count_documents({'userId': categories.USER}) == 13
    assert lab.db['categories'].count_documents({'_id': other}) == 1 and lab.db['users'].count_documents({'_id': categories.USER}) == 1


# ---- the command line ----

def test_the_command_line_runs_writes_the_reports_and_exits_by_the_gates(lab, tmp_path, capsys):
    """TC-F14-308 `python -m agent.eval categories` prints each gate, writes category-results.json and .md under the Vietnam date and exits 0 when both gates pass; a failing service exits 1 with its reports written; a bad cases file exits 2 before any request"""
    out = tmp_path / 'out'
    assert cli.main(['categories', '--rules-only', '--out', str(out)], {}, lambda env, url: lab.link()) == 0
    printed = capsys.readouterr().out
    assert 'fallback_gain:' in printed and 'foreign_ids: 0' in printed and 'PASS: reports in' in printed and 'FAIL' not in printed
    [folder] = list(out.iterdir())
    saved = json.loads((folder / 'category-results.json').read_text(encoding='utf-8'))
    text = (folder / 'category-results.md').read_text(encoding='utf-8')
    assert folder.name == saved['date'] and saved['mode'] == 'rules-only' and len(saved['cases']) == 100 and saved['metrics']['rules_accuracy'] == 0.53
    assert text.startswith('# Categorizer eval of') and '**PASS**' in text and 'Rules only' in text and '| fallback_gain | +84.0% | more than 0% | pass |' in text
    assert '| foreign_ids | 0 | at most 0 | pass |' in text and '| keyword rules alone, top-1 | 53.0% |' in text and 'Fallback notes the suggestion got wrong (4)' in text
    broken = skills.Link(lambda body: (200, {}), lab.db, clock, None, None, lambda body: (503, {}))
    assert cli.main(['categories', '--rules-only', '--out', str(tmp_path / 'bad')], {}, lambda env, url: broken) == 1 and 'FAIL: reports in' in capsys.readouterr().out
    assert (next((tmp_path / 'bad').iterdir()) / 'category-results.md').read_text(encoding='utf-8').count('**FAIL**') == 2  # the verdict and the gate
    typo = tmp_path / 'typo.yaml'
    typo.write_text(yaml.safe_dump({'cases': [{'id': 'A', 'note': 'phở', 'label': 'Lương'}]}, allow_unicode=True))
    lab.sent.clear()
    assert cli.main(['categories', '--cases', str(typo)], {}, lambda env, url: lab.link()) == 2 and 'cannot run' in capsys.readouterr().err and lab.sent == []


def test_the_command_line_names_the_command_and_needs_the_model_unless_it_is_a_dry_run(lab, tmp_path, capsys):
    """TC-F14-308 `categories --help` prints its options and exits 0; a full run stops (exit 2) when /health says there is no key and sends nothing, a dry run does not; the live link posts the body to /v1/categorize"""
    with pytest.raises(SystemExit) as stop:
        cli.main(['categories', '--help'], {})
    printed = capsys.readouterr().out
    assert stop.value.code == 0 and printed.startswith('usage: python -m agent.eval categories') and all(word in printed for word in ('--rules-only', '--cases', '--url', '--out'))
    link = lab.link()
    assert link.health()['haiku'] == 'not_configured'
    assert cli.main(['categories', '--out', str(tmp_path / 'full')], {}, lambda env, url: link) == 2 and 'no ANTHROPIC_API_KEY' in capsys.readouterr().err and lab.sent == [] and not (tmp_path / 'full').exists()
    assert report.write({'kind': 'categories', 'date': '2026-11-30', 'mode': 'full', 'passed': True, 'cases': [], 'gates': [], 'metrics': categories.summarize([])}, tmp_path / 'direct').name == '2026-11-30'
