/**
 * What a change of the verifiers of a kernel account rests on, read from the caller's own two nodes: which data accounts the kernel obeys, the partition of
 * Accumulate that both are on, the verifiers it has; and, for the way to the next pair of adapters, what is under way already.
 */
import { KERNEL_RELEASE_WINDOW_AHEAD_S, type KernelEvmReader, type KernelIntent, type KernelIntentLeg } from './build.js';
import { KERNEL_ACCOUNT_UNREADABLE, accumulateNode, extraOf, type AccumulateNode } from './node.js';
import { WRITTEN, known, readEntries, readLevel, readRules, readWrittenBlock, type AccountEntries, type Entry, type KernelEntry, type Read } from './reading.js';
import { KERNEL_MOVING_TO, KERNEL_NEXT_PAIR, KERNEL_PARTITION_UNKNOWN, KERNEL_TWO_PARTITIONS, KERNEL_UPDATE_PASSED, KERNEL_V4_BLOCKS_BEFORE, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, NOT_LOOKED_FOR, changeProof, nextAdapterStep, ofVersion4, partitionToMoveTo, patchName, readsElsewhere, refuseTwoPartitions, releaseRows, samePartition, unsignedOf, verifiersAfter, type NextAdapterParams, type NextAdapterStep } from './partition.js';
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
  /** `execution`: the block of the account's partition in which the change was written, by the Accumulate node. Not there when it could not be read (`notes` says so). */
  block?: number;
  /** `execution`: the block of that partition with which the new rules of Accumulate began, once they have. A verifier of statement version 4 still proves this change, as it was written `KERNEL_V4_BLOCKS_BEFORE` blocks or more before that. */
  rulesFrom?: number;
  /** There is less than a day left until `until`. */
  short?: true;
}

