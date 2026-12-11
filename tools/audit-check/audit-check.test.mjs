// TC-NF-29…31: the supply-chain gate of CI (docs/06 §6.10). Run: node --test tools/audit-check/audit-check.test.mjs
// Each case writes a doctored `npm audit --json` or `pip-audit -f json` report and an allowlist to a temporary folder
// and runs the CLI on them, as CI does. Nothing reaches the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const cli = fileURLToPath(new URL('./audit-check.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'audit-check-'));
let n = 0;
const file = (content) => {
  const path = join(dir, `f${n++}.json`);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
};
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10_000 });

// The shape npm 10 writes: one entry per vulnerable package; `via` holds advisory objects or the names of the
// vulnerable packages it depends on.
const advisory = (name, severity, ghsa) => ({
  source: 1, name, dependency: name, title: `${name} is broken`, severity, range: '<9',
  url: `https://github.com/advisories/${ghsa}`,
});
const npmReport = (...vulns) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries(vulns.map((v) => [v.name, { name: v.name, severity: v.severity, via: [v] }])),
  metadata: { vulnerabilities: {} },
});
const pipReport = (...vulns) => ({
  dependencies: [
    { name: 'fastapi', version: '0.162.5', vulns: [] },
    { name: 'starlette', version: '0.1.0', vulns },
  ],
  fixes: [],
});
const entry = (id, reviewBy = '2027-03-11') => ({
  id, package: 'x', reason: 'not reachable: Windows only', added: '2026-12-11', reviewBy,
});
const allow = (npm = [], pip = []) => file({ npm, pip });
const TODAY = ['--today', '2026-12-11'];

test('TC-NF-29 a clean npm report and a clean pip report pass', () => {
  for (const [kind, report] of [['npm', npmReport()], ['pip', pipReport()]]) {
    const { status, stdout, stderr } = run(kind, file(report), '--allowlist', allow(), ...TODAY);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /no blocking advisories/);
  }
});

test('TC-NF-29 a doctored high or critical npm advisory fails and is named', () => {
  for (const severity of ['high', 'critical']) {
    const report = file(npmReport(advisory('left-pad', severity, 'GHSA-aaaa-bbbb-cccc')));
    const { status, stdout } = run('npm', report, '--allowlist', allow(), ...TODAY);
    assert.equal(status, 1);
    assert.match(stdout, new RegExp(`FAIL GHSA-aaaa-bbbb-cccc left-pad \\(${severity}\\)`));
  }
});

test('TC-NF-29 a moderate or low npm advisory does not fail the step', () => {
  const report = file(npmReport(advisory('a', 'moderate', 'GHSA-1111-2222-3333'), advisory('b', 'low', 'GHSA-4444-5555-6666')));
  const { status, stderr } = run('npm', report, '--allowlist', allow(), ...TODAY);
  assert.equal(status, 0, stderr);
});

test('TC-NF-29 any pip-audit vulnerability fails (pip-audit gives no severity)', () => {
  const report = file(pipReport({ id: 'PYSEC-2026-1', aliases: ['GHSA-pppp-qqqq-rrrr'], fix_versions: ['0.2.0'] }));
  const { status, stdout } = run('pip', report, '--allowlist', allow(), ...TODAY);
  assert.equal(status, 1);
  assert.match(stdout, /FAIL PYSEC-2026-1 starlette/);
});

test('TC-NF-30 an allowlisted advisory passes, by its id or, for pip, by an alias; another one still fails', () => {
  const npm = file(npmReport(advisory('cross-spawn', 'critical', 'GHSA-ghv9-86vm-4v8m')));
  let r = run('npm', npm, '--allowlist', allow([entry('GHSA-ghv9-86vm-4v8m')]), ...TODAY);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed GHSA-ghv9-86vm-4v8m cross-spawn until 2027-03-11: not reachable/);

  const pip = file(pipReport({ id: 'PYSEC-2026-1', aliases: ['GHSA-pppp-qqqq-rrrr'] }));
  r = run('pip', pip, '--allowlist', allow([], [entry('GHSA-pppp-qqqq-rrrr')]), ...TODAY);
  assert.equal(r.status, 0, r.stdout + r.stderr);

  // An npm entry does not excuse a pip finding, and one allowed id does not excuse another.
  r = run('pip', pip, '--allowlist', allow([entry('GHSA-pppp-qqqq-rrrr')]), ...TODAY);
  assert.equal(r.status, 1);
  const two = file(npmReport(advisory('a', 'high', 'GHSA-aaaa-aaaa-aaaa'), advisory('b', 'high', 'GHSA-bbbb-bbbb-bbbb')));
  r = run('npm', two, '--allowlist', allow([entry('GHSA-aaaa-aaaa-aaaa')]), ...TODAY);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL GHSA-bbbb-bbbb-bbbb b/);
  assert.doesNotMatch(r.stdout, /FAIL GHSA-aaaa/);
});

test('TC-NF-30 an allowlist entry past its review date no longer excuses the advisory', () => {
  const npm = file(npmReport(advisory('cross-spawn', 'critical', 'GHSA-ghv9-86vm-4v8m')));
  const { status, stdout } = run('npm', npm, '--allowlist', allow([entry('GHSA-ghv9-86vm-4v8m', '2026-12-10')]), ...TODAY);
  assert.equal(status, 1);
  assert.match(stdout, /FAIL GHSA-ghv9-86vm-4v8m cross-spawn .*allowlist entry expired on 2026-12-10/);
});

test('TC-NF-30 an allowlist entry without an id, a reason or a review date is refused', () => {
  for (const bad of [{ reason: 'r', reviewBy: '2027-01-01' }, { id: 'GHSA-x', reviewBy: '2027-01-01' }, { id: 'GHSA-x', reason: 'r' }, { id: 'GHSA-x', reason: 'r', reviewBy: 'soon' }]) {
    const { status, stderr } = run('npm', file(npmReport()), '--allowlist', allow([bad]), ...TODAY);
    assert.equal(status, 1);
    assert.match(stderr, /allowlist/);
  }
});

test('TC-NF-30 the committed allowlist is valid', () => {
  const real = fileURLToPath(new URL('../../.github/audit-allowlist.json', import.meta.url));
  const { status, stderr } = run('npm', file(npmReport()), '--allowlist', real);
  assert.equal(status, 0, stderr);
});

test('TC-NF-31 a report that is missing, not JSON or an npm error fails closed with one line', () => {
  for (const [kind, path] of [
    ['npm', join(dir, 'missing.json')],
    ['npm', file('npm ERR! network')],
    ['npm', file({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } })],
    ['pip', file({ fixes: [] })],
  ]) {
    const { status, stderr } = run(kind, path, '--allowlist', allow(), ...TODAY);
    assert.equal(status, 1, path);
    assert.equal(stderr.trim().split('\n').length, 1, stderr);
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
});

test('TC-NF-31 --help prints the usage; a bad option or kind prints it with a one-line error', () => {
  let r = run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: node tools\/audit-check\/audit-check\.mjs <npm\|pip> <report\.json>/);
  for (const args of [['npm', 'x.json', '--allowlst', 'y'], ['yarn', 'x.json'], ['npm']]) {
    r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr.split('\n')[0], /audit-check: /);
    assert.match(r.stderr, /Usage:/);
    assert.doesNotMatch(r.stderr, /\n\s+at |ERR_PARSE_ARGS/);
  }
});
