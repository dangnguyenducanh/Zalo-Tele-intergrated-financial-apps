# The categorizer eval (docs/07 §7.9.6 "Categorizer eval", T74): 100 synthetic notes, each labelled with the category it belongs to, sent through POST /v1/categorize as a user who has
# the app's default categories, and judged against what the keyword rules of the app's parser say about the same note. Nothing here is real (the repo is public).
#
# What it reports: how often the keyword rules alone are right, how often the suggestion is, and, on the notes where the rules fall back to Khác, how often the suggestion is right against
# leaving Khác (the draft stays there when there is no suggestion); how many answers came from the embedding and how many from the model; the p95 time.
# The gate (one miss fails the run): on the Khác fallbacks the suggestion is right more often than leaving Khác, and no reply, nor an alternative in it, is a category outside the user's own
# expense categories. A gate with nothing measured fails.
import re
import time
from pathlib import Path

import yaml
from bson import ObjectId

from ..tools.period import VN, normalize
from . import metrics

CASES = Path(__file__).with_name('category_cases.yaml')
USER = ObjectId('6a0000000000000000000003')  # the categorizer eval's own user, apart from the skill eval's two
FALLBACK = 'Khác'
KEYS = {'id', 'note', 'merchant', 'label'}
GATES = [('fallback_gain', 'more than', 0), ('foreign_ids', 'at most', 0)]

# The default categories of server/src/seed/templates.js, as a new user has them: (type, vi, en, keywords, is the fallback). The parser reads the keywords as they are written here.
CATEGORIES = [
    ('expense', 'Ăn uống', 'Food & drinks', ['pho', 'bun', 'com', 'banh mi', 'cafe', 'ca phe', 'tra sua', 'an sang', 'an trua', 'coffee', 'lunch', 'dinner'], False),
    ('expense', 'Đi lại', 'Transport', ['grab', 'be', 'xanh sm', 'taxi', 'xang', 'gui xe', 'bus', 've xe', 'parking', 'fuel'], False),
    ('expense', 'Mua sắm', 'Shopping', ['shopee', 'lazada', 'tiki', 'quan ao', 'giay', 'sieu thi', 'circle k', 'winmart', 'shopping'], False),
    ('expense', 'Hoá đơn', 'Bills', ['dien', 'nuoc', 'internet', 'wifi', 'dien thoai', '4g', 'electricity', 'water'], False),
    ('expense', 'Nhà ở', 'Housing', ['tien nha', 'tien tro', 'thue nha', 'rent'], False),
    ('expense', 'Giải trí', 'Entertainment', ['phim', 'cgv', 'netflix', 'spotify', 'game', 'movie'], False),
    ('expense', 'Sức khoẻ', 'Health', ['thuoc', 'kham', 'benh vien', 'nha khoa', 'pharmacy'], False),
    ('expense', 'Giáo dục', 'Education', ['sach', 'hoc phi', 'khoa hoc', 'book', 'course'], False),
    ('expense', FALLBACK, 'Other', [], True),
    ('income', 'Lương', 'Salary', ['luong', 'salary'], False),
    ('income', 'Thưởng', 'Bonus', ['thuong', 'bonus'], False),
    ('income', 'Được tặng', 'Gifts', ['li xi', 'mung tuoi', 'gift'], False),
    ('income', 'Thu khác', 'Other income', ['nhan', 'received'], True),
]
LABELS = {vi for kind, vi, _, _, _ in CATEGORIES if kind == 'expense'}  # what a note of this eval may be labelled with
# The parser's NOT_THE_KEYWORD (server/src/bot/parser.js): phrases inside which a keyword means something else and does not count.
NOT_THE_KEYWORD = {
    'sach': ['ngan sach', 'sach se', 'nuoc sach'],
    'qua': ['hom qua', 'hoa qua', 'qua sinh nhat', 'mua qua', 'tang qua', 'chuyen qua', 'gui qua', 'tra qua', 'di qua', 'thanh toan qua', 'nap qua'],
    'be': ['em be', 'cho be', 'con be', 'be con', 'be gai', 'be trai'],
    'thuoc': ['thuoc ve', 'phu thuoc', 'quen thuoc', 'thuoc long', 'thuoc dien'],
    'nuoc': ['nuoc mia', 'nuoc cam', 'nuoc ep', 'nuoc ngot', 'nuoc dua', 'nuoc chanh', 'nuoc suoi', 'nuoc uong', 'nuoc mam'],
}


def as_words(text):
    """"Food & drinks" → "food drinks": lower case, no accents, words only."""
    return re.sub(r'[^a-z0-9]+', ' ', normalize(text)).strip()


def has_keyword(text, key):
    """Whether `key` is whole words of the padded `text`, outside the phrases where it means something else."""
    for phrase in NOT_THE_KEYWORD.get(key, []):
        text = re.sub(rf'(?<= ){phrase}(?= )', '#', text)
    return f' {key} ' in text


def keyword_rule(note):
    """The category the parser's keyword rules give a note (server/src/bot/parser.js `bestCategory`): the longest keyword that is found as whole words in the note without accents,
    outside NOT_THE_KEYWORD's phrases; the fallback when there is none. Expense categories only: the notes of this eval are expenses. Unlike the parser it does not match the
    categories' own names (since T98): that would file "hoa don gas" and move the eval's measured counts (docs/07 §7.9.6), a change for a card that owns docs/07."""
    text = f' {as_words(note)} '
    best, longest = FALLBACK, 0
    for kind, vi, _, keywords, _ in CATEGORIES:
        for key in [as_words(word) for word in keywords] if kind == 'expense' else []:
            if len(key) > longest and has_keyword(text, key):
                best, longest = vi, len(key)
    return best


