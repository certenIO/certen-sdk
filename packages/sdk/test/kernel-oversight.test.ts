import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenClient, buildKernelIntent, openKernelAccounts, writeKernelIntent, type BuildKernelIntentParams } from '../src/index.js';
import { ADI, AT, World, c1, c2, payer, seed } from './helpers/kernel-world.js';

/** VR C11 (K1): the control account of a party obeys two books, its own and the oversight book of its bank, so neither can change who controls the kernel account alone. */
const BANK = 'acc://fdb-oversight.acme/book';
const CONTROL = `${ADI}/control`;
const evm = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };
const V = `0x${'5a'.repeat(20)}`;
const CODE = `0x${'5b'.repeat(32)}`;
const RELEASE = { kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address: V, codeHash: CODE, name: 'V1' }], somebodySigns: [V] } } } as never;
const [b1, b2] = [seed(0x61), seed(0x62)];
let client: CertenClient;
let world: World;
beforeEach(async () => { world = new World(); client = await world.start(); });
afterEach(() => world.stop());
const open = (more = {}) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia'], signer: payer, controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1], pollMs: 5, ...more });
const oversee = (need = 1) => { world.book(BANK, need, b1.publicKey, b2.publicKey); world.accounts[CONTROL].authorities.push({ url: BANK }); };

describe('a control account under two books', () => {
  it('is accepted by a second openKernelAccounts, which signs nothing', async () => {
    await open();
    oversee();
    const n = world.signatures;
    expect((await open()).map((k) => [k.state, k.registered])).toEqual([['deployed', true]]);
    expect(world.signatures).toBe(n);
  });
  it('is accepted for one more chain', async () => {
    await open();
    oversee();
    expect((await open({ chains: ['base-sepolia', 'telcoin-adiri'] })).map((k) => k.state)).toEqual(['deployed', 'deployed']);
  });
  it('takes a change of its verifiers only with both signatures, in either order', async () => {
    await open();
    oversee();
    for (const [first, second] of [[[c1, `${ADI}/control-book/1`], [b1, `${BANK}/1`]], [[b2, `${BANK}/1`], [c2, `${ADI}/control-book/1`]]] as const) {
      const intent = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: 84532, kernel: AT, ops: [{ kind: 'add', addr: V, codeHash: CODE }], salt: `0x${(first === b1 ? '02' : '01').repeat(32)}` }] } as BuildKernelIntentParams);
      const before = world.entries[CONTROL];
      const w = await writeKernelIntent(client, { intent, identity: ADI, page: first[1], signer: first[0], review: { release: RELEASE } });
      expect(world.entries[CONTROL]).toBe(before);
      await client.execute.cosign({ accumTxHash: w.txHash!.replace(/^acc:\/\//, '').slice(0, 64), identity: ADI, signerUrl: second[1], publicKey: second[0].publicKey, sign: second[0].sign as never, release: RELEASE });
      expect(world.entries[CONTROL]).toBe(before! + 1);
    }
  });
});
