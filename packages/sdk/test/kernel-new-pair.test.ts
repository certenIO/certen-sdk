import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_MAX_WINDOW_S, KERNEL_RELEASE_WINDOW_AHEAD_S, buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, kernelReviewRefuses, nextAdapterStep, reviewKernelIntent, type KernelFleetParams, type KernelNextParams } from '../src/index.js';
import { MOVING, Moving, PAIRS, RELEASE } from './helpers/kernel-moving.js';

/** T-504, second round: `coming` and `seated` are said only for what is shown. One who raises the level of Accumulate on a word that was too good locks accounts for good. */
const { A, C, A2, C2, OLD, V1, A9, C9 } = PAIRS, B = 2000, HOUR = 3600, DAY = 24 * HOUR;
const add = (...v: { address: string; codeHash: string }[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash as `0x${string}` }));
const remove = (...v: { address: string }[]) => v.map((x) => ({ kind: 'remove' as const, addr: x.address }));
/** Two that the list does not name, as account 0xe20a4be2 on Base Sepolia has. */
const X = { address: `0x${'ca'.repeat(20)}` }, Y = { address: `0x${'3e'.repeat(20)}` };
/** A second verifier of version 4: after KourouPatch1 it is as dead as the first. */
const AGAIN = { ...OLD, address: `0x${'d5'.repeat(20)}`, codeHash: `0x${'d5'.repeat(32)}` as `0x${string}`, name: 'A4b' };
const chain = RELEASE.chains[MOVING.chainId]!, release = { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, verifiers: [...chain.verifiers, AGAIN] } } };
let w: Moving;
beforeEach(async () => { w = await new Moving().start(); w.has = [OLD]; w.level = 2; w.turned = B; });
afterEach(() => { w.stop(); });
const base = () => ({ evm: kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url }), accumulateRpc: w.url, release });
const next = (more: Partial<KernelNextParams> = {}) => kernelNext({ ...base(), chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, anchor: A2.anchor, ...more });
const fleet = (more: Partial<KernelFleetParams> = {}) => kernelFleet({ ...base(), anchors: [A2.anchor], accounts: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control }], ...more });
const row = async (more: Partial<KernelFleetParams> = {}) => (await fleet(more)).rows[0]!;
const write = async (block: number, ops: object[] = add(A2, C2), ends = 100 * HOUR) => { const e = await w.change(ops, ends); w.written = [...w.written, e]; w.blocks[e.hash] = block; return e; };
const twoNodes = (other: Moving) => ({ secondAccumulateRpc: 'https://second.example', fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? other.url : u, i)) as typeof fetch });

