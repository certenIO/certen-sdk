import { afterEach, describe, expect, it } from 'vitest';
import { kernelSetupSteps, openKernelAccounts, planKernelAccounts, separateKernelControl, setupKernelAccounts, warmUpKernelAccounts, type CertenClient } from '../src/index.js';
import { ADI, World, c1, c2, c3, hashOf, payer, seed, sponsor } from './helpers/kernel-world.js';

/** A control account has a key book of its own: refused before anything is signed when it has not, and never out of the customer's hands on the way. */
/* eslint-disable @typescript-eslint/no-explicit-any */
let world: World;
let client: CertenClient;
const start = async (w = new World()) => { world = w; client = await w.start(); };
afterEach(() => world?.stop());

const keys = [c1, c2, c3].map((k) => k.publicKey);
const base = { identity: ADI, page: `${ADI}/book/1`, control: 'control', signer: payer, pollMs: 1, timeoutMs: 3000 };
const two = { ...base, controlKeys: keys, controlThreshold: 2, controlSigners: [c1, c2] };
const list = (url: string) => (world.accounts[url]?.authorities ?? []).map((a: any) => a.url);
const refusal = async (p: Promise<unknown>) => p.then(() => 'done', (e) => `${e.code}`);
/** Refused, and nobody signed anything. */
const stopsBefore = async (p: Record<string, unknown>, how: (c: CertenClient, a: any) => Promise<unknown> = setupKernelAccounts) => {
  const before = world.signatures;
  const code = await refusal(how(client, { ...two, ...p }));
  expect(world.signatures - before).toBe(0);
  expect(world.pending.size).toBe(0);
  return code;
};

describe('the plan', () => {
  it('names the control book, its first key, the others with the threshold, and that book alone as authority of the control account', () => {
    const p = planKernelAccounts(two);
    expect(p.control).toMatchObject({
      book: `${ADI}/control-book`, page: `${ADI}/control-book/1`, threshold: 2,
      create: { type: 'create_key_book', book_url: `${ADI}/control-book`, public_key_hash: hashOf(c1.publicKey) },
      fill: [{ type: 'add_key', public_key_hash: hashOf(c2.publicKey) }, { type: 'add_key', public_key_hash: hashOf(c3.publicKey) }, { type: 'set_threshold', threshold: 2 }],
    });
    expect(p.accounts.map((a) => a.expected.authorities)).toEqual([[`${ADI}/book`], [`${ADI}/control-book`]]);
    expect(p.accounts.map((a) => a.operation.authority_url)).toEqual([undefined, `${ADI}/control-book`]);
  });
  it('without control keys: stops by name and says why there are two books and how to make the keys', () => {
    const say = (() => { try { planKernelAccounts(base); return null; } catch (e) { return e as any; } })();
    expect(say.code).toBe('KERNEL_CONTROL_KEYS_MISSING');
    expect(say.message).toMatch(/whoever can pay must not be able to take the account.*nobody can rescue it.*Make at least 2 new keys.*certen keys generate/s);
  });
  it.each([
    ['2 of 2', { controlKeys: keys.slice(0, 2) }, 'KERNEL_CONTROL_KEYS_TOO_FEW'],
    ['1 of 1', { controlKeys: keys.slice(0, 1), controlThreshold: 1 }, 'KERNEL_CONTROL_KEYS_TOO_FEW'],
    ['one key named twice', { controlKeys: [keys[0], keys[1], keys[0]!.toUpperCase()] }, 'KERNEL_CONTROL_KEYS_TOO_FEW'],
    ['a threshold of 0', { controlThreshold: 0 }, 'KERNEL_CONTROL_KEYS_TOO_FEW'],
    ['the book that pays', { controlBook: 'book' }, 'KERNEL_CONTROL_BOOK_SHARED'],
    ['something that is no key', { controlKeys: [keys[0], 'abc', keys[1]] }, 'KERNEL_CONTROL_KEYS_MISSING'],
    ['a book of somebody else', { controlBook: 'acc://evil.acme/book' }, 'KERNEL_CONTROL_BOOK_DIFFERS'],
    ['a book named as an account', { controlBook: 'control' }, 'KERNEL_ACCOUNT_PLAN_INVALID'],
  ])('%s is refused', (_n, p, code) => {
    expect(() => planKernelAccounts({ ...two, ...p } as any)).toThrow(expect.objectContaining({ code }));
  });
  it('near misses pass: 1 of 2 and 2 of 3', () => {
    expect(planKernelAccounts({ ...base, controlKeys: keys.slice(0, 2) }).control!.fill).toEqual([{ type: 'add_key', public_key_hash: hashOf(c2.publicKey) }]);
    expect(planKernelAccounts(two).control!.threshold).toBe(2);
  });
});

