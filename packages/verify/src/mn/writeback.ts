/**
 * The write-back entry `certen-exec-result/1`, module `mn` (DESIGN_SPEC 9 W3-W5, 15.4), as midnight-attestor pkg/writeback builds core and
 * checks an entry: canonical bytes, exact layout, core byte-equal to the core of the outcome and evidence it carries, signatures sorted by
 * slot, each the slot's outcome key's JubJub Schnorr signature over [degradeToTransient(outcomeHash)], and at least the threshold power.
 */
import { sha256 } from '@noble/hashes/sha2';
import { arr, canonEncode, canonParse, dec, hexv, JsonError, num, obj, str, type JValue } from './canon.js';
import { decode, GoDecodeError, INT, RAW, S, slice, struct, U8 } from './gojson.js';
import { degradeToTransient, FIELD, verifySchnorr, type Point } from './jubjub.js';
import { beBig, eq, outcomeHash, OUTCOME_DOMAIN, STATUS_EXPIRED_WINDOW_PASSED, STATUS_SETTLED, type OutcomeMN, isZeroBytes } from './leaf.js';
import { refuse } from './refusal.js';
import type { MemberKeys } from './release.js';
import { readDec, readHex } from './wire.js';

export const FORMAT = 'certen-exec-result/1';
export const MODULE = 'mn';

export interface HeaderRef { chainIdHash: Uint8Array; height: bigint; hash: Uint8Array }
export interface Evidence {
  publicValues: Uint8Array;
  proofA: Uint8Array;
  proofB: Uint8Array;
  items: Uint8Array[];
  headers: HeaderRef[];
  headerBundle: Uint8Array[];
}

function evidenceValue(e: Evidence): JValue {
  return obj({
    publicValues: hexv(e.publicValues), proofA: hexv(e.proofA), proofB: hexv(e.proofB), items: arr(...e.items.map(hexv)),
    headers: arr(...e.headers.map((r) => obj({ chainIdHash: hexv(r.chainIdHash), height: dec(r.height), hash: hexv(r.hash) }))),
    headerBundle: arr(...e.headerBundle.map(hexv)),
  });
}

function outcomeValue(o: OutcomeMN): JValue {
  return obj({
    domain: hexv(OUTCOME_DOMAIN), network: dec(o.network), kernel: hexv(o.kernel), kind: num(o.kind), txHash: hexv(o.txHash), leaf: hexv(o.leaf),
    status: num(o.status), blockHeight: dec(o.blockHeight), blockHash: hexv(o.blockHash), settlingTx: hexv(o.settlingTx), outcomeHash: hexv(outcomeHash(o)),
  });
}

/** writeback.Core: the canonical core, or a refusal outcome / evidence. */
export function coreValue(o: OutcomeMN, ev: Evidence, recordId: Uint8Array, releaseSh: Uint8Array): JValue {
  if (o.status < STATUS_SETTLED || o.status > STATUS_EXPIRED_WINDOW_PASSED) refuse('outcome', `status ${o.status}`);
  if ((o.status === STATUS_SETTLED) === isZeroBytes(o.settlingTx)) refuse('outcome', 'settlingTx must be set exactly when settled');
  if (ev.publicValues.length === 0 || ev.proofA.length === 0 || ev.proofB.length === 0 || ev.items.length === 0) refuse('evidence', 'statement, both proofs and the items are required');
  const evv = evidenceValue(ev);
  return obj({
    actionKey: obj({ network: dec(o.network), kernel: hexv(o.kernel), kind: num(o.kind), txHash: hexv(o.txHash) }),
    outcome: outcomeValue(o),
    authorization: obj({ evidenceSha256: hexv(sha256(canonEncode(evv))), evidence: evv }),
    attestors: obj({ recordId: hexv(recordId), release: hexv(releaseSh) }),
  });
}

export interface Trust { members: MemberKeys[]; threshold: number; recordId: Uint8Array; releaseSh: Uint8Array }
export interface Checked { outcome: OutcomeMN; power: number; recordId: Uint8Array }

const ENTRY = struct({
  Format: S, Module: S,
  Core: struct({
    ActionKey: struct({ Kernel: S, Network: S, TxHash: S, Kind: U8 }),
    Attestors: struct({ RecordID: S, Release: S }),
    Authorization: struct({ Evidence: RAW, EvidenceSha256: S }),
    Outcome: struct({ BlockHash: S, BlockHeight: S, Domain: S, Kernel: S, Leaf: S, Network: S, OutcomeHash: S, SettlingTx: S, TxHash: S, Kind: U8, Status: U8 }),
  }),
  Signatures: slice(struct({ Slot: INT, Signature: struct({ Announcement: struct({ X: S, Y: S }), Response: S }) })),
});
export const EVIDENCE = struct({ HeaderBundle: slice(S), Headers: slice(struct({ ChainIDHash: S, Hash: S, Height: S })), Items: slice(S), ProofA: S, ProofB: S, PublicValues: S });
export interface JOutcome { BlockHash: string; BlockHeight: string; Domain: string; Kernel: string; Leaf: string; Network: string; OutcomeHash: string; SettlingTx: string; TxHash: string; Kind: bigint; Status: bigint }
export interface JEvidence { HeaderBundle: string[] | null; Headers: { ChainIDHash: string; Hash: string; Height: string }[] | null; Items: string[] | null; ProofA: string; ProofB: string; PublicValues: string }
interface JEntry {
  Format: string; Module: string;
  Core: { Attestors: { RecordID: string; Release: string }; Authorization: { Evidence: JValue | undefined; EvidenceSha256: string }; Outcome: JOutcome };
  Signatures: { Slot: bigint; Signature: { Announcement: { X: string; Y: string }; Response: string } }[] | null;
}

