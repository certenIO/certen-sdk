/**
 * A P_intent v4 statement checked for the Midnight attestor (DESIGN_SPEC 4.4 rules 1-7 and 9, in the anchor's order), as
 * midnight-attestor pkg/statement does it. Proofs and rule 8 are not checked here.
 */
import { sha256 } from '@noble/hashes/sha2';
import { beBig, concat, eq, isZeroBytes, word, type Intent } from './leaf.js';
import { MnRefusal, refuse } from './refusal.js';

export const STATEMENT_ID = sha256(new TextEncoder().encode('ZKLC/P_intent/v4'));
export const PV_LENGTH = 19 * 32;
const MAX64 = (1n << 64n) - 1n;

export interface StatementRelease {
  network: bigint;
  bindingId: bigint;
  bindingAddress: Uint8Array; // 20
  chainIdHash: Uint8Array;
  executorVersions: readonly bigint[];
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
  return null;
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
  if (pv.length !== PV_LENGTH) refuse('statement:1', `BadPublicValuesLength ${pv.length}`);
  if (req.pvB.length !== PV_LENGTH || !eq(req.pvB, pv)) refuse('statement:1', "stack B public values differ from stack A's");
  if (!eq(w(pv, 0), STATEMENT_ID)) refuse('statement:2', 'WrongStatement');
  if (wb(pv, 1) !== 4n) refuse('statement:2', 'WrongGuestVersion');
  if (!eq(w(pv, 2), rel.chainIdHash)) refuse('statement:3', 'WrongChain');
  if (wb(pv, 5) !== rel.bindingId) refuse('binding', 'word 5');
  if (!eq(w(pv, 6), concat(new Uint8Array(12), rel.bindingAddress))) refuse('binding', 'word 6');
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
