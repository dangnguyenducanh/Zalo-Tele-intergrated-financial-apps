import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

// tools/set-agent-secret.sh (docs/02 §2.14.4, docs/06 §6.13) in a temporary git repo with a fake `curl` (Anthropic's answer is a status code the test sets), a fake `docker` and a `vercel`/`npx` that
// fail the test if they are ever run: no network, no Docker, no Vercel, never the real agent/.env. The value is a made-up key; it must never show up anywhere but agent/.env (TC-F17-63, 64).
const realTools = resolve(dirname(fileURLToPath(import.meta.url)), '../../tools');
const KEY = ['made-up', 'anthropic', 'key', '1234567890'].join('-'); // never the shape of a real key: the secret scan of TC-NF-05 reads every tracked file

// The fake curl records its arguments and what came in on stdin (the key goes there, in curl's -K config), and prints what `-w '\\n%{http_code}'` makes curl print: the body the test chose, a newline
// and the status (no -o file is written). An error status gets Anthropic's error body, with a message that must never be shown.
const FAKE_CURL = `#!/usr/bin/env bash
in=""; [ -t 0 ] || in="$(cat)"
printf '%s\\t%s\\n' "$*" "$in" >> "$FAKE_LOG_CURL"
[ "\${FAKE_CURL_STATUS:-200}" = 000 ] && { printf 000; exit 7; }
printf '%s\\n%s' "\${FAKE_CURL_BODY:-{}}" "\${FAKE_CURL_STATUS:-200}"
`;
const ERROR_TYPES = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 408: 'timeout_error', 409: 'conflict_error', 429: 'rate_limit_error', 500: 'api_error', 529: 'overloaded_error' };
const errorBody = (status) => JSON.stringify({ type: 'error', error: { type: ERROR_TYPES[status], message: 'SENTINEL message from Anthropic' } });
const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_LOG_DOCKER"
`;
const NEVER = (name) => `#!/usr/bin/env bash\nprintf '${name} was run\\n' >> "$FAKE_LOG_NEVER"\nexit 1\n`;

let repo;
const at = (...parts) => join(repo, ...parts);
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'agent-secret-')));
  for (const dir of ['tools', 'server', 'agent', 'bin']) mkdirSync(at(dir));
  copyFileSync(join(realTools, 'set-agent-secret.sh'), at('tools', 'set-agent-secret.sh'));
  writeFileSync(at('server', '.env'), 'PORT=1234\n', { mode: 0o600 });
  for (const [name, body] of [['curl', FAKE_CURL], ['docker', FAKE_DOCKER], ['vercel', NEVER('vercel')], ['npx', NEVER('npx')]]) {
    writeFileSync(at('bin', name), body);
    chmodSync(at('bin', name), 0o755);
  }
  for (const log of ['curl', 'docker', 'never']) writeFileSync(at(`${log}.log`), '');
  expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function run(args, { input = `${KEY}\n`, status = '200', tty = false, page } = {}) {
  const body = page ?? (ERROR_TYPES[status] ? errorBody(status) : JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'Hi' }], stop_reason: 'max_tokens' }));
  const env = { PATH: `${at('bin')}:${process.env.PATH}`, HOME: repo, FAKE_LOG_CURL: at('curl.log'), FAKE_LOG_DOCKER: at('docker.log'), FAKE_LOG_NEVER: at('never.log'), FAKE_CURL_STATUS: status, FAKE_CURL_BODY: body };
  const command = ['bash', at('tools', 'set-agent-secret.sh'), ...args];
  const result = tty // a pty, so the script sees a terminal and can tell a multi-line paste from one line
    ? spawnSync('script', ['-qec', command.map((word) => `'${word}'`).join(' '), '/dev/null'], { cwd: repo, input, encoding: 'utf8', timeout: 30_000, env })
    : spawnSync(command[0], command.slice(1), { cwd: repo, input, encoding: 'utf8', timeout: 20_000, env });
  const lines = (name) => read(at(`${name}.log`)).split('\n').filter(Boolean);
  return { status: result.status, out: `${result.stdout}${result.stderr}`, curl: lines('curl'), docker: lines('docker'), never: lines('never'), env: read(at('agent', '.env')) };
}

