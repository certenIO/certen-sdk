import { describe, it, expect } from 'vitest';
import http from 'node:http';
import Ajv2020 from 'ajv/dist/2020.js';
import { CertenClient } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';
import { outputSchemaFor } from '../src/output-schemas.js';

/**
 * `certen_execute_wait` through the real JSON-RPC handlers, the real SDK and a stub gateway that walks an intent through a scripted
 * sequence of statuses. The tool returns the named outcome; it never reports an executed action as failed, and a failure or a
 * timeout comes back as a typed error with what the model needs to decide.
 */
const READ_ONLY = { CERTEN_API_KEY: 'ck_test' } as NodeJS.ProcessEnv;

async function gateway(script: Array<string | { status: string; [k: string]: unknown }>): Promise<{ url: string; close: () => Promise<void> }> {
  let i = 0;
  const srv = http.createServer((_req, res) => {
    const step = script[Math.min(i++, script.length - 1)];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ intent_id: 'i1', ...(typeof step === 'string' ? { status: step } : step) }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
    close: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }),
  };
}

async function callWait(url: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: any }> {
  const client = new CertenClient({ apiKey: 'k', baseUrl: url, maxRetries: 0 });
  const res = await dispatch(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'certen_execute_wait', arguments: args } },
    createHandlers({ env: READ_ONLY, client }),
  );
  const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) };
}

describe('certen_execute_wait returns the named state', () => {
  it('returns completed_unproven as its own outcome, not as an error and not as completed', async () => {
    const g = await gateway([{ status: 'completed_unproven', reason_code: 'execution_proof_unavailable' }]);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1' });
      expect(isError).toBe(false);
      expect(body.status).toBe('completed_unproven');
      expect(body.outcome).toEqual({
        status: 'completed_unproven', class: 'terminal_gas_only', terminal: true, outcome: 'completed_unproven', reason: 'execution_proof_unavailable',
      });
    } finally { await g.close(); }
  });

  it('returns completed with outcome completed', async () => {
    const g = await gateway(['completed']);
    try {
      const { body } = await callWait(g.url, { intentId: 'i1' });
      expect(body.outcome).toMatchObject({ outcome: 'completed', terminal: true, reason: null });
    } finally { await g.close(); }
  });

  it('accepts until: "executed" and returns the executed outcome while the proof is still pending', async () => {
    const g = await gateway(['submitted', 'executed', 'completed']);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1', until: 'executed' });
      expect(isError).toBe(false);
      expect(body.status).toBe('executed');
      expect(body.outcome).toMatchObject({ outcome: 'executed', terminal: false });
    } finally { await g.close(); }
  });

  it('rejects an until it does not know', async () => {
    const g = await gateway(['completed']);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1', until: 'proven' });
      expect(isError).toBe(true);
      expect(body.error.message).toMatch(/until must be "terminal" or "executed"/);
    } finally { await g.close(); }
  });

  it('reports an expired intent as INTENT_FAILED with its reason, as an error', async () => {
    const g = await gateway([{ status: 'expired', reason_code: 'expired' }]);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1' });
      expect(isError).toBe(true);
      expect(body.error).toMatchObject({ code: 'INTENT_FAILED', retryable: false, reason_code: 'expired' });
      expect(body.error.details).toBeUndefined(); // INTENT_FAILED carries its reason_code, not a details bag
    } finally { await g.close(); }
  });

  it('reports a timeout as WAIT_TIMEOUT with the last status seen, not retryable', async () => {
    // One poll fits in the budget (the tool uses the default interval), so the last status seen is the first one served.
    const g = await gateway(['executed']);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1', timeoutMs: 150 });
      expect(isError).toBe(true);
      expect(body.error).toMatchObject({ code: 'WAIT_TIMEOUT', status: 0, retryable: false });
      expect(body.error.details).toEqual({ intentId: 'i1', timeoutMs: 150, lastStatus: 'executed', lastClass: 'executed' });
      expect(body.error.message).toMatch(/the action executed; its proof is still being produced/);
    } finally { await g.close(); }
  });
});

describe('certen_execute_wait of a payment from a kernel account', () => {
  const fits = new Ajv2020({ strict: false, allErrors: true }).compile(outputSchemaFor('certen_execute_wait')!);
  it('ends where the gateway closed it, tells a part from the whole, and says whether the evidence is there', async () => {
    const legs = [{ leg_index: 0, chain_id: 84532, outcome: 'executed', evidence_sha256: 'ab' }, { leg_index: 1, chain_id: 421614, outcome: 'not_executed', evidence_sha256: null }];
    const g = await gateway([{ status: 'executed', execution_mode: 'kernel', completed_at: null }, { status: 'executed', execution_mode: 'kernel', completed_at: '2026-12-20T10:00:00Z', partial: true, evidence_url: '/e', legs }]);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1' });
      expect(isError).toBe(false);
      expect(body.outcome).toEqual({ status: 'executed', class: 'executed', terminal: true, outcome: 'executed', reason: null, partial: true });
      expect(body.evidence_note).toMatch(/^Only a part of the payment ran: leg 1 did not\. .*for leg 0, and not yet for leg 1\.$/);
      expect(fits({ ...body, intent_id: 'i1' }) || (fits.errors ?? []).every((e) => !/outcome|evidence_note/.test(e.instancePath)), JSON.stringify(fits.errors)).toBe(true);
    } finally { await g.close(); }
  }, 40_000);

  it('names a storage slot that can never be shown, and one that is not proven yet', async () => {
    for (const [more, effects, words] of [
      [{ reason: 'state_gone' }, [{ leg_index: 0, state: 'not_shown', reason: 'state_gone' }], /cannot be shown: .*state of that block/], [{}, undefined, /not proven yet/],
    ] as const) {
      const g = await gateway([{ status: 'executed', execution_mode: 'kernel', completed_at: '2026-12-20T10:00:00Z', partial: false, evidence_url: '/e', legs: [{ leg_index: 0, chain_id: 84532, outcome: 'executed', evidence_sha256: 'ab', expected_state: [{ account: '0x1', slot: '0x2', value: '0x3', result: 'not_read', ...more }] }] }]);
      try {
        const { body } = await callWait(g.url, { intentId: 'i1' });
        expect([body.effects_open, body.evidence_note]).toEqual([effects, expect.stringMatching(words)]);
        expect(fits({ ...body, intent_id: 'i1' }) || (fits.errors ?? []).every((e) => !/outcome|evidence_note|effects_open/.test(`${e.instancePath}${JSON.stringify(e.params)}`)), JSON.stringify(fits.errors)).toBe(true);
      } finally { await g.close(); }
    }
  }, 40_000);

  it('a state it does not know is a timeout that names it', async () => {
    const g = await gateway([{ status: 'settled_elsewhere', execution_mode: 'kernel', completed_at: '2026-12-20T10:00:00Z' }]);
    try {
      const { isError, body } = await callWait(g.url, { intentId: 'i1', timeoutMs: 50 });
      expect([isError, body.error.code]).toEqual([true, 'WAIT_TIMEOUT']);
      expect(body.error.message).toContain('settled_elsewhere');
    } finally { await g.close(); }
  });
});
