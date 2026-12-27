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
  it('is made ready before the move, step by step: add, ready, moved, remove; and whoever signs with the context is told on whose word', async () => {
    const at = `${MOVING.chainId}:${MOVING.kernel}`;
    const next = (more: object = {}) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, release: RELEASE, movingTo: 'BVN2', ...more });
    w.partitions['acc://harbor.acme'] = 'BVN1'; ran(w, [A, C]);
    const first = await next();
    expect([first.ready, first.state, first.context.partition, first.context.movingTo, first.spec!.legs[0]!.ops.map((o) => o.addr)]).toEqual([true, 'add', 'BVN1', 'BVN2', [A9.address, C9.address]]);
    const k = await buildKernelIntent({ ...first.spec!, evm: evm() } as never);
    const found = reviewKernelIntent(k, { ...first.context, release: RELEASE, updateLevel: first.updateLevel });
    expect(found.filter((f) => f.level === 'refuse')).toEqual([]);
    expect(found.filter((f) => f.rule === 'verifier_partition').map((f) => f.message)).toEqual([expect.stringMatching(/A9 .*nothing until Accumulate has moved the account to BVN2/), expect.stringMatching(/C9 /)]);
    ran(w, [A, C, A9, C9]);
    const ready = await next();
    expect([ready.ready, ready.state, ready.spec]).toEqual([false, 'done', null]);
    w.partitions['acc://harbor.acme'] = 'BVN2';
    const there = await next();
    expect([there.ready, there.state, 'movingTo' in there.context, there.context.currentVerifiers[at]!.length, there.spec!.legs[0]!.ops.map((o) => o.addr)]).toEqual([true, 'remove', false, 4, [A.address, C.address]]);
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
});

describe('before Accumulate moves an account (movingTo)', () => {
  const at1 = (has: { address: string }[], more: object = {}) => step(has, { partition: 'BVN1', movingTo: 'BVN2', ...more });
  const no = (has: { address: string }[], more: object = {}) => why(has, { partition: 'BVN1', movingTo: 'BVN2', ...more })!;
  const adds = [A9, C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash }));

  it('adds the pair of the other partition beside the one that works, and says by when and on whose word', () => {
    const s = at1([A, C]);
    expect([s.state, s.waitsFor, s.ops, s.pair]).toEqual(['add', null, adds, { payments: A9.name, control: C9.name }]);
    expect(s.deadline).toMatch(/has to have RUN before Accumulate moves the account: signed is not enough/);
    expect(s.say.join('\n')).toMatch(/adds A9 and C9, which read partition BVN2, beside what the account has for BVN1[^]*no chain says so[^]*Remove nothing/);
    expect(at1([A, C, C9]).ops).toEqual([adds[0]]);
  });
  it('is ready when both pairs are there, and after the move the old pair goes', () => {
    const s = at1([A, C, A9, C9]);
    expect([s.state, s.waitsFor, s.ops]).toEqual(['done', null, []]);
    expect(s.say.join('\n')).toMatch(/Ready for the move[^]*what it has for BVN1 pays as before[^]*ask again without a partition to move to: the next change removes what reads BVN1/);
    // there now: the wish to move changes nothing any more
    const after = step([A, C, A9, C9], { movingTo: 'bvn2' });
    expect(after).toEqual(step([A, C, A9, C9]));
    expect([after.state, after.waitsFor, after.ops.map((o) => o.addr)]).toEqual(['remove', null, [A.address, C.address]]);
  });
  it('without the word of a move, the pair of the other partition would go: the step says to keep it if a move comes', () => {
    const s = step([A, C, A9, C9], { partition: 'BVN1', anchor: A.anchor });
    expect(s.ops.map((o) => o.addr)).toEqual([A9.address, C9.address]);
    expect(s.say.join('\n')).toMatch(/If Accumulate is about to move the account[^]*do not make this change[^]*--moving-to/);
  });
  it('waits for the level as every change does', () => {
    expect(at1([A, C], { updateLevel: null }).waitsFor).toBe('update_unknown');
    expect(at1([A, C], { updateLevel: 1 }).waitsFor).toBe('update');
    expect(at1([C], { updateLevel: 2 }).waitsFor).toBe('special_proof');
    expect(at1([OLD], { updateLevel: 0 }).waitsFor).toBeNull();
    expect(no([OLD], { updateLevel: 2 }).code).toBe('KERNEL_UPDATE_PASSED');
    expect(at1([OLD, A9, C9], { updateLevel: 0 }).say.join('\n')).toMatch(/prove nothing before KourouPatch2 runs on partition BVN2: do not let the account be moved before that/);
  });
  it('makes room only by what the account can do without until the move', () => {
    const m = no([OLD, A, C]).message;
    expect(m).toMatch(new RegExp(`Remove one of these in a change of its own first, and nothing else: A4 \\(${OLD.address}\\)\\.`));
    expect(no([A, C, A2, C2]).message).toMatch(/None of them can go now/);
  });
  it('is refused for an account that has moved already, and for a partition that the list has no pair for', () => {
    expect(why([A, C], { partition: 'BVN2', movingTo: 'BVN2' })!.code).toBe(KERNEL_PARTITION_MOVED);
    expect(why([A9, C9], { partition: 'BVN1', movingTo: 'BVN2' })!.code).toBe(KERNEL_PARTITION_MOVED);
    expect(no([A, C], { movingTo: 'BVN7' }).message).toMatch(/no pair of adapters for partition BVN7/);
  });
  it('is signed only by who says it too: the review refuses the pair without the word, and with it says what it rests on', async () => {
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: at1([A, C]).ops }] } as never);
    const found = (more: object) => reviewKernelIntent(k, { release: RELEASE, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A.address, C.address] }, ...more })
      .filter((f) => f.rule === 'verifier_partition').map((f) => f.level);
    expect(found({})).toEqual(['refuse', 'refuse']);
    expect(found({ movingTo: 'BVN3' })).toEqual(['refuse', 'refuse']);
    expect(found({ movingTo: 'BVN2' })).toEqual(['warn', 'warn']);
  });
});
