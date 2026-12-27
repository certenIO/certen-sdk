// Which fault of a zkev/1 file is named first, and the limits on its work (ZKEV1 8, 2.1). Two sets of files:
// `order-vectors.json`, 39 files with two faults, byte for byte the ones that the Go verifier keeps (pkg/zkev/testdata), and
// `made-vectors.json`, files that show one rule each. No test library here.
import { hex, sha256, unhex, word, type Hex } from '../../src/zk/bytes.js';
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
const refused = (reason: string): FileVector['expect'] => ({ reason, verdict: 'refused' });
/** Launch sets that no constructor takes, each in a file about a kernel that only a made-up block creates (7.4). One right set and one wrong creation beside them. */
export const LAUNCH: readonly [name: string, verifiers: Hex[], codeHashes: Hex[], expect: FileVector['expect'], topic?: Hex][] = [
  ['four-verifiers', [A, B, C, D].map((x) => x[0]), [A, B, C, D].map((x) => x[1]), { reason: 'state', verdict: 'unverifiable' }],
  ['one-code-for-two', [A[0], B[0]], [A[1], A[1]], { reason: 'state', verdict: 'unverifiable' }],
  ['more-verifiers-than-code-hashes', [A[0], B[0]], [A[1]], refused('epoch_history')],
  ['more-code-hashes-than-verifiers', [A[0]], [A[1], B[1]], refused('epoch_history')],
  ['five-verifiers', [A, B, C, D, E].map((x) => x[0]), [A, B, C, D, E].map((x) => x[1]), refused('epoch_history')],
  ['one-twice', [A[0], A[0]], [A[1], B[1]], refused('epoch_history')],
  ['the-zero-address', [A[0], NOBODY], [A[1], B[1]], refused('epoch_history')],
  ['one-twice-and-another-event-for-the-creation', [A[0], A[0]], [A[1], B[1]], refused('created_log'), EVENT.control],
];
export function launchVectors(load: Load): unknown[] {
  const base = 'not-executed-window-not-proven-synthetic';
  const list = checkReleaseList(load('test/fixtures/zk/release-lists/test-only-two-releases.json'));
  return LAUNCH.map(([name, launchVerifiers, launchCodeHashes, expect, topic]) => {
    const core = structuredClone(load(`test/fixtures/zk/bases/${base}.json`).core);
    const was: Hex = core.leg.kernel;
    Object.assign(core.kernel, { launchVerifiers, launchCodeHashes });
    const build = list.releases.find((r) => r.id === core.release.id)!.kernels.find((k) => k.creationHash === core.kernel.creationHash)!;
    core.leg.kernel = kernelAddress(build, core.kernel);
    const t = decodeTransaction(unhex(core.intent.transaction));
    const index = unhex(hex(t.items[0]!).replaceAll(was.slice(2), core.leg.kernel.slice(2)) as Hex);
    const raw = makeTransaction(t.principal, [index, ...t.items.slice(1)]);
    core.intent.transaction = hex(raw);
    core.leg.txHash = decodeTransaction(raw).hash;
    core.authorization.status = 'verifier_not_in_release';
    core.authorization.accumulateReceipt = { anchor: core.leg.txHash, entries: [] };
    const { block: header, log } = included(core.outcome.created, 'created');
    core.outcome.created = blockOf(callOf(core.leg.kernel, '0x01', Number(core.leg.chainId)), receiptOf(2, [{ address: core.leg.kernel, topics: log.topics.with(0, topic ?? log.topics[0]!), data: hex(log.data) }]), at(header.number, header.timestamp));
    const blocks = [core.outcome.block, core.outcome.created.header].map((h: Hex) => ({ chainId: core.leg.chainId, hash: readHeader(h, 'x').hash }));
    return { answer: { missing: expect.verdict === 'refused' ? [] : ['state'] }, base: null, expect, finality: null, name: 'launch-set/' + name, raw: new TextDecoder().decode(canonical(core)), releaseList: 'test-only-two-releases', require: [], trustedBlocks: blocks };
  });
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
