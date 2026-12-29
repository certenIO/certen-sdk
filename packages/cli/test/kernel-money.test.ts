import { describe, it, expect, afterEach } from 'vitest';
import { certen, envelope } from './helpers/run-cli.js';
import { startStub, homeFor, WHO, type Stub, type Seen, type Reply } from './helpers/stub-gateway.js';

/**
 * `certen gas` and `certen quote <amount> <asset> --to` for an identity that pays from a kernel account (T-302). CERTEN pays the gas of its payments, so the
 * question is what the kernel account itself holds, read from the chain by its own address, and what a payment from it costs. Which account pays is decided as
 * `status` and `send` decide it.
 */
const KERNEL = `0x${'4b'.repeat(20)}`;
const ACCOUNT = `${WHO.adi}/kernel`;
const TO = '0x1111111111111111111111111111111111111111';
const BALANCE = `/v1/chains/base-sepolia/addresses/${KERNEL}/balance`;
const DRIP = `/v1/identity/${WHO.id}/chain-accounts/base-sepolia/drip`;
const kernelOf = (more: object = {}) => ({ chain: 'base-sepolia', chain_id: 84532, account: ACCOUNT, address: KERNEL, state: 'deployed', ...more });
const abstract = { chain_id: String(WHO.chainId), address: WHO.account, status: 'deployed' };
const SENT = {
  drip_id: 'd-1', identity_id: WHO.id, chain: 'base-sepolia', chain_id: 84532, address: KERNEL, kind: 'kernel', account: ACCOUNT, status: 'sent',
  tx_hash: `0x${'ab'.repeat(32)}`, amount: '0.01', symbol: 'ETH', explorer_url: `https://sepolia.basescan.org/tx/0x${'ab'.repeat(32)}`, note: 'sent',
};
const QUOTE = {
  estimate: true, evaluated_at: '2026-12-28T00:00:00Z', request: { chains: ['base-sepolia'], chain: 'base-sepolia', leg_count: 1, proof_class: null },
  checked: ['chain_enabled', 'price_book'], not_checked: ['kernel_accounts'],
  billing: { state: 'priced', enforcing: true, price: { sku: 'kernel.execute', total_usd: '1.250000', platform_fee_usd: '1.250000', gas_usd: '0.000000', max_total_usd: '1.250000' },
    funds: { state: 'ok', spendable_usd: '5.000000', remaining_usd: '3.750000', shortfall_usd: '0.000000', covered: true, gate: 'passes' } },
};

let stub: Stub | undefined;
afterEach(async () => { await stub?.close(); stub = undefined; });

interface Rig {
  kernels?: object[]; accounts?: object[]; chain?: string;
  /** The gateway takes payments there only from kernel accounts. */
  required?: boolean;
  /** What each reading of the kernel's balance answers; the last one stays. */
  holds?: (string | Reply)[];
  drip?: Reply;
}
async function serve(rig: Rig = {}): Promise<Stub> {
  const holds = rig.holds ?? ['0'];
  let reads = 0, dripped = false;
  stub = await startStub((r: Seen) => {
    if (r.path === '/v1/chains') {
      const row = (id: string, chainId: number, family: string) => ({ id, chainId, family, displayName: id, environment: 'testnet', status: 'live', enabled: true, contracts: {}, ...(rig.required ? { kernel: { partitions: ['bvn1'], required: true } } : {}) });
      return { body: { chains: [row('base-sepolia', 84532, 'evm'), row('midnight-preview', 0, 'midnight')] } };
    }
    if (r.method === 'GET' && r.path === `/v1/identity/${WHO.id}`) {
      return { body: { id: WHO.id, adi_url: WHO.adi, status: 'active', can_sign: true, key_page_url: WHO.keyPage, credit_balance: 500, chain_accounts: rig.accounts ?? [], kernels: rig.kernels ?? [kernelOf()],
        balances: rig.accounts ? [{ chain_id: WHO.chain, address: WHO.account, token: 'ETH', balance: '0' }] : [], created_at: '2026-12-28T00:00:00Z' } };
    }
    if (r.path === BALANCE) {
      const now = dripped ? '0.01' : holds[Math.min(reads++, holds.length - 1)]!;
      return typeof now === 'string' ? { body: { chain: 'base-sepolia', chain_id: 84532, address: KERNEL, balance: now, symbol: 'ETH', read_at: '2026-12-28T00:00:00Z' } } : now;
    }
    if (r.method === 'POST' && r.path === DRIP) { const a = rig.drip ?? { status: 200, body: SENT }; dripped = (a.body as any)?.status === 'sent'; return a; }
    if (r.method === 'POST' && r.path === '/v1/transaction/quote') return { body: QUOTE };
    return undefined;
  });
  return stub;
}
const run = (g: Stub, args: string[]) => certen(args, { home: homeFor(g.url), apiUrl: g.url });
const paths = (g: Stub) => g.calls().map((c) => `${c.method} ${c.path}`);
const drips = (g: Stub) => g.calls().filter((c) => c.path === DRIP);
const data = (r: { stdout: string; stderr: string }) => { const e = envelope(r as never) as any; return e.data ?? e.error.details; };

