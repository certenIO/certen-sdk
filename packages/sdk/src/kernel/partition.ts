/**
 * Which partition of Accumulate an account is on, and what follows for the verifiers of a kernel account.
 *
 * A light-client verifier (adapters A and C) reads the blocks of ONE partition. A kernel account whose data accounts are on another one can be paid into
 * and never pays out through it, and no contract refuses such a verifier when it is added. So it is refused here.
 *
 * Accumulate's rule (internal/api/routing RouteTree): a route for the identity itself comes first; else the first bits of sha256(identity) name the partition.
 * All accounts of an identity are therefore on one partition. A node that is asked for the table can lie about it; the kernel is then no safer than that node.
 */
import { sha256 } from '../sha256.js';
import { utf8 } from '../bytes.js';
import { KERNEL_OP_ADD, KERNEL_OP_REMOVE, kernelFail, type KernelOp } from './wire.js';
import type { KernelReleaseList, KernelReleaseVerifier, KernelReviewRule } from './review.js';

/** The release list says something that cannot be read. */
export const KERNEL_RELEASE_MALFORMED = 'KERNEL_RELEASE_MALFORMED';
export const KERNEL_PARTITION_UNKNOWN = 'KERNEL_PARTITION_UNKNOWN';
/** The gateway names another partition for the identity than Accumulate does. */
export const KERNEL_PARTITION_DIFFERS = 'KERNEL_PARTITION_DIFFERS';

/** The payment account and the control account of a kernel are on two partitions of Accumulate. */
export const KERNEL_TWO_PARTITIONS = 'KERNEL_TWO_PARTITIONS';

