/**
 * C06-A8: legs on several chains in the order the signers give them. The order is the header's metadata, one of two texts; the builder writes it
 * with staggered windows, the review says it in words (serviced, never enforced) or refuses what no relayer would run, and the signing check
 * compares it with the request. No network; FICTIONAL accounts and kernels.
 */
import { describe, it, expect } from 'vitest';
import {
  KERNEL_ORDER_SENTENCE, KERNEL_ORDER_TEXT, KERNEL_EPOCH_SELECTOR, buildKernelIntent, checkIntentSigning, describeKernelOrder, kernelOrderFromIntent,
  kernelOrderMetadata, kernelOrderOf, kernelOrderedEnds, matchKernelPayment, reviewKernelIntent, type KernelEvmReader,
} from '../src/index.js';
import { KEY_PAGE } from './helpers/honest-gateway.js';
import { ADI, honestKernel } from './helpers/honest-kernel.js';

const NOW = 1_800_000_000;
const PRINCIPAL = 'acc://harbor.acme/intents';
const K1 = '0x' + '1a'.repeat(20);
const SEPOLIA = 11155111n;
const BASE = 84532n;
const ARB = 421614n;
const RECIPIENT = '0x' + '77'.repeat(20);
const evm: KernelEvmReader = { getCode: async () => '0x6080', call: async (_c, _t, data) => (data === KERNEL_EPOCH_SELECTOR ? '0x' + 'e0'.repeat(32) : '0x') };
const legs = (...chains: bigint[]) => chains.map((chainId) => ({ chainId, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }] }));
const hex = (s: string) => '0x' + Buffer.from(s, 'utf8').toString('hex');
const rules = (intent: Awaited<ReturnType<typeof buildKernelIntent>>) => reviewKernelIntent(intent, { now: NOW, accountAuthorities: [{ url: 'acc://harbor.acme/book' }] })
  .filter((f) => f.rule === 'leg_order');

describe('the text', () => {
  it('is one of two, and anything else beginning certen-order is refused by name', () => {
    expect(kernelOrderMetadata('stop')).toBe(hex('certen-order/1;on-failure=stop'));
    expect([kernelOrderOf(kernelOrderMetadata('stop')), kernelOrderOf(kernelOrderMetadata('continue').slice(2))]).toEqual(['stop', 'continue']);
    for (const none of [undefined, null, '', hex('a note'), hex('certen'), hex(' certen-order/1;on-failure=stop')]) expect(kernelOrderOf(none)).toBeNull();
    for (const bad of ['certen-order', 'certen-order/1;on-failure=stop ', 'CERTEN-ORDER/1;on-failure=stop', 'certen-order/2;on-failure=stop', 'certen-ordering']) {
      expect(() => kernelOrderOf(hex(bad))).toThrow(expect.objectContaining({ code: 'KERNEL_ORDER_NOT_UNDERSTOOD' }));
    }
    expect(() => kernelOrderOf('0xzz')).toThrow();
  });
  it('the words say serviced, and who can run a later leg early', () => {
    expect(describeKernelOrder('stop', ['base-sepolia', 'ethereum-sepolia'])).toBe(
      `the chains run one after the other, in this order: base-sepolia, then ethereum-sepolia; if one can never run, those after it are held back and never run. ${KERNEL_ORDER_SENTENCE}`);
    expect(describeKernelOrder('continue', ['a', 'b'])).toMatch(/run all the same/);
    expect(KERNEL_ORDER_SENTENCE).toMatch(/serviced, not enforced.*third party who proves a later leg himself can run it early/);
  });
});

