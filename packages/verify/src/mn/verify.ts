/**
 * The offline verifier's Midnight module (midnight-attestor DESIGN_SPEC 10, 15.4; Go reference pkg/zkevmn.Verify at 58dafa6): given a
 * write-back entry `certen-exec-result/1` module `mn`, the trusted release list and the release notes' SHA-256 of it, two separate verdicts.
 *
 *   - authorization: verified, refused{reason} or unverifiable{missing}. Verified means DESIGN 4.4 rules 1-7 and 9, rules 3 and 5 against
 *     headers authenticated offline from the header bundles the entry names (labelled headers:bundle), the header refs equal to the
 *     statement's, both proofs of the statement through the checker, 4.6 steps 1-5 and 9 re-derived from the embedded items, step 8's
 *     foreign-record rule and the derived leaf equal to the outcome's. Rule 8 needs Midnight state: it is listed as kernel_state.
 *     A payment of a shared proof is judged the same way; what only the attestors could judge of it stands in the detail (SHARED_PROOF_NOT_JUDGED).
 *   - execution: attested{threshold, power, recordId} or refused{reason}, never verified: the entry is what threshold attestors of the
 *     release signed, and the signed outcome is tied to the embedded evidence (its leaf re-derived from the items). sharedNode while the
 *     release says the attestors' Midnight nodes are not independent.
 *
 * Every failure is a named refusal (MIDNIGHT_ENTRY_REFUSALS, the Go module's Names); nothing is verified or attested by default or after an
 * unexpected error (both verdicts then refused internal). An option verifyMidnightEntry does not know is refused options:unknown, a name
 * only this package has: Go's Options is a struct.
 */
import { canonEncode, canonParse, JsonError, type JValue } from './canon.js';
import { decode, GoDecodeError, RAW, S, slice, struct, U8 } from './gojson.js';
import { MISSING, replay, type ProofChecker } from './headers.js';
import { control, derive, eq, type OutcomeMN } from './leaf.js';
import { MnRefusal, nameOf, refuse, type CheckerError } from './refusal.js';
import { PROOF_LEN_RISC0, PROOF_LEN_SP1, trustedRelease, type MnRelease } from './release.js';
import { checkStatement, facts, heldHeaders, isBatch, isV5, open, proofValues, PV_LENGTH, PV_LENGTH_V5, servesBatch, servesV5, type StatementRelease } from './statement.js';
import { readDec, readHex } from './wire.js';
import { checkEntry, coreValue, FORMAT, MODULE, type Evidence, type JOutcome } from './writeback.js';
import { verifyRisc0, verifySp1 } from '../zk/groth16/index.js';

export type { ProofChecker } from './headers.js';
export type { CheckerError } from './refusal.js';

export const LABEL_HEADERS_BUNDLE = 'headers:bundle';
export const LABEL_SHARED_NODE = 'sharedNode';
export const MISSING_HEADERS = 'headers';
export const PART_KERNEL_STATE = 'kernel_state';
/** The detail of a verified authorization that rests on a shared proof: the two rules of the attestors that need their clock. */
export const SHARED_PROOF_NOT_JUDGED = "The payment is one of a shared proof. Whether the header where that proof begins was recent enough when the attestors signed, and still under the partition's newest validators, only they could check: no file shows it.";

/**
 * The Go module's Names, in its order, the thirteen `header:` rules of the light client included (midnight-attestor T-32). header_fork,
 * which Go answers for a shared proof but does not list, comes after them.
 * verifyMidnightEntry adds options:unknown.
 */
