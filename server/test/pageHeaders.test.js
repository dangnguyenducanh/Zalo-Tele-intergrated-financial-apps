import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

// T110 (docs/04 §4.10): the web pages Vercel serves carry their own security headers; /api keeps helmet's.
// client/e2e/csp.spec.ts serves the built app with these same headers and checks that no screen breaks.
const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
const pageRules = (config.headers ?? []).filter((rule) => !rule.source.startsWith('/api'));
// Vercel's `source` is a path-to-regexp pattern; the one used here is plain regex syntax, anchored at both ends.
const matches = (rule, path) => new RegExp(`^${rule.source}$`).test(path);
const headersFor = (path) => Object.fromEntries(pageRules.filter((rule) => matches(rule, path)).flatMap((rule) => rule.headers.map((h) => [h.key.toLowerCase(), h.value])));
const directives = (csp) => Object.fromEntries(csp.split(';').map((part) => part.trim().split(/\s+/)).filter((words) => words[0]).map(([name, ...sources]) => [name, sources]));

test('TC-NF-29 every page path gets CSP, X-Frame-Options DENY, nosniff, no-referrer and a Permissions-Policy; /api paths get none of them', () => {
  for (const path of ['/', '/login', '/link', '/admin/traces', '/assets/index-abc123.js', '/apix']) {
    const headers = headersFor(path);
    expect(headers['content-security-policy'], path).toBeTruthy();
    expect(headers['x-frame-options'], path).toBe('DENY');
    expect(headers['x-content-type-options'], path).toBe('nosniff');
    expect(headers['referrer-policy'], path).toBe('no-referrer');
    expect(headers['permissions-policy'], path).toBe('camera=(), microphone=(), geolocation=()');
  }
  // helmet sets the API's own headers (server/src/app.js); a second CSP from Vercel would only confuse them.
  for (const path of ['/api/auth/login', '/api/health', '/api/cron/daily']) expect(headersFor(path), path).toEqual({});
});

test('TC-NF-29 the CSP allows only this origin, inline styles for MUI and data: images and fonts, and nobody may frame the app', () => {
  const csp = directives(headersFor('/')['content-security-policy']);
  expect(csp).toEqual({
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'", 'data:'], // Vite inlines font files under 4 KB (small subsets of the fontsource fonts) into the CSS as data: URLs
    'connect-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  });
});
