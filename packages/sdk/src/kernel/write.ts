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
import { KERNEL_ERROR_CODES, encodeKernelHeader, kernelFail, kernelTxHash, type Hex } from './wire.js';
import type { KernelIntent } from './build.js';
import { kernelReviewRefuses, reviewKernelIntent, type KernelReviewContext, type KernelReviewFinding } from './review.js';
import { checkKernelIntentForA, type KernelAOptions } from './lightclient.js';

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

type Rec = Record<string, unknown>;
const HEADER_FIELDS = new Set(['principal', 'initiator', 'memo', 'metadata']);
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Check the gateway's signing data for a kernel intent beyond the generic data-write check: the header names only fields 1 to 4, the body
 * is a non-scratch WriteData, and the transaction hash recomputed from those bytes equals `expectedTxHash`.
 */
export function checkKernelSigningData(signingData: unknown, intent: KernelIntent, expectedTxHash: string): { memo?: string; writeToState: boolean; txHash: Hex } {
  const sd = isRec(signingData) ? signingData : {};
  const tx = isRec(sd.transaction) ? sd.transaction : kernelFail(KERNEL_ERROR_CODES.signing, 'signing data has no transaction');
  const header = isRec(tx.header) ? tx.header : kernelFail(KERNEL_ERROR_CODES.signing, 'transaction has no header');
  const body = isRec(tx.body) ? tx.body : kernelFail(KERNEL_ERROR_CODES.signing, 'transaction has no body');
  const extra = Object.keys(header).filter((k) => !HEADER_FIELDS.has(k) && header[k] !== undefined && header[k] !== null);
  if (extra.length) kernelFail(KERNEL_ERROR_CODES.header, `the gateway's transaction header carries ${extra.join(', ')}; a kernel intent carries none (D-2)`, { rule: 'D-2', fields: extra });
  if (body.type !== 'writeData') kernelFail(KERNEL_ERROR_CODES.signing, `the transaction is ${String(body.type)}, not writeData (D-1)`);
  if (body.scratch === true) kernelFail(KERNEL_ERROR_CODES.signing, 'the transaction writes a scratch entry (D-1)');
  const writeToState = body.writeToState === true;
  const memo = typeof header.memo === 'string' && header.memo ? header.memo : undefined;
  const metadata = typeof header.metadata === 'string' && header.metadata ? header.metadata : undefined;
  const initiator = typeof header.initiator === 'string' ? header.initiator : undefined;
  const headerBytes = encodeKernelHeader({
    principal: String(header.principal ?? ''),
    ...(initiator ? { initiator: initiator.startsWith('0x') ? initiator : '0x' + initiator } : {}),
    ...(memo ? { memo } : {}),
    ...(metadata ? { metadata: metadata.startsWith('0x') ? metadata : '0x' + metadata } : {}),
  });
  const txHash = kernelTxHash(headerBytes, intent.entryHash, writeToState);
  if (txHash.slice(2) !== String(expectedTxHash).toLowerCase().replace(/^0x/, '')) {
    kernelFail(KERNEL_ERROR_CODES.signing, 'the transaction does not hash, from a kernel header and the entry built here, to the hash returned: it carries something a kernel intent does not');
  }
  return { ...(memo ? { memo } : {}), writeToState, txHash };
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
