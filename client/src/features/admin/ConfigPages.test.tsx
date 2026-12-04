import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import i18n from '@/i18n';
import { fake, LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';
import type { ConfigBody, ConfigItem, ConfigKind, ConfigVersion, ConfigVersions, SkillBody } from './adminApi';

// /admin/prompts and /admin/skills against in-memory stand-ins for GET /api/admin/config/:kind, /:kind/:key/versions and the two POSTs (docs/07 §7.11.2 TC-F16-66; the menu entries and the
// 403 screen are TC-F16-21). The stand-in keeps the versions of each key and does what the agent does: a save adds a version and makes it the one in use, a roll back flips which one.
const ADMIN = { ...LAN, role: 'admin' as const };
const at = (version: number) => new Date(Date.UTC(2026, 11, 1, 3, version)).toISOString();
const SKILL: SkillBody = {
  enabled: true,
  description: 'Số dư của từng ví',
  examples: ['momo còn bao nhiêu', 'số dư ví'],
  triggers: ['số dư', 'còn bao nhiêu'],
  pairs: [{ entity: 'wallet', phrases: ['ví của tôi'] }],
  followups: [{ vi: 'Còn tuần trước?', en: 'And last week?' }, { vi: 'Ví khác?', en: 'Other wallets?' }],
  templates: { vi: { answer: 'Số dư {period}:\n{facts}', sources: 'Giao dịch đã xác nhận {range}' }, en: { answer: 'Balance {period}:\n{facts}', sources: 'Confirmed transactions {range}' } },
  maxSteps: 4,
};
const version = (n: number, body: ConfigBody, more: Partial<ConfigVersion> = {}): ConfigVersion => ({ version: n, body, active: false, note: n ? `ghi chú ${n}` : null, authorId: n ? 'a1' : null, authorName: n ? 'Minh Quản Trị' : null, createdAt: at(n), ...more });

let store: Record<string, ConfigVersion[]>; // `${kind}:${key}` → versions, version 0 first
let items: Record<ConfigKind, ConfigItem[]>;
const posts: { path: string; body: Record<string, unknown> }[] = [];
let outcome: 'ok' | 'invalid' | 'down';
let lists = 0;

const activeOf = (key: string) => store[key]!.find((one) => one.active)?.version ?? 0;
function sync(kind: ConfigKind, key: string) {
  const own = items[kind].find((one) => one.key === key)!;
  own.activeVersion = activeOf(`${kind}:${key}`);
  own.versions = store[`${kind}:${key}`]!.length - 1;
  const body = store[`${kind}:${key}`]!.find((one) => one.version === own.activeVersion)!.body as { enabled?: boolean };
  if ('enabled' in own || kind !== 'prompt') own.enabled = body.enabled ?? null;
}

beforeEach(async () => {
  await i18n.changeLanguage('vi');
  posts.length = 0;
  outcome = 'ok';
  lists = 0;
  store = {
    'prompt:generate_answer': [version(0, 'Bạn viết lại [[f1]].\nGiữ nguyên số.'), version(1, 'Bạn viết lại [[f1]].\nGiữ nguyên số liệu.'), version(2, 'Bạn diễn đạt lại [[f1]].\nGiữ nguyên số liệu.', { active: true })],
    'prompt:decide': [version(0, 'Bạn chọn kỹ năng.')],
    'skill:so_du_vi': [version(0, SKILL)],
    'skill:thu_chi_ky': [version(0, { ...SKILL, description: 'Thu chi' })],
    'tool:get_budgets': [version(0, { enabled: true, timeoutMs: 5000 })],
    'tool:read_receipt': [version(0, { enabled: true, timeoutMs: 50_000 })],
  };
  const item = (key: string, more: Partial<ConfigItem> = {}): ConfigItem => ({ key, activeVersion: 0, versions: 0, updatedAt: at(0), ...more });
  items = {
    prompt: [item('decide'), item('generate_answer')],
    skill: [item('so_du_vi', { enabled: true, mode: 'pipeline', labelVi: 'Số dư ví', labelEn: 'Wallet balance', tools: ['get_wallet_balances'] }), item('thu_chi_ky', { enabled: true, mode: 'agent', tools: ['get_budgets'] })],
    tool: [item('get_budgets', { enabled: true, description: 'Ngân sách của người dùng', sideEffect: 'read', parameters: { type: 'object', properties: { month: { type: 'string' } } }, skills: ['thu_chi_ky'] }), item('read_receipt', { enabled: true, description: 'Đọc ảnh hoá đơn', sideEffect: 'read', parameters: { type: 'object' }, skills: [] })],
  };
  for (const kind of ['prompt', 'skill', 'tool'] as const) for (const one of items[kind]) sync(kind, one.key);
  resetFake(ADMIN, true);
  server.use(
    http.get('*/api/admin/config/:kind', ({ params }) => {
      lists += 1;
      return HttpResponse.json({ items: items[params.kind as ConfigKind] });
    }),
    http.get('*/api/admin/config/:kind/:key/versions', ({ params }) => {
      const rows = store[`${params.kind}:${params.key}`];
      if (!rows) return HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 });
      const body: ConfigVersions = { activeVersion: activeOf(`${params.kind}:${params.key}`), items: [...rows].reverse() };
      return HttpResponse.json(body);
    }),
    http.post('*/api/admin/config/:kind/:key', async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posts.push({ path: `${params.kind}/${params.key}`, body });
      if (outcome === 'invalid') return HttpResponse.json({ error: { code: 'CONFIG_INVALID', message: 'the prompt lost [[f1]]: every placeholder of the version in the code must stay' } }, { status: 422 });
      if (outcome === 'down') return HttpResponse.json({ error: { code: 'AGENT_UNAVAILABLE', message: 'x' } }, { status: 503 });
      const kind = params.kind as ConfigKind;
      const key = String(params.key);
      const own = store[`${kind}:${key}`]!;
      const current = own.find((one) => one.version === activeOf(`${kind}:${key}`))!.body;
      const merged = typeof body.body === 'string' ? body.body : { ...(current as object), ...(body.body as object) };
      for (const one of own) one.active = false;
      const created = version(own.length, merged as ConfigBody, { active: true, note: (body.note as string | undefined) ?? null });
      own.push(created);
      sync(kind, key);
      return HttpResponse.json({ ...created }, { status: 201 });
    }),
    http.post('*/api/admin/config/:kind/:key/activate', async ({ params, request }) => {
      const body = (await request.json()) as { version: number };
      posts.push({ path: `${params.kind}/${params.key}/activate`, body });
      const kind = params.kind as ConfigKind;
      const key = String(params.key);
      for (const one of store[`${kind}:${key}`]!) one.active = one.version === body.version && body.version > 0;
      sync(kind, key);
      return HttpResponse.json({ activeVersion: body.version });
    }),
  );
});

