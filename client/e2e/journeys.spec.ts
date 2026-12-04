import { expect, test } from '@playwright/test';
import { confirmSignup, logOut, PASSWORD } from './helpers';

// Whole customer journeys across pages, in a real browser against the real API, parser and statistics.
// The feature specs test one screen each; these check that the screens agree with each other.
test.use({ locale: 'vi-VN', reducedMotion: 'reduce' });

test('TC-F13-03 journey, web only (MT-01 steps): register, three lines in the composer, Hôm nay and Tháng totals, edit, delete with Undo, log out', async ({ page }, testInfo) => {
  const email = `journey-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByRole('textbox', { name: 'Họ tên' }).fill('An');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByLabel(/^Nhập lại mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng ký' }).click();
  await confirmSignup(page, email); // through /verify-email with the code from the mail stub (docs/07 §7.10.1)
  await expect(page.getByRole('heading', { level: 1, name: 'Hôm nay' })).toBeVisible();

  // Three lines in Hôm nay's composer: no bot, no form.
  const box = page.getByRole('textbox', { name: 'Ghi một khoản' });
  await box.fill('phở 45k\ngrab 32k\n+lương 15tr');
  await expect(page.getByRole('list', { name: 'Xem trước' }).getByRole('listitem')).toHaveCount(3);
  await box.press('Enter');
  await expect(box).toHaveValue('');
  const spent = page.getByRole('region', { name: 'Đã chi tháng này' }); // the hero: no monthly limit yet
  await expect(spent).toContainText(/77\.000\s?₫/);
  const today = page.getByRole('list', { name: 'Hôm nay' });
  await expect(today.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Hôm nay' })).toContainText(/Đã chi hôm nay\s?-77\.000\s₫/);
  await page.screenshot({ path: testInfo.outputPath('journey-today.png'), fullPage: true, animations: 'disabled' });
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await nav.getByRole('link', { name: 'Tháng' }).click();
  const figure = (term: string) => page.getByRole('term').filter({ hasText: term }).locator('+ dd');
  await expect(figure('Chi')).toHaveText(/−77\.000\s₫/);
  await expect(figure('Thu')).toHaveText(/\+15\.000\.000\s₫/);
  await expect(figure('Còn lại')).toHaveText(/14\.923\.000\s₫/);

  // Edit on the transactions page; Hôm nay and Tháng follow.
  await nav.getByRole('link', { name: 'Giao dịch' }).click();
  const list = page.getByRole('region', { name: 'Danh sách giao dịch' });
  const pho = list.getByRole('button', { name: /^phở/ });
  await pho.click();
  const dialog = page.getByRole('dialog', { name: 'Sửa giao dịch' });
  await dialog.getByRole('textbox', { name: 'Số tiền (₫)' }).fill('50k');
  await dialog.getByRole('button', { name: 'Lưu' }).click();
  await expect(pho).toContainText(/−50\.000\s₫/);

  // Delete (inside the edit dialog) with Undo: gone, then back.
  const grab = list.getByRole('button', { name: /^grab/ });
  await grab.click();
  await page.getByRole('dialog', { name: 'Sửa giao dịch' }).getByRole('button', { name: 'Xoá' }).click();
  await expect(grab).toBeHidden();
  await page.getByRole('button', { name: 'Hoàn tác' }).click();
  await expect(grab).toContainText(/−32\.000\s₫/);

  await nav.getByRole('link', { name: 'Hôm nay' }).click();
  await expect(spent).toContainText(/82\.000\s?₫/); // 50k + 32k: the edit counted, the undone delete did not
  await nav.getByRole('link', { name: 'Tháng' }).click();
  await expect(figure('Còn lại')).toHaveText(/14\.918\.000\s₫/);

  await logOut(page);
  await page.goto('/transactions');
  await expect(page).toHaveURL(/\/login$/); // the session was revoked on the server
});
