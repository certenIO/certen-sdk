/**
 * What a change of the verifiers of a kernel account rests on, read from the caller's own two nodes: which data accounts the kernel obeys, the partition of
 * Accumulate that both are on, the verifiers it has; and, for the way to the next pair of adapters, what is under way already.
 */
import type { KernelEvmReader, KernelIntent, KernelIntentLeg } from './build.js';
import type { Signers } from './control.js';
import { accumulateNode, votesOn, type AccumulateNode, type PendingTransaction } from './node.js';
import { nextAdapterStep, refuseTwoPartitions, samePartition, type NextAdapterParams, type NextAdapterStep } from './partition.js';
import type { KernelReleaseList } from './review.js';
import { readKernelVerifiers } from './rpc.js';
import { readKernelEntry } from './signing.js';
import { KERNEL_ERROR_CODES, KERNEL_KIND_CONTROL, KERNEL_KIND_EXECUTE, KERNEL_MEMO, KERNEL_OP_ADD, KERNEL_OP_REMOVE, address20, checkKernelUrl, kernelAccountId, kernelFail, kernelKeccak, type Hex } from './wire.js';
import { utf8 } from '../bytes.js';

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
const usualAccount = (control: string): string => `${/^acc:\/\/[^/]+/i.exec(control)![0]}/kernel`;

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
}

/**
 * The facts by which a change of verifiers is judged just before it is signed, read again whatever a file says. Where a node of the chain is at hand the kernel itself says
 * which accounts it obeys (`KERNEL_ACCOUNT_DIFFERS`), which verifiers it has and in which epoch it is. Where none is, nobody can tell that the payment account is the right one:
 * its partition then only counts when it is another one, and is left out otherwise, so that the review says that it was not checked.
 */
export async function readKernelChangeFacts(p: KernelChangeFactsParams): Promise<{ partition: string; paymentPartition?: string; paymentAccount: string; currentVerifiers?: Record<string, string[]>; currentEpochs?: Record<string, string> }> {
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
  };
}

// ── from one pair of adapters to the next ──────────────────────────────────────────────────────────────────────

/** The newest entries of each of the two accounts that are looked at, and so many of those that wait on them. Anybody can add to the second list. */
const NEWEST = 100, WAITING = 1000;
/** An entry whose window begins later than this many seconds from now is not the change that comes now. */
const EARLY = 900;

/** Something that has to end first. */
export interface KernelNextWait {
  /**
   * `signatures`: this change, or one that somebody of the account has signed, waits for signatures on Accumulate. `execution`: it is signed and has not run on the chain.
   * `payment`: a payment that the change would void. `update`: the change can be proven only once Accumulate runs its update on the partition; it has no transaction and no end.
   */
  why: 'signatures' | 'execution' | 'payment' | 'update';
  txHash?: string;
  account: string;
  /** Unix seconds: after this it cannot run any more. */
  until?: number;
}

export interface KernelNextParams extends KernelContextParams, Pick<NextAdapterParams, 'anchor' | 'paymentsAdapter' | 'controlAdapter'> {
  release: KernelReleaseList;
  /** Go on although payments that have not run are lost by it. */
  voidPayments?: boolean;
  /** Unix seconds; default the local clock. */
  now?: number;
}

export interface KernelNext extends NextAdapterStep {
  /** Whether the change can be made now. False while something has to end first, and when nothing is left to do. */
  ready: boolean;
  waits: KernelNextWait[];
  /** Entries that wait on one of the two accounts, that nobody of the account has signed, and that do not make this change: anybody can put one there. They hold up nothing. */
  notYours: { txHash: string; account: string }[];
  /** Whether Accumulate runs with KourouPatch2 on the partition; null when that could not be read. */
  updated: boolean | null;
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
  const context = await kernelContext(p);
  const chainId = BigInt(p.chainId), kernel = p.kernel.toLowerCase(), now = p.now ?? Math.floor(Date.now() / 1000);
  const node = accumulateNode(p.accumulateRpc, p.fetch ? { fetch: p.fetch } : {});
  const updated = await node.updated(context.partition);
  const step = nextAdapterStep({
    chainId, kernel, current: Object.values(context.currentVerifiers)[0]!, release: p.release, partition: context.partition, updated,
    ...(p.anchor ? { anchor: p.anchor } : {}), ...(p.paymentsAdapter ? { paymentsAdapter: p.paymentsAdapter } : {}), ...(p.controlAdapter ? { controlAdapter: p.controlAdapter } : {}),
  });

