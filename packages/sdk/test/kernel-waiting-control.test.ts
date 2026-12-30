import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_MAX_WINDOW_S, KERNEL_RELEASE_WINDOW_AHEAD_S, buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent, kernelReviewRefuses, type KernelNextParams } from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';

/**
 * T-504. An account of statement version 4 whose change to the new pair was written before Accumulate's update is not lost: that change is still proven and run, until its window ends (T-498).
 * The block counts, not the date: the new rules begin with block B of the partition, and version 4 proves what was written up to block B - 2.
 */
const { A, A2, C2, OLD, V1, A9, C9 } = PAIRS, B = 2000, HOUR = 3600;
const add = (...v: { address: string; codeHash: string }[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash as `0x${string}` }));
let w: Moving;
beforeEach(async () => { w = await new Moving().start(); w.has = [OLD]; w.level = 2; w.turned = B; });
afterEach(() => { w.stop(); });
const params = (more: Partial<KernelNextParams> = {}): KernelNextParams => ({
  chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url }), accumulateRpc: w.url, release: RELEASE, anchor: A2.anchor, ...more,
});
const next = (more: Partial<KernelNextParams> = {}) => kernelNext(params(more));
const fleet = async (more: object = {}) => {
  const { chainId, kernel, control, anchor, ...rest } = params();
  return kernelFleet({ ...rest, anchors: [anchor!], accounts: [{ chainId, kernel, control }], ...more });
};
/** The change to the new pair, written in this block, with so many seconds left. */
const written = async (block: number, ends = 100 * HOUR, ops: object[] = add(A2, C2)) => { const e = await w.change(ops, ends); w.written = [...w.written, e]; w.blocks[e.hash] = block; return e; };

describe('version 4 only, after the level', () => {
  it.each([1, 2, 3])('a change that was written two blocks before level %i is waited for, and nobody is told to give the account up', async (level) => {
    w.level = level;
    const e = await written(B - 2), r = await next();
    expect(r).toMatchObject({ state: 'add', ready: false, spec: null, waitsFor: null, updateLevel: level, waits: [{ why: 'execution', txHash: e.hash, block: B - 2, rulesFrom: B }] });
    expect(r.waits).toHaveLength(1);
    expect(r.waits[0]).not.toHaveProperty('short');
    // The first line stands alone in the answer of the command line.
    expect(r.say[0]).toMatch(new RegExp(`^Not yet, and do not give the account up: the change ${e.hash} .*written in block 1998 of partition BVN1.*new rules began there with block 2000.*A4 proves what was written up to block 1998.*until 20.*Make no new account.*send nothing to the account and sign no payment`));
    expect(r.say[0]).toMatch(/if the prover has kept the state of that block\. That is not seen from here: ask CERTEN/);
    expect(r.say.join(' ')).not.toMatch(/Make a new kernel account|is lost|is safe/);
    expect((await fleet()).rows[0]).toMatchObject({ state: 'running', pair: 'coming', change: 'add', spec: null });
  });
  it('when it has run, the pair is seated and only version 4 is left to be removed', async () => {
    await written(B - 2); ran(w, [OLD, A2, C2]);
    expect(await next()).toMatchObject({ state: 'remove', ready: true });
    expect((await fleet()).rows[0]).toMatchObject({ state: 'sign', pair: 'seated', toRemove: [expect.stringMatching(/^A4 \(0xd4/)] });
  });
  it.each([B - 1, B, B + 1, B + 500])('written in block %i it is too late: lost, with both blocks named', async (block) => {
    const e = await written(block);
    await expect(next()).rejects.toMatchObject({
      code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(new RegExp(`${e.hash} has all its signatures and never runs: it was written in block ${block} of partition BVN1, and the new rules began there with block 2000`)),
      details: { changes: [{ txHash: e.hash, why: 'too_late', block, rulesFrom: B }] },
    });
    expect((await fleet()).rows[0]).toMatchObject({ state: 'refused', pair: 'lost', code: 'KERNEL_UPDATE_PASSED' });
  });
  it('past its notAfter it is over, although it was written in time', async () => {
    const e = await written(B - 50, -5);
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(new RegExp(`${e.hash} had all its signatures and did not run before its window ended at .*cannot run any more`)), details: { changes: [{ why: 'ran_out' }] } });
  });
  it('one that still waits for a signature comes too late: nobody is to sign it further', async () => {
    const e = w.signed(await w.change(add(A2, C2), 50 * HOUR));
    w.waiting = [e];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/waits on .* for more signatures.*let nobody sign it further/), details: { changes: [{ txHash: e.hash, why: 'unsigned' }] } });
  });
  it('with no change at all it says that it looked, and found none', async () => {
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/On acc:\/\/harbor\.acme\/control is no change of this kernel that was written before that and can still run/), details: { changes: [] } });
    // The step alone sees no change that waits, and says so.
    expect(() => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: [OLD.address], release: RELEASE, partition: 'BVN1', anchor: A2.anchor, updateLevel: 2 })).toThrow(/still waits was not looked at here/);
  });
  it('one of an earlier epoch, or that a stranger wrote about, is none', async () => {
    await written(B - 50); w.epoch++;
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', details: { changes: [] } });
  });
  it('a change in time that leaves the account without a verifier that proves does not save it, nor one that the kernel refuses', async () => {
    const again = { ...OLD, address: `0x${'d5'.repeat(20)}`, name: 'A4b' };
    const release = { ...RELEASE, chains: { [MOVING.chainId]: { ...RELEASE.chains[MOVING.chainId]!, verifiers: [...RELEASE.chains[MOVING.chainId]!.verifiers, again] } } };
    await written(B - 50, 100 * HOUR, add(again));
    await expect(next({ release })).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', details: { changes: [{ why: 'other' }] } });
    w.written = []; await written(B - 50, 100 * HOUR, add(OLD));
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', details: { changes: [{ why: 'cannot_run' }] } });
    w.written = []; await written(B - 50, 100 * HOUR, add({ ...A2, codeHash: `0x${'77'.repeat(32)}` }, C2));
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', details: { changes: [{ why: 'cannot_run' }] } });
  });
  it('another pair than the one asked for saves the account too, and is told as another one', async () => {
    const e = await written(B - 2, 100 * HOUR, add(A, PAIRS.C)), r = await next();
    expect(r).toMatchObject({ ready: false, waits: [{ why: 'different', txHash: e.hash, block: B - 2 }], differing: [{ txHash: e.hash }] });
    expect(r.say[0]).toMatch(/do not give the account up.*not the change that would come now/);
  });
  it('one with something in it that this SDK does not write is not called safe', async () => {
    const e = await w.changeAfter(add(A2, C2), '99'.repeat(32));
    w.written = [e]; w.blocks[e.hash] = B - 50;
    const r = await next();
    expect(r).toMatchObject({ ready: false, waits: [{ why: 'different' }] });
    expect(r.say[0]).toMatch(/whether the verifiers take it is not known: it runs only after payment/);
    expect((await fleet()).rows[0]).toMatchObject({ state: 'waiting', pair: 'missing' });
  });
  it('says when little is left of the window', async () => {
    await written(B - 2, 5 * HOUR + 60);
    const r = await next();
    expect(r.waits[0]).toMatchObject({ short: true });
    expect(r.say[0]).toMatch(/Only about 5 hours are left: have it proven and run first/);
  });
  it('beside an adapter for changes of control alone it is waited for too, and not a proof of a special kind', async () => {
    w.has = [OLD, C2];
    const e = await written(B - 2, 100 * HOUR, add(A2)), r = await next();
    expect(r).toMatchObject({ waitsFor: null, ready: false, waits: [{ why: 'execution', txHash: e.hash, rulesFrom: B }] });
    expect(r.waits).toHaveLength(1);
    w.blocks[e.hash] = B - 1;
    expect((await next()).waits.map((x) => x.why)).toEqual(['special_proof', 'execution']);
  });
  it('got ready for a move to another partition: the same', async () => {
    const e = await written(B - 2, 100 * HOUR, add(A9, C9));
    expect(await next({ movingTo: 'BVN2', anchor: A9.anchor })).toMatchObject({ state: 'add', ready: false, waits: [{ why: 'execution', txHash: e.hash }] });
  });
});

