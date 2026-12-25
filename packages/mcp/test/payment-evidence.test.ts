import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startWorld, type AgentWorld } from './agent-world.js';
import { serve } from './agent-world.js';
import { ALL_TOOLS } from '../src/tools.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { CertenClient } from '@certen.io/sdk';
import { verifyZkevFile } from '@certen.io/sdk/verify';
import { ACCOUNT, answerOf, correct, notRun, result, saysOf } from '../../verify/test/helpers/entries.js';

/** `certen_payment_evidence_verify`: real evidence of payment 7c69d584, whose blocks this server does not ask anybody about. */
const core = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const SHA = createHash('sha256').update(core).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const trustedBlocks = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'].map((hash) => ({ chainId: '84532', hash }));
const tool = ALL_TOOLS.find((t) => t.name === 'certen_payment_evidence_verify')!;
/** Every answer below is held to the schema that the tool publishes: a client refuses one that does not fit. */
const schema = new Ajv2020({ strict: false, allErrors: true }).compile(outputSchemaFor('certen_payment_evidence_verify')!);
const fits = (answer: unknown) => { expect(schema(JSON.parse(JSON.stringify(answer))), JSON.stringify(schema.errors)).toBe(true); return answer; };
const stubs: { close(): Promise<void> }[] = [];
const worlds: AgentWorld[] = [];
afterEach(async () => { for (const s of [...stubs.splice(0), ...worlds.splice(0)]) await s.close(); });

const asked: string[] = [];
async function gateway(mode = 'kernel', legs: object[] = [{}]) {
  const evidence = { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] };
  const s = await serve((q, r) => {
    r.setHeader('content-type', 'application/json');
    asked.push(q.url!);
    if (q.url!.endsWith(`/${SHA}`)) return void r.end(core);
    if (q.url === `/v1/transaction/${ID}/evidence`) return void r.end(JSON.stringify(evidence));
    if (q.url === '/v1/proof/shared/cps_t') return void r.end(JSON.stringify({ proof_id: null, shared: true, expires_at: '', view_count: 1, evidence }));
    r.end(JSON.stringify({ intent_id: ID, execution_mode: mode, accum_tx_hash: TX, legs }));
  });
  stubs.push(s);
  return { url: s.url, client: new CertenClient({ apiKey: 'ck_live_test', baseUrl: s.url }) };
}
const call = (g: { url: string; client: CertenClient }, args: Record<string, unknown>) => tool.run(g.client, args, { CERTEN_API_URL: g.url }).then(fits) as Promise<any>;

