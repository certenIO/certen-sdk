import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyZkevFile } from '@certen.io/sdk/verify';
import { afterEach, describe, expect, it } from 'vitest';
import { honestKernel, ADI, KERNEL } from '../../sdk/test/helpers/honest-kernel.js';
import { certen, envelope, newHome, standIns } from './helpers/run-cli.js';

/** `certen receipt` of a payment from a kernel account: the built CLI, real evidence of 7c69d584 (leg 0 of 4 on Base Sepolia). */
const FILE = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const TX0 = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

async function gateway(o: { status?: string; evidence?: boolean; closed?: boolean; file?: Buffer; tx?: string; env?: Record<string, string> } = {}) {
  const [file, TX] = [o.file ?? FILE, o.tx ?? TX0];
  const SHA = createHash('sha256').update(file).digest('hex');
  let reads = 0;
  const shared: string[] = [];
  const asked: string[] = [];
  const s = http.createServer((q, r) => {
    const path = q.url!.split('?')[0]!;
    asked.push(`${q.method} ${path}`);
    const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    if (path.endsWith(SHA)) return send(200, file);
    if (path === `/v1/transaction/${ID}/evidence/share`) { shared.push(path); return send(201, { share: { id: 's1', token: 'cps_t', expires_at: '2027-01-01T00:00:00Z' }, url: 'https://gw.example/v1/proof/shared/cps_t' }); }
    if (path === `/v1/transaction/${ID}/evidence`) return o.evidence === false ? send(404, { error: 'x', code: 'KERNEL_EVIDENCE_NOT_FOUND' }) : send(200, { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] });
    if (path === `/v1/transaction/${ID}`) {
      return send(200, { intent_id: ID, identity_id: 'i1', execution_mode: 'kernel', status: o.status ?? 'completed', ...(o.closed ? { completed_at: ++reads > 2 ? '2026-12-20T10:00:00Z' : null, evidence_url: null } : {}), proof_id: null, accum_tx_hash: TX, created_at: '2026-12-01T00:00:00Z',
        destination: { chain_id: 84532, tx_hash: `0x${'33'.repeat(32)}`, settlement: 'success', source: 'outcome_service' }, legs: [{ leg_index: 0, chain_id: 84532, outcome: 'executed', execute_tx: `0x${'33'.repeat(32)}` }] });
    }
    return send(404, { error: 'x', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  const apiUrl = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const home = newHome();
  return { shared, asked, home, run: (args: string[]) => certen(args, { home, apiUrl, env: { CERTEN_API_KEY: 'ck_test_fictional', ...o.env } }) };
}

describe('certen receipt of a kernel payment', () => {
  it('shows each leg with what is not established about it, and whose word the recorded transaction is', async () => {
    const g = await gateway();
    const r = await g.run(['receipt', ID, '--explain']);
    expect(r.code, r.stderr).toBe(4);
    expect(r.stdout).toMatch(/leg 0 on base-sepolia: NOT ESTABLISHED, block_authentication[^\n]*the gateway names 0x3333[0-9a-f]+, not checked/);
    expect(r.stdout).toContain("as recorded by CERTEN's outcome service; not verified");
    expect(r.stdout).not.toMatch(/validators|NO EVIDENCE/);
    expect(r.stdout).toContain(`Next: certen receipt ${ID} --rpc`);
  });
  it('says pending, exit 4, while the evidence is not there', async () => {
    const g = await gateway({ status: 'executed', evidence: false });
    const r = await g.run(['--json', 'receipt', ID]);
    expect([r.code, envelope(r).data!.receipt.verdict, envelope(r).data!.receipt.proof.legs[0].verdict]).toEqual([4, 'pending', 'pending']);
    const share = await g.run(['--json', 'receipt', ID, '--share']);
    expect([share.code, envelope(share).error!.code, g.shared]).toEqual([1, 'NOTHING_TO_SHARE', []]);
  });
  it('watch ends when the gateway has closed it at executed, and exits 5 where no evidence came', async () => {
    const g = await gateway({ status: 'executed', evidence: false, closed: true });
    const r = await g.run(['watch', ID, '--poll-interval', '0.05', '--timeout', '30s']);
    expect(r.code, r.stderr).toBe(5);
    expect(`${r.stdout}${r.stderr}`).toContain('The gateway has closed it: no record on Accumulate will come. Its evidence is not there yet.');
  });
  it('watch ends in exit 0 when every leg of the payment is proven, and says so to a person and to a machine', async () => {
    const file = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-cfdc0555.json', import.meta.url));
    const releaseList = fileURLToPath(new URL('../../verify/test/fixtures/zk/release-lists/test-only-two-releases.json', import.meta.url));
    const v = await verifyZkevFile(file, { trustedBlocks: [], releaseList: JSON.parse(readFileSync(releaseList, 'utf8')) });
    const at = JSON.parse(file.toString());
    const hash = String((at.core ?? at).leg.txHash).slice(2);
    const g = await gateway({ file, tx: hash, env: standIns({ releaseList }) });
    const n = await node(v.blocks);
    const plain = await g.run(['watch', ID, '--rpc', n, '--transaction', hash]);
    expect(plain.code, plain.stdout + plain.stderr).toBe(0);
    expect(plain.stdout).toContain('VERIFIED');
    expect(plain.stdout + plain.stderr).not.toContain('Waiting');
    const json = await g.run(['--json', 'watch', ID, '--rpc', n]);
    const { receipt } = envelope(json).data!;
    expect([json.code, receipt.verdict, receipt.gaps, receipt.ids.accumulate_tx_hash, receipt.proof.tied_by], json.stderr).toEqual([0, 'verified', [], hash, 'signed']);
    expect(g.asked).toEqual(expect.arrayContaining([`GET /v1/transaction/${ID}`, `GET /v1/transaction/${ID}/evidence`]));
  }, 120_000);
  it('--share makes the link to the evidence, by the intent', async () => {
    const g = await gateway();
    const r = await g.run(['--json', 'receipt', ID, '--share']);
    expect(envelope(r).data!.share, r.stdout).toEqual({ url: 'https://gw.example/v1/proof/shared/cps_t', expires_at: '2027-01-01T00:00:00Z' });
    expect(g.shared).toHaveLength(1);
  });
});

/** The gateway names the transaction of an intent; whose order it is has to come from this side. A node vouches for the blocks of cfdc0555, one leg, so that nothing else is missing. */
describe('certen receipt binds a kernel payment to the transaction that was signed', () => {
  const other = 'ab'.repeat(32);
  it('the hash that was given is kept, and another one that the gateway names fails, also for watch and on the next look', async () => {
    const g = await gateway();
    const first = await g.run(['--json', 'receipt', ID, '--transaction', other]);
    const seen = envelope(first).data!.receipt;
    expect([first.code, seen.verdict, seen.ids.accumulate_tx_hash, seen.ids.accumulate_tx_source]).toEqual([1, 'failed', other, 'signed']);
    const again = await g.run(['--json', 'receipt', ID, '--refresh']);
    expect([again.code, envelope(again).data!.receipt.ids.accumulate_tx_hash]).toEqual([1, other]);
    const watch = await g.run(['--json', 'watch', ID]);
    expect([watch.code, envelope(watch).data!.receipt.verdict]).toEqual([1, 'failed']);
    const conflict = await g.run(['--json', 'receipt', ID, '--transaction', TX0]);
    expect([conflict.code, envelope(conflict).error!.code]).toEqual([2, 'CONFLICTING_FLAGS']);
    for (const args of [['--transaction', 'abc'], ['--transaction', other, '--offline']]) expect((await g.run(['receipt', ID, ...args])).code).toBe(2);
  }, 120_000);
  it.each([
    ['send', ['send', '0.001', 'ETH', '--to', `0x${'11'.repeat(20)}`, '--chain', 'base-sepolia']],
    ['call', ['call', '--to', `0x${'11'.repeat(20)}`, '--fn', 'poke()', '--expect-event', 'Poked()', '--chain', 'base-sepolia']],
    // These answer with the transaction and save no receipt.
    ['call --json', ['--json', 'call', '--to', `0x${'11'.repeat(20)}`, '--fn', 'poke()', '--expect-event', 'Poked()', '--chain', 'base-sepolia', '--wait']],
    ['tx create', ['--json', 'tx', 'create', '--from-chain', 'base-sepolia', '--to-chain', 'base-sepolia', '--execution', 'kernel', '--to', `0x${'11'.repeat(20)}`, '--amount', '0.001', '--wait']],
  ])('what %s signed is what its end is held to, when the gateway names another transaction', async (_n, args) => {
    const w = await signing();
    Object.assign(w.now, { names: other, status: 'completed' });
    const { at } = w;
    const r = await w.pay(args);
    const { signed } = w.now;
    expect(signed, r.stdout + r.stderr).toMatch(/^[0-9a-f]{64}$/);
    if (args[0] === '--json') {
      expect(r.code, r.stdout + r.stderr).toBe(1);
      expect(r.stderr).toContain(`the one that was signed here is ${signed}`);
      return;
    }
    const saved = await certen(['--json', 'receipt', ID, '--offline'], at);
    const seen = envelope(saved).data?.receipt;
    expect([r.code, seen?.verdict, seen?.ids.accumulate_tx_hash, seen?.ids.accumulate_tx_source], r.stdout + r.stderr).toEqual([1, 'failed', signed, 'signed']);
  }, 120_000);
  it.each([
    ['call', CALL], ['call --json', ['--json', ...CALL]], ['tx create', ['--json', ...CREATE]], ['send', SEND],
  ])('what %s signed is known to a later watch and receipt after --no-wait', async (_n, args) => {
    const w = await signing();
    const r = await w.pay([...args, '--no-wait']);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const seen = async (cmd: string[]) => { const x = await certen(['--json', ...cmd], w.at); return { code: x.code, receipt: envelope(x).data?.receipt, stderr: x.stderr }; };
    const offline = await seen(['receipt', ID, '--offline']);
    expect([offline.receipt?.verdict, offline.receipt?.ids.accumulate_tx_hash, offline.receipt?.ids.accumulate_tx_source, offline.receipt?.request?.to]).toEqual(['pending', w.now.signed, 'signed', `0x${'11'.repeat(20)}`]);
    if (_n !== 'send') expect(offline.receipt?.status.gateway_status).toBe('submitted');
    w.now.status = 'completed';
    for (const cmd of [['watch', ID], ['receipt', ID], ['receipt', ID, '--refresh']]) {
      const x = await seen(cmd);
      expect([x.receipt?.ids.accumulate_tx_hash, x.receipt?.ids.accumulate_tx_source, x.receipt?.gaps.some((g: { code: string }) => g.code === 'PAYMENT_NOT_TIED')], x.stderr).toEqual([w.now.signed, 'signed', false]);
      expect(x.receipt?.verdict).not.toBe('failed');
    }
    w.now.names = other;
    const lie = await seen(['receipt', ID, '--refresh']);
    expect([lie.code, lie.receipt?.verdict]).toEqual([1, 'failed']);
  }, 120_000);
  it.each([['call', CALL], ['call --json', ['--json', ...CALL, '--wait']], ['tx create', ['--json', ...CREATE, '--wait']], ['send', SEND]])('what %s signed is kept when the wait runs out, and when the answer to the signature is lost', async (_n, args) => {
    for (const lost of [false, true]) {
      const w = await signing();
      w.now.lost = lost;
      const r = await w.pay([...args, '--timeout', '1s', '--poll-interval', '0.2']);
      expect(r.code, r.stdout + r.stderr).not.toBe(0);
      const got = envelope(await certen(['--json', 'receipt', ID, '--offline'], w.at)).data?.receipt;
      expect([got?.verdict, got?.ids.accumulate_tx_hash, got?.ids.accumulate_tx_source], r.stderr).toEqual(['pending', w.now.signed, 'signed']);
    }
  }, 120_000);
  it('a receipt that cannot be saved does not stop the signature', async () => {
    const w = await signing();
    mkdirSync(join(w.at.home, '.certen'), { recursive: true });
    writeFileSync(join(w.at.home, '.certen', 'receipts'), 'a file where the folder belongs');
    const r = await w.pay(['--json', ...CALL, '--no-wait']);
    expect([r.code, w.now.submitted], r.stdout + r.stderr).toEqual([0, 1]);
    expect(r.stderr).toContain(w.now.signed);
    expect(r.stderr).toMatch(/could not be saved.*--transaction/s);
  }, 120_000);
  it('a receipt that an older certen saved without the hash is said to be one, and is not failed', async () => {
    const g = await gateway();
    const n = await node((await verifyZkevFile(FILE, { trustedBlocks: [] })).blocks);
    await g.run(['--json', 'receipt', ID, '--rpc', n]);
    const file = join(g.home, '.certen', 'receipts', `${ID}.json`);
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.ids.accumulate_tx_source;
    delete old.proof.tied_by;
    old.gaps = [];
    const leg = { kind: 'contract_call', chain: 'base-sepolia', chain_id: 84532, identity_id: ID, adi_url: null, from: null, to: null, amount: null, asset: null, contract_call: null };
    for (const cmd of ['receipt', 'watch']) {
      writeFileSync(file, JSON.stringify({ ...old, request: leg }));
      const r = await g.run([cmd, ID, '--rpc', n]);
      expect([r.code, /older certen.*did not record.*signed/s.test(r.stderr), r.stderr.includes('--transaction <hash>')], r.stdout + r.stderr).toEqual([4, true, true]);
      expect(r.stdout).not.toContain('FAILED');
    }
    // With the hash there is nothing to say.
    writeFileSync(file, JSON.stringify({ ...old, request: leg }));
    expect((await g.run(['receipt', ID, '--rpc', n, '--transaction', TX0])).stderr).not.toContain('older certen');
  }, 120_000);
  it('evidence that holds names the gap and the way to settle it, and the hash settles it for good', async () => {
    const v = await verifyZkevFile(FILE, { trustedBlocks: [] });
    const g = await gateway();
    const n = await node(v.blocks);
    const loose = await g.run(['receipt', ID, '--rpc', n]);
    expect(loose.code, loose.stdout).toBe(4);
    expect(loose.stdout).toMatch(/Proof     PARTIAL:/);
    expect(loose.stdout).toMatch(/The gateway named this transaction.*nothing here ties it to your order/);
    expect(loose.stdout).toContain(`Next: certen receipt ${ID} --transaction <the hash that you signed>`);
    const again = await g.run(['--json', 'receipt', ID, '--rpc', n]);
    expect([again.code, envelope(again).data!.receipt.verdict]).toEqual([4, 'partial']);
    const mine = await g.run(['--json', 'receipt', ID, '--rpc', n, '--transaction', TX0]);
    const seen = envelope(mine).data!.receipt;
    // Three of the four legs have no evidence here, so it stays partial, for that reason alone.
    expect([mine.code, seen.proof.tied_by, seen.gaps.map((x: { code: string }) => x.code)], mine.stdout).toEqual([4, 'signed', ['PROOF_LAYER_NOT_ESTABLISHED']]);
    const later = envelope(await g.run(['--json', 'receipt', ID, '--rpc', n])).data!.receipt;
    expect([later.proof.tied_by, later.ids.accumulate_tx_source]).toEqual(['signed', 'signed']);
  }, 120_000);
});

const CALL = ['call', '--to', `0x${'11'.repeat(20)}`, '--fn', 'poke()', '--expect-event', 'Poked()', '--chain', 'base-sepolia'];
const SEND = ['send', '0.001', 'ETH', '--to', `0x${'11'.repeat(20)}`, '--chain', 'base-sepolia'];
const CREATE = ['tx', 'create', '--from-chain', 'base-sepolia', '--to-chain', 'base-sepolia', '--execution', 'kernel', '--to', `0x${'11'.repeat(20)}`, '--amount', '0.001'];

/** A gateway that takes a payment from a kernel account, and a home with a key. `now` is what it says and what it saw. */
async function signing() {
  const now = { signed: '', names: null as string | null, status: 'anchoring', lost: false, submitted: 0 };
  const s = http.createServer(async (q, r) => {
    let raw = '';
    for await (const c of q) raw += c;
    const path = q.url!.split('?')[0]!;
    const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const kernel = { chain: 'base-sepolia', chain_id: 84532, account: `${ADI}/kernel`, control_account: `${ADI}/control`, address: KERNEL, kernel: KERNEL, state: 'deployed' };
    if (path === `/v1/identity/${ID}`) return send(200, { id: ID, adi_url: ADI, key_page_url: `${ADI}/book/1`, status: 'active', can_sign: true, credit_balance: 500, chain_accounts: [], kernels: [kernel] });
    if (path === '/v1/chains') return send(200, { chains: [{ id: 'base-sepolia', chainId: 84532, family: 'evm', displayName: 'Base Sepolia', environment: 'testnet', explorer: 'https://x', status: 'live', contracts: {}, enabled: true, kernel: { partitions: ['bvn1'], required: true } }] });
    if (path.endsWith('/balance')) return send(200, { balance: '1', currency: 'USD', available_usd: '5', spendable_usd: '5', status: 'active' });
    if (path.includes('kernel')) return send(200, { data: [kernel] });
    if (path === '/v1/transaction' && q.method === 'POST') {
      const a = await honestKernel(JSON.parse(raw));
      if (!a.body.signing_data) return send(a.status, a.body);
      now.signed = a.body.signing_data.transaction_hash;
      return send(a.status, { ...a.body, intent_id: ID });
    }
    if (path.endsWith('/signature')) { now.submitted += 1; return now.lost ? send(500, { error: 'x', code: 'INTERNAL_ERROR' }) : send(200, { status: 'submitted' }); }
    if (path === `/v1/transaction/${ID}`) return send(200, { intent_id: ID, identity_id: ID, execution_mode: 'kernel', status: now.status, proof_id: null, accum_tx_hash: now.names ?? now.signed, created_at: '2026-12-20T10:00:00Z', legs: [] });
    return send(404, { error: 'x', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  const apiUrl = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const at = { home: newHome(), apiUrl, env: { CERTEN_API_KEY: 'ck_test_fictional', ...o.env } };
  await certen(['--json', 'keys', 'generate', '--name', 'dev', '--no-passphrase'], at);
  // The node is named here for `call` too: without it `call` reads the public one.
  const pay = (args: string[]) => certen([...args, '--identity', ID, '--sign-with', 'dev', '--yes', ...(args.includes('create') ? [] : ['--accumulate-rpc', `${apiUrl}/v3`])], at);
  return { now, at, apiUrl, pay };
}

/** A node of Base Sepolia that has these blocks, all final. */
async function node(blocks: readonly { number: string; hash: string }[]): Promise<string> {
  const s = http.createServer(async (q, r) => {
    let raw = '';
    for await (const c of q) raw += c;
    const { method, params, id } = JSON.parse(raw);
    const b = blocks.find((x) => BigInt(x.number) === (/^0x/.test(params[0]) ? BigInt(params[0]) : -1n));
    r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x14a34' : { hash: b?.hash ?? `0x${'01'.repeat(32)}`, number: params[0] === 'finalized' ? '0x7fffffff' : params[0], receiptsRoot: `0x${'00'.repeat(32)}` } }));
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
