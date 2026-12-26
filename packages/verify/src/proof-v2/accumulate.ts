/**
 * Accumulate objects, rebuilt from their JSON with accumulate-sdk-opendlt and re-encoded with ITS encoder. Nothing here
 * decodes binary: a value the verifier is handed as JSON is only ever trusted through the bytes the SDK produces from
 * it, which must then hash or verify exactly as the network's did.
 */
import { createPublicKey, verify as nodeVerify } from 'node:crypto';
import { core, messaging } from 'accumulate-sdk-opendlt';
import { encode, Encoding, Uint } from 'accumulate-sdk-opendlt/encoding';
import { keccak256 as sdkKeccak256 } from 'accumulate-sdk-opendlt/common';
import { equal, fail, hexBytes, MerkleState, sha256, uvarint, VerifyError } from './bytes.js';
import { encodeNode, WireError } from '../sigtypes/wire.js';
import { transactionHash as nodeTransactionHash, TransactionHashError } from '../sigtypes/txhash.js';
import { nodeFromJson, unionFromJson } from '../s3/jsonwire.js';

/**
 * The parts of accumulate-sdk-opendlt's objects this verifier uses, stated once. The SDK's classes are not exported with
 * types that cover every record, so each is reached through this narrow surface instead of `any`; what the verifier reads
 * back from them is the SDK's own rendering (`asObject`) or its own hash, never the document's JSON.
 */
export interface Rendered {
  asObject(): Record<string, unknown>;
}
export interface Hashable {
  hash(): Uint8Array;
}
interface SdkCore {
  Transaction: new (j: unknown) => Hashable & Rendered;
  NetworkDefinition: new (j: unknown) => Rendered;
  NetworkGlobals: new (j: unknown) => Rendered;
  Account: { fromObject(j: unknown): { url?: unknown } };
  Signature: { fromObject(j: unknown): object };
}
const sdk = core as unknown as SdkCore;

export function keccak256(data: Uint8Array): Uint8Array {
  return new Uint8Array(sdkKeccak256(data));
}

/**
 * The binary encoding of an object, as Go's encoding.Writer produces it: accumulate-sdk-opendlt's own encoder, which since
 * 2.5.0 writes an empty struct as the single byte 0x80 at every nesting and omits Go's zero time. test/upstream-encoder.test.ts
 * pins both against bytes Go produced.
 */
export function encodeObject(o: unknown): Uint8Array {
  if (!o || typeof o !== 'object') fail('cannot encode object: not an object');
  return sdkRefusal('cannot encode object', () => new Uint8Array(encode(o)));
}

/**
 * The SDK refuses a value it cannot encode or hash (a number past 2^53, a transaction without a body) by throwing a plain Error with its
 * reason. That is a refusal of the document - Go's verdict is a plain refusal of the same document (the signature or the update does not
 * verify) - so it is carried as a VerifyError with the SDK's reason. A URL the SDK cannot parse (a TypeError "Invalid URL" from new URL, for example
 * a name ending in U+0085) is the same: Go refuses the document plainly (its URL parser refuses the name), so it is a refusal and not a defect. Any
 * other throw (another TypeError, a RangeError) is a defect and propagates.
 */
function sdkRefusal<T>(what: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof Error && e.constructor === Error) return fail(`${what}: ${e.message}`);
    if (e instanceof TypeError && e.message === 'Invalid URL') return fail(`${what}: ${e.message}`);
    throw e;
  }
}

/**
 * A SequencedMessage from JSON. accumulate-sdk-opendlt >= 2.5.0 registers the message classes, so the nested message is
 * built as its real class by Message.fromObject (test/upstream-encoder.test.ts pins its bytes against Go's).
 *
 * No verifier code calls this since RB9-D B8: Go has no counterpart of building an SDK message from the anchor (it decodes the bytes the import wrote), and the
 * SDK build crashed on a decoded body whose trailing field the decoder reads as a huge integer, so the verification reads s3/seqmsg.ts instead. It stays an
 * exported helper of this module, with messageHash: test/keysignatures.test.ts and test/spine-updates.test.ts build and sign SDK messages with them.
 */
