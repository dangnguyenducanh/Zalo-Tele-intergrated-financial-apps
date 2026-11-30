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
import { Notice } from '../src/models/Notice.js';
import { Transaction } from '../src/models/Transaction.js';
import { User } from '../src/models/User.js';
import { Wallet } from '../src/models/Wallet.js';
import { onUserRegistered } from '../src/services/auth.js';
import { isoWeek } from '../src/services/cron.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, turnAnswer } from './helpers/agent-stub.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';
import { plain } from './helpers/pace.js';

// The early over-budget warning (B2) and the weekly and monthly reports with one-tap budgets (B4), T61 (docs/02 §2.11.2, §2.11.6; docs/04 §4.11;
// docs/07 §7.9.4 *daily cron*). Telegram, Zalo and the agent service are MSW stubs; time is faked (Date only) at 20:05 in Vietnam on the day each test names.
const background = vi.hoisted(() => []);
vi.mock('@vercel/functions', async (importOriginal) => ({
  ...(await importOriginal()),
  waitUntil: (promise) => {
    background.push(promise);
  },
}));

const stub = createAgentStub();
const sent = [];
const botApi = (platform) => async ({ params, request }) => {
  const body = await request.json();
  sent.push({ platform, method: params.method, body });
  return HttpResponse.json({ ok: true, result: { message_id: `sent${sent.length}`, date: Date.now() } });
};
const outbound = setupServer(
  http.post('https://api.telegram.org/:bot/:method', botApi('telegram')),
  http.post('https://bot-api.zaloplatforms.com/:bot/:method', botApi('zalo')),
  stub.route,
);

// Each text is what the agent says for one skill, so a test can tell which skill a message came from.
const DIGEST = ['🌙 Bản tin tối', '- Chi hôm nay: 150.000 ₫', 'Nguồn: Giao dịch đã xác nhận hôm nay'].join('\n');
const WEEK = ['📅 Tổng kết tuần', '- Chi: 1.200.000 ₫', 'Nguồn: Giao dịch đã xác nhận tuần này'].join('\n');
const MONTH = ['📅 Tổng kết tháng', '- Chi: 11.240.000 ₫', '- Gợi ý ngân sách · Ăn uống: 4.300.000 ₫', 'Nguồn: Giao dịch đã xác nhận tháng này'].join('\n');
const SAID = { ban_tin_toi: DIGEST, tong_ket_tuan: WEEK, tong_ket_thang: MONTH };
const bySkill = (body) => turnAnswer({ text: SAID[body.skill] ?? 'khác' });

