import type { Language } from '@/types/api';

const locale = (lang: Language) => (lang === 'vi' ? 'vi-VN' : 'en-US');

// 45000 → "45.000 ₫" (vi) or "₫45,000" (en). Amounts are whole VND.
export function formatMoney(amount: number, lang: Language): string {
  return new Intl.NumberFormat(locale(lang), { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(amount);
}

// "2 phút trước" / "2 minutes ago", counted from now in whole minutes (at least 1).
export function formatMinutesAgo(date: Date | string, lang: Language, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((now - new Date(date).getTime()) / 60_000));
  return new Intl.RelativeTimeFormat(locale(lang), { numeric: 'always' }).format(-minutes, 'minute');
}

// Dates are always shown in Vietnam time, whatever the browser's time zone.
export function formatDate(date: Date | string, lang: Language, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return new Intl.DateTimeFormat(locale(lang), { ...options, timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(date));
}
