import { HttpResponse } from 'msw';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { AgentTurn } from '../src/models/AgentTurn.js';
import { AppSetting } from '../src/models/AppSetting.js';
import { ModelUsage } from '../src/models/ModelUsage.js';
import { TurnTrace } from '../src/models/TurnTrace.js';
import { User } from '../src/models/User.js';
import { readReceipt, turn } from '../src/services/agent.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, healthAnswer, turnAnswer } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Claude Haiku 5.5 as the only model, on Express's side (docs/02 §2.15, docs/04 §4.4; docs/07 §7.13 TC-F18-30…38; TC-F17-59 still holds): what the agent is sent, the routes and fields that are gone, the admin
// switch, the agent's /health, `ai.on`, the badge's `model`, the Haiku line of the health page. Real in-memory MongoDB, MSW stub of the agent API: Express never talks to Anthropic, so there is nothing to stub on its side.
const stub = createAgentStub();
const CHANNELS = ['web', 'telegram', 'zalo', 'whatsapp'];

beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), AppSetting.init()]);
  stub.listen();
});
let clock = Date.parse('2026-11-26T05:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date((clock += 3_600_000))); // an hour after the last test: the one-minute health cache of an earlier test is always out of date
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  stub.reset();
  env.ASSISTANT_ENABLED = false;
  env.ASSISTANT_CHANNELS = [...CHANNELS];
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(async () => {
  stub.close();
  await stopTestDb();
});

let n = 0;
const api = (token) => {
  const call = (method) => (path, body) => request(app)[method](`/api${path}`).set('Authorization', `Bearer ${token}`).send(body);
  return { get: call('get'), patch: call('patch'), post: call('post') };
};
async function newUser() {
  const { accessToken, user } = await registerUser();
  return { id: user.id, user, ...api(accessToken) };
}
async function newAdmin() {
  const account = await registerUser();
  await User.updateOne({ _id: account.user.id }, { role: 'admin' });
  const res = await refresh(account.cookie);
  expect(refreshCookie(res)).toBeTruthy();
  return { id: account.user.id, ...api(res.body.accessToken) };
}
const open = () => {
  env.ASSISTANT_ENABLED = true;
};
const agentSays = (haiku) => (stub.health = () => healthAnswer({ haiku }));
const later = (seconds) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
const ask = (who, text = 'tháng này ăn uống hết bao nhiêu?') => who.post('/assistant/chat', { message: text, requestId: `haiku-${++n}` });
// What an older release left in the database: the fields of T89, which nothing reads or returns any more.
const stale = (id) => User.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { assistantModel: 'haiku', haikuConsentAt: new Date('2026-12-02T05:00:00Z') } });
const staleSwitch = () => AppSetting.collection.updateOne({ _id: 'global' }, { $set: { haikuEnabled: true, assistantEnabled: true } }, { upsert: true });

// ---- TC-F18-30: what the agent is sent ----

test('TC-F18-30 /v1/turn and /v1/receipt carry no assistantModel whatever the user or the settings hold; allowLlm is the gate alone (channel, ASSISTANT_ENABLED, the admin switch, the user\'s "Trợ lý"); a stored haikuEnabled or assistantModel changes nothing', async () => {
  const who = await newUser();
  await stale(who.id);
  await staleSwitch();
  open();
  const sent = async () => {
    await turn({ userId: who.id, channel: 'web', threadKey: 'web', requestId: `m-${++n}`, text: 'tháng này thu bao nhiêu', language: 'vi' });
    await readReceipt({ userId: who.id, image: Buffer.from('photo'), mime: 'image/jpeg', platform: 'web', fileRef: 'f' });
    return [stub.calls.at(-1).body, stub.receiptCalls.at(-1).body];
  };
  let [turnBody, receiptBody] = await sent();
  expect(Object.keys(turnBody)).not.toContain('assistantModel');
  expect(Object.keys(receiptBody).sort()).toEqual(['allowLlm', 'fileRef', 'image', 'mime', 'platform', 'requestId', 'userId']);
  expect([turnBody.allowLlm, receiptBody.allowLlm]).toEqual([true, true]); // a stored haikuEnabled: false or an old choice would have closed or changed nothing before; now there is nothing to read
  await AppSetting.collection.updateOne({ _id: 'global' }, { $set: { haikuEnabled: false } });
  [turnBody] = await sent();
  expect(turnBody.allowLlm).toBe(true); // the second switch of T89 is not read
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled: false }); // the one switch
  [turnBody, receiptBody] = await sent();
  expect([turnBody.allowLlm, receiptBody.allowLlm]).toEqual([false, true]); // the receipt never asks the gate
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled: true });
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  [turnBody] = await sent();
  expect(turnBody.allowLlm).toBe(false); // the user's own switch
  await User.updateOne({ _id: who.id }, { assistantOn: true });
  env.ASSISTANT_CHANNELS = ['telegram'];
  [turnBody] = await sent();
  expect(turnBody.allowLlm).toBe(false); // the channel list
  env.ASSISTANT_CHANNELS = [...CHANNELS];
  env.ASSISTANT_ENABLED = false; // ASSISTANT_ENABLED closes the gate whatever the switch says
  [turnBody] = await sent();
  expect(turnBody.allowLlm).toBe(false);
  for (const trigger of ['confirm', 'schedule']) {
    open();
    await turn({ trigger, userId: who.id, channel: 'web', threadKey: 'web', requestId: `m-${++n}`, skill: trigger === 'schedule' ? 'tong_ket_tuan' : undefined, actionId: undefined, language: 'vi' });
    expect(Object.keys(stub.calls.at(-1).body)).not.toContain('assistantModel');
  }
});

