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
import { CertenError } from '../errors.js';
import { checkGovernanceSigning } from '../signing-check.js';
import type { PrincipalSigner } from '../principal-entries.js';
import { KERNEL_ERROR_CODES, kernelFail } from './wire.js';
import { checkKernelSigningData } from './signing.js';
import { checkKernelHeaderFields, type KernelIntent } from './build.js';
import { checkParameters } from '../parameters.js';
import { describeControlVoids, describeKernelControl, describeUnseenVoids, type ControlVoidsShown, kernelReviewRefuses, reviewKernelIntent, type KernelReviewContext, type KernelReviewFinding } from './review.js';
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
  /** What the gateway said of the operation once it had the signature. A key book that needs more signatures still waits for them. */
  status?: string;
  /** Of a CONTROL: the payments that the gateway lists as void with it; null when it lists none in a form that can be read. */
  voidedPayments?: string[] | null;
}

/**
 * Send a request that CERTEN may sign at once with the key it keeps (`POST /v1/governance`, `POST /v1/sign`). For a change of who controls a kernel account the gateway refuses the first
 * time (`CONTROL_VOIDS_UNSEEN`) and says which payments it voids. `ask` is asked with that; after a yes the request goes again with exactly the payments that were shown. When one more
 * payment came in between, the new list is shown and `ask` is asked again. Without `ask` the refusal is thrown as it came: nothing answers for the caller. `describe` puts what the
 * gateway says in words (`describeUnseenVoids`).
 */
export async function sendWithVoidsSeen<T>(
  send: (seen: string[] | undefined) => Promise<T>, ask: ((voids: ControlVoidsShown) => boolean | Promise<boolean>) | undefined, describe: (said: unknown) => ControlVoidsShown = describeUnseenVoids,
): Promise<{ answer: T; shown: ControlVoidsShown | null }> {
  let shown: ControlVoidsShown | null = null;
  for (;;) {
    const seen: string[] | undefined = shown === null ? undefined : shown.payments ?? [];
    try {
      return { answer: await send(seen), shown };
    } catch (err) {
      if (!(err instanceof CertenError) || err.code !== 'CONTROL_VOIDS_UNSEEN' || !ask) throw err;
      const next = describe((err.body as { control_voids?: unknown } | null | undefined)?.control_voids);
      // Refused again without anything new to show: asking once more would never end.
      if (seen && (next.payments ?? []).every((h) => seen.includes(h))) throw err;
      if (!(await ask(next))) throw new CertenError('certen: signing was declined. Nothing was signed.', 0, 'SIGNING_DECLINED');
      shown = next;
    }
  }
}

/**
 * What a header of `intent` says must be in what is written, or it is refused before anything is sent: this way (`POST /v1/governance`, write_data) has no place for
 * further approvers, and none for the order of the legs or the claims, which stand in the header's metadata.
 */
function checkWritable(intent: KernelIntent): void {
  checkKernelHeaderFields(intent.header, intent.account);
  if (intent.header.metadata !== undefined && intent.header.metadata !== null) {
    kernelFail(KERNEL_ERROR_CODES.header, 'this kernel intent has metadata in its header (the order of its legs, or what it claims), and this way of writing it has no place for that: it would run without. Nothing was sent. Pay with execute.send or transaction.create, which take an order and claims', { rule: 'metadata', fields: ['metadata'] });
  }
}

/**
 * Have the gateway prepare a kernel intent, and check what it returns. Where CERTEN keeps the key, a change of control is refused with `CONTROL_VOIDS_UNSEEN` until
 * `controlVoidsSeen` names the payments that the person was shown. Nothing is signed here; but a gateway that holds the key signs at once, so review and ask
 * first. `check` refuses signing data that is anything else than this intent.
 */
export async function openKernelIntent(client: CertenClient, a: { intent: KernelIntent; identity: string; page: string; signerPublicKey: string; controlVoidsSeen?: readonly string[] }) {
  checkWritable(a.intent);
  const identity = a.identity.toLowerCase().replace(/\/+$/, '');
  const page = a.page.toLowerCase();
  const op = { type: 'write_data' as const, account_url: a.intent.account, entries: a.intent.items.map((h) => h.toLowerCase().replace(/^0x/, '')) };
  const created = await client.governance.create({ identity, operations: [op], signerKeyPage: page, signerPublicKey: a.signerPublicKey, ...(a.controlVoidsSeen ? { controlVoidsSeen: a.controlVoidsSeen } : {}) });
  return {
    created,
    check: async () => {
      const summary = await checkGovernanceSigning(created.signing_data, { adiUrl: identity, operations: [op], signerPublicKey: a.signerPublicKey, signerKeyPage: page });
      return { summary, ...checkKernelSigningData(created.signing_data, a.intent, summary.hashes.transaction) };
    },
  };
}

