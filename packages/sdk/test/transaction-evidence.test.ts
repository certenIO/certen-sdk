import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CertenClient } from '../src/index.js';

/** The three routes the vendored spec gained with the Midnight kernel (coverage.test.ts): a payment by its Accumulate transaction, and its evidence files. */
const ID = '11111111-1111-4111-8111-111111111111';
const FILE = Buffer.from([1, 2, 3, 255]);
const SHA = createHash('sha256').update(FILE).digest('hex');
const seen: string[] = [];
let server: http.Server | undefined;
afterEach(() => { server?.close(); server = undefined; seen.length = 0; });
async function client(answer: (path: string) => [number, string, Buffer | object]) {
  server = http.createServer((req, res) => {
    seen.push(req.url!);
    const [status, type, body] = answer(req.url!);
    res.writeHead(status, { 'content-type': type }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
  await new Promise<void>((r) => { server!.listen(0, '127.0.0.1', r); });
  return new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, maxRetries: 0 });
}

describe('kernel payments in the SDK', () => {
  it('finds one by its Accumulate transaction', async () => {
    const c = await client(() => [200, 'application/json', { intent_id: ID, execution_mode: 'kernel' }]);
    expect(await c.transaction.getByKernelTx(`0x${'ab'.repeat(32)}`)).toMatchObject({ intent_id: ID });
    expect(seen).toEqual([`/v1/kernel-intents/0x${'ab'.repeat(32)}`]);
  });
  it('lists the evidence files and gives each as the bytes with its hash, or refuses', async () => {
    const list = { intent_id: ID, legs: [{ leg_index: 0, chain_id: 6436001, entry: { sha256: SHA, url: `/v1/transaction/${ID}/evidence/${SHA}` }, release: { sha256: SHA, url: 'x' }, bundles: [] }] };
    let body = FILE;
    const c = await client((p) => (p.endsWith('/evidence') ? [200, 'application/json', list] : [200, 'application/octet-stream', body]));
    expect(await c.transaction.evidence(ID)).toEqual(list);
    const f = await c.transaction.evidenceFile(ID, SHA);
    expect([Buffer.from(f.data).equals(FILE), f.contentType]).toEqual([true, 'application/octet-stream']);
    expect(seen.slice(-1)).toEqual([`/v1/transaction/${ID}/evidence/${SHA}`]);
    body = Buffer.from('other');
    await expect(c.transaction.evidenceFile(ID, SHA)).rejects.toMatchObject({ code: 'EVIDENCE_HASH_MISMATCH' });
    await expect(c.transaction.evidenceFile(ID, 'nothex')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
  it('a refusal of a file keeps the gateway\'s code and message, and an older gateway is named as such (review M3-2 S-1)', async () => {
    const c = await client((p) => (p.startsWith('/v1/transaction/old')
      ? [404, 'application/json', { statusCode: 404, message: `Route GET:${p} not found` }]
      : [404, 'application/json', { error: 'This transaction has no such evidence', code: 'KERNEL_EVIDENCE_NOT_FOUND' }]));
    await expect(c.transaction.evidenceFile(ID, SHA)).rejects.toMatchObject({ code: 'KERNEL_EVIDENCE_NOT_FOUND', message: expect.stringContaining('no such evidence') });
    await expect(c.transaction.evidenceFile('old', SHA)).rejects.toMatchObject({ code: 'ENDPOINT_NOT_ON_GATEWAY' });
  });
});
