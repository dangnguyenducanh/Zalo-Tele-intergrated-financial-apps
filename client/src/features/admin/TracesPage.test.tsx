import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { Span, Trace, TraceList, TraceRow } from './adminApi';

// /admin/traces against an in-memory stand-in for GET /api/admin/traces and /traces/:id (docs/07 §7.11.2 TC-F16-20, 21; the Settings line is TC-F16-22 in SettingsPage.test.tsx).
const ADMIN = { ...LAN, role: 'admin' as const };

const header = {
  turnId: 'turn-1',
  requestId: 'req-1',
  kind: 'turn' as const,
  trigger: 'chat',
  userId: 'u1',
  userEmail: 'minh@example.com',
  channel: 'web',
  threadKey: 'web',
  language: 'vi',
  lang: 'vi',
  route: 'rules' as const,
  skillCode: 'thu_chi_ky',
  retrieval: 'direct' as const,
  model: null,
  promptTokens: 0,
  completionTokens: 0,
  ms: 240,
  status: 'ok',
  reason: null,
  degraded: [],
  configVersions: {},
  actionId: null,
  createdAt: '2026-11-25T05:00:00.000Z',
};
const row = (id: string, more: Partial<TraceRow> = {}): TraceRow => ({ ...header, id, question: `câu hỏi ${id}`, degradedCount: 0, ...more });

const DECIDE: Span = {
  node: 'decide',
  startMs: 12,
  ms: 1250,
  status: 'ok',
  input: { retrieval: 'choose', candidates: [{ code: 'so_du_vi', score: 0.9 }] },
  output: { skillCode: 'so_du_vi', plan: [{ tool: 'get_wallet_balances', args: {} }] },
  prompt: [
    {
      schema: 'choose',
      messages: [
        { role: 'system', content: 'Bạn chọn một kỹ năng.' },
        { role: 'user', content: '{"question":"momo còn bao nhiêu"}' },
      ],
      raw: '{"skill":"so_du_vi"}',
      promptTokens: 120,
      completionTokens: 18,
      ms: 900,
    },
  ],
};
const ACT: Span = {
  node: 'act',
  startMs: 1270,
  ms: 30,
  status: 'degraded',
  error: 'get_wallet_balances: TIMEOUT',
  input: { plan: [{ tool: 'get_wallet_balances' }] },
  output: { facts: [] },
  toolCalls: [{ tool: 'get_wallet_balances', args: { walletIds: ['w1'] }, ok: false, ms: 5000, resultSummary: '', error: 'TIMEOUT' }],
};
const INGRESS: Span = { node: 'ingress', startMs: 0, ms: 2, status: 'ok', input: { text: 'momo còn bao nhiêu' }, output: {} };

let list: TraceRow[];
let traces: Record<string, Trace>;
const queries: URL[] = [];

function detail(id: string, more: Partial<Trace> = {}): Trace {
  return { ...header, id, request: { text: 'momo còn bao nhiêu' }, response: { text: 'MoMo còn 650.000 ₫' }, spans: [INGRESS, DECIDE, ACT], bytes: 4096, ...more };
}

