import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { giveKernelOwnAuthority, setupKernelAccounts, type CertenClient, type KernelSigningPlan } from '../src/index.js';
import { pageOf, readPending, votesOn } from '../src/kernel/node.js';
import { ADI, World, c1, c2, c3, hashOf, payer, seed } from './helpers/kernel-world.js';

/** C04-A5: an account that inherits its authority gets a list of its own, and whoever could sign for it before can after, and nobody else. */
/* eslint-disable @typescript-eslint/no-explicit-any */
let world: World;
let client: CertenClient;
const BANK = 'acc://bank.acme/policy';
const start = async (w = new World()) => { world = w; client = await w.start(); };
afterEach(() => { expect(world?.gatewayNodeAsked ?? 0).toBe(0); world?.stop(); });
const data = (name: string, authorities?: any[]) => { world.accounts[`${ADI}/${name}`] = { type: 'dataAccount', url: `${ADI}/${name}`, ...(authorities ? { authorities } : {}) }; };
const base = { identity: ADI, page: `${ADI}/book/1`, account: 'data', signer: payer, pollMs: 1, timeoutMs: 2000, beforeSign: () => true };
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

describe('what is shown before anything is signed', () => {
  const plan: KernelSigningPlan = {
    node: 'kermit.accumulatenetwork.io', identity: ADI,
    steps: [{ operations: [{ type: 'add_authority', authority_url: `${ADI}/book`, account_url: `${ADI}/data` }], signedBy: [`${ADI}/book/1`] }],
    keys: [{ page: `${ADI}/book/1`, publicKeys: [payer.publicKey] }],
    accounts: [{ url: `${ADI}/data`, holders: [{ book: `${ADI}/book`, direct: true, pages: [{ url: `${ADI}/book/1`, need: 1, keyHashes: [hashOf(payer.publicKey)], delegates: [] }] }] }],
  };
  it('without a yes the answer is the plan: the account, the books, the keys and who holds it afterwards; nothing is signed', async () => {
    await start(); data('data');
    expect(await give({ beforeSign: undefined })).toMatchObject({ state: 'planned', books: [`${ADI}/book`], plan });
    const seen: unknown[] = [];
    await refused('SIGNING_DECLINED', /Nothing was signed/, { beforeSign: (p: unknown) => { seen.push(p); return false; } });
    await refused('SIGNING_DECLINED', /Nothing was signed/, { beforeSign: () => 'yes' });
    expect(seen).toEqual([plan]);
    expect(await give({ beforeSign: (p: unknown) => { seen.push(p); return true; } })).toMatchObject({ state: 'given' });
    expect(seen).toEqual([plan, plan]);
  });
  it('what changed between the look and the signature is not signed', async () => {
    await start(); data('data');
    const swap = () => { world.book(`${ADI}/book`, 1, payer.publicKey, c3.publicKey); return true; };
    await expect(give({ beforeSign: swap })).rejects.toMatchObject({ code: 'KERNEL_PLAN_CHANGED' });
    expect([world.signatures, world.pending.size]).toEqual([0, 0]);
  });
  it('the node that the caller names is the one that is read, and never the one of the gateway', async () => {
    await start(); data('data');
    const asked: string[] = [];
    const fetchIt = ((u: string, init: RequestInit) => { asked.push(new URL(u).host); return fetch(`${world.url}/acc`, init); }) as unknown as typeof fetch;
    expect((await give({ beforeSign: undefined, accumulateRpc: 'https://mine.example/v3', fetch: fetchIt })).plan!.node).toBe('mine.example');
    expect(new Set(asked)).toEqual(new Set(['mine.example']));
  });
});

