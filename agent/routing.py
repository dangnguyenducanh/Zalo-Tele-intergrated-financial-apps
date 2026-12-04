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
from decimal import ROUND_HALF_UP, Decimal

from .tools.period import find_period, normalize, to_key, words_of
from .tools.scope import MAX_MONEY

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


NOT_A_CHANGE_AFTER = {'in', 'of', 'on', 'vs', 'versus', 'from', 'between', 'since', 'over', 'for', 'with'}  # "change in my budget", "the change of my food budget": a noun


def verb_at(words, keys, i):
    """True when words[i] is a change verb here. "đổi" counts only when "thay" is not right before it ("thay đổi" is "to change" in a read question: "chi tiêu thay đổi thế nào")
    and a budget noun, a record word or "thành" comes after it; "change" only when a budget noun or a record word comes after it and the next word is no preposition
    ("change my food budget to 3tr"; never "how did my spending change", "change in my budget") (T102)."""
    word = words[i]
    if word == 'đổi':
        return (i == 0 or words[i - 1] != 'thay') and (names_a_change(keys, i) or 'thành' in words[i + 1:])
    if word == 'change':
        return keys[i + 1:i + 2] != [] and keys[i + 1] not in NOT_A_CHANGE_AFTER and names_a_change(keys, i)
    return word in CHANGE_VERBS | PLAIN_CHANGE_VERBS


def asks_for_change(text):
    """True when the user's own words hold a change verb as a whole word (punctuation around it is ignored), as verb_at reads it."""
    words = typed_words(text)
    keys = [fold(word).strip() for word in words]
    return any(verb_at(words, keys, i) for i in range(len(words)))


# Words of a question that reads figures, asks advice or asks when / whether (folded, whole words), and the ones read as typed (without accents "mấy" is the English "may", "nên"
# is "nến", a candle). A change verb or a budget statement next to any of them is a question (T102).
READ_MARKERS = ('bao nhieu', 'la gi', 'how much', 'how many', 'what', 'which', 'did i', 'should', 'luc nao', 'khi nao', 'bao gio', 'when')
TYPED_READ_MARKERS = {'mấy', 'nên'}
ASKING_LAST = {'khong', 'chua', 'ko'}  # the last word of a yes/no question ("đã đổi ngân sách ăn uống chưa", "… 3tr chưa"), as classify's rule 4 reads it (server/src/bot/ask.js)
# The second guard of a budget statement (its shape is the first): question words that can sit in a statement's place ("ngân sách ăn uống 3tr là nhiều hay ít").
STATEMENT_MARKERS = ('la nhieu hay it', 'thi sao', 'the nao', 'la sao', 'lieu', 'chu', 'ok', 'duoc khong', 'du khong', 'enough', 'is my', 'is it', 'fine', 'good', 'right',
                     'so sanh', 'compare', 'vuot', 'over', 'hay', 'or', 'too much', 'vs', 'tieu', 'dung het', 'spent', 'xem', 'kiem tra', 'du bao')
TYPED_STATEMENT_MARKERS = {'hả', 'à', 'nhỉ', 'còn', 'rồi'}
POLITE = {'can', 'could', 'would', 'will', 'you', 'please', 'pls', 'ban', 'hay', 'giup', 'gium', 'lam', 'on', 'toi', 'minh', 'em', 'anh'}  # folded: "can you", "please", "bạn", "hãy", "giúp tôi", "làm ơn"


def has_marker(text, folded_markers, typed_markers):
    return bool(typed_markers & set(typed_words(text))) or any(f' {marker} ' in fold(text) for marker in folded_markers)


def reads_figures(text):
    """True when the words ask to read figures, for advice, when or whether: "bao nhiêu", "mấy", "là gì", "how much", "how many", "what", "which", "did I", "nên", "should",
    "lúc nào", "khi nào", "bao giờ", "when", or không / chưa / ko as the last word."""
    keys = fold(text).split()
    return has_marker(text, READ_MARKERS, TYPED_READ_MARKERS) or (bool(keys) and keys[-1] in ASKING_LAST)


