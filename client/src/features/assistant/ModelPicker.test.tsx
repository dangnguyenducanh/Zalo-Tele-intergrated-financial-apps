import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { ChatAnswer, ThreadTurn } from './assistantApi';

// The model picker in the drawer's chat bar, its consent dialog and the badges (docs/05 §5.10.12, docs/07 §7.12 TC-F17-65…67), against the fake API of src/test/fakeApi.ts
// (GET /assistant/models, PATCH /users/me with the 409 MODEL_UNAVAILABLE of docs/04 §4.4) and an in-memory /assistant/thread.
const NOW = '2026-11-20T05:00:00.000Z';
let thread: ThreadTurn[];
let modelReads: number;

const turn = (id: string, extra: Partial<ThreadTurn> = {}): ThreadTurn => ({ id, question: `câu ${id}`, text: `Trả lời ${id}`, route: 'rules', facts: [], sources: [], followups: [], createdAt: NOW, ...extra });

beforeEach(() => {
  resetFake(LAN, true);
  thread = [];
  modelReads = 0;
  server.use(
    http.get('*/api/assistant/thread', () => HttpResponse.json({ turns: thread, ai: { on: true, remainingToday: 30 } })),
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json([])),
    http.get('*/api/budgets', () => HttpResponse.json([])),
    http.get('*/api/stats/summary', () => HttpResponse.json({ income: 0, expense: 0, net: 0, budget: null })),
    http.get('*/api/stats/by-category', () => HttpResponse.json([])),
    http.get('*/api/stats/daily', () => HttpResponse.json([])),
    http.get('*/api/transactions', () => HttpResponse.json({ items: [], total: 0, page: 1, pageSize: 20 })),
    http.get('*/api/assistant/models', () => {
      modelReads += 1;
      return fake.modelsFail ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : HttpResponse.json({ assistantModel: fake.account?.assistantModel ?? 'qwen', haiku: fake.haiku });
    }),
  );
});

async function openDrawer() {
  const user = userEvent.setup();
  renderApp('/');
  await user.click(await screen.findByRole('button', { name: /Hỏi Sổ chi tiêu|Ask/ }));
  const dialog = await screen.findByRole('dialog', { name: /Hỏi Sổ chi tiêu|Ask/ });
  return { user, dialog };
}
const picker = (dialog: HTMLElement) => within(dialog).getByRole('combobox', { name: /Mô hình trả lời|Answering model/ });

test('TC-F17-65 the picker reads the models and shows the saved one; with Haiku not enabled the other two are disabled and say "Chưa bật"; a failed read leaves only Qwen', async () => {
  fake.haiku = 'ok';
  const { user, dialog } = await openDrawer();
  await waitFor(() => expect(picker(dialog)).toBeEnabled());
  expect(picker(dialog)).toHaveTextContent('Qwen');
  await user.click(picker(dialog));
  const list = await screen.findByRole('listbox', { name: /Mô hình trả lời/ });
  expect(within(list).getAllByRole('option').map((one) => one.textContent)).toEqual(['Qwen · máy chủ riêng', 'Tự động', 'Haiku 5.5']);
  expect(within(list).getAllByRole('option').every((one) => one.getAttribute('aria-disabled') !== 'true')).toBe(true);
  await user.keyboard('{Escape}');
  expect(modelReads).toBe(1);
});

for (const state of ['off', 'not_configured'] as const) {
  test(`TC-F17-65 haiku ${state}: Tự động and Haiku 5.5 are disabled with "Chưa bật" in words, Qwen works, and a user already on Auto keeps it shown`, async () => {
    fake.haiku = state;
    fake.account = { ...LAN, assistantModel: 'auto', haikuConsentAt: '2026-11-01T00:00:00.000Z' };
    const { user, dialog } = await openDrawer();
    await waitFor(() => expect(picker(dialog)).toBeEnabled());
    expect(picker(dialog)).toHaveTextContent('Tự động'); // the server answers as on Qwen, the picker still shows the user's choice
    await user.click(picker(dialog));
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options.map((one) => [one.textContent, one.getAttribute('aria-disabled')])).toEqual([['Qwen · máy chủ riêng', null], ['Tự động' + 'Chưa bật', 'true'], ['Haiku 5.5' + 'Chưa bật', 'true']]);
  });
}

test('TC-F17-65 a read that fails leaves only Qwen enabled and says so', async () => {
  fake.modelsFail = true;
  const failed = await openDrawer();
  await waitFor(() => expect(within(failed.dialog).getByText('Không đọc được lựa chọn mô hình.')).toBeInTheDocument());
  await failed.user.click(picker(failed.dialog));
  const options = within(await screen.findByRole('listbox')).getAllByRole('option');
  expect(options.map((one) => one.getAttribute('aria-disabled'))).toEqual([null, 'true', 'true']);
});

test('TC-F17-65 a 409 MODEL_UNAVAILABLE goes back to the saved value, shows the error and reads the models again', async () => {
  fake.haiku = 'ok';
  fake.account = { ...LAN, haikuConsentAt: '2026-11-01T00:00:00.000Z' }; // already agreed: no dialog
  const { user, dialog } = await openDrawer();
  await waitFor(() => expect(picker(dialog)).toBeEnabled());
  fake.haiku = 'off'; // the admin switched it off after the picker read the state
  const reads = modelReads;
  await user.click(picker(dialog));
  await user.click(await screen.findByRole('option', { name: 'Haiku 5.5' }));
  expect(await screen.findByText('Mô hình này chưa được bật. Hãy chọn Qwen.')).toBeInTheDocument();
  expect(fake.patches).toEqual([{ assistantModel: 'haiku' }]);
  await waitFor(() => expect(modelReads).toBeGreaterThan(reads)); // refetched, so the options grey out
  expect(picker(dialog)).toHaveTextContent('Qwen'); // the saved value
  expect(fake.account?.assistantModel).toBe('qwen');
});

