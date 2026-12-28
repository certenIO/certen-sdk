/**
 * Many kernel accounts on their way to the next pair of adapters: `kernelNext` for each of a list, and who is left. Reads only. The keys of an account are its owner's, so
 * nothing here signs: what comes out is what each owner has to be asked for, and since when. Every account that went in comes out, also one that cannot be read or moved, and
 * one that an earlier look had and the list no longer names.
 */
import { CertenError } from '../errors.js';
import { kernelNext, type KernelNext, type KernelNextParams } from './context.js';
import { isKernelMidnightChain } from './midnight.js';
import { usualAccount } from './context.js';
import { checkKernelUrl, kernelFail } from './wire.js';
import type { KernelEvmReader } from './build.js';

export interface KernelFleetAccount {
  chainId: bigint | number | string;
  kernel: string;
  /** The data account for changes of verifiers. */
  control: string;
  /** The data account for payments; default `kernel` under the same identity. */
  account?: string | undefined;
  /** What is wrong with the entry itself, for example that the list says two things about it: it is then `refused` with these words and not looked at. */
  problem?: string | undefined;
  /** The partition that Accumulate will move it to, when its operators have said so (`KernelNextParams.movingTo`). Never take it from a public list: it is a person's word. */
  movingTo?: string | undefined;
}

/**
 * `sign`: the change can be made now, and nobody has begun. `signing`: it waits for more signatures. `running`: it is signed and has not run. `waiting`: something else has to end first
 * (`waits` says what), or it is ready for a move (`movingTo`), and the old adapters go after it. `done`: nothing is left. `refused`: this account cannot be moved as it is, `code` and `say` say why, and what can be done
 * about it. `unread`: it could not be looked at now.
 */
export type KernelFleetState = 'sign' | 'signing' | 'running' | 'waiting' | 'done' | 'refused' | 'unread';

export interface KernelFleetRow {
  chainId: string;
  kernel: string;
  control: string;
  account?: string;
  /** As it was given. */
  movingTo?: string;
  /** What the change that is due would take away of adapters for another partition, and why that may be wrong (`NextAdapterStep.elsewhere`). */
  elsewhere?: KernelNext['elsewhere'];
  state: KernelFleetState;
  /** Which change is due (`NextAdapterStep.state`). Null when all is done, or when that is not known. */
  change: 'clear' | 'add' | 'remove' | null;
  /** Unix seconds: since when this change is due, as far as the looks before this one know. */
  since: number | null;
  /** In plain words, the first line first. */
  say: string[];
  code?: string;
  /** Verifiers that the account has and the release list does not name: whoever stands behind one can move what it holds. Also when all is done. */
  unknown?: string[];
  /** The verifiers besides the pair that the release list does name and for which the validators sign, by name: whoever has their keys can move what the account holds. Also when all is done. */
  others?: string[];
  /** The verifiers for which nobody signs any more, by name: they prove nothing, and whoever still has their keys can move what the account holds. Also when all is done. */
  unsigned?: string[];
  /** On whose word this is, where that has to be said: a second Accumulate node that did not answer. Also in `say`. */
  notes?: string[];
  /** The Accumulate nodes that said where the account is and which level runs, and said the same. */
  nodes?: string[];
  /** By when the change has to have run, in words, when there is an end. */
  deadline?: string;
  waits: KernelNext['waits'];
  /** The change for `buildKernelIntent`, in state `sign`. */
  spec: KernelNext['spec'];
  /** For the review of that change, and for its other signers. */
  context?: KernelNext['context'];
}

export interface KernelFleet {
  /** Unix seconds. */
  at: number;
  rows: KernelFleetRow[];
  /** How many are in each state. */
  count: Record<KernelFleetState, number>;
  /** The accounts that are not done, whatever the reason. */
  left: number;
  /** How many changes of control still have to run, over the accounts whose next change is known: each needs a proof of its own. */
  changesLeft: number;
  /** The accounts that are not done and whose next change is not known: `changesLeft` says nothing about them. */
  changesUnknown: number;
  /** One per owner who has something to sign, to be sent as it is. */
  notices: { control: string; text: string }[];
}

export interface KernelFleetParams extends Omit<KernelNextParams, 'chainId' | 'kernel' | 'control' | 'account' | 'evm' | 'anchor' | 'movingTo'> {
  accounts: readonly KernelFleetAccount[];
  evm: KernelEvmReader;
  /** For which chains there is a node; default all. An account on another chain is `unread`, not left out. */
  hasNode?: (chainId: string) => boolean;
  /** Accounts of the look before this one that may be missing from the list, as `<chain id>:<kernel>`: they are left out from now on. */
  gone?: readonly string[];
  /** The rows of the look before this one. */
  before?: readonly Pick<KernelFleetRow, 'chainId' | 'kernel' | 'control' | 'account' | 'state' | 'change' | 'since' | 'movingTo'>[];
  /** How many accounts are read at a time; default 3. */
  atOnce?: number;
}

