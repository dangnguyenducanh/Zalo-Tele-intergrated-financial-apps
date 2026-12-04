// The confirm card of a change the model proposed (C3, docs/02 §2.11.4, decision D27). The agent service only inserts a `pendingActions` row; this file is
// the only check of what it holds, and the only place that acts on it: a card is shown only when the user's own words support it, a tap flips the row
// `pending → done` in one atomic update, and the write goes through the same services as the web. Nothing here logs a question, a note, a figure or an id:
// an error carries its name, never the user's words.
import mongoose from 'mongoose';
import en from '../bot/messages.en.js';
import vi from '../bot/messages.vi.js';
import { amountIn } from '../bot/parser.js';
import { toKey, wordsOf } from '../bot/period.js';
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

// The words that ask for a change, read as typed ("sữa" is milk, not "sửa"). The same list as the agent's routing (agent/routing.py CHANGE_VERBS): there
// it only routes a question to the proposal skill, here it decides whether a card is shown.
const CHANGE_VERBS = new Set(['đặt', 'đổi', 'sửa', 'xoá', 'xóa', 'chép', 'set', 'change', 'delete', 'copy', 'xoa', 'chep']);
const EDGE_PUNCTUATION = /^[.,;:!?"'()[\]]+|[.,;:!?"'()[\]]+$/g;
const typedWords = (text) => String(text ?? '').normalize('NFC').toLowerCase().split(/\s+/).map((word) => word.replace(EDGE_PUNCTUATION, ''));
export const hasChangeVerb = (text) => typedWords(text).some((word) => CHANGE_VERBS.has(word));

// A budget statement with no verb (T102): "ngân sách ăn uống là 3tr", "tháng này chi 400 triệu ngân sách cho ăn uống". The same rule as the agent's routing.states_a_budget
// and reads_figures (agent/routing.py): a budget noun ("ngân sách" not right after a bare number, "hạn mức", "budget"), no read marker, no "?" at the end and no yes/no
// question word last. The amount is not read here: a set_budget's limit must equal the one amount the parser finds, as for every proposal.
const READ_MARKERS = [' bao nhieu ', ' la gi ', ' how much ', ' how many ', ' what ', ' which ', ' did i '];
const ASKING_LAST = ['khong', 'chua', 'ko'];
export function isBudgetStatement(text) {
  const keys = wordsOf(text).map(toKey).filter(Boolean);
  const spoken = ` ${keys.join(' ')} `;
  const noun = keys.some((key, i) => (key === 'ngan' && keys[i + 1] === 'sach' && !/^\d+$/.test(keys[i - 1] ?? '')) || (key === 'han' && keys[i + 1] === 'muc') || key === 'budget');
  const reads = String(text ?? '').trim().endsWith('?') || typedWords(text).includes('mấy') || READ_MARKERS.some((marker) => spoken.includes(marker)) || ASKING_LAST.includes(keys.at(-1));
  return noun && !reads;
}

// Does the user's own message support this proposal? `toolCalls` are the turn's, as the agent kept them (docs/03 `agentTurns.toolCalls`).
//  - a change verb in the message, for every kind (a transaction's note, or a question, can never be one), or for a set_budget of a category a budget statement (isBudgetStatement);
//  - set_budget: the limit is a whole number of dong equal to the one amount the parser finds in the message, never a number the model chose;
//  - copy_budgets: adjacent months;
//  - delete_transaction: the id is one a read tool of this turn returned.
function holds({ kind, args }, question, toolCalls) {
  if (!args) return false;
  if (kind === 'set_budget') {
    const { categoryId, month, limit } = args;
    const asked = hasChangeVerb(question) || (isId(categoryId) && isBudgetStatement(question));
    return asked && (categoryId === null || isId(categoryId)) && isMonth(month) && Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_MONEY && limit === amountIn(question);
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
