import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { accountButton, registerByApi } from './helpers';

// Hôm nay, Tháng and the limits by category in a real browser against the real API and statistics (in-memory MongoDB, see
// playwright.config.ts). Every account is new; its money is added through the API, then read on screen.

const PASSWORD = 'secret123';
// Vietnamese UI; the colours below are the light theme's; reduced motion = no entrance animations.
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
  await expect(accountButton(page)).toBeVisible();
}

const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng chính' });
// One of Tháng's three figures (Thu, Chi, Còn lại / Income, Expenses, Left): the <dd> after its <dt>.
const figure = (page: Page, term: string) => page.getByRole('term').filter({ hasText: new RegExp(`^${term}$`) }).locator('+ dd');
// A row of "Hạn mức theo danh mục" by its category.
const budgetRow = (page: Page, name: string) => page.getByRole('table', { name: 'Hạn mức theo danh mục' }).getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
// How many lines a figure takes: the line boxes of its own text (the digits; a raised "₫" in its own span is left out).
const lines = (locator: Locator) =>
  locator.evaluate((el) => {
    const tops = [...el.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())
      .flatMap((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].map((rect) => Math.round(rect.top));
      });
    return new Set(tops).size;
  });

test('TC-F6-04 Hôm nay and Tháng, with text summaries, update after a quick add and a month switch', async ({ page, request }, testInfo) => {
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

  await logIn(page, email); // lands on Hôm nay
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  const hero = page.getByRole('region', { name: 'Còn được tiêu' }); // the month's limit minus its spending
  await expect(hero).toContainText(/400\.000\s?₫/);
  await expect(hero).toContainText(/Đã chi 600\.000\s₫ \/ 1\.000\.000\s₫/);
  await expect(page.getByRole('region', { name: 'Trong ví' })).toContainText(/14\.100\.000\s₫/); // the side column on a desktop: every month's money
  await page.screenshot({ path: testInfo.outputPath('today.png'), fullPage: true, animations: 'disabled' });

  // A quick add on Hôm nay refreshes the figures by itself (RTK Query tags).
  const box = page.getByRole('textbox', { name: 'Ghi một khoản' });
  await box.fill('cafe 50k');
  await expect(page.getByRole('list', { name: 'Xem trước' })).toContainText('Tiền mặt');
  await box.press('Enter');
  await expect(hero).toContainText(/350\.000\s?₫/);
  await expect(page.getByRole('list', { name: 'Hôm nay' })).toContainText('cafe');

  // Tháng: the month in a sentence, its three figures and the chart's text summary (TC-F14-03).
  await nav(page).getByRole('link', { name: 'Tháng' }).click();
  await expect(page.getByText(/^Đến hôm nay bạn đã chi 650\.000\s₫, nhiều hơn cùng kỳ tháng trước 350\.000\s₫/)).toBeVisible();
  await expect(figure(page, 'Thu')).toHaveText(/^\+15\.000\.000\s₫$/);
  await expect(figure(page, 'Chi')).toHaveText(/^−650\.000\s₫$/);
  await expect(figure(page, 'Còn lại')).toHaveText(/^14\.350\.000\s₫$/);
  await expect(page.getByRole('figure', { name: /^Chi tiêu cộng dồn tháng/ })).toHaveAccessibleName(/650\.000\s₫ đến ngày \d+; cùng kỳ tháng trước 300\.000\s₫\. Hạn mức cả tháng 1\.000\.000\s₫\./);
  await expect(budgetRow(page, 'Cả tháng')).toContainText(/còn 350\.000\s₫/);
  await page.screenshot({ path: testInfo.outputPath('month.png'), fullPage: true, animations: 'disabled' });

  await page.getByRole('button', { name: 'Tháng trước' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`^Tháng ${Number(LAST_MONTH.slice(5))}, `) })).toBeVisible();
  await expect(figure(page, 'Chi')).toHaveText(/^−300\.000\s₫$/);
  await expect(figure(page, 'Thu')).toHaveText(/^\+?0\s₫$/);
  await expect(page.getByText(/bạn đã chi 300\.000\s₫, nhiều hơn tháng trước 300\.000\s₫\./)).toBeVisible(); // the month before has nothing
  await expect(budgetRow(page, 'Cả tháng')).toContainText('chưa đặt');
  await expect(budgetRow(page, 'Mua sắm')).toContainText('300.000');

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(nav(page)).toBeVisible(); // the phone's bottom tabs
  // Polled: the chart redraws at the new width on its next ResizeObserver callback, not at once.
  await expect.poll(() => page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), { message: 'no sideways scroll on a phone' }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('month-phone.png'), fullPage: true, animations: 'disabled' });
});

