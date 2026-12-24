/** Reads accounts, key books and key pages from an Accumulate node, not from the gateway: what is signed next depends on them. */
import { keyHashesOf } from '../key-page.js';
import { KERNEL_ACCOUNT_LIMITS, KERNEL_TOO_MANY_KEYS, keyHashOf, type ControlPage, type Signers } from './control.js';
import { kernelFail } from './wire.js';

export const KERNEL_ACCOUNT_UNREADABLE = 'KERNEL_ACCOUNT_UNREADABLE';
const lower = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');

export interface AccumulateAccount {
  type?: string; url?: string; pageCount?: number; authDisabled?: boolean; keys?: unknown[]; acceptThreshold?: number; responseThreshold?: number; creditBalance?: number;
  transactionBlacklist?: unknown;
  authorities?: { url?: string; disabled?: boolean }[];
}

/** A transaction that waits for signatures on an account: the keys whose votes count on it now, by key page, and the key books that have voted for it. */
export interface PendingTransaction { hash: string; principal: string; body: Record<string, unknown>; signed: Map<string, Set<string>>; voted: Set<string> }

export interface AccumulateNode {
  /** Which node this is, without the rest of its address, which may hold a key. */
  host: string;
  /** What waits for signatures on this account. */
  pending(url: string): Promise<PendingTransaction[]>;
  /** Null: the node says there is no such account. Whatever else goes wrong is KERNEL_ACCOUNT_UNREADABLE. */
  account(url: string): Promise<AccumulateAccount | null>;
  /** How many entries a data account has. */
  entries(url: string): Promise<number>;
  signers(books: readonly string[]): Promise<Signers>;
}

const bad = (m: string): never => kernelFail(KERNEL_ACCOUNT_UNREADABLE, m);

/**
 * A key page as the gateway's judge reads it (api-gateway account-facts.ts): each entry is one vote, kept by its key or by its book; the larger of the
 * accept and response thresholds; a threshold that is not a number is no number (and so no page that can sign); barred when its transactionBlacklist
 * names UpdateKeyPage or UpdateAccountAuth, the only two Accumulate knows (protocol/access_control.go). Another word there cannot be judged.
 */
export function pageOf(url: string, a: AccumulateAccount): ControlPage {
  const list = Array.isArray(a.keys) ? a.keys : [];
  const entries = list.map((k) => {
    const key = keyHashesOf({ keys: [k] })[0];
    const d = (k as { delegate?: unknown } | null)?.delegate;
    const delegate = typeof d === 'string' && d !== '' ? lower(d) : undefined;
    if (key === undefined && delegate === undefined) return bad(`an entry of ${url} is neither a key nor a key book`);
    return { ...(key !== undefined ? { key } : {}), ...(delegate !== undefined ? { delegate } : {}) };
  });
  const blacklist = a.transactionBlacklist ?? [];
  if (!Array.isArray(blacklist) || blacklist.some((t) => !['updatekeypage', 'updateaccountauth'].includes(String(t).toLowerCase()))) {
    return bad(`the transactionBlacklist of ${url} names what Accumulate does not know: ${JSON.stringify(blacklist).slice(0, 80)}`);
  }
  return {
    // A page that states no threshold needs one signature: that is how a new page is.
    url, need: Math.max(1, Number(a.acceptThreshold ?? 1), Number(a.responseThreshold ?? 1)),
    keys: [...new Set(entries.flatMap((e) => (e.key ? [e.key] : [])))], delegates: [...new Set(entries.flatMap((e) => (e.delegate ? [e.delegate] : [])))],
    entries, barred: blacklist.length > 0, credits: Number(a.creditBalance ?? 0),
  };
}

/**
 * One record of a pending query. `historical` stands on a vote of a key in two cases (accumulate v1.4.6, execute/v2/block/sig_common.go): a change of the page has
 * voided it, or its book has reached the threshold and has sent its own vote, after which the votes of the keys are cleared. In the second case only, the
 * `authority` signature of the book is in the set of the principal. Kermit lists that one without the flag; it counts
 * either way, since a book votes once. One with a delegator is the vote of a delegate for a page, not of a book for the transaction.
 */
export function readPending(x: any, account: string): PendingTransaction { // eslint-disable-line @typescript-eslint/no-explicit-any
  const hash = /^acc:\/\/([0-9a-f]{64})@/i.exec(String(x?.id))?.[1]?.toLowerCase();
  const t = x?.message?.transaction as { header?: { principal?: unknown }; body?: Record<string, unknown> } | undefined;
  if (!hash || !t?.header?.principal || !t.body) return bad(`a transaction that waits on ${account} cannot be read`);
  const principal = lower(t.header.principal);
  const signed = new Map<string, Set<string>>();
  const voted = new Set<string>();
  for (const set of (x.signatures?.records ?? []) as Record<string, any>[]) {
    const at = lower(set?.account?.url);
    for (const m of (set?.signatures?.records ?? []) as Record<string, any>[]) {
      let s = m?.message?.signature as { type?: unknown; signature?: unknown; publicKey?: unknown; authority?: unknown; delegator?: unknown[]; vote?: unknown } | undefined;
      if (s?.type === 'authority') {
        if (at === principal && !s.delegator?.length && (s.vote ?? 'accept') === 'accept') voted.add(lower(s.authority));
        continue;
      }
      if (m?.historical === true) continue;
      while (s && typeof s.signature === 'object' && s.signature !== null) s = s.signature as typeof s;
      if (typeof s?.publicKey !== 'string' || !/^[0-9a-f]{64}$/i.test(s.publicKey)) continue;
      signed.set(at, (signed.get(at) ?? new Set()).add(keyHashOf(s.publicKey)));
    }
  }
  return { hash, principal, body: t.body, signed, voted };
}

