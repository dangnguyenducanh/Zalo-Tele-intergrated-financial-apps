import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { handleMessage } from '../src/bot/core.js';
import enText from '../src/bot/messages.en.js';
import viText from '../src/bot/messages.vi.js';
import { env } from '../src/config/env.js';
import { AppSetting } from '../src/models/AppSetting.js';
import { ChatLink } from '../src/models/ChatLink.js';
import { LinkCode } from '../src/models/LinkCode.js';
import { Transaction } from '../src/models/Transaction.js';
import { User } from '../src/models/User.js';
import { analyzeReceipt, receiptToDraft } from '../src/services/receipts.js';
import { vnParts } from '../src/utils/vnTime.js';
import recorded from './fixtures/kie-analyze.json' with { type: 'json' };
import telegramFixtures from './fixtures/telegram-updates.json' with { type: 'json' };
import { AGENT_SECRET, AGENT_URL, createAgentStub, receiptAnswer } from './helpers/agent-stub.js';
import { registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Receipts are read by the agent service (T72: POST /v1/receipt, the stub of helpers/agent-stub.js). KIE is mocked at a made-up host as well, to show
// that nothing calls it, and for the tests of its kept client. (The NODE_ENV=test default KIE_URL uses port 9, which fetch refuses outright.)
vi.hoisted(() => {
  process.env.KIE_URL = 'http://kie.test';
});
const KIE = 'http://kie.test/analyze';

// The webhook answers 200 first and hands the real work to waitUntil(). Collect that work so a test can wait for it.
const background = vi.hoisted(() => []);
vi.mock('@vercel/functions', async (importOriginal) => ({
  ...(await importOriginal()),
  waitUntil: (promise) => {
    background.push(promise);
  },
}));

// The receipt photo KIE read for the recorded answer in fixtures/kie-analyze.json.
const PHOTO = await readFile(new URL('./fixtures/receipts/mcocr_public_145014khrvg.jpg', import.meta.url));
const ZALO_PHOTO_URL = 'https://photo.zalo.example/receipt-42.jpg';
const TELEGRAM_FILE_PATH = 'photos/file_42.jpg';

// Every outbound call: Telegram Bot API methods, photo downloads, the agent's /v1/receipt and KIE /analyze, answered like the real services.
const stub = createAgentStub();
const telegramCalls = [];
const kieRequests = [];
const outbound = setupServer(
  http.post('https://api.telegram.org/:bot/:method', async ({ params, request }) => {
    const body = await request.json();
    telegramCalls.push({ method: params.method, body });
    if (params.method === 'getFile') return HttpResponse.json({ ok: true, result: { file_id: body.file_id, file_path: TELEGRAM_FILE_PATH } });
    return HttpResponse.json({ ok: true, result: { message_id: 1000 + telegramCalls.length } });
  }),
  http.get(`https://api.telegram.org/file/:bot/${TELEGRAM_FILE_PATH}`, () => new HttpResponse(PHOTO, { headers: { 'content-type': 'image/jpeg' } })),
  http.get(ZALO_PHOTO_URL, () => new HttpResponse(PHOTO, { headers: { 'content-type': 'image/jpeg' } })),
  http.post(KIE, async ({ request }) => {
    const image = (await request.formData()).get('image');
    kieRequests.push({ key: request.headers.get('x-kie-key'), type: image.type, bytes: Buffer.from(await image.arrayBuffer()) });
    return HttpResponse.json(recorded);
  }),
  stub.receiptRoute,
);

beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChatLink.init(), LinkCode.init(), Transaction.init()]); // unique indexes first
  // Supertest talks to the app on 127.0.0.1; any other unmocked host is a test bug.
  outbound.listen({
    onUnhandledFrame: ({ frame }) => {
      const { hostname } = new URL(frame.data.request.url);
      if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`unmocked request to ${hostname}`);
    },
  });
});
// A failed bot update is only logged (the platform already has its 200), so a logged error fails the test.
let errorLog;
beforeEach(() => {
  errorLog = vi.spyOn(console, 'error');
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // "[agent] receipt failed: …", the one line when the agent does not answer
});
afterEach(async () => {
  expect(errorLog).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  outbound.resetHandlers();
  stub.reset();
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  telegramCalls.length = 0;
  kieRequests.length = 0;
  zaloSent.length = 0;
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(async () => {
  outbound.close();
  await stopTestDb();
  delete process.env.KIE_URL;
});

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const api = (accessToken) => ({
  get: (path) => request(app).get(`/api${path}`).set('Authorization', `Bearer ${accessToken}`),
  post: (path) => request(app).post(`/api${path}`).set('Authorization', `Bearer ${accessToken}`),
});
const upload = (accessToken, bytes, filename, contentType) =>
  api(accessToken).post('/receipts').attach('image', bytes, { filename, contentType });

// AbortSignal.timeout runs on Node's internal timers, which fake timers don't reach, so it is rebuilt on setTimeout.
const fakeTimeout = () =>
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation timed out', 'TimeoutError')), ms);
    return controller.signal;
  });

