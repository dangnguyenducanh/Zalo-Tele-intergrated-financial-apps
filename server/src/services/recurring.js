import mongoose from 'mongoose';
import { Transaction } from '../models/Transaction.js';
import { normalize } from '../utils/normalize.js';
import { vnParts } from '../utils/vnTime.js';

// Recurring bills (docs/02 §2.11.2 B3). `detectRecurring()` is a pure function over confirmed expenses; `recurringBills()` reads the last 180 days
// of one user and runs it. The cron makes a draft of each bill due tomorrow (services/cron.js), and `/dinhky` lists them (bot/core.js).
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 180;
const MIN_TIMES = 3; // occurrences of one note
const MIN_AVERAGE_GAP = 6; // days between neighbours, on average: three coffees in a week are not a bill
export const DRAFT_AT = 0.7; // the confidence a draft needs ...
export const ZALO_DRAFT_AT = 0.85; // ... and on Zalo, where the draft costs one of 3,000 messages a month and has no buttons

// A confidence passes a bar, with a hair of tolerance for the sum of floats (0.2 + 0.2 + 0.3 is not exactly 0.7).
export const isSure = (confidence, bar) => confidence >= bar - 1e-9;

// The note's first 2 words, letters and digits only ("tiền nhà, t12" → "tiền nhà"). Notes are saved NFC (a decomposed "ề" would split at its mark).
const wordsOf = (note) => String(note ?? '').normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).join(' ');

// The Vietnam calendar day an instant falls on, as a number of days since 1970 (so a gap is a subtraction and 23:00 is the same day as 08:00).
const dayNumber = (date) => Math.floor((date.getTime() + 7 * 3_600_000) / DAY_MS);
const dayText = (ms) => new Date(ms).toISOString().slice(0, 10);

// When the next one falls, 'YYYY-MM-DD'. A bill about a month apart is due on the same day of the next month (the 31st clamps to the month's last
// day), because the gaps of 30 and 31 days would drift; any other rhythm adds its average gap to the last date.
function nextDate(last, averageGap) {
  const { year, month, day } = vnParts(last);
  if (averageGap >= 27 && averageGap <= 34) return dayText(Date.UTC(year, month, Math.min(day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())));
  return dayText(Date.UTC(year, month - 1, day + Math.round(averageGap)));
}

const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

// Rows → the bills found, most confident first: [{ key, name, count, amount, every, next, confidence, walletId, categoryId }].
// A row is { note, amount, occurredAt, walletId, categoryId } of a confirmed expense; the ones older than 180 days before `now` are ignored.
// Rows are grouped by the first 2 normalised words of the note. A group needs at least 3 rows, on average at least 6 days apart.
// confidence = 0.2 + 0.4 · min(n / 10, 1) + 0.4 · clamp(1 − CV), CV being the standard deviation of the gaps (in days) over their mean:
// the more often and the more evenly it came, the surer. The amount is the median; wallet and category are those of the latest row.
export function detectRecurring(rows, now = new Date()) {
  const since = now.getTime() - WINDOW_DAYS * DAY_MS;
  const groups = new Map();
  for (const row of rows) {
    if (row.occurredAt.getTime() < since) continue;
    const key = normalize(wordsOf(row.note)).replaceAll(' ', '-');
    if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const found = [];
  for (const [key, group] of groups) {
    const sorted = [...group].sort((a, b) => a.occurredAt - b.occurredAt);
    const latest = sorted.at(-1);
    const days = sorted.map((row) => dayNumber(row.occurredAt));
    const gaps = days.slice(1).map((day, i) => day - days[i]);
    const mean = gaps.length > 0 ? (days.at(-1) - days[0]) / gaps.length : 0;
    if (sorted.length < MIN_TIMES || mean < MIN_AVERAGE_GAP) continue;
    const variance = gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length;
    const regular = Math.min(1, Math.max(0, 1 - Math.sqrt(variance) / mean));
    found.push({
      key,
      name: wordsOf(latest.note),
      count: sorted.length,
      amount: median(sorted.map((row) => row.amount)),
      every: Math.round(mean),
      next: nextDate(latest.occurredAt, mean),
      confidence: 0.2 + 0.4 * Math.min(sorted.length / 10, 1) + 0.4 * regular,
      walletId: latest.walletId,
      categoryId: latest.categoryId,
    });
  }
  return found.sort((a, b) => b.confidence - a.confidence || (a.key < b.key ? -1 : 1));
}

// The user's bills from their last 180 days of confirmed expenses.
export async function recurringBills(userId, now = new Date()) {
  const rows = await Transaction.find(
    { userId, status: 'confirmed', type: 'expense', deletedAt: null, occurredAt: mongoose.trusted({ $gte: new Date(now.getTime() - WINDOW_DAYS * DAY_MS) }) },
    'note amount occurredAt walletId categoryId',
  ).lean();
  return detectRecurring(rows, now);
}
