import mongoose from 'mongoose';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import enText from '../src/bot/messages.en.js';
import viText from '../src/bot/messages.vi.js';
import { env } from '../src/config/env.js';
import { Budget } from '../src/models/Budget.js';
import { Category } from '../src/models/Category.js';
import { ChannelUsage } from '../src/models/ChannelUsage.js';
import { ChatLink } from '../src/models/ChatLink.js';
import { MAX_MONEY, Transaction } from '../src/models/Transaction.js';
import { User } from '../src/models/User.js';
import { Wallet } from '../src/models/Wallet.js';
import { onUserRegistered } from '../src/services/auth.js';
import { confirmTransaction, createTransaction, updateTransaction } from '../src/services/transactions.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, turnAnswer } from './helpers/agent-stub.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';
import { plain } from './helpers/pace.js';

// /visao with a budget tip button, /ngansach, the confirm step of the tip and the NFC-normalised notes, T58 (docs/02 §2.11.2 A3, §2.11.6; docs/04 §4.6).
// Telegram, Zalo and the agent service are MSW stubs; time is faked (Date only) at 10:00 in Vietnam on 12/11/2026 unless a test moves it.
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

const at = (local) => vi.setSystemTime(new Date(`${local}:00+07:00`));
let errorLog;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChatLink.init(), Transaction.init(), ChannelUsage.init(), Budget.init()]);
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
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  expect(errorLog).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  outbound.resetHandlers();
  stub.reset();
  sent.length = 0;
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  await clearTestDb();
});
afterAll(async () => {
  outbound.close();
  await stopTestDb();
});

// ---- people and chats ----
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
const platforms = [telegram, zalo];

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

const post = (p, body) => request(app).post(`/api/webhooks/${p.name}`).set(...p.secret).send(body);
const settle = () => Promise.all(background.splice(0));
const outgoing = (from) => sent.slice(from).filter((c) => c.method !== 'sendChatAction' && c.method !== 'answerCallbackQuery');
async function say(p, text, chat) {
  const from = sent.length;
  await post(p, typeof text === 'string' ? p.text(text, chat) : text);
  await settle();
  return outgoing(from);
}
// Money text has no-break spaces ("750.000 ₫"): every text is compared with plain ones.
const textOf = (call) => plain(call.body.text);
const buttonsOf = (call) => (call.body.reply_markup?.inline_keyboard ?? []).flat().map((b) => [plain(b.text), b.callback_data]);
const turns = () => stub.calls.map((c) => c.body);
const setZaloSent = (count) => ChannelUsage.updateOne({ platform: 'zalo', month: '2026-11' }, { sent: count }, { upsert: true });

const categoryOf = async (user, name) => Category.findOne({ userId: user.id, 'names.vi': name });
const budgetsOf = async (user, month = '2026-11') => {
  const [rows, categories] = await Promise.all([Budget.find({ userId: user.id, month }).lean(), Category.find({ userId: user.id }).lean()]);
  return Object.fromEntries(rows.map((b) => [categories.find((c) => String(c._id) === String(b.categoryId)).names.vi, b.limit]));
};
const setBudget = async (user, name, limit, month = '2026-11') => Budget.create({ userId: user.id, month, categoryId: (await categoryOf(user, name))._id, limit });
const baText = (month, id, limit) => `ba:${month}:${id}:${limit}`;

// What the agent says for /visao: a report and, for a category with no budget, its card.
const TIP_TEXT = ['🔍 Vì sao chi nhiều', '- Chi 01-12/11: 7.100.000 ₫, hơn cùng kỳ T10 1.350.000 ₫', 'Gợi ý: Đi lại chưa có ngân sách; gợi ý đặt 750.000 ₫/tháng', 'Nguồn: Giao dịch đã xác nhận'].join('\n');
async function tipAnswer(user, { limit = 750_000, category = 'Đi lại' } = {}) {
  const card = { kind: 'budget_tip', categoryId: String((await categoryOf(user, category))._id), limit };
  stub.handler = (body) => (body.skill === 'giai_thich_tang_chi' ? turnAnswer({ text: TIP_TEXT, card }) : turnAnswer());
}

