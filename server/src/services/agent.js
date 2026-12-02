// The one client of the agent service (docs/04 §4.11 "Express side"): POST /v1/turn and POST /v1/receipt with the shared secret as a bearer.
// The agent holds the question engine; Express keeps classify, capture and every write. Nothing here is called unless
// agentConfigured() is true, and the callers answer the help text otherwise (docs/04 §4.2).
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AgentTurn } from '../models/AgentTurn.js';
import { AppSetting } from '../models/AppSetting.js';
import { TurnTrace } from '../models/TurnTrace.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { vnParts } from '../utils/vnTime.js';
import { maySend } from './channelUsage.js';

const WEB_BUDGET_MS = 40_000; // docs/02 §2.11.3: a turn has 40 s on the web and 25 s in a chat
const CHAT_BUDGET_MS = 25_000;
const FOLLOW_UP_MS = 10 * 60 * 1000; // an answer opens a follow-up for 10 minutes (docs/02 §2.11.1 rule 7)
const ASK_BACK_GRACE_MS = 24 * 60 * 60 * 1000; // a lapsed ask-back still gets the "expired" line for a day (docs/02 §2.11.3)
const RECEIPT_BUDGET_MS = 60_000; // a receipt photo has 60 s: the model reads it in a few seconds, and the agent gives up at 60 s itself
const HEALTH_TTL_MS = 60_000; // how long the drawer's answer to "is vLLM up?" is kept
const HEALTH_TIMEOUT_MS = 2_000;

// Both settings are needed (docs/04 §4.2): with one missing the agent is never called.
export const agentConfigured = () => Boolean(env.AGENT_URL && env.AGENT_SECRET);

