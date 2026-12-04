# find_skills' ranking (docs/02 §2.11.3 "Routing", decision D17): two lists over the enabled skills, one by words and one
# by the embedding, fused with reciprocal-rank fusion (RRF, k = 60).
#
# A skill in both lists at rank 1 scores 2/61, and nothing scores more, so a fused score divided by that (BEST) is 0..1.
# The lexical list holds only the skills with a word match, so a skill nothing matched is not carried up by its place in
# the other list. Then:
#   direct  an exact trigger, else one skill whose own words are in the question (an anchored skill: "ngân sách", "tổng kết tuần"), else a decisive
#           pair (a question phrase and a linked entity), or a first place at least GAP ahead
#           (small talk, the one agent-mode skill that is searched, is not anchored: its words find it only when it is the whole text, when one of them is an advice phrase ("lời khuyên chi tiêu":
#           the rules' words in it are then no vote), or when no pipeline skill has words in the question)
#   none    no word matches and the best cosine is under MIN_COSINE
#   choose  anything else: the top 3, and the model (T63) or an ask-back picks
import re
import unicodedata
from dataclasses import dataclass, field

from .tools.period import find_period, normalize, to_key, words_of

RRF_K = 60
BEST = 2 / (RRF_K + 1)
GAP = 0.15  # the first place's lead over the second, after dividing by BEST
MIN_COSINE = 0.5  # ponytail: a first guess for bge-m3; the skill eval on the agent host (docs/07 §7.9.6) tunes it


def fold(text):
    """The words of a text without accents or punctuation, with a space at both ends so a phrase matches whole words only."""
    return ' ' + re.sub(r'[^a-z0-9/]+', ' ', normalize(text)).strip() + ' '


# The words that ask for a change (docs/02 §2.11.4 C3): read as typed, so "sữa" (milk) is not "sửa" (fix), and without accents only where no other word is meant ("xoa", "chep").
# This only ROUTES a question to the proposal skill; whether a card is shown is Express's check of the user's own message (decision D27). Express's hasChangeVerb
# (server/src/services/pendingActions.js) holds the same rule, and both pass every row of shared/fixtures/budget-statements.json.
CHANGE_VERBS = {'đặt', 'sửa', 'xoá', 'xóa', 'chép', 'set', 'delete', 'copy'}
PLAIN_CHANGE_VERBS = {'xoa', 'chep'}  # ponytail: "dat" and "sua" are left out: typed without accents they are as likely "đạt" and "sữa"; the rules answer such a question
PUNCTUATION = '.,;:!?"\'()[]'
BUDGET_WORDS = {'budget'}  # with "ngân sách" and "hạn mức" (budget_noun)
RECORD_WORDS = ('khoan', 'giao dich', 'transaction', 'expense', 'entry')  # folded: what a change of a row names


def typed_words(text):
    """The words as typed, in NFC and lower case, without the punctuation around them."""
    return [word.strip(PUNCTUATION) for word in unicodedata.normalize('NFC', str(text or '')).lower().split()]


def budget_noun(keys):
    """True when the folded words hold "ngân sách" (not right after a bare number: "100 ngân sách" is 100.000 ₫ of books), "hạn mức" or "budget"."""
    return any((key == 'ngan' and keys[i + 1:i + 2] == ['sach'] and not (i and keys[i - 1].isdigit())) or (key == 'han' and keys[i + 1:i + 2] == ['muc']) or key in BUDGET_WORDS
               for i, key in enumerate(keys))


def names_a_change(keys, at):
    """True when a budget noun or a record word comes after the word at `at`: "đổi ngân sách …", "change the transaction"."""
    after = keys[at + 1:]
    return budget_noun(after) or any(f' {word} ' in f" {' '.join(after)} " for word in RECORD_WORDS)


def verb_at(words, keys, i):
    """True when words[i] is a change verb here. "đổi" counts only when "thay" is not right before it ("thay đổi" is "to change" in a read question: "chi tiêu thay đổi thế nào")
    and a budget noun, a record word or "thành" comes after it; "change" only when a budget noun or a record word comes after it ("change my food budget to 3tr", never
    "how did my spending change") (T102)."""
    word = words[i]
    if word == 'đổi':
        return (i == 0 or words[i - 1] != 'thay') and (names_a_change(keys, i) or 'thành' in words[i + 1:])
    if word == 'change':
        return names_a_change(keys, i)
    return word in CHANGE_VERBS | PLAIN_CHANGE_VERBS


