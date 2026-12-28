/**
 * Sign what you see: rebuild the transaction a gateway asks for a signature on, and check it before anything is signed.
 *
 * A gateway returns `hash_to_sign`. Signing that is signing a number: it says nothing about what the signature will
 * authorise, and a gateway (or anything between you and it) that returned the hash of a different transaction would get a
 * valid signature on it. So the gateway also returns the unsigned transaction (Accumulate v3 JSON: header and body, with the
 * exact data blobs) and the signature metadata (signer, version, timestamp), and this module:
 *
 *   1. rebuilds the transaction with accumulate-sdk-opendlt and recomputes its hash,
 *   2. recomputes the signature metadata hash and the signing hash, sha256(sigMdHash || txHash),
 *   3. requires every hash the gateway sent to equal what was recomputed,
 *   4. decodes what the transaction authorises (the legs of an intent, the operations of a governance change), and
 *   5. requires that to match what the caller asked for: principal, chain, every leg's target, value and calldata, expected
 *      events, expiry, additional authorities, and the signing key.
 *
 * Any disagreement is a SigningDataMismatch (SIGNING_DATA_MISMATCH) naming the field, and nothing is signed. Data the
 * gateway did not send is SigningDataAbsent (SIGNING_DATA_ABSENT): there is no blind-signing mode.
 *
 * The recipe is checked against real transactions: test/signing.test.ts rebuilds seven transactions CERTEN put on the
 * Kermit testnet and requires the signature each carries on chain to verify over the recomputed signing hash.
 */
import { createHash } from 'node:crypto';
import { core } from 'accumulate-sdk-opendlt';
import { encodeObject, keccak256, sameUrl, transaction, transactionHash } from './proof-v2/accumulate.js';
import { VerifyError, hexBytes, toHex } from './proof-v2/bytes.js';
import { AbiUnsupported } from './abi.js';
import { MIDNIGHT_CONTRACT_RECIPIENT_REASON, hex32, isMidnightChainId, midnightExecutionCommitment, midnightShieldedExecutionCommitment } from './midnight-leg.js';
import { list, optList, rec, str, uint, type Rec } from './proof-v2/shapes.js';

export const SIGNING_DATA_MISMATCH = 'SIGNING_DATA_MISMATCH';
export const SIGNING_DATA_ABSENT = 'SIGNING_DATA_ABSENT';

/** What the gateway asked to be signed is not what was asked for, or does not hash to what it says it does. Nothing was signed. */
export class SigningDataMismatch extends VerifyError {
  readonly code = SIGNING_DATA_MISMATCH;
  constructor(readonly field: string, readonly expected: unknown, readonly actual: unknown, detail?: string) {
    super(`${SIGNING_DATA_MISMATCH}: ${field}: ${detail ?? 'differs'} (asked for ${show(expected)}, the gateway returned ${show(actual)}). Nothing was signed.`);
  }
}

/** The gateway sent no unsigned transaction or signature metadata to check. There is no mode that signs without them. */
export class SigningDataAbsent extends VerifyError {
  readonly code = SIGNING_DATA_ABSENT;
  constructor(readonly missing: string) {
    super(`${SIGNING_DATA_ABSENT}: the gateway returned no \`${missing}\`, so what would be signed cannot be checked. Nothing was signed, and there is no option to sign without it.`);
  }
}

function show(v: unknown): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? 'nothing' : s.length > 90 ? `${s.slice(0, 87)}...` : s;
}

// ── inputs ──────────────────────────────────────────────────────────────────────────────────────────

/** `signing_data` as the gateway returns it (single intent, multi-leg, sign request and governance share this shape). */
export interface SigningData {
  transaction_hash?: string;
  /** `POST /v1/transaction` and governance. */
  hash_to_sign?: string;
  /** `POST /v1/sign`: the same bytes under another name. */
  data_for_signature?: string;
  /** The unsigned transaction, Accumulate v3 JSON: `{ header, body }`, with the exact data blobs. */
  transaction?: unknown;
  signature_metadata?: unknown;
}

export interface ExpectedEvent { contract?: string; topic0?: string; topic1?: string }

export interface ExpectedLeg {
  /** The chain's EIP-155 id, when the caller named it. */
  chainId?: number;
  chain?: string;
  /** The contract (or recipient) the leg calls. */
  target?: string;
  /** Wei, as a decimal string or bigint. */
  value?: string | bigint;
  /** 0x-prefixed calldata; `0x` or undefined with `target` set means a plain transfer. */
  callData?: string;
  expectedEvents?: ExpectedEvent[];
  /**
   * On a Midnight network, for a shielded recipient (whose `target` is its coin public key): the encryption public key of the shielded address the
   * caller asked to pay, 64 hex digits. The leg must name exactly it.
   */
  encryptionKey?: string;
  /**
   * On a Midnight network: the token type the caller asked to move, 64 hex digits (32 zero bytes for NIGHT). The leg's execution commitment
   * binds it, so the leg must name exactly it; `value` is then in that token's base units.
   */
  token?: string;
}

/** One governance change as the caller asked for it (the gateway's own operation names). */
export type ExpectedOperation =
  | { type: 'add_key' | 'remove_key'; public_key_hash: string }
  | { type: 'set_threshold'; threshold: number | string }
  | { type: 'add_delegate' | 'remove_delegate'; delegate_url: string }
  | { type: 'add_authority' | 'remove_authority'; authority_url: string }
  /** AGT-3: disable an authority of an account (UpdateAccountAuth `disable`) */
  | { type: 'disable_authority'; authority_url: string }
  | { type: 'create_key_page'; public_key_hash: string }
  /** A key book of its own under the ADI: page 1 holds exactly this one key, and nobody but the book itself governs it */
  | { type: 'create_key_book'; book_url: string; public_key_hash: string }
  /** AGT-2: the identity's own data account, whose authority set must be exactly `authorities` (the identity's own book) */
  | { type: 'create_data_account'; account_url: string; authorities: string[] }
  /** AGT-2: ONE data entry whose elements must be exactly these bytes (hex) */
  | { type: 'write_data'; account_url: string; entries: string[] };

