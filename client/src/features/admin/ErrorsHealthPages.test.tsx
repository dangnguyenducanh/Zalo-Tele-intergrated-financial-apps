import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { BoxState, ErrorsResult, HealthPartKey, HealthResult } from './adminApi';

// /admin/errors and /admin/health against in-memory stand-ins for GET /api/admin/errors and /health (docs/07 §7.11.2 TC-F16-43; the menu entries and the 403 screen are TC-F16-21).
const ADMIN = { ...LAN, role: 'admin' as const };

const group = (more: object) => ({ reason: null, count: 1, firstSeen: '2026-12-01T01:00:00.000Z', lastSeen: '2026-12-01T02:30:00.000Z', channels: ['web'], ...more });
const ERRORS: ErrorsResult = {
  from: '2026-11-30T03:02:30.000Z',
  to: '2026-12-01T03:02:30.000Z',
  summary: { errors: 6, errorRate: 0.5, top: { status: 'AGENT_UNAVAILABLE', reason: 'TypeError', count: 3 } },
  failed: [
    group({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError', count: 3, channels: ['telegram', 'web'] }),
    group({ status: 'AGENT_BUSY', reason: 'Busy', count: 2, channels: ['zalo'] }),
    group({ status: 'AGENT_UNAVAILABLE', reason: 'status 502', count: 1 }),
  ],
  degraded: [group({ node: 'generate_answer', reason: 'ModelFailed: timeout', count: 2, channels: ['telegram', 'web'] }), group({ node: 'act', reason: 'get_budgets: TIMEOUT' })],
};

let errors: ErrorsResult;
const errorQueries: URL[] = [];
let healthCalls = 0;

// 288 boxes of 5 minutes; `at(5-minute index)` is a box state other than ok.
function strip(states: Record<number, BoxState> = {}) {
  const start = Date.parse('2026-11-30T03:05:00.000Z');
  return Array.from({ length: 288 }, (_, i) => ({ at: new Date(start + i * 300_000).toISOString(), state: states[i] ?? ('ok' as BoxState) }));
}
const PARTS: HealthPartKey[] = ['express', 'mongo', 'agent', 'agentLocal', 'embedder'];
const NOW_ISO = '2026-12-01T03:02:30.000Z';
function health(more: Partial<HealthResult> = {}): HealthResult {
  const one = { state: 'ok' as const, lastGoodAt: NOW_ISO };
  return {
    now: { express: one, mongo: one, agent: one, agentLocal: { ...one, lastGoodAt: '2026-12-01T03:02:00.000Z', checkedAt: '2026-12-01T03:02:00.000Z' }, embedder: one },
    history: Object.fromEntries(PARTS.map((part) => [part, strip(part === 'express' ? { 100: 'partial' } : part === 'agent' ? { 101: 'down', 102: 'down', 103: 'none' } : {})])) as HealthResult['history'],
    uptime: Object.fromEntries(PARTS.map((part) => [part, part === 'agent' ? { h24: 99.31, d7: 98 } : part === 'embedder' ? { h24: null, d7: null } : { h24: 100, d7: 100 }])) as HealthResult['uptime'],
    banner: null,
    healed: [],
    ...more,
  };
}
let healthBody: HealthResult | Response;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW_ISO) }); // only Date: a time is "09:12" today and "30/11/2026, 09:12" another day, so the clock is fixed
  await i18n.changeLanguage('vi');
  errors = ERRORS;
  errorQueries.length = 0;
  healthCalls = 0;
  healthBody = health();
  resetFake(ADMIN, true);
  server.use(
    http.get('*/api/admin/errors', ({ request }) => {
      errorQueries.push(new URL(request.url));
      return HttpResponse.json(errors);
    }),
    http.get('*/api/admin/health', () => {
      healthCalls += 1;
      return healthBody instanceof Response ? healthBody : HttpResponse.json(healthBody);
    }),
  );
});

afterEach(() => vi.useRealTimers());

const hrefOf = (link: HTMLElement) => new URL(link.getAttribute('href') ?? '', 'http://x');

