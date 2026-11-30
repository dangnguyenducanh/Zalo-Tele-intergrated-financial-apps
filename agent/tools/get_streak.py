# get_streak(): how many Vietnam days in a row the user logged something (docs/02 §2.11.2 B1, §2.11.3 "Tools"). A day is logged when it has a confirmed row
# (a draft is not logging yet, a deleted row is gone). The run is counted back from today; while today has nothing yet it is counted from yesterday, because
# the day is not over and the run is still alive. Rows after today are ignored.
from datetime import date, timedelta

from pydantic import BaseModel, ConfigDict

from .get_period_summary import day_start
from .scope import MAX_TIME_MS, confirmed

TEXT = {'vi': {'label': 'Chuỗi ghi chép', 'one': '{n} ngày', 'many': '{n} ngày'}, 'en': {'label': 'Logging streak', 'one': '{n} day', 'many': '{n} days'}}


class Args(BaseModel):
    model_config = ConfigDict(extra='forbid')  # nothing for the model to fill


def handle(ctx, args):
    # One document per day that has a row, grouped by the Vietnam day.
    # ponytail: reads every logged day of the user (a few hundred a year); a lower bound on the date if a ledger ever has decades of daily rows.
    rows = ctx.db['transactions'].aggregate([
        {'$match': {**confirmed(ctx), 'occurredAt': {'$lt': day_start(ctx.today + timedelta(days=1))}}},
        {'$group': {'_id': {'$dateToString': {'format': '%Y-%m-%d', 'date': '$occurredAt', 'timezone': '+07:00'}}}}], maxTimeMS=MAX_TIME_MS)
    logged = {date.fromisoformat(row['_id']) for row in rows}
    day, days = (ctx.today if ctx.today in logged else ctx.today - timedelta(days=1)), 0
    while day in logged:
        days, day = days + 1, day - timedelta(days=1)
    text = TEXT.get(ctx.language, TEXT['vi'])
    return {'days': days, 'loggedToday': ctx.today in logged}, [{'id': 'streak', 'label': text['label'], 'display': text['one' if days == 1 else 'many'].format(n=days)}]
