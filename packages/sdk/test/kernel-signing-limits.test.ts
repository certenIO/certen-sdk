import { describe, expect, it } from 'vitest';
import { checkIntentSigning } from '../src/index.js';
import { ADI, honestKernel } from './helpers/honest-kernel.js';

/**
 * Review M3-1 N-1: before a kernel payment is signed, every limit the request sets is read from it, and every member that a kernel payment cannot carry
 * is refused by name: a wrong gateway could otherwise give an entry that is good for longer, or in another order, than was asked.
 */
const PUB = '11'.repeat(32);
const TO = `0x${'22'.repeat(20)}`;
const leg = { chain: 'base-sepolia', toAddress: TO, amount: '1' };
const check = async (asked: Record<string, unknown>, sentBy: Record<string, unknown> = { intent: { legs: asked.legs } }) => {
  const a = await honestKernel(sentBy, { publicKey: PUB });
  return checkIntentSigning(a.body.signing_data, { adiUrl: ADI, intent: asked, execution: 'kernel', signerPublicKey: PUB });
};
const refused = (why: RegExp) => ({ code: 'SIGNING_EXPECTATION_UNAVAILABLE', message: expect.stringMatching(why) });

describe('the end of a kernel payment', () => {
  const at = (s: number) => new Date((Math.floor(Date.now() / 1000) + s) * 1000).toISOString();
  it('is the one the request names: an entry good for longer is refused', async () => {
    const soon = at(3600);
    await expect(check({ legs: [leg], expiresAt: soon })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/end of the window/) });
    expect((await check({ legs: [leg], expiresAt: soon }, { intent: { legs: [leg] }, expires_at: soon })).expiresAt).toBe(soon.replace('.000Z', 'Z').replace(/Z$/, '.000Z'));
  });
  it('may be three days ahead, as the gateway allows, when the request says so', async () => {
    const later = at(3 * 86_400);
    await expect(check({ legs: [leg], expiresAt: later }, { intent: { legs: [leg] }, expires_at: later })).resolves.toBeTruthy();
  });
  it('is refused when the caller and the request name two ends (review M3-2 E2)', async () => {
    const a = await honestKernel({ intent: { legs: [leg] }, expires_at: at(3600) }, { publicKey: PUB });
    await expect(checkIntentSigning(a.body.signing_data, { adiUrl: ADI, intent: { legs: [leg], expiresAt: at(3600) }, execution: 'kernel', signerPublicKey: PUB, expiresAt: at(7200) }))
      .rejects.toMatchObject(refused(/expiresAt and intent.expiresAt differ/));
  });
  it('is refused when the request does not say it as a time', async () => {
    await expect(check({ legs: [leg], expiresAt: 'tomorrow' })).rejects.toMatchObject(refused(/expiresAt/));
  });
});

describe('what a kernel payment cannot carry is refused by name', () => {
  const other = { ...leg, chain: 'arbitrum-sepolia' };
  it.each([
    ['executionMode "atomic" over two chains (review M3-2 O4)', { executionMode: 'atomic', legs: [leg, other] }, /all or nothing between chains cannot be kept/],
    ['a leg that depends on none before it', { legs: [{ ...leg, dependsOnLegs: ['z'] }] }, /depends on z/],
    // Until VF-26 no claim could be carried. Now one that is none is refused (kernel-claims.test.ts has those that are).
    ['a grantRef that is none', { grantRef: 'g', legs: [leg] }, /grant is not an object/],
    ['a policyHash that is none', { policyHash: 'p', legs: [leg] }, /policyHash/],
    ['a subject inside the intent', { subject: 's', legs: [leg] }, /subject/],
    ['two afterTx on one chain', { legs: [{ ...leg, afterTx: '0a'.repeat(32) }, { ...leg, afterTx: '0b'.repeat(32) }] }, /afterTx/],
  ])('%s', async (_n, asked, why) => {
    await expect(check(asked as Record<string, unknown>)).rejects.toMatchObject(refused(why));
  });
  // Refused as a whole until the header carried an order (C06-A8). Now it is signed if the entry says it, and never if the gateway left it out.
  it.each([
    ['rollbackPolicy "stop" over two chains', { rollbackPolicy: 'stop', legs: [leg, other] }],
    ['executionMode "sequential" over two chains', { executionMode: 'sequential', legs: [leg, other] }],
    ['a leg that depends on one of another chain', { legs: [{ ...leg, legId: 'a' }, { ...other, dependsOnLegs: ['a'] }] }],
    ['depends_on_legs across chains (review M3-2 D3)', { legs: [{ ...leg, legId: 'a' }, { ...other, depends_on_legs: ['a'] }] }],
    ['rollback_policy "stop" over two chains (review M3-2 O2)', { rollback_policy: 'stop', legs: [leg, other] }],
  ])('an order between chains: %s', async (_n, asked) => {
    const request = asked as { legs: Record<string, unknown>[] } & Record<string, unknown>;
    await expect(check(request, { intent: request })).resolves.toBeTruthy();
    const dropped = { intent: { legs: request.legs.map(({ dependsOnLegs: _a, depends_on_legs: _b, ...l }) => l) } };
    await expect(check(request, dropped)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/order of the legs/) });
  });
  it('and what it can carry is still signed', async () => {
    await expect(check({ rollbackPolicy: 'stop', legs: [leg, { ...leg, legId: 'b', dependsOnLegs: ['leg-1'] }] })).resolves.toBeTruthy();
    await expect(check({ rollbackPolicy: 'continue_on_failure', executionMode: 'parallel', legs: [leg, other] })).resolves.toBeTruthy();
  });
});