// BUG-046: the numbers change behind the page's back (a draft confirmed in a chat, a transaction from another device),
// which no web mutation covers. Written here through the API while Hôm nay is in the cache.
test('TC-F6-09 Hôm nay equals the API after data changed outside the page, on coming back and on tab focus (BUG-046)', async ({ page, request }) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const spend = (amount: number) =>
    addTransaction(request, headers, { type: 'expense', amount, walletId, categoryId: category('Ăn uống'), occurredAt: `${TODAY}T10:00:00+07:00`, note: 'e2e' });
  const apiExpense = async () => ((await (await request.get(`/api/stats/summary?month=${THIS_MONTH}`, { headers })).json()) as { expense: number }).expense;
  const spent = page.getByRole('region', { name: 'Đã chi tháng này' }); // the hero without a limit
  const money = (amount: number) => new RegExp(`${amount.toLocaleString('vi-VN')}\\s?₫`); // 45.000 ₫

  await spend(45_000);
  await logIn(page, email); // lands on Hôm nay and caches its queries
  await expect(spent).toContainText(money(45_000));

  await nav(page).getByRole('link', { name: 'Giao dịch', exact: true }).click(); // away, no reload, well inside the 60 s of the cache
  await expect(page.getByRole('heading', { level: 1, name: 'Giao dịch' })).toBeVisible();
  await spend(55_000);
  expect(await apiExpense()).toBe(100_000);
  await nav(page).getByRole('link', { name: 'Hôm nay', exact: true }).click();
  await expect(spent).toContainText(money(100_000)); // equals the API, not the 45.000 ₫ in the cache
  await expect(page.getByRole('list', { name: 'Hôm nay' }).getByRole('listitem')).toHaveCount(2);

  // On the page already, another device adds one more and this tab comes back to the front.
  await spend(20_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(spent).toContainText(money(120_000));
  expect(await apiExpense()).toBe(120_000);
});

test('TC-F5-04 the limits by category say "còn", "sắp hết" and "Vượt" in words (over in red); "Chép hạn mức tháng …" copies with 201', async ({ page, request }, testInfo) => {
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
  await page.goto('/budgets'); // the old address opens Tháng
  await expect(page).toHaveURL(/\/month$/);
  await expect(page.getByRole('heading', { level: 1, name: /^Tháng \d+, \d{4}$/ })).toBeVisible();

  const food = budgetRow(page, 'Ăn uống');
  await expect(food).toContainText(/còn 500\.000\s₫$/);
  await expect(food.getByRole('button', { name: '1.000.000, sửa hạn mức Ăn uống' })).toBeVisible();
  const transport = budgetRow(page, 'Đi lại');
  await expect(transport).toContainText(/còn 100\.000\s₫ · sắp hết/);
  const overall = budgetRow(page, 'Cả tháng');
  await expect(overall).toContainText(/Vượt 400\.000\s₫/);
  await expect(overall.getByText(/^Vượt/)).toHaveCSS('color', 'rgb(180, 35, 24)'); // error red, with the word and an icon
  await expect(food.getByText(/^còn/)).not.toHaveCSS('color', 'rgb(180, 35, 24)');

  const copied = page.waitForResponse((res) => res.url().endsWith('/api/budgets/copy'));
  await page.getByRole('button', { name: new RegExp(`^Chép hạn mức tháng ${Number(LAST_MONTH.slice(5))}$`) }).click();
  const res = await copied;
  expect(res.status()).toBe(201);
  expect(await res.json()).toEqual({ created: 2 });
  await expect(page.getByText('Đã chép hạn mức: 2')).toBeVisible();
  await expect(budgetRow(page, 'Giải trí').getByRole('button', { name: /^400\.000, sửa hạn mức/ })).toBeVisible();
  await expect(budgetRow(page, 'Hoá đơn').getByRole('button', { name: /^800\.000, sửa hạn mức/ })).toBeVisible();
  await expect(food.getByRole('button', { name: /^1\.000\.000, sửa hạn mức/ })).toBeVisible(); // not overwritten by last month's 1,200,000
  // The header, Cả tháng, then every category with a limit or spending: Ăn uống, Đi lại, Mua sắm, Giải trí, Hoá đơn.
  await expect(page.getByRole('table', { name: 'Hạn mức theo danh mục' }).getByRole('row')).toHaveCount(7);
  await page.screenshot({ path: testInfo.outputPath('month-budgets.png'), fullPage: true, animations: 'disabled' });
});

test('TC-NF-16 at 375 px a 10-digit amount stays on one line on Hôm nay and in every figure of Tháng, in vi and en (BUG-021)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  await addTransaction(request, headers, { type: 'expense', amount: 1_234_567_890, walletId, categoryId: category('Mua sắm'), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addBudget(request, headers, THIS_MONTH, null, 1_000_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await logIn(page, email);

  const fits = async (label: string, locator: Locator) => {
    expect(await lines(locator), `${label} on one line`).toBe(1);
    const box = (await locator.boundingBox())!;
    expect(box.x + box.width, `${label} inside the screen`).toBeLessThanOrEqual(375);
  };
  const over = page.getByRole('region', { name: 'Đã vượt hạn mức' });
  await expect(over).toContainText(/1\.233\.567\.890\s?₫/);
  await fits('the hero figure', over.getByText(/^1\.233\.567\.890\s?₫$/));
  await page.goto('/month');
  await expect(figure(page, 'Còn lại')).toHaveText(/^-1\.234\.567\.890\s₫$/);
  for (const term of ['Thu', 'Chi', 'Còn lại']) await fits(term, figure(page, term));
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: testInfo.outputPath(`month-375-${scheme}-vi.png`), fullPage: true, animations: 'disabled' });
  }

  expect((await request.patch('/api/users/me', { headers, data: { language: 'en' } })).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('term').filter({ hasText: /^Left$/ }).locator('+ dd')).toHaveText('-₫1,234,567,890');
  for (const term of ['Income', 'Spent', 'Left']) await fits(term, figure(page, term));
  await expect.poll(() => page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), { message: 'no sideways scroll' }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('month-375-light-en.png'), fullPage: true, animations: 'disabled' });
});

