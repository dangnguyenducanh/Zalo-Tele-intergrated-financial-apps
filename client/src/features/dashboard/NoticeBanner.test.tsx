import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// Copilot's note on "Hôm nay" for the proactive messages (T55; docs/02 §2.11.6, docs/05 §5.10.4). The page's own queries are
// not under test here: they answer empty so the note is the only thing that varies. The clock is the next morning, 27/11.
const NOTICE = { id: 'n1', kind: 'digest', text: 'Bản tin tối 26/11/2026\n- Chi hôm nay: 150.000 ₫', createdAt: '2026-11-26T14:00:00.000Z' }; // 21:00 in Vietnam

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T02:00:00.000Z') });
  resetFake(LAN, true);
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/budgets', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json([])),
    http.get('*/api/stats/summary', () => HttpResponse.json({ income: 0, expense: 0, net: 0, budget: null })),
    http.get('*/api/stats/daily', () => HttpResponse.json([])),
    http.get('*/api/transactions', () => HttpResponse.json({ items: [], page: 1, limit: 20, total: 0 })),
  );
});
afterEach(() => vi.useRealTimers());

const NAME = 'Copilot nhắn lúc 21:00 hôm qua';
const note = () => screen.findByRole('status', { name: NAME });

test('TC-F14-163 the note says when Copilot wrote, shows the text with its line breaks and a "Đã xem" button', async () => {
  fake.notice = NOTICE;
  renderApp('/');

  const box = await note();
  expect(box).toHaveTextContent('Bản tin tối 26/11/2026');
  expect(box).toHaveTextContent('Chi hôm nay: 150.000 ₫');
  expect(within(box).getByText(/Bản tin tối/)).toHaveStyle({ whiteSpace: 'pre-line' }); // the server's line breaks stay
  expect(within(box).getByRole('button', { name: 'Đã xem tin nhắn' })).toHaveTextContent(/^Đã xem$/);
  expect(within(box).queryByRole('link')).not.toBeInTheDocument(); // the bot inbox is gone
});

test('TC-F14-164 "Đã xem" marks the notice seen and the note goes; a failed request keeps it with an error', async () => {
  const user = userEvent.setup();
  fake.notice = NOTICE;
  server.use(http.post('*/api/notices/:id/seen', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  renderApp('/');

  await user.click(within(await note()).getByRole('button', { name: 'Đã xem tin nhắn' }));
  expect(await screen.findByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeInTheDocument();
  expect(screen.getByRole('status', { name: NAME })).toBeInTheDocument(); // not hidden when the server did not hear it
  expect(fake.seen).toEqual([]);

  await user.click(within(screen.getByRole('status', { name: NAME })).getByRole('button', { name: 'Đã xem tin nhắn' }));
  await waitFor(() => expect(screen.queryByRole('status', { name: NAME })).not.toBeInTheDocument());
  expect(fake.seen).toEqual(['n1']);
});

test('TC-F14-165 no note when there is no unseen notice, and a failed lookup shows nothing and no error', async () => {
  const first = renderApp('/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('status', { name: /^Copilot nhắn/ })).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  first.unmount();

  server.use(http.get('*/api/notices/latest', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })));
  renderApp('/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })).toBeInTheDocument();
  expect(screen.queryByRole('status', { name: /^Copilot nhắn/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // a secondary lookup (docs/05 §5.7)
});

test('TC-F14-166 the note works with the keyboard and its fixed text is in English for an English user', async () => {
  const user = userEvent.setup();
  resetFake({ ...LAN, language: 'en' }, true);
  fake.notice = { ...NOTICE, text: 'Evening digest\n- Spent today: 150,000 ₫' };
  renderApp('/');

  const box = await screen.findByRole('status', { name: 'Copilot wrote at 21:00 yesterday' });
  const dismiss = within(box).getByRole('button', { name: 'Seen, dismiss the message' });
  dismiss.focus();
  expect(dismiss).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Copilot wrote at 21:00 yesterday' })).not.toBeInTheDocument());
  expect(fake.seen).toEqual(['n1']);
});
