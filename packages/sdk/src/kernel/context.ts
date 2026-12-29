/**
 * What a change of the verifiers of a kernel account rests on, read from the caller's own two nodes: which data accounts the kernel obeys, the partition of
 * Accumulate that both are on, the verifiers it has; and, for the way to the next pair of adapters, what is under way already.
 */
import type { KernelEvmReader, KernelIntent, KernelIntentLeg } from './build.js';
import { accumulateNode, extraOf, type AccumulateNode } from './node.js';
import { WRITTEN, known, readEntries, readLevel, type AccountEntries, type Entry, type KernelEntry } from './reading.js';
import { KERNEL_MOVING_TO, KERNEL_PARTITION_UNKNOWN, KERNEL_TWO_PARTITIONS, nextAdapterStep, partitionToMoveTo, readsElsewhere, refuseTwoPartitions, releaseRows, samePartition, type NextAdapterParams, type NextAdapterStep } from './partition.js';
import type { KernelReleaseList } from './review.js';
import { readKernelVerifiers } from './rpc.js';
import { KERNEL_ERROR_CODES, KERNEL_KIND_CONTROL, KERNEL_KIND_EXECUTE, KERNEL_MEMO, KERNEL_OP_ADD, KERNEL_OP_REMOVE, address20, checkKernelUrl, encodeKernelControl, encodeKernelIndex, isZero32, kernelAccountId, kernelFail, kernelKeccak, type Hex } from './wire.js';
import { bytesToHex, utf8 } from '../bytes.js';
import { CertenError } from '../errors.js';

/** The kernel on the chain obeys another data account than the one that was named. */
export const KERNEL_ACCOUNT_DIFFERS = 'KERNEL_ACCOUNT_DIFFERS';

export interface KernelContextParams {
  chainId: bigint | number | string;
  kernel: string;
  /** The data account for changes of verifiers. */
  control: string;
  /** The data account for payments. Default: `kernel` under the identity of `control`. The kernel itself says whether that is right. */
  account?: string;
  /** Your node of the chain (`kernelEvmReaderFromRpc`). */
  evm: KernelEvmReader;
  /** Your Accumulate node. */
  accumulateRpc: string;
  fetch?: typeof fetch;
}

/** Goes as it is into `reviewKernelIntent`, `writeKernelIntent` and `checkCosigning`, and into a `--context` file of the command line. */
export interface KernelContext {
  /** Keyed `<chain id>:<kernel>`. */
  currentVerifiers: Record<string, string[]>;
  /** The partition of the control account, and that of the payment account: the same one, or `kernelContext` refuses. */
  partition: string;
  paymentPartition: string;
  /** The partition that Accumulate will move the account to, as whoever asked has said (`kernelNext`). Whoever signs with this context is told. */
  movingTo?: string;
  controlAccount: string;
  paymentAccount: string;
}

const selector = (signature: string): Hex => `0x${kernelKeccak(utf8(signature)).slice(2, 10)}`;

async function wordOf(p: KernelContextParams, what: string, args = ''): Promise<Hex> {
  const raw = String(await p.evm.call(BigInt(p.chainId), address20(p.kernel, 'kernel'), `${selector(what)}${args}`)).toLowerCase();
  return /^0x[0-9a-f]{64}$/.test(raw) ? raw as Hex : kernelFail(KERNEL_ERROR_CODES.epoch, `${p.kernel} on chain ${p.chainId} does not answer ${what} as a kernel account does`);
}

/** The partitions of the two data accounts. Refused (`KERNEL_TWO_PARTITIONS`) when they are not one: no pair of adapters can serve such a kernel. */
export async function readKernelPartitions(a: { control: string; account: string }, o: { rpc: string; fetch?: typeof fetch } | { node: Pick<AccumulateNode, 'partition'> }): Promise<{ partition: string; paymentPartition: string }> {
  const node = 'node' in o ? o.node : accumulateNode(o.rpc, o);
  const partition = await node.partition(a.control);
  const paymentPartition = await node.partition(a.account);
  refuseTwoPartitions({ ...a, partition, paymentPartition });
  return { partition, paymentPartition };
}

