import mongoose from 'mongoose';

// `rateLimits`: one counter per key (say "link:telegram:user:123"), in the database so every server instance sees
// the same count. A row lives until its window ends; MongoDB then deletes it itself.
const rateLimitSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, required: true },
    windowEnd: { type: Date, required: true },
  },
  { collection: 'rateLimits', versionKey: false },
);

rateLimitSchema.index({ windowEnd: 1 }, { expireAfterSeconds: 0 });

export const RateLimit = mongoose.model('RateLimit', rateLimitSchema);

// One more hit on `key`, as one atomic update: a window that has ended starts again at 1 with a new end.
// Returns the row after the hit ({ count, windowEnd }).
export async function countHit(key, windowMs) {
  const now = new Date();
  const live = { $gt: ['$windowEnd', now] };
  const update = [
    {
      $set: {
        count: { $cond: [live, { $add: ['$count', 1] }, 1] },
        windowEnd: { $cond: [live, '$windowEnd', new Date(now.getTime() + windowMs)] },
      },
    },
  ];
  const hit = () => RateLimit.findOneAndUpdate({ key }, update, { upsert: true, returnDocument: 'after', updatePipeline: true }).lean();
  try {
    return await hit();
  } catch (err) {
    if (err.code !== 11000) throw err;
    return hit(); // two first hits at once: the one whose insert lost now finds the row and adds to it
  }
}

// The latest end of a window in which one of `keys` has reached `max` hits, or null.
export async function blockedUntil(keys, max) {
  const row = await RateLimit.findOne({
    key: mongoose.trusted({ $in: keys }),
    count: mongoose.trusted({ $gte: max }),
    windowEnd: mongoose.trusted({ $gt: new Date() }),
  })
    .sort({ windowEnd: -1 })
    .lean();
  return row?.windowEnd ?? null;
}

// Takes one hit back from each of `keys` (a hit that should not count), never below 0.
export async function undoHit(keys) {
  await RateLimit.updateMany({ key: mongoose.trusted({ $in: keys }), count: mongoose.trusted({ $gt: 0 }) }, { $inc: { count: -1 } });
}
