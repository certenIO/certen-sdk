/**
 * `certen kernel build` and `certen kernel review`. The node is an in-process JSON-RPC fake (the CLI runs as an async child process);
 * FICTIONAL kernels and verifiers, no release is real.
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { certen, envelope, newHome } from './helpers/run-cli.js';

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
