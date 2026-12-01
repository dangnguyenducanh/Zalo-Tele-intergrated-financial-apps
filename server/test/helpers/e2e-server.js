// Starts the API for Playwright (playwright.config.ts → webServer) against a fresh in-memory MongoDB.
// Set MONGODB_URI (and MONGODB_DB) in the environment to run the E2E suite against a real database instead.
// Outbound HTTP is stubbed (bot-api-stub.js): bot replies never reach Telegram or Zalo, the agent service answers canned texts
// and writes its own agentTurns rows, other external hosts fail.
// Mail is stubbed (mail-stub.js): codes are recorded in a file the tests read, and nothing opens SMTP, not even
// when the shell, a CI secret or a copied server/.env holds real Gmail settings.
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
const checkRow = (at) => ({ at: new Date(at), parts: { agentPublic: 'ok', agentLocal: 'ok', express: 'ok', mongo: 'ok', vllm: 'ok', embedder: 'ok' }, ms: 90 });
const startedAt = Date.now();
await checks.insertMany(
  Array.from({ length: 180 }, (_, i) => {
    const at = startedAt - (180 - i) * 60_000;
    const dipping = at > startedAt - 80 * 60_000 && at < startedAt - 60 * 60_000;
    return dipping ? { ...checkRow(at), parts: { ...checkRow(at).parts, agentPublic: 'down' } } : checkRow(at);
  }),
);
setInterval(() => checks.insertOne(checkRow(Date.now())).catch(() => {}), 20_000).unref();
await import('../../src/local.js'); // imported after MONGODB_URI is set, because env.js reads it on import
