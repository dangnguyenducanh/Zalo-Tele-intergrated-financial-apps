import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Draft } from '@/features/bot/botApi';
import { resizeImage } from '@/features/bot/resizeImage';
import type { Budget } from '@/features/budgets/budgetsApi';
import type { Category } from '@/features/categories/categoriesApi';
import type { Transaction } from '@/features/transactions/transactionsApi';
import type { Wallet } from '@/features/wallets/walletsApi';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { DayTotal, MonthSummary } from './statsApi';

// "Hôm nay" ("/") against an in-memory /api (MSW), docs/04 shapes: stats, budgets, wallets, categories, today's
// transactions, drafts (confirm / discard), receipts and the quick-add parser. The clock is fixed (only Date; timers stay
// real) at 12:00 on Friday 20/11/2026 in Vietnam: 10 days are left after today.
// jsdom has no canvas, so resizeImage is replaced here; the real one runs in the browser test (e2e/bot.spec.ts).
vi.mock('@/features/bot/resizeImage', () => ({ resizeImage: vi.fn() }));

const NOW = '2026-11-20T05:00:00.000Z'; // 12:00 in Vietnam
const MONTH = '2026-11';

const wallet = (id: string, name: string, balance = 0, type: Wallet['type'] = 'cash'): Wallet => ({ id, name, type, initialBalance: 0, balance, aliases: [], color: '', icon: '', archived: false });
const category = (id: string, type: Category['type'], vi: string, en = vi): Category => ({ id, type, names: { vi, en }, keywords: [], icon: 'Category', color: '#d9622b', isFallback: false });
const wallets = [wallet('w1', 'Tiền mặt', 1_250_000), wallet('w2', 'MoMo', 320_000, 'ewallet'), wallet('w3', 'Thẻ VIB', -2_150_000, 'credit')];
const categories = [category('c1', 'expense', 'Ăn uống', 'Food & drinks'), category('c2', 'expense', 'Đi lại'), category('c3', 'income', 'Lương')];
const budget = (id: string, categoryId: string | null, limit: number, spent: number): Budget => ({ id, month: MONTH, categoryId, limit, spent, percent: Math.round((spent / limit) * 100), pace: null });

const tx = (fields: Partial<Draft> & Pick<Draft, 'id' | 'amount' | 'note'>): Draft => ({
  type: 'expense',
  walletId: 'w1',
  categoryId: 'c1',
  occurredAt: NOW,
  status: 'confirmed',
  source: 'web',
  ...fields,
});

let summary: MonthSummary;
let budgets: Budget[];
let entries: (Draft & { deleted?: boolean })[];
let sent: { method: string; url: string; body?: unknown }[];
let confirmAnswer: { budgetWarning?: { percent: number; threshold: 80 | 100 } };
let receiptAnswer: () => Response | Promise<Response>;
let uploads: File[];
let txQueries: URLSearchParams[];

const daily = (): DayTotal[] =>
  Array.from({ length: 30 }, (_, i) => ({ date: `${MONTH}-${String(i + 1).padStart(2, '0')}`, income: 0, expense: { 1: 300_000, 5: 100_000, 20: 77_000 }[i + 1] ?? 0 }));
const fail = (status: number, code: string) => HttpResponse.json({ error: { code, message: code } }, { status });

