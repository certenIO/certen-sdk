/**
 * What a change of the verifiers of a kernel account rests on, read from the caller's own two nodes: which data accounts the kernel obeys, the partition of
 * Accumulate that both are on, the verifiers it has; and, for the way to the next pair of adapters, what is under way already.
 */
import { KERNEL_RELEASE_WINDOW_AHEAD_S, type KernelEvmReader, type KernelIntent, type KernelIntentLeg } from './build.js';
import { KERNEL_ACCOUNT_UNREADABLE, accumulateNode, extraOf, type AccumulateNode } from './node.js';
import { WRITTEN, known, readEntries, readLevel, readRules, readWrittenBlock, type AccountEntries, type Entry, type KernelEntry, type Read } from './reading.js';
import { KERNEL_MOVING_TO, KERNEL_NEXT_PAIR, KERNEL_PARTITION_UNKNOWN, KERNEL_TWO_PARTITIONS, KERNEL_UPDATE_PASSED, KERNEL_V4_BLOCKS_BEFORE, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, KERNEL_VERIFIERS_UNKNOWN, NOT_LOOKED_FOR, changeProof, isPaired, isValidatorVerifier, nextAdapterStep, ofVersion4, partitionToMoveTo, patchName, readsElsewhere, refuseTwoPartitions, releaseRows, samePartition, unlistedOf, unsignedOf, verifiersAfter, type NextAdapterParams, type NextAdapterStep, type ReleaseRow } from './partition.js';
import type { KernelReleaseList } from './review.js';
import { readKernelVerifiers } from './rpc.js';
import { KERNEL_ERROR_CODES, KERNEL_KIND_CONTROL, KERNEL_KIND_EXECUTE, KERNEL_MAX_WINDOW_S, KERNEL_MEMO, KERNEL_OP_ADD, KERNEL_OP_REMOVE, address20, checkKernelUrl, encodeKernelControl, encodeKernelIndex, isZero32, kernelAccountId, kernelFail, kernelKeccak, type Hex } from './wire.js';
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
  /**
   * `execution`, `different`: whether a verifier that the account keeps, and that the release list knows, can prove the change by the block in which it was written. True for one of version 4 only when that block is
   * `KERNEL_V4_BLOCKS_BEFORE` or more before the new rules, or when the ledger lists no change of the rules yet. And only when `until` is at most `KERNEL_MAX_WINDOW_S` after the time of that block, by both nodes when two are named: no verifier takes a longer window. (They count from the block after it, so up to an hour beyond it is not known.) False: none can, so it does not run. Not there: not known.
   */
  provable?: boolean;
  /** There is less left until `until` than `shortSeconds`. */
  short?: true;
}

/** Of a change that moves an account on, with less than this left it is `short`: a proof takes half an hour, and those of many accounts are made one after the other. */
export const KERNEL_SHORT_WINDOW_S = 72 * 3600;
/** The block after another one is there well within this, unless Accumulate halts just between the two. Only from here on is a window that ends too late said to be so. */
const NEXT_BLOCK_S = 3600;

/**
 * Whether the account has the new pair of adapters, said only as far as it is shown. `seated`: it has, and no other change that can still run takes it away. `coming`: the change that adds it has all its signatures,
 * is SHOWN to have been written early enough for a verifier that the account keeps, and with a window that this one takes, and no other change of this epoch that does not leave the pair can run. `contested`: another change that the account has accepted can run first and void it, or
 * takes a pair away that is there (`rivals`). `missing`: no such change is written, or it cannot run. `unknown`: something that this hangs on could not be read, or is not known.
 * With `movingTo` the two good words are about a pair for the partition where the account is NOW: one for the partition to come proves nothing before the move, so an account that has only that one is `missing`, and `notes` says why.
 */
