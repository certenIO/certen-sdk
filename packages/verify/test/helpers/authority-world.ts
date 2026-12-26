// Builds `authority` additions (ZKEV1 9.6) from accounts and their chains, by its own arithmetic: the second opinion on the builder of the outcome worker.
// Nothing here comes from src but the EIP-712 digest. No test library: tools can use it too.
import { constants, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, privateEncrypt, sign as nodeSign, type KeyObject } from 'node:crypto';
import { p256 } from '@noble/curves/nist.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3';
import { core } from 'accumulate-sdk-opendlt';
import { encode } from 'accumulate-sdk-opendlt/encoding';
import { eip712Hash } from '../../src/sigtypes/eip712.js';
import { decodeSignature, decodeTransaction } from '../../src/sigtypes/verify.js';

export const sha = (...b: Uint8Array[]): Buffer => b.reduce((h, x) => h.update(x), createHash('sha256')).digest();
export const hx = (b: Uint8Array): string => '0x' + Buffer.from(b).toString('hex');
export const un = (h: string): Buffer => Buffer.from(h.replace(/^0x/, ''), 'hex');
const Z32 = Buffer.alloc(32);

export const uv = (n: bigint | number): Buffer => {
  const out: number[] = [];
  let x = BigInt(n);
  for (; x >= 128n; x >>= 7n) out.push(Number(x & 127n) | 128);
  return Buffer.from([...out, Number(x)]);
};
const lv = (b: Uint8Array): Buffer => Buffer.concat([uv(b.length), b]);
const field = (n: number, v: Uint8Array): Buffer => Buffer.concat([uv(n), v]);

// ---- objects, from the JSON that a node gives

type Json = any;
export const accountBytes = (j: Json): Buffer => Buffer.from(encode(core.Account.fromObject(j) as never));
export const signatureBytes = (j: Json): Buffer => Buffer.from(encode(core.Signature.fromObject(j) as never));
export function messageBytes(m: Json): Buffer {
  if (m.type === 'signature') return signatureBytes(m.signature);
  const text = (n: number, s: string | undefined): Buffer => (s ? field(n, lv(Buffer.from(s))) : Buffer.alloc(0));
  if (m.type === 'signatureRequest') return Buffer.concat([field(1, uv(6)), text(2, m.authority), text(3, m.txID), text(4, m.cause)]);
  return Buffer.concat([field(1, uv(7)), m.paid ? field(2, uv(m.paid)) : Buffer.alloc(0), text(3, m.payer), m.initiator ? field(4, uv(1)) : Buffer.alloc(0), text(5, m.txID), text(6, m.cause)]);
}
export function transactionParts(t: Json): { header: Buffer; body: Buffer } {
  return { header: Buffer.from(encode(new core.TransactionHeader(t.header) as never)), body: Buffer.from(encode(core.TransactionBody.fromObject(t.body) as never)) };
}
/** The binary transaction of a write, as a core has it. */
export const transactionBytes = (t: Json): Buffer => { const p = transactionParts(t); return Buffer.concat([field(1, lv(p.header)), field(2, lv(p.body))]); };

// ---- trees

export type Entry = { hash: Uint8Array } | { data: Uint8Array } | { header: Uint8Array; body: Uint8Array; signature?: Uint8Array | null };
export const entryHash = (e: Entry): Buffer => ('hash' in e ? Buffer.from(e.hash) : 'data' in e ? sha(e.data) : sha(sha(e.header), sha(e.body)));
/** Accumulate's root of a list, by its definition: the largest full tree is on the left. */
export function root(l: readonly Uint8Array[]): Buffer {
  if (l.length === 0) return Z32;
  if (l.length === 1) return Buffer.from(l[0]!);
  let n = 1;
  while (n * 2 < l.length) n *= 2;
  return sha(root(l.slice(0, n)), root(l.slice(n)));
}
/** The nodes of a chain: what `open` wants by itself, the rest in the largest subtrees that fit. */
export function nodes(l: readonly Entry[], open: (i: number) => boolean): Json[] {
  const out: Json[] = [];
  for (let at = 0; at < l.length; ) {
    const e = l[at]!;
    if (open(at)) {
      out.push('hash' in e ? { hash: hx(e.hash), height: 0 } : 'data' in e ? { data: hx(e.data) } : { body: hx(e.body), header: hx(e.header), signature: e.signature ? hx(e.signature) : null });
      at++;
      continue;
    }
    let h = 0;
    const fits = (k: number): boolean => at % 2 ** k === 0 && at + 2 ** k <= l.length && Array.from({ length: 2 ** k }, (_, i) => at + i).every((i) => !open(i));
    while (fits(h + 1)) h++;
    out.push({ hash: hx(root(l.slice(at, at + 2 ** h).map(entryHash))), height: h });
    at += 2 ** h;
  }
  return out;
}
export const indexEntry = (source: number | bigint, block: number | bigint, anchor = 7, more: Uint8Array = Buffer.alloc(0)): Buffer => {
  const b = Buffer.concat([source ? field(1, uv(source)) : Buffer.alloc(0), anchor ? field(2, uv(anchor)) : Buffer.alloc(0), field(3, uv(block)), more, Buffer.from([0x20])]);
  return Buffer.concat([b, Buffer.alloc(32 - b.length)]);
};

