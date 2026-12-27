// Which fault of a zkev/1 file is named first, and the limits on its work (ZKEV1 8, 2.1). Two sets of files:
// `order-vectors.json`, 39 files with two faults, byte for byte the ones that the Go verifier keeps (pkg/zkev/testdata), and
// `made-vectors.json`, files that show one rule each. No test library here.
import { concat, hex, join, keccak, sha256, unhex, word, ZERO, type Hex } from '../../src/zk/bytes.js';
import { canonical } from '../../src/zk/json.js';
import { kernelAddress } from '../../src/zk/kernel/address.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyZkev, type Options } from '../../src/zk/run.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { decodeTransaction } from '../../src/zk/statement/transaction.js';
import { EVENT, included, readHeader } from '../../src/zk/target/block.js';
import { at, blockOf, callOf, makeTransaction, receiptOf } from './zkev-byte-cases.js';
import type { Case } from './zkev-cases.js';
import { fileVectors, standIn, type FileVector } from './zkev-files.js';

type Load = (path: string) => any;
export const ORDER = 'test/fixtures/zk-order/';

/** Verdict, reason, and the names of what is missing: all that these vectors fix. */
const answerTo = (v: FileVector, raw: Uint8Array, list: any, prove: Prove): unknown => {
  const r = verifyZkev(raw, checkReleaseList(list), { trustedBlocks: v.trustedBlocks as Options['trustedBlocks'], require: v.require as Options['require'], finality: standIn(v.finality), prove });
  const missing = r.verdict === 'refused' ? [] : [...new Set(r.checks.filter((c) => c.verdict === 'unverifiable').map((c) => c.reason))].sort();
  return { verdict: r.verdict, reason: r.reason, missing, hash: r.evidenceHash !== null };
};

export function orderCases(load: Load, prove: Prove, kept: Map<string, any>): Case[] {
  return ['order', 'made'].flatMap((set) => {
    const { vectors, bytesOf, listOf } = fileVectors(load, kept, set);
    return vectors.map((v): Case => ({ name: `${set}: ${v.name}`, want: { ...v.expect, missing: v.answer.missing, hash: true }, got: () => answerTo(v, bytesOf(v), listOf(v), prove) }));
  });
}