describe('gas, for a kernel account', () => {
  it('says that none is needed and what the account holds, read from the chain by its own address', async () => {
    const g = await serve({ holds: ['0.25'] });
    const r = await run(g, ['gas', '--json']);
    expect(r.code, r.stderr).toBe(0);
    expect(data(r)).toMatchObject({ identity_id: WHO.id, execution: 'kernel', kernel_account: KERNEL, account: ACCOUNT, gas_paid_by: 'certen', funded: true, chain: 'base-sepolia', address: KERNEL, balance: '0.25' });
    expect(data(r)).not.toHaveProperty('abstract_account');
    expect(paths(g)).toContain(`GET ${BALANCE}`);
    const said = await run(g, ['gas']);
    expect(said.stdout + said.stderr).toMatch(/kernel account of [^]*holds +0\.25 ETH[^]*CERTEN pays the gas/);
    expect(said.stdout + said.stderr).not.toMatch(/abstract account|anchoring|gas reserve/);
  });
  it('an empty one is no failure of its gas; for an amount it is short, and the plan is for the amount alone', async () => {
    const g = await serve();
    expect((await run(g, ['gas'])).code).toBe(0);
    const r = await run(g, ['gas', '--amount', '0.02', '--json']);
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_ACCOUNT_UNDERFUNDED', next: 'certen gas --chain base-sepolia --amount 0.02 --wait' });
    expect(data(r)).toMatchObject({ funded: false, balance: '0', minimum: '0.02', send: '0.02', satisfied: false, estimated: false, payment_uri: `ethereum:${KERNEL}@84532?value=20000000000000000` });
    expect(data(r).steps.join('\n')).toMatch(new RegExp(`Send at least 0\\.02 ETH to ${KERNEL}`));
    expect(data(r).steps.join('\n')).not.toMatch(/gas share|estimate|send the gas/);
    expect((await run(await serve({ holds: ['0.02'] }), ['gas', '--amount', '0.02'])).code).toBe(0); // the amount alone: nothing is held back for gas
  });
  it('--wait returns when the amount is there; without an amount, when anything is', async () => {
    for (const [args, holds] of [[['--amount', '0.02'], ['0', '0.01', '0.03']], [[], ['0', '0', '0.001']]] as [string[], string[]][]) {
      const g = await serve({ holds });
      const r = await run(g, ['gas', ...args, '--wait', '--poll-interval', '1s', '--json']);
      expect(r.code, r.stderr).toBe(0);
      expect(data(r)).toMatchObject({ funded: true, waited: true, balance: holds.at(-1) });
      expect(paths(g).filter((p) => p === `GET ${BALANCE}`)).toHaveLength(3);
      await g.close();
    }
  });
  it('--wait ends with what is there when nothing came', async () => {
    const r = await run(await serve({ holds: ['0.01'] }), ['gas', '--amount', '0.02', '--wait', '--timeout', '2s', '--poll-interval', '1s', '--json']);
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'FUNDS_WAIT_TIMEOUT', next: 'certen gas --chain base-sepolia --amount 0.02 --wait' });
    expect(data(r)).toMatchObject({ timed_out: true, balance: '0.01' });
  });
  it('--drip names the kernel account to the gateway, once, and only when the account is short', async () => {
    const g = await serve();
    const r = await run(g, ['gas', '--drip', '--yes', '--json']);
    expect(r.code, r.stderr).toBe(0);
    expect(drips(g)).toHaveLength(1);
    expect([new URLSearchParams(drips(g)[0]!.query).get('account'), drips(g)[0]!.raw]).toEqual([ACCOUNT, '']);
    expect(data(r)).toMatchObject({ funded: true, balance: '0.01', drip: { requested: true, status: 'sent', kind: 'kernel', address: KERNEL } });
    await g.close();
    for (const [holds, args] of [['0.001', []], ['0.5', ['--amount', '0.4']]] as [string, string[]][]) {
      const full = await serve({ holds: [holds] });
      expect((await run(full, ['gas', '--drip', '--yes', ...args])).code).toBe(0);
      expect(drips(full)).toHaveLength(0);
      await full.close();
    }
  });
  it('a drip that may have been sent, and one that is refused, end with the plan and no second request', async () => {
    let g = await serve({ drip: { status: 202, body: { ...SENT, status: 'unconfirmed', tx_hash: null } } });
    let r = await run(g, ['gas', '--drip', '--yes', '--json']);
    expect([r.code, envelope(r).error!.code, drips(g).length]).toEqual([1, 'DRIP_UNCONFIRMED', 1]);
    expect(data(r)).toMatchObject({ kernel_account: KERNEL, funded: false });
    await g.close();
    g = await serve({ drip: { status: 429, body: { error: 'one drip per identity', code: 'DRIP_LIMIT' } } });
    r = await run(g, ['gas', '--drip', '--yes', '--json']);
    expect([r.code, envelope(r).error!.code, drips(g).length]).toEqual([1, 'DRIP_LIMIT', 1]);
    expect(data(r).steps.join(' ')).toContain(KERNEL);
  });
  it('a balance that could not be read is said to be that, and never 0', async () => {
    const g = await serve({ holds: [{ status: 503, body: { error: 'the node did not answer', code: 'BALANCE_UNREADABLE' } }] });
    for (const more of [[], ['--amount', '1'], ['--drip', '--yes']]) {
      const r = await run(g, ['gas', ...more, '--json']);
      expect([r.code, envelope(r).error!.code, envelope(r).error!.retryable]).toEqual([1, 'GAS_UNREADABLE', true]);
      expect(r.stdout + r.stderr).not.toMatch(/holds 0|no such identity/);
    }
    expect(drips(g)).toHaveLength(0);
  });
  it('a wait goes on over a reading that failed, and ends at a rejected key', async () => {
    let g = await serve({ holds: ['0', { status: 503, body: { error: 'down', code: 'BALANCE_UNREADABLE' } }, '1'] });
    expect((await run(g, ['gas', '--wait', '--poll-interval', '1s'])).code).toBe(0);
    await g.close();
    g = await serve({ holds: ['0', { status: 401, body: { error: 'no', code: 'UNAUTHORIZED' } }] });
    expect(envelope(await run(g, ['gas', '--wait', '--poll-interval', '1s', '--json'])).error!.code).toBe('CREDENTIAL_REJECTED');
  });
  it('one that is not there yet, and one on Midnight, are said with the way on, and nothing is asked of the sponsor', async () => {
    let g = await serve({ kernels: [kernelOf({ state: 'pending', address: null })] });
    let r = await run(g, ['gas', '--drip', '--yes', '--json']);
    expect([r.code, envelope(r).error!.code, drips(g).length]).toEqual([1, 'KERNEL_ACCOUNT_PENDING', 0]);
    await g.close();
    g = await serve({ kernels: [kernelOf({ chain: 'midnight-preview', address: `0x${'5c'.repeat(32)}` })] });
    // A chain that is off by default is there once the gateway's list, which names it, was read.
    const on = { home: homeFor(g.url), apiUrl: g.url, env: { CERTEN_ENABLED_CHAINS: 'base-sepolia,midnight-preview' } };
    expect((await certen(['chains', '--refresh'], on)).code).toBe(0);
    for (const more of [[], ['--wait'], ['--drip', '--yes']]) {
      r = await certen(['gas', '--chain', 'midnight-preview', ...more, '--json'], on);
      expect([r.code, envelope(r).error!.code]).toEqual([1, 'GAS_UNREADABLE']);
      expect(envelope(r).error!.message).toMatch(/circuit "deposit"/);
    }
    expect(paths(g).some((p) => /drip|balance/.test(p))).toBe(false);
  });
});

