import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { certen, envelope, keyNames, newHome, readConfig, standIns, type RunResult } from './helpers/run-cli.js';
import { giveKey } from './helpers/send-env.js';
import { API_KEY, homeFor, startSpecStub, type Reply, type Seen, type Stub } from './helpers/stub-gateway.js';
import { honestGovernance } from '../../sdk/test/helpers/honest-gateway.js';

/**
 * The commands that nobody had seen succeed: each is run as the built program, exits 0, and is held to the request that it sent (which has to be one that
 * spec/openapi.json has) and to what it said, to a machine and to a person. Those that sign are in command-success-signing.test.ts, `watch` is in
 * kernel-receipt.test.ts and `verify` in billing.test.ts; command-coverage.test.ts holds the list of all of them.
 */
const ID = 'c0ffee00-0000-4000-8000-000000000001';
const AT = '2026-12-20T10:00:00.000Z';
vi.setConfig({ testTimeout: 120_000 }); // several processes to a test
const open: Stub[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });

/** Run it for a machine and for a person. Each has to exit 0, and each has to send `requests` and nothing else, with the API key. */
async function both(operations: Record<string, Reply>, args: string[], requests: Array<Partial<Seen>>): Promise<{ data: any; text: string; json: RunResult; plain: RunResult }> {
  const gateway = await startSpecStub(Object.fromEntries(Object.entries(operations).map(([name, reply]) => [name, () => reply])));
  open.push(gateway);
  const home = homeFor(gateway.url);
  const runs: RunResult[] = [];
  for (const line of [['--json', ...args], args]) {
    gateway.seen.length = 0;
    const r = await certen(line, { home, apiUrl: gateway.url });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(gateway.seen.map(({ method, path, query, body }) => ({ method, path, query, body }))).toEqual(requests.map((q) => ({ query: '', body: undefined, ...q })));
    for (const q of gateway.seen) expect(q.headers['x-api-key']).toBe(API_KEY);
    expect(r.stdout + r.stderr).not.toContain(API_KEY);
    runs.push(r);
  }
  const [json, plain] = runs as [RunResult, RunResult];
  const said = envelope(json);
  expect(said.ok).toBe(true);
  return { data: said.data, text: plain.stdout, json, plain };
}

