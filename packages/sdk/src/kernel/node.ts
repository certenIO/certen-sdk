/** Reads accounts, key books and key pages from an Accumulate node, not from the gateway: what is signed next depends on them. */
import { accumulateEndpoint, withoutAddress } from '../accumulate-endpoint.js';
import { keyHashesOf } from '../key-page.js';
import { entriesOf, KERNEL_ACCOUNT_LIMITS, KERNEL_TOO_MANY_KEYS, keyHashOf, type ControlPage, type Signers } from './control.js';
import { kernelFail } from './wire.js';
import { partitionByTable } from './partition.js';

export const KERNEL_ACCOUNT_UNREADABLE = 'KERNEL_ACCOUNT_UNREADABLE';
const lower = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');

export interface AccumulateAccount {
  type?: string; url?: string; pageCount?: number; authDisabled?: boolean; keys?: unknown[]; acceptThreshold?: number; responseThreshold?: number; creditBalance?: number; version?: number;
  transactionBlacklist?: unknown;
  authorities?: { url?: string; disabled?: boolean }[];
}

/** What was said yes with for a key page: keys, each with the versions of the page it was given to, and delegates. */
export interface PageVotes { keys: Map<string, Set<number>>; delegates: Set<string> }
/** A transaction that waits for signatures on an account: the votes given for each key page (`votesOn` says which count), and the key books that have voted for it. */
export interface PendingTransaction { hash: string; principal: string; body: Record<string, unknown>; signed: Map<string, PageVotes>; voted: Set<string>; /** The node did not say who has signed it. */ unsaid?: true; /** What its header has besides `OWN_HEADER`. */ extra: { name: string; value: unknown }[] }

/**
 * What the header of every step of these set-ups has. Whatever else stands in one (holdUntil, expire, authorities, a memo, or what nobody knows yet) was put there by
 * somebody else. The one exception is the bridge's own memo, and only where it needs one: principal and initiator alone are exactly 64 bytes for a URL of 29
 * characters, and from KourouPatch1 on Accumulate refuses a header of that length.
 */
const OWN_HEADER = ['principal', 'initiator'];
const SIZE_MEMO = 'CERTEN';
const needsMemo = (principal: unknown): boolean => typeof principal === 'string' && new TextEncoder().encode(principal).length === 29;
export const extraOf = (header: object): { name: string; value: unknown }[] => Object.entries(header)
  .filter(([name, value]) => !OWN_HEADER.includes(name) && !(name === 'memo' && value === SIZE_MEMO && needsMemo((header as { principal?: unknown }).principal)))
  .map(([name, value]) => ({ name, value }));

export interface AccumulateNode {
  /** Which node this is, without the rest of its address, which may hold a key. */
  host: string;
  /** What waits for signatures on this account. Anybody can put a transaction there; `signed` and `voted` say who has said yes to it. */
  pending(url: string): Promise<PendingTransaction[]>;
  /** The first `most` of them, and how many there are. */
  pendingUpTo(url: string, most: number): Promise<{ list: PendingTransaction[]; total: number }>;
  /** The KourouPatch level that Accumulate runs at on this partition, by the partition's own ledger; 0 before the first. Null: that could not be read, and `why` says what was wrong. */
  updateLevel(partition: string): Promise<{ level: number | null; why?: string }>;
  /** Null: the node says there is no such account. Whatever else goes wrong is KERNEL_ACCOUNT_UNREADABLE. */
  account(url: string): Promise<AccumulateAccount | null>;
  /** How many entries a data account has. */
  entries(url: string): Promise<number>;
  signers(books: readonly string[]): Promise<Signers>;
  /** The partition that this account is on, by the routing table of the node. */
  partition(url: string): Promise<string>;
  /** The newest transactions of the account's main chain, no more than `most`, oldest first, and how many there are. An account that is not there has none. */
  newest(url: string, most: number): Promise<{ list: { hash: string; transaction: Record<string, unknown> }[]; total: number }>;
  /** Every transaction of the account's main chain with its signatures, as the node gives them, and the time of the node's last block (null: it does not say). Refused when there are more than `most`. */
  mainChain(url: string, most: number): Promise<{ records: unknown[]; asOf: number | null }>;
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
    entries, barred: blacklist.length > 0, credits: Number(a.creditBalance ?? 0), ...(a.version !== undefined ? { version: Number(a.version) } : {}),
  };
}

/**
 * The votes that count for a page as it is now, by the rule of the gateway (last-signature.ts): that of a key that is on the page and has signed for this very
 * version of it, and that of a delegate that is on the page. An older vote of a key is still listed as active until somebody signs for the newer page, and is
 * dropped then. An entry of the page is one vote, however it was given.
 *
 * The word of a delegate does not say for which version it was given. Active votes of one page are all for the same version (sig_common.go addSignature), so beside
 * a key's vote it is as old or as new as that one. Alone it is `unsure`, and not in `count`: it may be dropped by the next signature.
 */
