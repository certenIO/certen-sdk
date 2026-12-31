/**
 * A P_intent statement of version 4 or 5, or a payment of a shared proof (P_batch version 1), checked for the Midnight attestor (DESIGN_SPEC 4.4
 * rules 1-7 and 9, in the anchor's order), as midnight-attestor pkg/statement does it at 58dafa6 (v5.go, batch.go). Proofs and rule 8 are not
 * checked here.
 *
 * A shared proof stands in the evidence opened, in the place of the public values:
 * public values (96) || number of sections (1) || sections (416 each) || which section (1) || leaf (320) || number of steps (1) || steps (33 each).
 * A step is a side (0: the brother is left, 1: right) and the brother. The proofs are over the first 96 bytes only: the check here ties the rest to them.
 */
import { sha256 } from '@noble/hashes/sha2';
import { beBig, concat, eq, isZeroBytes, word, type Intent } from './leaf.js';
import { MnRefusal, refuse } from './refusal.js';

export const STATEMENT_ID = sha256(new TextEncoder().encode('ZKLC/P_intent/v4'));
export const STATEMENT_ID_V5 = sha256(new TextEncoder().encode('ZKLC/P_intent/v5'));
export const STATEMENT_ID_BATCH = sha256(new TextEncoder().encode('ZKLC/P_batch/v1'));
export const PV_LENGTH = 19 * 32;
export const PV_LENGTH_V5 = 17 * 32;
/** Tells the two statements apart. Their lengths differ, and checkStatement holds words 0 and 1 to the length. */
export const isV5 = (pv: Uint8Array): boolean => pv.length === PV_LENGTH_V5;
const [BATCH_VALUES, SECTION, LEAF, STEP, MAX_SECTIONS, MAX_STEPS] = [96, 13 * 32, 10 * 32, 33, 8, 6];
/** The shortest opening: one section, no step. */
const SHORTEST = BATCH_VALUES + 1 + SECTION + 1 + LEAF + 1;
/** Flags of a leaf: those of version 5 and 64. */
const KNOWN_BATCH = 109n;

/** Whether these are the opened public values of a shared proof. */
export const isBatch = (pv: Uint8Array): boolean => pv.length >= SHORTEST && eq(word(pv, 0), STATEMENT_ID_BATCH);

export interface Opened { values: Uint8Array; sections: Uint8Array; section: Uint8Array; leaf: Uint8Array; steps: Uint8Array }

/** The parts of an opening, or null where the bytes are not exactly one. */
export function open(pv: Uint8Array): Opened | null {
  if (!isBatch(pv)) return null;
  const n = pv[BATCH_VALUES]!;
  const end = BATCH_VALUES + 1 + n * SECTION;
  if (n < 1 || n > MAX_SECTIONS || pv.length < end + 1 + LEAF + 1) return null;
  const at = pv[end]!;
  const steps = pv.subarray(end + 1 + LEAF + 1);
  const k = pv[end + 1 + LEAF]!;
  if (at >= n || k > MAX_STEPS || steps.length !== k * STEP) return null;
  for (let i = 0; i < steps.length; i += STEP) if (steps[i]! > 1) return null;
  const sections = pv.subarray(BATCH_VALUES + 1, end);
  return { values: pv.subarray(0, BATCH_VALUES), sections, section: sections.subarray(at * SECTION, (at + 1) * SECTION), leaf: pv.subarray(end + 1, end + 1 + LEAF), steps };
}

/** The root that the leaf and its path lead to. */
export function rootOf(o: Opened): Uint8Array {
  let v = sha256(concat(Uint8Array.of(0), o.leaf));
  for (let i = 0; i < o.steps.length; i += STEP) {
    const brother = o.steps.subarray(i + 1, i + STEP);
    v = sha256(o.steps[i] === 0 ? concat(Uint8Array.of(1), brother, v) : concat(Uint8Array.of(1), v, brother));
  }
  return v;
}

/** The public values that the proofs of a statement are checked against. */
export const proofValues = (pv: Uint8Array): Uint8Array => (isBatch(pv) ? pv.subarray(0, BATCH_VALUES) : pv);

/** What a leg is derived from: the transaction, its entry (the commitment) and the account. */
export function facts(pv: Uint8Array): { txHash: Uint8Array; commitment: Uint8Array; accountId: Uint8Array } {
  const o = open(pv);
  return o === null ? { txHash: word(pv, 8), commitment: word(pv, 9), accountId: word(pv, 14) } : { txHash: word(o.leaf, 0), commitment: word(o.leaf, 2), accountId: word(o.leaf, 3) };
}