describe('coming only when the change is shown to be in time', () => {
  it.each([1, 2])('version 4 and the control half, at level %i: written too late it never runs, and is not coming', async (level) => {
    w.level = level; w.has = [OLD, C2];
    const e = await write(B - 1, add(A2));
    expect(await row()).toMatchObject({ pair: 'missing', waits: expect.arrayContaining([expect.objectContaining({ why: 'execution', txHash: e.hash, provable: false })]) });
    expect((await next()).say.join(' ')).toMatch(/has all its signatures and does not run: it was written in block 1999 of partition BVN1/);
    w.blocks[e.hash] = B - 2;
    expect(await row()).toMatchObject({ pair: 'coming', waits: [{ why: 'execution', provable: true, block: B - 2 }] });
  });
  it('version 4 and one that the list does not know: too late is not coming and not lost, for that one may prove', async () => {
    w.has = [OLD, X];
    const e = await write(B - 1);
    expect(await row()).toMatchObject({ state: 'refused', pair: 'unknown', code: 'KERNEL_VERIFIERS_UNKNOWN' });
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_VERIFIERS_UNKNOWN', message: expect.stringMatching(/0x(ca)+.*does not name.*do not give it up/), details: { unknown: [X.address], changes: [{ txHash: e.hash, why: 'too_late', block: B - 1 }] } });
    w.blocks[e.hash] = B - 2;
    expect(await row()).toMatchObject({ pair: 'coming', state: 'running' });
  });
  it('beside a verifier for which the validators sign, the block does not matter', async () => {
    w.has = [OLD, V1]; await write(B - 1);
    expect(await row()).toMatchObject({ pair: 'coming', waits: [{ provable: true }] });
  });
  it('the two nodes say different levels: not known', async () => {
    const other = await new Moving().start();
    try {
      w.level = 1; const e = await write(B - 1);
      Object.assign(other, { has: [OLD], level: 2, turned: B, written: [e], blocks: { [e.hash]: B - 1 } });
      const r = await row(twoNodes(other));
      expect(r.pair).toBe('unknown');
      expect(r.notes!.join(' ')).toMatch(/KourouPatch2 from block none on by the first, 2001 by the second/);
    } finally { other.stop(); }
  });
  it('the level comes while it is read: everything is read again, and the change that is too late is lost', async () => {
    w.level = 0; await write(B + 5);
    let asked = 0; // The first question for the ledger says that nothing is listed, every later one has the new rules.
    w.alter = (r, q) => { if (/ledger$/.test(q.scope) && ++asked > 1) r.account.activations = [{ version: 'v2-kourou', kourouPatch: 1, blockIndex: B }]; return r; };
    expect(await row()).toMatchObject({ pair: 'lost', code: 'KERNEL_UPDATE_PASSED' });
    asked = 0; w.alter = (r, q) => { if (/ledger$/.test(q.scope) && ++asked % 2 === 0) r.account.activations = [{ version: 'v2-kourou', kourouPatch: 1, blockIndex: B }]; return r; };
    expect(await row()).toMatchObject({ state: 'unread', pair: 'unknown', code: 'KERNEL_ACCOUNT_UNREADABLE' });
  });
  it('a second node was named and does not give the block: one alone does not show it', async () => {
    const e = await write(B - 2), other = await new Moving().start();
    try {
      Object.assign(other, { has: [OLD], turned: B, written: [e], blocks: { [e.hash]: B - 2 } });
      expect((await row(twoNodes(other))).pair).toBe('coming');
      other.written = [];
      expect(await row(twoNodes(other))).toMatchObject({ pair: 'unknown', state: 'running' });
    } finally { other.stop(); }
  });
  it('at level 0, with a block that cannot be read: not known', async () => {
    w.level = 0; await write(1500);
    expect((await row()).pair).toBe('coming');
    w.alter = (r, q) => { if (q.query?.entry) delete r.receipt; return r; };
    expect((await row()).pair).toBe('unknown');
  });
  it('the control half alone: an ordinary proof is taken only for what was written beyond KourouPatch2, whatever runs today', async () => {
    w.has = [OLD, C2]; w.activations = [1, 2, 3].map((k) => ({ version: 'v2-kourou', kourouPatch: k, blockIndex: B + k * 100 }));
    const e = await write(B + 250, add(A2)), r = await row();
    expect(r).toMatchObject({ pair: 'unknown', waits: [{ why: 'execution', txHash: e.hash }] });
    expect(r.waits[0]).not.toHaveProperty('provable');
    w.blocks[e.hash] = B + 300;
    expect(await row()).toMatchObject({ pair: 'coming', waits: [{ provable: true }] });
  });
  it('a stranger beside it does not make it known, nor does a verifier of another partition or one for which nobody signs', async () => {
    // C2 alone proves it only by a special proof, so the word hangs on the one beside it.
    for (const [beside, list] of [[X, release], [A9, release], [V1, { ...release, chains: { [MOVING.chainId]: { verifiers: release.chains[MOVING.chainId]!.verifiers } } }]] as const) {
      w.has = [C2, beside]; w.written = []; await write(B + 500, add(A2));
      const r = await row({ release: list });
      expect([beside.address, r.pair, r.waits.some((x) => x.why === 'execution'), r.waits.some((x) => 'provable' in x)]).toEqual([beside.address, 'unknown', true, false]);
    }
  });
  it('a pair of version 5 proves nothing that was written before KourouPatch2', async () => {
    w.has = [A, C]; const e = await write(B);
    expect(await row()).toMatchObject({ pair: 'missing', waits: [{ why: 'execution', provable: false }] });
    w.blocks[e.hash] = B + 1; // The block with which the second level began.
    expect(await row()).toMatchObject({ pair: 'coming', waits: [{ why: 'execution', provable: true }] });
  });
});

