import mongoose from 'mongoose';
import { HttpResponse, delay, http } from 'msw';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { agentHealthRateLimit } from '../src/middleware/rateLimit.js';
import { TurnTrace } from '../src/models/TurnTrace.js';
import { User } from '../src/models/User.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub, healthAnswer } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Admin monitoring, part 2, errors and health (docs/02 §2.13.3 and §2.13.5, docs/04 §4.4 "Admin monitoring" and "GET /health/agent", docs/07 §7.11.2 TC-F16-16 (errors, health), 35 to 39):
// GET /api/health/agent, GET /api/admin/errors and GET /api/admin/health against a real MongoDB and a stub agent. Only the clock is faked (Date), so the 5-minute boxes are exact.
// Some tests here make 120 requests in a row or wait out the 2 s timeout of the agent check: on a busy host (load average 40 or more) the default 5 s is not enough, which is what BUG-049 was.
vi.setConfig({ testTimeout: 60_000 });
const stub = createAgentStub();
const NOW = new Date('2026-12-01T03:02:30.000Z');
const at = (time) => new Date(`2026-12-01T${time}:00.000Z`);
const DAY_BEFORE = (time) => new Date(`2026-11-30T${time}:00.000Z`);

beforeAll(async () => {
  await startTestDb();
  stub.listen();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // only Date: the 2 s timeouts and MongoDB's own timers stay real
});
afterEach(async () => {
  vi.useRealTimers();
  stub.reset();
  vi.restoreAllMocks();
  env.AGENT_URL = AGENT_URL;
  env.AGENT_SECRET = AGENT_SECRET;
  await clearTestDb();
  await resetLoginLimit();
  await agentHealthRateLimit.resetKey('127.0.0.1');
});
afterAll(async () => {
  stub.close();
  await stopTestDb();
});

const api = (accessToken) => {
  const call = (method) => (path, body) => request(app)[method](`/api${path}`).set('Authorization', `Bearer ${accessToken}`).send(body);
  return { get: call('get'), post: call('post') };
};

async function registerAdmin(overrides) {
  const account = await registerUser(overrides);
  await User.updateOne({ _id: account.user.id }, { role: 'admin' });
  const res = await refresh(account.cookie);
  return { ...account, ...res.body, cookie: refreshCookie(res) };
}
const adminApi = async () => api((await registerAdmin()).accessToken);

const checks = () => mongoose.connection.collection('agentHealthChecks');
const OK = { agentPublic: 'ok', agentLocal: 'ok', express: 'ok', mongo: 'ok', vllm: 'ok', embedder: 'ok' };
const row = (when, parts = {}, extra = {}) => ({ at: when, parts: { ...OK, ...parts }, ms: 80, ...extra });
// One row a minute from `from` to `to` (both "HH:MM" of 2026-12-01), the parts overridden by `parts(minute)`.
function minutes(from, to, parts = () => ({}), day = at) {
  const rows = [];
  for (let t = day(from).getTime(); t <= day(to).getTime(); t += 60_000) rows.push(row(new Date(t), parts(new Date(t))));
  return rows;
}

