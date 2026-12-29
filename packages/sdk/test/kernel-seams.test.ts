import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildKernelIntent, checkCosigning, kernelEvmReaderFromRpc, kernelFleet, kernelNext, nextAdapterStep, type KernelClaims } from '../src/index.js';
import { honestGovernance } from './helpers/honest-gateway.js';
import { ADI, KERNEL } from './helpers/honest-kernel.js';
import { ACCOUNT, PAYEE, SECOND, control, cosignData } from './helpers/kernel-pending.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from './helpers/kernel-moving.js';

/** Where the retirement of the validators' verifier (`nobodySigns`) meets the move of an account to another partition (`movingTo`). */
const { A, C, A2, C2, A9, C9, OLD, V1 } = PAIRS;
type Has = { address: string }[];
const chain = RELEASE.chains[MOVING.chainId]!;
const STOPPED = { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [V1.address] } } };
const step = (has: Has, more: object = {}) => nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: has.map((v) => v.address), release: STOPPED, partition: 'BVN1', updateLevel: 2, movingTo: 'BVN2', movingToLevel: 2, ...more });
const why = (has: Has, more: object = {}): any => { try { step(has, more); return null; } catch (e) { return e; } };
const LEVELS = [0, 1, 2, 3];

describe('the step before a move, for an account that has V1', () => {
  it('V1 alone: nobody can get it ready, at any level and whatever partition is named', () => {
    for (const updateLevel of [null, ...LEVELS]) for (const movingTo of ['BVN2', 'BVN1', 'BVN7']) {
      const e = why([V1], { updateLevel, movingTo });
      expect([updateLevel, movingTo, e?.code]).toEqual([updateLevel, movingTo, 'KERNEL_NOBODY_SIGNS']);
      expect(e.message).toMatch(/Make a new kernel account/);
    }
    // A list that marks it neither way says the same: the validators are off. Only one that says that somebody signs lets it prove.
    expect(why([V1], { release: { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: chain.verifiers } } } }).code).toBe('KERNEL_NOBODY_SIGNS');
    expect(step([V1], { release: RELEASE })).toMatchObject({ state: 'add', waitsFor: null });
  });
  it.each([['version 4', [OLD]], ['the half for changes', [C]], ['the half for payments', [A]], ['a pair of which half is there for the new partition', [A2, C9]]] as [string, Has][])('V1 beside %s decides nothing: the step is that of the account without it, at every level', (_n, has) => {
    for (const updateLevel of [null, ...LEVELS]) {
      const [bare, with1] = [has, [V1, ...has]].map((h) => { try { const s = step(h, { updateLevel }); return [s.state, s.waitsFor, s.ops, s.deadline, s.move]; } catch (e) { return [(e as any).code]; } });
      expect([updateLevel, with1]).toEqual([updateLevel, bare]);
    }
  });
  it('is held and named, and proves and pays nothing', () => {
    for (const updateLevel of LEVELS) {
      const s = step([V1, C], { updateLevel }), text = s.say.join('\n');
      expect([updateLevel, s.state, s.unsigned, s.waitsFor]).toEqual([updateLevel, 'add', [`V1 (${V1.address})`], updateLevel < 2 ? 'update' : updateLevel === 2 ? 'special_proof' : null]);
      expect(text).toMatch(/V1 \(0x(b1)+\), for which nobody signs any more: it proves nothing before the move or after it/);
      expect(text).toMatch(/Nothing that the release list names pays/);
      expect(text).not.toMatch(/validators sign/);
    }
  });
  it('beside version 4 the deadline of the update stands, and after it nobody proves the pair of the new partition', () => {
    expect(step([V1, OLD], { updateLevel: 0 }).deadline).toMatch(/before KourouPatch1 comes on partition BVN1 too/);
    for (const updateLevel of [1, 2, 3]) expect(why([V1, OLD], { updateLevel })).toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/nobody signs for V1/) });
  });
  it('ready: it is said to go, and that the old pair pays until then', () => {
    const s = step([V1, A9, C9, OLD], { updateLevel: 0 });
    expect(s).toMatchObject({ state: 'done', move: { to: 'BVN2', ready: true }, unsigned: [expect.stringMatching(/^V1/)] });
    expect(s.say.join('\n')).toMatch(/pays as before[^]*That ends with KourouPatch1/);
    const late = step([V1, A9, C9, OLD], { updateLevel: 2 });
    expect(late.say[0]).not.toMatch(/pays as before/);
    expect(late.say.join('\n')).toMatch(/Nothing that the release list names pays for the account[^]*nor can its verifiers be changed/);
  });
  it('without room it is V1 that goes, whatever else could', () => {
    expect(why([A, C, V1]).message).toMatch(new RegExp(`Remove one of these in a change of its own first, and nothing else: V1 \\(${V1.address}\\)\\.`));
    expect(why([A, C, OLD, V1], { updateLevel: 2 }).message).toMatch(new RegExp(`nothing else: V1 \\(${V1.address}\\)\\.`));
    // Below KourouPatch2 the pair proves nothing yet, so nobody could prove even that.
    expect(why([A, C, V1], { updateLevel: 1 }).message).toMatch(/None of them can go now/);
    expect(step([A, C, A2, C2]).state).toBe('clear');
    // A pair of which one half is dead is no older pair to be cleared away: its dead half goes first, and the living one stays what it is.
    const half = { release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [A.address] } } } };
    expect(why([A, C, A2, C2], half).message).toMatch(new RegExp(`nothing else: A \\(${A.address}\\)\\.`));
    // A9 proves nothing before the move, so C, which alone can prove, is not named.
    const B4 = { ...OLD, address: `0x${'b4'.repeat(20)}`, name: 'B4' };
    const wide = { release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, verifiers: [...chain.verifiers, B4] } } }, updateLevel: 3 };
    expect(why([C, OLD, A9, B4], wide).message).toMatch(new RegExp(`nothing else: A4 \\(${OLD.address}\\) and B4 \\(${B4.address}\\)\\.`));
  });
  it('with the pair for the new partition and nothing else that works, the move itself is the help, and only when that is where it goes', () => {
    for (const has of [[V1, A9, C9], [A9, C9]] as Has[]) {
      const e = why(has);
      expect(e).toMatchObject({ code: 'KERNEL_PARTITION_MOVED', details: { partition: 'BVN1', movingTo: 'BVN2' } });
      expect(e.message).toMatch(/nothing to sign\. A9 and C9 work when Accumulate has moved the account to BVN2, and KourouPatch2 runs there/);
      expect(e.message).not.toMatch(/moving the account back/);
    }
    expect(why([V1, A9, C9]).message).toMatch(/nobody signs for V1/);
    // Half of that pair is dead: the move does not help either.
    expect(why([A9, C9], { release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [A9.address] } } } }).message).toMatch(/moving the account back/);
    for (const [has, movingTo] of [[[V1, A9, C9], 'BVN3'], [[V1, A9], 'BVN2'], [[V1, A9, C9], undefined]] as [Has, string | undefined][]) expect(why(has, { movingTo }).message).toMatch(/moving the account back/);
  });
  it('a pair that is marked itself is none to move to, and the refusal names what is marked and the partition of the move', () => {
    for (const bad of [[A9, C9], [A9], [C9]]) {
      const names = bad.map((x) => `${x.name} \\(${x.address}\\)`).join(' and ');
      expect(why([A, C], { release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: bad.map((x) => x.address) } } } }))
        .toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(new RegExp(`nobody signs for ${names} any more, and has no other pair for partition BVN2`)) });
    }
    // What is marked has another anchor than the one that was asked for: it is not the reason.
    expect(why([A, C], { anchor: `0x${'77'.repeat(20)}`, release: { ...RELEASE, chains: { [MOVING.chainId]: { ...chain, nobodySigns: [A9.address] } } } }).message).toMatch(/^(?!.*nobody signs).*no pair of adapters for partition BVN2/);
    // Nothing is marked there: the list just has no pair for it.
    expect(why([A, C], { movingTo: 'BVN7' }).message).toMatch(/no pair of adapters for partition BVN7/);
  });
});

