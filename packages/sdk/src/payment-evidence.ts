import axios from 'axios';
import { isZkev, verifyMidnightEntry, verifyZkevFile, type ZkevAnswer, type ZkevOptions } from '@certen.io/proof-verify';
import type { CertenClient } from './client.js';
import { CertenError } from './errors.js';
import { checkEvmRpcEndpoint, evmRpcCall, readEvmBlockHeader, readEvmChainId, type EvmRpcOptions } from './evm-rpc.js';
import { apiPath } from './internal.js';
import { fetchSharedProof } from './shared-proof.js';
import { parseShareTarget } from './share-target.js';
import { sha256 } from './sha256.js';
import type { TransactionEvidence } from './types.js';

/**
 * The evidence of a kernel payment, checked here. The gateway only passes files on: each is refused unless it hashes to its name, and each verdict comes
 * from `@certen.io/proof-verify`. What a file says it is about (transaction, chain, leg) is compared with what was asked for: valid evidence of another
 * payment is no evidence of this one.
 */
export interface PaymentEvidenceSource {
  evidence: TransactionEvidence;
  /** A file that the list names, as bytes. */
  file(sha256Hex: string): Promise<Uint8Array>;
  /** The Accumulate transaction, when the caller knows it from another place than the evidence. */
  txHash?: string | null;
  /** How many legs the payment has, when known. */
  legCount?: number | null;
}

export interface VerifyPaymentEvidenceOptions extends Omit<EvmRpcOptions, 'rpc'> {
  /** Your own nodes, one for each EVM chain. A block that a file does not prove final is trusted when your node has it, final, with the same hash. */
  rpc?: readonly string[];
  /** Blocks that you vouch for. */
  trustedBlocks?: ZkevOptions['trustedBlocks'];
  require?: ZkevOptions['require'];
  /** SHA-256 of the attestors' release that you trust for Midnight, from its release notes. The gateway's word for it counts for nothing. */
  midnightRelease?: string;
}

export interface PaymentEvidenceLeg {
  leg_index: number;
  chain_id: number;
  state: 'verified' | 'failed' | 'not_established';
  /** What happened, as far as the evidence shows it. `verified` with `not_executed` proves that the leg did NOT run. */
  outcome: 'executed' | 'not_executed' | null;
  /** The transaction of the target chain in which it ran. */
  target_tx: string | null;
  account: string | null;
  /** That the account's signers approved it is proven too. null: not known. */
  intent_proven: boolean | null;
  /** On Midnight the outcome is the signed word of CERTEN's attestors, not a proof. */
  basis: 'proof' | 'attestors' | null;
  /**
   * How final the evidence proves the blocks it rests on, found here: 1, not at all, the blocks are final on your word or your node's; 2, their data is in a
   * batch in finalized Ethereum state; 3, they are final under the chain's own rules. null: the leg is not established, or it is on Midnight.
   */
  finality_level: 1 | 2 | 3 | null;
  reason: string | null;
  summary: string[];
}
export interface PaymentEvidenceVerdict {
  /** `verified`: every leg of the payment has evidence that holds. It says what happened, which may be that a leg did not run: read `legs[].outcome`. */
  overall: 'verified' | 'partial' | 'failed' | 'no_evidence';
  tx_hash: string | null;
  /** null: nobody said how many legs the payment has, so legs without evidence cannot be named. */
  leg_count: number | null;
  legs: PaymentEvidenceLeg[];
  notes: string[];
}

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bare = (h: unknown): string => String(h ?? '').toLowerCase().replace(/^0x/, '');
const HEX64 = /^[0-9a-f]{64}$/;

function named(sha: string): string {
  const want = String(sha).toLowerCase();
  if (!HEX64.test(want)) throw new CertenError('certen: an evidence file is named by its SHA-256, 64 hex digits', 0, 'INVALID_ARGUMENT');
  return want;
}
function hashed(want: string, bytes: Uint8Array): Uint8Array {
  const got = hexOf(sha256(bytes));
  if (got !== want) throw new CertenError(`certen: the evidence file ${want} that was received hashes to ${got}`, 0, 'EVIDENCE_HASH_MISMATCH');
  return bytes;
}

/** A file of the evidence, refused (`EVIDENCE_HASH_MISMATCH`) unless its bytes hash to its name. */
export async function readEvidenceFile(src: PaymentEvidenceSource, sha256Hex: string): Promise<Uint8Array> {
  const want = named(sha256Hex);
  return hashed(want, await src.file(want));
}