// ================= /visao =================

for (const p of platforms) {
  test(`TC-F14-200 ${p.name}: /visao is a chat turn that names giai_thich_tang_chi (a command, never a question); the tip card becomes ${p === telegram ? 'a button' : 'the /ngansach text to type'}`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    await tipAnswer(user);
    const food = await categoryOf(user, 'Đi lại');

    const [reply] = await say(p, '/visao', chat);
    expect(turns().at(-1)).toMatchObject({ trigger: 'chat', skill: 'giai_thich_tang_chi', text: '/visao', userId: user.id, channel: p.name, threadKey: chat, language: 'vi', allowLlm: false });
    expect(turns().at(-1).requestId).toMatch(new RegExp(`^${p.name}:${chat}:`));
    if (p === telegram) {
      expect(textOf(reply)).toBe(TIP_TEXT);
      expect(buttonsOf(reply)).toEqual([[viText.buttons.setBudget('750.000 ₫'), `b:${food._id}:750000`]]); // the label holds the money text as the user's language formats it
      expect(Buffer.byteLength(`b:${food._id}:${MAX_MONEY}`)).toBeLessThanOrEqual(64);
    } else {
      expect(textOf(reply)).toBe(`${TIP_TEXT}\n${viText.budgetTipHint('/ngansach Đi lại 750000')}`);
      expect(buttonsOf(reply)).toEqual([]);
    }
    expect(await Budget.countDocuments()).toBe(0); // showing the tip writes nothing
    expect(await Transaction.countDocuments()).toBe(0); // a command is never money

    for (const typed of ['/Visao', '/VISAO', '/vìsao'.normalize('NFD'), '/Vì sao'.replace(' ', '')]) {
      const before = stub.calls.length;
      await say(p, typed, chat);
      expect([typed, stub.calls.length - before, turns().at(-1).skill]).toEqual([typed, 1, 'giai_thich_tang_chi']);
    }
    await say(p, '/visao tuần này', chat);
    expect(turns().at(-1)).toMatchObject({ skill: 'giai_thich_tang_chi', text: '/visao tuần này' }); // a period or a category may follow the word
  });

  test(`TC-F14-200 ${p.name}: /visao without a card is the text alone; with the agent down, busy or unset it is the help text; a duplicate delivery answers once`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    stub.handler = () => turnAnswer({ text: TIP_TEXT }); // no card
    const [plainReply] = await say(p, '/visao', chat);
    expect([textOf(plainReply), buttonsOf(plainReply)]).toEqual([TIP_TEXT, []]);

    // A card that cannot be trusted (another user's category, an income category, a limit out of range) is dropped: the text goes alone.
    const stranger = await person();
    const income = await Category.findOne({ userId: user.id, type: 'income' });
    for (const card of [
      { kind: 'budget_tip', categoryId: String((await categoryOf(stranger, 'Đi lại'))._id), limit: 750_000 },
      { kind: 'budget_tip', categoryId: String(income._id), limit: 750_000 },
      { kind: 'budget_tip', categoryId: String((await categoryOf(user, 'Đi lại'))._id), limit: 0 },
      { kind: 'budget_tip', categoryId: String((await categoryOf(user, 'Đi lại'))._id), limit: MAX_MONEY + 1 },
      { kind: 'budget_tip', categoryId: 'not-an-id', limit: 750_000 },
      { kind: 'other', categoryId: String((await categoryOf(user, 'Đi lại'))._id), limit: 750_000 },
    ]) {
      stub.handler = () => turnAnswer({ text: TIP_TEXT, card });
      const [reply] = await say(p, '/visao', chat);
      expect([textOf(reply), buttonsOf(reply)]).toEqual([TIP_TEXT, []]);
    }

    stub.down();
    expect((await say(p, '/visao', chat)).map(textOf)).toEqual([viText.help]);
    stub.busy();
    expect((await say(p, '/visao', chat)).map(textOf)).toEqual([viText.help]);
    stub.handler = () => turnAnswer({ text: TIP_TEXT });
    env.AGENT_URL = undefined;
    const calls = stub.calls.length;
    expect((await say(p, '/visao', chat)).map(textOf)).toEqual([viText.help]);
    expect(stub.calls).toHaveLength(calls);
    env.AGENT_URL = AGENT_URL;

    const answered = () => outgoing(0).filter((c) => textOf(c) === TIP_TEXT).length;
    const before = answered();
    const update = p.text('/visao', chat);
    await post(p, update);
    await post(p, update);
    await settle();
    expect(answered() - before).toBe(1); // the delivery sent twice is answered once
  });
}