describe('the window counts from the block in which the change was written', () => {
  const clock = () => Math.floor(Date.now() / 1000);
  it.each([0, 2])('level %i: one that ends more than an hour beyond seven days after its block is taken by no verifier, so it is not coming', async (level) => {
    w.level = level; const e = await write(B - 9), until = Number((await next()).waits[0]!.until);
    w.times[e.hash] = until - 7 * DAY;
    expect(await row()).toMatchObject({ pair: 'coming', waits: [{ provable: true }] });
    w.times[e.hash] = until - 7 * DAY - HOUR - 1;
    if (level) {
      expect(await row()).toMatchObject({ pair: 'lost', code: 'KERNEL_UPDATE_PASSED' });
      await expect(next()).rejects.toMatchObject({ message: expect.stringMatching(/never runs: its window ends at .*more than the 7 days/), details: { changes: [{ txHash: e.hash, why: 'window', block: B - 9 }] } });
    } else {
      expect(await row()).toMatchObject({ pair: 'missing', waits: [{ why: 'execution', provable: false }] });
      expect((await next()).say[0]).toMatch(/does not run: its window ends at .*more than the 7 days/);
    }
  });
  it.each([0, 2])('level %i: the one of the review, made by the builder with a named beginning, and looked at when it has begun', async (level) => {
    w.level = level; await write(B - 9, add(A2, C2), 9 * DAY);
    const now = clock() + 9 * DAY - 1800; w.age = clock() - now;
    expect((await row({ now })).pair).toBe(level ? 'lost' : 'missing');
  });
  it.each([0, 2])('level %i: without the time of the block it is not known, and nobody gives the account up', async (level) => {
    w.level = level; const e = await write(B - 9); w.times[e.hash] = null;
    const r = await row();
    expect(r).toMatchObject({ pair: 'unknown', state: 'running', waits: [{ why: 'execution', txHash: e.hash }] });
    expect(r.waits[0]).not.toHaveProperty('provable');
    expect(r.say[0]).toMatch(/The time of that block is not known/);
  });
  it('it holds for every verifier, also for one that the validators sign for', async () => {
    w.has = [OLD, V1]; const e = await write(B - 1); w.times[e.hash] = clock() - 4 * DAY;
    expect((await row()).pair).toBe('missing');
    w.times[e.hash] = null;
    expect((await row()).pair).toBe('unknown');
  });
  it.each([0, 2])('level %i: the verifiers count from the block after it, so one second beyond is not known, and nobody gives the account up', async (level) => {
    w.level = level; const e = await write(B - 9), until = Number((await next()).waits[0]!.until);
    for (const beyond of [1, HOUR]) {
      w.times[e.hash] = until - 7 * DAY - beyond;
      const r = await row();
      expect([beyond, r.pair, r.state, r.waits.map((x) => x.why), 'provable' in r.waits[0]!]).toEqual([beyond, 'unknown', 'running', ['execution'], false]);
      expect(r.say[0]).toMatch(/Its window ends more than 7 days after that block.*not known/);
    }
  });
  it('a removal whose window ends in that gap can still run', async () => {
    w.level = 2; w.has = [OLD, A2, C2]; const e = await write(B - 9, remove(A2, C2)), until = clock() + 100 * HOUR;
    for (const beyond of [30, HOUR - 30]) {
      w.times[e.hash] = until - 7 * DAY - beyond;
      expect(await row()).toMatchObject({ pair: 'contested', rivals: [{ txHash: e.hash }] });
    }
  });
  it.each([0, 2])('level %i: the time that one node says ends no account while the other one is silent', async (level) => {
    w.level = level; const other = await new Moving().start(), e = await write(B - 9); w.times[e.hash] = clock() - 4 * DAY;
    try {
      Object.assign(other, { has: w.has, level, turned: B });
      expect(await row(twoNodes(other))).toMatchObject({ pair: 'unknown', state: 'running', waits: [{ why: 'execution', txHash: e.hash }] });
      const { say } = await next(twoNodes(other));
      expect(say.join(' ')).not.toMatch(/both say|new kernel account/);
      // Nor does it make an account safe, when the change takes the pair away.
      w.has = other.has = [OLD, A2, C2]; w.written = []; const away = await write(B - 9, remove(A2, C2)); w.times[away.hash] = clock() - 4 * DAY;
      expect(await row(twoNodes(other))).toMatchObject({ pair: 'contested', rivals: [{ txHash: away.hash }] });
    } finally { other.stop(); }
  });
  it('two nodes have to say the same time', async () => {
    const e = await write(B - 2), other = await new Moving().start(); w.times[e.hash] = clock();
    try {
      Object.assign(other, { has: [OLD], turned: B, written: [e], blocks: { [e.hash]: B - 2 }, times: { [e.hash]: clock() - 100 } });
      await expect(next(twoNodes(other))).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/says that block 1998 is of 20/) });
      other.times[e.hash] = null;
      expect((await row(twoNodes(other))).pair).toBe('unknown');
      other.times[e.hash] = w.times[e.hash]!;
      expect((await row(twoNodes(other))).pair).toBe('coming');
    } finally { other.stop(); }
  });
});

