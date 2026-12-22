// Review 3 of C03 (state/vr/evidence/C03/REVIEW-3.md): an order the gateway would refuse is known before anything is signed, and a control book with
/* eslint-disable @typescript-eslint/no-explicit-any */
// a second page is not taken (fault F9).
import { afterEach, expect, it } from 'vitest';
import { CertenClient, openKernelAccounts, setupKernelAccounts } from '../src/index.js';
import { ADI, World, c1, c2, c3, hashOf, payer } from './helpers/kernel-world.js';

let world: World;
afterEach(() => world?.stop());
const open = (client: CertenClient, more = {}) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1], pollMs: 5, timeoutMs: 2000, ...more });

it.each([
  ['KERNEL_PARTITION_UNSUPPORTED', 422], ['KERNEL_LIGHT_CLIENT_OLD', 503], ['UNKNOWN_CHAIN', 400], ['KERNEL_DEPLOY_LIMIT', 429], ['PAYMENT_REQUIRED', 402], ['KERNEL_DEPLOY_UNAVAILABLE', 503],
])('an order the gateway would refuse with %s is refused by that name before any signature', async (code, status) => {
  world = new World();
  const client = await world.start();
  world.refuseOrder = { status, code };
  const e = await open(client).catch((x) => x);
  expect([e.code, e.message.includes('nothing was signed')]).toEqual([code, true]);
  expect({ checks: world.checks, signatures: world.signatures, log: world.log }).toEqual({ checks: 1, signatures: 0, log: [] });
});

it('every chain is asked before the first signature, and the second one refusing stops it all', async () => {
  world = new World();
  const client = await world.start();
  const answer = world.answer.bind(world);
  world.answer = (m: string, path: string, q: any) => (path.endsWith('/kernels/check') && q.chain === 'telcoin-adiri' ? { status: 422, body: { error: 'x', code: 'KERNEL_PARTITION_UNSUPPORTED' } } : answer(m, path, q));
  expect(await open(client, { chains: ['base-sepolia', 'telcoin-adiri'] }).then(() => 'done', (e) => e.code)).toBe('KERNEL_PARTITION_UNSUPPORTED');
  expect([world.signatures, world.log]).toEqual([0, []]);
});

it('a light client that grows old between the check and the order is refused at the order, in the SDK\'s words, with the accounts set up', async () => {
  world = new World();
  const client = await world.start();
  world.refuseOrderLater = { status: 503, code: 'KERNEL_LIGHT_CLIENT_OLD' };
  const e = await open(client).catch((x) => x);
  expect(e.code).toBe('KERNEL_LIGHT_CLIENT_OLD');
  expect(e.message).toMatch(/young enough when it was asked before the set-up.*stay under your keys/);
  expect(world.log).toEqual(['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control']);
});

it('the check names the two accounts the set-up makes', async () => {
  world = new World();
  const client = await world.start();
  const asked: any[] = [];
  const answer = world.answer.bind(world);
  world.answer = (m: string, path: string, q: any) => { if (path.endsWith('/kernels/check')) asked.push(q); return answer(m, path, q); };
  await open(client);
  expect(asked).toEqual([{ chain: 'base-sepolia', account: `${ADI}/kernel`, control: `${ADI}/control` }]);
});

// F9: a control-book that is there with the named keys on page 1 and the payer key on a page 2.
it('P4 an existing control book with a second page is refused before any signature', async () => {
  world = new World();
  const client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, c3.publicKey);
  world.accounts[`${ADI}/control-book`].pageCount = 2;
  world.accounts[`${ADI}/control-book/2`] = { type: 'keyPage', url: `${ADI}/control-book/2`, keyBook: `${ADI}/control-book`, version: 1, creditBalance: 50_000, keys: [{ publicKeyHash: hashOf(payer.publicKey) }] };
  const r = await setupKernelAccounts(client, { identity: ADI, page: `${ADI}/book/1`, control: 'control', controlKeys: [c1, c2, c3].map((k) => k.publicKey), controlThreshold: 2, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 300 })
    .then(() => 'done', (e) => e.code);
  expect({ r, signatures: world.signatures }).toEqual({ r: 'KERNEL_CONTROL_BOOK_DIFFERS', signatures: 0 });
});

// Review 4: a rule the gateway could not decide is "cannot be ordered yet", by name, before any signature.
it.each([['KERNEL_CHAIN_UNREADABLE', 503], ['ACCOUNT_UNREADABLE', 502]])('a check that could not decide (%s) says the account cannot be ordered yet, naming the rule, before any signature', async (code, status) => {
  world = new World();
  const client = await world.start();
  world.refuseOrder = { status, code, not_checked: [{ rule: 'light_client_old', message: 'the light client could not be read' }] };
  const e = await open(client).catch((x) => x);
  expect([e.code, /cannot be ordered yet: the gateway could not decide light_client_old\. Nothing was signed/.test(e.message)]).toEqual([code, true]);
  expect({ signatures: world.signatures, log: world.log }).toEqual({ signatures: 0, log: [] });
});
