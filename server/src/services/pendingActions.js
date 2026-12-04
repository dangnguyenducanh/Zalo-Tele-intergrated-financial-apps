// The confirm card of a change the model proposed (C3, docs/02 §2.11.4, decision D27). The agent service only inserts a `pendingActions` row; this file is
// the only check of what it holds, and the only place that acts on it: a card is shown only when the user's own words support it, a tap flips the row
// `pending → done` in one atomic update, and the write goes through the same services as the web. Nothing here logs a question, a note, a figure or an id:
// an error carries its name, never the user's words.
import mongoose from 'mongoose';
import en from '../bot/messages.en.js';
import vi from '../bot/messages.vi.js';
import { amountIn } from '../bot/parser.js';
import { toKey } from '../bot/period.js';
import { AgentTurn } from '../models/AgentTurn.js';
import { PendingAction } from '../models/PendingAction.js';
import { MAX_MONEY } from '../models/Transaction.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { turn } from './agent.js';
import { copyBudgets, setBudget, shiftMonth } from './budgets.js';
import { deleteTransaction } from './transactions.js';

const words = (language) => (language === 'en' ? en : vi);
const isId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
const isMonth = (value) => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const gone = () => new AppError(404, 'NOT_FOUND', 'Action not found'); // not this user's, unknown, expired or refused: the same answer for all
const already = () => new AppError(409, 'ACTION_DONE', 'This action was already answered');

// The words that ask for a change, read as typed ("sữa" is milk, not "sửa"), and the budget statement with no verb (T102). The same rules as the agent's routing
// (agent/routing.py verb_at, states_a_budget, money_words): there they only route a question to the proposal skill, here they decide whether a card is shown.
// Both pass every row of shared/fixtures/budget-statements.json.
const CHANGE_VERBS = new Set(['đặt', 'sửa', 'xoá', 'xóa', 'chép', 'set', 'delete', 'copy', 'xoa', 'chep']);
const RECORD_WORDS = [' khoan ', ' giao dich ', ' transaction ', ' expense ', ' entry '];
const EDGE_PUNCTUATION = /^[.,;:!?"'()[\]]+|[.,;:!?"'()[\]]+$/g;
const typedWords = (text) =>
  String(text ?? '').normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean).map((word) => word.replace(EDGE_PUNCTUATION, ''));
const spokenOf = (keys) => ` ${keys.filter(Boolean).join(' ')} `;

// "ngân sách" (not right after a bare number: "100 ngân sách" is 100.000 ₫ of books), "hạn mức" or "budget".
const budgetNoun = (keys) =>
  keys.some((key, i) => (key === 'ngan' && keys[i + 1] === 'sach' && !/^\d+$/.test(keys[i - 1] ?? '')) || (key === 'han' && keys[i + 1] === 'muc') || key === 'budget');
const namesAChange = (keys, at) => budgetNoun(keys.slice(at + 1)) || RECORD_WORDS.some((word) => spokenOf(keys.slice(at + 1)).includes(word));

// "đổi" counts only when "thay" is not right before it ("thay đổi" in a read question) and a budget noun, a record word or "thành" comes after it; "change" only when
// a budget noun or a record word comes after it and the next word is no preposition ("how did my spending change", "change in my budget" are read questions).
const NOT_A_CHANGE_AFTER = ['in', 'of', 'on', 'vs', 'versus', 'from', 'between', 'since', 'over', 'for', 'with'];
function verbAt(words, keys, i) {
  if (words[i] === 'đổi') return words[i - 1] !== 'thay' && (namesAChange(keys, i) || words.slice(i + 1).includes('thành'));
  if (words[i] === 'change') return keys[i + 1] !== undefined && !NOT_A_CHANGE_AFTER.includes(keys[i + 1]) && namesAChange(keys, i);
  return CHANGE_VERBS.has(words[i]);
}
export function hasChangeVerb(text) {
  const words = typedWords(text);
  const keys = words.map(toKey);
  return words.some((_, i) => verbAt(words, keys, i));
}

// The words of a message as [{ typed, key }]; a word that is only punctuation ("?", ":", "=") is left out, "₫" is kept (a unit).
const tokensOf = (text) => typedWords(text).map((typed) => ({ typed, key: toKey(typed) })).filter(({ typed, key }) => key || typed === '₫');

