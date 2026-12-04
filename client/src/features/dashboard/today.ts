import type { Language } from '@/types/api';
import { formatDate } from '@/i18n/format';

// The arithmetic of the "Hôm nay" hero (docs/design/highlighter-ledger): what is left of the month's overall limit, what
// that leaves for each day after today, and how the month so far compares with an even plan (limit ÷ days in the month).
// Whole VND only; per-day figures are rounded down so their sum never passes what is left.
export type Plan = {
  day: number; // today's day of the month
  daysInMonth: number;
  daysAfter: number; // days after today until the month's end
  limit: number | null; // the overall limit, null when none is set
  spent: number; // confirmed expenses of the month
  left: number | null; // limit − spent; negative when over
  perDay: number | null; // what each day after today may spend (left itself on the last day); null without a limit or once over
  planPerDay: number | null; // limit ÷ days in the month
  planToDate: number | null; // the plan for days 1..today
};

export function daysIn(month: string): number {
  const [year, m] = month.split('-').map(Number);
  return new Date(year!, m!, 0).getDate();
}

// A small positive figure (under 1.000 ₫) keeps its exact value instead of reading as 0 ₫.
const toThousand = (value: number, how: 'down' | 'nearest') => {
  const rounded = (how === 'down' ? Math.floor(value / 1000) : Math.round(value / 1000)) * 1000;
  return rounded === 0 && value > 0 ? Math.floor(value) : rounded;
};

export function plan(today: string, limit: number | null, spent: number): Plan {
  const day = Number(today.slice(8, 10));
  const daysInMonth = daysIn(today.slice(0, 7));
  const daysAfter = daysInMonth - day;
  if (limit === null) return { day, daysInMonth, daysAfter, limit, spent, left: null, perDay: null, planPerDay: null, planToDate: null };
  const left = limit - spent;
  return {
    day,
    daysInMonth,
    daysAfter,
    limit,
    spent,
    left,
    // Guidance figures are rounded to whole thousands ("117.000 ₫", not "117.851 ₫"); spent, limit and left stay exact.
    perDay: left <= 0 ? null : daysAfter > 0 ? toThousand(left / daysAfter, 'down') : left,
    planPerDay: toThousand(limit / daysInMonth, 'down'),
    planToDate: toThousand((limit * day) / daysInMonth, 'nearest'),
  };
}

// "YYYY-MM-DD" of an instant, in Vietnam.
export const vnDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

// The day before a "YYYY-MM-DD" (calendar arithmetic, no time zone involved).
export function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

// "hôm nay", "hôm qua" or "19/11": how a draft, a preview line or a notice names its day. t: the dashboard namespace.
export function dayWord(iso: string, today: string, lang: Language, t: (key: string) => string): string {
  const day = vnDay(iso);
  if (day === today) return t('dashboard:day.today');
  if (day === dayBefore(today)) return t('dashboard:day.yesterday');
  return dayMonth(iso, lang);
}

// "19/11" (vi) or "11/19" (en), in Vietnam: Intl's vi-VN short date gives "19-11", which is not how people write it.
export function dayMonth(iso: string, lang: Language): string {
  const [, month, day] = vnDay(iso).split('-').map(Number);
  return lang === 'vi' ? `${day}/${month}` : `${month}/${day}`;
}

export const clock = (iso: string, lang: Language) => formatDate(iso, lang, { hour: '2-digit', minute: '2-digit', hour12: false });

// Shared by the page's components (kept here: a component file may export only components).
export const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;
export const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const; // lucide icons: 18px, stroke 1.75, decorative
export const SMALL_ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;
