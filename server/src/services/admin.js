import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AppSetting } from '../models/AppSetting.js';
import { Category } from '../models/Category.js';
import { ChatLink } from '../models/ChatLink.js';
import { ModelUsage } from '../models/ModelUsage.js';
import { PendingAction } from '../models/PendingAction.js';
import { Session } from '../models/Session.js';
import { Transaction } from '../models/Transaction.js';
import { TurnTrace } from '../models/TurnTrace.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { monthKey } from '../utils/vnTime.js';
import { activateConfig, probeAgent, runtimeSwitch, saveConfig } from './agent.js';
import { seedCategoryTemplates } from './categories.js';
import { revokeAllSessions } from './sessions.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} not found`);

// "a.b" typed in the search box is matched literally, not as a regular expression.
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /admin/users: newest accounts first. `q` matches part of the name or the email, ignoring case.
export async function listUsers({ q, role, status, page, limit }) {
  const filter = {};
  if (role) filter.role = role;
  if (status) filter.status = status;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i'); // a RegExp object, so sanitizeFilter leaves it alone
    filter.$or = [{ name: pattern }, { email: pattern }];
  }
  const [items, total] = await Promise.all([
    User.find(filter)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);
  return { items, total };
}

// PATCH /admin/users/:id {role?, status?}. Locking also logs the user out everywhere (docs/04 §4.3):
// their refresh tokens stop working at once, and their last access token expires within 15 minutes.
export async function updateUser(userId, changes) {
  const user = await User.findById(userId);
  if (!user) throw notFound('User');

  // The system must keep at least one active admin, or nobody could manage it any more.
  // ponytail: count-then-save, so two admins demoting each other at the same instant could both pass.
  const removesAnAdmin = user.role === 'admin' && user.status === 'active' && (changes.role === 'user' || changes.status === 'locked');
  if (removesAnAdmin && (await User.countDocuments({ role: 'admin', status: 'active' })) <= 1) {
    throw new AppError(409, 'LAST_ADMIN', 'The last administrator cannot be locked or demoted');
  }

  user.set(changes);
  await user.save();
  if (changes.status === 'locked') await revokeAllSessions(user._id);
  return user;
}

// Templates are the categories with userId null; register copies them (services/categories.js), so
// editing a template only changes what users who register later get (docs/03 §3.3).
async function findTemplate(templateId) {
  const template = await Category.findOne({ _id: templateId, userId: null, deletedAt: null });
  if (!template) throw notFound('Category template');
  return template;
}

// Before `npm run seed` the database has no templates and register uses the built-in defaults. Store
// those first, so the admin edits the real default set and a first new template never replaces it.
async function ensureTemplates() {
  if (!(await Category.exists({ userId: null }))) await seedCategoryTemplates();
}

export async function listTemplates({ type }) {
  await ensureTemplates();
  const filter = { userId: null, deletedAt: null };
  if (type) filter.type = type;
  return Category.find(filter).sort({ type: 1, isFallback: 1, _id: 1 });
}

export async function createTemplate(fields) {
  await ensureTemplates();
  return Category.create({ ...fields, userId: null });
}

export async function updateTemplate(templateId, changes) {
  const template = await findTemplate(templateId);
  template.set(changes);
  return template.save();
}

// Soft delete. Users who already have a copy keep it. The fallback templates stay, because every
// new user needs one "Khác / Other" per type for the transactions of categories they delete.
export async function deleteTemplate(templateId) {
  const template = await findTemplate(templateId);
  if (template.isFallback) throw new AppError(409, 'FALLBACK_CATEGORY', 'The fallback category cannot be deleted');
  template.deletedAt = new Date();
  await template.save();
}

// { telegram: 2, zalo: 0 } from aggregation rows like [{ _id: 'telegram', count: 2 }].
const countsByKey = (rows, keys) => Object.fromEntries(keys.map((key) => [key, rows.find((row) => row._id === key)?.count ?? 0]));

