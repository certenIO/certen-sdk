// Whole files that no vector has: made from a recorded one, with a block, a log or an addition of our own.
import { sha256, unhex, word, type Hex } from '../../src/zk/bytes.js';
import { canonical } from '../../src/zk/json.js';
import { Refusal } from '../../src/zk/refusal.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyRun, type Options } from '../../src/zk/run.js';
import { Session } from '../../src/zk/session.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { decodeTransaction } from '../../src/zk/statement/transaction.js';
import { EVENT, included, readHeader } from '../../src/zk/target/block.js';
import { at, blockOf, callOf, makeTransaction, receiptOf, type TestLog } from './zkev-byte-cases.js';
import { late, said, type Case } from './zkev-cases.js';

const hexOf = (b: Uint8Array): Hex => '0x' + Buffer.from(b).toString('hex');

export function runCases(load: (path: string) => any, prove: Prove): Case[] {
  const published = late(() => checkReleaseList(load('spec/release-list.json')));
  const forTests = late(() => checkReleaseList(load('test/fixtures/zk/release-lists/test-only-two-releases.json')));
  const base = (name: string): any => structuredClone(load(`test/fixtures/zk/bases/${name}.json`));
  const run = (): any => base('executed-7c69d584');
  const foreign = (): any => base('executed-verifier-not-in-release-synthetic');
  const ask = (core: any, o: Options = {}, additions: any[] | null = null, segments: any = []): any =>
    verifyRun(canonical(additions === null ? core : { additions, core, format: 'zkev-file/1', segments }), core === null || core.release?.id === published().releases[0]!.id ? published() : forTests(), { prove, ...o });
  const out: Case[] = [];
  const add = (name: string, want: unknown, f: () => unknown): void => void out.push({ name, want, got: () => said(f) });
  const named = (core: any, additions: any[] | null = null, segments: any = []) => (): unknown => {
    const r = ask(core, {}, additions, segments);
    return `${r.verdict} ${r.reason}`;
  };
  const open = 'unverifiable block_authentication'; // all is well, only nobody vouches for the blocks
  const checks = (r: any): string[] => r.checks.map((c: any) => `${c.id} ${c.verdict} ${c.reason}`);
  const trusting = (core: any, n = 2): Options => ({ trustedBlocks: [core.outcome.block, core.authorization.event?.header ?? core.outcome.block].slice(0, n).map((h: Hex) => ({ chainId: '84532', hash: readHeader(h, 'x').hash })) });

  // ---- the answer
  const good = ['format', 'release', 'intent', 'kernel', 'block', 'kernel_call', 'outcome', 'authorization', 'statement', 'groth16', 'headers'].map((x) => x + ' ok null');
  const bare = 'block_authentication unverifiable block_authentication';
  add('the checks of a direct call', [...good, bare, bare], () => checks(ask(run())));
  add('the checks of a leg without a proof', ['format', 'release', 'intent', 'kernel', 'block', 'kernel_call', 'outcome', 'authorization'].map((x) => x + ' ok null'), () => checks(ask(foreign(), trusting(foreign()))));
  add('the same without prove: the real check of both proofs', 'block_authentication', () => verifyRun(canonical(run()), published()).reason);
  add('verified', ['verified', null, null, true, 'caller'], () => { const r = ask(run(), trusting(run())); return [r.verdict, r.reason, r.detail, r.intentProven, r.block.basis]; });
  add('nothing proven', ['verified', false], () => { const r = ask(foreign(), trusting(foreign())); return [r.verdict, r.intentProven]; });
  add('what is missing is said in words', true, () => ask(run()).detail.includes('the deciding block'));
  add('a check that refuses says what', ['leg_mismatch', 'refused', 'leg_mismatch', 'kernel', 'kernel', null, null, null, [], 'none', 1], () => {
    const c = run();
    c.leg.kernel = '0x' + '11'.repeat(20);
    const r = ask(c);
    const last = r.checks.at(-1)!;
    return [last.id, last.verdict, last.reason, last.detail, r.detail, r.actionKey, r.outcome, r.effects, r.blocks, r.block.basis, r.block.level];
  });
  add('an unknown requirement is a fault of the caller', 'RangeError', () => ask(run(), { require: ['finality:4' as any] }));
  for (const [n, want] of [[0, [bare, bare, 'require unverifiable not_proven']], [1, [bare, 'require unverifiable not_proven']], [2, []]] as const) {
    add(`proven, with ${n} blocks vouched for`, want, () => checks(ask(run(), { ...trusting(run(), n), require: ['proven'] })).slice(good.length));
  }
  add('requirements that nothing meets', ['require unverifiable authority', 'require unverifiable finality_level'], () => checks(ask(run(), { ...trusting(run()), require: ['authority', 'finality:2'] })).slice(good.length));
  add('what each of several missing parts leaves of the answer', [true, true], () => { const r = ask(run(), { require: ['authority', 'proven', 'finality:3'] }); return [r.outcome !== null, r.actionKey !== null]; });
  const finality = (core: any, level = 2, evidence = '0x01', block = core.outcome.block): any => ({ block: readHeader(block, 'x').hash, core: sha256(canonical(core)), evidence, format: 'zkev-add/1', kind: 'finality', level });
  add('a finality proof that nobody can judge', [[bare, 'finality unverifiable finality_not_judged'], ['finality_not_judged', 'release_list_older_than_block'], 'finality_not_judged', true], () => {
    const r = ask(run(), trusting(run(), 0), [finality(run())]);
    return [checks(r).slice(good.length), r.notShown, r.reason, r.detail.includes('cannot judge')];
  });
  add('one that a module refuses', ['refused', 'finality_invalid', 'because'], () => { const r = ask(run(), { finality: () => ({ holds: false, why: 'because' }) }, [finality(run())]); return [r.verdict, r.reason, r.detail]; });
  add('two proofs of one block, the higher level counts', ['finality', 3, 'none', 1], () => {
    const r = ask(run(), { finality: () => ({ holds: true }) }, [finality(run(), 2), finality(run(), 3)]);
    return r.blocks.flatMap((b: any) => [b.basis, b.level]);
  });
  add('a higher level first is out of order', 'refused format', () => `refused ${ask(run(), {}, [finality(run(), 3), finality(run(), 2)]).reason}`);
  add('level 1 and level 4 are none', ['finality_invalid', 'finality_invalid'], () => [1, 4].map((l) => ask(run(), { finality: () => ({ holds: true }) }, [finality(run(), l)]).reason));
  add('an effect asserter, which nobody can read yet', ['effects unverifiable effects_format', null, null], () => {
    const list = load('test/fixtures/zk/release-lists/effect-asserter.json');
    const c = base('executed-cfdc0555');
    c.release.sha256 = sha256(canonical(list.releases.find((x: any) => x.id === c.release.id)));
    const r = verifyRun(canonical(c), checkReleaseList(list), { prove, ...trusting(c) });
    return [checks(r).at(-1), r.outcome, r.effects];
  });
  add('the words of a refusal', ['a', 'a: b'], () => [new Refusal('a').message, new Refusal('a', 'b').message]);
  add('a check without words', [{ id: 'x', verdict: 'ok', reason: null, detail: '' }], () => {
    const S = new Session();
    S.ok('x');
    return S.checks;
  });

  // ---- the container
  add('a container with nothing beside', open, named(run(), []));
  for (const [name, core, additions, segments] of [['additions as an object', run(), {}, []], ['no core', null, [], []], ['a list as core', [], [], []], ['a text as core', 'x', [], []], ['segments as an object', run(), [], {}], ['segments as a text', run(), [], 'x'],
    ['a number as segment', run(), [], [1]], ['a text as segment', run(), [], ['x']], ['null as addition', run(), [null], []], ['a text as addition', run(), ['x'], []], ['an addition without a kind', run(), [{}], []], ['a segment twice', run(), [], ['0x01', '0x01']]] as [string, any, any, any][]) {
    add('a container: ' + name, 'refused format', named(core, additions, segments));
  }
  add('a container with a key more', 'refused format', () => { const r = verifyRun(canonical({ additions: [], core: run(), format: 'zkev-file/1', more: 1, segments: [] }), published()); return `${r.verdict} ${r.reason}`; });
  const control = (header: Hex, index: number, logIndex: number): any => ({ event: { header, index, logIndex, nodes: [] }, format: 'zkev-add/1', kind: 'control' });
  const hop = (from: string, to: string): any => ({ format: 'zkev-add/1', from, kind: 'hop', steps: [], to });
  const inOrder: [string, any, any, string][] = [
    ['by index', control('0x01', 9, 9), control('0x01', 10, 0), 'refused control_receipt'], ['by log', control('0x01', 1, 9), control('0x01', 1, 10), 'refused control_receipt'], ['by header', control('0x01', 5, 5), control('0x02', 1, 1), 'refused control_receipt'],
    ['by header, one the start of the other', control('0x01', 5, 5), control('0x0100', 1, 1), 'refused control_receipt'], ['hops by from', hop('9', '70'), hop('10', '60'), 'refused step_not_needed'], ['hops by to', hop('9', '70'), hop('9', '100'), 'refused step_not_needed'],
    ['hops of 19 and 20 digits', hop('9999999999999999999', '1'), hop('10000000000000000000', '1'), 'refused step_not_needed'],
  ];
  for (const [name, a, b, want] of inOrder) {
    add('additions in order: ' + name, want, named(run(), [a, b]));
    add('additions in the other order: ' + name, 'refused format', named(run(), [b, a]));
  }

  // ---- a run in a block of our own
  const D = late(() => readHeader(run().outcome.block, 'x'));
  const ranLog = late((): TestLog => {
    const { log } = included(run().outcome.event, 'x');
    return { address: log.address, topics: log.topics, data: hexOf(log.data) };
  });
  const other = '0x' + '77'.repeat(20);
  const ran = (change: (l: TestLog) => TestLog, chain = 84532) => (): unknown => {
    const c = run();
    c.outcome.event = blockOf(callOf(other, '0x01', chain), receiptOf(2, [change(ranLog())]), at(D().number, D().timestamp));
    c.outcome.block = c.outcome.event.header;
    return named(c)();
  };
  const topics = (f: (t: Hex[]) => Hex[]) => (l: TestLog): TestLog => ({ ...l, topics: f(l.topics) });
  const data = (f: (d: Hex) => Hex) => (l: TestLog): TestLog => ({ ...l, data: f(l.data) });
  add('a run in a block of our own', open, ran((l) => l));
  for (const [name, f] of [['two topics', topics((t) => t.slice(0, 2))], ['four topics', topics((t) => [...t, word(1)])], ['no topic', topics(() => [])], ['another event', topics((t) => t.with(0, EVENT.control))], ['another transaction', topics((t) => t.with(1, word(1)))],
    ['another leaf', data(() => word(1))], ['31 bytes', data((d) => d.slice(0, -2))], ['another contract', (l) => ({ ...l, address: other })]] as [string, (l: TestLog) => TestLog][]) add('a run: ' + name, 'refused executed_log', ran(f));
  add('a run: an adapter that is in no release', 'refused authorization_status', ran(topics((t) => t.with(2, word(1)))));
  add('a run on another chain', 'refused transaction_chain', ran((l) => l, 1));

  // ---- a first proof in a block of our own, through another contract
  const proofLogs = late((): [TestLog, TestLog] => {
    const { event } = run().authorization;
    const { logs } = included(event, 'x');
    return [0, 1].map((i) => ({ address: logs[event.logIndex + i]!.address, topics: logs[event.logIndex + i]!.topics, data: hexOf(logs[event.logIndex + i]!.data) })) as [TestLog, TestLog];
  });
  const proven = (change: (a: TestLog, b: TestLog) => TestLog[], chain = 84532, number = -1n) => (): unknown => {
    const c = run();
    c.authorization.event = blockOf(callOf(other, '0x01', chain), receiptOf(2, change(...proofLogs())), at(D().number + number, D().timestamp - 1n));
    return named(c)();
  };
  const bad = 'refused intent_proven_log';
  add('a first proof in a block of our own', open, proven((a, b) => [a, b]));
  add('a first proof in a later block', bad, proven((a, b) => [a, b], 84532, 1n));
  add('a first proof in another block of the same number', bad, proven((a, b) => [a, b], 84532, 0n));
  add('a first proof on another chain', 'refused transaction_chain', proven((a, b) => [a, b], 1));
  for (const [name, f] of [['a topic less', topics((t) => t.slice(0, -1))], ['a topic more', topics((t) => [...t, word(1)])], ['another event', topics((t) => t.with(0, word(1)))], ['another transaction', topics((t) => t.with(1, word(1)))],
    ['a word more', data((d) => d + '00'.repeat(32))], ['a word less', data((d) => d.slice(0, -64))], ['another contract', (l) => ({ ...l, address: other })]] as [string, (l: TestLog) => TestLog][]) {
    add('the event of a first proof: ' + name, bad, proven((a, b) => [f(a), b]));
    add('the event of its ledger headers: ' + name, bad, proven((a, b) => [a, f(b)]));
  }
  add('no event of its ledger headers', bad, proven((a) => [a]));
  add('an event between the two', bad, proven((a, b) => [a, { ...a, address: other }, b]));

  // ---- a leg without a proof
  add('a path inside Accumulate that ends elsewhere', 'refused accumulate_receipt', () => { const c = foreign(); c.authorization.accumulateReceipt.anchor = word(1); return named(c)(); });
  for (const [name, change] of [['an adapter', { adapter: other }], ['an anchor', { anchor: other }], ['a light client', { lightClient: other }], ['an event', { event: run().authorization.event }], ['steps', { steps: run().authorization.steps }], ['no path', { accumulateReceipt: null }]] as [string, any][]) {
    add(`a leg without a proof, but with ${name}`, 'refused authorization_form', () => { const c = foreign(); Object.assign(c.authorization, change); return named(c)(); });
  }
  for (const [name, change] of [['no adapter', { adapter: null }], ['no anchor', { anchor: null }], ['no light client', { lightClient: null }], ['no event', { event: null }], ['no steps', { steps: null }], ['a path', { accumulateReceipt: foreign().authorization.accumulateReceipt }]] as [string, any][]) {
    add(`a proven leg with ${name}`, 'refused authorization_form', () => { const c = run(); Object.assign(c.authorization, change); return named(c)(); });
  }
  const records = (core: any): any => ({ block: core.outcome.block, core: sha256(canonical(core)), format: 'zkev-add/1', kind: 'records', nodes: [] });
  for (const [name, additions, segments] of [['a hop', [hop('1', '2')], []], ['records', [records(foreign())], []], ['a segment', [], ['0x01']]] as [string, any[], Hex[]][]) add(`a leg without a proof, and ${name}`, 'refused step_not_needed', named(foreign(), additions, segments));

  // ---- payloads that are not those of the index
  const payload = (core: any, change: (items: Uint8Array[]) => Uint8Array[]) => (): unknown => {
    const t = decodeTransaction(unhex(core.intent.transaction));
    const raw = makeTransaction(t.principal, change(t.items));
    Object.assign(core, { intent: { transaction: hexOf(raw) } });
    core.leg.txHash = decodeTransaction(raw).hash;
    return named(core)();
  };
  const lastOne = (b: Uint8Array) => (items: Uint8Array[]): Uint8Array[] => [...items.slice(0, -1), b];
  add('a proven run with another payload', 'refused leaf_mismatch', payload(run(), lastOne(Uint8Array.of(1))));
  add('a proven run with a payload of 64 bytes', 'refused item_64_bytes', payload(run(), lastOne(new Uint8Array(64))));
  add('a run without a proof: nobody opened the payloads', 'refused executed_log', payload(foreign(), lastOne(new Uint8Array(64))));
  add('a proven leg that did not run', 'NotThisOutcome', payload(base('not-executed-window-cfdc0555').core, lastOne(new Uint8Array(64))));
  add('an item too many', 'refused index_invalid', payload(run(), (items) => [...items, Uint8Array.of(1)]));
  return out;
}
