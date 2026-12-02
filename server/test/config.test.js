import mongoose from 'mongoose';
import { HttpResponse, http } from 'msw';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { AGENT_SECRET, AGENT_URL, createAgentStub } from './helpers/agent-stub.js';
import { refresh, refreshCookie, registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// Admin monitoring, part 2, versioned config (docs/02 §2.13.4, docs/04 §4.4 "Admin monitoring", docs/07 §7.11.2 TC-F16-16 (config), 59 to 61): the admin routes read the versions from
// Mongo and send every save and every roll back to the agent, which is the only writer (a stub agent here). Express writes nothing to agent*.
vi.setConfig({ testTimeout: 30_000 }); // a busy host (load average 40 or more) needs more than the default 5 s (BUG-049)
const stub = createAgentStub();
const AGENT_ID = '65f0c0ffee0c0ffee0c0ffee';

beforeAll(async () => {
  await startTestDb();
  stub.listen();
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

const versions = () => mongoose.connection.collection('agentConfigVersions');
const at = (minute) => new Date(Date.UTC(2026, 11, 1, 3, minute));
const zero = (kind, key, body) => ({ kind, key, version: 0, body, active: false, note: null, authorId: null, createdAt: at(0) });
const saved = (kind, key, version, body, extra = {}) => ({ kind, key, version, body, active: false, note: `ghi chú ${version}`, authorId: null, createdAt: at(version * 10), ...extra });
const SKILL = { enabled: true, description: 'Số dư ví', examples: ['momo còn bao nhiêu'], triggers: ['số dư'], pairs: [], followups: [{ vi: 'a', en: 'a' }, { vi: 'b', en: 'b' }], templates: { vi: { answer: 'Số dư {period}:\n{facts}', sources: 'Giao dịch đã xác nhận {range}' }, en: { answer: 'Balance {period}:\n{facts}', sources: 'Confirmed transactions {range}' } }, maxSteps: 4 };

// What the agent writes on start (version 0) and what it keeps in agentSkills and agentTools, so the pages can show them with Express reading Mongo only.
async function seed() {
  await versions().insertMany([
    zero('prompt', 'generate_answer', 'Bạn viết lại [[f1]].'),
    zero('prompt', 'decide', 'Bạn chọn kỹ năng.'),
    zero('skill', 'so_du_vi', SKILL),
    zero('skill', 'thu_chi_ky', { ...SKILL, description: 'Thu chi' }),
    zero('tool', 'get_wallet_balances', { enabled: true, timeoutMs: 5000 }),
    zero('tool', 'get_budgets', { enabled: true, timeoutMs: 5000 }),
  ]);
  await mongoose.connection.collection('agentSkills').insertMany([
    { code: 'so_du_vi', userId: null, labelVi: 'Số dư ví', labelEn: 'Wallet balance', mode: 'pipeline', enabled: true, tools: [{ name: 'get_wallet_balances', ord: 1 }], embedding: [0.1, 0.2] },
    { code: 'thu_chi_ky', userId: null, labelVi: 'Thu chi', labelEn: 'Income and spending', mode: 'agent', enabled: true, tools: [{ name: 'get_wallet_balances', ord: 1 }, { name: 'get_budgets', ord: 2 }], embedding: [0.3] },
  ]);
  await mongoose.connection.collection('agentTools').insertMany([
    { name: 'get_wallet_balances', description: 'Balances of the wallets', parameters: { type: 'object', properties: { walletIds: { type: 'array' } } }, sideEffect: 'read', timeoutMs: 5000, enabled: true, embedding: [0.5] },
    { name: 'get_budgets', description: 'Budgets', parameters: { type: 'object', properties: {} }, sideEffect: 'read', timeoutMs: 5000, enabled: true, embedding: [0.6] },
  ]);
}

describe('TC-F16-16 admin only (config)', () => {
  test('TC-F16-16 a normal user gets 403 and no token 401 on every config route, GET and POST', async () => {
    const user = api((await registerUser()).accessToken);
    const admin = api((await registerAdmin()).accessToken);
    await seed();
    const routes = [
      ['get', '/admin/config/prompt'],
      ['get', '/admin/config/prompt/decide/versions'],
      ['post', '/admin/config/prompt/decide'],
      ['post', '/admin/config/prompt/decide/activate'],
    ];
    for (const [method, path] of routes) {
      const res = await user[method](path, { body: 'x', version: 0 });
      expect([res.status, res.body.error?.code], `${method} ${path}`).toEqual([403, 'FORBIDDEN']);
      const anon = await request(app)[method](`/api${path}`).send({ body: 'x', version: 0 });
      expect([anon.status, anon.body.error?.code], `${method} ${path}`).toEqual([401, 'UNAUTHENTICATED']);
    }
    expect((await admin.get('/admin/config/prompt')).status).toBe(200);
  });
});

describe('TC-F16-60 the lists and the versions are read from Mongo', () => {
  test('TC-F16-60 GET /admin/config/:kind lists one item per key with its computed activeVersion (0 until a saved version is active) and its last change', async () => {
    await seed();
    await versions().insertMany([
      saved('prompt', 'generate_answer', 1, 'Bản 1 [[f1]]'),
      saved('prompt', 'generate_answer', 2, 'Bản 2 [[f1]]', { active: true }),
      saved('skill', 'so_du_vi', 1, { ...SKILL, enabled: false }), // saved but not active
    ]);
    const admin = api((await registerAdmin()).accessToken);
    const prompts = (await admin.get('/admin/config/prompt')).body;
    expect(prompts.items.map((item) => item.key)).toEqual(['decide', 'generate_answer']);
    expect(prompts.items.find((item) => item.key === 'decide')).toMatchObject({ activeVersion: 0, versions: 0, updatedAt: at(0).toISOString() });
    expect(prompts.items.find((item) => item.key === 'generate_answer')).toMatchObject({ activeVersion: 2, versions: 2, updatedAt: at(20).toISOString() });
    const skills = (await admin.get('/admin/config/skill')).body.items;
    expect(skills.find((item) => item.key === 'so_du_vi')).toMatchObject({ activeVersion: 0, versions: 1, mode: 'pipeline', labelVi: 'Số dư ví', labelEn: 'Wallet balance', tools: ['get_wallet_balances'] });
    expect(skills.find((item) => item.key === 'thu_chi_ky')).toMatchObject({ mode: 'agent', tools: ['get_wallet_balances', 'get_budgets'] });
    expect(JSON.stringify(skills)).not.toContain('embedding'); // what the agent keeps for routing never leaves
    // The list's switch shows the saved switch of the version in use: version 0's until a saved version is active, then that one's.
    expect(skills.map((item) => [item.key, item.enabled])).toEqual([['so_du_vi', true], ['thu_chi_ky', true]]);
    expect('enabled' in prompts.items[0]).toBe(false);
    await versions().updateOne({ kind: 'skill', key: 'so_du_vi', version: 1 }, { $set: { active: true } });
    expect((await admin.get('/admin/config/skill')).body.items.find((item) => item.key === 'so_du_vi')).toMatchObject({ activeVersion: 1, enabled: false });
  });

  test('TC-F16-60 a tool shows its parameters, sideEffect and the skills that use it, read-only', async () => {
    await seed();
    const admin = api((await registerAdmin()).accessToken);
    const tools = (await admin.get('/admin/config/tool')).body.items;
    expect(tools.find((item) => item.key === 'get_wallet_balances')).toEqual({
      key: 'get_wallet_balances', activeVersion: 0, versions: 0, updatedAt: at(0).toISOString(), enabled: true, description: 'Balances of the wallets', sideEffect: 'read',
      parameters: { type: 'object', properties: { walletIds: { type: 'array' } } }, skills: ['so_du_vi', 'thu_chi_ky'],
    });
    expect(tools.find((item) => item.key === 'get_budgets').skills).toEqual(['thu_chi_ky']);
    expect(JSON.stringify(tools)).not.toContain('embedding');
  });

  test('TC-F16-60 the versions of a key: newest first with version 0 "from code" last, each with its body, note, author and time; activeVersion is 0 when no saved version is active', async () => {
    await seed();
    const author = await registerAdmin({ name: 'Minh Quản Trị' });
    await versions().insertMany([
      saved('prompt', 'generate_answer', 1, 'Bản 1 [[f1]]', { authorId: new mongoose.Types.ObjectId(author.user.id) }),
      saved('prompt', 'generate_answer', 2, 'Bản 2 [[f1]]'),
    ]);
    const admin = api(author.accessToken);
    const res = await admin.get('/admin/config/prompt/generate_answer/versions');
    expect(res.status).toBe(200);
    expect(res.body.activeVersion).toBe(0); // none of the saved ones is active: the file is in use
    expect(res.body.items.map((item) => item.version)).toEqual([2, 1, 0]);
    expect(res.body.items[2]).toMatchObject({ version: 0, body: 'Bạn viết lại [[f1]].', note: null, authorId: null, authorName: null, active: false });
    expect(res.body.items[1]).toMatchObject({ version: 1, body: 'Bản 1 [[f1]]', note: 'ghi chú 1', authorId: author.user.id, authorName: 'Minh Quản Trị', createdAt: at(10).toISOString() });
    await versions().updateOne({ kind: 'prompt', key: 'generate_answer', version: 1 }, { $set: { active: true } }); // a roll back to 1: it is the one in use
    expect((await admin.get('/admin/config/prompt/generate_answer/versions')).body).toMatchObject({ activeVersion: 1 });
    const skill = (await admin.get('/admin/config/skill/so_du_vi/versions')).body;
    expect(skill.items).toHaveLength(1);
    expect(skill.items[0].body.templates.vi).toEqual({ answer: 'Số dư {period}:\n{facts}', sources: 'Giao dịch đã xác nhận {range}' }); // a skill's templates are read from version 0: agentSkills does not hold them
  });

  test('TC-F16-60 an unknown key is 404 NOT_FOUND; a bad kind or key is 400 VALIDATION_ERROR', async () => {
    await seed();
    const admin = api((await registerAdmin()).accessToken);
    const missing = await admin.get('/admin/config/prompt/nothing/versions');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'NOT_FOUND']);
    for (const path of ['/admin/config/widget', '/admin/config/widget/x/versions', '/admin/config/prompt/' + 'k'.repeat(101) + '/versions', '/admin/config/prompt/a%20b/versions']) {
      const res = await admin.get(path);
      expect([res.status, res.body.error?.code], path).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  test('TC-F16-60 an empty collection (the agent has not started yet) lists nothing and is not an error', async () => {
    const admin = api((await registerAdmin()).accessToken);
    expect((await admin.get('/admin/config/prompt')).body).toEqual({ items: [] });
  });
});

describe('TC-F16-59 saving goes through the agent', () => {
  const confirmed = (extra = {}) => ({ kind: 'prompt', key: 'decide', version: 1, body: 'Bản mới', active: true, note: 'thử', authorId: AGENT_ID, createdAt: at(30).toISOString(), ...extra });
  function agentConfig(handler) {
    const calls = [];
    stub.use(
      http.post(`${AGENT_URL}/v1/config`, async ({ request: sent }) => {
        calls.push({ authorization: sent.headers.get('authorization'), body: await sent.json() });
        return handler(calls.at(-1));
      }),
    );
    return calls;
  }

  test('TC-F16-59 POST /admin/config/:kind/:key sends the draft to the agent with the bearer secret and the admin\'s id, and answers 201 with the new version', async () => {
    const account = await registerAdmin();
    const calls = agentConfig(() => HttpResponse.json(confirmed({ authorId: account.user.id })));
    const res = await api(account.accessToken).post('/admin/config/prompt/decide', { body: 'Bản mới', note: 'thử' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ version: 1, body: 'Bản mới', active: true, note: 'thử', authorId: account.user.id, createdAt: at(30).toISOString() });
    expect(calls).toEqual([{ authorization: `Bearer ${AGENT_SECRET}`, body: { kind: 'prompt', key: 'decide', body: 'Bản mới', note: 'thử', authorId: account.user.id } }]);
    // A skill and a tool carry their fields as the body.
    const more = agentConfig(() => HttpResponse.json(confirmed({ kind: 'tool', key: 'get_budgets', body: { enabled: false, timeoutMs: 5000 } })));
    const tool = await api(account.accessToken).post('/admin/config/tool/get_budgets', { body: { enabled: false, timeoutMs: 5000 } });
    expect(tool.status).toBe(201);
    expect(more[0].body).toEqual({ kind: 'tool', key: 'get_budgets', body: { enabled: false, timeoutMs: 5000 }, authorId: account.user.id });
  });

  test('TC-F16-59 the agent\'s 422 comes back as CONFIG_INVALID with its reason and details, and nothing is saved', async () => {
    const admin = api((await registerAdmin()).accessToken);
    agentConfig(() => HttpResponse.json({ error: { code: 'CONFIG_INVALID', message: 'the prompt lost [[f1]]: every placeholder of the version in the code must stay', details: [{ field: 'body', issue: 'x' }] } }, { status: 422 }));
    const res = await admin.post('/admin/config/prompt/generate_answer', { body: 'thiếu chỗ cho số' });
    expect([res.status, res.body.error.code]).toEqual([422, 'CONFIG_INVALID']);
    expect(res.body.error.message).toBe('the prompt lost [[f1]]: every placeholder of the version in the code must stay');
    expect(res.body.error.details).toEqual([{ field: 'body', issue: 'x' }]);
    expect(await versions().countDocuments()).toBe(0);
  });

  test.each([
    ['a refused connection', () => HttpResponse.error()],
    ['a 502 page from the tunnel', () => new HttpResponse('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })],
    ['a 500', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })],
    ['a wrong secret (401)', () => HttpResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 })],
    ['a body the agent refuses before handling it (422 VALIDATION_ERROR)', () => HttpResponse.json({ error: { code: 'VALIDATION_ERROR', message: 'x' } }, { status: 422 })],
    ['a 200 that is not the version', () => HttpResponse.json({ nothing: true })],
  ])('TC-F16-59 with %s the save is 503 AGENT_UNAVAILABLE and nothing changes', async (_name, answer) => {
    const admin = api((await registerAdmin()).accessToken);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    agentConfig(answer);
    const res = await admin.post('/admin/config/prompt/decide', { body: 'Bản mới' });
    expect([res.status, res.body.error.code]).toEqual([503, 'AGENT_UNAVAILABLE']);
    expect(await versions().countDocuments()).toBe(0);
  });

  test('TC-F16-59 an agent that does not answer in time is 503 AGENT_UNAVAILABLE and the message holds none of the draft', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    agentConfig(() => HttpResponse.error());
    const res = await admin.post('/admin/config/prompt/decide', { body: 'SENTINEL-draft-text' });
    expect(res.status).toBe(503);
    expect(`${JSON.stringify(res.body)} ${warn.mock.calls.flat().join(' ')}`).not.toContain('SENTINEL'); // the log holds the class only
  });

  test('TC-F16-59 an unknown key is the agent\'s 404 NOT_FOUND; with no AGENT_URL or AGENT_SECRET it is 503 FEATURE_NOT_CONFIGURED and nothing is called', async () => {
    const admin = api((await registerAdmin()).accessToken);
    agentConfig(() => HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 }));
    expect((await admin.post('/admin/config/prompt/nothing', { body: 'x' })).body.error.code).toBe('NOT_FOUND');
    env.AGENT_SECRET = undefined;
    const calls = agentConfig(() => HttpResponse.json(confirmed()));
    const res = await admin.post('/admin/config/prompt/decide', { body: 'x' });
    expect([res.status, res.body.error.code]).toEqual([503, 'FEATURE_NOT_CONFIGURED']);
    expect(calls).toEqual([]);
  });

  test('TC-F16-59 a bad kind, key, body shape or note is 400 VALIDATION_ERROR and never reaches the agent', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const calls = agentConfig(() => HttpResponse.json(confirmed()));
    const cases = [
      ['/admin/config/widget/decide', { body: 'x' }],
      ['/admin/config/prompt/a%20b', { body: 'x' }],
      ['/admin/config/prompt/decide', {}], // no body
      ['/admin/config/prompt/decide', { body: { not: 'text' } }], // a prompt is text
      ['/admin/config/prompt/decide', { body: 'x'.repeat(100_001) }],
      ['/admin/config/skill/so_du_vi', { body: 'text, not fields' }], // a skill is an object
      ['/admin/config/tool/get_budgets', { body: ['enabled'] }],
      ['/admin/config/prompt/decide', { body: 'x', note: 'n'.repeat(201) }],
      ['/admin/config/prompt/decide', { body: 'x', note: 42 }],
    ];
    for (const [path, body] of cases) {
      const res = await admin.post(path, body);
      expect([res.status, res.body.error?.code], `${path} ${JSON.stringify(body).slice(0, 40)}`).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(calls).toEqual([]);
  });

  test('TC-F16-59 Express writes agentConfigVersions never, and no agent* collection at all', async () => {
    const account = await registerAdmin();
    await seed();
    const before = await Promise.all(['agentConfigVersions', 'agentSkills', 'agentTools'].map((name) => mongoose.connection.collection(name).find().toArray()));
    agentConfig(() => HttpResponse.json(confirmed()));
    const admin = api(account.accessToken);
    await admin.post('/admin/config/prompt/decide', { body: 'Bản mới' });
    await admin.get('/admin/config/prompt');
    await admin.get('/admin/config/prompt/decide/versions');
    const after = await Promise.all(['agentConfigVersions', 'agentSkills', 'agentTools'].map((name) => mongoose.connection.collection(name).find().toArray()));
    expect(after).toEqual(before);
    const names = (await mongoose.connection.db.listCollections().toArray()).map((one) => one.name).filter((name) => name.startsWith('agent'));
    expect(names.sort()).toEqual(['agentConfigVersions', 'agentSkills', 'agentTools']); // the ones this test seeded, and none made by a route
  });
});

