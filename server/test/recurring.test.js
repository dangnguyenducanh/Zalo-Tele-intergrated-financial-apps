import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import enText from '../src/bot/messages.en.js';
import viText from '../src/bot/messages.vi.js';
import { env } from '../src/config/env.js';
import { Category } from '../src/models/Category.js';
import { ChannelUsage } from '../src/models/ChannelUsage.js';
import { ChatLink } from '../src/models/ChatLink.js';
import { Notice } from '../src/models/Notice.js';
import { Transaction } from '../src/models/Transaction.js';
import { User } from '../src/models/User.js';
import { Wallet } from '../src/models/Wallet.js';
import { onUserRegistered } from '../src/services/auth.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, turnAnswer } from './helpers/agent-stub.js';
import { registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Recurring bills become drafts the day before they are due (T62; docs/02 §2.11.2 B3, decision D25; docs/07 *recurring drafts*).
// Telegram, Zalo and the agent service are MSW stubs: every Bot API call is recorded as { platform, method, body }. Time is frozen (Date
// only) at 20:05 in Vietnam on Monday 30/11/2026, when the cron runs: tomorrow, 01/12, is the day the rent is due.
const background = vi.hoisted(() => []);
vi.mock('@vercel/functions', async (importOriginal) => ({
  ...(await importOriginal()),
  waitUntil: (promise) => {
    background.push(promise);
  },
}));

const stub = createAgentStub();
const sent = [];
let telegramFails = false;
const botApi = (platform) => async ({ params, request }) => {
  const body = await request.json();
  sent.push({ platform, method: params.method, body });
  if (platform === 'telegram' && telegramFails && params.method === 'sendMessage') return HttpResponse.json({ ok: false, error_code: 500, description: 'boom' });
  return HttpResponse.json({ ok: true, result: { message_id: `sent${sent.length}`, date: Date.now() } });
};
const outbound = setupServer(
  http.post('https://api.telegram.org/:bot/:method', botApi('telegram')),
  http.post('https://bot-api.zaloplatforms.com/:bot/:method', botApi('zalo')),
  stub.route,
);

const NOW = new Date('2026-11-30T13:05:00Z');
const DIGEST = ['🌙 Bản tin tối 30/11/2026', '- Chi hôm nay: 150.000 ₫', 'Nguồn: Giao dịch đã xác nhận 30/11/2026'].join('\n');
beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChatLink.init(), Notice.init(), Transaction.init(), ChannelUsage.init()]); // unique indexes first
  outbound.listen({
    onUnhandledFrame: ({ frame }) => {
      const { hostname } = new URL(frame.data.request.url);
      if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`unmocked request to ${hostname}`);
    },
  });
});
let errorLog;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  errorLog = vi.spyOn(console, 'error');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  env.AGENT_URL = undefined; // the recurring drafts need no agent: most tests run without one
});
afterEach(async () => {
  vi.useRealTimers();
  expect(errorLog).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  outbound.resetHandlers();
  stub.reset();
  sent.length = 0;
  telegramFails = false;
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  env.CRON_SECRET = 'test-cron-secret';
  await clearTestDb();
  await resetLoginLimit();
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
const whatsapp = { name: 'whatsapp', chatId: () => `bsuid-${++n}` };

// A user (no password, so no bcrypt) with the chats named, linked, and its default wallet and categories.
async function person(chats = [], fields = {}) {
  const user = await User.create({ email: `person${++n}@example.com`, name: `Person ${n}`, passwordHash: 'not-a-real-hash', ...fields });
  await onUserRegistered(user);
  const chat = {};
  for (const p of chats) {
    chat[p.name] = p.chatId();
    await ChatLink.create({ userId: user._id, platform: p.name, platformUserId: chat[p.name], chatId: chat[p.name], displayName: 'Anh' });
  }
  return { id: String(user._id), chat };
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
const textOf = (call) => call.body.text;
const messagesTo = (platform, chat) => sent.filter((c) => c.platform === platform && c.method === 'sendMessage' && String(c.body.chat_id) === chat);
const buttonsOf = (call) => call.body.reply_markup.inline_keyboard[0].map((b) => b.callback_data);

const cron = (secret = env.CRON_SECRET) => request(app).get('/api/cron/daily').set('Authorization', `Bearer ${secret}`);
const zaloSent = async () => (await ChannelUsage.findOne({ platform: 'zalo', month: '2026-11' }))?.sent ?? 0;
const setZaloSent = (count) => ChannelUsage.updateOne({ platform: 'zalo', month: '2026-11' }, { sent: count }, { upsert: true });
// One user in the loop, with no agent: the cron's own digest step is `skipped` for it, and nothing else happens.
const idle = { users: 1, sent: 0, pending: 0, stored: 0, skipped: 1, failed: 0 };

// ---- the history of a bill ----
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const every = (step, count, last) => {
  const [year, month, day] = last.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => iso(Date.UTC(year, month - 1, day - step * (count - 1 - i))));
};
const RENT = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']; // monthly, 5 times: confidence 0.79, due 01/12
const COURT = every(14, 12, '2026-11-17'); // every 14 days, 12 times: confidence 1, due 01/12, so a Zalo user is offered it too
const GYM = every(7, 12, '2026-11-24'); // every week, 12 times: confidence 1, due 01/12
const NOISY = ['2026-06-24', '2026-07-14', '2026-08-28', '2026-09-22', '2026-11-01']; // gaps 20, 45, 25, 40: due 01/12 but only 0.67 sure
const dayAt = (day, hour = 9) => new Date(`${day}T${String(hour - 7).padStart(2, '0')}:00:00Z`);

async function accountsOf(user) {
  const categories = await Category.find({ userId: user.id, type: 'expense', deletedAt: null });
  return { cash: await Wallet.findOne({ userId: user.id }), housing: categories.find((c) => c.names.vi === 'Nhà ở'), food: categories.find((c) => c.names.vi === 'Ăn uống'), other: categories.find((c) => c.isFallback) };
}

// Confirmed expenses on `days`. The note may be a function of the row's index; the last row can sit in its own wallet and category.
async function addBill(user, { note, days, amount = 3_500_000, wallet, category, amounts }) {
  const { cash, housing } = await accountsOf(user);
  return Transaction.insertMany(
    days.map((day, i) => ({
      userId: user.id,
      walletId: wallet?._id ?? cash._id,
      categoryId: category?._id ?? housing._id,
      type: 'expense',
      amount: amounts?.[i] ?? amount,
      note: typeof note === 'function' ? note(i) : note,
      occurredAt: dayAt(day),
      status: 'confirmed',
      source: 'web',
    })),
  );
}
const addRent = (user, extra = {}) => addBill(user, { note: (i) => `tiền nhà t${i + 7}`, days: RENT, ...extra });
const addCourt = (user, extra = {}) => addBill(user, { note: 'thuê sân', days: COURT, amount: 400_000, ...extra });
const drafts = (user) => Transaction.find({ userId: user.id, status: 'draft' }).sort({ _id: 1 });
const vnd = (amount, locale = 'vi-VN') => new Intl.NumberFormat(locale, { style: 'currency', currency: 'VND' }).format(amount);

// ================= docs/07 *recurring drafts* =================

test('TC-F14-191 the day before the rent is due, the cron makes one draft in the Telegram chat, sends it with ✅ ❌, and confirms nothing; it needs no agent', async () => {
  const user = await person([telegram], { notify: 'daily' });
  const { cash, housing } = await accountsOf(user);
  const bank = await Wallet.create({ userId: user.id, name: 'Vietcombank', type: 'bank' });
  const rent = await addRent(user, { amounts: [3_500_000, 3_500_000, 3_600_000, 3_500_000, 3_500_000] });
  await Transaction.updateOne({ _id: rent.at(-1)._id }, { walletId: bank._id }); // the latest row's wallet is the one the draft takes
  expect(cash._id).not.toEqual(bank._id);

  const res = await cron();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ...idle, sent: 1 });
  expect(stub.calls).toHaveLength(0); // the agent is unset and was never asked

  const [draft, ...more] = await drafts(user);
  expect(more).toHaveLength(0);
  expect(draft).toMatchObject({ type: 'expense', amount: 3_500_000, note: 'tiền nhà', status: 'draft', source: 'telegram' });
  expect([String(draft.walletId), String(draft.categoryId)]).toEqual([String(bank._id), String(housing._id)]);
  expect(draft.occurredAt).toEqual(new Date('2026-11-30T17:00:00Z')); // 01/12/2026 in Vietnam, the due day
  expect(draft.chatRef.toObject()).toEqual({ platform: 'telegram', chatId: user.chat.telegram, messageId: 'rec:2026-12-01:tien-nha' });
  expect(draft.toObject().undelivered).toBeFalsy(); // shown, so reachable
  expect(await Transaction.countDocuments({ userId: user.id, status: 'confirmed' })).toBe(5); // never a confirmed one
  expect(await Notice.countDocuments()).toBe(0);
  expect(String((await ChatLink.findOne({ userId: user.id })).pendingTransactionId)).toBe(String(draft._id));

  const messages = messagesTo('telegram', user.chat.telegram);
  expect(messages).toHaveLength(1);
  expect(textOf(messages[0]).split('\n')[0]).toBe(viText.recurringLead('tiền nhà'));
  expect(textOf(messages[0])).toMatch(/\n📝 Chi 3\.500\.000\s₫ · Nhà ở · Vietcombank · 01\/12\/2026 · tiền nhà/);
  expect(buttonsOf(messages[0])).toEqual([`c:${draft._id}`, `x:${draft._id}`]);

  // The buttons work: ✅ saves it, and only then is it money.
  await say(telegram, telegram.button(`c:${draft._id}`, user.chat.telegram), user.chat.telegram);
  expect((await Transaction.findById(draft._id)).status).toBe('confirmed');
});

