# The output guard (docs/02 §2.11.4 "The guard", docs/04 §4.11 "The guard"): what the model wrote to word an agent-mode answer, and nothing else, goes through here.
# Every figure of a reply comes from our tools, so the model's own text may hold none: no digit, no number written out, no verdict word, no id, no JSON, no URL, no
# @handle or e-mail, and no claim that something was changed (agent mode only reads). It writes [[factId]] where a figure goes and fill() puts "label: display" there, so a
# figure always carries its own label. The text must also hold at least one placeholder: wording with no fact in it says something our data did not.
# check() answers None for a clean text, else one word (the reason, for the log: never the text). The cue words below are lists a test walks row by row.
# T90: for the skill tro_chuyen alone (`allow_verdicts`) the verdict words are allowed, because advice needs them ("hãy giảm chi ăn ngoài"); everything else is refused in the same order, and a text with no figure
# at all (a greeting runs no tool, so there are no facts) needs no placeholder, but a placeholder that names no fact is still refused.
import re
import unicodedata

from .tools.period import normalize

PLACEHOLDER = re.compile(r'\[\[([^\[\]]*)\]\]')
LETTERS = re.compile(r'[^\W\d_]+|[%₫$]')  # the words, and the signs that are a unit
FOLDED_LETTERS = re.compile(r'[a-z]+')
OBJECT_ID = re.compile(r'(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])', re.IGNORECASE)
SNAKE_CASE = re.compile(r'\b[a-z]+(?:_[a-z]+)+\b', re.IGNORECASE)  # a tool or skill name: get_period_summary
URL = re.compile(r'https?:|www\.|://|\b[\w-]+\.(?:com|net|org|vn|io|app|me|co|info|dev|ly|gov|edu)\b', re.IGNORECASE)

# Matched on the words as written (lower case, NFC), so "năm" the number is not "nam" the man; the spellings without accents that cannot be another word are listed too.
# A phrase is whole words in a row. NUMBER_WORDS are a number wherever they stand, outside the EVERYDAY phrases below (BUG-060, docs/02 §2.11.4).
NUMBER_WORDS = ('mốt', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín', 'mười', 'mươi', 'lăm', 'hăm', 'chục', 'trăm', 'nghìn', 'ngàn', 'vạn', 'triệu', 'tỷ', 'tỉ', 'rưỡi',
                'nửa', 'phần tư', 'gấp đôi', 'nhân đôi', 'bon', 'muoi', 'chuc', 'tram', 'nghin', 'trieu', 'ruoi',
                'zero', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen',
                'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'million', 'billion', 'trillion',
                'half', 'double', 'twice', 'thrice', 'triple', 'quadruple', 'quadrupled', 'dozen', 'one quarter', 'a quarter',
                'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth')  # an ordinal is a rank or a count; "first" and "second" are too common to list
# Everyday phrases that hold a number word or a money unit and say no figure: a year as a period ("năm nay"), a weekday ("thứ hai"), parents, a backpack, "both", "the day after
# tomorrow", "đồng" as a word part ("không đồng ý", "một đồng hồ"), "tư vấn" (so "phần tư vấn" is no quarter). Taken out of the text before the lists are read.
EVERYDAY = ('năm nay', 'năm ngoái', 'năm sau', 'năm tới', 'năm mới', 'năm trước', 'cuối năm', 'đầu năm', 'hằng năm', 'hàng năm', 'mỗi năm', 'cả năm',
            'thứ hai', 'thứ ba', 'thứ tư', 'thứ năm', 'thứ sáu', 'thứ bảy', 'ba mẹ', 'ba lô', 'cả hai', 'hai bên', 'hai bạn', 'ngày mốt', 'chín chắn', 'tư vấn', 'tư duy',
            'đồng ý', 'đồng nghĩa', 'đồng đều', 'đồng tình', 'đồng bộ', 'đồng nghiệp', 'đồng hồ', 'dong y', 'dong nghia', 'dong deu', 'dong tinh', 'dong bo', 'dong nghiep', 'dong ho',
            'double check', 'zero based')
# "không" (not), "một" (a) and "one" ("one tip") are a number only after an operator (gấp, x, nhân, chia) or before a unit of money, a percent or a dozen: "không đồng",
# "một tr", "một phần trăm", "one dollar". As written, accents and all, so "đô" (dollar) is not "đó".
# "thứ hai" is a weekday, but after a word that counts or ranks it is an ordinal, a figure: "tháng thứ ba liên tiếp", "lần thứ năm", "đứng thứ hai", "giao dịch thứ tư".
ORDINAL = re.compile(r'(?<!\S)(?:lần|tháng|tuần|ngày|năm|khoản|mục|dịch|trí|đứng|xếp|hạng|top|hàng) thứ (?:hai|ba|tư|năm|sáu|bảy|tám|chín|mười)(?!\S)')
WEAK_WORDS = ('không', 'một', 'khong', 'mot', 'one')
OPERATORS = ('gấp', 'x', 'nhân', 'chia')
MONEY_UNITS = ('đồng', 'dong', 'đ', 'vnd', 'vnđ', 'k', 'tr', 'củ', 'tỏi', 'đô', 'xị', 'lít', 'tá', 'phần trăm', 'phan tram', 'phẩy', 'phay', '%', '₫', '$',
               'percent', 'per cent', 'dollar', 'dollars', 'usd', 'cent', 'cents', 'buck', 'bucks', 'grand', 'euro', 'euros')
