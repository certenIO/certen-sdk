import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CertenClient } from '@certen.io/sdk';
import { ALL_TOOLS } from '../src/tools.js';
import { ADI, honestKernel } from '../../sdk/test/helpers/honest-kernel.js';

/**
 * `additionalAuthorities` / `expiresAt` on `certen_transaction_open`.
 *
 * Optional and backwards compatible: omitting both sends exactly what the tool sent before. When a caller asks for them they reach
 * the gateway through the SDK's own validation, which is the same code the CLI and a direct SDK caller run. This package used to
 * build against a registry copy of the SDK three minors old and had to REFUSE these fields (`HEADER_FIELDS_UNSUPPORTED`) because that
 * copy would have dropped them silently; it now builds against the workspace SDK, so the workaround is gone, and this test runs the real
 * SDK against a stub gateway.
 */

const open = ALL_TOOLS.find((t) => t.name === 'certen_transaction_open')!;
const FIRM = 'acc://fictional-firm.acme/book';
const SOON = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000).toISOString();

async function gateway(): Promise<{ client: CertenClient; bodies: Array<Record<string, unknown>>; close: () => Promise<void> }> {
  const bodies: Array<Record<string, unknown>> = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/transaction') bodies.push(JSON.parse(raw));
      res.setHeader('content-type', 'application/json');
      res.statusCode = 201;
      res.end(JSON.stringify({ intent_id: 'i1', status: 'signing_required' }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return {
    client: new CertenClient({ apiKey: 'k', baseUrl: url, maxRetries: 0 }),
    bodies,
    close: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()); }),
  };
}

describe('certen_transaction_open header fields', () => {
  it('declares both as optional parameters with the default-refusal caveat', () => {
    const props = open.inputSchema.properties as Record<string, { description?: string; maxItems?: number }>;
    expect(props.additionalAuthorities.maxItems).toBe(8);
    expect(props.additionalAuthorities.description).toContain('HEADER_AUTHORITY_NOT_EXECUTABLE');
    expect(props.additionalAuthorities.description).toContain('KERNEL_AUTHORITIES_ON_ACCOUNT');
    expect(props.expiresAt.description).toMatch(/RFC 3339/);
    expect(open.inputSchema.required).not.toContain('additionalAuthorities');
    expect(open.inputSchema.required).not.toContain('expiresAt');
  });

  it('without the fields, sends neither', async () => {
    const g = await gateway();
    try {
      await open.run(g.client, { identityId: 'id', intent: {}, confirm: true });
      expect(g.bodies).toHaveLength(1);
      expect(g.bodies[0]).not.toHaveProperty('additional_authorities');
      expect(g.bodies[0]).not.toHaveProperty('expires_at');
    } finally { await g.close(); }
  });

  it('with the fields, the gateway receives them - the SDK sends them, nothing drops them', async () => {
    const g = await gateway();
    try {
      await open.run(g.client, { identityId: 'id', intent: {}, additionalAuthorities: [FIRM.toUpperCase(), FIRM], expiresAt: SOON, confirm: true });
      // normalised by the shared SDK validation: lower-cased and de-duplicated, the deadline in RFC 3339
      expect(g.bodies[0]).toMatchObject({ additional_authorities: [FIRM], expires_at: SOON });
    } finally { await g.close(); }
  });

  it('refuses a bad value through the shared SDK validation before anything is sent', async () => {
    const g = await gateway();
    try {
      await expect(open.run(g.client, { identityId: 'id', intent: {}, additionalAuthorities: ['https://fictional-firm.example'], confirm: true }))
        .rejects.toMatchObject({ code: 'INVALID_ADDITIONAL_AUTHORITIES' });
      await expect(open.run(g.client, { identityId: 'id', intent: {}, expiresAt: 'soon', confirm: true }))
        .rejects.toMatchObject({ code: 'INVALID_EXPIRES_AT' });
      expect(g.bodies).toEqual([]);
    } finally { await g.close(); }
  });

  it('no longer carries the version-sniffing workaround', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tools.ts'), 'utf8');
    expect(src).not.toContain('HEADER_FIELDS_UNSUPPORTED');
    expect(src).not.toContain('assertHeaderFieldsSupported');
    expect(src).not.toMatch(/import \* as \w+ from '@certen\.io\/sdk'/);
  });
});

