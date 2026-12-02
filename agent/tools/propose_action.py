# propose_action(kind, args): the one tool that leads to a change, and it changes nothing (docs/02 §2.11.4 "C3, the model proposes, you tap"; docs/04 §4.11 "Proposals"). It checks the ids of a
# proposal against this user and this turn, writes the card's text itself (the model's words never reach the user), and inserts ONE `pendingActions` row that lives 10 minutes. Express shows
# the card (its `lang` is the language of the turn that made it: the confirm turn answers in it) and, on the user's tap, flips the row and runs the same service as the web; nothing here touches the app's collections (the agent's database role cannot).
# What it does not check, by decision D27: the change verb of the user's message and the amount of a budget. The limit here is whatever the model wrote; Express reads the user's own
# message with its parser, when it shows the card and again when the user taps, and refuses a limit that is not the amount the user typed. The agent keeps no second money parser.
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .. import texts
from ..money import money
from .budgets import OVERALL
from .list_transactions import label
from .scope import MAX_MONEY, MAX_TIME_MS, MonthText, NotYours, ObjectIdText, add_months, category_name, confirmed

LIFETIME = timedelta(minutes=10)  # a card is good for this long (the TTL index removes the row 10 minutes after that, docs/03 §3.7)
KINDS = ('set_budget', 'copy_budgets', 'delete_transaction')
INCOME = {'vi': ' (thu)', 'en': ' (income)'}  # a deleted income row is named as one: its label shows only the day, the category and the note
Limit = Annotated[int, Field(ge=1, le=MAX_MONEY, strict=True)]  # whole dong, as a budget is (server/src/models/Budget.js)


class BadMonth(Exception):
    """The month is not one a proposal may name (this month or the next; a copy goes from the month before its target)."""


class NotExpense(Exception):
    """A budget limits spending, so its category must be an expense category."""


class NotThisTurn(Exception):
    """The transaction is not one this turn's tools returned: the model may only point at a row it was shown."""


class SetBudget(BaseModel):
    model_config = ConfigDict(extra='forbid')
    categoryId: ObjectIdText | None  # None: the overall budget of the month
    month: MonthText
    limit: Limit  # the model's number: Express checks it against what the user typed (D27)


class CopyBudgets(BaseModel):
    model_config = ConfigDict(extra='forbid', populate_by_name=True)
    source: MonthText = Field(alias='from')
    to: MonthText


class DeleteTransaction(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: ObjectIdText


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['set_budget', 'copy_budgets', 'delete_transaction']
    args: SetBudget | CopyBudgets | DeleteTransaction

    @model_validator(mode='after')
    def args_fit_the_kind(self):
        if not isinstance(self.args, {'set_budget': SetBudget, 'copy_budgets': CopyBudgets, 'delete_transaction': DeleteTransaction}[self.kind]):
            raise ValueError('args do not fit the kind')
        return self


def month_name(month, language):
    """'2026-11' → 'tháng 11/2026' or 'November 2026'."""
    year, number = int(month[:4]), int(month[5:])
    return f'tháng {number}/{year}' if language == 'vi' else f'{texts.MONTHS_EN[number - 1]} {year}'


def only_near(ctx, month):
    """The proposal may name this month or the next (Vietnam time, from the request's `today`)."""
    this = f'{ctx.today:%Y-%m}'
    if month not in (this, add_months(this, 1)):
        raise BadMonth


def set_budget(ctx, args):
    only_near(ctx, args.month)
    if args.categoryId is None:
        name = OVERALL[ctx.language].lower()
    else:
        category = ctx.db['categories'].find_one({'_id': ObjectId(args.categoryId), 'userId': ctx.user_id, 'deletedAt': None}, {'type': 1, 'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)
        if category is None:
            raise NotYours
        if category.get('type') != 'expense':
            raise NotExpense
        name = category_name(category, ctx.language)
    month, shown = month_name(args.month, ctx.language), money(args.limit, ctx.language)
    summary = f'Đặt ngân sách {name} {month}: {shown}' if ctx.language == 'vi' else f'Set the {name} budget for {month}: {shown}'
    return {'categoryId': args.categoryId, 'month': args.month, 'limit': args.limit}, summary


def copy_budgets(ctx, args):
    only_near(ctx, args.to)
    if args.source != add_months(args.to, -1):
        raise BadMonth
    source, target = month_name(args.source, ctx.language), month_name(args.to, ctx.language)
    summary = f'Chép ngân sách {source} sang {target}' if ctx.language == 'vi' else f'Copy the budgets of {source} into {target}'
    return {'from': args.source, 'to': args.to}, summary


def delete_transaction(ctx, args):
    if args.id not in ctx.seen:
        raise NotThisTurn
    row = ctx.db['transactions'].find_one({**confirmed(ctx), '_id': ObjectId(args.id)}, {'amount': 1, 'type': 1, 'occurredAt': 1, 'categoryId': 1, 'note': 1}, max_time_ms=MAX_TIME_MS)
    if row is None:
        raise NotYours
    category = ctx.db['categories'].find_one({'userId': ctx.user_id, '_id': row.get('categoryId')}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS) or {}  # a deleted one too
    named = label(row, {row.get('categoryId'): category}, ctx.language) + (INCOME[ctx.language] if row['type'] == 'income' else '')
    shown = money(round(row['amount']), ctx.language)
    summary = f'Xoá giao dịch: {named}, {shown}' if ctx.language == 'vi' else f'Delete the transaction: {named}, {shown}'
    return {'id': args.id}, summary


BUILD = {'set_budget': set_budget, 'copy_budgets': copy_budgets, 'delete_transaction': delete_transaction}


def handle(ctx, args):
    """Checks the proposal and inserts its pending row. Returns ({'action': {id, kind, args, summary}}, []): the facts are empty, the card is the answer.
    A proposal that fails a check raises (the registry turns it into a step with ok: false) and nothing is inserted."""
    stored, summary = BUILD[args.kind](ctx, args.args)
    now = ctx.now or datetime.now(timezone.utc)
    row = {'userId': ctx.user_id, 'channel': ctx.channel, 'threadKey': ctx.thread_key, 'kind': args.kind, 'args': stored, 'summary': summary, 'lang': ctx.language, 'status': 'pending',
           'expiresAt': now + LIFETIME, 'createdAt': now}
    ctx.db['pendingActions'].insert_one(row)
    return {'action': {'id': str(row['_id']), 'kind': args.kind, 'args': stored, 'summary': summary}}, []
