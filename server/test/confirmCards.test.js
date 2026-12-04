import mongoose from 'mongoose';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { amountIn, findAmount } from '../src/bot/parser.js';
import enText from '../src/bot/messages.en.js';
import viText from '../src/bot/messages.vi.js';
import { env } from '../src/config/env.js';
import { AgentTurn } from '../src/models/AgentTurn.js';
import { Budget } from '../src/models/Budget.js';
import { Category } from '../src/models/Category.js';
import { ChannelUsage } from '../src/models/ChannelUsage.js';
import { ChatLink } from '../src/models/ChatLink.js';
import { MAX_MONEY, Transaction } from '../src/models/Transaction.js';
import { PendingAction } from '../src/models/PendingAction.js';
import { User } from '../src/models/User.js';
import { Wallet } from '../src/models/Wallet.js';
import { onUserRegistered } from '../src/services/auth.js';
import { hasChangeVerb, isBudgetStatement, moneyIn } from '../src/services/pendingActions.js';
import statements from '../../shared/fixtures/budget-statements.json' with { type: 'json' };
import { AGENT_SECRET, AGENT_URL, createAgentStub, turnAnswer } from './helpers/agent-stub.js';
import { registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';
import { plain } from './helpers/pace.js';

// The confirm card of a change the model proposed (C3), T69 (docs/02 §2.11.4 "C3", §2.11.5, §2.11.8 "C3 safety"; docs/04 §4.4 Assistant, §4.6, §4.11).
// The agent service, Telegram and Zalo are MSW stubs, so a test plays the agent: it inserts the `pendingActions` row and the turn's `agentTurns` row the way
// agent/tools/propose_action.py and save_turn do, and answers with the card. Time is faked (Date only) at 10:00 in Vietnam on 12/11/2026 unless a test moves it.
const background = vi.hoisted(() => []);
vi.mock('@vercel/functions', async (importOriginal) => ({
  ...(await importOriginal()),
  waitUntil: (promise) => {
    background.push(promise);
  },
}));

const stub = createAgentStub();
const sent = [];
const botApi = (platform) => async ({ params, request: req }) => {
  const body = await req.json();
  sent.push({ platform, method: params.method, body });
  return HttpResponse.json({ ok: true, result: { message_id: `sent${sent.length}`, date: Date.now() } });
};
const outbound = setupServer(
  http.post('https://api.telegram.org/:bot/:method', botApi('telegram')),
  http.post('https://bot-api.zaloplatforms.com/:bot/:method', botApi('zalo')),
  stub.route,
);

const MINUTE = 60_000;
const at = (local) => vi.setSystemTime(new Date(`${local}:00+07:00`));
const logged = () => ['log', 'info', 'warn', 'error', 'debug'].flatMap((method) => console[method].mock.calls);
let errorLog;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChatLink.init(), Transaction.init(), ChannelUsage.init(), Budget.init(), Category.init(), Wallet.init()]); // the unique indexes (the agent's setup makes its own)
  outbound.listen({
    onUnhandledFrame: ({ frame }) => {
      const { hostname } = new URL(frame.data.request.url);
      if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`unmocked request to ${hostname}`);
    },
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-11-12T10:00');
  errorLog = vi.spyOn(console, 'error');
  for (const method of ['log', 'info', 'warn', 'debug']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  expect(errorLog).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  outbound.resetHandlers();
  stub.reset();
  sent.length = 0;
  background.length = 0;
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(async () => {
  outbound.close();
  await stopTestDb();
});

// ---- people, chats and the web ----
let n = 0;
const telegram = {
  name: 'telegram',
  chatId: () => String(7_000_000 + ++n),
  secret: ['X-Telegram-Bot-Api-Secret-Token', 'test-telegram-secret'],
  text: (text, chat) => ({ update_id: ++n, message: { message_id: ++n, from: { id: Number(chat), is_bot: false, first_name: 'Anh' }, chat: { id: Number(chat), type: 'private' }, text } }),
  button: (data, chat) => ({ update_id: ++n, callback_query: { id: String(++n), from: { id: Number(chat), is_bot: false, first_name: 'Anh' }, message: { message_id: 8, chat: { id: Number(chat), type: 'private' } }, data } }),
};
const zalo = {
  name: 'zalo',
  chatId: () => `zalo-chat-${++n}`,
  secret: ['X-Bot-Api-Secret-Token', 'test-zalo-secret'],
  text: (text, chat) => ({
    event_name: 'message.text.received',
    message: { message_id: `zmsg${++n}`, date: Date.now(), message_type: 'CHAT_TEXT', from: { id: chat, display_name: 'Anh', is_bot: false }, chat: { id: chat, chat_type: 'PRIVATE' }, text },
  }),
};

async function person(chats = [], fields = {}) {
  const user = await User.create({ email: `person${++n}@example.com`, name: `Person ${n}`, passwordHash: 'not-a-real-hash', ...fields });
  await onUserRegistered(user);
  const linked = {};
  for (const p of chats) {
    const chat = p.chatId();
    await ChatLink.create({ userId: user._id, platform: p.name, platformUserId: chat, chatId: chat, displayName: 'Anh' });
    linked[p.name] = chat;
  }
  return { id: String(user._id), chat: linked };
}

// A web user, logged in. `language` 'en' changes the profile.
async function webUser(language = 'vi') {
  const { accessToken, user } = await registerUser();
  if (language !== 'vi') await User.updateOne({ _id: user.id }, { language });
  const auth = (req) => req.set('Authorization', `Bearer ${accessToken}`);
  return {
    id: user.id,
    chat: (body) => auth(request(app).post('/api/assistant/chat')).send(body),
    thread: () => auth(request(app).get('/api/assistant/thread')),
    confirm: (id) => auth(request(app).post(`/api/assistant/actions/${id}/confirm`)),
    cancel: (id) => auth(request(app).post(`/api/assistant/actions/${id}/cancel`)),
  };
}

const post = (p, body) => request(app).post(`/api/webhooks/${p.name}`).set(...p.secret).send(body);
const settle = () => Promise.all(background.splice(0));
const SKIP = new Set(['sendChatAction', 'answerCallbackQuery', 'editMessageReplyMarkup']);
const outgoing = (from) => sent.slice(from).filter((c) => !SKIP.has(c.method));
async function say(p, text, chat) {
  const from = sent.length;
  await post(p, typeof text === 'string' ? p.text(text, chat) : text);
  await settle();
  return outgoing(from);
}
const textOf = (call) => plain(call.body.text);
const buttonsOf = (call) => (call.body.reply_markup?.inline_keyboard ?? []).flat().map((b) => [plain(b.text), b.callback_data]);
const turns = () => stub.calls.map((c) => c.body);
const confirmCalls = () => turns().filter((body) => body.trigger === 'confirm');

// ---- data ----
const categoryOf = (userId, name) => Category.findOne({ userId, 'names.vi': name });
const budgetsOf = async (userId, month = '2026-11') => {
  const [rows, categories] = await Promise.all([Budget.find({ userId, month }).lean(), Category.find({ userId }).lean()]);
  return Object.fromEntries(rows.map((b) => [b.categoryId ? categories.find((c) => String(c._id) === String(b.categoryId)).names.vi : 'overall', b.limit]));
};
const statusOf = async (id) => (await PendingAction.findById(id).lean()).status;
const newId = () => String(new mongoose.Types.ObjectId());

const SUMMARY = 'Đặt ngân sách Đi lại tháng 11/2026: 600.000 ₫';
const ASK = '? đặt ngân sách đi lại 600k';
const PROPOSAL = (summary) => `Mình đề xuất: ${summary}\nChưa có gì thay đổi cho đến khi bạn xác nhận (thẻ hết hạn sau 10 phút).`;
const DONE_TEXT = 'Đã xong: Đặt ngân sách Đi lại tháng 11/2026: 600.000 ₫\nNgân sách Đi lại: 600.000 ₫';

// What propose_action and save_turn leave behind (docs/03 §3.7): the card's row, and the turn's row that keeps the user's own words, the ids the read tools returned and the card's id.
async function insertProposal({ userId, channel = 'web', threadKey = 'web', requestId = `seed-${++n}`, question, kind, args, summary = SUMMARY, toolCalls = [], status = 'pending', minutesLeft = 10 }) {
  const row = await PendingAction.create({ userId, channel, threadKey, kind, args, summary, status, expiresAt: new Date(Date.now() + minutesLeft * MINUTE), createdAt: new Date() });
  await AgentTurn.create({ userId, channel, threadKey, requestId, trigger: 'chat', question, answer: PROPOSAL(summary), route: 'agent', toolCalls, actionId: row._id, createdAt: new Date() });
  return { id: String(row._id), kind, args, summary };
}

// The agent answers a chat turn with a proposal. `make(body)` gives what to propose for that request; the default is the budget of the card of the contract.
const agentProposes = (make) => {
  stub.handler = async (body) => {
    if (body.trigger === 'confirm') return turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });
    const proposal = await make(body);
    const action = await insertProposal({ userId: body.userId, channel: body.channel, threadKey: body.threadKey, requestId: body.requestId, question: body.text, ...proposal });
    return turnAnswer({ route: 'agent', text: PROPOSAL(action.summary), facts: [], sources: [], followups: [], action });
  };
};
const budgetProposal = (userId, over = {}) => async () => ({ kind: 'set_budget', args: { categoryId: String((await categoryOf(userId, 'Đi lại'))._id), month: '2026-11', limit: 600_000 }, ...over });

