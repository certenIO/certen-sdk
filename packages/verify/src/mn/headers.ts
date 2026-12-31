/**
 * Header refs authenticated offline (DESIGN_SPEC 10): the header bundles an entry names, replayed through a light-client store started at
 * the release checkpoint, under the rules of AccumulateLightClientV3 as midnight-attestor pkg/headers (Store: update, backfill, freeze)
 * and pkg/zkevmn bundle.go (ParseBundle, replay) have them. The store lives in memory: nothing is written.
 *
 * The clock: offline there is none, so for each proof the store's clock reads the time of the header that proof proves (word 11; when
 * that time is past 2^63 - 1 the clock keeps its last reading, as the Go store does).
 */
import { sha256 } from '@noble/hashes/sha2';
import { canonParse, JsonError } from './canon.js';
import { decode, GoDecodeError, S, slice, struct } from './gojson.js';
import { beBig, eq, isZeroBytes, word } from './leaf.js';
import { MnRefusal, refuse, type CheckerError } from './refusal.js';
import type { HeaderRecord, Headers } from './statement.js';
import { h32Field, hexField, decField } from './wire.js';

export const STEP_STATEMENT_ID = sha256(new TextEncoder().encode('ZKLC/P_step/v3'));
export const AGG_STATEMENT_ID = sha256(new TextEncoder().encode('ZKLC/P_agg/v1'));
const STEP_LENGTH = 16 * 32;
const AGG_LENGTH = 15 * 32;
export const MAX_STALENESS = 365n * 24n * 3600n;
export const MAX_DRIFT = 24n * 3600n;
const MAX64 = (1n << 64n) - 1n;
const MAX_INT64 = (1n << 63n) - 1n;
const NANOS = 1_000_000_000n;
export const BUNDLE_FORMAT = 'certen-mn-headers/1';
/** Not a refusal: the name a lookup answers when a bundle the chain needs was not supplied. */
export const MISSING = 'unverifiable:headers';

export interface PartitionConfig {
  chainIdHash: Uint8Array;
  stepA: Uint8Array;
  stepB: Uint8Array;
  aggA: Uint8Array;
  aggB: Uint8Array;
  stalenessSeconds: bigint;
  maxClockDrift: bigint;
  checkpoint: HeaderRecord;
}

/** Checks both stacks' proofs of one statement: null when both hold. */
export interface ProofChecker {
  checkPair(idA: Uint8Array, idB: Uint8Array, publicValues: Uint8Array, proofA: Uint8Array, proofB: Uint8Array): CheckerError | null;
}

const hdr = (name: string, detail = ''): never => refuse('header:' + name, detail);

/** headers.validate: an error text, or null. */
export function validateConfig(c: PartitionConfig): string | null {
  if (isZeroBytes(c.stepA) || isZeroBytes(c.stepB)) return 'program id is zero';
  if (isZeroBytes(c.chainIdHash)) return 'chainIdHash';
  if (c.stalenessSeconds === 0n || c.stalenessSeconds > MAX_STALENESS) return 'stalenessSeconds';
  if (c.maxClockDrift > MAX_DRIFT) return 'maxClockDriftSeconds';
  if (!isZeroBytes(c.aggA) || !isZeroBytes(c.aggB)) {
    if (isZeroBytes(c.aggA) || isZeroBytes(c.aggB)) return 'agg program id is zero';
    if (eq(c.aggA, c.stepA) || eq(c.aggB, c.stepB)) return 'agg program id equals a step program id';
  }
  const h = c.checkpoint;
  if (h.height === 0n) return 'checkpoint height';
  if (isZeroBytes(h.headerHash)) return 'checkpoint header hash';
  if (isZeroBytes(h.nextValsHash)) return 'checkpoint next validators hash';
  if (h.timeNanos >= NANOS) return 'checkpoint nanos';
  return null;
}

const addSat = (a: bigint, b: bigint): bigint => (a + b > MAX64 ? MAX64 : a + b);
/** now > t + d in uint256, now an int64 */
function after(now: bigint, t: bigint, d: bigint): boolean {
  if (now < 0n) return false;
  const s = addSat(t, d);
  return s !== MAX64 && now > s;
}
const sameRecord = (a: HeaderRecord, b: HeaderRecord): boolean =>
  a.height === b.height && eq(a.headerHash, b.headerHash) && eq(a.nextValsHash, b.nextValsHash) && a.timeSeconds === b.timeSeconds && a.timeNanos === b.timeNanos;
