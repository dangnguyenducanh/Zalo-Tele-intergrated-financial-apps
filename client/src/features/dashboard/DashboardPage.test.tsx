import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Budget } from '@/features/budgets/budgetsApi';
import type { Category } from '@/features/categories/categoriesApi';
import type { Transaction } from '@/features/transactions/transactionsApi';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp, switchLanguage } from '@/test/renderApp';
import { TOKENS } from '@/theme/tokens';
import type { CategoryTotal, DayTotal, MonthSummary } from './statsApi';

// An in-memory /api/stats, /transactions, /categories and /wallets (MSW) with the docs/04 shapes.
// This month has numbers; every other month is empty and has no overall budget.

const THIS_MONTH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7);

const category = (id: string, vi: string): Category => ({ id, type: 'expense', names: { vi, en: vi }, keywords: [], icon: 'Category', color: '', isFallback: false });
const categories = [category('c1', 'Ăn uống'), category('c2', 'Đi lại')];

const summary: MonthSummary = { income: 15_000_000, expense: 2_400_000, net: 12_600_000, budget: { limit: 3_000_000, spent: 2_400_000 } };
const byCategory: CategoryTotal[] = [
  { categoryId: 'c1', name: 'Ăn uống', total: 1_500_000, percent: 63 },
  { categoryId: 'c2', name: 'Đi lại', total: 900_000, percent: 38 },
];
const daily = (month: string, rows: Record<number, Partial<DayTotal>> = {}): DayTotal[] =>
  Array.from({ length: 30 }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, '0')}`, income: 0, expense: 0, ...rows[i + 1] }));

const tx = (id: string, amount: number, note: string, status: Transaction['status'] = 'confirmed'): Transaction => ({
  id,
  type: 'expense',
  amount,
  walletId: 'w1',
  categoryId: 'c1',
  occurredAt: `${THIS_MONTH}-12T05:00:00.000Z`,
  note,
  status,
  source: status === 'draft' ? 'telegram' : 'web',
});
const confirmed = Array.from({ length: 7 }, (_, i) => tx(`t${i + 1}`, (i + 1) * 10_000, `món ${i + 1}`));
const drafts = [tx('d1', 32_000, 'grab', 'draft'), tx('d2', 50_000, 'cafe', 'draft')];

let statsMonths: string[] = []; // the month of every /stats request, in order

// The compare sentence adds days 1..today, so the clock is fixed (only Date; timers stay real): by default the 25th of
// this month in Vietnam, after every day the fixtures spend on.
const setToday = (day: number) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${THIS_MONTH}-${String(day).padStart(2, '0')}T12:00:00+07:00`) });
afterEach(() => vi.useRealTimers());

beforeEach(() => {
  setToday(25);
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  statsMonths = [];
  const monthOf = (request: Request) => {
    const month = new URL(request.url).searchParams.get('month') ?? '';
    statsMonths.push(month);
    return month;
  };
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/budgets', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.get('*/api/stats/summary', ({ request }) =>
      HttpResponse.json(monthOf(request) === THIS_MONTH ? summary : { income: 0, expense: 0, net: 0, budget: null }),
    ),
    http.get('*/api/stats/by-category', ({ request }) => HttpResponse.json(monthOf(request) === THIS_MONTH ? byCategory : [])),
    http.get('*/api/stats/daily', ({ request }) => {
      const month = monthOf(request);
      return HttpResponse.json(month === THIS_MONTH ? daily(month, { 1: { income: 15_000_000 }, 12: { expense: 2_000_000 }, 20: { expense: 400_000 } }) : daily(month));
    }),
    http.get('*/api/transactions', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      const items = status === 'draft' ? drafts : confirmed;
      return HttpResponse.json({ items, page: 1, limit: 20, total: items.length });
    }),
  );
});