function parseLine(line: string) {
  const amount = line.match(/(\d+)k\b/);
  if (!amount) return null;
  return { type: 'expense', amount: Number(amount[1]) * 1000, categoryId: 'c1', walletId: / mm\b/.test(line) ? 'w2' : 'w1', occurredAt: NOW, note: line.replace(/\s*\d+k\b/, '').replace(/ mm\b/, '') };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  summary = { income: 0, expense: 4_820_000, net: -4_820_000, budget: { limit: 6_000_000, spent: 4_820_000 } };
  budgets = [budget('b0', null, 6_000_000, 4_820_000), budget('b1', 'c1', 2_000_000, 2_140_000), budget('b2', 'c2', 1_000_000, 960_000)];
  entries = [
    tx({ id: 't1', amount: 45_000, note: 'Phở bò', source: 'telegram', occurredAt: '2026-11-20T05:40:00.000Z' }),
    tx({ id: 't2', amount: 32_000, note: 'Grab đi làm', source: 'zalo', categoryId: 'c2', walletId: 'w2', occurredAt: '2026-11-20T01:15:00.000Z' }),
    tx({ id: 'd1', amount: 35_000, note: 'cafe sữa 35k', status: 'draft', source: 'zalo', occurredAt: '2026-11-20T01:02:00.000Z' }),
    tx({
      id: 'd2',
      amount: 116_000,
      note: '',
      status: 'draft',
      source: 'receipt',
      categoryId: 'c2',
      receipt: {
        merchant: 'Bách Hoá Xanh',
        total: 116_000,
        reconciled: true,
        items: [
          { name: 'Sữa tươi', quantity: 2, unitPrice: 30_000, amount: 60_000 },
          { name: 'Bánh mì', quantity: 1, unitPrice: 56_000, amount: 56_000 },
        ],
      },
    }),
    tx({ id: 'd3', type: 'income', amount: 15_000_000, note: 'lương', status: 'draft', source: 'telegram', categoryId: 'c3', walletId: 'w2', occurredAt: '2026-11-19T14:14:00.000Z' }),
  ];
  sent = [];
  uploads = [];
  txQueries = [];
  confirmAnswer = {};
  receiptAnswer = () => HttpResponse.json({ transaction: tx({ id: 'd9', amount: 50_000, note: 'Circle K', source: 'receipt', status: 'draft' }) }, { status: 201 });
  vi.mocked(resizeImage).mockReset().mockResolvedValue(new Blob(['small jpeg'], { type: 'image/jpeg' }));

  server.use(
    http.get('*/api/wallets', () => HttpResponse.json(wallets)),
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.get('*/api/budgets', () => HttpResponse.json(budgets)),
    http.get('*/api/stats/summary', () => HttpResponse.json(summary)),
    http.get('*/api/stats/daily', () => HttpResponse.json(daily())),
    http.get('*/api/transactions', ({ request }) => {
      const query = new URL(request.url).searchParams;
      txQueries.push(query);
      const items = entries.filter((e) => !e.deleted && e.status === query.get('status'));
      return HttpResponse.json({ items, page: 1, limit: 20, total: items.length });
    }),
    http.delete('*/api/transactions/:id', ({ params }) => {
      sent.push({ method: 'DELETE', url: `/transactions/${params.id}` });
      entries = entries.map((e) => (e.id === params.id ? { ...e, deleted: true } : e));
      return new HttpResponse(null, { status: 204 });
    }),
    // Like the server: optional edits in the body, applied in the same step and only to a draft.
    http.post('*/api/transactions/:id/confirm', async ({ request, params }) => {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Partial<Draft>) : undefined;
      sent.push({ method: 'POST', url: `/transactions/${params.id}/confirm`, body });
      const found = entries.find((e) => e.id === params.id);
      if (!found) return fail(404, 'NOT_FOUND');
      if (found.status === 'confirmed') return fail(409, 'ALREADY_CONFIRMED');
      Object.assign(found, body, { status: 'confirmed' });
      return HttpResponse.json({ transaction: found, ...confirmAnswer });
    }),
    http.post('*/api/receipts', async ({ request }) => {
      uploads.push((await request.formData()).get('image') as File);
      return receiptAnswer();
    }),
    http.post('*/api/transactions/parse', async ({ request }) => {
      const { text } = (await request.json()) as { text: string };
      if (/bao nhiêu/.test(text)) return HttpResponse.json({ question: true, drafts: [], noAmountLines: [], truncated: false });
      const lines = text.split('\n');
      const results = lines.slice(0, 10).map(parseLine);
      const drafts = results.filter(Boolean);
      if (drafts.length === 0) return fail(422, 'NO_AMOUNT_FOUND');
      return HttpResponse.json({ drafts, noAmountLines: results.flatMap((r, i) => (r ? [] : [i + 1])), truncated: lines.length > 10 });
    }),
    http.post('*/api/transactions', async ({ request }) => {
      const body = (await request.json()) as Transaction;
      sent.push({ method: 'POST', url: '/transactions', body });
      return HttpResponse.json(tx({ ...body, id: `n${sent.length}` }), { status: 201 });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const writes = () => sent.map((s) => `${s.method} ${s.url}`);
const slip = (name: string) => screen.findByRole('form', { name });
const composer = () => screen.getByRole('textbox', { name: 'Ghi một khoản' });
const draftsHeading = (count: number) => screen.findByRole('heading', { level: 2, name: `Chờ bạn xác nhận ${count}` });

// A desktop window: every media query matches (min-width ones are the only ones the page asks).
const desktop = () =>
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: !media.includes('prefers-color-scheme'), media, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));

test('TC-F6-09 the hero: left to spend this month, per day until the end, the day strip in words and against the plan', async () => {
  renderApp('/');

  expect(await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })).toBeInTheDocument();
  const hero = await screen.findByRole('region', { name: 'Còn được tiêu' });
  expect(hero).toHaveTextContent(/^Thứ Sáu, 20\/11 · tháng 11 còn 10 ngày/);
  expect(hero).toHaveTextContent('1.180.000₫');
  expect(hero).toHaveTextContent(/118\.000\s₫mỗi ngày, đến hết 30\/11/);
  // Day 1 spent 300.000 ₫, over the plan of 6.000.000 ₫ ÷ 30 days; today (the 20th) 77.000 ₫.
  expect(hero).toHaveTextContent(/1 ngày tiêu quá kế hoạch 200\.000\s₫\/ngày; hôm nay đã chi 77\.000\s₫\./);
  expect(within(hero).getByText('nên tiêu từ mai')).toBeInTheDocument();
  expect(hero).toHaveTextContent(/Đã chi 4\.820\.000\s₫ \/ 6\.000\.000\s₫/);
  expect(hero).toHaveTextContent(/Quá kế hoạch 820\.000\s₫/); // 4.820.000 against 20 × 200.000
  expect(hero.querySelector('svg')?.closest('[aria-hidden="true"]')).not.toBeNull(); // the picture is hidden; the sentence says it
});

