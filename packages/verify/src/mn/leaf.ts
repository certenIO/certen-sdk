/**
 * From a checked statement and the intent's entry items to the Midnight kernel leaf (DESIGN_SPEC 4.6 steps 1-5, 8, 9), as
 * midnight-attestor pkg/leaf does it with the pinned validator packages (independant_validator e9256841: pkg/kernel/derivation,
 * pkg/midnight kernel_payload.go and kernel.go, intents.MidnightLeaf); OutcomeMN and its hash (DESIGN 7.2).
 */
import { sha256 } from '@noble/hashes/sha2';
import { keccak_256 } from '@noble/hashes/sha3';
import { FIELD, IDENTITY, onCurve, type Point } from './jubjub.js';
import { MnRefusal, refuse } from './refusal.js';

export const MAX_WINDOW = 7n * 24n * 3600n;
export const KIND_EXECUTE = 1;
export const KIND_CONTROL = 2;
export const SLOTS = 8;
const KERNEL_OPS = 4;
const MAX64 = (1n << 64n) - 1n;

// ── bytes ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
export const eq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const isZeroBytes = (b: Uint8Array): boolean => b.every((x) => x === 0);
export const beBig = (b: Uint8Array): bigint => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);
export const word = (b: Uint8Array, i: number): Uint8Array => b.subarray(32 * i, 32 * i + 32);
export function le(v: bigint, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let x = v;
  for (let i = 0; i < size; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}
export function be32(v: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let x = v;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}
const padded = (s: string): Uint8Array => {
  const b = new Uint8Array(32);
  b.set(new TextEncoder().encode(s));
  return b;
};
/** A big-endian word whose value fits in size bytes (pkg/midnight small). */
export function small(w: Uint8Array, size: number): bigint | null {
  if (!isZeroBytes(w.subarray(0, 32 - size))) return null;
  return beBig(w.subarray(32 - size));
}

// ── DerivationV1 (pkg/kernel/derivation) ───────────────────────────────────────────────────────────────────────────────────────────

const INDEX_MAGIC = padded('CERTEN-KERNEL-INDEX');
const LEAF_TAG = keccak_256(new TextEncoder().encode('certen:kernel:v1'));

export interface Leg {
  chainId: bigint;
  kernel: Uint8Array; // 20 bytes
  kind: number;
  payloadHash: Uint8Array;
  epoch: Uint8Array;
  notBefore: bigint;
  notAfter: bigint;
  afterTx: Uint8Array;
}

/** ParseIndex: null when the index is ill formed. */
export function parseIndex(index: Uint8Array): Leg[] | null {
  if (index.length < 96 + 256 || !eq(index.subarray(0, 32), INDEX_MAGIC)) return null;
  if (beBig(index.subarray(32, 64)) !== 1n) return null;
  const nb = beBig(index.subarray(64, 96));
  if (nb === 0n || nb > 16n) return null;
  const n = Number(nb);
  if (index.length !== 96 + 256 * n) return null;
  const legs: Leg[] = [];
  let control = false;
  for (let i = 0; i < n; i++) {
    const r = index.subarray(96 + 256 * i, 96 + 256 * (i + 1));
    const f = (j: number): Uint8Array => r.subarray(32 * j, 32 * j + 32);
    const chain = beBig(f(0));
    if (chain === 0n) return null;
    const kw = f(1);
    if (!isZeroBytes(kw.subarray(0, 12)) || isZeroBytes(kw.subarray(12))) return null;
    const kind = beBig(f(2));
    if (kind !== 1n && kind !== 2n) return null;
    const nbf = beBig(f(5));
    const naf = beBig(f(6));
    if (naf > MAX64 || nbf > naf || naf - nbf > MAX_WINDOW) return null;
    const g: Leg = { chainId: chain, kernel: kw.slice(12), kind: Number(kind), payloadHash: f(3).slice(), epoch: f(4).slice(), notBefore: nbf, notAfter: naf, afterTx: f(7).slice() };
    if (legs.some((p) => p.chainId === g.chainId && eq(p.kernel, g.kernel))) return null;
    control = control || g.kind === KIND_CONTROL;
    legs.push(g);
  }
  if (control && n !== 1) return null;
  return legs;
}

/** Accumulate's entry Merkle hash over leaf hashes. */
function merkle(hs: Uint8Array[]): Uint8Array {
  if (hs.length === 0) return new Uint8Array(32);
  if (hs.length === 1) return hs[0]!;
  let p = 1;
  while (p * 2 < hs.length) p *= 2;
  return sha256(concat(merkle(hs.slice(0, p)), merkle(hs.slice(p))));
}
export const entryHashOfItems = (items: Uint8Array[]): Uint8Array => sha256(merkle(items.map((it) => sha256(it))));

// ── the kernel's hashes (pkg/midnight kernel.go) ───────────────────────────────────────────────────────────────────────────────────

export interface Record8 {
  keys: Point[];
  powers: number[];
  threshold: number;
}
export const emptyRecord = (): Record8 => ({ keys: Array.from({ length: SLOTS }, () => IDENTITY), powers: new Array<number>(SLOTS).fill(0), threshold: 0 });

/** recordIdOf (VerifierRecord.ID). */
export function recordIdOf(network: bigint, r: Record8): Uint8Array {
  return sha256(concat(padded('certen:mn:verifier:v1'), le(network, 8), ...r.keys.map((k) => le(k.x, 32)), ...r.keys.map((k) => le(k.y, 32)),
    ...r.powers.map((p) => le(BigInt(p), 2)), le(BigInt(r.threshold), 4)));
}

/** IV VerifierRecord.Check: an error text, or null. */
function ivCheck(r: Record8): string | null {
  let total = 0n;
  for (let i = 0; i < SLOTS; i++) {
    if (!onCurve(r.keys[i]!)) return `key ${i} is not a JubJub point`;
    if (r.powers[i] !== 0 && r.keys[i]!.x === 0n && r.keys[i]!.y === 0n) return `slot ${i} has power and no key`;
    total += BigInt(r.powers[i]!);
  }
  const t = BigInt(r.threshold);
  if (t === 0n) return 'threshold must be positive';
  if (t > total) return "threshold exceeds the record's power";
  if (3n * t < 2n * total) return "threshold below two thirds of the record's power";
  return null;
}

/** F2.5, the kernel's assertValidRecord: IV's check and no power on the identity key (leaf.checkRecord). */
export function checkRecord(r: Record8): string | null {
  const e = ivCheck(r);
  if (e !== null) return e;
  for (let i = 0; i < SLOTS; i++) if (r.powers[i] !== 0 && r.keys[i]!.x === 0n && r.keys[i]!.y === 1n) return `slot ${i} has power and the identity key`;
  return null;
}

/** leaf.RecordID: the id of a valid record, else bad_record. */
export function recordId(network: bigint, r: Record8): Uint8Array {
  const e = checkRecord(r);
  if (e !== null) refuse('bad_record', e);
  return recordIdOf(network, r);
}

export interface Payload {
  address: Uint8Array;
  kind: number;
  body: Uint8Array;
  /** CONTROL: the first op and its id */
  firstOp: number;
  firstId: Uint8Array;
}

class PayloadError extends Error {}
const perr = (why: string): never => {
  throw new PayloadError(why);
};
const field = (w: Uint8Array): bigint => {
  const v = beBig(w);
  return v < FIELD ? v : perr('a key coordinate is not a canonical field element');
};

/** DecodeKernelPayload, with the payload's body hash (Payment.body / ControlBody.Body). */
export function decodeKernelPayload(item: Uint8Array, kind: number, kernel20: Uint8Array, network: bigint): Payload {
  if (item.length % 32 !== 0 || item.length < 4 * 32) perr('not a whole number of words, at least 4');
  const w = (i: number): Uint8Array => word(item, i);
  const n = item.length / 32;
  if (!eq(w(0), padded('CERTEN-MN-PAYLOAD'))) perr('word 0 is not the magic');
  if (small(w(1), 8) !== 1n) perr('version');
  const address = w(2).slice();
  if (!eq(address.subarray(12), kernel20)) perr('the kernel address does not end in the leg kernel word');
  const k = small(w(3), 1);
  if (k === null || k !== BigInt(kind) || (k !== 1n && k !== 2n)) perr('kind');
  if (k === 1n) {
    if (n !== 11) perr('an EXECUTE payload is 11 words');
    const tag = small(w(4), 1);
    if (tag === null) perr('tag out of range');
    const amt = w(6);
    if (!isZeroBytes(amt.subarray(0, 16))) perr('amount past 128 bits');
    const rk = small(w(7), 1);
    if (rk === null || rk > 1n) perr('recipient kind out of range');
    const contract = rk === 1n;
    const amount = beBig(amt.subarray(16));
    const [color, recipient, coinKey, encKey] = [w(5), w(8), w(9), w(10)];
    if (tag === 2n && contract) perr('a shielded payment names no recipient kind');
    if (contract) perr('an unshielded payment to a contract cannot execute on Midnight');
    if (amount === 0n) perr('amount');
    if (tag === 1n) {
      if (!isZeroBytes(coinKey) || !isZeroBytes(encKey)) perr('payment');
    } else if (tag === 2n) {
      if (isZeroBytes(coinKey) || isZeroBytes(encKey) || !isZeroBytes(recipient)) perr('payment');
    } else perr('payment');
    const body = sha256(concat(Uint8Array.of(Number(tag)), color, le(amount, 16), Uint8Array.of(0), new Uint8Array(32), recipient, coinKey, encKey));
    return { address, kind: 1, body, firstOp: 0, firstId: new Uint8Array(32) };
  }
  if (n < 6) perr('a CONTROL payload is at least 6 words');
  const m = small(w(5), 1);
  if (m === null || m > BigInt(KERNEL_OPS)) perr('op count out of range');
  const ops: { op: number; id: Uint8Array }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Number(m); i++) {
    const op = small(w(6 + 2 * i), 1);
    // uint8(op): a one-byte value already
    if (op === null || (op !== 1n && op !== 2n)) perr(`op ${i} is neither add nor remove`);
    if (op === 1n && i !== 0) perr('only the first op may add');
    const id = w(7 + 2 * i).slice();
    const key = Array.from(id).join(',');
    if (isZeroBytes(id) || seen.has(key)) perr(`op ${i} names a zero or repeated id`);
    seen.add(key);
    ops.push({ op: Number(op), id });
  }
  const adds = ops.length > 0 && ops[0]!.op === 1;
  let want = 6 + 2 * Number(m);
  if (adds) want += 3 * SLOTS + 1;
  if (n !== want) perr('CONTROL payload length');
  if (adds) {
    const base = 6 + 2 * Number(m);
    const r: Record8 = { keys: [], powers: [], threshold: 0 };
    for (let i = 0; i < SLOTS; i++) {
      const x = field(w(base + 2 * i));
      const y = field(w(base + 2 * i + 1));
      r.keys.push({ x, y });
      const pw = small(w(base + 2 * SLOTS + i), 2);
      if (pw === null) perr(`power ${i} out of range`);
      r.powers.push(Number(pw));
    }
    const t = small(w(base + 3 * SLOTS), 4);
    if (t === null) perr('threshold out of range');
    r.threshold = Number(t);
    const e = ivCheck(r);
    if (e !== null) perr(e);
    if (!eq(recordIdOf(network, r), ops[0]!.id)) perr("the added record's id is not the op's");
  }
  const parts: Uint8Array[] = [];
  for (let i = 0; i < KERNEL_OPS; i++) parts.push(Uint8Array.of(ops[i]?.op ?? 0), ops[i]?.id ?? new Uint8Array(32));
  const body = sha256(concat(...parts, w(4)));
  return { address, kind: 2, body, firstOp: ops[0]?.op ?? 0, firstId: ops[0]?.id ?? new Uint8Array(32) };
}