const [A, B, C, D, E] = [1, 2, 3, 4, 5].map((n): [Hex, Hex] => [`0x${String(n).repeat(40)}`, word(n)]) as [[Hex, Hex], [Hex, Hex], [Hex, Hex], [Hex, Hex], [Hex, Hex]];
const NOBODY = ('0x' + '0'.repeat(40)) as Hex;
/** What EXTCODEHASH says of an account without code. */
const NO_CODE = keccak(new Uint8Array(0));
const refused = (reason: string): FileVector['expect'] => ({ reason, verdict: 'refused' });
/** Nothing is wrong, and such a file holds no state. */
const open: FileVector['expect'] = { reason: 'state', verdict: 'unverifiable' };
/** Launch sets that no constructor takes, each in a file about a kernel that only a made-up block creates (7.4). One right set and one wrong creation beside them. */
export const LAUNCH: readonly [name: string, verifiers: Hex[], codeHashes: Hex[], expect: FileVector['expect'], topic?: Hex][] = [
  ['four-verifiers', [A, B, C, D].map((x) => x[0]), [A, B, C, D].map((x) => x[1]), open],
  ['one-code-for-two', [A[0], B[0]], [A[1], A[1]], open],
  ['none', [], [], refused('epoch_history')],
  ['one-verifier', [A[0]], [A[1]], open],
  ['a-code-hash-of-zero', [A[0], B[0]], [A[1], ZERO], refused('epoch_history')],
  ['the-hash-of-no-code', [A[0], B[0]], [NO_CODE, B[1]], refused('epoch_history')],
  ['more-verifiers-than-code-hashes', [A[0], B[0]], [A[1]], refused('epoch_history')],
  ['more-code-hashes-than-verifiers', [A[0]], [A[1], B[1]], refused('epoch_history')],
  ['five-verifiers', [A, B, C, D, E].map((x) => x[0]), [A, B, C, D, E].map((x) => x[1]), refused('epoch_history')],
  ['one-twice', [A[0], A[0]], [A[1], B[1]], refused('epoch_history')],
  ['the-zero-address', [A[0], NOBODY], [A[1], B[1]], refused('epoch_history')],
  ['one-twice-and-another-event-for-the-creation', [A[0], A[0]], [A[1], B[1]], refused('created_log'), EVENT.control],
];
/** One change of a CONTROL. A function is given the kernel's own address. */
type Change = { add: Hex; codeHash: Hex } | { remove: Hex };
const plus = ([add, codeHash]: readonly [Hex, Hex]): Change => ({ add, codeHash });
const minus = ([remove]: readonly [Hex, Hex]): Change => ({ remove });
/** One CONTROL of such a kernel, and the third topic of its `ControlApplied`: null when the file has no receipt of it. Each fault stands beside the nearest thing that the kernel can do. */
export const CONTROLS: readonly [name: string, launch: (readonly [Hex, Hex])[], changes: (kernel: Hex) => Change[], by: Hex | null, expect: FileVector['expect']][] = [
  ['nothing-changed', [A], () => [], word(A[0]), open],
  ['one-added', [A], () => [plus(B)], word(A[0]), open],
  ['the-kernel-itself-added', [A], (kernel) => [plus([kernel, B[1]])], word(A[0]), refused('epoch_history')],
  ['the-zero-address-added', [A], () => [plus([NOBODY, B[1]])], word(A[0]), refused('epoch_history')],
  ['the-zero-address-added-to-a-full-set', [A, B, C, D], () => [plus([NOBODY, E[1]])], word(A[0]), refused('epoch_history')],
  ['the-zero-address-removed', [A], () => [minus([NOBODY, ZERO])], word(A[0]), refused('epoch_history')],
  ['one-added-with-a-code-hash-of-zero', [A], () => [plus([B[0], ZERO])], word(A[0]), refused('epoch_history')],
  ['one-added-with-the-hash-of-no-code', [A], () => [plus([B[0], NO_CODE])], word(A[0]), refused('epoch_history')],
  ['one-added-that-is-there', [A, B], () => [plus(B)], word(A[0]), refused('epoch_history')],
  ['one-removed-that-is-not-there', [A], () => [minus(B)], word(A[0]), refused('epoch_history')],
  ['a-fourth-added', [A, B, C], () => [plus(D)], word(A[0]), open],
  ['a-fifth-added', [A, B, C, D], () => [plus(E)], word(A[0]), refused('epoch_history')],
  ['a-fifth-added-after-a-removal', [A, B, C, D], () => [minus(B), plus(E)], word(A[0]), open],
  ['four-changes', [A, B], () => [minus(B), plus(B), minus(B), plus(C)], word(A[0]), open],
  ['five-changes', [A, B], () => [minus(B), plus(B), minus(B), plus(C), plus(D)], word(A[0]), refused('epoch_history')],
  ['the-last-one-removed', [A], () => [minus(A)], word(A[0]), refused('epoch_history')],
  ['the-last-one-removed-without-a-receipt', [A], () => [minus(A)], null, refused('epoch_history')],
  ['the-last-one-removed-and-added-again', [A], () => [minus(A), plus(A)], word(A[0]), open],
  ['certified-by-one-that-it-adds', [A], () => [plus(B)], word(B[0]), refused('control_receipt')],
  ['certified-by-a-stranger', [A], () => [], word(B[0]), refused('control_receipt')],
  ['certified-by-the-zero-address', [A], () => [plus(B)], ZERO, refused('control_receipt')],
  ['certified-by-a-topic-that-is-no-address', [A], () => [plus(B)], join('0x01', '0x' + '0'.repeat(22) as Hex, A[0]), refused('control_receipt')],
  ['certified-by-the-one-that-it-removes', [A, B], () => [minus(A)], word(A[0]), refused('control_receipt')],
  ['certified-by-one-that-stays', [A, B], () => [minus(A)], word(B[0]), open],
  ['the-only-one-replaced-by-itself', [A], () => [plus(B), minus(A)], word(A[0]), refused('control_receipt')],
  ['the-only-one-replaced-by-the-new-one', [A], () => [plus(B), minus(A)], word(B[0]), refused('control_receipt')],
  ['the-only-one-replaced-without-a-receipt', [A], () => [plus(B), minus(A)], null, open],
];

