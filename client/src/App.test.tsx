import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import AdminRoute from '@/auth/AdminRoute';
import ProtectedRoute from '@/auth/ProtectedRoute';
import { authRoutes } from '@/features/auth/routes';
import { fake, LAN, PASSWORD, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// A route table with one protected page and one admin page, to test the guards on their own.
const guardedRoutes = [
  {
    hydrateFallbackElement: <p>Loading</p>,
    children: [
      ...authRoutes,
      {
        element: <ProtectedRoute />,
        children: [
          { path: '/', element: <h1>Home</h1> },
          { path: '/secret', element: <h1>Secret page</h1> },
          { element: <AdminRoute />, children: [{ path: '/admin/x', element: <h1>Admin page</h1> }] },
        ],
      },
    ],
  },
];

// Phone layout in jsdom (no matchMedia): the account sheet opens from the avatar in the top bar.
async function openAccount(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: /, tài khoản$|, account$/ }));
  return screen.findByRole('dialog', { name: /^(Tài khoản|Account)$/ });
}

async function logIn(user = userEvent.setup(), email = LAN.email) {
  await user.type(await screen.findByRole('textbox', { name: 'Email' }), email);
  await user.type(screen.getByLabelText(/^Mật khẩu/), PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Đăng nhập' }));
}

test('TC-F1-08 on start AuthProvider restores the session from the refresh cookie (silent refresh)', async () => {
  resetFake(LAN, true);
  renderApp('/');

  expect(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'L, tài khoản' })).toBeInTheDocument();
});

test('TC-F1-08 without a session the app shows /login; logging in opens the app, logging out opens /logged-out', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/');

  expect(await screen.findByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/login');

  await logIn(user);
  expect(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/');

  const sheet = await openAccount(user);
  await user.click(within(sheet).getByRole('button', { name: 'Đăng xuất' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/logged-out'));
  expect(router.state.location.state).toEqual({ email: LAN.email }); // the page says which account left this device
  expect(fake.loggedIn).toBe(false); // the server session was revoked too
});

test('TC-F1-17 ProtectedRoute sends a visitor to /login and back to the page they asked for after login', async () => {
  const { router } = renderApp('/secret?wallet=w1#top', guardedRoutes);

  await logIn();

  expect(await screen.findByRole('heading', { name: 'Secret page' })).toBeInTheDocument();
  // The query string (e.g. URL-synced filters) and hash come back too.
  expect(router.state.location).toMatchObject({ pathname: '/secret', search: '?wallet=w1', hash: '#top' });
});

// BUG-013: logging out must not hand the next person who logs in on this browser the last page (and filters) of the previous user.
test('TC-F1-25 after a logout the next user to log in starts at /, not on the previous user\'s page', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  const { router } = renderApp('/transactions?walletId=w1');
  const sheet = await openAccount(user);
  await user.click(within(sheet).getByRole('button', { name: 'Đăng xuất' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/logged-out'));

  await router.navigate('/login');
  resetFake({ ...LAN, id: 'u2', name: 'Minh', email: 'minh@example.com' });
  await logIn(user, 'minh@example.com');

  await waitFor(() => expect(router.state.location.pathname).not.toBe('/login'));
  expect(router.state.location).toMatchObject({ pathname: '/', search: '' });
  expect(await screen.findByRole('button', { name: 'M, tài khoản' })).toBeInTheDocument();
});

test('TC-F1-17 a logged-in user who opens /login or /register is sent to the app', async () => {
  resetFake(LAN, true);
  const { router } = renderApp('/register', guardedRoutes);

  expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/');
});

test('TC-F1-17 AdminRoute shows 403 to a normal user and the page to an admin', async () => {
  resetFake(LAN, true);
  const first = renderApp('/admin/x', guardedRoutes);
  expect(await screen.findByRole('heading', { name: 'Không có quyền truy cập' })).toBeInTheDocument();
  expect(screen.queryByText('Admin page')).not.toBeInTheDocument();
  first.unmount();

  resetFake({ ...LAN, role: 'admin' }, true);
  renderApp('/admin/x', guardedRoutes);
  expect(await screen.findByRole('heading', { name: 'Admin page' })).toBeInTheDocument();
});

test('TC-F1-17 admin pages appear in the navigation only for admins', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  const first = renderApp('/');
  expect(within(await openAccount(user)).queryByRole('navigation', { name: 'Quản trị' })).not.toBeInTheDocument();
  first.unmount();

  resetFake({ ...LAN, role: 'admin' }, true);
  renderApp('/');
  // Phone layout in jsdom: the admin pages are in the account sheet.
  const admin = within(await openAccount(user)).getByRole('navigation', { name: 'Quản trị' });
  expect(within(admin).getByRole('link', { name: 'Người dùng' })).toHaveAttribute('href', '/admin/users');
  expect(within(admin).getAllByRole('link')).toHaveLength(7);
});

test('TC-F12-01 the account menu switches to dark, remembers it in localStorage and saves it to the profile', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  renderApp('/');
  const sheet = await openAccount(user);
  expect(within(sheet).getByRole('button', { name: 'Theo máy' })).toHaveAttribute('aria-pressed', 'true');

  await user.click(within(sheet).getByRole('button', { name: 'Tối' }));

  expect(within(sheet).getByRole('button', { name: 'Tối' })).toHaveAttribute('aria-pressed', 'true');
  expect(localStorage.getItem('themeMode')).toBe('dark');
  await waitFor(() => expect(fake.patches).toEqual([{ theme: 'dark' }]));

  // "Theo máy" = follow the system again, nothing pinned.
  await user.click(within(sheet).getByRole('button', { name: 'Theo máy' }));
  expect(localStorage.getItem('themeMode')).toBeNull();
  await waitFor(() => expect(fake.patches).toEqual([{ theme: 'dark' }, { theme: 'system' }]));
});

test('TC-F12-01 the theme saved in the profile is applied after login (follows the user to a new browser)', async () => {
  resetFake({ ...LAN, theme: 'dark' }, true);
  renderApp('/');

  expect(within(await openAccount()).getByRole('button', { name: 'Tối' })).toHaveAttribute('aria-pressed', 'true');
  expect(localStorage.getItem('themeMode')).toBe('dark');
});

test('TC-F12-02 switching to English translates the UI, sets <html lang> and saves the language to the profile', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  renderApp('/');

  await user.click(within(await openAccount(user)).getByRole('button', { name: 'English' }));

  expect(await screen.findByRole('dialog', { name: 'Account' })).toHaveTextContent('Appearance');
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('link', { name: 'Today' })).toBeInTheDocument();
  expect(document.documentElement.lang).toBe('en');
  await waitFor(() => expect(fake.patches).toEqual([{ language: 'en' }]));
});

// The access token has expired (idle > 15 min): the first PATCH answers TOKEN_EXPIRED, the refresh
// returns the profile as it was BEFORE the change, then the retried PATCH saves the new value.
const expireFirstPatch = () =>
  server.use(
    http.patch('*/api/users/me', () => HttpResponse.json({ error: { code: 'TOKEN_EXPIRED', message: 'jwt expired' } }, { status: 401 }), {
      once: true,
    }),
  );

test('TC-F12-01 a theme change survives the token refresh it triggers (the refresh does not re-apply the old profile)', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  renderApp('/');
  const toDark = within(await openAccount(user)).getByRole('button', { name: 'Tối' });
  expireFirstPatch();

  await user.click(toDark);

  await waitFor(() => expect(fake.patches).toEqual([{ theme: 'dark' }]));
  expect(screen.getByRole('button', { name: 'Tối' })).toHaveAttribute('aria-pressed', 'true');
  expect(localStorage.getItem('themeMode')).toBe('dark');
});

test('TC-F12-02 a language change survives the token refresh it triggers', async () => {
  const user = userEvent.setup();
  resetFake(LAN, true);
  renderApp('/');
  const switchToEnglish = within(await openAccount(user)).getByRole('button', { name: 'English' });
  expireFirstPatch();

  await user.click(switchToEnglish);

  await waitFor(() => expect(fake.patches).toEqual([{ language: 'en' }]));
  expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement.lang).toBe('en');
});

