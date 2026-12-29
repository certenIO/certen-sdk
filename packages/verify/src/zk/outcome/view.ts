/** What a block W at or after the deciding one says of a leg that did not run (ZKEV1 7.4, 9.2, 9.3 and annex A.6): the kernel, the anchor and the light client under its state root. */
import { big, hex, join, keccak, plus, tail20, unhex, word, ZERO, type Hex } from '../bytes.js';
import type { AdditionOf, Core, Inclusion } from '../format.js';
import type { LegFacts, ProofFacts } from '../leg.js';
import { canonicalText } from '../json.js';
import { Malformed, need, Refusal } from '../refusal.js';
import { isV5, type Row } from '../release.js';
import type { Session } from '../session.js';
import { mayBecome } from '../statement/statement.js';
import { EVENT, firstProof, included, isBy, isLater, ofChain, readHeader, State, type Found, type Header, type Log } from '../target/block.js';
import { MissingNode, Nodes } from '../target/trie.js';
import { NOBODY, replay, type Ends, type Life, type Member, type Step } from './history.js';

/** A fact is null when a node that it needs is not in the file. */
type Kernel = { code: Hex | null; epoch: Hex | null; used: Hex | null; set: (readonly [Hex | null, Hex | null])[] };
export interface View {
  W: Header;
  ends: Ends | null;
  state: State;
  later: AdditionOf<'state'>['later'];
  /** no node was missing so far */
  whole: boolean;
}

/** An addition `state`. */
export function openView(add: AdditionOf<'state'>, D: Header, S: Session): View {
  const W = readHeader(add.block, 'state.block');
  S.restsOn('the block of the state', W);
  need(W.number > D.number || W.hash === D.hash, 'state_before_block', 'a block before the deciding one, or another with its number');
  const read = (list: readonly Hex[]): Header[] => list.map((x) => readHeader(x, 'state.epochEnds'));
  const ends = add.epochEnds && { before: read(add.epochEnds.before), after: read(add.epochEnds.after) };
  if (ends !== null) for (const x of [...ends.before, ...ends.after]) S.restsOn("an end of the chain's epoch", x);
  return { W, ends, state: new State(W.state, new Nodes(add.nodes, 'state')), later: add.later, whole: true };
}

/** One fact from the state of W. When a node is missing the check says so, and the others go on. */
function look<T>(v: View, S: Session, check: string, f: (st: State) => T): T | null {
  try {
    return f(v.state);
  } catch (e) {
    if (e instanceof Malformed) throw new Refusal('state_form', `${check}: ${e.message}`);
    if (!(e instanceof MissingNode)) throw e;
    v.whole = false;
    S.unverifiable(check, 'state', `no node ${e.message}`);
    return null;
  }
}
const codeOf = (st: State, address: Hex): Hex => st.account(address)?.code ?? '0x';
/** The place of a hash in the kernel's `used` (slot 12). */
const usedSlot = (kind: number, txHash: Hex): Hex => keccak(unhex(join(keccak(unhex(join(word(kind), txHash))), word(12))));
/** A fact that the state shows is this one. */
const fits = <T>(shown: T | null, expected: T): boolean => shown === null || shown === expected;

/** The kernel's code from the release, with its two account ids in their places. */
export function kernelCode(f: LegFacts, ids: readonly [Hex, Hex]): Hex {
  const code = unhex(f.build.runtimeCode);
  [f.build.principalHashOffsets, f.build.controlHashOffsets].forEach((places, i) => places.forEach((at) => code.set(unhex(ids[i]!), at)));
  return keccak(code);
}

