import mongoose from 'mongoose';

// docs/03 §3.3 `users`. The password hash is never loaded unless a query asks for it with
// .select('+passwordHash'), and it is dropped from every JSON response.
const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 60 },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    status: { type: String, enum: ['active', 'locked'], default: 'active' },
    language: { type: String, enum: ['vi', 'en'], default: 'vi' },
    theme: { type: String, enum: ['light', 'dark', 'system'], default: 'system' },
    defaultWalletId: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', default: null },
    // The evening reminder (docs/02 §2.11.2 B1, decision D21): off, or daily (the evening digest, plus the weekly and monthly reports), or
    // weekly (the weekly and monthly reports only). The cron reads it; `/nhac toi|tuan|tat` and PATCH /users/me write it.
    notify: { type: String, enum: ['off', 'daily', 'weekly'], default: 'off' },
    // The "Trợ lý" switch in Settings (docs/02 §2.11.5): off, the model (Claude Haiku 5.5) never runs for this user's questions; pipeline skills and templates still answer.
    // A row saved before the field existed has none: services/agent.js reads a missing value as on.
    assistantOn: { type: Boolean, default: true },
    // `assistantModel` and `haikuConsentAt` (T89) are gone with the model choice (docs/02 §2.15.3): Haiku is the only model. No migration: a stored value is ignored (this schema reads only what it declares).
    // When every session was last revoked (theft or admin lock). A refresh that was already under way checks it (BUG-006).
    sessionsRevokedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform: (doc, ret) => {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.passwordHash;
        delete ret.sessionsRevokedAt;
        delete ret.assistantModel; // stored by T89, no longer declared (docs/02 §2.15.3): a document keeps what the database holds, so a response must not return it
        delete ret.haikuConsentAt;
        return ret;
      },
    },
  },
);

export const User = mongoose.model('User', userSchema);
