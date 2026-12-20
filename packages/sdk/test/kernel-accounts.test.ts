import { describe, it, expect } from 'vitest';
import { createPublicKey, verify } from 'node:crypto';
import { KernelAccountsResource } from '../src/resources/kernel-accounts.js';
import { ed25519Signer } from '../src/index.js';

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
