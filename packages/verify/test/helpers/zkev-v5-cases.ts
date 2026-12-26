// Files of payments that P_intent version 5 proves (ZKEV1 5.1, 6.1a, 6.2, 6.5a). No such deployment exists yet, so each is made from a recorded file of version 4:
// the same transaction, kernel and headers, with an invented row of a release list, a call and events of our own, and where a state is needed a trie of our own.
import { ascii, hex, join, keccak, plus, sha256, unhex, word, words, ZERO, type Hex } from '../../src/zk/bytes.js';
import { verifyBothStacks } from '../../src/zk/groth16/index.js';
import { canonical } from '../../src/zk/json.js';
import { abiBytes, abiChains, abiTuple, directProof, PROVE } from '../../src/zk/kernel/abi.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyZkev, type Options, type Verdict } from '../../src/zk/run.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { EVENT, included, readHeader, State } from '../../src/zk/target/block.js';
import { Nodes } from '../../src/zk/target/trie.js';
import { at, blockOf, callOf, receiptOf, type TestLog } from './zkev-byte-cases.js';
import { once, type Load } from './zkev-files.js';
import { nodeSet, rlpOf, storageOf, Trie, withState } from './zkev-trie.js';

export const KOUROU = 131081n; // version 9, level 2
export const A5 = '0x' + 'a5'.repeat(32);
export const B5 = '0x' + 'b5'.repeat(32);
export const OTHER = '0x' + '77'.repeat(20);
const ID5 = sha256(ascii('ZKLC/P_intent/v5'));
export const LEDGER_EVENT = keccak(ascii('IntentLedgerHeader(bytes32,uint64,bytes32,bool)'));
const SELECTOR = keccak(ascii('proveIntent(bytes,uint256[],bytes,bytes)')).slice(0, 10);

/** The anchor's record. null: it holds none. */
export interface RecordAt { flags: bigint; rules: bigint; height?: bigint; index?: bigint; exists?: number; account?: Hex }
export interface Change {
  /** the row for version 5, changed */
  row?: (row: any) => any;
  /** further rows of the release, after it */
  more?: (row: any) => any[];
  /** words of the statement */
  words?: Record<number, Hex | bigint>;
  /** the list in the call; word 5 is its hash unless `words` says otherwise */
  chains?: bigint[];
  /** how the proof came to the chain. A text: the input of a call of the anchor */
  call?: 'wrapped' | ((input: Hex) => Hex);
  /** flags and rules in the event, when they are not those of the statement */
  event?: { flags?: bigint; rules?: bigint };
  logs?: (logs: TestLog[]) => TestLog[];
  /** the last word of the second event. Default: 1, or 0 when the event says other things than the statement */
  first?: bigint;
  /** the later proofs that a state shows: their adapter and the last word of their second event. Default: none */
  later?: { adapter?: Hex; first?: bigint }[];
  /** the event stands in the deciding block, or after it */
  proofAt?: (D: bigint) => bigint;
  /** the records in the states of the file, one for each; for a leg that did not run */
  records?: (RecordAt | null)[];
  /** the last change of the core */
  core?: (core: any) => void;
  /** a stand-in that refuses the proof of the intent */
  badProof?: boolean;
}

/** The real check of both proofs of a step. The proof of an intent of version 5 cannot be made here, so exactly these programs and these proofs count for one. */
export const proveV5 = (good = true): Prove => (a, b, programs) => {
  if (hex(a.publicValues.subarray(0, 32)) !== ID5) return once(a, b, programs);
  const pair = [hex(a.program), hex(b.program), a.proof?.length, b.proof?.length, hex(a.publicValues) === hex(b.publicValues), a.publicValues.length];
  const holds = good && JSON.stringify(pair) === JSON.stringify([A5, B5, 356, 260, true, 544]);
  return (holds ? { holds: true } : { holds: false, reason: 'proof_invalid' }) as ReturnType<typeof verifyBothStacks>;
};

export const v5Row = (row: any): any => {
  const { allowedExecutorVersions: _e, requiredFlags: _f, ...rest } = row;
  return { ...rest, statementVersion: 5, role: 'payments', rules: [{ version: 9, level: 2 }], intentProgramA: A5, intentProgramB: B5 };
};

