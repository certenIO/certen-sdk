#!/usr/bin/env node
/**
 * The test counts quoted in README.md and AGENTS.md are measured, not typed.
 *
 *   node scripts/test-counts.mjs           # run the suite once, fail if a quoted count is out of date
 *   node scripts/test-counts.mjs --write   # run the suite once and rewrite the quoted counts
 *   node scripts/test-counts.mjs --write --max-workers 6   # the same, with at most 6 vitest workers (the suite still runs whole and must be green)
 *   node scripts/test-counts.mjs --reports r/*.json   # measure the vitest JSON reports of a suite CI ran in parts (every package, verify in shards) instead of running it again
 *
 * Prose cannot notice that the code moved: the README said "SDK 119, CLI 55, MCP 37" while the suite held 870 tests. Each quoted span sits
 * between <!-- test-counts:start --> and <!-- test-counts:end --> and is replaced with the line this script derives from vitest's own
 * JSON report. A skipped test shows in the line, so a suite that quietly stops running part of itself cannot hide in it.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = ['README.md', 'AGENTS.md'];
const START = '<!-- test-counts:start -->';
const END = '<!-- test-counts:end -->';
const PACKAGES = ['sdk', 'cli', 'mcp', 'verify'];

/** vitest --reporter=json output -> { files, tests, skipped, failed, perPackage }. */
export function countsFromReport(report) {
  const perPackage = Object.fromEntries(PACKAGES.map((p) => [p, 0]));
  let files = 0, tests = 0, skipped = 0, failed = 0;
  for (const file of report.testResults ?? []) {
    files++;
    const m = /[\\/]packages[\\/]([^\\/]+)[\\/]/.exec(file.name);
    for (const t of file.assertionResults ?? []) {
      tests++;
      if (m && m[1] in perPackage) perPackage[m[1]]++;
      if (t.status === 'skipped' || t.status === 'pending' || t.status === 'todo') skipped++;
      if (t.status === 'failed') failed++;
    }
  }
  return { files, tests, skipped, failed, perPackage };
}

export const describeCounts = (c) =>
  `${c.tests} tests in ${c.files} files (${PACKAGES.map((p) => `${p} ${c.perPackage[p]}`).join(', ')}), ${c.skipped} skipped`;

/** Replace every marked span in `text`; returns the new text and how many spans were found. */
export function applyCounts(text, line) {
  let spans = 0;
  const out = text.replace(new RegExp(`${START}[\\s\\S]*?${END}`, 'g'), () => { spans++; return `${START}${line}${END}`; });
  return { text: out, spans };
}

/**
 * `--max-workers N` (a whole number >= 1): run the WHOLE suite with at most N vitest workers. The counts are counts of tests, not timings, and the
 * suite must still be green; this only lets a machine whose cores outnumber what its CLI tests can sustain (each spawns Node processes) measure
 * without the per-test timeout firing under its own parallelism. Anything else after the flag is refused, never ignored.
 */
export function maxWorkersArg(argv) {
  const i = argv.indexOf('--max-workers');
  if (i < 0) return [];
  const v = argv[i + 1];
  if (!/^[1-9][0-9]*$/.test(String(v ?? ''))) throw new Error(`--max-workers takes a whole number >= 1, got ${v ?? 'nothing'}`);
  return [`--maxWorkers=${v}`];
}

/** A test file's path from `packages/` on, with forward slashes: the same file on any runner or path style. */
const fileKey = (name) => {
  const s = String(name).replace(/\\/g, '/');
  const i = s.lastIndexOf('/packages/');
  return i >= 0 ? s.slice(i + 1) : s;
};

/**
 * Several vitest JSON reports of disjoint parts of ONE suite (CI runs each package, and the verify package in shards, as its own job) -> one report
 * whose counts are those a single whole run reports. A file present in two reports is refused (overlapping parts would count it twice); anything that
 * is not a vitest JSON report is refused; the merged run is green only when every part was.
 */
export function mergeReports(reports) {
  const seen = new Set();
  const testResults = [];
  let success = true;
  for (const r of reports) {
    if (r === null || typeof r !== 'object' || !Array.isArray(r.testResults) || typeof r.success !== 'boolean') {
      throw new Error('test-counts: a report given to --reports is not a vitest JSON report (no testResults list and success flag)');
    }
    if (!r.success) success = false;
    for (const f of r.testResults) {
      const key = fileKey(f.name);
      if (seen.has(key)) throw new Error(`test-counts: ${key} is in two reports; the parts of the suite overlap`);
      seen.add(key);
      testResults.push(f);
    }
  }
  return { success, testResults };
}

/** A suite measured from parts must hold tests of every package: a part that never ran or never uploaded is refused, never read as zero. */
export function requireEveryPackage(counts) {
  const missing = PACKAGES.filter((p) => !(counts.perPackage[p] > 0));
  if (missing.length > 0) throw new Error(`test-counts: the reports hold no tests from ${missing.join(', ')}`);
}

/** `--reports <file> [<file> ...]`: the vitest JSON reports to measure instead of running the suite (undefined: run it). */
export function reportsArg(argv) {
  const i = argv.indexOf('--reports');
  if (i < 0) return undefined;
  const files = [];
  for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) files.push(argv[j]);
  if (files.length === 0) throw new Error('--reports takes one or more vitest JSON report files');
  return files;
}

function runSuite(extra = []) {
  const vitest = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitest)) throw new Error(`cannot find vitest at ${vitest} — run npm ci at the repo root`);
  const dir = mkdtempSync(join(tmpdir(), 'test-counts-'));
  const outFile = join(dir, 'report.json');
  try {
    const res = spawnSync(process.execPath, [vitest, 'run', ...extra, '--reporter=default', '--reporter=json', `--outputFile.json=${outFile}`], { cwd: ROOT, stdio: 'inherit' });
    if (!existsSync(outFile)) throw new Error('vitest wrote no JSON report');
    return { status: res.status ?? 1, report: JSON.parse(readFileSync(outFile, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes('--write');
  const files = reportsArg(process.argv);
  let status;
  let report;
  if (files) {
    report = mergeReports(files.map((f) => JSON.parse(readFileSync(f, 'utf8'))));
    status = report.success ? 0 : 1;
    console.log(`test-counts: measured from ${files.length} vitest reports`);
  } else {
    ({ status, report } = runSuite(maxWorkersArg(process.argv)));
  }
  const counts = countsFromReport(report);
  if (files) requireEveryPackage(counts);
  if (status !== 0 || counts.failed > 0) {
    console.error(`test-counts: the suite failed (exit ${status}, ${counts.failed} failing); counts are not checked on a red suite`);
    process.exit(status || 1);
  }
  const line = describeCounts(counts);
  let stale = 0;
  for (const doc of DOCS) {
    const file = join(ROOT, doc);
    const before = readFileSync(file, 'utf8');
    const { text, spans } = applyCounts(before, line);
    if (spans === 0) { console.error(`test-counts: ${doc} has no ${START} span`); stale++; continue; }
    if (text === before) { console.log(`  ok      ${doc}`); continue; }
    if (write) { writeFileSync(file, text); console.log(`  updated ${doc}`); }
    else { console.error(`  STALE   ${doc} — measured: ${line}`); stale++; }
  }
  if (stale > 0) {
    // On GitHub the measured line also stands beside the failed job, where it can be read without its log.
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Measured test counts::${line}`);
    console.error('\ntest-counts: quoted counts are out of date. Run `npm run test:counts:write` and commit the result.');
    process.exit(1);
  }
  console.log(`test-counts: ${line}`);
}
