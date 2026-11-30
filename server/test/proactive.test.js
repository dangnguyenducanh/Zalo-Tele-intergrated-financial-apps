import { readFile } from 'node:fs/promises';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import enText from '../src/bot/messages.en.js';
import viText from '../src/bot/messages.vi.js';
import { env, parseEnv } from '../src/config/env.js';
import { ChannelUsage } from '../src/models/ChannelUsage.js';
import { ChatLink } from '../src/models/ChatLink.js';
import { Notice } from '../src/models/Notice.js';
import { Transaction } from '../src/models/Transaction.js';
import { User } from '../src/models/User.js';
import { onUserRegistered } from '../src/services/auth.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, turnAnswer } from './helpers/agent-stub.js';
import { loginAs, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// The proactive engine (T53; docs/02 §2.11.2 "Cron engine", §2.11.6; docs/04 §4.11 "Daily cron"; docs/07 §7.9.4 *daily cron*).
// Telegram, Zalo and the agent service are MSW stubs: every Bot API call is recorded as { platform, method, body }, every /v1/turn call
// by the agent stub. Time is frozen (Date only) at 20:05 in Vietnam on Thursday 26/11/2026, when the cron runs.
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
  const noticeRows = await Notice.countDocuments(); // what the database held at the moment of the send: the row goes in before the message
  sent.push({ platform, method: params.method, body, noticeRows });
  if (platform === 'telegram' && telegramFails && params.method === 'sendMessage') return HttpResponse.json({ ok: false, error_code: 500, description: 'boom' });
  return HttpResponse.json({ ok: true, result: { message_id: `sent${sent.length}`, date: Date.now() } });
};
const outbound = setupServer(
  http.post('https://api.telegram.org/:bot/:method', botApi('telegram')),
  http.post('https://bot-api.zaloplatforms.com/:bot/:method', botApi('zalo')),
  stub.route,
);

const NOW = new Date('2026-11-26T13:05:00Z'); // 20:05 in Vietnam
const DAY = '2026-11-26';
const DIGEST = ['🌙 Bản tin tối 26/11/2026', '- Chi hôm nay: 150.000 ₫', '- Khoản nháp chờ: 1', 'Nguồn: Giao dịch đã xác nhận 26/11/2026'].join('\n');
let errorLog;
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
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  errorLog = vi.spyOn(console, 'error');
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // "[agent] turn failed" and the cron's one line per failed user
  stub.handler = () => turnAnswer({ text: DIGEST });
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

// A user (no password to type, so no bcrypt) with the chats named, linked. `full` also gives the default wallet and categories, so drafts can be made.
async function person(chats = [], fields = {}, { full = false } = {}) {
  const user = await User.create({ email: `person${++n}@example.com`, name: `Person ${n}`, passwordHash: 'not-a-real-hash', ...fields });
  if (full) await onUserRegistered(user);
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
const messagesTo = (platform, chat) => sent.filter((c) => c.platform === platform && c.method === 'sendMessage' && String(c.body.chat_id) === chat);

// ---- the cron ----
const CRON = '/api/cron/daily';
const cron = (secret = env.CRON_SECRET) => request(app).get(CRON).set('Authorization', `Bearer ${secret}`);
const withHeader = (header) => (header === undefined ? request(app).get(CRON) : request(app).get(CRON).set('Authorization', header));
const turns = () => stub.calls.map((c) => c.body);
const notices = () => Notice.find().sort({ _id: 1 }).lean();
const zaloSent = async (month = '2026-11') => (await ChannelUsage.findOne({ platform: 'zalo', month }))?.sent ?? 0;
const setZaloSent = (count) => ChannelUsage.updateOne({ platform: 'zalo', month: '2026-11' }, { sent: count }, { upsert: true });
// The cut the rule asks for, worked out here on its own: whole lines while they fit in `max` characters (joined by "\n").
function wholeLines(text, max) {
  const kept = [];
  for (const line of text.split('\n')) {
    if (Array.from([...kept, line].join('\n')).length > max) break;
    kept.push(line);
  }
  return kept.join('\n');
}
// A digest of many lines, well over 1,500 characters.
const LONG = [DIGEST.split('\n')[0], ...Array.from({ length: 70 }, (_, i) => `- Khoản nháp ${i + 1}: phở bò tái nạm gầu ${String(i + 1).padStart(2, '0')}.000 ₫`)].join('\n');

// ================= docs/07 §7.9.4 *daily cron* =================

test('TC-F14-140 GET /api/cron/daily answers 401 with no header, a wrong secret, another scheme or no CRON_SECRET set, and runs with the right Bearer; no other method or path runs it', async () => {
  const user = await person([telegram], { notify: 'daily' });

  for (const header of [undefined, 'Bearer wrong', 'Bearer ', `Basic ${env.CRON_SECRET}`, env.CRON_SECRET, `bearer ${env.CRON_SECRET}x`]) {
    const res = await withHeader(header);
    expect([header, res.status, res.body.error?.code]).toEqual([header, 401, 'UNAUTHENTICATED']);
  }
  env.CRON_SECRET = undefined; // deploying without it is safe: nothing can call the cron, not even with an empty or made-up bearer
  for (const header of [undefined, 'Bearer ', 'Bearer undefined', 'Bearer test-cron-secret']) {
    const res = await withHeader(header);
    expect([header, res.status]).toEqual([header, 401]);
  }
  expect(stub.calls).toHaveLength(0);
  expect(sent).toHaveLength(0);
  expect(await Notice.countDocuments()).toBe(0);

  env.CRON_SECRET = 'test-cron-secret';
  expect((await request(app).post(CRON).set('Authorization', `Bearer ${env.CRON_SECRET}`)).status).toBe(404);
  const res = await cron();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ users: 1, sent: 1, pending: 0, stored: 0, skipped: 0, failed: 0 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]);
});