// The explicit money amount at tokens[i]: how many words it takes (1 or 2, or 0) and its text as the parser reads it. A number with a unit ("3tr", "45k", "400 triệu", "3 củ",
// "3.000.000đ", "600.000 ₫"), or a bare number with thousands separators or of 4+ digits that is not a year, not after "tháng"/"năm"/"top"… and not before a count word.
const MONEY_UNITS = ['k', 'nghin', 'ngan', 'ng', 'tr', 'trieu', 'cu', 'm', 'd', 'vnd', 'dong'];
const MONEY_WORD = new RegExp(`^(\\d+(?:[.,]\\d+)*)(${MONEY_UNITS.join('|')})(\\d{0,3})$`);
const NUMBER = /^\d+(?:[.,]\d+)*$/;
const GROUPED = /^(?:\d{1,3}(?:[.,]\d{3})+|\d{4,})$/;
const COUNTED = ['ngay', 'tuan', 'thang', 'nam', 'lan', 'nguoi', 'khoan'];
const PERIOD_BEFORE = ['thang', 'nam', 'ngay', 'tuan', 'top'];
const parserUnit = (unit) => ({ cu: 'tr', dong: 'd', '₫': 'd' })[unit] ?? unit; // "3 củ" is 3 million; the parser has no "củ", "đồng" or "₫"
function moneyAt(tokens, i) {
  const { key } = tokens[i] ?? { key: '' };
  const after = tokens[i + 1] ?? { typed: '', key: '' };
  const before = tokens[i - 1]?.key ?? '';
  const unit = MONEY_WORD.exec(key);
  if (unit) return { size: 1, text: unit[1] + parserUnit(unit[2]) + unit[3] };
  if (NUMBER.test(key) && (MONEY_UNITS.includes(after.key) || after.typed === '₫')) return { size: 2, text: key + parserUnit(after.key || '₫') };
  if (GROUPED.test(key) && !COUNTED.includes(after.key) && !PERIOD_BEFORE.includes(before) && !(key.length === 4 && Number(key) >= 1900 && Number(key) <= 2099)) return { size: 1, text: key };
  return { size: 0 };
}
function moneyWords(tokens) {
  const found = [];
  for (let i = 0; i < tokens.length; ) {
    const money = moneyAt(tokens, i);
    if (money.size) found.push(money);
    i += money.size || 1;
  }
  return found;
}
// The one explicit money amount of a message in dong, or null (none, two, or past MAX_MONEY): what a set_budget's limit must be (D27).
export function moneyIn(text) {
  const found = moneyWords(tokensOf(text));
  return found.length === 1 ? amountIn(found[0].text) : null;
}

// Words of a question that reads figures, asks advice or asks when / whether (folded, whole words; or as typed, where the word without accents is another one), and
// không / chưa / ko as the last word: a change verb or a budget statement next to any of them is a question. The statement markers are a budget statement's second guard.
const READ_MARKERS = [' bao nhieu ', ' la gi ', ' how much ', ' how many ', ' what ', ' which ', ' did i ', ' should ', ' luc nao ', ' khi nao ', ' bao gio ', ' when '];
const TYPED_READ_MARKERS = ['mấy', 'nên'];
const ASKING_LAST = ['khong', 'chua', 'ko'];
const STATEMENT_MARKERS = [' la nhieu hay it ', ' thi sao ', ' the nao ', ' la sao ', ' lieu ', ' chu ', ' ok ', ' duoc khong ', ' du khong ', ' enough ', ' is my ', ' is it ',
  ' fine ', ' good ', ' right ', ' so sanh ', ' compare ', ' vuot ', ' over ', ' hay ', ' or ', ' too much ', ' vs ', ' tieu ', ' dung het ', ' spent ', ' xem ', ' kiem tra ', ' du bao '];
const TYPED_STATEMENT_MARKERS = ['hả', 'à', 'nhỉ', 'còn', 'rồi'];
function marked(text, folded, typed) {
  const words = typedWords(text);
  const spoken = spokenOf(words.map(toKey));
  return folded.some((marker) => spoken.includes(marker)) || typed.some((word) => words.includes(word));
}
const readsFigures = (text) => marked(text, READ_MARKERS, TYPED_READ_MARKERS) || ASKING_LAST.includes(typedWords(text).map(toKey).filter(Boolean).at(-1));

