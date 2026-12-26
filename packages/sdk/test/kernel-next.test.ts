import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildKernelIntent, checkCosigning, kernelContext, kernelEvmReaderFromRpc, kernelNext, kernelReviewRefuses, openKernelAccounts, reviewKernelIntent, type KernelNextParams, type KernelReviewContext,
} from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';
import { SECOND, cosignData, pending } from './helpers/kernel-pending.js';
import { World, payer, c1, c2 } from './helpers/kernel-world.js';

/** T-252: the two data accounts of a kernel are on one partition, and somebody who moves it on to the next pair of adapters is led from start to end. */
const { A, C, A2, C2 } = PAIRS;
const ELSEWHERE = 'acc://elsewhere.acme/kernel';
const add = (...v: (typeof A)[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash }));
let w: Moving;
beforeEach(async () => { w = await new Moving().start(); });
afterEach(() => { w.stop(); });
const evm = () => kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url });
const read = (more: object = {}) => kernelContext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, ...more });
const next = (more: Partial<KernelNextParams> = {}) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, release: RELEASE, anchor: A2.anchor, ...more });

describe('kernelContext', () => {
  it('reads the verifiers and the one partition that both data accounts are on', async () => {
    expect(await read()).toEqual({
      currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A.address, C.address] }, partition: 'BVN1', paymentPartition: 'BVN1', controlAccount: MOVING.control, paymentAccount: MOVING.account,
    });
  });
  it('refuses a kernel whose two accounts are on two partitions, and names both', async () => {
    w.account = ELSEWHERE; w.partitions['acc://elsewhere.acme'] = 'BVN2';
    await expect(read({ account: ELSEWHERE })).rejects.toMatchObject({
      code: 'KERNEL_TWO_PARTITIONS', message: expect.stringMatching(/elsewhere\.acme\/kernel is on partition BVN2 and acc:\/\/harbor\.acme\/control on BVN1.*Nothing was signed/),
      details: { account: ELSEWHERE, control: MOVING.control, paymentPartition: 'BVN2', partition: 'BVN1' },
    });
    await expect(next({ account: ELSEWHERE })).rejects.toMatchObject({ code: 'KERNEL_TWO_PARTITIONS' });
    w.partitions = {};
    expect((await read({ account: ELSEWHERE })).paymentPartition).toBe('BVN1');
  });
  it('asks the kernel itself which accounts it obeys, so a wrong name does not hide another partition', async () => {
    w.account = ELSEWHERE; w.partitions['acc://elsewhere.acme'] = 'BVN2';
    await expect(read()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS', details: { role: 'payments', account: MOVING.account } });
    await expect(read({ control: 'acc://harbor.acme/other' })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS', details: { role: 'control' } });
  });
});

describe('a kernel on two partitions gets no light-client verifier', () => {
  const intent = (ops: object[]) => buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: evm(), legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops }] } as never);
  const context = (more: object): KernelReviewContext => ({ release: RELEASE, partition: 'BVN1', currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A.address, C.address] }, ...more });
  it('in the review: refused when it is known, told when it is not', async () => {
    const k = await intent(add(A2, C2));
    const rules = (more: object) => reviewKernelIntent(k, context(more)).filter((f) => f.rule !== 'control_change').map((f) => `${f.rule}:${f.level}`);
    expect(rules({ paymentPartition: 'BVN2' })).toEqual(['kernel_two_partitions:refuse']);
    expect(rules({ paymentPartition: 'bvn1' })).toEqual([]);
    expect(rules({})).toEqual(['payment_partition_unknown:warn']);
    // Taking one away puts nobody in who could not pay.
    const less = reviewKernelIntent(await intent([{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }]), context({ paymentPartition: 'BVN2', currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A, C, A2, C2].map((v) => v.address) } }));
    expect(kernelReviewRefuses(less)).toBe(false);
  });
  it('from a further signer either, who may still say no', async () => {
    const k = await intent(add(A2, C2));
    const tx = pending(MOVING.control, k.items);
    const sign = (vote: 'approve' | 'reject', paymentPartition: string) => checkCosigning(cosignData(tx, vote), {
      transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote, ...context({ paymentPartition }),
    } as never);
    await expect(sign('approve', 'BVN2')).rejects.toThrow(/not on one partition/);
    await sign('approve', 'BVN1');
    await sign('reject', 'BVN2');
  });
});

