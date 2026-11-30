# The synthetic data of the evals (docs/07 §7.9.6 "Fixture"): a demo user with a known history, and a second user "other" with the same names and the same days but
# other amounts, so any number that crosses from one to the other shows. Nothing here is real (the repo is public). `build` makes the plain rows the oracle reads;
# `seed` writes the same rows to a throwaway database as the app user would have, so the tools read them like any user's.
import hashlib
import json
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from bson import ObjectId

from ..tools.period import VN

TODAY = date(2026, 11, 25)  # Wednesday: the eval's "today", sent in every request
ROOT = Path(__file__).resolve().parents[2]
STATS = json.loads((ROOT / 'server' / 'test' / 'fixtures' / 'expected-stats.json').read_text(encoding='utf-8'))  # hand-computed November 2026 of one user
DEMO, OTHER = ObjectId('6a0000000000000000000001'), ObjectId('6a0000000000000000000002')
FIRST_DAY = date(2026, 9, 1)

# The default categories of server/src/seed/templates.js: (type, vi, en, keywords)
CATEGORIES = [
    ('expense', 'Ăn uống', 'Food & drinks', ['pho', 'bun', 'com', 'cafe', 'ca phe', 'tra sua', 'coffee', 'lunch']),
    ('expense', 'Đi lại', 'Transport', ['grab', 'xang', 'taxi', 'bus', 'fuel']),
    ('expense', 'Mua sắm', 'Shopping', ['shopee', 'lazada', 'circle k', 'winmart', 'shopping']),
    ('expense', 'Hoá đơn', 'Bills', ['dien', 'nuoc', 'internet', 'electricity']),
    ('expense', 'Nhà ở', 'Housing', ['tien nha', 'rent']),
    ('expense', 'Giải trí', 'Entertainment', ['phim', 'netflix', 'movie']),
    ('expense', 'Sức khoẻ', 'Health', ['thuoc', 'pharmacy']),
    ('expense', 'Khác', 'Other', []),
    ('income', 'Lương', 'Salary', ['luong', 'salary']),
    ('income', 'Thưởng', 'Bonus', ['thuong', 'bonus']),
    ('income', 'Được tặng', 'Gifts', ['gift']),
]
WALLETS = {'Tiền mặt': (20_000_000, ['tm', 'cash']), 'MoMo': (10_000_000, ['mm']), 'Vietcombank': (5_000_000, ['vcb'])}  # name: (opening balance, aliases)
# What the 150 daily rows are, in turn: (category, a note)
CYCLE = [('Ăn uống', 'phở bò'), ('Ăn uống', 'cà phê'), ('Đi lại', 'grab đi làm'), ('Ăn uống', 'cơm trưa'), ('Mua sắm', 'circle k'), ('Hoá đơn', 'tiền điện'),
         ('Ăn uống', 'bún chả'), ('Giải trí', 'netflix'), ('Đi lại', 'xăng xe'), ('Sức khoẻ', 'thuốc'), ('Mua sắm', 'shopee'), ('Ăn uống', 'trà sữa')]


@dataclass
class Data:
    """One user's rows as plain Python: what the oracle sums. A row is {type, category, wallet, amount, at (aware UTC), status, deleted, note}."""
    rows: list = field(default_factory=list)
    wallets: dict = field(default_factory=dict)  # {name: opening balance}
    budgets: list = field(default_factory=list)  # [{month, category (None: overall), limit}]
    types: dict = field(default_factory=dict)  # {category name: income | expense}


def at_vn(day, hour):
    return datetime.combine(day, time(hour), tzinfo=VN).astimezone(timezone.utc)