export type KernelNewPair = 'seated' | 'coming' | 'contested' | 'missing' | 'unknown';
/** Another change of verifiers that the account has accepted and that can still run, as far as is known, and after which the account does not have the pair. */
export interface KernelRival {
  txHash: string;
  /** All of its signatures are there. */
  signed: boolean;
  /** Unix seconds; not there when the entry cannot be read. */
  until?: number;
  /** What the account has after it. `pair`: the new pair too (no longer given: such a one takes nothing away). `other`: something else that works under the new rules. `locked`: nothing that proves under the new rules, so nobody could then pay from it or change it. `unknown`: that is not known. */
  leaves: 'pair' | 'other' | 'locked' | 'unknown';
}
/** In `details.changes` of `KERNEL_UPDATE_PASSED`: a change of this kernel that the account has accepted, and why it does not save the account. `other`: it could still run, and leaves the account without a verifier that is known to prove, or nobody can say what proves it. `window`: its window ends more than an hour beyond `KERNEL_MAX_WINDOW_S` after the block in which it was written, and no verifier takes that. */
export interface KernelPassedChange { txHash: string; why: 'ran_out' | 'too_late' | 'window' | 'unsigned' | 'cannot_run' | 'other'; until: number; block?: number; rulesFrom?: number }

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
  /** With less than so many seconds left of its window a change is `short`; default `KERNEL_SHORT_WINDOW_S`, 72 hours. */
  shortSeconds?: number;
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
  /** Whether the account has the new pair, or will have it. By the word of the nodes in `nodes`; that the prover has kept the state of the block is not seen, so it is no permission to raise the level of Accumulate. */
  newPair: KernelNewPair;
  /** With `contested`: the other changes that can still run. `say` tells of them right after its sentences for `waits`. */
  rivals: KernelRival[];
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
  let moved = 0;
  for (let i = 0; i < 3; i++) {
    const before = await wordOf(p, 'epoch()');
    const next = await nextInEpoch(p, before).catch((e: unknown) => { if (e instanceof RulesChanged) return null; throw e; });
    if (next === null) { moved++; continue; }
    if (await wordOf(p, 'epoch()') === before) return next;
  }
  if (moved > 0) kernelFail(KERNEL_ACCOUNT_UNREADABLE, `the level of Accumulate changed while the account was read, or ${accumulateNode(p.accumulateRpc).host} does not say the same each time. Ask again.`);
  return kernelFail(KERNEL_ERROR_CODES.epoch, `the verifiers of ${p.kernel} on chain ${p.chainId} changed each time while they were read; ask again`);
}

