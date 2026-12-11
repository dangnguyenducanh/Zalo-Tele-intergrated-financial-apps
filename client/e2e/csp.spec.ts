import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { addTransaction, confirmSignup, createAccount, E2E_ADMIN, logIn, PASSWORD } from './helpers';

// TC-NF-30 (T110, docs/04 §4.10): the built app, served with the page headers of vercel.json, works on every screen
// without one Content-Security-Policy violation. The dev server injects inline scripts the production build has not,
// so this spec builds client/dist into a temporary folder and serves it with `vite preview` on port VITE_PORT + 5,
// proxying /api to the E2E server like Vercel's rewrite does.
const CLIENT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.VITE_PORT ?? 5300) + 5;
const API = `http://localhost:${process.env.PORT ?? '4100'}`;

test.use({ baseURL: `http://localhost:${PORT}`, locale: 'vi-VN', colorScheme: 'light' });
test.describe.configure({ mode: 'serial' }); // one build and one server for both tests

let outDir = '';
let server: PreviewServer | undefined;
let pageHeaders: Record<string, string> = {};

test.beforeAll(async () => {
  const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
  const rule = vercel.headers.find((r) => new RegExp(`^${r.source}$`).test('/'))!; // the rule for the pages
  pageHeaders = Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
  outDir = await mkdtemp(join(tmpdir(), 'csp-dist-'));
  await build({ root: CLIENT, configFile: join(CLIENT, 'vite.config.ts'), logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  server = await preview({
    root: CLIENT,
    configFile: false,
    logLevel: 'warn',
    build: { outDir },
    preview: { port: PORT, strictPort: true, headers: pageHeaders, proxy: { '/api': API } },
  });
});

test.afterAll(async () => {
  await server?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

// Every violation the page reports, from the DOM event and from the console (where Chromium also logs it).
function watchViolations(page: Page) {
  const violations: string[] = [];
  void page.exposeFunction('reportCspViolation', (text: string) => violations.push(text));
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { reportCspViolation: (text: string) => void }).reportCspViolation(`${event.violatedDirective} blocked ${event.blockedURI} at ${location.pathname}`);
    });
  });
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(`console: ${message.text().slice(0, 160)}`);
  });
  return violations;
}

// Opens a screen of the app shell and waits for its title.
async function open(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.headers()['content-security-policy'], `${path} is served with the CSP`).toBe(pageHeaders['Content-Security-Policy']);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

const APP_SCREENS = ['/', '/transactions', '/month', '/wallets', '/settings']; // Settings holds the chat links (Kết nối chat) too

test('TC-NF-30 sign-up, login, every user screen, a receipt upload and the claim-link page, light and dark, vi and en: no CSP violation', async ({ page, request }, testInfo) => {
  const violations = watchViolations(page);

  // Sign-up through the form (the code page included), then log out and back in through /login.
  await open(page, '/register');
  const email = `csp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await page.getByRole('textbox', { name: 'Họ tên' }).fill('Lan');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByLabel(/^Nhập lại mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng ký' }).click();
  await confirmSignup(page, email);
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();

  const account = await createAccount(request); // a second account with a transaction, for the lists
  await addTransaction(request, account, 45_000, 'Ăn uống', 'phở');
  await page.context().clearCookies();
  await logIn(page, account.email);

  // A receipt photo through the composer's camera button: decoded, shrunk on a canvas and posted. The E2E server has no
  // receipt reader (503 AGENT_UNAVAILABLE), so the composer ends on its error message; the browser side has run in full.
  const photo = await readFile(new URL('../../server/test/fixtures/receipts/mcocr_public_145014cftxo.jpg', import.meta.url));
  const chooser = page.waitForEvent('filechooser');
  const answered = page.waitForResponse('**/api/receipts');
  await page.getByRole('button', { name: 'Ảnh hoá đơn' }).click();
  await (await chooser).setFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: photo });
  await answered;
  await expect(page.getByText('Đang đọc hoá đơn', { exact: false })).toHaveCount(0);

  for (const path of APP_SCREENS) await open(page, path);
  await page.goto(`/link?t=${'A'.repeat(32)}`); // a claim link whose token is unknown
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();

  // Dark theme and English, picked in Settings, then every screen again.
  await open(page, '/settings');
  const look = page.getByRole('region', { name: 'Giao diện' });
  await look.getByRole('group', { name: 'Màu nền' }).getByRole('button', { name: 'Tối' }).click();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await look.getByRole('group', { name: 'Ngôn ngữ' }).getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  for (const path of APP_SCREENS) await open(page, path);
  await page.screenshot({ path: testInfo.outputPath('csp-dark-en.png'), animations: 'disabled' });

  expect(violations).toEqual([]);
});

test('TC-NF-30 the admin screens (traces, errors, health, users, categories, prompts, skills): no CSP violation', async ({ page }) => {
  const violations = watchViolations(page);
  await open(page, '/login');
  await logIn(page, E2E_ADMIN.email);
  for (const path of ['/admin/users', '/admin/categories', '/admin/traces', '/admin/errors', '/admin/health', '/admin/prompts', '/admin/skills']) await open(page, path);
  expect(violations).toEqual([]);
});
