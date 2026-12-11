import mongoose from 'mongoose';

// docs/03 `rateLimits`: one row per limiter and key (an IP, an e-mail, a user id) with its count in the current window.
// Every server instance reads the same row, so a limit holds across warm Vercel instances (docs/04 §4.10).
const rateLimitSchema = new mongoose.Schema(
  {
    _id: { type: String }, // "<limiter>:<key>", e.g. "login-account:lan@example.com"
    count: { type: Number, required: true },
    resetAt: { type: Date, required: true }, // the end of the window; MongoDB deletes the row after it
  },
  { collection: 'rateLimits', versionKey: false },
);

rateLimitSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimit = mongoose.model('RateLimit', rateLimitSchema);