export interface Expectation {
  /** The intent the transaction must be for (blob `intent_id`). */
  intentId?: string;
  /** The identity's ADI URL: a CERTEN intent is written to `<adi>/data`; a governance change must stay inside the ADI. */
  adiUrl?: string;
  /** The exact principal, when the caller knows it. */
  principal?: string;
  legs?: ExpectedLeg[];
  governance?: ExpectedOperation[];
  /** When the caller asked for a deadline, the header must carry exactly it. */
  expiresAt?: Date | string;
  /** The additional authorities the caller asked for. The header must carry exactly these (none, when none were asked for). */
  additionalAuthorities?: string[];
  /** The transaction hash the caller named (a co-signature is for one existing transaction). */
  transactionHash?: string;
  /** The key that will sign: the signature metadata must name it. */
  signerPublicKey?: string;
  /** The vote the caller asked for (the gateway's names: approve, reject, abstain). The metadata carries Accumulate's: accept, reject, abstain. */
  vote?: 'approve' | 'reject' | 'abstain';
  /** The key page that will sign, when the caller named it. */
  signerKeyPage?: string;
  /**
   * Key books you have confirmed, from a source other than the gateway, are already authorities of the account a governance change targets, and that the gateway may
   * therefore pin ahead of the change. The signer's own ADI book (`<adi>/book`) is always accepted as a pin; any other is refused unless it is named here.
   */
  pinnedAuthorities?: string[];
}

// ── output ──────────────────────────────────────────────────────────────────────────────────────────

export interface SummaryLeg {
  legId: string;
  role: string;
  chain: string;
  chainId: number;
  from?: string;
  target: string;
  valueWei: string;
  callData: string;
  callDataBytes: number;
  dataHash: string;
  expectedEvents: ExpectedEvent[];
  expectedStateSlots: number;
  /**
   * On a Midnight network (no calldata, no events): what the CERTEN account will execute, every field the execution commitment binds, the
   * commitment recomputed from them. `valueWei` is then the amount in the token's base units, `target` the recipient's 32 bytes in hex (a
   * shielded recipient's coin public key, whose encryption public key is then `encryptionKey`).
   */
  midnight?: { account: string; targetKind: 'user' | 'shielded'; encryptionKey?: string; token: string; deadline: number; executionCommitment: string };
}

export interface SigningSummary {
  kind: string;
  principal: string;
  memo?: string;
  intentId?: string;
  expiresAt?: string;
  additionalAuthorities: string[];
  signer: { publicKey: string; keyPage: string; keyPageVersion: number; timestampMicros: string; vote?: string };
  legs: SummaryLeg[];
  /** For a governance change: the operations the transaction carries, as Accumulate renders them. */
  operations: unknown[];
  /**
   * For a governance change: the authorities the gateway pinned ahead of the change you asked for (see `Expectation.pinnedAuthorities`). An account that inherits its ADI's
   * authorities loses them the moment it is given one of its own, so the gateway adds them back in the same transaction; they are listed here so a person sees them.
   */
  pinnedAuthorities: string[];
  hashes: { transaction: string; signatureMetadata: string; toSign: string };
  /** What a person should read before a signature is made. */
  text: string[];
}

// ── the rebuild ─────────────────────────────────────────────────────────────────────────────────────

const sha256 = (...p: Uint8Array[]): Uint8Array => {
  const h = createHash('sha256');
  for (const x of p) h.update(x);
  return new Uint8Array(h.digest());
};
const norm = (h: unknown): string => String(h ?? '').toLowerCase().replace(/^0x/, '');
const lc = (s: unknown): string => String(s ?? '').toLowerCase();

interface SdkSignature { fromObject(j: unknown): object }

function signatureMetadata(raw: unknown): { json: Rec; publicKey: string; signer: string; signerVersion: number; timestamp: string; vote?: string } {
  const m = rec(raw, 'signature_metadata');
  if (m.type !== 'ed25519') throw new SigningDataMismatch('signature_metadata.type', 'ed25519', m.type, 'only ed25519 signatures are made');
  const publicKey = norm(m.public_key);
  hexBytes(publicKey, 'signature_metadata.public_key', 32);
  const signer = str(m.signer, 'signature_metadata.signer');
  const signerVersion = uint(m.signer_version, 'signature_metadata.signer_version');
  if (signerVersion === 0) throw new SigningDataMismatch('signature_metadata.signer_version', '>= 1', 0);
  const ts = m.timestamp_us;
  const timestamp = typeof ts === 'string' ? ts : String(uint(ts, 'signature_metadata.timestamp_us'));
  if (!/^\d+$/.test(timestamp) || BigInt(timestamp) === 0n) throw new SigningDataMismatch('signature_metadata.timestamp_us', 'a positive integer', ts);
  const vote = m.vote === undefined || m.vote === null || m.vote === '' ? undefined : str(m.vote, 'signature_metadata.vote');
  if (vote !== undefined && !['accept', 'reject', 'abstain'].includes(vote)) throw new SigningDataMismatch('signature_metadata.vote', 'accept | reject | abstain (the names Accumulate uses)', vote);
  // The signature as Accumulate hashes it: everything but the signature bytes and the transaction hash.
  const json: Rec = { type: 'ed25519', publicKey, signer, signerVersion, timestamp: Number(timestamp), ...(vote ? { vote } : {}) };
  if (!Number.isSafeInteger(json.timestamp)) throw new SigningDataMismatch('signature_metadata.timestamp_us', 'a timestamp below 2^53', ts, 'not representable');
  return { json, publicKey, signer, signerVersion, timestamp, vote };
}

export interface Reconstruction {
  transactionHash: string;
  signatureMetadataHash: string;
  hashToSign: string;
}