test('TC-F14-191 a rerun makes no second draft and sends nothing: not after a send, not after the user saved or discarded it, not when the chosen chat changed', async () => {
  const user = await person([telegram], { notify: 'daily' });
  await addCourt(user); // confidence 1, so a Zalo chat is offered it as well

  expect((await cron()).body).toMatchObject({ sent: 1 });
  expect(await drafts(user)).toHaveLength(1);
  const messages = sent.length;
  expect((await cron()).body).toEqual({ ...idle, skipped: 2 }); // the digest step, and the bill that has its draft already
  expect(sent).toHaveLength(messages);
  expect(await Transaction.countDocuments({ userId: user.id })).toBe(13);

  // Discarded: the soft-deleted row still counts, so the bill is not offered again tonight.
  await say(telegram, 'huy', user.chat.telegram);
  expect((await Transaction.findOne({ userId: user.id, 'chatRef.messageId': /^rec:/ })).deletedAt).not.toBeNull();
  expect((await cron()).body).toEqual({ ...idle, skipped: 2 });
  expect(sent.length).toBe(messages + 1); // only the reply to "huy"

  // The chosen chat changes (Telegram unlinked, Zalo linked): the user's existing draft still stops a second one.
  await ChatLink.deleteMany({ userId: user.id });
  const zaloChat = zalo.chatId();
  await ChatLink.create({ userId: user.id, platform: 'zalo', platformUserId: zaloChat, chatId: zaloChat, displayName: 'Anh' });
  expect((await cron()).body).toEqual({ ...idle, skipped: 2 });
  expect(await Transaction.countDocuments({ userId: user.id, 'chatRef.messageId': /^rec:/ })).toBe(1);
  expect(sent.filter((c) => c.platform === 'zalo')).toHaveLength(0);
});

