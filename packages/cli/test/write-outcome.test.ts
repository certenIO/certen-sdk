import { describe, it, expect, afterEach } from 'vitest';
import { certen, envelope } from './helpers/run-cli.js';
import { startStub, homeFor, type Stub, type Reply } from './helpers/stub-gateway.js';

/** A write that may have been done exits 1 and says where to look. It is never called unreachable or retryable: a script that repeats it could pay twice. */
let stub: Stub | undefined;
afterEach(async () => { await stub?.close(); stub = undefined; });
const ID = '11111111-1111-4111-8111-111111111111';
const SIGN = ['tx', 'sign', ID, '--signature', 'ab'.repeat(64), '--public-key', 'cd'.repeat(32)];

describe('a signature of which nobody knows what became', () => {
  it.each<[string, Reply]>([
    ['WRITE_NOT_SEEN', { status: 504, body: { error: 'Accumulate never showed this write', code: 'WRITE_NOT_SEEN' } }],
    ['a code this CLI does not know', { status: 503, body: { error: 'x', code: 'NEW_AND_UNKNOWN' } }],
    ['a dropped connection', { destroy: true } as Reply],
  ])('%s', async (name, reply) => {
    stub = await startStub((r) => (r.method === 'POST' ? reply : undefined));
    const r = await certen(['--json', ...SIGN], { home: homeFor(stub.url), apiUrl: stub.url });
    expect(r.code, r.stderr).toBe(1);
    const e = envelope(r).error as Record<string, unknown>;
    expect(e).toMatchObject({ retryable: false, next: 'certen tx list' });
    expect(String(e.guidance)).toMatch(name === 'WRITE_NOT_SEEN' ? /^Sign the same request again, by the same id.*Never create a new request/ : /ask for its status first/i);
    // A lost connection: the same signature again changes nothing, and the gateway says so of this route. An answer is never argued with.
    const posts = stub.calls().filter((c) => c.method === 'POST');
    if (name !== 'a dropped connection') expect(posts).toHaveLength(1);
    expect(new Set(posts.map((c) => JSON.stringify(c.body))).size).toBe(1);
  }, 60_000);
});
