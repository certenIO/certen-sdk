import { describe, it, expect, afterEach } from 'vitest';
import { startSetupGateway, FAKE, type SetupGateway, type SetupGatewayOptions } from './helpers/setup-gateway.js';
import { certen, envelope, newHome, readConfig } from './helpers/run-cli.js';

/** `setup`, `status` and `send` against a gateway that takes new payments only from kernel accounts: the built CLI, a throwaway home, real signatures. */

let gw: SetupGateway | undefined;
afterEach(async () => { await gw?.close(); gw = undefined; });
const gateway = async (o: SetupGatewayOptions = {}) => (gw = await startSetupGateway({ kernelsAfterReads: 1, ...o }));
/** The person's own Accumulate node, named: without it the public one would be read, never the one that the gateway names. */
const node = () => ['--accumulate-rpc', `${gw!.url}/acc/v3`];
const NEW = ['--json', 'setup', '--yes', '--no-passphrase', '--new-account', '--org-name', 'acme', '--name', 'probe', '--no-keyring', '--poll-interval', '0.1'];
const CONTROL = ['--control-sign-with', 'c1', '--control-key', 'c2'];
/** A home that holds two keys for the control key book. */
const home2 = async () => {
  const home = newHome();
  for (const name of ['c1', 'c2']) expect((await certen(['--json', 'keys', 'generate', '--name', name, '--no-passphrase'], { home })).code).toBe(0);
  return home;
};
const TO = '0x1111111111111111111111111111111111111111';
const check = (r: any, name: string) => r.checks.find((c: any) => c.name === name);