test('TC-F14-200 /visao on Zalo follows the command guard (answered at 2,400 messages a month, silent from 2,850, no agent call); an English user gets English; an unlinked chat is asked to link', async () => {
  const user = await person([zalo]);
  await tipAnswer(user);
  await setZaloSent(2400);
  expect((await say(zalo, '/visao', user.chat.zalo)).map(textOf)).toHaveLength(1);
  await setZaloSent(2850);
  const calls = stub.calls.length;
  expect(await say(zalo, '/visao', user.chat.zalo)).toEqual([]);
  expect(stub.calls).toHaveLength(calls);

  const english = await person([telegram], { language: 'en' });
  await tipAnswer(english);
  const [reply] = await say(telegram, '/visao', english.chat.telegram);
  expect(buttonsOf(reply)[0][0]).toBe(enText.buttons.setBudget('₫750,000'));
  expect(turns().at(-1).language).toBe('en');

  const [asked] = await say(telegram, '/visao', telegram.chatId());
  expect(textOf(asked)).toContain('/link');
});

test('TC-F14-200 a long /visao text keeps the Zalo hint inside 1,500 characters, cut at a line end', async () => {
  const user = await person([zalo]);
  const long = ['Vì sao chi nhiều', ...Array.from({ length: 120 }, (_, i) => `- Danh mục ${i + 1}: ${i + 1}.000 ₫`)].join('\n');
  const category = await categoryOf(user, 'Đi lại');
  stub.handler = () => turnAnswer({ text: long, card: { kind: 'budget_tip', categoryId: String(category._id), limit: 750_000 } });
  const [reply] = await say(zalo, '/visao', user.chat.zalo);
  expect(Array.from(textOf(reply)).length).toBeLessThanOrEqual(1500);
  expect(textOf(reply).endsWith(viText.budgetTipHint('/ngansach Đi lại 750000'))).toBe(true);
});

// ================= /ngansach =================