export function votesOn(t: PendingTransaction | undefined, p: ControlPage): { keys: Set<string>; count: number; unsure: number } {
  const all = t?.signed.get(lower(p.url));
  const keys = new Set(p.keys.filter((k) => p.version !== undefined && all?.keys.get(k)?.has(p.version)));
  const byKey = (e: { key?: string }): boolean => e.key !== undefined && keys.has(e.key);
  const words = entriesOf(p).filter((e) => !byKey(e) && e.delegate !== undefined && all?.delegates.has(e.delegate)).length;
  const now = p.version !== undefined && [...(all?.keys.values() ?? [])].some((v) => v.has(p.version!));
  return { keys, count: entriesOf(p).filter(byKey).length + (now ? words : 0), unsure: (all?.keys.size ?? 0) > 0 ? 0 : words };
}

/**
 * One record of a pending query. `historical` stands on a vote of a key in two cases (accumulate v1.4.6, execute/v2/block/sig_common.go): a change of the page has
 * voided it, or its book has reached the threshold and has sent its own vote, after which the votes of the keys are cleared. In the second case only, the
 * `authority` signature of the book is in the set of the principal. Kermit lists that one without the flag; it counts
 * either way, since a book votes once. One in the set of a page is the word of a delegate for that page, not of a book for the transaction.
 */
export function readPending(x: any, account: string): PendingTransaction { // eslint-disable-line @typescript-eslint/no-explicit-any
  const hash = /^acc:\/\/([0-9a-f]{64})@/i.exec(String(x?.id))?.[1]?.toLowerCase();
  const t = x?.message?.transaction as { header?: { principal?: unknown }; body?: Record<string, unknown> } | undefined;
  if (!hash || !t?.header?.principal || !t.body) return bad(`a transaction that waits on ${account} cannot be read`);
  const principal = lower(t.header.principal);
  const signed = new Map<string, PageVotes>();
  const voted = new Set<string>();
  for (const set of (x.signatures?.records ?? []) as Record<string, any>[]) {
    const at = lower(set?.account?.url);
    for (const m of (set?.signatures?.records ?? []) as Record<string, any>[]) {
      let s = m?.message?.signature as { type?: unknown; signature?: unknown; publicKey?: unknown; authority?: unknown; delegator?: unknown; vote?: unknown; signerVersion?: unknown } | undefined;
      const delegated = Array.isArray(s?.delegator) ? s.delegator.length > 0 : Boolean(s?.delegator);
      const byBook = s?.type === 'authority';
      if (byBook && at === principal && !delegated) {
        if (yes(s)) voted.add(lower(s!.authority));
        continue;
      }
      if (m?.historical === true) continue;
      while (s && typeof s.signature === 'object' && s.signature !== null) s = s.signature as typeof s;
      if (!yes(s)) continue;
      const votes = signed.get(at) ?? { keys: new Map(), delegates: new Set() };
      if (byBook) {
        if (delegated && s?.authority) votes.delegates.add(lower(s.authority));
      } else if (typeof s?.publicKey === 'string' && /^[0-9a-f]{64}$/i.test(s.publicKey)) {
        const key = keyHashOf(s.publicKey);
        votes.keys.set(key, (votes.keys.get(key) ?? new Set()).add(Number(s.signerVersion)));
      }
      signed.set(at, votes);
    }
  }
  return { hash, principal, body: t.body, signed, voted, extra: extraOf(t.header), ...(x.signatures === undefined || x.signatures === null ? { unsaid: true as const } : {}) };
}

/** A signature without a vote says yes. */
const yes = (s: { vote?: unknown } | undefined): boolean => String(s?.vote ?? 'accept').toLowerCase() === 'accept';

/** A transaction waits that does what was asked for, on conditions that were not. */
export const KERNEL_WAITING_DIFFERS = 'KERNEL_WAITING_DIFFERS';

/**
 * Of several copies of one change, the one that is nearest to its end. Only one whose header is that of these set-ups is ever signed. When all have something else
 * in it, it is refused by name: signed, the change could run at another time, never, or need a book that nobody was shown; and a second one beside it could run twice.
 */
