import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { CertenClient, CertenWaitTimeoutError, REASON_CODE_DESCRIPTIONS, classifyIntentStatus, describeKernelEnd, intentOutcome, kernelEffectsOpen } from '../src/index.js';

/**
 * The states in which the gateway can leave a payment, taken from the gateway's own source by scripts/refresh-gateway-states.mjs (the file names the commit). A state
 * that the SDK does not know fails here the moment the list is refreshed.
 */
const S = JSON.parse(readFileSync(new URL('./fixtures/gateway-states.json', import.meta.url), 'utf8')) as Record<'statuses' | 'kernel_statuses' | 'kernel_leg_statuses' | 'kernel_closed' | 'reason_codes', string[]>;

const tx = (status: string, more: object = {}) => ({ intent_id: 'i1', status, execution_mode: 'kernel', partial: false, evidence_url: null, completed_at: '2026-12-20T10:00:00Z', legs: [], ...more });
/** What the SDK does not know of these lists. */
const unknownOf = (s: typeof S) => [
  ...[...s.statuses, ...s.kernel_statuses].filter((x) => classifyIntentStatus(x) === 'unknown'),
  ...s.kernel_closed.filter((x) => !intentOutcome(tx(x)).terminal || describeKernelEnd(tx(x)) === null),
  ...s.reason_codes.filter((x) => !Object.hasOwn(REASON_CODE_DESCRIPTIONS, x)),
];

