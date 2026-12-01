import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { AppSetting } from '../models/AppSetting.js';
import { Category } from '../models/Category.js';
import { ChatLink } from '../models/ChatLink.js';
import { PendingAction } from '../models/PendingAction.js';
import { Session } from '../models/Session.js';
import { Transaction } from '../models/Transaction.js';
import { TurnTrace } from '../models/TurnTrace.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { runtimeSwitch } from './agent.js';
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

// GET /admin/assistant (docs/04 §4.4): the runtime switch for the local model (`appSettings`), and ASSISTANT_ENABLED beside it, the ceiling the switch
// cannot lift: with `envEnabled` false the model stays off whatever the switch says, so the page can tell the admin.
export async function getAssistantSwitch() {
  return { assistantEnabled: await runtimeSwitch(), envEnabled: env.ASSISTANT_ENABLED };
}

// PATCH /admin/assistant { assistantEnabled }: the next question sees it, with no redeploy. One document, made by the first change.
export async function setAssistantSwitch(assistantEnabled) {
  await AppSetting.updateOne({ _id: 'global' }, { assistantEnabled }, { upsert: true });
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
  Object.assign(match, Object.fromEntries(Object.entries({ channel, kind, route, skillCode: skill, status, reason }).filter(([, value]) => value)));
  if (node) match['degraded.node'] = node;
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
