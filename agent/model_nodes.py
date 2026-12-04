# What the graph nodes that may use the model do with it (docs/02 §2.11.3 `rewrite_question`, `decide` and `generate_answer`, §2.11.4): the gate, the prompts' data and
# schemas, and what is checked about what comes back. The rules always run first and always have the last word on anything that is a fact: the model only picks among
# things retrieval offered (`choose`), words a question that follows another one (`rewrite`), picks one of the 6 closest read tools in agent mode (`pick_tool`: our code
# builds the arguments from its enums) or words the facts of agent mode (`word`: the guard of guard.py checks it); all but the last through guided JSON whose enums are
# this user's own ids. Any failure returns None and the node does what it did without the model.
import logging
import re
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, create_model

from . import llm, model_input, prompts, routing, texts
from .routing import cosine
from .tools.period import meaning
from .tools.propose_action import KINDS
from .tools.scope import MAX_MONEY, category_name

log = logging.getLogger('uvicorn.error')  # ids, node names and error words only: never what was asked or answered
PERIOD_PHRASES = {'today': ('day', 'hôm nay'), 'yesterday': ('day', 'hôm qua'), 'this_week': ('week', 'tuần này'), 'last_week': ('week', 'tuần trước'),
                  'this_month': ('month', 'tháng này'), 'last_month': ('month', 'tháng trước')}  # the periods the model may name: our code works out their days
PERIODS = ('unspecified', *PERIOD_PHRASES)
MONTHS = ('this_month', 'next_month')  # the months a proposal may name (propose_action checks them again)
MAX_IDS = 5  # categories or wallets one answer may name
MAX_ROWS = 60  # categories or wallets the model is shown; ponytail: a user with more has the first 60 in the enum, the rules link the rest
MAX_QUESTION = 200
OFFERED = 6  # the tools of agent mode shown to the model: the closest to the question (docs/02 §2.11.4 "Embedding space")
SMALL_TALK = 'tro_chuyen'  # the skill of greetings, "who are you" and advice (T90): its wording has its own prompt
ANSWER = 'answer'  # the `tool` of a step that says the facts are enough
FLOWS = ('expense', 'income', 'both')
MEASURES = ('sum', 'count', 'avg', 'max', 'net', 'avg_per_day')  # the typed query's (query_transactions); the model names them, our code builds the query
GROUPS = ('none', 'category', 'wallet', 'day', 'week', 'month', 'weekday')
MAX_WORDING = 600  # characters of the model's wording of an answer
DIGITS = re.compile(r'[0-9]+')
PREVIOUS_PERIOD = {'vi': 'Kỳ của câu hỏi trước', 'en': 'Period of the previous question'}
NAMED_PERIOD = {'vi': 'Kỳ trong câu hỏi', 'en': 'Period in the question'}
BOUND = 'Only the transactions of {} this amount in dong, when the question says so ("trên 500k", "under 1m"), as the user typed it; 0 when it does not.'


class Rewrite(BaseModel):
    model_config = ConfigDict(extra='forbid')
    question: str = Field(min_length=1, max_length=MAX_QUESTION)


class Language(BaseModel):
    """What `detect_language` answers (docs/02 §2.14.1): the language of the user's message. Anything else is not an answer."""
    model_config = ConfigDict(extra='forbid')
    lang: Literal['vi', 'en']