describe('an account that is got ready for a move', () => {
  const moving = () => ({ accounts: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, movingTo: 'BVN2' }] });
  it.each([0, 1, 2])('level %i: the pair of the partition to come proves nothing here, so it is neither seated nor coming', async (level) => {
    w.level = level; w.has = [OLD, A9, C9];
    const r = await row(moving());
    expect(r.pair).toBe('missing');
    expect(r.notes!.join(' ')).toMatch(/A9 and C9, which the account has, read partition BVN2, and the account is on partition BVN1: they prove nothing before it is moved/);
    if (level === 1) return;
    w.has = [OLD]; await write(B - 9, add(A9, C9));
    const way = await row(moving());
    expect(way.pair).toBe('missing');
    expect(way.notes!.join(' ')).toMatch(/A9 and C9, which the account is about to get, read partition BVN2/);
  });
  it('a row of the list that has a role and no partition is no half of a pair for here', async () => {
    const strip = JSON.parse(JSON.stringify(release)) as typeof release;
    delete strip.chains[MOVING.chainId]!.verifiers.find((v) => v.address.toLowerCase() === A.address.toLowerCase())!.partition;
    w.has = [OLD, A9, C9, A];
    expect(await row({ ...moving(), release: strip })).toMatchObject({ pair: 'missing', state: 'waiting' });
  });
  it('one that has a pair for the partition where it is now is seated, until a change takes that away', async () => {
    w.has = [A2, C2]; const e = await write(B + 500, add(A9, C9));
    expect((await row(moving())).pair).toBe('seated');
    w.written = []; w.has = [A2, C2, A9, C9];
    expect((await row(moving())).pair).toBe('seated');
    const away = await write(B + 500, remove(C2));
    expect(away.hash).not.toBe(e.hash);
    const r = await row(moving());
    expect(r).toMatchObject({ pair: 'contested', rivals: [{ txHash: away.hash, leaves: 'unknown' }] });
    expect(r.say.join(' ')).toMatch(/After it the account has no pair for partition BVN1, where it is now/);
  });
});