// A registered user and the id of their "Ăn uống" category (the receipt's "bánh mì" item matches its keywords).
async function newUser() {
  const { accessToken, user } = await registerUser();
  const { body: categories } = await api(accessToken).get('/categories');
  return { accessToken, user, food: categories.find((c) => c.names?.vi === 'Ăn uống').id };
}

// --- Zalo ---------------------------------------------------------------------------------------------------
// Zalo sends a photo as event "message.image.received" with message.photo_url (docs/04 §4.6). The Zalo adapter
// (server/src/bot/zalo.js, task T12) maps that event to the bot core; this stand-in does the same mapping and
// downloads the photo_url, so the core's photo path is tested the way Zalo will drive it.
const zaloSent = [];
const zalo = {
  platform: 'zalo',
  sendText: async (chatId, text) => zaloSent.push(text),
  sendDraft: async (chatId, draft) => zaloSent.push(draft.text),
  downloadPhoto: async (url) => Buffer.from(await (await fetch(url)).arrayBuffer()),
};
let zaloMessageId = 0;
function zaloEvent(eventName, fields) {
  zaloMessageId += 1;
  const message = {
    from: { id: 'f1a2b3c4d5e6', display_name: 'Anh Nguyen', is_bot: false },
    chat: { id: 'f1a2b3c4d5e6', chat_type: 'PRIVATE' },
    message_id: `zmsg${zaloMessageId}`,
    date: 1763620200000,
    ...fields,
  };
  return handleMessage(zalo, {
    platformUserId: message.from.id,
    chatId: message.chat.id,
    messageId: message.message_id,
    displayName: message.from.display_name,
    text: message.text ?? '',
    photo: eventName === 'message.image.received' ? message.photo_url : undefined,
  });
}
const zaloText = (text) => zaloEvent('message.text.received', { text });
const zaloPhoto = () => zaloEvent('message.image.received', { photo_url: ZALO_PHOTO_URL });

async function linkedZaloUser() {
  const owner = await newUser();
  const { body } = await api(owner.accessToken).post('/chat-links/code');
  await zaloText(`/link ${body.code}`);
  zaloSent.length = 0;
  return owner;
}

// --- Telegram -----------------------------------------------------------------------------------------------
const CHAT = telegramFixtures.text.message.chat.id;
let telegramMessageId = 500;
function telegramMessage(fields) {
  const update = structuredClone(telegramFixtures.text);
  telegramMessageId += 1;
  update.update_id += telegramMessageId;
  delete update.message.text;
  Object.assign(update.message, { message_id: telegramMessageId, ...fields });
  return update;
}
// A photo as Telegram sends it: the same image in several sizes, the largest last.
const photoUpdate = () =>
  telegramMessage({
    photo: [
      { file_id: 'AgACAgUAAxkBAAIBsmall', file_unique_id: 'AQADs', file_size: 1342, width: 67, height: 90 },
      { file_id: 'AgACAgUAAxkBAAIBmedium', file_unique_id: 'AQADm', file_size: 18810, width: 240, height: 320 },
      { file_id: 'AgACAgUAAxkBAAIBlarge', file_unique_id: 'AQADl', file_size: 92311, width: 960, height: 1280 },
    ],
  });
