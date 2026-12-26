// The `slots` addition (ZKEV1 9.8): a customer checks alone what a storage slot held after the block in which his payment ran. The payment is real; the state root
// of its block is replaced by one made here, so that the tests hold every node, and the caller vouches for the new block.
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { withStanding } from '../src/entries.js';
import { hex, keccak, sha256, unhex, word, ZERO, type Hex } from '../src/zk/bytes.js';
import { summaryOf, verifyZkevFile } from '../src/zk/index.js';
import { canonical } from '../src/zk/json.js';
import { checkReleaseList } from '../src/zk/release.js';
import { verifyZkev, type Options } from '../src/zk/run.js';
import { MAX_SLOTS, slotsMet, slotsNotShown } from '../src/zk/slots.js';
import { readHeader } from '../src/zk/target/block.js';
import { accountOf, nodeSet, rlpOf, storageOf, Trie, withState } from './helpers/zkev-trie.js';

const load = (p: string): any => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const list = checkReleaseList(load('../spec/release-list.json'));

const address = (n: number): Hex => `0x${n.toString(16).padStart(40, '0')}`;
const [A, B, GONE, EMPTY] = [address(0xa1), address(0xb2), address(0xc3), address(0xd4)] as const;
const [ONE, TWO, NEVER] = [word(1), word(2), word(77)] as const;
const [VALUE, OTHER] = [word(0xbeef), `0x${'9'.repeat(64)}`] as const;
const filler = (n: number): Record<Hex, Hex> => Object.fromEntries(Array.from({ length: n }, (_, i) => [word(1000 + i), word(i + 1)]));
const inA = storageOf({ [ONE]: VALUE, [TWO]: OTHER, ...filler(30) });
const inB = storageOf({ [ONE]: word(5), ...filler(9) });
const nobody = Array.from({ length: 40 }, (_, i): [Hex, Uint8Array] => [address(0x1000 + i), accountOf(storageOf({}).root)]);
const accounts = (a = inA): Trie => new Trie([[A, accountOf(a.root)], [B, accountOf(inB.root)], [EMPTY, accountOf(storageOf({}).root)], ...nobody]);
const state = accounts();

/** The real leg, in a block of this state. */
const real = load('./fixtures/zk/bases/executed-7c69d584.json');
const block = (root: Hex): any => {
  const core = structuredClone(real);
  const header = withState(real.outcome.block, readHeader(real.outcome.block, 'x').state, root);
  core.outcome.block = header;
  core.outcome.event.header = header;
  return core;
};
const core = block(state.root);
const trusted = (c: any): Options['trustedBlocks'] => [c.outcome.block, c.authorization.event.header].map((h) => ({ chainId: '84532', hash: readHeader(h, 'x').hash }));

/** All nodes, less those that the walks to these slots do not use: what the worker writes. */
function nodesFor(want: readonly [Hex, readonly Hex[]][], from = state, storage: Record<Hex, Trie> = { [A]: inA, [B]: inB }): Hex[] {
  const used: Uint8Array[] = [];
  const walk = (t: Trie, key: Hex): void => {
    const path = Array.from(keccak(unhex(key)).slice(2));
    for (const [h, raw] of t.all) if (onTheWay(t, h, path)) used.push(raw);
  };
  for (const [a, slots] of want) {
    walk(from, a);
    const s = storage[a];
    if (s) for (const k of slots) walk(s, k);
  }
  return nodeSet(used);
}
/** Whether the walk by these nibbles reads the node with this hash: drop it, and see whether the walk still ends. */
function onTheWay(t: Trie, h: Hex, path: string[]): boolean {
  let at: Hex | null = t.root;
  let left = path;
  while (at !== null) {
    if (at === h) return true;
    const raw = t.all.get(at)!;
    const next = step(raw, left);
    if (next === null) return false;
    [at, left] = next;
  }
  return false;
}
/** One hashed step down, read by hand: these tries have branches, and leaves of more than 31 bytes at their ends. */
function step(raw: Uint8Array, left: string[]): [Hex, string[]] | null {
  const items = split(raw);
  if (items.length !== 17) return null;
  const x = items[parseInt(left[0]!, 16)]!;
  return x.length === 32 ? [hex(x), left.slice(1)] : null;
}
function split(raw: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let i = raw[0]! < 0xf8 ? 1 : 1 + raw[0]! - 0xf7;
  while (i < raw.length) {
    const c = raw[i]!;
    const [from, n]: [number, number] = c < 0x80 ? [i, 1] : c < 0xb8 ? [i + 1, c - 0x80] : c < 0xc0 ? [i + 2, raw[i + 1]!] : c < 0xf8 ? [i, 1 + c - 0xc0] : [i, 2 + raw[i + 1]!];
    out.push(raw.subarray(from, from + n));
    i = from + n;
  }
  return out;
}