describe('another change of the same epoch', () => {
  it.each([0, 2])('level %i: a second copy, or another one that leaves the pair too, is no rival', async (level) => {
    w.level = level; const e = await write(B - 9), copy = await write(B - 8, add(A2, C2), 101 * HOUR);
    expect(copy.hash).not.toBe(e.hash);
    expect(await row()).toMatchObject({ pair: 'coming', state: 'running', waits: [{ txHash: e.hash }, { txHash: copy.hash }] });
    expect(await row()).not.toHaveProperty('rivals');
    // One of them is enough, also when it is the second.
    w.times[e.hash] = null;
    expect((await row()).pair).toBe('coming');
    w.written.push(await w.change(add(AGAIN), 99 * HOUR)); w.blocks[w.written[2]!.hash] = B - 8;
    expect(await row()).toMatchObject({ pair: 'contested', rivals: [{ txHash: w.written[2]!.hash, leaves: 'locked' }] });
  });
  it.each([0, 2])('level %i: another signed pair can run first, so it is contested, with the hash', async (level) => {
    w.level = level; await write(B - 9); const other = await write(B - 8, add(A, C));
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: other.hash, signed: true, leaves: 'other' }] });
    const n = await next();
    expect(n).toMatchObject({ newPair: 'contested', ready: false, spec: null });
    expect(n.say[n.waits.length]).toMatch(new RegExp(`another change of this account can run first.*Only one can run.*${other.hash} has all its signatures`));
    expect((await fleet()).pairs).toMatchObject({ contested: 1, coming: 0 });
  });
  it.each([0, 2])('level %i: one that only adds version 4 again would lock the account, and that is said', async (level) => {
    w.level = level; await write(B - 9); const other = await write(B - 8, add(AGAIN));
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: other.hash, signed: true, leaves: 'locked' }] });
    expect((await next()).say.join(' ')).toMatch(/LOCKED FOR GOOD: nobody can pay from it or change it, CERTEN included/);
  });
  it('level 0: one that waits for signatures can still get them', async () => {
    w.level = 0; await write(B - 9);
    const other = w.signed(await w.change(add(AGAIN), 90 * HOUR)); w.waiting = [other];
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: other.hash, signed: false, leaves: 'locked' }] });
    expect((await next()).say.join(' ')).toMatch(/waits for more signatures: let nobody sign it further, or vote no/);
    // After the level nothing that the account has proves what is signed only now, so that one cannot run.
    w.level = 2;
    expect((await row()).pair).toBe('coming');
  });
  it.each([0, 2])('level %i: one in a form that this SDK does not write may run as well', async (level) => {
    w.level = level; await write(B - 9);
    const odd = await w.changeAfter(add(A, C), '99'.repeat(32)); w.written = [...w.written, odd]; w.blocks[odd.hash] = B - 8;
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: odd.hash, signed: true }] });
  });
  it.each([0, 2])('level %i: a second one that is written too late, or whose window is over, contests nothing', async (level) => {
    w.level = level; await write(B - 9); await write(B - 8, add(A, C), -5);
    if (level) await write(B - 1, add(AGAIN));
    expect(await row()).toMatchObject({ pair: 'coming', state: 'running' });
  });
  it.each([0, 2])('level %i: the pair is there, and a signed change takes it out: not seated', async (level) => {
    w.level = level; w.has = [OLD, A2, C2]; const e = await write(B - 9, remove(A2, C2));
    const r = await row();
    expect(r).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: e.hash, signed: true, leaves: 'locked' }] });
    expect(r).not.toHaveProperty('toRemove');
    expect(r.say.join(' ')).toMatch(/The account has the new pair, and a change that takes it away can still run/);
    // One that takes only the old one away, or that nothing which stays can prove, takes nothing.
    w.written = []; await write(level ? B + 500 : B - 9, remove(OLD));
    expect((await row()).pair).toBe('seated');
    if (level) { w.written = []; await write(B + 500, remove(A2, C2)); expect((await row()).pair).toBe('seated'); }
  });
  it('level 1: one that waits for signatures can be proven by the new adapter once version 5 has begun', async () => {
    w.level = 1; w.has = [OLD, A2, C2];
    const e = w.signed(await w.change(remove(C2), 90 * HOUR)); w.waiting = [e];
    expect(await row()).toMatchObject({ pair: 'contested', rivals: [{ txHash: e.hash, signed: false, leaves: 'other' }] });
  });
  it('all is done, and a signed change takes the pair out: not done', async () => {
    w.has = [A2, C2]; await write(B + 500, [...add(A, C), ...remove(C2)]);
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting' });
  });
  it('more entries wait than are looked at: not known', async () => {
    w.level = 0; const e = await write(B - 9), theirs = await w.suggested(add(AGAIN));
    w.waiting = Array.from({ length: 1001 }, () => theirs);
    expect(await row()).toMatchObject({ pair: 'unknown', state: 'waiting', waits: expect.arrayContaining([expect.objectContaining({ why: 'execution', txHash: e.hash, provable: true })]) });
    // The same for those that are written: an older one was not looked for.
    w.waiting = []; w.written = [...Array.from({ length: 1001 }, () => w.with(e, { data: ['00'] })), e];
    expect(await row()).toMatchObject({ pair: 'unknown', waits: expect.arrayContaining([expect.objectContaining({ why: 'execution', txHash: e.hash, provable: true })]) });
  }, 60_000);
});

