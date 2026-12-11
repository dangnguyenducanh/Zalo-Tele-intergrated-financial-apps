import { useTranslation } from 'react-i18next';
import { formatDate } from '@/i18n/format';
import type { Language } from '@/types/api';
import type { Trace } from './adminApi';

// Helpers the traces pages share (docs/05 §5.12.2). Components are in traceParts.tsx.

export const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;

export const SLOW_MS = 10_000; // a total over 10 s is shown red

// "$0.00019" in the user's locale, up to 5 decimals; a cost under that is "< $0.00001", never a misleading $0.
export function usd(value: number, language: string) {
  const format = (amount: number) => new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 5 }).format(amount);
  return value > 0 && value < 0.00001 ? `< ${format(0.00001)}` : format(value);
}

export function useWhen() {
  const { i18n } = useTranslation();
  return (date: string) => formatDate(date, i18n.language as Language, { dateStyle: 'short', timeStyle: 'medium' });
}

// "09:12" when it is today (Vietnam time), "01/12, 09:12" on another day: the short time of a list row, a health check or a banner.
export function useMoment() {
  const { i18n } = useTranslation();
  const language = i18n.language as Language;
  const day = (value: Date | string) => formatDate(value, language, { dateStyle: 'short' });
  return (value: string | Date, now: Date = new Date()) => {
    const time = formatDate(value, language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return day(value) === day(now) ? time : `${day(value)}, ${time}`;
  };
}

// The text of a box: a string as it is (a prompt keeps its line breaks), anything else as pretty JSON; a string that is JSON is pretty-printed too.
export function pretty(value: unknown): string {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === 'object' && parsed !== null ? JSON.stringify(parsed, null, 2) : value;
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2) ?? '';
}

// True when the agent cut a text in this value at 20 KB (it marks the object that holds it `truncated: true`).
export function hasTruncated(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasTruncated);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, one]) => (key === 'truncated' && one === true) || hasTruncated(one));
}

// What the user typed: a turn's text, a category suggestion's note, "Ảnh hoá đơn / Receipt photo" for a photo; null for a turn with no words (a confirm).
export function questionOf(trace: Trace, photo: string): string | null {
  if (trace.kind === 'receipt') return photo;
  const request = typeof trace.request === 'object' && trace.request !== null ? (trace.request as Record<string, unknown>) : {};
  const text = trace.kind === 'categorize' ? request.note : request.text;
  return typeof text === 'string' && text.trim() ? text : null;
}
