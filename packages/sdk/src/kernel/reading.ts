/**
 * What `kernelNext` decides on, read from an Accumulate node. Everything comes back as known, or as unknown with a reason: an answer that is missing, cut, late or not understood is never an
 * empty list, a no, or nobody. What is not known about the account itself makes the whole reading unknown. What is not known about the entry of a stranger is told beside that entry.
 */
import { CertenError } from '../errors.js';
import { keyHashesOf } from '../key-page.js';
import { KERNEL_ACCOUNT_LIMITS } from './control.js';
import { KERNEL_ACCOUNT_UNREADABLE, type AccumulateNode } from './node.js';
import { readKernelEntry } from './signing.js';
import { encodeKernelHeader, kernelEntryHash, kernelTxHash, kernelFail, type Hex } from './wire.js';
import { sha256 } from '../sha256.js';
import type { KernelIntentLeg } from './build.js';
import { KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, samePartition } from './partition.js';

export type Read<T> = { readonly known: true; readonly value: T } | { readonly known: false; readonly why: string };

type Rec = Record<string, unknown>;
const rec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const lower = (u: string): string => u.toLowerCase().replace(/\/+$/, '');
const cut = (v: unknown): string => String(JSON.stringify(v)).slice(0, 120);
/** Not known. Only `reading` catches it. */
function unknown(why: string): never { return kernelFail(KERNEL_ACCOUNT_UNREADABLE, why); }
const urlOf = (v: unknown, what: string): string => (typeof v === 'string' && /^acc:\/\/[^/]/i.test(v) ? lower(v) : unknown(`${what} is not named`));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

async function reading<T>(from: () => Promise<T> | T): Promise<Read<T>> {
  try { return { known: true, value: await from() }; } catch (e) {
    if (e instanceof CertenError && e.code === KERNEL_ACCOUNT_UNREADABLE) return { known: false, why: e.message };
    throw e;
  }
}
/** The value, or the refusal that says what is not known. */
export const known = <T>(r: Read<T>): T => (r.known ? r.value : unknown(r.why));

/** A node whose last block is older than this does not know what is under way. */
const STANDS_STILL = 600;

/** One answer of the node, no older than ten minutes. Null: it says that there is no such thing. */
async function answer(node: AccumulateNode, scope: string, now: number, query?: object): Promise<Rec | null> {
  const r = await node.query(scope, query);
  if (r === null) return null;
  const at = typeof r.lastBlockTime === 'string' ? Date.parse(r.lastBlockTime) / 1000 : NaN;
  if (!Number.isFinite(at)) return unknown(`the Accumulate node ${node.host} does not say how old its answer for ${scope} is`);
  if (Math.abs(now - at) > STANDS_STILL) {
    return unknown(`the last block of the Accumulate node ${node.host} is of ${new Date(at * 1000).toISOString()}, ${at < now ? 'more than ten minutes ago, so it does not know what has come since' : 'more than ten minutes ahead of the clock here, so one of the two is wrong'}`);
  }
  return r;
}

/** A list as Accumulate gives it: it says what it is and how many there are, and leaves `records` out only when it gives none. */
function listOf(r: unknown, what: string): { records: unknown[]; total: number } {
  if (!rec(r) || r.recordType !== 'range' || !count(r.total) || !(r.records === undefined || Array.isArray(r.records))) return unknown(`${what} is not a list that says how many there are`);
  return { records: (r.records as unknown[] | undefined) ?? [], total: r.total };
}
/** A list that is there as a whole. */
function wholeList(r: unknown, what: string): unknown[] {
  const { records, total } = listOf(r, what);
  return records.length === total ? records : unknown(`${what} has ${total} entries, and ${records.length} are given`);
}

// ── who signs for an account ───────────────────────────────────────────────────────────────────────────────────

/** Whose yes is a yes for the account: the books that it obeys, and their pages with those of the books that they take as delegates. */
interface Signers { account: string; obeys: Set<string>; books: Set<string>; pages: Map<string, { version: number; delegates: Set<string> }> }

