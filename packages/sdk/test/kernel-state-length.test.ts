// T-251: the light client accepts no account whose state is exactly 64 bytes (STATEMENTS I-4), so no kernel may be set up over one. The lengths
// are those of Accumulate's own encoder (test/fixtures/kernel/state-length.json, the same file as in api-gateway).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { giveKernelOwnAuthority, separateKernelControl, setupKernelAccounts, type CertenClient } from '../src/index.js';
import { kernelStateLength, kernelStateLengthProblem } from '../src/kernel/lightclient.js';
import { kernelAccountUrls, planKernelAccounts } from '../src/kernel/setup.js';
import { ADI, World, c1, c2, c3, payer, seed } from './helpers/kernel-world.js';

const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/kernel/state-length.json', import.meta.url), 'utf8')) as {
  vectors: { url: string; authorities: { url: string; disabled?: boolean }[]; length: number }[];
};
const identity = `acc://${'a'.repeat(8)}.acme`;

describe('an account whose state is 64 bytes long', () => {
  it('has the length that Accumulate writes', () => {
    expect(vectors.map((v) => kernelStateLength(v.url, v.authorities))).toEqual(vectors.map((v) => v.length));
    expect(vectors.filter((v) => v.length === 64).length).toBeGreaterThan(0);
    for (const v of vectors) expect(kernelStateLengthProblem(v.url, v.authorities) === null).toBe(v.length !== 64);
  });
  it('is refused as payment account and as control account, and one letter more is not', () => {
    const plan = (o: object) => planKernelAccounts({ identity, page: `${identity}/book/1`, controlKeys: ['21'.repeat(32), '22'.repeat(32)], ...o });
    const refused = expect.objectContaining({ code: 'KERNEL_ACCOUNT_PLAN_INVALID', message: expect.stringMatching(/exactly 64 bytes.*one letter longer or shorter/) });
    const free = (book: string) => 54 - 2 * `${identity}/`.length - book.length;
    expect(free('book')).toBeGreaterThan(0);
    expect(() => plan({ principal: 'p'.repeat(free('book')) })).toThrow(refused);
    for (const n of [-1, 1]) expect(plan({ principal: 'p'.repeat(free('book') + n) }).accounts).toHaveLength(1);
    expect(() => plan({ principal: 'kernel', control: 'c'.repeat(free('ctl')), controlBook: 'ctl' })).toThrow(refused);
    expect(plan({ principal: 'kernel', control: 'c'.repeat(free('ctl') + 1), controlBook: 'ctl' }).accounts).toHaveLength(2);
  });
});

describe('accounts that are there already are judged by the authorities they have', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let world: World;
  let client: CertenClient;
  afterEach(() => world?.stop());
  const start = async () => { world = new World(); client = await world.start(); world.book(`${ADI}/second`, 1, seed(77).publicKey); };
  const data = (name: string, ...books: string[]) => { world.accounts[`${ADI}/${name}`] = { type: 'dataAccount', url: `${ADI}/${name}`, ...(books.length ? { authorities: books.map((url) => ({ url })) } : {}) }; };
  /** A name with which the account and this one book make a state of 64 bytes. */
  const named = (book: string, off = 0) => 'n'.repeat(54 - book.length - ADI.length - 1 + off);
  const base = { identity: ADI, page: `${ADI}/book/1`, control: 'control', signer: payer, pollMs: 1, timeoutMs: 3000 };
  const two = { ...base, controlKeys: [c1, c2, c3].map((k) => k.publicKey), controlThreshold: 2, controlSigners: [c1, c2] };
  const book = `${ADI}/book`;
  const answer = async (p: Promise<any>) => { const signed = world.signatures; return p.then((r) => (Array.isArray(r) ? 'done' : r.state), (e) => (/exactly 64 bytes/.test(e.message) ? `64 bytes, ${world.signatures - signed} signed` : `${e.code}: ${e.message}`)); };

  it('a payment account with one book: refused at 64 bytes, taken at 63 and 65, and taken with a second book', async () => {
    for (const [off, books, want] of [[0, [book], '64 bytes, 0 signed'], [-1, [book], 'done'], [1, [book], 'done'], [0, [book, `${ADI}/second`], 'done']] as const) {
      await start(); data(named(book, off), ...books);
      expect(await answer(setupKernelAccounts(client, { ...two, principal: named(book, off) }))).toBe(want);
      world.stop();
    }
  });
  it('a payment account still to be made is refused, and the names alone are not judged', async () => {
    await start();
    expect(await answer(setupKernelAccounts(client, { ...two, principal: named(book) }))).toBe('64 bytes, 0 signed');
    expect(await answer(setupKernelAccounts(client, { ...two, control: named(`${ADI}/control-book`) }))).toBe('64 bytes, 0 signed');
    const alone = { ...base, control: undefined, principal: named(book) } as any;
    expect(await answer(setupKernelAccounts(client, alone))).toBe('64 bytes, 0 signed');
    expect(kernelAccountUrls({ ...base, principal: named(book) }).account).toBe(`${ADI}/${named(book)}`);
  });
  it('a control account that is separated is judged as it will be, and one that is separate as it is', async () => {
    const own = `${ADI}/control-book`;
    for (const [off, want] of [[0, '64 bytes, 0 signed'], [-1, 'separated'], [1, 'separated']] as const) {
      await start(); data(named(own, off), book);
      expect(await answer(separateKernelControl(client, { ...two, control: named(own, off) }))).toBe(want);
      if (off !== 0) expect(await answer(separateKernelControl(client, { ...base, control: named(own, off) }))).toBe('already');
      world.stop();
    }
    await start(); world.book(own, 2, c1.publicKey, c2.publicKey, c3.publicKey); data(named(own), own);
    expect(await answer(separateKernelControl(client, { ...base, control: named(own) }))).toBe('64 bytes, 0 signed');
  });
  it('an account that gets authorities of its own, or has them', async () => {
    const give = (account: string) => answer(giveKernelOwnAuthority(client, { ...base, account, beforeSign: () => true } as any));
    await start(); data(named(book));
    expect(await give(named(book))).toBe('64 bytes, 0 signed');
    data(named(book), book);
    expect(await give(named(book))).toBe('64 bytes, 0 signed');
    for (const off of [-1, 1]) { data(named(book, off)); expect(await give(named(book, off))).toBe('given'); expect(await give(named(book, off))).toBe('already'); }
  });
});
