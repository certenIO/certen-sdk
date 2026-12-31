/** Midnight entries that rest on a shared proof, and releases with `batch`: Go and TypeScript answer the same, name by name. */
import { describe, expect, it } from 'vitest';
import { blob, comparable, goAnswer, runVector, unhex, XVEC_BATCH } from './helpers/mn-xvec.js';
import { parseRelease } from '../src/mn/release.js';
import { MIDNIGHT_ENTRY_REFUSALS, SHARED_PROOF_NOT_JUDGED, verifyEntryWithChecker } from '../src/mn/verify.js';

const V = XVEC_BATCH.vectors;
const named = (name: string) => V.find((v) => v.name === name)!;

describe('Midnight entries that rest on a shared proof', () => {
  it('has every refusal of a shared proof, and shared proofs accepted', () => {
    const answers = new Set(V.map((v) => v.authorization.reason));
    expect(['statement:1', 'statement:2', 'statement:3', 'statement:4', 'statement:5', 'statement:7', 'statement:9', 'binding', 'header_unknown', 'header_fork', 'headers:refs', 'proof', 'request:proof_length', 'commitment', 'leaf_mismatch', 'release:parse'].filter((r) => !answers.has(r))).toEqual([]);
    expect([...answers].filter((r) => r !== '' && !MIDNIGHT_ENTRY_REFUSALS.includes(r))).toEqual([]);
    expect(V.filter((v) => v.authorization.result === 'verified').length).toBe(18);
    expect(V.filter((v) => v.authorization.result === 'unverifiable').map((v) => v.name)).toEqual(['no bundle given, and it begins at a header of one']);
    expect(V.length).toBe(136);
  });
  V.forEach((v) => it(`${v.name}: ${v.authorization.result} ${v.authorization.reason}`, () => expect(comparable(runVector(v))).toEqual(goAnswer(v))));
});

describe('a shared proof', () => {
  it('is checked over its 96 bytes, with the programs of shared proofs', () => {
    for (const [name, kind] of [['one payment', 'batch'], ['the sixth section of eight, six steps', 'batch'], ['version 5 beside it', 'v5'], ['version 4 beside it', 'v4']] as const) {
      const v = named(name);
      const asked: [Uint8Array, Uint8Array, number][] = [];
      verifyEntryWithChecker(blob(v.entry), blob(v.release), { releaseSha256: unhex(v.releaseSha256), bundles: v.bundles.map(blob) }, { checkPair: (a, b, pv) => { asked.push([a, b, pv.length]); return null; } });
      const { intent } = parseRelease(blob(v.release));
      expect(asked.at(-1)).toEqual([intent[kind]!.a, intent[kind]!.b, { batch: 96, v5: 544, v4: 608 }[kind]]);
    }
  });
  it('says in its detail what only the attestors judged, and a single payment says nothing', () => {
    for (const v of V.filter((x) => x.authorization.result === 'verified')) {
      expect([v.name, runVector(v).authorization.detail]).toEqual([v.name, / beside it$|an entry of version 5$/.test(v.name) ? '' : SHARED_PROOF_NOT_JUDGED]);
    }
  });
});
