import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Category } from '@/features/categories/categoriesApi';
import type { Wallet } from '@/features/wallets/walletsApi';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { Action, ActionResult, ChatInput, ChatAnswer, ThreadTurn } from './assistantApi';

// Finance Copilot (the mascot dock and its chat), against an in-memory /api/assistant (MSW) with the docs/04 §4.4 shapes
// (docs/07 §7.9.5 *drawer*, *drawer errors*, ask-back). The Dashboard's own requests answer with empty data.

const THIS_MONTH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 7);
const NOW = '2026-11-20T05:00:00.000Z';

const wallets: Wallet[] = [{ id: 'w1', name: 'Tiền mặt', type: 'cash', initialBalance: 0, balance: 0, aliases: [], color: '', icon: '', archived: false }];
const categories: Category[] = [{ id: 'c1', type: 'expense', names: { vi: 'Ăn uống', en: 'Food & drinks' }, keywords: [], icon: 'Category', color: '', isFallback: false }];

// What the server answers for a question the rules read (route "rules"): the text, the numbers behind it, its sources, 2 follow-ups.
const answer = (extra: Partial<ChatAnswer> = {}): ChatAnswer => ({
  route: 'rules',
  text: 'Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.',
  facts: [{ id: 'f1', label: 'Ăn uống 11/2026', display: '2.150.000 ₫' }],
  sources: ['Giao dịch đã xác nhận 1/11–25/11/2026'],
  followups: ['Còn tháng trước?', 'Danh mục nào nhiều nhất?'],
  remainingToday: 29,
  ...extra,
});

const turn = (id: string, question: string, extra: Partial<ThreadTurn> = {}): ThreadTurn => ({
  id,
  question,
  text: `Trả lời cho "${question}"`,
  route: 'rules',
  facts: [],
  sources: [],
  followups: [],
  createdAt: NOW,
  ...extra,
});

let thread: ThreadTurn[];
let remaining: number;
let aiOn: boolean | undefined; // `ai.on` of the thread: undefined = an older server that does not say
let chats: ChatInput[]; // every body POSTed to /assistant/chat
let threadGets: number;
let deletes: number;
let savedTransactions: unknown[];
let reply: (body: ChatInput) => Response | ChatAnswer | Promise<Response | ChatAnswer>;
let confirms: string[]; // ids POSTed to /assistant/actions/:id/confirm
let cancels: string[]; // ... and /cancel
let restores: string[]; // ids POSTed to /transactions/:id/restore (the undo after a delete)
let answerCard: (id: string, yes: boolean) => Response | ActionResult; // what the two action routes answer
let reads: { budgets: number; wallets: number; transactions: number; stats: number }; // GETs of what a confirmed card must refresh