test('TC-F14-191 a draft that was saved is not made again, and a bill is due on the day before it only: not 2 days before, not on the day, not after', async () => {
  const user = await person([telegram], { notify: 'daily' });
  await addRent(user);
  for (const [now, due] of [['2026-11-29T13:05:00Z', false], ['2026-11-30T13:05:00Z', true], ['2026-12-01T13:05:00Z', false], ['2026-12-02T13:05:00Z', false]]) {
    vi.setSystemTime(new Date(now));
    const res = await cron();
    expect([now, res.body.sent]).toEqual([now, due ? 1 : 0]);
  }
  const [draft] = await drafts(user);
  await say(telegram, 'ok', user.chat.telegram); // "ok" saves the draft that was shown
  expect((await Transaction.findById(draft._id)).status).toBe('confirmed');
  vi.setSystemTime(NOW);
  const messages = sent.length;
  expect((await cron()).body).toEqual(idle); // the saved one is the latest row now, so the next date is next month's
  expect(sent).toHaveLength(messages);
  expect(await Transaction.countDocuments({ userId: user.id, status: 'draft' })).toBe(0);
});

test('TC-F14-191 a bill that is not sure enough (0.67), is only on Zalo, or whose wallet or category is gone gets no draft', async () => {
  const noisy = await person([telegram], { notify: 'daily' });
  await addBill(noisy, { note: 'điện', days: NOISY });
  const archived = await person([telegram], { notify: 'daily' });
  const savings = await Wallet.create({ userId: archived.id, name: 'Tiết kiệm', type: 'bank', archived: true });
  await addRent(archived, { wallet: savings });
  const noCategory = await person([telegram], { notify: 'daily' });
  const gone = await Category.create({ userId: noCategory.id, type: 'expense', names: { vi: 'Cũ', en: 'Old' }, name: 'Cũ', deletedAt: new Date() });
  await addRent(noCategory, { category: gone });
  const monthlyOnZalo = await person([zalo], { notify: 'daily' });
  await addRent(monthlyOnZalo); // 0.79 is under the 0.85 a Zalo draft needs

  expect((await cron()).body).toEqual({ users: 4, sent: 0, pending: 0, stored: 0, skipped: 6, failed: 0 }); // 4 digest steps, and the two bills with a missing wallet or category: due, then skipped
  expect(await Transaction.countDocuments({ status: 'draft' })).toBe(0);
  expect(sent).toHaveLength(0);
});

