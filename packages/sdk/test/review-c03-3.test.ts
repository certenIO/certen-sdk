// Before signing (C03 WP7b, after review 2): every refusal of the set-up and of separate-control comes before the first signature, by name.
import { afterEach, expect, it } from 'vitest';
import { CertenClient, openKernelAccounts, separateKernelControl, setupKernelAccounts, warmUpKernelAccounts } from '../src/index.js';
import { ADI, World, c1, c2, c3, payer, seed } from './helpers/kernel-world.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let world: World;
let client: CertenClient;
afterEach(() => world?.stop());
const keys = [c1, c2, c3].map((k) => k.publicKey);
const two = { identity: ADI, page: `${ADI}/book/1`, control: 'control', controlKeys: keys, controlThreshold: 2, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 300 };
const code = (p: Promise<unknown>) => p.then(() => 'done', (e) => e.code);
const nothingSigned = () => expect([world.signatures, world.log]).toEqual([0, []]);

// M13 before signing: a disabled book T that does not pay stays on the control account, and its page has the paying book as a delegate.
it('separate-control refuses a book that would stay and reaches the paying book, before anything is signed', async () => {
  world = new World(); client = await world.start();
  world.oneBook();
  world.book(`${ADI}/t`, 1, seed(0x48).publicKey);
  world.accounts[`${ADI}/t/1`].keys.push({ delegate: `${ADI}/book` });
  world.others.add(`${ADI}/t`);
  world.accounts[`${ADI}/control`].authorities.push({ url: `${ADI}/t`, disabled: true });
  const e = await separateKernelControl(client, two).catch((x) => x);
  expect(e.code).toBe('KERNEL_CONTROL_BOOK_SHARED');
  expect(e.message).toContain(`${ADI}/t would stay`);
  nothingSigned();
});

// The same case where T comes only while the separation runs: the check at the end still refuses (the second guard), and T stays.
it('the check at the end of separate-control still refuses what came while it ran', async () => {
  world = new World(); client = await world.start();
  world.oneBook();
  world.book(`${ADI}/t`, 1, seed(0x48).publicKey);
  world.accounts[`${ADI}/t/1`].keys.push({ delegate: `${ADI}/book` });
  world.others.add(`${ADI}/t`);
  world.tamper = (principal, body) => {
    const auth = world.accounts[`${ADI}/control`].authorities;
    if (body.type === 'updateAccountAuth' && body.operations.some((x: any) => x.type === 'removeAuthority') && !auth.some((a: any) => a.url === `${ADI}/t`)) auth.push({ url: `${ADI}/t`, disabled: true });
    return { principal, body };
  };
  expect(await code(separateKernelControl(client, two))).toBe('KERNEL_CONTROL_BOOK_SHARED');
  expect(world.signatures).toBeGreaterThan(0);
  expect(world.accounts[`${ADI}/control`].authorities.map((a: any) => a.url)).toContain(`${ADI}/t`);
});

// A control book that is there with one named key, made by somebody else, without credits: the key that must fill it is not here.
it('a control book that only another named key can fill is refused before credits are asked for', async () => {
  world = new World(); client = await world.start();
  world.book(`${ADI}/control-book`, 1, c3.publicKey);
  world.accounts[`${ADI}/control-book/1`].creditBalance = 0;
  expect(await code(setupKernelAccounts(client, two))).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
  nothingSigned();
});

// The control account is there under its own book, 2 of 3, without its first entry, and only one control signer is given.
const thereUnwritten = () => {
  world.book(`${ADI}/control-book`, 2, ...keys);
  world.accounts[`${ADI}/control`] = { type: 'dataAccount', url: `${ADI}/control`, authorities: [{ url: `${ADI}/control-book` }] };
};
it('the warm-up settles who writes both first entries before it signs the first', async () => {
  world = new World(); client = await world.start();
  thereUnwritten();
  world.accounts[`${ADI}/kernel`] = { type: 'dataAccount', url: `${ADI}/kernel`, authorities: [{ url: `${ADI}/book` }] };
  expect(await code(warmUpKernelAccounts(client, { ...two, controlSigners: [c1] }))).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
  nothingSigned();
});
it('openKernelAccounts refuses an unwritten control account it cannot write before the set-up signs the payment account', async () => {
  world = new World(); client = await world.start();
  thereUnwritten();
  expect(await code(openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: keys, controlThreshold: 2, controlSigners: [c1], pollMs: 1, timeoutMs: 300 }))).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
  nothingSigned();
});
