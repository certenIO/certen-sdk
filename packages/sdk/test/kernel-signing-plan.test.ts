import { afterEach, describe, expect, it } from 'vitest';
import { kernelSeparationPlan, kernelSetupPlan, openKernelAccounts, separateKernelControl, setupKernelAccounts, warmUpKernelAccounts, type CertenClient, type KernelSigningPlan } from '../src/index.js';
import { ADI, World, c1, c2, c3, hashOf, payer } from './helpers/kernel-world.js';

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
  it('a book that changed after it was shown is not signed for', async () => {
    await start(); world.oneBook();
    const swap = () => { world.book(`${ADI}/book`, 1, payer.publicKey, '5a'.repeat(32)); world.accounts[`${ADI}/kernel`].authorities = []; return true; };
    await expect(setupKernelAccounts(client, { ...base, beforeSign: swap })).rejects.toBeTruthy();
    expect(world.signatures).toBe(0);
  });
});
