import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { CertenClient } from '@certen.io/sdk';
import { verifyZkevFile } from '@certen.io/sdk/verify';
import { afterEach, describe, expect, it } from 'vitest';
import { serve, type Stub } from './agent-world.js';
import { outputSchemaFor } from '../src/output-schemas.js';
import { ALL_TOOLS } from '../src/tools.js';

/** `certen_receipt` of a payment from a kernel account: real evidence of 7c69d584, leg 0 of 4 on Base Sepolia. */
const file = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const SHA = createHash('sha256').update(file).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const trustedBlocks = (['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'] as const).map((hash) => ({ chainId: '84532', hash }));
const schema = new Ajv2020({ strict: false, allErrors: true }).compile(outputSchemaFor('certen_receipt')!);
const stubs: Stub[] = [];
afterEach(async () => { for (const s of stubs.splice(0)) await s.close(); });

async function receipt(o: { evidence?: boolean; env?: Record<string, string>; args?: object } = {}) {
  const g = await serve((q, r) => {
    if (q.url!.endsWith(SHA)) return void r.end(file);
    if (q.url === `/v1/transaction/${ID}/evidence`) {
      if (o.evidence === false) return void r.writeHead(404).end(JSON.stringify({ error: 'x', code: 'KERNEL_EVIDENCE_NOT_FOUND' }));
      return void r.end(JSON.stringify({ intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] }));
    }
    if (q.url === '/v1/chains') return void r.end(JSON.stringify({ count: 0, chains: [] }));
    r.end(JSON.stringify({ intent_id: ID, identity_id: 'i1', execution_mode: 'kernel', status: 'completed', proof_id: null, accum_tx_hash: TX, created_at: '2026-12-01T00:00:00Z',
      destination: { chain_id: 84532, tx_hash: `0x${'33'.repeat(32)}`, settlement: 'success', source: 'outcome_service' }, legs: [{ leg_index: 0, chain_id: 84532, outcome: 'executed' }] }));
  });
  stubs.push(g);
  const answer = await ALL_TOOLS.find((t) => t.name === 'certen_receipt')!.run(new CertenClient({ apiKey: 'ck_live_test', baseUrl: g.url }), { intentId: ID, ...o.args }, { CERTEN_API_URL: g.url, ...o.env }) as any;
  expect(schema(JSON.parse(JSON.stringify(answer))), JSON.stringify(schema.errors)).toBe(true);
  return answer;
}

describe('certen_receipt of a kernel payment', () => {
  it('has the evidence per leg, and says whose word the recorded transaction is', async () => {
    const r = await receipt();
    expect([r.verdict, r.proof.verdict, r.proof.legs[0].verdict]).toEqual(['partial', 'partial', 'not_established']);
    expect(r.destination_note).toMatch(/outcome service; not verified by the gateway/);
    expect(r.destination_note).not.toContain('validators');
  });
  it('is bound to the transaction hash that the caller signed, and names the gap without one', async () => {
    const other = await receipt({ args: { transactionHash: 'ab'.repeat(32) } });
    expect([other.verdict, other.ids.accumulate_tx_hash, other.ids.accumulate_tx_source, other.proof.legs[0].target_tx]).toEqual(['failed', 'ab'.repeat(32), 'signed', null]);
    expect((await receipt({ args: { transactionHash: TX } })).ids.accumulate_tx_source).toBe('signed');
    await expect(receipt({ args: { transactionHash: 'abc' } })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    const t = ALL_TOOLS.find((x) => x.name === 'certen_receipt')!;
    expect(t.description).toMatch(/PAYMENT_NOT_TIED/);
    expect(t.description).toMatch(/transactionHash/);
  });
  it('is pending while the evidence is not there', async () => {
    const r = await receipt({ evidence: false });
    expect([r.verdict, r.proof.legs[0].verdict]).toEqual(['pending', 'pending']);
  });
  it('uses the operator\'s node of the leg\'s chain, and has the verdict, the transaction and the finality level then', async () => {
    const seen = (await verifyZkevFile(file, { trustedBlocks })).outcome!;
    const asked: string[] = [];
    const node = await serve((_q, r, body) => {
      const { method, params, id } = JSON.parse(body);
      asked.push(method);
      const hash = Number(params[0]) === Number(seen.block.number) || String(params[0]).toLowerCase() === seen.block.hash.toLowerCase() ? seen.block.hash : trustedBlocks.map((b) => b.hash).find((h) => h !== seen.block.hash);
      r.end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x14a34' : { hash, number: params[0] === 'finalized' ? '0x7fffffff' : params[0], receiptsRoot: `0x${'00'.repeat(32)}` } }));
    });
    stubs.push(node);
    const r = await receipt({ env: { CERTEN_RPC_URL_BASE_SEPOLIA: node.url } });
    expect(asked.length, JSON.stringify(r.gaps)).toBeGreaterThan(0);
    expect(r.proof.legs[0], JSON.stringify([r.gaps, seen.block, asked])).toMatchObject({ verdict: 'verified', outcome: 'executed', target_tx: seen.transaction, finality_level: 1 });
    // The evidence is good, and whose order it is nobody here has said.
    expect([r.proof.tied_by, r.gaps.map((g: { code: string }) => g.code)]).toEqual([null, expect.arrayContaining(['PAYMENT_NOT_TIED'])]);
    // Another payer than the one that the caller names.
    const transfer = { chain: 'base-sepolia', to: `0x${'22'.repeat(20)}`, amount: '1', from: `0x${'99'.repeat(20)}` };
    const paid = await receipt({ env: { CERTEN_RPC_URL_BASE_SEPOLIA: node.url }, args: { transfer } });
    expect([paid.verdict, paid.request.from]).toEqual(['failed', transfer.from]);
  });
});
