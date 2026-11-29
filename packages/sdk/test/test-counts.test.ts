import { describe, it, expect } from 'vitest';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { countsFromReport, describeCounts, applyCounts, maxWorkersArg, mergeReports, requireEveryPackage, reportsArg } = (await import(pathToFileURL(join(REPO_ROOT, 'scripts', 'test-counts.mjs')).href)) as {
  countsFromReport: (r: unknown) => { files: number; tests: number; skipped: number; failed: number; perPackage: Record<string, number> };
  describeCounts: (c: ReturnType<typeof countsFromReport>) => string;
  applyCounts: (text: string, line: string) => { text: string; spans: number };
  maxWorkersArg: (argv: string[]) => string[];
  mergeReports: (r: unknown[]) => { success: boolean; testResults: unknown[] };
  requireEveryPackage: (c: ReturnType<typeof countsFromReport>) => void;
  reportsArg: (argv: string[]) => string[] | undefined;
};

const report = {
  testResults: [
    { name: 'C:\\repo\\packages\\sdk\\test\\a.test.ts', assertionResults: [{ status: 'passed' }, { status: 'passed' }] },
    { name: '/repo/packages/cli/test/b.test.ts', assertionResults: [{ status: 'passed' }, { status: 'skipped' }, { status: 'failed' }] },
    { name: '/repo/packages/verify/test/c.test.ts', assertionResults: [{ status: 'passed' }] },
  ],
};

describe('test counts quoted in the docs are measured from vitest\'s report', () => {
  it('counts files, tests, skips and failures, per package, on either path style', () => {
    const c = countsFromReport(report);
    expect(c).toMatchObject({ files: 3, tests: 6, skipped: 1, failed: 1 });
    expect(c.perPackage).toEqual({ sdk: 2, cli: 3, mcp: 0, verify: 1 });
    expect(describeCounts(c)).toBe('6 tests in 3 files (sdk 2, cli 3, mcp 0, verify 1), 1 skipped');
  });

  it('rewrites every marked span and leaves the rest of the text alone', () => {
    const doc = 'a <!-- test-counts:start -->old<!-- test-counts:end --> b\n| x | <!-- test-counts:start -->older<!-- test-counts:end --> |';
    const { text, spans } = applyCounts(doc, 'NEW');
    expect(spans).toBe(2);
    expect(text).toBe('a <!-- test-counts:start -->NEW<!-- test-counts:end --> b\n| x | <!-- test-counts:start -->NEW<!-- test-counts:end --> |');
  });

  it('reports zero spans for a doc that has none, so a deleted marker cannot pass silently', () => {
    expect(applyCounts('no markers here', 'NEW').spans).toBe(0);
  });
});

describe('--max-workers', () => {
  it('passes a whole number >= 1 to vitest as --maxWorkers and adds nothing without the flag', () => {
    expect(maxWorkersArg(['node', 'test-counts.mjs', '--write'])).toEqual([]);
    expect(maxWorkersArg(['node', 'test-counts.mjs', '--write', '--max-workers', '6'])).toEqual(['--maxWorkers=6']);
  });
  it('refuses a missing, zero, negative, fractional or non-numeric value instead of ignoring it', () => {
    for (const bad of [[], ['0'], ['-2'], ['1.5'], ['six'], ['50%']]) {
      expect(() => maxWorkersArg(['node', 'test-counts.mjs', '--max-workers', ...bad])).toThrow(/--max-workers takes a whole number >= 1/);
    }
  });
});

describe('--reports: the counts of a suite CI ran in parts (one vitest JSON report per package or shard)', () => {
  const part = (success: boolean, ...files: Array<[string, string[]]>) => ({ success, testResults: files.map(([name, s]) => ({ name, assertionResults: s.map((status) => ({ status })) })) });

  it('merges disjoint reports into the counts one whole run reports', () => {
    const merged = mergeReports([
      part(true, ['/w/packages/sdk/test/a.test.ts', ['passed', 'passed']]),
      part(true, ['/w/packages/cli/test/b.test.ts', ['passed', 'skipped']], ['/w/packages/mcp/test/m.test.ts', ['passed']]),
      part(true, ['/w/packages/verify/test/c.test.ts', ['passed']]),
    ]);
    expect(merged.success).toBe(true);
    expect(describeCounts(countsFromReport(merged))).toBe('6 tests in 4 files (sdk 2, cli 2, mcp 1, verify 1), 1 skipped');
  });

  it('a red part makes the merged run red, so counts are never checked on a red suite', () => {
    expect(mergeReports([part(true, ['/w/packages/sdk/test/a.test.ts', ['passed']]), part(false, ['/w/packages/verify/test/c.test.ts', ['failed']])]).success).toBe(false);
  });

  it('refuses a file that two parts both ran (overlapping shards would count it twice), on either path style', () => {
    expect(() => mergeReports([part(true, ['/w/packages/verify/test/c.test.ts', ['passed']]), part(true, ['C:\\w\\packages\\verify\\test\\c.test.ts', ['passed']])])).toThrow(/packages\/verify\/test\/c\.test\.ts is in two reports/);
  });

  it('refuses what is not a vitest JSON report, and a merged run with a package missing (a part that never uploaded cannot pass)', () => {
    expect(() => mergeReports([{}])).toThrow(/not a vitest JSON report/);
    expect(() => mergeReports([part(true, ['/w/packages/sdk/test/a.test.ts', ['passed']]), { testResults: [] }])).toThrow(/not a vitest JSON report/);
    expect(() => requireEveryPackage(countsFromReport(part(true, ['/w/packages/sdk/test/a.test.ts', ['passed']])))).toThrow(/no tests from cli, mcp, verify/);
    expect(() => requireEveryPackage(countsFromReport(mergeReports([part(true, ['/w/packages/sdk/test/a.test.ts', ['passed']], ['/w/packages/cli/test/b.test.ts', ['passed']], ['/w/packages/mcp/test/m.test.ts', ['passed']], ['/w/packages/verify/test/c.test.ts', ['passed']])])))).not.toThrow();
  });

  it('reads the report files named after --reports and refuses the flag with none', () => {
    expect(reportsArg(['node', 'test-counts.mjs'])).toBeUndefined();
    expect(reportsArg(['node', 'test-counts.mjs', '--reports', 'a.json', 'b.json'])).toEqual(['a.json', 'b.json']);
    expect(reportsArg(['node', 'test-counts.mjs', '--reports', 'a.json', '--write'])).toEqual(['a.json']);
    expect(() => reportsArg(['node', 'test-counts.mjs', '--reports'])).toThrow(/--reports takes one or more vitest JSON report files/);
    expect(() => reportsArg(['node', 'test-counts.mjs', '--reports', '--write'])).toThrow(/--reports takes one or more vitest JSON report files/);
  });
});