class Wording(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: str = Field(min_length=1, max_length=MAX_WORDING)


def id_list(values):
    """The field of a list of this user's ids: an enum of them (at most MAX_IDS), or an empty list when the user has none."""
    return (list[Literal[tuple(values)]], Field(max_length=MAX_IDS)) if values else (list[str], Field(max_length=0))


def choice_model(codes, category_ids, wallet_ids):
    """The schema `decide` asks for, built per turn: the enums hold only the top skills of this question and this user's own ids, so the model cannot name
    anything else, and the same class validates what comes back."""
    return create_model('Choice', __config__=ConfigDict(extra='forbid'), skill=(Literal[tuple(codes)], ...), categoryIds=id_list(category_ids), walletIds=id_list(wallet_ids),
                        period=(Literal[PERIODS], ...))


def step_model(tools, category_ids, wallet_ids, transaction_ids=None):
    """The schema of one round of agent mode: `tool` is one of the offered tools or `answer`, the ids are this user's own, and the period, flow, measure and grouping are
    enums, so the model writes no date, no id of another user and no query. `extra='forbid'`: a `userId` or a `token` in its reply fails validation.
    `minAmount` and `maxAmount` (BUG-061) are the bound the question puts on the amount, 0 for none: graph.agent_args keeps one only when it is an amount the user typed (as D27 checks a limit),
    and the words' own bound wins over it (routing.amount_bounds).
    With `transaction_ids` (a list, maybe empty: the proposal skill, T68) it also says what to propose: the `kind` (or none), which of the two months, the `limit` of a budget
    (the one number the model writes: Express checks it against the user's own words, D27) and at most one transaction, from the ids this turn's tools returned."""
    fields = dict(tool=(Literal[(*tools, ANSWER)], ...), categoryIds=id_list(category_ids), walletIds=id_list(wallet_ids),
                  period=(Literal[PERIODS], ...), type=(Literal[FLOWS], ...), measure=(Literal[MEASURES], ...), groupBy=(Literal[GROUPS], ...),
                  minAmount=(int, Field(0, ge=0, le=MAX_MONEY, strict=True, description=BOUND.format('at least'))),
                  maxAmount=(int, Field(0, ge=0, le=MAX_MONEY, strict=True, description=BOUND.format('at most'))))
    if transaction_ids is not None:
        fields |= dict(kind=(Literal[('none', *KINDS)], ...), month=(Literal[MONTHS], ...), limit=(int, Field(ge=0, le=MAX_MONEY, strict=True)),
                       transactionIds=(list[Literal[tuple(transaction_ids)]], Field(max_length=1)) if transaction_ids else (list[str], Field(max_length=0)))
    return create_model('Step', __config__=ConfigDict(extra='forbid'), **fields)


def model_open(state, deps):
    """The model gate as the agent service sees it (docs/02 §2.11.4, §2.15.2): Express allowed the model (`allowLlm` already holds ASSISTANT_ENABLED, the admin switch, the
    user's "Trợ lý" switch and the channel), the turn is not blocked (the daily cap), the user's own switch is on here too, the turn has time left, and there is a key to ask Haiku with.
    Cheapest first, so a closed gate never touches the model. Closed or broken: the rules answer."""
    models = state.get('haiku')
    if models is None or not state['allowLlm'] or state['blocked'] or not (state['user'] or {}).get('assistantOn', True):
        return False
    if state['deadline'] - time.monotonic() < llm.MIN_LEFT:
        return False
    try:
        return bool(models.open())
    except Exception:
        return False


def call(state, deps, node, task, schema, user, prompt=None, **options):
    """One model call for `node` with its prompt (`prompt`, else the node's: one English text for both languages); None when Haiku failed, with the reason (a short word) in the log. The trace
    keeps what was sent and what came back (llm.HaikuTurn). `options` are the `max_tokens` and `call_seconds` of the call."""
    try:
        return state['haiku'].ask(task, schema, prompts.load(prompt or node), user, state['deadline'], **options)
    except Exception as failed:
        log.error('request=%s node=%s error=%s', state['turnId'], node, getattr(failed, 'reason', type(failed).__name__))
        return None


def who(state):
    """What a turn's row keeps of the model that answered last: its served name and provider."""
    return {'model': state['haiku'].model, 'provider': state['haiku'].provider}


def rewrite(state, deps, carried):
    """(question, tokens): the follow-up as a question that stands alone, from what the previous turn carried, and the (prompt, completion) tokens the call
    used. `question` is None when the model failed, or when it wrote a number the user never wrote (a period or a count is read from the question by
    the rules, so a number of its own would change the answer); `tokens` is None when it failed."""
    language = state['lang']
    previous = {'question': carried['question'], 'skill': carried['skill'].label_vi if language == 'vi' else carried['skill'].label_en,
                'categories': [category_name(row, language) for row in carried['categories']], 'wallets': [row['name'] for row in carried['wallets']]}
    period = [{'id': 'period', 'label': PREVIOUS_PERIOD[language], 'display': texts.span(carried['period'])}] if carried['period'] else []
    answer = call(state, deps, 'rewrite_question', 'rewrite', Rewrite, model_input.to_model(question=state['text'], reply_language=language, previous=previous, facts=period))
    if answer is None:
        return None, None
    question = model_input.clean(answer.value.question)
    allowed = set(DIGITS.findall(f"{state['text']} {carried['question']}"))
    return (question if question and set(DIGITS.findall(question)) <= allowed else None), (answer.prompt_tokens, answer.completion_tokens)


def add_picked(state, pick):
    """What the model's ids add to the turn: the rows the words linked, then its categories and wallets (once each, the user's own: its enums hold no other), and a tie
    they settle is no tie. {entities, ties}."""
    language = state['lang']
    rows = {('category', str(row['_id'])): {'kind': 'category', 'id': str(row['_id']), 'name': category_name(row, language), 'type': row.get('type')} for row in state['categories'][:MAX_ROWS]}
    rows |= {('wallet', str(row['_id'])): {'kind': 'wallet', 'id': str(row['_id']), 'name': row['name']} for row in state['wallets'][:MAX_ROWS]}
    chosen = [('category', i) for i in dict.fromkeys(pick.categoryIds)] + [('wallet', i) for i in dict.fromkeys(pick.walletIds)]
    linked = {(entity['kind'], entity['id']) for entity in state['entities']}
    return {'entities': [*state['entities'], *(rows[key] for key in chosen if key not in linked)],
            'ties': [tie for tie in state['ties'] if not any((entity['kind'], entity['id']) in chosen for entity in tie['entities'])]}


def choose(state, deps, skills):
    """The model's pick among the top 3 skills of a `choose`, or None. Returns {skill, tokens, state, pick}: `pick` is what it answered (the trace keeps its arguments), `state` is what changes in the turn's state: the linked
    rows (the model's ids are added to what the words linked, once each, and a tie they settle is no tie), and the period when the words named none.
    The words always win: a period or a row they named is never replaced."""
    language = state['lang']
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
    change = add_picked(state, pick)
    if pick.period != 'unspecified' and not state['periodNamed']:
        period = meaning(*PERIOD_PHRASES[pick.period], state['today'])
        change |= {'period': period, 'periodNamed': True}
    return {'skill': pick.skill, 'tokens': (answer.prompt_tokens, answer.completion_tokens), 'state': change, 'pick': pick}


def closest_tools(skill, deps, vector, count=OFFERED):
    """The names of `count` of the skill's tools closest to the question: the cosine of the tool's embedding (made at start: `deps.tool_vectors`) with the question's, ties by
    name. Without a question vector or a tool's vector the first ones of the skill's list are offered."""
    names = [tool.name for tool in skill.tools if deps.registry.tools[tool.name].enabled]  # a tool an admin turned off is not offered
    if vector is None or any(name not in deps.tool_vectors for name in names):
        return names[:count]
    return sorted(names, key=lambda name: (-cosine(vector, deps.tool_vectors[name]), name))[:count]


def candidates(state):
    """The ids a delete may name: those the turn's last read returned, or only the first of them when the words ask for the newest ("cuối cùng", "latest": the rows come newest
    first, and the model could not tell which is "the last one")."""
    reads = [call for call in state['toolCalls'] if call.get('ids') is not None or call['tool'] == 'list_transactions']
    shown = list(reads[-1].get('ids') or []) if reads else []
    return shown[:1] if shown and routing.asks_for_latest(state['standalone']) else shown


def pick_tool(state, deps, tools, proposing=False):
    """The model's next round in agent mode, or None when it failed or answered outside its enums: {pick, tokens}. It sees the question, the offered tools' names and descriptions,
    this user's own categories and wallets (at most 60 of each), the period the question names and the facts the rounds before found. Its `period` and ids only fill
    what the words left open: graph.agent_args works the tool's arguments out. `proposing` (the skill de_xuat_thao_tac, T68): its own prompt, and the schema also holds
    the proposal's fields, with the transactions the earlier rounds returned as the only ids it may name (a fact there carries its transaction's id)."""
    language = state['lang']
    categories, wallets = state['categories'][:MAX_ROWS], state['wallets'][:MAX_ROWS]
    shown = candidates(state) if proposing else None
    schema = step_model(tools, [str(row['_id']) for row in categories], [str(row['_id']) for row in wallets], shown)
    named = [{'id': 'period', 'label': NAMED_PERIOD[language], 'display': texts.describe(state['period'], language)}] if state['periodNamed'] else []
    user = model_input.to_model(
        question=state['standalone'], tools=[{'name': name, 'description': deps.registry.tools[name].description} for name in tools],
        categories=[{'id': str(row['_id']), 'name': category_name(row, language)} for row in categories], wallets=[{'id': str(row['_id']), 'name': row['name']} for row in wallets],
        facts=[*named, *state['facts']])
    answer = call(state, deps, 'decide', 'step', schema, user, prompt='decide_propose' if proposing else 'decide_agent')
    return None if answer is None else {'pick': answer.value, 'tokens': (answer.prompt_tokens, answer.completion_tokens)}


def word(state, deps):
    """(text, tokens): the model's wording of this turn's facts, with [[factId]] where a figure goes, and the tokens the call used; (None, None) when it failed.
    Nothing here checks the text: guard.check does, before any of it is sent."""
    user = model_input.to_model(question=state['standalone'], reply_language=state['lang'], facts=state['facts'])
    answer = call(state, deps, 'generate_answer', 'word', Wording, user, prompt=SMALL_TALK if state['skillCode'] == SMALL_TALK else None)
    return (None, None) if answer is None else (answer.value.text, (answer.prompt_tokens, answer.completion_tokens))


def detect(state, deps):
    """The language of the user's message (docs/02 §2.14.1): one guided-JSON call of 16 tokens whose answer is `vi` or `en`; None when the model failed or answered
    anything else (the caller then keeps the app's language). A message too short to tell is handed back as `fallbackLanguage` by the model."""
    answer = call(state, deps, 'detect_language', 'language', Language, model_input.to_model(message=state['text'], fallback_language=state['language']), max_tokens=16)
    return None if answer is None else answer.value.lang


def pick_agent_skill(state, deps, codes):
    """`retrieval: none` with the gate open (docs/02 §2.14.3): which agent skill answers, `hoi_tu_do` (a question about the user's data) or `tro_chuyen` (anything else)? One guided-JSON call over
    exactly those two codes (the same schema and prompt as `choose`: the model's other fields are not used). {skill, tokens, options} or None when the model failed or answered outside the two."""
    language = state['lang']
    categories, wallets = state['categories'][:MAX_ROWS], state['wallets'][:MAX_ROWS]
    schema = choice_model(codes, [str(row['_id']) for row in categories], [str(row['_id']) for row in wallets])
    label = lambda code: deps.skills[code].label_vi if language == 'vi' else deps.skills[code].label_en
    user = model_input.to_model(question=state['standalone'], skills=[{'code': code, 'label': label(code), 'description': deps.skills[code].description} for code in codes],
                                categories=[{'id': str(row['_id']), 'name': category_name(row, language)} for row in categories], wallets=[{'id': str(row['_id']), 'name': row['name']} for row in wallets])
    answer = call(state, deps, 'decide', 'choose', schema, user)
    if answer is None:
        return None
    return {'skill': answer.value.skill, 'tokens': (answer.prompt_tokens, answer.completion_tokens), 'options': [{'id': code, 'label': label(code)} for code in codes]}
