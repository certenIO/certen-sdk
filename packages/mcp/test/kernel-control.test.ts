import { describe, it, expect } from 'vitest';
import http from 'node:http';
import Ajv2020 from 'ajv/dist/2020.js';
import { CertenClient, buildKernelIntent, kernelIntentToJson } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';
import { ALL_TOOLS } from '../src/tools.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { honestGovernance } from '../../sdk/test/helpers/honest-gateway.js';
import { CODE, CONTROL, VERIFIER, now } from '../../sdk/test/helpers/kernel-pending.js';
import { ADI, KERNEL } from '../../sdk/test/helpers/honest-kernel.js';

/** `certen_kernel_control_open`: a person reads the change in plain words before the gateway hears of it, and this server signs nothing. */
const PAGE = `${ADI}/control-book/1`;
const KEY = '12'.repeat(32);
const release = { kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: CODE, name: 'A', partition: 'BVN1' }] } } };
const evm = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };
const build = async (over: object = {}) => kernelIntentToJson(await buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: 84532, kernel: KERNEL, ops: [{ kind: 'add', addr: VERIFIER, codeHash: CODE }], salt: `0x${'01'.repeat(32)}` }], ...over } as any));
const fits = new Ajv2020({ strict: false, allErrors: true }).compile(outputSchemaFor('certen_kernel_control_open')!);

async function run(calls: (Record<string, unknown> | ((before: any) => Record<string, unknown>))[], o: { authorities?: object[]; entries?: (e: string[]) => string[]; provider?: boolean; voids?: object; unseen?: object; tool?: string; partition?: string } = {}) {
  const asked: string[] = [];
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const q = JSON.parse(raw || '{}');
    const send = (status: number, body: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/acc' && q.method === 'network-status') return send(200, { jsonrpc: '2.0', id: 1, result: { routing: { routes: [{ length: 1, partition: o.partition ?? 'BVN1' }, { length: 1, value: 1, partition: o.partition ?? 'BVN1' }] } } });
    if (req.url === '/acc') return send(200, { jsonrpc: '2.0', id: 1, result: { account: { type: 'dataAccount', url: q.params.scope, authorities: o.authorities ?? [{ url: `${ADI}/control-book` }] } } });
    asked.push(`${req.method} ${req.url}`);
    const missed = ((o.unseen as any)?.payments ?? []).some((p: any) => !(q.control_voids_seen ?? []).includes(p.tx_hash));
    if (o.unseen && (!q.control_voids_seen || missed)) return send(409, { error: 'x', code: 'CONTROL_VOIDS_UNSEEN', control_voids: o.unseen });
    if (o.provider) return send(201, { governance_op_id: 'g1', status: 'pending_signatures', signing_mode: 'provider', tx_hash: 'cd'.repeat(32), ...(o.voids ? { control_voids: o.voids } : {}) });
    const op = q.operations[0];
    const made = honestGovernance({ ...op, entries: o.entries ? o.entries(op.entries) : op.entries }, ADI, { publicKey: q.signer_public_key, keyPage: q.signer_key_page });
    const body = made.body as { signing_data: object };
    return send(201, { ...body, signing_data: { ...body.signing_data, ...(o.voids ? { control_voids: o.voids } : {}) } });
  });
  await new Promise<void>((r) => { srv.listen(0, '127.0.0.1', r); });
  try {
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const env = { CERTEN_API_KEY: 'k', CERTEN_API_URL: url, CERTEN_MCP_ALLOW_WRITES: '1', CERTEN_ACCUMULATE_RPC: `${url}/acc` } as NodeJS.ProcessEnv;
    const handlers = createHandlers({ env, client: new CertenClient({ apiKey: 'k', baseUrl: url, maxRetries: 0 }) } as any);
    const out: any[] = [];
    for (const c of calls) {
      const args = typeof c === 'function' ? c(out.at(-1)) : c;
      const res: any = (await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: o.tool ?? 'certen_kernel_control_open', arguments: { ...(o.tool ? {} : { keyPage: PAGE, signerPublicKey: KEY }), confirm: true, ...args } } }, handlers))?.result;
      const body = JSON.parse(res.content[0].text);
      if (!res.isError && !o.tool) expect(fits(body), JSON.stringify(fits.errors)).toBe(true);
      out.push(body);
    }
    return { out, asked };
  } finally { srv.closeAllConnections?.(); srv.close(); }
}

