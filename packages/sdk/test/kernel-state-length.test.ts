// T-251: the light client accepts no account whose state is exactly 64 bytes (STATEMENTS I-4), so no kernel may be set up over one. The lengths
// are those of Accumulate's own encoder (test/fixtures/kernel/state-length.json, the same file as in api-gateway).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { kernelStateLength, kernelStateLengthProblem } from '../src/kernel/lightclient.js';
import { planKernelAccounts } from '../src/kernel/setup.js';

const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/kernel/state-length.json', import.meta.url), 'utf8')) as {
  vectors: { url: string; authorities: { url: string; disabled?: boolean }[]; length: number }[];
};
const identity = `acc://${'a'.repeat(8)}.acme`;

describe('an account whose state is 64 bytes long', () => {
  it('has the length that Accumulate writes', () => {
    expect(vectors.map((v) => kernelStateLength(v.url, v.authorities))).toEqual(vectors.map((v) => v.length));
    expect(vectors.filter((v) => v.length === 64).length).toBeGreaterThan(0);
    for (const v of vectors) expect(kernelStateLengthProblem(v.url, v.authorities) === null).toBe(v.length !== 64);
  });
  it('is refused as payment account and as control account, and one letter more is not', () => {
    const plan = (o: object) => planKernelAccounts({ identity, page: `${identity}/book/1`, controlKeys: ['21'.repeat(32), '22'.repeat(32)], ...o });
    const refused = expect.objectContaining({ code: 'KERNEL_ACCOUNT_PLAN_INVALID', message: expect.stringMatching(/exactly 64 bytes.*one letter longer or shorter/) });
    const free = (book: string) => 54 - 2 * `${identity}/`.length - book.length;
    expect(free('book')).toBeGreaterThan(0);
    expect(() => plan({ principal: 'p'.repeat(free('book')) })).toThrow(refused);
    for (const n of [-1, 1]) expect(plan({ principal: 'p'.repeat(free('book') + n) }).accounts).toHaveLength(1);
    expect(() => plan({ principal: 'kernel', control: 'c'.repeat(free('ctl')), controlBook: 'ctl' })).toThrow(refused);
    expect(plan({ principal: 'kernel', control: 'c'.repeat(free('ctl') + 1), controlBook: 'ctl' }).accounts).toHaveLength(2);
  });
});
