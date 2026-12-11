import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { HttpResponse } from 'msw';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { Budget } from '../src/models/Budget.js';
import { Category } from '../src/models/Category.js';
import { PendingAction } from '../src/models/PendingAction.js';
import { Transaction } from '../src/models/Transaction.js';
import { TurnTrace } from '../src/models/TurnTrace.js';
import { User } from '../src/models/User.js';
import { Wallet } from '../src/models/Wallet.js';
import { readReceipt, turn } from '../src/services/agent.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Admin monitoring, part 1 (docs/02 §2.13.1 and §2.13.3, docs/04 §4.4 "Admin monitoring" and §4.11 "Express stub trace", docs/07 §7.11.2 TC-F16-15 to 18, 70, 69):
// a call that got no answer from the agent leaves a stub trace, and /api/admin/traces reads the traces, for admins only.
const stub = createAgentStub();
const USER = '65f0c0ffee0c0ffee0c0ffee';
const PHOTO = await readFile(new URL('./fixtures/receipts/mcocr_public_145014khrvg.jpg', import.meta.url));
const ask = (extra = {}) => ({ userId: USER, channel: 'web', threadKey: 'web', requestId: 'req-1', text: 'tháng này ăn uống hết bao nhiêu', language: 'vi', ...extra });
const read = (extra = {}) => readReceipt({ userId: USER, image: PHOTO, mime: 'image/jpeg', platform: 'telegram', fileRef: 'AgACAgUAAxkBAAIBlarge', ...extra });

beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), Wallet.init(), Category.init(), Transaction.init(), Budget.init()]);
  stub.listen();
});
beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(async () => {
  stub.reset();
  vi.restoreAllMocks();
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(async () => {
  stub.close();
  await stopTestDb();
});

const rows = () => TurnTrace.find().sort({ _id: 1 }).lean();
const error = (status, code) => HttpResponse.json({ error: { code, message: code } }, { status });

describe('TC-F16-15 a call that got no answer from the agent leaves a stub trace', () => {
  const failures = [
    ['a refused connection', () => HttpResponse.error(), 'TypeError'],
    ['a 502 page from the tunnel', () => new HttpResponse('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }), 'status 502'],
    ['a 200 that is not JSON', () => new HttpResponse('not json', { status: 200, headers: { 'content-type': 'text/plain' } }), 'status 200'],
    ['a 401 (a wrong AGENT_SECRET: the agent refuses before handling)', () => error(401, 'UNAUTHENTICATED'), 'status 401'],
    ['a 422 (a body the agent refuses before handling)', () => error(422, 'VALIDATION_ERROR'), 'status 422'],
  ];

  test.each(failures)('TC-F16-15 a turn that gets %s: one stub AGENT_UNAVAILABLE with the class or status as reason, requestId set, no turnId, route, skill, retrieval and model null', async (_name, answer, reason) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub.handler = answer;

    await expect(turn(ask({ text: 'momo còn bao nhiêu', requestId: 'telegram:5551234:77', channel: 'telegram', threadKey: '5551234' }))).rejects.toMatchObject({ status: 503, code: 'AGENT_UNAVAILABLE' });

    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      turnId: null, requestId: 'telegram:5551234:77', kind: 'turn', trigger: 'chat', channel: 'telegram', threadKey: '5551234', language: 'vi',
      route: null, skillCode: null, retrieval: null, model: null, promptTokens: null, completionTokens: null,
      status: 'AGENT_UNAVAILABLE', reason, degraded: [], configVersions: {}, spans: [], actionId: null,
    });
    expect(String(row.userId)).toBe(USER);
    expect(row.request).toMatchObject({ text: 'momo còn bao nhiêu', requestId: 'telegram:5551234:77', userId: USER });
    expect(row.response).toMatchObject({ error: { code: 'AGENT_UNAVAILABLE' } });
    expect(row.ms).toBeGreaterThanOrEqual(0);
    expect(row.bytes).toBeGreaterThan(100);
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(JSON.stringify(row)).not.toContain(AGENT_SECRET); // never the bearer secret
  });

  test.each(failures)('TC-F16-15 a receipt that gets %s: one stub with the uuid Express sent the agent as requestId, the photo only as its placeholder', async (_name, answer, reason) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub.receiptHandler = answer;

    await expect(read()).rejects.toMatchObject({ status: 503, code: 'AGENT_UNAVAILABLE' });

    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    const sent = stub.receiptCalls[0].body;
    expect(sent.requestId).toMatch(/^[0-9a-f-]{36}$/); // Express makes one for every receipt call
    expect(row).toMatchObject({ turnId: null, requestId: sent.requestId, kind: 'receipt', trigger: null, channel: null, threadKey: null, language: null, route: null, skillCode: null, status: 'AGENT_UNAVAILABLE', reason, spans: [] });
    expect(row.request).toMatchObject({ platform: 'telegram', mime: 'image/jpeg', requestId: sent.requestId });
    expect(row.request.image).toBe(`[image, ${Math.max(1, Math.round(PHOTO.length / 1024))} KB, image/jpeg]`);
    expect(JSON.stringify(row)).not.toContain(PHOTO.toString('base64').slice(0, 40));
    expect(JSON.stringify(row)).not.toContain(AGENT_SECRET);
  });

  test('TC-F16-15 a call that timed out leaves a stub with TimeoutError', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('The operation timed out', 'TimeoutError')));
    await expect(turn(ask({ requestId: 'slow-1' }))).rejects.toMatchObject({ code: 'AGENT_UNAVAILABLE' });
    expect((await rows()).map((row) => [row.requestId, row.status, row.reason])).toEqual([['slow-1', 'AGENT_UNAVAILABLE', 'TimeoutError']]);
  });

  test.each([
    ['AGENT_BUSY (503)', () => error(503, 'AGENT_BUSY')],
    ['an error the agent raised (500 INTERNAL)', () => error(500, 'INTERNAL')],
    ['a 503 AGENT_UNAVAILABLE the agent answered itself', () => error(503, 'AGENT_UNAVAILABLE')],
    ['RATE_LIMITED (429)', () => error(429, 'RATE_LIMITED')],
  ])('TC-F16-15 %s has the agent\'s own row, so Express writes no stub', async (_name, answer) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub.handler = answer;
    stub.receiptHandler = answer;
    await expect(turn(ask())).rejects.toBeDefined();
    await expect(read()).rejects.toBeDefined();
    expect(await TurnTrace.countDocuments()).toBe(0);
  });

  test('TC-F16-15 DUPLICATE (409) from the agent writes no stub either, and an answer writes nothing', async () => {
    await turn(ask({ requestId: 'twice' }));
    await expect(turn(ask({ requestId: 'twice' }))).rejects.toMatchObject({ status: 409, code: 'DUPLICATE' });
    await read();
    expect(await TurnTrace.countDocuments()).toBe(0); // the agent writes those rows, not Express
  });

  test('TC-F16-15 a stub that fails to insert is logged by class only and the user\'s answer is unchanged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(TurnTrace, 'create').mockRejectedValue(Object.assign(new Error('E11000 insert failed: the question momo còn bao nhiêu'), { name: 'MongoServerError' }));
    stub.handler = () => HttpResponse.error();

    await expect(turn(ask({ text: 'momo còn bao nhiêu' }))).rejects.toMatchObject({ status: 503, code: 'AGENT_UNAVAILABLE' }); // the same answer as without the stub

    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.includes('MongoServerError'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/momo|E11000/);
  });

  test('TC-F16-15 calls skipped because AGENT_URL or AGENT_SECRET is unset write nothing, and Express writes to no agent* collection', async () => {
    for (const missing of ['AGENT_URL', 'AGENT_SECRET']) {
      delete env[missing];
      await expect(turn(ask())).rejects.toMatchObject({ code: 'FEATURE_NOT_CONFIGURED' });
      await expect(read()).rejects.toMatchObject({ code: 'FEATURE_NOT_CONFIGURED' });
      env[missing] = missing === 'AGENT_URL' ? AGENT_URL : AGENT_SECRET;
    }
    expect(await TurnTrace.countDocuments()).toBe(0);
    stub.handler = () => HttpResponse.error();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(turn(ask())).rejects.toBeDefined();
    const names = (await mongoose.connection.db.listCollections().toArray()).map((one) => one.name);
    expect(names).toContain('turnTraces');
    expect(names.filter((name) => name.startsWith('agent'))).toEqual([]);
  });

  test('TC-F16-15 a text over 20 KB in the stub is cut there and the request is marked truncated', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub.handler = () => HttpResponse.error();
    await expect(turn(ask({ text: 'ế'.repeat(10_000) }))).rejects.toBeDefined(); // 30 KB of letters
    const [row] = await rows();
    expect(Buffer.byteLength(row.request.text)).toBeLessThanOrEqual(20 * 1024);
    expect(row.request.truncated).toBe(true);
  });
});

