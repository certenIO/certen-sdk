/** The life of a kernel and the block that ends a leg which did not run (ZKEV1 7.4): its epochs and verifiers, why a leg is dead, and the ends of the target chain's own epochs. */
import { concat, keccak, unhex, ZERO, type Hex } from '../bytes.js';
import type { Core } from '../format.js';
import type { Leg } from '../kernel/derivation.js';
import { need } from '../refusal.js';
import type { BlockName, Session } from '../session.js';
import { isBy, isLater, type Header } from '../target/block.js';

/** The chain whose block time may run back where one of its epochs ends and the next begins. */
const ADIRI = 2017n;
/** An address, and the hash of its code. */
export type Member = readonly [Hex, Hex];
export const NOBODY: Member = ['0x' + '0'.repeat(40), ZERO];
const isNobody = ([who, code]: Member): boolean => who === NOBODY[0] && code === NOBODY[1];
/** This verifier is in the set, by address and by code. */
export const isIn = (set: readonly Member[], [who, code]: Member): boolean => set.some((x) => x[0] === who && x[1] === code);
/** Every verifier of the set is an adapter of the release. */
export const allOurs = (set: readonly Member[], ours: readonly Member[]): boolean => set.every((v) => isNobody(v) || isIn(ours, v));

type Control = Core['outcome']['epochs'][number];
export interface Life {
  /** each epoch of the kernel, and the verifiers during it: four places, in the order of its storage */
  epochs: Hex[];
  sets: Member[][];
  /** the block of its creation, then that of every CONTROL */
  blocks: BlockName[];
  /** how many CONTROLs stand in blocks before D */
  before: number;
}
/** A CONTROL that the file names, the epoch that it leads to, and the four places of the set before and after it. */
export interface Step { control: Control; epoch: Hex; before: readonly Member[]; after: readonly Member[] }
/** The kernel's MAX_VERIFIERS and MAX_OPS. */
const PLACES = 4;
const MAX_OPS = 4;
/** What a chain says of an account that is none, and of one without code. The kernel asks for code, so it takes no verifier with one of these. */
const NO_CODE: readonly Hex[] = [ZERO, keccak(new Uint8Array(0))];
/** What the kernel asks of each verifier that comes, and a file can show. */
function mayCome([who, code]: Member, set: readonly Member[], kernel: Hex): void {
  need(set.every((v) => v[0] !== who), 'epoch_history', 'a verifier is added that was there');
  need(who !== NOBODY[0] && who !== kernel, 'epoch_history', 'the zero address or the kernel itself as a verifier');
  need(!NO_CODE.includes(code), 'epoch_history', 'a verifier with the code hash of an address without code');
}
/** The verifiers that the kernel was made with. No constructor takes another list, so a block that shows one is made up. */
export function launchSet(who: readonly Hex[], codes: readonly Hex[], kernel: Hex): Member[] {
  need(who.length === codes.length, 'epoch_history', 'the launch set does not have one code hash for each verifier');
  need(who.length > 0 && who.length <= PLACES, 'epoch_history', 'a launch set of no verifier, or of more than four');
  const set = who.map((x, i): Member => [x, codes[i]!]);
  set.forEach((v, i) => mayCome(v, set.slice(0, i), kernel));
  return set;
}
export const born = (launch: readonly Member[], created: BlockName): Life => ({ epochs: [ZERO], sets: [[...launch, NOBODY, NOBODY, NOBODY, NOBODY].slice(0, 4)], blocks: [created], before: 0 });

/** The CONTROLs in their order. after null: those up to D, which is `until`. Else those after D, up to W. */
export function replay(controls: readonly Control[], from: Life, after: BlockName | null, until: BlockName, S: Session, kernel: Hex): { life: Life; steps: Step[] } {
  const life: Life = { epochs: [...from.epochs], sets: [...from.sets], blocks: [...from.blocks], before: from.before };
  const steps: Step[] = [];
  for (const x of controls) {
    const before = life.sets.at(-1)!;
    const set = [...before];
    const block: BlockName = { hash: x.blockHash, number: BigInt(x.blockNumber) };
    S.restsOn('a CONTROL', block);
    need(life.blocks.at(-1)!.number <= block.number, 'epoch_history', 'the CONTROLs are not in the order of the chain');
    need(after === null ? isBy(block, until) : isLater(block, after, until), 'epoch_history', 'a CONTROL on the wrong side of the deciding block');
    life.blocks.push(block);
    if (after === null && block.hash !== until.hash) life.before++;
    need(x.changes.length <= MAX_OPS, 'epoch_history', 'more changes than one CONTROL can make');
    for (const y of x.changes) {
      if ('add' in y) {
        mayCome([y.add, y.codeHash], set, kernel);
        const free = set.findIndex(isNobody);
        need(free !== -1, 'epoch_history', 'a fifth verifier');
        set[free] = [y.add, y.codeHash];
      } else {
        const place = set.findIndex((v) => v[0] === y.remove);
        need(place !== -1 && y.remove !== NOBODY[0], 'epoch_history', 'a verifier is removed that was not there');
        set[place] = NOBODY;
      }
    }
    // the kernel wants the verifier that certified a removal to be there after it. Which one that was is in the receipt (9.3)
    need(x.changes.every((y) => 'add' in y) || !set.every(isNobody), 'epoch_history', 'a CONTROL that leaves no verifier');
    const epoch = keccak(concat(unhex(life.epochs.at(-1)!), unhex(x.salt), unhex(x.txHash)));
    life.epochs.push(epoch);
    life.sets.push(set);
    steps.push({ control: x, epoch, before, after: set });
  }
  return { life, steps };
}

