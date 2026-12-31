import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildKernelIntent, checkCosigning, reviewKernelIntent, type KernelReleaseList, type KernelReviewContext } from '../src/index.js';
import { SECOND, cosignData, pending } from './helpers/kernel-pending.js';

/**
 * T-543: a release list of before the update of Accumulate does not name the pair of version 5. With it a change that takes the pair away and leaves version 4 alone was let through, and from
 * the update on the account would be locked for good. The approval console and the policy signer have refused it since T-514; this is the same rule. FICTIONAL.
 */
const V = JSON.parse(readFileSync(new URL('./fixtures/kernel/update-coming.json', import.meta.url), 'utf8')) as { chainId: number; stranger: string; lists: Record<string, KernelReleaseList['chains'][string]['verifiers']> };
const K = `0x${'ab'.repeat(20)}`, CONTROL = 'acc://harbor.acme/control';
const evm = { getCode: async () => '0x6080' as const, call: async () => `0x${'07'.repeat(32)}` as `0x${string}` };
const row = (n: string) => V.lists.all!.find((r) => r.name === n)!;
const at = (n: string) => (n === 'stranger' ? V.stranger : row(n).address).toLowerCase();
const BEFORE = 'version 4 only', NEXT = 'all';
const listOf = (list: string, marks: object = {}): KernelReleaseList => ({ kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: { [V.chainId]: { verifiers: V.lists[list]!, ...marks } } });
const change = (add: string[], remove: string[]) => buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: V.chainId, kernel: K, ops: [
  ...add.map((n) => ({ kind: 'add' as const, addr: at(n), codeHash: (n === 'stranger' ? `0x${'5e'.repeat(32)}` : row(n).codeHash) as `0x${string}` })), ...remove.map((n) => ({ kind: 'remove' as const, addr: at(n) }))] }] });
const held = (has: string[]) => ({ [`${V.chainId}:${K}`]: has.map(at) });
/** What the review refuses, and what it only tells about verifiers that the list does not name. `has` null: nobody said what the account has. */
async function review(release: KernelReleaseList, has: string[] | null, add: string[], remove: string[], more: KernelReviewContext = {}) {
  const found = reviewKernelIntent(await change(add, remove), { release, partition: 'BVN1', paymentPartition: 'BVN1', ...(has ? { currentVerifiers: held(has) } : {}), ...more });
  return { refused: found.filter((f) => f.level === 'refuse').map((f) => f.rule), told: found.filter((f) => f.level === 'warn' && f.rule === 'verifiers_unknown'), message: found.find((f) => f.rule === 'verifiers_unknown')?.message ?? '' };
}
const LEVELS: KernelReviewContext[] = [{}, { updateLevel: 0 }];

describe('with a list of before the update', () => {
  it('the pair of version 5 is not taken away from under the account, whole or by halves, with no word about the level and at level 0', async () => {
    for (const more of LEVELS) for (const gone of [['A', 'C'], ['A'], ['C']]) expect((await review(listOf(BEFORE), ['OLD', 'A', 'C'], [], gone, more)).refused, `${JSON.stringify(more)} ${gone}`).toEqual(['verifiers_unknown']);
    expect((await review(listOf(BEFORE), ['A', 'C'], ['OLD'], ['A', 'C'])).refused).toEqual(['verifiers_unknown']);        // in one change
    expect((await review(listOf(BEFORE), null, [], ['A', 'C'])).refused).toEqual(['verifiers_unknown']);                    // nobody said what it has
    const { message } = await review(listOf(BEFORE), ['OLD', 'A', 'C'], [], ['A', 'C']);
    for (const n of ['A', 'C']) expect(message).toContain(at(n));
    expect(message).toMatch(new RegExp(`the release list does not name them for chain ${V.chainId}.*present release list.*nobodySigns`));
  });
  it('after the update the level says it, once', async () => {
    for (const updateLevel of [1, 2]) expect((await review(listOf(BEFORE), ['OLD', 'A', 'C'], [], ['A', 'C'], { updateLevel })).refused).toEqual(['update_level']);
  });
  it('a verifier that the list does not name is not left alone, nor nothing at all', async () => {
    for (const [has, gone, only] of [[['OLD', 'stranger'], ['OLD'], at('stranger')], [['OLD', 'A', 'C'], ['OLD'], `${at('A')} and ${at('C')}`], [['OLD'], ['OLD'], 'no verifier']] as [string[], string[], string][]) {
      const r = await review(listOf(BEFORE), has, [], gone);
      expect(r.refused, `${has}`).toEqual(['verifiers_unknown']);
      expect(r.message).toContain(only);
    }
  });
  it('what the list knows is judged as before: one of version 4 for another, one of two, the dead one goes, and nothing is taken away', async () => {
    for (const [has, add, gone] of [[['OLD'], ['OLD2'], ['OLD']], [['OLD', 'OLD2'], [], ['OLD']], [['OLD', 'V1'], [], ['V1']], [['OLD', 'stranger'], ['OLD2'], []], [['OLD', 'A', 'C'], ['OLD2'], ['OLD']]] as [string[], string[], string[]][]) {
      expect(await review(listOf(BEFORE), has, add, gone), `${has} +${add} -${gone}`).toEqual({ refused: [], told: [], message: '' });
      // At level 0 the one in place of the other is refused as before: the kernel takes a removal only from a verifier that was there, and the list knows none of those that stay.
      expect(await review(listOf(BEFORE), has, add, gone, { updateLevel: 0 }), `${has} +${add} -${gone}`).toEqual({ refused: add.length > 0 && gone.length > 0 ? ['update_level'] : [], told: [], message: '' });
    }
  });
  it('when nobody said what the account has, a verifier of the list goes, and it is told what was not looked at', async () => {
    const r = await review(listOf(BEFORE), null, [], ['OLD']);
    expect(r.refused).toEqual([]);
    expect(r.told).toHaveLength(1);
    expect(r.message).toMatch(/currentVerifiers/);
  });
});