const STATES: readonly KernelFleetState[] = ['sign', 'signing', 'running', 'waiting', 'refused', 'unread', 'done'];
/** A node that did not answer, or an account that changed while it was read: the next look may see it. Everything else that has a name is about the account. */
const LATER = new Set(['KERNEL_ACCOUNT_UNREADABLE', 'KERNEL_PARTITION_UNKNOWN', 'EVM_RPC_UNREADABLE', 'EVM_RPC_ERROR', 'KERNEL_EPOCH_UNREADABLE']);
const keyOf = (r: { chainId: bigint | number | string; kernel: string }): string => `${r.chainId}:${r.kernel.toLowerCase()}`;
const day = (s: number): string => new Date(s * 1000).toISOString().slice(0, 10);

/** Where every account of a list is on its way to the next pair of adapters. Nothing is signed or sent. */
export async function kernelFleet(p: KernelFleetParams): Promise<KernelFleet> {
  const { accounts, before = [], gone = [], atOnce = 3, hasNode, ...rest } = p;
  const now = p.now ?? Math.floor(Date.now() / 1000);
  const earlier = new Map(before.map((r) => [keyOf(r), r]));
  // An anchor that no pair has is a slip, and would else be passed over in silence for every account.
  const known = new Set(Object.values(p.release?.chains ?? {}).flatMap((c) => (c?.verifiers ?? []).flatMap((v) => (v.anchor ? [v.anchor.toLowerCase()] : []))));
  for (const a of p.anchors ?? []) if (!known.has(a.toLowerCase())) kernelFail('KERNEL_NEXT_PAIR', `the release list has no pair of adapters with the anchor ${a}`);
  const wanted = new Map<string, KernelFleetAccount>(), twice = new Map<string, string>();
  const named = (a: KernelFleetAccount): string => {
    const to = a.movingTo === undefined ? '' : `, to be moved to ${a.movingTo}`;
    try { return `${a.control.toLowerCase()} and ${(a.account ?? usualAccount(a.control)).toLowerCase()}${to}`; } catch { return `${a.control} and ${a.account ?? '(no payment account)'}${to}`; }
  };
  for (const a of accounts) {
    const k = keyOf(a), other = wanted.get(k);
    // Two entries for one kernel that name two owners: one of them would vanish. The others are looked at all the same.
    if (other && named(other) !== named(a)) twice.set(k, `The list names this kernel twice, with different accounts: ${named(other)}, and ${named(a)}. Find out which is right.`);
    if (!other) wanted.set(k, a);
  }
  const rows: KernelFleetRow[] = [];
  const list = [...wanted.values()];

  const look = async (a: KernelFleetAccount): Promise<KernelFleetRow> => {
    const was = earlier.get(keyOf(a));
    const base = { chainId: String(a.chainId), kernel: a.kernel.toLowerCase(), control: a.control, ...(a.account ? { account: a.account } : {}), ...(a.movingTo !== undefined ? { movingTo: a.movingTo } : {}), waits: [], spec: null };
    // What was due stays due, and since when, although it cannot be seen today.
    const blind = (state: 'refused' | 'unread', code: string, why: string): KernelFleetRow => ({ ...base, state, code, say: [why], change: was?.change ?? null, since: was?.since ?? null });
    if (a.problem) return blind('refused', 'KERNEL_FLEET_LIST', a.problem);
    if (twice.has(keyOf(a))) return blind('refused', 'KERNEL_FLEET_LIST', twice.get(keyOf(a))!);
    if (!a.control) return blind('refused', 'KERNEL_FLEET_LIST', 'The list names no control account for this kernel, so nobody can be asked. Find out which data account it obeys.');
    if (!/^\d+$/.test(base.chainId)) return blind('refused', 'KERNEL_FLEET_LIST', `${base.chainId} is no chain id`);
    if (isKernelMidnightChain(BigInt(a.chainId))) return blind('refused', 'KERNEL_FLEET_MIDNIGHT', 'An account on Midnight has attestors and no adapters: its change is made with `change`, not with this.');
    if (hasNode && !hasNode(base.chainId)) return blind('unread', 'KERNEL_NODE_MISSING', `No node was named for chain ${base.chainId}, so this account was not looked at.`);
    try {
      const n = await kernelNext({ ...rest, chainId: a.chainId, kernel: a.kernel, control: a.control, ...(a.account ? { account: a.account } : {}), ...(a.movingTo !== undefined ? { movingTo: a.movingTo } : {}), now });
      const whys = n.waits.map((w) => w.why);
      const state: KernelFleetState = n.state === 'done' ? (n.waits.length || n.move ? 'waiting' : 'done') : n.ready ? 'sign'
        : whys.every((w) => w === 'signatures') ? 'signing' : whys.every((w) => w === 'signatures' || w === 'execution') ? 'running' : 'waiting';
      // Ready for a move: what is left is the change after it.
      const change = n.state !== 'done' ? n.state : n.move ? 'remove' : null, others = n.others.filter((x) => !n.unknown.includes(x) && !n.unsigned.includes(x));
      return { ...base, state, change, since: change === null ? null : was?.change === change && was.movingTo === a.movingTo && was.since !== null ? was.since : now, say: n.say, ...(n.elsewhere ? { elsewhere: n.elsewhere } : {}), ...(n.unknown.length ? { unknown: n.unknown } : {}), ...(others.length ? { others } : {}), ...(n.unsigned.length ? { unsigned: n.unsigned } : {}), ...(n.notes.length ? { notes: n.notes } : {}), nodes: n.nodes, ...(n.deadline ? { deadline: n.deadline } : {}), waits: n.waits, spec: n.spec, context: n.context };
    } catch (e) {
      const code = e instanceof CertenError ? e.code : 'KERNEL_FLEET_UNREAD', why = e instanceof Error ? e.message : String(e);
      return blind(e instanceof CertenError && !LATER.has(code) ? 'refused' : 'unread', code, why);
    }
  };
  let at = 0;
  const worker = async (): Promise<void> => { while (at < list.length) { const i = at++; rows[i] = await look(list[i]!); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(atOnce, list.length)) }, worker));

  const letGo = new Set(gone.map((k) => k.toLowerCase()));
  for (const [k, r] of earlier) {
    if (wanted.has(k) || letGo.has(k)) continue;
    rows.push({
      chainId: r.chainId, kernel: r.kernel, control: r.control, ...(r.account ? { account: r.account } : {}), ...(r.movingTo !== undefined ? { movingTo: r.movingTo } : {}), state: 'unread', code: 'KERNEL_FLEET_GONE', change: r.change, since: r.since,
      say: ['The list no longer names this account, and an earlier look did. Find out why. When it is right that it is gone, say so (gone, --gone), and it is left out from then on.'], waits: [], spec: null,
    });
  }
  rows.sort((x, y) => STATES.indexOf(x.state) - STATES.indexOf(y.state) || (x.since ?? Infinity) - (y.since ?? Infinity) || (keyOf(x) < keyOf(y) ? -1 : 1));
  const count = Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length])) as Record<KernelFleetState, number>;
  return {
    at: now, rows, count, left: rows.length - count.done, changesLeft: rows.reduce((n, r) => n + (r.change === 'clear' ? 3 : r.change === 'add' ? 2 : r.change === 'remove' ? 1 : 0), 0),
    changesUnknown: rows.filter((r) => r.state !== 'done' && r.change === null).length, notices: noticesOf(rows, now),
  };
}

