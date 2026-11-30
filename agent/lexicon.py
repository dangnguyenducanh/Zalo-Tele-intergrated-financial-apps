# Linking words to the user's own categories and wallets (docs/02 §2.11.3 `rewrite_question`, docs/07 §7.9.2 *lexicon
# linking*). The lexicon is built per turn from the rows load_context read, so it holds only this user's live rows:
# a category's name (own or default, vi and en) and keywords, a wallet's name and aliases, all folded the same way the
# question is. A word that names two rows is a tie: reported, never guessed. A word that names none links nothing.
from .routing import fold
from .tools.period import find_period, to_key, words_of
from .tools.scope import category_name

MAX_SEARCH = 50  # the longest text search_transactions takes
JOINERS = {'o', 'tai', 'cua', 'cho', 've', 'at', 'in', 'for', 'of'}  # little words that join a trigger to what is searched: "đã mua gì Ở circle k"


def lexicon(categories, wallets, language):
    """{folded phrase: {(kind, id): entity}}"""
    owners = {}

    def add(phrase, entity):
        folded = fold(phrase or '').strip()
        if len(folded) > 1:  # a single letter is no word
            owners.setdefault(folded, {})[(entity['kind'], entity['id'])] = entity

    for category in categories:
        entity = {'kind': 'category', 'id': str(category['_id']), 'name': category_name(category, language), 'type': category.get('type')}
        for phrase in [category.get('name'), *(category.get('names') or {}).values(), *(category.get('keywords') or [])]:
            add(phrase, entity)
    for wallet in wallets:
        entity = {'kind': 'wallet', 'id': str(wallet['_id']), 'name': wallet['name']}
        for phrase in [wallet['name'], *(wallet.get('aliases') or [])]:
            add(phrase, entity)
    return owners


def link(text, categories, wallets, language):
    """(entities, ties) for the words of `text` (the question without its period words). The longest phrase goes first and
    its words are used up, so "an uong" is not also read as "an". Both lists are in the order the words came."""
    owners, words = lexicon(categories, wallets, language), fold(text)
    found, spent = [], words
    for phrase in sorted(owners, key=lambda phrase: (-len(phrase.split()), -len(phrase), phrase)):
        if f' {phrase} ' in spent:
            found.append((words.find(f' {phrase} '), phrase))
            spent = spent.replace(f' {phrase} ', ' # ')  # whole words only; '#' is in no phrase
    entities, ties = [], []
    for _, phrase in sorted(found):
        rows = sorted(owners[phrase].values(), key=lambda row: (row['kind'], row['name']))
        if len(rows) > 1:
            ties.append({'phrase': phrase, 'entities': rows})
        elif not any(row['id'] == rows[0]['id'] and row['kind'] == rows[0]['kind'] for row in entities):
            entities.append(rows[0])
    return entities, ties


def only_names(text, categories, wallets, language):
    """Whether the words of `text` (the question without its period words) are nothing but names of this user's own categories and wallets, linked or tied: "ăn uống" is,
    "ngày nào ăn uống nhiều nhất" is not. A question that is only a name and a period asks for what that name came to."""
    owners, spent = lexicon(categories, wallets, language), fold(text)
    for phrase in sorted(owners, key=lambda phrase: (-len(phrase.split()), -len(phrase), phrase)):
        spent = spent.replace(f' {phrase} ', ' ')
    return not spent.strip()


def search_text(question, triggers):
    """What a search question asks to find, as typed: the question without its period and count words ("tháng này", "5 khoản"), without the skill's own trigger
    phrases ("tìm", "đã mua gì": the longest first, whole words only) and without the little joining words at either end ("ở"); cut at 50 characters.
    "đã mua gì ở Circle K tháng này" → "Circle K". '' when nothing is left: the skill then asks what to find."""
    words = find_period(words_of(question)).rest.split()
    keys = [to_key(word) for word in words]
    phrases = sorted((fold(trigger).split() for trigger in triggers), key=len, reverse=True)
    kept, i = [], 0
    while i < len(words):
        size = next((len(phrase) for phrase in phrases if keys[i:i + len(phrase)] == phrase), 0)  # a trigger phrase starts here: skip it
        if not size:
            kept.append(i)
        i += size or 1
    while kept and keys[kept[0]] in JOINERS:
        kept.pop(0)
    while kept and keys[kept[-1]] in JOINERS:
        kept.pop()
    return ' '.join(words[i] for i in kept)[:MAX_SEARCH].rstrip('?!.,; ')


def without_anchors(text, skills):
    """The question with the trigger phrases of the anchored skills taken out (their own words: "bất thường", "ngân sách", "lớn nhất"), so a word of theirs never links a
    category or a wallet. Folded without accents, "bất thường" is the name of the default category "Thưởng". Longest phrase first, whole words only."""
    folded = fold(text)
    for phrase in sorted({fold(trigger) for skill in skills.values() if skill.anchored for trigger in skill.triggers}, key=len, reverse=True):
        folded = folded.replace(phrase, ' ')
    return folded
