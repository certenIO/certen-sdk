/** The history of a key page, and how it decides (ZKEV1 9.6: steps 6 and 7, Replay). The operations are those of src/s3/govvote.ts. */
import { compareBytes, KeyPage, signatureDidInitiate, signerOf, type KeySpec } from '../../s3/model.js';
import { AccUrl, payerOf } from '../../s3/acc.js';
import { applyEvent, firstRaising, genesisPage, type Initiator, type ReplayEvent } from '../../s3/govvote.js';
import { DELEGATION_DEPTH_LIMIT, DelegationDepthExceeded, NotKeySignature, publicKeyHash, SigtypeError, unwrap, verifyKeySignature } from '../../sigtypes/verify.js';
import { hex, unhex, type Hex } from '../bytes.js';
import { need, Refusal } from '../refusal.js';
import { shown, type Account, type Entry } from './account.js';
import { count, hashIn, inner, isKey, isMessage, isVote, same, text, texts, type WireNode } from './wire.js';

export type Signer = { key: Hex; type: string } | ({ delegate: string } & Decided);
export interface Decided { page: string; version: number; threshold: number; signers: Signer[] }

/** The transaction that is asked about. */
export interface About { hash: Hex; /** its id, in lower case */ id: string; transaction: WireNode; network: string }

interface State { block: bigint; page: KeyPage }
/** A page at a vote. sure: no updateKey in the block of the vote leaves open which of two states it was. */
interface OnPage { page: KeyPage; sure: boolean }
const ACCEPT = 0n;
const REJECT = 1n;
const SUGGEST = 3n;
const BEGINS = ['CreateIdentity', 'CreateKeyBook', 'CreateKeyPage', 'SyntheticCreateIdentity'];
const NOTHING_HERE = ['SyntheticDepositCredits', 'BurnCredits'];

/** What a step of the replay cannot do is no history of this page. */
const replayed = <T>(url: string, f: () => T): T => {
  try {
    return f();
  } catch (e) {
    throw e instanceof Error ? new Refusal('authority_history', `${url}: ${e.message}`) : e;
  }
};

/** Who began an updateKey: its signature has to be the one that the header names. */
function initiator(e: Entry, url: string): Initiator {
  shown(e.began !== undefined, 'authority_history_missing', `the signature that began ${e.hash}, an updateKey of ${url}`);
  const header = inner(e.transaction!, 'header');
  need(signatureDidInitiate(e.began, (header.fields.get('initiator') as Uint8Array | undefined) ?? new Uint8Array(32)), 'authority_history', `another signature than the one that began ${e.hash}`);
  const signer = signerOf(e.began);
  need(signer !== undefined, 'authority_history', `the signature that began ${e.hash} names no signer`);
  const keyHash = isKey(e.began) ? publicKeyHash(e.began.cls, e.began.fields.get('publicKey') as Uint8Array) : undefined;
  return { payer: payerOf(signer), ...(keyHash !== undefined && { keyHash }) };
}

const entries = (p: KeyPage): string => p.keys.map((k) => `${hex(k.publicKeyHash)} ${k.delegate?.key ?? ''}`).sort().join();

/** Every state that the page was in, from its creation to the state in the file. */
function history(a: Account): State[] {
  const main = a.chains.get('main')!;
  const index = a.chains.get('main-index')!;
  shown(main.whole && index.whole && [...main.entries.values()].every((e) => e.transaction !== undefined), 'authority_history_missing', `the main chain of ${a.url} is not opened whole`);
  const now = KeyPage.from(a.state);
  const states: State[] = [];
  let page: KeyPage | undefined;
  let raising: number | undefined;
  const events = [...main.entries].map(([at, e]): ReplayEvent => ({ entryHash: e.hash.slice(2), localBlock: Number(index.blockOf(at)), txn: e.transaction! }));
  for (const [at, e] of main.entries) {
    const transaction = e.transaction!;
    const body = inner(transaction, 'body');
    const known = page === undefined ? BEGINS.includes(body.cls) : body.cls === 'UpdateKeyPage' || body.cls === 'UpdateKey' || NOTHING_HERE.includes(body.cls);
    shown(known, 'authority_history_missing', `entry ${at} of ${a.url} is a ${body.cls}: what it does to a page is not known here`);
    if (NOTHING_HERE.includes(body.cls)) continue;
    const event = { ...events[Number(at)]!, ...(body.cls === 'UpdateKey' && { initiator: initiator(e, a.url) }) };
    const next = page?.copy();
    page = replayed(a.url, () => (next === undefined ? genesisPage(a.url, transaction) : (applyEvent(next, event, raising !== undefined && at >= raising), next)));
    if (next === undefined) raising = replayed(a.url, () => firstRaising(page!, events, now.version));
    if (body.cls === 'CreateKeyPage') for (const k of page.keys) k.delegate = null; // the executor takes the hashes only
    const hashes = page.keys.map((k) => hex(k.publicKeyHash)).filter((h) => h !== '0x');
    shown(new Set(hashes).size === hashes.length, 'authority_key_twice', `${a.url} has one key in two entries`);
    states.push({ block: index.blockOf(at), page: page.copy() });
  }
  const fits = page !== undefined && page.version === now.version && page.acceptThreshold === now.acceptThreshold && page.rejectThreshold === now.rejectThreshold
    && page.responseThreshold === now.responseThreshold && entries(page) === entries(now);
  need(fits, 'authority_history', `the main chain of ${a.url} does not lead to its state`);
  return states;
}

