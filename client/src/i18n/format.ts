import type { Language } from '@/types/api';

const locale = (lang: Language) => (lang === 'vi' ? 'vi-VN' : 'en-US');

// 45000 → "45.000 ₫" (vi) or "₫45,000" (en). Amounts are whole VND. A negative amount has a true minus "−" (U+2212), not the
// hyphen Intl prints: "−2.150.000 ₫". The sign is set here, before the symbol, so every screen writes a negative the same way.
export function formatMoney(amount: number, lang: Language): string {
  const text = new Intl.NumberFormat(locale(lang), { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(Math.abs(amount));
  return amount < 0 ? `−${text}` : text;
}

// Dates are always shown in Vietnam time, whatever the browser's time zone.
export function formatDate(date: Date | string, lang: Language, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return new Intl.DateTimeFormat(locale(lang), { ...options, timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(date));
}
