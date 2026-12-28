import { describe, it, expect } from 'vitest';
import http from 'http';
import { AddressInfo } from 'net';
import { CertenClient, CREDENTIALLED_CHECKS } from '../src/index.js';

/**
 * `client.doctor()`.
 *
 * A real localhost server rather than a mocked axios, matching the rest of this suite: the point
 * is what the SDK actually does with what the gateway actually returns, and a mock would let a
 * wrong interpretation pass.
 *
 * What is pinned here is the JUDGEMENT each check makes, because each has a plausible wrong answer:
 *
 * - a diagnosis must never THROW for a failed check — one that cannot report a broken setup is
 *   useless, and a caller wrapping it in try/catch would lose the report it needed;
 * - the check list is the same length however far the run got, so a skipped check is visibly
 *   skipped rather than absent;
 * - a 403 on billing means the key is REAL but unscoped, not that it is invalid;
 * - a healthy-looking balance that is entirely committed to pending intents is a FAILURE, because
 *   `remaining_usd` is what decides whether new work is accepted;
 * - an unfunded abstract account is a WARNING, not a failure — a contract call that forwards no
 *   value is unaffected, and blocking it would refuse work that succeeds.
 */

interface Stub { url: string; close: () => Promise<void> }

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<Stub> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => handler(req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

const CHAINS = { version: '2.0.0', last_updated: '2026-07-31', accumulate: {}, count: 3, chains: [] };
const BALANCE = {
  currency: 'USD', available_usd: '5.000000', held_usd: '0.000000',
  credit_limit_usd: '0.000000', spendable_usd: '5.000000', status: 'active',
  // The current gateway reports commitments alongside the balance, so doctor does not read
  // /v1/billing/obligations at all. LEGACY_BALANCE below is the older shape.
  remaining_usd: '5.000000', pending_intents: 0, uncovered_usd: '0.000000',
};
/** A gateway from before commitments travelled with the balance. */
const LEGACY_BALANCE = {
  currency: 'USD', available_usd: '5.000000', held_usd: '0.000000',
  credit_limit_usd: '0.000000', spendable_usd: '5.000000', status: 'active',
};
const OBLIGATIONS = { pending_intents: 0, remaining_usd: '5.000000', uncovered_usd: '0.000000' };

/** One funded identity on a slug-named chain. Individual cases override one route at a time. */
const PORTFOLIO = {
  identities: [{
    adi_url: 'acc://mybot.acme',
    status: 'active',
    credit_balance: 500,
    chains: [{
      chain_id: 'base-sepolia', address: '0xAbs', deployed: true,
      balances: [{ token: 'ETH', balance: '1000000000000000' }],
    }],
    pending_actions: 0,
  }],
  total_chains: 1,
};

function gateway(over: Record<string, unknown> = {}): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  return (req, res) => {
    const url = (req.url ?? '').split('?')[0];
    if (url in over) {
      const value = over[url] as { __status?: number; __body?: unknown };
      if (value && typeof value === 'object' && '__status' in value) {
        return json(res, value.__status as number, value.__body ?? {});
      }
      return json(res, 200, over[url]);
    }
    if (url === '/v1/chains') return json(res, 200, CHAINS);
    if (url === '/v1/health/ready') return json(res, 200, { status: 'ready', reasons: [] });
    if (url === '/v1/billing/balance') return json(res, 200, BALANCE);
    if (url === '/v1/billing/obligations') return json(res, 200, OBLIGATIONS);
    if (url === '/v1/portfolio') return json(res, 200, PORTFOLIO);
    if (url === '/v1/transactions') return json(res, 200, { transactions: [] });
    return json(res, 404, {});
  };
}

function client(url: string): CertenClient {
  // No retries: a case that deliberately returns 500 should be diagnosed, not retried three times.
  return new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });
}

function byName(checks: Array<{ name: string; status: string; fix?: string; detail: string }>, name: string) {
  return checks.find((c) => c.name === name)!;
}

describe('a healthy setup', () => {
  it('reports every check ok and ok:true', async () => {
    const stub = await startServer(gateway());
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(true);
      expect(report.unreachable).toBe(false);
      expect(report.checks).toHaveLength(8);
      expect(report.checks.every((c) => c.status === 'ok')).toBe(true);
    } finally {
      await stub.close();
    }
  });
});