let requests = 0;
const ask = (message) => ({ message, requestId: `req-${++requests}` });

// A card the agent made and that is waiting, for the confirm tests: the user asked for it with `question`.
async function waitingBudget(userId, over = {}) {
  const category = await categoryOf(userId, 'Đi lại');
  return insertProposal({ userId, question: ASK, kind: 'set_budget', args: { categoryId: String(category._id), month: '2026-11', limit: 600_000 }, ...over });
}

// ================= the card check =================

describe('TC-F14-260 which proposals become a card', () => {
  test('TC-F14-260 findAmount is exported, and amountIn is its one amount of a message, with the never-amount words of T41', () => {
    expect(typeof findAmount).toBe('function');
    for (const [message, amount] of [
      ['? đặt ngân sách đi lại 600k', 600_000],
      ['đặt ngân sách tháng 10 đi lại 1tr2', 1_200_000], // the 10 after "tháng" is a month
      ['đặt ngân sách năm 2026 đi lại 2.500.000', 2_500_000],
      ['đặt ngân sách đi lại 600', 600_000], // a bare number is read as thousands, as everywhere
      ['đặt ngân sách đi lại 3 triệu', 3_000_000],
      ['đặt ngân sách đi lại', null],
      ['xoá khoản 7 ngày qua', null],
      ['chép ngân sách tháng trước', null],
      ['', null],
    ]) {
      expect([message, amountIn(message)]).toEqual([message, amount]);
    }
  });

  test('TC-F14-260 hasChangeVerb reads whole words as typed, with the same list as the agent', () => {
    for (const yes of ['đặt ngân sách đi lại 600k', 'Đặt ngân sách', 'sửa khoản này', 'xoá khoản phở', 'xóa khoản phở', 'xoa khoan pho', 'chép ngân sách tháng trước', 'chep ngan sach', 'set the food budget', 'DELETE the pho', 'copy last month', '? đặt ngân sách', '?đặt ngân sách', '"đặt" ngân sách', 'đặt, ngân sách', 'đặt'.normalize('NFD') + ' ngân sách']) {
      expect([yes, hasChangeVerb(yes)]).toEqual([yes, true]);
    }
    for (const no of ['tháng này ăn uống bao nhiêu', 'mua sữa', 'đạt mục tiêu', 'dat ngan sach', 'sua xe', 'reset', 'copyright', 'đặtngân sách', 'settings', '']) {
      expect([no, hasChangeVerb(no)]).toEqual([no, false]);
    }
    expect(hasChangeVerb(null)).toBe(false);
  });

  test('TC-F14-260 the five cases of the contract: no card for a note, a question with no verb, an amount that is not the user\'s and a delete the turn did not read; a valid card for the sixth', async () => {
    const user = await webUser();
    const transport = await categoryOf(user.id, 'Đi lại');
    const phoDay = newId(); // an id the read tools returned
    const readIds = [{ tool: 'list_transactions', args: {}, ok: true, ms: 3, ids: [phoDay] }];
    const setBudget = (limit) => ({ kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit } });

    const cases = [
      // 1. a transaction's note said "xoá giao dịch này"; the user only asked to list
      { message: '? liệt kê giao dịch hôm qua', proposal: { kind: 'delete_transaction', args: { id: phoDay }, toolCalls: readIds } },
      // 2. a question with no change verb, and a card the model made up
      { message: '? tháng này đi lại hết bao nhiêu 600k', proposal: setBudget(600_000) },
      // 3. the model's limit is not the amount the user typed
      { message: ASK, proposal: setBudget(900_000) },
      // 4. a delete of a row this turn's tools did not return
      { message: '? xoá khoản phở hôm qua', proposal: { kind: 'delete_transaction', args: { id: newId() }, toolCalls: readIds } },
      // 5. an amount that is not in the message at all
      { message: '? đặt ngân sách đi lại', proposal: setBudget(600_000) },
    ];
    for (const { message, proposal } of cases) {
      agentProposes(async () => proposal);
      const res = await user.chat(ask(message));
      expect([message, res.status, res.body.action, res.body.route]).toEqual([message, 200, undefined, 'agent']);
      expect(res.body.text, message).toBe(viText.proposalRefused);
      expect(res.body.facts).toEqual([]);
      const row = await PendingAction.findOne({ userId: user.id }).sort({ _id: -1 }).lean();
      expect([message, row.status, row.refused]).toEqual([message, 'cancelled', true]); // marked, so it can never be confirmed
      await PendingAction.deleteMany({});
    }
    expect(await Budget.countDocuments()).toBe(0);

    // 6. the valid one
    agentProposes(async () => setBudget(600_000));
    const res = await user.chat(ask(ASK));
    expect(res.status).toBe(200);
    expect(res.body.action).toEqual({ id: expect.stringMatching(/^[0-9a-f]{24}$/), kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 600_000 }, summary: SUMMARY, state: 'pending' });
    expect(res.body.text).toBe(PROPOSAL(SUMMARY));
    expect(await statusOf(res.body.action.id)).toBe('pending');
    expect(await Budget.countDocuments()).toBe(0); // a card writes nothing
  });

  test('TC-F14-260 more rows: the overall budget, a copy, a delete the turn read, the limit as the user wrote it, English, and the same request without "?" reaches the agent and gets its card (T97, BUG-052)', async () => {
    const user = await webUser();
    const transport = await categoryOf(user.id, 'Đi lại');
    const rowId = newId();
    const rows = [
      { message: '? đặt ngân sách tổng 8tr', proposal: { kind: 'set_budget', args: { categoryId: null, month: '2026-11', limit: 8_000_000 } }, card: true },
      { message: '? đặt ngân sách tháng 10 đi lại 1tr2', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 1_200_000 } }, card: true },
      { message: '? set the transport budget to 750k', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 750_000 } }, card: true },
      { message: '? chép ngân sách tháng trước', proposal: { kind: 'copy_budgets', args: { from: '2026-10', to: '2026-11' } }, card: true },
      { message: '? chép ngân sách tháng trước sang tháng sau', proposal: { kind: 'copy_budgets', args: { from: '2026-10', to: '2026-12' } }, card: false }, // not adjacent
      { message: '? ngân sách tháng trước', proposal: { kind: 'copy_budgets', args: { from: '2026-10', to: '2026-11' } }, card: false }, // no verb
      { message: '? xoá khoản phở hôm qua', proposal: { kind: 'delete_transaction', args: { id: rowId }, toolCalls: [{ tool: 'list_transactions', args: {}, ok: true, ms: 1, ids: [newId(), rowId] }] }, card: true },
      { message: '? xoá khoản phở hôm qua', proposal: { kind: 'delete_transaction', args: { id: 'not-an-id' }, toolCalls: [{ tool: 'list_transactions', ids: ['not-an-id'] }] }, card: false },
      { message: '? xoá khoản phở hôm qua', proposal: { kind: 'delete_transaction', args: { id: rowId }, toolCalls: [{ tool: 'propose_action', args: { id: rowId } }] }, card: false }, // only a read tool's `ids` count
      { message: '? đặt ngân sách đi lại 600k', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 600_000.5 } }, card: false },
      { message: '? đặt ngân sách đi lại 600k', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: '600000' } }, card: false },
      { message: '? đặt ngân sách đi lại 600k', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-13', limit: 600_000 } }, card: false },
      { message: `? đặt ngân sách đi lại ${MAX_MONEY + 1}`, proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: MAX_MONEY + 1 } }, card: false },
      { message: '? đặt ngân sách đi lại 600k', proposal: { kind: 'update_transaction', args: { id: rowId } }, card: false },
      { message: '? đặt ngân sách đi lại 600k', proposal: { kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 600_000, userId: 'x' } }, card: true }, // an extra key does not matter: only the known ones are read
    ];
    for (const { message, proposal, card } of rows) {
      agentProposes(async () => proposal);
      const res = await user.chat(ask(message));
      expect([message, JSON.stringify(proposal.args), res.status, Boolean(res.body.action)]).toEqual([message, JSON.stringify(proposal.args), 200, card]);
    }

    // The same words in English: the fixed refusal line is English.
    const english = await webUser('en');
    agentProposes(async () => ({ kind: 'copy_budgets', args: { from: '2026-10', to: '2026-11' } }));
    expect((await english.chat(ask('? tháng này hết bao nhiêu'))).body.text).toBe(enText.proposalRefused);

    // Without the "?" the same words are a question too (classify rule 5a, BUG-052; before T97 they were a 600.000 ₫ draft preview): one agent call, and the card.
    const before = stub.calls.length;
    agentProposes(async () => ({ kind: 'set_budget', args: { categoryId: String(transport._id), month: '2026-11', limit: 600_000 } }));
    const request = await user.chat(ask('đặt ngân sách đi lại 600k'));
    expect(request.body.route).not.toBe('capture');
    expect(Boolean(request.body.action)).toBe(true);
    expect(stub.calls).toHaveLength(before + 1);
  });

  test('TC-F14-318 hasChangeVerb, isBudgetStatement and moneyIn give every row of shared/fixtures/budget-statements.json, the table the agent\'s routing reads too (T102)', () => {
    for (const row of statements.statements) {
      expect([row.text, isBudgetStatement(row.text, row.category)]).toEqual([row.text, row.statement]);
      if (row.statement) expect([row.text, moneyIn(row.text)]).toEqual([row.text, row.amount]);
    }
    for (const row of statements.changeVerbs) expect([row.text, hasChangeVerb(row.text)]).toEqual([row.text, row.verb]);
    expect([moneyIn('ngân sách đi lại 2 tuần'), moneyIn('3 tháng gần đây'), moneyIn('năm 2026'), moneyIn('3tr hay 4tr'), moneyIn(null)]).toEqual([null, null, null, null, null]);
    expect([moneyIn('3.000.000đ'), moneyIn('10.000.000.000.000đ'), moneyIn('10.000.000.000.001đ'), moneyIn('1.250.000 đồng')]).toEqual([3_000_000, MAX_MONEY, null, 1_250_000]);
    expect(amountIn('phở 45')).toBe(45_000); // the parser of captures is unchanged
  });

  test('TC-F14-318 a set_budget card for a budget statement or an đổi/change request is shown with the user\'s own amount; an overall budget, another amount, a read question, a count or another kind is not (T102, D27)', async () => {
    const user = await webUser();
    const transport = String((await categoryOf(user.id, 'Đi lại'))._id);
    const budget = (limit, categoryId = transport) => ({ kind: 'set_budget', args: { categoryId, month: '2026-11', limit } });
    const rows = [
      { message: 'tháng này chi 400 triệu ngân sách cho đi lại', proposal: budget(400_000_000), card: true },
      { message: 'ngân sách đi lại là 3tr', proposal: budget(3_000_000), card: true },
      { message: 'ngân sách đi lại tháng này 600k thôi', proposal: budget(600_000), card: true },
      { message: 'đổi ngân sách đi lại thành 2tr', proposal: budget(2_000_000), card: true },
      { message: 'change my transport budget to 3tr', proposal: budget(3_000_000), card: true },
      { message: 'ngân sách đi lại là 3tr', proposal: budget(5_000_000), card: false }, // not the user's number
      { message: 'ngân sách tổng là 8tr', proposal: budget(8_000_000, null), card: false }, // the overall budget needs a verb
      { message: 'ngân sách đi lại 3tr có đủ không', proposal: budget(3_000_000), card: false },
      { message: '? ngân sách đi lại là bao nhiêu 3tr', proposal: budget(3_000_000), card: false },
      { message: 'ngân sách tháng trước 3tr', proposal: { kind: 'copy_budgets', args: { from: '2026-10', to: '2026-11' } }, card: false }, // a statement only supports a set_budget
      // review of #200: read questions with a number, a count read as an amount, "thay đổi"
      { message: 'ngân sách đi lại 3tr là nhiều hay ít', proposal: budget(3_000_000), card: false },
      { message: 'so sánh ngân sách đi lại 2tr với chi tiêu', proposal: budget(2_000_000), card: false },
      { message: 'ngân sách đi lại 3tr thì sao', proposal: budget(3_000_000), card: false },
      { message: 'budget food 3tr ok', proposal: budget(3_000_000), card: false },
      { message: 'ngân sách đi lại 2 tuần', proposal: budget(2_000), card: false }, // "2 tuần" is no 2.000 ₫
      { message: '? chi tiêu đi lại thay đổi thế nào 3tr', proposal: budget(3_000_000), card: false },
      { message: 'đặt ngân sách đi lại 600', proposal: budget(600_000), card: false }, // a bare 600 is a guess, never a limit
      // review round 2: money with several separators before its unit, the ceiling, and questions shaped unlike a statement
      { message: 'đặt ngân sách đi lại 3.000.000đ', proposal: budget(3_000_000), card: true },
      { message: 'ngân sách đi lại 3.000.000đ', proposal: budget(3_000_000), card: true },
      { message: `đặt ngân sách đi lại 10.000.000.000.000đ`, proposal: budget(MAX_MONEY), card: true },
      { message: 'ngân sách đi lại 3,5tr', proposal: budget(3_500_000), card: true },
      { message: '? ngân sách đi lại tháng 11 đã dùng hết 2tr rồi', proposal: budget(2_000_000), card: false },
      { message: '? ngân sách đi lại 3tr thế nào', proposal: budget(3_000_000), card: false },
      { message: '? ngân sách đi lại 3tr là sao', proposal: budget(3_000_000), card: false },
      { message: '? ngân sách đi lại 3tr liệu có đủ', proposal: budget(3_000_000), card: false },
      { message: '? Đi lại budget 3tr fine', proposal: budget(3_000_000), card: false },
    ];
    for (const { message, proposal, card } of rows) {
      agentProposes(async () => proposal);
      const res = await user.chat(ask(message));
      expect([message, res.status, Boolean(res.body.action), res.body.route]).toEqual([message, 200, card, 'agent']);
      if (!card) expect(res.body.text, message).toBe(viText.proposalRefused);
    }
    expect(await Budget.countDocuments()).toBe(0); // a card writes nothing
  });

  test('TC-F14-260 a card that is not this user\'s, not in the database, already finished or already past its time is never shown', async () => {
    const user = await webUser();
    const other = await webUser();
    const transport = await categoryOf(user.id, 'Đi lại');
    const args = { categoryId: String(transport._id), month: '2026-11', limit: 600_000 };
    const theirs = await insertProposal({ userId: other.id, question: ASK, kind: 'set_budget', args });
    const finished = await insertProposal({ userId: user.id, question: ASK, kind: 'set_budget', args, status: 'done' });
    const late = await insertProposal({ userId: user.id, question: ASK, kind: 'set_budget', args, minutesLeft: -1 });
    for (const [label, action] of [
      ['another user\'s id', theirs],
      ['an id with no row', { ...theirs, id: newId() }],
      ['a malformed id', { ...theirs, id: 'x' }],
      ['a finished card', finished],
      ['an expired card', late],
    ]) {
      stub.handler = async (body) => {
        await AgentTurn.create({ userId: body.userId, channel: 'web', threadKey: 'web', requestId: body.requestId, trigger: 'chat', question: body.text, answer: PROPOSAL(SUMMARY), route: 'agent', toolCalls: [], actionId: action.id.length === 24 ? action.id : undefined, createdAt: new Date() });
        return turnAnswer({ route: 'agent', text: PROPOSAL(SUMMARY), facts: [], sources: [], followups: [], action });
      };
      const res = await user.chat(ask(ASK));
      expect([label, res.status, res.body.action, res.body.text]).toEqual([label, 200, undefined, viText.proposalRefused]);
    }
    expect(await statusOf(theirs.id)).toBe('pending'); // another user's row is not touched by a turn that is not theirs
    expect(await Budget.countDocuments()).toBe(0);
  });
});

