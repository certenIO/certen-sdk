import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenClient, ed25519Signer, openKernelAccounts } from '../src/index.js';
import { honestGovernance } from './helpers/honest-gateway.js';

/** From an identity to kernel accounts, against a gateway that keeps state as the real one does. */
const ADI = 'acc://harbor.acme';
const AT = `0x${'ab'.repeat(20)}`;
const key = ed25519Signer('07'.repeat(32));
let server: Server;
let client: CertenClient;
let world: { accounts: Set<string>; due: Set<string>; kernels: any[]; paid: any[]; log: string[]; stopAt?: string; fail?: boolean; principal?: string; never?: boolean };

const answer = (method: string, path: string, body: any): { status: number; body: any } => {
  const w = world;
  if (w.stopAt && `${method} ${path}`.includes(w.stopAt)) return { status: 503, body: { error: 'down', code: 'DOWN' } };
  if (method === 'GET' && path.startsWith('/v1/identity/')) {
    const out = w.kernels.map((k) => ({ ...k }));
    if (!w.never) for (const k of w.kernels) { // it moves on between two looks
      if (k.state === 'confirming') Object.assign(k, { state: 'deployed', address: AT });
      if (k.state === 'ordered') Object.assign(k, w.fail ? { state: 'failed', reason: 'reverted' } : { state: 'confirming' });
    }
    return { status: 200, body: { id: 'i1', adi_url: ADI, key_page_url: `${ADI}/book/1`, status: 'active', kernels: out } };
  }
  if (path === '/v1/governance') {
    const op = body.operations[0];
    if (op.type === 'create_data_account') {
      if (w.accounts.has(op.account_url) || w.due.has(op.account_url)) return { status: 409, body: { error: 'there', code: 'DATA_ACCOUNT_EXISTS' } };
      w.due.add(op.account_url);
    } else if (!w.accounts.has(op.account_url)) return { status: 404, body: { error: 'no such account', code: 'NOT_FOUND' } };
    w.log.push(`${op.type} ${op.account_url.slice(ADI.length + 1)}`);
    return honestGovernance(op, ADI, { publicKey: key.publicKey });
  }
  if (path.startsWith('/v1/governance/')) return { status: 200, body: { status: 'submitted', tx_hash: 'cd'.repeat(32) } };
  if (path === '/v1/identity/i1/kernels') {
    if (w.due.size) { w.due.forEach((a) => w.accounts.add(a)); w.due.clear(); return { status: 502, body: { error: 'not yet', code: 'ACCOUNT_UNREADABLE' } }; }
    const chain_id = body.chain === 'base-sepolia' ? 84532 : 2017;
    let k = w.kernels.find((x) => x.chain_id === chain_id);
    if (!k || k.state === 'failed') {
      w.kernels = w.kernels.filter((x) => x !== k);
      w.kernels.push(k = { chain: body.chain, chain_id, state: 'ordered', account: body.account, control: body.control });
      w.log.push(`order ${body.chain}`);
    }
    return { status: 202, body: k };
  }
  if (path === '/v1/kernel-accounts' && method === 'GET') return { status: 200, body: { data: w.paid } };
  if (path === '/v1/kernel-accounts/challenge') {
    const message = ['CERTEN: pay for this kernel account', `organisation: ${'1'.repeat(36)}`, `chain: ${body.chain_id}`, `kernel: ${body.kernel}`, `principal: ${w.principal ?? `${ADI}/kernel`}`,
      `key page: ${body.key_page}`, 'challenge: c1', 'valid until: 2026-12-20T10:00:00.000Z'].join('\n');
    return { status: 200, body: { id: `c1`, message, chain: body.chain_id } };
  }
  if (path === '/v1/kernel-accounts') { w.log.push('register'); w.paid.push({ chain_id: w.kernels[w.paid.length].chain_id, kernel: AT, principal: `${ADI}/kernel` }); return { status: 201, body: w.paid.at(-1) }; }
  return { status: 404, body: { error: path, code: 'NOT_FOUND' } };
};

