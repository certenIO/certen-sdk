import { afterEach, describe, expect, it } from 'vitest';
import { giveKernelOwnAuthority, setupKernelAccounts, type CertenClient } from '../src/index.js';
import { ADI, World, c1, c2, c3, payer, seed } from './helpers/kernel-world.js';

/** C04-A5: an account that inherits its authority gets a list of its own, and whoever could sign for it before can after, and nobody else. */
/* eslint-disable @typescript-eslint/no-explicit-any */
let world: World;
let client: CertenClient;
const BANK = 'acc://bank.acme/policy';
const start = async (w = new World()) => { world = w; client = await w.start(); };
afterEach(() => world?.stop());
const data = (name: string, authorities?: any[]) => { world.accounts[`${ADI}/${name}`] = { type: 'dataAccount', url: `${ADI}/${name}`, ...(authorities ? { authorities } : {}) }; };
const base = { identity: ADI, page: `${ADI}/book/1`, account: 'data', signer: payer, pollMs: 1, timeoutMs: 2000 };
const give = (p: Record<string, unknown> = {}) => giveKernelOwnAuthority(client, { ...base, ...p } as any);
/** Refused by this name with these words, with no signature and nothing pending or changed. */
const refused = async (code: string, words: RegExp, p: Record<string, unknown> = {}) => {
  const [before, signed] = [JSON.stringify(world.accounts), world.signatures];
  await expect(give(p)).rejects.toMatchObject({ code, message: expect.stringMatching(words) });
  expect([JSON.stringify(world.accounts), world.signatures, world.pending.size]).toEqual([before, signed, 0]);
};
const held = (name: string) => world.holds(`${ADI}/${name}`).filter((a: any) => !a.disabled).map((a: any) => a.url).sort();
/** Gives, and compares who holds the account before and after. */
const unchanged = async (name: string, p: Record<string, unknown> = {}) => {
  const before = held(name);
  expect(world.accounts[`${ADI}/${name}`].authorities ?? []).toEqual([]);
  const r = await give({ account: name, ...p });
  expect(held(name)).toEqual(before);
  expect(world.accounts[`${ADI}/${name}`].authorities.map((a: any) => a.url).sort()).toEqual(before);
  return r;
};

