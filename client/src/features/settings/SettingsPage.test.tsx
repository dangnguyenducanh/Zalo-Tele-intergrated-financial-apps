import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import i18n from '@/i18n';
import { fake, LAN, PASSWORD, resetFake, server } from '@/test/fakeApi';
import { openMore, renderApp } from '@/test/renderApp';
import { describeDevice } from './device';
import type { Session } from './settingsApi';

// An in-memory /api/sessions, /api/users/me/password and /api/wallets (MSW) with the docs/04 shapes.
// PATCH /api/users/me comes from test/fakeApi.ts and records its bodies in fake.patches.
const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let sessions: Session[] = [];
let sent: { method: string; url: string; body?: unknown }[] = [];

beforeEach(() => {
  resetFake({ ...LAN, defaultWalletId: 'w1' }, true); // logged in as Lan, UI in Vietnamese
  sessions = [
    { id: 's1', userAgent: CHROME_WINDOWS, ip: '203.0.113.5', lastUsedAt: '2026-11-20T03:00:00.000Z', current: true }, // 10:00 in Vietnam
    { id: 's2', userAgent: SAFARI_IPHONE, ip: '198.51.100.7', lastUsedAt: '2026-11-19T12:30:00.000Z', current: false },
    { id: 's3', userAgent: 'curl/8.5.0', ip: '192.0.2.9', lastUsedAt: '2026-11-01T01:00:00.000Z', current: false },
  ];
  sent = [];
  server.use(
    http.get('*/api/wallets', () =>
      HttpResponse.json([
        { id: 'w1', name: 'Tiền mặt', type: 'cash', initialBalance: 0, balance: 0, aliases: [], color: '', icon: '', archived: false },
        { id: 'w2', name: 'Momo', type: 'ewallet', initialBalance: 0, balance: 0, aliases: [], color: '', icon: '', archived: false },
      ]),
    ),
    http.get('*/api/sessions', () => HttpResponse.json(sessions)),
    http.delete('*/api/sessions/:id', ({ request, params }) => {
      sent.push({ method: 'DELETE', url: new URL(request.url).pathname });
      sessions = sessions.filter((s) => s.id !== params.id || s.current);
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete('*/api/sessions', ({ request }) => {
      const url = new URL(request.url);
      sent.push({ method: 'DELETE', url: url.pathname + url.search });
      if (url.searchParams.get('others') !== 'true') return HttpResponse.json({ error: { code: 'VALIDATION_ERROR', message: 'x' } }, { status: 400 });
      sessions = sessions.filter((s) => s.current);
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch('*/api/users/me/password', async ({ request }) => {
      const body = (await request.json()) as { currentPassword: string; newPassword: string };
      sent.push({ method: 'PATCH', url: '/api/users/me/password', body });
      if (body.currentPassword !== PASSWORD) return HttpResponse.json({ error: { code: 'INVALID_CREDENTIALS', message: 'x' } }, { status: 401 });
      sessions = sessions.filter((s) => s.current); // the server logs out every other device
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

test('TC-F1-10 settings lists the logged-in devices, marks this one, and logs out one device or all the others', async () => {
  const user = userEvent.setup();
  renderApp('/settings');

  expect(await screen.findByRole('heading', { level: 1, name: 'Cài đặt' })).toBeInTheDocument();
  const section = screen.getByRole('region', { name: 'Thiết bị đang đăng nhập' });
  const list = await within(section).findByRole('list', { name: 'Thiết bị đang đăng nhập' });
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[0]).toHaveTextContent('Chrome · Windows');
  expect(items[0]).toHaveTextContent(/203\.0\.113\.5 · dùng lần cuối .*10:00/); // shown in Vietnam time
  expect(within(items[0]!).getByText('Thiết bị này')).toBeInTheDocument();
  expect(within(items[0]!).queryByRole('button')).not.toBeInTheDocument(); // this device logs out from the account menu
  expect(items[2]).toHaveTextContent('Thiết bị không rõ');

  // One device: asks first, then DELETE /sessions/:id; the list refetches and focus stays on the section.
  await user.click(within(section).getByRole('button', { name: 'Đăng xuất Safari · iOS' }));
  const dialog = await screen.findByRole('dialog', { name: 'Đăng xuất thiết bị?' });
  expect(dialog).toHaveTextContent('Safari · iOS sẽ phải đăng nhập lại.');
  await user.click(within(dialog).getByRole('button', { name: 'Đăng xuất' }));
  await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
  expect(sent).toEqual([{ method: 'DELETE', url: '/api/sessions/s2' }]);
  expect(await screen.findByText('Đã đăng xuất Safari · iOS')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'Thiết bị đang đăng nhập' })).toHaveFocus();

  // All the others: cancel does nothing, confirm sends DELETE /sessions?others=true.
  await user.click(within(section).getByRole('button', { name: 'Đăng xuất các thiết bị khác' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Đăng xuất các thiết bị khác?' })).getByRole('button', { name: 'Huỷ' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toHaveLength(1);
  await user.click(within(section).getByRole('button', { name: 'Đăng xuất các thiết bị khác' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Đăng xuất các thiết bị khác?' })).getByRole('button', { name: 'Đăng xuất' }));
  expect(await within(section).findByText('Chỉ có thiết bị này đang đăng nhập.')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent.at(-1)).toEqual({ method: 'DELETE', url: '/api/sessions?others=true' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(1);
  expect(within(section).queryByRole('button', { name: 'Đăng xuất các thiết bị khác' })).not.toBeInTheDocument();
});

test('TC-F1-10 a device list that fails to load shows the error and Try again loads it', async () => {
  const user = userEvent.setup();
  server.use(http.get('*/api/sessions', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  renderApp('/settings');

  const section = await screen.findByRole('region', { name: 'Thiết bị đang đăng nhập' });
  expect(await within(section).findByText('Không tải được danh sách thiết bị.')).toBeInTheDocument();
  await user.click(within(section).getByRole('button', { name: 'Thử lại' }));
  expect(await within(section).findAllByRole('listitem')).toHaveLength(3);
});

test('TC-F1-10 a device already logged out elsewhere: the error shows and the list drops it', async () => {
  const user = userEvent.setup();
  server.use(http.delete('*/api/sessions/:id', () => HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 })));
  renderApp('/settings');

  const section = await screen.findByRole('region', { name: 'Thiết bị đang đăng nhập' });
  expect(await within(section).findAllByRole('listitem')).toHaveLength(3);
  sessions = sessions.filter((s) => s.id !== 's2'); // revoked from another device meanwhile
  await user.click(within(section).getByRole('button', { name: 'Đăng xuất Safari · iOS' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Đăng xuất thiết bị?' })).getByRole('button', { name: 'Đăng xuất' }));
  expect(await screen.findByText('Không tìm thấy dữ liệu.')).toBeInTheDocument();
  await waitFor(() => expect(within(section).getAllByRole('listitem')).toHaveLength(2));
});

test('TC-F1-18 device names come from the user agent', () => {
  expect(describeDevice(CHROME_WINDOWS)).toBe('Chrome · Windows');
  expect(describeDevice(SAFARI_IPHONE)).toBe('Safari · iOS');
  expect(describeDevice('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Mobile Safari/537.36')).toBe(
    'Chrome · Android',
  );
  expect(describeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36 Edg/142.0')).toBe(
    'Edge · macOS',
  );
  expect(describeDevice('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Firefox · Linux');
  expect(describeDevice('curl/8.5.0')).toBe('');
});

test('TC-F1-18 profile: the name is checked, then name and default wallet are saved and the new name shows in the account menu', async () => {
  const user = userEvent.setup();
  renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Hồ sơ' });
  expect(within(form).getByRole('textbox', { name: 'Họ tên' })).toHaveValue('Lan');
  const wallet = within(form).getByRole('combobox', { name: 'Ví mặc định' });
  await waitFor(() => expect(wallet).toHaveDisplayValue('Tiền mặt'));
  expect(screen.getByText('Đăng nhập bằng lan@example.com')).toBeInTheDocument();

  await user.clear(within(form).getByRole('textbox', { name: 'Họ tên' }));
  await user.click(within(form).getByRole('button', { name: 'Lưu hồ sơ' }));
  expect(within(form).getByRole('textbox', { name: 'Họ tên' })).toHaveFocus();
  expect(within(form).getByRole('textbox', { name: 'Họ tên' })).toHaveAccessibleDescription('Họ tên từ 1 đến 60 ký tự');
  expect(fake.patches).toEqual([]);

  await user.type(within(form).getByRole('textbox', { name: 'Họ tên' }), '  Lan Anh ');
  await user.selectOptions(wallet, 'Momo');
  await user.click(within(form).getByRole('button', { name: 'Lưu hồ sơ' }));
  expect(await screen.findByText('Đã lưu hồ sơ')).toBeInTheDocument();
  expect(fake.patches).toEqual([{ name: 'Lan Anh', defaultWalletId: 'w2' }]);

  // AuthContext got the saved user, so the shell shows the new name without logging in again (the phone shell: in the "Thêm" sheet).
  expect(within(await openMore(user)).getByText('Lan Anh')).toBeInTheDocument();
});

test('TC-F1-18 password: fields are checked, a wrong current password is shown on its field, success clears the form and the device list', async () => {
  const user = userEvent.setup();
  renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Đổi mật khẩu' });
  const current = within(form).getByLabelText(/^Mật khẩu hiện tại/);
  const next = within(form).getByLabelText(/^Mật khẩu mới/);
  const confirm = within(form).getByLabelText(/^Nhập lại mật khẩu mới/);
  expect(current).toHaveAttribute('autocomplete', 'current-password');
  expect(next).toHaveAttribute('autocomplete', 'new-password');

  await user.click(within(form).getByRole('button', { name: 'Đổi mật khẩu' }));
  expect(current).toHaveFocus();
  expect(current).toHaveAccessibleDescription('Vui lòng nhập thông tin này');
  expect(next).toHaveAccessibleDescription('Mật khẩu mới cần ít nhất 8 ký tự');

  await user.type(current, 'wrong-password');
  await user.type(next, 'new-secret-1');
  await user.type(confirm, 'new-secret-2');
  await user.click(within(form).getByRole('button', { name: 'Đổi mật khẩu' }));
  expect(confirm).toHaveFocus();
  expect(confirm).toHaveAccessibleDescription('Hai mật khẩu không khớp');
  expect(sent).toEqual([]);

  await user.clear(confirm);
  await user.type(confirm, 'new-secret-1');
  await user.click(within(form).getByRole('button', { name: 'Đổi mật khẩu' }));
  await waitFor(() => expect(current).toHaveAccessibleDescription('Mật khẩu hiện tại không đúng'));
  expect(current).toHaveFocus();

  await user.clear(current);
  await user.type(current, PASSWORD);
  await user.click(within(form).getByRole('button', { name: 'Đổi mật khẩu' }));
  expect(await screen.findByText('Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.')).toBeInTheDocument();
  expect(sent.at(-1)).toEqual({ method: 'PATCH', url: '/api/users/me/password', body: { currentPassword: PASSWORD, newPassword: 'new-secret-1' } });
  expect(current).toHaveValue('');
  expect(next).toHaveValue('');
  // The server logged out the other devices; the list refetched by itself (RTK Query tag `Session`).
  const section = screen.getByRole('region', { name: 'Thiết bị đang đăng nhập' });
  expect(await within(section).findByText('Chỉ có thiết bị này đang đăng nhập.')).toBeInTheDocument();
});

test('TC-F12-01 settings: Dark applies only on Save, then at once, in localStorage and in the profile', async () => {
  const user = userEvent.setup();
  const { store } = renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Tuỳ chọn' });
  const themes = within(form).getByRole('group', { name: 'Giao diện' });
  expect(within(themes).getByRole('radio', { name: 'Theo hệ thống' })).toBeChecked();

  await user.click(within(themes).getByRole('radio', { name: 'Tối' }));
  expect(store.getState().ui.themeMode).toBe('system'); // a radio alone does not submit the form

  await user.click(within(form).getByRole('button', { name: 'Lưu tuỳ chọn' }));
  expect(store.getState().ui.themeMode).toBe('dark');
  expect(localStorage.getItem('themeMode')).toBe('dark');
  await waitFor(() => expect(fake.patches).toEqual([{ language: 'vi', theme: 'dark' }]));
  expect(await screen.findByText('Đã lưu tuỳ chọn')).toBeInTheDocument();

  // The shell's theme toggle (the phone shell: in the "Thêm" sheet) shows the saved choice and changes the same setting.
  await openMore(user);
  await user.click(screen.getByRole('button', { name: 'Chuyển sang giao diện sáng' }));
  expect(store.getState().ui.themeMode).toBe('system');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(within(themes).getByRole('radio', { name: 'Theo hệ thống' })).toBeChecked()); // the radios follow it
});

test('TC-F12-02 settings: English translates the page on Save and saves the language to the profile', async () => {
  const user = userEvent.setup();
  renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Tuỳ chọn' });
  const languages = within(form).getByRole('group', { name: 'Ngôn ngữ' });
  expect(languages).toHaveAccessibleDescription('Bot Telegram và Zalo cũng trả lời bằng ngôn ngữ này');
  await user.click(within(languages).getByRole('radio', { name: 'English' }));
  await user.click(within(form).getByRole('button', { name: 'Lưu tuỳ chọn' }));

  expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  expect(document.documentElement.lang).toBe('en');
  expect(within(screen.getByRole('form', { name: 'Preferences' })).getByRole('radio', { name: 'English' })).toBeChecked();
  await waitFor(() => expect(fake.patches).toEqual([{ language: 'en', theme: 'system' }]));
  expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
});

test('TC-F12-02 settings: when the profile cannot be saved the choice applies for now, with a warning that a reload resets it', async () => {
  const user = userEvent.setup();
  server.use(http.patch('*/api/users/me', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })));
  renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Tuỳ chọn' });
  await user.click(within(form).getByRole('radio', { name: 'English' }));
  await user.click(within(form).getByRole('button', { name: 'Lưu tuỳ chọn' }));

  expect(await screen.findByText('Could not save this choice to your account. It only lasts until the page is reloaded – please try again.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
});

// BUG-009: bcrypt reads only 72 bytes, and a Vietnamese letter takes 2–3, so 48 such characters are too long.
test('TC-F1-21 password: a new password longer than 72 bytes is refused in the browser and nothing is sent', async () => {
  const user = userEvent.setup();
  renderApp('/settings');

  const form = await screen.findByRole('form', { name: 'Đổi mật khẩu' });
  const next = within(form).getByLabelText(/^Mật khẩu mới/);
  const tooLong = `${'ư'.repeat(36)}a1b2c3d4e5f6`;
  await user.type(within(form).getByLabelText(/^Mật khẩu hiện tại/), PASSWORD);
  await user.type(next, tooLong);
  await user.type(within(form).getByLabelText(/^Nhập lại mật khẩu mới/), tooLong);
  await user.click(within(form).getByRole('button', { name: 'Đổi mật khẩu' }));

  expect(next).toHaveFocus();
  expect(next).toHaveAccessibleDescription('Mật khẩu quá dài: tối đa 72 ký tự không dấu (chữ có dấu tính 2–3 ký tự)');
  expect(sent).toEqual([]);
});

// T54 (docs/05 §5.10.4): the reminder choice, `notify` = off | daily | weekly, saved with PATCH /users/me at once.
const reminder = () => screen.findByRole('radiogroup', { name: 'Nhắc nhở' });

test('TC-F14-150 reminder: each choice sends only { notify }, shows the saved value, and starts from the saved one', async () => {
  const user = userEvent.setup();
  const first = renderApp('/settings');

  const group = await reminder();
  expect(within(group).getByRole('radio', { name: 'Tắt' })).toBeChecked(); // off by default
  await user.click(within(group).getByRole('radio', { name: 'Mỗi tối' }));
  expect(await screen.findByText('Đã lưu cách nhắc nhở')).toBeInTheDocument();
  expect(within(group).getByRole('radio', { name: 'Mỗi tối' })).toBeChecked();
  await user.click(within(group).getByRole('radio', { name: 'Hằng tuần' }));
  await waitFor(() => expect(fake.patches).toEqual([{ notify: 'daily' }, { notify: 'weekly' }]));
  await waitFor(() => expect(within(group).getByRole('radio', { name: 'Hằng tuần' })).toBeChecked());
  first.unmount();

  // A new visit shows the saved choice (the user in the session carries `notify`).
  resetFake({ ...LAN, notify: 'weekly' }, true);
  renderApp('/settings');
  expect(within(await reminder()).getByRole('radio', { name: 'Hằng tuần' })).toBeChecked();
});

test('TC-F14-151 reminder: the text says what each choice sends and where it arrives, and where it arrives (Telegram, Zalo, the web banner), in vi and en, without WhatsApp', async () => {
  const vi = renderApp('/settings');
  const group = await reminder();
  expect(group).toHaveAccessibleDescription(/Telegram.*Zalo.*tin trả lời tiếp theo.*Trên web.*Tổng quan.*lần bạn ghé thăm tiếp theo/);
  expect(within(group).getByRole('radio', { name: 'Mỗi tối' })).toHaveAccessibleDescription(/bản tin buổi tối.*báo cáo tuần và tháng/);
  expect(within(group).getByRole('radio', { name: 'Hằng tuần' })).toHaveAccessibleDescription(/báo cáo tuần và tháng.*Không có bản tin buổi tối.*cảnh báo vượt ngân sách sớm/);
  expect(within(group).getByRole('radio', { name: 'Tắt' })).toHaveAccessibleDescription('Không gửi nhắc nhở nào.');
  expect(group.closest('section')).not.toHaveTextContent(/WhatsApp/i);
  vi.unmount();

  resetFake({ ...LAN, language: 'en', notify: 'weekly' }, true);
  renderApp('/settings');
  const en = await screen.findByRole('radiogroup', { name: 'Reminders' });
  expect(within(en).getByRole('radio', { name: 'Every evening' })).toHaveAccessibleDescription(/evening digest.*weekly and monthly reports/);
  expect(within(en).getByRole('radio', { name: 'Weekly' })).toBeChecked();
  expect(within(en).getByRole('radio', { name: 'Weekly' })).toHaveAccessibleDescription(/No evening digest.*early over-budget warning/);
  expect(en).toHaveAccessibleDescription(/Telegram.*Zalo.*next reply.*On the web.*banner.*Dashboard.*next time you visit/);
  expect(en.closest('section')).not.toHaveTextContent(/WhatsApp/i);
});

test('TC-F14-198 reminder: both Every evening and Weekly say that recurring bills come as drafts the evening before, Off does not, in vi and en', async () => {
  const vi = renderApp('/settings');
  const group = await reminder();
  for (const name of ['Mỗi tối', 'Hằng tuần']) expect(within(group).getByRole('radio', { name })).toHaveAccessibleDescription(/nháp cho các khoản định kỳ.*tối hôm trước ngày đến hạn/);
  expect(within(group).getByRole('radio', { name: 'Tắt' })).not.toHaveAccessibleDescription(/định kỳ/);
  vi.unmount();

  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/settings');
  const en = await screen.findByRole('radiogroup', { name: 'Reminders' });
  for (const name of ['Every evening', 'Weekly']) expect(within(en).getByRole('radio', { name })).toHaveAccessibleDescription(/drafts for your recurring bills.*the evening before they are due/);
  expect(within(en).getByRole('radio', { name: 'Off' })).not.toHaveAccessibleDescription(/recurring/);
});

test('TC-F14-152 reminder: when the save fails the old choice stays, an error shows, and the next try works', async () => {
  const user = userEvent.setup();
  server.use(http.patch('*/api/users/me', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  renderApp('/settings');

  const group = await reminder();
  await user.click(within(group).getByRole('radio', { name: 'Mỗi tối' }));
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  await waitFor(() => expect(within(group).getByRole('radio', { name: 'Tắt' })).toBeChecked());
  expect(within(group).getByRole('radio', { name: 'Mỗi tối' })).not.toBeChecked();

  await user.click(within(group).getByRole('radio', { name: 'Mỗi tối' }));
  expect(await screen.findByText('Đã lưu cách nhắc nhở')).toBeInTheDocument();
  await waitFor(() => expect(within(group).getByRole('radio', { name: 'Mỗi tối' })).toBeChecked());
});

// T64 (docs/05 §5.10.4): the "Trợ lý" switch, `assistantOn` (on by default), saved at once with PATCH /users/me like the reminder choice.
const PRIVACY_VI = 'Câu trả lời của trợ lý do Claude (Anthropic) tạo ra. Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn được gửi tới Anthropic; tên, email và số điện thoại thì không bao giờ. Quản trị viên có thể xem lại câu hỏi và câu trả lời để sửa lỗi.'; // docs/02 §2.15.2: the Claude line
const PRIVACY_EN = "The assistant's answers are made by Claude (Anthropic). Your question, the figures needed to answer it and your receipt photos are sent to Anthropic; your name, email and phone number never are. Admins may review questions and answers to fix problems.";

test('TC-F14-227 "Trợ lý": a switch that starts on, is read together with its privacy line, saves at once as { assistantOn } alone, and shows the saved value on the next visit', async () => {
  const user = userEvent.setup();
  const first = renderApp('/settings');

  const toggle = await screen.findByRole('switch', { name: 'Trợ lý' });
  expect(toggle).toBeChecked(); // on for a new user
  expect(toggle).toHaveAccessibleDescription(PRIVACY_VI); // aria-describedby: read with the switch
  expect(screen.getByRole('region', { name: 'Trợ lý' })).toHaveTextContent(PRIVACY_VI);

  await user.click(toggle);
  expect(await screen.findByText('Đã lưu cài đặt Trợ lý')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Trợ lý' })).not.toBeChecked());
  await user.click(screen.getByRole('switch', { name: 'Trợ lý' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Trợ lý' })).toBeChecked());
  expect(fake.patches).toEqual([{ assistantOn: false }, { assistantOn: true }]);
  first.unmount();

  resetFake({ ...LAN, assistantOn: false }, true); // a new visit shows the saved choice
  renderApp('/settings');
  expect(await screen.findByRole('switch', { name: 'Trợ lý' })).not.toBeChecked();
});

test('TC-F18-45 "Trợ lý": the line under the switch says the answers are made by Claude (Anthropic) and what is sent to it, in Vietnamese and English, and no longer says that nothing goes to a third party or offers Auto or Haiku', async () => {
  const first = renderApp('/settings');
  const toggle = await screen.findByRole('switch', { name: 'Trợ lý' });
  expect(toggle).toHaveAccessibleDescription(/do Claude \(Anthropic\) tạo ra/);
  expect(toggle).toHaveAccessibleDescription(/ảnh hoá đơn của bạn được gửi tới Anthropic; tên, email và số điện thoại thì không bao giờ/);
  expect(screen.getByRole('region', { name: 'Trợ lý' })).not.toHaveTextContent(/không gửi cho bên thứ ba|Tự động|Haiku/);
  first.unmount();

  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/settings');
  const english = await screen.findByRole('switch', { name: 'Assistant' });
  expect(english).toHaveAccessibleDescription(/made by Claude \(Anthropic\)/);
  expect(english).toHaveAccessibleDescription(/your receipt photos are sent to Anthropic; your name, email and phone number never are/);
  expect(screen.getByRole('region', { name: 'Assistant' })).not.toHaveTextContent(/never sent to a third party|Auto or Haiku/);
});

test('TC-F14-227 "Trợ lý" in English, and an account that has no assistantOn yet (an older server) shows it on', async () => {
  resetFake({ ...LAN, language: 'en', assistantOn: undefined as unknown as boolean }, true);
  renderApp('/settings');
  const toggle = await screen.findByRole('switch', { name: 'Assistant' });
  expect(toggle).toBeChecked();
  expect(toggle).toHaveAccessibleDescription(PRIVACY_EN);
});

test('TC-F16-22 the line under the "Trợ lý" switch says that admins may review questions and answers, in Vietnamese and in English, and stays tied to the switch', async () => {
  const first = renderApp('/settings');
  const toggle = await screen.findByRole('switch', { name: 'Trợ lý' });
  expect(toggle).toHaveAccessibleDescription(PRIVACY_VI);
  expect(screen.getByText(PRIVACY_VI)).toBeInTheDocument();
  first.unmount();

  resetFake({ ...LAN, language: 'en' }, true);
  await i18n.changeLanguage('en');
  renderApp('/settings');
  expect(await screen.findByRole('switch', { name: 'Assistant' })).toHaveAccessibleDescription(PRIVACY_EN);
  expect(screen.getByText(PRIVACY_EN)).toBeInTheDocument();
});

test('TC-F14-227 "Trợ lý": when the save fails the switch goes back to the saved value with an error, and the next try works', async () => {
  const user = userEvent.setup();
  server.use(http.patch('*/api/users/me', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  renderApp('/settings');

  const toggle = await screen.findByRole('switch', { name: 'Trợ lý' });
  await user.click(toggle);
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Trợ lý' })).toBeChecked());

  await user.click(screen.getByRole('switch', { name: 'Trợ lý' }));
  expect(await screen.findByText('Đã lưu cài đặt Trợ lý')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Trợ lý' })).not.toBeChecked());
});