beforeEach(() => {
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  thread = [];
  remaining = 30;
  aiOn = undefined;
  chats = [];
  threadGets = 0;
  deletes = 0;
  savedTransactions = [];
  reply = () => answer();
  confirms = [];
  cancels = [];
  restores = [];
  reads = { budgets: 0, wallets: 0, transactions: 0, stats: 0 };
  answerCard = (id, yes) => ({ id, kind: 'set_budget', status: yes ? 'done' : 'cancelled', text: 'ok' });
  const empty = { income: 0, expense: 0, net: 0, budget: null };
  server.use(
    http.get('*/api/wallets', () => {
      reads.wallets += 1;
      return HttpResponse.json(wallets);
    }),
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.get('*/api/budgets', () => {
      reads.budgets += 1;
      return HttpResponse.json([]);
    }),
    http.get('*/api/stats/summary', () => {
      reads.stats += 1;
      return HttpResponse.json(empty);
    }),
    http.get('*/api/stats/by-category', () => HttpResponse.json([])),
    http.get('*/api/stats/daily', ({ request }) => {
      const month = new URL(request.url).searchParams.get('month') ?? THIS_MONTH;
      return HttpResponse.json(Array.from({ length: 28 }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, '0')}`, income: 0, expense: 0 })));
    }),
    http.get('*/api/transactions', () => {
      reads.transactions += 1;
      return HttpResponse.json({ items: [], page: 1, limit: 20, total: 0 });
    }),
    http.post('*/api/transactions/:id/restore', ({ params }) => {
      restores.push(String(params.id));
      return HttpResponse.json({ id: params.id, status: 'confirmed', source: 'web', type: 'expense', amount: 45000, walletId: 'w1', categoryId: 'c1', occurredAt: NOW, note: 'phở', deletedAt: null });
    }),
    http.post('*/api/assistant/actions/:id/:step', ({ params }) => {
      const yes = params.step === 'confirm';
      (yes ? confirms : cancels).push(String(params.id));
      const result = answerCard(String(params.id), yes);
      return result instanceof Response ? result : HttpResponse.json(result);
    }),
    http.post('*/api/transactions', async ({ request }) => {
      const body = await request.json();
      savedTransactions.push(body);
      return HttpResponse.json({ id: `t${savedTransactions.length}`, status: 'confirmed', source: 'web', ...(body as object) }, { status: 201 });
    }),
    http.get('*/api/assistant/thread', () => {
      threadGets += 1;
      return HttpResponse.json({ turns: thread, ai: { on: aiOn, remainingToday: remaining } });
    }),
    http.delete('*/api/assistant/thread', () => {
      deletes += 1;
      thread = [];
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('*/api/assistant/chat', async ({ request }) => {
      const body = (await request.json()) as ChatInput;
      chats.push(body);
      const result = await reply(body);
      return result instanceof Response ? result : HttpResponse.json(result);
    }),
  );
});

const MONTH_HEADING = /^Tháng \d{1,2}, \d{4}$/; // the Tháng page's h1, e.g. "Tháng 11, 2026"
const failure = (status: number, code: string) => HttpResponse.json({ error: { code, message: code } }, { status });
const question = () => screen.getByRole('textbox', { name: 'Câu hỏi của bạn' });
// The mascot in the corner: it comes after the page, so it is the last "Hỏi Copilot" button.
const mascot = async (name = 'Hỏi Copilot') => (await screen.findAllByRole('button', { name })).at(-1)!;

async function openDrawer() {
  const user = userEvent.setup();
  renderApp('/');
  const opener = await mascot();
  await user.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  await within(dialog).findByRole('group', { name: 'Câu hỏi gợi ý' }); // the thread has loaded (empty)
  return { user, opener, dialog };
}

test('TC-F14-111 Copilot opens from the mascot: titled, the input is focused, 4 starter chips, a starter sends its text with the month and a requestId', async () => {
  const { user, dialog } = await openDrawer();

  expect(within(dialog).getByRole('heading', { name: 'Finance Copilot' })).toBeInTheDocument();
  expect(question()).toHaveFocus();
  expect(question()).toHaveAttribute('placeholder', 'Hỏi hoặc ghi một khoản…');
  expect(question()).toHaveAccessibleDescription('Enter để gửi, Shift+Enter để xuống dòng.');
  const starters = within(within(dialog).getByRole('group', { name: 'Câu hỏi gợi ý' })).getAllByRole('button');
  expect(starters.map((chip) => chip.textContent)).toEqual([
    'Tháng này ăn uống hết bao nhiêu?',
    'Tháng này so với tháng trước?',
    'Số dư các ví',
    'Ngân sách tháng này',
  ]);
  expect(within(dialog).getByText('Còn 30 câu hỏi hôm nay')).toBeInTheDocument();

  await user.click(within(dialog).getByRole('button', { name: 'Tháng này ăn uống hết bao nhiêu?' }));
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(chats).toHaveLength(1);
  expect(chats[0]).toEqual({ message: 'Tháng này ăn uống hết bao nhiêu?', month: THIS_MONTH, requestId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) });
  expect(within(dialog).queryByRole('group', { name: 'Câu hỏi gợi ý' })).not.toBeInTheDocument(); // the thread is not empty any more
  expect(within(dialog).getByText('Còn 29 câu hỏi hôm nay')).toBeInTheDocument(); // the server's number, not a client count
});

test('TC-F14-111 an answer shows its badge, its numbers behind a "Số liệu" button and its sources line; the thread loads oldest first', async () => {
  thread = [
    turn('a1', 'tháng này ăn uống hết bao nhiêu?', {
      text: 'Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.',
      facts: [{ id: 'f1', label: 'Ăn uống 11/2026', display: '2.150.000 ₫' }],
      sources: ['Giao dịch đã xác nhận 1/11–25/11/2026'],
      followups: ['Còn tháng trước?'],
    }),
    turn('a2', 'tóm tắt tuần này', { route: 'agent', text: 'Tuần này bạn chi ít hơn tuần trước.', followups: ['So với tháng trước?'] }),
  ];
  remaining = 28;
  renderApp('/');
  const user = userEvent.setup();
  await user.click(await mascot());
  const log = await screen.findByRole('log', { name: 'Cuộc trò chuyện' });
  await within(log).findByText('tóm tắt tuần này'); // the log is there before the thread has loaded

  const text = log.textContent ?? '';
  expect(text.indexOf('tháng này ăn uống hết bao nhiêu?')).toBeGreaterThan(-1);
  expect(text.indexOf('tháng này ăn uống hết bao nhiêu?')).toBeLessThan(text.indexOf('tóm tắt tuần này')); // oldest first
  expect(within(log).getAllByText('Theo mẫu')).toHaveLength(1); // route rules
  expect(within(log).getAllByText('AI')).toHaveLength(1); // route agent
  expect(within(log).getByText('Trả lời bởi một mô hình AI')).toBeInTheDocument(); // what "AI" means, for a screen reader
  expect(within(log).getByText('Nguồn: Giao dịch đã xác nhận 1/11–25/11/2026')).toBeInTheDocument();
  expect(screen.getByText('Còn 28 câu hỏi hôm nay')).toBeInTheDocument();

  // The numbers are a real list behind a button; the button says whether it is open.
  expect(within(log).queryByRole('list', { name: 'Số liệu' })).not.toBeInTheDocument();
  const toggle = within(log).getByRole('button', { name: 'Số liệu' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(within(within(log).getByRole('list', { name: 'Số liệu' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Ăn uống 11\/2026: 2\.150\.000\s₫$/),
  ]);

  // Follow-ups only for the newest answer, as chips above the input.
  const next = screen.getByRole('group', { name: 'Hỏi tiếp' });
  expect(within(next).getByRole('button', { name: 'So với tháng trước?' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Còn tháng trước?' })).not.toBeInTheDocument();
});

test('TC-F14-111 a follow-up chip sends its text as the next message, and the older answer loses its chips', async () => {
  const { user, dialog } = await openDrawer();
  await user.click(within(dialog).getByRole('button', { name: 'Số dư các ví' }));
  await user.click(await within(dialog).findByRole('button', { name: 'Còn tháng trước?' }));
  await waitFor(() => expect(chats.map((chat) => chat.message)).toEqual(['Số dư các ví', 'Còn tháng trước?']));
  expect(chats[0]!.requestId).not.toBe(chats[1]!.requestId); // each message is its own request
  await waitFor(() => expect(within(dialog).getAllByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toHaveLength(2));
  expect(within(dialog).getAllByRole('button', { name: 'Còn tháng trước?' })).toHaveLength(1); // only under the newest answer
});

test('TC-F14-111 Enter sends the typed question, Shift+Enter adds a line, and the input is cleared once it is answered', async () => {
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'dòng một{Shift>}{Enter}{/Shift}dòng hai');
  expect(question()).toHaveValue('dòng một\ndòng hai');
  expect(chats).toEqual([]);
  await user.keyboard('{Enter}');
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(chats[0]!.message).toBe('dòng một\ndòng hai');
  expect(question()).toHaveValue('');
});

test('TC-F14-111 a slow answer shows the pending bubble; Dừng aborts it, adds no answer and gives the question back to the input', async () => {
  reply = () => delay('infinite') as never;
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'tháng này tiêu bao nhiêu?{Enter}');

  const pending = await within(dialog).findByText('Đang trả lời…');
  expect(pending.closest('[aria-busy="true"]')).not.toBeNull();
  await user.click(within(dialog).getByRole('button', { name: 'Dừng' }));

  await waitFor(() => expect(within(dialog).queryByText('Đang trả lời…')).not.toBeInTheDocument());
  expect(within(dialog).queryByRole('button', { name: 'Dừng' })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument(); // a stop is not an error
  expect(question()).toHaveValue('tháng này tiêu bao nhiêu?');
  expect(within(dialog).queryByText(/Tháng 11 bạn chi/)).not.toBeInTheDocument();
});

test('TC-F14-111 Xoá calls DELETE /assistant/thread, empties the drawer to its starter chips and keeps the count', async () => {
  thread = [turn('a1', 'số dư các ví')];
  remaining = 27;
  renderApp('/');
  const user = userEvent.setup();
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('Trả lời cho "số dư các ví"')).toBeInTheDocument();

  await user.click(within(dialog).getByRole('button', { name: 'Xoá cuộc trò chuyện' }));
  await waitFor(() => expect(deletes).toBe(1));
  expect(await within(dialog).findByRole('group', { name: 'Câu hỏi gợi ý' })).toBeInTheDocument();
  expect(within(dialog).queryByText('Trả lời cho "số dư các ví"')).not.toBeInTheDocument();
  expect(within(dialog).getByText('Còn 27 câu hỏi hôm nay')).toBeInTheDocument(); // clearing gives no question back (docs/02 §2.11.6)
});

test('TC-F14-111 a capture typed in the drawer shows the preview card and saves nothing until Lưu is pressed; the card then says it saved', async () => {
  reply = () => ({
    route: 'capture',
    capture: {
      drafts: [{ type: 'expense', amount: 45_000, walletId: 'w1', categoryId: 'c1', occurredAt: NOW, note: 'phở', hints: [{ code: 'duplicate' }] }],
      noAmountLines: [],
      truncated: false,
    },
    remainingToday: 30,
  });
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'phở 45k{Enter}');

  const card = await within(dialog).findByRole('group', { name: 'Giao dịch từ câu này' });
  expect(card).toHaveTextContent(/−45\.000\s₫/);
  expect(card).toHaveTextContent('Ăn uống');
  expect(card).toHaveTextContent('Tiền mặt');
  expect(card).toHaveTextContent('Giống một khoản Ăn uống vừa nhập trong 10 phút qua. Nhập trùng?');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(savedTransactions).toEqual([]); // typing and sending save nothing

  await user.click(within(card).getByRole('button', { name: 'Lưu' }));
  expect(await within(dialog).findByText('Đã lưu giao dịch: 1')).toBeInTheDocument();
  expect(savedTransactions).toEqual([{ type: 'expense', amount: 45_000, walletId: 'w1', categoryId: 'c1', occurredAt: NOW, note: 'phở' }]); // hints are not data
  expect(within(card).queryByRole('button', { name: 'Lưu' })).not.toBeInTheDocument(); // one press, one save
  expect(within(dialog).getByText('Còn 30 câu hỏi hôm nay')).toBeInTheDocument(); // a capture is not a question
});

test('TC-F14-111 a capture with a wallet or category missing, or a line with no amount, cannot be saved from the card', async () => {
  reply = () => ({
    route: 'capture',
    capture: { drafts: [{ type: 'expense', amount: 45_000, walletId: null, categoryId: 'c1', occurredAt: NOW, note: 'phở' }], noAmountLines: [2], truncated: false },
    remainingToday: 30,
  });
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'phở 45k{Shift>}{Enter}{/Shift}cafe{Enter}');
  const card = await within(dialog).findByRole('group', { name: 'Giao dịch từ câu này' });
  expect(card).toHaveTextContent('Dòng 2 không có số tiền. Hãy sửa hoặc xoá dòng đó rồi lưu.');
  expect(within(card).getByRole('button', { name: 'Lưu' })).toBeDisabled();
  expect(card).toHaveTextContent('Chưa có ví');
  expect(savedTransactions).toEqual([]);
});

test('TC-F14-111 Esc closes the drawer and focus goes back to the button that opened it; a finished answer is announced once, and loading the thread announces nothing', async () => {
  thread = [turn('a1', 'số dư các ví', { text: 'Tổng số dư: 1.000.000 ₫' })];
  const { user, opener, dialog } = await (async () => {
    const user = userEvent.setup();
    renderApp('/');
    const opener = await mascot();
    await user.click(opener);
    return { user, opener, dialog: await screen.findByRole('dialog', { name: 'Finance Copilot' }) };
  })();
  await within(dialog).findByText('Tổng số dư: 1.000.000 ₫');
  const live = within(dialog).getByRole('status'); // the one visually hidden polite live region
  expect(live).toHaveTextContent(''); // the reloaded thread is not read out

  await user.type(question(), 'tháng này ăn uống hết bao nhiêu?{Enter}');
  await within(dialog).findAllByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.');
  await waitFor(() => expect(live).toHaveTextContent('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.'));
  expect(within(dialog).getAllByRole('status')).toHaveLength(1);
  expect(screen.getByRole('log', { name: 'Cuộc trò chuyện' })).toHaveAttribute('aria-live', 'off'); // the live region speaks, so the list does not read it twice

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Finance Copilot' })).not.toBeInTheDocument());
  expect(opener).toHaveFocus();
});

test('TC-F14-111 the close button closes the drawer; reopening loads the thread again', async () => {
  const { user, opener, dialog } = await openDrawer();
  expect(threadGets).toBe(1);
  await user.click(within(dialog).getByRole('button', { name: 'Đóng' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(opener).toHaveFocus();
  thread = [turn('a1', 'số dư các ví')];
  await user.click(opener);
  expect(await screen.findByText('Trả lời cho "số dư các ví"')).toBeInTheDocument();
  expect(threadGets).toBe(2);
});

test('TC-F14-111 the drawer is in English for an English user: button, title, starters, count, badge', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  thread = [turn('a1', 'wallet balances', { text: 'Total balance: 1,000,000 ₫', sources: ['Wallets 25/11/2026'] })];
  remaining = 1;
  renderApp('/');
  const user = userEvent.setup();
  await user.click(await mascot('Ask Copilot'));
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('Total balance: 1,000,000 ₫')).toBeInTheDocument();
  expect(within(dialog).getByText('Template')).toBeInTheDocument();
  expect(within(dialog).getByText('Source: Wallets 25/11/2026')).toBeInTheDocument();
  expect(within(dialog).getByText('1 question left today')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Your question' })).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Clear the conversation' }));
  expect(await within(dialog).findByRole('group', { name: 'Suggested questions' })).toBeInTheDocument();
});

// ---- drawer errors (docs/05 §5.10.1 "States that are not an answer") ----

test('TC-F14-112 the agent is down (503 AGENT_UNAVAILABLE): an error bubble announced once, the question stays in the input, Thử lại resends the same requestId', async () => {
  reply = () => failure(503, 'AGENT_UNAVAILABLE');
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'số dư các ví{Enter}');

  const bubble = await within(dialog).findByText('Trợ lý đang bận bảo trì, thử lại sau');
  expect(bubble).toBeInTheDocument();
  expect(within(dialog).getByText('Trang Hôm nay và Giao dịch vẫn hiện số liệu của bạn.')).toBeInTheDocument();
  expect(question()).toHaveValue('số dư các ví');
  expect(within(dialog).getByRole('status')).toHaveTextContent('Trợ lý đang bận bảo trì, thử lại sau');
  expect(within(dialog).getByText('Còn 30 câu hỏi hôm nay')).toBeInTheDocument(); // a failed turn changes no number

  reply = () => answer(); // the agent is back
  await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }));
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(chats).toHaveLength(2);
  expect(chats[1]).toEqual(chats[0]); // the same message, month and requestId: a question the server answered is not answered twice
  expect(within(dialog).queryByText('Trợ lý đang bận bảo trì, thử lại sau')).not.toBeInTheDocument();
  expect(question()).toHaveValue('');
});

test('TC-F14-112 the agent is busy (503 AGENT_BUSY) shows its own text with Thử lại', async () => {
  reply = () => failure(503, 'AGENT_BUSY');
  const { user, dialog } = await openDrawer();
  await user.click(within(dialog).getByRole('button', { name: 'Số dư các ví' }));
  expect(await within(dialog).findByText('Trợ lý đang trả lời nhiều người, thử lại sau vài giây')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
  expect(within(dialog).queryByText('Trang Hôm nay và Giao dịch vẫn hiện số liệu của bạn.')).not.toBeInTheDocument();
  expect(question()).toHaveValue('Số dư các ví'); // a chip's question also waits in the input
});

test('TC-F14-112 a network error and an HTML 502 show the same bubble as service down', async () => {
  reply = () => HttpResponse.error();
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'số dư các ví{Enter}');
  expect(await within(dialog).findByText('Trợ lý đang bận bảo trì, thử lại sau')).toBeInTheDocument();

  reply = () => new HttpResponse('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
  await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }));
  await waitFor(() => expect(chats).toHaveLength(2));
  expect(await within(dialog).findByText('Trợ lý đang bận bảo trì, thử lại sau')).toBeInTheDocument();
  expect(within(dialog).getAllByText('Trợ lý đang bận bảo trì, thử lại sau')).toHaveLength(1); // the new bubble replaces the old one
});

test('TC-F14-112 Thử lại after a 409 DUPLICATE (the server had answered) reloads the thread instead of showing an error', async () => {
  reply = (body) => {
    if (chats.length === 1) return failure(503, 'AGENT_UNAVAILABLE');
    thread = [turn('a1', body.message, { text: 'Câu trả lời đã có sẵn' })]; // the first attempt did get answered
    return failure(409, 'DUPLICATE');
  };
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'số dư các ví{Enter}');
  await within(dialog).findByText('Trợ lý đang bận bảo trì, thử lại sau');
  const before = threadGets;

  await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }));
  expect(await within(dialog).findByText('Câu trả lời đã có sẵn')).toBeInTheDocument();
  expect(threadGets).toBe(before + 1);
  expect(chats[1]!.requestId).toBe(chats[0]!.requestId);
  expect(within(dialog).queryByText('Câu hỏi này đã được gửi rồi.')).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
});

test('TC-F14-112 an error that is not the agent (400) shows the server message and no Thử lại', async () => {
  reply = () => failure(422, 'NO_AMOUNT_FOUND');
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'phở{Shift>}{Enter}{/Shift}cafe{Enter}');
  expect(await within(dialog).findByText('Không tìm thấy số tiền. Ví dụ: "phở 45k".')).toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
});

test('TC-F14-112 at the cap the drawer says so in place of the hint and still sends: a question gets the cap answer, a capture still gets its card', async () => {
  remaining = 0;
  reply = (body) =>
    body.message === 'phở 45k'
      ? { route: 'capture', capture: { drafts: [{ type: 'expense', amount: 45_000, walletId: 'w1', categoryId: 'c1', occurredAt: NOW, note: 'phở' }], noAmountLines: [], truncated: false }, remainingToday: 0 }
      : { route: 'capped', text: 'Hôm nay bạn đã hỏi đủ 30 câu', facts: [], sources: [], followups: [], remainingToday: 0 };
  const { user, dialog } = await openDrawer();
  expect(within(dialog).getByText('Hôm nay bạn đã hỏi đủ 30 câu, mai hỏi tiếp nhé')).toBeInTheDocument();
  expect(within(dialog).getByText('Lệnh /today và /month trong Telegram và Zalo vẫn dùng được.')).toBeInTheDocument();
  expect(within(dialog).getByText('Còn 0 câu hỏi hôm nay')).toBeInTheDocument(); // the count is shown whenever the drawer is open
  expect(question()).toHaveAccessibleDescription(/Hôm nay bạn đã hỏi đủ 30 câu/); // it replaces the key hint

  await user.type(question(), 'số dư các ví{Enter}');
  expect(await within(dialog).findByText('Hôm nay bạn đã hỏi đủ 30 câu')).toBeInTheDocument(); // the agent's cap line
  expect(within(dialog).getByText('Theo mẫu')).toBeInTheDocument();

  await user.type(question(), 'phở 45k{Enter}');
  expect(await within(dialog).findByRole('group', { name: 'Giao dịch từ câu này' })).toBeInTheDocument();
});

test('TC-F14-112 a thread that does not load says so with Thử lại, which loads it again; asking still works meanwhile', async () => {
  let failing = true;
  server.use(
    http.get('*/api/assistant/thread', () => {
      threadGets += 1;
      return failing ? failure(500, 'INTERNAL') : HttpResponse.json({ turns: [turn('a1', 'số dư các ví')], ai: { remainingToday: 12 } });
    }),
  );
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('Không tải được các câu hỏi trước đó.')).toBeInTheDocument();
  expect(within(dialog).queryByText(/câu hỏi hôm nay/)).not.toBeInTheDocument(); // no made-up count

  failing = false;
  await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }));
  expect(await within(dialog).findByText('Trả lời cho "số dư các ví"')).toBeInTheDocument();
  expect(within(dialog).getByText('Còn 12 câu hỏi hôm nay')).toBeInTheDocument();
  expect(within(dialog).queryByText('Không tải được các câu hỏi trước đó.')).not.toBeInTheDocument();
  expect(threadGets).toBe(2);
});

test('TC-F14-112 an answer still shows when the thread did not load, and a language switch changes an error bubble that is on screen', async () => {
  server.use(http.get('*/api/assistant/thread', () => failure(500, 'INTERNAL')));
  reply = (body) => (body.message === 'số dư các ví' ? answer() : failure(503, 'AGENT_UNAVAILABLE'));
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  await user.type(await within(dialog).findByRole('textbox', { name: 'Câu hỏi của bạn' }), 'số dư các ví{Enter}');
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument(); // the cache is started by the answer
  expect(within(dialog).getByText('Còn 29 câu hỏi hôm nay')).toBeInTheDocument();

  await user.type(within(dialog).getByRole('textbox', { name: 'Câu hỏi của bạn' }), 'câu khác{Enter}');
  expect(await within(dialog).findByText('Trợ lý đang bận bảo trì, thử lại sau')).toBeInTheDocument();
  await act(() => i18n.changeLanguage('en')); // BUG-031: keys and errors are in state, text is made at render
  expect(await within(dialog).findByText('The assistant is under maintenance, please try again later')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});

test('TC-F14-112 the error bubbles are in English for an English user', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  reply = () => failure(503, 'AGENT_UNAVAILABLE');
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  await user.type(await within(dialog).findByRole('textbox', { name: 'Your question' }), 'wallet balances{Enter}');
  expect(await within(dialog).findByText('The assistant is under maintenance, please try again later')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});

// ---- ask-back (docs/02 §2.11.3: the agent asks "which one?" with numbered options) ----

const askBack = (extra: Partial<ChatAnswer> = {}): ChatAnswer =>
  answer({
    text: 'Bạn muốn hỏi ý nào?\n1. Thu chi theo kỳ · tháng này\n2. Chi theo danh mục · Ăn uống\nTrả lời 1-2 trong 10 phút.',
    facts: [],
    sources: [],
    followups: [],
    card: {
      kind: 'ask_back',
      options: [
        { n: 1, label: 'Thu chi theo kỳ · tháng này' },
        { n: 2, label: 'Chi theo danh mục · Ăn uống' },
      ],
    },
    ...extra,
  });

test('TC-F14-113 an ask-back answer shows each option as a button with its full label; pressing one sends its number as the next message', async () => {
  reply = (body) => (body.message === 'chi tiêu' ? askBack() : answer({ text: 'Ăn uống tháng này: 2.150.000 ₫' }));
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'chi tiêu{Enter}');

  const choices = await within(dialog).findByRole('group', { name: 'Chọn một ý' });
  expect(within(choices).getAllByRole('button').map((button) => button.textContent)).toEqual(['Thu chi theo kỳ · tháng này', 'Chi theo danh mục · Ăn uống']);
  await user.click(within(choices).getByRole('button', { name: 'Chi theo danh mục · Ăn uống' }));

  await waitFor(() => expect(chats.map((chat) => chat.message)).toEqual(['chi tiêu', '2']));
  expect(await within(dialog).findByText('Ăn uống tháng này: 2.150.000 ₫')).toBeInTheDocument();
  expect(within(dialog).queryByRole('group', { name: 'Chọn một ý' })).not.toBeInTheDocument(); // answered: the buttons go
  expect(within(dialog).queryByRole('group', { name: 'Giao dịch từ câu này' })).not.toBeInTheDocument();
});

test('TC-F14-113 an ask-back that comes back with the reloaded thread shows its buttons too; only the newest one has them', async () => {
  const oldAsk = turn('a1', 'chi tiêu', { text: 'Bạn muốn hỏi ý nào?\n1. Cũ\n2. Cũ hơn', card: { kind: 'ask_back', options: [{ n: 1, label: 'Cũ' }, { n: 2, label: 'Cũ hơn' }] } });
  const newAsk = turn('a2', 'ngân sách', {
    text: 'Bạn muốn hỏi ý nào?\n1. Ngân sách tháng này\n2. Ngân sách ăn uống',
    card: { kind: 'ask_back', options: [{ n: 1, label: 'Ngân sách tháng này' }, { n: 2, label: 'Ngân sách ăn uống' }] },
  });
  thread = [oldAsk, newAsk];
  renderApp('/');
  const user = userEvent.setup();
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });

  await user.click(await within(dialog).findByRole('button', { name: 'Ngân sách ăn uống' }));
  await waitFor(() => expect(chats.map((chat) => chat.message)).toEqual(['2']));
  expect(within(dialog).queryByRole('button', { name: 'Cũ hơn' })).not.toBeInTheDocument(); // a stale ask-back is not pressable
});

test('TC-F14-113 a typed 2 is sent as a plain message and never becomes a capture card or a saved transaction', async () => {
  reply = (body) => (body.message === 'chi tiêu' ? askBack() : answer({ text: 'Ăn uống tháng này: 2.150.000 ₫' }));
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'chi tiêu{Enter}');
  await within(dialog).findByRole('group', { name: 'Chọn một ý' });

  await user.type(question(), '2{Enter}');
  expect(await within(dialog).findByText('Ăn uống tháng này: 2.150.000 ₫')).toBeInTheDocument();
  expect(chats.map((chat) => chat.message)).toEqual(['chi tiêu', '2']);
  expect(within(dialog).queryByRole('group', { name: 'Giao dịch từ câu này' })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Lưu' })).not.toBeInTheDocument();
  expect(savedTransactions).toEqual([]);
});

test('TC-F14-113 a lapsed ask-back answers "Câu hỏi đã hết hạn" as a normal answer with no buttons and no card', async () => {
  reply = (body) => (body.message === '2' ? answer({ text: 'Câu hỏi đã hết hạn, hãy hỏi lại', facts: [], sources: [], followups: [] }) : askBack());
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'chi tiêu{Enter}');
  await within(dialog).findByRole('group', { name: 'Chọn một ý' });
  await user.type(question(), '2{Enter}');
  expect(await within(dialog).findByText('Câu hỏi đã hết hạn, hãy hỏi lại')).toBeInTheDocument();
  expect(within(dialog).queryByRole('group', { name: 'Giao dịch từ câu này' })).not.toBeInTheDocument();
  expect(savedTransactions).toEqual([]);
});

test('TC-F14-113 the ask-back buttons have English labels too and send their number', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  thread = [turn('a1', 'spending', { text: 'Which one do you mean?\n1. Income and spending\n2. Spending by category', card: { kind: 'ask_back', options: [{ n: 1, label: 'Income and spending' }, { n: 2, label: 'Spending by category' }] } })];
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  const choices = await screen.findByRole('group', { name: 'Pick one' });
  await user.click(within(choices).getByRole('button', { name: 'Income and spending' }));
  await waitFor(() => expect(chats.map((chat) => chat.message)).toEqual(['1']));
});

// ---- the budget tip ----

const tipTurn = (id: string, extra: Partial<ThreadTurn> = {}) =>
  turn(id, 'sao tháng này tiêu nhiều vậy?', { text: 'Gợi ý: Đi lại chưa có ngân sách; gợi ý đặt 750.000 ₫/tháng', card: { kind: 'budget_tip', categoryId: 'c1', limit: 750000 }, ...extra });

test('TC-F14-208 a budget tip answer has a link to the Tháng page and no button that writes; the link closes Copilot and opens /month', async () => {
  reply = () => answer({ text: 'Gợi ý: Đi lại chưa có ngân sách; gợi ý đặt 750.000 ₫/tháng', facts: [], sources: [], followups: [], card: { kind: 'budget_tip', categoryId: 'c1', limit: 750000 } });
  const { user, dialog } = await openDrawer();
  await user.type(question(), 'sao tháng này tiêu nhiều vậy?{Enter}');
  const link = await within(dialog).findByRole('link', { name: 'Đặt hạn mức ở trang Tháng' });
  expect(link).toHaveAttribute('href', '/month');
  expect(within(dialog).queryByRole('button', { name: /Đặt \d|Đồng ý/ })).not.toBeInTheDocument(); // one tap on a tip never writes (D24)
  await user.click(link);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Finance Copilot' })).not.toBeInTheDocument());
  expect(await screen.findByRole('heading', { level: 1, name: MONTH_HEADING })).toBeInTheDocument();
});

test('TC-F14-208 the tip link is on a reloaded thread too (every tip, not only the newest), and in English; an answer with another card has none', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  thread = [tipTurn('a1'), tipTurn('a2', { card: { kind: 'ask_back', options: [{ n: 1, label: 'One' }] } }), tipTurn('a3')];
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findAllByRole('link', { name: 'Set a limit on the Month page' })).toHaveLength(2);
});

// ---- starters ----

const skillFiles = import.meta.glob<string>('../../../../agent/skills/*.yaml', { query: '?raw', import: 'default', eager: true });

test('TC-F14-114 every Vietnamese starter chip is an example of a skill that ships in agent/skills', async () => {
  const examples = Object.values(skillFiles).flatMap((yaml) => {
    const block = yaml.split(/^examples:\s*$/m)[1]?.split(/^\S/m)[0] ?? '';
    return [...block.matchAll(/^\s+-\s+"?(.+?)"?\s*$/gm)].map((match) => match[1]!);
  });
  expect(examples.length).toBeGreaterThanOrEqual(24); // 8 skills with 3 examples each: the files were found
  const same = (a: string, b: string) => a.replace(/[?!.]$/, '').toLowerCase() === b.replace(/[?!.]$/, '').toLowerCase();
  const { user, dialog } = await openDrawer();
  void user;
  const starters = within(within(dialog).getByRole('group', { name: 'Câu hỏi gợi ý' })).getAllByRole('button');
  expect(starters).toHaveLength(4);
  for (const chip of starters) expect(examples.some((example) => same(example, chip.textContent ?? '')), `"${chip.textContent}" is no skill example`).toBe(true);
});

// ---- the model-off lines (docs/05 §5.10.1, T64) ----

test('TC-F14-229 the user\'s own "Trợ lý" off: a quiet line under the title says answers follow templates, with a link to Settings that closes the drawer; questions are still sent', async () => {
  aiOn = false;
  resetFake({ ...LAN, assistantOn: false }, true);
  server.use(http.get('*/api/sessions', () => HttpResponse.json([]))); // the Settings page the link opens
  const { user, dialog } = await openDrawer();

  const line = await within(dialog).findByText(/Trợ lý AI đang tắt, chỉ trả lời theo mẫu/);
  expect(line).toHaveTextContent('Trợ lý AI đang tắt, chỉ trả lời theo mẫu');
  expect(within(dialog).queryByText(/đang tạm tắt/)).not.toBeInTheDocument();
  const link = within(line).getByRole('link', { name: 'Bật lại trong Cài đặt' });
  expect(link).toHaveAttribute('href', '/settings#copilot');

  await user.type(question(), 'tháng này tiêu bao nhiêu?{Enter}');
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument(); // still answered, by a template
  expect(within(dialog).getByText('Theo mẫu')).toBeInTheDocument();

  await user.click(link);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Finance Copilot' })).not.toBeInTheDocument());
  expect(await screen.findByRole('heading', { level: 1, name: 'Cài đặt' })).toBeInTheDocument();
});

test('TC-F14-229 the model off for everyone (the admin switch, or the agent has no key): the same line without the Settings link and with "tạm tắt"; the user\'s switch being on makes no difference', async () => {
  aiOn = false; // LAN has assistantOn true
  const { dialog } = await openDrawer();
  expect(await within(dialog).findByText('Trợ lý AI đang tạm tắt, chỉ trả lời theo mẫu')).toBeInTheDocument();
  expect(within(dialog).queryByText(/đang tắt, chỉ trả lời/)).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
});

test('TC-F14-229 no model-off line when ai.on is true, or when an older server does not send it', async () => {
  aiOn = true;
  const first = await openDrawer();
  expect(first.dialog).not.toHaveTextContent(/Trợ lý AI đang/);
  await first.user.click(within(first.dialog).getByRole('button', { name: 'Đóng' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Finance Copilot' })).not.toBeInTheDocument());
  cleanup();

  aiOn = undefined;
  resetFake({ ...LAN, assistantOn: false }, true); // even with the user's switch off: the server's `on` decides
  const second = await openDrawer();
  expect(second.dialog).not.toHaveTextContent(/Trợ lý AI đang/);
});

test('TC-F14-229 the model-off lines in English', async () => {
  aiOn = false;
  resetFake({ ...LAN, language: 'en', assistantOn: false }, true);
  const user = userEvent.setup();
  const first = renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  let dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText(/The AI assistant is off: answers follow templates only/)).toBeInTheDocument();
  expect(within(dialog).getByRole('link', { name: 'Turn it on in Settings' })).toHaveAttribute('href', '/settings#copilot');
  first.unmount();

  resetFake({ ...LAN, language: 'en' }, true);
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('The AI assistant is off for now: answers follow templates only')).toBeInTheDocument();
  expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
});

// ---- one model: no picker, the Claude line, the badge (docs/02 §2.15, T91) ----

test('TC-F18-40 the chat bar has the question box and the send button and nothing else: no model select, no consent dialog, and nothing asks the server for a model list', async () => {
  const asked: string[] = [];
  const listener = ({ request }: { request: Request }) => void asked.push(new URL(request.url).pathname);
  server.events.on('request:start', listener);
  const { user, dialog } = await openDrawer();
  expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
  expect(within(dialog).queryByText(/Mô hình trả lời|Tự động|Qwen/)).not.toBeInTheDocument();
  expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
  await user.type(question(), 'tháng này tiêu bao nhiêu?{Enter}');
  expect(await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: /Gửi tới Anthropic/ })).not.toBeInTheDocument();
  expect(asked.filter((path) => path.includes('/assistant/models'))).toEqual([]);
  server.events.removeListener('request:start', listener);
});

test('TC-F18-41 the drawer says under its title that the answers are made by Claude (Anthropic), in Vietnamese and English, and not while the model is off', async () => {
  aiOn = true;
  const first = await openDrawer();
  expect(await within(first.dialog).findByText('Trả lời do Claude (Anthropic) tạo từ số liệu của bạn.')).toBeInTheDocument();
  cleanup();

  aiOn = false; // the model is off: the answers are templates, so the line would be untrue
  const off = await openDrawer();
  expect(await within(off.dialog).findByText(/Trợ lý AI đang tạm tắt/)).toBeInTheDocument();
  expect(within(off.dialog).queryByText(/Claude/)).not.toBeInTheDocument();
  cleanup();

  aiOn = undefined; // an older server does not say: the model is taken as on
  resetFake({ ...LAN, language: 'en' }, true);
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(await within(dialog).findByText('Answers are made by Claude (Anthropic) from your own figures.')).toBeInTheDocument();
});

test('TC-F18-44 a model answer shows "AI · Haiku" with its description for a screen reader; an answer a model no longer in use gave (model null) shows the plain "AI"; there is no Qwen badge', async () => {
  thread = [
    turn('h1', 'câu một', { route: 'agent', model: 'haiku', text: 'Trả lời của Haiku.' }),
    turn('o1', 'câu hai', { route: 'agent', model: null, text: 'Trả lời cũ.' }),
    turn('t1', 'câu ba', { route: 'rules', model: null }),
  ];
  renderApp('/');
  await userEvent.setup().click(await mascot());
  const log = await screen.findByRole('log', { name: 'Cuộc trò chuyện' });
  await within(log).findByText('Trả lời cũ.');
  expect(within(log).getByText('AI · Haiku')).toBeInTheDocument();
  expect(within(log).getByText('Trả lời bởi Claude Haiku 5.5 của Anthropic')).toBeInTheDocument();
  expect(within(log).getAllByText('AI')).toHaveLength(1);
  expect(within(log).getAllByText('Theo mẫu')).toHaveLength(1);
  expect(log).not.toHaveTextContent(/Qwen/);
});

// ---- the confirm card of a change the model proposed (C3, docs/05 §5.10.1; docs/07 *action card*) ----

const BUDGET_SUMMARY = 'Đặt ngân sách Ăn uống tháng 11/2026: 600.000 ₫';
const BUDGET: Action = { id: 'act1', kind: 'set_budget', args: { categoryId: 'c1', month: '2026-11', limit: 600000 }, summary: BUDGET_SUMMARY, state: 'pending' };
const DELETE: Action = { id: 'act2', kind: 'delete_transaction', args: { id: 't9' }, summary: 'Xoá giao dịch: phở 45.000 ₫', state: 'pending' };
const proposal = (action: Action) =>
  answer({ route: 'agent', text: `Mình đề xuất: ${action.summary}\nChưa có gì thay đổi cho đến khi bạn xác nhận (thẻ hết hạn sau 10 phút).`, facts: [], sources: [], followups: [], action });
const cardGroup = (dialog: HTMLElement) => within(dialog).findByRole('group', { name: 'Đề xuất của Copilot' });
// A card that was answered is drawn again when the thread loads: the text may be found on the card that is about to be replaced. Looking and checking happen in one go.
const seen = (dialog: HTMLElement, text: string) => waitFor(() => expect(within(dialog).getByText(text)).toBeInTheDocument());
const yesName = (summary: string) => `Đồng ý: ${summary}`;
const noName = (summary: string) => `Không, giữ nguyên: ${summary}`;

async function askForCard(action: Action) {
  reply = () => proposal(action);
  const opened = await openDrawer();
  await opened.user.type(question(), '? đặt ngân sách ăn uống 600k{Enter}');
  return { ...opened, card: await cardGroup(opened.dialog) };
}

test('TC-F14-269 an answer with an action shows its summary and two buttons that say the action in full; nothing is sent until one is pressed', async () => {
  const { dialog, card } = await askForCard(BUDGET);
  expect(within(card).getByText(BUDGET_SUMMARY)).toBeInTheDocument();
  const yes = within(card).getByRole('button', { name: yesName(BUDGET_SUMMARY) });
  const no = within(card).getByRole('button', { name: noName(BUDGET_SUMMARY) });
  expect(yes).toHaveTextContent('Đồng ý'); // the visible text is the start of the accessible name (WCAG 2.5.3)
  expect(no).toHaveTextContent('Không');
  expect(within(within(dialog).getByRole('log')).getByText(/Chưa có gì thay đổi cho đến khi bạn xác nhận/)).toBeInTheDocument();
  expect(confirms).toEqual([]);
  expect(cancels).toEqual([]);
});

test('TC-F14-269 Đồng ý confirms the card, shows it done, removes the buttons and refetches budgets, stats, transactions, wallets and the thread', async () => {
  answerCard = (id) => {
    thread = [turn('t1', '? đặt ngân sách ăn uống 600k', { route: 'agent', text: 'Mình đề xuất', action: { ...BUDGET, state: 'done' } }), turn('t2', '', { question: null, text: 'Đã xong: Đặt ngân sách Ăn uống\nNgân sách Ăn uống: 600.000 ₫' })];
    return { id, kind: 'set_budget', status: 'done', text: 'Đã xong' };
  };
  const { user, dialog, card } = await askForCard(BUDGET);
  const before = { ...reads, thread: threadGets };

  await user.click(within(card).getByRole('button', { name: yesName(BUDGET_SUMMARY) }));

  expect(await within(dialog).findByText('Ngân sách Ăn uống: 600.000 ₫', { exact: false })).toBeInTheDocument(); // the thread loaded again, with the agent's reply
  const group = within(dialog).getByRole('group', { name: 'Đề xuất của Copilot' });
  expect(within(group).getByRole('status')).toHaveTextContent('Đã xong.');
  expect(within(group).queryByRole('button')).not.toBeInTheDocument();
  expect(confirms).toEqual(['act1']);
  expect(cancels).toEqual([]);
  await waitFor(() => {
    expect(reads.budgets).toBeGreaterThan(before.budgets);
    expect(reads.wallets).toBeGreaterThan(before.wallets);
    expect(reads.transactions).toBeGreaterThan(before.transactions);
    expect(reads.stats).toBeGreaterThan(before.stats);
    expect(threadGets).toBeGreaterThan(before.thread);
  });
});

test('TC-F14-269 two presses on Đồng ý before the page has redrawn send one request', async () => {
  const { card } = await askForCard(BUDGET);
  const yes = within(card).getByRole('button', { name: yesName(BUDGET_SUMMARY) });
  fireEvent.click(yes);
  fireEvent.click(yes); // the second lands while the first is still on its way
  await waitFor(() => expect(confirms).toEqual(['act1']));
  await waitFor(() => expect(cancels).toEqual([]));
});

for (const [status, code, text] of [
  [404, 'NOT_FOUND', 'Thao tác này đã hết hạn hoặc không còn hiệu lực.'],
  [409, 'ACTION_DONE', 'Thao tác này đã được xử lý rồi.'],
  [422, 'ACTION_FAILED', 'Chưa thực hiện được: danh mục hoặc giao dịch trong thao tác này không còn nữa.'],
  [500, 'INTERNAL', 'Máy chủ gặp sự cố. Vui lòng thử lại sau.'],
] as const) {
  test(`TC-F14-269 a card whose confirm answers ${status} ${code} shows "${text}" and loses its buttons`, async () => {
    answerCard = () => failure(status, code);
    const { user, dialog, card } = await askForCard(BUDGET);
    const before = { ...reads };
    await user.click(within(card).getByRole('button', { name: yesName(BUDGET_SUMMARY) }));
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
    expect(within(await cardGroup(dialog)).queryByRole('button')).not.toBeInTheDocument();
    expect(reads).toEqual(before); // nothing changed, so nothing is refetched
  });
}

test('TC-F14-269 Không cancels the card: "Đã huỷ", no write, buttons gone, and only the thread is refetched', async () => {
  answerCard = (id) => {
    thread = [turn('t1', '? đặt ngân sách ăn uống 600k', { route: 'agent', text: 'Mình đề xuất', action: { ...BUDGET, state: 'cancelled' } })]; // what the server's thread says after the Không
    return { id, kind: 'set_budget', status: 'cancelled', text: 'Đã huỷ' };
  };
  const { user, dialog, card } = await askForCard(BUDGET);
  const before = { ...reads, thread: threadGets };
  await user.click(within(card).getByRole('button', { name: noName(BUDGET_SUMMARY) }));
  await seen(dialog, 'Đã huỷ, không có gì thay đổi.');
  await waitFor(() => expect(threadGets).toBeGreaterThan(before.thread));
  expect(within(await cardGroup(dialog)).queryByRole('button')).not.toBeInTheDocument();
  expect(cancels).toEqual(['act1']);
  expect(confirms).toEqual([]);
  expect({ budgets: reads.budgets, wallets: reads.wallets, transactions: reads.transactions, stats: reads.stats }).toEqual({ budgets: before.budgets, wallets: before.wallets, transactions: before.transactions, stats: before.stats });
});

test('TC-F14-269 a confirmed delete shows the undo snackbar, which restores the transaction; the card says it is done', async () => {
  answerCard = (id) => {
    thread = [turn('t1', '? xoá khoản phở hôm qua', { route: 'agent', text: 'Mình đề xuất', action: { ...DELETE, state: 'done' } })]; // what the server's thread says after the confirm
    return { id, kind: 'delete_transaction', status: 'done', text: 'Đã xong' };
  };
  const { user, dialog, card } = await askForCard(DELETE);
  await user.click(within(card).getByRole('button', { name: yesName(DELETE.summary) }));
  await seen(dialog, 'Đã xong.');

  const undo = await screen.findByRole('button', { name: 'Hoàn tác' });
  expect(await screen.findByText('Đã xoá giao dịch')).toBeInTheDocument();
  await user.click(undo);
  await waitFor(() => expect(restores).toEqual(['t9']));
  expect(await screen.findByText('Đã khôi phục giao dịch')).toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Hoàn tác' })).not.toBeInTheDocument();
});

test('TC-F14-269 a confirmed budget has no undo snackbar', async () => {
  answerCard = (id) => {
    thread = [turn('t1', '? đặt ngân sách ăn uống 600k', { route: 'agent', text: 'Mình đề xuất', action: { ...BUDGET, state: 'done' } })];
    return { id, kind: 'set_budget', status: 'done', text: 'Đã xong' };
  };
  const { user, dialog, card } = await askForCard(BUDGET);
  await user.click(within(card).getByRole('button', { name: yesName(BUDGET_SUMMARY) }));
  await seen(dialog, 'Đã xong.');
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).not.toBeInTheDocument();
});

test('TC-F14-269 a reloaded thread shows each card in its state: pending has the buttons, done, cancelled and expired have their line and none', async () => {
  thread = [
    turn('a1', '? đặt ngân sách ăn uống 600k', { route: 'agent', text: 'Mình đề xuất 1', action: { ...BUDGET, id: 'p', state: 'pending' } }),
    turn('a2', '? đặt ngân sách đi lại 900k', { route: 'agent', text: 'Mình đề xuất 2', action: { ...BUDGET, id: 'd', summary: 'Đã làm rồi', state: 'done' } }),
    turn('a3', '? đặt ngân sách nhà ở 2tr', { route: 'agent', text: 'Mình đề xuất 3', action: { ...BUDGET, id: 'c', summary: 'Đã bỏ', state: 'cancelled' } }),
    turn('a4', '? đặt ngân sách khác 1tr', { route: 'agent', text: 'Mình đề xuất 4', action: { ...BUDGET, id: 'e', summary: 'Quá hạn', state: 'expired' } }),
  ];
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  const groups = await within(dialog).findAllByRole('group', { name: 'Đề xuất của Copilot' });
  expect(groups).toHaveLength(4);
  expect(within(groups[0]!).getByRole('button', { name: yesName(BUDGET_SUMMARY) })).toBeInTheDocument();
  expect(within(groups[0]!).getAllByRole('button')).toHaveLength(2);
  expect(within(groups[1]!).getByRole('status')).toHaveTextContent('Đã xong.');
  expect(within(groups[2]!).getByRole('status')).toHaveTextContent('Đã huỷ, không có gì thay đổi.');
  expect(within(groups[3]!).getByRole('status')).toHaveTextContent('Thao tác này đã hết hạn hoặc không còn hiệu lực.');
  for (const group of groups.slice(1)) expect(within(group).queryByRole('button')).not.toBeInTheDocument();
});

test('TC-F14-269 the card is in English for an English user: label, buttons with their full names, and the outcome', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  const summary = 'Set the Food budget for 11/2026: ₫600,000';
  reply = () => proposal({ ...BUDGET, summary });
  answerCard = (id) => {
    thread = [turn('t1', '? set the food budget to 600k', { route: 'agent', text: 'I suggest', action: { ...BUDGET, summary, state: 'done' } })];
    return { id, kind: 'set_budget', status: 'done', text: 'Done' };
  };
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await mascot('Ask Copilot'));
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  await within(dialog).findByRole('group', { name: 'Suggested questions' });
  await user.type(screen.getByRole('textbox', { name: 'Your question' }), '? set the food budget to 600k{Enter}');
  const card = await within(dialog).findByRole('group', { name: "Copilot's suggestion" });
  expect(within(card).getByRole('button', { name: `No, keep it as it is: ${summary}` })).toHaveTextContent('No');
  await user.click(within(card).getByRole('button', { name: `Yes, do this: ${summary}` }));
  await seen(dialog, 'Done.');
  expect(within(await within(dialog).findByRole('group', { name: "Copilot's suggestion" })).queryByRole('button')).not.toBeInTheDocument();
});

test('TC-F17-89 the drawer shows a small-talk answer with its badge, no facts list for a greeting, its two follow-up chips, and "Còn N câu hỏi hôm nay" goes down by one', async () => {
  reply = () => answer({ text: 'Chào bạn, mình là Chi Tiêu Bot. Bạn có thể hỏi: tháng này tôi chi bao nhiêu.', facts: [], sources: [], followups: ['Tháng này tôi chi bao nhiêu?', 'Khoản nào tăng nhiều nhất?'], route: 'rules', model: null, lang: 'vi', remainingToday: 28 });
  const { user, dialog } = await openDrawer();
  expect(within(dialog).getByText('Còn 30 câu hỏi hôm nay')).toBeInTheDocument();
  await user.type(question(), 'xin chào{Enter}');
  expect(await within(dialog).findByText('Chào bạn, mình là Chi Tiêu Bot. Bạn có thể hỏi: tháng này tôi chi bao nhiêu.')).toBeInTheDocument();
  const log = within(dialog).getByRole('log', { name: 'Cuộc trò chuyện' });
  expect(within(log).getByText('Theo mẫu')).toBeInTheDocument(); // a template answer keeps its badge
  expect(within(log).queryByRole('button', { name: 'Số liệu' })).not.toBeInTheDocument(); // a greeting has no figures to fold
  const chips = within(within(dialog).getByRole('group', { name: 'Hỏi tiếp' })).getAllByRole('button');
  expect(chips.map((chip) => chip.textContent)).toEqual(['Tháng này tôi chi bao nhiêu?', 'Khoản nào tăng nhiều nhất?']);
  expect(within(dialog).getByText('Còn 28 câu hỏi hôm nay')).toBeInTheDocument();
  expect(chats.map((body) => body.message)).toEqual(['xin chào']);
});

// ---- the Copilot dock: the mascot in the corner of every page, kept open across pages (redesign "Highlighter ledger") ----

// jsdom has no matchMedia, so the app renders its phone layout; this makes every media query match (desktop, ≥ md) for one test.
function desktop() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => ({ matches: true, media, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }),
  });
}
afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia');
});

test('Copilot dock: the mascot and its teaser are on a page other than the Dashboard; nothing is loaded until it is opened; hiding the teaser is remembered', async () => {
  const user = userEvent.setup();
  const first = renderApp('/month');
  expect(await screen.findByRole('heading', { level: 1, name: MONTH_HEADING })).toBeInTheDocument();
  const button = await mascot();
  expect(button).toHaveAccessibleName('Hỏi Copilot');
  expect(screen.getByText('Copilot', { selector: 'span' }).closest('span')?.parentElement).toHaveTextContent('Hỏi Copilot về chi tiêu');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(threadGets).toBe(0);

  await user.click(screen.getByRole('button', { name: 'Ẩn lời nhắc' }));
  expect(screen.queryByText(/về chi tiêu/)).not.toBeInTheDocument();
  first.unmount();
  renderApp('/month');
  await mascot();
  expect(screen.queryByText(/về chi tiêu/)).not.toBeInTheDocument(); // a new visit: still hidden
});

test('Copilot dock: opening it once hides the teaser for good, in English too', async () => {
  resetFake({ ...LAN, language: 'en' }, true);
  const user = userEvent.setup();
  const first = renderApp('/month');
  await screen.findByText(/about your spending/);
  await user.click(await mascot('Ask Copilot'));
  await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(screen.getByText('answers from your own figures')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Minimize' }));
  expect(screen.queryByText(/about your spending/)).not.toBeInTheDocument();
  first.unmount();
  renderApp('/month');
  await mascot('Ask Copilot');
  expect(screen.queryByText(/about your spending/)).not.toBeInTheDocument();
});

test('Copilot dock (desktop): the panel is not modal and stays open with the same conversation, draft and no reload when the user goes to another page', async () => {
  desktop();
  const user = userEvent.setup();
  const { router } = renderApp('/');
  await user.click(await mascot());
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(dialog).not.toHaveAttribute('aria-modal');
  await within(dialog).findByRole('group', { name: 'Câu hỏi gợi ý' });
  await user.type(question(), 'tháng này ăn uống hết bao nhiêu?{Enter}');
  await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.');
  await user.type(question(), 'nháp chưa gửi');

  await act(() => router.navigate('/month'));
  expect(await screen.findByRole('heading', { level: 1, name: MONTH_HEADING })).toBeInTheDocument(); // the page changed beside the panel
  const still = screen.getByRole('dialog', { name: 'Finance Copilot' });
  expect(still).toBe(dialog); // the same panel, not a new one
  expect(within(still).getByText('tháng này ăn uống hết bao nhiêu?')).toBeInTheDocument();
  expect(within(still).getByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(question()).toHaveValue('nháp chưa gửi');
  expect(threadGets).toBe(1);
});

test('Copilot dock: Thu nhỏ hides the chat and gives focus back to the mascot; reopening shows the same messages and draft without loading the thread again; Đóng ends it', async () => {
  const { user, opener, dialog } = await openDrawer();
  expect(dialog).toHaveAttribute('aria-modal', 'true'); // phone: a modal sheet
  await user.click(within(dialog).getByRole('button', { name: 'Số dư các ví' }));
  await within(dialog).findByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.');
  await user.type(question(), 'còn gì nữa');

  await user.click(within(dialog).getByRole('button', { name: 'Thu nhỏ' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(opener).toHaveFocus();
  await user.click(opener);
  expect(await screen.findByRole('dialog', { name: 'Finance Copilot' })).toBe(dialog);
  expect(question()).toHaveValue('còn gì nữa');
  expect(question()).toHaveFocus();
  expect(within(dialog).getByText('Tháng 11 bạn chi 2.150.000 ₫ cho ăn uống.')).toBeInTheDocument();
  expect(threadGets).toBe(1);

  await user.click(within(dialog).getByRole('button', { name: 'Đóng' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(opener).toHaveFocus();
  await user.click(opener);
  await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(question()).toHaveValue(''); // a new chat: the draft is gone, the thread loads again
  await waitFor(() => expect(threadGets).toBe(2));
});

test('Copilot dock: "/" opens Copilot with the focus in its input, but not while the user types in a text field', async () => {
  const user = userEvent.setup();
  renderApp('/');
  const field = (await screen.findAllByRole('textbox'))[0]!; // a box of the page (QuickAdd)
  await mascot();
  fireEvent.keyDown(field, { key: '/' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  await user.click(document.body);
  await user.keyboard('/');
  const dialog = await screen.findByRole('dialog', { name: 'Finance Copilot' });
  expect(question()).toHaveFocus();
  expect(question()).toHaveValue(''); // the "/" itself is not typed into it
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(dialog).toBeInTheDocument(); // minimized, not removed
});

test('Copilot dock: an unseen notice puts a "1" badge on the mascot, described for a screen reader; opening Copilot clears it', async () => {
  fake.notice = { id: 'n1', kind: 'digest', text: 'Tối nay: đã chi 150.000 ₫', createdAt: NOW };
  const user = userEvent.setup();
  renderApp('/month');
  const button = await mascot();
  await waitFor(() => expect(button).toHaveAccessibleDescription('Có 1 thông báo mới'));
  expect(within(button).getByText('1')).toBeInTheDocument();
  await user.click(button);
  await screen.findByRole('dialog', { name: 'Finance Copilot' });
  await user.click(screen.getByRole('button', { name: 'Thu nhỏ' }));
  expect(button).not.toHaveAccessibleDescription('Có 1 thông báo mới');
  expect(within(button).queryByText('1')).not.toBeInTheDocument();
});
