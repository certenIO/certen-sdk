/** Bytes, words and hashes for src/zk. A hash or an address is text, as the file has it (0x and lower case), so it is compared with ===. */
import { sha256 as sha2 } from '@noble/hashes/sha2';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

export { ascii, concat, equal } from './groth16/bytes.js';

/** 0x and lower case. */
export type Hex = string;
export const hex = (b: Uint8Array): Hex => '0x' + bytesToHex(b);
export const unhex = (h: Hex): Uint8Array => hexToBytes(h.slice(2));
export const sha256 = (b: Uint8Array): Hex => hex(sha2(b));
export const keccak = (b: Uint8Array): Hex => hex(keccak_256(b));
export const big = (b: Uint8Array): bigint => (b.length === 0 ? 0n : BigInt(hex(b)));
export const ZERO: Hex = '0x' + '0'.repeat(64);
export const MAX64 = (1n << 64n) - 1n;

/** 32 bytes as text: a number below 2^256, or an address or a hash, padded on the left. */
export const word = (x: bigint | number | Hex): Hex => '0x' + (typeof x === 'string' ? x.slice(2) : x.toString(16)).padStart(64, '0');
/** Texts of bytes, one after the other. */
export const join = (...h: Hex[]): Hex => '0x' + h.map((x) => x.slice(2)).join('');
export const words = (b: Uint8Array): Hex[] => Array.from({ length: b.length / 32 }, (_, i) => hex(b.subarray(32 * i, 32 * i + 32)));
/** The address in the last 20 bytes of a word. */
export const tail20 = (w: Hex): Hex => '0x' + w.slice(26);
/** A text of ASCII characters, or null when a byte is none. */
export const asText = (b: Uint8Array): string | null => (b.every((c) => c < 128) ? Array.from(b, (c) => String.fromCharCode(c)).join('') : null);
/** The storage slot i places behind this one. */
export const plus = (slot: Hex, i: bigint): Hex => word(BigInt.asUintN(256, BigInt(slot) + i));