test('TC-F18-31 the category suggestion\'s and the stub trace\'s bodies carry no assistantModel either: a failed receipt call leaves a stub trace with no such field', async () => {
  const who = await newUser();
  open();
  stub.receiptDown();
  await expect(readReceipt({ userId: who.id, image: Buffer.from('photo'), mime: 'image/jpeg', platform: 'web', fileRef: 'f' })).rejects.toMatchObject({ status: 503 });
  const rows = await TurnTrace.find({}).lean();
  expect(rows).toHaveLength(0); // the agent handled it (its own 500 INTERNAL is an answer): it writes its own row, Express no stub
  stub.receiptHandler = () => HttpResponse.text('<html>tunnel error</html>', { status: 502 });
  await expect(readReceipt({ userId: who.id, image: Buffer.from('photo'), mime: 'image/jpeg', platform: 'web', fileRef: 'f' })).rejects.toMatchObject({ status: 503 });
  const [stubRow] = await TurnTrace.find({}).lean();
  expect(stubRow.kind).toBe('receipt');
  expect(Object.keys(stubRow.request)).not.toContain('assistantModel');
  expect('assistantModel' in TurnTrace.schema.paths).toBe(false);
});

// ---- TC-F18-32: the fields and the route that are gone ----

test('TC-F18-32 PATCH /users/me ignores assistantModel and haikuConsentAt (200, nothing saved), the user model has neither path, and no response returns a value stored by T89', async () => {
  const who = await newUser();
  await stale(who.id);
  expect('assistantModel' in User.schema.paths || 'haikuConsentAt' in User.schema.paths).toBe(false);
  const patched = await who.patch('/users/me', { assistantModel: 'auto', haikuConsentAt: '2030-01-01T00:00:00Z', name: 'Lan Mới' });
  expect(patched.status).toBe(200);
  expect(patched.body.user.name).toBe('Lan Mới');
  expect(patched.body.user).not.toHaveProperty('assistantModel');
  expect(patched.body.user).not.toHaveProperty('haikuConsentAt');
  const stored = await User.collection.findOne({ _id: new mongoose.Types.ObjectId(who.id) });
  expect([stored.assistantModel, stored.haikuConsentAt.toISOString()]).toEqual(['haiku', '2026-12-02T05:00:00.000Z']); // what was there stays, untouched and unread
  const me = await who.get('/auth/me');
  expect(me.body.user ?? me.body).not.toHaveProperty('assistantModel');
  expect(JSON.stringify(me.body)).not.toContain('haikuConsentAt');
  expect('assistantModel' in User.schema.paths).toBe(false);
});

test('TC-F18-33 GET /assistant/models is gone (404) and MODEL_UNAVAILABLE is no error code of the app: there is no choice to refuse', async () => {
  const who = await newUser();
  expect((await who.get('/assistant/models')).status).toBe(404);
  expect((await request(app).get('/api/assistant/models')).status).toBe(401); // the router answers 401 to everyone before it looks for a route, as it does for any other path
  open();
  agentSays('ok');
  const patched = await who.patch('/users/me', { assistantModel: 'haiku' });
  expect(patched.status).toBe(200); // not 409 MODEL_UNAVAILABLE
  expect(JSON.stringify(patched.body)).not.toContain('MODEL_UNAVAILABLE');
});

// ---- TC-F18-34: the admin's one switch ----

