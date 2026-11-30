import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// docs/03 §3.7 `notices`: one row per proactive message the cron decided to send, written BEFORE the send (docs/02 §2.11.2). The
// unique (userId, kind, key) is what makes a second run, or a second admin press, send nothing twice.
const noticeSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: 'User', required: true },
    kind: { type: String, required: true }, // 'digest' (T53); the weekly and monthly reports and the early warning add their own
    key: { type: String, required: true }, // what makes it one of its kind: the Vietnam date 'YYYY-MM-DD' for the digest
    text: { type: String, default: '' }, // what was (or will be) said, whole: the web shows it (T55)
    seenAt: { type: Date, default: null }, // set when the user dismisses the web banner (T55); null until then
    pending: { type: Boolean, default: false }, // Zalo only: the cron cannot message first, so the text waits for the user's next reply
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'notices' },
);

noticeSchema.index({ userId: 1, kind: 1, key: 1 }, { unique: true });

export const Notice = mongoose.model('Notice', noticeSchema);