describe('which account it is', () => {
  it('is the kernel account where the gateway takes no other or where it was asked for, and else the abstract one', async () => {
    const both = { accounts: [abstract], holds: ['1'] };
    for (const [rig, args, kernel] of [[{ ...both, required: true }, [], true], [both, ['--execution', 'kernel'], true], [both, [], false]] as [Rig, string[], boolean][]) {
      const g = await serve(rig);
      expect(data(await run(g, ['gas', ...args, '--json'])).address).toBe(kernel ? KERNEL : WHO.account);
      const q = await run(g, ['quote', '0.0001', 'ETH', '--to', TO, ...args]);
      expect(q.code, q.stderr).toBe(0);
      expect(g.calls().at(-1)!.body.execution).toBe(kernel ? 'kernel' : undefined);
      await g.close();
    }
  });
  it('an abstract account that the gateway takes no payment from is no place to send gas to', async () => {
    const g = await serve({ accounts: [abstract], kernels: [], required: true });
    const r = await run(g, ['gas', '--drip', '--yes', '--json']);
    expect([r.code, envelope(r).error!.code, drips(g).length]).toEqual([1, 'CHAIN_NOT_LINKED', 0]);
    expect(envelope(r).error!.next).toMatch(/^certen kernel create /);
    expect(r.stdout + r.stderr).not.toContain(WHO.account);
  });
});

