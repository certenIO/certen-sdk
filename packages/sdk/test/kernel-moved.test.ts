import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PARTITION_MOVED, buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent } from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';

/** T-333: Accumulate has moved the account to BVN2. What it has of light-client verifiers reads BVN1, and proves nothing that it does on BVN2. */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
const step = (has: { address: string }[], more: object = {}) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: has.map((v) => v.address), release: RELEASE, partition: 'BVN2', updateLevel: 2, ...more });
const why = (has: { address: string }[], more: object = {}) => { try { step(has, more); return null; } catch (e) { return e as { code: string; message: string; details: unknown }; } };

describe('a moved account whose verifiers all read the old partition', () => {
  it.each([['the pair', [A, C]], ['two pairs', [A, C, A2, C2]], ['version 4', [OLD]], ['version 4 and the pair', [OLD, A, C]]])('%s: refused by name at every level, and offered no change', (_n, has) => {
    for (const updateLevel of [null, 0, 1, 2, 3]) {
      const e = why(has, { updateLevel })!;
      expect([updateLevel, e?.code]).toEqual([updateLevel, KERNEL_PARTITION_MOVED]);
      expect(e.message).toMatch(/on partition BVN2.*reads BVN1.*none of them can prove a change of its verifiers, nor a payment.*ask a second one/);
      expect(e.details).toEqual({ partition: 'BVN2', verifiers: has.map((v) => v.address), reads: ['BVN1'] });
    }
  });
  it.each([['no pair', [A, C]], ['two pairs', [A, C, A9, C9, { ...A9, address: `0x${'98'.repeat(20)}`, anchor: `0x${'97'.repeat(20)}` }, { ...C9, address: `0x${'99'.repeat(20)}`, anchor: `0x${'97'.repeat(20)}` }]]])('is said also when the list has %s for the new partition', (_n, rows) => {
    expect(why([A, C], { release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: rows } } } })!.code).toBe(KERNEL_PARTITION_MOVED);
  });
  it('gives the account up only on the word of two nodes', () => {
    expect(why([A, C], { partitionFrom: ['one.example', 'two.example'] })!.message).toMatch(/one\.example and two\.example both say so: only Accumulate can help/);
    expect(why([A, C], { partitionFrom: ['one.example', 'one.example'] })!.message).toMatch(/Do not give it up on the answer of one/);
  });
  it('is not said of an account that has not moved, nor of a list that names no partition', () => {
    expect(why([A, C], { partition: 'bvn1', anchor: A2.anchor })).toBeNull();
    const rows = Object.values(PAIRS).map((v) => (v === OLD ? { address: OLD.address, codeHash: OLD.codeHash, name: OLD.name } : v));
    expect(why([OLD], { updateLevel: 0, release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: rows } } } })).toBeNull();
  });
});

