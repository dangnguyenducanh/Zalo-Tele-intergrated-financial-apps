import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test, vi } from 'vitest';
import type { ChatLink } from '@/features/bot/botApi';
import { qrSvgPath } from '@/features/bot/qrCode';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// Cài đặt › Kết nối chat (was the Bot inbox's link card and Linked accounts) against an in-memory /chat-links (MSW), docs/04
// shapes. One row per chat app; "Liên kết <app>" makes a one-time code and opens the slip under that row.

const NOW = '2026-11-20T05:00:00.000Z'; // 12:00 in Vietnam

let links: ChatLink[] = [];
let sent: { method: string; url: string }[] = [];
let codeAnswer: () => Response | Promise<Response>;

const TG = (code: string) => `https://t.me/test_bot?start=${code}`;
const WA = (code: string) => `https://wa.me/84900000000?text=%2Flink%20${code}`;
const ZALO = 'https://zalo.me/test-bot';
const codeWith = (code: string, apps: Partial<Record<'telegram' | 'whatsapp' | 'zalo', string>>, ttl = 600_000) => () =>
  HttpResponse.json({ code, expiresAt: new Date(Date.now() + ttl).toISOString(), links: { telegram: null, whatsapp: null, zalo: null, ...apps } }, { status: 201 });
const fail = (status: number, code: string) => HttpResponse.json({ error: { code, message: code } }, { status });