/** The kernel says itself, by their hashes, which two data accounts it obeys. */
async function obeys(p: KernelContextParams, control: string, account: string, named: boolean): Promise<void> {
  const where = outside(p);
  if (await wordOf(p, 'controlHash()') !== kernelAccountId(control)) {
    kernelFail(KERNEL_ACCOUNT_DIFFERS, `${where} does not take changes of its verifiers from ${control}: an entry there would do nothing. Name the control account that it was made with.`, { role: 'control', account: control });
  }
  if (await wordOf(p, 'principalHash()') !== kernelAccountId(account)) {
    kernelFail(KERNEL_ACCOUNT_DIFFERS, `${where} does not take payments from ${account}${named ? '' : ', which is only the usual name'}. Name the payment account that it was made with: whether both accounts are on one partition cannot be told without it.`, { role: 'payments', account });
  }
}

/**
 * Read what a change of verifiers has to be judged by. The kernel says itself which two data accounts it obeys, by their hashes: another control account, or a payment
 * account that is not the one named, is refused with `KERNEL_ACCOUNT_DIFFERS`. Two accounts on two partitions are `KERNEL_TWO_PARTITIONS`. Nothing is signed or sent.
 */
export async function kernelContext(p: KernelContextParams): Promise<KernelContext> {
  const control = checkKernelUrl(p.control);
  const account = checkKernelUrl(p.account ?? usualAccount(control));
  const verifiers = await readKernelVerifiers(p.evm, p.chainId, p.kernel);
  await obeys(p, control, account, p.account !== undefined);
  return {
    currentVerifiers: { [`${BigInt(p.chainId)}:${p.kernel.toLowerCase()}`]: verifiers },
    ...await readKernelPartitions({ control, account }, { rpc: p.accumulateRpc, ...(p.fetch ? { fetch: p.fetch } : {}) }),
    controlAccount: control, paymentAccount: account,
  };
}

const outside = (p: { chainId: bigint | number | string; kernel: string }): string => `the kernel ${p.kernel} on chain ${p.chainId}`;
const clock = (): number => Math.floor(Date.now() / 1000);
/** The payment account that a kernel has when nobody says otherwise. */
export const usualAccount = (control: string): string => `${/^acc:\/\/[^/]+/i.exec(control)![0]}/kernel`;

export interface KernelChangeFactsParams {
  /** The change of control, as it is to be signed. */
  intent: KernelIntent;
  /** What the caller holds to be the account for payments; else `kernel` under the same identity. */
  paymentAccount?: string | undefined;
  accumulateRpc: string;
  /** Your nodes of the chains: `hasNode` says for which there is one. */
  evm?: KernelEvmReader | undefined;
  hasNode?: (chainId: bigint) => boolean;
  fetch?: typeof fetch;
  /** Unix seconds; default the local clock. */
  now?: number;
}

/**
 * The facts by which a change of verifiers is judged just before it is signed, read again whatever a file says. Where a node of the chain is at hand the kernel itself says
 * which accounts it obeys (`KERNEL_ACCOUNT_DIFFERS`), which verifiers it has and in which epoch it is. Where none is, nobody can tell that the payment account is the right one:
 * its partition then only counts when it is another one, and is left out otherwise, so that the review says that it was not checked. `updateLevel` null: it was asked for and could not be read.
 */