test('TC-F6-05 dashboard: greeting, four month cards, charts with text summaries, drafts banner, latest 5', async () => {
  renderApp('/');

  expect(await screen.findByRole('heading', { level: 1, name: 'Xin chào, Lan' })).toBeInTheDocument();
  expect(await screen.findByRole('article', { name: 'Thu nhập' })).toHaveTextContent(/15\.000\.000\s₫/);
  expect(screen.getByRole('article', { name: 'Chi tiêu' })).toHaveTextContent(/2\.400\.000\s₫/);
  expect(screen.getByRole('article', { name: 'Chênh lệch (thu − chi)' })).toHaveTextContent(/12\.600\.000\s₫/);
  const budget = screen.getByRole('article', { name: 'Ngân sách còn lại' });
  expect(budget).toHaveTextContent(/600\.000\s₫/);
  expect(budget).toHaveTextContent(/Hạn mức 3\.000\.000\s₫/);

  const pie = screen.getByRole('figure', { name: 'Chi tiêu theo danh mục' });
  expect(within(pie).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Ăn uống: 1\.500\.000\s₫ \(63%\)$/),
    expect.stringMatching(/^Đi lại: 900\.000\s₫ \(38%\)$/),
  ]);
  // This month against last month in weekly columns (TC-NF-14): day 12 is in week 2, day 20 in week 3.
  const compare = screen.getByRole('figure', { name: 'Chi tiêu tháng này' });
  expect(compare).toHaveTextContent(/Tháng này chi 2\.400\.000\s₫, nhiều hơn cùng kỳ tháng trước 2\.400\.000\s₫\. Tuần cao nhất: tuần 2, 2\.000\.000\s₫\./);
  await userEvent.setup().click(within(compare).getByRole('button', { name: 'Thu nhập' }));
  expect(screen.getByRole('figure', { name: 'Thu nhập tháng này' })).toHaveTextContent(/Tháng này thu 15\.000\.000\s₫.*Tuần cao nhất: tuần 1, 15\.000\.000\s₫\./);

  expect(await screen.findByText('Có 2 giao dịch nháp đang chờ xác nhận.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Xem các bản nháp' })).toHaveAttribute('href', '/bot');

  const latest = await screen.findByRole('list', { name: 'Giao dịch gần đây' });
  expect(within(latest).getAllByRole('listitem')).toHaveLength(5);
  expect(latest).toHaveTextContent(/món 1.*−10\.000\s₫/);
  expect(screen.getByRole('link', { name: 'Xem tất cả' })).toHaveAttribute('href', '/transactions');
});

test('TC-F14-03 on the 15th the sentence leaves out the bill of the 20th; the weekly columns still show it', async () => {
  setToday(15);
  renderApp('/');

  const compare = await screen.findByRole('figure', { name: 'Chi tiêu tháng này' });
  expect(compare).toHaveTextContent(/Tháng này chi 2\.000\.000\s₫, nhiều hơn cùng kỳ tháng trước 2\.000\.000\s₫\. Tuần cao nhất: tuần 2, 2\.000\.000\s₫\./);
  expect(compare).toHaveTextContent('So với cùng kỳ tháng trước');
});

// 03:00 on 01/12 in Vietnam is still 30/11 in UTC. The page opens on December, and November, one click back, is a past month:
// the whole of it is compared with the whole of October, not "days 1..30" as on the last day of the current month.
test('TC-F14-03 after midnight in Vietnam (still the day before in UTC) the old month is a past month', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T20:00:00Z') });
  server.use(
    http.get('*/api/stats/daily', ({ request }) => {
      const month = new URL(request.url).searchParams.get('month') ?? '';
      return HttpResponse.json(
        month === '2026-11'
          ? daily(month, { 15: { expense: 100_000 }, 30: { expense: 50_000 } })
          : month === '2026-10'
            ? [...daily(month, { 15: { expense: 30_000 } }), { date: '2026-10-31', income: 0, expense: 70_000 }] // October has 31 days
            : daily(month),
      );
    }),
  );
  const user = userEvent.setup();
  renderApp('/');

  expect(await screen.findByRole('heading', { level: 1, name: 'Xin chào, Lan' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Tháng trước' })); // December → November
  // A past month: November's whole 150.000 ₫ against October's whole 100.000 ₫ (day 31 included).
  await waitFor(() =>
    expect(screen.getByRole('figure', { name: 'Chi tiêu tháng này' })).toHaveTextContent(/Tháng này chi 150\.000\s₫, nhiều hơn cùng kỳ tháng trước 50\.000\s₫\./),
  );
});

test('TC-F6-05 switching the month reloads the cards and charts; an empty month says so and offers to set a budget', async () => {
  const user = userEvent.setup();
  renderApp('/');

  expect(await screen.findByRole('article', { name: 'Thu nhập' })).toHaveTextContent(/15\.000\.000\s₫/);
  await user.click(screen.getByRole('button', { name: 'Tháng trước' }));

  await waitFor(() => expect(screen.getByRole('article', { name: 'Thu nhập' })).toHaveTextContent(/^Thu nhập0\s₫$/));
  expect(statsMonths.at(-1)).not.toBe(THIS_MONTH);
  const budget = screen.getByRole('article', { name: 'Ngân sách còn lại' });
  expect(budget).toHaveTextContent('Chưa đặt ngân sách tổng');
  expect(within(budget).getByRole('link', { name: 'Đặt hạn mức' })).toHaveAttribute('href', '/budgets');
  expect(screen.getByRole('figure', { name: 'Chi tiêu theo danh mục' })).toHaveTextContent('Tháng này chưa có khoản chi nào.');
  expect(screen.getByRole('figure', { name: 'Chi tiêu tháng này' })).toHaveTextContent('Hai tháng này chưa có giao dịch nào.');
});

test('TC-F6-05 a failed statistics request shows a translated error with Retry', async () => {
  let fail = true;
  server.use(
    http.get('*/api/stats/summary', () =>
      fail ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 }) : HttpResponse.json(summary),
    ),
  );
  const user = userEvent.setup();
  renderApp('/');

  const alert = await screen.findByText('Không tải được số liệu của tháng.');
  fail = false;
  await user.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('article', { name: 'Thu nhập' })).toHaveTextContent(/15\.000\.000\s₫/);
  expect(screen.queryByText('Không tải được số liệu của tháng.')).not.toBeInTheDocument();
});

