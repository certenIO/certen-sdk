/**
 * The attestors' release of 31 December 2026 (c8862907), which has `batch`, and the two real entries of payment 1757eece: the first names the release before
 * it (12a5e26f), the second this one. An entry is checked with the release that it names. Beside them the one real shared proof there is, of four payments
 * (bound to an EVM chain, so no Midnight entry can hold it): its proofs, and the opening of each payment.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyMidnightEntry } from '../src/index.js';
import { verifyRisc0, verifySp1 } from '../src/zk/groth16/index.js';
import { parseRelease } from '../src/mn/release.js';
import { facts, heldHeaders, isBatch, open, proofValues, rootOf } from '../src/mn/statement.js';
import { word } from '../src/mn/leaf.js';
import { fixture, unhex } from './helpers/mn-xvec.js';

const bytes = (path: string): Uint8Array => new Uint8Array(fixture(path));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const [OLD, NEW] = ['12a5e26f5de6598e16debbeeea8e0a841cb7af74671ce685811d9e22b1d41ca8', 'c88629070db17e1956a7ca6afbd270f7be65125f909fe9bed7e38f0c525451c5'];
const first = (n: string): Uint8Array => bytes(`first-midnight-payment/files/${n}`);
const second = (n: string): Uint8Array => bytes(`release-with-batch/files/${n}`);
const set = JSON.parse(fixture('release-with-batch/sets/d3e512ed8d64cfcd260e2c3a3ebe70985b3c69d79e43b0e8bce543ef3b95a171.json').toString('utf8')) as { entry: string; release: string; bundles: { sha256: string }[] };
const bundles = set.bundles.map((b) => first(b.sha256));
const releases = { [OLD]: first(OLD), [NEW]: second(NEW) };
const entries = { before: first('eb1a6607ad6fccc9dfbb3280a29836e7c32f006a0752c4aa9d125a8c2d0dd403'), after: second(set.entry) };
const ask = (entry: Uint8Array, file: string, sum: string): string[] => {
  const v = verifyMidnightEntry(entry, releases[file]!, { releaseSha256: unhex(sum), bundles });
  return [v.authorization.result, v.authorization.reason, v.execution.result, v.execution.reason];
};

describe('the real release with `batch`', () => {
  it('is held byte for byte: every file is named by its SHA-256', () => {
    for (const n of readdirSync(new URL('./fixtures/mn/release-with-batch/files/', import.meta.url))) expect(sha(second(n))).toBe(n);
    expect(set.release).toBe(NEW);
  });

  it('names the programs and rules of shared proofs apart from the others', () => {
    const r = parseRelease(second(NEW));
    const all = [r.intent.v4, r.intent.v5!, r.intent.batch!].flatMap((p) => [sha(p.a), sha(p.b)]);
    expect(new Set(all).size).toBe(6);
    expect([r.statement.rules, r.statement.batchRules]).toEqual([[131081n], [131081n]]);
    const before = parseRelease(first(OLD));
    expect([before.intent.v5, before.intent.batch, before.statement.batchRules]).toEqual([null, null, []]);
    expect(sha(r.recordId)).toBe(sha(before.recordId));
  });

  it('verifies the entry that names it, and the entry before it with the release before it', () => {
    expect(ask(entries.after, NEW, NEW)).toEqual(['verified', '', 'attested', '']);
    expect(ask(entries.before, OLD, OLD)).toEqual(['verified', '', 'attested', '']);
    const v = verifyMidnightEntry(entries.after, releases[NEW]!, { releaseSha256: unhex(NEW), bundles });
    expect(v.authorization).toMatchObject({ labels: ['headers:bundle'], unverifiable: ['kernel_state'], detail: '' });
    expect(v.execution).toMatchObject({ threshold: 3, power: 4 });
  });

  it('refuses either entry with the other release, and either file under the other sum', () => {
    expect(ask(entries.after, OLD, OLD)).toEqual(['refused', 'entry', 'refused', 'entry']);
    expect(ask(entries.before, NEW, NEW)).toEqual(['refused', 'entry', 'refused', 'entry']);
    for (const [file, sum] of [[OLD, NEW], [NEW, OLD]] as const) {
      for (const e of [entries.before, entries.after]) expect(ask(e, file, sum)).toEqual(['refused', 'release:sha256', 'refused', 'release:sha256']);
    }
  });
});

describe('the real shared proof of four payments', () => {
  const p = JSON.parse(fixture('batch-k4-proof.json').toString('utf8')) as Record<'publicValues' | 'proofA' | 'proofB' | 'programA' | 'programB', string>;
  const o = JSON.parse(fixture('batch-k4-opening.json').toString('utf8')) as { publicValues: string; sections: { section: string; payments: { leaf: string; path: { right: boolean; hash: string }[] }[] }[] };
  const [pv, a, b, idA, idB] = [p.publicValues, p.proofA, p.proofB, p.programA, p.programB].map(unhex) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const [{ section, payments }] = o.sections as [{ section: string; payments: { leaf: string; path: { right: boolean; hash: string }[] }[] }];
  const opening = (i: number): Uint8Array => {
    const { leaf, path } = payments[i]!;
    return unhex(o.publicValues + '01' + section + '00' + leaf + path.length.toString(16).padStart(2, '0') + path.map((s) => (s.right ? '01' : '00') + s.hash).join(''));
  };

  it('holds in both proof systems over its 96 bytes, and not over a changed one or under the programs of a single payment', () => {
    expect(pv.length).toBe(96);
    expect([verifySp1(idA, pv, a).holds, verifyRisc0(idB, pv, b).holds]).toEqual([true, true]);
    const other = pv.slice();
    other[95]! ^= 1;
    expect([verifySp1(idA, other, a).holds, verifyRisc0(idB, other, b).holds]).toEqual([false, false]);
    const single = parseRelease(second(NEW)).intent.v4;
    expect([verifySp1(single.a, pv, a).holds, verifyRisc0(single.b, pv, b).holds]).toEqual([false, false]);
  });

  it('is of an earlier build of the programs than the release names, so it does not hold under those', () => {
    const { batch } = parseRelease(second(NEW)).intent;
    expect([verifySp1(batch!.a, pv, a).holds, verifyRisc0(batch!.b, pv, b).holds]).toEqual([false, false]);
  });

  it('opens for each of its payments: the path leads to the root of the section, the proof is over the 96 bytes', () => {
    expect(payments.length).toBe(4);
    expect(o.publicValues).toBe(p.publicValues.slice(2));
    const seen = new Set<string>();
    for (let i = 0; i < payments.length; i++) {
      const x = opening(i);
      expect(isBatch(x)).toBe(true);
      const y = open(x)!;
      expect(sha(rootOf(y))).toBe(sha(word(y.section, 11)));
      expect(sha(y.sections)).toBe(Buffer.from(word(y.values, 2)).toString('hex'));
      expect(proofValues(x)).toEqual(pv);
      expect(facts(x)).toEqual({ txHash: word(y.leaf, 0), commitment: word(y.leaf, 2), accountId: word(y.leaf, 3) });
      expect(heldHeaders(x)).toEqual({ chain: word(y.section, 0), refs: [{ height: BigInt('0x' + Buffer.from(word(y.section, 2)).toString('hex')), hash: word(y.section, 3) }] });
      seen.add(sha(word(y.leaf, 0)));
      const bad = x.slice();
      bad[bad.length - 1]! ^= 1;
      expect(sha(rootOf(open(bad)!))).not.toBe(sha(word(y.section, 11)));
      expect(open(x.slice(0, -1))).toBeNull();
    }
    expect(seen.size).toBe(4);
  });
});
