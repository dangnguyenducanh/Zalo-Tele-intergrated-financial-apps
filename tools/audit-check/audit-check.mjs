#!/usr/bin/env node
// The supply-chain gate of CI (docs/06 §6.10): reads an `npm audit --json` or a `pip-audit -f json` report and exits 1
// on any advisory that .github/audit-allowlist.json does not excuse. npm: only high and critical count. pip-audit gives
// no severity, so every vulnerability it reports counts. A report that cannot be read fails too (fail closed).
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const USAGE = `Usage: node tools/audit-check/audit-check.mjs <npm|pip> <report.json> [--allowlist <file>] [--today YYYY-MM-DD]

  npm   the report of: npm audit --omit=dev -w <workspace> --json
  pip   the report of: pip-audit -r agent/requirements.txt -f json
Options: -h/--help, --allowlist (default .github/audit-allowlist.json), --today (default: today, UTC)
An allowlist entry is {"id", "package", "reason", "added", "reviewBy"}; it excuses the advisory until reviewBy.`;

const BLOCKING_NPM = new Set(['high', 'critical']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class Refused extends Error {}

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Refused(`cannot read the ${what} ${path}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Refused(`the ${what} ${path} is not JSON`);
  }
}

// [{ ids: [primary id, ...aliases], pkg, severity, title }]
function findings(kind, report) {
  if (kind === 'npm') {
    if (report.error) throw new Refused(`npm audit failed: ${report.error.code ?? ''} ${report.error.summary ?? ''}`.trim());
    if (!report.vulnerabilities) throw new Refused('not an npm audit --json report (no "vulnerabilities")');
    const found = new Map();
    for (const vuln of Object.values(report.vulnerabilities)) {
      for (const via of vuln.via) {
        if (typeof via !== 'object' || !BLOCKING_NPM.has(via.severity)) continue; // a name: the advisory is listed under that package
        const id = via.url?.split('/').pop() || String(via.source);
        found.set(`${id} ${via.name}`, { ids: [id], pkg: via.name, severity: via.severity, title: via.title });
      }
    }
    return [...found.values()];
  }
  if (!Array.isArray(report.dependencies)) throw new Refused('not a pip-audit -f json report (no "dependencies")');
  return report.dependencies.flatMap((dep) =>
    (dep.vulns ?? []).map((v) => ({ ids: [v.id, ...(v.aliases ?? [])], pkg: `${dep.name} ${dep.version}`, severity: 'vulnerable', title: `fix: ${v.fix_versions?.join(', ') || 'none yet'}` })),
  );
}

function allowlistFor(kind, allowlist) {
  const entries = allowlist[kind] ?? [];
  if (!Array.isArray(entries)) throw new Refused(`allowlist: "${kind}" must be a list`);
  for (const e of entries) {
    if (!e.id || !e.reason || !DATE.test(e.reviewBy ?? '')) {
      throw new Refused(`allowlist: every ${kind} entry needs "id", "reason" and "reviewBy" (YYYY-MM-DD): ${JSON.stringify(e)}`);
    }
  }
  return entries;
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' }, allowlist: { type: 'string' }, today: { type: 'string' } },
  });
  if (values.help) return console.log(USAGE), 0;
  const [kind, reportPath] = positionals;
  if (!['npm', 'pip'].includes(kind) || !reportPath || positionals.length > 2) throw new Refused('give the kind (npm or pip) and one report file', { cause: 'usage' });

  const today = values.today ?? new Date().toISOString().slice(0, 10);
  const entries = allowlistFor(kind, readJson(values.allowlist ?? '.github/audit-allowlist.json', 'allowlist'));
  const report = readJson(reportPath, 'report');

  let blocking = 0;
  for (const f of findings(kind, report)) {
    const entry = entries.find((e) => f.ids.includes(e.id));
    const label = `${f.ids[0]} ${f.pkg} (${f.severity}): ${f.title}`;
    if (entry && entry.reviewBy >= today) {
      console.log(`allowed ${f.ids[0]} ${f.pkg} until ${entry.reviewBy}: ${entry.reason}`);
    } else {
      blocking++;
      console.log(`FAIL ${label}${entry ? ` (allowlist entry expired on ${entry.reviewBy}: review it)` : ''}`);
    }
  }
  console.log(blocking ? `${kind}: ${blocking} blocking advisories` : `${kind}: no blocking advisories`);
  return blocking ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  // Our own refusals and parseArgs's option errors: one line, plus the usage for a wrong call. Anything else is a bug: let it throw.
  const usage = err.cause === 'usage' || err.code?.startsWith('ERR_PARSE_ARGS');
  if (!(err instanceof Refused) && !usage) throw err;
  console.error(`audit-check: ${err.message}${usage ? `\n\n${USAGE}` : ''}`);
  process.exitCode = 1;
}
