import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createAccount, logIn, noHorizontalScroll } from './helpers';

// The design system's fonts in a real browser (docs/05 §5.3): served by the app itself, never by a font CDN,
// and the face that draws Vietnamese text is the web font's own Vietnamese subset, not a system fallback.
test.use({ locale: 'vi-VN' });

test('TC-NF-13 the UI fonts are self-hosted and draw Vietnamese text', async ({ page, baseURL }) => {
  const appHost = new URL(baseURL!).host;
  const external: string[] = [];
  page.on('request', (request) => {
    const { host, protocol } = new URL(request.url());
    if (protocol.startsWith('http') && host !== appHost) external.push(request.url());
  });

  await page.goto('/login');
  const heading = page.getByRole('heading', { level: 1, name: 'Đăng nhập' });
  await expect(heading).toBeVisible();
  expect(await heading.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Be Vietnam Pro"/);

  const faces = await page.evaluate(async () =>
    (await document.fonts.load('500 32px "Be Vietnam Pro"', 'Finance Copilot ữ')).map((face) => ({ status: face.status, range: face.unicodeRange })),
  );
  expect(faces.length).toBeGreaterThan(0);
  expect(faces.every((face) => face.status === 'loaded')).toBe(true);
  expect(faces.some((face) => /U\+1EA0-1EF9/i.test(face.range))).toBe(true); // the Vietnamese subset (ạ…ỹ)

  expect(external, 'requests to other hosts').toEqual([]);
});

// ---- F19 Calm notebook foundation (docs/02 §2.16, docs/07 §7.14) -----------------------------------------------------------------

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};
const DESKTOP = { width: 1280, height: 800 };

// axe's WCAG 2.1 A/AA rules (label-in-name included) on the page as it is, with the draft badge on screen.
async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

// Telegram's webhook secret and a private-chat update, as bot.spec.ts sends them: the way a draft reaches a user in real life.
const TELEGRAM_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET ?? 'test-telegram-secret';
async function oneDraft(page: Page, headers: Record<string, string>) {
  const request = page.request;
  const code = ((await (await request.post('/api/chat-links/code', { headers })).json()) as { code: string }).code;
  const chatId = Math.floor(Math.random() * 1e9);
  const person = { id: chatId, first_name: 'Anh', last_name: 'Nguyen' };
  const update = (id: number, text: string) => ({ update_id: id, message: { message_id: id, from: { ...person, is_bot: false }, chat: { ...person, type: 'private' }, date: 1763620200, text } });
  const webhook = { headers: { 'X-Telegram-Bot-Api-Secret-Token': TELEGRAM_SECRET } };
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: update(1, `/start ${code}`) })).status()).toBe(200);
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: update(2, 'phở 45k') })).status()).toBe(200);
  await expect.poll(async () => ((await (await request.get('/api/transactions?status=draft', { headers })).json()) as { total: number }).total).toBe(1);
}

test('TC-F19-15 the web app is Finance Copilot in the page title, the sidebar and the sign-in page, in Vietnamese and English', async ({ page, request }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/login');
  await expect(page).toHaveTitle('Đăng nhập · Finance Copilot');
  await expect(page.getByRole('banner').getByText('Finance Copilot')).toBeVisible();
  await expect(page.getByRole('complementary')).toContainText('Finance Copilot'); // the showcase beside the form
  await page.getByRole('button', { name: /^EN/ }).click();
  await expect(page).toHaveTitle('Log in · Finance Copilot');
  await expect(page.getByRole('banner').getByText('Finance Copilot')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Sổ chi tiêu');
  await page.getByRole('button', { name: /^VI/ }).click(); // back to Vietnamese: logIn() fills the Vietnamese form

  const account = await createAccount(request);
  await logIn(page, account.email);
  await expect(page).toHaveTitle(/ · Finance Copilot$/);
  const drawer = page.locator('.MuiDrawer-root');
  await expect(drawer.getByText('Finance Copilot')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Hỏi Copilot' })).toBeVisible();
  await page.getByRole('button', { name: /Đổi ngôn ngữ sang English/ }).click();
  await expect(drawer.getByText('Finance Copilot')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Ask Copilot' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Sổ chi tiêu');
});

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', { width: 390, height: 844 }]] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`TC-F19-16 no gradient and no backdrop filter anywhere on the page, at ${name} width in ${scheme}`, async ({ page, request }) => {
      const account = await createAccount(request);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await logIn(page, account.email);
      for (const path of ['/', '/transactions', '/budgets', '/wallets', '/settings']) {
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        const offenders = await page.evaluate(() =>
          [...document.querySelectorAll('body, body *')].flatMap((el) => {
            const style = getComputedStyle(el);
            const backdrop = style.backdropFilter || style.getPropertyValue('-webkit-backdrop-filter');
            const found = [style.backgroundImage.includes('gradient') && 'gradient', backdrop && backdrop !== 'none' && 'backdrop-filter'].filter(Boolean);
            return found.length ? [`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${found.join(' ')}`] : [];
          }),
        );
        expect(offenders, `${path} has ${offenders.length} styled elements`).toEqual([]);
      }
    });
  }
}