test('TC-F6-09 over the limit the hero says by how much, in red, never a negative "còn"; under the plan it says so', async () => {
  summary = { ...summary, expense: 6_140_000 };
  renderApp('/');

  const hero = await screen.findByRole('region', { name: 'Đã vượt hạn mức' });
  expect(hero).toHaveTextContent('140.000₫');
  expect(hero).not.toHaveTextContent(/[-−]140/);
  expect(screen.queryByRole('region', { name: 'Còn được tiêu' })).not.toBeInTheDocument();
  expect(hero).not.toHaveTextContent('mỗi ngày'); // nothing left to share out
  expect(hero).toHaveTextContent(/Quá kế hoạch 2\.140\.000\s₫/);
});

test('TC-F6-09 without an overall limit: the month spending, a link to set a limit, no plan', async () => {
  budgets = budgets.filter((b) => b.categoryId !== null);
  summary = { ...summary, expense: 1_500_000, budget: null };
  renderApp('/');

  const hero = await screen.findByRole('region', { name: 'Đã chi tháng này' });
  expect(hero).toHaveTextContent('1.500.000₫');
  expect(within(hero).getByRole('link', { name: 'Đặt hạn mức tháng' })).toHaveAttribute('href', '/month');
  expect(hero).not.toHaveTextContent('kế hoạch');
  expect(hero).toHaveTextContent(/Chi tiêu từng ngày của tháng; hôm nay đã chi 77\.000\s₫\./);
});

test('TC-F6-10 today: only today\'s confirmed entries, two lines each on a phone, the day total in the heading', async () => {
  renderApp('/');

  const today = await screen.findByRole('region', { name: /^Hôm nay/ });
  const rows = await within(today).findAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Phở bò-45\.000\s₫Ăn uống · Tiền mặt · 12:40 ·Telegram$/),
    expect.stringMatching(/^Grab đi làm-32\.000\s₫Đi lại · MoMo · 08:15 ·Zalo$/),
  ]);
  expect(within(today).getByRole('heading', { level: 2 })).toHaveTextContent(/^Hôm nay$/);
  expect(today).toHaveTextContent(/Đã chi hôm nay -77\.000\s₫/);
  const asked = txQueries.find((q) => q.get('status') === 'confirmed');
  expect([asked?.get('from'), asked?.get('to'), asked?.get('limit')]).toEqual(['2026-11-20', '2026-11-20', '100']);
  expect(within(today).queryByRole('link', { name: /^Xem cả/ })).not.toBeInTheDocument(); // all of today is shown
});

test('TC-F6-10 a busy day: more entries than one page links to Giao dịch with the full count', async () => {
  server.use(
    http.get('*/api/transactions', ({ request }) => {
      const query = new URL(request.url).searchParams;
      const items = entries.filter((e) => e.status === (query.get('status') ?? 'confirmed'));
      return HttpResponse.json({ items, page: 1, limit: Number(query.get('limit') ?? 20), total: query.get('status') === 'confirmed' ? 120 : items.length });
    }),
  );
  renderApp('/');
  const today = await screen.findByRole('region', { name: /^Hôm nay/ });
  expect(await within(today).findByRole('link', { name: 'Xem cả 120 khoản hôm nay' })).toHaveAttribute('href', '/transactions?from=2026-11-20&to=2026-11-20'); // Giao dịch filtered to today, as the words say
});