describe('it never throws, whatever is broken', () => {
  it('returns a report when the gateway is unreachable', async () => {
    // Discard port: refuses immediately, locally.
    const report = await client('http://127.0.0.1:9').doctor();
    expect(report.unreachable).toBe(true);
    expect(report.ok).toBe(false);
    // Same length as a healthy run. A caller must not have to branch on how far it got.
    expect(report.checks).toHaveLength(8);
    expect(byName(report.checks, 'gateway reachable').status).toBe('fail');
    expect(report.checks.filter((c) => c.status === 'skipped')).toHaveLength(7);
  });

  it('returns a report when the credential is rejected', async () => {
    const stub = await startServer(gateway({
      '/v1/billing/balance': { __status: 401, __body: { error: { message: 'nope' } } },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      expect(byName(report.checks, 'api key').status).toBe('fail');
      expect(report.checks).toHaveLength(8);
    } finally {
      await stub.close();
    }
  });
});

describe('403 on billing means unscoped, not invalid', () => {
  it('treats the key as real and keeps going', async () => {
    const stub = await startServer(gateway({
      '/v1/billing/balance': { __status: 403, __body: { error: { message: 'no scope' } } },
    }));
    try {
      const report = await client(stub.url).doctor();
      const key = byName(report.checks, 'api key');
      expect(key.status).toBe('warn');
      expect(key.detail).toMatch(/billing:read/);
      // Rejecting a perfectly good scoped key would be the wrong answer, so the identity checks
      // below it still run.
      expect(byName(report.checks, 'identity can sign').status).toBe('ok');
      // And ok stays true: a missing optional scope is not a broken setup.
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });
});

describe('the checks that catch silent failures', () => {
  it('fails when the balance is entirely committed to pending intents', async () => {
    // The balance reads healthy. `remaining_usd` is the number that decides whether new work is
    // accepted, and multi-signature intents can hold it for weeks.
    const stub = await startServer(gateway({
      '/v1/billing/balance': {
        ...BALANCE, remaining_usd: '0.000000', pending_intents: 3, uncovered_usd: '1.500000',
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      const billing = byName(report.checks, 'billing balance');
      expect(billing.status).toBe('fail');
      expect(billing.detail).toMatch(/3 pending intent/);
    } finally {
      await stub.close();
    }
  });

  it('warns — does not fail — on an unfunded abstract account', async () => {
    const stub = await startServer(gateway({
      '/v1/portfolio': {
        identities: [{
          ...PORTFOLIO.identities[0],
          chains: [{ chain_id: 'base-sepolia', address: '0xAbs', deployed: true, balances: [{ token: 'ETH', balance: '0' }] }],
        }],
        total_chains: 1,
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      // A contract call that forwards no value is unaffected, so failing here would refuse work
      // that would have succeeded.
      expect(report.ok).toBe(true);
      const funding = byName(report.checks, 'abstract accounts funded');
      expect(funding.status).toBe('warn');
      expect(funding.detail).toMatch(/anchoring/);
    } finally {
      await stub.close();
    }
  });

  it('counts empty accounts rather than implying the CHAIN has no gas', async () => {
    const stub = await startServer(gateway({
      '/v1/portfolio': {
        identities: [
          {
            ...PORTFOLIO.identities[0],
            chains: [{ chain_id: 'base-sepolia', address: '0xA', deployed: true, balances: [{ token: 'ETH', balance: '0' }] }],
          },
          {
            ...PORTFOLIO.identities[0],
            adi_url: 'acc://other.acme',
            chains: [{ chain_id: 'base-sepolia', address: '0xB', deployed: true, balances: [{ token: 'ETH', balance: '99' }] }],
          },
        ],
        total_chains: 1,
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      // "1 of 2 chain account(s)" says something true; "no gas on base-sepolia" would not.
      expect(byName(report.checks, 'abstract accounts funded').detail).toMatch(/1 of 2 chain account/);
    } finally {
      await stub.close();
    }
  });

  it('normalizes the two spellings the gateway uses for a chain id', async () => {
    // `GET /v1/portfolio` returns a slug on some accounts and a numeric EVM id on others, in the
    // same response. Without normalizing, one chain is reported twice.
    const stub = await startServer(gateway({
      '/v1/portfolio': {
        identities: [{
          ...PORTFOLIO.identities[0],
          chains: [
            { chain_id: 'ethereum-sepolia', address: '0xA', deployed: true, balances: [{ token: 'ETH', balance: '0' }] },
            { chain_id: '11155111', address: '0xB', deployed: true, balances: [{ token: 'ETH', balance: '0' }] },
          ],
        }],
        total_chains: 1,
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const detail = byName(report.checks, 'abstract accounts funded').detail;
      expect(detail).toMatch(/2 of 2 chain account/);
      // One chain named once, not "ethereum-sepolia, 11155111".
      expect(detail).toContain('ethereum-sepolia');
      expect(detail).not.toContain('11155111');
    } finally {
      await stub.close();
    }
  });

  it('fails when there are no identities at all', async () => {
    const stub = await startServer(gateway({ '/v1/portfolio': { identities: [], total_chains: 0 } }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      expect(byName(report.checks, 'identity can sign').status).toBe('fail');
      expect(byName(report.checks, 'abstract accounts funded').status).toBe('skipped');
    } finally {
      await stub.close();
    }
  });

  it('fails on a suspended account and says why', async () => {
    const stub = await startServer(gateway({
      '/v1/billing/balance': { ...BALANCE, status: 'suspended', suspended_reason: 'arrears' },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      expect(byName(report.checks, 'billing balance').detail).toMatch(/arrears/);
    } finally {
      await stub.close();
    }
  });
});

describe('the credentialled-check list is single-sourced', () => {
  it('names exactly the checks that are skipped when the credential is rejected', async () => {
    // The list is exported so the CLI can mark the same checks skipped — it knows things the SDK
    // cannot, like whether a key is configured on this machine at all. It kept a private copy once,
    // the two drifted, and a machine with no API key showed a verdict for the check that had been
    // added to only one of them. This asserts the exported list IS the set the SDK skips, so a new
    // check that forgets to join the list fails here rather than in a user's terminal.
    const stub = await startServer(gateway({
      '/v1/billing/balance': { __status: 401, __body: { error: { message: 'nope' } } },
    }));
    try {
      const report = await client(stub.url).doctor();
      const skipped = report.checks.filter((c) => c.status === 'skipped').map((c) => c.name);
      expect(skipped).toEqual([...CREDENTIALLED_CHECKS]);
    } finally {
      await stub.close();
    }
  });

  it('covers every check that comes after the credential', () => {
    // Any check added below the credential gate must be in the list, or it will run against a
    // credential the gateway already rejected.
    expect([...CREDENTIALLED_CHECKS]).toEqual([
      'identity can sign',
      'abstract accounts funded',
      'billing balance',
      'credit / trial',
      'intents executing',
    ]);
  });
});

describe('the execution check', () => {
  const stalledRow = (status: string, minutesAgo: number) => ({
    intent_id: 'intent-stuck',
    status,
    updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  });

  it('warns when intents have been awaiting execution too long', async () => {
    const stub = await startServer(gateway({
      '/v1/transactions': { transactions: [stalledRow('anchoring', 120)] },
    }));
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'intents executing');
      expect(check.status).toBe('warn');
      expect(check.detail).toMatch(/awaiting execution/);
      // Everything the caller controls is fine, so this must not read as their failure.
      expect(check.detail).toMatch(/not your integration/);
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it('never flags signing_required — that one waits on a HUMAN', async () => {
    // A multi-signature panel can legitimately sit here for weeks. Flagging it would cry wolf on
    // the one state that is supposed to sit still.
    const stub = await startServer(gateway({
      '/v1/transactions': { transactions: [stalledRow('signing_required', 60 * 24 * 7)] },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(byName(report.checks, 'intents executing').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });

  it('does not flag an intent that is merely recent', async () => {
    // Anything inside the threshold is working, not stalled.
    const stub = await startServer(gateway({
      '/v1/transactions': { transactions: [stalledRow('anchoring', 2)] },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(byName(report.checks, 'intents executing').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });

  it('is quiet when there are no intents at all', async () => {
    const stub = await startServer(gateway());
    try {
      expect(byName((await client(stub.url).doctor()).checks, 'intents executing').detail)
        .toBe('no intents yet');
    } finally {
      await stub.close();
    }
  });

  it('does not flag an intent that is merely slow: a proof cycle takes minutes (a median of about 26, a p90 of about an hour)', async () => {
    const stub = await startServer(gateway({
      '/v1/transactions': { transactions: [stalledRow('anchoring', 26), stalledRow('proving', 62)] },
    }));
    try {
      expect(byName((await client(stub.url).doctor()).checks, 'intents executing').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });

  it('names an intent to investigate with', async () => {
    const stub = await startServer(gateway({
      '/v1/transactions': { transactions: [stalledRow('anchoring', 150)] },
    }));
    try {
      const check = byName((await client(stub.url).doctor()).checks, 'intents executing');
      expect(check.fix).toContain('certen proof get intent-stuck');
    } finally {
      await stub.close();
    }
  });
});

describe('credit and trials', () => {
  it('warns when a trial ends within three days', async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const stub = await startServer(gateway({
      '/v1/billing/balance': {
        ...BALANCE,
        credit: { kind: 'trial', label: 'Free trial', granted_limit_usd: '10.000000', expires_at: soon, expired: false },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const credit = byName(report.checks, 'credit / trial');
      expect(credit.status).toBe('warn');
      expect(credit.detail).toMatch(/2 day/);
      // A trial that has not lapsed yet is not a broken setup.
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it('fails on an expired credit line', async () => {
    const stub = await startServer(gateway({
      '/v1/billing/balance': {
        ...BALANCE,
        credit: { kind: 'trial', granted_limit_usd: '10.000000', expired: true },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      expect(byName(report.checks, 'credit / trial').status).toBe('fail');
    } finally {
      await stub.close();
    }
  });

  it('is quiet when there is no credit line', async () => {
    const stub = await startServer(gateway());
    try {
      const report = await client(stub.url).doctor();
      expect(byName(report.checks, 'credit / trial').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });
});

describe('what doctor costs', () => {
  it('does not read obligations separately — the balance already carries them', async () => {
    // doctor used the obligations response for ONE field, `remaining_usd`, and paid a full round
    // trip for it on the command whose whole job is to answer a stuck user quickly. The gateway now
    // sends it with the balance. This pins the saving: obligations must not be requested at all.
    const paths: string[] = [];
    const stub = await startServer((req, res) => {
      paths.push((req.url ?? '').split('?')[0]);
      gateway()(req, res);
    });
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(true);
      expect(paths).not.toContain('/v1/billing/obligations');
      expect(byName(report.checks, 'billing balance').detail).toContain('5.000000 left to commit');
    } finally {
      await stub.close();
    }
  });

  it('falls back to obligations against a gateway that does not send it', async () => {
    // The SDK ships separately from the gateway and is regularly pointed at an older one. The
    // alternative to the fallback is treating `spendable_usd` as safe to commit, which is the exact
    // mistake this check exists to catch.
    const paths: string[] = [];
    const stub = await startServer((req, res) => {
      paths.push((req.url ?? '').split('?')[0]);
      gateway({
        '/v1/billing/balance': LEGACY_BALANCE,
        '/v1/billing/obligations': { pending_intents: 4, remaining_usd: '0.000000', uncovered_usd: '5.0' },
      })(req, res);
    });
    try {
      const report = await client(stub.url).doctor();
      expect(paths).toContain('/v1/billing/obligations');
      const billing = byName(report.checks, 'billing balance');
      expect(billing.status).toBe('fail');
      expect(billing.detail).toMatch(/4 pending intent/);
    } finally {
      await stub.close();
    }
  });
});

describe('telling a CERTEN outage apart from a broken setup', () => {
  it('fails, and says plainly there is nothing on your side to change', async () => {
    // The gateway answers /v1/chains — it is a static registry read and keeps returning 200 while
    // components behind it are down. Before this check the report said "gateway reachable: ok" and
    // sent the reader hunting through their own configuration for a fault that was never theirs.
    const stub = await startServer(gateway({
      '/v1/health/ready': {
        __status: 503,
        __body: { status: 'not_ready', reasons: ['api_bridge', 'accumulate'] },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(report.ok).toBe(false);
      const check = byName(report.checks, 'platform ready');
      expect(check.status).toBe('fail');
      expect(check.detail).toMatch(/api_bridge/);
      expect(check.fix).toMatch(/Nothing on your side/);
      // The gateway IS answering — the two checks must disagree, or the new one adds nothing.
      expect(byName(report.checks, 'gateway reachable').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });

  it('warns that identities will hang when the onboarding sponsor is dry', async () => {
    // The worst silent failure in onboarding: creation returns 202 and never completes, so every
    // signal a caller would normally trust says it worked. Nothing else in this report sees it.
    const stub = await startServer(gateway({
      '/v1/health/ready': {
        __status: 503,
        __body: { status: 'not_ready', reasons: ['sponsor_below_floor'] },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'platform ready');
      expect(check.status).toBe('fail');
      expect(check.detail).toMatch(/NEVER complete/);
      expect(check.fix).toMatch(/Do not create identities/);
    } finally {
      await stub.close();
    }
  });

  it('treats a low sponsor as a warning, not an outage', async () => {
    // It arrives with a 200 and `ready`. Failing on it would train people to ignore the check.
    const stub = await startServer(gateway({
      '/v1/health/ready': {
        status: 'ready', reasons: ['sponsor_low_warning'], sponsor_identities_remaining: 12,
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'platform ready');
      expect(check.status).toBe('warn');
      expect(check.detail).toMatch(/12 identities left/);
      // A warning must not flip the overall verdict — the setup works right now.
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it('warns rather than fails when the probe itself cannot be read', async () => {
    // The probe being unavailable is not evidence that anything is broken for this caller.
    const stub = await startServer(gateway({
      '/v1/health/ready': { __status: 500, __body: { error: 'boom' } },
    }));
    try {
      const report = await client(stub.url).doctor();
      expect(byName(report.checks, 'platform ready').status).toBe('warn');
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });
});

describe('a dead worker stops what comes after a payment, not creation', () => {
  it('says what stands still and that nothing is to be sent again, rather than naming a component', async () => {
    // The two not-ready causes have different consequences and different advice. A dry sponsor
    // stops identity CREATION silently, behind a 202. A dead worker stops the settling of work
    // that already exists — reporting it as "Affected: worker" would leave the reader to guess which,
    // and a payment that seems to stand still invites a second one.
    const stub = await startServer(gateway({
      '/v1/health/ready': {
        __status: 503,
        __body: { status: 'not_ready', reasons: ['worker'] },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'platform ready');
      expect(check.status).toBe('fail');
      expect(check.detail).toMatch(/not followed to their outcome or settled.*do not send it again/);
      expect(check.fix).toMatch(/Nothing on your side/);
    } finally {
      await stub.close();
    }
  });

  it('still names the other faults alongside it', async () => {
    const stub = await startServer(gateway({
      '/v1/health/ready': {
        __status: 503,
        __body: { status: 'not_ready', reasons: ['worker', 'api_bridge'] },
      },
    }));
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'platform ready');
      expect(check.detail).toMatch(/not followed to their outcome or settled/);
      expect(check.detail).toMatch(/Also affected: api_bridge\./);
    } finally {
      await stub.close();
    }
  });
});

/**
 * Version skew, said BEFORE it causes a confusing failure.
 *
 * Clients and the gateway deploy separately, so one is routinely ahead — and the symptoms are the
 * most misleading on the surface: a call to a path the deployment does not serve 404s, which reads
 * as "wrong URL" until somebody thinks to compare versions. `ENDPOINT_NOT_ON_GATEWAY` names it once
 * it happens; this names it in advance, which is what a diagnostic is for.
 *
 * The error catalogue is the cheapest probe available — public, one request, and its contents are a
 * direct signal of how far apart the two are.
 */
describe('noticing that the gateway is ahead of this client', () => {
  it('warns when the gateway raises codes this SDK has never heard of', async () => {
    const stub = await startServer((req, res) => {
      if ((req.url ?? '').split('?')[0] === '/v1/errors') {
        return json(res, 200, {
          errors: [
            { code: 'BAD_REQUEST', status: 400, retryable: false, audience: 'caller', meaning: 'x' },
            { code: 'QUANTUM_FLUX_DETECTED', status: 418, retryable: false, audience: 'platform', meaning: 'y' },
          ],
        });
      }
      return gateway()(req, res);
    });
    try {
      const report = await client(stub.url).doctor();
      const check = byName(report.checks, 'client matches gateway');
      expect(check.status).toBe('warn');
      expect(check.detail).toContain('QUANTUM_FLUX_DETECTED');
      expect(check.fix).toContain('Upgrade');
      // A warning, never a failure: skew is normal for hours during a release, and an SDK that
      // refused to work would be worse than one that mentions it.
      expect(report.ok).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it('reports ok when every published code is known', async () => {
    const stub = await startServer((req, res) => {
      if ((req.url ?? '').split('?')[0] === '/v1/errors') {
        return json(res, 200, {
          errors: [{ code: 'BAD_REQUEST', status: 400, retryable: false, audience: 'caller', meaning: 'x' }],
        });
      }
      return gateway()(req, res);
    });
    try {
      const report = await client(stub.url).doctor();
      expect(byName(report.checks, 'client matches gateway').status).toBe('ok');
    } finally {
      await stub.close();
    }
  });

  it('says nothing at all when the gateway does not publish a catalogue', async () => {
    // An older gateway has no /v1/errors. Absence is not skew, and inventing a warning from a 404
    // would make `doctor` noisy against exactly the deployments it most needs to be trusted on.
    const stub = await startServer(gateway());
    try {
      const report = await client(stub.url).doctor();
      expect(report.checks.find((c) => c.name === 'client matches gateway')).toBeUndefined();
    } finally {
      await stub.close();
    }
  });
});

describe('abstract accounts funded: each chain\'s own gas token', () => {
  const withChains = (chains: unknown[]) => gateway({
    '/v1/portfolio': { identities: [{ ...PORTFOLIO.identities[0], chains }], total_chains: chains.length },
  });

  it('warns on an empty TEL account on 2017 — before, it was skipped and "all 0 have gas" was reported', async () => {
    const stub = await startServer(withChains([
      { chain_id: '2017', address: '0xT', deployed: true, balances: [{ token: 'TEL', balance: '0' }] },
    ]));
    try {
      const funding = byName((await client(stub.url).doctor()).checks, 'abstract accounts funded');
      expect(funding.status).toBe('warn');
      expect(funding.detail).toMatch(/1 of 1 chain account\(s\) have no gas, on telcoin-adiri/);
    } finally {
      await stub.close();
    }
  });

  it('counts a funded TEL account as funded', async () => {
    const stub = await startServer(withChains([
      { chain_id: 'telcoin-adiri', address: '0xT', deployed: true, balances: [{ token: 'TEL', balance: '4' }] },
    ]));
    try {
      const funding = byName((await client(stub.url).doctor()).checks, 'abstract accounts funded');
      expect(funding).toMatchObject({ status: 'ok', detail: 'all 1 chain account(s) have gas' });
    } finally {
      await stub.close();
    }
  });

  it('names gas it cannot verify instead of reporting it as present', async () => {
    const stub = await startServer(withChains([
      { chain_id: 'base-sepolia', address: '0xB', deployed: true, balances: [{ token: 'ETH', balance: '7' }] },
      { chain_id: '2017', address: '0xT', deployed: true, balances: [{ token: 'ETH', balance: '7' }] },
      { chain_id: 'solana-devnet', address: 'So1', deployed: true, balances: [{ token: 'SOL', balance: '7' }] },
      { chain_id: 'arbitrum-sepolia', address: '0xA', deployed: true, balances: [{ token: '', balance: 'unavailable' }] },
    ]));
    try {
      const funding = byName((await client(stub.url).doctor()).checks, 'abstract accounts funded');
      expect(funding.status).toBe('warn');
      expect(funding.detail).toMatch(/3 of 4 chain account\(s\) have gas that cannot be verified/);
      expect(funding.detail).toMatch(/gas token is TEL/);
      expect(funding.detail).toMatch(/"solana-devnet"/);
      expect(funding.detail).toMatch(/could not read the ETH balance on arbitrum-sepolia/);
    } finally {
      await stub.close();
    }
  });
});