// The names of the tabs that do not fit their cell: a label is one line with an ellipsis, so one wider than its box is cut ("Transactio…").
const cutLabels = (nav: Locator) =>
  nav.locator('a, button').evaluateAll((tabs) =>
    tabs.flatMap((tab) => [...tab.querySelectorAll('span')].filter((span) => span.textContent && !span.getAttribute('aria-hidden') && span.scrollWidth > span.clientWidth).map((span) => span.textContent)),
  );

for (const width of [360, 375, 390]) {
  test(`TC-F19-17 the bottom nav at ${width} px: five tabs in one row inside the screen, the draft count on Hộp thư, no sideways scroll`, async ({ page, request }) => {
    const account = await createAccount(request);
    await page.setViewportSize({ width, height: 800 });
    await logIn(page, account.email);
    await oneDraft(page, account.headers);
    await page.goto('/budgets');
    const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
    const tabs = [nav.getByRole('link', { name: 'Tổng quan' }), nav.getByRole('link', { name: 'Giao dịch' }), nav.getByRole('link', { name: /^Hộp thư/ }), nav.getByRole('link', { name: 'Ngân sách' }), nav.getByRole('button', { name: 'Thêm' })];
    const boxes = [];
    for (const tab of tabs) {
      await expect(tab).toBeVisible();
      boxes.push((await tab.boundingBox())!);
    }
    expect(new Set(boxes.map((box) => Math.round(box.y))).size, 'one row').toBe(1);
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    const inbox = nav.getByRole('link', { name: 'Hộp thư, 1 bản nháp đang chờ' });
    await expect(inbox).toBeVisible();
    await expect(inbox.getByText('1', { exact: true })).toBeVisible();
    await expect(tabs[3]!).toHaveAttribute('aria-current', 'page');
    await expect(nav).toHaveCSS('height', '68px');
    expect(await cutLabels(nav), 'tab names cut at the cell').toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await seriousViolations(page), 'axe with the draft badge on the bottom nav').toEqual([]);
  });
}

// English names are longer ("Transactions" is 74 px of the 70 a cell has at 360 px), so the phone tab says "Activity" (nav.transactionsShort).
test('TC-F19-17 in English the five tab names fit their cells at 360, 375 and 390 px, and the page still has its full name', async ({ page, request }) => {
  const account = await createAccount(request);
  await page.setViewportSize({ width: 360, height: 800 });
  await logIn(page, account.email);
  await oneDraft(page, account.headers);
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Thêm', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^EN – / }).click();
  await page.keyboard.press('Escape');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible();
  for (const name of ['Dashboard', 'Activity', 'Budgets']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Inbox, 1 draft waiting' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Activity' })).toHaveAttribute('aria-current', 'page');
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await cutLabels(nav), `tab names cut at ${width} px`).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
  }
});