export function furthest(copies: readonly PendingTransaction[]): PendingTransaction | undefined {
  const all = copies.filter((t) => t.extra.length === 0);
  const odd = copies[0];
  if (odd && all.length === 0) {
    const extra = odd.extra.map((x) => `${JSON.stringify(x.name).slice(0, 60)}: ${JSON.stringify(x.value)?.slice(0, 160)}`).join(', ');
    return kernelFail(KERNEL_WAITING_DIFFERS, `Transaction ${odd.hash} waits on ${odd.principal} and makes this very change, but its header has more than this command puts there: ${extra}. Nothing was signed. Ask who made it. This can be done when that one has run, has expired or was voted down.`, { transaction: odd.hash, account: odd.principal, header: odd.extra.map((x) => x.name) });
  }
  const votes = (t: PendingTransaction): number => [...t.signed.values()].reduce((n, x) => n + x.keys.size + x.delegates.size, 0);
  return [...all].sort((a, b) => b.voted.size - a.voted.size || votes(b) - votes(a) || (a.hash < b.hash ? -1 : 1))[0];
}

/** The version of Accumulate whose patch levels are counted, and those before it, which have none (protocol/enums.yml ExecutorVersion). */
const KOUROU = 'v2-kourou';
const BEFORE_KOUROU = new Set(['v1', 'v1-signatureanchoring', 'v1-doublehashentries', 'v1-halt', 'v2', 'v2-baikonur', 'v2-vandenberg', 'v2-jiuquan']);

