import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ADI, honestKernel, KERNEL } from '../../sdk/test/helpers/honest-kernel.js';
import { certen, envelope, newHome } from './helpers/run-cli.js';

/**
 * `certen call` from a kernel account names the effect of the call. The gateway refuses one that names none (422 EFFECT_REQUIRED, its rule is
 * in the stand-in), and `call` had no way to name it: every one failed.
 */
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const TO = `0x${'11'.repeat(20)}`;
const OTHER = `0x${'22'.repeat(20)}`;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const DATA = `0x${'5a'.repeat(32)}`;
const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function gateway(account: 'kernel' | 'old' = 'kernel') {
  const seen: { what: string; body: any }[] = [];
  const s = http.createServer(async (q, r) => {
    let raw = '';
    for await (const c of q) raw += c;
    const path = q.url!.split('?')[0]!;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ what: `${q.method} ${path}`, body });
    const send = (status: number, b: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    const kernel = { chain: 'base-sepolia', chain_id: 84532, account: `${ADI}/kernel`, control_account: `${ADI}/control`, address: KERNEL, kernel: KERNEL, state: 'deployed' };
    const old = { chain_id: '84532', address: OTHER, status: 'deployed' };
    if (path === `/v1/identity/${ID}`) return send(200, { id: ID, adi_url: ADI, key_page_url: `${ADI}/book/1`, status: 'active', can_sign: true, credit_balance: 500, chain_accounts: account === 'old' ? [old] : [], kernels: account === 'old' ? [] : [kernel] });
    if (path === '/v1/chains') return send(200, { chains: [{ id: 'base-sepolia', chainId: 84532, family: 'evm', displayName: 'Base Sepolia', environment: 'testnet', explorer: 'https://x', status: 'live', contracts: {}, enabled: true, kernel: { partitions: ['bvn1'], required: account === 'kernel' } }] });
    if (path.endsWith('/balance')) return send(200, { balance: '1', currency: 'USD', available_usd: '5', spendable_usd: '5', status: 'active' });
    if (path.includes('kernel')) return send(200, { data: [kernel] });
    if (path === '/v1/transaction') { const a = await honestKernel(body); return send(a.status, a.body); }
    if (path.endsWith('/signature')) return send(200, { status: 'submitted' });
    return send(404, { error: 'x', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  const apiUrl = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const at = { home: newHome(), apiUrl, env: { CERTEN_API_KEY: 'ck_test_fictional' } };
  await certen(['--json', 'keys', 'generate', '--name', 'dev', '--no-passphrase'], at);
  const call = (...more: string[]) => certen(['--json', 'call', '--identity', ID, '--chain', 'base-sepolia', '--to', TO, '--fn', 'poke()', '--accumulate-rpc', `${apiUrl}/v3`, ...more], at);
  return { seen, at, call, opened: () => seen.filter((e) => e.what === 'POST /v1/transaction').map((e) => e.body.intent.legs[0].contractCall) };
}
const SIGN = ['--sign-with', 'dev', '--yes', '--no-wait'];

describe('certen call from a kernel account', () => {
  it('without an event is refused before anything is opened or signed, with a line that shows how to name one', async () => {
    const g = await gateway();
    for (const more of [SIGN, ['--dry-run'], [...SIGN, '--expect', `${TO}:`], [...SIGN, '--expect', `:${TRANSFER}`]].map((m) => m.includes('--expect') ? m.map((x) => (x === '--no-wait' ? '--wait' : x)) : m)) {
      const r = await g.call(...more);
      expect([r.code, envelope(r).error?.code], r.stderr).toEqual([2, 'EFFECT_REQUIRED']);
      expect(envelope(r).error!.message).toContain("--expect-event 'Paid(bytes32,address)'");
      expect(envelope(r).error!.message).toContain(TO);
    }
    expect(g.seen.filter((e) => e.what.startsWith('POST /v1/transaction'))).toEqual([]);
  }, 120_000);
  it('with --execution kernel it is refused without any request', async () => {
    const g = await gateway();
    const r = await g.call('--execution', 'kernel', ...SIGN);
    expect([r.code, envelope(r).error?.code, g.seen]).toEqual([2, 'EFFECT_REQUIRED', []]);
  }, 60_000);
  it.each([
    ['a signature', ['--expect-event', 'Transfer(address,address,uint256)'], [{ contract: TO, topic0: TRANSFER }]],
    ['a topic', ['--expect-event', TRANSFER], [{ contract: TO, topic0: TRANSFER }]],
    ['another contract, and the hash of the data', ['--expect-event', `${OTHER}:Transfer(address,address,uint256):${DATA}`], [{ contract: OTHER, topic0: TRANSFER, dataHash: DATA }]],
    ['two of them', ['--expect-event', TRANSFER, '--expect-event', `${OTHER}:${TRANSFER}`], [{ contract: TO, topic0: TRANSFER }, { contract: OTHER, topic0: TRANSFER }]],
  ])('%s goes to the gateway, which takes it, and it is signed', async (_n, more, expected) => {
    const g = await gateway();
    const r = await g.call(...more, ...SIGN);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(g.opened().map((c) => c.expectedEvents)).toEqual([expected]);
    expect(g.seen.filter((e) => e.what.endsWith('/signature'))).toHaveLength(1);
    expect(r.stderr).toContain(TRANSFER);
  }, 60_000);
  it('--expect with a contract and an event names one too, once', async () => {
    const g = await gateway();
    await g.call('--expect', `${TO}:${TRANSFER}`, '--expect-event', TRANSFER, '--sign-with', 'dev', '--yes', '--wait', '--timeout', '1s', '--poll-interval', '0.2');
    await g.call('--expect', `${OTHER}:${TRANSFER}:${DATA}`, '--sign-with', 'dev', '--yes', '--wait', '--timeout', '1s', '--poll-interval', '0.2');
    expect(g.opened().map((c) => c.expectedEvents)).toEqual([[{ contract: TO, topic0: TRANSFER }], [{ contract: OTHER, topic0: TRANSFER }]]);
  }, 60_000);
  it.each([
    ['Transfer'], ['Transfer(address,uint)'], ['0x1234'], [`${OTHER}:`], [`${TRANSFER}:0x12`], [`${TRANSFER}:0x${'00'.repeat(32)}`], [`${TRANSFER}:${DATA}:x`], [`0x${'00'.repeat(20)}:${TRANSFER}`],
  ])('--expect-event %s is refused before any request', async (value) => {
    const g = await gateway();
    const r = await g.call('--expect-event', value, ...SIGN);
    expect([r.code, envelope(r).error?.code, g.seen]).toEqual([2, 'INVALID_EXPECT_EVENT', []]);
  }, 60_000);
  it('tx create --intent with a call that names none is refused the same way', async () => {
    const g = await gateway();
    const intent = (expectedEvents?: object[]) => JSON.stringify({ legs: [{ chain: 'base-sepolia', fromAddress: KERNEL, contractCall: { target: TO, functionSignature: 'poke()', args: [], value: '0', expectedEvents } }] });
    const create = (i: string) => certen(['--json', 'tx', 'create', '--execution', 'kernel', '--identity', ID, '--intent', i, ...SIGN], g.at);
    const r = await create(intent());
    expect([r.code, envelope(r).error?.code, g.opened()]).toEqual([2, 'EFFECT_REQUIRED', []]);
    expect((await create(intent([{ contract: TO, topic0: TRANSFER }]))).code).toBe(0);
  }, 60_000);
});

describe('certen call from an old account', () => {
  it('asks for no event and sends what it always sent; one that is named goes along', async () => {
    const g = await gateway('old');
    const dry = async (...more: string[]) => envelope(await g.call('--dry-run', ...more)).data!.contract_call;
    const plain = { target: TO, functionSignature: 'poke()', args: [], value: '0' };
    expect(await dry()).toEqual(plain);
    expect(await dry('--expect', `${TO}:${TRANSFER}`, '--wait')).toEqual(plain);
    expect(await dry('--expect-event', TRANSFER)).toEqual({ ...plain, expectedEvents: [{ contract: TO, topic0: TRANSFER }] });
  }, 60_000);
});