test('TC-F12-04 switching to English reloads the category names the server sends in the profile language (BUG-005)', async () => {
  // The server names default categories in the profile's language (stats.js), which PATCH /users/me changes.
  const english: Record<string, string> = { 'Ăn uống': 'Food & drinks', 'Đi lại': 'Transport' };
  server.use(
    http.get('*/api/stats/by-category', () =>
      HttpResponse.json(byCategory.map((row) => ({ ...row, name: fake.account?.language === 'en' ? english[row.name] : row.name }))),
    ),
  );
  const user = userEvent.setup();
  renderApp('/');
  const pie = await screen.findByRole('figure', { name: 'Chi tiêu theo danh mục' });
  await within(pie).findByText('Ăn uống');

  await switchLanguage(user);

  const englishPie = await screen.findByRole('figure', { name: 'Spending by category' });
  expect(await within(englishPie).findByText('Food & drinks')).toBeInTheDocument();
  expect(within(englishPie).queryByText('Ăn uống')).not.toBeInTheDocument();
});

// The colour the "budget left" bar is filled with, as a browser would draw it: the accent, the bar's amber (warnBar, as on the Budgets page)
// or the danger red.
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const budgetBarColor = async (budget: MonthSummary['budget']) => {
  server.use(http.get('*/api/stats/summary', () => HttpResponse.json({ ...summary, budget })));
  renderApp('/');
  const card = await screen.findByRole('article', { name: 'Ngân sách còn lại' });
  return getComputedStyle(card.querySelector('.MuiLinearProgress-bar')!).backgroundColor;
};

test('TC-F6-06 the budget-left bar turns amber at 84 % (BUG-019)', async () => {
  expect(await budgetBarColor({ limit: 4_000_000, spent: 3_361_002 })).toBe(rgb(TOKENS.light.warnBar));
});

test('TC-F6-06 the budget-left bar turns red just over 100 %, not at a rounded 101 % (BUG-019)', async () => {
  expect(await budgetBarColor({ limit: 1_000_000, spent: 1_004_000 })).toBe(rgb(TOKENS.light.danger));
});

test('TC-F6-06 the budget-left bar stays blue just under 80 % (BUG-019)', async () => {
  expect(await budgetBarColor({ limit: 1_000_000, spent: 799_999 })).toBe(rgb(TOKENS.light.accent));
});

test('TC-F5-07 the dashboard lists category budgets past 80 % and 100 % and links to /budgets (BUG-020)', async () => {
  const budget = (id: string, categoryId: string | null, limit: number, spent: number): Budget => ({
    id,
    month: THIS_MONTH,
    categoryId,
    limit,
    spent,
    percent: Math.round((spent / limit) * 100),
    pace: null,
  });
  server.use(
    http.get('*/api/budgets', () =>
      HttpResponse.json([budget('b1', 'c1', 2_500_000, 2_145_000), budget('b2', 'c2', 300_000, 330_000), budget('b3', null, 10_000_000, 2_475_000)]),
    ),
  );
  renderApp('/');

  const warning = await screen.findByRole('status', { name: 'Ngân sách cần chú ý' });
  const items = within(warning).getAllByRole('listitem').map((item) => item.textContent);
  expect(items).toEqual([
    expect.stringMatching(/^Ăn uống: Sắp hết · Đã chi 2\.145\.000\s₫ \/ 2\.500\.000\s₫ \(86%\)$/),
    expect.stringMatching(/^Đi lại: Vượt ngân sách · Vượt 30\.000\s₫$/),
  ]);
  expect(within(warning).getByRole('link', { name: 'Xem ngân sách' })).toHaveAttribute('href', '/budgets');
});

