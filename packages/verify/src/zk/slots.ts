/** The storage slots that a `slots` addition shows (ZKEV1 9.8), and what the caller expects of them. */
import type { Hex } from './bytes.js';
import type { AdditionOf } from './format.js';
import { need } from './refusal.js';
import type { Session } from './session.js';
import { named, State, type Header } from './target/block.js';
import { Nodes } from './target/trie.js';

/** How many slots one addition may name. A question to the outcome worker has 16 at most. */
export const MAX_SLOTS = 1024;

/** What a storage slot has to hold after the block in which the leg ran, by your own record. Hex with 0x: 20 bytes, 32 bytes, 32 bytes. */
export interface ExpectedSlot { account: string; slot: string; value: string }
/**
 * `met`: the slot holds that value after the whole deciding block. `not_met`: it holds `found`. `not_shown`: this answer does not say what it holds, and `why`
 * says why. That is never a zero: a slot that was never written is shown as zero, by a proof.
 */
export interface SlotAnswer { account: Hex; slot: Hex; value: Hex; result: 'met' | 'not_met' | 'not_shown'; /** with `not_met` */ found?: Hex; /** with `not_shown` */ why?: NotShown }
export type NotShown = 'not_verified' | 'not_given' | 'nodes_missing';

/** What the caller expects, in the letters of the file. A RangeError when it is in no form: it is his mistake, and says nothing about the file. */
export function expectedSlots(asked: readonly ExpectedSlot[]): ExpectedSlot[] {
  if (!Array.isArray(asked)) throw new RangeError('expectedState is a list of { account, slot, value }');
  return asked.map((x: Partial<ExpectedSlot> | null) => {
    const part = (name: 'account' | 'slot' | 'value', size: number): Hex => {
      const v = x?.[name];
      if (typeof v !== 'string' || !new RegExp(`^0x[0-9a-fA-F]{${2 * size}}$`).test(v)) throw new RangeError(`${name} of an expected slot needs 0x and ${2 * size} hex digits`);
      return v.toLowerCase();
    };
    return { account: part('account', 20), slot: part('slot', 32), value: part('value', 32) };
  });
}

/** The order and the size of a `slots` addition: accounts ascending, in each its slots ascending, none twice and none empty. */
export function shapeOfSlots(x: AdditionOf<'slots'>): void {
  need(x.accounts.reduce((n, a) => n + a.slots.length, 0) <= MAX_SLOTS, 'too_large', 'slots');
  const rising = (l: readonly Hex[]): boolean => l.length > 0 && l.every((v, i) => i === 0 || v > l[i - 1]!);
  need(rising(x.accounts.map((a) => a.address)) && x.accounts.every((a) => rising(a.slots)), 'format', 'the accounts or the slots are not in ascending order, one is there twice, or there is none');
}

/** What the file shows: by account and slot the value after the block D, or null where a node is missing. */
export type ShownSlots = ReadonlyMap<string, Hex | null>;
const at = (account: Hex, slot: Hex): string => `${account}:${slot}`;

/** Walks from the state root of D, which is that of the core, to every slot that the addition names. */
export function checkSlots(files: readonly AdditionOf<'slots'>[], D: Header, S: Session): ShownSlots {
  const out = new Map<string, Hex | null>();
  for (const x of files) {
    const state = new State(D.state, new Nodes(x.nodes, 'slots'));
    for (const { address, slots } of x.accounts) {
      for (const slot of slots) out.set(at(address, slot), named('state_form', 'slots', () => state.nodes.tryWalk(() => state.slot(address, slot))));
    }
    const missing = [...out].filter(([, v]) => v === null).map(([k]) => k);
    if (missing.length === 0) {
      need(state.nodes.allUsed, 'node_unused', 'slots');
      S.ok('slots', `${out.size} after block ${D.number}`);
    } else S.checks.push({ id: 'slots', verdict: 'unverifiable', reason: 'slot_nodes_missing', detail: `a part of the proof is missing for ${missing.length} of ${out.size}: ${missing[0]}` }); // the outcome does not rest on it
  }
  return out;
}

/** What is said of each slot that the caller asked for. shown: null when the file is not verified, and then no value of it counts. */
export function answerSlots(asked: readonly ExpectedSlot[], shown: ShownSlots | null): SlotAnswer[] {
  return asked.map((x) => {
    const found = shown?.get(at(x.account, x.slot));
    if (typeof found !== 'string') return { ...x, result: 'not_shown', why: shown === null ? 'not_verified' : found === null ? 'nodes_missing' : 'not_given' };
    return found === x.value ? { ...x, result: 'met' } : { ...x, result: 'not_met', found };
  });
}
/** The same answers when the file does not count as verified after all. */
export const slotsNotShown = (l: readonly SlotAnswer[]): SlotAnswer[] => answerSlots(l.map(({ account, slot, value }) => ({ account, slot, value })), null);

const WHY: Record<NotShown, string> = { not_verified: 'the file is not verified', not_given: 'the file has no proof of it', nodes_missing: 'a part of its proof is missing' };
/** One line for each slot that was asked for. block: the deciding one. */
export const slotLines = (l: readonly SlotAnswer[], block?: string): string[] => l.map((x) => {
  const name = `storage slot ${x.slot} of ${x.account}`;
  if (x.result === 'not_shown') return `Not shown: what ${name} holds: ${WHY[x.why!]}.`;
  return x.result === 'met' ? `As you expect: ${name} holds ${x.value} after block ${block}.` : `NOT as you expect: ${name} holds ${x.found} after block ${block}, and not ${x.value}.`;
});
/** Whether each slot that was asked for holds what the caller expects. */
export const slotsMet = (l: readonly SlotAnswer[]): boolean => l.every((x) => x.result === 'met');
/** The lines of a summary without those that say what a slot holds, for an answer that does not count as verified. */
export const withoutSlots = (summary: readonly string[]): string[] => summary.filter((x) => !/^(?:As|NOT as) you expect: |^Not shown: what storage slot /.test(x));
