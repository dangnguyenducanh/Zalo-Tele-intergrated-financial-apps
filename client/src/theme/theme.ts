import { alpha, createTheme, useMediaQuery, type SxProps, type Theme } from '@mui/material';
import { useAppSelector } from '@/app/hooks';

export type ColorScheme = 'light' | 'dark';

declare module '@mui/material/styles' {
  interface Palette {
    sidebar: string; // the side rail (same as the page: the rail is separated by a hairline, not a colour)
    panel2: string; // a quiet step above the page: notes, hover rows
    track: string; // empty part of a bar or chart
    spend: string; // money going out: red
    income: string; // money coming in: green
    ink: string; // the bottle-green ink (light) or bone (dark): text, primary buttons, rules under headings
    mark: string; // the highlighter yellow: only what needs the user, or where they are
    onMark: string; // text on the highlighter (always dark)
    rule: string; // hairline between rows
    rule2: string; // borders of inputs, chips, outlined buttons (3:1)
    ink3: string; // tertiary text: hints, timestamps (still 4.5:1)
  }
  interface PaletteOptions {
    sidebar?: string;
    panel2?: string;
    track?: string;
    spend?: string;
    income?: string;
    ink?: string;
    mark?: string;
    onMark?: string;
    rule?: string;
    rule2?: string;
    ink3?: string;
  }
}

// "Highlighter ledger" (docs/design/highlighter-ledger): a notebook in bottle-green ink, marked up with one yellow
// highlighter. Three fonts, all with a Vietnamese subset, self-hosted (main.tsx):
// Bricolage Grotesque for titles and big figures, Hanken Grotesk for text, JetBrains Mono for every money amount.
export const FONT_SANS = '"Hanken Grotesk", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_DISPLAY = '"Bricolage Grotesque Variable", "Hanken Grotesk", system-ui, sans-serif';
export const FONT_MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// Small radii: inputs and buttons 6px, sheets 10px; pills only for filter chips.
export const RADIUS = { control: 6, panel: 10, pill: 999 } as const;

export const INK = '#0d2a1c';
export const MARK = '#f6e016';

// Kept for old imports while pages move to the new look: a flat ink fill, never a gradient.
export const GRADIENT = `linear-gradient(${INK}, ${INK})`;
export const GRADIENT_SOFT = GRADIENT;