beforeEach(() => {
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  links = [];
  sent = [];
  codeAnswer = codeWith('ABC234', { telegram: TG('ABC234'), whatsapp: WA('ABC234'), zalo: ZALO });
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/sessions', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json([])),
    http.get('*/api/chat-links', () => HttpResponse.json(links)),
    http.post('*/api/chat-links/code', () => (sent.push({ method: 'POST', url: '/chat-links/code' }), codeAnswer())),
    http.delete('*/api/chat-links/:id', ({ params }) => {
      sent.push({ method: 'DELETE', url: `/chat-links/${params.id}` });
      links = links.filter((link) => link.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

const section = () => screen.findByRole('region', { name: 'Kết nối chat' });
// The row of an app (the last one when several chats of that app are linked).
async function row(app: string) {
  const list = await within(await section()).findByRole('list', { name: 'Kết nối chat' });
  return within(list)
    .getAllByRole('listitem')
    .filter((item) => item.textContent?.startsWith(app))
    .at(-1)!;
}
const posts = () => sent.filter((s) => s.method === 'POST').length;
const qrPathOf = (container: HTMLElement, app: string) =>
  within(container)
    .getByRole('img', { name: new RegExp(`^Mã QR mở (bot )?${app}`) })
    .querySelector('path')
    ?.getAttribute('d');

// Holds the next GET /chat-links. Like a slow server, it answers with the list as it was when the request arrived.
function holdNextList() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = { asked: false, release: () => release() };
  server.use(
    http.get(
      '*/api/chat-links',
      async () => {
        const read = [...links];
        held.asked = true;
        await gate;
        return HttpResponse.json(read);
      },
      { once: true },
    ),
  );
  return held;
}
// When the bot made a link, on the server's clock: now, or `ms` ago.
const at = (ms = 0) => new Date(Date.now() - ms).toISOString();

// Fake timers that still let userEvent and MSW run.
async function withFakeTimers(run: (user: ReturnType<typeof userEvent.setup>) => Promise<void>) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await run(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
  } finally {
    vi.useRealTimers();
  }
}
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test('TC-F7-06 one row per chat app, with its logo, who is linked since when, and Unlink that asks first', async () => {
  const user = userEvent.setup();
  links = [
    { id: 'l1', platform: 'telegram', displayName: '@lan_ng', createdAt: NOW },
    { id: 'l2', platform: 'whatsapp', displayName: 'Nguyễn Văn Ánh', createdAt: NOW },
  ];
  renderApp('/settings#chats');

  const region = await section();
  expect(region).toHaveTextContent('Nhắn “phở 45k” hoặc gửi ảnh hoá đơn cho Finance Copilot trong app chat bạn hay dùng.');
  const telegram = await row('Telegram');
  expect(telegram).toHaveTextContent('Đã liên kết với @lan_ng từ 20/11/26');
  expect(telegram.querySelector('img')).toHaveAttribute('alt', ''); // the logo is decorative: the name says it
  expect(await row('WhatsApp')).toHaveTextContent('Đã liên kết với Nguyễn Văn Ánh từ 20/11/26');
  const zalo = await row('Zalo');
  expect(zalo).toHaveTextContent('Chưa liên kết');
  expect(within(zalo).getByRole('button', { name: 'Liên kết Zalo' })).toBeInTheDocument();

  const unlink = within(telegram).getByRole('button', { name: 'Huỷ liên kết Telegram · @lan_ng' });
  expect(unlink).toHaveTextContent('Huỷ liên kết'); // the name starts with the visible words
  await user.click(unlink);
  await user.click(within(await screen.findByRole('dialog', { name: 'Huỷ liên kết?' })).getByRole('button', { name: 'Huỷ liên kết' }));
  await waitFor(async () => expect(await row('Telegram')).toHaveTextContent('Chưa liên kết'));
  expect(sent).toEqual([{ method: 'DELETE', url: '/chat-links/l1' }]);
  expect(await screen.findByText('Đã huỷ liên kết Telegram · @lan_ng')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Kết nối chat' })).toHaveFocus());
});

test('TC-F7-06 Liên kết WhatsApp opens the slip under its row: the code with a countdown, Mở WhatsApp, Chép mã, the QR and the /link command', async () => {
  const user = userEvent.setup();
  links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh Nguyen', createdAt: NOW }];
  renderApp('/settings');

  await user.click(within(await row('WhatsApp')).getByRole('button', { name: 'Liên kết WhatsApp' }));
  const whatsapp = await row('WhatsApp');
  expect(await within(whatsapp).findByText('ABC234')).toBeInTheDocument();
  expect(document.activeElement).toHaveTextContent(/^Gửi mã này cho Finance Copilot trên WhatsAppABC234$/); // focus follows the code
  expect(within(whatsapp).getByRole('timer')).toHaveTextContent(/hết hạn sau (10:00|9:5\d)/);
  expect(within(whatsapp).getByRole('link', { name: 'Mở WhatsApp' })).toHaveAttribute('href', WA('ABC234'));
  expect(within(whatsapp).getByRole('button', { name: 'Chép mã' })).toBeInTheDocument();
  expect(within(whatsapp).getByText('Tin nhắn /link ABC234 đã được gõ sẵn: chỉ cần bấm Gửi.')).toBeInTheDocument();
  expect(qrPathOf(whatsapp, 'WhatsApp')).toBe(qrSvgPath(WA('ABC234')).path); // the QR holds the same link as the button
  expect(within(whatsapp).getByText('/link ABC234')).toBeInTheDocument();
  expect(within(await row('Telegram')).queryByText('ABC234')).not.toBeInTheDocument();
});

test('TC-F7-12 one live code serves every app: another row moves the slip without a new code; an app without settings has no Open button or QR', async () => {
  const user = userEvent.setup();
  codeAnswer = codeWith('ABC234', { telegram: TG('ABC234'), zalo: ZALO }); // no WHATSAPP_NUMBER on the server
  renderApp('/settings');

  await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
  let telegram = await row('Telegram');
  expect(await within(telegram).findByRole('link', { name: 'Mở Telegram' })).toHaveAttribute('href', TG('ABC234'));
  expect(within(telegram).getByText('Bấm nút bên dưới, rồi bấm Start (Bắt đầu) trong Telegram.')).toBeInTheDocument();
  expect(qrPathOf(telegram, 'Telegram')).toBe(qrSvgPath(TG('ABC234')).path);

  await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));
  const zalo = await row('Zalo');
  const open = within(zalo).getByRole('link', { name: 'Chép mã & mở Zalo' }); // it copies too, and says so
  expect(open).toHaveAttribute('href', ZALO);
  expect(open).toHaveAttribute('target', '_blank');
  expect(within(zalo).getByText('Nút bên dưới chép /link ABC234 và mở bot Zalo: dán vào ô chat rồi gửi.')).toBeInTheDocument();
  expect(qrPathOf(zalo, 'Zalo')).toBe(qrSvgPath(ZALO).path);
  expect(within(zalo).getByText('ABC234')).toBeInTheDocument();
  expect(document.activeElement).toHaveTextContent(/^Gửi mã này cho Finance Copilot trên ZaloABC234$/);
  telegram = await row('Telegram');
  expect(within(telegram).queryByText('ABC234')).not.toBeInTheDocument();

  await user.click(within(await row('WhatsApp')).getByRole('button', { name: 'Liên kết WhatsApp' }));
  const whatsapp = await row('WhatsApp');
  expect(within(whatsapp).queryByRole('link')).not.toBeInTheDocument();
  expect(within(whatsapp).queryByRole('img', { name: /^Mã QR/ })).not.toBeInTheDocument();
  expect(within(whatsapp).getByText('Chưa có đường dẫn mở WhatsApp: hãy tự gửi tin nhắn /link ABC234 cho bot WhatsApp.')).toBeInTheDocument();
  expect(posts()).toBe(1); // the same code all along
});

test('TC-F7-06 an expired code offers a new one; a failed list says so with Retry; 429 is translated', async () => {
  const user = userEvent.setup();
  codeAnswer = codeWith('XYZ789', {}, 1200);
  server.use(http.get('*/api/chat-links', () => fail(500, 'INTERNAL'), { once: true }));
  renderApp('/settings');

  const region = await section();
  expect(await within(region).findByText('Không tải được danh sách tài khoản.')).toBeInTheDocument();
  await user.click(within(region).getByRole('button', { name: 'Thử lại' }));
  await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
  expect(within(region).queryByText('Không tải được danh sách tài khoản.')).not.toBeInTheDocument();
  expect(await screen.findByText('XYZ789')).toBeInTheDocument();
  expect(screen.getByText('/link XYZ789')).toBeInTheDocument(); // typing the command works in any chat
  expect(await screen.findByText('Mã đã hết hạn. Hãy tạo mã mới.', {}, { timeout: 3000 })).toBeInTheDocument();
  expect(screen.queryByText('XYZ789')).not.toBeInTheDocument();

  codeAnswer = () => fail(429, 'RATE_LIMITED');
  await user.click(within(await row('Telegram')).getByRole('button', { name: 'Tạo mã mới' }));
  expect(await screen.findByText('Bạn thao tác quá nhiều lần. Vui lòng thử lại sau ít phút.')).toBeInTheDocument();
});

test('TC-F7-06 one click makes one code: every Liên kết button waits until it arrives, and the code does not wait for the link list', async () => {
  const user = userEvent.setup();
  renderApp('/settings');
  const telegramButton = within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' });

  let answerCode = () => {};
  const slowCode = new Promise<void>((resolve) => (answerCode = resolve)); // e.g. a cold start
  codeAnswer = async () => {
    await slowCode;
    return codeWith('ABC234', { telegram: TG('ABC234') })();
  };
  const list = holdNextList(); // and the list stays slow after the code has arrived
  await user.click(telegramButton);
  await waitFor(() => expect(posts()).toBe(1));
  expect(telegramButton).toBeDisabled();
  expect(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' })).toBeDisabled();

  answerCode();
  expect(await screen.findByText('ABC234')).toBeInTheDocument();
  await waitFor(() => expect(list.asked).toBe(true));
  await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' })); // again: nothing new
  expect(posts()).toBe(1);
  list.release();
});

test('TC-F7-06 a failed code request is translated when shown: its message follows a language switch (BUG-031)', async () => {
  const user = userEvent.setup();
  codeAnswer = () => fail(500, 'INTERNAL');
  renderApp('/settings');
  await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
  expect(await within(await section()).findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();

  await user.click(within(screen.getByRole('group', { name: 'Ngôn ngữ' })).getByRole('button', { name: 'English' }));
  expect(await screen.findByText('The server ran into a problem. Please try again later.')).toBeInTheDocument();
  expect(screen.queryByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).not.toBeInTheDocument();
});

// BUG-030: Telegram allows a 64-character first name with no spaces; it must wrap inside the row, not widen the page.
test('TC-F7-09 a long linked-chat name with no spaces may break anywhere, so it stays inside the row', async () => {
  const name = 'Nguyễn_Thị_Phương_Thảo_Official_Shop_Mỹ_Phẩm_Chính_Hãng_Giá_Rẻ';
  links = [{ id: 'l1', platform: 'telegram', displayName: name, createdAt: NOW }];
  renderApp('/settings');

  const text = await screen.findByText(`Đã liên kết với ${name} từ 20/11/26`);
  expect(getComputedStyle(text).overflowWrap).toBe('anywhere');
});

test('TC-F7-13 Zalo: "Chép mã & mở Zalo" and "Chép mã" put /link CODE on the clipboard; when copying fails the slip says so and keeps the command', async () => {
  const user = userEvent.setup(); // gives jsdom a working clipboard
  codeAnswer = codeWith('ABC234', { zalo: ZALO });
  renderApp('/settings');
  await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));

  const zalo = await row('Zalo');
  const open = await within(zalo).findByRole('link', { name: 'Chép mã & mở Zalo' });
  await user.click(open);
  expect(await navigator.clipboard.readText()).toBe('/link ABC234');
  expect((await within(zalo).findByText('Đã chép /link ABC234')).closest('[role="status"]')).not.toBeNull();

  await navigator.clipboard.writeText('');
  await user.click(within(zalo).getByRole('button', { name: 'Chép mã' }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('/link ABC234'));

  // Clipboard blocked (permission denied, or no clipboard on a plain-http page): never a dead end.
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  await user.click(open);
  expect(writeText).toHaveBeenCalledWith('/link ABC234');
  const failure = await within(zalo).findByText('Không chép được. Hãy tự chép tin nhắn /link ABC234 rồi gửi cho bot.');
  expect(failure.closest('[role="status"]')).not.toBeNull();
  const command = within(zalo).getByText('/link ABC234');
  expect(command).toBeVisible();
  expect(getComputedStyle(command).userSelect).not.toBe('none');
});

test('TC-F7-14 the section says "Linked ✓ <app> · <name>" as soon as the 5 s check finds the new link, and the checks stop', async () => {
  await withFakeTimers(async (user) => {
    links = [{ id: 'l0', platform: 'zalo', displayName: 'Lan Zalo', createdAt: NOW }]; // linked before: not "new"
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    await wait(5000);
    expect(within(region).queryByText(/Đã liên kết ✓/)).not.toBeInTheDocument();

    links = [...links, { id: 'l1', platform: 'telegram', displayName: 'Anh Nguyen', createdAt: at() }]; // the bot redeemed the code
    await wait(5000);
    const done = await within(region).findByText('Đã liên kết ✓ Telegram · Anh Nguyen');
    expect(done.closest('[tabindex="-1"]')).toHaveFocus(); // the spent code left; focus follows the news, not <body>
    expect(within(region).queryByText('ABC234')).not.toBeInTheDocument();
    expect(await row('Telegram')).toHaveTextContent('Đã liên kết với Anh Nguyen');
    expect(within(await row('WhatsApp')).getByRole('button', { name: 'Liên kết WhatsApp' })).toBeInTheDocument(); // to link another app

    let checks = 0; // the spent code needs no more checks
    server.use(http.get('*/api/chat-links', () => (checks++, HttpResponse.json(links))));
    await wait(15_000);
    expect(checks).toBe(0);
  });
});

test('TC-F7-14 "Linked ✓" is announced in a status region and leaves focus where the user went meanwhile', async () => {
  await withFakeTimers(async (user) => {
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    const regions = within(region).getAllByRole('status'); // already there before the news, so it gets read out
    const name = screen.getByRole('textbox', { name: 'Họ tên' });
    await user.click(name); // while the phone sends the code, the user edits the profile

    links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh Nguyen', createdAt: at() }];
    await wait(5000);
    const done = await within(region).findByText('Đã liên kết ✓ Telegram · Anh Nguyen');
    expect(regions).toContain(done.closest('[role="status"]'));
    expect(within(region).queryByRole('alert')).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });
});

test('TC-F7-14 a chat linked elsewhere before the code (another tab, or while the list request was running) is not "Linked ✓"; the slip stays with its row', async () => {
  await withFakeTimers(async (user) => {
    renderApp('/settings');
    const telegramButton = within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' });
    const reload = holdNextList(); // the request right after the code, read before the phone's link below is saved

    links = [{ id: 'l1', platform: 'telegram', displayName: 'Other Tab', createdAt: at(60_000) }]; // linked on another device a minute ago
    await user.click(telegramButton);
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    await waitFor(() => expect(reload.asked).toBe(true));
    reload.release();

    await waitFor(async () => expect(await row('Telegram')).toHaveTextContent('Đã liên kết với Other Tab'));
    expect(within(await row('Telegram')).getByText('ABC234')).toBeInTheDocument(); // the user's slip did not vanish
    await wait(5000);
    expect(within(region).queryByText(/Đã liên kết ✓/)).not.toBeInTheDocument();
    expect(within(region).getByText('ABC234')).toBeInTheDocument();
  });
});

test('TC-F7-14 an expired, unused code is not "Linked ✓" when an unlink reloads the list with a link made elsewhere', async () => {
  await withFakeTimers(async (user) => {
    links = [{ id: 'l0', platform: 'telegram', displayName: 'Old TG', createdAt: NOW }];
    codeAnswer = codeWith('ABC234', { telegram: TG('ABC234'), zalo: ZALO }, 3000);
    renderApp('/settings');
    await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    await wait(4000);
    expect(await within(region).findByText('Mã đã hết hạn. Hãy tạo mã mới.')).toBeInTheDocument();

    await wait(5000); // past the few seconds a code redeemed at the very end is allowed
    links = [...links, { id: 'l1', platform: 'zalo', displayName: 'Phone Zalo', createdAt: new Date().toISOString() }]; // linked elsewhere later
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Huỷ liên kết Telegram · Old TG' })); // the unlink reloads the list
    await user.click(within(await screen.findByRole('dialog', { name: 'Huỷ liên kết?' })).getByRole('button', { name: 'Huỷ liên kết' }));
    await waitFor(async () => expect(await row('Zalo')).toHaveTextContent('Đã liên kết với Phone Zalo'));
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Kết nối chat' })).toHaveFocus());
    expect(within(region).queryByText(/Đã liên kết ✓/)).not.toBeInTheDocument();
    expect(within(region).getByText('Mã đã hết hạn. Hãy tạo mã mới.')).toBeInTheDocument();
  });
});

test('TC-F7-14 a code redeemed after the last 5 s check is "Linked ✓" once it expires, and not for the next code', async () => {
  await withFakeTimers(async (user) => {
    codeAnswer = codeWith('ABC234', { telegram: TG('ABC234') }, 3000); // expires before the first 5 s check
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh', createdAt: new Date().toISOString() }]; // redeemed just before it expired
    await wait(4000);
    expect(await within(region).findByText('Đã liên kết ✓ Telegram · Anh')).toBeInTheDocument(); // the last check at expiry
    expect(within(region).queryByText('Mã đã hết hạn. Hãy tạo mã mới.')).not.toBeInTheDocument();

    codeAnswer = codeWith('XYZ567', { zalo: ZALO });
    await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));
    expect(await within(region).findByText('XYZ567')).toBeInTheDocument();
    await wait(5000);
    expect(within(region).queryByText(/Đã liên kết ✓ Zalo/)).not.toBeInTheDocument();
    expect(within(region).getByText('XYZ567')).toBeInTheDocument();
  });
});

// The bot checks the expiry first and saves the link a database round trip later (redeemLinkCode).
test('TC-F7-14 a code redeemed at the very end, its link saved just after expiresAt, is still "Linked ✓"', async () => {
  await withFakeTimers(async (user) => {
    let expiresAt = 0;
    codeAnswer = () => {
      expiresAt = Date.now() + 3000;
      return codeWith('ABC234', { telegram: TG('ABC234') }, 3000)();
    };
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh', createdAt: new Date(expiresAt + 40).toISOString() }];
    await wait(4000);
    expect(await within(region).findByText('Đã liên kết ✓ Telegram · Anh')).toBeInTheDocument();
  });
});

test('TC-F7-14 "Linked ✓", then unlink that account: no "Linked ✓" any more, and Liên kết is offered again', async () => {
  await withFakeTimers(async (user) => {
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh Nguyen', createdAt: new Date().toISOString() }];
    await wait(5000);
    expect(await within(region).findByText('Đã liên kết ✓ Telegram · Anh Nguyen')).toBeInTheDocument();

    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Huỷ liên kết Telegram · Anh Nguyen' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Huỷ liên kết?' })).getByRole('button', { name: 'Huỷ liên kết' }));
    expect(await within(await row('Telegram')).findByRole('button', { name: 'Liên kết Telegram' })).toBeInTheDocument();
    expect(within(region).queryByText(/Đã liên kết ✓/)).not.toBeInTheDocument();
  });
});

