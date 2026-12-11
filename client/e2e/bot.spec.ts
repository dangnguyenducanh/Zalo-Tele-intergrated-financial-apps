/// <reference lib="dom" /> // page.evaluate below runs in the browser (canvas, FileReader)
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { accountButton, noHorizontalScroll, openAccountMenu, registerByApi } from './helpers';

// The bot's drafts (on Hôm nay) and chat linking (Settings › Kết nối chat) in a real browser against the real API
// (in-memory MongoDB, see playwright.config.ts). The Telegram draft comes in through the real webhook; the receipt is read
// by the real KIE service.

const PASSWORD = 'secret123';
// The API runs with NODE_ENV=test, so its webhook secret is the test default unless the environment sets one.
const TELEGRAM_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET ?? 'test-telegram-secret';
// The link slip's settings, likewise the test defaults of server/src/config/env.js.
const BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME ?? 'test_bot';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER ?? '84900000000';
const ZALO_BOT_URL = process.env.ZALO_BOT_URL ?? 'https://zalo.me/test-bot';
const CHATS = 'Kết nối chat';
test.use({ locale: 'vi-VN' });

async function createAccount(request: APIRequestContext) {
  const { email, accessToken } = await registerByApi(request);
  return { email, headers: { Authorization: `Bearer ${accessToken}` } };
}

async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel(/^Mật khẩu/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(accountButton(page)).toBeVisible();
}

const drafts = async (request: APIRequestContext, headers: Record<string, string>) =>
  (await (await request.get('/api/transactions?status=draft', { headers })).json()) as { total: number; items: { amount: number; source: string }[] };

// A private Telegram chat message, in the shape Telegram POSTs to the webhook (server/test/fixtures/telegram-updates.json).
function telegramUpdate(chatId: number, messageId: number, text: string, name: { first_name: string; last_name?: string } = { first_name: 'Anh', last_name: 'Nguyen' }) {
  const person = { id: chatId, ...name };
  return { update_id: messageId, message: { message_id: messageId, from: { ...person, is_bot: false }, chat: { ...person, type: 'private' }, date: 1763620200, text } };
}

test('TC-F9-01 link Telegram with the code in Settings, then correct and confirm its draft on Hôm nay (phone layout)', async ({ page, request }, testInfo) => {
  const { email, headers } = await createAccount(request);
  await page.setViewportSize({ width: 375, height: 812 });
  await logIn(page, email);
  await expect(page.getByRole('heading', { level: 2, name: /^Chờ bạn xác nhận/ })).toHaveCount(0); // no drafts yet: no slips on Hôm nay
  await (await openAccountMenu(page)).getByRole('link', { name: 'Cài đặt' }).click();
  await page.getByRole('navigation', { name: 'Mục cài đặt' }).getByRole('link', { name: CHATS }).click();
  const chats = page.getByRole('region', { name: CHATS });
  await expect(chats.getByRole('listitem').filter({ hasText: 'Telegram' })).toContainText('Chưa liên kết');

  // The code shown on the page, sent from a Telegram chat as "/start CODE" (what the deep link does).
  await chats.getByRole('button', { name: 'Liên kết Telegram' }).press('Enter'); // keyboard: focus must follow the code
  await expect(chats.getByRole('img', { name: 'Mã QR mở Telegram với mã liên kết' })).toBeVisible();
  const code = (await chats.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  await expect(page.locator(':focus')).toContainText(code);
  await expect(chats.getByRole('link', { name: 'Mở Telegram' })).toHaveAttribute('href', new RegExp(`\\?start=${code}$`));
  await chats.screenshot({ path: testInfo.outputPath('bot-link-code.png'), animations: 'disabled' });
  // The 8-character code, shown as XXXX-XXXX, fits on one line from a 360 px phone to a 1440 px desktop, light and dark.
  for (const width of [360, 390, 1440]) {
    await page.setViewportSize({ width, height: 812 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      expect(await noHorizontalScroll(page), `no sideways scroll at ${width} px`).toBe(true);
      await chats.screenshot({ path: testInfo.outputPath(`bot-link-code-${width}-${colorScheme}.png`), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 375, height: 812 });
  const chatId = Math.floor(Math.random() * 1e9);
  const webhook = { headers: { 'X-Telegram-Bot-Api-Secret-Token': TELEGRAM_SECRET } };
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: telegramUpdate(chatId, 1, `/start ${code}`) })).status()).toBe(200);
  // The section looks for new links while the code is live, so the account shows up without a reload.
  await expect(chats.getByRole('list', { name: CHATS })).toContainText('Đã liên kết với Anh Nguyen', { timeout: 10_000 });

  // "phở 45k" from the chat → a draft, reviewed on Hôm nay.
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: telegramUpdate(chatId, 2, 'phở 45k') })).status()).toBe(200);
  await expect.poll(async () => (await drafts(request, headers)).total).toBe(1);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Hôm nay, 1 bản nháp chờ' })).toBeVisible();
  const card = page.getByRole('form', { name: 'phở' });
  await expect(card).toContainText('Telegram');
  await card.getByRole('button', { name: 'Sửa' }).click();
  await expect(card.getByRole('combobox', { name: 'Danh mục' })).toHaveValue(/.+/);
  await card.getByRole('textbox', { name: 'Số tiền (₫)' }).fill('50k');
  expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'no sideways scroll on a phone').toBe(true);
  await page.screenshot({ path: testInfo.outputPath('bot-drafts-phone.png'), fullPage: true, animations: 'disabled' });
  await card.getByRole('button', { name: 'OK' }).press('Enter');
  await expect(card).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: 'Hôm nay' })).toBeFocused(); // the last slip left: not lost to <body>
  await expect(page.getByText('Đã lưu giao dịch')).toBeVisible();
  expect((await drafts(request, headers)).total).toBe(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/transactions');
  const row = page.getByRole('region', { name: 'Danh sách giao dịch' }).getByRole('button', { name: /^phở/ });
  await expect(row).toContainText(/−50\.000\s₫/);
  await expect(row).not.toContainText('Nháp');
});