// GET /admin/stats: counts only. The admin never sees anyone's transactions (docs/02 §2.1).
export async function systemStats() {
  const weekAgo = new Date(Date.now() - 7 * DAY_MS);
  const [users, activeUserIds, links, transactions] = await Promise.all([
    User.countDocuments(),
    Session.distinct('userId', { lastUsedAt: mongoose.trusted({ $gte: weekAgo }) }), // logged in or refreshed
    ChatLink.aggregate([{ $group: { _id: '$platform', count: { $sum: 1 } } }]),
    Transaction.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: '$source', count: { $sum: 1 } } }]),
  ]);
  return {
    users,
    activeUsers7d: activeUserIds.length,
    chatLinks: countsByKey(links, ['telegram', 'zalo', 'whatsapp']),
    transactionsBySource: countsByKey(transactions, ['web', 'telegram', 'zalo', 'whatsapp', 'receipt']),
  };
}

// GET /admin/assistant (docs/04 §4.4): the runtime switch for the assistant's model (`appSettings`), and ASSISTANT_ENABLED beside it, the ceiling the switch
// cannot lift: with `envEnabled` false the model stays off whatever the switch says, so the page can tell the admin. It is the only switch (docs/02 §2.15.1).
export async function getAssistantSwitch() {
  return { assistantEnabled: await runtimeSwitch(), envEnabled: env.ASSISTANT_ENABLED };
}

// PATCH /admin/assistant { assistantEnabled }: the next question sees it, with no redeploy. One document, made by the first change.
export async function setAssistantSwitch(changes) {
  await AppSetting.updateOne({ _id: 'global' }, changes, { upsert: true });
  return getAssistantSwitch();
}

// ---- traces (docs/02 §2.13.3, docs/04 §4.4 "Admin monitoring") ----
// The one place an admin reads a user's text: the questions and answers of the assistant, kept in `turnTraces` (docs/02 §2.1). Nothing else of a user's data is read here.
const TRACE_PAGE = 20;
const SESSION_TURNS = 200; // the turns of one thread a session lists at most
const TRACE_MAX_MB = () => Number(process.env.TRACE_MAX_MB) || 150; // the agent's own setting (agent/.env); set the same value here if it is changed, for the size line only
const TRACE_QUERY_MS = 10_000; // a text search has no index: it must not run for ever

// { usedMb, maxMb, oldestAt } for the line "Traces use 63 / 150 MB, oldest 14/10/2026". The agent keeps the collection under `maxMb` (agent/trace.py).
async function traceStorage() {
  const [stats, oldest] = await Promise.all([
    mongoose.connection.db.command({ collStats: 'turnTraces' }).catch(() => null), // a collection that does not exist yet is empty
    TurnTrace.findOne({}, 'createdAt').sort({ createdAt: 1, _id: 1 }).lean(),
  ]);
  return { usedMb: stats ? Math.round((stats.size / 2 ** 20) * 10) / 10 : 0, maxMb: TRACE_MAX_MB(), oldestAt: oldest?.createdAt ?? null };
}

// The trace row as the page reads it: `id`, not `_id`.
const asTrace = ({ _id, ...trace }) => ({ id: String(_id), ...trace });