test('TC-F14-140 POST /api/admin/cron/daily runs the same loop for an admin; a user gets 403 and no login 401, and nothing runs', async () => {
  const person1 = await person([telegram], { notify: 'daily' });
  const account = await registerUser();
  const asUser = () => request(app).post('/api/admin/cron/daily').set('Authorization', `Bearer ${account.accessToken}`);

  expect((await request(app).post('/api/admin/cron/daily')).status).toBe(401);
  expect((await asUser()).status).toBe(403);
  expect(await Notice.countDocuments()).toBe(0);
  expect(stub.calls).toHaveLength(0);

  await User.updateOne({ _id: account.user.id }, { role: 'admin' });
  const admin = await loginAs(account);
  const res = await request(app).post('/api/admin/cron/daily').set('Authorization', `Bearer ${admin.accessToken}`);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ users: 1, sent: 1, failed: 0 });
  expect(messagesTo('telegram', person1.chat.telegram).map(textOf)).toEqual([DIGEST]);

  // The admin's second press is the cron's second run: the notice stands, so nothing goes out twice.
  const again = await request(app).post('/api/admin/cron/daily').set('Authorization', `Bearer ${admin.accessToken}`);
  expect(again.body).toMatchObject({ sent: 0, skipped: 1 });
  expect(messagesTo('telegram', person1.chat.telegram)).toHaveLength(1);
});

test('TC-F14-141 running the cron twice sends each notice once: the row is written before the message, a new request id goes with each run, and the next evening is a new notice', async () => {
  const a = await person([telegram], { notify: 'daily' });
  const b = await person([telegram], { notify: 'daily', language: 'en' });

  expect((await cron()).body).toMatchObject({ users: 2, sent: 2, failed: 0 });
  expect(turns()).toHaveLength(2);
  for (const [i, body] of turns().entries()) {
    expect(body).toMatchObject({ trigger: 'schedule', skill: 'ban_tin_toi', channel: 'telegram', allowLlm: false, today: DAY, language: i === 0 ? 'vi' : 'en' });
    expect(body.text).toBeUndefined(); // a scheduled turn asks nothing
  }
  expect(turns().map((t) => t.threadKey)).toEqual([a.chat.telegram, b.chat.telegram]);
  expect(stub.calls[0].authorization).toBe(`Bearer ${AGENT_SECRET}`);
  const [first, second] = turns().map((t) => t.requestId);
  expect(first).toBe(second); // one id per run, unique per user in the agent
  expect(first).toMatch(/^cron:/);

  expect(messagesTo('telegram', a.chat.telegram).map(textOf)).toEqual([DIGEST]);
  expect(sent.filter((c) => c.method === 'sendMessage').map((c) => c.noticeRows)).toEqual([1, 2]); // each message found its own row already written
  expect((await notices()).map((r) => [String(r.userId), r.kind, r.key, r.text, r.pending])).toEqual([
    [a.id, 'digest', DAY, DIGEST, false],
    [b.id, 'digest', DAY, DIGEST, false],
  ]);

  const calls = stub.calls.length;
  const messages = sent.length;
  expect((await cron()).body).toEqual({ users: 2, sent: 0, pending: 0, stored: 0, skipped: 2, failed: 0 });
  expect(stub.calls).toHaveLength(calls); // an existing notice is skipped before the agent is asked
  expect(sent).toHaveLength(messages);
  expect(await Notice.countDocuments()).toBe(2);

  // Tomorrow evening is a new key; this evening's run id is not reused.
  vi.setSystemTime(new Date(NOW.getTime() + 24 * 3600_000));
  expect((await cron()).body).toMatchObject({ sent: 2 });
  expect((await notices()).map((r) => r.key)).toEqual([DAY, DAY, '2026-11-27', '2026-11-27']);
  expect(turns().at(-1).requestId).not.toBe(first);
  expect(turns().at(-1).today).toBe('2026-11-27');
});