// The two shapes of a budget statement (T102), as the agent's shape_a and shape_b:
//  (a) [đặt|đổi|thay đổi|set|change]? <budget noun> [cho|của|tháng này…]* <category> [tháng này…]* [là|thành|to|is]? <amount> [thôi|nhé…]*, or, as English writes it,
//      <category> <budget noun> [this month]* [is|to]? <amount> [please]*;
//  (b) [tháng này|tháng sau]? [chi|cho|dành|để]? <amount> [cho]? <budget noun> [cho]? <category> [thôi|nhé…]*.
const LEAD_VERBS = ['đặt', 'đổi', 'set', 'change'];
const FILLERS = ['cho', 'cua', 'for', 'of', 'my', 'the'];
const LINKS = ['la', 'thanh', 'to', 'is'];
const TAILS = ['thoi', 'nhe', 'nha', 'please'];
const TYPED_TAILS = ['đi', 'ạ'];
const SPENDS = ['chi', 'cho', 'danh', 'de'];
const MAX_CATEGORY_WORDS = 4;
const keyAt = (tokens, i) => tokens[i]?.key;
function nounAt(tokens, i) {
  const pair = `${keyAt(tokens, i)} ${keyAt(tokens, i + 1)}`;
  return pair === 'ngan sach' || pair === 'han muc' ? 2 : keyAt(tokens, i) === 'budget' ? 1 : 0;
}
function monthAt(tokens, i) {
  const [first, second] = [keyAt(tokens, i), keyAt(tokens, i + 1)];
  if (second === undefined) return 0;
  const month = first === 'thang' && (['nay', 'sau', 'toi'].includes(second) || (/^\d+$/.test(second) && Number(second) >= 1 && Number(second) <= 12));
  return month || (['this', 'next'].includes(first) && second === 'month') ? 2 : 0;
}
const isTail = (token) => TAILS.includes(token.key) || TYPED_TAILS.includes(token.typed);
function categoryRun(tokens, i, stop) {
  let end = i;
  while (end < tokens.length && !stop(end)) end++;
  return end - i >= 1 && end - i <= MAX_CATEGORY_WORDS ? end : null;
}
function skip(tokens, i, size) {
  while (i < tokens.length && size(i)) i += size(i);
  return i;
}
function amountThenTails(tokens, i) {
  const { size } = moneyAt(tokens, i);
  return i < tokens.length && size > 0 && tokens.slice(i + size).every(isTail);
}
function shapeA(tokens) {
  let i = tokens[0]?.typed === 'thay' && tokens[1]?.typed === 'đổi' ? 2 : tokens.length && LEAD_VERBS.includes(tokens[0].typed) ? 1 : 0; // "thay đổi" may open a statement
  const ends = (j) => nounAt(tokens, j) || monthAt(tokens, j) || LINKS.includes(tokens[j].key) || moneyAt(tokens, j).size || FILLERS.includes(tokens[j].key);
  if (nounAt(tokens, i)) {
    i = skip(tokens, i + nounAt(tokens, i), (j) => monthAt(tokens, j) || Number(FILLERS.includes(tokens[j].key)));
    i = categoryRun(tokens, i, ends);
  } else {
    i = categoryRun(tokens, skip(tokens, i, (j) => Number(FILLERS.includes(tokens[j].key))), ends);
    if (i === null || !nounAt(tokens, i)) return false;
    i += nounAt(tokens, i);
  }
  if (i === null) return false;
  i = skip(tokens, i, (j) => monthAt(tokens, j));
  if (LINKS.includes(keyAt(tokens, i))) i++;
  return amountThenTails(tokens, i);
}
function shapeB(tokens) {
  let i = monthAt(tokens, 0);
  if (SPENDS.includes(keyAt(tokens, i))) i++;
  const { size } = moneyAt(tokens, i);
  if (!size) return false;
  i += size;
  if (keyAt(tokens, i) === 'cho') i++;
  if (!nounAt(tokens, i)) return false;
  i += nounAt(tokens, i);
  if (keyAt(tokens, i) === 'cho') i++;
  let end = tokens.length;
  while (end > i && isTail(tokens[end - 1])) end--;
  const words = [...Array(end - i).keys()].map((n) => i + n);
  return end - i >= 1 && end - i <= MAX_CATEGORY_WORDS && !words.some((j) => moneyAt(tokens, j).size || nounAt(tokens, j));
}

