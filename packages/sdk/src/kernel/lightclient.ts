/**
 * Kernel intents for verifier A, the ZK light client. The rules are those of statement version 4; adapters A and C of version 5 keep them, except that an account whose
 * state has 64 bytes is provable there (`kernelStateLengthProblem` still refuses it: which version proves a payment is not known when an account is made).
 * (accumulate-zk-lightclient `docs/INTEGRATION.md` sections 2, 4.1, 6 and 7 question 9;
 * `spec/STATEMENTS.md` 14.1a, 14.2 and 14.2a).
 *
 * A says yes to a kernel leaf only when its proof carries both flags OWN_AUTHORITY (4) and KERNEL_URL (8) and the entry passes the
 * adapter's checks. Several shapes execute on Accumulate and are still refused by A, for good: the owner has to write a new transaction.
 * This file refuses those shapes BEFORE anything is signed, wherever the signing tool can decide them:
 *
 * | Rule | What is refused | Source |
 * |---|---|---|
 * | `item_64_bytes` | an entry item of exactly 64 bytes | STATEMENTS 14.1a (I-3a); adapter `KernelAdapter.sol:88-95` |
 * | `item_shape` | anything but `[index, payload 1, ..., payload n]` with strictly decoded payloads (1 to 16 legs) | INTEGRATION 4.1; DERIVATION_V1 7.3 |
 * | `leg_count` | fewer than 1 or more than 16 legs | DERIVATION_V1 section 4 |
 * | `chain_id` | a chain id that is not positive | DERIVATION_V1 section 4 |
 * | `chain_not_allowed` | a chain outside the allowed list (default: the four EVM testnets A is deployed on) | INTEGRATION section 8; owner decision OD3 |
 * | `duplicate_chain` | two legs on one chain (unless `allowSameChainLegs`: A allows it, the tested path does not) | `tools/devnet/build_intent.py`; INTEGRATION 6.10 |
 * | `principal_spelling` | a header principal that is not, byte for byte, the account in the kernel grammar (no KERNEL_URL) | STATEMENTS 14.2a |
 * | `network_host` | an account on a network host (`acme`, `dn.acme`, `unknown`, `unknown.acme`, `bvn-*`) | STATEMENTS 14.2 K-3 |
 * | `header_forbidden` | a header field other than principal, initiator, memo and metadata (fields 5 to 8 and above) | STATEMENTS 3 I-2 |
 * | `window_past_header_limit` | `notAfter` more than 7 days after now (A needs `notAfter <= time(N+1) + 7 days`, and N+1 is later than now) | adapter D-8; INTEGRATION 6.5 |
 * | `proving_room` | less than `minProvingRoomS` (default 6 h) left before `notAfter` for capture, proving and relaying | INTEGRATION 7 q9; 6.10 |
 * | `own_authority_unknown` | the data account's own authority list was not supplied | STATEMENTS 14.2 K-1 |
 * | `own_authority_missing` | the account's own list is empty (inherited) or every entry is disabled or has no URL | STATEMENTS 14.2 K-1; INTEGRATION 4.1 |
 *
 * What a signing tool cannot decide alone, and is therefore only documented here and in `docs/guides/kernel-intents.md`: that no other
 * write to the same account lands in the same block (K-2; `reviewKernelIntent` warns with `account_busy` when the tool knows of one), that
 * the capture is taken within the node's state retention, and that someone proves and relays before `notAfter`.
 */
import { KERNEL_MAX_LEGS, KERNEL_MAX_WINDOW_S, isKernelUrl, kernelFail, toBytes } from './wire.js';
import { buildKernelIntent, decodeKernelIntent, type BuildKernelIntentParams, type KernelIntent } from './build.js';