async function accountAt(node: AccumulateNode, url: string, type: string | null, now: number): Promise<Rec> {
  const r = await answer(node, url, now);
  if (r === null) return unknown(`the Accumulate node ${node.host} does not have ${url}, so what is under way for the account cannot be told`);
  const a = r.account;
  if (!rec(a) || typeof a.url !== 'string' || lower(a.url) !== lower(url) || typeof a.type !== 'string') return unknown(`the Accumulate node ${node.host} does not answer for ${url}`);
  return type === null || a.type === type ? a : unknown(`${url} is of type ${a.type} at the Accumulate node ${node.host}, and not ${type}`);
}

/** The books that an account obeys: its own, or, when it names none, those of the nearest account above it that does. One that is switched off is its own too. */
async function obeyed(node: AccumulateNode, account: string, now: number): Promise<Set<string>> {
  for (let at = account; at.length > 'acc://'.length; at = at.slice(0, at.lastIndexOf('/'))) {
    const { authorities: list = [] } = await accountAt(node, at, at === account ? 'dataAccount' : null, now);
    if (!Array.isArray(list)) return unknown(`the key books of ${at} cannot be read`);
    if (list.length) return new Set(list.map((x) => urlOf(rec(x) ? x.url : undefined, `a key book of ${at}`)));
  }
  // With no book, everything would be a stranger's.
  return unknown(`the node names no key book that signs for ${account}, so whose the entries are that wait on it cannot be told`);
}

/** A book that only governs one of these does not sign for the account, and is not read. */
async function signersOf(node: AccumulateNode, account: string, now: number): Promise<Signers> {
  const obeys = await obeyed(node, account, now);
  const out: Signers = { account, obeys, books: new Set(obeys), pages: new Map() };
  // A set takes what is added to it while it is gone through.
  for (const book of out.books) {
    const pages = (await accountAt(node, book, 'keyBook', now)).pageCount;
    if (!count(pages) || pages < 1) return unknown(`${book} does not say how many pages it has`);
    if (out.books.size > KERNEL_ACCOUNT_LIMITS.books || out.pages.size + pages > KERNEL_ACCOUNT_LIMITS.pages) return unknown(`${account} can be signed for by more key books or pages than are read (${KERNEL_ACCOUNT_LIMITS.books} and ${KERNEL_ACCOUNT_LIMITS.pages}), reached at ${book}`);
    for (let n = 1; n <= pages; n++) {
      const url = `${book}/${n}`, p = await accountAt(node, url, 'keyPage', now), delegates = new Set<string>();
      if (!count(p.version) || p.version < 1 || !Array.isArray(p.keys) || p.keys.length === 0) return unknown(`${url} does not say its version and its keys`);
      for (const k of p.keys as unknown[]) {
        if (rec(k) && k.delegate !== undefined) delegates.add(urlOf(k.delegate, `a delegate on ${url}`));
        else if (keyHashesOf({ keys: [k] })[0] === undefined) return unknown(`an entry of ${url} is neither a key nor a key book`);
      }
      out.pages.set(url, { version: p.version, delegates });
      delegates.forEach((d) => out.books.add(d));
    }
  }
  return out;
}

// ── who has accepted an entry ──────────────────────────────────────────────────────────────────────────────────

/** The kinds that a key signs (accumulate protocol/signature.go PublicKeyHash). The network has checked that the key is on the page that `signer` names, in that version of it; so whose it is does not hang on the kind. */
const BY_KEY = new Set(['legacyed25519', 'ed25519', 'rcd1', 'btc', 'btclegacy', 'eth', 'rsasha256', 'ecdsasha256', 'typeddata']);
/** Those that the network makes for itself: nobody's vote. */
const BY_NETWORK = new Set(['receipt', 'partition', 'internal']);
/** What else stands in the history of a page beside signatures, and is nobody's vote (pkg/types/messaging). */
const NO_VOTE = new Set(['creditpayment', 'signaturerequest', 'blockanchor']);

type Vote = { yes: boolean } & ({ by: 'key'; page: string; version: number; delegated: boolean } | { by: 'book'; book: string; delegated: boolean });