describe('buildKernelIntent with an order', () => {
  it('writes the text in the header and staggers the windows', async () => {
    const it2 = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, notAfter: NOW + 86_400, order: 'stop', legs: legs(BASE, SEPOLIA, ARB) });
    expect(it2.header.metadata).toBe(hex(KERNEL_ORDER_TEXT.stop));
    expect(it2.legs.map((l) => Number(l.notAfter))).toEqual([NOW + 86_400 - 14_400, NOW + 86_400 - 7200, NOW + 86_400]);
    const own = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, notAfter: NOW + 9000, order: 'continue', orderLegSeconds: [600, 3000], legs: legs(BASE, SEPOLIA) });
    expect(own.legs.map((l) => Number(l.notAfter))).toEqual([NOW + 6000, NOW + 9000]);
  });
  it('refuses a window too short, metadata beside it, windows that do not rise, two legs on one chain', async () => {
    const build = (o: Record<string, unknown>, l = legs(BASE, SEPOLIA)) => buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, legs: l, ...o }).then(() => 'built', (e) => `${e.code} ${e.message}`);
    expect(await build({ order: 'stop', notAfter: NOW + 14_399 })).toMatch(/KERNEL_WINDOW_INVALID .*would be enough/);
    expect(await build({ order: 'stop', notAfter: NOW + 14_400 })).toBe('built');
    expect(await build({ order: 'stop', metadata: '0x01' })).toMatch(/KERNEL_BUILD_INVALID/);
    expect(await build({ order: 'stop' }, legs(BASE, SEPOLIA).map((l, i) => ({ ...l, notAfter: NOW + 5000 - i })))).toMatch(/KERNEL_WINDOW_INVALID .*each leg ends after the one before it/);
    expect(await build({ order: 'stop' }, [...legs(BASE, SEPOLIA), { chainId: BASE, kernel: '0x' + '2b'.repeat(20), calls: [{ target: RECIPIENT, value: 1n }] }])).toMatch(/both on chain 84532/);
    expect(await build({ metadata: hex('certen-order/9') })).toMatch(/KERNEL_ORDER_NOT_UNDERSTOOD/);
    expect(await build({ order: 'after' })).toMatch(/KERNEL_BUILD_INVALID/);
  });
  it('without an order: the header and windows as before', async () => {
    const a = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, notAfter: NOW + 9000, legs: legs(BASE, SEPOLIA) });
    expect([a.header.metadata, a.legs.map((l) => Number(l.notAfter))]).toEqual([undefined, [NOW + 9000, NOW + 9000]]);
    expect(rules(a)).toEqual([]);
  });
});

describe('the review', () => {
  it('says the order in words before signing', async () => {
    const a = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, notAfter: NOW + 86_400, order: 'continue', legs: legs(BASE, ARB) });
    expect(rules(a)).toEqual([{ rule: 'leg_order', level: 'warn', message: describeKernelOrder('continue', ['base-sepolia', 'arbitrum-sepolia']) }]);
  });
  it('refuses what no relayer would run, or would keep badly', async () => {
    const a = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, notAfter: NOW + 86_400, legs: legs(BASE, ARB) });
    expect(rules({ ...a, header: { ...a.header, metadata: hex('certen-order/1;on-failure=retry') } }).map((f) => f.level)).toEqual(['refuse']);
    expect(rules({ ...a, header: { ...a.header, metadata: kernelOrderMetadata('stop') } })).toEqual([expect.objectContaining({ level: 'refuse', message: expect.stringMatching(/not after leg 0/) })]);
    expect(rules({ ...a, header: { ...a.header, metadata: hex('a note of my own') } })).toEqual([]);
  });
});

describe('which intents ask for an order', () => {
  const two = [{ chain: 'base-sepolia', toAddress: RECIPIENT, amount: '1' }, { chain: 'arbitrum-sepolia', toAddress: RECIPIENT, amount: '1' }];
  it.each<[string, Record<string, unknown>, string | null]>([
    ['nothing', {}, null], ['stop', { rollbackPolicy: 'stop' }, 'stop'], ['sequential', { executionMode: 'sequential' }, 'stop'],
    ['sequential, go on', { executionMode: 'sequential', rollback_policy: 'continue_on_failure' }, 'continue'], ['go on alone', { rollbackPolicy: 'continue_on_failure' }, null],
    ['parallel', { executionMode: 'parallel' }, null],
  ])('%s', (_n, over, want) => expect(kernelOrderFromIntent({ legs: two, ...over })).toBe(want));
  it('a dependency on a leg of another chain; one chain has none; what cannot be kept is refused', () => {
    expect(kernelOrderFromIntent({ legs: [two[0], { ...two[1], dependsOnLegs: ['leg-1'] }] })).toBe('stop');
    expect(kernelOrderFromIntent({ legs: [two[0], two[0]], rollbackPolicy: 'stop' })).toBeNull();
    for (const bad of [{ legs: two, executionMode: 'atomic' }, { legs: two, executionMode: 'parallel', rollbackPolicy: 'stop' }, { legs: [...two, two[0]], executionMode: 'sequential' }]) {
      expect(() => kernelOrderFromIntent(bad)).toThrow();
    }
  });
});