describe('what cannot be read is said, and nothing is made of it', () => {
  const unread: [string, () => void][] = [
    ['no receipt', () => { w.alter = (r, q) => { if (q.query?.entry) delete r.receipt; return r; }; }],
    ['the entry is not found', () => { w.alter = (r, q) => (q.query?.entry ? undefined : r); }],
    ['a receipt of another entry', () => { w.alter = (r, q) => { if (q.query?.entry) r.receipt.start = '00'.repeat(32); return r; }; }],
    ['a block of another partition', () => { w.alter = (r, q) => { if (q.query?.entry) r.receipt.partition = 'BVN3'; return r; }; }],
    ['a ledger that names no block', () => { w.activations = [{ version: 'v2-kourou', kourouPatch: 2 }]; }],
  ];
  it.each(unread)('%s: neither lost nor safe', async (_what, set) => {
    const e = await written(B - 2); set();
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(new RegExp(`${e.hash} has all its signatures and has not run.*not known.*Do not give the account up`)) });
    expect((await fleet()).rows[0]).toMatchObject({ state: 'unread', pair: 'unknown' });
  });
  it('the block in which it was first seen is not taken for that in which it was written', async () => {
    const e = await written(B + 3);
    await expect(next()).rejects.toMatchObject({ details: { changes: [{ txHash: e.hash, why: 'too_late', block: B + 3 }] } });
  });
  it('entries that cannot be read: do not give the account up', async () => {
    w.empty = 'chain';
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/Do not give the account up on this/) });
  });
  it('two nodes have to say the same blocks; for a loss both have to say them', async () => {
    const e = await written(B - 2), other = await new Moving().start();
    try {
      Object.assign(other, { has: [OLD], turned: B, written: [e], blocks: { [e.hash]: B - 2 } });
      const both = { secondAccumulateRpc: 'https://second.example', fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? other.url : u, i)) as typeof fetch };
      expect((await next(both)).say[0]).toMatch(/both say these blocks/);
      other.blocks[e.hash] = B - 1;
      await expect(next(both)).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/says block 1998.*says block 1999/) });
      w.blocks[e.hash] = B - 1; other.written = [];
      await expect(next(both)).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
    } finally { other.stop(); }
  });
});