function votesIn(s: unknown, delegated = false): Vote[] {
  if (!rec(s) || typeof s.type !== 'string') return unknown('a signature has no kind');
  const type = s.type.toLowerCase();
  if (BY_NETWORK.has(type)) return [];
  if (type === 'delegated') { urlOf(s.delegator, 'whom a signature stands for'); return votesIn(s.signature, true); }
  if (type === 'remote') return votesIn(s.signature, delegated);
  if (type === 'set') return Array.isArray(s.signatures) && s.signatures.length ? s.signatures.flatMap((x) => votesIn(x, delegated)) : unknown('a set of signatures is empty');
  const vote = s.vote === undefined ? 'accept' : typeof s.vote === 'string' ? s.vote.toLowerCase() : '';
  if (!['accept', 'reject', 'abstain', 'suggest'].includes(vote)) return unknown(`a signature has a vote that is not known here: ${cut(s.vote)}`);
  const yes = vote === 'accept';
  if (type === 'authority') {
    if (!(s.delegator === undefined || Array.isArray(s.delegator))) return unknown('the word of a key book does not say for whom it is');
    return [{ yes, by: 'book', book: urlOf(s.authority, 'the key book of a signature'), delegated: Array.isArray(s.delegator) && s.delegator.length > 0 }];
  }
  if (!BY_KEY.has(type)) return unknown(`a signature is of a kind that is not known here: ${cut(s.type)}`);
  if (typeof s.publicKey !== 'string' || !s.publicKey || !count(s.signerVersion) || s.signerVersion < 1) return unknown('a signature does not say with which key, or for which version of its page, it was given');
  return [{ yes, by: 'key', page: urlOf(s.signer, 'the page of a signature'), version: s.signerVersion, delegated }];
}

/** `stranger` is said only when every signature that a page or book of the account could have given was understood. */
type Whose = { whose: 'account' } | { whose: 'stranger'; outdated: string[]; unread: string[] };

function whoseIs(signatures: unknown, who: Signers): Whose {
  const outdated: string[] = [], ours: string[] = [], theirs: string[] = [];
  let yes = false;
  const sets = wholeList(signatures, 'the list of its signatures');
  // The one who made it has signed it.
  if (!sets.length) return unknown('no signature is given, and every entry that waits has one');
  for (const set of sets) {
    let at: string | undefined;
    try {
      at = urlOf(rec(set) && rec(set.account) ? set.account.url : undefined, 'whose signatures they are');
      for (const m of wholeList((set as Rec).signatures, `the list of the signatures of ${at}`)) {
        // Each by itself: one that is not understood does not hide the next.
        try {
          if (!rec(m) || !rec(m.message) || typeof m.message.type !== 'string' || (m.error !== undefined && m.error !== null)) unknown(`a signature of ${at} could not be read by the node`);
          const kind = m.message.type.toLowerCase();
          if (NO_VOTE.has(kind)) continue;
          if (kind !== 'signature') unknown(`among the signatures of ${at} is something that is not known here: ${cut(m.message.type)}`);
          if (!(m.historical === undefined || typeof m.historical === 'boolean')) unknown(`a signature of ${at} does not say whether it still counts`);
          for (const v of votesIn(m.message.signature)) yes = counts(v, at, m.historical === true, who, outdated) || yes;
        } catch (e) { keep(e, at, ours, theirs, who); }
      }
    } catch (e) { keep(e, at, ours, theirs, who); }
  }
  if (yes) return { whose: 'account' };
  return ours.length ? unknown(ours.join('; ')) : { whose: 'stranger', outdated, unread: theirs };
}
function keep(e: unknown, at: string | undefined, ours: string[], theirs: string[], who: Signers): void {
  if (!(e instanceof CertenError) || e.code !== KERNEL_ACCOUNT_UNREADABLE) throw e;
  // A set that does not say whose it is may be one of the account.
  (at === undefined || at === who.account || who.books.has(at) || who.pages.has(at) ? ours : theirs).push(e.message);
}