for (const p of platforms) {
  test(`TC-F14-201 ${p.name}: /ngansach creates this month's budget for the category, and says it created it`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    expect((await say(p, '/ngansach ăn uống 3tr', chat)).map(textOf)).toEqual([viText.budgetCreated({ name: 'Ăn uống', month: '11/2026', limit: '3.000.000 ₫' })]);
    expect(await budgetsOf(user)).toEqual({ 'Ăn uống': 3_000_000 });
    expect(viText.budgetCreated({ name: 'Ăn uống', month: '11/2026', limit: '3.000.000 ₫' })).toContain('Ăn uống');
    expect(stub.calls).toHaveLength(0); // Express's own command: the agent is never asked

    // Accents, case and the decomposed form are folded; the amount is read by the parser ("150k", "1,5tr", "2.500.000").
    for (const [typed, name, limit] of [
      ['/Ngansách AN UONG 150k', 'Ăn uống', 150_000],
      ['/NGANSACH Đi Lại 1,5tr', 'Đi lại', 1_500_000],
      ['/ngansach di lai 2.500.000', 'Đi lại', 2_500_000],
      ['/ngansach Giải trí 800000'.normalize('NFD'), 'Giải trí', 800_000],
      ['/ngansach Food & drinks 2tr', 'Ăn uống', 2_000_000], // the English default name of the same category
    ]) {
      await say(p, typed, chat);
      expect([typed, (await budgetsOf(user))[name]]).toEqual([typed, limit]);
    }
    expect(await Budget.countDocuments({ userId: user.id })).toBe(3); // each category has one budget however it was typed
  });

  test(`TC-F14-202 ${p.name}: /ngansach on a category that has a budget changes the limit and says the old and the new one; the same limit changes nothing`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    await setBudget(user, 'Ăn uống', 2_000_000);
    await setBudget(user, 'Ăn uống', 9_000_000, '2026-10'); // another month: untouched
    expect((await say(p, '/ngansach ăn uống 3tr', chat)).map(textOf)).toEqual([viText.budgetChanged({ name: 'Ăn uống', month: '11/2026', old: '2.000.000 ₫', limit: '3.000.000 ₫' })]);
    expect(await budgetsOf(user)).toEqual({ 'Ăn uống': 3_000_000 });
    expect(await budgetsOf(user, '2026-10')).toEqual({ 'Ăn uống': 9_000_000 });
    expect((await say(p, '/ngansach ăn uống 3tr', chat)).map(textOf)).toEqual([viText.budgetSame({ name: 'Ăn uống', month: '11/2026', limit: '3.000.000 ₫' })]);
    expect(await Budget.countDocuments({ userId: user.id, month: '2026-11' })).toBe(1);
    expect(viText.budgetChanged({ name: 'A', month: '11/2026', old: '2 ₫', limit: '3 ₫' })).toMatch(/2 ₫.*3 ₫/);
  });
}

test('TC-F14-201 /ngansach in English says it in English; two at once leave one budget (the unique index decides)', async () => {
  const user = await person([telegram], { language: 'en' });
  const chat = user.chat.telegram;
  expect((await say(telegram, '/ngansach food & drinks 3tr', chat)).map(textOf)).toEqual([enText.budgetCreated({ name: 'Food & drinks', month: '11/2026', limit: '₫3,000,000' })]);
  expect((await say(telegram, '/ngansach FOOD & DRINKS 4tr', chat)).map(textOf)).toEqual([enText.budgetChanged({ name: 'Food & drinks', month: '11/2026', old: '₫3,000,000', limit: '₫4,000,000' })]);
  await Promise.all([say(telegram, '/ngansach transport 1tr', chat), say(telegram, '/ngansach transport 1tr', chat)]);
  expect(await Budget.countDocuments({ userId: user.id })).toBe(2);
  expect((await budgetsOf(user))['Đi lại']).toBe(1_000_000);
});

test('TC-F14-201 /help lists /visao and /ngansach in both languages', async () => {
  for (const text of [viText.help, enText.help]) for (const command of ['/visao', '/ngansach']) expect(text).toContain(command);
  const user = await person([telegram]);
  expect((await say(telegram, '/help', user.chat.telegram)).map(textOf)).toEqual([viText.help]);
  const english = await person([zalo], { language: 'en' });
  expect((await say(zalo, '/help', english.chat.zalo)).map(textOf)).toEqual([enText.help]);
});