describe('quote <amount> <asset> --to, for a kernel account', () => {
  it('asks what the payment costs that `send` would open, and creates nothing', async () => {
    const g = await serve();
    const r = await run(g, ['quote', '0.0001', 'ETH', '--to', TO]);
    expect(r.code, r.stderr).toBe(0);
    expect(g.calls().at(-1)!.path).toBe('/v1/transaction/quote');
    expect(g.calls().at(-1)!.body).toEqual({ execution: 'kernel', identity_id: WHO.id, intent: { legs: [{ chain: 'base-sepolia', fromAddress: KERNEL, toAddress: TO, amount: '0.0001' }] } });
    expect(g.calls().filter((c) => c.method !== 'GET')).toHaveLength(1);
    expect(r.stdout + r.stderr).toMatch(new RegExp(`from +${WHO.adi.replace(/[.]/g, '\\.')} +-> +${KERNEL} \\(kernel account\\)[^]*about \\$1\\.25[^]*AN ESTIMATE[^]*NOT checked: kernel_accounts`));
  });
  it('one that is not there yet has no sender to quote', async () => {
    const g = await serve({ kernels: [kernelOf({ state: 'pending', address: null })] });
    const r = await run(g, ['quote', '0.0001', 'ETH', '--to', TO, '--json']);
    expect([r.code, envelope(r).error!.code]).toEqual([1, 'KERNEL_ACCOUNT_PENDING']);
    expect(paths(g)).not.toContain('POST /v1/transaction/quote');
  });
});
