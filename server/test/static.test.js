import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// Repository-level checks, run with the other tests so their results carry a case ID in the JUnit report.
const run = promisify(execFile);
const ROOT = join(import.meta.dirname, '..', '..');
const git = async (...args) => (await run('git', args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })).stdout;
const trackedFiles = async () => (await git('ls-files', '-z')).split('\0').filter(Boolean);

test('TC-NF-01 the client type check and ESLint pass with 0 errors', async () => {
  // Both reject (and fail this test) on a non-zero exit code, with the tool output in the error.
  await run('npm', ['run', 'typecheck'], { cwd: ROOT });
  await run('npm', ['run', 'lint'], { cwd: ROOT });
}, 120_000);

// .env, .env.local, server/.env, … but not .env.example
const isEnvFile = (path) => /^\.env(\..+)?$/.test(basename(path)) && basename(path) !== '.env.example';

test('TC-NF-05 no env file is tracked or was ever committed; only .env.example', async () => {
  const tracked = await trackedFiles();
  expect(tracked.filter(isEnvFile)).toEqual([]);
  expect(tracked).toContain('.env.example');

  // Every env path ever added in the history git has here (CI checks out one commit, a full clone sees all). The pathspecs make git compare only those paths in each commit instead
  // of listing every file of every commit, which is the same proof with far less work; --full-history keeps the commits on every side of a merge, so none is skipped.
  const everAdded = (await git('log', '--all', '--full-history', '--diff-filter=A', '--name-only', '--format=', '--', ':(glob)**/.env', ':(glob)**/.env.*')).split('\n');
  expect([...new Set(everAdded.filter(isEnvFile))]).toEqual([]);
}, 60_000); // it walks the whole history: under a loaded host the default 5 s is not enough (BUG-049)

test('TC-NF-05 tracked files hold no credentials: no bot token, database password, private key or local secret', async () => {
  const patterns = {
    telegramBotToken: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
    mongoUriWithPassword: /mongodb(\+srv)?:\/\/[^\s:@/<>]+:(?!PASTE_)[^\s@<>]+@/, // <db_password> and PASTE_ placeholders are fine
    privateKey: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    anthropicKey: /sk-ant-[A-Za-z0-9_-]{20,}/, // T89 (TC-F17-62): the key of Claude Haiku 5.5 is the agent's alone and is never in a file of the tree
  };
  // The real values in server/.env, when this machine has one (CI does not). They are compared, never printed.
  const localSecrets = existsSync(join(ROOT, 'server/.env'))
    ? readFileSync(join(ROOT, 'server/.env'), 'utf8')
        .split('\n')
        .map((line) => /^([A-Z0-9_]*(SECRET|TOKEN|PASSWORD|KEY|URI)[A-Z0-9_]*)=(.+)$/.exec(line.trim()))
        .filter((m) => m !== null)
        .map((m) => ({ name: m[1], value: m[3].replace(/^(['"])(.*)\1$/, '$2') }))
        .filter(({ value }) => value.length >= 12 && !value.startsWith('PASTE_')) // skip short settings and placeholders
    : [];

  const leaks = [];
  for (const path of await trackedFiles()) {
    if (!existsSync(join(ROOT, path))) continue; // deleted in the working tree
    const text = readFileSync(join(ROOT, path), 'utf8');
    for (const [name, pattern] of Object.entries(patterns)) if (pattern.test(text)) leaks.push(`${path}: ${name}`);
    for (const { name, value } of localSecrets) if (text.includes(value)) leaks.push(`${path}: value of ${name}`);
  }
  expect(leaks).toEqual([]);
}, 60_000); // it reads every tracked file: the same reason

test('TC-F17-62 the Anthropic key lives only in the agent: ANTHROPIC_API_KEY is in no file Express or the web ships and in neither Vercel tool, and agent/.env.example names the two settings with no value and none of the earlier design (T91)', async () => {
  const tracked = await trackedFiles();
  const shipped = tracked.filter((path) => /^(server\/(src|\.env\.example)|client\/(src|index\.html|public)|\.env\.example|api\/|vercel\.json$|tools\/(vercel-env-push|set-secret)\.sh$)/.test(path) && existsSync(join(ROOT, path)));
  expect(shipped).toContain('server/src/services/agent.js');
  expect(shipped).toContain('tools/set-secret.sh');
  const holders = shipped.filter((path) => /ANTHROPIC_API_KEY|api\.anthropic\.com/.test(readFileSync(join(ROOT, path), 'utf8')));
  expect(holders).toEqual([]);
  const example = readFileSync(join(ROOT, 'agent/.env.example'), 'utf8');
  for (const name of ['ANTHROPIC_API_KEY', 'HAIKU_MODEL']) expect(example).toMatch(new RegExp(`^${name}=$`, 'm'));
  for (const name of ['HAIKU_MONTHLY_USD', 'LLM_MODEL', `${'VLL'}${'M'}_BASE_URL`]) expect(example).not.toMatch(new RegExp(`^${name}=`, 'm'));
  expect(example).not.toMatch(/sk-ant-/);
});

test('TC-F18-51 the end-to-end waits are 30 s on a loaded host and the test timeout is 240 s; the two web servers get 120 s to start (the change is in the configuration alone: no assertion is touched)', () => {
  const config = readFileSync(join(ROOT, 'playwright.config.ts'), 'utf8');
  expect(config).toMatch(/timeout: 240_000,\n\s+expect: \{ timeout: 30_000 \}/);
  expect(config.match(/timeout: 120_000/g)).toHaveLength(2); // the two web servers' start (the API's and Vite's)
});
