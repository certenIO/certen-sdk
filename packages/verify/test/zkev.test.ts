// zkev/1 against its vectors, the recorded answers of the contract, and the SDK (OV-4, and the part of OV-5 that a leg that ran needs). Both proofs are
// checked for real, each pair once.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deriveKernelLeaf, kernelUrlProblem } from '../../sdk/src/kernel/wire.js';
import { casesHash } from './helpers/derivation-cases.js';
import { cases, indexes, URLS } from './helpers/zkev-cases.js';
import { fileVectors, once } from './helpers/zkev-files.js';

const read = (p: string): string => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { vectors, bytesOf } = fileVectors((p) => JSON.parse(read(p)));
const byName = new Map(vectors.map((v) => [v.name, v]));

describe('zkev/1', () => {
  let judged = 0;
  const later = new Set<string | null>();
  for (const c of cases(read, once)) {
    it(c.name, () => {
      const got = c.got();
      const v = byName.get(c.name);
      if (v && got === 'NotThisOutcome') { // such a file says itself that its leg did not run
        const f = JSON.parse(Buffer.from(bytesOf(v)).toString());
        expect((f.core ?? f).outcome.status).toBe('not_executed');
        later.add(v.expect.reason);
        return;
      }
      if (v) judged++;
      expect(got).toEqual(c.want);
    }, 60_000);
  }
  it('judges 484 of the 1,079 files, and leaves no name over that is given before the outcome', () => {
    const before = ['release_unknown', 'chain_not_in_release', 'intent_encoding', 'intent_mismatch', 'index_invalid', 'leg_mismatch', 'kernel_url', 'kernel_build', 'kernel_address', 'kernel_source',
      'parent_link', 'release_not_in_force', 'addition_unknown'];
    expect([judged, vectors.length, before.filter((x) => later.has(x))]).toEqual([484, 1079, []]);
  });
});

describe('the SDK says the same', () => {
  it('of 45 shared vectors and 1,000 random indexes, as the contract did', () => {
    const recorded = JSON.parse(read('tools/zkev/sources/derivation.json'));
    const all = indexes(read);
    expect([all.length, casesHash(all)]).toEqual([1045, recorded.casesSha256]); // the contract was asked these
    expect(all.map((c) => {
      const r = deriveKernelLeaf({ index: c.index, itemHashes: c.others, txHash: c.txHash, accountId: c.accountId, kernel: c.kernel, chainId: BigInt(c.chainId) });
      return r.ok ? { leaf: r.leaf, entryHash: r.entryHash } : null;
    })).toEqual(recorded.answers);
    expect(recorded.answers.filter(Boolean).length).toBe(572);
  });
  it('of every URL', () => {
    for (const [u, taken] of URLS) expect([u, kernelUrlProblem(u) === null]).toEqual([u, taken]);
  });
});
