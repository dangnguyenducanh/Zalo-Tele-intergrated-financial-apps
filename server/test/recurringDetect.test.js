import { describe, expect, test } from 'vitest';
import { DRAFT_AT, ZALO_DRAFT_AT, detectRecurring } from '../src/services/recurring.js';

// detectRecurring() (T62; docs/02 §2.11.2 B3; docs/07 *recurring detection*): a pure function over confirmed expenses. Rows are
// { note, amount, occurredAt, walletId, categoryId }; time is injected (`now`), so nothing here touches a clock or a database.
const NOW = new Date('2026-11-30T13:05:00Z'); // 20:05 on 30/11/2026 in Vietnam
const DAY_MS = 86_400_000;
const at = (day, hour = 9) => new Date(`${day}T${String(hour - 7).padStart(2, '0')}:00:00Z`); // `hour` o'clock in Vietnam on that day
const daysBefore = (days, now = NOW) => new Date(now.getTime() - days * DAY_MS);
const rows = (note, days, amount = 100_000, extra = {}) => days.map((day, i) => ({ note: typeof note === 'function' ? note(i) : note, amount, occurredAt: at(day), walletId: 'w1', categoryId: 'c1', ...extra }));

// The formula of the spec, written out again here from its words: gaps in days between neighbours, CV = their standard deviation over their mean.
function confidenceOf(gaps) {
  const n = gaps.length + 1;
  const mean = gaps.reduce((sum, g) => sum + g, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((sum, g) => sum + (g - mean) ** 2, 0) / gaps.length);
  return 0.2 + 0.4 * Math.min(n / 10, 1) + 0.4 * Math.min(1, Math.max(0, 1 - sd / mean));
}

const MONTHLY = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']; // gaps 31, 31, 30, 31

