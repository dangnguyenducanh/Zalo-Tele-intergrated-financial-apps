import mongoose from 'mongoose';
import { Budget } from '../models/Budget.js';
import { Category } from '../models/Category.js';
import { AppError } from '../utils/AppError.js';
import { monthKey, monthRange, vnParts } from '../utils/vnTime.js';
import { monthlyTotalsByCategory, totalsByCategory } from './stats.js';

const budgetNotFound = () => new AppError(404, 'NOT_FOUND', 'Budget not found');
const OVERALL = 'overall'; // key of the month's total spending in spentInMonth()

// How much was spent in the month: Map(categoryId → Σ confirmed expenses), plus OVERALL → all expenses.
async function spentInMonth(userId, month) {
  const rows = await totalsByCategory(userId, month, 'expense');
  const spent = new Map(rows.map((row) => [String(row._id), row.total]));
  spent.set(OVERALL, rows.reduce((total, row) => total + row.total, 0));
  return spent;
}

// ---- Pace (docs/02 §2.11.2, A2) ---------------------------------------------------------------------------------
// One pace figure for the Budgets chip, /dubao, /month, the confirm warning and the agent's get_budget_pace. The agent
// service has its own copy; both are tested on shared/fixtures/pace.json, so they cannot drift apart.
export const PACE_FROM_DAY = 5; // a straight-line projection from fewer days overstates early-month spending such as rent
const DAY_MS = 24 * 60 * 60 * 1000;

// What is left to spend, and where the month is heading, for a budget `spent` of `limit` on day `day` of a month of
// `daysInMonth` days (today counts as a day left). Whole dong; null before day 5.
//   daysLeft: days from today to the month's end · perDay: the most to spend each of them, or null once the limit is
//   reached (never negative) · projectedEnd: spent / day × daysInMonth, rounded half up · overDay: the first day the
//   projection is over the limit, or null when it never is this month.
// The products stay exact while spent × daysInMonth × 2 is below 2^53 (spent below about 1.4 × 10^14 ₫); the figure is an estimate anyway.
export function pace({ spent, limit, day, daysInMonth }) {
  if (day < PACE_FROM_DAY) return null;
  const daysLeft = daysInMonth - day + 1;
  const perDay = spent >= limit ? null : Math.floor((limit - spent) / daysLeft);
  const projectedEnd = Math.floor((2 * spent * daysInMonth + day) / (2 * day));
  let overDay = null;
  if (spent > 0 && spent < limit) {
    const first = Math.floor((limit * day) / spent) + 1; // the first day spent / day × that day is over the limit
    if (first <= daysInMonth) overDay = first;
  }
  return { daysLeft, perDay, projectedEnd, overDay };
}

// Where `now` is in the budget's month: { day, daysInMonth } while `month` is the current Vietnam month, else null
// (a past or a future month has no "today").
export function monthProgress(month, now = new Date()) {
  if (monthKey(now) !== month) return null;
  const { start, end } = monthRange(month);
  return { day: vnParts(now).day, daysInMonth: Math.round((end - start) / DAY_MS) };
}

// A budget as the API returns it: its fields plus `spent`, `percent` used (rounded; may pass 100) and its `pace`
// (null outside the current Vietnam month and before day 5).
function withUsage(budget, spentByCategory, now) {
  const spent = spentByCategory.get(budget.categoryId ? String(budget.categoryId) : OVERALL) ?? 0;
  const progress = monthProgress(budget.month, now);
  return { ...budget.toJSON(), spent, percent: Math.round((spent * 100) / budget.limit), pace: progress && pace({ spent, limit: budget.limit, ...progress }) };
}

// The month's budgets, overall budget first. A deleted category's budget is left out: its transactions
// moved to the fallback category, so there is nothing left for it to track.
async function liveBudgets(userId, month) {
  const [budgets, categoryIds] = await Promise.all([
    Budget.find({ userId, month }).sort({ categoryId: 1, _id: 1 }),
    Category.find({ userId, deletedAt: null }).distinct('_id'),
  ]);
  const live = new Set(categoryIds.map(String));
  return budgets.filter((budget) => budget.categoryId === null || live.has(String(budget.categoryId)));
}

