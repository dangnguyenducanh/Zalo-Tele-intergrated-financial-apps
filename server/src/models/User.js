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
    // The "Trợ lý" switch in Settings (docs/02 §2.11.5): off, the local model never runs for this user's questions; pipeline skills and templates still answer.
    // A row saved before the field existed has none: services/agent.js reads a missing value as on.
    assistantOn: { type: Boolean, default: true },
    // The model that answers a model call of this user's turns and reads their receipt photos (docs/02 §2.14.2): qwen (our GPU only, the default), auto (Qwen first, Claude Haiku 5.5
    // when it fails) or haiku (Haiku first). A user saved before the field counts as qwen. auto and haiku are saved only while Haiku is available (409 MODEL_UNAVAILABLE).
    assistantModel: { type: String, enum: ['qwen', 'auto', 'haiku'], default: 'qwen' },
    // When the user first chose auto or haiku, after the dialog that says their question, figures and receipt photos go to Anthropic (docs/02 §2.14.2). Set once, never moved.
    haikuConsentAt: { type: Date, default: null },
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
        return ret;
      },
    },
  },
);

export const User = mongoose.model('User', userSchema);