/** Whether this vote, in the set of `at`, is a yes for the account. */
function counts(v: Vote, at: string, historical: boolean, who: Signers, outdated: string[]): boolean {
  const old = (why: string): boolean => { if (v.yes) outdated.push(why); return false; };
  if (v.by === 'key') {
    const page = who.pages.get(v.page);
    if (!page) return who.pages.has(at) || who.books.has(at) ? old(`${v.page} said yes for ${at}, which does not take its word any more`) : false;
    if (v.version > page.version) return unknown(`${v.page} was signed for in version ${v.version}, and the node shows version ${page.version}`);
    if (v.version < page.version) return old(`a key of ${v.page} said yes to version ${v.version} of that page, which is now at version ${page.version}, so that yes does not count any more`);
    // One that is taken back, or that its book has carried on in its own name.
    return v.yes && !historical;
  }
  // The word of a book for the whole entry stands with the account; it counts once, also when it is marked as over (sig_common.go).
  if (at === who.account) return v.yes && !v.delegated && who.obeys.has(v.book);
  const page = who.pages.get(at);
  if (!page) return false;
  if (!v.delegated) return unknown(`the word of ${v.book} stands with ${at} and does not say for whom it is`);
  if (historical) return false;
  return page.delegates.has(v.book) ? v.yes : old(`${v.book} said yes for ${at}, which does not take its word any more`);
}

// ── what an entry is ───────────────────────────────────────────────────────────────────────────────────────────

export interface Entry { hash: string; transaction: Rec; /** It is written, and does not wait for signatures. */ signed: boolean }
/** `torn`: it begins as an entry for a kernel does and cannot be read as one. `other`: it does not concern a kernel. */
export type Content = { is: 'kernel'; legs: KernelIntentLeg[] } | { is: 'torn' } | { is: 'other' };
export type KernelEntry = Entry & { content: { is: 'kernel'; legs: KernelIntentLeg[] } | { is: 'torn' } };
/** The kinds of transaction that Accumulate has (protocol/enums.yml TransactionType), without `writeData`. */
const OTHER_KINDS = new Set(['createidentity', 'createtokenaccount', 'sendtokens', 'createdataaccount', 'writedatato', 'acmefaucet', 'createtoken', 'issuetokens', 'burntokens', 'createlitetokenaccount', 'createkeypage', 'createkeybook',
  'addcredits', 'updatekeypage', 'lockaccount', 'burncredits', 'transfercredits', 'updateaccountauth', 'updatekey', 'setliteaccountdelegate', 'releaselockedoperation', 'networkmaintenance', 'activateprotocolversion', 'syntheticcreateidentity', 'syntheticwritedata',
  'syntheticdeposittokens', 'syntheticdepositcredits', 'syntheticburntokens', 'syntheticforwardtransaction', 'syntheticlockeddeposit', 'systemgenesis', 'directoryanchor', 'blockvalidatoranchor', 'systemwritedata']);

function hashOf(message: unknown, account: string): string {
  return /^acc:\/\/([0-9a-f]{64})@/i.exec(String(rec(message) ? message.id : undefined))?.[1]?.toLowerCase() ?? unknown(`an entry of ${account} is not named`);
}
function entryOf(message: unknown, account: string, signed: boolean): Entry {
  const hash = hashOf(message, account), m = message as Rec, t = rec(m.message) && m.message.type === 'transaction' ? m.message.transaction : undefined;
  if (!rec(t) || !rec(t.header) || !rec(t.body) || typeof t.header.principal !== 'string') return unknown(`${hash} on ${account} cannot be read`);
  // On the main chain of an account stands also what another account did to it: the first entry of all is the transaction of the identity that made it.
  return signed || lower(t.header.principal) === account ? { hash, transaction: { header: t.header, body: t.body }, signed } : unknown(`${hash} stands on ${account} and is of ${t.header.principal}`);
}
/**
 * The hash of a transaction that writes a data entry, from what the node shows of it (protocol/transaction_hash.go). Null when it has something whose bytes are not known here (`expire`,
 * `holdUntil`, `scratch`, another kind of entry): then nothing is said by it.
 */