describe('TC-F16-36 GET /api/health/agent', () => {
  test('TC-F16-36 needs no login and answers only {agent, vllm}: the agent is ok when its /health answers 200, and vllm is its own field; nothing else leaks', async () => {
    stub.health = () => healthAnswer({ vllm: 'down', gpuFreeMb: 1234, model: 'secret-model-name' });
    const res = await request(app).get('/api/health/agent');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ agent: 'ok', vllm: 'down' });
    expect(JSON.stringify(res.body)).not.toMatch(/agent\.test|secret|gpu|model|embedder/i);
    expect(stub.healthCalls).toBe(1);
    stub.health = () => healthAnswer();
    expect((await request(app).get('/api/health/agent')).body).toEqual({ agent: 'ok', vllm: 'ok' });
    stub.health = () => ({ embedder: 'ok' }); // an agent that does not say: unknown, not ok
    expect((await request(app).get('/api/health/agent')).body).toEqual({ agent: 'ok', vllm: 'unknown' });
  });

  test.each([
    ['an error status', () => HttpResponse.json({ error: { code: 'INTERNAL' } }, { status: 500 })],
    ['a 502 page from the tunnel', () => new HttpResponse('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })],
    ['a stale URL: a 404 page', () => new HttpResponse('not found', { status: 404 })],
    ['a refused connection', () => HttpResponse.error()],
    ['a 200 that is not the agent\'s JSON', () => new HttpResponse('<html>hello</html>', { status: 200, headers: { 'content-type': 'text/html' } })],
  ])('TC-F16-36 %s: the agent is down and vllm unknown', async (_name, answer) => {
    stub.health = answer;
    const res = await request(app).get('/api/health/agent');
    expect([res.status, res.body]).toEqual([200, { agent: 'down', vllm: 'unknown' }]); // the route itself works: only the agent is down
  });

  test('TC-F16-36 an agent slower than 2 s is down', async () => {
    stub.health = async () => {
      await delay(2600);
      return healthAnswer();
    };
    const res = await request(app).get('/api/health/agent');
    expect(res.body).toEqual({ agent: 'down', vllm: 'unknown' });
  });

  test('TC-F16-36 with AGENT_URL unset it answers {agent: "not_configured"} and nothing else, and calls nothing', async () => {
    env.AGENT_URL = undefined;
    const res = await request(app).get('/api/health/agent');
    expect([res.status, res.body]).toEqual([200, { agent: 'not_configured' }]);
    expect(stub.healthCalls).toBe(0);
  });

  test('TC-F16-36 the agent\'s /health is open, so AGENT_SECRET is not needed and is never sent', async () => {
    env.AGENT_SECRET = undefined;
    const seen = [];
    stub.use(
      http.get(`${AGENT_URL}/health`, ({ request: sent }) => {
        seen.push(sent.headers.get('authorization'));
        return HttpResponse.json(healthAnswer());
      }),
    );
    const res = await request(app).get('/api/health/agent');
    expect(res.body.agent).toBe('ok');
    expect(seen).toEqual([null]);
  });
});