/** The record a CONTROL payload adds, when it has the shape of one that adds and every record word is in range (leaf.addedRecord). */
function addedRecord(item: Uint8Array, kind: number, kernel20: Uint8Array): Record8 | null {
  if (kind !== KIND_CONTROL || item.length % 32 !== 0 || item.length < 7 * 32) return null;
  const w = (i: number): Uint8Array => word(item, i);
  if (!eq(w(0), padded('CERTEN-MN-PAYLOAD')) || !eq(w(2).subarray(12), kernel20)) return null;
  if (small(w(1), 8) !== 1n) return null;
  if (small(w(3), 1) !== 2n) return null;
  const m = small(w(5), 1);
  if (m === null || m < 1n || m > BigInt(KERNEL_OPS)) return null;
  if (small(w(6), 1) !== 1n) return null;
  const base = 6 + 2 * Number(m);
  if (item.length / 32 !== base + 3 * SLOTS + 1) return null;
  const r: Record8 = { keys: [], powers: [], threshold: 0 };
  for (let i = 0; i < SLOTS; i++) {
    const x = beBig(w(base + 2 * i));
    const y = beBig(w(base + 2 * i + 1));
    if (x >= FIELD || y >= FIELD || !onCurve({ x, y })) return null;
    r.keys.push({ x, y });
    const pw = small(w(base + 2 * SLOTS + i), 2);
    if (pw === null) return null;
    r.powers.push(Number(pw));
  }
  const t = small(w(base + 3 * SLOTS), 4);
  if (t === null) return null;
  r.threshold = Number(t);
  return r;
}

