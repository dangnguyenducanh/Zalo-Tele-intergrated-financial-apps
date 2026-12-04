import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// tools/heal-agent-tunnel.sh (docs/02 §2.13.5, docs/07 §7.11.2 TC-F16-44 to 50) runs here in a temporary repo with a made-up agent/.env and server/.env and FAKE `curl`, `docker`,
// `npx` and tools/vercel-env-push.sh first on PATH: each records its call and does what the test scripted. No network, no Docker, no Vercel, no database; the clock is HEAL_NOW.
vi.setConfig({ testTimeout: 30_000 }); // each test starts bash a few times: a busy host (load average 40 or more) needs more than the default 5 s (BUG-049)
const realTools = resolve(dirname(fileURLToPath(import.meta.url)), '../../tools');
const PROD = 'https://made-up-prod.example.test';
const SECRET_URL = 'https://secret-path-4242.trycloudflare.com'; // a quick-tunnel address: the URL itself is the secret, so it must never reach heal.log
const TOKEN = 'made-up-vercel-token-7777';
const START = 1_800_000_000; // 2027-01-15 08:00:00 UTC

const AGENT_ENV = (extra = '') => `PROD_URL=${PROD}/\nAGENT_COMPOSE_PROJECT=\nAGENT_COMPOSE_FILES=\nAGENT_LOCAL_PORT=\n${extra}`;
const SERVER_ENV = [
  'MONGODB_URI=made-up-not-a-uri',
  'AGENT_PUBLIC_URL=https://old-one.trycloudflare.com',
  'VERCEL_ORG_ID=team_made_up',
  'VERCEL_PROJECT_ID_STAGING=prj_made_up_staging',
  'VERCEL_PROJECT_ID_PROD=prj_made_up_prod',
  'STAGING_URL=https://made-up-staging.example.test',
  `VERCEL_TOKEN=${TOKEN}`,
  '',
].join('\n');

// One tab-separated line per call: the tool, its arguments and the project id it saw. FAKE_* say how each fake behaves.
const FAKE = {
  curl: `#!/usr/bin/env bash
url=""; for a in "$@"; do case "$a" in http*) url="$a" ;; esac; done
quiet=0; for a in "$@"; do [ "$a" = "-o" ] && quiet=1; done
printf 'curl\\t%s\\t\\n' "$*" >> "$FAKE_LOG"
say() { [ "$quiet" = 1 ] || printf '%s' "$1"; }
case "$url" in
  */api/health/agent)
    case "\${FAKE_PUBLIC:-ok}" in
      ok) say '{"agent":"ok"}' ;;
      down) say '{"agent":"down"}' ;;
      notconfigured) say '{"agent":"not_configured"}' ;;
      timeout) exit 28 ;;
      refused) exit 7 ;;
      http500) exit 22 ;;
    esac ;;
  http://127.0.0.1:*/health) [ "\${FAKE_LOCAL:-ok}" = ok ] || exit 7; say '{"embedder":"ok","haiku":"ok"}' ;;
  https://*.trycloudflare.com/health) # the heal asks for the status only (-w '%{http_code}'): 200, 530 (Cloudflare's "no such tunnel"), or 000 and exit 6 (no such name)
    n=$(( $(cat "$(dirname "$FAKE_LOG")/newhealth" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$(dirname "$FAKE_LOG")/newhealth"
    [ "\${FAKE_NEW_HEALTH:-ok}" = nodns ] && { printf 000; exit 6; }
    [ "\${FAKE_NEW_HEALTH:-ok}" = ok ] || [ "$n" -ge "\${FAKE_NEW_HEALTH_FROM:-999999}" ] || { printf 530; exit 0; }
    [ -z "\${FAKE_ONLY_URL:-}" ] || [ "$url" = "\${FAKE_ONLY_URL}/health" ] || { printf 530; exit 0; }
    printf 200 ;;
  *) echo "fake curl: unexpected URL" >&2; exit 99 ;;
esac
exit 0
`,
  docker: `#!/usr/bin/env bash
printf 'docker\\t%s\\t\\n' "$*" >> "$FAKE_LOG"
case " $* " in
  *" restart tunnel "*) [ -z "\${FAKE_RESTART_FAIL:-}" ] || exit 1 ;;
  *" logs "*) [ -n "\${FAKE_NO_URL:-}" ] || echo "2027 INF  | Your quick Tunnel has been created! Visit it at: ${SECRET_URL} token=${TOKEN}" ;;
esac
exit 0
`,
  npx: `#!/usr/bin/env bash
printf 'npx\\t%s\\t%s\\n' "$*" "\${VERCEL_PROJECT_ID:-}" >> "$FAKE_LOG"
echo "Redeploying https://made-up-prod.example.test token=${TOKEN}"
[ -z "\${FAKE_REDEPLOY_FAIL:-}" ] || exit 1
exit 0
`,
  push: `#!/usr/bin/env bash
printf 'push\\t%s\\t\\n' "$*" >> "$FAKE_LOG"
n=$(( $(cat "$(dirname "$FAKE_LOG")/pushes" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$(dirname "$FAKE_LOG")/pushes"
[ "\${FAKE_PUSH_FAIL:-}" != once ] || [ "$n" -gt 1 ] || exit 1
[ -z "\${FAKE_PUSH_FAIL:-}" ] || [ "\${FAKE_PUSH_FAIL:-}" = once ] || exit 1
exit 0
`,
};