describe('certen_transaction_open execution: kernel', () => {
  const intent = { adiUrl: ADI, legs: [{ chain: 'base-sepolia', toAddress: `0x${'22'.repeat(20)}`, amount: '0.5' }] };
  const run = async (change?: Parameters<typeof honestKernel>[1]) => {
    let body: Record<string, unknown> | undefined;
    const client = { transaction: { create: async (p: { intent: unknown; execution?: string }) => { body = p as never; return (await honestKernel({ intent: p.intent }, { publicKey: '11'.repeat(32), ...change })).body; } }, chains: { list: async () => ({ chains: [] }) } };
    const out = await open.run(client as never, { identityId: 'id', intent, execution: 'kernel', confirm: true }) as Record<string, any>;
    return { body, out };
  };
  it('is passed on, and comes back with what a signature would authorise', async () => {
    const { body, out } = await run();
    expect(body).toMatchObject({ execution: 'kernel' });
    expect(out.signing).toMatchObject({ kind: 'kernel payment', legs: [{ valueWei: '500000000000000000' }] });
  });
  it('the subject and the claims of the intent are passed on and shown, and without them nothing is claimed', async () => {
    const subject = { adi: 'acc://fictional-agent.acme', type: 'agent' };
    const claiming = { ...intent, grantRef: { grantId: 'g1', version: 1, grantHash: `0x${'ab'.repeat(32)}` } };
    let body: Record<string, unknown> | undefined;
    const client = { transaction: { create: async (p: Record<string, unknown>) => { body = p; return (await honestKernel({ intent: p.intent as never, subject: p.subject } as never, { publicKey: '11'.repeat(32) })).body; } }, chains: { list: async () => ({ chains: [] }) } };
    const out = await open.run(client as never, { identityId: 'id', intent: claiming, subject, execution: 'kernel', confirm: true }) as Record<string, any>;
    expect(body).toMatchObject({ subject });
    expect(JSON.stringify(out.signing)).toContain('Claims to be for the agent acc://fictional-agent.acme');
    expect(JSON.stringify((await run()).out.signing)).not.toContain('Claims');
  });
  it('a call that names no event is refused before anything is opened, and the tool says that it needs one', async () => {
    const g = await gateway();
    const call = { target: `0x${'22'.repeat(20)}`, functionSignature: 'poke()', args: [], value: '0' };
    const go = (contractCall: object) => open.run(g.client, { identityId: 'id', intent: { adiUrl: ADI, legs: [{ chainId: 84532, contractCall }] }, execution: 'kernel', confirm: true });
    try {
      await expect(go(call)).rejects.toMatchObject({ code: 'EFFECT_REQUIRED' });
      expect(g.bodies).toEqual([]);
      const expectedEvents = [{ contract: call.target, topic0: `0x${'01'.repeat(32)}` }];
      await go({ ...call, expectedEvents }).catch(() => undefined);
      expect(g.bodies).toMatchObject([{ intent: { legs: [{ contractCall: { expectedEvents } }] } }]);
      expect((open.inputSchema as any).properties.intent.description).toMatch(/expectedEvents.*EFFECT_REQUIRED/s);
    } finally { await g.close(); }
  });
  it('an amount that can only be wei is refused before anything is opened; any that could be meant goes on', async () => {
    const g = await gateway();
    const go = (leg: object, tool = open) => tool.run(g.client, { identityId: 'id', intent: { legs: [{ chain: 'base-sepolia', toAddress: `0x${'11'.repeat(20)}`, ...leg }] }, execution: 'kernel', confirm: true });
    const call = { target: `0x${'22'.repeat(20)}`, functionSignature: 'poke()', args: [], value: '1000', expectedEvents: [{ contract: `0x${'22'.repeat(20)}`, topic0: `0x${'01'.repeat(32)}` }] };
    const opened = () => g.bodies.filter((b) => 'intent' in b).length;
    try {
      // The bound is 10^13, as the changelog says; a fraction of zeros is the same number.
      for (const leg of [{ amount: '10000000000000' }, { amount: '10000000000000.0' }, { amount: '1000000000000000000.0' }, { amount: '1000000000000000000.' }, { amount: '1000.00', contractCall: call }, { amount: '1000000000000000' }, { amount: '1000000000000000000' }, { amount: 1e15 }, { amount: '1000', contractCall: call }]) {
        await expect(go(leg), JSON.stringify(leg)).rejects.toMatchObject({ code: 'INVALID_AMOUNT', message: expect.stringMatching(/WHOLE units.*Nothing was opened/s) });
      }
      const estimate = ALL_TOOLS.find((t) => t.name === 'certen_intent_quote')!;
      await expect(estimate.run(g.client, { intent: { legs: [{ chain: 'base-sepolia', amount: '1000000000000000000' }] } })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
      expect(g.bodies).toEqual([]);
      // The whole supply of TEL, a token with a large supply, a call beside a zero, a call beside the same sum in whole units.
      const right = [{ amount: '100000000000' }, { amount: '9999999999999' }, { amount: '9999999999999.0' }, { amount: '0.5' }, { amount: '420690000000000', tokenAddress: `0x${'33'.repeat(20)}`, tokenDecimals: 18 }, { amount: '0', contractCall: call }, { amount: '0.000000000000001', contractCall: call }];
      for (const [i, leg] of right.entries()) { await go(leg).catch((e) => { expect(e.code, JSON.stringify(leg)).not.toBe('INVALID_AMOUNT'); }); expect(opened(), JSON.stringify(leg)).toBe(i + 1); }
    } finally { await g.close(); }
  });
  it('the single-transfer shape is refused by the tool itself, before any request: neither the gateway nor the SDK is asked', async () => {
    const asked: string[] = [];
    const client = new Proxy({}, { get: (_t, resource) => new Proxy({}, { get: (_r, method) => async () => { asked.push(`${String(resource)}.${String(method)}`); return {}; } }) }) as never;
    const shape = { fromChain: 'base-sepolia', toChain: 'base-sepolia', toAddress: `0x${'11'.repeat(20)}`, amount: '1000' };
    for (const intent of [shape, { ...shape, legs: null }, {}]) {
      await expect(open.run(client, { identityId: 'id', intent, execution: 'kernel', confirm: true })).rejects.toMatchObject({ code: 'KERNEL_INTENT_INVALID', message: expect.stringMatching(/WHOLE units.*Nothing was opened/s) });
    }
    expect(asked).toEqual([]);
    expect((open.inputSchema as any).properties.intent.description).toMatch(/KERNEL_INTENT_INVALID before anything is opened/);
  });
  it('no tool says that the amount of a leg is in base units', () => {
    for (const t of ALL_TOOLS) expect(JSON.stringify([t.description, t.inputSchema]), t.name).not.toMatch(/[Aa]mounts are base units/);
    for (const name of ['certen_transaction_open', 'certen_intent_quote']) expect((ALL_TOOLS.find((t) => t.name === name)!.inputSchema as any).properties.intent.description).toMatch(/`amount` is in WHOLE units.*`contractCall.value` in base units \(wei\)/s);
  });
  it('the tools say that `kernel` is what the hosted gateway takes, and where an amount is not in whole units', () => {
    for (const name of ['certen_transaction_open', 'certen_intent_quote']) {
      const { execution, intent } = (ALL_TOOLS.find((t) => t.name === name)!.inputSchema as any).properties;
      expect(execution.description, name).not.toMatch(/OPTIONAL|usual way/);
      expect(execution.description, name).toMatch(/hosted gateway.*LEGACY_INTAKE_CLOSED/s);
      expect(intent.description, name).toMatch(/\{fromChain,toChain,\.\.\.\}.*`execution` `kernel`.*base units/s);
    }
  });
  it('a payment that is not the one asked for comes back as a failed check', async () => {
    const { out } = await run({ change: (p) => { p.legs[0]!.calls![0]!.value = 1n; } });
    expect(out.signing).toBeUndefined();
    expect(out.signing_check).toMatchObject({ ok: false, code: 'SIGNING_DATA_MISMATCH' });
  });
});
