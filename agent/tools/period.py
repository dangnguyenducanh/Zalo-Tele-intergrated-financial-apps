# What a time phrase means on a given day (docs/02 §2.11.3 "period.py", docs/07 §7.9.2 "period rules").
# The phrase rules are a port of server/src/bot/period.js and both read shared/fixtures/period.json; what a phrase
# means against `today` (weeks Monday-Sunday, days in Asia/Ho_Chi_Minh) is in the same file under "ranges".
import calendar
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone

VN = timezone(timedelta(hours=7))  # Vietnam has no daylight saving: a fixed offset is the whole rule
UNIT_WORD = re.compile(r'(k|nghin|ngan|ng|tr|trieu|m|d|vnd)')  # a money unit written apart from its number: "45 k"
AFTER_DAYS = ('qua', 'truoc', 'nay')  # "7 ngày qua", "7 ngày trước", "7 ngày nay"
WORD_PHRASES = [
    ('day', ('hom', 'nay')), ('day', ('hom', 'qua')), ('day', ('hqua',)), ('day', ('yesterday',)),
    ('week', ('tuan', 'nay')), ('week', ('tuan', 'truoc')), ('week', ('cuoi', 'tuan')),
    ('month', ('thang', 'nay')), ('month', ('thang', 'truoc')),
]


def normalize(text):
    """Lower case without Vietnamese accents, for matching only: "Phở Đà Lạt" → "pho da lat"."""
    text = unicodedata.normalize('NFD', str(text or '').lower())
    return ' '.join(re.sub('[̀-ͯ]', '', text).replace('đ', 'd').split())


def words_of(line):
    """"+lương 15tr" → ['lương', '15tr']: the words of a line as typed, without the income marker."""
    return str(line or '').strip().removeprefix('+').split()


def to_key(word):
    """"Phở," → "pho": a word without accents and without punctuation around it."""
    return re.sub(r'^[^a-z0-9]+|[^a-z0-9]+$', '', normalize(word))


def plain(keys, i, shape='[0-9]+'):
    """The number at keys[i] when it is only digits of the given shape and no money unit follows it; else None."""
    if i < len(keys) and re.fullmatch(shape, keys[i]) and not (i + 1 < len(keys) and UNIT_WORD.fullmatch(keys[i + 1])):
        return int(keys[i])
    return None


def within(n, low, high):
    return n is not None and low <= n <= high


def has_accent(word):
    """"ngày" written with its accent, in either Unicode form: "ngay" alone is "at once"."""
    word = unicodedata.normalize('NFC', word).lower()
    return word.strip(''.join(c for c in set(word) if not c.isalnum())) == 'ngày'


def phrase_at(words, keys, i):
    """The phrase that starts at words[i]: (kind, length), or None."""
    def number(offset, shape='[0-9]+'):
        return plain(keys, i + offset, shape)

    def key(offset):
        return keys[i + offset] if i + offset < len(keys) else None

    if i == 0 and keys[0] == 'top' and within(number(1, '[0-9]{1,3}'), 1, 999):
        return 'top', 2
    if within(number(0, '[0-9]{1,3}'), 1, 366) and key(1) == 'ngay':
        follows = key(2) in AFTER_DAYS
        if follows or has_accent(words[i + 1]):
            return 'days', 3 if follows else 2
    if within(number(0, '[0-9]{1,2}'), 1, 50) and key(1) == 'khoan':
        return 'items', 2
    if keys[i] == 'thang' and within(number(1, '[0-9]{1,2}'), 1, 12):
        with_year = key(2) == 'nam' and within(plain(keys, i + 3, '[0-9]{4}'), 1900, 2099)
        return 'month', 4 if with_year else 2
    if keys[i] == 'thang' and within(number(1, '[0-9]{4}'), 2000, 2099):
        return 'year', 2
    if keys[i] == 'nam' and within(number(1, '[0-9]{4}'), 1900, 2099):
        return 'year', 2
    found = re.fullmatch(r'([0-9]{1,2})/([0-9]{1,2})(?:/[0-9]{4})?', keys[i])
    if found and within(int(found[1]), 1, 31) and within(int(found[2]), 1, 12):
        return 'date', 1
    for kind, sequence in WORD_PHRASES:
        if all(key(n) == word for n, word in enumerate(sequence)):
            return kind, len(sequence)
    return None


@dataclass
class PeriodSearch:
    phrases: list = field(default_factory=list)  # [{'kind', 'text'}], the words as typed
    indexes: set = field(default_factory=set)  # the positions of every word a phrase took
    rest: str = ''  # the other words, joined by one space


