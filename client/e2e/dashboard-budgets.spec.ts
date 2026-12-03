import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { registerByApi } from './helpers';

// Dashboard and budgets in a real browser against the real API and statistics (in-memory MongoDB, see
// playwright.config.ts). Every account is new; its money is added through the API, then read on screen.

const PASSWORD = 'secret123';
// Vietnamese UI; the bar colours below are the light theme's; reduced motion = charts drawn at once (Recharts 'auto').
test.use({ locale: 'vi-VN', colorScheme: 'light', reducedMotion: 'reduce' });

// "YYYY-MM" in Vietnam time: this month (the one the app opens on) and the month before.
const THIS_MONTH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7);
const LAST_MONTH = (() => {
  const [year = 0, month = 1] = THIS_MONTH.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
})();

type Headers = Record<string, string>;

// Registers a fresh account through the API; returns its email, an Authorization header and its seeded ids.
async function createAccount(request: APIRequestContext) {
  const { email, accessToken } = await registerByApi(request);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const wallets = (await (await request.get('/api/wallets', { headers })).json()) as { id: string }[];
  const categories = (await (await request.get('/api/categories', { headers })).json()) as { id: string; names?: { vi: string } }[];
  const category = (vi: string) => categories.find((c) => c.names?.vi === vi)?.id ?? '';
  return { email, headers, walletId: wallets[0]?.id ?? '', category };
}

async function addTransaction(request: APIRequestContext, headers: Headers, data: Record<string, unknown>) {
  const res = await request.post('/api/transactions', { headers, data });
  expect(res.status()).toBe(201);
}

async function addBudget(request: APIRequestContext, headers: Headers, month: string, categoryId: string | null, limit: number) {
  const res = await request.post('/api/budgets', { headers, data: { month, categoryId, limit } });
  expect(res.status()).toBe(201);
}

async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible(); // the shell: its account button is in the drawer foot on a desktop and in the "Thêm" sheet on a phone
}