beforeEach(() => {
  list = [
    row('t1', { question: 'momo còn bao nhiêu', status: 'ok', ms: 1280, promptTokens: 120, completionTokens: 18 }),
    row('t2', { kind: 'receipt', question: null, channel: 'telegram', skillCode: null, ms: 12_300, route: 'model' }),
    row('t3', { status: 'ok', degradedCount: 1, question: 'ăn uống tháng này' }),
    row('t4', { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', skillCode: null, route: null, promptTokens: null, completionTokens: null, userEmail: 'lan@example.com' }),
  ];
  traces = {
    t1: detail('t1', { degraded: [{ node: 'act', reason: 'get_wallet_balances: TIMEOUT' }] }),
    t4: detail('t4', { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', spans: [], turnId: null, route: null, skillCode: null, retrieval: null, promptTokens: null, completionTokens: null, response: { error: { code: 'AGENT_UNAVAILABLE', reason: 'TypeError' } } }),
  };
  queries.length = 0;
  resetFake(ADMIN, true);
  server.use(
    http.get('*/api/admin/traces', ({ request }) => {
      queries.push(new URL(request.url));
      const body: TraceList = { items: list, total: list.length, page: 1, storage: { usedMb: 63.2, maxMb: 150, oldestAt: '2026-10-14T03:00:00.000Z' } };
      return HttpResponse.json(body);
    }),
    http.get('*/api/admin/traces/:id', ({ params }) => {
      const one = traces[params.id as string];
      return one ? HttpResponse.json(one) : HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'Trace not found' } }, { status: 404 });
    }),
  );
});

test('TC-F16-20 the list: the question or "Ảnh hoá đơn", the status chip (ok, partial, an error code), the total ms red over 10 s, tokens, and the storage line', async () => {
  renderApp('/admin/traces');
  expect(await screen.findByRole('heading', { level: 1, name: 'Trace' })).toBeInTheDocument();
  const table = await screen.findByRole('region', { name: 'Số trace tìm thấy: 4' });

  expect(screen.getByText(/^Đang dùng 63,2 \/ 150 MB · cũ nhất 14\/10\/26$/)).toBeInTheDocument(); // beside the title
  const rows = within(table).getAllByRole('row').slice(1); // the header row first
  expect(rows).toHaveLength(4);
  expect(within(rows[0]!).getByRole('button', { name: 'momo còn bao nhiêu' })).toBeInTheDocument();
  expect(within(rows[0]!).getByText('ok')).toBeInTheDocument();
  expect(rows[0]).toHaveTextContent('1.280 ms');
  expect(rows[0]).toHaveTextContent('120 + 18');
  expect(rows[0]).toHaveTextContent('thu_chi_ky');
  expect(rows[0]).toHaveTextContent('minh@example.com');

  expect(within(rows[1]!).getByRole('button', { name: 'Ảnh hoá đơn' })).toBeInTheDocument(); // a receipt has no question
  expect(rows[1]).toHaveTextContent('12.300 ms');
  expect(within(rows[1]!).getByText('chậm')).toBeInTheDocument(); // red and said in words
  expect(rows[0]).not.toHaveTextContent('chậm');

  expect(within(rows[2]!).getByText('partial')).toBeInTheDocument(); // status ok, one part failed
  expect(within(rows[3]!).getByText('AGENT_UNAVAILABLE')).toBeInTheDocument();
  expect(within(rows[3]!).queryByText('ok')).not.toBeInTheDocument();
  expect(rows[3]).toHaveTextContent('lan@example.com');
});

test('TC-F16-20 the filters are sent as the API names them when the form is submitted, a blank one is left out, a day is a day in Vietnam, and "Xoá bộ lọc" clears them', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/admin/traces');
  await screen.findByRole('region', { name: /Số trace tìm thấy/ });
  expect(Object.fromEntries(queries.at(-1)!.searchParams)).toEqual({ page: '1' });

  const search = screen.getByRole('search', { name: 'Bộ lọc trace' });
  await user.type(within(search).getByLabelText('Email người dùng'), 'minh');
  await user.type(within(search).getByLabelText('Chữ trong câu hỏi'), 'momo');
  await user.selectOptions(within(search).getByLabelText('Kênh'), 'Telegram');
  await user.type(within(search).getByLabelText('Từ ngày'), '2026-11-20');
  await user.click(within(search).getByText('Bộ lọc khác')); // the less used filters are folded away
  await user.type(within(search).getByLabelText('Trạng thái'), 'AGENT_UNAVAILABLE');
  await user.type(within(search).getByLabelText('Bước bị lỗi'), 'decide');
  await user.click(within(search).getByRole('button', { name: 'Lọc' }));

  await waitFor(() => expect(Object.fromEntries(queries.at(-1)!.searchParams)).toEqual({
    email: 'minh', q: 'momo', channel: 'telegram', from: '2026-11-20T00:00:00+07:00', status: 'AGENT_UNAVAILABLE', node: 'decide', page: '1',
  }));
  expect(router.state.location.search).toContain('email=minh');
  expect(router.state.location.search).toContain('q=momo');

  await user.click(within(screen.getByRole('search', { name: 'Bộ lọc trace' })).getByRole('button', { name: 'Xoá bộ lọc' })); // the form is made again for the new filters
  await waitFor(() => expect(router.state.location.search).toBe(''));
  expect(screen.getByLabelText('Email người dùng')).toHaveValue(''); // the fields are empty again (the unfiltered list is the cached one)
});