test('TC-F14-141 a send that fails after the row is written is logged and never retried: the notice stands', async () => {
  await person([telegram], { notify: 'daily' });
  await person([telegram], { notify: 'daily' });
  telegramFails = true;
  const res = await cron();
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ users: 2, sent: 0, failed: 2 });
  expect(await Notice.countDocuments()).toBe(2); // written first, so a rerun cannot double a message that may have gone out
  telegramFails = false;
  const messages = sent.length;
  expect((await cron()).body).toMatchObject({ sent: 0, skipped: 2 });
  expect(sent).toHaveLength(messages);
});

test('TC-F14-142 the user mix: Telegram gets it now, a multi-app user Telegram only, a WhatsApp-only user and a user with no chat only the row; off, weekly and locked users and a quiet day nothing', async () => {
  const withSpending = await person([telegram], { notify: 'daily' });
  const quiet = await person([telegram], { notify: 'daily' });
  const off = await person([telegram], { notify: 'off' });
  const weekly = await person([telegram], { notify: 'weekly' }); // D21: the reports (T58) but no evening digest
  const locked = await person([telegram], { notify: 'daily', status: 'locked' });
  const noChat = await person([], { notify: 'daily' });
  const whatsappOnly = await person([whatsapp], { notify: 'daily' });
  const both = await person([zalo, telegram], { notify: 'daily' });
  const neverSet = await person([telegram]); // the default is off
  stub.handler = (body) => turnAnswer({ text: body.userId === quiet.id ? '' : `${DIGEST}\n(${body.userId.slice(-4)})`, card: body.userId === whatsappOnly.id ? { kind: 'drafts', ids: [] } : null });

  const res = await cron();
  expect(res.body).toEqual({ users: 6, sent: 2, pending: 0, stored: 2, skipped: 2, failed: 0 }); // spending + both sent; no chat + WhatsApp stored; quiet + weekly skipped

  const asked = turns();
  expect(asked.map((t) => t.userId).sort()).toEqual([withSpending.id, quiet.id, noChat.id, whatsappOnly.id, both.id].sort());
  expect(asked.some((t) => [off.id, weekly.id, locked.id, neverSet.id].includes(t.userId))).toBe(false);
  const byUser = (user) => asked.find((t) => t.userId === user.id);
  expect([byUser(withSpending).channel, byUser(withSpending).threadKey]).toEqual(['telegram', withSpending.chat.telegram]);
  expect([byUser(both).channel, byUser(both).threadKey]).toEqual(['telegram', both.chat.telegram]); // a multi-app user: Telegram only
  expect([byUser(whatsappOnly).channel, byUser(whatsappOnly).threadKey]).toEqual(['whatsapp', whatsappOnly.chat.whatsapp]);
  expect(byUser(noChat).channel).toBe('web'); // not the drawer's thread: the notice must not show up there as a bubble
  expect(byUser(noChat).threadKey).not.toBe('web');

  expect(messagesTo('telegram', withSpending.chat.telegram).map(textOf)).toEqual([`${DIGEST}\n(${withSpending.id.slice(-4)})`]);
  expect(messagesTo('telegram', both.chat.telegram)).toHaveLength(1);
  expect(sent.filter((c) => c.platform === 'zalo')).toHaveLength(0); // no Zalo send, no pending text for a user who has Telegram
  expect(sent).toHaveLength(2);

  const rows = Object.fromEntries((await notices()).map((r) => [String(r.userId), r]));
  expect(Object.keys(rows).sort()).toEqual([withSpending.id, noChat.id, whatsappOnly.id, both.id].sort()); // none for the quiet day, off, weekly, locked
  for (const user of [withSpending, noChat, whatsappOnly, both]) expect([user.id, rows[user.id].pending]).toEqual([user.id, false]);
  expect(await zaloSent()).toBe(0);
});

test('TC-F14-142 a user saved before notify existed has no such field in the database and counts as off: on a Sunday evening the cron skips them, with no weekly report, no agent turn and no message', async () => {
  vi.setSystemTime(new Date('2026-11-29T13:05:00Z')); // Sunday 20:05 in Vietnam: the weekly report is due
  const chat = telegram.chatId();
  const { insertedId } = await User.collection.insertOne({ email: 'legacy@example.com', name: 'Legacy', passwordHash: 'x', role: 'user', status: 'active', language: 'vi', theme: 'system', createdAt: new Date(), updatedAt: new Date() }); // raw: no Mongoose default is written
  await ChatLink.create({ userId: insertedId, platform: 'telegram', platformUserId: chat, chatId: chat, displayName: 'Anh' });
  expect(await User.collection.findOne({ _id: insertedId }, { projection: { notify: 1 } })).not.toHaveProperty('notify');
  const res = await cron();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ users: 0, sent: 0, pending: 0, stored: 0, skipped: 0, failed: 0 });
  expect(stub.calls).toHaveLength(0);
  expect(sent).toHaveLength(0);
  expect(await notices()).toHaveLength(0);
});