test('TC-F7-14 the last check at expiry is sent even when an older list request is still running', async () => {
  await withFakeTimers(async (user) => {
    codeAnswer = codeWith('ABC234', { telegram: TG('ABC234') }, 3000); // expires before the first 5 s check
    renderApp('/settings');
    const telegramButton = within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' });
    const running = holdNextList(); // the request made right after the code: still running when it expires
    await user.click(telegramButton);
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    await waitFor(() => expect(running.asked).toBe(true));
    links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh', createdAt: at() }]; // redeemed after that request was read
    await wait(4000);
    expect(within(region).getByText('Mã đã hết hạn. Hãy tạo mã mới.')).toBeInTheDocument();

    running.release();
    expect(await within(region).findByText('Đã liên kết ✓ Telegram · Anh')).toBeInTheDocument();
  });
});

test('TC-F7-14 "Tạo mã mới" while the last check is still running: an older link is not "Linked ✓" for the new code', async () => {
  await withFakeTimers(async (user) => {
    codeAnswer = codeWith('ABC234', { telegram: TG('ABC234') }, 3000);
    renderApp('/settings');
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Liên kết Telegram' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    await wait(1000); // the list request made after the code is done
    const lastCheck = holdNextList();
    await wait(3000);
    await waitFor(() => expect(lastCheck.asked).toBe(true));

    links = [{ id: 'l1', platform: 'telegram', displayName: 'Phone TG', createdAt: at() }]; // after ABC234 expired
    await wait(1000);
    codeAnswer = codeWith('XYZ567', { telegram: TG('XYZ567') });
    await user.click(within(await row('Telegram')).getByRole('button', { name: 'Tạo mã mới' }));
    expect(await within(region).findByText('XYZ567')).toBeInTheDocument();
    lastCheck.release();
    await wait(5000);
    expect(within(region).queryByText(/Đã liên kết ✓/)).not.toBeInTheDocument();
    expect(within(region).getByText('XYZ567')).toBeInTheDocument();
  });
});