export async function readKernelChangeFacts(p: KernelChangeFactsParams): Promise<{ partition: string; paymentPartition?: string; paymentAccount: string; currentVerifiers?: Record<string, string[]>; currentEpochs?: Record<string, string>; updateLevel: number | null }> {
  const node = accumulateNode(p.accumulateRpc, p.fetch ? { fetch: p.fetch } : {});
  const control = p.intent.account, paymentAccount = checkKernelUrl(p.paymentAccount ?? usualAccount(control));
  const legs = p.intent.legs.filter((l) => !l.midnight && l.ops?.some((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE));
  const currentVerifiers: Record<string, string[]> = {}, currentEpochs: Record<string, string> = {};
  let sure = legs.length > 0;
  for (const l of legs) {
    if (!p.evm || !(p.hasNode?.(l.chainId) ?? true)) { sure = false; continue; }
    const k = { chainId: l.chainId, kernel: l.kernel, control, evm: p.evm, accumulateRpc: p.accumulateRpc };
    await obeys(k, control, paymentAccount, p.paymentAccount !== undefined);
    const key = `${l.chainId}:${l.kernel.toLowerCase()}`;
    currentEpochs[key] = await wordOf(k, 'epoch()');
    currentVerifiers[key] = await readKernelVerifiers(p.evm, l.chainId, l.kernel);
  }
  const partition = await node.partition(control), pays = await node.partition(paymentAccount);
  return {
    partition, paymentAccount, ...(sure || !samePartition(partition, pays) ? { paymentPartition: pays } : {}),
    ...(Object.keys(currentVerifiers).length ? { currentVerifiers, currentEpochs } : {}),
    updateLevel: await readLevel(node, partition, p.now ?? clock()).then((r) => (r.known ? r.value : null)),
  };
}

// ── from one pair of adapters to the next ──────────────────────────────────────────────────────────────────────

/** Which KourouPatch level runs on this partition, by one node: `updateLevelOf` of `checkCosigning`. Null when that could not be read. */
export async function readUpdateLevel(partition: string, o: { rpc: string; fetch?: typeof fetch; timeoutMs?: number; now?: number }): Promise<number | null> {
  const r = await readLevel(accumulateNode(o.rpc, o), partition, o.now ?? clock());
  return r.known ? r.value : null;
}

/** An entry whose window begins later than this many seconds from now is not the change that comes now. */
const EARLY = 900;
/** Something that has to end first. */
export interface KernelNextWait {
  /**
   * `signatures`: exactly this change, which a page of the account has accepted, waits for more signatures on Accumulate. `execution`: it is signed and has not run on the chain. `different`: the account has
   * accepted another change of verifiers (`differing` says which); after it, another change may come next. `payment`: a payment that the change would void, or an entry that may be one.
   * `unseen`: more entries wait on that account than are looked at, and one that the account has accepted may be among the others (`acceptUnseen` goes on all the same).
   * `update`: the change can be proven only from a later level of Accumulate on. `update_unknown`: that level could not be read. `special_proof`: at this level only the verifier for changes of control is
   * left to prove the change, and only by a proof that gives no results; `say` has the two ways out. The last three have no transaction and no end.
   */
  why: 'signatures' | 'execution' | 'different' | 'payment' | 'unseen' | 'update' | 'update_unknown' | 'special_proof';
  txHash?: string;
  account: string;
  /** Unix seconds: after this it cannot run any more. */
  until?: number;
}

/** A change that the account has accepted and that is not exactly the one that comes now. */
export interface KernelDifferingChange {
  txHash: string;
  account: string;
  /** All of its signatures are there. */
  signed: boolean;
  until: number;
  /** What is different, in words. */
  differs: string[];
  /** It adds verifiers that read this partition, on which the account is not: so an account is got ready before Accumulate moves it there. Whether that is coming is a person's word. */
  forPartition?: string;
}

export interface KernelNextParams extends KernelContextParams, Pick<NextAdapterParams, 'anchor' | 'anchors' | 'keepAnchor' | 'paymentsAdapter' | 'controlAdapter'> {
  release: KernelReleaseList;
  /** Go on although payments that have not run are lost by it. */
  voidPayments?: boolean;
  /** Go on although more than 1000 entries wait on an account and only the first 1000 were looked at. Anybody can put them there, so this may be the only way on; ask the signers of the account first whether they have signed another one. */
  acceptUnseen?: boolean;
  /** A second Accumulate node, of somebody else. Which partition the account is on, and what level Accumulate runs at, has to be the same at both; without it, that rests on one node, and no answer tells anybody to give an account up. */
  secondAccumulateRpc?: string;
  /** The partition that Accumulate will move the account to, when its operators have said so (`NextAdapterParams.movingTo`). Refused (`KERNEL_MOVING_TO`) when the node lists the partitions of
   * Accumulate and this is none of them; when it does not list them, `say` says that nobody checked. */
  movingTo?: string;
  /** Unix seconds; default the local clock. */
  now?: number;
}

export interface KernelNext extends NextAdapterStep {
  /** Whether the change can be made now. False while something has to end first, and when nothing is left to do. */
  ready: boolean;
  waits: KernelNextWait[];
  /** Entries that wait on one of the two accounts and that no page of the account, as it is now, has accepted, whatever is in them: anybody can put one there. They hold up nothing. Said only when every
   * signature that the account could have given was understood; otherwise `kernelNext` fails with `KERNEL_ACCOUNT_UNREADABLE`. */
  notYours: { txHash: string; account: string }[];
  /** Changes that the account has accepted and that are not exactly this one. */
  differing: KernelDifferingChange[];
  /** What was read, and on whose word, in words: a second node that did not answer is here. Also in `say`. */
  notes: string[];
  /** The Accumulate nodes that gave both the partitions and the level, and gave the same. With one, all of this rests on its word. */
  nodes: string[];
  /** The KourouPatch level that Accumulate runs at on the partition; null when that could not be read, or two nodes do not agree. */
  updateLevel: number | null;
  context: KernelContext;
  /** The change for `buildKernelIntent`, when it can be made now. */
  spec: { principalOrControlUrl: string; legs: { chainId: string; kernel: string; ops: NextAdapterStep['ops'] }[] } | null;
}

/**
 * Where a kernel account is on its way to the next pair of adapters, and what comes now. Everything is read again each time, so it may be asked at any point: after a change
 * was signed by some and not by all, after it was signed and has not run, after it ran out, and between the two changes. Nothing is signed or sent.
 */
export async function kernelNext(p: KernelNextParams): Promise<KernelNext> {
  // A change can run while the two nodes are read. Then what was read belongs to two different states, and would name the change that has just run once more.
  for (let i = 0; i < 3; i++) {
    const before = await wordOf(p, 'epoch()');
    const next = await nextInEpoch(p, before);
    if (await wordOf(p, 'epoch()') === before) return next;
  }
  return kernelFail(KERNEL_ERROR_CODES.epoch, `the verifiers of ${p.kernel} on chain ${p.chainId} changed each time while they were read; ask again`);
}

async function nextInEpoch(p: KernelNextParams, epoch: Hex): Promise<KernelNext> {
  const chainId = BigInt(p.chainId), kernel = p.kernel.toLowerCase(), now = p.now ?? clock();
  const node = accumulateNode(p.accumulateRpc, p.fetch ? { fetch: p.fetch } : {});
  const read = await kernelContext(p).catch(async (e: unknown) => {
    // That the two accounts are apart ends the account for good, so the second node is asked before the first is believed.
    if (!(e instanceof CertenError) || e.code !== KERNEL_TWO_PARTITIONS) throw e;
    const at = e.details as { partition: string; paymentPartition: string }, control = checkKernelUrl(p.control);
    const { notes } = await alsoThere(p, node, { ...at, controlAccount: control, paymentAccount: checkKernelUrl(p.account ?? usualAccount(control)) });
    return notes.length ? kernelFail(KERNEL_TWO_PARTITIONS, [e.message, ...notes].join(' '), { ...at }) : Promise.reject(e);
  });
  const movingTo = p.movingTo === undefined ? undefined : partitionToMoveTo(p.movingTo), away = movingTo !== undefined && !samePartition(movingTo, read.partition);
  const context: KernelContext = movingTo === undefined ? read : { ...read, movingTo };
  const where = await alsoThere(p, node, context);
  const reading = await levelOf(p, node, context.partition, now);
  const to = away ? await placeToMoveTo(p, node, movingTo, now) : undefined;
  const step = nextAdapterStep({
    chainId, kernel, current: Object.values(context.currentVerifiers)[0]!, release: p.release, partition: context.partition, updateLevel: reading.level, levelFrom: reading.from, partitionFrom: where.from,
    ...(movingTo !== undefined ? { movingTo } : {}), ...(to ? { movingToLevel: to.level } : {}),
    ...(p.anchor ? { anchor: p.anchor } : {}), ...(p.anchors ? { anchors: p.anchors } : {}), ...(p.keepAnchor ? { keepAnchor: p.keepAnchor } : {}), ...(p.paymentsAdapter ? { paymentsAdapter: p.paymentsAdapter } : {}), ...(p.controlAdapter ? { controlAdapter: p.controlAdapter } : {}),
  });

  const rows = releaseRows(p.release, chainId);
  const notes: string[] = [...where.notes, ...reading.notes, ...(to?.notes ?? [])];
  const notYours: KernelNext['notYours'] = [];
  const differing: KernelDifferingChange[] = [];
  const at = (s: number): string => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
  const legsOf = (t: KernelEntry, kind: number): KernelIntentLeg[] => (t.content.is === 'kernel' ? t.content.legs : []).filter((l) => l.kind === kind && l.chainId === chainId && l.kernel === kernel && l.epoch === epoch);
  const hasRun = async (hash: string): Promise<boolean> => {
    const said = BigInt(await wordOf(p, 'isUsed(uint8,bytes32)', `${KERNEL_KIND_EXECUTE.toString(16).padStart(64, '0')}${hash.replace(/^0x/, '')}`));
    return said <= 1n ? said === 1n : kernelFail(KERNEL_ERROR_CODES.epoch, `${kernel} on chain ${chainId} does not say whether ${hash} has run`);
  };

  // What cannot be told about one of the two accounts ends here, by name (KERNEL_ACCOUNT_UNREADABLE): from here on everything is known.
  const entriesOf = async (account: string): Promise<AccountEntries> => {
    const e = known(await readEntries(node, account, { chainId, kernel, epoch, now }));
    if (e.waitingInAll !== undefined) {
      const crowd = `${e.waitingInAll} entries wait on ${account}, and only the first 1000 were looked at. If somebody of the account has signed one of the others, let that one finish first`;
      if (p.acceptUnseen) notes.push(`${crowd}.`);
      else {
        waits.push({ why: 'unseen', account });
        told.push(`Not yet: ${crowd}. Anybody can put entries there: when its signers know of no other one, say so (acceptUnseen, --accept-unseen), and this goes on.`);
      }
    }
    for (const x of e.strangers) {
      notYours.push({ txHash: x.hash, account });
      if (x.outdated.length) notes.push(`About ${x.hash} on ${account}: ${x.outdated.join('; ')}.`);
      if (x.unread.length) notes.push(`Of ${x.hash} on ${account}, which nobody of the account has accepted, not everything could be read: ${x.unread.slice(0, 3).join('; ')}. It holds up nothing.`);
    }
    return e;
  };
  const waits: KernelNextWait[] = [], told: string[] = [], late: string[] = [], other: string[] = [];
  // What is not known goes before everything else: of `waits`, `say` has one sentence each, in the same order.
  const say = step.waitsFor ? step.say.slice(1) : step.say;
  if (step.waitsFor) {
    waits.push({ why: step.waitsFor, account: context.controlAccount });
    told.push(`${step.say[0]!}${reading.why ? ` (${reading.why})` : ''}`);
  }

  const control = await entriesOf(context.controlAccount);
  for (const t of control.accepted) {
    if (t.content.is === 'torn' && !t.signed && step.state !== 'done') {
      waits.push({ why: 'different', txHash: t.hash, account: context.controlAccount });
      told.push(`Not yet: ${t.hash}, which the account has accepted, waits on ${context.controlAccount} for more signatures, looks like an entry for a kernel and cannot be read as one, so what it does is not known. Find out what it is. If you do not want it, let nobody sign it further, or vote no.`);
      continue;
    }
    if (t.content.is === 'torn') {
      other.push(`${t.hash} on ${context.controlAccount}, which the account has accepted, looks like an entry for a kernel and cannot be read as one, so what it does is not known. It holds up nothing: at most one change can run in this epoch of the kernel.`);
      continue;
    }
    for (const l of legsOf(t, KERNEL_KIND_CONTROL)) {
      const until = Number(l.notAfter);
      if (until <= now) {
        if (step.state !== 'done') late.push(`An earlier change, ${t.hash}, ran out at ${at(until)} and changed nothing. It has to be made and signed again.`);
        continue;
      }
      const { ops, form } = await differences(t, l, step, now, hasRun);
      const waitsHere = step.state !== 'done' && form.length === 0;
      if (waitsHere) waits.push({ why: ops ? 'different' : t.signed ? 'execution' : 'signatures', txHash: t.hash, account: context.controlAccount, until });
      if (!ops && form.length === 0) {
        told.push(t.signed ? `Not yet: the change ${t.hash} is signed and has not run on chain ${chainId}. There is nothing to do but to ask again; it runs by ${at(until)} or never.`
          : `Not yet: the change ${t.hash}, which the account has accepted, waits on ${context.controlAccount} for more signatures. Whoever still has to sign finds it with \`certen pending list\`. Make no second one: only one of them can run. Unsigned, it is over at ${at(until)}.`);
        continue;
      }
      const differs = [...(ops ? [ops] : []), ...form];
      const early = readsElsewhere(rows, (l.ops ?? []).filter((o) => o.kind === KERNEL_OP_ADD).map((o) => o.addr), context.partition).filter((r) => movingTo === undefined || !samePartition(r.partition!, movingTo));
      const forPartition = early[0]?.partition;
      differing.push({ txHash: t.hash, account: context.controlAccount, signed: t.signed, until, differs, ...(forPartition === undefined ? {} : { forPartition }) });
      const ready = `It adds ${early.map((r) => r.name).join(' and ')} for partition ${forPartition}: so an account is got ready before Accumulate moves it there. If that move is coming, this is the right change, and it has to have run before the move: keep nobody from signing it, and ask again with that partition (movingTo, --moving-to). If you know that no move is coming, vote no`;
      const how = `The account has accepted a change that is not the one that comes now, ${t.hash}${t.signed ? ', and it has all its signatures' : ''}: ${differs.join('; ')}.`;
      if (waitsHere) told.push(`Not yet: ${how} If it runs, what comes next may be another change. ${t.signed ? `It runs by ${at(until)} or never` : `${early.length ? ready : 'If you do not want it, let nobody sign it further, or vote no'}; it is over at ${at(until)}`}. Ask again then.`);
      else other.push(`${how} It may never run, so it holds up nothing${step.state === 'done' ? '' : ', and the change that comes now can be made beside it'}. ${early.length ? ready : 'Let nobody sign it further'}. Only one change can run in this epoch of the kernel: after it, the kernel refuses the other one.`);
    }
  }
  if (step.state !== 'done' && !p.voidPayments) {
    const payments = await entriesOf(context.paymentAccount);
    for (const t of payments.accepted) {
      if (t.content.is === 'torn') {
        if (t.signed && await hasRun(t.hash)) continue;
        waits.push({ why: 'payment', txHash: t.hash, account: context.paymentAccount });
        told.push(`Not yet: ${t.hash} on ${context.paymentAccount}, which the account has accepted, looks like an entry for a kernel and cannot be read as one. If it is a payment, this change would void it. Find out what it is, or say that it may be lost.`);
        continue;
      }
      for (const l of legsOf(t, KERNEL_KIND_EXECUTE)) {
        const until = Number(l.notAfter);
        if (until <= now || (t.signed && await hasRun(t.hash))) continue;
        waits.push({ why: 'payment', txHash: t.hash, account: context.paymentAccount, until });
        told.push(`Not yet: the payment ${t.hash} from ${context.paymentAccount} has not run, and this change would void it. Wait until it has run (it can until ${at(until)}), or say that it may be lost.`);
      }
    }
    if (payments.writtenCut) {
      waits.push({ why: 'payment', account: context.paymentAccount });
      told.push(`Not yet: ${context.paymentAccount} has more than ${WRITTEN} entries since the last change of this kernel, and only the newest ${WRITTEN} were looked at. An older payment that can still run would be void. Say that such a one may be lost, or ask again later.`);
    }
  }
  if (control.writtenCut) other.push(`${context.controlAccount} has more than ${WRITTEN} entries, and only the newest ${WRITTEN} were looked at. An older change that can still run would not be seen; only one change can run in this epoch of the kernel.`);

  const strange = [context.controlAccount, context.paymentAccount].flatMap((account) => {
    const them = notYours.filter((x) => x.account === account).map((x) => x.txHash);
    return them.length ? [`${them.slice(0, 5).join(', ')}${them.length > 5 ? ` and ${them.length - 5} more` : ''} on ${account} ${them.length > 1 ? 'are' : 'is'} not yours: no page of the account, as it is now, has accepted ${them.length > 1 ? 'them' : 'it'}, and anybody can put an entry there, also one that looks like this change. Nobody has to sign ${them.length > 1 ? 'them' : 'it'}, and it holds up nothing.`] : [];
  });
  const ready = step.state !== 'done' && waits.length === 0;
  return {
    ...step, ready, waits, notYours, differing, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context,
    say: [...told, ...(waits.some((w) => w.why === 'signatures' || w.why === 'execution') ? [] : late), ...other, ...strange, ...notes, ...say],
    spec: ready ? { principalOrControlUrl: context.controlAccount, legs: [{ chainId: chainId.toString(), kernel, ops: step.ops }] } : null,
  };
}

/** Both data accounts are where the first node says, also by the second. On the word of one that is wrong, an account could be given the pair of a partition that it is not on. */
async function alsoThere(p: KernelNextParams, node: AccumulateNode, context: Omit<KernelContext, 'currentVerifiers'>): Promise<{ from: string[]; notes: string[] }> {
  const second = p.secondAccumulateRpc ? accumulateNode(p.secondAccumulateRpc, p.fetch ? { fetch: p.fetch } : {}) : undefined;
  if (!second || second.host === node.host) return { from: [node.host], notes: [] };
  for (const [account, here] of [[context.controlAccount, context.partition], [context.paymentAccount, context.paymentPartition]] as const) {
    let there: string;
    try { there = await second.partition(account); } catch (e) {
      return { from: [node.host], notes: [`The second Accumulate node did not say which partition ${account} is on: ${e instanceof Error ? e.message : String(e)}. That it is on ${here} is the word of ${node.host} alone.`] };
    }
    if (!samePartition(there, here)) {
      kernelFail(KERNEL_PARTITION_UNKNOWN, `${node.host} says that ${account} is on partition ${here} of Accumulate, and ${second.host} says ${there}. One of them is wrong or behind, so make no change until both say the same.`);
    }
  }
  return { from: [node.host, second.host], notes: [] };
}

/** The partition of a move that is to come: whether Accumulate has it, and which level runs there. */
async function placeToMoveTo(p: KernelNextParams, node: AccumulateNode, target: string, now: number): Promise<{ level: number | null; notes: string[] }> {
  const { names, whole } = await node.partitions(), has = names.some((n) => samePartition(n, target));
  if (!has && whole) kernelFail(KERNEL_MOVING_TO, `Accumulate has no partition ${target}, says ${node.host}: it has ${names.join(', ')}. Name the one that the people who run Accumulate have told you.`, { movingTo: target, partitions: names });
  const { level, why } = await levelOf(p, node, target, now);
  return { level, notes: [...(has ? [] : [`${node.host} does not list the partitions of Accumulate, and its routing table names no ${target}: whether there is such a partition was not checked.`]), ...(why ? [`About the level on partition ${target}: ${why}.`] : [])] };
}

/** The level of Accumulate on the partition, by one node, or by two that say the same. */
async function levelOf(p: KernelNextParams, node: AccumulateNode, partition: string, now: number): Promise<{ level: number | null; from: string[]; why?: string; notes: string[] }> {
  const read = async (n: AccumulateNode): Promise<{ level: number | null; why?: string }> => { const r = await readLevel(n, partition, now); return r.known ? { level: r.value } : { level: null, why: `${n.host}: ${r.why}` }; };
  const one = await read(node);
  const second = p.secondAccumulateRpc ? accumulateNode(p.secondAccumulateRpc, p.fetch ? { fetch: p.fetch } : {}) : undefined;
  if (!second || one.level === null) return { level: one.level, from: [node.host], ...(one.why ? { why: one.why } : {}), notes: [] };
  if (second.host === node.host) return { level: one.level, from: [node.host], notes: [`Both Accumulate nodes are ${node.host}, so there is one answer and not two.`] };
  const two = await read(second);
  if (two.level === null) return { level: one.level, from: [node.host], notes: [`The second Accumulate node did not say which level runs: ${two.why}. The level is that of ${node.host} alone.`] };
  if (two.level !== one.level) return { level: null, from: [], why: `${node.host} says level ${one.level}, ${second.host} says level ${two.level}`, notes: [] };
  return { level: one.level, from: [node.host, second.host], notes: [] };
}

const opsText = (ops: readonly { kind: number | string; addr: string; codeHash?: string }[]): string[] => ops
  .map((o) => (o.kind === 'add' || o.kind === KERNEL_OP_ADD ? `add ${o.addr} with code ${o.codeHash}` : o.kind === 'remove' || o.kind === KERNEL_OP_REMOVE ? `remove ${o.addr}` : `operation ${o.kind} on ${o.addr}`).toLowerCase()).sort();

/**
 * How an accepted change differs from the one that comes now: in what it does (`ops`), and in its form (`form`). The whole transaction is compared with the one that this SDK would write for the same
 * operations, salt and window, so what nobody knows yet is a difference too.
 */
async function differences(t: Entry, l: KernelIntentLeg, step: NextAdapterStep, now: number, hasRun: (hash: string) => Promise<boolean>): Promise<{ ops: string | null; form: string[] }> {
  const show = (v: unknown): string => String(JSON.stringify(v)).slice(0, 120);
  const does = opsText(l.ops ?? []), comes = opsText(step.ops);
  const ops = step.state === 'done' || does.join('\n') !== comes.join('\n') ? `it does ${does.join(', ')}${step.state === 'done' ? ', and nothing is left to change' : `, and what comes now is ${comes.join(', ')}`}` : null;
  const form: string[] = [];
  if (!isZero32(l.afterTx)) form.push(`it runs only after payment ${l.afterTx}, which has ${await hasRun(l.afterTx) ? '' : 'not '}run (afterTx)`);
  if (Number(l.notBefore) > now + EARLY) form.push(`it cannot run before ${new Date(Number(l.notBefore) * 1000).toISOString()} (notBefore)`);

  const header = (t.transaction.header ?? {}) as Record<string, unknown>, body = (t.transaction.body ?? {}) as Record<string, unknown>;
  for (const { name, value } of extraOf(header)) if (!(name === 'memo' && value === KERNEL_MEMO)) form.push(`its header has ${name} ${show(value)}, which a change of verifiers does not carry`);
  const payload = encodeKernelControl(l.ops ?? [], l.salt!);
  const index = encodeKernelIndex([{ chainId: l.chainId, kernel: l.kernel, kind: l.kind, payloadHash: kernelKeccak(payload), epoch: l.epoch, notBefore: l.notBefore, notAfter: l.notAfter, afterTx: l.afterTx }]);
  const want = { type: 'writeData', entry: { type: 'doubleHash', data: [index, payload].map(bytesToHex) } };
  const compare = (is: unknown, should: unknown, path: string): void => {
    if (is !== null && should !== null && typeof is === 'object' && typeof should === 'object' && Array.isArray(is) === Array.isArray(should)) {
      for (const k of new Set([...Object.keys(is), ...Object.keys(should)])) compare((is as Record<string, unknown>)[k], (should as Record<string, unknown>)[k], `${path}.${k}`);
    } else if (is !== should && !(typeof is === 'string' && typeof should === 'string' && is.toLowerCase().replace(/^0x/, '') === should.toLowerCase())) {
      form.push(`${path} is ${is === undefined ? 'missing' : show(is)}${should === undefined ? ', which a change of verifiers does not have' : ` and not ${show(should)}`}, and whether the verifiers take that is not known`);
    }
  };
  compare(body, want, 'body');
  return { ops, form };
}
