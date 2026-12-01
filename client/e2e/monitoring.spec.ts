import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccount, E2E_ADMIN, logIn, noHorizontalScroll, type Account } from './helpers';

// Admin monitoring (docs/02 §2.13, docs/07 §7.11): /admin/traces in a real browser against the real API. The E2E API server answers the agent with canned texts and writes a small
// trace for every turn like the real agent (server/test/helpers/bot-api-stub.js), and seeds one admin; these specs prove the pages and the real Express code behind them
// (the traces, the session, who may read them), not the numbers.
test.use({ locale: 'vi-VN', reducedMotion: 'reduce' });

const OWN = 'tháng này ăn uống hết bao nhiêu?';
const FIRST = 'tháng 10 thu bao nhiêu';
const OTHER = 'tổng kết tuần';

// One question to the drawer's endpoint, as the web sends it.
async function ask(request: APIRequestContext, account: Account, message: string) {
  const res = await request.post('/api/assistant/chat', { headers: account.headers, data: { message, requestId: randomUUID() } });
  expect(res.status(), message).toBe(200);
}

async function violations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

// Lan asks two questions on the web, Minh one: the same channel and thread key ("web"), two users.
async function seed(request: APIRequestContext) {
  const lan = await createAccount(request, 'Lan');
  const minh = await createAccount(request, 'Minh');
  await ask(request, lan, FIRST);
  await ask(request, lan, OWN);
  await ask(request, minh, OTHER);
  return { lan, minh };
}

async function openAdminTraces(page: Page, query = '') {
  await logIn(page, E2E_ADMIN.email);
  await page.goto(`/admin/traces${query}`); // a full reload: the session comes back from the cookie
  await expect(page.getByRole('heading', { level: 1, name: 'Trace' })).toBeVisible();
}

test('TC-F16-34 the Session tab lists only that user\'s turns in the thread with this one marked, and a click opens the other trace; the panel, the tabs and the Routing view are there', async ({ page, request }, testInfo) => {
  const { lan, minh } = await seed(request);
  await openAdminTraces(page);

  // Filter by Lan's e-mail: her two turns, newest first; Minh's turn is not listed.
  const search = page.getByRole('search', { name: 'Bộ lọc trace' });
  await search.getByLabel('Email người dùng').fill(lan.email);
  await search.getByRole('button', { name: 'Lọc', exact: true }).click();
  const table = page.getByRole('region', { name: 'Số trace tìm thấy: 2' });
  await expect(table).toBeVisible();
  await expect(table.getByRole('button', { name: OTHER })).toHaveCount(0);
  await expect(table.getByRole('row').nth(1)).toContainText(OWN); // the newest first
  await page.screenshot({ path: testInfo.outputPath('traces-list.png'), fullPage: true });

  // Open the newest: the detail comes beside the list, with the header, the timeline and the Message panel.
  await table.getByRole('button', { name: OWN }).click();
  const detail = page.getByRole('region', { name: 'Chi tiết trace' });
  await expect(detail).toBeVisible();
  await expect(table).toBeVisible(); // beside the list from md up
  await expect(detail.getByText(lan.email)).toBeVisible();
  await expect(detail.getByRole('group', { name: 'Các bước theo thời gian' }).getByRole('button')).toHaveCount(6);
  await page.screenshot({ path: testInfo.outputPath('trace-detail.png'), fullPage: true });

  const panel = page.getByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await expect(panel.getByRole('tab')).toHaveText(['Chat', 'Request', 'Actions', 'Session']);
  await expect(panel.getByText('Lượt này')).toBeVisible();
  await expect(panel.getByText(OWN)).toBeVisible();
  await expect(panel.getByText('Tháng này bạn chi 45.000 ₫ cho ăn uống.')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('panel-chat.png'), fullPage: true });
  await panel.getByRole('tab', { name: 'Request' }).click();
  await expect(panel.getByRole('region', { name: 'Request của lượt này' })).toContainText(`"text": "${OWN}"`);
  await expect(panel.getByRole('button', { name: 'Sao chép Response của lượt này' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('panel-request.png'), fullPage: true });
  await panel.getByRole('tab', { name: 'Actions' }).click();
  await expect(panel.getByRole('group', { name: 'Quyết định' })).toContainText('Chọn bằng quy tắc');
  await expect(panel.getByRole('list', { name: 'Công cụ đã chạy' })).toContainText('get_period_summary');
  await page.screenshot({ path: testInfo.outputPath('panel-actions.png'), fullPage: true });

  // The Routing view: the Retrieval tab of find_skills, with the chosen skill marked in words.
  await detail.getByRole('button', { name: /^find_skills/, expanded: false }).click();
  await detail.getByRole('tab', { name: 'Retrieval' }).click();
  const scores = detail.getByRole('region', { name: 'Điểm của từng kỹ năng' });
  const chosen = scores.getByRole('row').filter({ hasText: 'Đã chọn' }); // the header row is hidden in a narrow box (cards), so rows are found by their text
  await expect(chosen).toHaveCount(1);
  await expect(chosen).toContainText('thu_chi_ky');
  await expect(chosen).toHaveAttribute('aria-current', 'true');
  await scores.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('routing-view.png'), fullPage: true });

  // Session: Lan's two turns, oldest first, this one marked; Minh's question, asked in the same thread key, is nowhere.
  await panel.getByRole('tab', { name: 'Session' }).click();
  const session = panel.getByRole('list', { name: 'Các lượt trong cùng cuộc trò chuyện' });
  await expect(session.getByRole('listitem')).toHaveCount(2);
  await expect(session.getByRole('listitem').first()).toContainText(FIRST); // oldest first
  await expect(session.getByRole('listitem').nth(1)).toContainText('lượt đang xem');
  await expect(session.getByRole('button', { name: OWN })).toHaveAttribute('aria-current', 'true');
  await expect(panel).not.toContainText(OTHER);
  await expect(panel).not.toContainText(minh.email);
  await page.screenshot({ path: testInfo.outputPath('panel-session.png'), fullPage: true });

  // A click opens the other trace.
  const before = new URL(page.url()).searchParams.get('id');
  await session.getByRole('button', { name: FIRST }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('id')).not.toBe(before);
  await expect(session.getByRole('button', { name: FIRST })).toHaveAttribute('aria-current', 'true');
  await panel.getByRole('tab', { name: 'Chat' }).click();
  await expect(panel.getByText('Tháng 10 bạn thu 15.000.000 ₫.')).toBeVisible();
});

