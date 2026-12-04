// classify(): is a typed message a question or money to capture? (docs/02 §2.11.1). A pure function: no database, no
// network, no model. A capture read as a question saves nothing, but a question read as a capture creates money data,
// so a tie goes to "question". The first rule that fires decides.
import { amountCandidates } from './parser.js';
import { findPeriod, toKey, wordsOf } from './period.js';
import { normalize } from '../utils/normalize.js';

const LAST_WORDS = ['chua', 'khong', 'ko']; // rule 4: "45k là nhiều chưa", "ăn ngoài nhiều không"
// Rule 6, matched on whole words without accents: strong markers. "sao" only as the first or last word, "mấy" only with its accent.
const STRONG = [' bao gio ', ' khi nao ', ' the nao ', ' tai sao ', ' vi sao ', ' tong ket ', ' so voi ', ' how much ', ' why '];
const TRAILING_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

// Rule 5a (BUG-052, T97): words that make a text with an amount a request or a question, not money spent. Folded keys, whole words,
// except where a look-alike without accents is a common purchase: those are matched as typed ("nhớ" not "nho" grapes, "nên" not "nến" candle).
// The change verbs follow the agent's (agent/routing.py CHANGE_VERBS, a Python list, so not importable here) plus "đổi", "change", "remove".
const DELETE_VERBS = ['xoá', 'xóa', 'delete', 'remove']; // as typed, first word; only with a record word or a time word: "xóa xăm 2tr" is a purchase
const CHANGE_VERBS = ['dat', 'doi', 'sua', 'xoa', 'chep']; // folded, first word; only with a record word right after or "thành" (as typed)
const ENGLISH_CHANGE_VERBS = ['set', 'change', 'copy']; // as typed, first word; only with a record word right after or "to" (as typed: "tô" is a bowl)
const RECORD_WORDS = [' khoan ', ' giao dich ', ' transaction ', ' expense ', ' entry ']; // "sửa khoản …", not "sửa xe 150k", "đặt giao hàng 30k"
const EXTRA_TIME = [' sang nay ', ' trua nay ', ' chieu nay ', ' toi nay ', ' toi qua ', ' dem qua ', ' today ', ' last night ']; // beside findPeriod's "hôm qua", "tuần trước", dates
const COMPARISONS = ['trên', 'dưới', 'hơn']; // as typed ("đuôi" is a tail), right before the amount; "lớn hơn" ends in "hơn"
const ENGLISH_COMPARISONS = ['over', 'above', 'under', 'below'];
// A range of amounts (T106): "từ 50k đến 400k", "from 50k to 400k", "between 50k and 400k" (an opener, two amounts, at most one connector between), or "50k-400k" as one word.
// The agent reads the same (agent/routing.py amount_bounds); both pass shared/fixtures/amount-bounds.json.
const RANGE_OPENERS = ['tu', 'from', 'between'];
const RANGE_CONNECTORS = ['den', 'toi', 'to', 'and'];
const MONEY_PART = '\\d+(?:[.,]\\d+)*(?:k|nghin|ngan|ng|tr|trieu|cu|m|d|vnd|dong)\\d{0,3}';
const RANGE_WORD = new RegExp(`^${MONEY_PART}[-–]${MONEY_PART}$`);
const ADVICE = [' lam gi ', ' lam sao '];

// A word as typed, in NFC and lower case: "tìm" typed with a combining accent still equals "tìm".
const typed = (word) => word.normalize('NFC').toLowerCase().replace(TRAILING_PUNCTUATION, '');

// The chat command "/hoi" as the first word, like readCommand in core.js reads it ("/Hỏi", "/hoi@bot", NFC or NFD; "/hoiphở" is another word).
const isHoiCommand = (text) => normalize(/^\/([\p{L}\p{M}\p{N}_]+)(?:@\w+)?(?:\s|$)/u.exec(text)?.[1]) === 'hoi';

