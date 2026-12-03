# What the agent spends on Haiku (docs/02 §2.15.3, docs/03 §3.7 `modelUsage`): one row a Vietnam month and provider, raised by one atomic $inc upsert after every Haiku call that returned `usage`:
# the tokens, the dollars and the number of calls. The Health page shows the row; there is no limit and nothing reads it to refuse a call (the backstop is a spend limit in the Anthropic Console).
# A count that cannot be written never costs the answer: it is logged by class only.
import logging

from pymongo.errors import DuplicateKeyError

from .tools.period import VN

log = logging.getLogger('uvicorn.error')
PROVIDER = 'anthropic'
PER_MILLION = {'claude-haiku-5-5': (0.10, 0.50)}  # USD per million tokens, (input, output), for prompts up to 100K tokens (Anthropic's price list; docs/02 §2.14.6)
DEFAULT_PRICE = PER_MILLION['claude-haiku-5-5']  # a HAIKU_MODEL this table does not know is priced as Haiku 5.5


def cost(model, input_tokens, output_tokens):
    """The dollars of one call: tokens times the price of the model, per million."""
    price_in, price_out = PER_MILLION.get(model, DEFAULT_PRICE)
    return (input_tokens * price_in + output_tokens * price_out) / 1_000_000


class Usage:
    def __init__(self, db, now, model='claude-haiku-5-5'):
        self.db, self.now, self.model = db, now, model

    def month(self):
        """The Vietnam month of now, "2026-11": the day a call is made in Vietnam decides its month (23:59 on the last day is that month, 00:00 the next)."""
        return self.now().astimezone(VN).strftime('%Y-%m')

    def add(self, input_tokens, output_tokens, model=None):
        """Count one call that answered: one $inc upsert (two calls at once make one row and lose no count: a second insert that meets the unique index goes again as an update)."""
        change = {'$inc': {'inputTokens': input_tokens, 'outputTokens': output_tokens, 'usd': cost(model or self.model, input_tokens, output_tokens), 'calls': 1}}
        try:
            for attempt in range(2):
                try:
                    self.db['modelUsage'].update_one({'month': self.month(), 'provider': PROVIDER}, change, upsert=True)
                    return
                except DuplicateKeyError:
                    if attempt:
                        raise
        except Exception as failed:  # the answer is not lost for a count; the next call counts again
            log.error('node=usage error=%s', type(failed).__name__)
