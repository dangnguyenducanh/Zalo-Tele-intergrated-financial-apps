import { expect, test } from 'vitest';
import { vnToday } from '@/utils/vnToday';
import { fitFontSize, formatNumber, fromDateTimeInput, isOverMax, MAX_MONEY, monthRange, parseAmount, relativeDay, shortDay, signedMoney, toDateTimeInput, vnDay } from './helpers';

test.each([
  ['45000', 45000],
  ['45.000', 45000],
  ['45,000', 45000],
  ['1.500.000 đ', 1500000],
  ['45k', 45000],
  ['45 K', 45000],
  ['1.5k', 1500],
  ['1tr', 1000000],
  ['1,5tr', 1500000],
  ['1tr5', 1500000],
  ['2m', 2000000],
  ['', null],
  ['0', null],
  ['-5', null],
  ['12.5', null],
  ['abc', null],
  ['1.5tr5', null],
  ['9999999999999999999', null], // beyond Number.MAX_SAFE_INTEGER
])('TC-F4-11 amount field %j → %j', (text, amount) => {
  expect(parseAmount(text)).toBe(amount);
});

test('TC-F4-11 amounts show thousand separators and a sign for the type', () => {
  expect(formatNumber(1500000, 'vi')).toBe('1.500.000');
  expect(formatNumber(1500000, 'en')).toBe('1,500,000');
  expect(signedMoney('expense', 45000, 'vi')).toMatch(/^−45\.000\s₫$/);
  expect(signedMoney('income', 45000, 'en')).toBe('+₫45,000');
});

test('TC-F4-11 date-time field is Vietnam time whatever the browser time zone', () => {
  expect(toDateTimeInput('2026-11-30T17:10:00.000Z')).toBe('2026-12-01T00:10'); // already December in Vietnam
  expect(fromDateTimeInput('2026-12-01T00:10')).toBe('2026-12-01T00:10:00+07:00');
  expect(new Date(fromDateTimeInput('2026-12-01T00:10')).toISOString()).toBe('2026-11-30T17:10:00.000Z');
});

test.each([
  ['10000000000000', 10_000_000_000_000, false],
  ['10.000.000.000.000', 10_000_000_000_000, false],
  ['10000000tr', 10_000_000_000_000, false],
  ['10000000000001', null, true],
  ['10000001tr', null, true],
  ['9007199254740991', null, true],
  ['abc', null, false],
])('TC-F4-13 the 10^13 ₫ ceiling: %j → %j, over the maximum: %j (BUG-032)', (text, amount, over) => {
  expect(MAX_MONEY).toBe(10_000_000_000_000); // the server's ceiling (docs/03)
  expect(parseAmount(text)).toBe(amount);
  expect(isOverMax(text)).toBe(over);
});

test('monthRange gives the first and last calendar day, leap years included', () => {
  expect(monthRange('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
});

test('vnDay groups by the Vietnamese calendar day, shortDay writes it, relativeDay names today and yesterday', () => {
  expect(vnDay('2026-11-20T18:30:00.000Z')).toBe('2026-11-21'); // 01:30 the next day in Vietnam
  expect(shortDay('2026-11-20', 'vi')).toBe('20/11');
  expect(shortDay('2026-11-20', 'en')).toBe('Nov 20');
  const today = vnToday();
  expect(relativeDay(today)).toBe('today');
  expect(relativeDay(vnDay(new Date(Date.parse(`${today}T12:00:00+07:00`) - 86_400_000)))).toBe('yesterday');
  expect(relativeDay('2000-01-01')).toBeNull();
});

test('fitFontSize shrinks a long figure to its container width, never above the maximum', () => {
  expect(fitFontSize('45.000 ₫', 17)).toBe('min(17px, calc(100cqi / 4.80))');
  expect(fitFontSize('10.000.000.000.000 ₫', 56, 0.62)).toBe('min(56px, calc(100cqi / 12.40))');
});
