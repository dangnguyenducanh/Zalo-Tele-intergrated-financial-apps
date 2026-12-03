import { Alert, Button, Chip, Paper, ThemeProvider } from '@mui/material';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { describe, expect, test } from 'vitest';
import { makeStore } from '@/app/store';
import { showSnackbar } from '@/app/uiSlice';
import AppSnackbar from '@/components/AppSnackbar';
import { getTheme, POPUP_SHADOW } from './theme';
import { TOKENS } from './tokens';

const rgb = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

test('TC-F19-03 the light and the dark theme carry the Foundations tokens', () => {
  for (const mode of ['light', 'dark'] as const) {
    const { palette } = getTheme(mode);
    const tokens = TOKENS[mode];
    expect(palette.background.default).toBe(tokens.canvas);
    expect(palette.background.paper).toBe(tokens.surface);
    expect(palette.sidebar).toBe(tokens.sidebar);
    expect(palette.sunken).toBe(tokens.sunken);
    expect(palette.text.primary).toBe(tokens.ink);
    expect(palette.text.secondary).toBe(tokens.ink2);
    expect(palette.ink3).toBe(tokens.ink3);
    expect(palette.divider).toBe(tokens.rule);
    expect(palette.border).toBe(tokens.border);
    expect(palette.primary.main).toBe(tokens.accent);
    expect(palette.primary.dark).toBe(tokens.accentHover);
    expect(palette.primary.contrastText).toBe(tokens.onAccent);
    expect(palette.accentSoft).toBe(tokens.accentSoft);
    expect(palette.income).toBe(tokens.income);
    expect(palette.error.main).toBe(tokens.danger);
    expect(palette.dangerSoft).toBe(tokens.dangerSoft);
    expect(palette.warning.main).toBe(tokens.warn);
    expect(palette.warnBar).toBe(tokens.warnBar);
    expect(palette.warnSoft).toBe(tokens.warnSoft);
    expect(palette.track).toBe(tokens.track);
  }
  expect(getTheme('dark').palette.mode).toBe('dark');
});