test('TC-F16-43 /admin/errors: the three cards, the failed table and the degraded table with count, first and last seen, channels', async () => {
  renderApp('/admin/errors');
  expect(await screen.findByRole('heading', { level: 1, name: 'Lỗi' })).toBeInTheDocument();
  expect(await screen.findByText('50%')).toBeInTheDocument(); // the rate: failed ÷ all traces
  expect(screen.getByText('Số lỗi')).toBeInTheDocument();
  expect(screen.getAllByText('AGENT_UNAVAILABLE · TypeError').length).toBeGreaterThan(1); // the card and the first row
  expect(screen.getByText('3 lần')).toBeInTheDocument();

  const failed = screen.getByRole('region', { name: 'Yêu cầu thất bại: 3 nhóm' });
  const rows = within(failed).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent('AGENT_UNAVAILABLE · TypeError');
  expect(rows[0]).toHaveTextContent('Telegram, Web');
  expect(rows[0]).toHaveTextContent('3');
  expect(rows[1]).toHaveTextContent('AGENT_BUSY · Busy');
  expect(rows[1]).toHaveTextContent('Zalo');
  const degraded = screen.getByRole('region', { name: 'Bước lỗi nhưng yêu cầu vẫn trả lời: 2 nhóm' });
  const parts = within(degraded).getAllByRole('row').slice(1);
  expect(parts[0]).toHaveTextContent('generate_answer · ModelFailed: timeout');
  expect(parts[1]).toHaveTextContent('act · get_budgets: TIMEOUT');
  expect(errorQueries).toHaveLength(1);
  expect(errorQueries[0]!.search).toBe(''); // the default range: the server's own 24 hours
});

test('TC-F16-43 "Xem trace" opens the traces list filtered: a failed group by status + reason, a degraded group by node + reason, each with the range as Vietnam days', async () => {
  renderApp('/admin/errors');
  const failed = await screen.findByRole('region', { name: 'Yêu cầu thất bại: 3 nhóm' });
  const first = hrefOf(within(failed).getAllByRole('link', { name: /^Xem trace/ })[0]!);
  expect(first.pathname).toBe('/admin/traces');
  expect(Object.fromEntries(first.searchParams)).toEqual({ status: 'AGENT_UNAVAILABLE', reason: 'TypeError', from: '2026-11-30', to: '2026-12-01' });
  expect(within(failed).getAllByRole('link', { name: /^Xem trace/ })[0]).toHaveAccessibleName('Xem trace: AGENT_UNAVAILABLE · TypeError'); // starts with the visible text

  const degraded = screen.getByRole('region', { name: /^Bước lỗi/ });
  const links = within(degraded).getAllByRole('link', { name: /^Xem trace/ });
  expect(Object.fromEntries(hrefOf(links[0]!).searchParams)).toEqual({ node: 'generate_answer', reason: 'ModelFailed: timeout', from: '2026-11-30', to: '2026-12-01' });
  expect(Object.fromEntries(hrefOf(links[1]!).searchParams)).toEqual({ node: 'act', reason: 'get_budgets: TIMEOUT', from: '2026-11-30', to: '2026-12-01' });

  // A click goes to the traces page with that group's filter in the URL (the list itself is TC-F16-20).
  const user = userEvent.setup();
  server.use(http.get('*/api/admin/traces', () => HttpResponse.json({ items: [], total: 0, page: 1, storage: { usedMb: 1, maxMb: 150, oldestAt: null } })));
  await user.click(links[0]!);
  expect(await screen.findByRole('heading', { level: 1, name: 'Trace' })).toBeInTheDocument();
  expect(screen.getByLabelText('Bước bị lỗi')).toHaveValue('generate_answer');
  expect(screen.getByLabelText('Lý do lỗi')).toHaveValue('ModelFailed: timeout');
});

