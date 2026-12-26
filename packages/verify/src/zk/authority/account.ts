/** Accounts with all their chains, under a state root (ZKEV1 9.6: Chain, Account, Closing). */
import { concat, sha256, unhex, ZERO, type Hex } from '../bytes.js';
import type { AuthorityAccount, AuthorityNode } from '../format.js';
import { Malformed, need, Refusal } from '../refusal.js';
import { ACCOUNTS, count, inTransaction, isPlainUrl, keyOf, object, pair, signed, text, texts, typeOf, union, type WireNode } from './wire.js';

/** Something that the file does not show. It says nothing against the file. */
export class Unshown extends Error {
  constructor(readonly reason: string, readonly detail: string) {
    super(`${reason}: ${detail}`);
  }
}
export function shown(ok: boolean, reason: string, detail: string): asserts ok {
  if (!ok) throw new Unshown(reason, detail);
}

const as = <T>(reason: string, where: string, f: () => T): T => {
  try {
    return f();
  } catch (e) {
    throw e instanceof Malformed ? new Refusal(reason, `${where}: ${e.message}`) : e;
  }
};

/** An entry whose hash is known, and what it is the hash of, when the file has that. */
export interface Entry { hash: Hex; signed?: WireNode; transaction?: WireNode; /** the signature that began the transaction */ began?: WireNode }
export interface IndexEntry { at: bigint; source: bigint; block: bigint }

/** Accumulate's accumulator, fed with whole subtrees. */
class Tree {
  count = 0n;
  readonly slots = new Map<number, Hex>();
  add(value: Hex, height: number): boolean {
    const size = 1n << BigInt(height);
    if (this.count % size !== 0n) return false;
    let k = height;
    for (let left = this.slots.get(k); left !== undefined; left = this.slots.get(++k)) {
      value = pair(left, value);
      this.slots.delete(k);
    }
    this.slots.set(k, value);
    this.count += size;
    return true;
  }
  get anchor(): Hex {
    return [...this.slots].sort(([a], [b]) => a - b).reduce<Hex | null>((a, [, x]) => (a === null ? x : pair(x, a)), null) ?? ZERO;
  }
}

/** The narrow reading of an entry of an index chain (SB B-5.32), or for the root index of a ledger: with a time, without an anchor, and from KourouPatch1 on with the executor's version. */
export function indexEntry(h: Hex, root: boolean): { source: bigint; block: bigint } | null {
  const b = unhex(h);
  const f = new Map<number, bigint>();
  let i = 0;
  let last = 0;
  while (b[i] !== 0x20) {
    const n = b[i++]!;
    if (n <= last || !(root ? [1, 3, 4, 6] : [1, 2, 3]).includes(n)) return null;
    last = n;
    let v = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const c = b[i++];
      if (c === undefined || shift > 63n) return null;
      v |= BigInt(c & 127) << shift;
      if (c < 128) {
        if (c === 0 || v >= 1n << 64n) return null; // zero is not written, and no number has zeros at its end
        break;
      }
    }
    f.set(n, v);
    if (i > (n === 6 ? 20 : 18)) return null;
  }
  if (!f.has(3) || f.has(4) !== root || b.subarray(i + 1).some((x) => x !== 0)) return null;
  return { source: f.get(1) ?? 0n, block: f.get(3)! };
}

export class Chain {
  readonly entries = new Map<bigint, Entry>();
  /** what is opened of an index chain */
  readonly index: IndexEntry[] = [];
  readonly count: bigint;
  readonly anchor: Hex;
  constructor(readonly name: string, nodes: readonly AuthorityNode[], readonly url: string, users: boolean) {
    const where = `${name} of ${url}`;
    const tree = new Tree();
    const isIndex = name.endsWith('-index');
    for (const n of nodes) {
      const e = as('authority_chain', `entry ${tree.count} of ${where}`, () => Chain.open(n, name, users));
      const at = tree.count;
      const height = 'height' in n ? n.height : 0;
      need(tree.add(e.hash, height), 'authority_chain', `a subtree of height ${height} at entry ${at} of ${where}`);
      if (height > 0) continue;
      this.entries.set(at, e);
      if (!isIndex) continue;
      const x = indexEntry(e.hash, name === 'root-index');
      need(x !== null, 'authority_chain', `entry ${at} of ${where} is no index entry`);
      const before = this.index.at(-1);
      need(before === undefined || (x.source > before.source && x.block > before.block), 'authority_chain', `entry ${at} of ${where} does not rise`);
      this.index.push({ at, ...x });
    }
    this.count = tree.count;
    this.anchor = tree.anchor;
  }