const at = (local) => vi.setSystemTime(new Date(`${local}:00+07:00`)); // 'YYYY-MM-DDTHH:MM' in Vietnam
const EVENING = 'T20:05';
let errorLog;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChatLink.init(), Notice.init(), Transaction.init(), ChannelUsage.init(), Budget.init()]);
  outbound.listen({
    onUnhandledFrame: ({ frame }) => {
      const { hostname } = new URL(frame.data.request.url);
      if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`unmocked request to ${hostname}`);
    },
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(`2026-11-12${EVENING}`);
  errorLog = vi.spyOn(console, 'error');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  stub.handler = bySkill;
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
  env.CRON_SECRET = 'test-cron-secret';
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

// A user with the chats named, linked, and the default wallet and categories (so there is something to spend on).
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
const textOf = (call) => call.body.text;
const plainText = (call) => plain(textOf(call));
const messagesTo = (platform, chat) => sent.filter((c) => c.platform === platform && c.method === 'sendMessage' && String(c.body.chat_id) === chat);
const buttonsOf = (call) => (call.body.reply_markup?.inline_keyboard ?? []).flat().map((b) => [b.text, b.callback_data]);
const cron = () => request(app).get('/api/cron/daily').set('Authorization', `Bearer ${env.CRON_SECRET}`);
const turns = () => stub.calls.map((c) => c.body);
const turnsOf = (user) => turns().filter((t) => t.userId === user.id);
const notices = (filter = {}) => Notice.find(filter).sort({ _id: 1 }).lean();
const setZaloSent = (count) => ChannelUsage.updateOne({ platform: 'zalo', month: '2026-11' }, { sent: count }, { upsert: true });

// ---- money on the books ----
const categoryId = async (user, name) => (await Category.findOne({ userId: user.id, 'names.vi': name }))._id;
const walletId = async (user) => (await Wallet.findOne({ userId: user.id }))._id;
async function spend(user, category, amount, when) {
  await Transaction.create({ userId: user.id, walletId: await walletId(user), categoryId: await categoryId(user, category), type: 'expense', amount, occurredAt: new Date(when) });
}
// A budget of `month` for a category (or the overall one with `category: null`), with `spent` already spent: on the 2nd of the month at noon, so the day it is checked on never matters.
async function budget(user, { month = '2026-11', category = null, limit, spent = 0 }) {
  const row = await Budget.create({ userId: user.id, month, categoryId: category && (await categoryId(user, category)), limit });
  if (spent > 0) await spend(user, category ?? 'Ăn uống', spent, `${month}-02T05:00:00Z`);
  return row;
}

// 12/11, day 12 of 30: 500.000 of 1.000.000 → 19 days left, 26.315 a day, month end 1.250.000, over from the 25th.
const WARNING_VI = [
  '⚠️ Ngân sách "Tổng" mới dùng 50% sau 12 ngày, nhưng theo nhịp này cuối tháng ≈ 1.250.000 ₫ / 1.000.000 ₫ (vượt khoảng 25/11).',
  'Để vừa: tối đa 26.315 ₫/ngày trong 19 ngày còn lại.',
].join('\n');
const WARNING_EN = [
  '⚠️ The "Overall" budget is only 50% used after 12 days, but at this pace the month ends at about ₫1,250,000 / ₫1,000,000 (over around Nov 25).',
  'To stay within it: at most ₫26,315 a day for the 19 days left.',
].join('\n');
const WITH = (warning, digest = DIGEST) => `${warning}\n\n${digest}`;

// ================= B2: the early warning rides in the digest =================

test('TC-F14-182 the warning is added to the evening digest by Express: where it sits, what it says in vi and en, and the rows it leaves', async () => {
  const vn = await person([telegram], { notify: 'daily' });
  const en = await person([telegram], { notify: 'daily', language: 'en' });
  for (const user of [vn, en]) await budget(user, { limit: 1_000_000, spent: 500_000 });

  expect((await cron()).body).toEqual({ users: 2, sent: 2, pending: 0, stored: 0, skipped: 0, failed: 0 });
  expect(messagesTo('telegram', vn.chat.telegram).map(plainText)).toEqual([WITH(WARNING_VI)]);
  expect(messagesTo('telegram', en.chat.telegram).map(plainText)).toEqual([WITH(WARNING_EN)]); // the agent's own text is the stub's: Vietnamese
  expect(turns().every((t) => t.skill === 'ban_tin_toi')).toBe(true); // the agent is asked for the digest only: its role cannot read notices
  expect(turns().every((t) => t.text === undefined)).toBe(true);

  // The digest row holds the whole message, so the web banner (T55) shows the warning too; the marker has no text, so it is never shown on its own.
  const [digest, marker] = await notices({ userId: vn.id }); // the digest row first: a run that loses it marks nothing
  expect([marker.kind, marker.key.split(':').length, marker.text, marker.pending]).toEqual(['pace', 3, '', false]);
  expect([digest.kind, digest.key, plain(digest.text)]).toEqual(['digest', '2026-11-12', WITH(WARNING_VI)]);
});

test.each([
  ['day 5 is the first day: 200.000 of 1.000.000 heads for 1.200.000', '2026-11-05', 1_000_000, 200_000, true],
  ['day 4 has no pace, so no warning', '2026-11-04', 1_000_000, 200_000, false],
  ['a projection of exactly 110 % warns (440.000 on day 12 of 30 → 1.100.000)', '2026-11-12', 1_000_000, 440_000, true],
  ['one dong under it does not (439.999 → 1.099.998)', '2026-11-12', 1_000_000, 439_999, false],
  ['exactly 80 % used is the confirm warning\'s, not this one', '2026-11-12', 1_000_000, 800_000, false],
  ['one dong under 80 % warns', '2026-11-12', 1_000_000, 799_999, true],
  ['a budget already over its limit does not', '2026-11-12', 1_000_000, 1_200_000, false],
  ['nothing spent does not', '2026-11-12', 1_000_000, 0, false],
  ['the last day of the month cannot be heading for more than it has spent', '2026-11-30', 1_000_000, 790_000, false],
  ['a 28-day month: 200.000 on day 5 heads for 1.120.000', '2027-02-05', 1_000_000, 200_000, true],
])('TC-F14-182 the rule: %s', async (_name, day, limit, spent, warns) => {
  at(`${day}${EVENING}`);
  const user = await person([telegram], { notify: 'daily' });
  await budget(user, { month: day.slice(0, 7), limit, spent });

  await cron();
  const [message] = messagesTo('telegram', user.chat.telegram);
  expect([day, textOf(message).includes('mới dùng'), await Notice.countDocuments({ kind: 'pace' })]).toEqual([day, warns, warns ? 1 : 0]);
  expect(textOf(message).endsWith(DIGEST)).toBe(true); // the digest itself is the same either way
});

test('TC-F14-182 at most one warning per budget per ISO week: the same week sends none, the next Monday warns again if the budget still qualifies', async () => {
  const user = await person([telegram], { notify: 'daily' });
  await budget(user, { limit: 1_000_000, spent: 500_000 });
  const warned = () => messagesTo('telegram', user.chat.telegram).filter((m) => textOf(m).includes('mới dùng')).length;

  await cron(); // Thu 12/11, week 2026-W46
  expect(warned()).toBe(1);
  expect((await notices({ kind: 'pace' })).map((r) => r.key.split(':')[2])).toEqual(['2026-W46']);
  for (const day of ['2026-11-13', '2026-11-14']) {
    at(`${day}${EVENING}`);
    await cron();
  }
  expect(warned()).toBe(1); // Fri and Sat: the digest goes out, the warning does not
  expect(messagesTo('telegram', user.chat.telegram)).toHaveLength(3);

  at(`2026-11-16${EVENING}`); // Monday: week 2026-W47. The projection must hold: 500.000 on day 12 is 937.500 on day 16, so spend more.
  await spend(user, 'Ăn uống', 200_000, '2026-11-15T05:00:00Z');
  await cron();
  expect(warned()).toBe(2);
  expect((await notices({ kind: 'pace' })).map((r) => r.key.split(':')[2])).toEqual(['2026-W46', '2026-W47']);
  expect(plainText(messagesTo('telegram', user.chat.telegram).at(-1)).startsWith('⚠️ Ngân sách "Tổng" mới dùng 70% sau 16 ngày')).toBe(true);
});

test('TC-F14-182 each budget has its own week: a second budget that starts to qualify later warns the same week', async () => {
  const user = await person([telegram], { notify: 'daily' });
  const overall = await budget(user, { limit: 1_000_000, spent: 500_000 });
  await cron();
  const food = await budget(user, { category: 'Ăn uống', limit: 900_000 }); // food has 500.000 of the 500.000 above: 55 %, heading for 1.388.888
  at(`2026-11-13${EVENING}`);
  await cron();

  const second = messagesTo('telegram', user.chat.telegram)[1];
  expect(plainText(second)).toMatch(/^⚠️ Ngân sách "Ăn uống" mới dùng 56% sau 13 ngày/);
  expect(textOf(second)).not.toContain('"Tổng"'); // the overall budget already warned this week
  expect((await notices({ kind: 'pace' })).map((r) => r.key.split(':').slice(1).join(':'))).toEqual([`${overall.id}:2026-W46`, `${food.id}:2026-W46`]);
});

test('TC-F14-182 a user is warned about their own budgets only; another month\'s budget and a budget heading for less never appear', async () => {
  const user = await person([telegram], { notify: 'daily' });
  const stranger = await person([telegram], { notify: 'daily' });
  await budget(stranger, { limit: 1_000_000, spent: 500_000 }); // heading over, but theirs
  await budget(user, { month: '2026-10', limit: 100_000, spent: 90_000 }); // last month's
  await budget(user, { month: '2026-12', limit: 100_000 }); // next month's
  await budget(user, { category: 'Đi lại', limit: 2_000_000, spent: 0 }); // heading for nothing
  await cron();
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]);
  expect(messagesTo('telegram', stranger.chat.telegram).map(plainText)).toEqual([WITH(WARNING_VI)]);
  expect(await Notice.countDocuments({ userId: user.id, kind: 'pace' })).toBe(0);
});

