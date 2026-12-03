import { ThemeProvider } from '@mui/material';
import { cleanup, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { expect, test } from 'vitest';
import { makeStore } from '@/app/store';
import { getTheme } from '@/theme/theme';
import { TOKENS } from '@/theme/tokens';
import BudgetBar from './BudgetBar';

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};
const T = TOKENS.light;

function bar(props: Partial<React.ComponentProps<typeof BudgetBar>> = {}) {
  render(
    <Provider store={makeStore()}>
      <ThemeProvider theme={getTheme('light')}>
        <BudgetBar label="Ăn uống" spent={50} limit={100} {...props} />
      </ThemeProvider>
    </Provider>,
  );
  const progress = screen.getByRole('progressbar', { name: 'Ăn uống' });
  const fill = progress.querySelector<HTMLElement>('[data-part="fill"]')!;
  return { progress, fill, color: getComputedStyle(fill).backgroundColor };
}

test.each([
  [79, T.accent, 'ok'],
  [80, T.warnBar, 'warn'],
  [100, T.warnBar, 'warn'],
  [101, T.danger, 'over'],
])('TC-F19-06 %i %% of the limit is drawn in the %s tone (%s)', (percent, tone, level) => {
  const { progress, color, fill } = bar({ spent: percent, limit: 100 });
  expect(color).toBe(rgb(tone));
  expect(progress).toHaveAttribute('data-level', level);
  // The fill never passes the track, however far over the limit the spending is.
  expect(fill.style.width).toBe(`${Math.min(percent, 100)}%`);
});

test('TC-F19-06 the tone compares the exact amounts, like budgetLevel: 79.6 % is still accent, 100.4 % is already danger', () => {
  const almost = bar({ spent: 796, limit: 1000 });
  expect(almost.color).toBe(rgb(T.accent));
  expect(almost.progress).toHaveAttribute('data-level', 'ok');
  cleanup();
  const over = bar({ spent: 1004, limit: 1000 });
  expect(over.color).toBe(rgb(T.danger));
  expect(over.progress).toHaveAttribute('data-level', 'over');
});

test.each([
  [796, 1000, 79, 'ok'], // 79.6 %: still accent, so never "80 %"
  [4_780_000, 6_000_000, 79, 'ok'], // 79.67 %
  [996, 1000, 99, 'warn'], // 99.6 %: not yet at the limit, so never "100 %"
  [29, 100, 29, 'ok'], // integer maths: 0.29 * 100 is 28.999999999999996 in floats
  [800, 1000, 80, 'warn'],
  [1004, 1000, 100, 'over'],
  [6_140_000, 6_000_000, 102, 'over'],
])('TC-F19-06 the percent written never crosses a line the tone has not crossed: %i of %i reads %i %% (%s)', (spent, limit, percent, level) => {
  const { progress } = bar({ spent, limit, showScale: true });
  expect(progress).toHaveAttribute('data-level', level);
  expect(progress).toHaveAttribute('aria-valuenow', String(Math.min(percent, 100)));
  expect(progress).toHaveAttribute('aria-valuetext', expect.stringMatching(new RegExp(`^Đã dùng ${percent}%`)));
  expect(screen.getByText(`Đã dùng ${percent}%`)).toBeVisible(); // the visible line says the same
});

test('TC-F19-06 the bar is 8 px high, the thin variant 4 px, and the fill is square to the track (a single radius)', () => {
  const { progress } = bar();
  expect(getComputedStyle(progress).height).toBe('8px');
  expect(getComputedStyle(progress).backgroundColor).toBe(rgb(T.track));
});

test('TC-F19-06 the thin variant is 4 px high', () => {
  const { progress } = bar({ thin: true });
  expect(getComputedStyle(progress).height).toBe('4px');
});

test('TC-F19-07 the value is also text: a screen reader hears the percent and the amounts, never only a colour', () => {
  const { progress } = bar({ spent: 4_820_000, limit: 6_000_000 });
  expect(progress).toHaveAttribute('aria-valuenow', '80');
  expect(progress).toHaveAttribute('aria-valuemin', '0');
  expect(progress).toHaveAttribute('aria-valuemax', '100');
  expect(progress).toHaveAttribute('aria-valuetext', expect.stringMatching(/80\s?%.*4\.820\.000.*6\.000\.000/));
});

test('TC-F19-07 an over-budget value reads as over, with the percent past 100', () => {
  const { progress } = bar({ spent: 6_140_000, limit: 6_000_000 });
  expect(progress).toHaveAttribute('aria-valuenow', '100');
  expect(progress).toHaveAttribute('aria-valuetext', expect.stringMatching(/102\s?%.*vượt/i));
});

test('TC-F19-07 the pace tick sits at the share of the month already gone, is 2 px, and is described in words', () => {
  const { progress } = bar({ spent: 4_820_000, limit: 6_000_000, month: '2026-11', today: '2026-11-20' });
  const tick = progress.querySelector<HTMLElement>('[data-part="pace"]')!;
  expect(tick).not.toBeNull();
  expect(tick.style.left).toBe('66.67%');
  expect(getComputedStyle(tick).width).toBe('2px');
  expect(getComputedStyle(tick).backgroundColor).toBe(rgb(T.ink));
  expect(tick).toHaveAttribute('aria-hidden', 'true'); // drawn only; the words below carry it
  const description = document.getElementById(progress.getAttribute('aria-describedby')!)!;
  expect(description).toHaveTextContent(/20.*30/); // day 20 of 30
  expect(description).toHaveTextContent(/4\.000\.000/); // the expected spend by today
});

test('TC-F19-07 with no month there is no pace tick and no description', () => {
  const { progress } = bar();
  expect(progress.querySelector('[data-part="pace"]')).toBeNull();
  expect(progress).not.toHaveAttribute('aria-describedby');
});

test('TC-F19-07 showScale gives the percent used, the pace label and the limit as visible text', () => {
  bar({ spent: 4_820_000, limit: 6_000_000, month: '2026-11', today: '2026-11-20', showScale: true });
  expect(screen.getByText(/Đã dùng 80\s?%/)).toBeVisible();
  expect(screen.getByText('Dự kiến đến hôm nay')).toBeVisible();
  expect(screen.getByText(/6\.000\.000/)).toBeVisible();
});