/** Recompute the three hashes from the unsigned transaction and the signature metadata. Throws on malformed input only. */
export function reconstructSigning(transactionJson: unknown, metadataJson: unknown, existing = false): Reconstruction & { initiator: string } {
  const md = signatureMetadata(metadataJson);
  const sig = (core as unknown as { Signature: SdkSignature }).Signature.fromObject(md.json);
  const sigMdHash = sha256(encodeObject(sig));
  const tx = rec(transactionJson, 'transaction');
  const header = { ...rec(tx.header, 'transaction.header') };
  const presented = header.initiator;
  if (existing) {
    // Co-signing a transaction that already exists: its initiator is the FIRST signer's, and stays. The transaction is hashed as it is.
    if (presented === undefined || presented === null) throw new SigningDataMismatch('transaction.header.initiator', 'the initiator of the existing transaction', undefined, 'an existing transaction has one');
  } else {
    if (presented !== undefined && presented !== null && norm(presented) !== toHex(sigMdHash)) {
      throw new SigningDataMismatch('transaction.header.initiator', toHex(sigMdHash), norm(presented), 'the header does not name the signature metadata that was returned');
    }
    header.initiator = toHex(sigMdHash);
  }
  const t = transaction({ header, body: tx.body }, 'transaction');
  const txHash = transactionHash(t);
  return { transactionHash: toHex(txHash), signatureMetadataHash: toHex(sigMdHash), hashToSign: toHex(sha256(sigMdHash, txHash)), initiator: toHex(sigMdHash) };
}

// ── the check ───────────────────────────────────────────────────────────────────────────────────────

function mustEqual(field: string, expected: unknown, actual: unknown): void {
  if (String(expected) !== String(actual)) throw new SigningDataMismatch(field, expected, actual);
}

/**
 * Rebuild, recompute, compare, decode, and match against what was asked for. Returns the summary of what the signature will
 * authorise; throws SigningDataAbsent or SigningDataMismatch (nothing may be signed) otherwise.
 *
 * `dataEntry`: a writeData is no CERTEN intent, and the caller reads the entry itself. The hashes, the vote, the signer and the header are checked as
 * always; of the entry the summary says only how many elements and bytes it has.
 */
export function verifySigningData(signingData: unknown, expect: Expectation = {}, opts: { existing?: boolean; dataEntry?: boolean } = {}): SigningSummary {
  const sd = rec(signingData, 'signing_data') as SigningData & Rec;
  if (sd.transaction === undefined || sd.transaction === null) throw new SigningDataAbsent('signing_data.transaction');
  if (sd.signature_metadata === undefined || sd.signature_metadata === null) throw new SigningDataAbsent('signing_data.signature_metadata');
  const claimed = sd.hash_to_sign ?? sd.data_for_signature;
  if (!claimed) throw new SigningDataAbsent('signing_data.hash_to_sign');
  // The two names of one value. A caller may sign either, so a second value under the other name would be signed unchecked.
  if (sd.hash_to_sign && sd.data_for_signature && norm(sd.hash_to_sign) !== norm(sd.data_for_signature)) {
    throw new SigningDataMismatch('data_for_signature', norm(sd.hash_to_sign), norm(sd.data_for_signature), 'the answer names two different hashes to sign');
  }

  const md = signatureMetadata(sd.signature_metadata);
  let rebuilt: ReturnType<typeof reconstructSigning>;
  try {
    rebuilt = reconstructSigning(sd.transaction, sd.signature_metadata, opts.existing === true);
  } catch (e) {
    if (e instanceof SigningDataMismatch) throw e;
    throw new SigningDataMismatch('transaction', 'a transaction the SDK can rebuild', 'unusable', e instanceof Error ? e.message : String(e));
  }
  if (sd.transaction_hash !== undefined && sd.transaction_hash !== null && norm(sd.transaction_hash) !== rebuilt.transactionHash) {
    throw new SigningDataMismatch('transaction_hash', rebuilt.transactionHash, norm(sd.transaction_hash), 'the transaction returned does not hash to the transaction hash returned');
  }
  if (norm(claimed) !== rebuilt.hashToSign) {
    throw new SigningDataMismatch('hash_to_sign', rebuilt.hashToSign, norm(claimed), 'the hash to sign is not the signing hash of the transaction returned');
  }

  const tx = rec(sd.transaction, 'transaction');
  const header = rec(tx.header, 'transaction.header');
  const body = rec(tx.body, 'transaction.body');
  const principal = str(header.principal, 'transaction.header.principal');

  if (expect.transactionHash !== undefined) mustEqual('transaction_hash', norm(expect.transactionHash), rebuilt.transactionHash);

  // The signer: the key that will sign, and the page it signs for.
  if (expect.signerPublicKey !== undefined) mustEqual('signature_metadata.public_key', norm(expect.signerPublicKey), md.publicKey);
  if (expect.vote !== undefined) mustEqual('signature_metadata.vote', expect.vote === 'approve' ? 'accept' : expect.vote, md.vote ?? 'accept');
  if (expect.signerKeyPage !== undefined && !sameUrl(md.signer, expect.signerKeyPage)) throw new SigningDataMismatch('signature_metadata.signer', expect.signerKeyPage, md.signer);

  // The header.
  if (expect.principal !== undefined && !sameUrl(principal, expect.principal)) throw new SigningDataMismatch('transaction.header.principal', expect.principal, principal);
  const authorities = optList(header.authorities, 'transaction.header.authorities').map((a) => lc(String(a).replace(/\/+$/, '')));
  if (expect.additionalAuthorities !== undefined) {
    const want = expect.additionalAuthorities.map((a) => lc(a.replace(/\/+$/, ''))).sort();
    if (JSON.stringify([...authorities].sort()) !== JSON.stringify(want)) throw new SigningDataMismatch('transaction.header.authorities', want, authorities, want.some((w) => !authorities.includes(w)) ? 'the transaction does not name every authority that was asked for, and would run without its approval' : 'the transaction would add authorities that were not asked for');
  }
  const expire = header.expire && typeof header.expire === 'object' ? (header.expire as Rec).atTime : undefined;
  const expiresAt = typeof expire === 'string' ? expire : undefined;
  if (expect.expiresAt !== undefined) {
    const want = Math.floor(new Date(expect.expiresAt).getTime() / 1000);
    const got = expiresAt === undefined ? NaN : Math.floor(new Date(expiresAt).getTime() / 1000);
    if (want !== got) throw new SigningDataMismatch('transaction.header.expire.atTime', new Date(expect.expiresAt).toISOString(), expiresAt, 'the deadline differs');
  }

  const base = {
    principal,
    memo: typeof header.memo === 'string' ? header.memo : undefined,
    expiresAt,
    additionalAuthorities: authorities,
    signer: { publicKey: md.publicKey, keyPage: md.signer, keyPageVersion: md.signerVersion, timestampMicros: md.timestamp, ...(md.vote ? { vote: md.vote } : {}) },
    hashes: { transaction: rebuilt.transactionHash, signatureMetadata: rebuilt.signatureMetadataHash, toSign: rebuilt.hashToSign },
  };

  let summary: Omit<SigningSummary, 'text'>;
  const dataOp = expect.governance?.find((o) => o.type === 'create_data_account' || o.type === 'write_data');
  const bookOp = expect.governance?.find((o) => o.type === 'create_key_book');
  if (bookOp !== undefined) {
    if (expect.governance!.length !== 1) throw new SigningDataMismatch('governance', 'one create_key_book', `${expect.governance!.length} operations`);
    summary = { kind: 'key book creation', ...base, intentId: undefined, legs: [], ...checkKeyBookCreation(principal, header, body, bookOp as KeyBookOperation), pinnedAuthorities: [] };
  } else if (dataOp !== undefined) {
    if (expect.governance!.length !== 1) throw new SigningDataMismatch('governance', 'one data operation', `${expect.governance!.length} operations`);
    summary = { kind: dataOp.type === 'create_data_account' ? 'data account creation' : 'data entry', ...base, intentId: undefined, legs: [], ...checkDataOperation(principal, header, body, dataOp as DataOperation, expect.additionalAuthorities), pinnedAuthorities: [] };
  } else if (opts.dataEntry === true && body.type === 'writeData') {
    const data = optList(rec(body.entry, 'transaction.body.entry').data, 'transaction.body.entry.data').map((h) => norm(h).length / 2);
    summary = { kind: 'data entry', ...base, intentId: undefined, legs: [], operations: [{ type: 'writeData', account: lc(principal), elements: data.length, bytes: data.reduce((a, b) => a + b, 0) }], pinnedAuthorities: [] };
  } else if (body.type === 'writeData') {
    summary = { kind: 'cross-chain intent', ...base, ...checkIntent(base.principal, base.memo, body, expect), operations: [], pinnedAuthorities: [] };
  } else {
    summary = { kind: String(body.type), ...base, intentId: undefined, legs: [], ...checkGovernance(principal, body, expect) };
  }
  return { ...summary, text: describe(summary) };
}