describe('a verifier that the list does not name is not known to prove', () => {
  const step = (current: { address: string }[], updateLevel: number) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: current.map((v) => v.address), release, partition: 'BVN1', anchor: A2.anchor, updateLevel });
  const why = (f: () => unknown): any => { try { f(); } catch (e) { return e; } throw new Error('it was not refused'); };
  it('version 4 is not offered for removal while it is the only one that is known to prove', () => {
    const e = why(() => step([X, Y, OLD], 0));
    expect(e).toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(new RegExp(`nothing else: ${X.address} and ${Y.address}\\.`)) });
    expect(e.message).not.toMatch(/nothing else:[^.]*A4/);
    // With the validators' verifier beside it, it can go.
    expect(why(() => step([X, V1, OLD], 0)).message).toMatch(/nothing else: [^.]*A4/);
  });
  it('after the level nobody known proves a change: no spec, not lost', () => {
    for (const has of [[OLD, X], [X], [X, Y, OLD]]) expect(why(() => step(has, 2))).toMatchObject({ code: 'KERNEL_VERIFIERS_UNKNOWN', message: expect.stringMatching(/nobody can say from here.*Sign no change/) });
    expect(why(() => step([OLD], 2)).code).toBe('KERNEL_UPDATE_PASSED');
  });
  it('before the level it is version 4 that proves, and the deadline stands', () => {
    const s = step([OLD, X], 0);
    expect(s).toMatchObject({ state: 'add', waitsFor: null, unknown: [X.address], deadline: expect.stringMatching(/Have it RUN before KourouPatch1.*whether 0x(ca)+ proves anything is not known/) });
    expect(s.say.join(' ')).not.toMatch(/The verifiers that the account has now prove it/);
  });
  it('the check before a signature refuses what only such a one could prove', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: base().evm, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: add(A2, C2) }] });
    const f = reviewKernelIntent(intent, { release, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [OLD.address, X.address] } });
    expect(kernelReviewRefuses(f)).toBe(true);
    expect(f.find((x) => x.rule === 'update_level')!.message).toMatch(/nobody can say whether 0x(ca)+/);
  });
});

