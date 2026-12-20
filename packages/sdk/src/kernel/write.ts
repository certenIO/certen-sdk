/**
 * Kernel intents, version 1: signing and submitting through the SDK's existing path (Node entry).
 *
 * The same two-phase governance route the principal's own entries use (`writePrincipalEntry`): the gateway builds the `WriteData` from a
 * `write_data` operation carrying the entry's items as hex, the SDK rebuilds the transaction it returns and matches it to what was asked
 * (checkGovernanceSigning), and only then signs. On top of that check, a kernel intent's transaction must hash, from this module's own
 * header encoding (fields 1 to 4 only) and the entry built here, to the hash the gateway returned: a header carrying anything D-2 forbids
 * cannot pass. Nothing is signed past a `refuse` finding of reviewKernelIntent.
 *
 * The gateway's write_data operation has no memo field, so the transaction carries the memo only if the gateway puts it there. The memo is a
 * discovery hint and validators also watch the kernels' data accounts (INTENT_WIRE section 1), so its absence is reported, not refused.
 */
import type { CertenClient } from '../client.js';
import { checkGovernanceSigning } from '../signing-check.js';
import type { PrincipalSigner } from '../principal-entries.js';
import { KERNEL_ERROR_CODES, kernelFail } from './wire.js';
import { checkKernelSigningData } from './signing.js';
import type { KernelIntent } from './build.js';
import { kernelReviewRefuses, reviewKernelIntent, type KernelReviewContext, type KernelReviewFinding } from './review.js';
import { checkKernelIntentForA, type KernelAOptions } from './lightclient.js';

export { checkKernelSigningData };

export interface KernelWriteResult {
  /** The Accumulate transaction hash: what identifies a kernel intent (and what the leaf binds). */
  txHash?: string;
  operationId: string;
  signedBy: 'principal' | 'provider';
  findings: KernelReviewFinding[];
  /** The memo the transaction carries, if any. */
  memo?: string;
  writeToState?: boolean;
}

/**
 * Review, then sign and submit a kernel intent with the principal's key through the gateway's governance write_data route.
 * `identity` is the ADI the data account belongs to; `page` the signing key page. `lightClient` (verifier A's options, `KernelAOptions`):
 * when given, `checkKernelIntentForA` must pass first (KERNEL_A_REFUSED otherwise).
 */
export async function writeKernelIntent(client: CertenClient, a: { intent: KernelIntent; identity: string; page: string; signer: PrincipalSigner; review?: KernelReviewContext; lightClient?: KernelAOptions }): Promise<KernelWriteResult> {
  // Verifier A's limits first, when the intent is meant for it: nothing reaches the gateway that A would refuse for good.
  if (a.lightClient) checkKernelIntentForA(a.intent, { ...(a.review?.now !== undefined ? { now: a.review.now } : {}), ...(a.review?.accountAuthorities ? { accountAuthorities: a.review.accountAuthorities } : {}), ...a.lightClient });
  const findings = reviewKernelIntent(a.intent, a.review ?? {});
  if (kernelReviewRefuses(findings)) {
    kernelFail(KERNEL_ERROR_CODES.refused, `the review refuses this kernel intent: ${findings.filter((f) => f.level === 'refuse').map((f) => `${f.rule}: ${f.message}`).join(' | ')}`, { findings });
  }
  const identity = a.identity.toLowerCase().replace(/\/+$/, '');
  const page = a.page.toLowerCase();
  const op = { type: 'write_data' as const, account_url: a.intent.account, entries: a.intent.items.map((h) => h.toLowerCase().replace(/^0x/, '')) };
  const created = await client.governance.create({ identity, operations: [op], signerKeyPage: page, signerPublicKey: a.signer.publicKey });
  if (created.signing_mode === 'provider' || !created.signing_data) {
    return { operationId: created.governance_op_id, ...(created.tx_hash ? { txHash: created.tx_hash } : {}), signedBy: 'provider', findings };
  }
  const summary = await checkGovernanceSigning(created.signing_data, { adiUrl: identity, operations: [op], signerPublicKey: a.signer.publicKey, signerKeyPage: page });
  const k = checkKernelSigningData(created.signing_data, a.intent, summary.hashes.transaction);
  const hash = String((created.signing_data as { hash_to_sign?: unknown }).hash_to_sign ?? '');
  const submitted = await client.governance.submitSignature(created.governance_op_id, { signature: a.signer.sign(hash), publicKey: a.signer.publicKey });
  return {
    txHash: (submitted as { tx_hash?: string }).tx_hash ?? k.txHash.slice(2),
    operationId: created.governance_op_id, signedBy: 'principal', findings, ...(k.memo ? { memo: k.memo } : {}), writeToState: k.writeToState,
  };
}