// ── AGT-2: the identity's own data account and data entry ─────────────────────────────────────────────

type DataOperation = Extract<ExpectedOperation, { type: 'create_data_account' | 'write_data' }>;

/**
 * A createDataAccount must create exactly the account asked for, principal its ADI, with EXACTLY the authorities asked for (nothing
 * added, nothing missing, in order) and no additional header authorities; a writeData must write exactly the bytes asked for, as ONE
 * doubleHash entry, to the account asked for, and its header names further key books only when the caller asked for them (they were compared before).
 * Anything else is refused before a signature exists.
 */
function checkDataOperation(principal: string, header: Rec, body: Rec, op: DataOperation, asked: string[] = []): { operations: unknown[] } {
  const account = lc(op.account_url.replace(/\/+$/, ''));
  if (!(op.type === 'write_data' && asked.length > 0) && optList(header.authorities, 'transaction.header.authorities').length !== 0) throw new SigningDataMismatch('transaction.header.authorities', [], header.authorities, 'a data operation adds no authority to the transaction');
  if (op.type === 'create_data_account') {
    mustEqual('transaction.body.type', 'createDataAccount', body.type);
    if (!sameUrl(principal, adiOf(account))) throw new SigningDataMismatch('transaction.header.principal', adiOf(account), principal, 'a data account is created by its own ADI');
    if (!sameUrl(str(body.url, 'transaction.body.url'), account)) throw new SigningDataMismatch('transaction.body.url', account, body.url);
    const got = optList(body.authorities, 'transaction.body.authorities').map((a) => lc(String(a).replace(/\/+$/, '')));
    const want = op.authorities.map((a) => lc(a.replace(/\/+$/, '')));
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new SigningDataMismatch('transaction.body.authorities', want, got, 'the account would be held by other authorities than the ones asked for');
    return { operations: [{ type: 'createDataAccount', url: account, authorities: got }] };
  }
  mustEqual('transaction.body.type', 'writeData', body.type);
  if (!sameUrl(principal, account)) throw new SigningDataMismatch('transaction.header.principal', account, principal, 'the entry would be written to another account');
  const entry = rec(body.entry, 'transaction.body.entry');
  if (entry.type !== 'doubleHash') throw new SigningDataMismatch('transaction.body.entry.type', 'doubleHash', entry.type);
  const got = list(entry.data, 'transaction.body.entry.data').map((h, i) => toHex(hexBytes(h, `transaction.body.entry.data[${i}]`)));
  const want = op.entries.map((h) => lc(h.replace(/^0x/, '')));
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new SigningDataMismatch('transaction.body.entry.data', want, got, 'the entry is not the bytes asked for');
  return { operations: [{ type: 'writeData', account, elements: got.length, bytes: got.reduce((n, h) => n + h.length / 2, 0) }] };
}

type KeyBookOperation = Extract<ExpectedOperation, { type: 'create_key_book' }>;

