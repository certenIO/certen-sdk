import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { CertenClient } from '../src/index.js';
import { CertenError } from '../src/errors.js';

/**
 * A request written to a pooled keep-alive connection that the gateway had already closed for idleness (EWA-F97).
 *
 * The client keeps a connection after a response so the next request can reuse it. A gateway (or the proxy in front of it) closes a connection
 * it has held idle past its own timeout. When the client's event loop is busy for longer than that (a proof checked here, a loaded machine), the
 * close is not seen until after the next request has been written to the dead socket, and the gateway answers it with a reset. The request
 * may never have reached the gateway's application, but a reset on a reused socket does not PROVE that (EWA-F126: a gateway that read a
 * drip and then dropped the connection looks the same). So only an idempotent method is resent once on a new connection whatever `maxRetries`
 * says, exactly as Node documents for `request.reusedSocket`. A write carrying an Idempotency-Key is repeated only inside the caller's own
 * `maxRetries`, with the same key; a write without one is never repeated.
 *
 * The race is made deterministic here: the server closes connections idle for 100 ms, tells the client it may keep them for a minute, and the
 * test blocks the event loop for 300 ms between two requests.
 */

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections?.(); s.close(); }
});

async function idleClosingServer(): Promise<{ baseUrl: string; seen: string[]; keys: (string | undefined)[]; connections: () => number }> {
  const seen: string[] = [];
  const keys: (string | undefined)[] = [];
  let connections = 0;
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    keys.push(req.headers['idempotency-key'] as string | undefined);
    res.setHeader('connection', 'keep-alive');
    res.setHeader('keep-alive', 'timeout=60');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true }));
  });
  server.on('connection', (_s: Socket) => { connections++; });
  server.keepAliveTimeout = 100;
  server.keepAliveTimeoutBuffer = 0;
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, keys, connections: () => connections };
}

/** Keep the event loop busy, as checking a proof does. */
function busy(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* the loop sees nothing meanwhile */ }
}

describe('a request on a pooled connection the gateway closed for idleness', () => {
  it('a GET is resent once on a new connection, even with maxRetries 0', async () => {
    const s = await idleClosingServer();
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 0 });
    await c.chains.list();
    busy(300);
    await expect(c.chains.list()).resolves.toEqual({ ok: true });
    // The gateway's application saw each GET once: the reset request never reached it.
    expect(s.seen).toEqual(['GET /v1/chains', 'GET /v1/chains']);
    expect(s.connections()).toBe(2);
  });

  it('a POST without an Idempotency-Key is not resent: the reset surfaces as NETWORK_ERROR', async () => {
    const s = await idleClosingServer();
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 0, autoIdempotencyKey: false });
    await c.chains.list();
    busy(300);
    const err = await c.identity.create({ adi_name: 'x' } as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CertenError);
    expect((err as CertenError).code).toBe('NETWORK_ERROR');
    expect(s.seen).toEqual(['GET /v1/chains']);
  });

  it('a POST carrying an Idempotency-Key is NOT resent beyond maxRetries 0: one attempt, and the reset surfaces as a NETWORK_ERROR whose outcome is unknown', async () => {
    const s = await idleClosingServer();
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 0 });
    await c.chains.list();
    busy(300);
    const err = await c.identity.create({ adi_name: 'x' } as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CertenError);
    expect((err as CertenError).code).toBe('NETWORK_ERROR');
    expect(err).toMatchObject({ isRetryable: false, outcomeUnknown: true });
    expect(s.seen).toEqual(['GET /v1/chains']);
  });

  it('a POST carrying an Idempotency-Key is repeated inside maxRetries 1, with the SAME key', async () => {
    const s = await idleClosingServer();
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 1, baseBackoffMs: 1 });
    await c.chains.list();
    busy(300);
    await expect(c.identity.create({ adi_name: 'x' } as never)).resolves.toBeDefined();
    expect(s.seen).toEqual(['GET /v1/chains', 'POST /v1/identity']);
    expect(typeof s.keys[1]).toBe('string');
    expect((s.keys[1] ?? '').length).toBeGreaterThan(0);
  });
});

/** A gateway that answers every request with one status (EWA-F126). */
async function failingServer(status: number, code?: string): Promise<{ baseUrl: string; seen: string[]; keys: (string | undefined)[] }> {
  const seen: string[] = [];
  const keys: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    keys.push(req.headers['idempotency-key'] as string | undefined);
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'refused for the test', ...(code ? { code } : {}) }));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, keys };
}

describe('the counted retry never repeats a write that carries no Idempotency-Key (EWA-F126)', () => {
  it('a 500 on a POST without a key is sent once, whatever maxRetries says: the work may have been done', async () => {
    const s = await failingServer(500);
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 3, baseBackoffMs: 1, autoIdempotencyKey: false });
    const err = await c.identity.create({ adi_name: 'x' } as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CertenError);
    expect(s.seen).toEqual(['POST /v1/identity']);
  });

  it('a 500 without a code of the gateway is sent once, with a key too', async () => {
    const s = await failingServer(500);
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 2, baseBackoffMs: 1 });
    await c.identity.create({ adi_name: 'x' } as never).catch(() => undefined);
    expect(s.seen).toEqual(['POST /v1/identity']);
  });

  it('a 500 that the gateway names INTERNAL_ERROR, on a POST WITH a key, is repeated inside maxRetries, always with the same key', async () => {
    const s = await failingServer(500, 'INTERNAL_ERROR');
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 2, baseBackoffMs: 1 });
    await c.identity.create({ adi_name: 'x' } as never).catch(() => undefined);
    expect(s.seen).toEqual(['POST /v1/identity', 'POST /v1/identity', 'POST /v1/identity']);
    expect(new Set(s.keys).size).toBe(1);
    expect(typeof s.keys[0]).toBe('string');
  });

  it('a 429 on a POST without a key is repeated: the gateway refused it before doing anything', async () => {
    const s = await failingServer(429);
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 1, baseBackoffMs: 1, autoIdempotencyKey: false });
    await c.identity.create({ adi_name: 'x' } as never).catch(() => undefined);
    expect(s.seen).toEqual(['POST /v1/identity', 'POST /v1/identity']);
  });

  it('a 500 on a GET is repeated inside maxRetries', async () => {
    const s = await failingServer(500);
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 2, baseBackoffMs: 1 });
    await c.chains.list().catch(() => undefined);
    expect(s.seen).toEqual(['GET /v1/chains', 'GET /v1/chains', 'GET /v1/chains']);
  });
});
