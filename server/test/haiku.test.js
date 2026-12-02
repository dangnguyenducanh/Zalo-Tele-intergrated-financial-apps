import { HttpResponse } from 'msw';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { AgentTurn } from '../src/models/AgentTurn.js';
import { AppSetting } from '../src/models/AppSetting.js';
import { ModelUsage } from '../src/models/ModelUsage.js';
import { User } from '../src/models/User.js';
import { readReceipt, turn } from '../src/services/agent.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, healthAnswer, turnAnswer } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Haiku 5.5 next to Qwen, on Express's side (docs/02 §2.14.2, docs/04 §4.4; docs/07 TC-F17-54…61): the user's choice, the admin switch, the agent's /health, `ai.on`, the badge's `model`, the Haiku line of the
// health page. Real in-memory MongoDB, MSW stub of the agent API: Express never talks to Anthropic, so there is nothing to stub on its side.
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
const setHaiku = (haikuEnabled) => AppSetting.updateOne({ _id: 'global' }, { haikuEnabled }, { upsert: true });
const agentSays = (haiku) => (stub.health = () => healthAnswer({ haiku }));
const later = (seconds) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
const ask = (who, text = 'tháng này ăn uống hết bao nhiêu?') => who.post('/assistant/chat', { message: text, requestId: `haiku-${++n}` });
const state = async (who) => (await who.get('/assistant/models')).body;

// ---- TC-F17-54: the choice is saved only while Haiku can be used ----

test('TC-F17-54 PATCH /users/me { assistantModel }: the zod enum, qwen always, auto and haiku only while Haiku is available (else 409 MODEL_UNAVAILABLE and nothing changes), haikuConsentAt set once', async () => {
  const who = await newUser();
  expect((await who.patch('/users/me', { assistantModel: 'gpt' })).status).toBe(400);
  expect((await who.patch('/users/me', { assistantModel: 7 })).status).toBe(400);
  expect((await who.patch('/users/me', { assistantModel: 'qwen' })).body.user).toMatchObject({ assistantModel: 'qwen', haikuConsentAt: null }); // always accepted, with nothing configured
  for (const [label, prepare] of [
    ['the switch is off', async () => { agentSays('ok'); await setHaiku(false); }],
    ['no key', async () => { agentSays('not_configured'); await setHaiku(true); }],
    ['the limit is reached', async () => { agentSays('off'); await setHaiku(true); }],
    ['no agent', async () => { agentSays('ok'); await setHaiku(true); env.AGENT_URL = undefined; }],
  ]) {
    env.AGENT_URL = AGENT_URL;
    later(120);
    await prepare();
    const refused = await who.patch('/users/me', { assistantModel: 'auto', name: 'Not saved' });
    expect([label, refused.status, refused.body.error?.code]).toEqual([label, 409, 'MODEL_UNAVAILABLE']);
    expect(await User.findById(who.id).lean()).toMatchObject({ assistantModel: 'qwen', name: expect.not.stringContaining('Not saved') }); // nothing changed, not even the other field
  }
  env.AGENT_URL = AGENT_URL;
  later(120);
  agentSays('ok');
  await setHaiku(true);
  const first = (await who.patch('/users/me', { assistantModel: 'auto' })).body.user;
  expect(first).toMatchObject({ assistantModel: 'auto', haikuConsentAt: expect.any(String) });
  vi.setSystemTime(new Date(Date.now() + 60_000));
  const second = (await who.patch('/users/me', { assistantModel: 'haiku' })).body.user;
  expect(second).toMatchObject({ assistantModel: 'haiku', haikuConsentAt: first.haikuConsentAt }); // the time of the first switch stays
  expect((await who.patch('/users/me', { assistantModel: 'qwen', name: 'Còn lại' })).body.user).toMatchObject({ assistantModel: 'qwen', name: 'Còn lại', haikuConsentAt: first.haikuConsentAt });
  expect(await User.findById(who.id).lean()).toMatchObject({ assistantModel: 'qwen' });
});

