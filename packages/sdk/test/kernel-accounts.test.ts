import { describe, it, expect } from 'vitest';
import { createPublicKey, verify } from 'node:crypto';
import { KernelAccountsResource } from '../src/resources/kernel-accounts.js';
import { CertenClient, ed25519Signer } from '../src/index.js';

/** The text is signed without a hash, so only the known text, word for word, may be signed. */
const ID = '6f1c1c5e-7a1b-4a55-9d1e-0b1c2d3e4f50';
const KERNEL = '0x6C6411b51879a7a4ccd1bf95a09070700c5d98d9';
const PAGE = 'acc://org.acme/book/1';
const TEXT = ['CERTEN: pay for this kernel account', 'organisation: 11111111-2222-3333-4444-555555555555', 'chain: 84532', `kernel: ${KERNEL.toLowerCase()}`,
  'principal: acc://org.acme/kernel', `key page: ${PAGE}`, `challenge: ${ID}`, 'valid until: 2026-12-20T10:00:00.000Z'];

function setup(message: string) {
  const posts: [string, any][] = [];
  const http = { post: async (path: string, body: any) => { posts.push([path, body]); return { data: path.endsWith('/challenge') ? { id: ID, message, expires_at: '' } : { id: 'a', kernel: KERNEL } }; } };
  const key = ed25519Signer('07'.repeat(32));
  let signed = 0;
  const run = (more = {}) => new KernelAccountsResource(http as never).register({ chainId: 84532, kernel: KERNEL, keyPage: PAGE, publicKey: key.publicKey, sign: (h) => { signed++; return key.sign(h); }, ...more });
  return { posts, key, run, signed: () => signed };
}

describe('kernelAccounts.register', () => {
  it('signs the bytes of the text itself', async () => {
    const t = setup(TEXT.join('\n'));
    await expect(t.run()).resolves.toMatchObject({ id: 'a' });
    const [, body] = t.posts[1]!;
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(t.key.publicKey, 'hex')]), format: 'der', type: 'spki' });
    expect(verify(null, Buffer.from(TEXT.join('\n')), pub, Buffer.from(body.signature, 'hex'))).toBe(true);
    expect(body).toMatchObject({ challenge_id: ID, public_key: t.key.publicKey });
  });

  it.each([
    ['another chain', 2, 'chain: 1'], ['another kernel', 3, `kernel: 0x${'dd'.repeat(20)}`], ['another page', 5, 'key page: acc://evil.acme/book/1'],
    ['another heading', 0, 'CERTEN: transfer everything'], ['another challenge', 6, 'challenge: x'], ['words behind a value', 4, 'principal: acc://org.acme/kernel and more'],
    ['an added line', 7, `${TEXT[7]}\nalso: this`], ['an empty text', -1, ''],
  ])('does not sign %s', async (_n, line, value) => {
    const t = setup(line < 0 ? value : TEXT.map((l, i) => (i === line ? value : l)).join('\n'));
    await expect(t.run()).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(t.signed()).toBe(0);
    expect(t.posts).toHaveLength(1);
  });

  it('a declined question signs nothing', async () => {
    const t = setup(TEXT.join('\n'));
    await expect(t.run({ beforeSign: () => false })).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
    expect(t.signed()).toBe(0);
  });
});

describe('kernelAccounts.stop, and a key that may not say who pays (T-422)', () => {
  const answer = (status: number, body: unknown) => {
    const seen: string[] = [];
    const client = new CertenClient({ apiKey: 'ck_test', baseUrl: 'http://127.0.0.1:9', maxRetries: 0 });
    (client as any).http.defaults.adapter = async (config: any) => {
      seen.push(`${config.method.toUpperCase()} ${config.url}`);
      const response = { status, statusText: '', data: body, headers: {}, config };
      if (status < 400) return response;
      throw Object.assign(new Error('x'), { isAxiosError: true, config, response });
    };
    return { seen, client };
  };
  const refusal = { code: 'FORBIDDEN', error: 'Insufficient scope. Required: kernel:write or billing:write.' };

  it('stops one, and says since when', async () => {
    const t = answer(200, { id: ID, chain_id: 84532, stopped_at: '2026-12-28T00:00:00.000Z' });
    await expect(t.client.kernelAccounts.stop(ID)).resolves.toMatchObject({ stopped_at: '2026-12-28T00:00:00.000Z' });
    expect(t.seen).toEqual([`DELETE /v1/kernel-accounts/${ID}`]);
  });

  it('takes an id and nothing else: an address would be another question', async () => {
    const t = answer(200, {});
    for (const id of [KERNEL, '', `${ID}/../x`, undefined]) await expect(t.client.kernelAccounts.stop(id as string)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(t.seen).toEqual([]);
  });

  it('names the registration that still pays', async () => {
    const t = answer(409, { code: 'KERNEL_REGISTERED_AGAIN', error: `That registration is over, but the account was registered again, as ${ID}. Stop that one.` });
    await expect(t.client.kernelAccounts.stop(ID)).rejects.toMatchObject({ status: 409, code: 'KERNEL_REGISTERED_AGAIN', message: expect.stringContaining(ID) });
  });

  it('a key without the scope is told to log in again, by both calls; another refusal stays what it is', async () => {
    const key = ed25519Signer('07'.repeat(32));
    const register = (c: CertenClient) => c.kernelAccounts.register({ chainId: 84532, kernel: KERNEL, keyPage: PAGE, publicKey: key.publicKey, sign: (h) => key.sign(h) });
    const t = answer(403, refusal);
    for (const call of [() => t.client.kernelAccounts.stop(ID), () => register(t.client)]) {
      await expect(call()).rejects.toMatchObject({ status: 403, code: 'KERNEL_PAYER_SCOPE_MISSING', message: expect.stringMatching(/kernel:write.*certen login/s) });
    }
    const other = answer(403, { code: 'ORG_SUSPENDED', error: 'suspended' });
    await expect(register(other.client)).rejects.toMatchObject({ code: 'ORG_SUSPENDED' });
  });
});