test('TC-F14-182 a quiet day with a warning is not quiet: the warning goes out alone as the digest, and with nothing to say nothing is sent', async () => {
  const user = await person([telegram], { notify: 'daily' });
  stub.handler = () => turnAnswer({ text: '' }); // something was logged today but there is nothing to say
  await budget(user, { limit: 1_000_000, spent: 500_000 });

  expect((await cron()).body).toEqual({ users: 1, sent: 1, pending: 0, stored: 0, skipped: 0, failed: 0 });
  expect(messagesTo('telegram', user.chat.telegram).map(plainText)).toEqual([WARNING_VI]);
  expect((await notices({ kind: 'digest' })).map((r) => plain(r.text))).toEqual([WARNING_VI]);

  at(`2026-11-13${EVENING}`); // the same week: no warning, and a quiet digest is still nothing
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 0, stored: 0, skipped: 1, failed: 0 });
  expect(messagesTo('telegram', user.chat.telegram)).toHaveLength(1);
});

test('TC-F14-182 a weekly user never gets the early warning (D21), on a weekday or on the Sunday report; an off user gets nothing at all', async () => {
  const weekly = await person([telegram], { notify: 'weekly' });
  const off = await person([telegram], { notify: 'off' });
  for (const user of [weekly, off]) await budget(user, { limit: 1_000_000, spent: 500_000 });

  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 0, stored: 0, skipped: 1, failed: 0 }); // Thursday
  expect(turns()).toHaveLength(0);
  at(`2026-11-15${EVENING}`); // Sunday: the weekly report, as the agent wrote it
  expect((await cron()).body).toMatchObject({ users: 1, sent: 1 });
  expect(messagesTo('telegram', weekly.chat.telegram).map(textOf)).toEqual([WEEK]);
  expect(await Notice.countDocuments({ kind: 'pace' })).toBe(0);
  expect(sent.filter((c) => String(c.body.chat_id) === off.chat.telegram)).toHaveLength(0);
});

test('TC-F14-182 at most 3 warnings an evening, the budget heading furthest over first; the others wait for the next evening and are not marked', async () => {
  const user = await person([telegram], { notify: 'daily' });
  const [food, move, fun, home] = ['Ăn uống', 'Đi lại', 'Giải trí', 'Nhà ở'];
  for (const [category, limit] of [[food, 1_120_000], [move, 1_000_000], [fun, 1_080_000], [home, 1_040_000]]) {
    await budget(user, { category, limit });
    await spend(user, category, 500_000, '2026-11-02T05:00:00Z');
  }
  await cron(); // all four: 500.000 on day 12 heads for 1.250.000, which is 111,6 %, 125 %, 115,7 % and 120,2 % of the limits
  const first = plainText(messagesTo('telegram', user.chat.telegram)[0]);
  const named = [...first.matchAll(/^⚠️ Ngân sách "([^"]+)"/gm)].map((m) => m[1]);
  expect(named).toEqual([move, home, fun]); // 125 %, 120,2 %, 115,7 %
  expect(await Notice.countDocuments({ kind: 'pace' })).toBe(3);

  at(`2026-11-13${EVENING}`);
  await spend(user, food, 200_000, '2026-11-13T05:00:00Z'); // food now 700.000 on day 13: heading for 1.615.384 of 1.120.000
  await cron();
  const second = plainText(messagesTo('telegram', user.chat.telegram)[1]);
  expect([...second.matchAll(/^⚠️ Ngân sách "([^"]+)"/gm)].map((m) => m[1])).toEqual([food]);
});

test('TC-F14-182 the warning is only ever part of a digest the agent answered: with the agent down nothing is written, and the next run sends it', async () => {
  const user = await person([telegram], { notify: 'daily' });
  await budget(user, { limit: 1_000_000, spent: 500_000 });
  stub.down();
  expect((await cron()).body).toMatchObject({ sent: 0, failed: 1 });
  expect(await Notice.countDocuments()).toBe(0); // no marker for a warning nobody saw
  expect(sent).toHaveLength(0);

  stub.handler = bySkill;
  expect((await cron()).body).toMatchObject({ sent: 1, failed: 0 });
  expect(messagesTo('telegram', user.chat.telegram).map(plainText)).toEqual([WITH(WARNING_VI)]);
});

test('TC-F14-182 a Zalo-only user gets the warning with the digest on the next reply, once', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await budget(user, { limit: 1_000_000, spent: 500_000 });
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 1, stored: 0, skipped: 0, failed: 0 });
  expect(sent).toHaveLength(0);
  expect((await notices({ kind: 'digest' })).map((r) => [plain(r.text), r.pending])).toEqual([[WITH(WARNING_VI), true]]);

  const [reply] = await say(zalo, '/today', user.chat.zalo);
  expect(plainText(reply).endsWith(`\n\n${WITH(WARNING_VI)}`)).toBe(true);
  expect(plainText((await say(zalo, '/today', user.chat.zalo))[0])).not.toContain('mới dùng');
});