/** The ledger lists another level than a moment ago: what was read before that is of other rules. */
class RulesChanged extends Error {}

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
  // And before anybody is asked to sign a change that makes room: one can be under way (`full`).
  let passed: CertenError | undefined, full: CertenError | undefined, step: NextAdapterStep;
  const rows = releaseRows(p.release, chainId);
  const noStep = (state: 'clear' | 'add', e: CertenError): NextAdapterStep => {
    const pairAddresses = (e.details as { pair: [string, string] }).pair, [payments, control] = pairAddresses.map((x) => rows.find((r) => r.address.toLowerCase() === x)?.name ?? x) as [string, string];
    return { state, ops: [], waitsFor: null, others: [], unknown: unlistedOf(rows, asked.current), unsigned: [], deadline: null, pair: { payments, control }, pairAddresses, say: [] };
  };
  const noRoom = (e: unknown): e is CertenError => e instanceof CertenError && e.code === KERNEL_NEXT_PAIR && (e.details as { room?: boolean } | undefined)?.room === false;
  try { step = nextAdapterStep(asked); } catch (e) {
    if (noRoom(e)) { full = e; step = noStep('clear', e); }
    else if (e instanceof CertenError && e.code === KERNEL_VERIFIERS_UNKNOWN && reading.level !== null && reading.level < KERNEL_V4_ENDS_AT_LEVEL) { full = e; step = noStep('add', e); }
    else {
      if (!(e instanceof CertenError) || (e.code !== KERNEL_UPDATE_PASSED && e.code !== KERNEL_VERIFIERS_UNKNOWN)) throw e;
      passed = e;
      // What the change was when it could still be made.
      try { step = nextAdapterStep({ ...asked, updateLevel: KERNEL_V4_ENDS_AT_LEVEL - 1 }); } catch (e2) {
        if (!noRoom(e2) && !(e2 instanceof CertenError && e2.code === KERNEL_VERIFIERS_UNKNOWN)) throw e2;
        step = noStep('add', e2);
      }
    }
  }
  const shortS = p.shortSeconds ?? KERNEL_SHORT_WINDOW_S;
  if (!Number.isSafeInteger(shortS) || shortS < 0) kernelFail(KERNEL_ERROR_CODES.window, `shortSeconds is a whole number of seconds, and not ${String(shortS)}`, { rule: 'short_seconds' });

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
  const seen = await judgedChanges();
  if (passed) return stillWaiting(passed);
  if (full) return makingRoom(full);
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
      const until = Number(l.notAfter), judged = seen.find((x) => x.l === l);
      if (until <= now) {
        if (step.state !== 'done') late.push(`An earlier change, ${t.hash}, ran out at ${at(until)} and changed nothing. It has to be made and signed again.`);
        continue;
      }
      const { ops, form, may, provable, tooLong, w: written } = judged!;
      // While version 4 still proves, a second change beside one that can run in some form is how an account gets locked: so that one ends first.
      const waitsHere = step.state !== 'done' && (form.length === 0 || (t.signed && may && reading.level === 0)), short = until - now < shortS, hangs = byOld(l);
      if (written?.known === false) notes.push(`In which block ${t.hash} was written is not known: ${written.why}.${hangs ? ` Only what is written ${KERNEL_V4_BLOCKS_BEFORE} blocks or more before ${ends} can be proven through ${olds}, so that is to be known before ${ends} comes.` : ''}`);
      const block = written?.known ? { block: written.value.block } : {};
      // Beside version 4 an adapter for changes of control alone: what was written in time runs through version 4, and nothing else has to be waited for.
      if (written?.known && hangs && !ops && form.length === 0 && reading.level !== null && reading.level >= KERNEL_V4_ENDS_AT_LEVEL && written.value.inTime && !tooLong) {
        for (let i = waits.length - 1; i >= 0; i--) if (waits[i]!.why === 'update' || waits[i]!.why === 'special_proof') { waits.splice(i, 1); told.splice(i, 1); }
        waits.push({ why: 'execution', txHash: t.hash, account: context.controlAccount, until, ...block, rulesFrom: written.value.from!, ...(provable ? { provable } : {}), ...(short ? { short: true as const } : {}) });
        told.push(inTimeText(t.hash, written.value, until));
        overtaken = { waitsFor: null, deadline: `The change has to have RUN by ${at(until)}.` };
        continue;
      }
      if (waitsHere) waits.push({ why: ops || form.length ? 'different' : t.signed ? 'execution' : 'signatures', txHash: t.hash, account: context.controlAccount, until, ...block, ...(t.signed && provable !== undefined ? { provable } : {}), ...(short ? { short: true as const } : {}) });
      if (!ops && form.length === 0) {
        const left = short ? ` ${hoursLeft(until)} left of its window: ${t.signed ? 'whoever makes the proofs should take it first' : 'have it signed at once, or let it run out and make a new one with a window of just under 7 days (the change that this gives has one)'}.` : '';
        const atLevel0 = hangs && reading.level! < KERNEL_V4_ENDS_AT_LEVEL, never = t.signed && provable === false;
        told.push(never ? `Not yet: the change ${t.hash} has all its signatures and does not run: ${tooLong ? tooLongText(written!, until) : `it was written in block ${written?.known ? written.value.block : '?'} of ${on}, and nothing that the account has and the release list knows proves a change of that block`}. It is over at ${at(until)}; ask again then.`
          : t.signed ? `Not yet: the change ${t.hash} is signed and has not run on chain ${chainId}. There is nothing to do but to ask again; it runs by ${at(until)} or never.${written?.known ? ` It was written in block ${written.value.block} of ${on}.${atLevel0 ? ` Should ${ends} come there before it has run, it can still be proven through ${olds}, if ${ends} begins with block ${written.value.block + KERNEL_V4_BLOCKS_BEFORE} or a later one.` : ''}${noTime(written.value, until)}` : ''}${left}`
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

  const { newPair, rivals, contest } = standing();
  // All is done, and one can still undo it.
  if (step.state === 'done' && newPair === 'contested') {
    for (const r of rivals) { waits.push({ why: 'different', txHash: r.txHash, account: context.controlAccount, ...(r.until === undefined ? {} : { until: r.until }) }); told.push(`Not yet: the change ${r.txHash} can still run.`); }
  }
  const strange = strangersOf();
  const ready = step.state !== 'done' && waits.length === 0;
  const windowSay = ready ? [`Give it a window of just under 7 days, not the usual 24 hours: it has to be signed, proven and run before that ends. The change that this gives asks for it (windowSeconds ${KERNEL_RELEASE_WINDOW_AHEAD_S}; \`kernel build --window 7d\` for one written by hand).`] : [];
  return {
    ...step, ...overtaken, ready, waits, notYours, differing, newPair, rivals, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context,
    say: [...told, ...contest, ...(waits.some((w) => w.why === 'signatures' || w.why === 'execution') ? [] : late), ...other, ...strange, ...notes, ...say, ...windowSay],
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
      // The new rules came between the two questions: the level that all of this was judged at is not the one that runs.
      if (n === node && reading.level !== null && rules.value.level !== reading.level) throw new RulesChanged();
      const from = rules.value.from.value;
      if (from === null && reading.level !== 0) return { known: false, why: `${n.host} lists no change of the rules, and ${reading.why ?? 'another level was read before'}` };
      const { block: at, time } = block.value, { fifth, after } = rules.value;
      return { known: true, value: { block: at, time, from, fifth: fifth.known ? fifth.value : null, after: after.known ? after.value : null, inTime: from === null || at + KERNEL_V4_BLOCKS_BEFORE <= from, by: [n.host] } };
    };
    const one = await read(node), second = p.secondAccumulateRpc ? accumulateNode(p.secondAccumulateRpc, p.fetch ? { fetch: p.fetch } : {}) : undefined;
    if (!one.known || !second || second.host === node.host) return one;
    const two = await read(second);
    // The time stands on two nodes or on none: it can end an account, and call a change over that takes the pair away.
    if (!two.known) return one.value.inTime || (one.value.fifth !== null && one.value.block >= one.value.fifth) ? { known: true, value: { ...one.value, time: null } } : two;
    // The rules can have begun between the two questions; asked again they say the same.
    if (two.value.block !== one.value.block || two.value.from !== one.value.from || two.value.fifth !== one.value.fifth) return { known: false, why: `${node.host} says block ${one.value.block}, and new rules from block ${one.value.from ?? 'none'} on; ${second.host} says block ${two.value.block}, and new rules from block ${two.value.from ?? 'none'} on${two.value.fifth === one.value.fifth ? '' : `; and ${patchName(KERNEL_V5_BEGINS_AT_LEVEL)} from block ${one.value.fifth ?? 'none'} on by the first, ${two.value.fifth ?? 'none'} by the second`}` };
    const [t1, t2] = [one.value.time, two.value.time];
    if (t1 !== null && t2 !== null && t1 !== t2) return { known: false, why: `${node.host} says that block ${one.value.block} is of ${at(t1)}, and ${second.host} says ${at(t2)}` };
    return { known: true, value: { ...one.value, time: t1 === null || t2 === null ? null : t1, after: one.value.after === two.value.after ? one.value.after : null, by: [node.host, second.host] } };
  }
  /** Why no verifier takes a change whose window ends too long after its block. */
  function tooLongText(w: Read<Timely>, until: number): string {
    return `its window ends at ${at(until)}, and it was written in block ${w.known ? `${w.value.block} of ${on}, of ${at(w.value.time!)}` : '?'}: that is more than the ${KERNEL_MAX_WINDOW_S / 86_400} days which the verifiers take, counted from that block`;
  }
  function noTime(w: Timely, until: number): string {
    if (w.time !== null) return until > w.time + KERNEL_MAX_WINDOW_S ? ` Its window ends more than ${KERNEL_MAX_WINDOW_S / 86_400} days after that block. The verifiers count from the block after it, so whether they take it is not known.` : '';
    return ` The time of that block is not known, so neither is whether its window is one that the verifiers take: it has to end at most ${KERNEL_MAX_WINDOW_S / 86_400} days after that block.`;
  }

  /** The first line for a change that version 4 still proves although the new rules run. It stands alone in some answers, so all that matters is in it. */
  function inTimeText(hash: string, w: Timely, until: number): string {
    return `Not yet, and do not give the account up: the change ${hash} has all its signatures and was written in block ${w.block} of ${on}, and the new rules began there with block ${w.from}. ${olds} proves what was written up to block ${w.from! - KERNEL_V4_BLOCKS_BEFORE}, so by its block this change can still be proven and run on chain ${chainId}, until ${at(until)}, if the prover has kept the state of that block. That is not seen from here: ask CERTEN whether ${hash.slice(0, 12)}... was captured. `
      + `Make no new account and sign no second change; ask again. Until it has run, send nothing to the account and sign no payment from it: nothing proves one that is written now.${noTime(w, until)} `
      + `${until - now < shortS ? `${hoursLeft(until)} left: have it proven and run first. ` : ''}When it ends without having run, nobody can change the account any more.`
      + (w.by.length > 1 ? ` ${w.by.join(' and ')} both say these blocks.` : ` The blocks are the word of ${w.by[0]} alone.`);
  }

  /** Every change of this epoch that the account has accepted and whose window has not ended, with what can become of it. */
  async function judgedChanges(): Promise<Judged[]> {
    const out: Judged[] = [], wanted = step.pairAddresses ?? [];
    const level = reading.level;
    for (const t of control.accepted) {
      if (t.content.is === 'torn') { out.push({ hash: t.hash, signed: t.signed, ops: null, form: ['it cannot be read as an entry for a kernel'], may: true, after: null, leaves: 'unknown' }); continue; }
      for (const l of legsOf(t, KERNEL_KIND_CONTROL)) {
        const until = Number(l.notAfter);
        if (until <= now) continue;
        const { ops, form } = await differences(t, l, step, now, hasRun);
        const gone = new Set((l.ops ?? []).filter((o) => o.kind === KERNEL_OP_REMOVE).map((o) => o.addr.toLowerCase()));
        // A verifier cannot prove its own removal, and one of another partition or without signers proves nothing.
        const stay = held.filter((x) => !gone.has(x) && !unsignedOf(rows, [x]).length && !readsElsewhere(rows, [x], context.partition).length), after = verifiersAfter(rows, held, l.ops ?? []);
        const w = t.signed ? await timely(t.hash) : undefined;
        // Every verifier counts the seven days of a window from the time of the block AFTER the one in which the change was written, which is not read: between that and an hour beyond, nobody knows.
        const time = w?.known ? w.value.time : null, over = time === null ? null : until - time - KERNEL_MAX_WINDOW_S, tooLong = over !== null && over > NEXT_BLOCK_S;
        const proves = stay.map((x): boolean | undefined => {
          const r = rows.find((y) => y.address.toLowerCase() === x);
          if (!r) return undefined;
          if (tooLong) return false;
          const v = byBlock(r);
          return v && (over === null || over > 0) ? undefined : v;
        });
        function byBlock(r: ReleaseRow): boolean | undefined {
          if (isValidatorVerifier(r)) return true;
          if (!w?.known) return undefined;
          if (!isPaired(r)) return w.value.inTime;
          if (w.value.fifth === null) return level !== null && level < KERNEL_V5_BEGINS_AT_LEVEL ? false : undefined;
          // The adapter for changes of control takes an ordinary proof only for what was written beyond that level, whatever runs today.
          return w.value.block < w.value.fifth ? false : r.role === 'payments' || (w.value.after !== null && w.value.block >= w.value.after) ? true : undefined;
        }
        const provable = !w ? undefined : proves.includes(true) ? true : proves.includes(undefined) ? undefined : false;
        // One without all its signatures is written with the last of them: now, or when version 5 has begun.
        const may = after !== null && (t.signed ? provable !== false : stay.length > 0 && (level === null || unlistedOf(rows, stay).length > 0 || [level, Math.max(level, KERNEL_V5_BEGINS_AT_LEVEL)].some((n) => changeProof(rows, stay, n) !== 'never')));
        const useful = (after ?? []).filter((x) => !unsignedOf(rows, [x]).length && readsElsewhere(rows, [x], context.partition).every((r) => movingTo !== undefined && samePartition(r.partition!, movingTo)));
        const leaves: Judged['leaves'] = after !== null && wanted.length > 0 && wanted.every((x) => after.includes(x)) ? 'pair' : changeProof(rows, useful, Math.max(level ?? 0, KERNEL_V5_BEGINS_AT_LEVEL)) !== 'never' ? 'other' : unlistedOf(rows, useful).length ? 'unknown' : 'locked';
        out.push({ hash: t.hash, signed: t.signed, until, l, ops, form, ...(w ? { w } : {}), ...(provable === undefined ? {} : { provable }), ...(tooLong ? { tooLong } : {}), may, after, leaves });
      }
    }
    return out;
  }

  /** Whether the new pair is there or will be, only as far as it is shown; and what can come between. */
  function standing(): { newPair: KernelNewPair; rivals: KernelRival[]; contest: string[] } {
    const may = seen.filter((x) => x.may), whole = control.waitingInAll === undefined && !control.writtenCut, seated = step.state === 'remove' || step.state === 'done';
    /** A second node was asked for the blocks as well, and gave none: one alone does not show it. */
    const half = (x: Judged): boolean => p.secondAccumulateRpc !== undefined && x.w?.known === true && x.w.value.by.length < 2;
    const shown = (x: Judged): boolean => x.provable === true && reading.level !== null && !half(x);
    // Of several copies any one brings the pair, so one that is shown to run is enough.
    const goods = seated ? [] : may.filter((x) => x.signed && x.leaves === 'pair' && !x.ops && x.form.length === 0), good = goods.find(shown) ?? goods[0];
    const has = away ? pairHere(held) : seated;
    const against = has ? may.filter((x) => (away ? !pairHere(x.after ?? []) : x.leaves !== 'pair')) : good && !away ? may.filter((x) => x.leaves !== 'pair') : [];
    // One that brings the pair and is not the change that comes now, or that nobody can say who proves.
    const perhaps = may.some((x) => x.signed && x.leaves === 'pair' && x.form.length === 0);
    const newPair: KernelNewPair = against.length ? 'contested' : !whole ? 'unknown' : has ? 'seated' : away ? 'missing' : !good ? (reading.level === null || perhaps ? 'unknown' : 'missing') : shown(good) ? 'coming' : 'unknown';
    if (away && !has && (seated || perhaps)) notes.push(`${step.pair.payments} and ${step.pair.control}, which the account ${seated ? 'has' : 'is about to get'}, read partition ${movingTo}, and the account is on ${on}: they prove nothing before it is moved. So it does not count as having the new pair (${newPair}): if ${ends} comes before the move, or the move does not come, nothing of that pair pays from the account or changes it.`);
    if (!against.length) return { newPair, rivals: [], contest: [] };
    const tell = (x: Judged): string => `${x.hash} ${x.signed ? 'has all its signatures' : 'waits for more signatures: let nobody sign it further, or vote no'}${x.l ? `, and does ${opsText(x.l.ops ?? []).join(', ')}${x.form.length ? ` (${x.form.join('; ')})` : ''}${x.until === undefined ? '' : `, until ${at(x.until)}`}` : ', and cannot be read, so what it does is not known'}.${leavesText(x)}`;
    return {
      newPair, rivals: against.map((x) => ({ txHash: x.hash, signed: x.signed, ...(x.until === undefined ? {} : { until: x.until }), leaves: away && x.leaves === 'pair' ? 'unknown' : x.leaves })),
      contest: [`${good && !has ? `Do not count on ${good.hash}: another change of this account can run first. Only one can run in this epoch of the kernel, and it voids the others.` : `The account has the new pair, and a change that takes it away can still run.`} ${against.map(tell).join(' ')}${good && !has ? ` See to it that ${good.hash.slice(0, 12)}... is proven and run first.` : ''}`],
    };
  }

  /** Both halves of a pair for the partition where the account is now, and somebody makes proofs for them. */
  function pairHere(list: readonly string[]): boolean {
    const here = rows.filter((r) => list.includes(r.address.toLowerCase()) && isPaired(r) && !r.nobodySigns && r.partition !== undefined && samePartition(r.partition, context.partition));
    return here.some((x) => x.role === 'payments' && here.some((y) => y.role === 'control' && y.anchor!.toLowerCase() === x.anchor!.toLowerCase()));
  }

  /** What the account has after a change that can still run. */
  function leavesText(x: Judged): string {
    const level0 = reading.level !== null && reading.level < KERNEL_V4_ENDS_AT_LEVEL, rest = (x.after ?? []).map(nameOf).join(' and ') || 'no verifier at all';
    if (x.after === null) return ' What the account has after it is not known.';
    return x.leaves === 'locked' ? level0 ? ` After it the account has only ${rest}, and unless the new pair is added before ${ends} comes on ${on}, it is then LOCKED FOR GOOD: nobody can pay from it or change it, CERTEN included.` : ` After it the account has only ${rest} and is LOCKED FOR GOOD: nobody can pay from it or change it, CERTEN included.`
        : x.leaves === 'unknown' ? ` After it the account has only ${rest}, and nobody can say whether anything of that proves a change or a payment${level0 ? ` once ${ends} is on` : ''}: it may then be locked for good.` : x.leaves === 'other' ? ` After it the account does not have ${step.pair.payments} and ${step.pair.control}.` : away ? ` After it the account has no pair for ${on}, where it is now.` : ' After it the account has the new pair too.';
  }

  /** Nobody can add the pair for want of room, or it is not known who proves anything. A change that is under way comes before a new one is asked for. */
  function makingRoom(e: CertenError): KernelNext {
    for (const x of seen.filter((y) => y.may)) {
      const l = x.l, ops = l?.ops ?? [], left = x.after, missing = (step.pairAddresses ?? []).filter((y) => !left?.includes(y)).length;
      // Somebody known, whom it leaves, proves it and the next one.
      const sure = left !== null && x.form.length === 0 && changeProof(rows, held.filter((y) => left.includes(y) && !readsElsewhere(rows, [y], context.partition).length), reading.level ?? 0) !== 'never';
      // It is the change that makes room when it only removes, and there is room after it. A full account can need two of them (`part`).
      const takes = step.state === 'clear' && sure && ops.length > 0 && ops.every((o) => o.kind === KERNEL_OP_REMOVE), room = takes && left!.length + missing <= 4, part = takes && !room;
      const brings = x.leaves === 'pair' && x.form.length === 0, nobody = !takes && !(brings && sure);
      const does = l ? `which does ${opsText(ops).join(', ')}` : 'which cannot be read, so what it does is not known', until = x.until;
      waits.push({ why: !room ? 'different' : x.signed ? 'execution' : 'signatures', txHash: x.hash, account: context.controlAccount, ...(until === undefined ? {} : { until }), ...(x.w?.known ? { block: x.w.value.block, ...(x.w.value.from === null ? {} : { rulesFrom: x.w.value.from }) } : {}),
        ...(x.signed && x.provable !== undefined ? { provable: x.provable } : {}), ...(until !== undefined && until - now < shortS ? { short: true as const } : {}) });
      if (!room) differing.push({ txHash: x.hash, account: context.controlAccount, signed: x.signed, until: until ?? 0, differs: [l ? `it does ${opsText(ops).join(', ')}` : 'it cannot be read as an entry for a kernel', ...(l ? x.form : [])] });
      told.push(`Not yet: ${room ? 'the change that makes room is under way' : 'the account has accepted a change already'}: ${x.hash}, ${does}. ${x.signed ? 'It has all its signatures and has not run' : nobody ? `It waits for more signatures: let nobody sign it further, or vote no${brings ? ', until it is known who proves it' : ''}` : 'It waits for more signatures; whoever still has to sign finds it with `certen pending list`'}.`
        + `${part ? ` It takes one away, and there is no room yet after it: another one has to go too, in a change of its own.` : room ? '' : `${leavesText(x)}${brings && !sure ? ' Nothing that it keeps and that the release list knows proves it, so whether it can run is not known.' : brings ? '' : ' It makes no room.'}`} Sign no second one: only one can run in this epoch of the kernel, and it voids the others.${until === undefined ? '' : ` It is over at ${at(until)}.`} Ask again then, or when it has run.`);
    }
    if (!waits.length) throw e;
    const only = waits.every((x) => x.why === 'unseen');
    const { newPair, rivals, contest } = standing();
    return { ...step, ready: false, waits, notYours, differing, newPair, rivals, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context, say: [...told, ...contest, ...(only ? [e.message] : []), ...strangersOf(), ...notes], spec: null };
  }

  /** Nothing that the account has proves a change that is written now. Is there one that was written in time and can still run? */
  async function stillWaiting(e: CertenError): Promise<KernelNext> {
    const changes: KernelPassedChange[] = [], found: string[] = [], level = patchName(reading.level!), unlisted = unlistedOf(rows, held).join(' and ');
    for (const t of control.accepted) {
      if (t.content.is === 'torn') { found.push(`${t.hash} on ${context.controlAccount} looks like an entry for a kernel and cannot be read as one.`); continue; }
      for (const l of legsOf(t, KERNEL_KIND_CONTROL)) {
        const until = Number(l.notAfter), about = { txHash: t.hash, until };
        if (!t.signed) {
          if (until <= now) continue;
          changes.push({ ...about, why: 'unsigned' });
          found.push(`The change ${t.hash} waits on ${context.controlAccount} for more signatures. With the last one now it would be written under the rules of ${level}, and nothing that the account has${unlisted ? ' and the release list knows' : ''} proves that: let nobody sign it further.`);
          continue;
        }
        if (until <= now) {
          changes.push({ ...about, why: 'ran_out' });
          found.push(`The change ${t.hash} had all its signatures and did not run before its window ended at ${at(until)}. It cannot run any more.`);
          continue;
        }
        const x = seen.find((y) => y.l === l)!, { ops, form, after } = x, does = opsText(l.ops ?? []).join(', ');
        const differ = (): void => { differing.push({ txHash: t.hash, account: context.controlAccount, signed: true, until, differs: [...(ops ? [ops] : [`it does ${does}`]), ...form] }); };
        if (after === null || (!byOld(l) && !x.may)) {
          changes.push({ ...about, why: 'cannot_run' });
          found.push(`The change ${t.hash} has all its signatures, and the kernel refuses what it does (${does}) with the verifiers that it has now.`);
          continue;
        }
        if (!byOld(l)) {
          changes.push({ ...about, why: 'other' }); differ();
          found.push(`The change ${t.hash} has all its signatures and does ${does}. Nothing that stays and that the release list knows proves it, so whether it can run is not known.`);
          continue;
        }
        const w = x.w!;
        if (!w.known) {
          return kernelFail(KERNEL_ACCOUNT_UNREADABLE, `Accumulate runs ${level} on ${on}, and the change ${t.hash} has all its signatures and has not run. Whether it still can hangs on the block in which it was written, and that is not known: ${w.why}. Do not give the account up, make no new one on this, and send nothing to it. Ask again, or name another node; it can run until ${at(until)} at the latest.`, { partition: context.partition, level: reading.level, txHash: t.hash, until });
        }
        const blocks = { block: w.value.block, rulesFrom: w.value.from! };
        if (x.tooLong) {
          changes.push({ ...about, why: 'window', ...blocks });
          found.push(`The change ${t.hash} has all its signatures and ${unlisted ? `does not run, unless ${unlisted}, which the release list does not name, proves it` : 'never runs'}: ${tooLongText(w, until)}.`);
          continue;
        }
        if (!w.value.inTime) {
          changes.push({ ...about, why: 'too_late', ...blocks });
          found.push(`The change ${t.hash} has all its signatures and ${unlisted ? `does not run, unless ${unlisted}, which the release list does not name, proves it` : 'never runs'}: it was written in block ${w.value.block} of ${on}, and the new rules began there with block ${w.value.from}. ${olds} proves only what was written up to block ${w.value.from! - KERNEL_V4_BLOCKS_BEFORE}.`);
          continue;
        }
        if (x.leaves === 'locked' || x.leaves === 'unknown') {
          changes.push({ ...about, why: 'other', ...blocks }); differ();
          found.push(`The change ${t.hash} was written in time and can still run, but after it the account has no verifier either that ${x.leaves === 'unknown' ? 'is known to prove' : 'proves'} anything under the new rules: it does ${does}.`);
          continue;
        }
        const odd = ops !== null || form.length > 0, short = until - now < shortS ? { short: true as const } : {};
        if (odd) differ();
        waits.push({ why: odd ? 'different' : 'execution', txHash: t.hash, account: context.controlAccount, until, ...blocks, ...(x.provable ? { provable: true } : {}), ...short });
        told.push(`${inTimeText(t.hash, w.value, until)}${ops ? ` It is not the change that would come now: ${ops}. After it, ask again.` : ''}${form.length ? ` It is not written as this SDK writes one, so whether the verifiers take it is not known: ${form.join('; ')}.` : ''}`);
      }
    }
    if (!waits.some((x) => x.why !== 'unseen')) {
      if (control.writtenCut) kernelFail(KERNEL_ACCOUNT_UNREADABLE, `Accumulate runs ${level} on ${on}. ${context.controlAccount} has more than ${WRITTEN} entries, and among the newest ${WRITTEN} is no change that can still run. An older one was not looked for, so do not give the account up on this.`, { partition: context.partition, level: reading.level });
      kernelFail(e.code, e.message.replace(NOT_LOOKED_FOR, () => (found.length ? found.join(' ') : `On ${context.controlAccount} is no change of this kernel that was written before that and can still run.`)), { ...(e.details as object), changes });
    }
    // Only one of several can run, and the kernel takes the first.
    const { newPair, rivals, contest } = standing();
    return {
      ...step, waitsFor: null, deadline: `The change has to have RUN by ${at(Math.max(...waits.flatMap((x) => (x.until === undefined ? [] : [x.until]))))}; no other one can be made.`, ready: false, waits, notYours, differing, newPair, rivals, notes, nodes: where.from.filter((h) => reading.from.includes(h)), updateLevel: reading.level, context,
      say: [...told, ...contest, ...found, ...strangersOf(), ...notes], spec: null,
    };
  }
}