export function sequencedMessage(j: unknown, label: string): { message: { transaction: Hashable } } {
  if (!j || typeof j !== 'object') fail(`${label}: missing`);
  const n = j as Record<string, unknown>;
  if (n.type !== 'sequenced') fail(`${label}: is ${String(n.type)}, not a sequenced message`);
  return sdkRefusal(`${label}: sequenced message`, () => messaging.Message.fromObject(n as Parameters<typeof messaging.Message.fromObject>[0])) as unknown as { message: { transaction: Hashable } };
}

/** Message.Hash for a sequenced message: sha256 of its binary encoding (encoding.Hash). Used by test/keysignatures.test.ts and test/spine-updates.test.ts, not by the verifier (see sequencedMessage). */
export function messageHash(msg: unknown): Uint8Array {
  return sha256(encodeObject(msg));
}

/**
 * protocol.Transaction.GetHash of a transaction's JSON, computed from the wire object the generated JSON reader makes of it - its header and body with
 * the extra data they keep (a member $epilogue), which the SDK's classes cannot hold. A transaction with no body has no hash.
 */
export function transactionHashOfJson(j: unknown, label: string): Uint8Array {
  let node;
  try {
    node = nodeFromJson('Transaction', j, label);
  } catch (e) {
    // a JSON Go's generated reader refuses (JsonError / VerifyError) or bytes its decoder refuses (WireError) is a refusal of the document; a RangeError or a
    // TypeError is a defect of this verifier and propagates
    if (e instanceof VerifyError || e instanceof WireError) return fail(`${label}: ${e.message}`);
    throw e;
  }
  try {
    return nodeTransactionHash(node);
  } catch (e) {
    if (e instanceof TransactionHashError) return fail(`transaction hash: ${e.message}`);
    throw e;
  }
}

/** protocol.Transaction.GetHash, through the SDK's own TransactionBase.hash. */
export function transactionHash(tx: Hashable): Uint8Array {
  return sdkRefusal('transaction hash', () => new Uint8Array(tx.hash()));
}

export function transaction(j: unknown, label: string): Hashable & Rendered {
  return build(label, j, (x) => new sdk.Transaction(x));
}

/**
 * An account from its JSON. A key page's transactionBlacklist arrives as a list of bit names and is a uint64 bitmask on
 * the wire (protocol.AllowedTransactionBit): accumulate-sdk-opendlt >= 2.5.0 packs it. A name the SDK does not know is
 * refused here by name, as a VerifyError, rather than escaping as a generic error.
 */