def verb_first(text):
    """True when a change verb is the first word, after polite words only: "xoá khoản grab hôm nay?", "can you delete the grab of today?", "bạn đặt giúp …"."""
    words = typed_words(text)
    keys = [fold(word).strip() for word in words]
    first = next((i for i, key in enumerate(keys) if key and key not in POLITE), None)
    return first is not None and verb_at(words, keys, first)


MONEY_UNITS = ('k', 'nghin', 'ngan', 'ng', 'tr', 'trieu', 'cu', 'm', 'd', 'vnd', 'dong')  # folded: "3tr", "400 triệu", "3 củ", "3.000.000đ" (₫ alone is a unit as typed)
MONEY_WORD = re.compile(r'[0-9]+(?:[.,][0-9]+)*(?:' + '|'.join(MONEY_UNITS) + r')[0-9]{0,3}')  # "3tr", "1tr5", "45k", "3,5tr", "3.000.000d"
NUMBER = re.compile(r'[0-9]+(?:[.,][0-9]+)*')
GROUPED = re.compile(r'[0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,}')  # "2.500.000", "3000000": money without a unit
COUNTED = {'ngay', 'tuan', 'thang', 'nam', 'lan', 'nguoi', 'khoan'}  # a number right before these is a count, after the first five it is a date or a year: never money
PERIOD_BEFORE = {'thang', 'nam', 'ngay', 'tuan', 'top'}


def indexed_tokens(text):
    """tokens_of with the place of each word in text.split(): [(index, typed, key)]."""
    words = [word.strip(PUNCTUATION) for word in unicodedata.normalize('NFC', str(text or '')).lower().split()]
    return [(i, word, to_key(word)) for i, word in enumerate(words) if to_key(word) or word == '₫']


def tokens_of(text):
    """The words of a message as [(typed, key)]: typed in NFC and lower case without the punctuation around it, key folded (period.to_key). A word that is only punctuation
    ("?", ":", "=", "-") is left out; "₫" is kept, it is a unit."""
    return [(typed, key) for _, typed, key in indexed_tokens(text)]


def money_at(tokens, i):
    """How many words the explicit money amount at tokens[i] takes (1 or 2), or 0: a number with a unit ("3tr", "45k", "400 triệu", "3 củ", "3.000.000đ", "600.000 ₫"), or a bare
    number with thousands separators or of 4+ digits that is not a year (1900–2099), not after "tháng"/"năm"/"top"… and not before a count word ("2 tuần", "1000 người")."""
    key = tokens[i][1]
    after = tokens[i + 1] if i + 1 < len(tokens) else ('', '')
    before = tokens[i - 1][1] if i else ''
    if MONEY_WORD.fullmatch(key):
        return 1
    if NUMBER.fullmatch(key) and (after[1] in MONEY_UNITS or after[0] == '₫'):
        return 2
    if GROUPED.fullmatch(key) and after[1] not in COUNTED and before not in PERIOD_BEFORE and not (len(key) == 4 and 1900 <= int(key) <= 2099):
        return 1
    return 0


def money_words(text):
    """The explicit money amounts of a message, as [(index into tokens_of, length)]. Express's moneyIn reads the same."""
    tokens, found, i = tokens_of(text), [], 0
    while i < len(tokens):
        size = money_at(tokens, i)
        if size:
            found.append((i, size))
        i += size or 1
    return found


THOUSANDS, MILLIONS = ('k', 'nghin', 'ngan', 'ng'), ('tr', 'trieu', 'cu', 'm')
UNIT_WORD = re.compile(r'([0-9]+)(?:[.,]([0-9]+))?(' + '|'.join(THOUSANDS + MILLIONS) + r')([0-9]{0,3})')
PLAIN = re.compile(r'([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]+)(?:d|vnd|dong)?')