async function deliver(update) {
  const res = await request(app).post('/api/webhooks/telegram').set('X-Telegram-Bot-Api-Secret-Token', 'test-telegram-secret').send(update);
  await Promise.all(background.splice(0));
  return res;
}

test('TC-F8-08 a Zalo photo is read into a receipt draft: amount = the total, line items saved, no base64 stored', async () => {
  const { user, food } = await linkedZaloUser();
  await zaloPhoto();

  // "Reading receipt…" first, then the agent gets the downloaded photo with the shared secret (T72: the one reader, never KIE).
  expect(zaloSent[0]).toBe(viText.readingReceipt);
  expect(stub.receiptCalls).toHaveLength(1);
  expect(stub.receiptCalls[0]).toMatchObject({
    authorization: `Bearer ${AGENT_SECRET}`,
    body: { userId: user.id, mime: 'image/jpeg', platform: 'zalo', fileRef: ZALO_PHOTO_URL, allowLlm: true },
  });
  expect(Buffer.from(stub.receiptCalls[0].body.image, 'base64').equals(PHOTO)).toBe(true);
  expect(kieRequests).toHaveLength(0);

  const drafts = await Transaction.find().lean();
  expect(drafts).toHaveLength(1);
  const [draft] = drafts;
  expect(draft).toMatchObject({
    userId: oid(user.id),
    walletId: oid(user.defaultWalletId),
    categoryId: oid(food), // "bánh mì bò kd NT" matches the keyword "banh mi"
    type: 'expense',
    amount: 116000, // the agent's total
    note: 'HÓA ĐON BÁN HANG', // its merchant
    status: 'draft',
    source: 'zalo',
    chatRef: { platform: 'zalo', chatId: 'f1a2b3c4d5e6', messageId: `zmsg${zaloMessageId}:1` },
  });
  expect(vnParts(draft.occurredAt)).toEqual({ year: 2020, month: 8, day: 13 }); // its date "13/08/2020"

  // Exactly these receipt fields are stored: the photo is never kept (no base64, no boxes or text).
  expect(draft.receipt).toEqual({
    merchant: 'HÓA ĐON BÁN HANG',
    date: '13/08/2020',
    total: 116000,
    items: recorded.line_items.map((item) => ({ name: item.name, quantity: item.quantity, unitPrice: item.unit_price, amount: item.amount })),
    reconciled: true,
    kieMs: 7466, // the agent's ms: how long the reader took
    fileRef: ZALO_PHOTO_URL,
  });
  expect(draft.receipt.items[0]).toEqual({ name: 'mì omachi 102 bò nu dua ch N0', quantity: 1, unitPrice: 10000, amount: 10000 });
  expect(JSON.stringify(draft)).not.toContain(PHOTO.toString('base64').slice(0, 40));

  // The draft reply: merchant · total · category, the line count and that the items add up.
  expect(zaloSent).toHaveLength(2);
  expect(zaloSent[1]).toContain('116.000');
  expect(zaloSent[1]).toContain('Ăn uống');
  expect(zaloSent[1]).toContain('HÓA ĐON BÁN HANG');
  expect(zaloSent[1]).toContain(viText.receiptItems({ count: 6, reconciled: true }));

  // It is the chat's pending draft, so Zalo's "ok" saves it.
  await zaloText('ok');
  expect(zaloSent.at(-1)).toContain('✅ Đã lưu');
  expect((await Transaction.findById(draft._id)).status).toBe('confirmed');
});

test('TC-F14-51 a receipt draft is split like any draft: photo → "chia 3" → the total ÷ 3 rounded up to 1.000 ₫, the receipt data kept', async () => {
  await linkedZaloUser();
  await zaloPhoto();
  const [draft] = await Transaction.find().lean();
  expect(draft.amount).toBe(116_000);

  await zaloText('chia 3');
  expect(zaloSent.at(-1)).toMatch(/39\.000.*HÓA ĐON BÁN HANG \(116\.000 ₫ ÷ 3\)/); // 38.667 rounds up
  const [split] = await Transaction.find().lean();
  expect(split).toMatchObject({ _id: draft._id, amount: 39_000, note: 'HÓA ĐON BÁN HANG (116.000 ₫ ÷ 3)', status: 'draft' });
  expect(split.receipt).toEqual(draft.receipt); // the reading of the receipt is untouched: its total is still 116.000

  await zaloText('ok');
  expect((await Transaction.findById(draft._id)).status).toBe('confirmed');
});

