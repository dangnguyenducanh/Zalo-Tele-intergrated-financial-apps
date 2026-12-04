import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test } from 'vitest';
import type { Category } from '@/features/categories/categoriesApi';
import { LAN, resetFake, server } from '@/test/fakeApi';
import { renderApp } from '@/test/renderApp';

// Cài đặt › Danh mục (was /categories) against an in-memory /api/categories (MSW). Default copies have names {vi, en};
// user-made ones have a name. The other sections get empty answers.
let categories: Category[] = [];
let sent: { method: string; body: unknown }[] = [];

const category = (fields: Partial<Category> & Pick<Category, 'id' | 'type'>): Category => ({
  keywords: [],
  icon: '',
  color: '',
  isFallback: false,
  ...fields,
});

beforeEach(() => {
  resetFake(LAN, true); // logged in as Lan, UI in Vietnamese
  categories = [
    category({
      id: 'c1',
      type: 'expense',
      names: { vi: 'Ăn uống', en: 'Food & drinks' },
      keywords: ['pho', 'bun'],
      icon: 'Restaurant',
      color: '#ef6c00',
    }),
    category({ id: 'c2', type: 'expense', names: { vi: 'Khác', en: 'Other' }, icon: 'Category', isFallback: true }),
    category({ id: 'c3', type: 'income', names: { vi: 'Lương', en: 'Salary' }, keywords: ['luong'], icon: 'Payments' }),
  ];
  sent = [];
  server.use(
    http.get('*/api/wallets', () => HttpResponse.json([])),
    http.get('*/api/sessions', () => HttpResponse.json([])),
    http.get('*/api/chat-links', () => HttpResponse.json([])),
    http.get('*/api/categories', () => HttpResponse.json(categories)),
    http.post('*/api/categories', async ({ request }) => {
      const body = (await request.json()) as Category;
      sent.push({ method: 'POST', body });
      const created = category({ ...body, id: `c${categories.length + 1}` });
      categories.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('*/api/categories/:id', async ({ request, params }) => {
      const body = (await request.json()) as Partial<Category>;
      sent.push({ method: 'PATCH', body });
      categories = categories.map((c) => (c.id === params.id ? { ...c, ...body } : c));
      return HttpResponse.json(categories.find((c) => c.id === params.id));
    }),
    http.delete('*/api/categories/:id', ({ params }) => {
      sent.push({ method: 'DELETE', body: params.id });
      categories = categories.filter((c) => c.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

const section = () => screen.findByRole('region', { name: 'Danh mục' });

test("TC-F3-04 keyword input strips diacritics: typing 'Phở Bò' saves the chip 'pho bo'", async () => {
  const user = userEvent.setup();
  renderApp('/settings#categories');

  const add = within(await section()).getByRole('button', { name: 'Thêm danh mục chi' });
  expect(add).toHaveTextContent('Thêm'); // the name starts with the visible word
  await user.click(add);
  const dialog = await screen.findByRole('dialog', { name: 'Thêm danh mục chi' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Tên danh mục' }), 'Ăn vặt');
  const keywords = within(dialog).getByRole('combobox', { name: 'Từ khoá cho bot' });
  await user.type(keywords, 'Phở Bò{Enter}');
  expect(within(dialog).getByRole('button', { name: 'pho bo' })).toBeInTheDocument(); // the chip, already normalised
  await user.type(keywords, 'Bánh Mì, ĐẬU{Enter}'); // a comma separates several keywords
  expect(within(dialog).queryByRole('button', { name: /^Xoá/ })).not.toBeInTheDocument(); // nothing to delete yet
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent).toEqual([
    {
      method: 'POST',
      body: { type: 'expense', name: 'Ăn vặt', keywords: ['pho bo', 'banh mi', 'dau'], icon: 'Category', color: '#757575' },
    },
  ]);
  expect(await screen.findByRole('listitem', { name: 'Ăn vặt' })).toHaveTextContent('pho bo');
});

test('TC-F3-06 Chi | Thu split expense and income; defaults show names in the UI language; the fallback cannot be deleted', async () => {
  const user = userEvent.setup();
  renderApp('/settings#categories');

  const types = within(await section()).getByRole('group', { name: 'Loại danh mục' });
  expect(within(types).getByRole('button', { name: 'Chi' })).toHaveAttribute('aria-pressed', 'true');
  const food = await screen.findByRole('listitem', { name: 'Ăn uống' });
  expect(food).toHaveTextContent('pho');
  expect(within(food).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Sửa Ăn uống']); // one pencil per row
  expect(screen.queryByRole('listitem', { name: 'Lương' })).not.toBeInTheDocument();

  // The fallback's dialog has no Delete.
  await user.click(within(screen.getByRole('listitem', { name: 'Khác' })).getByRole('button', { name: 'Sửa Khác' }));
  const dialog = await screen.findByRole('dialog', { name: 'Sửa danh mục' });
  expect(within(dialog).queryByRole('button', { name: /^Xoá/ })).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  await user.click(within(types).getByRole('button', { name: 'Thu' }));
  expect(await screen.findByRole('listitem', { name: 'Lương' })).toBeInTheDocument();
  expect(screen.queryByRole('listitem', { name: 'Ăn uống' })).not.toBeInTheDocument();
  expect(within(await section()).getByRole('button', { name: 'Thêm danh mục thu' })).toBeInTheDocument();

  // Switching the language (Giao diện) renames the default copies at once.
  await user.click(within(screen.getByRole('group', { name: 'Ngôn ngữ' })).getByRole('button', { name: 'English' }));
  expect(await screen.findByRole('listitem', { name: 'Salary' })).toBeInTheDocument();
});

test('TC-F3-06 editing a default copy keeps its bilingual name unless renamed; Delete in the dialog asks, then moves its transactions to "Khác"', async () => {
  const user = userEvent.setup();
  renderApp('/settings#categories');

  await user.click(within(await screen.findByRole('listitem', { name: 'Ăn uống' })).getByRole('button', { name: 'Sửa Ăn uống' }));
  let dialog = await screen.findByRole('dialog', { name: 'Sửa danh mục' });
  expect(within(dialog).getByRole('textbox', { name: 'Tên danh mục' })).toHaveValue('Ăn uống');
  await user.type(within(dialog).getByRole('combobox', { name: 'Từ khoá cho bot' }), 'cơm tấm{Enter}');
  await user.click(within(dialog).getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  // No `name` sent: the copy keeps names {vi, en}, so it still follows the UI language.
  expect(sent).toEqual([{ method: 'PATCH', body: { keywords: ['pho', 'bun', 'com tam'], icon: 'Restaurant', color: '#ef6c00' } }]);

  await user.click(within(screen.getByRole('listitem', { name: 'Ăn uống' })).getByRole('button', { name: 'Sửa Ăn uống' }));
  dialog = await screen.findByRole('dialog', { name: 'Sửa danh mục' });
  const remove = within(dialog).getByRole('button', { name: 'Xoá danh mục Ăn uống' });
  expect(remove).toHaveTextContent('Xoá');
  await user.click(remove);
  const confirm = await screen.findByRole('dialog', { name: 'Xoá danh mục?' });
  expect(confirm).toHaveTextContent('Các giao dịch của danh mục "Ăn uống" sẽ chuyển sang danh mục "Khác".');
  expect(sent).toHaveLength(1); // asked first
  await user.click(within(confirm).getByRole('button', { name: 'Xoá' }));
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Ăn uống' })).not.toBeInTheDocument());
  expect(sent.at(-1)).toEqual({ method: 'DELETE', body: 'c1' });
});

test('TC-F3-06 a row shows five keywords and "+N" for the rest, which a screen reader hears as a count, in vi and en', async () => {
  categories[0]!.keywords = ['pho', 'bun', 'com', 'banh mi', 'tra sua', 'che', 'xoi'];
  const user = userEvent.setup();
  renderApp('/settings#categories');

  const food = await screen.findByRole('listitem', { name: 'Ăn uống' });
  expect(food).toHaveTextContent('tra sua');
  expect(food).not.toHaveTextContent('che');
  expect(within(food).getByText('+2')).toHaveAttribute('aria-hidden', 'true');
  expect(within(food).getByText('và 2 từ khoá khác')).toBeInTheDocument();

  await user.click(within(screen.getByRole('group', { name: 'Ngôn ngữ' })).getByRole('button', { name: 'English' }));
  expect(await within(await screen.findByRole('listitem', { name: 'Food & drinks' })).findByText('and 2 more keywords')).toBeInTheDocument();
});

test('TC-F3-06 a category list that fails to load says so, and Retry loads it', async () => {
  server.use(http.get('*/api/categories', () => HttpResponse.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 }), { once: true }));
  const user = userEvent.setup();
  renderApp('/settings#categories');

  const region = await section();
  expect(await within(region).findByText('Không tải được danh sách danh mục.')).toBeInTheDocument();
  await user.click(within(region).getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('listitem', { name: 'Ăn uống' })).toBeInTheDocument();
});