function writtenHash(t: Rec): string | null {
  const { principal, initiator, memo, metadata, authorities, ...header } = t.header as Rec, { type: _, entry, writeToState, ...body } = t.body as Rec;
  const { type, data = [], ...more } = entry as Rec, hex = (v: unknown): v is string => typeof v === 'string' && /^([0-9a-f]{2})*$/i.test(v);
  if (Object.keys({ ...header, ...body, ...more }).length || String(type).toLowerCase() !== 'doublehash' || !Array.isArray(data) || !data.every(hex)) return null;
  if (!(initiator === undefined || (hex(initiator) && initiator.length === 64)) || !(memo === undefined || typeof memo === 'string') || !(metadata === undefined || hex(metadata)) || !(writeToState === undefined || typeof writeToState === 'boolean')) return null;
  if (!(authorities === undefined || (Array.isArray(authorities) && authorities.every((x) => typeof x === 'string')))) return null;
  const bytes = encodeKernelHeader({ principal: principal as string, ...(initiator ? { initiator: `0x${initiator}` as Hex } : {}), ...(memo ? { memo } : {}), ...(metadata ? { metadata: `0x${metadata}` as Hex } : {}), ...(authorities ? { authorities: authorities as string[] } : {}) });
  // With no items there is no tree, and what is hashed is nothing.
  return kernelTxHash(bytes, data.length ? kernelEntryHash(data.map((x: string) => `0x${x}` as Hex)) : sha256(new Uint8Array(0)), writeToState === true).replace(/^0x/, '').toLowerCase();
}

function contentOf(e: Entry, account: string): Content {
  const body = e.transaction.body as Rec, kind = String(body.type).toLowerCase(), principal = String((e.transaction.header as Rec).principal);
  if (kind === 'writedata') {
    if (lower(principal) !== account) return unknown(`${e.hash} is written on ${account} and is of ${principal}`);
    if (!rec(body.entry) || typeof body.entry.type !== 'string') return unknown(`what ${e.hash} writes to ${account} cannot be read`);
    // An entry for a kernel has one form, a list of items. This one has another (protocol/data_entry.go).
    if (body.entry.type.toLowerCase() === 'factom') return { is: 'other' };
    const { data } = body.entry, hash = writtenHash(e.transaction);
    if (hash !== null && hash !== e.hash) return unknown(`what the node shows of ${e.hash} on ${account} is not what its hash names`);
    // Its hash says that there is nothing in it.
    if (hash !== null && (data === undefined || (Array.isArray(data) && data.length === 0))) return { is: 'other' };
    if (!Array.isArray(data) || data.length === 0 || data.some((x) => typeof x !== 'string' || !/^([0-9a-f]{2})*$/i.test(x))) return unknown(`what ${e.hash} writes to ${account} cannot be read`);
    const k = readKernelEntry({ transaction: e.transaction });
    return k?.unreadable ? { is: 'torn' } : k?.intent ? { is: 'kernel', legs: k.intent.legs } : { is: 'other' };
  }
  return typeof body.type === 'string' && OTHER_KINDS.has(kind) ? { is: 'other' } : unknown(`${e.hash} on ${account} is of a kind that is not known here: ${cut(body.type)}`);
}

// ── the entries of an account ──────────────────────────────────────────────────────────────────────────────────

/** How many of the entries that wait on an account are looked at, and of those written to it. Anybody can add to the first list, only the account's own books to the second. */
const WAITING = 1000, WRITTEN_FIRST = 100;
export const WRITTEN = 1000;
const PAGE = 20;
/** So many questions to the node at a time. */
const AT_ONCE = 8;
/** The verifiers take no entry whose window ends more than this after it was written (kernel-spec DERIVATION_V1, D-8). */
const LONGEST = 7 * 86_400;

/** An entry that no page of the account, as it is now, has accepted. */
export interface Stranger { hash: string; /** A yes that does not count any more, in words. */ outdated: string[]; /** What could not be read of it. */ unread: string[] }
declare const allKnown: unique symbol;
/** Only `readEntries` makes one, and only when nothing about the account was left unknown. */
export interface AccountEntries {
  readonly [allKnown]: true;
  /** What the account has accepted, waiting ones first. */
  accepted: KernelEntry[];
  strangers: Stranger[];
  /** Set when more entries wait than were looked at. */
  waitingInAll?: number;
  /** Not all of the written entries of this epoch were looked at. */
  writtenCut: boolean;
}

/** One that waits. Its hash and its signatures say whose it is, also when the rest cannot be read. */
interface Waiting { hash: string; entry: Read<Entry>; signatures: unknown }