export function maker(load: Load) {
  const base = (name: string): any => structuredClone(load(`test/fixtures/zk/bases/${name}.json`));
  const lists = [load('spec/release-list.json'), load('test/fixtures/zk/release-lists/test-only-two-releases.json')];

  /** What the file of version 4 reads from a state: every slot of every account, and the codes. */
  const reads = new Map<string, Map<Hex, { code: Hex; slots: Record<Hex, Hex> }>[]>();
  function readsOf(name: string): Map<Hex, { code: Hex; slots: Record<Hex, Hex> }>[] {
    const kept = reads.get(name);
    if (kept !== undefined) return kept;
    const roots = new Map<Hex, Map<Hex, { code: Hex; slots: Record<Hex, Hex> }>>();
    const [slot, account] = [State.prototype.slot, State.prototype.account];
    const place = (root: Hex, address: Hex): { code: Hex; slots: Record<Hex, Hex> } => {
      const here = roots.get(root) ?? roots.set(root, new Map()).get(root)!;
      return here.get(address) ?? here.set(address, { code: '0x', slots: {} }).get(address)!;
    };
    State.prototype.account = function (address) {
      const a = account.call(this, address);
      if (a !== null) place(this.root, address).code = a.code;
      return a;
    };
    State.prototype.slot = function (address, key) {
      return (place(this.root, address).slots[key] = slot.call(this, address, key));
    };
    try {
      const file = base(name);
      verifyZkev(canonical(file), checkReleaseList(lists.find((l) => l.releases.some((r: any) => r.id === file.core.release.id))), { prove: once });
    } finally {
      Object.assign(State.prototype, { slot, account });
    }
    reads.set(name, [...roots.values()]);
    return reads.get(name)!;
  }

  /** A state like the one that the file had, with this record in the anchor. */
  function stateOf(name: string, view: any, anchor: Hex, txHash: Hex, statement: readonly Hex[], record: RecordAt | null, all4: boolean): { block: Hex; nodes: Hex[] } {
    const accounts = structuredClone(readsOf(name)[0]!);
    const first = keccak(unhex(join(txHash, word(0))));
    const s = accounts.get(anchor)!.slots;
    const packed = (r: RecordAt): Hex => word(((BigInt(r.exists ?? 1)) << 192n) | (r.rules << 160n) | (r.flags << 128n) | ((r.index ?? BigInt(statement[10]!)) << 64n) | (r.height ?? BigInt(statement[3]!)));
    [record?.account ?? statement[7]!, statement[9]!, statement[14]!].forEach((v, i) => { s[plus(first, BigInt(i))] = record === null ? ZERO : v; });
    s[plus(first, 3n)] = record === null ? ZERO : packed(record);
    const tries = [...accounts].map(([address, { code, slots }]) => ({ address, code, slots, trie: storageOf(Object.fromEntries(Object.entries(slots).filter(([, v]) => v !== ZERO))) }));
    const world = new Trie(tries.map(({ address, code, trie }) => [address, rlpOf([Uint8Array.of(1), new Uint8Array(), unhex(trie.root), unhex(code)])]));
    const header = readHeader(view.block, 'x');
    const all = nodeSet([...world.all.values(), ...tries.flatMap((t) => [...t.trie.all.values()])]);
    const nodes = new Nodes(all, 'x');
    const st = new State(world.root, nodes);
    // what a verifier reads: of a record that is none, or that the file does not claim, only the word with its flag
    for (const { address, slots } of tries) for (const k of Object.keys(slots)) if (!((record === null || !all4) && address === anchor && k !== plus(first, 3n))) st.slot(address, k);
    const used = (nodes as unknown as { used: Set<Hex> }).used;
    return { block: withState(view.block, header.state, world.root), nodes: all.filter((x) => used.has(keccak(unhex(x)))) };
  }

  /** -> the file and the list that judges it */
  function make(name: string, c: Change = {}): { raw: Uint8Array; list: any; core: any; trusted: { chainId: string; hash: Hex }[]; good: boolean } {
    const file = base(name);
    const core = file.core ?? file;
    const list = structuredClone(lists.find((l) => l.releases.some((r: any) => r.id === core.release.id)));
    const release = list.releases.find((r: any) => r.id === core.release.id);
    const chain = core.leg.chainId;
    const proven = core.authorization.status === 'proven_on_chain';
    const later = file.additions?.find((a: any) => a.kind === 'state');
    const adapter = core.authorization.adapter ?? later.later.proofs[0].adapter;
    const i = release.deployments.findIndex((r: any) => r.chainId === chain && r.adapter === adapter);
    const row = v5Row(release.deployments[i]);
    release.deployments.splice(i, 1, c.row?.(structuredClone(row)) ?? row, ...(c.more?.(structuredClone(row)) ?? []));

    const event = proven ? core.authorization.event : later.later.proofs[0].event;
    const was = included(event, 'x');
    const call = directProof(was.transaction, row.anchor, [PROVE], 608)!;
    const w4 = words(call.publicValues);
    const chains = c.chains ?? [84532n, 11155111n];
    const pv = [ID5, word(5), ...w4.slice(2, 5), sha256(abiChains(chains)), ...w4.slice(6, 11), word(KOUROU), word(13), ZERO, w4[14]!, w4[15]!, w4[16]!];
    for (const [k, v] of Object.entries(c.words ?? {})) pv[Number(k)] = typeof v === 'bigint' ? word(v) : v;
    const said = (flags: bigint, rules: bigint, first: bigint): TestLog[] => [
      { address: row.anchor, topics: [EVENT.proven, was.log.topics[1]!, pv[7]!], data: join(pv[9]!, pv[3]!, pv[10]!, word(flags), word(rules)) },
      { address: row.anchor, topics: [LEDGER_EVENT, was.log.topics[1]!], data: join(pv[16]!, pv[15]!, word(first)) },
    ];
    if (proven) {
      const flags = c.event?.flags ?? BigInt(pv[12]!);
      const rules = c.event?.rules ?? BigInt(pv[11]!);
      const logs = said(flags, rules, c.first ?? (c.event === undefined ? 1n : 0n));
      const input = join(SELECTOR, hex(abiTuple([abiBytes(unhex(join(...pv))), abiChains(chains).subarray(32), abiBytes(call.proofA), abiBytes(call.proofB)])));
      const D = readHeader(core.outcome.block, 'x').number;
      core.authorization.event = blockOf(c.call === 'wrapped' ? callOf(OTHER, '0x01', Number(chain)) : callOf(row.anchor, c.call?.(input) ?? input, Number(chain)),
        receiptOf(2, c.logs?.(logs) ?? logs), at(c.proofAt?.(D) ?? was.block.number, was.block.timestamp));
    }
    if (c.records !== undefined) {
      // the first state is the one that the file had; a second one is that of the deciding block
      const D = readHeader(core.outcome.block, 'x');
      const own = readHeader(later.block, 'x').hash === D.hash;
      Object.assign(later, stateOf(name, later, row.anchor, was.log.topics[1]!, w4, c.records[0]!, proven));
      later.later.proofs = (c.later ?? []).map((x) => ({ adapter: x.adapter ?? row.adapter, event: blockOf(callOf(OTHER, '0x01', Number(chain)), receiptOf(2, said(13n, KOUROU, x.first ?? 1n)), at(was.block.number, was.block.timestamp)) }));
      if (own) core.outcome.block = later.block;
      for (const record of c.records.slice(1)) {
        const more = { ...structuredClone(later), ...stateOf(name, { block: core.outcome.block }, row.anchor, was.log.topics[1]!, w4, record, proven) };
        core.outcome.block = more.block;
        file.additions.push(more);
      }
    }
    core.release.sha256 = sha256(canonical(release));
    c.core?.(core);
    const own = sha256(canonical(core));
    const additions = file.additions?.map((a: any) => ('core' in a ? { ...a, core: own } : a));
    additions?.sort((a: any, b: any) => (a.kind !== b.kind || a.kind !== 'state' ? 0 : a.block < b.block ? -1 : 1));
    const raw = canonical(file.core === undefined ? core : { ...file, core, additions });
    const headers = [core.outcome.block, core.authorization.event?.header, core.outcome.created?.header, ...(additions ?? []).flatMap((a: any) => [a.block, a.event?.header, ...(a.later?.proofs ?? []).map((p: any) => p.event.header)])];
    return { raw, list, core, good: c.badProof !== true, trusted: headers.filter((h) => typeof h === 'string' && h.length > 66).map((h) => ({ chainId: chain, hash: readHeader(h, 'x').hash })) };
  }
  /** a file of version 4 as it was, judged by a list in which its adapter has another row */
  function old(name: string, row: (r: any) => any): ReturnType<typeof make> {
    const core = base(name);
    const list = structuredClone(lists.find((l) => l.releases.some((r: any) => r.id === core.release.id)));
    const release = list.releases.find((r: any) => r.id === core.release.id);
    release.deployments = release.deployments.map((r: any) => (r.chainId === core.leg.chainId && r.adapter === core.authorization.adapter ? row(r) : r));
    core.release.sha256 = sha256(canonical(release));
    return { raw: canonical(core), list, core, good: true, trusted: [core.outcome.block, core.authorization.event.header].map((h) => ({ chainId: core.leg.chainId, hash: readHeader(h, 'x').hash })) };
  }
  const judge = (m: ReturnType<typeof make>, o: Options = {}): Verdict => verifyZkev(m.raw, checkReleaseList(m.list), { prove: proveV5(m.good), trustedBlocks: m.trusted, ...o });
  return { make, old, judge };
}