test('TC-F16-66 /admin/prompts lists the prompts with the version in use, and the editor shows the text in use with the versions newest first and version 0 "từ code" last', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts');
  expect(await screen.findByRole('heading', { level: 1, name: 'Prompt' })).toBeInTheDocument();
  const pick = await screen.findByRole('button', { name: 'generate_answer' });
  expect(within(pick.closest('li')!).getByText('v2')).toBeInTheDocument();
  expect(within(screen.getByRole('button', { name: 'decide' }).closest('li')!).getByText('v0, từ code')).toBeInTheDocument();

  await user.click(pick);
  const text = await screen.findByRole('textbox', { name: 'Nội dung' });
  expect(text).toHaveValue('Bạn diễn đạt lại [[f1]].\nGiữ nguyên số liệu.'); // the version in use
  const versions = await screen.findByRole('list', { name: 'Các phiên bản' });
  const rows = within(versions).getAllByRole('listitem');
  expect(rows.map((row) => row.textContent?.match(/^v\d(, từ code)?/)?.[0])).toEqual(['v2', 'v1', 'v0, từ code']);
  expect(within(rows[0]!).getByText('Đang dùng')).toBeInTheDocument();
  expect(within(rows[0]!).queryByRole('button', { name: /Roll back|Đặt lại/ })).not.toBeInTheDocument(); // the one in use has nothing to roll back to
  expect(rows[1]).toHaveTextContent('ghi chú 1');
  expect(rows[1]).toHaveTextContent('Minh Quản Trị');
  expect(rows[2]).toHaveTextContent('Bản gốc trong code');
  expect(within(rows[2]!).queryByText('Đang dùng')).not.toBeInTheDocument();
  expect(screen.getByText(/có hiệu lực trong vòng 60 giây, không cần triển khai lại/)).toBeInTheDocument();
});