test('TC-F16-20 a filter in the URL is applied and shown in its field, so a link from another page opens a filtered list', async () => {
  renderApp('/admin/traces?status=AGENT_UNAVAILABLE&reason=TypeError&node=decide');
  await screen.findByRole('region', { name: /Số trace tìm thấy/ });
  expect(Object.fromEntries(queries.at(-1)!.searchParams)).toEqual({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError', node: 'decide', page: '1' });
  const search = screen.getByRole('search', { name: 'Bộ lọc trace' });
  expect(within(search).getByLabelText('Trạng thái')).toHaveValue('AGENT_UNAVAILABLE');
  expect(within(search).getByLabelText('Lý do lỗi')).toHaveValue('TypeError');
  expect(within(search).getByText('Bộ lọc khác').closest('details')).toHaveAttribute('open'); // a folded filter that is set is shown
});

test('TC-F16-20 a click opens the detail with the header, the timeline of spans and one card per span; only the tabs a span has; pretty JSON with Copy', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/admin/traces');
  await user.click(await screen.findByRole('button', { name: 'momo còn bao nhiêu' }));

  expect(router.state.location.search).toBe('?id=t1');
  const detailView = await screen.findByRole('region', { name: 'Chi tiết trace' });
  // Header: time, user, channel, language, kind, route, skill, model, latency, tokens, status and reason.
  for (const text of ['minh@example.com', 'Web', 'Câu hỏi', 'Theo quy tắc', 'thu_chi_ky', '240 ms', 'turn-1', 'req-1']) expect(within(detailView).getByText(text)).toBeInTheDocument();
  expect(within(detailView).getByText('Phần bị lỗi nhưng vẫn trả lời được')).toBeInTheDocument(); // degraded parts, listed
  expect(within(detailView).getByText('act: get_wallet_balances: TIMEOUT')).toBeInTheDocument();
  expect(within(detailView).getByText('Chưa có phiên bản nào được lưu: dùng bản trong mã.')).toBeInTheDocument(); // config used: empty until a version is saved

  // The timeline: one block per span, named "<node>, <ms> ms, <status>"; a failed one is marked in words too.
  const timeline = within(detailView).getByRole('group', { name: 'Các bước theo thời gian' });
  expect(within(timeline).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['ingress, 2 ms, ok', 'decide, 1.250 ms, ok', 'act, 30 ms, một phần lỗi']);

  // One collapsible card per span, closed to begin with.
  const cards = within(detailView).getAllByRole('button', { expanded: false });
  expect(cards.map((card) => card.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('decide'), expect.stringContaining('act')]));
  await user.click(within(detailView).getByRole('button', { name: /^decide/, expanded: false }));
  const tabs = within(detailView).getByRole('tablist', { name: 'Nội dung của bước decide' });
  expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Input', 'Output', 'Prompt']); // no Retrieval, no Tools: decide has none
  const input = within(detailView).getByRole('region', { name: 'Input của decide' });
  expect(input).toHaveTextContent('"retrieval": "choose"'); // pretty-printed JSON, two spaces
  expect(input.textContent).toContain('\n  "candidates": [');

  await user.click(within(tabs).getByRole('tab', { name: 'Prompt' }));
  expect(within(detailView).getByRole('heading', { name: 'Lần hỏi mô hình 1: choose' })).toBeInTheDocument();
  expect(within(detailView).getByRole('region', { name: 'system của decide' })).toHaveTextContent('Bạn chọn một kỹ năng.');
  expect(within(detailView).getByRole('region', { name: 'user của decide' }).textContent).toContain('"question": "momo còn bao nhiêu"'); // a JSON text is pretty-printed
  expect(within(detailView).getByRole('region', { name: 'Mô hình trả lời của decide' })).toHaveTextContent('"skill": "so_du_vi"');
  expect(within(detailView).getByText('120 + 18 token', { exact: false })).toBeInTheDocument();

  // Copy: the exact text of the box, announced once.
  await user.click(within(detailView).getByRole('button', { name: 'Sao chép system của decide' }));
  expect(await navigator.clipboard.readText()).toBe('Bạn chọn một kỹ năng.');
  expect(await screen.findByText('Đã sao chép')).toBeInTheDocument();

  // The tool call of the act span: its tabs are Input, Output and Tools, and a failed call says so.
  await user.click(within(detailView).getByRole('button', { name: /^act/, expanded: false }));
  const actTabs = within(detailView).getByRole('tablist', { name: 'Nội dung của bước act' });
  expect(within(actTabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Input', 'Output', 'Tools']);
  await user.click(within(actTabs).getByRole('tab', { name: 'Tools' }));
  expect(within(detailView).getByRole('heading', { name: 'get_wallet_balances' })).toBeInTheDocument();
  expect(within(detailView).getByText('lỗi: TIMEOUT')).toBeInTheDocument();
  expect(within(detailView).getByRole('region', { name: 'Tham số của get_wallet_balances' })).toHaveTextContent('"walletIds"');
});

test('TC-F16-20 a block of the timeline opens its card', async () => {
  const user = userEvent.setup();
  renderApp('/admin/traces?id=t1');
  const detailView = await screen.findByRole('region', { name: 'Chi tiết trace' });
  expect(within(detailView).queryByRole('tablist', { name: 'Nội dung của bước decide' })).not.toBeInTheDocument(); // closed to begin with
  await user.click(within(detailView).getByRole('button', { name: 'decide, 1.250 ms, ok' }));
  expect(await within(detailView).findByRole('tablist', { name: 'Nội dung của bước decide' })).toBeInTheDocument();
  expect(within(detailView).getByRole('button', { name: /^decide/, expanded: true })).toBeInTheDocument();
});

test('TC-F16-20 a text the agent cut at 20 KB says "đã cắt" in its box', async () => {
  const user = userEvent.setup();
  traces.t1 = detail('t1', { spans: [{ ...INGRESS, input: { text: 'a'.repeat(50), truncated: true } }] });
  renderApp('/admin/traces?id=t1');
  await user.click(await screen.findByRole('button', { name: /^ingress/, expanded: false }));
  expect(await screen.findByText('đã cắt')).toBeInTheDocument();
});

test('TC-F16-20 a stub trace shows its error code and reason in the header and says it has no steps', async () => {
  renderApp('/admin/traces?id=t4');
  const detailView = await screen.findByRole('region', { name: 'Chi tiết trace' });
  expect(within(detailView).getByText('AGENT_UNAVAILABLE')).toBeInTheDocument();
  expect(within(detailView).getByText('TypeError')).toBeInTheDocument();
  expect(within(detailView).getByText('Trace này không có bước nào', { exact: false })).toBeInTheDocument();
  expect(within(detailView).queryByRole('group', { name: 'Các bước theo thời gian' })).not.toBeInTheDocument();
});

test('TC-F16-20 an unknown id says so; a failed list load shows the error with Retry, and Retry asks again', async () => {
  const user = userEvent.setup();
  const missing = renderApp('/admin/traces?id=missing');
  expect(await screen.findByText('Không tìm thấy trace này.')).toBeInTheDocument();
  missing.unmount();

  let failing = true;
  server.use(http.get('*/api/admin/traces', () => (failing ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : HttpResponse.json({ items: list, total: 4, page: 1, storage: { usedMb: 1, maxMb: 150, oldestAt: null } }))));
  renderApp('/admin/traces');
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: /Số trace tìm thấy/ })).not.toBeInTheDocument(); // never a list of zero rows after a failure
  failing = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('region', { name: 'Số trace tìm thấy: 4' })).toBeInTheDocument();
});

