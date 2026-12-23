// T-94 (T-40 review residuals R2, R3): the limits through the real walk of an Accumulate node. One side alone past the limits is refused by the
// same name as both together (KERNEL_TOO_MANY_KEYS), before anything is signed; a book both accounts reach counts its pages once.
import { describe, expect, it } from 'vitest';
import { accumulateNode } from '../src/kernel/node.js';
import { KERNEL_TOO_MANY_KEYS, kernelLimitProblem } from '../src/kernel/control.js';

type Acc = Record<string, unknown>;
const world: Record<string, Acc> = {};
let n = 0;
const key = () => ({ publicKeyHash: (++n).toString(16).padStart(64, '0') });
const book = (url: string, pages: Acc[][]) => {
  world[url] = { type: 'keyBook', url, pageCount: pages.length, authorities: [{ url }] };
  pages.forEach((entries, i) => { world[`${url}/${i + 1}`] = { type: 'keyPage', url: `${url}/${i + 1}`, keys: entries, acceptThreshold: 1 }; });
};
const fetch = (async (_u: string, init: { body: string }) => {
  const a = world[(JSON.parse(init.body).params.scope as string).toLowerCase()];
  return { ok: true, status: 200, text: async () => JSON.stringify(a ? { result: { account: a } } : { error: { code: -33404, message: 'not found' } }) };
}) as unknown as typeof globalThis.fetch;
const node = accumulateNode('http://localhost:1', { fetch });
const refusal = async (first: string) => node.signers([first]).then(() => null, (e: { code?: string; message: string }) => e);
const delegating = (url: string, count: number) => {
  const others = Array.from({ length: count }, (_, i) => `${url}-d${i}`);
  others.forEach((u) => book(u, [[key()]]));
  book(url, [[key(), ...others.map((d) => ({ delegate: d }))]]);
};

describe('one side past the limits', () => {
  it('33 key books reached through delegates: KERNEL_TOO_MANY_KEYS, saying how many', async () => {
    delegating('acc://wide.acme/book', 32);
    const e = await refusal('acc://wide.acme/book');
    expect(e?.code).toBe(KERNEL_TOO_MANY_KEYS);
    expect(e?.message).toMatch(/more than 32 key books.*too_many_keys.*Nothing was signed\./);
  });
  it('32 key books on one side is read whole and left to the check of both sides together', async () => {
    delegating('acc://full.acme/book', 31);
    const s = await node.signers(['acc://full.acme/book']);
    expect(s.books.size).toBe(32);
    book('acc://lone.acme/book', [[key()]]);
    expect(kernelLimitProblem(s, await node.signers(['acc://lone.acme/book']))?.code).toBe(KERNEL_TOO_MANY_KEYS);    // 33 together
  });
  it('101 key pages: KERNEL_TOO_MANY_KEYS, saying how many', async () => {
    book('acc://tall.acme/book', Array.from({ length: 101 }, () => [key()]));
    const e = await refusal('acc://tall.acme/book');
    expect(e?.code).toBe(KERNEL_TOO_MANY_KEYS);
    expect(e?.message).toMatch(/more than 100 key pages.*too_many_keys/);
    book('acc://hundred.acme/book', Array.from({ length: 100 }, () => [key()]));
    expect((await node.signers(['acc://hundred.acme/book'])).pages).toHaveLength(100);
  });
});

describe('both sides together', () => {
  it('a book both accounts reach counts its pages once (98 pages, not 148)', async () => {
    book('acc://shared.acme/book', Array.from({ length: 50 }, () => [key()]));
    for (const [name, own] of [['pays', 29], ['ctl', 19]] as const) {
      const pages = Array.from({ length: own }, () => [key()]);
      pages[0].push({ delegate: 'acc://shared.acme/book' });
      book(`acc://${name}.acme/book`, pages);
    }
    const pays = await node.signers(['acc://pays.acme/book']);
    const ctl = await node.signers(['acc://ctl.acme/book']);
    expect(pays.pages.length + ctl.pages.length).toBe(148);
    expect(kernelLimitProblem(pays, ctl)).toBeNull();
    book('acc://ctl2.acme/book', [[key(), { delegate: 'acc://shared.acme/book' }], ...Array.from({ length: 21 }, () => [key()])]);
    expect(kernelLimitProblem(pays, await node.signers(['acc://ctl2.acme/book']))?.message).toMatch(/101 key pages/);
  });
});