test('TC-F18-34 GET and PATCH /admin/assistant: only assistantEnabled and envEnabled, haikuEnabled is not read or written, a body without a boolean assistantEnabled is 400, a non-admin 403, and ASSISTANT_ENABLED still closes the gate', async () => {
  const admin = await newAdmin();
  const user = await newUser();
  expect((await user.get('/admin/assistant')).status).toBe(403);
  expect((await user.patch('/admin/assistant', { assistantEnabled: true })).status).toBe(403);
  await AppSetting.collection.updateOne({ _id: 'global' }, { $set: { haikuEnabled: true } }, { upsert: true }); // a value of T89
  expect((await admin.get('/admin/assistant')).body).toEqual({ assistantEnabled: false, envEnabled: false });
  expect((await admin.patch('/admin/assistant', { assistantEnabled: true })).body).toEqual({ assistantEnabled: true, envEnabled: false });
  expect((await admin.patch('/admin/assistant', { assistantEnabled: false, haikuEnabled: true })).body).toEqual({ assistantEnabled: false, envEnabled: false });
  expect((await AppSetting.collection.findOne({ _id: 'global' })).haikuEnabled).toBe(true); // never written by this route
  for (const body of [{}, { other: true }, { haikuEnabled: true }, { assistantEnabled: 'yes' }, { assistantEnabled: 1 }, { assistantEnabled: null }]) expect((await admin.patch('/admin/assistant', body)).status, JSON.stringify(body)).toBe(400);
  open();
  await admin.patch('/admin/assistant', { assistantEnabled: true });
  await ask(user);
  expect(stub.calls.at(-1).body.allowLlm).toBe(true); // the next request sees it with no redeploy
  env.ASSISTANT_ENABLED = false; // ASSISTANT_ENABLED still closes the gate
  await ask(user);
  expect(stub.calls.at(-1).body.allowLlm).toBe(false);
});

// ---- TC-F18-35: ai.on ----

test('TC-F18-35 ai.on is false when the gate is closed or the agent says it has no key (haiku not_configured), true when it says ok, and true when the agent does not answer its /health (that says nothing about the key); asked at most once a minute', async () => {
  const who = await newUser();
  open();
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled: true }, { upsert: true });
  const on = async () => (await who.get('/assistant/thread')).body.ai.on;
  agentSays('not_configured');
  expect(await on()).toBe(false); // the agent says it has no key
  agentSays('ok');
  later(61);
  expect(await on()).toBe(true);
  const calls = stub.healthCalls;
  await who.get('/assistant/thread');
  expect(stub.healthCalls).toBe(calls); // within the minute: one /health
  agentSays('not_configured');
  later(61);
  expect(await on()).toBe(false);
  stub.health = () => HttpResponse.error(); // the agent does not answer: unknown, so the gate decides
  later(61);
  expect(await on()).toBe(true);
  stub.health = () => healthAnswer({ haiku: 'ok' });
  later(61);
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  expect(await on()).toBe(false); // the user's own switch closes it whatever the agent says
  await User.updateOne({ _id: who.id }, { assistantOn: true });
  env.ASSISTANT_ENABLED = false;
  expect(await on()).toBe(false);
  open();
  env.AGENT_URL = undefined;
  expect(await on()).toBe(false); // no agent at all
});

// ---- TC-F17-59: the badge ----

test('TC-F17-59 the answer of POST /assistant/chat and each turn of GET /assistant/thread carry model (haiku from an Anthropic row; null for a template, for a row from before the field and for one a model no longer in use answered) and lang; an older row has lang null', async () => {
  const who = await newUser();
  open();
  const row = (extra) => AgentTurn.create({ userId: who.id, channel: 'web', threadKey: 'web', requestId: `row-${++n}`, trigger: 'chat', command: false, question: 'q', answer: 'a', facts: [], sources: [], followups: [], clearedAt: null, createdAt: new Date(Date.now() + ++n), ...extra });
  await row({ route: 'agent', provider: 'local', lang: 'en', model: 'qwen3.5-2b' });
  await row({ route: 'agent', provider: 'anthropic', lang: 'vi', model: 'claude-haiku-5-5' });
  await row({ route: 'rules', provider: null, lang: 'vi' });
  await row({ route: 'rules' }); // a row from before the fields
  const turns = (await who.get('/assistant/thread')).body.turns;
  expect(turns.map((one) => [one.route, one.model, one.lang])).toEqual([['agent', null, 'en'], ['agent', 'haiku', 'vi'], ['rules', null, 'vi'], ['rules', null, null]]);
  stub.handler = async (body) => {
    await AgentTurn.create({ userId: body.userId, channel: 'web', threadKey: 'web', requestId: body.requestId, trigger: 'chat', command: false, question: body.text, answer: 'Haiku says', route: 'agent', provider: 'anthropic', lang: 'en', facts: [], sources: [], followups: [], clearedAt: null, createdAt: new Date() });
    return turnAnswer({ route: 'agent', text: 'Haiku says', lang: 'en' });
  };
  const answer = (await ask(who)).body;
  expect(answer).toMatchObject({ route: 'agent', text: 'Haiku says', model: 'haiku', lang: 'en' });
  stub.handler = () => turnAnswer(); // a template answer with no row of provider
  expect((await ask(who)).body).toMatchObject({ route: 'rules', model: null, lang: 'vi' });
});

// ---- TC-F17-61, TC-F18-36: the Haiku line of the health page ----

