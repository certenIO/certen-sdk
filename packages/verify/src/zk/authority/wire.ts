/** Accumulate's bytes, read strictly (ZKEV1 9.6, "Strict"): what does not encode to the same bytes again, or holds a byte that no field explains, is none. */
import { equal } from '../../proof-v2/bytes.js';
import { decodeObject, decodeUnion, encodeNode, fieldsOf, flatFields, WireError, type Value, type WireNode } from '../../sigtypes/wire.js';
import { ascii, concat, sha256, unhex, type Hex } from '../bytes.js';
import { Malformed } from '../refusal.js';

export type { WireNode };

const PLAIN_URL = /^acc:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9\-_.~$&+=:@]+)*$/;
const TXID = /^acc:\/\/[0-9a-f]{64}@/;
const isNode = (v: Value | undefined): v is WireNode => typeof v === 'object' && v !== null && 'cls' in v && 'fields' in v;

function strict(n: WireNode): void {
  if (n.extra.length > 0) throw new Malformed(`${n.cls}: bytes that no field explains`);
  if (n.cls === 'FactomDataEntryWrapper') return;
  for (const d of flatFields(n.cls)) {
    const v = n.fields.get(d.name);
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) {
      if (d.kind === 'url' && !PLAIN_URL.test(x as string)) throw new Malformed(`${n.cls}.${d.name}: not a plain URL`);
      if (d.kind === 'txid' && !(TXID.test(x as string) && PLAIN_URL.test((x as string).replace(TXID, 'acc://')))) throw new Malformed(`${n.cls}.${d.name}: not a plain transaction id`);
      if (d.kind === 'union' || d.kind === 'reference') {
        if (!isNode(x)) throw new Malformed(`${n.cls}.${d.name}: not known`);
        strict(x);
      }
    }
  }
}

const read = (raw: Uint8Array, decode: () => WireNode | null): WireNode => {
  let n: WireNode | null;
  try {
    n = decode();
  } catch (e) {
    throw e instanceof WireError ? new Malformed(e.message) : e;
  }
  if (n === null || !equal(encodeNode(n), raw)) throw new Malformed('it does not encode to the same bytes');
  strict(n);
  return n;
};
export const object = (cls: string, raw: Uint8Array): WireNode => read(raw, () => decodeObject(cls, raw));
export const union = (name: string, raw: Uint8Array): WireNode => read(raw, () => decodeUnion(name, raw));
/**
 * A header or a body as it stands in a transaction. Accumulate puts one zero byte after one of exactly 64 bytes in every transaction that it makes itself
 * (adjust64 in internal/core/execute/v2/block/synthetic.go), so that no one can take it for an inner node, and hashes the 65 bytes. A payment of credits to a
 * page of 62 characters has such a header. Nothing else may follow: a zero byte begins no field, so the 65 bytes are never read in two ways.
 */
export function inTransaction(raw: Uint8Array, one: (bytes: Uint8Array) => WireNode): WireNode {
  return one(raw.length === 65 && raw[64] === 0 && !readable(raw, one) ? raw.subarray(0, 64) : raw);
}
function readable(raw: Uint8Array, one: (bytes: Uint8Array) => WireNode): boolean {
  try { one(raw); return true; } catch (e) {
    if (e instanceof Malformed) return false;
    throw e;
  }
}

/** The accounts that the check reads, by their type number. */
export const ACCOUNTS: Readonly<Record<string, number>> = { AnchorLedger: 1, KeyPage: 9, DataAccount: 11, SystemLedger: 14 };
const MESSAGES: Readonly<Record<number, string>> = { 6: 'SignatureRequest', 7: 'CreditPayment' };
const KEYS = ['LegacyED25519Signature', 'ED25519Signature', 'RCD1Signature', 'BTCSignature', 'BTCLegacySignature', 'ETHSignature', 'RsaSha256Signature', 'EcdsaSha256Signature', 'TypedDataSignature'];
export const isKey = (n: WireNode): boolean => KEYS.includes(n.cls);
export const isMessage = (n: WireNode): boolean => Object.values(MESSAGES).includes(n.cls);
export const isVote = (n: WireNode): boolean => n.cls === 'AuthoritySignature';

/** What an entry of a signature chain is the hash of. The types 6 and 7 are messages there, as no executor takes a signature with these numbers. */
export function signed(raw: Uint8Array): WireNode {
  const message = raw[0] === 1 ? MESSAGES[raw[1]!] : undefined;
  if (message !== undefined) return object(message, raw);
  const n = union('Signature', raw);
  if (!isKey(n) && !isVote(n) && n.cls !== 'DelegatedSignature') throw new Malformed(`a ${n.cls} on a signature chain`);
  return n;
}

export const text = (n: WireNode, name: string): string => (n.fields.get(name) as string | undefined) ?? '';
export const texts = (n: WireNode, name: string): string[] => (n.fields.get(name) as string[] | undefined) ?? [];
export const count = (n: WireNode, name: string): bigint => (n.fields.get(name) as bigint | undefined) ?? 0n;
export const inner = (n: WireNode, name: string): WireNode => n.fields.get(name) as WireNode;
export const typeOf = (n: WireNode): number => Number(count(n, fieldsOf(n.cls)[0]!.name));

/** URLs are compared in lower case. */
export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
/** The hash in a transaction id, or null for no id. */
export const hashIn = (id: string): Hex | null => (TXID.test(id) ? '0x' + id.slice(6, 70) : null);
export const isPlainUrl = (u: string): boolean => PLAIN_URL.test(u);

export const pair = (a: Hex, b: Hex): Hex => sha256(concat(unhex(a), unhex(b)));
/** The place of an account in the state tree (SB B-7.1), for a plain URL. */
export const keyOf = (url: string): Hex =>
  pair(sha256(concat(new Uint8Array(32), ascii('Account'))), sha256(ascii(url.toLowerCase().slice('acc://'.length))));