test('TC-F14-55 a receipt draft far above the category\'s usual amount carries the check line after the item line', async () => {
  const { user, food } = await linkedZaloUser();
  await Transaction.insertMany(
    [10_000, 10_000, 10_000, 10_000, 10_000].map((amount) => ({
      userId: user.id, walletId: user.defaultWalletId, categoryId: food, type: 'expense', amount, occurredAt: new Date(Date.now() - 24 * 60 * 60 * 1000), status: 'confirmed',
    })),
  );
  await zaloPhoto();

  const lines = zaloSent.at(-1).split('\n');
  expect(lines[0]).toMatch(/^📝 Chi 116\.000\s₫/);
  expect(lines[1]).toBe(viText.receiptItems({ count: 6, reconciled: true }));
  expect(lines[2]).toMatch(/gấp 11 lần.*Ăn uống.*10\.000/); // 116.000 ÷ 10.000, rounded down
  expect(lines).toHaveLength(3); // nothing after it: this stand-in adapter adds no reply hint
});

test('TC-F8-08 a Telegram photo goes through getFile and the agent to a draft with ✅/❌ buttons, once even if delivered twice', async () => {
  const owner = await newUser();
  const { body } = await api(owner.accessToken).post('/chat-links/code');
  await deliver(telegramMessage({ text: `/start ${body.code}` }));
  telegramCalls.length = 0;

  const update = photoUpdate();
  expect((await deliver(update)).status).toBe(200);
  expect((await deliver(update)).status).toBe(200); // Telegram delivers it again

  // The largest size is downloaded, read once, and becomes one draft.
  expect(telegramCalls.find((c) => c.method === 'getFile').body).toEqual({ file_id: 'AgACAgUAAxkBAAIBlarge' });
  expect(stub.receiptCalls).toHaveLength(1);
  expect(stub.receiptCalls[0].body).toMatchObject({ platform: 'telegram', fileRef: 'AgACAgUAAxkBAAIBlarge' });
  const [draft] = await Transaction.find().lean();
  expect(await Transaction.countDocuments()).toBe(1);
  expect(draft).toMatchObject({ amount: 116000, categoryId: oid(owner.food), status: 'draft', source: 'telegram' });
  expect(draft.chatRef).toEqual({ platform: 'telegram', chatId: String(CHAT), messageId: `${update.message.message_id}:1` });
  expect(draft.receipt.fileRef).toBe('AgACAgUAAxkBAAIBlarge');

  const sent = telegramCalls.filter((c) => c.method === 'sendMessage');
  expect(sent.map((c) => c.body.text)).toEqual([viText.readingReceipt, expect.stringContaining('116.000')]);
  const id = String(draft._id);
  expect(sent[1].body.reply_markup.inline_keyboard[0].map((b) => b.callback_data)).toEqual([`c:${id}`, `x:${id}`]);
});

test('TC-F8-09 the reader down, or no total on the photo: the chat is asked to type the amount and no draft is made', async () => {
  await linkedZaloUser();
  stub.receiptDown();
  await zaloPhoto();
  stub.receiptHandler = () => ({ error: 'NO_TOTAL' });
  await zaloPhoto();

  expect(zaloSent).toEqual([viText.readingReceipt, viText.receiptUnavailable, viText.readingReceipt, viText.receiptUnreadable]);
  expect(viText.receiptUnavailable).toContain('Hãy gõ số tiền');
  expect(await Transaction.countDocuments()).toBe(0);
});

