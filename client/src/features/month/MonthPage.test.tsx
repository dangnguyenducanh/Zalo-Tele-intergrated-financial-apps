import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { RouteObject } from 'react-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Budget } from '@/features/budgets/budgetsApi';
import type { Category } from '@/features/categories/categoriesApi';
import type { CategoryTotal, DayTotal, MonthSummary } from '@/features/dashboard/statsApi';
import { routes } from '@/router';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { preloadRoutes, renderApp } from '@/test/renderApp';
import { monthRoutes } from './routes';

// The Tháng page against an in-memory /api (MSW) with the docs/04 shapes. The clock says 20/11/2026, so the app opens on
// November: 241.000 ₫ spent every day from 1 to 20 (4.820.000 ₫), October 227.500 ₫ a day on days 1–20 (4.550.000 ₫).

// /month joins the route table in router.tsx with the shell's change; until then the test adds it beside /budgets.
function withMonth(table: RouteObject[]): RouteObject[] {
  return table.map((route) => {
    const children = route.children && withMonth(route.children);
    const needs = children?.some((r) => r.path === '/budgets') && !children.some((r) => r.path === '/month');
    return { ...route, ...(children && { children: needs ? [...children, ...monthRoutes] : children }) } as RouteObject;
  });
}
const table = withMonth(routes);
await preloadRoutes(table);

const category = (id: string, vi: string, en = vi): Category => ({ id, type: 'expense', names: { vi, en }, keywords: [], icon: 'Category', color: '', isFallback: false });
const categories = [category('c1', 'Ăn uống', 'Food'), category('c2', 'Đi lại'), category('c3', 'Mua sắm'), category('c5', 'Khác'), { ...category('c4', 'Lương'), type: 'income' as const }];