/**
 * A createKeyBook must make exactly the book asked for under its own ADI, with exactly the key asked for on its first page. Accumulate then makes
 * the book its own authority; a body that names authorities would let somebody else change its keys, so any is refused, and so is any other field.
 */
function checkKeyBookCreation(principal: string, header: Rec, body: Rec, op: KeyBookOperation): { operations: unknown[] } {
  const book = lc(op.book_url.replace(/\/+$/, ''));
  if (optList(header.authorities, 'transaction.header.authorities').length !== 0) throw new SigningDataMismatch('transaction.header.authorities', [], header.authorities, 'a new key book adds no authority to the transaction');
  mustEqual('transaction.body.type', 'createKeyBook', body.type);
  if (!sameUrl(principal, adiOf(book))) throw new SigningDataMismatch('transaction.header.principal', adiOf(book), principal, 'a key book is created by its own ADI');
  if (!sameUrl(str(body.url, 'transaction.body.url'), book)) throw new SigningDataMismatch('transaction.body.url', book, body.url);
  mustEqual('transaction.body.publicKeyHash', norm(op.public_key_hash), norm(str(body.publicKeyHash, 'transaction.body.publicKeyHash')));
  const authorities = optList(body.authorities, 'transaction.body.authorities');
  if (authorities.length !== 0) throw new SigningDataMismatch('transaction.body.authorities', [], authorities, 'the new book would be governed by others than its own keys');
  const other = Object.keys(body).filter((k) => !['type', 'url', 'publicKeyHash', 'authorities'].includes(k));
  if (other.length !== 0) throw new SigningDataMismatch('transaction.body', ['type', 'url', 'publicKeyHash'], other, 'fields that were not asked for');
  return { operations: [{ type: 'createKeyBook', url: book, publicKeyHash: norm(op.public_key_hash) }] };
}

// ── a CERTEN intent: writeData with four JSON blobs ─────────────────────────────────────────────────

function parseBlob(hex: unknown, i: number): Rec {
  let j: unknown;
  try {
    j = JSON.parse(Buffer.from(hexBytes(hex, `transaction.body.entry.data[${i}]`)).toString('utf8'));
  } catch (e) {
    throw new SigningDataMismatch(`transaction.body.entry.data[${i}]`, 'a JSON document', 'unreadable', e instanceof Error ? e.message : String(e));
  }
  return rec(j, `transaction.body.entry.data[${i}]`);
}

function checkIntent(principal: string, memo: string | undefined, body: Rec, expect: Expectation): { intentId?: string; legs: SummaryLeg[] } {
  if (memo !== 'CERTEN_INTENT') throw new SigningDataMismatch('transaction.header.memo', 'CERTEN_INTENT', memo, 'a data write that is not a CERTEN intent');
  const entry = rec(body.entry, 'transaction.body.entry');
  if (entry.type !== 'doubleHash') throw new SigningDataMismatch('transaction.body.entry.type', 'doubleHash', entry.type);
  const data = list(entry.data, 'transaction.body.entry.data');
  if (data.length !== 4) throw new SigningDataMismatch('transaction.body.entry.data', '4 blobs (intent, cross-chain, governance, replay)', `${data.length} blobs`);
  const [intent, crossChain] = [parseBlob(data[0], 0), parseBlob(data[1], 1)];
  parseBlob(data[2], 2);
  parseBlob(data[3], 3);
  if (intent.kind !== 'CERTEN_INTENT') throw new SigningDataMismatch('transaction.body.entry.data[0].kind', 'CERTEN_INTENT', intent.kind);

  if (expect.adiUrl !== undefined && !sameUrl(principal, `${expect.adiUrl.replace(/\/+$/, '')}/data`)) {
    throw new SigningDataMismatch('transaction.header.principal', `${expect.adiUrl.replace(/\/+$/, '')}/data`, principal, 'an intent is written to the identity\'s own data account');
  }
  const intentId = typeof intent.intent_id === 'string' ? intent.intent_id : undefined;
  if (expect.intentId !== undefined) {
    mustEqual('transaction.body.entry.data[0].intent_id', expect.intentId, intentId);
    mustEqual('transaction.body.entry.data[1].operationGroupId', expect.intentId, crossChain.operationGroupId);
  }

  const rawLegs = list(crossChain.legs, 'transaction.body.entry.data[1].legs');
  if (intent.leg_count !== undefined) mustEqual('transaction.body.entry.data[0].leg_count', rawLegs.length, intent.leg_count);
  const legs: SummaryLeg[] = rawLegs.map((raw, i) => {
    const leg = rec(raw, `legs[${i}]`);
    const p = rec(leg.executionPayload, `legs[${i}].executionPayload`);
    if (isMidnightChainId(uint(p.chainId, `legs[${i}].executionPayload.chainId`))) return midnightLeg(leg, p, i, rawLegs.length);
    const callData = lc(str(p.callData, `legs[${i}].executionPayload.callData`));
    if (!/^0x([0-9a-f]{2})*$/.test(callData)) throw new SigningDataMismatch(`legs[${i}].executionPayload.callData`, 'hex', callData);
    const dataHash = lc(str(p.dataHash, `legs[${i}].executionPayload.dataHash`));
    const wantHash = `0x${toHex(keccak256(hexBytes(callData, 'callData')))}`;
    if (dataHash !== wantHash) throw new SigningDataMismatch(`legs[${i}].executionPayload.dataHash`, wantHash, dataHash, 'the calldata shown is not the calldata the leg commits to');
    const chainId = uint(p.chainId, `legs[${i}].executionPayload.chainId`);
    if (leg.chainId !== undefined && uint(leg.chainId, `legs[${i}].chainId`) !== chainId) throw new SigningDataMismatch(`legs[${i}].chainId`, chainId, leg.chainId, 'the leg names one chain and executes on another');
    const value = str(p.value, `legs[${i}].executionPayload.value`);
    if (!/^\d+$/.test(value)) throw new SigningDataMismatch(`legs[${i}].executionPayload.value`, 'a whole number of wei', value);
    return {
      legId: String(leg.legId ?? `leg-${i + 1}`),
      role: String(leg.role ?? ''),
      chain: String(leg.chain ?? ''),
      chainId,
      ...(typeof leg.from === 'string' ? { from: leg.from } : {}),
      target: str(p.target, `legs[${i}].executionPayload.target`),
      valueWei: value,
      callData,
      callDataBytes: (callData.length - 2) / 2,
      dataHash,
      expectedEvents: optList(p.expectedEvents, `legs[${i}].executionPayload.expectedEvents`).map((e) => {
        const r = rec(e, 'expectedEvent');
        return { contract: String(r.contract ?? ''), topic0: String(r.topic0 ?? ''), ...(r.topic1 ? { topic1: String(r.topic1) } : {}) };
      }),
      expectedStateSlots: optList(p.expectedState, `legs[${i}].executionPayload.expectedState`).length,
    };
  });

  if (expect.legs !== undefined) {
    mustEqual('legs', expect.legs.length, legs.length);
    expect.legs.forEach((want, i) => {
      const got = legs[i];
      if (want.chainId !== undefined) mustEqual(`legs[${i}].chainId`, want.chainId, got.chainId);
      if (want.chain !== undefined) mustEqual(`legs[${i}].chain`, lc(want.chain), lc(got.chain));
      if (want.target !== undefined) mustEqual(`legs[${i}].target`, lc(want.target), lc(got.target));
      if (want.value !== undefined) mustEqual(`legs[${i}].value`, BigInt(want.value).toString(), got.valueWei);
      if (want.encryptionKey !== undefined) mustEqual(`legs[${i}].encryptionKey`, norm(want.encryptionKey), got.midnight?.encryptionKey ?? '');
      if (want.token !== undefined) mustEqual(`legs[${i}].token`, norm(want.token), got.midnight?.token ?? '');
      if (got.midnight !== undefined) {
        // A Midnight leg carries no calldata: the caller can only have asked for a plain transfer.
        if (want.callData !== undefined && lc(want.callData) !== '0x') throw new SigningDataMismatch(`legs[${i}].callData`, want.callData, '', 'a Midnight leg makes no contract call');
      } else if (want.callData !== undefined || want.target !== undefined) mustEqual(`legs[${i}].callData`, lc(want.callData ?? '0x'), got.callData);
      if (want.expectedEvents !== undefined) {
        const key = (e: ExpectedEvent) => `${lc(e.contract)}|${lc(e.topic0)}|${lc(e.topic1)}`;
        const a = want.expectedEvents.map(key).sort();
        const b = got.expectedEvents.map(key).sort();
        if (JSON.stringify(a) !== JSON.stringify(b)) throw new SigningDataMismatch(`legs[${i}].expectedEvents`, want.expectedEvents, got.expectedEvents);
      }
    });
  }
  return { intentId, legs };
}