test('TC-F8-09 the kept KIE client still gives up at 120 s as KIE_TIMEOUT (it is no longer called by a photo, T72)', async () => {
  let reachedKie;
  const atKie = new Promise((resolve) => {
    reachedKie = resolve;
  });
  outbound.use(
    http.post(KIE, async () => {
      reachedKie();
      await delay(130_000);
      return HttpResponse.json(recorded);
    }),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timeout = fakeTimeout();

  let outcome = 'waiting';
  const reading = analyzeReceipt(PHOTO, 'image/jpeg').then(
    () => (outcome = 'answered'),
    (err) => (outcome = err.code),
  );
  await atKie;
  await vi.advanceTimersByTimeAsync(119_000);
  expect(outcome).toBe('waiting'); // still waiting at 119 s
  await vi.advanceTimersByTimeAsync(11_000);
  await reading;

  expect(timeout).toHaveBeenCalledWith(120_000);
  expect(outcome).toBe('KIE_TIMEOUT');
});

test('TC-F10-02 POST /api/receipts answers 415 for a PDF and 413 for a 6 MB image, without calling the reader', async () => {
  const { accessToken } = await newUser();
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

  const asPdf = await upload(accessToken, pdf, 'receipt.pdf', 'application/pdf');
  expect(asPdf.status).toBe(415);
  expect(asPdf.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  // Renaming it does not help: the file's first bytes decide.
  expect((await upload(accessToken, pdf, 'receipt.jpg', 'image/jpeg')).status).toBe(415);

  const big = await upload(accessToken, Buffer.concat([PHOTO, Buffer.alloc(6 * 1024 * 1024)]), 'big.jpg', 'image/jpeg');
  expect(big.status).toBe(413);
  expect(big.body.error.code).toBe('PAYLOAD_TOO_LARGE');

  expect(stub.receiptCalls).toHaveLength(0);
  expect(kieRequests).toHaveLength(0);
  expect(await Transaction.countDocuments()).toBe(0);
});

test('TC-F10-04 POST /api/receipts turns a photo into a receipt draft', async () => {
  const { accessToken, user, food } = await newUser();
  expect((await request(app).post('/api/receipts').attach('image', PHOTO, 'r.jpg')).status).toBe(401);
  const missing = await api(accessToken).post('/receipts').field('note', 'no image');
  expect(missing.status).toBe(400);
  expect(missing.body.error.details).toEqual([{ path: 'image', issue: 'required' }]);

  const res = await upload(accessToken, PHOTO, 'receipt.jpg', 'image/jpeg');
  expect(res.status).toBe(201);
  expect(res.body.transaction).toMatchObject({
    type: 'expense',
    amount: 116000,
    walletId: user.defaultWalletId,
    categoryId: food,
    note: 'HÓA ĐON BÁN HANG',
    status: 'draft',
    source: 'receipt',
    receipt: { total: 116000, reconciled: true, date: '13/08/2020' },
  });
  expect(res.body.transaction.receipt.items).toHaveLength(6);
  expect(res.body.transaction.chatRef).toBeUndefined();
  expect(stub.receiptCalls).toMatchObject([{ authorization: `Bearer ${AGENT_SECRET}`, body: { userId: user.id, mime: 'image/jpeg', platform: 'web', allowLlm: true } }]);
  expect(Buffer.from(stub.receiptCalls[0].body.image, 'base64').equals(PHOTO)).toBe(true);
  expect(stub.receiptCalls[0].body.fileRef.length).toBeGreaterThanOrEqual(1); // a web upload has no file reference of its own: the agent still needs one
  expect(await Transaction.countDocuments()).toBe(1);
});

test('TC-F10-04 the kept KIE client maps KIE failures to 502 KIE_UNAVAILABLE, 504 KIE_TIMEOUT and 422 RECEIPT_UNREADABLE (a photo no longer calls it, T72)', async () => {
  const photo = () => analyzeReceipt(PHOTO, 'image/jpeg');
  const failures = [
    [() => HttpResponse.error(), 502, 'KIE_UNAVAILABLE'], // tunnel down
    [() => HttpResponse.json({ detail: 'Missing or invalid X-KIE-Key header.' }, { status: 401 }), 502, 'KIE_UNAVAILABLE'],
    [() => HttpResponse.json({ detail: 'The uploaded file is not a valid image.' }, { status: 400 }), 422, 'RECEIPT_UNREADABLE'],
  ];
  for (const [answer, status, code] of failures) {
    outbound.use(http.post(KIE, answer));
    await expect(photo()).rejects.toMatchObject({ status, code });
  }
  outbound.use(http.post(KIE, () => HttpResponse.json({ ...recorded, fields: { ...recorded.fields, total: '' } })));
  const blank = await photo();
  expect(() => receiptToDraft(blank, { categories: [] })).toThrow(/No total could be read/); // a blank total: RECEIPT_UNREADABLE
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('The operation timed out', 'TimeoutError')));
  await expect(photo()).rejects.toMatchObject({ status: 504, code: 'KIE_TIMEOUT' });
});