const entryErr = (why: string): never => refuse('entry', why);
function h32(s: string): Uint8Array {
  const r = readHex(s, 32);
  return typeof r === 'string' ? entryErr(r) : r;
}
function u64(s: string): bigint {
  const r = readDec(s);
  return typeof r === 'string' ? entryErr(r) : r;
}

/** writeback parseEvidence (every failure entry). */
function parseEvidence(raw: JValue | undefined): Evidence {
  let j: JEvidence;
  try {
    // no evidence at all: Go decodes an empty RawMessage, which is an error (EOF)
    if (raw === undefined) return entryErr('evidence: none');
    j = decode<JEvidence>(EVIDENCE, raw);
  } catch (e) {
    if (e instanceof GoDecodeError) return entryErr('evidence: ' + e.message);
    throw e;
  }
  const hx = (s: string): Uint8Array => {
    const r = readHex(s, -1);
    return typeof r === 'string' ? entryErr(r) : r;
  };
  const ev: Evidence = { publicValues: hx(j.PublicValues), proofA: hx(j.ProofA), proofB: hx(j.ProofB), items: [], headers: [], headerBundle: [] };
  for (const it of j.Items ?? []) ev.items.push(hx(it));
  for (const r of j.Headers ?? []) {
    const a = readHex(r.ChainIDHash, 32);
    const b = readHex(r.Hash, 32);
    const c = readDec(r.Height);
    if (typeof a === 'string' || typeof b === 'string' || typeof c === 'string') entryErr('header ref');
    ev.headers.push({ chainIdHash: a as Uint8Array, hash: b as Uint8Array, height: c as bigint });
  }
  for (const b of j.HeaderBundle ?? []) ev.headerBundle.push(h32(b));
  return ev;
}

/** writeback.Check: the entry is what threshold attestors of the trusted release signed. It does not check the evidence's proofs. */
export function checkEntry(entry: Uint8Array, tr: Trust): Checked {
  let e: JEntry;
  try {
    e = decode<JEntry>(ENTRY, canonParse(entry));
  } catch (x) {
    if (x instanceof JsonError) return entryErr('not canonical: ' + x.message);
    if (x instanceof GoDecodeError) return entryErr(x.message);
    throw x;
  }
  if (e.Format !== FORMAT || e.Module !== MODULE) entryErr('format or module');
  const jo = e.Core.Outcome;
  const network = u64(jo.Network);
  const blockHeight = u64(jo.BlockHeight);
  const o: OutcomeMN = { network, blockHeight, kernel: h32(jo.Kernel), txHash: h32(jo.TxHash), leaf: h32(jo.Leaf), blockHash: h32(jo.BlockHash), settlingTx: h32(jo.SettlingTx),
    kind: Number(jo.Kind), status: Number(jo.Status) };
  const recordId = h32(e.Core.Attestors.RecordID);
  const releaseSh = h32(e.Core.Attestors.Release);
  if (!eq(recordId, tr.recordId) || !eq(releaseSh, tr.releaseSh)) entryErr('record id or release is not the trusted one');
  const ev = parseEvidence(e.Core.Authorization.Evidence);
  const want = coreValue(o, ev, recordId, releaseSh);
  const keyOf = new Map(tr.members.map((m) => [m.slot, m] as const));
  const msg = [degradeToTransient(outcomeHash(o))];
  let last = -1n;
  let power = 0;
  const sigs: JValue[] = [];
  for (const s of e.Signatures ?? []) {
    if (s.Slot <= last) refuse('signature', `slots not strictly increasing at ${s.Slot}`);
    last = s.Slot;
    const m = s.Slot >= 0n && s.Slot < 1n << 31n ? keyOf.get(Number(s.Slot)) : undefined;
    if (m === undefined) refuse('signature', `slot ${s.Slot} is not in the record`);
    const x = readHex(s.Signature.Announcement.X, 32);
    const y = readHex(s.Signature.Announcement.Y, 32);
    const r = readHex(s.Signature.Response, 32);
    if (typeof x === 'string' || typeof y === 'string' || typeof r === 'string') return refuse('signature', `slot ${s.Slot}: bad encoding`);
    const ann: Point = { x: beBig(x), y: beBig(y) };
    if (ann.x >= FIELD || ann.y >= FIELD) refuse('signature', `slot ${s.Slot}: point not canonical`);
    const response = beBig(r);
    if (!verifySchnorr(m!.outcome, msg, { announcement: ann, response })) refuse('signature', `slot ${s.Slot} does not verify`);
    power += m!.power;
    sigs.push(obj({ slot: num(Number(s.Slot)), signature: obj({ announcement: obj({ x: hexv(x), y: hexv(y) }), response: hexv(r) }) }));
  }
  const rebuilt = canonEncode(obj({ format: str(FORMAT), module: str(MODULE), core: want, signatures: arr(...sigs) }));
  if (!eq(rebuilt, entry)) entryErr('entry is not the entry of its own outcome, evidence and signatures');
  if (tr.threshold < 1 || power < tr.threshold) refuse('outcome_below_threshold', `power ${power} of threshold ${tr.threshold}`);
  return { outcome: o, power, recordId };
}