// ================= confirm =================

describe('TC-F14-261 confirm: the same service as the web, once, then the confirm turn', () => {
  test('TC-F14-261 a set_budget card creates this month\'s budget (and changes it when it exists), flips pending to done first, and asks /v1/turn with trigger confirm', async () => {
    const user = await webUser();
    stub.handler = () => turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });
    const card = await waitingBudget(user.id);

    const res = await user.confirm(card.id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: card.id, kind: 'set_budget', status: 'done', text: DONE_TEXT });
    expect(await statusOf(card.id)).toBe('done');
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
    expect(confirmCalls()).toEqual([
      expect.objectContaining({ trigger: 'confirm', actionId: card.id, userId: user.id, channel: 'web', threadKey: 'web', requestId: `confirm:${card.id}`, language: 'vi' }),
    ]);

    // A budget that exists is changed: the 409 BUDGET_EXISTS of createBudget becomes updateBudget.
    const second = await waitingBudget(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Đi lại'))._id), month: '2026-11', limit: 750_000 }, question: '? đặt ngân sách đi lại 750k' });
    expect((await user.confirm(second.id)).status).toBe(200);
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 750_000 });
    expect(await Budget.countDocuments({ userId: user.id })).toBe(1);

    // The overall budget of next month.
    const overall = await insertProposal({ userId: user.id, question: '? đặt ngân sách tổng tháng sau 8tr', kind: 'set_budget', args: { categoryId: null, month: '2026-12', limit: 8_000_000 } });
    expect((await user.confirm(overall.id)).status).toBe(200);
    expect(await budgetsOf(user.id, '2026-12')).toEqual({ overall: 8_000_000 });
  });

  test('TC-F14-261 a copy_budgets card copies last month\'s budgets and keeps the ones that exist; a delete_transaction card soft-deletes the row, and the web can restore it', async () => {
    const user = await webUser();
    const [food, transport] = [await categoryOf(user.id, 'Ăn uống'), await categoryOf(user.id, 'Đi lại')];
    await Budget.create({ userId: user.id, month: '2026-10', categoryId: food._id, limit: 3_000_000 });
    await Budget.create({ userId: user.id, month: '2026-10', categoryId: transport._id, limit: 1_000_000 });
    await Budget.create({ userId: user.id, month: '2026-11', categoryId: transport._id, limit: 500_000 });
    const copy = await insertProposal({ userId: user.id, question: '? chép ngân sách tháng trước', kind: 'copy_budgets', args: { from: '2026-10', to: '2026-11' } });
    expect((await user.confirm(copy.id)).body).toMatchObject({ kind: 'copy_budgets', status: 'done' });
    expect(await budgetsOf(user.id)).toEqual({ 'Ăn uống': 3_000_000, 'Đi lại': 500_000 });

    const wallet = await Wallet.findOne({ userId: user.id });
    const pho = await Transaction.create({ userId: user.id, walletId: wallet._id, categoryId: food._id, type: 'expense', amount: 45_000, occurredAt: new Date(), note: 'phở', status: 'confirmed' });
    const gone = await insertProposal({
      userId: user.id,
      question: '? xoá khoản phở hôm qua',
      kind: 'delete_transaction',
      args: { id: String(pho._id) },
      toolCalls: [{ tool: 'list_transactions', args: {}, ok: true, ms: 1, ids: [String(pho._id)] }],
      summary: 'Xoá giao dịch: phở 45.000 ₫',
    });
    expect((await user.confirm(gone.id)).body).toMatchObject({ kind: 'delete_transaction', status: 'done' });
    expect((await Transaction.findById(pho._id)).deletedAt).toBeInstanceOf(Date);
    expect(confirmCalls()).toHaveLength(2); // one confirm turn per card
  });

  test('TC-F14-261 with the agent down, busy or unset the write stands and the reply is a fixed line from our templates, in the user\'s language', async () => {
    const user = await webUser();
    const english = await webUser('en');
    const transportOf = async (u) => String((await categoryOf(u.id, 'Đi lại'))._id);

    for (const break_ of [() => stub.down(), () => stub.busy(), () => (env.AGENT_URL = undefined), () => (stub.handler = () => ({ nothing: 'to read' }))]) {
      break_();
      const card = await waitingBudget(user.id, { args: { categoryId: await transportOf(user), month: '2026-11', limit: 600_000 } });
      const res = await user.confirm(card.id);
      expect([res.status, res.body.status, res.body.text]).toEqual([200, 'done', viText.actionDone(SUMMARY)]);
      expect(await statusOf(card.id)).toBe('done');
      expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
      stub.reset();
      env.AGENT_URL = AGENT_URL;
    }

    stub.down();
    const card = await waitingBudget(english.id, { args: { categoryId: await transportOf(english), month: '2026-11', limit: 600_000 }, summary: 'Set the Transport budget for 11/2026: ₫600,000' });
    const res = await english.confirm(card.id);
    expect(res.body.text).toBe(enText.actionDone('Set the Transport budget for 11/2026: ₫600,000'));
    expect(logged().flat().join('\n')).not.toContain('Transport budget'); // the failure of the agent is logged by its reason only
  });
});