describe('TC-F17-63 the key is checked with Anthropic, then saved in agent/.env only', () => {
  test('TC-F17-63 TC-F18-56 (BUG-058) a key Anthropic refuses (any 4xx but 408, 409 and 429, with Anthropic\'s JSON error body: 400 for a key not scoped to a workspace, 401, 403, 404) prints "rejected by Anthropic" with the code and error type, never the message, and saves nothing', () => {
    for (const status of ['400', '401', '403', '404']) {
      const r = run(['ANTHROPIC_API_KEY'], { input: `${KEY}\n-\n`, status });
      expect(r.out, status).toContain(`rejected by Anthropic (HTTP ${status} ${ERROR_TYPES[status]})`);
      expect(r.env ?? '', status).not.toContain('ANTHROPIC_API_KEY=');
      expect(r.out).not.toContain(KEY);
      expect(r.out).not.toContain('SENTINEL');
    }
  });

  test('TC-F18-56 a timeout (408), a conflict (409), a rate limit (429) or an error on Anthropic\'s side (500, 529) says nothing about the key: it is saved unchecked and the script says so', () => {
    for (const status of ['408', '409', '429', '500', '529']) {
      const r = run(['ANTHROPIC_API_KEY'], { status });
      expect(r.status, r.out).toBe(0);
      expect(r.env, status).toBe(`ANTHROPIC_API_KEY=${KEY}\n`);
      expect(r.out, status).toContain(`could not check the key with Anthropic (HTTP ${status})`);
      expect(r.out, status).toMatch(/saving it unchecked/);
      expect(r.out).not.toContain('SENTINEL');
    }
  });

  test('TC-F18-56 a 4xx whose body is not JSON (a proxy or firewall page) says nothing about the key: it is saved unchecked with the status alone, no type read from the page', () => {
    const page = '<html><body>Blocked {"type": "proxy_block"}</body></html>';
    const r = run(['ANTHROPIC_API_KEY'], { status: '403', page });
    expect(r.status, r.out).toBe(0);
    expect(r.env).toBe(`ANTHROPIC_API_KEY=${KEY}\n`);
    expect(r.out).toContain('could not check the key with Anthropic (HTTP 403, not an answer from Anthropic)');
    expect(r.out).toMatch(/saving it unchecked/);
    expect(r.out).not.toMatch(/proxy_block|rejected/);
  });

  test('TC-F17-63 TC-F18-56 a good key is saved in agent/.env (created with mode 600), not in server/.env, with no call to vercel or npx; the check is a real POST /v1/messages to <HAIKU_MODEL> with max_tokens 1 and the key sent through curl\'s stdin', () => {
    const r = run(['ANTHROPIC_API_KEY']);
    expect(r.status, r.out).toBe(0);
    expect(r.env).toBe(`ANTHROPIC_API_KEY=${KEY}\n`);
    expect(statSync(at('agent', '.env')).mode & 0o777).toBe(0o600);
    expect(read(at('server', '.env'))).toBe('PORT=1234\n');
    expect(r.never).toEqual([]); // not a call to vercel or npx
    expect(r.out).toMatch(/Anthropic accepted the key/);
    expect(r.out).toMatch(/agent\/\.env only; nothing sent to Vercel/);
    expect(r.curl).toHaveLength(1);
    const [args, stdin] = r.curl[0].split('\t');
    expect(args).toContain('https://api.anthropic.com/v1/messages');
    expect(args).not.toContain('/v1/models'); // the check is the call the agent makes, not a list of models
    expect(args).toContain('"model":"claude-haiku-5-5","max_tokens":1,');
    expect(args).toMatch(/-K -/);
    expect(args).not.toContain(KEY);
    expect(stdin).toBe(`header = "x-api-key: ${KEY}"`);
    writeFileSync(at('agent', '.env'), 'HAIKU_MODEL=claude-haiku-5-6\n', { mode: 0o600 });
    const named = run(['ANTHROPIC_API_KEY']);
    expect(named.curl.at(-1)).toContain('"model":"claude-haiku-5-6"'); // the model the agent is set to use is the one checked
  });

  test('TC-F17-63 when Anthropic cannot be reached the key is saved unchecked and the script says so', () => {
    const r = run(['ANTHROPIC_API_KEY'], { status: '000' });
    expect(r.status, r.out).toBe(0);
    expect(r.env).toBe(`ANTHROPIC_API_KEY=${KEY}\n`);
    expect(r.out).toMatch(/saving it unchecked/);
    expect(r.out).not.toContain(KEY);
  });
});