// Every file under client/src that is not a test, so a removed token cannot come back by a copy-paste.
const SOURCES = import.meta.glob(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

test('TC-F19-03 no gradient, backdrop filter, pill radius or removed token is left anywhere in client/src', () => {
  const banned = /GRADIENT|backdropFilter|backdrop-filter|linear-gradient|RADIUS\.pill|palette\.spend|panel2|strongLine|squareButtonSx|POINTER_MOTION|linkColor|fontWeight: 300/;
  const hits = Object.entries(SOURCES).filter(([, text]) => banned.test(text)).map(([file]) => file);
  expect(Object.keys(SOURCES).length).toBeGreaterThan(50); // the glob really found the sources
  expect(hits).toEqual([]);
});

describe('TC-F19-04 type, shape, buttons and motion follow the Foundations frame', () => {
  test('one typeface at 400, 500 and 600 on the fixed scale', () => {
    const { typography } = getTheme('light');
    expect(typography.fontFamily).toMatch(/^"Be Vietnam Pro"/);
    expect(typography.h1).toMatchObject({ fontSize: '1.75rem', fontWeight: 500 }); // lead 28/36
    expect(typography.h2).toMatchObject({ fontSize: '1.375rem', fontWeight: 600 }); // title 22/28
    expect(typography.h3).toMatchObject({ fontSize: '0.9375rem', fontWeight: 600 }); // section 15/22
    expect(typography.body1).toMatchObject({ fontSize: '0.875rem', fontWeight: 400 }); // body 14/20
    expect(typography.body2).toMatchObject({ fontSize: '0.8125rem', fontWeight: 400 }); // small 13/18
    expect(typography.overline).toMatchObject({ fontSize: '0.75rem', fontWeight: 500 }); // label 12/16
    const weights = new Set(Object.values(typography).flatMap((style) => (typeof style === 'object' && style && 'fontWeight' in style ? [style.fontWeight] : [])));
    expect([...weights].filter((weight) => weight !== 'inherit' && ![400, 500, 600].includes(Number(weight)))).toEqual([]); // `inherit` is MUI's own variant
  });

  test('a primary button is a solid accent with onAccent text, 8 px corners, no gradient; a chip has 6 px corners; a panel 12 px and a border, no shadow', () => {
    const tokens = TOKENS.light;
    render(
      <ThemeProvider theme={getTheme('light')}>
        <Button variant="contained">Lưu</Button>
        <Button variant="outlined">Kết nối</Button>
        <Button variant="contained" disabled>
          Đang lưu…
        </Button>
        <Chip label="Chi" />
        <Paper variant="outlined">Panel</Paper>
      </ThemeProvider>,
    );
    const save = getComputedStyle(screen.getByRole('button', { name: 'Lưu' }));
    expect(save.backgroundColor).toBe(rgb(tokens.accent));
    expect(save.color).toBe(rgb(tokens.onAccent));
    expect(save.borderRadius).toBe('8px');
    expect(save.backgroundImage).not.toMatch(/gradient/);
    const secondary = getComputedStyle(screen.getByRole('button', { name: 'Kết nối' }));
    expect(secondary.backgroundColor).toBe(rgb(tokens.surface));
    expect(secondary.borderColor).toBe(rgb(tokens.border));
    const disabled = getComputedStyle(screen.getByRole('button', { name: 'Đang lưu…' }));
    expect(disabled.backgroundColor).toBe(rgb(tokens.track));
    expect(disabled.color).toBe(rgb(tokens.ink3));
    expect(getComputedStyle(screen.getByText('Chi').closest('.MuiChip-root')!).borderRadius).toBe('6px');
    const panel = getComputedStyle(screen.getByText('Panel'));
    expect(panel.borderRadius).toBe('12px');
    expect(panel.borderColor).toBe(rgb(tokens.rule));
    expect(panel.boxShadow).toBe('none');
  });

  test('a button that says color="error" keeps its danger colour, quiet or outlined; the default ones stay ink2 and ink', () => {
    for (const mode of ['light', 'dark'] as const) {
      const tokens = TOKENS[mode];
      const { unmount } = render(
        <ThemeProvider theme={getTheme(mode)}>
          <Button color="error">Bỏ</Button>
          <Button>Huỷ</Button>
          <Button variant="outlined" color="error">
            Đăng xuất các thiết bị khác
          </Button>
          <Button variant="outlined">Kết nối</Button>
          <Button variant="contained" color="error">
            Xoá
          </Button>
        </ThemeProvider>,
      );
      const style = (name: string) => getComputedStyle(screen.getByRole('button', { name }));
      expect(style('Bỏ').color, `${mode} quiet danger`).toBe(rgb(tokens.danger));
      expect(style('Huỷ').color, `${mode} quiet`).toBe(rgb(tokens.ink2));
      expect(style('Đăng xuất các thiết bị khác').color, `${mode} outlined danger`).toBe(rgb(tokens.danger));
      expect(style('Đăng xuất các thiết bị khác').borderColor, `${mode} outlined danger border`).toBe(rgb(tokens.danger));
      expect(style('Kết nối').color, `${mode} outlined`).toBe(rgb(tokens.ink));
      expect(style('Kết nối').borderColor, `${mode} outlined border`).toBe(rgb(tokens.border));
      expect(style('Xoá').backgroundColor, `${mode} contained danger`).toBe(rgb(tokens.danger)); // the confirm dialog's button, the same intent
      unmount();
    }
  });

  test('a toast has an edge: the popup shadow and a 1 px rule border, in both themes; a notice in the page stays flat', () => {
    for (const mode of ['light', 'dark'] as const) {
      const store = makeStore();
      store.dispatch(showSnackbar({ message: 'Đã lưu', severity: 'success' }));
      const { unmount } = render(
        <Provider store={store}>
          <ThemeProvider theme={getTheme(mode)}>
            <AppSnackbar />
            <Alert severity="info">Ghi chú trong trang</Alert>
          </ThemeProvider>
        </Provider>,
      );
      const probe = document.createElement('div'); // the browser's own spelling of the same shadow
      probe.style.boxShadow = POPUP_SHADOW[mode];
      const toast = getComputedStyle(screen.getByText('Đã lưu').closest('[role="alert"]')!);
      expect(toast.boxShadow, mode).toBe(probe.style.boxShadow);
      expect(toast.borderTopWidth, mode).toBe('1px');
      expect(toast.borderTopColor, mode).toBe(rgb(TOKENS[mode].rule));
      const notice = getComputedStyle(screen.getByText('Ghi chú trong trang').closest('[role="alert"]')!);
      expect(notice.borderTopWidth, mode).toBe('0px');
      expect(notice.boxShadow, mode).not.toBe(probe.style.boxShadow);
      unmount();
    }
  });

  test('state changes take 160 ms with ease-out-quart', () => {
    render(
      <ThemeProvider theme={getTheme('light')}>
        <Button variant="contained">Lưu</Button>
      </ThemeProvider>,
    );
    const { transitionDuration, transitionTimingFunction } = getComputedStyle(screen.getByRole('button', { name: 'Lưu' }));
    expect(transitionDuration).toMatch(/^(0\.16s|160ms)(, ?(0\.16s|160ms))*$/);
    expect(transitionTimingFunction).toContain('cubic-bezier(0.25, 1, 0.5, 1)');
  });
});
