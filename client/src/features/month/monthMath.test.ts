import { expect, test } from 'vitest';
import fixture from '../../../../shared/fixtures/pace.json';
import { cumulative, daysInMonth, overSince, projection, shortMoney, ticks } from './monthMath';

// The file the server's pace() is tested on, so the page's "theo đà này" says what /dubao and the assistant say.
test.each(fixture.pace)('TC-F14-33 projection matches the server pace(): $name', ({ input, pace }) => {
  const got = projection(input.spent, input.day, input.daysInMonth, input.limit);
  expect(got).toEqual(pace && { projectedEnd: pace.projectedEnd, overDay: pace.overDay });
});

test('projection without a limit still projects, and never names a day it passes', () => {
  expect(projection(4_820_000, 20, 30, null)).toEqual({ projectedEnd: 7_230_000, overDay: null });
  expect(projection(4_820_000, 4, 30, null)).toBeNull(); // before day 5
});

test('cumulative adds the days up by their date and ignores days outside the month', () => {
  const days = [
    { date: '2026-11-03', income: 9, expense: 5 },
    { date: '2026-11-01', income: 0, expense: 2 },
    { date: '2026-12-01', income: 0, expense: 100 },
  ];
  expect(cumulative(days, '2026-11').slice(0, 4)).toEqual([2, 2, 7, 7]);
  expect(cumulative(days, '2026-11')).toHaveLength(30);
  expect(overSince([2, 2, 7, 7], 5)).toBe(3);
  expect(overSince([2, 2, 7, 7], 7)).toBeNull(); // reaching the limit is not over it
});

test('daysInMonth, short chart amounts and round gridlines', () => {
  expect([daysInMonth('2026-02'), daysInMonth('2028-02'), daysInMonth('2026-11'), daysInMonth('2026-12')]).toEqual([28, 29, 30, 31]);
  expect(shortMoney(4_820_000, 'vi')).toBe('4,82 tr');
  expect(shortMoney(4_820_000, 'en')).toBe('4.82M');
  expect(shortMoney(10_000_000_000_000, 'vi')).toBe('10.000 tỷ');
  expect(shortMoney(820_000, 'vi')).toBe('820k');
  expect(ticks(7_808_400)).toEqual([0, 2_000_000, 4_000_000, 6_000_000]);
  expect(ticks(0)).toEqual([0]);
});
