import { vi } from 'vitest';

// jsdom has no matchMedia, so MUI's useMediaQuery answers "no" to everything and the app renders its phone layout.
// A test of the desktop shell (side drawer, top bar) calls this first; setupTests.ts restores the globals after each test.
// Only min-width queries match, so `(prefers-color-scheme: dark)` stays light.
export function stubDesktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: /min-width/.test(query),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
}