test('TC-F16-20 when the id changes the old trace is gone at once: the next one, or the error of the next one, and its cards start closed', async () => {
  const user = userEvent.setup();
  const { router } = renderApp('/admin/traces?id=t1');
  const detailView = await screen.findByRole('region', { name: 'Chi tiết trace' });
  await user.click(within(detailView).getByRole('button', { name: /^decide/, expanded: false }));
  expect(await within(detailView).findByRole('tablist', { name: 'Nội dung của bước decide' })).toBeInTheDocument();

  await router.navigate('/admin/traces?id=gone'); // an id the API does not know (the cap deleted it)
  expect(await screen.findByText('Không tìm thấy trace này.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Chi tiết trace' })).not.toBeInTheDocument();

  traces.t2 = detail('t2');
  await router.navigate('/admin/traces?id=t2');
  const next = await screen.findByRole('region', { name: 'Chi tiết trace' });
  expect(within(next).queryByRole('tablist', { name: 'Nội dung của bước decide' })).not.toBeInTheDocument(); // the card opened for t1 is closed here
  expect(within(next).getByText('req-1')).toBeInTheDocument();
});

test('TC-F16-20 an empty answer says no trace matches, and the storage line says there are none yet', async () => {
  list = [];
  server.use(http.get('*/api/admin/traces', () => HttpResponse.json({ items: [], total: 0, page: 1, storage: { usedMb: 0, maxMb: 150, oldestAt: null } })));
  renderApp('/admin/traces');
  expect(await screen.findByText('Không có trace nào khớp với bộ lọc.')).toBeInTheDocument();
  expect(screen.getByText('Đang dùng 0 / 150 MB · chưa có trace nào')).toBeInTheDocument();
});

test('TC-F16-20 a long question of one word breaks anywhere and is cut to one line in the list, so the page has no sideways scroll', async () => {
  list = [row('long', { question: 'x'.repeat(400) })];
  renderApp('/admin/traces');
  const button = await screen.findByRole('button', { name: 'x'.repeat(400) });
  expect(button).toHaveStyle({ overflowWrap: 'anywhere' });
});