async function waitingOn(node: AccumulateNode, account: string, now: number): Promise<{ list: Waiting[]; total: number }> {
  // The list is not in the order of time, so it can move while it is read: each answer begins with the last entry of the one before.
  for (let tries = 0; tries < 5; tries++) {
    const list: Waiting[] = [];
    let total = 0, moved = false;
    do {
      const start = Math.max(0, list.length - 1);
      const r = await answer(node, account, now, { queryType: 'pending', range: { start, count: PAGE, expand: true } });
      const got = listOf(r, `what the Accumulate node ${node.host} gives for the entries that wait on ${account}`);
      if (r!.start !== start || got.records.length !== Math.min(PAGE, Math.max(0, got.total - start))) {
        if (list.length && got.total < list.length) { moved = true; break; }
        return unknown(`the Accumulate node ${node.host} did not say what waits on ${account}`);
      }
      total = got.total;
      const some: Waiting[] = [];
      for (const x of got.records) some.push({ hash: hashOf(x, account), entry: await reading(() => entryOf(x, account, false)), signatures: (x as Rec).signatures });
      if (list.length && some[0]!.hash !== list.at(-1)!.hash) { moved = true; break; }
      list.push(...some.slice(list.length ? 1 : 0));
    } while (list.length < total && list.length < WAITING);
    if (!moved) return { list: list.slice(0, WAITING), total };
  }
  return unknown(`what waits on ${account} changed each time while it was read`);
}

async function newestOf(node: AccumulateNode, account: string, most: number, now: number): Promise<{ list: Entry[]; total: number }> {
  const list: Entry[] = [];
  let end: number | undefined, all = 0;
  while (list.length < most && end !== 0) {
    const range: object = end === undefined ? { fromEnd: true, count: PAGE, expand: true } : { start: Math.max(0, end - PAGE), count: Math.min(PAGE, end), expand: true };
    const { records, total } = listOf(await answer(node, account, now, { queryType: 'chain', name: 'main', range }), `what the Accumulate node ${node.host} gives for the entries of ${account}`);
    const to: number = end ?? total, from = to - records.length;
    // Whole pages, or it is not known what is missing. The first index of all is 0, which the node may leave out.
    if (total < to || from < 0 || records.length !== Math.min(PAGE, to) || records.some((x, i) => !rec(x) || (x.index === undefined ? 0 : x.index) !== from + i)) return unknown(`the Accumulate node ${node.host} did not give the newest entries of ${account}`);
    if (end === undefined) all = total;
    list.unshift(...records.map((x) => entryOf((x as Rec).value, account, true)));
    end = from;
  }
  return { list: list.slice(-most), total: all };
}

/** Where the kernel is: only entries for it, in this epoch, matter. */
export interface KernelNow { chainId: bigint; kernel: string; epoch: Hex; now: number }

