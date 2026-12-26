import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildKernelIntent, checkCosigning, readAccountPartition, readKernelAccountAuthorities, readKernelChangeFacts, kernelContext, kernelEvmReaderFromRpc, kernelNext, kernelReviewRefuses, openKernelAccounts, reviewKernelIntent, type KernelNextParams, type KernelReviewContext,
} from '../src/index.js';
import { MOVING, Moving, OURS, PAIRS, RELEASE, STRANGER, ran } from './helpers/kernel-moving.js';
import { SECOND, cosignData, pending } from './helpers/kernel-pending.js';
import { World, payer, c1, c2 } from './helpers/kernel-world.js';

/** T-252: the two data accounts of a kernel are on one partition, and somebody who moves it on to the next pair of adapters is led from start to end. */
const { A, C, A2, C2, OLD, V1 } = PAIRS;
const ELSEWHERE = 'acc://elsewhere.acme/kernel';
const add = (...v: { address: string; codeHash: `0x${string}` }[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash }));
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
    const [ranAlready, late, open, unsigned] = [await w.payment(3000), await w.payment(-5), await w.payment(3300), w.signed(await w.payment(3400))];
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

/** The one that a stranger wants: a verifier of their own, which can never run and never ends. */
const EVIL = [{ kind: 'add' as const, addr: `0x${'66'.repeat(20)}`, codeHash: `0x${'66'.repeat(32)}` as `0x${string}` }];
describe('kernelNext and the entries of strangers', () => {
  it('a suggestion of a stranger holds up nothing: it is named as not yours, and the change is given', async () => {
    const evil = await w.suggested(EVIL, 10 * 365 * 86_400);
    w.waiting = [evil, await w.suggested(EVIL)];
    const r = await next();
    expect(r).toMatchObject({ state: 'add', ready: true, waits: [], spec: { legs: [{ ops: add(A2, C2) }] } });
    expect(r.notYours).toEqual(w.waiting.map((x) => ({ txHash: x.hash, account: MOVING.control })));
    expect(r.say.join(' ')).toMatch(new RegExp(`${evil.hash}.* are not yours.*Nobody has to sign them, and it holds up nothing`));
    expect(r.say.join(' ')).not.toMatch(/Whoever still has to sign/);
    // Neither does an accept from a page that is not of this account.
    w.waiting = [w.signed(await w.change(EVIL), STRANGER)];
    expect((await next()).ready).toBe(true);
  });
  it('one that a page of the account has said yes to does, whatever it changes; a suggestion or a no of it, or a vote for an older page, does not', async () => {
    const other = await w.change(EVIL);
    w.waiting = [w.signed(other)];
    expect(await next()).toMatchObject({ ready: false, notYours: [], waits: [{ why: 'signatures', txHash: other.hash }] });
    for (const [vote, version] of [['suggest', 3], ['reject', 3], ['abstain', 3], [undefined, 2]] as const) {
      w.waiting = [w.signed(other, OURS, vote, version)];
      expect((await next()).ready, `${vote} ${version}`).toBe(true);
    }
  });
  it('one that makes exactly this change is waited for, whoever wrote it; one with anything else in it is not', async () => {
    const exact = await w.suggested(add(C2, A2));
    w.waiting = [exact];
    expect((await next()).waits).toMatchObject([{ why: 'signatures', txHash: exact.hash }]);
    const header = (more: object) => ({ ...exact, transaction: { ...exact.transaction, header: { ...exact.transaction.header, ...more } } });
    for (const odd of [header({ holdUntil: { minorBlock: 9e9 } }), header({ expire: { atTime: '2027-01-01T00:00:00Z' } }), await w.suggested(add(A2, C2), 8 * 86_400), await w.suggested(add(A2)), await w.suggested([...add(A2, C2), ...EVIL])]) {
      w.waiting = [odd];
      expect((await next()).ready).toBe(true);
    }
  });
  it('a payment that a stranger suggests does not hold the change up either', async () => {
    w.waiting = [w.signed(await w.payment(), STRANGER, 'suggest')];
    expect(await next()).toMatchObject({ ready: true, notYours: [{ account: MOVING.account }] });
  });
  it('finds the own entry behind hundreds of them, and says when the list is cut', async () => {
    const evil = await w.suggested(EVIL), own = w.signed(await w.change(EVIL));
    w.waiting = [...Array.from({ length: 640 }, () => evil), own];
    const r = await next();
    expect(r.waits).toMatchObject([{ why: 'signatures', txHash: own.hash }]);
    expect(r.say.join(' ')).toMatch(/and 635 more/);
    w.waiting = [...Array.from({ length: 1010 }, () => evil), own];
    expect((await next()).say.join(' ')).toMatch(/1011 entries wait on acc:\/\/harbor\.acme\/control, and only the first 1000 were looked at/);
  }, 60_000);
  it('says when it did not see all payments', async () => {
    const open = await w.payment(3300), late = await w.payment(-5);
    w.used.add(`${'1'.padStart(64, '0')}${open.hash}`);
    w.written = Array.from({ length: 101 }, () => open);
    expect(await next()).toMatchObject({ ready: true, say: expect.arrayContaining([expect.stringMatching(/kernel has 101 entries, and only the newest 100 were looked at: an older one/)]) });
    w.written = Array.from({ length: 101 }, () => late);
    expect((await next()).say.join(' ')).not.toMatch(/looked at/);
    w.written = Array.from({ length: 100 }, () => open);
    expect((await next()).say.join(' ')).not.toMatch(/looked at/);
  });
});