// docs/02 §2.10.2: one row per chat app, one live code for all of them. The test API has all three settings (config/env.js test defaults).
test('TC-F7-15 Kết nối chat in a real browser: each app\'s URL, Zalo copies "/link CODE" or says it could not, "Linked ✓"; 360 to 1280 px, light and dark', async ({ page, context, request }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // The Zalo button opens the bot in a new tab: answer it here, so the test never reaches the real zalo.me (BUG-002).
  await context.route(/^https:\/\/zalo\.me\//, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Zalo bot</title>' }));
  const { email } = await createAccount(request);
  await page.setViewportSize({ width: 375, height: 812 });
  await logIn(page, email);
  await page.goto('/settings#chats');
  const chats = page.getByRole('region', { name: CHATS });
  await expect(chats.getByRole('listitem')).toHaveCount(3);
  await expect(chats.getByRole('button', { name: /^Liên kết / })).toHaveText(['Liên kết Telegram', 'Liên kết Zalo', 'Liên kết WhatsApp']);
  await chats.getByRole('button', { name: 'Liên kết Telegram' }).click();
  const code = (await chats.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  await expect(chats.getByRole('link', { name: 'Mở Telegram' })).toHaveAttribute('href', `https://t.me/${BOT_USERNAME}?start=${code}`);

  // Another app moves the slip under its row with the same live code.
  await chats.getByRole('button', { name: 'Liên kết WhatsApp' }).click();
  await expect(chats.getByRole('link', { name: 'Mở WhatsApp' })).toHaveAttribute('href', `https://wa.me/${WHATSAPP_NUMBER}?text=%2Flink%20${code}`);
  await expect(chats.getByRole('img', { name: 'Mã QR mở WhatsApp với mã liên kết' })).toBeVisible();
  await expect(chats.getByRole('link', { name: 'Mở Telegram' })).toHaveCount(0);

  await chats.getByRole('button', { name: 'Liên kết Zalo' }).click();
  await expect(chats.getByText(code, { exact: true })).toBeVisible();
  const zalo = chats.getByRole('link', { name: 'Chép mã & mở Zalo' });
  await expect(zalo).toHaveAttribute('href', ZALO_BOT_URL);
  const [zaloTab] = await Promise.all([context.waitForEvent('page'), zalo.click()]);
  await expect(zaloTab).toHaveURL(ZALO_BOT_URL);
  await expect(zaloTab).toHaveTitle('Zalo bot');
  await zaloTab.close();
  await expect(chats.getByRole('status').filter({ hasText: 'Đã chép' })).toHaveText(`Đã chép /link ${code}`);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`/link ${code}`);

  // From 900 px the section sits beside the rail and the settings sub-nav: the slip's buttons and QR wrap inside it.
  for (const width of [360, 375, 390, 900, 1024, 1100, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), `no sideways scroll at ${width} px`).toBe(true);
      const sectionBox = (await chats.boundingBox())!;
      for (const [name, part] of [['open button', zalo], ['copy button', chats.getByRole('button', { name: 'Chép mã' })], ['QR code', chats.getByRole('img', { name: 'Mã QR mở bot Zalo' })]] as const) {
        const box = (await part.boundingBox())!;
        expect(box.x + box.width, `${name} inside the section at ${width} px`).toBeLessThanOrEqual(sectionBox.x + sectionBox.width);
      }
      await chats.screenshot({ path: testInfo.outputPath(`link-slip-zalo-${width}-${colorScheme}.png`), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // The bot redeems the code (here from Telegram): the section says so within one 5 s check.
  const webhook = { headers: { 'X-Telegram-Bot-Api-Secret-Token': TELEGRAM_SECRET } };
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: telegramUpdate(Math.floor(Math.random() * 1e9), 1, `/start ${code}`) })).status()).toBe(200);
  await expect(chats.getByRole('status').filter({ hasText: 'Đã liên kết ✓ Telegram · Anh Nguyen' })).toBeVisible({ timeout: 10_000 });
  await expect(chats.getByText(code, { exact: true })).toBeHidden();
  // Focus was on the Zalo button, which left with the code: it is on the message, not lost to <body>.
  await expect(page.locator(':focus')).toHaveText('Đã liên kết ✓ Telegram · Anh Nguyen');
  await chats.screenshot({ path: testInfo.outputPath('chats-linked-1280.png'), animations: 'disabled' });

  // Copying refused: the Zalo bot still opens, the section says so and the command stays to be copied by hand.
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await page.reload();
  await chats.getByRole('button', { name: 'Liên kết Zalo' }).click();
  const second = (await chats.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  const [secondTab] = await Promise.all([context.waitForEvent('page'), zalo.click()]);
  await expect(secondTab).toHaveURL(ZALO_BOT_URL);
  await secondTab.close();
  await expect(chats.getByRole('status').filter({ hasText: 'Không chép được' })).toBeVisible();
  await expect(chats.getByText(`/link ${second}`, { exact: true })).toBeVisible();
});

