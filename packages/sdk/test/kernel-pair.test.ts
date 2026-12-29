import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { routePartition } from '@certen.io/proof-verify';
import { AccUrl } from '../../verify/src/s3/acc.js';
import {
  buildKernelIntent, checkCosigning, describeKernelControl, kernelKeccak, nextAdapterStep, openKernelAccounts, partitionByTable, readAccountPartition, readKernelVerifiers, reviewKernelIntent,
  type KernelReleaseList, type KernelReviewContext,
} from '../src/index.js';
import { ExecuteResource } from '../src/resources/execute.js';
import { CONTROL, SECOND, cosignData, pending } from './helpers/kernel-pending.js';
import { World, payer, c1, c2 } from './helpers/kernel-world.js';

/** T-252: an account is on one partition, and moves on to the next pair of adapters by two changes. The rows are invented: nothing of version 5 is deployed. */
const ADI = 'acc://harbor.acme';
const K = `0x${'ab'.repeat(20)}`, CHAIN = 84532;
const at = (n: string) => `0x${n.repeat(20)}`, code = (n: string) => `0x${n.repeat(32)}`;
const half = (name: string, n: string, role: 'payments' | 'control', anchor: string, partition = 'BVN1') => ({ address: at(n), codeHash: code(n), name, role, anchor: at(anchor), partition });
const A = half('A', 'a1', 'payments', 'e1'), C = half('C', 'c1', 'control', 'e1');
const A2 = half('A2', 'a2', 'payments', 'e2'), C2 = half('C2', 'c2', 'control', 'e2');
const A9 = half('A9', 'a9', 'payments', 'e9', 'BVN2'), C9 = half('C9', 'c9', 'control', 'e9', 'BVN2');
const OLD = { address: at('d4'), codeHash: code('d4'), name: 'A', partition: 'BVN1' };
const V1 = { address: at('b1'), codeHash: code('b1'), name: 'V1' };
const list = (...verifiers: KernelReleaseList['chains'][string]['verifiers']): KernelReleaseList => ({ kernelCreationHash: code('aa'), chains: { [CHAIN]: { verifiers, ...(verifiers.includes(V1) ? { somebodySigns: [V1.address] } : {}) } } }); // here somebody still signs for V1 (T-408)
const ALL = list(A, C, A2, C2, A9, C9, OLD, V1);
const evm = { getCode: async () => '0x6080' as const, call: async () => code('07') as `0x${string}` };
type Row = { address: string; codeHash: string };
const add = (...v: Row[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash as `0x${string}` }));
const remove = (...v: Row[]) => v.map((x) => ({ kind: 'remove' as const, addr: x.address }));
const change = (ops: (ReturnType<typeof add>[number] | ReturnType<typeof remove>[number])[]) => buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: CHAIN, kernel: K, ops }] });
const has = (...v: Row[]) => ({ currentVerifiers: { [`${CHAIN}:${K}`]: v.map((x) => x.address) } });
async function review(ops: Parameters<typeof change>[0], context: KernelReviewContext = {}): Promise<string[]> {
  return reviewKernelIntent(await change(ops), { release: ALL, partition: 'BVN1', paymentPartition: context.partition ?? 'BVN1', ...context }).filter((f) => f.rule !== 'control_change').map((f) => `${f.rule}:${f.level}`);
}