const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

/** A leg on a Midnight network, checked as its account will execute it (midnight-leg.ts). */
function midnightLeg(leg: Rec, p: Rec, i: number, legCount: number): SummaryLeg {
  const at = (f: string) => `legs[${i}].${f}`;
  const chainId = uint(p.chainId, at('executionPayload.chainId'));
  if (legCount !== 1) {
    throw new SigningDataMismatch('legs', 'one leg', `${legCount} legs`, 'an intent on a Midnight network has exactly one leg (its account executes one transfer per call), and the validators refuse any other');
  }
  if (leg.chainId !== undefined && uint(leg.chainId, at('chainId')) !== chainId) throw new SigningDataMismatch(at('chainId'), chainId, leg.chainId, 'the leg names one chain and executes on another');
  for (const f of ['callData', 'dataHash'] as const) {
    if (p[f] !== undefined && p[f] !== '') throw new SigningDataMismatch(at(`executionPayload.${f}`), '""', p[f], 'a Midnight leg makes no contract call');
  }
  if (optList(p.expectedEvents, at('executionPayload.expectedEvents')).length > 0 || optList(p.expectedState, at('executionPayload.expectedState')).length > 0) {
    throw new SigningDataMismatch(at('executionPayload'), 'no EVM events or storage', 'some', 'no Midnight transaction has them');
  }
  const kind = p.targetKind === undefined || p.targetKind === '' ? 'user' : p.targetKind;
  if (kind === 'contract') throw new SigningDataMismatch(at('executionPayload.targetKind'), 'user', kind, MIDNIGHT_CONTRACT_RECIPIENT_REASON);
  if (kind !== 'user' && kind !== 'shielded') throw new SigningDataMismatch(at('executionPayload.targetKind'), '"user" or "shielded"', kind, 'not a Midnight recipient kind');
  const shielded = kind === 'shielded';
  const encRaw = p.targetEncryptionKey;
  const recipient = hex32(p.target);
  if (!recipient) throw new SigningDataMismatch(at('executionPayload.target'), '32 bytes of hex', p.target, shielded ? 'not a shielded coin public key' : 'not a Midnight address');
  let encryptionKey: Uint8Array | undefined;
  let token: Uint8Array | undefined;
  const tokenRaw = p.token === undefined ? '' : p.token;
  if (shielded) {
    // A shielded coin of a shielded token, paid to the shielded address (coin key, encryption key) the user signed (validator ParseShieldedRecipient,
    // ParseShieldedToken).
    if (isZero(recipient)) throw new SigningDataMismatch(at('executionPayload.target'), 'a non-zero coin public key', p.target, 'a shielded recipient needs a coin key and an encryption key');
    encryptionKey = hex32(encRaw);
    if (!encryptionKey) throw new SigningDataMismatch(at('executionPayload.targetEncryptionKey'), '32 bytes of hex', encRaw, 'a shielded recipient names its encryption public key');
    if (isZero(encryptionKey)) throw new SigningDataMismatch(at('executionPayload.targetEncryptionKey'), 'a non-zero encryption public key', encRaw, 'a shielded recipient needs a coin key and an encryption key');
    if (typeof tokenRaw === 'string' && tokenRaw.trim() === '') {
      throw new SigningDataMismatch(at('executionPayload.token'), 'a shielded token type (32 bytes of hex)', tokenRaw, 'a shielded transfer names its shielded token type (there is no shielded NIGHT)');
    }
    token = hex32(tokenRaw);
    if (!token) throw new SigningDataMismatch(at('executionPayload.token'), 'a shielded token type (32 bytes of hex)', tokenRaw, 'not a shielded token type');
    if (isZero(token)) throw new SigningDataMismatch(at('executionPayload.token'), 'a non-zero shielded token type', tokenRaw, 'a shielded token type is never all zero');
  } else {
    if (encRaw !== undefined && encRaw !== null && !(typeof encRaw === 'string' && encRaw.trim() === '')) {
      throw new SigningDataMismatch(at('executionPayload.targetEncryptionKey'), '""', encRaw, `an encryption key for a ${JSON.stringify(kind)} recipient; only a shielded one has one`);
    }
    token = tokenRaw === '' ? new Uint8Array(32) : hex32(tokenRaw);
    if (!token) throw new SigningDataMismatch(at('executionPayload.token'), '"" (NIGHT) or 32 bytes of hex', tokenRaw, 'not an unshielded token type');
  }
  const value = str(p.value, at('executionPayload.value'));
  if (!/^[1-9]\d*$/.test(value) || BigInt(value) >= 1n << 128n) throw new SigningDataMismatch(at('executionPayload.value'), 'a whole amount in [1, 2^128)', value);
  // Midnight's runtime makes no shielded coin above 2^64 - 1, so no account can hold or pay more in one.
  if (shielded && BigInt(value) >= 1n << 64n) throw new SigningDataMismatch(at('executionPayload.value'), 'a whole amount in [1, 2^64)', value, 'it exceeds the largest shielded coin, 2^64 - 1');
  const account = hex32(leg.from);
  if (!account) throw new SigningDataMismatch(at('from'), "the account contract's 32-byte address in hex", leg.from, 'not a CERTEN account on Midnight');
  const deadline = typeof leg.deadline_timestamp === 'number' && Number.isSafeInteger(leg.deadline_timestamp) ? leg.deadline_timestamp : 0;
  if (deadline <= 0) throw new SigningDataMismatch(at('deadline_timestamp'), 'a deadline', deadline, 'a Midnight transfer is executed only inside its window');
  const commitment = shielded
    ? midnightShieldedExecutionCommitment(chainId, recipient, encryptionKey!, token, BigInt(value))
    : midnightExecutionCommitment(chainId, 'user', recipient, token, BigInt(value));
  const want = `0x${toHex(commitment)}`;
  if (lc(str(p.executionCommitment, at('executionPayload.executionCommitment'))) !== want) {
    throw new SigningDataMismatch(at('executionPayload.executionCommitment'), want, p.executionCommitment,
      shielded ? 'the commitment is not to the shielded address, token and amount shown' : 'the commitment is not to the recipient, token and amount shown');
  }
  return {
    legId: String(leg.legId ?? `leg-${i + 1}`),
    role: String(leg.role ?? ''),
    chain: String(leg.chain ?? ''),
    chainId,
    from: toHex(account),
    target: toHex(recipient),
    valueWei: value,
    callData: '',
    callDataBytes: 0,
    dataHash: '',
    expectedEvents: [],
    expectedStateSlots: 0,
    midnight: {
      account: toHex(account), targetKind: shielded ? 'shielded' : 'user', ...(shielded ? { encryptionKey: toHex(encryptionKey!) } : {}),
      token: toHex(token), deadline, executionCommitment: want,
    },
  };
}