describe('TC-F16-37 its own limit', () => {
  test('TC-F16-37 120 calls a minute per IP: a burst of 10 passes, the 121st is 429 RATE_LIMITED', async () => {
    for (let i = 0; i < 10; i += 1) expect((await request(app).get('/api/health/agent')).status).toBe(200);
    for (let i = 10; i < 120; i += 1) expect((await request(app).get('/api/health/agent')).status, `call ${i + 1}`).toBe(200);
    const over = await request(app).get('/api/health/agent');
    expect([over.status, over.body.error?.code]).toEqual([429, 'RATE_LIMITED']);
  });

  test('TC-F16-37 it is not authRateLimit: ten failed logins block logins but not the health route, and a spent health limit does not block logins', async () => {
    for (let i = 0; i < 11; i += 1) await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password-1' });
    expect((await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password-1' })).status).toBe(429);
    expect((await request(app).get('/api/health/agent')).status).toBe(200);
    await resetLoginLimit();
    for (let i = 0; i < 121; i += 1) await request(app).get('/api/health/agent');
    expect((await request(app).get('/api/health/agent')).status).toBe(429);
    expect((await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password-1' })).status).toBe(401); // the login limit is its own
  });
});

describe('TC-F16-16 admin only (errors and health)', () => {
  test('TC-F16-16 a normal user gets 403 and no token 401 on /admin/errors and /admin/health', async () => {
    const user = api((await registerUser()).accessToken);
    const admin = await adminApi();
    for (const path of ['/admin/errors', '/admin/health']) {
      const res = await user.get(path);
      expect([res.status, res.body.error?.code], path).toEqual([403, 'FORBIDDEN']);
      const anon = await request(app).get(`/api${path}`);
      expect([anon.status, anon.body.error?.code], path).toEqual([401, 'UNAUTHENTICATED']);
      expect((await admin.get(path)).status, path).toBe(200);
    }
  });
});

// ---- /admin/errors ----

let n = 0;
function trace(extra = {}) {
  n += 1;
  return {
    turnId: `turn-${n}`, requestId: `req-${n}`, kind: 'turn', trigger: 'chat', channel: 'web', threadKey: 'web', language: 'vi', route: 'rules', skillCode: 'thu_chi_ky', retrieval: 'direct',
    model: null, promptTokens: 0, completionTokens: 0, ms: 100, status: 'ok', reason: null, degraded: [], configVersions: {}, actionId: null, bytes: 500, createdAt: at('02:00'),
    request: { text: `q${n}` }, response: {}, spans: [], ...extra,
  };
}
const failed = (status, reason, when, channel = 'web') => trace({ status, reason, channel, createdAt: at(when), route: null, skillCode: null });
const partial = (degraded, when, channel = 'web') => trace({ degraded, channel, createdAt: at(when) });

describe('TC-F16-35 GET /api/admin/errors', () => {
  async function seed() {
    await TurnTrace.insertMany([
      failed('AGENT_UNAVAILABLE', 'TypeError', '01:00', 'web'),
      failed('AGENT_UNAVAILABLE', 'TypeError', '02:30', 'telegram'),
      failed('AGENT_UNAVAILABLE', 'TypeError', '02:10', 'web'),
      failed('AGENT_UNAVAILABLE', 'status 502', '02:45'),
      failed('AGENT_BUSY', 'Busy', '01:30', 'zalo'),
      failed('AGENT_BUSY', 'Busy', '01:31', 'zalo'),
      partial([{ node: 'generate_answer', reason: 'ModelFailed: timeout' }], '02:20', 'web'),
      partial([{ node: 'generate_answer', reason: 'ModelFailed: timeout' }, { node: 'act', reason: 'get_budgets: TIMEOUT' }], '02:50', 'telegram'),
      ...Array.from({ length: 4 }, () => trace({ createdAt: at('02:05') })), // plain ok turns
      trace({ createdAt: DAY_BEFORE('02:00'), status: 'INTERNAL', reason: 'ValueError' }), // 25 hours ago: outside the default range
    ]);
  }

  test('TC-F16-35 failed traces grouped by status + reason, degraded spans by node + reason, the default range 24 h: count, first and last seen, channels; the three cards', async () => {
    await seed();
    const admin = await adminApi();
    const res = await admin.get('/admin/errors');
    expect(res.status).toBe(200);
    expect(res.body.from).toBe('2026-11-30T03:02:30.000Z');
    expect(res.body.to).toBe('2026-12-01T03:02:30.000Z');
    expect(res.body.failed).toEqual([
      { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', count: 3, firstSeen: at('01:00').toISOString(), lastSeen: at('02:30').toISOString(), channels: ['telegram', 'web'] },
      { status: 'AGENT_BUSY', reason: 'Busy', count: 2, firstSeen: at('01:30').toISOString(), lastSeen: at('01:31').toISOString(), channels: ['zalo'] },
      { status: 'AGENT_UNAVAILABLE', reason: 'status 502', count: 1, firstSeen: at('02:45').toISOString(), lastSeen: at('02:45').toISOString(), channels: ['web'] },
    ]);
    expect(res.body.degraded).toEqual([
      { node: 'generate_answer', reason: 'ModelFailed: timeout', count: 2, firstSeen: at('02:20').toISOString(), lastSeen: at('02:50').toISOString(), channels: ['telegram', 'web'] },
      { node: 'act', reason: 'get_budgets: TIMEOUT', count: 1, firstSeen: at('02:50').toISOString(), lastSeen: at('02:50').toISOString(), channels: ['telegram'] },
    ]);
    // 6 failed of 12 traces in range (6 failed, 2 partial, 4 plain); the 25-hour-old trace is outside.
    expect(res.body.summary).toEqual({ errors: 6, errorRate: 0.5, top: { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', count: 3 } });
  });

  test('TC-F16-35 from and to set the range; a range with no traces is an empty answer, not an error', async () => {
    await seed();
    const admin = await adminApi();
    const wide = (await admin.get(`/admin/errors?from=${DAY_BEFORE('00:00').toISOString()}&to=${NOW.toISOString()}`)).body;
    expect(wide.summary.errors).toBe(7);
    expect(wide.failed.find((one) => one.reason === 'ValueError')).toMatchObject({ status: 'INTERNAL', count: 1 });
    const narrow = (await admin.get(`/admin/errors?from=${at('02:25').toISOString()}&to=${at('02:40').toISOString()}`)).body;
    expect(narrow.failed.map((one) => [one.status, one.reason, one.count])).toEqual([['AGENT_UNAVAILABLE', 'TypeError', 1]]);
    expect(narrow.summary).toEqual({ errors: 1, errorRate: 1, top: { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', count: 1 } });
    const none = (await admin.get(`/admin/errors?from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z`)).body;
    expect(none).toMatchObject({ failed: [], degraded: [], summary: { errors: 0, errorRate: 0, top: null } });
  });

  test('TC-F16-35 "See traces": a failed group opens the list by status + reason, a degraded group by node + reason, each finding exactly its own traces', async () => {
    await seed();
    const admin = await adminApi();
    const found = async (query) => (await admin.get(`/admin/traces?${new URLSearchParams(query)}`)).body.items.map((item) => [item.status, item.reason, item.degradedCount]);
    expect(await found({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError' })).toHaveLength(3); // the 01:00, 02:10 and 02:30 traces; the 25-hour-old INTERNAL one is another group
    expect(await found({ node: 'generate_answer', reason: 'ModelFailed: timeout' })).toEqual([['ok', null, 2], ['ok', null, 1]]); // newest first
    expect(await found({ node: 'act', reason: 'get_budgets: TIMEOUT' })).toEqual([['ok', null, 2]]);
    expect(await found({ node: 'act', reason: 'ModelFailed: timeout' })).toEqual([]); // the same part, another reason: not this group
    expect(await found({ node: 'generate_answer' })).toHaveLength(2); // a node alone still works
    expect(await found({ reason: 'ModelFailed: timeout' })).toEqual([]); // a reason alone is the trace's own reason
  });

  test('TC-F16-35 a bad date, or a range that ends before it starts, is 400 VALIDATION_ERROR', async () => {
    const admin = await adminApi();
    for (const query of ['?from=yesterday', '?to=nope', `?from=${NOW.toISOString()}&to=${at('01:00').toISOString()}`]) {
      const res = await admin.get(`/admin/errors${query}`);
      expect([res.status, res.body.error?.code], query).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  test('TC-F16-35 it is one aggregation on turnTraces: no collection of its own, and nothing is written', async () => {
    await seed();
    await (await adminApi()).get('/admin/errors');
    const names = (await mongoose.connection.db.listCollections().toArray()).map((one) => one.name);
    expect(names.filter((name) => /error/i.test(name))).toEqual([]);
    expect(await TurnTrace.countDocuments()).toBe(13); // 12 in range and the old one: nothing written, nothing removed
  });
});

// ---- /admin/health ----

const live = () => healthAnswer({ vllm: 'ok', embedder: 'ok' });

describe('TC-F16-38 GET /api/admin/health', () => {
  async function seed() {
    await checks().insertMany([
      ...minutes('08:00', '09:00', () => ({}), DAY_BEFORE), // 19 hours ago: inside the 24 h and the 7 days
      ...minutes('01:00', '03:02', (when) => {
        const minute = when.getUTCHours() * 60 + when.getUTCMinutes();
        return minute >= 130 && minute <= 134 ? { agentPublic: 'down' } : minute === 137 ? { agentPublic: 'down' } : {}; // 02:10 to 02:14 all down, 02:17 one of five
      }),
      row(new Date('2026-11-28T12:00:00.000Z')), // three days ago: only in the 7 days
      row(new Date('2026-11-28T12:01:00.000Z'), { agentPublic: 'down' }),
    ]);
  }

  test('TC-F16-38 now: express, mongo, agent (live, through the public URL), agentLocal (the newest row, with its time), vllm and embedder, each with its last good check', async () => {
    await seed();
    stub.health = live;
    const res = await (await adminApi()).get('/admin/health');
    expect(res.status).toBe(200);
    const now = NOW.toISOString();
    expect(res.body.now).toEqual({
      express: { state: 'ok', lastGoodAt: now },
      mongo: { state: 'ok', lastGoodAt: now },
      agent: { state: 'ok', lastGoodAt: now },
      agentLocal: { state: 'ok', lastGoodAt: at('03:02').toISOString(), checkedAt: at('03:02').toISOString() },
      vllm: { state: 'ok', lastGoodAt: now },
      embedder: { state: 'ok', lastGoodAt: now },
    });
    expect(stub.healthCalls).toBe(1); // opening the page runs one live check
  });

  test('TC-F16-38 a dead agent is 200 with red parts: the agent is down, vLLM and the embedder unknown, each with the time of its last good check from the rows', async () => {
    await seed();
    stub.health = () => HttpResponse.error();
    const res = await (await adminApi()).get('/admin/health');
    expect(res.status).toBe(200);
    expect(res.body.now.agent).toEqual({ state: 'down', lastGoodAt: at('03:02').toISOString() });
    expect(res.body.now.vllm).toEqual({ state: 'unknown', lastGoodAt: at('03:02').toISOString() });
    expect(res.body.now.embedder).toEqual({ state: 'unknown', lastGoodAt: at('03:02').toISOString() });
    expect(res.body.now.express.state).toBe('ok');
    expect(res.body.now.agentLocal.state).toBe('ok'); // the GPU host's own check says the agent itself is fine: the tunnel or the URL is what died
  });

  test('TC-F16-38 the agent answering an error, or slower than 2 s, is down; vLLM and the embedder take the fields its /health returns when it answers', async () => {
    const admin = await adminApi();
    stub.health = () => HttpResponse.json({ error: { code: 'INTERNAL' } }, { status: 500 });
    expect((await admin.get('/admin/health')).body.now.agent.state).toBe('down');
    stub.health = async () => {
      await delay(2600);
      return live();
    };
    expect((await admin.get('/admin/health')).body.now.agent.state).toBe('down');
    stub.health = () => healthAnswer({ vllm: 'down', embedder: 'ok' });
    const res = (await admin.get('/admin/health')).body.now;
    expect([res.agent.state, res.vllm.state, res.embedder.state]).toEqual(['ok', 'down', 'ok']);
    expect(res.vllm.lastGoodAt).toBeNull(); // no row ever said ok: there is no last good check
  });

  test('TC-F16-38 with AGENT_URL unset the agent, vLLM and the embedder are unknown, and nothing is called', async () => {
    env.AGENT_URL = undefined;
    await seed();
    const res = await (await adminApi()).get('/admin/health');
    expect([res.body.now.agent.state, res.body.now.vllm.state, res.body.now.embedder.state]).toEqual(['unknown', 'unknown', 'unknown']);
    expect(stub.healthCalls).toBe(0);
  });

  test('TC-F16-38 with no row yet, agentLocal is unknown with no time, and the page still answers', async () => {
    stub.health = live;
    const res = await (await adminApi()).get('/admin/health');
    expect(res.status).toBe(200);
    expect(res.body.now.agentLocal).toEqual({ state: 'unknown', lastGoodAt: null, checkedAt: null });
    expect(res.body.history.agent).toHaveLength(288);
    expect(res.body.history.agent.every((box) => box.state === 'none')).toBe(true);
    expect(res.body.uptime.agent).toEqual({ h24: null, d7: null });
  });

  test('TC-F16-38 history: 288 boxes of 5 minutes per part, the last one holding now; ok, partial (some failed), down (all failed) and none (no row)', async () => {
    await seed();
    stub.health = live;
    const { history } = (await (await adminApi()).get('/admin/health')).body;
    expect(Object.keys(history)).toEqual(['express', 'mongo', 'agent', 'agentLocal', 'vllm', 'embedder']);
    const agent = history.agent;
    expect(agent).toHaveLength(288);
    expect(agent[0].at).toBe('2026-11-30T03:05:00.000Z');
    expect(agent.at(-1)).toEqual({ at: '2026-12-01T03:00:00.000Z', state: 'ok' });
    const state = (time) => agent.find((box) => box.at === at(time).toISOString()).state;
    expect([state('00:55'), state('01:00'), state('02:05'), state('02:10'), state('02:15'), state('02:20'), state('03:00')]).toEqual(['none', 'ok', 'ok', 'down', 'partial', 'ok', 'ok']);
    expect(agent.find((box) => box.at === DAY_BEFORE('08:00').toISOString()).state).toBe('ok');
    expect(history.express.every((box) => box.state === 'ok' || box.state === 'none')).toBe(true);
  });

  test('TC-F16-38 an unknown check is not a failure: a part whose boxes hold only unknown rows is grey, and one with ok and unknown rows is green', async () => {
    await checks().insertMany(minutes('02:00', '02:09', (when) => (when.getUTCMinutes() < 5 ? { vllm: 'unknown', embedder: 'unknown' } : { vllm: when.getUTCMinutes() === 5 ? 'unknown' : 'ok' })));
    stub.health = live;
    const { history, uptime } = (await (await adminApi()).get('/admin/health')).body;
    const box = (part, time) => history[part].find((one) => one.at === at(time).toISOString()).state;
    expect([box('vllm', '02:00'), box('vllm', '02:05')]).toEqual(['none', 'ok']);
    expect(uptime.vllm).toEqual({ h24: 100, d7: 100 }); // unknown counts neither way
  });

  test('TC-F16-38 uptime % for 24 h and 7 days from the rows: ok ÷ (ok + down)', async () => {
    await seed();
    stub.health = live;
    const { uptime } = (await (await adminApi()).get('/admin/health')).body;
    // 24 h: 61 rows yesterday + 123 today = 184 rows, 6 down (02:10 to 02:14 and 02:17): 178 / 184. 7 days: two more rows, one of them down: 179 / 186.
    expect(uptime.agent).toEqual({ h24: 96.74, d7: 96.24 });
    expect(uptime.express).toEqual({ h24: 100, d7: 100 });
    expect(Object.keys(uptime)).toEqual(['express', 'mongo', 'agent', 'agentLocal', 'vllm', 'embedder']);
  });

  test('TC-F16-38 Express writes nothing to agentHealthChecks: it only reads', async () => {
    await seed();
    stub.health = live;
    const before = await checks().countDocuments();
    await (await adminApi()).get('/admin/health');
    expect(await checks().countDocuments()).toBe(before);
  });
});

describe('TC-F16-38 the heals', () => {
  test('TC-F16-38 the times the tunnel was healed in the last 24 hours (the `healed` of a row, copied by monitor) come back oldest first, and none is an empty list', async () => {
    stub.health = live;
    const admin = await adminApi();
    expect((await admin.get('/admin/health')).body.healed).toEqual([]);
    await checks().insertMany([
      ...minutes('02:00', '02:30'),
      row(at('02:31'), {}, { healed: at('02:29') }),
      row(at('02:32'), {}),
      row(at('02:40'), {}, { healed: at('02:38') }),
      row(DAY_BEFORE('01:00'), {}, { healed: DAY_BEFORE('00:59') }), // more than 24 hours ago: not listed
    ]);
    expect((await admin.get('/admin/health')).body.healed).toEqual([at('02:29').toISOString(), at('02:38').toISOString()]);
  });
});

describe('TC-F16-38 only a heal of the last 24 hours is a heal', () => {
  test('TC-F16-38 monitor copies the newest line of the heal file into a row after every restart, so a row of today can carry the time of a heal of days ago: it is not in the list', async () => {
    stub.health = live;
    const admin = await adminApi();
    await checks().insertOne(row(at('03:00'), {}, { healed: new Date('2026-11-27T10:00:00.000Z') })); // the reviewer's case: a heal four days ago
    expect((await admin.get('/admin/health')).body.healed).toEqual([]);
  });

  test('TC-F16-38 the edge: a heal 23 hours old is listed, one 25 hours old is not, even when both rows are inside the strip', async () => {
    stub.health = live;
    const admin = await adminApi();
    await checks().insertMany([
      row(at('03:00'), {}, { healed: new Date('2026-11-30T02:00:00.000Z') }), // 25 h 2 min before now
      row(at('03:01'), {}, { healed: new Date('2026-11-30T04:10:00.000Z') }), // 22 h 52 min before now
      row(at('03:02'), {}, { healed: new Date('2026-12-01T02:59:00.000Z') }),
    ]);
    expect((await admin.get('/admin/health')).body.healed).toEqual(['2026-11-30T04:10:00.000Z', '2026-12-01T02:59:00.000Z']);
  });
});

describe('TC-F16-39 the banner', () => {
  test('TC-F16-39 no row for 5 minutes or more: no_data, with the time of the last row', async () => {
    stub.health = live;
    const admin = await adminApi();
    expect((await admin.get('/admin/health')).body.banner).toEqual({ kind: 'no_data', since: null }); // nothing ever arrived
    await checks().insertMany(minutes('02:30', '02:57')); // the last row is 5 m 30 s old
    expect((await admin.get('/admin/health')).body.banner).toEqual({ kind: 'no_data', since: at('02:57').toISOString() });
    await checks().insertOne(row(at('03:00'))); // 2 m 30 s old: data is flowing again
    expect((await admin.get('/admin/health')).body.banner).toBeNull();
  });

  test('TC-F16-39 the agent unreachable for 5 minutes or more: agent_down since the first failing row of the streak; less than that, or a streak a good row broke, is no banner', async () => {
    stub.health = live;
    const admin = await adminApi();
    const down = (from, to) => minutes(from, to, () => ({ agentPublic: 'down' }));
    await checks().insertMany([...minutes('02:00', '02:49'), ...down('02:50', '03:02')]); // 12 minutes down, newest row 30 s old
    expect((await admin.get('/admin/health')).body.banner).toEqual({ kind: 'agent_down', since: at('02:50').toISOString() });
    await clearTestDb();
    await checks().insertMany([...minutes('02:00', '02:56'), ...down('02:57', '03:02')]); // 5 minutes of rows, the first one 5 m 30 s ago
    expect((await adminApi().then((one) => one.get('/admin/health'))).body.banner).toEqual({ kind: 'agent_down', since: at('02:57').toISOString() });
    await clearTestDb();
    await checks().insertMany([...minutes('02:00', '02:59'), ...down('03:00', '03:02')]); // down for 3 minutes only
    expect((await adminApi().then((one) => one.get('/admin/health'))).body.banner).toBeNull();
    await clearTestDb();
    await checks().insertMany([...down('02:30', '02:50'), ...minutes('02:51', '03:02')]); // it came back: the old streak is over
    expect((await adminApi().then((one) => one.get('/admin/health'))).body.banner).toBeNull();
  });

  test('TC-F16-39 an agentPublic that is unknown (AGENT_URL unset in production) is not an outage', async () => {
    stub.health = live;
    await checks().insertMany(minutes('02:30', '03:02', () => ({ agentPublic: 'unknown' })));
    expect((await (await adminApi()).get('/admin/health')).body.banner).toBeNull();
  });
});