/** The EVM testnets A is deployed on (accumulate-zk-lightclient `deployments/testnet-v1.json`): Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia, Telcoin Adiri. */
export const KERNEL_A_TESTNET_CHAIN_IDS: readonly bigint[] = Object.freeze([11155111n, 84532n, 421614n, 2017n]);
/** Default room, in seconds, that must be left before notAfter for capture, both proof stacks on every chain, and relaying. */
export const KERNEL_A_MIN_PROVING_ROOM_S = 6 * 3600;
/** Hosts of Accumulate's network accounts; `bvn-` prefixes too (STATEMENTS 14.2 K-3). */
export const KERNEL_A_NETWORK_HOSTS: readonly string[] = Object.freeze(['acme', 'dn.acme', 'unknown', 'unknown.acme']);
/** A refusal of `checkKernelIntentForA`: `details.findings` lists every rule broken. */
export const KERNEL_A_REFUSED = 'KERNEL_A_REFUSED';
/** A refusal of an authority change that would leave a kernel data account without an own, enabled authority. */
export const KERNEL_AUTHORITY_REFUSED = 'KERNEL_AUTHORITY_REFUSED';

export type KernelARule =
  | 'item_64_bytes' | 'item_shape' | 'leg_count' | 'chain_id' | 'chain_not_allowed' | 'duplicate_chain' | 'principal_spelling'
  | 'network_host' | 'header_forbidden' | 'window_past_header_limit' | 'proving_room' | 'own_authority_unknown' | 'own_authority_missing';

export interface KernelAFinding {
  rule: KernelARule;
  level: 'refuse';
  message: string;
  leg?: number;
  item?: number;
}

/** One entry of an account's own authority list as Accumulate reports it (`authorities` of a v3 account record). */
export interface KernelAccountAuthority {
  url?: string | null;
  disabled?: boolean | null;
}

export interface KernelAOptions {
  /** Unix seconds; default the local clock. */
  now?: number;
  /** The EVM chains a leg may name. Default `KERNEL_A_TESTNET_CHAIN_IDS`. Anything else (a mainnet, a local 31337) only if listed here. */
  allowedChainIds?: readonly (bigint | number | string)[];
  /** Allow two legs on one chain (for different kernels). A serves them from one record; build_intent.py and the tested path never do. */
  allowSameChainLegs?: boolean;
  /** Seconds that must be left before notAfter. Default `KERNEL_A_MIN_PROVING_ROOM_S`; 0 turns the rule off. */
  minProvingRoomS?: number;
  /**
   * The data account's OWN authority list, as read from Accumulate just before signing (`readKernelAccountAuthorities`, or the
   * `authorities` of the account's v3 record). Required: A refuses every intent of an account that inherits its authorities.
   */
  accountAuthorities?: readonly KernelAccountAuthority[] | null;
}

const HEADER_FIELDS = new Set(['principal', 'initiator', 'memo', 'metadata']);

/** Why the host of `url` is a network host (STATEMENTS 14.2 K-3), or null. */
export function kernelNetworkHostProblem(url: string): string | null {
  const m = /^acc:\/\/([^/]*)/i.exec(String(url));
  const host = (m?.[1] ?? '').toLowerCase();
  if (KERNEL_A_NETWORK_HOSTS.includes(host) || host.startsWith('bvn-')) {
    return `the host ${host} is a network account's host; A never sets OWN_AUTHORITY for it (STATEMENTS 14.2 K-3)`;
  }
  return null;
}

/**
 * Why an account with this OWN authority list never gets OWN_AUTHORITY, or null when it does (STATEMENTS 14.2 K-1): at least one entry
 * with a URL that is not disabled. An empty list means the account inherits its authorities from its identity.
 */
export function kernelOwnAuthorityProblem(authorities: readonly KernelAccountAuthority[] | null | undefined): string | null {
  if (!Array.isArray(authorities)) return 'the account\'s own authority list is not known';
  if (authorities.length === 0) return 'the account has no authority of its own: it inherits its identity\'s, so A never sets OWN_AUTHORITY (create it with its own book named, or add one with UpdateAccountAuth)';
  const enabled = authorities.filter((a) => a && typeof a.url === 'string' && a.url.trim() !== '' && a.disabled !== true);
  if (enabled.length === 0) return 'every authority of the account\'s own list is disabled or has no URL, so A never sets OWN_AUTHORITY: keep at least one enabled';
  return null;
}