test('TC-F6-10 today with nothing recorded says so', async () => {
  entries = entries.filter((e) => e.status === 'draft');
  renderApp('/');
  expect(await screen.findByText('Hôm nay chưa có khoản nào.')).toBeInTheDocument();
});

test('TC-F6-11 desktop: the side column ranks category limits (over in red, with what is left otherwise) and lists the wallets', async () => {
  desktop();
  renderApp('/');

  const month = await screen.findByRole('region', { name: /^Tháng 11/ });
  expect(within(month).getByRole('link', { name: 'Xem cả tháng' })).toHaveAttribute('href', '/month');
  expect(within(month).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Ăn uốngVượt 140\.000\s₫$/),
    expect.stringMatching(/^Đi lạicòn 40\.000\s₫$/),
  ]);
  const inWallets = screen.getByRole('region', { name: /^Trong ví/ });
  expect(within(inWallets).getByRole('link', { name: 'Ví' })).toHaveAttribute('href', '/wallets');
  expect(inWallets).toHaveTextContent(/^Trong víVí-580\.000\s₫/); // 1.250.000 + 320.000 − 2.150.000
  expect(within(inWallets).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Tiền mặt1\.250\.000\s₫$/),
    expect.stringMatching(/^MoMo320\.000\s₫$/),
    expect.stringMatching(/^Thẻ VIB · dư nợ-2\.150\.000\s₫$/),
  ]);
  expect(screen.getByRole('region', { name: 'Còn được tiêu' })).toHaveTextContent(/trong kế hoạch 200\.000\s₫\/ngày/); // a legend item phones leave out
  // On a desktop today's rows are one line: time, note, category · wallet, source, amount.
  const today = screen.getByRole('region', { name: /^Hôm nay/ });
  expect(within(today).getAllByRole('listitem')[0]).toHaveTextContent(/^12:40Phở bòĂn uống · Tiền mặtTelegram-45\.000\s₫$/);
});

test('TC-F6-07 a failed request shows one error with Retry and no made-up 0 ₫; Retry loads every number again (BUG-022)', async () => {
  let failing = true;
  server.use(
    http.get('*/api/stats/summary', () => (failing ? fail(500, 'INTERNAL') : HttpResponse.json(summary))),
    http.get('*/api/wallets', () => (failing ? fail(500, 'INTERNAL') : HttpResponse.json(wallets))),
  );
  const user = userEvent.setup();
  renderApp('/');

  const alert = (await screen.findByText(/Không tải được số liệu/)).closest('[role="alert"]') as HTMLElement;
  expect(screen.queryByRole('region', { name: 'Còn được tiêu' })).not.toBeInTheDocument();
  expect(screen.queryByText(/^0\s₫$/)).not.toBeInTheDocument();
  failing = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('region', { name: 'Còn được tiêu' })).toHaveTextContent('1.180.000₫');
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

// BUG-046: a chat or another device changes the numbers and no web mutation tag covers it. Every query asks again
// when the page opens again and when the tab regains focus.
test('TC-F6-08 "Hôm nay" asks the API again when it is opened again and when the tab regains focus (BUG-046)', async () => {
  const asked: string[] = [];
  server.events.on('request:start', ({ request }) => void asked.push(new URL(request.url).pathname.replace('/api', '')));
  const countOf = (path: string) => asked.filter((p) => p === path).length;
  const queries = ['/stats/summary', '/stats/daily', '/transactions', '/wallets', '/budgets'];
  try {
    const { router } = renderApp('/');
    expect(await screen.findByRole('region', { name: 'Còn được tiêu' })).toHaveTextContent('1.180.000₫');
    const first = Object.fromEntries(queries.map((path) => [path, countOf(path)]));

    await act(() => router.navigate('/wallets'));
    summary = { ...summary, expense: 5_000_000 };
    await act(() => router.navigate('/'));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Còn được tiêu' })).toHaveTextContent('1.000.000₫'));
    for (const path of queries) expect(countOf(path), path).toBeGreaterThan(first[path]!);

    summary = { ...summary, expense: 5_500_000 };
    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Còn được tiêu' })).toHaveTextContent('500.000₫'));
  } finally {
    server.events.removeAllListeners();
  }
});

test('TC-F9-03 drafts: each slip shows its source, what was written, the parsed result and the signed amount; OK confirms without edits', async () => {
  const user = userEvent.setup();
  confirmAnswer = { budgetWarning: { percent: 85, threshold: 80 } };
  renderApp('/');

  expect(await draftsHeading(3)).toBeInTheDocument();
  const cafe = await slip('cafe sữa 35k');
  expect(cafe).toHaveTextContent(/^Zalo08:02cafe sữa 35kĂn uống · Tiền mặt · hôm nay-35\.000\s₫OKSửaBỏ$/);
  expect(await slip('lương')).toHaveTextContent(/^Telegramhôm qua 21:14lươngLương · MoMo · hôm qua\+15\.000\.000\s₫/);
  expect(await slip('Bách Hoá Xanh')).toHaveTextContent(/^Ảnh· 12:00Bách Hoá Xanh/);

  await user.click(within(cafe).getByRole('button', { name: 'OK' }));
  expect(await screen.findByText('Đã lưu. Bạn đã dùng 85% ngân sách tháng này.')).toBeInTheDocument();
  expect(writes()).toEqual(['POST /transactions/d1/confirm']);
  expect(sent[0]?.body).toBeUndefined();
  // The OK button left with its slip: focus is on the list heading, not lost to <body>.
  expect(await draftsHeading(2)).toHaveFocus();
});

test('TC-F9-03 Sửa opens the fields; a wrong amount is caught on the page; OK sends the change with the confirm (TC-F9-06)', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const cafe = await slip('cafe sữa 35k');

  const edit = within(cafe).getByRole('button', { name: 'Sửa' });
  expect(edit).toHaveAttribute('aria-expanded', 'false');
  await user.click(edit);
  expect(edit).toHaveAttribute('aria-expanded', 'true');
  await waitFor(() => expect(within(cafe).getByRole('combobox', { name: 'Danh mục' })).toHaveDisplayValue('Ăn uống'));
  const amount = within(cafe).getByRole('textbox', { name: 'Số tiền (₫)' });
  expect(amount).toHaveValue('35.000');
  await user.clear(amount);
  await user.click(within(cafe).getByRole('button', { name: 'OK' }));
  expect(amount).toHaveFocus();
  expect(amount).toHaveAttribute('aria-invalid', 'true');
  expect(writes()).toEqual([]);

  await user.type(amount, '50k');
  expect(amount).toHaveAccessibleDescription(/= 50\.000\s₫/);
  await user.click(within(cafe).getByRole('button', { name: 'OK' }));
  expect(await screen.findByText('Đã lưu giao dịch')).toBeInTheDocument();
  expect(writes()).toEqual(['POST /transactions/d1/confirm']);
  expect(sent[0]?.body).toEqual({ type: 'expense', amount: 50000, categoryId: 'c1', walletId: 'w1', occurredAt: '2026-11-20T01:02:00.000Z', note: 'cafe sữa 35k' });
});

