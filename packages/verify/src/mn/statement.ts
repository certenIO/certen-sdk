/**
 * A P_intent statement of version 4 or 5 checked for the Midnight attestor (DESIGN_SPEC 4.4 rules 1-7 and 9, in the anchor's order), as
 * midnight-attestor pkg/statement does it (version 5: v5.go at 221bec1). Proofs and rule 8 are not checked here.
 */
import { sha256 } from '@noble/hashes/sha2';
import { beBig, concat, eq, isZeroBytes, word, type Intent } from './leaf.js';
import { MnRefusal, refuse } from './refusal.js';

export const STATEMENT_ID = sha256(new TextEncoder().encode('ZKLC/P_intent/v4'));
export const STATEMENT_ID_V5 = sha256(new TextEncoder().encode('ZKLC/P_intent/v5'));
export const PV_LENGTH = 19 * 32;
export const PV_LENGTH_V5 = 17 * 32;
/** Tells the two statements apart. Their lengths differ, and checkStatement holds words 0 and 1 to the length. */
export const isV5 = (pv: Uint8Array): boolean => pv.length === PV_LENGTH_V5;
/** The words of the headers a statement names, as [height, hash]: the header of N+1 first, then those its ledger states are proven under. */
export const headerWords = (pv: Uint8Array): readonly (readonly [number, number])[] => (isV5(pv) ? [[3, 4], [16, 15]] : [[3, 4], [16, 15], [18, 17]]);
/** Version 5, word 12: RESULTS 1, OWN_AUTHORITY 4 and KERNEL_URL 8 are asked for, UNKNOWN_FIELDS 32 is known and refused. */
const [KNOWN_V5, REQUIRED_V5, UNKNOWN_FIELDS] = [45n, 13n, 32n];
/** In either half of word 11: this or more. */
const RULE_CAP = 65535n;
const MAX64 = (1n << 64n) - 1n;

export interface StatementRelease {
  network: bigint;
  bindingId: bigint;
  bindingAddress: Uint8Array; // 20
  chainIdHash: Uint8Array;
  /** Word 11 of version 4. */
  executorVersions: readonly bigint[];
  /** Word 11 of version 5, version + 65536 * level; empty: version 5 is not served. */
  rules: readonly bigint[];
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
  return rulesProblem(r.rules);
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
  if (pv.length !== PV_LENGTH) refuse('statement:1', `BadPublicValuesLength ${pv.length}`);
  if (req.pvB.length !== PV_LENGTH || !eq(req.pvB, pv)) refuse('statement:1', "stack B public values differ from stack A's");
  if (!eq(w(pv, 0), STATEMENT_ID)) refuse('statement:2', 'WrongStatement');
  if (wb(pv, 1) !== 4n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(w(pv, 2), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  bound(rel, pv);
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

/** Rule 6: words 5 and 6 name the Midnight network of the release. */
function bound(rel: StatementRelease, pv: Uint8Array): void {
  if (wb(pv, 5) !== rel.bindingId) refuse('binding', 'word 5');
  if (!eq(w(pv, 6), concat(new Uint8Array(12), rel.bindingAddress))) refuse('binding', 'word 6');
}

/** Whether the release takes statements of version 5. One that does not answers as if there were no version 5. */
export const servesV5 = (rel: StatementRelease): boolean => rel.rules.length > 0;

/** checkStatement for version 5 (STATEMENTS 19), for a release that serves it. Nothing is signed under rules the release does not list, a CONTROL neither. */
function check5(rel: StatementRelease, hs: Headers, req: { txHash: Uint8Array; pvA: Uint8Array; pvB: Uint8Array }): Intent {
  const pv = req.pvA;
  if (!eq(req.pvB, pv)) refuse('statement:1', "stack B public values differ from stack A's");
  if (!eq(w(pv, 0), STATEMENT_ID_V5)) refuse('statement:2', 'WrongStatement');
  if (wb(pv, 1) !== 5n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(w(pv, 2), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  bound(rel, pv);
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
