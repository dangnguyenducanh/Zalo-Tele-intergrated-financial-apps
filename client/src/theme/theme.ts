import { createTheme, useMediaQuery, type Theme } from '@mui/material';
import { useAppSelector } from '@/app/hooks';
import { TOKENS } from './tokens';

export type ColorScheme = 'light' | 'dark';

// The calm-notebook tokens (tokens.ts) that have no MUI palette slot of their own. The rest map onto MUI's:
// canvas → background.default, surface → background.paper, ink → text.primary, ink2 → text.secondary, rule → divider,
// accent → primary.main, accentHover → primary.dark, onAccent → primary.contrastText, danger → error.main, warn → warning.main.
declare module '@mui/material/styles' {
  interface Palette {
    sidebar: string; // the side drawer and the bottom nav
    sunken: string; // day rows, chips, hover rows
    ink3: string; // labels, placeholders, drafts
    border: string; // control outlines (3:1)
    accentSoft: string; // the selected nav item, a notice
    income: string; // money in
    dangerSoft: string; // the error ring around a field
    warnBar: string; // the fill of a bar at 80 % and over
    warnSoft: string; // an estimate or a note that needs a look
    track: string; // the empty part of a bar
  }
  interface PaletteOptions {
    sidebar?: string;
    sunken?: string;
    ink3?: string;
    border?: string;
    accentSoft?: string;
    income?: string;
    dangerSoft?: string;
    warnBar?: string;
    warnSoft?: string;
    track?: string;
  }
}

// Self-hosted Be Vietnam Pro (main.tsx imports 400, 500 and 600); its Vietnamese subset draws every diacritic.
export const FONT_SANS = '"Be Vietnam Pro", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

// Corners: 6 px chips, 8 px controls and buttons, 12 px panels.
export const RADIUS = { chip: 6, control: 8, panel: 12 } as const;

// The type scale, fixed: lead 28/36·500, title 22/28·600, section 15/22·600, body 14/20·400, small 13/18·400, label 12/16·500.
// The line height is a ratio (36 / 28), not a length, so a size set beside a variant (a 26 px figure in a body paragraph) keeps its leading.
const lead = { fontSize: '1.75rem', lineHeight: 36 / 28, fontWeight: 500, letterSpacing: '-0.015em' } as const;
const title = { fontSize: '1.375rem', lineHeight: 28 / 22, fontWeight: 600, letterSpacing: '-0.01em' } as const;
const section = { fontSize: '0.9375rem', lineHeight: 22 / 15, fontWeight: 600, letterSpacing: 0 } as const;
const body = { fontSize: '0.875rem', lineHeight: 20 / 14, fontWeight: 400, letterSpacing: 0 } as const;
const small = { fontSize: '0.8125rem', lineHeight: 18 / 13, fontWeight: 400, letterSpacing: 0 } as const;
const label = { fontSize: '0.75rem', lineHeight: 16 / 12, fontWeight: 500, letterSpacing: 0 } as const;

// Amounts use tabular figures, so columns of money line up, and never wrap (BUG-021).
export const moneySx = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;