/** Less than this is left of a window: `short`, and it is said. Many changes are proven one after the other. */
const SHORT_S = 86_400;
/** In `details.changes` of `KERNEL_UPDATE_PASSED`: a change of this kernel that the account has accepted, and why it does not save the account. `other`: it could still run, and leaves the account without a verifier that proves. */
export interface KernelPassedChange { txHash: string; why: 'ran_out' | 'too_late' | 'unsigned' | 'cannot_run' | 'other'; until: number; block?: number; rulesFrom?: number }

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
  spec: { principalOrControlUrl: string; legs: { chainId: string; kernel: string; ops: NextAdapterStep['ops'] }[]; /** The window that it asks for (`KERNEL_RELEASE_WINDOW_AHEAD_S`); `notAfter` beside it goes before it. */ windowSeconds: number } | null;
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
  const asked: NextAdapterParams = {
    chainId, kernel, current: Object.values(context.currentVerifiers)[0]!, release: p.release, partition: context.partition, updateLevel: reading.level, levelFrom: reading.from, partitionFrom: where.from,
    ...(movingTo !== undefined ? { movingTo } : {}), ...(to ? { movingToLevel: to.level } : {}),
    ...(p.anchor ? { anchor: p.anchor } : {}), ...(p.anchors ? { anchors: p.anchors } : {}), ...(p.keepAnchor ? { keepAnchor: p.keepAnchor } : {}), ...(p.paymentsAdapter ? { paymentsAdapter: p.paymentsAdapter } : {}), ...(p.controlAdapter ? { controlAdapter: p.controlAdapter } : {}),
  };
  // From the verifiers alone an account of version 4 is lost once the new rules run. A change that was written before them can still be proven, so that is looked for before anybody is told so.
  let passed: CertenError | undefined, step: NextAdapterStep;
  try { step = nextAdapterStep(asked); } catch (e) {
    if (!(e instanceof CertenError) || e.code !== KERNEL_UPDATE_PASSED) throw e;
    passed = e;
    // What the change was when it could still be made.
    try { step = nextAdapterStep({ ...asked, updateLevel: KERNEL_V4_ENDS_AT_LEVEL - 1 }); } catch (e2) {
      if (!(e2 instanceof CertenError) || e2.code !== KERNEL_NEXT_PAIR) throw e2;
      step = { state: 'add', ops: [], waitsFor: null, others: [], unknown: [], unsigned: [], deadline: null, pair: { payments: '', control: '' }, say: [] };
    }
  }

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

  const held = asked.current.map((x) => x.toLowerCase()).filter((x) => !/^0x0*$/.test(x)), ends = patchName(KERNEL_V4_ENDS_AT_LEVEL), on = `partition ${context.partition}`;
  const old = ofVersion4(rows, held, context.partition), nameOf = (x: string): string => rows.find((r) => r.address.toLowerCase() === x)?.name ?? x, olds = old.map(nameOf).join(' and ');
  const hoursLeft = (until: number): string => { const h = Math.floor((until - now) / 3600); return h < 1 ? 'Less than an hour is' : `Only about ${h} hour${h > 1 ? 's are' : ' is'}`; };
  /** Whether a written change hangs on a verifier of version 4: one is left by it, and nothing else that it leaves proves it now. */
  const byOld = (l: KernelIntentLeg): boolean => {
    const gone = new Set((l.ops ?? []).filter((o) => o.kind === KERNEL_OP_REMOVE).map((o) => o.addr.toLowerCase())), stay = held.filter((x) => !gone.has(x) && readsElsewhere(rows, [x], context.partition).length === 0);
    return reading.level !== null && stay.some((x) => old.includes(x)) && changeProof(rows, stay.filter((x) => !old.includes(x)), reading.level) !== 'proves';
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
  /** A change that was written in time runs, although the step by itself has to wait for the level. */
  let overtaken: Pick<NextAdapterStep, 'waitsFor' | 'deadline'> | undefined;
  const waits: KernelNextWait[] = [], told: string[] = [], late: string[] = [], other: string[] = [];
  // What is not known goes before everything else: of `waits`, `say` has one sentence each, in the same order.
  const say = step.waitsFor ? step.say.slice(1) : step.say;
  if (step.waitsFor) {
    waits.push({ why: step.waitsFor, account: context.controlAccount });
    told.push(`${step.say[0]!}${reading.why ? ` (${reading.why})` : ''}`);
  }

  const control = await entriesOf(context.controlAccount).catch((e: unknown) => {
    if (!passed || !(e instanceof CertenError) || e.code !== KERNEL_ACCOUNT_UNREADABLE) throw e;
    return kernelFail(KERNEL_ACCOUNT_UNREADABLE, `Accumulate runs ${patchName(reading.level!)} on ${on}, so whether the account can still be changed hangs on a change that was written before that, and what is on ${context.controlAccount} could not be read: ${e.message}. Do not give the account up on this, sign nothing, and ask again.`, { partition: context.partition, level: reading.level });
  });
  if (passed) return stillWaiting(passed);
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
      const waitsHere = step.state !== 'done' && form.length === 0, short = until - now < SHORT_S, hangs = byOld(l);
      const written = waitsHere && t.signed ? await timely(t.hash) : undefined;
      if (written?.known === false) notes.push(`In which block ${t.hash} was written is not known: ${written.why}.${hangs ? ` Only what is written ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before ${ends} can be proven through ${olds}, so that is to be known before ${ends} comes.` : ''}`);
      const block = written?.known ? { block: written.value.block } : {};
      // Beside version 4 an adapter for changes of control alone: what was written in time runs through version 4, and nothing else has to be waited for.
      if (written?.known && hangs && !ops && reading.level! >= KERNEL_V4_ENDS_AT_LEVEL && written.value.inTime) {
        for (let i = waits.length - 1; i >= 0; i--) if (waits[i]!.why === 'update' || waits[i]!.why === 'special_proof') { waits.splice(i, 1); told.splice(i, 1); }
        waits.push({ why: 'execution', txHash: t.hash, account: context.controlAccount, until, ...block, rulesFrom: written.value.from!, ...(short ? { short: true as const } : {}) });
        told.push(inTimeText(t.hash, written.value, until));
        overtaken = { waitsFor: null, deadline: `The change has to have RUN by ${at(until)}.` };
        continue;
      }
      if (waitsHere) waits.push({ why: ops ? 'different' : t.signed ? 'execution' : 'signatures', txHash: t.hash, account: context.controlAccount, until, ...block, ...(short ? { short: true as const } : {}) });
      if (!ops && form.length === 0) {
        const left = short ? ` ${hoursLeft(until)} left of its window: ${t.signed ? 'whoever makes the proofs should take it first' : 'have it signed at once, or let it run out and make a new one with a window of just under 7 days (the change that this gives has one)'}.` : '';
        const atLevel0 = hangs && reading.level! < KERNEL_V4_ENDS_AT_LEVEL;
        told.push(t.signed ? `Not yet: the change ${t.hash} is signed and has not run on chain ${chainId}. There is nothing to do but to ask again; it runs by ${at(until)} or never.${written?.known ? ` It was written in block ${written.value.block} of ${on}.${atLevel0 ? ` Should ${ends} come there before it has run, it can still be proven through ${olds}, if ${ends} begins with block ${written.value.block + KERNEL_V4_BLOCKS_BEFORE} or a later one.` : ''}` : ''}${left}`
          : `Not yet: the change ${t.hash}, which the account has accepted, waits on ${context.controlAccount} for more signatures. Whoever still has to sign finds it with \`certen pending list\`. Make no second one: only one of them can run. Unsigned, it is over at ${at(until)}.${atLevel0 ? ` The last signature has to be there ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before ${ends} comes on ${on}: after that nothing that the account has proves it.` : ''}${left}`);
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

  const strange = strangersOf();
  const ready = step.state !== 'done' && waits.length === 0;
  const windowSay = ready ? [`Give it a window of just under 7 days, not the usual 24 hours: it has to be signed, proven and run before that ends. The change that this gives asks for it (windowSeconds ${KERNEL_RELEASE_WINDOW_AHEAD_S}; \`kernel build --window 7d\` for one written by hand).`] : [];
  return {
    ...step, ...overtaken, ready, waits, notYours, differing, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context,
    say: [...told, ...(waits.some((w) => w.why === 'signatures' || w.why === 'execution') ? [] : late), ...other, ...strange, ...notes, ...say, ...windowSay],
    spec: ready ? { principalOrControlUrl: context.controlAccount, legs: [{ chainId: chainId.toString(), kernel, ops: step.ops }], windowSeconds: KERNEL_RELEASE_WINDOW_AHEAD_S } : null,
  };

  function strangersOf(): string[] { return [context.controlAccount, context.paymentAccount].flatMap((account) => {
    const them = notYours.filter((x) => x.account === account).map((x) => x.txHash);
    return them.length ? [`${them.slice(0, 5).join(', ')}${them.length > 5 ? ` and ${them.length - 5} more` : ''} on ${account} ${them.length > 1 ? 'are' : 'is'} not yours: no page of the account, as it is now, has accepted ${them.length > 1 ? 'them' : 'it'}, and anybody can put an entry there, also one that looks like this change. Nobody has to sign ${them.length > 1 ? 'them' : 'it'}, and it holds up nothing.`] : [];
  }); }

  /** In which block a change was written, and whether that is early enough for version 4, by the ledger of the partition. With a second node both have to say the same. */
  async function timely(hash: string): Promise<Read<Timely>> {
    const read = async (n: AccumulateNode): Promise<Read<Timely>> => {
      const block = await readWrittenBlock(n, context.controlAccount, hash, context.partition, now);
      if (!block.known) return block;
      const rules = await readRules(n, context.partition, now);
      if (!rules.known) return rules;
      if (!rules.value.from.known) return rules.value.from;
      const from = rules.value.from.value;
      if (from === null && reading.level !== null && reading.level >= KERNEL_V4_ENDS_AT_LEVEL) return { known: false, why: `${n.host} does not list the change of the rules that is on` };
      return { known: true, value: { block: block.value, from, inTime: from === null || block.value + KERNEL_V4_BLOCKS_BEFORE <= from, by: [n.host] } };
    };
    const one = await read(node), second = p.secondAccumulateRpc ? accumulateNode(p.secondAccumulateRpc, p.fetch ? { fetch: p.fetch } : {}) : undefined;
    if (!one.known || !second || second.host === node.host) return one;
    const two = await read(second);
    if (!two.known) return one.value.inTime ? one : two;
    // The rules can have begun between the two questions; asked again they say the same.
    if (two.value.block !== one.value.block || two.value.from !== one.value.from) return { known: false, why: `${node.host} says block ${one.value.block}, and new rules from block ${one.value.from ?? 'none'} on; ${second.host} says block ${two.value.block}, and new rules from block ${two.value.from ?? 'none'} on` };
    return { known: true, value: { ...one.value, by: [node.host, second.host] } };
  }

  /** The first line for a change that version 4 still proves although the new rules run. It stands alone in some answers, so all that matters is in it. */
  function inTimeText(hash: string, w: Timely, until: number): string {
    return `Not yet, and do not give the account up: the change ${hash} has all its signatures and was written in block ${w.block} of ${on}, and the new rules began there with block ${w.from}. ${olds} proves what was written up to block ${w.from! - KERNEL_V4_BLOCKS_BEFORE}, so by its block this change can still be proven and run on chain ${chainId}, until ${at(until)}, if the prover has kept the state of that block. That is not seen from here: ask CERTEN whether ${hash.slice(0, 12)}... was captured. `
      + `Make no new account and sign no second change; ask again. Until it has run, send nothing to the account and sign no payment from it: nothing proves one that is written now. `
      + `${until - now < SHORT_S ? ` ${hoursLeft(until)} left: have it proven and run first. ` : ''}When it ends without having run, nobody can change the account any more.`
      + (w.by.length > 1 ? ` ${w.by.join(' and ')} both say these blocks.` : ` The blocks are the word of ${w.by[0]} alone.`);
  }

  /** Nothing that the account has proves a change that is written now. Is there one that was written in time and can still run? */
  async function stillWaiting(e: CertenError): Promise<KernelNext> {
    const changes: KernelPassedChange[] = [], found: string[] = [], level = patchName(reading.level!);
    for (const t of control.accepted) {
      if (t.content.is === 'torn') { found.push(`${t.hash} on ${context.controlAccount} looks like an entry for a kernel and cannot be read as one.`); continue; }
      for (const l of legsOf(t, KERNEL_KIND_CONTROL)) {
        const until = Number(l.notAfter), about = { txHash: t.hash, until };
        if (!t.signed) {
          if (until <= now) continue;
          changes.push({ ...about, why: 'unsigned' });
          found.push(`The change ${t.hash} waits on ${context.controlAccount} for more signatures. With the last one now it would be written under the rules of ${level}, and nothing that the account has proves that: let nobody sign it further.`);
          continue;
        }
        if (until <= now) {
          changes.push({ ...about, why: 'ran_out' });
          found.push(`The change ${t.hash} had all its signatures and did not run before its window ended at ${at(until)}. It cannot run any more.`);
          continue;
        }
        const after = byOld(l) ? verifiersAfter(rows, held, l.ops ?? []) : null, { ops, form } = await differences(t, l, step, now, hasRun);
        if (after === null) {
          changes.push({ ...about, why: 'cannot_run' });
          found.push(`The change ${t.hash} has all its signatures, and the kernel refuses what it does (${opsText(l.ops ?? []).join(', ')}) with the verifiers that it has now.`);
          continue;
        }
        const w = await timely(t.hash);
        if (!w.known) {
          return kernelFail(KERNEL_ACCOUNT_UNREADABLE, `Accumulate runs ${level} on ${on}, and the change ${t.hash} has all its signatures and has not run. Whether it still can hangs on the block in which it was written, and that is not known: ${w.why}. Do not give the account up, make no new one on this, and send nothing to it. Ask again, or name another node; it can run until ${at(until)} at the latest.`, { partition: context.partition, level: reading.level, txHash: t.hash, until });
        }
        const blocks = { block: w.value.block, rulesFrom: w.value.from! };
        if (!w.value.inTime) {
          changes.push({ ...about, why: 'too_late', ...blocks });
          found.push(`The change ${t.hash} has all its signatures and never runs: it was written in block ${w.value.block} of ${on}, and the new rules began there with block ${w.value.from}. ${olds} proves only what was written up to block ${w.value.from! - KERNEL_V4_BLOCKS_BEFORE}.`);
          continue;
        }
        const able = after.filter((x) => readsElsewhere(rows, [x], context.partition).length === 0 && !unsignedOf(rows, [x]).length);
        const target = after.filter((x) => movingTo !== undefined && readsElsewhere(rows, [x], context.partition).some((r) => samePartition(r.partition!, movingTo)));
        if (changeProof(rows, [...able, ...target], Math.max(reading.level!, KERNEL_V5_BEGINS_AT_LEVEL)) === 'never') {
          changes.push({ ...about, why: 'other', ...blocks });
          found.push(`The change ${t.hash} was written in time and can still run, but after it the account has no verifier either that proves anything under the new rules: it does ${opsText(l.ops ?? []).join(', ')}.`);
          continue;
        }
        const odd = ops !== null || form.length > 0, short = until - now < SHORT_S ? { short: true as const } : {};
        if (odd) differing.push({ txHash: t.hash, account: context.controlAccount, signed: true, until, differs: [...(ops ? [ops] : []), ...form] });
        waits.push({ why: odd ? 'different' : 'execution', txHash: t.hash, account: context.controlAccount, until, ...blocks, ...short });
        told.push(`${inTimeText(t.hash, w.value, until)}${ops ? ` It is not the change that would come now: ${ops}. After it, ask again.` : ''}${form.length ? ` It is not written as this SDK writes one, so whether the verifiers take it is not known: ${form.join('; ')}.` : ''}`);
      }
    }
    if (waits.length === 0) {
      if (control.writtenCut) kernelFail(KERNEL_ACCOUNT_UNREADABLE, `Accumulate runs ${level} on ${on}. ${context.controlAccount} has more than ${WRITTEN} entries, and among the newest ${WRITTEN} is no change that can still run. An older one was not looked for, so do not give the account up on this.`, { partition: context.partition, level: reading.level });
      kernelFail(KERNEL_UPDATE_PASSED, e.message.replace(NOT_LOOKED_FOR, () => (found.length ? found.join(' ') : `On ${context.controlAccount} is no change of this kernel that was written before that and can still run.`)), { ...(e.details as object), changes });
    }
    // Only one of several can run, and the kernel takes the first.
    return {
      ...step, waitsFor: null, deadline: `The change has to have RUN by ${at(Math.max(...waits.map((x) => x.until!)))}; no other one can be made.`, ready: false, waits, notYours, differing, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context,
      say: [...told, ...found, ...strangersOf(), ...notes], spec: null,
    };
  }
}

/** By a node's word: the block in which a change was written, the block with which the new rules began (null: they have not), and whether version 4 can prove it. */
interface Timely { block: number; from: number | null; inTime: boolean; by: string[] }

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
  const ops = step.state === 'done' || does.join('\n') !== comes.join('\n') ? `it does ${does.join(', ')}${step.state === 'done' ? ', and nothing is left to change' : comes.length ? `, and what comes now is ${comes.join(', ')}` : ''}` : null;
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
