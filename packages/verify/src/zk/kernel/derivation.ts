/** DerivationV1 (annex A.3; contracts/src/vendor/DerivationV1.sol): the index of a kernel intent, and the leaf of one leg. */
import { ascii, big, hex, join, keccak, unhex, word, words, MAX64, tail20, type Hex } from '../bytes.js';
import { form } from '../refusal.js';

const MAGIC: Hex = hex(ascii('CERTEN-KERNEL-INDEX')).padEnd(66, '0');
const LEAF_TAG = keccak(ascii('certen:kernel:v1'));
export const WEEK = 7n * 86400n;
const HEAD = 96;
const LEG = 256;

export interface Leg {
  chainId: bigint;
  kernel: Hex;
  /** 1 EXECUTE, 2 CONTROL */
  kind: number;
  payloadHash: Hex;
  epoch: Hex;
  notBefore: bigint;
  notAfter: bigint;
  afterTx: Hex;
}

/** The legs of an index. */
export function decodeIndex(b: Uint8Array): Leg[] {
  form(b.length >= HEAD + LEG && hex(b.subarray(0, 32)) === MAGIC && big(b.subarray(32, 64)) === 1n, 'not an index of version 1');
  const n = big(b.subarray(64, 96));
  form(n >= 1n && n <= 16n && b.length === HEAD + LEG * Number(n), 'the number of legs');
  const legs = Array.from({ length: Number(n) }, (_, i): Leg => {
    const w = words(b.subarray(HEAD + LEG * i, HEAD + LEG * (i + 1)));
    const at = (k: number): bigint => BigInt(w[k]!);
    const [kind, notBefore, notAfter] = [at(2), at(5), at(6)];
    form(at(0) !== 0n && at(1) !== 0n && at(1) >> 160n === 0n, `leg ${i}: chain or kernel`);
    form(kind === 1n || kind === 2n, `leg ${i}: kind`);
    form(notAfter <= MAX64 && notBefore <= notAfter && notAfter - notBefore <= WEEK, `leg ${i}: window`);
    return { chainId: at(0), kernel: tail20(w[1]!), kind: Number(kind), payloadHash: w[3]!, epoch: w[4]!, notBefore, notAfter, afterTx: w[7]! };
  });
  form(new Set(legs.map((x) => `${x.chainId} ${x.kernel}`)).size === legs.length, 'a kernel is named twice');
  form(legs.length === 1 || legs.every((x) => x.kind === 1), 'a CONTROL leg stands alone');
  return legs;
}

export const leafOf = (leg: Leg, accountId: Hex, txHash: Hex): Hex =>
  keccak(unhex(join(LEAF_TAG, word(1), word(leg.chainId), word(leg.kernel), accountId, word(leg.kind), leg.payloadHash, txHash, leg.epoch, word(leg.notBefore), word(leg.notAfter), leg.afterTx)));