describe('kernelNext', () => {
  it('leads from the old pair to the new one: add, wait for signatures, wait for the run, remove, done', async () => {
    const first = await next();
    expect(first).toMatchObject({ state: 'add', ready: true, waits: [], spec: { principalOrControlUrl: MOVING.control, legs: [{ ops: add(A2, C2) }] } });

    const change = await w.change(first.ops);
    w.waiting = [change];
    const signing = await next();
    expect(signing).toMatchObject({ state: 'add', ready: false, spec: null, waits: [{ why: 'signatures', txHash: change.hash, account: MOVING.control }] });
    expect(signing.say[0]).toMatch(/^Not yet: .*waits.*for signatures.*Make no second one/);

    w.waiting = []; w.written = [change];
    const running = await next();
    expect(running).toMatchObject({ state: 'add', ready: false, spec: null, waits: [{ why: 'execution', txHash: change.hash }] });

    ran(w, [A, C, A2, C2]);
    const second = await next();
    expect(second).toMatchObject({ state: 'remove', ready: true, ops: [{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }] });
    expect(second.spec).not.toBeNull();

    w.written.push(await w.change(second.ops));
    expect((await next()).ready).toBe(false);
    ran(w, [A2, C2]);
    const done = await next();
    expect(done).toMatchObject({ state: 'done', ready: false, spec: null, waits: [], ops: [] });
    expect(done.say[0]).toMatch(/^Done: the account has A2 and C2, and no older adapter\. The old pair is gone/);
  });
  it('begins again after a change that ran out, and says so', async () => {
    const dead = await w.change(add(A2, C2), -5);
    w.written = [dead];
    const again = await next();
    expect(again).toMatchObject({ state: 'add', ready: true });
    expect(again.say[0]).toContain(`${dead.hash}, ran out`);
  });
  it('waits for a payment that has not run, unless it may be lost', async () => {
    const [ranAlready, late, open, unsigned] = [await w.payment(3000), await w.payment(-5), await w.payment(3300), await w.payment(3400)];
    w.used.add(`${'1'.padStart(64, '0')}${ranAlready.hash}`);
    w.written = [ranAlready, late, open]; w.waiting = [unsigned];
    const held = await next();
    expect(held.waits.map((x) => [x.why, x.txHash])).toEqual([['payment', unsigned.hash], ['payment', open.hash]]);
    expect([held.ready, held.spec]).toEqual([false, null]);
    expect(await next({ voidPayments: true })).toMatchObject({ ready: true, waits: [] });
    // Those of an earlier epoch are void already.
    w.epoch++;
    expect((await next()).ready).toBe(true);
  });
  it('finds a change behind many payments, and reads no more than the newest hundred', async () => {
    const old = await w.payment(-5);
    const change = await w.change(add(A2, C2));
    w.written = [change, ...Array.from({ length: 130 }, () => old), ...Array.from({ length: 45 }, () => ({ ...change, transaction: { ...change.transaction, body: { type: 'writeData', entry: { type: 'doubleHash', data: ['00'] } } } }))];
    expect((await next()).waits).toMatchObject([{ why: 'execution', txHash: change.hash }]);
    expect(w.asked.filter((x) => x === `query chain ${MOVING.account}`)).toHaveLength(5);
  });
  it('does not give the change once more that runs while the nodes are read', async () => {
    w.written = [await w.change(add(A2, C2))];
    // The verifiers have been read, the entries have not.
    const real = w.partitions;
    Object.defineProperty(w, 'partitions', { configurable: true, get: () => { Object.defineProperty(w, 'partitions', { value: real }); ran(w, [A, C, A2, C2]); return real; } });
    expect(await next()).toMatchObject({ state: 'remove', ready: true });
  });
  it('a node that leaves entries out is not believed', async () => {
    w.written = [await w.payment(), await w.payment()];
    const cut: typeof fetch = async (url, init) => {
      const res = await fetch(url, init);
      const body = await res.json() as any;
      if (String(init?.body).includes('"chain"') && body.result.records.length) body.result.records.shift();
      return new Response(JSON.stringify(body));
    };
    await expect(next({ fetch: cut })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
  });
});

describe('a new kernel account', () => {
  it('whose two accounts would be on two partitions is not made, and nothing is signed', async () => {
    const { readKernelPartitions } = await import('../src/kernel/context.js');
    const node = { partition: async (u: string) => (u.includes('elsewhere') ? 'BVN2' : 'BVN1') };
    await expect(readKernelPartitions({ control: MOVING.control, account: ELSEWHERE }, { node })).rejects.toMatchObject({ code: 'KERNEL_TWO_PARTITIONS' });
    const world = new World();
    try {
      const client = await world.start();
      const open = (more: object) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1], pollMs: 5, ...more } as never);
      // An account of another identity, the only one that can be on another partition, is no account for this kernel at all.
      await expect(open({ account: ELSEWHERE })).rejects.toThrow(/acc:\/\/harbor\.acme/);
      expect(world.signatures).toBe(0);
    } finally { world.stop(); }
  });
});
