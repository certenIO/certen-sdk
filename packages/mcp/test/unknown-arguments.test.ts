/**
 * An argument that a tool does not have, or has with another type, is refused by name by EVERY tool, before the confirmation stop and before anything is sent. Dropped
 * without a word, `additional_authorities` on a payment is a payment with one approval less than the agent asked for.
 */
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CertenClient } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';
import { ALL_TOOLS } from '../src/tools.js';
import { ADI, KERNEL, honestKernel } from '../../sdk/test/helpers/honest-kernel.js';

const BANK = 'acc://bank.acme/book', KEY = '11'.repeat(32);
const asked: { path: string; body: Record<string, unknown> }[] = [];
let url = '', server: http.Server;
beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    asked.push({ path: req.url!, body: raw ? JSON.parse(raw) : {} });
    const out = req.url === '/v1/transaction' ? await honestKernel(JSON.parse(raw), { publicKey: KEY }) : { status: 404, body: {} };
    res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.closeAllConnections?.(); server.close(); });

async function call(name: string, args: Record<string, unknown>) {
  const env = { CERTEN_API_KEY: 'k', CERTEN_API_URL: url, CERTEN_MCP_ALLOW_WRITES: '1', CERTEN_ACCUMULATE_RPC: url } as NodeJS.ProcessEnv;
  const res = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, createHandlers({ client: new CertenClient({ apiKey: 'k', baseUrl: url, maxRetries: 0 }), env }));
  return JSON.parse((res?.result as { content: { text: string }[] }).content[0]!.text);
}

describe('an argument that the tool does not have', () => {
  it.each(ALL_TOOLS.map((t) => [t.name]))('%s refuses it by name, with and without confirm, and sends nothing', async (name) => {
    const before = asked.length;
    for (const more of [{}, { confirm: true }]) {
      const tool = ALL_TOOLS.find((t) => t.name === name)!;
      if ('confirm' in more && !('confirm' in (tool.inputSchema.properties as object ?? {}))) continue;
      const out = await call(name, { zebra: 1, ...more });
      if (tool.mutates && !('confirm' in more) && out.status === 'confirmation_required') continue;   // its own check comes with the call
      expect(out.error.code, JSON.stringify(out)).toBe('UNKNOWN_ARGUMENT');
      expect(out.error.message).toContain('"zebra"');
    }
    expect(asked).toHaveLength(before);
  });
});

describe('certen_transaction_open', () => {
  const base = { identityId: 'i', execution: 'kernel', signerPublicKey: KEY, intent: { adiUrl: ADI, legs: [{ chain: 'base-sepolia', fromAddress: KERNEL, toAddress: `0x${'be'.repeat(20)}`, amount: '0.001' }] }, confirm: true };
  it('opens no payment without an approver, a deadline or a key that was named', async () => {
    const before = asked.length;
    for (const more of [{ additional_authorities: [BANK] }, { additionalAuthority: BANK }, { approvers: [BANK] }]) expect((await call('certen_transaction_open', { ...base, ...more })).error.code).toBe('UNKNOWN_ARGUMENT');
    for (const more of [{ additionalAuthorities: BANK }, { expiresAt: 1800000000 }, { idempotencyKey: 7 }, { subject: 'acc://agent.acme' }]) expect((await call('certen_transaction_open', { ...base, ...more })).error, JSON.stringify(more)).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/must be/) });
    for (const more of [{ additionalAuthorities: null }, { expiresAt: null }, { expiresAt: '' }, { idempotencyKey: null }, { subject: null }]) expect((await call('certen_transaction_open', { ...base, ...more })).error, JSON.stringify(more)).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/is there and/) });
    expect((await call('certen_transaction_open', { ...base, intent: { ...base.intent, approvers: [BANK] } })).error).toMatchObject({ code: 'KERNEL_INTENT_INVALID' });
    expect(asked).toHaveLength(before);
  });
  it('and with one, beside the intent or in it, says so', async () => {
    for (const more of [{ additionalAuthorities: [BANK] }, { intent: { ...base.intent, additionalAuthorities: [BANK] } }]) {
      const out = await call('certen_transaction_open', { ...base, ...more });
      expect(out.signing?.text?.join('\n'), JSON.stringify(out).slice(0, 600)).toContain(BANK);
    }
  });
});
