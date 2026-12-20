/**
 * The Groth16 core of zkev/1 (spec/ZKEV1.md 6.3). It says that two proofs hold for two programs and one string of public values, and nothing about what
 * the values mean or whether the programs are the right ones for a chain. Not exported by the package: an answer about an intent needs the rest too.
 */
import { equal, refused, type Held } from './bytes.js';
import { verifyRisc0, type Risc0Refusal } from './risc0.js';
import { verifySp1, type Sp1Refusal } from './sp1.js';

export * from './pins.js';
export type { Held } from './bytes.js';
export { decodeG1, decodeG2, type G1, type G2 } from './bn254.js';
export { groth16, type Key } from './groth16.js';
export { claimDigest, RISC0_KEY_DIGEST, RISC0_SELECTOR, verifyRisc0, type Risc0Refusal } from './risc0.js';
export { sp1Inputs, verifySp1, type Sp1Refusal } from './sp1.js';

export interface StackProof {
  program: Uint8Array | null;
  publicValues: Uint8Array;
  proof: Uint8Array | null;
}
export type StackRefusal = 'stack_missing' | 'public_values_mismatch_between_stacks' | 'program_id' | Sp1Refusal | Risc0Refusal;

/** programs: the pairs (stack A, stack B) that may prove this statement, from the release list. An input of a wrong size throws. */
export function verifyBothStacks(a: StackProof, b: StackProof, programs: readonly (readonly [Uint8Array, Uint8Array])[]): Held<StackRefusal> {
  if (a.program === null || a.proof === null || b.program === null || b.proof === null) return refused('stack_missing');
  if (!equal(a.publicValues, b.publicValues)) return refused('public_values_mismatch_between_stacks');
  const [pa, pb] = [a.program, b.program];
  if (!programs.some(([x, y]) => equal(x, pa) && equal(y, pb))) return refused('program_id');
  const first = verifySp1(pa, a.publicValues, a.proof);
  return first.holds ? verifyRisc0(pb, b.publicValues, b.proof) : first;
}
