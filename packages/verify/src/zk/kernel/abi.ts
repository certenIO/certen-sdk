/** The contract ABI as far as ZKEV1 needs it: canonical encodings, and whether an input is one (6.2, 7.3). */
import { ascii, big, concat, equal, hex, keccak, unhex, word, words, type Hex } from '../bytes.js';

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
/** The same with one number among the arguments, at this place of the head. */
export function abiMixed(parts: readonly Uint8Array[], place: number, value: bigint): Uint8Array {
  const all = abiTuple([new Uint8Array(), ...parts]); // the empty part takes the room of the number, and has no tail
  const offsets = all.subarray(32, 32 * (parts.length + 1));
  return concat(offsets.subarray(0, 32 * place), w32(value), offsets.subarray(32 * place), all.subarray(32 * (parts.length + 1)));
}
const selector = (signature: string): Hex => keccak(ascii(signature)).slice(0, 10);
export const PROVE = selector('proveIntent(bytes,bytes,bytes)');
/** P_intent version 5: the chains that the proof was made for come with it. */
const PROVE_FOR = selector('proveIntent(bytes,uint256[],bytes,bytes)');
const PROVE_BATCH = selector('proveBatch(bytes,uint256[],bytes,uint256,bytes,bytes)');
const RECORD_LEAF = selector('recordLeaf(bytes,bytes,bytes32[],uint256)');
/** 13 words of a section of a batch, and 10 of the payment in it. */
export const SECTION_BYTES = 416;
export const LEAF_BYTES = 320;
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

const listOf = (x: readonly bigint[]): Uint8Array => concat(w32(x.length), ...x.map(w32));
/** `abi.encode(uint256[])`, which word 5 of version 5 is the SHA-256 of. */
export const abiChains = (chains: readonly bigint[]): Uint8Array => abiTuple([listOf(chains)]);
/** 6.2: the same for version 5, whose call also carries the list of chains. */
export function directProofFor(tx: Call, to: Hex, length: number): (ProofCall & { chains: bigint[] }) | null {
  if (!calls(tx, to, [PROVE_FOR])) return null;
  const b = tx.input.subarray(4);
  let at = 128;
  const take = (size: number): Uint8Array => b.subarray(at + 32, (at += 32 + roomy(size)) - roomy(size) + size);
  const publicValues = take(length);
  const n = big(b.subarray(at, at + 32));
  if (n > BigInt(b.length >> 5)) return null; // more than the input holds
  const chains = words(take(32 * Number(n))).map(BigInt);
  const [proofA, proofB] = [take(356), take(260)];
  return equal(b, abiTuple([abiBytes(publicValues), listOf(chains), abiBytes(proofA), abiBytes(proofB)])) ? { publicValues, chains, proofA, proofB } : null;
}

/** 6.1b: the arguments of a direct call that brings a section of a batch, or null. */
export interface BatchCall extends ProofCall { chains: bigint[]; sections: Uint8Array; index: number }
export function directBatch(tx: Call, to: Hex): BatchCall | null {
  if (!calls(tx, to, [PROVE_BATCH])) return null;
  const b = tx.input.subarray(4);
  let at = 192;
  const next = (size: number): Uint8Array => b.subarray(at + 32, (at += 32 + roomy(size)) - roomy(size) + size);
  const count = (most: number): number => { // of the part that comes next
    const n = big(b.subarray(at, at + 32));
    return n > BigInt(most) ? 0 : Number(n);
  };
  const publicValues = next(96);
  const chains = words(next(32 * count(b.length >> 5))).map(BigInt);
  const sections = next(count(8 * SECTION_BYTES));
  const [proofA, proofB] = [next(356), next(260)];
  const index = big(b.subarray(96, 128));
  if (sections.length === 0 || sections.length % SECTION_BYTES !== 0 || index >= BigInt(sections.length / SECTION_BYTES)) return null;
  const head = [abiBytes(publicValues), listOf(chains), abiBytes(sections), abiBytes(proofA), abiBytes(proofB)];
  return equal(b, abiMixed(head, 3, index)) ? { publicValues, chains, sections, index: Number(index), proofA, proofB } : null;
}

/** 6.1b: the arguments of a direct call that records one payment of a section, or null. right: bit i says that path[i] stands on the right. */
export interface LeafCall { section: Uint8Array; leaf: Uint8Array; path: Hex[]; right: number }
export function directLeaf(tx: Call, to: Hex): LeafCall | null {
  if (!calls(tx, to, [RECORD_LEAF])) return null;
  const b = tx.input.subarray(4);
  const section = b.subarray(160, 160 + SECTION_BYTES);
  const leaf = b.subarray(608, 608 + LEAF_BYTES);
  const [steps, right] = [big(b.subarray(928, 960)), big(b.subarray(96, 128))];
  if (steps > 6n || right >> steps !== 0n) return null;
  const path = b.subarray(960, 960 + 32 * Number(steps));
  return equal(b, abiMixed([abiBytes(section), abiBytes(leaf), concat(w32(steps), path)], 3, right)) ? { section, leaf, path: words(path), right: Number(right) } : null;
}

/**
 * 7.3: whether the transaction calls the kernel itself, with exactly the canonical encoding of its own arguments: they are read, written anew, and
 * compared. What lies past the end reads as zero or as too short, and then the two differ.
 */
export function isKernelCall(tx: Call, kernel: Hex, kind: number): boolean {
  if (!calls(tx, kernel, [kind === 1 ? EXECUTE : CONTROL])) return false;
  const b = tx.input.subarray(4);
  let fits = true;
  /** the word at p, of a type with this many bits */
  const at = (p: bigint, bits = 256n): Uint8Array => {
    const w = b.subarray(Number(p), Number(p) + 32);
    if (big(w) >> bits !== 0n) fits = false;
    return w;
  };
  const data = (p: bigint): Uint8Array => abiBytes(b.subarray(Number(p) + 32, Number(p + 32n + big(at(p)))));
  const list = big(at(192n));
  const n = big(at(list));
  // What is written anew may not get longer than the input: a count may be huge, and many calls may all point to the same long data
  const parts: Uint8Array[] = [];
  let room = b.length;
  for (let i = 0n; i < n; i++) {
    const p = list + 32n + (kind === 1 ? big(at(list + 32n + 32n * i)) : 96n * i);
    const part = kind === 1 ? concat(at(p, 160n), at(p + 32n), w32(160), at(p + 96n), at(p + 128n, 1n), data(p + big(at(p + 64n)))) : concat(at(p, 8n), at(p + 32n, 160n), at(p + 64n));
    parts.push(part);
    room -= part.length;
    if (room < 0 || part.length < 96) return false;
  }
  const body = concat(w32(n), kind === 1 ? abiTuple(parts) : concat(...parts));
  const salt = kind === 1 ? 0 : 32; // `control` has the salt after the list
  const [verifier, auth] = [at(BigInt(224 + salt), 160n), data(big(at(BigInt(256 + salt))))];
  for (const [p, bits] of [[0n, 32n], [96n, 64n], [128n, 64n]] as const) at(p, bits);
  const size = 32 * 9 + salt;
  return fits && equal(b, concat(b.subarray(0, 192), w32(size), b.subarray(224, 224 + salt), verifier, w32(size + body.length), body, auth));
}