export interface World { url: string; state: Uint8Array; chains: Record<string, Entry[]>; open?: Record<string, (i: number) => boolean>; e1?: Uint8Array; e3?: Uint8Array; root?: number }
export const keyOf = (url: string): Buffer => sha(sha(Z32, Buffer.from('Account')), sha(Buffer.from(url.toLowerCase().slice(6))));
const bit = (k: Uint8Array, h: number): boolean => (k[h >> 3]! & (128 >> (h & 7))) !== 0;
type Leaf = { key: Buffer; value: Buffer; path: Json[] };
/** The state tree over these leaves. It leaves the path of each in it, from below. */
function tree(l: Leaf[], tagged = false, h = 0): Buffer {
  if (l.length === 1) return tagged ? sha(Buffer.from([0xfe]), l[0]!.key, l[0]!.value) : l[0]!.value;
  const [left, right] = [l.filter((x) => bit(x.key, h)), l.filter((x) => !bit(x.key, h))];
  if (left.length === 0 || right.length === 0) return tree(l, tagged, h + 1);
  const [a, b] = [tree(left, tagged, h + 1), tree(right, tagged, h + 1)];
  for (const x of left) x.path.push({ hash: hx(b), right: true });
  for (const x of right) x.path.push({ hash: hx(a), right: false });
  return tagged ? sha(Buffer.from([0xff]), a, b) : sha(a, b);
}
export const valueOf = (a: World): Buffer =>
  sha(sha(sha(a.state), a.e1 ?? Z32), sha(root(Object.values(a.chains).map((c) => root(c.map(entryHash)))), a.e3 ?? Z32));
export const accountOf = (a: World, path: Json[]): Json => ({
  chains: Object.entries(a.chains).map(([name, c]) => ({ name, nodes: nodes(c, a.open?.[name] ?? (() => true)) })), e1: hx(a.e1 ?? Z32), e3: hx(a.e3 ?? Z32), path, root: a.root ?? 0, state: hx(a.state),
});
/** One state root over the accounts, among some of strangers. tagged: the tree of KourouPatch2. */
export function stateOf(accounts: readonly World[], tagged = false): { root: Buffer; accounts: Json[] } {
  const leaves = accounts.map((a): Leaf => ({ key: keyOf(a.url), value: valueOf(a), path: [] }));
  const strangers = ['a', 'b', 'c', 'd', 'e'].map((x): Leaf => ({ key: sha(Buffer.from(x)), value: sha(Buffer.from(x + x)), path: [] }));
  const r = tree([...leaves, ...strangers], tagged);
  const order = accounts.map((a, i) => ({ u: a.url.toLowerCase(), j: accountOf(a, leaves[i]!.path) })).sort((x, y) => (x.u < y.u ? -1 : 1));
  return { root: r, accounts: order.map((x) => x.j) };
}

/** A header with this state root, as a light client would have proven it. */
export function headerOf(appHash: Uint8Array): { aunts: string[]; hash: string } {
  const aunts = ['11', '8-9', '12-13', '0-7'].map((x) => sha(Buffer.from(x)));
  const one = Buffer.from([1]);
  const leaf = sha(Buffer.from([0, 10, 32]), appHash);
  const hash = sha(one, aunts[3]!, sha(one, sha(one, aunts[1]!, sha(one, leaf, aunts[0]!)), aunts[2]!));
  return { aunts: aunts.map(hx), hash: hx(hash) };
}
export const word = (n: bigint | number | string): string => (typeof n === 'string' ? n.slice(2) : BigInt(n).toString(16)).padStart(64, '0');

// ---- keys. They sign for tests only, and each is made from its name.

