/** RLP items and Merkle-Patricia walks (ZKEV1 2.2 and annex A.1). The RLP rules are those of src/s6/rlp.ts. */
import { RlpError, split } from '../../s6/rlp.js';
import { big, hex, keccak, unhex, type Hex } from '../bytes.js';
import { form, Malformed, need } from '../refusal.js';

export type Rlp = Uint8Array | Rlp[];
/** How deep lists may be. */
export const MAX_NEST = 64;

function read(b: Uint8Array, deep: number): { item: Rlp; rest: Uint8Array } {
  const it = split(b);
  if (it.kind !== 'list') return { item: it.content, rest: it.rest };
  form(deep < MAX_NEST, 'lists too deep');
  const item: Rlp[] = [];
  for (let left = it.content; left.length > 0;) {
    const x = read(left, deep + 1);
    item.push(x.item);
    left = x.rest;
  }
  return { item, rest: it.rest };
}
/** One item, and nothing after it. */
export function rlp(b: Uint8Array): Rlp {
  try {
    const { item, rest } = read(b, 0);
    form(rest.length === 0, 'bytes after the item');
    return item;
  } catch (e) {
    if (e instanceof RlpError) throw new Malformed(e.message);
    throw e;
  }
}
export function items(v: Rlp | undefined): Rlp[] {
  form(Array.isArray(v), 'not a list');
  return v;
}
export const rlpList = (b: Uint8Array): Rlp[] => items(rlp(b));
export function str(v: Rlp | undefined, length?: number): Uint8Array {
  form(v instanceof Uint8Array && (length === undefined || v.length === length), 'not a string of the right length');
  return v;
}
/** An integer in its shortest form, of at most `size` bytes. */
export function uint(v: Rlp | undefined, size = 8): bigint {
  const b = str(v);
  form(b[0] !== 0 && b.length <= size, 'not an integer of this width in its shortest form');
  return big(b);
}

/** A node that the file does not hold. */
export class MissingNode extends Error {}

const NO_TRIE = keccak(Uint8Array.of(0x80));
const nibbles = (b: Uint8Array): number[] => Array.from(b).flatMap((c) => [c >> 4, c & 15]);

/** 2.2: a set of nodes, ascending by hash, none twice. Each has to be used in the end. */
export class Nodes {
  private readonly all = new Map<Hex, Uint8Array>();
  /** Each node is read once, whatever its size and however many keys lead through it: a file cannot make the work grow with their product. */
  private readonly once = new Map<Hex, Rlp[]>();
  private readonly used = new Set<Hex>();
  private fresh: Hex[] = [];
  constructor(nodes: readonly Hex[], where: string) {
    let last = '';
    for (const x of nodes) {
      const raw = unhex(x);
      const h = keccak(raw);
      need(h > last, 'format', `${where}: the nodes are not in ascending order, or one is there twice`);
      this.all.set(h, raw);
      last = h;
    }
  }
  get allUsed(): boolean {
    return this.used.size === this.all.size;
  }
  /** Runs f. When a node is missing, the nodes that f used do not count as used. */
  tryWalk<T>(f: () => T): T | null {
    this.fresh = [];
    try {
      return f();
    } catch (e) {
      if (!(e instanceof MissingNode)) throw e;
      for (const h of this.fresh) this.used.delete(h);
      return null;
    }
  }
  private load(h: Hex): Rlp[] {
    const raw = this.all.get(h);
    if (raw === undefined) throw new MissingNode(h);
    if (!this.used.has(h)) {
      this.used.add(h);
      this.fresh.push(h);
    }
    let node = this.once.get(h);
    if (node === undefined) this.once.set(h, (node = rlpList(raw)));
    return node;
  }
  /** The value at a key, or null when the trie proves that there is none. */
  get(root: Hex, key: Uint8Array): Uint8Array | null {
    if (root === NO_TRIE) return null;
    let left = nibbles(key);
    let node = this.load(root);
    for (;;) {
      form(node.length === 2 || node.length === 17, 'not a node of a trie');
      let next: Rlp;
      if (node.length === 17) {
        if (left.length === 0) {
          const v = str(node[16]);
          return v.length === 0 ? null : v;
        }
        next = node[left[0]!]!;
        left = left.slice(1);
      } else {
        const p = str(node[0]);
        const flag = p.length === 0 ? 4 : p[0]! >> 4;
        form(flag <= 3 && (flag % 2 === 1 || (p[0]! & 15) === 0), 'the path of a node');
        const skip = flag % 2 === 1 ? 1 : 2;
        const long = 2 * p.length - skip;
        const here = long <= left.length && nibbles(p).slice(skip).every((x, i) => x === left[i]); // a longer path is not even written out
        if (flag >= 2) {
          if (!here || long !== left.length) return null;
          const v = str(node[1]);
          form(v.length > 0, 'an empty leaf');
          return v;
        }
        form(long > 0, 'an empty extension');
        if (!here) return null;
        next = node[1]!;
        left = left.slice(long);
      }
      if (Array.isArray(next)) node = next;
      else if (next.length === 0) return null;
      else node = this.load(hex(str(next, 32)));
    }
  }
}
