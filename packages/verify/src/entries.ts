/**
 * What the results account on Accumulate says of one leg: the entry `certen-exec-result/1` (module `evm`), and the corrections `certen-exec-correction/1` that
 * follow it (spec/ENTRIES.md). An entry is never taken away: when another outcome holds later, a correction names the entry before it, and so on. This file reads
 * the bytes and follows that chain. It asks nobody: the caller brings the entries of the account, and says who wrote each.
 *
 * An entry is no proof. What an evidence file proves is compared with it: a file of an outcome that was corrected later is refused by that name.
 */
import { sha256, unhex, type Hex } from './zk/bytes.js';
import { bytes, canonicalText, leaf, list, num, obj, oneOf, orNull, parse, plain, small, type Of } from './zk/json.js';
import { need, oneLine, Refusal } from './zk/refusal.js';
import { furtherNotShown, withoutApproval, type ZkevAnswer } from './zk/index.js';
import { slotLines, slotsNotShown, withoutSlots } from './zk/slots.js';

export const RESULT_FORMAT = 'certen-exec-result/1';
export const CORRECTION_FORMAT = 'certen-exec-correction/1';

const hash = bytes(32);
const outcomeForm = {
  effects: obj({
    declaration: orNull(hash), verdict: oneOf('no_effect_declared', 'not_executed', 'met', 'unmet', 'unprovable', 'only_slots_declared'),
    which: list(small(0, 2 ** 32 - 1)), why: orNull(oneOf('invalid_declaration', 'wrapped_execution')),
  }),
  evidence: obj({ format: oneOf('zkev/1'), location: plain, sha256: hash, size: num(63) }),
  outcome: obj({
    authorization: oneOf('proven_on_chain', 'not_proven_on_chain', 'verifier_not_in_release'), block: obj({ hash, number: num(64), timestamp: num(64) }), leaf: hash,
    reason: orNull(oneOf('epoch_moved', 'after_tx_unused', 'window_passed')), status: oneOf('executed', 'not_executed'), transaction: orNull(hash),
  }),
};
const outcomeShape = obj(outcomeForm);
const resultForm = { ...outcomeForm, actionKey: obj({ chainId: num(64), kernel: bytes(20), kind: small(1, 2), legIndex: small(0, 15), txHash: hash }), outcomeProof: leaf<null>((v) => v === null) };
const correctionForm = { ...resultForm, corrects: hash, replacedBlock: obj({ found: hash, hash, number: num(64) }), was: outcomeShape };
const outside = <C>(format: string, core: C) => ({ core, format: oneOf(format), module: oneOf('evm'), signatures: leaf<never[]>((v) => Array.isArray(v) && v.length === 0) });
const resultShape = obj(outside(RESULT_FORMAT, obj(resultForm)));
const correctionShape = obj(outside(CORRECTION_FORMAT, obj(correctionForm)));

export type EntrySays = Of<typeof outcomeShape>;
export type EntryKey = Of<typeof resultForm.actionKey>;
/** An entry that was read. `corrects` and what follows it: only of a correction. */
export interface LegEntry {
  key: EntryKey;
  /** Accumulate's hash of the entry, sha256(sha256(bytes)). A correction names the one before it by this. */
  hash: Hex;
  says: EntrySays;
  correction: null | { corrects: Hex; was: EntrySays; replacedBlock: { found: Hex; hash: Hex; number: string } };
}

/** What an outcome may not say, whoever writes it: values that contradict each other. */
function agrees({ effects: e, evidence, outcome: o }: EntrySays): void {
  const ran = o.status === 'executed';
  const declared = !['no_effect_declared', 'not_executed'].includes(e.verdict);
  const unread = e.why === 'invalid_declaration'; // of these the entry names no declaration
  need(BigInt(evidence.size) > 0n && evidence.location === `zkev/1/${evidence.sha256.slice(2)}`, 'format', 'its evidence');
  need(ran === (o.reason === null) && ran === (o.transaction !== null), 'format', 'its status, reason and transaction');
  need(ran ? e.verdict !== 'not_executed' : e.verdict === 'not_executed', 'format', 'the verdict on its effects');
  need((declared && !unread) === (e.declaration !== null), 'format', 'the declaration of its effects');
  need((e.verdict === 'unmet') === (e.which.length > 0) && e.which.every((n, i) => i === 0 || n > e.which[i - 1]!), 'format', 'which effects are unmet');
  need((e.verdict === 'unprovable') === (e.why !== null), 'format', 'why its effects cannot be proven');
}

