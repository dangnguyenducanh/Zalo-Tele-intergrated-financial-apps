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
# A phrase is whole words in a row. NUMBER_WORDS are a number wherever they stand.
NUMBER_WORDS = ('mười', 'mươi', 'lăm', 'chục', 'trăm', 'nghìn', 'ngàn', 'triệu', 'tỷ', 'tỉ', 'rưỡi', 'gấp đôi', 'muoi', 'chuc', 'tram', 'nghin', 'trieu', 'ruoi',
                'zero', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'twenty', 'thirty', 'forty', 'fifty', 'hundred',
                'thousand', 'million', 'billion', 'half', 'double', 'twice', 'triple', 'dozen')
# BUG-060: these are everyday words too ("năm nay" is a year, "ba mẹ" are parents, "không" is "not", "một" is "a"), so they are a number only where they are used as one (docs/02 §2.11.4):
# after "gấp" or "x", before a unit (UNITS), or next to another word of this list ("hai ba ngày", "hai mốt"); never after "thứ" (an ordinal or a weekday: "thứ hai").
COUNTED_WORDS = ('mốt', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín', 'bon')
# "không" (not), "một" (a) and "one" ("one tip") are a number only after "gấp" or "x" or before a unit of money or a percent: "không đồng", "một phần trăm", "one dollar".
# "tư" is not listed: as a number it only follows a word that fails alone ("mười tư", "hai mươi tư"), and alone it is "đầu tư", "tư vấn", "riêng tư".
WEAK_WORDS = ('không', 'một', 'khong', 'mot', 'one')
MONEY_UNITS = ('dong', 'd', 'vnd', 'k', 'phan tram', 'phay', '%', '₫', '$', 'percent', 'dollar', 'dollars', 'usd', 'cent', 'cents')  # without accents: "đồng" is "dong"
UNITS = MONEY_UNITS + ('lan', 'ngay', 'tuan', 'thang', 'nam', 'quy', 'gio', 'tieng', 'phut', 'buoi', 'bua', 'nguoi', 'khoan', 'giao dich', 'danh muc', 'muc', 'vi', 'ly', 'coc', 'mon',
                       'cai', 'chiec', 'goi', 'hoa don', 'luot')
NOT_NUMBERS = ('đồng ý', 'dong y', 'double check')  # phrases that hold a number word or a unit and are none: "không đồng ý", "double-check"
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
    """True when one of the words is a number as used (BUG-060): a word of NUMBER_WORDS anywhere, or a word of COUNTED_WORDS / WEAK_WORDS where the words around it make it one."""
    line = f" {' '.join(words)} "
    for phrase in NOT_NUMBERS:
        line = line.replace(f' {phrase} ', ' _ ')
    words = tuple(line.split())
    if any(has(words, word) for word in NUMBER_WORDS):
        return True
    folded = tuple(normalize(word) for word in words) + ('', '')
    for at, word in enumerate(words):
        before = words[at - 1] if at else ''
        if word not in COUNTED_WORDS + WEAK_WORDS or before == 'thứ':
            continue
        units = UNITS if word in COUNTED_WORDS else MONEY_UNITS
        paired = word in COUNTED_WORDS and folded[at + 1] and words[at + 1] in COUNTED_WORDS
        if before in ('gấp', 'x') or folded[at + 1] in units or f'{folded[at + 1]} {folded[at + 2]}' in units or paired:
            return True
    return False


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
