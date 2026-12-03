import mongoose from 'mongoose';

// docs/03 §3.7 `modelUsage`: the month's spend on Claude Haiku 5.5, one row per Vietnam month and provider. The AGENT writes it (one $inc upsert per Haiku call); Express only reads it, for
// /admin/health. The collection and its unique (month, provider) index belong to `python -m agent.setup`, so this model creates nothing: no index, and no collection when the app starts.
const modelUsageSchema = new mongoose.Schema(
  {
    month: String, // "2026-11", Vietnam time
    provider: String, // "anthropic"
    inputTokens: Number,
    outputTokens: Number,
    usd: Number, // Anthropic's cost (tokens times the price table), not the app's money: a float
    calls: Number, // the calls that answered (docs/02 §2.15.3); a row from before the field has none
  },
  { collection: 'modelUsage', autoIndex: false, autoCreate: false, versionKey: false },
);

export const ModelUsage = mongoose.model('ModelUsage', modelUsageSchema);