test('TC-F14-142 a waiting draft is sent again with working buttons on Telegram; a WhatsApp-only user gets no draft', async () => {
  const user = await person([telegram], { notify: 'daily' }, { full: true });
  await say(telegram, 'phở 45k', user.chat.telegram);
  await say(telegram, 'grab 32k', user.chat.telegram);
  const waiting = await Transaction.find({ status: 'draft' }).sort({ _id: -1 }).lean(); // newest first, as the agent lists them
  expect(waiting).toHaveLength(2);
  const other = await person([whatsapp], { notify: 'daily' });
  sent.length = 0;
  stub.handler = () => turnAnswer({ text: DIGEST, card: { kind: 'drafts', ids: waiting.map((t) => String(t._id)) } });

  expect((await cron()).body).toMatchObject({ sent: 1, stored: 1 });
  const messages = messagesTo('telegram', user.chat.telegram);
  expect(messages).toHaveLength(3); // the digest, then each draft again
  expect(textOf(messages[0])).toBe(DIGEST);
  expect(messages.slice(1).map((m) => m.body.reply_markup.inline_keyboard[0].map((b) => b.callback_data))).toEqual(waiting.map((t) => [`c:${t._id}`, `x:${t._id}`]));
  expect(textOf(messages[1])).toContain('grab'); // the newest first
  expect(textOf(messages[2])).toContain('phở');
  expect(sent.filter((c) => String(c.body.chat_id) === other.chat.whatsapp)).toHaveLength(0);

  // The buttons work: ✅ on the first one saves it.
  await say(telegram, telegram.button(`c:${waiting[0]._id}`, user.chat.telegram), user.chat.telegram);
  expect((await Transaction.findById(waiting[0]._id)).status).toBe('confirmed');
});

test('TC-F14-142 ids the agent names that are not this user\'s waiting drafts are never sent', async () => {
  const user = await person([telegram], { notify: 'daily' }, { full: true });
  const stranger = await person([telegram], { notify: 'daily' }, { full: true });
  await say(telegram, 'phở 45k', stranger.chat.telegram);
  const theirs = await Transaction.findOne({ status: 'draft' });
  sent.length = 0;
  stub.handler = (body) => turnAnswer({ text: DIGEST, card: body.userId === user.id ? { kind: 'drafts', ids: [String(theirs._id), 'not-an-id'] } : null });

  expect((await cron()).body).toMatchObject({ users: 2, sent: 2, failed: 0 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]); // the digest only: the draft is another user's
});

test('TC-F14-143 a failing user is skipped without a row and the loop goes on: an agent 500, AGENT_BUSY, then nothing at all; the next run catches them up', async () => {
  const [a, b, c, d] = [await person([telegram], { notify: 'daily' }), await person([telegram], { notify: 'daily' }), await person([telegram], { notify: 'daily' }), await person([telegram], { notify: 'daily' })];
  stub.handler = (body) => {
    if (body.userId === b.id) return HttpResponse.json({ error: { code: 'INTERNAL', message: 'a scheduled turn could not run its skill' } }, { status: 500 });
    if (body.userId === c.id) return HttpResponse.json({ error: { code: 'AGENT_BUSY', message: 'busy' } }, { status: 503 });
    return turnAnswer({ text: DIGEST });
  };

  expect((await cron()).body).toEqual({ users: 4, sent: 2, pending: 0, stored: 0, skipped: 0, failed: 2 });
  expect(turns().map((t) => t.userId)).toEqual([a.id, b.id, c.id, d.id]); // the loop went on past both
  expect((await notices()).map((r) => String(r.userId))).toEqual([a.id, d.id]);
  expect(messagesTo('telegram', b.chat.telegram)).toHaveLength(0); // never the help text or a "try again" line
  expect(messagesTo('telegram', c.chat.telegram)).toHaveLength(0);

  stub.handler = () => turnAnswer({ text: DIGEST });
  expect((await cron()).body).toMatchObject({ sent: 2, skipped: 2, failed: 0 });
  expect((await notices()).map((r) => String(r.userId))).toEqual([a.id, d.id, b.id, c.id]);
});