// Motion: 160 ms ease-out-quart, for a change of state only (hover, press, selection). With prefers-reduced-motion
// every transition and animation is instant (CssBaseline below).
export const MOTION = { duration: 160, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' } as const;
const change = (theme: Theme, props: string[]) => theme.transitions.create(props, MOTION);

// The 2 px accent ring on the keyboard focus of any control, 2 px away from it (3:1 against canvas and surface).
const focusRing = (theme: Theme) => ({ outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 });

export const POPUP_SHADOW = { light: '0 8px 24px rgba(30, 29, 45, 0.12)', dark: '0 8px 24px rgba(0, 0, 0, 0.5)' } as const;

export function getTheme(mode: ColorScheme) {
  const t = TOKENS[mode];
  return createTheme({
    palette: {
      mode,
      primary: { main: t.accent, dark: t.accentHover, contrastText: t.onAccent },
      secondary: { main: t.ink2 },
      success: { main: t.income },
      error: { main: t.danger },
      warning: { main: t.warn },
      info: { main: t.accent },
      background: { default: t.canvas, paper: t.surface },
      text: { primary: t.ink, secondary: t.ink2, disabled: t.ink3 },
      divider: t.rule,
      sidebar: t.sidebar,
      sunken: t.sunken,
      ink3: t.ink3,
      border: t.border,
      accentSoft: t.accentSoft,
      income: t.income,
      dangerSoft: t.dangerSoft,
      warnBar: t.warnBar,
      warnSoft: t.warnSoft,
      track: t.track,
    },
    shape: { borderRadius: RADIUS.control },
    typography: {
      fontFamily: FONT_SANS,
      fontSize: 14,
      fontWeightLight: 400,
      fontWeightRegular: 400,
      fontWeightMedium: 500,
      fontWeightBold: 600,
      h1: lead,
      h2: title,
      h3: section,
      h4: title,
      h5: title,
      h6: section,
      subtitle1: { ...body, fontWeight: 500 },
      subtitle2: { ...small, fontWeight: 500 },
      body1: body,
      body2: small,
      caption: { ...label, fontWeight: 400 },
      overline: { ...label, textTransform: 'none' },
      button: { ...body, lineHeight: 1, fontWeight: 500, textTransform: 'none' },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: (theme) => ({
          ':root': { '--font-mono': FONT_MONO },
          body: {
            // The fallback is scaled to Be Vietnam Pro's x-height, so text does not jump when the font arrives
            // (modern-web-guidance `visually-stable-font-fallbacks`).
            fontSizeAdjust: 'from-font',
            WebkitFontSmoothing: 'antialiased',
          },
          '::selection': { backgroundColor: theme.palette.accentSoft },
          // One visible focus ring for plain links and focusable regions; MUI controls get theirs from MuiButtonBase.
          'a:focus-visible, [tabindex]:focus-visible': focusRing(theme),
          // Reduced motion: a change of state is instant (every transition, which also covers MUI's slide and fade of drawers and dialogs)
          // and nothing scrolls smoothly. Animations are left alone: a spinner still has to turn to say that work is going on
          // (modern-web-guidance `motion`: do not zero every animation duration).
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': { transitionDuration: '0s !important', transitionDelay: '0s !important', scrollBehavior: 'auto !important' },
          },
        }),
      },
      MuiButtonBase: {
        defaultProps: { disableRipple: true },
        // With the ripple off, keyboard focus needs its own ring (WCAG 2.4.7).
        styleOverrides: { root: ({ theme }) => ({ '&.Mui-focusVisible': focusRing(theme) }) },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.control,
            paddingInline: 14,
            minHeight: 36,
            transition: change(theme, ['background-color', 'border-color', 'color']),
          }),
          // Primary: solid accent with onAccent text; hover accentHover (MUI's primary.dark). Disabled: track and ink3.
          contained: ({ theme }) => ({
            boxShadow: 'none',
            '&:hover': { boxShadow: 'none' },
            '&.Mui-disabled': { backgroundColor: theme.palette.track, color: theme.palette.ink3 },
          }),
          // Secondary: surface and the border token, ink text. Only the default (primary) colour is restyled: a button that says
          // `color="error"` keeps its danger colour, with a dangerSoft wash on hover, and `inherit` keeps MUI's.
          outlined: ({ theme, ownerState }) => ({
            backgroundColor: theme.palette.background.paper,
            ...(ownerState.color === 'primary' && {
              borderColor: theme.palette.border,
              color: theme.palette.text.primary,
              '&:hover': { borderColor: theme.palette.border, backgroundColor: theme.palette.sunken },
            }),
            ...(ownerState.color === 'error' && {
              borderColor: theme.palette.error.main,
              color: theme.palette.error.main,
              '&:hover': { borderColor: theme.palette.error.main, backgroundColor: theme.palette.dangerSoft },
            }),
            '&.Mui-disabled': { borderColor: theme.palette.divider, color: theme.palette.ink3 },
          }),
          // Quiet: ink2 text, a sunken background on hover; danger text with a dangerSoft hover for `color="error"`.
          text: ({ theme, ownerState }) => ({
            ...(ownerState.color === 'primary' && { color: theme.palette.text.secondary }),
            '&:hover': { backgroundColor: ownerState.color === 'error' ? theme.palette.dangerSoft : theme.palette.sunken },
          }),
          sizeSmall: { minHeight: 32, paddingInline: 12, fontSize: '0.8125rem' },
          sizeLarge: { minHeight: 44, fontSize: '0.875rem' },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: ({ theme }) => ({ borderRadius: RADIUS.control, transition: change(theme, ['background-color', 'color']), '&:hover': { backgroundColor: theme.palette.sunken } }),
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: RADIUS.panel },
          // A panel is the surface and a 1 px rule border, no shadow.
          outlined: ({ theme }) => ({ borderColor: theme.palette.divider, boxShadow: 'none' }),
        },
      },
      MuiCard: { defaultProps: { variant: 'outlined' } },
      MuiCardContent: { styleOverrides: { root: { padding: 20, '&:last-child': { paddingBottom: 20 } } } },
      MuiAppBar: {
        defaultProps: { elevation: 0 },
        styleOverrides: { root: ({ theme }) => ({ backgroundColor: theme.palette.background.default, color: theme.palette.text.primary, boxShadow: 'none', backgroundImage: 'none' }) },
      },
      MuiToolbar: { styleOverrides: { root: { minHeight: 56, '@media (min-width:900px)': { minHeight: 64 } } } },
      MuiDrawer: { styleOverrides: { paper: ({ theme }) => ({ backgroundColor: theme.palette.sidebar, borderColor: theme.palette.divider, backgroundImage: 'none' }) } },
      MuiListItemButton: { styleOverrides: { root: ({ theme }) => ({ borderRadius: RADIUS.control, transition: change(theme, ['background-color', 'color']) }) } },
      MuiListItemIcon: { styleOverrides: { root: { minWidth: 32 } } },
      MuiMenu: {
        styleOverrides: { paper: ({ theme }) => ({ marginTop: 6, borderRadius: RADIUS.panel, boxShadow: POPUP_SHADOW[theme.palette.mode], border: `1px solid ${theme.palette.divider}` }) },
      },
      MuiPopover: { styleOverrides: { paper: ({ theme }) => ({ boxShadow: POPUP_SHADOW[theme.palette.mode], border: `1px solid ${theme.palette.divider}` }) } },
      MuiMenuItem: { styleOverrides: { root: { borderRadius: RADIUS.chip, marginInline: 6, minHeight: 36, fontSize: '0.875rem' } } },
      MuiDialog: {
        styleOverrides: { paper: ({ theme }) => ({ borderRadius: RADIUS.panel, boxShadow: POPUP_SHADOW[theme.palette.mode], border: `1px solid ${theme.palette.divider}` }) },
      },
      MuiDialogTitle: { styleOverrides: { root: { ...title } } },
      MuiInputBase: {
        // Placeholders are text: ink3, at full strength (MUI fades them to 42 %, below 4.5:1).
        styleOverrides: { root: ({ theme }) => ({ '& input::placeholder, & textarea::placeholder': { color: theme.palette.ink3, opacity: 1 } }) },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.control,
            backgroundColor: theme.palette.background.paper,
            transition: change(theme, ['border-color', 'box-shadow']),
            '& .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.border, transition: change(theme, ['border-color']) },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.border },
            // Focus: the accent border and a 3 px accentSoft ring.
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 1, borderColor: theme.palette.primary.main },
            '&.Mui-focused': { boxShadow: `0 0 0 3px ${theme.palette.accentSoft}` },
            // Error: the danger border and a dangerSoft ring, focused or not.
            '&.Mui-error .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.error.main },
            '&.Mui-error': { boxShadow: `0 0 0 3px ${theme.palette.dangerSoft}` },
            '&.Mui-disabled': { backgroundColor: theme.palette.sunken },
            '&.Mui-disabled .MuiOutlinedInput-notchedOutline': { borderColor: theme.palette.divider },
          }),
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: ({ theme }) => ({ borderBottomColor: theme.palette.divider, fontSize: '0.8125rem', paddingBlock: 12 }),
          // A header is a label: 12/16 medium in ink3, not capitals.
          head: ({ theme }) => ({ ...label, color: theme.palette.ink3, backgroundColor: theme.palette.background.paper }),
        },
      },
      MuiTableRow: {
        styleOverrides: {
          root: ({ theme }) => ({
            transition: change(theme, ['background-color']),
            'tbody &:hover': { backgroundColor: theme.palette.sunken },
            'tbody &:last-of-type > td': { borderBottom: 0 },
          }),
        },
      },
      MuiChip: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderRadius: RADIUS.chip,
            ...label,
            height: 24,
            // A chip is sunken with a hairline; the tones below say what it means.
            '&.MuiChip-filled': { backgroundColor: theme.palette.sunken, border: `1px solid ${theme.palette.divider}`, color: theme.palette.text.primary },
            '&.MuiChip-filled.MuiChip-colorPrimary': { backgroundColor: theme.palette.accentSoft, borderColor: 'transparent', color: theme.palette.primary.main },
            '&.MuiChip-filled.MuiChip-colorWarning': { backgroundColor: theme.palette.warnSoft, borderColor: 'transparent', color: theme.palette.warning.main },
            '&.MuiChip-filled.MuiChip-colorError': { backgroundColor: theme.palette.dangerSoft, borderColor: 'transparent', color: theme.palette.error.main },
            '&.MuiChip-filled.MuiChip-colorSuccess': { color: theme.palette.income },
            '&.MuiChip-outlined': { borderColor: theme.palette.border, color: theme.palette.text.primary },
            '&.MuiChip-outlined.MuiChip-colorPrimary': { borderColor: theme.palette.primary.main, color: theme.palette.primary.main },
          }),
          label: { paddingInline: 8 },
        },
      },
      MuiAlert: {
        styleOverrides: {
          // A notice is a soft panel: accentSoft for news, warnSoft and dangerSoft where it needs a look, sunken for good news.
          root: ({ theme, ownerState }) => {
            const severity = ownerState.severity ?? 'info';
            const soft = { info: theme.palette.accentSoft, success: theme.palette.sunken, warning: theme.palette.warnSoft, error: theme.palette.dangerSoft }[severity];
            const text = severity === 'warning' ? theme.palette.warning.main : severity === 'error' ? theme.palette.error.main : theme.palette.text.primary;
            return {
              borderRadius: RADIUS.panel,
              border: 0,
              backgroundColor: soft,
              color: text,
              alignItems: 'center',
              '& .MuiAlert-icon': { color: severity === 'success' ? theme.palette.income : theme.palette[severity].main },
            };
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: ({ theme }) => ({ height: 8, borderRadius: 4, backgroundColor: theme.palette.track }),
          bar: { borderRadius: 4 },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: ({ theme }) => ({ backgroundColor: theme.palette.text.primary, color: theme.palette.background.default, ...label, fontWeight: 400, borderRadius: RADIUS.chip }),
        },
      },
      MuiLink: {
        defaultProps: { underline: 'hover' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: theme.palette.primary.main,
            fontWeight: 500,
            textUnderlineOffset: 3,
            transition: change(theme, ['text-decoration-color', 'color']),
          }),
        },
      },
      MuiAvatar: { styleOverrides: { root: { fontWeight: 600 } } },
      // The bottom nav is BottomNav's own bar; these only keep MUI's defaults from fighting it.
      MuiBottomNavigation: { styleOverrides: { root: { backgroundColor: 'transparent', height: 'auto' } } },
      // A segmented control: a bordered track, the selected segment accentSoft with accent text.
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: ({ theme }) => ({ backgroundColor: theme.palette.background.paper, border: `1px solid ${theme.palette.border}`, borderRadius: RADIUS.control, padding: 3, gap: 2 }),
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: ({ theme }) => ({
            textTransform: 'none',
            fontWeight: 500,
            border: 0,
            borderRadius: `${RADIUS.chip - 1}px !important`,
            paddingBlock: 5,
            paddingInline: 14,
            color: theme.palette.text.secondary,
            transition: change(theme, ['background-color', 'color']),
            '&:hover': { backgroundColor: theme.palette.sunken },
            '&.Mui-selected, &.Mui-selected:hover': { color: theme.palette.primary.main, backgroundColor: theme.palette.accentSoft, fontWeight: 600 },
          }),
        },
      },
      MuiTab: { styleOverrides: { root: ({ theme }) => ({ textTransform: 'none', fontWeight: 500, '&.Mui-selected': { color: theme.palette.primary.main } }) } },
      // Small text in the accent colour (focused labels).
      MuiFormLabel: { styleOverrides: { root: ({ theme }) => ({ '&.Mui-focused': { color: theme.palette.primary.main } }) } },
    },
  });
}

// The scheme actually on screen: the user's choice, or the OS preference when the choice is "system".
// useMediaQuery listens for changes, so switching the OS theme updates the app live.
export function useColorScheme(): { scheme: ColorScheme; systemScheme: ColorScheme } {
  const themeMode = useAppSelector((s) => s.ui.themeMode);
  const systemScheme = useMediaQuery('(prefers-color-scheme: dark)') ? 'dark' : 'light';
  return { scheme: themeMode === 'system' ? systemScheme : themeMode, systemScheme };
}