test('TC-F16-21 the Trace page at phone and desktop widths in light and dark: no sideways scroll, no axe violation, the detail replaces the list on a phone with a way back', async ({ page, request }) => {
  await seed(request);
  await openAdminTraces(page);
  const found: string[] = [];
  for (const [width, height, scheme] of [[1280, 800, 'light'], [1280, 800, 'dark'], [375, 812, 'light'], [375, 812, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/admin/traces');
    const table = page.getByRole('region', { name: /Số trace tìm thấy/ });
    await expect(table).toBeVisible();
    expect(await noHorizontalScroll(page), `${width} ${scheme} list`).toBe(true);
    found.push(...(await violations(page)).map((v) => `${width} ${scheme} list ${v}`));

    await table.getByRole('button', { name: OWN }).first().click();
    const detail = page.getByRole('region', { name: 'Chi tiết trace' });
    await expect(detail).toBeVisible();
    await detail.getByRole('button', { name: /^find_skills/, expanded: false }).click();
    await detail.getByRole('tab', { name: 'Retrieval' }).click();
    await expect(detail.getByRole('region', { name: 'Điểm của từng kỹ năng' })).toBeVisible();
    expect(await noHorizontalScroll(page), `${width} ${scheme} detail`).toBe(true);
    found.push(...(await violations(page)).map((v) => `${width} ${scheme} detail ${v}`));
    if (width < 900) {
      await expect(table).toHaveCount(0); // below md the detail replaces the list…
      await page.getByRole('button', { name: 'Về danh sách' }).click(); // …and Back brings it back
      await expect(page.getByRole('region', { name: /Số trace tìm thấy/ })).toBeVisible();
    }
  }
  expect(found).toEqual([]); // every page is checked before failing, so one run lists every problem
});

test('TC-F16-16 a normal user is refused by the API on every trace route and sees the 403 screen', async ({ page, request }) => {
  const { lan } = await seed(request);
  expect((await request.get('/api/admin/traces', { headers: lan.headers })).status()).toBe(403);
  expect((await request.get('/api/admin/traces/65f0c0ffee0c0ffee0c0ffee', { headers: lan.headers })).status()).toBe(403);
  expect((await request.get('/api/admin/traces/65f0c0ffee0c0ffee0c0ffee/session', { headers: lan.headers })).status()).toBe(403);
  expect((await request.get('/api/admin/traces')).status()).toBe(401);
  await logIn(page, lan.email);
  await page.goto('/admin/traces');
  await expect(page.getByRole('heading', { level: 1, name: 'Không có quyền truy cập' })).toBeVisible();
  await expect(page.getByRole('search')).toHaveCount(0);
});

test('TC-F16-15 a question asked while the agent cannot be reached leaves a stub trace the admin sees with its error code and reason', async ({ page, request }) => {
  const lan = await createAccount(request, 'Lan');
  // The E2E agent stub is switched by a file, one per API port, like assistant.spec.ts does: "unreachable" is no answer at all, as from a dead tunnel.
  const mode = join(tmpdir(), `e2e-agent-${process.env.PORT ?? '4100'}.txt`);
  writeFileSync(mode, 'unreachable');
  try {
    const res = await request.post('/api/assistant/chat', { headers: lan.headers, data: { message: OWN, requestId: randomUUID() } });
    expect(res.status()).toBe(503);
  } finally {
    rmSync(mode, { force: true });
  }
  await openAdminTraces(page, `?email=${encodeURIComponent(lan.email)}`);
  const table = page.getByRole('region', { name: 'Số trace tìm thấy: 1' });
  await expect(table.getByRole('row').nth(1)).toContainText('AGENT_UNAVAILABLE');
  await table.getByRole('button', { name: OWN }).click();
  const detail = page.getByRole('region', { name: 'Chi tiết trace' });
  await expect(detail.getByText('TypeError')).toBeVisible(); // the reason: the connection was refused
  await expect(detail.getByText('Trace này không có bước nào', { exact: false })).toBeVisible();
  await page.getByRole('region', { name: 'Câu hỏi và câu trả lời' }).getByRole('tab', { name: 'Request' }).click();
  await expect(page.getByText('Không có câu trả lời của trợ lý: AGENT_UNAVAILABLE (TypeError)')).toBeVisible();
});