// BUG-030: Telegram allows a 64-character first name with no spaces; it must wrap inside the section at any width.
test('TC-F7-09 a 62-character chat name with no spaces stays inside Kết nối chat and the "Linked ✓" message: no sideways scroll on a phone', async ({ page, request }, testInfo) => {
  const { email } = await createAccount(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await logIn(page, email);
  await page.goto('/settings#chats');
  const chats = page.getByRole('region', { name: CHATS });
  await chats.getByRole('button', { name: 'Liên kết Telegram' }).click();
  const code = (await chats.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  const longName = 'Nguyễn_Thị_Phương_Thảo_Official_Shop_Mỹ_Phẩm_Chính_Hãng_Giá_Rẻ';
  const webhook = { headers: { 'X-Telegram-Bot-Api-Secret-Token': TELEGRAM_SECRET } };
  const update = telegramUpdate(Math.floor(Math.random() * 1e9), 1, `/start ${code}`, { first_name: longName });
  expect((await request.post('/api/webhooks/telegram', { ...webhook, data: update })).status()).toBe(200);
  const accounts = chats.getByRole('list', { name: CHATS });
  await expect(accounts).toContainText(longName, { timeout: 10_000 });
  // The "Linked ✓" message above the rows shows the same name. Its box scrolls (overflow: auto), so the page
  // does not scroll sideways when the name runs past the edge: compare the box's own widths too.
  const linkedMessage = chats.locator('.MuiAlert-message');
  await expect(linkedMessage).toHaveText(`Đã liên kết ✓ Telegram · ${longName}`, { timeout: 10_000 });

  for (const width of [360, 390, 375, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), `no sideways scroll at ${width} px`).toBe(true);
    expect(await linkedMessage.evaluate((el) => el.scrollWidth <= el.clientWidth), `"Linked ✓" name wraps at ${width} px`).toBe(true);
    expect(await accounts.evaluate((el) => el.scrollWidth <= el.clientWidth), `the linked row wraps the name at ${width} px`).toBe(true);
    await accounts.screenshot({ path: testInfo.outputPath(`linked-chats-long-name-${width}.png`), animations: 'disabled' });
  }
});

test('TC-F10-03 an 8 MB phone photo is shrunk in the browser: the request stays under 4.5 MB and KIE makes a draft', async ({ page, request }, testInfo) => {
  const kieUrl = process.env.KIE_URL;
  const kieIsUp = kieUrl ? await fetch(`${kieUrl}/health`, { signal: AbortSignal.timeout(3000) }).then((res) => res.ok, () => false) : false;
  test.skip(!kieIsUp, 'needs the KIE service: run with KIE_URL and KIE_API_KEY set (see server/test/kie.contract.test.js)');
  test.setTimeout(180_000); // KIE takes 20–40 s per receipt

  const { email, headers } = await createAccount(request);
  await logIn(page, email); // Hôm nay: the composer's "Ảnh hoá đơn"

  // A real receipt (total 116.000 ₫) blown up to a 3764×4584 "phone photo" of more than 8 MB.
  const sample = await readFile(new URL('../../server/test/fixtures/receipts/mcocr_public_145014khrvg.jpg', import.meta.url));
  const photoBase64 = await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width * 4, bitmap.height * 4);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i++) if (i % 4 !== 3) pixels.data[i]! += Math.random() * 24 - 12; // sensor noise → a big JPEG
    context.putImageData(pixels, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.98 });
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
  }, sample.toString('base64'));
  const photo = Buffer.from(photoBase64, 'base64');
  expect(photo.length).toBeGreaterThan(8 * 1024 * 1024);

  // Look at the upload on its way to the API (Chromium gives no body for a blob upload outside interception).
  let body: Buffer = Buffer.alloc(0);
  await page.route('**/api/receipts', async (route) => {
    body = route.request().postDataBuffer() ?? Buffer.alloc(0);
    await route.continue();
  });
  const answered = page.waitForResponse('**/api/receipts', { timeout: 150_000 });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Ảnh hoá đơn' }).click();
  await (await chooser).setFiles({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: photo });

  await expect.poll(() => body.length).toBeGreaterThan(0);
  expect(body.length).toBeLessThan(4.5 * 1024 * 1024); // Vercel's request limit
  const frame = body.indexOf(Buffer.from([0xff, 0xc0])); // JPEG start-of-frame: height, then width
  expect(frame).toBeGreaterThan(0);
  expect(Math.max(body.readUInt16BE(frame + 5), body.readUInt16BE(frame + 7))).toBeLessThanOrEqual(1600);
  const status = page.getByRole('status', { name: 'Đọc ảnh hoá đơn' });
  await expect(status).toHaveText('Đang đọc hoá đơn… (khoảng 20–40 giây)');

  expect((await answered).status()).toBe(201);
  await expect(status).toContainText('Đã tạo bản nháp từ hoá đơn.');
  const card = page.getByRole('region', { name: /^Chờ bạn xác nhận/ }).getByRole('form').first();
  await card.getByRole('button', { name: 'Sửa' }).click();
  await expect(card.getByRole('textbox', { name: 'Số tiền (₫)' })).toHaveValue('116.000');
  expect((await drafts(request, headers)).items).toEqual([expect.objectContaining({ amount: 116000, source: 'receipt' })]);
  await page.screenshot({ path: testInfo.outputPath('bot-receipt-draft.png'), fullPage: true, animations: 'disabled' });
});