// GET /admin/traces: newest first, 20 a page, every filter optional and ANDed. `email` and `q` are literal, case-insensitive parts (escaped, never a regular expression).
// An item is the header without spans, request and response, plus `userEmail`, `question` (the text of a turn, the note of a category suggestion, null for a receipt photo) and `degradedCount`.
export async function listTraces({ from, to, channel, email, kind, route, skill, status, reason, node, q, page }) {
  const match = {};
  if (from || to) match.createdAt = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  Object.assign(match, Object.fromEntries(Object.entries({ channel, kind, route, skillCode: skill, status }).filter(([, value]) => value)));
  // `reason` is the trace's own reason; with a degraded `node` it is that part's reason instead (the "See traces" link of a degraded group on /admin/errors sends both: the trace
  // itself answered, so its own reason is empty).
  if (node) match.degraded = { $elemMatch: { node, ...(reason && { reason }) } };
  else if (reason) match.reason = reason;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i'); // a RegExp object, so sanitizeFilter leaves it alone (and an aggregation is not sanitized at all)
    match.$or = [{ 'request.text': pattern }, { 'request.note': pattern }];
  }
  if (email) {
    const users = await User.find({ email: new RegExp(escapeRegex(email), 'i') }, '_id').lean();
    match.userId = { $in: users.map((user) => user._id) };
  }
  const [rows, counted, storage] = await Promise.all([
    TurnTrace.aggregate([
      { $match: match },
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * TRACE_PAGE },
      { $limit: TRACE_PAGE },
      { $addFields: { question: { $ifNull: ['$request.text', { $ifNull: ['$request.note', null] }] }, degradedCount: { $size: { $ifNull: ['$degraded', []] } } } },
      { $project: { spans: 0, request: 0, response: 0 } },
    ]).option({ maxTimeMS: TRACE_QUERY_MS }),
    TurnTrace.aggregate([{ $match: match }, { $count: 'total' }]).option({ maxTimeMS: TRACE_QUERY_MS }),
    traceStorage(),
  ]);
  const users = await User.find({ _id: mongoose.trusted({ $in: rows.map((row) => row.userId).filter(Boolean) }) }, 'email').lean();
  const emails = new Map(users.map((user) => [String(user._id), user.email]));
  return { items: rows.map((row) => ({ ...asTrace(row), userEmail: emails.get(String(row.userId)) ?? null })), total: counted[0]?.total ?? 0, page, storage };
}

// The confirm card a turn made or answered, for the Actions tab: { id, kind, state, summary, result, linkedTraceId }. `state` is proposed → confirmed | cancelled | expired.
// The `pendingActions` row says it while it lives (it has a 10-minute TTL); once the TTL has removed it, the state is told from the traces themselves: the confirm turn ran `act` only
// for a card Express made `done`, so a confirm turn with an `act` span is a confirmed card and one without is a declined one; no confirm turn at all is a card nobody answered.
// `linkedTraceId` is the other turn of the pair: the confirm turn for a proposal, the proposal for a confirm turn.
async function cardOf(trace) {
  if (!trace.actionId) return null;
  const [row, others] = await Promise.all([
    PendingAction.findById(trace.actionId).lean(),
    TurnTrace.find({ actionId: trace.actionId }, 'trigger response spans createdAt').sort({ createdAt: 1, _id: 1 }).lean(),
  ]);
  const confirm = others.filter((one) => one.trigger === 'confirm').at(-1);
  const proposal = others.find((one) => one.trigger !== 'confirm');
  const isConfirm = trace.trigger === 'confirm';
  const made = (proposal ?? trace).response?.action ?? {}; // what the proposal turn answered with: kind, args, summary
  let state;
  if (row?.status === 'done') state = 'confirmed';
  else if (row?.status === 'cancelled') state = 'cancelled';
  else if (row) state = row.expiresAt < new Date() ? 'expired' : 'proposed';
  else if (confirm) state = confirm.spans?.some((span) => span.node === 'act') ? 'confirmed' : 'cancelled';
  else state = 'expired';
  const linked = isConfirm ? proposal : confirm;
  return { id: String(trace.actionId), kind: row?.kind ?? made.kind ?? null, state, summary: row?.summary ?? made.summary ?? null, result: confirm?.response?.text ?? null, linkedTraceId: linked ? String(linked._id) : null };
}

// GET /admin/traces/:id: the whole row, the e-mail of the user it belongs to and, for the Actions tab, the card it made or answered (null when there is none).
export async function getTrace(traceId) {
  const trace = await TurnTrace.findById(traceId).lean();
  if (!trace) throw notFound('Trace');
  const [user, action] = await Promise.all([trace.userId ? User.findById(trace.userId, 'email').lean() : null, cardOf(trace)]);
  return { ...asTrace(trace), userEmail: user?.email ?? null, action };
}

