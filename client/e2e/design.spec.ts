import { expect, test, type Page } from '@playwright/test';
import { addTransaction, createAccount, logIn } from './helpers';

// The design system in a real browser (docs/05 §5.3, the "Highlighter ledger" redesign): its three fonts are served by
// the app itself, never by a font CDN, and each draws Vietnamese text with its own Vietnamese subset, not a system
// fallback; the page and ink colours, no gradients, and money out in red, money in in green.
test.use({ locale: 'vi-VN', colorScheme: 'light' });

const FACES = [
  ['600 40px "Bricolage Grotesque Variable"', 'display'],
  ['400 16px "Hanken Grotesk"', 'text'],
  ['500 16px "JetBrains Mono"', 'figures'],
] as const;

async function vietnameseFaces(page: Page, font: string) {
  return page.evaluate(
    async (spec) => (await document.fonts.load(spec, 'Sổ chi tiêu ữ')).map((face) => ({ status: face.status, range: face.unicodeRange })),
    font,
  );
}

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
  expect(await heading.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Bricolage Grotesque Variable"/);
  expect(await page.locator('body').evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Hanken Grotesk"/);

  for (const [font, use] of FACES) {
    const faces = await vietnameseFaces(page, font);
    expect(faces.length, `${use} font`).toBeGreaterThan(0);
    expect(faces.every((face) => face.status === 'loaded'), `${use} font loaded`).toBe(true);
    expect(faces.some((face) => /U\+1EA0-1EF9/i.test(face.range)), `${use} font has the Vietnamese subset (ạ…ỹ)`).toBe(true);
  }

  expect(external, 'requests to other hosts').toEqual([]);
});

test('TC-NF-13 the design tokens: page #f7f7f7, ink #0d2a1c, no gradients, money in mono with out in red and in in green', async ({ page, request }) => {
  const account = await createAccount(request);
  await addTransaction(request, account, 45_000, 'Ăn uống', 'phở');
  await addTransaction(request, account, 15_000_000, 'Lương', 'lương', 'income');
  await logIn(page, account.email);
  await page.goto('/transactions');
  await expect(page.getByRole('heading', { level: 1, name: 'Giao dịch' })).toBeVisible();

  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(247, 247, 247)'); // #f7f7f7
  await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('color', 'rgb(13, 42, 28)'); // ink #0d2a1c
  const list = page.getByRole('region', { name: 'Danh sách giao dịch' });
  const out = list.getByText(/^−45\.000\s₫$/);
  const income = list.getByText(/^\+15\.000\.000\s₫$/);
  await expect(out).toHaveCSS('color', 'rgb(196, 41, 31)'); // spend #c4291f
  await expect(income).toHaveCSS('color', 'rgb(15, 125, 69)'); // income #0f7d45
  expect(await out.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"JetBrains Mono"/);

  // Flat colours only: no element of the shell or the page paints a gradient.
  const gradients = await page.evaluate(() =>
    [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).backgroundImage.includes('gradient')).map((el) => el.outerHTML.slice(0, 80)),
  );
  expect(gradients).toEqual([]);
});
