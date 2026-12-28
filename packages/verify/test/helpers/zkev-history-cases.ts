// The rules about the life of a kernel, one by one, and what the answer about a leg that did not run says of itself: things that no vector can show alone.
import { hex, join, keccak, sha256, word, ZERO, type Hex } from '../../src/zk/bytes.js';
import { canonical } from '../../src/zk/json.js';
import { allOurs, born, checkEnds, checkReason, checkTimes, isIn, launchSet, NOBODY, replay, type Dead, type Life, type Member } from '../../src/zk/outcome/history.js';
import { checkAfter, checkAnchored, checkControls, checkHistory, checkUnused } from '../../src/zk/outcome/view.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyZkev } from '../../src/zk/run.js';
import { Session } from '../../src/zk/session.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { EVENT, readHeader } from '../../src/zk/target/block.js';
import { MissingNode } from '../../src/zk/target/trie.js';
import { at, blockOf, callOf, receiptOf, type TestLog } from './zkev-byte-cases.js';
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
  add('a kernel has four places', [[NOBODY, NOBODY, NOBODY, NOBODY], [A, NOBODY, NOBODY, NOBODY], [A, B, X, Y]], () => [[], [A], [A, B, X, Y]].map((s) => born(s, block(1)).sets[0]));

  // ---- CONTROLs
  const control = (n: number, ...changes: any[]): any => ({ blockHash: word(n), blockNumber: String(n), changes, salt: word(50 + n), txHash: word(60 + n) });
  const plus = (m: Member): any => ({ add: m[0], codeHash: m[1] });
  const minus = (m: Member): any => ({ remove: m[0] });
  const go = (launch: Member[], controls: any[], after: any = null, until = block(9), from = born(launch, block(1))): Life => replay(controls, from, after, until, new Session(), who(9)).life;
  const wrong = 'refused epoch_history';
  add('an empty place is filled from the front', [X, B, Y, NOBODY], () => go([A, B], [control(2, minus(A), plus(X), plus(Y))]).sets.at(-1));
  add('a verifier that is there cannot come again', wrong, () => go([A, B], [control(2, plus(B))]));
  add('nor with other code', wrong, () => go([A, B], [control(2, plus([B[0], X[1]]))]));
  add('another one with the same code can', [A, [X[0], A[1]], NOBODY, NOBODY], () => go([A], [control(2, plus([X[0], A[1]]))]).sets.at(-1));
  add('a fifth verifier', wrong, () => go([A, B, X, Y], [control(2, plus([who(5), word(5)]))]));
  add('one that is not there cannot go', wrong, () => go([A], [control(2, minus(B))]));
  // what the constructor and `control` refuse and a file can show (7.4). The kernel here is 0x9999…
  const self = who(9);
  const none = keccak(new Uint8Array(0));
  const launch = (list: Member[], codes = list.map((x) => x[1])): unknown => launchSet(list.map((x) => x[0]), codes, self);
  add('launch sets of one to four verifiers', [[A], [A, B, X, Y], [A, [B[0], A[1]]]], () => [[A], [A, B, X, Y], [A, [B[0], A[1]] as Member]].map((x) => launch(x)));
  for (const [name, list, codes] of [
    ['no verifier', []], ['no verifier and a code hash', [], [A[1]]], ['five verifiers', [A, B, X, Y, [who(5), word(5)]]], ['a code hash too few', [A, B], [A[1]]], ['a code hash too many', [A], [A[1], B[1]]],
    ['a verifier twice', [A, [A[0], B[1]]]], ['the zero address', [A, [NOBODY[0], B[1]]]], ['the kernel itself', [A, [self, B[1]]]], ['a code hash of zero', [[A[0], ZERO]]], ['the hash of no code', [A, [B[0], none]]],
  ] as [string, Member[], Hex[]?][]) add(`a launch set with ${name}`, wrong, () => launch(list, codes));
  for (const [name, m] of [['the kernel itself', [self, B[1]]], ['the zero address', [NOBODY[0], B[1]]], ['a code hash of zero', [B[0], ZERO]], ['the hash of no code', [B[0], none]]] as [string, Member][]) {
    add(`a CONTROL that adds ${name}`, wrong, () => go([A], [control(2, plus(m))]));
  }
  add('four changes in one CONTROL, and four in the next', [A, X, NOBODY, NOBODY], () => go([A, B], [control(2, minus(B), plus(X), minus(X), plus(B)), control(3, minus(B), plus(Y), minus(Y), plus(X))]).sets.at(-1));
  add('five changes in one CONTROL', wrong, () => go([A, B], [control(2, minus(B), plus(X), minus(X), plus(B), plus(Y))]));
  add('a CONTROL that leaves no verifier', wrong, () => go([A, B], [control(2, minus(A), minus(B))]));
  add('nor may a later one do so', wrong, () => go([A, B], [control(2, minus(A)), control(3, minus(B))]));
  add('the set can be empty between two changes of one CONTROL', [B, NOBODY, NOBODY, NOBODY], () => go([A], [control(2, minus(A), plus(B))]).sets.at(-1));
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

  add('nor when its header has a number where Adiri has the epoch', [], () => {
    const S = new Session();
    checkEnds(null, dead({ D: { ...dead().D, epoch: 1n } }), two, S);
    return S.missing;
  });

  // ---- a fault in here is no answer about the file
  add('a fault while the state is read', 'ours', () => {
    const view: any = { W: block(9), ends: null, later: { epochs: [], afterRun: null, legRun: null, proofs: [] }, whole: true, state: { account: () => { throw new TypeError('ours'); }, slot: () => ZERO } };
    try {
      checkHistory(view, here, ZERO, { leg: { kernel: who(1), kind: 0 }, intent: { hash: ZERO } } as any, block(9) as any, new Session());
    } catch (e) {
      return (e as Error).message;
    }
    return 'it went on';
  });

  // ---- receipts of CONTROLs
  const kernel = who(1);
  const facts: any = { chain: 84532n, leg: { kernel, kind: 1, afterTx: word(70) }, leaf: word(71), intent: { hash: word(72) }, accountId: word(73) };
  const [epoch, salt] = [word(80), word(81)];
  const applied = (txHash: Hex, by = word(X[0])): TestLog => ({ address: kernel, topics: [EVENT.control, txHash, by], data: word(82) + epoch.slice(2) });
  const change = (event: Hex, m: Member, data = '0x'): TestLog => ({ address: kernel, topics: [event, word(m[0])], data });
  /** a file for the last of these logs, and the CONTROL as a core names it */
  const receipt = (logs: TestLog[], changes: any[], txHash = word(60), number = 5, [before, after]: [Member[], Member[]] = [[X], [X]]): [file: any, wanted: any] => {
    const event = { ...blockOf(callOf(kernel, `0x${String(number).padStart(2, '0')}`, 84532), receiptOf(2, logs), at(BigInt(number), 500n)), logIndex: logs.length - 1 };
    const { hash } = readHeader(event.header, 'x');
    return [{ event }, { control: { blockHash: hash, blockNumber: String(number), changes, salt, txHash }, epoch, before, after }];
  };
  const controls = (...list: [any, any][]): unknown => checkControls(list.map(([f]) => f).filter(Boolean), list.map(([, w]) => w).filter(Boolean), facts, true, new Session()).size;
  const invalid = 'refused control_receipt';
  add('the changes of a CONTROL', 1, () => controls(receipt([change(EVENT.added, A, A[1]), change(EVENT.removed, B), applied(word(60))], [plus(A), minus(B)])));
  for (const [name, event] of [['the creation', EVENT.created], ['another CONTROL', EVENT.control]] as const) {
    const logs = [change(EVENT.added, A, A[1]), { address: kernel, topics: [event], data: '0x' as Hex }, change(EVENT.added, B, B[1]), applied(word(60))];
    add(`changes before ${name} in the same transaction are not those of the CONTROL`, [1, invalid], () => [[plus(B)], [plus(A), plus(B)]].map((c) => said(() => controls(receipt(logs, c)))));
  }
  const by = (topic: Hex, before: Member[], after: Member[], ...changes: any[]): unknown => said(() =>
    controls(receipt([...changes.map((c) => ('add' in c ? change(EVENT.added, [c.add, ZERO], c.codeHash) : change(EVENT.removed, [c.remove, ZERO]))), applied(word(60), topic)], changes, word(60), 5, [before, after])));
  const [none4, a4, b4, ab4] = [[], [A], [B], [A, B]].map((s) => born(s as Member[], block(1)).sets[0]!) as [Member[], Member[], Member[], Member[]];
  add('the verifier that certified a CONTROL was in the set before it', [1, 1, invalid, invalid, invalid, invalid],
    () => [by(word(A[0]), a4, a4), by(word(A[0]), a4, ab4, plus(B)), by(word(B[0]), a4, ab4, plus(B)), by(word(B[0]), a4, a4), by(ZERO, a4, a4), by(ZERO, none4, none4)]);
  add('its topic is an address, with twelve zero bytes before it', [invalid, invalid], () => ['0x01' + '0'.repeat(22), '0x' + '0'.repeat(23) + '1'].map((p) => by(join(p as Hex, A[0]), a4, a4)));
  add('after a removal it is still in the set, or in it again', [1, invalid, 1, invalid], () => [
    by(word(B[0]), ab4, b4, minus(A)), by(word(A[0]), ab4, b4, minus(A)), by(word(A[0]), a4, a4, minus(A), plus(A)), by(word(A[0]), a4, b4, plus(B), minus(A))]);
  add('a removal with data', invalid, () => controls(receipt([change(EVENT.removed, B, '0x01'), applied(word(60))], [minus(B)])));
  add('two files for one CONTROL', invalid, () => controls(receipt([applied(word(60))], []), [receipt([applied(word(60))], [])[0], null]));
  add('a file for each of two CONTROLs', 2, () => controls(receipt([applied(word(60))], []), receipt([applied(word(61))], [], word(61), 6)));
  add('the name of the check when a file is missing', ['control_receipt control_receipt_missing'], () => {
    const S = new Session();
    checkControls([], [receipt([applied(word(60))], [])[1]], facts, true, S);
    return S.checks.map((c) => `${c.id} ${c.reason}`);
  });

  // ---- the state, with a stand-in for its trie: slots by account and key
  const viewOf = (later: any, slot: (account: Hex, key: Hex) => Hex, account: (a: Hex) => any = () => null): any =>
    ({ W: block(9), ends: null, later: { epochs: [], afterRun: null, legRun: null, proofs: [], ...later }, whole: true, state: { slot, account } });
  const gone = (): never => { throw new MissingNode('x'); };
  add('a CONTROL with the same hash says nothing about a leg that is none', undefined, () => checkUnused(viewOf({}, gone), { used: ZERO } as any, facts, new Map([[facts.intent.hash, facts.leaf]]), new Session()));
  add('the name of the check when a slot of the kernel is missing', ['kernel_state state'], () => {
    const S = new Session();
    const v = viewOf({}, gone, () => ({ code: ZERO }));
    checkHistory(v, born([A], block(1)), ZERO, facts, block(9) as any, S);
    return [...new Set(S.checks.map((c) => `${c.id} ${c.reason}`))];
  });
  add('a later run that is the leg itself, with more data', 'refused replay_slot_set', () => {
    const ran: TestLog = { address: kernel, topics: [EVENT.executed, facts.intent.hash, word(9)], data: facts.leaf + '00'.repeat(32) };
    checkUnused(viewOf({ legRun: { ...blockOf(callOf(kernel, '0x01', 84532), receiptOf(2, [ran]), at(8n, 500n)), logIndex: 0 } }, gone), { used: word(1) } as any, facts, new Map(), new Session());
  });
  add('the block of a CONTROL is known with its header from the receipt', ['a CONTROL', true], () => {
    const S = new Session();
    const [file, wanted] = receipt([applied(word(60))], []);
    checkControls([file], [wanted], facts, true, S);
    return [S.blocks[0]?.role, S.blocks[0]?.block.raw === file.event.header];
  });
  add('what a later run of the same hash is to the answer', ['a later run of the same hash'], () => {
    const S = new Session();
    const ran: TestLog = { address: kernel, topics: [EVENT.executed, facts.intent.hash, word(9)], data: word(74) };
    const legRun = { ...blockOf(callOf(kernel, '0x01', 84532), receiptOf(2, [ran]), at(8n, 500n)), logIndex: 0 };
    checkUnused(viewOf({ legRun }, gone), { used: word(1) } as any, facts, new Map(), S);
    return S.blocks.map((b) => b.role);
  });
  add('the name of the check when the slot of afterTx is missing', ['after_tx state'], () => {
    const S = new Session();
    checkAfter({ reason: 'window_passed', afterRun: null } as any, [viewOf({}, gone)], facts, block(9) as any, S);
    return S.checks.map((c) => `${c.id} ${c.reason}`);
  });
  /** A record with every byte in use, and the header that the proof leads to. change: slots by the number of the read */
  const anchored = (o: { flags?: bigint; exists?: number; slot?: (n: number) => Hex | null; account?: (a: Hex) => any; heads?: null } = {}) => (): unknown => {
    const [height, index, executor] = [0x8182838485868788n, 0x9192939495969798n, 0xa1a2a3a4n];
    const pv: any[] = Array(13).fill(ZERO);
    Object.assign(pv, { 3: word(height), 7: word(7), 9: word(8), 10: word(index), 11: word(executor), 12: word(0xb0000002n) });
    const head = word((BigInt(o.exists ?? 1) << 192n) | (executor << 160n) | ((o.flags ?? 0xb0000002n) << 128n) | (index << 64n) | height);
    const slots = [head, word(7), word(8), facts.accountId, word(1), word(2), word((1n << 96n) | (0xc1c2c3c4n << 64n) | 0xd1d2d3d4d5d6d7d8n)]; // in the order in which they are read
    const row: any = { anchor: who(5), anchorCodeHash: word(5), lightClient: who(6), lightClientCodeHash: word(6) };
    let n = 0;
    const v = viewOf({}, () => { const i = n++; return (o.slot ?? (() => null))(i) ?? slots[i]!; }, o.account ?? ((a) => ({ code: word(a === who(5) ? 5 : 6) })));
    const S = new Session();
    checkAnchored(v, { pv, heights: [[height, null]], heads: o.heads === null ? null : new Map([[height, { hash: word(1), next: word(2), seconds: 0xd1d2d3d4d5d6d7d8n, nanos: 0xc1c2c3c4n }]]) } as any, '0', row, facts, S);
    return S.checks.map((c) => `${c.id} ${c.reason}`);
  };
  add('a record with every byte in use', ['anchored null'], anchored());
  add('a header of the light client that is not the one of the steps', Array(4).fill('refused header_fork'), () => ([[4, word(3)], [5, word(3)], [6, word(0xc1c2c3c4n << 64n)], [6, word(0xd1d2d3d4d5d6d7d8n)]] as const)
    .map(([at, x]) => said(anchored({ slot: (n) => (n === at ? x : null) }))));
  add('steps that are not all here: the headers are asked for, and nothing is said of them', [], anchored({ heads: null }));
  add('the two flags that a later call may set', [['anchored null'], ['anchored null'], 'refused anchor_record', 'refused anchor_record'], () => [0xb0000003n, 0xb0000012n, 0xb0000006n, 0xb0000000n].map((flags) => said(anchored({ flags }))));
  add('no record: nobody asks for the rest of it', 'refused anchor_record', anchored({ exists: 0, slot: (n) => (n === 0 ? null : gone()) }));
  add('the names of the checks when nothing is there', ['anchor_state state', 'header_state state'], () => [...new Set(anchored({ slot: gone, account: gone })() as string[])]);
  add('when only the code of the anchor is missing', ['anchor_state state'], anchored({ account: (a) => (a === who(5) ? gone() : { code: word(6) }) }));
  add('when only its record is missing', ['anchor_state state'], anchored({ slot: (n) => (n === 0 ? gone() : null) }));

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
  add('a leg that ran says so, and by which release it was judged', [['ok executed'], true], () => {
    const base = 'executed-7c69d584';
    const r = judge(file(base), listOf(held(base)), base);
    const core = file(base).core ?? file(base);
    return [told(r, 'outcome')[0], JSON.stringify(r.release) === JSON.stringify(core.release)];
  });
  add('the check that has no state to read', ['state state'], () => {
    const base = 'not-executed-window-not-proven-synthetic';
    const f = file(base);
    f.additions = f.additions.filter((a: any) => a.kind !== 'state');
    return judge(f, listOf(held(base)), base).checks.filter((c: any) => c.verdict !== 'ok').map((c: any) => `${c.id} ${c.reason}`);
  });
  add('what a finality module is asked, and what its answer leaves', [['0x0a', '84532', true, true, 2], [['they who sign', 2]], 'finality', null, true], () => {
    const base = 'executed-7c69d584';
    const core = file(base).core ?? file(base);
    const D = readHeader(core.outcome.block, 'D');
    const of = (evidence: string): any => ({ additions: [{ block: D.hash, core: sha256(canonical(core)), evidence, format: 'zkev-add/1', kind: 'finality', level: 2 }], core, format: 'zkev-file/1', segments: [] });
    let asked: unknown[] = [];
    const list = checkReleaseList(listOf(held(base)));
    const r = verifyZkev(canonical(of('0x0a')), list, { prove, finality: (evidence, chain, b, level) => {
      asked = [hex(evidence), String(chain), b.hash === D.hash && b.number === D.number, b.header !== null && hex(b.header) === core.outcome.block, level];
      return { holds: true, restsOn: 'they who sign' };
    } });
    const alone = verifyZkev(canonical(of('0x0a')), list, { prove });
    return [asked, r.finality.map((x) => [x.restsOn, x.level]), r.blocks.find((b) => b.hash === D.hash)!.basis, alone.finality[0] ?? null, alone.checks.some((c) => c.detail.endsWith('no finality module'))];
  });
  add('a module is told when the file does not show the header of a block', [null], () => {
    const base = 'not-executed-window-removed-and-added-synthetic';
    const { core, additions } = file(base);
    const block = core.outcome.epochs[0].blockHash;
    const finality = { block, core: sha256(canonical(core)), evidence: '0x0a', format: 'zkev-add/1', kind: 'finality', level: 2 };
    const asked: unknown[] = [];
    const rest = additions.filter((a: any) => a.kind !== 'control');
    verifyZkev(canonical({ additions: [finality, ...rest], core, format: 'zkev-file/1', segments: [] }), checkReleaseList(listOf(held(base))), { prove, finality: (_e, _c, b) => {
      asked.push(b.header);
      return { holds: null, why: '' };
    } });
    return asked;
  });
  add('the header of a block stays known, whoever names the block first', [['first', '0xaa'], ['first', '0xaa'], ['first', undefined]], () => [[{}, { raw: '0xaa' }], [{ raw: '0xaa' }, {}], [{}, {}]].map(([x, y]) => {
    const S = new Session();
    S.restsOn('first', { ...block(1), ...x } as any);
    S.restsOn('second', { ...block(1), ...y } as any);
    return [S.blocks[0]!.role, (S.blocks[0]!.block as any).raw];
  }));
  return out;
}
