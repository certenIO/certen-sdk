// The cases of src/zk/groth16: every one is a name, what the code says, and what it has to say. test/zk-groth16.test.ts runs them on the sources;
// tools/zk-groth16/ runs the same ones on compiled and on altered code, for coverage and for mutation testing. So this file imports no test library.
import { createHash } from 'node:crypto';
import type * as Api from '../../src/zk/groth16/index.js';

export interface Case { name: string; got: () => unknown; want: unknown }
/** What a case needs from disk: JSON files below packages/verify. */
export type Load = (path: string) => any;
type Values = readonly [string, string, string, string, string]; // program A, program B, public values, proof A, proof B

const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
const hex = (b: Uint8Array): string => '0x' + Buffer.from(b).toString('hex');
const big = (b: Uint8Array): bigint => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
const word = (n: bigint): Uint8Array => bytes('0x' + n.toString(16).padStart(64, '0'));
const join = (...b: Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(b));
const flip = (b: Uint8Array, at: number, bit = 1): Uint8Array => { const c = Uint8Array.from(b); c[at]! ^= bit; return c; };
const put = (b: Uint8Array, at: number, v: Uint8Array): Uint8Array => { const c = Uint8Array.from(b); c.set(v, at); return c; };
const sha = (b: Uint8Array): Uint8Array => Uint8Array.from(createHash('sha256').update(b).digest());

const FIX = 'test/fixtures/zk/';
/** The order in which a proof is judged, by the byte that is wrong (spec/public-inputs.md 2 and 3). */
const nameA = (at: number): string => (at < 4 ? 'selector' : at < 36 ? 'exit_code' : at < 68 ? 'vk_root' : 'groth16_a');
const nameB = (at: number): string => (at < 4 ? 'selector' : 'groth16_b');

