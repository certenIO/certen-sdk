/**
 * The execution on a Midnight network (statement S6 for a Midnight leg): the verifier of a CERTEN bundle's Midnight component 5,
 * `5_execution_proof_midnight`, judging exactly as certen-validator pkg/proof VerifyMidnightExecutionProof does, from the component alone (no network).
 *
 * A Midnight settlement is one transaction whose `execute` (`executeShielded` for a shielded transfer) on the member's CERTEN account contract consumed
 * the member's leaf and sent the transfer. Verified means:
 *   - the leaf recomputed from the transfer (certen:mn:transfer:v1, or certen:mn:shielded:v1 for a shielded recipient) is the stated leaf, for the
 *     stated account and chain;
 *   - the transaction succeeded and called the transfer's entry point on that account, leaving the stated contract state;
 *   - that state, decoded by Midnight's own ledger runtime (@midnightntwrk/onchain-runtime-v4), is a genuine CERTEN account - a known version (its
 *     ledger's shape: 8 fields for version 1, 9 for version 2), exactly that version's operations, each with the pinned verifier key, and no
 *     maintenance committee that could replace them - of this chain, ADI and governing book, with the leaf consumed; a shielded transfer settles
 *     only on a version 2 account;
 *   - for a user recipient, the transaction created the recipient's unshielded output (token and amount). A shielded payment shows no owner or
 *     value on chain: what proves it is the shielded leaf consumed in a genuine version 2 account's state, which only the pinned executeShielded
 *     circuit consumes, paying exactly its token and amount to its coin key in the same transaction;
 *   - the facts hash to the stated result_hash, the hash the validators' Phase 8 quorum signed.
 * Not verified offline: that the block is final. The component states it as a trust statement (MIDNIGHT_FINALITY_STATEMENT): each validator read it
 * from its own Midnight node; the block's GRANDPA justification is not checked.
 *
 * Every answer is a named state: `verified`, `refuted` with a reason, or `unverifiable` when Midnight's runtime is not installed - never a weaker
 * answer shaped like a proof.
 */
import { sha256 } from '@noble/hashes/sha2';

export const MIDNIGHT_TRANSFER_DOMAIN = 'certen:mn:transfer:v1';
/** The domain of a shielded transfer's leaf (certen-validator pkg/midnight ShieldedTransferDomain). */
export const MIDNIGHT_SHIELDED_TRANSFER_DOMAIN = 'certen:mn:shielded:v1';
export const MIDNIGHT_OBSERVATION_DOMAIN = 'certen:midnight-observation:v1';
export const MIDNIGHT_EXECUTE_ENTRY_POINT = 'execute';
/** The account circuit that executes a shielded transfer, and the only one that can consume its leaf (version 2 accounts). */
export const MIDNIGHT_EXECUTE_SHIELDED_ENTRY_POINT = 'executeShielded';
export const MIDNIGHT_SUCCESS = 'SUCCESS';

/** The component's finality statement, word for word (certen-validator pkg/proof MidnightFinalityStatement). */
export const MIDNIGHT_FINALITY_STATEMENT =
  "attested: the block's finality is attested by the validator quorum, each validator reading it from its own independent Midnight node " +
  "(chain_getFinalizedHead at or past block_height, the node's and the indexer's block hash equal); the GRANDPA justification of the block is not " +
  'verified offline';

const V1_KEYS = Object.freeze({
  deposit: 'f22102ffe64fee908f6fdeafeea611f984897ded404884093acc222520ca16f4',
  execute: '1413b1e48974f983c0a51a1666a725d5fb760af85a826ebc88c3ebb98cb105d9',
  rotate: '937090231f890b2cb230f7011ccf8e47b9e5499e019bdddf2596ed367a1017ae',
});

/**
 * The CERTEN account contract, pinned per account version: SHA-256 of each operation's tagged verifier key ("midnight:verifier-key[v7]:" ‖ length ‖
 * key) as `compact compile` 0.36.0 writes it for certen-midnight's account contract, and as a deployed account holds it (certen-validator pkg/midnight
 * AccountVerifierKeys). Only these circuits check the validators' quorum, so only in such a contract does a consumed leaf mean the quorum signed it.
 *
 *   - Version 1 (contracts/certen_account_v1.compact, the accounts deployed before Phase B; a ledger of 8 fields): deposit, execute, rotate.
 *   - Version 2 (contracts/certen_account.compact, Phase B; a ledger of 9 fields, the ninth its shielded coins): the same three circuits with
 *     byte-identical keys, and depositShielded and executeShielded.
 *
 * A contract whose operations are not exactly its version's is not a CERTEN account, whatever its state says.
 */
