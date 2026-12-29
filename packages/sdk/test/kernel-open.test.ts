import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenClient, openKernelAccounts } from '../src/index.js';
import { AT, World, c1, c2, payer } from './helpers/kernel-world.js';

/** From an identity to kernel accounts, against an Accumulate and a gateway that keep state as the real ones do. */
let client: CertenClient;
let world: World;
beforeEach(async () => { world = new World(); client = await world.start(); });
afterEach(() => world.stop());

const open = (more = {}) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia', 'telcoin-adiri'], signer: payer, controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1], pollMs: 5, ...more });
const ACCOUNTS = ['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control'];
const ALL = [...ACCOUNTS, 'order base-sepolia', 'order telcoin-adiri', 'register', 'register'];

describe('openKernelAccounts', () => {
  it('goes the whole way, and the second time does nothing; the list of checked accounts may name a new one some minutes late', async () => {
    world.listedAfter = 3;
    const steps: string[] = [];
    const done = await open({ onStep: (t: string) => steps.push(t) });
    expect(steps.filter((t) => /list/.test(t))).toEqual(['base-sepolia: deployed; waiting until the list of checked accounts names it']);
    expect(done.map((k) => [k.chain_id, k.state, k.address, k.registered])).toEqual([[84532, 'deployed', AT, true], [2017, 'deployed', AT, true]]);
    expect(world.log).toEqual(ALL);
    await open();
    expect(world.log).toEqual(ALL);
  });

  it.each(['POST /v1/identity/i1/kernels', 'GET /v1/kernel-accounts', '/v1/kernel-accounts/challenge'])('goes on after a stop at %s', async (stopAt) => {
    world.stopAt = stopAt;
    await expect(open()).rejects.toMatchObject({ code: 'DOWN' });
    world.stopAt = undefined;
    expect((await open()).every((k) => k.state === 'deployed' && k.registered)).toBe(true);
    expect(world.log).toEqual(ALL);
  });

  it('says which one failed, and orders it again the next time', async () => {
    world.fail = true;
    expect((await open({ chains: ['base-sepolia'] }))[0]).toMatchObject({ state: 'failed', reason: 'reverted', registered: false });
    world.fail = false;
    expect((await open({ chains: ['base-sepolia'] }))[0]).toMatchObject({ state: 'deployed', registered: true });
  });

  it('stops waiting at its time and says how far it is, without an address', async () => {
    world.never = true;
    const [k] = await open({ chains: ['base-sepolia'], timeoutMs: 1500 });
    expect([k!.state, k!.address, k!.registered]).toEqual(['ordered', undefined, false]);
  });

  it('does not sign for an account that belongs to somebody else', async () => {
    world.otherPrincipal = 'acc://evil.acme/kernel';
    await expect(open({ chains: ['base-sepolia'] })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(world.log).not.toContain('register');
  });

  it('asks nobody to pay when told so', async () => {
    const done = await open({ register: false });
    expect([done.map((k) => k.registered), world.log.includes('register')]).toEqual([[false, false], false]);
  });

  it('asks nobody to sign and orders nothing when the control keys are missing', async () => {
    await expect(open({ controlKeys: undefined })).rejects.toMatchObject({ code: 'KERNEL_CONTROL_KEYS_MISSING' });
    expect([world.log, world.signatures]).toEqual([[], 0]);
  });

  it.each([
    ['a login key of before kernel:write', ['identity:write', 'governance:write', 'billing:read', 'billing:fund'], /kernel:write.*certen login/s],
    ['a key that may not read who pays', ['kernel:write'], /billing:read.*certen login/s],
  ])('%s is told so before anything is signed, ordered or paid (T-422)', async (_n, scopes, says) => {
    world.scopes = scopes;
    await expect(open()).rejects.toMatchObject({ code: 'KERNEL_PAYER_SCOPE_MISSING', message: expect.stringMatching(says) });
    expect([world.log, world.signatures, world.kernels]).toEqual([[], 0, []]);
    world.scopes = ['*'];
    expect((await open()).every((k) => k.registered)).toBe(true);
  });

  it('a gateway that does not say what the key may do: nothing is signed either', async () => {
    world.scopes = undefined;
    await expect(open()).rejects.toMatchObject({ code: 'KERNEL_PAYER_SCOPE_UNKNOWN' });
    expect([world.log, world.signatures]).toEqual([[], 0]);
  });

  it('asks nothing of the key where nobody has to be registered: --no-register, or all paid already; billing:write does too', async () => {
    world.scopes = ['billing:read', 'billing:write'];
    await open();
    world.scopes = ['billing:read'];
    expect((await open()).every((k) => k.registered)).toBe(true);
    world.scopes = [];
    expect((await open({ register: false })).map((k) => k.state)).toEqual(['deployed', 'deployed']);
  });

  it('needs a chain', async () => {
    await expect(open({ chains: [] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});

describe('kernelAccountPaid (review M3-1 N-3)', () => {
  it('finds a paid account by its whole address, on Midnight by 32 bytes and not by the 20 of its name', async () => {
    const { kernelAccountPaid } = await import('../src/index.js');
    const A = `0x${'a1'.repeat(12)}${'b2'.repeat(20)}`;
    const mn = { chain_id: 6436001, kernel: `0x${'b2'.repeat(20)}`, address: A };
    expect(kernelAccountPaid([mn], { chain_id: 6436001, address: A.toUpperCase().replace('0X', '0x') })).toBe(true);
    expect(kernelAccountPaid([mn], { chain_id: 6436001, address: `0x${'77'.repeat(12)}${'b2'.repeat(20)}` })).toBe(false);
    expect(kernelAccountPaid([mn], { chain_id: 6436002, address: A })).toBe(false);
    expect(kernelAccountPaid([{ chain_id: 84532, kernel: `0x${'ab'.repeat(20)}` }], { chain_id: 84532, address: `0x${'AB'.repeat(20)}` })).toBe(true);
    expect(kernelAccountPaid([mn], { chain_id: 6436001 })).toBe(false);
  });
});