test('TC-F14-182 two cron runs at once warn once: the run that wins the digest row sends the warning and writes its marker, the other sends nothing', async () => {
  const user = await person([telegram], { notify: 'daily' });
  await budget(user, { limit: 1_000_000, spent: 500_000 });
  const [a, b] = await Promise.all([cron(), cron()]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(messagesTo('telegram', user.chat.telegram).map(plainText)).toEqual([WITH(WARNING_VI)]);
  expect(await Notice.countDocuments({ kind: 'digest' })).toBe(1);
  expect(await Notice.countDocuments({ kind: 'pace' })).toBe(1);
});

// ================= B4: the weekly report, Sunday evening =================

test('TC-F14-183 on a Sunday the cron asks the agent for tong_ket_tuan for daily and weekly users, once; the digest comes first; off and locked users get nothing', async () => {
  at(`2026-11-29${EVENING}`);
  const daily = await person([telegram], { notify: 'daily' });
  const weekly = await person([telegram], { notify: 'weekly', language: 'en' });
  const zaloOnly = await person([zalo], { notify: 'daily' });
  const off = await person([telegram], { notify: 'off' });
  const locked = await person([telegram], { notify: 'weekly', status: 'locked' });

  expect((await cron()).body).toEqual({ users: 3, sent: 3, pending: 2, stored: 0, skipped: 1, failed: 0 }); // 2 + 1 sent, 2 waiting on Zalo, the weekly user's digest skipped
  expect(turnsOf(daily).map((t) => t.skill)).toEqual(['ban_tin_toi', 'tong_ket_tuan']);
  expect(turnsOf(weekly).map((t) => t.skill)).toEqual(['tong_ket_tuan']); // D21: no evening digest
  expect(turnsOf(zaloOnly).map((t) => [t.skill, t.channel])).toEqual([['ban_tin_toi', 'zalo'], ['tong_ket_tuan', 'zalo']]);
  expect([...turnsOf(off), ...turnsOf(locked)]).toEqual([]);

  const week = turnsOf(weekly)[0];
  expect(week).toMatchObject({ trigger: 'schedule', skill: 'tong_ket_tuan', userId: weekly.id, channel: 'telegram', threadKey: weekly.chat.telegram, language: 'en', today: '2026-11-29', allowLlm: false });
  expect(week.text).toBeUndefined(); // a scheduled turn asks nothing
  expect(week.month).toBeUndefined(); // the week is this week: the agent's own default
  const ids = turnsOf(daily).map((t) => t.requestId);
  expect(new Set(ids).size).toBe(2); // one turn per user and request id: the report cannot reuse the digest's
  expect(ids.every((id) => id.startsWith('cron:'))).toBe(true);

  expect(messagesTo('telegram', daily.chat.telegram).map(textOf)).toEqual([DIGEST, WEEK]);
  expect(messagesTo('telegram', weekly.chat.telegram).map(textOf)).toEqual([WEEK]);
  expect(buttonsOf(messagesTo('telegram', daily.chat.telegram)[1])).toEqual([]); // the weekly report has no buttons
  expect((await notices({ userId: weekly.id })).map((r) => [r.kind, r.key, r.text, r.pending])).toEqual([['week', '2026-W48', WEEK, false]]);
  expect((await notices({ userId: zaloOnly.id })).map((r) => [r.kind, r.key, r.pending])).toEqual([['digest', '2026-11-29', true], ['week', '2026-W48', true]]);
  expect(sent.filter((c) => c.platform === 'zalo')).toHaveLength(0);

  const calls = stub.calls.length;
  expect((await cron()).body).toEqual({ users: 3, sent: 0, pending: 0, stored: 0, skipped: 6, failed: 0 }); // the second run: every row exists, the agent is not asked
  expect(stub.calls).toHaveLength(calls);
  expect(await Notice.countDocuments()).toBe(5);
});

test.each([
  ['Saturday', '2026-11-28'],
  ['Monday', '2026-11-30'],
  ['a Wednesday', '2026-11-25'],
  ['the 1st, a Tuesday', '2026-12-01'],
])('TC-F14-183 no weekly report on %s', async (_day, date) => {
  at(`${date}${EVENING}`);
  const daily = await person([telegram], { notify: 'daily' });
  const weekly = await person([telegram], { notify: 'weekly' });
  await cron();
  expect(turns().filter((t) => t.skill === 'tong_ket_tuan')).toEqual([]);
  expect(turnsOf(daily).some((t) => t.skill === 'ban_tin_toi')).toBe(true);
  expect(turnsOf(weekly).some((t) => t.skill === 'ban_tin_toi')).toBe(false);
});

test('TC-F14-183 the next Sunday is a new week; a Zalo-only user gets the digest and the report, oldest first, one per reply', async () => {
  at(`2026-11-29${EVENING}`);
  const user = await person([zalo], { notify: 'weekly' });
  await cron();
  at(`2026-12-06${EVENING}`);
  await cron();
  expect((await notices()).map((r) => [r.kind, r.key])).toEqual([['week', '2026-W48'], ['week', '2026-W49']]);

  expect(plainText((await say(zalo, '/today', user.chat.zalo))[0]).endsWith(`\n\n${WEEK}`)).toBe(true);
  expect(plainText((await say(zalo, '/today', user.chat.zalo))[0]).endsWith(`\n\n${WEEK}`)).toBe(true);
  expect(plainText((await say(zalo, '/today', user.chat.zalo))[0])).not.toContain('Tổng kết tuần');
});

test('TC-F14-183 a failing digest does not stop the report after it, and the next run catches the digest up', async () => {
  at(`2026-11-29${EVENING}`);
  const user = await person([telegram], { notify: 'daily' });
  stub.handler = (body) => (body.skill === 'ban_tin_toi' ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : bySkill(body));
  expect((await cron()).body).toEqual({ users: 1, sent: 1, pending: 0, stored: 0, skipped: 0, failed: 1 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([WEEK]);

  stub.handler = bySkill;
  expect((await cron()).body).toEqual({ users: 1, sent: 1, pending: 0, stored: 0, skipped: 1, failed: 0 }); // the digest now; the report exists already
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([WEEK, DIGEST]);
  expect(turns().filter((t) => t.skill === 'tong_ket_tuan')).toHaveLength(1);
});

test('TC-F14-183 a report the agent has no text for writes and sends nothing, and a later run sends it once it has', async () => {
  at(`2026-12-01${EVENING}`);
  const user = await person([telegram], { notify: 'weekly' });
  stub.handler = () => turnAnswer({ text: '  ' });
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 0, stored: 0, skipped: 2, failed: 0 });
  expect(await Notice.countDocuments()).toBe(0);
  expect(sent).toHaveLength(0);

  stub.handler = bySkill;
  expect((await cron()).body).toMatchObject({ sent: 1, skipped: 1 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([MONTH]);
});

test('TC-F14-189 isoWeek() names the Vietnam week: Monday to Sunday, the year of its Thursday', () => {
  const week = (iso) => isoWeek(new Date(iso));
  expect(week('2026-11-23T00:00:00+07:00')).toBe('2026-W48'); // Monday
  expect(week('2026-11-29T23:59:00+07:00')).toBe('2026-W48'); // Sunday evening
  expect(week('2026-11-30T00:00:00+07:00')).toBe('2026-W49'); // the Monday after
  expect(week('2026-11-29T20:00:00Z')).toBe('2026-W49'); // 03:00 on Monday 30/11 in Vietnam, still Sunday in UTC
  expect(week('2026-12-31T12:00:00+07:00')).toBe('2026-W53');
  expect(week('2027-01-03T12:00:00+07:00')).toBe('2026-W53'); // 1-3 January 2027 belong to 2026's last week
  expect(week('2027-01-04T00:00:00+07:00')).toBe('2027-W01');
  expect(week('2024-12-30T12:00:00+07:00')).toBe('2025-W01'); // a Monday of December that is already next year's week 1
  expect(week('2026-01-01T12:00:00+07:00')).toBe('2026-W01');
});

// ================= B4: the monthly report, day 1 =================

const MONTH_BUTTONS = (to, label) => [[`📋 Chép ${label}`, `bc:${to}`], ['✨ Dùng gợi ý', `bs:${to}`]];

test('TC-F14-184 on day 1 the cron asks tong_ket_thang for the month that ended, with [Chép T11] [Dùng gợi ý] under it on Telegram, for daily and weekly users', async () => {
  at(`2026-12-01${EVENING}`);
  const daily = await person([telegram], { notify: 'daily' });
  const weekly = await person([telegram], { notify: 'weekly', language: 'en' });
  await cron();

  expect(turnsOf(daily).map((t) => t.skill)).toEqual(['ban_tin_toi', 'tong_ket_thang']);
  expect(turnsOf(weekly).map((t) => t.skill)).toEqual(['tong_ket_thang']);
  const month = turnsOf(daily)[1];
  expect(month).toMatchObject({ trigger: 'schedule', skill: 'tong_ket_thang', userId: daily.id, channel: 'telegram', today: '2026-12-01', month: '2026-11', allowLlm: false });
  expect(month.text).toBeUndefined();
  expect(turnsOf(daily)[0].month).toBeUndefined(); // the digest is about today

  const [digest, report] = messagesTo('telegram', daily.chat.telegram);
  expect([textOf(digest), buttonsOf(digest)]).toEqual([DIGEST, []]);
  expect([textOf(report), buttonsOf(report)]).toEqual([MONTH, MONTH_BUTTONS('2026-12', 'T11')]);
  expect(Math.max(...buttonsOf(report).map(([, data]) => Buffer.byteLength(data)))).toBeLessThanOrEqual(64);
  expect(buttonsOf(messagesTo('telegram', weekly.chat.telegram)[0])).toEqual([['📋 Copy Nov', 'bc:2026-12'], ['✨ Use suggestions', 'bs:2026-12']]);
  expect((await notices({ userId: daily.id })).map((r) => [r.kind, r.key])).toEqual([['digest', '2026-12-01'], ['month', '2026-11']]);

  const calls = stub.calls.length;
  await cron();
  expect(stub.calls).toHaveLength(calls); // twice the same evening: nothing again
  expect(messagesTo('telegram', daily.chat.telegram)).toHaveLength(2);
});

test('TC-F14-184 on 1 January the report is for December of the year before and its buttons are for January', async () => {
  at(`2027-01-01${EVENING}`);
  const user = await person([telegram], { notify: 'weekly' });
  await cron();
  expect(turns()).toHaveLength(1);
  expect(turns()[0]).toMatchObject({ skill: 'tong_ket_thang', month: '2026-12', today: '2027-01-01' });
  expect(buttonsOf(messagesTo('telegram', user.chat.telegram)[0])).toEqual(MONTH_BUTTONS('2027-01', 'T12'));
  expect((await notices()).map((r) => [r.kind, r.key])).toEqual([['month', '2026-12']]);
});

test('TC-F14-184 day 1 that is a Sunday sends the digest, the weekly report and the monthly report, each once, on their own request ids', async () => {
  at(`2026-11-01${EVENING}`);
  const daily = await person([telegram], { notify: 'daily' });
  const weekly = await person([telegram], { notify: 'weekly' });
  expect((await cron()).body).toEqual({ users: 2, sent: 5, pending: 0, stored: 0, skipped: 1, failed: 0 });

  expect(turnsOf(daily).map((t) => [t.skill, t.month])).toEqual([['ban_tin_toi', undefined], ['tong_ket_tuan', undefined], ['tong_ket_thang', '2026-10']]);
  expect(turnsOf(weekly).map((t) => t.skill)).toEqual(['tong_ket_tuan', 'tong_ket_thang']);
  expect(new Set(turnsOf(daily).map((t) => t.requestId)).size).toBe(3);
  expect(messagesTo('telegram', daily.chat.telegram).map(textOf)).toEqual([DIGEST, WEEK, MONTH]);
  expect(buttonsOf(messagesTo('telegram', daily.chat.telegram)[2])).toEqual(MONTH_BUTTONS('2026-11', 'T10'));
  expect((await notices({ userId: daily.id })).map((r) => [r.kind, r.key])).toEqual([['digest', '2026-11-01'], ['week', '2026-W44'], ['month', '2026-10']]);

  const calls = stub.calls.length;
  await cron();
  expect(stub.calls).toHaveLength(calls);
});

test('TC-F14-184 a Zalo-only user has the monthly report waiting on its row (no buttons: it types /chep or /dunggoiy), and it rides one per reply with a long report cut at a line end', async () => {
  at(`2026-12-01${EVENING}`);
  const user = await person([zalo], { notify: 'weekly' });
  const long = [MONTH.split('\n')[0], ...Array.from({ length: 70 }, (_, i) => `- Gợi ý ngân sách · Danh mục ${i + 1}: ${String(i + 1).padStart(2, '0')}0.000 ₫`)].join('\n');
  expect(Array.from(long).length).toBeGreaterThan(1500);
  stub.handler = () => turnAnswer({ text: long });
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 1, stored: 0, skipped: 1, failed: 0 });
  expect(sent).toHaveLength(0);
  expect((await notices()).map((r) => [r.kind, r.key, r.text === long, r.pending])).toEqual([['month', '2026-11', true, true]]);

  const [reply] = await say(zalo, '/today', user.chat.zalo);
  expect(Array.from(textOf(reply)).length).toBeLessThanOrEqual(1500);
  expect(textOf(reply)).toContain(MONTH.split('\n')[0]);
  expect(reply.body.reply_markup).toBeUndefined();
  expect(await Notice.countDocuments({ pending: true })).toBe(0);
});

test('TC-F14-184 a monthly report longer than 1,500 characters is cut at a line end on Telegram and keeps its buttons; the row keeps the whole text', async () => {
  at(`2026-12-01${EVENING}`);
  const user = await person([telegram], { notify: 'weekly' });
  const long = [MONTH.split('\n')[0], ...Array.from({ length: 70 }, (_, i) => `- Gợi ý ngân sách · Danh mục ${i + 1}: ${String(i + 1).padStart(2, '0')}0.000 ₫`)].join('\n');
  stub.handler = () => turnAnswer({ text: long });
  await cron();
  const [message] = messagesTo('telegram', user.chat.telegram);
  expect(Array.from(textOf(message)).length).toBeLessThanOrEqual(1500);
  expect(long.startsWith(`${textOf(message)}\n`)).toBe(true);
  expect(buttonsOf(message)).toEqual(MONTH_BUTTONS('2026-12', 'T11'));
  expect((await notices())[0].text).toBe(long);
});

// ================= /tuan and /thang =================

const platforms = [telegram, zalo];
for (const p of platforms) {
  test(`TC-F14-185 ${p.name}: /tuan and /thang are chat turns that name their skill (commands, not questions), answered as one message; typed without case or accents, arguments ignored`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    const transactionsBefore = await Transaction.countDocuments();

    expect((await say(p, '/tuan', chat)).map(textOf)).toEqual([WEEK]);
    expect(turns().at(-1)).toMatchObject({ trigger: 'chat', skill: 'tong_ket_tuan', text: '/tuan', userId: user.id, channel: p.name, threadKey: chat, language: 'vi', allowLlm: false });
    expect(turns().at(-1).requestId).toMatch(new RegExp(`^${p.name}:${chat}:`));
    expect(turns().at(-1).month).toBeUndefined();

    const thang = await say(p, '/thang', chat);
    expect(thang.map(textOf)).toEqual([MONTH]);
    expect(turns().at(-1)).toMatchObject({ trigger: 'chat', skill: 'tong_ket_thang', text: '/thang', channel: p.name });
    // The buttons are for the month after the one the report is about: this month (November) → December.
    expect(buttonsOf(thang[0])).toEqual(p === telegram ? MONTH_BUTTONS('2026-12', 'T11') : []);

    for (const [typed, skill] of [['/Tuần', 'tong_ket_tuan'], ['/TUAN', 'tong_ket_tuan'], ['/tuan tuần trước', 'tong_ket_tuan'], ['/Tháng', 'tong_ket_thang'], ['/THANG 10', 'tong_ket_thang']]) {
      const before = stub.calls.length;
      await say(p, typed, chat);
      expect([typed, stub.calls.length - before, turns().at(-1).skill]).toEqual([typed, 1, skill]);
    }
    expect(await Transaction.countDocuments()).toBe(transactionsBefore); // a command is never money
    expect(await Notice.countDocuments()).toBe(0); // asked for in chat: a reply, not a notice
  });

  test(`TC-F14-185 ${p.name}: /tuan and /thang with the agent down, busy or unset answer the help text and nothing else; a duplicate delivery answers once`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    for (const command of ['/tuan', '/thang']) {
      stub.down();
      expect([command, (await say(p, command, chat)).map(textOf)]).toEqual([command, [viText.help]]);
      stub.busy();
      expect([command, (await say(p, command, chat)).map(textOf)]).toEqual([command, [viText.help]]);
    }
    stub.handler = bySkill;
    env.AGENT_URL = undefined;
    const calls = stub.calls.length;
    expect((await say(p, '/tuan', chat)).map(textOf)).toEqual([viText.help]);
    expect(stub.calls).toHaveLength(calls);
    env.AGENT_URL = AGENT_URL;

    const update = p.text('/tuan', chat);
    await post(p, update);
    await post(p, update); // the same delivery again
    await settle();
    expect(outgoing(0).filter((c) => textOf(c) === WEEK)).toHaveLength(1);
  });
}

