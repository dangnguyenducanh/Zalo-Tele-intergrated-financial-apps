import { expect, test } from 'vitest';
import { dayBefore, daysIn, plan } from './today';

test('TC-F6-09 the hero plan: 6.000.000 ₫ limit, 4.820.000 ₫ spent on 20/11 leaves 1.180.000 ₫, 118.000 ₫ a day, 820.000 ₫ over the plan', () => {
  const p = plan('2026-11-20', 6_000_000, 4_820_000);
  expect(p).toMatchObject({ day: 20, daysInMonth: 30, daysAfter: 10, left: 1_180_000, perDay: 118_000, planPerDay: 200_000, planToDate: 4_000_000 });
});

test('TC-F6-09 the last day of the month: the per-day allowance is all that is left; over the limit there is none; no limit, no plan', () => {
  expect(plan('2026-11-30', 6_000_000, 5_900_001).perDay).toBe(99_999);
  expect(plan('2026-11-20', 6_000_000, 6_140_000)).toMatchObject({ left: -140_000, perDay: null });
  expect(plan('2026-11-20', null, 4_820_000)).toMatchObject({ left: null, perDay: null, planPerDay: null, planToDate: null });
  // Rounded down: 10 days never get more than what is left.
  expect(plan('2026-11-20', 1_000_001, 0).perDay! * 10).toBeLessThanOrEqual(1_000_001);
});

test('TC-F6-09 calendar helpers: February in a leap year, the day before the 1st', () => {
  expect(daysIn('2028-02')).toBe(29);
  expect(daysIn('2026-12')).toBe(31);
  expect(dayBefore('2026-12-01')).toBe('2026-11-30');
  expect(dayBefore('2027-01-01')).toBe('2026-12-31');
});
