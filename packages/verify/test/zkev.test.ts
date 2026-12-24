// zkev/1 against its vectors, the recorded answers of the contract, and the SDK (OV-4 and OV-5). Both proofs are
// checked for real, each pair once.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deriveKernelLeaf, kernelUrlProblem } from '../../sdk/src/kernel/wire.js';
import { casesHash } from './helpers/derivation-cases.js';
import { cases, indexes, URLS } from './helpers/zkev-cases.js';
import { once } from './helpers/zkev-files.js';

const read = (p: string): string => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('zkev/1', () => {
  const all = cases(read, once);
  for (const c of all) it(c.name, () => expect(c.got()).toEqual(c.want), 60_000);
  it('has every vector of the specification', () => {
    const names = new Set(all.map((c) => c.name));
    const of = (f: string): string[] => JSON.parse(read(`test/fixtures/zk/${f}-vectors.json`)).map((v: { name: string }) => v.name);
    expect([of('core'), of('step'), of('ends')].map((x) => [x.length, x.filter((n) => !names.has(n))])).toEqual([[1079, []], [89, []], [60, []]]);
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
