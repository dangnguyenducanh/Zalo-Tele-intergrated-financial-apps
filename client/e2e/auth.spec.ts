import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { accountButton, addTransaction, assertMailStub, confirmSignup, createAccount as createAccountWithData, logOut, mailedCode, noHorizontalScroll as pageFits, openAccountMenu, registerByApi } from './helpers';

// App shell journeys in a real browser against the real API (in-memory MongoDB, see playwright.config.ts):
// login/register, silent refresh on reload, logout, theme, language and the responsive layout.

const PASSWORD = 'secret123';
test.use({ locale: 'vi-VN' }); // Vietnamese is the default UI language

// Registers a fresh account through the API (its own cookie jar, so the browser stays logged out).
async function createAccount(request: APIRequestContext, name = 'Lan'): Promise<string> {
  return (await registerByApi(request, name)).email;
}

// The profile as the API stores it.
async function profileOf(request: APIRequestContext, email: string) {
  const res = await request.post('/api/auth/login', { data: { email, password: PASSWORD } });
  return (await res.json()).user as { theme: string; language: string };
}

async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^(Mật khẩu|Password)/).fill(PASSWORD);
  await page.getByRole('button', { name: /^(Đăng nhập|Log in)$/ }).click();
  // Wait for the app: the login page has its own theme/language switches, and the profile is applied on login.
  await expect(accountButton(page)).toBeVisible();
}

