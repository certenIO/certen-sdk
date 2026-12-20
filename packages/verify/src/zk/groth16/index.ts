/**
 * The Groth16 core of zkev/1 (spec/ZKEV1.md 6.3). It says that two proofs hold for two programs and one string of public values, and nothing about what
 * the values mean or whether the programs are the right ones for a chain. Not exported by the package: an answer about an intent needs the rest too.
 */
import { equal } from './bytes.js';
import { verifyRisc0, type Risc0Refusal } from './risc0.js';
import { verifySp1, type Sp1Refusal } from './sp1.js';

export * from './pins.js';
export { decodeG1, decodeG2, type G1, type G2 } from './bn254.js';
export { groth16, type Key } from './groth16.js';
export { claimDigest, RISC0_SELECTOR, verifyRisc0, type Risc0Refusal } from './risc0.js';
export { sp1Inputs, verifySp1, type Sp1Refusal } from './sp1.js';

export interface StackProof {
  program: Uint8Array | null;
  publicValues: Uint8Array;
  proof: Uint8Array | null;
}
export type StackRefusal = 'stack_missing' | 'public_values_mismatch_between_stacks' | 'program_id' | Sp1Refusal | Risc0Refusal;

/** programs: the pairs (stack A, stack B) that may prove this statement, from the release list. null: both proofs hold. Else the first reason. */
export function verifyBothStacks(a: StackProof, b: StackProof, programs: readonly (readonly [Uint8Array, Uint8Array])[]): StackRefusal | null {
  if (a.program === null || a.proof === null || b.program === null || b.proof === null) return 'stack_missing';
  if (!equal(a.publicValues, b.publicValues)) return 'public_values_mismatch_between_stacks';
  const [pa, pb] = [a.program, b.program];
  if (!programs.some(([x, y]) => equal(x, pa) && equal(y, pb))) return 'program_id';
  return verifySp1(pa, a.publicValues, a.proof) ?? verifyRisc0(pb, b.publicValues, b.proof);
}