// GET /admin/traces/:id/session: the turns of THAT trace's user in the same channel and thread, oldest first, the trace itself among them (the last 200 at most). Another user's turns
// are never returned, whatever the thread key says: `userId` is in the filter. A receipt or a category suggestion has no thread, so it is a session of one.
export async function getTraceSession(traceId) {
  const trace = await TurnTrace.findById(traceId, 'userId channel threadKey request createdAt status ms trigger').lean();
  if (!trace) throw notFound('Trace');
  const turn = (one) => ({ id: String(one._id), createdAt: one.createdAt, question: one.request?.text ?? one.request?.note ?? null, status: one.status, ms: one.ms, trigger: one.trigger ?? null });
  if (!trace.channel || !trace.threadKey) return { items: [turn(trace)] };
  const recent = await TurnTrace.find({ userId: trace.userId, channel: trace.channel, threadKey: trace.threadKey, kind: 'turn' }, 'request createdAt status ms trigger')
    .sort({ createdAt: -1, _id: -1 })
    .limit(SESSION_TURNS)
    .lean();
  const items = recent.reverse();
  return { items: (items.some((one) => String(one._id) === String(trace._id)) ? items : [trace, ...items]).map(turn) };
}

// ---- errors (docs/02 §2.13.3 "/admin/errors", docs/04 §4.4) ----
// One aggregation on `turnTraces`, no collection of its own: failed traces grouped by status + reason, and the degraded spans (the request answered, a part failed) by node + reason.
const ERRORS_DEFAULT_MS = DAY_MS; // the last 24 h

// The groups of a $match, most frequent first (the newest first among equals): { ...id, count, firstSeen, lastSeen, channels }. A request with no channel (a receipt) adds none.
async function errorGroups(match, id, unwind) {
  const rows = await TurnTrace.aggregate([
    { $match: match },
    ...(unwind ? [{ $unwind: unwind }] : []),
    { $group: { _id: id, count: { $sum: 1 }, firstSeen: { $min: '$createdAt' }, lastSeen: { $max: '$createdAt' }, channels: { $addToSet: '$channel' } } },
    { $sort: { count: -1, lastSeen: -1 } },
  ]).option({ maxTimeMS: TRACE_QUERY_MS });
  return rows.map(({ _id, channels, ...rest }) => ({ ..._id, ...rest, channels: channels.filter(Boolean).sort() }));
}

// GET /admin/errors?from&to (default: the last 24 h): { from, to, summary: { errors, errorRate, top }, failed, degraded }. `errors` is the number of failed traces, `errorRate` that over all
// traces in the range (0 when there are none), `top` the most frequent failed group (null when none).
export async function getErrors({ from, to }) {
  const end = to ?? new Date();
  const start = from ?? new Date(end.getTime() - ERRORS_DEFAULT_MS);
  const range = { createdAt: { $gte: start, $lte: end } };
  const [failed, degraded, counted] = await Promise.all([
    errorGroups({ ...range, status: { $ne: 'ok' } }, { status: '$status', reason: '$reason' }),
    errorGroups({ ...range, 'degraded.0': { $exists: true } }, { node: '$degraded.node', reason: '$degraded.reason' }, '$degraded'),
    TurnTrace.aggregate([{ $match: range }, { $count: 'total' }]).option({ maxTimeMS: TRACE_QUERY_MS }),
  ]);
  const errors = failed.reduce((sum, group) => sum + group.count, 0);
  const total = counted[0]?.total ?? 0;
  const top = failed[0] ? { status: failed[0].status, reason: failed[0].reason, count: failed[0].count } : null;
  return { from: start, to: end, summary: { errors, errorRate: total ? Math.round((errors / total) * 10_000) / 10_000 : 0, top }, failed, degraded };
}