/** The review, and verifier A's limits when the intent is meant for it: nothing reaches the gateway that either refuses. */
function checked(a: { intent: KernelIntent; review?: KernelReviewContext; lightClient?: KernelAOptions }): KernelReviewFinding[] {
  checkWritable(a.intent);
  if (a.lightClient) checkKernelIntentForA(a.intent, { ...(a.review?.now !== undefined ? { now: a.review.now } : {}), ...(a.review?.accountAuthorities ? { accountAuthorities: a.review.accountAuthorities } : {}), ...a.lightClient });
  const findings = reviewKernelIntent(a.intent, a.review ?? {});
  if (kernelReviewRefuses(findings)) {
    kernelFail(KERNEL_ERROR_CODES.refused, `the review refuses this kernel intent: ${findings.filter((f) => f.level === 'refuse').map((f) => `${f.rule}: ${f.message}`).join(' | ')}`, { findings });
  }
  return findings;
}

/**
 * Review, then sign and submit a kernel intent with the principal's key through the gateway's governance write_data route.
 * `identity` is the ADI the data account belongs to; `page` the signing key page. `lightClient` (verifier A's options, `KernelAOptions`):
 * when given, `checkKernelIntentForA` must pass first (KERNEL_A_REFUSED otherwise). `beforeSign` is asked before anything reaches the gateway,
 * which may sign itself: `text` is a CONTROL's changes in plain words (empty for a payment). Without a yes, `SIGNING_DECLINED`. The checks then run again.
 * `beforeVoids`, for a CONTROL: what it voids in plain words, asked once the gateway has said which payments that are and before any key signs, also the one that CERTEN keeps; when that
 * list grows meanwhile, it is asked again. Without a yes, `SIGNING_DECLINED`: nothing is signed. Without `beforeVoids` a change that CERTEN would sign ends in `CONTROL_VOIDS_UNSEEN`.
 */
export async function writeKernelIntent(client: CertenClient, a: { intent: KernelIntent; identity: string; page: string; signer: Pick<PrincipalSigner, 'publicKey'> & { sign: (hashHex: string) => string | Promise<string> }; review?: KernelReviewContext; lightClient?: KernelAOptions; beforeVoids?: (voids: { lines: string[]; payments: string[] | null }) => boolean | Promise<boolean>; beforeSign?: (seen: { text: string[]; findings: KernelReviewFinding[] }) => boolean | Promise<boolean> }): Promise<KernelWriteResult> {
  checkParameters('a kernel intent to write', a, { intent: 0, identity: 0, page: 0, signer: 0, review: 0, lightClient: 1, beforeVoids: 1, beforeSign: 1 });
  let findings = checked(a);
  if (a.beforeSign) {
    if (!(await a.beforeSign({ text: describeKernelControl(a.intent, a.review?.release), findings }))) throw new CertenError('certen: signing was declined. Nothing was signed or sent.', 0, 'SIGNING_DECLINED');
    // A person may take their time, and the window does not wait.
    findings = checked(a);
  }
  const { answer: { created, check }, shown } = await sendWithVoidsSeen((seen) => {
    // The answer may have taken its time too.
    if (seen) findings = checked(a);
    return openKernelIntent(client, { intent: a.intent, identity: a.identity, page: a.page, signerPublicKey: a.signer.publicKey, ...(seen ? { controlVoidsSeen: seen } : {}) });
  }, a.intent.kind === 'control' ? a.beforeVoids : undefined, (said) => describeControlVoids(a.intent, said));
  if (created.signing_mode === 'provider' || !created.signing_data) {
    return { operationId: created.governance_op_id, ...(created.tx_hash ? { txHash: created.tx_hash } : {}), signedBy: 'provider', findings, ...(shown ? { voidedPayments: shown.payments } : {}) };
  }
  // The hash that is signed is the one recomputed here, never a field of the answer.
  const k = await check();
  const voids = describeControlVoids(a.intent, created.signing_data.control_voids);
  if (a.intent.kind === 'control' && a.beforeVoids && !(await a.beforeVoids(voids))) {
    throw new CertenError('certen: signing was declined. The change is prepared at the gateway, and nothing was signed.', 0, 'SIGNING_DECLINED');
  }
  const submitted = await client.governance.submitSignature(created.governance_op_id, { signature: await a.signer.sign(k.summary.hashes.toSign), publicKey: a.signer.publicKey });
  return {
    txHash: (submitted as { tx_hash?: string }).tx_hash ?? k.txHash.slice(2), ...(typeof submitted.status === 'string' ? { status: submitted.status } : {}),
    operationId: created.governance_op_id, signedBy: 'principal', findings, ...(a.intent.kind === 'control' ? { voidedPayments: voids.payments } : {}), ...(k.memo ? { memo: k.memo } : {}), writeToState: k.writeToState,
  };
}
