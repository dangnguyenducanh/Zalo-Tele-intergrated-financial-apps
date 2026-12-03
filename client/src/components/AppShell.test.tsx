import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import i18n from '@/i18n';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import { stubDesktop } from '@/test/viewport';

// The frame around every page (docs/02 §2.16, docs/05 §5.4): the calm-notebook shell. jsdom has no media queries, so it renders the
// phone shell by default; a test that wants the desktop one calls stubDesktop() first.

let drafts: number; // what GET /transactions?status=draft counts: the badge on "Hộp thư bot"
beforeEach(() => {
  drafts = 4;
  resetFake(LAN, true);
  server.use(
    http.get('*/api/transactions', ({ request }) => {
      const waiting = new URL(request.url).searchParams.get('status') === 'draft';
      return HttpResponse.json({ items: [], page: 1, limit: 20, total: waiting ? drafts : 0 });
    }),
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json([])),
    http.get('*/api/budgets', () => HttpResponse.json([])),
    http.get('*/api/chat-links', () => HttpResponse.json([])),
    http.get('*/api/assistant/thread', () => HttpResponse.json({ turns: [], ai: { remainingToday: 30 } })),
  );
});

test('TC-F19-11 the page title is the h1 of the 64 px top bar, beside the theme and language buttons; no month switcher where the page has no month', async () => {
  stubDesktop();
  renderApp('/wallets');

  const bar = await screen.findByRole('banner');
  expect(within(bar).getByRole('heading', { level: 1, name: 'Ví' })).toBeInTheDocument();
  expect(within(bar).getByRole('button', { name: 'Chuyển sang giao diện tối' })).toBeInTheDocument();
  expect(within(bar).getByRole('button', { name: /^VI|^EN/ })).toBeInTheDocument();
  expect(within(bar).queryByRole('button', { name: 'Tháng trước' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1); // the title moved to the bar, it was not copied
  expect(getComputedStyle(bar).height).toBe('64px');
});

test('TC-F19-11 the month switcher is in the top bar on the pages that have a month (Budgets), and moves the shared month', async () => {
  stubDesktop();
  const user = userEvent.setup();
  const { store } = renderApp('/budgets');

  const bar = await screen.findByRole('banner');
  expect(within(bar).getByRole('heading', { level: 1, name: 'Ngân sách' })).toBeInTheDocument();
  const before = store.getState().ui.month;
  await user.click(within(bar).getByRole('button', { name: 'Tháng trước' }));
  expect(store.getState().ui.month).not.toBe(before);
  expect(screen.getAllByRole('button', { name: 'Tháng trước' })).toHaveLength(1); // the page's own copy is gone
});

test('TC-F19-12 desktop drawer: the Finance Copilot mark and name, nav items, the current page marked, Hỏi Copilot with its / hint above the user', async () => {
  stubDesktop();
  renderApp('/bot');

  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  const drawer = nav.closest('.MuiDrawer-root')!;
  expect(within(drawer as HTMLElement).getByText('Finance Copilot')).toBeInTheDocument();
  expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(expect.arrayContaining(['Tổng quan', 'Giao dịch', 'Ngân sách', 'Ví', 'Danh mục', 'Cài đặt']));
  expect(within(nav).getByRole('link', { name: /^Hộp thư bot/ })).toHaveAttribute('aria-current', 'page');
  expect(within(nav).getByRole('link', { name: 'Tổng quan' })).not.toHaveAttribute('aria-current');

  const ask = within(drawer as HTMLElement).getByRole('button', { name: 'Hỏi Copilot' });
  expect(ask).toHaveAttribute('aria-keyshortcuts', '/');
  expect(ask).toHaveTextContent(/Hỏi Copilot\s*\//);
  const account = within(drawer as HTMLElement).getByRole('button', { name: /Lan.*Tài khoản/ });
  expect(ask.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the assistant is above the user
});

test('TC-F19-12 the Bot inbox item counts the drafts waiting, in words for a screen reader, and has no badge at zero', async () => {
  stubDesktop();
  renderApp('/wallets');

  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  expect(await within(nav).findByRole('link', { name: 'Hộp thư bot, 4 bản nháp đang chờ' })).toBeInTheDocument();
  expect(within(nav).getByText('4')).toBeVisible();
});

test('TC-F19-12 no draft, no badge', async () => {
  drafts = 0;
  stubDesktop();
  renderApp('/wallets');

  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  expect(await within(nav).findByRole('link', { name: 'Hộp thư bot' })).toBeInTheDocument();
  expect(within(nav).queryByText('0')).not.toBeInTheDocument();
});

test('TC-F19-12 when the count of drafts cannot be loaded there is no badge and no made-up zero, and the navigation still works', async () => {
  server.use(http.get('*/api/transactions', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'INTERNAL' } }, { status: 500 })));
  stubDesktop();
  renderApp('/wallets');

  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  expect(await within(nav).findByRole('link', { name: 'Hộp thư bot' })).toBeInTheDocument();
  expect(within(nav).queryByText('0')).not.toBeInTheDocument();
  expect(within(nav).getAllByRole('link').length).toBeGreaterThan(5);
});

test('TC-F19-12 the / key opens the assistant, but not while the user types in a field', async () => {
  stubDesktop();
  const user = userEvent.setup();
  const { store } = renderApp('/wallets');
  await screen.findByRole('heading', { level: 1, name: 'Ví' });

  await user.keyboard('/');
  expect(store.getState().ui.assistant.open).toBe(true);
  expect(await screen.findByRole('dialog', { name: 'Hỏi Copilot' })).toBeInTheDocument();
});

test('TC-F19-12 the / key does not open the assistant over an open menu, and does again once the menu is closed', async () => {
  stubDesktop();
  const user = userEvent.setup();
  const { store } = renderApp('/wallets');
  await screen.findByRole('heading', { level: 1, name: 'Ví' });

  await user.click(screen.getByRole('button', { name: /– Tài khoản$/ })); // the account menu at the foot of the drawer
  expect(await screen.findByRole('menu')).toBeInTheDocument();
  await user.keyboard('/');
  expect(store.getState().ui.assistant.open).toBe(false);

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  await user.keyboard('/');
  expect(store.getState().ui.assistant.open).toBe(true);
});

test('TC-F19-12 typing a slash into a text field does not open the assistant', async () => {
  stubDesktop();
  const user = userEvent.setup();
  const { store } = renderApp('/transactions');
  const search = await screen.findByRole('textbox', { name: 'Thêm nhanh' });

  await user.type(search, '1/2');
  expect(store.getState().ui.assistant.open).toBe(false);
  expect(search).toHaveValue('1/2');
});

test('TC-F19-13 phone shell: a 56 px top bar with the title and the assistant icon, five tabs, the draft count on Hộp thư', async () => {
  renderApp('/wallets');

  const bar = await screen.findByRole('banner');
  expect(within(bar).getByRole('heading', { level: 1, name: 'Ví' })).toBeInTheDocument();
  expect(within(bar).getByRole('button', { name: 'Hỏi Copilot' })).toBeInTheDocument();
  expect(getComputedStyle(bar).height).toBe('56px');

  const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' });
  const tabs = [...within(nav).getAllByRole('link'), ...within(nav).getAllByRole('button')];
  expect(tabs).toHaveLength(5);
  expect(await within(nav).findByRole('link', { name: 'Hộp thư, 4 bản nháp đang chờ' })).toBeInTheDocument();
  expect(within(nav).getByRole('button', { name: 'Thêm' })).toBeInTheDocument();
  expect(within(nav).queryByRole('link', { name: 'Ví' })).not.toBeInTheDocument(); // Ví is under "Thêm", not a tab
});

test('TC-F19-13 phone shell: the current tab is marked, and Thêm holds the other pages with the account, theme and language', async () => {
  const user = userEvent.setup();
  renderApp('/budgets');

  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  expect(within(nav).getByRole('link', { name: 'Ngân sách' })).toHaveAttribute('aria-current', 'page');

  await user.click(within(nav).getByRole('button', { name: 'Thêm' }));
  const sheet = await screen.findByRole('dialog', { name: 'Các mục khác' });
  expect(within(sheet).getByRole('link', { name: 'Ví' })).toBeInTheDocument();
  expect(within(sheet).getByRole('link', { name: 'Cài đặt' })).toBeInTheDocument();
  expect(within(sheet).getByText('Lan')).toBeInTheDocument();
  expect(within(sheet).getByRole('button', { name: 'Chuyển sang giao diện tối' })).toBeInTheDocument();
  expect(within(sheet).getByRole('button', { name: /Đổi ngôn ngữ sang English/ })).toBeInTheDocument();
  expect(within(sheet).getByRole('button', { name: 'Đăng xuất' })).toBeInTheDocument();
});

test('TC-F19-13 the phone top bar assistant icon opens the assistant', async () => {
  const user = userEvent.setup();
  renderApp('/wallets');

  await user.click(await screen.findByRole('button', { name: 'Hỏi Copilot' }));
  expect(await screen.findByRole('dialog', { name: 'Hỏi Copilot' })).toBeInTheDocument();
});

test('TC-F19-14 the web app is called Finance Copilot in both languages: the title, the brand and the assistant', async () => {
  for (const lng of ['vi', 'en']) {
    const common = i18n.getFixedT(lng, 'common');
    expect(common('appName')).toBe('Finance Copilot');
  }
  expect(i18n.getFixedT('vi', 'assistant')('open')).toBe('Hỏi Copilot');
  expect(i18n.getFixedT('en', 'assistant')('open')).toBe('Ask Copilot');
  expect(i18n.getFixedT('vi', 'assistant')('title')).toBe('Hỏi Copilot');
  expect(i18n.getFixedT('en', 'assistant')('title')).toBe('Ask Copilot');
  expect(i18n.getFixedT('vi', 'transactions')('quickAdd.question')).toBe('Đây là câu hỏi · Hỏi Copilot ›');
  expect(i18n.getFixedT('en', 'transactions')('quickAdd.question')).toBe('This is a question · Ask Copilot ›');
});

test('TC-F19-14 the sign-in page says Finance Copilot, in the page title, the brand mark and the showcase', async () => {
  resetFake(LAN, false);
  renderApp('/login');

  expect(await screen.findByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeInTheDocument();
  await waitFor(() => expect(document.title).toBe('Đăng nhập · Finance Copilot'));
  expect(screen.getAllByText('Finance Copilot').length).toBeGreaterThan(0);
  expect(screen.queryByText(/Sổ chi tiêu/)).not.toBeInTheDocument();
});
