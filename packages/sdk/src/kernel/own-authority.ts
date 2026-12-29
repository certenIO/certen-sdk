/**
 * An own authority list for a data account that is there already, without a change of who controls it (C04 WP5).
 *
 * An account made without authorities obeys those of the nearest parent that has any. Verifier A certifies nothing of such an account (setup.ts). The
 * way out is one `UpdateAccountAuth` that names exactly the books it obeys today. Accumulate runs it only when each of them has signed (executor v2
 * update_account_auth.go: the present authorities, and every one that is added), so nobody gains the account and nobody loses it.
 *
 * Refused, because the account would obey others than today: a parent that has a disabled authority (the added one would be enabled), an account whose
 * identity's own book does not hold it (the gateway may add that book), and an account that has a list of its own with nothing enabled on it.
 *
 * What will be signed, and who holds the account afterwards, is shown first: `beforeSign` gets the plan, and without it the plan is the answer and nothing is
 * signed. The change may be waiting on Accumulate already, signed by some: then that transaction is signed, and a second one is never made.
 *
 * One thing does change, and `KernelOwnAuthority.followed` says so: a later change of the identity's authorities no longer reaches the account.
 */
import type { CertenClient } from '../client.js';
import { asOneWrite, type Left } from '../send-state.js';
import { keyHashOf, type KernelSigner } from './control.js';
import { furthest, votesOn, type AccumulateNode, type PendingTransaction } from './node.js';
import { KERNEL_AUTHORITY_REFUSED, kernelStateLengthProblem } from './lightclient.js';
import { act, cosign, GOES_ON, there, type Party, type Run, type Step } from './setup-steps.js';
import { approveKernelPlan, holdersOf, keysOf, planNode, type BeforeKernelSign, type KernelSigningPlan } from './signing-plan.js';
import { kernelFail } from './wire.js';

/** Not every book that holds the account can sign with the given keys. */
export const KERNEL_AUTHORITY_SIGNERS_MISSING = 'KERNEL_AUTHORITY_SIGNERS_MISSING';

export interface KernelOwnAuthorityParams {
  /** The identity, e.g. `acc://harbor.acme`, and the page of its book that signs, e.g. `acc://harbor.acme/book/1`. */
  identity: string;
  page: string;
  /** The data account: a name under the identity or its full URL. */
  account: string;
  signer: KernelSigner;
  /** Further keys: of the page that signs, and of every other book that holds the account. */
  moreSigners?: readonly KernelSigner[];
  /** Sign although a book cannot with the given keys. The transaction then waits for its holders (state `waiting`). Default false: refused, nothing signed. */
  othersSignLater?: boolean;
  /** Sees what will be signed and who holds the account afterwards. Only `true` lets it be signed. Without it nothing is, and the answer is the plan (`planned`). */
  beforeSign?: BeforeKernelSign;
  /** The Accumulate node that says who holds the account. Default: DEFAULT_ACCUMULATE_RPC. The one that the gateway names is never used. */
  accumulateRpc?: string;
  fetch?: typeof fetch;
  pollMs?: number;
  timeoutMs?: number;
  onStep?: (text: string) => void;
}

export interface KernelOwnAuthority {
  account: string;
  /**
   * `already`: it had an enabled authority of its own, and nothing was signed. `waiting`: signed here, now or before, and `waitsFor` must sign `tx` too.
   * `planned`: nothing was signed, and `plan` says what would be.
   */
  state: 'given' | 'already' | 'waiting' | 'planned';
  plan?: KernelSigningPlan;
  /** The books that hold it: before and after. */
  books: string[];
  /** The account whose authorities it obeyed until now. A change there no longer reaches it. */
  followed?: string;
  waitsFor?: string[];
  tx?: string;
}

interface Entry { url: string; disabled: boolean }
const lower = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');
const refuse = (account: string, why: string): never => kernelFail(KERNEL_AUTHORITY_REFUSED, `${why} Nothing was signed.`, { account });

async function listOf(node: AccumulateNode, url: string): Promise<{ type: string; list: Entry[] } | null> {
  const a = await node.account(url);
  if (a === null) return null;
  const list = (a.authorities ?? []).map((x) => ({ url: lower(x.url), disabled: x.disabled === true }));
  if (list.some((x) => x.url === '')) return refuse(url, `an authority of ${url} has no URL.`);
  return { type: String(a.type), list };
}

