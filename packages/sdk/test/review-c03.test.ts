// Review 1 of C03 (state/vr/evidence/C03/REVIEW-1.md): the reviewer's probes S0-S4, kept as they were written, and the cases of the fixes.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { kernelSetupSteps, separateKernelControl, setupKernelAccounts, type CertenClient } from '../src/index.js';
import { kernelControlProblem } from '../src/kernel/control.js';
import { pageOf } from '../src/kernel/node.js';
import { ADI, World, c1, c2, c3, hashOf, payer, seed } from './helpers/kernel-world.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const h = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const PAYS = { books: new Set(['acc://a.acme/pay']), pages: [pageOf('acc://a.acme/pay/1', { keys: [{ publicKeyHash: h(0x11) }] })] };
const CTL = 'acc://a.acme/ctl';

it('S0 baseline: 2 of 3 passes in the SDK', () => {
  const c = { books: new Set([CTL]), pages: [pageOf(`${CTL}/1`, { acceptThreshold: 2, keys: [h(0x21), h(0x22), h(0x23)].map((publicKeyHash) => ({ publicKeyHash })) })] };
  expect(kernelControlProblem(PAYS, c, [CTL], [h(0x5b)])).toBeNull();
});

// Gateway refuses (spare_control_key, review-c03 R1); the SDK must refuse it as well.
it('S1 a delegate that holds the same key is no spare (parity with the gateway)', () => {
  const c = { books: new Set([CTL, 'acc://x.acme/book']), pages: [
    pageOf(`${CTL}/1`, { keys: [{ publicKeyHash: h(0x21) }, { delegate: 'acc://x.acme/book' }] }),
    pageOf('acc://x.acme/book/1', { keys: [{ publicKeyHash: h(0x21) }] }),
  ] };
  expect(kernelControlProblem(PAYS, c, [CTL], [h(0x5b)])?.code).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
});

// A threshold Accumulate never gives (not a number) must not read as 1.
it('S2 an unreadable threshold is not 1', () => {
  expect(pageOf('x/1', { acceptThreshold: 'two' as never, keys: [] }).need).not.toBe(1);
});

let world: World;
let client: CertenClient;
afterEach(() => world?.stop());
const keys = [c1, c2, c3].map((k) => k.publicKey);
const ask = { identity: ADI, page: `${ADI}/book/1`, control: 'control', controlKeys: keys, controlThreshold: 2 };

// A control-book that is there already, holding the PAYMENT key. setupKernelAccounts refuses (KERNEL_CONTROL_BOOK_DIFFERS); the plan must too.
it('S3 kernelSetupSteps refuses an existing control book with other keys, as setupKernelAccounts does', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, payer.publicKey, c2.publicKey, seed(0x44).publicKey);
  const setup = await setupKernelAccounts(client, { ...ask, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 300 }).then(() => 'done', (e) => e.code);
  expect(setup).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
  const plan = await kernelSetupSteps(client, ask).then((r) => r.steps.map((s) => s.operations.map((o) => o.type).join('+')), (e) => e.code);
  expect(plan).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
});
void hashOf;

// Gateway (account-checks reach over every authority, disabled too) refuses shared_key_book when the control account keeps the paying book as a
// disabled authority. The SDK reads only enabled ones (setup.ts:295/298) and says the account is fine.
it('S4 a disabled paying authority on the control account is refused, as the gateway does', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, c3.publicKey);
  world.accounts[`${ADI}/kernel`] = { type: 'dataAccount', url: `${ADI}/kernel`, authorities: [{ url: `${ADI}/book` }] };
  world.accounts[`${ADI}/control`] = { type: 'dataAccount', url: `${ADI}/control`, authorities: [{ url: `${ADI}/control-book` }, { url: `${ADI}/book`, disabled: true }] };
  world.entries[`${ADI}/kernel`] = 1; world.entries[`${ADI}/control`] = 1;
  const r = await setupKernelAccounts(client, { ...ask, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 300 }).then(() => 'done', (e) => e.code);
  expect(r).toBe('KERNEL_CONTROL_BOOK_SHARED');
});

// ── review 1 fixes: what the probes above do not pin ────────────────────────────────────────────────────────