def asks_for_change(text):
    """True when the user's own words hold a change verb as a whole word (punctuation around it is ignored), as verb_at reads it."""
    words = typed_words(text)
    keys = [fold(word).strip() for word in words]
    return any(verb_at(words, keys, i) for i in range(len(words)))


READ_MARKERS = ('bao nhieu', 'la gi', 'how much', 'how many', 'what', 'which', 'did i', 'should')  # folded, whole words: a question that reads figures or asks advice
TYPED_READ_MARKERS = {'mấy', 'nên'}  # as typed: without accents they are the English "may" and "nến" (a candle)
# A budget statement must hold none of these either (T102): a question about a budget that has an amount in it ("ngân sách ăn uống 3tr là nhiều hay ít").
STATEMENT_MARKERS = ('la nhieu hay it', 'thi sao', 'ok', 'duoc khong', 'du khong', 'enough', 'is my', 'so sanh', 'compare', 'vuot', 'over', 'hay', 'or', 'too much', 'vs',
                     'toi tieu', 'minh tieu', 'da tieu', 'ma tieu', 'spent')
TYPED_STATEMENT_MARKERS = {'hả', 'à', 'nhỉ', 'còn'}
ASKING_LAST = {'khong', 'chua', 'ko'}  # the last word of a yes/no question ("… 3tr chưa"), as classify's rule 4 reads it (server/src/bot/ask.js)
POLITE = {'can', 'could', 'would', 'will', 'you', 'please', 'pls', 'ban', 'hay', 'giup', 'gium', 'lam', 'on', 'toi', 'minh', 'em', 'anh'}  # folded: "can you", "please", "bạn", "hãy", "giúp tôi", "làm ơn"


def has_marker(text, folded_markers, typed_markers):
    return bool(typed_markers & set(typed_words(text))) or any(f' {marker} ' in fold(text) for marker in folded_markers)


def reads_figures(text):
    """True when the words ask to read figures or for advice: "bao nhiêu", "mấy", "là gì", "how much", "how many", "what", "which", "did I", "nên", "should"."""
    return has_marker(text, READ_MARKERS, TYPED_READ_MARKERS)


def verb_first(text):
    """True when a change verb is the first word, after polite words only: "xoá khoản grab hôm nay?", "can you delete the grab of today?", "bạn đặt giúp …"."""
    words = typed_words(text)
    keys = [fold(word).strip() for word in words]
    first = next((i for i, key in enumerate(keys) if key and key not in POLITE), None)
    return first is not None and verb_at(words, keys, first)


MONEY_UNITS = ('k', 'nghin', 'ngan', 'ng', 'tr', 'trieu', 'cu', 'm', 'd', 'vnd', 'dong')  # folded: "3tr", "400 triệu", "3 củ", "600.000 ₫" (₫ is a unit as typed)
MONEY_WORD = re.compile(r'[0-9]+(?:[.,][0-9]+)?(?:' + '|'.join(MONEY_UNITS) + r')[0-9]{0,3}')  # "3tr", "1tr5", "45k", "600d"
NUMBER = re.compile(r'[0-9]+(?:[.,][0-9]+)*')
GROUPED = re.compile(r'[0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,}')  # "2.500.000", "3000000": money without a unit
COUNTED = {'ngay', 'tuan', 'thang', 'nam', 'lan', 'nguoi', 'khoan'}  # a number right before these is a count, after the first five it is a date or a year: never money
PERIOD_BEFORE = {'thang', 'nam', 'ngay', 'tuan', 'top'}


def money_words(text):
    """The explicit money amounts of a message, as [(index, length)] (T102): a number with a unit ("3tr", "45k", "400 triệu", "3 củ", "600.000 ₫"), or a bare number with thousands
    separators or of 4+ digits that is not a year (1900–2099), not after "tháng"/"năm"/"top"… and not before a count word ("2 tuần", "1000 người"). Express's moneyIn reads the same."""
    words = [word.strip(PUNCTUATION) for word in unicodedata.normalize('NFC', str(text or '')).lower().split()]
    keys = [to_key(word) for word in words]
    found, i = [], 0
    while i < len(keys):
        key, after, before = keys[i], keys[i + 1] if i + 1 < len(keys) else '', keys[i - 1] if i else ''
        if MONEY_WORD.fullmatch(key):
            found.append((i, 1))
        elif NUMBER.fullmatch(key) and (after in MONEY_UNITS or (i + 1 < len(words) and words[i + 1] == '₫')):
            found.append((i, 2))
            i += 1
        elif GROUPED.fullmatch(key) and after not in COUNTED and before not in PERIOD_BEFORE and not (len(key) == 4 and 1900 <= int(key) <= 2099):
            found.append((i, 1))
        i += 1
    return found


