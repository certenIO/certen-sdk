import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Every workflow must be valid YAML. A workflow GitHub cannot parse is not "a failing workflow": it silently disappears
 * (no Run workflow button, no run on a tag), which is how a staged-publish step named "(dry run: check only)" — a colon in a
 * plain scalar — took the release workflow away on main (RB7b).
 */
const dir = new URL('../../../.github/workflows/', import.meta.url);

describe('.github/workflows', () => {
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    it(`${f} is valid YAML with a name, triggers and jobs`, () => {
      const doc = parse(readFileSync(new URL(f, dir), 'utf8'), { strict: true }) as Record<string, unknown>;
      expect(typeof doc.name).toBe('string');
      expect(doc.on ?? doc.true).toBeTruthy(); // YAML 1.1 reads a bare `on` as true; either spelling is a trigger block
      expect(Object.keys(doc.jobs as object).length).toBeGreaterThan(0);
    });
  }

  it('the release workflow can be started by hand and by a package tag, and stages rather than publishes', () => {
    const doc = parse(readFileSync(new URL('release.yml', dir), 'utf8')) as any;
    const on = doc.on ?? doc.true;
    expect(on.workflow_dispatch.inputs.package.options).toEqual(['sdk', 'cli', 'mcp', 'verify']);
    expect(on.push.tags).toEqual(['sdk-v*.*.*', 'cli-v*.*.*', 'mcp-v*.*.*', 'verify-v*.*.*']);
    const runs = (doc.jobs.release.steps as { run?: string }[]).map((s) => s.run ?? '').join('\n');
    expect(runs).toMatch(/npm stage publish --provenance/);
    expect(runs).not.toMatch(/npm publish/);
  });

  it('ci runs every package whole: sdk, cli and mcp by name, verify in shards 1..N of N with no shard missing, and counts measured from all of their reports', () => {
    const doc = parse(readFileSync(new URL('ci.yml', dir), 'utf8')) as any;
    const runsOf = (job: string): string[] => (doc.jobs[job].steps as { run?: string }[]).map((s) => s.run ?? '').filter(Boolean);
    for (const p of ['sdk', 'cli', 'mcp']) {
      expect(runsOf('test').filter((r) => r.startsWith(`npm test --workspace packages/${p} `) && r.includes(`--outputFile.json=$GITHUB_WORKSPACE/reports/${p}.json`))).toHaveLength(1);
    }
    expect(doc.jobs.test.strategy.matrix.node).toEqual(doc.jobs.verify.strategy.matrix.node);
    const verify = runsOf('verify').filter((r) => r.startsWith('npm test --workspace packages/verify '));
    expect(verify).toHaveLength(1);
    const total = Number(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+) /.exec(verify[0]!)?.[1]);
    expect(total).toBeGreaterThan(1);
    expect(doc.jobs.verify.strategy.matrix.shard).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(verify[0]).toContain('--outputFile.json=$GITHUB_WORKSPACE/reports/verify-${{ matrix.shard }}.json');
    expect(doc.jobs.counts.needs).toEqual(['test', 'verify']);
    expect(runsOf('counts')).toContain('node scripts/test-counts.mjs --reports reports/*.json');
    const uploads = (job: string) => (doc.jobs[job].steps as { uses?: string; if?: string; with?: { name?: string; path?: string } }[]).filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(uploads('test').map((s) => [s.if, s.with?.path])).toEqual([["matrix.node == '24'", 'reports/']]);
    expect(uploads('verify').map((s) => [s.if, s.with?.name, s.with?.path])).toEqual([["matrix.node == '24'", 'test-reports-verify-${{ matrix.shard }}', 'reports/']]);
  });
});