// Rule 5a: a budget noun, a delete or change verb first, a memory verb, a comparison right before the amount, a range of amounts, or an advice marker.
function isRequest(words, keys, amounts, phrases) {
  const said = words.map(typed);
  const spoken = ` ${keys.join(' ')} `;
  const afterVerb = ` ${keys.slice(1).join(' ')} `;
  const recordNext = RECORD_WORDS.some((word) => afterVerb.startsWith(word));
  const timed = phrases.some(({ kind }) => kind !== 'top' && kind !== 'items') || EXTRA_TIME.some((phrase) => spoken.includes(phrase));
  const bareNumber = (key) => /^[\d.,]+$/.test(key ?? ''); // "100 ngàn sách" is 100.000 ₫ of books, not a budget
  const budget = keys.some((key, i) => (key === 'ngan' && keys[i + 1] === 'sach' && !bareNumber(keys[i - 1])) || (key === 'han' && keys[i + 1] === 'muc') || key === 'budget');
  const deleting = DELETE_VERBS.includes(said[0]) && (RECORD_WORDS.some((word) => afterVerb.includes(word)) || timed);
  const changing =
    (CHANGE_VERBS.includes(keys[0]) && (recordNext || said.includes('thành'))) || (ENGLISH_CHANGE_VERBS.includes(said[0]) && (recordNext || said.includes('to')));
  const remembering = said.includes('nhớ') || keys.includes('remember');
  const priced = amounts.some((amount) => amount.explicit) ? amounts.filter((amount) => amount.explicit) : amounts; // "hơn 2 ly trà sữa 60k": the 2 is a count
  const comparing = priced.some(
    ({ indexes: [i] }) => COMPARISONS.includes(said[i - 1]) || ENGLISH_COMPARISONS.includes(keys[i - 1]) || (keys[i - 1] === 'than' && ['more', 'less'].includes(keys[i - 2])),
  );
  const ranging =
    keys.some((key) => RANGE_WORD.test(key)) ||
    priced.some(({ indexes }, n) => {
      const next = priced[n + 1];
      if (!next || !RANGE_OPENERS.includes(keys[indexes[0] - 1])) return false;
      const between = keys.slice(indexes.at(-1) + 1, next.indexes[0]).filter(Boolean);
      return between.length === 0 || (between.length === 1 && RANGE_CONNECTORS.includes(between[0]));
    });
  const advising = said.includes('nên') || keys.includes('should') || ADVICE.some((phrase) => spoken.includes(phrase));
  return budget || deleting || changing || remembering || comparing || ranging || advising;
}

const question = (rule) => ({ answer: 'question', rule });
const capture = (rule) => ({ answer: 'capture', rule });

// → { answer: 'question' | 'capture', rule: '1' … '8' | '1b' | '5a' | '5b' | '7b' }, the rule that decided it. `followUp`: an assistant answer
// went to this chat in the last 10 minutes (always true in the web drawer); chat and the web quick add pass false until the
// follow-up exists (T50).
export function classifyWithRule(text, { followUp = false } = {}) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.startsWith('?')) return question('1');
  if (isHoiCommand(trimmed)) return question('1b'); // the web has no router: "/hoi …" is the explicit question command here too
  if (trimmed.split(/\r?\n/).filter((line) => line.trim()).length > 1) return capture('2');
  if (trimmed.endsWith('?')) return question('3'); // even with an amount

  const words = wordsOf(trimmed);
  const keys = words.map(toKey);
  const spoken = ` ${keys.filter(Boolean).join(' ')} `; // padded, so a phrase matches whole words only
  if (LAST_WORDS.includes(keys.filter(Boolean).at(-1)) || spoken.includes(' bao nhieu ')) return question('4');

  // Time words and counts are taken out first, so a year after "năm"/"tháng" or a day count is never an amount.
  const { phrases, indexes, rest } = findPeriod(words);
  const amounts = amountCandidates(keys, new Set(), indexes);
  const numberLeft = /\d/.test(rest); // a bare number counts too
  if (numberLeft && isRequest(words, keys, amounts, phrases)) return question('5a'); // "đặt ngân sách ăn uống 3tr", "chi trên 500k": with no number the later rules decide
  if (amounts.some((amount) => amount.explicit)) return capture('5');
  if (!numberLeft && phrases.some((phrase) => phrase.kind === 'top' || phrase.kind === 'items')) return question('5b');

  if (STRONG.some((marker) => spoken.includes(marker)) || keys[0] === 'sao' || keys.filter(Boolean).at(-1) === 'sao') return question('6');
  if (words.some((word) => typed(word) === 'mấy')) return question('6');
  const weak = keys[0] === 'top' || typed(words[0] ?? '') === 'tìm' || (keys[0] === 'con' && keys[1] === 'lai');
  if (weak && !numberLeft) return question('6');

  if (followUp) return question('7'); // a bare number is no amount in a follow-up, so nothing else is left but a question
  // Rule 7b (docs/02 §2.14.3, T90): a single line with no number at all (not even a bare one, after the time phrases and counts of rule 5 are out) and a letter is not money: "xin chào", "cảm ơn nhé",
  // "làm sao để tiết kiệm", "phở" alone. It goes to the assistant like any question, which answers (small talk, or "add an amount, e.g. phở 45k"), instead of the help text of rule 8.
  if (!numberLeft && /\p{L}/u.test(rest)) return question('7b'); // a letter in what is left after the time phrases and counts are out ("năm 2025" leaves none: still a capture)
  return capture('8'); // a bare number is still guessed as thousands; no amount at all gives the help text
}

export const classify = (text, options) => classifyWithRule(text, options).answer;