export const MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION: Readonly<Record<number, Readonly<Record<string, string>>>> = Object.freeze({
  1: V1_KEYS,
  2: Object.freeze({
    ...V1_KEYS,
    depositShielded: 'd04ae6635f0b2f40295e85ea816a4a842a080db8204187d9061e6ec789f1511a',
    executeShielded: '1633b2c8957af79d340d1e34caa40f5a1095da81984df8944879a2e595a5e0a6',
  }),
});

/**
 * A version 1 account's pinned verifier keys (deposit, execute, rotate), which a version 2 account shares byte for byte. Every version's are in
 * MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION.
 */
export const MIDNIGHT_ACCOUNT_VERIFIER_KEYS: Readonly<Record<string, string>> = V1_KEYS;

/** The account's validator slots (certen-validator pkg/midnight Slots). */
export const MIDNIGHT_ACCOUNT_SLOTS = 8;

/** Midnight's ledger runtime, the package that decodes a contract state. An optional peer dependency: install it to verify Midnight legs. */
export const MIDNIGHT_RUNTIME_PACKAGE = '@midnightntwrk/onchain-runtime-v4';

/** The reasons a component is refuted. */
export const MIDNIGHT_EXECUTION_REASONS = Object.freeze({
  malformed: 'malformed',
  chainMismatch: 'chain_mismatch',
  contractRecipient: 'contract_recipient',
  accountMismatch: 'account_mismatch',
  leafMismatch: 'leaf_mismatch',
  notSuccess: 'transaction_not_successful',
  entryPoint: 'entry_point',
  notFinalized: 'not_finalized',
  finalityStatement: 'finality_statement',
  noExecute: 'no_execute_on_account',
  notGenuine: 'not_a_genuine_account',
  accountChain: 'account_chain_mismatch',
  accountADI: 'account_adi_mismatch',
  accountBook: 'account_book_mismatch',
  shieldedNeedsVersion2: 'shielded_needs_version_2',
  leafNotConsumed: 'leaf_not_consumed',
  recipientNotPaid: 'recipient_not_paid',
  resultHash: 'result_hash_mismatch',
  runtimeUnavailable: 'runtime_unavailable',
});
const R = MIDNIGHT_EXECUTION_REASONS;

/** `5_execution_proof_midnight` as the bundle carries it (certen-validator pkg/proof MidnightExecutionProof). */
export interface MidnightExecutionProof {
  chain_id: number;
  tx_hash: string;
  block_height: number;
  block_hash: string;
  block_time: number;
  status: string;
  entry_point: string;
  account: string;
  leaf: string;
  transfer: MidnightTransferJSON;
  calls: { address: string; entry_point: string; state: string }[];
  outputs: { owner: string; token: string; value: string }[];
  contract_state: string;
  result_hash: string;
  finalized_height: number;
  finality: string;
  verified_by?: string;
  verified_at?: string;
}

export interface MidnightTransferJSON {
  chain_id: number;
  account: string;
  adi_hash: string;
  operation_id: string;
  authority_book: string;
  authority_page: number;
  color: string;
  amount: string;
  recipient_kind: MidnightRecipientKind;
  /** The address, or a shielded recipient's coin public key. */
  recipient: string;
  /** A shielded recipient's encryption public key (64 lowercase hex); absent or empty for any other kind. */
  recipient_encryption_key?: string;
  not_before: number;
  not_after: number;
}

/** A transfer's recipient kind, as a leg's targetKind and the component's recipient_kind name it. */
export type MidnightRecipientKind = 'user' | 'contract' | 'shielded';

/** A member's transfer, every field its leaf binds (certen-validator pkg/midnight Transfer). */
export interface MidnightTransfer {
  chainId: bigint;
  account: Uint8Array;
  adiHash: Uint8Array;
  operationId: Uint8Array;
  authorityBook: Uint8Array;
  authorityPage: bigint;
  color: Uint8Array;
  amount: bigint;
  /** The recipient's kind; when absent, `recipientContract` decides between user and contract. */
  recipientKind?: MidnightRecipientKind;
  recipientContract: boolean;
  /** The user or contract address, or a shielded recipient's coin public key. */
  recipient: Uint8Array;
  /** A shielded recipient's encryption public key (recipientKind 'shielded' only). */
  recipientEncryptionKey?: Uint8Array;
  notBefore: bigint;
  notAfter: bigint;
}

/** A Midnight transaction's facts as the validators attest them (certen-validator pkg/midnight Observation). */
export interface MidnightObservation {
  txHash: string;
  height: bigint;
  blockHash: string;
  blockTimeMillis: bigint;
  status: string;
  calls: { address: Uint8Array; entryPoint: string; state: Uint8Array }[];
  outputs: { owner: Uint8Array; token: Uint8Array; value: bigint }[];
}