test('TC-F14-143 with no agent configured the cron sends nothing and answers 200; a refused connection is one failed user, not a failed run', async () => {
  await person([telegram], { notify: 'daily' });
  env.AGENT_URL = undefined;
  expect((await cron()).body).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
  expect(stub.calls).toHaveLength(0);

  env.AGENT_URL = 'http://127.0.0.1:9'; // a port nothing listens on
  const res = await cron();
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ sent: 0, failed: 1 });
  expect(await Notice.countDocuments()).toBe(0);
});

test('TC-F14-144 a quiet run writes and sends nothing, so a later busy run still sends the evening digest', async () => {
  const user = await person([telegram], { notify: 'daily' });
  stub.handler = () => turnAnswer({ text: '', facts: [] }); // something was logged today but there is nothing to say
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 0, stored: 0, skipped: 1, failed: 0 });
  expect(await Notice.countDocuments()).toBe(0);
  expect(sent).toHaveLength(0);

  stub.handler = () => turnAnswer({ text: DIGEST }); // the evening's spending was logged after that run
  expect((await cron()).body).toMatchObject({ sent: 1 });
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]);
  expect(new Set(turns().map((t) => t.requestId)).size).toBe(2); // a fixed id would have been refused as DUPLICATE the second time
});

// ---- Zalo: the text waits for the user's next reply ----

test('TC-F14-145 a Zalo-only user gets no message from the cron; the digest waits on its row and goes out once with the next reply', async () => {
  const user = await person([zalo], { notify: 'daily' });
  expect((await cron()).body).toEqual({ users: 1, sent: 0, pending: 1, stored: 0, skipped: 0, failed: 0 });
  expect(sent).toHaveLength(0);
  expect(turns()[0]).toMatchObject({ channel: 'zalo', threadKey: user.chat.zalo });
  expect((await notices()).map((r) => [r.text, r.pending])).toEqual([[DIGEST, true]]);
  expect(await zaloSent()).toBe(0);

  const [first] = await say(zalo, '/today', user.chat.zalo);
  expect(textOf(first)).toMatch(/^📅 Hôm nay/);
  expect(textOf(first).endsWith(`\n\n${DIGEST}`)).toBe(true); // the reply, a blank line, the digest: one message
  expect(await zaloSent()).toBe(1); // counted once, as the one message it is
  expect((await notices()).map((r) => [r.text, r.pending])).toEqual([[DIGEST, false]]); // the text stays for the web (T55)

  const [second] = await say(zalo, '/today', user.chat.zalo);
  expect(textOf(second)).not.toContain('Bản tin tối');
  expect(await Notice.countDocuments({ pending: true })).toBe(0);
});

test('TC-F14-145 Zalo ride-along follows the proactive guard: at 1,999 messages it goes out, at 2,000 it stays pending, and it goes out once the count allows', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await cron();

  await setZaloSent(2000);
  expect((await say(zalo, '/today', user.chat.zalo)).map(textOf).every((t) => !t.includes('Bản tin tối'))).toBe(true); // an `other` reply still goes out
  expect(await Notice.countDocuments({ pending: true })).toBe(1);
  expect(await zaloSent()).toBe(2001);

  await setZaloSent(1999);
  const [reply] = await say(zalo, '/today', user.chat.zalo);
  expect(textOf(reply).endsWith(DIGEST)).toBe(true);
  expect(await Notice.countDocuments({ pending: true })).toBe(0);
  expect(await zaloSent()).toBe(2000);
});

test('TC-F14-145 several pending notices ride one per reply, oldest first; the reply of a user who has none, or another user\'s notice, never carries one', async () => {
  const a = await person([zalo], { notify: 'daily' });
  const b = await person([zalo], { notify: 'daily' });
  stub.handler = (body) => turnAnswer({ text: body.userId === a.id ? 'Bản tin của A' : 'Bản tin của B' });
  await cron();
  vi.setSystemTime(new Date(NOW.getTime() + 24 * 3600_000));
  stub.handler = (body) => turnAnswer({ text: body.userId === a.id ? 'Bản tin hôm sau của A' : 'Bản tin hôm sau của B' });
  await cron();

  expect(textOf((await say(zalo, '/today', a.chat.zalo))[0]).endsWith('Bản tin của A')).toBe(true);
  expect(textOf((await say(zalo, '/today', a.chat.zalo))[0]).endsWith('Bản tin hôm sau của A')).toBe(true);
  expect(textOf((await say(zalo, '/today', a.chat.zalo))[0])).not.toContain('Bản tin');
  expect(textOf((await say(zalo, '/today', b.chat.zalo))[0]).endsWith('Bản tin của B')).toBe(true); // B's own, untouched by A's replies
});