/**
 * How many bytes the state of a data account takes with these authorities, as Accumulate writes it: two for its type, then its URL and its list,
 * each with its field number and length. An empty list is three bytes. An entry kept in the state itself (WriteToState) is not counted: a kernel's entries are not.
 */
export function kernelStateLength(url: string, authorities: readonly { url: string; disabled?: boolean }[]): number {
  const size = (n: number) => 1 + (n < 128 ? 1 : n < 16_384 ? 2 : 3) + n;
  const list = authorities.reduce((n, a) => n + size(size(new TextEncoder().encode(a.url).length) + (a.disabled ? 2 : 0)), 0);
  return 2 + size(new TextEncoder().encode(url).length) + (authorities.length === 0 ? 3 : size(list));
}

/**
 * The light client refuses an account whose state is exactly 64 bytes long, which could pass for a node of the state tree: nothing written to it
 * is ever proven. With one authority that is 54 bytes of URLs, the account's and its book's together.
 */
export function kernelStateLengthProblem(url: string, authorities: readonly { url: string; disabled?: boolean }[]): string | null {
  return kernelStateLength(url, authorities) !== 64 ? null
    : `what Accumulate keeps of ${url} is exactly 64 bytes with this name and the names of its key books, and the light client accepts no account of that length, so nothing written to it could ever be proven. Use an account name one letter longer or shorter`;
}

/** Every rule of A this intent breaks (empty: none). Judges the bytes: the intent is re-derived from its items first. */
export function kernelALimits(intent: KernelIntent, opts: KernelAOptions = {}): KernelAFinding[] {
  const out: KernelAFinding[] = [];
  const now = BigInt(opts.now ?? Math.floor(Date.now() / 1000));
  const items = Array.isArray(intent?.items) ? intent.items : [];

  for (const [i, it] of items.entries()) {
    let n = -1;
    try { n = toBytes(it, `items[${i}]`).length; } catch { /* item_shape below */ }
    if (n === 64) out.push({ rule: 'item_64_bytes', level: 'refuse', item: i, message: `item ${i} is exactly 64 bytes; A refuses any entry with a 64-byte item (STATEMENTS 14.1a I-3a)` });
  }

  const header = (intent?.header ?? {}) as Record<string, unknown>;
  const extra = Object.keys(header).filter((k) => !HEADER_FIELDS.has(k) && header[k] !== undefined && header[k] !== null);
  if (extra.length) out.push({ rule: 'header_forbidden', level: 'refuse', message: `the header carries ${extra.join(', ')}; A proves only headers with principal, initiator, memo and metadata (STATEMENTS I-2)` });

  const account = String(intent?.account ?? '');
  const principal = header.principal === undefined ? account : header.principal;
  if (typeof principal !== 'string' || principal !== account || !isKernelUrl(principal)) {
    out.push({ rule: 'principal_spelling', level: 'refuse', message: `the header principal ${JSON.stringify(principal)} is not, byte for byte, the account in the kernel grammar (lower case, no trailing slash): A sets no KERNEL_URL (STATEMENTS 14.2a)` });
  }
  const host = kernelNetworkHostProblem(account);
  if (host) out.push({ rule: 'network_host', level: 'refuse', message: host });

  let it: KernelIntent | undefined;
  try {
    it = decodeKernelIntent({ account, items, header });
  } catch (e) {
    out.push({ rule: 'item_shape', level: 'refuse', message: `the entry is not [index, payload 1, ..., payload n]: ${e instanceof Error ? e.message : String(e)}` });
  }
  if (it) {
    if (it.legs.length < 1 || it.legs.length > KERNEL_MAX_LEGS) out.push({ rule: 'leg_count', level: 'refuse', message: `${it.legs.length} legs; 1 to ${KERNEL_MAX_LEGS}` });
    const allowed = (opts.allowedChainIds ?? KERNEL_A_TESTNET_CHAIN_IDS).map((c) => BigInt(c));
    const seen = new Set<bigint>();
    for (const [i, g] of it.legs.entries()) {
      if (g.chainId <= 0n) out.push({ rule: 'chain_id', level: 'refuse', leg: i, message: `leg ${i}: chain id ${g.chainId} is not positive` });
      else if (!allowed.includes(g.chainId)) out.push({ rule: 'chain_not_allowed', level: 'refuse', leg: i, message: `leg ${i}: chain ${g.chainId} is not on the allowed list (${allowed.join(', ')}); A is deployed on EVM testnets only, and another chain is used only if the caller lists it` });
      if (seen.has(g.chainId) && !opts.allowSameChainLegs) out.push({ rule: 'duplicate_chain', level: 'refuse', leg: i, message: `leg ${i}: a second leg on chain ${g.chainId}` });
      seen.add(g.chainId);
      const limit = now + BigInt(KERNEL_MAX_WINDOW_S);
      if (g.notAfter > limit) out.push({ rule: 'window_past_header_limit', level: 'refuse', leg: i, message: `leg ${i}: notAfter ${g.notAfter} is more than 7 days after now (${now}); A refuses notAfter later than the time of header N+1 plus 7 days` });
      const room = BigInt(opts.minProvingRoomS ?? KERNEL_A_MIN_PROVING_ROOM_S);
      if (room > 0n && g.notAfter - now < room) out.push({ rule: 'proving_room', level: 'refuse', leg: i, message: `leg ${i}: ${g.notAfter - now} s left before notAfter, less than the ${room} s needed to capture, prove on both stacks for every chain and relay` });
    }
  }

  if (opts.accountAuthorities === undefined || opts.accountAuthorities === null) {
    out.push({ rule: 'own_authority_unknown', level: 'refuse', message: `the own authority list of ${account} was not supplied; read it (readKernelAccountAuthorities) before signing: A refuses every intent of an account without an enabled authority of its own` });
  } else {
    const p = kernelOwnAuthorityProblem(opts.accountAuthorities);
    if (p) out.push({ rule: 'own_authority_missing', level: 'refuse', message: `${account}: ${p}` });
  }
  return out;
}

