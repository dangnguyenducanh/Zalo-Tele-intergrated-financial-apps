import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { expect, test } from 'vitest';
import { makeStore } from '@/app/store';
import { AuthContext, type AuthContextValue } from '@/auth/useAuth';
import { LAN } from '@/test/fakeApi';
import NavDrawer from './NavDrawer';
import UserMenu from './UserMenu';

// BUG-025: the phone top bar (UserMenu avatar) and the desktop rail foot (NavDrawer) both show the user's avatar.
test('TC-F12-06 the top bar and the rail show the same initials for a multi-word name', () => {
  const auth = { user: { ...LAN, name: 'Nguyễn Văn An' }, status: 'authenticated' } as AuthContextValue;
  render(
    <Provider store={makeStore()}>
      <AuthContext value={auth}>
        <MemoryRouter>
          <UserMenu variant="avatar" />
          <NavDrawer />
        </MemoryRouter>
      </AuthContext>
    </Provider>,
  );

  expect(screen.getByRole('button', { name: 'VA, tài khoản' })).toHaveTextContent(/^VA$/);
  expect(screen.getByRole('button', { name: /^Nguyễn Văn An\s?\S+@\S+\s?, tài khoản$/ })).toHaveTextContent(/^VA/);
  expect(screen.getAllByText('VA')).toHaveLength(2);
});