// ---- who gets one (decision D25) ----

test('TC-F14-192 only users who turned reminders on, in one chat each: daily and weekly users get it, off, locked, no chat and WhatsApp-only users and users with no history do not; a multi-app user gets Telegram', async () => {
  const people = {
    daily: await person([telegram], { notify: 'daily' }),
    weekly: await person([telegram], { notify: 'weekly' }),
    off: await person([telegram], { notify: 'off' }),
    neverSet: await person([telegram]),
    locked: await person([telegram], { notify: 'daily', status: 'locked' }),
    noChat: await person([], { notify: 'daily' }),
    whatsappOnly: await person([whatsapp], { notify: 'daily' }),
    both: await person([zalo, telegram], { notify: 'daily' }),
    noHistory: await person([telegram], { notify: 'daily' }),
    zaloCourt: await person([zalo], { notify: 'daily' }),
  };
  for (const [name, user] of Object.entries(people)) {
    if (name === 'noHistory') continue;
    if (name === 'zaloCourt') await addCourt(user);
    else await addRent(user);
  }

  const res = await cron();
  expect(res.body).toEqual({ users: 7, sent: 3, pending: 1, stored: 0, skipped: 7, failed: 0 }); // daily, weekly, both on Telegram; zaloCourt waits for its next reply; the others are not in the loop, or have no chat; 7 digest steps
  const waiting = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([name, user]) => [name, (await drafts(user)).map((d) => [d.chatRef.platform, d.chatRef.messageId])])));
  expect(waiting.daily).toEqual([['telegram', 'rec:2026-12-01:tien-nha']]);
  expect(waiting.weekly).toEqual([['telegram', 'rec:2026-12-01:tien-nha']]);
  expect(waiting.both).toEqual([['telegram', 'rec:2026-12-01:tien-nha']]); // one chat, Telegram first
  expect(waiting.zaloCourt).toEqual([['zalo', 'rec:2026-12-01:thue-san']]);
  for (const name of ['off', 'neverSet', 'locked', 'noChat', 'whatsappOnly', 'noHistory']) expect([name, waiting[name]]).toEqual([name, []]);

  expect(messagesTo('telegram', people.daily.chat.telegram)).toHaveLength(1);
  expect(messagesTo('telegram', people.weekly.chat.telegram)).toHaveLength(1);
  expect(messagesTo('telegram', people.both.chat.telegram)).toHaveLength(1);
  expect(messagesTo('telegram', people.noHistory.chat.telegram)).toHaveLength(0);
  expect(sent.filter((c) => c.platform === 'zalo')).toHaveLength(0); // Zalo cannot be messaged first
  expect(sent).toHaveLength(3);
  expect(await zaloSent()).toBe(0);
  expect(stub.calls).toHaveLength(0);
});

test('TC-F14-192 another user\'s history is never read: a user with no bills gets nothing while a neighbour with the rent gets a draft', async () => {
  const empty = await person([telegram], { notify: 'daily' });
  const neighbour = await person([telegram], { notify: 'daily' });
  await addRent(neighbour);
  await cron();
  expect(await drafts(empty)).toHaveLength(0);
  expect(await drafts(neighbour)).toHaveLength(1);
  expect(messagesTo('telegram', empty.chat.telegram)).toHaveLength(0);
});

