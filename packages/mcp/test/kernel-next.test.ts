import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { CertenClient, buildKernelIntent, kernelIntentToJson, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL } from '@certen.io/sdk';
import { ALL_TOOLS } from '../src/tools.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { MOVING, Moving, PAIRS, RELEASE, STRANGER, ran } from '../../sdk/test/helpers/kernel-moving.js';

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
  intent: r.intent, context: r.context, release: r.release ?? RELEASE, keyPage: 'acc://harbor.acme/control-book/1', signerPublicKey: '12'.repeat(32), confirm: true,
}, env()) as Promise<any>;

describe('certen_kernel_next', () => {
  it('only reads', () => { expect(tool('certen_kernel_next')).toMatchObject({ tier: 'read', mutates: false }); });
  it('leads from start to end, and each change goes into certen_kernel_control_open as it is', async () => {
    const first = await next();
    expect(first).toMatchObject({ state: 'add', waits: [] });
    const shown = await open(first);
    expect([shown.state, shown.findings.map((f: any) => f.rule)]).toEqual(['to_confirm', ['control_change']]);
    const change = w.signed(await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]));
    w.waiting = [change];
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'add', intent: null, waits: [{ why: 'signatures', tx_hash: change.hash }], how: expect.stringMatching(/Make no second change/) });
    w.waiting = []; ran(w, [A, C, A2, C2]);
    const second = await next();
    expect(second.state).toBe('remove');
    expect((await open(second)).state).toBe('to_confirm');
    ran(w, [A2, C2]);
    expect(await next()).toMatchObject({ state: 'done', intent: null, how: expect.stringMatching(/old pair is gone/) });
  });
  it('after the update a change that was written in time is waited for, with its blocks, and the change that it gives has just under 7 days', async () => {
    const first = await next();
    expect(Number(first.intent.legs[0].notAfter) - Date.now() / 1000).toBeGreaterThan(7 * 86_400 - 3900);
    w.has = [PAIRS.OLD];
    const e = await w.change([A2, C2].map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash })), 5 * 3600);
    w.written = [e]; w.blocks[e.hash] = w.turned - 2; w.level = 2;
    expect(await next()).toMatchObject({ state: 'not_yet', intent: null, waits: [{ why: 'execution', tx_hash: e.hash, block: 1998, rules_from: 2000, short: true }], say: expect.arrayContaining([expect.stringMatching(/do not give the account up/)]) });
    w.written = [];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED' });
  });
  it('says whether the account is shown to get the new pair, and what else can run first', async () => {
    w.has = [PAIRS.OLD]; w.level = 0;
    const add = (...v: { address: string; codeHash: string }[]) => v.map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash }));
    const e = await w.change(add(A2, C2), 100 * 3600), other = await w.change(add(A, C), 100 * 3600);
    w.written = [e];
    expect(await next()).toMatchObject({ state: 'not_yet', new_pair: 'coming', rivals: [], waits: [{ why: 'execution', provable: true }] });
    w.written = [e, other];
    expect(await next()).toMatchObject({ state: 'not_yet', new_pair: 'contested', rivals: [{ tx_hash: other.hash, signed: true, leaves: 'other' }] });
  });
  it('waits for the change that makes room, when one is under way', async () => {
    w.has = [PAIRS.OLD, { address: `0x${'ca'.repeat(20)}` }, { address: `0x${'3e'.repeat(20)}` }]; w.level = 0;
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_NEXT_PAIR' });
    w.written = [await w.change([{ kind: 'remove', addr: `0x${'ca'.repeat(20)}` }], 100 * 3600)];
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'clear', intent: null, new_pair: 'missing', waits: [{ why: 'execution' }] });
  });
  it('gives the change that makes room as one to make now', async () => {
    w.has = [PAIRS.OLD, PAIRS.A9, PAIRS.C9]; w.level = 0;
    expect(await next()).toMatchObject({ state: 'clear', change: 'clear', intent: { legs: [{ ops: [{ addr: PAIRS.A9.address }, { addr: PAIRS.C9.address }] }] } });
  });
  it('says that more wait than are looked at, and goes on when the person has said so', async () => {
    const e = w.signed(await w.payment(), STRANGER);
    w.waiting = Array.from({ length: 1001 }, () => e);
    expect(await next()).toMatchObject({ state: 'not_yet', intent: null, waits: [{ why: 'unseen', account: MOVING.account }], how: expect.stringMatching(/acceptUnseen: true only when the PERSON/) });
    expect(await next({ acceptUnseen: true })).toMatchObject({ state: 'add', waits: [] });
    await expect(next({ acceptUnseen: 'yes' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  }, 60_000);
  it('an agent cannot say that a move to another partition is coming: that word is dropped, and the pair for it is refused', async () => {
    const first = await next(), pair = [PAIRS.A9, PAIRS.C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash }));
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: pair }] } as never);
    for (const context of [first.context, { ...first.context, movingTo: 'BVN2' }]) {
      await expect(open({ intent: kernelIntentToJson(k), context })).rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED', message: expect.stringMatching(/verifier_partition: A9 .*reads partition BVN2, but/) });
    }
    await expect(next({ movingTo: 'BVN2' })).rejects.toThrow(/movingTo/);
  });
  it('an agent cannot hide it either: the text that the person says yes to names what a removal takes away', async () => {
    w.has = [A, C, PAIRS.A9, PAIRS.C9];
    const release = { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: [A, C, PAIRS.A9, PAIRS.C9] } } };
    const made = await next({ release, anchor: A.anchor });
    expect(made).toMatchObject({ state: 'remove', change: 'remove' });
    // The agent keeps the sentence of `say` to itself, and the context too.
    for (const given of [made, { intent: made.intent }]) {
      const shown = await open({ ...given, release });
      expect(shown.text.join('\n')).toMatch(/Mind: this change takes away[^]*about to move the account to partition BVN2, which A9 [^]*do not make this change/);
      expect(shown.text_hash).toBe(createHash('sha256').update(shown.text.join('\n')).digest('hex'));
    }
  });
  it('nor that it takes a verifier away which the list does not name, nor that the account is not ready for the next rules', async () => {
    const [one, two] = [`0x${'ca'.repeat(20)}`, `0x${'3e'.repeat(20)}`];
    w.has = [PAIRS.OLD, { address: one }, { address: two }]; w.level = 0;
    const k = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'1'.padStart(64, '0')}` }, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: [{ kind: 'remove', addr: one }] }] } as never);
    const shown = await open({ intent: kernelIntentToJson(k) });
    expect(shown.findings.filter((f: any) => f.level === 'warn').map((f: any) => f.rule)).toEqual(expect.arrayContaining(['verifiers_unknown', 'update_coming']));
    const text = shown.text.join('\n');
    expect(text).toMatch(new RegExp(`Mind: this change takes ${one} away, and the release list does not name it`));
    expect(text).toMatch(/Mind: after this change the account has no whole pair of adapters for the next rules of Accumulate/);
    expect(shown.text_hash).toBe(createHash('sha256').update(text).digest('hex'));
  });
  it('a preparation for a move that some have signed is not called one to turn down', async () => {
    w.has = [A, C];
    const release = { ...RELEASE, chains: { [MOVING.chainId]: { verifiers: [A, C, PAIRS.A9, PAIRS.C9] } } };
    w.waiting = [w.signed(await w.change([PAIRS.A9, PAIRS.C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash }))))];
    const r = await next({ release, anchor: A.anchor });
    expect(r.differing).toMatchObject([{ for_partition: 'BVN2' }]);
    expect(r.how).toMatch(/keep nobody from signing it[^]*certen kernel next --moving-to/);
    expect(`${r.how} ${r.say.join(' ')}`).not.toMatch(/ask nobody to sign it|let nobody sign it further|Nothing is left to do\./i);
  });
  it('names entries of strangers apart, what else the account trusts, and the update', async () => {
    const evil = await w.suggested([{ kind: 'add', addr: `0x${'66'.repeat(20)}`, codeHash: `0x${'66'.repeat(32)}` }], 3650 * 86_400);
    w.waiting = Array.from({ length: 25 }, () => evil);
    const r = await next();
    expect(r).toMatchObject({ state: 'add', waits: [], not_yours_count: 25, update_level: 2, others: [], differing: [] });
    expect(r.not_yours).toHaveLength(20);
    w.waiting = []; w.has = [PAIRS.V1, PAIRS.OLD, A2, C2]; w.level = 0;
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'remove', waits: [{ why: 'update', account: MOVING.control }], update_level: 0 });
    w.level = null;
    expect(await next()).toMatchObject({ state: 'not_yet', intent: null, waits: [{ why: 'update_unknown' }], update_level: null });
    w.has = [PAIRS.V1, A2, C2];
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'done', intent: null, how: expect.stringMatching(/Nothing to sign now/) });
    w.level = 2;
    expect(await next()).toMatchObject({ state: 'done', others: [expect.stringContaining('V1')], how: expect.stringMatching(/still trusts V1/) });
    w.has = [PAIRS.OLD];
    await expect(next()).rejects.toMatchObject({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/do not give the account up on it/) });
    const other = await new Moving().start();
    try { await expect(next({}, env({ CERTEN_ACCUMULATE_RPC_SECOND: other.url }))).rejects.toMatchObject({ message: expect.stringMatching(/both say so/) }); } finally { other.stop(); }
    const text = tool('certen_kernel_next').description;
    expect(text).toContain(`version 4 proves nothing from KourouPatch${KERNEL_V4_ENDS_AT_LEVEL} of Accumulate on, one of version 5 nothing before KourouPatch${KERNEL_V5_BEGINS_AT_LEVEL}. `);
    expect(text).toContain(`so that it is written on Accumulate two blocks or more before KourouPatch${KERNEL_V4_ENDS_AT_LEVEL};`);
  });
  it('an account that only the adapter for changes can save is not given up', async () => {
    w.has = [PAIRS.OLD, C2];
    expect(await next()).toMatchObject({ state: 'not_yet', change: 'add', intent: null, waits: [{ why: 'special_proof' }], say: expect.arrayContaining([expect.stringMatching(/do not give it up/)]) });
  });
  it('says what an accepted change has that this one has not, and goes on', async () => {
    const e = await w.changeAfter([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }], '99'.repeat(32));
    w.written = [e];
    expect(await next()).toMatchObject({ state: 'add', differing: [{ tx_hash: e.hash, signed: true, differs: [expect.stringMatching(/afterTx/)] }] });
  });
  it('control_open believes no partition and no payment account that it is given, and refuses a change that has run', async () => {
    const made = await next();
    w.account = 'acc://elsewhere.acme/kernel'; w.partitions['acc://elsewhere.acme'] = 'BVN2';
    for (const context of [{ paymentPartition: 'BVN1' }, { paymentPartition: 'BVN1', paymentAccount: MOVING.account }]) await expect(open({ ...made, context }), JSON.stringify(context)).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    w.account = MOVING.account; ran(w, [A, C, A2, C2]);
    await expect(open(made)).rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED', message: expect.stringContaining('epoch_passed') });
  });
  it('control_open opens no change that nothing can prove, and none when the level is not known', async () => {
    w.has = [PAIRS.OLD]; w.level = 0;
    const made = await next();
    expect((await open(made)).state).toBe('to_confirm');
    for (const [level, rule] of [[1, 'update_level:'], [null, 'update_level_unknown:']] as const) {
      w.level = level;
      await expect(open(made)).rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED', message: expect.stringContaining(rule) });
    }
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