export function launchVectors(load: Load): unknown[] {
  return [
    ...LAUNCH.map(([name, who, codes, expect, topic]) => madeVector(load, 'launch-set/' + name, who, codes, expect, topic)),
    ...CONTROLS.map(([name, launch, changes, by, expect]) => madeVector(load, 'control/' + name, launch.map((x) => x[0]), launch.map((x) => x[1]), expect, undefined, [{ changes, by }])),
  ];
}
/** A file about a kernel that was never there: its creation and its CONTROLs are in made-up blocks, which the caller names. */
export function madeVector(load: Load, name: string, launchVerifiers: Hex[], launchCodeHashes: Hex[], expect: FileVector['expect'], topic?: Hex, controls: readonly { changes: (kernel: Hex) => Change[]; by: Hex | null }[] = []): unknown {
  const list = checkReleaseList(load('test/fixtures/zk/release-lists/test-only-two-releases.json'));
  const core = structuredClone(load('test/fixtures/zk/bases/not-executed-window-not-proven-synthetic.json').core);
  const was: Hex = core.leg.kernel;
  Object.assign(core.kernel, { launchVerifiers, launchCodeHashes });
  const build = list.releases.find((r) => r.id === core.release.id)!.kernels.find((k) => k.creationHash === core.kernel.creationHash)!;
  const kernel: Hex = core.leg.kernel = kernelAddress(build, core.kernel);
  const chain = Number(core.leg.chainId);
  const [salt, txHash] = [(i: number): Hex => word(50 + i), (i: number): Hex => word(60 + i)];
  const epochs = [ZERO];
  controls.forEach((_, i) => epochs.push(keccak(concat(unhex(epochs[i]!), unhex(salt(i)), unhex(txHash(i))))));
  // the leg is for the epoch after the last CONTROL, so that its window ends it and not a CONTROL
  const epoch = epochs.at(-1)!;
  const t = decodeTransaction(unhex(core.intent.transaction));
  const words = hex(t.items[0]!).replaceAll(was.slice(2), kernel.slice(2));
  const place = words.indexOf(word(kernel).slice(2)) + 3 * 64; // kernel, kind, payload hash, epoch
  if (words.slice(place, place + 64) !== ZERO.slice(2)) throw new Error('no epoch there');
  const raw = makeTransaction(t.principal, [unhex((words.slice(0, place) + epoch.slice(2) + words.slice(place + 64)) as Hex), ...t.items.slice(1)]);
  core.intent.transaction = hex(raw);
  core.leg.txHash = decodeTransaction(raw).hash;
  core.authorization.status = 'verifier_not_in_release';
  core.authorization.accumulateReceipt = { anchor: core.leg.txHash, entries: [] };
  const { block: header, log } = included(core.outcome.created, 'created');
  core.outcome.created = blockOf(callOf(kernel, '0x01', chain), receiptOf(2, [{ address: kernel, topics: log.topics.with(0, topic ?? log.topics[0]!), data: hex(log.data) }]), at(header.number, header.timestamp));
  const headers: Hex[] = [core.outcome.block, core.outcome.created.header];
  const missing = expect.verdict === 'refused' ? [] : ['state'];
  const additions: any[] = [];
  core.outcome.epochs = controls.map(({ changes: make, by }, i) => {
    const changes = make(kernel);
    const logs = changes.map((x) => 'add' in x ? { address: kernel, topics: [EVENT.added, word(x.add)], data: x.codeHash } : { address: kernel, topics: [EVENT.removed, word(x.remove)], data: '0x' as Hex });
    const event = { ...blockOf(callOf(kernel, '0x02', chain), receiptOf(2, [...logs, { address: kernel, topics: [EVENT.control, txHash(i), by ?? word(A[0])], data: join(word(82), epochs[i + 1]!) }]), at(header.number + (i === 0 ? 1n : 2n), header.timestamp + BigInt(i))), logIndex: logs.length };
    const block = readHeader(event.header, 'x');
    headers.push(event.header);
    if (by !== null) additions.push({ event, format: 'zkev-add/1', kind: 'control' });
    return { blockHash: block.hash, blockNumber: String(block.number), changes, salt: salt(i), txHash: txHash(i) };
  });
  additions.sort((x, y) => (x.event.header < y.event.header ? -1 : 1));
  if (controls.some((x) => x.by === null) && missing.length > 0) missing.unshift('control_receipt_missing');
  const file = additions.length === 0 ? core : { additions, core, format: 'zkev-file/1', segments: [] };
  const blocks = headers.map((h) => ({ chainId: core.leg.chainId, hash: readHeader(h, 'x').hash }));
  return { answer: { missing }, base: null, expect, finality: null, name, raw: new TextDecoder().decode(canonical(file)), releaseList: 'test-only-two-releases', require: [], trustedBlocks: blocks };
}

