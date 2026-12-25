import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CertenClient } from '../src/client.js';
import { CertenError } from '../src/errors.js';
import { RETRYABLE_ERROR_CODES } from '../src/error-codes.js';
import { WRITE_RETRY_SAFETY, retrySafetyOf } from '../src/retry-safety.js';
import { selfSignup } from '../src/self-signup.js';

const json = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'));
type Entry = { code: string; status: number; retryable: boolean; audience: string };
const CATALOGUE = json('../../../spec/errors.json').errors as Entry[];

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

type Answer = { status: number; code?: string } | 'drop' | 'silence' | 'ok';
/** A gateway that gives these answers in turn, the last one for ever. */
async function gateway(...answers: Answer[]): Promise<{ baseUrl: string; seen: string[]; keys: unknown[] }> {
  const seen: string[] = [];
  const keys: unknown[] = [];
  const server = http.createServer((req, res) => {
    const a = answers[Math.min(seen.length, answers.length - 1)]!;
    seen.push(`${req.method} ${req.url}`);
    keys.push(req.headers['idempotency-key']);
    req.resume();
    req.on('end', () => {
      if (a === 'drop') { req.socket.destroy(); return; }
      if (a === 'silence') return;
      res.statusCode = a === 'ok' ? 200 : a.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(a === 'ok' ? { ok: true } : { error: 'for the test', ...(a.code ? { code: a.code } : {}) }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, keys };
}
const client = (baseUrl: string, more = {}) => new CertenClient({ apiKey: 'k', baseUrl, maxRetries: 2, baseBackoffMs: 1, maxBackoffMs: 2, ...more });
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('it did not fail'); }, (e: unknown) => e as CertenError);
const ID = '11111111-1111-4111-8111-111111111111';
const create = (c: CertenClient) => c.identity.create({ adi_name: 'x' } as never);
const sign = (c: CertenClient) => c.transaction.submitSignature(ID, { signature: 'aa', publicKey: 'bb' });

describe('the gateway\'s catalogue', () => {
  it('has every code the gateway raises, with its status and its word on repeating', () => {
    const pinned = json('./fixtures/errors/gateway-errors.json') as { sha256: string; codes: Record<string, unknown> };
    expect(createHash('sha256').update(JSON.stringify(pinned.codes)).digest('hex')).toBe(pinned.sha256);
    const ours = Object.fromEntries(CATALOGUE.map((e) => [e.code, { status: e.status, retryable: e.retryable, audience: e.audience }]));
    expect(ours).toEqual(pinned.codes);
    expect(Object.keys(ours)).toHaveLength(144);
  });

  it('is what isRetryable follows, code by code, whatever the status says', () => {
    expect([...RETRYABLE_ERROR_CODES]).toEqual(CATALOGUE.filter((e) => e.retryable).map((e) => e.code).sort());
    for (const e of CATALOGUE) expect(CertenError.fromAxios('x', e.status, e.code).isRetryable, e.code).toBe(e.retryable);
  });

  it('and the list of write routes is the specification\'s', () => {
    const stated: Record<string, string> = {};
    for (const [path, ops] of Object.entries(json('../../../spec/openapi.json').paths as Record<string, Record<string, Record<string, string>>>)) {
      for (const m of ['post', 'patch']) if (ops[m] && ops[m]['x-retry-safety'] !== 'unsafe') stated[`${m.toUpperCase()} ${path}`] = ops[m]['x-retry-safety']!;
    }
    expect({ ...WRITE_RETRY_SAFETY }).toEqual(stated);
    expect(retrySafetyOf('post', `https://gw.example/v1/transaction/${ID}/signature?x=1`)).toBe('guarded-by-state');
    expect(retrySafetyOf('post', '/v1/transaction/quote')).toBe('idempotent');
    expect(retrySafetyOf('post', `/v1/proof/${ID}/share`)).toBeUndefined();
    expect(retrySafetyOf('post', '/v1/something/new')).toBeUndefined();
  });
});

describe('a write that may have been done is never sent again blindly', () => {
  it('WRITE_NOT_SEEN: one send, not retryable, and the text says to sign the same request, never a new one', async () => {
    const g = await gateway({ status: 504, code: 'WRITE_NOT_SEEN' });
    for (const write of [create, sign]) {
      g.seen.length = 0;
      const e = await failure(write(client(g.baseUrl)));
      expect(e).toMatchObject({ code: 'WRITE_NOT_SEEN', isRetryable: false });
      expect(g.seen).toHaveLength(1);
      expect(e.guidance).toMatch(/^Sign the same request again, by the same id.*Never create a new request/);
    }
  });

  it.each<[string, Answer]>([
    ['a code this SDK does not know', { status: 503, code: 'NEW_AND_UNKNOWN' }],
    ['an answer without a code', { status: 502 }],
    ['a 408 without a code', { status: 408 }],
  ])('%s: one send, not retryable; a read is asked again', async (_n, answer) => {
    const g = await gateway(answer);
    const e = await failure(create(client(g.baseUrl)));
    expect(e).toMatchObject({ isRetryable: false, outcomeUnknown: true });
    expect(e.idempotencyKey).toBe(g.keys[0]);
    expect(e.guidance).toContain(`${g.keys[0]}`);
    expect(g.seen).toHaveLength(1);
    const r = await failure(client(g.baseUrl).identity.get(ID));
    expect(r).toMatchObject({ isRetryable: true, outcomeUnknown: false, guidance: undefined });
    expect(g.seen).toHaveLength(4);
  });

  it('no answer in time: one send, not retryable', async () => {
    const g = await gateway('silence');
    const e = await failure(create(client(g.baseUrl, { timeoutMs: 200 })));
    expect(e).toMatchObject({ code: 'NETWORK_ERROR', isRetryable: false, outcomeUnknown: true });
    expect(g.seen).toHaveLength(1);
  });

  it('a lost connection: repeated with the same key only where the gateway answers for the first one, and never called retryable', async () => {
    const g = await gateway('drop');
    const e = await failure(create(client(g.baseUrl)));
    expect(e).toMatchObject({ code: 'NETWORK_ERROR', isRetryable: false });
    expect(g.seen).toHaveLength(3);
    expect(new Set(g.keys).size).toBe(1);
    // An unsafe route: the gateway does not look at the key there, so a second link could be made.
    g.seen.length = 0;
    const share = await failure(client(g.baseUrl).proof.share(ID));
    expect(share).toMatchObject({ isRetryable: false, outcomeUnknown: true });
    expect(share.guidance).not.toMatch(/Idempotency-Key/);
    expect(g.seen).toHaveLength(1);
  });

  it('a refusal after a lost connection does not make the write retryable', async () => {
    const g = await gateway('drop', { status: 429, code: 'RATE_LIMIT_EXCEEDED' });
    const e = await failure(create(client(g.baseUrl, { maxRetries: 1 })));
    expect(e).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED', isRetryable: false, outcomeUnknown: true });
  });

  it('an unsafe route is not repeated for a retryable server error either', async () => {
    const g = await gateway({ status: 500, code: 'INTERNAL_ERROR' });
    await failure(client(g.baseUrl).proof.share(ID));
    expect(g.seen).toHaveLength(1);
  });
});

describe('what did not happen may be repeated', () => {
  it('a gateway that nothing listens for: retryable, also for a write', async () => {
    const g = await gateway('ok');
    servers.at(-1)!.close(); servers.at(-1)!.closeAllConnections();
    const e = await failure(create(client(g.baseUrl)));
    expect(e).toMatchObject({ code: 'NETWORK_ERROR', isRetryable: true, outcomeUnknown: false });
  });

  it('a code that the gateway calls retryable is repeated with the same key', async () => {
    const g = await gateway({ status: 503, code: 'DB_BUSY' }, 'ok');
    await expect(create(client(g.baseUrl))).resolves.toEqual({ ok: true });
    expect(g.seen).toHaveLength(2);
    expect(g.keys[0]).toBe(g.keys[1]);
  });

  it('the calls that need no client follow the same rule', async () => {
    const g = await gateway({ status: 502 });
    const e = await failure(selfSignup({ publicKey: 'aa'.repeat(32), sign: async () => 'bb' }, { baseUrl: g.baseUrl }));
    expect(e).toMatchObject({ isRetryable: false, outcomeUnknown: true });
  });
});