  const notes: string[] = [];
  const notYours: KernelNext['notYours'] = [];
  const opsText = (ops: readonly { kind: number | string; addr: string; codeHash?: string }[]): string => ops
    .map((o) => (o.kind === 'add' || o.kind === KERNEL_OP_ADD ? `add ${o.addr} ${o.codeHash}` : o.kind === 'remove' || o.kind === KERNEL_OP_REMOVE ? `remove ${o.addr}` : `${o.kind} ${o.addr}`).toLowerCase()).sort().join('\n');
  const fits = (l: KernelIntentLeg): boolean => l.chainId === chainId && l.kernel === kernel && l.epoch === epoch;
  /** Exactly the change that comes now, which nobody needs to make a second time, whoever wrote it down. */
  const isStep = (t: PendingTransaction, legs: readonly KernelIntentLeg[]): boolean => step.state !== 'done' && legs.length === 1 && t.body.scratch !== true && opsText(legs[0]!.ops ?? []) === opsText(step.ops)
    && Number(legs[0]!.notBefore) <= now + EARLY && t.extra.every((x) => x.name === 'memo' && x.value === KERNEL_MEMO);

  /** The entries of an account that this kernel could still take: written for the epoch it is in. Every change of verifiers begins another epoch. */
  const open = async (account: string, kind: number): Promise<{ txHash: string; until: number; signed: boolean }[]> => {
    const read = (transaction: unknown): KernelIntentLeg[] => (readKernelEntry({ transaction })?.intent?.legs ?? []).filter((l) => l.kind === kind);
    const pending = await node.pendingUpTo(account, WAITING);
    if (pending.total > pending.list.length) notes.push(`${pending.total} entries wait on ${account}, and only the first ${pending.list.length} were looked at. If somebody of the account has signed one of the others, let that one finish first.`);
    // Anybody with a key page of their own can put an entry on the list of another's account. Only what the account's own pages have said yes to is its own.
    let signers: Signers | undefined, books: string[] = [];
    const waiting: { txHash: string; until: number; signed: boolean }[] = [];
    for (const t of pending.list) {
      const legs = read({ header: { principal: t.principal }, body: t.body });
      const mine = legs.filter(fits);
      if (!mine.length) continue;
      if (!isStep(t, legs)) {
        if (!signers) { books = await booksOf(node, account); signers = await node.signers(books); }
        if (![...t.voted].some((b) => books.includes(b)) && !signers.pages.some((page) => { const v = votesOn(t, page); return v.count + v.unsure > 0; })) {
          notYours.push({ txHash: t.hash, account });
          continue;
        }
      }
      waiting.push(...mine.map((l) => ({ txHash: t.hash, until: Number(l.notAfter), signed: false })));
    }
    const newest = await node.newest(account, NEWEST);
    const oldest = newest.list[0];
    if (oldest && newest.total > newest.list.length) {
      // Older ones are of no account when the oldest that was read is over or of an earlier epoch.
      const legs = (readKernelEntry({ transaction: oldest.transaction })?.intent?.legs ?? []).filter((l) => l.chainId === chainId && l.kernel === kernel);
      if (!legs.length || legs.some((l) => l.epoch === epoch && Number(l.notAfter) > now)) notes.push(`${account} has ${newest.total} entries, and only the newest ${newest.list.length} were looked at: an older one that can still run would not be seen.`);
    }
    const written = newest.list.flatMap((t) => read(t.transaction).filter(fits).map((l) => ({ txHash: t.hash, until: Number(l.notAfter), signed: true })));
    return [...waiting, ...written];
  };
  const changes = await open(context.controlAccount, KERNEL_KIND_CONTROL);
  const live = (c: { until: number }): boolean => c.until > now;
  const waits: KernelNextWait[] = changes.filter(live).map((c) => ({ why: c.signed ? 'execution' : 'signatures', txHash: c.txHash, account: context.controlAccount, until: c.until }));
  if (step.waitsForUpdate) waits.push({ why: 'update', account: context.controlAccount });
  if (step.state !== 'done' && !p.voidPayments) {
    for (const t of (await open(context.paymentAccount, KERNEL_KIND_EXECUTE)).filter(live)) {
      const ran = t.signed && BigInt(await wordOf(p, 'isUsed(uint8,bytes32)', `${KERNEL_KIND_EXECUTE.toString(16).padStart(64, '0')}${t.txHash}`)) !== 0n;
      if (!ran) waits.push({ why: 'payment', txHash: t.txHash, account: context.paymentAccount, until: t.until });
    }
  }