def money_value(tokens, i, size):
    """The dong of the money amount money_at found at tokens[i] (`size` words), as Express's parser reads it (server/src/bot/parser.js readAmount): "500k" 500.000, "1tr5" 1.500.000,
    "3,5 triệu" 3.500.000, "2.000.000đ" 2.000.000; None when it is outside 1…MAX_MONEY or a shape the parser refuses ("45k5")."""
    key = tokens[i][1] + (tokens[i + 1][1] if size == 2 else '')  # "500 ₫": the sign folds to nothing, the number stays
    unit, plain = UNIT_WORD.fullmatch(key), PLAIN.fullmatch(key)
    if unit:
        whole, decimals, name, tail = unit.groups()
        if (name in THOUSANDS and tail) or (decimals and tail):
            return None
        value = Decimal(f'{whole}.{decimals or tail or 0}') * (1000 if name in THOUSANDS else 1_000_000)
    elif plain:
        value = Decimal(re.sub('[.,]', '', plain.group(1)))
    else:
        return None
    value = int(value.quantize(Decimal(1), ROUND_HALF_UP))
    return value if 1 <= value <= MAX_MONEY else None


def amounts_in(text):
    """The dong of every explicit money amount of a message: a number the model writes must be one of them (as D27 checks a budget's limit)."""
    tokens = tokens_of(text)
    return {value for i, size in money_words(text) if (value := money_value(tokens, i, size))}


# The words right before an amount that make it a bound (BUG-061): the comparisons Express's classify reads as a question (server/src/bot/ask.js rule 5a, COMPARISONS), with
# their direction. "hơn" is "more than" unless a word of less comes before it ("nhỏ hơn", "ít hơn"); "than" counts only after "more" or "less", as there. A range is a floor and a
# ceiling at once: "từ 50k đến 400k", "from 50k to 400k", "between 50k and 400k", "50k-400k" (rule 5a's RANGE there).
ABOVE, BELOW = {'trên'}, {'dưới'}  # as typed, as Express reads them
ABOVE_KEYS, BELOW_KEYS = {'over', 'above'}, {'under', 'below'}
LESS = {'nho', 'it', 'thap', 'be'}  # folded: nhỏ, ít, thấp, bé (+ hơn)
MORE = {'lon', 'nhieu', 'cao'}  # folded: lớn, nhiều, cao (+ hơn): part of the bound's words, so a search leaves them out
OPENERS, CONNECTORS = {'tu', 'from', 'between'}, {'den', 'toi', 'to', 'and'}  # folded: từ … đến / tới …; a "-" between the two is punctuation, already out
DASH = re.compile(r'[-–]')


def amount_range(tokens, first, second):
    """The range the two money amounts first=(i, size) and second=(j, size) make, as (low, high), or None: an opener before the first, then nothing or one connector before the second."""
    (i, size), (j, _) = first, second
    if not i or tokens[i - 1][1] not in OPENERS or j - (i + size) > 1 or (j - (i + size) == 1 and tokens[i + size][1] not in CONNECTORS):
        return None
    return money_value(tokens, i, first[1]), money_value(tokens, j, second[1])


def bound_reading(text):
    """(low, high, words): the bound of amount_bounds and the places (in text.split()) of the words that say it: the comparison, the amount, a range's opener and connector."""
    found, low, high, said = indexed_tokens(text), None, None, set()
    tokens = [(typed, key) for _, typed, key in found]
    for i, (_, key) in enumerate(tokens):  # "50k-400k": one word, both amounts with their unit
        parts = DASH.split(key)
        if len(parts) == 2 and all(MONEY_WORD.fullmatch(part) for part in parts):
            pair = [money_value([(part, part)], 0, 1) for part in parts]
            low, high, said = pair[0] or low, pair[1] or high, said | {i} | ({i - 1} if i and tokens[i - 1][1] in OPENERS else set())
    amounts = money_words(text)
    for n, (i, size) in enumerate(amounts):
        span = range(i, i + size)
        if n + 1 < len(amounts) and (pair := amount_range(tokens, (i, size), amounts[n + 1])):
            low, high = pair[0] or low, pair[1] or high
            said |= set(range(i - 1, amounts[n + 1][0] + amounts[n + 1][1]))
            continue
        typed, key = tokens[i - 1] if i else ('', '')
        before = tokens[i - 2][1] if i > 1 else ''
        value = money_value(tokens, i, size)
        floor = typed in ABOVE or key in ABOVE_KEYS or (typed == 'hơn' and before not in LESS) or (key == 'than' and before == 'more')
        ceiling = typed in BELOW or key in BELOW_KEYS or (typed == 'hơn' and before in LESS) or (key == 'than' and before == 'less')
        if value and (floor or ceiling):
            low, high = (value, high) if floor else (low, value)
            said |= set(span) | {i - 1} | ({i - 2} if (typed == 'hơn' or key == 'than') and before in LESS | MORE | {'more', 'less'} else set())
    if low and high and low > high:
        return None, None, set()
    return low, high, {found[j][0] for j in said if 0 <= j < len(found)}