describe('kernelNext and Accumulate\'s update', () => {
  it('from version 4: the first change has a deadline, the second waits for the update, and then there is no hurry', async () => {
    w.has = [OLD]; w.updated = false;
    const first = await next();
    expect(first).toMatchObject({ state: 'add', ready: true, updated: false });
    expect(first.say.join(' ')).toMatch(/It has to have RUN before Accumulate's update \(KourouPatch2\) on partition BVN1 comes: signed is not enough.*can then neither pay nor be changed.*never work at the same time/);
    expect(first.say.join(' ')).not.toMatch(/both pairs work|stop here for a while/);
    ran(w, [OLD, A2, C2]);
    const wait = await next();
    expect(wait).toMatchObject({ state: 'remove', ready: false, spec: null, waits: [{ why: 'update' }] });
    expect(wait.say[0]).toMatch(/^Not yet: .*runs its update.*older verifiers are the ones that work: do not remove them/);
    w.updated = true;
    const second = await next();
    expect(second).toMatchObject({ state: 'remove', ready: true });
    expect(second.say.join(' ')).toMatch(/no hurry.*proven through A2/);
  });
  it('after the update an account with version 4 alone cannot be changed by anybody, and no change is given', async () => {
    w.has = [OLD];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/nobody can change this account any more.*Do not sign one now/) });
    // The validators' verifier does not read Accumulate's state, and can still change it.
    w.has = [OLD, V1];
    expect(await next()).toMatchObject({ state: 'add', ready: true });
  });
  it('says when it cannot be read whether the update is on', async () => {
    w.has = [OLD]; w.updated = null;
    const r = await next();
    expect([r.updated, r.ready, r.say.join(' ')]).toEqual([null, true, expect.stringMatching(/could not be read whether.*If it is on, this change can never run/)]);
    w.has = [OLD, A2, C2];
    expect((await next()).say.join(' ')).toMatch(/could not be read whether.*do not make this change yet/);
  });
  it('from one pair with roles to the next both work, and before the update neither proves anything', async () => {
    expect((await next()).say.join(' ')).toMatch(/both pairs work/);
    w.updated = false;
    expect(await next()).toMatchObject({ state: 'add', ready: false, waits: [{ why: 'update' }] });
  });
});

describe('what else the account trusts', () => {
  const X = { address: `0x${'f7'.repeat(20)}` };
  it.each([['V1', V1, 'V1 \\('], ['one that is not on the list', X, X.address]])('%s is named at the removal and at the end, and the new adapter is not said to work', async (_what, other, name) => {
    w.has = [other, A, A2, C2];
    const r = await next();
    expect(r).toMatchObject({ state: 'remove', others: [expect.stringMatching(name)] });
    expect(r.say.join(' ')).toMatch(new RegExp(`${name}.*stays too and can prove it in the place of A2.*does not show that A2 works. Let one payment`));
    expect(r.say.join(' ')).not.toMatch(/has to be proven through/);
    ran(w, [other, A2, C2]);
    const done = await next();
    expect([done.state, done.say[0]]).toEqual(['done', expect.stringMatching(new RegExp(`still trusts ${name}`))]);
  });
});