test('TC-F16-43 a longer range asks for it; the 24 hour range sends nothing; an empty range says there are no errors, which is not an error state', async () => {
  const user = userEvent.setup();
  renderApp('/admin/errors');
  await screen.findByRole('region', { name: /^Yêu cầu thất bại/ });
  await user.selectOptions(screen.getByLabelText('Khoảng thời gian'), '7d');
  await waitFor(() => expect(errorQueries).toHaveLength(2));
  const from = Date.parse(errorQueries[1]!.searchParams.get('from') ?? '');
  expect(Math.abs(Date.now() - 7 * 86_400_000 - from)).toBeLessThan(60_000);
  expect(errorQueries[1]!.searchParams.has('to')).toBe(false);

  errors = { ...ERRORS, summary: { errors: 0, errorRate: 0, top: null }, failed: [], degraded: [] };
  await user.selectOptions(screen.getByLabelText('Khoảng thời gian'), '24h');
  expect(await screen.findByText('Không có lỗi trong khoảng thời gian này.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: /^Yêu cầu thất bại/ })).not.toBeInTheDocument();
  expect(screen.getByText('0%')).toBeInTheDocument();
  expect(screen.getByText('Chưa có nhóm nào')).toBeInTheDocument();
});

test('TC-F16-43 a failed load shows the Retry banner, and Retry asks again', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(http.get('*/api/admin/errors', () => (++calls === 1 ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : HttpResponse.json(ERRORS))));
  renderApp('/admin/errors');
  await user.click(await screen.findByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('region', { name: /^Yêu cầu thất bại/ })).toBeInTheDocument();
  expect(calls).toBe(2);
});

test('TC-F16-43 /admin/health: each part as a chip with its word and the time of its last good check, the agent host line under the agent, and the live check on opening', async () => {
  healthBody = health({ now: { ...health().now, agent: { state: 'down', lastGoodAt: '2026-12-01T02:44:00.000Z' }, embedder: { state: 'unknown', lastGoodAt: null }, agentLocal: { state: 'ok', lastGoodAt: '2026-12-01T03:02:00.000Z', checkedAt: '2026-12-01T03:02:00.000Z' } } });
  renderApp('/admin/health');
  expect(await screen.findByRole('heading', { level: 1, name: 'Tình trạng' })).toBeInTheDocument();
  const now = await screen.findByRole('region', { name: 'Bây giờ' });
  const card = (name: RegExp) => within(now).getByRole('heading', { name }).closest('li') as HTMLElement; // one ruled row a part
  expect(within(card(/^Express/)).getByText('Ổn')).toBeInTheDocument();
  expect(within(card(/^Trợ lý \(qua/)).getByText('Lỗi')).toBeInTheDocument();
  expect(card(/^Trợ lý \(qua/)).toHaveTextContent('Lần ổn gần nhất: 09:44'); // 02:44 UTC is 09:44 in Vietnam
  expect(card(/^Trợ lý \(qua/)).toHaveTextContent('Trên máy chủ riêng: Ổn');
  expect(within(card(/^Embedder/)).getByText('Không rõ')).toBeInTheDocument();
  expect(card(/^Embedder/)).toHaveTextContent('Chưa có lần nào ổn');
  expect(screen.queryByText(/vLLM/)).not.toBeInTheDocument(); // there is no model server to show (TC-F18-43)
  expect(healthCalls).toBe(1);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Làm mới' }));
  await waitFor(() => expect(healthCalls).toBe(2));
});

test('TC-F16-43 the history: a strip per part with its text summary and uptime; ok, partial, down and no data are counted, and grey is no data', async () => {
  renderApp('/admin/health');
  const history = await screen.findByRole('region', { name: 'Lịch sử 24 giờ' });
  expect(within(history).getByText('Express, 24 giờ qua: 287 ổn, 1 một phần, 0 lỗi, 0 không có dữ liệu')).toBeInTheDocument();
  expect(within(history).getByText('Trợ lý (qua địa chỉ công khai), 24 giờ qua: 285 ổn, 0 một phần, 2 lỗi, 1 không có dữ liệu')).toBeInTheDocument();
  const agent = within(history).getByText(/^Trợ lý \(qua địa chỉ công khai\)$/).closest('figure') as HTMLElement;
  expect(agent).toHaveTextContent('99,31% / 98%'); // 24 hours / 7 days, as the section's note says
  expect(history).toHaveTextContent('24 giờ / 7 ngày');
  expect(within(history).getByText(/^Embedder \(bge-m3\)$/).closest('figure')).toHaveTextContent(/– \/ /);
  const boxes = Array.from(agent.querySelectorAll('[title]'));
  expect(boxes).toHaveLength(288);
  expect(boxes[101]!.getAttribute('title')).toMatch(/Lỗi$/);
  expect(boxes[103]!.getAttribute('title')).toMatch(/Không có dữ liệu$/);
  expect(agent.querySelector('[aria-hidden="true"] [title]')).not.toBeNull(); // the boxes themselves are decorative: the summary says it all
  for (const word of ['Ổn', 'Một phần', 'Lỗi', 'Không có dữ liệu']) expect(within(history).getAllByText(word).length).toBeGreaterThan(0); // the legend, in words
});

test.each([
  ['no_data today', { kind: 'no_data' as const, since: '2026-12-01T02:12:00.000Z' }, 'Không có dữ liệu từ máy chủ trợ lý từ 09:12'],
  ['no_data yesterday', { kind: 'no_data' as const, since: '2026-11-30T02:12:00.000Z' }, 'Không có dữ liệu từ máy chủ trợ lý từ 30/11/26, 09:12'],
  ['agent_down', { kind: 'agent_down' as const, since: '2026-12-01T02:12:00.000Z' }, 'Trợ lý không trả lời từ 09:12'],
  ['nothing ever', { kind: 'no_data' as const, since: null }, 'Chưa nhận được dữ liệu nào từ máy chủ trợ lý'],
])('TC-F16-43 the banner (%s) is an alert in words', async (_name, banner, text) => {
  healthBody = health({ banner });
  renderApp('/admin/health');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(text);
});

test('TC-F16-43 the last time the tunnel was healed shows as a line of its own, and none shows nothing', async () => {
  healthBody = health({ healed: ['2026-12-01T01:20:00.000Z', '2026-12-01T02:44:00.000Z'] });
  renderApp('/admin/health');
  expect(await screen.findByRole('status')).toHaveTextContent('Đường hầm của trợ lý đã được tự sửa lần gần nhất lúc 09:44.'); // the newest of the two
});

test('TC-F16-43 with no heal in the last 24 hours the page has no heal line', async () => {
  renderApp('/admin/health');
  await screen.findByRole('region', { name: 'Bây giờ' });
  expect(screen.queryByText(/tự sửa/)).not.toBeInTheDocument();
});

test('TC-F16-43 the banner reads "No data from the agent host since 09:12" in English, and the page is English in full', async () => {
  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  healthBody = health({ banner: { kind: 'no_data', since: '2026-12-01T02:12:00.000Z' } });
  renderApp('/admin/health');
  expect(await screen.findByRole('heading', { level: 1, name: 'Health' })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('No data from the agent host since 09:12');
  expect(screen.getByText('Express, last 24 hours: 287 ok, 1 partial, 0 down, 0 no data')).toBeInTheDocument();
  expect(screen.getByText('On the agent host: OK (checked 10:02)')).toBeInTheDocument();
});

test('TC-F16-43 a failed health load shows the Retry banner and Retry asks again', async () => {
  const user = userEvent.setup();
  healthBody = HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 });
  renderApp('/admin/health');
  const retry = await screen.findByRole('button', { name: 'Thử lại' });
  healthBody = health();
  await user.click(retry);
  expect(await screen.findByRole('region', { name: 'Bây giờ' })).toBeInTheDocument();
});

test('TC-F16-21 the Errors and Health pages are in the menu for an admin; in English they say Errors and Health', async () => {
  const user = userEvent.setup();
  const first = renderApp('/admin/errors');
  await user.click(await screen.findByRole('button', { name: 'L, tài khoản' })); // phone: the admin pages are in the account sheet
  const nav = within(await screen.findByRole('dialog', { name: 'Tài khoản' })).getByRole('navigation', { name: 'Quản trị' });
  expect(within(nav).getByRole('link', { name: 'Lỗi' })).toHaveAttribute('href', '/admin/errors');
  expect(within(nav).getByRole('link', { name: 'Tình trạng' })).toHaveAttribute('href', '/admin/health');
  first.unmount();

  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  renderApp('/admin/errors');
  expect(await screen.findByRole('heading', { level: 1, name: 'Errors' })).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'L, account' }));
  const nav2 = within(await screen.findByRole('dialog', { name: 'Account' })).getByRole('navigation', { name: 'Admin' });
  expect(within(nav2).getByRole('link', { name: 'Errors' })).toHaveAttribute('href', '/admin/errors');
  expect(within(nav2).getByRole('link', { name: 'Health' })).toHaveAttribute('href', '/admin/health');
});