/** The nearest account above that has authorities, and these: what Accumulate's executor asks for an account that has none. */
async function obeyed(node: AccumulateNode, account: string): Promise<{ from: string; list: Entry[] }> {
  for (let at = account.slice(0, account.lastIndexOf('/')); at.length > 'acc://'.length; at = at.slice(0, at.lastIndexOf('/'))) {
    const up = await listOf(node, at);
    if (up === null) return refuse(account, `${at}, above ${account}, is not there, so it cannot be said who holds the account.`);
    if (up.list.length > 0) return { from: at, list: up.list };
  }
  return refuse(account, `no account above ${account} has an authority, so it cannot be said who holds it.`);
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

interface Judged { node: AccumulateNode; identity: string; account: string; followed: string; book: string; books: string[]; order: string[]; parties: Party[]; waitsFor: string[]; open: PendingTransaction | null }

/** The same change, waiting for signatures: these books added and nothing else. */
async function waiting(node: AccumulateNode, account: string, order: readonly string[]): Promise<PendingTransaction | null> {
  return (await furthest(node, (await node.pending(account)).filter((t) => {
    const ops = t.body.operations as { type?: unknown; authority?: unknown }[] | undefined;
    return t.principal === account && t.body.type === 'updateAccountAuth' && Array.isArray(ops) && ops.every((x) => x?.type === 'addAuthority') && same(ops.map((x) => lower(x.authority)), order);
  }))) ?? null;
}

/** What is there and what would be signed, by the rules of the file comment. Signs nothing. */
async function judge(a: KernelOwnAuthorityParams): Promise<Judged | KernelOwnAuthority> {
  const identity = lower(a.identity);
  const page = lower(a.page);
  const book = page.replace(/\/[1-9]\d*$/, '');
  const account = lower(a.account.includes('://') ? a.account : `${identity}/${a.account}`);
  if (!/^acc:\/\/[^/]+$/.test(identity) || book === page || !book.startsWith(`${identity}/`)) return refuse(account, `${a.page} is not a key page of the identity ${a.identity}.`);
  if (!account.startsWith(`${identity}/`) || /[?#@\s]|\/\//.test(account.slice('acc://'.length))) return refuse(account, `${a.account} is not an account of ${identity}.`);

  const node = planNode(a);
  const has = await listOf(node, account);
  if (has === null) return refuse(account, `${account} is not there.`);
  if (has.type !== 'dataAccount') return refuse(account, `${account} is a ${has.type}, not a data account.`);
  const enabled = has.list.filter((x) => !x.disabled).map((x) => x.url);
  const now = kernelStateLengthProblem(account, has.list);
  if (has.list.length > 0 && now) return refuse(account, `As it is, ${now}`);
  if (enabled.length > 0) return { account, state: 'already', books: enabled };
  if (has.list.length > 0) return refuse(account, `${account} has authorities of its own and all are disabled, so it obeys none. To enable one is to decide who holds it: do that by name.`);

  const above = await obeyed(node, account);
  const off = above.list.filter((x) => x.disabled).map((x) => x.url);
  if (off.length > 0) return refuse(account, `${above.from} has a disabled authority (${off.join(', ')}). On ${account} it would be enabled, and hold more than today. Enable or remove it on ${above.from} first.`);
  const books = [...new Set(above.list.map((x) => x.url))];
  if (!books.includes(book)) return refuse(account, `${account} is held by ${books.join(', ')}, not by ${book}. The gateway could add ${book}, and it would hold more than today.`);

  const order = [book, ...books.filter((x) => x !== book)];
  const length = kernelStateLengthProblem(account, order.map((url) => ({ url })));
  if (length) return refuse(account, `With authorities of its own, ${length}.`);
  const open = await waiting(node, account, order);

  // Which page of each book signs, with which keys. Settled for all before the first signature. What was signed before is not signed again, by a key or by a whole book.
  const keys = [a.signer, ...(a.moreSigners ?? [])].filter((k, i, all) => all.findIndex((x) => lower(x.publicKey) === lower(k.publicKey)) === i);
  const parties: Party[] = [];
  const waitsFor: string[] = [];
  let known = false;
  for (const b of order) {
    const pages = (await node.signers([b])).pages.filter((p) => p.url.slice(0, p.url.lastIndexOf('/')) === b && (b !== book || p.url === page));
    known ||= keys.some((k) => pages.some((p) => p.keys.includes(keyHashOf(k.publicKey))));
    if (open?.voted.has(b)) { parties.push({ page: pages[0]?.url ?? page, signers: [] }); continue; }
    const able = pages.map((p) => {
      const has = votesOn(open ?? undefined, p);
      return { p, unsure: has.unsure, left: Math.max(0, p.need - has.count), mine: keys.filter((k) => p.keys.includes(keyHashOf(k.publicKey)) && !has.keys.has(keyHashOf(k.publicKey))) };
    }).sort((x, y) => Number(x.left > 0) - Number(y.left > 0)).find((x) => x.left === 0 || (x.mine.length > 0 && x.mine.length + x.unsure >= x.left && !x.p.barred && x.p.credits > 0));
    if (able) parties.push({ page: able.p.url, signers: able.mine.slice(0, able.left), ...(able.unsure > 0 ? { unsure: true } : {}) });
    else if (b === book || !a.othersSignLater) {
      return kernelFail(KERNEL_AUTHORITY_SIGNERS_MISSING, `${b} holds ${account} and must sign too: ${pages.map((p) => `${p.need} of the keys on ${p.url}${p.barred ? ', which may not change authorities' : p.credits > 0 ? '' : ', which has no credits'}`).join(' or ') || `it has no page ${page}`}. Nothing was signed.`, { account, book: b });
    } else waitsFor.push(b);
  }
  if (!known) return kernelFail(KERNEL_AUTHORITY_SIGNERS_MISSING, `none of the given keys is on a page of ${order.join(' or ')}, which hold ${account}. Nothing was signed.`, { account });

  return { node, identity, account, followed: above.from, book, books, order, parties, waitsFor, open };
}

const operationsOf = (j: Judged) => j.order.map((b) => ({ type: 'add_authority', authority_url: b, account_url: j.account }));
async function planOf(j: Judged): Promise<KernelSigningPlan> {
  const signing = j.parties.filter((p) => p.signers.length > 0);
  return {
    node: j.node.host, identity: j.identity, steps: signing.length > 0 ? [{ operations: operationsOf(j), signedBy: signing.map((p) => p.page) }] : [],
    keys: signing.map((p) => keysOf(p.page, p.signers)), accounts: [{ url: j.account, holders: await holdersOf(j.node, j.order) }],
    ...(j.open ? { pending: j.open.hash } : {}), ...(j.waitsFor.length > 0 ? { waitsFor: j.waitsFor } : {}),
  };
}

export function giveKernelOwnAuthority(client: CertenClient, a: KernelOwnAuthorityParams): Promise<KernelOwnAuthority> {
  return asOneWrite((left) => giveKernelOwnAuthoritySteps(client, a, left), GOES_ON);
}
async function giveKernelOwnAuthoritySteps(client: CertenClient, a: KernelOwnAuthorityParams, left: Left): Promise<KernelOwnAuthority> {
  const j = await judge(a);
  if ('state' in j) return j;
  const { node, identity, account, books, order, parties, waitsFor, open } = j;
  const above = { from: j.followed };
  if (!a.beforeSign) return { account, state: 'planned', books: order, followed: above.from, ...(waitsFor.length > 0 ? { waitsFor } : {}), ...(open ? { tx: open.hash } : {}), plan: await planOf(j) };
  await approveKernelPlan(a.beforeSign, async () => {
    const now = await judge(a);
    return 'state' in now ? { node: node.host, identity, steps: [], keys: [], accounts: [] } : planOf(now);
  });

  const r: Run = { client, left, node, identity, pay: parties[0]!, poll: a.pollMs ?? 10_000, until: Date.now() + (a.timeoutMs ?? 30 * 60_000), step: a.onStep ?? (() => undefined) };
  const step: Step = { operations: operationsOf(j), expected: order.map((b) => ({ type: 'add_authority', authority_url: b })), principal: account, by: parties[0]!, also: parties.slice(1), kept: books };
  if (open) await cosign(r, step, open.hash, parties);
  const tx = open ? open.hash : (await act(r, step)).tx;
  const result = { account, books: order, followed: above.from, ...(tx ? { tx } : {}) };
  if (waitsFor.length > 0) {
    r.step(`${account}: signed; ${waitsFor.join(', ')} must sign ${tx ?? 'it'} too`);
    return { ...result, state: 'waiting', waitsFor };
  }
  const now = await there(r, `The authorities of ${account}`, tx, async () => { const x = await listOf(node, account); return x && x.list.length > 0 ? x.list : null; });
  if (now.some((x) => x.disabled) || !same(now.map((x) => x.url), order)) {
    return kernelFail(KERNEL_AUTHORITY_REFUSED, `${account} now obeys ${now.map((x) => x.url + (x.disabled ? ' (disabled)' : '')).join(', ')}, and not ${order.join(', ')}. Send its kernel account nothing, and look into this.`, { account });
  }
  // Changed while this was signed: the account has the list of before, and only a person can say which one is meant.
  const later = (await obeyed(node, account)).list;
  if (later.some((x) => x.disabled) || !same([...new Set(later.map((x) => x.url))], books)) {
    return kernelFail(KERNEL_AUTHORITY_REFUSED, `${account} obeys ${order.join(', ')} by its own list now, but ${above.from} has changed its authorities meanwhile and that did not reach the account. Compare the two.`, { account });
  }
  r.step(`${account}: obeys ${order.join(', ')} by its own list`);
  return { ...result, state: 'given' };
}