/** The CONTROLs by D and those up to W lead to the epoch and to the four places that the kernel holds at W. */
export function checkHistory(v: View, life: Life, code: Hex, f: LegFacts, D: Header, S: Session): { kernel: Kernel; steps: Step[] } {
  const { leg } = f;
  const slot = (key: Hex): Hex | null => look(v, S, 'kernel_state', (st) => st.slot(leg.kernel, key));
  const [has, epoch, used] = [look(v, S, 'kernel_state', (st) => codeOf(st, leg.kernel)), slot(word(1)), slot(usedSlot(leg.kind, f.intent.hash))];
  const [a, b, c, d, ...codes] = [2, 3, 4, 5, 6, 7, 8, 9].map((i) => slot(word(i))) as [Hex | null, Hex | null, Hex | null, Hex | null, ...(Hex | null)[]];
  const kernel: Kernel = { code: has, epoch, used, set: [a, b, c, d].map((x, i) => [x && tail20(x), codes[i]!] as const) };
  need(fits(kernel.code, code), 'kernel_code', 'no code, or other code');
  const { life: end, steps } = replay(v.later.epochs, life, D, v.W, S, leg.kernel);
  for (const x of [v.later.afterRun, v.later.legRun, ...v.later.proofs.map((p) => p.event)]) {
    need(x === null || isLater(readHeader(x.header, 'a later event'), D, v.W), 'epoch_history', 'an event on the wrong side of the deciding block');
  }
  need(fits(kernel.epoch, end.epochs.at(-1)!), 'epoch_history', 'the history ends at another epoch');
  const set = end.sets.at(-1)!;
  need(kernel.set.every(([who, hash], i) => fits(who, set[i]![0]) && fits(hash, set[i]![1])), 'epoch_history', 'the history ends at another verifier set');
  return { kernel, steps };
}
/** The verifiers that the state shows whole. */
export const shownMembers = (k: Kernel): Member[] => k.set.filter((x): x is Member => !x.includes(null));

/** An event of this kernel, and what its receipt holds. */
function kernelLog(event: Inclusion, where: string, reason: string, topic0: Hex, topics: number, f: LegFacts): Found {
  const x = included(event, where);
  need(x.log.address === f.leg.kernel && x.log.topics[0] === topic0 && x.log.topics.length === topics, reason, `${where}: not this event of this kernel`);
  ofChain(x.transaction, f.chain, where);
  return x;
}
export function checkCreated(event: Inclusion, f: LegFacts, D: Header, S: Session): Header {
  const { block } = kernelLog(event, "the kernel's creation", 'created_log', EVENT.created, 1, f);
  S.restsOn("the kernel's creation", block);
  need(isBy(block, D), 'kernel_not_created', 'the kernel is younger than the deciding block');
  return block;
}
/** The kernel's `Executed` for this hash. -> its block and its leaf */
function runOf(event: Inclusion, where: string, txHash: Hex, reason: string, f: LegFacts, S: Session): { block: Header; leaf: Hex } {
  const { block, log } = kernelLog(event, where, reason, EVENT.executed, 3, f);
  S.restsOn(where, block);
  need(log.topics[1] === txHash, reason, 'another transaction');
  return { block, leaf: hex(log.data.subarray(0, 32)) };
}

/** The kernel's changes of its verifiers since the CONTROL, or the creation, before this one in the same transaction. */
function changesBefore(logs: readonly Log[], kernel: Hex): ({ add: Hex; codeHash: Hex } | { remove: Hex })[] {
  const mine = logs.filter((y) => y.address === kernel);
  const since = mine.map((y) => y.topics[0] === EVENT.control || y.topics[0] === EVENT.created).lastIndexOf(true);
  return mine.slice(since + 1).filter((y) => y.topics[0] === EVENT.added || y.topics[0] === EVENT.removed).map((y) => {
    const added = y.topics[0] === EVENT.added;
    need(y.topics.length === 2 && y.data.length === (added ? 32 : 0), 'control_receipt', 'a change of another form');
    const who = tail20(y.topics[1]!);
    return added ? { add: who, codeHash: hex(y.data) } : { remove: who };
  });
}
/** 9.3: one receipt for each CONTROL that the file names. all: nothing is missing that could name another one. -> the leaf of each, by its hash */
export function checkControls(files: readonly AdditionOf<'control'>[], wanted: readonly Step[], f: LegFacts, all: boolean, S: Session): Map<Hex, Hex> {
  const have = new Map<Hex, Found & { changes: object[] }>();
  for (const { event } of files) {
    const x = kernelLog(event, 'the receipt of a CONTROL', 'control_receipt', EVENT.control, 3, f);
    need(!have.has(x.log.topics[1]!), 'control_receipt', 'two files for one CONTROL');
    have.set(x.log.topics[1]!, { ...x, changes: changesBefore(x.logs.slice(0, event.logIndex), f.leg.kernel) });
  }
  const leaves = new Map<Hex, Hex>();
  for (const { control: x, epoch, before, after } of wanted) {
    const got = have.get(x.txHash);
    if (got === undefined) {
      S.unverifiable('control_receipt', 'control_receipt_missing', `no file for the CONTROL ${x.txHash}`);
      continue;
    }
    need(got.block.hash === x.blockHash && got.block.number === BigInt(x.blockNumber), 'control_receipt', 'from another block than the core names');
    S.restsOn('a CONTROL', got.block);
    need(hex(got.log.data.subarray(32)) === epoch, 'control_receipt', 'the CONTROL leads to another epoch');
    need(canonicalText(got.changes) === canonicalText(x.changes), 'control_receipt', 'other changes of the verifiers, or in another order');
    // the verifier that the kernel asked: one that it had, and still has after a removal
    const asked = (set: readonly Member[]): boolean => set.some(([who]) => who !== NOBODY[0] && word(who) === got.log.topics[2]);
    need(asked(before), 'control_receipt', 'certified by none of the verifiers before it');
    need(x.changes.every((y) => 'add' in y) || asked(after), 'control_receipt', 'a removal certified by a verifier that is gone after it');
    leaves.set(x.txHash, hex(got.log.data.subarray(0, 32)));
  }
  need(!all || [...have.keys()].every((h) => wanted.some((x) => x.control.txHash === h)), 'control_receipt', 'a file that no CONTROL in the core or the state asks for');
  return leaves;
}