export const MIDNIGHT_ENTRY_REFUSALS: readonly string[] = Object.freeze([
  'release:parse', 'release:sha256', 'release:proof_lengths', 'release:record_id', 'release:partition', 'entry', 'outcome',
  'evidence', 'internal',
  'signature', 'outcome_below_threshold', 'leaf_mismatch',
  'request:network', 'statement:1', 'statement:2', 'statement:3', 'statement:4', 'statement:5', 'statement:7', 'statement:9',
  'binding', 'proof', 'request:proof_length', 'checker_disagreement',
  'header_unknown', 'headers:refs', 'headers:bundle_format', 'header:WrongChain', 'header:NotFromHead', 'header:proof',
  'header:Frozen', 'header:StoredHeaderTooOld',
  'header:AlreadyStored', 'header:BadPublicValuesLength', 'header:HeaderFromTheFuture', 'header:NotBeforeHead', 'header:NotBelowHead',
  'header:NotForward', 'header:NotFromAStoredHeader', 'header:NotOneHop', 'header:TimeWentBack', 'header:ValidatorSetChanged',
  'header:ValueOutOfRange', 'header:WrongGuestVersion', 'header:WrongStatement',
  'commitment', 'derivation:index', 'derivation:count', 'no_midnight_leg', 'derivation:D-8', 'derivation:D-11', 'payload',
  'bad_record', 'foreign_attestor_record',
  'header_fork',
]);

export interface MnAuthorization {
  result: 'verified' | 'refused' | 'unverifiable';
  reason: string;
  missing: string;
  labels: string[];
  unverifiable: string[];
  detail: string;
}
export interface MnExecution {
  result: 'attested' | 'refused';
  reason: string;
  threshold: number;
  power: number;
  /** 0x and 64 hex digits; zero unless attested */
  recordId: string;
  labels: string[];
  detail: string;
}
export interface MnVerdict { authorization: MnAuthorization; execution: MnExecution }

export interface MnVerifyOptions {
  /** The release file's SHA-256 as the release notes give it. */
  releaseSha256: Uint8Array;
  /** The data of the header bundle entries the entry names, in any order. */
  bundles?: readonly Uint8Array[];
}
const OPTIONS: ReadonlySet<string | symbol> = new Set(['releaseSha256', 'bundles']);

/** The own keys a realm's Object.prototype has by the language (ECMAScript and its Annex B); none is an option. */
const ROOT_KEYS: ReadonlySet<string | symbol> = new Set([
  'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty', '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf',
  'propertyIsEnumerable', 'toString', 'valueOf', '__proto__', 'toLocaleString',
]);

/** The first option, own, hidden or inherited, that MnVerifyOptions does not have. */
function unknownOption(opt: object): string | symbol | undefined {
  // the tests' seam is no option: named first, by its own name, wherever it is (the walk below would refuse it too)
  if ('checker' in opt) return 'checker';
  for (const k of Reflect.ownKeys(opt)) if (!OPTIONS.has(k)) return k;
  // every key of every prototype too, the two options included (an inherited releaseSha256 or bundles is refused: options are own keys), hidden or not, getters and symbols included, up to null (M4 review 2 E2, review 4 G1: a
  // prototype made by Object.create(null) is walked like any other). A prototype may hold `constructor`; the last one, whichever
  // realm made it (review 3 F3), also the names its Object.prototype has by the language, and no other key: what is planted on
  // Object.prototype, enumerable or not, is refused (review 3 F2, review 4 G2). Taking any object for a root gains nothing, as
  // none of those names is an option.
  let n = 0;
  for (let p = Object.getPrototypeOf(opt); p !== null; ) {
    if (++n > 64) return '(a prototype chain longer than 64)';      // a Proxy may give itself as its prototype
    const up = Object.getPrototypeOf(p);
    for (const k of Reflect.ownKeys(p)) if (k !== 'constructor' && !(up === null && ROOT_KEYS.has(k))) return k;
    p = up;
  }
  return undefined;
}

const ZERO_HEX = '0x' + '0'.repeat(64);
const hex = (b: Uint8Array): string => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const MAX_PUBLIC_VALUES = 64 * 1024;

/** @internal The checker verifyMidnightEntry always uses (midnight-attestor wiring.Checker over pkg/zkcheck): stack A whole, then stack B; a wrong length first. */
export const groth16Checker: ProofChecker = {
  checkPair(idA, idB, pv, proofA, proofB): CheckerError | null {
    const stacks: [Uint8Array, Uint8Array, number, (p: Uint8Array, v: Uint8Array, x: Uint8Array) => { holds: boolean; reason?: string }, string][] = [
      [idA, proofA, PROOF_LEN_SP1, verifySp1, 'A'],
      [idB, proofB, PROOF_LEN_RISC0, verifyRisc0, 'B'],
    ];
    for (const [id, proof, want, check, stack] of stacks) {
      if (proof.length !== want) return { refusalName: 'request:proof_length', message: `stack ${stack} proof is ${proof.length} bytes, pinned length ${want}` };
      if (pv.length === 0 || pv.length > MAX_PUBLIC_VALUES) return { refusalName: 'proof', message: `public values are ${pv.length} bytes` };
      const r = check(id, pv, proof);
      if (!r.holds) return { refusalName: 'proof', message: `stack ${stack}: ${r.reason ?? ''}` };
    }
    return null;
  },
};

