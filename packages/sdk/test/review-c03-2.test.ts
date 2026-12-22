// Review 2 of C03 (state/vr/evidence/C03/REVIEW-2.md): the reviewer's probes P2 and P3, and tests for the planted faults M13 and M5 that survived.
import { afterEach, expect, it } from 'vitest';
import { separateKernelControl, setupKernelAccounts, type CertenClient } from '../src/index.js';
import { pageOf } from '../src/kernel/node.js';
import { ADI, World, c1, c2, c3, hashOf, payer, seed } from './helpers/kernel-world.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let world: World;
let client: CertenClient;
afterEach(() => world?.stop());
const keys = [c1, c2, c3].map((k) => k.publicKey);
const two = { identity: ADI, page: `${ADI}/book/1`, control: 'control', controlKeys: keys, controlThreshold: 2, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 300 };
const code = (p: Promise<unknown>) => p.then(() => 'done', (e) => e.code);

// S8: a control book that is there with the named keys, one entry of which also names a delegate book, is not the planned book.
it('P2 an existing control book whose entry also names a delegate is refused', async () => {
  world = new World(); client = await world.start();
  world.book(`${ADI}/control-book`, 2, ...keys);
  world.book(`${ADI}/other`, 1, payer.publicKey);
  world.accounts[`${ADI}/control-book/1`].keys[1] = { publicKeyHash: hashOf(c2.publicKey), delegate: `${ADI}/other` };
  expect(await code(setupKernelAccounts(client, two))).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
  expect(world.signatures).toBe(0);
});

// M6: the payment account keeps the control book as a disabled authority: the gateway breaks shared_key_book.
it('P3 a disabled control book on the payment account is refused', async () => {
  world = new World(); client = await world.start();
  world.book(`${ADI}/control-book`, 2, ...keys);
  world.accounts[`${ADI}/kernel`] = { type: 'dataAccount', url: `${ADI}/kernel`, authorities: [{ url: `${ADI}/book` }, { url: `${ADI}/control-book`, disabled: true }] };
  world.entries[`${ADI}/kernel`] = 1;
  expect(await code(setupKernelAccounts(client, two))).toBe('KERNEL_CONTROL_BOOK_SHARED');
  expect(world.signatures).toBe(0);
});

// M13: separate-control leaves a disabled book T that does not pay, but whose page has the paying book as a delegate. The last check must read T, as the
// gateway does (shared_key_book), and not answer `separated`.
it('the last check of separate-control counts a disabled book left on the control account', async () => {
  world = new World(); client = await world.start();
  world.oneBook();
  world.book(`${ADI}/t`, 1, seed(0x48).publicKey);
  world.accounts[`${ADI}/t/1`].keys.push({ delegate: `${ADI}/book` });
  world.others.add(`${ADI}/t`);
  world.accounts[`${ADI}/control`].authorities.push({ url: `${ADI}/t`, disabled: true });
  expect(await code(separateKernelControl(client, two))).toBe('KERNEL_CONTROL_BOOK_SHARED');
  expect(world.accounts[`${ADI}/control`].authorities.map((a: any) => a.url)).toContain(`${ADI}/t`);
});

// M5: a page entry that is neither a key nor a book is not read as nothing.
it('a page entry with neither a key nor a book is not read', () => {
  expect(() => pageOf('acc://a.acme/b/1', { keys: [{ publicKeyHash: 'aa'.repeat(32) }, {}] })).toThrow(/neither a key nor a key book/);
  expect(() => pageOf('acc://a.acme/b/1', { keys: [{ publicKeyHash: 'zz' }] })).toThrow(/neither a key nor a key book/);
});
