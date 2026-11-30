// The one client of the agent service (docs/04 §4.11 "Express side"): POST /v1/turn and POST /v1/receipt with the shared secret as a bearer.
// The agent holds the question engine; Express keeps classify, capture and every write. Nothing here is called unless
// agentConfigured() is true, and the callers answer the help text otherwise (docs/04 §4.2).
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AgentTurn } from '../models/AgentTurn.js';
import { AppSetting } from '../models/AppSetting.js';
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

// May the model be used for this user's turn on this channel? Cheapest check first. `maySend` is Zalo's quota guard: from 2,400 messages a month no
// assistant answer goes out at all, so the model is off there too.
export async function allowLlm({ userId, channel }) {
  if (!env.ASSISTANT_CHANNELS.includes(channel) || !(await globalGateOpen())) return false;
  try {
    const user = await User.findById(userId, 'assistantOn').lean();
    return Boolean(user) && user.assistantOn !== false && (await maySend(channel, 'assistant')); // a row from before the field has none: on
  } catch (err) {
    console.warn(`[agent] model gate: user not read: ${err.name}`);
    return false;
  }
}

// "Is vLLM down?", from the agent's /health, asked at most once a minute (this instance's memory; a cold start asks again). Only an answer that says
// `vllm: "down"` counts: a timeout, an error page or a refusal says nothing, and the settings alone decide. The failure is kept for the minute too, so a
// dead agent costs the drawer one short wait a minute, not one a load.
// ponytail: one instance's memory, so each serverless instance asks for itself; a shared cache if /health ever gets slow or busy.
let health = { at: 0, down: false };
async function vllmDown() {
  if (Date.now() - health.at < HEALTH_TTL_MS) return health.down;
  let down = false;
  try {
    const res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    down = res.ok && (await res.json()).vllm === 'down';
  } catch {
    // unknown: not down
  }
  health = { at: Date.now(), down };
  return down;
}

// `ai.on` of GET /assistant/thread: would a question of this user's, asked on the web now, reach the model? The gate as a turn works it out, with an agent
// service to run it on, and vLLM not known to be down.
export async function modelOn(userId) {
  return agentConfigured() && (await allowLlm({ userId, channel: 'web' })) && !(await vllmDown());
}

// → the agent's answer { route, text, facts, sources, followups, card?, steps, timingsMs }, as it sent it.
// DUPLICATE (409: this requestId was already answered) and AGENT_BUSY (503: the queue is full) pass through. A refused connection,
// a timeout, a 5xx and anything else the agent says (a wrong secret, a body it refuses) are AGENT_UNAVAILABLE: the user cannot fix them.
export async function turn({ trigger = 'chat', userId, channel, threadKey, requestId, text, actionId, skill, language, month }) {
  if (!agentConfigured()) throw new AppError(503, 'FEATURE_NOT_CONFIGURED', 'The assistant is not configured (AGENT_URL, AGENT_SECRET)');

  const allow = await allowLlm({ userId, channel });
  let res;
  let answer;
  try {
    res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/v1/turn`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AGENT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger, userId: String(userId), channel, threadKey, requestId, text, actionId, skill, language, month, today: vietnamToday(), allowLlm: allow }),
      signal: AbortSignal.timeout(channel === 'web' ? WEB_BUDGET_MS : CHAT_BUDGET_MS), // also covers reading the answer
    });
    answer = await res.json().catch(() => null); // an HTML page from the tunnel is not JSON: it is a failure below
  } catch (err) {
    throw unavailable(err.name); // TimeoutError, TypeError (connection refused) …
  }

  const code = typeof answer?.error?.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.error.code) ? answer.error.code : '-';
  if (res.status === 409 && code === 'DUPLICATE') throw new AppError(409, 'DUPLICATE', 'This request was already answered');
  if (res.status === 503 && code === 'AGENT_BUSY') throw new AppError(503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment');
  if (!res.ok) throw unavailable(`status ${res.status} ${code}`);
  if (typeof answer?.text !== 'string') throw unavailable('status 200 with no answer');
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

  let res;
  let answer;
  try {
    res = await fetch(`${env.AGENT_URL.replace(/\/$/, '')}/v1/receipt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AGENT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: String(userId), image: image.toString('base64'), mime, platform, fileRef: String(fileRef || 'upload').slice(0, 256), allowLlm: true }),
      signal: AbortSignal.timeout(RECEIPT_BUDGET_MS), // also covers reading the answer
    });
    answer = await res.json().catch(() => null); // an HTML page from the tunnel is not JSON: it is a failure below
  } catch (err) {
    throw unavailable(err.name, 'receipt'); // TimeoutError, TypeError (connection refused) …
  }

  const code = typeof answer?.error?.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.error.code) ? answer.error.code : '-';
  if (res.status === 503 && code === 'AGENT_BUSY') throw new AppError(503, 'AGENT_BUSY', 'The assistant is busy, try again in a moment');
  if (res.status === 429 && code === 'RATE_LIMITED') throw new AppError(429, 'RATE_LIMITED', 'Too many receipts today, try again tomorrow');
  if (!res.ok) throw unavailable(`status ${res.status} ${code}`, 'receipt');
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) throw unavailable('status 200 with no answer', 'receipt');
  return answer;
}