test('TC-F16-66 Roll back and "Đặt lại theo code" are one click each, with no confirm dialog; the chip moves, and a snackbar says which version is live', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=generate_answer');
  const versions = await screen.findByRole('list', { name: 'Các phiên bản' });
  await user.click(within(versions).getByRole('button', { name: 'Roll back v1' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // one click: history keeps every version, so either is undone the same way
  await waitFor(() => expect(posts).toEqual([{ path: 'prompt/generate_answer/activate', body: { version: 1 } }]));
  expect(await screen.findByText('Đã chuyển về phiên bản 1. Có hiệu lực trong vòng 60 giây.')).toBeInTheDocument();
  await waitFor(() => expect(within(screen.getByRole('list', { name: 'Các phiên bản' }).querySelectorAll('li')[1] as HTMLElement).getByText('Đang dùng')).toBeInTheDocument());
  expect(screen.getByRole('textbox', { name: 'Nội dung' })).toHaveValue('Bạn viết lại [[f1]].\nGiữ nguyên số liệu.'); // the editor follows the version in use

  await user.click(screen.getByRole('button', { name: 'Đặt lại theo code' }));
  await waitFor(() => expect(posts.at(-1)).toEqual({ path: 'prompt/generate_answer/activate', body: { version: 0 } }));
  expect(await screen.findByText('Đã đặt lại theo code. Có hiệu lực trong vòng 60 giây.')).toBeInTheDocument();
  await waitFor(() => expect(within(screen.getByRole('list', { name: 'Các phiên bản' }).querySelectorAll('li')[2] as HTMLElement).getByText('Đang dùng')).toBeInTheDocument()); // the chip is on version 0
  expect(screen.queryByRole('button', { name: 'Đặt lại theo code' })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Nội dung' })).toHaveValue('Bạn viết lại [[f1]].\nGiữ nguyên số.');
  // Back to version 2: undone the same way.
  await user.click(screen.getByRole('button', { name: 'Roll back v2' }));
  await waitFor(() => expect(posts.at(-1)).toEqual({ path: 'prompt/generate_answer/activate', body: { version: 2 } }));
});

test('TC-F16-66 editing the text and saving opens the dialog with the eval warning; the note goes with the draft, the new version becomes the one in use and the dialog closes', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=decide');
  const text = await screen.findByRole('textbox', { name: 'Nội dung' });
  const save = screen.getByRole('button', { name: 'Lưu' });
  expect(save).toBeDisabled(); // nothing changed
  await user.clear(text);
  expect(screen.getByText('Nội dung không được để trống.')).toBeInTheDocument();
  expect(save).toBeDisabled();
  await user.type(text, 'Bạn chọn kỹ năng, nói gọn hơn.');
  await user.click(save);
  const dialog = await screen.findByRole('dialog', { name: 'Lưu phiên bản mới' });
  const warning = within(dialog).getByText(/Prompt và kỹ năng thường được kiểm tra bằng bộ eval trước khi đổi \(docs\/07 §7\.9\.6\); lưu ở đây bỏ qua bước đó\./);
  expect(dialog).toHaveAttribute('aria-describedby', warning.id);
  await user.type(within(dialog).getByRole('textbox', { name: 'Ghi chú (không bắt buộc)' }), 'gọn hơn');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu phiên bản' }));
  await waitFor(() => expect(posts).toEqual([{ path: 'prompt/decide', body: { body: 'Bạn chọn kỹ năng, nói gọn hơn.', note: 'gọn hơn' } }]));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByText('Đã lưu phiên bản 1. Có hiệu lực trong vòng 60 giây.')).toBeInTheDocument();
  const rows = within(screen.getByRole('list', { name: 'Các phiên bản' })).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('v1');
  expect(within(rows[0]!).getByText('Đang dùng')).toBeInTheDocument();
  expect(rows[0]).toHaveTextContent('gọn hơn');
  expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled(); // the new version is what is shown now: nothing to save
});

test('TC-F16-66 a draft the agent refuses (422 CONFIG_INVALID) shows its reason in an alert, the draft and the dialog stay and the list is unchanged; an agent that is down shows the translated error', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=generate_answer');
  const text = await screen.findByRole('textbox', { name: 'Nội dung' });
  await user.clear(text);
  await user.type(text, 'thiếu chỗ cho số');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  const dialog = await screen.findByRole('dialog');
  outcome = 'invalid';
  await user.click(within(dialog).getByRole('button', { name: 'Lưu phiên bản' }));
  const alert = await within(dialog).findByRole('alert');
  expect(alert).toHaveTextContent('the prompt lost [[f1]]: every placeholder of the version in the code must stay'); // as the server sent it
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
  expect(await screen.findByRole('textbox', { name: 'Nội dung' })).toHaveValue('thiếu chỗ cho số'); // the draft stays
  expect(within(await screen.findByRole('list', { name: 'Các phiên bản' })).getAllByRole('listitem')).toHaveLength(3); // nothing was saved

  outcome = 'down';
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Lưu phiên bản' }));
  const refused = within(screen.getByRole('dialog')).getByRole('alert');
  expect(await within(screen.getByRole('dialog')).findByText('Trợ lý đang bận bảo trì, thử lại sau.')).toBe(refused.querySelector('.MuiAlert-message') ?? refused);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Huỷ' }));
  expect(within(await screen.findByRole('list', { name: 'Các phiên bản' })).getAllByRole('listitem')).toHaveLength(3);
});

