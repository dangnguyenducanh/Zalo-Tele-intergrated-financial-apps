import { expect, test } from '@playwright/test';
import { E2E_ADMIN, logIn, openAccountMenu, PASSWORD, registerByApi } from './helpers';

// The admin area seen by a normal user, in a real browser against the real API (see playwright.config.ts).
test.use({ locale: 'vi-VN' });

test('TC-F11-05 a normal user sees no admin menu and gets the 403 page on /admin/*', async ({ page, request }, testInfo) => {
  const { email } = await registerByApi(request);

  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();

  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await expect(nav.getByRole('link', { name: 'Ví' })).toBeVisible(); // the left rail is there…
  await expect(nav.getByText('Quản trị', { exact: true })).toHaveCount(0); // …without the "Quản trị" group
  for (const name of ['Người dùng', 'Danh mục mặc định', 'Trace', 'Lỗi', 'Tình trạng', 'Prompt', 'Kỹ năng']) {
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  // Nor in the account menu (where phones list the admin pages).
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole('link', { name: 'Người dùng', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  for (const path of ['/admin/users', '/admin/categories', '/admin/traces', '/admin/errors', '/admin/health']) {
    await page.goto(path); // typed into the address bar: a full reload, the session comes back from the cookie
    await expect(page.getByRole('heading', { level: 1, name: 'Không có quyền truy cập' })).toBeVisible();
    await expect(page.getByText('Trang này chỉ dành cho quản trị viên.')).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
  }
  await page.screenshot({ path: testInfo.outputPath('admin-403.png'), fullPage: true });
});

test('TC-F11-05 an admin finds the admin pages under "Quản trị": in the left rail on a desktop, in the account sheet on a phone', async ({ page }) => {
  await logIn(page, E2E_ADMIN.email);
  const admin = page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('group', { name: 'Quản trị' });
  await expect(admin.getByRole('link')).toHaveText(['Người dùng', 'Danh mục mặc định', 'Trace', 'Lỗi', 'Tình trạng', 'Prompt', 'Kỹ năng']);
  await admin.getByRole('link', { name: 'Người dùng' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Quản trị người dùng' })).toBeVisible();
  await expect(admin.getByRole('link', { name: 'Người dùng' })).toHaveAttribute('aria-current', 'page');

  await page.setViewportSize({ width: 375, height: 812 });
  const sheet = await openAccountMenu(page);
  const sheetAdmin = sheet.getByRole('navigation', { name: 'Quản trị' });
  await expect(sheetAdmin.getByRole('link')).toHaveCount(7);
  await sheetAdmin.getByRole('link', { name: 'Tình trạng' }).click();
  await expect(sheet).toBeHidden(); // the sheet closes on the way
  await expect(page).toHaveURL(/\/admin\/health$/);
});