/** The words of the headers a statement names, as [height, hash]: the header of N+1 first, then those its ledger states are proven under. */
export const headerWords = (pv: Uint8Array): readonly (readonly [number, number])[] => (isV5(pv) ? [[3, 4], [16, 15]] : [[3, 4], [16, 15], [18, 17]]);
/** Version 5, word 12: RESULTS 1, OWN_AUTHORITY 4 and KERNEL_URL 8 are asked for, UNKNOWN_FIELDS 32 is known and refused. */
const [KNOWN_V5, REQUIRED_V5, UNKNOWN_FIELDS] = [45n, 13n, 32n];
/** In either half of word 11: this or more. */
const RULE_CAP = 65535n;
const MAX64 = (1n << 64n) - 1n;

/**
 * The partition of a statement and the headers that its reader must hold, the lowest first, each height once. A shared proof leans on one header, where its
 * signatures begin: it proves the header of the payment and that of the ledger itself. A height out of range is left out: checkStatement refuses it.
 */
export function heldHeaders(pv: Uint8Array): { chain: Uint8Array; refs: { height: bigint; hash: Uint8Array }[] } {
  const o = open(pv);
  const [from, words, chain] = o === null ? [pv, headerWords(pv), word(pv, 2)] as const : [o.section, [[2, 3]] as const, word(o.section, 0)] as const;
  const refs: { height: bigint; hash: Uint8Array }[] = [];
  for (const [hi, hh] of words) {
    const height = beBig(word(from, hi));
    if (height <= MAX64 && !refs.some((r) => r.height === height)) refs.push({ height, hash: word(from, hh) });
  }
  return { chain, refs: refs.sort((a, b) => (a.height < b.height ? -1 : 1)) };
}

export interface StatementRelease {
  network: bigint;
  bindingId: bigint;
  bindingAddress: Uint8Array; // 20
  chainIdHash: Uint8Array;
  /** Word 11 of version 4. */
  executorVersions: readonly bigint[];
  /** Word 11 of version 5, version + 65536 * level; empty: version 5 is not served. */
  rules: readonly bigint[];
  /** Leaf word 8 of a shared proof, as `rules`; empty: shared proofs are not served. */
  batchRules: readonly bigint[];
}

/** The last 20 bytes of sha256("certen:mn:attestor-binding:v1" || u64be(network)) (DESIGN 4.5). */
export function bindingAddress(network: bigint): Uint8Array {
  const n = new Uint8Array(8);
  for (let i = 7, x = network; i >= 0; i--, x >>= 8n) n[i] = Number(x & 0xffn);
  return sha256(concat(new TextEncoder().encode('certen:mn:attestor-binding:v1'), n)).slice(12);
}

/** Release.Validate: an error text, or null. */
export function validateStatementRelease(r: StatementRelease): string | null {
  if (r.network === 0n || r.bindingId !== r.network) return 'binding id must equal the network';
  if (!eq(r.bindingAddress, bindingAddress(r.network))) return "binding address is not the network's (DESIGN 4.5)";
  if (isZeroBytes(r.chainIdHash)) return 'chainIdHash is zero';
  if (r.executorVersions.length === 0) return 'no executor version allowed';
  const seen = new Set<bigint>();
  for (const v of r.executorVersions) {
    if (v === 0n || v > 255n) return 'executor version outside 1..255';
    if (seen.has(v)) return 'executor version named twice';
    seen.add(v);
  }
  return rulesProblem(r.rules) ?? rulesProblem(r.batchRules);
}

/** The tagged state tree at least, and no half that means "or more". */
function rulesProblem(rules: readonly bigint[]): string | null {
  for (const r of rules) {
    const [version, level] = [r & 0xffffn, r >> 16n];
    if (version < 9n || (version === 9n && level < 2n)) return 'rules without the tagged state tree';
    if (version === RULE_CAP || level === RULE_CAP) return '65535 stands for every larger number';
  }
  return new Set(rules).size === rules.length ? null : 'rules named twice';
}

export interface HeaderRecord {
  height: bigint;
  headerHash: Uint8Array;
  nextValsHash: Uint8Array;
  timeSeconds: bigint;
  timeNanos: bigint;
}
/** The header store: the accepted header at a height, or a MnRefusal. */
export interface Headers {
  lookup(chain: Uint8Array, height: bigint): HeaderRecord;
  /** The header where a shared proof begins is the accepted one, with all its values. */
  start(chain: Uint8Array, from: HeaderRecord): void;
  /** A header that a shared proof proves is the accepted one of its height, where there is one; with `seconds` its time too. */
  agrees(height: bigint, hash: Uint8Array, seconds?: bigint): void;
}