const notLater = (aS: bigint, aN: bigint, bS: bigint, bN: bigint): boolean => aS < bS || (aS === bS && aN <= bN);
const wb = (pv: Uint8Array, i: number): bigint => beBig(word(pv, i));
const w32 = (pv: Uint8Array, i: number): Uint8Array => word(pv, i);
const equalsU64 = (pv: Uint8Array, i: number, x: bigint): boolean => wb(pv, i) === x;

/** One partition's header store (headers.Store), in memory, with the clock the replay gives it. */
export class OfflineStore {
  head: HeaderRecord;
  readonly accepted = new Map<bigint, HeaderRecord>();
  constructor(readonly cfg: PartitionConfig, readonly checker: ProofChecker, readonly now: () => bigint) {
    const e = validateConfig(cfg);
    if (e !== null) refuse('release:partition', `headers: bad config: ${e}`);
    const cp = cfg.checkpoint;
    const t = now();
    if (t < 0n || cp.timeSeconds > addSat(t, cfg.maxClockDrift)) refuse('release:partition', 'headers: bad config: checkpoint time is in the future');
    if (after(t, cp.timeSeconds, cfg.stalenessSeconds)) refuse('release:partition', 'headers: bad config: checkpoint is already stale');
    this.head = cp;
    this.accepted.set(cp.height, cp);
  }

  frozen(): boolean {
    return after(this.now(), this.head.timeSeconds, this.cfg.stalenessSeconds);
  }

  private programs(pv: Uint8Array, oneHop: boolean): [Uint8Array, Uint8Array] {
    const n = pv.length;
    if (n !== STEP_LENGTH && n !== AGG_LENGTH) hdr('BadPublicValuesLength', String(n));
    const st = w32(pv, 0);
    const version = wb(pv, 1);
    if (eq(st, STEP_STATEMENT_ID)) {
      if (n !== STEP_LENGTH) hdr('BadPublicValuesLength', String(n));
      if (version !== 3n) hdr('WrongGuestVersion', String(version));
      const items = wb(pv, 15);
      if (items === 0n) hdr('ValueOutOfRange', 'item count 0');
      if (oneHop && items !== 1n) hdr('NotOneHop', String(items));
      return [this.cfg.stepA, this.cfg.stepB];
    }
    if (eq(st, AGG_STATEMENT_ID) && !isZeroBytes(this.cfg.aggA)) {
      if (n !== AGG_LENGTH) hdr('BadPublicValuesLength', String(n));
      if (version !== 1n) hdr('WrongGuestVersion', String(version));
      if (oneHop) hdr('NotOneHop', 'P_agg');
      return [this.cfg.aggA, this.cfg.aggB];
    }
    return hdr('WrongStatement');
  }

  private static newHeader(pv: Uint8Array): HeaderRecord {
    const [h, ts, ns] = [wb(pv, 8), wb(pv, 11), wb(pv, 12)];
    if (h > MAX64 || ts > MAX64 || ns >= NANOS) hdr('ValueOutOfRange', 'new header field out of range');
    const r: HeaderRecord = { height: h, headerHash: w32(pv, 9).slice(), nextValsHash: w32(pv, 10).slice(), timeSeconds: ts, timeNanos: ns };
    if (isZeroBytes(r.headerHash) || isZeroBytes(r.nextValsHash)) hdr('ValueOutOfRange', 'zero header or validators hash');
    return r;
  }

  private verify(idA: Uint8Array, idB: Uint8Array, pv: Uint8Array, a: Uint8Array, b: Uint8Array): void {
    const err = this.checker.checkPair(idA, idB, pv, a, b);
    if (err === null) return;
    if (err.isCheckerDisagreement === true) hdr('checker_disagreement', err.message);
    const n = err.refusalName;
    if (n === 'request:proof_length') refuse(n, err.message);
    if (n !== undefined && n.startsWith('unavailable:')) hdr(n, err.message);
    hdr('proof', err.message);
  }

  private update(pv: Uint8Array, a: Uint8Array, b: Uint8Array): void {
    if (this.frozen()) hdr('Frozen');
    const [idA, idB] = this.programs(pv, false);
    if (!eq(w32(pv, 2), this.cfg.chainIdHash)) hdr('WrongChain');
    const h = this.head;
    if (!equalsU64(pv, 3, h.height) || !eq(w32(pv, 4), h.headerHash) || !eq(w32(pv, 5), h.nextValsHash) || !equalsU64(pv, 6, h.timeSeconds) ||
      !equalsU64(pv, 7, h.timeNanos)) hdr('NotFromHead');
    const n = OfflineStore.newHeader(pv);
    if (n.height <= h.height) hdr('NotForward');
    if (notLater(n.timeSeconds, n.timeNanos, h.timeSeconds, h.timeNanos)) hdr('TimeWentBack');
    const t = this.now();
    if (t < 0n || n.timeSeconds > addSat(t, this.cfg.maxClockDrift)) hdr('HeaderFromTheFuture');
    this.verify(idA, idB, pv, a, b);
    this.head = n;
    this.accepted.set(n.height, n);
  }