def amount_bounds(text):
    """(minAmount, maxAmount) the words put on the amount, in dong, either None: "trên 500k", "lớn hơn 1 triệu", "hơn 200k", "over 1m", "more than 300k" are a floor; "dưới 50k",
    "nhỏ hơn 100k", "under 2m", "less than 80k" a ceiling; "từ 50k đến 400k", "50k-400k", "between 50k and 400k" both. Both are inclusive, as the typed query's filters are, and the
    answer names them ("từ 500.000 ₫"). A floor above the ceiling is no bound at all (nothing is guessed). shared/fixtures/amount-bounds.json holds the rows Express reads the same way."""
    low, high, _ = bound_reading(text)
    return low, high


def without_bounds(text):
    """The text without the words of its amount bound: what a search looks for ("tìm grab trên 100k" → "tìm grab")."""
    said = bound_reading(text)[2]
    return ' '.join(word for i, word in enumerate(str(text or '').split()) if i not in said and not DASH.fullmatch(word))


# The flow a question's words name (T106 review): "chi", "khoản chi", "tiêu", "expense(s)", "spent", "spending" are expenses; "thu", "khoản thu", "thu nhập", "income", "earned" income;
# "giao dịch", "transactions" or "khoản" alone (or both flows) say neither: both.
EXPENSE_WORDS, INCOME_WORDS = {'chi', 'tieu', 'expense', 'expenses', 'spent', 'spend', 'spending'}, {'thu', 'income', 'incomes', 'earned', 'earn', 'earning', 'earnings'}


def flow_of(text):
    """'expense', 'income' or None (both) as the words name it."""
    keys = set(fold(text).split())
    expense, income = bool(keys & EXPENSE_WORDS), bool(keys & INCOME_WORDS)
    return 'expense' if expense and not income else 'income' if income and not expense else None


# A request to remember something (BUG-063): "nhớ" (as typed: "nho" is grapes), "ghi nhớ" or "remember" first, polite words aside, and no read marker ("nhớ tháng trước tiêu bao nhiêu
# không" asks). Express's rule 5a reads a memory verb as a question too, so the message reaches the agent.
MEMORY_HELPERS = {'giúp', 'giùm', 'hộ', 'dùm', 'cho', 'tôi', 'mình', 'em', 'anh', 'me', 'for', 'to'}  # as typed, between the verb and what to remember: "nhớ giúp tôi", "remember for me"
MEMORY_LINKS = {'là', 'rằng', 'that'}  # then at most one of these: "… là tôi muốn …" keeps its "tôi"


def remember_at(text):
    """The index (into typed_words) of the word right after the memory verb when the words ask to remember something, else None."""
    words = typed_words(text)
    keys = [fold(word).strip() for word in words]
    first = next((i for i, key in enumerate(keys) if key and key not in POLITE), None)
    if first is None or reads_figures(text):
        return None
    if words[first] == 'nhớ' or keys[first] == 'remember':
        return first + 1
    return first + 2 if words[first:first + 2] == ['ghi', 'nhớ'] else None


# What the assistant never keeps (T106 review, S4): a request to remember that holds one of these is refused and the words are withheld from the turn's row and its trace.
SECRET_WORDS = ('mat khau', 'password', 'passcode', 'passwd', 'ma pin', 'pin code', 'otp', 'cvv', 'cvc', 'so the', 'card number', 'so tai khoan', 'stk', 'seed', 'seed phrase',
                'private key', 'ma bi mat', 'khoa bi mat')  # folded, whole words; "pin" alone is also a battery: only "mã pin", "pin code" or PIN typed in capitals