/** What is under way on one of the two data accounts of a kernel. */
export const readEntries = (node: AccumulateNode, account: string, k: KernelNow): Promise<Read<AccountEntries>> => reading(async () => {
  const mine = lower(account), { now } = k;
  const same = (l: KernelIntentLeg): boolean => l.chainId === k.chainId && l.kernel === k.kernel;
  const who = await signersOf(node, mine, now);
  const accepted: KernelEntry[] = [], strangers: Stranger[] = [];

  // Those that wait first: one that gets its last signature meanwhile is then found among the written ones.
  const waiting = await waitingOn(node, mine, now);
  const matter: (Waiting & { content: Read<Content> })[] = [];
  for (const x of waiting.list) {
    const content = await reading(() => contentOf(known(x.entry), mine));
    if (!content.known || content.value.is === 'torn' || (content.value.is === 'kernel' && content.value.legs.some((l) => same(l) && l.epoch === k.epoch))) matter.push({ ...x, content });
  }
  // Anybody with a key page of their own can put an entry there, also one that looks like this change. So whatever is in it, it counts only when a page of the account has said yes to it.
  // A book of another identity is asked about each of them, so several are asked at a time: a crowd of strangers must not make this take minutes.
  const signers: Read<Whose>[] = [];
  for (let i = 0; i < matter.length; i += AT_ONCE) signers.push(...await Promise.all(matter.slice(i, i + AT_ONCE).map((x) => reading(() => judged(node, x.hash, x.signatures, who, now)))));
  for (const [i, { hash, entry, content }] of matter.entries()) {
    const read = signers[i]!;
    if (!read.known) return unknown(`it cannot be told who has signed ${hash}, which waits on ${mine}: ${read.why}`);
    const whose = read.value;
    if (whose.whose === 'stranger') strangers.push({ hash, outdated: whose.outdated, unread: [...whose.unread, ...(content.known ? [] : [content.why])] });
    else { const c = known(content); if (c.is !== 'other') accepted.push({ ...known(entry), content: c }); }
  }

  // Of the written ones, those of before another epoch of this kernel are over, and so is what is older than the longest window. Until one of the two is reached, or the first entry, more are read.
  let writtenCut = true, written: { entry: Entry; content: Read<Content> }[] = [];
  for (const most of [WRITTEN_FIRST, WRITTEN]) {
    const newest = await newestOf(node, mine, most, now);
    written = [];
    for (const entry of newest.list) written.push({ entry, content: await reading(() => contentOf(entry, mine)) });
    const legsOf = (t: { content: Read<Content> } | undefined): KernelIntentLeg[] => (t?.content.known && t.content.value.is === 'kernel' ? t.content.value.legs : []);
    const oldest = legsOf(written[0]);
    const past = written.reduce((last, t, i) => (legsOf(t).some((l) => same(l) && l.epoch !== k.epoch) ? i : last), -1);
    if (past >= 0) written = written.slice(past + 1);
    writtenCut = !(past >= 0 || newest.total <= newest.list.length || (oldest.length > 0 && oldest.every((l) => Number(l.notAfter) + LONGEST <= now)));
    if (!writtenCut) break;
  }
  for (const { entry, content } of written) { const c = known(content); if (c.is !== 'other') accepted.push({ ...entry, content: c }); }
  return { accepted, strangers, writtenCut, ...(waiting.total > waiting.list.length ? { waitingInAll: waiting.total } : {}) } as AccountEntries;
});

async function judged(node: AccumulateNode, hash: string, signatures: unknown, who: Signers, now: number): Promise<Whose> {
  const here = whoseIs(signatures, who);
  if (here.whose === 'account') return here;
  // A book of another identity may be on another partition: what its keys have signed is then only known there, until the book has said its word. Not found there: none of them has.
  const root = (u: string): string => /^acc:\/\/[^/]+/.exec(u)![0];
  for (const book of who.books) {
    if (root(book) === root(who.account)) continue;
    const r = await answer(node, `acc://${hash}@${book.slice('acc://'.length)}`, now);
    if (r === null) continue;
    if (r.recordType !== 'message' || !String(r.id).toLowerCase().startsWith(`acc://${hash}@`)) return unknown(`the node does not say what ${book} has signed`);
    const there = whoseIs(r.signatures, who);
    if (there.whose === 'account') return there;
    here.outdated.push(...there.outdated.filter((x) => !here.outdated.includes(x)));
    here.unread.push(...there.unread.filter((x) => !here.unread.includes(x)));
  }
  return here;
}

// ── the level ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The version of Accumulate whose patch levels are counted, and those before it, which have none (protocol/enums.yml ExecutorVersion). */
const KOUROU = 'v2-kourou';
const BEFORE_KOUROU = new Set(['v1', 'v1-signatureanchoring', 'v1-doublehashentries', 'v1-halt', 'v2', 'v2-baikonur', 'v2-vandenberg', 'v2-jiuquan']);

/**
 * The KourouPatch level that Accumulate runs at on this partition, by the partition's own ledger; 0 while it lists no change of the rules at all, and at least 1 from the first that it lists, also one without a patch. The ledger lists every change of the rules, and nothing leaves that list (the gateway reads it too,
 * account-facts.ts updateActive). A version that is not known here may have any rules, so it is no level. Accumulate leaves an empty list out, so without one the ledger has to name the version it runs.
 */
export const readLevel = async (node: AccumulateNode, partition: string, now: number): Promise<Read<number>> => {
  const r = await readRules(node, partition, now);
  return r.known ? { known: true, value: r.value.level } : r;
};

/**
 * The level, and with which block of the partition the first change of the rules that its ledger lists began; null: it lists none. That block can be unknown although the level is known. `fifth`: the same for the
 * level at which version 5 begins, and `after` for the first level beyond that one. A listed change without a KourouPatch ends version 4 as KourouPatch1 does (block_rules.py), so it counts as that level, and `plain` says so.
 */