export function accumulateNode(rpc: string, o: { fetch?: typeof fetch; timeoutMs?: number } = {}): AccumulateNode {
  const endpoint = accumulateEndpoint(rpc, bad);

  async function ask(scope: string, query?: object, most = 1_000_000, method = 'query'): Promise<Record<string, unknown> | null> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), o.timeoutMs ?? 10_000);
    let body: { result?: Record<string, unknown>; error?: { code?: unknown; message?: unknown } };
    try {
      const res = await (o.fetch ?? fetch)(endpoint.toString(), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: stop.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: method === 'query' ? { scope, ...(query ? { query } : {}) } : query }),
      });
      const text = await res.text();
      if (text.length > most) return bad(`the answer for ${scope} is too large`);
      if (!res.ok && !text.startsWith('{')) return bad(`the Accumulate node answered HTTP ${res.status} for ${scope}`);
      body = JSON.parse(text);
    } catch (e) {
      if ((e as { code?: string })?.code === KERNEL_ACCOUNT_UNREADABLE) throw e;
      return bad(`${scope} could not be read: ${stop.signal.aborted ? 'no answer in time' : withoutAddress(e, endpoint)}`);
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

  async function pendingUpTo(url: string, most: number): Promise<{ list: PendingTransaction[]; total: number }> {
    const out: PendingTransaction[] = [];
    let total = 1;
    for (let start = 0; start < total && out.length < most;) {
      const r = await ask(url, { queryType: 'pending', range: { start, count: 20, expand: true } }, 16_000_000);
      if (r === null) return { list: out, total: out.length };
      const records = (r.records ?? []) as Record<string, any>[];
      total = Number(r.total ?? 0);
      if (!Array.isArray(records) || !Number.isSafeInteger(total) || (records.length === 0 && start < total) || r.recordType !== 'range') return bad(`the node did not say what waits on ${url}`);
      out.push(...records.map((x) => readPending(x, url)));
      start += records.length;
    }
    return { list: out.slice(0, most), total };
  }
  const pending = async (url: string): Promise<PendingTransaction[]> => (await pendingUpTo(url, Infinity)).list;

  // The ledger lists every change of the rules of its partition, and nothing leaves that list (the gateway reads it too, account-facts.ts updateActive). A version that is not known here
  // may have any rules, so it is no level: whoever does not know it must not say that nothing has changed.
  async function updateLevel(partition: string): Promise<{ level: number | null; why?: string }> {
    const url = /^(directory|dn)$/i.test(partition) ? 'acc://dn.acme/ledger' : `acc://bvn-${partition.replace(/^bvn-/i, '')}.acme/ledger`;
    const none = (why: string): { level: null; why: string } => ({ level: null, why: `${endpoint.host}: ${why}` });
    let a: AccumulateAccount | null;
    try { a = await account(url); } catch (e) { return none(e instanceof Error ? e.message : String(e)); }
    if (a?.type !== 'systemLedger') return none(`${url} is not the ledger of a partition`);
    const list = (a as { activations?: unknown }).activations ?? [];
    if (!Array.isArray(list)) return none(`${url} does not list the updates of Accumulate`);
    let level = 0;
    for (const x of list as ({ version?: unknown; kourouPatch?: unknown } | null)[]) {
      const version = String(x?.version).toLowerCase(), at = Number(x?.kourouPatch ?? 0);
      if (!Number.isSafeInteger(at) || at < 0 || !(version === KOUROU || (at === 0 && BEFORE_KOUROU.has(version)))) return none(`${url} names an update of Accumulate that is not known here: ${JSON.stringify(x)?.slice(0, 120)}`);
      level = Math.max(level, at);
    }
    return { level };
  }

  async function mainChain(url: string, most: number): Promise<{ records: unknown[]; asOf: number | null }> {
    const times: number[] = [];
    const page = async (start: number, count: number): Promise<{ records: unknown[]; total: number }> => {
      const r = await ask(url, { queryType: 'chain', name: 'main', range: { start, count, expand: true } }, 16_000_000);
      const records = r?.records ?? [];
      const total = Number(r?.total ?? 0);
      if (r === null || !Array.isArray(records) || !Number.isSafeInteger(total) || total < 0 || records.length > count) return bad(`the node did not give the main chain of ${url}`);
      if (total > most) return bad(`${url} has ${total} entries, and no more than ${most} are read`);
      times.push(Date.parse(String(r.lastBlockTime)));
      return { records, total };
    };
    const PAGE = 20;
    /** All of [start, end), in as many answers as the node needs for it. */
    const part = async (start: number, end: number): Promise<{ records: unknown[]; total: number }> => {
      const records: unknown[] = [];
      let total = end;
      while (start + records.length < end) {
        const r = await page(start + records.length, end - start - records.length);
        if (r.total < end) return bad(`the node shows fewer entries of ${url} than before`);
        if (r.records.length === 0) return bad(`the node shows ${r.total} entries of ${url} and does not give entry ${start + records.length}`);
        records.push(...r.records);
        total = Math.max(total, r.total);
      }
      return { records, total };
    };
    const first = await page(0, PAGE);
    const out = [...first.records];
    if (out.length === 0 && first.total > 0) return bad(`the node shows ${first.total} entries of ${url} and does not give entry 0`);
    // Eight answers at a time. What came to the account meanwhile is read too.
    for (let total = first.total; out.length < total;) {
      const starts = Array.from({ length: 8 }, (_, i) => out.length + i * PAGE).filter((n) => n < total);
      const parts = await Promise.all(starts.map((n) => part(n, Math.min(n + PAGE, total))));
      for (const p of parts) { out.push(...p.records); total = Math.max(total, p.total); }
    }
    // The oldest of the answers: an entry of after it may be missing.
    const asOf = Math.min(...times);
    return { records: out, asOf: Number.isFinite(asOf) ? asOf : null };
  }

  async function newest(url: string, most: number): Promise<{ list: { hash: string; transaction: Record<string, unknown> }[]; total: number }> {
    const out: { hash: string; transaction: Record<string, unknown> }[] = [];
    const PAGE = 20;
    let end: number | undefined, all = 0;
    while (out.length < most && end !== 0) {
      const range: object = end === undefined ? { fromEnd: true, count: PAGE, expand: true } : { start: Math.max(0, end - PAGE), count: Math.min(PAGE, end), expand: true };
      const r = await ask(url, { queryType: 'chain', name: 'main', range }, 16_000_000);
      if (r === null) return { list: out, total: out.length };
      const records = (r.records ?? []) as { index?: unknown; value?: { id?: unknown; message?: { transaction?: Record<string, unknown> } } }[];
      const total = Number(r.total ?? 0), to: number = end ?? total, from = to - (Array.isArray(records) ? records.length : 0);
      // Whole pages, or it is not known what is missing. The first index of all is 0, which the node leaves out.
      if (r.recordType !== 'range' || !Array.isArray(records) || !Number.isSafeInteger(total) || from < 0 || records.length !== Math.min(PAGE, to) || records.some((x, i) => Number(x?.index ?? 0) !== from + i)) return bad(`the node did not give the newest entries of ${url}`);
      if (end === undefined) all = total;
      out.unshift(...records.map((x) => {
        const hash = /^acc:\/\/([0-9a-f]{64})@/i.exec(String(x.value?.id))?.[1]?.toLowerCase();
        return hash && x.value?.message?.transaction ? { hash, transaction: x.value.message.transaction } : bad(`an entry of ${url} cannot be read`);
      }));
      end = from;
    }
    return { list: out.slice(-most), total: all };
  }

  return {
    host: endpoint.host, account, signers, pending, pendingUpTo, updateLevel, mainChain, newest,
    partition: async (url) => partitionByTable((await ask(`the partition of ${url}`, { partition: 'Directory' }, 1_000_000, 'network-status'))?.routing, url),
    entries: async (url) => {
      const r = await ask(url, { queryType: 'data', range: { start: 0, count: 1 } });
      if (r === null) return 0;
      const n = Number(r.total ?? 0);
      return Number.isSafeInteger(n) && n >= 0 ? n : bad(`the node did not say how many entries ${url} has`);
    },
  };
}

/** The partition of Accumulate that an account is on, e.g. `BVN1`, by the routing table of your node (read only). Every light-client verifier of its kernel account must read this one. */
export const readAccountPartition = (account: string, o: { rpc: string; fetch?: typeof fetch; timeoutMs?: number }): Promise<string> => accumulateNode(o.rpc, o).partition(account);
