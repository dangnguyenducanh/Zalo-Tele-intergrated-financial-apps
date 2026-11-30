import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { earlyWarningText, sendProactive } from '../bot/core.js';
import { telegram } from '../bot/telegram.js';
import { ChatLink } from '../models/ChatLink.js';
import { Notice } from '../models/Notice.js';
import { User } from '../models/User.js';
import { monthKey, vnParts } from '../utils/vnTime.js';
import { agentConfigured, turn, vietnamToday } from './agent.js';
import { earlyWarnings, shiftMonth } from './budgets.js';

// The daily cron (docs/02 §2.11.2 "Cron engine", docs/04 §4.11): Vercel calls GET /api/cron/daily once a day at 20:00 Vietnam time, and an admin
// can run the same loop by hand (POST /api/admin/cron/daily). It decides what each opted-in user is due, asks the agent service for the text
// (`/v1/turn`, trigger schedule), writes the `notices` row, and only then sends. The unique row is the whole protection against sending twice,
// so a second run, a second press or an overlap with the cron sends nothing again.
//
// What a user is due (decision D21): `daily` users get the evening digest, with the early over-budget warning (B2) in it; `daily` and `weekly` users get
// the weekly report on Sunday evening and the monthly report on day 1 (B4). A day 1 that is a Sunday is all three: each its own message and notice.

const DIGEST = { kind: 'digest', skill: 'ban_tin_toi' };
const CHAT_ORDER = ['telegram', 'zalo', 'whatsapp']; // a user on several apps gets Telegram only, else Zalo; WhatsApp has no proactive send until T70
const MAX_WARNINGS = 3; // early warnings in one digest; the rest stay unmarked and come on a later evening, so a warning is never marked and then cut off

