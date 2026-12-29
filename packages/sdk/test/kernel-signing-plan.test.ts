import { afterEach, describe, expect, it } from 'vitest';
import { kernelSeparationPlan, kernelSetupPlan, openKernelAccounts, separateKernelControl, setupKernelAccounts, warmUpKernelAccounts, type CertenClient, type KernelSigningPlan } from '../src/index.js';
import { ADI, World, c1, c2, c3, hashOf, payer, seed } from './helpers/kernel-world.js';

/** Every kernel tool that signs shows first what it will sign and who holds the accounts afterwards, from a node that the gateway did not name. */
let world: World;
let client: CertenClient;
const start = async () => { world = new World(); client = await world.start(); };
afterEach(() => { expect(world.gatewayNodeAsked).toBe(0); world.stop(); });
const base = { identity: ADI, page: `${ADI}/book/1`, control: 'control', signer: payer, controlKeys: [c1, c2, c3].map((k) => k.publicKey), controlThreshold: 2, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 2000 };
const no = (seen: KernelSigningPlan[]) => (p: KernelSigningPlan) => { seen.push(p); return false; };
const untouched = () => expect([world.signatures, world.pending.size, world.log]).toEqual([0, 0, []]);
const pays = { book: `${ADI}/book`, direct: true, pages: [{ url: `${ADI}/book/1`, need: 1, keyHashes: [hashOf(payer.publicKey)], delegates: [] }] };
const controls = { book: `${ADI}/control-book`, direct: true, pages: [{ url: `${ADI}/control-book/1`, need: 2, keyHashes: expect.arrayContaining([c1, c2, c3].map((k) => hashOf(k.publicKey))), delegates: [] }] };
const holders = [{ url: `${ADI}/kernel`, holders: [pays] }, { url: `${ADI}/control`, holders: [controls] }];