export interface Rules { level: number; from: Read<number | null>; fifth: Read<number | null>; after: Read<number | null>; plain: boolean }
export const readRules = (node: AccumulateNode, partition: string, now: number): Promise<Read<Rules>> => reading(async () => {
  const url = /^(directory|dn)$/i.test(partition) ? 'acc://dn.acme/ledger' : `acc://bvn-${partition.replace(/^bvn-/i, '')}.acme/ledger`;
  const a = await accountAt(node, url, 'systemLedger', now);
  const version = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '');
  if (a.activations === undefined) return version(a.executorVersion) === KOUROU || BEFORE_KOUROU.has(version(a.executorVersion)) ? { level: 0, from: { known: true, value: null }, fifth: { known: true, value: null }, after: { known: true, value: null }, plain: false } : unknown(`${url} does not list the updates of Accumulate`);
  if (!Array.isArray(a.activations)) return unknown(`${url} does not list the updates of Accumulate`);
  let level = 0;
  const blocks: unknown[] = [], tagged: unknown[] = [], later: unknown[] = [];
  for (const x of a.activations as unknown[]) {
    const patch = rec(x) ? (x.kourouPatch === undefined ? 0 : x.kourouPatch) : undefined;
    if (!rec(x) || !count(patch) || !(version(x.version) === KOUROU || (patch === 0 && BEFORE_KOUROU.has(version(x.version))))) return unknown(`${url} names an update of Accumulate that is not known here: ${cut(x)}`);
    level = Math.max(level, patch);
    blocks.push(x.blockIndex);
    if (patch >= KERNEL_V5_BEGINS_AT_LEVEL) tagged.push(x.blockIndex);
    if (patch > KERNEL_V5_BEGINS_AT_LEVEL) later.push(x.blockIndex);
  }
  const said = (b: unknown): b is number => count(b) && b > 0;
  const first = (list: unknown[]): Read<number | null> => (!list.length ? { known: true, value: null } : list.every(said) ? { known: true, value: Math.min(...list) } : { known: false, why: `${url} at ${node.host} does not say with which block the rules changed` });
  return { level: blocks.length ? Math.max(level, KERNEL_V4_ENDS_AT_LEVEL) : 0, from: first(blocks), fifth: first(tagged), after: first(later), plain: blocks.length > 0 && level === 0 };
});

/**
 * In which block of its partition an entry was written: that in which it got its last signature, not that in which it was first seen (`received`). Which statement version can carry it hangs on that block
 * (accumulate-zk-lightclient tools/v5/block_rules.py). The node says it with the receipt of the entry in the main chain of the account. `time`: the time of that block in Unix seconds, from which the verifiers count
 * the seven days that a window can last; null: the receipt does not say it.
 */
export const readWrittenBlock = (node: AccumulateNode, account: string, hash: string, partition: string, now: number): Promise<Read<{ block: number; time: number | null }>> => reading(async () => {
  const no = (why: string): never => unknown(`the Accumulate node ${node.host} does not say in which block ${hash} was written: ${why}`);
  const r = await answer(node, lower(account), now, { queryType: 'chain', name: 'main', entry: hash, includeReceipt: true });
  if (r === null || r.recordType !== 'chainEntry' || String(r.entry).toLowerCase() !== hash) return no('it does not have the entry');
  const receipt = r.receipt;
  if (!rec(receipt) || String(receipt.start).toLowerCase() !== hash || !count(receipt.localBlock) || receipt.localBlock < 1) return no('it gives no receipt with a block');
  // An entry of before a change of the partitions has a block of another one.
  if (receipt.partition !== undefined && !(typeof receipt.partition === 'string' && samePartition(receipt.partition.replace(/^bvn-/i, ''), partition.replace(/^bvn-/i, '')))) return no(`the block is one of ${cut(receipt.partition)} and not of ${partition}`);
  const time = typeof receipt.localBlockTime === 'string' ? Math.floor(Date.parse(receipt.localBlockTime) / 1000) : NaN;
  return { block: receipt.localBlock, time: Number.isSafeInteger(time) && time > 0 ? time : null };
});