def holds_secret(text):
    """True when the words name a password, a PIN, an OTP, a card or account number or a key."""
    folded = fold(text)
    return any(f' {word} ' in folded for word in SECRET_WORDS) or 'PIN' in re.findall(r'[A-Za-z]+', str(text or ''))


def asks_to_remember(text):
    """True when the words ask to remember something: "nhớ giúp tôi là …", "ghi nhớ: …", "please remember that …"."""
    return remember_at(text) is not None


def memory_text(text):
    """What a request to remember asks to keep, as typed: the words after the verb and its little words ("giúp tôi là", "that"), without the punctuation at the ends; '' when nothing is left.
    "nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng" → "tôi muốn tiết kiệm 5 triệu mỗi tháng"."""
    at = remember_at(text)
    if at is None:
        return ''
    words, typed = unicodedata.normalize('NFC', str(text or '')).split(), typed_words(text)
    while at < len(words) and (typed[at] in MEMORY_HELPERS or not typed[at]):
        at += 1
    at += 1 if at < len(words) and typed[at] in MEMORY_LINKS else 0
    end = len(words)
    while end > at and is_tail((typed[end - 1], fold(typed[end - 1]).strip())):  # "… nhé", "… please"
        end -= 1
    return ' '.join(words[at:end]).strip(PUNCTUATION + ' ')


# The shape of a budget statement (T102), word classes as folded keys unless said otherwise.
LEAD_VERBS = {'đặt', 'đổi', 'set', 'change'}  # as typed: a verb may open shape (a)
FILLERS = {'cho', 'cua', 'for', 'of', 'my', 'the'}  # "ngân sách cho ăn uống", "my food budget"
LINKS = {'la', 'thanh', 'to', 'is'}  # "là", "thành", "to", "is" ("=" and ":" are punctuation, already out)
TAILS = {'thoi', 'nhe', 'nha', 'please'}  # folded: thôi, nhé, nha, nhá, nhe
TYPED_TAILS = {'đi', 'ạ'}  # as typed: "di" and "a" are other words ("à" asks)
SPENDS = {'chi', 'cho', 'danh', 'de'}  # shape (b): "chi 400 triệu ngân sách cho …"
MAX_CATEGORY_WORDS = 4


def noun_at(tokens, i):
    """How many words the budget noun at tokens[i] takes: "ngân sách", "hạn mức" (2), "budget" (1), or 0."""
    pair = [key for _, key in tokens[i:i + 2]]
    return 2 if pair in (['ngan', 'sach'], ['han', 'muc']) else 1 if pair[:1] == ['budget'] else 0


def month_at(tokens, i):
    """How many words a month phrase at tokens[i] takes: "tháng này", "tháng sau", "tháng tới", "tháng 12", "this month", "next month" (2), or 0."""
    pair = [key for _, key in tokens[i:i + 2]]
    if len(pair) < 2:
        return 0
    month = pair[0] == 'thang' and (pair[1] in ('nay', 'sau', 'toi') or (pair[1].isdigit() and 1 <= int(pair[1]) <= 12))
    return 2 if month or (pair[0] in ('this', 'next') and pair[1] == 'month') else 0


def is_tail(token):
    return token[1] in TAILS or token[0] in TYPED_TAILS


def category_run(tokens, i, stop):
    """Where the category's words starting at tokens[i] end: the words up to the first that `stop` says ends them (1 to MAX_CATEGORY_WORDS words), or None."""
    end = i
    while end < len(tokens) and not stop(end):
        end += 1
    return end if 1 <= end - i <= MAX_CATEGORY_WORDS else None


def skip(tokens, i, size):
    """Past every word or phrase that `size(j)` measures from tokens[i] on (0 stops)."""
    while i < len(tokens) and size(i):
        i += size(i)
    return i


def amount_then_tails(tokens, i):
    """True when tokens[i:] is one money amount and then only tails ("thôi", "nhé", "đi", "please")."""
    size = money_at(tokens, i) if i < len(tokens) else 0
    return bool(size) and all(is_tail(token) for token in tokens[i + size:])