describe('certen_kernel_control_open', () => {
  it('answers first with the change in plain words, sends nothing, and opens it only for the hash of that text', async () => {
    const intent = await build();
    const { out: [first], asked } = await run([{ intent, release }]);
    expect([first.state, asked]).toEqual(['to_confirm', []]);
    const text = first.text.join('\n');
    for (const w of [`who can move what kernel account ${KERNEL} holds is changed`, `add verifier ${VERIFIER} (A)`, `${ADI}/control-book`, KEY]) expect(text).toContain(w);
    expect([first.signing_data, first.how]).toEqual([undefined, expect.stringContaining('THEIR yes')]);

    const next = await run([{ intent, release }, (b) => ({ intent, release, acceptedText: b.text_hash })]);
    expect(next.asked).toEqual(['POST /v1/governance']);
    expect(next.out[1]).toMatchObject({ state: 'opened', signing: { kind: 'kernel control change', text: expect.arrayContaining([...first.text]) }, signing_data: { hash_to_sign: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(next.out[1].signing_check).toBeUndefined();
  });
  it('says what the change voids beside the signing data', async () => {
    const intent = await build();
    const voids = { as_of: 'x', chain_id: 84532, kernel: KERNEL, payments: [{ tx_hash: '0a'.repeat(32) }], message: 'm' };
    for (const [o, words] of [[{ voids }, `  ${'0a'.repeat(32)}`], [{}, 'CERTEN did not say which payments of this account have not run.']] as const) {
      const { out } = await run([{ intent, release }, (b) => ({ intent, release, acceptedText: b.text_hash })], o);
      expect(out[0].voids).toBeUndefined();
      expect(out[1].voids).toContain(words);
      expect(out[1].signing.text).toEqual(expect.arrayContaining(out[1].voids));
      expect(out[1].how).toContain('Show `voids`');
    }
  });
  it('says it too where the gateway holds the key, and names the hash to sign as the answer does', async () => {
    const intent = await build();
    const voids = { as_of: 'x', chain_id: 84532, kernel: KERNEL, payments: [{ tx_hash: '0a'.repeat(32) }], message: 'm' };
    for (const [o, words] of [[{ voids }, `  ${'0a'.repeat(32)}`], [{}, 'CERTEN did not say which payments of this account have not run.']] as const) {
      const { out } = await run([{ intent, release }, (b) => ({ intent, release, acceptedText: b.text_hash })], { ...o, provider: true });
      expect(out[1].voids).toContain(words);
      expect(out[1].how).toContain('`voids`');
    }
    const { description } = ALL_TOOLS.find((t) => t.name === 'certen_kernel_control_open')!;
    expect([description.includes('signing.hashes.toSign'), description.includes('hash_to_sign')]).toEqual([true, false]);
  });
  it('where CERTEN keeps the key nothing is signed before the person has seen what is lost, and the server never fills the list in', async () => {
    const intent = await build();
    const [a, b] = ['0a'.repeat(32), '0b'.repeat(32)];
    const said = (...p: string[]) => ({ as_of: 'x', chain_id: 84532, kernel: KERNEL, payments: p.map((tx_hash) => ({ tx_hash })), message: 'm' });
    const again = (more: object = {}) => (prev: any) => ({ intent, release, acceptedText: prev.text_hash, ...more });
    const { out, asked } = await run([{ intent, release }, again(), again({ controlVoidsSeen: [a] }), again({ controlVoidsSeen: [a, `0x${b.toUpperCase()}`] })], { provider: true, unseen: said(a, b) });
    expect(out.map((o) => [o.state, o.voided_payments])).toEqual([['to_confirm', undefined], ['voids_to_confirm', [a, b]], ['voids_to_confirm', [a, b]], ['opened', undefined]]);
    expect(out[1].voids).toEqual(expect.arrayContaining([`  ${a}`, `  ${b}`]));
    expect(out[1].how).toMatch(/NOTHING is signed yet.*THEIR yes.*controlVoidsSeen/);
    expect(out[3].voids).toEqual(expect.arrayContaining([`  ${a}`, `  ${b}`]));
    expect(asked).toHaveLength(3);
    const unread = await run([{ intent, release }, again(), again({ controlVoidsSeen: [] })], { provider: true, unseen: { listed: false, message: 'm' } });
    expect(unread.out.map((o) => [o.state, o.voided_payments])).toEqual([['to_confirm', undefined], ['voids_to_confirm', null], ['opened', undefined]]);
    expect(unread.out[1].how).toContain('NOT known');
    for (const bad of ['x', ['x'], {}]) expect((await run([{ intent, release, controlVoidsSeen: bad }])).out[0].error.code).toBe('INVALID_ARGUMENT');
  });
  it('certen_sign_create passes the refusal on with the list, and sends only what it was given', async () => {
    const list = { as_of: 'x', chain_id: 84532, kernel: KERNEL, payments: [{ tx_hash: '0a'.repeat(32) }], message: 'm' };
    const id = '7c1e3b0a-5d2f-4c6e-9a1b-0e8f2d4a6b13';
    const o = { provider: true, unseen: list, tool: 'certen_sign_create' };
    const [no] = (await run([{ targetId: id }], o)).out;
    expect(no.error).toMatchObject({ code: 'CONTROL_VOIDS_UNSEEN', voided_payments: ['0a'.repeat(32)], voids: expect.arrayContaining([`  ${'0a'.repeat(32)}`]) });
    expect(no.note).toMatch(/Nothing was signed.*PERSON/);
    expect((await run([{ targetId: id, controlVoidsSeen: ['0a'.repeat(32)] }], o)).out[0]).toMatchObject({ status: 'pending_signatures' });
  });
  it('a yes to another change opens nothing, also where the gateway would sign by itself', async () => {
    const other = await build({ legs: [{ chainId: 84532, kernel: KERNEL, ops: [{ kind: 'remove', addr: VERIFIER }], salt: `0x${'01'.repeat(32)}` }] });
    const intent = await build();
    const { out, asked } = await run([{ intent: other, release }, (b) => ({ intent, release, acceptedText: b.text_hash })], { provider: true });
    expect([out[1].error.code, asked]).toEqual(['KERNEL_TEXT_NOT_ACCEPTED', []]);
  });
  it('needs the release list, and refuses a verifier that is not on it, a payment, and an account without books of its own', async () => {
    const intent = await build();
    const code = async (args: object, o = {}) => { const r = await run([args as any], o); expect(r.asked).toEqual([]); return [r.out[0].error?.code, /verifier_not_released|own_authority/.exec(r.out[0].error?.message ?? '')?.[0]]; };
    expect(await code({ intent })).toEqual(['KERNEL_RELEASE_LIST_MISSING', undefined]);
    expect(await code({ intent, release: { ...release, chains: { 84532: { verifiers: [{ address: `0x${'ee'.repeat(20)}`, codeHash: `0x${'ef'.repeat(32)}`, name: 'another' }] } } } })).toEqual(['KERNEL_REVIEW_REFUSED', 'verifier_not_released']);
    expect(await code({ intent, release }, { authorities: [] })).toEqual(['KERNEL_REVIEW_REFUSED', 'own_authority']);
    expect((await code({ intent: await build({ principalOrControlUrl: `${ADI}/kernel`, legs: [{ chainId: 84532, kernel: KERNEL, calls: [{ target: VERIFIER, value: 1n }] }] }), release }))[0]).toBe('INVALID_ARGUMENT');
  });
  it('a window that is over is refused by the clock of this server, whatever the context says', async () => {
    const t = now();
    const intent = await build({ now: t - 7200, notBefore: t - 7200, notAfter: t - 60 });
    const { out, asked } = await run([{ intent, release, context: { now: t - 3600 } }]);
    expect([out[0].error.code, asked]).toEqual(['KERNEL_REVIEW_REFUSED', []]);
  });
  it('signing data for something else is said to be that, and is not to be signed', async () => {
    const intent = await build();
    const { out } = await run([{ intent, release }, (b) => ({ intent, release, acceptedText: b.text_hash })], { entries: (e) => [...e.slice(0, -1), 'ff'.repeat(40)] });
    expect(out[1]).toMatchObject({ state: 'opened', signing_check: { ok: false }, how: expect.stringMatching(/^DO NOT SIGN/) });
    expect(out[1].signing).toBeUndefined();
  });
});

describe('the partition of the account', () => {
  it('is read from Accumulate: a verifier for another one opens nothing, whatever the context says', async () => {
    const intent = await build();
    const { out: [r], asked } = await run([{ intent, release, context: { partition: 'BVN1' } }], { partition: 'BVN2' });
    expect([r.error?.code ?? r.code, JSON.stringify(r).includes('verifier_partition'), asked]).toEqual(['KERNEL_REVIEW_REFUSED', true, []]);
  });
  it('is read for a removal too: a half beside a pair for another partition does not stay', async () => {
    const row = (n: string, role: string, partition: string) => ({ address: `0x${n.repeat(20)}`, codeHash: `0x${n.repeat(32)}`, name: n, role, anchor: `0x${(partition === 'BVN1' ? 'e1' : 'e9').repeat(20)}`, partition });
    const verifiers = [row('a9', 'payments', 'BVN2'), row('c9', 'control', 'BVN2'), row('a1', 'payments', 'BVN1'), { address: VERIFIER, codeHash: CODE, name: 'V1' }];
    const intent = await build({ legs: [{ chainId: 84532, kernel: KERNEL, ops: [{ kind: 'remove', addr: VERIFIER }], salt: `0x${'01'.repeat(32)}` }] });
    const context = { partition: 'BVN2', currentVerifiers: { [`84532:${KERNEL.toLowerCase()}`]: verifiers.map((v) => v.address) } };
    const { out: [r], asked } = await run([{ intent, release: { ...release, chains: { 84532: { verifiers } } }, context }], { partition: 'BVN1' });
    expect([r.error?.code ?? r.code, JSON.stringify(r).includes('control_pair_incomplete'), asked]).toEqual(['KERNEL_REVIEW_REFUSED', true, []]);
  });
});