test('TC-F16-21 the Trace page is in the menu for an admin; in English the page and the menu say Traces', async () => {
  const user = userEvent.setup();
  const first = renderApp('/admin/traces');
  await user.click(await screen.findByRole('button', { name: 'L, tài khoản' })); // phone: the admin pages are in the account sheet
  const nav = within(await screen.findByRole('dialog', { name: 'Tài khoản' })).getByRole('navigation', { name: 'Quản trị' });
  expect(within(nav).getByRole('link', { name: 'Trace' })).toHaveAttribute('href', '/admin/traces');
  first.unmount();

  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  renderApp('/admin/traces');
  expect(await screen.findByRole('heading', { level: 1, name: 'Traces' })).toBeInTheDocument();
  const search = screen.getByRole('search', { name: 'Trace filters' });
  expect(within(search).getByRole('button', { name: 'Filter' })).toBeInTheDocument();
  expect(await screen.findByRole('region', { name: 'Traces found: 4' })).toBeInTheDocument();
  expect(screen.getByText(/^Using 63.2 \/ 150 MB · oldest/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Receipt photo' })).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'L, account' }));
  const nav2 = within(await screen.findByRole('dialog', { name: 'Account' })).getByRole('navigation', { name: 'Admin' });
  expect(within(nav2).getByRole('link', { name: 'Traces' })).toHaveAttribute('href', '/admin/traces');
});

test('TC-F16-21 a normal user gets the 403 screen on /admin/traces and the API is never asked', async () => {
  resetFake(LAN, true);
  renderApp('/admin/traces');
  expect(await screen.findByRole('heading', { name: 'Không có quyền truy cập' })).toBeInTheDocument();
  expect(screen.queryByRole('search')).not.toBeInTheDocument();
  expect(queries).toHaveLength(0);
  expect(fake.account?.role).toBe('user');
});

// ---- T84: the Routing view and the Message panel (docs/07 §7.11.2 TC-F16-31 to 33; TC-F16-34 is the end-to-end spec) ----

const SKILLS = [
  { code: 'so_du_vi', label: 'Số dư ví', cosine: 0.812, cosineRank: 1, words: ['momo', 'còn bao nhiêu'], decisive: true, wordRank: 1, score: 1, rank: 1, selected: true, why: null },
  { code: 'thu_chi_ky', label: 'Thu chi theo kỳ', cosine: 0.655, cosineRank: 2, words: ['bao nhiêu'], decisive: false, wordRank: 2, score: 0.45, rank: 2, selected: false, why: 'so_du_vi won by its decisive pair' },
  { code: 'tong_ket_tuan', label: 'Tổng kết tuần', cosine: 0.41, cosineRank: 3, words: [], decisive: false, wordRank: null, score: 0.3, rank: 3, selected: false, why: 'below the threshold' },
];
const FIND_SKILLS: Span = {
  node: 'find_skills',
  startMs: 5,
  ms: 18,
  status: 'ok',
  input: { standalone: 'momo còn bao nhiêu' },
  output: { retrieval: 'direct', skillCode: 'so_du_vi' },
  retrieval: { kind: 'skills', skills: SKILLS, decision: { retrieval: 'direct', reason: 'decisive pair', followed: 'rules answered', embedMs: 9, rankMs: 2 } },
};
const RECALL: Span = {
  node: 'recall_memory',
  startMs: 1,
  ms: 9,
  status: 'ok',
  input: {},
  output: {},
  retrieval: { kind: 'memory', memories: [{ text: 'phở -> Ăn uống', cosine: 0.912 }] },
};
const DECIDE_AGENT: Span = {
  node: 'decide',
  startMs: 30,
  ms: 600,
  status: 'ok',
  input: {},
  output: {},
  retrieval: { kind: 'choice', node: 'decide_agent', options: [{ id: 'get_period_summary', label: 'get_period_summary', cosine: 0.91 }, { id: 'list_transactions', label: 'list_transactions', cosine: 0.52 }], picked: 'get_period_summary', arguments: { period: 'this_month', categoryIds: [] } },
};
const GENERATE: Span = { node: 'generate_answer', startMs: 700, ms: 4, status: 'ok', input: { facts: [{ id: 'f1', label: 'Chi 11/2026', display: '1.100.000 ₫' }] }, output: { answer: 'x' } };
const REPLY = {
  route: 'rules',
  text: 'MoMo còn 650.000 ₫.',
  facts: [{ id: 'f1', label: 'MoMo', display: '650.000 ₫' }],
  sources: ['Nguồn: Giao dịch đã xác nhận'],
  followups: ['Còn Tiền mặt?'],
  card: { kind: 'ask_back', options: [{ n: 1, label: 'Thu chi theo kỳ' }, { n: 2, label: 'Số dư ví' }] },
  action: { id: 'a1', kind: 'set_budget', summary: 'Đặt ngân sách Đi lại: 600.000 ₫' },
};

function open(spans: Span[], more: Partial<Trace> = {}) {
  traces.m1 = detail('m1', { spans, request: { text: 'momo còn bao nhiêu', userId: 'u1' }, response: REPLY, skillCode: 'so_du_vi', ...more });
  return renderApp('/admin/traces?id=m1');
}

test('TC-F16-33 the Retrieval tab of find_skills is the Routing view: the table of every scored skill with the chosen one marked in words, and the decision', async () => {
  const user = userEvent.setup();
  open([INGRESS, RECALL, FIND_SKILLS, GENERATE]);
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  await user.click(within(view).getByRole('button', { name: /^find_skills/, expanded: false }));
  const tabs = within(view).getByRole('tablist', { name: 'Nội dung của bước find_skills' });
  expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Input', 'Output', 'Retrieval']);
  await user.click(within(tabs).getByRole('tab', { name: 'Retrieval' }));

  const table = within(view).getByRole('region', { name: 'Điểm của từng kỹ năng' });
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent('so_du_vi');
  expect(rows[0]).toHaveTextContent('Số dư ví');
  expect(rows[0]).toHaveTextContent('0,812'); // the cosine, to three places, in the page's language
  expect(rows[0]).toHaveTextContent('momo, còn bao nhiêu');
  expect(rows[0]).toHaveTextContent('Đã chọn'); // a word, not colour alone
  expect(rows[0]).toHaveAttribute('aria-current', 'true');
  expect(rows[1]).toHaveTextContent('so_du_vi won by its decisive pair');
  expect(rows[1]).not.toHaveTextContent('Đã chọn');
  expect(rows[1]).not.toHaveAttribute('aria-current');
  expect(rows[2]).toHaveTextContent('below the threshold');
  expect(rows[2]).toHaveTextContent('0,410');

  const decision = within(view).getByRole('group', { name: 'Quyết định' });
  expect(decision).toHaveTextContent('chọn thẳng');
  expect(decision).toHaveTextContent('decisive pair');
  expect(decision).toHaveTextContent('rules answered');
  expect(decision).toHaveTextContent('9 ms');
  expect(decision).toHaveTextContent('2 ms');
});

test('TC-F16-33 a skill with no cosine (the embedder failed) shows a dash, and a search where nothing scored says so', async () => {
  const user = userEvent.setup();
  const skills = [{ ...SKILLS[0]!, cosine: null, cosineRank: null }];
  const failed: Span = { ...FIND_SKILLS, retrieval: { kind: 'skills', skills, decision: { retrieval: 'direct', reason: 'exact trigger', followed: 'rules answered', embedMs: null as unknown as number, rankMs: 1 } } };
  const nothing: Span = { ...FIND_SKILLS, retrieval: { kind: 'skills', skills: [], decision: { retrieval: 'none', reason: 'no match → help text', followed: 'help text', embedMs: 0, rankMs: 0 } } };
  open([failed, nothing]);
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  const [firstCard, secondCard] = within(view).getAllByRole('button', { name: /^find_skills/, expanded: false });
  await user.click(firstCard!);
  await user.click(within(view).getByRole('tab', { name: 'Retrieval' }));
  const row = within(within(view).getByRole('region', { name: 'Điểm của từng kỹ năng' })).getAllByRole('row')[1]!;
  expect(row).toHaveTextContent('so_du_vi');
  expect(row).toHaveTextContent('–'); // no cosine, no cosine rank
  expect(row).not.toHaveTextContent('0,');
  await user.click(secondCard!);
  await user.click(within(view).getAllByRole('tab', { name: 'Retrieval' }).at(-1)!);
  expect(await within(view).findByText('Không có kỹ năng nào có điểm.')).toBeInTheDocument();
  expect(within(view).getAllByRole('group', { name: 'Quyết định' }).at(-1)).toHaveTextContent('no match → help text');
});

test('TC-F16-33 recall_memory lists each memory it matched with its cosine, and a model choice lists the options it was offered, what it picked and the arguments it filled', async () => {
  const user = userEvent.setup();
  open([RECALL, DECIDE_AGENT]);
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  await user.click(within(view).getByRole('button', { name: /^recall_memory/, expanded: false }));
  await user.click(within(view).getByRole('tab', { name: 'Retrieval' }));
  const memory = within(view).getByRole('list', { name: 'Ghi nhớ khớp với câu hỏi' });
  expect(memory).toHaveTextContent('phở -> Ăn uống');
  expect(memory).toHaveTextContent('0,912');

  await user.click(within(view).getByRole('button', { name: /^decide/, expanded: false }));
  await user.click(within(view).getAllByRole('tab', { name: 'Retrieval' }).at(-1)!);
  const options = within(view).getByRole('region', { name: 'Các lựa chọn đưa cho mô hình' });
  const rows = within(options).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent('get_period_summary');
  expect(rows[0]).toHaveTextContent('0,910');
  expect(rows[0]).toHaveTextContent('Mô hình chọn'); // the option it picked, in words
  expect(rows[1]).toHaveTextContent('list_transactions');
  expect(rows[1]).not.toHaveTextContent('Mô hình chọn');
  expect(within(view).getByRole('region', { name: 'Tham số mô hình điền của decide' })).toHaveTextContent('"period": "this_month"');
});

test('TC-F16-31 the Message panel: tabs Chat, Request, Actions and Session; Chat is this turn as the user saw it, read-only, with its facts, sources, follow-ups and cards', async () => {
  const user = userEvent.setup();
  open([INGRESS, FIND_SKILLS, GENERATE]);
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  const tabs = within(panel).getByRole('tablist', { name: 'Lượt hỏi đáp' });
  expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Chat', 'Request', 'Actions', 'Session']);
  expect(within(tabs).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');

  expect(within(panel).getByText('Lượt này')).toBeInTheDocument(); // "This turn"
  expect(within(panel).getByText('momo còn bao nhiêu')).toBeInTheDocument(); // the user's question
  expect(within(panel).getByText('MoMo còn 650.000 ₫.')).toBeInTheDocument(); // the reply bubble
  expect(within(panel).getByRole('list', { name: 'Số liệu' })).toHaveTextContent('MoMo: 650.000 ₫');
  expect(within(panel).getByText('Nguồn: Giao dịch đã xác nhận')).toBeInTheDocument();
  expect(within(panel).getByText('Còn Tiền mặt?')).toBeInTheDocument(); // a follow-up chip…
  expect(within(panel).queryByRole('button', { name: 'Còn Tiền mặt?' })).not.toBeInTheDocument(); // …that nobody can press: an admin only looks
  expect(within(panel).getByRole('list', { name: 'Các lựa chọn hỏi lại' })).toHaveTextContent('Số dư ví');
  expect(within(panel).getByText('Đặt ngân sách Đi lại: 600.000 ₫')).toBeInTheDocument(); // the confirm card, with no Đồng ý / Thôi
  expect(within(panel).queryByRole('button', { name: /Đồng ý|Thôi/ })).not.toBeInTheDocument();

  await user.click(within(tabs).getByRole('tab', { name: 'Request' }));
  expect(within(tabs).getByRole('tab', { name: 'Request' })).toHaveAttribute('aria-selected', 'true');
  expect(within(panel).queryByText('Lượt này')).not.toBeInTheDocument(); // the Chat tab's marker went with its panel
});

test('TC-F16-31 the Request tab shows the request and the response, each with Copy; for a stub trace the Response says the error code and reason', async () => {
  const user = userEvent.setup();
  const first = open([INGRESS]);
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(panel).getByRole('tab', { name: 'Request' }));
  const request = within(panel).getByRole('region', { name: 'Request của lượt này' });
  expect(request).toHaveTextContent('"text": "momo còn bao nhiêu"');
  expect(within(panel).getByRole('region', { name: 'Response của lượt này' })).toHaveTextContent('"text": "MoMo còn 650.000 ₫."');
  await user.click(within(panel).getByRole('button', { name: 'Sao chép Request của lượt này' }));
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({ text: 'momo còn bao nhiêu' });

  first.unmount();
  renderApp('/admin/traces?id=t4');
  const stub = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(stub).getByRole('tab', { name: 'Request' }));
  expect(await within(stub).findByText('Không có câu trả lời của trợ lý: AGENT_UNAVAILABLE (TypeError)')).toBeInTheDocument();
});

test('TC-F16-31 a stub trace has no answer to show in Chat: it says so, with the question', async () => {
  renderApp('/admin/traces?id=t4');
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  expect(within(panel).getByText('momo còn bao nhiêu')).toBeInTheDocument();
  expect(within(panel).getByText('Trợ lý không trả lời được lượt này.')).toBeInTheDocument();
});

test('TC-F16-32 the Actions tab: the decision (by rules, or what the model picked with its arguments), each tool call, the data handed to the answer, and the confirm card with its state and the link to the other turn', async () => {
  const user = userEvent.setup();
  traces.m2 = detail('m2', { actionId: 'a1', trigger: 'chat', request: { text: 'đặt ngân sách đi lại 600k' }, response: REPLY, spans: [FIND_SKILLS, DECIDE_AGENT, ACT, GENERATE],
    action: { id: 'a1', kind: 'set_budget', state: 'confirmed', summary: 'Đặt ngân sách Đi lại: 600.000 ₫', result: 'Đã xong: Đặt ngân sách', linkedTraceId: 'm3' } });
  traces.m3 = detail('m3', { trigger: 'confirm', actionId: 'a1', request: { trigger: 'confirm' }, spans: [], action: { id: 'a1', kind: 'set_budget', state: 'confirmed', summary: 'x', result: null, linkedTraceId: 'm2' } });
  const { router } = renderApp('/admin/traces?id=m2');
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(panel).getByRole('tab', { name: 'Actions' }));

  expect(within(panel).getByRole('group', { name: 'Quyết định' })).toHaveTextContent('Mô hình chọn get_period_summary');
  expect(within(panel).getByRole('region', { name: 'Tham số mô hình điền của decide' })).toHaveTextContent('"period": "this_month"');
  const calls = within(panel).getByRole('list', { name: 'Công cụ đã chạy' });
  expect(calls).toHaveTextContent('get_wallet_balances');
  expect(calls).toHaveTextContent('lỗi: TIMEOUT');
  expect(within(panel).getByRole('list', { name: 'Dữ liệu đưa cho bước trả lời' })).toHaveTextContent('Chi 11/2026: 1.100.000 ₫');
  const card = within(panel).getByRole('group', { name: 'Thẻ xác nhận' });
  expect(card).toHaveTextContent('set_budget');
  expect(card).toHaveTextContent('đã đồng ý');
  expect(card).toHaveTextContent('Đặt ngân sách Đi lại: 600.000 ₫');
  expect(card).toHaveTextContent('Đã xong: Đặt ngân sách');

  await user.click(within(card).getByRole('button', { name: 'Xem trace của lượt xác nhận' }));
  expect(router.state.location.search).toBe('?id=m3');
  expect(await screen.findByRole('region', { name: 'Chi tiết trace' })).toBeInTheDocument();
});

