/**
 * One step of a kernel account's set-up: opened through the gateway's governance route, rebuilt and matched to what was asked for, signed by as many
 * keys as its book needs, by a second book where Accumulate asks for one, and then looked for on Accumulate.
 */
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import { checkGovernanceSigning, type ExpectedOperation } from '../signing-check.js';
import { kernelFail } from './wire.js';
import { KERNEL_SETUP_WAITING, type KernelSigner } from './control.js';

export interface Party { page: string; signers: readonly KernelSigner[] }
export interface Run {
  client: CertenClient;
  identity: string;
  pay: Party;
  poll: number;
  until: number;
  step: (text: string) => void;
}
export interface Step {
  /** Sent to the gateway, and what the transaction it returns must be. */
  operations: Record<string, unknown>[];
  expected: ExpectedOperation[];
  /** The account the transaction is written to, exactly. */
  principal: string;
  by: Party;
  /** A second book that must sign the same transaction, or several. */
  also?: Party | readonly Party[];
  pageUrl?: string;
  /** Books that govern the account already, which the gateway may name again so that they stay. */
  kept?: string[];
}
export interface Signed { tx?: string; signedBy: 'principal' | 'provider' }

export const pause = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
const hashIn = (tx: unknown): string | undefined => /[0-9a-f]{64}/i.exec(String(tx ?? ''))?.[0]?.toLowerCase();

/** What the gateway answers while a transaction that was just sent is not to be seen yet, or its account is busy. */
const notYet = (e: unknown): boolean => e instanceof CertenError && (e.status >= 500 || e.status === 404 || e.code === 'ACCOUNT_BUSY');

export async function act(r: Run, s: Step): Promise<Signed> {
  const context = { adiUrl: r.identity, principal: s.principal, operations: s.expected, ...(s.kept ? { pinnedAuthorities: s.kept } : {}) };
  const first = s.by.signers[0]!;
  const made = await r.client.governance.create({
    identity: r.identity, operations: s.operations, ...(s.pageUrl ? { keyPageUrl: s.pageUrl } : {}), signerKeyPage: s.by.page, signerPublicKey: first.publicKey,
  });
  // An identity whose key CERTEN keeps: the gateway has signed as its page.
  const byGateway = made.signing_mode === 'provider' || !made.signing_data;
  let tx = made.tx_hash;
  if (!byGateway) {
    const seen = await checkGovernanceSigning(made.signing_data, { ...context, signerPublicKey: first.publicKey, signerKeyPage: s.by.page });
    const sent = await r.client.governance.submitSignature(made.governance_op_id, { signature: await first.sign(seen.hashes.toSign), publicKey: first.publicKey });
    tx = sent.tx_hash ?? seen.hashes.transaction;
    await more(r, s, seen.hashes.transaction, context, [...s.by.signers.slice(1).map((k) => [s.by.page, k] as const), ...second(s)]);
  } else if (second(s).length > 0) await more(r, s, hashIn(tx), context, second(s));
  return { ...(tx ? { tx } : {}), signedBy: byGateway ? 'provider' : 'principal' };
}

/** Signs a transaction that waits on Accumulate already, with each of these keys: after it is rebuilt and matched to the step, as a new one is. */
export async function cosign(r: Run, s: Step, transaction: string, parties: readonly Party[]): Promise<void> {
  await more(r, s, transaction, { adiUrl: r.identity, principal: s.principal, operations: s.expected, ...(s.kept ? { pinnedAuthorities: s.kept } : {}) }, parties.flatMap((p) => p.signers.map((k) => [p.page, k] as const)));
}

const second = (s: Step) => [s.also ?? []].flat().flatMap((p: Party) => p.signers.map((k) => [p.page, k] as const));

/** Further signatures of the same transaction. Each signer sees the change itself again: the first signature may have been the gateway's own. */
async function more(r: Run, s: Step, hash: string | undefined, context: Parameters<typeof checkGovernanceSigning>[1], keys: (readonly [string, KernelSigner])[]): Promise<void> {
  if (keys.length > 0 && !hash) kernelFail(KERNEL_SETUP_WAITING, `the gateway did not name the transaction that ${second(s)[0]?.[0] ?? s.by.page} must sign too; the same call tries it again`);
  for (const [page, key] of keys) {
    for (let n = 1; ; n++) {
      try {
        const open = await r.client.sign.create({ type: 'pending_tx', targetId: hash!, identity: r.identity, signerUrl: page, publicKey: key.publicKey, vote: 'approve' });
        const seen = await checkGovernanceSigning(open.signing_data, { ...context, signerPublicKey: key.publicKey, signerKeyPage: page }, { transactionHash: hash! });
        await r.client.sign.submitSignature(open.sign_request_id, { signature: await key.sign(seen.hashes.toSign), publicKey: key.publicKey });
        break;
      } catch (e) {
        if (!notYet(e) || n >= 12 || Date.now() >= r.until) throw e;
        await pause(r.poll);
      }
    }
  }
}

/** Looks until what a step made is there. */
export async function there<T>(r: Run, what: string, tx: string | undefined, look: () => Promise<T | null>): Promise<T> {
  for (;;) {
    const t = await look();
    if (t !== null) return t;
    if (Date.now() >= r.until) {
      return kernelFail(KERNEL_SETUP_WAITING, `${what}: signed and not on Accumulate yet${tx ? ` (transaction ${tx})` : ''}. It waits for its block or for further signatures. The same call goes on from here.`, tx ? { transaction: tx } : undefined);
    }
    await pause(r.poll);
  }
}