  private backfill(pv: Uint8Array, a: Uint8Array, b: Uint8Array): void {
    if (this.frozen()) hdr('Frozen');
    const [idA, idB] = this.programs(pv, true);
    if (!eq(w32(pv, 2), this.cfg.chainIdHash)) hdr('WrongChain');
    const from = wb(pv, 3);
    if (from > MAX64) hdr('NotFromAStoredHeader', 'height out of range');
    const r = this.accepted.get(from);
    if (r === undefined || !eq(w32(pv, 4), r.headerHash) || !eq(w32(pv, 5), r.nextValsHash) || !equalsU64(pv, 6, r.timeSeconds) || !equalsU64(pv, 7, r.timeNanos)) {
      return hdr('NotFromAStoredHeader');
    }
    if (after(this.now(), r.timeSeconds, this.cfg.stalenessSeconds)) hdr('StoredHeaderTooOld');
    if (!eq(r.nextValsHash, this.head.nextValsHash)) hdr('ValidatorSetChanged');
    const n = OfflineStore.newHeader(pv);
    if (n.height <= from) hdr('NotForward');
    if (n.height >= this.head.height) hdr('NotBelowHead');
    if (!(n.timeSeconds < this.head.timeSeconds || (n.timeSeconds === this.head.timeSeconds && n.timeNanos < this.head.timeNanos))) hdr('NotBeforeHead');
    if (this.accepted.has(n.height)) hdr('AlreadyStored');
    if (notLater(n.timeSeconds, n.timeNanos, r.timeSeconds, r.timeNanos)) hdr('TimeWentBack');
    this.verify(idA, idB, pv, a, b);
    this.accepted.set(n.height, n);
  }

  /** Store.Submit: known, update from the head, or backfill. */
  submit(pv: Uint8Array, a: Uint8Array, b: Uint8Array): void {
    if (this.frozen()) hdr('Frozen');
    if ((pv.length === STEP_LENGTH || pv.length === AGG_LENGTH) && wb(pv, 8) <= MAX64) {
      let n: HeaderRecord | null = null;
      try {
        n = OfflineStore.newHeader(pv);
      } catch (e) {
        if (!(e instanceof MnRefusal)) throw e;
      }
      if (n !== null) {
        const r = this.accepted.get(n.height);
        if (r !== undefined && sameRecord(r, n)) return;
      }
      if (equalsU64(pv, 3, this.head.height)) return this.update(pv, a, b);
      return this.backfill(pv, a, b);
    }
    this.update(pv, a, b);
  }
}

// ── bundles (pkg/zkevmn bundle.go) ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface BundleProof { kind: string; publicValues: Uint8Array; proofA: Uint8Array; proofB: Uint8Array }
export interface Bundle { chainIdHash: Uint8Array; fromHeight: bigint; toHeight: bigint; proofs: BundleProof[] }

/** The Accumulate entry hash of a DoubleHashDataEntry holding the bundle bytes as its one data field: sha256(sha256(data)). */
export const bundleEntryHash = (data: Uint8Array): Uint8Array => sha256(sha256(data));

function headerWord(pv: Uint8Array, i: number): bigint | null {
  if (pv.length < 32 * (i + 1)) return null;
  const w = word(pv, i);
  if (!isZeroBytes(w.subarray(0, 24))) return null;
  return beBig(w.subarray(24));
}

function span(proofs: BundleProof[]): [bigint, bigint] {
  let from = 0n;
  let to = 0n;
  proofs.forEach((p, i) => {
    const f = headerWord(p.publicValues, 3);
    const n = headerWord(p.publicValues, 8);
    if (f === null || n === null) refuse('headers:bundle_format', `proof ${i} has no header heights`);
    if (i === 0) from = f!;
    if (n! > to) to = n!;
  });
  return [from, to];
}

const BUNDLE = struct({ ChainIDHash: S, Format: S, FromHeight: S, ToHeight: S, Proofs: slice(struct({ Kind: S, ProofA: S, ProofB: S, PublicValues: S })) });
interface JBundle { ChainIDHash: string; Format: string; FromHeight: string; ToHeight: string; Proofs: { Kind: string; ProofA: string; ProofB: string; PublicValues: string }[] | null }