export function cases(code: typeof Api, load: Load): Case[] {
  const out: Case[] = [];
  /** what the code says, as one word: the cases ask nothing but { holds: true } for a proof that holds */
  const inOneWord = (r: Api.Held<string>): string | null => (r.holds === true && Object.keys(r).length === 1 ? null : r.holds === false ? r.reason : 'neither');
  const api = { ...code, verifySp1: (...a: Parameters<typeof Api.verifySp1>) => inOneWord(code.verifySp1(...a)), verifyRisc0: (...a: Parameters<typeof Api.verifyRisc0>) => inOneWord(code.verifyRisc0(...a)),
    verifyBothStacks: (...a: Parameters<typeof Api.verifyBothStacks>) => inOneWord(code.verifyBothStacks(...a)) };
  const is = (name: string, got: () => unknown, want: unknown): void => { out.push({ name, got, want }); };
  const refuses = (name: string, f: () => unknown): void => is(name, () => { try { f(); return 'an answer'; } catch (e) { return (e as Error).constructor.name; } }, 'RangeError');
  const { P, R } = api;
  const pairs: any[] = load(FIX + 'pair-vectors.json');
  const manifest = new Map<string, any>(load(FIX + 'MANIFEST.json').vectors.map((v: any) => [v.name, v]));
  const some = (h: string | null): Uint8Array | null => (h === null ? null : bytes(h));

  // ---- the pins, against the second reading of the same sources (tools/zkev/extract_keys.py)
  const keys = load('tools/zkev/keys.json');
  const positive = (k: typeof api.SP1_KEY | typeof api.RISC0_KEY, n: 'beta' | 'gamma' | 'delta'): string[] =>
    k[n].map((v, i) => String(k.negated && i > 1 ? (P - v) % P : v));
  for (const [name, key, want] of [['sp1', api.SP1_KEY, keys.sp1], ['risc0', api.RISC0_KEY, keys.risc0]] as const) {
    for (const n of ['beta', 'gamma', 'delta'] as const) is(`pin ${name} ${n}`, () => positive(key, n), want[n]);
    is(`pin ${name} alpha`, () => key.alpha.map(String), want.alpha);
    is(`pin ${name} ic`, () => key.ic.map(String), want.ic.flat());
  }
  is('pin sources', () => api.SOURCES, keys.sources);
  is('pin hashes', () => [api.SP1_VERIFIER_HASH, word(api.SP1_VK_ROOT), api.RISC0_CONTROL_ROOT, api.RISC0_BN254_CONTROL_ID, api.RISC0_POST_STATE].map((x) => (typeof x === 'string' ? x : hex(x))),
    [keys.sp1.verifierHash, keys.sp1.vkRoot, keys.risc0.controlRoot, keys.risc0.bn254ControlId, keys.risc0.postState].map((x: string) => '0x' + x));
  is('both stacks share gamma', () => positive(api.SP1_KEY, 'gamma'), api.RISC0_KEY.gamma.map(String));
  is('the selector of stack B follows from its parameters', () => hex(api.RISC0_SELECTOR), '0xe71e6620');

  // ---- every pair of real and damaged proofs, with the order of the names, and against what the contracts said of each stack
  for (const p of pairs) {
    const a = { program: some(p.programA), publicValues: bytes(p.publicValuesA), proof: some(p.proofA) };
    const b = { program: some(p.programB), publicValues: bytes(p.publicValuesB), proof: some(p.proofB) };
    is(p.name, () => api.verifyBothStacks(a, b, p.programs.map(([x, y]: string[]) => [bytes(x!), bytes(y!)])), p.expect.reason);
    const said = manifest.get(p.name).oracles.solidity;
    // the contracts read past nothing: bytes after the proof are ignored there, and refused here (public-inputs.md 4)
    if (said.a !== null) is(p.name + ' stack A as the contract', () => api.verifySp1(a.program!, a.publicValues, a.proof!.subarray(0, 356)) === null, said.a === 'accept');
    if (said.b !== null) is(p.name + ' stack B as the contract', () => api.verifyRisc0(b.program!, b.publicValues, b.proof!.subarray(0, 260)) === null, said.b === 'accept');
  }

  // ---- every step proof of the step vectors that are verified
  const real = new Map<string, Values>();
  const take = (s: any): void => { if (s.kind === 'direct') real.set([s.programA, s.programB, s.publicValues, s.proofA, s.proofB].join(), [s.programA, s.programB, s.publicValues, s.proofA, s.proofB]); };
  for (const v of load(FIX + 'step-vectors.json').filter((x: any) => x.expect.verdict === 'verified')) {
    for (const s of Object.values<string>(v.segments)) JSON.parse(Buffer.from(bytes(s)).toString()).steps.forEach(take);
    for (const p of [...v.steps.backfills, v.steps.updates]) p.rest.forEach(take);
    for (const h of v.hops) h.steps.forEach(take);
  }
  is('real step proofs', () => real.size > 10, true);
  let n = 0;
  for (const [a, b, values, proofA, proofB] of real.values()) {
    is(`step proof ${++n}`, () => [api.verifySp1(bytes(a), bytes(values), bytes(proofA)), api.verifyRisc0(bytes(b), bytes(values), bytes(proofB))], [null, null]);
  }

  // ---- V3: one bit in every byte of both proofs and program ids, and in every word of the public values
  const good = pairs.find((p) => p.expect.reason === null);
  const [A, B, V, PA, PB] = [good.programA, good.programB, good.publicValuesA, good.proofA, good.proofB].map(bytes) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  for (let i = 0; i < PA.length; i++) is(`bit in byte ${i} of proof A`, () => api.verifySp1(A, V, flip(PA, i, 1 << i % 8)), nameA(i));
  for (let i = 0; i < PB.length; i++) is(`bit in byte ${i} of proof B`, () => api.verifyRisc0(B, V, flip(PB, i, 1 << i % 8)), nameB(i));
  for (let i = 0; i < 32; i++) {
    is(`bit in byte ${i} of program A`, () => api.verifySp1(flip(A, i, 1 << i % 8), V, PA), 'groth16_a');
    is(`bit in byte ${i} of program B`, () => api.verifyRisc0(flip(B, i, 1 << i % 8), V, PB), 'groth16_b');
  }
  for (let i = 0; i < V.length; i += 32) is(`bit in word ${i / 32} of the values`, () => [api.verifySp1(A, flip(V, i + 31), PA), api.verifyRisc0(B, flip(V, i + 31), PB)], ['groth16_a', 'groth16_b']);
  for (const cut of [0, 3, 4, 100, 228, 355]) is(`proof A cut to ${cut}`, () => api.verifySp1(A, V, PA.subarray(0, cut)), 'proof_length');
  for (const cut of [0, 3, 4, 259]) is(`proof B cut to ${cut}`, () => api.verifyRisc0(B, V, PB.subarray(0, cut)), 'proof_length');
  for (const more of [1, 32]) is(`proofs with ${more} more bytes`, () => [api.verifySp1(A, V, join(PA, new Uint8Array(more))), api.verifyRisc0(B, V, join(PB, new Uint8Array(more)))], ['trailing_bytes', 'trailing_bytes']);
  is('the stacks swapped', () => [api.verifySp1(A, V, PB), api.verifyRisc0(B, V, PA)], ['proof_length', 'trailing_bytes']);
  // the two strings of public values are compared whole, length too (review of OV-3, F1)
  const both = (va: Uint8Array, vb: Uint8Array, pa = A): unknown => api.verifyBothStacks({ program: pa, publicValues: va, proof: PA }, { program: B, publicValues: vb, proof: PB }, [[pa, B]]);
  for (const n of [0, V.length - 32, V.length - 1]) {
    is(`stack A with the first ${n} bytes of the values`, () => both(V.subarray(0, n), V), 'public_values_mismatch_between_stacks');
    is(`stack B with the first ${n} bytes of the values`, () => both(V, V.subarray(0, n)), 'public_values_mismatch_between_stacks');
  }
  refuses('a program id of 31 bytes that the list holds too', () => both(V, V, A.subarray(1)));
  for (const [name, a, b] of [['program A', { program: null }, {}], ['proof A', { proof: null }, {}], ['program B', {}, { program: null }], ['proof B', {}, { proof: null }]] as const) {
    is(`${name} missing alone`, () => api.verifyBothStacks({ program: A, publicValues: V, proof: PA, ...a }, { program: B, publicValues: V, proof: PB, ...b }, [[A, B]]), 'stack_missing');
  }
  for (const [name, at] of [['A', 0], ['B', 64], ['C', 192]] as const) {
    const none = new Uint8Array(name === 'B' ? 128 : 64);
    is(`${name} at infinity alone`, () => [api.verifySp1(A, V, put(PA, 100 + at, none)), api.verifyRisc0(B, V, put(PB, 4 + at, none))], ['groth16_a', 'groth16_b']);
  }
  refuses('a program id of 31 bytes, A', () => api.verifySp1(A.subarray(1), V, PA));
  refuses('a program id of 33 bytes, B', () => api.verifyRisc0(join(B, new Uint8Array(1)), V, PB));

  // ---- the other encodings of a true point, and of a true input
  for (const i of [100, 132, 292, 324]) is(`word at ${i} of proof A plus P`, () => api.verifySp1(A, V, put(PA, i, word(big(PA.subarray(i, i + 32)) + P))), 'groth16_a');
  for (const i of [164, 196, 228, 260]) is(`word at ${i} of proof A (G2) plus P`, () => api.verifySp1(A, V, put(PA, i, word(big(PA.subarray(i, i + 32)) + P))), 'groth16_a');
  is('nonce plus R', () => api.verifySp1(A, V, put(PA, 68, word(big(PA.subarray(68, 100)) + R))), 'groth16_a');
  is('program A plus R', () => api.verifySp1(word(big(A) + R), V, PA), 'groth16_a');

  // ---- points
  const { g1, g2 } = { g1: (...w: bigint[]) => api.decodeG1(join(...w.map(word))), g2: (...w: bigint[]) => api.decodeG2(join(...w.map(word))) };
  const ok = (p: unknown): string => (p === null ? 'refused' : 'taken');
  const [X1, X0, Y1, Y0] = [0, 32, 64, 96].map((i) => big(PA.subarray(164 + i, 196 + i))) as [bigint, bigint, bigint, bigint]; // imaginary part first
  for (const [name, got, want] of [
    ['G1 generator', () => ok(g1(1n, 2n)), 'taken'], ['G1 other root', () => ok(g1(1n, P - 2n)), 'taken'], ['G1 infinity', () => g1(0n, 0n)?.is0(), true],
    ['G1 x is P, y is 0', () => ok(g1(P, 0n)), 'refused'], ['G1 x plus P', () => ok(g1(1n + P, 2n)), 'refused'], ['G1 y plus P', () => ok(g1(1n, 2n + P)), 'refused'],
    ['G1 x is P and y is P', () => ok(g1(P, P)), 'refused'], ['G1 off the curve', () => ok(g1(1n, 3n)), 'refused'], ['G1 zero x', () => ok(g1(0n, 2n)), 'refused'],
    ['G1 zero y', () => ok(g1(1n, 0n)), 'refused'],
    ['G2 of a proof', () => ok(g2(X1, X0, Y1, Y0)), 'taken'], ['G2 other root', () => ok(g2(X1, X0, P - Y1, P - Y0)), 'taken'], ['G2 infinity', () => g2(0n, 0n, 0n, 0n)?.is0(), true],
    ['G2 zero y', () => ok(g2(X1, X0, 0n, 0n)), 'refused'], ['G2 real part first', () => ok(g2(X0, X1, Y0, Y1)), 'refused'], ['G2 one zero', () => ok(g2(0n, X0, Y1, Y0)), 'refused'],
    ...[0, 1, 2, 3].map((i): [string, () => unknown, unknown] => [`G2 word ${i} plus P`, () => ok(g2(...[X1, X0, Y1, Y0].map((v, k) => (k === i ? v + P : v)))), 'refused']),
    ...[0, 1, 2, 3].map((i): [string, () => unknown, unknown] => [`G2 zeros and P in word ${i}`, () => ok(g2(...[0n, 0n, 0n, 0n].map((v, k) => (k === i ? P : v)))), 'refused']),
    ['G2 coordinates', () => { const a = g2(X1, X0, Y1, Y0)!.toAffine(); return [a.x.c0, a.x.c1, a.y.c0, a.y.c1]; }, [X0, X1, Y0, Y1]],
    ['G1 coordinates', () => { const a = g1(1n, P - 2n)!.toAffine(); return [a.x, a.y]; }, [1n, P - 2n]],
  ] as [string, () => unknown, unknown][]) is(name, got, want);
  // a point of the curve over Fp2 that is not in the group of order R
  const out2 = pairs.find((p) => p.name === 'pair/a-point-b-outside-the-subgroup');
  is('G2 outside the subgroup', () => ok(api.decodeG2(bytes(out2.proofA).subarray(164, 292))), 'refused');
  refuses('G1 of 63 bytes', () => api.decodeG1(new Uint8Array(63)));
  refuses('G1 of 65 bytes', () => api.decodeG1(new Uint8Array(65)));
  refuses('G2 of 127 bytes', () => api.decodeG2(new Uint8Array(127)));
  refuses('G2 of 129 bytes', () => api.decodeG2(new Uint8Array(129)));

  // ---- the equation alone
  const inputsA = [big(A), big(sha(V)) & ((1n << 253n) - 1n), 0n, api.SP1_VK_ROOT, big(PA.subarray(68, 100))];
  is('public inputs of stack A', () => api.sp1Inputs(A, V, big(PA.subarray(68, 100))), inputsA);
  is('the equation holds', () => api.groth16(api.SP1_KEY, inputsA, PA.subarray(100)), true);
  for (let i = 0; i < 5; i++) {
    is(`input ${i} plus one`, () => api.groth16(api.SP1_KEY, inputsA.map((x, k) => (k === i ? x + 1n : x)), PA.subarray(100)), false);
    is(`input ${i} plus R`, () => api.groth16(api.SP1_KEY, inputsA.map((x, k) => (k === i ? x + R : x)), PA.subarray(100)), false);
    is(`input ${i} is R`, () => api.groth16(api.SP1_KEY, inputsA.map((x, k) => (k === i ? R : x)), PA.subarray(100)), false);
    is(`input ${i} minus R`, () => api.groth16(api.SP1_KEY, inputsA.map((x, k) => (k === i ? x - R : x)), PA.subarray(100)), false);
  }
  is('the key of the other stack', () => api.groth16(api.RISC0_KEY, inputsA, PA.subarray(100)), false);
  is('the same numbers, not marked as negated', () => api.groth16({ ...api.SP1_KEY, negated: false }, inputsA, PA.subarray(100)), false);
  refuses('four inputs', () => api.groth16(api.SP1_KEY, inputsA.slice(1), PA.subarray(100)));
  refuses('six inputs', () => api.groth16(api.SP1_KEY, [...inputsA, 0n], PA.subarray(100)));
  refuses('points of 255 bytes', () => api.groth16(api.SP1_KEY, inputsA, PA.subarray(101)));
  refuses('points of 257 bytes', () => api.groth16(api.SP1_KEY, inputsA, join(PA.subarray(100), new Uint8Array(1))));
  refuses('a key that is off the curve', () => api.groth16({ ...api.SP1_KEY, alpha: [1n, 3n] }, inputsA, PA.subarray(100)));
  // a proof that holds with a point at infinity: L = -alpha made by hand, with A, B and C nothing but zero
  const { alpha, beta } = api.RISC0_KEY;
  const inverse = { negated: false, alpha, beta, gamma: beta, delta: api.RISC0_KEY.delta, ic: [alpha[0], (P - alpha[1]) % P] };
  is('all three points at infinity, and the equation holds', () => api.groth16(inverse, [], new Uint8Array(256)), true);
  is('all three points at infinity, and it does not', () => api.groth16({ ...inverse, ic: alpha }, [], new Uint8Array(256)), false);
  is('L at infinity', () => api.groth16({ ...inverse, ic: [0n, 0n] }, [], new Uint8Array(256)), false);
  return out;
}