export type MidnightExecutionVerdict =
  | {
      state: 'verified';
      chainId: number;
      txHash: string;
      blockHeight: number;
      account: string;
      leaf: string;
      operationId: string;
      /** user, or shielded (a contract recipient is never settled, so never verified). */
      recipientKind: MidnightRecipientKind;
      /** The user address, or a shielded recipient's coin public key. */
      recipient: string;
      /** A shielded recipient's encryption public key; present only for a shielded recipient. */
      recipientEncryptionKey?: string;
      token: string;
      amount: string;
      resultHash: string;
      /** The trust statement under which the block is final: not checked offline. */
      finality: string;
    }
  | { state: 'refuted'; reason: string; detail: string }
  | { state: 'unverifiable'; reason: string; detail: string };

/** The part of Midnight's ledger runtime this verifier uses (@midnightntwrk/onchain-runtime-v4). */
export interface MidnightRuntime {
  ContractState: { deserialize(raw: Uint8Array): RuntimeContractState };
}
interface RuntimeContractState {
  operations(): (string | Uint8Array)[];
  operation(name: string): { verifierKey?: Uint8Array } | undefined;
  maintenanceAuthority: { committee: unknown[] };
  data: { state: RuntimeStateValue };
}
interface RuntimeStateValue {
  type(): string;
  asArray(): RuntimeStateValue[] | undefined;
  asCell(): RuntimeAlignedValue;
  asMap(): { keys(): RuntimeAlignedValue[]; get(k: RuntimeAlignedValue): RuntimeStateValue | undefined } | undefined;
}
interface RuntimeAlignedValue {
  value: Uint8Array[];
  alignment: { tag: string; value?: { tag: string; length?: number } }[];
}

export interface MidnightVerifyOptions {
  /** Midnight's ledger runtime, for a host that bundles it itself (a browser build). Default: imported from MIDNIGHT_RUNTIME_PACKAGE. */
  runtime?: MidnightRuntime | (() => Promise<MidnightRuntime>);
}

class Refuted extends Error {
  constructor(readonly reason: string, detail: string) {
    super(detail);
  }
}
const refute = (reason: string, detail: string): never => {
  throw new Refuted(reason, `midnight execution proof: ${detail}`);
};

// ---------------------------------------------------------------------------------------------------------------------
// Encodings

const enc = new TextEncoder();

export function toHex(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

/** 32 bytes written as exactly 64 lower-case hex digits, without 0x: the one form the component writes. */
function hex32(s: unknown, name: string): Uint8Array {
  if (typeof s !== 'string' || !/^[0-9a-f]{64}$/.test(s)) refute(R.malformed, `${name}: ${JSON.stringify(s)} is not 64 lowercase hex digits`);
  return fromHex(s as string);
}

function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Lower-case hex of any whole number of bytes (a serialized state). */
function hexBytes(s: unknown, name: string, nonEmpty: boolean): Uint8Array {
  if (typeof s !== 'string' || s.length % 2 !== 0 || !/^[0-9a-f]*$/.test(s) || (nonEmpty && s.length === 0)) {
    refute(R.malformed, `${name} is not lowercase hex${nonEmpty ? ' of a serialized state' : ''}`);
  }
  return fromHex(s as string);
}

/** A canonical non-negative decimal integer (positive when positive is set). */
function decimal(s: unknown, name: string, positive: boolean): bigint {
  if (typeof s !== 'string' || !/^(0|[1-9][0-9]*)$/.test(s)) refute(R.malformed, `${name}: ${JSON.stringify(s)} is not a canonical non-negative decimal`);
  const v = BigInt(s as string);
  if (positive && v === 0n) refute(R.malformed, `${name}: ${JSON.stringify(s)} is zero`);
  return v;
}

/** A JSON integer the component writes as an unsigned 64-bit number; refused beyond 2^53 - 1, which JSON.parse cannot carry exactly. */
function uint(v: unknown, name: string): bigint {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) refute(R.malformed, `${name}: ${JSON.stringify(v)} is not a non-negative integer`);
  return BigInt(v as number);
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string') refute(R.malformed, `${name} is not a string`);
  return v as string;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const le = (v: bigint, n: number): Uint8Array => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
};
const be = (v: bigint, n: number): Uint8Array => le(v, n).reverse();

/** big.Int.Bytes(): the minimal big-endian bytes, none for zero. */
function minimalBE(v: bigint): Uint8Array {
  const out: number[] = [];
  for (; v > 0n; v >>= 8n) out.unshift(Number(v & 0xffn));
  return Uint8Array.from(out);
}

const bytesEq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const MAX_U128 = (1n << 128n) - 1n;

/** The transfer's recipient kind: its recipientKind, else user or contract by recipientContract. */
export function midnightTransferKind(t: MidnightTransfer): MidnightRecipientKind {
  return t.recipientKind ?? (t.recipientContract ? 'contract' : 'user');
}