/** One file: its name, what a verifier has to say, and how it is made. `trust` names the lines that it must have of those that only version 5 can bring. */
export interface V5Case { name: string; base: string; change?: Change; want: string; trust?: string[] }
const RUN = 'executed-7c69d584';
const CONTROL = 'executed-control-cff7de37';
const NOT_RUN = 'not-executed-window-cfdc0555';
const LATER = 'not-executed-proven-after-the-block-cfdc0555';
const [WRAPPED, OPEN] = ['proof_checked_by_contract', 'rules_not_examined'];
const LISTED = { flags: 13n, rules: KOUROU };
const id = (v: number): Hex => sha256(ascii(`ZKLC/P_intent/v${v}`));
const role = (r: any): any => ({ ...r, role: 'control' });
const pairs = (...l: [number, number][]) => (r: any): any => ({ ...r, rules: l.map(([version, level]) => ({ version, level })) });
const both = (...f: ((r: any) => any)[]) => (r: any): any => f.reduce((x, g) => g(x), r);
const rules = (version: number, level: number): bigint => BigInt(version) + 65536n * BigInt(level);
const data = (i: number, f: (d: Hex) => Hex) => (l: TestLog[]): TestLog[] => l.map((x, k) => (k === i ? { ...x, data: f(x.data) } : x));
const addWord = (k: number, v = 1n) => (d: Hex): Hex => join(...words(unhex(d)).map((w, i) => (i === k ? word(BigInt(w) + v) : w)));
const HERE = 84532n;