  private static open(n: AuthorityNode, chain: string, users: boolean): Entry {
    if ('hash' in n) return { hash: n.hash };
    const parts = ('data' in n ? [n.data] : [n.header, n.body]).map(unhex);
    // A transaction that a person signed may have a header of 64 bytes: a page of 29 characters is enough. The closing fixes the length of the chain, so its place too.
    // What stands on a signature chain is never padded, and nothing real there has 64 bytes: it holds a transaction id (over 70), or a key and a signature (over 96).
    if ('data' in n && parts[0]!.length === 64) throw new Malformed('64 bytes, as an inner node has');
    if (!users || chain !== ('data' in n ? 'signature' : 'main')) throw new Malformed('content that this chain does not have');
    if ('data' in n) return { hash: sha256(parts[0]!), signed: signed(parts[0]!) };
    const body = inTransaction(parts[1]!, (b) => union('TransactionBody', b));
    if (typeOf(body) === 5) throw new Malformed('a WriteData, which hashes otherwise');
    if (n.signature !== null && body.cls !== 'UpdateKey') throw new Malformed('a signature that nothing asks for');
    const transaction: WireNode = { cls: 'Transaction', fields: new Map([['header', inTransaction(parts[0]!, (b) => object('TransactionHeader', b))], ['body', body]]), extra: new Uint8Array(), empty: false };
    return { hash: pair(sha256(parts[0]!), sha256(parts[1]!)), transaction, ...(n.signature !== null && { began: union('Signature', unhex(n.signature)) }) };
  }

  /** Whether every entry is there by itself. */
  get whole(): boolean {
    return BigInt(this.entries.size) === this.count;
  }
  /** The closing: X-index begins with its first entry and ends with the one of the last entry of X. */
  close(index: Chain): void {
    const last = index.index.at(-1);
    need(last !== undefined && index.index[0]!.at === 0n && last.at === index.count - 1n && last.source === this.count - 1n, 'authority_chain', `${index.name} of ${this.url} does not close ${this.name}`);
  }
  /** The block of entry i of X, from X-index (this). */
  blockOf(i: bigint): bigint {
    const k = this.index.findIndex((x) => x.source >= i);
    const x = this.index[k];
    shown(x !== undefined && (x.at === 0n || this.index[k - 1]?.at === x.at - 1n), 'authority_bytes_missing', `the block of entry ${i}: ${this.name} of ${this.url}`);
    return x.block;
  }
}

const ANCHOR = ['-bpt', '-bpt-index', '-root', '-root-index'];
const USER = ['main', 'main-index', 'signature', 'signature-index'];
const SCRATCH = ['main', 'main-index', 'scratch', 'scratch-index', 'signature', 'signature-index'];

/** Whether an account of this kind has these chains. Their names are not under the root, so the list is a rule. */
export function known(state: WireNode, url: string, names: readonly string[]): boolean {
  const is = (l: readonly string[]): boolean => l.join() === names.join();
  if (state.cls === 'SystemLedger') {
    // KourouPatch1 adds the hash of every block, and the outcomes from the first transaction on
    const [bpt, end] = [['bpt', 'bpt-index', 'main'], ['root', 'root-index']];
    const blocks = ['block-hash', 'block-hash-index', ...bpt];
    return is([...bpt, ...end]) || is([...blocks, ...end]) || is([...blocks, 'outcome', 'outcome-index', ...end]);
  }
  if (state.cls !== 'AnchorLedger') return is(USER) || is(SCRATCH);
  const block = partitionsOf(state).map((x) => /^acc:\/\/bvn-([a-z0-9]+)\.acme$/.exec(x)?.[1]).filter((x) => x !== undefined);
  const parts = url === 'acc://dn.acme/anchors' ? [...new Set([...block, 'directory'])].sort() : ['directory'];
  return is([...parts.flatMap((x) => ANCHOR.map((e) => `anchor(${x})${e}`)), 'anchor-sequence', 'anchor-sequence-index', 'main', 'main-index', 'major-block', 'signature', 'signature-index']);
}
/** The partitions that an anchors account knows, in lower case. */
const partitionsOf = (state: WireNode): string[] => ((state.fields.get('sequence') as WireNode[] | undefined) ?? []).map((x) => text(x, 'url').toLowerCase());