describe('with the list that names the pair', () => {
  it('a stranger\'s goes when a whole pair of the list stays, or when the list says that nobody signs for it', async () => {
    expect((await review(listOf(NEXT), ['A', 'C', 'stranger'], [], ['stranger'])).refused).toEqual([]);
    expect((await review(listOf(NEXT), ['OLD', 'stranger'], [], ['stranger'])).refused).toEqual(['verifiers_unknown']);
    for (const list of [BEFORE, NEXT]) expect((await review(listOf(list, { nobodySigns: [V.stranger] }), ['OLD', 'stranger'], [], ['stranger'])).refused, list).not.toContain('verifiers_unknown');
    expect((await review(listOf(BEFORE, { somebodySigns: [at('V1')] }), ['V1', 'stranger'], [], ['stranger'])).refused).toEqual([]);
  });
  it('the second change of the way to version 5 stays open, also when Accumulate is about to move the account', async () => {
    for (const updateLevel of [undefined, 0, 2]) expect((await review(listOf(NEXT), ['OLD', 'A', 'C'], [], ['OLD'], updateLevel === undefined ? {} : { updateLevel })).refused.filter((r) => r === 'verifiers_unknown')).toEqual([]);
    expect((await review(listOf(NEXT), ['OLD', 'A9', 'C9', 'stranger'], [], ['stranger'], { movingTo: 'BVN2' })).refused).toEqual([]);
  });
  it('is not said beside a refusal that says the same: the pair that the list knows is taken away', async () => {
    expect((await review(listOf(NEXT), ['OLD', 'A', 'C'], [], ['A', 'C'])).refused).toEqual(['update_coming']);
  });
});

describe('a further signer', () => {
  const vote = async (v: 'approve' | 'reject', has: string[], add: string[], remove: string[], more: object = {}) => {
    const intent = await change(add, remove), tx = pending(intent.account, intent.items);
    return checkCosigning(cosignData(tx, v), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: v, release: listOf(BEFORE), partition: 'BVN1', currentVerifiers: held(has), ...more } as never)
      .then((s) => s.text.join('\n'), (e: { details?: { rule?: string } }) => String(e.details?.rule ?? e));
  };
  it('is refused a yes, by name, and is never kept from a no', async () => {
    expect(await vote('approve', ['OLD', 'A', 'C'], [], ['A', 'C'])).toBe('kernel_verifiers_unknown');
    expect(await vote('reject', ['OLD', 'A', 'C'], [], ['A', 'C'])).toMatch(/a no to/);
  });
  it('who says that they know what is put in has said nothing about what is taken away', async () => {
    const known = { acceptUnlistedVerifiers: true };
    expect(await vote('approve', ['OLD', 'A', 'C'], [], ['A', 'C'], known)).toBe('kernel_verifiers_unknown');
    expect(await vote('approve', ['OLD', 'A', 'C'], ['stranger'], ['A', 'C'], known)).toBe('kernel_verifiers_unknown');
    expect(await vote('approve', ['OLD'], ['stranger'], ['OLD'], known)).toMatch(/NOT checked against a published list/);     // as before: they know the one that stays
  });
});