async function findOwnBudget(userId, budgetId) {
  const budget = await Budget.findOne({ _id: budgetId, userId });
  if (!budget) throw budgetNotFound();
  return budget;
}

// A budget limits spending, so its category must be one of the user's own expense categories.
async function checkCategory(userId, categoryId) {
  const category = await Category.findOne({ _id: categoryId, userId, deletedAt: null });
  if (!category) throw new AppError(404, 'NOT_FOUND', 'Category not found', [{ path: 'categoryId', issue: 'not_found' }]);
  if (category.type !== 'expense') {
    throw new AppError(400, 'VALIDATION_ERROR', 'categoryId must be an expense category', [{ path: 'categoryId', issue: 'type_mismatch' }]);
  }
}

// GET /budgets?month: the month's budgets with how much of each is used.
export async function listBudgets(userId, month, now = new Date()) {
  const [budgets, spent] = await Promise.all([liveBudgets(userId, month), spentInMonth(userId, month)]);
  return budgets.map((budget) => withUsage(budget, spent, now));
}

// POST /budgets. The unique index (docs/03) turns a second budget for the same category and month into 409.
export async function createBudget(userId, { month, categoryId, limit }) {
  if (categoryId) await checkCategory(userId, categoryId);
  let budget;
  try {
    budget = await Budget.create({ userId, month, categoryId, limit });
  } catch (err) {
    if (err.code === 11000) throw new AppError(409, 'BUDGET_EXISTS', 'This month already has a budget for this category');
    throw err;
  }
  return withUsage(budget, await spentInMonth(userId, month), new Date());
}

// The chat's /ngansach and the tip's Đồng ý: this month's limit for a category, created, or changed when the budget exists (the 409 of createBudget).
// → { created, old, budget }: `old` is the limit before (null when created). The same limit again changes nothing, so a double tap says so instead of writing.
// Two at once: the unique index lets one create, the other changes it to the same number. The loop runs twice for a budget deleted between the two steps.
export async function setBudget(userId, { month, categoryId, limit }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return { created: true, old: null, budget: await createBudget(userId, { month, categoryId, limit }) };
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'BUDGET_EXISTS')) throw err;
    }
    const existing = await Budget.findOne({ userId, month, categoryId });
    if (!existing) continue;
    if (existing.limit === limit) return { created: false, old: limit, budget: withUsage(existing, await spentInMonth(userId, month), new Date()) };
    return { created: false, old: existing.limit, budget: await updateBudget(userId, existing._id, { limit }) };
  }
  throw new AppError(409, 'BUDGET_EXISTS', 'This month already has a budget for this category');
}

// POST /budgets/copy: "copy last month". Budgets the target month already has are kept as they are. A copy that meets one made a moment ago (a double tap, the
// web and a chat at once) is not an error: the unique index says the budget is there, so it is kept, and `created` counts only what this call made.
export async function copyBudgets(userId, { from, to }) {
  const [source, existing] = await Promise.all([liveBudgets(userId, from), Budget.find({ userId, month: to })]);
  const taken = new Set(existing.map((budget) => String(budget.categoryId))); // 'null' for the overall budget
  const copies = source
    .filter((budget) => !taken.has(String(budget.categoryId)))
    .map(({ categoryId, limit }) => ({ userId, month: to, categoryId, limit }));
  try {
    await Budget.insertMany(copies, { ordered: false }); // unordered: one that exists must not stop the ones after it
    return { created: copies.length };
  } catch (err) {
    if (!(err.code === 11000 && err.writeErrors?.every((e) => e.code === 11000))) throw err;
    return { created: err.insertedCount ?? 0 };
  }
}

// PATCH /budgets/:id: only the limit changes; month and category are what the budget is.
export async function updateBudget(userId, budgetId, { limit }) {
  const budget = await findOwnBudget(userId, budgetId);
  budget.limit = limit;
  await budget.save();
  return withUsage(budget, await spentInMonth(userId, budget.month), new Date());
}

export async function deleteBudget(userId, budgetId) {
  const { deletedCount } = await Budget.deleteOne({ _id: budgetId, userId });
  if (deletedCount === 0) throw budgetNotFound();
}