describe('refused before anything is signed', () => {
  it('one book, a common key, a sponsor key, 2 of 2, too few signers, a stranger as signer, an unknown sponsor', async () => {
    await start();
    expect(await stopsBefore({ controlKeys: undefined })).toBe('KERNEL_CONTROL_KEYS_MISSING');
    expect(await stopsBefore({ controlBook: 'book' })).toBe('KERNEL_CONTROL_BOOK_SHARED');
    expect(await stopsBefore({ controlKeys: [keys[0], keys[1], payer.publicKey] })).toBe('KERNEL_CONTROL_KEY_SHARED');
    expect(await stopsBefore({ controlKeys: [keys[0], keys[1], sponsor.publicKey] })).toBe('KERNEL_SPONSOR_KEY');
    expect(await stopsBefore({ controlKeys: keys.slice(0, 2) })).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
    expect(await stopsBefore({ controlSigners: [c1] })).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
    expect(await stopsBefore({ controlSigners: [c1, seed(0x55)] })).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
    expect(await stopsBefore({ controlSigners: [c1, c1] })).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
    world.sponsors = undefined;
    expect(await stopsBefore({})).toBe('KERNEL_SPONSOR_KEYS_UNKNOWN');
  });
  it('a common key on a second page, or in a book that stands on the payment page', async () => {
    await start();
    world.accounts[`${ADI}/book`].pageCount = 2;
    world.accounts[`${ADI}/book/2`] = { type: 'keyPage', url: `${ADI}/book/2`, keyBook: `${ADI}/book`, creditBalance: 1, keys: [{ publicKeyHash: hashOf(c3.publicKey) }] };
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_KEY_SHARED');
    world.accounts[`${ADI}/book/2`].keys = [{ delegate: 'acc://friend.acme/book' }];
    world.book('acc://friend.acme/book', 1, c2.publicKey);
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_KEY_SHARED');
    world.accounts['acc://friend.acme/book/1'].keys = [{ publicKeyHash: hashOf(seed(0x44).publicKey) }];
    expect(await refusal(setupKernelAccounts(client, two))).toBe('done');
  });
  it('the sponsor\'s key still on the payment page', async () => {
    await start();
    world.accounts[`${ADI}/book/1`].keys.push({ publicKeyHash: hashOf(sponsor.publicKey) });
    expect(await stopsBefore({})).toBe('KERNEL_SPONSOR_KEY');
  });
  it('a key page that cannot be read: not taken for one without common keys', async () => {
    await start();
    delete world.accounts[`${ADI}/book/1`];
    expect(await stopsBefore({})).toBe('KERNEL_ACCOUNT_UNREADABLE');
  });
  it('an account set up earlier under one book, with the way out', async () => {
    await start();
    world.oneBook();
    await expect(setupKernelAccounts(client, two)).rejects.toMatchObject({ code: 'KERNEL_CONTROL_BOOK_SHARED', message: expect.stringContaining('certen kernel separate-control') });
    expect(world.signatures).toBe(0);
  });
  it('a control book that is there with other keys, a second authority, or a second page', async () => {
    await start();
    const page = `${ADI}/control-book/1`;
    world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, seed(0x55).publicKey);
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
    world.book(`${ADI}/control-book`, 2, ...keys);
    world.accounts[`${ADI}/control-book`].authorities.push({ url: `${ADI}/book` });
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
    world.book(`${ADI}/control-book`, 1, ...keys);
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
    world.book(`${ADI}/control-book`, 2, ...keys);
    world.accounts[page].keys.push({ delegate: `${ADI}/book` });
    expect(await stopsBefore({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
    world.book(`${ADI}/control-book`, 2, ...keys);
    expect(await refusal(setupKernelAccounts(client, two))).toBe('done');
    expect(world.log).toEqual(['createDataAccount kernel', 'createDataAccount control']);
  });
});

describe('the set-up', () => {
  const ALL = ['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control'];
  const whole = async () => { const r = await setupKernelAccounts(client, two); await warmUpKernelAccounts(client, two); return r; };

  it('makes both books, both accounts and their first entries; the second time nobody signs, and no control key is needed', async () => {
    await start();
    const r = await whole();
    expect(r).toMatchObject([{ role: 'principal', state: 'created', book: `${ADI}/book` }, { role: 'control', state: 'created', book: `${ADI}/control-book` }]);
    expect(world.log).toEqual(ALL);
    expect(world.accounts[`${ADI}/control-book/1`]).toMatchObject({ acceptThreshold: 2, keys: keys.map((k) => ({ publicKeyHash: hashOf(k) })) });
    // The gateway's own judge reads this file too (api-gateway test/unit/kernel/two-books.test.ts): what it accepts is exactly what the SDK had signed.
    await expect(`${JSON.stringify({ identity: ADI, page: `${ADI}/book/1`, payment_keys: [hashOf(payer.publicKey)], sponsor_key_hashes: world.sponsors, transactions: world.ran }, null, 2)}\n`)
      .toMatchFileSnapshot('./fixtures/kernel/two-books.json');
    const signed = world.signatures;
    expect(await setupKernelAccounts(client, base)).toMatchObject([{ state: 'exists' }, { state: 'exists', book: `${ADI}/control-book` }]);
    expect(await warmUpKernelAccounts(client, base)).toEqual([]);
    expect(world.signatures).toBe(signed);
  });

  it('kernelSetupSteps says beforehand what will be signed and by which pages, and afterwards that nothing is left', async () => {
    await start();
    const { signer: _s, controlSigners: _c, pollMs: _p, timeoutMs: _t, ...ask } = two;
    const { steps, account, control } = await kernelSetupSteps(client, ask);
    expect([account, control]).toEqual([`${ADI}/kernel`, `${ADI}/control`]);
    expect(steps.map((s) => [s.operations.map((o) => o.type).join('+'), s.signedBy.map((p) => p.slice(ADI.length + 1)).join('+')])).toEqual([
      ['create_key_book', 'book/1'], ['add_key+add_key+set_threshold', 'control-book/1'], ['create_data_account', 'book/1'], ['create_data_account', 'book/1+control-book/1'],
      ['write_data', 'book/1'], ['write_data', 'control-book/1'],
    ]);
    expect(world.signatures).toBe(0);
    await expect(kernelSetupSteps(client, { ...ask, controlKeys: keys.slice(0, 2) })).rejects.toMatchObject({ code: 'KERNEL_CONTROL_KEYS_TOO_FEW' });
    await whole();
    expect((await kernelSetupSteps(client, { ...ask, controlKeys: undefined })).steps).toEqual([]);
  });

  it('works for an identity whose key CERTEN keeps: only the control keys are the customer\'s', async () => {
    await start(new World({ provider: true }));
    await whole();
    expect(world.log).toEqual(ALL);
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/control-book`]);
  });

  it('a payment page that needs two signatures: both keys sign, and with one the call says what it waits for', async () => {
    await start();
    const other = seed(0x08);
    world.book(`${ADI}/book`, 2, payer.publicKey, other.publicKey);
    await expect(setupKernelAccounts(client, { ...two, timeoutMs: 30 })).rejects.toMatchObject({ code: 'KERNEL_SETUP_WAITING', details: { transaction: expect.stringMatching(/[0-9a-f]{64}/) } });
    expect(world.log).toEqual([]);
    expect(await refusal(setupKernelAccounts(client, { ...two, moreSigners: [other] }))).toBe('done');
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/control-book`]);
  });

  it('credits that did not come are asked for again', async () => {
    await start();
    world.noCredits = 1;
    await whole();
    expect(world.log).toEqual(ALL);
  });

  it.each([
    ['another key on the control book', (p: string, b: any) => ({ principal: p, body: b.type === 'createKeyBook' ? { ...b, publicKeyHash: 'ee'.repeat(32) } : b })],
    ['a control book others govern', (p: string, b: any) => ({ principal: p, body: b.type === 'createKeyBook' ? { ...b, authorities: [`${ADI}/book`] } : b })],
    ['a control book of another name', (p: string, b: any) => ({ principal: p, body: b.type === 'createKeyBook' ? { ...b, url: `${ADI}/other` } : b })],
    ['the control keys on the payment page', (p: string, b: any) => ({ principal: b.type === 'updateKeyPage' ? `${ADI}/book/1` : p, body: b })],
    ['one more key on the control page', (p: string, b: any) => ({ principal: p, body: b.type === 'updateKeyPage' ? { ...b, operation: [...b.operation, { type: 'add', entry: { keyHash: 'ee'.repeat(32) } }] } : b })],
    ['a lower threshold', (p: string, b: any) => ({ principal: p, body: b.type === 'updateKeyPage' ? { ...b, operation: b.operation.map((o: any) => (o.type === 'setThreshold' ? { ...o, threshold: 1 } : o)) } : b })],
    ['the control account under the payment book', (p: string, b: any) => ({ principal: p, body: b.type === 'createDataAccount' ? { ...b, authorities: [`${ADI}/book`] } : b })],
    ['the control account under both books', (p: string, b: any) => ({ principal: p, body: b.type === 'createDataAccount' && /control$/.test(b.url) ? { ...b, authorities: [`${ADI}/control-book`, `${ADI}/book`] } : b })],
  ])('a gateway that returns %s gets no signature for it', async (_n, tamper) => {
    await start();
    world.tamper = (p, b) => { const t = tamper(p, structuredClone(b)); return t; };
    expect(await refusal(whole())).toBe('SIGNING_DATA_MISMATCH');
    expect([...world.pending.values()]).toEqual([]);
    for (const t of world.ran) expect(tamper(t.principal, structuredClone(t.body))).toEqual(t);      // nothing that was changed ever ran
  });

  it('a gateway that keeps the identity\'s key and changes the control account gets no control signature', async () => {
    await start(new World({ provider: true }));
    world.tamper = (p, b) => ({ principal: p, body: b.type === 'createDataAccount' && /control$/.test(b.url) ? { ...b, authorities: [`${ADI}/control-book`, `${ADI}/book`] } : b });
    expect(await refusal(whole())).toBe('SIGNING_DATA_MISMATCH');
    expect(world.accounts[`${ADI}/control`]).toBeUndefined();
  });
});

