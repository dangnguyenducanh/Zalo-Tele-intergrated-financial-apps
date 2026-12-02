import mongoose from 'mongoose';

const { Mixed, ObjectId } = mongoose.Schema.Types;

// docs/03 §3.7 `pendingActions`: a change the model proposed and the user has not answered yet (C3). The agent service inserts the row (T68); Express
// reads it, shows the card and flips `status` when the user taps (T69). The collection, its TTL index and its role belong to `python -m agent.setup`,
// so this model creates nothing: no index, and no collection when the app starts. The fields are as loose as the agent's insert, because a row is
// checked again before it is shown and before it is acted on (services/pendingActions.js), never trusted for its shape.
const pendingActionSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: 'User', required: true },
    channel: String, // where the card was shown: 'web', 'telegram', 'zalo'
    threadKey: String, // 'web', or the chat's id
    kind: String, // set_budget | copy_budgets | delete_transaction
    args: Mixed, // by kind, ids as text (docs/03)
    summary: String, // the card text, written by the agent's code in the language of the turn that made it
    lang: String, // vi | en: that language (docs/02 §2.14.1), so the confirm turn answers in it; null on a card made before the field
    status: String, // 'pending' → 'done' (Đồng ý) or 'cancelled' (Thôi, or Express refused the card: then `refused` too)
    refused: Boolean, // Express checked the proposal against the user's own words and did not show it: it can never be confirmed
    expiresAt: Date, // 10 minutes after the proposal
    createdAt: Date,
  },
  { collection: 'pendingActions', autoIndex: false, autoCreate: false, versionKey: false },
);

export const PendingAction = mongoose.model('PendingAction', pendingActionSchema);