// ---- T72: Qwen always (decision D29 is replaced by the student's choice of 2026-11-30): the agent reads every photo, KIE is not a fallback ----

test('TC-F14-283 every photo is read by the agent with allowLlm true whatever the assistant switches say, and KIE is never called although KIE_URL is set', async () => {
  // The environment ceiling is off (the test default), the admin's switch is off, and the user's own "Trợ lý" switch is off.
  expect(env.ASSISTANT_ENABLED).toBe(false);
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled: false }, { upsert: true });
  const owner = await newUser();
  await User.updateOne({ _id: owner.user.id }, { assistantOn: false });

  expect((await upload(owner.accessToken, PHOTO, 'receipt.jpg', 'image/jpeg')).status).toBe(201); // the web
  const { body } = await api(owner.accessToken).post('/chat-links/code');
  await deliver(telegramMessage({ text: `/start ${body.code}` }));
  await deliver(photoUpdate()); // Telegram
  await zaloText(`/link ${(await api(owner.accessToken).post('/chat-links/code')).body.code}`);
  await zaloPhoto(); // Zalo

  expect(stub.receiptCalls.map((call) => [call.body.platform, call.body.allowLlm])).toEqual([['web', true], ['telegram', true], ['zalo', true]]);
  expect(await Transaction.countDocuments({ status: 'draft', amount: 116_000 })).toBe(3);
  expect(kieRequests).toHaveLength(0);
});