// ---- the admin routes ----

const api = (accessToken) => {
  const call = (method) => (path, body) => request(app)[method](`/api${path}`).set('Authorization', `Bearer ${accessToken}`).send(body);
  return { get: call('get') };
};

async function registerAdmin(overrides) {
  const account = await registerUser(overrides);
  await User.updateOne({ _id: account.user.id }, { role: 'admin' });
  const res = await refresh(account.cookie);
  return { ...account, ...res.body, cookie: refreshCookie(res) };
}

const at = (minutes) => new Date(Date.UTC(2026, 10, 25, 5, 0) + minutes * 60_000);
let n = 0;
// A row as the agent writes it, with the fields a test cares about overridden.
function row(userId, extra = {}) {
  n += 1;
  return {
    turnId: `turn-${n}`, requestId: `req-${n}`, kind: 'turn', trigger: 'chat', userId, channel: 'web', threadKey: 'web', language: 'vi', route: 'rules', skillCode: 'thu_chi_ky',
    retrieval: 'direct', model: null, promptTokens: 0, completionTokens: 0, ms: 120, status: 'ok', reason: null, degraded: [], configVersions: {}, actionId: null, bytes: 900, createdAt: at(n),
    request: { text: `question ${n}`, trigger: 'chat', userId: String(userId) }, response: { route: 'rules', text: `answer ${n}` },
    spans: [{ node: 'ingress', startMs: 0, ms: 1, status: 'ok', input: { text: `question ${n}` }, output: {} }],
    ...extra,
  };
}

describe('TC-F16-16 admin only', () => {
  test('TC-F16-16 a normal user gets 403 and no token 401 on /admin/traces and /admin/traces/:id', async () => {
    const user = api((await registerUser()).accessToken);
    const admin = api((await registerAdmin()).accessToken);
    const id = String(new mongoose.Types.ObjectId());
    for (const path of ['/admin/traces', `/admin/traces/${id}`, `/admin/traces/${id}/session`]) {
      const res = await user.get(path);
      expect([res.status, res.body.error?.code], path).toEqual([403, 'FORBIDDEN']);
      const anon = await request(app).get(`/api${path}`);
      expect([anon.status, anon.body.error?.code], path).toEqual([401, 'UNAUTHENTICATED']);
    }
    expect((await admin.get('/admin/traces')).status).toBe(200);
    expect((await admin.get(`/admin/traces/${id}`)).status).toBe(404);
    expect((await admin.get(`/admin/traces/${id}/session`)).status).toBe(404);
  });
});