let repo;
let state;
let log;
let now;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'heal-tunnel-')));
  state = join(repo, 'state');
  log = join(repo, 'calls.log');
  now = START;
  for (const folder of ['tools', 'agent', 'server', 'bin']) mkdirSync(join(repo, folder));
  copyFileSync(join(realTools, 'heal-agent-tunnel.sh'), join(repo, 'tools', 'heal-agent-tunnel.sh'));
  writeFileSync(join(repo, 'tools', 'deploy.sh'), 'VERCEL_CLI="vercel@1.2.3"\n'); // the heal script reads the pinned CLI from here
  writeFileSync(join(repo, 'tools', 'vercel-env-push.sh'), FAKE.push);
  writeFileSync(join(repo, 'agent', '.env'), AGENT_ENV());
  writeFileSync(join(repo, 'server', '.env'), SERVER_ENV, { mode: 0o600 });
  for (const name of ['curl', 'docker', 'npx']) writeFileSync(join(repo, 'bin', name), FAKE[name]);
  for (const file of ['tools/heal-agent-tunnel.sh', 'tools/vercel-env-push.sh', 'bin/curl', 'bin/docker', 'bin/npx']) chmodSync(join(repo, file), 0o755);
  writeFileSync(log, '');
  // The fakes must be what bash finds (a /tmp mounted noexec would skip them and run the real tools).
  const found = spawnSync('bash', ['-c', 'command -v curl docker npx'], { env: { PATH: `${join(repo, 'bin')}:${process.env.PATH}`, HOME: repo }, encoding: 'utf8' });
  expect(found.stdout.trim().split('\n')).toEqual(['curl', 'docker', 'npx'].map((name) => join(repo, 'bin', name)));
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

