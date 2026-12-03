// Starts the API for Playwright (playwright.config.ts → webServer) against a fresh in-memory MongoDB.
// Set MONGODB_URI (and MONGODB_DB) in the environment to run the E2E suite against a real database instead.
// Outbound HTTP is stubbed (bot-api-stub.js): bot replies never reach Telegram or Zalo, the agent service answers canned texts
// and writes its own agentTurns rows, other external hosts fail.
// Mail is stubbed (mail-stub.js): codes are recorded in a file the tests read, and nothing opens SMTP, not even
// when the shell, a CI secret or a copied server/.env holds real Gmail settings.
import { readdir, readFile } from 'node:fs/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AGENT_SECRET, AGENT_URL } from './agent-stub.js';
import { E2E_ADMIN, stubOutboundHttp } from './bot-api-stub.js';
import { installMailStub } from './mail-stub.js';

// Before the app is imported: config/env.js reads the environment on import, and with both set the mailer would use SMTP.
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;
// The agent service is a stub here (bot-api-stub.js) on a made-up host, whatever the shell or a copied server/.env holds.
process.env.AGENT_URL = AGENT_URL;
process.env.AGENT_SECRET = AGENT_SECRET;
// The model gate is open here: a question of a user whose own switch is on reaches the stub agent, which is the "model" (Claude Haiku 5.5 in production).
process.env.ASSISTANT_ENABLED = 'true';

if (!process.env.MONGODB_URI) {
  const mongod = await MongoMemoryServer.create(); // may download the MongoDB binary, so it runs before the stub
  process.env.MONGODB_URI = mongod.getUri();
}
stubOutboundHttp();
installMailStub((await import('../../src/services/mail.js')).setMailSender);
// One admin account for the specs that need the /admin/* pages (docs/07 §7.11): the same seed `npm run seed` runs, from the environment of this server only.
// It logs in with E2E_ADMIN (client/e2e/helpers.ts) and, like every account, is made fresh with the in-memory database.
await (await import('../../src/config/db.js')).connectDb();
await (await import('../../src/services/users.js')).seedUsers({ SEED_ADMIN_EMAIL: E2E_ADMIN.email, SEED_ADMIN_PASSWORD: E2E_ADMIN.password });
// What `monitor` on the GPU host would have written (docs/02 §2.13.5), so /admin/health has a history: three hours of one row a minute with a 20-minute dip of the public address an hour ago
// (the tunnel dying: the agent itself stayed fine), then a row every 20 s while the server runs, so the page shows no "no data" banner. Express never writes this collection.
const checks = (await import('mongoose')).default.connection.collection('agentHealthChecks');
const checkRow = (at) => ({ at: new Date(at), parts: { agentPublic: 'ok', agentLocal: 'ok', express: 'ok', mongo: 'ok', embedder: 'ok' }, ms: 90 });
const startedAt = Date.now();
await checks.insertMany(
  Array.from({ length: 180 }, (_, i) => {
    const at = startedAt - (180 - i) * 60_000;
    const dipping = at > startedAt - 80 * 60_000 && at < startedAt - 60 * 60_000;
    return dipping ? { ...checkRow(at), parts: { ...checkRow(at).parts, agentPublic: 'down' } } : checkRow(at);
  }),
);
setInterval(() => checks.insertOne(checkRow(Date.now())).catch(() => {}), 20_000).unref();
// What the agent would have counted for Claude Haiku 5.5 this Vietnam month (docs/02 §2.15.3), so the Health page has a spend to show. Express never writes this collection either.
await (await import('mongoose')).default.connection.collection('modelUsage').insertOne({ month: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7), provider: 'anthropic', inputTokens: 31_000, outputTokens: 8_000, usd: 0.42, calls: 120 });
// What the agent writes on start (docs/02 §2.13.4): the version-0 row of each prompt file (the real ones, read from agent/prompts), of a few real skills and tools the stub traces name, and of
// 16 scratch ones per kind, one per Playwright worker (`parallelIndex`), so the specs that save and roll back do not step on each other; plus the agentSkills and agentTools rows the pages read.
const versions = (await import('mongoose')).default.connection.collection('agentConfigVersions');
const SKILL_BODY = {
  enabled: true,
  description: 'Thu chi theo kỳ',
  examples: ['tháng này thu bao nhiêu'],
  triggers: ['thu chi'],
  pairs: [],
  followups: [{ vi: 'Còn tháng trước?', en: 'And last month?' }, { vi: 'Theo danh mục?', en: 'By category?' }],
  templates: { vi: { answer: 'Thu chi {period}:\n{facts}', sources: 'Giao dịch đã xác nhận {range}' }, en: { answer: 'Income and spending {period}:\n{facts}', sources: 'Confirmed transactions {range}' } },
  maxSteps: 4,
};
const zero = (kind, key, body) => ({ kind, key, version: 0, body, active: false, note: null, authorId: null, createdAt: new Date() });
const promptFiles = new URL('../../../agent/prompts/', import.meta.url);
const prompts = (await readdir(promptFiles)).filter((name) => name.endsWith('.txt')).map((name) => name.slice(0, -4));
const scratch = Array.from({ length: 16 }, (_, n) => n);
const skillCodes = ['thu_chi_ky', 'so_du_vi', 'chi_theo_danh_muc'];
const toolNames = ['get_period_summary', 'get_wallet_balances', 'get_budgets'];
await versions.insertMany([
  ...(await Promise.all(prompts.map(async (key) => zero('prompt', key, (await readFile(new URL(`${key}.txt`, promptFiles), 'utf8')).trim())))),
  ...scratch.map((n) => zero('prompt', `e2e_prompt_${n}`, 'Bạn viết lại [[f1]] cho người dùng.\nGiữ nguyên số liệu.')),
  ...[...skillCodes, ...scratch.map((n) => `e2e_skill_${n}`)].map((key) => zero('skill', key, SKILL_BODY)),
  ...[...toolNames, ...scratch.map((n) => `e2e_tool_${n}`)].map((key) => zero('tool', key, { enabled: true, timeoutMs: 5000 })),
]);
await (await import('mongoose')).default.connection.collection('agentSkills').insertMany(
  [...skillCodes, ...scratch.map((n) => `e2e_skill_${n}`)].map((code) => ({ code, userId: null, labelVi: code, labelEn: code, mode: 'pipeline', enabled: true, tools: [{ name: 'get_period_summary', ord: 1 }] })),
);
await (await import('mongoose')).default.connection.collection('agentTools').insertMany(
  [...toolNames, ...scratch.map((n) => `e2e_tool_${n}`)].map((name) => ({ name, description: `Công cụ ${name}`, parameters: { type: 'object', properties: { month: { type: 'string' } } }, sideEffect: 'read', timeoutMs: 5000, enabled: true })),
);
await import('../../src/local.js'); // imported after MONGODB_URI is set, because env.js reads it on import