/**
 * Whether the way leads from an account's value to this root. From KourouPatch2 on the state tree hashes a tag first: a leaf is sha256(0xFE, key, value), a branch
 * sha256(0xFF, left, right). The way has the branches only, in both. Which of the two trees it is needs no statement about when the patch came: a node of the
 * tagged tree has 65 bytes and one of the other 64, so a root that one of them reaches is reached by the other only with a collision of SHA-256.
 */
export function underRoot(value: Hex, key: Hex, path: readonly { hash: Hex; right: boolean }[], root: Hex): boolean {
  const up = (from: Hex, tag: Uint8Array): Hex => path.reduce((v, s) => sha256(concat(tag, unhex(s.right ? v : s.hash), unhex(s.right ? s.hash : v))), from);
  return up(sha256(concat(new Uint8Array([0xfe]), unhex(key), unhex(value))), new Uint8Array([0xff])) === root || up(value, new Uint8Array()) === root;
}

export interface Account { /** as the state writes it */ url: string; key: string; root: number; state: WireNode; chains: ReadonlyMap<string, Chain> }

/** One account under the root that it names. before: the key of the one before it under the same root. */
export function openAccount(a: AuthorityAccount, root: Hex, before: string | null): Account {
  const state = as('authority_state', 'an account', () => union('Account', unhex(a.state)));
  const url = text(state, 'url');
  need(ACCOUNTS[state.cls] !== undefined && isPlainUrl(url), 'authority_state', `a ${state.cls}`);
  const key = url.toLowerCase();
  need(before === null || key > before, 'authority_form', `${url} is not in order, or there twice`);
  const users = state.cls === 'DataAccount' || state.cls === 'KeyPage';
  shown(known(state, key, a.chains.map((c) => c.name)), 'authority_chains_unknown', `the chains of ${url}`);
  const has = (name: string): boolean => a.chains.some((c) => c.name === name && c.nodes.length > 0);
  for (const { name } of a.chains) {
    const other = name.endsWith('-index') ? name.slice(0, -6) : `${name}-index`;
    const mayBeEmpty = users && /^(?:scratch|signature)/.test(name) && !has(other);
    shown(has(name) || mayBeEmpty, 'authority_chains_unknown', `${name} of ${url} is empty`);
  }
  const chains = new Map(a.chains.map((c) => [c.name, new Chain(c.name, c.nodes, url, users)]));
  for (const [name, c] of chains) {
    const index = chains.get(`${name}-index`);
    if (index !== undefined && c.count > 0n) c.close(index);
  }
  const all = new Tree();
  for (const c of chains.values()) all.add(c.anchor, 0);
  const value = pair(pair(sha256(unhex(a.state)), a.e1), pair(all.anchor, a.e3));
  const bits = unhex(keyOf(key));
  let h = -1;
  for (const { right } of [...a.path].reverse()) {
    do h++;
    while (h < 255 && ((bits[h >> 3]! & (0x80 >> (h & 7))) !== 0) !== right);
    need(h < 255, 'authority_state', `the directions do not fit ${url}`);
  }
  need(underRoot(value, keyOf(key), a.path, root), 'authority_state', `${url} is not under its root`);
  return { url, key, root: a.root, state, chains };
}

/** The height that a ledger was at. */
export const ledgerIndex = (a: Account): bigint => count(a.state, 'index');
