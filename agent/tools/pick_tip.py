# pick_tip(start, end, unit?, categoryIds?): the one tip that goes with "why did I spend more", from three numbered rules tried in order, the first that fits wins
# (docs/02 §2.11.2 A3, §2.11.3 "Tools"). The period and the categories the question names are the skill's (the model fills nothing: Tool.hidden), the budgets are those of today's month.
#   R2 category spike   the category whose spending rose most against the same days before, by at least 100.000 ₫ and at least half of what it was (it had spent something)
#   R3 pace over budget the budget whose month-end projection (pace(), from day 5) is over its limit, the one over by most
#   R5 top without one  the category that spent most in the period and has no budget this month
# A tip about a category that has no budget carries a card {kind: 'budget_tip', categoryId, limit} when a limit can be worked out: the median of its totals over
# the 3 months before, rounded up to 50.000 ₫ (suggest_budgets). The card is a proposal: nothing is written here, Express does that when the user taps.
from calendar import monthrange
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..money import money
from . import suggest_budgets
from .budgets import budget_rows
from .compare_periods import category_totals, percent, ranges
from .get_budget_pace import pace
from .registry import MAX_LIMIT
from .scope import MAX_TIME_MS, ObjectIdText, category_name, own_ids

SPIKE_MIN = 100_000  # R2: at least this much more than the same days before...
SPIKE_SHARE = 2  # ...and at least 1/2 of what they were (2 x the rise >= the before)
TEXT = {
    'vi': {'tip': 'Gợi ý',
           'r2': '{name} tăng {rise} (+{share}) so với cùng kỳ', 'r2_used': '; ngân sách đã dùng {used}%', 'r2_none': ' và chưa có ngân sách tháng này',
           'r2_card': ' và chưa có ngân sách; gợi ý đặt {limit}/tháng, theo mức 3 tháng trước',
           'r3': 'Ngân sách {name}: theo nhịp này cuối tháng ≈ {end}, vượt {over}', 'r3_day': '; mỗi ngày còn tối đa {per_day}',
           'r5': '{name} chi nhiều nhất ({total}) mà chưa có ngân sách', 'r5_none': ' tháng này', 'r5_card': '; gợi ý đặt {limit}/tháng, theo mức 3 tháng trước'},
    'en': {'tip': 'Tip',
           'r2': '{name} is up {rise} (+{share}) on the same days', 'r2_used': '; {used}% of its budget used', 'r2_none': ' and has no budget this month',
           'r2_card': ' and has no budget; suggested {limit}/month, from the 3 months before',
           'r3': 'Budget {name}: at this pace the month ends at about {end}, over by {over}', 'r3_day': '; at most {per_day} a day left',
           'r5': '{name} is the biggest spend ({total}) and has no budget', 'r5_none': ' this month', 'r5_card': '; suggested {limit}/month, from the 3 months before'},
}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')
    start: date  # a Vietnam day, YYYY-MM-DD
    end: date  # included
    unit: Literal['day', 'week', 'month', 'year'] | None = None  # from period.py, as compare_periods has it
    categoryIds: list[ObjectIdText] = Field(default_factory=list, max_length=20)  # the skill fills it from the categories the question names: the tip is then about them only

    @model_validator(mode='after')
    def in_order(self):
        if self.start > self.end:
            raise ValueError('start is after end')
        return self


def handle(ctx, args):
    (first, last), (before_first, before_last) = ranges(args.start, args.end, args.unit, ctx.today)
    asked = own_ids(ctx, 'categories', args.categoryIds)
    now, before = category_totals(ctx, first, last, 'expense', asked), category_totals(ctx, before_first, before_last, 'expense', asked)
    live = {row['_id']: row for row in ctx.db['categories'].find(
        {'userId': ctx.user_id, 'deletedAt': None, 'type': 'expense'}, {'name': 1, 'names': 1}, max_time_ms=MAX_TIME_MS)}
    month = f'{ctx.today:%Y-%m}'
    budgets, _ = budget_rows(ctx, month, args.categoryIds)
    budgeted = {row['categoryId']: row for row in budgets if row['categoryId'] is not None}
    limits = {row['categoryId']: row['suggested'] for row in suggest_budgets.handle(ctx, suggest_budgets.Args(month=month, top=MAX_LIMIT))[0]['suggestions']}
    language = ctx.language
    text = TEXT.get(language, TEXT['vi'])
    name = lambda cid: category_name(live[cid], language)

    def proposal(cid, rule, line, tail_card):
        """The tip's sentence and its card: with a limit the card is there and the sentence ends with it; without one the sentence only says there is no budget."""
        if str(cid) in limits:  # suggest_budgets names its categories by id text
            return line + text[tail_card].format(limit=money(limits[str(cid)], language)), {'kind': 'budget_tip', 'categoryId': str(cid), 'limit': limits[str(cid)]}
        return line + text[f'{rule}_none'], None

    spikes = sorted(((now[cid] - before[cid], str(cid), cid) for cid in now if cid in live and before.get(cid) and now[cid] - before[cid] >= SPIKE_MIN
                     and SPIKE_SHARE * (now[cid] - before[cid]) >= before[cid]), key=lambda spike: (-spike[0], spike[1]))
    over = sorted(((found['projectedEnd'] - budget['limit'], str(budget['categoryId']), budget, found) for budget in budgets
                   for found in [pace(budget['spent'], budget['limit'], ctx.today.day, monthrange(ctx.today.year, ctx.today.month)[1])]
                   if found and found['projectedEnd'] > budget['limit']), key=lambda hit: (-hit[0], hit[1]))  # the budget over by most first
    top = sorted(((now[cid], str(cid), cid) for cid in now if cid in live and cid not in budgeted and now[cid] > 0), key=lambda pair: (-pair[0], pair[1]))
    rule, line, card = None, None, None
    if spikes:
        rise, _, cid = spikes[0]
        line = text['r2'].format(name=name(cid), rise=money(rise, language), share=percent(rise, before[cid], language))
        if cid in budgeted:
            line += text['r2_used'].format(used=budgeted[cid]['percent'])
        else:
            line, card = proposal(cid, 'r2', line, 'r2_card')
        rule = 'R2'
    elif over:
        excess, _, budget, found = over[0]
        line = text['r3'].format(name=budget['name'], end=money(found['projectedEnd'], language), over=money(excess, language))
        line += text['r3_day'].format(per_day=money(found['perDay'], language)) if found['perDay'] is not None else ''
        rule = 'R3'
    elif top:
        total, _, cid = top[0]
        line, card = proposal(cid, 'r5', text['r5'].format(name=name(cid), total=money(total, language)), 'r5_card')
        rule = 'R5'
    # the label is the user's word only: the rule's code stays in the fact id and in `rule` (BUG-064)
    facts = [{'id': rule, 'label': text['tip'], 'display': line}] if rule else []
    return {'rule': rule, 'card': card}, facts
