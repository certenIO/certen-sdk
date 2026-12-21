/**
 * The quick set (`npm run test:quick`) keeps, of every Go-written sweep it cuts, every pair of kind of change and verdict and every pair of verdict and
 * state or code that the whole corpus has: what it leaves to the full suite are repetitions only. Checked here in the full suite, on every corpus it cuts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { kindOf, pairsOf, sampleOf } from './helpers/quick.js';

const at = (p: string): URL => new URL(`./fixtures/${p}`, import.meta.url);
const load = (p: string): { op: string; expect: { v: string; code?: string; state?: { code: string } } }[] => {
  const raw = readFileSync(at(p));
  const doc = JSON.parse((p.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
  return doc.cases ?? doc.mutations;
};
const corpora = [
  ...readdirSync(at('s3/go-written/')).filter((f) => /^bytes-cases.*\.json\.gz$/.test(f)).map((f) => `s3/go-written/${f}`),
  's3/go-written/mutations.json',
  's3-f5-go/certify1-mutations.json.gz',
];

describe('the quick set', () => {
  it('cuts all the corpora that the sweeps read', () => expect(corpora.length).toBe(36));

  it('takes the kind of a change from its first operation, without the path and the bytes or number it writes', () => {
    expect(kindOf('objsweep object epilogue-0201aa')).toBe('objsweep object epilogue');
    expect(kindOf('sweep-u64-18446744073709551615@evidence/certify/0/anchor')).toBe('sweep-u64');
    expect(kindOf('keydelete@evidence/certify/0/signatures/1/timestamp + hexflip@pin')).toBe('keydelete');
    expect(kindOf('dupdiff dup-number-2-after')).toBe('dupdiff dup-number-2-after');
    expect(kindOf('hexodd@evidence/receipt/entries/1/hash')).toBe('hexodd');
  });

  for (const c of corpora) {
    it(`keeps every pair of ${c}`, () => {
      const all = load(c);
      const kept = sampleOf(all);
      const pairs = (xs: typeof all): string[] => [...new Set(xs.flatMap(pairsOf))].sort();
      expect(pairs(kept)).toEqual(pairs(all));
      // and against a key that knows nothing of kindOf: every operation word with every verdict
      const words = (xs: typeof all): string[] => [...new Set(xs.map((x) => `${x.op.split(/[@ -]/)[0]} ${x.expect.v}`))].sort();
      expect(words(kept)).toEqual(words(all));
      expect(kept.length).toBeLessThanOrEqual(all.length);
    }, 1_800_000);
  }
});