test('TC-F14-192 with the agent configured the digest goes first and the draft after it; the agent is asked about the digest only', async () => {
  env.AGENT_URL = AGENT_URL;
  const user = await person([telegram], { notify: 'daily' });
  await addRent(user);
  stub.handler = () => turnAnswer({ text: DIGEST });

  expect((await cron()).body).toEqual({ ...idle, sent: 2, skipped: 0 });
  expect(stub.calls.map((c) => c.body.skill)).toEqual(['ban_tin_toi']);
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)[0]).toBe(DIGEST);
  expect(textOf(messagesTo('telegram', user.chat.telegram)[1])).toContain(viText.recurringLead('tiền nhà'));
});

// ---- Zalo: the draft waits until a reply can carry it ----

test('TC-F14-193 a Zalo draft the user has not been shown is out of reach: ok, huy, chia 3, /sua and a lone amount act on nothing of it, and after it is shown they do', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await addCourt(user);
  expect((await cron()).body).toEqual({ ...idle, pending: 1 });
  expect(sent).toHaveLength(0); // no message first on Zalo
  const [rec] = await drafts(user);
  expect(rec.toObject().undelivered).toBe(true);
  const untouched = async () => {
    const row = await Transaction.findById(rec._id);
    expect([row.status, row.amount, row.deletedAt, row.toObject().undelivered, row.note]).toEqual(['draft', 400_000, null, true, 'thuê sân']);
  };

  await setZaloSent(2000); // the proactive guard is shut, so nothing can carry the draft yet
  expect((await say(zalo, 'ok', user.chat.zalo)).map(textOf)).toEqual([viText.nothingPending]);
  await untouched();
  expect((await say(zalo, 'huy', user.chat.zalo)).map(textOf)).toEqual([viText.nothingPending]);
  await untouched();
  expect((await say(zalo, 'chia 3', user.chat.zalo)).map(textOf)).toEqual([viText.nothingToSplit]);
  await untouched();
  expect((await say(zalo, '/sua 50k', user.chat.zalo)).map(textOf)).toEqual([viText.nothingToFix]);
  await untouched();
  const [mine] = await say(zalo, '55k', user.chat.zalo); // with nothing shown to correct, an amount alone is a new draft
  expect(textOf(mine)).toContain('55.000');
  await untouched();
  expect(await Transaction.countDocuments({ userId: user.id, status: 'draft', amount: 55_000 })).toBe(1);
  expect((await say(zalo, 'huy', user.chat.zalo)).map(textOf)).toEqual([expect.stringContaining('❌ Đã huỷ')]); // the one the user typed, not the rec draft
  await untouched();

  // The guard opens: the next reply carries the draft, after the reply, and only now is it the user's to answer.
  await setZaloSent(1998); // the reply is the 1,999th message, and the guard still allows one more
  const shown = await say(zalo, '/today', user.chat.zalo);
  expect(shown.map(textOf)).toEqual([expect.stringMatching(/^📅 Hôm nay/), expect.stringContaining(viText.recurringLead('thuê sân'))]);
  expect(textOf(shown[1])).toContain(viText.replyHint);
  expect((await Transaction.findById(rec._id)).toObject().undelivered).toBeFalsy();
  expect(await zaloSent()).toBe(2000);

  expect((await say(zalo, '55k', user.chat.zalo)).map(textOf)).toEqual([expect.stringContaining('55.000')]); // a lone amount now corrects the draft it was shown
  expect((await Transaction.findById(rec._id)).amount).toBe(55_000);
  expect((await say(zalo, 'ok', user.chat.zalo)).map(textOf)).toEqual([expect.stringContaining('✅ Đã lưu')]);
  expect((await Transaction.findById(rec._id)).status).toBe('confirmed');
});