export type KeyType = 'ed25519' | 'legacyED25519' | 'rcd1' | 'btc' | 'btcLegacy' | 'eth' | 'rsaSha256' | 'ecdsaSha256' | 'typedData';
export const KEY_TYPES: readonly KeyType[] = ['ed25519', 'legacyED25519', 'rcd1', 'btc', 'btcLegacy', 'eth', 'rsaSha256', 'ecdsaSha256', 'typedData'];
export interface Key { type: KeyType; publicKey: Buffer; /** as a page has it */ hash: Buffer; sign: (digest: Uint8Array) => Buffer }
const kept = new Map<string, Key>();
export function key(type: KeyType, name: string): Key {
  const id = `${type} ${name}`;
  return kept.get(id) ?? kept.set(id, make(type, sha(Buffer.from(name)))).get(id)!;
}
const ripemd = (b: Uint8Array): Buffer => createHash('ripemd160').update(b).digest();
function make(type: KeyType, seed: Buffer): Key {
  if (type === 'ed25519' || type === 'legacyED25519' || type === 'rcd1') {
    const secret = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
    const publicKey = createPublicKey(secret).export({ format: 'der', type: 'spki' }).subarray(-32);
    return { type, publicKey, hash: type === 'rcd1' ? sha(sha(Buffer.from([1]), publicKey)) : sha(publicKey), sign: (d) => nodeSign(null, d, secret) };
  }
  if (type === 'rsaSha256' || type === 'ecdsaSha256') {
    const rsa = type === 'rsaSha256';
    const pair = (rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' })) as { publicKey: KeyObject; privateKey: KeyObject };
    const publicKey = pair.publicKey.export(rsa ? { format: 'der', type: 'pkcs1' } : { format: 'der', type: 'spki' });
    // the digest is signed as it is: node hashes what it is given, so it is given to the raw operation
    return { type, publicKey, hash: sha(publicKey), sign: (d) => (rsa ? rsaRaw(pair.privateKey, d) : ecRaw(pair.privateKey, d)) };
  }
  const short = type === 'btc';
  const publicKey = Buffer.from(secp256k1.getPublicKey(seed, short));
  const ether = type === 'eth' || type === 'typedData';
  return {
    type, publicKey, hash: ether ? Buffer.from(keccak_256(publicKey.subarray(1))).subarray(12) : ripemd(sha(publicKey)),
    sign: (d) => { const raw = Buffer.from(secp256k1.sign(d, seed, { prehash: false, lowS: true }).toCompactRawBytes()); return ether ? raw : der(raw); },
  };
}
const der = (raw: Buffer): Buffer => {
  const int = (b: Buffer): Buffer => { let i = 0; while (i < 31 && b[i] === 0) i++; const v = b[i]! >= 128 ? Buffer.concat([Buffer.from([0]), b.subarray(i)]) : b.subarray(i); return Buffer.concat([Buffer.from([2, v.length]), v]); };
  const body = Buffer.concat([int(raw.subarray(0, 32)), int(raw.subarray(32))]);
  return Buffer.concat([Buffer.from([0x30, body.length]), body]);
};
function rsaRaw(k: KeyObject, digest: Uint8Array): Buffer {
  // PKCS#1 v1.5 over a digest that is there already
  return privateEncrypt({ key: k, padding: constants.RSA_PKCS1_PADDING }, Buffer.concat([Buffer.from('3031300d060960864801650304020105000420', 'hex'), digest]));
}
function ecRaw(k: KeyObject, digest: Uint8Array): Buffer {
  const d = Buffer.from((k.export({ format: 'jwk' }) as { d: string }).d, 'base64url');
  return der(Buffer.from(p256.sign(digest, Buffer.concat([Buffer.alloc(32 - d.length), d]), { prehash: false }).toCompactRawBytes()));
}

export interface Signs { key: Key; signer: string; version: number; vote?: string; timestamp?: number; /** the pages that it is delegated through, nearest first */ way?: string[]; /** over the initiator's Merkle hash, which leaves the vote out */ merkle?: boolean }
/** A key's signature over a transaction. transaction: its bytes, which only typedData signs. */
export function signature(s: Signs, txHash: Uint8Array, transaction?: Uint8Array): Json {
  const { key: k, signer, version, vote, timestamp = 1_700_000_000_000, way = [] } = s;
  const wrap = (x: Json): Json => way.reduce((i, delegator) => ({ type: 'delegated', signature: i, delegator }), x);
  const bare: Json = { type: k.type === 'btcLegacy' ? 'btclegacy' : k.type, publicKey: k.publicKey.toString('hex'), signer, signerVersion: version, timestamp, ...(vote && { vote }), ...(k.type === 'typedData' && { chainID: String(281n | (BigInt('0x' + sha(Buffer.from('devnet')).subarray(-2).toString('hex')) << 16n)) }) };
  const outer = signatureBytes(wrap(bare));
  let first = sha(outer);
  if (s.merkle) first = root([sha(k.publicKey), sha(Buffer.from(signer)), sha(uv(version)), sha(uv(timestamp)), ...way.map((w) => sha(Buffer.from(w)))]);
  const digest = k.type === 'typedData' ? eip712Hash(decodeTransaction(transaction!), decodeSignature(outer)!) : k.type === 'legacyED25519' ? sha(first, uv(timestamp), txHash) : sha(first, txHash);
  return wrap({ ...bare, signature: k.sign(digest).toString('hex'), transactionHash: Buffer.from(txHash).toString('hex') });
}