def states_a_budget(text, named_category):
    """A budget statement (T102): a budget noun, a category the user named (`named_category`), exactly one explicit money amount (money_words), no "?" at the end, no yes/no word last
    and none of the read and statement markers ("ngân sách ăn uống là 3tr", "tháng này chi 400 triệu ngân sách cho ăn uống"; not "ngân sách ăn uống 3tr là nhiều hay ít",
    "ngân sách ăn uống 2 tuần"). Express's isBudgetStatement is the same rule; both pass shared/fixtures/budget-statements.json."""
    keys = fold(text).split()
    return (bool(named_category) and budget_noun(keys) and len(money_words(text)) == 1 and not str(text or '').strip().endswith('?') and keys[-1] not in ASKING_LAST
            and not reads_figures(text) and not has_marker(text, STATEMENT_MARKERS, TYPED_STATEMENT_MARKERS) and not (' co ' in f' {" ".join(keys)} ' and 'khong' in keys))


def asks_to_change(text, entities=()):
    """True when the words are a request to change something, not a question that only mentions a change verb (BUG-056). No read marker (reads_figures), and either
    - a change verb (asks_for_change), and no "?" at the end unless the verb starts the message (polite words aside): "đặt ngân sách ăn uống 3 triệu", "xoá khoản grab hôm nay?",
      "can you delete the grab of today?"; "tháng này đặt đồ ăn hết bao nhiêu" and "how much did I set for my food budget" are not;
    - or a budget statement (states_a_budget) naming one of the user's categories (`entities`, as the lexicon linked them): "ngân sách ăn uống là 3tr"."""
    if reads_figures(text):
        return False
    if asks_for_change(text):
        return not str(text or '').strip().endswith('?') or verb_first(text)
    return states_a_budget(text, any(entity['kind'] == 'category' for entity in entities))


# The language a message is written in, as the rules read it (docs/02 §2.14.1): what a turn answers in when the model is not asked or fails (BUG-054).
VI_LETTERS = set('ăâđêôơư')
TONE_MARKS = {'\u0300', '\u0301', '\u0303', '\u0309', '\u0323'}  # huyền, sắc, ngã, hỏi, nặng, as NFD writes them
VI_WORDS = {'thang', 'tuan', 'nay', 'hom', 'truoc', 'bao', 'nhieu', 'chi', 'tieu', 'xin', 'chao', 'cam', 'ngan', 'sach', 'giao', 'dich', 'lai', 'uong', 'toi', 'minh', 'khong', 'duoc',
            'cua', 'tien', 'het', 'nhe', 'vay', 'xoa', 'chep', 'nao', 'sao', 'roi', 'voi', 'ngay', 'mua', 'thu', 'nhap', 'du', 'vi'}  # Vietnamese written without accents, folded; none is an English word
EN_WORDS = {'how', 'what', 'which', 'who', 'why', 'when', 'where', 'much', 'many', 'spend', 'spent', 'spending', 'budget', 'budgets', 'hello', 'hi', 'hey', 'thanks', 'thank', 'please',
            'my', 'did', 'does', 'is', 'are', 'was', 'the', 'this', 'last', 'month', 'week', 'today', 'yesterday', 'income', 'expense', 'expenses', 'wallet', 'wallets', 'balance',
            'total', 'show', 'set', 'delete', 'copy', 'you', 'your', 'can', 'i', 'earn', 'earned', 'food', 'transactions', 'transaction', 'find', 'forecast',
            'good', 'morning', 'afternoon', 'evening', 'night', 'help', 'me', 'compare', 'with', 'save', 'saving', 'money', 'tip', 'tips', 'salary', 'any',
            'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
            'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'}  # "may" is left out: without accents it is the Vietnamese "mấy"


def language_of(text):
    """'vi', 'en' or None for a message, read without the model: the language of most of its words. A word is Vietnamese when it has a Vietnamese letter or tone mark ("nào") or is
    a Vietnamese word written without accents ("thang", "nhieu"), English when it is a plain English word ("how", "spend"). None: a single word ("phở", "ok", "55k") or a tie is too
    short to tell, and the app's language answers. The model, when it answers, decides instead."""
    words = unicodedata.normalize('NFC', str(text or '')).lower().split()
    if len(words) < 2:
        return None
    vi = en = 0
    for word in words:
        key = fold(word).strip()
        if VI_LETTERS & set(word) or TONE_MARKS & set(unicodedata.normalize('NFD', word)) or key in VI_WORDS:
            vi += 1
        elif key in EN_WORDS:
            en += 1
    return 'vi' if vi > en else 'en' if en > vi else None