test.each(['/admin/errors', '/admin/health'])('TC-F16-21 a normal user gets the 403 screen on %s and the API is never asked', async (path) => {
  resetFake(LAN, true);
  renderApp(path);
  expect(await screen.findByRole('heading', { name: 'Không có quyền truy cập' })).toBeInTheDocument();
  expect(errorQueries).toHaveLength(0);
  expect(healthCalls).toBe(0);
  expect(fake.account?.role).toBe('user');
});

test('TC-F18-43 /admin/health shows Haiku 5.5 as a line under "Bây giờ" with a chip in words for its two states and this month\'s spend with no limit, is no error and no banner, and has no vLLM row; vi and en', async () => {
  const states = [['ok', 'Bật'], ['not_configured', 'Chưa cấu hình']] as const;
  for (const [state, word] of states) {
    healthBody = health({ haiku: { state, month: '2026-12', usd: 512.4213, inputTokens: 31000, outputTokens: 8000 } });
    const view = renderApp('/admin/health');
    const line = await screen.findByRole('region', { name: 'Haiku 5.5' });
    expect(within(line).getByText(word)).toBeInTheDocument();
    expect(within(line).getByText(/Tháng 12\/2026: .*512,42.* · 31\.000 vào \/ 8\.000 ra/)).toBeInTheDocument(); // far over the old $5 limit: still a plain figure
    if (state === 'not_configured') expect(within(line).getByText(/hạn mức chi tiêu trong Anthropic Console/)).toBeInTheDocument();
    else expect(within(line).queryByText(/Anthropic Console/)).not.toBeInTheDocument();
    expect(within(line).queryByText(/hạn mức tháng/)).not.toBeInTheDocument(); // there is no monthly limit to reach
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // not set up is not an error
    expect(screen.queryByText(/vLLM/)).not.toBeInTheDocument();
    view.unmount();
  }
  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  healthBody = health({ haiku: { state: 'ok', month: '2026-12', usd: 5, inputTokens: 1000, outputTokens: 200 } });
  renderApp('/admin/health');
  const english = await screen.findByRole('region', { name: 'Haiku 5.5' });
  expect(within(english).getByText('On')).toBeInTheDocument();
  expect(within(english).getByText(/12\/2026: \$5\.00 · 1,000 in \/ 200 out/)).toBeInTheDocument();
  expect(within(english).queryByText(/limit is reached/)).not.toBeInTheDocument();
});

test('TC-F18-55 (BUG-057) /admin/health shows a Haiku key that Anthropic refuses as failing with the code and error type, never "Bật"; vi and en', async () => {
  healthBody = health({ haiku: { state: 'failing', error: '400 invalid_request_error', month: '2026-12', usd: 0, inputTokens: 0, outputTokens: 0 } });
  const view = renderApp('/admin/health');
  const line = await screen.findByRole('region', { name: 'Haiku 5.5' });
  expect(within(line).getByText('Đang lỗi (400 invalid_request_error)')).toBeInTheDocument();
  expect(within(line).queryByText('Bật')).not.toBeInTheDocument();
  expect(within(line).getByText(/Anthropic từ chối mọi lần gọi/)).toBeInTheDocument();
  view.unmount();
  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  renderApp('/admin/health');
  const english = await screen.findByRole('region', { name: 'Haiku 5.5' });
  expect(within(english).getByText('Failing (400 invalid_request_error)')).toBeInTheDocument();
  expect(within(english).getByText(/Anthropic refuses every call/)).toBeInTheDocument();
});