test('TC-F9-03 closing Sửa drops its changes: OK then confirms what the slip shows', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const cafe = await slip('cafe sữa 35k');

  await user.click(within(cafe).getByRole('button', { name: 'Sửa' }));
  await user.clear(within(cafe).getByRole('textbox', { name: 'Số tiền (₫)' }));
  await user.type(within(cafe).getByRole('textbox', { name: 'Số tiền (₫)' }), '99k');
  await user.click(within(cafe).getByRole('button', { name: 'Sửa' }));
  expect(within(cafe).queryByRole('textbox', { name: 'Số tiền (₫)' })).not.toBeInTheDocument();
  await user.click(within(cafe).getByRole('button', { name: 'OK' }));
  await waitFor(() => expect(writes()).toEqual(['POST /transactions/d1/confirm']));
  expect(sent[0]?.body).toBeUndefined();
});

test('TC-F9-03 a receipt slip: the merchant, "2 món" expands the items with the total check; Bỏ asks first, then discards', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const receipt = await slip('Bách Hoá Xanh');

  const toggle = within(receipt).getByRole('button', { name: '2 món' });
  expect(within(receipt).getByText(/Sữa tươi/)).not.toBeVisible();
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(within(receipt).getByText(/Sữa tươi/)).toBeVisible();
  expect(within(receipt).getByText(/Sữa tươi/).closest('li')).toHaveTextContent(/^Sữa tươi · 2 × 30\.000\s₫60\.000\s₫$/);
  expect(within(receipt).getByText('Các món cộng lại khớp tổng tiền trên hoá đơn')).toBeVisible();

  await user.click(within(receipt).getByRole('button', { name: 'Bỏ' }));
  const dialog = await screen.findByRole('dialog', { name: 'Bỏ bản nháp?' });
  await user.click(within(dialog).getByRole('button', { name: 'Bỏ' }));
  await waitFor(() => expect(screen.queryByRole('form', { name: 'Bách Hoá Xanh' })).not.toBeInTheDocument());
  expect(writes()).toEqual(['DELETE /transactions/d2']);
  expect(await screen.findByText('Đã bỏ bản nháp')).toBeInTheDocument();
});