/** The account circuit that executes the transfer, and the only one that can consume its leaf (certen-validator pkg/midnight Transfer.EntryPoint). */
export function midnightTransferEntryPoint(t: MidnightTransfer): string {
  return midnightTransferKind(t) === 'shielded' ? MIDNIGHT_EXECUTE_SHIELDED_ENTRY_POINT : MIDNIGHT_EXECUTE_ENTRY_POINT;
}

/** Compact's pad(32, tag): the tag's bytes, then zeros. */
function domain(tag: string): Uint8Array {
  const out = new Uint8Array(32);
  out.set(enc.encode(tag));
  return out;
}

const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

/**
 * The transfer's leaf (certen-validator pkg/midnight Transfer.Leaf): what the account reconstructs and consumes, and what the validators sign. A
 * shielded transfer's is the shielded leaf (ShieldedTransfer.Leaf, domain certen:mn:shielded:v1), which no unshielded execute can consume:
 *
 *   SHA-256(domain ‖ chainId u64 LE ‖ account ‖ adiHash ‖ operationId ‖ authorityBook ‖ authorityPage u64 LE ‖ color ‖ amount u128 LE
 *           ‖ coinKey ‖ encryptionKey ‖ notBefore u64 LE ‖ notAfter u64 LE)
 */
export function midnightTransferLeaf(t: MidnightTransfer): Uint8Array {
  if (t.amount < 1n || t.amount > MAX_U128) throw new RangeError('midnight: amount must be in [1, 2^128)');
  const head = [le(t.chainId, 8), t.account, t.adiHash, t.operationId, t.authorityBook, le(t.authorityPage, 8), t.color, le(t.amount, 16)];
  const tail = [le(t.notBefore, 8), le(t.notAfter, 8)];
  if (midnightTransferKind(t) === 'shielded') {
    const encKey = t.recipientEncryptionKey;
    if (!encKey || encKey.length !== 32 || t.recipient.length !== 32 || isZero(t.recipient) || isZero(encKey)) {
      throw new RangeError('midnight: a shielded recipient needs a coin key and an encryption key');
    }
    return sha256(concat([domain(MIDNIGHT_SHIELDED_TRANSFER_DOMAIN), ...head, t.recipient, encKey, ...tail]));
  }
  const zero = new Uint8Array(32);
  // Either<ContractAddress, UserAddress> is { is_left: Boolean, left: ContractAddress, right: UserAddress }.
  const either = midnightTransferKind(t) === 'contract' ? [Uint8Array.of(1), t.recipient, zero] : [Uint8Array.of(0), zero, t.recipient];
  return sha256(concat([domain(MIDNIGHT_TRANSFER_DOMAIN), ...head, ...either, ...tail]));
}

/** The observation's result hash (certen-validator pkg/midnight Observation.ResultHash): what every validator attests. */
export function midnightObservationResultHash(o: MidnightObservation): Uint8Array {
  const parts: Uint8Array[] = [];
  const put = (b: Uint8Array) => parts.push(be(BigInt(b.length), 8), b);
  const u = (v: bigint) => be(v, 8);
  put(enc.encode(MIDNIGHT_OBSERVATION_DOMAIN));
  put(enc.encode(o.txHash));
  put(u(o.height));
  put(enc.encode(o.blockHash));
  put(u(BigInt.asUintN(64, o.blockTimeMillis)));
  put(enc.encode(o.status));
  put(u(BigInt(o.calls.length)));
  for (const c of o.calls) {
    put(c.address);
    put(enc.encode(c.entryPoint));
    put(sha256(c.state));
  }
  put(u(BigInt(o.outputs.length)));
  for (const x of o.outputs) {
    put(x.owner);
    put(x.token);
    put(minimalBE(x.value));
  }
  return sha256(concat(parts));
}