function stored(hs: Headers, chain: Uint8Array, height: bigint, hash: Uint8Array): HeaderRecord {
  let rec: HeaderRecord;
  try {
    rec = hs.lookup(chain, height);
  } catch (e) {
    if (e instanceof MnRefusal) throw e;
    return refuse('internal', String(e));
  }
  if (isZeroBytes(hash) || !eq(rec.headerHash, hash)) refuse('header_unknown', `height ${height}: hash not the stored one`);
  return rec;
}

const w = (pv: Uint8Array, i: number): Uint8Array => word(pv, i);
const wb = (pv: Uint8Array, i: number): bigint => beBig(word(pv, i));

/** statement.Check. */
export function checkStatement(rel: StatementRelease, hs: Headers, req: { network: bigint; txHash: Uint8Array; pvA: Uint8Array; pvB: Uint8Array }): Intent {
  const v = validateStatementRelease(rel);
  if (v !== null) refuse('internal', 'release: ' + v);
  if (req.network !== rel.network) refuse('request:network', String(req.network));
  const pv = req.pvA;
  if (isV5(pv) && servesV5(rel)) return check5(rel, hs, req);
  if (isBatch(pv) && servesBatch(rel)) return checkBatch(rel, hs, req);
  if (pv.length !== PV_LENGTH) refuse('statement:1', `BadPublicValuesLength ${pv.length}`);
  if (req.pvB.length !== PV_LENGTH || !eq(req.pvB, pv)) refuse('statement:1', "stack B public values differ from stack A's");
  if (!eq(w(pv, 0), STATEMENT_ID)) refuse('statement:2', 'WrongStatement');
  if (wb(pv, 1) !== 4n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(w(pv, 2), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  bound(rel, w(pv, 5), w(pv, 6));
  const height = wb(pv, 3);
  const mci = wb(pv, 10);
  const flags = wb(pv, 12);
  if (height > MAX64 || mci > MAX64 || (flags & ~29n) !== 0n) refuse('statement:4', 'ValueOutOfRange');
  const ev = wb(pv, 11);
  if (!(ev <= 255n && rel.executorVersions.includes(ev))) refuse('statement:7', `ExecutorVersionNotAllowed ${ev}`);
  if (!isZeroBytes(w(pv, 13))) refuse('statement:7', 'authority digest not zero');
  const f = Number(flags);
  if ((f & 17) !== 17) refuse('statement:7', 'RequiredFlagsMissing');
  const chain = rel.chainIdHash;
  const hdr = stored(hs, chain, height, w(pv, 4));
  for (let ex = 0; ex < 2; ex++) {
    const h = wb(pv, 16 + 2 * ex);
    if (h > MAX64) refuse('statement:5', `ledger ${ex} height`);
    stored(hs, chain, h, w(pv, 15 + 2 * ex));
  }
  if ((f & 12) !== 12) refuse('statement:7', 'AdapterRequiredFlags');
  if (!eq(w(pv, 8), req.txHash)) refuse('statement:9', 'txHash');
  return { txHash: w(pv, 8).slice(), commitment: w(pv, 9).slice(), accountId: w(pv, 14).slice(), headerTime: hdr.timeSeconds };
}

/** Rule 6: a statement names the Midnight network of the release, by its number and its address. */
function bound(rel: StatementRelease, id: Uint8Array, address: Uint8Array): void {
  if (beBig(id) !== rel.bindingId) refuse('binding', 'the network');
  if (!eq(address, concat(new Uint8Array(12), rel.bindingAddress))) refuse('binding', 'the address');
}

/** Whether the release takes statements of version 5. One that does not answers as if there were no version 5. */
export const servesV5 = (rel: StatementRelease): boolean => rel.rules.length > 0;

/** Whether the release takes shared proofs. One that does not answers as if there were none. */
export const servesBatch = (rel: StatementRelease): boolean => rel.batchRules.length > 0;

/** checkStatement for version 5 (STATEMENTS 19), for a release that serves it. Nothing is signed under rules the release does not list, a CONTROL neither. */
function check5(rel: StatementRelease, hs: Headers, req: { txHash: Uint8Array; pvA: Uint8Array; pvB: Uint8Array }): Intent {
  const pv = req.pvA;
  if (!eq(req.pvB, pv)) refuse('statement:1', "stack B public values differ from stack A's");
  if (!eq(w(pv, 0), STATEMENT_ID_V5)) refuse('statement:2', 'WrongStatement');
  if (wb(pv, 1) !== 5n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(w(pv, 2), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  bound(rel, w(pv, 5), w(pv, 6));
  const [height, mci, rules, flags] = [wb(pv, 3), wb(pv, 10), wb(pv, 11), wb(pv, 12)];
  if (height > MAX64 || mci > MAX64 || rules >= 1n << 32n || (flags & ~KNOWN_V5) !== 0n) refuse('statement:4', 'ValueOutOfRange');
  if (!rel.rules.includes(rules)) refuse('statement:7', `RulesNotListed executor version ${rules & 0xffffn}, patch level ${rules >> 16n}`);
  if ((flags & UNKNOWN_FIELDS) !== 0n) refuse('statement:7', 'UnknownFields');
  if (!isZeroBytes(w(pv, 13))) refuse('statement:7', 'authority digest not zero');
  if ((flags & REQUIRED_V5) !== REQUIRED_V5) refuse('statement:7', 'RequiredFlagsMissing');
  const hdr = stored(hs, rel.chainIdHash, height, w(pv, 4));
  const ledger = wb(pv, 16);
  if (ledger > MAX64) refuse('statement:5', 'ledger height');
  stored(hs, rel.chainIdHash, ledger, w(pv, 15));
  if (!eq(w(pv, 8), req.txHash)) refuse('statement:9', 'txHash');
  return { txHash: w(pv, 8).slice(), commitment: w(pv, 9).slice(), accountId: w(pv, 14).slice(), headerTime: hdr.timeSeconds };
}

/**
 * checkStatement for a payment of a shared proof (STATEMENTS 20.6, in its order), for a release that serves them. The attestors also ask, by their clock, that the
 * validators of the header where the batch begins were still those of the head and that it was not too old. There is no clock here, as for the statements before.
 */
function checkBatch(rel: StatementRelease, hs: Headers, req: { txHash: Uint8Array; pvA: Uint8Array; pvB: Uint8Array }): Intent {
  if (!eq(req.pvB, req.pvA)) refuse('statement:1', "stack B public values differ from stack A's");
  const o = open(req.pvA);
  if (o === null) return refuse('statement:1', 'BadPublicValuesLength: the opening of the batch');
  const [s, l] = [o.section, o.leaf];
  if (wb(o.values, 1) !== 1n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(sha256(o.sections), w(o.values, 2))) refuse('statement:2', 'WrongSections');
  if (!eq(w(s, 0), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  bound(rel, w(s, 12), w(s, 1));
  for (const i of [2, 5, 6, 7, 8]) if (wb(s, i) > MAX64) refuse('statement:4', `ValueOutOfRange section word ${i}`);
  for (const i of [4, 6, 7]) if (wb(l, i) > MAX64) refuse('statement:4', `ValueOutOfRange leaf word ${i}`);
  const [nanos, rules, flags] = [wb(s, 6), wb(l, 8), wb(l, 9)];
  if (nanos >= 1n << 32n || rules >= 1n << 32n || (flags & ~KNOWN_BATCH) !== 0n) refuse('statement:4', 'ValueOutOfRange');
  if (!eq(rootOf(o), w(s, 11))) refuse('statement:5', "NotInBatch: the path does not lead to the section's payments");
  if (!rel.batchRules.includes(rules)) refuse('statement:7', `RulesNotListed executor version ${rules & 0xffffn}, patch level ${rules >> 16n}`);
  if ((flags & UNKNOWN_FIELDS) !== 0n) refuse('statement:7', 'UnknownFields');
  if ((flags & REQUIRED_V5) !== REQUIRED_V5) refuse('statement:7', 'RequiredFlagsMissing');
  hs.start(rel.chainIdHash, { height: wb(s, 2), headerHash: w(s, 3), nextValsHash: w(s, 4), timeSeconds: wb(s, 5), timeNanos: nanos });
  // Two headers that the batch proves: the payment's and the ledger's.
  const [paid, ledger, time] = [wb(l, 4), wb(s, 8), wb(l, 6)];
  if (paid === ledger && !eq(w(l, 5), w(s, 9))) refuse('header_fork', 'the batch names two headers at one height');
  hs.agrees(paid, w(l, 5), time);
  hs.agrees(ledger, w(s, 9));
  if (!eq(w(l, 0), req.txHash)) refuse('statement:9', 'txHash');
  return { txHash: w(l, 0).slice(), commitment: w(l, 2).slice(), accountId: w(l, 3).slice(), headerTime: time };
}