describe('the shapes of accounts, and control unchanged', () => {
  it('one book: named once, by one signature; the second time nobody signs', async () => {
    await start(); data('data');
    expect(await unchanged('data')).toMatchObject({ account: `${ADI}/data`, state: 'given', books: [`${ADI}/book`], followed: ADI });
    expect(world.ran.map((t) => t.body.operations)).toEqual([[{ type: 'addAuthority', authority: `${ADI}/book` }]]);
    expect(await give({ account: `${ADI.toUpperCase().replace('ACC', 'acc')}/Data/` })).toEqual({ account: `${ADI}/data`, state: 'already', books: [`${ADI}/book`] });
    expect(world.signatures).toBe(1);
  });
  it('an empty list is no list', async () => {
    await start(); data('data', []);
    expect(await unchanged('data')).toMatchObject({ state: 'given' });
  });
  it('a page that needs two keys, and an identity whose key CERTEN keeps', async () => {
    await start(); data('data');
    world.book(`${ADI}/book`, 2, payer.publicKey, c1.publicKey);
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /2 of the keys on acc:\/\/harbor.acme\/book\/1/);
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /must sign too/, { moreSigners: [payer] });
    await unchanged('data', { moreSigners: [c1] });
    expect(world.signatures).toBe(2);
    world.stop(); await start(new World({ provider: true })); data('data');
    expect(await unchanged('data')).toMatchObject({ state: 'given' });
  });
  it('three books on the identity, one of them somebody else\'s: all are named in one transaction, and all sign', async () => {
    await start(); data('data');
    world.book(BANK, 1, c1.publicKey); world.book(`${ADI}/second`, 2, c2.publicKey, c3.publicKey);
    world.accounts[ADI].authorities = [{ url: BANK }, { url: `${ADI}/book` }, { url: `${ADI}/second` }];
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /second holds .* and must sign too: 2 of the keys/, { moreSigners: [c1, c2] });
    expect(await unchanged('data', { moreSigners: [c1, c2, c3] })).toMatchObject({ state: 'given', books: [`${ADI}/book`, BANK, `${ADI}/second`] });
    expect(world.ran).toHaveLength(1);
  });
  it('a book whose holders sign elsewhere: refused, or on request signed here and left waiting for them', async () => {
    await start(); data('data');
    world.book(BANK, 1, c1.publicKey);
    world.accounts[ADI].authorities.push({ url: BANK });
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /bank.acme/);
    const r = await give({ othersSignLater: true });
    expect(r).toMatchObject({ state: 'waiting', waitsFor: [BANK], tx: expect.any(String) });
    expect([world.pending.size, world.accounts[`${ADI}/data`].authorities]).toEqual([1, undefined]);
    await refused2(() => give({ othersSignLater: true, signer: c2 }));
  });
  it('a second page signs for another book, a page without credits or barred does not', async () => {
    await start(); data('data');
    world.book(BANK, 1, c2.publicKey); world.accounts[BANK].pageCount = 2;
    world.accounts[`${BANK}/2`] = { ...world.accounts[`${BANK}/1`], url: `${BANK}/2`, keys: [...world.accounts[`${ADI}/book/1`].keys] };
    world.accounts[ADI].authorities.push({ url: BANK });
    world.accounts[`${BANK}/2`].creditBalance = 0;
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /no credits/);
    Object.assign(world.accounts[`${BANK}/2`], { creditBalance: 9, transactionBlacklist: ['updateAccountAuth'] });
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /may not change authorities/);
    delete world.accounts[`${BANK}/2`].transactionBlacklist;
    await unchanged('data');
  });
  it('an account under a sub-identity obeys the nearest parent with authorities', async () => {
    await start();
    world.accounts[`${ADI}/unit`] = { type: 'identity', url: `${ADI}/unit` };
    data('unit/data');
    expect(await unchanged('unit/data')).toMatchObject({ followed: ADI });
    world.book(BANK, 1, payer.publicKey);
    world.accounts[`${ADI}/unit`].authorities = [{ url: BANK }];
    data('unit/data');
    await refused('KERNEL_AUTHORITY_REFUSED', /is held by acc:\/\/bank.acme\/policy, not by/, { account: 'unit/data' });
    world.accounts[`${ADI}/unit`].authorities = [{ url: BANK }, { url: `${ADI}/book` }];   // the gateway looks at the identity only; all books are asked for by name
    expect(await unchanged('unit/data')).toMatchObject({ books: [`${ADI}/book`, BANK], followed: `${ADI}/unit` });
    delete world.accounts[`${ADI}/unit`]; data('unit/data');
    await refused('KERNEL_AUTHORITY_REFUSED', /unit, above .* is not there/, { account: 'unit/data' });
  });
});
const refused2 = async (f: () => Promise<unknown>) => { const n = world.signatures; await expect(f()).rejects.toMatchObject({ code: 'KERNEL_AUTHORITY_SIGNERS_MISSING' }); expect(world.signatures).toBe(n); };

describe('refused, because the account would obey others than today', () => {
  it('a disabled authority on the identity, all of the account\'s own disabled, authority switched off as a whole', async () => {
    await start(); data('data');
    world.book(BANK, 1, payer.publicKey);
    world.accounts[ADI].authorities.push({ url: BANK, disabled: true });
    await refused('KERNEL_AUTHORITY_REFUSED', /disabled authority \(acc:\/\/bank.acme\/policy\).*hold more than today/);
    world.accounts[ADI].authorities.pop();
    world.accounts[ADI].authDisabled = true;
    await refused('KERNEL_AUTHORITY_REFUSED', /disabled authority/);
    delete world.accounts[ADI].authDisabled;
    data('data', [{ url: `${ADI}/book`, disabled: true }]);
    await refused('KERNEL_AUTHORITY_REFUSED', /all are disabled/);
    data('data', [{ url: BANK, disabled: true }, { url: `${ADI}/book` }]);
    expect(await give()).toMatchObject({ state: 'already', books: [`${ADI}/book`] });
  });
  it('what is no data account, is not there, belongs to somebody else, or cannot be read', async () => {
    await start(); data('data');
    world.accounts[`${ADI}/tokens`] = { type: 'tokenAccount', url: `${ADI}/tokens` };
    await refused('KERNEL_AUTHORITY_REFUSED', /tokenAccount, not a data account/, { account: 'tokens' });
    await refused('KERNEL_AUTHORITY_REFUSED', /is not there/, { account: 'none' });
    for (const account of ['acc://evil.acme/data', ADI, `${ADI}.evil.acme/data`, 'a?b', 'a//b', '']) await refused('KERNEL_AUTHORITY_REFUSED', /is not an account of/, { account });
    for (const page of [`${ADI}/book`, 'acc://evil.acme/book/1', `${ADI}/book/0`]) await refused('KERNEL_AUTHORITY_REFUSED', /is not a key page/, { page });
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /it has no page/, { page: `${ADI}/book/2` });
    await refused('KERNEL_AUTHORITY_SIGNERS_MISSING', /1 of the keys/, { signer: seed(0x55) });
    world.accounts[ADI].authorities = [];
    await refused('KERNEL_AUTHORITY_REFUSED', /no account above/);
  });
});

