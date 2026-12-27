/** What a leg asks for, in words: read from the payload in its one right form, held against the SDK that writes it, and silent about anything else. */
import { describe, expect, it } from 'vitest';
import { encodeKernelCalls } from '../../sdk/src/kernel/wire.js';
import { unhex, word } from '../src/zk/bytes.js';
import { chainWords, instructionLines, readCalls, type AskedCall, type Instruction } from '../src/zk/instruction.js';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const call = (over: object = {}) => ({ target: A, value: 0n, data: '0x', minGas: 0n, checkReturn: false, ...over });
const say = (calls: AskedCall[] | null, ran: boolean | null = true, id = '84532', kind: Instruction['kind'] = 'calls'): string[] => instructionLines({ chain: { id, name: null, testNetwork: null }, kind, calls }, ran);
const ask = (over: Partial<AskedCall> = {}): AskedCall => ({ to: A, value: '0', token: null, data: '0x', ...over });

describe('the payload', () => {
  const sets = [[], [call()], [call({ value: 5n, data: '0x01' }), call({ target: B, data: `0x${'cd'.repeat(32)}`, checkReturn: true, minGas: 9n })], Array.from({ length: 40 }, (_, i) => call({ value: BigInt(i), data: `0x${'ef'.repeat(i)}` }))];
  it('is read as the SDK writes it', () => {
    for (const s of sets) expect(readCalls(encodeKernelCalls(s as never))).toEqual(s.map((c) => ({ to: c.target, value: c.value, data: unhex(c.data) })));
  });
  it('is not read when one byte of its form is another, or when it is cut', () => {
    const right = encodeKernelCalls(sets[2] as never);
    for (let i = 0; i < right.length; i++) {
      const b = Uint8Array.from(right);
      b[i] = b[i]! ^ 1;
      const got = readCalls(b);
      // what is left is a change of a target, a value, a gas floor or the data themselves: another right payload
      if (got !== null) expect(encodeKernelCalls(got.map((g, k) => ({ target: g.to, value: g.value, data: g.data, minGas: BigInt(`0x${Buffer.from(b.subarray(0)).toString('hex').slice(...floor(right, k))}`), checkReturn: flag(b, right, k) })) as never)).toEqual(b);
    }
    for (let n = 0; n < right.length; n++) expect(readCalls(right.subarray(0, n))).toBeNull();
    expect(readCalls(new Uint8Array([...right, 0]))).toBeNull();
  });
  it('with a huge count, or many calls that point to the same data, costs nothing', () => {
    expect(readCalls(unhex(word(32) + 'f'.repeat(64)))).toBeNull();
    expect(readCalls(unhex(word(32) + word(1000).slice(2) + word(32000).slice(2).repeat(1000) + '0'.repeat(400000)))).toBeNull();
  });
});
/** Where the words of call k stand: 64 bytes, the offsets, then the parts. */
const start = (b: Uint8Array, k: number): number => 64 + Number(BigInt(`0x${Buffer.from(b.subarray(64 + 32 * k, 96 + 32 * k)).toString('hex')}`));
const floor = (b: Uint8Array, k: number): [number, number] => [2 * (start(b, k) + 96), 2 * (start(b, k) + 128)];
const flag = (b: Uint8Array, right: Uint8Array, k: number): boolean => b[start(right, k) + 159] === 1;

describe('the words', () => {
  const token = (f: 'transfer' | 'approve' | 'transferFrom', from: string | null = null) => ask({ token: { function: f, from, to: B, amount: '1000' }, data: '0xa9059cbb00' });
  it.each([
    ['coin', ask({ value: '7' }), `send 7 of the smallest unit of ETH to ${A}.`],
    ['nothing', ask(), `an empty call to ${A}.`],
    ['transfer', token('transfer'), `send 1000 units to ${B} of the token at ${A}, in the token's smallest unit.`],
    ['transferFrom', token('transferFrom', A), `send 1000 units from ${A} to ${B} of the token at ${A}, in the token's smallest unit.`],
    ['approve', token('approve'), `allow ${B} to take up to 1000 units of the token at ${A}, in the token's smallest unit.`],
    ['another function', ask({ data: '0x1234567890' }), `call ${A} with 5 bytes of data, function 0x12345678.`],
    ['short data and coin', ask({ data: '0x1234', value: '3' }), `call ${A} with 2 bytes of data. It sends 3 of the smallest unit of ETH with the call.`],
  ])('%s', (_, c, words) => expect(say([c])).toEqual([`Asked for, and run: ${words}`]));
  it('say whether it was done only when that is known', () => {
    expect(say([ask()], false)[0]).toMatch(/^Asked for, and not done: /);
    expect(say([ask()], null)[0]).toMatch(/^The file asks for: /);
  });
  it('for what cannot be told', () => {
    expect(instructionLines(null, true)).toEqual(['What the leg asks for is not in this file.']);
    expect(say(null)).toEqual(['What the leg asks for has a form that this verifier cannot read.']);
    expect(say([])).toEqual(['Asked for, and run: nothing. The list of calls is empty.']);
    expect(say(null, true, '84532', 'control')).toEqual(['Asked for, and run: a change of who may move this account (a CONTROL).']);
    expect(say(Array.from({ length: 18 }, () => ask())).slice(-1)).toEqual(['And 2 more calls: see `instruction` in the JSON.']);
  });
  it('name a chain that is known, and only that', () => {
    expect(chainWords('2017')).toBe('chain 2017 (Telcoin Adiri, a test network)');
    expect([chainWords('1'), chainWords('toString')]).toEqual(['chain 1', 'chain toString']);
    expect(say([ask({ value: '1' })], true, '1')[0]).toContain("of the chain's coin to");
  });
});