describe('the partition of an account', () => {
  const kermit = JSON.parse(readFileSync(new URL('./fixtures/kermit-routing.json', import.meta.url), 'utf8')).routing;
  const table = { routes: kermit.routes.map((r: any) => ({ ...r, value: BigInt(r.value ?? 0) })), overrides: kermit.overrides.map((o: any) => ({ ...o, account: AccUrl.parse(o.account)! })) };

  it('is what proof-verify, which proves the table, gets from the same table of Kermit', () => {
    const seen = new Set<string>();
    for (const u of ['acc://ACME/x', 'dn.acme', 'acc://bvn-BVN2.acme/ledger', 'acc://Harbor.ACME/kernel', ...Array.from({ length: 60 }, (_, i) => `acc://org-${i}.acme/kernel`)]) {
      const p = partitionByTable(kermit, u);
      expect(p, u).toBe(routePartition(table, u));
      seen.add(p);
    }
    expect([...seen].sort()).toEqual(['BVN1', 'BVN2', 'BVN3', 'Directory']);
    // One identity, one partition: the kernel's two data accounts cannot be apart.
    expect(partitionByTable(kermit, 'acc://org-7.acme/kernel')).toBe(partitionByTable(kermit, 'ACC://ORG-7.acme/control'));
  });

  it.each([
    ['no table', undefined], ['no routes', { routes: [] }], ['a gap', { routes: [{ length: 60, value: 1, partition: 'BVN1' }] }], ['two that fit', { routes: [{ length: 1, partition: 'X' }, { length: 1, value: 1, partition: 'X' }, { length: 2, partition: 'Y' }, { length: 2, value: 1, partition: 'Y' }, { length: 2, value: 2, partition: 'Y' }, { length: 2, value: 3, partition: 'Y' }] }],
    ['a length that is no number', { routes: [{ length: 'x', partition: 'BVN1' }] }], ['a length below zero', { routes: [{ length: -1, partition: 'BVN1' }] }], ['a value where no bit is read', { routes: [{ length: 0, value: 1, partition: 'BVN1' }] }],
    ['no bit to read, and another route', { routes: [{ partition: 'BVN1' }, { length: 1, partition: 'BVN2' }, { length: 1, value: 1, partition: 'BVN2' }] }], ['a value that is no number', { routes: [{ length: 1, value: 'x', partition: 'BVN1' }] }], ['no name', { overrides: [{ account: ADI }], routes: kermit.routes }],
  ])('is not guessed: %s', (_what, t) => {
    expect(() => partitionByTable(t, ADI)).toThrow(expect.objectContaining({ code: 'KERNEL_PARTITION_UNKNOWN' }));
  });

  // BuildSimpleTable of one BVN: length 0, value 0, and the node's JSON leaves out both.
  it.each([[{ length: 0, value: 0, partition: 'BVN0' }], [{ length: 0, partition: 'BVN0' }], [{ partition: 'BVN0' }]])('of a network with one BVN is that one: %j', (route) => {
    expect(partitionByTable({ routes: [route] }, ADI)).toBe('BVN0');
  });

  it('is read from the node by network-status, and an error is no answer', async () => {
    const asked: any[] = [];
    const node = (result: unknown) => (async (_u: string, init: RequestInit) => { asked.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...(result as object) })); }) as unknown as typeof fetch;
    expect(await readAccountPartition(CONTROL, { rpc: 'https://node.example/v3', fetch: node({ result: { routing: kermit } }) })).toBe(partitionByTable(kermit, ADI));
    expect(asked[0]).toMatchObject({ method: 'network-status', params: { partition: 'Directory' } });
    await expect(readAccountPartition(CONTROL, { rpc: 'https://node.example/v3', fetch: node({ error: { code: -32601, message: 'no such method' } }) })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
    await expect(readAccountPartition(CONTROL, { rpc: 'https://node.example/v3', fetch: node({ result: {} }) })).rejects.toMatchObject({ code: 'KERNEL_PARTITION_UNKNOWN' });
  });
});