  const at = (s: number): string => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
  const told = waits.map((w) => (w.why === 'signatures' ? `Not yet: the change ${w.txHash} waits on ${w.account} for signatures. Whoever still has to sign finds it with \`certen pending list\`. Make no second one: only one of them can run. Unsigned, it is over at ${at(w.until!)}.`
    : w.why === 'execution' ? `Not yet: the change ${w.txHash} is signed and has not run on chain ${chainId}. There is nothing to do but to ask again; it runs by ${at(w.until!)} or never.`
      : w.why === 'update' ? `Not yet: this change can be proven only when Accumulate runs its update (KourouPatch2) on partition ${context.partition}, and it does not yet. ${step.state === 'remove' ? 'Until then the older verifiers are the ones that work: do not remove them. ' : ''}Ask again when it is on.`
        : `Not yet: the payment ${w.txHash} from ${w.account} has not run, and this change would void it. Wait until it has run (it can until ${at(w.until!)}), or say that it may be lost.`));
  const late = waits.some((w) => w.why === 'signatures' || w.why === 'execution') || step.state === 'done' ? [] : changes.filter((c) => !live(c))
    .map((c) => `An earlier change, ${c.txHash}, ran out at ${at(c.until)} and changed nothing. It has to be made and signed again.`);
  const strange = [context.controlAccount, context.paymentAccount].flatMap((account) => {
    const them = notYours.filter((x) => x.account === account).map((x) => x.txHash);
    return them.length ? [`${them.slice(0, 5).join(', ')}${them.length > 5 ? ` and ${them.length - 5} more` : ''} on ${account} ${them.length > 1 ? 'are' : 'is'} not yours: nobody of the account has signed ${them.length > 1 ? 'them' : 'it'}, and anybody can put an entry there. Nobody has to sign ${them.length > 1 ? 'them' : 'it'}, and it holds up nothing.`] : [];
  });
  const ready = step.state !== 'done' && waits.length === 0;
  return {
    ...step, ready, waits, notYours, updated, context, say: [...told, ...late, ...strange, ...notes, ...step.say],
    spec: ready ? { principalOrControlUrl: context.controlAccount, legs: [{ chainId: chainId.toString(), kernel, ops: step.ops }] } : null,
  };
}

/** The key books that an account obeys: its own, or, when it names none, those of the nearest account above it that does. */
async function booksOf(node: AccumulateNode, account: string): Promise<string[]> {
  for (let at = account; at.length > 'acc://'.length; at = at.slice(0, at.lastIndexOf('/'))) {
    const own = ((await node.account(at))?.authorities ?? []).filter((x) => x.disabled !== true).map((x) => String(x.url ?? '').toLowerCase()).filter((u) => u !== '');
    if (own.length) return own;
  }
  return [];
}