/** The leg's own replay slot at W. Another verifier of the kernel can use the same hash for something else, after D. */
export function checkUnused(v: View, kernel: Kernel, f: LegFacts, leaves: ReadonlyMap<Hex, Hex>, S: Session): void {
  const { legRun, epochs } = v.later;
  const isControl = f.leg.kind === 2;
  need(legRun === null || !isControl, 'state_events', 'a later CONTROL is in `epochs`, not in `legRun`');
  const shown = legRun !== null || (isControl && epochs.some((x) => x.txHash === f.intent.hash));
  if (kernel.used !== null) {
    need(kernel.used === ZERO || shown, 'replay_slot_set', 'the leg ran');
    need(kernel.used === word(1) || !shown, 'replay_slot_set', 'a run is shown, and the state does not hold the hash as used');
  }
  const other = legRun === null ? (isControl ? leaves.get(f.intent.hash) : undefined) : runOf(legRun, 'a later run of the same hash', f.intent.hash, 'state_events', f, S).leaf;
  need(other !== f.leaf, 'replay_slot_set', 'the leg itself ran');
}

/** Whether the leg named by afterTx had run by D: its slot in the state of W, and the one event that set it. */
export function checkAfter(out: Core['outcome'], views: readonly View[], f: LegFacts, D: Header, S: Session): void {
  const T = 'after_tx_unproven';
  const { afterTx, kernel } = f.leg;
  const run = (event: Inclusion): Header => runOf(event, 'the run of afterTx', afterTx, T, f, S).block;
  const asks = out.reason !== 'epoch_moved' && afterTx !== ZERO;
  if (out.afterRun !== null) need(isBy(run(out.afterRun), D), T, 'after the deciding block');
  for (const v of views) {
    const later = v.later.afterRun;
    need(asks || later === null, 'state_events', 'no use for `afterRun`');
    if (asks) {
      const ran = look(v, S, 'after_tx', (st) => st.slot(kernel, usedSlot(1, afterTx)));
      need(fits(ran, word(Number(out.afterRun !== null) + Number(later !== null))), T, 'the slot and the events shown disagree');
    }
    if (later !== null) run(later);
  }
}

/** Flag byte, height, index, flags and executor of the anchor's record for this hash. A record whose flag byte is not 1 is none, whatever else is there. */
function recordHead(v: View, row: Row, txHash: Hex, S: Session): { exists: boolean; height: bigint; index: bigint; flags: bigint; executor: bigint } | null {
  const s = look(v, S, 'anchor_state', (st) => unhex(st.slot(row.anchor, plus(recordBase(txHash), 3n))));
  return s && { exists: s[7] === 1, height: big(s.subarray(24)), index: big(s.subarray(16, 24)), flags: big(s.subarray(12, 16)), executor: big(s.subarray(8, 12)) };
}
const recordBase = (txHash: Hex): Hex => keccak(unhex(join(txHash, word(0))));

/**
 * 6.5: the first row of the kernel's set whose anchor held a record by D. A record made after D is shown as such, by its first event. The two
 * adapters of version 5 have one anchor, so one event: it stands for the first of them.
 */
