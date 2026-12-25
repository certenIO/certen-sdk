import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { certen, envelope, newHome } from './helpers/run-cli.js';

/** `certen receipt` of a payment from a kernel account: the built CLI, real evidence of 7c69d584 (leg 0 of 4 on Base Sepolia). */
const file = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const SHA = createHash('sha256').update(file).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function gateway(o: { status?: string; evidence?: boolean; closed?: boolean } = {}) {
  let reads = 0;
  const shared: string[] = [];
  const s = http.createServer((q, r) => {
    const path = q.url!.split('?')[0]!;
    const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    if (path.endsWith(SHA)) return send(200, file);
    if (path === `/v1/transaction/${ID}/evidence/share`) { shared.push(path); return send(201, { share: { id: 's1', token: 'cps_t', expires_at: '2027-01-01T00:00:00Z' }, url: 'https://gw.example/v1/proof/shared/cps_t' }); }
    if (path === `/v1/transaction/${ID}/evidence`) return o.evidence === false ? send(404, { error: 'x', code: 'KERNEL_EVIDENCE_NOT_FOUND' }) : send(200, { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] });
    if (path === `/v1/transaction/${ID}`) {
      return send(200, { intent_id: ID, identity_id: 'i1', execution_mode: 'kernel', status: o.status ?? 'completed', ...(o.closed ? { completed_at: ++reads > 2 ? '2026-12-20T10:00:00Z' : null, evidence_url: null } : {}), proof_id: null, accum_tx_hash: TX, created_at: '2026-12-01T00:00:00Z',
        destination: { chain_id: 84532, tx_hash: `0x${'33'.repeat(32)}`, settlement: 'success', source: 'outcome_service' }, legs: [{ leg_index: 0, chain_id: 84532, outcome: 'executed', execute_tx: `0x${'33'.repeat(32)}` }] });
    }
    return send(404, { error: 'x', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  const apiUrl = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const home = newHome();
  return { shared, run: (args: string[]) => certen(args, { home, apiUrl, env: { CERTEN_API_KEY: 'ck_test_fictional' } }) };
}

describe('certen receipt of a kernel payment', () => {
  it('shows each leg with what is not established about it, and whose word the recorded transaction is', async () => {
    const g = await gateway();
    const r = await g.run(['receipt', ID, '--explain']);
    expect(r.code, r.stderr).toBe(4);
    expect(r.stdout).toMatch(/leg 0 on base-sepolia: NOT ESTABLISHED, block_authentication[^\n]*the gateway names 0x3333[0-9a-f]+, not checked/);
    expect(r.stdout).toContain("as recorded by CERTEN's outcome service; not verified");
    expect(r.stdout).not.toMatch(/validators|NO EVIDENCE/);
    expect(r.stdout).toContain(`Next: certen receipt ${ID} --rpc`);
  });
  it('says pending, exit 4, while the evidence is not there', async () => {
    const g = await gateway({ status: 'executed', evidence: false });
    const r = await g.run(['--json', 'receipt', ID]);
    expect([r.code, envelope(r).data!.receipt.verdict, envelope(r).data!.receipt.proof.legs[0].verdict]).toEqual([4, 'pending', 'pending']);
    const share = await g.run(['--json', 'receipt', ID, '--share']);
    expect([share.code, envelope(share).error!.code, g.shared]).toEqual([1, 'NOTHING_TO_SHARE', []]);
  });
  it('watch ends when the gateway has closed it at executed, and exits 5 where no evidence came', async () => {
    const g = await gateway({ status: 'executed', evidence: false, closed: true });
    const r = await g.run(['watch', ID, '--poll-interval', '0.05', '--timeout', '30s']);
    expect(r.code, r.stderr).toBe(5);
    expect(`${r.stdout}${r.stderr}`).toContain('The gateway has closed it: no record on Accumulate will come. Its evidence is not there yet.');
  });
  it('--share makes the link to the evidence, by the intent', async () => {
    const g = await gateway();
    const r = await g.run(['--json', 'receipt', ID, '--share']);
    expect(envelope(r).data!.share, r.stdout).toEqual({ url: 'https://gw.example/v1/proof/shared/cps_t', expires_at: '2027-01-01T00:00:00Z' });
    expect(g.shared).toHaveLength(1);
  });
});
