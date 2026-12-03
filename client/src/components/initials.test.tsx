import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import { stubDesktop } from '@/test/viewport';

beforeEach(() => server.use(http.get('*/api/wallets', () => HttpResponse.json([]))));

// BUG-025: the avatar initials are drawn by one component (UserAvatar), so the desktop drawer's foot and the phone's "Thêm" sheet cannot differ.
test('TC-F12-06 the drawer foot shows the initials of a multi-word name, and its name starts with what is written on it', async () => {
  stubDesktop();
  resetFake({ ...LAN, name: 'Nguyễn Văn An' }, true);
  renderApp('/wallets');

  const account = await screen.findByRole('button', { name: /^Nguyễn Văn An lan@example.com – Tài khoản$/ });
  expect(account.querySelector('[data-initials]')).toHaveAttribute('data-initials', 'VA');
  expect(account).toHaveTextContent(/^Nguyễn Văn An lan@example\.com$/); // the letters are not text, so the name is the visible text (and what it is)
});

test('TC-F12-06 the phone sheet shows the same initials', async () => {
  resetFake({ ...LAN, name: 'Nguyễn Văn An' }, true);
  renderApp('/wallets');

  await userEvent.click(await screen.findByRole('button', { name: 'Thêm' }));
  const sheet = await screen.findByRole('dialog', { name: 'Các mục khác' });
  expect(sheet.querySelector('[data-initials]')).toHaveAttribute('data-initials', 'VA');
  expect(within(sheet).getByText('Nguyễn Văn An')).toBeInTheDocument();
});