test('TC-F14-193 the message that arrives is handled first, against the drafts already shown: its "ok" never saves the draft the same reply brings', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await addCourt(user);
  await cron();
  const [rec] = await drafts(user);

  const first = await say(zalo, 'ok', user.chat.zalo);
  expect(first.map(textOf)).toEqual([viText.nothingPending, expect.stringContaining(viText.recurringLead('thuê sân'))]); // the reply, then the draft
  expect((await Transaction.findById(rec._id)).status).toBe('draft');
  expect(String((await ChatLink.findOne({ userId: user.id })).pendingTransactionId)).toBe(String(rec._id)); // nothing else waits, so "ok" now acts on it

  expect((await say(zalo, 'ok', user.chat.zalo)).map(textOf)).toEqual([expect.stringContaining('✅ Đã lưu')]);
  expect((await Transaction.findById(rec._id)).status).toBe('confirmed');
  expect(sent.filter((c) => c.method === 'sendMessage')).toHaveLength(3); // each message once
});

test('TC-F14-193 a draft the user typed is still the one "ok" saves: the shown recurring draft waits behind it and the reply names it', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await addCourt(user);
  await cron();
  const [rec] = await drafts(user);

  const shown = await say(zalo, 'phở 45k', user.chat.zalo); // the draft, then the recurring one after it
  expect(shown).toHaveLength(2);
  expect(textOf(shown[1])).toContain(viText.recurringLead('thuê sân'));
  const [saved] = await say(zalo, 'ok', user.chat.zalo);
  expect(textOf(saved)).toContain('phở');
  expect(textOf(saved)).toContain('⏭️'); // the next draft waiting is named
  expect(textOf(saved)).toContain('thuê sân');
  expect((await Transaction.findById(rec._id)).status).toBe('draft');
  expect((await say(zalo, 'ok', user.chat.zalo)).map(textOf)).toEqual([expect.stringContaining('thuê sân')]);
  expect((await Transaction.findById(rec._id)).status).toBe('confirmed');
});

test('TC-F14-193 two waiting recurring drafts ride one per reply, oldest first, each only to its own user; a closed guard or a refused send keeps them waiting', async () => {
  const a = await person([zalo], { notify: 'daily' });
  const b = await person([zalo], { notify: 'daily' });
  await addCourt(a);
  await addBill(a, { note: 'tập gym', days: GYM, amount: 250_000 });
  await addCourt(b);
  expect((await cron()).body).toEqual({ users: 2, sent: 0, pending: 3, stored: 0, skipped: 2, failed: 0 });
  const [first, second] = await drafts(a);

  await setZaloSent(2000);
  expect(await say(zalo, '/today', a.chat.zalo)).toHaveLength(1); // closed: only the reply
  await setZaloSent(0);
  const one = await say(zalo, '/today', a.chat.zalo);
  expect(one).toHaveLength(2);
  expect(textOf(one[1])).toContain(first.note);
  const two = await say(zalo, '/today', a.chat.zalo);
  expect(textOf(two[1])).toContain(second.note);
  expect(await say(zalo, '/today', a.chat.zalo)).toHaveLength(1); // nothing left
  expect(await drafts(b).then((rows) => rows.map((d) => d.toObject().undelivered))).toEqual([true]); // A's replies never carried B's draft
  const [bs] = await say(zalo, '/today', b.chat.zalo);
  expect(bs).toBeDefined();
  expect(await drafts(b).then((rows) => rows.map((d) => d.toObject().undelivered))).toEqual([undefined]);
});

test('TC-F14-193 a locked account gets no recurring draft either', async () => {
  const locked = await person([zalo], { notify: 'daily' });
  await addCourt(locked);
  await cron();
  await User.updateOne({ _id: locked.id }, { status: 'locked' });
  const replies = await say(zalo, '/today', locked.chat.zalo);
  expect(replies.map(textOf)).toEqual([viText.locked]);
  expect((await drafts(locked)).map((d) => d.toObject().undelivered)).toEqual([true]);
});

// ---- Telegram: a send that failed ----