// ---- health (docs/02 §2.13.3 "/admin/health", docs/04 §4.4) ----
// The checks come from `agentHealthChecks`, which `monitor` on the agent host writes (Express only reads it), plus one live check made now: Express's own database ping and GET <AGENT_URL>/health.
const BOX_MS = 5 * 60 * 1000; // one box of the strip
const BOXES = (DAY_MS / BOX_MS); // 288: the last 24 hours
const BANNER_MS = 5 * 60 * 1000; // no row for this long, or the agent unreachable for this long
// The parts as the API names them → the keys of a row's `parts`. The agent is seen through its public URL (`agentPublic`); the agent host's own check is `agentLocal`. A row from before docs/02 §2.15 may also
// hold a part that is no longer checked: it is not listed here, so it is ignored.
const HEALTH_PARTS = { express: 'express', mongo: 'mongo', agent: 'agentPublic', agentLocal: 'agentLocal', embedder: 'embedder' };
const checksCollection = () => mongoose.connection.collection('agentHealthChecks');
const percent = (ok, down) => (ok + down === 0 ? null : Math.round((ok / (ok + down)) * 10_000) / 100); // `unknown` counts neither way

// The state of one 5-minute box from the checks inside it: nothing to count → none; all ok → ok; all down → down; some of each → partial.
const boxState = ({ ok, down }) => (ok + down === 0 ? 'none' : down === 0 ? 'ok' : ok === 0 ? 'down' : 'partial');

// Reading the rows: [] and nulls when the database does not answer, so a page about health still answers 200 (the live line says mongo is down).
async function healthRows(since, sevenDays) {
  try {
    const rows = await checksCollection().find({ at: { $gte: since } }, { projection: { at: 1, parts: 1, healed: 1 } }).sort({ at: 1 }).toArray();
    const sums = Object.fromEntries(Object.keys(HEALTH_PARTS).flatMap((part) => [[`ok_${part}`, { $sum: { $cond: [{ $eq: [`$parts.${HEALTH_PARTS[part]}`, 'ok'] }, 1, 0] } }], [`down_${part}`, { $sum: { $cond: [{ $eq: [`$parts.${HEALTH_PARTS[part]}`, 'down'] }, 1, 0] } }]]));
    const [week = {}] = await checksCollection().aggregate([{ $match: { at: { $gte: sevenDays } } }, { $group: { _id: null, ...sums } }]).toArray();
    const newest = await checksCollection().findOne({}, { sort: { at: -1 }, projection: { at: 1, parts: 1 } });
    const lastGood = Object.fromEntries(
      await Promise.all(Object.entries(HEALTH_PARTS).map(async ([part, key]) => [part, (await checksCollection().findOne({ [`parts.${key}`]: 'ok' }, { sort: { at: -1 }, projection: { at: 1 } }))?.at ?? null])),
    );
    return { rows, week, newest, lastGood };
  } catch (err) {
    console.warn(`[admin] health rows not read: ${err.name}`); // the class only
    return { rows: [], week: {}, newest: null, lastGood: Object.fromEntries(Object.keys(HEALTH_PARTS).map((part) => [part, null])) };
  }
}

// null, or why the banner shows: `no_data` when no row has arrived for 5 minutes (`since` is the last row's time, null when none ever came), `agent_down` when the rows say the agent has been
// unreachable through its public URL for 5 minutes or more (`since` is the first row of that streak). Only `down` counts: `unknown` (AGENT_URL unset) is not an outage.
function bannerOf(rows, newest, nowMs) {
  if (!newest || nowMs - newest.at.getTime() >= BANNER_MS) return { kind: 'no_data', since: newest?.at ?? null };
  let since = null;
  for (let i = rows.length - 1; i >= 0 && rows[i].parts?.agentPublic === 'down'; i -= 1) since = rows[i].at;
  return since && nowMs - since.getTime() >= BANNER_MS ? { kind: 'agent_down', since } : null;
}

// The Haiku line of the health page (docs/02 §2.15.2): `ok` when the agent answers and says it has a key, `failing` with `error` ("400 invalid_request_error") when it says Anthropic refuses
// the key, else `not_configured`, and this month's spend from `modelUsage` (zeros with no row; Express
// reads the row and never writes it). There is no limit to be reached: the spend is for the admin's eyes, and the limit that matters is the one set in the Anthropic Console.
async function haikuLine(state, error) {
  const month = monthKey(new Date());
  const row = await ModelUsage.findOne({ month, provider: 'anthropic' }).lean().catch(() => null);
  return { state, ...(state === 'failing' && { error }), month, usd: row?.usd ?? 0, inputTokens: row?.inputTokens ?? 0, outputTokens: row?.outputTokens ?? 0 };
}

