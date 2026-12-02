// The Dashboard drawer's endpoints (docs/02 §2.11.5, docs/04 §4.4 Assistant). A question goes to the agent service through
// services/agent.js; a capture ("phở 45k") never does, it gets the quick-add preview. Express never writes an agentTurns row
// (the agent does): it reads the thread and the daily count, and "Xoá" only sets `clearedAt`. A change the model proposes comes back as a confirm
// card only after services/pendingActions.js has checked it against the user's own words (T69); Đồng ý and Thôi are the two action routes below.
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { classify } from '../bot/ask.js';
import { messagesFor } from '../bot/core.js';
import { requireAuth } from '../middleware/auth.js';
import { AgentTurn } from '../models/AgentTurn.js';
import { User } from '../models/User.js';
import { agentConfigured, haikuState, modelOn } from '../services/agent.js';
import { cancelAction, cardOf, cardsFor, chatTurn, confirmAction, isKnownCard } from '../services/pendingActions.js';
import { previewTransactions } from '../services/transactions.js';
import { dayRange } from '../utils/vnTime.js';
import { month } from './budgets.js';

const router = Router();
router.use(requireAuth);

const WEB = { channel: 'web', threadKey: 'web' }; // the drawer's thread (docs/03 §3.7 agentTurns)
const DAILY_CAP = 30; // web questions per user per Vietnam day: CAPS['web'] in agent/graph.py, which does the blocking (docs/02 §2.11.4)
const THREAD_TURNS = 6;
const ASK_BACK_GRACE_MS = 24 * 60 * 60 * 1000; // a lapsed ask-back still gets the "expired" line for a day (docs/02 §2.11.3)
const EXPIRED = { vi: 'Câu hỏi đã hết hạn, hãy hỏi lại', en: 'That question has expired, please ask it again' };

const chatBody = z.object({
  message: z.string().trim().min(1).max(500),
  month: month.optional(),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be an id'), // the drawer's randomUUID(); no ":" so it can never look like a chat reference
});

// The same rule as the agent's cap (docs/02 §2.11.4, D16): this Vietnam day's web chat turns, not the ones that named a skill
// (a command). Rows "Xoá" hid still count, so clearing gives nothing back.
async function remainingToday(userId) {
  const asked = await AgentTurn.countDocuments({
    userId,
    channel: 'web',
    trigger: 'chat',
    command: mongoose.trusted({ $ne: true }),
    createdAt: mongoose.trusted({ $gte: dayRange(new Date()).start }),
  });
  return Math.max(0, DAILY_CAP - asked);
}

// Did the agent's last "which one?" lapse, less than a day ago? (Live, or none: a bare 1-3 is a normal question; the agent runs the
// option.) The latest ask-back of this user's web thread decides, the way the agent reads it; "Xoá"-hidden ones are ignored.
async function askBackLapsed(userId) {
  const now = Date.now();
  const row = await AgentTurn.findOne(
    { userId, ...WEB, clearedAt: null, 'askBack.expiresAt': mongoose.trusted({ $gte: new Date(now - ASK_BACK_GRACE_MS) }) },
    { 'askBack.expiresAt': 1 },
  )
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  return Boolean(row) && row.askBack.expiresAt.getTime() <= now;
}

// The model that worded an answer, for the badge (docs/02 §2.14.2): the row's `provider` (local → qwen, anthropic → haiku), null for a template answer and for a row from before the field.
const MODEL_OF = { local: 'qwen', anthropic: 'haiku' };
const modelOf = (row) => (row?.route === 'agent' || row?.route === 'fallback' ? (MODEL_OF[row.provider] ?? null) : null);

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'must be an id') });

// `cards`: the pendingActions rows of the thread's proposals (id → row). A turn that made a card carries it with its state; one Express refused (its row is
// `refused`) says so in place of the agent's "I suggest …", and one whose row the 10-minute TTL has removed is its text alone. The confirm turn's own row
// (trigger `confirm`) answers a card and is never one.
const toTurn = (row, cards, m) => {
  const card = row.trigger === 'chat' && row.actionId ? cards.get(String(row.actionId)) : null;
  return {
    id: String(row._id),
    question: row.question ?? null,
    text: card?.refused ? m.proposalRefused : row.answer,
    route: row.route,
    model: modelOf(row),
    lang: row.lang ?? null, // the language the answer is in (docs/02 §2.14.1), so the drawer writes the sources line in it; null on a row from before the field
    facts: row.facts ?? [],
    sources: row.sources ?? [],
    followups: row.followups ?? [],
    ...(row.card && { card: row.card }), // passed through unchanged
    ...(card && !card.refused && isKnownCard(card) && { action: cardOf(card) }),
    createdAt: row.createdAt,
  };
};