test('TC-F14-185 /tuan and /thang on Zalo follow the command guard: answered at 2,400 messages a month, silent from 2,850 with no agent call', async () => {
  const user = await person([zalo]);
  await setZaloSent(2400);
  expect((await say(zalo, '/tuan', user.chat.zalo)).map(textOf)).toEqual([WEEK]);
  expect((await say(zalo, '/thang', user.chat.zalo)).map(textOf)).toEqual([MONTH]);
  await setZaloSent(2850);
  const calls = stub.calls.length;
  expect(await say(zalo, '/tuan', user.chat.zalo)).toEqual([]);
  expect(await say(zalo, '/thang', user.chat.zalo)).toEqual([]);
  expect(stub.calls).toHaveLength(calls);
});

test('TC-F14-185 a long report is cut at a line end within 1,500 characters; an English user is answered in English; an unlinked chat is asked to link', async () => {
  const user = await person([telegram], { language: 'en' });
  const long = ['Weekly summary', ...Array.from({ length: 90 }, (_, i) => `- Food ${i + 1}: ${i + 1}.000 ₫`)].join('\n');
  stub.handler = () => turnAnswer({ text: long });
  const [message] = await say(telegram, '/tuan', user.chat.telegram);
  expect(Array.from(textOf(message)).length).toBeLessThanOrEqual(1500);
  expect(long.startsWith(`${textOf(message)}\n`)).toBe(true);
  expect(turns().at(-1).language).toBe('en');

  const stranger = telegram.chatId();
  const [asked] = await say(telegram, '/thang', stranger);
  expect(textOf(asked)).toContain('/link');
  expect(turns()).toHaveLength(1);
});