describe('a verifier of another partition', () => {
  it('is refused, by the account or by the verifiers it has; the right one is not', async () => {
    expect(await review(add(A9, C9))).toEqual(['verifier_partition:refuse', 'verifier_partition:refuse']);
    expect(await review(add(A9, C9), { partition: 'bvn2' })).toEqual([]);
    expect(await review(add(A9, C9), { partition: undefined, ...has(A, C) })).toEqual(['verifier_partition:refuse', 'verifier_partition:refuse']);
    expect(await review(add(A2, C2), { partition: undefined, ...has(A, C) })).toEqual([]);
    // Where the account is counts more than what it has.
    expect(await review(add(A9, C9), { partition: 'BVN2', ...has(OLD, V1) })).toEqual([]);
    // They are the right ones to add; but A and C read the old partition, so nobody can prove it (kernel-moved.test.ts).
    expect(await review(add(A9, C9), { partition: 'BVN2', ...has(A, C) })).toEqual(['verifier_partition:refuse']);
  });
  it('is refused when nobody says which it is', async () => {
    expect(await review(add(A, C), { partition: undefined })).toEqual(['verifier_partition_unknown:refuse', 'verifier_partition_unknown:refuse']);
    const { partition: _p, ...silent } = OLD;
    expect(await review(add(OLD), { release: list(silent) })).toEqual(['verifier_partition_unknown:refuse']);
    expect(await review(add(OLD), { release: list(OLD) })).toEqual([]);
    // The verifier that the validators sign for is of no partition.
    expect(await review(add(V1), { partition: undefined })).toEqual([]);
  });
  it('is judged by the partition that the row names, whatever the row is called', async () => {
    for (const name of ['verifier A v4', 'V1', 'V', 'Verifier', 'v-adapter', 'A']) {
      const row = { ...OLD, name, partition: 'BVN2' };
      expect(await review(add(row), { release: list(row) }), name).toEqual(['verifier_partition:refuse']);
      expect(await review(add(row), { release: list(row), partition: 'BVN2' }), name).toEqual([]);
      expect(await review(add(row), { release: list(row), partition: undefined }), name).toEqual(['verifier_partition_unknown:refuse']);
    }
  });
  it('a row without a partition is refused, but for V and a number, which the validators sign for', async () => {
    for (const name of ['verifier A v4', 'V1b', 'V 1', 'Validator', 'VA', '']) expect(await review(add({ ...V1, name }), { release: list({ ...V1, name }) }), name).toEqual(['verifier_partition_unknown:refuse']);
    for (const name of ['V', 'v2', 'V10']) expect(await review(add({ ...V1, name }), { release: { ...list({ ...V1, name }), chains: { [CHAIN]: { verifiers: [{ ...V1, name }], somebodySigns: [V1.address] } } } }), name).toEqual([]);
    for (const partition of ['', null]) { const row = { ...V1, partition } as any; expect(await review(add(row), { release: list(row) })).toEqual(['verifier_partition_unknown:refuse']); }
  });
});

