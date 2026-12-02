import { delay, HttpResponse } from 'msw';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { AppSetting } from '../src/models/AppSetting.js';
import { ChannelUsage } from '../src/models/ChannelUsage.js';
import { User } from '../src/models/User.js';
import { globalGateOpen, turn } from '../src/services/agent.js';
import { monthKey } from '../src/utils/vnTime.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, healthAnswer } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// The model gate in Express (docs/02 §2.11.4, docs/04 §4.11): `allowLlm` on every turn, the global part as its own function, the admin runtime
// switch, the user's "Trợ lý" switch and `ai.on` of the drawer's thread. Real in-memory MongoDB, MSW stub of the agent API, no model.
const stub = createAgentStub();
const CHANNELS = ['web', 'telegram', 'zalo', 'whatsapp'];

beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), ChannelUsage.init(), AppSetting.init()]);
  stub.listen();
});
let clock = Date.parse('2026-11-26T05:00:00Z');
beforeEach(() => {
  // Every test starts an hour after the last, so the 60-second health cache of an earlier test is always out of date.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date((clock += 3_600_000)));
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
  const res = await refresh(account.cookie); // the role is in the access token: a refresh hands out one that says admin
  expect(refreshCookie(res)).toBeTruthy();
  return { id: account.user.id, ...api(res.body.accessToken) };
}
const ask = (who, text = 'tháng này ăn uống hết bao nhiêu?') => who.post('/assistant/chat', { message: text, requestId: `gate-${++n}` });
const allowed = () => stub.calls.at(-1).body.allowLlm;
const later = (seconds) => vi.setSystemTime(new Date(Date.now() + seconds * 1000));
const open = () => {
  env.ASSISTANT_ENABLED = true;
  env.ASSISTANT_CHANNELS = [...CHANNELS];
};
const setSwitch = (assistantEnabled) => AppSetting.updateOne({ _id: 'global' }, { assistantEnabled }, { upsert: true });

// ---- allowLlm on every turn ----

test('TC-F14-221 allowLlm is true only when every condition holds: ASSISTANT_ENABLED, the admin switch, the user\'s "Trợ lý", the channel; each one closed alone closes it', async () => {
  const who = await newUser();
  const cases = [
    ['all open', async () => {}, true],
    ['ASSISTANT_ENABLED false', async () => { env.ASSISTANT_ENABLED = false; }, false],
    ['the admin switch off', () => setSwitch(false), false],
    ['the user\'s switch off', () => User.updateOne({ _id: who.id }, { assistantOn: false }), false],
    ['web not in ASSISTANT_CHANNELS', async () => { env.ASSISTANT_CHANNELS = ['telegram', 'zalo', 'whatsapp']; }, false],
    ['the admin switch on, which changes nothing', () => setSwitch(true), true],
  ];
  for (const [label, close, expected] of cases) {
    open();
    await AppSetting.deleteMany({});
    await User.updateOne({ _id: who.id }, { assistantOn: true });
    await close();
    expect((await ask(who)).status, label).toBe(200);
    expect([label, allowed()]).toEqual([label, expected]);
  }
});

test('TC-F14-221 on Telegram, Zalo and WhatsApp the channel list and the quota guard close it too: Zalo at 2,400 messages a month is off, at 2,399 on; the others are not counted', async () => {
  const who = await newUser();
  const send = (channel) => turn({ userId: who.id, channel, threadKey: `${channel}-chat`, requestId: `gate-${++n}`, text: 'tháng này thu bao nhiêu', language: 'vi' });
  const zaloSent = (sent) => ChannelUsage.updateOne({ platform: 'zalo', month: monthKey(new Date()) }, { sent }, { upsert: true });
  open();

  for (const channel of CHANNELS) {
    await send(channel);
    expect([channel, allowed()]).toEqual([channel, true]);
  }
  await zaloSent(2399);
  await send('zalo');
  expect(allowed()).toBe(true);
  await zaloSent(2400);
  await send('zalo');
  expect(allowed()).toBe(false);
  await send('telegram'); // Telegram has no quota
  expect(allowed()).toBe(true);

  env.ASSISTANT_CHANNELS = ['web', 'telegram'];
  for (const [channel, expected] of [['web', true], ['telegram', true], ['zalo', false], ['whatsapp', false]]) {
    await send(channel);
    expect([channel, allowed()]).toEqual([channel, expected]);
  }
});

test('TC-F14-221 a scheduled turn and a confirm turn carry the same gate, a user that no longer exists or a settings read that fails closes it, and none of that throws', async () => {
  const who = await newUser();
  const base = { userId: who.id, channel: 'telegram', threadKey: 'chat', text: undefined, language: 'vi' };
  open();
  await turn({ ...base, trigger: 'schedule', skill: 'ban_tin_toi', requestId: 'sched' });
  expect(allowed()).toBe(true);
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  await turn({ ...base, trigger: 'schedule', skill: 'ban_tin_toi', requestId: 'sched-off' });
  expect(allowed()).toBe(false);

  await turn({ ...base, userId: '64b0c0ffee0000000000dead', requestId: 'ghost' });
  expect(allowed()).toBe(false);

  await User.updateOne({ _id: who.id }, { assistantOn: true });
  vi.spyOn(AppSetting, 'findById').mockImplementation(() => {
    throw new Error('the database is down');
  });
  await turn({ ...base, requestId: 'broken' });
  expect(allowed()).toBe(false);
});

test('TC-F14-221 only a boolean goes to the agent: allowLlm is true or false, never a missing field, and the rest of the body is unchanged', async () => {
  const who = await newUser();
  await ask(who);
  expect(stub.calls.at(-1).body).toMatchObject({ trigger: 'chat', channel: 'web', threadKey: 'web', text: 'tháng này ăn uống hết bao nhiêu?', language: 'vi', allowLlm: false });
  expect(stub.calls.at(-1).authorization).toBe(`Bearer ${AGENT_SECRET}`);
});

// ---- the defaults keep the model off, the rules still answer ----

test('TC-F14-222 with ASSISTANT_ENABLED unset and the agent configured, a pipeline question still reaches the agent with allowLlm false and gets its answer, whatever the admin switch says', async () => {
  const who = await newUser();
  expect(env.ASSISTANT_ENABLED).toBe(false);
  const first = await ask(who);
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({ route: 'rules', text: 'Chi tiêu tháng này: 1.000.000 ₫' }); // the agent's template answer, not the help text of route "off"
  expect(allowed()).toBe(false);

  await setSwitch(true); // the admin turns the switch on: the environment still wins
  expect((await ask(who)).body.route).toBe('rules');
  expect(stub.calls).toHaveLength(2);
  expect(allowed()).toBe(false);
});

// ---- the global function, for receipts (T72) ----

test('TC-F14-223 globalGateOpen() is closed by ASSISTANT_ENABLED false or by the admin switch off, and does not look at the user, the channels or the quota', async () => {
  expect(await globalGateOpen()).toBe(false); // the default
  await setSwitch(true);
  expect(await globalGateOpen()).toBe(false); // the switch cannot open what the environment closed

  env.ASSISTANT_ENABLED = true;
  expect(await globalGateOpen()).toBe(true); // a switch on
  await setSwitch(false);
  expect(await globalGateOpen()).toBe(false);
  await AppSetting.deleteMany({});
  expect(await globalGateOpen()).toBe(true); // no row = the value of ASSISTANT_ENABLED

  // Closed for the user, for every channel and for Zalo's quota: still open here, because it is only the global part.
  const who = await newUser();
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  env.ASSISTANT_CHANNELS = ['telegram'];
  await ChannelUsage.create({ platform: 'zalo', month: monthKey(new Date()), sent: 3000 });
  expect(await globalGateOpen()).toBe(true);
});

test('TC-F14-223 a settings read that fails closes the global gate and does not throw', async () => {
  env.ASSISTANT_ENABLED = true;
  vi.spyOn(AppSetting, 'findById').mockImplementation(() => {
    throw new Error('the database is down');
  });
  expect(await globalGateOpen()).toBe(false);
});

// ---- the user's switch ----

test('TC-F14-224 PATCH /users/me saves assistantOn; a question afterwards is still answered by the agent with allowLlm false, and a new user starts with it on', async () => {
  const who = await newUser();
  expect(who.user.assistantOn).toBe(true); // a new account: on
  open();

  const off = await who.patch('/users/me', { assistantOn: false });
  expect([off.status, off.body.user.assistantOn]).toEqual([200, false]);
  expect((await who.get('/auth/me')).body.user.assistantOn).toBe(false);
  const answered = await ask(who);
  expect([answered.status, answered.body.route, allowed()]).toEqual([200, 'rules', false]);

  const on = await who.patch('/users/me', { assistantOn: true });
  expect(on.body.user.assistantOn).toBe(true);
  await ask(who);
  expect(allowed()).toBe(true);

  const other = await newUser(); // the switch is the user's own
  expect((await other.get('/auth/me')).body.user.assistantOn).toBe(true);
});

test('TC-F14-224 assistantOn must be a boolean (400), the fields of the earlier plan are ignored, it is sent with notify and nothing else changes, and an account saved before the field existed counts as on', async () => {
  const who = await newUser();
  for (const bad of ['no', 0, null, { on: false }]) {
    const res = await who.patch('/users/me', { assistantOn: bad });
    expect([JSON.stringify(bad), res.status, res.body.error?.code]).toEqual([JSON.stringify(bad), 400, 'VALIDATION_ERROR']);
  }
  const old = await who.patch('/users/me', { aiOptIn: true, aiGranted: true, assistantOn: false, notify: 'daily' });
  expect(old.status).toBe(200);
  expect(old.body.user).toMatchObject({ assistantOn: false, notify: 'daily', role: 'user' });
  const stored = await User.findById(who.id).lean();
  expect(stored).not.toHaveProperty('aiOptIn');
  expect(stored).not.toHaveProperty('aiGranted');

  await User.collection.updateOne({ _id: stored._id }, { $unset: { assistantOn: 1 } }); // a row from before T64
  open();
  expect((await who.get('/auth/me')).body.user.assistantOn).toBe(true);
  await ask(who);
  expect(allowed()).toBe(true);
  expect((await who.get('/assistant/thread')).body.ai.on).toBe(true);
});

// ---- the admin's runtime switch ----

test('TC-F14-225 /admin/assistant is for admins only: 401 without a token, 403 for a user on both calls, and a user\'s attempt changes nothing', async () => {
  const who = await newUser();
  expect([(await request(app).get('/api/admin/assistant')).status, (await request(app).patch('/api/admin/assistant').send({ assistantEnabled: true })).status]).toEqual([401, 401]);
  for (const res of [await who.get('/admin/assistant'), await who.patch('/admin/assistant', { assistantEnabled: true })]) {
    expect([res.status, res.body.error?.code]).toEqual([403, 'FORBIDDEN']);
  }
  expect(await AppSetting.countDocuments()).toBe(0);
});

test('TC-F14-225 GET and PATCH /admin/assistant: no row reads as the value of ASSISTANT_ENABLED; a change takes effect on the next question with no restart; one document holds it', async () => {
  const admin = await newAdmin();
  const who = await newUser();

  expect((await admin.get('/admin/assistant')).body).toEqual({ assistantEnabled: false, haikuEnabled: false, envEnabled: false }); // the defaults (haikuEnabled: T89)
  env.ASSISTANT_ENABLED = true;
  expect((await admin.get('/admin/assistant')).body).toEqual({ assistantEnabled: true, haikuEnabled: false, envEnabled: true }); // no row: the environment's value
  await ask(who);
  expect(allowed()).toBe(true);

  const off = await admin.patch('/admin/assistant', { assistantEnabled: false });
  expect([off.status, off.body]).toEqual([200, { assistantEnabled: false, haikuEnabled: false, envEnabled: true }]);
  await ask(who);
  expect(allowed()).toBe(false); // the very next question
  expect((await admin.get('/admin/assistant')).body.assistantEnabled).toBe(false);

  const on = await admin.patch('/admin/assistant', { assistantEnabled: true });
  expect(on.body).toEqual({ assistantEnabled: true, haikuEnabled: false, envEnabled: true });
  await ask(who);
  expect(allowed()).toBe(true);
  expect(await AppSetting.find().lean()).toEqual([expect.objectContaining({ _id: 'global', assistantEnabled: true })]);
});

test('TC-F14-225 with ASSISTANT_ENABLED false the admin can set the switch on, GET says so with envEnabled false, and the model stays off', async () => {
  const admin = await newAdmin();
  const who = await newUser();
  const res = await admin.patch('/admin/assistant', { assistantEnabled: true });
  expect(res.body).toEqual({ assistantEnabled: true, haikuEnabled: false, envEnabled: false });
  await ask(who);
  expect(allowed()).toBe(false);
});

test('TC-F14-225 PATCH /admin/assistant needs a boolean assistantEnabled (400); other fields are ignored; a failed call leaves the switch as it was', async () => {
  const admin = await newAdmin();
  env.ASSISTANT_ENABLED = true;
  for (const body of [{}, { assistantEnabled: 'false' }, { assistantEnabled: 0 }, { assistantEnabled: null }, { enabled: false }]) {
    const res = await admin.patch('/admin/assistant', body);
    expect([JSON.stringify(body), res.status, res.body.error?.code]).toEqual([JSON.stringify(body), 400, 'VALIDATION_ERROR']);
  }
  expect(await AppSetting.countDocuments()).toBe(0);
  const res = await admin.patch('/admin/assistant', { assistantEnabled: false, role: 'admin', _id: 'other' });
  expect(res.status).toBe(200);
  expect(await AppSetting.find().lean()).toEqual([expect.objectContaining({ _id: 'global', assistantEnabled: false })]);
});

// ---- ai.on in the drawer's thread ----

test('TC-F14-226 GET /assistant/thread: ai.on is false with no request to /health when the global gate, the user\'s switch, the channel or the agent itself is closed; true when all are open and vLLM is up', async () => {
  const who = await newUser();
  const on = async () => (await who.get('/assistant/thread')).body.ai;

  expect(await on()).toEqual({ on: false, remainingToday: 30 }); // the default: ASSISTANT_ENABLED unset
  open();
  await setSwitch(false);
  expect((await on()).on).toBe(false);
  await setSwitch(true);
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  expect((await on()).on).toBe(false);
  await User.updateOne({ _id: who.id }, { assistantOn: true });
  env.ASSISTANT_CHANNELS = ['telegram'];
  expect((await on()).on).toBe(false);
  env.ASSISTANT_CHANNELS = [...CHANNELS];
  env.AGENT_URL = undefined; // no agent service: nothing can run the model
  expect((await on()).on).toBe(false);
  expect(stub.healthCalls).toBe(0); // a closed gate never asks

  env.AGENT_URL = AGENT_URL;
  expect(await on()).toEqual({ on: true, remainingToday: 30 });
  expect(stub.healthCalls).toBe(1);
});

test('TC-F14-226 vLLM down in /health makes ai.on false; the answer is cached for 60 seconds, then asked again', async () => {
  const who = await newUser();
  const on = async () => (await who.get('/assistant/thread')).body.ai.on;
  open();

  stub.health = () => healthAnswer({ vllm: 'down' });
  expect(await on()).toBe(false);
  stub.health = () => healthAnswer(); // vLLM comes back, but the answer is kept for a minute
  later(30);
  expect(await on()).toBe(false);
  expect(stub.healthCalls).toBe(1);
  later(31);
  expect(await on()).toBe(true);
  expect(stub.healthCalls).toBe(2);
  later(59);
  expect(await on()).toBe(true);
  expect(stub.healthCalls).toBe(2); // still cached
  stub.health = () => healthAnswer({ vllm: 'down' });
  later(2);
  expect(await on()).toBe(false);
  expect(stub.healthCalls).toBe(3);
});

test('TC-F14-226 when /health fails (a 500, an error page, a refused connection) the settings alone decide: ai.on stays true, and the failure is cached for 60 seconds too', async () => {
  const who = await newUser();
  const on = async () => (await who.get('/assistant/thread')).body.ai.on;
  open();

  const failures = [() => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), () => new HttpResponse('<html>tunnel error</html>', { status: 502 }), () => HttpResponse.error()];
  for (const failure of failures) {
    stub.health = failure;
    const before = stub.healthCalls;
    expect(await on()).toBe(true);
    expect(await on()).toBe(true);
    expect(stub.healthCalls - before).toBe(1);
    later(61);
  }
  // Closed settings are still closed when /health fails: it can only turn a true into a false.
  await User.updateOne({ _id: who.id }, { assistantOn: false });
  expect(await on()).toBe(false);
});

test('TC-F14-226 a /health that does not answer within a short time (about 2 seconds) counts as failed: the thread still loads, with the settings alone', async () => {
  const who = await newUser();
  open();
  stub.health = () => delay('infinite');
  const started = performance.now();
  const res = await who.get('/assistant/thread');
  expect(res.body.ai.on).toBe(true);
  expect(performance.now() - started).toBeLessThan(4000);
}, 10_000);