// GET /admin/health: { now, history, uptime, banner, healed, haiku }. A dead agent is 200 with red parts, never an error.
export async function getHealth() {
  const nowMs = Date.now();
  const [probe, ping] = await Promise.all([probeAgent(), mongoose.connection.db.admin().ping().then(() => 'ok', () => 'down')]);
  const start = (Math.floor(nowMs / BOX_MS) + 1) * BOX_MS - BOXES * BOX_MS; // the first box begins 24 h before the end of the box that holds now
  const { rows, week, newest, lastGood } = await healthRows(new Date(start), new Date(nowMs - 7 * DAY_MS));

  const liveState = { express: 'ok', mongo: ping, agent: probe.agent === 'not_configured' ? 'unknown' : probe.agent, embedder: probe.embedder };
  const now = {};
  for (const part of Object.keys(HEALTH_PARTS)) {
    if (part === 'agentLocal') {
      // Express cannot see the agent host itself: the newest row says, with its time.
      now.agentLocal = { state: newest?.parts?.agentLocal ?? 'unknown', lastGoodAt: lastGood.agentLocal, checkedAt: newest?.at ?? null };
    } else {
      now[part] = { state: liveState[part], lastGoodAt: liveState[part] === 'ok' ? new Date(nowMs) : lastGood[part] };
    }
  }

  const history = {};
  const uptime = {};
  const dayAgo = nowMs - DAY_MS;
  for (const [part, key] of Object.entries(HEALTH_PARTS)) {
    const boxes = Array.from({ length: BOXES }, (_, i) => ({ at: new Date(start + i * BOX_MS), ok: 0, down: 0 }));
    let ok = 0;
    let down = 0;
    for (const row of rows) {
      const state = row.parts?.[key];
      const box = boxes[Math.floor((row.at.getTime() - start) / BOX_MS)];
      if (box && state === 'ok') box.ok += 1;
      if (box && state === 'down') box.down += 1;
      if (row.at.getTime() >= dayAgo && state === 'ok') ok += 1;
      if (row.at.getTime() >= dayAgo && state === 'down') down += 1;
    }
    history[part] = boxes.map((box) => ({ at: box.at, state: boxState(box) }));
    uptime[part] = { h24: percent(ok, down), d7: percent(week[`ok_${part}`] ?? 0, week[`down_${part}`] ?? 0) };
  }
  // The times the tunnel was healed in these 24 hours (the heal script's `healed`, copied into a row by `monitor`), oldest first: the drill and the page show that the script acted.
  const healed = rows.filter((row) => row.healed && row.healed.getTime() >= dayAgo).map((row) => row.healed); // `monitor` copies the time of a heal into a row, which can be a row of today for a heal of days ago: only a heal of the last 24 hours counts
  return { now, history, uptime, banner: bannerOf(rows, newest, nowMs), healed, haiku: await haikuLine(probe.agent === 'ok' ? probe.haiku : 'not_configured', probe.haikuError) };
}

// ---- versioned config (docs/02 §2.13.4, docs/04 §4.4): read here, written only by the agent ----
// `agentConfigVersions` holds, per prompt, skill and tool, the version-0 row the agent writes on start (the file, "from code") and every saved version. Express reads it, never writes it;
// a save and a roll back go through the agent (services/agent.js). A skill's and a tool's read-only facts come from `agentSkills` and `agentTools`, which the agent keeps in step with the files.
const configRows = () => mongoose.connection.collection('agentConfigVersions');

// The version in use: the one saved version that is active, or 0 when none is (a version-0 row is never active: "no active row" means the files).
const activeOf = (rows) => rows.find((row) => row.active)?.version ?? 0;