test('TC-F18-36 GET /admin/health answers haiku {state: ok | not_configured, month, usd, inputTokens, outputTokens}: the state from the agent\'s /health, the figures from this month\'s modelUsage (0 with no row) with no limit and no off state; admin only; Express never writes the row; no vllm part', async () => {
  const admin = await newAdmin();
  const user = await newUser();
  expect((await user.get('/admin/health')).status).toBe(403);
  expect((await request(app).get('/api/admin/health')).status).toBe(401);
  agentSays('ok');
  const first = (await admin.get('/admin/health')).body;
  expect(first.haiku).toEqual({ state: 'ok', month: '2026-11', usd: 0, inputTokens: 0, outputTokens: 0 });
  expect(Object.keys(first.now).sort()).toEqual(['agent', 'agentLocal', 'embedder', 'express', 'mongo']);
  expect(Object.keys(first.history).sort()).toEqual(['agent', 'agentLocal', 'embedder', 'express', 'mongo']);
  expect(Object.keys(first.uptime)).not.toContain('vllm');
  await ModelUsage.collection.insertMany([
    { month: '2026-11', provider: 'anthropic', inputTokens: 1200, outputTokens: 340, usd: 512.29, calls: 9 }, // far over the old $5 limit: still plain figures
    { month: '2026-10', provider: 'anthropic', inputTokens: 99, outputTokens: 99, usd: 99 }, // another month: not this one
  ]);
  later(61);
  expect((await admin.get('/admin/health')).body.haiku).toEqual({ state: 'ok', month: '2026-11', usd: 512.29, inputTokens: 1200, outputTokens: 340 });
  agentSays('not_configured');
  expect((await admin.get('/admin/health')).body.haiku.state).toBe('not_configured');
  stub.health = () => HttpResponse.error(); // the agent does not answer
  expect((await admin.get('/admin/health')).body.haiku.state).toBe('not_configured');
  expect(await ModelUsage.countDocuments()).toBe(2); // read only
  expect(Object.keys(ModelUsage.schema.paths)).toContain('calls');
});

test('TC-F18-54 (BUG-057) an agent whose key Anthropic refuses (haiku failing) counts as no model: ai.on is false and the admin Haiku line says failing with the code and error type only', async () => {
  const who = await newUser();
  const admin = await newAdmin();
  open();
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled: true }, { upsert: true });
  stub.health = () => healthAnswer({ haiku: 'failing', haikuError: '400 invalid_request_error' });
  expect((await who.get('/assistant/thread')).body.ai.on).toBe(false); // the drawer shows no Claude line
  expect((await admin.get('/admin/health')).body.haiku).toEqual({ state: 'failing', error: '400 invalid_request_error', month: '2026-11', usd: 0, inputTokens: 0, outputTokens: 0 });
  stub.health = () => healthAnswer({ haiku: 'failing', haikuError: 'This API key is not scoped <b>' }); // anything but "<code> <type>" is not passed on
  expect((await admin.get('/admin/health')).body.haiku).toMatchObject({ state: 'failing', error: null });
  stub.health = () => healthAnswer({ haiku: 'failing', haikuError: ['400 invalid_request_error'] }); // not a string: not passed on, even when its text has the shape
  expect((await admin.get('/admin/health')).body.haiku).toMatchObject({ state: 'failing', error: null });
  agentSays('ok');
  later(61);
  expect((await who.get('/assistant/thread')).body.ai.on).toBe(true); // a call answered: on again
  expect((await admin.get('/admin/health')).body.haiku).toEqual({ state: 'ok', month: '2026-11', usd: 0, inputTokens: 0, outputTokens: 0 });
});

test('TC-F18-37 GET /health/agent answers {agent} and nothing else (no vllm), and {agent: "not_configured"} with AGENT_URL unset; a row of agentHealthChecks with an old vllm part is read without it', async () => {
  const ok = await request(app).get('/api/health/agent');
  expect(ok.body).toEqual({ agent: 'ok' });
  stub.health = () => HttpResponse.error();
  expect((await request(app).get('/api/health/agent')).body).toEqual({ agent: 'down' });
  env.AGENT_URL = undefined;
  expect((await request(app).get('/api/health/agent')).body).toEqual({ agent: 'not_configured' });
  env.AGENT_URL = AGENT_URL;
  const admin = await newAdmin();
  await mongoose.connection.collection('agentHealthChecks').insertOne({ at: new Date(), parts: { agentPublic: 'ok', agentLocal: 'ok', express: 'ok', mongo: 'ok', vllm: 'down', embedder: 'ok' }, ms: 90 });
  stub.health = () => healthAnswer();
  const health = (await admin.get('/admin/health')).body;
  expect(JSON.stringify(health)).not.toContain('vllm');
  expect(health.now.agentLocal.state).toBe('ok');
});