// 'YYYY-Www': the ISO week (Monday to Sunday, numbered by the year its Thursday is in) of the Vietnam day the instant falls on. The key of a weekly
// report and, with the budget, of an early warning ("at most one per budget per week").
export function isoWeek(date) {
  const { year, month, day } = vnParts(date);
  const thursday = new Date(Date.UTC(year, month - 1, day));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7)); // the Thursday of this Monday-to-Sunday week
  const week = Math.ceil(((thursday - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// The reports due on the Vietnam day of `now`, besides the digest: { kind, skill, key, month?, budgetsFor? }. `key` is what makes the notice one of its kind
// (the week; the month reported). The monthly report is about the month that just ended, and its buttons are for the budgets of the month that began.
function reportsDue(now) {
  const { year, month, day } = vnParts(now);
  const due = [];
  if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 0) due.push({ kind: 'week', skill: 'tong_ket_tuan', key: isoWeek(now) });
  if (day === 1) {
    const ended = shiftMonth(monthKey(now), -1);
    due.push({ kind: 'month', skill: 'tong_ket_thang', key: ended, month: ended, budgetsFor: monthKey(now) });
  }
  return due;
}

// The chat the notice goes to: the first link in CHAT_ORDER, or null when the user has none (the web shows the notice, T55).
async function chatOf(userId) {
  const links = await ChatLink.find({ userId });
  return CHAT_ORDER.map((platform) => links.find((link) => link.platform === platform)).find(Boolean) ?? null;
}

// The scheduled turn for `skill`. A scheduled turn belongs to the chat it will be sent to; a user with no chat gets a thread of its own, not the drawer's ("web").
// `requestId` is unique per user in the agent, and a user can have a digest and two reports in one run, so each message has its own.
function ask(user, link, skill, requestId, month) {
  return turn({ trigger: 'schedule', userId: user._id, channel: link?.platform ?? 'web', threadKey: link?.chatId ?? 'notices', requestId, skill, language: user.language, month });
}

// Writes the row (the text as it is sent, so the web shows it too), then sends. → 'sent' (to a chat now), 'pending' (kept for their next Zalo reply),
// 'stored' (a row only: no chat, or WhatsApp), 'skipped' (another run wrote the row first). `warned` are the keys of the early warnings in the text: they are
// marked after the row, so a run that lost the row marks nothing and its warnings are still due. `budgetsFor`: a monthly report's buttons are for that month.
async function deliver(user, link, { kind, key, text, card, budgetsFor, warned = [] }) {
  const channel = link?.platform ?? 'web';
  try {
    await Notice.create({ userId: user._id, kind, key, text, pending: channel === 'zalo' });
  } catch (err) {
    if (err.code === 11000) return 'skipped'; // another run wrote it between the check and now
    throw err;
  }
  if (warned.length > 0) {
    // A marker has no text, so the web banner never shows it: it only says "warned about this budget this week".
    await Notice.insertMany(warned.map((marker) => ({ userId: user._id, kind: 'pace', key: marker, text: '' })), { ordered: false }).catch((err) => {
      if (err.code !== 11000) throw err;
    });
  }
  if (channel === 'telegram') {
    await sendProactive(telegram, link, user.language, { text, card }, { budgetsFor });
    return 'sent';
  }
  return channel === 'zalo' ? 'pending' : 'stored';
}

// B2 (docs/02 §2.11.2): this month's budgets heading over their limit while still under 80 % used, minus those already warned about this ISO week (a `pace`
// notice whose key has the budget and the week), the furthest over first and at most MAX_WARNINGS. → [{ budget, key }]
async function dueWarnings(userId, now) {
  const budgets = await earlyWarnings(userId, now);
  if (budgets.length === 0) return [];
  const week = isoWeek(now);
  const keys = budgets.map((budget) => `pace:${budget.id}:${week}`);
  const marked = new Set((await Notice.find({ userId, kind: 'pace', key: mongoose.trusted({ $in: keys }) }, { key: 1 }).lean()).map((row) => row.key));
  return budgets.map((budget, i) => ({ budget, key: keys[i] })).filter(({ key }) => !marked.has(key)).slice(0, MAX_WARNINGS);
}

// One user's evening digest. A turn that fails throws: no row is written and the caller goes on to the next message. The agent's text is the digest; the early
// warnings (Express adds them: the agent's role cannot read notices) go first, so a cut at 1,500 characters never takes them, and on a day the agent has nothing to
// say they are the digest.
async function digestFor(user, findLink, { now, today, requestId }) {
  const userId = user._id;
  if (user.notify !== 'daily') return 'skipped'; // D21: weekly users get the weekly and monthly reports, no evening digest and so no early warning
  if (!agentConfigured() || (await Notice.exists({ userId, kind: DIGEST.kind, key: today }))) return 'skipped';

  const link = await findLink();
  const answer = await ask(user, link, DIGEST.skill, requestId);
  const warnings = await dueWarnings(userId, now);
  const early = warnings.length > 0 && (await earlyWarningText(user.language, warnings.map(({ budget }) => budget), now));
  const text = [early, answer.text?.trim() && answer.text].filter(Boolean).join('\n\n');
  if (!text) return 'skipped'; // a quiet day: nothing is written or sent
  return deliver(user, link, { kind: DIGEST.kind, key: today, text, card: answer.card, warned: warnings.map(({ key }) => key) });
}

// One user's weekly or monthly report (`job`, from reportsDue). The same rules as the digest: a notice that exists is skipped before the agent is asked, an
// empty text writes nothing, a failed turn throws.
async function reportFor(user, findLink, { requestId }, { kind, skill, key, month, budgetsFor }) {
  if (!agentConfigured() || (await Notice.exists({ userId: user._id, kind, key }))) return 'skipped';
  const link = await findLink();
  const answer = await ask(user, link, skill, `${requestId}:${kind}`, month);
  if (!answer.text?.trim()) return 'skipped';
  return deliver(user, link, { kind, key, text: answer.text, card: answer.card, budgetsFor });
}

// Runs the loop once. → { users, sent, pending, stored, skipped, failed } (counts only: never a name, text or figure). Each message a user is due counts on
// its own, and one that fails does not stop the others of that user.
// One sequential loop, as the agent service answers one turn at a time on one GPU. ponytail: it must finish inside the function's 300 s
// (vercel.json maxDuration) and a turn may take up to 25 s, so a night with a slow agent covers about a dozen users and the rest wait for tomorrow
// (a user skipped by a timeout has no row, so the admin button catches them up); a queue or one call per user is the way out when users grow.
export async function runDaily(now = new Date()) {
  const counts = { users: 0, sent: 0, pending: 0, stored: 0, skipped: 0, failed: 0 };
  const run = { now, today: vietnamToday(now), requestId: `cron:${randomUUID()}` }; // new for each run: a fixed id would let a quiet earlier run block the evening digest
  const messages = [
    { kind: DIGEST.kind, send: (user, findLink) => digestFor(user, findLink, run) },
    ...reportsDue(now).map((job) => ({ kind: job.kind, send: (user, findLink) => reportFor(user, findLink, run, job) })),
  ];
  const due = User.find({ status: 'active', notify: mongoose.trusted({ $ne: 'off' }) }).sort({ _id: 1 }).cursor();
  for await (const user of due) {
    counts.users += 1;
    let found; // the user's chat, looked up once and only when a message needs it
    const findLink = () => (found ??= chatOf(user._id));
    for (const { kind, send } of messages) {
      try {
        counts[await send(user, findLink)] += 1;
      } catch (err) {
        counts.failed += 1;
        console.warn(`[cron] ${kind} failed: ${err.code ?? err.name}`); // never the text, a figure or a name
      }
    }
  }
  return counts;
}