// For the bots (T11) and /confirm after an expense is confirmed: the category's budget or the overall budget
// of that month once it is at least 80 % used, as { ...budget, spent, percent, pace, threshold: 80 | 100 }.
// When both are, the fuller one. null when neither budget exists or is that full.
export async function budgetWarning(userId, categoryId, month, now = new Date()) {
  const [budgets, spent] = await Promise.all([
    Budget.find({ userId, month, categoryId: mongoose.trusted({ $in: [categoryId, null] }) }),
    spentInMonth(userId, month),
  ]);
  const fullest = budgets
    .map((budget) => withUsage(budget, spent, now))
    .sort((a, b) => b.spent / b.limit - a.spent / a.limit)[0];
  if (!fullest || fullest.spent * 100 < fullest.limit * 80) return null; // exact, not the rounded percent
  return { ...fullest, threshold: fullest.spent >= fullest.limit ? 100 : 80 };
}

// ---- Early over-budget warning (docs/02 §2.11.2, B2) -------------------------------------------------------------
// Warns while there is still time to adjust, before the 80 % warning of the confirm reply takes over: a budget of this month that is still under 80 %
// used but, at this pace, ends the month at 110 % or more of its limit. Only from day 5 (pace() is null before it). Compared exactly, not on the rounded percent.
export const EARLY_WARNING_PROJECTION = 110; // percent of the limit the month is heading for
export const EARLY_WARNING_BELOW = 80; // percent used: from there on the confirm warning speaks

// The month's budgets (as listBudgets gives them, with `spent`, `percent` and `pace`) that the early warning is about, the one heading furthest over first.
export async function earlyWarnings(userId, now = new Date()) {
  const budgets = await listBudgets(userId, monthKey(now), now);
  return budgets
    .filter(({ pace: p, spent, limit }) => p && spent * 100 < limit * EARLY_WARNING_BELOW && p.projectedEnd * 100 >= limit * EARLY_WARNING_PROJECTION)
    .sort((a, b) => b.pace.projectedEnd / b.limit - a.pace.projectedEnd / a.limit);
}

// ---- Suggested budgets (docs/02 §2.11.2, B4) ------------------------------------------------------------------------
// One rule for "Dùng gợi ý", the monthly report and the agent's suggest_budgets tool (agent/tools/suggest_budgets.py): both are tested on
// shared/fixtures/suggest-budgets.json, so they cannot drift apart.
const SUGGEST_STEP = 50_000; // whole dong: a budget is a round number
const SUGGEST_MONTHS = 3; // the months before the month that are looked at

// 'YYYY-MM' moved by whole months: ('2026-12', 1) → '2027-01'.
export function shiftMonth(month, delta) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

// The median of the monthly totals, rounded UP to the next 50.000. Exact: the median is held doubled (a median of two is the sum of the middle pair), and the
// rounding takes the remainder, so no float division can land a step too low.
export function suggestedLimit(totals) {
  const ordered = [...totals].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const twice = ordered.length % 2 ? 2 * ordered[middle] : ordered[middle - 1] + ordered[middle];
  const unit = 2 * SUGGEST_STEP;
  const rest = twice % unit;
  return ((twice - rest) / unit + (rest > 0 ? 1 : 0)) * SUGGEST_STEP;
}

// A limit for each live expense category that had spending in the 3 months before `month`: the median of its monthly totals (only months with spending count),
// rounded up. → [{ categoryId, suggested, months }], the biggest first, a tie by the category made first. Nothing is written.
export async function suggestBudgets(userId, month) {
  const [rows, categories] = await Promise.all([
    monthlyTotalsByCategory(userId, shiftMonth(month, -SUGGEST_MONTHS), month),
    Category.find({ userId, type: 'expense', deletedAt: null }, { _id: 1 }).lean(),
  ]);
  const live = new Set(categories.map((category) => String(category._id)));
  const totals = new Map(); // categoryId → the totals of the months it had spending in
  for (const { _id, total } of rows) {
    const categoryId = String(_id.categoryId);
    if (total > 0 && live.has(categoryId)) totals.set(categoryId, [...(totals.get(categoryId) ?? []), total]);
  }
  return [...totals]
    .map(([categoryId, months]) => ({ categoryId, suggested: suggestedLimit(months), months: months.length }))
    .sort((a, b) => b.suggested - a.suggested || (a.categoryId < b.categoryId ? -1 : 1));
}
