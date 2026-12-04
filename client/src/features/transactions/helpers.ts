import { formatDate, formatMoney } from '@/i18n/format';
import { vnToday } from '@/utils/vnToday';
import type { Language } from '@/types/api';

// One amount, opening balance or budget limit is at most 10^13 ₫, the same ceiling as the API (docs/03).
export const MAX_MONEY = 10_000_000_000_000;

// Amount field → whole VND, with the bot's shortcuts (docs/02 §2.5): "45k" → 45000, "1.5tr" / "1tr5" → 1500000,
// "150.000" / "150,000" / "150000" → 150000. null when it is not a whole amount from 1 ₫ to MAX_MONEY.
export function parseAmount(text: string): number | null {
  const amount = readAmount(text);
  return amount !== null && amount <= MAX_MONEY ? amount : null;
}

// True for a well-formed amount above MAX_MONEY, so the field can say the maximum instead of "enter an amount".
export const isOverMax = (text: string) => (readAmount(text) ?? 0) > MAX_MONEY;

function readAmount(text: string): number | null {
  const key = text.toLowerCase().replace(/\s+/g, '').replace(/(đ|vnd)$/, '');
  let m = key.match(/^(\d+)(?:[.,](\d+))?k$/);
  if (m) return whole(Number(`${m[1]}.${m[2] ?? 0}`) * 1e3);
  m = key.match(/^(\d+)(?:[.,](\d+))?(?:tr|m)(\d{1,3})?$/);
  if (m && !(m[2] && m[3])) return whole(Number(`${m[1]}.${m[2] ?? m[3] ?? 0}`) * 1e6);
  if (/^(\d{1,3}([.,]\d{3})+|\d+)$/.test(key)) return whole(Number(key.replace(/[.,]/g, '')));
  return null;
}

function whole(value: number): number | null {
  const amount = Math.round(value);
  return amount > 0 ? amount : null;
}

// 45000 → "45.000" (vi) or "45,000" (en): the amount field shows thousand separators.
export const formatNumber = (amount: number, lang: Language) => amount.toLocaleString(lang === 'vi' ? 'vi-VN' : 'en-US');

// Expense "−45.000 ₫", income "+45.000 ₫": the sign tells the type, not the colour alone.
export const signedMoney = (type: 'expense' | 'income', amount: number, lang: Language) =>
  `${type === 'income' ? '+' : '−'}${formatMoney(amount, lang)}`;

// A <input type="datetime-local"> holds "YYYY-MM-DDTHH:mm" with no time zone; ours is always Vietnam time.
export function toDateTimeInput(date: Date | string): string {
  return new Date(date).toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 16).replace(' ', 'T');
}

export const fromDateTimeInput = (value: string) => `${value}:00+07:00`; // what the API takes (ISO with offset)

// The list filters, kept in the URL query string (docs/05 §5.7).
// `from`/`to` are a custom range; without them the list shows the month of the month picker (uiSlice.month).
export const FILTER_KEYS = ['q', 'from', 'to', 'type', 'walletId', 'categoryId', 'status', 'source'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filters = Partial<Record<FilterKey, string>>;

// "2026-11" → the first and last calendar day of that month, as the list's from/to.
export function monthRange(month: string): { from: string; to: string } {
  const [year = 0, mon = 1] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

// The Vietnamese calendar day "YYYY-MM-DD" of an instant: the day group a transaction belongs to.
export const vnDay = (date: Date | string) => toDateTimeInput(date).slice(0, 10);

// A day key as the headings write it: "20/11" (vi) or "Nov 20" (en).
export const shortDay = (day: string, lang: Language) =>
  lang === 'vi' ? `${day.slice(8, 10)}/${day.slice(5, 7)}` : formatDate(`${day}T12:00:00+07:00`, lang, { month: 'short', day: 'numeric' });

// "today" / "yesterday" for a day key, else null: the day headings add it after the date.
export function relativeDay(day: string): 'today' | 'yesterday' | null {
  const today = vnToday();
  if (day === today) return 'today';
  return day === vnDay(new Date(Date.parse(`${today}T12:00:00+07:00`) - 86_400_000)) ? 'yesterday' : null;
}

// A font size that fits `text` on one line in its container (the parent sets containerType: 'inline-size'): `max` px,
// smaller for a long amount, so a 14-digit figure shrinks at 360 px instead of clipping or wrapping (BUG-018, BUG-021).
// `em` is the width of one character in em: 0.6 for JetBrains Mono, a little more for the display font's digits.
export const fitFontSize = (text: string, max: number, em = 0.6) => `min(${max}px, calc(100cqi / ${(text.length * em).toFixed(2)}))`;