// ================= /chep and /dunggoiy =================

// A month's budgets as { category name (vi), or 'Tổng' for the overall one → limit }.
async function budgetsOf(user, month) {
  const [rows, categories] = await Promise.all([Budget.find({ userId: user.id, month }).lean(), Category.find({ userId: user.id }).lean()]);
  const name = (id) => (id ? categories.find((c) => String(c._id) === String(id)).names.vi : 'Tổng');
  return Object.fromEntries(rows.map((b) => [name(b.categoryId), b.limit]));
}

for (const p of platforms) {
  test(`TC-F14-186 ${p.name}: /chep copies last month's budgets into this month through copyBudgets, keeps what is there and says what changed`, async () => {
    at('2026-12-03T10:00');
    const user = await person([p]);
    const chat = user.chat[p.name];
    await budget(user, { month: '2026-11', limit: 8_000_000 });
    await budget(user, { month: '2026-11', category: 'Ăn uống', limit: 1_000_000 });
    await budget(user, { month: '2026-11', category: 'Đi lại', limit: 500_000 });
    await budget(user, { month: '2026-12', category: 'Ăn uống', limit: 2_000_000 }); // already there: stays

    expect((await say(p, '/chep', chat)).map(textOf)).toEqual([viText.copyDone({ month: '12/2026', count: 2 })]);
    expect(await budgetsOf(user, '2026-12')).toEqual({ Tổng: 8_000_000, 'Ăn uống': 2_000_000, 'Đi lại': 500_000 });
    expect(await budgetsOf(user, '2026-11')).toEqual({ Tổng: 8_000_000, 'Ăn uống': 1_000_000, 'Đi lại': 500_000 }); // the source is untouched
    expect(viText.copyDone({ month: '12/2026', count: 2 })).toContain('2 ngân sách');

    // Again: nothing is left to copy, and it says so.
    expect((await say(p, '/Chép', chat)).map(textOf)).toEqual([viText.copyNothing({ from: '11/2026', to: '12/2026' })]);
    expect(await Budget.countDocuments({ userId: user.id })).toBe(6);
    expect(stub.calls).toHaveLength(0); // Express's own command: the agent is never asked
  });

  test(`TC-F14-186 ${p.name}: /chep with nothing to copy, in English, with the agent down; another user's budgets are never touched`, async () => {
    at('2026-12-03T10:00');
    const user = await person([p], { language: 'en' });
    const other = await person([p]);
    await budget(other, { month: '2026-11', limit: 9_000_000 });
    const chat = user.chat[p.name];
    stub.down();

    expect((await say(p, '/chep', chat)).map(textOf)).toEqual([enText.copyNothing({ from: '11/2026', to: '12/2026' })]);
    expect(enText.copyNothing({ from: '11/2026', to: '12/2026' })).not.toBe(viText.copyNothing({ from: '11/2026', to: '12/2026' }));
    expect(await Budget.countDocuments({ userId: user.id })).toBe(0);
    await budget(user, { month: '2026-11', limit: 1_000_000 });
    expect((await say(p, '/chep', chat)).map(textOf)).toEqual([enText.copyDone({ month: '12/2026', count: 1 })]);
    expect(enText.copyDone({ month: '12/2026', count: 1 })).toContain('1 budget ');
    expect(enText.copyDone({ month: '12/2026', count: 2 })).toContain('2 budgets ');
    expect(await Budget.countDocuments({ userId: other.id, month: '2026-12' })).toBe(0);
  });
}

