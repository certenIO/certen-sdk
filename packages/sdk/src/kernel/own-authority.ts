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
 * One thing does change, and `KernelOwnAuthority.followed` says so: a later change of the identity's authorities no longer reaches the account.
 */
import type { CertenClient } from '../client.js';
import { keyHashOf, type KernelSigner } from './control.js';
import { accumulateNode, type AccumulateNode } from './node.js';
import { KERNEL_AUTHORITY_REFUSED } from './lightclient.js';
import { act, there, type Party, type Run } from './setup-steps.js';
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
  accumulateRpc?: string;
  fetch?: typeof fetch;
  pollMs?: number;
  timeoutMs?: number;
  onStep?: (text: string) => void;
}

export interface KernelOwnAuthority {
  account: string;
  /** `already`: it had an enabled authority of its own, and nothing was signed. `waiting`: signed here, and `waitsFor` must sign `tx` too. */
  state: 'given' | 'already' | 'waiting';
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

export async function giveKernelOwnAuthority(client: CertenClient, a: KernelOwnAuthorityParams): Promise<KernelOwnAuthority> {
  const identity = lower(a.identity);
  const page = lower(a.page);
  const book = page.replace(/\/[1-9]\d*$/, '');
  const account = lower(a.account.includes('://') ? a.account : `${identity}/${a.account}`);
  if (!/^acc:\/\/[^/]+$/.test(identity) || book === page || !book.startsWith(`${identity}/`)) return refuse(account, `${a.page} is not a key page of the identity ${a.identity}.`);
  if (!account.startsWith(`${identity}/`) || /[?#@\s]|\/\//.test(account.slice('acc://'.length))) return refuse(account, `${a.account} is not an account of ${identity}.`);

  const node = accumulateNode(a.accumulateRpc ?? (await client.chains.list()).accumulate?.api ?? '', a.fetch ? { fetch: a.fetch } : {});
  const has = await listOf(node, account);
  if (has === null) return refuse(account, `${account} is not there.`);
  if (has.type !== 'dataAccount') return refuse(account, `${account} is a ${has.type}, not a data account.`);
  const enabled = has.list.filter((x) => !x.disabled).map((x) => x.url);
  if (enabled.length > 0) return { account, state: 'already', books: enabled };
  if (has.list.length > 0) return refuse(account, `${account} has authorities of its own and all are disabled, so it obeys none. To enable one is to decide who holds it: do that by name.`);

  const above = await obeyed(node, account);
  const off = above.list.filter((x) => x.disabled).map((x) => x.url);
  if (off.length > 0) return refuse(account, `${above.from} has a disabled authority (${off.join(', ')}). On ${account} it would be enabled, and hold more than today. Enable or remove it on ${above.from} first.`);
  const books = [...new Set(above.list.map((x) => x.url))];
  if (!books.includes(book)) return refuse(account, `${account} is held by ${books.join(', ')}, not by ${book}. The gateway could add ${book}, and it would hold more than today.`);

  // Which page of each book signs, with which keys. Settled for all before the first signature.
  const keys = [a.signer, ...(a.moreSigners ?? [])].filter((k, i, all) => all.findIndex((x) => lower(x.publicKey) === lower(k.publicKey)) === i);
  const parties: Party[] = [];
  const waitsFor: string[] = [];
  for (const b of [book, ...books.filter((x) => x !== book)]) {
    const pages = (await node.signers([b])).pages.filter((p) => p.url.slice(0, p.url.lastIndexOf('/')) === b && (b !== book || p.url === page));
    const able = pages.map((p) => ({ p, mine: keys.filter((k) => p.keys.includes(keyHashOf(k.publicKey))) })).find((x) => x.mine.length >= x.p.need && !x.p.barred && x.p.credits > 0);
    if (able) parties.push({ page: able.p.url, signers: able.mine.slice(0, able.p.need) });
    else if (b === book || !a.othersSignLater) {
      return kernelFail(KERNEL_AUTHORITY_SIGNERS_MISSING, `${b} holds ${account} and must sign too: ${pages.map((p) => `${p.need} of the keys on ${p.url}${p.barred ? ', which may not change authorities' : p.credits > 0 ? '' : ', which has no credits'}`).join(' or ') || `it has no page ${page}`}. Nothing was signed.`, { account, book: b });
    } else waitsFor.push(b);
  }

  const r: Run = { client, identity, pay: parties[0]!, poll: a.pollMs ?? 10_000, until: Date.now() + (a.timeoutMs ?? 30 * 60_000), step: a.onStep ?? (() => undefined) };
  const order = [book, ...books.filter((x) => x !== book)];
  const { tx } = await act(r, {
    operations: order.map((b) => ({ type: 'add_authority', authority_url: b, account_url: account })), expected: order.map((b) => ({ type: 'add_authority', authority_url: b })),
    principal: account, by: parties[0]!, also: parties.slice(1), kept: books,
  });
  const result = { account, books: order, followed: above.from, ...(tx ? { tx } : {}) };
  if (waitsFor.length > 0) {
    r.step(`${account}: signed; ${waitsFor.join(', ')} must sign too`);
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
