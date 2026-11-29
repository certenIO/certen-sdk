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
 * never reached the gateway's application: it is resent once on a new connection, whatever `maxRetries` says, exactly as Node documents for
 * `request.reusedSocket`. Only for a request that is safe to send twice (an idempotent method, or one carrying an Idempotency-Key): anything
 * else surfaces the reset.
 *
 * The race is made deterministic here: the server closes connections idle for 100 ms, tells the client it may keep them for a minute, and the
 * test blocks the event loop for 300 ms between two requests.
 */

const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections?.(); s.close(); }
});

async function idleClosingServer(): Promise<{ baseUrl: string; seen: string[]; connections: () => number }> {
  const seen: string[] = [];
  let connections = 0;
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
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
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, connections: () => connections };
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

  it('a POST carrying an Idempotency-Key is resent once', async () => {
    const s = await idleClosingServer();
    const c = new CertenClient({ apiKey: 'k', baseUrl: s.baseUrl, maxRetries: 0 });
    await c.chains.list();
    busy(300);
    await expect(c.identity.create({ adi_name: 'x' } as never)).resolves.toBeDefined();
    expect(s.seen).toHaveLength(2);
    expect(s.seen[1]).toMatch(/^POST /);
  });
});