const days = (month: string, last: number, amount: number): DayTotal[] =>
  Array.from({ length: last }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, '0')}`, income: 0, expense: amount }));
const budget = (id: string, month: string, categoryId: string | null, limit: number, spent = 0): Budget => ({
  id,
  month,
  categoryId,
  limit,
  spent,
  percent: Math.round((spent * 100) / limit),
  pace: null,
});

let budgets: Budget[];
let daily: Record<string, DayTotal[]>;
let summaries: Record<string, MonthSummary>;
let byCategory: Record<string, CategoryTotal[]>;
let sent: { method: string; url: string; body?: unknown }[];
let failSummary: number; // how many summary requests answer 500

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-20T12:00:00+07:00') });
  resetFake(LAN, true);
  budgets = [
    budget('b0', '2026-11', null, 6_000_000, 4_820_000), // 80 %, "còn 1.180.000 ₫"
    budget('b1', '2026-11', 'c1', 1_800_000, 1_940_000), // over by 140.000 ₫
    budget('b2', '2026-11', 'c2', 900_000, 860_000), // 96 %: almost used up
    budget('o1', '2026-10', 'c5', 500_000),
  ];
  daily = { '2026-11': days('2026-11', 20, 241_000), '2026-10': days('2026-10', 20, 227_500) };
  summaries = {
    '2026-11': { income: 15_000_000, expense: 4_820_000, net: 10_180_000, budget: { limit: 6_000_000, spent: 4_820_000 } },
    '2026-10': { income: 0, expense: 4_550_000, net: -4_550_000, budget: null },
  };
  byCategory = {
    '2026-11': [
      { categoryId: 'c1', name: 'Ăn uống', total: 1_940_000, percent: 40 },
      { categoryId: 'c2', name: 'Đi lại', total: 860_000, percent: 18 },
      { categoryId: 'c3', name: 'Mua sắm', total: 720_000, percent: 15 },
      { categoryId: 'c5', name: 'Khác', total: 240_000, percent: 5 },
    ],
  };
  sent = [];
  failSummary = 0;
  // What the server's `spent` would be: the category's confirmed expenses of that month.
  const spentOf = (m: string, categoryId: string | null) => byCategory[m]?.find((c) => c.categoryId === categoryId)?.total ?? 0;
  const month = (request: Request) => new URL(request.url).searchParams.get('month') ?? '';
  server.use(
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.get('*/api/stats/summary', ({ request }) => {
      if (failSummary > 0) {
        failSummary -= 1;
        return HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 });
      }
      return HttpResponse.json(summaries[month(request)] ?? { income: 0, expense: 0, net: 0, budget: null });
    }),
    http.get('*/api/stats/daily', ({ request }) => HttpResponse.json(daily[month(request)] ?? [])),
    http.get('*/api/stats/by-category', ({ request }) => HttpResponse.json(byCategory[month(request)] ?? [])),
    http.get('*/api/budgets', ({ request }) => HttpResponse.json(budgets.filter((b) => b.month === month(request)))),
    http.post('*/api/budgets/copy', async ({ request }) => {
      const body = (await request.json()) as { from: string; to: string };
      sent.push({ method: 'POST', url: '/budgets/copy', body });
      const taken = new Set(budgets.filter((b) => b.month === body.to).map((b) => b.categoryId));
      const copies = budgets.filter((b) => b.month === body.from && !taken.has(b.categoryId));
      budgets.push(...copies.map((b, i) => budget(`copy${i}`, body.to, b.categoryId, b.limit, spentOf(body.to, b.categoryId))));
      return HttpResponse.json({ created: copies.length }, { status: 201 });
    }),
    http.post('*/api/budgets', async ({ request }) => {
      const body = (await request.json()) as Pick<Budget, 'month' | 'categoryId' | 'limit'>;
      sent.push({ method: 'POST', url: '/budgets', body });
      const created = budget(`n${budgets.length}`, body.month, body.categoryId, body.limit, spentOf(body.month, body.categoryId));
      budgets.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('*/api/budgets/:id', async ({ request, params }) => {
      const body = (await request.json()) as { limit: number };
      sent.push({ method: 'PATCH', url: `/budgets/${String(params.id)}`, body });
      budgets = budgets.map((b) => (b.id === params.id ? budget(b.id, b.month, b.categoryId, body.limit, b.spent) : b));
      return HttpResponse.json(budgets.find((b) => b.id === params.id));
    }),
    http.delete('*/api/budgets/:id', ({ params }) => {
      sent.push({ method: 'DELETE', url: `/budgets/${String(params.id)}` });
      budgets = budgets.filter((b) => b.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

const spaced = (text: string | null) => (text ?? '').replace(/\s/g, ' '); // "1.000 ₫" has a no-break space
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) });
const rowNames = () => screen.getAllByRole('rowheader').map((cell) => cell.textContent);

test('TC-F5-06 the month: heading, sentence, figures, chart summary, callouts and the limits by category', async () => {
  renderApp('/month', table);

  expect(await screen.findByRole('heading', { level: 1, name: 'Tháng 11, 2026' })).toBeInTheDocument();
  expect(spaced((await screen.findByText(/^Đến hôm nay/)).textContent)).toBe('Đến hôm nay bạn đã chi 4.820.000 ₫, nhiều hơn cùng kỳ tháng trước 270.000 ₫ (6%).');
  const figures = screen.getAllByRole('definition').map((dd) => spaced(dd.textContent));
  expect(figures).toEqual(['+15.000.000 ₫', '−4.820.000 ₫', '10.180.000 ₫']);

  // The drawing is hidden from assistive tech and has no tab stop; the figcaption says it in words (BUG-023).
  const figure = screen.getByRole('figure');
  expect(figure.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  expect(figure.querySelectorAll('[tabindex], a, button, input')).toHaveLength(0);
  expect(spaced(figure.querySelector('figcaption')?.textContent ?? '')).toBe(
    'Chi tiêu cộng dồn tháng 11: 4.820.000 ₫ đến ngày 20; cùng kỳ tháng trước 4.550.000 ₫. Hạn mức cả tháng 6.000.000 ₫. Theo đà này cả tháng chi khoảng 7.230.000 ₫.',
  );

  const pace = screen.getByRole('heading', { level: 3, name: 'Theo đà này' }).parentElement!;
  expect(spaced(pace.textContent)).toBe('Theo đà nàyNếu cứ tiêu như 20 ngày qua, bạn sẽ chạm hạn mức vào khoảng 25/11 và cả tháng chi khoảng 7.230.000 ₫.');
  const week = screen.getByRole('heading', { level: 3, name: 'Tuần chi nhiều nhất' }).parentElement!;
  expect(spaced(week.textContent)).toContain('Tuần 1 (1–7/11): 1.687.000 ₫');

  // Overall first, then the categories by what they spent; a category with spending but no limit is listed too.
  expect(rowNames()).toEqual(['Cả tháng', 'Ăn uống', 'Đi lại', 'Mua sắm', 'Khác']);
  expect(spaced(rowOf('Cả tháng').textContent)).toContain('còn 1.180.000 ₫');
  const food = rowOf('Ăn uống');
  expect(spaced(food.textContent)).toContain('Vượt 140.000 ₫'); // in words, not only red
  expect(within(food).getByRole('button', { name: /^1\.800\.000, sửa hạn mức Ăn uống$/ })).toBeInTheDocument();
  expect(spaced(rowOf('Đi lại').textContent)).toContain('còn 40.000 ₫ · sắp hết');
  const shop = rowOf('Mua sắm');
  expect(shop).toHaveTextContent('chưa đặt');
  expect(within(shop).getByRole('button', { name: 'Đặt hạn mức Mua sắm' })).toBeInTheDocument();
});

test('TC-F5-06 a limit is edited in place: validated like the dialog (MAX_MONEY, BUG-032), saved, or cancelled', async () => {
  const user = userEvent.setup();
  renderApp('/month', table);

  await user.click(await screen.findByRole('button', { name: /sửa hạn mức Ăn uống$/ }));
  const input = screen.getByRole('textbox', { name: 'Hạn mức Ăn uống (₫)' });
  expect(input).toHaveValue('1.800.000');
  expect(input).toHaveFocus();

  await user.clear(input);
  await user.type(input, 'abc');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Nhập số tiền lớn hơn 0, ví dụ 2tr hoặc 2.000.000');
  expect(input).toHaveAccessibleDescription('Nhập số tiền lớn hơn 0, ví dụ 2tr hoặc 2.000.000');

  await user.clear(input);
  await user.type(input, '10000001tr');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  expect(spaced(screen.getByRole('alert').textContent)).toBe('Tối đa 10.000.000.000.000 ₫');
  expect(sent).toEqual([]);

  await user.clear(input);
  await user.type(input, '2tr');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  expect(sent).toEqual([{ method: 'PATCH', url: '/budgets/b1', body: { limit: 2_000_000 } }]);
  await waitFor(() => expect(spaced(rowOf('Ăn uống').textContent)).toContain('còn 60.000 ₫ · sắp hết'));

  // Huỷ and Escape change nothing, and focus goes back to the limit.
  await user.click(screen.getByRole('button', { name: /sửa hạn mức Đi lại$/ }));
  await user.type(screen.getByRole('textbox', { name: 'Hạn mức Đi lại (₫)' }), '5');
  await user.click(screen.getByRole('button', { name: 'Huỷ' }));
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /sửa hạn mức Đi lại$/ })).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(sent).toHaveLength(1);
});

test('TC-F5-06 "Đặt hạn mức" creates a limit for a category without one; delete asks first', async () => {
  const user = userEvent.setup();
  renderApp('/month', table);

  await user.click(await screen.findByRole('button', { name: 'Đặt hạn mức Mua sắm' }));
  const input = screen.getByRole('textbox', { name: 'Hạn mức Mua sắm (₫)' });
  expect(input).toHaveValue('');
  await user.type(input, '1tr{Enter}');
  await waitFor(() => expect(sent).toEqual([{ method: 'POST', url: '/budgets', body: { month: '2026-11', categoryId: 'c3', limit: 1_000_000 } }]));
  await waitFor(() => expect(spaced(rowOf('Mua sắm').textContent)).toContain('còn 280.000 ₫'));

  await user.click(screen.getByRole('button', { name: /sửa hạn mức Đi lại$/ }));
  await user.click(screen.getByRole('button', { name: 'Xoá hạn mức Đi lại' }));
  const confirm = await screen.findByRole('dialog', { name: 'Xoá hạn mức?' });
  await user.click(within(confirm).getByRole('button', { name: 'Xoá' }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'DELETE', url: '/budgets/b2' }));
  await waitFor(() => expect(within(rowOf('Đi lại')).getByRole('button', { name: 'Đặt hạn mức Đi lại' })).toBeInTheDocument()); // still spent, now without a limit
});

test('TC-F5-06 "Thêm hạn mức" opens the dialog with the categories still free; "Chép hạn mức tháng 10" copies last month', async () => {
  const user = userEvent.setup();
  renderApp('/month', table);

  await user.click(await screen.findByRole('button', { name: 'Thêm hạn mức' }));
  const add = await screen.findByRole('dialog', { name: 'Thêm hạn mức' });
  expect(within(within(add).getByRole('combobox', { name: 'Danh mục' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['Mua sắm', 'Khác']);
  const limit = within(add).getByRole('textbox', { name: 'Hạn mức (₫)' });
  await user.type(limit, '10000001tr');
  await user.click(within(add).getByRole('button', { name: 'Lưu' }));
  expect(limit).toHaveAccessibleDescription(/^Tối đa 10\.000\.000\.000\.000\s₫$/);
  expect(sent).toEqual([]);
  await user.clear(limit);
  await user.type(limit, '300k');
  await user.click(within(add).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toEqual([{ method: 'POST', url: '/budgets', body: { month: '2026-11', categoryId: 'c3', limit: 300_000 } }]);

  await user.click(screen.getByRole('button', { name: 'Chép hạn mức tháng 10' }));
  expect(await screen.findByText('Đã chép hạn mức: 1')).toBeInTheDocument();
  expect(sent.at(-1)).toEqual({ method: 'POST', url: '/budgets/copy', body: { from: '2026-10', to: '2026-11' } });
  await waitFor(() => expect(spaced(rowOf('Khác').textContent)).toContain('còn 260.000 ₫'));
});

test('TC-F14-03 month switching: a past month compares whole months and has no projection; an empty month says so', async () => {
  const user = userEvent.setup();
  renderApp('/month', table);

  await screen.findByText(/^Đến hôm nay/);
  await user.click(screen.getByRole('button', { name: 'Tháng trước' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Tháng 10, 2026' })).toBeInTheDocument();
  expect(spaced((await screen.findByText(/^Trong tháng 10/)).textContent)).toBe('Trong tháng 10 bạn đã chi 4.550.000 ₫, nhiều hơn tháng trước 4.550.000 ₫.');
  expect(screen.queryByRole('heading', { name: 'Theo đà này' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 3, name: 'Tuần chi nhiều nhất' })).toBeInTheDocument();
  expect(screen.queryByText('Vạch dọc = dự kiến đến hôm nay')).not.toBeInTheDocument();
  expect(spaced(screen.getAllByRole('definition').at(-1)!.textContent)).toBe('-4.550.000 ₫');

  await user.click(screen.getByRole('button', { name: 'Tháng sau' }));
  await user.click(screen.getByRole('button', { name: 'Tháng sau' }));
  expect(await screen.findByText('Chưa có khoản thu chi nào trong tháng 12.')).toBeInTheDocument();
  expect(screen.queryByRole('figure')).not.toBeInTheDocument();
  expect(rowNames()).toEqual(['Cả tháng']);
  expect(screen.getByRole('button', { name: 'Đặt hạn mức Cả tháng' })).toBeInTheDocument();
  expect(screen.queryByText(/0\s₫/)).not.toBeInTheDocument();
});

test('TC-F5-06 already over the overall limit: the callout says since when, then the projection', async () => {
  budgets[0] = budget('b0', '2026-11', null, 4_000_000, 4_820_000);
  summaries['2026-11']!.budget = { limit: 4_000_000, spent: 4_820_000 };
  renderApp('/month', table);

  const pace = (await screen.findByRole('heading', { level: 3, name: 'Theo đà này' })).parentElement!;
  // 241.000 × 17 = 4.097.000 is the first total past 4.000.000.
  expect(spaced(pace.textContent)).toBe('Theo đà nàyBạn đã vượt hạn mức cả tháng từ ngày 17/11. Nếu cứ tiêu như 20 ngày qua, cả tháng chi khoảng 7.230.000 ₫.');
  expect(spaced(rowOf('Cả tháng').textContent)).toContain('Vượt 820.000 ₫');
});

test('TC-F5-06 a failed load shows one error with Thử lại, never ₫0, and Thử lại really asks again (BUG-015, BUG-022)', async () => {
  failSummary = 1;
  const user = userEvent.setup();
  renderApp('/month', table);

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Không tải được số liệu của tháng này.');
  expect(screen.queryByText(/0\s₫/)).not.toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByText(/^Đến hôm nay/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('TC-F12-03 the page follows the language (en)', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/month', table);

  expect(await screen.findByRole('heading', { level: 1, name: 'November 2026' })).toBeInTheDocument();
  expect(spaced((await screen.findByText(/^So far/)).textContent)).toBe('So far you have spent ₫4,820,000, ₫270,000 more than the same days last month (6%).');
  expect(screen.getByRole('button', { name: "Copy October's limits" })).toBeInTheDocument();
  await waitFor(() => expect(rowNames()).toEqual(['Whole month', 'Food', 'Đi lại', 'Mua sắm', 'Khác']));
  expect(spaced(rowOf('Food').textContent)).toContain('Over by ₫140,000');
  const pace = screen.getByRole('heading', { level: 3, name: 'At this pace' }).parentElement!;
  expect(spaced(pace.textContent)).toContain('as in the last 20 days, you will reach the limit around November 25');
});

test('/budgets now opens the Tháng page', async () => {
  const { router } = renderApp('/budgets', table);
  expect(await screen.findByRole('heading', { level: 1, name: 'Tháng 11, 2026' })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/month');
});