test('TC-F9-03 a receipt whose items do not add up to the total says to check the amount', async () => {
  entries = entries.map((e) => (e.id === 'd2' ? { ...e, receipt: { ...e.receipt!, reconciled: false } } : e));
  const user = userEvent.setup();
  renderApp('/');
  const receipt = await slip('Bách Hoá Xanh');
  await user.click(within(receipt).getByRole('button', { name: '2 món' }));
  expect(within(receipt).getByText('Các món cộng lại không khớp tổng tiền, hãy kiểm tra số tiền')).toBeVisible();
});

test('TC-F9-02 a draft already confirmed in the chat: OK shows the translated 409 and the slip leaves the list', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const cafe = await slip('cafe sữa 35k');

  entries.find((e) => e.id === 'd1')!.status = 'confirmed'; // "ok" in Zalo while the page was open
  await user.click(within(cafe).getByRole('button', { name: 'OK' }));
  expect(await screen.findByText('Giao dịch này đã được xác nhận.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('form', { name: 'cafe sữa 35k' })).not.toBeInTheDocument());
  expect(writes()).toEqual(['POST /transactions/d1/confirm']);
});

test('TC-F9-06 a stale slip confirmed in the chat meanwhile: a changed amount is refused and the saved entry keeps its amount (BUG-008)', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const cafe = await slip('cafe sữa 35k');

  entries.find((e) => e.id === 'd1')!.status = 'confirmed';
  await user.click(within(cafe).getByRole('button', { name: 'Sửa' }));
  const amount = within(cafe).getByRole('textbox', { name: 'Số tiền (₫)' });
  await user.clear(amount);
  await user.type(amount, '99k');
  await user.click(within(cafe).getByRole('button', { name: 'OK' }));

  expect(await screen.findByText('Giao dịch này đã được xác nhận.')).toBeInTheDocument();
  expect(writes()).toEqual(['POST /transactions/d1/confirm']); // one request: no PATCH that could change the saved entry
  expect(entries.find((e) => e.id === 'd1')).toMatchObject({ amount: 35_000, status: 'confirmed' });
});

test('TC-F9-04 opening "Hôm nay" again shows drafts confirmed in the chat meanwhile as gone; no drafts, no section (BUG-004)', async () => {
  const { router } = renderApp('/');
  expect(await draftsHeading(3)).toBeInTheDocument();

  await act(() => router.navigate('/wallets'));
  entries = entries.map((e) => (e.status === 'draft' ? { ...e, status: 'confirmed' } : e));
  await act(() => router.navigate('/'));

  await waitFor(() => expect(screen.queryByRole('heading', { name: /^Chờ bạn xác nhận/ })).not.toBeInTheDocument());
  expect(screen.queryByRole('form', { name: 'cafe sữa 35k' })).not.toBeInTheDocument();
});

test('TC-F10-05 the camera in the composer uploads the resized photo as field "image"; a status shows while it reads; errors are translated', async () => {
  const user = userEvent.setup({ applyAccept: false }); // "All files" in the picker can still give a PDF
  let answer: (response: Response) => void = () => {};
  receiptAnswer = () => new Promise<Response>((resolve) => (answer = resolve));
  renderApp('/');
  await slip('cafe sữa 35k');

  const photo = new File([new Uint8Array(8)], 'IMG_0001.jpg', { type: 'image/jpeg' });
  await user.upload(screen.getByLabelText('Chọn ảnh hoá đơn'), photo);
  expect(resizeImage).toHaveBeenCalledWith(photo);
  const status = screen.getByRole('status', { name: 'Đọc ảnh hoá đơn' });
  expect(status).toHaveTextContent('Đang đọc hoá đơn… (khoảng 20–40 giây)');
  expect(screen.getByRole('button', { name: 'Ảnh hoá đơn' })).toBeDisabled(); // one receipt at a time
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(await uploads[0]?.text()).toBe('small jpeg'); // the resized blob, not the original photo

  entries.unshift(tx({ id: 'd9', amount: 50_000, note: 'Circle K', source: 'receipt', status: 'draft' }));
  answer(HttpResponse.json({ transaction: entries[0] }, { status: 201 }));
  await waitFor(() => expect(status).toHaveTextContent('Đã tạo bản nháp từ hoá đơn.'));
  expect(await slip('Circle K')).toBeInTheDocument(); // the drafts refetched

  receiptAnswer = () => fail(422, 'RECEIPT_UNREADABLE');
  await user.upload(screen.getByLabelText('Chọn ảnh hoá đơn'), photo);
  expect(await screen.findByText('Không đọc được tổng tiền trên hoá đơn. Vui lòng nhập tay.')).toBeInTheDocument();

  vi.mocked(resizeImage).mockRejectedValueOnce(new Error('not an image'));
  await user.upload(screen.getByLabelText('Chọn ảnh hoá đơn'), new File(['%PDF'], 'bill.pdf', { type: 'application/pdf' }));
  expect(await screen.findByText('Chỉ hỗ trợ ảnh JPEG hoặc PNG.')).toBeInTheDocument();
  expect(uploads).toHaveLength(2); // the PDF never reached the server
});