// ── a governance change: updateKeyPage / updateAccountAuth / createKeyPage ──────────────────────────

/** The Accumulate rendering of an operation the gateway names. */
function accumulateOperation(op: ExpectedOperation): { body: string; key: string; value: unknown } {
  switch (op.type) {
    case 'add_key': return { body: 'updateKeyPage', key: 'operation', value: { type: 'add', entry: { keyHash: norm(op.public_key_hash) } } };
    case 'remove_key': return { body: 'updateKeyPage', key: 'operation', value: { type: 'remove', entry: { keyHash: norm(op.public_key_hash) } } };
    case 'set_threshold': return { body: 'updateKeyPage', key: 'operation', value: { type: 'setThreshold', threshold: Number(op.threshold) } };
    case 'add_delegate': return { body: 'updateKeyPage', key: 'operation', value: { type: 'add', entry: { delegate: op.delegate_url } } };
    case 'remove_delegate': return { body: 'updateKeyPage', key: 'operation', value: { type: 'remove', entry: { delegate: op.delegate_url } } };
    case 'add_authority': return { body: 'updateAccountAuth', key: 'operations', value: { type: 'addAuthority', authority: op.authority_url } };
    case 'remove_authority': return { body: 'updateAccountAuth', key: 'operations', value: { type: 'removeAuthority', authority: op.authority_url } };
    case 'disable_authority': return { body: 'updateAccountAuth', key: 'operations', value: { type: 'disable', authority: op.authority_url } };
    case 'create_key_page': return { body: 'createKeyPage', key: 'keys', value: { keyHash: norm(op.public_key_hash) } };
    default: throw new AbiUnsupported(`signing: the governance operation ${JSON.stringify((op as { type?: unknown }).type)} has no verifier, so what it changes cannot be checked`);
  }
}

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Rec).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, y]) => [k, typeof y === 'string' ? y.toLowerCase() : y])) : x));

/** The ADI a principal belongs to: `acc://name.acme` for `acc://name.acme`, `acc://name.acme/data` or `acc://name.acme/book/1`. */
const adiOf = (principal: string): string => /^(acc:\/\/[^/]+)/i.exec(principal)?.[1]?.toLowerCase() ?? lc(principal);