test('TC-F16-32 a turn answered by rules says so, a turn that ran no tool says so, and one with no card says so', async () => {
  const user = userEvent.setup();
  open([INGRESS, FIND_SKILLS], { action: null, response: { text: 'x', facts: [], sources: [], followups: [] } });
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(panel).getByRole('tab', { name: 'Actions' }));
  expect(within(panel).getByRole('group', { name: 'Quyết định' })).toHaveTextContent('Chọn bằng quy tắc');
  expect(within(panel).getByRole('group', { name: 'Quyết định' })).toHaveTextContent('Kỹ năng so_du_vi');
  expect(within(panel).getByText('Lượt này không chạy công cụ nào.')).toBeInTheDocument();
  expect(within(panel).getByText('Lượt này không tạo hay trả lời thẻ xác nhận nào.')).toBeInTheDocument();
});

test('TC-F16-34 (component part) the Session tab lists that user\'s turns oldest first with this one marked, and a click opens the other trace', async () => {
  const user = userEvent.setup();
  server.use(http.get('*/api/admin/traces/:id/session', ({ params }) => HttpResponse.json({ items: [
    { id: 'm0', createdAt: '2026-11-25T04:00:00.000Z', question: 'câu trước', status: 'ok', ms: 120, trigger: 'chat' },
    { id: params.id as string, createdAt: '2026-11-25T05:00:00.000Z', question: 'momo còn bao nhiêu', status: 'ok', ms: 240, trigger: 'chat' },
    { id: 'm9', createdAt: '2026-11-25T06:00:00.000Z', question: null, status: 'AGENT_UNAVAILABLE', ms: 80, trigger: 'confirm' },
  ] })));
  traces.m0 = detail('m0', { request: { text: 'câu trước' } });
  const { router } = open([INGRESS]);
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(panel).getByRole('tab', { name: 'Session' }));
  const list = await within(panel).findByRole('list', { name: 'Các lượt trong cùng cuộc trò chuyện' });
  const items = within(list).getAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining('câu trước'), expect.stringContaining('momo còn bao nhiêu'), expect.stringContaining('AGENT_UNAVAILABLE')]);
  expect(items[1]).toHaveTextContent('lượt đang xem');
  expect(within(items[1]!).getByRole('button', { name: /momo còn bao nhiêu/ })).toHaveAttribute('aria-current', 'true');
  expect(within(items[0]!).getByRole('button', { name: /câu trước/ })).not.toHaveAttribute('aria-current');

  await user.click(within(items[0]!).getByRole('button', { name: /câu trước/ }));
  expect(router.state.location.search).toBe('?id=m0');
  await waitFor(() => expect(screen.getAllByText('câu trước').length).toBeGreaterThan(0));
});