// One cron run at `now` (advance it with `later`). Returns the exit status, the output (what heal.log would get) and the recorded calls.
function run(fake = {}, args = [], { at = now } = {}) {
  writeFileSync(log, '');
  const result = spawnSync('bash', [join(repo, 'tools', 'heal-agent-tunnel.sh'), ...args], {
    cwd: '/',
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: `${join(repo, 'bin')}:${process.env.PATH}`, HOME: repo, TZ: 'UTC', HEAL_STATE_DIR: state, HEAL_NOW: String(at), HEAL_SLEEP: '0', FAKE_LOG: log, ...fake },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => {
    const [tool, args, project] = line.split('\t');
    return { tool, args, project };
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, calls };
}
const later = (seconds) => (now += seconds);
const TUNNEL_DOWN = { FAKE_PUBLIC: 'down' }; // the public check fails, the local one passes (FAKE_LOCAL defaults to ok)
const tools = (result) => result.calls.map((call) => call.tool);
// The steps of a heal, without its two checks, and with a polling loop (the URL line, the new URL's /health) counted once.
const stepsOf = (result) =>
  result.calls
    .filter((call) => !(call.tool === 'curl' && /api\/health\/agent|127\.0\.0\.1/.test(call.args)))
    .filter((call, index, all) => index === 0 || call.tool !== all[index - 1].tool || call.args !== all[index - 1].args);
const healed = (result) => result.calls.some((call) => call.tool === 'npx');
const stateFile = (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : null);
const serverEnv = () => readFileSync(join(repo, 'server', '.env'), 'utf8');

describe('TC-F16-44 the two checks, the count in a row, and when it heals', () => {
  test('TC-F16-44 each run makes the two checks itself with 2 s timeouts: <PROD_URL>/api/health/agent and http://127.0.0.1:<AGENT_LOCAL_PORT>/health, and runs nothing else when all is well', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.calls.map((call) => call.tool)).toEqual(['curl', 'curl']);
    expect(result.calls[0].args).toContain(`${PROD}/api/health/agent`); // the trailing slash of PROD_URL is cut
    expect(result.calls[0].args).toContain('--max-time 2');
    expect(result.calls[1].args).toContain('http://127.0.0.1:8310/health'); // the default port
    expect(result.calls[1].args).toContain('--max-time 2');
    expect(result.out).toBe(''); // quiet while everything is up
  });

  test.each([
    ['agent: down', { FAKE_PUBLIC: 'down' }],
    ['a refused connection', { FAKE_PUBLIC: 'refused' }],
    ['a timeout', { FAKE_PUBLIC: 'timeout' }],
    ['an error status', { FAKE_PUBLIC: 'http500' }],
  ])('TC-F16-44 the public check fails on %s: the first run counts 1 in the state file next to healed and does nothing, the second heals', (_name, fake) => {
    const first = run(fake);
    expect(tools(first)).toEqual(['curl', 'curl']);
    expect(stateFile('fails')?.trim()).toBe('1');
    expect(first.out).toMatch(/1 of 2/);
    later(60);
    const second = run(fake);
    expect(healed(second)).toBe(true);
    expect(stateFile('fails')?.trim()).toBe('0'); // the streak starts again after an attempt
    expect(stateFile('healed')).toBe('2027-01-15T08:01:00Z\n');
  });

  test('TC-F16-44 a run where the public check passed breaks the streak: failed, passed, failed does nothing', () => {
    run(TUNNEL_DOWN);
    later(60);
    expect(run().calls).toHaveLength(2); // passed
    expect(stateFile('fails')?.trim()).toBe('0');
    later(60);
    const third = run(TUNNEL_DOWN);
    expect(healed(third)).toBe(false);
    expect(stateFile('fails')?.trim()).toBe('1');
    expect(existsSync(join(state, 'healed'))).toBe(false);
  });

  test('TC-F16-44 production with no AGENT_URL answers not_configured: nothing is broken, so nothing is healed, however many runs', () => {
    for (let i = 0; i < 4; i += 1) {
      expect(healed(run({ FAKE_PUBLIC: 'notconfigured' }))).toBe(false);
      later(60);
    }
  });
});

describe('TC-F16-45 the agent itself is down', () => {
  test('TC-F16-45 with the local check failing it runs nothing (no restart, no vercel, no push), on every run', () => {
    for (let i = 0; i < 5; i += 1) {
      const result = run({ FAKE_PUBLIC: 'refused', FAKE_LOCAL: 'down' });
      expect(tools(result)).toEqual(['curl', 'curl']);
      later(60);
    }
    expect(stateFile('fails')?.trim()).toBe('0'); // the streak needs the local check to pass
    expect(existsSync(join(state, 'healed'))).toBe(false);
  });

  test('TC-F16-45 a public failure that began while the agent was down does not carry its count over: the agent comes back, the tunnel is still dead, the count starts at 1', () => {
    run({ FAKE_PUBLIC: 'refused', FAKE_LOCAL: 'down' });
    later(60);
    expect(healed(run({ FAKE_PUBLIC: 'refused' }))).toBe(false);
    expect(stateFile('fails')?.trim()).toBe('1');
  });
});