// WCAG 2.5.3 Label in Name: a speech-input user says what they see ("EN"), so the name must start with it.
test('TC-NF-03 the language button is named starting with its visible text, in both languages', async () => {
  const user = userEvent.setup();
  renderApp('/login'); // the sign-in pages keep a VI | EN switch (phone width here); the app has it in the account menu

  const toEnglish = within(await screen.findByRole('group', { name: 'Ngôn ngữ' })).getByRole('button', { name: 'EN' });
  expect(toEnglish).toHaveTextContent(/^EN$/);
  expect(toEnglish).toHaveAttribute('aria-pressed', 'false');
  await user.click(toEnglish);

  const toVietnamese = within(await screen.findByRole('group', { name: 'Language' })).getByRole('button', { name: 'VI' });
  expect(toVietnamese).toHaveTextContent(/^VI$/);
  expect(screen.getByRole('button', { name: 'EN' })).toHaveAttribute('aria-pressed', 'true');
});

// BUG-014: the profile wins at start-up (docs/05 §5.6), so the warning must not promise the choice outlives a reload.
test('TC-F12-07 when saving a theme to the profile fails, the warning says it lasts only until a reload, and it does', async () => {
  const user = userEvent.setup();
  server.use(http.patch('*/api/users/me', () => HttpResponse.error()));
  resetFake(LAN, true);
  const first = renderApp('/');

  await user.click(within(await openAccount(user)).getByRole('button', { name: 'Tối' }));
  expect(await screen.findByText('Không lưu được lựa chọn vào tài khoản. Lựa chọn chỉ có hiệu lực đến khi tải lại trang – vui lòng thử lại.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Tối' })).toHaveAttribute('aria-pressed', 'true');

  first.unmount(); // "reload": the saved profile (theme: system) is applied again
  renderApp('/');
  expect(within(await openAccount(user)).getByRole('button', { name: 'Theo máy' })).toHaveAttribute('aria-pressed', 'true');
});

test('TC-F12-02 the language saved in the profile is applied after login', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/');

  expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Today' })).toBeInTheDocument();
});

test('TC-F1-08 an unknown URL shows the 404 page with a link home', async () => {
  renderApp('/no-such-page');

  expect(await screen.findByRole('heading', { level: 1, name: 'Không tìm thấy trang' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Về Hôm nay' })).toHaveAttribute('href', '/');
});
