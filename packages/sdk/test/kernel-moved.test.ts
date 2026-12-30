import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_MOVING_TO, KERNEL_PARTITION_MOVED, checkCosigning, buildKernelIntent, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent } from '../src/index.js';
import { KERNEL } from './helpers/honest-kernel.js';
import { SECOND, control, cosignData } from './helpers/kernel-pending.js';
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
    expect([ready.ready, ready.state, ready.spec, ready.move]).toEqual([false, 'done', null, { to: 'BVN2', ready: true }]);
    w.partitions['acc://harbor.acme'] = 'BVN2';
    await expect(next()).rejects.toMatchObject({ code: KERNEL_MOVING_TO, message: expect.stringMatching(/is on partition BVN2 already.*leave the partition to move to out/) });
    const there = await next({ movingTo: undefined });
    expect([there.ready, there.state, 'movingTo' in there.context, there.context.currentVerifiers[at]!.length, there.spec!.legs[0]!.ops.map((o) => o.addr)]).toEqual([true, 'remove', false, 4, [A.address, C.address]]);
  });
  it('kernelNext asks the node whether there is such a partition, and which level runs there', async () => {
    w.partitions['acc://harbor.acme'] = 'BVN1';
    const next = (movingTo: string) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: evm(), accumulateRpc: w.url, release: RELEASE, movingTo });
    w.all = ['BVN1'];
    await expect(next('BVN2')).rejects.toMatchObject({ code: KERNEL_MOVING_TO, message: expect.stringMatching(/has no partition BVN2.*it has BVN1\./), details: { movingTo: 'BVN2', partitions: ['BVN1'] } });
    w.all = ['BVN1', 'BVN2'];
    await expect(next('Directory')).rejects.toMatchObject({ code: KERNEL_MOVING_TO });
    await expect(next('')).rejects.toMatchObject({ code: KERNEL_MOVING_TO });
    expect((await next(' bvn2 ')).context.movingTo).toBe('bvn2');
    expect((await next('BVN2')).say.join('\n')).not.toMatch(/was not checked/);
    // A node that lists none: what its routing table names is there, and of another one it is said that nobody checked.
    w.all = null;
    expect((await next('BVN2')).say.join('\n')).toMatch(/names no BVN2: whether there is such a partition was not checked/);
    w.partitions['acc://other.acme'] = 'BVN2';
    expect((await next('BVN2')).say.join('\n')).not.toMatch(/was not checked/);
    w.has = [A, C, A9, C9]; w.levels = { BVN2: 1 };
    const early = await next('BVN2');
    expect([early.state, early.updateLevel, early.move]).toEqual(['done', 2, { to: 'BVN2', ready: false }]);
    expect(early.say.join('\n')).toMatch(/do not let the account be moved before that/);
    w.levels = { BVN2: null };
    expect((await next('BVN2')).say.join('\n')).toMatch(/About the level on partition BVN2/);
  });
  it('the fleet knows which accounts are to move, and asks nobody to undo what was got ready', async () => {
    w.partitions['acc://harbor.acme'] = 'BVN1'; ran(w, [A, C, A9, C9]);
    const look = async (movingTo?: string, before?: any) => { const f = await kernelFleet({ accounts: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, ...(movingTo === undefined ? {} : { movingTo }) }], evm: evm(), accumulateRpc: w.url, release: RELEASE, anchors: [A.anchor], ...(before ? { before } : {}) }); return { f, row: f.rows[0]! }; };
    const unaware = await look();
    expect([unaware.row.state, unaware.row.change, unaware.row.elsewhere?.partitions]).toEqual(['sign', 'remove', ['BVN2']]);
    expect(unaware.f.notices[0]!.text).toMatch(/remove the adapters[^\n]*A9 [^\n]*C9 [^\n]*which read partition BVN2[^\n]*If Accumulate is about to move the account to partition BVN2[^\n]*do not make this change/);
    expect(unaware.f.notices[0]!.text).not.toMatch(/remove the old adapters/);
    const ready = await look('BVN2', [{ ...unaware.row, since: 5 }]);
    expect(ready.row).toMatchObject({ state: 'waiting', change: 'remove', since: ready.f.at, movingTo: 'BVN2', spec: null, say: expect.arrayContaining([expect.stringMatching(/^Ready for the move/)]) });
    expect([ready.f.left, ready.f.changesLeft, ready.f.notices]).toEqual([1, 1, []]);
    ran(w, [A, C]);
    const add = await look('BVN2');
    expect([add.row.state, add.row.change, add.row.context!.movingTo, add.f.changesLeft]).toEqual(['sign', 'add', 'BVN2', 2]);
    expect(add.f.notices[0]!.text).toMatch(/^Accumulate is to move your account to partition BVN2[^\n]*No chain says so[^]*add the adapters for partition BVN2[^]*RUN before Accumulate moves[^]*--moving-to BVN2/);
    ran(w, [A, C, A2, C2]);
    const room = await look('BVN2');
    expect([room.row.state, room.row.change, room.f.changesLeft]).toEqual(['sign', 'clear', 3]);
    expect(room.f.notices[0]!.text).toMatch(/remove the older adapters, to make room/);
    w.partitions['acc://harbor.acme'] = 'BVN2'; ran(w, [A, C, A9, C9]);
    // The word is over: what comes now is looked at without it (kernel-move-told.test.ts).
    expect((await look('BVN2')).row).toMatchObject({ state: 'sign', change: 'remove' });
    // Two entries for one kernel that disagree about it: neither is taken.
    const twice = await kernelFleet({ accounts: ['BVN2', undefined].map((movingTo) => ({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, movingTo })), evm: evm(), accumulateRpc: w.url, release: RELEASE });
    expect(twice.rows[0]).toMatchObject({ state: 'refused', code: 'KERNEL_FLEET_LIST' });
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