// The Vietnam date the question is asked on, 'YYYY-MM-DD': the agent works out "hôm nay" from it, not from its own clock.
export function vietnamToday(now = new Date()) {
  const { year, month, day } = vnParts(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// One line with the reason, never the question, the answer, the photo or the agent's message: those can hold the user's money (docs/02 §2.11.6, Logs).
function unavailable(reason, what = 'turn') {
  console.warn(`[agent] ${what} failed: ${reason}`);
  return new AppError(503, 'AGENT_UNAVAILABLE', 'The assistant is not answering');
}

// ---- stub traces (docs/02 §2.13.1, docs/04 §4.11 "Express stub trace") ----
// The agent writes one `turnTraces` row for every request it handles. When Express got NO answer from it (refused, timeout, a body that is not the agent's JSON, such as the
// tunnel's error page), or the agent refused the call before handling it (401 for a wrong AGENT_SECRET, 422 for a body that fails validation: both are answered before any handler
// runs, so the agent writes no row), Express inserts a stub, so an outage or a wrong secret shows up on /admin/traces. An error from a request the agent did handle (AGENT_BUSY,
// DUPLICATE, RATE_LIMITED, a 5xx it raised) has the agent's own row, so no stub. It is one insert, the only write Express makes to `turnTraces`; one that fails is logged by class
// and never changes what the user is answered.
const TRACE_TEXT_BYTES = 20 * 1024; // a text field over 20 KB is cut there and the object marked `truncated: true`, as in the agent's rows

function cutText(text) {
  return Buffer.from(text).subarray(0, TRACE_TEXT_BYTES).toString('utf8').replace(/\uFFFD+$/, ''); // not in the middle of a letter
}

// A body as a trace keeps it: no field over 20 KB. The bearer secret is a header, never in a body.
function traceBody(body) {
  const kept = JSON.parse(JSON.stringify(body)); // undefined fields are not sent, so they are not kept
  for (const [key, value] of Object.entries(kept)) {
    if (typeof value === 'string' && Buffer.byteLength(value) > TRACE_TEXT_BYTES) {
      kept[key] = cutText(value);
      kept.truncated = true;
    }
  }
  return kept;
}

async function writeStub({ kind, requestId, userId, trigger, channel, threadKey, language, actionId, request, startedAt, reason }) {
  try {
    const now = new Date();
    const row = {
      turnId: null, requestId, kind, trigger: trigger ?? null, userId, channel: channel ?? null, threadKey: threadKey ?? null, language: language ?? null,
      route: null, skillCode: null, retrieval: null, model: null, promptTokens: null, completionTokens: null,
      ms: now - startedAt, status: 'AGENT_UNAVAILABLE', reason, degraded: [], configVersions: {}, request: traceBody(request),
      response: { error: { code: 'AGENT_UNAVAILABLE', message: 'The assistant is not answering', reason } }, actionId: actionId ?? null, spans: [], createdAt: now,
    };
    row.bytes = Buffer.byteLength(JSON.stringify(row));
    await TurnTrace.create(row);
  } catch (err) {
    console.warn(`[agent] stub trace not written: ${err.name}`); // the class only: the message may hold the user's text
  }
}

// What the agent said: its own error JSON (`{ error: { code } }`) means it handled the request (and wrote a row); the 401 and 422 it answers before any handler, and anything that is
// not that JSON, mean it did not.
const agentHandled = (status, code) => status !== 401 && status !== 422 && code !== '-';

// ---- the model gate (docs/02 §2.11.4, docs/04 §4.11) ----
// It gates only the model: with it shut the agent still answers every pipeline skill and template (decision D26). To switch the assistant off
// completely, unset AGENT_URL. A check that cannot be made counts as shut: the rules answer, and nothing throws.

// The admin's runtime switch (`appSettings`, `{ _id: 'global' }`): no row means the value of ASSISTANT_ENABLED.
export async function runtimeSwitch() {
  const row = await AppSetting.findById('global', 'assistantEnabled').lean();
  return row?.assistantEnabled ?? env.ASSISTANT_ENABLED;
}

// The global part of the gate: ASSISTANT_ENABLED and the admin switch, nothing about a user or a channel. false env keeps it shut whatever the switch says,
// and then the database is not read. Receipts do not ask it (the owner's choice of 2026-11-30 replaced decision D29): the agent always reads them.
export async function globalGateOpen() {
  if (!env.ASSISTANT_ENABLED) return false;
  try {
    return await runtimeSwitch();
  } catch (err) {
    console.warn(`[agent] model gate: settings not read: ${err.name}`);
    return false;
  }
}

// The admin's switch "Cho phép Haiku 5.5" (docs/02 §2.14.2): off unless the settings document says true. A check that cannot be made counts as off.
export async function haikuSwitch() {
  try {
    return (await AppSetting.findById('global', 'haikuEnabled').lean())?.haikuEnabled === true;
  } catch (err) {
    console.warn(`[agent] haiku switch not read: ${err.name}`);
    return false;
  }
}

// The agent's /health, asked at most once a minute (this instance's memory; a cold start asks again) and shared by the two things the web asks of it: is vLLM down (`ai.on`), and what does the agent say
// about Haiku (`haiku`: ok | off | not_configured). Only an answer that says `vllm: "down"` counts as down: a timeout, an error page or a refusal says nothing about vLLM and the settings alone decide;
// but it says Haiku is `not_configured` for the minute (an agent that does not answer cannot be asked for Haiku either). The failure is kept for the minute too, so a dead agent costs the drawer
// one short wait a minute, not one a load.
// ponytail: one instance's memory, so each serverless instance asks for itself; a shared cache if /health ever gets slow or busy.
let health = { at: 0, down: false, haiku: 'not_configured' };
async function healthSeen() {
  if (Date.now() - health.at < HEALTH_TTL_MS) return health;
  let seen = { down: false, haiku: 'not_configured' };
  try {
    const res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const body = res.ok ? await res.json() : null;
    if (body && typeof body === 'object') seen = { down: body.vllm === 'down', haiku: ['ok', 'off'].includes(body.haiku) ? body.haiku : 'not_configured' };
  } catch {
    // unknown: not down, and no Haiku
  }
  health = { at: Date.now(), ...seen };
  return health;
}
const vllmDown = async () => (await healthSeen()).down;

// Can Claude Haiku 5.5 be used now (docs/02 §2.14.2)? ok: the admin switch is on and the agent says it has a key and is under its monthly limit. off: the admin switch is off, or the agent says the limit
// is reached. not_configured: no AGENT_URL, or the agent says it has no key or does not answer.
export async function haikuState() {
  if (!agentConfigured()) return 'not_configured';
  const { haiku } = await healthSeen();
  if (haiku === 'not_configured') return 'not_configured';
  return (await haikuSwitch()) ? haiku : 'off';
}

// The model gate of a turn and the model the user chose (docs/02 §2.14.2): `allow` is the gate as before (the channel, ASSISTANT_ENABLED and the admin switch, the user's own "Trợ lý" switch, Zalo's
// quota); `assistantModel` is what the agent is sent: the user's choice, or `qwen` for a user with none, while the admin switch for Haiku is off, or when it cannot be read. The agent applies the rest
// (the key, the monthly limit). Cheapest check first; the user is read once for both.
export async function gateFor({ userId, channel }) {
  if (!env.ASSISTANT_CHANNELS.includes(channel) || !(await globalGateOpen())) return { allow: false, assistantModel: 'qwen' };
  try {
    const user = await User.findById(userId, 'assistantOn assistantModel').lean();
    const allow = Boolean(user) && user.assistantOn !== false && (await maySend(channel, 'assistant')); // a row from before the field has none: on
    return { allow, assistantModel: allow && user.assistantModel !== undefined && (await haikuSwitch()) ? user.assistantModel : 'qwen' };
  } catch (err) {
    console.warn(`[agent] model gate: user not read: ${err.name}`);
    return { allow: false, assistantModel: 'qwen' };
  }
}

// May the model be used for this user's turn on this channel? `maySend` is Zalo's quota guard: from 2,400 messages a month no assistant answer goes out at all, so the model is off there too.
export const allowLlm = async (who) => (await gateFor(who)).allow;

// The model a receipt photo of this user goes to first (docs/02 §2.14.2). Receipts do not ask the model gate: only the choice, and `qwen` while the admin switch is off.
async function receiptModel(userId) {
  try {
    const user = await User.findById(userId, 'assistantModel').lean();
    return user?.assistantModel && (await haikuSwitch()) ? user.assistantModel : 'qwen';
  } catch (err) {
    console.warn(`[agent] receipt model: user not read: ${err.name}`);
    return 'qwen';
  }
}

// GET <AGENT_URL>/health with a 2 s timeout, read the way the health pages do (docs/02 §2.13.5): the agent is `ok` when /health answers 200 with the agent's JSON (an error status, a
// refused connection, a timeout, a stale URL and an error page from the tunnel are all `down`), `vllm` and `embedder` are the fields it returns (`ok` | `down`, else `unknown`), and with the
// agent down they are `unknown`: they could not be checked. With AGENT_URL unset: `not_configured`. No secret is sent (/health is open) and nothing of the answer is kept.
export async function probeAgent() {
  if (!env.AGENT_URL) return { agent: 'not_configured', vllm: 'unknown', embedder: 'unknown' };
  const down = { agent: 'down', vllm: 'unknown', embedder: 'unknown' };
  try {
    const res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) }); // the signal also covers reading the body
    const body = res.ok ? await res.json().catch(() => null) : null;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return down;
    const part = (value) => (value === 'ok' || value === 'down' ? value : 'unknown');
    return { agent: 'ok', vllm: part(body.vllm), embedder: part(body.embedder) };
  } catch {
    return down;
  }
}

