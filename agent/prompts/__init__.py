# The system prompt of each node that asks the model (docs/02 §2.11.4 "Prompts", §2.14.1): one English text file per node, next to this file. The language of a reply is not in the file:
# the input carries `replyLanguage` and the prompt tells the model to write in it.
# The files hold instructions only: nothing of a user, and no figure (the digits are the [[f1]] of the wording prompt and the amount an example of decide_propose converts), so a change here is a change of wording and is run through the skill eval (docs/07 §7.9.6).
# The files are "version 0, from code" (docs/02 §2.13.4). An admin's saved version that is active overlays its file (`use`, run by versions.py every 60 s); with nothing active, `load` returns the file, exactly as before.
import re
from functools import cache
from pathlib import Path

FOLDER = Path(__file__).parent
PLACEHOLDER = re.compile(r'\[\[[A-Za-z0-9_]+\]\]')  # [[f1]]: where a figure goes in the wording prompt
MAX_CHARS = 20_000  # a prompt is a few KB; the trace keeps 20 KB of a text, so a longer one could not be shown whole

_overlay = {}  # {key: (version, text)}: the active saved versions; replaced whole, never changed in place, so a request that is running sees one or the other


class PromptInvalid(Exception):
    """A draft that cannot be saved. The message names the problem and never repeats the draft."""


@cache
def keys():
    """Every prompt file's key, sorted: the list the admin pages edit. The folder is read once (the files are part of the image; a trace asks for this on every model call)."""
    return tuple(sorted(path.name.removesuffix('.txt') for path in FOLDER.glob('*.txt')))


@cache
def read_file(key):
    """The text of a prompt file (version 0)."""
    return (FOLDER / f'{key}.txt').read_text(encoding='utf-8').strip()


def load(node):
    """The prompt of `node` (decide, rewrite_question, detect_language, generate_answer, read_receipt, ...): one English file, `<node>.txt`, for both languages. The active saved
    version if there is one, else the file."""
    return _overlay[node][1] if node in _overlay else read_file(node)


def version(key):
    """The version that `load` serves for this key: the active saved one, or 0 (the file)."""
    return _overlay[key][0] if key in _overlay else 0


def use(active):
    """Serve these saved versions ({key: (version, text)}) over the files; an empty dict puts the files back."""
    global _overlay
    known = keys()
    _overlay = {key: value for key, value in active.items() if key in known}


def identify(text):
    """The keys whose prompt (as served now) is exactly `text`: how a trace tells which prompts a request sent (trace.Recording)."""
    if not isinstance(text, str):
        return []
    return [key for key in keys() if (_overlay[key][1] if key in _overlay else read_file(key)) == text.strip()]


def placeholders(text):
    return set(PLACEHOLDER.findall(text))


def check(key, text):
    """The text a draft of `key` would be saved as: stripped, like a file when it is loaded. It must be text, not empty, not longer than 20,000 characters and keep every
    placeholder the file has (a wording prompt without its [[f1]] could not place the figures). Raises PromptInvalid."""
    if not isinstance(text, str):
        raise PromptInvalid('a prompt is a text')
    text = text.strip()
    if not text:
        raise PromptInvalid('the prompt is empty')
    if len(text) > MAX_CHARS:
        raise PromptInvalid(f'the prompt is longer than {MAX_CHARS:,} characters')
    lost = sorted(placeholders(read_file(key)) - placeholders(text))
    if lost:
        raise PromptInvalid(f'the prompt lost {", ".join(lost)}: every placeholder of the version in the code must stay')
    return text