test('TC-F6-04 dashboard cards and charts, with text summaries, update after a quick add and a month switch', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const expense = (categoryId: string, amount: number, month: string) =>
    addTransaction(request, headers, { type: 'expense', amount, walletId, categoryId, occurredAt: `${month}-01T10:00:00+07:00`, note: 'e2e' });
  await addTransaction(request, headers, {
    type: 'income',
    amount: 15_000_000,
    walletId,
    categoryId: category('Lương'),
    occurredAt: `${THIS_MONTH}-01T09:00:00+07:00`,
    note: 'lương',
  });
  await expense(category('Ăn uống'), 450_000, THIS_MONTH);
  await expense(category('Đi lại'), 150_000, THIS_MONTH);
  await expense(category('Mua sắm'), 300_000, LAST_MONTH);
  await addBudget(request, headers, THIS_MONTH, null, 1_000_000);

  await logIn(page, email); // lands on the dashboard
  await expect(page.getByRole('heading', { level: 1, name: 'Xin chào, Lan' })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Thu nhập' })).toContainText(/15\.000\.000\s₫/);
  await expect(page.getByRole('article', { name: 'Chi tiêu' })).toContainText(/600\.000\s₫/);
  await expect(page.getByRole('article', { name: 'Chênh lệch (thu − chi)' })).toContainText(/14\.400\.000\s₫/);
  await expect(page.getByRole('article', { name: 'Ngân sách còn lại' })).toContainText(/400\.000\s₫/);

  const pie = page.getByRole('figure', { name: 'Chi tiêu theo danh mục' });
  await expect(pie.getByRole('listitem')).toHaveCount(2); // one ranked row (colour key, amount, share, bar) per category …
  await expect(pie.getByRole('listitem')).toHaveText([/^Ăn uống: 450\.000\s₫ \(75%\)$/, /^Đi lại: 150\.000\s₫ \(25%\)$/]); // … and summed up in text
  const compare = page.getByRole('figure', { name: 'Chi tiêu tháng này' }); // weekly columns, this month vs last
  await expect(compare.locator('.recharts-bar-rectangle').first()).toBeVisible();
  await expect(compare).toContainText(/Tháng này chi 600\.000\s₫, nhiều hơn cùng kỳ tháng trước 300\.000\s₫\. Tuần cao nhất: tuần \d, 600\.000\s₫\./);
  await page.screenshot({ path: testInfo.outputPath('dashboard.png'), fullPage: true, animations: 'disabled' });
  await compare.screenshot({ path: testInfo.outputPath('compare-sentence.png'), animations: 'disabled' }); // the sentence for the PR (TC-F14-03)

  // A quick add on the dashboard refreshes the cards by itself (RTK Query tags).
  const box = page.getByRole('textbox', { name: 'Thêm nhanh' });
  await box.fill('cafe 50k');
  await expect(page.getByRole('list', { name: 'Xem trước' })).toContainText('Tiền mặt');
  await box.press('Enter');
  await expect(page.getByRole('article', { name: 'Chi tiêu' })).toContainText(/650\.000\s₫/);
  await expect(page.getByRole('list', { name: 'Giao dịch gần đây' })).toContainText('cafe');

  await page.getByRole('button', { name: 'Tháng trước' }).click();
  await expect(page.getByRole('article', { name: 'Chi tiêu' })).toContainText(/300\.000\s₫/);
  await expect(page.getByRole('article', { name: 'Thu nhập' })).toContainText(/^Thu nhập0\s₫$/);
  await expect(page.getByRole('article', { name: 'Ngân sách còn lại' })).toContainText('Chưa đặt ngân sách tổng');
  await expect(pie.getByRole('listitem')).toHaveText([/^Mua sắm: 300\.000\s₫ \(100%\)$/]);
  await expect(compare).toContainText(/Tháng này chi 300\.000\s₫, nhiều hơn cùng kỳ tháng trước 300\.000\s₫\./); // the month before has nothing

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible(); // the phone's bottom navigation
  // Polled: the charts shrink to the new width on their next ResizeObserver callback, not at once.
  await expect.poll(() => page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), { message: 'no sideways scroll on a phone' }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('dashboard-phone.png'), fullPage: true, animations: 'disabled' });
});

