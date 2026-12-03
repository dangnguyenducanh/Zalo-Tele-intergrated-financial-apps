import { vnToday } from '@/utils/vnToday';

// How much of a month has gone, in Vietnam time (Asia/Ho_Chi_Minh): the pace tick of a budget bar and the "expected by today" figure.
// `month` is "YYYY-MM", `today` "YYYY-MM-DD" (the default is today in Vietnam; a test passes its own).
// The current month counts today as gone (day 20 of 30 = 20 days); an earlier month is all gone, a later one not started.
export type MonthPace = { elapsedDays: number; daysInMonth: number; share: number };

export function monthPace(month: string, today: string = vnToday()): MonthPace {
  const [year = 0, mon = 1] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate(); // day 0 of the next month = the last day of this one
  const thisMonth = today.slice(0, 7);
  const elapsedDays = month < thisMonth ? daysInMonth : month > thisMonth ? 0 : Math.min(Number(today.slice(8, 10)), daysInMonth);
  return { elapsedDays, daysInMonth, share: elapsedDays / daysInMonth };
}

// What a budget would have spent by today if it were spread evenly: limit × elapsed days ÷ days in the month, to the nearest dong.
// limit × 31 stays exact in a double for any limit up to the 10^13 maximum (bug-prevention §2).
export function expectedByToday(limit: number, month: string, today: string = vnToday()): number {
  const { elapsedDays, daysInMonth } = monthPace(month, today);
  return Math.round((limit * elapsedDays) / daysInMonth);
}
