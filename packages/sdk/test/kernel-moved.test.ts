import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PARTITION_MOVED, buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent } from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE } from './helpers/kernel-moving.js';

/** T-333: Accumulate has moved the account to BVN2. What it has of light-client verifiers reads BVN1, and proves nothing that it does on BVN2. */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
const step = (has: { address: string }[], more: object = {}) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: has.map((v) => v.address), release: RELEASE, partition: 'BVN2', updateLevel: 2, ...more });
const why = (has: { address: string }[], more: object = {}) => { try { step(has, more); return null; } catch (e) { return e as { code: string; message: string; details: unknown }; } };

describe('a moved account whose verifiers all read the old partition', () => {
  it.each([['the pair', [A, C]], ['two pairs', [A, C, A2, C2]], ['version 4', [OLD]], ['version 4 and the pair', [OLD, A, C]]])('%s: refused by name at every level, and offered no change', (_n, has) => {
    for (const updateLevel of [null, 0, 1, 2, 3]) {
      const e = why(has, { updateLevel })!;
      expect([updateLevel, e?.code]).toEqual([updateLevel, KERNEL_PARTITION_MOVED]);
      expect(e.message).toMatch(/on partition BVN2.*reads BVN1.*none of them can prove the change that adds A9 and C9, nor a payment.*ask a second one/);
      expect(e.details).toEqual({ partition: 'BVN2', verifiers: has.map((v) => v.address), reads: ['BVN1'] });
    }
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
