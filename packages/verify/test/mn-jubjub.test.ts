/**
 * JubJub, Poseidon and the Schnorr check against Midnight's own runtime: test/fixtures/mn/mnjubjub-vectors.json is the vector file of
 * independant_validator pkg/crypto/mnjubjub/testdata (made with @midnight-ntwrk/compact-runtime 0.21.0), copied unchanged.
 */
import { describe, expect, it } from 'vitest';
import { challenge, degradeToTransient, GENERATOR, inSubgroup, mul, ORDER, FIELD, poseidon, verifySchnorr, type Point } from '../src/mn/jubjub.js';
import { fixture } from './helpers/mn-xvec.js';

const V = JSON.parse(fixture('mnjubjub-vectors.json').toString('utf8')) as {
  fieldModulus: string;
  scalarModulus: string;
  generator: { x: string; y: string };
  poseidon: { input: string[]; output: string }[];
  genMul: { k: string; p: { x: string; y: string } }[];
  pointMul: { base: { x: string; y: string }; k: string; p: { x: string; y: string } }[];
  schnorr: Record<string, unknown>[];
  degrade: { digest: string; field: string }[];
};
const h = (s: string): bigint => BigInt('0x' + s);
const pt = (p: { x: string; y: string }): Point => ({ x: h(p.x), y: h(p.y) });

describe("Midnight's JubJub and Poseidon", () => {
  it('has the field, the subgroup order and the generator of the runtime', () => {
    expect([FIELD, ORDER, GENERATOR.x, GENERATOR.y]).toEqual([h(V.fieldModulus), h(V.scalarModulus), h(V.generator.x), h(V.generator.y)]);
    expect(inSubgroup(GENERATOR)).toBe(true);
  });
  it(`hashes the ${V.poseidon.length} Poseidon inputs as transientHash does`, () => {
    for (const c of V.poseidon) expect(poseidon(c.input.map(h)).toString(16)).toBe(h(c.output).toString(16));
  });
  it('multiplies the generator and other points as ecMulGenerator and ecMul do', () => {
    for (const c of V.genMul) expect(mul(GENERATOR, h(c.k))).toEqual(pt(c.p));
    for (const c of V.pointMul) expect(mul(pt(c.base), h(c.k))).toEqual(pt(c.p));
  });
  it('degrades a digest as degradeToTransient does', () => {
    for (const c of V.degrade) expect(degradeToTransient(new Uint8Array(Buffer.from(c.digest, 'hex')))).toBe(h(c.field));
  });
  it('verifies the runtime signatures, gives their challenges, and refuses each with its response or message changed', () => {
    let valid = 0;
    let invalid = 0;
    for (const c of V.schnorr) {
      const pk = pt(c.pk as { x: string; y: string });
      const msg = (c.msg as string[]).map(h);
      const s = { announcement: pt(c.announcement as { x: string; y: string }), response: h(c.response as string) };
      expect(verifySchnorr(pk, msg, s)).toBe(c.valid);
      if (typeof c.challenge === 'string') expect(challenge(s.announcement, pk, msg)).toBe(h(c.challenge));
      if (c.valid === true) {
        valid++;
        expect(verifySchnorr(pk, msg, { ...s, response: (s.response + 1n) % ORDER })).toBe(false);
        if (msg.length > 0) expect(verifySchnorr(pk, [...msg.slice(0, -1), (msg[msg.length - 1]! + 1n) % FIELD], s)).toBe(false);
      } else invalid++;
    }
    expect([valid > 0, invalid > 0]).toEqual([true, true]);
  });
});