describe('TC-F16-61 roll back and reset go through the agent', () => {
  function agentActivate(handler) {
    const calls = [];
    stub.use(
      http.post(`${AGENT_URL}/v1/config/activate`, async ({ request: sent }) => {
        calls.push({ authorization: sent.headers.get('authorization'), body: await sent.json() });
        return handler(calls.at(-1));
      }),
    );
    return calls;
  }

  test('TC-F16-61 POST /admin/config/:kind/:key/activate asks the agent to flip to an older version, or to 0 for a reset, and answers {activeVersion}', async () => {
    const account = await registerAdmin();
    const admin = api(account.accessToken);
    const calls = agentActivate(({ body }) => HttpResponse.json({ activeVersion: body.version }));
    const back = await admin.post('/admin/config/prompt/decide/activate', { version: 1 });
    expect([back.status, back.body]).toEqual([200, { activeVersion: 1 }]);
    const reset = await admin.post('/admin/config/prompt/decide/activate', { version: 0 });
    expect([reset.status, reset.body]).toEqual([200, { activeVersion: 0 }]);
    expect(calls.map((call) => call.body)).toEqual([
      { kind: 'prompt', key: 'decide', version: 1, authorId: account.user.id },
      { kind: 'prompt', key: 'decide', version: 0, authorId: account.user.id },
    ]);
    expect(calls.every((call) => call.authorization === `Bearer ${AGENT_SECRET}`)).toBe(true);
    expect(await versions().countDocuments()).toBe(0); // Express writes nothing
  });

  test('TC-F16-61 an unknown key or version is the agent\'s 404; an agent that is down is 503 AGENT_UNAVAILABLE; no AGENT_URL is 503 FEATURE_NOT_CONFIGURED', async () => {
    const admin = api((await registerAdmin()).accessToken);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    agentActivate(() => HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 }));
    expect((await admin.post('/admin/config/prompt/decide/activate', { version: 9 })).body.error.code).toBe('NOT_FOUND');
    agentActivate(() => HttpResponse.error());
    expect((await admin.post('/admin/config/prompt/decide/activate', { version: 1 })).body.error.code).toBe('AGENT_UNAVAILABLE');
    env.AGENT_URL = undefined;
    expect((await admin.post('/admin/config/prompt/decide/activate', { version: 1 })).body.error.code).toBe('FEATURE_NOT_CONFIGURED');
  });

  test('TC-F16-61 a version that is not a whole number from 0 is 400 VALIDATION_ERROR and never reaches the agent', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const calls = agentActivate(() => HttpResponse.json({ activeVersion: 1 }));
    for (const body of [{}, { version: -1 }, { version: 1.5 }, { version: '1' }, { version: null }, { version: 1_000_001 }]) {
      const res = await admin.post('/admin/config/prompt/decide/activate', body);
      expect([res.status, res.body.error?.code], JSON.stringify(body)).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(calls).toEqual([]);
  });
});