/** leaf.ControlLongEnough: an error text, or null. */
function controlLongEnough(item: Uint8Array, kind: number): string | null {
  if (kind !== KIND_CONTROL || item.length < 6 * 32) return null;
  const w = word(item, 5);
  if (!isZeroBytes(w.subarray(0, 31))) return null;
  const m = w[31]!;
  if (m <= KERNEL_OPS && item.length < (6 + 2 * m) * 32) return `this CONTROL payload is ${Math.floor(item.length / 32)} words, too short for its ${m} ops`;
  return null;
}

/** kernelLeafOf (intents.MidnightLeaf). */
function midnightLeaf(g: Leg, network: bigint, p: Payload, accountId: Uint8Array, txHash: Uint8Array): Uint8Array {
  return sha256(concat(padded('certen:kernel:mn:v1'), le(1n, 4), le(network, 8), p.address, accountId, Uint8Array.of(g.kind), g.payloadHash, txHash, g.epoch,
    le(g.notBefore, 8), le(g.notAfter, 8), g.afterTx, p.body));
}

/** The facts of a checked statement that the derivation reads (statement.Intent). */
export interface Intent {
  txHash: Uint8Array;
  commitment: Uint8Array;
  accountId: Uint8Array;
  headerTime: bigint;
}
export interface DeriveRequest {
  network: bigint;
  kernel: Uint8Array; // 32
  kind: number;
  items: Uint8Array[];
}
export interface Derived {
  payload: Payload;
  leaf: Uint8Array;
}

