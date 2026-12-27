import { describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { assertCallEffects, CertenClient, eventTopic } from '../src/index.js';
import { gatewayEffectRefusal } from './helpers/gateway-effect-rule.js';
import { KERNEL } from './helpers/honest-kernel.js';

/** A call from a kernel account names an event, or the gateway refuses it: the SDK says so before anything is sent. */
const TO = `0x${'22'.repeat(20)}`;
const CALL = { target: TO, functionSignature: 'buy(bytes32)', args: [`0x${'ab'.repeat(32)}`], value: '0' };
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

describe('eventTopic', () => {
  it.each([
    ['Transfer(address,address,uint256)', TRANSFER],
    [' event Transfer( address , address, uint256 ) ', TRANSFER],
    ['Approval(address,address,uint256)', '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'],
    ['Paused(address)', '0x62e78cea01bee320cd4e420270b5ea74000d11b0c9f74754ebdbfc544b05a258'],
  ])('%s', (signature, topic) => expect(eventTopic(signature)).toBe(topic));
  it('takes tuples and arrays', () => expect(eventTopic('Filled((address,uint256)[2],bytes[],bool)')).toMatch(/^0x[0-9a-f]{64}$/));
  it.each([
    ['Transfer', /not name/], ['Transfer(address', /not name/], ['Transfer(address,uint)', /write uint256 for uint/], ['Set(int[])', /write int256\[\] for int\[\]/],
    ['Transfer(address indexed from)', /no type/], ['Transfer(address,)', /missing/], ['T(uint255)', /no type/], ['T(bytes33)', /no type/], ['T(address)(bool)', /./], ['T((address)', /brackets/], ['', /not name/],
  ])('refuses "%s", which would hash to an event that never comes', (signature, why) => {
    expect(() => eventTopic(signature)).toThrow(expect.objectContaining({ code: 'INVALID_EVENT_SIGNATURE', message: expect.stringMatching(why) }));
  });
});

describe('a kernel payment with a call that names no event', () => {
  const leg = (call: object, more: object = {}) => ({ chain: 'base-sepolia', contractCall: call, ...more });
  const event = { contract: TO, topic0: TRANSFER };
  it.each([
    ['no events', { legs: [leg(CALL)] }, true], ['an empty list', { legs: [leg({ ...CALL, expectedEvents: [] })] }, true],
    ['a list that is none', { legs: [leg({ ...CALL, expectedEvents: 'x' })] }, true], ['the other spelling', { legs: [{ chain: 'base-sepolia', contract_call: CALL }] }, true],
    ['only the second leg', { legs: [leg({ ...CALL, expectedEvents: [event] }), leg(CALL)] }, true],
    ['one event', { legs: [leg({ ...CALL, expectedEvents: [event] })] }, false], ['a transfer', { legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '1' }] }, false],
  ])('%s: refused exactly when the gateway refuses it', (_n, intent, no) => {
    expect(gatewayEffectRefusal(intent)?.body.code === 'EFFECT_REQUIRED').toBe(no);
    const run = () => assertCallEffects(intent as never);
    if (no) expect(run).toThrow(expect.objectContaining({ code: 'EFFECT_REQUIRED', status: 0 })); else expect(run).not.toThrow();
  });
  it.each([
    ['its own Executed event', { expectedEvents: [{ contract: KERNEL, topic0: eventTopic('Executed(bytes32,bytes32,address)') }] }, {}, 'EFFECT_UNPROVABLE'],
    ['the same event of another contract', { expectedEvents: [{ contract: TO, topic0: eventTopic('Executed(bytes32,bytes32,address)') }] }, {}, null],
    ['an event of an address with a wrong checksum', { expectedEvents: [{ ...event, contract: '0x9f452b98e33fF3F973a12ee9333B33082D824816' }] }, {}, 'KERNEL_INTENT_INVALID'],
    ['a target with a wrong checksum', { target: '0x9f452b98e33fF3F973a12ee9333B33082D824816', expectedEvents: [event] }, {}, 'KERNEL_INTENT_INVALID'],
    ['an amount that is the value in wei', { value: '1500000000000000', expectedEvents: [event] }, { amount: '1500000000000000' }, 'KERNEL_INTENT_INVALID'],
    ['an amount that is the value in whole units', { value: '1500000000000000', expectedEvents: [event] }, { amount: '0.0015' }, null],
    ['an amount of zero beside a value', { value: '1500000000000000', expectedEvents: [event] }, { amount: '0' }, null],
  ])('the stand-in refuses what the gateway refuses: %s', (_n, call, more, code) => {
    expect(gatewayEffectRefusal({ legs: [leg({ ...CALL, ...call }, more)] }, KERNEL)?.body.code ?? null).toBe(code);
  });
  it('execute.contractCall and transaction.create send nothing and sign nothing; the format of before is untouched', async () => {
    const seen: string[] = [];
    const server = http.createServer((q, r) => { seen.push(q.url!); q.resume(); r.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ intent_id: 'i', status: 'signing_required' })); });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const client = new CertenClient({ apiKey: 'k', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
    let signed = 0;
    const sign = () => { signed += 1; return 'ff'.repeat(64); };
    const kernel = { execution: 'kernel' as const, identityId: 'i', adiUrl: 'acc://a.acme', chain: 'base-sepolia', publicKey: '11'.repeat(32), contractCall: CALL, sign };
    try {
      await expect(client.execute.contractCall(kernel)).rejects.toMatchObject({ code: 'EFFECT_REQUIRED' });
      await expect(client.transaction.create({ identityId: 'i', execution: 'kernel', intent: { legs: [leg(CALL)] } } as never)).rejects.toMatchObject({ code: 'EFFECT_REQUIRED' });
      expect([seen, signed]).toEqual([[], 0]);
      await client.transaction.create({ identityId: 'i', intent: { legs: [leg(CALL)] } } as never);
      expect(seen).toEqual(['/v1/transaction']);
    } finally { server.close(); }
  });
});