/** By a node's word: the block in which a change was written, the block with which the new rules began (null: they have not), and whether version 4 can prove it. */
interface Timely { block: number; /** Unix seconds; null: not known. */ time: number | null; from: number | null; /** The block with which the rules of version 5 began; null: not yet, or not known. */ fifth: number | null; /** That of the first level beyond; null: the same. */ after: number | null; inTime: boolean; by: string[] }

/** A change of this epoch whose window has not ended. */
interface Judged {
  hash: string; signed: boolean; until?: number;
  /** Not there for an entry that cannot be read. */
  l?: KernelIntentLeg;
  ops: string | null; form: string[];
  /** The block, for one that has all its signatures. */
  w?: Read<Timely>;
  /** Whether a verifier that stays and that the list knows can prove it from that block; undefined: not known. */
  provable?: boolean;
  /** Its window ends later than any verifier takes for that block. */
  tooLong?: true;
  /** Whether it can still run, as far as is known: only what is shown not to is left out. */
  may: boolean;
  /** The verifiers after it; null: the kernel refuses it. */
  after: string[] | null;
  leaves: KernelRival['leaves'];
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
  const read = async (n: AccumulateNode): Promise<{ level: number | null; why?: string; notes: string[] }> => {
    const r = await readRules(n, partition, now);
    return r.known ? { level: r.value.level, notes: r.value.plain ? [`The ledger of partition ${partition} lists a change of the rules without a KourouPatch. A verifier of version 4 proves nothing from it on, so it counts as ${patchName(KERNEL_V4_ENDS_AT_LEVEL)} here.`] : [] } : { level: null, why: `${n.host}: ${r.why}`, notes: [] };
  };
  const one = await read(node), said = one.notes;
  const second = p.secondAccumulateRpc ? accumulateNode(p.secondAccumulateRpc, p.fetch ? { fetch: p.fetch } : {}) : undefined;
  if (!second || one.level === null) return { level: one.level, from: [node.host], ...(one.why ? { why: one.why } : {}), notes: said };
  if (second.host === node.host) return { level: one.level, from: [node.host], notes: [...said, `Both Accumulate nodes are ${node.host}, so there is one answer and not two.`] };
  const two = await read(second);
  if (two.level === null) return { level: one.level, from: [node.host], notes: [...said, `The second Accumulate node did not say which level runs: ${two.why}. The level is that of ${node.host} alone.`] };
  if (two.level !== one.level) return { level: null, from: [], why: `${node.host} says level ${one.level}, ${second.host} says level ${two.level}`, notes: said };
  return { level: one.level, from: [node.host, second.host], notes: said };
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
