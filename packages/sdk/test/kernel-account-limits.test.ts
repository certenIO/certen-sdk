// T-40: the SDK refuses, before anything is signed, what the gateway would refuse at the kernel order (too_many_keys), with the same
// limits counted the same way: both accounts together, distinct keys plus distinct delegates of each page.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KERNEL_ACCOUNT_LIMITS, KERNEL_TOO_MANY_KEYS, kernelControlProblem, kernelLimitProblem } from '../src/kernel/control.js';
import { pageOf } from '../src/kernel/node.js';

const vector = JSON.parse(readFileSync(new URL('./fixtures/kernel/account-limits.json', import.meta.url), 'utf8')) as {
  cases: { name: string; pays: [number, number, number]; control: [number, number, number]; within: boolean }[];
};
let next = 0;
const key = () => (++next).toString(16).padStart(64, '0');
/** `books` books of `pages` pages, each page with `keys` keys of its own. */
const side = (name: string, [books, pages, keys]: [number, number, number]) => {
  const urls = Array.from({ length: books }, (_, b) => `acc://${name}.acme/book${b}`);
  return { books: new Set(urls), pages: urls.flatMap((u) => Array.from({ length: pages }, (_, n) => pageOf(`${u}/${n + 1}`, { keys: Array.from({ length: keys }, () => ({ publicKeyHash: key() })) }))) };
};

describe('the limits are the gateway\'s, for both accounts together', () => {
  it('are 32 books, 100 pages and 1000 keys', () => expect(KERNEL_ACCOUNT_LIMITS).toEqual({ books: 32, pages: 100, keys: 1000 }));
  for (const c of vector.cases) {
    it(c.name, () => {
      const got = kernelLimitProblem(side('pay', c.pays), side('ctl', c.control));
      expect(got === null).toBe(c.within);
      if (!c.within) expect(got).toMatchObject({ code: KERNEL_TOO_MANY_KEYS, message: expect.stringMatching(/too_many_keys/) });
    });
  }
  it('a delegate counts as a key, and a page reached from both sides is counted once', () => {
    const shared = pageOf('acc://x.acme/book/1', { keys: Array.from({ length: 600 }, () => ({ publicKeyHash: key() })) });
    const pays = { books: new Set(['acc://x.acme/book']), pages: [shared] };
    const ctl = { books: new Set(['acc://x.acme/book']), pages: [shared] };
    expect(kernelLimitProblem(pays, ctl)).toBeNull();                                        // 600 once, not 1200
    const d = pageOf('acc://y.acme/book/1', { keys: [...Array.from({ length: 400 }, () => ({ publicKeyHash: key() })), { delegate: 'acc://z.acme/book' }] });
    expect(kernelLimitProblem(pays, { books: new Set(['acc://y.acme/book']), pages: [d] })?.code).toBe(KERNEL_TOO_MANY_KEYS);   // 600 + 400 + 1 delegate
  });
  it('is the first thing the control rules say: refused before signing', () => {
    expect(kernelControlProblem(side('pay', [17, 1, 1]), side('ctl', [16, 1, 1]), [], [])?.code).toBe(KERNEL_TOO_MANY_KEYS);
  });
});