test('TC-F7-14 one failed list request after the code does not turn "Linked ✓" off; the rows keep the list the page has', async () => {
  await withFakeTimers(async (user) => {
    links = [{ id: 'l0', platform: 'telegram', displayName: 'Anh', createdAt: NOW }];
    renderApp('/settings');
    const region = await section();
    expect(await row('Telegram')).toHaveTextContent('Đã liên kết với Anh');
    let failed = 0;
    server.use(http.get('*/api/chat-links', () => (failed++, fail(500, 'INTERNAL')), { once: true }));
    await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    expect(await within(region).findByText('Không tải được danh sách tài khoản.')).toBeInTheDocument();
    expect(failed).toBe(1);
    expect(await row('Telegram')).toHaveTextContent('Đã liên kết với Anh');

    links = [...links, { id: 'l1', platform: 'zalo', displayName: 'Lan Zalo', createdAt: at() }]; // the bot redeemed the code
    await wait(5000);
    expect(await within(region).findByText('Đã liên kết ✓ Zalo · Lan Zalo')).toBeInTheDocument();
  });
});

// bug-prevention §1: the row's Unlink and "Linked ✓" name a chat with one shared function.
test('TC-F7-14 a chat with an empty name is named the same in "Linked ✓" and in its row', async () => {
  await withFakeTimers(async (user) => {
    renderApp('/settings');
    await user.click(within(await row('Zalo')).getByRole('button', { name: 'Liên kết Zalo' }));
    const region = await section();
    expect(await within(region).findByText('ABC234')).toBeInTheDocument();
    links = [{ id: 'l1', platform: 'zalo', displayName: '', createdAt: at() }]; // Zalo may send no display name
    await wait(5000);
    expect(await within(region).findByText('Đã liên kết ✓ Zalo · zalo')).toBeInTheDocument();
    expect(within(await row('Zalo')).getByRole('button', { name: 'Huỷ liên kết Zalo · zalo' })).toBeInTheDocument();
  });
});

test('TC-F7-06 Kết nối chat reloads the linked chats each time it opens (the bots link chats too, BUG-004)', async () => {
  const first = renderApp('/settings');
  expect(await row('Telegram')).toHaveTextContent('Chưa liên kết');
  first.unmount();

  links = [{ id: 'l1', platform: 'telegram', displayName: 'Anh', createdAt: NOW }]; // linked from the chat meanwhile
  renderApp('/settings');
  await waitFor(async () => expect(await row('Telegram')).toHaveTextContent('Đã liên kết với Anh'));
});