def find_period(words):
    """The phrases in a line's words, left to right."""
    keys = [to_key(word) for word in words]
    found = PeriodSearch()
    i = 0
    while i < len(words):
        phrase = phrase_at(words, keys, i)
        if phrase is None:
            i += 1
            continue
        kind, length = phrase
        found.phrases.append({'kind': kind, 'text': ' '.join(words[i:i + length])})
        found.indexes.update(range(i, i + length))
        i += length
    found.rest = ' '.join(word for n, word in enumerate(words) if n not in found.indexes)
    return found


@dataclass(frozen=True)
class Period:
    """Vietnam calendar days, both ends included. `unit` is day, week, month, year or days (a count that is no calendar
    unit); `name` says which phrase made it, so a reply can say "tháng này" or "hôm qua"."""
    start: date
    end: date
    unit: str
    name: str


def month_period(year, month, name):
    first = date(year, month, 1)
    return Period(first, (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1), 'month', name)


def monday(day):
    return day - timedelta(days=day.weekday())


def default_period(today, month=None):
    """The period of a question that names none: the month the request asks for ('YYYY-MM'), else this month."""
    year, number = (int(part) for part in month.split('-')) if month else (today.year, today.month)
    return month_period(year, number, 'this_month' if (year, number) == (today.year, today.month) else 'month')


def meaning(kind, text, today):
    """What one phrase stands for on `today`, or None for a date that does not exist (31/02)."""
    keys = [to_key(word) for word in text.split()]
    if kind == 'day':
        if keys == ['hom', 'nay']:
            return Period(today, today, 'day', 'today')
        yesterday = today - timedelta(days=1)  # hôm qua, hqua, yesterday
        return Period(yesterday, yesterday, 'day', 'yesterday')
    if kind == 'week':
        if keys == ['cuoi', 'tuan']:  # the latest Saturday-Sunday whose Saturday is not after today
            saturday = monday(today) + timedelta(days=5)
            saturday -= timedelta(days=7) if saturday > today else timedelta(0)
            return Period(saturday, saturday + timedelta(days=1), 'days', 'weekend')
        this = monday(today)
        first = this if keys[1] == 'nay' else this - timedelta(days=7)
        return Period(first, first + timedelta(days=6), 'week', 'this_week' if keys[1] == 'nay' else 'last_week')
    if kind == 'month':
        if keys[1] in ('nay', 'truoc'):
            this = month_period(today.year, today.month, 'this_month')
            if keys[1] == 'nay':
                return this
            before = this.start - timedelta(days=1)
            return month_period(before.year, before.month, 'last_month')
        number = int(keys[1])
        year = int(keys[3]) if len(keys) == 4 else today.year - (number > today.month)
        return month_period(year, number, 'month')
    if kind == 'year':
        year = int(keys[1])
        return Period(date(year, 1, 1), date(year, 12, 31), 'year', 'year')
    if kind == 'days':
        return Period(today - timedelta(days=int(keys[0]) - 1), today, 'days', 'days')
    if kind == 'date':
        day, month, *given = (int(part) for part in keys[0].split('/'))
        year = given[0] if given else today.year - ((month, day) > (today.month, today.day))
        try:
            return Period(date(year, month, day), date(year, month, day), 'day', 'date')
        except ValueError:
            return None
    return None  # items and top are counts, not periods


BASELINE = (('so', 'sanh', 'voi'), ('so', 'voi'), ('compared', 'to'), ('compare', 'to'), ('compare', 'with'), ('versus',), ('vs',))  # "so với tháng trước": the period to compare WITH


def phrase_starts(found):
    """Where each phrase of a PeriodSearch begins (an index into the words): a phrase takes the next words of `indexes` in order."""
    taken, starts, at = sorted(found.indexes), [], 0
    for phrase in found.phrases:
        starts.append(taken[at])
        at += len(phrase['text'].split())
    return starts


DATE_KEY = re.compile(r'([0-9]{1,2})/([0-9]{1,2})(?:/([0-9]{4}))?')
DASHED = re.compile(r'([0-9]{1,2}/[0-9]{1,2}(?:/[0-9]{4})?)[-–—](?=[0-9]{1,2}/[0-9]{1,2})')  # "1/11-15/11" written as one word
TO_WORDS = {'den', 'to', 'toi'}  # "đến", "to", "tới" between the two dates of a range
DASHES = {'-', '–', '—'}