/** What a change does, for its owner. */
function asked(r: KernelFleetRow): string {
  const from = r.elsewhere && `partition ${r.elsewhere.partitions.join(' and ')}`;
  if (r.change === 'clear') return from ? `remove the adapters that read another partition, to make room (then two more changes): ${r.elsewhere!.names.join(' and ')}, which read ${from}` : 'remove the older adapters, to make room (then two more changes)';
  if (r.change === 'add') return r.movingTo === undefined ? 'add the new adapters (the first of two changes)' : `add the adapters for partition ${r.movingTo} (the second change removes the old ones, after the move)`;
  return from ? `remove the adapters that are not needed where the account is now, among them ${r.elsewhere!.names.join(' and ')}, which read ${from} (the second change)` : 'remove the old adapters (the second change)';
}

/** What each owner is asked for. The names come from a public list that anybody can get an entry on, so an account whose name is none gets no notice. */
function noticesOf(rows: readonly KernelFleetRow[], now: number): KernelFleet['notices'] {
  const by = new Map<string, KernelFleetRow[]>();
  for (const r of rows) {
    if (r.state !== 'sign' && r.state !== 'signing') continue;
    let control: string;
    try { control = checkKernelUrl(r.control); } catch { continue; }
    by.set(control, [...(by.get(control) ?? []), r]);
  }
  // All accounts of an identity are moved together, so one line of an owner speaks for the others.
  const moveOf = (mine: readonly KernelFleetRow[]): string | undefined => mine.find((r) => r.movingTo !== undefined)?.movingTo;
  return [...by].map(([control, mine]) => ({
    control,
    text: [
      `${moveOf(mine) === undefined ? 'The way payments of your account are checked changes.' : `Accumulate is to move your account to partition ${moveOf(mine)}, says whoever sends you this. No chain says so: ask the people who run Accumulate. The adapters for that partition have to be there before the move.`} ${mine.length > 1 ? `${mine.length} changes wait` : 'One change waits'} for the signatures of ${control}. Nobody else can make ${mine.length > 1 ? 'them' : 'it'}, CERTEN included.`,
      ...mine.map((r) => `- ${r.kernel} on chain ${r.chainId}: ${asked(r)}${r.state === 'signing' ? `; begun, more signatures are missing (${r.waits[0]?.txHash ?? ''})` : ''}${r.since !== null && now - r.since >= 86400 ? `; asked for since ${day(r.since)}` : ''}${r.deadline ? `. ${r.deadline}` : ''}${r.elsewhere ? `. ${r.elsewhere.say}` : ''}`),
      'Every change of control voids the payments that are signed and have not run: let them finish first.',
      `Check each change yourself before you sign: \`certen kernel next${moveOf(mine) === undefined ? '' : ` --moving-to ${moveOf(mine)}`}\` reads it from your own nodes. This message is not a reason to sign anything.`,
    ].join('\n'),
  }));
}