ADVICE = ('tiet kiem', 'nen chi', 'loi khuyen', 'giam chi', 'chi it', 'cach tiet', 'save', 'saving', 'advice', 'tips', 'cut back', 'reduce')  # whole words and phrases, folded


def asks_for_advice(text):
    """True when the words ask for spending or saving advice ("làm sao để tiết kiệm?", "how can I save on food?") rather than greet: tro_chuyen then reads the user's own figures first, and with the model off
    answers that advice needs the AI model. A greeting runs no tool, so it never gets here."""
    folded = fold(find_period(words_of(text)).rest)
    return any(f' {phrase} ' in folded for phrase in ADVICE)


HELLO_LOOKALIKE = re.compile(r'(?<!\w)ch[áảãạ]o(?!\w)')  # "cháo" (congee), "chảo" (pan): folded without accents they are "chao", the greeting "chào", so small talk reads them as typed ("chào" and "chao" are not touched)


LATEST = ('cuoi cung', 'gan nhat', 'moi nhat', 'latest', 'most recent', 'newest', 'last one', 'last expense', 'last transaction')  # "xoá khoản chi cuối cùng": the newest row


def asks_for_latest(text):
    """True when the words say the newest one ("cuối cùng", "gần nhất", "mới nhất", "latest", "my last expense"), without regard to accents and apart from the period words ("cuối tuần" is a
    period): the proposal skill then offers the model only the newest row of the list it read, which comes newest first (the model reads "cuối cùng" as the foot of the list)."""
    folded = fold(find_period(words_of(text)).rest)
    return any(f' {phrase} ' in folded for phrase in LATEST)


def cosine(a, b):
    return sum(x * y for x, y in zip(a, b))  # both are unit vectors, so this is the cosine


@dataclass
class Match:
    words: int = 0  # the words of the triggers that were found
    exact: bool = False  # the whole question is a trigger
    decisive: bool = False  # a pair: a question phrase and an entity the question links
    anchored: bool = False  # a trigger of a skill whose triggers are its own words was found
    found: list = field(default_factory=list)  # the triggers and pair phrases that matched, as written in the skill: what a trace shows (it plays no part in the decision)


def match_of(skill, text, kinds):
    """How the words of one skill meet the folded question `text`, given the kinds of entity it links ('category', 'wallet')."""
    found = Match()
    for trigger in skill.triggers:
        folded = fold(trigger)
        if folded in text:
            found.words += len(folded.split())
            found.exact |= folded == text
            found.anchored |= skill.anchored
            found.found.append(trigger)
    for pair in skill.pairs:
        phrase = next((phrase for phrase in pair['phrases'] if pair['entity'] in kinds and fold(phrase) in text), None)
        if phrase is not None:
            found.words += 1
            found.decisive = True
            found.found.append(phrase)
    return found


@dataclass
class Ranking:
    """What the fusion worked out (docs/02 §2.13.2): the decision (`retrieval` and the `reason` it was reached), the top 3 as rank() has always answered them, and, for every skill
    that scored, the numbers it was ranked by."""
    retrieval: str  # direct | choose | none
    reason: str  # exact trigger | anchor | decisive pair | gap | single | no clear winner | no match
    candidates: list  # [{code, score}], at most 3, best first
    skills: list = field(default_factory=list)  # one dict per skill that scored, best first: code, label, cosine, cosineRank, words, decisive, wordRank, score, rank, selected, why