// GET /health/agent (public): only {agent, vllm}, no detail, no URL, no secret; `{agent: 'not_configured'}` with AGENT_URL unset.
export async function agentHealth() {
  const { agent, vllm } = await probeAgent();
  return agent === 'not_configured' ? { agent } : { agent, vllm };
}

// `ai.on` of GET /assistant/thread: would a question of this user's, asked on the web now, reach a model? The gate as a turn works it out, with an agent service to run it on, and either vLLM not known
// to be down or (docs/02 §2.14.2) a user on `auto` or `haiku` while Haiku is available.
export async function modelOn(userId) {
  if (!agentConfigured()) return false;
  const { allow, assistantModel } = await gateFor({ userId, channel: 'web' });
  if (!allow) return false;
  return !(await vllmDown()) || (assistantModel !== 'qwen' && (await haikuState()) === 'ok');
}

// → the agent's answer { route, text, facts, sources, followups, card?, steps, timingsMs }, as it sent it.
// DUPLICATE (409: this requestId was already answered) and AGENT_BUSY (503: the queue is full) pass through. A refused connection,
// a timeout, a 5xx and anything else the agent says (a wrong secret, a body it refuses) are AGENT_UNAVAILABLE: the user cannot fix them.
export async function turn({ trigger = 'chat', userId, channel, threadKey, requestId, text, actionId, skill, language, month }) {
  if (!agentConfigured()) throw new AppError(503, 'FEATURE_NOT_CONFIGURED', 'The assistant is not configured (AGENT_URL, AGENT_SECRET)');

  const { allow, assistantModel } = await gateFor({ userId, channel });
  const sent = { trigger, userId: String(userId), channel, threadKey, requestId, text, actionId, skill, language, month, today: vietnamToday(), allowLlm: allow, assistantModel };
  const stub = (startedAt, reason) => writeStub({ kind: 'turn', requestId, userId, trigger, channel, threadKey, language, actionId, request: sent, startedAt, reason });
  const startedAt = new Date();
  let res;
  let answer;
  try {
    res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/v1/turn`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AGENT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(sent),
      signal: AbortSignal.timeout(channel === 'web' ? WEB_BUDGET_MS : CHAT_BUDGET_MS), // also covers reading the answer
    });
    answer = await res.json().catch(() => null); // an HTML page from the tunnel is not JSON: it is a failure below
  } catch (err) {
    await stub(startedAt, err.name); // TimeoutError, TypeError (connection refused) …
    throw unavailable(err.name);
  }

  const code = typeof answer?.error?.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.error.code) ? answer.error.code : '-';
  if (res.status === 409 && code === 'DUPLICATE') throw new AppError(409, 'DUPLICATE', 'This request was already answered');
  if (res.status === 503 && code === 'AGENT_BUSY') throw new AppError(503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment');
  if (!res.ok) {
    if (!agentHandled(res.status, code)) await stub(startedAt, `status ${res.status}`);
    throw unavailable(`status ${res.status} ${code}`);
  }
  if (typeof answer?.text !== 'string') {
    await stub(startedAt, `status ${res.status}`);
    throw unavailable('status 200 with no answer');
  }
  return answer;
}

// followUp (docs/02 §2.11.1 rule 7) for a chat: did an answer to a question go to this chat, for this user, in the last 10 minutes? Read from the
// agent's own rows (a finished turn has its `answer`); `userId` is in the filter, because a chat id outlives the account it was linked to, and `trigger: 'chat'`
// is, because the evening digest the cron asks for (`schedule`) answers nothing the user said.
export async function hasRecentAnswer(userId, channel, threadKey) {
  const since = new Date(Date.now() - FOLLOW_UP_MS);
  return Boolean(await AgentTurn.exists({ userId, channel, threadKey, trigger: 'chat', answer: mongoose.trusted({ $ne: null }), createdAt: mongoose.trusted({ $gte: since }) }));
}

// The state of this chat's last ask-back (docs/02 §2.11.3), read the way the agent reads it: 'live' until its `expiresAt`, 'expired' for the
// next 24 hours, null after that or when there never was one. The latest one decides. Only this user's rows are read.
export async function askBackState(userId, channel, threadKey) {
  const now = Date.now();
  const row = await AgentTurn.findOne(
    { userId, channel, threadKey, clearedAt: null, 'askBack.expiresAt': mongoose.trusted({ $gte: new Date(now - ASK_BACK_GRACE_MS) }) },
    { 'askBack.expiresAt': 1 },
  )
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  if (!row) return null;
  return row.askBack.expiresAt.getTime() > now ? 'live' : 'expired';
}

// → the agent's read of one receipt photo, as it sent it: { total, merchant, date, items, currency, confidence, reconciliation, model, ms }, or { error: 'NO_TOTAL' | 'UNREADABLE' }
// (an answer, not a failure: the caller turns it into RECEIPT_UNREADABLE). Qwen reads every photo (docs/02 §2.6): no model gate is asked, so `allowLlm` is always true, and there is no other reader to fall back to.
// AGENT_BUSY (503) and RATE_LIMITED (429: the day's 30 reads) pass through; a refused connection, a timeout at 60 s, a 5xx and anything else the agent says are AGENT_UNAVAILABLE.
// `fileRef` is the chat platform's reference of the photo (the agent keeps it in receiptReads, never the image); it takes 1 to 256 characters, so a web upload sends a stand-in and a longer one is cut.
export async function readReceipt({ userId, image, mime, platform, fileRef }) {
  if (!agentConfigured()) throw new AppError(503, 'FEATURE_NOT_CONFIGURED', 'The assistant is not configured (AGENT_URL, AGENT_SECRET)');

  // A uuid for this call: the agent keeps it on its trace, and a stub carries it too, so the two can be matched (docs/02 §2.13.1).
  const requestId = randomUUID();
  const sent = { userId: String(userId), image: image.toString('base64'), mime, platform, fileRef: String(fileRef || 'upload').slice(0, 256), allowLlm: true, requestId, assistantModel: await receiptModel(userId) };
  // A trace never keeps the photo: its placeholder, as the agent writes it.
  const stub = (startedAt, reason) =>
    writeStub({ kind: 'receipt', requestId, userId, request: { ...sent, image: `[image, ${Math.max(1, Math.round(image.length / 1024))} KB, ${mime}]` }, startedAt, reason });
  const startedAt = new Date();
  let res;
  let answer;
  try {
    res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/v1/receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AGENT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(sent),
      signal: AbortSignal.timeout(RECEIPT_BUDGET_MS), // also covers reading the answer
    });
    answer = await res.json().catch(() => null); // an HTML page from the tunnel is not JSON: it is a failure below
  } catch (err) {
    await stub(startedAt, err.name); // TimeoutError, TypeError (connection refused) …
    throw unavailable(err.name, 'receipt');
  }

  const code = typeof answer?.error?.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.error.code) ? answer.error.code : '-';
  if (res.status === 503 && code === 'AGENT_BUSY') throw new AppError(503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment');
  if (res.status === 429 && code === 'RATE_LIMITED') throw new AppError(429, 'RATE_LIMITED', 'Too many receipts today, try again tomorrow');
  if (!res.ok) {
    if (!agentHandled(res.status, code)) await stub(startedAt, `status ${res.status}`);
    throw unavailable(`status ${res.status} ${code}`, 'receipt');
  }
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
    await stub(startedAt, `status ${res.status}`);
    throw unavailable('status 200 with no answer', 'receipt');
  }
  return answer;
}

// ---- versioned config (docs/02 §2.13.4, docs/04 §4.4 and §4.11): the agent is the only writer ----
// A save and a roll back are one call each to the agent's POST /v1/config and /v1/config/activate with the bearer secret; Express writes no agent* collection. The check of the draft is the
// agent's (the code that loads the files), so a draft it refuses comes back as 422 CONFIG_INVALID with its reason (which names a field or a placeholder, never the draft) and nothing is saved.
// An agent that is down, slow or answering something else is AGENT_UNAVAILABLE and nothing changes. The timeout is the builder's call (docs/04 §4.4): a save writes two small rows, 10 s is plenty.
const CONFIG_MS = 10_000;

async function configCall(path, payload) {
  if (!agentConfigured()) throw new AppError(503, 'FEATURE_NOT_CONFIGURED', 'The assistant is not configured (AGENT_URL, AGENT_SECRET)');
  let res;
  let answer;
  try {
    res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AGENT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CONFIG_MS),
    });
    answer = await res.json().catch(() => null);
  } catch (err) {
    throw unavailable(err.name, 'config');
  }
  const code = typeof answer?.error?.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.error.code) ? answer.error.code : '-';
  if (res.status === 422 && code === 'CONFIG_INVALID') {
    const { message, details } = answer.error;
    throw new AppError(422, 'CONFIG_INVALID', typeof message === 'string' ? message.slice(0, 500) : 'The draft is not valid', Array.isArray(details) ? details : undefined);
  }
  if (res.status === 404 && code === 'NOT_FOUND') throw new AppError(404, 'NOT_FOUND', 'No such prompt, skill or tool, or no such version of it');
  if (!res.ok) throw unavailable(`status ${res.status} ${code}`, 'config'); // a wrong secret (401) and a body the agent refuses (422 VALIDATION_ERROR) are the user's to fix less than ours
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) throw unavailable('status 200 with no answer', 'config');
  return answer;
}

// POST /admin/config/:kind/:key → the new version the agent wrote and made active: { version, body, active, note, authorId, createdAt }.
export async function saveConfig({ kind, key, body, note, authorId }) {
  const answer = await configCall('/v1/config', { kind, key, body, ...(note ? { note } : {}), authorId: String(authorId) });
  if (!Number.isInteger(answer.version)) throw unavailable('status 200 with no version', 'config');
  const { version, body: saved, active, note: kept, authorId: author, createdAt } = answer;
  return { version, body: saved, active, note: kept ?? null, authorId: author ?? null, createdAt };
}

// POST /admin/config/:kind/:key/activate → { activeVersion }: a roll back to an older version, or version 0 to reset to the files.
export async function activateConfig({ kind, key, version, authorId }) {
  const answer = await configCall('/v1/config/activate', { kind, key, version, authorId: String(authorId) });
  if (!Number.isInteger(answer.activeVersion)) throw unavailable('status 200 with no version', 'config');
  return { activeVersion: answer.activeVersion };
}
