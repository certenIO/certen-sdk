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
/** Reads the blocks of one partition. */
const readsOnePartition = (v: KernelReleaseVerifier): boolean => !isValidatorVerifier(v);

/** Whether the account's partition has to be known for these operations: one adds a verifier that reads one partition, or removes any, and what stays has to work there. */
export function needsPartition(release: KernelReleaseList | null | undefined, chainId: bigint, ops: readonly KernelOp[]): boolean {
  const rows: unknown = release?.chains?.[chainId.toString()]?.verifiers;
  return Array.isArray(rows) && ops.some((o) => o.kind === KERNEL_OP_REMOVE || o.kind === KERNEL_OP_ADD && rows.some((r: KernelReleaseVerifier) => low(r?.address) === low(o.addr) && readsOnePartition(r)));
}

/** The rows that can be the other half of `v`: of the other role, with its anchor and its partition. An anchor can have two adapters of one role. */
function partnersOf(rows: readonly KernelReleaseVerifier[], v: KernelReleaseVerifier): KernelReleaseVerifier[] {
  if (!v.anchor || !v.partition || (v.role !== 'payments' && v.role !== 'control')) return [];
  return rows.filter((x) => x.role === (v.role === 'payments' ? 'control' : 'payments') && x.anchor && low(x.anchor) === low(v.anchor!) && x.partition && samePartition(x.partition, v.partition!));
}

export interface VerifierChange {
  ops: readonly KernelOp[];
  /** The verifiers that the release list has for this chain. */
  rows: readonly KernelReleaseVerifier[];
  /** Those the kernel has now, when it is known. */
  current?: readonly string[] | undefined;
  /** Where the kernel's data accounts are, when it is known. */
  partition?: string | undefined;
  /** Where its account for payments is, when that is known. */
  paymentPartition?: string | undefined;
}
export interface VerifierProblem { rule: KernelReviewRule; level: 'refuse' | 'warn'; message: string }

const HOW = 'Two changes move an account on: the first adds the new pair, the second, proven through the new pair, removes the old one';

/** What is wrong with a change of the verifiers of an EVM kernel: another partition, half of a pair, or the two changes made in one. */
export function verifierProblems(c: VerifierChange): VerifierProblem[] {
  const out: VerifierProblem[] = [];
  const refuse = (rule: KernelReviewRule, message: string): void => { out.push({ rule, level: 'refuse', message }); };
  const now = c.current && new Set(c.current.map(low).filter((a) => a !== NOBODY));
  const byAddress = (a: string): KernelReleaseVerifier | undefined => c.rows.find((r) => low(r.address) === a);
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
    else if (!samePartition(row.partition, home.is)) refuse('verifier_partition', `${word(a)} reads partition ${row.partition}, but ${c.partition ? 'the data accounts of the kernel account are' : `${home.why} is`} on ${home.is}: it can prove nothing that the account writes`);
  }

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
/** Accumulate runs its update on the partition, and every verifier of the kernel reads only blocks from before it: nobody can change the account any more. */
export const KERNEL_UPDATE_PASSED = 'KERNEL_UPDATE_PASSED';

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
  /** The address of its adapter for payments, and of the one for changes of control. Needed when the anchor has more than one of that role. */
  paymentsAdapter?: string;
  controlAdapter?: string;
  /** Does Accumulate run with KourouPatch2 on the partition? A verifier without a `role` (statement version 4) reads only blocks from before it, one with a role (version 5) only blocks with it. Null or absent: not known. */
  updated?: boolean | null;
}
export interface NextAdapterStep {
  /** `add`: the first change, `remove`: the second, `done`: nothing is left to do. */
  state: 'add' | 'remove' | 'done';
  /** The change, as `buildKernelIntent` takes it for this leg. */
  ops: { kind: 'add' | 'remove'; addr: string; codeHash?: string }[];
  /** The change can be proven only when Accumulate runs its update on the partition, and it does not yet. */
  waitsForUpdate: boolean;
  /** What the account trusts besides the pair, by name or address, and keeps: also when all is done. */
  others: string[];
  /** The two verifiers it is about, by name. */
  pair: { payments: string; control: string };
  /** What to do now, in plain words, in this order. */
  say: string[];
}