/** The intent id when `target`, an intent id or an Accumulate transaction hash, is a payment of yours from a kernel account; else null. */
export async function kernelPaymentOf(client: CertenClient, target: string): Promise<string | null> {
  const hash = /^(?:0x)?([0-9a-f]{64})$/i.exec(target)?.[1];
  if (!hash && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target)) return null;
  try {
    const intent = hash ? await client.transaction.getByKernelTx(hash.toLowerCase()) : await client.transaction.get(target);
    return intent.execution_mode === 'kernel' ? intent.intent_id : null;
  } catch (err) {
    if (err instanceof CertenError && err.status === 404) return null;
    throw err;
  }
}

/** The evidence of a payment of your own organisation, by its intent id; an empty list while there is none. Needs transaction:read. */
export async function loadPaymentEvidence(client: CertenClient, intentId: string): Promise<PaymentEvidenceSource> {
  const evidence = await client.transaction.evidence(intentId).catch((err: unknown): TransactionEvidence => {
    if (err instanceof CertenError && err.code === 'KERNEL_EVIDENCE_NOT_FOUND') return { intent_id: intentId, legs: [] };
    throw err;
  });
  const intent = await client.transaction.get(intentId);
  return {
    evidence, file: async (sha) => (await client.transaction.evidenceFile(intentId, sha)).data,
    txHash: /([0-9a-f]{64})/i.exec(String(intent.accum_tx_hash ?? ''))?.[1]?.toLowerCase() ?? null, legCount: intent.legs?.length || null,
  };
}

/** The evidence behind a share link. No API key. null when the link is one to a proof bundle. */
export async function fetchSharedEvidence(link: string, options: { baseUrl?: string; timeoutMs?: number } = {}): Promise<PaymentEvidenceSource | null> {
  return sharedEvidenceOf(link, await fetchSharedProof(link, options), options);
}

/** The same for an answer of `fetchSharedProof` that is there already: opening a link counts, and some links open only a few times. */
export function sharedEvidenceOf(link: string, shared: { evidence?: TransactionEvidence }, options: { baseUrl?: string; timeoutMs?: number } = {}): PaymentEvidenceSource | null {
  if (!shared.evidence) return null;
  const { token, baseUrl } = parseShareTarget(link, options.baseUrl);
  return {
    evidence: shared.evidence,
    file: async (sha) => {
      // The address is made here from the link itself: a list that names another host is never followed.
      const want = named(sha);
      const { data } = await axios.get(`${baseUrl.replace(/\/+$/, '')}${apiPath`/v1/proof/shared/${token}/${want}`}`, { responseType: 'arraybuffer', timeout: options.timeoutMs ?? 30_000, maxRedirects: 0 })
        .catch((e: { response?: { status?: number }; message?: string }) => {
          throw new CertenError(`certen: the shared evidence file ${want} could not be read (${e.response?.status ?? e.message ?? 'no answer'})`, e.response?.status ?? 0, 'EVIDENCE_FILE_UNREADABLE');
        });
      return new Uint8Array(data as ArrayBuffer);
    },
  };
}

export interface Node { options: EvmRpcOptions; host: string; finalized: bigint | null }
export async function nodesOf(o: Pick<VerifyPaymentEvidenceOptions, 'rpc' | 'fetch' | 'timeoutMs'>): Promise<Map<string, Node>> {
  const out = new Map<string, Node>();
  for (const rpc of o.rpc ?? []) {
    const options: EvmRpcOptions = { rpc, fetch: o.fetch, timeoutMs: o.timeoutMs };
    const { host } = checkEvmRpcEndpoint(rpc);
    const chain = String(await readEvmChainId(options));
    if (out.has(chain)) throw new CertenError(`certen: two nodes are named for chain ${chain}`, 0, 'CONFLICTING_OPTIONS');
    const last = (await evmRpcCall(options, 'eth_getBlockByNumber', ['finalized', false])) as { number?: string } | null;
    out.set(chain, { options, host, finalized: last && /^0x[0-9a-f]+$/i.test(String(last.number)) ? BigInt(last.number!) : null });
  }
  return out;
}

const leg = (at: { leg_index: number; chain_id: number }, rest: Partial<PaymentEvidenceLeg>): PaymentEvidenceLeg => ({
  leg_index: at.leg_index, chain_id: at.chain_id, state: 'not_established', outcome: null, target_tx: null, account: null, intent_proven: null, basis: null, finality_level: null, reason: null, summary: [], ...rest,
});

/**
 * The verdict on a file, where a block that it does not prove final is asked of your node. `said`: why the node could not vouch for one. `contradiction`: the
 * node has another block in its place.
 */