export function v5Cases(): V5Case[] {
  const out: V5Case[] = [];
  const add = (base: string) => (name: string, want: string, change: Change = {}, trust: string[] = []): void => void out.push({ name, base, want, change, trust });
  const [run, control, dead] = [RUN, CONTROL, NOT_RUN].map(add) as [ReturnType<typeof add>, ReturnType<typeof add>, ReturnType<typeof add>];

  // ---- the words (6.1a), each with its near miss
  run('a payment through adapter A', 'verified');
  for (const v of [1, 2, 3, 4]) run(`word 0: version ${v}`, 'refused statement_version', { words: { 0: id(v) } });
  run('word 0: version 6', 'refused statement_id', { words: { 0: id(6) } });
  for (const v of [4n, 6n]) run(`word 1: guest version ${v}`, 'refused guest_version', { words: { 1: v } });
  run('word 2: another partition', 'refused chain_id_hash', { words: { 2: word(1) } });
  run('word 3: another height', 'refused step_chain_gap', { words: { 3: 20027325n } });
  run('word 3: the lowest height that the adapter takes', 'verified', { row: (r) => ({ ...r, minHeaderHeight: '20027324' }) });
  run('word 3: one below it', 'refused header_height', { row: (r) => ({ ...r, minHeaderHeight: '20027325' }) });
  run('word 4: another hash', 'refused header_hash', { words: { 4: word(1) } });
  run('word 5: one chain', 'verified', { chains: [HERE] });
  run('word 5: 32 chains', 'verified', { chains: Array.from({ length: 32 }, (_, i) => HERE + BigInt(i)) });
  run('word 5: 33 chains', 'refused statement_chain', { chains: Array.from({ length: 33 }, (_, i) => HERE + BigInt(i)) });
  run('word 5: no chain', 'refused statement_chain', { chains: [] });
  run('word 5: without this chain', 'refused statement_chain', { chains: [HERE - 1n, HERE + 1n] });
  run('word 5: the chains fall', 'refused statement_chain', { chains: [HERE + 1n, HERE] });
  run('word 5: a chain twice', 'refused statement_chain', { chains: [HERE, HERE] });
  run('word 5: the hash of another list', 'refused statement_chain', { words: { 5: sha256(abiChains([HERE])) } });
  run('word 5: the chain itself, as in version 4', 'refused statement_chain', { chains: [HERE], words: { 5: HERE } });
  run('word 6: another anchor', 'refused statement_anchor', { words: { 6: word(OTHER) } });
  run('word 7: another account', 'refused statement_account', { words: { 7: word(1) } });
  run('word 8: another transaction', 'refused statement_tx', { words: { 8: word(1) } });
  run('word 9: another entry', 'refused leaf_mismatch', { words: { 9: word(1) } });
  run('word 10: at its highest', 'verified', { words: { 10: 2n ** 64n - 1n } });
  run('word 10: above', 'refused statement_range', { words: { 10: 2n ** 64n } });
  run('word 11: another listed pair', 'verified', { words: { 11: rules(10, 0) }, row: pairs([9, 2], [10, 0]) });
  run('word 11: the level above the listed one', 'refused executor_version', { words: { 11: rules(9, 3) } });
  run('word 11: the version above the listed one', 'refused executor_version', { words: { 11: rules(10, 2) } });
  run('word 11: below the lowest pair, by its level', 'refused executor_version', { words: { 11: rules(9, 1) } });
  run('word 11: below the lowest pair, by its version, with a higher level', 'refused executor_version', { words: { 11: rules(9, 7) }, row: both(role, pairs([10, 0])) });
  run('word 11: the bare version, as in version 4', 'refused executor_version', { words: { 11: 9n } });
  run('word 11: no rules recorded', 'refused executor_version', { words: { 11: 0n } });
  run('word 11: more than 32 bits', 'refused executor_version', { words: { 11: KOUROU + (1n << 32n) } });
  for (const bit of [1n, 4n, 6n, 255n]) run(`word 12: flag ${bit}`, 'refused flags_unknown', { words: { 12: 13n | (1n << bit) } });
  run('word 12: the results are missing', 'refused flags_required', { words: { 12: 12n } });
  run('word 12: no authority of its own', 'refused flags_required', { words: { 12: 9n } });
  run('word 12: no URL of a kernel', 'refused flags_required', { words: { 12: 5n } });
  run('word 12: fields that nobody read', 'refused unknown_fields', { words: { 12: 45n } });
  run('word 13', 'refused statement_range', { words: { 13: 1n } });
  run('word 14: another account id', 'refused statement_account', { words: { 14: word(1) } });
  run('word 15: another hash of the ledger header', 'refused header_hash', { words: { 15: word(1) } });
  run('word 16: a ledger header that no step reaches', 'refused step_chain_gap', { words: { 16: 20027325n } });
  run('word 16: above 64 bits', 'refused header_height', { words: { 16: 2n ** 64n } });

  // ---- direct and wrapped (6.2)
  run('through another contract', 'verified', { call: 'wrapped' }, [WRAPPED]);
  run('a byte after the arguments', 'verified', { call: (x) => join(x, '0x00') }, [WRAPPED]);
  run('another function of the anchor', 'verified', { call: (x) => join('0x00000000', `0x${x.slice(10)}`) }, [WRAPPED]);
  run('an offset that leads elsewhere', 'verified', { call: (x) => join(x.slice(0, 10), word(160), `0x${x.slice(74)}`) }, [WRAPPED]);
  run('a count of chains that the input cannot hold', 'verified', { call: (x) => { const at = 10 + 64 * (4 + 1 + 17); return `${x.slice(0, at)}${'f'.repeat(64)}${x.slice(at + 64)}`; } }, [WRAPPED]);
  run('through another contract, another level', 'refused executor_version', { call: 'wrapped', words: { 11: rules(9, 3) } });
  run('through another contract, another header', 'refused header_hash', { call: 'wrapped', words: { 15: word(1) } });
  run('a proof that does not hold', 'refused proof_invalid', { badProof: true });
  run('a proof for other programs', 'refused proof_invalid', { row: (r) => ({ ...r, intentProgramA: word(0xa6) }) });
  run('proofs that nobody checked: the call is not direct', 'verified', { call: 'wrapped', badProof: true }, [WRAPPED]);

  // ---- the two events
  run('the event of the ledger header is missing', 'refused intent_proven_log', { logs: (l) => l.slice(0, 1) });
  run('the event of version 4 in its place', 'refused intent_proven_log', { logs: ([a, b]) => [a!, { ...b!, topics: b!.topics.with(0, EVENT.ledger), data: join(...words(unhex(b!.data)).slice(0, 2), ...words(unhex(b!.data)).slice(0, 2)) }] });
  run('the event of version 4 with 64 bytes', 'refused intent_proven_log', { logs: ([a, b]) => [a!, { ...b!, topics: b!.topics.with(0, EVENT.ledger) }] });
  run('its event with 128 bytes', 'refused intent_proven_log', { logs: data(1, (d) => join(d, word(1))) });
  run('its event with 64 bytes, without the word that says which proof was the first', 'refused intent_proven_log', { logs: data(1, (d) => join(...words(unhex(d)).slice(0, 2))) });
  run('its last word is 2', 'refused intent_proven_log', { first: 2n });
  run('a proof after the first one, with the record that it says', 'verified', { first: 0n });
  run('its event from another contract', 'refused intent_proven_log', { logs: ([a, b]) => [a!, { ...b!, address: OTHER }] });
  run('its event for another transaction', 'refused intent_proven_log', { logs: ([a, b]) => [a!, { ...b!, topics: b!.topics.with(1, word(1)) }] });
  for (const [k, what] of ['the entry', 'the height', 'the place', 'the flags', 'the rules'].entries()) run(`the first event has another word for ${what}`, 'refused intent_proven_log', { logs: data(0, addWord(k)) });
  for (const [k, what] of ['height', 'hash'].entries()) run(`its event has another ${what}`, 'refused intent_proven_log', { logs: data(1, addWord(k)) });
  run('the proof after the deciding block', 'refused intent_proven_log', { proofAt: (D) => D + 1n });

  // ---- a record that more than one proof made
  run('a proof without the results, after one with them that left fields unread', 'verified', { words: { 12: 12n }, event: { flags: 13n } }, [WRAPPED]);
  run('a proof with the results that left fields unread, after a whole one', 'verified', { words: { 12: 45n, 11: rules(9, 3) }, event: { flags: 13n, rules: KOUROU } }, [WRAPPED]);
  run('the first proof, and the event says more than it', 'refused intent_proven_log', { words: { 12: 12n }, event: { flags: 13n }, first: 1n });
  run('results in the statement and not in the record', 'refused intent_proven_log', { event: { flags: 12n } });
  run('unread fields in the record and not in the statement', 'refused intent_proven_log', { event: { flags: 45n } });
  run('a whole proof, and other rules in the record', 'refused intent_proven_log', { words: { 11: rules(9, 3) }, event: { rules: KOUROU } });
  run('a proof with neither results nor all fields, which can bring nothing', 'refused intent_proven_log', { words: { 12: 44n }, event: { flags: 13n } });
  run('a flag of the account that the statement lacks', 'refused intent_proven_log', { words: { 12: 9n }, event: { flags: 13n } });
  control('results in the record that neither proof has', 'refused intent_proven_log', { row: role, words: { 12: 44n }, event: { flags: 45n } });
  control('unread fields, and other rules in the record', 'refused intent_proven_log', { row: role, words: { 12: 45n }, event: { rules: rules(9, 3) } });

  // ---- adapter A and adapter C (6.5a)
  control('a CONTROL through adapter A', 'verified');
  control('a CONTROL through adapter A under other rules', 'refused executor_version', { words: { 11: rules(9, 3) } });
  control('a CONTROL through adapter C under rules that are not listed', 'verified', { row: role, words: { 11: rules(9, 3) } }, [OPEN]);
  control('a CONTROL through adapter C, no rules recorded', 'verified', { row: role, words: { 11: 0n } }, [OPEN]);
  control('a CONTROL through adapter C with fields that nobody read', 'verified', { row: role, words: { 12: 45n } }, [OPEN]);
  control('a CONTROL through adapter C without the results', 'verified', { row: role, words: { 12: 12n } }, [OPEN]);
  control('a CONTROL through adapter C, wrapped', 'verified', { row: role, words: { 11: 0n }, call: 'wrapped' }, [WRAPPED, OPEN]);
  control('a CONTROL through adapter C with a record that adapter A takes', 'refused adapter_role', { row: role });
  control('a CONTROL through adapter C below the lowest rules', 'refused executor_version', { row: role, words: { 11: rules(9, 1) } });
  control('a CONTROL through adapter C without an authority of its own', 'refused flags_required', { row: role, words: { 11: 0n, 12: 9n } });
  run('a payment through adapter C under rules that are not listed', 'refused adapter_role', { row: role, words: { 11: rules(9, 3) } });
  run('a payment through adapter C', 'refused adapter_role', { row: role });
  run('both adapters in the release', 'verified', { more: (r) => [{ ...r, adapter: OTHER, role: 'control' }] });

  // ---- a leg that did not run, and the state of the anchor (9.2)
  dead('a payment that was proven and did not run', 'verified', { records: [LISTED] });
  dead('a later proof, for a leg that did not run', 'refused intent_proven_log', { records: [LISTED], first: 0n });
  dead('the anchor holds no record', 'refused anchor_record', { records: [null] });
  dead('the byte that says it exists is 2', 'refused anchor_record', { records: [{ ...LISTED, exists: 2 }] });
  dead('a record of another height', 'refused anchor_record', { records: [{ ...LISTED, height: 1n }] });
  dead('a record of another place', 'refused anchor_record', { records: [{ ...LISTED, index: 99n }] });
  dead('a record of another account', 'refused anchor_record', { records: [{ ...LISTED, account: word(1) }] });
  dead('a record under other rules', 'refused anchor_record', { records: [{ ...LISTED, rules: rules(9, 3) }] });
  dead('a record that lost the results', 'refused anchor_record', { records: [{ ...LISTED, flags: 12n }] });
  dead('a record that lost a flag of the account', 'refused anchor_record', { records: [{ ...LISTED, flags: 9n }] });
  dead('a record that now has unread fields', 'refused anchor_record', { records: [{ ...LISTED, flags: 45n }] });
  dead('results came later', 'verified', { words: { 12: 12n }, records: [LISTED] }, [OPEN]);
  dead('a whole proof came later and settled the rules', 'verified', { words: { 12: 45n, 11: rules(9, 3) }, records: [LISTED] }, [OPEN]);
  dead('unread fields, and other rules later', 'refused anchor_record', { words: { 12: 45n, 11: rules(9, 3) }, records: [{ flags: 45n, rules: KOUROU }] });
  dead('a payment under rules that are not listed: it was proven, and no adapter had to take it', 'verified', { words: { 11: rules(9, 3) }, records: [{ ...LISTED, rules: rules(9, 3) }] }, [OPEN]);
  dead('without the flags that only the adapter asks for', 'verified', { words: { 12: 1n }, records: [{ ...LISTED, flags: 1n }] });
  dead('below the lowest rules, which no anchor records', 'refused executor_version', { words: { 11: rules(9, 1) }, records: [{ ...LISTED, rules: rules(9, 1) }] });
  dead('a header below the floor of the adapter', 'verified', { row: (r) => ({ ...r, minHeaderHeight: '19210665' }), records: [LISTED] });
  const late = add(LATER);
  late('a record, and the first proof stands after the deciding block', 'verified', { records: [LISTED], later: [{}] });
  late('a record, and no event', 'refused proof_event_missing', { records: [LISTED] });
  late('a record, and an event that is not the first', 'refused state_events', { records: [LISTED], later: [{ first: 0n }] });
  late('a record, and an event whose last word is 2', 'refused state_events', { records: [LISTED], later: [{ first: 2n }] });
  late('a record, and the event of another adapter', 'refused proof_event_missing', { records: [LISTED], later: [{ adapter: OTHER }] });
  late('an event that no record asks for', 'refused state_events', { records: [null], later: [{}] });
  late('no record', 'verified', { records: [null] });
  return out;
}