describe('TC-F16-17 GET /api/admin/traces', () => {
  test('TC-F16-17 newest first, 20 a page, with the total, the page and the storage line', async () => {
    const admin = api((await registerAdmin()).accessToken);
    await TurnTrace.insertMany(Array.from({ length: 45 }, () => row(USER)));
    const first = (await admin.get('/admin/traces')).body;
    expect(first.items).toHaveLength(20);
    expect([first.total, first.page]).toEqual([45, 1]);
    expect(first.items.map((item) => item.requestId)).toEqual(Array.from({ length: 20 }, (_, i) => `req-${n - i}`)); // newest first
    const third = (await admin.get('/admin/traces?page=3')).body;
    expect([third.items.length, third.page]).toEqual([5, 3]);
    expect(third.items.at(-1).requestId).toBe(`req-${n - 44}`);
    expect((await admin.get('/admin/traces?page=4')).body.items).toEqual([]);
    expect(first.storage).toEqual({ usedMb: expect.any(Number), maxMb: 150, oldestAt: at(n - 44).toISOString() });
    expect(first.storage.usedMb).toBeGreaterThanOrEqual(0);
  });

  test('TC-F16-17 an item is the header without spans, request and response, plus userEmail, question and degradedCount', async () => {
    const { accessToken, user } = await registerAdmin({ email: 'owner@example.com' });
    await TurnTrace.create(row(user.id, { degraded: [{ node: 'decide', reason: 'ModelFailed: timeout' }, { node: 'act', reason: 'get_budgets: TIMEOUT' }] }));
    await TurnTrace.create(row(user.id, { kind: 'receipt', trigger: null, channel: null, threadKey: null, language: null, request: { image: '[image, 4 KB, image/jpeg]', platform: 'web' } }));
    await TurnTrace.create(row(user.id, { kind: 'categorize', request: { note: 'phở bò', merchant: 'Quán' } }));
    const { items } = (await api(accessToken).get('/admin/traces')).body;
    const [categorize, receipt, turnItem] = items;
    expect(turnItem).toMatchObject({ kind: 'turn', userEmail: 'owner@example.com', question: expect.stringMatching(/^question /), degradedCount: 2, status: 'ok', ms: 120, channel: 'web', skillCode: 'thu_chi_ky', id: expect.any(String) });
    expect(receipt).toMatchObject({ kind: 'receipt', question: null, degradedCount: 0 }); // the page says "Ảnh hoá đơn / Receipt photo" for it
    expect(categorize).toMatchObject({ kind: 'categorize', question: 'phở bò' });
    for (const item of items) {
      expect(Object.keys(item)).not.toEqual(expect.arrayContaining(['spans']));
      expect(item).not.toHaveProperty('spans');
      expect(item).not.toHaveProperty('request');
      expect(item).not.toHaveProperty('response');
      expect(item).not.toHaveProperty('_id');
    }
  });

  test('TC-F16-17 each filter alone, and combined', async () => {
    const lan = await registerAdmin({ email: 'lan.admin@example.com' });
    const bob = await registerUser({ email: 'bob@example.com' });
    const admin = api(lan.accessToken);
    await TurnTrace.insertMany([
      row(lan.user.id, { requestId: 'a', channel: 'web', skillCode: 'so_du_vi', route: 'rules', createdAt: at(10), request: { text: 'momo còn bao nhiêu?' } }),
      row(bob.user.id, { requestId: 'b', channel: 'telegram', threadKey: '555', skillCode: 'thu_chi_ky', route: 'model', createdAt: at(20), request: { text: 'a.b thu bao nhiêu' } }),
      row(bob.user.id, { requestId: 'c', channel: 'zalo', threadKey: 'z1', status: 'AGENT_UNAVAILABLE', reason: 'TypeError', skillCode: null, route: null, retrieval: null, spans: [], createdAt: at(30), request: { text: 'xin chào' } }),
      row(lan.user.id, { requestId: 'd', kind: 'receipt', trigger: null, channel: null, threadKey: null, language: null, createdAt: at(40), request: { image: '[image, 1 KB, image/jpeg]' }, degraded: [{ node: 'read_receipt', reason: 'ModelFailed: not_json' }] }),
      row(bob.user.id, { requestId: 'e', kind: 'categorize', trigger: null, channel: null, threadKey: null, language: null, createdAt: at(50), request: { note: 'phở bò' }, status: 'AGENT_BUSY', reason: 'Busy' }),
    ]);
    const ids = async (query) => (await admin.get(`/admin/traces?${query}`)).body.items.map((item) => item.requestId).sort();

    expect(await ids('')).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(await ids(`from=${at(25).toISOString()}`)).toEqual(['c', 'd', 'e']);
    expect(await ids(`to=${at(25).toISOString()}`)).toEqual(['a', 'b']);
    expect(await ids(`from=${at(15).toISOString()}&to=${at(35).toISOString()}`)).toEqual(['b', 'c']);
    expect(await ids('channel=telegram')).toEqual(['b']);
    expect(await ids('email=bob@example.com')).toEqual(['b', 'c', 'e']);
    expect(await ids('email=LAN.admin')).toEqual(['a', 'd']); // a part of it, in any case
    expect(await ids('email=nobody@example.com')).toEqual([]);
    expect(await ids('kind=receipt')).toEqual(['d']);
    expect(await ids('kind=categorize')).toEqual(['e']);
    expect(await ids('route=model')).toEqual(['b']);
    expect(await ids('skill=so_du_vi')).toEqual(['a']);
    expect(await ids('status=ok')).toEqual(['a', 'b', 'd']);
    expect(await ids('status=AGENT_UNAVAILABLE')).toEqual(['c']);
    expect(await ids('status=AGENT_BUSY')).toEqual(['e']);
    expect(await ids('reason=TypeError')).toEqual(['c']);
    expect(await ids('node=read_receipt')).toEqual(['d']); // a degraded node
    expect(await ids('q=MOMO')).toEqual(['a']); // a part of the question, in any case
    expect(await ids('q=a.b')).toEqual(['b']); // literal: the dot is not "any character"
    expect(await ids('q=a.*')).toEqual([]); // never a regular expression
    expect(await ids('q=phở')).toEqual(['e']); // the note of a category suggestion is its text
    expect(await ids('email=bob@example.com&channel=zalo')).toEqual(['c']);
    expect(await ids(`email=bob&status=ok&from=${at(15).toISOString()}`)).toEqual(['b']);
    expect((await admin.get('/admin/traces?email=bob&page=1')).body.total).toBe(3);
  });

  test('TC-F16-17 a bad filter or page is 400 VALIDATION_ERROR', async () => {
    const admin = api((await registerAdmin()).accessToken);
    for (const query of ['kind=voice', 'route=magic', 'channel=sms', 'page=0', 'page=abc', 'from=yesterday', 'status=a%20b', `q=${'x'.repeat(300)}`]) {
      const res = await admin.get(`/admin/traces?${query}`);
      expect([res.status, res.body.error?.code], query).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  test('TC-F16-17 an empty collection answers an empty list with a storage line', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const res = await admin.get('/admin/traces');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 0, page: 1, storage: { usedMb: 0, maxMb: 150, oldestAt: null } });
  });
});