describe('a moved account with somebody who can still prove', () => {
  it('names that one, and does not count the others', () => {
    const s = step([OLD, V1]);
    expect([s.state, s.waitsFor]).toEqual(['add', null]);
    const said = s.say.join('\n');
    expect(said).toMatch(/V1 \(0x(b1)+\) proves it\./);
    expect(said).toMatch(/A4 \(0x(d4)+\) reads partition BVN1, and the account is on BVN2: it proves nothing/);
    expect(said).not.toMatch(/The verifiers that the account has now prove it|has to have RUN before|never work at the same time/);
  });
  it('with no room for the new pair: what reads elsewhere goes first, together, and never the one that can prove', async () => {
    const s = step([A, C, V1]);
    expect([s.state, s.waitsFor, s.ops]).toEqual(['clear', null, [{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }]]);
    expect(s.say.join('\n')).toMatch(/removes A and C together, to make room for A9 and C9[^]*V1 \(0x(b1)+\) proves it[^]*the next change adds A9 and C9/);
    expect(step([V1]).ops.map((o) => o.addr)).toEqual([A9.address, C9.address]);
  });
  it('with no room and nothing that reads elsewhere: names what may go, which is never the last that can prove', () => {
    const X = { address: `0x${'5e'.repeat(20)}` };
    expect(why([OLD, V1, X], { partition: 'BVN1', anchor: A2.anchor, updateLevel: 2 })!.message).toMatch(new RegExp(`Remove one of these in a change of its own first, and nothing else: A4 \\(${OLD.address}\\) and V1 \\(${V1.address}\\) and ${X.address}\\.`));
    expect(why([A, C, OLD], { partition: 'BVN1', anchor: A2.anchor, updateLevel: 0 })!.message).toMatch(/None of them can go now/);
  });
  it('judges the level by those that read this partition alone', async () => {
    // A of the old partition would prove as usual at KourouPatch2; C9 does only without results.
    expect(step([A, C9]).waitsFor).toBe('special_proof');
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: [{ kind: 'add', addr: A9.address, codeHash: A9.codeHash }] }] } as never);
    const said = (has: { address: string }[]) => reviewKernelIntent(k, { release: RELEASE, partition: 'BVN2', paymentPartition: 'BVN2', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) } }).map((f) => f.message).join('\n');
    expect(said([A, C9])).toMatch(/gives no results|without results/);
    expect(said([V1, C9])).not.toMatch(/gives no results|without results/);
  });
  it('removes the old ones through the pair of the new partition', () => {
    const s = step([A, C, A9, C9]);
    expect([s.state, s.waitsFor, s.ops.map((o) => o.addr)]).toEqual(['remove', null, [A.address, C.address]]);
    expect(s.say.join('\n')).toMatch(/they prove nothing that the account does there/);
  });
});

