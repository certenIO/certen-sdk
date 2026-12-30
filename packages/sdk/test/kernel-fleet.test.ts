import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { kernelEvmReaderFromRpc, kernelFleet, kernelKeccak, type KernelFleetParams, type KernelFleetRow } from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE, STRANGER, ran } from './helpers/kernel-moving.js';

/** C03 WP4: many accounts to the next pair of adapters. None is ever left out, whatever happens to it. */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
const CHAIN = String(MOVING.chainId), DAY = 86400;
/** Accounts of several owners: one world each, asked through one node per kind. */
let worlds: Record<string, Moving>;
const of = (n: number) => ({ kernel: `0x${String(n).padStart(2, '0').repeat(20)}`, control: `acc://owner-${n}.acme/control`, account: `acc://owner-${n}.acme/kernel` });
const byKernel = (to: string) => worlds[to.toLowerCase()]!;
const evm: KernelFleetParams['evm'] = {
  call: (c, to, data) => kernelEvmReaderFromRpc({ [CHAIN]: byKernel(to).url }).call(c, to, data),
  getCode: (c, to) => kernelEvmReaderFromRpc({ [CHAIN]: byKernel(to).url }).getCode(c, to),
};
const route: typeof fetch = (_url, init) => {
  const said = String((init as { body?: unknown }).body);
  const w = Object.values(worlds).find((x) => said.includes(/^acc:\/\/[^/]+/.exec(x.control)![0])) ?? byKernel(MOVING.kernel);
  return fetch(w.url, init);
};
const fleet = (more: Partial<KernelFleetParams> = {}) => kernelFleet({
  accounts: Object.entries(worlds).map(([kernel, w]) => ({ chainId: CHAIN, kernel, control: w.control, account: w.account })), evm, fetch: route, accumulateRpc: 'http://127.0.0.1:1', release: RELEASE, anchors: [A2.anchor], ...more,
});
/** Accumulate is so many days further too: an answer older than the question counts for nothing. */
const days = (n: number) => { Object.values(worlds).forEach((w) => { w.age = 5 - n * DAY; }); };
const row = (rows: KernelFleetRow[], kernel: string) => rows.find((r) => r.kernel === kernel)!;

beforeEach(async () => {
  worlds = {};
  for (const n of [1, 2, 3, 4]) { const { kernel, control, account } = of(n), w = new Moving(); w.control = control; w.account = account; worlds[kernel] = await w.start(); }
  worlds[MOVING.kernel] = await new Moving().start();
});
afterEach(() => { Object.values(worlds).forEach((w) => w.stop()); });