describe('signing an ordered payment from the gateway', () => {
  const intent = { adiUrl: ADI, executionMode: 'sequential', legs: [{ chain: 'base-sepolia', toAddress: RECIPIENT, amount: '1' }, { chain: 'arbitrum-sepolia', toAddress: RECIPIENT, amount: '2' }] };
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const check = async (sd: unknown, i: Record<string, unknown> = intent) => checkIntentSigning(sd, { adiUrl: ADI, intent: i, execution: 'kernel', expiresAt, signerKeyPage: KEY_PAGE })
    .then((s) => s.text.join('\n'), (e) => `${e.code} ${e.message}`);
  it('shows the order in words, and is signed only for the order asked for', async () => {
    const a = await honestKernel({ intent, expires_at: expiresAt }, { publicKey: '11'.repeat(32) });
    const text = await check(a.body.signing_data);
    expect(text).toContain(describeKernelOrder('stop', ['base-sepolia', 'arbitrum-sepolia']));
    expect(text).not.toMatch(/each chain runs its part on its own/);
    expect(await check(a.body.signing_data, { ...intent, rollbackPolicy: 'continue_on_failure' })).toMatch(/SIGNING_DATA_MISMATCH .*order of the legs/);
    expect(await check(a.body.signing_data, { ...intent, executionMode: undefined })).toMatch(/SIGNING_DATA_MISMATCH .*order of the legs/);
  });
  it('a gateway that drops the order, or adds one, is not signed for', async () => {
    const plain = await honestKernel({ intent: { ...intent, executionMode: undefined }, expires_at: expiresAt }, { publicKey: '11'.repeat(32) });
    expect(await check(plain.body.signing_data)).toMatch(/SIGNING_DATA_MISMATCH .*order of the legs/);
    const added = await honestKernel({ intent, expires_at: expiresAt }, { publicKey: '11'.repeat(32) });
    expect(await check(added.body.signing_data, { ...intent, executionMode: undefined })).toMatch(/SIGNING_DATA_MISMATCH/);
  });
  it('the end set inside the intent binds an ordered payment too: its last leg ends there, no leg later', async () => {
    const at = (h: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + h * 3_600_000).toISOString();
    const own = { ...intent, expiresAt: at(20) };
    const of = async (end: string) => {
      const a = await honestKernel({ intent, expires_at: end }, { publicKey: '11'.repeat(32) });
      return checkIntentSigning(a.body.signing_data, { adiUrl: ADI, intent: own, execution: 'kernel', signerKeyPage: KEY_PAGE })
        .then((r) => r.text.join('\n'), (e) => `${e.code} ${e.message}`);
    };
    expect(await of(at(20))).toContain(describeKernelOrder('stop', ['base-sepolia', 'arbitrum-sepolia']));
    expect(await of(at(23))).toMatch(/SIGNING_DATA_MISMATCH .*end of the window/);
    expect(await of(at(19))).toMatch(/SIGNING_DATA_MISMATCH .*end of the window/);
  });
  it('the windows of an ordered payment are checked against the end asked for', () => {
    const end = Math.floor(Date.parse(expiresAt) / 1000);
    expect(kernelOrderedEnds(end, end - 86_400, [7200, 7200])).toEqual([end - 7200, end]);
  });
  it('matchKernelPayment: the order of the request against the header', async () => {
    const a = await honestKernel({ intent, expires_at: expiresAt }, { publicKey: '11'.repeat(32) });
    const chains = [{ chainId: 84532, calls: [{ target: RECIPIENT, value: '1000000000000000000', data: '0x' }] }, { chainId: 421614, calls: [{ target: RECIPIENT, value: '2000000000000000000', data: '0x' }] }];
    const m = (order?: 'stop' | 'continue', sd: any = a.body.signing_data) => { try { matchKernelPayment(sd, { adiUrl: ADI, chains, expiresAt, ...(order ? { order } : {}) }); return 'match'; } catch (e: any) { return e.details?.field ?? e.message; } };
    expect([m('stop'), m('continue'), m()]).toEqual(['match', 'the order of the legs', 'the order of the legs']);
    const sd = JSON.parse(JSON.stringify(a.body.signing_data));
    sd.transaction.header.metadata = hex('certen-order/1;on-failure=Stop').slice(2);
    expect(m('stop', sd)).toBe('the order of the legs');
  });
});
