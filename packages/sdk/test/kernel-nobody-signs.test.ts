import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent } from '../src/index.js';
import { changeProof, releaseRows } from '../src/kernel/partition.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';

/** T-337: the validators were stopped on 26 December. A verifier for which they signed is still in some accounts, and proves nothing: the release list says so beside its rows (`nobodySigns`). */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
const chain = RELEASE.chains[MOVING.chainId]!;
const STOPPED = { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [V1.address] } } };
const step = (has: { address: string }[], more: object = {}) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: has.map((v) => v.address), release: STOPPED, partition: 'BVN1', anchor: A2.anchor, updateLevel: 2, ...more });
const why = (has: { address: string }[], more: object = {}): any => { try { step(has, more); return null; } catch (e) { return e; } };

describe('an account that has only a verifier for which nobody signs any more', () => {
  it('is told at every level that nobody can move it and that a new account is the way', () => {
    for (const updateLevel of [null, 0, 1, 2, 3]) {
      const e = why([V1], { updateLevel });
      expect([updateLevel, e?.code]).toEqual([updateLevel, 'KERNEL_NOBODY_SIGNS']);
      expect(e.message).toMatch(/has only V1, and nobody signs for V1 \(0x(b1)+\) any more.*by anybody, CERTEN included.*send nothing to it\. Make a new kernel account/);
    }
  });
  it('is said also where the list has no pair, and where the mark has no row of its own', () => {
    expect(why([V1], { release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: [V1], nobodySigns: [V1.address.toUpperCase().replace('0X', '0x')] } } } }).code).toBe('KERNEL_NOBODY_SIGNS');
    expect(why([V1], { release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: [A2, C2], nobodySigns: [V1.address] } } } }).code).toBe('KERNEL_NOBODY_SIGNS');
  });
  it('a list that marks it neither way counts it as one that nobody signs for: the validators are off', () => {
    const plain = { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: chain.verifiers } } }, signed = { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: chain.verifiers, somebodySigns: [V1.address] } } };
    expect(why([V1], { release: plain }).code).toBe('KERNEL_NOBODY_SIGNS');
    expect(why([V1, OLD], { release: plain, updateLevel: 2 }).code).toBe('KERNEL_UPDATE_PASSED');
    expect(step([V1], { release: signed })).toMatchObject({ state: 'add', waitsFor: null, unsigned: [] });
    expect([plain, signed, STOPPED].map((r) => [0, 1, 2, 3].map((n) => changeProof(releaseRows(r, MOVING.chainId), [V1.address], n)))).toEqual([Array(4).fill('never'), Array(4).fill('proves'), Array(4).fill('never')]);
  });
  it('one whose mark cannot be read is refused', () => {
    for (const nobodySigns of [V1.address, ['V1'], [7], {}]) expect(why([V1], { release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns } } } }).code, JSON.stringify(nobodySigns)).toBe('KERNEL_RELEASE_MALFORMED');
  });
});

describe('a list that marks a verifier of the pair to move to', () => {
  const marking = (...v: { address: string }[]) => ({ release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: v.map((x) => x.address) } } } });
  it('gives nothing to move to: refused by name, whatever the account has, and never "done"', () => {
    const stranger = { address: `0x${'66'.repeat(20)}` };
    for (const has of [[A, C], [A2, C2, V1], [A2, C2, stranger], [stranger]]) {
      for (const bad of [[A2], [C2], [A2, C2]]) {
        expect(why(has, marking(...bad))).toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(new RegExp(`nobody signs for ${bad.map((x) => `${x.name} \\(${x.address}\\)`).join(' and ')} any more, and has no other pair for partition BVN1`)) });
      }
    }
  });
  it('leaves the other pair, which needs no anchor then', () => {
    expect(step([OLD], { ...marking(A2), anchor: undefined, updateLevel: 2 - 2 }).pair).toEqual({ payments: 'A', control: 'C' });
  });
});

describe('beside others it is held and never able', () => {
  it('beside version 4: a deadline before KourouPatch1, and given up after it', () => {
    expect(step([V1, OLD], { updateLevel: 0 })).toMatchObject({ state: 'add', waitsFor: null, deadline: expect.stringMatching(/has to have RUN before KourouPatch1/), others: [expect.stringMatching(/^V1/)], unsigned: [expect.stringMatching(/^V1/)] });
    expect(step([V1, OLD], { updateLevel: 0 }).say.join('\n')).toMatch(/A4 \(0x(d4)+\) proves it\.[^]*V1 \(0x(b1)+\), for which nobody signs any more, and keeps it: it proves nothing/);
    expect(why([V1, OLD], { updateLevel: 2 })).toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/only A4 .*, and nobody signs for V1/) });
  });
  it('beside verifiers of another partition: moved, and it is no way out', () => {
    expect(why([V1, A, C], { partition: 'BVN2', anchor: undefined })).toMatchObject({ code: 'KERNEL_PARTITION_MOVED', message: expect.stringMatching(/C \(0x(c1)+\) reads BVN1, and nobody signs for V1 .*none of them can prove/) });
  });
  it('beside a pair: the pair has to prove the removal, and at the end it is said and not called trusted', () => {
    const s = step([V1, OLD, A2, C2]);
    expect(s.state).toBe('remove');
    expect(s.say.join('\n')).toMatch(/has to be proven through A2/);
    expect(s.say.join('\n')).not.toMatch(/stays too and can prove it|for which the validators sign/);
    const done = step([V1, A2, C2]);
    expect([done.state, done.say.join('\n')]).toEqual(['done', expect.stringMatching(/nobody signs any more[^]*remove it in a change of its own/)]);
    expect(done.say[0]).not.toContain('still trusts');
  });
  it('is what makes room, and is not the one that is kept for it', () => {
    expect(why([A, C, V1]).message).toMatch(new RegExp(`nothing else: V1 \\(${V1.address}\\)\\.$`));
  });
  it('changeProof knows it', () => {
    for (const level of [0, 1, 2, 3]) expect(changeProof([{ ...V1, nobodySigns: true } as never], [V1.address], level)).toBe('never');
  });
});

