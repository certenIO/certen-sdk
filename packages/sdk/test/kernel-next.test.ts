import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildKernelIntent, checkCosigning, readAccountPartition, readKernelAccountAuthorities, readKernelChangeFacts, decodeKernelIntent, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, kernelContext, kernelEvmReaderFromRpc, kernelNext, kernelReviewRefuses, openKernelAccounts, reviewKernelIntent, type KernelNextParams, type KernelReviewContext,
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

    const change = w.signed(await w.change(first.ops));
    w.waiting = [change];
    const signing = await next();
    expect(signing).toMatchObject({ state: 'add', ready: false, spec: null, waits: [{ why: 'signatures', txHash: change.hash, account: MOVING.control }] });
    expect(signing.say[0]).toMatch(/^Not yet: .*accepted, waits.*for more signatures.*Make no second one/);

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
  it('finds a change behind many payments, and reads back no further than it has to', async () => {
    const old = await w.payment(-8 * 86_400);
    const change = await w.change(add(A2, C2));
    const plain = w.with(change, { data: ['00'] });
    w.written = [change, ...Array.from({ length: 130 }, () => old), ...Array.from({ length: 45 }, () => plain)];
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
    expect(r.say.join(' ')).not.toMatch(/still has to sign/);
    // Neither does an accept from a page that is not of this account.
    w.waiting = [w.signed(await w.change(EVIL), STRANGER)];
    expect((await next()).ready).toBe(true);
  });
  it('a copy of this very change that nobody of the account has accepted holds up nothing, exact or nearly', async () => {
    const exact = await w.suggested(add(A2, C2)), soon = await w.suggested(add(C2, A2), 120);
    for (const copy of [exact, soon, w.signed(await w.changeAfter(add(A2, C2), '99'.repeat(32)), STRANGER, 'suggest'), w.with(exact, { entry: { type: 'accumulate' } }), w.with(exact, { body: { writeToState: true } }), w.with(exact, { header: { expire: { atTime: '2027-01-01T00:00:00Z' } } })]) {
      w.waiting = [copy];
      const r = await next();
      expect(r).toMatchObject({ ready: true, waits: [], differing: [], notYours: [{ txHash: copy.hash }] });
      expect(r.say.join(' ')).toMatch(/is not yours.*also one that looks like this change. Nobody has to sign it/);
      expect(r.say.join(' ')).not.toMatch(/still has to sign|Make no second/);
    }
  });
  it('a suggestion or a no of a page of the account, or a vote for an older page, is no yes', async () => {
    const exact = await w.change(add(A2, C2));
    for (const [vote, version] of [['suggest', 3], ['reject', 3], ['abstain', 3], [undefined, 2]] as const) {
      w.waiting = [w.signed(exact, OURS, vote, version)];
      expect((await next()).ready, `${vote} ${version}`).toBe(true);
    }
    w.waiting = [w.signed(exact)];
    expect(await next()).toMatchObject({ ready: false, notYours: [], waits: [{ why: 'signatures', txHash: exact.hash }] });
  });
  it('a yes of a book that only governs the book of the account is not a yes for the account', async () => {
    const above = { page: 'acc://harbor.acme/above-book/1', publicKey: OURS.publicKey };
    w.governs = ['acc://harbor.acme/above-book'];
    w.waiting = [w.signed(await w.change(add(A2, C2)), above)];
    expect(await next()).toMatchObject({ ready: true, notYours: [{}] });
    expect(w.asked).not.toContain('query undefined acc://harbor.acme/above-book');
  });
  it('what the node leaves out is not taken for nothing', async () => {
    w.waiting = [await w.change(add(A2, C2))];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/it cannot be told who has signed/) });
    w.waiting = [];
    for (const kind of ['pending', 'chain']) { w.empty = kind; await expect(next(), kind).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' }); }
    w.empty = '';
    for (const account of [MOVING.control, MOVING.account]) {
      w.absent = [account];
      await expect(next(), account).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/does not have/) });
    }
  });
  it('when no key book of the account can be read, nothing is said to be of strangers', async () => {
    w.noBooks = true; w.waiting = [w.signed(await w.change(add(A2, C2)))];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/names no key book/) });
  });
  const odd: [string, () => Promise<any>, RegExp][] = [
    ['afterTx', () => w.changeAfter(add(A2, C2), '99'.repeat(32)), /runs only after payment 0x9999.*has not run \(afterTx\)/],
    ['the kind of entry', async () => w.with(await w.change(add(A2, C2)), { entry: { type: 'accumulate' } }), /body\.entry\.type is "accumulate" and not "doubleHash"/],
    ['writeToState', async () => w.with(await w.change(add(A2, C2)), { body: { writeToState: true } }), /body\.writeToState is true, which a change of verifiers does not have/],
    ['expire', async () => w.with(await w.change(add(A2, C2)), { header: { expire: { atTime: '2027-01-01T00:00:00Z' } } }), /its header has expire/],
    ['another memo', async () => w.with(await w.change(add(A2, C2)), { header: { memo: 'hello' } }), /its header has memo "hello"/],
    ['a field of the header that nobody knows yet', async () => w.with(await w.change(add(A2, C2)), { header: { later: 1 } }), /its header has later 1/],
    ['a field of the body that nobody knows yet', async () => w.with(await w.change(add(A2, C2)), { body: { later: { x: 1 } } }), /body\.later is \{"x":1\}, which/],
    ['a field of the entry that nobody knows yet', async () => w.with(await w.change(add(A2, C2)), { entry: { later: 0 } }), /body\.entry\.later is 0, which/],
    ['a window that begins next week', () => w.change(add(A2, C2), 8 * 86_400), /cannot run before/],
  ];
  it.each(odd)('an accepted change that differs in %s is named with it, waiting or written, and holds up nothing', async (_what, make, text) => {
    const e = await make();
    for (const signed of [false, true]) {
      w.waiting = signed ? [] : [w.signed(e)]; w.written = signed ? [e] : [];
      const r = await next();
      expect(r).toMatchObject({ state: 'add', ready: true, waits: [], notYours: [], differing: [{ txHash: e.hash, signed, differs: [expect.stringMatching(text)] }] });
      expect(r.say.join(' ')).toMatch(/has accepted a change that is not the one that comes now.*may never run, so it holds up nothing.*Let nobody sign it further/);
      expect(r.say.join(' ')).not.toMatch(/still has to sign|There is nothing to do but to ask again/);
    }
  });
  it('an accepted change of other verifiers is waited for as what it is', async () => {
    const e = await w.change(EVIL);
    w.waiting = [w.signed(e)];
    const r = await next();
    expect(r).toMatchObject({ ready: false, spec: null, waits: [{ why: 'different', txHash: e.hash }], differing: [{ differs: [expect.stringMatching(/it does add 0x6666.*what comes now is add 0xa2/)] }] });
    expect(r.say[0]).toMatch(/^Not yet: .*If you do not want it, let nobody sign it further, or vote no/);
    expect(r.say.join(' ')).not.toMatch(/still has to sign/);
    // When all is done it is only named.
    ran(w, [A2, C2]);
    const late = await w.change(EVIL);
    w.waiting = [w.signed(late)];
    expect(await next()).toMatchObject({ state: 'done', waits: [], differing: [{ txHash: late.hash }] });
  });
  it('an accepted entry that cannot be read is named, and one that may be a payment is not lost without a word', async () => {
    const e = await w.change(add(A2, C2)), torn = w.with(e, { data: [`${e.transaction.body.entry.data[0].slice(0, -2)}`, e.transaction.body.entry.data[1]] });
    w.waiting = [w.signed(torn)];
    // Waiting, it can be voted down. Written, it stays for good, and only one change can run in an epoch whatever is in it.
    expect(await next()).toMatchObject({ ready: false, waits: [{ why: 'different', txHash: torn.hash }], say: expect.arrayContaining([expect.stringMatching(new RegExp(`^Not yet: ${torn.hash}.*cannot be read as one.*or vote no`))]) });
    w.waiting = []; w.written = [torn];
    expect(await next()).toMatchObject({ ready: true, say: expect.arrayContaining([expect.stringMatching(new RegExp(`${torn.hash}.*cannot be read as one`))]) });
    const p = await w.payment(), lost = w.with(p, { data: [p.transaction.body.entry.data[0].slice(0, -2), p.transaction.body.entry.data[1]] });
    w.waiting = []; w.written = [lost];
    expect(await next()).toMatchObject({ ready: false, waits: [{ why: 'payment', txHash: lost.hash }] });
    expect((await next({ voidPayments: true })).ready).toBe(true);
    w.used.add(`${'1'.padStart(64, '0')}${lost.hash}`);
    expect((await next()).ready).toBe(true);
  });
  it('a payment that a stranger suggests does not hold the change up either', async () => {
    w.waiting = [w.signed(await w.payment(), STRANGER, 'suggest')];
    expect(await next()).toMatchObject({ ready: true, notYours: [{ account: MOVING.account }] });
  });
  it('finds the own entry behind hundreds of them, and says when the list is cut', async () => {
    const evil = await w.suggested(EVIL), own = w.signed(await w.change(EVIL));
    w.waiting = [...Array.from({ length: 640 }, () => evil), own];
    const r = await next();
    expect(r.waits).toMatchObject([{ why: 'different', txHash: own.hash }]);
    expect(r.say.join(' ')).toMatch(/and 635 more/);
    w.waiting = [...Array.from({ length: 1010 }, () => evil), own];
    expect((await next()).say.join(' ')).toMatch(/1011 entries wait on acc:\/\/harbor\.acme\/control, and only the first 1000 were looked at/);
  }, 60_000);
  it('a payment that was perhaps not seen is not lost without a word', async () => {
    const paid = await w.payment(3300), late = await w.payment(-5);
    w.used.add(`${'1'.padStart(64, '0')}${paid.hash}`);
    w.written = [await w.payment(3200), ...Array.from({ length: 140 }, () => paid)];
    expect((await next()).waits).toMatchObject([{ why: 'payment', txHash: w.written[0]!.hash }]);
    for (const many of [paid, late]) {
      w.written = Array.from({ length: 1001 }, () => many);
      expect(await next()).toMatchObject({ ready: false, spec: null, waits: [{ why: 'payment', account: MOVING.account }], say: [expect.stringMatching(/^Not yet: .*more than 1000 entries.*older payment that can still run would be void/), ...Array(3).fill(expect.any(String))] });
    }
    expect((await next({ voidPayments: true })).ready).toBe(true);
    // Those of before the last change of the kernel are over.
    w.epoch++;
    expect((await next()).ready).toBe(true);
  }, 90_000);
});

