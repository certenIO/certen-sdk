import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** `certen proof verify`, `share` and `open` of a payment from a kernel account, whose evidence is files and no proof bundle. Real evidence of 7c69d584. */
const CLI = join(import.meta.dirname, '..', 'dist', 'index.js');
const core = readFileSync(join(import.meta.dirname, '..', '..', 'verify', 'test', 'fixtures', 'zk', 'bases', 'executed-7c69d584.json'));
const SHA = createHash('sha256').update(core).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const BLOCKS = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'];
const trust = BLOCKS.flatMap((b) => ['--trusted-block', `84532:${b}`]);

const open: http.Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });
async function gateway(there = true) {
  const asked: string[] = [];
  const evidence = { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] };
  const intent = { intent_id: ID, execution_mode: 'kernel', status: 'completed', accum_tx_hash: TX, legs: [{ leg_index: 0 }] };
  const s = http.createServer((q, r) => {
    asked.push(`${q.method} ${q.url} ${q.headers['x-api-key'] || q.headers.authorization ? 'key' : 'none'}`);
    const send = (status: number, body: unknown) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (q.url === `/v1/transaction/${ID}` || q.url === `/v1/kernel-intents/${TX}`) return send(200, intent);
    if (q.url === `/v1/transaction/${ID}/evidence`) return there ? send(200, evidence) : send(404, { error: 'none', code: 'KERNEL_EVIDENCE_NOT_FOUND' });
    if (q.url === `/v1/transaction/${ID}/evidence/share`) return send(201, { share: { id: 's1', intent_id: ID }, url: 'https://g.example/v1/proof/shared/cps_t', warning: '' });
    if (q.url === '/v1/proof/shared/cps_t') return send(200, { proof_id: null, execution_mode: 'kernel', shared: true, expires_at: '2027-01-01T00:00:00Z', view_count: 1, evidence });
    if (q.url!.endsWith(`/${SHA}`)) return send(200, core);
    return send(404, { error: 'none', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  open.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked };
}
function certen(args: string[], url = 'http://127.0.0.1:1', key: string | undefined = 'ck_live_test') {
  const home = mkdtempSync(join(tmpdir(), 'certen-pay-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CERTEN_API_URL: url, CERTEN_API_KEY: key ?? '' };
  return new Promise<{ code: number; out: string; data: any; home: string }>((ok) => {
    execFile(process.execPath, [CLI, ...args], { env, cwd: home, encoding: 'utf8' }, (e, stdout, stderr) => {
      let data; try { data = JSON.parse(stdout.trim()).data; } catch { /* text */ }
      ok({ code: e ? Number(e.code) : 0, out: stdout + stderr, data, home });
    });
  });
}

describe('proof verify of a payment from a kernel account', () => {
  it('checks the evidence here, by intent id and by transaction, and exits 0 only when every leg holds', async () => {
    const g = await gateway();
    const full = await certen(['proof', 'verify', ID, ...trust, '--json'], g.url);
    expect([full.code, full.data.overall, full.data.legs[0].outcome]).toEqual([0, 'verified', 'executed']);
    const text = await certen(['proof', 'verify', TX, ...trust], g.url);
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/Verdict: VERIFIED[\s\S]*leg 0 on chain 84532 {2}verified {5}it ran, in 0xac7f9e1e/);
    expect([full.data.legs[0].finality_level, /Finality level proven here: 1, the evidence does not prove its blocks final/.test(text.out)]).toEqual([1, true]);
    const bare = await certen(['proof', 'verify', ID], g.url);
    expect(bare.code).toBe(4);
    expect(bare.out).toMatch(/PARTIAL[\s\S]*NOT CHECKED {2}what happened is not established/);
    expect(bare.out).not.toMatch(/Finality level/);
  });

  it('exits 5 while there is no evidence, and 2 for a block that is none', async () => {
    const none = await certen(['proof', 'verify', ID], (await gateway(false)).url);
    expect([none.code, /NO EVIDENCE/.test(none.out)]).toEqual([5, true]);
    expect((await certen(['proof', 'verify', ID, '--trusted-block', '84532:0xabc'], (await gateway()).url)).code).toBe(2);
  });

  it('checks what is behind a link without a key', async () => {
    const g = await gateway();
    const r = await certen(['proof', 'verify', `${g.url}/v1/proof/shared/cps_t`, ...trust, '--json'], undefined, undefined);
    expect([r.code, r.data.overall, r.data.tx_hash]).toEqual([0, 'verified', TX]);
    expect(g.asked).toEqual(['GET /v1/proof/shared/cps_t none', `GET /v1/proof/shared/cps_t/${SHA} none`]);
  });
});

describe('sharing the evidence of a payment from a kernel account', () => {
  it('makes the link by the intent id, and never asks for a proof', async () => {
    const g = await gateway();
    const r = await certen(['proof', 'share', ID, '--json'], g.url);
    expect([r.code, r.data.url, r.data.id]).toEqual([0, 'https://g.example/v1/proof/shared/cps_t', 's1']);
    expect(g.asked.some((a) => a.includes('/v1/proof/'))).toBe(false);
  });

  it('writes the files of a link into a new folder, and never into one that is there', async () => {
    const link = `${(await gateway()).url}/v1/proof/shared/cps_t`;
    const r = await certen(['proof', 'open', link, '--out', 'ev', '--json'], undefined, undefined);
    expect(r.code).toBe(0);
    expect(readFileSync(join(r.home, 'ev', `${SHA}.json`)).equals(core)).toBe(true);
    const again = await certen(['proof', 'open', link, '--out', '.', '--json'], undefined, undefined);
    expect(again.code).not.toBe(0);
    expect(existsSync(join(again.home, `${SHA}.json`))).toBe(false);
  });
});