test('TC-F14-145 a Zalo user who also has Telegram gets Telegram only: nothing waits for the Zalo reply', async () => {
  const user = await person([zalo, telegram], { notify: 'daily' });
  await cron();
  expect(messagesTo('telegram', user.chat.telegram).map(textOf)).toEqual([DIGEST]);
  const [reply] = await say(zalo, '/today', user.chat.zalo);
  expect(textOf(reply)).not.toContain('Bản tin tối');
});

// ---- D22: nothing longer than 1,500 characters, cut at a line end ----

test('TC-F14-146 a long digest on Telegram is one message of at most 1,500 characters cut at a line end; the row keeps the whole text', async () => {
  const user = await person([telegram], { notify: 'daily' });
  expect(Array.from(LONG).length).toBeGreaterThan(1500);
  stub.handler = () => turnAnswer({ text: LONG });
  await cron();

  const [message] = messagesTo('telegram', user.chat.telegram);
  expect(textOf(message)).toBe(wholeLines(LONG, 1500));
  expect(Array.from(textOf(message)).length).toBeLessThanOrEqual(1500);
  expect(LONG.startsWith(`${textOf(message)}\n`)).toBe(true); // the next line of the digest begins where the cut is: no line is cut in half
  expect((await notices())[0].text).toBe(LONG);
});

test('TC-F14-146 a long digest on Zalo, alone, rides a short reply: the message stays within 1,500 characters and is cut at a line end', async () => {
  const user = await person([zalo], { notify: 'daily' });
  stub.handler = () => turnAnswer({ text: LONG });
  await cron();

  const [reply] = await say(zalo, '/today', user.chat.zalo);
  const [head, ...rest] = textOf(reply).split('\n\n');
  expect(head).toMatch(/^📅 Hôm nay/);
  const carried = rest.join('\n\n');
  expect(Array.from(textOf(reply)).length).toBeLessThanOrEqual(1500);
  expect(carried).toBe(wholeLines(LONG, 1500 - Array.from(head).length - 2));
  expect(LONG.startsWith(`${carried}\n`)).toBe(true);
  expect(await Notice.countDocuments({ pending: true })).toBe(0); // what was cut is not kept for later
});

test('TC-F14-146 after a long Zalo reply the digest takes the room that is left; with no room for its first line it stays pending and goes out once with a later reply', async () => {
  const user = await person([zalo], { notify: 'daily' });
  stub.handler = () => turnAnswer({ text: DIGEST });
  await cron();

  // A reply of 1,490 characters leaves 8 for the digest: not even its first line.
  const answer = 'a'.repeat(1488) + '\n.';
  stub.handler = () => turnAnswer({ text: answer, sources: [] });
  const [long] = await say(zalo, 'tháng này tiêu bao nhiêu', user.chat.zalo);
  expect(textOf(long)).toBe(answer);
  expect(await Notice.countDocuments({ pending: true })).toBe(1);

  // A reply that leaves room for the digest's first two lines only.
  const first = DIGEST.split('\n')[0];
  const room = Array.from(`${first}\n${DIGEST.split('\n')[1]}`).length + 3;
  const filler = `${'b'.repeat(1500 - room - 2 - 1)}.`;
  stub.handler = () => turnAnswer({ text: filler, sources: [] });
  const [partly] = await say(zalo, 'tuần này tiêu bao nhiêu', user.chat.zalo);
  expect(textOf(partly)).toBe(`${filler}\n\n${DIGEST.split('\n').slice(0, 2).join('\n')}`);
  expect(Array.from(textOf(partly)).length).toBeLessThanOrEqual(1500);
  expect(await Notice.countDocuments({ pending: true })).toBe(0);

  // Once more, with a later short reply: a notice that stayed pending goes out then, once.
  await Notice.updateMany({}, { pending: true });
  stub.handler = () => turnAnswer({ text: answer, sources: [] });
  expect(textOf((await say(zalo, 'tháng trước tiêu bao nhiêu', user.chat.zalo))[0])).toBe(answer);
  expect(await Notice.countDocuments({ pending: true })).toBe(1);
  expect(textOf((await say(zalo, '/today', user.chat.zalo))[0]).endsWith(DIGEST)).toBe(true);
  expect(textOf((await say(zalo, '/today', user.chat.zalo))[0])).not.toContain('Bản tin tối');
});

test('TC-F14-146 a Zalo reply that fails to send does not lose the digest it carried', async () => {
  const user = await person([zalo], { notify: 'daily' });
  await cron();
  outbound.use(http.post('https://bot-api.zaloplatforms.com/:bot/sendMessage', () => HttpResponse.json({ ok: false, error_code: 500, description: 'boom' })));
  errorLog.mockImplementation(() => {}); // the webhook logs the failed update
  await say(zalo, '/today', user.chat.zalo);
  expect(await Notice.countDocuments({ pending: true })).toBe(1);
  errorLog.mockClear();
  expect(await zaloSent()).toBe(0); // Zalo refused it, so nothing was counted
});