describe('a list of accounts, from the nodes', () => {
  let w: Moving, others: Moving[];
  const CHAINS = [84532, 421614, 11155111];
  beforeEach(async () => { w = await new Moving().start(); others = [await new Moving().start(), await new Moving().start()]; });
  afterEach(() => { for (const x of [w, ...others]) x.stop(); });
  const release = { ...RELEASE, chains: Object.fromEntries(CHAINS.map((c) => [c, STOPPED.chains[MOVING.chainId]!])) };
  const evm = () => {
    const urls = [w, ...others].map((x) => x.url);
    return kernelEvmReaderFromRpc(Object.fromEntries(CHAINS.map((c, i) => [c, urls[i]!])), { fetch: ((u: any, init: any) => fetch(u, init).then(async (r) => { // each stand-in says that it is the first chain
      const b = await r.json() as any, i = urls.findIndex((x) => String(u).startsWith(x));
      if (typeof init?.body === 'string' && init.body.includes('eth_chainId')) b.result = `0x${CHAINS[i]!.toString(16)}`;
      return new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    })) as typeof fetch });
  };
  it('one that moves, one of the old kind and one that waits are told apart, and only the first is asked for a signature', async () => {
    const [old, waits] = others as [Moving, Moving];
    const owners = ['acc://harbor.acme', 'acc://gone.acme', 'acc://slow.acme'];
    for (const [i, x] of [w, old, waits].entries()) { x.control = `${owners[i]}/control`; x.account = `${owners[i]}/kernel`; }
    ran(w, [A, C]); ran(old, [V1]); ran(waits, [A, C, A9, C9]);
    const accounts = CHAINS.map((chainId, i) => ({ chainId, kernel: MOVING.kernel, control: `${owners[i]}/control`, ...(i === 1 ? {} : { movingTo: 'BVN2' }) }));
    const look = (more: object = {}) => kernelFleet({ accounts, evm: evm(), accumulateRpc: w.url, release, anchors: [A.anchor], ...more } as never);
    const f = await look();
    const by = Object.fromEntries(f.rows.map((r) => [r.chainId, r]));
    expect(by[84532]).toMatchObject({ state: 'sign', change: 'add', movingTo: 'BVN2', context: { movingTo: 'BVN2' } });
    expect(by[421614]).toMatchObject({ state: 'refused', code: 'KERNEL_NOBODY_SIGNS', change: null, spec: null });
    expect(by[11155111]).toMatchObject({ state: 'waiting', change: 'remove', movingTo: 'BVN2', spec: null });
    expect(f.count).toMatchObject({ sign: 1, refused: 1, waiting: 1, done: 0 });
    expect([f.left, f.changesLeft, f.changesUnknown]).toEqual([3, 3, 1]);
    expect(f.notices.map((n) => n.control)).toEqual(['acc://harbor.acme/control']);
    // The word for a move does not help the one that nobody can move, and the row keeps the word.
    const moved = await look({ accounts: accounts.map((a) => ({ ...a, movingTo: 'BVN2' })) });
    expect(moved.rows.find((r) => r.chainId === '421614')).toMatchObject({ state: 'refused', code: 'KERNEL_NOBODY_SIGNS', movingTo: 'BVN2' });
  });
  it('an account that is ready and still has V1 says so in its row', async () => {
    ran(w, [V1, OLD, A9, C9]); w.level = 0;
    const at = { chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, movingTo: 'BVN2' };
    const row = (await kernelFleet({ accounts: [at], evm: evm(), accumulateRpc: w.url, release } as never)).rows[0]!;
    expect(row).toMatchObject({ state: 'waiting', change: 'remove', unsigned: [expect.stringMatching(/^V1/)] });
    expect(row.others).toBeUndefined();
    await expect(kernelNext({ ...at, movingTo: 'BVN3', evm: evm(), accumulateRpc: w.url, release } as never)).rejects.toMatchObject({ code: 'KERNEL_NEXT_PAIR' });
  });
});

