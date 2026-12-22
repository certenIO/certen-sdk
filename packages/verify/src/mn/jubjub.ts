/**
 * Midnight's JubJub Schnorr signature, as the kernel's jubjubSchnorrVerify decides it and as the validator's Go reference checks it
 * (independant_validator pkg/crypto/mnjubjub: schnorr.go, poseidon.go, degrade.go). The curve is -x^2 + y^2 = 1 + d x^2 y^2 over the
 * scalar field of BLS12-381, d = -(10240/10241); the generator is Compact's ecMulGenerator(1).
 */
import { POSEIDON_MDS, POSEIDON_RC } from './poseidon-constants.js';

/** The coordinate field: the scalar field of BLS12-381. */
export const FIELD = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
/** n, the order of JubJub's prime-order subgroup. */
export const ORDER = 0x0e7db4ea6533afa906673b0101343b00a6682093ccc81082d0970e5ed6f72cb7n;

const mod = (a: bigint): bigint => {
  const r = a % FIELD;
  return r < 0n ? r + FIELD : r;
};
function inv(a: bigint): bigint {
  let [r0, r1, s0, s1] = [mod(a), FIELD, 1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return mod(s0);
}
const D = mod(-10240n * inv(10241n));
const A = FIELD - 1n;

export interface Point { readonly x: bigint; readonly y: bigint }
interface Ext { X: bigint; Y: bigint; Z: bigint; T: bigint }

export const GENERATOR: Point = Object.freeze({
  x: 0x3ea5c4673a121ca35ed37ee3b172f5ee04315c657fbe375f512dfea318d56fe5n,
  y: 0x57137b83ea6edb4f78f7d30d3f616cb3b9aa6e8e40808413c10cea38d50c55cbn,
});
export const IDENTITY: Point = Object.freeze({ x: 0n, y: 1n });

const ext = (p: Point): Ext => ({ X: p.x, Y: p.y, Z: 1n, T: mod(p.x * p.y) });
const ZERO_EXT: Ext = { X: 0n, Y: 1n, Z: 1n, T: 0n };

/** The unified addition of twisted Edwards curves (Hisil-Wong-Carter-Dawson 2008): complete here, since a is a square and d is not. */
function add(p: Ext, q: Ext): Ext {
  const a = mod(p.X * q.X);
  const b = mod(p.Y * q.Y);
  const c = mod(p.T * D * q.T);
  const d = mod(p.Z * q.Z);
  const e = mod((p.X + p.Y) * (q.X + q.Y) - a - b);
  const f = mod(d - c);
  const g = mod(d + c);
  const h = mod(b - A * a);
  return { X: mod(e * f), Y: mod(g * h), T: mod(e * h), Z: mod(f * g) };
}

function mulExt(p: Point, k: bigint): Ext {
  let acc = ZERO_EXT;
  let base = ext(p);
  for (let e = k; e > 0n; e >>= 1n) {
    if (e & 1n) acc = add(acc, base);
    base = add(base, base);
  }
  return acc;
}

const affine = (p: Ext): Point => {
  const zi = inv(p.Z);
  return { x: mod(p.X * zi), y: mod(p.Y * zi) };
};
const isIdentityExt = (p: Ext): boolean => mod(p.X) === 0n && mod(p.Y - p.Z) === 0n;

/** Whether (x, y), each below the field order, is on the curve. */
export function onCurve(p: Point): boolean {
  const xx = mod(p.x * p.x);
  const yy = mod(p.y * p.y);
  return mod(A * xx + yy - 1n - D * xx % FIELD * yy) === 0n;
}
/** On the curve and in the prime-order subgroup (the only points a Compact JubjubPoint can hold). */
export const inSubgroup = (p: Point): boolean => onCurve(p) && isIdentityExt(mulExt(p, ORDER));
export const isIdentity = (p: Point): boolean => p.x === 0n && p.y === 1n;
/** k·p, k any non-negative integer, reduced mod n (p is a subgroup point). */
export const mul = (p: Point, k: bigint): Point => affine(mulExt(p, k % ORDER));
export const pointAdd = (p: Point, q: Point): Point => affine(add(ext(p), ext(q)));

// ── Poseidon (midnight-circuits 7.3.0: width 3, rate 2, 8 full and 60 partial rounds, x^5) ──────────────────────────────────────────

function pow5(x: bigint): bigint {
  const x2 = mod(x * x);
  return mod(mod(x2 * x2) * x);
}
function linear(s: bigint[], round: number): bigint[] {
  const next = round < 67 ? [...POSEIDON_RC[round + 1]!] : [0n, 0n, 0n];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) next[i] = mod(next[i]! + POSEIDON_MDS[i]![j]! * s[j]!);
  return next;
}
function permute(state: bigint[]): bigint[] {
  let s = state.map((v, i) => mod(v + POSEIDON_RC[0]![i]!));
  let round = 0;
  for (; round < 4; round++) s = linear(s.map(pow5), round);
  for (; round < 64; round++) s = linear([s[0]!, s[1]!, pow5(s[2]!)], round);
  for (; round < 68; round++) s = linear(s.map(pow5), round);
  return s;
}
/** Compact's transientHash over a fixed-length input: the capacity starts as the length, rate-2 absorption, the first element out. */
export function poseidon(inputs: readonly bigint[]): bigint {
  let s = [0n, 0n, BigInt(inputs.length)];
  for (let off = 0; off < inputs.length; off += 2) {
    s = [mod(s[0]! + inputs[off]!), off + 1 < inputs.length ? mod(s[1]! + inputs[off + 1]!) : s[1]!, s[2]!];
    s = permute(s);
  }
  return s[0]!;
}

/** degradeToTransient of a 32-byte digest: the little-endian integer of its first 31 bytes. */
export function degradeToTransient(digest: Uint8Array): bigint {
  let v = 0n;
  for (let i = 30; i >= 0; i--) v = (v << 8n) | BigInt(digest[i]!);
  return v;
}

export interface Signature { announcement: Point; response: bigint }

/** c = Poseidon(R.x, R.y, pk.x, pk.y, msg...) mod n. */
export const challenge = (r: Point, pk: Point, msg: readonly bigint[]): bigint => poseidon([r.x, r.y, pk.x, pk.y, ...msg]) % ORDER;

/**
 * Whether sig is pk's signature over msg, as jubjubSchnorrVerify decides it, refusing what a Compact circuit cannot hold: points off the
 * subgroup, the identity key and a response outside [0, n). Coordinates must already be canonical (below FIELD).
 */
export function verifySchnorr(pk: Point, msg: readonly bigint[], sig: Signature): boolean {
  if (sig.response < 0n || sig.response >= ORDER) return false;
  if (isIdentity(pk) || !inSubgroup(pk) || !inSubgroup(sig.announcement)) return false;
  const c = challenge(sig.announcement, pk, msg);
  const lhs = mul(GENERATOR, sig.response);
  const rhs = pointAdd(sig.announcement, mul(pk, c));
  return lhs.x === rhs.x && lhs.y === rhs.y;
}