function both(e: unknown): MnVerdict {
  const n = nameOf(e);
  const d = e instanceof Error ? e.message : String(e);
  return {
    authorization: { result: 'refused', reason: n, missing: '', labels: [], unverifiable: [], detail: d },
    execution: { result: 'refused', reason: n, threshold: 0, power: 0, recordId: ZERO_HEX, labels: [], detail: d },
  };
}

// ── reading the entry (zkevmn readEntry) ──────────────────────────────────────────────────────────────────────────────────────────

const OUTCOME = struct({ BlockHash: S, BlockHeight: S, Domain: S, Kernel: S, Leaf: S, Network: S, OutcomeHash: S, SettlingTx: S, TxHash: S, Kind: U8, Status: U8 });
const EVIDENCE = struct({ HeaderBundle: slice(S), Headers: slice(struct({ ChainIDHash: S, Hash: S, Height: S })), Items: slice(S), ProofA: S, ProofB: S, PublicValues: S });
const CORE = struct({ ActionKey: RAW, Attestors: struct({ RecordID: S, Release: S }), Authorization: struct({ Evidence: EVIDENCE, EvidenceSha256: S }), Outcome: OUTCOME });
const ENTRY = struct({ Format: S, Module: S, Core: RAW, Signatures: RAW });

interface Facts { outcome: OutcomeMN; ev: Evidence }

class Fields {
  err: string | null = null;
  private note(name: string, r: unknown): void {
    if (typeof r === 'string' && this.err === null) this.err = `${name}: ${r}`;
  }
  h32(name: string, s: string): Uint8Array {
    const r = readHex(s, 32);
    this.note(name, r);
    return typeof r === 'string' ? new Uint8Array(32) : r;
  }
  hex(name: string, s: string): Uint8Array {
    const r = readHex(s, -1);
    this.note(name, r);
    return typeof r === 'string' ? new Uint8Array(0) : r;
  }
  dec(name: string, s: string): bigint {
    const r = readDec(s);
    this.note(name, r);
    return typeof r === 'string' ? 0n : r;
  }
}

function readEntry(entry: Uint8Array, rel: MnRelease): Facts {
  let e: { Format: string; Module: string; Core: JValue | undefined; Signatures: JValue | undefined };
  let c: {
    Attestors: { RecordID: string; Release: string };
    Authorization: { Evidence: { HeaderBundle: string[] | null; Headers: { ChainIDHash: string; Hash: string; Height: string }[] | null; Items: string[] | null; ProofA: string; ProofB: string; PublicValues: string } };
    Outcome: JOutcome;
  };
  try {
    e = decode(ENTRY, canonParse(entry));
    if (e.Format !== FORMAT || e.Module !== MODULE || e.Core === undefined || e.Signatures === undefined) return refuse('entry', 'format, module, core and signatures required');
    c = decode(CORE, e.Core);
  } catch (x) {
    if (x instanceof JsonError || x instanceof GoDecodeError) return refuse('entry', x.message);
    throw x;
  }
  const p = new Fields();
  const jo = c.Outcome;
  const o: OutcomeMN = {
    network: p.dec('network', jo.Network), kernel: p.h32('kernel', jo.Kernel), kind: Number(jo.Kind), txHash: p.h32('txHash', jo.TxHash), leaf: p.h32('leaf', jo.Leaf),
    status: Number(jo.Status), blockHeight: p.dec('blockHeight', jo.BlockHeight), blockHash: p.h32('blockHash', jo.BlockHash), settlingTx: p.h32('settlingTx', jo.SettlingTx),
  };
  const je = c.Authorization.Evidence;
  const ev: Evidence = { publicValues: p.hex('publicValues', je.PublicValues), proofA: p.hex('proofA', je.ProofA), proofB: p.hex('proofB', je.ProofB), items: [], headers: [], headerBundle: [] };
  (je.Items ?? []).forEach((it, i) => ev.items.push(p.hex(`items[${i}]`, it)));
  for (const r of je.Headers ?? []) ev.headers.push({ chainIdHash: p.h32('chainIdHash', r.ChainIDHash), height: p.dec('height', r.Height), hash: p.h32('hash', r.Hash) });
  for (const b of je.HeaderBundle ?? []) ev.headerBundle.push(p.h32('headerBundle', b));
  const rid = p.h32('recordId', c.Attestors.RecordID);
  const rsh = p.h32('release', c.Attestors.Release);
  if (p.err !== null) refuse('entry', p.err);
  if (!eq(rid, rel.recordId) || !eq(rsh, rel.sha256)) refuse('entry', "core.attestors is not the trusted release's record id and SHA-256");
  const want = canonEncode(coreValue(o, ev, rid, rsh));
  if (!eq(want, canonEncode(e.Core!))) refuse('entry', 'core is not the core of its own outcome and evidence');
  return { outcome: o, ev };
}

