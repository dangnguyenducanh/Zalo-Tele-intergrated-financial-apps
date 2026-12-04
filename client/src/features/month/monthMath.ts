import type { DayTotal } from '@/features/dashboard/statsApi';
import type { Language } from '@/types/api';

// The Tháng page's arithmetic, kept out of the components so it is tested on its own (monthMath.test.ts).

// The first day of the month with a projection, the server's PACE_FROM_DAY (services/budgets.js): before it a straight
// line overstates early-month spending such as rent (shared/fixtures/pace.json).
export const PACE_FROM_DAY = 5;

export function daysInMonth(month: string): number {
  const [year = 0, mon = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon, 0)).getUTCDate(); // day 0 of the next month is this month's last day
}

// The month's spending added up day by day: element i is the total of days 1..i+1. Days are read from the
// "YYYY-MM-DD" date; a row of another month is left out.
export function cumulative(days: DayTotal[], month: string): number[] {
  const perDay = new Array<number>(daysInMonth(month)).fill(0);
  for (const day of days) if (day.date.startsWith(month)) perDay[Number(day.date.slice(8, 10)) - 1]! += day.expense;
  let sum = 0;
  return perDay.map((value) => (sum += value));
}

// "Theo đà này": the month's total at the average daily pace so far, and the first day that pace passes the limit.
// The same formula as the server's pace() (services/budgets.js), checked on the same fixture, so the page, the bots'
// /dubao and the assistant give one figure. null before PACE_FROM_DAY.
export function projection(spent: number, day: number, length: number, limit: number | null): { projectedEnd: number; overDay: number | null } | null {
  if (day < PACE_FROM_DAY) return null;
  const projectedEnd = Math.floor((2 * spent * length + day) / (2 * day));
  let overDay: number | null = null;
  if (limit !== null && spent > 0 && spent < limit) {
    const first = Math.floor((limit * day) / spent) + 1;
    if (first <= length) overDay = first;
  }
  return { projectedEnd, overDay };
}

// The day of the month the running total first went over the limit, or null.
export function overSince(running: number[], limit: number): number | null {
  const i = running.findIndex((total) => total > limit);
  return i < 0 ? null : i + 1;
}

// A short amount for chart labels: "4,82 tr" / "4.82M". Never used where the exact amount matters.
const UNITS: Record<Language, [number, string][]> = {
  vi: [[1e9, ' tỷ'], [1e6, ' tr'], [1e3, 'k']],
  en: [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']],
};
export function shortMoney(amount: number, lang: Language): string {
  const [size, unit] = UNITS[lang].find(([s]) => Math.abs(amount) >= s) ?? [1, ''];
  return new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { maximumFractionDigits: 2 }).format(amount / size) + unit;
}

// Gridlines at round amounts (1, 2 or 5 × 10^k), about four of them, up to `max`.
export function ticks(max: number): number[] {
  const raw = Math.max(max, 1) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const out: number[] = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}

// What the strings need to name a month: its number and year (vi: "Tháng 11, 2026") and its name (en: "November 2026").
export function monthParts(month: string, lang: Language): { m: number; y: number; name: string } {
  const [y = 0, m = 1] = month.split('-').map(Number);
  const name = new Intl.DateTimeFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)));
  return { m, y, name };
}