test('TC-F14-284 an agent that does not answer in 60 s: still waiting at 59 s, then the chat is asked to type the amount and no draft is made', async () => {
  await linkedZaloUser();
  let reached;
  const atAgent = new Promise((resolve) => {
    reached = resolve;
  });
  stub.receiptHandler = async () => {
    reached();
    await delay(130_000);
    return receiptAnswer();
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timeout = fakeTimeout();

  const reading = zaloPhoto();
  await atAgent;
  await vi.advanceTimersByTimeAsync(59_000);
  expect(zaloSent).toEqual([viText.readingReceipt]); // still waiting at 59 s
  await vi.advanceTimersByTimeAsync(2_000);
  await reading;

  expect(timeout).toHaveBeenCalledWith(60_000);
  expect(zaloSent).toEqual([viText.readingReceipt, viText.receiptUnavailable]);
  vi.useRealTimers();
  expect(await Transaction.countDocuments()).toBe(0);
  expect(kieRequests).toHaveLength(0); // no KIE fallback
});

test('TC-F14-285 the agent down, busy, refusing the connection or not configured: the web answers 503 with the agent code and the chat is asked to type the amount; no draft, no KIE', async () => {
  const owner = await linkedZaloUser();
  errorLog.mockImplementation(() => {}); // 5xx answers are logged with their request id; counted below
  const failures = [
    ['down', () => stub.receiptDown(), 'AGENT_UNAVAILABLE'],
    ['busy', () => stub.receiptBusy(), 'AGENT_BUSY'],
    ['refused', () => (stub.receiptHandler = () => HttpResponse.error()), 'AGENT_UNAVAILABLE'],
    ['not configured', () => delete env.AGENT_SECRET, 'FEATURE_NOT_CONFIGURED'],
  ];
  for (const [name, breakIt, code] of failures) {
    stub.reset();
    env.AGENT_SECRET = AGENT_SECRET;
    breakIt();

    const web = await upload(owner.accessToken, PHOTO, 'receipt.jpg', 'image/jpeg');
    expect([web.status, web.body.error.code], name).toEqual([503, code]);
    zaloSent.length = 0;
    await zaloPhoto();
    expect(zaloSent, name).toEqual([viText.readingReceipt, viText.receiptUnavailable]);
  }

  expect(errorLog).toHaveBeenCalledTimes(4); // the four 503s of the web; the chat answers the user and logs nothing
  errorLog.mockClear();
  expect(kieRequests).toHaveLength(0);
  expect(await Transaction.countDocuments()).toBe(0);
});

test('TC-F14-286 no total, an unreadable photo or a total that is not money is RECEIPT_UNREADABLE (422) with no fallback; the daily cap (429) passes through with its own chat line', async () => {
  const owner = await linkedZaloUser();
  const unreadable = [
    { error: 'NO_TOTAL' },
    { error: 'UNREADABLE' },
    receiptAnswer({ total: 0 }),
    receiptAnswer({ total: -5_000 }),
    receiptAnswer({ total: 12_500.5 }),
    receiptAnswer({ total: '116000' }),
    receiptAnswer({ total: 10 ** 13 + 1 }),
    receiptAnswer({ total: null }),
  ];
  for (const [i, answer] of unreadable.entries()) {
    stub.receiptHandler = () => answer;
    const web = await upload(owner.accessToken, PHOTO, 'receipt.jpg', 'image/jpeg');
    expect([web.status, web.body.error.code], `answer ${i}`).toEqual([422, 'RECEIPT_UNREADABLE']);
    zaloSent.length = 0;
    await zaloPhoto();
    expect(zaloSent, `answer ${i}`).toEqual([viText.readingReceipt, viText.receiptUnreadable]);
  }

  stub.receiptHandler = () => HttpResponse.json({ error: { code: 'RATE_LIMITED', message: 'Too many receipts today, try again tomorrow' } }, { status: 429 });
  const capped = await upload(owner.accessToken, PHOTO, 'receipt.jpg', 'image/jpeg');
  expect([capped.status, capped.body.error.code]).toEqual([429, 'RATE_LIMITED']);
  zaloSent.length = 0;
  await zaloPhoto();
  expect(zaloSent).toEqual([viText.readingReceipt, viText.receiptCapReached]);
  expect(viText.receiptCapReached).toContain('Hãy gõ số tiền');
  expect(enText.receiptCapReached).toContain('type the amount');

  expect(kieRequests).toHaveLength(0);
  expect(await Transaction.countDocuments()).toBe(0);
});

test('TC-F14-287 the draft from the agent\'s read: the merchant trimmed as note and keyword, the items as read, a blank date is now, the read time kept; no keyword goes to Khác', async () => {
  const { accessToken, food } = await newUser();
  const phin = { name: 'Phin sữa đá', quantity: 2, unitPrice: 29_000, amount: 58_000 };
  stub.receiptHandler = () => receiptAnswer({ merchant: '  Highlands Coffee ', date: '', items: [phin], reconciliation: { isConsistent: false }, total: 61_500, ms: 1234.6 });

  const before = Date.now();
  const coffee = (await upload(accessToken, PHOTO, 'receipt.jpg', 'image/jpeg')).body.transaction;
  expect(coffee).toMatchObject({
    amount: 61_500, // the agent's total is final: never re-read from the items
    note: 'Highlands Coffee',
    categoryId: food,
    receipt: { merchant: 'Highlands Coffee', total: 61_500, items: [phin], reconciled: false, kieMs: 1235 },
  });
  expect(new Date(coffee.occurredAt).getTime()).toBeGreaterThanOrEqual(before - 1_000); // no printed date: now

  stub.receiptHandler = () => receiptAnswer({ merchant: 'Công ty ABC', date: '07/11/2026', items: [], reconciliation: { isConsistent: false }, total: 1_000_000, ms: 90 });
  const other = (await upload(accessToken, PHOTO, 'receipt.jpg', 'image/jpeg')).body.transaction;
  const { body: categories } = await api(accessToken).get('/categories');
  expect(categories.find((c) => c.id === other.categoryId).isFallback).toBe(true);
  expect(vnParts(new Date(other.occurredAt))).toEqual({ year: 2026, month: 11, day: 7 });
  expect(other.receipt).toMatchObject({ items: [], reconciled: false, kieMs: 90 });
});