// GET /admin/config/:kind → { items: [{ key, activeVersion, versions, updatedAt, ...read-only facts }] }, by key. `versions` counts the saved ones (not version 0), `updatedAt` is the
// newest row's time. A skill adds its mode, labels and tool names; a tool its description, parameters, sideEffect and the skills that use it.
export async function listConfig(kind) {
  // `retired`: a prompt key of before T88 (`generate_answer.vi`, ...) that has no file any more: its rows stay as history in the database and are not listed (docs/02 §2.14.1)
  const rows = await configRows().find({ kind, retired: { $ne: true } }, { projection: { key: 1, version: 1, active: 1, createdAt: 1, 'body.enabled': 1 } }).toArray();
  const byKey = Map.groupBy(rows, (row) => row.key);
  const items = [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, own]) => ({
    key,
    activeVersion: activeOf(own),
    versions: own.filter((row) => row.version > 0).length,
    updatedAt: own.reduce((newest, row) => (row.createdAt > newest ? row.createdAt : newest), own[0].createdAt),
    // The saved switch of a skill or a tool (the version in use, version 0 when none is): what the list's switch shows. A prompt has none.
    ...(kind === 'prompt' ? {} : { enabled: (own.find((row) => row.active) ?? own.find((row) => row.version === 0))?.body?.enabled ?? null }),
  }));
  if (kind === 'skill') {
    const skills = await mongoose.connection.collection('agentSkills').find({ userId: null }, { projection: { code: 1, labelVi: 1, labelEn: 1, mode: 1, tools: 1 } }).toArray();
    const known = new Map(skills.map((skill) => [skill.code, skill]));
    for (const item of items) {
      const skill = known.get(item.key);
      Object.assign(item, { mode: skill?.mode ?? null, labelVi: skill?.labelVi ?? null, labelEn: skill?.labelEn ?? null, tools: (skill?.tools ?? []).map((tool) => tool.name) });
    }
  }
  if (kind === 'tool') {
    const [tools, skills] = await Promise.all([
      mongoose.connection.collection('agentTools').find({}, { projection: { name: 1, description: 1, parameters: 1, sideEffect: 1 } }).toArray(),
      mongoose.connection.collection('agentSkills').find({ userId: null }, { projection: { code: 1, tools: 1 } }).toArray(),
    ]);
    const known = new Map(tools.map((tool) => [tool.name, tool]));
    for (const item of items) {
      const tool = known.get(item.key);
      Object.assign(item, {
        description: tool?.description ?? null,
        parameters: tool?.parameters ?? null,
        sideEffect: tool?.sideEffect ?? null,
        skills: skills.filter((skill) => (skill.tools ?? []).some((one) => one.name === item.key)).map((skill) => skill.code).sort(),
      });
    }
  }
  return { items };
}

// GET /admin/config/:kind/:key/versions → { activeVersion, items }: newest first, version 0 "from code" last, each { version, body, active, note, authorId, authorName, createdAt }.
// The client compares two of them side by side from these bodies. 404 for a key the agent has not written (or does not have).
export async function listConfigVersions(kind, key) {
  const rows = await configRows().find({ kind, key, retired: { $ne: true } }).sort({ version: -1 }).toArray();
  if (rows.length === 0) throw notFound('Prompt, skill or tool');
  const authorIds = [...new Set(rows.map((row) => row.authorId).filter(Boolean).map(String))];
  const authors = authorIds.length ? await User.find({ _id: mongoose.trusted({ $in: authorIds }) }, 'name').lean() : [];
  const names = new Map(authors.map((user) => [String(user._id), user.name]));
  return {
    activeVersion: activeOf(rows),
    items: rows.map((row) => ({
      version: row.version,
      body: row.body,
      active: Boolean(row.active),
      note: row.note ?? null,
      authorId: row.authorId ? String(row.authorId) : null,
      authorName: row.authorId ? (names.get(String(row.authorId)) ?? null) : null,
      createdAt: row.createdAt,
    })),
  };
}

// POST /admin/config/:kind/:key {body, note?} and …/activate {version}: the agent checks, writes and flips; Express passes the admin's id and answers what the agent did.
export const saveConfigVersion = (kind, key, { body, note }, adminId) => saveConfig({ kind, key, body, note, authorId: adminId });
export const activateConfigVersion = (kind, key, { version }, adminId) => activateConfig({ kind, key, version, authorId: adminId });