describe('TC-F14-190 detectRecurring: groups, thresholds, the confidence formula and the next date', () => {
  test('TC-F14-190 five monthly "tiền nhà" rows: one finding with the median amount, the wallet and category of the latest row, the formula and the date of the next one', () => {
    const history = rows((i) => `tiền nhà t${i + 7}`, MONTHLY, 3_500_000).map((row, i) => ({
      ...row,
      amount: [3_500_000, 3_500_000, 3_600_000, 3_500_000, 3_500_000][i],
      walletId: i === 4 ? 'w2' : 'w1',
      categoryId: i === 4 ? 'c2' : 'c1',
    }));
    const found = detectRecurring(history, NOW);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: 'tien-nha', name: 'tiền nhà', count: 5, amount: 3_500_000, every: 31, next: '2026-12-01', walletId: 'w2', categoryId: 'c2' });
    expect(found[0].confidence).toBeCloseTo(confidenceOf([31, 31, 30, 31]), 9);
    expect(found[0].confidence).toBeCloseTo(0.794, 3); // the 0,79 of docs/09's example
    expect(found[0].confidence).toBeGreaterThanOrEqual(DRAFT_AT);
  });

  test('TC-F14-190 the group is the note\'s first 2 normalised words: case, accents and punctuation do not split it, a third word does not matter', () => {
    const notes = ['Tiền nhà t8', 'tien nha t9', 'TIỀN NHÀ, t10', 'tiền-nhà tháng 11'];
    const found = detectRecurring(rows((i) => notes[i], ['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']), NOW);
    expect(found.map((f) => [f.key, f.count])).toEqual([['tien-nha', 4]]);
    expect(found[0].name).toBe('tiền nhà'); // the latest row's own words, not the key

    const coffee = detectRecurring(
      [...rows((i) => ['cafe sáng quận 1', 'cafe sáng quận 3', 'Cafe Sáng'][i], ['2026-09-05', '2026-10-05', '2026-11-05']), ...rows('cafe sữa', ['2026-09-06', '2026-10-06'])],
      NOW,
    );
    expect(coffee.map((f) => [f.key, f.count])).toEqual([['cafe-sang', 3]]); // "cafe sữa" is another group, and it has only 2 rows
  });

  test('TC-F14-190 one word is a group too; a row with no note, or with no letters in it, is in none', () => {
    const found = detectRecurring([...rows('Netflix', ['2026-09-10', '2026-10-10', '2026-11-10']), ...rows('', ['2026-09-01', '2026-10-01', '2026-11-01']), ...rows('---', ['2026-09-02', '2026-10-02', '2026-11-02'])], NOW);
    expect(found.map((f) => [f.key, f.name, f.count])).toEqual([['netflix', 'Netflix', 3]]);
  });

  test('TC-F14-190 a merchant seen twice, or 3 times within 5 days, is not a bill; the average gap must be at least 6 days', () => {
    expect(detectRecurring(rows('grab', ['2026-10-01', '2026-11-01']), NOW)).toEqual([]);
    expect(detectRecurring(rows('grab', ['2026-11-20', '2026-11-22', '2026-11-25']), NOW)).toEqual([]); // 3 times, 2.5 days apart
    expect(detectRecurring(rows('grab', ['2026-11-01', '2026-11-06', '2026-11-12']), NOW)).toEqual([]); // gaps 5 and 6: average 5.5
    const six = detectRecurring(rows('grab', ['2026-11-01', '2026-11-07', '2026-11-13']), NOW); // gaps 6 and 6: average exactly 6
    expect(six.map((f) => [f.count, f.every, f.next])).toEqual([[3, 6, '2026-11-19']]);
    expect(six[0].confidence).toBeCloseTo(0.72, 9); // 0.2 + 0.4 · 0.3 + 0.4 · 1
  });

  test('TC-F14-190 a noisy monthly one is found but with a low confidence, under the 0.7 a draft needs; the CV term never goes below 0', () => {
    const noisy = detectRecurring(rows('điện', ['2026-06-10', '2026-06-30', '2026-08-14', '2026-09-08', '2026-10-18']), NOW); // gaps 20, 45, 25, 40
    expect(noisy).toHaveLength(1);
    expect(noisy[0].confidence).toBeCloseTo(confidenceOf([20, 45, 25, 40]), 9);
    expect(noisy[0].confidence).toBeLessThan(DRAFT_AT);

    const wild = detectRecurring(rows('xe buýt', ['2026-07-01', '2026-07-02', '2026-07-03', '2026-11-28']), NOW); // gaps 1, 1, 148: CV is above 1
    expect(wild[0].confidence).toBeCloseTo(0.2 + 0.4 * 0.4, 9); // only the count counts
  });

  test('TC-F14-190 the count term stops at 10 occurrences: a perfectly regular weekly bill is 1.0 and passes the Zalo bar; a monthly one cannot', () => {
    const weekly = detectRecurring(rows('thuê sân', Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 8, 6 + 7 * i)).toISOString().slice(0, 10))), NOW); // 06/09 … 22/11
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toMatchObject({ count: 12, every: 7, next: '2026-11-29' });
    expect(weekly[0].confidence).toBeCloseTo(1, 9);
    expect(weekly[0].confidence).toBeGreaterThanOrEqual(ZALO_DRAFT_AT);
    expect(detectRecurring(rows('tiền nhà', MONTHLY), NOW)[0].confidence).toBeLessThan(ZALO_DRAFT_AT);
    expect([DRAFT_AT, ZALO_DRAFT_AT]).toEqual([0.7, 0.85]);
  });

  test('TC-F14-190 only the last 180 days count: a row 179 days back is in, one 181 days back is not', () => {
    const inside = detectRecurring([...rows('tiền nhà', ['2026-09-01', '2026-10-01']), { ...rows('tiền nhà', ['2026-11-01'])[0], occurredAt: daysBefore(179) }], NOW);
    expect(inside.map((f) => f.count)).toEqual([3]);
    const outside = detectRecurring([...rows('tiền nhà', ['2026-09-01', '2026-10-01']), { ...rows('tiền nhà', ['2026-11-01'])[0], occurredAt: daysBefore(181) }], NOW);
    expect(outside).toEqual([]);
  });

  test('TC-F14-190 the next date of a monthly bill is the same day of the next month (the 31st clamps, December rolls into January); other gaps add their average', () => {
    const clamp = detectRecurring(rows('internet', ['2026-08-31', '2026-09-30', '2026-10-31']), NOW);
    expect([clamp[0].every, clamp[0].next]).toEqual([31, '2026-11-30']);
    const year = detectRecurring(rows('internet', ['2026-10-15', '2026-11-15', '2026-12-15']), new Date('2026-12-20T05:00:00Z'));
    expect(year[0].next).toBe('2027-01-15');
    const fortnight = detectRecurring(rows('chơi golf', ['2026-10-17', '2026-10-31', '2026-11-14']), NOW);
    expect([fortnight[0].every, fortnight[0].next]).toEqual([14, '2026-11-28']);
    const late = detectRecurring(['2026-09-01', '2026-10-01', '2026-11-01'].map((day) => ({ note: 'tiền nhà', amount: 1, occurredAt: at(day, 23), walletId: 'w1', categoryId: 'c1' })), NOW);
    expect(late[0].next).toBe('2026-12-01'); // 23:00 in Vietnam is still the 1st, even though it is 16:00 UTC
  });

  test('TC-F14-190 an even number of amounts gives the middle of the two; the order of the rows and their number of groups do not change the answer, and the input is left alone', () => {
    const history = rows('tiền nhà', MONTHLY).map((row, i) => ({ ...row, amount: [100_000, 100_000, 200_000, 300_000, 500_000][i] }));
    history.pop(); // 4 rows: 100.000, 100.000, 200.000, 300.000
    const shuffled = [history[2], history[0], history[3], history[1]];
    Object.freeze(shuffled);
    const found = detectRecurring(shuffled, NOW);
    expect(found[0].amount).toBe(150_000);
    expect(found).toEqual(detectRecurring(history, NOW));
    expect(shuffled.map((row) => row.amount)).toEqual([200_000, 100_000, 300_000, 100_000]);
  });

  test('TC-F14-190 several groups come back most confident first, and nothing at all gives []', () => {
    const found = detectRecurring([...rows('noisy bill', ['2026-06-10', '2026-06-30', '2026-08-14', '2026-09-08']), ...rows('tiền nhà', MONTHLY)], NOW);
    expect(found.map((f) => f.key)).toEqual(['tien-nha', 'noisy-bill']);
    expect(detectRecurring([], NOW)).toEqual([]);
  });
});