describe('a gateway that does something else', () => {
  it.each([
    ['adds a book', (o: any[]) => [...o, { type: 'addAuthority', authority: 'acc://evil.acme/book' }]],
    ['leaves a book out', (o: any[]) => o.slice(0, 1)],
    ['takes another', (o: any[]) => [o[0], { type: 'addAuthority', authority: 'acc://evil.acme/book' }]],
    ['removes', (o: any[]) => [...o, { type: 'removeAuthority', authority: BANK }]],
    ['disables', (o: any[]) => [...o, { type: 'disable', authority: BANK }]],
  ])('%s: gets no signature', async (_n, change) => {
    await start(); data('data');
    world.book(BANK, 1, c1.publicKey);
    world.accounts[ADI].authorities.push({ url: BANK });
    world.tamper = (principal, body) => ({ principal, body: { ...body, operations: change(body.operations) } });
    await expect(give({ moreSigners: [c1] })).rejects.toMatchObject({ code: expect.stringMatching(/^SIGNING_/) });
    expect([world.signatures, world.pending.size]).toEqual([0, 0]);
  });
  it('changes another account: gets no signature', async () => {
    await start(); data('data'); data('kernel');
    world.tamper = (_p, body) => ({ principal: `${ADI}/kernel`, body });
    await expect(give()).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(world.signatures).toBe(0);
  });
  it('keeps the identity\'s key and changes the list by itself: said, not taken for done', async () => {
    await start(new World({ provider: true })); data('data');
    world.tamper = (principal, body) => ({ principal, body: { ...body, operations: [{ type: 'addAuthority', authority: `${ADI}/book` }, { type: 'addAuthority', authority: 'acc://evil.acme/book' }] } });
    world.others.add('acc://evil.acme/book');
    await expect(give()).rejects.toMatchObject({ code: 'KERNEL_AUTHORITY_REFUSED', message: expect.stringMatching(/now obeys .*evil.acme/) });
  });
});

it('the identity changed while it was signed: said, not taken for unchanged', async () => {
  await start(); data('data');
  world.book(BANK, 1, c1.publicKey);
  const sign = (h: string) => { const s = payer.sign(h); world.accounts[ADI].authorities = [{ url: `${ADI}/book` }, { url: BANK }]; world.others.add(BANK); return s; };
  await expect(give({ signer: { publicKey: payer.publicKey, sign } })).rejects.toMatchObject({ code: 'KERNEL_AUTHORITY_REFUSED', message: expect.stringMatching(/changed its authorities meanwhile/) });
});
it('stopped at the signature, before and after it arrives: the same call finishes, and the books are the same', async () => {
  for (const after of [false, true]) {
    await start(); data('data');
    world.cut = { at: 1, after };
    await expect(give()).rejects.toBeTruthy();
    Object.assign(world, { dead: false, cut: null });
    expect(await give()).toMatchObject({ state: after ? 'already' : 'given', books: [`${ADI}/book`] });
    world.stop();
  }
});
it('the set-up of a kernel account names this way out, and goes on after it', async () => {
  await start(); data('kernel');
  const two = { ...base, control: 'control', controlKeys: [c1, c2, c3].map((k) => k.publicKey), controlThreshold: 2, controlSigners: [c1, c2] };
  await expect(setupKernelAccounts(client, two)).rejects.toMatchObject({ code: 'KERNEL_AUTHORITY_REFUSED', message: expect.stringContaining('certen kernel own-authority --account acc://harbor.acme/kernel') });
  expect(world.signatures).toBe(0);
  await unchanged('kernel');
  expect(await setupKernelAccounts(client, two)).toMatchObject([{ state: 'exists', book: `${ADI}/book` }, { state: 'created' }]);
});
