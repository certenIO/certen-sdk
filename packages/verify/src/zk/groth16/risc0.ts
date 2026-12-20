/** Stack B: RISC Zero v3.1.0 Groth16, in the order of RiscZeroGroth16Verifier.sol (spec/public-inputs.md 3). */
import { sha256 } from '@noble/hashes/sha2';
import { toBigInt } from './bn254.js';
import { ascii, concat, equal, HOLDS, pinned, needProgramId, refused, reversed, type Held } from './bytes.js';
import { groth16 } from './groth16.js';
import { RISC0_BN254_CONTROL_ID, RISC0_CONTROL_ROOT, RISC0_KEY, RISC0_POST_STATE } from './pins.js';

export type Risc0Refusal = 'trailing_bytes' | 'proof_length' | 'selector' | 'groth16_b';

/** selector and 8 words of points */
const LENGTH = 4 + 256;
const ZERO = new Uint8Array(32);
const ROOT = pinned(RISC0_CONTROL_ROOT);
const ID = pinned(RISC0_BN254_CONTROL_ID);

const word = (n: bigint): Uint8Array => pinned('0x' + n.toString(16).padStart(64, '0'));
/** StructHash.sol: the hash of a tag, the digests and other data below it, and the number of digests in two bytes, the low one first. */
const struct = (tag: string, count: number, ...parts: Uint8Array[]): Uint8Array => sha256(concat(sha256(ascii(tag)), ...parts, Uint8Array.of(count, 0)));

/** The digest of the verifying key, which the source only states (RiscZeroGroth16Verifier.sol:90). It ties the selector to the pinned key. */
function keyDigest(): Uint8Array {
  const g1 = (v: readonly bigint[]): Uint8Array => sha256(concat(...v.map(word)));
  const g2 = ([x0, x1, y0, y1]: readonly bigint[]): Uint8Array => sha256(concat(...[x1!, x0!, y1!, y0!].map(word)));
  let list: Uint8Array = ZERO;
  for (let i = RISC0_KEY.ic.length - 2; i >= 0; i -= 2) list = struct('risc0_groth16.VerifyingKey.IC', 2, g1(RISC0_KEY.ic.slice(i, i + 2)), list);
  return struct('risc0_groth16.VerifyingKey', 5, g1(RISC0_KEY.alpha), g2(RISC0_KEY.beta), g2(RISC0_KEY.gamma), g2(RISC0_KEY.delta), list);
}

/** It names the key for people. */
export const RISC0_KEY_DIGEST = keyDigest();

/** The first four bytes of the digest of the verifier's parameters. */
export const RISC0_SELECTOR = struct('risc0.Groth16ReceiptVerifierParameters', 3, ROOT, reversed(ID), RISC0_KEY_DIGEST).subarray(0, 4);

/** The claim "this image halted with code 0, and its journal has this digest, with no assumptions". */
export function claimDigest(image: Uint8Array, publicValues: Uint8Array): Uint8Array {
  const output = struct('risc0.Output', 2, sha256(publicValues), ZERO);
  return struct('risc0.ReceiptClaim', 4, ZERO, image, pinned(RISC0_POST_STATE), output, new Uint8Array(8));
}

/** The two halves of a digest, each read with its low byte first. */
const split = (d: Uint8Array): bigint[] => [toBigInt(reversed(d.subarray(0, 16))), toBigInt(reversed(d.subarray(16)))];

/** It holds when the program with this image id halted with code 0 and wrote these public values. */
export function verifyRisc0(image: Uint8Array, publicValues: Uint8Array, seal: Uint8Array): Held<Risc0Refusal> {
  needProgramId(image);
  if (seal.length !== LENGTH) return refused(seal.length > LENGTH ? 'trailing_bytes' : 'proof_length');
  if (!equal(seal.subarray(0, 4), RISC0_SELECTOR)) return refused('selector');
  const inputs = [...split(ROOT), ...split(claimDigest(image, publicValues)), toBigInt(ID)];
  return groth16(RISC0_KEY, inputs, seal.subarray(4)) ? HOLDS : refused('groth16_b');
}