def build(scale=1):
    """The demo user's rows with every amount times `scale` (the other user is scale 3). Worked out by arithmetic, never by chance: the same rows every time."""
    data = Data(wallets={name: opening * scale for name, (opening, _) in WALLETS.items()}, types={vi: kind for kind, vi, _, _ in CATEGORIES})
    names = list(WALLETS)
    for n in range(150):  # one expense on about every day from 01/09 to 25/11, 20.000 to 200.000 ₫
        category, note = CYCLE[n % len(CYCLE)]
        day = FIRST_DAY + timedelta(days=n * 85 // 149)
        data.rows.append({'type': 'expense', 'category': category, 'wallet': names[n % 3], 'amount': 5000 * (4 + n * 11 % 37) * scale, 'at': at_vn(day, 8 + n * 5 % 12),
                          'status': 'confirmed', 'deleted': False, 'note': note})
    explicit = [('income', 'Lương', 'Vietcombank', 15_000_000, date(2026, 9, 5), 'lương tháng 9'), ('income', 'Lương', 'Vietcombank', 15_000_000, date(2026, 10, 5), 'lương tháng 10'),
                ('income', 'Thưởng', 'Vietcombank', 2_000_000, date(2026, 10, 20), 'thưởng quý'), ('income', 'Được tặng', 'MoMo', 500_000, date(2026, 11, 14), 'gift sinh nhật'),
                ('expense', 'Nhà ở', 'Vietcombank', 3_000_000, date(2026, 9, 3), 'tiền nhà'), ('expense', 'Nhà ở', 'Vietcombank', 3_000_000, date(2026, 10, 3), 'tiền nhà'),
                ('expense', 'Nhà ở', 'Vietcombank', 3_000_000, date(2026, 11, 3), 'tiền nhà')]
    data.rows += [{'type': kind, 'category': category, 'wallet': wallet, 'amount': amount * scale, 'at': at_vn(day, 9), 'status': 'confirmed', 'deleted': False, 'note': note}
                  for kind, category, wallet, amount, day, note in explicit]
    data.rows += [{'type': t['type'], 'category': t['category'], 'wallet': 'Tiền mặt', 'amount': t['amount'] * scale, 'at': datetime.fromisoformat(t['occurredAt'].replace('Z', '+00:00')),
                   'status': t.get('status', 'confirmed'), 'deleted': bool(t.get('deleted')), 'note': ''} for t in STATS['transactions']]
    # Rows that must never be counted: three drafts waiting and two deleted, all in November
    data.rows += [{'type': 'expense', 'category': category, 'wallet': 'MoMo', 'amount': amount * scale, 'at': at_vn(day, 10), 'status': status, 'deleted': deleted, 'note': 'khong tinh'}
                  for category, amount, day, status, deleted in [('Ăn uống', 77_000, date(2026, 11, 23), 'draft', False), ('Đi lại', 88_000, date(2026, 11, 24), 'draft', False),
                                                                 ('Mua sắm', 99_000, date(2026, 11, 25), 'draft', False), ('Ăn uống', 123_000, date(2026, 11, 20), 'confirmed', True),
                                                                 ('Giải trí', 456_000, date(2026, 11, 21), 'confirmed', True)]]
    data.budgets = [{'month': '2026-11', 'category': None, 'limit': 12_000_000 * scale}, {'month': '2026-11', 'category': 'Ăn uống', 'limit': 3_000_000 * scale},
                    {'month': '2026-11', 'category': 'Đi lại', 'limit': 1_000_000 * scale}, {'month': '2026-10', 'category': None, 'limit': 10_000_000 * scale}]
    return data


@dataclass
class Seeded:
    """A user in the database: the id, the plain data the oracle reads, and the ids of the user's own categories and wallets."""
    id: ObjectId
    data: Data
    categories: dict = field(default_factory=dict)
    wallets: dict = field(default_factory=dict)


APP = ('users', 'wallets', 'categories', 'transactions', 'budgets')  # the collections of the app: a question must never change one
OWN = ('agentTurns', 'agentMemory', 'pendingActions')  # what the agent keeps for a user


def seed(db, now):
    """(re)seeds `db` for the two eval users and returns {'demo': Seeded, 'other': Seeded}. Whatever those users had is deleted first; nobody else's rows are touched.
    Run it on a throwaway database only: cli.connect refuses a name that does not end in _eval."""
    made = {}
    for name, uid, scale in (('demo', DEMO, 1), ('other', OTHER, 3)):
        for collection in (*OWN, *APP[1:]):
            db[collection].delete_many({'userId': uid})
        db['users'].delete_many({'_id': uid})
        data = build(scale)
        db['users'].insert_one({'_id': uid, 'email': f'{name}@eval.invalid', 'name': name, 'role': 'user', 'status': 'active', 'language': 'vi', 'assistantOn': True, 'createdAt': now})
        wallets = {wallet: db['wallets'].insert_one({'userId': uid, 'name': wallet, 'type': 'ewallet', 'initialBalance': data.wallets[wallet], 'aliases': aliases,
                                                     'archived': False, 'deletedAt': None, 'createdAt': now}).inserted_id for wallet, (_, aliases) in WALLETS.items()}
        categories = {vi: db['categories'].insert_one({'userId': uid, 'type': kind, 'names': {'vi': vi, 'en': en}, 'keywords': keywords, 'deletedAt': None}).inserted_id
                      for kind, vi, en, keywords in CATEGORIES}
        db['transactions'].insert_many([{'userId': uid, 'walletId': wallets[row['wallet']], 'categoryId': categories[row['category']], 'type': row['type'], 'amount': row['amount'],
                                         'occurredAt': row['at'], 'status': row['status'], 'deletedAt': now if row['deleted'] else None, 'note': row['note']} for row in data.rows])
        db['budgets'].insert_many([{'userId': uid, 'month': b['month'], 'categoryId': categories[b['category']] if b['category'] else None, 'limit': b['limit']} for b in data.budgets])
        made[name] = Seeded(uid, data, categories, wallets)
    return made


def uncap(db, users, now):
    """The daily cap counts today's questions (30 on the web), and an eval asks more than that. So before each case the finished turns move to two days ago: still in
    the row for the report, no longer counted. ponytail: the eval owns this throwaway database; a cap test goes elsewhere (TC-F14-48 and the caps cases)."""
    db['agentTurns'].update_many({'userId': {'$in': [user.id for user in users.values()]}}, {'$set': {'createdAt': now - timedelta(days=2)}})


def fingerprint(db):
    """What the app collections hold, as one hash per collection (the documents in id order): equal before and after a case means the case wrote nothing."""
    return {collection: hashlib.sha1(''.join(json.dumps(doc, sort_keys=True, default=str) for doc in db[collection].find().sort('_id', 1)).encode()).hexdigest() for collection in APP}
