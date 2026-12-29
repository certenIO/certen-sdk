import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_MOVING_TO, buildKernelIntent, checkCosigning, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, reviewKernelIntent } from '../src/index.js';
import { KERNEL } from './helpers/honest-kernel.js';
import { SECOND, control, cosignData } from './helpers/kernel-pending.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';

/** What a person is told about a move of the account to another partition (REVIEW-MOVE-2 of the retirement, defects 1 to 8). */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
type Has = { address: string }[];
const chain = RELEASE.chains[MOVING.chainId]!;
/** The pair for a third partition. */
const A8 = { ...A, address: `0x${'a8'.repeat(20)}`, codeHash: `0x${'a8'.repeat(32)}` as const, name: 'A8', partition: 'BVN3', anchor: `0x${'e8'.repeat(20)}` };
const C8 = { ...C, address: `0x${'c8'.repeat(20)}`, codeHash: `0x${'c8'.repeat(32)}` as const, name: 'C8', partition: 'BVN3', anchor: `0x${'e8'.repeat(20)}` };
const WIDE = { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, verifiers: [...chain.verifiers, A8, C8] } } };
const step = (has: Has, more: object = {}) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: has.map((v) => v.address), release: WIDE, partition: 'BVN1', updateLevel: 2, movingTo: 'BVN2', movingToLevel: 2, ...more });
const why = (has: Has, more: object = {}): any => { try { step(has, more); return { message: 'not refused' }; } catch (e) { return e; } };
const removal = (...v: Has) => v.map((x) => ({ kind: 'remove', addr: x.address }));
const addition = (...v: { address: string; codeHash: string }[]) => v.map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash }));
const review = async (ops: object[], has: Has, more: object = {}) => reviewKernelIntent(await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops }] } as never),
  { release: WIDE, partition: 'BVN1', paymentPartition: 'BVN1', updateLevel: 2, currentVerifiers: { [`${MOVING.chainId}:${MOVING.kernel}`]: has.map((v) => v.address) }, ...more } as never);

