# What the agent spends on Haiku (docs/02 §2.14.2 "Haiku is available", §2.14.4, docs/03 §3.7 `modelUsage`): one row a Vietnam month and provider, raised by one atomic $inc upsert after every Haiku
# call that returned `usage`. The limit is `HAIKU_MONTHLY_USD`: from the row's `usd` reaching it Haiku is off until the month ends. A month that cannot be read counts as the limit reached
# (a spend we cannot see is not one we may add to), and a count that cannot be written never costs the answer: both are logged by class only.
import logging

from pymongo.errors import DuplicateKeyError

from .tools.period import VN
from .tools.scope import MAX_TIME_MS

log = logging.getLogger('uvicorn.error')
PROVIDER = 'anthropic'
PER_MILLION = {'claude-haiku-5-5': (0.10, 0.50)}  # USD per million tokens, (input, output), for prompts up to 100K tokens (Anthropic's price list; docs/02 §2.14.6)
DEFAULT_PRICE = PER_MILLION['claude-haiku-5-5']  # a HAIKU_MODEL this table does not know is priced as Haiku 5.5, the one the monthly limit was set for


def cost(model, input_tokens, output_tokens):
    """The dollars of one call: tokens times the price of the model, per million."""
    price_in, price_out = PER_MILLION.get(model, DEFAULT_PRICE)
    return (input_tokens * price_in + output_tokens * price_out) / 1_000_000


class Usage:
    def __init__(self, db, limit_usd, now, model='claude-haiku-5-5'):
        self.db, self.limit, self.now, self.model = db, limit_usd, now, model

    def month(self):
        """The Vietnam month of now, "2026-11": the day a call is made in Vietnam decides its month (23:59 on the last day is that month, 00:00 the next)."""
        return self.now().astimezone(VN).strftime('%Y-%m')

    def totals(self):
        """{month, inputTokens, outputTokens, usd} of this month; zeros with no row. Raises when the database cannot be read."""
        row = self.db['modelUsage'].find_one({'month': self.month(), 'provider': PROVIDER}, {'inputTokens': 1, 'outputTokens': 1, 'usd': 1}, max_time_ms=MAX_TIME_MS) or {}
        return {'month': self.month(), 'inputTokens': row.get('inputTokens', 0), 'outputTokens': row.get('outputTokens', 0), 'usd': row.get('usd', 0.0)}

    def available(self):
        """True while this month's spend is under the limit; False at or over it, and when the month cannot be read."""
        try:
            return self.totals()['usd'] < self.limit
        except Exception as failed:
            log.error('node=usage error=%s', type(failed).__name__)
            return False

    def add(self, input_tokens, output_tokens, model=None):
        """Count one call that answered: one $inc upsert (two calls at once make one row and lose no count: a second insert that meets the unique index goes again as an update)."""
        change = {'$inc': {'inputTokens': input_tokens, 'outputTokens': output_tokens, 'usd': cost(model or self.model, input_tokens, output_tokens)}}
        try:
            for attempt in range(2):
                try:
                    self.db['modelUsage'].update_one({'month': self.month(), 'provider': PROVIDER}, change, upsert=True)
                    return
                except DuplicateKeyError:
                    if attempt:
                        raise
        except Exception as failed:  # the answer is not lost for a count; the month is read again by the next call
            log.error('node=usage error=%s', type(failed).__name__)
