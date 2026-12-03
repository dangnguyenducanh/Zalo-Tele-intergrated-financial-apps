import { ThemeProvider } from '@mui/material';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';
import { makeStore } from '@/app/store';
import { getTheme } from '@/theme/theme';
import { TOKENS } from '@/theme/tokens';
import MoneyText from './MoneyText';

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};
const T = TOKENS.light;
const NB = ' '; // the no-break space Intl puts before ₫

function money(props: React.ComponentProps<typeof MoneyText>, language: 'vi' | 'en' = 'vi') {
  const store = makeStore();
  store.dispatch({ type: 'ui/languageChanged', payload: language });
  render(
    <Provider store={store}>
      <ThemeProvider theme={getTheme('light')}>
        <MoneyText {...props} />
      </ThemeProvider>
    </Provider>,
  );
}

test('TC-F19-08 spending is ink with a true minus; the sign comes from the type, the amount stays positive', () => {
  money({ amount: 45_000, type: 'expense' });
  const text = screen.getByText(`−45.000${NB}₫`);
  expect(getComputedStyle(text).color).toBe(rgb(T.ink));
  expect(getComputedStyle(text).whiteSpace).toBe('nowrap');
  expect(getComputedStyle(text).fontVariantNumeric).toBe('tabular-nums');
});

test('TC-F19-08 income is the income colour with a plus', () => {
  money({ amount: 15_000_000, type: 'income' });
  expect(getComputedStyle(screen.getByText(`+15.000.000${NB}₫`)).color).toBe(rgb(T.income));
});

test('TC-F19-08 a draft keeps its sign and goes ink3, whatever its type, so it reads as not yet counted', () => {
  money({ amount: 212_000, type: 'expense', draft: true });
  expect(getComputedStyle(screen.getByText(`−212.000${NB}₫`)).color).toBe(rgb(T.ink3));
});

test('TC-F19-08 a draft income keeps its plus but not the income colour', () => {
  money({ amount: 30_000, type: 'income', draft: true });
  expect(getComputedStyle(screen.getByText(`+30.000${NB}₫`)).color).toBe(rgb(T.ink3));
});

test('TC-F19-08 English puts the sign before the symbol; zero has no sign', () => {
  money({ amount: 45_000, type: 'expense' }, 'en');
  expect(screen.getByText('−₫45,000')).toBeInTheDocument();
});

test('TC-F19-08 zero is just 0 ₫, never −0 ₫', () => {
  money({ amount: 0, type: 'expense' });
  expect(screen.getByText(`0${NB}₫`)).toBeInTheDocument();
});

test('TC-F19-08 a plain negative balance (no type) uses the true minus too, and stays one unbroken word', () => {
  money({ amount: -2_150_000 });
  const text = screen.getByText(`−2.150.000${NB}₫`);
  expect(getComputedStyle(text).whiteSpace).toBe('nowrap');
});

test('TC-F19-09 a plain amount is inline and keeps the surrounding colour', () => {
  money({ amount: 45_000 });
  expect(screen.getByText(`45.000${NB}₫`).tagName).toBe('SPAN');
});

test('TC-F19-09 fit puts the figure in a block that measures its own width, so a long value can shrink to it and never clips', () => {
  money({ amount: -9_999_999_999_999, fit: true });
  const text = screen.getByText(`−9.999.999.999.999${NB}₫`);
  const box = text.parentElement!;
  expect(box).toHaveAttribute('data-fit', 'true');
  expect(text.getAttribute('style') ?? '').toMatch(/--money-fit: ?\d+(\.\d+)?cqi/); // 160 / 20 characters of the width, up to the size of the text around it
});

test('TC-F19-09 fit also works in a flex row: the block takes the room the other items leave and may shrink to 0, instead of collapsing to no width', () => {
  const store = makeStore();
  render(
    <Provider store={store}>
      <ThemeProvider theme={getTheme('light')}>
        <div data-testid="row" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, textAlign: 'right' }}>
          <span>Số dư</span>
          <MoneyText amount={-9_999_999_999_999} fit />
        </div>
      </ThemeProvider>
    </Provider>,
  );
  const box = screen.getByText(`−9.999.999.999.999${NB}₫`).parentElement!;
  expect(box.parentElement).toBe(screen.getByTestId('row'));
  const style = getComputedStyle(box);
  expect(style.display).toBe('block');
  expect(style.containerType).toBe('inline-size'); // it still measures its own width ...
  expect(style.flex).toBe('1 1 auto'); // ... which a flex row gives it by growing it, since a contained box has no width of its own
  expect(style.minWidth).toBe('0px'); // and the figure may be wider than the room, so it shrinks instead of pushing the row out
});