/**
 * Reads the bytes of an entry. null: it is of another format or module, as others on the account are. Throws for one that says it is ours and is not in its one
 * form, or contradicts itself: such an entry says nothing.
 */
export function readLegEntry(raw: Uint8Array): LegEntry | null {
  let head: { format?: unknown; module?: unknown } | null;
  try { head = JSON.parse(new TextDecoder().decode(raw)) as typeof head; } catch { return null; }
  const corrects = head?.format === CORRECTION_FORMAT;
  if ((!corrects && head?.format !== RESULT_FORMAT) || head?.module !== 'evm') return null;
  const v: unknown = parse(raw);
  (corrects ? correctionShape : resultShape)(v, 'the entry');
  const c = (v as { core: Of<typeof resultForm.actionKey> & EntrySays & { actionKey: EntryKey; corrects: Hex; was: EntrySays; replacedBlock: { found: Hex; hash: Hex; number: string } } }).core;
  const { effects, evidence, outcome } = c;
  need(c.actionKey.chainId !== '0', 'format', 'its chain');
  agrees({ effects, evidence, outcome });
  if (corrects) {
    agrees(c.was);
    need(c.was.evidence.sha256 !== evidence.sha256, 'format', 'the same evidence as before');
    const { found, hash: gone, number } = c.replacedBlock;
    need(found !== gone || (gone === c.was.outcome.block.hash && number === c.was.outcome.block.number), 'format', 'no block was replaced, and it names another one than the block that decided the outcome before');
  }
  return { key: c.actionKey, hash: sha256(unhex(sha256(raw))), says: { effects, evidence, outcome }, correction: corrects ? { corrects: c.corrects, was: c.was, replacedBlock: c.replacedBlock } : null };
}

const same = (a: unknown, b: unknown): boolean => canonicalText(a) === canonicalText(b);

/**
 * The corrections that count, of all that stand on the account in this order. One counts when it is about the same leg, names the entry that holds until then and says
 * of it exactly what it says; it holds from there on. So of two corrections of one entry the first on the account counts, and what follows the other one does not. An
 * outcome may come back, and there is no limit on the length. The chain never runs in a circle, for each names the hash of the one before.
 */
export function correctionChain<T extends LegEntry>(first: T, corrections: readonly T[]): T[] {
  const out: T[] = [];
  let holds = first;
  for (const c of corrections) {
    if (c.correction !== null && same(c.key, first.key) && c.correction.corrects === holds.hash && same(c.correction.was, holds.says)) out.push(holds = c);
  }
  return out;
}

/** A transaction of the results account, in the order of its main chain. */
export interface AccountEntry {
  /** The Accumulate transaction that wrote it, 64 hex digits. */
  tx: string;
  /** The items of the entry. Ours has one. */
  data: readonly Uint8Array[];
  /** The key books that signed it. null: the node does not show who did. */
  books: readonly string[] | null;
}
/** What was read of the account: all of it, or why it is not known. */
export type AccountRead = { account: string; /** the key book that is the account's authority */ book: string; entries: readonly AccountEntry[] } | { unreadable: string };