/** Of several copies of one change, the one that is nearest to its end. */
export function furthest(all: readonly PendingTransaction[]): PendingTransaction | undefined {
  const votes = (t: PendingTransaction): number => [...t.signed.values()].reduce((n, x) => n + x.size, 0);
  return [...all].sort((a, b) => b.voted.size - a.voted.size || votes(b) - votes(a) || (a.hash < b.hash ? -1 : 1))[0];
}

export function accumulateNode(rpc: string, o: { fetch?: typeof fetch; timeoutMs?: number } = {}): AccumulateNode {
  let endpoint: URL;
  try { endpoint = new URL(rpc); } catch { return bad(`${JSON.stringify(rpc)} is not the URL of an Accumulate node`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && local)) bad(`the Accumulate endpoint must be https (http only on localhost): ${rpc}`);

  async function ask(scope: string, query?: object): Promise<Record<string, unknown> | null> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), o.timeoutMs ?? 10_000);
    let body: { result?: Record<string, unknown>; error?: { code?: unknown; message?: unknown } };
    try {
      const res = await (o.fetch ?? fetch)(endpoint.toString(), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: stop.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'query', params: { scope, ...(query ? { query } : {}) } }),
      });
      const text = await res.text();
      if (text.length > 1_000_000) return bad(`the answer for ${scope} is too large`);
      if (!res.ok && !text.startsWith('{')) return bad(`the Accumulate node answered HTTP ${res.status} for ${scope}`);
      body = JSON.parse(text);
    } catch (e) {
      if ((e as { code?: string })?.code === KERNEL_ACCOUNT_UNREADABLE) throw e;
      return bad(`${scope} could not be read: ${stop.signal.aborted ? 'no answer in time' : e instanceof Error ? e.message : String(e)}`);
    } finally { clearTimeout(timer); }
    if (body?.error) {
      if (body.error.code === -33404 || /\bnot found\b/i.test(String(body.error.message))) return null;
      return bad(`the node could not read ${scope}: ${String(body.error.message ?? body.error.code)}`);
    }
    return body?.result ?? bad(`the node gave no record for ${scope}`);
  }

  async function account(url: string): Promise<AccumulateAccount | null> {
    const r = await ask(url);
    if (r === null) return null;
    const a = r.account as AccumulateAccount | undefined;
    if (!a || typeof a !== 'object' || lower(a.url) !== lower(url)) return bad(`the node answered for ${JSON.stringify(a?.url)}, not for ${url}`);
    // An account whose authority is switched off as a whole: none of its books counts.
    return a.authDisabled === true ? { ...a, authorities: (a.authorities ?? []).map((x) => ({ ...x, disabled: true })) } : a;
  }

  async function signers(first: readonly string[]): Promise<Signers> {
    const out: Signers = { books: new Set(), pages: [] };
    const todo = first.map(lower);
    for (let url = todo.pop(); url !== undefined; url = todo.pop()) {
      if (out.books.has(url)) continue;
      out.books.add(url);
      const book = await account(url);
      if (book?.type !== 'keyBook') return bad(`${url} is not a key book that can be read`);
      const count = Number(book.pageCount);
      if (!Number.isInteger(count) || count < 1) return bad(`${url} does not say how many pages it has`);
      // One side alone past the limits the gateway checks for both accounts together: the same refusal as kernelLimitProblem, before anything is signed.
      if (out.books.size > KERNEL_ACCOUNT_LIMITS.books || out.pages.length + count > KERNEL_ACCOUNT_LIMITS.pages) {
        const over = out.books.size > KERNEL_ACCOUNT_LIMITS.books ? `more than ${KERNEL_ACCOUNT_LIMITS.books} key books` : `more than ${KERNEL_ACCOUNT_LIMITS.pages} key pages`;
        return kernelFail(KERNEL_TOO_MANY_KEYS, `The account can be signed for by ${over} (reached at ${url}), more than CERTEN checks, so the kernel order would be refused (too_many_keys). Use fewer books, pages or keys. Nothing was signed.`);
      }
      todo.push(...(book.authorities ?? []).map((a) => lower(a.url)).filter((u) => u !== ''));
      for (let n = 1; n <= count; n++) {
        const p = await account(`${url}/${n}`);
        if (p?.type !== 'keyPage') return bad(`${url}/${n} is not a key page that can be read`);
        const page = pageOf(`${url}/${n}`, p);
        out.pages.push(page);
        todo.push(...page.delegates);
      }
    }
    return out;
  }

  async function pending(url: string): Promise<PendingTransaction[]> {
    const out: PendingTransaction[] = [];
    for (let start = 0, total = 1; start < total;) {
      const r = await ask(url, { queryType: 'pending', range: { start, count: 20, expand: true } });
      if (r === null) return out;
      const records = (r.records ?? []) as Record<string, any>[];
      total = Number(r.total ?? 0);
      if (!Array.isArray(records) || !Number.isSafeInteger(total) || (records.length === 0 && start < total)) return bad(`the node did not say what waits on ${url}`);
      out.push(...records.map((x) => readPending(x, url)));
      start += records.length;
    }
    return out;
  }

  return {
    host: endpoint.host, account, signers, pending,
    entries: async (url) => {
      const r = await ask(url, { queryType: 'data', range: { start: 0, count: 1 } });
      if (r === null) return 0;
      const n = Number(r.total ?? 0);
      return Number.isSafeInteger(n) && n >= 0 ? n : bad(`the node did not say how many entries ${url} has`);
    },
  };
}