describe('a gateway that takes only kernel accounts', () => {
  it('setup makes the identity without linking a chain, opens and registers the account, and is ready without gas', async () => {
    const g = await gateway();
    const home = await home2();
    const r = await certen([...NEW, ...node(), ...CONTROL], { home, apiUrl: g.url });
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
    const again = await certen(['--json', 'setup', ...node(), '--yes', '--no-keyring'], { home, apiUrl: g.url });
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

  it('call goes through the kernel account by itself, with the checks of send, and says which account it is', async () => {
    const g = await gateway();
    const home = await home2();
    expect((await certen([...NEW, ...node(), ...CONTROL], { home, apiUrl: g.url })).code).toBe(0);
    const call = (...more: string[]) => certen(['--json', 'call', '--to', TO, '--fn', 'pay(uint256)', '--arg', '7', '--expect-event', `0x${'ab'.repeat(32)}`, '--yes', '--no-wait', ...node(), ...more], { home, apiUrl: g.url });

    const dry = envelope(await call('--dry-run')).data!;
    expect([dry.from_address, dry.execution, g.count('POST /v1/transaction')]).toEqual([FAKE.kernel, 'kernel', 0]);
    // Named with --from, it is the kernel account all the same.
    expect(envelope(await call('--dry-run', '--from', FAKE.kernel)).data!.execution).toBe('kernel');
    // It forwards more than the account holds: refused before anything is opened. `--from` another account: refused too.
    const poor = envelope(await call('--value', '1000')).error!;
    expect([poor.code, poor.details.readiness.first_blocker.code, poor.message.startsWith('Not calling')]).toEqual(['NOT_READY', 'KERNEL_ACCOUNT_UNDERFUNDED', true]);
    expect(envelope(await call('--execution', 'kernel', '--from', TO)).error!.code).toBe('INVALID_ADDRESS');
    expect(g.count('POST /v1/transaction')).toBe(0);

    const sent = await call();
    expect(sent.code, sent.stdout + sent.stderr).toBe(0);
    expect(sent.stderr).toContain(`${FAKE.kernel} (kernel account on base-sepolia)`);
    const asked = g.calls.find((c) => c.path === '/v1/transaction')!.body as any;
    expect(asked).toMatchObject({ execution: 'kernel', intent: { legs: [{ chain: 'base-sepolia', fromAddress: FAKE.kernel, contractCall: { target: TO, functionSignature: 'pay(uint256)', args: ['7'], value: '0', expectedEvents: [{ contract: TO, topic0: `0x${'ab'.repeat(32)}` }] } }] } });
    expect(g.count('POST /v1/transaction/intent-1/signature')).toBe(1);

    // An account nobody pays for makes no call.
    g.state.payers.length = 0;
    const unpaid = envelope(await call()).error!;
    expect([unpaid.code, unpaid.details.readiness.first_blocker.code]).toEqual(['NOT_READY', 'KERNEL_NOT_REGISTERED']);
  }, 120_000);

  it('gas, quote and tx create work for the kernel account, name it, or say how to open one, never a link to a chain, which is refused there', async () => {
    const g = await gateway();
    const home = await home2();
    const commands = [['gas'], ['quote', '0.0001', 'ETH', '--to', TO], ['tx', 'create', '--to', TO, '--amount', '0.0001']];
    // `call` pays from the kernel account by itself, so it has a refusal only while there is none.
    const call = ['--json', 'call', '--to', TO, '--fn', 'poke()', '--expect-event', 'Poked()', '--sign-with', 'dev', '--yes'];
    const refusals = async () => {
      const seen = [];
      for (const c of commands) seen.push(envelope(await certen(['--json', ...c], { home, apiUrl: g.url })).error! as any);
      return seen;
    };
    // The identity is there and its kernel account is not: setup stopped for want of control keys.
    expect((await certen([...NEW, ...node(), '--key', 'dev'], { home, apiUrl: g.url })).code).toBe(1);
    for (const e of await refusals()) expect(e.next, e.message).toMatch(/^certen kernel create \S+ --chain base-sepolia .*--control-key/);
    const e = envelope(await certen(call, { home, apiUrl: g.url })).error! as any;
    expect([e.code, e.next]).toEqual(['NOT_READY', expect.stringMatching(/^certen kernel create \S+ --chain base-sepolia .*--control-key/)]);
    expect(JSON.stringify(e)).not.toContain('link-chain');
    // Where the gateway does not say that a chain takes only kernel accounts, both ways are named, never the link alone.
    const either = envelope(await certen([...call, '--chain', 'arbitrum-sepolia'], { home, apiUrl: g.url })).error! as any;
    expect([either.code, either.message]).toEqual(['NO_ABSTRACT_ACCOUNT', expect.stringMatching(/certen kernel create \S+ --chain arbitrum-sepolia .*--control-key/)]);
    expect((await certen(['--json', 'setup', ...node(), '--yes', '--no-keyring', '--poll-interval', '0.1', ...CONTROL], { home, apiUrl: g.url })).code).toBe(0);
    const there = [];
    for (const c of commands) there.push(await certen(['--json', ...c], { home, apiUrl: g.url }));
    for (const r of there) expect(r.stdout + r.stderr).toContain(FAKE.kernel);
    for (const r of there) expect(r.stdout + r.stderr).not.toContain('link-chain');
    expect([there[0]!.code, envelope(there[0]!).data]).toMatchObject([0, { kernel_account: FAKE.kernel, gas_paid_by: 'certen' }]);
    expect([there[1]!.code, envelope(there[1]!).data]).toMatchObject([0, { estimate: true, request: { from: FAKE.kernel } }]);
    expect([there[2]!.code, envelope(there[2]!).error!.message]).toEqual([1, expect.stringContaining('--execution kernel')]);
  }, 240_000);

  it('without control keys it stops there by name, with everything before it saved; the same command with them goes on', async () => {
    const g = await gateway();
    const home = await home2();
    const r = await certen([...NEW, ...node(), '--key', 'dev'], { home, apiUrl: g.url });
    expect([r.code, envelope(r).error!.code, g.state.world!.signatures]).toEqual([1, 'KERNEL_CONTROL_KEYS_MISSING', 0]);
    expect(readConfig(home).profiles.default).toMatchObject({ chain: 'base-sepolia' });
    const again = await certen(['--json', 'setup', ...node(), '--yes', '--no-keyring', '--poll-interval', '0.1', ...CONTROL], { home, apiUrl: g.url });
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect([g.count('POST /v1/identity'), g.state.world!.accounts['acc://probe.acme/control'].authorities]).toEqual([1, [{ url: 'acc://probe.acme/control-book' }]]);
  }, 120_000);

  it('an account nobody pays for is not ready; the command it names, or setup again, registers it and opens nothing new', async () => {
    const g = await gateway({ kernelsAfterReads: 0 });
    const home = await home2();
    expect((await certen([...NEW, ...node(), ...CONTROL], { home, apiUrl: g.url })).code).toBe(0);
    g.state.payers.length = 0;
    const status = await certen(['--json', 'status'], { home, apiUrl: g.url });
    const first = envelope(status).error!.details.readiness.first_blocker;
    expect([status.code, first.name, first.code]).toEqual([1, 'chain', 'KERNEL_NOT_REGISTERED']);
    expect(first.fix.command).toBe(`certen kernel create ${readConfig(home).identities[0].id} --chain base-sepolia --sign-with dev`);
    const creates = () => g.calls.filter((c) => /^create_(data_account|key_book)$/.test((c.body as any)?.operations?.[0]?.type) && c.status === 201).length;
    const made = creates();
    const again = await certen(['--json', 'setup', ...node(), '--yes', '--no-keyring', '--poll-interval', '0.1'], { home, apiUrl: g.url });
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect([made, g.state.payers.length, creates() - made, g.count('POST /v1/identity')]).toEqual([3, 1, 0, 1]);
  }, 120_000);

  it('data accounts that are there and have no authority of their own stop setup: no payment from them could ever be proven', async () => {
    const g = await gateway({ kernelsAfterReads: 0 });
    const home = await home2();
    expect((await certen([...NEW, ...node(), ...CONTROL], { home, apiUrl: g.url })).code).toBe(0);
    g.state.payers.length = 0;
    g.state.inheriting = true;
    const again = await certen(['--json', 'setup', ...node(), '--yes', '--no-keyring', '--poll-interval', '0.1'], { home, apiUrl: g.url });
    expect([again.code, envelope(again).error!.code, g.state.payers.length]).toEqual([1, 'KERNEL_AUTHORITY_REFUSED', 0]);
  }, 120_000);

  it('without --yes and with nobody at a terminal, it shows what the account needs signed and signs nothing', async () => {
    const g = await gateway();
    const home = await home2();
    const r = await certen([...NEW.filter((x) => x !== '--yes'), ...node(), '--key', 'dev', '--chain', 'base-sepolia', ...CONTROL], { home, apiUrl: g.url });
    expect([r.code, envelope(r).error!.code, g.state.world!.signatures]).toEqual([2, 'CONFIRMATION_REQUIRED', 0]);
    expect(envelope(r).error!.details.plan).toMatchObject({ registers: ['base-sepolia'], accounts: [{ url: 'acc://probe.acme/kernel' }, { url: 'acc://probe.acme/control' }] });
  }, 120_000);

  it('a contract that could not be deployed is no finished setup, and the same command goes on from there', async () => {
    const g = await gateway({ kernelsAfterReads: 0, kernelFails: true });
    const home = await home2();
    const r = await certen([...NEW, ...node(), ...CONTROL], { home, apiUrl: g.url });
    expect([r.code, envelope(r).error!.code, envelope(r).error!.message.includes('run `certen setup` again')]).toEqual([1, 'KERNELS_INCOMPLETE', true]);
    expect(r.stdout).toContain('reverted');
    expect(readConfig(home).profiles.default).toMatchObject({ key: 'dev', chain: 'base-sepolia' });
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
