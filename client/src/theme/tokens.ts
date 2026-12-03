// The "calm notebook" colour tokens (docs/02 §2.16, docs/design/calm-notebook, Foundations frame). OKLCH hue 285
// ("mực tím", the violet ink of Vietnamese school notebooks), written as hex. Numbers first: colour only where it
// means something: spend in ink with −, income green with +, 80 % and over amber, over budget red, and the accent
// only for the primary action and the current selection.
// Every text colour is at least 4.5:1 on canvas, surface and sidebar, and `border` at least 3:1 on canvas and surface
// (tokens.test.ts checks both, in both themes). theme.ts maps these onto the MUI palette; nothing else holds a hex.
export const TOKENS = {
  light: {
    canvas: '#fbfbfd', // the page
    sidebar: '#f2f2f7', // side drawer and bottom nav
    surface: '#ffffff', // panels, inputs
    sunken: '#f5f5f9', // day rows, chips, hover
    ink: '#1e1d2d', // text
    ink2: '#565764', // secondary text
    ink3: '#6d6d79', // labels, placeholders, drafts
    rule: '#e2e2e7', // hairlines
    border: '#91919b', // control outlines
    accent: '#4e3da5', // primary action, selection
    accentHover: '#413190',
    accentSoft: '#eaebff', // selected background
    onAccent: '#ffffff', // text on the accent
    income: '#167645', // money in
    danger: '#be2f2c', // over budget, errors
    dangerSoft: '#ffece9', // error focus ring
    warn: '#9f5c0c', // 80 % and over: text
    warnBar: '#ba6900', // 80 % and over: bars
    warnSoft: '#fff1da', // estimates, notes
    track: '#e7e7ed', // the empty part of a bar
  },
  dark: {
    canvas: '#121218',
    sidebar: '#0d0d12',
    surface: '#191920',
    sunken: '#0f0f15',
    ink: '#ececf2',
    ink2: '#b0b0bb',
    ink3: '#9797a2',
    rule: '#292931',
    border: '#6a6b76',
    accent: '#aaa7f4',
    accentHover: '#bdbcfd',
    accentSoft: '#27263e',
    onAccent: '#141327',
    income: '#73ce95',
    danger: '#f87f73',
    dangerSoft: '#3a1d1a',
    warn: '#ebb25f',
    warnBar: '#e4a249',
    warnSoft: '#342611',
    track: '#2a2a32',
  },
} as const;

export type ColorTokens = (typeof TOKENS)['light'];