describe('a change of the rules without a KourouPatch', () => {
  it('ends version 4 too: with its block as the first of the new rules', async () => {
    w.activations = [{ version: 'v2-kourou', blockIndex: B }];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED' });
    const e = await write(B - 1);
    expect((await row()).pair).toBe('lost');
    w.blocks[e.hash] = B - 2;
    const n = await next();
    expect(n).toMatchObject({ newPair: 'coming', updateLevel: 1, waits: [{ block: B - 2, rulesFrom: B }] });
    expect(n.notes.join(' ')).toMatch(/lists a change of the rules without a KourouPatch/);
  });
});

describe('no room, and the change that makes room is under way', () => {
  beforeEach(() => { w.level = 0; w.has = [X, Y, OLD]; });
  it('is waited for, and no other one is asked for', async () => {
    const e = await write(B - 9, remove(X));
    const n = await next();
    expect(n).toMatchObject({ state: 'clear', ready: false, spec: null, newPair: 'missing', waits: [{ why: 'execution', txHash: e.hash, block: B - 9, provable: true }] });
    expect(n.say[0]).toMatch(/^Not yet: the change that makes room is under way: .*Sign no second one/);
    expect(await row()).toMatchObject({ state: 'running', change: 'clear', pair: 'missing' });
    w.written = []; w.waiting = [w.signed(await w.change(remove(Y), 90 * HOUR))];
    expect(await next()).toMatchObject({ state: 'clear', waits: [{ why: 'signatures' }] });
  });
  it('one that makes no room, or takes the only one away that proves, is told as another change', async () => {
    for (const ops of [add(AGAIN), remove(OLD)]) {
      w.written = []; const e = await write(B - 9, ops);
      expect(await next()).toMatchObject({ state: 'clear', ready: false, waits: [{ why: 'different', txHash: e.hash }], differing: [{ txHash: e.hash }] });
    }
  });
  it('one that makes no room is not one to sign, and what it leaves is said', async () => {
    w.waiting = [w.signed(await w.change(remove(OLD), 90 * HOUR))];
    const n = await next();
    expect(n).toMatchObject({ state: 'clear', waits: [{ why: 'different' }] });
    expect(n.say[0]).toMatch(/let nobody sign it further, or vote no.*After it the account has only 0x(ca)+ and 0x(3e)+, and nobody can say whether anything of that proves.*It makes no room/);
    expect(n.say[0]).not.toMatch(/certen pending list/);
    // The one that does make room is still to be signed.
    w.waiting = [w.signed(await w.change(remove(X), 90 * HOUR))];
    expect((await next()).say[0]).toMatch(/whoever still has to sign finds it with `certen pending list`/);
  });
  it('a full account has to lose two: the first one makes no room yet, and is not turned down', async () => {
    w.has = [X, Y, OLD, V1]; w.waiting = [w.signed(await w.change(remove(X), 90 * HOUR))];
    const n = await next();
    expect(n).toMatchObject({ state: 'clear', waits: [{ why: 'different' }] });
    expect(n.say[0]).toMatch(/there is no room yet after it: another one has to go too/);
    expect(n.say[0]).not.toMatch(/let nobody sign it/);
  });
  it('only strangers, and the change to the new pair is signed: whether one of them proves it is not known', async () => {
    w.has = [X]; await write(B - 9);
    const n = await next();
    expect(n).toMatchObject({ newPair: 'unknown', ready: false, waits: [{ why: 'different' }] });
    expect(n.say[0]).toMatch(/After it the account has the new pair too\. Nothing that it keeps and that the release list knows proves it, so whether it can run is not known/);
    w.written = []; w.waiting = [w.signed(await w.change(add(A2, C2), 90 * HOUR))];
    expect((await next()).say[0]).toMatch(/let nobody sign it further, or vote no, until it is known who proves it/);
  });
  it('with none under way the refusal is as before', async () => {
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(/Remove one of these/) });
    await write(B - 9, remove(X), -5);
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_NEXT_PAIR' });
  });
});

