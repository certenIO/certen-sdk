/** The contract ABI as far as ZKEV1 needs it: canonical encodings, and whether an input is one (6.2, 7.3). */
import { ascii, big, concat, equal, hex, keccak, unhex, word, type Hex } from '../bytes.js';

export const w32 = (x: bigint | number | Hex): Uint8Array => unhex(word(x));
const roomy = (n: number): number => 32 * Math.ceil(n / 32);
/** `bytes` and `string`: the length, the bytes, zeros up to a whole word. */
export const abiBytes = (b: Uint8Array): Uint8Array => concat(w32(b.length), b, new Uint8Array(roomy(b.length) - b.length));
/** Offsets, then the parts that they lead to. */
export function abiTuple(parts: readonly Uint8Array[]): Uint8Array {
  let at = 32 * parts.length;
  const head = parts.map((p) => w32((at += p.length) - p.length));
  return concat(...head, ...parts);
}
const selector = (signature: string): Hex => keccak(ascii(signature)).slice(0, 10);
export const PROVE = selector('proveIntent(bytes,bytes,bytes)');
export const UPDATE = selector('update(bytes,bytes,bytes)');
export const BACKFILL = selector('backfill(bytes,bytes,bytes)');
const EXECUTE = selector('execute((uint32,bytes32,bytes32,uint64,uint64,bytes32),(address,uint256,bytes,uint256,bool)[],address,bytes)');
const CONTROL = selector('control((uint32,bytes32,bytes32,uint64,uint64,bytes32),(uint8,address,bytes32)[],bytes32,address,bytes)');

export interface Call { type: number; to: Hex; input: Uint8Array }
/** 6.2, 7.3: an envelope of a known type that calls this contract, with one of these functions. */
const calls = (tx: Call, to: Hex, selectors: readonly Hex[]): boolean => [0, 1, 2, 4].includes(tx.type) && tx.to === to && selectors.includes(hex(tx.input.subarray(0, 4)));

export interface ProofCall { publicValues: Uint8Array; proofA: Uint8Array; proofB: Uint8Array }
/** 6.2: the arguments when the transaction is a direct call with public values of this length, else null. */
export function directProof(tx: Call, to: Hex, selectors: readonly Hex[], length: number): ProofCall | null {
  if (!calls(tx, to, selectors)) return null;
  let at = 4 + 96;
  const [publicValues, proofA, proofB] = [length, 356, 260].map((size) => {
    const b = tx.input.subarray(at + 32, at + 32 + size);
    at += 32 + roomy(size);
    return b;
  }) as [Uint8Array, Uint8Array, Uint8Array];
  return equal(concat(tx.input.subarray(0, 4), abiTuple([publicValues, proofA, proofB].map(abiBytes))), tx.input) ? { publicValues, proofA, proofB } : null;
}

/** 7.3: whether the transaction calls the kernel itself, with exactly the canonical encoding of its own arguments. */
export function isKernelCall(tx: Call, kernel: Hex, kind: number): boolean {
  if (!calls(tx, kernel, [kind === 1 ? EXECUTE : CONTROL])) return false;
  const b = tx.input.subarray(4);
  /** the word at p, or null: past the end, or wider than it may be */
  const at = (p: bigint, bits = 256n): bigint | null => {
    if (p + 32n > BigInt(b.length)) return null;
    const n = big(b.subarray(Number(p), Number(p) + 32));
    return n >> bits === 0n ? n : null;
  };
  const data = (p: bigint): Uint8Array | null => {
    const n = at(p);
    return n === null || p + 32n + n > BigInt(b.length) ? null : abiBytes(b.subarray(Number(p) + 32, Number(p + 32n + n)));
  };
  const [epochKind, from, until, list] = [at(0n, 32n), at(96n, 64n), at(128n, 64n), at(192n)];
  if (epochKind === null || from === null || until === null || list === null) return false;
  const n = at(list);
  if (n === null || n > BigInt(b.length)) return false;
  // what is written anew has to be as long as the input, so it never gets longer: many calls may all point to the same long data
  const parts: Uint8Array[] = [];
  let room = b.length;
  const more = (p: Uint8Array): boolean => (parts.push(p), (room -= p.length) >= 0);
  for (let i = 0n; i < n; i++) {
    if (kind === 1) {
      const off = at(list + 32n + 32n * i);
      if (off === null) return false;
      const p = list + 32n + off;
      const [target, value, where, gas, check] = [at(p, 160n), at(p + 32n), at(p + 64n), at(p + 96n), at(p + 128n, 1n)];
      const call = where === null ? null : data(p + where);
      if (target === null || value === null || gas === null || check === null || call === null || !more(concat(...[target, value, 160n, gas, check].map(w32), call))) return false;
    } else {
      const p = list + 32n + 96n * i;
      const [op, who, hash] = [at(p, 8n), at(p + 32n, 160n), at(p + 64n)];
      if (op === null || who === null || hash === null || !more(concat(...[op, who, hash].map(w32)))) return false;
    }
  }
  const body = concat(w32(n), kind === 1 ? abiTuple(parts) : concat(...parts));
  const salt = kind === 1 ? 0 : 32; // `control` has the salt after the list
  const [verifier, proof] = [at(BigInt(224 + salt), 160n), at(BigInt(256 + salt))];
  const auth = verifier === null || proof === null ? null : data(proof);
  if (auth === null) return false;
  const size = 32 * 9 + salt;
  return equal(b, concat(b.subarray(0, 192), w32(size), b.subarray(224, 224 + salt), w32(verifier!), w32(size + body.length), body, auth));
}