/** Reads a component's transfer, each field in its one canonical form (certen-validator pkg/proof MidnightTransfer.parse). */
export function parseMidnightTransfer(m: unknown): MidnightTransfer {
  if (!m || typeof m !== 'object') refute(R.malformed, 'transfer is not an object');
  const t = m as Record<string, unknown>;
  const kind = t.recipient_kind;
  if (kind !== 'user' && kind !== 'contract' && kind !== 'shielded') {
    refute(R.malformed, `transfer: recipient_kind ${JSON.stringify(kind)} is not "user", "contract" or "shielded"`);
  }
  // Absent, null and "" are one thing: no encryption key (the format omits it when empty).
  const encRaw = t.recipient_encryption_key;
  const encAbsent = encRaw === undefined || encRaw === null || encRaw === '';
  if (kind !== 'shielded' && !encAbsent) refute(R.malformed, `transfer: recipient_encryption_key is set for a ${JSON.stringify(kind)} recipient`);
  const out: MidnightTransfer = {
    chainId: uint(t.chain_id, 'transfer.chain_id'),
    account: hex32(t.account, 'transfer.account'),
    adiHash: hex32(t.adi_hash, 'transfer.adi_hash'),
    operationId: hex32(t.operation_id, 'transfer.operation_id'),
    authorityBook: hex32(t.authority_book, 'transfer.authority_book'),
    authorityPage: uint(t.authority_page, 'transfer.authority_page'),
    color: hex32(t.color, 'transfer.color'),
    amount: decimal(t.amount, 'transfer.amount', true),
    recipientKind: kind as MidnightRecipientKind,
    recipientContract: kind === 'contract',
    recipient: hex32(t.recipient, 'transfer.recipient'),
    notBefore: uint(t.not_before, 'transfer.not_before'),
    notAfter: uint(t.not_after, 'transfer.not_after'),
  };
  if (kind === 'shielded') out.recipientEncryptionKey = hex32(encRaw, 'transfer.recipient_encryption_key');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The account's state, decoded by Midnight's runtime and read as certen-validator pkg/midnight/mnstate AccountFromState reads it

/** BLS12-381's scalar field: JubJub's base field. */
const R_MOD = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const mod = (a: bigint) => ((a % R_MOD) + R_MOD) % R_MOD;
function inv(a: bigint): bigint {
  let r = 1n;
  let b = mod(a);
  for (let e = R_MOD - 2n; e > 0n; e >>= 1n, b = (b * b) % R_MOD) if (e & 1n) r = (r * b) % R_MOD;
  return r;
}
/** JubJub: -x^2 + y^2 = 1 + d x^2 y^2 with d = -(10240/10241). */
const JUBJUB_D = mod(-10240n * inv(10241n));
const onJubJub = (x: bigint, y: bigint): boolean => {
  const x2 = (x * x) % R_MOD;
  const y2 = (y * y) % R_MOD;
  return mod(y2 - x2) === mod(1n + ((JUBJUB_D * x2) % R_MOD) * y2);
};

/** A shielded coin a version 2 account holds: one per token type, deposits of a type merged (certen-validator pkg/midnight/mnstate ShieldedCoin). */
export interface MidnightShieldedCoin {
  nonce: Uint8Array;
  /** The token type; always the key it is held under. */
  color: Uint8Array;
  /** Uint<128>, never zero. */
  value: bigint;
  /** The coin's index in the zswap commitment tree. */
  mtIndex: bigint;
}

export interface MidnightAccountState {
  /** 1 (a ledger of 8 fields) or 2 (9: the shielded coins). */
  version: 1 | 2;
  chainId: bigint;
  adiHash: Uint8Array;
  governingBook: Uint8Array;
  epoch: number;
  threshold: number;
  powers: number[];
  consumed: Set<string>;
  /** Version 2: each token type (64 lowercase hex) to the one shielded coin of it the account holds, in token-type byte order. Empty for version 1. */
  shieldedCoins: Map<string, MidnightShieldedCoin>;
}

const notGenuine = (detail: string): never => refute(R.notGenuine, `contract_state: not a genuine CERTEN account: ${detail}`);

/** A cell of n atoms, every one aligned as atom (tag and, for bytes, length). */
function cellWith(v: RuntimeStateValue, name: string, n: number, atom: string, length?: number): Uint8Array[] {
  if (v.type() !== 'cell') notGenuine(`${name} is not a cell`);
  const c = v.asCell();
  const ok = c.value.length === n && c.alignment.length === n &&
    c.alignment.every((s) => s.tag === 'atom' && s.value?.tag === atom && (atom !== 'bytes' || s.value.length === length));
  if (!ok) notGenuine(`${name} is not ${n} x ${atom}${length !== undefined ? `<${length}>` : ''}`);
  for (const b of c.value) if (atom === 'bytes' && b.length > (length as number)) notGenuine(`${name} holds an atom longer than ${length} bytes`);
  return c.value;
}

const leUint = (b: Uint8Array): bigint => b.reduceRight((x, v) => (x << 8n) | BigInt(v), 0n);
const pad32 = (b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(32);
  out.set(b);
  return out;
};

/** A Bytes<n> atom alignment. */
const isBytesAtom = (s: RuntimeAlignedValue['alignment'][number], length: number): boolean =>
  s.tag === 'atom' && s.value?.tag === 'bytes' && s.value.length === length;

/** A map key that is exactly one Bytes<32> atom, as 64 lowercase hex of its 32 bytes. */
function bytes32Key(k: RuntimeAlignedValue, name: string): string {
  if (k.value.length !== 1 || k.alignment.length !== 1 || !isBytesAtom(k.alignment[0], 32) || k.value[0].length > 32) {
    notGenuine(`${name} has a key that is not a Bytes<32>`);
  }
  return toHex(pad32(k.value[0]));
}

/** The alignment of a QualifiedShieldedCoinInfo: nonce Bytes<32>, color Bytes<32>, value Uint<128>, mtIndex Uint<64>. */
const COIN_CELL = [32, 32, 16, 8];

/** Field 8 of a version 2 ledger: each token type to the one coin of that type the account holds (mnstate readShieldedCoins). */
function readShieldedCoins(v: RuntimeStateValue): Map<string, MidnightShieldedCoin> {
  const m = v.type() === 'map' ? v.asMap() : undefined;
  if (!m) return notGenuine('shieldedCoins is not a map');
  const entries: [string, MidnightShieldedCoin][] = [];
  for (const k of m.keys()) {
    const key = bytes32Key(k, 'shieldedCoins');
    const val = m.get(k);
    const c = val?.type() === 'cell' ? val.asCell() : undefined;
    const ok = c !== undefined && c.value.length === COIN_CELL.length && c.alignment.length === COIN_CELL.length &&
      c.alignment.every((s, i) => isBytesAtom(s, COIN_CELL[i])) && c.value.every((b, i) => b.length <= COIN_CELL[i]);
    if (!ok) notGenuine('shieldedCoins has a value that is not a QualifiedShieldedCoinInfo');
    const [nonce, color, value, mtIndex] = c!.value;
    const coin: MidnightShieldedCoin = { nonce: pad32(nonce), color: pad32(color), value: leUint(value), mtIndex: leUint(mtIndex) };
    if (toHex(coin.color) !== key) notGenuine(`shieldedCoins holds a coin of type ${toHex(coin.color)} under type ${key}`);
    if (coin.value === 0n) notGenuine('shieldedCoins holds a coin of value 0');
    entries.push([key, coin]);
  }
  entries.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return new Map(entries);
}

/** The account's public ledger (certen-validator pkg/midnight/mnstate AccountFromState): version 1 (8 fields) or 2 (9). */
function readLedger(s: RuntimeStateValue): MidnightAccountState {
  const f = s.type() === 'array' ? s.asArray() : undefined;
  if (!f || (f.length !== 8 && f.length !== 9)) return notGenuine('the ledger is not an array of 8 fields (version 1) or 9 (version 2)');
  const version = (f.length - 7) as 1 | 2;
  const chainId = leUint(cellWith(f[0], 'chainId', 1, 'bytes', 8)[0]);
  const adiHash = pad32(cellWith(f[1], 'adiHash', 1, 'bytes', 32)[0]);
  const governingBook = pad32(cellWith(f[2], 'governingBook', 1, 'bytes', 32)[0]);
  const epoch = Number(leUint(cellWith(f[3], 'epoch', 1, 'bytes', 4)[0]));
  const validators = cellWith(f[4], 'validators', 2 * MIDNIGHT_ACCOUNT_SLOTS, 'field');
  for (let i = 0; i < MIDNIGHT_ACCOUNT_SLOTS; i++) {
    const [x, y] = [validators[2 * i], validators[2 * i + 1]].map((b) => {
      if (b.length > 32) notGenuine(`validators holds a field atom of ${b.length} bytes`);
      const v = leUint(b);
      if (v >= R_MOD) notGenuine('validators holds a field atom not below the modulus');
      return v;
    });
    if (!onJubJub(x, y)) notGenuine(`validator slot ${i} is not a JubJub point`);
  }
  const powers = cellWith(f[5], 'powers', MIDNIGHT_ACCOUNT_SLOTS, 'bytes', 2).map((b) => Number(leUint(b)));
  const threshold = Number(leUint(cellWith(f[6], 'threshold', 1, 'bytes', 4)[0]));
  const m = f[7].type() === 'map' ? f[7].asMap() : undefined;
  if (!m) return notGenuine('consumed is not a map');
  const consumed = new Set<string>();
  for (const k of m.keys()) {
    const leaf = bytes32Key(k, 'consumed');
    if (m.get(k)?.type() !== 'null') notGenuine('consumed has a value that is not null');
    consumed.add(leaf);
  }
  const shieldedCoins = version === 2 ? readShieldedCoins(f[8]) : new Map<string, MidnightShieldedCoin>();
  return { version, chainId, adiHash, governingBook, epoch, threshold, powers, consumed, shieldedCoins };
}

/**
 * Decodes a contract's serialized state with Midnight's runtime and refuses it unless it is a genuine, immutable CERTEN account (certen-validator
 * pkg/midnight CheckGenuine): the ledger of a known account version first, then exactly that version's operations with its pinned verifier keys
 * (MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION), and an empty maintenance committee.
 */
export function readMidnightAccount(runtime: MidnightRuntime, state: Uint8Array): MidnightAccountState {
  let cs: RuntimeContractState;
  try {
    cs = runtime.ContractState.deserialize(state);
  } catch (e) {
    return notGenuine(`its state does not decode: ${(e as Error)?.message ?? e}`);
  }
  const account = readLedger(cs.data.state);
  const keys = MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION[account.version];
  if (!keys) return notGenuine(`account version ${account.version} is not pinned`);
  const pinned = Object.keys(keys).sort();
  const names = cs.operations().map((n) => (typeof n === 'string' ? n : toHex(n))).sort();
  if (names.length !== pinned.length) notGenuine(`its operations are [${names.join(' ')}], a version ${account.version} account's are ${pinned.length}`);
  for (const name of pinned) {
    if (!names.includes(name)) notGenuine(`it has no ${name} operation`);
    const vk = cs.operation(name)?.verifierKey;
    const got = toHex(sha256(vk ?? new Uint8Array()));
    if (got !== keys[name]) notGenuine(`its ${name} verifier key is ${got}, the account contract's is ${keys[name]}`);
  }
  const committee = cs.maintenanceAuthority.committee.length;
  if (committee !== 0) notGenuine(`it is upgradable (a maintenance committee of ${committee} keys)`);
  return account;
}

async function loadRuntime(opt: MidnightVerifyOptions['runtime']): Promise<MidnightRuntime> {
  if (typeof opt === 'function') return opt();
  if (opt) return opt;
  const pkg = MIDNIGHT_RUNTIME_PACKAGE; // a variable, so bundlers leave the optional dependency alone
  return (await import(/* @vite-ignore */ pkg)) as MidnightRuntime;
}

// ---------------------------------------------------------------------------------------------------------------------
// The verifier

/**
 * Verifies a bundle's `5_execution_proof_midnight` from its own fields alone. Resolves to `verified` with what it proved, `refuted` with the reason and
 * the check that failed, or `unverifiable` when Midnight's runtime cannot be loaded (install MIDNIGHT_RUNTIME_PACKAGE). It never rejects.
 */
export async function verifyMidnightExecutionProof(component: unknown, opts: MidnightVerifyOptions = {}): Promise<MidnightExecutionVerdict> {
  let runtime: MidnightRuntime;
  try {
    runtime = await loadRuntime(opts.runtime);
    if (typeof runtime?.ContractState?.deserialize !== 'function') throw new Error('it has no ContractState.deserialize');
  } catch (e) {
    return {
      state: 'unverifiable',
      reason: R.runtimeUnavailable,
      detail: `Midnight's ledger runtime (${MIDNIGHT_RUNTIME_PACKAGE}) could not be loaded: ${(e as Error)?.message ?? e}; install it to verify a Midnight leg`,
    };
  }
  try {
    return judge(component, runtime);
  } catch (e) {
    if (e instanceof Refuted) return { state: 'refuted', reason: e.reason, detail: e.message };
    return { state: 'refuted', reason: R.malformed, detail: `midnight execution proof: ${(e as Error)?.message ?? e}` };
  }
}

function judge(component: unknown, runtime: MidnightRuntime): MidnightExecutionVerdict & { state: 'verified' } {
  if (!component || typeof component !== 'object') refute(R.malformed, 'no Midnight execution proof');
  const c = component as Record<string, unknown>;

  // The member's transfer, and its leaf recomputed.
  const t = parseMidnightTransfer(c.transfer);
  const chainId = uint(c.chain_id, 'chain_id');
  if (t.chainId !== chainId) refute(R.chainMismatch, `the transfer is for chain ${t.chainId}, the proof for chain ${chainId}`);
  const kind = midnightTransferKind(t);
  const shielded = kind === 'shielded';
  const transferEntryPoint = midnightTransferEntryPoint(t);
  if (kind === 'contract') {
    // Midnight credits a contract only through that contract's own circuit in the same transaction; an account's execute to one is refused by the
    // ledger, so no settlement of one exists to prove.
    refute(R.contractRecipient, "the transfer pays a contract, which an account's execute cannot settle on Midnight");
  }
  const account = hex32(c.account, 'account');
  if (!bytesEq(t.account, account)) refute(R.accountMismatch, `the transfer's account ${toHex(t.account)} is not the proof's account ${toHex(account)}`);
  const statedLeaf = hex32(c.leaf, 'leaf');
  const leaf = midnightTransferLeaf(t);
  if (!bytesEq(leaf, statedLeaf)) refute(R.leafMismatch, `the leaf recomputed from the transfer is ${toHex(leaf)}, the proof states ${toHex(statedLeaf)}`);

  // The transaction: its identifiers, its success, its finality as observed, the trust statement.
  const txHash = str(c.tx_hash, 'tx_hash');
  hex32(txHash, 'tx_hash');
  const blockHash = str(c.block_hash, 'block_hash');
  hex32(blockHash, 'block_hash');
  const status = str(c.status, 'status');
  if (status !== MIDNIGHT_SUCCESS) refute(R.notSuccess, `the transaction's status is ${JSON.stringify(status)}, not ${MIDNIGHT_SUCCESS}: it settled nothing`);
  const entryPoint = str(c.entry_point, 'entry_point');
  if (entryPoint !== transferEntryPoint) refute(R.entryPoint, `entry point ${JSON.stringify(entryPoint)} is not the account's ${transferEntryPoint}`);
  const height = uint(c.block_height, 'block_height');
  const finalized = uint(c.finalized_height, 'finalized_height');
  if (finalized < height) refute(R.notFinalized, `the node's finalized head ${finalized} was below the settlement's block ${height}`);
  if (c.finality !== MIDNIGHT_FINALITY_STATEMENT) refute(R.finalityStatement, 'the finality statement is not the one this format states');

  // The account's state after the execute, which must be one of the transaction's calls on the account.
  const state = hexBytes(c.contract_state, 'contract_state', true);
  if (!Array.isArray(c.calls)) refute(R.malformed, 'calls is not a list');
  let executed = false;
  const calls = (c.calls as unknown[]).map((raw, i) => {
    const mc = (raw ?? {}) as Record<string, unknown>;
    const address = hex32(mc.address, `call ${i} address`);
    const ep = str(mc.entry_point, `call ${i} entry_point`);
    const st = hexBytes(mc.state, `call ${i} state`, false);
    if (bytesEq(address, account) && ep === transferEntryPoint && bytesEq(st, state)) executed = true;
    return { address, entryPoint: ep, state: st };
  });
  if (!executed) refute(R.noExecute, `the transaction made no ${transferEntryPoint} on account ${toHex(account)} that left the stated contract state`);
  const acct = readMidnightAccount(runtime, state);
  if (acct.chainId !== t.chainId) refute(R.accountChain, `the account's state is for chain ${acct.chainId}, the transfer for chain ${t.chainId}`);
  if (!bytesEq(acct.adiHash, t.adiHash)) refute(R.accountADI, `the account's ADI hash ${toHex(acct.adiHash)} is not the transfer's ${toHex(t.adiHash)}`);
  if (!bytesEq(acct.governingBook, t.authorityBook)) {
    refute(R.accountBook, `the account's governing book ${toHex(acct.governingBook)} is not the transfer's authority book ${toHex(t.authorityBook)}`);
  }
  if (shielded && acct.version !== 2) {
    refute(R.shieldedNeedsVersion2, `a shielded transfer settles only on a version 2 account; this one is version ${acct.version}`);
  }
  if (!acct.consumed.has(toHex(leaf))) refute(R.leafNotConsumed, `the leaf ${toHex(leaf)} is not consumed in the account's state`);

  // The outputs, and the recipient's among them for a user recipient. A shielded payment shows no owner or value on chain (outputs is then an empty
  // list): the shielded leaf consumed in a genuine version 2 account is its proof, since only the pinned executeShielded circuit consumes it.
  if (!Array.isArray(c.outputs)) refute(R.malformed, 'outputs is not a list');
  let paid = false;
  const outputs = (c.outputs as unknown[]).map((raw, i) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const owner = hex32(o.owner, `output ${i} owner`);
    const token = hex32(o.token, `output ${i} token`);
    const value = decimal(o.value, `output ${i} value`, false);
    if (kind === 'user' && bytesEq(owner, t.recipient) && bytesEq(token, t.color) && value === t.amount) paid = true;
    return { owner, token, value };
  });
  if (kind === 'user' && !paid) refute(R.recipientNotPaid, `the transaction created no output of ${t.amount} of token ${toHex(t.color)} to the recipient ${toHex(t.recipient)}`);

  // The facts hash to the result the quorum signed.
  const statedResult = hex32(c.result_hash, 'result_hash');
  if (typeof c.block_time !== 'number' || !Number.isSafeInteger(c.block_time)) refute(R.malformed, `block_time: ${JSON.stringify(c.block_time)} is not an integer`);
  const result = midnightObservationResultHash({
    txHash, height, blockHash, blockTimeMillis: BigInt(c.block_time as number), status, calls, outputs,
  });
  if (!bytesEq(result, statedResult)) refute(R.resultHash, `the facts hash to result ${toHex(result)}, the proof states ${toHex(statedResult)}`);

  return {
    state: 'verified', chainId: Number(chainId), txHash, blockHeight: Number(height), account: toHex(account), leaf: toHex(leaf),
    operationId: toHex(t.operationId), recipientKind: kind, recipient: toHex(t.recipient),
    ...(shielded ? { recipientEncryptionKey: toHex(t.recipientEncryptionKey!) } : {}), token: toHex(t.color), amount: t.amount.toString(), resultHash: toHex(result),
    finality: MIDNIGHT_FINALITY_STATEMENT,
  };
}