test('TC-F14-194 a Telegram send that fails leaves the draft out of reach: ok, huy and /sua find nothing, the Bot inbox still lists it, and a rerun neither sends nor makes a second', async () => {
  const account = await registerUser();
  await User.updateOne({ _id: account.user.id }, { notify: 'daily' });
  const chat = telegram.chatId();
  await ChatLink.create({ userId: account.user.id, platform: 'telegram', platformUserId: chat, chatId: chat, displayName: 'Anh' });
  const user = { id: account.user.id, chat: { telegram: chat } };
  await addRent(user);

  telegramFails = true;
  expect((await cron()).body).toEqual({ ...idle, failed: 1 });
  const [rec] = await drafts(user);
  expect(rec.toObject().undelivered).toBe(true); // the flag stays: its text was not sent
  expect((await ChatLink.findOne({ userId: user.id })).pendingTransactionId).toBeNull();

  telegramFails = false;
  expect((await say(telegram, 'ok', chat)).map(textOf)).toEqual([viText.nothingPending]);
  expect((await say(telegram, 'huy', chat)).map(textOf)).toEqual([viText.nothingPending]);
  expect((await say(telegram, '/sua 50k', chat)).map(textOf)).toEqual([viText.nothingToFix]);
  expect((await Transaction.findById(rec._id)).toObject()).toMatchObject({ status: 'draft', amount: 3_500_000, deletedAt: null, undelivered: true });

  const inbox = await request(app).get('/api/transactions?status=draft').set('Authorization', `Bearer ${account.accessToken}`);
  expect(inbox.status).toBe(200);
  expect(inbox.body.items.map((t) => t.id)).toEqual([String(rec._id)]); // the web lists it, like any draft
  expect(inbox.body.items[0].undelivered).toBeUndefined(); // and the flag is not part of the API

  const messages = sent.length;
  expect((await cron()).body).toEqual({ ...idle, skipped: 2 }); // not retried, and no second draft
  expect(sent).toHaveLength(messages);
  expect(await Transaction.countDocuments({ userId: user.id, status: 'draft' })).toBe(1);
});

test('TC-F14-194 the evening digest does not send an unshown draft again, even when the agent lists it; one that was shown is sent again as before', async () => {
  env.AGENT_URL = AGENT_URL;
  const user = await person([telegram], { notify: 'daily' });
  await addRent(user);
  telegramFails = true;
  stub.handler = () => turnAnswer({ text: DIGEST });
  await cron(); // the digest fails to send too: its row stands; the rent draft stays unshown
  telegramFails = false;
  const [rec] = await drafts(user);
  expect(rec.toObject().undelivered).toBe(true);

  await Notice.deleteMany({}); // tomorrow's digest, with the unshown draft in the card the agent returns
  sent.length = 0;
  stub.reset();
  stub.handler = () => turnAnswer({ text: DIGEST, card: { kind: 'drafts', ids: [String(rec._id)] } });
  expect((await cron()).body).toEqual({ ...idle, sent: 1, skipped: 1 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]); // no copy of the draft with buttons
  expect(sent.some((c) => JSON.stringify(c.body).includes(`c:${rec._id}`))).toBe(false);
});

// ---- the category of a draft nobody has seen (T60) ----

test('TC-F14-195 a Zalo recurring draft in Khác that is not shown yet is not moved by typing a category name; once shown it is', async () => {
  const user = await person([zalo], { notify: 'daily' });
  const { other, food } = await accountsOf(user);
  await addCourt(user, { category: other });
  await cron();
  const [rec] = await drafts(user);
  expect(String(rec.categoryId)).toBe(String(other._id));

  await setZaloSent(2000);
  const typed = await say(zalo, 'Ăn uống', user.chat.zalo); // exactly a category name
  expect(typed.map(textOf)).toEqual([viText.help]);
  const row = await Transaction.findById(rec._id);
  expect(String(row.categoryId)).toBe(String(other._id));
  expect(row.toObject().undelivered).toBe(true);
  expect((await Category.findById(food._id)).keywords).toEqual(food.keywords); // nothing learned either

  await setZaloSent(0);
  const [today, shown] = await say(zalo, '/today', user.chat.zalo);
  expect(textOf(today)).toMatch(/^📅/);
  expect(textOf(shown)).toContain('Gõ tên một danh mục'); // the offer comes with the draft, as with any draft in Khác

  const [moved] = await say(zalo, 'Ăn uống', user.chat.zalo);
  expect(textOf(moved)).toContain('Đã chuyển sang Ăn uống');
  expect(String((await Transaction.findById(rec._id)).categoryId)).toBe(String(food._id));
});

// ================= /dinhky and /help =================

