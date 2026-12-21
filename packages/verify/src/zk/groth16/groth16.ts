/** The Groth16 check e(A, B) = e(alpha, beta) * e(L, gamma) * e(C, delta), with L = IC0 + the sum of input i * IC(i+1), as one product of pairings. */
import { decodeG1, decodeG2, g1, g2, isScalar, pairingIsOne, sum, type G1, type G2 } from './bn254.js';

/** Coordinates as in pins.ts: G1 x, y; G2 x real, x imaginary, y real, y imaginary; ic is one point after the other. */
export interface Key {
  /** Whether beta, gamma and delta are stored negated. Then A is taken as it is, else A is negated. */
  negated: boolean;
  alpha: readonly bigint[];
  beta: readonly bigint[];
  gamma: readonly bigint[];
  delta: readonly bigint[];
  ic: readonly bigint[];
}
interface Points { alpha: G1; beta: G2; gamma: G2; delta: G2; ic: G1[] }

const ready = new WeakMap<Key, Points>();

/** The points of a key, checked like those of a proof. A key with a point that is none is a fault of this program, not of the proof. */
function points(k: Key): Points {
  const have = ready.get(k);
  if (have) return have;
  const ask = <T>(p: T | null): T => {
    if (p === null) throw new RangeError('the verifying key holds a point that is none');
    return p;
  };
  const one = (v: readonly bigint[], i = 0): G1 => ask(g1(v[i]!, v[i + 1]!));
  const two = (v: readonly bigint[]): G2 => ask(g2(v[0]!, v[1]!, v[2]!, v[3]!));
  const p = { alpha: one(k.alpha), beta: two(k.beta), gamma: two(k.gamma), delta: two(k.delta), ic: Array.from({ length: k.ic.length / 2 }, (_, i) => one(k.ic, 2 * i)) };
  ready.set(k, p);
  return p;
}

/** proof: 256 bytes, A, B, C; another length is a fault of the caller, and the decoders throw. False for a wrong proof, a point that is none, and an input that is not below R: inputs are never reduced. */
export function groth16(key: Key, inputs: readonly bigint[], proof: Uint8Array): boolean {
  const k = points(key);
  if (inputs.length + 1 !== k.ic.length) throw new RangeError(`${inputs.length} public inputs for a key of ${k.ic.length - 1}`);
  if (!inputs.every(isScalar)) return false;
  const a = decodeG1(proof.subarray(0, 64));
  const b = decodeG2(proof.subarray(64, 192));
  const c = decodeG1(proof.subarray(192));
  if (a === null || b === null || c === null) return false;
  const l = sum(k.ic[0]!, inputs.map((n, i) => [n, k.ic[i + 1]!] as const));
  return pairingIsOne([[key.negated ? a : a.negate(), b], [k.alpha, k.beta], [l, k.gamma], [c, k.delta]]);
}