const add = (want: readonly [Hex, readonly Hex[]][], more: any = {}, c = core): any =>
  ({ accounts: want.map(([a, slots]) => ({ address: a, slots })), core: sha256(canonical(c)), format: 'zkev-add/1', kind: 'slots', nodes: nodesFor(want), ...more });
const file = (additions: any[], c = core): Uint8Array => canonical({ additions, core: c, format: 'zkev-file/1', segments: [] });
const holds = (() => ({ holds: true })) as never;
const ask = (additions: any[], expectedState: any[] = [], o: Options = {}, c = core): any => verifyZkev(file(additions, c), list, { prove: holds, trustedBlocks: o.trustedBlocks ?? trusted(c), expectedState, ...o });
const is = (account: Hex, slot: Hex, value: Hex): any => ({ account, slot, value });
const check = (r: any): any => r.checks.find((c: any) => c.id === 'slots');
const said = (r: any): any => r.expectedState.map((x: any) => x.found ?? x.why ?? x.result);
const told = (r: any): string[] => summaryOf(r, true, { readAt: '0', sha256: '0x00' });
const plain = ask([]);

describe('storage slots after the block in which a leg ran', () => {
  it('a slot that holds what the customer expects is met', () => {
    const r = ask([add([[A, [ONE]]])], [is(A, ONE, VALUE)]);
    expect([r.verdict, r.reason]).toEqual(['verified', null]);
    expect(r.expectedState).toEqual([{ account: A, slot: ONE, value: VALUE, result: 'met' }]);
    expect(check(r)).toMatchObject({ verdict: 'ok', reason: null });
    expect([slotsMet(r.expectedState), r.evidenceHash]).toEqual([true, plain.evidenceHash]);
    const n = r.outcome.block.number;
    expect(told(r)).toContain(`As you expect: storage slot ${ONE} of ${A} holds ${VALUE} after block ${n}.`);
    expect(told(r).find((x) => x.startsWith('Not shown: Which transaction wrote'))).toMatch(/after the whole deciding block.*another transaction.*as final as that block/);
  });
  it('another value is not met, and the answer says which one it holds', () => {
    const r = ask([add([[A, [ONE, TWO]], [B, [ONE]]])], [is(A, TWO, VALUE), is(B, ONE, word(5)), is(A, ONE, VALUE)]);
    expect(r.expectedState).toEqual([{ ...is(A, TWO, VALUE), result: 'not_met', found: OTHER }, { ...is(B, ONE, word(5)), result: 'met' }, { ...is(A, ONE, VALUE), result: 'met' }]);
    expect([r.verdict, r.outcome, r.effects, slotsMet(r.expectedState)]).toEqual(['verified', plain.outcome, plain.effects, false]);
    expect(told(r)).toContain(`NOT as you expect: storage slot ${TWO} of ${A} holds ${OTHER} after block ${r.outcome.block.number}, and not ${VALUE}.`);
  });
  it('a slot or an account that is not there is zero, by a proof', () => {
    const want: [Hex, Hex[]][] = [[A, [NEVER]], [GONE, [ONE]], [EMPTY, [ONE]]];
    const r = ask([add(want)], [is(A, NEVER, ZERO), is(GONE, ONE, ZERO), is(EMPTY, ONE, VALUE)]);
    expect([r.reason, r.expectedState.map((x: any) => x.result), r.expectedState[2].found]).toEqual([null, ['met', 'met', 'not_met'], ZERO]);
  });
  it('without a node nothing is said of a slot, and never zero', () => {
    const want: [Hex, Hex[]][] = [[A, [ONE, NEVER]], [GONE, [ONE]]];
    const nodes = add(want).nodes;
    expect(nodes.length).toBeGreaterThan(3);
    let hidden = 0;
    for (const gone of nodes) {
      const r = ask([add(want, { nodes: nodes.filter((x: Hex) => x !== gone) })], [is(A, ONE, ZERO), is(A, NEVER, OTHER), is(GONE, ONE, OTHER)]);
      expect([r.verdict, r.reason, check(r).verdict, check(r).reason]).toEqual(['verified', null, 'unverifiable', 'slot_nodes_missing']);
      expect(said(r).every((x: any, i: number) => x === 'nodes_missing' || x === [VALUE, ZERO, ZERO][i])).toBe(true);
      hidden += said(r).filter((x: any) => x === 'nodes_missing').length;
    }
    expect(hidden).toBeGreaterThanOrEqual(nodes.length);
    const none = ask([add(want, { nodes: [] })], [is(A, NEVER, ZERO)]);
    expect(none.expectedState).toEqual([{ ...is(A, NEVER, ZERO), result: 'not_shown', why: 'nodes_missing' }]);
    expect(told(none)).toContain(`Not shown: what storage slot ${NEVER} of ${A} holds: a part of its proof is missing.`);
  });
  it('a changed node shows nothing', () => {
    const want: [Hex, Hex[]][] = [[A, [ONE]]];
    const nodes: Hex[] = add(want).nodes;
    for (const x of nodes) {
      const raw = unhex(x);
      raw[raw.length - 1]! ^= 1;
      const r = ask([add(want, { nodes: nodeSet([...nodes.filter((y) => y !== x).map(unhex), raw]) })], [is(A, ONE, VALUE)]);
      expect(r.expectedState).toEqual([{ ...is(A, ONE, VALUE), result: 'not_shown', why: 'nodes_missing' }]);
    }
  });
  it('the nodes of another block show nothing', () => {
    const later = storageOf({ [ONE]: OTHER, [TWO]: OTHER, ...filler(30) });
    const root = accounts(later);
    const nodes = nodesFor([[A, [ONE]]], root, { [A]: later });
    const r = ask([add([[A, [ONE]]], { nodes })], [is(A, ONE, OTHER)]);
    expect([r.verdict, r.expectedState[0].why]).toEqual(['verified', 'nodes_missing']);
    // under the root of its own block the same set does
    const there = block(root.root);
    expect(ask([add([[A, [ONE]]], { nodes }, there)], [is(A, ONE, OTHER)], {}, there).expectedState[0].result).toBe('met');
  });
  it('the proof of another account or of another slot shows nothing of this one', () => {
    const r = ask([add([[A, [ONE]]], { nodes: nodesFor([[B, [ONE]]]) })], [is(A, ONE, VALUE), is(B, ONE, word(5))]);
    expect(said(r)).toEqual(['nodes_missing', 'not_given']); // B is not named, so nothing is said of it
    expect(said(ask([add([[A, [ONE]]], { nodes: nodesFor([[A, [TWO]]]) })], [is(A, ONE, VALUE)]))).toEqual(['nodes_missing']);
    expect(said(ask([add([[A, [ONE]]])], [is(A, TWO, OTHER), is(B, ONE, word(5))]))).toEqual(['not_given', 'not_given']);
  });
  it('a node that no slot needs is refused', () => {
    const r = ask([add([[A, [ONE]]], { nodes: nodesFor([[A, [ONE, TWO]], [B, [ONE]]]) })], [is(A, ONE, VALUE)]);
    expect([r.verdict, r.reason, said(r)]).toEqual(['refused', 'node_unused', ['not_verified']]);
  });
  it('one order, nothing twice and nothing empty', () => {
    const good = add([[A, [ONE, TWO]], [B, [ONE]]]);
    const slots = (...l: Hex[]) => ({ accounts: [{ address: A, slots: l }] });
    const bad = {
      'a slot twice': slots(ONE, ONE), 'slots in another order': slots(TWO, ONE), 'an account without slots': slots(), 'no account': { accounts: [] },
      'an account twice': { accounts: [{ address: A, slots: [ONE] }, { address: A, slots: [TWO] }] }, 'accounts in another order': { accounts: [...good.accounts].reverse() },
      'nodes in another order': { nodes: [...good.nodes].reverse() }, 'a node twice': { nodes: [good.nodes[0], ...good.nodes] },
      'a value beside it': { values: [VALUE] }, 'a short slot': slots('0x01'), 'a large letter': slots(`0x${'A'.repeat(64)}`),
    };
    expect(ask([good]).reason).toBe(null);
    for (const [name, x] of Object.entries(bad)) expect([name, ask([{ ...good, ...x }]).reason]).toEqual([name, 'format']);
    expect(ask([good, good]).reason).toBe('format');
    const many = (n: number) => add([[A, [ONE]]], { accounts: [{ address: A, slots: Array.from({ length: n }, (_, i) => word(i)) }] });
    expect([ask([many(MAX_SLOTS)]).verdict, ask([many(MAX_SLOTS + 1)]).verdict, ask([many(MAX_SLOTS + 1)]).reason]).toEqual(['verified', 'unverifiable', 'too_large']);
  });
  it('belongs to one core, of a leg that ran', () => {
    expect(ask([add([[A, [ONE]]], { core: sha256(canonical(real)) })]).reason).toBe('addition_core');
    const dead = load('./fixtures/zk/bases/not-executed-window-cfdc0555.json').core;
    expect(ask([add([[A, [ONE]]], {}, dead)], [], { trustedBlocks: [] }, dead)).toMatchObject({ verdict: 'refused', reason: 'addition_core', detail: 'slots of a leg that did not run' });
  });
  it('a value or an account in no form is refused', () => {
    const one = (accountValue: Uint8Array, slotValue: Uint8Array | null): any => {
      const s = new Trie([[ONE, slotValue ?? rlpOf(unhex(VALUE).subarray(30))], [TWO, rlpOf(unhex(OTHER))]]);
      const top = new Trie([[A, accountValue.length > 0 ? accountValue : accountOf(s.root)]]);
      const c = block(top.root);
      return ask([add([[A, [ONE]]], { nodes: nodeSet([...top.all.values(), ...s.all.values()].filter((x) => split(x).length === 17 || x === [...top.all.values()][0])) }, c)], [], {}, c);
    };
    expect(one(rlpOf([Uint8Array.of(1), Uint8Array.of(1)]), null)).toMatchObject({ verdict: 'refused', reason: 'state_form' });
  });
  it('says no value of a file that is not verified', () => {
    const asked = [is(A, ONE, VALUE), is(A, TWO, VALUE)];
    const all = [add([[A, [ONE, TWO]]])];
    for (const o of [{ trustedBlocks: [] }, { require: ['finality:3'] }] as Options[]) {
      const r = ask(all, asked, o);
      expect([r.verdict, said(r), r.notShown.includes('slot_writer'), check(r).verdict]).toEqual(['unverifiable', ['not_verified', 'not_verified'], false, 'ok']);
      expect(told(r).filter((x) => /expect/.test(x))).toEqual([]);
      expect(told(r)).toContain(`Not shown: what storage slot ${ONE} of ${A} holds: the file is not verified.`);
    }
    // an outcome that the results account takes back takes the values along
    const r = { ...ask(all, asked), summary: [] as string[] };
    const lines = { ...r, summary: told(r) };
    const missing = withStanding(lines, { unreadable: 'no answer' });
    expect([missing.verdict, said(missing), missing.summary.filter((x) => /as you expect/i.test(x)), missing.summary.filter((x) => /holds: the file is not verified/.test(x)).length]).toEqual(['unverifiable', ['not_verified', 'not_verified'], [], 2]);
    expect(said(withStanding(lines))).toEqual(['met', OTHER]); // nobody asked the account, and the file is verified
    expect(slotsNotShown(r.expectedState).map((x) => Object.keys(x).sort())).toEqual([['account', 'result', 'slot', 'value', 'why'], ['account', 'result', 'slot', 'value', 'why']]);
  });
  it('changes nothing for who asks nothing, and says so when the file has no such part', () => {
    const r = ask([add([[A, [ONE]]])]);
    expect([r.expectedState, r.notShown, r.trust, r.outcome]).toEqual([[], plain.notShown, plain.trust, plain.outcome]);
    expect(said(ask([], [is(A, ONE, VALUE)]))).toEqual(['not_given']);
    expect(told(ask([], [is(A, ONE, VALUE)]))).toContain(`Not shown: what storage slot ${ONE} of ${A} holds: the file has no proof of it.`);
  });
  it('takes large letters from the caller, and no other form', async () => {
    expect(ask([add([[A, [ONE]]])], [is(`0x${A.slice(2).toUpperCase()}`, ONE, `0x${VALUE.slice(2).toUpperCase()}`)]).expectedState[0].result).toBe('met');
    for (const x of [is('0x1', ONE, VALUE), is(A, '0x01', VALUE), is(A, ONE, '1'), { account: A, slot: ONE }, null, is(A, ONE, `${VALUE}00`)]) expect(() => ask([], [x])).toThrow(RangeError);
    expect(() => ask([], 'x' as never)).toThrow(RangeError);
    await expect(verifyZkevFile(file([]), { expectedState: [is(A, ONE, '1')] })).rejects.toThrow(RangeError);
    expect((await verifyZkevFile(new Uint8Array(), { expectedState: [is(A, ONE, VALUE)] })).expectedState).toEqual([{ ...is(A, ONE, VALUE), result: 'not_shown', why: 'not_verified' }]);
  });
  it('fits the JSON schema', () => {
    const schema = load('../spec/zkev1.schema.json');
    const fits = new Ajv2020({ strict: false }).compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/file' });
    const f = (x: any): boolean => fits(JSON.parse(Buffer.from(file([x])).toString()));
    const good = add([[A, [ONE]]]);
    expect([f(good), f({ ...good, values: [] }), f({ ...good, accounts: [{ address: ONE, slots: [ONE] }] })]).toEqual([true, false, false]);
  });
});