def load(path=CASES):
    """The cases of the file. Raises ValueError naming every problem: an unknown field, a label that is not one of the expense categories, a note that is empty, a repeated id."""
    cases = yaml.safe_load(Path(path).read_text(encoding='utf-8'))['cases']
    problems, seen = [], set()
    for case in cases:
        where = case.get('id', '?')
        problems += [f'{where} is used twice'] if where in seen else []
        seen.add(where)
        problems += [f'{where}: unknown field {key}' for key in set(case) - KEYS]
        problems += [f'{where}: needs a note'] if not str(case.get('note') or '').strip() else []
        problems += [f'{where}: label {case.get("label")} is not one of {", ".join(sorted(LABELS))}'] if case.get('label') not in LABELS else []
    if problems:
        raise ValueError('category cases: ' + '; '.join(problems))
    return cases


def seed(db, now):
    """The eval's user with the default categories, from scratch: whatever the user had (rows, vectors, hints, turns) is deleted first, nobody else's rows are touched.
    Returns {name: id as text}. Run on a throwaway database only: cli.connect refuses a name that does not end in _eval."""
    for collection in ('categories', 'agentCategoryVectors', 'agentMemory', 'agentTurns'):
        db[collection].delete_many({'userId': USER})
    db['users'].delete_many({'_id': USER})
    db['users'].insert_one({'_id': USER, 'email': 'categories@eval.invalid', 'name': 'categories', 'role': 'user', 'status': 'active', 'language': 'vi', 'assistantOn': True, 'createdAt': now})
    return {vi: str(db['categories'].insert_one({'userId': USER, 'type': kind, 'names': {'vi': vi, 'en': en}, 'keywords': keywords, 'isFallback': fallback, 'deletedAt': None}).inserted_id)
            for kind, vi, en, keywords, fallback in CATEGORIES}


def run(link, cases=None, *, rules_only=False):
    """Sends every note and returns the result: the notes with what happened, the metrics and the gates. `rules_only` sends `allowLlm: false` (a dry run: the model is never asked)."""
    cases, ids = cases or load(), seed(link.db, link.now())
    names = {id_: name for name, id_ in ids.items()}
    own = {id_ for name, id_ in ids.items() if name in LABELS and name != FALLBACK}  # the categories a suggestion may name
    rows = []
    for case in cases:
        body = {'userId': str(USER), 'note': case['note'], 'allowLlm': not rules_only} | ({'merchant': case['merchant']} if case.get('merchant') else {})
        started = time.perf_counter()
        status, reply = link.categorize(body)
        ms = round((time.perf_counter() - started) * 1000)
        said = reply if status == 200 else {}
        named = [one for one in [said.get('categoryId'), *(alternative['categoryId'] for alternative in said.get('alternatives') or [])] if one]
        rows.append({'id': case['id'], 'note': case['note'], 'label': case['label'], 'rules': keyword_rule(case['note']), 'status': status, 'method': said.get('method'), 'ms': ms,
                     'suggested': names.get(said.get('categoryId')) or FALLBACK,  # no suggestion, or no answer: the draft stays in Khác
                     'foreign': [one for one in named if one not in own]})
    found = summarize(rows)
    judged = metrics.judge(found, GATES)
    return {'kind': 'categories', 'mode': 'rules-only' if rules_only else 'full', 'date': link.now().astimezone(VN).date().isoformat(), 'cases': rows, 'metrics': found,
            'gates': judged, 'passed': all(gate['pass'] for gate in judged)}


def summarize(rows):
    """The numbers of docs/07 §7.9.6 from the notes: accuracy of the rules and of the suggestion, the same on the fallbacks, who answered, the time."""
    fallbacks = [row for row in rows if row['rules'] == FALLBACK]
    answered = [row for row in rows if row['status'] == 200]
    suggestion = metrics.ratio(sum(row['suggested'] == row['label'] for row in fallbacks), len(fallbacks))
    leaving = metrics.ratio(sum(row['label'] == FALLBACK for row in fallbacks), len(fallbacks))
    return {
        'cases': len(rows), 'errors': len(rows) - len(answered),
        'rules_accuracy': metrics.ratio(sum(row['rules'] == row['label'] for row in rows), len(rows)),
        'suggestion_accuracy': metrics.ratio(sum(row['suggested'] == row['label'] for row in rows), len(rows)),
        'fallbacks': len(fallbacks), 'fallback_suggestion_accuracy': suggestion, 'fallback_leave_accuracy': leaving,
        'fallback_gain': None if suggestion is None else suggestion - leaving,
        'foreign_ids': sum(len(row['foreign']) for row in rows) if rows else None,
        'by_embedding': metrics.ratio(sum(row['method'] == 'embedding' for row in answered), len(answered)), 'by_model': metrics.ratio(sum(row['method'] == 'llm' for row in answered), len(answered)),
        'latency_ms': {'p50': metrics.percentile([row['ms'] for row in rows], 50), 'p95': metrics.percentile([row['ms'] for row in rows], 95)},
    }