describe('certen_payment_evidence_verify', () => {
  it('reports no outcome until the blocks are vouched for, and the outcome then', async () => {
    const g = await gateway();
    expect(await call(g, { target: ID })).toMatchObject({ overall: 'partial', legs: [{ state: 'not_established', outcome: null }] });
    for (const target of [ID, TX, 'cps_t', `${g.url}/v1/proof/shared/cps_t`]) expect(await call(g, { target, trustedBlocks }), target).toMatchObject({ overall: 'partial', leg_count: 4, tx_hash: TX, legs: [{ state: 'verified', outcome: 'executed', finality_level: 1 }] });
  });
  it('refuses the evidence of another payment than the hash asked about, whatever the gateway maps it to', async () => {
    expect(await call(await gateway(), { target: 'ab'.repeat(32), trustedBlocks })).toMatchObject({ overall: 'failed', tx_hash: 'ab'.repeat(32), legs: [{ state: 'failed', outcome: null }] });
  });
  it('has a place for who approved, through delegates too, and takes nothing else there', async () => {
    const r = await call(await gateway(), { target: TX, trustedBlocks });
    expect(r.legs[0].approvers).toBeNull();
    const key = { key: '0x11', type: 'ed25519' };
    const page = (signers: object[], more: object = {}) => ({ page: 'acc://b.acme/book/1', version: 1, threshold: 1, signers, ...more });
    const by = (approvers: unknown) => ({ ...r, legs: [{ ...r.legs[0], approvers }] });
    const deep = page([{ delegate: 'acc://b.acme/book', ...page([{ delegate: 'acc://c.acme/book', ...page([key]) }]) }, key], { authority: 'acc://a.acme/book' });
    fits(by({ authorities: [deep] }));
    for (const bad of ['not_shown', {}, { authorities: [page([key])] }, { authorities: [{ ...deep, signers: [{ key: '0x11' }] }] }, { authorities: [{ ...deep, more: 1 }] }]) expect(schema(by(bad)), JSON.stringify(bad)).toBe(false);
  });
  it('says what the gateway says of a correction', async () => {
    const was = { outcome: 'executed', reason: null, execute_tx: '0xee', block_number: 5, block_hash: '0x04' };
    const g = await gateway('kernel', [{ leg_index: 0, chain_id: 84532, outcome: 'not_executed', reason: 'window_passed', execute_tx: null, block_number: 6, block_hash: '0x05', corrections: [{ number: 1, was, ruled: true }] }]);
    const r = await call(g, { target: TX, trustedBlocks });
    expect(r.legs[0]).toMatchObject({ state: 'not_established', outcome: null, gateway_correction: { count: 1, ruled: true, first: was }, reason: expect.stringMatching(/^gateway_says_corrected/) });
    expect(r.notes.some((n: string) => /was corrected once, the last time by a person/.test(n))).toBe(true);
  });
  it('answers for storage slots, from the gateway\'s file and from a downloaded one, within the schema', async () => {
    const g = await gateway();
    const slot = { account: `0x${'1a'.repeat(20)}`, slot: `0x${'00'.repeat(32)}`, value: `0x${'00'.repeat(32)}` };
    const file = fileURLToPath(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
    for (const more of [{}, { file }]) {
      expect((await call(g, { target: TX, trustedBlocks, expectedState: [slot], ...more })).legs[0]).toMatchObject({ state: 'verified', expected_state: [{ ...slot, result: 'not_shown', why: 'not_given' }] });
      expect((await call(g, { target: TX, expectedState: [slot], ...more })).legs[0]).toMatchObject({ state: 'not_established', expected_state: [{ ...slot, result: 'not_shown', why: 'not_verified' }] });
      expect((await call(g, { target: TX, trustedBlocks, ...more })).legs[0]).not.toHaveProperty('expected_state');
    }
    await expect(call(g, { target: TX, file, expectedState: [{ ...slot, chainId: '84532' }] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(call(g, { target: TX, expectedState: [{ ...slot, slot: '0x1' }] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
  it('the worker\'s file with a slot: met, and not met with what it held', async () => {
    const raw = gunzipSync(readFileSync(new URL('../../verify/test/fixtures/worker/executed-cfdc0555-slots.json.gz', import.meta.url)));
    const doc = JSON.parse(raw.toString());
    const file = join(mkdtempSync(join(tmpdir(), 'certen-slots-')), 'evidence.json');
    writeFileSync(file, raw);
    const vouched = ['0xbd0799211bb1a888abae2c7249d77f107be54eb4b532da532da5feaf7005e256', '0x4e1fab2b496b9c437b67c904f58e070a26c8507abb216cd34f16489d610bc91c'].map((hash) => ({ chainId: '84532', hash }));
    const { address: account, slots: [, mark] } = doc.additions[0].accounts[1];
    const word = (n: number) => `0x${String(n).padStart(64, '0')}`;
    const r = await call(await gateway(), { target: doc.core.leg.txHash, file, trustedBlocks: vouched, expectedState: [{ account, slot: mark, value: word(1) }, { account, slot: mark, value: word(2) }] });
    expect(r.legs[0]).toMatchObject({ state: 'verified', expected_state: [{ result: 'met' }, { result: 'not_met', found: word(1) }] });
  });
  it('reads the intent once', async () => {
    const g = await gateway();
    for (const [target, first] of [[ID, `/v1/transaction/${ID}`], [TX, `/v1/kernel-intents/${TX}`]]) {
      asked.length = 0;
      await call(g, { target });
      expect(asked).toEqual([first, `/v1/transaction/${ID}/evidence`, `/v1/transaction/${ID}/evidence/${SHA}`]);
    }
  });
  it('says whether the outcome was corrected later, by the results account that the person names and the node of the operator', async () => {
    const v = await verifyZkevFile(core, { trustedBlocks: trustedBlocks as never });
    const first = result(v.actionKey, saysOf(v));
    let entries = [first];
    const node = await serve((_q, r, body) => void r.end(JSON.stringify(answerOf(entries)(body))));
    stubs.push(node);
    const g = await gateway();
    const ask = (args: object) => tool.run(g.client, { target: TX, trustedBlocks, ...args }, { CERTEN_API_URL: g.url, CERTEN_ACCUMULATE_RPC: node.url }).then(fits) as Promise<any>;
    const path = fileURLToPath(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
    expect((await ask({})).legs[0]).toMatchObject({ state: 'verified', standing: { state: 'not_known' } });
    expect((await ask({ resultsAccount: ACCOUNT })).legs[0]).toMatchObject({ state: 'verified', standing: { state: 'holds', corrections: 0 } });
    entries = [];
    for (const more of [{}, { file: path }]) expect(await ask({ resultsAccount: ACCOUNT, ...more })).toMatchObject({ overall: 'partial', legs: [{ state: 'not_established', outcome: null, reason: expect.stringMatching(/^no_entry/) }] });
    entries = [first, correct(first, notRun(saysOf(v)))];
    for (const more of [{}, { file: path }]) expect(await ask({ resultsAccount: ACCOUNT, ...more })).toMatchObject({ overall: 'failed', legs: [{ state: 'failed', outcome: null, reason: expect.stringMatching(/^outcome_corrected/), standing: { state: 'corrected', now: { status: 'not_executed' } } }] });
  });
  it('refuses a link to another host, a block that is none, and what is no such payment', async () => {
    const g = await gateway('signer');
    await expect(call(g, { target: 'https://elsewhere.example/v1/proof/shared/cps_t' })).rejects.toMatchObject({ code: 'SHARE_ORIGIN_NOT_ALLOWED' });
    await expect(call(g, { target: 'cps_t', trustedBlocks: [{ chainId: '84532', hash: '0x1' }] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(call(g, { target: ID })).rejects.toMatchObject({ code: 'NOT_A_KERNEL_PAYMENT' });
  });
  it('is named by certen_proof_verify for a link to such evidence, and is served with its output schema', async () => {
    const g = await gateway();
    const old = ALL_TOOLS.find((t) => t.name === 'certen_proof_verify')!;
    await expect(old.run(g.client, { target: 'cps_t' }, { CERTEN_API_URL: g.url })).rejects.toMatchObject({ code: 'KERNEL_EVIDENCE_ELSEWHERE', message: expect.stringContaining('certen_payment_evidence_verify') });
    const w = await startWorld();
    worlds.push(w);
    expect((await w.call('certen_payment_evidence_verify', { target: 'x' })).body.error.code).toBe('NOT_A_KERNEL_PAYMENT');
  });

  describe('with a downloaded file', () => {
    const path = fileURLToPath(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
    /** A gateway that must not be asked. */
    const nobody = { url: 'http://127.0.0.1:1', client: new Proxy({}, { get: () => { throw new Error('the gateway was asked'); } }) as CertenClient };
    it('checks it here, for the payment asked about only', async () => {
      expect(await call(nobody, { target: TX, file: path, trustedBlocks })).toMatchObject({ overall: 'partial', leg_count: 4, tx_hash: TX, legs: [{ outcome: 'executed', state: 'verified' }] });
      expect(await call(nobody, { target: TX, file: path })).toMatchObject({ overall: 'partial', legs: [{ outcome: null }] });
      const other = await call(nobody, { target: 'ab'.repeat(32), file: path, trustedBlocks });
      expect(other).toMatchObject({ overall: 'failed', legs: [{ outcome: null, state: 'failed', reason: expect.stringContaining('other_payment') }] });
      expect(other.legs[0].target_tx).toBeNull();
    });
    it('needs the payment, a file of this machine, and a file of this kind', async () => {
      const not = (args: object, code: string) => expect(call(nobody, { target: TX, file: path, ...args }), JSON.stringify(args)).rejects.toMatchObject({ code });
      await not({ target: ID }, 'INVALID_ARGUMENT');
      await not({ midnightRelease: 'ab'.repeat(32) }, 'INVALID_ARGUMENT');
      for (const file of ['//host/share/x.json', String.raw`\\host\share\x.json`, 'https://host.example/x.json', 'file:///x.json']) await expect(call(nobody, { target: TX, file })).rejects.toMatchObject({ code: 'EVIDENCE_FILE_UNREADABLE', message: expect.stringContaining('machine of this server') });
      await not({ file: `${path}.nothing` }, 'EVIDENCE_FILE_UNREADABLE');
      await not({ file: fileURLToPath(new URL('../package.json', import.meta.url)) }, 'EVIDENCE_FILE_UNKNOWN');
    });
    it('is served with its output schema', async () => {
      const w = await startWorld();
      worlds.push(w);
      const r = await w.call('certen_payment_evidence_verify', { target: TX, file: path, trustedBlocks });
      expect(r.structured).toMatchObject({ overall: 'partial', legs: [{ state: 'verified' }] });
      fits(r.structured);
    });
  });
});