test('TC-F14-196 /dinhky lists the bills found, without an agent; with reminders off it says drafts come only after /nhac toi or /nhac tuan', async () => {
  const user = await person([telegram], { notify: 'off' });
  await addRent(user);
  await addBill(user, { note: 'điện', days: NOISY, amount: 800_000 }); // found, but not sure enough to be called a bill
  const before = await Transaction.countDocuments();

  const [reply] = await say(telegram, '/dinhky', user.chat.telegram);
  expect(textOf(reply)).toBe([viText.recurringHeader, viText.recurringItem({ name: 'Tiền nhà', amount: vnd(3_500_000), every: 31, next: '01/12', confidence: '0,79', count: 5 }), viText.recurringOff].join('\n'));
  expect(viText.recurringOff).toContain('/nhac toi');
  expect(viText.recurringOff).toContain('/nhac tuan');
  expect(textOf(reply)).toMatch(/Tiền nhà ~3\.500\.000\s₫ · ~31 ngày\/lần · lần tới ~01\/12 · tin cậy 0,79 \(5 lần\)/);
  expect(textOf(reply)).not.toContain('điện');
  expect(stub.calls).toHaveLength(0);
  expect(await Transaction.countDocuments()).toBe(before); // listing makes no draft

  await User.updateOne({ _id: user.id }, { notify: 'weekly' });
  const [on] = await say(telegram, '/dinhky', user.chat.telegram);
  expect(textOf(on)).toBe([viText.recurringHeader, viText.recurringItem({ name: 'Tiền nhà', amount: vnd(3_500_000), every: 31, next: '01/12', confidence: '0,79', count: 5 }), viText.recurringOn].join('\n'));
  expect(textOf(on)).not.toContain('/nhac toi');
});

test('TC-F14-196 /dinhky answers in the user\'s language, says so when nothing was found, is read without case or accents, and is an ordinary reply on Zalo', async () => {
  const english = await person([telegram], { notify: 'daily', language: 'en' });
  await addRent(english);
  const [en] = await say(telegram, '/DINHKY', english.chat.telegram);
  expect(textOf(en)).toBe([enText.recurringHeader, enText.recurringItem({ name: 'Tiền nhà', amount: vnd(3_500_000, 'en-US'), every: 31, next: 'Dec 1', confidence: '0.79', count: 5 }), enText.recurringOn].join('\n'));
  expect(textOf(en)).toMatch(/every ~31 days · next ~Dec 1 · confidence 0\.79 \(5 times\)/);

  const empty = await person([zalo], { notify: 'daily' });
  expect((await say(zalo, '/Dịnhky', empty.chat.zalo)).map(textOf)).toEqual([[viText.recurringNone, viText.recurringOn].join('\n')]);
  await setZaloSent(2850); // a command is an `other` reply: it stops when Zalo's quota is nearly used
  expect(await say(zalo, '/dinhky', empty.chat.zalo)).toHaveLength(0);

  const unlinked = telegram.chatId();
  const [prompt] = await say(telegram, '/dinhky', unlinked);
  expect(textOf(prompt)).toContain('/link');
});

test('TC-F14-196 /help lists /dinhky in both languages, and a command that merely starts the same is not it', async () => {
  expect(viText.help).toContain('/dinhky');
  expect(enText.help).toContain('/dinhky');
  const vi = await person([telegram]);
  const en = await person([telegram], { language: 'en' });
  expect((await say(telegram, '/help', vi.chat.telegram)).map(textOf)).toEqual([viText.help]);
  expect((await say(telegram, '/help', en.chat.telegram)).map(textOf)).toEqual([enText.help]);
  expect((await say(telegram, '/dinhkyx', vi.chat.telegram)).map(textOf)).toEqual([viText.help]); // unknown: the help text
});

// ================= the reminder texts agree =================

test('TC-F14-197 /nhac toi and /nhac tuan both say that recurring bills come as drafts, in vi and en', async () => {
  for (const text of [viText.notifyDaily, viText.notifyWeekly]) expect(text).toMatch(/định kỳ/);
  for (const text of [enText.notifyDaily, enText.notifyWeekly]) expect(text).toMatch(/recurring/);
  expect(viText.notifyOff).not.toMatch(/định kỳ/);

  const user = await person([telegram]);
  expect((await say(telegram, '/nhac tuan', user.chat.telegram)).map(textOf)[0]).toContain(viText.notifyWeekly);
  expect(viText.notifyWeekly).toMatch(/báo cáo tuần và tháng/); // what it said before is still said
  expect(viText.notifyDaily).toMatch(/bản tin buổi tối/);
});