describe('T88: prompt keys have no language (docs/02 §2.14.1)', () => {
  test('TC-F17-19 GET /admin/config/prompt lists the new keys with their active versions and skips a key whose rows are retired; a non-admin still gets 403', async () => {
    const admin = api((await registerAdmin()).accessToken);
    const rows = mongoose.connection.collection('agentConfigVersions');
    const base = { body: 'x', note: null, authorId: null, createdAt: new Date() };
    await rows.insertMany([
      { ...base, kind: 'prompt', key: 'generate_answer', version: 0, active: false },
      { ...base, kind: 'prompt', key: 'generate_answer', version: 1, active: true },
      { ...base, kind: 'prompt', key: 'detect_language', version: 0, active: false },
      { ...base, kind: 'prompt', key: 'generate_answer.vi', version: 0, active: false, retired: true },
      { ...base, kind: 'prompt', key: 'generate_answer.vi', version: 2, active: false, retired: true },
      { ...base, kind: 'prompt', key: 'decide.en', version: 0, active: false, retired: true },
    ]);
    const listed = (await admin.get('/admin/config/prompt')).body.items;
    expect(listed.map((item) => [item.key, item.activeVersion, item.versions])).toEqual([['detect_language', 0, 0], ['generate_answer', 1, 1]]);
    expect((await admin.get('/admin/config/prompt/generate_answer.vi/versions')).status).toBe(404); // a retired key is history, not a page
    expect((await admin.get('/admin/config/prompt/generate_answer/versions')).body.items.map((one) => one.version)).toEqual([1, 0]);
    expect((await api((await registerUser()).accessToken).get('/admin/config/prompt')).status).toBe(403);
  });
});