/** Two names of one partition: Accumulate says `BVN1`, a gateway `bvn1`. */
export const samePartition = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const identityOf = (url: unknown): string => {
  const m = /^(?:acc:\/\/)?([^/?#@]+)/i.exec(String(url ?? '').trim());
  return m ? m[1]!.toLowerCase() : '';
};

/** The partition that a routing table (`routing` of the answer to `network-status`) sends an account to. Refused, never guessed, when not exactly one route fits. */
export function partitionByTable(table: unknown, account: string): string {
  const bad = (m: string): never => kernelFail(KERNEL_PARTITION_UNKNOWN, `the partition of ${account} cannot be told: ${m}`);
  const t = table as { overrides?: unknown; routes?: unknown } | null | undefined;
  const id = identityOf(account);
  if (!id) return bad('this is no account URL');
  if (!Array.isArray(t?.routes) || t.routes.length === 0 || (t.overrides !== undefined && t.overrides !== null && !Array.isArray(t.overrides))) return bad('the node gave no routing table');
  const named = (p: unknown): string => (typeof p === 'string' && p.trim() !== '' ? p : bad('a route names no partition'));
  const own = ((t.overrides ?? []) as { account?: unknown; partition?: unknown }[]).find((o) => identityOf(o?.account) === id);
  if (own) return named(own.partition);
  let n = 0n;
  for (const b of sha256(utf8(id)).subarray(0, 8)) n = (n << 8n) | BigInt(b);
  const fits = (t.routes as { length?: unknown; value?: unknown; partition?: unknown }[]).filter((r) => {
    // With one BVN no bit is read: length 0, which the node's JSON leaves out, as it does with value 0.
    const [length, value] = [Number(r?.length ?? 0), Number(r?.value ?? 0)];
    if (!Number.isInteger(length) || length < 0 || length > 53 || !Number.isSafeInteger(value) || value < 0) return bad('a route cannot be read');
    return n >> BigInt(64 - length) === BigInt(value);
  });
  return fits.length === 1 ? named(fits[0]!.partition) : bad(`${fits.length} routes fit it`);
}

const twoPartitions = (payments: string, control: string): string => `payments are read from partition ${payments} of Accumulate and changes of its verifiers from ${control}, but an adapter reads one partition, `
  + 'and both adapters of a pair the same one: whichever pair such an account has, it either never pays or can never be changed';
/** A kernel with its two accounts on two partitions is refused before anything is signed. */
export function refuseTwoPartitions(a: { account: string; control: string; paymentPartition: string; partition: string }): void {
  if (samePartition(a.paymentPartition, a.partition)) return;
  kernelFail(KERNEL_TWO_PARTITIONS, `${a.account} is on partition ${a.paymentPartition} and ${a.control} on ${a.partition}. Of a kernel account with these two, ${twoPartitions(a.paymentPartition, a.partition)}. `
    + 'Nothing was signed. Use two data accounts of one identity: they are always on one partition.', { account: a.account, control: a.control, paymentPartition: a.paymentPartition, partition: a.partition });
}

// ── the pair {A, C} ────────────────────────────────────────────────────────────────────────────────────────────

const low = (a: string): string => String(a).toLowerCase();
const NOBODY = `0x${'00'.repeat(20)}`;
/** One of a pair: adapter A (`payments`) or adapter C (`control`), which name one anchor. */
export const isPaired = (v: KernelReleaseVerifier): boolean => v.role !== undefined || v.anchor !== undefined;
/**
 * The verifier that the validators sign for. It is told what every partition did, so it names none. Only `V` and a number is its name: by one that merely
 * begins with a V, a light-client verifier would go uncompared.
 */
export const isValidatorVerifier = (v: KernelReleaseVerifier): boolean => !isPaired(v) && v.partition === undefined && /^v\d*$/i.test(v.name);
/** The verifiers of the validators for which the list says that somebody signs. */
function signedFor(marked: unknown, chainId: bigint | number | string): Set<string> {
  if (marked === undefined) return new Set();
  if (!Array.isArray(marked) || marked.some((a) => typeof a !== 'string' || !/^0x([0-9a-f]{40}|[0-9a-f]{64})$/i.test(a))) return kernelFail(KERNEL_RELEASE_MALFORMED, `somebodySigns of chain ${chainId} in the release list is not a list of addresses`);
  return new Set(marked.map(low));
}
/** A row of a release list, with what the list says beside its rows. */
export type ReleaseRow = KernelReleaseVerifier & { nobodySigns?: true; somebodySigns?: true };
/** The verifiers of a chain, with the mark on those for which nobody signs any more: those that the list names so, and those of the validators unless it says that somebody signs (`somebodySigns`). One that has the mark and no row gets one without a code hash: it is known, and not released. */
export function releaseRows(release: KernelReleaseList | null | undefined, chainId: bigint | number | string): ReleaseRow[] {
  const chain = release?.chains?.[BigInt(chainId).toString()], rows = Array.isArray(chain?.verifiers) ? chain.verifiers : [], marked = chain?.nobodySigns;
  const alive = signedFor(chain?.somebodySigns, chainId);
  // The validators are off since 26 December 2026: a verifier of theirs that the list does not mark either way is one that nobody signs for (T-422).
  const signs = (r: KernelReleaseVerifier): ReleaseRow => (alive.has(low(r?.address)) ? { ...r, somebodySigns: true as const } : r && isValidatorVerifier(r) ? { ...r, nobodySigns: true as const } : r);
  if (marked === undefined) return rows.map(signs);
  // A mark that cannot be read would let a dead verifier count as one that proves.
  if (!Array.isArray(marked) || marked.some((a) => typeof a !== 'string' || !/^0x([0-9a-f]{40}|[0-9a-f]{64})$/i.test(a))) return kernelFail(KERNEL_RELEASE_MALFORMED, `nobodySigns of chain ${chainId} in the release list is not a list of addresses`);
  const dead = new Set(marked.map(low));
  return [
    ...rows.map((r) => (dead.has(low(r?.address)) ? { ...r, nobodySigns: true as const } : signs(r))),
    ...[...dead].filter((a) => !rows.some((r) => low(r?.address) === a)).map((a) => ({ address: a, codeHash: '', name: a, nobodySigns: true as const })),
  ];
}
/** Those of `held` for which nobody signs any more. */
export const unsignedOf = (rows: readonly ReleaseRow[], held: readonly string[]): ReleaseRow[] => rows.filter((r) => r.nobodySigns === true && held.some((x) => low(x) === low(r.address)));
/** Reads the blocks of one partition. */
const readsOnePartition = (v: ReleaseRow): boolean => !isValidatorVerifier(v) && v.nobodySigns !== true;

/** Whether the account's partition has to be known for these operations: one adds a verifier that reads one partition, or removes any, and what stays has to work there. */
export function needsPartition(release: KernelReleaseList | null | undefined, chainId: bigint, ops: readonly KernelOp[]): boolean {
  const rows: unknown = release?.chains?.[chainId.toString()]?.verifiers;
  return Array.isArray(rows) && ops.some((o) => o.kind === KERNEL_OP_REMOVE || o.kind === KERNEL_OP_ADD && rows.some((r: KernelReleaseVerifier) => low(r?.address) === low(o.addr) && readsOnePartition(r)));
}

/** The rows that can be the other half of `v`: of the other role, with its anchor and its partition, and somebody signs for it. An anchor can have two adapters of one role. */
function partnersOf(rows: readonly ReleaseRow[], v: KernelReleaseVerifier): KernelReleaseVerifier[] {
  if (!v.anchor || !v.partition || (v.role !== 'payments' && v.role !== 'control')) return [];
  return rows.filter((x) => x.role === (v.role === 'payments' ? 'control' : 'payments') && x.nobodySigns !== true && x.anchor && low(x.anchor) === low(v.anchor!) && x.partition && samePartition(x.partition, v.partition!));
}

export interface VerifierChange {
  ops: readonly KernelOp[];
  /** The verifiers that the release list has for this chain. */
  rows: readonly ReleaseRow[];
  /** Those the kernel has now, when it is known. */
  current?: readonly string[] | undefined;
  /** Where the kernel's data accounts are, when it is known. */
  partition?: string | undefined;
  /** Where its account for payments is, when that is known. */
  paymentPartition?: string | undefined;
  /** Where Accumulate is about to move them, by the word of whoever signs. A pair for that partition may then be added beside the one for this. */
  movingTo?: string | undefined;
}
export interface VerifierProblem { rule: KernelReviewRule; level: 'refuse' | 'warn'; message: string }

const HOW = 'Two changes move an account on: the first adds the new pair, the second, proven through the new pair, removes the old one';

/** What is wrong with a change of the verifiers of an EVM kernel: another partition, half of a pair, or the two changes made in one. */
export function verifierProblems(c: VerifierChange): VerifierProblem[] {
  const out: VerifierProblem[] = [];
  const refuse = (rule: KernelReviewRule, message: string): void => { out.push({ rule, level: 'refuse', message }); };
  const now = c.current && new Set(c.current.map(low).filter((a) => a !== NOBODY));
  const byAddress = (a: string): ReleaseRow | undefined => c.rows.find((r) => low(r.address) === a);
  const word = (a: string): string => { const n = byAddress(a)?.name; return n ? `${n} (${a})` : a; };

  const noRole = (a: string): string => `the release list names an anchor for ${word(a)} and no role, so nobody can say whether it is the adapter for payments or the one for changes of control`;

  const added = c.ops.filter((o) => o.kind === KERNEL_OP_ADD).map((o) => low(o.addr));
  const removed = c.ops.filter((o) => o.kind === KERNEL_OP_REMOVE).map((o) => low(o.addr));

  // One partition. That of the data accounts, or, when nobody says it, that of the verifiers the kernel has.
  const others = [...(now ?? [])].flatMap((a) => { const r = byAddress(a); return r?.partition && readsOnePartition(r) ? [{ is: r.partition, why: `${word(a)}, which the account has,` }] : []; });
  const home = c.partition ? { is: c.partition, why: 'the data accounts of the kernel account' } : others[0];
  if (c.partition && c.paymentPartition && !samePartition(c.partition, c.paymentPartition) && added.some((a) => { const r = byAddress(a); return r !== undefined && readsOnePartition(r); })) {
    refuse('kernel_two_partitions', `the two data accounts of this kernel account are not on one partition: ${twoPartitions(c.paymentPartition, c.partition)}`);
  }
  if (c.partition && !c.paymentPartition && added.some((a) => { const r = byAddress(a); return r !== undefined && readsOnePartition(r); })) {
    out.push({ rule: 'payment_partition_unknown', level: 'warn', message: `it was not checked that the account for payments is on ${c.partition} too, as the control account is. If it is not, the account can never pay through what this adds; \`kernelContext\` (or \`certen kernel next --context-out\`) reads both` });
  }
  for (const a of added) {
    const row = byAddress(a);
    // One that is not on the list is refused as such.
    if (!row || !readsOnePartition(row)) continue;
    if (!row.partition) refuse('verifier_partition_unknown', `the release list does not say which partition of Accumulate ${word(a)} reads; with another one than the account's own the account could never pay through it`);
    else if (!home) refuse('verifier_partition_unknown', `${word(a)} reads partition ${row.partition}, and it is not known whether the account is on it; read it from Accumulate (readAccountPartition) and give it as partition`);
    else if (!samePartition(row.partition, home.is) && c.movingTo && samePartition(row.partition, c.movingTo)) {
      out.push({ rule: 'verifier_partition', level: 'warn', message: `${word(a)} reads partition ${row.partition}, and the account is on ${home.is}. It proves nothing until Accumulate has moved the account to ${row.partition}; that it will is not on any chain, and you say it (movingTo). Sign it only if you know that from the people who run Accumulate` });
    } else if (!samePartition(row.partition, home.is)) refuse('verifier_partition', `${word(a)} reads partition ${row.partition}, but ${c.partition ? 'the data accounts of the kernel account are' : `${home.why} is`} on ${home.is}: it can prove nothing that the account writes`);
  }

  // What is taken away can be what the account was got ready with. It is said here, so that it reaches everybody who signs and no tool in between can leave it out.
  const taken = c.partition === undefined ? undefined : readsOther(c.rows, readsElsewhere(c.rows, removed.filter((a) => now?.has(a) !== false), c.partition)).elsewhere;
  if (taken) out.push({ rule: 'verifier_partition', level: 'warn', message: `this change takes away what the account has for another partition than ${c.partition}, where it is now. ${taken.say}` });

  // Four places. The kernel does the operations one after the other.
  if (now) {
    const set = new Set(now);
    for (const o of c.ops) {
      if (o.kind === KERNEL_OP_REMOVE) set.delete(low(o.addr));
      if (o.kind === KERNEL_OP_ADD && set.add(low(o.addr)).size > 4) { refuse('verifier_set_full', `an account has at most four verifiers, and this change makes it ${set.size}; remove one in a change of its own first`); break; }
    }
  }

  /** After the change: there, not there, or not known. */
  const last = new Map(c.ops.filter((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE).map((o) => [low(o.addr), o.kind === KERNEL_OP_ADD]));
  const has = (a: string): boolean | undefined => last.get(a) ?? now?.has(a);
  const paired = [...new Set([...added, ...removed])].filter((a) => { const r = byAddress(a); return r !== undefined && isPaired(r); });
  const told = new Set(paired);
  for (const a of paired) {
    const row = byAddress(a)!;
    const others = partnersOf(c.rows, row).map((r) => low(r.address));
    if (!others.length) {
      if (has(a)) refuse('control_pair_incomplete', row.role === undefined ? noRole(a) : `the release list names no partner for ${word(a)}: one adapter for payments and one for changes of control, with one anchor and one partition`);
      continue;
    }
    if (has(a) === true && !others.some((b) => has(b) === true)) {
      refuse('control_pair_incomplete', `${word(a)} is added without ${others.map(word).join(' or ')}${others.some((b) => has(b) === undefined) ? ', and it is not known whether the account has that (currentVerifiers)' : ''}: ${row.role === 'payments'
        ? 'when Accumulate changes its rules, the one for payments stops, and nothing is left to change the verifiers with' : 'the one for changes of control never lets a payment through'}. Add both in one change`);
    }
    // Those that stay and have nobody of this role beside them. One that the change adds is told above.
    const alone = others.filter((b) => has(b) !== false && !added.includes(b) && !partnersOf(c.rows, byAddress(b)!).some((r) => has(low(r.address)) === true));
    if (has(a) !== true && alone.length && now?.has(a) !== false) {
      for (const b of alone) told.add(b);
      refuse('control_pair_incomplete', `${word(a)} is removed and ${alone.map(word).join(' and ')} stays${alone.some((b) => has(b) === undefined) ? ', unless the account does not have it (currentVerifiers)' : ''}: ${row.role === 'payments' ? 'no payment gets through that one'
        : 'when Accumulate changes its rules, nothing is left to change the verifiers with'}. Remove both in one change`);
    }
  }
  // What the change does not touch counts too: a half that is left without its partner. Beside a whole pair for the account's partition it does no harm; which
  // partition that is, only the caller can say, as the account may have a pair for another one. A change that removes nothing takes nothing away, and is told only.
  if (now) {
    const after = c.rows.filter((r) => isPaired(r) && has(low(r.address)));
    const whole = (r: KernelReleaseVerifier): boolean => partnersOf(c.rows, r).some((x) => has(low(x.address)) === true);
    if (!after.some((r) => whole(r) && c.partition !== undefined && samePartition(r.partition!, c.partition))) {
      for (const r of after.filter((x) => !whole(x) && !told.has(low(x.address)))) {
        const message = r.role === undefined ? noRole(low(r.address)) : `after this change the account has ${word(low(r.address))} without its partner, and ${c.partition === undefined && after.some(whole)
          ? 'it is not known whether the pair that it has is for the partition the account is on (readAccountPartition)' : 'no whole pair for its partition'}: ${r.role === 'payments'
          ? 'when Accumulate changes its rules, nothing may be left to change the verifiers with' : 'that one never lets a payment through'}. Add the partner first, or remove this one too`;
        out.push({ rule: 'control_pair_incomplete', level: removed.some((a) => now.has(a)) ? 'refuse' : 'warn', message });
      }
    }
  }
  if (added.some((a) => paired.includes(a)) && removed.length) {
    refuse('control_pair_order', `this change adds a new pair and removes verifiers at once. The verifier that proves a change cannot be removed by it, and the new pair has proven nothing yet. ${HOW}`);
  } else if (removed.some((a) => paired.includes(a))) {
    if (now && ![...now, ...added].some((a) => has(a))) refuse('control_pair_order', `this change removes every verifier of the account, and the kernel refuses to remove the one that proves the change. ${HOW}`);
    else if (!now) out.push({ rule: 'control_pair_order', level: 'warn', message: `this works only when the next pair is there already, because the pair that is removed cannot prove it; the kernel refuses it otherwise. ${HOW}` });
  }
  return out;
}

// ── the next change ────────────────────────────────────────────────────────────────────────────────────────────

export const KERNEL_NEXT_PAIR = 'KERNEL_NEXT_PAIR';
/**
 * By the level of Accumulate on the partition, no verifier that the kernel has can prove a change of them any more, at this level or a later one. `nextAdapterStep` judges by the verifiers alone. `kernelNext`
 * looks first for a change that was written in time and can still run, and fails with this only when there is none; `details.changes` then has those that it found and why each cannot save the account.
 */
export const KERNEL_UPDATE_PASSED = 'KERNEL_UPDATE_PASSED';
/** The partition that an account is said to be moved to is none, the one that it is on, or one that Accumulate does not have. */
export const KERNEL_MOVING_TO = 'KERNEL_MOVING_TO';
/** Accumulate has the account on another partition than all of the kernel's verifiers read: none can prove a payment or a change that is made there. */
export const KERNEL_PARTITION_MOVED = 'KERNEL_PARTITION_MOVED';
/** Nobody signs any more for any verifier that the kernel has: nobody can move or change the account, for good. */
export const KERNEL_NOBODY_SIGNS = 'KERNEL_NOBODY_SIGNS';

/**
 * The two levels of Accumulate (KourouPatch, as the ledger of a partition records them) at which the verifiers change over. Everything that judges or says it reads these two.
 * A verifier of statement version 4 (a row without a `role`) proves nothing from the first on, one of version 5 (with a `role`) nothing before the second. In between nothing is proven.
 */
export const KERNEL_V4_ENDS_AT_LEVEL = 1;
export const KERNEL_V5_BEGINS_AT_LEVEL = 2;
/**
 * A verifier of version 4 proves what was written so many blocks, or more, before the block with which the new rules began: the block that turns them on is of neither version. It proves it also after that,
 * until the window of the entry ends (accumulate-zk-lightclient tools/v5/block_rules.py; tried on 30 December 2026, T-498).
 */
export const KERNEL_V4_BLOCKS_BEFORE = 2;
/**
 * Of the verifiers that the account has, none that the release list knows can prove a change now, and there is one that the list does not name (`details.unknown`). Whether that one proves anything, only whoever
 * stands behind it can say: so the account is not called lost, and no change is offered. `details.changes` as with `KERNEL_UPDATE_PASSED`.
 */
export const KERNEL_VERIFIERS_UNKNOWN = 'KERNEL_VERIFIERS_UNKNOWN';
/** Stands in `KERNEL_UPDATE_PASSED` of `nextAdapterStep`, which does not see what waits. `kernelNext` puts what it found in its place. */
export const NOT_LOOKED_FOR = `Whether a change that was written ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before that still waits was not looked at here: such a one can still run (kernelNext, \`certen kernel next\`).`;
/** The name of a level. */
export const patchName = (level: number): string => `KourouPatch${level}`;

/**
 * What a verifier can do about a change of verifiers at this level. `special`: only by a proof that gives no results. `later`: not yet, but at a later level. `never`: not now and not later.
 * One that the validators sign for (`somebodySigns`) does not read the level; one for which nobody signs any more proves nothing at any, and of one that the list does not name nobody can say that it proves. The adapter for changes of control (certen-contracts, KernelAdapterV9Control._admits) takes every change under rules that its
 * partner does not know. Under those that the partner knows it takes one only while no proof with results is there for it (GEN2-DESIGN E5, STATEMENTS 19.5), and an ordinary proof gives results.
 */
export type ChangeProof = 'proves' | 'special' | 'later' | 'never';
const BEST: readonly ChangeProof[] = ['proves', 'special', 'later', 'never'];
function changeProofOf(r: ReleaseRow | undefined, level: number): ChangeProof {
  if (r === undefined || r.nobodySigns === true) return 'never';
  if (!readsOnePartition(r)) return 'proves';
  if (!isPaired(r)) return level < KERNEL_V4_ENDS_AT_LEVEL ? 'proves' : 'never';
  if (level < KERNEL_V5_BEGINS_AT_LEVEL) return 'later';
  return r.role === 'control' && level === KERNEL_V5_BEGINS_AT_LEVEL ? 'special' : 'proves';
}
/** The best that one of these verifiers can do. With none, `never`. */
export function changeProof(rows: readonly KernelReleaseVerifier[], held: readonly string[], level: number): ChangeProof {
  const can = held.map((x) => changeProofOf(rows.find((y) => low(y.address) === low(x)), level));
  return BEST.find((b) => can.includes(b)) ?? 'never';
}

/**
 * What a change of verifiers leaves an account with for the update of Accumulate, once the release list names adapters for it (T-408). `kept`: a whole pair for its partition stays, or nothing that lasts
 * is taken away, or the list has none of version 5. `elsewhere`: the list has some, but none for this partition, so nothing was compared. `unprepared`: the account had no pair and has none yet, and the change only makes room.
 * `lost`: it goes back to, or stays with, what proves nothing from the update on, or keeps half a pair, and then it cannot pay or can never be changed again. `unknown`: that hangs on what the account has now, or on its
 * partition, and nobody said it. `unlisted`: the list has nothing for the chain, so nothing can be checked, as with no list. The verifier of the validators counts only while the list says that somebody signs for it
 * (`somebodySigns`). It asks nothing of the level that runs today: the day before the update is when it matters.
 */
export type ForUpdate = 'kept' | 'elsewhere' | 'unprepared' | 'lost' | 'unknown' | 'unlisted';
type Leaving = Pick<VerifierChange, 'ops' | 'rows' | 'current' | 'partition' | 'movingTo'>;
/** For a change: the rows that last over the update, whether one is of a partition that the change is about, whether somebody signs for one of the validators, and whether some verifiers hold a whole pair that lasts. */
function lastingFor(c: Leaving) {
  const homes = [c.partition, c.movingTo].filter((p) => p !== undefined);
  const here = (p: string): boolean => homes.length === 0 || homes.some((h) => samePartition(h, p));
  const lasting = c.rows.filter((r) => r.role !== undefined && r.partition !== undefined && r.nobodySigns !== true), next = lasting.filter((r) => here(r.partition!));
  const row = (a: string): ReleaseRow | undefined => c.rows.find((r) => low(r.address) === a);
  // What the validators sign for reads no level, for as long as they sign.
  const signed = (a: string): boolean => { const r = row(a); return r !== undefined && isValidatorVerifier(r) && r.somebodySigns === true && r.nobodySigns !== true; };
  const whole = (set: readonly string[]): boolean => set.some(signed) || next.some((r) => set.includes(low(r.address)) && partnersOf(c.rows, r).some((x) => set.includes(low(x.address))));
  return { homes, here, lasting, next, row, signed, whole };
}
export function forUpdate(c: Leaving): ForUpdate {
  const last = new Map(c.ops.filter((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE).map((o) => [low(o.addr), o.kind === KERNEL_OP_ADD]));
  if (last.size === 0) return 'kept';
  // A row that only a mark made (`releaseRows`) has no code hash.
  if (c.rows.every((r) => r.codeHash === '')) return 'unlisted';
  const { homes, here, lasting, next, row, signed, whole } = lastingFor(c);
  if (lasting.length === 0) return 'kept';
  if (next.length === 0) return 'elsewhere';
  const lasts = (a: string): boolean => next.some((r) => low(r.address) === a) || signed(a);
  // Of version 4, and somebody signs: it proves today, so it can still bring in a pair.
  const today = (a: string): boolean => { const r = row(a); return r !== undefined && !isPaired(r) && readsOnePartition(r) && (r.partition === undefined || here(r.partition)); };
  const adds = [...last].filter(([, there]) => there).map(([a]) => a), takes = [...last].some(([a, there]) => !there && lasts(a));
  const now = c.current?.map(low).filter((a) => a !== NOBODY);
  const after = [...(now ?? []).filter((a) => last.get(a) !== false), ...adds];
  if (whole(after)) {
    // Without the partition a pair of any one counts, and what stays can be the pair of another one.
    const reads = new Set([...after, ...last.keys()].filter(lasts).flatMap((a) => next.filter((r) => low(r.address) === a).map((r) => low(r.partition!))));
    return takes && homes.length === 0 && reads.size > 1 ? 'unknown' : 'kept';
  }
  if (!now) return !takes && adds.length === 0 ? 'kept' : 'unknown';
  return adds.length === 0 && !whole(now) && after.some(today) ? 'unprepared' : 'lost';
}

/**
 * What a change does to verifiers that the list does not name (T-543). Such a one can be what keeps the account alive, a pair that a list of before does not know yet, or a stranger's: nobody can tell from the
 * list, so it is neither taken away nor left alone without a word. `goes`: one is taken away, and no whole pair that the list knows stays. `room`: the same, and the account is full, so
 * the pair that the list names for its partition cannot come first; one goes, in a change of its own, and one that the list knows to work stays (T-552; `nextAdapterStep` says to do so). Only while there are two or more
 * that the list does not name: the last one stays, and what makes room is one that the list names, or two changes would take a pair away that the list does not know. `alone`: something is taken
 * away, and of what stays the list knows none that works. `unknown`: what the account has is not known, so nobody can say what stays; or its partition is not, and `who` goes and nothing that stays reads the same
 * one. `fine`: none of these. `who`: the verifiers it is about. A list knows one also by naming it in `nobodySigns`: with that word a stranger's is taken away. No list has to be the right one for this. The approval
 * console and the policy signer judge by the same rule (`unlisted`, kernel-update.ts).
 */
export interface UnlistedLeft { verdict: 'fine' | 'room' | 'goes' | 'alone' | 'unknown'; who: string[] }
export function unlistedLeft(c: Leaving): UnlistedLeft {
  const last = new Map(c.ops.filter((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE).map((o) => [low(o.addr), o.kind === KERNEL_OP_ADD]));
  const gone = [...last].filter(([, there]) => !there).map(([a]) => a), adds = [...last].filter(([, there]) => there).map(([a]) => a);
  if (gone.length === 0 || c.rows.every((r) => r.codeHash === '')) return { verdict: 'fine', who: [] };
  const { homes, here, next, whole } = lastingFor(c);
  const now = c.current && [...new Set(c.current.map(low).filter((a) => a !== NOBODY))];
  const after = [...new Set([...(now ?? []).filter((a) => last.get(a) !== false), ...adds])];
  const live = (a: string): ReleaseRow[] => c.rows.filter((r) => low(r.address) === a && r.nobodySigns !== true);
  const works = after.some((a) => live(a).some((r) => r.partition === undefined || here(r.partition)));
  const strange = unlistedOf(c.rows, gone);
  if (strange.length > 0 && !whole(after)) {
    const full = now !== undefined && unlistedOf(c.rows, now).length > 1 && next.some((r) => partnersOf(c.rows, r).some((x) => now.length + [r, x].filter((v) => !now.includes(low(v.address))).length > 4));
    return { verdict: full && works && homes.length > 0 && gone.length === 1 && adds.length === 0 ? 'room' : 'goes', who: strange };
  }
  if (!works) return now === undefined ? { verdict: 'unknown', who: [] } : { verdict: 'alone', who: after };
  // Without the partition one of any counts, and what stays can read another one than what goes.
  const read = (r: ReleaseRow): boolean => after.some((a) => live(a).some((x) => x.partition === undefined || samePartition(x.partition, r.partition!)));
  const lost = homes.length > 0 ? [] : gone.filter((a) => live(a).some((r) => r.partition !== undefined && !read(r)));
  return lost.length > 0 ? { verdict: 'unknown', who: lost } : { verdict: 'fine', who: [] };
}

/** Whether the review lets this one go in a change of its own: it is neither the last one that the list does not name (`unlistedLeft`) nor what alone would work after the update (`forUpdate`). */
function mayGo(x: string, c: Omit<Leaving, 'ops'>): boolean {
  const alone: Leaving = { ...c, ops: [{ kind: KERNEL_OP_REMOVE, addr: x, codeHash: '' }] };
  return unlistedLeft(alone).verdict !== 'goes' && forUpdate(alone) !== 'lost';
}

/** Of `held`, those that the list does not name: whether they prove anything is not known. */
export const unlistedOf = (rows: readonly KernelReleaseVerifier[], held: readonly string[]): string[] => held.map(low).filter((x) => x !== NOBODY && !rows.some((r) => low(r.address) === x));

/** Of `held`, those of version 4 that read this partition: they prove what was written there before the new rules, and nothing after. */
export const ofVersion4 = (rows: readonly ReleaseRow[], held: readonly string[], partition: string): string[] => held.map(low).filter((x) => {
  const r = rows.find((y) => low(y.address) === x);
  return r !== undefined && readsOnePartition(r) && !isPaired(r) && (r.partition === undefined || samePartition(r.partition, partition));
});

/** The verifiers after this change; null when the kernel refuses it: one is there already or not there, there are more than four, or the list has another code for one. */
export function verifiersAfter(rows: readonly ReleaseRow[], held: readonly string[], ops: readonly KernelOp[]): string[] | null {
  const set = new Set(held.map(low));
  for (const o of ops) {
    const a = low(o.addr), code = rows.find((r) => low(r.address) === a)?.codeHash;
    if (o.kind === KERNEL_OP_REMOVE && !set.delete(a)) return null;
    if (o.kind === KERNEL_OP_ADD && (set.has(a) || (code && low(code) !== low(o.codeHash)) || set.add(a).size > 4)) return null;
  }
  return [...set];
}

/** Of `held`, the whole pairs that read this partition. */
function partnersIn(rows: readonly ReleaseRow[], held: readonly string[], partition: string): Set<string> {
  return new Set(held.filter((x) => {
    const r = rows.find((y) => low(y.address) === x);
    return r?.partition !== undefined && samePartition(r.partition, partition) && partnersOf(rows, r).some((y) => held.includes(low(y.address)));
  }));
}

/** Those of `held` that read another partition than the account is on, and so prove nothing that it does there. One whose row names no partition is not judged. */
export function readsElsewhere(rows: readonly KernelReleaseVerifier[], held: readonly string[], partition: string): KernelReleaseVerifier[] {
  return held.flatMap((x) => rows.filter((r) => low(r.address) === low(x) && readsOnePartition(r) && r.partition !== undefined && !samePartition(r.partition, partition)).slice(0, 1));
}

export interface NextAdapterParams {
  chainId: bigint | number | string;
  kernel: string;
  /** `verifiers()` of the kernel (`readKernelVerifiers`). */
  current: readonly string[];
  release: KernelReleaseList;
  /** Where the account's data accounts are (`readAccountPartition`). */
  partition: string;
  /** The anchor of the pair to move to. Needed when the list has more than one pair for this partition. */
  anchor?: string;
  /** For accounts on several partitions or chains: of these anchors, the ones that a pair for this partition has are meant; when none has, it is as if none had been named. */
  anchors?: readonly string[];
  /** The address of its adapter for payments, and of the one for changes of control. Needed when the anchor has more than one of that role. */
  paymentsAdapter?: string;
  controlAdapter?: string;
  /** The level that Accumulate runs at on the partition (`KERNEL_V4_ENDS_AT_LEVEL`, `KERNEL_V5_BEGINS_AT_LEVEL`). Null or absent: not known, and then no change can be made. */
  updateLevel?: number | null;
  /** Which nodes gave that level: their hosts. An account is only given up on the word of two. */
  levelFrom?: readonly string[];
  /** Which nodes gave the partition: their hosts. */
  partitionFrom?: readonly string[];
  /**
   * The partition that Accumulate will move the account to, when its operators have said so. The step is then the one that gets the account ready for it: the pair of that partition is added beside the one that
   * works now, while that one can still prove it. Refused (`KERNEL_MOVING_TO`) when it is empty, or the partition that the account is on already.
   */
  movingTo?: string;
  /** With `movingTo`, when the account has two whole pairs for the partition it is on: the anchor of the one to keep until the move. Else the one stays that `anchors` names, or that the list names last. */
  keepAnchor?: string;
  /** The level that Accumulate runs at on THAT partition: the new pair works there only from `KERNEL_V5_BEGINS_AT_LEVEL` on. Null or absent: not known, and then that is said. */
  movingToLevel?: number | null;
}
export interface NextAdapterStep {
  /** `add`: the first change, `remove`: the second, `done`: nothing is left to do (with `movingTo`: until the account is moved). `clear`: before the first, adapters that read another partition go,
   * or with `movingTo` the older of two pairs, because an account has room for four. */
  state: 'clear' | 'add' | 'remove' | 'done';
  /** The change, as `buildKernelIntent` takes it for this leg. */
  ops: { kind: 'add' | 'remove'; addr: string; codeHash?: string }[];
  /** `update`: the change can be proven only from a later level of Accumulate on. `update_unknown`: the level is not known, so nothing can be said.
   * `special_proof`: at this level it can be proven only by a proof that gives no results, which the usual way does not make. In words: the first of `say`. Null: it can be made now. */
  waitsFor: 'update' | 'update_unknown' | 'special_proof' | null;
  /** What the account trusts besides the pair, by name or address, and keeps: also when all is done. */
  others: string[];
  /** Of these, the ones that the release list does not name: whoever stands behind one can move what the account holds. */
  unknown: string[];
  /** Of these, the ones for which nobody signs any more: they prove nothing, and whoever still has their keys can move what the account holds. */
  unsigned: string[];
  /** By when this change has to have run, in words, when there is an end. */
  deadline: string | null;
  /** What this change takes away of adapters that read another partition, by name, and the warning that goes with it: just before a move there, they are what the account will live by. */
  elsewhere?: { names: string[]; partitions: string[]; say: string };
  /** With `movingTo`: `ready` when the pair for that partition is there, and Accumulate runs a level there at which it works. */
  move?: { to: string; ready: boolean };
  /** The two verifiers it is about, by name. */
  pair: { payments: string; control: string };
  /** The same two by address, the one for payments first. */
  pairAddresses?: [string, string];
  /** What to do now, in plain words, in this order. */
  say: string[];
}

/** What takes away a pair for another partition: right after a move, and the end of the account just before one. Only a person can know which it is. */
function readsOther(rows: readonly KernelReleaseVerifier[], gone: readonly KernelReleaseVerifier[]): { elsewhere?: NonNullable<NextAdapterStep['elsewhere']> } {
  if (gone.length === 0) return {};
  const partitions = [...new Set(gone.map((r) => r.partition!))], names = gone.map((r) => `${rows.find((x) => low(x.address) === low(r.address))!.name} (${low(r.address)})`), many = gone.length > 1;
  return { elsewhere: { names, partitions, say: `If Accumulate is about to move the account to partition ${partitions.join(' or ')}, which ${names.join(' and ')} ${many ? 'read' : 'reads'}, do not make this change: ${many ? 'they are' : 'it is'} what it will pay through there. Ask again and name that partition (movingTo, --moving-to).` } };
}

/** Whether one of these lets a payment through at this level. One that the list does not name is not known to, and one for which nobody signs any more does not. */
const pays = (rows: readonly ReleaseRow[], xs: readonly string[], level: number): KernelReleaseVerifier[] => rows.filter((r) => xs.includes(low(r.address)) && r.nobodySigns !== true
  && (isPaired(r) ? r.role === 'payments' && level >= KERNEL_V5_BEGINS_AT_LEVEL : isValidatorVerifier(r) || level < KERNEL_V4_ENDS_AT_LEVEL));

interface Move { p: NextAdapterParams; rows: readonly ReleaseRow[]; held: readonly string[]; able: readonly string[]; dead: ReadonlySet<string>; nobody: string; missing: readonly KernelReleaseVerifier[]; a: KernelReleaseVerifier; c: KernelReleaseVerifier; target: string; stop: (m: string) => never; noRoom: (m: string) => never }

/** Nothing that the list knows proves a change now, and the account has one that the list does not name. */
function notKnownWhoProves(p: NextAdapterParams, strangers: readonly string[], both: string, held: readonly string[], more: object): never {
  const many = strangers.length > 1, runs = p.updateLevel ? `where Accumulate runs ${patchName(p.updateLevel)}, ` : '';
  return kernelFail(KERNEL_VERIFIERS_UNKNOWN, `On partition ${p.partition}, ${runs}nothing that the account has and the release list knows proves a change of its verifiers. It also has ${strangers.join(' and ')}, which the list does not name, so nobody can say from here whether ${many ? 'they prove' : 'it proves'} one. `
    + `Sign no change that adds ${both}, send nothing to the account, and do not give it up on this: find out what ${many ? 'they are' : 'it is'} and who stands behind ${many ? 'them' : 'it'}, and whether this is the newest release list. ${NOT_LOOKED_FOR}`,
    { partition: p.partition, level: p.updateLevel ?? null, verifiers: [...held], unknown: [...strangers], nodes: [...new Set(p.levelFrom ?? [])], ...more });
}

/**
 * The step before a move to another partition: the pair of that one is added beside what works now. Until the move, what is there pays, and after it the new pair does. Nothing is removed, except
 * the older of two pairs for this partition, where there is no room.
 */
function beforeMove({ p, rows, held, able, dead, nobody, missing, a, c, target, stop, noRoom }: Move): NextAdapterStep {
  const row = (x: string): ReleaseRow | undefined => rows.find((r) => low(r.address) === x);
  const nameOf = (x: string): string => (row(x) ? `${row(x)!.name} (${x})` : x), list = (xs: readonly string[]): string => xs.map(nameOf).join(' and ');
  const strangers = held.filter((x) => !row(x)), others = held.filter((x) => { const r = row(x); return r === undefined || !readsOnePartition(r); }), helpers = others.filter((x) => !dead.has(x) && !strangers.includes(x));
  const level = p.updateLevel ?? null, there = p.movingToLevel ?? null, both = missing.map((v) => v.name).join(' and ');
  const ends = patchName(KERNEL_V4_ENDS_AT_LEVEL), begins = patchName(KERNEL_V5_BEGINS_AT_LEVEL), here = `on partition ${p.partition}`;
  const pairAddresses: [string, string] = [low(a.address), low(c.address)];
  const rest = { pair: { payments: a.name, control: c.name }, pairAddresses, others: others.map(nameOf), unknown: strangers, unsigned: [...dead].map(nameOf), move: { to: target, ready: missing.length === 0 && there !== null && there >= KERNEL_V5_BEGINS_AT_LEVEL } };
  const known = [...(strangers.length ? [`The account has ${strangers.join(' and ')} too, which the release list does not name. Find out what it is: whoever stands behind it can move what the account holds.`] : []),
    ...(dead.size ? [`The account also has ${list([...dead])}, for which nobody signs any more: it proves nothing before the move or after it, and whoever still has its keys can move what the account holds.`] : [])];
  const lateFor = (what: string): string => `${what} has to have RUN before Accumulate moves the account: signed is not enough. After the move nothing that reads ${p.partition} proves it, and then only Accumulate can help, by moving the account back.`;
  const late = lateFor('It'), lateAdd = lateFor(`The change that adds ${both}`);
  const newPair = `${a.name} and ${c.name}`;

  // Until the move the account lives by what it has for this partition, and that has its own ends.
  const payers = level === null ? [] : pays(rows, able, level), can = level === null ? null : changeProof(rows, able, level);
  const old4 = able.filter((x) => { const r = row(x); return r !== undefined && readsOnePartition(r) && !isPaired(r); });
  const savers = able.filter((x) => row(x)?.role === 'control');
  const untilEnds = level !== null && level < KERNEL_V4_ENDS_AT_LEVEL && old4.length > 0 && helpers.length === 0 && !able.some((x) => row(x)?.role === 'payments');
  const halts = `${list(old4)} proves nothing from ${ends} on, and from there until the move ${savers.length ? `the account cannot pay; it can still be changed, by ${list(savers)}, but at ${begins} only by a proof that gives no results` : 'the account can neither pay nor be changed, by anybody'}. `
    + `If the move may come later than ${ends}, or not at all, ask again without a partition to move to: the pair for ${p.partition} keeps the account going.`;
  const poor = level === null ? [`It could not be read which level of Accumulate runs ${here}, so whether what the account has there pays now is not known.`]
    : payers.length === 0 ? [`Nothing that the release list names pays for the account ${here} now, where ${level === 0 ? `${ends} is not on yet` : `${patchName(level)} runs`}${level < KERNEL_V5_BEGINS_AT_LEVEL && able.some((x) => row(x)?.role === 'payments') ? `: that begins with ${begins}`
      : `, and it will not until the move: the account can be paid into and cannot pay${can === 'proves' ? '' : can === 'special' ? ', and its verifiers can be changed only by a proof that gives no results' : ', nor can its verifiers be changed'}`}.`]
      : level > KERNEL_V5_BEGINS_AT_LEVEL && payers.every(isPaired) ? [`Accumulate runs ${patchName(level)} ${here}. The release list does not say whether ${payers.map((r) => r.name).join(' and ')} knows that level: if it does not, nothing proves a payment there until the move.`] : [];
  const reach = there === null ? [`It could not be read which level of Accumulate runs on partition ${target}, and ${newPair} prove nothing before ${begins} runs on partition ${target}: do not let the account be moved before that.`]
    : there < KERNEL_V5_BEGINS_AT_LEVEL ? [`${newPair} prove nothing before ${begins} runs on partition ${target}: do not let the account be moved before that.`]
      : there > KERNEL_V5_BEGINS_AT_LEVEL ? [`Accumulate runs ${patchName(there)} on partition ${target}. The release list does not say whether ${a.name} knows that level: if it does not, only ${c.name} proves a change there, and nothing proves a payment.`] : [];

  if (missing.length === 0) {
    return { state: 'done', ...rest, deadline: null, waitsFor: null, ops: [], say: [
      `${rest.move.ready ? 'Ready for the move' : 'Not ready for the move yet, and there is nothing to sign for it'}: the account has ${newPair}, which read partition ${target}. Until it is there they prove nothing${payers.length ? `, and what it has for ${p.partition} pays as before` : ''}.`,
      ...reach, ...poor, ...(untilEnds ? [`That ends with ${ends} ${here}: ${halts}`] : []),
      'Before the move, let the payments that are signed run: one that is written before it and not proven by then may never run. Sign none while Accumulate moves the account.',
      `When it is on ${target}, ask again without a partition to move to: the next change removes what reads ${p.partition}.`, ...known] };
  }
  const waitOf = (x: ChangeProof | null): NextAdapterStep['waitsFor'] => (x === null ? 'update_unknown' : x === 'special' ? 'special_proof' : x === 'later' ? 'update' : null);
  const notYet = (w: NextAdapterStep['waitsFor']): string[] => (w === 'update_unknown' ? [`Not yet: it could not be read which level of Accumulate runs ${here}, and what can be proven hangs on that. Ask again.`]
    : w === 'special_proof' ? [`Not yet in the usual way: Accumulate runs ${patchName(level!)} ${here}, and what the account has proves this change only by a proof that gives no results. Have such a proof made for it, or ask again from the level after this one on.`]
      : w === 'update' ? [`Not yet: nothing that the account has proves a change before ${begins} runs ${here}, and it does not yet. Ask again when it is on.`] : []);
  const first = 'Let the payments that are signed and have not run finish first: every change of control voids them.';
  const passed = (): never => (strangers.length ? notKnownWhoProves(p, strangers, both, held, { pair: pairAddresses }) : kernelFail(KERNEL_UPDATE_PASSED, `Accumulate runs ${patchName(level!)} ${here}, and nothing that the account has proves a change there any more${nobody ? `: ${nobody}` : ''}. So nobody can prove the one that adds ${both} when it is written now. Do not sign it, and do not let the account be moved. ${NOT_LOOKED_FOR}`, { partition: p.partition, level, verifiers: [...held], nodes: [...new Set(p.levelFrom ?? [])] }));
  if (held.length + missing.length > 4) {
    if (can === 'never') return passed();
    // What reads neither this partition nor the one to move to is of no use before the move or after it, and goes first: a pair together, as half of one is refused.
    const stray = readsElsewhere(rows, held, p.partition).filter((r) => !samePartition(r.partition!, target));
    if (stray.length) {
      const waitsFor = waitOf(can), other = readsOther(rows, stray);
      return { state: 'clear', ...rest, ...other, deadline: late, waitsFor, ops: stray.map((r) => ({ kind: 'remove' as const, addr: low(r.address) })), say: [
        ...notYet(waitsFor), first,
        `This change removes ${stray.map((r) => r.name).join(' and ')}${stray.length > 1 ? ' together' : ''}, to make room for ${both} of partition ${target}: an account has room for four, and ${stray.length > 1 ? 'they read' : 'it reads'} neither ${p.partition}, where the account is, nor ${target}. What it has for ${p.partition} stays.`,
        other.elsewhere!.say, `When it has run, ask again: the pair for ${target} comes next, as soon as there is room. All of it has to have RUN before Accumulate moves the account.`, late, ...reach, ...poor, ...known] };
    }
    // In the middle of a change of pairs either pair does. The one that was asked for stays, else the one that the list names last.
    const home = partnersIn(rows, able, p.partition), pairs = rows.filter((r) => r.role === 'payments' && home.has(low(r.address))).flatMap((x) => partnersOf(rows, x).filter((y) => home.has(low(y.address))).map((y) => [x, y] as const));
    const meant = (p.keepAnchor ? [p.keepAnchor] : p.anchors ?? []).map(low), chosen = pairs.filter(([x]) => meant.includes(low(x.anchor!))).pop();
    if (p.keepAnchor && !chosen) return stop(`the account has no whole pair for partition ${p.partition} with the anchor ${p.keepAnchor}, so that one cannot be kept (keepAnchor, --keep-anchor)`);
    const keep = chosen ?? pairs[pairs.length - 1];
    const older = keep ? [...home].filter((x) => !keep.some((r) => low(r.address) === x)) : [];
    if (older.length) {
      const stay = able.filter((x) => !older.includes(x)), waitsFor = waitOf(level === null ? null : changeProof(rows, stay, level)), kept = keep!.map((r) => r.name).join(' and '), names = older.map((x) => row(x)!.name).join(' and ');
      return { state: 'clear', ...rest, deadline: late, waitsFor, ops: older.map((addr) => ({ kind: 'remove' as const, addr })), say: [
        ...notYet(waitsFor), first,
        `This change removes ${names}${older.length > 1 ? ' together' : ''}, to make room for ${both} of partition ${target}: an account has room for four. ${kept} stay${waitsFor === null ? ', prove it, and pay until the move' : ''}.${chosen ? '' : ` The release list names ${names} first, and so it is taken for the older one. To keep it instead, name its anchor ${older.map((x) => row(x)!.anchor)[0]} (keepAnchor, --keep-anchor).`} Make it only if the people who run Accumulate have told you that they move the account there: no chain says so.`,
        `When it has run, ask again: the next change adds ${both}. Both have to have RUN before Accumulate moves the account.`, late, ...reach, ...poor, ...known] };
    }
    if (level === null) return noRoom(`the account has ${held.length} verifiers and room for four, so ${both} for partition ${target} do not fit beside them. Which can go hangs on the level of Accumulate ${here}, and that could not be read. Ask again. ${lateAdd}`);
    // What still pays or proves on this partition stays: a whole pair, and whatever is alone in being able to.
    // And what is there already of the new pair is what the account is to have. Version 4 of that partition works there until its end: it goes when nothing else can, and only when that makes the room.
    const wanted = (x: string): boolean => { const r = row(x); return r?.partition !== undefined && readsOnePartition(r) && samePartition(r.partition, target) && (isPaired(r) || !dead.has(x)); };
    const spareAt = (l: number): string[] => {
      const can = held.filter((x) => { const stay = able.filter((y) => y !== x); return !home.has(x) && changeProof(rows, stay, l) === 'proves' && (pays(rows, able, l).length === 0 || pays(rows, stay, l).length > 0); });
      const all = can.filter((x) => !wanted(x)), allowed = can.filter((x) => mayGo(x, { rows, current: held, partition: p.partition, movingTo: target }));
      const last = held.length + missing.length > 5 ? [] : allowed.filter((x) => wanted(x) && !isPaired(row(x)!)), first = allowed.filter((x) => !wanted(x));
      const spare = first.length ? first : last.length ? last : all, idle = spare.filter((x) => dead.has(x));
      return idle.length ? idle : spare;
    };
    const spare = spareAt(level), later = spare.length || level >= KERNEL_V5_BEGINS_AT_LEVEL ? [] : spareAt(KERNEL_V5_BEGINS_AT_LEVEL);
    const early = spare.some(wanted) ? ` ${list(spare)} ${spare.length > 1 ? 'are of version 4 and work' : 'is of version 4 and works'} on partition ${target} only until ${ends}, so ${spare.length > 1 ? 'one' : 'it'} can go although the review of that change warns of it. ${reach.join(' ')}`.trimEnd() : '';
    return noRoom(`the account has ${held.length} verifiers and room for four, so ${both} for partition ${target} do not fit beside them. ${spare.length ? `Remove one of these in a change of its own first, and nothing else: ${list(spare)}.${early}` : `None of them can go now without leaving the account with nothing that works until the move.${later.length ? ` Ask again when ${begins} runs ${here}: then ${list(later)} can go. Do not let the account be moved before that.` : ''}`} ${lateAdd}`);
  }
  if (can === 'never') return passed();
  const waitsFor = waitOf(can), by = untilEnds ? `${late} And it has to be written on Accumulate ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before ${ends} comes ${here} too: ${halts}` : late;
  return {
    state: 'add', ...rest, deadline: by, waitsFor, ops: missing.map((v) => ({ kind: 'add' as const, addr: v.address, codeHash: v.codeHash })),
    say: [
      ...notYet(waitsFor), first,
      `This change adds ${both}, which read${missing.length > 1 ? '' : 's'} partition ${target}, beside what the account has for ${p.partition}. Make it only if the people who run Accumulate have told you that they move the account there: no chain says so.`,
      by, 'Remove nothing in this change. When it has run, ask again.', ...reach, ...(level === null ? [] : poor), ...known],
  };
}

/** The word for a move, as it was given: refused when it names nothing. An unset variable in a script would else ask for the opposite, the removal of what was got ready. */
export const partitionToMoveTo = (given: unknown): string => (typeof given === 'string' && given.trim() !== '' ? given.trim()
  : kernelFail(KERNEL_MOVING_TO, 'the partition to move to is empty (movingTo, --moving-to). Name the one that the people who run Accumulate have told you, e.g. BVN2, or leave it out when no move is coming.'));

/** Moving a kernel account on to the next pair of adapters: which of the two changes comes now, and what to do before and after it. Nothing is read or sent, so a change that waits on Accumulate is not seen: `kernelNext` sees it. */
export function nextAdapterStep(p: NextAdapterParams): NextAdapterStep {
  const stop = (m: string): never => kernelFail(KERNEL_NEXT_PAIR, m);
  const rows = releaseRows(p.release, p.chainId);
  const target = p.movingTo === undefined ? null : partitionToMoveTo(p.movingTo);
  const goal = target ?? p.partition;
  const pairs = rows.filter((r) => r.role === 'payments' && !r.nobodySigns && r.partition && samePartition(r.partition, goal)).flatMap((a) => partnersOf(rows, a).map((c) => ({ a, c })));
  const picked = (given: string | undefined, is: string): boolean => !given || low(is) === low(given);
  const held = p.current.map(low).filter((x) => x !== NOBODY);
  // Those that read another partition prove nothing here, whatever the level: they count as held and never as able.
  const elsewhere = readsElsewhere(rows, held, p.partition), away = new Set(elsewhere.map((r) => low(r.address)));
  const silent = unsignedOf(rows, held), dead = new Set(silent.map((r) => low(r.address)));
  const able = held.filter((x) => !away.has(x) && !dead.has(x));
  const nobody = silent.length ? `nobody signs for ${silent.map((r) => (low(r.name) === low(r.address) ? r.name : `${r.name} (${low(r.address)})`)).join(' and ')} any more` : '';
  if (silent.length === held.length && silent.length) {
    return kernelFail(KERNEL_NOBODY_SIGNS, `The account has only ${silent.map((r) => r.name).join(' and ')}, and ${nobody}. So no payment from it and no change of its verifiers can be proven, by anybody, CERTEN included, and that does not come back: what it holds stays there. `
      + 'Sign nothing for it and send nothing to it. Make a new kernel account and use that one.', { partition: p.partition, verifiers: held });
  }
  // Before a pair is chosen: that nothing can prove anything here is so whatever there is to move to.
  if (elsewhere.length && able.length === 0) {
    const from = [...new Set(p.partitionFrom ?? [])];
    // The pair of the partition it is to be moved to is there already: then the move is the help.
    const soon = target === null ? [] : [...partnersIn(rows, held.filter((x) => !dead.has(x)), target)];
    if (soon.length) {
      const names = soon.map((x) => rows.find((r) => low(r.address) === x)!.name).join(' and ');
      return kernelFail(KERNEL_PARTITION_MOVED, `The account is on partition ${p.partition}, and nothing that it has can prove a payment there or a change of its verifiers${nobody ? `: ${nobody}, and ${names} read ${target}` : `: ${names} read ${target}`}. `
        + `So there is nothing to make ready and nothing to sign. ${names} work when Accumulate has moved the account to ${target}, and ${patchName(KERNEL_V5_BEGINS_AT_LEVEL)} runs there: ask again then, without a partition to move to. Until it is there, send nothing to the account.`,
        { partition: p.partition, movingTo: target, verifiers: held, reads: [...new Set(elsewhere.map((r) => r.partition))] });
    }
    return kernelFail(KERNEL_PARTITION_MOVED, `Accumulate says that the account is on partition ${p.partition}, and of its verifiers ${elsewhere.map((r) => `${r.name} (${low(r.address)}) reads ${r.partition}`).join(', ')}${nobody ? `, and ${nobody}` : ''}. So none of them can prove a change of its verifiers, nor a payment. `
      + `Do not sign one now, and send nothing to the account. ${from.length > 1 ? `${from.join(' and ')} both say so: only Accumulate can help, by moving the account back.`
        : 'Do not give it up on the answer of one Accumulate node: ask a second one of somebody else where the account is (secondAccumulateRpc, --second-accumulate-rpc). If that says the same, only Accumulate can help, by moving the account back.'}`,
      { partition: p.partition, verifiers: held, reads: [...new Set(elsewhere.map((r) => r.partition))] });
  }
  if (target !== null && samePartition(target, p.partition)) {
    return kernelFail(KERNEL_MOVING_TO, `the account is on partition ${p.partition} already, so it is not to be moved there. If Accumulate has moved it since you last asked, leave the partition to move to out (movingTo, --moving-to): the next change then removes what reads another one. `
      + 'If not, name the partition that the people who run Accumulate have told you.', { partition: p.partition, movingTo: target });
  }
  const meant = p.anchor ? [low(p.anchor)] : (p.anchors ?? []).map(low).filter((x) => pairs.some((y) => low(y.a.anchor!) === x));
  const wanted = pairs.filter((x) => (meant.length === 0 || meant.includes(low(x.a.anchor!))) && picked(p.paymentsAdapter, x.a.address) && picked(p.controlAdapter, x.c.address));
  // Marked ones are in no pair. Where that leaves none, it is said which they are.
  const unsignedHere = wanted.length ? [] : rows.filter((r) => r.nobodySigns === true && r.partition && samePartition(r.partition, goal) && (meant.length === 0 || (!!r.anchor && meant.includes(low(r.anchor))))
    && ((r.role === 'payments' && picked(p.paymentsAdapter, r.address)) || (r.role === 'control' && picked(p.controlAdapter, r.address))));
  if (unsignedHere.length > 0) {
    return stop(`the release list says that nobody signs for ${unsignedHere.map((r) => `${r.name} (${low(r.address)})`).join(' and ')} any more, and has no other pair for partition ${goal} on chain ${p.chainId}${p.anchor ? ` with the anchor ${p.anchor}` : ''}. There is nothing to move to by this list. Is it the right one, and the newest?`);
  }
  if (wanted.length === 0) return stop(`the release list has no pair of adapters for partition ${goal} on chain ${p.chainId}${[p.anchor && ` with the anchor ${p.anchor}`, p.paymentsAdapter && ` with ${p.paymentsAdapter} for payments`, p.controlAdapter && ` with ${p.controlAdapter} for changes of control`].filter(Boolean).join(',')}`);
  if (wanted.length > 1) return stop(`the release list has ${wanted.length} pairs for partition ${goal}; name the anchor of the one to move to, or its adapters where they share the anchor (paymentsAdapter, controlAdapter): ${wanted.map((x) => `${x.a.anchor} (${x.a.name} ${x.a.address}, ${x.c.name} ${x.c.address})`).join(', ')}`);
  const { a, c } = wanted[0]!;
  const pair = { payments: a.name, control: c.name };
  const missing = [a, c].filter((v) => !held.includes(low(v.address)));
  const pairAddresses: [string, string] = [low(a.address), low(c.address)];
  /** The release list and the pair are clear, and there is no room: a change that makes room can be under way, which `kernelNext` looks for. */
  const noRoom = (m: string): never => kernelFail(KERNEL_NEXT_PAIR, m, { room: false, pair: pairAddresses, missing: missing.length, verifiers: held });
  if (target !== null) return beforeMove({ p, rows, held, able, dead, nobody, missing, a, c, target, stop, noRoom });
  const old = held.filter((x) => { const r = rows.find((y) => low(y.address) === x); return x !== low(a.address) && x !== low(c.address) && r !== undefined && readsOnePartition(r); });
  const strangers = held.filter((x) => !rows.some((r) => low(r.address) === x));
  const nameOf = (x: string): string => { const r = rows.find((y) => low(y.address) === x); return r ? `${r.name} (${x})` : x; };
  const others = held.filter((x) => { const r = rows.find((y) => low(y.address) === x); return r === undefined || !readsOnePartition(r); });
  const known = [
    ...(elsewhere.length ? [`${elsewhere.map((r) => `${r.name} (${low(r.address)}) reads partition ${r.partition}`).join(' and ')}, and the account is on ${p.partition}: ${elsewhere.length > 1 ? 'they prove' : 'it proves'} nothing that the account does there.`] : []),
    ...(strangers.length ? [`The account has ${strangers.join(' and ')} too, which the release list does not name. Find out what it is: whoever stands behind it can move what the account holds.`] : []),
    ...(others.length > strangers.length + dead.size ? [`The account also trusts ${others.filter((x) => !strangers.includes(x) && !dead.has(x)).map(nameOf).join(' and ')}, for which the validators sign, and keeps it: whoever has their keys can move what the account holds.`] : []),
    ...(silent.length ? [`The account also has ${[...dead].map(nameOf).join(' and ')}, for which nobody signs any more, and keeps it: it proves nothing, and whoever still has its keys can move what the account holds. When the account has a pair that works, remove it in a change of its own.`] : []),
  ];
  const rest = { pair, pairAddresses, others: others.map(nameOf), unknown: strangers, unsigned: [...dead].map(nameOf), deadline: null };
  /** Those besides the pair that may prove something, and of these the ones that are known to. */
  const helpers = others.filter((x) => !dead.has(x)), proving = helpers.filter((x) => !strangers.includes(x));
  const isOld = (x: string): boolean => { const r = rows.find((y) => low(y.address) === x); return r !== undefined && readsOnePartition(r) && !isPaired(r) && !away.has(x); };
  const level = p.updateLevel ?? null;
  const ends = patchName(KERNEL_V4_ENDS_AT_LEVEL), begins = patchName(KERNEL_V5_BEGINS_AT_LEVEL), here = `on partition ${p.partition}`;
  const list = (xs: readonly string[]): string => xs.map(nameOf).join(' and ');
  const both = missing.map((v) => v.name).join(' and ');
  // Room for four: what reads another partition is of no use here and goes first, pairs together. One that can still prove is never sent away for it.
  const clear = missing.length > 0 && held.length + missing.length > 4 && elsewhere.length > 0;
  const state = clear ? 'clear' as const : missing.length ? 'add' as const : old.length ? 'remove' as const : 'done' as const;
  const ops = clear ? elsewhere.map((r) => ({ kind: 'remove' as const, addr: low(r.address) })) : missing.length ? missing.map((v) => ({ kind: 'add' as const, addr: v.address, codeHash: v.codeHash })) : old.map((addr) => ({ kind: 'remove' as const, addr }));
  if (level === null) {
    return { state, ...rest, waitsFor: 'update_unknown', ops, say: [
      `Not yet: it could not be read which level of Accumulate runs ${here}, and what can be proven hangs on that: a verifier of statement version 4 proves nothing from ${ends} on, one of version 5 nothing before ${begins}. Make no change until it is known. Ask again.`, ...known] };
  }
  const between = level >= KERNEL_V4_ENDS_AT_LEVEL && level < KERNEL_V5_BEGINS_AT_LEVEL;
  const neither = `Accumulate runs ${patchName(level)} ${here} and not yet ${begins}. At this level neither a verifier of statement version 4 nor one of version 5 proves anything.`;
  const newer = level > KERNEL_V5_BEGINS_AT_LEVEL ? [`Accumulate runs ${patchName(level)} ${here}. The release list does not say whether ${a.name} knows that level: if it does not, only ${c.name} proves a change, and nothing proves a payment.`] : [];
  const first = 'Let the payments that are signed and have not run finish first: every change of control voids them.';
  if (missing.length) {
    const can = changeProof(rows, able, level);
    if (held.length > 0 && can === 'never') {
      if (strangers.length) return notKnownWhoProves(p, strangers, both, held, { pair: pairAddresses });
      const from = [...new Set(p.levelFrom ?? [])];
      return kernelFail(KERNEL_UPDATE_PASSED, `Accumulate runs ${patchName(level)} ${here}, and the account has only ${list(able)}, which proves nothing from ${ends} on${nobody ? `, and ${nobody}` : ''}. So nobody can prove a change that adds ${both} and is written now. Do not sign one now. ${NOT_LOOKED_FOR} ${from.length > 1
        ? `${from.join(' and ')} both say so. Make a new kernel account, and send nothing more to this one.`
        : `This rests on the answer of one Accumulate node${from.length ? ` (${from[0]})` : ''}: do not give the account up on it. Ask a second node of somebody else first (secondAccumulateRpc, --second-accumulate-rpc), and send nothing to the account meanwhile.`}`, { partition: p.partition, level, verifiers: held, nodes: from });
    }
    // Beside version 4: a verifier for changes of control alone, which saves the account and does not pay.
    const savers = able.filter((x) => rows.some((r) => low(r.address) === x && r.role === 'control' && readsOnePartition(r)));
    const paysLater = able.some((x) => rows.some((r) => low(r.address) === x && r.role === 'payments' && readsOnePartition(r)));
    const bySaver = `${list(savers)} proves a change at ${begins} only by a proof that gives no results, which the usual way does not make, and in the usual way from the level after it on`;
    if (!clear && held.length + missing.length > 4) {
      const all = held.filter((x) => { const r = rows.find((y) => low(y.address) === x); return !(r && isPaired(r)) && changeProof(rows, able.filter((y) => y !== x), level) === 'proves'; });
      const allowed = all.filter((x) => mayGo(x, { rows, current: held, partition: p.partition }));
      const spare = allowed.length ? allowed : all;
      return noRoom(`the account has ${held.length} verifiers and room for four, so ${both} do not fit. ${spare.length ? `Remove one of these in a change of its own first, and nothing else: ${list(spare)}.` : 'None of them can go now without leaving the account with nobody who can prove the next change.'}`);
    }
    const wait = between || can !== 'proves';
    // When version 4 ends, somebody has to be left who is known to prove a change: the validators' verifier, or a pair. One that is not on the list is not.
    const deadline = level < KERNEL_V4_ENDS_AT_LEVEL && held.some(isOld) && proving.length === 0 && !paysLater;
    const by = deadline ? `Have it RUN before ${ends} comes ${here}. At the least everybody has to have signed it, so that it is written on Accumulate ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before that: then it can still be proven and run afterwards, until its window ends. One signature after that is too late. ${list(held.filter(isOld))} proves nothing from there on, and ${savers.length ? `then the account cannot pay. It could still be changed: ${bySaver}.` : strangers.length ? `whether ${strangers.join(' and ')} proves anything is not known: if not, nobody can then pay from the account or change it.` : 'an account with nothing else can then neither pay nor be changed, by anybody.'}` : null;
    const sure = able.filter((x) => !strangers.includes(x));
    const doing = clear ? `This change removes ${elsewhere.map((r) => r.name).join(' and ')}${elsewhere.length > 1 ? ' together' : ''}, to make room for ${both}: an account has room for four.` : `This change adds ${both}.`;
    const other = clear ? readsOther(rows, elsewhere) : {};
    return {
      state, ...rest, ...other, deadline: by, waitsFor: can === 'special' ? 'special_proof' : wait ? 'update' : null, ops,
      say: [
        ...(can === 'special' ? [`Not yet in the usual way: Accumulate runs ${patchName(level)} ${here}, and of what the account has only ${list(savers)} can prove this change now, by a proof that gives no results; an ordinary proof gives them. The account is not lost, so do not give it up. There are two ways: have such a proof made for this change (${ops.map((o) => ('codeHash' in o ? `add ${o.addr} with code ${o.codeHash}` : `remove ${o.addr}`)).join(', ')}; \`kernel build\` and \`kernel send\` take it), or ask again when the level after ${begins} is on, from which ${list(savers)} proves it as usual.`]
          : wait ? [`Not yet: ${between ? `${neither} Make no change now.` : `no verifier that the account has proves a change before ${begins} runs ${here}, and it does not yet.`}${!paysLater && savers.length && proving.length === 0 ? ` The account is not lost: ${bySaver}.` : ''} Ask again when ${begins} is on.`] : []),
        first, ...(other.elsewhere ? [other.elsewhere.say] : []), `${doing} ${!wait ? `${away.size || dead.size || strangers.length ? list(sure) : 'The verifiers that the account has now'} ${(away.size || dead.size || strangers.length) && sure.length === 1 ? 'proves' : 'prove'} it.` : can !== 'special' && (paysLater || proving.length > 0) ? `The verifiers that the account has now prove it from ${begins} on.` : ''}`.trim(),
        ...(by ? [by] : []),
        ...(clear ? [`When it has run, ask again: the next change adds ${both}.`] : old.length ? [`Remove nothing in this change. When it has run, ask again: the second change removes the old one. ${old.some(isOld)
          ? `The two never work at the same time: ${list(old.filter(isOld))} proves payments and changes until ${ends} comes, ${a.name} and ${c.name} from ${begins} on, and between the two nothing is proven. The second change can be proven only from ${begins} on, and then there is no hurry.`
          : old.every((x) => away.has(x)) ? '' : `From ${begins} on both pairs work, and you can stop here for a while.`}`.trimEnd()] : []), ...newer, ...known],
    };
  }
  if (old.length) {
    const names = old.map((x) => rows.find((r) => low(r.address) === x)!.name).join(' and ');
    const wait = level < KERNEL_V5_BEGINS_AT_LEVEL;
    const other = readsOther(rows, elsewhere.filter((r) => old.includes(low(r.address))));
    return {
      state, ...rest, ...other, waitsFor: wait ? 'update' : null, ops,
      say: [
        ...(wait ? [`Not yet: ${between ? `${neither} Make no change now.` : `${a.name} and ${c.name} prove nothing before ${begins} runs ${here}, and it does not yet.${old.some(isOld) ? ` Until ${ends} comes, ${list(old.filter(isOld))} is what works: do not remove it.` : ''}`} Ask again when ${begins} is on.`] : []),
        first, ...(other.elsewhere ? [other.elsewhere.say] : []),
        `This change removes ${names} together.${old.some(isOld) ? ` There is no hurry: ${list(old.filter(isOld))} proves nothing any more from ${ends} on.` : ''} ${helpers.length === 0
          ? `It has to be proven through ${a.name}: a verifier cannot prove its own removal, and ${c.name} takes a change with an ordinary proof only under rules that ${a.name} does not know.`
          : `${helpers.map(nameOf).join(' and ')} stays too and ${proving.length ? 'can' : 'may, for all that is known,'} prove it in the place of ${a.name}, so that it runs does not show that ${a.name} works. Let one payment from this account run through ${a.name} first, and see in its receipt that it did.`}`, ...newer, ...known],
    };
  }
  return { state, ...rest, waitsFor: null, ops: [], say: [
    `Done: the account has ${a.name} and ${c.name}, and no older adapter. The old pair is gone; nothing is left to change.${helpers.length ? ` It still trusts ${helpers.map(nameOf).join(' and ')} as well.` : ''}`,
    ...(level < KERNEL_V5_BEGINS_AT_LEVEL ? [`${between ? neither : `${begins} is not on yet ${here}.`} Until ${begins} is on, ${a.name} and ${c.name} prove nothing.`] : []), ...newer, ...known] };
}