test('TC-NF-18 at 360 and 390 px a 14-digit total balance reads in full on one line, in vi and en (BUG-018)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  const MAX = 10_000_000_000_000; // every value at the 10^13 ₫ ceiling, but their sum is 14 digits long
  const card = await request.post('/api/wallets', { headers, data: { name: 'Thẻ', type: 'credit', initialBalance: -MAX } });
  expect(card.status()).toBe(201);
  const at = `${THIS_MONTH}-01T10:00:00+07:00`;
  await addTransaction(request, headers, { type: 'income', amount: MAX, walletId, categoryId: category('Lương'), occurredAt: at, note: 'e2e' });
  for (let i = 0; i < 3; i++) await addTransaction(request, headers, { type: 'expense', amount: MAX, walletId, categoryId: category('Mua sắm'), occurredAt: at, note: 'e2e' });

  // The wallets page's total is never cut off and never wraps, and the line under it stays inside the screen.
  const balanceFits = async (width: number, total: RegExp, debtNote: RegExp) => {
    const figureText = page.getByText(total);
    await expect(figureText).toBeVisible();
    expect(await figureText.evaluate((p) => p.scrollWidth <= p.clientWidth), `total fits at ${width} px`).toBe(true);
    expect(await lines(figureText), `total on one line at ${width} px`).toBe(1);
    const box = (await figureText.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const note = page.getByText(debtNote);
    expect((await note.boundingBox())!.x + (await note.boundingBox())!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await logIn(page, email);
  await page.goto('/wallets');
  await expect(page.getByText('Tổng trong 2 ví')).toBeVisible();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await balanceFits(width, /^-30\.000\.000\.000\.000\s?₫$/, /^Đã trừ 10\.000\.000\.000\.000\s₫ dư nợ/);
    await page.screenshot({ path: testInfo.outputPath(`balance-${width}-vi.png`), animations: 'disabled' });
  }

  expect((await request.patch('/api/users/me', { headers, data: { language: 'en' } })).status()).toBe(200);
  await page.reload();
  await expect(page.getByText('Total in 2 wallets')).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await balanceFits(width, /^-\s?₫?30,000,000,000,000\s?₫?$/, /^After ₫10,000,000,000,000 of credit card debt/);
    await page.screenshot({ path: testInfo.outputPath(`balance-${width}-en.png`), animations: 'disabled' });
  }
});

test('TC-NF-17 Tab goes from "Thêm hạn mức" straight to the limits table: the chart adds no unnamed stops (BUG-023); Hôm nay shows the category limits too (BUG-020)', async ({ page, request }, testInfo) => {
  const { email, headers, walletId, category } = await createAccount(request);
  await addTransaction(request, headers, { type: 'expense', amount: 450_000, walletId, categoryId: category('Ăn uống'), occurredAt: `${THIS_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addTransaction(request, headers, { type: 'expense', amount: 300_000, walletId, categoryId: category('Đi lại'), occurredAt: `${LAST_MONTH}-01T10:00:00+07:00`, note: 'e2e' });
  await addBudget(request, headers, THIS_MONTH, category('Ăn uống'), 500_000); // 90 %: Hôm nay shows it beside the page (BUG-020)
  await page.setViewportSize({ width: 1280, height: 800 });
  await logIn(page, email);

  const side = page.getByRole('region', { name: new RegExp(`^Tháng ${Number(THIS_MONTH.slice(5))}$`) });
  await expect(side.getByRole('listitem')).toHaveText([/^Ăn uống\s*còn 50\.000\s₫$/]);
  await page.screenshot({ path: testInfo.outputPath('today-1280.png'), fullPage: true, animations: 'disabled' });

  await side.getByRole('link', { name: 'Xem cả tháng' }).click();
  await expect(page.getByRole('figure', { name: /^Chi tiêu cộng dồn tháng/ })).toBeVisible();
  await page.getByRole('button', { name: 'Thêm hạn mức' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Đặt hạn mức Cả tháng' })).toBeFocused();
  await expect(budgetRow(page, 'Ăn uống')).toContainText(/còn 50\.000\s₫ · sắp hết/);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: testInfo.outputPath(`month-1280-${scheme}.png`), fullPage: true, animations: 'disabled' });
  }
});