// BUG-031: the status line and the error are translated when shown, so they follow a language switch.
test('TC-F10-06 the receipt error and the page switch to English, with English counts', async () => {
  const user = userEvent.setup();
  receiptAnswer = () => fail(502, 'KIE_UNAVAILABLE');
  renderApp('/');
  await slip('cafe sữa 35k');

  await user.upload(screen.getByLabelText('Chọn ảnh hoá đơn'), new File([new Uint8Array(8)], 'a.jpg', { type: 'image/jpeg' }));
  expect(await screen.findByText('Dịch vụ đọc hoá đơn đang tạm ngưng. Vui lòng thử lại sau.')).toBeInTheDocument();

  // Mid-flow, from the account sheet (phone width); closing it gives the page back.
  await user.click(screen.getByRole('button', { name: 'L, tài khoản' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Tài khoản' })).getByRole('button', { name: 'English' }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
  expect(screen.getByText('The receipt reader is unavailable. Please try again later.')).toBeInTheDocument();
  expect(await screen.findByRole('region', { name: 'Left to spend' })).toHaveTextContent(/10 days left in November/);
  expect(within(await slip('Bách Hoá Xanh')).getByRole('button', { name: '2 items' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'Waiting for you 3' })).toBeInTheDocument();
});

test('TC-F12-05 English counts use the singular for 1 (BUG-024)', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-29T05:00:00.000Z') });
  entries = entries.map((e) => (e.id === 'd2' ? { ...e, receipt: { ...e.receipt!, items: e.receipt!.items.slice(0, 1) } } : e));
  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/');
  expect(await screen.findByRole('region', { name: 'Left to spend' })).toHaveTextContent(/1 day left in November/);
  expect(within(await slip('Bách Hoá Xanh')).getByRole('button', { name: '1 item' })).toBeInTheDocument();
});

test('TC-F13-04 the composer: "Sẽ lưu" previews after a typing pause, Enter saves and clears the field', async () => {
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), 'phở 45k');
  const preview = await screen.findByRole('list', { name: 'Xem trước' });
  expect(preview.parentElement).toHaveTextContent(/^Sẽ lưu:Chi 45\.000\s₫·Ăn uống·Tiền mặt·hôm nay$/);
  expect(within(preview).getByRole('button', { name: /^Chi 45\.000\s₫$/ })).toBeInTheDocument();
  expect(writes()).toEqual([]); // the preview saves nothing

  await user.keyboard('{Enter}');
  await waitFor(() => expect(composer()).toHaveValue(''));
  expect(sent.map((s) => s.body)).toEqual([{ type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'phở' }]);
  expect(await screen.findByText('Đã lưu giao dịch: 1')).toBeInTheDocument();
});

test('TC-F13-06 the composer: no amount, or a line without one, is named at the field and nothing is saved (BUG-017)', async () => {
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), '...{Enter}');
  await waitFor(() => expect(composer()).toHaveAccessibleDescription('Không tìm thấy số tiền. Ví dụ: "phở 45k".'));
  expect(composer()).toHaveAttribute('aria-invalid', 'true');

  await user.clear(composer());
  await user.paste('phở 45k\ncafe không tiền\ngrab 30k');
  await waitFor(() => expect(composer()).toHaveAccessibleDescription('Dòng 2 không có số tiền. Hãy sửa hoặc xoá dòng đó rồi lưu.'));
  await user.keyboard('{Enter}');
  await waitFor(() => expect(composer()).toHaveAttribute('aria-invalid', 'true'));
  expect(composer()).toHaveValue('phở 45k\ncafe không tiền\ngrab 30k'); // nothing the user typed is lost
  expect(writes()).toEqual([]);
});

