/** Reads accounts, key books and key pages from an Accumulate node, not from the gateway: what is signed next depends on them. */
import { keyHashesOf } from '../key-page.js';
import type { ControlPage, Signers } from './control.js';
import { kernelFail } from './wire.js';

export const KERNEL_ACCOUNT_UNREADABLE = 'KERNEL_ACCOUNT_UNREADABLE';
const MAX_BOOKS = 32;
const MAX_PAGES = 100;
const lower = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');

export interface AccumulateAccount {
  type?: string; url?: string; pageCount?: number; authDisabled?: boolean; keys?: unknown[]; acceptThreshold?: number; creditBalance?: number;
  authorities?: { url?: string; disabled?: boolean }[];
}

export interface AccumulateNode {
  /** Null: the node says there is no such account. Whatever else goes wrong is KERNEL_ACCOUNT_UNREADABLE. */
  account(url: string): Promise<AccumulateAccount | null>;
  /** How many entries a data account has. */
  entries(url: string): Promise<number>;
  signers(books: readonly string[]): Promise<Signers>;
}

const bad = (m: string): never => kernelFail(KERNEL_ACCOUNT_UNREADABLE, m);

export function pageOf(url: string, a: AccumulateAccount): ControlPage {
  const delegates = (a.keys ?? []).map((k) => (k as { delegate?: unknown } | null)?.delegate).filter((d): d is string => typeof d === 'string' && d !== '').map(lower);
  // A page that states no threshold needs one signature: that is how a new page is.
  return { url, need: Number(a.acceptThreshold ?? 1) || 1, keys: keyHashesOf(a), delegates, credits: Number(a.creditBalance ?? 0) };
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
      if (out.books.size > MAX_BOOKS || out.pages.length + count > MAX_PAGES) return bad(`more key books or pages can sign than can be checked (${url})`);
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

  return {
    account, signers,
    entries: async (url) => {
      const r = await ask(url, { queryType: 'data', range: { start: 0, count: 1 } });
      if (r === null) return 0;
      const n = Number(r.total ?? 0);
      return Number.isSafeInteger(n) && n >= 0 ? n : bad(`the node did not say how many entries ${url} has`);
    },
  };
}
