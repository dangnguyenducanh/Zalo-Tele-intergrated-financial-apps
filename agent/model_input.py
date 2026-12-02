# The one serializer of what the model is shown (docs/02 §2.11.4 "Privacy rule", docs/07 §7.9.2 *to model*). `rewrite_question` and `decide`
# build their prompts here, and every later node does too. It is a whitelist: the arguments below are the only things that can reach
# the model, so there is no way to hand it a user id, a name, an e-mail, a phone number, a chat name or a chat id.
#   - a number, date or period of ours is a fact {id, label, display};
#   - free text (the question, a note, a name the user chose) loses e-mails and runs of 8+ digits to •••;
#   - a note or a name is cut to 60 characters, after that, so a cut never leaves half of a number.
# Ids and skill codes are ours and pass whole: an ObjectId may hold 8 digits in a row.
import json
import re
import unicodedata

MASK = '•••'
NOTE_LIMIT = 60
EMAIL = re.compile(r'[^\s@<>()\[\]",;]+@[^\s@<>()\[\]",;]+\.[^\s@<>()\[\]",;]+')
LONG_NUMBER = re.compile(r'(?<!\d)\d(?:[ .]?\d){7,}(?!\d)')  # 8+ digits, one space or dot allowed between them: a phone or card number as people write it


def clean(text):
    """NFC, control characters out (a tab or newline becomes a space), runs of spaces folded: how every text of the service is read."""
    text = unicodedata.normalize('NFC', str(text or ''))
    return ' '.join(''.join(' ' if ch in '\t\n\r' else ch for ch in text if ch in '\t\n\r' or unicodedata.category(ch) != 'Cc').split())


def hide(text):
    """The cleaned text with e-mails and long numbers replaced by •••."""
    return LONG_NUMBER.sub(MASK, EMAIL.sub(MASK, clean(text)))


def note(text, limit=NOTE_LIMIT):
    """A note or a name for the model: hidden first, then cut."""
    return hide(text)[:limit].rstrip()


def fact(id, label, display):
    """What a figure, a date or a period is to the model: it reads `display` and never computes it."""
    return {'id': id, 'label': note(label), 'display': hide(display)}


def to_model(*, question=None, message=None, fallback_language=None, reply_language=None, previous=None, skills=None, tools=None, categories=None, wallets=None, facts=None):
    """The user message, as JSON text. Only what is given is written.
    question    the user's words (the standalone question)
    message     what `detect_language` reads: the user's message as typed (hidden like any free text), with `fallback_language` (vi | en), the language of the user's app
    reply_language  vi | en: the language the text the model writes must be in (`replyLanguage`, docs/02 §2.14.1); only the nodes that write text (the wording, a rewrite) get it
    previous    {question, skill (its label), categories [names], wallets [names]}: the turn a follow-up refers to
    skills      [{code, label, description}]: what `decide` may pick from
    tools       [{name, description}]: the read tools agent mode may pick from (our own names and texts, nothing of a user)
    categories  [{id, name}] and wallets [{id, name}]: the user's own rows
    facts       [{id, label, display}]"""
    body = {}
    if question is not None:
        body['question'] = hide(question)
    if message is not None:
        body['message'] = hide(message)
        body['fallbackLanguage'] = fallback_language
    if reply_language is not None:
        body['replyLanguage'] = reply_language
    if previous:
        body['previous'] = {'question': hide(previous['question']), 'skill': previous['skill'], 'categories': [note(name) for name in previous['categories']],
                            'wallets': [note(name) for name in previous['wallets']]}
    if skills:
        body['skills'] = [{'code': skill['code'], 'label': skill['label'], 'description': skill['description']} for skill in skills]
    if tools:
        body['tools'] = [{'name': tool['name'], 'description': tool['description']} for tool in tools]
    if categories:
        body['categories'] = [{'id': row['id'], 'name': note(row['name'])} for row in categories]
    if wallets:
        body['wallets'] = [{'id': row['id'], 'name': note(row['name'])} for row in wallets]
    if facts:
        body['facts'] = [fact(one['id'], one['label'], one['display']) for one in facts]
    return json.dumps(body, ensure_ascii=False)