def on_day(year, month, day):
    """The date, or the last day of its month when the day is past it: 31/11 is 30/11, 29/2 in a year that is not a leap year is 28/2."""
    return date(year, month, min(day, calendar.monthrange(year, month)[1]))


def range_from(words, keys, first, today):
    """The range a date at words[first] opens (BUG-055): "1/11 đến 15/11", "from 1/11 to 15/11", "1/11 - 15/11", "đến ngày 15/11", "đến nay"; both days included, a period of days
    named `range`. A day past its month's end is that month's last day ("đến 31/11" is 30/11). A year left out is the start's latest one not after today (as for one date, also before
    "đến nay": on 04/12/2026 "từ 20/12 đến nay" is 20/12/2025–04/12/2026); the end's
    is the start's, or the next when that makes the shorter range: "20/12 đến 5/1" crosses the new year, "15/11 đến 1/10" was typed the wrong way round and is 01/10–15/11.
    None when no date of a range follows."""
    at = first + 1
    if at >= len(keys) or not (keys[at] in TO_WORDS or words[at] in DASHES):
        return None
    at += 2 if at + 1 < len(keys) and keys[at + 1] == 'ngay' else 1
    now = at < len(keys) and (keys[at] in ('nay', 'today') or keys[at:at + 2] == ['hom', 'nay'])  # "đến nay", "đến hôm nay", "to today"
    if not now and (at >= len(keys) or not DATE_KEY.fullmatch(keys[at])):
        return None
    day1, month1, year1 = (int(part) if part else None for part in DATE_KEY.fullmatch(keys[first]).groups())
    day2, month2, year2 = (today.day, today.month, today.year) if now else (int(part) if part else None for part in DATE_KEY.fullmatch(keys[at]).groups())
    if not (1 <= day1 <= 31 and 1 <= day2 <= 31 and 1 <= month1 <= 12 and 1 <= month2 <= 12):
        return None
    try:
        if year1 is None:
            year1 = year2 - (month1 > month2) if year2 and not now else today.year - ((month1, day1) > (today.month, today.day))  # "đến nay": as for one date (T102)
        start = on_day(year1, month1, day1)
        if year2:
            end = on_day(year2, month2, day2)
        else:
            same, next_year = on_day(year1, month2, day2), on_day(year1 + 1, month2, day2)
            end = same if same >= start or start - same < next_year - start else next_year
    except ValueError:  # a year 0000
        return None
    return Period(min(start, end), max(start, end), 'days', 'range')


def period_in(text, today):
    """The period the first period phrase of `text` means on `today`, or None. A date that does not exist is skipped, and so is a phrase
    that follows "so với" (or "vs", "compared to"): it names what the question compares with, not what it asks about. A date that opens a range ("từ 1/11 đến 15/11")
    means the whole range (range_from)."""
    words = words_of(DASHED.sub(r'\1 - ', str(text or '')))
    keys, found = [to_key(word) for word in words], find_period(words)
    for phrase, first in zip(found.phrases, phrase_starts(found)):
        if any(tuple(keys[max(first - len(marker), 0):first]) == marker for marker in BASELINE):
            continue
        period = (phrase['kind'] == 'date' and range_from(words, keys, first, today)) or meaning(phrase['kind'], phrase['text'], today)
        if period:
            return period
    return None


def count_in(text):
    """The N of the first "top N" or "N khoản" in a question ("5 khoản chi lớn nhất tuần trước" → 5), else None."""
    for phrase in find_period(words_of(text)).phrases:
        if phrase['kind'] in ('top', 'items'):
            return int(re.search(r'[0-9]+', phrase['text'])[0])
    return None


def week_period(today):
    """This week, Monday to Sunday: what "tổng kết tuần" means when the question names no period."""
    return meaning('week', 'tuần này', today)


def day_period(today):
    """Today, the one day: what the evening digest is about."""
    return meaning('day', 'hôm nay', today)


def unit_of(period):
    """The unit compare_periods is told (the model never sets it): day, week, month or year as the period is; a weekend goes back by a
    week; a count of days (7 ngày qua) has none, so the dates decide."""
    return 'week' if period.name == 'weekend' else period.unit if period.unit in ('day', 'week', 'month', 'year') else None


def bounds(period):
    """[start, end) as aware UTC datetimes: Vietnam midnight of the first day to Vietnam midnight after the last."""
    first = datetime(period.start.year, period.start.month, period.start.day, tzinfo=VN)
    after = period.end + timedelta(days=1)
    return first.astimezone(timezone.utc), datetime(after.year, after.month, after.day, tzinfo=VN).astimezone(timezone.utc)