/** A vote for the transaction by one way, as a page's signature chain has it. */
interface Vote {
  at: bigint;
  vote: bigint;
  /** what the page has to have: the hash of a key, or a delegate */
  has: (k: KeySpec) => boolean;
  /** the same in words */
  entry: string;
  /** null: the version that the page had then, as a delegate's vote names none */
  version: bigint | null;
  key?: { key: Hex; type: string };
  delegate?: WireNode;
}

/** What this entry is for this transaction, this page and this way, or null when it is for something else. */
function voteOf(at: bigint, s: WireNode, page: Account, way: readonly string[], x: About): Vote | null {
  if (isMessage(s)) return null;
  if (isVote(s)) {
    const to = texts(s, 'delegator');
    if (text(s, 'txID').toLowerCase() !== x.id || to.length !== way.length + 1 || ![page.url, ...way].every((u, i) => same(u, to[i]!))) return null;
    const vote = count(s, 'vote');
    if (vote === SUGGEST) return null;
    const authority = text(s, 'authority');
    const url = AccUrl.parse(authority)!;
    return { at, vote, has: (k) => k.delegate !== null && url.equal(k.delegate), entry: `delegate ${authority.toLowerCase()}`, version: null, delegate: s };
  }
  let of: { inner: WireNode; delegators: string[] };
  try {
    of = unwrap(s);
  } catch (e) {
    if (e instanceof NotKeySignature || e instanceof DelegationDepthExceeded) throw new Refusal('authority_chain', `entry ${at} of the signature chain of ${page.url}: ${e.message}`);
    throw e;
  }
  const nearestFirst = [...of.delegators].reverse();
  if (!same(text(of.inner, 'signer'), page.url) || nearestFirst.length !== way.length || !way.every((u, i) => same(u, nearestFirst[i]!))) return null;
  const vote = count(of.inner, 'vote');
  if (vote === SUGGEST) return null;
  let v;
  try {
    v = verifyKeySignature(s, { txHash: unhex(x.hash), transaction: x.transaction, networkName: x.network, taken: true });
  } catch (e) {
    if (e instanceof SigtypeError) {
      shown(!e.verdict.startsWith('named:'), 'authority_vote_unjudged', `the signature at entry ${at} of ${page.url}: ${e.message}`);
      return null; // for another transaction
    }
    throw e;
  }
  shown(v.signsVote, 'authority_vote_unsigned', `the signature at entry ${at} of ${page.url} does not cover its vote`);
  return { at, vote, has: (k) => compareBytes(k.publicKeyHash, v.keyHash) === 0, entry: `key ${hex(v.keyHash)}`, version: count(of.inner, 'signerVersion'), key: { key: hex(v.keyHash), type: v.innerType } };
}

const orOne = (n: bigint): bigint => (n === 0n ? 1n : n);

/** What the page says once it has these votes, or null when it says nothing yet. */
function decides(p: KeyPage, votes: readonly Vote[]): 'accept' | 'reject' | 'abstain' | null {
  const all = BigInt(votes.length);
  const of = (v: bigint): bigint => BigInt(votes.filter((x) => x.vote === v).length);
  const [a, r, left] = [of(ACCEPT), of(REJECT), BigInt(p.keys.length) - all];
  const [toAccept, toReject] = [orOne(p.acceptThreshold), p.rejectThreshold === 0n ? orOne(p.acceptThreshold) : p.rejectThreshold];
  if (all < p.responseThreshold) return null;
  if (a >= toAccept) return 'accept';
  if (r >= toReject) return 'reject';
  return a + left < toAccept && r + left < toReject ? 'abstain' : null;
}

