import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// The Dashboard banner for the proactive messages (T55; docs/02 §2.11.6, docs/05 §5.10.4). The Dashboard's own queries are not under
// test here: they answer empty so the banner is the only thing that varies.
const NOTICE = { id: 'n1', kind: 'digest', text: '🌙 Bản tin tối 26/11/2026\n- Chi hôm nay: 150.000 ₫', createdAt: '2026-11-26T13:05:00.000Z' };

beforeEach(() => {
  resetFake(LAN, true);
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/budgets', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json([])),
    http.get('*/api/stats/summary', () => HttpResponse.json({ income: 0, expense: 0, net: 0, budget: null })),
    http.get('*/api/stats/by-category', () => HttpResponse.json([])),
    http.get('*/api/stats/daily', () => HttpResponse.json([])),
    http.get('*/api/transactions', () => HttpResponse.json({ items: [], page: 1, limit: 20, total: 0 })),
  );
});

const banner = () => screen.findByRole('status', { name: 'Tin nhắn từ bot' });

test('TC-F14-163 the banner shows the notice text with its line breaks, a link to the Bot inbox and a dismiss button', async () => {
  fake.notice = NOTICE;
  renderApp('/');

  const note = await banner();
  expect(note).toHaveTextContent('Bản tin tối 26/11/2026');
  expect(note).toHaveTextContent('Chi hôm nay: 150.000 ₫');
  expect(within(note).getByText(/Bản tin tối/)).toHaveStyle({ whiteSpace: 'pre-line' }); // the server's line breaks stay
  expect(within(note).getByRole('link', { name: 'Mở hộp thư Bot' })).toHaveAttribute('href', '/bot');
  expect(within(note).getByRole('button', { name: 'Đã xem, ẩn tin nhắn' })).toBeInTheDocument();
});

test('TC-F14-164 dismissing marks the notice seen and the banner goes; a failed request keeps it with an error', async () => {
  const user = userEvent.setup();
  fake.notice = NOTICE;
  server.use(http.post('*/api/notices/:id/seen', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  renderApp('/');

  await user.click(within(await banner()).getByRole('button', { name: 'Đã xem, ẩn tin nhắn' }));
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Tin nhắn từ bot' })).toBeInTheDocument(); // not hidden when the server did not hear it
  expect(fake.seen).toEqual([]);

  await user.click(within(screen.getByRole('status', { name: 'Tin nhắn từ bot' })).getByRole('button', { name: 'Đã xem, ẩn tin nhắn' }));
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Tin nhắn từ bot' })).not.toBeInTheDocument());
  expect(fake.seen).toEqual(['n1']);
});

test('TC-F14-165 no banner when there is no unseen notice, and a failed lookup shows nothing and no error', async () => {
  const first = renderApp('/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Xin chào, Lan' })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Tin nhắn từ bot' })).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  first.unmount();

  server.use(http.get('*/api/notices/latest', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })));
  renderApp('/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Xin chào, Lan' })).toBeInTheDocument();
  expect(screen.queryByRole('status', { name: 'Tin nhắn từ bot' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // a secondary lookup (docs/05 §5.7)
});

test('TC-F14-166 the banner works with the keyboard and its fixed text is in English for an English user', async () => {
  const user = userEvent.setup();
  resetFake({ ...LAN, language: 'en' }, true);
  fake.notice = { ...NOTICE, text: 'Evening digest\n- Spent today: 150,000 ₫' };
  renderApp('/');

  const note = await screen.findByRole('status', { name: 'Message from the bot' });
  expect(within(note).getByRole('link', { name: 'Open Bot inbox' })).toHaveAttribute('href', '/bot');
  const dismiss = within(note).getByRole('button', { name: 'Seen, dismiss the message' });
  dismiss.focus();
  expect(dismiss).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Message from the bot' })).not.toBeInTheDocument());
  expect(fake.seen).toEqual(['n1']);
});