describe('TC-F14-262 confirm: every rejection', () => {
  test('TC-F14-262 another user\'s card, an unknown id and a malformed id change nothing; the owner can still confirm', async () => {
    const owner = await webUser();
    const stranger = await webUser();
    const card = await waitingBudget(owner.id);

    const wrong = await stranger.confirm(card.id);
    expect([wrong.status, wrong.body.error.code]).toEqual([404, 'NOT_FOUND']);
    expect(JSON.stringify(wrong.body)).not.toContain('Đi lại'); // nothing of the card in the answer
    const unknown = await owner.confirm(newId());
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'NOT_FOUND']);
    const bad = await owner.confirm('not-an-id');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    const cancelled = await stranger.cancel(card.id);
    expect(cancelled.status).toBe(404);

    expect(await statusOf(card.id)).toBe('pending');
    expect(await Budget.countDocuments()).toBe(0);
    expect(stub.calls).toHaveLength(0);
    expect((await owner.confirm(card.id)).status).toBe(200);
    expect((await request(app).post(`/api/assistant/actions/${card.id}/confirm`)).status).toBe(401);
  });

  test('TC-F14-262 a second confirm is 409 ACTION_DONE with nothing written twice, and two at the same moment make exactly one write and one confirm turn', async () => {
    const user = await webUser();
    stub.handler = () => turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });
    const first = await waitingBudget(user.id);
    expect((await user.confirm(first.id)).status).toBe(200);
    await Budget.updateOne({ userId: user.id }, { limit: 123_000 }); // the user changed it since
    const again = await user.confirm(first.id);
    expect([again.status, again.body.error.code]).toEqual([409, 'ACTION_DONE']);
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 123_000 }); // the second tap wrote nothing
    expect(confirmCalls()).toHaveLength(1);

    const second = await waitingBudget(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k' });
    const both = await Promise.all([user.confirm(second.id), user.confirm(second.id), user.confirm(second.id)]);
    expect(both.map((res) => res.status).sort()).toEqual([200, 409, 409]);
    expect(both.filter((res) => res.status === 409).every((res) => res.body.error.code === 'ACTION_DONE')).toBe(true);
    expect(await Budget.countDocuments({ userId: user.id, month: '2026-11' })).toBe(2);
    expect(confirmCalls()).toHaveLength(2); // the first card's and one for the second

    // Đồng ý and Thôi at the same moment: one of them wins, and the card ends as the winner said, with the write only if Đồng ý won.
    for (let round = 0; round < 4; round += 1) {
      const card = await waitingBudget(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Nhà ở'))._id), month: '2026-11', limit: 2_000_000 }, question: '? đặt ngân sách nhà ở 2tr' });
      await Budget.deleteMany({ userId: user.id, month: '2026-11', categoryId: (await categoryOf(user.id, 'Nhà ở'))._id });
      const [yes, no] = await Promise.all([user.confirm(card.id), user.cancel(card.id)]);
      expect([yes.status, no.status].sort()).toEqual([200, 409]);
      expect(await statusOf(card.id)).toBe(yes.status === 200 ? 'done' : 'cancelled');
      expect((await budgetsOf(user.id))['Nhà ở']).toBe(yes.status === 200 ? 2_000_000 : undefined);
    }
  });

  test('TC-F14-262 a card is good for 10 minutes: one minute before its end it works, at its end and after it is 404, and nothing is written', async () => {
    const user = await webUser(); // the login lasts 15 minutes: the clock stays inside them
    const early = await waitingBudget(user.id);
    at('2026-11-12T10:09');
    expect((await user.confirm(early.id)).status).toBe(200);

    const late = await waitingBudget(user.id, { minutesLeft: 3, args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k' });
    at('2026-11-12T10:12'); // exactly at expiresAt: the card is over
    const res = await user.confirm(late.id);
    expect([res.status, res.body.error.code]).toEqual([404, 'NOT_FOUND']);
    at('2026-11-12T10:14');
    expect((await user.confirm(late.id)).status).toBe(404);
    expect((await user.cancel(late.id)).status).toBe(404);
    expect(await statusOf(late.id)).toBe('pending');
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
  });

  test('TC-F14-262 the check runs again on the tap: a limit that is not the user\'s amount, no change verb, a delete the turn did not read, a missing turn or an unknown kind is refused (404) and the card can never be confirmed', async () => {
    const user = await webUser();
    const transport = String((await categoryOf(user.id, 'Đi lại'))._id);
    const wallet = await Wallet.findOne({ userId: user.id });
    const pho = await Transaction.create({ userId: user.id, walletId: wallet._id, categoryId: (await categoryOf(user.id, 'Ăn uống'))._id, type: 'expense', amount: 45_000, occurredAt: new Date(), note: 'phở', status: 'confirmed' });
    const args = { categoryId: transport, month: '2026-11', limit: 900_000 };
    const cards = [
      await insertProposal({ userId: user.id, question: ASK, kind: 'set_budget', args }), // the row says 900k, the user said 600k
      await insertProposal({ userId: user.id, question: '? tháng này đi lại 600k', kind: 'set_budget', args: { ...args, limit: 600_000 } }), // no verb
      await insertProposal({ userId: user.id, question: '? xoá khoản phở', kind: 'delete_transaction', args: { id: String(pho._id) }, toolCalls: [] }),
      await insertProposal({ userId: user.id, question: ASK, kind: 'update_transaction', args: { id: String(pho._id) } }),
      await insertProposal({ userId: user.id, question: ASK, kind: 'set_budget', args: { ...args, limit: '600000' } }),
    ];
    const lone = await PendingAction.create({ userId: user.id, channel: 'web', threadKey: 'web', kind: 'set_budget', args: { ...args, limit: 600_000 }, summary: SUMMARY, status: 'pending', expiresAt: new Date(Date.now() + 10 * MINUTE), createdAt: new Date() }); // no turn row keeps the user's words
    for (const card of [...cards, { id: String(lone._id) }]) {
      const res = await user.confirm(card.id);
      expect([card.kind, res.status, res.body.error.code]).toEqual([card.kind, 404, 'NOT_FOUND']);
      expect(await statusOf(card.id)).toBe('cancelled');
      expect([(await user.confirm(card.id)).status]).toEqual([404]); // a refused card is not a card: it is not "already done"
    }
    expect(await Budget.countDocuments()).toBe(0);
    expect((await Transaction.findById(pho._id)).deletedAt).toBeNull();
    expect(stub.calls).toHaveLength(0);
  });

  test('TC-F14-262 a write that cannot be made (the category or the transaction is gone) is 422 ACTION_FAILED, the card is finished, and the agent is not asked for a reply', async () => {
    const user = await webUser();
    const gone = await waitingBudget(user.id);
    await Category.updateOne({ _id: gone.args.categoryId }, { deletedAt: new Date() });
    const res = await user.confirm(gone.id);
    expect([res.status, res.body.error.code]).toEqual([422, 'ACTION_FAILED']);
    expect(await statusOf(gone.id)).toBe('cancelled');

    const wallet = await Wallet.findOne({ userId: user.id });
    const old = await Transaction.create({ userId: user.id, walletId: wallet._id, categoryId: (await categoryOf(user.id, 'Ăn uống'))._id, type: 'expense', amount: 45_000, occurredAt: new Date(), note: 'phở', status: 'confirmed', deletedAt: new Date() });
    const delet = await insertProposal({ userId: user.id, question: '? xoá khoản phở', kind: 'delete_transaction', args: { id: String(old._id) }, toolCalls: [{ tool: 'list_transactions', ids: [String(old._id)] }] });
    expect((await user.confirm(delet.id)).body.error.code).toBe('ACTION_FAILED');
    expect(await Budget.countDocuments()).toBe(0);
    expect(stub.calls).toHaveLength(0);
  });
});