test('TC-F14-203 /ngansach refuses what it cannot read: no amount, no category, an income or a deleted or another user\'s category, an amount over the ceiling; nothing is written', async () => {
  const user = await person([telegram]);
  const other = await person([telegram]);
  const chat = user.chat.telegram;
  await Category.updateOne({ userId: user.id, 'names.vi': 'Giải trí' }, { deletedAt: new Date() });
  await Category.create({ userId: other.id, type: 'expense', name: 'Thú cưng', keywords: [] });
  for (const [typed, reply] of [
    ['/ngansach', viText.budgetUsage],
    ['/ngansach ăn uống', viText.budgetUsage],
    ['/ngansach 3tr', viText.budgetUsage],
    ['/ngansach ăn uống abc', viText.budgetUsage],
    ['/ngansach lương 3tr', viText.budgetNoCategory('lương')], // an income category is not a budget category
    ['/ngansach xe cộ 3tr', viText.budgetNoCategory('xe cộ')],
    ['/ngansach giải trí 3tr', viText.budgetNoCategory('giải trí')], // deleted
    ['/ngansach thú cưng 3tr', viText.budgetNoCategory('thú cưng')], // another user's
    ['/ngansach ăn uống 99999999999999', viText.budgetUsage], // over the ceiling: the parser does not read it as money
  ]) {
    expect([typed, (await say(telegram, typed, chat)).map(textOf)]).toEqual([typed, [reply]]);
  }
  expect(await Budget.countDocuments()).toBe(0);
  const [unlinked] = await say(telegram, '/ngansach ăn uống 3tr', telegram.chatId());
  expect(textOf(unlinked)).toContain('/link');
  expect(await Budget.countDocuments()).toBe(0);
});

// ================= the tip button and its confirm step =================

test('TC-F14-204 tapping the tip button writes nothing: it asks, naming the category, the month, the new limit and the old one, with ✅ Đồng ý and ✖️ Thôi (each under 64 bytes)', async () => {
  const user = await person([telegram]);
  const chat = user.chat.telegram;
  const id = String((await categoryOf(user, 'Đi lại'))._id);

  const [ask] = await say(telegram, telegram.button(`b:${id}:750000`, chat), chat);
  expect(textOf(ask)).toBe(viText.budgetAsk({ name: 'Đi lại', month: '11/2026', limit: '750.000 ₫', old: null }));
  expect(buttonsOf(ask)).toEqual([[viText.buttons.yes, baText('2026-11', id, 750000)], [viText.buttons.no, 'bn']]);
  for (const [, data] of buttonsOf(ask)) expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
  expect(Buffer.byteLength(baText('2026-11', id, MAX_MONEY))).toBeLessThanOrEqual(64);
  expect(await Budget.countDocuments()).toBe(0);

  await setBudget(user, 'Đi lại', 500_000);
  const [again] = await say(telegram, telegram.button(`b:${id}:750000`, chat), chat);
  expect(textOf(again)).toBe(viText.budgetAsk({ name: 'Đi lại', month: '11/2026', limit: '750.000 ₫', old: '500.000 ₫' }));
  expect(textOf(again)).toContain('500.000');
  expect(textOf(again)).toContain('750.000');
  expect(await budgetsOf(user)).toEqual({ 'Đi lại': 500_000 }); // still the old limit

  const english = await person([telegram], { language: 'en' });
  const englishId = String((await categoryOf(english, 'Đi lại'))._id);
  const [asked] = await say(telegram, telegram.button(`b:${englishId}:750000`, english.chat.telegram), english.chat.telegram);
  expect(textOf(asked)).toBe(enText.budgetAsk({ name: 'Transport', month: '11/2026', limit: '₫750,000', old: null }));
  expect(buttonsOf(asked)[0][0]).toBe(enText.buttons.yes);
  expect(stub.calls).toHaveLength(0);
});

