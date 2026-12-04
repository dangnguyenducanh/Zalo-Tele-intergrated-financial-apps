import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// The app shell: desktop rail (≥ md) or phone top bar + tabs (< md), the draft count on "Hôm nay", the account menu.

let drafts = 0;
beforeEach(() => {
  drafts = 0;
  server.use(http.get('*/api/transactions', () => HttpResponse.json({ items: [], page: 1, limit: 20, total: drafts })));
});
afterEach(() => vi.unstubAllGlobals());

// jsdom has no layout: say every min-width query matches, so the app takes the desktop layout.
function desktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

test('TC-NAV-01 phone: four tabs, the current one is aria-current and highlighted, and Hôm nay counts the drafts waiting', async () => {
  drafts = 3;
  resetFake(LAN, true);
  renderApp('/');
  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });

  // The name starts with the visible text (WCAG 2.5.3) and says the count in words; the yellow badge is decoration.
  const today = await within(nav).findByRole('link', { name: 'Hôm nay, 3 bản nháp chờ' });
  expect(today).toHaveAttribute('aria-current', 'page');
  expect(today).toHaveTextContent(/^Hôm nay3$/);
  expect(within(nav).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/', '/transactions', '/month', '/wallets']);
  expect(within(nav).getByRole('link', { name: 'Giao dịch' })).not.toHaveAttribute('aria-current');
  // No "More" tab; the top bar holds only the brand and the account button (Copilot floats, built by AssistantDrawer).
  expect(within(nav).queryByRole('button')).not.toBeInTheDocument();
  expect(within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['L, tài khoản']);
});

test('TC-NAV-02 no drafts: no badge, the link is just "Hôm nay"', async () => {
  resetFake(LAN, true);
  renderApp('/transactions');
  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });
  expect(await within(nav).findByRole('link', { name: 'Hôm nay' })).toHaveTextContent(/^Hôm nay$/);
  expect(within(nav).getByRole('link', { name: 'Giao dịch' })).toHaveAttribute('aria-current', 'page');
});

test('TC-NAV-03 desktop: the rail has the four places, Quản trị for an admin, Cài đặt, and the account block', async () => {
  desktop();
  drafts = 1;
  resetFake({ ...LAN, name: 'Lan Nguyễn', role: 'admin' }, true);
  renderApp('/admin/users');
  const nav = await screen.findByRole('navigation', { name: 'Điều hướng chính' });

  expect(await within(nav).findByRole('link', { name: 'Hôm nay, 1 bản nháp chờ' })).toHaveAttribute('href', '/');
  const admin = within(nav).getByRole('group', { name: 'Quản trị' });
  expect(within(admin).getAllByRole('link').map((link) => link.textContent)).toEqual(['Người dùng', 'Danh mục mặc định', 'Trace', 'Lỗi', 'Tình trạng', 'Prompt', 'Kỹ năng']);
  expect(within(admin).getByRole('link', { name: 'Người dùng' })).toHaveAttribute('aria-current', 'page');
  expect(within(nav).getByRole('link', { name: 'Cài đặt' })).toHaveAttribute('href', '/settings');
  expect(screen.queryByRole('banner')).not.toBeInTheDocument(); // no top app bar on desktop

  await userEvent.click(screen.getByRole('button', { name: /^Lan Nguyễn\s?\S+@\S+\s?, tài khoản$/ }));
  const menu = await screen.findByRole('dialog', { name: 'Tài khoản' });
  expect(within(menu).getByRole('link', { name: 'Cài đặt' })).toHaveAttribute('href', '/settings');
  expect(within(menu).queryByRole('navigation', { name: 'Quản trị' })).not.toBeInTheDocument(); // already in the rail
  expect(within(menu).getByText('Đăng xuất xoá mọi thứ app lưu trên máy này. Đăng xuất các máy khác ở Cài đặt › Bảo mật.')).toBeInTheDocument();
});

test('TC-NAV-04 Đăng xuất from the desktop menu revokes the session and opens /logged-out with the email', async () => {
  desktop();
  resetFake(LAN, true);
  const { router } = renderApp('/wallets?x=1');
  await userEvent.click(await screen.findByRole('button', { name: /^Lan\s?\S+@\S+\s?, tài khoản$/ }));
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Tài khoản' })).getByRole('button', { name: 'Đăng xuất' }));

  await waitFor(() => expect(router.state.location).toMatchObject({ pathname: '/logged-out', search: '', state: { email: LAN.email } }));
  expect(fake.loggedIn).toBe(false);
});
