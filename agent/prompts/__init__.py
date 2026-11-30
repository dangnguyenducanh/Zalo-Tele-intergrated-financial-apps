# The system prompt of each node that asks the model (docs/02 §2.11.4 "Prompts"): one text file per node and language, next to this file.
# The files hold instructions only: nothing of a user, and no figure (the digits are the [[f1]] of the wording prompt and the amount an example of decide_propose converts), so a change here is a change of wording and is run through the skill eval (docs/07 §7.9.6).
from functools import cache
from pathlib import Path

FOLDER = Path(__file__).parent


@cache
def load(node, language=None):
    """The prompt of `node` (decide, rewrite_question, decide_agent, decide_propose, generate_answer) in `language` (vi, en). A node with no language
    (read_receipt, T71: the request carries none, and the labels are copied as printed) has one file, `<node>.txt`."""
    return (FOLDER / (f'{node}.{language}.txt' if language else f'{node}.txt')).read_text(encoding='utf-8').strip()