/** leaf.Derive: DESIGN 4.6 steps 1-5 and the leaf (step 9), each refusal by its own check in the design's order. */
export function derive(inn: Intent | null, req: DeriveRequest): Derived {
  if (inn === null || req.network === 0n) refuse('internal', 'no checked statement or no network');
  const items = req.items;
  if (items.length < 2 || items.length > 17) refuse('commitment', `${items.length} items`);
  items.forEach((it, i) => {
    if (it.length === 64) refuse('commitment', `item ${i} is 64 bytes`);
  });
  const legs = parseIndex(items[0]!);
  if (legs === null) return refuse('derivation:index', 'the index is ill formed (ParseIndex)');
  const kernel20 = req.kernel.subarray(12);
  let at = -1;
  legs.forEach((g, i) => {
    if (g.chainId === req.network && eq(g.kernel, kernel20)) at = i;
  });
  if (at < 0) refuse('no_midnight_leg', 'no leg names the network and kernel');
  if (legs.length !== items.length - 1) refuse('derivation:count', `${legs.length} legs, ${items.length - 1} payload items`);
  const entry = sha256(merkle([sha256(items[0]!), ...items.slice(1).map((it) => sha256(it))]));
  if (!eq(entry, inn!.commitment)) refuse('commitment', 'the entry hash is not word 9');
  const leg = legs[at]!;
  if (leg.notAfter > MAX_WINDOW && leg.notAfter - MAX_WINDOW > inn!.headerTime) refuse('derivation:D-8', 'notAfter beyond the header time + 604800');
  legs.forEach((g, i) => {
    if (!eq(keccak_256(items[1 + i]!), g.payloadHash)) refuse('derivation:D-11', `leg ${i}: keccak256 of its payload is not its payloadHash`);
  });
  const item = items[1 + at]!;
  if (req.kind !== leg.kind) refuse('payload', `the request's kind ${req.kind} is not the leg's ${leg.kind}`);
  const added = addedRecord(item, leg.kind, kernel20);
  if (added !== null) {
    const e = checkRecord(added);
    if (e !== null) refuse('bad_record', `the added record: ${e}`);
  }
  const short = controlLongEnough(item, leg.kind);
  if (short !== null) refuse('payload', short);
  let p: Payload;
  try {
    p = decodeKernelPayload(item, leg.kind, kernel20, req.network);
  } catch (e) {
    if (e instanceof PayloadError) return refuse('payload', e.message);
    throw e;
  }
  if (!eq(p.address, req.kernel)) refuse('payload', "the payload's kernel is not the request's");
  return { payload: p, leaf: midnightLeaf(leg, req.network, p, inn!.accountId, inn!.txHash) };
}

/** leaf.Control: a CONTROL that adds a record the release lists as foreign. */
export function control(p: Payload, foreign: readonly Uint8Array[]): void {
  if (p.kind !== KIND_CONTROL || p.firstOp !== 1) return;
  for (const f of foreign) if (eq(f, p.firstId)) refuse('foreign_attestor_record', 'the control adds an attestor record of another partition');
}

// ── OutcomeMN (DESIGN 7.2, leaf/outcome.go) ────────────────────────────────────────────────────────────────────────────────────────

export const OUTCOME_DOMAIN = padded('certen:mn:outcome:v1');
export const STATUS_SETTLED = 1;
export const STATUS_EXPIRED_WINDOW_PASSED = 4;

export interface OutcomeMN {
  network: bigint;
  kernel: Uint8Array;
  kind: number;
  txHash: Uint8Array;
  leaf: Uint8Array;
  status: number;
  blockHeight: bigint;
  blockHash: Uint8Array;
  settlingTx: Uint8Array;
}

/** outcomeHashOf: SHA-256 over the fields in order, Uint<8> one byte, Uint<64> 8 bytes little-endian. */
export const outcomeHash = (o: OutcomeMN): Uint8Array =>
  sha256(concat(OUTCOME_DOMAIN, le(o.network, 8), o.kernel, Uint8Array.of(o.kind), o.txHash, o.leaf, Uint8Array.of(o.status), le(o.blockHeight, 8), o.blockHash, o.settlingTx));

export { MnRefusal };