describe('the pair of adapters', () => {
  it.each<[string, Parameters<typeof change>[0], KernelReviewContext, string[]]>([
    ['A alone', add(A), {}, ['control_pair_incomplete:refuse']],
    ['C alone', add(C), {}, ['control_pair_incomplete:refuse']],
    ['A and the C of another pair', add(A, C2), {}, ['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']],
    ['both', add(A, C), {}, []],
    ['the missing half', add(C), has(A), []],
    ['the missing half, when that is not known', add(C), {}, ['control_pair_incomplete:refuse']],
    ['the next pair beside the old one', add(A2, C2), has(A, C), []],
    ['the next pair in the place of the old one', [...add(A2, C2), ...remove(A, C)], has(A, C), ['control_pair_order:refuse']],
    ['the next pair in the place of an old adapter', [...add(A2, C2), ...remove(OLD)], has(OLD), ['control_pair_order:refuse']],
    ['the old pair, with the new one there', remove(A, C), has(A, C, A2, C2), []],
    ['the old pair, with nothing left', remove(A, C), has(A, C), ['control_pair_order:refuse']],
    ['the old pair, when it is not known what is left', remove(A, C), {}, ['control_pair_order:warn', 'update_coming_unknown:refuse']],
    ['A of the old pair', remove(A), has(A, C, A2, C2), ['control_pair_incomplete:refuse']],
    ['C of the old pair', remove(C), has(A, C, A2, C2), ['control_pair_incomplete:refuse']],
    ['A, when it is not known whether C stays', remove(A), {}, ['control_pair_incomplete:refuse', 'control_pair_order:warn']],
    ['a half that is alone', remove(A), has(A, A2, C2), []],
    ['an old adapter, with a pair there', remove(OLD), has(OLD, A, C), []],
    ['a fifth', add(V1), has(A, C, A2, C2), ['verifier_set_full:refuse']],
    ['a pair, with three there', add(A2, C2), has(A, C, V1), ['verifier_set_full:refuse']],
    ['a fourth', add(V1), has(A, C, OLD), []],
    ['the old pair, and only an A stays', remove(A, C), has(A, C, A2), ['control_pair_incomplete:refuse']],
    ['the old pair, and only a C stays', remove(A, C), has(A, C, C2), ['control_pair_incomplete:refuse']],
    ['the verifier beside a half', remove(V1), has(V1, A2), ['control_pair_incomplete:refuse']],
    ['one more beside a half: nothing is lost by it', add(V1), has(A2), ['control_pair_incomplete:warn']],
    ['no operation, with a half there', [], has(A2, V1), ['control_pair_incomplete:warn']],
    ['the old pair, and two halves stay', remove(A, C), has(A, C, A2, C9), ['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']],
    ['a half beside the pair for another partition', remove(V1), has(V1, A, A9, C9), ['control_pair_incomplete:refuse']],
    ['a verifier beside a pair and a half', remove(V1), has(V1, A, A2, C2), []],
    ['the next pair beside an old half', add(A2, C2), has(OLD, A), []],
  ])('%s', async (_what, ops, context, want) => { expect(await review(ops, context)).toEqual(want); });

  it('a list that names no partner, or one for another partition, names no pair', async () => {
    expect(await review(add(A), { release: list(A) })).toEqual(['control_pair_incomplete:refuse']);
    expect(await review(add(A, C), { release: list(A, { ...C, partition: 'BVN2' }) })).toEqual(['verifier_partition:refuse', 'control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']);
    const { role: _r, ...bare } = A;
    expect(await review(add(bare, C), { release: list(bare, C) })).toEqual(['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']);
  });

  it('one anchor can have two adapters of one role: any of the other role that the account has is the partner', async () => {
    const Ab = { ...A, name: 'Ab', address: at('ab') }, Cb = { ...C, name: 'Cb', address: at('cb') };
    for (const rows of [[A, Ab, C], [A, C, Cb], [A, Ab, C, Cb]]) expect(await review(add(A, C), { release: list(...rows) }), rows.map((r) => r.name).join()).toEqual([]);
    const two = { release: list(A, Ab, C, Cb, A2, C2, V1) };
    expect(await review(add(Ab, C), two)).toEqual([]);
    expect(await review(add(Ab), { ...two, ...has(A, C) })).toEqual([]);
    expect(await review(remove(A), { ...two, ...has(A, Ab, C) })).toEqual([]);
    expect(await review(remove(C), { ...two, ...has(A, C, Cb) })).toEqual([]);
    expect(await review(remove(A, Ab, C), { ...two, ...has(A, Ab, C, V1) })).toEqual([]);
    // Two of one role are no pair.
    expect(await review(add(A, Ab), two)).toEqual(['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']);
    expect(await review(remove(C), { ...two, ...has(A, Ab, C, V1) })).toEqual(['control_pair_incomplete:refuse']);
    expect(await review(remove(A, Ab), { ...two, ...has(A, Ab, C, V1) })).toEqual(['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']);
    expect(await review(remove(V1), { ...two, ...has(A, Ab, V1) })).toEqual(['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse']);
    // Whether the second A stays is not known.
    expect(await review(remove(A, C), two)).toEqual(['control_pair_incomplete:refuse', 'control_pair_incomplete:refuse', 'control_pair_order:warn']);
  });

  it('a half beside a whole pair is let stay only when it is known where the account is', async () => {
    for (const now of [[A9, C9, A, V1], [A, C, A9, V1]]) for (const order of [now, [...now].reverse()]) {
      const name = order.map((r) => r.name).join();
      expect(await review(remove(V1), { ...has(...order), partition: undefined }), name).toEqual(['control_pair_incomplete:refuse']);
      expect(await review(remove(V1), { ...has(...order), partition: 'BVN1' }), name).toEqual(now[0] === A ? [] : ['control_pair_incomplete:refuse']);
      expect(await review(remove(V1), { ...has(...order), partition: 'BVN2' }), name).toEqual(now[0] === A ? ['control_pair_incomplete:refuse'] : []);
    }
    expect(await review(remove(OLD), { ...has(A9, C9, A, OLD), partition: undefined })).toEqual(['control_pair_incomplete:refuse']);
    // Whole pairs need no partition to be whole.
    expect(await review(remove(V1), { ...has(A, C, V1), partition: undefined })).toEqual([]);
  });

  it('an adapter with an anchor and no role is told as what the list leaves out, not as an adapter for changes of control', async () => {
    const { role: _r, ...bare } = A;
    const said = async (ops: Parameters<typeof change>[0], ...now: Row[]) => reviewKernelIntent(await change(ops), { release: list(bare, C, V1), partition: 'BVN1', ...has(...now) }).filter((f) => f.rule === 'control_pair_incomplete' && f.message.includes(`A (${A.address})`));
    for (const f of [await said(add(bare)), await said(remove(V1), bare, V1)]) {
      expect(f.map((x) => x.level)).toEqual(['refuse']);
      expect(f[0]!.message).toMatch(/names? an anchor .*no role/);
      expect(f[0]!.message).not.toMatch(/never lets a payment/);
    }
  });

  it('is a row of its own in what the reader is told', async () => {
    const said = async (ops: Parameters<typeof change>[0], ...now: Row[]) => reviewKernelIntent(await change(ops), { release: ALL, partition: 'BVN1', ...has(...now) }).find((f) => f.rule === 'control_change')!.message;
    expect(await said(add(A2, C2), A, C)).toContain('Resulting set: {A, C, A2, C2}; this is row "A + C"');
    expect(await said(remove(OLD), OLD, A, C)).toContain('{A, C}; this is row "A + C"');
    expect(await said(add(A, C), V1)).toContain('this is row "A + V"');
    expect(await said(remove(V1), OLD, V1)).toContain('this is row "A" of');
    // A name that only begins like one of them is not one of them.
    for (const name of ['verifier A v4', 'Attestors']) {
      const f = reviewKernelIntent(await change(remove(V1)), { release: list(V1, { ...OLD, name }), partition: 'BVN1', ...has(OLD, V1) }).find((x) => x.rule === 'control_change')!;
      expect(f.message, name).toContain('table 3.4 has no row for this set');
    }
    expect(describeKernelControl(await change(add(A, C)), ALL).join('\n')).toContain(`${C.address} (C)`);
  });
});

