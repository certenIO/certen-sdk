/**
 * `certen kernel build` and `certen kernel review`. The node is an in-process JSON-RPC fake (the CLI runs as an async child process);
 * FICTIONAL kernels and verifiers, no release is real.
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { honestGovernance } from '../../sdk/test/helpers/honest-gateway.js';
import { certen, envelope, newHome, readKeyFile } from './helpers/run-cli.js';

const SEPOLIA = 11155111;
const K1 = '0x' + '1a'.repeat(20);
const EPOCH = '0x' + 'e0'.repeat(32);
const VERIFIER = '0x' + 'c2'.repeat(20);
const VERIFIER_CODE = '0x' + 'd2'.repeat(32);
const NOW = Math.floor(Date.now() / 1000);

async function node(opts: { chainId?: number; code?: string } = {}) {
  const asked: string[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const { method, id } = JSON.parse(raw);
    asked.push(method);
    const result = method === 'eth_chainId' ? '0x' + (opts.chainId ?? SEPOLIA).toString(16) : method === 'eth_getCode' ? (opts.code ?? '0x6080') : method === 'eth_call' ? EPOCH : null;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

let close: (() => void) | undefined;
afterEach(() => { close?.(); close = undefined; });

function files(home: string, spec: unknown, release?: unknown) {
  writeFileSync(join(home, 'spec.json'), JSON.stringify(spec));
  if (release) writeFileSync(join(home, 'release.json'), JSON.stringify(release));
}
const release = { kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { [SEPOLIA]: { verifiers: [{ address: VERIFIER, codeHash: VERIFIER_CODE, name: 'A' }] } } };

describe('certen kernel build', () => {
  it('builds a payment, reads code and epoch from the node, prints findings and the intent, and writes it', async () => {
    const n = await node(); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20), value: '1000' }] }] }, release);
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`, '--release', 'release.json', '--out', 'intent.json'], { home });
    expect(r.code, r.stderr).toBe(0);
    const env = envelope(r);
    expect(env.ok).toBe(true);
    expect(env.data!.findings).toEqual([]);
    expect(env.data!.intent.header).toEqual({ principal: 'acc://harbor.acme/intents', memo: 'CERTEN_KERNEL_V1' });
    expect(env.data!.intent.legs[0].epoch).toBe(EPOCH);
    expect(n.asked).toEqual(['eth_chainId', 'eth_getCode', 'eth_call']);
    expect(JSON.parse(readFileSync(join(home, 'intent.json'), 'utf8')).items).toEqual(env.data!.intent.items);

    // and the written intent reviews clean, then refuses once its window is over
    const ok = await certen(['--json', 'kernel', 'review', 'intent.json', '--release', 'release.json'], { home });
    expect(ok.code, ok.stderr).toBe(0);
    const late = await certen(['--json', 'kernel', 'review', 'intent.json', '--release', 'release.json', '--now', String(NOW + 3 * 86400)], { home });
    expect(late.code).toBe(1);
    expect(envelope(late).error).toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
  });
  it('refuses an undeployed kernel', async () => {
    const n = await node({ code: '0x' }); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20) }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_NOT_DEPLOYED' });
  });
  it('refuses a control intent without a release list, and prints no intent', async () => {
    const n = await node(); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/control', legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER, codeHash: VERIFIER_CODE }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    const e = envelope(r);
    expect(e.error).toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
    expect(e.error!.details.findings.map((f: { rule: string; level: string }) => `${f.rule}:${f.level}`)).toEqual(['release_list_missing:refuse', 'control_change:warn']);
  });
  it('reads a Midnight kernel from the indexer that is named, and refuses one that obeys another account', async () => {
    const s = JSON.parse(readFileSync(new URL('../../sdk/test/fixtures/kernel/midnight-states.json', import.meta.url), 'utf8')).preview;
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      res.end(JSON.stringify({ data: raw.includes('contract(') ? { contract: { state: s.state } } : { block: { height: s.height, hash: s.blockHash, timestamp: Date.now() } } }));
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    close = () => server.close();
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/kernel', legs: [{ chainId: s.network, kernel: s.kernel, payment: { to: '77'.repeat(32), amount: '1' } }] });
    const build = ['--json', 'kernel', 'build', '--spec', 'spec.json'];
    const r = await certen([...build, '--midnight-indexer', `${s.network}=http://127.0.0.1:${(server.address() as AddressInfo).port}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_BUILD_INVALID', message: expect.stringContaining('does not obey acc://harbor.acme/kernel') });
    expect(envelope(await certen(build, { home })).error).toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
    expect((await certen([...build, '--midnight-indexer', 'x'], { home })).code).toBe(2);
    const env = { CERTEN_ALLOW_ANY_CHAIN: '1' };
    const register = ['--json', 'kernel', 'register', '--chain', 'midnight-preview', '--key-page', 'acc://harbor.acme/book/1', '--sign-with', 'me', '--kernel'];
    expect(envelope(await certen([...register, K1], { home, env })).error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('64 hex') });
    expect(envelope(await certen([...register, s.kernel], { home, env })).error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('--control') });
  });
  it('refuses a node on another chain', async () => {
    const n = await node({ chainId: 1 }); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20) }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
  });
});

describe('certen kernel review', () => {
  it('refuses an entry whose items do not match its index', async () => {
    const home = newHome();
    writeFileSync(join(home, 'bad.json'), JSON.stringify({ account: 'acc://harbor.acme/intents', items: ['0x00'] }));
    const r = await certen(['--json', 'kernel', 'review', 'bad.json'], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error!.details.findings[0]).toMatchObject({ rule: 'index_rules', level: 'refuse' });
  });
});

describe('certen kernel create', () => {
  const ADI = 'acc://harbor.acme';
  /** A gateway for one identity whose kernels end in `state`. */
  async function gateway(state: 'deployed' | 'failed', publicKey: string) {
    const log: string[] = [];
    const kernels: Record<string, unknown>[] = [];
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : undefined;
      const path = req.url!.split('?')[0]!;
      const send = (status: number, b: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b)); };
      if (path === '/v1/identity/i1') return send(200, { id: 'i1', adi_url: ADI, key_page_url: `${ADI}/book/1`, status: 'active', kernels });
      if (path === '/v1/governance') {
        const op = body.operations[0];
        log.push(`${op.type} ${op.account_url.slice(ADI.length + 1)}`);
        const r = honestGovernance(op, ADI, { publicKey });
        return send(r.status, r.body);
      }
      if (path.startsWith('/v1/governance/')) return send(200, { status: 'submitted', tx_hash: 'cd'.repeat(32) });
      if (path === '/v1/identity/i1/kernels') {
        const k = { chain: body.chain, chain_id: 84532, account: body.account, control: body.control, state, ...(state === 'deployed' ? { address: K1 } : { reason: 'reverted' }) };
        kernels.push(k);
        log.push(`order ${body.chain}`);
        return send(202, k);
      }
      if (path === '/v1/kernel-accounts') return send(200, { data: [] });
      log.push(`unexpected ${req.method} ${path}`);
      return send(404, { error: path, code: 'NOT_FOUND' });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => { server.closeAllConnections(); server.close(); };
    return { log, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }
  const env = { CERTEN_API_KEY: 'ck_test_fictional' };
  async function withKey() {
    const home = newHome();
    const made = await certen(['--json', 'keys', 'generate', '--name', 'me', '--no-passphrase'], { home });
    expect(made.code, made.stderr).toBe(0);
    return { home, publicKey: readKeyFile(home, 'me').publicKey as string };
  }
  const create = ['--json', 'kernel', 'create', 'i1', '--chain', 'base-sepolia', '--sign-with', 'me', '--no-register'];
  const ORDER = ['create_data_account kernel', 'create_data_account control', 'order base-sepolia', 'write_data kernel', 'write_data control'];

  it('makes the data accounts, orders the contract and gives its address', async () => {
    const { home, publicKey } = await withKey();
    const g = await gateway('deployed', publicKey);
    const r = await certen(create, { home, apiUrl: g.url, env });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(envelope(r).data!.kernels).toMatchObject([{ chain: 'base-sepolia', state: 'deployed', address: K1, account: `${ADI}/kernel`, control: `${ADI}/control`, registered: false }]);
    expect(g.log).toEqual(ORDER);
  });
  it('one that is not deployed is a failure, said once, with how far each is and no address', async () => {
    const { home, publicKey } = await withKey();
    const g = await gateway('failed', publicKey);
    const r = await certen(create, { home, apiUrl: g.url, env });
    expect(r.code).toBe(1);
    const e = envelope(r).error!;
    expect(e).toMatchObject({ code: 'KERNELS_INCOMPLETE', details: { kernels: [{ state: 'failed', reason: 'reverted' }] } });
    expect(JSON.stringify(e)).not.toContain(K1);
  });
  it('refuses a time that is none before it asks anybody', async () => {
    const g = await gateway('deployed', '11'.repeat(32));
    const r = await certen([...create, '--timeout', '0'], { home: newHome(), apiUrl: g.url, env });
    expect([r.code === 0, envelope(r).error!.code, g.log]).toEqual([false, 'INVALID_ARGUMENT', []]);
  });
});