describe('little time left', () => {
  it('is counted beside the pairs: less than 72 hours, or what the call says', async () => {
    w.level = 0; await write(B - 9, add(A2, C2), 71 * HOUR);
    expect(await fleet()).toMatchObject({ short: 1, pairs: { coming: 1 }, rows: [{ short: true, waits: [{ short: true }] }] });
    const f = await fleet({ shortSeconds: 24 * HOUR });
    expect(f).toMatchObject({ short: 0, pairs: { coming: 1 } });
    expect(f.rows[0]).not.toHaveProperty('short');
    w.written = []; await write(B - 9, add(A2, C2), 73 * HOUR);
    expect(await fleet()).toMatchObject({ short: 0 });
    for (const shortSeconds of [-1, 1.5, '9' as never]) await expect(next({ shortSeconds })).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID' });
  });
});

describe('at level 0 a signed change in another form', () => {
  it('holds the next one up until its window ends', async () => {
    w.level = 0; const odd = await w.changeAfter(add(OLD), '99'.repeat(32)); // The kernel refuses this one: it has that verifier.
    w.written = [odd];
    expect(await next()).toMatchObject({ ready: true });
    const e = await w.changeAfter(add(AGAIN), '99'.repeat(32)); w.written = [e]; w.blocks[e.hash] = 1990;
    const n = await next();
    expect(n).toMatchObject({ state: 'add', ready: false, spec: null, waits: [{ why: 'different', txHash: e.hash }], differing: [{ txHash: e.hash, signed: true }] });
    expect(await row()).toMatchObject({ state: 'waiting', pair: 'missing', spec: null });
  });
  it('one that cannot be read as an entry for a kernel has no end that could be waited for: it holds nothing up, and nobody counts on the change beside it', async () => {
    w.level = 0; const e = await w.change(add(A2, C2)), data = [...e.transaction.body.entry.data] as string[]; data[0] = data[0]!.slice(0, -2);
    const torn = w.with(e, { data }); w.written = [torn];
    const n = await next();
    expect(n).toMatchObject({ ready: true, newPair: 'missing' });
    expect(n.say.join(' ')).toMatch(new RegExp(`${torn.hash}.*cannot be read as one`));
    await write(1990);
    expect(await row()).toMatchObject({ pair: 'contested', state: 'waiting', rivals: [{ txHash: torn.hash, signed: true, leaves: 'unknown' }] });
  });
});

describe('guards that no test held', () => {
  it('two nodes with the same block of the change, and another first block of the new rules', async () => {
    w.level = 1; // Only the first block of the new rules differs.
    const e = await write(B - 2), other = await new Moving().start();
    try {
      Object.assign(other, { has: [OLD], level: 1, turned: B + 7, written: [e], blocks: { [e.hash]: B - 2 } });
      await expect(next(twoNodes(other))).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/2000.*2007/) });
    } finally { other.stop(); }
  });
  it('more than 1000 entries on the account: an older change was not looked for, so nobody says lost', async () => {
    const e = await w.change(add(A2, C2)), many = w.with(e, { data: ['00'] });
    w.written = Array.from({ length: 1001 }, () => many);
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/more than 1000 entries.*do not give the account up/) });
    expect(await row()).toMatchObject({ state: 'unread', pair: 'unknown' });
  });
  it('windowSeconds: an hour less than seven days, and not a second more', async () => {
    const build = (windowSeconds: number) => buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: base().evm, windowSeconds, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: add(A2, C2) }] });
    expect(KERNEL_RELEASE_WINDOW_AHEAD_S).toBe(KERNEL_MAX_WINDOW_S - 3600);
    await expect(build(KERNEL_RELEASE_WINDOW_AHEAD_S)).resolves.toBeDefined();
    await expect(build(KERNEL_RELEASE_WINDOW_AHEAD_S + 1)).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID' });
  });
});