describe('TC-F17-64 the value is never shown, a bad paste is refused and --remove, --restart and --help do what they say', () => {
  test('TC-F17-64 the value is in no output, no curl or docker argument and no file but agent/.env', () => {
    const r = run(['--restart', 'ANTHROPIC_API_KEY']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain(KEY);
    expect(r.curl.map((line) => line.split('\t')[0]).join('\n')).not.toContain(KEY);
    expect(r.docker.join('\n')).not.toContain(KEY);
    expect(read(at('server', '.env'))).not.toContain(KEY);
    expect(readFileSync(at('agent', '.env'), 'utf8')).toContain(KEY);
    // --restart: docker compose with the project and files agent/.env names (the same variables the heal script reads), recreating `agent`.
    expect(r.docker).toEqual(['compose -p sochitieu-agent -f docker-compose.yml up -d --no-deps --force-recreate agent']);
    writeFileSync(at('agent', '.env'), 'AGENT_COMPOSE_PROJECT=my-project\nAGENT_COMPOSE_FILES=a.yml:b.yml\n', { mode: 0o600 });
    const named = run(['--restart', 'ANTHROPIC_API_KEY']);
    expect(named.docker.at(-1)).toBe('compose -p my-project -f a.yml -f b.yml up -d --no-deps --force-recreate agent');
    expect(named.docker.join('\n')).not.toContain(KEY);
  });

  test('TC-F17-64 a leading quote and a # are refused and nothing is saved; a multi-line paste is refused on a terminal', () => {
    for (const value of [`"${KEY}"`, `${KEY} # note`, `'${KEY}'`]) {
      const r = run(['ANTHROPIC_API_KEY'], { input: `${value}\n-\n` });
      expect(r.out, value).toMatch(/rejected: a value with '#' or a leading quote/);
      expect(r.env ?? '', value).not.toContain('ANTHROPIC_API_KEY=');
      expect(r.curl, value).toEqual([]); // not even sent to Anthropic
    }
    const pasted = run(['ANTHROPIC_API_KEY'], { input: `${KEY}\nsecond-line\n`, tty: true });
    expect(pasted.out).toMatch(/more than one line, so nothing was saved/);
    expect(pasted.env ?? '').not.toContain('second-line');
  });

  test('TC-F17-64 --remove deletes only that line and --help and a bad option print the usage', () => {
    writeFileSync(at('agent', '.env'), `AGENT_SECRET=made-up\nANTHROPIC_API_KEY=${KEY}\nHAIKU_MODEL=claude-haiku-5-5\n`, { mode: 0o600 });
    const r = run(['--remove', 'ANTHROPIC_API_KEY']);
    expect(r.status, r.out).toBe(0);
    expect(r.env).toBe('AGENT_SECRET=made-up\nHAIKU_MODEL=claude-haiku-5-5\n');
    expect(r.out).not.toContain(KEY);
    expect(r.never).toEqual([]);
    for (const args of [['--help'], ['--nope', 'ANTHROPIC_API_KEY'], []]) {
      const usage = run(args);
      expect(usage.out, args.join(' ')).toMatch(/Usage: tools\/set-agent-secret\.sh/);
      expect(usage.out).not.toMatch(/at .*\.sh: line|Traceback|\n\s+at /);
    }
  });
});