def shape_a(tokens):
    """[đặt|đổi|thay đổi|set|change]? <budget noun> [cho|của|tháng này…]* <category> [tháng này…]* [là|thành|to|is]? <amount> [thôi|nhé…]*, or, as English writes it,
    <category> <budget noun> [this month]* [is|to]? <amount> [please]*: "ngân sách ăn uống là 3tr", "ngân sách di chuyển tháng này 600k thôi", "my food budget is 3tr"."""
    i = 2 if [typed for typed, _ in tokens[:2]] == ['thay', 'đổi'] else 1 if tokens and tokens[0][0] in LEAD_VERBS else 0  # "thay đổi" is no change verb, but may open a statement
    ends = lambda j: noun_at(tokens, j) or month_at(tokens, j) or tokens[j][1] in LINKS or money_at(tokens, j) or tokens[j][1] in FILLERS
    if noun_at(tokens, i):
        i = skip(tokens, i + noun_at(tokens, i), lambda j: month_at(tokens, j) or int(tokens[j][1] in FILLERS))
        i = category_run(tokens, i, ends)
    else:
        i = skip(tokens, i, lambda j: int(tokens[j][1] in FILLERS))
        i = category_run(tokens, i, ends)
        if i is None or not noun_at(tokens, i):
            return False
        i += noun_at(tokens, i)
    if i is None:
        return False
    i = skip(tokens, i, lambda j: month_at(tokens, j))
    i += 1 if i < len(tokens) and tokens[i][1] in LINKS else 0
    return amount_then_tails(tokens, i)


def shape_b(tokens):
    """[tháng này|tháng sau]? [chi|cho|dành|để]? <amount> [cho]? <budget noun> [cho]? <category> [thôi|nhé…]*: "tháng này chi 400 triệu ngân sách cho ăn uống"."""
    i = month_at(tokens, 0)
    i += 1 if i < len(tokens) and tokens[i][1] in SPENDS else 0
    size = money_at(tokens, i) if i < len(tokens) else 0
    if not size:
        return False
    i += size
    i += 1 if i < len(tokens) and tokens[i][1] == 'cho' else 0
    if not noun_at(tokens, i):
        return False
    i += noun_at(tokens, i)
    i += 1 if i < len(tokens) and tokens[i][1] == 'cho' else 0
    end = len(tokens)
    while end > i and is_tail(tokens[end - 1]):
        end -= 1
    return 1 <= end - i <= MAX_CATEGORY_WORDS and not any(money_at(tokens, j) or noun_at(tokens, j) for j in range(i, end))


def states_a_budget(text, named_category):
    """A budget statement (T102): a category the user named (`named_category`), the words in one of the two shapes of a statement (shape_a, shape_b: a budget noun, the category,
    one explicit money amount and nothing after it but "thôi", "nhé"…), no "?" at the end, and, as a second guard, none of the read and statement markers. "ngân sách ăn uống là 3tr"
    and "tháng này chi 400 triệu ngân sách cho ăn uống" are statements; "ngân sách ăn uống 3tr là nhiều hay ít", "ngân sách ăn uống 2 tuần" are not. Express's isBudgetStatement is the
    same rule; both pass shared/fixtures/budget-statements.json."""
    tokens = tokens_of(text)
    return (bool(named_category) and (shape_a(tokens) or shape_b(tokens)) and len(money_words(text)) == 1 and not str(text or '').strip().endswith('?')
            and not reads_figures(text) and not has_marker(text, STATEMENT_MARKERS, TYPED_STATEMENT_MARKERS))


def asks_to_change(text, entities=()):
    """True when the words are a request to change something, not a question that only mentions a change verb (BUG-056). No read marker (reads_figures, which counts a last
    không / chưa / ko and "lúc nào", "when"), and either
    - a change verb (asks_for_change), and no "?" at the end unless the verb starts the message (polite words aside): "đặt ngân sách ăn uống 3 triệu", "xoá khoản grab hôm nay?",
      "can you delete the grab of today?"; "tháng này đặt đồ ăn hết bao nhiêu", "đã đổi ngân sách ăn uống chưa" and "how much did I set for my food budget" are not;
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
