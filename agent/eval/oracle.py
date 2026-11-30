# The expected numbers of the skill eval (docs/07 §7.9.6): a plain filter and a sum over the fixture's rows, written here and never taken from the tools, so a tool that
# is wrong cannot make its own test pass. A case names an oracle and its arguments (`{oracle: category_total, args: {category: Ăn uống, start: 2026-11-01, end: 2026-11-30}}`);
# every oracle takes the user's `Data` first and answers a whole number of dong. Days are Vietnam calendar days, both ends included; a row counts when it is confirmed and not deleted.
import unicodedata
from calendar import monthrange
from datetime import date

from ..tools.period import VN


def fold(text):
    """Lower case without accents: "Cà Phê" → "ca phe", the way a search matches."""
    return unicodedata.normalize('NFD', text.lower()).replace('đ', 'd').encode('ascii', 'ignore').decode()


def day_of(row):
    return row['at'].astimezone(VN).date()


def live(data, start=None, end=None, kind=None):
    """The confirmed, not deleted rows between two Vietnam days (a string or a date), of one type if asked."""
    start, end = (date.fromisoformat(str(day)) if day else None for day in (start, end))
    return [row for row in data.rows if row['status'] == 'confirmed' and not row['deleted'] and (not start or day_of(row) >= start) and (not end or day_of(row) <= end)
            and (not kind or row['type'] == kind)]


def income(data, start, end):
    return sum(row['amount'] for row in live(data, start, end, 'income'))


def expense(data, start, end):
    return sum(row['amount'] for row in live(data, start, end, 'expense'))


def net(data, start, end):
    return income(data, start, end) - expense(data, start, end)


def category_total(data, category, start, end):
    """What a category's own type came to: spending for Ăn uống, income for Lương."""
    return sum(row['amount'] for row in live(data, start, end, data.types[category]) if row['category'] == category)


def wallet_balance(data, wallet):
    """The opening balance plus every confirmed income minus every confirmed expense, with no date limit."""
    return data.wallets[wallet] + sum(row['amount'] if row['type'] == 'income' else -row['amount'] for row in live(data) if row['wallet'] == wallet)


def all_wallets(data):
    return sum(wallet_balance(data, wallet) for wallet in data.wallets)


def budget(data, month, category=None, part='limit'):
    """`part`: limit, spent (the month's confirmed expenses: the category's, or all of them for the overall budget) or left (limit minus spent)."""
    limit = next(b['limit'] for b in data.budgets if b['month'] == month and b['category'] == category)
    first = date.fromisoformat(f'{month}-01')
    last = first.replace(day=monthrange(first.year, first.month)[1])
    spent = sum(row['amount'] for row in live(data, first, last, 'expense') if category in (None, row['category']))
    return {'limit': limit, 'spent': spent, 'left': limit - spent}[part]


def biggest(data, start, end, place=1):
    """The amount of the `place`-th biggest expense of the period."""
    return sorted((row['amount'] for row in live(data, start, end, 'expense')), reverse=True)[place - 1]


def search(data, text, start, end, part='total'):
    """The rows of the period whose note holds `text`: their count, or their total (spending minus nothing: expenses only)."""
    found = [row for row in live(data, start, end, 'expense') if fold(text) in fold(row['note'])]
    return len(found) if part == 'count' else sum(row['amount'] for row in found)


def projected_end(data, month, category=None, day=25):
    """Where a budget's month ends at the pace so far: spent / day x days in the month, rounded half up, in whole numbers."""
    first = date.fromisoformat(f'{month}-01')
    spent = budget(data, month, category, 'spent')
    return (2 * spent * monthrange(first.year, first.month)[1] + day) // (2 * day)


ORACLES = {fn.__name__: fn for fn in (income, expense, net, category_total, wallet_balance, all_wallets, budget, biggest, search, projected_end)}


def value(data, spec):
    """The number a case's `{oracle: name, args: {...}}` stands for, for this user's data."""
    return ORACLES[spec['oracle']](data, **(spec.get('args') or {}))

