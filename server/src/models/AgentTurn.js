import mongoose from 'mongoose';

const { Mixed, ObjectId } = mongoose.Schema.Types;

// docs/03 §3.7 `agentTurns`: one row per turn of the agent service, which writes it. Express only reads it (the drawer's thread and
// the daily count) and sets `clearedAt` ("Xoá"). The collection, its unique (userId, requestId) index and its 30-day TTL belong to
// `python -m agent.setup`, because the agent's MongoDB role has no right to create them, so this model creates nothing:
// no index, and no collection when the app starts.
const agentTurnSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: 'User' },
    channel: { type: String, enum: ['web', 'telegram', 'zalo', 'whatsapp'] },
    threadKey: String, // "web" for the drawer, the chat's id on a chat app
    requestId: String,
    trigger: { type: String, enum: ['chat', 'confirm', 'schedule', 'event'] },
    command: Boolean, // a chat turn that named its skill (/dubao …): it never counts against the daily cap (D16)
    question: String,
    answer: String, // null until the agent has finished the turn
    route: String,
    model: String, // the served name of the model that worded the answer (claude-haiku-5-5; qwen3.5-2b on a row from before docs/02 §2.15); null for a template
    provider: String, // anthropic (local on a row from before docs/02 §2.15): the provider of that model; null when no model answered and on a row from before the field
    lang: String, // vi | en: the language the turn answered in (docs/02 §2.14.1); null on a row written before the field. The agent writes it; Express only reads it
    facts: [Mixed],
    sources: [String],
    followups: [String],
    card: Mixed, // what the agent sent, passed to the web unchanged
    askBack: Mixed, // { question, options, expiresAt } of a "which one?" turn (docs/02 §2.11.3)
    toolCalls: [Mixed], // [{ tool, args, ok, ms, ids?, error? }]: `ids` are the transaction ids a read tool returned, the only ones a delete card may name (docs/02 §2.11.4)
    actionId: ObjectId, // the pendingActions card this turn made (a proposal) or answers (a confirm turn), T68
    clearedAt: Date,
    createdAt: Date,
  },
  { collection: 'agentTurns', autoIndex: false, autoCreate: false, versionKey: false },
);

export const AgentTurn = mongoose.model('AgentTurn', agentTurnSchema);