export class Pages {
  readonly used = new Set<Account>();
  private readonly histories = new Map<Account, State[]>();
  constructor(readonly accounts: ReadonlyMap<string, Account>, readonly x: About) {}

  private states(a: Account): State[] {
    return this.histories.get(a) ?? this.histories.set(a, history(a)).get(a)!;
  }

  /** Step 7: that the page `origin` of `book` accepted by this way when it took `cause`, and who did it. */
  judge(book: string, origin: string, cause: string, way: readonly string[]): Decided {
    const [b, o] = [book.toLowerCase(), origin.toLowerCase()];
    need(way.length <= DELEGATION_DEPTH_LIMIT && o.startsWith(b + '/') && /^[1-9]\d*$/.test(o.slice(b.length + 1)), 'authority_page', `${origin} for ${book}`);
    const a = this.accounts.get(o);
    shown(a !== undefined, 'authority_bytes_missing', `the page ${origin}`);
    need(a.state.cls === 'KeyPage', 'authority_page', `${origin} is a ${a.state.cls}`);
    this.used.add(a);
    const states = this.states(a);

    const chain = a.chains.get('signature')!;
    const hash = hashIn(cause);
    const end = [...chain.entries].find(([, e]) => e.hash === hash)?.[0];
    shown(end !== undefined, chain.whole ? 'authority_cause_elsewhere' : 'authority_bytes_missing', `${cause} on the signature chain of ${origin}`);
    shown(chain.entries.get(end)!.signed !== undefined, 'authority_bytes_missing', `the signature ${cause}`);
    let from = end;
    while (chain.entries.get(from - 1n)?.signed !== undefined) from--;
    const votes: Vote[] = [];
    for (let at = from; at <= end; at++) {
      const v = voteOf(at, chain.entries.get(at)!.signed!, a, way, this.x);
      if (v !== null) votes.push(v);
    }
    need(votes.at(-1)?.at === end, 'authority_cause', `${cause} is no vote of ${origin} for this transaction`);

    // The executor's set of votes. It is emptied by a new version of the page and by each decision, and counts by the number of the entry.
    let set: { vote: Vote; entry: number; on: OnPage }[] = [];
    for (const vote of votes) {
      const on = this.pageAt(a, states, vote);
      if (set[0]?.on.page.version !== on.page.version) set = [];
      const same = set.every((y) => y.on.page === on.page && y.on.sure) && (set.length === 0 || on.sure);
      shown(same, 'authority_key_replaced', `an updateKey of ${origin} stands between two votes, or may stand there, and it can move the entries`);
      const entry = on.page.keys.findIndex(vote.has);
      set = [...set.filter((y) => y.entry !== entry), { vote, entry, on }];
      const said = decides(on.page, set.map((y) => y.vote));
      if (vote.at < end) {
        if (said !== null) set = [];
        continue;
      }
      // what empties a set besides is not seen here, so a count that does not come out says nothing against the file
      shown(said === 'accept', 'authority_threshold', `${set.length} votes that are shown for ${origin} ${said === null ? 'do not decide' : `say ${said}`} at entry ${end}`);
    }
    const { page } = set[0]!.on;
    return {
      page: origin, version: Number(page.version), threshold: Number(orOne(page.acceptThreshold)),
      signers: set.filter((y) => y.vote.vote === ACCEPT).map((y) => y.vote.key ?? this.follow(y.vote.delegate!)),
    };
  }

  private follow(v: WireNode): Signer {
    const delegate = text(v, 'authority');
    return { delegate, ...this.judge(delegate, text(v, 'origin'), text(v, 'cause'), texts(v, 'delegator')) };
  }

  /** 7d: the page as it was when it took this vote. */
  private pageAt(a: Account, states: readonly State[], v: Vote): OnPage {
    const block = a.chains.get('signature-index')!.blockOf(v.at);
    const earlier = states.filter((s) => s.block < block).at(-1);
    let could = [...(earlier === undefined ? [] : [earlier]), ...states.filter((s) => s.block === block)].map((s) => s.page);
    if (v.version !== null) {
      could = could.filter((p) => p.version === v.version);
      need(could.length > 0, 'authority_version', `${a.url} had no version ${v.version} in block ${block}`);
    }
    could = could.filter((p) => p.keys.some(v.has));
    const last = could.at(-1);
    need(last !== undefined, 'authority_key', `${a.url} did not have the ${v.entry} in block ${block}`);
    shown(could.every((p) => p.version === last.version), 'authority_order', `whether ${a.url} changed before or after a vote in block ${block}`);
    return { page: last, sure: could.length === 1 };
  }
}