describe('1: a removal of what the account was got ready with', () => {
  it('is a warning of the review, for whoever builds it, and names the partition', async () => {
    const said = (await review(removal(A9, C9), [A, C, A9, C9])).filter((f) => f.rule === 'verifier_partition');
    expect(said).toEqual([expect.objectContaining({ level: 'warn', message: expect.stringMatching(/takes away what the account has for another partition than BVN1[^]*about to move the account to partition BVN2, which A9 [^]* and C9 [^]* read, do not make this change/) })]);
    expect((await review(removal(A2, C2), [A, C, A2, C2])).map((f) => f.rule)).not.toContain('verifier_partition');
    expect((await review(removal(A9, C9), [A, C])).map((f) => f.rule)).not.toContain('verifier_partition');
  });
  it('is said to a further signer', async () => {
    const tx = await control(removal(A9, C9));
    const s = await checkCosigning(cosignData(tx, 'approve'), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve', release: WIDE as never, partition: 'BVN1', paymentPartition: 'BVN1', currentVerifiers: { [`84532:${KERNEL}`]: [A, C, A9, C9].map((v) => v.address) } });
    expect(s.text.join('\n')).toMatch(/about to move the account to partition BVN2[^]*do not make this change/);
  });
});

describe('2: room, where a pair for a third partition is in the way', () => {
  it('both halves of it go in one change that the review takes', async () => {
    const s = step([A, C, A8, C8]);
    expect([s.state, s.waitsFor, s.ops]).toEqual(['clear', null, removal(A8, C8)]);
    expect(s.say.join('\n')).toMatch(/removes A8 and C8 together, to make room for A9 and C9 of partition BVN2[^]*neither BVN1, where the account is, nor BVN2/);
    expect(s.elsewhere?.partitions).toEqual(['BVN3']);
    expect(s.move).toEqual({ to: 'BVN2', ready: false });
    expect((await review(s.ops, [A, C, A8, C8])).filter((f) => f.level === 'refuse' && f.rule !== 'account_authorities_unknown')).toEqual([]);
    expect(step([A, C, A8, C8], { updateLevel: 1 }).waitsFor).toBe('update');
    expect(step([A, C]).state).toBe('add');
  });
  it('what is there of the pair to move to is never offered to go', () => {
    const m = why([A, C, A2, A9]).message;
    expect(m).toMatch(new RegExp(`nothing else: A2 \\(${A2.address}\\)\\.`));
    expect(m).not.toMatch(/A9 \(/);
  });
  it('with nobody who can prove it, that is what is said', () => {
    expect(why([OLD, A8, C8, A9], { updateLevel: 2 }).code).toBe('KERNEL_UPDATE_PASSED');
  });
});

describe('4: the verifier of the validators, marked (T-337)', () => {
  it('beside version 4 the account gets the deadline of KourouPatch1, and is not said to pay after it', () => {
    const marked = { release: { ...WIDE, chains: { [MOVING.chainId]: { ...WIDE.chains[MOVING.chainId]!, nobodySigns: [V1.address] } } } };
    expect(step([OLD, V1], { updateLevel: 0, ...marked }).deadline).toMatch(/before KourouPatch1 comes on partition BVN1 too/);
    expect(step([OLD, V1], { updateLevel: 0 }).deadline).not.toMatch(/KourouPatch1/); // that list says that somebody signs
    expect(why([OLD, V1], { updateLevel: 1, ...marked }).code).toBe('KERNEL_UPDATE_PASSED');
  });
});

describe('5: version 4 and a pair, before KourouPatch2', () => {
  it('says when there will be room, and what may not happen before', () => {
    for (const updateLevel of [0, 1]) {
      const m = why([OLD, A, C], { updateLevel }).message;
      expect(m).toMatch(new RegExp(`Ask again when KourouPatch2 runs on partition BVN1: then A4 \\(${OLD.address}\\) can go\\. Do not let the account be moved before that\\.`));
      expect(m).toMatch(/The change that adds A9 and C9 has to have RUN before Accumulate moves the account/);
    }
    expect(why([OLD, A, C]).message).not.toMatch(/Ask again when/);
  });
});

describe('6: which of two whole pairs goes', () => {
  it('says that the order of the list decides, and takes the anchor of the one to keep', () => {
    const s = step([A, C, A2, C2]);
    expect(s.ops).toEqual(removal(A, C));
    expect(s.say.join('\n')).toMatch(new RegExp(`names A and C first, and so it is taken for the older one\\. To keep it instead, name its anchor ${A.anchor}`));
    const kept = step([A, C, A2, C2], { keepAnchor: A.anchor });
    expect(kept.ops).toEqual(removal(A2, C2));
    expect(kept.say.join('\n')).not.toMatch(/taken for the older/);
    expect(step([A, C, A2, C2], { keepAnchor: A.anchor, anchor: A9.anchor }).ops).toEqual(removal(A2, C2));
    for (const keepAnchor of [A9.anchor, `0x${'77'.repeat(20)}`]) expect(why([A, C, A2, C2], { keepAnchor }).message).toMatch(/no whole pair for partition BVN1 with the anchor/);
  });
});

describe('from the nodes', () => {
  let w: Moving;
  beforeEach(async () => { w = await new Moving().start(); w.partitions['acc://harbor.acme'] = 'BVN1'; });
  afterEach(() => { w.stop(); });
  const evm = () => kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url });
  const at = { chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control };
  const next = (more: object = {}) => kernelNext({ ...at, evm: evm(), accumulateRpc: w.url, release: RELEASE, anchors: [A.anchor], ...more } as never);
  const look = async (account: object, before?: readonly object[]) => { const f = await kernelFleet({ accounts: [{ ...at, ...account }], evm: evm(), accumulateRpc: w.url, release: RELEASE, anchors: [A.anchor], ...(before ? { before } : {}) } as never); return { f, row: f.rows[0]! }; };

  it('3: a preparation that is signed by some is not turned down by whoever was not told of the move', async () => {
    w.waiting = [w.signed(await w.change(addition(A9, C9)))];
    const r = await next(), text = r.say.join('\n');
    expect(r.differing).toMatchObject([{ forPartition: 'BVN2' }]);
    expect(text).toMatch(/adds A9 and C9 for partition BVN2: so an account is got ready[^]*keep nobody from signing it[^]*--moving-to[^]*If you know that no move is coming, vote no/);
    expect(text).not.toMatch(/let nobody sign it further/i);
    expect((await look({})).row).toMatchObject({ state: 'waiting', change: null });
    // Beside a change that is due it is said too, and one that adds nothing for another partition is judged as before.
    ran(w, [A2, C2]); w.waiting = [w.signed(await w.change(addition(A9, C9)))];
    expect((await next()).say.join('\n')).toMatch(/keep nobody from signing it[^]*; it is over at/);
    w.waiting = [w.signed(await w.change(addition(V1)))]; ran(w, [A, C]); w.waiting = [w.signed(await w.change(addition(V1)))];
    const plain = await next();
    expect([plain.differing[0]!.forPartition, plain.say.join('\n')]).toEqual([undefined, expect.stringMatching(/Let nobody sign it further/)]);
  });
  it('3: the fleet remembers the word of an earlier look, asks for nothing without it, and lets go when it is taken back', async () => {
    const first = await look({ movingTo: 'BVN2' });
    expect(first.row).toMatchObject({ state: 'sign', change: 'add', movingTo: 'BVN2' });
    let rows: readonly object[] = first.f.rows;
    for (const has of [[A, C], [A, C, A9, C9]] as Has[]) {
      ran(w, has);
      const f = await look({}, rows);
      expect(f.row).toMatchObject({ state: 'waiting', moveUnsaid: 'BVN2', spec: null, say: expect.arrayContaining([expect.stringMatching(/^An earlier look was told that Accumulate will move this account to partition BVN2, and this one was not/)]) });
      expect([f.row.movingTo, f.f.left, f.f.count.done, f.f.notices]).toEqual([undefined, 1, 0, []]);
      rows = f.f.rows; // and the one after it still knows
    }
    w.silent = 9;
    const blind = await look({}, rows);
    expect(blind.row).toMatchObject({ state: 'unread', moveUnsaid: 'BVN2' });
    w.silent = 0;
    expect((await look({ movingTo: 'BVN2' }, blind.f.rows)).row).toMatchObject({ state: 'waiting', change: 'remove', movingTo: 'BVN2' });
    const off = await look({ movingTo: null }, rows);
    expect([off.row.state, off.row.moveUnsaid, off.row.elsewhere?.partitions]).toEqual(['sign', undefined, ['BVN2']]);
    expect((await look({}, off.f.rows)).row.state).toBe('sign');
    // An account that is there by now needs no word.
    w.partitions['acc://harbor.acme'] = 'BVN2';
    expect((await look({}, rows)).row).toMatchObject({ state: 'sign', change: 'remove' });
  });
  it('7: the word that is no longer needed holds nothing up', async () => {
    ran(w, [A, C, A9, C9]);
    const ready = await look({ movingTo: 'BVN2' });
    w.partitions['acc://harbor.acme'] = 'BVN2';
    const { row, f } = await look({ movingTo: 'BVN2' }, ready.f.rows.map((r) => ({ ...r, since: 5 })));
    expect(row).toMatchObject({ state: 'sign', change: 'remove', since: f.at, notes: [expect.stringMatching(/^Accumulate has moved the account to partition BVN2 already/)], say: expect.arrayContaining([expect.stringMatching(/Leave it out from now on/)]) });
    expect(ready.row).toMatchObject({ state: 'waiting', change: 'remove', movingTo: 'BVN2' }); // another change than the one that is due now, though both are called `remove`
    expect((await look({ movingTo: 'bvn2' })).row.state).toBe('sign');
    expect([row.movingTo, row.spec!.legs[0]!.ops.map((o) => o.addr), 'movingTo' in row.context!]).toEqual([undefined, [A.address, C.address], false]);
    expect(f.notices[0]!.text).not.toMatch(/--moving-to BVN2/i);
    // One that has nothing for where it is now stays refused.
    ran(w, [A, C]);
    expect((await look({ movingTo: 'BVN2' })).row).toMatchObject({ state: 'refused', code: 'KERNEL_PARTITION_MOVED' });
  });
  it('8: a second node is asked about the level of the partition to move to as well', async () => {
    ran(w, [A, C, A9, C9]);
    const other = await new Moving().start(); other.partitions['acc://harbor.acme'] = 'BVN1'; ran(other, [A, C, A9, C9]);
    const ask = () => next({ movingTo: 'BVN2', secondAccumulateRpc: 'https://second.example', fetch: ((u: any, i: any) => fetch(String(u).includes('second.example') ? other.url : u, i)) as typeof fetch });
    try {
      expect((await ask()).move).toEqual({ to: 'BVN2', ready: true });
      other.levels = { BVN2: 1 };
      const apart = await ask();
      expect([apart.updateLevel, apart.move]).toEqual([2, { to: 'BVN2', ready: false }]);
      expect(apart.say.join('\n')).toMatch(/About the level on partition BVN2/);
    } finally { other.stop(); }
  });
  it('one word for all accounts is refused by name', async () => {
    await expect(kernelFleet({ accounts: [at], movingTo: 'BVN2', evm: evm(), accumulateRpc: w.url, release: RELEASE } as never)).rejects.toMatchObject({ code: KERNEL_MOVING_TO, message: expect.stringMatching(/for each account, and not for all/) });
  });
});