test('TC-F6-07 a failed wallets request shows the error with Retry, never a made-up 0 ₫ balance (BUG-022)', async () => {
  let fail = true;
  const wallet = { id: 'w1', name: 'Tiền mặt', type: 'cash', initialBalance: 0, balance: 1_250_000, aliases: [], color: '', icon: '', archived: false };
  server.use(
    http.get('*/api/wallets', () => (fail ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 }) : HttpResponse.json([wallet]))),
  );
  const user = userEvent.setup();
  renderApp('/');

  const alert = (await screen.findByText('Không tải được số liệu của tháng.')).closest('[role="alert"]') as HTMLElement;
  expect(screen.queryByText('Tổng số dư')).not.toBeInTheDocument();
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('region', { name: 'Tổng số dư' })).toHaveTextContent(/1\.250\.000\s₫/);
});

test('TC-F6-07 a failed recent-transactions request shows the error, not an empty card (BUG-022)', async () => {
  server.use(
    http.get('*/api/transactions', ({ request }) =>
      new URL(request.url).searchParams.get('status') === 'confirmed'
        ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 })
        : HttpResponse.json({ items: drafts, page: 1, limit: 20, total: drafts.length }),
    ),
  );
  renderApp('/');
  expect(await screen.findByText('Không tải được số liệu của tháng.')).toBeInTheDocument();
});

test('TC-F12-05 English counts use the singular for 1 (BUG-024)', async () => {
  server.use(http.get('*/api/transactions', () => HttpResponse.json({ items: drafts.slice(0, 1), page: 1, limit: 20, total: 1 })));
  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/');
  expect(await screen.findByText('1 draft transaction is waiting for confirmation.')).toBeInTheDocument();
  expect(i18n.t('transactions:total', { lng: 'en', count: 1 })).toBe('Total: 1 transaction');
  expect(i18n.t('transactions:total', { lng: 'en', count: 2 })).toBe('Total: 2 transactions');
  expect(i18n.t('transactions:total', { lng: 'vi', count: 1 })).toBe('Tổng: 1 giao dịch');
});

// BUG-046: a chat or another device changes the numbers and no web mutation tag covers it, so the cache served the old
// totals for 60 s. Every Dashboard query asks again when the page mounts and when the tab regains focus.
test('TC-F6-08 the Dashboard asks the API again when it is opened again and when the tab regains focus (BUG-046)', async () => {
  let expense = 2_400_000; // what the API holds; changed behind the page's back, as a chat or another device would
  const asked: string[] = []; // the path of every request that reaches the API
  server.use(http.get('*/api/stats/summary', () => HttpResponse.json({ ...summary, expense })));
  server.events.on('request:start', ({ request }) => void asked.push(new URL(request.url).pathname.replace('/api', '')));
  const countOf = (path: string) => asked.filter((p) => p === path).length;
  const queries = ['/stats/summary', '/stats/by-category', '/stats/daily', '/transactions', '/wallets', '/budgets'];
  try {
    const { router } = renderApp('/');
    expect(await screen.findByRole('article', { name: 'Chi tiêu' })).toHaveTextContent(/2\.400\.000\s₫/);
    const first = Object.fromEntries(queries.map((path) => [path, countOf(path)]));

    // Away and back within the 60 s of the cache.
    await act(() => router.navigate('/budgets'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ngân sách' })).toBeInTheDocument();
    expense = 5_000_000;
    await act(() => router.navigate('/'));
    await waitFor(() => expect(screen.getByRole('article', { name: 'Chi tiêu' })).toHaveTextContent(/5\.000\.000\s₫/));
    for (const path of queries) expect(countOf(path), path).toBeGreaterThan(first[path]!);

    // Still on the page, the tab comes back to the front.
    expense = 7_000_000;
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(screen.getByRole('article', { name: 'Chi tiêu' })).toHaveTextContent(/7\.000\.000\s₫/));
  } finally {
    server.events.removeAllListeners();
  }
});
