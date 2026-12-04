import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import { onSessionChange } from '@/auth/session';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { Wallet } from './walletsApi';

// An in-memory /api/wallets (MSW) with the docs/04 shapes; balance = initialBalance + this wallet's transactions.
let wallets: Wallet[] = [];
let inUse = new Set<string>(); // wallets with confirmed transactions → DELETE answers 409 WALLET_IN_USE
let sent: { method: string; body: unknown }[] = [];

const wallet = (fields: Partial<Wallet> & Pick<Wallet, 'id' | 'name'>): Wallet => ({
  type: 'cash',
  initialBalance: 0,
  balance: 0,
  aliases: [],
  color: '',
  icon: '',
  archived: false,
  ...fields,
});

beforeEach(() => {
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  wallets = [
    wallet({ id: 'w1', name: 'Tiền mặt', aliases: ['tm', 'cash'], initialBalance: 100000, balance: 120000 }),
    wallet({ id: 'w2', name: 'Thẻ cũ', type: 'credit', archived: true, balance: -50000, initialBalance: -50000 }),
  ];
  inUse = new Set(['w1']);
  sent = [];
  server.use(
    http.get('*/api/wallets', ({ request }) => {
      const all = new URL(request.url).searchParams.get('includeArchived') === 'true';
      return HttpResponse.json(wallets.filter((w) => all || !w.archived));
    }),
    http.post('*/api/wallets', async ({ request }) => {
      const body = (await request.json()) as Wallet;
      sent.push({ method: 'POST', body });
      const created = wallet({ ...body, id: `w${wallets.length + 1}`, balance: body.initialBalance });
      wallets.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('*/api/wallets/:id', async ({ request, params }) => {
      const body = (await request.json()) as Partial<Wallet>;
      sent.push({ method: 'PATCH', body });
      wallets = wallets.map((w) => (w.id === params.id ? { ...w, ...body } : w));
      return HttpResponse.json(wallets.find((w) => w.id === params.id));
    }),
    http.delete('*/api/wallets/:id', ({ params }) => {
      sent.push({ method: 'DELETE', body: params.id });
      if (inUse.has(String(params.id))) {
        return HttpResponse.json({ error: { code: 'WALLET_IN_USE', message: 'in use' } }, { status: 409 });
      }
      wallets = wallets.filter((w) => w.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

const activeList = () => screen.findByRole('list', { name: 'Ví' });
// A wallet row is one button that opens the edit dialog; its name starts with the wallet's name.
const findRow = async (name: string) => within(await activeList()).findByRole('button', { name: new RegExp(`^${name}`) });
// The big total: digits and a small raised ₫ in one paragraph.
const bigTotal = (text: RegExp) => screen.getByText((_content, element) => element?.tagName === 'P' && text.test(element.textContent ?? ''));
const openWallet = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await findRow(name));
  return screen.findByRole('dialog', { name: 'Sửa ví' });
};

test('TC-F2-06 wallets page shows the total and a row per wallet with its computed balance; archived wallets folded away', async () => {
  resetFake({ ...LAN, defaultWalletId: 'w1' }, true);
  const user = userEvent.setup();
  renderApp('/wallets');

  expect(await screen.findByRole('heading', { level: 1, name: 'Ví' })).toBeInTheDocument();
  expect(await screen.findByText('Tổng trong 1 ví')).toBeInTheDocument();
  const cash = await findRow('Tiền mặt');
  expect(cash).toHaveTextContent(/120\.000\s₫/); // the balance the API computed, not the opening balance
  expect(cash).toHaveTextContent('Mặc định'); // the default wallet is tagged
  expect(bigTotal(/^120\.000\s?₫$/)).toBeInTheDocument(); // the big total of the active wallets
  expect(screen.queryByText(/dư nợ thẻ tín dụng/)).not.toBeInTheDocument(); // no card in debt

  const toggle = screen.getByRole('button', { name: 'Đã lưu trữ (1)' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('list', { name: 'Đã lưu trữ' })).not.toBeInTheDocument();
  await user.click(toggle);
  const archived = screen.getByRole('list', { name: 'Đã lưu trữ' });
  expect(within(archived).getByRole('button', { name: /^Thẻ cũ/ })).toHaveTextContent(/-50\.000\s₫/);
});

test('TC-F2-06 a credit card in debt is subtracted from the total, said under it, and its balance is red with "dư nợ"', async () => {
  wallets.push(
    wallet({ id: 'w3', name: 'Techcombank', type: 'bank', balance: 18400000, initialBalance: 0 }),
    wallet({ id: 'w4', name: 'Thẻ VIB', type: 'credit', balance: -2150000, initialBalance: 0 }),
  );
  renderApp('/wallets');

  expect(await screen.findByText('Tổng trong 3 ví')).toBeInTheDocument();
  expect(bigTotal(/^16\.370\.000\s?₫$/)).toBeInTheDocument(); // 120.000 + 18.400.000 − 2.150.000
  expect(screen.getByText(/^Đã trừ 2\.150\.000\s₫ dư nợ thẻ tín dụng\.$/)).toBeInTheDocument();
  const vib = await findRow('Thẻ VIB');
  expect(vib).toHaveTextContent(/-2\.150\.000\s₫/); // the sign stays: colour is not the only signal
  expect(vib).toHaveTextContent('Thẻ tín dụng · dư nợ');
  expect(await findRow('Techcombank')).toHaveTextContent('Ngân hàng');
});

test('TC-F2-06 add wallet: validates, sends type, opening balance and normalised aliases; the new row appears', async () => {
  const user = userEvent.setup();
  renderApp('/wallets');

  await user.click(await screen.findByRole('button', { name: 'Thêm ví' }));
  const dialog = await screen.findByRole('dialog', { name: 'Thêm ví' });
  expect(within(dialog).queryByRole('button', { name: /^Xoá/ })).not.toBeInTheDocument(); // nothing to delete or archive yet
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  const name = within(dialog).getByRole('textbox', { name: 'Tên ví' });
  expect(name).toHaveAccessibleDescription('Tên ví từ 1 đến 40 ký tự');
  expect(name).toHaveFocus();
  expect(sent).toEqual([]);

  await user.type(name, 'Momo');
  await user.click(within(dialog).getByRole('radio', { name: 'Ví điện tử' }));
  await user.type(within(dialog).getByRole('textbox', { name: 'Số dư ban đầu (₫)' }), '200.000');
  await user.type(within(dialog).getByRole('combobox', { name: 'Tên gọi tắt cho bot' }), 'Mô Mô{Enter}');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toEqual([{ method: 'POST', body: { name: 'Momo', type: 'ewallet', initialBalance: 200000, aliases: ['mo mo'] } }]);
  // RTK Query refetched the list after the mutation (tag invalidation), so the row shows up by itself.
  expect(await findRow('Momo')).toHaveTextContent(/200\.000\s₫/);
});

test('TC-F2-06 edit a wallet from its row, archive it, and a wallet in use cannot be deleted (explained)', async () => {
  const user = userEvent.setup();
  renderApp('/wallets');

  let dialog = await openWallet(user, 'Tiền mặt');
  const name = within(dialog).getByRole('textbox', { name: 'Tên ví' });
  expect(name).toHaveValue('Tiền mặt');
  expect(within(dialog).getByRole('combobox', { name: 'Tên gọi tắt cho bot' }).closest('.MuiFormControl-root')).toHaveTextContent('tm'); // aliases are edited here
  await user.clear(name);
  await user.type(name, 'Ví tiền');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent.at(-1)).toEqual({
    method: 'PATCH',
    body: { name: 'Ví tiền', type: 'cash', initialBalance: 100000, aliases: ['tm', 'cash'] },
  });

  dialog = await openWallet(user, 'Ví tiền');
  await user.click(within(dialog).getByRole('button', { name: 'Xoá ví Ví tiền' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Xoá ví?' })).getByRole('button', { name: 'Xoá' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Ví đang có giao dịch nên không xoá được. Bạn có thể lưu trữ ví thay vì xoá.');
  expect(await findRow('Ví tiền')).toBeInTheDocument();

  dialog = await openWallet(user, 'Ví tiền');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu trữ ví Ví tiền' }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PATCH', body: { archived: true } }));
  await user.click(await screen.findByRole('button', { name: 'Đã lưu trữ (2)' }));
  const archived = screen.getByRole('list', { name: 'Đã lưu trữ' });
  expect(within(archived).getByRole('button', { name: /^Ví tiền/ })).toBeInTheDocument();

  await user.click(within(archived).getByRole('button', { name: /^Ví tiền/ }));
  dialog = await screen.findByRole('dialog', { name: 'Sửa ví' });
  await user.click(within(dialog).getByRole('button', { name: 'Bỏ lưu trữ ví Ví tiền' }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PATCH', body: { archived: false } }));
  expect(await findRow('Ví tiền')).toBeInTheDocument();
});

test('TC-F2-06 a wallet with no transactions is deleted after the confirm', async () => {
  wallets.push(wallet({ id: 'w3', name: 'Ví thử', balance: 0 }));
  const user = userEvent.setup();
  renderApp('/wallets');

  const dialog = await openWallet(user, 'Ví thử');
  await user.click(within(dialog).getByRole('button', { name: 'Xoá ví Ví thử' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Xoá ví?' })).getByRole('button', { name: 'Xoá' }));
  expect(await screen.findByText('Đã xoá ví')).toBeInTheDocument();
  await waitFor(async () => expect(within(await activeList()).queryByRole('button', { name: /^Ví thử/ })).not.toBeInTheDocument());
  expect(sent.at(-1)).toEqual({ method: 'DELETE', body: 'w3' });
});

test('TC-F2-08 archiving the default wallet clears the default in the app too, so the Add form stops preselecting it (BUG-016)', async () => {
  resetFake({ ...LAN, defaultWalletId: 'w1' }, true);
  const users: (string | null | undefined)[] = [];
  const stop = onSessionChange((session) => users.push(session?.user.defaultWalletId));
  const user = userEvent.setup();
  renderApp('/wallets');

  const dialog = await openWallet(user, 'Tiền mặt');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu trữ ví Tiền mặt' }));
  await waitFor(() => expect(users.at(-1)).toBeNull()); // the server cleared it as well (TC-F2-07)
  stop();
});

test('TC-F2-06 a failed load shows Retry, which asks again', async () => {
  let fail = true;
  server.use(http.get('*/api/wallets', () => (fail ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'boom' } }, { status: 500 }) : undefined)));
  const user = userEvent.setup();
  renderApp('/wallets');

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Không tải được danh sách ví.');
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await findRow('Tiền mặt')).toBeInTheDocument();
});

test('TC-F4-13 an opening balance beyond ±10^13 ₫ is marked at the field with the range, and nothing is sent (BUG-032)', async () => {
  const user = userEvent.setup();
  renderApp('/wallets');

  await user.click(await screen.findByRole('button', { name: 'Thêm ví' }));
  const dialog = await screen.findByRole('dialog', { name: 'Thêm ví' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Tên ví' }), 'Thẻ lớn');
  const balance = within(dialog).getByRole('textbox', { name: 'Số dư ban đầu (₫)' });
  await user.type(balance, '-10000000000001');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  expect(balance).toHaveAccessibleDescription(/^Từ -10\.000\.000\.000\.000\s₫ đến 10\.000\.000\.000\.000\s₫$/);
  expect(balance).toHaveFocus();
  expect(sent).toEqual([]);
});

test('TC-F2-11 a negative opening balance is marked at the field unless the type is credit card, and nothing is sent (BUG-038)', async () => {
  const user = userEvent.setup();
  renderApp('/wallets');

  await user.click(await screen.findByRole('button', { name: 'Thêm ví' }));
  const dialog = await screen.findByRole('dialog', { name: 'Thêm ví' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Tên ví' }), 'Di net');
  await user.click(within(dialog).getByRole('radio', { name: 'Ví điện tử' }));
  const balance = within(dialog).getByRole('textbox', { name: 'Số dư ban đầu (₫)' });
  await user.type(balance, '-999.000');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  expect(sent).toEqual([]);
  expect(balance).toHaveAccessibleDescription('Chỉ thẻ tín dụng mới được có số dư âm');
  expect(balance).toHaveFocus();

  await user.click(within(dialog).getByRole('radio', { name: 'Thẻ tín dụng' }));
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toEqual([{ method: 'POST', body: { name: 'Di net', type: 'credit', initialBalance: -999000, aliases: [] } }]);
});

test('TC-F2-11 a wallet saved below zero before the rule can still be renamed; a new negative value or type is still marked (BUG-038)', async () => {
  wallets.push(
    wallet({ id: 'w3', name: 'Di net', type: 'ewallet', initialBalance: -999000, balance: -999000 }),
    wallet({ id: 'w4', name: 'Visa', type: 'credit', initialBalance: -500000, balance: -500000 }),
  );
  const user = userEvent.setup();
  renderApp('/wallets');

  // Rename only: the stored type and balance are sent back unchanged, which the server accepts.
  let dialog = await openWallet(user, 'Di net');
  await user.type(within(dialog).getByRole('textbox', { name: 'Tên ví' }), ' cũ');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toEqual([{ method: 'PATCH', body: { name: 'Di net cũ', type: 'ewallet', initialBalance: -999000, aliases: [] } }]);

  // Another negative opening balance on the same e-wallet is a change, so the rule applies.
  dialog = await openWallet(user, 'Di net cũ');
  let balance = within(dialog).getByRole('textbox', { name: 'Số dư ban đầu (₫)' });
  await user.clear(balance);
  await user.type(balance, '-500000');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  expect(balance).toHaveAccessibleDescription('Chỉ thẻ tín dụng mới được có số dư âm');
  await user.click(within(dialog).getByRole('button', { name: 'Huỷ' }));

  // A credit card in debt switched to e-wallet keeps its negative balance, so it is marked too.
  dialog = await openWallet(user, 'Visa');
  await user.click(within(dialog).getByRole('radio', { name: 'Ví điện tử' }));
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  balance = within(dialog).getByRole('textbox', { name: 'Số dư ban đầu (₫)' });
  expect(balance).toHaveAccessibleDescription('Chỉ thẻ tín dụng mới được có số dư âm');
  expect(balance).toHaveFocus();
  expect(sent).toHaveLength(1); // only the rename went out
});