test('TC-F14-186 /chep twice at once (a double tap) copies each budget once and fails for neither: the unique index decides, and the second says nothing was left to copy', async () => {
  at('2026-12-03T10:00');
  const user = await person([telegram]);
  for (const category of [null, 'Ăn uống', 'Đi lại', 'Nhà ở', 'Giải trí']) await budget(user, { month: '2026-11', category, limit: 1_000_000 });
  const [a, b] = await Promise.all([say(telegram, '/chep', user.chat.telegram), say(telegram, '/chep', user.chat.telegram)]);
  expect(Object.keys(await budgetsOf(user, '2026-12')).sort()).toEqual(['Giải trí', 'Nhà ở', 'Tổng', 'Ăn uống', 'Đi lại'].sort());
  expect(await Budget.countDocuments({ userId: user.id, month: '2026-12' })).toBe(5);
  const said = [...a, ...b].map(textOf);
  expect(said).toHaveLength(2); // both answered, and nobody saw an error
  const created = said.map((text) => Number(/Đã tạo (\d+) ngân sách/.exec(text)?.[1] ?? 0));
  expect(created.reduce((total, count) => total + count, 0)).toBe(5); // every budget is counted once, by whoever made it
});

test('TC-F14-186 Telegram: the [Chép T11] button does the same for the month in its data, only for the presser, only once; a button from a locked or unlinked chat, or with a bad month, only stops the spinner', async () => {
  at('2026-12-01T20:05');
  const user = await person([telegram]);
  const chat = user.chat.telegram;
  await budget(user, { month: '2026-11', limit: 8_000_000 });
  await budget(user, { month: '2026-11', category: 'Đi lại', limit: 500_000 });

  const [done] = await say(telegram, telegram.button('bc:2026-12', chat), chat);
  expect(textOf(done)).toBe(viText.copyDone({ month: '12/2026', count: 2 }));
  expect(sent.some((c) => c.method === 'answerCallbackQuery')).toBe(true);
  const [again] = await say(telegram, telegram.button('bc:2026-12', chat), chat);
  expect(textOf(again)).toBe(viText.copyNothing({ from: '11/2026', to: '12/2026' }));
  expect(await Budget.countDocuments({ userId: user.id })).toBe(4);

  // Another month's button copies the month before it: [Chép T12] from a report of December makes January from December.
  await budget(user, { month: '2026-12', category: 'Nhà ở', limit: 3_000_000 });
  expect(textOf((await say(telegram, telegram.button('bc:2027-01', chat), chat))[0])).toBe(viText.copyDone({ month: '01/2027', count: 3 }));

  for (const bad of ['bc:2026-13', 'bc:2026-00', 'bc:26-12', 'bc:', 'bc:2026-12x', 'bx:2026-12', 'bs:2026-1']) {
    expect([bad, await say(telegram, telegram.button(bad, chat), chat)]).toEqual([bad, []]);
  }
  const stranger = telegram.chatId();
  expect(await say(telegram, telegram.button('bc:2026-12', stranger), stranger)).toEqual([]);
  await User.updateOne({ _id: user.id }, { status: 'locked' });
  expect(await say(telegram, telegram.button('bc:2027-02', chat), chat)).toEqual([]);
  expect(await Budget.countDocuments({ userId: user.id, month: '2027-02' })).toBe(0);
});

