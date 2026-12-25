import { describe, expect, expectTypeOf, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  KERNEL_ACCOUNT_RULES, WEBHOOK_EVENTS, isKernelAccountRule, isKnownWebhookEvent, isWebhookEvent, signWebhookPayload, constructWebhookEvent,
  type KernelAccountRule, type WebhookEventPayloads, type WebhookKernelAccount,
} from '../src/index.js';

/**
 * The two events of the gateway's daily check of kernel accounts. The fixture is the gateway's (api-gateway test/fixtures/webhooks/kernel-account-events.json,
 * the same bytes): its rule list is the gateway's judge's, and its payloads are what the gateway queued on Postgres.
 */
const TEXT = readFileSync(new URL('./fixtures/webhooks/kernel-account-events.json', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SHARED = JSON.parse(TEXT) as { events: string[]; rules: string[]; deliveries: { case: string; event_type: string; payload: Record<string, unknown> }[] };
const SECRET = 'kernel-account-events-secret';

/** Every field of the payload type, and no other: a field added to or taken from the type fails the typecheck here. */
const FIELDS: Record<keyof WebhookKernelAccount, 'string' | 'number' | 'object'> = {
  chain: 'string', chain_id: 'number', kernel: 'string', account: 'string', control: 'string', problems: 'object', checked_at: 'string',
};
const PROBLEM_FIELDS: Record<keyof WebhookKernelAccount['problems'][number], 'string'> = { rule: 'string', about: 'string', message: 'string' };

describe('kernel_account.at_risk and kernel_account.well', () => {
  it('are the bytes the gateway has', () => {
    expect(createHash('sha256').update(TEXT).digest('hex')).toBe('ba1065d4eea47f4436e1c64d7477e3a56447ed7581f02e29c2c23884449f0bde');
  });

  it('are known events with a payload type', () => {
    expect(SHARED.events).toEqual([WEBHOOK_EVENTS.KernelAccountAtRisk, WEBHOOK_EVENTS.KernelAccountWell]);
    for (const e of SHARED.events) expect(isKnownWebhookEvent(e)).toBe(true);
    expectTypeOf<WebhookEventPayloads['kernel_account.at_risk']>().toEqualTypeOf<WebhookKernelAccount>();
    expectTypeOf<WebhookEventPayloads['kernel_account.well']>().toEqualTypeOf<WebhookKernelAccount>();
  });

  it('list every rule the gateway can name, in its order', () => {
    expect([...KERNEL_ACCOUNT_RULES]).toEqual(SHARED.rules);
    for (const r of SHARED.rules) expect(isKernelAccountRule(r)).toBe(true);
    expect([isKernelAccountRule('brand_new_rule'), isKernelAccountRule(''), isKernelAccountRule(null)]).toEqual([false, false, false]);
    expectTypeOf<KernelAccountRule>().toEqualTypeOf<(typeof KERNEL_ACCOUNT_RULES)[number]>();
  });

  for (const d of SHARED.deliveries) {
    it(`a delivery the gateway queued, signed and read back: ${d.event_type} (${d.case})`, () => {
      const s = signWebhookPayload(SECRET, d.payload, { timestamp: 1_797_900_000, event: d.event_type, deliveryId: 'del-1' });
      const hook = constructWebhookEvent({ body: s.canonicalPayload, secret: SECRET, now: 1_797_900_000, headers: s.headers });
      expect(hook.type).toBe(d.event_type);
      const narrowed = isWebhookEvent(hook, 'kernel_account.at_risk') || isWebhookEvent(hook, 'kernel_account.well');
      expect(narrowed).toBe(true);
      const p = hook.payload as WebhookKernelAccount;
      expect(Object.keys(p).sort()).toEqual(Object.keys(FIELDS).sort());
      for (const [k, t] of Object.entries(FIELDS)) expect(typeof p[k as keyof WebhookKernelAccount], k).toBe(t);
      expect(Array.isArray(p.problems)).toBe(true);
      expect(p.problems.length > 0).toBe(d.event_type === WEBHOOK_EVENTS.KernelAccountAtRisk);
      for (const problem of p.problems) {
        for (const k of Object.keys(problem)) expect(Object.keys(PROBLEM_FIELDS)).toContain(k);
        for (const [k, t] of Object.entries(problem)) expect(typeof t, k).toBe(PROBLEM_FIELDS[k as keyof typeof PROBLEM_FIELDS]);
        expect(isKernelAccountRule(problem.rule)).toBe(true);
        expect(problem.message.length).toBeGreaterThan(0);
      }
    });
  }

  it('the guide names both events and every rule', () => {
    const guide = readFileSync(new URL('../../../docs/guides/receive-webhooks.md', import.meta.url), 'utf8');
    for (const e of SHARED.events) expect(guide).toContain(`\`${e}\``);
    for (const r of KERNEL_ACCOUNT_RULES) expect(guide).toMatch(new RegExp(`\\|\\s*\`${r}\`\\s*\\|`));
  });
});