describe('TC-F16-46 the heal, step by step', () => {
  test('TC-F16-46 restart tunnel, read the new URL, check <new URL>/health, write AGENT_PUBLIC_URL in server/.env, push AGENT_URL to production, redeploy the current production build; then append the time', () => {
    run(TUNNEL_DOWN);
    later(60);
    const result = run(TUNNEL_DOWN);
    const steps = stepsOf(result);
    expect(steps.map((call) => [call.tool, call.args])).toEqual([
      ['docker', 'compose -p sochitieu-agent -f docker-compose.yml restart tunnel'],
      ['docker', expect.stringMatching(/^compose -p sochitieu-agent -f docker-compose\.yml logs --no-color --since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ tunnel$/)], // only what was logged after the restart
      ['curl', expect.stringContaining(`${SECRET_URL}/health`)],
      ['push', 'production AGENT_URL'],
      ['npx', `-y vercel@1.2.3 redeploy ${PROD}`],
    ]);
    expect(serverEnv()).toContain(`AGENT_PUBLIC_URL=${SECRET_URL}\n`);
    expect(serverEnv()).not.toContain('old-one');
    expect(serverEnv()).toContain('VERCEL_PROJECT_ID_PROD=prj_made_up_prod'); // the other lines are kept
    expect(steps.at(-1).project).toBe('prj_made_up_prod');
    expect(tools(result).join()).not.toMatch(/deploy(?!ment)/); // a redeploy of the current build, never `deploy` of the checkout
    expect(result.calls.every((call) => !/\bdeploy\b/.test(call.args) || /redeploy/.test(call.args))).toBe(true);
    expect(stateFile('healed')).toBe('2027-01-15T08:01:00Z\n');
    expect(result.out).toMatch(/healed/);
  });

  test('TC-F16-46 the compose project, the compose files (a host override file included) and the agent\'s port come from agent/.env, so no host path is in the script', () => {
    writeFileSync(join(repo, 'agent', '.env'), AGENT_ENV().replace('AGENT_COMPOSE_PROJECT=', 'AGENT_COMPOSE_PROJECT=gpu-agent').replace('AGENT_COMPOSE_FILES=', 'AGENT_COMPOSE_FILES=docker-compose.yml:docker-compose.override.yml').replace('AGENT_LOCAL_PORT=', 'AGENT_LOCAL_PORT=8399'));
    run(TUNNEL_DOWN);
    later(60);
    const result = run(TUNNEL_DOWN);
    expect(result.calls[1].args).toContain('http://127.0.0.1:8399/health');
    const restart = result.calls.find((call) => call.tool === 'docker');
    expect(restart.args).toBe('compose -p gpu-agent -f docker-compose.yml -f docker-compose.override.yml restart tunnel');
    expect(readFileSync(join(realTools, 'heal-agent-tunnel.sh'), 'utf8')).not.toMatch(/\/home\/|\/srv\/|\/mnt\//);
  });

  test('TC-F16-46 the new URL gets 90 s to answer (45 tries 2 s apart), past the 60 s a lookup made too early is kept as "no such name" (BUG-059)', () => {
    writeFileSync(join(repo, 'bin', 'sleep'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$1" >> "$(dirname "$FAKE_LOG")/sleeps"\n', { mode: 0o755 }); // the clock does not really wait
    const sleeps = () => readFileSync(join(repo, 'sleeps'), 'utf8').split('\n').filter(Boolean).map(Number);
    run(TUNNEL_DOWN);
    later(60);
    const late = run({ ...TUNNEL_DOWN, HEAL_SLEEP: '2', FAKE_NEW_HEALTH: 'late', FAKE_NEW_HEALTH_FROM: '30' }); // answers on the 30th try, about 60 s in: the old 10 tries gave up at 20 s
    expect(late.calls.filter((call) => call.tool === 'curl' && call.args.includes('trycloudflare.com'))).toHaveLength(30);
    expect(late.out).toMatch(/healed: /);
    expect(sleeps()).toEqual(Array(29).fill(2));
    writeFileSync(join(repo, 'sleeps'), '');
    writeFileSync(join(repo, 'newhealth'), '0');
    later(11 * 60);
    run(TUNNEL_DOWN);
    later(60);
    const never = run({ ...TUNNEL_DOWN, HEAL_SLEEP: '2', FAKE_NEW_HEALTH: 'fail' });
    expect(never.calls.filter((call) => call.tool === 'curl' && call.args.includes('trycloudflare.com'))).toHaveLength(45);
    expect(sleeps().reduce((sum, one) => sum + one, 0)).toBe(90);
    expect(never.out).toMatch(/heal failed at step: check the new tunnel URL \(45 tries 2 s apart in \d+ s, the last one: HTTP 530, curl exit 0\)/); // the real time taken: here the fake sleep does not wait
    const shorter = run({ ...TUNNEL_DOWN, HEAL_WAIT: 'soon' }, ['--dry-run']);
    expect([shorter.status, shorter.calls.length]).toEqual([2, 0]); // a drill setting that is not whole seconds is refused before any check
  });

  test.each([
    ['HEAL_SLEEP', '08'],
    ['HEAL_WAIT', '090'],
    ['HEAL_NOW', `0${START}`],
  ])('TC-F16-46 a drill value bash would read as octal or not at all (%s=%o) is refused before any check, so a real heal cannot die after the restart (BUG-059 follow-up)', (name, value) => {
    run(TUNNEL_DOWN);
    later(60);
    const result = run({ ...TUNNEL_DOWN, [name]: value });
    expect([result.status, result.calls.length]).toEqual([2, 0]);
    expect(result.out).toMatch(/whole numbers without leading zeros/);
    expect(stateFile('last')?.trim()).not.toBe('healing');
  });

  test('TC-F16-46 HEAL_WAIT=0 makes one try, and heal.log says so: "1 try", not "1 tries over 0 s"', () => {
    run(TUNNEL_DOWN);
    later(60);
    const result = run({ ...TUNNEL_DOWN, HEAL_WAIT: '0', FAKE_NEW_HEALTH: 'fail' });
    expect(result.calls.filter((call) => call.tool === 'curl' && call.args.includes('trycloudflare.com'))).toHaveLength(1);
    expect(result.out).toMatch(/check the new tunnel URL \(1 try in \d+ s, the last one: HTTP 530, curl exit 0\)/);
  });

  test('TC-F16-46 a heal that did not run (one failure, or a skipped one) appends nothing to healed', () => {
    run(TUNNEL_DOWN);
    expect(existsSync(join(state, 'healed'))).toBe(false);
  });
});

// A docker that is like the real one in the one way that matters here: the container's log is KEPT across `restart`, and the new banner is printed seconds after the restart (here from the 2nd
// `logs` call on). `logs --since` shows only what came after the last restart. Generation n of the tunnel is https://tunnel-gen-n-aaaa.trycloudflare.com; generation 0 is the one that died.
const STATEFUL_DOCKER = `#!/usr/bin/env bash
printf 'docker\\t%s\\t\\n' "$*" >> "$FAKE_LOG"
dir="$(dirname "$FAKE_LOG")"; log="$dir/dockerlog"
[ -f "$log" ] || echo "2027 INF Your quick Tunnel has been created! Visit it at: https://tunnel-gen-0-aaaa.trycloudflare.com" > "$log"
case " $* " in
  *" restart tunnel "*)
    echo $(( $(cat "$dir/restarts" 2>/dev/null || echo 0) + 1 )) > "$dir/restarts"; echo 0 > "$dir/polls"; wc -l < "$log" > "$dir/mark" ;;
  *" logs "*)
    echo $(( $(cat "$dir/polls" 2>/dev/null || echo 0) + 1 )) > "$dir/polls"
    n=$(cat "$dir/restarts" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ] && [ "$(cat "$dir/polls")" -ge 2 ] && ! grep -q "tunnel-gen-$n-" "$log"; then
      echo "2027 INF Your quick Tunnel has been created! Visit it at: https://tunnel-gen-$n-aaaa.trycloudflare.com" >> "$log"
    fi
    case " $* " in *" --since "*) tail -n +"$(( $(cat "$dir/mark" 2>/dev/null || echo 0) + 1 ))" "$log" ;; *) cat "$log" ;; esac ;;
esac
exit 0
`;
const gen = (n) => `https://tunnel-gen-${n}-aaaa.trycloudflare.com`;

describe('TC-F16-46 the URL is the one of the tunnel that was just started', () => {
  beforeEach(() => writeFileSync(join(repo, 'bin', 'docker'), STATEFUL_DOCKER));

  test('TC-F16-46 the log of the start before is still there after the restart: the heal reads only what was logged after the restart began and waits for the new banner', () => {
    run({ ...TUNNEL_DOWN, FAKE_ONLY_URL: gen(1) });
    later(60);
    const result = run({ ...TUNNEL_DOWN, FAKE_ONLY_URL: gen(1) }); // only the new tunnel's /health answers: the dead address of generation 0 would fail the check
    expect(serverEnv()).toContain(`AGENT_PUBLIC_URL=${gen(1)}\n`);
    expect(serverEnv()).not.toContain('gen-0');
    expect(result.out).toMatch(/healed: /);
    const logs = result.calls.filter((call) => call.tool === 'docker' && /\blogs\b/.test(call.args));
    expect(logs.length).toBeGreaterThanOrEqual(2); // the first poll found nothing yet: the bounded wait went on
    expect(logs.every((call) => /--since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/.test(call.args))).toBe(true);
    expect(result.calls.filter((call) => call.tool === 'curl' && call.args.includes('trycloudflare.com')).every((call) => call.args.includes(gen(1)))).toBe(true); // the dead address was never even tried
  });

  test('TC-F16-47 a heal that failed leaves its dead URL in the log, and the next attempt does not take it: it waits for its own tunnel\'s banner', () => {
    const only = { FAKE_ONLY_URL: gen(2) }; // generation 1 (the first attempt's) comes up but does not answer; generation 2 does
    run({ ...TUNNEL_DOWN, ...only });
    later(60);
    const first = run({ ...TUNNEL_DOWN, ...only });
    expect(first.out).toContain('heal failed at step: check the new tunnel URL');
    expect(serverEnv()).toContain('old-one'); // nothing was written
    expect(readFileSync(join(repo, 'dockerlog'), 'utf8')).toContain('tunnel-gen-1-'); // its dead banner is in the log now
    later(11 * 60);
    run({ ...TUNNEL_DOWN, ...only });
    later(60);
    const second = run({ ...TUNNEL_DOWN, ...only });
    expect(second.out).toMatch(/healed: /);
    expect(serverEnv()).toContain(`AGENT_PUBLIC_URL=${gen(2)}\n`);
    expect(second.calls.filter((call) => call.tool === 'curl' && call.args.includes('trycloudflare.com')).map((call) => call.args)).not.toEqual(expect.arrayContaining([expect.stringContaining(gen(1))]));
  });
});

describe('TC-F16-47 a step that fails stops there', () => {
  const dies = [
    ['restart tunnel', { FAKE_RESTART_FAIL: '1' }, ['docker'], 'restart tunnel', '(docker exit 1)'],
    ['no URL line in the tunnel log', { FAKE_NO_URL: '1' }, ['docker', 'docker'], 'read the new tunnel URL', '(no new URL in the tunnel log after 15 tries)'],
    ['the new URL\'s /health', { FAKE_NEW_HEALTH: 'fail' }, ['docker', 'docker', 'curl'], 'check the new tunnel URL', /\(45 tries 0 s apart in \d+ s, the last one: HTTP 530, curl exit 0\)/],
    ['the new URL\'s name', { FAKE_NEW_HEALTH: 'nodns' }, ['docker', 'docker', 'curl'], 'check the new tunnel URL', /\(45 tries 0 s apart in \d+ s, the last one: HTTP 000, curl exit 6\)/],
    ['the push to production, twice', { FAKE_PUSH_FAIL: '1' }, ['docker', 'docker', 'curl', 'push'], 'push AGENT_URL to production', '(exit 1, tried twice)'],
    ['the redeploy', { FAKE_REDEPLOY_FAIL: '1' }, ['docker', 'docker', 'curl', 'push', 'npx'], 'redeploy production', '(exit 1)'],
  ];
  test.each(dies)('TC-F16-47 %s fails: no later step runs, heal.log says why, nothing is recorded as healed, and the attempt counts toward the limits', (_name, fake, ran, step, why) => {
    run({ ...TUNNEL_DOWN, ...fake });
    later(60);
    const result = run({ ...TUNNEL_DOWN, ...fake });
    expect(stepsOf(result).map((call) => call.tool)).toEqual(ran);
    const said = typeof why === 'string' ? why.replace(/[()]/g, '\\$&') : why.source; // HEAL_SLEEP=0 here: the log gives the real spacing and time, not "over 90 s"
    expect(result.out).toMatch(new RegExp(`heal failed at step: ${step} ${said}: the health page stays red`)); // the HTTP status or exit code, so heal.log says why (BUG-059)
    expect(existsSync(join(state, 'healed'))).toBe(false);
    expect(stateFile('attempts')?.trim().split('\n')).toEqual([String(now)]);
    if (ran.length < 3) expect(serverEnv()).toContain('old-one'); // server/.env is only written once the new URL answers
  });

  test('TC-F16-47 a push that fails once is tried once more, and the heal goes on (BUG-059)', () => {
    run({ ...TUNNEL_DOWN, FAKE_PUSH_FAIL: 'once' });
    later(60);
    const result = run({ ...TUNNEL_DOWN, FAKE_PUSH_FAIL: 'once' });
    expect(result.calls.filter((call) => call.tool === 'push')).toHaveLength(2);
    expect(result.out).toContain('push AGENT_URL to production failed (exit 1): trying once more');
    expect(result.out).toMatch(/healed: /);
    expect(stateFile('healed')).toBe('2027-01-15T08:01:00Z\n');
  });

  test('TC-F16-47 after a failed attempt the next one waits for the limit, even with the streak back at 2', () => {
    run({ ...TUNNEL_DOWN, FAKE_PUSH_FAIL: '1' });
    later(60);
    run({ ...TUNNEL_DOWN, FAKE_PUSH_FAIL: '1' });
    later(60);
    run(TUNNEL_DOWN);
    later(60);
    const result = run(TUNNEL_DOWN);
    expect(healed(result)).toBe(false);
    expect(result.out).toMatch(/less than 10 minutes/);
  });
});

describe('TC-F16-48 at most once per 10 minutes and 6 per day', () => {
  test('TC-F16-48 a second attempt inside 10 minutes does nothing; after 10 minutes it works again', () => {
    run(TUNNEL_DOWN);
    later(60);
    expect(healed(run(TUNNEL_DOWN))).toBe(true);
    for (let i = 0; i < 8; i += 1) {
      later(60);
      expect(healed(run(TUNNEL_DOWN)), `minute ${i + 2}`).toBe(false); // 9 minutes after the heal at most
    }
    later(120); // 11 minutes after the heal
    expect(healed(run(TUNNEL_DOWN))).toBe(true);
  });

  test('TC-F16-48 the 7th attempt of a day does nothing; the next day it works again', () => {
    let at = START;
    const attempt = () => {
      run(TUNNEL_DOWN, [], { at });
      at += 60;
      return healed(run(TUNNEL_DOWN, [], { at }));
    };
    for (let i = 1; i <= 6; i += 1) {
      expect(attempt(), `attempt ${i}`).toBe(true);
      at += 15 * 60; // past the 10 minute limit
    }
    expect(attempt()).toBe(false);
    at += 60;
    const blocked = run(TUNNEL_DOWN, [], { at });
    expect(healed(blocked)).toBe(false);
    expect(readFileSync(join(state, 'last'), 'utf8').trim()).toBe('tunnel_limit');
    at = START + 24 * 3600; // tomorrow, same time: the streak is still there, so the first run heals
    expect(healed(run(TUNNEL_DOWN, [], { at }))).toBe(true);
  });
});

describe('TC-F16-49 production only', () => {
  test('TC-F16-49 no call names staging, whatever the environment says, and the project is the production one', () => {
    run(TUNNEL_DOWN, [], {});
    later(60);
    const result = run({ ...TUNNEL_DOWN, TARGET: 'staging', VERCEL_TARGET: 'staging', APP_ENV: 'staging', STAGING_URL: 'https://made-up-staging.example.test' });
    expect(healed(result)).toBe(true);
    for (const call of result.calls) {
      expect(`${call.tool} ${call.args} ${call.project}`, call.args).not.toMatch(/staging/i);
    }
    expect(result.calls.find((call) => call.tool === 'npx').project).toBe('prj_made_up_prod');
    expect(readFileSync(join(realTools, 'heal-agent-tunnel.sh'), 'utf8').replace(/^\s*#.*$/gm, '')).not.toMatch(/staging|STAGING/i);
  });
});

describe('TC-F16-50 heal.log has times and outcomes only', () => {
  test('TC-F16-50 a tunnel URL with a secret path and a token fed through the fakes appear nowhere in the output, nor in the state files', () => {
    run(TUNNEL_DOWN);
    later(60);
    const done = run(TUNNEL_DOWN);
    later(60 * 11);
    const failed = run({ ...TUNNEL_DOWN, FAKE_REDEPLOY_FAIL: '1' }); // 1st failing run counts, so the next heals (and fails)
    later(60);
    const failedHeal = run({ ...TUNNEL_DOWN, FAKE_REDEPLOY_FAIL: '1' });
    const everything = [done, failed, failedHeal].map((one) => one.out).join('\n');
    expect(everything).toMatch(/^2027-01-15T08:01:00Z heal started/m); // times and outcomes
    expect(everything).toMatch(/healed: /);
    expect(everything).toMatch(/heal failed at step: redeploy production/);
    for (const secret of [SECRET_URL, 'secret-path-4242', TOKEN, 'trycloudflare', PROD, 'made-up-prod']) expect(everything, secret).not.toContain(secret);
    for (const name of ['fails', 'healed', 'attempts', 'last']) for (const secret of [SECRET_URL, TOKEN]) expect(stateFile(name) ?? '', `${name} ${secret}`).not.toContain(secret);
  });
});

describe('the command line', () => {
  test('--help answers the usage and exits 0; an unknown option or argument answers the usage on stderr and exits 2, never a stack trace', () => {
    const help = run({}, ['--help']);
    expect([help.status, help.calls.length]).toEqual([0, 0]);
    expect(help.out).toMatch(/Usage: tools\/heal-agent-tunnel\.sh/);
    for (const bad of [['--nope'], ['--dry-run', 'extra']]) {
      const result = run({}, bad);
      expect(result.status, bad.join(' ')).toBe(2);
      expect(result.out).toMatch(/Usage:/);
      expect(result.calls).toHaveLength(0);
    }
  });

  test('--dry-run makes the two checks, says what it would do and changes nothing: no state, no restart, no push, no redeploy', () => {
    const result = run(TUNNEL_DOWN, ['--dry-run']);
    expect(result.status).toBe(0);
    expect(tools(result)).toEqual(['curl', 'curl']);
    expect(result.out).toMatch(/dry run: public check failed and the agent is fine on this host: .*wait up to 90 s for it to answer/);
    expect(run({ ...TUNNEL_DOWN, HEAL_WAIT: '30' }, ['--dry-run']).out).toMatch(/wait up to 30 s/); // a drill can shorten the wait
    expect(existsSync(state)).toBe(false);
    expect(serverEnv()).toBe(SERVER_ENV);
    expect(run({ FAKE_PUBLIC: 'refused', FAKE_LOCAL: 'down' }, ['--dry-run']).out).toMatch(/no heal/);
    expect(run({}, ['--dry-run']).out).toMatch(/nothing to do/);
  });

  test('PROD_URL missing from agent/.env stops with a message that names it', () => {
    writeFileSync(join(repo, 'agent', '.env'), 'AGENT_LOCAL_PORT=\n');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.out).toContain('PROD_URL');
    expect(result.calls).toHaveLength(0);
  });

  test('a second run that starts while one is running leaves at once (cron starts one a minute, a heal takes longer)', () => {
    mkdirSync(state, { recursive: true });
    const holder = spawnSync('bash', ['-c', `exec 9>"${join(state, 'lock')}"; flock -n 9 || exit 3; ${JSON.stringify(join(repo, 'tools', 'heal-agent-tunnel.sh'))} & wait`], { env: { PATH: `${join(repo, 'bin')}:${process.env.PATH}`, HOME: repo, HEAL_STATE_DIR: state, HEAL_NOW: String(now), FAKE_LOG: log }, encoding: 'utf8', timeout: 20_000 });
    expect(holder.status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe(''); // the second one found the lock held and made no check
  });
});