// Sep, Oct, Nov of food, transport and entertainment as in the fixture: Dec suggestions are 500.000, 200.000 (3 months) and 50.000 (1 month).
async function threeMonths(user) {
  for (const [category, amounts] of [['Ăn uống', [520_000, 480_000, 400_000]], ['Đi lại', [200_000, 300_000, 100_000]], ['Giải trí', [0, 30_000, 0]]]) {
    for (const [i, amount] of amounts.entries()) if (amount) await spend(user, category, amount, `2026-${['09', '10', '11'][i]}-15T05:00:00Z`);
  }
}

for (const p of platforms) {
  test(`TC-F14-187 ${p.name}: /dunggoiy creates the suggested budgets for this month through createBudget, skipping the ones that exist, and says what changed`, async () => {
    at('2026-12-03T10:00');
    const user = await person([p]);
    const chat = user.chat[p.name];
    await threeMonths(user);
    await budget(user, { month: '2026-12', category: 'Ăn uống', limit: 2_000_000 }); // exists: a 409 for it, skipped
    await budget(user, { month: '2026-12', limit: 9_000_000 }); // the overall budget is never touched

    expect((await say(p, '/dunggoiy', chat)).map(textOf)).toEqual([viText.suggestDone({ month: '12/2026', count: 2, kept: 1 })]);
    expect(await budgetsOf(user, '2026-12')).toEqual({ Tổng: 9_000_000, 'Ăn uống': 2_000_000, 'Đi lại': 200_000, 'Giải trí': 50_000 });

    // Again: all there, nothing changes and it says so.
    expect((await say(p, '/dunggoiy', chat)).map(textOf)).toEqual([viText.suggestAllThere({ month: '12/2026' })]);
    expect(await Budget.countDocuments({ userId: user.id })).toBe(4);
    expect(stub.calls).toHaveLength(0);
  });

  test(`TC-F14-187 ${p.name}: /dunggoiy with no spending in the 3 months before gives the one-line reason and creates nothing; in English too`, async () => {
    at('2026-12-03T10:00');
    const user = await person([p], { language: 'en' });
    await spend(user, 'Ăn uống', 700_000, '2026-12-02T05:00:00Z'); // this month's own spending is not history
    await spend(user, 'Ăn uống', 700_000, '2026-08-31T16:59:00Z'); // 23:59 on 31/8: four months back
    expect((await say(p, '/dunggoiy', user.chat[p.name])).map(textOf)).toEqual([enText.suggestNothing({ month: '12/2026' })]);
    expect(enText.suggestNothing({ month: '12/2026' })).not.toBe(viText.suggestNothing({ month: '12/2026' }));
    expect(await Budget.countDocuments()).toBe(0);
  });
}

test('TC-F14-187 Telegram: the [Dùng gợi ý] button creates the suggestions for the month in its data; a suggestion over the budget ceiling is held at it, never saved above it', async () => {
  at('2026-12-01T20:05');
  const user = await person([telegram]);
  const chat = user.chat.telegram;
  await threeMonths(user);
  const [done] = await say(telegram, telegram.button('bs:2026-12', chat), chat);
  expect(textOf(done)).toBe(viText.suggestDone({ month: '12/2026', count: 3, kept: 0 }));
  expect(await budgetsOf(user, '2026-12')).toEqual({ 'Ăn uống': 500_000, 'Đi lại': 200_000, 'Giải trí': 50_000 });
  expect(textOf((await say(telegram, telegram.button('bs:2026-12', chat), chat))[0])).toBe(viText.suggestAllThere({ month: '12/2026' }));

  // A median over 10^13 (two huge months) is a limit nobody can set on the web: it is held at the ceiling, the rest still goes.
  const big = await person([telegram]);
  for (const month of ['09', '10']) for (let i = 0; i < 2; i += 1) await spend(big, 'Nhà ở', 9_999_999_999_999, `2026-${month}-1${i}T05:00:00Z`);
  await spend(big, 'Đi lại', 120_000, '2026-11-10T05:00:00Z');
  const reply = await say(telegram, telegram.button('bs:2026-12', big.chat.telegram), big.chat.telegram);
  expect(textOf(reply[0])).toBe(viText.suggestDone({ month: '12/2026', count: 2, kept: 0 }));
  expect(await budgetsOf(big, '2026-12')).toEqual({ 'Nhà ở': 10_000_000_000_000, 'Đi lại': 150_000 });
});

test('TC-F14-187 /dunggoiy twice at once creates each budget once (the unique index is the 409) and nothing is lost', async () => {
  at('2026-12-03T10:00');
  const user = await person([telegram]);
  await threeMonths(user);
  await Promise.all([say(telegram, '/dunggoiy', user.chat.telegram), say(telegram, '/dunggoiy', user.chat.telegram)]);
  expect(await budgetsOf(user, '2026-12')).toEqual({ 'Ăn uống': 500_000, 'Đi lại': 200_000, 'Giải trí': 50_000 });
});

// ================= /help and the command names =================

test('TC-F14-188 /help lists /tuan, /thang, /chep and /dunggoiy in both languages; the four are read without case, accents or the decomposed form, and an unlinked chat gets the link prompt for them', async () => {
  for (const text of [viText.help, enText.help]) for (const command of ['/tuan', '/thang', '/chep', '/dunggoiy']) expect(text).toContain(command);
  const user = await person([telegram]);
  expect((await say(telegram, '/help', user.chat.telegram)).map(textOf)).toEqual([viText.help]);
  at('2026-12-03T10:00');
  for (const typed of ['/Chép', '/CHEP', '/chép'.normalize('NFD'), '/Dùnggợiý', '/DUNGGOIY']) {
    const reply = await say(telegram, typed, user.chat.telegram);
    expect([typed, reply.length, textOf(reply[0]) === viText.help]).toEqual([typed, 1, false]); // an answer of its own, not the help text
  }
  const stranger = telegram.chatId();
  for (const typed of ['/tuan', '/thang', '/chep', '/dunggoiy']) expect(textOf((await say(telegram, typed, stranger))[0])).toContain('/link');
  expect(stub.calls).toHaveLength(0);
});
