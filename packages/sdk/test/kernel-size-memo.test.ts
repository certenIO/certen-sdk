import { describe, expect, it } from 'vitest';
import { extraOf } from '../src/kernel/node.js';

/** From KourouPatch1 on the bridge adds a memo to a header that would have exactly 64 bytes, which is one with a principal of 29 characters and nothing else. */
describe('the memo that makes a header longer than 64 bytes', () => {
  const url = (n: number): string => 'acc://vr-sized.acme/'.padEnd(n, 'k');
  const header = (n: number, more: object): object => ({ principal: url(n), initiator: '11'.repeat(32), ...more });
  it('is nobody else\'s where it is needed', () => {
    expect(extraOf(header(29, { memo: 'CERTEN' }))).toEqual([]);
    expect(extraOf(header(29, {}))).toEqual([]);
  });
  it('is shown anywhere else, and so is any other memo and any other field', () => {
    for (const n of [28, 30]) expect(extraOf(header(n, { memo: 'CERTEN' }))).toEqual([{ name: 'memo', value: 'CERTEN' }]);
    for (const memo of ['certen', 'CERTEN ', 'CERTEN_KERNEL_V1', ['CERTEN']]) expect(extraOf(header(29, { memo }))).toEqual([{ name: 'memo', value: memo }]);
    expect(extraOf(header(29, { memo: 'CERTEN', holdUntil: { minorBlock: 5 } }))).toEqual([{ name: 'holdUntil', value: { minorBlock: 5 } }]);
    expect(extraOf({ memo: 'CERTEN' })).toEqual([{ name: 'memo', value: 'CERTEN' }]);
  });
});
