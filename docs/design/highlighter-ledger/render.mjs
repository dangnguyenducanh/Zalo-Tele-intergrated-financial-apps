/* global document */ // used inside page.evaluate, which runs in the browser
// Renders every .frame of mockups.html to png/<id>.png (phone frames at 2x, desktop at 1x).
// Usage from the repo root: node docs/design/highlighter-ledger/render.mjs
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

if (process.argv.length > 2) {
  console.log('Usage: node docs/design/highlighter-ledger/render.mjs\nRenders each .frame in mockups.html to png/<id>.png.');
  process.exit(process.argv.includes('--help') ? 0 : 1);
}
const dir = path.dirname(fileURLToPath(import.meta.url));
mkdirSync(path.join(dir, 'png'), { recursive: true });
const browser = await chromium.launch();
const errors = [];
for (const scale of [1, 2]) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: scale });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('file://' + path.join(dir, 'mockups.html'), { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  for (const frame of await page.locator('.frame').all()) {
    const id = await frame.getAttribute('id');
    if ((scale === 2) !== id.includes('phone')) continue;
    await frame.screenshot({ path: path.join(dir, 'png', `${id}.png`) });
    console.log('wrote', `png/${id}.png`);
  }
  await page.close();
}
await browser.close();
if (errors.length) {
  console.error('page errors:\n' + [...new Set(errors)].join('\n'));
  process.exit(1);
}