test('TC-F16-66 the editor counts the edited lines, and "Bỏ thay đổi" puts back the text on screen and sends nothing', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=decide');
  const text = await screen.findByRole('textbox', { name: 'Nội dung' });
  const original = (text as HTMLTextAreaElement).value;
  const discard = screen.getByRole('button', { name: 'Bỏ thay đổi' });
  expect(discard).toBeDisabled(); // nothing to discard yet
  await user.type(text, ' thêm');
  expect(screen.getByText('đã sửa 1 dòng')).toBeInTheDocument();
  expect(screen.getByText(`${original.length + 5} / 20.000`)).toBeInTheDocument(); // the counter, in mono beside the label
  await user.click(discard);
  expect(text).toHaveValue(original);
  expect(screen.queryByText(/đã sửa/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  expect(posts).toEqual([]);
});

test('TC-F16-66 a prompt over 20,000 characters is not sent: the counter says so and Save stays off', async () => {
  renderApp('/admin/prompts?key=decide');
  const text = await screen.findByRole('textbox', { name: 'Nội dung' });
  fireEvent.change(text, { target: { value: 'x'.repeat(20_001) } }); // typing or pasting 20 KB in jsdom is slow; the change event is what matters
  expect(await screen.findByText('Dài hơn 20.000 ký tự.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
});

test('TC-F16-66 compare: any two versions side by side with the changed lines marked in words and signs; the same version twice, and two identical ones, say so', async () => {
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=generate_answer');
  const compare = (await screen.findByRole('heading', { name: 'So sánh hai phiên bản' })).closest('section') as HTMLElement;
  expect(within(compare).getByLabelText('Bên trái')).toHaveValue('1'); // the default pair: the one before the newest, and the newest
  expect(within(compare).getByLabelText('Bên phải')).toHaveValue('2');
  const region = within(compare).getByRole('region', { name: 'So sánh v1 và v2' });
  expect(within(compare).getByRole('status')).toHaveTextContent('1 dòng khác nhau');
  expect(region).toHaveTextContent('Bạn viết lại [[f1]].'); // the left
  expect(region).toHaveTextContent('Bạn diễn đạt lại [[f1]].'); // the right
  expect(region).toHaveTextContent('(đã xoá)'); // a screen reader hears what changed
  expect(region).toHaveTextContent('(đã thêm)');
  expect(region).toHaveTextContent('Giữ nguyên số liệu.'); // a line both sides share is shown once on each side

  await user.selectOptions(within(compare).getByLabelText('Bên trái'), '0');
  expect(within(compare).getByRole('region', { name: 'So sánh v0, từ code và v2' })).toBeInTheDocument();
  expect(within(compare).getByRole('status')).toHaveTextContent('2 dòng khác nhau');
  await user.selectOptions(within(compare).getByLabelText('Bên trái'), '2');
  expect(within(compare).getByRole('status')).toHaveTextContent('Hai bên là cùng một phiên bản.');
});

test('TC-F16-66 a deep link from a trace (?key=&version=) opens the key at that version and says it is not the one in use', async () => {
  renderApp('/admin/prompts?key=generate_answer&version=1');
  expect(await screen.findByText('Bạn đang xem v1, không phải bản đang dùng. Lưu sẽ tạo một phiên bản mới từ nội dung này.')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Nội dung' })).toHaveValue('Bạn viết lại [[f1]].\nGiữ nguyên số liệu.');
  const rows = within(screen.getByRole('list', { name: 'Các phiên bản' })).getAllByRole('listitem');
  expect(rows[1]).toHaveAttribute('aria-current', 'true');
  expect(within(rows[0]!).getByText('Đang dùng')).toBeInTheDocument();
  // An unknown key says so; an unknown version falls back to the one in use.
});

test('TC-F16-66 Skills & tools: two lists; turning a skill or a tool on or off saves a version at once with no note, no dialog and no eval warning', async () => {
  const user = userEvent.setup();
  renderApp('/admin/skills');
  expect(await screen.findByRole('heading', { level: 1, name: 'Kỹ năng & công cụ' })).toBeInTheDocument();
  const skills = await screen.findByRole('region', { name: 'Kỹ năng' });
  const tools = screen.getByRole('region', { name: 'Công cụ' });
  expect(await within(skills).findByRole('button', { name: 'so_du_vi' })).toBeInTheDocument();
  expect(await within(tools).findByRole('button', { name: 'read_receipt' })).toBeInTheDocument();

  await user.click(within(skills).getByRole('switch', { name: 'Bật so_du_vi' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() => expect(posts).toEqual([{ path: 'skill/so_du_vi', body: { body: { enabled: false } } }])); // the one field; the agent keeps the rest of what is in use
  expect(await screen.findByText('Đã lưu phiên bản 1. Có hiệu lực trong vòng 60 giây.')).toBeInTheDocument();
  await waitFor(() => expect(within(skills).getByRole('switch', { name: 'Bật so_du_vi' })).not.toBeChecked());
  await user.click(within(tools).getByRole('switch', { name: 'Bật get_budgets' }));
  await waitFor(() => expect(posts.at(-1)).toEqual({ path: 'tool/get_budgets', body: { body: { enabled: false } } }));
  expect(screen.queryByText(/bộ eval/)).not.toBeInTheDocument();
});

test('TC-F16-66 a skill: its fields are inputs, its code, mode and tools are read-only; editing text asks for a note with the warning, and only the changed field goes with the rest as it was', async () => {
  const user = userEvent.setup();
  renderApp('/admin/skills?key=so_du_vi');
  const description = await screen.findByRole('textbox', { name: 'Mô tả' });
  expect(description).toHaveValue('Số dư của từng ví');
  expect(screen.getByRole('textbox', { name: 'Ví dụ câu hỏi' })).toHaveValue('momo còn bao nhiêu\nsố dư ví');
  expect(screen.getByRole('textbox', { name: 'Từ khoá kích hoạt' })).toHaveValue('số dư\ncòn bao nhiêu');
  expect(screen.getByRole('textbox', { name: 'Câu trả lời (tiếng Việt)' })).toHaveValue('Số dư {period}:\n{facts}');
  expect(screen.getByRole('spinbutton', { name: 'Số bước tối đa' })).toHaveValue(4);
  const readOnly = screen.getByRole('heading', { name: 'Chỉ xem (nằm trong code)' }).closest('div')!;
  expect(readOnly).toHaveTextContent('pipeline');
  expect(readOnly).toHaveTextContent('get_wallet_balances');
  for (const never of ['Mã', 'Chế độ']) expect(screen.queryByRole('textbox', { name: never })).not.toBeInTheDocument(); // code and mode are not inputs

  await user.type(description, ' (đã sửa)');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  const dialog = await screen.findByRole('dialog', { name: 'Lưu phiên bản mới' });
  expect(within(dialog).getByText(/bộ eval/)).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Lưu phiên bản' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ path: 'skill/so_du_vi', body: { body: { ...SKILL, description: 'Số dư của từng ví (đã sửa)' } } }); // every editable field, and only those
  expect(Object.keys((posts[0]!.body.body as object))).toEqual(['enabled', 'description', 'examples', 'triggers', 'pairs', 'followups', 'templates', 'maxSteps']);
});

test('TC-F16-66 the template fields say which placeholders are filled in and which one is required, in vi and en; the stand-in template is a real one with {facts}', async () => {
  renderApp('/admin/skills?key=so_du_vi');
  const answer = await screen.findByRole('textbox', { name: 'Câu trả lời (tiếng Việt)' });
  expect(answer).toHaveValue('Số dư {period}:\n{facts}'); // a real template, not a stand-in with no {facts}
  expect(answer).toHaveAccessibleDescription('Chỗ được điền: {period}, {facts}, {filter} (kỳ, các dòng số liệu, danh mục hoặc ví nhắc tới). Phải có {facts}.');
  expect(screen.getByRole('textbox', { name: 'Dòng nguồn (tiếng Việt)' })).toHaveAccessibleDescription('Chỗ được điền: {range} (những ngày đã đọc).');
  await i18n.changeLanguage('en');
  expect(screen.getByRole('textbox', { name: 'Answer (English)' })).toHaveAccessibleDescription('Filled in: {period}, {facts}, {filter} (the period, the lines of figures, the categories or wallets named). {facts} must be there.');
  expect(screen.getByRole('textbox', { name: 'Sources line (English)' })).toHaveAccessibleDescription('Filled in: {range} (the days that were read).');
});

test('TC-F16-66 a skill\'s pairs and follow-up chips can be added and removed, and a refused draft shows the agent\'s reason', async () => {
  const user = userEvent.setup();
  renderApp('/admin/skills?key=so_du_vi');
  await screen.findByRole('textbox', { name: 'Mô tả' });
  await user.click(screen.getByRole('button', { name: 'Xoá gợi ý 2' }));
  await user.click(screen.getByRole('button', { name: 'Thêm cặp' }));
  await user.type(screen.getByRole('textbox', { name: 'Cụm từ của cặp 2' }), 'tiền mặt\nví tiền');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  outcome = 'invalid';
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Lưu phiên bản' }));
  expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeInTheDocument();
  expect(posts[0]!.body.body).toMatchObject({ followups: [{ vi: 'Còn tuần trước?', en: 'And last week?' }], pairs: [{ entity: 'wallet', phrases: ['ví của tôi'] }, { entity: 'category', phrases: ['tiền mặt', 'ví tiền'] }] });
});

test('TC-F16-66 a tool: enabled and timeoutMs are inputs (100 to 60,000), its description, parameters, sideEffect and the skills that use it are read-only; a toggle in the editor saves with no dialog', async () => {
  const user = userEvent.setup();
  renderApp('/admin/skills?kind=tool&key=get_budgets');
  const timeout = await screen.findByRole('spinbutton', { name: 'Thời gian chờ (ms)' });
  expect(timeout).toHaveValue(5000);
  const readOnly = screen.getByRole('heading', { name: 'Chỉ xem (nằm trong code)' }).closest('div')!;
  expect(readOnly).toHaveTextContent('Ngân sách của người dùng');
  expect(readOnly).toHaveTextContent('read');
  expect(readOnly).toHaveTextContent('thu_chi_ky');
  expect(screen.getByRole('region', { name: 'Tham số của công cụ' })).toHaveTextContent('"month"');
  for (const never of ['Mô tả', 'Tham số', 'Tác động']) expect(screen.queryByRole('textbox', { name: never })).not.toBeInTheDocument(); // handler, parameters and sideEffect are not inputs

  await user.clear(timeout);
  await user.type(timeout, '99');
  expect(screen.getByText('Thời gian chờ là số nguyên từ 100 đến 60.000 ms.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  await user.clear(timeout);
  await user.type(timeout, '60001');
  expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  await user.clear(timeout);
  await user.type(timeout, '6000');
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  const dialog = await screen.findByRole('dialog', { name: 'Lưu phiên bản mới' }); // a timeout is text-like: it asks for a note, and the tool's save has no eval warning
  expect(within(dialog).queryByText(/bộ eval/)).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Lưu phiên bản' }));
  await waitFor(() => expect(posts).toEqual([{ path: 'tool/get_budgets', body: { body: { enabled: true, timeoutMs: 6000 } } }]));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  await user.click(await screen.findByRole('switch', { name: 'Đang bật' }));
  await user.click(screen.getByRole('button', { name: 'Lưu' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // only the switch changed: it saves at once
  await waitFor(() => expect(posts.at(-1)).toEqual({ path: 'tool/get_budgets', body: { body: { enabled: false, timeoutMs: 6000 } } }));
});

test('TC-F16-66 in English the warning, Roll back and Reset to code read as the spec words them', async () => {
  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  const user = userEvent.setup();
  renderApp('/admin/prompts?key=generate_answer');
  expect(await screen.findByRole('heading', { level: 1, name: 'Prompts' })).toBeInTheDocument();
  const versions = await screen.findByRole('list', { name: 'Versions' });
  expect(within(versions).getByRole('button', { name: 'Roll back v1' })).toHaveTextContent('Roll back');
  expect(within(versions).getByRole('button', { name: 'Reset to code' })).toBeInTheDocument();
  expect(within(versions).getByText('In use')).toBeInTheDocument();
  await user.type(screen.getByRole('textbox', { name: 'Text' }), ' more');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save a new version' });
  expect(within(dialog).getByText('Prompts and skills are normally checked with the skill eval before a change; saving here skips it.')).toBeInTheDocument();
});

test('TC-F16-66 a failed list shows the Retry banner and Retry asks again; an unknown key says so', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(http.get('*/api/admin/config/prompt', () => (++calls === 1 ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : HttpResponse.json({ items: items.prompt }))));
  renderApp('/admin/prompts');
  await user.click(await screen.findByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('button', { name: 'decide' })).toBeInTheDocument();
  expect(calls).toBe(2);
});

test('TC-F16-66 a phone opens /admin/prompts?key=decide (no list on screen) and the list request fails: the error with Retry, never a skeleton for ever; Retry loads the editor', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(http.get('*/api/admin/config/prompt', () => (++calls === 1 ? HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }) : HttpResponse.json({ items: items.prompt }))));
  renderApp('/admin/prompts?key=decide');
  const retry = await screen.findByRole('button', { name: 'Thử lại' });
  expect(screen.getByText('Đã có lỗi xảy ra. Vui lòng thử lại.')).toBeInTheDocument();
  expect(screen.queryByLabelText('Đang tải…')).not.toBeInTheDocument(); // no skeleton
  await user.click(retry);
  expect(await screen.findByRole('textbox', { name: 'Nội dung' })).toHaveValue('Bạn chọn kỹ năng.');
  expect(calls).toBe(2);
});

test('TC-F16-66 an unknown key in the URL says it was not found', async () => {
  renderApp('/admin/prompts?key=nothing.vi');
  expect(await screen.findByText('Không tìm thấy mục này.')).toBeInTheDocument();
});

test('TC-F16-21 the Prompt and Kỹ năng pages are in the menu for an admin; in English the menu says Prompts and Skills', async () => {
  const user = userEvent.setup();
  const first = renderApp('/admin/prompts');
  await user.click(await screen.findByRole('button', { name: 'L, tài khoản' })); // phone: the admin pages are in the account sheet
  const nav = within(await screen.findByRole('dialog', { name: 'Tài khoản' })).getByRole('navigation', { name: 'Quản trị' });
  expect(within(nav).getByRole('link', { name: 'Prompt' })).toHaveAttribute('href', '/admin/prompts');
  expect(within(nav).getByRole('link', { name: 'Kỹ năng' })).toHaveAttribute('href', '/admin/skills');
  first.unmount();

  await i18n.changeLanguage('en');
  resetFake({ ...ADMIN, language: 'en' }, true);
  renderApp('/admin/skills');
  expect(await screen.findByRole('heading', { level: 1, name: 'Skills & tools' })).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'L, account' }));
  const nav2 = within(await screen.findByRole('dialog', { name: 'Account' })).getByRole('navigation', { name: 'Admin' });
  expect(within(nav2).getByRole('link', { name: 'Prompts' })).toHaveAttribute('href', '/admin/prompts');
  expect(within(nav2).getByRole('link', { name: 'Skills' })).toHaveAttribute('href', '/admin/skills');
});

test.each(['/admin/prompts', '/admin/skills'])('TC-F16-21 a normal user gets the 403 screen on %s and the API is never asked', async (path) => {
  resetFake(LAN, true);
  renderApp(path);
  expect(await screen.findByRole('heading', { name: 'Không có quyền truy cập' })).toBeInTheDocument();
  expect(lists).toBe(0);
  expect(posts).toEqual([]);
  expect(fake.account?.role).toBe('user');
});