describe('kernelFleet', () => {
  it('says for each account what comes now, and gives the change to its owner', async () => {
    ran(byKernel(of(2).kernel), [A, C, A2, C2]);
    ran(byKernel(of(3).kernel), [A2, C2]);
    const f = await fleet();
    expect(f.rows).toHaveLength(5);
    expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'sign', change: 'add', since: f.at, spec: { principalOrControlUrl: of(1).control, legs: [{ kernel: of(1).kernel, ops: [{ kind: 'add', addr: A2.address }, { kind: 'add', addr: C2.address }] }] } });
    expect(row(f.rows, of(2).kernel)).toMatchObject({ state: 'sign', change: 'remove', spec: { legs: [{ ops: [{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }] }] } });
    expect(row(f.rows, of(3).kernel)).toMatchObject({ state: 'done', change: null, since: null, spec: null });
    expect(f).toMatchObject({ left: 4, changesLeft: 7, count: { sign: 4, done: 1, unread: 0, refused: 0 } });
    expect(f.notices.map((n) => n.control).sort()).toEqual([MOVING.control, of(1).control, of(2).control, of(4).control].sort());
    expect(f.notices.find((n) => n.control === of(2).control)!.text).toMatch(/remove the old adapters[^]*not a reason to sign/);
  });

  it('takes no word for all accounts that what was not looked at does not matter', async () => {
    const w = byKernel(MOVING.kernel), payment = w.signed(await w.payment(), STRANGER);
    w.waiting = Array.from({ length: 1001 }, () => payment);
    const f = await fleet({ accounts: [{ chainId: CHAIN, kernel: MOVING.kernel, control: MOVING.control, account: MOVING.account }], acceptUnseen: true } as never);
    expect(f.rows[0]).toMatchObject({ state: 'waiting', waits: [{ why: 'unseen' }] });
  }, 60_000);

  it('an owner who does not sign is said at each look, with the day since when', async () => {
    const day0 = Math.floor(Date.now() / 1000), first = await fleet({ now: day0 });
    ran(byKernel(of(1).kernel), [A2, C2]);
    days(3);
    const later = await fleet({ now: day0 + 3 * DAY, before: first.rows });
    expect(row(later.rows, of(4).kernel)).toMatchObject({ state: 'sign', since: day0 });
    expect(later.notices.find((n) => n.control === of(4).control)!.text).toContain(`asked for since ${new Date(day0 * 1000).toISOString().slice(0, 10)}`);
    expect(first.notices.find((n) => n.control === of(4).control)!.text).not.toContain('asked for since');
    // The second change is another one: its time begins anew.
    ran(byKernel(of(4).kernel), [A, C, A2, C2]);
    days(4);
    expect(row((await fleet({ now: day0 + 4 * DAY, before: later.rows })).rows, of(4).kernel)).toMatchObject({ change: 'remove', since: day0 + 4 * DAY });
  });

  it('tells a change that waits for signatures from one that is signed and has not run', async () => {
    const w = byKernel(MOVING.kernel), change = w.signed(await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]));
    w.waiting = [change];
    const signing = await fleet();
    expect(row(signing.rows, MOVING.kernel)).toMatchObject({ state: 'signing', change: 'add', spec: null, waits: [{ why: 'signatures', txHash: change.hash }] });
    expect(signing.notices.find((n) => n.control === MOVING.control)!.text).toContain(change.hash);
    w.waiting = []; w.written = [change];
    const running = await fleet();
    expect(row(running.rows, MOVING.kernel)).toMatchObject({ state: 'running', change: 'add' });
    expect(running.notices.map((n) => n.control)).not.toContain(MOVING.control);
    w.written = [await w.payment()];
    expect(row((await fleet()).rows, MOVING.kernel)).toMatchObject({ state: 'waiting', waits: [{ why: 'payment' }] });
  });

  it('one that cannot be read, or cannot be moved, or has no node, is in the answer, and hides no other', async () => {
    const first = await fleet();
    byKernel(of(1).kernel).stop();
    byKernel(MOVING.kernel).partitions['acc://owner-2.acme'] = 'BVN7';
    byKernel(of(4).kernel).control = 'acc://owner-4.acme/other';
    const accounts = Object.entries(worlds).map(([kernel, w]) => ({ chainId: CHAIN, kernel, control: kernel === of(4).kernel ? of(4).control : w.control, account: w.account }));
    const f = await fleet({ accounts: [...accounts, { ...of(5), chainId: 2017 }, { chainId: 2400000002, kernel: `0x${'77'.repeat(32)}`, control: 'acc://m.acme/control' }], hasNode: (c) => c !== '2017', before: first.rows });
    expect(f.rows).toHaveLength(7);
    expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'unread', change: 'add', since: first.at });
    expect(row(f.rows, of(2).kernel)).toMatchObject({ state: 'refused', code: 'KERNEL_PARTITION_MOVED' });
    expect(row(f.rows, of(4).kernel)).toMatchObject({ state: 'refused', code: 'KERNEL_ACCOUNT_DIFFERS' });
    expect(row(f.rows, of(5).kernel)).toMatchObject({ state: 'unread', code: 'KERNEL_NODE_MISSING', change: null });
    expect(row(f.rows, of(3).kernel).state).toBe('sign');
    expect(f.left).toBe(7);
  });

  it('an account that the list has lost since the last look is said', async () => {
    const first = await fleet(), all = Object.entries(worlds).map(([kernel, w]) => ({ chainId: CHAIN, kernel, control: w.control, account: w.account }));
    const f = await fleet({ accounts: all.slice(1), before: first.rows });
    expect(f.rows).toHaveLength(5);
    expect(f.rows.filter((r) => r.code === 'KERNEL_FLEET_GONE')).toMatchObject([{ kernel: all[0]!.kernel, state: 'unread', change: 'add' }]);
  });

  it('one that is known to be gone is left out from then on', async () => {
    const first = await fleet(), all = Object.entries(worlds).map(([kernel, w]) => ({ chainId: CHAIN, kernel, control: w.control, account: w.account }));
    const f = await fleet({ accounts: all.slice(1), before: first.rows, gone: [`${CHAIN}:${all[0]!.kernel.toUpperCase().replace('0X', '0x')}`] });
    expect([f.rows.length, f.count.unread]).toEqual([4, 0]);
  });

  it('accounts on two partitions: each anchor is used where it fits, and one that no pair has is refused', async () => {
    byKernel(MOVING.kernel).partitions['acc://owner-2.acme'] = 'BVN2';
    worlds[of(2).kernel]!.partitions['acc://owner-2.acme'] = 'BVN2';
    ran(byKernel(of(2).kernel), [V1]);
    for (const anchors of [[A2.anchor, A9.anchor], [A2.anchor]]) {
      const f = await fleet({ anchors });
      expect(row(f.rows, of(2).kernel)).toMatchObject({ state: 'sign', spec: { legs: [{ ops: [{ addr: A9.address }, { addr: C9.address }] }] } });
      expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'sign', spec: { legs: [{ ops: [{ addr: A2.address }, { addr: C2.address }] }] } });
    }
    await expect(fleet({ anchors: [A2.anchor, `0x${'44'.repeat(20)}`] })).rejects.toMatchObject({ code: 'KERNEL_NEXT_PAIR' });
  });

  it('the notice has the deadline, and that payments under way are lost', async () => {
    Object.values(worlds).forEach((w) => { w.level = 0; });
    ran(byKernel(of(1).kernel), [OLD]);
    const { text } = (await fleet()).notices.find((n) => n.control === of(1).control)!;
    expect(text).toMatch(/Have it RUN before KourouPatch1 comes[^]*2 blocks or more before that[^]*voids the payments/);
  });

  it('a verifier that nobody knows is said also when all is done, and something that waits keeps an account from being done', async () => {
    const X = { address: `0x${'5e'.repeat(20)}` };
    ran(byKernel(of(1).kernel), [A2, C2, X]);
    expect(row((await fleet()).rows, of(1).kernel)).toMatchObject({ state: 'done', unknown: [X.address] });
    Object.values(worlds).forEach((w) => { w.level = null; });
    const f = await fleet();
    expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'waiting', waits: [{ why: 'update_unknown' }] });
    expect(f).toMatchObject({ changesLeft: 8, changesUnknown: 1, count: { done: 0 } });
  });

  it('a node that lost its answer makes an account unread, not refused; a name that is none gets no notice', async () => {
    const accounts = [{ chainId: CHAIN, kernel: of(1).kernel, control: of(1).control, account: of(1).account }];
    const lost = (what: string): KernelFleetParams['evm'] => ({ ...evm, call: async (c, to, data) => (data.startsWith(what) ? '0x' : evm.call(c, to, data)) });
    const epoch = `0x${String(kernelKeccak(new TextEncoder().encode('epoch()'))).replace(/^0x/, '').slice(0, 8)}`;
    expect((await fleet({ accounts, evm: lost(epoch) })).rows[0]).toMatchObject({ state: 'unread' });
    byKernel(of(1).kernel).empty = 'pending'; byKernel(MOVING.kernel).empty = 'pending';
    expect((await fleet({ accounts })).rows[0]).toMatchObject({ state: 'unread', code: 'KERNEL_ACCOUNT_UNREADABLE' });
    byKernel(of(1).kernel).empty = ''; byKernel(MOVING.kernel).empty = '';
    const f = await fleet({ accounts: [...accounts, { ...of(5), chainId: CHAIN, control: '' }] });
    expect(row(f.rows, of(5).kernel)).toMatchObject({ state: 'refused', code: 'KERNEL_FLEET_LIST' });
    expect(f.notices.map((n) => n.control)).toEqual([of(1).control]);
    expect(row(f.rows, of(1).kernel).state).toBe('sign');
  });

  it('one kernel for two owners is a line of its own and ends no look at the others; the same entry twice is one', async () => {
    const one = { chainId: CHAIN, kernel: of(1).kernel, control: of(1).control, account: of(1).account };
    const two = { chainId: CHAIN, kernel: of(2).kernel, control: of(2).control, account: of(2).account };
    const f = await fleet({ accounts: [one, two, { ...one, control: 'acc://thief.acme/control' }] });
    expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'refused', code: 'KERNEL_FLEET_LIST', say: [expect.stringMatching(/thief/)] });
    expect([f.rows.length, row(f.rows, of(2).kernel).state]).toEqual([2, 'sign']);
    expect((await fleet({ accounts: [one, { chainId: CHAIN, kernel: one.kernel, control: one.control.replace('owner', 'OWNER') }] })).rows).toMatchObject([{ state: 'sign' }]);
    expect((await fleet({ accounts: [one, { ...one }] })).rows).toHaveLength(1);
  });
  const one = (n: number) => ({ chainId: CHAIN, kernel: of(n).kernel, control: of(n).control, account: of(n).account });
  /** The second node is asked under another name: the host is what tells two nodes apart. */
  const twoNodes = (second: string) => ({ accumulateRpc: 'http://127.0.0.1:1', secondAccumulateRpc: 'https://second.example', fetch: ((u: any, i: any) => (String(u).includes('second.example') ? fetch(second, i) : route(u, i))) as typeof fetch });

  it('two nodes that differ about an account: it is unread, and not refused', async () => {
    const other = await new Moving().start();
    try {
      other.partitions['acc://owner-1.acme'] = 'BVN2';
      const f = await fleet({ accounts: [one(1)], ...twoNodes(other.url) });
      expect(f.rows).toMatchObject([{ state: 'unread', code: 'KERNEL_PARTITION_UNKNOWN' }]);
      expect(f.count).toMatchObject({ unread: 1, refused: 0 });
    } finally { other.stop(); }
  });

  it('says on whose word a row is, also when all is done, and names the verifiers that the validators sign for', async () => {
    ran(byKernel(of(1).kernel), [A2, C2, V1]);
    const other = await new Moving().start();
    try {
      const both = (await fleet({ accounts: [one(1)], ...twoNodes(other.url) })).rows[0]!;
      expect([both.state, both.notes, both.nodes]).toEqual(['done', undefined, ['127.0.0.1:1', 'second.example']]);
      expect(both.others).toEqual([expect.stringMatching(/^V1 \(0x/)]);
      expect(both.unknown).toBeUndefined();
      other.stop();
      const alone = (await fleet({ accounts: [one(1)], ...twoNodes('http://127.0.0.1:1') })).rows[0]!;
      expect([alone.state, alone.nodes]).toEqual(['done', ['127.0.0.1:1']]);
      expect(alone.notes!.join('\n')).toMatch(/second Accumulate node did not say which partition.*the word of 127\.0\.0\.1:1 alone/);
    } finally { other.stop(); }
  });

  it('an entry that the list itself contradicts is refused with the reason, and not looked at', async () => {
    const f = await fleet({ accounts: [{ ...one(1), problem: 'The list says two things.' }, one(2)] });
    expect(row(f.rows, of(1).kernel)).toMatchObject({ state: 'refused', code: 'KERNEL_FLEET_LIST', say: ['The list says two things.'], spec: null });
    expect(row(f.rows, of(2).kernel).state).toBe('sign');
  });

  it('making room counts as three changes, and the notice says that it is the first of them', async () => {
    const w = byKernel(of(1).kernel);
    ran(w, [A, C, V1]);
    byKernel(MOVING.kernel).partitions['acc://owner-1.acme'] = 'BVN2';
    const f = await fleet({ accounts: [one(1)] });
    expect(f.rows).toMatchObject([{ state: 'sign', change: 'clear' }]);
    expect([f.changesLeft, f.changesUnknown]).toEqual([3, 0]);
    expect(f.notices[0]!.text).toMatch(/remove the adapters that read another partition, to make room \(then two more changes\)/);
    expect(f.notices[0]!.text).not.toContain('the second change');
  });

  it('is running only when nothing but its own signatures and its own run are waited for: a payment under way is said', async () => {
    const w = byKernel(MOVING.kernel), change = w.signed(await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]));
    w.written = [change, await w.payment()];
    const r = row((await fleet()).rows, MOVING.kernel);
    expect(r.waits.map((x) => x.why).sort()).toEqual(['execution', 'payment']);
    expect(r.state).toBe('waiting');
  });
});