describe('TC-F16-18 GET /api/admin/traces/:id', () => {
  test('TC-F16-18 returns the whole row: header, spans, request, response, configVersions, degraded and userEmail; an unknown id is 404, a malformed one 400', async () => {
    const { accessToken, user } = await registerAdmin({ email: 'boss@example.com' });
    const admin = api(accessToken);
    const made = await TurnTrace.create(row(user.id, {
      degraded: [{ node: 'decide', reason: 'ModelFailed: timeout' }], configVersions: { 'prompt:generate_answer.vi': 3 },
      spans: [{ node: 'decide', startMs: 4, ms: 9, status: 'degraded', error: 'ModelFailed: timeout', input: { text: 'q' }, output: {}, prompt: [{ schema: 'choose', messages: [], raw: '{}' }] }],
    }));
    const res = await admin.get(`/admin/traces/${made.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: made.id, userEmail: 'boss@example.com', kind: 'turn', status: 'ok', degraded: [{ node: 'decide', reason: 'ModelFailed: timeout' }], configVersions: { 'prompt:generate_answer.vi': 3 },
      request: { trigger: 'chat' }, response: { route: 'rules' }, spans: [{ node: 'decide', status: 'degraded', prompt: [{ schema: 'choose' }] }],
    });
    expect(res.body).not.toHaveProperty('_id');

    const unknown = await admin.get(`/admin/traces/${new mongoose.Types.ObjectId()}`);
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'NOT_FOUND']);
    const malformed = await admin.get('/admin/traces/not-an-id');
    expect([malformed.status, malformed.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  test('TC-F16-71 the row\'s costUsd and each span\'s tokens and costUsd reach the list and the detail as the agent wrote them', async () => {
    const { accessToken, user } = await registerAdmin({ email: 'cost@example.com' });
    const admin = api(accessToken);
    const decide = { node: 'decide', startMs: 4, ms: 900, status: 'ok', input: {}, output: {}, prompt: [{ schema: 'choose', messages: [], raw: '{}', promptTokens: 1234, completionTokens: 56 }], tokens: { prompt: 1234, completion: 56 }, costUsd: 0.0001514 };
    const made = await TurnTrace.create(row(user.id, { route: 'model', promptTokens: 1234, completionTokens: 56, costUsd: 0.0001514, spans: [row(user.id).spans[0], decide] }));
    const { items } = (await admin.get('/admin/traces')).body;
    expect(items[0]).toMatchObject({ id: made.id, costUsd: 0.0001514 });
    const { body } = await admin.get(`/admin/traces/${made.id}`);
    expect(body.costUsd).toBe(0.0001514);
    expect(body.spans[1]).toMatchObject({ tokens: { prompt: 1234, completion: 56 }, costUsd: 0.0001514 });
    expect(body.spans[0]).not.toHaveProperty('costUsd'); // a span with no model call has none
  });

  test('TC-F16-18 a stub trace has its error code and reason and no spans', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stub.handler = () => HttpResponse.error();
    await expect(turn(ask({ requestId: 'stubbed' }))).rejects.toBeDefined();
    const [stubbed] = await rows();
    const admin = api((await registerAdmin()).accessToken);
    const res = await admin.get(`/admin/traces/${stubbed._id}`);
    expect(res.body).toMatchObject({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError', spans: [], turnId: null, kind: 'turn', userEmail: null });
    const list = (await admin.get('/admin/traces')).body.items;
    expect(list[0]).toMatchObject({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError', degradedCount: 0, question: 'tháng này ăn uống hết bao nhiêu' });
  });
});

describe('TC-F16-19 GET /api/admin/traces/:id/session (T84)', () => {
  test('TC-F16-19 lists only that user\'s turns in the same channel and thread, oldest first, the trace itself among them; another user with the same thread key never appears', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const lan = await registerUser({ email: 'lan@example.com' });
    const minh = await registerUser({ email: 'minh@example.com' });
    const [first, second, third] = await TurnTrace.insertMany([
      row(lan.user.id, { requestId: 'a1', createdAt: at(1), request: { text: 'câu một' } }),
      row(lan.user.id, { requestId: 'a2', createdAt: at(2), request: { text: 'câu hai' }, status: 'AGENT_UNAVAILABLE', ms: 77 }),
      row(lan.user.id, { requestId: 'a3', createdAt: at(3), request: { text: 'câu ba' } }),
    ]);
    await TurnTrace.insertMany([
      row(minh.user.id, { requestId: 'b1', createdAt: at(2.5), request: { text: 'câu của Minh' } }), // the same channel and thread key, another user
      row(lan.user.id, { requestId: 'a4', createdAt: at(2.6), threadKey: '555', channel: 'telegram', request: { text: 'câu trên Telegram' } }), // another thread
      row(lan.user.id, { requestId: 'a5', createdAt: at(2.7), kind: 'receipt', trigger: null, channel: null, threadKey: null, request: { image: '[image, 1 KB, image/jpeg]' } }), // a receipt has no thread
    ]);

    const res = await admin.get(`/admin/traces/${second.id}/session`);
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.question)).toEqual(['câu một', 'câu hai', 'câu ba']);
    expect(res.body.items.map((item) => item.id)).toEqual([first.id, second.id, third.id]);
    expect(res.body.items[1]).toEqual({ id: second.id, createdAt: at(2).toISOString(), question: 'câu hai', status: 'AGENT_UNAVAILABLE', ms: 77, trigger: 'chat' });
    expect(JSON.stringify(res.body)).not.toMatch(/Minh|Telegram|image/);
    expect((await admin.get(`/admin/traces/${third.id}/session`)).body.items).toHaveLength(3); // the same list from any of its turns

    const other = await TurnTrace.findOne({ requestId: 'b1' });
    expect((await admin.get(`/admin/traces/${other.id}/session`)).body.items.map((item) => item.question)).toEqual(['câu của Minh']); // and Minh's own, never Lan's
  });

  test('TC-F16-19 a receipt trace, which has no thread, is its own session; an unknown id is 404 and a malformed one 400', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const made = await TurnTrace.create(row(USER, { kind: 'receipt', trigger: null, channel: null, threadKey: null, language: null, request: { image: '[image, 1 KB, image/jpeg]' } }));
    await TurnTrace.create(row(USER, { kind: 'receipt', trigger: null, channel: null, threadKey: null, language: null, request: { image: '[image, 2 KB, image/jpeg]' } }));
    const res = await admin.get(`/admin/traces/${made.id}/session`);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ id: made.id, question: null });
    expect((await admin.get(`/admin/traces/${new mongoose.Types.ObjectId()}/session`)).body.error.code).toBe('NOT_FOUND');
    expect((await admin.get('/admin/traces/nope/session')).body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('TC-F16-32 the card of a trace (the Actions tab)', () => {
  const card = (userId, extra = {}) => ({ userId, channel: 'web', threadKey: 'web', kind: 'set_budget', args: { month: '2026-11', limit: 600000 }, summary: 'Đặt ngân sách Đi lại: 600.000 ₫', status: 'pending', expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), ...extra });

  test('TC-F16-32 a proposal trace shows its card as proposed, confirmed or cancelled and links to the confirm turn; the confirm turn links back', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const pending = await PendingAction.create(card(USER));
    const proposal = await TurnTrace.create(row(USER, { actionId: pending._id, createdAt: at(1), response: { text: 'Mình đề xuất', action: { id: String(pending._id), kind: 'set_budget' } } }));
    expect((await admin.get(`/admin/traces/${proposal.id}`)).body.action).toEqual({ id: String(pending._id), kind: 'set_budget', state: 'proposed', summary: 'Đặt ngân sách Đi lại: 600.000 ₫', result: null, linkedTraceId: null });

    await PendingAction.updateOne({ _id: pending._id }, { status: 'done' });
    const confirm = await TurnTrace.create(row(USER, { trigger: 'confirm', actionId: pending._id, createdAt: at(2), request: { trigger: 'confirm' }, response: { text: 'Đã xong: Đặt ngân sách' }, spans: [{ node: 'act', startMs: 0, ms: 1, status: 'ok', input: {}, output: {} }] }));
    const done = (await admin.get(`/admin/traces/${proposal.id}`)).body.action;
    expect(done).toMatchObject({ state: 'confirmed', linkedTraceId: confirm.id, result: 'Đã xong: Đặt ngân sách' });
    expect((await admin.get(`/admin/traces/${confirm.id}`)).body.action).toMatchObject({ state: 'confirmed', linkedTraceId: proposal.id, kind: 'set_budget' });

    await PendingAction.updateOne({ _id: pending._id }, { status: 'cancelled' });
    expect((await admin.get(`/admin/traces/${proposal.id}`)).body.action.state).toBe('cancelled');
  });

  test('TC-F16-32 a card nobody answered is expired after its 10 minutes; one the TTL has removed is told from the confirm turn (it ran act or not), and expired when nobody came', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const lapsed = await PendingAction.create(card(USER, { expiresAt: new Date(Date.now() - 60_000) }));
    const old = await TurnTrace.create(row(USER, { actionId: lapsed._id }));
    expect((await admin.get(`/admin/traces/${old.id}`)).body.action.state).toBe('expired');

    const gone = new mongoose.Types.ObjectId();
    const forgotten = await TurnTrace.create(row(USER, { actionId: gone, response: { text: 'Mình đề xuất', action: { id: String(gone), kind: 'delete_transaction', summary: 'Xoá giao dịch' } } }));
    expect((await admin.get(`/admin/traces/${forgotten.id}`)).body.action).toMatchObject({ state: 'expired', kind: 'delete_transaction', summary: 'Xoá giao dịch', linkedTraceId: null });

    await TurnTrace.create(row(USER, { trigger: 'confirm', actionId: gone, response: { text: 'Đã huỷ' }, spans: [{ node: 'generate_answer', startMs: 0, ms: 1, status: 'ok', input: {}, output: {} }] }));
    expect((await admin.get(`/admin/traces/${forgotten.id}`)).body.action.state).toBe('cancelled'); // the confirm turn answered a declined card without running act
    await TurnTrace.create(row(USER, { trigger: 'confirm', actionId: gone, createdAt: at(99), response: { text: 'Đã xong' }, spans: [{ node: 'act', startMs: 0, ms: 1, status: 'ok', input: {}, output: {} }] }));
    expect((await admin.get(`/admin/traces/${forgotten.id}`)).body.action.state).toBe('confirmed');
  });

  test('TC-F16-32 a trace with no card has action null', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const plain = await TurnTrace.create(row(USER));
    expect((await admin.get(`/admin/traces/${plain.id}`)).body.action).toBeNull();
  });
});

describe('TC-F16-70 the only user text an admin reads is in turnTraces', () => {
  test('TC-F16-70 no admin route returns another user\'s transactions, wallets or budgets', async () => {
    const admin = await registerAdmin();
    const owner = await registerUser({ email: 'owner@example.com' });
    const SENTINEL = 'sentinel-note-7654321';
    const wallet = await Wallet.create({ userId: owner.user.id, name: `${SENTINEL}-wallet`, type: 'cash', initialBalance: 7_654_321 });
    const category = await Category.findOne({ userId: owner.user.id });
    await Transaction.create({ userId: owner.user.id, walletId: wallet._id, categoryId: category._id, type: 'expense', amount: 7_654_321, occurredAt: new Date(), note: SENTINEL, status: 'confirmed', source: 'web' });
    await Budget.create({ userId: owner.user.id, month: '2026-11', categoryId: category._id, limit: 7_654_321 });
    const made = await TurnTrace.create(row(owner.user.id));

    const bodies = [];
    for (const path of ['/admin/users', '/admin/stats', '/admin/categories', '/admin/assistant', '/admin/traces', `/admin/traces/${made.id}`]) {
      const res = await api(admin.accessToken).get(path);
      expect(res.status, path).toBe(200);
      bodies.push(JSON.stringify(res.body));
    }
    for (const body of bodies) expect(body).not.toMatch(/sentinel-note|7654321|7\.654\.321/);
    expect(bodies[5]).toContain('question'); // the trace is the one place a user's text is read: the question, by design
  });
});

describe('TC-F16-69 (Express half) the log holds none of the text', () => {
  test('TC-F16-69 a failed turn and a failed receipt with a sentinel question and a sentinel amount log a reason and nothing of the text', async () => {
    const lines = [];
    for (const method of ['warn', 'error', 'log', 'info']) vi.spyOn(console, method).mockImplementation((...args) => lines.push(args.join(' ')));
    stub.handler = () => HttpResponse.error();
    stub.receiptHandler = () => new HttpResponse('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
    await expect(turn(ask({ text: 'SENTINEL-Q chi 7.654.321 cho phở' }))).rejects.toBeDefined();
    await expect(read({ fileRef: 'SENTINEL-REF' })).rejects.toBeDefined();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toMatch(/SENTINEL|7\.654\.321|phở/);
    expect((await TurnTrace.find({ 'request.text': 'SENTINEL-Q chi 7.654.321 cho phở' })).length).toBe(1); // the trace is where it lives
  });
});