export function account(j: unknown, label: string): { url?: unknown } {
  if (!j || typeof j !== 'object') fail(`${label}: missing`);
  try {
    return sdk.Account.fromObject(j);
  } catch (e) {
    return fail(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** An SDK object from untrusted JSON: missing input, or anything the SDK's constructor rejects, is a named VerifyError. */
function build<T>(label: string, j: unknown, make: (j: unknown) => T): T {
  if (!j || typeof j !== 'object') fail(`${label}: missing`);
  try {
    return make(j);
  } catch (e) {
    return fail(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function networkDefinition(j: unknown): Rendered {
  return build('network definition', j, (x) => new sdk.NetworkDefinition(x));
}

/** protocol.NetworkGlobals with field 8, the level of the patches after v2-kourou that the network has turned on, which the SDK's class does not have. */
class PatchedGlobals extends sdk.NetworkGlobals {
  readonly kourouPatch: number | undefined;
  constructor(j: { kourouPatch?: unknown }) {
    super(j);
    const level = j.kourouPatch ?? undefined;
    if (level !== undefined && !(typeof level === 'number' && Number.isSafeInteger(level) && level >= 0)) throw new Error('kourouPatch is not a whole number');
    this.kourouPatch = level;
  }
  override asObject(): Record<string, unknown> {
    return { ...super.asObject(), ...(this.kourouPatch && { kourouPatch: this.kourouPatch }) };
  }
}
Encoding.set(PatchedGlobals.prototype).fields.push(
  ...Encoding.forClass(sdk.NetworkGlobals as never)!.fields.filter((d) => d.number !== 8),
  { number: 8, name: 'kourouPatch', type: new Uint(), repeatable: false, keepEmpty: false },
);

export function networkGlobals(j: unknown): Rendered {
  return build('network globals', j, (x) => new PatchedGlobals(x as { kourouPatch?: unknown }));
}

/** URL equality as Go's url.URL.Equal: case-insensitive. */
export function sameUrl(a: unknown, b: string): boolean {
  return typeof a === 'string' || (a && typeof (a as { toString?: unknown }).toString === 'function')
    ? String(a).toLowerCase() === b.toLowerCase()
    : false;
}

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

function ed25519(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(pub)]), format: 'der', type: 'spki' });
    return nodeVerify(null, msg, key, sig);
  } catch {
    return false;
  }
}

/**
 * The signature types the Directory spine accepts. Go checks `protocol.KeySignature.Verify(nil, anchor)` and then matches
 * the signer's public key to an active Directory validator's, whose key is a 32-byte ed25519 key. The key signatures that
 * can carry such a key are ed25519, rcd1 and legacyED25519, and they are the three implemented; every other type (the
 * btc / eth / rsa / ecdsa / typed-data families carry keys that cannot equal a validator's, and Go's Verify rejects a key of
 * the wrong length) is refused by name here rather than guessed at.
 */
export const SPINE_SIGNATURE_TYPES = ['ed25519', 'rcd1', 'legacyED25519'] as const;

/**
 * KeySignature.Verify(nil, msg) for ed25519, rcd1 (verifySig, merkle=true: ed25519 over sha256(metadataHash || msgHash),
 * the metadata being the signature with its signature and transaction hash cleared, or else over sha256(initiatorMerkleHash
 * || msgHash) when the initiator can be formed: public key, signer, a non-zero signer version, a non-zero timestamp) and
 * legacyED25519 (verifySigSplit with sha256(that hash || uvarint(timestamp) || msgHash)).
 */
export function verifySignature(sigJson: unknown, msgHash: Uint8Array, label: string): boolean {
  if (!sigJson || typeof sigJson !== 'object') fail(`${label}: missing`);
  const s = sigJson as Record<string, unknown>;
  const type = String(s.type);
  if (!(SPINE_SIGNATURE_TYPES as readonly string[]).includes(type)) fail(`signature_type_unsupported: ${label}: signature type ${type} is not one this verifier supports (${SPINE_SIGNATURE_TYPES.join(', ')})`);
  const pub = hexBytes(s.publicKey, `${label}.publicKey`);
  const sig = hexBytes(s.signature, `${label}.signature`);
  if (pub.length !== 32 || sig.length !== 64) return false;

  const timestamp = s.timestamp === undefined ? 0n : BigInt(s.timestamp as number);
  const combine = (first: Uint8Array): Uint8Array => (type === 'legacyED25519' ? sha256(first, uvarint(timestamp), msgHash) : sha256(first, msgHash));

  const md: Record<string, unknown> = { ...s };
  delete md.signature;
  delete md.transactionHash;
  sdkRefusal(`${label}`, () => sdk.Signature.fromObject(md)); // the SDK must still accept the signature's shape
  const sigNode = unionFromJson('Signature', md, label);
  if (!sigNode) fail(`${label}: no signature`);
  const mdHash = sha256(encodeNode(sigNode));
  if (ed25519(pub, combine(mdHash), sig)) return true;

  const signerVersion = Number(s.signerVersion ?? 0);
  if (typeof s.signer !== 'string' || signerVersion === 0 || timestamp === 0n) return false;
  const init = new MerkleState();
  init.addEntry(sha256(pub));
  init.addEntry(sha256(new TextEncoder().encode(s.signer)));
  init.addEntry(sha256(uvarint(signerVersion)));
  init.addEntry(sha256(uvarint(timestamp)));
  const initHash = init.anchor();
  return initHash !== undefined && ed25519(pub, combine(initHash), sig);
}

export { equal };