def ranking(text, entities, skills, vectors, query, language='vi'):
    """The skills that may answer `text` (the enabled ones: {code: Skill}), best first, what to do with them and why. `vectors` is {code: embedding} and `query` the question's
    embedding (None: only the words count). A skill `scored` when a word matched it or its vector is in the semantic list; only those are in `skills`. Nothing here decides
    differently from rank(): this is the one computation, and rank() is its first two answers."""
    folded, kinds = fold(text), {entity['kind'] for entity in entities}
    spoken = fold(HELLO_LOOKALIKE.sub(' ', unicodedata.normalize('NFC', str(text or '')).lower()))  # what small talk reads: a bare "cháo" is no "chào"
    found = {code: match_of(skill, spoken if skill.mode == 'agent' else folded, kinds) for code, skill in skills.items()}
    # Small talk's words are everyday words ("chào", "hello", "cháo" folded): next to the words of a skill the rules answer they are no vote, so "chào bạn, tháng này tôi chi bao nhiêu?" and
    # "tiền cháo tuần này bao nhiêu" are the question about figures; the whole text as a trigger still is the greeting. An advice phrase is the question itself, and it holds words the rules own
    # ("lời khuyên chi tiêu" holds "chi tiêu"), so next to one of those it is the rules' words that are no vote.
    rules = [code for code, skill in skills.items() if skill.mode == 'pipeline' and found[code].words]
    for code, skill in skills.items():
        if rules and skill.mode == 'agent' and not found[code].exact:
            for silent in rules if any(asks_for_advice(trigger) for trigger in found[code].found) else [code]:
                found[silent] = Match(found=found[silent].found)  # the trace still shows the words that were there
    lexical = sorted((code for code in skills if found[code].words), key=lambda code: (-found[code].decisive, -found[code].words, code))
    close = {code: cosine(query, vectors[code]) for code in skills if query is not None and code in vectors}
    semantic = sorted(close, key=lambda code: (-close[code], code))
    score = {code: sum(1 / (RRF_K + ranking_.index(code) + 1) for ranking_ in (lexical, semantic) if code in ranking_) / BEST for code in skills}
    top = sorted((code for code in skills if score[code]), key=lambda code: (-score[code], code))
    if not lexical and (not close or max(close.values()) < MIN_COSINE):
        return Ranking('none', 'no match', [], rows_of(top, skills, found, close, semantic, lexical, score, None, 'none', 'no match', language))
    exact = [code for code in lexical if found[code].exact]
    anchored = [code for code in lexical if found[code].anchored]
    decisive = [code for code in lexical if found[code].decisive]
    # An anchor names the topic itself, so it outranks the generic question word of a pair ("ngân sách ăn uống còn bao nhiêu" is the budget, not the category).
    # Two anchored skills in one question are not told apart by their anchors: the pairs then decide nothing either, so it is a choose.
    winner = exact[0] if len(exact) == 1 else anchored[0] if len(anchored) == 1 else decisive[0] if len(decisive) == 1 and not anchored else None
    reason = 'exact trigger' if len(exact) == 1 else 'anchor' if len(anchored) == 1 else 'decisive pair' if winner else 'no clear winner'
    if winner is None and (len(top) == 1 or score[top[0]] - score[top[1]] >= GAP):
        winner, reason = top[0], 'single' if len(top) == 1 else 'gap'
    if winner:
        top = [winner, *(code for code in top if code != winner)]
    retrieval = 'direct' if winner else 'choose'
    return Ranking(retrieval, reason, [{'code': code, 'score': round(score[code], 3)} for code in top[:3]],
                   rows_of(top, skills, found, close, semantic, lexical, score, winner, retrieval, reason, language))


def rows_of(top, skills, found, close, semantic, lexical, score, winner, retrieval, reason, language):
    """The numbers of each skill that scored, for the trace: its cosine and its place by cosine, the words that matched and its place by words, the fused score, its final place, and
    for a skill that was not chosen the reason it was not."""
    rows = []
    for place, code in enumerate(top, 1):
        gap = score[top[0]] - score[code]
        if retrieval == 'none' or (not found[code].words and close.get(code, 0) < MIN_COSINE):
            why = 'below the threshold'
        elif code == winner:
            why = None
        elif retrieval == 'direct':
            why = f'gap to #1 at least {GAP}' if reason in ('gap', 'single') else f'{winner} won by its {reason}'
        elif place == 1:
            why = 'no clear winner'  # the first of a choose is not chosen either: the model or an ask-back picks among the top 3
        elif place > 3:
            why = 'outside the top 3'
        else:
            why = f'gap to #1 below {GAP}' if gap < GAP else f'gap to #1 at least {GAP}'
        rows.append({'code': code, 'label': skills[code].label_vi if language == 'vi' else skills[code].label_en, 'cosine': round(close[code], 3) if code in close else None,
                     'cosineRank': semantic.index(code) + 1 if code in close else None, 'words': list(found[code].found), 'decisive': found[code].decisive,
                     'wordRank': lexical.index(code) + 1 if code in lexical else None, 'score': round(score[code], 3), 'rank': place, 'selected': code == winner, 'why': why})
    return rows


def rank(text, entities, skills, vectors, query):
    """The skills that may answer `text` (the enabled ones: {code: Skill}), best first, and what to do with them.
    `vectors` is {code: embedding} and `query` the question's embedding (None: only the words count).
    Returns (retrieval, [{code, score}] with at most 3, score = fused / BEST)."""
    result = ranking(text, entities, skills, vectors, query)
    return result.retrieval, result.candidates