describe('nextAdapterStep', () => {
  const step = (current: Row[], more: Partial<Parameters<typeof nextAdapterStep>[0]> = {}) => nextAdapterStep({ chainId: CHAIN, kernel: K, current: current.map((v) => v.address), release: ALL, partition: 'bvn1', anchor: at('e2'), updateLevel: 2, ...more });

  it('adds the new pair, then removes the old one, then is done, and the review takes each of the two', async () => {
    const first = step([A, C]);
    expect([first.state, first.ops, first.pair]).toEqual(['add', add(A2, C2), { payments: 'A2', control: 'C2' }]);
    expect(first.say.join(' ')).toMatch(/payments that are signed and have not run finish first.*adds A2 and C2.*Remove nothing/);
    expect(await review(first.ops as any, has(A, C))).toEqual([]);
    const second = step([A, C, A2, C2]);
    expect([second.state, second.ops]).toEqual(['remove', remove(A, C)]);
    expect(second.say.join(' ')).toMatch(/finish first.*removes A and C together.*proven through A2/);
    expect(await review(second.ops as any, has(A, C, A2, C2))).toEqual([]);
    expect(step([A2, C2])).toMatchObject({ state: 'done', ops: [] });
  });
  it('from the adapter of today, which has no partner; what the validators sign for stays; a half is made whole first', () => {
    expect(step([OLD], { updateLevel: 0 }).state).toBe('add');
    expect(step([OLD, V1, A2, C2]).ops).toEqual(remove(OLD));
    expect(step([V1, A2, C2]).state).toBe('done');
    expect(step([A, C, A2])).toMatchObject({ state: 'add', ops: add(C2) });
  });
  it('names a verifier that the list does not know, and leaves it to the reader', () => {
    const said = step([{ address: at('f7'), codeHash: '' }, A2, C2]);
    expect([said.state, said.say.join(' ')]).toEqual(['done', expect.stringContaining(at('f7'))]);
  });
  it.each<[string, Row[], Partial<Parameters<typeof nextAdapterStep>[0]>, RegExp]>([
    ['two pairs and no choice', [A, C], { anchor: undefined }, /2 pairs.*name the anchor/],
    ['a pair of another partition', [A, C], { anchor: at('e9') }, /no pair.*bvn1/],
    ['no place for two', [OLD, V1, A], {}, /room for four/],
    ['a chain without a pair', [A], { chainId: 1 }, /no pair/],
  ])('refuses %s', (_what, now, more, text) => {
    expect(() => step(now, more)).toThrow(expect.objectContaining({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(text) }));
  });
  it('two adapters of one role on one anchor are chosen by address', async () => {
    const Ab = { ...A2, name: 'A2b', address: at('ab') }, Cb = { ...C2, name: 'C2b', address: at('cb') }, release = list(A, C, A2, Ab, C2, V1);
    expect(() => step([A, C], { release })).toThrow(expect.objectContaining({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(new RegExp(`2 pairs.*${A2.address}.*${Ab.address}`)) }));
    const chosen = step([A, C], { release, paymentsAdapter: Ab.address.toUpperCase().replace('0X', '0x') });
    expect([chosen.state, chosen.ops, chosen.pair]).toEqual(['add', add(Ab, C2), { payments: 'A2b', control: 'C2' }]);
    expect(await review(chosen.ops as any, { release, ...has(A, C) })).toEqual([]);
    const last = step([A, C, Ab, C2], { release, paymentsAdapter: Ab.address });
    expect([last.state, last.ops]).toEqual(['remove', remove(A, C)]);
    expect(step([Ab, C2], { release, paymentsAdapter: Ab.address }).state).toBe('done');
    // From one adapter for payments to the other of the same anchor: C stays.
    const swap = step([A2, C2], { release, paymentsAdapter: Ab.address });
    expect(swap.ops).toEqual(add(Ab));
    expect(await review(swap.ops as any, { release, ...has(A2, C2) })).toEqual([]);
    const out = step([A2, C2, Ab], { release, paymentsAdapter: Ab.address });
    expect([out.state, out.ops]).toEqual(['remove', remove(A2)]);
    expect(await review(out.ops as any, { release, ...has(A2, C2, Ab) })).toEqual([]);
    const four = list(A2, Ab, C2, Cb);
    expect(() => step([], { release: four, paymentsAdapter: Ab.address })).toThrow(/2 pairs/);
    expect(step([], { release: four, paymentsAdapter: Ab.address, controlAdapter: Cb.address }).ops).toEqual(add(Ab, Cb));
    // The address says the anchor.
    expect(step([], { release: ALL, anchor: undefined, controlAdapter: C.address }).ops).toEqual(add(A, C));
    expect(() => step([], { release: four, paymentsAdapter: C2.address })).toThrow(/no pair/);
  });
  it('one pair on the list needs no choice', () => { expect(step([OLD], { release: list(OLD, A, C), anchor: undefined, updateLevel: 0 }).ops).toEqual(add(A, C)); });
});

