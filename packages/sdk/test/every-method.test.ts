/**
 * Methods that no other test calls with success (found by running the suite with a note-taker on every method). A small server answers here, and only for
 * operations of the vendored OpenAPI document, so a method that asks for a path or a verb that the gateway does not have fails.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CertenClient } from '../src/index.js';

const spec = JSON.parse(readFileSync(new URL('../../../spec/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const operations = Object.entries(spec.paths).flatMap(([p, verbs]) => Object.keys(verbs).map((v) => ({ verb: v.toUpperCase(), name: p, path: new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\{[^}]+\}/g, '[^/]+')}$`) })));

type Seen = { operation: string; path: string; query: string; body: unknown; key: string | undefined };
let seen: Seen[] = [];
let answers: unknown[] = [];
let server: Server;
let certen: CertenClient;
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const found = operations.filter((o) => o.verb === req.method && o.path.test(url.pathname)).sort((a, b) => a.name.split('{').length - b.name.split('{').length)[0];
      res.setHeader('content-type', 'application/json');
      if (found === undefined) { res.statusCode = 404; res.end('{"error":"NOT_IN_THE_SPEC"}'); return; }
      seen.push({ operation: `${found.verb} ${found.name}`, path: url.pathname, query: url.search, body: raw === '' ? undefined : JSON.parse(raw), key: req.headers['x-api-key'] as string | undefined });
      res.end(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  certen = new CertenClient({ apiKey: 'ck_test_methods', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
afterAll(() => new Promise((r) => server.close(r)));

const ID = '11111111-2222-4333-8444-555555555555';
const answer = { the: 'answer', of: ['this', 'server'] };
const token = 'a'.repeat(43);
type Row = [name: string, call: (c: CertenClient) => Promise<unknown>, operation: string, path: string, query?: string, body?: unknown];
const rows: Row[] = [
  ['admin.rotateApiKey', (c) => c.admin.rotateApiKey(ID), 'POST /v1/admin/api-keys/{id}/rotate', `/v1/admin/api-keys/${ID}/rotate`],
  ['admin.scopes', (c) => c.admin.scopes(), 'GET /v1/scopes', '/v1/scopes'],
  ['device.start', (c) => c.device.start({ deviceName: 'a laptop' }), 'POST /v1/portal/device', '/v1/portal/device', '', { device_name: 'a laptop' }],
  ['device.poll', (c) => c.device.poll('code'), 'GET /v1/portal/device/{deviceCode}', '/v1/portal/device/code'],
  ['oauthClients.list', (c) => c.oauthClients.list(), 'GET /v1/oauth-clients', '/v1/oauth-clients'],
  ['oauthClients.create', (c) => c.oauthClients.create({ scopes: ['intent:read'], orgId: ID }), 'POST /v1/oauth-clients', '/v1/oauth-clients', '', { scopes: ['intent:read'], org_id: ID }],
  ['oauthClients.rotateSecret', (c) => c.oauthClients.rotateSecret(ID, { graceSeconds: 60 }), 'POST /v1/oauth-clients/{id}/rotate-secret', `/v1/oauth-clients/${ID}/rotate-secret`, '', { grace_seconds: 60 }],
  ['proof.custody', (c) => c.proof.custody(ID), 'GET /v1/proof/{id}/custody', `/v1/proof/${ID}/custody`],
  ['proof.shares', (c) => c.proof.shares(), 'GET /v1/proof/shares', '/v1/proof/shares'],
  ['proof.revokeShare', (c) => c.proof.revokeShare(ID), 'DELETE /v1/proof/shares/{id}', `/v1/proof/shares/${ID}`],
  ['proof.shared', (c) => c.proof.shared(token), 'GET /v1/proof/shared/{token}', `/v1/proof/shared/${token}`],
  ['registrationTokens.list', (c) => c.registrationTokens.list(), 'GET /v1/registration-tokens', '/v1/registration-tokens'],
  ['registrationTokens.revoke', (c) => c.registrationTokens.revoke(ID), 'DELETE /v1/registration-tokens/{id}', `/v1/registration-tokens/${ID}`],
  ['transparency.log', (c) => c.transparency.log(), 'GET /v1/transparency', '/v1/transparency'],
  ['transparency.heads', (c) => c.transparency.heads({ limit: 5 }), 'GET /v1/transparency/heads', '/v1/transparency/heads', '?limit=5&offset=0'],
  ['transparency.consistency', (c) => c.transparency.consistency(3, 9), 'GET /v1/transparency/consistency', '/v1/transparency/consistency', '?first=3&second=9'],
  ['transparency.priceBooks', (c) => c.transparency.priceBooks(), 'GET /v1/transparency/price-books', '/v1/transparency/price-books'],
  ['webhooks.update', (c) => c.webhooks.update(ID, { url: 'https://example.com/h', isActive: false }), 'PATCH /v1/webhooks/endpoints/{id}', `/v1/webhooks/endpoints/${ID}`, '', { url: 'https://example.com/h', is_active: false }],
  ['webhooks.verify', (c) => c.webhooks.verify(ID), 'POST /v1/webhooks/endpoints/{id}/verify', `/v1/webhooks/endpoints/${ID}/verify`],
];

describe('one call of each', () => {
  it.each(rows)('%s', async (_, call, operation, path, query = '', body = undefined) => {
    [seen, answers] = [[], [answer]];
    expect(await call(certen)).toEqual(answer);
    expect(seen.length).toBe(1);
    const got = seen[0]!;
    expect([got.operation.replace(/\{[^}]+\}/g, '{}'), got.path, got.query]).toEqual([operation.replace(/\{[^}]+\}/g, '{}'), path, query]);
    if (body !== undefined) expect(got.body).toEqual(body);
    expect(got.key).toBe('ck_test_methods');
  });
  it('billing.quoteById says how long the quote still holds', async () => {
    const quote = (expires_at?: string) => ({ ...answer, expires_at });
    [seen, answers] = [[], [quote(new Date(Date.now() + 90_000).toISOString()), quote()]];
    const got = await certen.billing.quoteById(ID);
    expect(got).toMatchObject(answer);
    expect(got.seconds_remaining).toBeGreaterThan(60);
    expect(got.seconds_remaining).toBeLessThanOrEqual(90);
    expect((await certen.billing.quoteById(ID)).seconds_remaining).toBeNull(); // no expiry sent is not zero
    expect(seen.map((s) => s.operation)).toEqual(['GET /v1/quote/{id}', 'GET /v1/quote/{id}']);
  });
  it('billing.receiptsAll goes on until the last page', async () => {
    const page = (id: string, more: boolean) => ({ receipts: [{ id }], pagination: { limit: 1, offset: 0, total: 2, has_more: more } });
    [seen, answers] = [[], [page('a', true), page('b', false)]];
    const got: unknown[] = [];
    for await (const r of certen.billing.receiptsAll(1)) got.push(r);
    expect([got, seen.map((s) => s.query)]).toEqual([[{ id: 'a' }, { id: 'b' }], ['?limit=1&offset=0', '?limit=1&offset=1']]);
  });
});