/** Every book that has a say holds only the customer's keys, and enough of them; the control account is never without one. */
function inCustomerHands(): void {
  const mine = new Set([payer, c1, c2, c3].map((k) => hashOf(k.publicKey)));
  for (const a of Object.values(world.accounts)) {
    if (a.type !== 'keyPage') continue;
    expect(a.keys.every((k: any) => mine.has(k.publicKeyHash))).toBe(true);
    expect(a.keys.length).toBeGreaterThanOrEqual(a.acceptThreshold ?? 1);
  }
  for (const n of ['kernel', 'control']) {
    const a = world.accounts[`${ADI}/${n}`];
    if (!a) continue;
    expect(list(a.url).length).toBeGreaterThan(0);
    for (const b of list(a.url)) expect(world.accounts[`${b}/1`]?.type).toBe('keyPage');
  }
  // The control account is in the hands of the payment book, or of the control book with all its keys: never of the control book half made.
  if (list(`${ADI}/control`).includes(`${ADI}/control-book`)) expect(world.accounts[`${ADI}/control-book/1`]).toMatchObject({ acceptThreshold: 2, keys: { length: 3 } });
}

describe('stopped at any signature', () => {
  const flows = {
    'the set-up': { prepare: () => undefined, go: async () => { await setupKernelAccounts(client, two); await warmUpKernelAccounts(client, two); }, signatures: 9 },
    'the separation of an earlier account': { prepare: () => world.oneBook(), go: async () => { await separateKernelControl(client, two); }, signatures: 8 },
  };
  for (const [name, f] of Object.entries(flows)) {
    for (const after of [false, true]) {
      it(`${name}, ${after ? 'just after' : 'just before'} it reaches Accumulate: still the customer's, and the same call finishes`, async () => {
        for (let at = 1; at <= f.signatures; at++) {
          await start();
          f.prepare();
          world.cut = { at, after };
          await expect(f.go(), `cut ${at}`).rejects.toThrow();
          inCustomerHands();
          world.cut = null;
          world.dead = false;
          await f.go();
          inCustomerHands();
          expect([at, list(`${ADI}/kernel`), list(`${ADI}/control`)]).toEqual([at, [`${ADI}/book`], [`${ADI}/control-book`]]);
          world.stop();
        }
        await start();
        f.prepare();
        await f.go();
        expect(world.signatures).toBe(f.signatures);                        // so every signature was cut once
      });
    }
  }
});

