import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildKernelIntent, checkCosigning, kernelReviewRefuses, reviewKernelIntent, type KernelReleaseList, type KernelReviewContext } from '../src/index.js';
import { SECOND, cosignData, pending } from './helpers/kernel-pending.js';

/**
 * T-408: a change of control that goes back to version 4 alone before Accumulate's update runs today, and from the update on the account can neither pay nor be changed, for good.
 * One file of cases for the SDK, the approval console and the policy signer; its hash is pinned in all three.
 */
const file = readFileSync(new URL('./fixtures/kernel/update-coming.json', import.meta.url));
const V = JSON.parse(file.toString('utf8')) as {
  chainId: number; stranger: string; lists: Record<string, KernelReleaseList['chains'][string]['verifiers']>;
  cases: { name: string; list: string | null; nobodySigns: string[]; somebodySigns: string[]; partition: string | null; movingTo: string | null; has: string[] | null; add: string[]; remove: string[]; want: 'kept' | 'elsewhere' | 'unprepared' | 'lost' | 'unknown' | 'unlisted' }[];
};
const UPDATE_COMING_SHA256 = 'abe5aa22b0a1ef4f5b97bdd52b35e6d3c0310a4767a666c887b8bf136204eef0';
const K = `0x${'ab'.repeat(20)}`, CONTROL = 'acc://harbor.acme/control';
const evm = { getCode: async () => '0x6080' as const, call: async () => `0x${'07'.repeat(32)}` as `0x${string}` };
const row = (name: string) => V.lists.all!.find((r) => r.name === name)!;
const at = (name: string) => (name === 'stranger' ? V.stranger : row(name).address);
type Case = (typeof V.cases)[number];
const listOf = (c: Pick<Case, 'list' | 'nobodySigns' | 'somebodySigns'>): KernelReleaseList => ({ kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: c.list === null ? { 1: { verifiers: V.lists.all! } }
  : { [V.chainId]: { verifiers: V.lists[c.list]!, ...(c.nobodySigns.length ? { nobodySigns: c.nobodySigns.map(at) } : {}), ...(c.somebodySigns.length ? { somebodySigns: c.somebodySigns.map(at) } : {}) } } });
const change = (c: Pick<Case, 'add' | 'remove'>) => buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: V.chainId, kernel: K, ops: [
  ...c.add.map((n) => ({ kind: 'add' as const, addr: at(n), codeHash: row(n).codeHash as `0x${string}` })), ...c.remove.map((n) => ({ kind: 'remove' as const, addr: at(n) }))] }] });
const context = (c: Case, more: KernelReviewContext = {}): KernelReviewContext => ({
  release: listOf(c), ...(c.partition ? { partition: c.partition, paymentPartition: c.partition } : {}), ...(c.movingTo ? { movingTo: c.movingTo } : {}), ...(c.has ? { currentVerifiers: { [`${V.chainId}:${K}`]: c.has.map(at) } } : {}), ...more,
});

describe('a change of control and the update of Accumulate that comes', () => {
  it('the cases are the ones that the console and the signer read', () => {
    expect(createHash('sha256').update(file).digest('hex')).toBe(UPDATE_COMING_SHA256);
    expect(new Set(V.cases.map((c) => c.want))).toEqual(new Set(['kept', 'elsewhere', 'unprepared', 'lost', 'unknown', 'unlisted']));
  });

  it.each(V.cases)('$name: $want', async (c) => {
    const intent = await change(c), found = reviewKernelIntent(intent, context(c));
    const own = found.filter((f) => f.rule.startsWith('update_coming')).map((f) => `${f.rule}:${f.level}`);
    expect(found.some((f) => f.rule === 'release_list_missing' && f.level === 'refuse')).toBe(c.want === 'unlisted');
    if (c.want === 'kept' || c.want === 'unlisted') expect(own).toEqual([]);
    else if (c.want === 'elsewhere') expect(own).toEqual(['update_coming_elsewhere:warn']);
    else if (c.want === 'unprepared') expect(own).toEqual(['update_coming:warn']);
    else {
      expect(kernelReviewRefuses(found)).toBe(true);
      // One more rule that refuses the same leg for what it leaves is enough; else it is this one.
      const others = found.some((f) => f.level === 'refuse' && ['control_pair_order', 'control_pair_incomplete', 'verifier_partition', 'update_level'].includes(f.rule));
      expect(own).toEqual(others ? [] : [c.want === 'lost' ? 'update_coming:refuse' : 'update_coming_unknown:refuse']);
    }
  });

  it('is refused with no word about the level, and at a level where the change still runs; after the update `update_level` says it, once', async () => {
    const c = V.cases[0]!, intent = await change(c);
    const rules = (more: KernelReviewContext) => reviewKernelIntent(intent, context(c, more)).filter((f) => f.level === 'refuse').map((f) => f.rule);
    expect(rules({})).toEqual(['update_coming']);
    expect(rules({ updateLevel: 0 })).toEqual(['update_coming']);
    expect(rules({ updateLevel: 2 })).toEqual(['update_level']);
    const said = reviewKernelIntent(intent, context(c)).find((f) => f.rule === 'update_coming')!.message;
    expect(said).toMatch(/no whole pair.*KourouPatch1.*could not pay, or could never be changed again.*Add the pair/);
  });

  it('the way to version 5 stays open before, during and after the update', async () => {
    for (const updateLevel of [undefined, 0, 1, 2]) for (const has of [['OLD'], ['OLD', 'V1'], ['V1']]) {
      const c = { ...V.cases.find((x) => x.want === 'kept' && x.add.length === 2 && x.remove.length === 0 && x.has?.[0] === 'OLD')!, has };
      expect(reviewKernelIntent(await change(c), context(c, updateLevel === undefined ? {} : { updateLevel })).filter((f) => f.rule.startsWith('update_coming')), `${updateLevel} ${has}`).toEqual([]);
    }
  });

  it('a mark that is no list of addresses is refused: a mark that is half read could let a dead verifier count', async () => {
    const c = V.cases[0]!, bad = listOf(c), intent = await change(c);
    (bad.chains[V.chainId] as { somebodySigns: unknown }).somebodySigns = ['V1'];
    expect(() => reviewKernelIntent(intent, { ...context(c), release: bad })).toThrow(/somebodySigns/);
  });

  it('a further signer is refused a yes, by name, and never kept from a no', async () => {
    const vote = async (c: Case, v: 'approve' | 'reject') => {
      const intent = await change(c), tx = pending(intent.account, intent.items), { release, partition, currentVerifiers } = context(c);
      return checkCosigning(cosignData(tx, v), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: v, release, partition, currentVerifiers } as never).then((s) => s.text.join('\n'), (e) => String(e.details?.rule ?? e.code));
    };
    expect(await vote(V.cases[0]!, 'approve')).toBe('kernel_update_coming');
    expect(await vote(V.cases[0]!, 'reject')).toMatch(/a no to/);
    const unlisted = V.cases.find((c) => c.want === 'unlisted' && c.remove.length === 2)!;
    expect(await vote(unlisted, 'approve')).toBe('kernel_release_list_missing');
    expect(await vote(unlisted, 'reject')).toMatch(/a no to/);
    const unknown = V.cases.find((c) => c.want === 'unknown' && c.has === null)!;
    expect(await vote(unknown, 'approve')).toBe('kernel_update_coming_unknown');
  });
});