describe('what a second signer is shown for an account that is moving', () => {
  const now = { [`84532:${KERNEL}`]: [A.address, C.address] };
  const sign = async (tx: any, more: object = {}) => checkCosigning(cosignData(tx, 'approve'), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve', release: STOPPED as never, partition: 'BVN1', paymentPartition: 'BVN1', movingTo: 'BVN2', currentVerifiers: now, ...more })
    .then((s) => s.text.join('\n'), (e) => `REFUSED ${e.code} ${e.message}`);
  /** The payment as the first signer opened it: the claims stand in its header. */
  const payment = async (claims?: KernelClaims) => {
    const k = await buildKernelIntent({ principalOrControlUrl: ACCOUNT, evm: { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` }, legs: [{ chainId: 84532, kernel: KERNEL, calls: [{ target: PAYEE, value: 1000n, data: '0x' }] }], ...(claims ? { claims } : {}) } as never);
    const t = honestGovernance({ type: 'write_data', account_url: k.account, entries: k.items.map((i) => i.slice(2)) }, ADI, k.header.metadata ? { headerMetadata: String(k.header.metadata).slice(2) } : {}).body.signing_data;
    return { transaction: t.transaction, txid: t.transaction_hash };
  };
  const CLAIMS: KernelClaims = { grant: { grantor: 'acc://harbor.acme', grantId: 'g1', version: 2, grantHash: `0x${'a'.repeat(64)}` as never } };
  it('a payment with claims is signed and its claims are said, before the move, ready for it and after it', async () => {
    const tx = await payment(CLAIMS);
    for (const [has, more] of [[[A, C], {}], [[A, C, A9, C9], {}], [[A, C, A9, C9], { partition: 'BVN2', paymentPartition: 'BVN2', movingTo: undefined }]] as [Has, object][]) {
      const said = await sign(tx, { currentVerifiers: { [`84532:${KERNEL}`]: has.map((v) => v.address) }, ...more });
      expect(said).toMatch(/a kernel payment[^]*Claims the Grant g1, version 2, of acc:\/\/harbor\.acme/);
    }
  });
  it('and refused where the account has only V1, claims or not', async () => {
    const only = { currentVerifiers: { [`84532:${KERNEL}`]: [V1.address] } };
    for (const claims of [CLAIMS, undefined]) expect(await sign(await payment(claims), only)).toMatch(/^REFUSED SIGNING_DATA_MISMATCH .*nobody signs for V1 any more: .*this payment/);
  });
  it('the pair for the new partition is signed where something proves it, and not where V1 alone would have to', async () => {
    const tx = await control([A9, C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })) as never);
    expect(await sign(tx)).toMatch(/A9 [^]*nothing until Accumulate has moved the account to BVN2/);
    expect(await sign(tx, { currentVerifiers: { [`84532:${KERNEL}`]: [V1.address, OLD.address] } })).toMatch(/A9 [^]*nothing until Accumulate has moved/);
    expect(await sign(tx, { currentVerifiers: { [`84532:${KERNEL}`]: [V1.address] } })).toMatch(/^REFUSED .*nobody signs for V1 any more: .*this change/);
    expect(await sign(tx, { movingTo: undefined })).toMatch(/^REFUSED .*BVN2/);
  });
});
