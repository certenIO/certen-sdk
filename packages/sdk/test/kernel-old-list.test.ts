import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildKernelIntent, checkCosigning, reviewKernelIntent, type KernelReleaseList, type KernelReviewContext } from '../src/index.js';
import { nextAdapterStep, releaseRows, unlistedLeft } from '../src/kernel/partition.js';
import { SECOND, cosignData, pending } from './helpers/kernel-pending.js';

/**
 * T-543: a release list of before the update of Accumulate does not name the pair of version 5. With it a change that takes the pair away and leaves version 4 alone was let through, and from
 * the update on the account would be locked for good. The approval console and the policy signer have refused it since T-514; this is the same rule. FICTIONAL.
 */
const V = JSON.parse(readFileSync(new URL('./fixtures/kernel/update-coming.json', import.meta.url), 'utf8')) as { chainId: number; stranger: string; lists: Record<string, KernelReleaseList['chains'][string]['verifiers']> };
const K = `0x${'ab'.repeat(20)}`, CONTROL = 'acc://harbor.acme/control';
const evm = { getCode: async () => '0x6080' as const, call: async () => `0x${'07'.repeat(32)}` as `0x${string}` };
const row = (n: string) => V.lists.all!.find((r) => r.name === n)!;
const UNLISTED: Record<string, string> = { stranger: V.stranger, other: `0x${'6f'.repeat(20)}`, third: `0x${'7f'.repeat(20)}` };
/** Of version 4 for the partition BVN2, which the shared cases do not have. */
const OLD9 = { ...row('OLD'), name: 'OLD9', address: `0x${'09'.repeat(20)}`, partition: 'BVN2' };
const at = (n: string) => (UNLISTED[n] ?? (n === 'OLD9' ? OLD9 : row(n)).address).toLowerCase();
const BEFORE = 'version 4 only', NEXT = 'all';
const listOf = (list: string, marks: object = {}): KernelReleaseList => ({ kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: { [V.chainId]: { verifiers: [...V.lists[list]!, OLD9], ...marks } } });
const change = (add: string[], remove: string[]) => buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: V.chainId, kernel: K, ops: [
  ...add.map((n) => ({ kind: 'add' as const, addr: at(n), codeHash: (UNLISTED[n] ? `0x${'5e'.repeat(32)}` : row(n).codeHash) as `0x${string}` })), ...remove.map((n) => ({ kind: 'remove' as const, addr: at(n) }))] }] });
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

describe('of what stays', () => {
  it('one that reads another partition does not count, nor one for which nobody signs', async () => {
    for (const other of ['OLD9', 'V1']) {
      const r = await review(listOf(BEFORE), ['OLD', other, 'stranger'], [], ['OLD']);
      expect(r.refused, other).toEqual(['verifiers_unknown']);
      expect(r.message).toContain(`only ${at(other)} and ${at('stranger')}`);
    }
  });
  it('one that reads another partition than the one that goes is told by name, when nobody said where the account is', async () => {
    const nobodySaid = { partition: undefined, paymentPartition: undefined } as unknown as KernelReviewContext;
    for (const [has, gone] of [[['OLD', 'OLD9'], 'OLD'], [['OLD', 'OLD9', 'V1'], 'OLD9']] as [string[], string][]) {
      const r = await review(listOf(BEFORE), has, [], [gone], nobodySaid);
      expect(r.refused).toEqual([]);
      expect(r.told).toHaveLength(1);
      expect(r.message).toMatch(new RegExp(`${at(gone)}.*\\(partition\\)`));
    }
    expect((await review(listOf(BEFORE, { nobodySigns: [at('OLD9')] }), ['OLD', 'OLD9'], [], ['OLD9'], nobodySaid)).told).toEqual([]);                      // nothing is lost with a dead one
    for (const [has, gone, more] of [[['OLD', 'OLD2', 'OLD9'], 'OLD', nobodySaid], [['OLD', 'OLD9'], 'OLD9', {}], [['OLD', 'OLD9'], 'V1', nobodySaid]] as [string[], string, KernelReviewContext][]) expect((await review(listOf(BEFORE), has, [], [gone], more)).told, `${has} -${gone}`).toEqual([]);
    expect((await review(listOf(BEFORE, { somebodySigns: [at('V1')] }), ['OLD', 'OLD9', 'V1'], [], ['OLD9'], nobodySaid)).told).toEqual([]);          // the validators' reads them all
  });
});