describe('the plan before the first signature', () => {
  it('of the set-up: refused, nothing is signed; accepted, exactly its steps run', async () => {
    await start();
    const seen: KernelSigningPlan[] = [];
    await expect(setupKernelAccounts(client, { ...base, beforeSign: no(seen) })).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    untouched();
    expect(seen[0]).toMatchObject({ node: 'kermit.accumulatenetwork.io', identity: ADI, accounts: holders });
    expect(seen[0]!.keys).toEqual([{ page: base.page, publicKeys: [payer.publicKey] }, { page: `${ADI}/control-book/1`, publicKeys: [c1.publicKey, c2.publicKey] }]);
    await setupKernelAccounts(client, { ...base, beforeSign: () => true });
    expect(world.ran).toHaveLength(seen[0]!.steps.length);
    expect((await kernelSetupPlan(client, base, 'accounts')).steps).toEqual([]);
    await expect(warmUpKernelAccounts(client, { ...base, beforeSign: no(seen) })).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    expect(seen[1]!.steps).toHaveLength(2);
  });
  it('of the whole way to a kernel account: asked once, with the registration', async () => {
    await start();
    const seen: KernelSigningPlan[] = [];
    const open = (beforeSign: (p: KernelSigningPlan) => boolean) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: base.controlKeys, controlThreshold: 2, controlSigners: [c1, c2], pollMs: 1, beforeSign });
    await expect(open(no(seen))).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    untouched();
    expect(seen[0]).toMatchObject({ registers: ['base-sepolia'], accounts: holders });
    seen.length = 0;
    expect(await open((p) => { seen.push(p); return true; })).toMatchObject([{ state: 'deployed', registered: true }]);
    expect(seen).toHaveLength(1);
    expect(await open(() => { throw new Error('asked although nothing is left to sign'); })).toMatchObject([{ state: 'deployed', registered: true }]);
  });
  it('of giving the control account its own book', async () => {
    await start(); world.oneBook();
    const seen: KernelSigningPlan[] = [];
    await expect(separateKernelControl(client, { ...base, beforeSign: no(seen) })).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    untouched();
    expect(seen[0]!.accounts).toEqual([holders[1]]);
    expect(seen[0]!.steps.at(-1)).toEqual({ operations: [{ type: 'remove_authority', authority_url: `${ADI}/book`, account_url: `${ADI}/control` }], signedBy: [`${ADI}/book/1`, `${ADI}/control-book/1`] });
    expect(await separateKernelControl(client, { ...base, beforeSign: () => true })).toMatchObject({ state: 'separated' });
    expect(world.ran).toHaveLength(seen[0]!.steps.length);
    expect((await kernelSeparationPlan(client, base)).steps).toEqual([]);
  });
  it('names the book that will hold each account, the key of a registration that is left alone, and who named the sponsor\'s keys', async () => {
    await start();
    const plan = await kernelSetupPlan(client, base, 'accounts');
    expect(plan.steps.map((s) => s.operations[0]).filter((o: any) => o.type === 'create_data_account')).toEqual([
      { type: 'create_data_account', account_url: `${ADI}/kernel`, authority_url: `${ADI}/book` }, { type: 'create_data_account', account_url: `${ADI}/control`, authority_url: `${ADI}/control-book` }]);
    expect(plan.sponsorKeysFrom).toBe('gateway');
    expect((await kernelSetupPlan(client, { ...base, sponsorKeyHashes: ['5b'.repeat(32)] }, 'accounts')).sponsorKeysFrom).toBe('caller');
    const open = { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: base.controlKeys, controlThreshold: 2, controlSigners: [c1, c2], pollMs: 1 };
    await openKernelAccounts(client, { ...open, register: false });
    const seen: KernelSigningPlan[] = [];
    await expect(openKernelAccounts(client, { ...open, beforeSign: no(seen) })).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    expect(seen[0]).toMatchObject({ steps: [], registers: ['base-sepolia'], keys: [{ page: base.page, publicKeys: [payer.publicKey] }] });
  });
  it.each([{ status: 504, code: 'WRITE_NOT_SEEN' }, { status: 502 }])('a signature of which nobody knows what became is not given again: %o', async (answer) => {
    const setUp = () => setupKernelAccounts(client, { ...base, beforeSign: () => true });
    await start(); await setUp();
    const all = world.signatures;
    expect(all).toBeGreaterThan(3);
    // Each signature of the set-up in turn, the further keys of a page among them: those are given in a loop.
    for (let at = 1; at <= all; at++) {
      world.stop(); await start();
      world.unsure = { at, ...answer };
      await expect(setUp()).rejects.toMatchObject({ isRetryable: false });
      expect(world.signatures).toBe(at);
      world.unsure = null;
      await setUp();
      expect((await kernelSetupPlan(client, base, 'accounts')).steps).toEqual([]);
    }
  });
  it('a request that fails after a signature went out: what was sent is named, and the same call goes on', async () => {
    const steps: string[] = [];
    await start();
    await setupKernelAccounts(client, { ...base, beforeSign: () => true, onStep: (t) => { steps.push(t); } });
    expect(steps.length).toBeGreaterThan(2);
    for (let at = 1; at < steps.length; at++) {
      world.stop(); await start();
      let n = 0;
      const e = await setupKernelAccounts(client, { ...base, beforeSign: () => true, onStep: () => { if (++n === at) world.stop(); } }).then(() => { throw new Error('it did not fail'); }, (x: any) => x);
      expect(e.isRetryable, `after step ${at}: ${e.code}`).toBe(false);
      expect(e.sent.length).toBeGreaterThan(0);
      for (const w of e.sent) expect(w.transaction).toMatch(/^[0-9a-f]{64}$/);
      if (e.outcomeUnknown) expect(e.guidance).toMatch(/^This may have been sent \(.*transaction [0-9a-f]{64}\)\. The same call looks at what is on Accumulate first and goes on from there/);
      await start();
    }
    // The last signature of the last step: the ones before it on the same transaction are named too.
    world.stop(); await start();
    await setupKernelAccounts(client, { ...base, beforeSign: () => true });
    const all = world.signatures;
    world.stop(); await start();
    world.unsure = { at: all, status: 502, code: 'BAD_GATEWAY' };
    const last = await setupKernelAccounts(client, { ...base, beforeSign: () => true }).then(() => null, (x: any) => x);
    expect(last).toMatchObject({ isRetryable: false, outcomeUnknown: true });
    expect(last.sent.slice(-3).map((w: any) => w.kind)).toEqual(['governance', 'sign', 'sign']);
  });
  it('a book that changed after it was shown is not signed for', async () => {
    await start(); world.oneBook();
    const swap = () => { world.book(`${ADI}/book`, 1, payer.publicKey, '5a'.repeat(32)); world.accounts[`${ADI}/kernel`].authorities = []; return true; };
    await expect(setupKernelAccounts(client, { ...base, beforeSign: swap })).rejects.toBeTruthy();
    expect(world.signatures).toBe(0);
  });
});

