// Renders every frame of mockups.html to png/<id>.png (phone frames at 2x).
// Usage from the repo root: node docs/design/calm-notebook/render.mjs
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

if (process.argv.includes('--help')) {
  console.log('Usage: node docs/design/calm-notebook/render.mjs\nRenders each .frame in mockups.html to png/<id>.png.');
  process.exit(0);
}
const dir = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
const errors = [];
for (const scale of [1, 2]) {
  const page = await browser.newPage({ viewport: { width: 2100, height: 1200 }, deviceScaleFactor: scale });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('file://' + path.join(dir, 'mockups.html'));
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