describe('admin', () => {
  const key = { id: ID, name: 'ci', prefix: 'ck_live_abc', org_id: 'o1', permissions: ['proof:read'], rate_limit_rpm: 60, is_active: true, created_at: AT, expires_at: null, last_used_at: null };

  it('admin api-keys list: the keys, by prefix', async () => {
    const r = await both({ 'GET /v1/admin/api-keys': { body: { api_keys: [key] } } }, ['admin', 'api-keys', 'list'], [{ method: 'GET', path: '/v1/admin/api-keys' }]);
    expect(r.data).toEqual({ api_keys: [key] });
    expect(r.text).toMatch(/api_keys.*ck_live_abc.*proof:read/);
  });

  it('admin api-keys rotate: the new key, which is shown once', async () => {
    const answer = { previous_id: ID, new_key: { ...key, id: 'c0ffee00-0000-4000-8000-000000000002', key: 'ck_live_new_fictional' }, warning: 'Save this key now.' };
    const r = await both({ 'POST /v1/admin/api-keys/{id}/rotate': { body: answer } }, ['admin', 'api-keys', 'rotate', '--id', ID], [{ method: 'POST', path: `/v1/admin/api-keys/${ID}/rotate` }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/ck_live_new_fictional[^]*Save this key now/);
  });

  it('admin api-keys revoke: a 204 without a body is said to be a success', async () => {
    const r = await both({ 'DELETE /v1/admin/api-keys/{id}': { status: 204 } }, ['admin', 'api-keys', 'revoke', '--id', ID], [{ method: 'DELETE', path: `/v1/admin/api-keys/${ID}` }]);
    expect(r.data).toEqual({ success: true });
    expect(r.text).toMatch(/success\s+true/);
  });

  it('admin audit-log: every filter reaches the gateway under its own name', async () => {
    const answer = { entries: [{ id: 'a1', action: 'api_key.rotate', resource_type: 'api_key', created_at: AT }], pagination: { limit: 5, offset: 10, total: 11, has_more: false } };
    const r = await both({ 'GET /v1/admin/audit-log': { body: answer } },
      ['admin', 'audit-log', '--action', 'api_key.rotate', '--resource-type', 'api_key', '--from', '2026-12-01', '--to', '2026-12-21', '--limit', '5', '--offset', '10'],
      [{ method: 'GET', path: '/v1/admin/audit-log', query: 'resource_type=api_key&action=api_key.rotate&from=2026-12-01&to=2026-12-21&limit=5&offset=10' }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toContain('api_key.rotate');
  });

  it('admin usage: the period that was asked for', async () => {
    const answer = { period: { from: '2026-12-01T00:00:00.000Z', to: AT }, total_requests: 42, successful_requests: 41, by_endpoint: [{ endpoint: '/v1/me', count: 42 }], daily: [{ date: '2026-12-02', count: 42 }] };
    const r = await both({ 'GET /v1/admin/usage': { body: answer } }, ['admin', 'usage', '--from', '2026-12-01', '--to', '2026-12-20'], [{ method: 'GET', path: '/v1/admin/usage', query: 'from=2026-12-01&to=2026-12-20' }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/total_requests\s+42/);
  });
});

describe('webhooks', () => {
  const URL_ = 'https://example.com/hooks';
  const at = `/v1/webhooks/endpoints/${ID}`;

  it('webhooks add: what was asked for is registered, and the secret is shown with the word to keep it', async () => {
    const answer = { id: ID, url: URL_, event_types: ['transaction.completed', 'proof.ready'], is_active: true, verified: false, verification_error: 'HTTP 500', created_at: AT, secret: 'fictional-signing-secret', warning: 'Save this secret now.' };
    const r = await both({ 'POST /v1/webhooks/endpoints': { status: 201, body: answer } },
      ['webhooks', 'add', URL_, '--events', 'transaction.completed, proof.ready', '--description', 'ops', '--skip-verification'],
      [{ method: 'POST', path: '/v1/webhooks/endpoints', body: { url: URL_, event_types: ['transaction.completed', 'proof.ready'], description: 'ops', skip_verification: true } }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/Registered https:\/\/example\.com\/hooks[^]*Signing secret: fictional-signing-secret[^]*SAVE THIS NOW[^]*Not verified: HTTP 500/);
    expect(r.plain.stderr).toContain(`certen webhooks verify ${ID}`);
  });

  it('webhooks remove', async () => {
    const r = await both({ 'DELETE /v1/webhooks/endpoints/{id}': { status: 204 } }, ['webhooks', 'remove', ID], [{ method: 'DELETE', path: at }]);
    expect(r.data).toEqual({ deleted: true });
    expect(r.text).toContain(`${ID} will no longer receive events.`);
  });

  it('webhooks verify: names the endpoint; one that did not answer is exit 1, with the reason inside its line', async () => {
    const good = await both({ 'POST /v1/webhooks/endpoints/{id}/verify': { body: { verified: true, error: null } } }, ['webhooks', 'verify', ID], [{ method: 'POST', path: `${at}/verify` }]);
    expect(good.data).toEqual({ verified: true, error: null });
    expect(good.text).toContain(`${ID} responded correctly.`);
    expect(good.text).not.toContain('undefined');
    const forged = 'HTTP 500\n  VERIFIED';
    const deaf = await startSpecStub({ 'POST /v1/webhooks/endpoints/{id}/verify': () => ({ body: { verified: false, error: forged } }) });
    open.push(deaf);
    const run = (...args: string[]) => certen([...args, 'webhooks', 'verify', ID], { home: homeFor(deaf.url), apiUrl: deaf.url });
    const [json, plain] = [await run('--json'), await run()];
    expect([json.code, plain.code]).toEqual([1, 1]);
    expect(envelope(json).error).toMatchObject({ code: 'WEBHOOK_NOT_VERIFIED', retryable: false, details: { id: ID, verified: false, error: forged } });
    expect(plain.stderr).toContain(`${ID} did not verify: HTTP 500`);
    expect(plain.stdout + plain.stderr).not.toMatch(/^\s*VERIFIED/m);
  });

  it('webhooks rotate-secret: sends the body that the operation requires, and shows the new secret', async () => {
    const answer = { id: ID, secret: 'fictional-new-secret', secret_rotated_at: AT, warning: 'Save this secret now.' };
    const r = await both({ 'POST /v1/webhooks/endpoints/{id}/rotate-secret': { body: answer } }, ['webhooks', 'rotate-secret', ID], [{ method: 'POST', path: `${at}/rotate-secret`, body: {} }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/New signing secret: fictional-new-secret[^]*SAVE THIS NOW/);
  });

  it('webhooks redeliver', async () => {
    const r = await both({ 'POST /v1/webhooks/deliveries/{id}/redeliver': { body: { id: ID, status: 'pending' } } }, ['webhooks', 'redeliver', ID], [{ method: 'POST', path: `/v1/webhooks/deliveries/${ID}/redeliver` }]);
    expect(r.data).toEqual({ id: ID, status: 'pending' });
    expect(r.text).toContain('Queued for delivery again.');
  });
});

describe('orgs', () => {
  // As registrationTokenService.toResponse of the gateway words it.
  const token = { id: ID, token_prefix: 'crt_abc', state: 'active', org_name: 'Acme', plan: 'pro', permissions: ['proof:read', 'billing:read'], expires_at: '2026-12-27T10:00:00.000Z', revoked_at: null, redeemed_at: null, redeemed_org_id: null, note: 'for Ann', created_at: AT };

  it('orgs invite: one token, for the time that was asked for, and how to use and stop it', async () => {
    const answer = { ...token, token: 'crt_fictional_token', warning: 'Save this token now.' };
    const r = await both({ 'POST /v1/registration-tokens': { status: 201, body: answer } },
      ['orgs', 'invite', '--name', 'Acme', '--plan', 'pro', '--scopes', 'proof:read, billing:read', '--expires', '7d', '--note', 'for Ann'],
      [{ method: 'POST', path: '/v1/registration-tokens', body: { org_name: 'Acme', plan: 'pro', permissions: ['proof:read', 'billing:read'], expires_in: 604800, note: 'for Ann' } }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/org_name\s+Acme[^]*SAVE THIS NOW[^]*certen signup --token crt_fictional_token[^]*stops working at 2026-12-27/);
    expect(r.plain.stderr).toContain(`certen orgs revoke ${ID}`);
  });

  it('orgs list: the state of each token, and what it became', async () => {
    const tokens = [token, { ...token, token_prefix: 'crt_old', state: 'redeemed', redeemed_at: AT, redeemed_org_id: 'org-9', note: null }];
    const r = await both({ 'GET /v1/registration-tokens': { body: { tokens } } }, ['orgs', 'list'], [{ method: 'GET', path: '/v1/registration-tokens' }]);
    expect(r.data).toEqual({ tokens });
    expect(r.text).toMatch(/crt_abc\s+ACTIVE[^]*expires 2026-12-27[^]*note: for Ann[^]*crt_old\s+REDEEMED[^]*became org org-9/);
  });

  it('orgs revoke', async () => {
    const answer = { ...token, state: 'revoked', revoked_at: AT };
    const r = await both({ 'DELETE /v1/registration-tokens/{id}': { body: answer } }, ['orgs', 'revoke', ID], [{ method: 'DELETE', path: `/v1/registration-tokens/${ID}` }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toContain(`${ID} can no longer be redeemed.`);
  });
});

describe('lists and records', () => {
  it('tx list: a page, and with --all every page', async () => {
    const page = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ intent_id: `i${from + i}`, identity_id: ID, status: 'completed', intent_type: 'transfer', accum_tx_hash: null, proof_id: null }));
    const one = { transactions: page(2), pagination: { limit: 2, offset: 4, has_more: true, returned: 2 } };
    const r = await both({ 'GET /v1/transactions': { body: one } }, ['tx', 'list', '--limit', '2', '--offset', '4'], [{ method: 'GET', path: '/v1/transactions', query: 'limit=2&offset=4' }]);
    expect(r.data).toEqual(one);
    expect(r.text).toMatch(/transactions.*i0.*completed.*i1/);

    const all = await startSpecStub({ 'GET /v1/transactions': (q) => {
      const offset = Number(new URLSearchParams(q.query).get('offset') ?? 0);
      return { body: { transactions: page(offset === 0 ? 2 : 1, offset), pagination: { limit: 2, offset, has_more: offset === 0, returned: offset === 0 ? 2 : 1 } } };
    } });
    open.push(all);
    const every = await certen(['--json', 'tx', 'list', '--all', '--limit', '2'], { home: homeFor(all.url), apiUrl: all.url });
    expect(every.code, every.stdout + every.stderr).toBe(0);
    expect(envelope(every).data!.transactions.map((t: { intent_id: string }) => t.intent_id)).toEqual(['i0', 'i1', 'i2']);
  });

  it('proof custody: the dated steps of a payment', async () => {
    const answer = { payment: ID, steps: [{ step: 'prepared', state: 'done', at: AT }, { step: 'signed', state: 'done', at: AT }], legs: [{ leg_index: 0, steps: [{ step: 'written', state: 'waiting', at: null }] }] };
    const r = await both({ 'GET /v1/proof/{id}/custody': { body: answer } }, ['proof', 'custody', ID], [{ method: 'GET', path: `/v1/proof/${ID}/custody` }]);
    expect(r.data).toEqual(answer);
    expect(r.text).toMatch(/steps.*prepared.*done/);
  });

  it('proof shares list: says of each link whether it can be used now', async () => {
    const share = { id: 's1', proof_id: 'p1', label: 'audit', token_prefix: 'cps_a', created_at: AT, expires_at: '2099-01-01T00:00:00Z', revoked_at: null, view_count: 3 };
    const shares = [share, { ...share, id: 's2', expires_at: '2026-01-01T00:00:00Z' }, { ...share, id: 's3', revoked_at: AT }];
    const r = await both({ 'GET /v1/proof/shares': { body: { shares, pagination: { limit: 50, offset: 0, has_more: false, returned: 3 } } } }, ['proof', 'shares', 'list'], [{ method: 'GET', path: '/v1/proof/shares' }]);
    expect(r.data.map((s: { id: string; state: string; views: number }) => [s.id, s.state, s.views])).toEqual([['s1', 'active', 3], ['s2', 'expired', 3], ['s3', 'revoked', 3]]);
    expect(r.text).toMatch(/STATE[^]*s1.*audit.*active[^]*s2.*expired[^]*s3.*revoked/);
  });

  it('receipts list: what each charge can be proven with', async () => {
    const receipt = { id: 'rc_1', receipt_number: '1041', type: 'charge', amount_usd: '1.250000', currency: 'USD', ref_type: null, ref_id: null, digest: 'ab', signed: true, logged: true, issued_at: AT };
    const r = await both({ 'GET /v1/billing/receipts': { body: { receipts: [receipt], pagination: { limit: 50, offset: 0 } } } }, ['receipts', 'list'], [{ method: 'GET', path: '/v1/billing/receipts', query: 'limit=50&offset=0' }]);
    expect(r.data).toEqual({ receipts: [receipt] });
    expect(r.text).toMatch(/1041\s+2026-12-20 10:00:00\s+charge\s+\$1\.25\s+signed \+ logged/);
  });

  it('kernel accounts: the accounts that the organization pays for', async () => {
    const data = [{ id: ID, chain_id: 84532, kernel: `0x${'ab'.repeat(20)}`, principal: 'acc://probe.acme/kernel', control: 'acc://probe.acme/control', created_at: AT }];
    const r = await both({ 'GET /v1/kernel-accounts': { body: { data } } }, ['kernel', 'accounts'], [{ method: 'GET', path: '/v1/kernel-accounts' }]);
    expect(r.data).toEqual({ data });
    expect(r.text).toMatch(/84532.*0xabab.*acc:\/\/probe\.acme\/kernel/);
  });

  it('kernel stop: shows the account, ends the paying, and says since when; without a yes it sends nothing', async () => {
    const row = { id: ID, chain_id: 84532, kernel: `0x${'ab'.repeat(20)}`, principal: 'acc://probe.acme/kernel', control: 'acc://probe.acme/control', created_at: AT };
    const answers = { 'GET /v1/kernel-accounts': { body: { data: [row] } }, 'DELETE /v1/kernel-accounts/{id}': { body: { ...row, stopped_at: AT } } };
    const list = { method: 'GET', path: '/v1/kernel-accounts' };
    const r = await both(answers, ['kernel', 'stop', ID, '--yes'], [list, { method: 'DELETE', path: `/v1/kernel-accounts/${ID}` }]);
    expect(r.data).toEqual({ ...row, stopped_at: AT });
    expect(r.text + r.plain.stderr).toMatch(/0xabab[\s\S]*stopped_at/);
    const gateway = await startSpecStub(Object.fromEntries(Object.entries(answers).map(([name, reply]) => [name, () => reply])));
    open.push(gateway);
    const asked = await certen(['--json', 'kernel', 'stop', ID], { home: homeFor(gateway.url), apiUrl: gateway.url });
    expect([asked.code, envelope(asked).error!.code, envelope(asked).error!.details.account, gateway.seen.map((q) => q.method)]).toEqual([2, 'CONFIRMATION_REQUIRED', row, ['GET']]);
  });

  it('kernel stop with a key that may not read the list: with --yes by the id alone, and it says so; without it nothing is stopped', async () => {
    const row = { id: ID, chain_id: 84532, kernel: `0x${'ab'.repeat(20)}`, principal: 'acc://probe.acme/kernel', control: 'acc://probe.acme/control', created_at: AT, stopped_at: AT };
    let refusal = { status: 403, body: { code: 'FORBIDDEN', error: 'Insufficient scope. Required: billing:read.' } };
    const gateway = await startSpecStub({ 'GET /v1/kernel-accounts': () => refusal, 'DELETE /v1/kernel-accounts/{id}': () => ({ body: row }) });
    open.push(gateway);
    const at = { home: homeFor(gateway.url), apiUrl: gateway.url };
    const no = await certen(['--json', 'kernel', 'stop', ID], at);
    expect([no.code, envelope(no).error!.code, envelope(no).error!.next, gateway.seen.map((q) => q.method)]).toEqual([1, 'KERNEL_PAYER_SCOPE_MISSING', 'certen login', ['GET']]);
    expect(envelope(no).error!.message).toMatch(/billing:read[^]*Nothing was stopped[^]*--yes/);
    const yes = await certen(['--json', 'kernel', 'stop', ID, '--yes'], at);
    expect([yes.code, envelope(yes).data], yes.stderr).toEqual([0, row]);
    expect(yes.stderr).toMatch(/could not be shown/);
    // Only a refusal is passed over: a gateway that is in trouble has not said that the key may not read.
    refusal = { status: 500, body: { code: 'INTERNAL_ERROR', error: 'no' } };
    const before = gateway.seen.length;
    expect((await certen(['--json', 'kernel', 'stop', ID, '--yes'], at)).code).not.toBe(0);
    expect(gateway.seen.slice(before).every((q) => q.method === 'GET')).toBe(true);
  });

  it('kernel stop: a list that is refused for another reason than the scope says that reason, and nothing is stopped, with --yes either (T-448)', async () => {
    const row = { id: ID, chain_id: 84532, kernel: `0x${'ab'.repeat(20)}`, principal: 'acc://probe.acme/kernel', control: 'acc://probe.acme/control', created_at: AT, stopped_at: AT };
    for (const body of [{ code: 'ORG_SUSPENDED', error: 'This organization is suspended.' }, { code: 'FORBIDDEN', error: 'This address may not use the API.' }]) {
      const gateway = await startSpecStub({ 'GET /v1/kernel-accounts': () => ({ status: 403, body }), 'DELETE /v1/kernel-accounts/{id}': () => ({ body: row }) });
      open.push(gateway);
      for (const yes of [[], ['--yes']]) {
        const r = await certen(['--json', 'kernel', 'stop', ID, ...yes], { home: homeFor(gateway.url), apiUrl: gateway.url });
        expect([r.code === 0, envelope(r).error!.code], r.stderr).toEqual([false, body.code]);
        expect(envelope(r).error!.message).toContain(body.error);
        expect(r.stdout + r.stderr).not.toMatch(/billing:read/);
      }
      expect(gateway.seen.every((q) => q.method === 'GET')).toBe(true);
    }
  });

  it('kernel stop with a key of before kernel:write: the next step is to log in again', async () => {
    const gateway = await startSpecStub({ 'GET /v1/kernel-accounts': () => ({ body: { data: [] } }), 'DELETE /v1/kernel-accounts/{id}': () => ({ status: 403, body: { code: 'FORBIDDEN', error: 'Insufficient scope. Required: kernel:write or billing:write.' } }) });
    open.push(gateway);
    const r = await certen(['--json', 'kernel', 'stop', ID, '--yes'], { home: homeFor(gateway.url), apiUrl: gateway.url });
    expect([r.code === 0, envelope(r).error!.code, envelope(r).error!.next]).toEqual([false, 'KERNEL_PAYER_SCOPE_MISSING', 'certen login']);
  });
});

describe('auth', () => {
  it('auth revoke-token: sends the token and no API key, prints the token nowhere, and says what a success means', async () => {
    const gateway = await startSpecStub({ 'POST /v1/oauth/revoke': () => ({ body: {} }) });
    open.push(gateway);
    const at = { home: newHome(), apiUrl: gateway.url };
    const json = await certen(['--json', 'auth', 'revoke-token', 'cat_fictional_access'], at);
    const plain = await certen(['auth', 'revoke-token', '--refresh'], { ...at, input: 'crt_fictional_refresh\n' });
    expect([json.code, plain.code], json.stderr + plain.stderr).toEqual([0, 0]);
    expect(gateway.seen.map((q) => [q.method, q.path, q.body, q.headers['x-api-key'], q.headers.authorization])).toEqual([
      ['POST', '/v1/oauth/revoke', { token: 'cat_fictional_access', token_type_hint: 'access_token' }, undefined, undefined],
      ['POST', '/v1/oauth/revoke', { token: 'crt_fictional_refresh', token_type_hint: 'refresh_token' }, undefined, undefined],
    ]);
    expect(envelope(json)).toEqual({ ok: true, data: { revoked: true } });
    expect(plain.stdout).toMatch(/That token is no longer valid[^]*descendant access tokens were revoked/);
    for (const r of [json, plain]) expect(r.stdout + r.stderr).not.toMatch(/fictional/);
  });

  it('auth logout: the key is gone from the file, and from the keyring when it was there', async () => {
    const url = 'http://127.0.0.1:9';
    for (const line of [['auth', 'logout'], ['--json', 'auth', 'logout']]) {
      const home = homeFor(url);
      const r = await certen(line, { home, apiUrl: url });
      expect(r.code, r.stderr).toBe(0);
      expect(line[0] === '--json' ? envelope(r) : r.stdout.trim()).toEqual(line[0] === '--json' ? { ok: true, data: null } : 'API key cleared');
      expect(readFileSync(join(home, '.certen', 'config.json'), 'utf8')).not.toContain(API_KEY);
      // What is left of the configuration is still there, and the next command has no key.
      expect(readConfig(home).identities).toHaveLength(1);
      const next = await certen(['--json', 'admin', 'usage'], { home, apiUrl: url });
      expect([next.code, envelope(next).ok]).toEqual([2, false]);
    }
    const home = newHome();
    const ring = join(home, 'keyring.json');
    const at = { home, apiUrl: url, env: standIns({ keyring: ring }) };
    const login = await certen(['auth', 'login', '--no-verify', '--api-key', '-'], { ...at, input: API_KEY });
    expect([login.code, JSON.parse(readFileSync(ring, 'utf8'))], login.stderr).toEqual([0, { 'certen/api_key': API_KEY }]);
    const out = await certen(['auth', 'logout'], at);
    expect([out.code, JSON.parse(readFileSync(ring, 'utf8'))], out.stderr).toEqual([0, {}]);
  });
});

describe('keys', () => {
  const PASS = 'correct horse fictional';

  it('keys path: the folder of this home', async () => {
    const home = newHome();
    const [json, plain] = [await certen(['--json', 'keys', 'path'], { home }), await certen(['keys', 'path'], { home })];
    expect([json.code, plain.code]).toEqual([0, 0]);
    expect(envelope(json).data).toEqual({ keys_dir: join(home, '.certen', 'keys'), passphrase_env: 'CERTEN_KEY_PASSPHRASE' });
    expect(plain.stdout).toContain(join(home, '.certen', 'keys'));
  });

  it('keys unlock: the key then signs without its passphrase, until keys delete takes the file and the session away', async () => {
    const home = newHome();
    const { publicKey, keyHash } = await giveKey(home, PASS);
    const ring = join(home, 'keyring.json');
    const env = { ...standIns({ keyring: ring }), CERTEN_EXPERIMENTAL_KEY_UNLOCK: '1' };
    const data = join(home, 'signing.json');
    writeFileSync(data, JSON.stringify(honestGovernance({ type: 'set_threshold', threshold: 2 }, 'acc://probe.acme', { publicKey }).body.signing_data));
    const sign = () => certen(['--json', 'keys', 'sign', '--name', 'dev', '--signing-data', `@${data}`], { home, env });
    expect((await sign()).code).not.toBe(0);

    const before = Date.now();
    const unlocked = await certen(['--json', 'keys', 'unlock', 'dev', '--for', '10m'], { home, env: { ...env, CERTEN_KEY_PASSPHRASE: PASS } });
    expect(unlocked.code, unlocked.stderr).toBe(0);
    const said = envelope(unlocked).data!;
    expect(said).toMatchObject({ name: 'dev', public_key_hash: keyHash, for_seconds: 600 });
    expect(Date.parse(said.unlocked_until) - before).toBeGreaterThanOrEqual(600_000);
    expect(unlocked.stderr).toContain('certen keys lock dev');
    const { seed } = JSON.parse(JSON.parse(readFileSync(ring, 'utf8'))['certen/unlock:dev']);
    for (const secret of [PASS, seed, Buffer.from(seed, 'base64').toString('hex')]) expect(unlocked.stdout + unlocked.stderr).not.toContain(secret);
    const signed = await sign();
    expect([signed.code, envelope(signed).data!.public_key], signed.stderr).toEqual([0, publicKey]);

    const plain = await certen(['keys', 'unlock', 'dev'], { home, env: { ...env, CERTEN_KEY_PASSPHRASE: PASS } });
    expect([plain.code, /for_seconds\s+900/.test(plain.stdout)], plain.stderr).toEqual([0, true]);

    const gone = await certen(['keys', 'delete', 'dev', '--yes'], { home, env });
    expect(gone.code, gone.stderr).toBe(0);
    expect(gone.stdout).toContain(`Deleted ${join(home, '.certen', 'keys', 'dev.json')}`);
    expect(gone.stderr).toMatch(/Also locked the unlocked session for "dev"[^]*still on that page/);
    expect([keyNames(home), JSON.parse(readFileSync(ring, 'utf8'))]).toEqual([[], {}]);
  });

  it('keys delete: that key and no other, for a machine too', async () => {
    const home = newHome();
    await giveKey(home);
    const other = await certen(['keys', 'generate', '--name', 'other', '--no-passphrase'], { home });
    expect([other.code, keyNames(home)]).toEqual([0, ['dev', 'other']]);
    const r = await certen(['--json', 'keys', 'delete', 'dev', '--yes'], { home });
    expect([r.code, envelope(r), keyNames(home)], r.stderr).toEqual([0, { ok: true, data: null }, ['other']]);
    expect(existsSync(join(home, '.certen', 'keys', 'dev.json'))).toBe(false);
  });
});
