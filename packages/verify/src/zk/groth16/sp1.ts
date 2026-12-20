/** Stack A: SP1 v6.1.0 Groth16, in the order of SP1VerifierGroth16.sol (spec/public-inputs.md 2). */
import { sha256 } from '@noble/hashes/sha2';
import { toBigInt } from './bn254.js';
import { equal, HOLDS, pinned, needProgramId, refused, type Held } from './bytes.js';
import { groth16 } from './groth16.js';
import { SP1_KEY, SP1_VERIFIER_HASH, SP1_VK_ROOT } from './pins.js';

export type Sp1Refusal = 'trailing_bytes' | 'proof_length' | 'selector' | 'exit_code' | 'vk_root' | 'groth16_a';

/** selector, exit code, recursion key, nonce, and 8 words of points */
const LENGTH = 4 + 3 * 32 + 256;
const SELECTOR = pinned(SP1_VERIFIER_HASH).subarray(0, 4);

/** The five public inputs. The nonce is free: it is an input and nothing else. */
export const sp1Inputs = (program: Uint8Array, publicValues: Uint8Array, nonce: bigint): bigint[] =>
  [toBigInt(program), BigInt.asUintN(253, toBigInt(sha256(publicValues))), 0n, SP1_VK_ROOT, nonce];

/** It holds when the program with this verifying key ended well with these public values. */
export function verifySp1(program: Uint8Array, publicValues: Uint8Array, proof: Uint8Array): Held<Sp1Refusal> {
  needProgramId(program);
  if (proof.length !== LENGTH) return refused(proof.length > LENGTH ? 'trailing_bytes' : 'proof_length');
  if (!equal(proof.subarray(0, 4), SELECTOR)) return refused('selector');
  if (toBigInt(proof.subarray(4, 36)) !== 0n) return refused('exit_code');
  if (toBigInt(proof.subarray(36, 68)) !== SP1_VK_ROOT) return refused('vk_root');
  return groth16(SP1_KEY, sp1Inputs(program, publicValues, toBigInt(proof.subarray(68, 100))), proof.subarray(100)) ? HOLDS : refused('groth16_a');
}