/** Throws `KERNEL_A_REFUSED` (`details.findings`) when the intent breaks any rule of A. */
export function checkKernelIntentForA(intent: KernelIntent, opts: KernelAOptions = {}): void {
  const findings = kernelALimits(intent, opts);
  if (findings.length) kernelFail(KERNEL_A_REFUSED, `verifier A would refuse this kernel intent: ${findings.map((f) => `${f.rule}: ${f.message}`).join(' | ')}`, { findings });
}

/**
 * `buildKernelIntent` (epoch read from each chain, the window and call defaults of that builder unless given), then `checkKernelIntentForA`:
 * nothing is returned that A would refuse. To reproduce an entry of `tools/devnet/build_intent.py`, give its window (`notBefore = now`,
 * `notAfter = now + window`) and each call's `minGas: 0, checkReturn: false` explicitly.
 */
export async function buildKernelIntentForA(p: BuildKernelIntentParams & { lightClient?: KernelAOptions }): Promise<KernelIntent> {
  const { lightClient, ...params } = p;
  const intent = await buildKernelIntent(params);
  checkKernelIntentForA(intent, { ...(params.now !== undefined ? { now: params.now } : {}), ...lightClient });
  return intent;
}

// ── authority changes on a kernel data account ────────────────────────────────────────────────────────────────

/** A governance authority operation as the gateway names it (types.ts GovernanceParams). */
export interface KernelAuthorityOperation {
  type: string;
  authority_url?: string;
  account_url?: string;
}

const normBook = (u: string): string => String(u).trim().toLowerCase().replace(/\/+$/, '');

/**
 * Refuse (`KERNEL_AUTHORITY_REFUSED`) governance operations that would leave the kernel data account `account` without an enabled
 * authority of its own: a `remove_authority` or `disable_authority` of its last enabled entry, which makes it inherit (empty list) or
 * leaves every entry disabled. `current` is the account's own list as read from Accumulate. Operations on other accounts pass.
 * Returns the list as it would be after the operations.
 */