describe('a change that waits already', () => {
  const two = async () => { await start(); data('data'); world.book(BANK, 1, c1.publicKey); world.accounts[ADI].authorities.push({ url: BANK }); };
  it('is signed, and no second one is made: not by the same signer again, and by the other holder to its end', async () => {
    await two();
    const first = await give({ othersSignLater: true });
    const again = await give({ othersSignLater: true });
    expect(again).toMatchObject({ state: 'waiting', tx: expect.stringContaining([...world.pending.keys()][0]!) });
    expect([world.pending.size, world.signatures, first.state]).toEqual([1, 1, 'waiting']);
    await refused2(() => give({ othersSignLater: true, signer: seed(0x55) }));
    const planned = await give({ beforeSign: undefined, moreSigners: [c1] });
    expect(planned.plan).toMatchObject({ pending: [...world.pending.keys()][0], steps: [{ signedBy: [`${BANK}/1`] }] });
    expect(await give({ moreSigners: [c1] })).toMatchObject({ state: 'given' });
    expect([world.pending.size, world.signatures, world.ran.length]).toEqual([0, 2, 1]);
  });
  it('the holder of the other book needs only the key of that book, in the plan and to the end', async () => {
    await two();
    await give({ othersSignLater: true });
    const { plan } = await give({ beforeSign: undefined, signer: c1 });
    expect(plan).toMatchObject({ steps: [{ signedBy: [`${BANK}/1`] }], keys: [{ page: `${BANK}/1`, publicKeys: [c1.publicKey] }] });
    expect(plan!.waitsFor).toBeUndefined();
    expect(await give({ signer: c1, othersSignLater: true })).toMatchObject({ state: 'given' });
    expect([world.pending.size, world.signatures, world.ran.length]).toEqual([0, 2, 1]);
  });
  it('a vote that a change of the page has voided is given again', async () => {
    await start(); data('data');
    world.book(`${ADI}/book`, 2, payer.publicKey, c1.publicKey);
    world.cut = { at: 1, after: true };
    await expect(give({ moreSigners: [c1] })).rejects.toBeTruthy();
    Object.assign(world, { dead: false, cut: null });
    world.accounts[`${ADI}/book/1`].keys.push({ publicKeyHash: hashOf(c2.publicKey) });
    world.accounts[`${ADI}/book/1`].version++;
    const hash = [...world.pending.keys()][0]!;
    // Accumulate still lists the vote as one that counts: nobody has signed since the page changed. It was given to the page of before, and both keys are asked.
    expect((await give({ beforeSign: undefined, moreSigners: [c1] })).plan).toMatchObject({ pending: hash, keys: [{ publicKeys: [payer.publicKey, c1.publicKey] }] });
    expect(await give({ moreSigners: [c1] })).toMatchObject({ state: 'given' });
    expect([world.pending.size, world.signatures, world.ran.length]).toEqual([0, 3, 1]);
  });
  it('the word of a delegate counts while the delegate is on the page', async () => {
    await start(); data('data');
    world.book(`${ADI}/book`, 2, payer.publicKey, c1.publicKey);
    const page = world.accounts[`${ADI}/book/1`];
    page.keys.push({ delegate: BANK });
    world.book(BANK, 1, c2.publicKey);
    world.cut = { at: 1, after: true };
    await expect(give({ moreSigners: [c1] })).rejects.toBeTruthy();
    Object.assign(world, { dead: false, cut: null });
    const t = [...world.pending.values()][0]!;
    t.votes.clear();
    t.delegates = new Map([[page.url, [BANK]]]);
    const asked = async () => (await give({ beforeSign: undefined, moreSigners: [c1] })).plan!.keys.map((k) => k.publicKeys);
    // Alone it does not say for which version of the page it was given: both keys are named, and the second one signs only when it is needed.
    expect(await asked()).toEqual([[payer.publicKey, c1.publicKey]]);
    expect((await give({ beforeSign: undefined })).plan!.keys.map((k) => k.publicKeys)).toEqual([[payer.publicKey]]);
    page.keys = page.keys.filter((k: any) => !k.delegate);
    expect(await asked()).toEqual([[payer.publicKey, c1.publicKey]]);
    page.keys.push({ delegate: BANK });
    expect(await give({ moreSigners: [c1] })).toMatchObject({ state: 'given' });
    expect([world.pending.size, world.signatures]).toEqual([0, 2]);
  });
  it('the word of a delegate for an older page does not count, and both keys sign', async () => {
    await start(); data('data');
    world.book(`${ADI}/book`, 2, payer.publicKey, c1.publicKey);
    const page = world.accounts[`${ADI}/book/1`];
    page.keys.push({ delegate: BANK });
    world.book(BANK, 1, c2.publicKey);
    world.cut = { at: 1, after: true };
    await expect(give({ moreSigners: [c1] })).rejects.toBeTruthy();
    Object.assign(world, { dead: false, cut: null });
    const t = [...world.pending.values()][0]!;
    t.votes.clear();
    t.delegates = new Map([[page.url, [BANK]]]);
    page.version++;
    expect(await give({ moreSigners: [c1] })).toMatchObject({ state: 'given' });
    expect([world.pending.size, world.signatures, world.ran.length]).toEqual([0, 3, 1]);
  });
  it.each([
    ['holdUntil', { minorBlock: 99_999_999 }], ['expire', { atTime: '2027-01-01T00:00:00.000Z' }], ['authorities', ['acc://stranger.acme/book']], ['memo', 'x'], ['metadata', 'ab'], ['whatComesNext', 1],
  ])('one with %s in its header is not signed, planned or approved, and is named', async (name, value) => {
    await two();
    await give({ othersSignLater: true });
    const [hash, t] = [...world.pending][0]!;
    t.transaction.header[name] = value;
    for (const p of [{}, { beforeSign: undefined }]) {
      await expect(give({ moreSigners: [c1], ...p })).rejects.toMatchObject({ code: 'KERNEL_WAITING_DIFFERS', message: expect.stringContaining(`"${name}": ${JSON.stringify(value)}`), details: { transaction: hash, header: [name] } });
    }
    expect([world.signatures, world.pending.size, world.ran.length]).toEqual([1, 1, 0]);
    // A copy beside it that is only what this command makes is the one to sign.
    const { [name]: _gone, ...header } = t.transaction.header;
    world.pending.set('ef'.repeat(32), { ...t, transaction: { ...t.transaction, header } });
    expect((await give({ beforeSign: undefined, moreSigners: [c1] })).plan!.pending).toBe('ef'.repeat(32));
  });
  it('one of a stranger with something in its header holds nothing up: only a book of the account can', async () => {
    await two();
    await give({ othersSignLater: true });
    const [hash, t] = [...world.pending][0]!;
    t.transaction.header.memo = 'x';
    // Nobody of the account has signed this one.
    t.agreed = t.past = undefined;
    t.votes = new Map([['acc://stranger.acme/book/1', new Set(['ee'.repeat(32)])]]);
    const r = await give({ othersSignLater: true });
    expect([r.state, r.tx!.includes(hash), world.pending.size]).toEqual(['waiting', false, 2]);
    // The bank holds the identity too: with its name on it, it is one of the account.
    world.pending.delete([...world.pending.keys()][1]!);
    const page = 'acc://stranger.acme/book/1', refused = () => expect(give({ othersSignLater: true })).rejects.toMatchObject({ code: 'KERNEL_WAITING_DIFFERS' });
    t.votes = new Map([[`${BANK}/1`, new Set(['ee'.repeat(32)])]]);
    await refused();
    // Or only the word of the bank's book stands on it, or the vote of a book that a page of the account takes as its delegate.
    t.votes = new Map([[page, new Set(['ee'.repeat(32)])]]);
    t.agreed = new Map([[BANK, page]]);
    await refused();
    t.agreed = undefined;
    t.votes = new Map([['acc://helper.acme/book/1', new Set(['ee'.repeat(32)])]]);
    world.book('acc://helper.acme/book', 1, 'dd'.repeat(32));
    world.accounts[`${ADI}/book/1`].keys.push({ delegate: 'acc://helper.acme/book' });
    await refused();
  });
  it('nor when the gateway puts it into a new one, or the node does not show it', async () => {
    await two();
    world.header = { holdUntil: { minorBlock: 99_999_999 } };
    await expect(give({ moreSigners: [c1] })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'transaction.header.holdUntil' } });
    expect([world.signatures, world.pending.size]).toEqual([0, 0]);
    // Somebody else has signed such a one.
    const op = await client.governance.create({ identity: ADI, operations: [`${ADI}/book`, BANK].map((authority_url) => ({ type: 'add_authority', authority_url, account_url: `${ADI}/data` })), signerKeyPage: `${ADI}/book/1`, signerPublicKey: payer.publicKey } as any);
    await client.governance.submitSignature(op.governance_op_id, { signature: await payer.sign((op as any).signing_data.hash_to_sign) as string, publicKey: payer.publicKey });
    world.hidesHeader = true;
    await expect(give({ signer: c1 })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'transaction.header.holdUntil' } });
    expect([world.signatures, world.pending.size, world.ran.length]).toEqual([1, 1, 0]);
  });
  it('one that does something else is left alone', async () => {
    await two();
    world.pending.set('cd'.repeat(32), { transaction: { header: { principal: `${ADI}/data` }, body: { type: 'updateAccountAuth', operations: [{ type: 'addAuthority', authority: 'acc://evil.acme/book' }] } }, votes: new Map() });
    const r = await give({ othersSignLater: true });
    expect([r.state, world.pending.size, r.tx!.includes('cd'.repeat(32))]).toEqual(['waiting', 2, false]);
  });
});