test('TC-F17-54 the first switch away from Qwen saves the choice and the consent in one database write, so a failure between two writes cannot leave a consent with no choice', async () => {
  const who = await newUser();
  later(120);
  agentSays('ok');
  await setHaiku(true);
  const writes = ['updateOne', 'findOneAndUpdate'].map((method) => vi.spyOn(User, method)); // findByIdAndUpdate is findOneAndUpdate underneath
  const first = (await who.patch('/users/me', { assistantModel: 'auto', name: 'Một lần' })).body.user;
  expect(first).toMatchObject({ assistantModel: 'auto', name: 'Một lần', haikuConsentAt: expect.any(String) });
  expect(writes.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(1);
});

// ---- TC-F17-55: what the picker reads ----

test('TC-F17-55 GET /assistant/models: 401 without a login; ok, off (switch, limit) and not_configured (no key, no agent, a /health that fails), asked at most once a minute and shared with ai.on', async () => {
  expect((await request(app).get('/api/assistant/models')).status).toBe(401);
  const who = await newUser();
  open();
  expect(await state(who)).toEqual({ assistantModel: 'qwen', haiku: 'not_configured' }); // the stub's default /health: no key
  agentSays('ok');
  later(61);
  await setHaiku(false);
  expect((await state(who)).haiku).toBe('off'); // the agent has a key but the admin switch is off
  await setHaiku(true);
  expect((await state(who)).haiku).toBe('ok'); // the admin switch is Express's own and is read fresh: only the agent's /health is kept for the minute
  later(61);
  expect((await state(who)).haiku).toBe('ok');
  const calls = stub.healthCalls;
  await who.get('/assistant/thread'); // ai.on shares the answer: no new call within the minute
  await state(who);
  expect(stub.healthCalls).toBe(calls);
  agentSays('off');
  later(61);
  expect((await state(who)).haiku).toBe('off'); // the monthly limit
  stub.health = () => HttpResponse.error(); // the agent does not answer: not_configured for the minute, and the failure is kept
  later(61);
  expect((await state(who)).haiku).toBe('not_configured');
  stub.health = () => healthAnswer({ haiku: 'ok' });
  later(30);
  expect((await state(who)).haiku).toBe('not_configured');
  env.AGENT_URL = undefined;
  expect((await state(who)).haiku).toBe('not_configured');
  await User.updateOne({ _id: who.id }, { assistantModel: 'auto' });
  env.AGENT_URL = AGENT_URL;
  expect((await state(who)).assistantModel).toBe('auto');
});

// ---- TC-F17-56: what the agent is sent ----

test('TC-F17-56 Express sends assistantModel on /v1/turn and /v1/receipt: the user\'s choice while haikuEnabled is on, qwen when it is off, missing or unreadable, and qwen for a user with no value; allowLlm is unchanged', async () => {
  const who = await newUser();
  open();
  const sent = async () => {
    await turn({ userId: who.id, channel: 'web', threadKey: 'web', requestId: `m-${++n}`, text: 'tháng này thu bao nhiêu', language: 'vi' });
    await readReceipt({ userId: who.id, image: Buffer.from('photo'), mime: 'image/jpeg', platform: 'web', fileRef: 'f' });
    return [stub.calls.at(-1).body, stub.receiptCalls.at(-1).body];
  };
  let [turnBody, receiptBody] = await sent();
  expect([turnBody.assistantModel, receiptBody.assistantModel, turnBody.allowLlm, receiptBody.allowLlm]).toEqual(['qwen', 'qwen', true, true]); // a user with no value
  await User.updateOne({ _id: who.id }, { assistantModel: 'auto' });
  [turnBody, receiptBody] = await sent();
  expect([turnBody.assistantModel, receiptBody.assistantModel]).toEqual(['qwen', 'qwen']); // haikuEnabled is off (no document): Express sends qwen
  await setHaiku(true);
  [turnBody, receiptBody] = await sent();
  expect([turnBody.assistantModel, receiptBody.assistantModel]).toEqual(['auto', 'auto']);
  await User.updateOne({ _id: who.id }, { assistantModel: 'haiku' });
  [turnBody, receiptBody] = await sent();
  expect([turnBody.assistantModel, receiptBody.assistantModel]).toEqual(['haiku', 'haiku']);
  await setHaiku(false);
  [turnBody, receiptBody] = await sent();
  expect([turnBody.assistantModel, receiptBody.assistantModel]).toEqual(['qwen', 'qwen']);
  await setHaiku(true);
  env.ASSISTANT_ENABLED = false; // the gate closed: the model is off for both, whatever the choice
  [turnBody] = await sent();
  expect([turnBody.allowLlm, turnBody.assistantModel]).toEqual([false, 'qwen']);
  for (const trigger of ['confirm', 'schedule']) { // a confirm and a scheduled turn carry the field too (they use no model, so it changes nothing)
    open();
    await turn({ trigger, userId: who.id, channel: 'web', threadKey: 'web', requestId: `m-${++n}`, skill: trigger === 'schedule' ? 'tong_ket_tuan' : undefined, actionId: undefined, language: 'vi' });
    expect(stub.calls.at(-1).body.assistantModel).toBe('haiku');
  }
});

// ---- TC-F17-57: the admin's second switch ----

test('TC-F17-57 GET and PATCH /admin/assistant: haikuEnabled is false by default, each flag is saved alone or together, a body with neither or a non-boolean is 400, a non-admin 403, and ASSISTANT_ENABLED still closes the gate for both models', async () => {
  const admin = await newAdmin();
  const user = await newUser();
  expect((await user.get('/admin/assistant')).status).toBe(403);
  expect((await user.patch('/admin/assistant', { haikuEnabled: true })).status).toBe(403);
  expect((await admin.get('/admin/assistant')).body).toEqual({ assistantEnabled: false, haikuEnabled: false, envEnabled: false });
  expect((await admin.patch('/admin/assistant', { haikuEnabled: true })).body).toMatchObject({ haikuEnabled: true, assistantEnabled: false });
  expect((await admin.patch('/admin/assistant', { assistantEnabled: true })).body).toMatchObject({ haikuEnabled: true, assistantEnabled: true }); // one flag does not touch the other
  expect((await admin.patch('/admin/assistant', { assistantEnabled: false, haikuEnabled: false })).body).toMatchObject({ haikuEnabled: false, assistantEnabled: false });
  for (const body of [{}, { other: true }, { haikuEnabled: 'yes' }, { assistantEnabled: 1 }, { haikuEnabled: null }]) expect((await admin.patch('/admin/assistant', body)).status, JSON.stringify(body)).toBe(400);
  open();
  await admin.patch('/admin/assistant', { assistantEnabled: true, haikuEnabled: true });
  await User.updateOne({ _id: user.id }, { assistantModel: 'haiku' });
  await ask(user);
  expect(stub.calls.at(-1).body).toMatchObject({ allowLlm: true, assistantModel: 'haiku' }); // the next request sees it with no redeploy
  env.ASSISTANT_ENABLED = false; // ASSISTANT_ENABLED still closes the gate for both models
  await ask(user);
  expect(stub.calls.at(-1).body).toMatchObject({ allowLlm: false, assistantModel: 'qwen' });
});

// ---- TC-F17-58: ai.on ----

test('TC-F17-58 ai.on stays true for a user on auto or haiku while Haiku is available even with vllm down, is false for a user on qwen with vLLM down and for any user when Haiku is not available and vLLM is down', async () => {
  const who = await newUser();
  open();
  await setHaiku(true);
  const on = async () => (await who.get('/assistant/thread')).body.ai.on;
  stub.health = () => healthAnswer({ vllm: 'down', haiku: 'ok' });
  expect(await on()).toBe(false); // qwen, vLLM down: as today
  await User.updateOne({ _id: who.id }, { assistantModel: 'auto' });
  expect(await on()).toBe(true);
  await User.updateOne({ _id: who.id }, { assistantModel: 'haiku' });
  expect(await on()).toBe(true);
  later(61);
  stub.health = () => healthAnswer({ vllm: 'down', haiku: 'off' }); // the monthly limit is reached
  expect(await on()).toBe(false);
  later(61);
  stub.health = () => healthAnswer({ vllm: 'down', haiku: 'ok' });
  await setHaiku(false); // the admin switch is off: Express sends qwen, so the picker's choice no longer counts
  expect(await on()).toBe(false);
  await setHaiku(true);
  stub.health = () => healthAnswer({ vllm: 'ok', haiku: 'not_configured' });
  later(61);
  expect(await on()).toBe(true); // vLLM up: as before
});

// ---- TC-F17-59: the badge ----

test('TC-F17-59 the answer of POST /assistant/chat and each turn of GET /assistant/thread carry model (qwen, haiku, null for a template: from the row\'s provider) and lang; an older row has lang null', async () => {
  const who = await newUser();
  open();
  const row = (extra) => AgentTurn.create({ userId: who.id, channel: 'web', threadKey: 'web', requestId: `row-${++n}`, trigger: 'chat', command: false, question: 'q', answer: 'a', facts: [], sources: [], followups: [], clearedAt: null, createdAt: new Date(Date.now() + ++n), ...extra });
  await row({ route: 'agent', provider: 'local', lang: 'en', model: 'qwen3.5-2b' });
  await row({ route: 'agent', provider: 'anthropic', lang: 'vi', model: 'claude-haiku-5-5' });
  await row({ route: 'rules', provider: null, lang: 'vi' });
  await row({ route: 'rules' }); // a row from before the fields
  const turns = (await who.get('/assistant/thread')).body.turns;
  expect(turns.map((one) => [one.route, one.model, one.lang])).toEqual([['agent', 'qwen', 'en'], ['agent', 'haiku', 'vi'], ['rules', null, 'vi'], ['rules', null, null]]);
  stub.handler = async (body) => {
    await AgentTurn.create({ userId: body.userId, channel: 'web', threadKey: 'web', requestId: body.requestId, trigger: 'chat', command: false, question: body.text, answer: 'Haiku says', route: 'agent', provider: 'anthropic', lang: 'en', facts: [], sources: [], followups: [], clearedAt: null, createdAt: new Date() });
    return turnAnswer({ route: 'agent', text: 'Haiku says', lang: 'en' });
  };
  const answer = (await ask(who)).body;
  expect(answer).toMatchObject({ route: 'agent', text: 'Haiku says', model: 'haiku', lang: 'en' });
  stub.handler = () => turnAnswer(); // a template answer with no row of provider
  expect((await ask(who)).body).toMatchObject({ route: 'rules', model: null, lang: 'vi' });
});

// ---- TC-F17-61: the Haiku line of the health page ----

test('TC-F17-61 GET /admin/health also answers haiku {state, month, usd, inputTokens, outputTokens}: the state as GET /assistant/models, the figures from this month\'s modelUsage (0 with no row); admin only; Express never writes the row', async () => {
  const admin = await newAdmin();
  const user = await newUser();
  expect((await user.get('/admin/health')).status).toBe(403);
  expect((await request(app).get('/api/admin/health')).status).toBe(401);
  await setHaiku(true);
  agentSays('ok');
  expect((await admin.get('/admin/health')).body.haiku).toEqual({ state: 'ok', month: '2026-11', usd: 0, inputTokens: 0, outputTokens: 0 });
  await ModelUsage.collection.insertMany([
    { month: '2026-11', provider: 'anthropic', inputTokens: 1200, outputTokens: 340, usd: 0.29 },
    { month: '2026-10', provider: 'anthropic', inputTokens: 99, outputTokens: 99, usd: 99 }, // another month: not this one
  ]);
  later(61);
  agentSays('off');
  expect((await admin.get('/admin/health')).body.haiku).toEqual({ state: 'off', month: '2026-11', usd: 0.29, inputTokens: 1200, outputTokens: 340 });
  expect(await ModelUsage.countDocuments()).toBe(2); // read only
  await setHaiku(false);
  expect((await admin.get('/admin/health')).body.haiku.state).toBe('off');
});