// A budget statement with no verb (T102): a category the user named (`namedCategory`: the card's category id), the words in one of the two shapes above (one explicit money
// amount, nothing after it but "thôi", "nhé"…), no "?" at the end and none of the read and statement markers. The same rule as the agent's routing.states_a_budget.
export function isBudgetStatement(text, namedCategory) {
  const tokens = tokensOf(text);
  return (
    Boolean(namedCategory) &&
    (shapeA(tokens) || shapeB(tokens)) &&
    moneyWords(tokens).length === 1 &&
    !String(text ?? '').trim().endsWith('?') &&
    !readsFigures(text) &&
    !marked(text, STATEMENT_MARKERS, TYPED_STATEMENT_MARKERS)
  );
}

// Does the user's own message support this proposal? `toolCalls` are the turn's, as the agent kept them (docs/03 `agentTurns.toolCalls`).
//  - a change verb in the message, for every kind (a transaction's note, or a question, can never be one), or for a set_budget of a category a budget statement (isBudgetStatement);
//  - set_budget: the limit is a whole number of dong equal to the one explicit money amount of the message (moneyIn, read by the parser), never a number the model
//    chose, a count ("2 tuần") or a year;
//  - copy_budgets: adjacent months;
//  - delete_transaction: the id is one a read tool of this turn returned.
function holds({ kind, args }, question, toolCalls) {
  if (!args) return false;
  if (kind === 'set_budget') {
    const { categoryId, month, limit } = args;
    const asked = hasChangeVerb(question) || isBudgetStatement(question, isId(categoryId));
    return asked && (categoryId === null || isId(categoryId)) && isMonth(month) && Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_MONEY && limit === moneyIn(question);
  }
  if (!hasChangeVerb(question)) return false;
  if (kind === 'copy_budgets') return isMonth(args.from) && isMonth(args.to) && args.to === shiftMonth(args.from, 1);
  if (kind === 'delete_transaction') return isId(args.id) && toolCalls.some((call) => Array.isArray(call?.ids) && call.ids.includes(args.id));
  return false;
}

// What a client may see of a row: only the keys of its kind (an extra key the agent kept is not passed on) and its state. A card nobody answered in
// time is `expired`; the agent's older word `declined` reads as cancelled.
const KEYS = { set_budget: ['categoryId', 'month', 'limit'], copy_budgets: ['from', 'to'], delete_transaction: ['id'] };
export function cardOf(row, now = new Date()) {
  const status = row.status === 'declined' ? 'cancelled' : row.status;
  return {
    id: String(row._id),
    kind: row.kind,
    args: Object.fromEntries(KEYS[row.kind].map((key) => [key, row.args[key]])),
    summary: row.summary,
    state: status === 'pending' && row.expiresAt <= now ? 'expired' : status,
  };
}
export const isKnownCard = (row) => Object.hasOwn(KEYS, row?.kind) && row.args !== null && typeof row.args === 'object';

// A card Express will not show is closed for good, so it can never be confirmed later (`refused`). Only a waiting row: a finished one stays as it is.
const refuse = (row) => PendingAction.updateOne({ _id: row._id, userId: row.userId, status: 'pending' }, { status: 'cancelled', refused: true });

// The agent's answer to a chat turn with the card checked. A proposal that is not supported by the user's own words, or whose row is not this user's,
// not waiting or past its time, is dropped: no card, a fixed line instead of the agent's "I suggest …", and the row is closed. Every caller of a chat
// turn that can end in a card goes through here (the drawer and the bots), so the check cannot be skipped by one of them.
export async function chatTurn(input) {
  const answer = await turn(input);
  if (!answer.action) return answer;
  const row = isId(answer.action.id) ? await PendingAction.findOne({ _id: answer.action.id, userId: input.userId }).lean() : null;
  const live = row && row.status === 'pending' && !row.refused && row.expiresAt > new Date() && isKnownCard(row);
  const ids = live && row.kind === 'delete_transaction' ? (await AgentTurn.findOne({ userId: input.userId, requestId: input.requestId }, 'toolCalls').lean())?.toolCalls : [];
  if (live && holds(row, input.text, ids ?? [])) return { ...answer, action: cardOf(row) };
  if (row) await refuse(row);
  return { ...answer, action: undefined, text: words(input.language).proposalRefused, facts: [], sources: [], followups: [] };
}

