/**
 * Points of BN254 as the Solidity verifiers read them (EIP-196, EIP-197; spec/public-inputs.md 1): words of 32 bytes, big-endian, a point over Fp2
 * with the imaginary part first, and all zeros for the point at infinity. One point has one encoding: a coordinate at or above P is no point.
 * The curve arithmetic is noble's.
 */
import type { WeierstrassPoint } from '@noble/curves/abstract/weierstrass.js';
import { bn254 } from '@noble/curves/bn254.js';
import { P, R } from './pins.js';

export type G1 = WeierstrassPoint<bigint>;
export type G2 = WeierstrassPoint<{ c0: bigint; c1: bigint }>;

const ONE = bn254.G1.ProjectivePoint;
const TWO = bn254.G2.ProjectivePoint;
const { Fp12 } = bn254.fields;

export function toBigInt(b: Uint8Array): bigint {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n;
}

/** The numbers of a byte string that has to be `count` words long. */
export function words(b: Uint8Array, count: number): bigint[] {
  if (b.length !== 32 * count) throw new RangeError(`${b.length} bytes, not ${32 * count}`);
  return Array.from({ length: count }, (_, i) => toBigInt(b.subarray(32 * i, 32 * i + 32)));
}

/** The point if it is on its curve and in the group of order R, else null. noble throws for both, and already for a y of zero when it makes the point.
 *  It makes all zeros the point at infinity, and takes that. */
function checked<T extends { assertValidity(): void }>(make: () => T): T | null {
  try {
    const p = make();
    p.assertValidity();
    return p;
  } catch {
    return null;
  }
}

export function g1(x: bigint, y: bigint): G1 | null {
  if (x >= P || y >= P) return null;
  return checked(() => ONE.fromAffine({ x, y }));
}

/** c0 is the real part, c1 the imaginary one. */
export function g2(x0: bigint, x1: bigint, y0: bigint, y1: bigint): G2 | null {
  if ([x0, x1, y0, y1].some((v) => v >= P)) return null; // noble reduces these without a word
  return checked(() => TWO.fromAffine({ x: { c0: x0, c1: x1 }, y: { c0: y0, c1: y1 } }));
}

/** 64 bytes: x, y. */
export function decodeG1(b: Uint8Array): G1 | null {
  const [x, y] = words(b, 2) as [bigint, bigint];
  return g1(x, y);
}

/** 128 bytes: x imaginary, x real, y imaginary, y real. */
export function decodeG2(b: Uint8Array): G2 | null {
  const [x1, x0, y1, y0] = words(b, 4) as [bigint, bigint, bigint, bigint];
  return g2(x0, x1, y0, y1);
}

/** c + the sum of n * p. Every n is in 0..R-1. */
export function sum(c: G1, terms: readonly (readonly [bigint, G1])[]): G1 {
  return terms.reduce((at, [n, p]) => at.add(p.multiplyUnsafe(n)), c);
}

export const isScalar = (n: bigint): boolean => n >= 0n && n < R;

/** Whether the product of the pairings is one. A pair with a point at infinity gives one. The points come from g1 and g2 above. */
export function pairingIsOne(pairs: readonly (readonly [G1, G2])[]): boolean {
  const live = pairs.filter(([p, q]) => !p.is0() && !q.is0());
  return Fp12.eql(bn254.pairingBatch(live.map(([p, q]) => ({ g1: p, g2: q }))), Fp12.ONE);
}