export function checkRecords(v: View, adapter: Hex | null, rows: readonly Row[], f: LegFacts, S: Session): void {
  const claimed = rows.find((r) => r.adapter === adapter);
  const left = [...v.later.proofs];
  const seen = new Set<Hex>();
  for (const r of rows) {
    if (r.adapter === adapter) break; // checkAnchored compares it
    const head = recordHead(v, r, f.intent.hash, S);
    if (head === null && left[0]?.adapter === r.adapter) left.shift(); // whether the anchor asks for this event is not shown
    if (!head?.exists) continue;
    if (isV5(r)) {
      need(r.anchor !== claimed?.anchor, 'canonical_choice', 'an adapter before this one has the same anchor');
      if (seen.has(r.anchor)) continue;
      seen.add(r.anchor);
    }
    const next = left.shift();
    need(next?.adapter === r.adapter, 'proof_event_missing', 'an anchor holds a record, and its first event is not shown');
    need(firstProof(next.event, r, f.intent.hash, f.chain, 'state_events', S).first, 'state_events', 'not the first proof');
    need(r.anchor !== claimed?.anchor, 'canonical_choice', 'an adapter before this one has the same anchor');
  }
  need(!v.whole || left.length === 0, 'state_events', 'a proof that no record asks for');
}

/** 6.4 and 6.5 at W: the anchor's record is the statement, and the light client holds the headers that the steps lead to. */
export function checkAnchored(v: View, p: ProofFacts, time: string, row: Row, f: LegFacts, S: Session): void {
  const base = recordBase(f.intent.hash);
  const rec = recordHead(v, row, f.intent.hash, S);
  const code = look(v, S, 'anchor_state', (st) => codeOf(st, row.anchor));
  need(fits(code, row.anchorCodeHash), 'anchor_code');
  need(rec?.exists !== false, 'anchor_record', 'none');
  const [account, commitment, id] = [0n, 1n, 2n].map((i) => look(v, S, 'anchor_state', (st) => st.slot(row.anchor, plus(base, i)))) as [Hex | null, Hex | null, Hex | null];
  const { pv } = p;
  need(fits(account, pv[7]!) && fits(commitment, pv[9]!) && fits(id, f.accountId), 'anchor_record', 'account or commitment');
  if (rec !== null) {
    const n = (i: number): bigint => BigInt(pv[i]!);
    need(rec.height === n(3) && rec.index === n(10) && (isV5(row) || rec.executor === n(11)), 'anchor_record', 'height, index or executor');
    if (isV5(row)) need(mayBecome(p.record, { flags: rec.flags, rules: rec.executor }), 'anchor_record', 'flags or rules');
    if (isV5(row)) need(fits(look(v, S, 'anchor_state', (st) => st.slot(row.anchor, plus(base, 4n))), word(BigInt(time))), 'anchor_record', 'the time of its header');
    else need((rec.flags & n(12)) === n(12) && ((rec.flags ^ n(12)) & ~17n) === 0n, 'anchor_record', 'flags');
  }

  const lc = row.lightClient;
  const client = look(v, S, 'header_state', (st) => codeOf(st, lc));
  const heights = p.heights.map(([h]) => h);
  const held = new Map(heights.map((h) => {
    const at = keccak(unhex(join(word(h), word(3))));
    const slot = (i: bigint): Hex | null => look(v, S, 'header_state', (st) => st.slot(lc, plus(at, i)));
    const hash = slot(0n);
    if (hash === ZERO) return [h, null] as const;
    const [next, time] = [slot(1n), slot(2n)];
    return [h, { hash, next, seconds: time && big(unhex(time).subarray(24)), nanos: time && big(unhex(time).subarray(20, 24)) }] as const;
  }));
  need(fits(client, row.lightClientCodeHash), 'light_client_code');
  for (const h of heights) {
    const x = held.get(h)!;
    need(x !== null, 'header_anchored', `the light client has no header ${h}`);
    const known = p.heads?.get(h);
    need(known === undefined || (fits(x.hash, known.hash) && fits(x.next, known.next) && fits(x.seconds as bigint | null, known.seconds) && fits(x.nanos as bigint | null, known.nanos)), 'header_fork', `height ${h}`);
  }
  if (p.heads !== null && v.whole) S.ok('anchored', 'the light client holds these headers');
}
