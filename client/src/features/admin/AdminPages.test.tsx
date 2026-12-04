import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { User } from '@/types/api';
import type { CategoryTemplate } from './adminApi';

// The admin pages against an in-memory stand-in for /api/admin/* (MSW). Lan is the logged-in admin.
const ADMIN: User = { ...LAN, role: 'admin' };
const MINH: User = { ...LAN, id: 'u2', name: 'Minh', email: 'minh@example.com' };

let users: User[];
let templates: CategoryTemplate[];
const requests: { method: string; url: URL; body?: unknown }[] = [];
const sent = (method: string) => requests.filter((r) => r.method === method);

const template = (id: string, vi: string, more: Partial<CategoryTemplate> = {}): CategoryTemplate => ({
  id,
  type: 'expense',
  names: { vi, en: vi },
  keywords: [],
  icon: '',
  color: '#ef6c00',
  isFallback: false,
  ...more,
});

beforeEach(() => {
  users = [ADMIN, MINH];
  templates = [
    template('c1', 'Ăn uống', { names: { vi: 'Ăn uống', en: 'Food & drinks' }, keywords: ['pho', 'cafe'] }),
    template('c2', 'Khác', { names: { vi: 'Khác', en: 'Other' }, isFallback: true }),
    template('c3', 'Lương', { type: 'income' }),
  ];
  requests.length = 0;
  resetFake(ADMIN, true);
  const log = async (request: Request) => {
    const body = request.method === 'GET' || request.method === 'DELETE' ? undefined : await request.json();
    requests.push({ method: request.method, url: new URL(request.url), body });
    return body as Record<string, unknown>;
  };
  server.use(
    http.get('*/api/admin/stats', () =>
      HttpResponse.json({
        users: 2,
        activeUsers7d: 1,
        chatLinks: { telegram: 3, zalo: 1, whatsapp: 2 },
        transactionsBySource: { web: 10, telegram: 5, zalo: 0, whatsapp: 4, receipt: 2 },
      }),
    ),
    http.get('*/api/admin/users', async ({ request }) => {
      await log(request);
      const q = new URL(request.url).searchParams.get('q') ?? '';
      const items = users.filter((u) => u.name.toLowerCase().includes(q.toLowerCase()));
      return HttpResponse.json({ items, total: items.length });
    }),
    http.patch('*/api/admin/users/:id', async ({ request, params }) => {
      const changes = await log(request);
      if (params.id === ADMIN.id) return HttpResponse.json({ error: { code: 'LAST_ADMIN', message: 'last admin' } }, { status: 409 });
      users = users.map((u) => (u.id === params.id ? { ...u, ...changes } : u));
      return HttpResponse.json(users.find((u) => u.id === params.id));
    }),
    http.get('*/api/admin/categories', async ({ request }) => {
      await log(request);
      return HttpResponse.json(templates.filter((t) => t.type === new URL(request.url).searchParams.get('type')));
    }),
    http.post('*/api/admin/categories', async ({ request }) => {
      const created = { ...template('c9', ''), ...(await log(request)) } as CategoryTemplate;
      templates.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('*/api/admin/categories/:id', async ({ request, params }) => {
      const changes = await log(request);
      templates = templates.map((t) => (t.id === params.id ? { ...t, ...changes } : t));
      return HttpResponse.json(templates.find((t) => t.id === params.id));
    }),
    http.delete('*/api/admin/categories/:id', async ({ request, params }) => {
      await log(request);
      templates = templates.filter((t) => t.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

test('TC-F11-08 users page: stats, search, lock behind a confirm dialog, and LAST_ADMIN translated', async () => {
  const user = userEvent.setup();
  renderApp('/admin/users');

  expect(await screen.findByRole('heading', { level: 1, name: 'Quản trị người dùng' })).toBeInTheDocument();
  const chats = (await screen.findByText('Chat đã liên kết')).parentElement!;
  expect(chats).toHaveTextContent('6'); // Telegram 3 + WhatsApp 2 + Zalo 1
  expect(chats).toHaveTextContent('Telegram 3 · Zalo 1 · WhatsApp 2');
  expect(screen.getByText('Web 10 · Telegram 5 · WhatsApp 4 · Zalo 0 · Hoá đơn 2')).toBeInTheDocument();

  const table = await screen.findByRole('region', { name: 'Số người dùng tìm thấy: 2' });
  expect(within(table).getByRole('rowheader', { name: /Lan \(bạn\)/ })).toBeInTheDocument();
  expect(screen.getByText('1–2 trong 2 người dùng')).toBeInTheDocument(); // the pager line says the count

  // Filters are sent when the search form is submitted; empty ones are left out.
  await user.type(screen.getByRole('searchbox', { name: 'Tìm theo tên hoặc email' }), 'minh');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái' }), 'Đang hoạt động');
  await user.click(screen.getByRole('button', { name: 'Lọc' }));
  await screen.findByRole('region', { name: 'Số người dùng tìm thấy: 1' });
  const lastQuery = sent('GET').at(-1)!.url.searchParams;
  expect(Object.fromEntries(lastQuery)).toEqual({ q: 'minh', status: 'active', page: '1', limit: '20' });

  // Lock: nothing is sent until the dialog is confirmed.
  await user.click(screen.getByRole('button', { name: 'Khoá Minh' }));
  const dialog = await screen.findByRole('dialog', { name: 'Khoá tài khoản này?' });
  expect(dialog).toHaveTextContent('Minh (minh@example.com) sẽ bị đăng xuất trên mọi thiết bị');
  expect(sent('PATCH')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Khoá' }));
  expect(await screen.findByText('Đã khoá Minh và đăng xuất trên mọi thiết bị.')).toBeInTheDocument();
  expect(sent('PATCH')[0]!.body).toEqual({ status: 'locked' });
  expect(await screen.findByRole('button', { name: 'Mở khoá Minh' })).toBeInTheDocument(); // the list refetched
  expect(within(screen.getByRole('row', { name: /Minh/ })).getByText('Đã khoá')).toBeInTheDocument();

  // The server refuses to demote the last admin; the page shows the translated error code.
  await user.clear(screen.getByRole('searchbox'));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái' }), 'Tất cả');
  await user.click(screen.getByRole('button', { name: 'Lọc' }));
  // Role changes are in the row's "⋯" menu.
  await user.click(await screen.findByRole('button', { name: 'Thêm thao tác cho Lan' }));
  expect(screen.queryByRole('menuitem', { name: 'Cấp quyền quản trị' })).not.toBeInTheDocument(); // only what changes something
  await user.click(await screen.findByRole('menuitem', { name: 'Bỏ quyền quản trị' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Bỏ quyền quản trị' }));
  expect(await screen.findByText('Không thể khoá hoặc hạ quyền quản trị viên cuối cùng.')).toBeInTheDocument();
});

// BUG-015: one failed GET /admin/users must not leave the list stuck; Retry and Lọc both load it again.
test('TC-F11-09 users page: a failed load offers Retry, and pressing Lọc again with the same search reloads it', async () => {
  const user = userEvent.setup();
  const failOnce = () =>
    server.use(http.get('*/api/admin/users', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  failOnce();
  renderApp('/admin/users');

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Đã có lỗi xảy ra. Vui lòng thử lại.');
  expect(screen.queryByText('Đang tải…')).not.toBeInTheDocument(); // not "loading" while showing an error
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  await screen.findByRole('region', { name: 'Số người dùng tìm thấy: 2' });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  // The same search again (nothing changed in the form) still asks the server.
  failOnce();
  await user.click(screen.getByRole('button', { name: 'Lọc' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: /Số người dùng tìm thấy/ })).not.toBeInTheDocument(); // no stale rows under the error
  await user.click(screen.getByRole('button', { name: 'Lọc' }));
  await screen.findByRole('region', { name: 'Số người dùng tìm thấy: 2' });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('TC-F11-08 users page: an action that empties the current page goes back to the last page', async () => {
  const user = userEvent.setup();
  // 20 other active users fill page 1, so Minh is alone on page 2 of the "active" list.
  const others = Array.from({ length: 20 }, (_, i): User => ({ ...MINH, id: `x${i}`, name: `Người ${i}` }));
  server.use(
    http.get('*/api/admin/users', ({ request }) => {
      requests.push({ method: 'GET', url: new URL(request.url) });
      const page = Number(new URL(request.url).searchParams.get('page'));
      const active = [...others, ...users.filter((u) => u.id === MINH.id && u.status === 'active')];
      return HttpResponse.json({ items: active.slice((page - 1) * 20, page * 20), total: active.length });
    }),
  );
  renderApp('/admin/users');

  await screen.findByRole('region', { name: 'Số người dùng tìm thấy: 21' });
  expect(screen.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Trang sau' }));
  expect(await screen.findByText('21–21 trong 21 người dùng')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Khoá Minh' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Khoá' }));

  // Locking Minh leaves 20 active users, one page: the page shows page 1, not "no users".
  expect(await screen.findByRole('rowheader', { name: /Người 0/ })).toBeInTheDocument();
  expect(sent('GET').at(-1)!.url.searchParams.get('page')).toBe('1');
  expect(screen.queryByRole('button', { name: 'Trang sau' })).not.toBeInTheDocument();
});

test('TC-F11-08 default categories page: tabs, add, edit and delete; the fallback has no delete button', async () => {
  const user = userEvent.setup();
  renderApp('/admin/categories');

  expect(await screen.findByRole('heading', { level: 1, name: 'Danh mục mặc định' })).toBeInTheDocument();
  expect(await screen.findByRole('rowheader', { name: /Ăn uống/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Xoá Ăn uống' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sửa Khác' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Xoá Khác' })).not.toBeInTheDocument();

  // Add: the new template gets the type of the open tab; keywords are split at commas.
  await user.click(screen.getByRole('button', { name: 'Thêm danh mục' }));
  const add = await screen.findByRole('dialog', { name: 'Danh mục chi mới' });
  expect(within(add).getByRole('textbox', { name: 'Tên tiếng Việt' })).toHaveFocus();
  await user.type(within(add).getByRole('textbox', { name: 'Tên tiếng Việt' }), 'Thú cưng');
  await user.type(within(add).getByRole('textbox', { name: 'Tên tiếng Anh' }), 'Pets');
  // A keyword longer than the server's 40 characters is stopped in the browser with a translated message.
  const keywords = within(add).getByRole('textbox', { name: 'Từ khoá cho bot' });
  await user.type(keywords, `pate, ${'x'.repeat(41)}`);
  await user.click(within(add).getByRole('button', { name: 'Lưu' }));
  expect(keywords).toBeInvalid();
  expect((keywords as HTMLInputElement).validationMessage).toBe('Tối đa 50 từ khoá, mỗi từ khoá tối đa 40 ký tự.');
  expect(sent('POST')).toHaveLength(0);
  await user.clear(keywords);
  await user.type(keywords, 'Pate, hạt ,, cát');
  expect(keywords).toBeValid();
  await user.click(within(add).getByRole('button', { name: 'Lưu' }));
  expect(await screen.findByRole('rowheader', { name: /Thú cưng/ })).toBeInTheDocument();
  expect(sent('POST')[0]!.body).toEqual({
    type: 'expense',
    names: { vi: 'Thú cưng', en: 'Pets' },
    keywords: ['Pate', 'hạt', 'cát'],
    icon: '',
    color: '#9e9e9e',
  });

  // Edit starts from the saved values.
  await user.click(screen.getByRole('button', { name: 'Sửa Ăn uống' }));
  const edit = await screen.findByRole('dialog', { name: 'Sửa danh mục mặc định' });
  expect(within(edit).getByRole('textbox', { name: 'Từ khoá cho bot' })).toHaveValue('pho, cafe');
  const english = within(edit).getByRole('textbox', { name: 'Tên tiếng Anh' });
  await user.clear(english);
  await user.type(english, 'Food');
  await user.click(within(edit).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent('PATCH')[0]!.body).toMatchObject({ names: { vi: 'Ăn uống', en: 'Food' }, keywords: ['pho', 'cafe'], color: '#ef6c00' });

  // Delete asks first.
  await user.click(screen.getByRole('button', { name: 'Xoá Ăn uống' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Xoá danh mục mặc định này?' })).getByRole('button', { name: 'Xoá' }));
  await waitFor(() => expect(screen.queryByRole('rowheader', { name: /Ăn uống/ })).not.toBeInTheDocument());
  expect(sent('DELETE')[0]!.url.pathname).toBe('/api/admin/categories/c1');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); // closing animation done

  // The income tab loads the income templates.
  await user.click(screen.getByRole('tab', { name: 'Thu' }));
  expect(await screen.findByRole('rowheader', { name: /Lương/ })).toBeInTheDocument();
  expect(sent('GET').at(-1)!.url.searchParams.get('type')).toBe('income');
});

// T54 (docs/05 §5.10.5): "Chạy nhắc nhở hằng ngày" runs the daily cron now, for the demo, and shows its counts in a snackbar.
test('TC-F14-153 users page: "Chạy nhắc nhở hằng ngày" runs the daily cron once per press and shows the counts', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(
    http.post('*/api/admin/cron/daily', async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 300)); // a slow run: a second click while it runs must send nothing
      return HttpResponse.json({ users: 3, sent: 2, pending: 1, stored: 0, skipped: 0, failed: 0 });
    }),
  );
  renderApp('/admin/users');

  const button = await screen.findByRole('button', { name: 'Chạy nhắc nhở hằng ngày' });
  expect(button).toHaveAccessibleDescription(/bản tin buổi tối.*người dùng đã bật/);
  await user.click(button);
  await waitFor(() => expect(button).toBeDisabled()); // while the run lasts the button is disabled: the next click sends nothing
  fireEvent.click(button);
  expect(await screen.findByText('Đã chạy xong cho 3 người dùng: gửi 2, chờ Zalo 1, chỉ lưu 0, bỏ qua 0, lỗi 0.')).toBeInTheDocument();
  expect(calls).toBe(1);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Chạy nhắc nhở hằng ngày' })).toBeEnabled()); // ready for the next press
});

test('TC-F14-154 users page: "Chạy nhắc nhở hằng ngày" failing shows the error, a run with failed users warns, and the button works again', async () => {
  const user = userEvent.setup();
  server.use(
    http.post('*/api/admin/cron/daily', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }),
    http.post('*/api/admin/cron/daily', () => HttpResponse.json({ users: 1, sent: 0, pending: 0, stored: 0, skipped: 0, failed: 1 })),
  );
  renderApp('/admin/users');

  await user.click(await screen.findByRole('button', { name: 'Chạy nhắc nhở hằng ngày' }));
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Chạy nhắc nhở hằng ngày' }));
  const warning = await screen.findByText('Đã chạy xong cho 1 người dùng: gửi 0, chờ Zalo 0, chỉ lưu 0, bỏ qua 0, lỗi 1.');
  // The snackbar is one ink strip for every message; a warning or an error carries the alert icon before its text.
  expect(warning.closest('[role="alert"]')!.querySelector('svg')).toBeInTheDocument();
});

// T64 (docs/05 §5.10.5): the runtime switch for the local model, GET and PATCH /api/admin/assistant (the fake API of test/fakeApi.ts keeps its state).
const modelSwitch = () => screen.findByRole('switch', { name: 'Mô hình AI của trợ lý' });

test('TC-F14-228 users page: the model switch shows the saved state, sends only { assistantEnabled } when flipped, says what it did, and is read with its help line', async () => {
  const user = userEvent.setup();
  renderApp('/admin/users');

  const toggle = await modelSwitch();
  expect(toggle).toBeChecked();
  expect(toggle).toHaveAccessibleDescription(/mọi người.*không cần triển khai lại.*vẫn trả lời theo mẫu/);
  expect(toggle).not.toHaveAccessibleDescription(/ASSISTANT_ENABLED/); // the server's setting is open: nothing to warn about

  expect(toggle.closest('label')).toHaveTextContent('Mô hình AI của trợ lý: bật'); // the state in words beside it; the switch's name stays the label
  await user.click(toggle);
  expect(await screen.findByText('Đã tắt mô hình AI cho mọi người.')).toBeInTheDocument();
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(toggle.closest('label')).toHaveTextContent('Mô hình AI của trợ lý: tắt');
  await user.click(toggle);
  expect(await screen.findByText('Đã bật mô hình AI cho mọi người.')).toBeInTheDocument();
  await waitFor(() => expect(toggle).toBeChecked());
  expect(fake.assistantPatches).toEqual([{ assistantEnabled: false }, { assistantEnabled: true }]);
  expect(screen.getByRole('button', { name: 'Chạy nhắc nhở hằng ngày' })).toBeEnabled(); // beside "Chạy nhắc nhở hằng ngày", which still works
});

test('TC-F14-228 users page: with ASSISTANT_ENABLED false on the server the page says the model stays off whatever the switch says, and the switch can still be set', async () => {
  const user = userEvent.setup();
  fake.assistant = { assistantEnabled: false, envEnabled: false };
  renderApp('/admin/users');

  const toggle = await modelSwitch();
  expect(toggle).not.toBeChecked();
  expect(toggle).toHaveAccessibleDescription(/ASSISTANT_ENABLED.*false.*tắt dù công tắc này bật/);
  await user.click(toggle);
  await waitFor(() => expect(fake.assistantPatches).toEqual([{ assistantEnabled: true }]));
  await waitFor(() => expect(toggle).toBeChecked());
  expect(toggle).toHaveAccessibleDescription(/ASSISTANT_ENABLED/); // still said
});

test('TC-F14-228 users page: a failed change shows the error and the switch goes back; a failed read hides the switch and leaves the rest of the page working', async () => {
  const user = userEvent.setup();
  server.use(http.patch('*/api/admin/assistant', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  const first = renderApp('/admin/users');

  const toggle = await modelSwitch();
  await user.click(toggle);
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  await waitFor(() => expect(toggle).toBeChecked());
  await user.click(toggle);
  expect(await screen.findByText('Đã tắt mô hình AI cho mọi người.')).toBeInTheDocument();
  first.unmount();

  server.use(http.get('*/api/admin/assistant', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })));
  renderApp('/admin/users');
  expect(await screen.findByRole('button', { name: 'Chạy nhắc nhở hằng ngày' })).toBeInTheDocument();
  expect(await screen.findByRole('rowheader', { name: /Minh/ })).toBeInTheDocument();
  expect(screen.queryByRole('switch', { name: 'Mô hình AI của trợ lý' })).not.toBeInTheDocument();
});

test('TC-F18-42 the users page has the one assistant switch and no "Cho phép Haiku 5.5" switch, whatever the server sends', async () => {
  resetFake({ ...LAN, role: 'admin' }, true);
  server.use(http.get('*/api/admin/assistant', () => HttpResponse.json({ assistantEnabled: true, haikuEnabled: true, envEnabled: true })));
  renderApp('/admin/users');
  expect(await modelSwitch()).toBeChecked();
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(screen.queryByRole('switch', { name: 'Cho phép Haiku 5.5' })).not.toBeInTheDocument();
  expect(screen.queryByText(/Haiku 5\.5/)).not.toBeInTheDocument(); // not even in its help line: the one switch is the model's, whichever model it is
});