// ---- notify: the API and /nhac ----

test('TC-F14-147 PATCH /users/me saves notify off, daily or weekly (default off) and refuses anything else', async () => {
  const account = await registerUser();
  const patch = (body) => request(app).patch('/api/users/me').set('Authorization', `Bearer ${account.accessToken}`).send(body);
  const me = () => request(app).get('/api/auth/me').set('Authorization', `Bearer ${account.accessToken}`);

  expect(account.user.notify).toBe('off');
  expect((await me()).body.user.notify).toBe('off');
  for (const notify of ['daily', 'weekly', 'off']) {
    const res = await patch({ notify });
    expect([notify, res.status, res.body.user.notify]).toEqual([notify, 200, notify]);
    expect((await User.findById(account.user.id)).notify).toBe(notify);
  }
  for (const bad of ['evening', '', 'DAILY', 1, null, ['daily']]) {
    const res = await patch({ notify: bad });
    expect([JSON.stringify(bad), res.status, res.body.error.code]).toEqual([JSON.stringify(bad), 400, 'VALIDATION_ERROR']);
  }
  expect((await User.findById(account.user.id)).notify).toBe('off');
  // It rides along with the other preferences, and the other fields stay as they were.
  expect((await patch({ notify: 'daily', language: 'en' })).body.user).toMatchObject({ notify: 'daily', language: 'en', name: account.user.name });
});

for (const p of [telegram, zalo]) {
  const how = p === telegram ? 'notifyHowTelegram' : 'notifyHowZalo';
  test(`TC-F14-147 ${p.name}: /nhac toi, tuan and tat set notify like the web does and say where it arrives; typed without case or accents; a wrong word changes nothing`, async () => {
    const user = await person([p]);
    const chat = user.chat[p.name];
    const notifyNow = async () => (await User.findById(user.id)).notify;

    expect((await say(p, '/nhac toi', chat)).map(textOf)).toEqual([[viText.notifyDaily, viText[how]].join('\n')]);
    expect(await notifyNow()).toBe('daily');
    expect((await say(p, '/Nhắc TUẦN', chat)).map(textOf)).toEqual([[viText.notifyWeekly, viText[how]].join('\n')]);
    expect(await notifyNow()).toBe('weekly');
    expect((await say(p, '/nhac tắt', chat)).map(textOf)).toEqual([viText.notifyOff]);
    expect(await notifyNow()).toBe('off');
    expect((await say(p, '/nhac tối', chat)).map(textOf)).toEqual([[viText.notifyDaily, viText[how]].join('\n')]);

    for (const bad of ['/nhac', '/nhac mai', '/nhac daily']) {
      expect([bad, (await say(p, bad, chat)).map(textOf)]).toEqual([bad, [viText.notifyUsage]]);
      expect(await notifyNow()).toBe('daily');
    }
    expect(viText.notifyUsage).toContain('/nhac toi');
    expect(viText.notifyUsage).toContain('/nhac tat');
    expect(await Transaction.countDocuments()).toBe(0); // a command is never money

    // An English user is answered in English, with the same command words.
    await User.updateOne({ _id: user.id }, { language: 'en' });
    expect((await say(p, '/nhac tuan', chat)).map(textOf)).toEqual([[enText.notifyWeekly, enText[how]].join('\n')]);
    expect(enText.notifyWeekly).not.toBe(viText.notifyWeekly);
  });
}

test('TC-F14-147 /help lists /nhac and /tongket in both languages; /nhac works the same when the agent is down and sends nothing to it', async () => {
  const user = await person([telegram]);
  for (const help of [viText.help, enText.help]) {
    expect(help).toContain('/nhac');
    expect(help).toContain('/tongket');
  }
  expect((await say(telegram, '/help', user.chat.telegram)).map(textOf)).toEqual([viText.help]);
  stub.down();
  await say(telegram, '/nhac toi', user.chat.telegram);
  expect((await User.findById(user.id)).notify).toBe('daily');
  expect(stub.calls).toHaveLength(0);
});

// ---- /tongket ----

