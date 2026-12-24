import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { startWorld, type AgentWorld } from './agent-world.js';
import { serve } from './agent-world.js';
import { ALL_TOOLS } from '../src/tools.js';
import { CertenClient } from '@certen.io/sdk';

/** `certen_payment_evidence_verify`: real evidence of payment 7c69d584, whose blocks this server does not ask anybody about. */
const core = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const SHA = createHash('sha256').update(core).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const trustedBlocks = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'].map((hash) => ({ chainId: '84532', hash }));
const tool = ALL_TOOLS.find((t) => t.name === 'certen_payment_evidence_verify')!;
const stubs: { close(): Promise<void> }[] = [];
const worlds: AgentWorld[] = [];
afterEach(async () => { for (const s of [...stubs.splice(0), ...worlds.splice(0)]) await s.close(); });

async function gateway(mode = 'kernel') {
  const evidence = { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] };
  const s = await serve((q, r) => {
    r.setHeader('content-type', 'application/json');
    if (q.url!.endsWith(`/${SHA}`)) return void r.end(core);
    if (q.url === `/v1/transaction/${ID}/evidence`) return void r.end(JSON.stringify(evidence));
    if (q.url === '/v1/proof/shared/cps_t') return void r.end(JSON.stringify({ proof_id: null, shared: true, expires_at: '', view_count: 1, evidence }));
    r.end(JSON.stringify({ intent_id: ID, execution_mode: mode, accum_tx_hash: TX, legs: [{}] }));
  });
  stubs.push(s);
  return { url: s.url, client: new CertenClient({ apiKey: 'ck_live_test', baseUrl: s.url }) };
}
const call = (g: { url: string; client: CertenClient }, args: Record<string, unknown>) => tool.run(g.client, args, { CERTEN_API_URL: g.url }) as Promise<any>;

describe('certen_payment_evidence_verify', () => {
  it('reports no outcome until the blocks are vouched for, and the outcome then', async () => {
    const g = await gateway();
    expect(await call(g, { target: ID })).toMatchObject({ overall: 'partial', legs: [{ state: 'not_established', outcome: null }] });
    for (const target of [ID, TX, 'cps_t', `${g.url}/v1/proof/shared/cps_t`]) expect(await call(g, { target, trustedBlocks }), target).toMatchObject({ overall: 'verified', tx_hash: TX, legs: [{ outcome: 'executed' }] });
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
});