beforeEach(async () => {
  world = { accounts: new Set(), due: new Set(), kernels: [], paid: [], log: [] };
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      let r: { status: number; body: any };
      try { r = answer(req.method!, req.url!.split('?')[0]!, raw ? JSON.parse(raw) : undefined); } catch (e) { r = { status: 500, body: { error: String(e), code: 'TEST' } }; }
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  client = new CertenClient({ apiKey: 'k', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, maxRetries: 0 } as never);
});
afterEach(() => { server.closeAllConnections(); server.close(); });

const open = (more = {}) => openKernelAccounts(client, { identityId: 'i1', chains: ['base-sepolia', 'telcoin-adiri'], signer: key, pollMs: 5, ...more });
const ALL = ['create_data_account kernel', 'create_data_account control', 'order base-sepolia', 'order telcoin-adiri', 'write_data kernel', 'write_data control', 'register', 'register'];

describe('openKernelAccounts', () => {
  it('goes the whole way, and the second time does nothing', async () => {
    const done = await open();
    expect(done.map((k) => [k.chain_id, k.state, k.address, k.registered])).toEqual([[84532, 'deployed', AT, true], [2017, 'deployed', AT, true]]);
    expect(world.log).toEqual(ALL);
    await open();
    expect(world.log).toEqual(ALL);
  });

  it.each(['POST /v1/identity/i1/kernels', 'GET /v1/kernel-accounts', '/v1/kernel-accounts/challenge'])('goes on after a stop at %s', async (stopAt) => {
    world.stopAt = stopAt;
    await expect(open()).rejects.toMatchObject({ code: 'DOWN' });
    world.stopAt = undefined;
    world.due.forEach((a) => world.accounts.add(a));
    world.due.clear();
    expect((await open()).every((k) => k.state === 'deployed' && k.registered)).toBe(true);
    expect(world.log.filter((l) => /^create|^order|^register/.test(l))).toEqual(ALL.filter((l) => !l.startsWith('write')));
    expect(world.log).toContain('write_data control');
  });

  it('says which one failed, and orders it again the next time', async () => {
    world.fail = true;
    expect((await open({ chains: ['base-sepolia'] }))[0]).toMatchObject({ state: 'failed', reason: 'reverted', registered: false });
    world.fail = false;
    expect((await open({ chains: ['base-sepolia'] }))[0]).toMatchObject({ state: 'deployed', registered: true });
  });

  it('stops waiting at its time and says how far it is, without an address', async () => {
    world.never = true;
    const [k] = await open({ chains: ['base-sepolia'], timeoutMs: 400 });
    expect([k!.state, k!.address, k!.registered]).toEqual(['ordered', undefined, false]);
  });

  it('does not sign for an account that belongs to somebody else', async () => {
    world.principal = 'acc://evil.acme/kernel';
    await expect(open({ chains: ['base-sepolia'] })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(world.log).not.toContain('register');
  });

  it('asks nobody to pay when told so', async () => {
    const done = await open({ register: false });
    expect([done.map((k) => k.registered), world.log.includes('register')]).toEqual([[false, false], false]);
  });

  it('needs a chain', async () => {
    await expect(open({ chains: [] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});

describe('kernelAccountPaid (review M3-1 N-3)', () => {
  it('finds a paid account by its whole address, on Midnight by 32 bytes and not by the 20 of its name', async () => {
    const { kernelAccountPaid } = await import('../src/index.js');
    const A = `0x${'a1'.repeat(12)}${'b2'.repeat(20)}`;
    const mn = { chain_id: 6436001, kernel: `0x${'b2'.repeat(20)}`, address: A };
    expect(kernelAccountPaid([mn], { chain_id: 6436001, address: A.toUpperCase().replace('0X', '0x') })).toBe(true);
    expect(kernelAccountPaid([mn], { chain_id: 6436001, address: `0x${'77'.repeat(12)}${'b2'.repeat(20)}` })).toBe(false);
    expect(kernelAccountPaid([mn], { chain_id: 6436002, address: A })).toBe(false);
    expect(kernelAccountPaid([{ chain_id: 84532, kernel: `0x${'ab'.repeat(20)}` }], { chain_id: 84532, address: `0x${'AB'.repeat(20)}` })).toBe(true);
    expect(kernelAccountPaid([mn], { chain_id: 6436001 })).toBe(false);
  });
});
