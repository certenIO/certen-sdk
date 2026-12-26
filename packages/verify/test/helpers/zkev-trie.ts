// Merkle-Patricia tries for tests: accounts and storage slots under a state root that the test makes itself, and the nodes that show one of them.
import { hex, join, keccak, unhex, type Hex } from '../../src/zk/bytes.js';

type Item = Uint8Array | Item[];
const cat = (...b: Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(b));
const shortest = (n: number): Uint8Array => (n === 0 ? new Uint8Array() : unhex(`0x${n.toString(16).padStart(n < 256 ? 2 : n < 65536 ? 4 : 6, '0')}`));
export function rlpOf(v: Item): Uint8Array {
  const body = Array.isArray(v) ? cat(...v.map(rlpOf)) : v;
  const base = Array.isArray(v) ? 0xc0 : 0x80;
  if (!Array.isArray(v) && v.length === 1 && v[0]! < 0x80) return v;
  if (body.length < 56) return cat(Uint8Array.of(base + body.length), body);
  const n = shortest(body.length);
  return cat(Uint8Array.of(base + 55 + n.length), n, body);
}
const none = new Uint8Array();
const path = (n: readonly number[], leaf: boolean): Uint8Array => {
  const all = n.length % 2 === 1 ? [leaf ? 3 : 1, ...n] : [leaf ? 2 : 0, 0, ...n];
  return Uint8Array.from({ length: all.length / 2 }, (_, i) => all[2 * i]! * 16 + all[2 * i + 1]!);
};
const nibbles = (h: Hex): number[] => Array.from(h.slice(2), (c) => parseInt(c, 16));
type Leaf = [key: number[], value: Uint8Array];

/** A trie over hashed keys: its root, and the nodes on the way to a key, whether it is there or not. */
export class Trie {
  readonly root: Hex;
  private readonly nodes = new Map<Hex, Uint8Array>();
  constructor(entries: readonly [key: Hex, value: Uint8Array][]) {
    const raw = entries.length === 0 ? Uint8Array.of(0x80) : rlpOf(this.make(entries.map(([k, v]): Leaf => [nibbles(keccak(unhex(k))), v])));
    this.root = keccak(raw);
    if (entries.length > 0) this.nodes.set(this.root, raw);
  }
  private make(l: Leaf[]): Item {
    if (l.length === 1) return [path(l[0]![0], true), l[0]![1]];
    let same = 0;
    while (l.every(([k]) => k[same] === l[0]![0][same])) same++;
    if (same > 0) return [path(l[0]![0].slice(0, same), false), this.ref(l.map(([k, v]) => [k.slice(same), v]))];
    return [...Array.from({ length: 16 }, (_, i): Item => {
      const here = l.filter(([k]) => k[0] === i);
      return here.length === 0 ? none : this.ref(here.map(([k, v]) => [k.slice(1), v]));
    }), none];
  }
  private ref(l: Leaf[]): Item {
    const item = this.make(l);
    const raw = rlpOf(item);
    if (raw.length < 32) return item;
    this.nodes.set(keccak(raw), raw);
    return unhex(keccak(raw));
  }
  /** Every node, by its hash. A test takes those that it needs. */
  get all(): ReadonlyMap<Hex, Uint8Array> { return this.nodes; }
}
const trim = (v: Hex): Uint8Array => unhex(`0x${v.slice(2).replace(/^(?:00)+/, '')}`);
export const storageOf = (slots: Record<Hex, Hex>): Trie => new Trie(Object.entries(slots).map(([k, v]) => [k, rlpOf(trim(v))]));
export const accountOf = (storage: Hex): Uint8Array => rlpOf([Uint8Array.of(1), none, unhex(storage), unhex(keccak(none))]);
/** The same header with another state root. */
export function withState(header: Hex, was: Hex, root: Hex): Hex {
  const at = header.indexOf(was.slice(2));
  if (at < 0 || header.indexOf(was.slice(2), at + 1) >= 0) throw new Error('the state root does not stand there once');
  return join(`0x${header.slice(2, at)}`, root, `0x${header.slice(at + 64)}`);
}
/** Nodes as a file holds them. */
export const nodeSet = (l: readonly Uint8Array[]): Hex[] => [...new Map(l.map((x) => [keccak(x), x]))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, x]) => hex(x));
