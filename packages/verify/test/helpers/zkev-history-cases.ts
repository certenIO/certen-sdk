// The rules about the life of a kernel, one by one, and what the answer about a leg that did not run says of itself: things that no vector can show alone.
import { sha256, word, ZERO, type Hex } from '../../src/zk/bytes.js';
import { canonical } from '../../src/zk/json.js';
import { allOurs, born, checkEnds, checkReason, checkTimes, isIn, NOBODY, replay, type Dead, type Life, type Member } from '../../src/zk/outcome/history.js';
import { checkHistory } from '../../src/zk/outcome/view.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyZkev } from '../../src/zk/run.js';
import { Session } from '../../src/zk/session.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { readHeader } from '../../src/zk/target/block.js';
import { said, type Case } from './zkev-cases.js';
import { fileVectors } from './zkev-files.js';

export function historyCases(load: (path: string) => any, prove: Prove, kept: Map<string, any>): Case[] {
  const out: Case[] = [];
  const add = (name: string, want: unknown, f: () => unknown): void => void out.push({ name: 'history: ' + name, want, got: () => said(f) });
  const who = (n: number): Hex => `0x${String(n).repeat(40)}`;
  const [A, B, X, Y]: Member[] = [1, 2, 3, 4].map((n): Member => [who(n), word(n)]) as [Member, Member, Member, Member];
  const block = (n: number): { hash: Hex; number: bigint } => ({ hash: word(n), number: BigInt(n) });

  // ---- sets
  add('a verifier is in a set by address and by code', [true, false, false, false], () => [isIn([A, B], B), isIn([A, B], X), isIn([A], [A[0], B[1]]), isIn([A], [B[0], A[1]])]);
  add('a set that is all ours', [true, true, false, false, false], () => [[A, NOBODY], [], [A, X], [A, [NOBODY[0], A[1]]], [A, [X[0], NOBODY[1]]]].map((s) => allOurs(s as Member[], [A, B])));
  add('a kernel has four places', [[A, NOBODY, NOBODY, NOBODY], [A, B, X, Y]], () => [[A], [A, B, X, Y]].map((s) => born(s, block(1)).sets[0]));

  // ---- CONTROLs
  const control = (n: number, ...changes: any[]): any => ({ blockHash: word(n), blockNumber: String(n), changes, salt: word(50 + n), txHash: word(60 + n) });
  const plus = (m: Member): any => ({ add: m[0], codeHash: m[1] });
  const minus = (m: Member): any => ({ remove: m[0] });
  const go = (launch: Member[], controls: any[], after: any = null, until = block(9), from = born(launch, block(1))): Life => replay(controls, from, after, until, new Session()).life;
  const wrong = 'refused epoch_history';
  add('an empty place is filled from the front', [X, B, Y, NOBODY], () => go([A, B], [control(2, minus(A), plus(X), plus(Y))]).sets.at(-1));
  add('a verifier that is there cannot come again', wrong, () => go([A, B], [control(2, plus(B))]));
  add('nor with other code', wrong, () => go([A, B], [control(2, plus([B[0], X[1]]))]));
  add('another one with the same code can', [A, [X[0], A[1]], NOBODY, NOBODY], () => go([A], [control(2, plus([X[0], A[1]]))]).sets.at(-1));
  add('a fifth verifier', wrong, () => go([A, B, X, Y], [control(2, plus([who(5), word(5)]))]));
  add('one that is not there cannot go', wrong, () => go([A], [control(2, minus(B))]));
  add('the CONTROLs before D are counted, not the one in it, nor those after it', [1, 1], () => {
    const first = go([A], [control(5), control(9)]);
    return [first.before, go([], [control(10), control(11)], block(9), block(12), first).before];
  });

  // ---- why a leg is dead
  const dead = (o: any = {}): Dead => ({ chain: 84532n, leg: { epoch: ZERO, notAfter: 1000n, afterTx: ZERO }, time: 100n, D: { ...block(9), timestamp: 900n, epoch: 0n }, parentTime: 898n, reason: 'epoch_moved', afterRan: false, ...o });
  const two: Life = { epochs: [ZERO, word(1), word(2)], sets: [[], [], []], blocks: [block(1), block(5), block(9)], before: 1 };
  add('the kernel had left the epoch long before', 'refused canonical_choice', () => checkReason(dead(), two));
  add('the same, when it left in the deciding block', undefined, () => checkReason(dead({ leg: { epoch: word(1), notAfter: 1000n, afterTx: ZERO } }), two));
  add('time runs back only where an epoch of Adiri begins', ['refused block_time_invalid', 'refused block_time_invalid', undefined, undefined], () => [[84532n, 1n, 901n], [2017n, 0n, 901n], [2017n, 1n, 901n], [84532n, 0n, 900n]]
    .map(([chain, epoch, parentTime]) => said(() => checkTimes({ chain: chain!, parentTime: parentTime!, D: { ...dead().D, epoch: epoch! } }))));

  // ---- the ends of Adiri's epochs
  const here: Life = { epochs: [ZERO], sets: [[]], blocks: [block(1)], before: 0 };
  const end = (n: number, time: number, epoch: number): any => ({ hash: word(n), number: BigInt(n), parent: word(n - 1), timestamp: BigInt(time), epoch: BigInt(epoch) });
  const late = (o: any = {}): Dead => dead({ chain: 2017n, reason: 'window_passed', D: { ...block(9), timestamp: 1010n, epoch: 1n }, parentTime: 1005n, ...o });
  const next = [end(11, 1020, 1), end(12, 1030, 2)];
  add('only a kernel that moved asks whether the window was over before', undefined, () => checkEnds({ before: [], after: next }, late(), here, new Session()));
  add('a block as old as the one before it', undefined, () => checkEnds({ before: [], after: next }, late({ parentTime: 1010n }), here, new Session()));
  add('the name of the check when the ends are missing', ['epoch_ends epoch_edges_missing'], () => {
    const S = new Session();
    checkEnds(null, late(), here, S);
    return S.checks.map((c) => `${c.id} ${c.reason}`);
  });
  add('no other chain has ends to show', [undefined, 'refused epoch_edges'], () => [null, { before: [], after: next }].map((e) => said(() => checkEnds(e, late({ chain: 84532n }), here, new Session()))));

  // ---- a fault in here is no answer about the file
  add('a fault while the state is read', 'TypeError', () => {
    const view: any = { W: block(9), ends: null, later: { epochs: [], afterRun: null, legRun: null, proofs: [] }, whole: true, state: { account: () => { throw new TypeError('ours'); } } };
    try {
      checkHistory(view, here, ZERO, { leg: { kernel: who(1), kind: 0 }, intent: { hash: ZERO } } as any, block(9) as any, new Session());
    } catch (e) {
      return (e as Error).name;
    }
    return 'it went on';
  });

  // ---- what the answer says of itself
  const { bytesOf, listOf, vectors } = fileVectors(load, kept);
  const held = (base: string): (typeof vectors)[number] => vectors.find((v) => v.base === base && v.expect.verdict === 'verified')!;
  const file = (base: string): any => JSON.parse(Buffer.from(bytesOf(held(base))).toString('latin1'));
  const judge = (f: any, list: any, base: string): any => verifyZkev(canonical(f), checkReleaseList(list), { prove, trustedBlocks: held(base).trustedBlocks });
  const told = (r: any, ...ids: string[]): unknown[] => ids.map((id) => r.checks.filter((c: any) => c.id === id).map((c: any) => `${c.verdict} ${c.detail}`));
  const start = ['format', 'release', 'intent', 'kernel', 'block'];
  const proofs = ['statement', 'groth16', 'headers', 'anchored'];
  for (const [base, why, authorization, more] of [
    ['not-executed-window-cfdc0555', 'window_passed', 'direct', proofs], ['not-executed-epoch-moved-synthetic', 'epoch_moved', 'not proven on this chain at or before the deciding block', []],
    ['not-executed-window-after-a-swap-synthetic', 'window_passed', "not judged: the kernel's verifier is not in this release", []],
  ] as const) add(`the checks of ${base}`, [[...start, 'outcome', 'authorization', ...more, 'state'], [`ok not executed: ${why}`], [`ok ${authorization}`], [true]], () => {
    const r = judge(file(base), listOf(held(base)), base);
    const W = readHeader(file(base).additions.find((a: any) => a.kind === 'state').block, 'W');
    return [r.checks.filter((c: any) => c.verdict === 'ok').map((c: any) => c.id), ...told(r, 'outcome', 'authorization'), (told(r, 'state')[0] as string[]).map((x) => x === `ok at block ${W.number}`)];
  });
  add('a node of the state is missing: which part is not shown', ['kernel_state'], () => {
    const base = 'not-executed-window-cfdc0555';
    const f = file(base);
    const state = f.additions.find((a: any) => a.kind === 'state');
    state.nodes = state.nodes.slice(0, 1);
    return [...new Set(judge(f, listOf(held(base)), base).checks.filter((c: any) => c.reason === 'state' && c.detail.startsWith('no node')).map((c: any) => c.id))].slice(0, 1);
  });
  add('a leg that did not run has no effect, so nobody has to read a declaration', ['verified', 'not_executed'], () => {
    const base = 'not-executed-window-cfdc0555';
    const f = file(base);
    const list = load('test/fixtures/zk/release-lists/effect-asserter.json');
    f.core.release.sha256 = sha256(canonical(list.releases.find((x: any) => x.id === f.core.release.id)));
    for (const a of f.additions) if ('core' in a) a.core = sha256(canonical(f.core));
    const r = judge(f, list, base);
    return [r.verdict, r.effects?.verdict ?? r.detail];
  });
  return out;
}