describe('from the chain', () => {
  let w: Moving;
  beforeEach(async () => { w = await new Moving().start(); });
  afterEach(() => { w.stop(); });
  const evm = () => kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url });
  const at = { chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control };
  it('kernelNext refuses by name, and the fleet shows the account as refused with these words', async () => {
    ran(w, [V1]);
    const p = { evm: evm(), accumulateRpc: w.url, release: STOPPED, anchors: [A2.anchor] };
    await expect(kernelNext({ ...at, ...p })).rejects.toMatchObject({ code: 'KERNEL_NOBODY_SIGNS' });
    const f = await kernelFleet({ accounts: [at], ...p });
    expect(f.rows[0]).toMatchObject({ state: 'refused', code: 'KERNEL_NOBODY_SIGNS', say: [expect.stringMatching(/Make a new kernel account/)], spec: null });
    expect(f.notices).toEqual([]);
    ran(w, [A2, C2, V1]);
    const g = await kernelFleet({ accounts: [at], ...p });
    expect(g.rows[0]).toMatchObject({ state: 'done', unsigned: [expect.stringMatching(/^V1/)] });
    expect(g.rows[0]!.others).toBeUndefined();
  });
  const review = async (legs: object[], has: { address: string }[] | undefined, release: object = STOPPED, url = MOVING.control, more: object = {}) => reviewKernelIntent(await buildKernelIntent({ principalOrControlUrl: url, evm: evm(), legs } as never),
    { release: release as never, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 2, ...more, ...(has ? { currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) } } : {}) }).filter((f) => f.level === 'refuse');
  const add = (...v: { address: string; codeHash: string }[]) => [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: v.map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash })) }];
  it('the review refuses what it alone would have to prove, once and by name', async () => {
    expect(await review(add(A2, C2), [V1])).toEqual([expect.objectContaining({ rule: 'nobody_signs', message: expect.stringMatching(/nobody signs for V1 any more: nothing that kernel 0x(ab)+ has can prove this change/) })]);
    expect(await review(add(A2, C2), [V1], RELEASE)).toEqual([]);
    expect((await review([{ ...add()[0], ops: [{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }] }], [V1, A, C])).map((f) => f.rule)).toContain('nobody_signs');
    expect(await review(add(A2, C2), [A, C])).toEqual([]);
  });
  it('beside verifiers of another partition, and with a level that nobody could read, it is still this one refusal', async () => {
    const moved = { partition: 'BVN2', paymentPartition: 'BVN2' };
    expect(await review(add(A9, C9), [V1, A], STOPPED, MOVING.control, moved)).toEqual([expect.objectContaining({ rule: 'nobody_signs', message: expect.stringMatching(/nobody signs for V1 any more, and A reads BVN1, not BVN2: nothing that kernel/) })]);
    expect((await review(add(A2, C2), [V1], STOPPED, MOVING.control, { updateLevel: null })).map((f) => f.rule)).toEqual(['nobody_signs']);
    // The mark goes before the partition: an adapter that has both is dead wherever the account is.
    const adapters = { ...STOPPED, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [A.address, C.address] } } };
    expect((await review(add(A9, C9), [A, C], adapters, MOVING.control, moved)).map((f) => f.rule)).toEqual(['nobody_signs']);
  });
  it('a payment from such an account is refused too', async () => {
    const pay = [{ chainId: MOVING.chainId, kernel: MOVING.kernel, calls: [{ target: `0x${'77'.repeat(20)}`, value: 1n, data: '0x' }] }];
    expect((await review(pay, [V1], STOPPED, MOVING.account)).map((f) => f.rule)).toEqual(['nobody_signs']);
    expect((await review(pay, [V1, A2, C2], STOPPED, MOVING.account)).map((f) => f.rule)).toEqual([]);
  });
  it('to add it is refused, also when its row is gone', async () => {
    expect((await review(add(V1), [A2, C2])).map((f) => f.rule)).toEqual(['nobody_signs']);
    expect((await review(add(V1), [A2, C2], { ...STOPPED, chains: { [MOVING.chainId]: { verifiers: chain.verifiers.filter((v) => v !== V1), nobodySigns: [V1.address] } } })).map((f) => f.rule)).toEqual(['nobody_signs', 'verifier_not_released']);
  });
  it('the set in words says that nothing can be proven through it', async () => {
    const said = reviewKernelIntent(await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: evm(), legs: add(A9, C9) } as never), { release: STOPPED, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [V1.address] } });
    expect(said.find((f) => f.rule === 'control_change')!.message).toMatch(/row "A \+ V"[^]*Nobody signs for V1 any more, so nothing can be proven through it/);
  });
});