describe('the change just before it is signed', () => {
  const change = (ops: object[]) => buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: evm(), legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops }] } as never);
  const facts = async (ops: object[], more: object = {}) => readKernelChangeFacts({ intent: await change(ops), accumulateRpc: w.url, evm: evm(), ...more });
  it('is judged by the kernel itself: its accounts, its verifiers, its epoch', async () => {
    const intent = await change(add(A2, C2));
    const review = async () => reviewKernelIntent(intent, { release: RELEASE, ...await readKernelChangeFacts({ intent, accumulateRpc: w.url, evm: evm() }) }).filter((f) => f.level === 'refuse').map((f) => f.rule);
    expect(await facts(add(A2))).toMatchObject({ partition: 'BVN1', paymentPartition: 'BVN1', paymentAccount: MOVING.account });
    expect(await review()).toEqual([]);
    ran(w, [A, C, A2, C2]);
    expect(await review()).toEqual(['epoch_passed', 'verifier_there', 'verifier_there']);
    w.account = ELSEWHERE;
    await expect(facts(add(A2))).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    await expect(facts(add(A2), { paymentAccount: MOVING.account })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    w.partitions['acc://elsewhere.acme'] = 'BVN2';
    expect(await facts(add(A2), { paymentAccount: ELSEWHERE })).toMatchObject({ partition: 'BVN1', paymentPartition: 'BVN2' });
  });
  it('without a node of the chain the payment account counts only against the change', async () => {
    const none = { hasNode: () => false };
    expect(await facts(add(A2), none)).toEqual({ partition: 'BVN1', paymentAccount: MOVING.account });
    w.partitions['acc://elsewhere.acme'] = 'BVN2';
    expect(await facts(add(A2), { ...none, paymentAccount: ELSEWHERE })).toMatchObject({ paymentPartition: 'BVN2' });
  });
  it('that has been made before is refused: nothing is removed that is not there', async () => {
    const k = await change([{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }]);
    const rules = (has: { address: string }[]) => reviewKernelIntent(k, { release: RELEASE, partition: 'BVN1', currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) } }).filter((f) => f.level === 'refuse').map((f) => f.rule);
    expect(rules([A, C, A2, C2])).toEqual([]);
    expect(rules([A2, C2])).toEqual(['verifier_not_there', 'verifier_not_there']);
  });
});

describe('the address of an Accumulate node', () => {
  it('is in no message but for its host', async () => {
    for (const url of ['http://node.example/SECRETKEY?k=SECRET2', 'https://user:SECRETKEY@node.example/SECRET2', 'SECRETKEY']) {
      for (const ask of [() => readAccountPartition(MOVING.control, { rpc: url }), () => readKernelAccountAuthorities(MOVING.control, { rpc: url }), () => read({ accumulateRpc: url })]) {
        const e = await (async () => ask())().then(() => undefined, (x: Error) => x);
        expect(e?.message).toBeTruthy();
        expect(JSON.stringify([e!.message, (e as { details?: unknown }).details])).not.toMatch(/SECRET/);
      }
    }
    const broken = (async (u: string) => { throw new TypeError(`Failed to parse URL from ${u}`); }) as unknown as typeof fetch;
    for (const ask of [() => readAccountPartition(MOVING.control, { rpc: 'https://node.example/SECRETKEY?k=SECRET2', fetch: broken }), () => readKernelAccountAuthorities(MOVING.control, { rpc: 'https://node.example/SECRETKEY?k=SECRET2', fetch: broken })]) {
      const message = await (async () => ask())().then(() => '', (x: Error) => x.message);
      expect([/node\.example/.test(message), /SECRET/.test(message)]).toEqual([true, false]);
    }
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
