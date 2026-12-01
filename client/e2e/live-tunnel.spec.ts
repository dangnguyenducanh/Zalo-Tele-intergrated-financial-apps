import { expect, test, type APIRequestContext } from '@playwright/test';

// Production with its real tunnel, `monitor` and the heal cron (docs/07 §7.11.2 TC-F16-51…54, charters *Admin monitoring pages* and *Tunnel self-heal drill*): never part of CI. They run only with
// TUNNEL_LIVE=1, against LIVE_BASE_URL with an admin's LIVE_ADMIN_EMAIL and LIVE_ADMIN_PASSWORD (from the environment, never the repo). The GPU host side is done by the person running the drill
// BEFORE the test: each test says what to do first, then waits for what the pages must show. Staging is never used (it has no AGENT_URL, decision D19).
test.skip(!process.env.TUNNEL_LIVE, 'live: set TUNNEL_LIVE=1, LIVE_BASE_URL, LIVE_ADMIN_EMAIL and LIVE_ADMIN_PASSWORD, and do the step named in the test first (docs/07 §7.11.3)');
test.describe.configure({ mode: 'serial' });
test.setTimeout(20 * 60_000);

const MINUTE = 60_000;

async function admin(playwright: { request: { newContext: (options: { baseURL: string }) => Promise<APIRequestContext> } }) {
  const request = await playwright.request.newContext({ baseURL: process.env.LIVE_BASE_URL ?? '' });
  const login = await request.post('/api/auth/login', { data: { email: process.env.LIVE_ADMIN_EMAIL, password: process.env.LIVE_ADMIN_PASSWORD } });
  expect(login.status()).toBe(200);
  const { accessToken } = (await login.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  return { get: async (path: string) => (await request.get(path, { headers })).json() as Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

// Polls `read` until `ok` holds, for at most `ms`; the last answer is in the failure.
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms: number, what: string): Promise<T> {
  const stop = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < stop) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  throw new Error(`${what}: not seen within ${Math.round(ms / MINUTE)} minutes; last answer ${JSON.stringify(last)?.slice(0, 400)}`);
}

test('TC-F16-51 (first: stop the agent container on the GPU host and ask one question on the web) a stub trace AGENT_UNAVAILABLE · TypeError is counted on /admin/errors and the agent turns red within 2 minutes', async ({ playwright }) => {
  const api = await admin(playwright);
  const errors = await api.get('/api/admin/errors');
  expect(errors.failed.some((group: { status: string; count: number }) => group.status === 'AGENT_UNAVAILABLE' && group.count > 0)).toBe(true);
  const health = await until(() => api.get('/api/admin/health'), (now) => now.now.agent.state === 'down', 2 * MINUTE, 'the agent red');
  expect(health.now.agentLocal.state).toBe('down'); // the GPU host's own check says the agent itself is stopped
});

test('TC-F16-52 (first: stop the monitor service on the GPU host) grey boxes and the "no data since" banner after 5 minutes', async ({ playwright }) => {
  const api = await admin(playwright);
  const health = await until(() => api.get('/api/admin/health'), (now) => now.banner?.kind === 'no_data', 7 * MINUTE, 'the no-data banner');
  expect(health.banner.since).toEqual(expect.any(String));
  expect(health.history.agent.slice(-1)[0].state).toBe('none'); // the newest box: no row
});

test('TC-F16-53 (first: restart cloudflared by hand, `docker compose -p sochitieu-agent restart tunnel`, so production\'s AGENT_URL is stale, and note the time) within 5 minutes the script pushes the new URL and redeploys production, a question answers again and the health row shows healed', async ({ playwright }) => {
  const api = await admin(playwright);
  const before = ((await api.get('/api/admin/health')).healed as string[]).length;
  const health = await until(() => api.get('/api/admin/health'), (now) => now.healed.length > before && now.now.agent.state === 'ok', 12 * MINUTE, 'the heal and the agent green again'); // the redeploy takes a minute or two
  expect(health.now.agentLocal.state).toBe('ok');
  expect(health.history.agent.some((box: { state: string }) => box.state === 'down' || box.state === 'partial')).toBe(true); // the dead address showed red for a while
});

test('TC-F16-54 (first: stop the agent container, not the tunnel) no heal is tried for more than 10 minutes and the page stays red until it is back (check heal.log on the host: times and outcomes only)', async ({ playwright }) => {
  const api = await admin(playwright);
  const first = await until(() => api.get('/api/admin/health'), (now) => now.now.agentLocal.state === 'down' && now.now.agent.state === 'down', 3 * MINUTE, 'both red');
  await new Promise((resolve) => setTimeout(resolve, 11 * MINUTE)); // the heal's own limit is one every 10 minutes: a heal that was going to be tried would have been by now
  const later = await api.get('/api/admin/health');
  expect(later.now.agent.state).toBe('down');
  expect(later.healed).toEqual(first.healed);
});