describe('kernelNext and the levels of Accumulate', () => {
  it.each([[0, ''], [1, 'update'], [2, ''], [3, '']] as const)('at level %i the first change from a pair of version 5, or from the validators, is judged by that level', async (level, wait) => {
    // Beside version 4 the verifier of the validators can prove a change at every level; in between it is still advised to make none.
    w.has = [V1, OLD]; w.level = level;
    expect(await next()).toMatchObject({ state: 'add', updateLevel: level, ready: wait === '', waits: wait ? [{ why: wait }] : [] });
    w.has = [A, C];
    expect(await next()).toMatchObject({ state: 'add', ready: level >= 2, waits: level >= 2 ? [] : [{ why: 'update' }] });
    w.has = [A, C, A2, C2];
    expect(await next()).toMatchObject({ state: 'remove', ready: level >= 2, waits: level >= 2 ? [] : [{ why: 'update' }] });
  });
  it('version 4 alone: at level 0 a deadline, from level 1 on nobody can change the account', async () => {
    w.has = [OLD]; w.level = 0;
    const first = await next();
    expect(first).toMatchObject({ state: 'add', ready: true, updateLevel: 0 });
    expect(first.say.join(' ')).toMatch(/Have it RUN before KourouPatch1 comes on partition BVN1\. At the least everybody has to have signed it.*2 blocks or more before that.*can then neither pay nor be changed.*until KourouPatch1 comes, A2 and C2 from KourouPatch2 on, and between the two nothing is proven/);
    expect(first.say.join(' ')).not.toMatch(/both pairs work|stop here for a while/);
    for (const level of [1, 2, 3]) {
      w.level = level;
      await expect(next(), String(level)).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(new RegExp(`runs KourouPatch${level}.*proves nothing from KourouPatch1 on.*Do not sign one now`)) });
    }
  });
  it('version 4 beside the new pair: the second change waits for level 2, in between nothing is advised, then there is no hurry', async () => {
    w.has = [OLD, A2, C2]; w.level = 0;
    const wait = await next();
    expect(wait).toMatchObject({ state: 'remove', ready: false, spec: null, waits: [{ why: 'update' }] });
    expect(wait.say[0]).toMatch(/^Not yet: A2 and C2 prove nothing before KourouPatch2.*Until KourouPatch1 comes, A4 .* is what works: do not remove it/);
    w.level = 1;
    const between = await next();
    expect([between.ready, between.say[0]]).toEqual([false, expect.stringMatching(/runs KourouPatch1.*not yet KourouPatch2. At this level neither a verifier of statement version 4 nor one of version 5 proves anything. Make no change now/)]);
    w.level = 2;
    const second = await next();
    expect(second).toMatchObject({ state: 'remove', ready: true });
    expect(second.say.join(' ')).toMatch(/no hurry.*proven through A2/);
    w.level = 3;
    expect((await next()).say.join(' ')).toMatch(/runs KourouPatch3.*does not say whether A2 knows that level/);
  });
  it('version 4 beside an adapter for changes of control alone: nothing is given that nobody can prove', async () => {
    w.has = [OLD, C2]; w.level = 0;
    expect(await next()).toMatchObject({ state: 'add', ready: true, say: expect.arrayContaining([expect.stringMatching(/Have it RUN before KourouPatch1/)]) });
    for (const has of [[OLD, C2], [C2], [C]]) {
      w.has = has; w.level = 1;
      expect(await next()).toMatchObject({ ready: false, waits: [{ why: 'update' }], say: expect.arrayContaining([expect.stringMatching(/^Not yet: .*The account is not lost: C2? .*by a proof that gives no results/)]) });
      w.level = 2;
      const saved = await next();
      expect(saved).toMatchObject({ state: 'add', ready: false, spec: null, waits: [{ why: 'special_proof' }] });
      expect(saved.say[0]).toMatch(/only C2? .*can prove this change now, by a proof that gives no results.*do not give it up.*two ways.*add 0xa2.*or ask again when the level after KourouPatch2 is on/);
    }
    w.has = [OLD, C2];
    // Rules that A2 does not know are what C2 is for.
    w.level = 3;
    expect((await next()).ready).toBe(true);
  });
  it.each<[string, (x: Moving) => void]>([
    ['no ledger', (x) => { x.level = null; }], ['a list that is none', (x) => { x.activations = 'none'; }], ['a version that nobody knows yet', (x) => { x.activations = [{ version: 'v3', block: 9 }]; }],
    ['a level that is no number', (x) => { x.activations = [{ version: 'v2-kourou', kourouPatch: 'two' }]; }], ['an empty entry', (x) => { x.activations = [null]; }], ['a level of another version', (x) => { x.activations = [{ version: 'v2-jiuquan', kourouPatch: 2 }]; }],
  ])('a level that cannot be read (%s) is a state of its own: never ready, whatever the account has', async (_what, set) => {
    set(w);
    for (const has of [[OLD], [OLD, A2, C2], [V1, OLD, A2, C2], [A, C], [A2, C2]]) {
      w.has = has;
      const r = await next();
      expect(r).toMatchObject({ ready: false, spec: null, updateLevel: null, waits: [{ why: 'update_unknown' }] });
      expect(r.say[0]).toMatch(/^Not yet: it could not be read which level.*Make no change until it is known.*\(127\.0\.0\.1/);
      expect(r.say.join(' ')).not.toMatch(/This change (adds|removes)|^Done|nothing is left/);
    }
  });
  it('an account is given up only on the word of two nodes', async () => {
    const other = await new Moving().start();
    try {
      const two = (more: object = {}) => next({ secondAccumulateRpc: other.url, ...more });
      w.has = [OLD];
      await expect(next()).rejects.toMatchObject({ message: expect.stringMatching(/rests on the answer of one Accumulate node \(127\.0\.0\.1:\d+\): do not give the account up on it/), details: { nodes: [expect.any(String)] } });
      await expect(next({ secondAccumulateRpc: w.url })).rejects.toMatchObject({ message: expect.stringMatching(/one Accumulate node/) });
      w.has = [A, C];
      expect((await next({ secondAccumulateRpc: w.url })).say.join(' ')).toMatch(/so there is one answer and not two/);
      w.has = [OLD]; other.level = null;
      await expect(two()).rejects.toMatchObject({ message: expect.stringMatching(/one Accumulate node/) });
      other.level = 0;
      expect(await two()).toMatchObject({ ready: false, updateLevel: null, waits: [{ why: 'update_unknown' }], say: expect.arrayContaining([expect.stringMatching(/says level 2, .* says level 0/)]) });
      other.level = 2;
      await expect(two()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/both say so. Make a new kernel account/), details: { nodes: [expect.any(String), expect.any(String)] } });
      // The second node is asked for the level and for the partition, and for nothing about the account.
      expect([...new Set(other.asked.filter((x) => !x.includes('ledger')))]).toEqual(['network-status']);
    } finally { other.stop(); }
  });
  it('the texts for people name the two levels that the code judges by', async () => {
    const { readFileSync } = await import('node:fs');
    const guide = readFileSync(new URL('../../../docs/guides/kernel-intents.md', import.meta.url), 'utf8'), part = guide.slice(guide.indexOf('**Coming from statement version 4'), guide.indexOf('```bash\ncerten kernel next'));
    expect(part).toContain(`| before KourouPatch${KERNEL_V4_ENDS_AT_LEVEL} | proves payments and changes | proves nothing |`);
    expect(part).toContain(`| from KourouPatch${KERNEL_V5_BEGINS_AT_LEVEL} on | proves nothing | proves payments and changes |`);
    expect(part).toContain(`must be **written on Accumulate two blocks or more before** KourouPatch${KERNEL_V4_ENDS_AT_LEVEL}`);
    const llms = readFileSync(new URL('../../../tools/agentgen/templates/llms.head.md', import.meta.url), 'utf8');
    expect(llms).toMatch(new RegExp(`version 4 proves nothing from KourouPatch${KERNEL_V4_ENDS_AT_LEVEL} .*version 5 proves nothing before KourouPatch${KERNEL_V5_BEGINS_AT_LEVEL}\\.`));
  });
  it('from one pair with roles to the next both work', async () => {
    expect((await next()).say.join(' ')).toMatch(/both pairs work/);
  });
});