test('TC-F1-08 register, confirm the emailed code, reload (still logged in), log out (the logged-out page, then /login)', async ({ page, context }) => {
  assertMailStub();
  const email = `an-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Họ tên' }).fill('An');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByLabel(/^Nhập lại mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng ký' }).click();
  await confirmSignup(page, email); // docs/07 §7.10.1: the code from the mail stub, typed on /verify-email

  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^An\s?\S+@\S+\s?, tài khoản$/ })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  // The refresh token is an httpOnly cookie and the access token is never written to storage.
  const refreshCookie = (await context.cookies()).find((cookie) => cookie.name === 'rt');
  expect(refreshCookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/auth' });
  expect(await page.evaluate('JSON.stringify(localStorage) + JSON.stringify(sessionStorage)')).not.toContain('eyJ');

  // The access token lived only in memory; the reload restores the session from the refresh cookie.
  await page.reload();
  await expect(page.getByRole('button', { name: /^An\s?\S+@\S+\s?, tài khoản$/ })).toBeVisible();

  await logOut(page); // the account menu's Đăng xuất lands on the public /logged-out page
  await expect(page.getByRole('heading', { level: 1, name: 'Bạn đã đăng xuất.' })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible(); // "Máy này không còn lưu gì của tài khoản …"

  // The session was revoked on the server, so a protected page now sends the visitor to /login.
  // The catalogue step opens /transactions; that route lands with T08, so "/" stands in for it until then.
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible();
});

// BUG-013: logging out must not send the next person who logs in on this browser to the last user's page and filters.
test('TC-F1-25 after a logout the next user lands on / and sees their own transactions', async ({ page, request }, testInfo) => {
  const lan = await createAccountWithData(request, 'Lan');
  const minh = await createAccountWithData(request, 'Minh');
  await addTransaction(request, minh, 45000, 'Ăn uống', 'phở');
  await logIn(page, lan.email);
  await page.goto(`/transactions?walletId=${lan.walletId}`);
  await logOut(page);
  await page.getByRole('link', { name: 'Dùng tài khoản khác' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Minh logs in on the login page the logged-out page led to.
  await page.getByRole('textbox', { name: 'Email' }).fill(minh.email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Minh\s?\S+@\S+\s?, tài khoản$/ })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.screenshot({ path: testInfo.outputPath('next-user-landing-1280.png'), animations: 'disabled' });
  await page.goto('/transactions');
  await expect(page.getByRole('region', { name: 'Danh sách giao dịch' }).getByRole('button', { name: /^phở/ })).toBeVisible(); // no wallet filter left over
});

test('TC-F12-01 dark theme persists after reload (localStorage) and after login in a new browser (profile)', async ({ page, browser, request }) => {
  const email = await createAccount(request);
  await logIn(page, email);

  // Giao diện › Tối in the account menu.
  await (await openAccountMenu(page)).getByRole('group', { name: 'Giao diện' }).getByRole('button', { name: 'Tối' }).click();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect.poll(async () => (await profileOf(request, email)).theme).toBe('dark');

  await page.reload();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect((await openAccountMenu(page)).getByRole('group', { name: 'Giao diện' }).getByRole('button', { name: 'Tối' })).toHaveAttribute('aria-pressed', 'true');

  // A fresh browser: empty localStorage and a light OS theme, so only the profile can make it dark.
  const fresh = await browser.newContext({ colorScheme: 'light', locale: 'vi-VN' });
  const otherPage = await fresh.newPage();
  await logIn(otherPage, email);
  await expect(otherPage.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  await expect(otherPage.locator('html')).toHaveCSS('color-scheme', 'dark');
  await fresh.close();
});

test('TC-F12-02 switching to English translates the UI and follows the user to a new browser', async ({ page, browser, request }) => {
  const email = await createAccount(request);
  await logIn(page, email);

  // Ngôn ngữ › English in the account menu.
  const menu = await openAccountMenu(page);
  await menu.getByRole('group', { name: 'Ngôn ngữ' }).getByRole('button', { name: 'English' }).click();
  await expect(menu.getByRole('group', { name: 'Language' }).getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true'); // the menu itself turns English
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Today' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Lan\s?\S+@\S+\s?, account$/ })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(async () => (await profileOf(request, email)).language).toBe('en'); // the bots reply in it too

  const fresh = await browser.newContext({ locale: 'vi-VN' });
  const otherPage = await fresh.newPage();
  await logIn(otherPage, email);
  await expect(otherPage.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await fresh.close();
});

const viewports = [
  { name: 'phone', width: 375, height: 812, desktop: false },
  { name: 'tablet', width: 768, height: 1024, desktop: false },
  { name: 'desktop', width: 1280, height: 800, desktop: true },
];

for (const scheme of ['light', 'dark'] as const) {
  for (const viewport of viewports) {
    test(`TC-NF-02 shell pages at ${viewport.width}x${viewport.height} in ${scheme}: no horizontal scroll, ${viewport.desktop ? 'left rail' : 'bottom tabs'}`, async ({ page, request }, testInfo) => {
      const email = await createAccount(request);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });

      const noHorizontalScroll = async (label: string) => {
        await page.screenshot({ path: testInfo.outputPath(`${label}-${viewport.name}-${scheme}.png`), fullPage: true });
        expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), `${label} scrolls sideways`).toBe(true);
      };

      // The pages in front of the login. A page that shows only with a pending entry gets it seeded (docs/05 §5.11): the
      // sign-up for /verify-email, and the reset for step 2 of /forgot-password (step 1 is visited before the seed).
      const resendAt = Date.now() + 60_000;
      const seeds: Record<string, [string, object]> = {
        'verify-email': ['pendingSignup', { email: 'lan@example.com', maskedEmail: 'l***@example.com', name: 'Lan', signupToken: 't', resendAt }],
        'forgot-password-code': ['pendingReset', { email: 'lan@example.com', resendAt, sent: true }],
      };
      const pages: [path: string, label: string][] = [['/login', 'login'], ['/register', 'register'], ['/verify-email', 'verify-email'], ['/forgot-password', 'forgot-password'], ['/forgot-password', 'forgot-password-code'], ['/no-such-page', 'no-such-page']];
      for (const [path, label] of pages) {
        const seed = seeds[label];
        if (seed) await page.evaluate(([key, value]) => sessionStorage.setItem(key as string, JSON.stringify(value)), seed);
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
        await noHorizontalScroll(label);
      }

      await logIn(page, email);
      await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
      const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
      // The current page is marked by bold text (and the highlighter), not by colour alone (WCAG 1.4.1).
      const current = nav.getByRole('link', { name: 'Hôm nay' });
      await expect(current).toHaveAttribute('aria-current', 'page');
      await expect(current.getByText('Hôm nay')).toHaveCSS('font-weight', '650'); // bolder than the others, not colour alone
      await expect(nav.getByRole('link')).toHaveText(viewport.desktop ? ['Hôm nay', 'Giao dịch', 'Tháng', 'Ví', 'Cài đặt'] : ['Hôm nay', 'Giao dịch', 'Tháng', 'Ví']);
      if (viewport.desktop) {
        await expect(page.getByRole('button', { name: /^Lan\s?\S+@\S+\s?, tài khoản$/ })).toBeVisible(); // the user block at the foot of the rail
      } else {
        await expect(page.getByRole('banner').getByRole('button', { name: 'L, tài khoản' })).toBeVisible(); // the avatar in the top bar
      }
      await noHorizontalScroll('home');

      // The account menu holds what the old "More" sheet did: Settings, theme, language and Log out.
      const menu = await openAccountMenu(page);
      await expect(menu.getByRole('link', { name: 'Cài đặt' })).toBeVisible();
      await expect(menu.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
      await noHorizontalScroll(viewport.desktop ? 'account-menu' : 'account-sheet');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  }
}

// docs/02 §2.12.2 in a real browser: no account until the emailed code is typed. Screenshots of the real screen for the PR.
test('TC-F1-52 sign-up with a code: /verify-email shows the masked address, a wrong code shows the tries left, the right one opens Hôm nay', async ({ page, request }, testInfo) => {
  assertMailStub();
  const email = `code-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Họ tên' }).fill('Lan');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByLabel(/^Nhập lại mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng ký' }).click();

  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Kiểm tra email của bạn' })).toBeVisible();
  await expect(page.getByText(/c\*\*\*@example\.com/)).toBeVisible(); // the masked address, never the full one
  expect(await page.evaluate('document.body.innerText')).not.toContain(email);
  // No account yet: the same address cannot log in.
  expect((await request.post('/api/auth/login', { data: { email, password: PASSWORD } })).status()).toBe(401);
  await page.screenshot({ path: testInfo.outputPath('verify-email-1280.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await pageFits(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('verify-email-375.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 720 });

  const code = await mailedCode(email);
  const box = page.getByRole('textbox', { name: 'Mã xác nhận' });
  await box.fill(code === '000000' ? '111111' : '000000'); // the 6th digit submits
  await expect(box).toHaveAccessibleDescription('Mã không đúng. Còn 4 lần thử.');
  await expect(page).toHaveURL(/\/verify-email$/);

  await box.fill(code);
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Lan\s?\S+@\S+\s?, tài khoản$/ })).toBeVisible();
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Ví' }).click();
  await expect(page.getByRole('list', { name: 'Ví' }).getByRole('button', { name: /^Tiền mặt/ })).toBeVisible(); // the default wallet seeded by the verify
});
