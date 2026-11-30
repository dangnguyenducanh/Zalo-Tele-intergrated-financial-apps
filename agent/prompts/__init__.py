# The system prompt of each node that asks the model (docs/02 §2.11.4 "Prompts"): one text file per node and language, next to this file.
# The files hold instructions only: nothing of a user, and no figure (the one digit is the [[f1]] of the wording prompt), so a change here is a change of wording and is run through the skill eval (docs/07 §7.9.6).
from functools import cache
from pathlib import Path

FOLDER = Path(__file__).parent


@cache
def load(node, language):
    """The prompt of `node` (decide, rewrite_question, decide_agent, generate_answer) in `language` (vi, en)."""
    return (FOLDER / f'{node}.{language}.txt').read_text(encoding='utf-8').strip()