describe('what a pending record of Accumulate says', () => {
  const [page, book, id] = [`${ADI}/book/1`, `${ADI}/book`, 'ab'.repeat(32)];
  const key = (historical: boolean, more: object = {}) => ({ ...(historical ? { historical } : {}), message: { type: 'signature', signature: { type: 'ed25519', publicKey: payer.publicKey, signer: page, signerVersion: 3, ...more } } });
  const authority = (more: object = {}) => ({ message: { type: 'signature', signature: { type: 'authority', origin: page, authority: book, ...more } } });
  const read = (onPage: object[], onPrincipal: object[], at = `${ADI}/data`, now: object = {}) => {
    const set = (url: string, records: object[]) => ({ account: { url }, signatures: { records } });
    const p = readPending({ id: `acc://${id}@harbor.acme/data`, message: { transaction: { header: { principal: `${ADI}/data` }, body: { type: 'updateAccountAuth' } } }, signatures: { records: [set(page, onPage), set(at, onPrincipal)] } }, `${ADI}/data`);
    const votes = votesOn(p, pageOf(page, { version: 3, keys: [{ publicKeyHash: hashOf(payer.publicKey) }, { delegate: BANK }], ...now }));
    expect(votes.keys.size).toBeLessThanOrEqual(votes.count); // no key that is not on the page
    return [votes.count, [...p.voted]];
  };
  it.each([
    ['a key has signed', () => read([key(false)], []), [1, []]],
    ['a key has signed for an older version of the page', () => read([key(false, { signerVersion: 2 })], []), [0, []]],
    ['a key has signed without a version', () => read([key(false, { signerVersion: undefined })], []), [0, []]],
    ['a key has signed that is not on the page any more', () => read([key(false)], [], undefined, { keys: [{ delegate: BANK }] }), [0, []]],
    ['a key has said no', () => read([key(false, { vote: 'reject' })], []), [0, []]],
    ['a delegate has voted, and nothing says for which version of the page', () => read([authority({ authority: BANK, delegator: [page] })], []), [0, []]],
    ['a delegate has voted beside a key, for the page as it is', () => read([key(false), authority({ authority: BANK, delegator: [page] })], []), [2, []]],
    ['a delegate has voted beside a key, and the page has changed since', () => read([key(false), authority({ authority: BANK, delegator: [page] })], [], undefined, { version: 4 }), [0, []]],
    ['a delegate has voted that is not on the page any more', () => read([authority({ authority: BANK, delegator: [page] })], [], undefined, { keys: [] }), [0, []]],
    ['a delegate has said no', () => read([authority({ authority: BANK, delegator: [page], vote: 'reject' })], []), [0, []]],
    ['a key and its delegate in one entry', () => read([key(false), authority({ authority: BANK, delegator: [page] })], [], undefined, { keys: [{ publicKeyHash: hashOf(payer.publicKey), delegate: BANK }] }), [1, []]],
    ['its book has voted, and the vote of the key is historical', () => read([key(true)], [authority()]), [0, [book]]],
    ['a change of the page has voided the vote', () => read([key(true)], []), [0, []]],
    ['a delegate has voted for a page', () => read([key(true)], [authority({ delegator: [page] })]), [0, []]],
    ['a book has voted on something that is not the principal', () => read([key(true)], [authority()], page), [0, []]],
    ['a book has voted against it', () => read([key(true)], [authority({ vote: 'reject' })]), [0, []]],
  ])('%s', (_n, of, want) => expect(of()).toEqual(want));
  it('two transactions recorded on Kermit, each with one book that has voted and one that has not', () => {
    const [change, delegate] = JSON.parse(readFileSync(new URL('./fixtures/kermit-waiting-two-books.json', import.meta.url), 'utf8'));
    const adi = 'acc://zklc-kt-79009d.acme';
    expect(change.signatures.records.flatMap((s: any) => s.signatures.records).map((m: any) => [m.message.signature.type, m.historical])).toEqual([['ed25519', true], ['authority', undefined]]);
    expect(readPending(change, `${adi}/kernel`)).toMatchObject({ principal: `${adi}/kernel`, signed: new Map(), voted: new Set([`${adi}/book`]), body: { type: 'updateAccountAuth' } });
    expect(readPending(delegate, `${adi}/book2/1`)).toMatchObject({ principal: `${adi}/book2/1`, signed: new Map(), voted: new Set([`${adi}/book2`]), body: { type: 'updateKeyPage' } });
  });
});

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
  const { account: _other, ...both } = base;           // the set-up has `principal`, and refuses the parameter of another call
  const two = { ...both, control: 'control', controlKeys: [c1, c2, c3].map((k) => k.publicKey), controlThreshold: 2, controlSigners: [c1, c2] };
  await expect(setupKernelAccounts(client, two)).rejects.toMatchObject({ code: 'KERNEL_AUTHORITY_REFUSED', message: expect.stringContaining('certen kernel own-authority <identity id> --account acc://harbor.acme/kernel --sign-with <key>') });
  expect(world.signatures).toBe(0);
  await unchanged('kernel');
  expect(await setupKernelAccounts(client, two)).toMatchObject([{ state: 'exists', book: `${ADI}/book` }, { state: 'created' }]);
});