/** ParseBundle: canonical bytes, exact layout, kinds "step"/"agg", heights matching its proofs. */
export function parseBundle(b: Uint8Array): Bundle {
  let j: JBundle;
  try {
    const v = canonParse(b);
    try {
      j = decode<JBundle>(BUNDLE, v);
    } catch (e) {
      if (e instanceof GoDecodeError) return refuse('headers:bundle_format', e.message);
      throw e;
    }
  } catch (e) {
    if (e instanceof JsonError) return refuse('headers:bundle_format', 'not canonical: ' + e.message);
    throw e;
  }
  const proofs = j.Proofs ?? [];
  if (j.Format !== BUNDLE_FORMAT || proofs.length === 0) refuse('headers:bundle_format', `format ${JSON.stringify(j.Format)}, ${proofs.length} proofs`);
  const errs: string[] = [];
  const out: Bundle = { chainIdHash: h32Field(errs, 'chainIdHash', j.ChainIDHash), fromHeight: decField(errs, 'fromHeight', j.FromHeight), toHeight: decField(errs, 'toHeight', j.ToHeight), proofs: [] };
  for (let i = 0; i < proofs.length; i++) {
    const x = proofs[i]!;
    if (x.Kind !== 'step' && x.Kind !== 'agg') refuse('headers:bundle_format', `proof ${i} kind ${JSON.stringify(x.Kind)}`);
    out.proofs.push({ kind: x.Kind, publicValues: hexField(errs, 'publicValues', x.PublicValues), proofA: hexField(errs, 'proofA', x.ProofA), proofB: hexField(errs, 'proofB', x.ProofB) });
  }
  if (errs.length > 0) refuse('headers:bundle_format', errs[0]!);
  const [from, to] = span(out.proofs);
  if (from !== out.fromHeight || to !== out.toHeight) refuse('headers:bundle_format', 'fromHeight/toHeight are not the span of the proofs');
  out.proofs.forEach((x, i) => {
    if ((x.kind === 'step') !== eq(word(x.publicValues, 0), STEP_STATEMENT_ID)) refuse('headers:bundle_format', `proof ${i}: kind is not its statement's`);
  });
  return out;
}

/** The lookup over a replayed store (offlineHeaders). */
export class OfflineHeaders implements Headers {
  constructor(readonly store: OfflineStore, readonly chain: Uint8Array, public complete: boolean) {}
  lookup(chain: Uint8Array, height: bigint): HeaderRecord {
    if (!eq(chain, this.chain)) refuse('statement:3', 'partition not in the release list');
    const r = this.store.accepted.get(height);
    if (r !== undefined) return r;
    if (!this.complete) refuse(MISSING, String(height));
    return refuse('header_unknown', String(height));
  }
  start(chain: Uint8Array, from: HeaderRecord): void {
    if (!sameRecord(this.lookup(chain, from.height), from)) refuse('header_unknown', String(from.height));
  }
  agrees(height: bigint, hash: Uint8Array, seconds?: bigint): void {
    const r = this.store.accepted.get(height);
    if (r !== undefined && (!eq(r.headerHash, hash) || (seconds !== undefined && seconds !== r.timeSeconds))) refuse('header_fork', String(height));
  }
}

const hexKey = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** replay: the store started at the checkpoint, fed every proof of the named bundles in the entry's order. */
export function replay(cfg: PartitionConfig, named: readonly Uint8Array[], supplied: readonly Uint8Array[], ck: ProofChecker): { headers: OfflineHeaders; used: number } {
  const byHash = new Map<string, Uint8Array>();
  for (const b of supplied) byHash.set(hexKey(bundleEntryHash(b)), b);
  const seen = new Set<string>();
  for (const h of named) {
    if (seen.has(hexKey(h))) refuse('headers:bundle_format', 'the entry names a bundle twice');
    seen.add(hexKey(h));
  }
  if (cfg.checkpoint.timeSeconds > MAX_INT64) refuse('release:partition', 'checkpoint time out of range');
  let now = cfg.checkpoint.timeSeconds;
  const st = new OfflineStore(cfg, ck, () => now);
  const hs = new OfflineHeaders(st, cfg.chainIdHash, named.length > 0);
  let used = 0;
  for (const h of named) {
    const data = byHash.get(hexKey(h));
    if (data === undefined) {
      hs.complete = false;
      break;
    }
    const b = parseBundle(data);
    if (!eq(b.chainIdHash, cfg.chainIdHash)) refuse('header:WrongChain', "the bundle's chainIdHash is not the release partition");
    for (const p of b.proofs) {
      const t = headerWord(p.publicValues, 11);
      if (t !== null && t <= MAX_INT64) now = t;
      st.submit(p.publicValues, p.proofA, p.proofB);
    }
    used++;
  }
  return { headers: hs, used };
}