export interface StandingOutcome { status: 'executed' | 'not_executed'; reason: string | null; transaction: Hex | null; block: { number: string; hash: Hex }; evidence_sha256: Hex; entry_tx: string }
/** How the outcome that a file proves stands to what the account says now. */
export interface Standing {
  /**
   * `holds`: the account says the same outcome now. `corrected`: it said so once, and another outcome holds now. `differs`: it has never said so, and says another
   * one. `no_entry`: it says nothing of this leg yet. `not_known`: it was not read to its end, or cannot be judged. Never take that for "not corrected".
   */
  state: 'holds' | 'corrected' | 'differs' | 'no_entry' | 'not_known';
  /** How many corrections of this leg count. null: not known. */
  corrections: number | null;
  /** The last correction rests on no replaced block: two judgements contradicted each other, and a person ruled. */
  ruled: boolean;
  /** What was written first, and what holds now. */
  first: StandingOutcome | null;
  now: StandingOutcome | null;
  /** All of this in words. */
  text: string;
}

const unknownStanding = (why: string): Standing => ({ state: 'not_known', corrections: null, ruled: false, first: null, now: null, text: `Not known: whether this outcome was corrected later. ${oneLine(why)}` });
const NOT_READ = "That stands on CERTEN's results account on Accumulate, which was not read here.";
const words = (x: StandingOutcome): string => (x.status === 'executed' ? `it ran, in transaction ${x.transaction}, block ${x.block.number}` : `it did not run and no longer can (${x.reason}), block ${x.block.number}`);
const lower = (u: string): string => u.toLowerCase().replace(/\/+$/, '');

/** The standing of the outcome that this answer shows. null: the answer shows none, so there is nothing to compare. */
export function standingOf(v: Pick<ZkevAnswer, 'actionKey' | 'outcome' | 'effects' | 'evidenceHash'>, read?: AccountRead): Standing | null {
  const { actionKey: key, outcome, effects } = v;
  if (key === null || outcome === null) return null;
  if (read === undefined) return unknownStanding(NOT_READ);
  if ('unreadable' in read) return unknownStanding(`The results account could not be read to its end: ${read.unreadable}`);
  type Placed = LegEntry & { tx: string };
  let first: Placed | undefined;
  let strange = false;
  const corrections: Placed[] = [];
  for (const x of read.entries) {
    if (x.data.length !== 1) continue;
    let e: LegEntry | null;
    try { e = readLegEntry(x.data[0]!); } catch (err) {
      if (err instanceof Refusal) continue;
      throw err;
    }
    if (e === null || !same(e.key, key)) continue;
    if (x.books === null) return unknownStanding(`${read.account} has an entry about this leg (transaction ${x.tx}), and the node does not show who signed it.`);
    if (!x.books.some((b) => lower(b) === lower(read.book))) { strange ||= e.correction === null; continue; }
    if (e.correction !== null) corrections.push({ ...e, tx: x.tx });
    else first ??= { ...e, tx: x.tx };
  }
  if (first === undefined) {
    if (strange) return unknownStanding(`${read.account} has an entry about this leg by another key book than ${read.book}, which holds the account now.`);
    return { state: 'no_entry', corrections: 0, ruled: false, first: null, now: null, text: `${read.account} says nothing of this leg yet.` };
  }
  const chain = correctionChain(first, corrections);
  const all = [first, ...chain];
  const last = all[all.length - 1]!;
  const say = ({ says: { outcome: o, evidence }, tx }: Placed): StandingOutcome => ({ status: o.status, reason: o.reason, transaction: o.transaction, block: { number: o.block.number, hash: o.block.hash }, evidence_sha256: evidence.sha256, entry_tx: tx });
  // Another file may show the same outcome, so the evidence may be another one. The effects are compared too, unless it is the same evidence.
  const isThis = (e: LegEntry): boolean => same(e.says.outcome, outcome) && (same(e.says.effects, effects) || e.says.evidence.sha256 === v.evidenceHash);
  const state = isThis(last) ? 'holds' as const : all.some(isThis) ? 'corrected' as const : 'differs' as const;
  const [was, now] = [say(first), say(last)];
  const change = last.correction?.replacedBlock;
  const byPerson = (e: LegEntry): boolean => e.correction !== null && e.correction.replacedBlock.found === e.correction.replacedBlock.hash;
  const ruled = byPerson(last);
  const before = chain.slice(0, -1).some(byPerson) ? ' In a correction before the last one a person ruled.' : '';
  const why = change === undefined ? '' : ruled ? ' No block was replaced: two judgements by the same block contradicted each other, and a person ruled.' : ` The chain has another block ${change.number} now than the one on which the outcome before rested.`;
  const times = chain.length === 1 ? 'once' : `${chain.length} times`;
  const history = chain.length === 0 ? '' : ` Corrected ${times}. Written first: ${words(was)} (entry ${was.entry_tx}). What holds now: ${words(now)} (entry ${now.entry_tx}).${why}${before}`;
  const text = state === 'holds' ? (chain.length === 0 ? `${read.account} says the same outcome (entry ${now.entry_tx}), and no correction of it.` : `This is the outcome that holds now, by ${read.account}.${history}`)
    : state === 'corrected' ? `Another outcome holds now than the one of this file, by ${read.account}.${history}`
      : `${read.account} says another outcome of this leg than this file: ${words(now)} (entry ${now.entry_tx}).${history}`;
  return { state, corrections: chain.length, ruled, first: was, now, text };
}