export async function judgeWithNodes(raw: Uint8Array, options: ZkevOptions, nodeOf: (chain: string) => Node | undefined): Promise<{ v: ZkevAnswer; said: string | null; contradiction: string | null }> {
  const v = await verifyZkevFile(raw, options);
  const chain = v.actionKey?.chainId;
  const node = chain === undefined ? undefined : nodeOf(chain);
  const open = v.verdict === 'refused' ? [] : v.blocks.filter((b) => b.basis === 'none');
  let said: string | null = null;
  if (!node || chain === undefined) return { v, said, contradiction: null };
  const mine: { chainId: string; hash: `0x${string}` }[] = [];
  for (const b of open) {
    if (node.finalized === null || BigInt(b.number) > node.finalized) { said = `your node at ${node.host} does not have block ${b.number} as final yet`; continue; }
    const h = await readEvmBlockHeader(node.options, Number(b.number));
    if (!h?.hash) throw new CertenError(`certen: the node at ${node.host} has no block ${b.number} (it may be pruned or lagging), so nothing could be compared with the evidence.`, 0, 'EVM_RPC_NO_BLOCK', { details: { host: node.host, block: b.number } });
    if (bare(h.hash) !== bare(b.hash)) return { v, said, contradiction: `your node at ${node.host} has another block ${b.number} than the evidence` };
    mine.push({ chainId: chain, hash: b.hash as `0x${string}` });
  }
  return { v: mine.length > 0 ? await verifyZkevFile(raw, { ...options, trustedBlocks: [...(options.trustedBlocks ?? []), ...mine] }) : v, said, contradiction: null };
}

type EvmRef = NonNullable<TransactionEvidence['evm_legs']>[number];
async function evmLeg(l: EvmRef, src: PaymentEvidenceSource, o: VerifyPaymentEvidenceOptions, nodes: Map<string, Node>): Promise<[PaymentEvidenceLeg, string | null]> {
  if (!l.file) return [leg(l, { reason: 'the gateway cannot give the evidence file now: ask again later' }), null];
  const raw = await readEvidenceFile(src, l.file.sha256);
  let doc: unknown = null;
  try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { /* the check below refuses it */ }
  if (!isZkev(doc)) return [leg(l, { state: 'failed', reason: 'the file is no evidence file of a kernel leg' }), null];

  const options: ZkevOptions = { ...(o.trustedBlocks ? { trustedBlocks: o.trustedBlocks } : {}), ...(o.require ? { require: o.require } : {}) };
  const { v, said, contradiction } = await judgeWithNodes(raw, options, (chain) => nodes.get(chain));
  if (contradiction) return [leg(l, { state: 'failed', reason: contradiction }), v.actionKey ? bare(v.actionKey.txHash) : null];

  const k = v.actionKey;
  const tx = k ? bare(k.txHash) : null;
  const about = { account: k?.kernel ?? null, outcome: v.outcome?.status ?? null, target_tx: v.outcome?.transaction ?? null, intent_proven: v.intentProven, basis: 'proof' as const, summary: v.summary };
  const fail = (reason: string): [PaymentEvidenceLeg, string | null] => [leg(l, { ...about, state: 'failed', outcome: null, target_tx: null, reason }), tx];
  if (v.verdict === 'refused') return fail(`${v.reason}: ${v.detail}`);
  if (bare(v.evidenceHash) !== bare(l.core_sha256)) return fail('the file proves something else than the core the list names');
  if (!k || k.chainId !== String(l.chain_id) || k.legIndex !== l.leg_index) return fail(`the file is about leg ${k?.legIndex ?? '?'} on chain ${k?.chainId ?? '?'}, not about this leg`);
  if (v.verdict !== 'verified') return [leg(l, { ...about, outcome: null, target_tx: null, reason: said ?? `${v.reason}: ${v.detail}` }), tx];
  if (v.intentProven !== true) return [leg(l, { ...about, reason: 'the outcome holds, but the evidence does not show that the account\'s signers approved this payment' }), tx];
  return [leg(l, { ...about, state: 'verified', finality_level: v.block.level as 1 | 2 | 3 }), tx];
}