export function checkKernelAuthorityOperations(account: string, current: readonly KernelAccountAuthority[], ops: readonly KernelAuthorityOperation[]): KernelAccountAuthority[] {
  const target = normBook(account);
  let list = (Array.isArray(current) ? current : []).map((a) => ({ url: a?.url ?? null, disabled: a?.disabled === true }));
  for (const [i, op] of (ops ?? []).entries()) {
    if (!op || typeof op !== 'object') continue;
    if (op.account_url === undefined || normBook(op.account_url) !== target) continue;
    const book = normBook(String(op.authority_url ?? ''));
    if (op.type === 'remove_authority') list = list.filter((a) => normBook(String(a.url ?? '')) !== book);
    else if (op.type === 'disable_authority') list = list.map((a) => (normBook(String(a.url ?? '')) === book ? { ...a, disabled: true } : a));
    else if (op.type === 'add_authority' && book) {
      if (!list.some((a) => normBook(String(a.url ?? '')) === book)) list.push({ url: book, disabled: false });
    }
    const p = kernelOwnAuthorityProblem(list);
    if (p) kernelFail(KERNEL_AUTHORITY_REFUSED, `operation ${i} (${op.type} ${book}) would leave ${account} without an enabled authority of its own: ${p}`, { operation: i, rule: 'K-1' });
  }
  return list;
}

// ── reading an account's own authorities from Accumulate ──────────────────────────────────────────────────────

export interface KernelAccountReadOptions {
  /** The Accumulate v3 API endpoint (https, or http on localhost). */
  rpc: string;
  /** Injectable for tests; defaults to the platform fetch. */
  fetch?: typeof fetch;
  /** Default 10 s. */
  timeoutMs?: number;
}

export interface KernelAccountReading {
  url: string;
  type: string;
  /** The account's OWN list; empty when it inherits. */
  authorities: { url: string | null; disabled: boolean }[];
}

/**
 * Read a data account's own authority list (v3 `query` on the account; read only). Throws `KERNEL_ACCOUNT_UNREADABLE` when the node gives
 * no data account for the URL. The list is what `kernelALimits` needs as `accountAuthorities`.
 */
export async function readKernelAccountAuthorities(accountUrl: string, o: KernelAccountReadOptions): Promise<KernelAccountReading> {
  const bad = (m: string): never => kernelFail('KERNEL_ACCOUNT_UNREADABLE', m);
  let endpoint: URL;
  try { endpoint = new URL(o.rpc); } catch { return bad(`${JSON.stringify(o.rpc)} is not a URL`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && local)) bad(`the Accumulate endpoint must be https (http only on localhost): ${o.rpc}`);
  const doFetch = o.fetch ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!doFetch) return bad('this environment has no fetch');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), o.timeoutMs ?? 10_000);
  let body: { result?: { account?: { type?: unknown; url?: unknown; authorities?: unknown } }; error?: { message?: unknown } };
  try {
    const res = await doFetch(endpoint.toString(), {
      method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: controller.signal,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'query', params: { scope: accountUrl } }),
    });
    if (!res.ok) bad(`the Accumulate node answered HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > 1_000_000) bad('the reply is too large to be an account record');
    body = JSON.parse(text);
  } catch (e) {
    if (e instanceof Error && (e as { code?: string }).code === 'KERNEL_ACCOUNT_UNREADABLE') throw e;
    return bad(`could not read ${accountUrl}: ${controller.signal.aborted ? 'no answer in time' : e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (body?.error) bad(`the node could not read ${accountUrl}: ${String(body.error.message ?? JSON.stringify(body.error))}`);
  const a = body?.result?.account;
  if (!a || a.type !== 'dataAccount') return bad(`${accountUrl} is not a data account (type ${JSON.stringify(a?.type)})`);
  if (typeof a.url !== 'string' || normBook(a.url) !== normBook(accountUrl)) bad(`the node answered for ${JSON.stringify(a.url)}, not ${accountUrl}`);
  if (a.authorities !== undefined && !Array.isArray(a.authorities)) bad('authorities is not a list');
  const authorities = ((a.authorities as unknown[] | undefined) ?? []).map((x) => {
    const r = (x ?? {}) as { url?: unknown; disabled?: unknown };
    return { url: typeof r.url === 'string' ? r.url : null, disabled: r.disabled === true };
  });
  return { url: String(a.url), type: 'dataAccount', authorities };
}