describe('an account that has no room for the pair', () => {
  const FULL = [['OLD', 'stranger', 'other'], ['OLD', 'OLD2', 'stranger', 'other'], ['OLD', 'stranger', 'other', 'third']];
  const left = (list: KernelReleaseList, has: string[] | undefined, add: string[], gone: string[], partition?: string) =>
    unlistedLeft({ ops: [...add.map((n) => ({ kind: 1, addr: at(n) })), ...gone.map((n) => ({ kind: 2, addr: at(n) }))] as never, rows: releaseRows(list, V.chainId), current: has?.map(at), partition } as never);
  const step = (has: string[], updateLevel: number, marks: object = {}, more: object = { anchor: row('A').anchor! }) => {
    try { return nextAdapterStep({ chainId: V.chainId, kernel: K, current: has.map(at), release: listOf(NEXT, marks), partition: 'BVN1', updateLevel, ...more }).say.join(' '); } catch (e) { return (e as Error).message; }
  };
  /** Of what the account has, what this advice takes away: one is a change that is ready to sign, more than one is a choice. */
  const advised = (has: string[], say: string) => {
    const said = /(?:Remove one of these in a change of its own first, and nothing else: |This change removes )([^.]*?)(?:[.]|, to make room)/.exec(say)?.[1] ?? '';
    return has.filter((n) => said.includes(at(n)) || said === n);
  };
  it('may make it: one that the list does not name goes in a change of its own, as `certen kernel next` says, and it is told which', async () => {
    for (const has of FULL) for (const more of LEVELS) for (const gone of has.filter((n) => UNLISTED[n])) {
      expect(step(has, 0), `${has}`).toMatch(new RegExp(`Remove one of these in a change of its own first, and nothing else: .*${at(gone)}`));
      const r = await review(listOf(NEXT), has, [], [gone], more);
      expect(r.refused, `${has} -${gone}`).toEqual([]);
      expect(r.told).toHaveLength(1);
      expect(r.message).toMatch(new RegExp(`${at(gone)}.*room for four`));
    }
  });
  it('after the update nothing that works is left, and the level says it', async () => {
    expect((await review(listOf(NEXT), FULL[0]!, [], ['stranger'], { updateLevel: 2 })).refused).toEqual(['update_level']);
  });
  it.each<[string, KernelReleaseList, string[], string[], string[], KernelReviewContext]>([
    ['the list of before names no pair', listOf(BEFORE), ['OLD', 'A', 'C'], [], ['A'], {}],
    ['the list names a pair for another partition alone', listOf('pair of BVN2 only'), ['OLD', 'stranger', 'other'], [], ['stranger'], {}],
    ['nobody signs for one of the pair', listOf(NEXT, { nobodySigns: ['A', 'A2'].map(at) }), ['OLD', 'stranger', 'other'], [], ['stranger'], {}],
    ['two go at once, which can be the pair of the account', listOf(NEXT), ['OLD', 'stranger', 'other'], [], ['stranger', 'other'], {}],
    ['there is room', listOf(NEXT), ['OLD', 'stranger'], [], ['stranger'], {}],
    ['it is the only one that the list does not name, beside one for which nobody signs', listOf(NEXT), ['OLD', 'V1', 'stranger'], [], ['stranger'], {}],
    ['it is the only one that the list does not name, beside one of another partition', listOf(NEXT), ['OLD', 'OLD9', 'stranger'], [], ['stranger'], {}],
    ['it is the only one that the list does not name, beside another of version 4', listOf(NEXT), ['OLD', 'OLD2', 'V1', 'stranger'], [], ['stranger'], {}],
    ['there is room for the half that is missing', listOf(NEXT, { nobodySigns: ['A2', 'C2'].map(at) }), ['OLD', 'A', 'stranger'], [], ['stranger'], {}],
    ['what stays reads another partition', listOf(NEXT), ['OLD9', 'stranger', 'other'], [], ['stranger'], {}],
    ['nobody signs for what stays', listOf(NEXT), ['V1', 'stranger', 'other'], [], ['stranger'], {}],
    ['another comes in its place, which makes no room', listOf(NEXT), ['OLD', 'stranger', 'other'], ['OLD2'], ['stranger'], {}],
    ['nobody said what the account has', listOf(NEXT), [], [], ['stranger'], { currentVerifiers: undefined } as unknown as KernelReviewContext],
    ['nobody said where the account is', listOf(NEXT), ['OLD', 'stranger', 'other'], [], ['stranger'], { partition: undefined } as unknown as KernelReviewContext],
  ])('is refused as before when %s', async (_n, list, has, add, gone, more) => {
    expect((await review(list, has, add, gone, more)).refused).not.toEqual([]);
    // Another rule can say it in the review. This one does not rely on that.
    expect(left(list, 'currentVerifiers' in more ? undefined : has, add, gone, 'partition' in more ? undefined : 'BVN1')).toEqual({ verdict: 'goes', who: gone.map(at) });
  });
  it('two that the list does not name do not both go, whatever useless one stands beside them: they can be the pair of the account, and version 4 would be left alone', async () => {
    for (const other of ['V1', 'OLD9', 'OLD2']) {
      expect((await review(listOf(NEXT), ['OLD', other, 'stranger', 'other'], [], ['stranger'])).refused, other).toEqual([]);
      expect((await review(listOf(NEXT), ['OLD', other, 'other'], [], ['other'])).refused, other).toEqual(['verifiers_unknown']);
      expect((await review(listOf(NEXT), ['OLD', other, 'other'], [], [other])).refused, other).toEqual([]);                  // the way on is one that the list names
    }
  });
  it.each([['', {}], [', also before Accumulate moves the account', { movingTo: 'BVN2', movingToLevel: 0 }]])('every full account without a half of a pair is told by `certen kernel next` which one can go, and the review lets each of these go%s', async (_n, move) => {
    const names = ['OLD', 'OLD2', 'OLD9', 'V1', 'stranger', 'other', 'third'];
    const accounts = names.reduce<string[][]>((all, n) => [...all, ...all.map((s) => [...s, n])], [[]]).filter((s) => (s.length === 3 || s.length === 4) && (s.includes('OLD') || s.includes('OLD2')));
    expect(accounts).toHaveLength(55);
    // where somebody still signs for the validators' verifier, it works after the update too, and the last unlisted one beside it can go
    for (const marks of [{}, { somebodySigns: [at('V1')] }]) for (const has of accounts) {
      const can = advised(has, step(has, 0, marks, 'movingTo' in move ? move : undefined));
      expect(can.length, `${has}`).toBeGreaterThan(0);
      for (const gone of can) for (const more of LEVELS) expect((await review(listOf(NEXT, marks), has, [], [gone], { ...more, ...('movingTo' in move ? { movingTo: move.movingTo } : {}) })).refused, `${has} -${gone}`).toEqual([]);
    }
  });
  it('before a move, version 4 of the partition to come goes only where nothing else can, and it is said what hangs on it', () => {
    const move = { movingTo: 'BVN2', movingToLevel: 0 };
    for (const [has, can] of [
      [['OLD', 'OLD9', 'stranger'], ['OLD9']], [['OLD', 'OLD9', 'other'], ['OLD9']], [['OLD', 'OLD9', 'third'], ['OLD9']],
      [['OLD', 'OLD9', 'stranger', 'other'], ['stranger', 'other']], [['OLD', 'OLD2', 'OLD9', 'stranger'], ['OLD', 'OLD2']], [['OLD', 'OLD9', 'V1'], ['V1']],
    ] as [string[], string[]][]) {
      const say = step(has, 0, {}, move);
      expect(advised(has, say), `${has}`).toEqual(can);
      expect(/OLD9 [^ ]* is of version 4 and works on partition BVN2 only until KourouPatch1.*do not let the account be moved before that/.test(say), `${has}: ${say}`).toBe(can.includes('OLD9'));
    }
    expect(advised(['OLD9', 'A', 'C'], step(['OLD9', 'A', 'C'], 2, {}, { ...move, movingToLevel: 2 }))).toEqual(['OLD9']);
    // One for which nobody signs works nowhere, whatever it reads: it goes first.
    expect(advised(['OLD', 'OLD9', 'stranger', 'other'], step(['OLD', 'OLD9', 'stranger', 'other'], 0, { nobodySigns: [at('OLD9')] }, move))).toEqual(['OLD9']);
    // One place more is not enough here: version 4 of this partition has to go too, and can only at the next level.
    expect(step(['OLD', 'OLD9', 'A', 'C'], 0, {}, move)).toMatch(/None of them can go now.*Ask again when KourouPatch2 runs on partition BVN1: then OLD /);
  });
  it('counts what is there of the pair already', () => {
    const one = listOf(NEXT, { nobodySigns: ['A2', 'C2'].map(at) });
    for (const [has, verdict] of [[['OLD', 'A', 'stranger', 'other'], 'room'], [['OLD', 'A', 'stranger'], 'goes'], [['OLD', 'stranger', 'other'], 'room'], [['OLD', 'stranger'], 'goes']] as [string[], string][]) expect(left(one, has, [], ['stranger'], 'BVN1').verdict, `${has}`).toBe(verdict);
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
