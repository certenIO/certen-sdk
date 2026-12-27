import { describe, expect, it } from 'vitest';
import { hex, keccak } from '../src/zk/bytes.js';
import { State } from '../src/zk/target/block.js';
import { MissingNode, Nodes } from '../src/zk/target/trie.js';
import { rlpOf, Trie } from './helpers/zkev-trie.js';

/** A file may hold large nodes and ask for 1,024 slots. The work must grow with the sum of the two, not with their product: a walk that reads the node again takes minutes here. */
const MB = 1 << 20;
const keys = Array.from({ length: 1024 }, (_, i) => keccak(Uint8Array.of(i >> 8, i & 255)));
const walkAll = (raw: Uint8Array): { answers: Set<unknown>; ms: number } => {
  const n = new Nodes([hex(raw)], 'here');
  const root = keccak(raw);
  const start = performance.now();
  const answers = new Set(keys.map((k) => { const v = n.tryWalk(() => n.get(root, Uint8Array.from(Buffer.from(k.slice(2), 'hex')))); return v === null ? null : v.length; }));
  return { answers, ms: performance.now() - start };
};

describe('1,024 walks over one node of 2 MB', () => {
  it('with many lists in it', () => {
    const wide = Array.from({ length: 500 }, () => Array.from({ length: 600 }, () => [new Uint8Array(1), new Uint8Array(1)]));
    const { answers, ms } = walkAll(rlpOf([...Array.from({ length: 16 }, () => new Uint8Array()), wide] as never));
    expect([...answers]).toEqual([null]);
    expect(ms).toBeLessThan(10_000);
  });
  it.each([['a leaf', 0x20], ['an extension', 0x00]])('with a path of 2 MB: %s', (_, first) => {
    const p = new Uint8Array(2 * MB);
    p[0] = first;
    const { answers, ms } = walkAll(rlpOf([p, Uint8Array.of(1)]));
    expect([...answers]).toEqual([null]);
    expect(ms).toBeLessThan(10_000);
  });
});

it('1,024 slots of an account with a value of 2 MB', () => {
  const address = `0x${'a1'.repeat(20)}` as const;
  const at = Buffer.from(keccak(Uint8Array.from(Buffer.from(address.slice(2), 'hex'))).slice(2), 'hex');
  const wide = Array.from({ length: 500 }, () => Array.from({ length: 600 }, () => [new Uint8Array(1), new Uint8Array(1)]));
  const none = Uint8Array.from(Buffer.from(keccak(Uint8Array.of(0x80)).slice(2), 'hex'));
  const leaf = rlpOf([Uint8Array.from([0x20, ...at]), rlpOf([wide, new Uint8Array(), none, none] as never)]);
  const nodes = new Nodes([hex(leaf)], 'here');
  const s = new State(keccak(leaf), nodes);
  const start = performance.now();
  for (const k of keys) expect(s.slot(address, k)).toBe(`0x${'0'.repeat(64)}`);
  expect(performance.now() - start).toBeLessThan(10_000);
  expect(nodes.allUsed).toBe(true);
});

describe('what a walk says is as before', () => {
  const t = new Trie([['0x01', Uint8Array.of(7)], ['0x02', Uint8Array.of(8)], ['0x03', Uint8Array.of(9)]]);
  const all = [...(t as unknown as { nodes: Map<string, Uint8Array> }).nodes.values()].map(hex).sort((a, b) => (keccak(Uint8Array.from(Buffer.from(a.slice(2), 'hex'))) < keccak(Uint8Array.from(Buffer.from(b.slice(2), 'hex'))) ? -1 : 1));
  const at = (k: number): Uint8Array => Uint8Array.from(Buffer.from(keccak(Uint8Array.of(k)).slice(2), 'hex'));
  it('a value, twice; none; and every node used', () => {
    const n = new Nodes(all, 'here');
    for (let i = 0; i < 2; i++) expect([1, 2, 3, 4].map((k) => n.get(t.root, at(k))?.[0] ?? null)).toEqual([7, 8, 9, null]);
    expect(n.allUsed).toBe(true);
  });
  it('a walk that ends at a missing node uses none, and takes no use away from an earlier one', () => {
    const only = all.filter((x) => keccak(Uint8Array.from(Buffer.from(x.slice(2), 'hex'))) === t.root);
    const n = new Nodes(only, 'here');
    expect(() => n.get(`0x${'11'.repeat(32)}`, at(1))).toThrow(MissingNode);
    expect(n.allUsed).toBe(false);
    if (all.length > 1) {
      expect(n.tryWalk(() => n.get(t.root, at(1)))).toBeNull();
      expect(n.allUsed).toBe(false);
    }
  });
  it('a path with a wrong flag is no node', () => {
    for (const p of [new Uint8Array(), Uint8Array.of(0x40), Uint8Array.of(0x21), Uint8Array.of(0x01)]) {
      const raw = rlpOf([p, Uint8Array.of(1)]);
      expect(() => new Nodes([hex(raw)], 'here').get(keccak(raw), at(1))).toThrow('the path of a node');
    }
  });
});