async function midnightLeg(l: TransactionEvidence['legs'][number], src: PaymentEvidenceSource, o: VerifyPaymentEvidenceOptions): Promise<[PaymentEvidenceLeg, string | null]> {
  const get = (sha: string) => readEvidenceFile(src, sha);
  const entry = await get(l.entry.sha256);
  let core: { actionKey?: { txHash?: string; network?: unknown }; outcome?: { txHash?: string; network?: unknown; status?: unknown; settlingTx?: string; kernel?: string } } = {};
  try { core = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry)) as { core?: typeof core }).core ?? {}; } catch { /* the verifier refuses it */ }
  const tx = HEX64.test(bare(core.outcome?.txHash)) ? bare(core.outcome?.txHash) : null;
  if (o.midnightRelease === undefined) {
    return [leg(l, { basis: 'attestors', reason: `name the attestors' release you trust: the gateway checked this leg against ${l.release.sha256}, compare it with the release notes` }), tx];
  }
  const release = await get(l.release.sha256);
  const bundles = await Promise.all(l.bundles.map((b) => get(b.sha256)));
  const pinned = named(bare(o.midnightRelease));
  const v = verifyMidnightEntry(entry, release, { releaseSha256: Uint8Array.from(pinned.match(/../g)!, (h) => parseInt(h, 16)), bundles });
  const outcome = core.outcome;
  const about = { basis: 'attestors' as const, account: outcome?.kernel ?? null, intent_proven: v.authorization.result === 'verified' ? true : v.authorization.result === 'refused' ? false : null };
  for (const [part, x] of [['approval', v.authorization], ['outcome', v.execution]] as const) {
    if (x.result === 'refused') return [leg(l, { ...about, state: 'failed', reason: `${part} ${x.reason}: ${x.detail}` }), tx];
  }
  if (String(outcome?.network) !== String(l.chain_id)) return [leg(l, { ...about, state: 'failed', reason: `the entry is about network ${String(outcome?.network)}, not about this leg` }), tx];
  const ran = outcome?.status === 1 ? 'executed' as const : 'not_executed' as const;   // 1 is settled; the verifier takes only 1 to 4, and 2 to 4 are the ways to expire
  const summary = [`${v.execution.power} attestors signed that it ${ran === 'executed' ? 'ran' : 'did not run, and no longer can'} (${v.execution.threshold} are needed). That is their word, not a proof of the Midnight block.`];
  if (v.authorization.result !== 'verified') return [leg(l, { ...about, summary, reason: `the approval is not shown: ${v.authorization.missing} missing` }), tx];
  return [leg(l, { ...about, summary, state: 'verified', outcome: ran, target_tx: ran === 'executed' ? outcome?.settlingTx ?? null : null }), tx];
}

/** Checks every leg that has evidence. It throws when a node you named cannot answer or a file is not what its name says; a verdict is never made of that. */
export async function verifyPaymentEvidence(src: PaymentEvidenceSource, options: VerifyPaymentEvidenceOptions = {}): Promise<PaymentEvidenceVerdict> {
  const evm = src.evidence.evm_legs ?? [];
  const nodes = await nodesOf(options);
  const idle = [...nodes.keys()].filter((chain) => !evm.some((l) => String(l.chain_id) === chain));
  const done: [PaymentEvidenceLeg, string | null][] = [];
  for (const l of evm) done.push(await evmLeg(l, src, options, nodes));
  for (const l of src.evidence.legs) done.push(await midnightLeg(l, src, options));

  // All legs are of one transaction: the one the caller named, or the one that they all name.
  const known = src.txHash ? bare(src.txHash) : null;
  const tx = known ?? done.find(([, t]) => t)?.[1] ?? null;
  const legs = done.map(([l, t]) => (t !== null && t !== tx ? { ...l, state: 'failed' as const, outcome: null, target_tx: null, finality_level: null, reason: `the evidence is about transaction ${t}, not about ${tx}` } : l))
    .sort((a, b) => a.leg_index - b.leg_index);
  const twice = new Set(legs.map((l) => l.leg_index)).size !== legs.length;
  const notes: string[] = twice ? ['The list names one leg more than once.'] : [];
  if (idle.length > 0) notes.push(`Your node of chain ${idle.join(', ')} was not asked: no leg with evidence is there.`);
  const count = src.legCount ?? null;
  if (count === null) notes.push('Only the legs listed here were checked. Whether the payment has further legs is not shown.');
  else if (legs.length < count) notes.push(`${count - legs.length} of the ${count} legs have no evidence yet.`);
  if (known === null && tx) notes.push(`That this is the payment you mean is yours to compare: Accumulate transaction ${tx}.`);
  if (legs.some((l) => l.outcome === 'not_executed')) notes.push('A leg is proven NOT to have run: no value moved on that chain.');
  for (const l of evm) {
    const mine = legs.find((x) => x.leg_index === l.leg_index)?.finality_level ?? null;
    if (l.finality_level && mine !== null && l.finality_level > mine) notes.push(`The gateway says finality level ${l.finality_level} for leg ${l.leg_index}; its file proves level ${mine} here. Only what was proven here counts.`);
  }
  const whole = legs.every((l) => l.state === 'verified') && !twice && (count === null || legs.length === count);
  return {
    overall: legs.length === 0 ? 'no_evidence' : legs.some((l) => l.state === 'failed') ? 'failed' : whole ? 'verified' : 'partial',
    tx_hash: tx, leg_count: count, legs, notes,
  };
}