describe('separateKernelControl', () => {
  it('adds the new book with its own signature, then removes the old one; the account keeps its URL', async () => {
    await start();
    world.oneBook();
    expect(await separateKernelControl(client, two)).toEqual({ control: `${ADI}/control`, book: `${ADI}/control-book`, state: 'separated', removed: [`${ADI}/book`] });
    expect(world.log).toEqual(['createKeyBook control-book', 'updateKeyPage control-book/1', 'updateAccountAuth control', 'updateAccountAuth control']);
    expect(world.ran.slice(2).map((t) => t.body.operations)).toEqual([[{ type: 'addAuthority', authority: `${ADI}/control-book` }], [{ type: 'removeAuthority', authority: `${ADI}/book` }]]);
    expect(await separateKernelControl(client, base)).toMatchObject({ state: 'already', removed: [] });
    expect(world.signatures).toBe(8);
  });
  it('an account that inherited its authority: the old book is named first and removed last', async () => {
    await start();
    world.oneBook();
    delete world.accounts[`${ADI}/control`].authorities;
    expect(await separateKernelControl(client, two)).toMatchObject({ state: 'separated' });
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/control-book`]);
  });
  it('refuses the same things as the set-up, before anything is signed', async () => {
    await start();
    expect(await stopsBefore({}, separateKernelControl)).toBe('KERNEL_ACCOUNT_PLAN_INVALID');
    world.oneBook();
    expect(await stopsBefore({ controlKeys: undefined }, separateKernelControl)).toBe('KERNEL_CONTROL_KEYS_MISSING');
    expect(await stopsBefore({ controlKeys: [keys[0], keys[1], payer.publicKey] }, separateKernelControl)).toBe('KERNEL_CONTROL_KEY_SHARED');
    expect(await stopsBefore({ controlKeys: [keys[0], keys[1], sponsor.publicKey] }, separateKernelControl)).toBe('KERNEL_SPONSOR_KEY');
    expect(await stopsBefore({ controlKeys: keys.slice(0, 2) }, separateKernelControl)).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
    expect(await stopsBefore({ controlSigners: [c1] }, separateKernelControl)).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
  });
  it('the old book stays when the new one cannot sign', async () => {
    await start();
    world.oneBook();
    const mute = { publicKey: c2.publicKey, sign: () => seed(0x66).sign('00'.repeat(32)) as string };
    expect(await refusal(separateKernelControl(client, { ...two, controlSigners: [c1, mute] }))).toBe('REFUSED');
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/book`]);
  });
  it('a gateway that removes the new book instead of the old gets no signature', async () => {
    await start();
    world.oneBook();
    world.tamper = (p, b) => ({ principal: p, body: b.type === 'updateAccountAuth' && b.operations[0].type === 'removeAuthority' ? { ...b, operations: [{ type: 'removeAuthority', authority: `${ADI}/control-book` }] } : b });
    expect(await refusal(separateKernelControl(client, two))).toBe('SIGNING_DATA_MISMATCH');
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/book`, `${ADI}/control-book`]);
  });
  it('a gateway that changes the authorities of another account gets no signature', async () => {
    await start();
    world.oneBook();
    world.tamper = (p, b) => ({ principal: b.type === 'updateAccountAuth' ? `${ADI}/kernel` : p, body: b });
    expect(await refusal(separateKernelControl(client, two))).toBe('SIGNING_DATA_MISMATCH');
    expect(list(`${ADI}/kernel`)).toEqual([`${ADI}/book`]);
  });
});

it('openKernelAccounts passes the control keys on, and orders nothing before both accounts have an entry', async () => {
  await start();
  const { identity: _i, page: _p, control: _c, ...rest } = two;
  const [k] = await openKernelAccounts(client, { ...rest, identityId: 'i1', chains: ['base-sepolia'] });
  expect(k).toMatchObject({ state: 'deployed', registered: true, control: `${ADI}/control` });
  expect(world.log).toEqual(['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control', 'order base-sepolia', 'register']);
});

describe('a creation that waits already', () => {
  const stopSigning = async (after: number) => {
    let n = 0;
    const tired = (k: typeof c1) => ({ ...k, sign: async (m: string) => { if (++n > after) throw new Error('the computer went off'); return k.sign(m); } });
    return refusal(setupKernelAccounts(client, { ...two, controlSigners: [tired(c1), tired(c2)] } as any));
  };
  it('of the control account gets the signatures it lacks, and no second one is made', async () => {
    await start();
    // The control book takes some signatures of c1; stop at the last moment, when the account's creation is made and signed by the payer alone.
    let signed = 0;
    for (; signed < 12; signed++) {
      await stopSigning(signed);
      if ([...world.pending.values()].some((t) => t.transaction.body.type === 'createDataAccount')) break;
      world.stop(); await start();
    }
    const hash = [...world.pending.keys()][0]!;
    expect(world.pending.size).toBe(1);
    const steps: string[] = [];
    const [, control] = await setupKernelAccounts(client, { ...two, onStep: (t: string) => steps.push(t) } as any);
    expect(control).toMatchObject({ role: 'control', state: 'created', createTx: hash });
    expect(steps.join('\n')).toContain(`waits on Accumulate already (transaction ${hash})`);
    expect(world.pending.size).toBe(0);
    expect(list(`${ADI}/control`)).toEqual([`${ADI}/control-book`]);
  });
  it.each(['holdUntil', 'expire', 'authorities', 'memo', 'whatComesNext'])('with %s in its header is refused by name, and nothing is signed', async (name) => {
    await start();
    world.pending.set('cd'.repeat(32), { transaction: { header: { principal: ADI, initiator: 'ab'.repeat(32), [name]: 'x' }, body: { type: 'createKeyBook', url: `${ADI}/control-book`, publicKeyHash: hashOf(c1.publicKey) } }, votes: new Map() });
    const before = world.signatures;
    await expect(setupKernelAccounts(client, two as any)).rejects.toMatchObject({ code: 'KERNEL_WAITING_DIFFERS', details: { header: [name] } });
    expect([world.signatures - before, world.pending.size]).toEqual([0, 1]);
  });
  it.each([['holdUntil', false], ['expire', true]] as const)('with %s in its header, put there by a stranger, holds nothing up', async (name, delegate) => {
    await start();
    const page = 'acc://stranger.acme/book/1', key = 'ee'.repeat(32);
    world.pending.set('cd'.repeat(32), { transaction: { header: { principal: ADI, initiator: 'ab'.repeat(32), [name]: 'x' }, body: { type: 'createKeyBook', url: `${ADI}/control-book`, publicKeyHash: hashOf(c1.publicKey) } }, votes: new Map([[page, new Set([key])]]), ...(delegate ? { agreed: new Map([['acc://stranger.acme/book', page]]) } : {}) });
    const [, control] = await setupKernelAccounts(client, two as any);
    expect(control).toMatchObject({ role: 'control', state: 'created' });
    expect([...world.pending.keys()]).toEqual(['cd'.repeat(32)]);
  });
  it('is not one for the same account under another book', async () => {
    await start();
    world.pending.set('cd'.repeat(32), { transaction: { header: { principal: ADI }, body: { type: 'createDataAccount', url: `${ADI}/control`, authorities: ['acc://evil.acme/book'] } }, votes: new Map() });
    const [, control] = await setupKernelAccounts(client, two as any);
    expect(control!.createTx).not.toContain('cd'.repeat(32));
    expect([...world.pending.keys()]).toEqual(['cd'.repeat(32)]);
  });
});