describe('an identity with a second book, whose holder signs elsewhere', () => {
  const BANK = 'acc://bank.acme/policy';
  const banker = seed(0x31);
  const second = async () => { await start(); world.book(BANK, 1, banker.publicKey); world.accounts[ADI].authorities.push({ url: BANK }); };
  const waitingNow = () => [...world.pending].map(([hash]) => hash);
  /** The other holder signs all that waits, with a tool of his own. */
  const theySign = async () => {
    for (const hash of waitingNow()) {
      const q = await client.sign.create({ type: 'pending_tx', targetId: hash, identity: ADI, signerUrl: `${BANK}/1`, publicKey: banker.publicKey, vote: 'approve' });
      await client.sign.submitSignature(q.sign_request_id, { signature: await banker.sign((q.signing_data as any).data_for_signature), publicKey: banker.publicKey });
    }
  };
  /** What a call is given at first. On a loaded machine it can be over before the next step: a call that got nowhere is made again with twice the time. */
  const SHORT = 700;
  /** Called again until it is done, as the messages say. */
  const runs = async (once: (timeoutMs: number) => Promise<unknown>) => {
    let ms = SHORT;
    const call = () => once(ms);
    for (const end = Date.now() + 50_000; Date.now() < end;) {
      let e: any;
      try {
        const done = await call();
        if (Array.isArray(done) && done.some((k) => k.state === 'ordered')) { ms *= 2; continue; }
        return done;
      } catch (x) { e = x; }
      if (e.code === 'KERNEL_SETUP_WAITING' && waitingNow().length === 0) { ms *= 2; continue; }
      expect(e).toMatchObject({ code: 'KERNEL_SETUP_WAITING', message: expect.stringContaining('The same call goes on from here.') });
      const [hashes, signed] = [waitingNow(), world.signatures];
      expect(hashes).toHaveLength(1);
      await expect(call()).rejects.toMatchObject({ code: 'KERNEL_SETUP_WAITING', details: { transaction: expect.stringContaining(hashes[0]!) } });
      expect([waitingNow(), world.signatures]).toEqual([hashes, signed]);
      await theySign();
    }
    throw new Error('it never ends');
  };
  it('the plan says who has to sign too and what waits; run again it makes nothing twice, and goes on to its end', async () => {
    await second();
    const open = (o: object = {}) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: base.controlKeys, controlThreshold: 2, controlSigners: [c1, c2], pollMs: 1, timeoutMs: SHORT, ...o });
    const before = await kernelSetupPlan(client, base, 'accounts');
    expect(before.steps.map((s) => [s.signedBy, s.waitsFor, s.pending])).toEqual([
      [[base.page], [BANK], undefined], [[`${ADI}/control-book/1`], undefined, undefined], [[base.page], [BANK], undefined], [[base.page, `${ADI}/control-book/1`], [BANK], undefined]]);
    expect(before.waitsFor).toEqual([BANK]);
    for (let ms = SHORT; waitingNow().length === 0; ms *= 2) await expect(open({ timeoutMs: ms })).rejects.toMatchObject({ code: 'KERNEL_SETUP_WAITING' });
    const [hash] = waitingNow();
    expect((await kernelSetupPlan(client, base, 'accounts')).steps[0]).toMatchObject({ signedBy: [], pending: hash, waitsFor: [BANK] });
    expect(await runs((timeoutMs) => open({ timeoutMs }))).toMatchObject([{ state: 'deployed', registered: true }]);
    expect(world.log).toEqual(['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control', 'order base-sepolia', 'register']);
  }, 60_000);
  it('the same for a control account that gets its own book', async () => {
    await second(); world.oneBook();
    expect(await runs((timeoutMs) => separateKernelControl(client, { ...base, timeoutMs, beforeSign: () => true }))).toMatchObject({ state: 'separated' });
    expect(world.log).toEqual(['createKeyBook control-book', 'updateKeyPage control-book/1', 'updateAccountAuth control', 'updateAccountAuth control']);
  }, 60_000);
  it('a page that needs a further key which was not given: that book is named too', async () => {
    await start(); world.book(`${ADI}/book`, 2, payer.publicKey, banker.publicKey);
    expect((await kernelSetupPlan(client, base, 'accounts')).steps[0]).toMatchObject({ signedBy: [base.page], waitsFor: [`${ADI}/book`] });
    expect((await kernelSetupPlan(client, { ...base, moreSigners: [banker] }, 'accounts')).waitsFor).toBeUndefined();
  });
});