// ── execution ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const MAX64 = (1n << 64n) - 1n;

class TieError extends Error {}

/** The outcome's leaf re-derived from the items for the outcome's own action, with the statement's entry hash and account id (R3-8). */
function tie(f: Facts, rel: StatementRelease): void {
  const o = f.outcome;
  const pv = f.ev.publicValues;
  const [v5, batch] = [servesV5(rel), servesBatch(rel)];
  if (pv.length !== PV_LENGTH && !(v5 && isV5(pv)) && !(batch && open(pv) !== null)) {
    throw new TieError(`the evidence has no statement: ${pv.length} bytes, want ${PV_LENGTH}${v5 ? ` or ${PV_LENGTH_V5}` : ''}${batch ? ' or the opening of a shared proof' : ''}`);
  }
  const { commitment, accountId } = facts(pv);
  let d;
  try {
    d = derive({ txHash: o.txHash, commitment, accountId, headerTime: MAX64 }, { network: o.network, kernel: o.kernel, kind: o.kind, items: f.ev.items });
  } catch (e) {
    if (e instanceof MnRefusal) throw new TieError(`the items do not derive a leaf for the outcome's action: ${e.refusalName}`);
    throw e;
  }
  if (!eq(d.leaf, o.leaf)) throw new TieError('the leaf derived from the items is not core.outcome.leaf');
}

function execution(entry: Uint8Array, rel: MnRelease, f: Facts): MnExecution {
  const refused = (reason: string, detail: string): MnExecution => ({ result: 'refused', reason, threshold: 0, power: 0, recordId: ZERO_HEX, labels: [], detail });
  let c;
  try {
    c = checkEntry(entry, { members: rel.members, threshold: rel.threshold, recordId: rel.recordId, releaseSh: rel.sha256 });
  } catch (e) {
    if (e instanceof MnRefusal) return refused(e.refusalName, e.message);
    throw e;
  }
  try {
    tie(f, rel.statement);
  } catch (e) {
    if (e instanceof TieError) return refused('leaf_mismatch', e.message);
    throw e;
  }
  return { result: 'attested', reason: '', threshold: rel.threshold, power: c.power, recordId: hex(c.recordId), labels: rel.sharedNode ? [LABEL_SHARED_NODE] : [], detail: '' };
}

// ── authorization ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The evidence's header refs are exactly the headers that a reader of the statement must hold (heldHeaders), one per height, ascending. */
function refs(ev: Evidence): void {
  const { chain, refs: want } = heldHeaders(ev.publicValues);
  if (want.length !== ev.headers.length) refuse('headers:refs', `${ev.headers.length} header refs, the statement names ${want.length} headers`);
  want.forEach((x, i) => {
    const y = ev.headers[i]!;
    if (!eq(chain, y.chainIdHash) || x.height !== y.height || !eq(x.hash, y.hash)) refuse('headers:refs', `header ref ${i} is not the statement's header`);
  });
}