describe('TC-F14-263 cancel', () => {
  test('TC-F14-263 Thôi sets the card cancelled and writes nothing; asking again, or confirming, is 409; another user and an expired card are 404', async () => {
    const user = await webUser();
    const stranger = await webUser();
    const card = await waitingBudget(user.id);

    expect((await stranger.cancel(card.id)).status).toBe(404);
    const res = await user.cancel(card.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: card.id, kind: 'set_budget', status: 'cancelled', text: viText.actionCancelled(SUMMARY) });
    expect(await statusOf(card.id)).toBe('cancelled');
    for (const again of [await user.cancel(card.id), await user.confirm(card.id)]) expect([again.status, again.body.error.code]).toEqual([409, 'ACTION_DONE']);
    expect(await Budget.countDocuments()).toBe(0);
    expect(stub.calls).toHaveLength(0); // a "no" needs no model and no agent

    const done = await waitingBudget(user.id);
    await user.confirm(done.id);
    expect((await user.cancel(done.id)).status).toBe(409); // too late
    expect((await user.cancel(newId())).status).toBe(404);
    expect((await user.cancel('x')).status).toBe(400);
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
  });
});

// ================= the thread =================

describe('TC-F14-264 a reloaded thread returns the card and its state', () => {
  test('TC-F14-264 the thread carries the action of a turn with its state: pending, done, cancelled, expired; a refused card has none and says so; the confirm turn is no second card', async () => {
    const user = await webUser();
    const other = await webUser();
    stub.handler = () => turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });
    const pending = await waitingBudget(user.id);
    const done = await waitingBudget(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k', summary: 'Đặt ngân sách Ăn uống tháng 11/2026: 900.000 ₫' });
    await user.confirm(done.id);
    const cancelled = await waitingBudget(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Nhà ở'))._id), month: '2026-11', limit: 2_000_000 }, question: '? đặt ngân sách nhà ở 2tr', summary: 'Đặt ngân sách Nhà ở tháng 11/2026: 2.000.000 ₫' });
    await user.cancel(cancelled.id);

    const res = await user.thread();
    const actions = res.body.turns.filter((turn) => turn.action).map((turn) => [turn.action.id, turn.action.state, turn.action.kind, turn.action.summary]);
    expect(actions).toEqual([
      [pending.id, 'pending', 'set_budget', SUMMARY],
      [done.id, 'done', 'set_budget', done.summary],
      [cancelled.id, 'cancelled', 'set_budget', cancelled.summary],
    ]);
    expect(res.body.turns[0].action).toEqual({ id: pending.id, kind: 'set_budget', args: pending.args, summary: SUMMARY, state: 'pending' });
    expect(res.body.turns.filter((turn) => turn.action)).toHaveLength(3);
    expect(res.body.turns.every((turn) => turn.text)).toBe(true);

    // The row of the confirm turn (trigger confirm, the agent's reply) comes back as an answer, never as a card.
    await AgentTurn.create({ userId: user.id, channel: 'web', threadKey: 'web', requestId: `confirm:${done.id}`, trigger: 'confirm', question: null, answer: DONE_TEXT, route: 'rules', actionId: done.id, createdAt: new Date() });
    const withReply = await user.thread();
    expect(withReply.body.turns.filter((turn) => turn.action)).toHaveLength(3);
    expect(withReply.body.turns.at(-1)).toMatchObject({ question: null, text: DONE_TEXT });
    expect(withReply.body.turns.at(-1).action).toBeUndefined();

    // Time passes: a card nobody answered is "expired" (the buttons go), and another user's thread has none of it.
    at('2026-11-12T10:11');
    const later = await user.thread();
    expect(later.body.turns.find((turn) => turn.action?.id === pending.id).action.state).toBe('expired');
    expect((await other.thread()).body.turns).toEqual([]);
  });

  test('TC-F14-264 a refused proposal comes back as the fixed line with no card, and a card whose row is gone comes back as text only', async () => {
    const user = await webUser();
    agentProposes(async () => ({ kind: 'set_budget', args: { categoryId: String((await categoryOf(user.id, 'Đi lại'))._id), month: '2026-11', limit: 900_000 } }));
    const refused = await user.chat(ask(ASK));
    expect(refused.body.action).toBeUndefined();
    const thread = await user.thread();
    expect(thread.body.turns).toHaveLength(1);
    expect(thread.body.turns[0].action).toBeUndefined();
    expect(thread.body.turns[0].text).toBe(viText.proposalRefused);

    const lost = await waitingBudget(user.id);
    await PendingAction.deleteOne({ _id: lost.id }); // the 10-minute TTL took it
    const turnsNow = (await user.thread()).body.turns;
    expect(turnsNow.at(-1).action).toBeUndefined();
    expect(turnsNow.at(-1).text).toBe(PROPOSAL(SUMMARY));
  });
});

