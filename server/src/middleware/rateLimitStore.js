import { RateLimit } from '../models/RateLimit.js';

// An express-rate-limit store that counts in MongoDB (`rateLimits`) instead of one instance's memory, so every
// Vercel instance sees the same count (docs/04 §4.10). Fixed windows: the first hit opens a window of windowMs.
// Each limiter needs its own store with its own prefix. Usable outside express-rate-limit too: call init, then increment.
export class MongoStore {
  constructor(prefix) {
    this.prefix = `${prefix}:`;
  }

  init({ windowMs }) {
    this.windowMs = windowMs;
  }

  // One atomic upsert per hit: inside the window count + 1, after it (the TTL monitor may not have deleted the row yet) a new window at 1.
  async increment(key) {
    const now = new Date();
    const open = { $gt: ['$resetAt', now] };
    const row = await RateLimit.collection.findOneAndUpdate(
      { _id: this.prefix + key },
      [{ $set: { count: { $cond: [open, { $add: ['$count', 1] }, 1] }, resetAt: { $cond: [open, '$resetAt', new Date(now.getTime() + this.windowMs)] } } }],
      { upsert: true, returnDocument: 'after' },
    );
    return { totalHits: row.count, resetTime: row.resetAt };
  }

  async decrement(key) {
    await RateLimit.collection.updateOne({ _id: this.prefix + key, count: { $gt: 0 } }, { $inc: { count: -1 } });
  }

  async resetKey(key) {
    await RateLimit.collection.deleteOne({ _id: this.prefix + key });
  }
}
