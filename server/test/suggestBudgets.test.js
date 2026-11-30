import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import fixture from '../../shared/fixtures/suggest-budgets.json' with { type: 'json' };
import { Category } from '../src/models/Category.js';
import { Transaction } from '../src/models/Transaction.js';
import { shiftMonth, suggestBudgets, suggestedLimit } from '../src/services/budgets.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// shared/fixtures/suggest-budgets.json is read by the agent service's pytest too (its suggest_budgets tool, TC-F14-181), so "Dùng gợi ý", the monthly
// report's suggestions and the assistant never disagree (docs/02 §2.11.2, B4: "same numbers in JS and Python").
beforeAll(async () => {
  await startTestDb();
  await Promise.all([Category.init(), Transaction.init()]);
});
afterEach(clearTestDb);
afterAll(stopTestDb);

const id = () => new mongoose.Types.ObjectId();

// Seeds one scenario of the fixture for a user (and for "another user" for the rows that are theirs). → { userId, byKey: category key → ObjectId string }.
async function seed(scenario) {
  const [userId, other] = [id(), id()];
  const byKey = {};
  for (const [key, spec] of Object.entries(scenario.categories)) {
    const category = await Category.create({
      userId: spec.owner === 'other' ? other : userId,
      type: spec.type ?? 'expense',
      names: { vi: key, en: key },
      deletedAt: spec.deleted ? new Date('2026-11-01T00:00:00Z') : null,
    });
    byKey[key] = { id: category._id, type: category.type, userId: category.userId };
  }
  for (const row of scenario.transactions) {
    const category = byKey[row.category];
    await Transaction.create({
      userId: category.userId,
      walletId: id(),
      categoryId: category.id,
      type: category.type,
      amount: row.amount,
      occurredAt: new Date(row.at),
      status: row.status ?? 'confirmed',
      deletedAt: row.deleted ? new Date('2026-11-02T00:00:00Z') : null,
    });
  }
  return { userId, byKey };
}

describe('TC-F14-180 suggestedLimit() and suggestBudgets() on shared/fixtures/suggest-budgets.json', () => {
  test.each(fixture.rounding.map((row) => [row.name, row]))('TC-F14-180 rounding: %s', (_name, row) => {
    expect(suggestedLimit(row.totals)).toBe(row.suggested);
  });

  test.each(fixture.scenarios.map((row) => [row.name, row]))('TC-F14-180 scenario: %s', async (_name, scenario) => {
    const { userId, byKey } = await seed(scenario);
    const keyOf = new Map(Object.entries(byKey).map(([key, { id: categoryId }]) => [String(categoryId), key]));
    const got = await suggestBudgets(userId, scenario.month);
    expect(got.map(({ categoryId, suggested, months }) => ({ category: keyOf.get(String(categoryId)), suggested, months }))).toEqual(scenario.suggestions);
  });

  test('TC-F14-180 the file holds a rounding row of each kind and the scenarios the rule is made of', () => {
    const totals = fixture.rounding.map((row) => row.totals);
    expect(totals.some((t) => t.length === 1)).toBe(true);
    expect(totals.some((t) => t.length === 2)).toBe(true);
    expect(totals.some((t) => t.length === 3)).toBe(true);
    expect(fixture.rounding.some((row) => row.totals[0] === 50_000 && row.suggested === 50_000)).toBe(true); // an exact step stays
    expect(fixture.rounding.some((row) => row.totals[0] === 50_001 && row.suggested === 100_000)).toBe(true); // one over goes up
    expect(fixture.scenarios.some((s) => s.month.endsWith('-01'))).toBe(true); // across the new year
    expect(fixture.scenarios.some((s) => s.suggestions.length === 0)).toBe(true);
  });

  test('TC-F14-180 a suggestion is always a whole multiple of 50.000, at least 50.000, for any totals', () => {
    for (const totals of [[1], [49_999, 1], [75_000, 75_001, 1], [1, 2, 3], [333_333, 777_777], [10_000_000_000_001]]) {
      const limit = suggestedLimit(totals);
      expect([totals, limit % 50_000, limit >= 50_000]).toEqual([totals, 0, true]);
    }
  });
});

test('TC-F14-180 another user\'s spending in the same months never changes a suggestion', async () => {
  const scenario = fixture.scenarios[0];
  const mine = await seed(scenario);
  const before = await suggestBudgets(mine.userId, scenario.month);
  await seed({ ...scenario, transactions: scenario.transactions.map((row) => ({ ...row, amount: row.amount * 10 })) }); // someone else, ten times the money
  expect(await suggestBudgets(mine.userId, scenario.month)).toEqual(before);
  expect(before).toHaveLength(4);
});

test('TC-F14-180 shiftMonth() moves a month by whole months across the new year', () => {
  expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  expect(shiftMonth('2027-01', -1)).toBe('2026-12');
  expect(shiftMonth('2026-03', -3)).toBe('2025-12');
  expect(shiftMonth('2026-11', 0)).toBe('2026-11');
  expect(shiftMonth('2026-01', -13)).toBe('2024-12');
});