async function waitFor(script: object[], opts: object = {}) {
  let polls = 0;
  const srv = http.createServer((_q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(script[Math.min(polls++, script.length - 1)])); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const client = new CertenClient({ apiKey: 'k', baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, maxRetries: 0 });
  try { return { ...(await client.execute.wait('i1', { timeoutMs: 20_000, intervalMs: 5, ...opts }).then((got) => ({ got, err: undefined }), (err) => ({ got: undefined, err }))), polls }; } finally { srv.closeAllConnections(); srv.close(); }
}
const leg = (i: number, outcome: string, evidence: string | null = 'ab') => ({ leg_index: i, chain_id: 84532, outcome, evidence_sha256: evidence });

describe('the states of the gateway', () => {
  it('the SDK knows each of them, and would say so of a new one', () => {
    expect(S.kernel_closed.slice().sort()).toEqual(['completed', 'executed', 'failed']);
    expect(S.reason_codes).toContain('generation_retired');
    expect(unknownOf(S)).toEqual([]);
    for (const list of ['statuses', 'kernel_statuses', 'kernel_closed', 'reason_codes'] as const) expect(unknownOf({ ...S, [list]: [...S[list], 'brand_new'] }), list).toEqual(['brand_new']);
  });

  it('a wait ends in every state with which the gateway closes a kernel payment', async () => {
    for (const status of S.kernel_closed) {
      const { got, err, polls } = await waitFor([tx('processing', { completed_at: null }), tx(status)]);
      expect([status, polls, got?.status ?? err.code]).toEqual([status, 2, status === 'failed' ? 'INTENT_FAILED' : status]);
    }
  });

  it('executed without completed_at is not over, and neither is executed of another kind of payment', async () => {
    expect((await waitFor([tx('executed', { completed_at: null }), tx('completed')])).polls).toBe(2);
    expect((await waitFor([tx('executed', { execution_mode: 'legacy' }), tx('completed')])).polls).toBe(2);
    expect(describeKernelEnd(tx('executed', { completed_at: null }))).toBeNull();
    expect(describeKernelEnd(tx('completed', { execution_mode: undefined }))).toBeNull();
  });

  it('a retired and an expired payment fail with the reason and with what is known of the evidence', async () => {
    const retired = await waitFor([tx('failed', { reason_code: 'generation_retired', error_message: 'the validators were stopped' })]);
    expect(retired.err).toMatchObject({ code: 'INTENT_FAILED', reasonCode: 'generation_retired', message: expect.stringMatching(/the validators were stopped\. No part of the payment ran\. Its evidence is not there yet\.$/) });
    expect((await waitFor([tx('expired')])).err).toMatchObject({ code: 'INTENT_FAILED', message: expect.stringContaining('i1 expired. No part of the payment ran.') });
  });

  it('a payment of which a part ran is told from a whole one, and the evidence is said leg by leg', async () => {
    const part = { partial: true, evidence_url: '/e', legs: [leg(0, 'executed'), leg(1, 'not_executed', null)] };
    for (const status of ['executed', 'completed']) {
      const { got } = await waitFor([tx(status, part)]);
      expect(intentOutcome(got)).toMatchObject({ terminal: true, partial: true });
      expect(describeKernelEnd(got)).toContain('Only a part of the payment ran: leg 1 did not.');
      expect(describeKernelEnd(got)).toContain('Its evidence is there for leg 0, and not yet for leg 1.');
    }
    expect(intentOutcome(tx('completed'))).not.toHaveProperty('partial');
    expect(describeKernelEnd(tx('executed', { evidence_url: '/e', legs: [leg(0, 'executed')] }))).toBe('The payment ran. The gateway has closed it: no record on Accumulate will come. Its evidence is there.');
    expect(describeKernelEnd(tx('completed', { evidence_url: undefined }))).toBe('The payment ran. The gateway does not say whether its evidence is there yet.');
  });

  it('names a leg whose declared event or storage slot is not there, or cannot be shown', async () => {
    const slot = { account: '0x1', slot: '0x2', value: '0x3' };
    for (const [more, words] of [
      [{ effects: 'unmet' }, /leg 0 ran, and what was declared of it is NOT there/],
      [{ effects: 'unprovable' }, /leg 0 ran, and what was declared of it cannot be shown/],
      [{ expected_state: [{ ...slot, result: 'met' }, { ...slot, result: 'not_met', found: '0x4' }] }, /leg 0 ran, and what was declared of it is NOT there/],
      [{ expected_state: [{ ...slot, result: 'met' }, { ...slot, result: 'not_read', reason: 'state_gone' }] }, /leg 0 ran, and what was declared of it cannot be shown: .*no node has the state of that block any more/],
      [{ expected_state: [{ ...slot, result: 'not_read', reason: 'not_proven_in_time' }] }, /cannot be shown: .*could not be proven in the time/],
      [{ expected_state: [{ ...slot, result: 'not_read', reason: 'something_new' }] }, /cannot be shown: .*something_new/],
      [{ expected_state: [{ ...slot, result: 'not_read', reason: 'state_gone' }, { ...slot, result: 'not_met', found: '0x4' }] }, /is NOT there/],
    ] as const) {
      const got = tx('executed', { evidence_url: '/e', legs: [{ ...leg(0, 'executed'), ...more }, leg(1, 'executed')] });
      expect(describeKernelEnd(got)).toMatch(words);
      expect(kernelEffectsOpen(got)).toHaveLength(1);
      expect(intentOutcome(got).partial).toBeUndefined();
    }
    for (const more of [{ effects: 'met' }, { effects: null }, { expected_state: [{ ...slot, result: 'met' }, { ...slot, result: 'not_read' }] }]) {
      expect(kernelEffectsOpen(tx('executed', { evidence_url: '/e', legs: [{ ...leg(0, 'executed'), ...more }] }))).toEqual([]);
    }
    // A slot that is still asked for is neither shown nor lost.
    const open = tx('executed', { evidence_url: '/e', legs: [{ ...leg(0, 'executed'), expected_state: [{ ...slot, result: 'not_read' }] }] });
    expect(describeKernelEnd(open)).toMatch(/leg 0.*storage slot.*not proven yet/);
    expect(describeKernelEnd(open)).not.toMatch(/cannot be shown|NOT there/);
    expect(kernelEffectsOpen(tx('executed', { legs: [{ ...leg(0, 'executed'), expected_state: [{ ...slot, result: 'not_read', reason: 'state_gone' }] }] }))).toEqual([{ leg_index: 0, state: 'not_shown', reason: 'state_gone' }]);
  });

  it('a leg without declared slots reads the same with an empty list and with none', async () => {
    for (const more of [{}, { expected_state: [] }, { expected_state: null }]) {
      const { got } = await waitFor([tx('executed', { evidence_url: '/e', legs: [{ ...leg(0, 'executed'), ...more }] })]);
      expect([intentOutcome(got).partial, describeKernelEnd(got)]).toEqual([undefined, 'The payment ran. The gateway has closed it: no record on Accumulate will come. Its evidence is there.']);
    }
  });

  it('a state that nobody knows waits to the limit and is named, also when the gateway calls it closed', async () => {
    const { err } = await waitFor([tx('settled_elsewhere')], { timeoutMs: 60 });
    expect(err).toBeInstanceOf(CertenWaitTimeoutError);
    expect(err).toMatchObject({ lastStatus: 'settled_elsewhere', lastClass: 'unknown', message: expect.stringContaining('does not recognise') });
  });
});