test('TC-F13-09 the composer: a question offers Copilot instead of a preview, and Enter saves nothing', async () => {
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), 'tháng 10 thu bao nhiêu');
  expect(await within(screen.getByRole('status', { name: 'Câu hỏi cho Copilot' })).findByRole('button', { name: 'Đây là câu hỏi · Hỏi Copilot ›' })).toBeInTheDocument();
  expect(composer()).toHaveAccessibleDescription('Câu hỏi không được lưu thành giao dịch: Enter và Lưu không lưu gì.');
  await user.keyboard('{Enter}');
  expect(composer()).toHaveValue('tháng 10 thu bao nhiêu');
  expect(writes()).toEqual([]);
});

test('TC-F9-08 the old bot inbox address opens "Hôm nay"', async () => {
  const { router } = renderApp('/bot');
  expect(await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/');
});

test('TC-F14-56 the composer: a line the server flags shows its check lines; Enter still saves it, without the hints', async () => {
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
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), 'phở 450');
  const rows = within(await screen.findByRole('list', { name: 'Xem trước' })).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent(/Lớn gấp 8 lần khoản Ăn uống thường ngày \(55\.000\s₫\)\. Gõ nhầm\?/);
  expect(rows[0]).toHaveTextContent('Giống một khoản Ăn uống vừa nhập trong 10 phút qua. Nhập trùng?');
  expect(rows[1]).not.toHaveTextContent('Lớn gấp');

  await user.keyboard('{Enter}');
  await waitFor(() => expect(composer()).toHaveValue(''));
  expect(sent.map((s) => s.body)).toEqual([
    { type: 'expense', amount: 450000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'phở' }, // hints are not data to save
    { type: 'expense', amount: 45000, categoryId: 'c1', walletId: 'w1', occurredAt: NOW, note: 'cafe' },
  ]);
});

test('TC-F13-04 the composer: a part of the preview opens the line to change it before saving; Shift+Enter opens the full form pre-filled', async () => {
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), 'phở 45k');
  await user.click(await screen.findByRole('button', { name: 'Tiền mặt' }));
  const line = await screen.findByRole('dialog', { name: 'Sửa dòng thêm nhanh' });
  expect(within(line).getByRole('textbox', { name: 'Số tiền (₫)' })).toHaveValue('45.000');
  await user.selectOptions(within(line).getByRole('combobox', { name: 'Ví' }), 'MoMo');
  await user.click(within(line).getByRole('button', { name: 'Áp dụng' }));
  expect(await within(screen.getByRole('list', { name: 'Xem trước' })).findByRole('button', { name: 'MoMo' })).toBeInTheDocument();
  expect(writes()).toEqual([]); // "Apply" only changes the preview

  await user.click(composer());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(sent.map((s) => s.body)).toEqual([expect.objectContaining({ amount: 45000, walletId: 'w2', note: 'phở' })]));

  await user.type(composer(), 'cafe 30k');
  await user.keyboard('{Shift>}{Enter}{/Shift}');
  const form = await screen.findByRole('dialog', { name: 'Thêm giao dịch' });
  expect(within(form).getByRole('textbox', { name: 'Số tiền (₫)' })).toHaveValue('30.000');
  expect(within(form).getByRole('textbox', { name: 'Ghi chú' })).toHaveValue('cafe');
  await user.click(within(form).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(composer()).toHaveValue('');
});

test('TC-F14-110 the composer: the question chip opens Copilot with the text as its first message; nothing is saved and the field keeps its text', async () => {
  const chats: { message: string }[] = [];
  server.use(
    http.get('*/api/assistant/thread', () => HttpResponse.json({ turns: [], ai: { remainingToday: 30 } })),
    http.post('*/api/assistant/chat', async ({ request }) => {
      chats.push((await request.json()) as { message: string });
      return HttpResponse.json({ route: 'rules', text: 'Tháng 10 bạn thu 15.000.000 ₫.', facts: [], sources: [], followups: [], remainingToday: 29 });
    }),
  );
  const user = userEvent.setup();
  renderApp('/');
  await screen.findByRole('region', { name: 'Còn được tiêu' });

  await user.type(composer(), 'tháng 10 thu bao nhiêu');
  await user.click(await screen.findByRole('button', { name: 'Đây là câu hỏi · Hỏi Copilot ›' }));
  await waitFor(() => expect(chats).toEqual([expect.objectContaining({ message: 'tháng 10 thu bao nhiêu' })]));
  expect(await screen.findByText('Tháng 10 bạn thu 15.000.000 ₫.')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(composer()).toHaveValue('tháng 10 thu bao nhiêu');
  expect(writes()).toEqual([]);
});