describe('from start to end', () => {
  let w: Moving;
  beforeEach(async () => { w = await new Moving().start(); w.partitions['acc://harbor.acme'] = 'BVN2'; });
  afterEach(() => { w.stop(); });
  const evm = () => kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url });
  it('two nodes that name different partitions: no change is offered, and the account is not given up', async () => {
    const other = await new Moving().start();
    try {
      ran(w, [V1]); ran(other, [V1]);
      // The host is what tells two nodes apart, so one of them is asked under another name.
      const p = { chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, secondAccumulateRpc: 'https://second.example', release: RELEASE, anchors: [A2.anchor],
        fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? other.url : u, i)) as typeof fetch };
      await expect(kernelNext(p)).rejects.toMatchObject({ code: 'KERNEL_PARTITION_UNKNOWN', message: expect.stringMatching(/on partition BVN2.*says BVN1/) });
      other.partitions['acc://harbor.acme'] = 'BVN2';
      expect((await kernelNext(p)).spec!.legs[0]!.ops.map((o) => o.addr)).toEqual([A9.address, C9.address]);
      other.silent = 1;
      expect((await kernelNext(p)).say.join('\n')).toMatch(/second Accumulate node did not say which partition/);
    } finally { other.stop(); }
  });
  it('kernelNext refuses, and the fleet shows the account as refused', async () => {
    const p = { evm: evm(), accumulateRpc: w.url, release: RELEASE };
    await expect(kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, ...p })).rejects.toMatchObject({ code: KERNEL_PARTITION_MOVED });
    const fleet = await kernelFleet({ accounts: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control }], ...p } as never);
    expect(JSON.stringify(fleet, (_k, v) => (typeof v === 'bigint' ? `${v}` : v))).toMatch(/"state":"refused","code":"KERNEL_PARTITION_MOVED"/);
  });
  it('the review refuses a change that nothing can prove, and says who reads what', async () => {
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: evm(), legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: [A9, C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })) }] } as never);
    const refused = (partition: string, has: { address: string }[]) => reviewKernelIntent(k, { release: RELEASE, partition, paymentPartition: partition, updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) } })
      .filter((f) => f.level === 'refuse').map((f) => f.message);
    expect(refused('BVN2', [A, C])).toEqual([expect.stringMatching(/on partition BVN2, and A reads BVN1, C reads BVN1: nothing that kernel 0x(ab)+ has can prove this change/)]);
    expect(refused('BVN2', [V1])).toEqual([]);
  });
  const lost = (more: object) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, release: RELEASE, ...more }).then(() => { throw new Error('not refused'); }, (e) => e as { code: string; message: string });
  it('that only Accumulate can help is said on the word of two nodes, and one node named twice is one', async () => {
    const other = await new Moving().start(); other.partitions['acc://harbor.acme'] = 'BVN2';
    try {
      for (const more of [{}, { secondAccumulateRpc: w.url }, { secondAccumulateRpc: `${w.url}/v3` }]) {
        const e = await lost(more);
        expect(e.code).toBe(KERNEL_PARTITION_MOVED);
        expect(e.message).toMatch(/Do not give it up on the answer of one/);
        expect(e.message).not.toMatch(/both say so/);
      }
      const two = await lost({ secondAccumulateRpc: 'https://second.example', fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? other.url : u, i)) as typeof fetch });
      expect(two.message).toMatch(/127\.0\.0\.1:\d+ and second\.example both say so: only Accumulate can help/);
      // Where nothing is refused, the answer names the nodes that it rests on: the same one twice is one.
      w.partitions = {}; ran(w, [A2, C2]);
      for (const more of [{}, { secondAccumulateRpc: w.url }, { secondAccumulateRpc: `${w.url}/v3` }]) {
        expect((await kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, release: RELEASE, anchors: [A2.anchor], ...more })).nodes).toEqual([new URL(w.url).host]);
      }
    } finally { other.stop(); }
  });
  it('the review does not count a verifier that the change itself removes', async () => {
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: evm(), legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: [{ kind: 'remove', addr: V1.address }] }] } as never);
    const said = (has: { address: string }[]) => reviewKernelIntent(k, { release: RELEASE, partition: 'BVN2', paymentPartition: 'BVN2', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) } }).filter((f) => f.rule === 'verifier_partition');
    expect(said([A, C, V1])).toMatchObject([{ level: 'refuse', message: expect.stringMatching(/A reads BVN1, C reads BVN1: nothing that kernel 0x(ab)+ has after this change can prove this change/) }]);
    expect(said([A9, C9, V1])).toEqual([]);
  });
  it('the second node is asked where the payment account is too, whichever of the two is wrong', async () => {
    const other = await new Moving().start(), PAY = 'acc://pay.acme/kernel';
    try {
      for (const x of [w, other]) { x.partitions = {}; x.account = PAY; ran(x, [A2, C2]); }
      const ask = (first: Moving, second: string) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, account: PAY, evm: evm(), accumulateRpc: first.url, secondAccumulateRpc: 'https://second.example', release: RELEASE, anchors: [A2.anchor],
        fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? second : u, i)) as typeof fetch });
      expect((await ask(w, other.url)).state).toBe('done');
      other.partitions['acc://pay.acme'] = 'BVN2';
      await expect(ask(w, other.url)).rejects.toMatchObject({ code: 'KERNEL_PARTITION_UNKNOWN', message: expect.stringMatching(/pay\.acme\/kernel is on partition BVN1.*says BVN2/) });
      await expect(ask(other, w.url)).rejects.toMatchObject({ code: 'KERNEL_PARTITION_UNKNOWN', message: expect.stringMatching(/pay\.acme\/kernel is on partition BVN2.*says BVN1/) });
      // Nobody else to ask: it is refused, and said to be the word of one.
      await expect(ask(other, 'http://127.0.0.1:1')).rejects.toMatchObject({ code: 'KERNEL_TWO_PARTITIONS', message: expect.stringMatching(/second Accumulate node did not say which partition/) });
      w.partitions['acc://pay.acme'] = 'BVN2';
      await expect(ask(other, w.url)).rejects.toMatchObject({ code: 'KERNEL_TWO_PARTITIONS' });
    } finally { other.stop(); }
  });
});