// Every money amount: JetBrains Mono with tabular digits, so columns of money line up like a ledger.
export const moneySx = { fontFamily: FONT_MONO, fontWeight: 500, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' } as const;

// Titles and big figures.
export const displaySx = { fontFamily: FONT_DISPLAY, fontWeight: 600, letterSpacing: '-0.03em' } as const;

// The highlighter: a slightly crooked yellow stroke behind the lower part of the words (light) or the whole line
// (dark, where light text would fail on yellow). Text on it is always dark ink. Use on short phrases only.
export const markSx: SxProps<Theme> = (theme) => ({
  position: 'relative',
  isolation: 'isolate',
  whiteSpace: 'nowrap',
  color: theme.palette.onMark,
  marginInline: '0.06em 0.14em',
  '&::before': {
    content: '""',
    position: 'absolute',
    zIndex: -1,
    inset: theme.palette.mode === 'dark' ? '0.04em -0.16em -0.02em -0.12em' : '0.44em -0.14em 0.02em -0.1em',
    backgroundColor: theme.palette.mark,
    transform: 'rotate(-0.8deg) skewX(-8deg)',
    borderRadius: '0.06em 0.28em 0.12em 0.3em',
  },
});

// A row or slip that needs the user (a draft, the row being edited): the 4px yellow marker on its left edge.
export const needsYouSx = { boxShadow: `inset 4px 0 0 ${MARK}` } as const;

// The square outlined icon buttons of the app bar.
export const squareButtonSx = { width: 36, height: 36, borderRadius: `${RADIUS.control}px`, border: 1, borderColor: 'rule2', bgcolor: 'background.paper' } as const;

// Motion tokens: quick to answer the pointer, a little slower to let go.
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const HOVER_MS = 140;
const PRESS_MS = 90;
// Spatial hover/press moves only for a fine pointer and only when the user has not asked for less motion.
export const POINTER_MOTION = '@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';

// Light: off-white page, white sheets, bottle-green ink. Dark: green-black page, bone ink. Same roles in both.
// Every text colour keeps 4.5:1 on page and paper; rule2 keeps 3:1 for control borders.
const PALETTES = {
  light: {
    primary: { main: INK, dark: '#06170f', light: '#2a5b44', contrastText: '#f7f7f7' },
    secondary: { main: '#44564c' },
    success: { main: '#0f7d45' },
    error: { main: '#b42318' },
    warning: { main: '#8a5a00' },
    info: { main: INK },
    background: { default: '#f7f7f7', paper: '#ffffff' },
    sidebar: '#f7f7f7',
    panel2: '#efefed',
    track: '#e9ebe9',
    spend: '#c4291f',
    income: '#0f7d45',
    ink: INK,
    mark: MARK,
    onMark: INK,
    rule: '#dfe2df',
    rule2: '#8f9a93',
    ink3: '#5b6b62',
    text: { primary: INK, secondary: '#44564c' },
    divider: '#dfe2df',
  },
  dark: {
    primary: { main: '#e6e5dd', dark: '#c9c8bf', light: '#ffffff', contrastText: '#161c1a' },
    secondary: { main: '#b6beb8' },
    success: { main: '#7fd1a3' },
    error: { main: '#ff8a7a' },
    warning: { main: '#f0c060' },
    info: { main: '#e6e5dd' },
    background: { default: '#161c1a', paper: '#1d2523' },
    sidebar: '#161c1a',
    panel2: '#1b2220',
    track: '#28322f',
    spend: '#ff8f80',
    income: '#7fd1a3',
    ink: '#e6e5dd',
    mark: MARK,
    onMark: INK,
    rule: '#2b3532',
    rule2: '#66736c',
    ink3: '#9aa59e',
    text: { primary: '#e6e5dd', secondary: '#b6beb8' },
    divider: '#2b3532',
  },
} as const;

// Links and selected states use the ink itself; the highlighter underlines them.
export const linkColor = (theme: Theme) => theme.palette.ink;
export const strongLine = (theme: Theme) => theme.palette.rule2;

const popupShadow = (theme: Theme) =>
  theme.palette.mode === 'light' ? '0 18px 40px -18px rgba(13, 42, 28, 0.35)' : '0 18px 40px -12px rgba(0, 0, 0, 0.75)';

export function getTheme(mode: ColorScheme) {
  return createTheme({
    palette: { mode, ...PALETTES[mode] },
    shape: { borderRadius: RADIUS.control },
    typography: {
      fontFamily: FONT_SANS,
      fontSize: 14,
      h1: { fontFamily: FONT_DISPLAY, fontWeight: 600, letterSpacing: '-0.035em', lineHeight: 1.05 },
      h2: { fontFamily: FONT_DISPLAY, fontWeight: 600, letterSpacing: '-0.03em', lineHeight: 1.1 },
      h3: { fontFamily: FONT_DISPLAY, fontWeight: 600, letterSpacing: '-0.03em', lineHeight: 1.1 },
      h4: { fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: '2.5rem', letterSpacing: '-0.035em', lineHeight: 1.08 },
      h5: { fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: '1.375rem', letterSpacing: '-0.015em', lineHeight: 1.2 },
      h6: { fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: '1.0625rem', letterSpacing: '-0.01em', lineHeight: 1.3 },
      subtitle1: { fontWeight: 600 },
      subtitle2: { fontWeight: 600 },
      body1: { fontSize: '0.9375rem', lineHeight: 1.5 },
      body2: { fontSize: '0.875rem', lineHeight: 1.5 },
      caption: { fontSize: '0.8125rem' },
      button: { textTransform: 'none', fontWeight: 500, letterSpacing: 0 },
      overline: { fontWeight: 600, letterSpacing: '0.02em', fontSize: '0.8125rem', lineHeight: 1.6, textTransform: 'none' },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: (theme) => ({
          ':root': { '--font-mono': FONT_MONO, '--font-display': FONT_DISPLAY },
          body: { backgroundColor: theme.palette.background.default, fontSizeAdjust: 'from-font', WebkitFontSmoothing: 'antialiased' },
          '::selection': { backgroundColor: alpha(MARK, 0.7), color: INK },
          // One visible focus ring: 2px ink (bone in dark), offset so it never sits on the yellow marker.
          'a:focus-visible, [tabindex]:focus-visible': { outline: `2px solid ${theme.palette.ink}`, outlineOffset: 2 },
        }),
      },
      MuiButtonBase: {
        defaultProps: { disableRipple: true },
        styleOverrides: { root: ({ theme }) => ({ '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.ink}`, outlineOffset: 2 } }) },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.control,
            paddingInline: 15,
            minHeight: 38,
            fontWeight: 500,
            transition: theme.transitions.create(['background-color', 'border-color', 'color', 'transform'], { duration: HOVER_MS, easing: EASE }),
            [POINTER_MOTION]: {
              '&:hover': { transform: 'translateY(-1px)' },
              '&:active': { transform: 'translateY(1px)', transitionDuration: `${PRESS_MS}ms` },
            },
          }),
          // The main action: an ink fill with page-coloured text, in both themes.
          contained: ({ theme, ownerState }) =>
            (ownerState.color ?? 'primary') === 'primary'
              ? { backgroundColor: theme.palette.ink, color: theme.palette.background.default, '&:hover': { backgroundColor: theme.palette.primary.dark } }
              : {},
          sizeSmall: { minHeight: 32, paddingInline: 12, fontSize: '0.875rem' },
          sizeLarge: { minHeight: 50, fontSize: '1rem' },
          outlined: ({ theme }) => ({
            borderColor: theme.palette.rule2,
            color: theme.palette.ink,
            backgroundColor: theme.palette.background.paper,
            '&:hover': { borderColor: theme.palette.ink, backgroundColor: theme.palette.background.paper },
          }),
          text: ({ theme }) => ({ color: theme.palette.text.secondary, '&:hover': { color: theme.palette.ink, backgroundColor: theme.palette.panel2 } }),
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.control,
            color: theme.palette.text.secondary,
            transition: theme.transitions.create(['background-color', 'color', 'transform'], { duration: HOVER_MS, easing: EASE }),
            '&:hover': { color: theme.palette.ink, backgroundColor: theme.palette.panel2 },
            [POINTER_MOTION]: { '&:active': { transform: 'scale(0.94)', transitionDuration: `${PRESS_MS}ms` } },
          }),
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: RADIUS.panel },
          outlined: ({ theme }) => ({ borderColor: theme.palette.rule }),
        },
      },
      MuiCard: { defaultProps: { variant: 'outlined' } },
      MuiCardContent: { styleOverrides: { root: { padding: 16, '&:last-child': { paddingBottom: 16 } } } },
      MuiAppBar: {
        styleOverrides: { root: ({ theme }) => ({ backgroundColor: theme.palette.background.default, color: theme.palette.text.primary, boxShadow: 'none' }) },
      },
      MuiToolbar: { styleOverrides: { root: { minHeight: 58, '@media (min-width:600px)': { minHeight: 58 } } } },
      MuiDrawer: { styleOverrides: { paper: ({ theme }) => ({ backgroundColor: theme.palette.background.paper, borderColor: theme.palette.rule }) } },
      MuiListItemButton: { styleOverrides: { root: { borderRadius: RADIUS.control } } },
      MuiListItemIcon: { styleOverrides: { root: { minWidth: 32, color: 'inherit' } } },
      MuiMenu: { styleOverrides: { paper: ({ theme }) => ({ marginTop: 6, borderRadius: 8, boxShadow: popupShadow(theme), border: `1px solid ${theme.palette.rule}` }) } },
      MuiPopover: { styleOverrides: { paper: ({ theme }) => ({ boxShadow: popupShadow(theme), border: `1px solid ${theme.palette.rule}` }) } },
      MuiMenuItem: { styleOverrides: { root: { borderRadius: RADIUS.control, marginInline: 6, minHeight: 40, fontSize: '0.9375rem' } } },
      MuiDialog: { styleOverrides: { paper: ({ theme }) => ({ borderRadius: 12, boxShadow: popupShadow(theme), border: `1px solid ${theme.palette.rule}` }) } },
      MuiDialogTitle: { styleOverrides: { root: { fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: '1.375rem', letterSpacing: '-0.02em' } } },
      MuiOutlinedInput: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.control,
            backgroundColor: theme.palette.background.paper,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.rule2 },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.ink },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 1.5, borderColor: theme.palette.ink },
            '&.Mui-focused': { boxShadow: `0 0 0 3px ${alpha(MARK, 0.75)}` },
            '&.Mui-error .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.error.main },
          }),
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: ({ theme }) => ({ borderBottomColor: theme.palette.rule, fontSize: '0.875rem', paddingBlock: 12 }),
          head: ({ theme }) => ({ fontWeight: 500, fontSize: '0.8125rem', color: theme.palette.ink3, backgroundColor: 'transparent', borderBottom: `1.5px solid ${theme.palette.ink}` }),
        },
      },
      MuiTableRow: {
        styleOverrides: {
          root: ({ theme }) => ({ transition: theme.transitions.create('background-color', { duration: HOVER_MS }), 'tbody &:hover': { backgroundColor: theme.palette.background.paper } }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: 4,
            fontWeight: 600,
            height: 22,
            fontSize: '0.78125rem',
            '&.MuiChip-outlined': { borderColor: theme.palette.rule2, backgroundColor: theme.palette.background.paper },
          }),
          label: { paddingInline: 8 },
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: ({ theme, ownerState }) => ({
            borderRadius: RADIUS.control,
            border: `1px solid ${alpha(theme.palette[ownerState.severity ?? 'info'].main, 0.35)}`,
            alignItems: 'flex-start',
          }),
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: ({ theme }) => ({ height: 5, borderRadius: 1, backgroundColor: theme.palette.track }),
          bar: ({ theme }) => ({ borderRadius: 1, backgroundColor: theme.palette.ink }),
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: ({ theme }) => ({ backgroundColor: theme.palette.ink, color: theme.palette.background.default, fontSize: '0.8125rem', fontWeight: 400, borderRadius: RADIUS.control }),
        },
      },
      MuiLink: {
        defaultProps: { underline: 'always' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: theme.palette.ink,
            fontWeight: 600,
            textDecorationColor: MARK,
            textDecorationThickness: '1.5px',
            textUnderlineOffset: 3,
            '&:hover': { textDecorationThickness: '3px' },
          }),
        },
      },
      MuiAvatar: { styleOverrides: { root: ({ theme }) => ({ fontWeight: 600, backgroundColor: theme.palette.ink, color: theme.palette.background.default }) } },
      MuiBottomNavigation: { styleOverrides: { root: { backgroundColor: 'transparent', height: 64 } } },
      MuiBottomNavigationAction: {
        styleOverrides: { root: ({ theme }) => ({ color: theme.palette.text.secondary, '&.Mui-selected': { color: theme.palette.ink } }) },
      },
      // Segmented control: one outline, the chosen part filled with ink.
      MuiToggleButtonGroup: {
        styleOverrides: { root: ({ theme }) => ({ backgroundColor: theme.palette.background.paper, borderRadius: RADIUS.control, border: `1px solid ${theme.palette.rule2}`, overflow: 'hidden' }) },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            textTransform: 'none',
            fontWeight: 500,
            border: 0,
            borderRadius: '0 !important',
            paddingBlock: 6,
            paddingInline: 14,
            color: theme.palette.text.secondary,
            '&.Mui-selected': { color: theme.palette.background.default, backgroundColor: theme.palette.ink },
            '&.Mui-selected:hover': { backgroundColor: theme.palette.primary.dark },
          }),
        },
      },
      MuiTabs: { styleOverrides: { indicator: ({ theme }) => ({ backgroundColor: theme.palette.ink, height: 2.5 }) } },
      MuiTab: {
        styleOverrides: { root: ({ theme }) => ({ textTransform: 'none', fontWeight: 500, color: theme.palette.text.secondary, '&.Mui-selected': { color: theme.palette.ink, fontWeight: 650 } }) },
      },
      MuiSwitch: {
        styleOverrides: {
          switchBase: ({ theme }) => ({ '&.Mui-checked': { color: MARK }, '&.Mui-checked + .MuiSwitch-track': { backgroundColor: theme.palette.ink, opacity: 1 } }),
        },
      },
      MuiFormLabel: { styleOverrides: { root: ({ theme }) => ({ '&.Mui-focused': { color: theme.palette.ink } }) } },
    },
  });
}

// The scheme actually on screen: the user's choice, or the OS preference when the choice is "system".
export function useColorScheme(): { scheme: ColorScheme; systemScheme: ColorScheme } {
  const themeMode = useAppSelector((s) => s.ui.themeMode);
  const systemScheme = useMediaQuery('(prefers-color-scheme: dark)') ? 'dark' : 'light';
  return { scheme: themeMode === 'system' ? systemScheme : themeMode, systemScheme };
}
