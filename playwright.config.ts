import { defineConfig, devices } from '@playwright/test';

// Ports come from tools/wt-env.sh (API 4100+10n, Vite 5300+10n); the defaults match slot 0.
const apiPort = process.env.PORT ?? '4100';
const webPort = process.env.VITE_PORT ?? '5300';

export default defineConfig({
  testDir: 'client/e2e',
  outputDir: 'client/test-results', // videos and traces (docs/07 §7.4)
  // One timeout for every test and every wait, for a busy machine (BUG-045): the default 30 s test timeout is far
  // from the 17 to 23 s the longest journeys (axe on 13 pages, every page at 5 sizes) need on an idle machine, so the suite
  // failed whenever other processes used the CPU. Specs never set their own timeout or sleep.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['junit', { outputFile: 'test-results/e2e.xml' }]],
  use: {
    baseURL: `http://localhost:${webPort}`,
    video: 'on',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // API against an in-memory MongoDB (or MONGODB_URI/MONGODB_DB when set in the environment).
      command: 'node server/test/helpers/e2e-server.js',
      url: `http://localhost:${apiPort}/api/health`,
      env: { NODE_ENV: 'test', PORT: apiPort },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run dev -w client',
      url: `http://localhost:${webPort}`,
      env: { PORT: apiPort, VITE_PORT: webPort },
      reuseExistingServer: !process.env.CI,
    },
  ],
});
