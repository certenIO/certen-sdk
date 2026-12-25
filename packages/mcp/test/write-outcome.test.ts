import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CertenClient } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';

/** An agent does what the text says: after a write that may have been done it must read "ask first", never "retryable". */
const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

const ID = '11111111-1111-4111-8111-111111111111';
async function call(name: string, args: object, status: number, body: object): Promise<{ sent: number; answer: any }> {
  let sent = 0;
  const server = http.createServer((_q, res) => { sent += 1; res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const handlers = createHandlers({
    env: { CERTEN_API_KEY: 'ck_test', CERTEN_API_URL: baseUrl, CERTEN_MCP_ALLOW_WRITES: '1' } as NodeJS.ProcessEnv,
    client: new CertenClient({ apiKey: 'ck_test', baseUrl, baseBackoffMs: 1, maxBackoffMs: 2 }),
  });
  const r: any = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
  } }, handlers);
  return { sent, answer: JSON.parse(r.result.content[0].text) };
}

describe('a write of which nobody knows what became', () => {
  const sign = ['certen_transaction_submit_signature', { intentId: ID, signature: 'ab'.repeat(64), publicKey: 'cd'.repeat(32), confirm: true }] as const;
  const topUp = ['certen_credits_topup', { identity_id: ID, credits: 3, confirm: true }] as const;
  it.each([
    [...sign, 504, { error: 'x', code: 'WRITE_NOT_SEEN' }],
    [...sign, 409, { error: 'x', code: 'PREPARED_REQUEST_GONE' }],
    [...sign, 502, {}],
    [...sign, 502, { error: 'x', code: 'BAD_GATEWAY' }],
    [...sign, 500, { error: 'x', code: 'INTERNAL_ERROR' }],
    [...topUp, 502, { error: 'x', code: 'BAD_GATEWAY' }],
    [...topUp, 504, { error: 'x', code: 'WRITE_NOT_SEEN' }],
    [...topUp, 503, { error: 'x', code: 'NEW_AND_UNKNOWN' }],
  ] as const)('%s %o: %i %o', async (name, args, status, body) => {
    const { sent, answer } = await call(name, args, status, body);
    // What the gateway itself calls repeatable is sent again with the same key or the same signature; it is never called retryable after that.
    if (!('code' in body && ['BAD_GATEWAY', 'INTERNAL_ERROR'].includes(body.code))) expect(sent).toBe(1);
    expect(answer.error.sent).toMatchObject([{ id: ID }]);
    expect(answer.error.retryable).toBe(false);
    const notSeen = 'code' in body && body.code === 'WRITE_NOT_SEEN';
    expect(answer.error.guidance).toMatch(notSeen ? /^Sign the same request again, by the same id.*Never create a new request/ : 'code' in body && body.code === 'PREPARED_REQUEST_GONE' ? /First read the transaction by its hash/ : /ask for its status first|first read the state/i);
    expect(answer.note).toMatch(notSeen ? /^Do NOT create a new request.*SAME request may be signed again/ : /^Do NOT call this again/);
  });
});

describe('two calls beside each other', () => {
  it('one has made an identity and cannot read it again: its id and "ask first"; the other only reads, and stays an ordinary failure', async () => {
    let made: (() => void) | undefined;
    const wasMade = new Promise<void>((r) => { made = r; });
    const server = http.createServer((q, res) => {
      const say = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (q.method === 'POST') { say(201, { id: ID, status: 'provisioning' }); made!(); return; }
      // Neither read is answered before the identity is there.
      void wasMade.then(() => setTimeout(() => say(502, { error: 'x', code: 'BAD_GATEWAY' }), 20));
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const handlers = createHandlers({ env: { CERTEN_API_KEY: 'ck_test', CERTEN_MCP_ALLOW_WRITES: '1' } as NodeJS.ProcessEnv, client: new CertenClient({ apiKey: 'ck_test', baseUrl, maxRetries: 0 }) });
    const run = async (name: string, args: object) => {
      const r: any = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } }, handlers);
      return JSON.parse(r.result.content[0].text);
    };
    const [read, create] = await Promise.all([
      run('certen_transaction_get', { intentId: ID }),
      run('certen_identity_create', { name: 'x', publicKeyHash: 'ab'.repeat(32), timeoutMs: 50, confirm: true }),
    ]);
    expect(create.error).toMatchObject({ code: 'BAD_GATEWAY', retryable: false, sent: [{ kind: 'identity', id: ID }] });
    expect(create.error.guidance).toContain(`identity ${ID}`);
    expect(create.note).toMatch(/^Do NOT call this again/);
    expect(read.error).toMatchObject({ code: 'BAD_GATEWAY', retryable: true });
    expect(read.error).not.toHaveProperty('sent');
  });
});