/** Names that an answer can have only when the results account was read. */
export const OUTCOME_CORRECTED = 'outcome_corrected';
export const ENTRY_DIFFERS = 'entry_differs';
export const STANDING_NOT_KNOWN = 'standing_not_known';
export const NO_ENTRY = 'no_entry';
/** Why an outcome is not established although its proof holds: the account was named, so the check was asked for, and it did not come out. null: nothing of the kind. */
export function standingMissing(standing: Standing | null, read: AccountRead | undefined): string | null {
  if (read === undefined || standing === null) return null;
  return standing.state === 'not_known' ? STANDING_NOT_KNOWN : standing.state === 'no_entry' ? NO_ENTRY : standing.state === 'differs' ? ENTRY_DIFFERS : null;
}
export type StandingAnswer = ZkevAnswer & { standing: Standing | null };

/**
 * The answer on a file, with what the results account says of its outcome. An outcome that was corrected later is `refused` as `outcome_corrected`, however good its
 * proof is; one that the account contradicts and never said is `unverifiable` as `entry_differs`. When the account
 * was named (`read` is given) and could not be read to its end, or says nothing of this leg, the check that was asked for is not made: `unverifiable` as
 * `standing_not_known` or `no_entry`. Without `read` nobody asked, and it is only said that it is not known.
 */
export function withStanding<A extends ZkevAnswer>(v: A, read?: AccountRead): A & { standing: Standing | null } {
  const standing = v.verdict === 'refused' ? null : standingOf(v, read);
  const expectedState = slotsNotShown(v.expectedState);
  const unsaid = slotLines(expectedState);
  if (standing?.state === 'corrected') {
    return { ...v, standing, verdict: 'refused', reason: OUTCOME_CORRECTED, detail: standing.text, intentProven: null, outcome: null, instruction: null, claims: null, furtherApprovers: null, effects: null, approvers: 'not_shown', expectedState, trust: [], notShown: [], summary: [`Refused: ${OUTCOME_CORRECTED}. ${standing.text}`, ...unsaid] };
  }
  const missing = v.verdict === 'verified' || standing?.state === 'differs' ? standingMissing(standing, read) : null;
  if (standing && missing) return { ...v, standing, verdict: 'unverifiable', reason: missing, detail: standing.text, furtherApprovers: furtherNotShown(v.furtherApprovers), expectedState, summary: [`Not established: ${missing}. ${standing.text}`, ...withoutSlots(withoutApproval(v.summary.slice(1))), ...unsaid] };
  return { ...v, standing, ...(standing ? { summary: [...v.summary, standing.text] } : {}) };
}

/** Whether a parsed file is an entry of the results account, and which kind. It proves nothing: verify the file that its evidence names. */
export const isLegEntry = (v: unknown): 'result' | 'correction' | null => {
  const { format: f, module } = (v ?? {}) as { format?: unknown; module?: unknown };
  return module !== 'evm' ? null : f === CORRECTION_FORMAT ? 'correction' : f === RESULT_FORMAT ? 'result' : null;
};