// BUG-046: the numbers change behind the page's back (a draft confirmed in a chat, a transaction from another device),
// which no web mutation covers. Written here through the API while the Dashboard is in the cache.
test('TC-F6-09 the Dashboard cards equal the API after data changed outside the page, on coming back and on tab focus (BUG-046)', async ({ page, request }) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const spend = (amount: number) =>
    addTransaction(request, headers, { type: 'expense', amount, walletId, categoryId: category('Ăn uống'), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  const apiExpense = async () => ((await (await request.get(`/api/stats/summary?month=${THIS_MONTH}`, { headers })).json()) as { expense: number }).expense;
  const expense = page.getByRole('article', { name: 'Chi tiêu' });
  const money = (amount: number) => new RegExp(`${amount.toLocaleString('vi-VN')}\\s₫`); // 45.000 ₫

  await spend(45_000);
  await logIn(page, email); // lands on the dashboard and caches its four queries
  await expect(expense).toContainText(money(45_000));

  await page.getByRole('link', { name: 'Giao dịch', exact: true }).click(); // away, no reload, well inside the 60 s of the cache
  await expect(page.getByRole('heading', { level: 1, name: 'Giao dịch' })).toBeVisible();
  await spend(55_000);
  expect(await apiExpense()).toBe(100_000);
  await page.getByRole('link', { name: 'Tổng quan', exact: true }).click();
  await expect(expense).toContainText(money(100_000)); // equals the API, not the 45.000 ₫ in the cache
  await expect(page.getByRole('list', { name: 'Giao dịch gần đây' }).getByRole('listitem')).toHaveCount(2);

  // On the page already, another device adds one more and this tab comes back to the front.
  await spend(20_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(expense).toContainText(money(120_000));
  expect(await apiExpense()).toBe(120_000);
});

test('TC-F5-04 budget bars are green, amber and red with text labels; "Copy from last month" copies with 201', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const expense = (name: string, amount: number) =>
    addTransaction(request, headers, { type: 'expense', amount, walletId, categoryId: category(name), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addBudget(request, headers, THIS_MONTH, category('Ăn uống'), 1_000_000);
  await addBudget(request, headers, THIS_MONTH, category('Đi lại'), 1_000_000);
  await addBudget(request, headers, THIS_MONTH, null, 2_000_000);
  await expense('Ăn uống', 500_000); // 50 %
  await expense('Đi lại', 900_000); // 90 %
  await expense('Mua sắm', 1_000_000); // all spending: 2,400,000 of 2,000,000 = 120 %
  await addBudget(request, headers, LAST_MONTH, category('Ăn uống'), 1_200_000); // this month has one already: kept as it is
  await addBudget(request, headers, LAST_MONTH, category('Giải trí'), 400_000);
  await addBudget(request, headers, LAST_MONTH, category('Hoá đơn'), 800_000);

  await logIn(page, email);
  await page.getByRole('link', { name: 'Ngân sách', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ngân sách' })).toBeVisible();

  const food = page.getByRole('article', { name: 'Ăn uống' });
  await expect(food).toContainText('Trong hạn mức');
  await expect(food).toContainText(/Đã chi 500\.000\s₫ \/ 1\.000\.000\s₫ \(50%\)/);
  await expect(food.getByRole('progressbar', { name: 'Ăn uống' })).toHaveCSS('accent-color', 'rgb(78, 61, 165)'); // the accent, below 80 %
  const transport = page.getByRole('article', { name: 'Đi lại' });
  await expect(transport).toContainText('Sắp hết');
  await expect(transport).toContainText('(90%)');
  await expect(transport.getByRole('progressbar')).toHaveCSS('accent-color', 'rgb(186, 105, 0)'); // amber (warn): the bar's amber, warnBar #ba6900, not the text amber #9f5c0c
  const overall = page.getByRole('article', { name: 'Tổng chi tiêu' });
  await expect(overall).toContainText('Vượt ngân sách');
  await expect(overall).toContainText(/Vượt 400\.000\s₫/);
  await expect(overall.getByRole('progressbar')).toHaveCSS('accent-color', 'rgb(190, 47, 44)'); // red (danger)

  const copied = page.waitForResponse((res) => res.url().endsWith('/api/budgets/copy'));
  await page.getByRole('button', { name: 'Chép từ tháng trước' }).click();
  const res = await copied;
  expect(res.status()).toBe(201);
  expect(await res.json()).toEqual({ created: 2 });
  await expect(page.getByText('Đã chép ngân sách: 2')).toBeVisible();
  await expect(page.getByRole('article', { name: 'Giải trí' })).toContainText(/\/ 400\.000\s₫/);
  await expect(page.getByRole('article', { name: 'Hoá đơn' })).toContainText(/\/ 800\.000\s₫/);
  await expect(food).toContainText(/\/ 1\.000\.000\s₫/); // not overwritten by last month's 1,200,000
  await expect(page.getByRole('article')).toHaveCount(5);
  await page.screenshot({ path: testInfo.outputPath('budgets.png'), fullPage: true, animations: 'disabled' });
});

// Each figure amount is one line box: getClientRects() of an inline span gives one rectangle per line.
const amountLines = (page: Page, card: string) =>
  page
    .getByRole('article', { name: card, exact: true })
    .locator('p > span')
    .evaluate((span) => span.getClientRects().length);

test('TC-NF-16 at 375 px a 10-digit amount stays on one line in every figure card, in vi and en (BUG-021)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  await addTransaction(request, headers, { type: 'expense', amount: 1_234_567_890, walletId, categoryId: category('Mua sắm'), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addBudget(request, headers, THIS_MONTH, null, 1_000_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await logIn(page, email);

  await expect(page.getByRole('article', { name: 'Chênh lệch (thu − chi)' })).toContainText(/−1\.234\.567\.890\s₫/);
  for (const card of ['Thu nhập', 'Chi tiêu', 'Chênh lệch (thu − chi)', 'Ngân sách còn lại']) expect(await amountLines(page, card), card).toBe(1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: testInfo.outputPath(`dashboard-375-${scheme}-vi.png`), fullPage: true, animations: 'disabled' });
  }

  expect((await request.patch('/api/users/me', { headers, data: { language: 'en' } })).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('article', { name: 'Net (income − expenses)' })).toContainText('−₫1,234,567,890');
  for (const card of ['Income', 'Expenses', 'Net (income − expenses)', 'Budget left']) expect(await amountLines(page, card), card).toBe(1);
  await expect.poll(() => page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), { message: 'no sideways scroll' }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('dashboard-375-light-en.png'), fullPage: true, animations: 'disabled' });
});