VERDICT_WORDS = ('vượt', 'quá', 'tăng', 'giảm', 'hơn', 'kém', 'tốt', 'xấu', 'lãng phí', 'tiết kiệm', 'thâm hụt', 'vuot', 'giam',
                 'over', 'more', 'less', 'fewer', 'higher', 'lower', 'above', 'below', 'increase', 'increased', 'decrease', 'decreased', 'rose', 'fell', 'exceed', 'exceeded',
                 'better', 'worse', 'too', 'overspent')
# Matched without accents too (the model may leave them out), so these are written without: "đã đặt" is "da dat".
CHANGE_PHRASES = ('da dat', 'da xoa', 'da sua', 'da luu', 'da them', 'da chep', 'da tao', 'da huy', 'da cap nhat', 'da chuyen', 'da ghi', 'da thay doi', 'da xong', 'xong roi', 'hoan tat',
                  'deleted', 'removed', 'saved', 'added', 'created', 'updated', 'changed', 'moved', 'copied', 'cancelled', 'canceled', 'done', 'i set', 'i have set', 'i ve set')


def words_of(text):
    """The words of a text, lower case, NFC, letters only, and the signs % ₫ $: ('hai', 'triệu')."""
    return tuple(LETTERS.findall(unicodedata.normalize('NFC', text).lower()))


def has(words, phrase):
    """True when the words of `phrase` appear whole and in a row among `words`."""
    return f" {' '.join(phrase.split())} " in f" {' '.join(words)} "


def used_as_number(words):
    """True when the words hold a number (BUG-060): a word of NUMBER_WORDS outside an EVERYDAY phrase, or "không" / "một" / "one" after an operator or before a money unit."""
    line = ' '.join(words)
    if ORDINAL.search(line):
        return True
    for phrase in EVERYDAY:
        line = re.sub(rf'(?<!\S){phrase}(?!\S)', '_', line)
    words = tuple(line.split())
    if any(has(words, word) for word in NUMBER_WORDS):
        return True
    after = words[1:] + ('', '')
    return any(word in WEAK_WORDS and ((at and words[at - 1] in OPERATORS) or after[at] in MONEY_UNITS or f'{after[at]} {after[at + 1]}' in MONEY_UNITS)
               for at, word in enumerate(words))


def check(text, facts, allow_verdicts=False):
    """None when the model's `text` may be sent, else the reason it may not (one word): empty, placeholder, handle, url, json, id, digit, number_word, verdict or change.
    `facts` are this turn's {id, label, display}: a [[id]] that is not one of them fails. `allow_verdicts`: the small-talk skill's one exception (no `verdict`, and no placeholder needed while there is no fact)."""
    if not text or not text.strip():
        return 'empty'
    known = {fact['id'] for fact in facts}
    ids = PLACEHOLDER.findall(text)
    bare = PLACEHOLDER.sub(' ', text)
    if (not ids and not (allow_verdicts and not facts)) or any(one not in known for one in ids) or '[[' in bare or ']]' in bare:
        return 'placeholder'  # none, an unknown one, or one that is not closed
    if '@' in bare:
        return 'handle'  # an @handle or an e-mail
    if URL.search(bare):
        return 'url'
    if any(mark in bare for mark in '{}[]') or '```' in bare or re.search(r'"\s*:', bare):
        return 'json'
    if OBJECT_ID.search(bare) or SNAKE_CASE.search(bare):
        return 'id'
    if any(unicodedata.category(char).startswith('N') for char in bare):
        return 'digit'  # any digit of any script, a superscript or a fraction
    written = words_of(bare)
    if used_as_number(written):
        return 'number_word'
    if not allow_verdicts and any(has(written, word) for word in VERDICT_WORDS):
        return 'verdict'
    folded = tuple(FOLDED_LETTERS.findall(normalize(bare)))
    if any(has(folded, phrase) for phrase in CHANGE_PHRASES):
        return 'change'
    return None


def fill(text, facts):
    """The text with every [[id]] replaced by "label: display" of its fact. Call it only on a text that check() passed."""
    by_id = {fact['id']: fact for fact in facts}
    return PLACEHOLDER.sub(lambda found: f"{by_id[found.group(1)]['label']}: {by_id[found.group(1)]['display']}", text)