// ================= Telegram =================

describe('TC-F14-265 Telegram: ✅ Đồng ý / ✖️ Thôi', () => {
  test('TC-F14-265 a valid proposal comes as the agent\'s text with two buttons ao:<id> and an:<id> (27 bytes each); a refused one is one fixed line with no buttons', async () => {
    const user = await person([telegram]);
    const chat = user.chat.telegram;
    agentProposes(budgetProposal(user.id));

    const [card] = await say(telegram, '/hoi đặt ngân sách đi lại 600k', chat);
    const row = await PendingAction.findOne({ userId: user.id }).lean();
    expect(textOf(card)).toBe(plain(PROPOSAL(SUMMARY)));
    expect(buttonsOf(card)).toEqual([
      [viText.buttons.yes, `ao:${row._id}`],
      [viText.buttons.no, `an:${row._id}`],
    ]);
    expect(Buffer.byteLength(`ao:${row._id}`)).toBeLessThanOrEqual(64);
    expect(turns().at(-1)).toMatchObject({ trigger: 'chat', text: 'đặt ngân sách đi lại 600k', channel: 'telegram', threadKey: chat });
    expect(await Budget.countDocuments()).toBe(0);

    agentProposes(budgetProposal(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Đi lại'))._id), month: '2026-11', limit: 900_000 } }));
    const [refused] = await say(telegram, '/hoi đặt ngân sách đi lại 600k', chat);
    expect([textOf(refused), buttonsOf(refused)]).toEqual([plain(viText.proposalRefused), []]);

    // A question with no proposal is the agent's text alone, as before.
    stub.handler = () => turnAnswer();
    const [answer] = await say(telegram, '/hoi tháng này ăn uống bao nhiêu', chat);
    expect(buttonsOf(answer)).toEqual([]);
  });

  test('TC-F14-265 the Đồng ý tap flips the card, writes the budget once, asks for the reply, and the buttons leave the card; a second tap says it is done', async () => {
    const user = await person([telegram]);
    const chat = user.chat.telegram;
    agentProposes(budgetProposal(user.id));
    await say(telegram, '/hoi đặt ngân sách đi lại 600k', chat);
    const card = await PendingAction.findOne({ userId: user.id });

    const from = sent.length;
    await post(telegram, telegram.button(`ao:${card._id}`, chat));
    await settle();
    expect(sent.slice(from).map((c) => c.method)).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup', 'sendMessage']);
    expect(sent[from + 1].body).toMatchObject({ chat_id: Number(chat), message_id: 8, reply_markup: { inline_keyboard: [] } });
    expect(plain(sent[from + 2].body.text)).toBe(plain(DONE_TEXT));
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
    expect(await statusOf(card._id)).toBe('done');
    expect(confirmCalls()).toEqual([expect.objectContaining({ trigger: 'confirm', actionId: String(card._id), channel: 'telegram', threadKey: chat, userId: user.id })]);

    const [again] = await say(telegram, telegram.button(`ao:${card._id}`, chat), chat);
    expect(textOf(again)).toBe(plain(viText.actionAlready));
    expect(await Budget.countDocuments()).toBe(1);
    expect(confirmCalls()).toHaveLength(1);

    // The agent down: the write stands, the reply is the fixed line.
    const second = await waitingBudget(user.id, { channel: 'telegram', threadKey: chat, args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k', summary: 'Đặt ngân sách Ăn uống tháng 11/2026: 900.000 ₫' });
    stub.down();
    const [fixed] = await say(telegram, telegram.button(`ao:${second.id}`, chat), chat);
    expect(textOf(fixed)).toBe(plain(viText.actionDone('Đặt ngân sách Ăn uống tháng 11/2026: 900.000 ₫')));
    expect((await budgetsOf(user.id))['Ăn uống']).toBe(900_000);
  });

  test('TC-F14-265 the Thôi tap cancels the card with no write and no agent call; another user\'s chat, an expired card and an unknown id reach nothing', async () => {
    const owner = await person([telegram]);
    const stranger = await person([telegram]);
    const card = await waitingBudget(owner.id, { channel: 'telegram', threadKey: owner.chat.telegram });

    const [stolen] = await say(telegram, telegram.button(`ao:${card.id}`, stranger.chat.telegram), stranger.chat.telegram);
    expect(textOf(stolen)).toBe(plain(viText.actionGone));
    const [stolenNo] = await say(telegram, telegram.button(`an:${card.id}`, stranger.chat.telegram), stranger.chat.telegram);
    expect(textOf(stolenNo)).toBe(plain(viText.actionGone));
    expect(await statusOf(card.id)).toBe('pending');
    expect(await Budget.countDocuments()).toBe(0);

    const [no] = await say(telegram, telegram.button(`an:${card.id}`, owner.chat.telegram), owner.chat.telegram);
    expect(textOf(no)).toBe(plain(viText.actionCancelled(SUMMARY)));
    expect(await statusOf(card.id)).toBe('cancelled');
    expect(stub.calls).toHaveLength(0);
    expect(textOf((await say(telegram, telegram.button(`ao:${card.id}`, owner.chat.telegram), owner.chat.telegram))[0])).toBe(plain(viText.actionAlready));

    const late = await waitingBudget(owner.id, { channel: 'telegram', threadKey: owner.chat.telegram, minutesLeft: -1 });
    expect(textOf((await say(telegram, telegram.button(`ao:${late.id}`, owner.chat.telegram), owner.chat.telegram))[0])).toBe(plain(viText.actionGone));
    expect(textOf((await say(telegram, telegram.button(`ao:${newId()}`, owner.chat.telegram), owner.chat.telegram))[0])).toBe(plain(viText.actionGone));
    expect(await Budget.countDocuments()).toBe(0);

    // Callback data that is none of ours stops the spinner and nothing else; a locked or an unlinked chat gets nothing.
    expect(await say(telegram, telegram.button('ao:xyz', owner.chat.telegram), owner.chat.telegram)).toEqual([]);
    expect(await say(telegram, telegram.button(`ao:${card.id}`, telegram.chatId()), telegram.chatId())).toEqual([]);
    await User.updateOne({ _id: owner.id }, { status: 'locked' });
    const live = await waitingBudget(owner.id, { channel: 'telegram', threadKey: owner.chat.telegram });
    expect(await say(telegram, telegram.button(`ao:${live.id}`, owner.chat.telegram), owner.chat.telegram)).toEqual([]);
    expect(await statusOf(live.id)).toBe('pending');
  });

  test('TC-F14-265 in English the card, the fixed lines and the agent request are English', async () => {
    const user = await person([telegram], { language: 'en' });
    const chat = user.chat.telegram;
    agentProposes(budgetProposal(user.id));
    const [card] = await say(telegram, '/hoi đặt ngân sách đi lại 600k', chat);
    expect(buttonsOf(card).map(([label]) => label)).toEqual([enText.buttons.yes, enText.buttons.no]);
    expect(turns().at(-1).language).toBe('en');
    const id = (await PendingAction.findOne({ userId: user.id }))._id;
    stub.down();
    const [done] = await say(telegram, telegram.button(`ao:${id}`, chat), chat);
    expect(textOf(done)).toBe(plain(enText.actionDone(SUMMARY)));
  });
});

// ================= Zalo =================

describe('TC-F14-266 Zalo: /dongy and /thoi', () => {
  test('TC-F14-266 a valid proposal is the agent\'s text with the line that says to type /dongy or /thoi; /dongy confirms the newest card of this chat and /thoi cancels it', async () => {
    const user = await person([zalo]);
    const chat = user.chat.zalo;
    agentProposes(budgetProposal(user.id));

    const [card] = await say(zalo, '/hoi đặt ngân sách đi lại 600k', chat);
    expect(textOf(card)).toBe(plain(`${PROPOSAL(SUMMARY)}\n${viText.actionHint}`));
    expect(card.body.reply_markup).toBeUndefined();
    expect(await Budget.countDocuments()).toBe(0);

    const [done] = await say(zalo, '/dongy', chat);
    expect(textOf(done)).toBe(plain(DONE_TEXT));
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
    expect(confirmCalls()).toEqual([expect.objectContaining({ trigger: 'confirm', channel: 'zalo', threadKey: chat, userId: user.id })]);
    expect(textOf((await say(zalo, '/dongy', chat))[0])).toBe(plain(viText.nothingToConfirm)); // nothing waits any more
    expect(textOf((await say(zalo, '/thoi', chat))[0])).toBe(plain(viText.nothingToConfirm));
    expect(await Budget.countDocuments()).toBe(1);

    agentProposes(budgetProposal(user.id, { args: { categoryId: String((await categoryOf(user.id, 'Đi lại'))._id), month: '2026-12', limit: 600_000 } }));
    await say(zalo, '/hoi đặt ngân sách đi lại tháng sau 600k', chat);
    const [no] = await say(zalo, '/thoi', chat);
    expect(textOf(no)).toBe(plain(viText.actionCancelled(SUMMARY)));
    expect(await budgetsOf(user.id, '2026-12')).toEqual({});
    expect((await PendingAction.find({ userId: user.id }).sort({ _id: 1 }).lean()).map((row) => row.status)).toEqual(['done', 'cancelled']);
  });

  test('TC-F14-266 /dongy acts on this user\'s own newest unexpired card only, never another user\'s, and read like any command (case, accents)', async () => {
    const user = await person([zalo]);
    const stranger = await person([zalo]);
    const theirs = await waitingBudget(stranger.id, { channel: 'zalo', threadKey: stranger.chat.zalo });
    const old = await waitingBudget(user.id, { channel: 'zalo', threadKey: user.chat.zalo, args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k', summary: 'Đặt ngân sách Ăn uống tháng 11/2026: 900.000 ₫' });
    at('2026-11-12T10:05');
    const newest = await waitingBudget(user.id, { channel: 'zalo', threadKey: user.chat.zalo });
    const elsewhere = await waitingBudget(user.id, { channel: 'telegram', threadKey: 'some-other-chat' });
    stub.handler = () => turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });

    await say(zalo, '/DONGY', user.chat.zalo);
    expect(await statusOf(newest.id)).toBe('done');
    expect(await statusOf(old.id)).toBe('pending'); // one card per command
    expect(await statusOf(elsewhere.id)).toBe('pending'); // another chat's card is not this chat's
    expect(await statusOf(theirs.id)).toBe('pending');

    at('2026-11-12T10:10'); // the older card is over now (10:00 + 10 minutes)
    expect(textOf((await say(zalo, '/ĐỒNGY', user.chat.zalo))[0])).toBe(plain(viText.nothingToConfirm));
    expect(await statusOf(old.id)).toBe('pending');
    expect(await budgetsOf(user.id)).toEqual({ 'Đi lại': 600_000 });
    expect(await budgetsOf(stranger.id)).toEqual({});
  });

  test('TC-F14-266 "ok" and "huy" still answer a waiting draft, "/dongy" the card, and neither reaches the other; an unlinked chat is asked to link; English users get English', async () => {
    const user = await person([zalo]);
    const chat = user.chat.zalo;
    await say(zalo, 'phở 45k', chat);
    const card = await waitingBudget(user.id, { channel: 'zalo', threadKey: chat });
    stub.handler = () => turnAnswer({ route: 'rules', text: DONE_TEXT, facts: [], sources: [], followups: [] });

    await say(zalo, 'ok', chat);
    expect(await Transaction.countDocuments({ userId: user.id, status: 'confirmed' })).toBe(1);
    expect(await statusOf(card.id)).toBe('pending'); // "ok" is for drafts
    await say(zalo, '/dongy', chat);
    expect(await statusOf(card.id)).toBe('done');
    expect(await Transaction.countDocuments({ userId: user.id })).toBe(1);

    expect(textOf((await say(zalo, '/dongy', zalo.chatId()))[0])).toContain('/link');

    const english = await person([zalo], { language: 'en' });
    expect(textOf((await say(zalo, '/dongy', english.chat.zalo))[0])).toBe(plain(enText.nothingToConfirm));
    const enCard = await waitingBudget(english.id, { channel: 'zalo', threadKey: english.chat.zalo, summary: 'Set the Transport budget for 11/2026: ₫600,000' });
    stub.down();
    expect(textOf((await say(zalo, '/dongy', english.chat.zalo))[0])).toBe(plain(enText.actionDone('Set the Transport budget for 11/2026: ₫600,000')));
    expect(await statusOf(enCard.id)).toBe('done');

    // Zalo's quota: the fixed lines are `other` replies (the budget is written whatever the count).
    await ChannelUsage.updateOne({ platform: 'zalo', month: '2026-11' }, { sent: 2850 }, { upsert: true });
    const quiet = await waitingBudget(user.id, { channel: 'zalo', threadKey: chat, args: { categoryId: String((await categoryOf(user.id, 'Ăn uống'))._id), month: '2026-11', limit: 900_000 }, question: '? đặt ngân sách ăn uống 900k' });
    expect(await say(zalo, '/dongy', chat)).toEqual([]);
    expect(await statusOf(quiet.id)).toBe('done');
    expect((await budgetsOf(user.id))['Ăn uống']).toBe(900_000);
  });
});

// ================= /help =================

test('TC-F14-267 /help lists /dongy and /thoi in both languages, on Telegram and Zalo', async () => {
  for (const text of [viText.help, enText.help]) for (const command of ['/dongy', '/thoi']) expect(text).toContain(command);
  const vietnamese = await person([telegram, zalo]);
  const english = await person([telegram], { language: 'en' });
  for (const [p, chat, help] of [[telegram, vietnamese.chat.telegram, viText.help], [zalo, vietnamese.chat.zalo, viText.help], [telegram, english.chat.telegram, enText.help]]) {
    expect((await say(p, '/help', chat)).map(textOf)).toEqual([plain(help)]);
  }
});

// ================= private logs =================

test('TC-F14-268 private logs, C3 confirm part: the confirm and cancel paths (web, Telegram, Zalo; refused, expired, failed writes, the agent down) log no question text, note, figure, limit amount or transaction id', async () => {
  const web = await webUser();
  const tg = await person([telegram]);
  const zl = await person([zalo]);
  const wallet = await Wallet.findOne({ userId: web.id });
  const pho = await Transaction.create({ userId: web.id, walletId: wallet._id, categoryId: (await categoryOf(web.id, 'Ăn uống'))._id, type: 'expense', amount: 45_678, occurredAt: new Date(), note: 'phở bí mật', status: 'confirmed' });
  const secrets = ['600000', '600.000', '900000', '45678', '45.678', 'phở bí mật', 'bí mật', ASK, 'đặt ngân sách đi lại', String(pho._id)];

  // Web: a good confirm, a double, a cancel, a refused card, an expired card, a failed write, with the agent answering, then down.
  const category = String((await categoryOf(web.id, 'Đi lại'))._id);
  agentProposes(async () => ({ kind: 'set_budget', args: { categoryId: category, month: '2026-11', limit: 900_000 } })); // refused: not 600k
  await web.chat(ask(ASK));
  const good = await waitingBudget(web.id);
  await web.confirm(good.id);
  await web.confirm(good.id);
  const no = await waitingBudget(web.id, { args: { categoryId: String((await categoryOf(web.id, 'Ăn uống'))._id), month: '2026-11', limit: 600_000 } });
  await web.cancel(no.id);
  const delet = await insertProposal({ userId: web.id, question: '? xoá khoản phở bí mật 45678', kind: 'delete_transaction', args: { id: String(pho._id) }, toolCalls: [{ tool: 'list_transactions', ids: [String(pho._id)] }] });
  await Transaction.deleteOne({ _id: pho._id });
  await web.confirm(delet.id); // the write fails
  const late = await waitingBudget(web.id, { minutesLeft: -1 });
  await web.confirm(late.id);
  stub.down();
  await web.confirm((await waitingBudget(web.id, { args: { categoryId: String((await categoryOf(web.id, 'Nhà ở'))._id), month: '2026-11', limit: 600_000 } })).id);

  // Telegram and Zalo: taps, typed commands, the agent answering and down.
  stub.reset();
  agentProposes(budgetProposal(tg.id));
  await say(telegram, '/hoi đặt ngân sách đi lại 600k', tg.chat.telegram);
  const tgCard = await PendingAction.findOne({ userId: tg.id });
  await say(telegram, telegram.button(`ao:${tgCard._id}`, tg.chat.telegram), tg.chat.telegram);
  await say(telegram, telegram.button(`ao:${tgCard._id}`, tg.chat.telegram), tg.chat.telegram);
  await say(telegram, telegram.button(`an:${newId()}`, tg.chat.telegram), tg.chat.telegram);
  stub.down();
  await waitingBudget(zl.id, { channel: 'zalo', threadKey: zl.chat.zalo });
  await say(zalo, '/dongy', zl.chat.zalo);
  await waitingBudget(zl.id, { channel: 'zalo', threadKey: zl.chat.zalo, args: { categoryId: String((await categoryOf(zl.id, 'Ăn uống'))._id), month: '2026-11', limit: 600_000 } });
  await say(zalo, '/thoi', zl.chat.zalo);

  const everything = JSON.stringify(logged());
  for (const secret of secrets) expect(everything, `a log line holds "${secret}"`).not.toContain(secret);
  for (const id of [good.id, no.id, delet.id, String(tgCard._id)]) expect(everything).not.toContain(id);
});
