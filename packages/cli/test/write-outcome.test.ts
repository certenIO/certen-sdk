import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { certen, envelope } from './helpers/run-cli.js';
import { startStub, homeFor, type Stub, type Reply } from './helpers/stub-gateway.js';
import { sendEnv, INTENT_ID, RECIPIENT, type SendEnv } from './helpers/send-env.js';

/** A write that may have been done exits 1 and says where to look. It is never called unreachable or retryable: a script that repeats it could pay twice. */
let stub: Stub | undefined;
afterEach(async () => { await stub?.close(); stub = undefined; });
const ID = '11111111-1111-4111-8111-111111111111';
const SIGN = ['tx', 'sign', ID, '--signature', 'ab'.repeat(64), '--public-key', 'cd'.repeat(32)];

describe('a signature of which nobody knows what became', () => {
  it.each<[string, Reply]>([
    ['WRITE_NOT_SEEN', { status: 504, body: { error: 'Accumulate never showed this write', code: 'WRITE_NOT_SEEN' } }],
    ['PREPARED_REQUEST_GONE', { status: 409, body: { error: 'x', code: 'PREPARED_REQUEST_GONE' } }],
    ['a code this CLI does not know', { status: 503, body: { error: 'x', code: 'NEW_AND_UNKNOWN' } }],
    ['BAD_GATEWAY', { status: 502, body: { error: 'x', code: 'BAD_GATEWAY' } }],
    ['INTERNAL_ERROR', { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR' } }],
    ['a dropped connection', { destroy: true } as Reply],
  ])('%s', async (name, reply) => {
    stub = await startStub((r) => (r.method === 'POST' ? reply : undefined));
    const r = await certen(['--json', ...SIGN], { home: homeFor(stub.url), apiUrl: stub.url });
    expect(r.code, r.stderr).toBe(1);
    const e = envelope(r).error as Record<string, unknown>;
    expect(e).toMatchObject({ retryable: false, next: `certen watch ${ID}`, sent: [{ kind: 'intent', id: ID }] });
    expect(String(e.guidance)).toMatch(name === 'WRITE_NOT_SEEN' ? /^Sign the same request again, by the same id.*Never create a new request/ : name === 'PREPARED_REQUEST_GONE' ? /First read the transaction by its hash/ : /ask for its status first/i);
    // A lost connection: the same signature again changes nothing, and the gateway says so of this route. An answer is never argued with.
    const posts = stub.calls().filter((c) => c.method === 'POST');
    if (['WRITE_NOT_SEEN', 'PREPARED_REQUEST_GONE', 'a code this CLI does not know'].includes(name)) expect(posts).toHaveLength(1);
    expect(new Set(posts.map((c) => JSON.stringify(c.body))).size).toBe(1);
  }, 60_000);
});

it('a 503 that comes before anything was done is a plain refusal: nothing is listed as sent', async () => {
  stub = await startStub((r) => (r.method === 'POST' ? { status: 503, body: { error: 'Nothing was signed or stored', code: 'CAPACITY_EXHAUSTED' } } : undefined));
  const r = await certen(['--json', ...SIGN], { home: homeFor(stub.url), apiUrl: stub.url });
  const e = envelope(r).error as Record<string, unknown>;
  expect(e).toMatchObject({ code: 'CAPACITY_EXHAUSTED', retryable: true });
  expect(e).not.toHaveProperty('sent');
  expect(JSON.stringify(e)).not.toMatch(/may have been sent/);
}, 60_000);

/** Passes everything on until the gateway has taken a signature, and is gone from then on: nothing listens on its port any more. */
async function goneAfterTheSignature(gateway: string): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const on = http.request(`${gateway}${req.url}`, { method: req.method, headers: { ...req.headers, connection: 'close' } }, (answer) => {
        res.writeHead(answer.statusCode!, { ...answer.headers, connection: 'close' });
        answer.pipe(res);
        if (/\/signature$/.test(req.url ?? '')) server.close();
      });
      on.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

describe('a command whose signature went out and whose next request fails', () => {
  const SEND = ['send', '0.0001', 'ETH', '--to', RECIPIENT, '--yes', '--no-wait'];
  let e: SendEnv | undefined;
  afterEach(async () => { await e?.close(); e = undefined; });

  it('send --no-wait: exit 1, not retryable, with the intent and the command to ask for it', async () => {
    e = await sendEnv();
    const gate = await goneAfterTheSignature(e.gateway.url);
    try {
      const r = await e.run(['--json', ...SEND], { env: { CERTEN_API_URL: gate.url } });
      expect(e.gateway.take().filter((q: { path: string }) => q.path.endsWith('/signature'))).toHaveLength(1);
      expect(r.code, r.stderr).toBe(1);
      const error = envelope(r).error as Record<string, unknown>;
      expect(error).toMatchObject({ code: 'NETWORK_ERROR', retryable: false, next: `certen watch ${INTENT_ID}` });
      expect(error.guidance).toMatch(new RegExp(`^This may have been sent.*by intent ${INTENT_ID}`));
    } finally { gate.close(); }
  }, 60_000);

  it('and a gateway that is not there before the signature: exit 3, retryable, nothing said of sending', async () => {
    e = await sendEnv();
    const r = await e.run(['--json', ...SEND], { env: { CERTEN_API_URL: 'http://127.0.0.1:9' } });
    expect(r.code, r.stderr).toBe(3);
    const error = envelope(r).error as Record<string, unknown>;
    expect(error.retryable).toBe(true);
    expect(error).not.toHaveProperty('sent');
  }, 60_000);

  it('identity create that waits: the identity is named', async () => {
    let made = false;
    stub = await startStub((r) => {
      if (r.method === 'POST' && r.path === '/v1/identity') { made = true; return { status: 201, body: { id: ID, status: 'provisioning', adi_url: 'acc://x.acme' } }; }
      return made ? { status: 502, body: { error: 'x', code: 'BAD_GATEWAY' } } : undefined;
    });
    const r = await certen(['--json', 'identity', 'create', '--name', 'x', '--public-key', 'cd'.repeat(32), '--wait'], { home: homeFor(stub.url), apiUrl: stub.url });
    expect(made, r.stdout + r.stderr).toBe(true);
    expect(r.code, r.stderr).toBe(1);
    expect(envelope(r).error).toMatchObject({ retryable: false, next: `certen identity get ${ID}`, sent: [{ kind: 'identity', id: ID }] });
  }, 60_000);
});
