/**
 * What a change of the verifiers of a kernel account rests on, read from the caller's own two nodes: which data accounts the kernel obeys, the partition of
 * Accumulate that both are on, the verifiers it has; and, for the way to the next pair of adapters, what is under way already.
 */
import type { KernelEvmReader } from './build.js';
import { accumulateNode, type AccumulateNode } from './node.js';
import { nextAdapterStep, refuseTwoPartitions, type NextAdapterParams, type NextAdapterStep } from './partition.js';
import type { KernelReleaseList } from './review.js';
import { readKernelVerifiers } from './rpc.js';
import { readKernelEntry } from './signing.js';
import { KERNEL_ERROR_CODES, KERNEL_KIND_CONTROL, KERNEL_KIND_EXECUTE, address20, checkKernelUrl, kernelAccountId, kernelFail, kernelKeccak, type Hex } from './wire.js';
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

/**
 * Read what a change of verifiers has to be judged by. The kernel says itself which two data accounts it obeys, by their hashes: another control account, or a payment
 * account that is not the one named, is refused with `KERNEL_ACCOUNT_DIFFERS`. Two accounts on two partitions are `KERNEL_TWO_PARTITIONS`. Nothing is signed or sent.
 */
export async function kernelContext(p: KernelContextParams): Promise<KernelContext> {
  const control = checkKernelUrl(p.control);
  const account = checkKernelUrl(p.account ?? `${/^acc:\/\/[^/]+/i.exec(control)![0]}/kernel`);
  const verifiers = await readKernelVerifiers(p.evm, p.chainId, p.kernel);
  const where = `the kernel ${p.kernel} on chain ${p.chainId}`;
  if (await wordOf(p, 'controlHash()') !== kernelAccountId(control)) {
    kernelFail(KERNEL_ACCOUNT_DIFFERS, `${where} does not take changes of its verifiers from ${control}: an entry there would do nothing. Name the control account that it was made with.`, { role: 'control', account: control });
  }
  if (await wordOf(p, 'principalHash()') !== kernelAccountId(account)) {
    kernelFail(KERNEL_ACCOUNT_DIFFERS, `${where} does not take payments from ${account}${p.account ? '' : ', which is only the usual name'}. Name the payment account that it was made with: whether both accounts are on one partition cannot be told without it.`, { role: 'payments', account });
  }
  return {
    currentVerifiers: { [`${BigInt(p.chainId)}:${p.kernel.toLowerCase()}`]: verifiers },
    ...await readKernelPartitions({ control, account }, { rpc: p.accumulateRpc, ...(p.fetch ? { fetch: p.fetch } : {}) }),
    controlAccount: control, paymentAccount: account,
  };
}

// ── from one pair of adapters to the next ──────────────────────────────────────────────────────────────────────

/** The newest entries of each of the two accounts that are looked at. */
const NEWEST = 100;

/** Something that has to end first. */
export interface KernelNextWait {
  /** `signatures`: a change of verifiers waits for signatures on Accumulate. `execution`: it is signed and has not run on the chain. `payment`: a payment that the change would void. */
  why: 'signatures' | 'execution' | 'payment';
  txHash: string;
  account: string;
  /** Unix seconds: after this it cannot run any more. */
  until: number;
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
  const step = nextAdapterStep({
    chainId, kernel, current: Object.values(context.currentVerifiers)[0]!, release: p.release, partition: context.partition,
    ...(p.anchor ? { anchor: p.anchor } : {}), ...(p.paymentsAdapter ? { paymentsAdapter: p.paymentsAdapter } : {}), ...(p.controlAdapter ? { controlAdapter: p.controlAdapter } : {}),
  });

  const node = accumulateNode(p.accumulateRpc, p.fetch ? { fetch: p.fetch } : {});
  /** The entries of an account that this kernel could still take: written for the epoch it is in. Every change of verifiers begins another epoch. */
  const open = async (account: string, kind: number): Promise<{ txHash: string; until: number; signed: boolean }[]> => {
    const waiting = (await node.pending(account)).map((t) => ({ hash: t.hash, transaction: { header: { principal: t.principal }, body: t.body }, signed: false }));
    const written = (await node.newest(account, NEWEST)).map((t) => ({ ...t, signed: true }));
    return [...waiting, ...written].flatMap((t) => {
      const legs = readKernelEntry({ transaction: t.transaction })?.intent?.legs ?? [];
      return legs.filter((l) => l.chainId === chainId && l.kernel === kernel && l.kind === kind && l.epoch === epoch).map((l) => ({ txHash: t.hash, until: Number(l.notAfter), signed: t.signed }));
    });
  };
  const changes = await open(context.controlAccount, KERNEL_KIND_CONTROL);
  const waits: KernelNextWait[] = changes.filter((c) => c.until > now).map((c) => ({ why: c.signed ? 'execution' : 'signatures', txHash: c.txHash, account: context.controlAccount, until: c.until }));
  if (step.state !== 'done' && !p.voidPayments) {
    for (const t of (await open(context.paymentAccount, KERNEL_KIND_EXECUTE)).filter((x) => x.until > now)) {
      const ran = t.signed && BigInt(await wordOf(p, 'isUsed(uint8,bytes32)', `${KERNEL_KIND_EXECUTE.toString(16).padStart(64, '0')}${t.txHash}`)) !== 0n;
      if (!ran) waits.push({ why: 'payment', txHash: t.txHash, account: context.paymentAccount, until: t.until });
    }
  }

  const at = (s: number): string => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
  const told = waits.map((w) => (w.why === 'signatures' ? `Not yet: the change ${w.txHash} waits on ${w.account} for signatures. Whoever still has to sign finds it with \`certen pending list\`. Make no second one: only one of them can run. Unsigned, it is over at ${at(w.until)}.`
    : w.why === 'execution' ? `Not yet: the change ${w.txHash} is signed and has not run on chain ${chainId}. There is nothing to do but to ask again; it runs by ${at(w.until)} or never.`
      : `Not yet: the payment ${w.txHash} from ${w.account} has not run, and this change would void it. Wait until it has run (it can until ${at(w.until)}), or say that it may be lost.`));
  const late = waits.some((w) => w.why !== 'payment') || step.state === 'done' ? [] : changes.filter((c) => c.until <= now)
    .map((c) => `An earlier change, ${c.txHash}, ran out at ${at(c.until)} and changed nothing. It has to be made and signed again.`);
  const ready = step.state !== 'done' && waits.length === 0;
  return {
    ...step, ready, waits, context, say: [...told, ...late, ...step.say],
    spec: ready ? { principalOrControlUrl: context.controlAccount, legs: [{ chainId: chainId.toString(), kernel, ops: step.ops }] } : null,
  };
}
