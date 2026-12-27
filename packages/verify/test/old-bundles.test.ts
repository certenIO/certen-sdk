/**
 * Every evidence file of before the kernels that this repository holds, judged by this package as certen-verify does it. Found by looking, so a new one is not
 * forgotten. What its corpus says of it has to come out: `verified` is never refused, and `refused` always is.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { judgeOld } from '../src/bin/old.js';
import { PORTABLE_FORMAT, verifyPortable } from '../src/proof-v2/verify.js';
import { judgeDocument } from './helpers/s3.js';

const packages = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const open = (path: string): any => {
  try {
    const raw = readFileSync(path);
    return JSON.parse((path.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
  } catch {
    return undefined; // not there, or broken on purpose
  }
};
const isOld = (d: any): boolean => d?.format === PORTABLE_FORMAT || typeof (d?.bundle ?? d)?.proof_components === 'object';

const files = ['verify', 'sdk', 'cli', 'mcp'].flatMap((p) => {
  const folder = join(packages, p, 'test');
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => /\.json(\.gz)?$/.test(f)).map((f) => join(folder, f));
}).filter((f) => isOld(open(f)));
const wanted = new Map<string, string>();
/** the state a corpus names for a refused file */
const wantState = new Map<string, string>();
for (const f of files) {
  const manifest = open(join(dirname(f), 'manifest.json')) as { cases?: { file?: string; expect: string; state?: string }[] } | undefined;
  for (const c of manifest?.cases ?? []) {
    if (!c.file) continue;
    wanted.set(join(dirname(f), c.file), c.expect);
    if (c.state) wantState.set(join(dirname(f), c.file), c.state);
  }
}

/** The files that no corpus speaks of, by what they are. Their own tests say more (layers.test.ts, rb9-f6-duplicate-blacklist.test.ts, the finality tests, the SDK's). */
const OTHERS: [RegExp, string][] = [
  [/proofv2\/(valid|network-update)\.json\.gz$/, 'verified'], // real: the conformance document of evidence 2.0, and one with a change of the network
  [/live21-base-sepolia\/portable\.json\.gz$/, 'verified'], // real: from the gateway
  [/go-written\/real-bvn1-billing-receipts/, 'refused'], // real, but from before the rule that the first item needs a link
  [/doc_report1\/docs\//, 'refused'], // a finality section without the rest of a document
  [/proofv2\/manifest\.json$/, 'refused'], // the list of a corpus, which has the same `format`
  [/cli\/test\/fixtures\/screen\/oldA/, 'refused'], // a real one with an account name that writes on the screen
  [/live21-base-sepolia\/bundle|sdk\/test\/fixtures\/|cli\/test\/fixtures\/screen\/mnC1/, 'no document'], // bundles without their document
];

describe('the files of before the kernels', () => {
  const count: Record<string, number> = {};
  for (const f of files) {
    const name = relative(packages, f).replaceAll('\\', '/');
    it(name, async () => {
      const want = wanted.get(f) ?? OTHERS.find(([r]) => r.test(name))?.[1];
      const { exit, lines } = await judgeOld(open(f));
      const row = `${want}: ${exit}`;
      count[row] = (count[row] ?? 0) + 1;
      // a state that the walk throws (a signature, a role, a fold that does not hold) is a refusal, as in Go and in the walk of 2.1: exit 1, and the state by name.
      // NOT ESTABLISHED (2) is left to what the walk only reports (a page chain not captured, a set of validators asserted); a document that verifies is never refused
      const right = { verified: exit === 2 && !lines.some((l) => /^\w+: failed/.test(l)), refused: exit === 1, 'no document': exit === 2 }[want!];
      const state = (wantState.get(f) ?? '').replace(/\{.*$/, '');
      if (state) expect(lines.join('\n'), `${name} names ${state}`).toContain(state);
      const doc = open(f);
      // the walk that the layers are read from: it goes through the whole document and finds nothing wrong
      if (want === 'verified') expect(doc.evidence.version === '2.1' ? judgeDocument(doc).verdict : verifyPortable(doc).certifiedRoot.length).toBe(doc.evidence.version === '2.1' ? 'verified' : 64);
      expect(right, `${want}, but ${exit}: ${lines.join('; ')}`).toBe(true);
    }, 120_000);
  }
  it('with its execution, the real one from the gateway verifies whole', async () => {
    const live = join(packages, 'verify/test/fixtures/live21-base-sepolia');
    expect((await judgeOld({ ...open(join(live, 'bundle.json')), proof_v2: open(join(live, 'portable.json.gz')) })).exit).toBe(0);
  }, 120_000);
  it('the count', () => expect([files.length, count]).toEqual([300, { 'verified: 2': 59, 'refused: 1': 237, 'no document: 2': 4 }]));
});