/**
 * The gateway pins an account's inherited authorities ahead of an `addAuthority`, because the first authority an account is given makes its set explicit and every
 * inherited one would silently stop governing it (gateway governance.orchestrator, gap G-19). So what it returns is `[pins..., the request minus anything pinned]`.
 *
 * That is accepted here, and ONLY that: an `addAuthority` list that starts with authorities this signer may safely see pinned (their own ADI's book, or one the caller
 * named after confirming it independently), each once, followed by exactly the rest of what was asked for, in order. A pin of any other book, a pin after a requested
 * operation, a repeated pin, or any further operation is refused as before: the pin is a way for the gateway to say "and keep what you already had", never a way to add
 * an authority nobody asked for. Returns the pins, or undefined when the list is not of that shape.
 */
function pinsAhead(principal: string, type: string, wanted: unknown[], actual: unknown[], named: string[] = []): string[] | undefined {
  if (type !== 'updateAccountAuth') return undefined;
  const addedAuthority = (op: unknown): string | undefined => {
    const o = op && typeof op === 'object' ? (op as Rec) : undefined;
    return o && o.type === 'addAuthority' && typeof o.authority === 'string' ? lc(o.authority) : undefined;
  };
  // A pin exists only to keep what an ADDITION would otherwise drop: for any other request the list must match exactly.
  if (!wanted.every((w) => addedAuthority(w) !== undefined)) return undefined;
  const allowed = new Set([`${adiOf(principal)}/book`, ...named.map(lc)]);
  const pins: string[] = [];
  for (const op of actual) {
    const a = addedAuthority(op);
    if (a === undefined || !allowed.has(a) || pins.includes(a)) break;
    pins.push(a);
  }
  if (pins.length === 0) return undefined;
  const rest = wanted.filter((w) => { const a = addedAuthority(w); return a === undefined || !pins.includes(a); });
  return JSON.stringify(rest.map(canon)) === JSON.stringify(actual.slice(pins.length).map(canon)) ? pins : undefined;
}

function checkGovernance(principal: string, body: Rec, expect: Expectation): { operations: unknown[]; pinnedAuthorities: string[] } {
  const type = String(body.type);
  const field = type === 'updateKeyPage' ? 'operation' : type === 'updateAccountAuth' ? 'operations' : type === 'createKeyPage' ? 'keys' : undefined;
  if (field === undefined) {
    // Not a transaction this verifier knows how to describe. It does not sign what it cannot read.
    throw new SigningDataMismatch('transaction.body.type', 'writeData, updateKeyPage, updateAccountAuth or createKeyPage', type, 'a transaction this SDK cannot describe');
  }
  const operations = optList(body[field], `transaction.body.${field}`);
  let pinnedAuthorities: string[] = [];
  if (expect.adiUrl !== undefined) {
    const adi = expect.adiUrl.replace(/\/+$/, '').toLowerCase();
    if (lc(principal) !== adi && !lc(principal).startsWith(`${adi}/`)) throw new SigningDataMismatch('transaction.header.principal', `${expect.adiUrl}/...`, principal, 'a governance change must stay inside the identity');
  }
  if (expect.governance !== undefined) {
    const mapped = expect.governance.map(accumulateOperation);
    const bodies = new Set(mapped.map((m) => m.body));
    if (bodies.size !== 1 || !bodies.has(type)) throw new SigningDataMismatch('transaction.body.type', [...bodies].join('|'), type);
    const want = mapped.map((m) => canon(m.value));
    const got = operations.map(canon);
    if (JSON.stringify(want) !== JSON.stringify(got)) {
      const pins = pinsAhead(principal, type, mapped.map((m) => m.value), operations, expect.pinnedAuthorities);
      if (pins === undefined) throw new SigningDataMismatch(`transaction.body.${field}`, mapped.map((m) => m.value), operations, 'the change is not the one asked for');
      pinnedAuthorities = pins;
    }
  }
  return { operations, pinnedAuthorities };
}

// ── what a person reads ─────────────────────────────────────────────────────────────────────────────

function describe(s: Omit<SigningSummary, 'text'>): string[] {
  const t: string[] = [];
  t.push(`You are about to sign: ${s.kind}${s.intentId ? ` (intent ${s.intentId})` : ''}`);
  t.push(`  written to        ${s.principal}`);
  t.push(`  signed as         key ${s.signer.publicKey.slice(0, 16)}... on ${s.signer.keyPage} (page version ${s.signer.keyPageVersion})`);
  if (s.expiresAt) t.push(`  expires           ${s.expiresAt}`);
  if (s.additionalAuthorities.length) t.push(`  also requires     ${s.additionalAuthorities.join(', ')}`);
  for (const l of s.legs) {
    const call = l.callDataBytes === 0 ? 'plain transfer' : `call with ${l.callDataBytes} bytes of calldata (${l.callData.slice(0, 10)}${l.callDataBytes > 4 ? '...' : ''})`;
    t.push(`  ${l.legId.padEnd(8)}          ${l.chain} (chain ${l.chainId}): ${call} to ${l.target}, value ${l.valueWei} wei`);
    if (l.midnight?.targetKind === 'shielded') {
      t.push(`                    shielded: coin key ${l.target}, encryption key ${l.midnight.encryptionKey}, token ${l.midnight.token}`);
    }
    for (const e of l.expectedEvents) t.push(`                    must emit ${(e.topic0 ?? "").slice(0, 18)}... from ${e.contract}${e.topic1 ? ` (first argument ${e.topic1.slice(0, 18)}...)` : ''}`);
  }
  for (const op of s.operations) t.push(`  change            ${JSON.stringify(op)}`);
  if (s.pinnedAuthorities.length) t.push(`  also keeps        ${s.pinnedAuthorities.join(', ')}   (already authorities of this account: pinned in the same transaction so the change does not drop them)`);
  t.push(`  signing hash      ${s.hashes.toSign}`);
  return t;
}