describe('before Accumulate moves an account (movingTo)', () => {
  const at1 = (has: { address: string }[], more: object = {}) => step(has, { partition: 'BVN1', movingTo: 'BVN2', movingToLevel: 2, ...more });
  const said = (...x: Parameters<typeof at1>) => at1(...x).say.join('\n');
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
    expect(s.move).toEqual({ to: 'BVN2', ready: true });
    // There now: asked without the word.
    const after = step([A, C, A9, C9]);
    expect([after.state, after.waitsFor, after.ops.map((o) => o.addr)]).toEqual(['remove', null, [A.address, C.address]]);
  });
  it('without the word of a move, the pair of the other partition would go: the step says to keep it if a move comes', () => {
    const s = step([A, C, A9, C9], { partition: 'BVN1', anchor: A.anchor });
    expect(s.ops.map((o) => o.addr)).toEqual([A9.address, C9.address]);
    expect(s.say.join('\n')).toMatch(/If Accumulate is about to move the account to partition BVN2, which A9 .* and C9 .* read, do not make this change[^]*--moving-to/);
  });
  it('waits for the level as every change does', () => {
    expect(at1([A, C], { updateLevel: null }).waitsFor).toBe('update_unknown');
    expect(at1([A, C], { updateLevel: 1 }).waitsFor).toBe('update');
    expect(at1([C], { updateLevel: 2 }).waitsFor).toBe('special_proof');
    expect(at1([OLD], { updateLevel: 0 }).waitsFor).toBeNull();
    expect(no([OLD], { updateLevel: 2 }).code).toBe('KERNEL_UPDATE_PASSED');
    expect(at1([OLD, A9, C9], { updateLevel: 0, movingToLevel: 0 }).say.join('\n')).toMatch(/prove nothing before KourouPatch2 runs on partition BVN2: do not let the account be moved before that/);
  });
  it('makes room only by what the account can do without until the move', () => {
    const m = no([OLD, A, C]).message;
    expect(m).toMatch(new RegExp(`Remove one of these in a change of its own first, and nothing else: A4 \\(${OLD.address}\\)\\.`));
    // At level 0 only version 4 pays and proves, so it stays, and A and C are no use without each other.
    expect(no([OLD, A, C], { updateLevel: 0 }).message).toMatch(/None of them can go now/);
    expect(no([OLD, A, C], { updateLevel: null }).message).toMatch(/Which can go hangs on the level[^]*could not be read/);
    // The validators' verifier alone pays here: what can go is what neither pays nor proves in its place.
    expect(no([OLD, V1, C]).message).toMatch(new RegExp(`nothing else: A4 \\(${OLD.address}\\) and C \\(${C.address}\\)\\.`));
    // A stranger may prove a change, and is not known to pay; without him nobody proves one.
    const X = { address: `0x${'5e'.repeat(20)}` };
    expect(no([V1, C, X]).message).toMatch(new RegExp(`nothing else: C \\(${C.address}\\) and ${X.address}\\.`));
    expect(no([OLD, C, X]).message).toMatch(new RegExp(`nothing else: A4 \\(${OLD.address}\\) and C \\(${C.address}\\)\\.`));
  });
  it('is refused for an account that has moved already, and for a partition that the list has no pair for', () => {
    expect(why([A, C], { partition: 'BVN2', movingTo: 'BVN2' })!.code).toBe(KERNEL_PARTITION_MOVED);
    expect(why([A9, C9], { partition: 'BVN1', movingTo: 'BVN2' })!.code).toBe(KERNEL_PARTITION_MOVED);
    expect(why([A, C], { partition: 'BVN1', movingTo: 'bvn1' })!).toMatchObject({ code: KERNEL_MOVING_TO, message: expect.stringMatching(/is on partition BVN1 already/) });
    for (const movingTo of ['', '  ', 7]) expect(no([A, C], { movingTo }).code).toBe(KERNEL_MOVING_TO);
    expect(no([A, C], { movingTo: 'BVN7' }).message).toMatch(/no pair of adapters for partition BVN7/);
  });
  it('with two whole pairs the older one goes first, both halves in one change, and the other proves it', async () => {
    const s = at1([A, C, A2, C2]);
    expect([s.state, s.waitsFor, s.ops]).toEqual(['clear', null, [{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }]]);
    expect(s.deadline).toMatch(/has to have RUN before Accumulate moves the account/);
    expect(s.say.join('\n')).toMatch(/removes A and C together, to make room for A9 and C9 of partition BVN2[^]*A2 and C2 stay, prove it[^]*the next change adds A9 and C9[^]*Both have to have RUN/);
    expect(s.elsewhere).toBeUndefined();
    expect(at1([A, C, A2, C2], { anchors: [A.anchor, A9.anchor] }).ops.map((o) => o.addr)).toEqual([A2.address, C2.address]);
    expect([at1([A, C, A2, C2], { updateLevel: 1 }), at1([A, C, A2, C2], { updateLevel: null })].map((x) => x.waitsFor)).toEqual(['update', 'update_unknown']);
    expect(at1([A2, C2]).ops).toEqual(adds);
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: s.ops }] } as never);
    const found = reviewKernelIntent(k, { release: RELEASE, partition: 'BVN1', paymentPartition: 'BVN1', movingTo: 'BVN2', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A, C, A2, C2].map((v) => v.address) } });
    expect(found.filter((f) => f.level === 'refuse' && f.rule !== 'account_authorities_unknown')).toEqual([]);
  });
  it('says that what the account has pays only where that is so, at the level that runs there', () => {
    const PAYS = /what it has for BVN1 pays as before/, NOT = /Nothing that the release list names pays for the account on partition BVN1 now/;
    const cases: [string, { address: string }[], number, boolean][] = [
      ['the pair', [A, C], 2, true], ['the pair, before its time', [A, C], 1, false], ['version 4', [OLD], 0, true], ['version 4, after its end', [OLD], 1, false], ['version 4, long after', [OLD], 2, false],
      ['the control half alone', [C], 2, false], ['the validators', [V1], 1, true], ['a stranger', [{ address: `0x${'5e'.repeat(20)}` }], 2, false],
    ];
    for (const [name, has, updateLevel, does] of cases) {
      const s = said([...has, A9, C9], { updateLevel });
      expect([name, PAYS.test(s), NOT.test(s)]).toEqual([name, does, !does]);
    }
    expect(said([A, C, A9, C9], { updateLevel: 1 })).toMatch(/that begins with KourouPatch2/);
    expect(said([OLD, A9, C9], { updateLevel: 2 })).toMatch(/cannot pay, nor can its verifiers be changed/);
    expect(said([C, A9, C9])).toMatch(/changed only by a proof that gives no results/);
    expect(said([A, C, A9, C9], { updateLevel: null })).toMatch(/could not be read which level[^]*whether what the account has there pays now is not known/);
    expect(said([A, C, A9, C9], { updateLevel: null })).not.toMatch(PAYS);
    expect(said([A, C, A9, C9], { updateLevel: 3 })).toMatch(/does not say whether A knows that level/);
    // Said with the change that adds the pair as well.
    expect(said([C, V1])).not.toMatch(NOT);
    expect(said([C])).toMatch(NOT);
  });
  it('an account that has only version 4 has a second end: KourouPatch1 where it is now', () => {
    const s = at1([OLD], { updateLevel: 0 });
    expect(s.deadline).toMatch(/before Accumulate moves the account[^]*has to be written on Accumulate 2 blocks or more before KourouPatch1 comes on partition BVN1 too: A4 .* proves nothing from KourouPatch1 on, and from there until the move the account can neither pay nor be changed[^]*ask again without a partition to move to: the pair for BVN1 keeps the account going/);
    expect(s.say).toContain(s.deadline);
    expect(said([OLD, A9, C9], { updateLevel: 0 })).toMatch(/pays as before[^]*ends with KourouPatch1 on partition BVN1[^]*neither pay nor be changed/);
    expect(at1([OLD, C], { updateLevel: 0 }).deadline).toMatch(/cannot pay; it can still be changed, by C /);
    // One that has the adapter for payments too stands still only between the two updates.
    for (const has of [[OLD, V1], [OLD, A], [A, C]]) expect(at1(has, { updateLevel: has[0] === A ? 2 : 0 }).deadline).not.toMatch(/KourouPatch1/);
    expect(no([OLD], { updateLevel: 1 }).code).toBe('KERNEL_UPDATE_PASSED');
  });
  it('looks at the level of the partition that it moves to', () => {
    const NOTYET = /A9 and C9 prove nothing before KourouPatch2 runs on partition BVN2: do not let the account be moved before that/;
    for (const has of [[A, C], [A, C, A9, C9]]) {
      for (const movingToLevel of [0, 1, null, undefined]) expect([movingToLevel, NOTYET.test(said(has, { movingToLevel })), at1(has, { movingToLevel }).move]).toEqual([movingToLevel, true, { to: 'BVN2', ready: false }]);
      expect(said(has)).not.toMatch(NOTYET);
      expect(said(has, { movingToLevel: 3 })).toMatch(/runs KourouPatch3 on partition BVN2[^]*whether A9 knows that level/);
    }
    expect(at1([A, C, A9, C9], { movingToLevel: 1 }).say[0]).toMatch(/^Not ready for the move yet/);
    expect(at1([A, C]).move).toEqual({ to: 'BVN2', ready: false });
  });
  it('names a verifier that nobody knows, and counts none of the other partition for a proof', () => {
    const X = { address: `0x${'5e'.repeat(20)}` };
    expect(said([A, X])).toMatch(new RegExp(`has ${X.address} too, which the release list does not name`));
    expect(said([X, A9, C9])).toMatch(new RegExp(`has ${X.address} too, which the release list does not name`));
    // Version 4 has ended, and half of the new pair proves nothing before the move: nobody can prove the other half.
    expect(no([OLD, A9]).code).toBe('KERNEL_UPDATE_PASSED');
    expect(at1([C, A9]).waitsFor).toBe('special_proof');
  });
  it('to make room for a newer pair here, the pair of the other partition would go too: that step has the warning as well', () => {
    const s = step([A, C, A9, C9], { partition: 'BVN1', anchor: A2.anchor });
    expect([s.state, s.ops.map((o) => o.addr)]).toEqual(['clear', [A9.address, C9.address]]);
    expect(s.elsewhere).toMatchObject({ partitions: ['BVN2'], say: expect.stringMatching(/about to move the account to partition BVN2.*do not make this change/) });
    expect(s.say).toContain(s.elsewhere!.say);
    expect(step([A, C, A2, C2], { partition: 'BVN1', anchor: A2.anchor }).elsewhere).toBeUndefined();
  });
  it('is signed only by who says it too: the review refuses the pair without the word, and with it says what it rests on', async () => {
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: at1([A, C]).ops }] } as never);
    const found = (more: object) => reviewKernelIntent(k, { release: RELEASE, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: [A.address, C.address] }, ...more })
      .filter((f) => f.rule === 'verifier_partition').map((f) => f.level);
    expect(found({})).toEqual(['refuse', 'refuse']);
    expect(found({ movingTo: 'BVN3' })).toEqual(['refuse', 'refuse']);
    expect(found({ movingTo: 'BVN2' })).toEqual(['warn', 'warn']);
  });
  it('whatever the account has, and at every level: a step never takes away what still pays or proves here, and only a true "pays as before" is said', () => {
    const all = [A, C, A2, C2, A9, C9, OLD, V1, { address: `0x${'5e'.repeat(20)}` }], ids = (xs: { address: string }[]) => xs.map((v) => v.address.toLowerCase());
    const payer = (x: string, level: number) => (x === OLD.address ? level < 1 : x === V1.address || ([A.address, A2.address].includes(x) && level >= 2));
    let looked = 0;
    for (let bits = 1; bits < 1 << all.length; bits++) {
      const has = all.filter((_v, i) => bits & (1 << i));
      if (has.length > 4) continue;
      for (const updateLevel of [0, 1, 2, 3]) {
        let s; try { s = at1(has, { updateLevel }); } catch (e) { expect((e as { code?: string }).code).toMatch(/^KERNEL_/); continue; }
        looked++;
        const name = `${has.map((v) => ('name' in v ? v.name : 'X')).join(' ')} at ${updateLevel}`, gone = s.ops.filter((o) => o.kind === 'remove').map((o) => o.addr), stay = ids(has).filter((x) => !gone.includes(x));
        const did = ids(has).some((x) => payer(x, updateLevel));
        expect([name, stay.some((x) => payer(x, updateLevel))]).toEqual([name, did]);
        expect([name, s.ops.filter((o) => o.kind === 'add').every((o) => [A9.address, C9.address].includes(o.addr))]).toEqual([name, true]);
        if (s.state === 'done') expect([name, /pays as before/.test(s.say[0]!)]).toEqual([name, did]);
        if (gone.length) expect([name, s.state, stay.length + 2 <= 4, [[A, C], [A2, C2]].some((p) => ids(p).every((x) => stay.includes(x)))]).toEqual([name, 'clear', true, true]);
      }
    }
    expect(looked).toBeGreaterThan(300);
  });
  it('the check of a signature takes the word too, and no other one', async () => {
    const tx = await control(adds);
    const sign = (more: object) => checkCosigning(cosignData(tx, 'approve'), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve', release: RELEASE as never, partition: 'BVN1', paymentPartition: 'BVN1',
      currentVerifiers: { [`84532:${KERNEL}`]: [A.address, C.address] }, ...more }).then((s) => s.text.join('\n'), (e) => `REFUSED ${e.message}`);
    expect(await sign({})).toMatch(/^REFUSED/);
    expect(await sign({ movingTo: 'BVN3' })).toMatch(/^REFUSED/);
    expect(await sign({ movingTo: 'BVN2' })).toMatch(/A9 [^]*nothing until Accumulate has moved the account to BVN2[^]*C9 /);
  });
});
