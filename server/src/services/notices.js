// The web side of the proactive messages (T55; docs/02 §2.11.6): the Dashboard banner shows the user's newest unseen notice and
// dismissing it marks that notice and every older one seen, so they do not come back one by one.
import mongoose from 'mongoose';
import { Notice } from '../models/Notice.js';
import { AppError } from '../utils/AppError.js';

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // an older unseen notice is stale news, never shown

export async function latestNotice(userId) {
  const row = await Notice.findOne({
    userId,
    seenAt: null,
    text: mongoose.trusted({ $ne: '' }),
    createdAt: mongoose.trusted({ $gte: new Date(Date.now() - WINDOW_MS) }),
  })
    .sort({ createdAt: -1 })
    .lean();
  return row && { id: String(row._id), kind: row.kind, text: row.text, createdAt: row.createdAt };
}

export async function markSeen(userId, id) {
  const row = await Notice.findOne({ _id: id, userId }).lean(); // another user's row is as missing as an unknown one
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Notice not found');
  await Notice.updateMany({ userId, seenAt: null, createdAt: mongoose.trusted({ $lte: row.createdAt }) }, { seenAt: new Date() });
}