/** What no file can show, or only a very large one: how the limits count (2.1). */
export function limitCases(load: Load): Case[] {
  const core = (): any => structuredClone(load('test/fixtures/zk/bases/executed-7c69d584.json'));
  const list = (): any => checkReleaseList(load('spec/release-list.json'));
  const names = (n: number): Hex[] => Array.from({ length: n }, (_, i) => word(i + 1));
  const step = { from: '1', kind: 'direct', programA: word(1), programB: word(2), proofA: null, proofB: null, publicValues: '0x', to: '2' };
  const judge = (updates: number, backfill: number, rest: number, inHops: number, records: number): unknown => {
    const c = core();
    c.authorization.steps = { backfills: [{ rest: [], segments: names(backfill), to: '1' }], updates: { rest: Array(rest).fill(step), segments: names(updates), to: '9' } };
    const of = sha256(canonical(c));
    const additions = [...(inHops === 0 ? [] : [{ format: 'zkev-add/1', from: '1', kind: 'hop', steps: Array(inHops).fill(step), to: '2' }]),
      ...Array.from({ length: records }, (_, i) => ({ block: hex(Uint8Array.of(i)), core: of, format: 'zkev-add/1', kind: 'records', nodes: [] }))];
    let asked = 0;
    const r = verifyZkev(canonical({ additions, core: c, format: 'zkev-file/1', segments: [] }), list(), { prove: () => { asked++; throw new Error('a proof was looked at'); } });
    return [r.verdict, r.reason, r.evidenceHash === of, asked];
  };
  // 4,096 steps are taken: such a file goes on, to the header of its records file, which is none
  return ([
    [[20, 20, 46, 50, 1], 'refused header_rlp'], [[20, 20, 47, 50, 1], 'unverifiable too_large'], [[21, 20, 0, 0, 1], 'unverifiable too_large'], [[0, 41, 0, 0, 0], 'unverifiable too_large'], [[0, 0, 0, 4097, 1], 'unverifiable too_large'],
    [[0, 0, 0, 1, 64], 'refused header_rlp'], [[0, 0, 0, 1, 65], 'unverifiable too_large'],
  ] as [[number, number, number, number, number], string][]).map(([n, want]) => ({ name: `limits: ${n.join(', ')} (segments of updates, of a backfill, rest, in a hop, records files)`, want: [...want.split(' '), true, 0], got: () => judge(...n) }));
}
