import mongoose from 'mongoose';

const { Mixed, ObjectId } = mongoose.Schema.Types;

// docs/03 §3.7 `turnTraces`: one row per agent request (a turn, a receipt photo, a category suggestion). The agent service writes it when the request ends;
// Express inserts a STUB when it got no answer from the agent (services/agent.js) and reads the rows for /api/admin/traces. It is the one collection both write,
// like `pendingActions`. The collection and its indexes belong to `python -m agent.setup` (the agent's role cannot create them), so this model creates nothing:
// no index, and no collection when the app starts. `minimize: false` keeps an empty `configVersions: {}` as the agent wrote it.
// It holds the user's question and the answer in full: only the admin routes read it, and nothing here is ever logged.
const turnTraceSchema = new mongoose.Schema(
  {
    turnId: String, // the agent's own id (the one its log lines print); null on a stub
    requestId: String, // the id Express sent on the call: a turn's idempotency id, or a uuid for a receipt and a category suggestion
    kind: { type: String, enum: ['turn', 'receipt', 'categorize'] },
    trigger: String, // chat | confirm | schedule | event; null for a receipt and a category suggestion
    userId: { type: ObjectId, ref: 'User' },
    channel: String,
    threadKey: String,
    language: String, // the request's `language` (the app's)
    lang: String, // vi | en: the reply language the turn used (docs/02 §2.14.1); null on a receipt, a category suggestion and a stub
    route: String, // rules | model; null on a stub
    skillCode: String,
    retrieval: String, // direct | choose | none
    model: String, // the served name of the model that answered (claude-haiku-5-5; qwen3.5-2b on a trace from before docs/02 §2.15)
    provider: String, // anthropic (local on a trace from before docs/02 §2.15): the provider of that model; null on a stub and a trace from before the field
    promptTokens: Number,
    completionTokens: Number,
    costUsd: Number, // what the model calls cost at the agent's price list (agent/usage.py), the sum of the spans' own; 0 when no model answered; absent on a stub, when a call was billed but failed (refusal, not_json) and on an older trace
    ms: Number,
    status: String, // 'ok' or the error code the request ended with
    reason: String, // the error class or a short word: TypeError, TimeoutError, status 502
    degraded: [Mixed], // [{ node, reason }]: a part failed while the request still answered
    configVersions: Mixed, // { 'prompt:generate_answer': 3, 'skill:so_du_vi': 0 }; 0 = from code
    request: Mixed, // the body Express sent: never the bearer secret, a photo only as its placeholder
    response: Mixed,
    actionId: ObjectId, // the pendingActions card the turn made or answered
    spans: [Mixed], // [{ node, startMs, ms, status, error?, input, output, prompt?, tokens?: { prompt, completion }, costUsd? (both absent with no model call or a call billed but failed), retrieval?, toolCalls? }]
    bytes: Number,
    createdAt: Date,
  },
  { collection: 'turnTraces', autoIndex: false, autoCreate: false, versionKey: false, minimize: false, bufferCommands: false }, // no buffering: a stub insert with no database fails at once, it never holds an answer back
);

export const TurnTrace = mongoose.model('TurnTrace', turnTraceSchema);