describe('readKernelVerifiers', () => {
  const word = (a: string) => a.slice(2).padStart(64, '0');
  const answers = (raw: string) => { const asked: string[] = []; return { asked, evm: { getCode: async () => '0x' as const, call: async (_c: bigint, to: string, data: string) => { asked.push(`${to} ${data}`); return raw as `0x${string}`; } } }; };
  it('reads the four places of the kernel', async () => {
    const e = answers(`0x${word(A.address)}${word('0x0')}${word(C.address)}${word('0x0')}${'11'.repeat(128)}`);
    expect(await readKernelVerifiers(e.evm, CHAIN, K)).toEqual([A.address, C.address]);
    expect(e.asked).toEqual([`${K} ${kernelKeccak(new TextEncoder().encode('verifiers()')).slice(0, 10)}`]);
  });
  it.each(['0x', `0x${'00'.repeat(256)}`, `0x${'00'.repeat(32)}`, `0x${'ff'.repeat(256)}`])('refuses another answer (%#)', async (raw) => { await expect(readKernelVerifiers(answers(raw).evm, CHAIN, K)).rejects.toThrow(/verifiers\(\)/); });
});

describe('a further signer', () => {
  const vote = async (ops: Parameters<typeof change>[0], more: object, v: 'approve' | 'reject' = 'approve') => {
    const intent = await change(ops);
    const tx = pending(intent.account, intent.items);
    return checkCosigning(cosignData(tx, v), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: v, release: ALL, ...more }).then((s) => s.text.join('\n'), (e) => String(e.details?.rule ?? e.code));
  };
  it('says no yes to another partition or to a half, and reads the partition only for a yes to an added or a removed verifier', async () => {
    const asked: string[] = [];
    const partitionOf = async (a: string) => { asked.push(a); return 'BVN1'; };
    expect(await vote(add(A, C), { partitionOf })).toMatch(/You are about to sign/);
    expect(asked).toEqual([CONTROL]);
    expect(await vote(add(A9, C9), { partitionOf })).toBe('kernel_verifier_partition');
    expect(await vote(add(A), { partitionOf })).toBe('kernel_control_pair_incomplete');
    expect(await vote(add(C), { partitionOf, ...has(A) })).toMatch(/You are about to sign/);
    expect(await vote(add(A, C), {})).toBe('kernel_verifier_partition_unknown');
    expect(await vote(add(A, C), { partition: 'BVN2' })).toBe('kernel_verifier_partition');
    asked.length = 0;
    // Whether anything that lasts is left hangs on what the account has: without that a yes is refused (T-408).
    expect(await vote(remove(A, C), { partitionOf })).toBe('kernel_update_coming_unknown');
    expect(await vote(remove(A, C), { partitionOf, ...has(A, C, A2, C2) })).toMatch(/You are about to sign/);
    expect(await vote(remove(V1), { partitionOf, ...has(A9, C9, A, V1) })).toBe('kernel_control_pair_incomplete');
    expect(await vote(remove(V1), { partitionOf: async () => 'BVN2', ...has(A9, C9, A, V1) })).toMatch(/You are about to sign/);
    expect(asked).toEqual([CONTROL, CONTROL, CONTROL]);
    asked.length = 0;
    expect(await vote(add(A9, C9), { partitionOf }, 'reject')).toMatch(/a no to/);
    expect(asked).toEqual([]);
  });
  it('is told when nothing that stays can prove the change at the level that Accumulate runs, read only for a yes', async () => {
    const asked: string[] = [], at = (n: number | null) => ({ partition: 'BVN1', updateLevelOf: async (p: string) => { asked.push(p); return n; } });
    expect(await vote(add(A, C), { ...at(1), ...has(OLD) })).toBe('kernel_update_level');
    expect(await vote(add(A, C), { ...at(null), ...has(OLD) })).toBe('kernel_update_level_unknown');
    expect(await vote(add(A, C), { ...at(0), ...has(OLD) })).toMatch(/You are about to sign/);
    expect(await vote(add(A, C), { partitionOf: async () => 'BVN1', updateLevelOf: at(1).updateLevelOf, ...has(OLD) })).toBe('kernel_update_level');
    // Also for one that reads no partition itself: what stays may.
    await vote(add(V1), { partitionOf: async () => 'BVN1', updateLevelOf: at(1).updateLevelOf, ...has(OLD) });
    expect(asked).toEqual(['BVN1', 'BVN1', 'BVN1', 'BVN1', 'BVN1']);
    expect(await vote(add(A, C), { ...at(1), ...has(OLD) }, 'reject')).toMatch(/a no to/);
    expect(asked).toHaveLength(5);
  });
  it('execute.cosign hands on all that the check asks for', async () => {
    const intent = await change(add(A, C)), tx = pending(intent.account, intent.items), sent: string[] = [];
    const http = { defaults: { baseURL: 'https://g.example' }, post: async (url: string) => { sent.push(url); return { data: { sign_request_id: 's1', submit_url: '/v1/sign/s1/signature', signing_data: cosignData(tx, 'approve') } }; } };
    const cosign = (more: object) => new ExecuteResource(http as never, () => 'k').cosign({ accumTxHash: tx.txid, identity: ADI, signerUrl: SECOND.page, publicKey: SECOND.publicKey, sign: () => { sent.push('signed'); return 'ff'.repeat(64); }, release: ALL, ...more })
      .then(() => 'signed', (e) => String(e.details?.rule ?? e.code));
    const partitionOf = async () => 'BVN1', updateLevelOf = async () => 1;
    expect(await cosign({})).toBe('kernel_verifier_partition_unknown');
    expect(await cosign({ partition: 'BVN2' })).toBe('kernel_verifier_partition');
    expect(await cosign({ partitionOf, updateLevelOf, ...has(OLD) })).toBe('kernel_update_level');
    expect(await cosign({ partitionOf, paymentPartition: 'BVN2' })).not.toBe('signed');
    expect(sent).not.toContain('signed');
    expect(await cosign({ partitionOf })).toBe('signed');
  });
  it('a node that does not answer is no yes, and keeps nobody from a no', async () => {
    const down = async () => { throw Object.assign(new Error('x'), { code: 'KERNEL_ACCOUNT_UNREADABLE' }); };
    expect(await vote(add(A, C), { partitionOf: down })).toBe('KERNEL_ACCOUNT_UNREADABLE');
    expect(await vote(add(A, C), { partitionOf: down }, 'reject')).toMatch(/a no to/);
  });
});

describe('a new kernel account', () => {
  let world: World | undefined;
  afterEach(() => { world?.stop(); world = undefined; });
  it('is not opened, and nothing is signed, when the verifiers are for another partition than the identity', async () => {
    const w = world = new World();
    const client = await w.start();
    const open = () => openKernelAccounts(client, {
      identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1], pollMs: 5,
    });
    w.partition = 'BVN2';
    await expect(open()).rejects.toMatchObject({ code: 'KERNEL_PARTITION_DIFFERS', message: expect.stringMatching(/bvn1.*BVN2.*Nothing was signed/) });
    expect([w.signatures, w.log]).toEqual([0, []]);
    w.partition = 'BVN1';
    expect(await open()).toMatchObject([{ chain: 'base-sepolia', state: 'deployed' }]);
  });
});