test('TC-F19-18 the current page in the drawer is an accentSoft item with accent text, 36 px high, marked for assistive technology', async ({ page, request }) => {
  const account = await createAccount(request);
  await page.setViewportSize(DESKTOP);
  await logIn(page, account.email);
  await oneDraft(page, account.headers);
  await page.goto('/transactions');
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  const current = nav.getByRole('link', { name: 'Giao dịch' });
  await expect(current).toHaveAttribute('aria-current', 'page');
  await expect(current).toHaveCSS('background-color', rgb('#eaebff'));
  await expect(current).toHaveCSS('color', rgb('#4e3da5'));
  await expect(current).toHaveCSS('height', '36px');
  await expect(current.getByText('Giao dịch')).toHaveCSS('font-weight', '600'); // semibold, not colour alone
  const other = nav.getByRole('link', { name: 'Ngân sách' });
  await expect(other).not.toHaveAttribute('aria-current', 'page');
  await expect(other).toHaveCSS('color', rgb('#565764'));
  await expect(page.getByRole('banner')).toHaveCSS('height', '64px');
  const inbox = nav.getByRole('link', { name: 'Hộp thư bot, 1 bản nháp đang chờ' });
  await expect(inbox.getByText('1', { exact: true })).toBeVisible(); // the count on the drawer item
  expect(await seriousViolations(page), 'axe with the draft badge in the drawer').toEqual([]);
});

test('TC-F19-19 state changes take 160 ms, and with reduced motion they are instant', async ({ page }) => {
  await page.goto('/login');
  const save = page.getByRole('button', { name: 'Đăng nhập' });
  await expect(save).toBeVisible();
  await expect(save).toHaveCSS('transition-duration', /^0\.16s(, 0\.16s)*$/);
  await expect(save).toHaveCSS('transition-timing-function', /cubic-bezier\(0\.25, 1, 0\.5, 1\)/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(save).toHaveCSS('transition-duration', /^0s(, 0s)*$/);
});

test('TC-F19-20 the dark tokens are applied to the page, the sidebar, the panels and the active item', async ({ page, request }) => {
  const account = await createAccount(request);
  await page.setViewportSize(DESKTOP);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await logIn(page, account.email);
  await page.goto('/wallets');
  await expect(page.locator('body')).toHaveCSS('background-color', rgb('#fbfbfd'));
  await expect(page.locator('.MuiDrawer-paper')).toHaveCSS('background-color', rgb('#f2f2f7'));

  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(page.locator('body')).toHaveCSS('background-color', rgb('#121218'));
  await expect(page.locator('.MuiDrawer-paper')).toHaveCSS('background-color', rgb('#0d0d12'));
  const current = page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Ví' });
  await expect(current).toHaveCSS('background-color', rgb('#27263e'));
  await expect(current).toHaveCSS('color', rgb('#aaa7f4'));
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
});

test('TC-F19-10 the longest amount at 360 px: -10 000 000 000 000 ₫ on a wallet card stays on one line inside the screen, and a 60-letter name does not widen the page', async ({ page, request }) => {
  const longName = 'Nguyen'.repeat(10); // 60 letters, no space to break at
  const account = await createAccount(request, longName);
  expect((await request.post('/api/wallets', { headers: account.headers, data: { name: 'Thẻ VIB', type: 'credit', initialBalance: -(10 ** 13) } })).status()).toBe(201);
  await page.setViewportSize({ width: 360, height: 800 });
  await logIn(page, account.email);
  // The greeting carries the name into the 56 px top bar: it wraps inside it and the page does not scroll sideways.
  const greeting = page.getByRole('heading', { level: 1, name: `Xin chào, ${longName}` });
  await expect(greeting).toBeVisible();
  const bar = await page.getByRole('banner').boundingBox();
  const title = (await greeting.boundingBox())!;
  expect(title.y + title.height).toBeLessThanOrEqual(bar!.y + bar!.height);
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.getByRole('button', { name: 'Thêm' }).click(); // the sheet shows the name again
  const sheet = page.getByRole('dialog', { name: 'Các mục khác' });
  await expect(sheet.getByText(longName, { exact: true })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.keyboard.press('Escape');

  await page.goto('/wallets');
  const balance = page.getByText(/^−10\.000\.000\.000\.000\s₫$/);
  await expect(balance).toBeVisible();
  const fit = await balance.evaluate((span) => {
    const box = span.getBoundingClientRect();
    const around = span.parentElement!.getBoundingClientRect(); // the block that measures the card's width
    return { lines: span.getClientRects().length, right: box.right, left: box.left, scroll: span.parentElement!.scrollWidth <= Math.ceil(around.width), viewport: window.innerWidth };
  });
  expect(fit.lines, 'one line, never broken between digits').toBe(1);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(fit.viewport);
  expect(fit.scroll, 'not wider than its block').toBe(true);
  expect(await noHorizontalScroll(page)).toBe(true);
});
