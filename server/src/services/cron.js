import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { sendProactive } from '../bot/core.js';
import { telegram } from '../bot/telegram.js';
import { ChatLink } from '../models/ChatLink.js';
import { Notice } from '../models/Notice.js';
import { User } from '../models/User.js';
import { agentConfigured, turn, vietnamToday } from './agent.js';

// The daily cron (docs/02 §2.11.2 "Cron engine", docs/04 §4.11): Vercel calls GET /api/cron/daily once a day at 20:00 Vietnam time, and an admin
// can run the same loop by hand (POST /api/admin/cron/daily). It decides what each opted-in user is due, asks the agent service for the text
// (`/v1/turn`, trigger schedule), writes the `notices` row, and only then sends. The unique row is the whole protection against sending twice,
// so a second run, a second press or an overlap with the cron sends nothing again.

const DIGEST = { kind: 'digest', skill: 'ban_tin_toi' }; // the evening digest; the weekly and monthly reports (T58) and the warning (T61) add their own
const CHAT_ORDER = ['telegram', 'zalo', 'whatsapp']; // a user on several apps gets Telegram only, else Zalo; WhatsApp has no proactive send until T70

// The chat the notice goes to: the first link in CHAT_ORDER, or null when the user has none (the web shows the notice, T55).
async function chatOf(userId) {
  const links = await ChatLink.find({ userId });
  return CHAT_ORDER.map((platform) => links.find((link) => link.platform === platform)).find(Boolean) ?? null;
}

// One user's evening digest. → 'sent' (to a chat now), 'pending' (kept for their next Zalo reply), 'stored' (a row only: no chat, or WhatsApp), 'skipped'.
// A turn that fails throws: no row is written and the caller goes on to the next user.
async function digestFor(user, key, requestId) {
  const userId = user._id;
  if (user.notify !== 'daily') return 'skipped'; // D21: weekly users get the weekly and monthly reports, no evening digest
  if (!agentConfigured() || (await Notice.exists({ userId, kind: DIGEST.kind, key }))) return 'skipped';

  const link = await chatOf(userId);
  // A scheduled turn belongs to the chat it will be sent to. A user with no chat gets a thread of its own, not the drawer's ("web").
  const channel = link?.platform ?? 'web';
  const answer = await turn({ trigger: 'schedule', userId, channel, threadKey: link?.chatId ?? 'notices', requestId, skill: DIGEST.skill, language: user.language });
  if (!answer.text?.trim()) return 'skipped'; // a quiet day: nothing is written or sent

  try {
    await Notice.create({ userId, kind: DIGEST.kind, key, text: answer.text, pending: channel === 'zalo' });
  } catch (err) {
    if (err.code === 11000) return 'skipped'; // another run wrote it between the check and now
    throw err;
  }
  if (channel === 'telegram') {
    await sendProactive(telegram, link, user.language, answer);
    return 'sent';
  }
  return channel === 'zalo' ? 'pending' : 'stored';
}

// Runs the loop once. → { users, sent, pending, stored, skipped, failed } (counts only: never a name, text or figure).
// One sequential loop, as the agent service answers one turn at a time on one GPU. ponytail: it must finish inside the function's 300 s
// (vercel.json maxDuration) and a turn may take up to 25 s, so a night with a slow agent covers about a dozen users and the rest wait for tomorrow
// (a user skipped by a timeout has no row, so the admin button catches them up); a queue or one call per user is the way out when users grow.
export async function runDaily(now = new Date()) {
  const counts = { users: 0, sent: 0, pending: 0, stored: 0, skipped: 0, failed: 0 };
  const key = vietnamToday(now);
  const requestId = `cron:${randomUUID()}`; // new for each run: a fixed id would let a quiet earlier run block the evening digest
  const due = User.find({ status: 'active', notify: mongoose.trusted({ $ne: 'off' }) }).sort({ _id: 1 }).cursor();
  for await (const user of due) {
    counts.users += 1;
    try {
      counts[await digestFor(user, key, requestId)] += 1;
    } catch (err) {
      counts.failed += 1;
      console.warn(`[cron] ${DIGEST.kind} failed: ${err.code ?? err.name}`); // never the text, a figure or a name
    }
  }
  return counts;
}