test('TC-F17-66 the first switch away from Qwen opens the dialog with the exact text; Thôi keeps Qwen and sends nothing; Đồng ý sends one PATCH; once agreed there is no dialog', async () => {
  fake.haiku = 'ok';
  const { user, dialog } = await openDrawer();
  await waitFor(() => expect(picker(dialog)).toBeEnabled());
  await user.click(picker(dialog));
  await user.click(await screen.findByRole('option', { name: 'Tự động' }));
  const ask = await screen.findByRole('dialog', { name: 'Gửi tới Anthropic?' });
  expect(ask).toHaveAccessibleDescription('Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn sẽ được gửi tới Anthropic (Claude Haiku 5.5) khi mô hình này trả lời. Tên, email và số điện thoại không bao giờ được gửi.');
  expect(within(ask).getByRole('button', { name: 'Thôi' })).toHaveFocus(); // the safe button
  await user.click(within(ask).getByRole('button', { name: 'Thôi' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Gửi tới Anthropic?' })).not.toBeInTheDocument());
  expect(fake.patches).toEqual([]);
  expect(picker(dialog)).toHaveTextContent('Qwen');
  await user.click(picker(dialog));
  await user.click(await screen.findByRole('option', { name: 'Haiku 5.5' }));
  await user.keyboard('{Escape}'); // Esc cancels too
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Gửi tới Anthropic?' })).not.toBeInTheDocument());
  expect(fake.patches).toEqual([]);
  await user.click(picker(dialog));
  await user.click(await screen.findByRole('option', { name: 'Haiku 5.5' }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Gửi tới Anthropic?' })).getByRole('button', { name: 'Đồng ý' }));
  await waitFor(() => expect(fake.patches).toEqual([{ assistantModel: 'haiku' }]));
  expect(await screen.findByText('Đã chọn Haiku 5.5')).toBeInTheDocument();
  await waitFor(() => expect(picker(dialog)).toHaveTextContent('Haiku 5.5'));
  await user.click(picker(dialog));
  await user.click(await screen.findByRole('option', { name: 'Tự động' }));
  await waitFor(() => expect(fake.patches).toEqual([{ assistantModel: 'haiku' }, { assistantModel: 'auto' }])); // the second switch asks nothing: haikuConsentAt is set
  expect(screen.queryByRole('dialog', { name: 'Gửi tới Anthropic?' })).not.toBeInTheDocument();
});

test('TC-F17-66 in English the dialog says it in English with Agree and Cancel, and focus returns to the picker', async () => {
  await i18n.changeLanguage('en');
  resetFake({ ...LAN, language: 'en' }, true);
  fake.haiku = 'ok';
  const { user, dialog } = await openDrawer();
  const box = within(dialog).getByRole('combobox', { name: 'Answering model' });
  await waitFor(() => expect(box).toBeEnabled());
  await user.click(box);
  await user.click(await screen.findByRole('option', { name: 'Auto' }));
  const ask = await screen.findByRole('dialog', { name: 'Send to Anthropic?' });
  expect(ask).toHaveAccessibleDescription('Your question, the figures needed to answer it and your receipt photos will be sent to Anthropic (Claude Haiku 5.5) when it answers. Your name, email and phone number are never sent.');
  await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(box).toHaveFocus());
  expect(box).toHaveTextContent('Qwen');
});

test('TC-F17-67 each answer\'s badge names the model: AI · Qwen, AI · Haiku, Theo mẫu, and AI when the server does not say', async () => {
  thread = [turn('a', { route: 'agent', model: 'qwen', text: 'Qwen nói' }), turn('b', { route: 'agent', model: 'haiku', text: 'Haiku nói' }), turn('c', { route: 'rules', model: null }), turn('d', { route: 'agent', text: 'Không rõ' })];
  const { dialog } = await openDrawer();
  const log = await within(dialog).findByRole('log', { name: 'Cuộc trò chuyện' });
  await waitFor(() => expect(within(log).getAllByText('Theo mẫu')).toHaveLength(1));
  expect(within(log).getByText('AI · Qwen')).toBeInTheDocument();
  expect(within(log).getByText('AI · Haiku')).toBeInTheDocument();
  expect(within(log).getByText('AI')).toBeInTheDocument();
  expect(within(log).getByText('Trả lời bởi Claude Haiku 5.5 của Anthropic')).toBeInTheDocument(); // read by a screen reader: the third party is stated in text
  expect(within(log).getAllByText('Trả lời bởi mô hình chạy trên máy chủ của Sổ chi tiêu')).toHaveLength(2);
});

test('TC-F17-67 an English answer in a Vietnamese app writes its sources line in English', async () => {
  const english: ChatAnswer = { route: 'rules', lang: 'en', text: 'You spent ₫45,000.', facts: [], sources: ['Confirmed transactions this month'], followups: [], remainingToday: 29 };
  thread = [turn('e', { text: english.text, lang: 'en', sources: english.sources })];
  const { dialog } = await openDrawer();
  expect(await within(dialog).findByText('Source: Confirmed transactions this month')).toBeInTheDocument();
});