test('TC-F14-205 Đồng ý creates the budget, or changes the one that is there, through the same service as /ngansach; Thôi writes nothing; a double Đồng ý leaves one budget with that limit', async () => {
  const user = await person([telegram]);
  const chat = user.chat.telegram;
  const id = String((await categoryOf(user, 'Đi lại'))._id);

  const [created] = await say(telegram, telegram.button(baText('2026-11', id, 750000), chat), chat);
  expect(textOf(created)).toBe(viText.budgetCreated({ name: 'Đi lại', month: '11/2026', limit: '750.000 ₫' }));
  expect(await budgetsOf(user)).toEqual({ 'Đi lại': 750_000 });

  const [again] = await say(telegram, telegram.button(baText('2026-11', id, 750000), chat), chat); // the same tap again
  expect(textOf(again)).toBe(viText.budgetSame({ name: 'Đi lại', month: '11/2026', limit: '750.000 ₫' }));
  await Promise.all([say(telegram, telegram.button(baText('2026-11', id, 750000), chat), chat), say(telegram, telegram.button(baText('2026-11', id, 750000), chat), chat)]);
  expect(await Budget.countDocuments({ userId: user.id })).toBe(1);
  expect(await budgetsOf(user)).toEqual({ 'Đi lại': 750_000 });

  const [changed] = await say(telegram, telegram.button(baText('2026-11', id, 900000), chat), chat);
  expect(textOf(changed)).toBe(viText.budgetChanged({ name: 'Đi lại', month: '11/2026', old: '750.000 ₫', limit: '900.000 ₫' }));
  expect(await budgetsOf(user)).toEqual({ 'Đi lại': 900_000 });

  const [no] = await say(telegram, telegram.button('bn', chat), chat);
  expect(textOf(no)).toBe(viText.budgetCancelled);
  expect(await budgetsOf(user)).toEqual({ 'Đi lại': 900_000 }); // Thôi changes nothing
  expect(sent.filter((c) => c.method === 'answerCallbackQuery').length).toBeGreaterThan(0);
});

test('TC-F14-206 Đồng ý pressed after the month changed writes only the month it named', async () => {
  const user = await person([telegram]);
  const chat = user.chat.telegram;
  const id = String((await categoryOf(user, 'Đi lại'))._id);
  const [ask] = await say(telegram, telegram.button(`b:${id}:750000`, chat), chat);
  const [, yes] = buttonsOf(ask)[0];
  at('2026-12-01T00:30'); // the month turned over before the tap
  const [done] = await say(telegram, telegram.button(yes, chat), chat);
  expect(textOf(done)).toBe(viText.budgetCreated({ name: 'Đi lại', month: '11/2026', limit: '750.000 ₫' }));
  expect(await budgetsOf(user, '2026-11')).toEqual({ 'Đi lại': 750_000 });
  expect(await budgetsOf(user, '2026-12')).toEqual({});
  // A tip tapped in the new month asks about the new month.
  const [next] = await say(telegram, telegram.button(`b:${id}:800000`, chat), chat);
  expect(buttonsOf(next)[0][1]).toBe(baText('2026-12', id, 800000));
});