test('TC-F16-20 a failed session load shows the error with Retry, and Retry asks again', async () => {
  const user = userEvent.setup();
  let failing = true;
  server.use(http.get('*/api/admin/traces/:id/session', ({ params }) => (failing
    ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })
    : HttpResponse.json({ items: [{ id: params.id as string, createdAt: '2026-11-25T05:00:00.000Z', question: 'momo còn bao nhiêu', status: 'ok', ms: 5, trigger: 'chat' }] }))));
  open([INGRESS]);
  const panel = await screen.findByRole('region', { name: 'Câu hỏi và câu trả lời' });
  await user.click(within(panel).getByRole('tab', { name: 'Session' }));
  const alert = await within(panel).findByRole('alert');
  expect(within(panel).queryByRole('list', { name: 'Các lượt trong cùng cuộc trò chuyện' })).not.toBeInTheDocument(); // never an empty list after a failure
  failing = false;
  await user.click(within(alert).getByRole('button', { name: 'Thử lại' }));
  expect(await within(panel).findByRole('list', { name: 'Các lượt trong cùng cuộc trò chuyện' })).toBeInTheDocument();
});

test('TC-F16-20 a field of 20 KB (the most the agent keeps) shows in full in a scrolling, wrapping box', async () => {
  const user = userEvent.setup();
  const text = 'ế'.repeat(6_000) + 'x'.repeat(14_000);
  traces.big = detail('big', { spans: [{ ...INGRESS, input: { text, truncated: true } }] });
  renderApp('/admin/traces?id=big');
  await user.click(await screen.findByRole('button', { name: /^ingress/, expanded: false }));
  const box = await screen.findByRole('region', { name: 'Input của ingress' });
  expect(box.textContent).toContain(text);
  expect(box).toHaveStyle({ overflow: 'auto', overflowWrap: 'anywhere' });
  expect(box).toHaveAttribute('tabindex', '0');
});

