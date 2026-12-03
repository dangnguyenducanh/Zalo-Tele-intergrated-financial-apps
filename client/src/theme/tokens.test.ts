import { describe, expect, test } from 'vitest';
import { TOKENS } from './tokens';

// WCAG relative luminance and contrast ratio, from the 6-digit hex of a token.
const channel = (value: number) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
const contrast = (a: string, b: string) => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// The colours the app draws text in (ink3 is labels and placeholders); the grounds a page puts text on.
const TEXT = ['ink', 'ink2', 'ink3', 'accent', 'income', 'danger', 'warn'] as const;
const GROUNDS = ['canvas', 'surface', 'sidebar'] as const;

describe.each(['light', 'dark'] as const)('%s tokens', (mode) => {
  const tokens = TOKENS[mode];

  test(`TC-F19-01 every text colour is at least 4.5:1 on canvas, surface and sidebar (${mode})`, () => {
    for (const text of TEXT) {
      for (const ground of GROUNDS) {
        expect(contrast(tokens[text], tokens[ground]), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The text that sits on a coloured fill: a primary button, an active nav item, a warning, an error.
    expect(contrast(tokens.onAccent, tokens.accent), 'onAccent on accent').toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.onAccent, tokens.accentHover), 'onAccent on accentHover').toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.accent, tokens.accentSoft), 'accent on accentSoft').toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.warn, tokens.warnSoft), 'warn on warnSoft').toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.danger, tokens.dangerSoft), 'danger on dangerSoft').toBeGreaterThanOrEqual(4.5);
  });

  test(`TC-F19-02 the control border is at least 3:1 on canvas and surface (${mode})`, () => {
    expect(contrast(tokens.border, tokens.canvas), 'border on canvas').toBeGreaterThanOrEqual(3);
    expect(contrast(tokens.border, tokens.surface), 'border on surface').toBeGreaterThanOrEqual(3);
  });
});

test('TC-F19-01 the tokens are the Foundations frame: every name in both themes, as 6-digit hex', () => {
  const names = ['canvas', 'sidebar', 'surface', 'sunken', 'ink', 'ink2', 'ink3', 'rule', 'border', 'accent', 'accentHover', 'accentSoft', 'onAccent', 'income', 'danger', 'dangerSoft', 'warn', 'warnBar', 'warnSoft', 'track'];
  for (const mode of ['light', 'dark'] as const) {
    expect(Object.keys(TOKENS[mode]).sort()).toEqual([...names].sort());
    for (const value of Object.values(TOKENS[mode])) expect(value).toMatch(/^#[0-9a-f]{6}$/);
  }
  expect(TOKENS.light.accent).toBe('#4e3da5');
  expect(TOKENS.dark.accent).toBe('#aaa7f4');
});