// The user's own card, waiting: 404 when it is not theirs, unknown, refused or past its time, 409 when it was answered already.
async function findCard(userId, id) {
  const row = await PendingAction.findOne({ _id: id, userId }).lean();
  if (!row || row.refused) throw gone();
  if (row.status !== 'pending') throw already();
  if (row.expiresAt <= new Date()) throw gone();
  return row;
}

// pending → `to` in one update that only matches a card that is still waiting: two taps at once cannot both win, and the loser learns why.
async function flip(userId, row, to) {
  const { modifiedCount } = await PendingAction.updateOne(
    { _id: row._id, userId, status: 'pending', expiresAt: mongoose.trusted({ $gt: new Date() }) },
    { status: to },
  );
  if (modifiedCount === 1) return;
  await findCard(userId, row._id);
  throw already();
}

const languageOf = async (userId) => ((await User.findById(userId, 'language').lean())?.language === 'en' ? 'en' : 'vi');

// The write of each kind, through the services of the web (the Budgets page and the Transactions page).
function run(userId, { kind, args }) {
  if (kind === 'set_budget') return setBudget(userId, { month: args.month, categoryId: args.categoryId, limit: args.limit }); // createBudget, updateBudget when it exists
  if (kind === 'copy_budgets') return copyBudgets(userId, { from: args.from, to: args.to });
  return deleteTransaction(userId, args.id);
}

// The reply to a confirmed card: the agent's confirm turn (it reads the new budgets back, no model), or our fixed line when it cannot answer: the write has
// happened either way.
async function confirmReply(userId, row, language) {
  const fixed = words(language).actionDone(row.summary);
  try {
    const answer = await turn({ trigger: 'confirm', userId, channel: row.channel, threadKey: row.threadKey, requestId: `confirm:${row._id}`, actionId: String(row._id), language });
    return answer.text.trim() ? answer.text : fixed;
  } catch {
    return fixed; // down, busy, unset, or a body we cannot read: services/agent.js has logged the reason
  }
}

// Đồng ý. The card is checked again (the same rules as when it was shown, against the user's words kept in the turn's row), flipped `done`, then written.
// A write that cannot be made (the category or the transaction is gone) closes the card (422 ACTION_FAILED); a server failure puts it back, so the tap can be repeated.
export async function confirmAction(userId, id) {
  const row = await findCard(userId, id);
  const asked = await AgentTurn.findOne({ userId, actionId: row._id, trigger: 'chat' }, 'question toolCalls').lean();
  if (!isKnownCard(row) || !asked || !holds(row, asked.question, asked.toolCalls ?? [])) {
    await refuse(row);
    throw gone();
  }
  await flip(userId, row, 'done');
  try {
    await run(userId, row);
  } catch (err) {
    const refused = err instanceof AppError && err.status < 500;
    await PendingAction.updateOne({ _id: row._id, userId, status: 'done' }, { status: refused ? 'cancelled' : 'pending' });
    throw refused ? new AppError(422, 'ACTION_FAILED', 'The change could not be made') : err;
  }
  const text = await confirmReply(userId, row, await languageOf(userId));
  return { id: String(row._id), kind: row.kind, status: 'done', text };
}

// Thôi. Nothing is written and nobody is asked: a "no" needs no reply from the agent.
export async function cancelAction(userId, id) {
  const row = await findCard(userId, id);
  await flip(userId, row, 'cancelled');
  return { id: String(row._id), kind: row.kind, status: 'cancelled', text: words(await languageOf(userId)).actionCancelled(row.summary) };
}

// The newest card this chat is waiting on, for the typed /dongy and /thoi (Zalo has no buttons).
export const waitingCard = (userId, channel, threadKey) =>
  PendingAction.findOne({ userId, channel, threadKey, status: 'pending', refused: mongoose.trusted({ $ne: true }), expiresAt: mongoose.trusted({ $gt: new Date() }) })
    .sort({ _id: -1 })
    .lean();

// The thread's cards: id → row, this user's only.
export async function cardsFor(userId, ids) {
  if (ids.length === 0) return new Map();
  const rows = await PendingAction.find({ _id: mongoose.trusted({ $in: ids }), userId }).lean();
  return new Map(rows.map((row) => [String(row._id), row]));
}