test('TC-NF-18 at 360 and 390 px a 14-digit total balance reads in full on one line, in vi and en (BUG-018)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const MAX = 10_000_000_000_000; // every value at the 10^13 ₫ ceiling, but their sum is 14 digits long
  const card = await request.post('/api/wallets', { headers, data: { name: 'Thẻ', type: 'credit', initialBalance: -MAX } });
  expect(card.status()).toBe(201);
  const at = `${THIS_MONTH}-01T10:00:00+07:00`;
  await addTransaction(request, headers, { type: 'income', amount: MAX, walletId, categoryId: category('Lương'), occurredAt: at, note: 'e2e' });
  for (let i = 0; i < 3; i++) await addTransaction(request, headers, { type: 'expense', amount: MAX, walletId, categoryId: category('Mua sắm'), occurredAt: at, note: 'e2e' });

  // The total is never cut off by the card, and each half of the month line stays on one line.
  const balanceFits = async (title: string, total: RegExp, monthStart: string, outWord: string) => {
    const region = page.getByRole('region', { name: title });
    const figure = region.getByText(total);
    await expect(figure).toBeVisible();
    expect(await figure.evaluate((p) => p.scrollWidth <= p.clientWidth), `${title} total fits`).toBe(true);
    for (const half of [region.getByText(new RegExp(`^${monthStart}`)), region.getByText(new RegExp(`${outWord}$`))]) {
      expect(await half.evaluate((span) => span.getClientRects().length), `${title} month line`).toBe(1);
    }
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await logIn(page, email);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await balanceFits('Tổng số dư', /^−30\.000\.000\.000\.000\s₫$/, 'Tháng này', 'chi');
    await page.screenshot({ path: testInfo.outputPath(`balance-${width}-vi.png`), animations: 'disabled' });
  }

  expect((await request.patch('/api/users/me', { headers, data: { language: 'en' } })).status()).toBe(200);
  await page.reload();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await balanceFits('Total balance', /^−₫30,000,000,000,000$/, 'This month', 'out');
    await page.screenshot({ path: testInfo.outputPath(`balance-${width}-en.png`), animations: 'disabled' });
  }
});

test('TC-NF-17 Tab goes from the spending/income switch straight to "See all": the chart adds no unnamed stops (BUG-023)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  await addTransaction(request, headers, { type: 'expense', amount: 450_000, walletId, categoryId: category('Ăn uống'), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addTransaction(request, headers, { type: 'expense', amount: 300_000, walletId, categoryId: category('Đi lại'), occurredAt: `${LAST_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addBudget(request, headers, THIS_MONTH, category('Ăn uống'), 500_000); // 90 %: the dashboard warns (BUG-020)
  await page.setViewportSize({ width: 1280, height: 800 });
  await logIn(page, email);

  const compare = page.getByRole('figure', { name: 'Chi tiêu tháng này' });
  await expect(compare.locator('.recharts-bar-rectangle').first()).toBeVisible();
  await compare.getByRole('button', { name: 'Thu nhập' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Xem tất cả' })).toBeFocused();
  await expect(page.getByRole('status', { name: 'Ngân sách cần chú ý' })).toContainText(/Ăn uống: Sắp hết · Đã chi 450\.000\s₫ \/ 500\.000\s₫ \(90%\)/);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: testInfo.outputPath(`dashboard-1280-${scheme}.png`), fullPage: true, animations: 'disabled' });
  }
});
