import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenClient } from '@certen.io/sdk';
import Ajv2020 from 'ajv/dist/2020.js';
import { ALL_TOOLS } from '../src/tools.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { World, c1, c2, c3, payer, sponsor } from '../../sdk/test/helpers/kernel-world.js';

/** `certen_kernel_setup_plan` against an Accumulate that keeps state: it judges and names, and nothing is ever signed or asked of the gateway but its chain list. */
const tool = ALL_TOOLS.find((t) => t.name === 'certen_kernel_setup_plan')!;
const ASK = { identity: 'acc://harbor.acme', keyPage: 'acc://harbor.acme/book/1', controlKeys: [c1.publicKey, c2.publicKey, c3.publicKey], controlThreshold: 2 };
let world: World;
beforeEach(async () => { world = new World(); await world.start(); });
afterEach(() => { expect([world.signatures, world.log]).toEqual([0, []]); expect(world.gatewayNodeAsked).toBe(0); world.stop(); });
const call = (args: Record<string, unknown>) => tool.run(new CertenClient({ apiKey: 'k', baseUrl: world.url, maxRetries: 0 }), args, {}) as Promise<any>;
const code = (args: Record<string, unknown>) => call({ ...ASK, ...args }).then(() => 'done', (e) => e.code as string);

describe('certen_kernel_setup_plan', () => {
  it('names what will be signed and by which pages', async () => {
    const r = await call(ASK);
    expect([r.state, r.account, r.control]).toEqual(['to_do', 'acc://harbor.acme/kernel', 'acc://harbor.acme/control']);
    expect(r.steps[0]).toMatchObject({ operations: [{ type: 'create_key_book', book_url: 'acc://harbor.acme/control-book' }], signed_by: [ASK.keyPage] });
    expect(r.steps[3].signed_by).toEqual([ASK.keyPage, 'acc://harbor.acme/control-book/1']);
    expect(r.how).toContain('certen kernel create');
    expect(r.node).toBe('kermit.accumulatenetwork.io');
    expect(r.accounts.map((a: any) => [a.url, a.holders.map((h: any) => [h.book, h.pages[0].need, h.pages[0].key_hashes.length])])).toEqual([
      ['acc://harbor.acme/kernel', [['acc://harbor.acme/book', 1, 1]]], ['acc://harbor.acme/control', [['acc://harbor.acme/control-book', 2, 3]]]]);
    const fits = new Ajv2020({ strict: false }).compile(outputSchemaFor('certen_kernel_setup_plan')!);
    expect(fits(JSON.parse(JSON.stringify(r))), JSON.stringify(fits.errors)).toBe(true);
  });
  it('refuses by name what no kernel account may have, and passes what is just good enough', async () => {
    expect(await code({ controlKeys: undefined })).toBe('KERNEL_CONTROL_KEYS_MISSING');
    expect(await code({ controlKeys: ASK.controlKeys.slice(1) })).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
    expect(await code({ controlKeys: ASK.controlKeys.slice(1), controlThreshold: 1 })).toBe('done');
    expect(await code({ controlKeys: [c1.publicKey, c2.publicKey, payer.publicKey] })).toBe('KERNEL_CONTROL_KEY_SHARED');
    expect(await code({ controlKeys: [c1.publicKey, c2.publicKey, sponsor.publicKey] })).toBe('KERNEL_SPONSOR_KEY');
    expect(await code({ controlBook: 'book' })).toBe('KERNEL_CONTROL_BOOK_SHARED');
    world.oneBook();
    expect(await code({})).toBe('KERNEL_CONTROL_BOOK_SHARED');
  });
  it('judges a control book that is there already, as the set-up does (review 1 of C03)', async () => {
    world.book('acc://harbor.acme/control-book', 2, payer.publicKey, c2.publicKey, c3.publicKey);
    expect(await code({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
    world.book('acc://harbor.acme/control-book', 2, c1.publicKey, c2.publicKey, c3.publicKey);
    expect(await code({})).toBe('done');
    world.accounts['acc://harbor.acme/control-book/1'].transactionBlacklist = ['updateAccountAuth'];
    expect(await code({})).toBe('KERNEL_CONTROL_BOOK_DIFFERS');
  });
  it('takes no private key and no node, and does not repeat what looked like a key', async () => {
    const e = await call({ ...ASK, controlKeys: ['ab'.repeat(64)] }).catch((x) => x);
    expect([e.code, String(e.message).includes('abab')]).toEqual(['PRIVATE_KEY_REFUSED', false]);
    expect(await code({ rpc: 'http://10.0.0.1' })).toBe('NODE_ARGUMENT_REFUSED');
    expect(await code({ controlThreshold: 'two' })).toBe('INVALID_ARGUMENT');
  });
});