test('TC-F14-207 forged or foreign button data is refused on both taps: another user\'s or an income category, a bad limit or month, a locked or unlinked chat; nothing is written', async () => {
  const user = await person([telegram]);
  const other = await person([telegram]);
  const chat = user.chat.telegram;
  const mine = String((await categoryOf(user, 'Đi lại'))._id);
  const theirs = String((await categoryOf(other, 'Đi lại'))._id);
  const income = String((await Category.findOne({ userId: user.id, type: 'income' }))._id);
  await Category.updateOne({ userId: user.id, 'names.vi': 'Giải trí' }, { deletedAt: new Date() });
  const deleted = String((await Category.findOne({ userId: user.id, 'names.vi': 'Giải trí' }))._id);

  for (const id of [theirs, income, deleted, 'f'.repeat(24)]) {
    for (const data of [`b:${id}:750000`, baText('2026-11', id, 750000)]) {
      expect([data, (await say(telegram, telegram.button(data, chat), chat)).map(textOf)]).toEqual([data, [viText.budgetGone]]);
    }
  }
  // Data the buttons never carry: it only stops the spinner.
  for (const bad of [
    `b:${mine}:0`, `b:${mine}:-5`, `b:${mine}:0750000`, `b:${mine}:${MAX_MONEY + 1}`, `b:${mine}:1.5`, `b:${mine}:`, `b:${mine}`, `b::750000`, `b:${mine.toUpperCase()}x:750000`,
    baText('2026-13', mine, 750000), baText('2026-00', mine, 750000), baText('26-11', mine, 750000), baText('2026-11', mine, 0), baText('2026-11', mine, MAX_MONEY + 1), `ba:${mine}:750000`, 'ba:', 'bn:x', 'bnx', 'bx',
  ]) {
    expect([bad, await say(telegram, telegram.button(bad, chat), chat)]).toEqual([bad, []]);
  }
  expect(await Budget.countDocuments()).toBe(0);

  // The ceiling itself is a limit; one more is not.
  expect((await say(telegram, telegram.button(baText('2026-11', mine, MAX_MONEY), chat), chat)).map(textOf)).toHaveLength(1);
  expect((await budgetsOf(user))['Đi lại']).toBe(MAX_MONEY);

  const stranger = telegram.chatId();
  for (const data of [`b:${mine}:750000`, baText('2026-11', mine, 750000), 'bn']) expect(await say(telegram, telegram.button(data, stranger), stranger)).toEqual([]);
  await User.updateOne({ _id: user.id }, { status: 'locked' });
  for (const data of [`b:${mine}:750000`, baText('2026-11', mine, 800000), 'bn']) expect(await say(telegram, telegram.button(data, chat), chat)).toEqual([]);
  expect((await budgetsOf(user))['Đi lại']).toBe(MAX_MONEY);
  expect(await Budget.countDocuments({ userId: other.id })).toBe(0);
});

// ================= NFC =================

const decomposed = 'phở bò tái'.normalize('NFD');
const composed = 'phở bò tái'.normalize('NFC');
test('TC-F14-209 a transaction note and a receipt merchant are saved in NFC on create, edit and confirm, whichever form arrived', async () => {
  expect(decomposed).not.toBe(composed);
  const user = await person([telegram]);
  const base = { walletId: (await Wallet.findOne({ userId: user.id }))._id, categoryId: (await categoryOf(user, 'Ăn uống'))._id, type: 'expense', amount: 45_000, occurredAt: new Date() };
  const raw = async (id) => Transaction.collection.findOne({ _id: new mongoose.Types.ObjectId(String(id)) });

  // Create: the web service, and a bot draft with a receipt.
  const web = await createTransaction(user.id, { ...base, note: decomposed });
  expect((await raw(web.id)).note).toBe(composed);
  const receipt = await Transaction.create({ ...base, userId: user.id, status: 'draft', note: decomposed, receipt: { merchant: decomposed, total: 45_000 } });
  expect([(await raw(receipt.id)).note, (await raw(receipt.id)).receipt.merchant]).toEqual([composed, composed]);

  // Edit.
  await updateTransaction(user.id, web.id, { note: `${decomposed} 2` });
  expect((await raw(web.id)).note).toBe(`${composed} 2`);

  // Confirm with the Bot inbox's edit (a findOneAndUpdate, not a save).
  await confirmTransaction(user.id, receipt.id, { note: `${decomposed} 3` });
  expect((await raw(receipt.id)).note).toBe(`${composed} 3`);
  expect((await raw(receipt.id)).receipt.merchant).toBe(composed);

  // Already composed text and plain ASCII are left as they are; a non-string is still refused by the schema.
  const plainRow = await createTransaction(user.id, { ...base, note: 'pho 45' });
  expect((await raw(plainRow.id)).note).toBe('pho 45');
});

test('TC-F14-209 a draft made in chat from a decomposed message has its note in NFC', async () => {
  const user = await person([telegram]);
  await say(telegram, `${decomposed} 45k`, user.chat.telegram);
  const row = await Transaction.collection.findOne({ userId: new mongoose.Types.ObjectId(user.id) });
  expect(row.note).toBe(composed);
});
