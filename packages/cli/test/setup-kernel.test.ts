import { describe, it, expect, afterEach } from 'vitest';
import { startSetupGateway, FAKE, type SetupGateway, type SetupGatewayOptions } from './helpers/setup-gateway.js';
import { certen, envelope, newHome, readConfig } from './helpers/run-cli.js';

/** `setup`, `status` and `send` against a gateway that takes new payments only from kernel accounts: the built CLI, a throwaway home, real signatures. */

let gw: SetupGateway | undefined;
afterEach(async () => { await gw?.close(); gw = undefined; });
const gateway = async (o: SetupGatewayOptions = {}) => (gw = await startSetupGateway({ kernelsAfterReads: 1, ...o }));
const NEW = ['--json', 'setup', '--yes', '--no-passphrase', '--new-account', '--org-name', 'acme', '--name', 'probe', '--no-keyring', '--poll-interval', '0.1'];
const TO = '0x1111111111111111111111111111111111111111';
const check = (r: any, name: string) => r.checks.find((c: any) => c.name === name);

describe('a gateway that takes only kernel accounts', () => {
  it('setup makes the identity without linking a chain, opens and registers the account, and is ready without gas', async () => {
    const g = await gateway();
    const home = newHome();
    const r = await certen(NEW, { home, apiUrl: g.url });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const d = envelope(r).data!;
    expect(g.state.lastCreateBody!.chains).toEqual([]);
    expect(d.readiness.context).toMatchObject({ kernel_account: FAKE.kernel, abstract_account: null });
    expect(check(d.readiness, 'chain')).toMatchObject({ status: 'ok', data: { kernel_account: FAKE.kernel, account: 'acc://probe.acme/kernel' } });
    expect(check(d.readiness, 'gas')).toMatchObject({ status: 'ok', data: { gas_paid_by: 'certen' } });
    expect(d.steps.map((s: any) => [s.step, s.status])).toContainEqual(['kernel account', 'created']);
    expect(d.next_command).toContain('--execution kernel');
    expect(readConfig(home).profiles.default).toMatchObject({ key: 'dev', chain: 'base-sepolia' });

    // Again: nothing is opened, written or registered a second time.
    const before = g.calls.length;
    const again = await certen(['--json', 'setup', '--yes', '--no-keyring'], { home, apiUrl: g.url });
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(envelope(again).data!.steps.map((s: any) => [s.step, s.status])).toContainEqual(['kernel account', 'skipped']);
    expect(g.calls.slice(before).filter((c) => c.method === 'POST' && !c.path.startsWith('/acc/'))).toEqual([]);

    // status and send find the account by themselves.
    const status = await certen(['--json', 'status', '--amount', '0.0001'], { home, apiUrl: g.url });
    expect(status.code).toBe(1);
    expect(envelope(status).error!.details.readiness.first_blocker).toMatchObject({ name: 'gas', code: 'KERNEL_ACCOUNT_UNDERFUNDED', data: { shortfall: '0.0001' } });
    const poor = await certen(['--json', 'send', '0.0001', 'ETH', '--to', TO, '--yes'], { home, apiUrl: g.url });
    expect([poor.code, envelope(poor).error!.code, g.count('POST /v1/transaction')]).toEqual([1, 'NOT_READY', 0]);
    g.fund();
    const sent = await certen(['--json', 'send', '0.0001', 'ETH', '--to', TO, '--yes', '--no-wait'], { home, apiUrl: g.url });
    expect(g.count('POST /v1/transaction'), sent.stdout + sent.stderr).toBe(1);
    expect(g.count('POST /v1/transaction/intent-1/signature'), sent.stdout + sent.stderr).toBe(1);
    const asked = g.calls.find((c) => c.path === '/v1/transaction')!.body as any;
    expect(asked).toMatchObject({ execution: 'kernel', intent: { legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '0.0001', fromAddress: FAKE.kernel }] } });
  }, 120_000);

  it('an account nobody pays for is not ready; the command it names, or setup again, registers it and opens nothing new', async () => {
    const g = await gateway({ kernelsAfterReads: 0 });
    const home = newHome();
    expect((await certen(NEW, { home, apiUrl: g.url })).code).toBe(0);
    g.state.payers.length = 0;
    const status = await certen(['--json', 'status'], { home, apiUrl: g.url });
    const first = envelope(status).error!.details.readiness.first_blocker;
    expect([status.code, first.name, first.code]).toEqual([1, 'chain', 'KERNEL_NOT_REGISTERED']);
    expect(first.fix.command).toBe(`certen kernel create ${readConfig(home).identities[0].id} --chain base-sepolia --sign-with dev`);
    const creates = () => g.calls.filter((c) => (c.body as any)?.operations?.[0]?.type === 'create_data_account' && c.status === 201).length;
    const made = creates();
    const again = await certen(['--json', 'setup', '--yes', '--no-keyring', '--poll-interval', '0.1'], { home, apiUrl: g.url });
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect([made, g.state.payers.length, creates() - made, g.count('POST /v1/identity')]).toEqual([2, 1, 0, 1]);
  }, 120_000);
});

it('init links no chain there and says which command opens the account', async () => {
  const g = await gateway();
  const home = newHome();
  const r = await certen(['init', '--yes', '--name', 'probe', '--poll-interval', '0.1'], { home, apiUrl: g.url, env: { CERTEN_API_KEY: (g.state.acceptedKeys.add('ck_test_fictional'), 'ck_test_fictional') } });
  expect(r.code, r.stdout + r.stderr).toBe(0);
  expect(g.state.lastCreateBody!.chains).toEqual([]);
  expect(r.stdout).toContain('`certen setup` opens yours');
}, 60_000);