/** Moving a kernel account on to the next pair of adapters: which of the two changes comes now, and what to do before and after it. Nothing is read or sent. */
export function nextAdapterStep(p: NextAdapterParams): NextAdapterStep {
  const stop = (m: string): never => kernelFail(KERNEL_NEXT_PAIR, m);
  const rows = p.release?.chains?.[BigInt(p.chainId).toString()]?.verifiers ?? [];
  const pairs = rows.filter((r) => r.role === 'payments' && r.partition && samePartition(r.partition, p.partition)).flatMap((a) => partnersOf(rows, a).map((c) => ({ a, c })));
  const picked = (given: string | undefined, is: string): boolean => !given || low(is) === low(given);
  const wanted = pairs.filter((x) => picked(p.anchor, x.a.anchor!) && picked(p.paymentsAdapter, x.a.address) && picked(p.controlAdapter, x.c.address));
  if (wanted.length === 0) return stop(`the release list has no pair of adapters for partition ${p.partition} on chain ${p.chainId}${[p.anchor && ` with the anchor ${p.anchor}`, p.paymentsAdapter && ` with ${p.paymentsAdapter} for payments`, p.controlAdapter && ` with ${p.controlAdapter} for changes of control`].filter(Boolean).join(',')}`);
  if (wanted.length > 1) return stop(`the release list has ${wanted.length} pairs for partition ${p.partition}; name the anchor of the one to move to, or its adapters where they share the anchor (paymentsAdapter, controlAdapter): ${wanted.map((x) => `${x.a.anchor} (${x.a.name} ${x.a.address}, ${x.c.name} ${x.c.address})`).join(', ')}`);
  const { a, c } = wanted[0]!;
  const held = p.current.map(low).filter((x) => x !== NOBODY);
  const pair = { payments: a.name, control: c.name };
  const missing = [a, c].filter((v) => !held.includes(low(v.address)));
  const old = held.filter((x) => { const r = rows.find((y) => low(y.address) === x); return x !== low(a.address) && x !== low(c.address) && r !== undefined && readsOnePartition(r); });
  const strangers = held.filter((x) => !rows.some((r) => low(r.address) === x));
  const nameOf = (x: string): string => { const r = rows.find((y) => low(y.address) === x); return r ? `${r.name} (${x})` : x; };
  const others = held.filter((x) => { const r = rows.find((y) => low(y.address) === x); return r === undefined || !readsOnePartition(r); });
  const known = [
    ...(strangers.length ? [`The account has ${strangers.join(' and ')} too, which the release list does not name. Find out what it is: whoever stands behind it can move what the account holds.`] : []),
    ...(others.length > strangers.length ? [`The account also trusts ${others.filter((x) => !strangers.includes(x)).map(nameOf).join(' and ')}, for which the validators sign, and keeps it: whoever has their keys can move what the account holds.`] : []),
  ];
  const rest = { pair, others: others.map(nameOf) };
  const isOld = (x: string): boolean => { const r = rows.find((y) => low(y.address) === x); return r !== undefined && readsOnePartition(r) && !isPaired(r); };
  const updated = p.updated ?? null;
  const where = `Accumulate's update (KourouPatch2) on partition ${p.partition}`;
  const unread = `It could not be read whether ${where} is on.`;
  const first = 'Let the payments that are signed and have not run finish first: every change of control voids them.';
  if (missing.length) {
    const both = missing.map((v) => v.name).join(' and ');
    // A verifier of version 4 proves nothing in a block with the update, one of version 5 nothing in a block without it.
    const onlyOld = held.length > 0 && held.every(isOld);
    if (onlyOld && updated === true) {
      return kernelFail(KERNEL_UPDATE_PASSED, `${where} is on, and the account has only ${held.map(nameOf).join(' and ')}, which reads nothing from there on. So nobody can change this account any more, and nothing can be paid from it: the change that adds ${both} would have had to run before. `
        + 'Do not sign one now. Make a new kernel account, and send nothing more to this one.', { partition: p.partition, verifiers: held });
    }
    if (held.length + missing.length > 4) return stop(`the account has ${held.length} verifiers and room for four; remove one that is not part of a pair in a change of its own first`);
    const needsUpdate = updated === false && others.length === 0 && held.length > 0 && !held.some(isOld);
    return {
      state: 'add', ...rest, waitsForUpdate: needsUpdate, ops: missing.map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })),
      say: [first, `This change adds ${both}. The verifiers that the account has now prove it.`,
        ...(onlyOld ? [`${updated === null ? `${unread} If it is on, this change can never run, and nobody can change this account any more. If not, it` : `It`} has to have RUN before ${where} comes: signed is not enough. ${held.map(nameOf).join(' and ')} reads no block from there on, and an account with nothing else can then neither pay nor be changed, by anybody, ever.`] : []),
        ...(old.length ? [`Remove nothing in this change. When it has run, ask again: the second change removes the old one. ${old.some(isOld)
          ? `The two never work at the same time: until the update ${old.filter(isOld).map(nameOf).join(' and ')} proves payments and changes, and from it on ${a.name} and ${c.name}. The second change can be proven only after the update, and then there is no hurry.`
          : 'Until then both pairs work, and you can stop here for a while.'}`] : []), ...known],
    };
  }
  if (old.length) {
    const names = old.map((x) => rows.find((r) => low(r.address) === x)!.name);
    return {
      state: 'remove', ...rest, waitsForUpdate: updated === false, ops: old.map((addr) => ({ kind: 'remove', addr })),
      say: [first, ...(updated === null ? [`${unread} Before it, ${a.name} and ${c.name} prove nothing: then do not make this change yet.`] : []),
        `This change removes ${names.join(' and ')} together.${old.some(isOld) ? ` There is no hurry: ${names.join(' and ')} proves nothing any more from the update on.` : ''} ${others.length === 0
          ? `It has to be proven through ${a.name}: a verifier cannot prove its own removal, and ${c.name} takes only changes under rules that ${a.name} does not know.`
          : `${others.map(nameOf).join(' and ')} stays too and can prove it in the place of ${a.name}, so that it runs does not show that ${a.name} works. Let one payment from this account run through ${a.name} first, and see in its receipt that it did.`}`, ...known],
    };
  }
  return { state: 'done', ...rest, waitsForUpdate: false, ops: [], say: [
    `Done: the account has ${a.name} and ${c.name}, and no older adapter. The old pair is gone; nothing is left to change.${others.length ? ` It still trusts ${others.map(nameOf).join(' and ')} as well.` : ''}`,
    ...(updated === false ? [`${where} is not on yet: until then ${a.name} and ${c.name} prove nothing.`] : []), ...known] };
}
