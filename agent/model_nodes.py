# What the two graph nodes that may use the model do with it (docs/02 §2.11.3 `rewrite_question` and `decide`, §2.11.4): the gate, the two
# prompts' data and schemas, and what is checked about what comes back. The rules always run first and always have the last word on
# anything that is a fact: the model only picks among things retrieval offered (`choose`) or words a question that follows another
# one (`rewrite`), both through guided JSON whose enums are this user's own ids. Any failure returns None and the node does what it did before T63.
import logging
import re
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, create_model

from . import llm, model_input, prompts, texts
from .tools.period import meaning
from .tools.scope import category_name

log = logging.getLogger('uvicorn.error')  # ids, node names and error words only: never what was asked or answered
PERIOD_PHRASES = {'today': ('day', 'hôm nay'), 'yesterday': ('day', 'hôm qua'), 'this_week': ('week', 'tuần này'), 'last_week': ('week', 'tuần trước'),
                  'this_month': ('month', 'tháng này'), 'last_month': ('month', 'tháng trước')}  # the periods the model may name: our code works out their days
PERIODS = ('unspecified', *PERIOD_PHRASES)
MAX_IDS = 5  # categories or wallets one answer may name
MAX_ROWS = 60  # categories or wallets the model is shown; ponytail: a user with more has the first 60 in the enum, the rules link the rest
MAX_QUESTION = 200
DIGITS = re.compile(r'[0-9]+')
PREVIOUS_PERIOD = {'vi': 'Kỳ của câu hỏi trước', 'en': 'Period of the previous question'}
NAMED_PERIOD = {'vi': 'Kỳ trong câu hỏi', 'en': 'Period in the question'}


class Rewrite(BaseModel):
    model_config = ConfigDict(extra='forbid')
    question: str = Field(min_length=1, max_length=MAX_QUESTION)


def choice_model(codes, category_ids, wallet_ids):
    """The schema `decide` asks for, built per turn: the enums hold only the top skills of this question and this user's own ids, so the model cannot name
    anything else, and the same class validates what comes back."""
    ids = lambda values: (list[Literal[tuple(values)]], Field(max_length=MAX_IDS)) if values else (list[str], Field(max_length=0))
    return create_model('Choice', __config__=ConfigDict(extra='forbid'), skill=(Literal[tuple(codes)], ...), categoryIds=ids(category_ids), walletIds=ids(wallet_ids),
                        period=(Literal[PERIODS], ...))


def model_open(state, deps):
    """The model gate as the agent service sees it (docs/02 §2.11.4): Express allowed the model (`allowLlm` already holds ASSISTANT_ENABLED, the admin switch, the
    user's "Trợ lý" switch and the channel), the turn is not blocked (the daily cap), the user's own switch is on here too, the turn has time left, and vLLM
    answers its health check. Cheapest first, the health check last, so a closed gate never touches the model. Closed or broken: the rules answer."""
    if deps.chat_model is None or not state['allowLlm'] or state['blocked'] or not (state['user'] or {}).get('assistantOn', True):
        return False
    if state['deadline'] - time.monotonic() < llm.MIN_LEFT:
        return False
    try:
        return bool(deps.chat_model.healthy())
    except Exception:
        return False


def call(state, deps, node, task, schema, user):
    """One model call for `node` with its prompt in the user's language; None when it failed, with the reason (a short word) in the log."""
    try:
        return deps.chat_model.ask(task, schema, prompts.load(node, state['language']), user, state['deadline'])
    except Exception as failed:
        log.error('request=%s node=%s error=%s', state['turnId'], node, getattr(failed, 'reason', type(failed).__name__))
        return None


def rewrite(state, deps, carried):
    """(question, tokens): the follow-up as a question that stands alone, from what the previous turn carried, and the (prompt, completion) tokens the call
    used. `question` is None when the model failed, or when it wrote a number the user never wrote (a period or a count is read from the question by
    the rules, so a number of its own would change the answer); `tokens` is None when it failed."""
    language = state['language']
    previous = {'question': carried['question'], 'skill': carried['skill'].label_vi if language == 'vi' else carried['skill'].label_en,
                'categories': [category_name(row, language) for row in carried['categories']], 'wallets': [row['name'] for row in carried['wallets']]}
    period = [{'id': 'period', 'label': PREVIOUS_PERIOD[language], 'display': texts.span(carried['period'])}] if carried['period'] else []
    answer = call(state, deps, 'rewrite_question', 'rewrite', Rewrite, model_input.to_model(question=state['text'], previous=previous, facts=period))
    if answer is None:
        return None, None
    question = model_input.clean(answer.value.question)
    allowed = set(DIGITS.findall(f"{state['text']} {carried['question']}"))
    return (question if question and set(DIGITS.findall(question)) <= allowed else None), (answer.prompt_tokens, answer.completion_tokens)


def choose(state, deps, skills):
    """The model's pick among the top 3 skills of a `choose`, or None. Returns {skill, tokens, state}: `state` is what changes in the turn's state: the linked
    rows (the model's ids are added to what the words linked, once each, and a tie they settle is no tie), and the period when the words named none.
    The words always win: a period or a row they named is never replaced."""
    language = state['language']
    codes = [candidate['code'] for candidate in state['candidates'][:3]]
    categories, wallets = state['categories'][:MAX_ROWS], state['wallets'][:MAX_ROWS]
    schema = choice_model(codes, [str(row['_id']) for row in categories], [str(row['_id']) for row in wallets])
    named = [{'id': 'period', 'label': NAMED_PERIOD[language], 'display': texts.describe(state['period'], language)}] if state['periodNamed'] else []
    user = model_input.to_model(
        question=state['standalone'],
        skills=[{'code': code, 'label': skills[code].label_vi if language == 'vi' else skills[code].label_en, 'description': skills[code].description} for code in codes],
        categories=[{'id': str(row['_id']), 'name': category_name(row, language)} for row in categories], wallets=[{'id': str(row['_id']), 'name': row['name']} for row in wallets], facts=named)
    answer = call(state, deps, 'decide', 'choose', schema, user)
    if answer is None:
        return None
    pick = answer.value
    rows = {('category', str(row['_id'])): {'kind': 'category', 'id': str(row['_id']), 'name': category_name(row, language), 'type': row.get('type')} for row in categories}
    rows |= {('wallet', str(row['_id'])): {'kind': 'wallet', 'id': str(row['_id']), 'name': row['name']} for row in wallets}
    chosen = [('category', i) for i in dict.fromkeys(pick.categoryIds)] + [('wallet', i) for i in dict.fromkeys(pick.walletIds)]
    linked = {(entity['kind'], entity['id']) for entity in state['entities']}
    change = {'entities': [*state['entities'], *(rows[key] for key in chosen if key not in linked)],
              'ties': [tie for tie in state['ties'] if not any((entity['kind'], entity['id']) in chosen for entity in tie['entities'])]}
    if pick.period != 'unspecified' and not state['periodNamed']:
        period = meaning(*PERIOD_PHRASES[pick.period], state['today'])
        change |= {'period': period, 'periodNamed': True}
    return {'skill': pick.skill, 'tokens': (answer.prompt_tokens, answer.completion_tokens), 'state': change}
