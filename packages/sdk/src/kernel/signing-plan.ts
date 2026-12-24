/**
 * What a kernel tool will sign, shown before it does: the transactions, the key pages that sign them, and who holds each account afterwards. All of it is read
 * from an Accumulate node that the caller names, or the SDK's own default. The gateway names a node too; a gateway could name its own, and so it is not asked.
 */
import { DEFAULT_ACCUMULATE_RPC } from '../defaults.js';
import type { KernelSigner } from './control.js';
import { accumulateNode, type AccumulateNode } from './node.js';
import type { ShownStep } from './setup-steps.js';
import { kernelFail } from './wire.js';

/** The caller was shown what would be signed and said no. */
export const KERNEL_SIGNING_DECLINED = 'SIGNING_DECLINED';
/** What was there when the plan was shown is not there any more. */
export const KERNEL_PLAN_CHANGED = 'KERNEL_PLAN_CHANGED';

export interface KernelHolder {
  /** A key book that can sign for the account. */
  book: string;
  /** Named by the account itself, and not only reached through a delegate of a page. */
  direct: boolean;
  pages: { url: string; need: number; keyHashes: string[]; delegates: string[] }[];
}
export interface KernelSigningPlan {
  /** The host of the Accumulate node all this was read from. */
  node: string;
  identity: string;
  /** The transactions, in order: the key pages that sign each here, whether it waits on Accumulate already, and who has to sign it elsewhere. */
  steps: ShownStep[];
  /** Which of the given keys sign, and as which page. */
  keys: { page: string; publicKeys: string[] }[];
  /** Who holds each account once all of it has run. */
  accounts: { url: string; holders: KernelHolder[] }[];
  /** Of a plan with one change (an own authority list): it is on Accumulate already, in this transaction, and waits: this one is signed, and no second one is made. */
  pending?: string;
  /** Key books whose holders have to sign elsewhere before all of it has run. */
  waitsFor?: string[];
  /** Chains for whose kernel account a registration is signed as well: that this organisation pays for it. */
  registers?: string[];
  /** Who says which keys are CERTEN's sponsor's, none of which may sign for the accounts: the gateway, or the caller with `sponsorKeyHashes`. */
  sponsorKeysFrom?: 'gateway' | 'caller';
}
/** Sees the plan before the first signature. Only `true` lets it be signed. */
export type BeforeKernelSign = (plan: KernelSigningPlan) => boolean | Promise<boolean>;

/** The node that says what is there. Never one that the gateway names. */
export const planNode = (p: { accumulateRpc?: string; fetch?: typeof fetch }): AccumulateNode => accumulateNode(p.accumulateRpc ?? DEFAULT_ACCUMULATE_RPC, p.fetch ? { fetch: p.fetch } : {});

/** Every key book that can sign for an account with these authorities, with its pages. */
export async function holdersOf(node: AccumulateNode, books: readonly string[]): Promise<KernelHolder[]> {
  const all = await node.signers(books);
  return [...books, ...[...all.books].filter((b) => !books.includes(b)).sort()].map((book) => ({
    book, direct: books.includes(book),
    pages: all.pages.filter((p) => p.url.slice(0, p.url.lastIndexOf('/')) === book).map((p) => ({ url: p.url, need: p.need, keyHashes: p.keys, delegates: p.delegates })),
  }));
}
export const keysOf = (page: string, signers: readonly KernelSigner[]): KernelSigningPlan['keys'][number] => ({ page, publicKeys: signers.map((s) => s.publicKey.toLowerCase()) });

/** Shows the plan, asks, and reads everything again: what is signed next is what was shown. Nothing to sign: nobody is asked. */
export async function approveKernelPlan(ask: BeforeKernelSign, read: () => Promise<KernelSigningPlan>): Promise<void> {
  const plan = await read();
  if (plan.steps.every((s) => s.signedBy.length === 0) && !plan.registers?.length) return;
  if (await ask(structuredClone(plan)) !== true) kernelFail(KERNEL_SIGNING_DECLINED, 'certen: signing declined by the caller. Nothing was signed.');
  if (JSON.stringify(await read()) !== JSON.stringify(plan)) {
    kernelFail(KERNEL_PLAN_CHANGED, `What would be signed is not any more what was shown: an account, a key book or a waiting transaction of ${plan.identity} has changed meanwhile. Nothing was signed; look at it again.`);
  }
}