export type Reason = NonNullable<Core['outcome']['reason']>;
/** A leg that did not run, as far as the rules about time and epochs ask. */
export interface Dead {
  chain: bigint;
  leg: Pick<Leg, 'epoch' | 'notAfter' | 'afterTx'>;
  /** the time of the leg */
  time: bigint;
  /** the deciding block, and the time of the one before it */
  D: Pick<Header, 'number' | 'hash' | 'timestamp' | 'epoch'>;
  parentTime: bigint;
  reason: Reason;
  /** the file shows that the leg named by afterTx ran */
  afterRan: boolean;
}

export const checkTimes = (d: Pick<Dead, 'chain' | 'D' | 'parentTime'>): void =>
  need(d.parentTime <= d.D.timestamp || (d.chain === ADIRI && d.D.epoch > 0n), 'block_time_invalid', 'the deciding block is older than the block before it');

/** Why the leg can never run after a block with this time, when the kernel has left these epochs. Null: it still can. One block has one answer. */
function why(d: Dead, time: bigint, left: readonly Hex[]): Reason | null {
  if (left.includes(d.leg.epoch)) return 'epoch_moved';
  if (time <= d.leg.notAfter) return null;
  return d.leg.afterTx === ZERO || d.afterRan ? 'window_passed' : 'after_tx_unused';
}

/** The reason is the one at D, and no earlier block had one. */
export function checkReason(d: Dead, life: Life): void {
  const now = why(d, d.D.timestamp, life.epochs.slice(0, -1));
  need(d.reason === now, 'outcome_reason', `the reason at this block is ${now}`);
  need(!d.afterRan || now === 'window_passed', 'outcome_form', 'this reason has no use for `afterRun`');
  const before = why(d, d.parentTime, life.epochs.slice(0, life.before));
  // whether time alone had ended it for good there is judged by checkEnds
  const open = d.chain === ADIRI && now === 'epoch_moved' && before !== 'epoch_moved';
  need(d.parentTime < d.time || life.blocks[0]!.hash === d.D.hash || before === null || open, 'canonical_choice', 'an earlier block decides');
}

type End = Pick<Header, 'number' | 'hash' | 'parent' | 'timestamp' | 'epoch'>;
export interface Ends { before: readonly End[]; after: readonly End[] }

/**
 * Adiri: the deciding block is the lowest in which the leg is dead for good. Time alone ends a leg for good only when the next epoch of the chain starts
 * too late for it as well. Two blocks in a row show the end of an epoch.
 */
export function checkEnds(ends: Ends | null, d: Dead, life: Life, S: Session): void {
  const { D, leg, time, parentTime } = d;
  const tooLate = (t: bigint): boolean => t >= time && t > leg.notAfter;
  const moved = d.reason === 'epoch_moved';
  const here = life.epochs.slice(0, -1).indexOf(leg.epoch);
  /** the block in which the kernel left the leg's epoch */
  const left = here === -1 ? null : life.blocks[here + 1]!.number;
  const first = ends?.before.length === 2 && ends.before[1]!.hash === D.hash;
  const wasUp = moved && life.blocks[0]!.hash !== D.hash && tooLate(parentTime);
  const askBefore = d.chain === ADIRI && D.epoch > 0n && ((left !== null && left < D.number) || wasUp || parentTime > D.timestamp);
  const askAfter = d.chain === ADIRI && (!moved || (wasUp && !first));
  if (!askBefore && !askAfter) {
    need(ends === null, 'epoch_edges', 'nobody asks for the ends of an epoch');
    return;
  }
  if (ends === null) {
    S.unverifiable('epoch_ends', 'epoch_edges_missing', `the ends of the chain's epoch ${D.epoch} are not shown`);
    return;
  }
  for (const [asked, pair, epoch] of [[askAfter, ends.after, D.epoch], [askBefore, ends.before, D.epoch - 1n]] as const) {
    need(pair.length === (asked ? 2 : 0), 'epoch_edges', 'a pair of blocks too many, or one that is missing');
    if (!asked) continue;
    const [a, b] = pair as [End, End];
    need(a.number + 1n === b.number && a.hash === b.parent, 'epoch_edges', 'not two blocks in a row');
    need(a.epoch === epoch && b.epoch === epoch + 1n, 'epoch_edges', `not the end of epoch ${epoch}`);
  }
  need(first || parentTime <= D.timestamp, 'block_time_invalid', 'older than the block before it, inside an epoch');
  if (askAfter) {
    const next = tooLate(ends.after[1]!.timestamp);
    if (moved) need(!next, 'canonical_choice', 'the block before was the end of it');
    else need(next, 'block_time_invalid', 'the leg can still run in the next epoch');
  }
  need(!(first && wasUp && tooLate(D.timestamp)), 'canonical_choice', 'the last block of the epoch before was the end of it');
  if (askBefore && left !== null) {
    const a = ends.before[0]!;
    need(left > a.number || a.timestamp < time, 'canonical_choice', 'the kernel had left the epoch by the last block of the epoch before');
  }
}