test('TC-F14-148 /tongket sends the digest now: a chat turn that names the skill (a command, not a question), one message, and on Telegram the waiting drafts again', async () => {
  const user = await person([telegram], {}, { full: true });
  await say(telegram, 'phở 45k', user.chat.telegram);
  const draft = await Transaction.findOne({ status: 'draft' });
  sent.length = 0;
  stub.handler = () => turnAnswer({ text: DIGEST, card: { kind: 'drafts', ids: [String(draft._id)] } });

  const messages = await say(telegram, '/tongket', user.chat.telegram);
  expect(stub.calls).toHaveLength(1);
  expect(turns()[0]).toMatchObject({ trigger: 'chat', skill: 'ban_tin_toi', userId: user.id, channel: 'telegram', threadKey: user.chat.telegram, language: 'vi', allowLlm: false, today: DAY });
  expect(turns()[0].requestId).toMatch(new RegExp(`^telegram:${user.chat.telegram}:`));
  expect(messages.map(textOf)[0]).toBe(DIGEST);
  expect(messages).toHaveLength(2);
  expect(messages[1].body.reply_markup.inline_keyboard[0].map((b) => b.callback_data)).toEqual([`c:${draft._id}`, `x:${draft._id}`]);
  expect(await Notice.countDocuments()).toBe(0); // asked for in chat: it is a reply, not a notice
  expect(await Transaction.countDocuments({ status: 'draft' })).toBe(1); // a command saves nothing and drafts nothing

  // Typed in other ways, it is the same command; the arguments are ignored.
  for (const typed of ['/Tongket', '/TỔNGKẾT', '/tongket now']) {
    const before = stub.calls.length;
    await say(telegram, typed, user.chat.telegram);
    expect([typed, stub.calls.length - before, turns().at(-1).skill]).toEqual([typed, 1, 'ban_tin_toi']);
  }
});

test('TC-F14-148 /tongket on Zalo is one message with no drafts resent; a long digest is cut at a line end within 1,500 characters; a quiet day gets one line; with the agent down it gets the help text', async () => {
  const user = await person([zalo], {}, { full: true });
  await say(zalo, 'phở 45k', user.chat.zalo);
  const draft = await Transaction.findOne({ status: 'draft' });
  stub.handler = () => turnAnswer({ text: DIGEST, card: { kind: 'drafts', ids: [String(draft._id)] } });
  expect((await say(zalo, '/tongket', user.chat.zalo)).map(textOf)).toEqual([DIGEST]);

  stub.handler = () => turnAnswer({ text: LONG, sources: ['x'] });
  const [long] = await say(zalo, '/tongket', user.chat.zalo);
  expect(textOf(long)).toBe(wholeLines(LONG, 1500));
  expect(Array.from(textOf(long)).length).toBeLessThanOrEqual(1500);

  stub.handler = () => turnAnswer({ text: '' });
  expect((await say(zalo, '/tongket', user.chat.zalo)).map(textOf)).toEqual([viText.digestQuiet]);
  stub.down();
  expect((await say(zalo, '/tongket', user.chat.zalo)).map(textOf)).toEqual([viText.help]);
  env.AGENT_URL = undefined;
  const calls = stub.calls.length;
  expect((await say(zalo, '/tongket', user.chat.zalo)).map(textOf)).toEqual([viText.help]);
  expect(stub.calls).toHaveLength(calls);
  expect(enText.digestQuiet).not.toBe(viText.digestQuiet);
});

test('TC-F14-148 /tongket from Zalo at 2,850 messages goes unanswered like any other command, and from 2,400 it still goes through (a command, not a question)', async () => {
  const user = await person([zalo], {});
  await setZaloSent(2400);
  expect((await say(zalo, '/tongket', user.chat.zalo)).map(textOf)).toEqual([DIGEST]);
  await setZaloSent(2850);
  const calls = stub.calls.length;
  expect(await say(zalo, '/tongket', user.chat.zalo)).toEqual([]);
  expect(stub.calls).toHaveLength(calls);
});

// ---- the rest of the card: settings, deploy ----

test('TC-F14-149 CRON_SECRET is optional (unset, or empty as copied from .env.example), and the app boots without it', async () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  expect(parseEnv(base).CRON_SECRET).toBeUndefined();
  expect(parseEnv({ ...base, CRON_SECRET: '' }).CRON_SECRET).toBeUndefined();
  expect(parseEnv({ ...base, CRON_SECRET: 'b'.repeat(64) }).CRON_SECRET).toBe('b'.repeat(64));
  expect(parseEnv({ NODE_ENV: 'test' }).CRON_SECRET).toBe('test-cron-secret');
  expect(await readFile(new URL('../../.env.example', import.meta.url), 'utf8')).toMatch(/^CRON_SECRET=$/m);
});

test('TC-F14-149 vercel.json has the one daily cron: 0 13 * * * (20:00-20:59 in Vietnam) calling /api/cron/daily, next to the 300 s function limit', async () => {
  const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  expect(config.crons).toEqual([{ path: '/api/cron/daily', schedule: '0 13 * * *' }]);
  expect(config.functions['api/index.js'].maxDuration).toBe(300);
  expect(config.rewrites[0]).toEqual({ source: '/api/(.*)', destination: '/api' }); // the cron path reaches the Express function
});
