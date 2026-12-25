import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CertenClient } from '../src/client.js';
import { CertenError } from '../src/errors.js';
import { NOTHING_DONE_ERROR_CODES, RETRYABLE_ERROR_CODES } from '../src/error-codes.js';
import { WRITE_RETRY_SAFETY, retrySafetyOf } from '../src/retry-safety.js';
import { selfSignup, signupMessage } from '../src/self-signup.js';
import { asOneWrite, changesNothingFurther, onWriteLeft, type SentWrite } from '../src/send-state.js';

const json = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'));
type Entry = { code: string; status: number; retryable: boolean; audience: string };
const CATALOGUE = json('../../../spec/errors.json').errors as Entry[];

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

type Answer = { status: number; code?: string } | 'drop' | 'silence' | 'ok' | { body: object };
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
      res.statusCode = a === 'ok' || 'body' in a ? 200 : a.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(a === 'ok' ? { ok: true } : 'body' in a ? a.body : { error: 'for the test', ...(a.code ? { code: a.code } : {}) }));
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
    const ours = Object.fromEntries(CATALOGUE.map((e) => [e.code, { status: e.status, retryable: e.retryable, audience: e.audience, ...(e.nothing_done ? { nothing_done: true } : {}) }]));
    expect(ours).toEqual(pinned.codes);
    expect(Object.keys(ours)).toHaveLength(146);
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

  it('PREPARED_REQUEST_GONE: a refusal that speaks of an earlier send; read that one first, also at the end of a longer call', async () => {
    const g = await gateway({ status: 409, code: 'PREPARED_REQUEST_GONE' });
    const told: unknown[] = [];
    const end = onWriteLeft((w) => { told.push(w); });
    const e = await failure(sign(client(g.baseUrl))).finally(end);
    expect(e).toMatchObject({ code: 'PREPARED_REQUEST_GONE', isRetryable: false, outcomeUnknown: true, sent: [{ kind: 'intent', id: ID }] });
    expect(told).toMatchObject([{ id: ID }]);
    expect(g.seen).toHaveLength(1);
    const says = /^An earlier signature of this may have been sent \(intent .*First read the transaction by its hash.*new request only when that transaction was never signed, or is not on Accumulate and its window/;
    expect(e.guidance).toMatch(says);
    expect(e.followsSending([], 'Run it again.').guidance).toMatch(says);
    // A read is only a read.
    expect(await failure(client(g.baseUrl).identity.get(ID))).toMatchObject({ outcomeUnknown: false, isRetryable: false });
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

describe('from the moment a write may have left', () => {
  const spec = json('../../../spec/openapi.json').paths as Record<string, Record<string, Record<string, string>>>;
  const writes = Object.entries(spec).flatMap(([path, ops]) => ['post', 'patch'].filter((m) => ops[m]).map((m) => [m, path.replace(/\{[^}]+\}/g, ID)] as const));

  it.each([[502, 'BAD_GATEWAY'], [500, 'INTERNAL_ERROR'], [503, 'DB_BUSY'], [504, 'WRITE_NOT_SEEN'], [503, 'NEW_AND_UNKNOWN']])('%i %s is never retryable, on any route that makes something', async (status, code) => {
    const g = await gateway({ status, code });
    const c = client(g.baseUrl, { maxRetries: 0 }) as unknown as { http: Record<string, (path: string, body: object) => Promise<unknown>> };
    expect(writes.length).toBeGreaterThan(50);
    let made = 0;
    for (const [m, path] of writes) {
      const e = await failure(c.http[m]!(path, {}));
      const harmless = changesNothingFurther(m, path);
      if (!harmless) made += 1;
      expect([path, e.outcomeUnknown], path).toEqual([path, !harmless]);
      if (!harmless) expect(e.isRetryable, path).toBe(false);
      if (!harmless && code !== 'WRITE_NOT_SEEN') expect(e.guidance, path).toMatch(/^This may have been sent.*Ask for its status first/);
    }
    expect(made).toBeGreaterThan(30);
  });

  it('a 5xx that the gateway marks nothing_done: nothing left, on any route; after a lost send it stays open', async () => {
    expect([...NOTHING_DONE_ERROR_CODES]).toEqual(CATALOGUE.filter((e) => e.nothing_done).map((e) => e.code).sort());
    expect(NOTHING_DONE_ERROR_CODES).toHaveLength(21);
    for (const { code, status, retryable } of CATALOGUE.filter((e) => e.nothing_done)) {
      const c = client((await gateway({ status, code })).baseUrl, { maxRetries: 0 }) as unknown as { http: Record<string, (path: string, body: object) => Promise<unknown>> };
      const told: unknown[] = [];
      const end = onWriteLeft((w) => { told.push(w); });
      const e = await failure(c.http.post!(`/v1/transaction/${ID}/signature`, {})).finally(end);
      expect(e, code).toMatchObject({ code, outcomeUnknown: false, isRetryable: retryable, sent: undefined });
      expect(e.guidance ?? '', code).not.toMatch(/may have been sent/);
      expect(told, code).toEqual([]);
      const later = await failure(sign(client((await gateway('drop', { status, code })).baseUrl, { maxRetries: 1 })));
      expect(later, code).toMatchObject({ code, outcomeUnknown: true, isRetryable: false, sent: [{ id: ID }] });
      expect(later.guidance, code).toMatch(/^This may have been sent/);
    }
  });

  it('DRIP_UNAVAILABLE: one request, nothing was sent, a later try takes a new key', async () => {
    const g = await gateway({ status: 503, code: 'DRIP_UNAVAILABLE' });
    const e = await failure(client(g.baseUrl).identity.drip(ID, 'base-sepolia'));
    expect(g.seen).toHaveLength(1);
    expect(e).toMatchObject({ isRetryable: false, outcomeUnknown: false, sent: undefined });
    expect(e.guidance).toMatch(/^Nothing was sent\. Try later with a new Idempotency-Key.*faucet/);
  });

  it('a refusal of the repeat does not say what became of the first one', async () => {
    for (const refusal of [{ status: 409, code: 'INVALID_STATE' }, { status: 400, code: 'VALIDATION_ERROR' }]) {
      const g = await gateway('drop', refusal);
      const e = await failure(sign(client(g.baseUrl)));
      expect(g.seen).toHaveLength(2);
      expect(e).toMatchObject({ code: refusal.code, isRetryable: false, outcomeUnknown: true, sent: [{ kind: 'intent', id: ID }] });
      expect(e.guidance).toContain(`This may have been sent, and nobody said what became of it, so do not send it as a new request. Ask for its status first, by intent ${ID}`);
      // The same refusal of the only send is a plain refusal.
      const plain = await failure(sign(client((await gateway(refusal)).baseUrl)));
      expect(plain).toMatchObject({ outcomeUnknown: false, guidance: undefined, sent: undefined });
    }
  });

  it('a read that fails later in the same call says what was sent; before anything was sent it stays an ordinary failure', async () => {
    const g = await gateway('drop');
    const read = () => client(g.baseUrl, { maxRetries: 0 }).identity.get(ID);
    expect(await failure(asOneWrite(read))).toMatchObject({ isRetryable: true, outcomeUnknown: false });
    const after = await failure(asOneWrite(async (left) => { left({ request: 'POST /v1/x', kind: 'governance', id: 'op-1', transaction: 'ab'.repeat(32) }); return read(); }));
    expect(after).toMatchObject({ code: 'NETWORK_ERROR', isRetryable: false, outcomeUnknown: true });
    expect(after.guidance).toContain(`governance operation op-1, transaction ${'ab'.repeat(32)}`);
  });

  it('creating an identity and waiting for it: the id is in the error of a read that failed', async () => {
    const c = client('http://127.0.0.1:9', { maxRetries: 0 });
    c.identity.create = async () => ({ id: ID }) as never;
    const e = await failure(c.identity.createAndWait({ name: 'x' } as never, { timeoutMs: 50, intervalMs: 100 }));
    expect(e).toMatchObject({ code: 'NETWORK_ERROR', isRetryable: false, outcomeUnknown: true });
    expect(e.guidance).toContain(`identity ${ID}`);
  });

  it('the listener is told of what has left, and not of what still waits for a signature or was refused', async () => {
    const told: SentWrite[] = [];
    const end = onWriteLeft((w) => told.push(w));
    try {
      const answers: [number, object][] = [[200, { intent_id: ID, signing_data: { hash_to_sign: 'aa' } }], [400, { code: 'VALIDATION_ERROR' }], [502, { code: 'BAD_GATEWAY' }], [200, { intent_id: ID, tx_hash: 'cd'.repeat(32) }]];
      let n = 0;
      const server = http.createServer((_q, res) => { const [s, b] = answers[n++]!; res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b)); });
      servers.push(server);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      const c = client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { maxRetries: 0 });
      await c.transaction.create({ identityId: ID, intent: {} } as never);
      await failure(sign(c));
      expect(told).toEqual([]);
      await failure(sign(c));
      await sign(c);
      expect(told.map((w) => [w.kind, w.id, w.transaction])).toEqual([['intent', ID, undefined], ['intent', ID, 'cd'.repeat(32)]]);
    } finally { end(); }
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
    const up = (g: { baseUrl: string }) => failure(selfSignup({ publicKey: 'aa'.repeat(32), sign: async () => 'bb' }, { baseUrl: g.baseUrl }));
    // The text to sign was not given: nothing was signed. After the signature it is another matter.
    expect(await up(await gateway({ status: 502 }))).toMatchObject({ isRetryable: true, outcomeUnknown: false });
    expect(await up(await gateway({ body: { nonce: 'ab'.repeat(32), message: signupMessage('aa'.repeat(32), 'ab'.repeat(32)) } }, { status: 502, code: 'BAD_GATEWAY' }))).toMatchObject({ isRetryable: false, outcomeUnknown: true });
  });
});