describe('before the level', () => {
  beforeEach(() => { w.level = 0; });
  it('the deadline is the block in which the change is written, and not the run', async () => {
    const r = await next();
    expect(r.deadline).toMatch(/^Have it RUN before KourouPatch1 comes on partition BVN1\. At the least everybody has to have signed it, so that it is written on Accumulate 2 blocks or more before that/);
  });
  it('a written change says in which block, and from which block on the level does it no harm', async () => {
    const e = await written(1234), r = await next();
    expect(r.waits).toEqual([{ why: 'execution', txHash: e.hash, account: MOVING.control, until: expect.any(Number), block: 1234, provable: true }]);
    expect(r.say[0]).toMatch(/written in block 1234 of partition BVN1\. Should KourouPatch1 come there before it has run, it can still be proven through A4, if KourouPatch1 begins with block 1236 or a later one/);
    expect((await fleet()).pairs).toEqual({ seated: 0, coming: 1, contested: 0, missing: 0, lost: 0, unknown: 0, none: 0 });
    w.alter = (x, q) => { if (q.query?.entry) delete x.receipt; return x; };
    const blind = await next();
    expect(blind.waits[0]).not.toHaveProperty('block');
    expect(blind.notes.join(' ')).toMatch(/In which block .* was written is not known/);
    expect((await fleet()).pairs).toMatchObject({ coming: 0, unknown: 1 });
  });
  it('one that waits for signatures says until when the last one counts, and that its window is short', async () => {
    w.waiting = [w.signed(await w.change(add(A2, C2), 3 * HOUR + 60))];
    const r = await next();
    expect(r.waits[0]).toMatchObject({ why: 'signatures', short: true });
    expect(r.say[0]).toMatch(/last signature has to be there 2 blocks or more before KourouPatch1 comes.*Only about 3 hours are left of its window/);
    expect((await fleet()).pairs.missing).toBe(1);
  });
  it('the pair beside version 4 is moved, although the removal still waits: a gate can be read from it', async () => {
    w.has = [OLD, A2, C2];
    const f = await fleet();
    expect(f.rows[0]).toMatchObject({ state: 'waiting', change: 'remove', pair: 'seated', toRemove: [expect.stringMatching(/^A4 /)] });
    expect(f).toMatchObject({ left: 1, toRemove: 1, pairs: { seated: 1, missing: 0 } });
    w.has = [OLD];
    expect(await fleet()).toMatchObject({ toRemove: 0, pairs: { seated: 0, missing: 1 } });
    w.has = [V1];
    expect((await fleet({ release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: RELEASE.chains[MOVING.chainId]!.verifiers } } } })).pairs).toMatchObject({ lost: 1 });
    w.level = 2; w.has = [A2, C2];
    expect(await fleet()).toMatchObject({ left: 0, toRemove: 0, pairs: { seated: 1 } });
  });
});

describe('the window', () => {
  const evm = { getCode: async () => '0x6080' as const, call: async () => `0x${'1'.padStart(64, '0')}` as const };
  it('the change that kernelNext gives has just under seven days, and the verifiers take it', async () => {
    const r = await next({ voidPayments: true }).catch(() => null);
    expect(r).toBeNull();
    w.level = 0;
    const { spec, say } = await next(), now = Math.floor(Date.now() / 1000);
    expect(spec).toMatchObject({ windowSeconds: KERNEL_RELEASE_WINDOW_AHEAD_S });
    expect(say.join(' ')).toMatch(/just under 7 days/);
    const leg = (await buildKernelIntent({ ...spec!, evm, now })).legs[0]!;
    expect(Number(leg.notAfter)).toBe(now + 7 * 86_400 - 3600);
    expect(Number(leg.notAfter - leg.notBefore)).toBeLessThan(KERNEL_MAX_WINDOW_S);
    // An end that is named goes before it, and without either it stays 24 hours.
    expect(Number((await buildKernelIntent({ ...spec!, evm, now, notAfter: now + 500 })).legs[0]!.notAfter)).toBe(now + 500);
    const { windowSeconds: _none, ...plain } = spec!;
    expect(Number((await buildKernelIntent({ ...plain, evm, now })).legs[0]!.notAfter)).toBe(now + 86_400);
    for (const windowSeconds of [0, -1, 1.5, 7 * 86_400, '9' as never]) await expect(buildKernelIntent({ ...plain, evm, now, windowSeconds })).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID' });
  });
  it('no signature is let through after the level, and the refusal does not call a written change lost', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: add(A2, C2) }] });
    const f = reviewKernelIntent(intent, { release: RELEASE, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 1, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [OLD.address] } });
    expect(kernelReviewRefuses(f)).toBe(true);
    expect(f.find((x) => x.rule === 'update_level')!.message).toMatch(/must not be signed now; one that had all its signatures before can still run/);
  });
});