// The cases the gateway's judge holds too (api-gateway test/fixtures/kernel/control-loss.json, the same bytes).
const LOSS = readFileSync(new URL('./fixtures/kernel/control-loss.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
it('the shared loss cases are the bytes the gateway has', () => {
  expect(createHash('sha256').update(LOSS).digest('hex')).toBe('bcd812b97d7379a922dfce72b8f37f2fe122a62c0fa4eeb316ed824a2cc90d46');
});
type Case = { name: string; own: string[]; books: Record<string, { authorities: string[]; pages: { need: number; barred?: boolean; entries: { key?: string; delegate?: string }[] }[] }>; lost: boolean };
for (const c of (JSON.parse(LOSS) as { cases: Case[] }).cases) {
  it(`shared loss case: ${c.name} -> ${c.lost ? 'lost' : 'kept'}`, () => {
    const pages = Object.entries(c.books).flatMap(([book, b]) => b.pages.map((p, i) => pageOf(`${book}/${i + 1}`, {
      ...(p.need > 1 ? { acceptThreshold: p.need } : {}),
      keys: p.entries.map((e) => ({ ...(e.key ? { publicKeyHash: e.key } : {}), ...(e.delegate ? { delegate: e.delegate } : {}) })),
      ...(p.barred ? { transactionBlacklist: ['updateKeyPage', 'updateAccountAuth'] } : {}),
    })));
    const books = new Set([...Object.keys(c.books), ...Object.values(c.books).flatMap((b) => b.authorities)]);
    expect(kernelControlProblem(PAYS, { books, pages }, c.own, [h(0x5b)])?.code ?? 'kept').toBe(c.lost ? 'KERNEL_CONTROL_KEYS_TOO_FEW' : 'kept');
  });
}

it('a page with a response threshold above its accept threshold needs the larger, as the gateway reads it', () => {
  expect(pageOf('x/1', { acceptThreshold: 1, responseThreshold: 3, keys: [] }).need).toBe(3);
});
it('a blacklist word Accumulate does not know is not read', () => {
  expect(() => pageOf('x/1', { keys: [{ publicKeyHash: h(0x21) }], transactionBlacklist: ['writeData'] })).toThrow(/transactionBlacklist/);
  expect(pageOf('x/1', { keys: [{ publicKeyHash: h(0x21) }], transactionBlacklist: ['UpdateKeyPage'] }).barred).toBe(true);
});

const two = { ...ask, signer: payer, controlSigners: [c1, c2], pollMs: 1, timeoutMs: 600 };
const existing = (...authorities: object[]) => {
  world.accounts[`${ADI}/kernel`] = { type: 'dataAccount', url: `${ADI}/kernel`, authorities: [{ url: `${ADI}/book` }] };
  world.accounts[`${ADI}/control`] = { type: 'dataAccount', url: `${ADI}/control`, authorities };
  world.entries[`${ADI}/kernel`] = 1; world.entries[`${ADI}/control`] = 1;
};

// Review S5: the control account is there, and its own book has no spare key.
it('an existing control account whose book is 2 of 2 is refused before anything is signed', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey);
  existing({ url: `${ADI}/control-book` });
  expect(await setupKernelAccounts(client, two).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
  expect(await kernelSetupSteps(client, ask).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
  expect(world.signatures).toBe(0);
});

// Review S7: the book that pays governs the control book, so it can change its keys.
it('an existing control book governed by the book that pays is refused', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, c3.publicKey);
  world.accounts[`${ADI}/control-book`].authorities.push({ url: `${ADI}/book` });
  existing({ url: `${ADI}/control-book` });
  expect(await setupKernelAccounts(client, two).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_BOOK_SHARED');
  expect(world.signatures).toBe(0);
});

// Review 2: a control book that is there, whole, but barred from changing its keys.
it('a whole control book barred from UpdateKeyPage is refused by set-up and plan, before anything is signed', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, c3.publicKey);
  world.accounts[`${ADI}/control-book/1`].transactionBlacklist = ['updateKeyPage'];
  expect(await setupKernelAccounts(client, two).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
  expect(await kernelSetupSteps(client, ask).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
  expect(world.signatures).toBe(0);
});

// Review 5: the plan of a control book that is there and whole has no step for it, and one made with one key has the fill only.
it('kernelSetupSteps plans no step for a control book that is whole, and the fill only for one made with one named key', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/control-book`, 2, c1.publicKey, c2.publicKey, c3.publicKey);
  const whole = (await kernelSetupSteps(client, ask)).steps.map((s) => s.operations.map((o) => o.type).join('+'));
  expect(whole.some((s) => /key_book|add_key/.test(s))).toBe(false);
  world.book(`${ADI}/control-book`, 1, c1.publicKey);
  const half = (await kernelSetupSteps(client, ask)).steps.map((s) => s.operations.map((o) => o.type).join('+'));
  expect(half.some((s) => s.includes('create_key_book'))).toBe(false);
  expect(half.some((s) => s.includes('add_key'))).toBe(true);
  world.book(`${ADI}/control-book`, 1, payer.publicKey);
  expect(await kernelSetupSteps(client, ask).then(() => 'done', (e) => e.code)).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
});

// Review S9: two books that pay hold the control account, with a third that does not pay. While the first is removed, somebody disables the new book
// there. Something enabled would still hold the account (the third book), so only the guard sees that the new book would not: the second must stay.
it('separate-control removes no book that pays when the new book would not hold the account after it', async () => {
  world = new World();
  client = await world.start();
  world.book(`${ADI}/book2`, 1, seed(0x45).publicKey);
  world.accounts[`${ADI}/book`].authorities.push({ url: `${ADI}/book2` });
  world.others.add(`${ADI}/book2`);
  world.oneBook();
  world.book(`${ADI}/book3`, 1, seed(0x46).publicKey, seed(0x47).publicKey);
  world.others.add(`${ADI}/book3`);
  world.accounts[`${ADI}/control`].authorities.push({ url: `${ADI}/book2` }, { url: `${ADI}/book3` });
  world.tamper = (principal, body) => {
    if (body.type === 'updateAccountAuth' && body.operations.some((x: any) => x.type === 'removeAuthority')) {
      for (const a of world.accounts[`${ADI}/control`].authorities) if (a.url === `${ADI}/control-book`) a.disabled = true;
    }
    return { principal, body };
  };
  expect(await separateKernelControl(client, two).then(() => 'done', (e) => e.code)).toBe('KERNEL_AUTHORITY_REFUSED');
  expect(world.accounts[`${ADI}/control`].authorities.map((a: any) => a.url)).toContain(`${ADI}/book2`);
});
