import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import type { Category } from '@/features/categories/categoriesApi';
import type { Wallet } from '@/features/wallets/walletsApi';
import { LAN, resetFake, server } from '@/test/fakeApi';
import type { RouteObject } from 'react-router';
import { api } from '@/app/api';
import QuickAdd from '@/components/QuickAdd';
import { routes } from '@/router';
import { renderApp } from '@/test/renderApp';
import { monthRange } from './helpers';
import TransactionsPage from './TransactionsPage';
import type { Transaction } from './transactionsApi';

// An in-memory /api/transactions, /wallets, /categories and /stats (MSW) with the docs/04 shapes.
// The parse handler is a tiny stand-in for the server parser: "<words> <n>k [mm]", one draft per line.

const NOW = '2026-11-20T05:00:00.000Z'; // 12:00 in Vietnam

const wallets: Wallet[] = [
  { id: 'w1', name: 'Tiền mặt', type: 'cash', initialBalance: 0, balance: 0, aliases: ['tm'], color: '', icon: '', archived: false },
  { id: 'w2', name: 'Momo', type: 'ewallet', initialBalance: 0, balance: 0, aliases: ['mm'], color: '', icon: '', archived: false },
  { id: 'w3', name: 'Thẻ cũ', type: 'credit', initialBalance: 0, balance: 0, aliases: [], color: '', icon: '', archived: true },
];
const category = (id: string, type: Category['type'], vi: string, en: string, isFallback = false): Category => ({
  id,
  type,
  names: { vi, en },
  keywords: [],
  icon: 'Category',
  color: '',
  isFallback,
});
const categories = [
  category('c1', 'expense', 'Ăn uống', 'Food & drinks'),
  category('c2', 'expense', 'Khác', 'Other', true),
  category('c3', 'income', 'Lương', 'Salary'),
];

let transactions: (Transaction & { deleted?: boolean })[] = [];
let sent: { method: string; url: string; body?: unknown }[] = [];
let listQueries: URLSearchParams[] = []; // the list's requests (not the one-row draft count, not the nav's draft badge)
let statsMonths: string[] = [];
let parseCalls: string[] = [];

const tx = (fields: Partial<Transaction> & Pick<Transaction, 'id' | 'amount' | 'note'>): Transaction => ({
  type: 'expense',
  walletId: 'w1',
  categoryId: 'c1',
  occurredAt: NOW,
  status: 'confirmed',
  source: 'web',
  ...fields,
});

function parseLine(line: string) {
  const amount = line.match(/(\d+)k\b/);
  if (!amount) return null;
  const words = line.split(/\s+/).filter((word) => word !== amount[0] && word !== 'mm');
  return {
    type: 'expense',
    amount: Number(amount[1]) * 1000,
    categoryId: /phở|cafe|bún/.test(line) ? 'c1' : 'c2',
    walletId: / mm\b/.test(line) ? 'w2' : 'w1',
    occurredAt: NOW,
    note: words.join(' '),
  };
}

