import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { CertenClient } from '@certen.io/sdk';
import { ALL_TOOLS } from '../src/tools.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { MOVING, Moving, PAIRS, RELEASE, ran } from '../../sdk/test/helpers/kernel-moving.js';

/** `certen_kernel_next`, and what it gives to `certen_kernel_control_open`: the way to the next pair of adapters for an agent, with nothing signed or sent. */
const { A, C, A2, C2 } = PAIRS;
const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name)!;
const fits = new Ajv2020({ strict: false, allErrors: true }).compile(outputSchemaFor('certen_kernel_next')!);
let w: Moving;
beforeEach(async () => { w = await new Moving().start(); });
afterEach(() => { w.stop(); });
const env = (more: object = {}) => ({ CERTEN_ACCUMULATE_RPC: w.url, CERTEN_RPC_URL_BASE_SEPOLIA: w.url, ...more }) as NodeJS.ProcessEnv;
const client = () => {
  const c = new CertenClient({ apiKey: 'k', baseUrl: w.url, maxRetries: 0 });
  c.chains.list = (async () => ({ chains: [{ id: 'base-sepolia', chainId: 84532, enabled: true }] })) as never;
  return c;
};
const next = async (more: object = {}, e = env()): Promise<any> => {
  const r = await tool('certen_kernel_next').run(client(), { chain: 'base-sepolia', kernel: MOVING.kernel, control: MOVING.control, release: RELEASE, anchor: A2.anchor, ...more }, e);
  expect(fits(r), JSON.stringify(fits.errors)).toBe(true);
  return r;
};
const open = (r: any): Promise<any> => tool('certen_kernel_control_open').run(client(), {
  intent: r.intent, context: r.context, release: RELEASE, keyPage: 'acc://harbor.acme/control-book/1', signerPublicKey: '12'.repeat(32), confirm: true,
}, env()) as Promise<any>;

describe('certen_kernel_next', () => {
  it('only reads', () => { expect(tool('certen_kernel_next')).toMatchObject({ tier: 'read', mutates: false }); });
  it('leads from start to end, and each change goes into certen_kernel_control_open as it is', async () => {
    const first = await next();
    expect(first).toMatchObject({ state: 'add', waits: [] });
    const shown = await open(first);
    expect([shown.state, shown.findings.map((f: any) => f.rule)]).toEqual(['to_confirm', ['control_change']]);
    const change = await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]);
    w.waiting = [change];
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'add', intent: null, waits: [{ why: 'signatures', tx_hash: change.hash }], how: expect.stringMatching(/Make no second change/) });
    w.waiting = []; ran(w, [A, C, A2, C2]);
    const second = await next();
    expect(second.state).toBe('remove');
    expect((await open(second)).state).toBe('to_confirm');
    ran(w, [A2, C2]);
    expect(await next()).toMatchObject({ state: 'done', intent: null, how: expect.stringMatching(/old pair is gone/) });
  });
  it('names entries of strangers apart, what else the account trusts, and the update', async () => {
    const evil = await w.suggested([{ kind: 'add', addr: `0x${'66'.repeat(20)}`, codeHash: `0x${'66'.repeat(32)}` }], 3650 * 86_400);
    w.waiting = Array.from({ length: 25 }, () => evil);
    const r = await next();
    expect(r).toMatchObject({ state: 'add', waits: [], not_yours_count: 25, update_active: true, others: [] });
    expect(r.not_yours).toHaveLength(20);
    w.waiting = []; w.has = [PAIRS.V1, PAIRS.OLD, A2, C2]; w.updated = false;
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'remove', waits: [{ why: 'update', account: MOVING.control }], update_active: false });
    w.has = [PAIRS.V1, A2, C2]; w.updated = true;
    expect(await next()).toMatchObject({ state: 'done', others: [expect.stringContaining('V1')], how: expect.stringMatching(/still trusts V1/) });
    w.has = [PAIRS.OLD];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED' });
  });
  it('control_open believes no partition and no payment account that it is given, and refuses a change that has run', async () => {
    const made = await next();
    w.account = 'acc://elsewhere.acme/kernel'; w.partitions['acc://elsewhere.acme'] = 'BVN2';
    for (const context of [{ paymentPartition: 'BVN1' }, { paymentPartition: 'BVN1', paymentAccount: MOVING.account }]) await expect(open({ ...made, context }), JSON.stringify(context)).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    w.account = MOVING.account; ran(w, [A, C, A2, C2]);
    await expect(open(made)).rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED', message: expect.stringContaining('epoch_passed') });
  });
  it('does not lose a payment without a word from the person', async () => {
    w.written = [await w.payment()];
    expect(await next()).toMatchObject({ state: 'not_yet', waits: [{ why: 'payment', tx_hash: w.written[0]!.hash }] });
    expect((await next({ voidPayments: true })).state).toBe('add');
  });
  it('refuses two accounts on two partitions, before and at the change', async () => {
    const account = 'acc://elsewhere.acme/kernel';
    w.account = account;
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    const made = await next({ account });
    w.partitions['acc://elsewhere.acme'] = 'BVN2';
    await expect(next({ account })).rejects.toMatchObject({ code: 'KERNEL_TWO_PARTITIONS' });
    await expect(open(made)).rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED', message: expect.stringContaining('kernel_two_partitions') });
  });
  it('reads the operator\'s node only, and says which setting is missing', async () => {
    await expect(next({}, env({ CERTEN_RPC_URL_BASE_SEPOLIA: '' }))).rejects.toMatchObject({ code: 'KERNEL_NODE_NOT_CONFIGURED', message: expect.stringContaining('CERTEN_RPC_URL_BASE_SEPOLIA') });
    await expect(next({ rpc: 'http://127.0.0.1:1' })).rejects.toMatchObject({ status: 0 });
    await expect(next({ release: undefined })).rejects.toMatchObject({ code: 'KERNEL_RELEASE_LIST_MISSING' });
    expect(w.asked).toEqual([]);
  });
});