test('TC-F17-22 the trace header shows the reply language beside the request\'s language, and "Config used" the prompt keys with no language, in vi and en', async () => {
  traces.t1 = detail('t1', { language: 'vi', lang: 'en', configVersions: { 'prompt:generate_answer': 3, 'skill:thu_chi_ky': 0 } });
  const { unmount } = renderApp('/admin/traces?id=t1');
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  const dd = (label: string) => within(view).getByText(label, { selector: 'dt' }).nextElementSibling;
  expect(dd('Ngôn ngữ')).toHaveTextContent('vi');
  expect(dd('Ngôn ngữ trả lời')).toHaveTextContent('en');
  const chip = within(view).getByRole('link', { name: 'prompt:generate_answer: v3' });
  expect(chip).toHaveAttribute('href', '/admin/prompts?key=generate_answer&version=3');
  expect(within(view).getByRole('link', { name: 'skill:thu_chi_ky: v0, từ code' })).toBeInTheDocument();
  expect(within(view).queryByText(/generate_answer\.(vi|en)/)).not.toBeInTheDocument();
  unmount();
  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  traces.t4 = detail('t4', { lang: null, language: null, spans: [], turnId: null });
  renderApp('/admin/traces?id=t1');
  const english = await screen.findByRole('region', { name: 'Trace detail' });
  expect(within(english).getByText('Reply language', { selector: 'dt' }).nextElementSibling).toHaveTextContent('en');
  expect(within(english).getByText('Language', { selector: 'dt' }).nextElementSibling).toHaveTextContent('vi');
});

test('TC-F16-72 a span that asked the model shows its tokens and cost beside its ms, one that did not shows neither, and the header shows the row\'s cost beside its tokens, in vi and en', async () => {
  const decide: Span = { ...DECIDE, prompt: [{ ...DECIDE.prompt![0]!, promptTokens: 1234, completionTokens: 56 }], tokens: { prompt: 1234, completion: 56 }, costUsd: 0.0001514 };
  const cheap: Span = { ...INGRESS, node: 'detect_language', tokens: { prompt: 10, completion: 2 }, costUsd: 0.000002 };
  traces.t1 = detail('t1', { promptTokens: 1244, completionTokens: 58, costUsd: 0.0001534, spans: [INGRESS, cheap, decide, ACT] });
  const { unmount } = renderApp('/admin/traces?id=t1');
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  const card = (node: string) => within(view).getByRole('button', { name: new RegExp(`^${node}`), expanded: false });
  expect(card('decide')).toHaveTextContent('1.250 ms1.234 + 56 token · 0,00015 US$');
  expect(card('detect_language')).toHaveTextContent('10 + 2 token · < 0,00001 US$'); // under a thousandth of a cent
  expect(card('ingress')).not.toHaveTextContent('token');
  expect(card('act')).not.toHaveTextContent('token');
  expect(within(view).getByText('Token (hỏi + trả lời)', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1.244 + 58 · 0,00015 US$');
  unmount();

  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  renderApp('/admin/traces?id=t1');
  const english = await screen.findByRole('region', { name: 'Trace detail' });
  expect(within(english).getByRole('button', { name: /^decide/, expanded: false })).toHaveTextContent('1,250 ms1,234 + 56 tok · $0.00015');
  expect(within(english).getByRole('button', { name: /^detect_language/, expanded: false })).toHaveTextContent('10 + 2 tok · < $0.00001');
  expect(within(english).getByText('Tokens (prompt + answer)', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1,244 + 58 · $0.00015');
});

test('TC-F16-72 a trace from before the field (no costUsd) shows its tokens only', async () => {
  traces.t1 = detail('t1', { promptTokens: 120, completionTokens: 18 });
  renderApp('/admin/traces?id=t1');
  const view = await screen.findByRole('region', { name: 'Chi tiết trace' });
  expect(within(view).getByText('Token (hỏi + trả lời)', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^120 \+ 18$/);
  expect(within(view).getByRole('button', { name: /^decide/, expanded: false })).not.toHaveTextContent('token');
});