beforeEach(() => {
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  transactions = [
    tx({ id: 't1', amount: 45000, note: 'phở' }),
    tx({ id: 't2', type: 'income', amount: 15000000, categoryId: 'c3', note: 'lương tháng 11' }),
    tx({ id: 't3', amount: 32000, categoryId: 'c2', walletId: 'w2', note: 'grab', status: 'draft', source: 'telegram' }),
  ];
  sent = [];
  listQueries = [];
  statsMonths = [];
  parseCalls = [];
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json(wallets)),
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.get('*/api/transactions', ({ request }) => {
      const query = new URL(request.url).searchParams;
      if (query.get('limit') !== '1' && query.has('from')) listQueries.push(query); // the nav badge asks status=draft with no month
      const shown = transactions.filter(
        (t) =>
          !t.deleted &&
          ['type', 'walletId', 'categoryId', 'status', 'source'].every((key) => !query.get(key) || t[key as keyof Transaction] === query.get(key)) &&
          t.note.includes(query.get('q') ?? ''),
      );
      const limit = Number(query.get('limit') ?? 20);
      return HttpResponse.json({ items: shown.slice(0, limit), page: Number(query.get('page') ?? 1), limit, total: shown.length });
    }),
    // Confirmed transactions only, like the server: the draft "grab" is not in the totals.
    http.get('*/api/stats/summary', ({ request }) => {
      statsMonths.push(new URL(request.url).searchParams.get('month') ?? '');
      return HttpResponse.json({ income: 15000000, expense: 45000, net: 14955000, budget: null });
    }),
    http.get('*/api/stats/daily', () => HttpResponse.json([{ date: '2026-11-20', income: 15000000, expense: 45000 }, { date: '2026-11-21', income: 0, expense: 0 }])),
    http.post('*/api/transactions/parse', async ({ request }) => {
      const { text } = (await request.json()) as { text: string };
      parseCalls.push(text);
      const lines = text.split('\n');
      const results = lines.slice(0, 10).map(parseLine); // like the server: 10 lines at most
      const drafts = results.filter(Boolean);
      if (drafts.length === 0) return HttpResponse.json({ error: { code: 'NO_AMOUNT_FOUND', message: 'no amount' } }, { status: 422 });
      const noAmountLines = results.flatMap((result, i) => (result ? [] : [i + 1]));
      return HttpResponse.json({ drafts, noAmountLines, truncated: lines.length > 10 });
    }),
    http.post('*/api/transactions', async ({ request }) => {
      const body = (await request.json()) as Transaction;
      sent.push({ method: 'POST', url: '/transactions', body });
      const created = tx({ ...body, id: `t${transactions.length + 1}` });
      transactions.unshift(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('*/api/transactions/:id', async ({ request, params }) => {
      const body = (await request.json()) as Partial<Transaction>;
      sent.push({ method: 'PATCH', url: `/transactions/${params.id}`, body });
      transactions = transactions.map((t) => (t.id === params.id ? { ...t, ...body } : t));
      return HttpResponse.json(transactions.find((t) => t.id === params.id));
    }),
    http.delete('*/api/transactions/:id', ({ params }) => {
      sent.push({ method: 'DELETE', url: `/transactions/${params.id}` });
      transactions = transactions.map((t) => (t.id === params.id ? { ...t, deleted: true } : t));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('*/api/transactions/:id/restore', ({ params }) => {
      sent.push({ method: 'POST', url: `/transactions/${params.id}/restore` });
      transactions = transactions.map((t) => (t.id === params.id ? { ...t, deleted: false } : t));
      return HttpResponse.json(transactions.find((t) => t.id === params.id));
    }),
  );
});

const posted = () => sent.filter((s) => s.method === 'POST' && s.url === '/transactions').map((s) => s.body);
const quickAdd = () => screen.getByRole('textbox', { name: 'Ghi một khoản' });
// The phone-only Save button of the composer: hidden by CSS from 600 px (jsdom's window is wider), where Enter is the way to save.
const saveButton = () => screen.getByText('Lưu').closest('button')!; // by text: a hidden button has no accessible name
const list = () => screen.findByRole('region', { name: 'Danh sách giao dịch' });
// A row of the list is one button that opens the edit dialog; its name is its text, note first.
const findRow = async (name: RegExp) => within(await list()).findByRole('button', { name });
const queryRow = (name: RegExp) => {
  const region = screen.queryByRole('region', { name: 'Danh sách giao dịch' });
  return region && within(region).queryByRole('button', { name });
};
const filterBar = () => screen.findByRole('search', { name: 'Bộ lọc giao dịch' });

// QuickAdd now lives on Hôm nay and in Copilot, not on this page. Its behaviour tests mount it above the list on a test route,
// so "the row appears" still checks that a quick add refreshes the list.
function withQuickAdd(table: RouteObject[]): RouteObject[] {
  return table.map((route) =>
    route.path === '/transactions'
      ? {
          path: '/transactions',
          element: (
            <>
              <QuickAdd />
              <TransactionsPage />
            </>
          ),
        }
      : ({ ...route, children: route.children && withQuickAdd(route.children) } as RouteObject),
  );
}
const QUICK_ADD_ROUTES = withQuickAdd(routes);

test('TC-F4-10 lists transactions by day with category, wallet, signed amount and source; drafts are marked', async () => {
  renderApp('/transactions');

  expect(await screen.findByRole('heading', { level: 1, name: 'Giao dịch' })).toBeInTheDocument();
  const pho = await findRow(/^phở/);
  await waitFor(() => expect(pho).toHaveTextContent('Ăn uống')); // names come from /categories and /wallets
  expect(pho).toHaveTextContent('Tiền mặt');
  expect(pho).toHaveTextContent(/−45\.000\s₫/);
  expect(await findRow(/^lương tháng 11/)).toHaveTextContent(/\+15\.000\.000\s₫/);
  const grab = await findRow(/^grab/);
  expect(grab).toHaveTextContent('Nháp');
  expect(grab).toHaveTextContent('Telegram'); // the source, named for screen readers next to its logo
  // One day heading with the day's net from /stats/daily (confirmed only: the draft is not in it).
  const day = screen.getByRole('heading', { level: 2, name: /^Thứ Sáu 20\/11/i });
  expect(day.parentElement).toHaveTextContent(/\+14\.955\.000\s₫/);
  expect(screen.queryByRole('textbox', { name: 'Ghi một khoản' })).not.toBeInTheDocument(); // the composer is on Hôm nay
});

test('TC-F4-10 the month picker sets the date range; the figures row shows the month totals, and only the count once filtered', async () => {
  const user = userEvent.setup();
  const { store, router } = renderApp('/transactions');

  const month = store.getState().ui.month;
  await findRow(/^phở/);
  expect(listQueries.at(-1)?.get('from')).toBe(monthRange(month).from);
  expect(listQueries.at(-1)?.get('to')).toBe(monthRange(month).to);
  const figures = screen.getByText('Khoản').closest('dl')!;
  await waitFor(() => expect(figures).toHaveTextContent(/Chi−45\.000\s₫/));
  expect(figures).toHaveTextContent(/Thu\+15\.000\.000\s₫/);
  expect(figures).toHaveTextContent('Khoản3');
  expect(statsMonths).toContain(month);

  await user.click(screen.getByRole('button', { name: 'Tháng trước' }));
  const previous = store.getState().ui.month;
  expect(previous).not.toBe(month);
  await waitFor(() => expect(listQueries.at(-1)?.get('from')).toBe(monthRange(previous).from));

  // A filter narrows the list: no API sums exist for it, so the figures row shows only the count.
  await user.click(within(await filterBar()).getByRole('button', { name: 'Chi và thu' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Thu' }));
  expect(router.state.location.search).toBe('?type=income');
  await waitFor(() => expect(screen.getByText('Khoản').closest('dl')).toHaveTextContent(/^Khoản1$/));
  expect(screen.queryByText('Chi', { selector: 'dt' })).not.toBeInTheDocument();
});

test('TC-F4-10 another month whose totals fail shows the error with Thử lại, never the previous month\'s Chi and Thu (BUG-022)', async () => {
  const user = userEvent.setup();
  const { store } = renderApp('/transactions');
  await findRow(/^phở/);
  const figures = () => screen.getByText('Khoản').closest('dl')!;
  await waitFor(() => expect(figures()).toHaveTextContent(/Chi−45\.000\s₫/));
  const month = store.getState().ui.month;

  let fail = true;
  server.use(
    http.get('*/api/stats/summary', ({ request }) =>
      fail && new URL(request.url).searchParams.get('month') !== month
        ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 })
        : HttpResponse.json({ month, income: 15000000, expense: 45000, net: 14955000 }),
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Tháng trước' }));
  const alert = await screen.findByText('Không tải được tổng chi và thu của tháng này.');
  expect(figures()).not.toHaveTextContent('45.000'); // the previous month's totals are not shown under this month
  expect(screen.queryByText('Chi', { selector: 'dt' })).not.toBeInTheDocument();

  fail = false;
  await user.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Thử lại' }));
  await waitFor(() => expect(screen.queryByText('Không tải được tổng chi và thu của tháng này.')).not.toBeInTheDocument());
});

test('TC-F4-10 a custom date range from the date chip replaces the month, and picking another month drops it', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/transactions?from=2026-11-01&to=2026-11-15');

  await findRow(/^phở/);
  expect(listQueries.at(-1)?.get('from')).toBe('2026-11-01');
  expect(listQueries.at(-1)?.get('to')).toBe('2026-11-15');
  expect(within(await filterBar()).getByRole('button', { name: '01/11 – 15/11' })).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Tháng sau' }));
  await waitFor(() => expect(router.state.location.search).toBe(''));
});

test('TC-F4-10 filters come from the URL query string and changes are written back to it', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/transactions?type=income');

  const filters = await filterBar();
  expect(within(filters).getByRole('button', { name: 'Thu' })).toHaveAttribute('aria-haspopup', 'menu'); // the chip names the chosen type
  expect(await findRow(/^lương tháng 11/)).toBeInTheDocument();
  expect(queryRow(/^phở/)).toBeNull();
  expect(listQueries.at(-1)?.get('type')).toBe('income');

  await user.click(within(filters).getByRole('button', { name: 'Thu' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Tất cả' }));
  await user.click(within(filters).getByRole('button', { name: 'Ví' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Momo' }));
  expect(router.state.location.search).toBe('?walletId=w2');
  expect(await findRow(/^grab/)).toBeInTheDocument();
  expect(within(filters).getByRole('button', { name: 'Momo' })).toBeInTheDocument();

  await user.type(within(filters).getByRole('searchbox', { name: 'Tìm theo ghi chú' }), 'gr');
  expect(router.state.location.search).toBe('?walletId=w2&q=gr');
  await waitFor(() => expect(listQueries.at(-1)?.get('q')).toBe('gr')); // after the typing pause, not per key
  expect(listQueries.filter((q) => q.get('q') === 'g')).toEqual([]);

  await user.click(within(filters).getByRole('button', { name: 'Xoá bộ lọc' }));
  expect(router.state.location.search).toBe('');
  expect(await findRow(/^phở/)).toBeInTheDocument();
});

test('TC-F4-10 the category and source chips filter the list; the drafts chip shows the month count and toggles status=draft', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/transactions');
  const filters = await filterBar();

  await user.click(within(filters).getByRole('button', { name: 'Danh mục' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Lương' }));
  expect(router.state.location.search).toBe('?categoryId=c3');
  await waitFor(() => expect(queryRow(/^phở/)).toBeNull());
  expect(await findRow(/^lương tháng 11/)).toBeInTheDocument();
  await user.click(within(filters).getByRole('button', { name: 'Xoá bộ lọc' }));

  await user.click(within(filters).getByRole('button', { name: 'Nguồn' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Telegram' }));
  expect(router.state.location.search).toBe('?source=telegram');
  await waitFor(() => expect(listQueries.at(-1)?.get('source')).toBe('telegram'));
  await waitFor(() => expect(queryRow(/^phở/)).toBeNull());
  await user.click(within(filters).getByRole('button', { name: 'Xoá bộ lọc' }));

  const drafts = await within(filters).findByRole('button', { name: 'Nháp (1)' });
  expect(drafts).toHaveAttribute('aria-pressed', 'false');
  await user.click(drafts);
  expect(router.state.location.search).toBe('?status=draft');
  expect(within(filters).getByRole('button', { name: 'Nháp (1)' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(queryRow(/^phở/)).toBeNull());
  expect(await findRow(/^grab/)).toBeInTheDocument();
});

test('TC-F4-10 add with the 45k shortcut and Vietnam time, then edit the amount from the row; the list updates each time', async () => {
  const user = userEvent.setup();
  renderApp('/transactions');
  await findRow(/^phở/);

  await user.click(screen.getByRole('button', { name: 'Thêm giao dịch' }));
  const dialog = await screen.findByRole('dialog', { name: 'Thêm giao dịch' });
  expect(within(dialog).queryByRole('button', { name: 'Xoá' })).not.toBeInTheDocument(); // nothing to delete yet
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  const amount = within(dialog).getByRole('textbox', { name: 'Số tiền (₫)' });
  expect(amount).toHaveAccessibleDescription('Nhập số tiền lớn hơn 0, ví dụ 45000 hoặc 45k');
  expect(amount).toHaveFocus();
  expect(posted()).toEqual([]);

  await user.type(amount, '45k');
  expect(amount).toHaveAccessibleDescription(/45\.000\s₫/); // the shortcut, read back
  expect(within(dialog).getByRole('button', { name: 'Chi' })).toHaveAttribute('aria-pressed', 'true'); // segmented Chi | Thu
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Danh mục' }), 'Ăn uống');
  expect(within(dialog).getByRole('combobox', { name: 'Ví' })).toHaveValue('w1'); // Lan's first wallet
  fireEvent.change(within(dialog).getByLabelText(/^Thời gian/), { target: { value: '2026-11-20T12:30' } });
  await user.type(within(dialog).getByRole('textbox', { name: 'Ghi chú' }), 'bún chả');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(posted()).toEqual([
    { type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: '2026-11-20T12:30:00+07:00', note: 'bún chả' },
  ]);
  expect(await findRow(/^bún chả/)).toHaveTextContent(/−45\.000\s₫/);

  await user.click(await findRow(/^bún chả/));
  const edit = await screen.findByRole('dialog', { name: 'Sửa giao dịch' });
  expect(edit).toHaveTextContent('Nguồn: Web'); // shown, not editable
  const editAmount = within(edit).getByRole('textbox', { name: 'Số tiền (₫)' });
  expect(editAmount).toHaveValue('45.000'); // thousand separators
  await user.clear(editAmount);
  await user.type(editAmount, '50k');
  await user.click(within(edit).getByRole('button', { name: 'Thu' }));
  await user.selectOptions(within(edit).getByRole('combobox', { name: 'Danh mục' }), 'Lương'); // a type switch clears the category
  await user.click(within(edit).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent.at(-1)).toMatchObject({ method: 'PATCH', url: '/transactions/t4', body: { amount: 50000, type: 'income', categoryId: 'c3' } });
  await waitFor(async () => expect(await findRow(/^bún chả/)).toHaveTextContent(/\+50\.000\s₫/));
});

test('TC-F4-10 delete from the edit dialog hides the row and the snackbar Undo restores it', async () => {
  const user = userEvent.setup();
  renderApp('/transactions');

  await user.click(await findRow(/^phở/));
  await user.click(within(await screen.findByRole('dialog', { name: 'Sửa giao dịch' })).getByRole('button', { name: 'Xoá' }));
  await waitFor(() => expect(queryRow(/^phở/)).toBeNull());
  expect(screen.getByText('Đã xoá “phở”')).toBeInTheDocument();
  // The focused delete button left with its dialog, so focus goes to Undo (not <body>) and back to the heading after.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Hoàn tác' })).toHaveFocus());

  await user.keyboard('{Enter}');
  expect(await findRow(/^phở/)).toBeInTheDocument();
  expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE /transactions/t1', 'POST /transactions/t1/restore']);
  expect(screen.getByRole('heading', { level: 1, name: 'Giao dịch' })).toHaveFocus();
});

test('TC-F4-10 an empty month says so with an Add action; a failed load shows Retry, which really asks again (BUG-015, BUG-022)', async () => {
  transactions = [];
  let fail = true;
  const user = userEvent.setup();
  renderApp('/transactions');

  expect(await screen.findByText('Chưa có giao dịch nào trong tháng này.')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Thêm giao dịch' })).toHaveLength(2);

  server.use(
    http.get('*/api/transactions', ({ request }) => {
      if (new URL(request.url).searchParams.get('limit') === '1' || !fail) return undefined;
      return HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 });
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Tháng trước' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Không tải được danh sách giao dịch.');
  // An error, never ₫0 or the last month's answer.
  expect(screen.queryByText('Khoản')).not.toBeInTheDocument();
  expect(screen.queryByText('Chưa có giao dịch nào trong tháng này.')).not.toBeInTheDocument();
  transactions = [tx({ id: 't9', amount: 12000, note: 'trà đá' })];
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await findRow(/^trà đá/)).toBeInTheDocument();
});

test('TC-F4-10 a filter with no match says so', async () => {
  renderApp('/transactions?q=zzz');
  expect(await screen.findByText('Không có giao dịch nào khớp bộ lọc.')).toBeInTheDocument();
});

test('TC-F4-10 a page past the last one (its rows were deleted) goes back to the last page', async () => {
  server.use(
    http.get('*/api/transactions', ({ request }) => {
      const page = new URL(request.url).searchParams.get('page');
      if (page === '2') return HttpResponse.json({ items: [], page: 2, limit: 20, total: 3 });
    }),
  );
  const { router } = renderApp('/transactions?page=2');

  expect(await findRow(/^phở/)).toBeInTheDocument();
  expect(router.state.location.search).toBe('?page=1');
});

test('TC-F4-10 more than one page shows the pager, and a page is in the URL', async () => {
  transactions = Array.from({ length: 25 }, (_, i) => tx({ id: `p${i}`, amount: 1000 + i, note: `món ${i}` }));
  const user = userEvent.setup();
  const { router } = renderApp('/transactions');

  const pager = await screen.findByRole('navigation', { name: 'Chọn trang' });
  await user.click(within(pager).getByRole('button', { name: 'Trang 2' }));
  expect(router.state.location.search).toBe('?page=2');
  await waitFor(() => expect(listQueries.at(-1)?.get('page')).toBe('2'));
});

test('TC-F13-04 quick add previews after a typing pause and Enter saves; the row appears', async () => {
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'phở 45k');
  const preview = await screen.findByRole('list', { name: 'Xem trước' });
  expect(within(preview).getByRole('button', { name: /^Chi 45\.000\s₫$/ })).toBeInTheDocument();
  expect(within(preview).getByRole('button', { name: 'Ăn uống' })).toBeInTheDocument();
  expect(within(preview).getByRole('button', { name: 'Tiền mặt' })).toBeInTheDocument();
  expect(parseCalls).toEqual(['phở 45k']); // once, after the pause; not once per key
  expect(posted()).toEqual([]); // the preview saves nothing

  await user.keyboard('{Enter}');
  await waitFor(() => expect(quickAdd()).toHaveValue(''));
  expect(posted()).toEqual([{ type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'phở' }]);
  expect(await screen.findByText('Đã lưu giao dịch: 1')).toBeInTheDocument();
  await waitFor(async () => expect(within(await list()).getAllByRole('button', { name: /^phở/ })).toHaveLength(2));
});

test('TC-F13-04 quick add: a second Enter while the first is still parsing saves the line only once', async () => {
  server.use(http.post('*/api/transactions/parse', () => delay(500))); // a slow parse, then the normal handler
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'phở 45k');
  const save = saveButton(); // it leaves with the text once the line is saved
  await user.keyboard('{Enter}{Enter}');
  await user.click(save);
  await waitFor(() => expect(quickAdd()).toHaveValue(''));
  expect(posted()).toHaveLength(1);
});

test('TC-F13-04 quick add: a wallet or category change re-parses the same text (no stale ids)', async () => {
  const user = userEvent.setup();
  const { store } = renderApp('/transactions', QUICK_ADD_ROUTES);

  await user.type(await screen.findByRole('textbox', { name: 'Ghi một khoản' }), 'cafe 30k mm');
  await screen.findByRole('list', { name: 'Xem trước' });
  const calls = () => parseCalls.filter((text) => text === 'cafe 30k mm');
  expect(calls()).toHaveLength(1);
  store.dispatch(api.util.invalidateTags(['Wallet'])); // e.g. the alias "mm" was just added
  await waitFor(() => expect(calls()).toHaveLength(2));
});

test('TC-F13-04 quick add: no amount → inline error in the user language, nothing saved', async () => {
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);

  await user.type(await screen.findByRole('textbox', { name: 'Ghi một khoản' }), '...{Enter}'); // T90: "abc" has a letter and no number, so the server reads it as a question now (TC-F17-88); no letter, no number is still no amount
  await waitFor(() => expect(quickAdd()).toHaveAccessibleDescription('Không tìm thấy số tiền. Ví dụ: "phở 45k".'));
  expect(quickAdd()).toHaveAttribute('aria-invalid', 'true');
  expect(quickAdd()).toHaveValue('...');
  expect(posted()).toEqual([]);
});

test('TC-F13-04 quick add: several pasted lines save several transactions, in order', async () => {
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);

  await user.click(await screen.findByRole('textbox', { name: 'Ghi một khoản' }));
  await user.paste('phở 45k\ncafe 30k mm\nxăng 50k');
  expect(within(await screen.findByRole('list', { name: 'Xem trước' })).getAllByRole('listitem')).toHaveLength(3);
  await user.keyboard('{Enter}');

  await waitFor(() => expect(posted()).toHaveLength(3));
  expect(posted()).toMatchObject([
    { amount: 45000, note: 'phở' },
    { amount: 30000, walletId: 'w2', note: 'cafe' },
    { amount: 50000, categoryId: 'c2', note: 'xăng' },
  ]);
  expect(await screen.findByText('Đã lưu giao dịch: 3')).toBeInTheDocument();
});

test('TC-F13-06 quick add names a line with no amount, or past the 10th, and saves nothing until it is fixed (BUG-017)', async () => {
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);

  await user.click(await screen.findByRole('textbox', { name: 'Ghi một khoản' }));
  await user.paste('phở 45k\ncafe không tiền\ngrab 30k');
  expect(within(await screen.findByRole('list', { name: 'Xem trước' })).getAllByRole('listitem')).toHaveLength(2);
  await waitFor(() => expect(quickAdd()).toHaveAccessibleDescription('Dòng 2 không có số tiền. Hãy sửa hoặc xoá dòng đó rồi lưu.'));
  await user.keyboard('{Enter}');
  await waitFor(() => expect(quickAdd()).toHaveAttribute('aria-invalid', 'true'));
  expect(quickAdd()).toHaveValue('phở 45k\ncafe không tiền\ngrab 30k'); // nothing the user typed is lost
  expect(posted()).toEqual([]);

  await user.clear(quickAdd());
  await user.paste(Array.from({ length: 11 }, (_, i) => `món ${i + 1}k`).join('\n'));
  await waitFor(() => expect(quickAdd()).toHaveAccessibleDescription('Mỗi lần chỉ lưu được 10 dòng. Hãy lưu phần còn lại sau.'));
  await user.keyboard('{Enter}');
  await waitFor(() => expect(quickAdd()).toHaveAttribute('aria-invalid', 'true'));
  expect(posted()).toEqual([]);
});

const QUESTION_CHIP = 'Đây là câu hỏi · Hỏi Copilot ›'; // docs/05 §5.10.2: pressing it opens the Copilot dock and sends the text

// The server answers a question like this (docs/04 §4.4); the stand-in recognises "bao nhiêu", "?" and rule 7b (a single line with a letter and no number) and lets every other text fall
// through to the parse handler of beforeEach.
function answerQuestions() {
  server.use(
    http.post('*/api/transactions/parse', async ({ request }) => {
      const { text } = (await request.clone().json()) as { text: string };
      const rule7b = !text.includes('\n') && !/\d/.test(text) && /\p{L}/u.test(text); // T90: one line, a letter, no number at all
      if (!/bao nhiêu|how much|\?$/.test(text) && !rule7b) return undefined;
      parseCalls.push(text);
      return HttpResponse.json({ question: true, drafts: [], noAmountLines: [], truncated: false });
    }),
  );
}

test('TC-F13-09 quick add: a question shows a notice instead of the preview; Enter, Save, Shift+Enter and the full-form button save and open nothing', async () => {
  answerQuestions();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'tháng 10 thu bao nhiêu');
  expect(await screen.findByRole('button', { name: QUESTION_CHIP })).toBeInTheDocument(); // T51: the notice is the drawer's chip
  expect(screen.queryByRole('list', { name: 'Xem trước' })).not.toBeInTheDocument();
  expect(quickAdd()).toHaveAccessibleDescription('Câu hỏi không được lưu thành giao dịch: Enter và Lưu không lưu gì.');
  expect(quickAdd()).not.toHaveAttribute('aria-invalid', 'true');

  await user.keyboard('{Enter}');
  await user.click(saveButton());
  await user.click(quickAdd());
  await user.keyboard('{Shift>}{Enter}{/Shift}');
  await user.click(screen.getByRole('button', { name: 'Mở form đầy đủ' }));
  await new Promise((resolve) => setTimeout(resolve, 50)); // let any wrongly started save or form show itself
  expect(posted()).toEqual([]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // no form with the question as its note
  expect(quickAdd()).toHaveValue('tháng 10 thu bao nhiêu'); // the box is not cleared
  expect(screen.queryByText(/Đã lưu giao dịch/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: QUESTION_CHIP })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // Enter and Save never open the drawer: only the chip does

  // Typing on makes it a capture again: the notice goes, the preview comes back, and Enter saves.
  await user.clear(quickAdd());
  await user.type(quickAdd(), 'phở 45k');
  expect(await screen.findByRole('list', { name: 'Xem trước' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: QUESTION_CHIP })).not.toBeInTheDocument();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(posted()).toHaveLength(1));
});

test('TC-F13-09 quick add: Enter pressed before the preview has settled saves nothing for a question either, and the box keeps its text', async () => {
  answerQuestions();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'hôm nay ăn gì?{Enter}');
  expect(await screen.findByRole('button', { name: QUESTION_CHIP })).toBeInTheDocument();
  expect(posted()).toEqual([]);
  expect(quickAdd()).toHaveValue('hôm nay ăn gì?');
  expect(screen.queryByText(/Đã lưu giao dịch/)).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('TC-F13-09 quick add: the question chip and its hint are in English too', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  answerQuestions();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  const box = await screen.findByRole('textbox', { name: 'Record an entry' });

  await user.type(box, 'how much did I spend in October');
  expect(await screen.findByRole('button', { name: 'This is a question · Ask Copilot ›' })).toBeInTheDocument();
  expect(box).toHaveAccessibleDescription('A question is not saved as a transaction: Enter and Save store nothing.');
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: 'Open full form' }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(posted()).toEqual([]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

// The server's answer for "phở 450\ncafe 45k": a typo hint on the first line, a repeat hint on the second (docs/02 §2.11.2, A6).
function answerWithHints() {
  server.use(
    http.post('*/api/transactions/parse', () =>
      HttpResponse.json({
        drafts: [
          { type: 'expense', amount: 450000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'phở', hints: [{ code: 'big', times: 8, median: 55000 }, { code: 'duplicate' }] },
          { type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'cafe' },
        ],
        noAmountLines: [],
        truncated: false,
      }),
    ),
  );
}

test('TC-F14-56 quick add: a draft the server flags shows its check lines under its chips; Enter still saves it, without the hints', async () => {
  answerWithHints();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'phở 450');
  const preview = await screen.findByRole('list', { name: 'Xem trước' });
  const rows = within(preview).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent(/Lớn gấp 8 lần khoản Ăn uống thường ngày \(55\.000\s₫\)\. Gõ nhầm\?/);
  expect(rows[0]).toHaveTextContent('Giống một khoản Ăn uống vừa nhập trong 10 phút qua. Nhập trùng?');
  expect(rows[1]).not.toHaveTextContent('Lớn gấp'); // the second line has no hints
  expect(rows[1]).not.toHaveTextContent('Giống một khoản');

  await user.keyboard('{Enter}');
  await waitFor(() => expect(quickAdd()).toHaveValue(''));
  expect(posted()).toEqual([
    { type: 'expense', amount: 450000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'phở' }, // hints are not data to save
    { type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'cafe' },
  ]);
});

test('TC-F14-56 quick add: the check lines are in English too, with the category named in English', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  answerWithHints();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  const box = await screen.findByRole('textbox', { name: 'Record an entry' });

  await user.type(box, 'pho 450');
  const preview = await screen.findByRole('list', { name: 'Preview' });
  expect(within(preview).getAllByRole('listitem')[0]).toHaveTextContent(/8 times your usual Food & drinks amount \(₫55,000\)\. A typo\?/);
  expect(within(preview).getAllByRole('listitem')[0]).toHaveTextContent('Same amount as a recent Food & drinks entry in the last 10 minutes. Entered twice?');
});

test('TC-F13-04 quick add: a chip changes the draft before saving; Shift+Enter opens the full form pre-filled', async () => {
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);

  await user.type(await screen.findByRole('textbox', { name: 'Ghi một khoản' }), 'phở 45k');
  await user.click(await within(await screen.findByRole('list', { name: 'Xem trước' })).findByRole('button', { name: 'Tiền mặt' }));
  const draft = await screen.findByRole('dialog', { name: 'Sửa dòng thêm nhanh' });
  expect(within(draft).getByRole('textbox', { name: 'Số tiền (₫)' })).toHaveValue('45.000');
  await user.selectOptions(within(draft).getByRole('combobox', { name: 'Ví' }), 'Momo');
  await user.click(within(draft).getByRole('button', { name: 'Áp dụng' }));
  expect(await within(screen.getByRole('list', { name: 'Xem trước' })).findByRole('button', { name: 'Momo' })).toBeInTheDocument();
  expect(posted()).toEqual([]); // "Apply" only changes the preview

  await user.click(quickAdd());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(posted()).toEqual([expect.objectContaining({ amount: 45000, walletId: 'w2', note: 'phở' })]));

  await user.type(quickAdd(), 'cafe 30k');
  await user.keyboard('{Shift>}{Enter}{/Shift}');
  const form = await screen.findByRole('dialog', { name: 'Thêm giao dịch' });
  expect(within(form).getByRole('textbox', { name: 'Số tiền (₫)' })).toHaveValue('30.000');
  expect(within(form).getByRole('combobox', { name: 'Danh mục' })).toHaveValue('c1');
  expect(within(form).getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('cafe');
  await user.click(within(form).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(posted()).toHaveLength(2));
  expect(posted()[1]).toEqual({ type: 'expense', amount: 30000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'cafe' }); // time untouched → exact
  expect(quickAdd()).toHaveValue('');
});

test('TC-F4-13 an amount over 10^13 ₫ is marked at the field with the maximum, and nothing is sent (BUG-032)', async () => {
  const user = userEvent.setup();
  renderApp('/transactions');
  await findRow(/^phở/);

  await user.click(screen.getByRole('button', { name: 'Thêm giao dịch' }));
  const dialog = await screen.findByRole('dialog', { name: 'Thêm giao dịch' });
  const amount = within(dialog).getByRole('textbox', { name: 'Số tiền (₫)' });
  await user.type(amount, '10000000000001');
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Danh mục' }), 'Ăn uống');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  expect(amount).toHaveAccessibleDescription(/^Tối đa 10\.000\.000\.000\.000\s₫$/);
  expect(amount).toHaveAttribute('aria-invalid', 'true');
  expect(amount).toHaveFocus();
  expect(posted()).toEqual([]);
});

// Copilot's own requests (docs/04 §4.4 Assistant): an empty thread, and one canned answer to every question.
function serveAssistant(chats: { message: string; month?: string; requestId: string }[]) {
  server.use(
    http.get('*/api/assistant/thread', () => HttpResponse.json({ turns: [], ai: { remainingToday: 30 } })),
    http.post('*/api/assistant/chat', async ({ request }) => {
      chats.push((await request.json()) as { message: string; requestId: string });
      return HttpResponse.json({ route: 'rules', text: 'Tháng 10 bạn thu 15.000.000 ₫.', facts: [], sources: [], followups: [], remainingToday: 29 });
    }),
  );
}

test('TC-F14-110 the quick-add question chip opens Copilot and sends the text as its first message; nothing is saved and the box keeps its text', async () => {
  answerQuestions();
  const chats: { message: string; month?: string; requestId: string }[] = [];
  serveAssistant(chats);
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);

  await user.type(quickAdd(), 'tháng 10 thu bao nhiêu');
  const chip = await screen.findByRole('button', { name: QUESTION_CHIP });
  await user.click(chip);

  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('Tháng 10 bạn thu 15.000.000 ₫.')).toBeInTheDocument();
  expect(chats).toHaveLength(1);
  expect(chats[0]).toMatchObject({ message: 'tháng 10 thu bao nhiêu', requestId: expect.any(String) });
  expect(within(dialog).getByText('tháng 10 thu bao nhiêu')).toBeInTheDocument(); // shown as the first message of the thread
  expect(posted()).toEqual([]);

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(chip).toHaveFocus(); // back on what opened it
  expect(quickAdd()).toHaveValue('tháng 10 thu bao nhiêu');
  expect(posted()).toEqual([]);
});

test('TC-F14-110 the chip sends the question once: opening Copilot a second time from the chip sends it again as a new request, and the chip is gone for a capture', async () => {
  answerQuestions();
  const chats: { message: string; month?: string; requestId: string }[] = [];
  serveAssistant(chats);
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);
  await user.type(quickAdd(), 'hôm nay ăn gì?');
  await user.click(await screen.findByRole('button', { name: QUESTION_CHIP }));
  await screen.findByText('Tháng 10 bạn thu 15.000.000 ₫.');
  expect(chats).toHaveLength(1); // one press, one request (React StrictMode runs effects twice in development)
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: QUESTION_CHIP }));
  await waitFor(() => expect(chats).toHaveLength(2));
  expect(chats[1]!.requestId).not.toBe(chats[0]!.requestId);

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.clear(quickAdd());
  await user.type(quickAdd(), 'phở 45k');
  expect(await screen.findByRole('list', { name: 'Xem trước' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: QUESTION_CHIP })).not.toBeInTheDocument();
});

test('TC-F14-110 the question chip is a button with its own name, and the Copilot panel is not in the page until it opens', async () => {
  answerQuestions();
  serveAssistant([]);
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.type(quickAdd(), 'tháng 10 thu bao nhiêu');
  const chip = await screen.findByRole('button', { name: QUESTION_CHIP });
  chip.focus();
  await user.keyboard('{Enter}'); // reachable and usable from the keyboard
  expect(await screen.findByRole('dialog', { name: 'Finance Copilot' })).toBeInTheDocument();
});

test('TC-F17-88 quick add: "xin chào", "phở" and "abc" after the pause show the question chip and its hint; Enter, Save, Shift+Enter and "Mở form đầy đủ" save nothing; a number turns it into the preview (several lines are unchanged: TC-F13-04)', async () => {
  answerQuestions();
  const user = userEvent.setup();
  renderApp('/transactions', QUICK_ADD_ROUTES);
  await findRow(/^grab/);
  for (const text of ['xin chào', 'phở', 'abc']) {
    await user.clear(quickAdd());
    await user.type(quickAdd(), text);
    expect(await screen.findByRole('button', { name: QUESTION_CHIP }), text).toBeInTheDocument();
    expect(quickAdd()).toHaveAccessibleDescription('Câu hỏi không được lưu thành giao dịch: Enter và Lưu không lưu gì.');
    expect(quickAdd()).not.toHaveAttribute('aria-invalid', 'true');
    await user.keyboard('{Enter}');
    await user.click(saveButton());
    await user.click(quickAdd());
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.click(screen.getByRole('button', { name: 'Mở form đầy đủ' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posted(), text).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(quickAdd()).toHaveValue(text);
  }
  await user.type(quickAdd(), ' 45k'); // "abc 45k": a number turns it into the preview
  expect(await screen.findByRole('list', { name: 'Xem trước' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: QUESTION_CHIP })).not.toBeInTheDocument();
});