router.post('/chat', async (req, res) => {
  const { message, month: period, requestId } = chatBody.parse(req.body);
  const userId = req.user.id;
  const user = await User.findById(userId).select('language').lean();
  const language = user?.language === 'en' ? 'en' : 'vi';
  const reply = async (body) => res.json({ ...body, remainingToday: await remainingToday(userId) });

  // A bare 1, 2 or 3 after an ask-back that has run out: never a capture (it would read "2" as 2.000 ₫) and never a new question.
  if (agentConfigured() && /^[1-3]$/.test(message) && (await askBackLapsed(userId))) {
    return reply({ route: 'rules', text: EXPIRED[language], facts: [], sources: [], followups: [] });
  }
  // In the drawer a follow-up is always on (docs/02 §2.11.1 rule 7): a bare number is no amount, "phở 45k" still is one.
  if (classify(message, { followUp: true }) === 'capture') {
    return reply({ route: 'capture', capture: await previewTransactions(userId, message) });
  }
  if (!agentConfigured()) return reply({ route: 'off', text: messagesFor(language).help, facts: [], sources: [], followups: [] });

  const answer = await chatTurn({ userId, ...WEB, requestId, text: message, language, month: period });
  const row = await AgentTurn.findOne({ userId, ...WEB, requestId }, 'provider route').lean(); // the agent wrote it with the answer: the model that worded it
  return reply({
    route: answer.route,
    text: answer.text,
    model: modelOf(row),
    lang: answer.lang ?? null,
    facts: answer.facts ?? [],
    sources: answer.sources ?? [],
    followups: answer.followups ?? [],
    ...(answer.card && { card: answer.card }),
    ...(answer.action && { action: answer.action }), // a confirm card, already checked against the user's own words
  });
});

// The picker's data (docs/02 §2.14.2): the user's choice, and whether Haiku 5.5 can be used now (ok | off | not_configured: the admin switch and the month's limit, a key and a live agent).
router.get('/models', async (req, res) => {
  const [user, haiku] = await Promise.all([User.findById(req.user.id).select('assistantModel').lean(), haikuState()]);
  res.json({ assistantModel: user?.assistantModel ?? 'qwen', haiku });
});

router.get('/thread', async (req, res) => {
  const rows = await AgentTurn.find({ userId: req.user.id, ...WEB, clearedAt: null, answer: mongoose.trusted({ $ne: null }) })
    .sort({ createdAt: -1, _id: -1 })
    .limit(THREAD_TURNS)
    .lean();
  // ai.on: false when a question asked now would not reach the model (docs/05 §5.10.1); the drawer then says answers come from templates.
  const [on, remaining, user, cards] = await Promise.all([
    modelOn(req.user.id),
    remainingToday(req.user.id),
    User.findById(req.user.id).select('language').lean(),
    cardsFor(req.user.id, rows.filter((row) => row.actionId).map((row) => row.actionId)),
  ]);
  const m = messagesFor(user?.language);
  res.json({ turns: rows.reverse().map((row) => toTurn(row, cards, m)), ai: { on, remainingToday: remaining } });
});

// "Xoá": hides the thread, the one write Express makes to an agent collection. Rows are never deleted, so the daily count stays.
router.delete('/thread', async (req, res) => {
  await AgentTurn.updateMany({ userId: req.user.id, ...WEB, clearedAt: null }, { clearedAt: new Date() });
  res.sendStatus(204);
});

// Đồng ý and Thôi on a confirm card (docs/04 §4.4 Assistant). The card is the user's own, waiting and under 10 minutes old, or 404; answered already, 409.
router.post('/actions/:id/confirm', async (req, res) => {
  res.json(await confirmAction(req.user.id, idParam.parse(req.params).id));
});

router.post('/actions/:id/cancel', async (req, res) => {
  res.json(await cancelAction(req.user.id, idParam.parse(req.params).id));
});

export default router;
