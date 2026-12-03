import { describe, expect, test } from 'vitest';
import { expectedByToday, monthPace } from './monthPace';

describe('monthPace', () => {
  test('TC-F19-05 the first day of a 30-day month is 1/30 gone, the last day all of it', () => {
    expect(monthPace('2026-11', '2026-11-01')).toEqual({ elapsedDays: 1, daysInMonth: 30, share: 1 / 30 });
    expect(monthPace('2026-11', '2026-11-30')).toEqual({ elapsedDays: 30, daysInMonth: 30, share: 1 });
  });

  test.each([
    ['2026-02', 28], // not a leap year
    ['2028-02', 29], // leap year
    ['2026-04', 30],
    ['2026-01', 31],
    ['2026-12', 31],
  ])('TC-F19-05 %s has %i days; its last day is share 1', (month, days) => {
    const last = `${month}-${String(days).padStart(2, '0')}`;
    expect(monthPace(month, last)).toEqual({ elapsedDays: days, daysInMonth: days, share: 1 });
  });

  test('TC-F19-05 another month than the current one is all gone (past) or not started (future)', () => {
    expect(monthPace('2026-10', '2026-11-20')).toEqual({ elapsedDays: 31, daysInMonth: 31, share: 1 });
    expect(monthPace('2026-12', '2026-11-20')).toEqual({ elapsedDays: 0, daysInMonth: 31, share: 0 });
  });

  test('TC-F19-05 expected spend by today = limit × elapsed days ÷ days in the month, a whole number of VND', () => {
    expect(expectedByToday(6_000_000, '2026-11', '2026-11-20')).toBe(4_000_000);
    expect(expectedByToday(1_000_000, '2026-01', '2026-01-01')).toBe(32_258); // 32 258.06 rounds to the nearest dong
    expect(expectedByToday(6_000_000, '2026-11', '2026-11-30')).toBe(6_000_000);
    expect(expectedByToday(6_000_000, '2026-10', '2026-11-20')).toBe(6_000_000);
    expect(expectedByToday(6_000_000, '2026-12', '2026-11-20')).toBe(0);
    // The most a budget can be: still exact at the last day of a 31-day month (bug-prevention §2).
    expect(expectedByToday(10 ** 13, '2026-12', '2026-12-31')).toBe(10 ** 13);
  });
});