describe('what else the account trusts', () => {
  const X = { address: `0x${'f7'.repeat(20)}` };
  it.each([['V1', V1, 'V1 \\(', 'can'], ['one that is not on the list', X, X.address, 'may, for all that is known,']])('%s is named at the removal and at the end, and the new adapter is not said to work', async (_what, other, name, does) => {
    w.has = [other, A, A2, C2];
    const r = await next();
    expect(r).toMatchObject({ state: 'remove', others: [expect.stringMatching(name)] });
    expect(r.say.join(' ')).toMatch(new RegExp(`${name}.*stays too and ${does} prove it in the place of A2.*does not show that A2 works. Let one payment`));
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
    expect(await facts(add(A2), none)).toEqual({ partition: 'BVN1', paymentAccount: MOVING.account, updateLevel: 2 });
    w.partitions['acc://elsewhere.acme'] = 'BVN2';
    expect(await facts(add(A2), { ...none, paymentAccount: ELSEWHERE })).toMatchObject({ paymentPartition: 'BVN2' });
  });
  it('that runs only after a payment is refused by name, also for a further signer', async () => {
    const tx = await w.changeAfter(add(A2, C2), '99'.repeat(32));
    const items = tx.transaction.body.entry.data.map((h: string) => `0x${h}`);
    const k = decodeKernelIntent({ account: MOVING.control, items });
    const context = { release: RELEASE, partition: 'BVN1', paymentPartition: 'BVN1', currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A.address, C.address] } };
    expect(reviewKernelIntent(k, context).filter((f) => f.level === 'refuse').map((f) => f.rule)).toEqual(['control_after_payment']);
    const p = pending(MOVING.control, items);
    const sign = (vote: string) => checkCosigning(cosignData(p, vote), { transactionHash: p.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote, ...context } as never);
    await expect(sign('approve')).rejects.toThrow(/only after payment 0x9999/);
    await sign('reject');
  });
  it('is judged by the level of Accumulate: something that stays has to prove it', async () => {
    const at = async (ops: object[], has: { address: string }[], level: number | null) => {
      w.has = has; w.level = level;
      const intent = await change(ops);
      return reviewKernelIntent(intent, { release: RELEASE, ...await readKernelChangeFacts({ intent, accumulateRpc: w.url, evm: evm() }) }).filter((f) => f.rule.startsWith('update')).map((f) => `${f.rule}:${f.level}`);
    };
    const gone = [{ kind: 'remove', addr: OLD.address }];
    for (const [ops, has, by] of [[add(A2, C2), [OLD], [true, false, false, false]], [add(A2, C2), [A, C], [false, false, true, true]], [gone, [OLD, A2, C2], [false, false, true, true]], [add(A2, C2), [V1], [true, true, true, true]], [add(A2), [C2], [false, false, 'warn', true]], [add(A2, C2), [OLD, C], [true, false, 'warn', true]]] as const) {
      for (const [level, fine] of by.entries()) expect(await at([...ops], [...has], level), `${level}`).toEqual(fine === true ? [] : [`update_level:${fine || 'refuse'}`]);
    }
    expect(await at(add(A2, C2), [OLD], null)).toEqual(['update_level_unknown:refuse']);
    expect(await at(add(A2, C2), [V1], null)).toEqual([]);
    const blind = await readKernelChangeFacts({ intent: await change(add(A2, C2)), accumulateRpc: w.url, evm: evm(), hasNode: () => false });
    w.level = null;
    expect(reviewKernelIntent(await change(add(A2, C2)), { release: RELEASE, ...blind, updateLevel: null }).filter((f) => f.rule.startsWith('update')).map((f) => f.level)).toEqual(['warn']);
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