/** Both stacks through the checker (DESIGN 4.3); a wrong length is request:proof_length (P3). */
function proofs(ck: ProofChecker, rel: MnRelease, ev: Evidence): void {
  const pv = ev.publicValues;
  const ids = isBatch(pv) ? rel.intent.batch : isV5(pv) ? rel.intent.v5 : rel.intent.v4;
  // The statement was checked before: a release that does not serve it has refused it there.
  if (ids === null) return refuse('statement:2', 'the release does not serve this statement');
  const err = ck.checkPair(ids.a, ids.b, proofValues(pv), ev.proofA, ev.proofB);
  if (err === null) return;
  const n = err.refusalName ?? 'internal';
  if (n === 'proof_length' || n === 'request:proof_length') refuse('request:proof_length', err.message);
  if (n === 'checker_disagreement' || err.isCheckerDisagreement === true) refuse('checker_disagreement', err.message);
  if (n === 'internal' && err.refusalName !== undefined) refuse('internal', err.message);
  refuse('proof', err.message);
}

function authorization(f: Facts, rel: MnRelease, ck: ProofChecker, bundles: readonly Uint8Array[]): MnAuthorization {
  const o = f.outcome;
  const ev = f.ev;
  const refused = (e: MnRefusal): MnAuthorization => ({ result: 'refused', reason: e.refusalName, missing: '', labels: [], unverifiable: [], detail: e.message });
  try {
    const { headers, used } = replay(rel.partition, ev.headerBundle, bundles, ck);
    let inn;
    try {
      inn = checkStatement(rel.statement, headers, { network: o.network, txHash: o.txHash, pvA: ev.publicValues, pvB: ev.publicValues });
    } catch (e) {
      if (e instanceof MnRefusal && e.refusalName === MISSING) return { result: 'unverifiable', reason: '', missing: MISSING_HEADERS, labels: [], unverifiable: [], detail: e.message };
      throw e;
    }
    refs(ev);
    proofs(ck, rel, ev);
    const d = derive(inn, { network: o.network, kernel: o.kernel, kind: o.kind, items: ev.items });
    control(d.payload, rel.foreign);
    if (!eq(d.leaf, o.leaf)) refuse('leaf_mismatch', 'the derived leaf is not core.outcome.leaf');
    return { result: 'verified', reason: '', missing: '', labels: used > 0 ? [LABEL_HEADERS_BUNDLE] : [], unverifiable: [PART_KERNEL_STATE], detail: isBatch(ev.publicValues) ? SHARED_PROOF_NOT_JUDGED : '' };
  } catch (e) {
    if (e instanceof MnRefusal) return refused(e);
    throw e;
  }
}

/**
 * Verify one `certen-exec-result/1` module `mn` entry against one release file, offline. It never throws. The proofs are always checked by
 * this package's Groth16 verifiers of SP1 v6.1.0 and RISC Zero v3.1.0; an option that is not in MnVerifyOptions is refused.
 */
export function verifyMidnightEntry(entry: Uint8Array, releaseFile: Uint8Array, opt: MnVerifyOptions): MnVerdict {
  try {
    const k = unknownOption(opt);
    if (k !== undefined) return both(new MnRefusal('options:unknown', `verifyMidnightEntry has no option ${JSON.stringify(String(k))}`));
  } catch (e) {
    return both(new MnRefusal('internal', `recovered: ${e instanceof Error ? e.message : String(e)}`));
  }
  return verifyEntryWithChecker(entry, releaseFile, opt, groth16Checker);
}

/** @internal verifyMidnightEntry with another proof check: the seam of this package's tests (Go Options.Checker). The package does not export it. */
export function verifyEntryWithChecker(entry: Uint8Array, releaseFile: Uint8Array, opt: MnVerifyOptions, ck: ProofChecker): MnVerdict {
  try {
    let rel: MnRelease;
    let f: Facts;
    try {
      rel = trustedRelease(releaseFile, opt.releaseSha256);
      f = readEntry(entry, rel);
    } catch (e) {
      if (e instanceof MnRefusal) return both(e);
      throw e;
    }
    const execution_ = execution(entry, rel, f);
    const authorization_ = authorization(f, rel, ck, opt.bundles ?? []);
    return { authorization: authorization_, execution: execution_ };
  } catch (e) {
    return both(new MnRefusal('internal', `recovered: ${e instanceof Error ? e.message : String(e)}`));
  }
}
