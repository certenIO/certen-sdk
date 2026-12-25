import axios from 'axios';
import { ENTRY_DIFFERS, isZkev, OUTCOME_CORRECTED, slotLines, slotsNotShown, standingMissing, standingOf, verifyMidnightEntry, verifyZkevFile, withoutApproval, withoutSlots, type AccountRead, type Approvers, type ExpectedSlot, type SlotAnswer, type Standing, type ZkevAnswer, type ZkevOptions } from '@certen.io/proof-verify';
import type { CertenClient } from './client.js';
import { MAX_EVIDENCE_FILE } from './defaults.js';
import { CertenError } from './errors.js';
import { checkEvmRpcEndpoint, evmRpcCall, readEvmBlockHeader, readEvmChainId, type EvmRpcOptions } from './evm-rpc.js';
import { apiPath } from './internal.js';
import { hex0x, readKernelIndex } from './kernel/wire.js';
import { readResultsAccount, type ResultsAccountOptions } from './results-account.js';
import { fetchSharedProof } from './shared-proof.js';
import { parseShareTarget } from './share-target.js';
import { sha256 } from './sha256.js';
import { describeStatedCorrection, statedCorrectionsOf, type StatedCorrection } from './stated-correction.js';
import type { ProofShare, TransactionEvidence, TransactionResponse } from './types.js';

/**
 * The evidence of a kernel payment, checked here. The gateway only passes files on: each is refused unless it hashes to its name, and each verdict comes
 * from `@certen.io/proof-verify`. What a file says it is about (transaction, chain, leg) is compared with what was asked for: valid evidence of another
 * payment is no evidence of this one.
 */
export interface PaymentEvidenceSource {
  evidence: TransactionEvidence;
  /** A file that the list names, as bytes. */
  file(sha256Hex: string): Promise<Uint8Array>;
  /** The Accumulate transaction the CALLER asks about: evidence of any other one is refused, whoever says that they belong together. */
  txHash?: string | null;
  /** The transaction and the number of legs that the gateway states. They are compared with what the evidence proves, and never stand in for it. */
  statedTxHash?: string | null;
  statedLegCount?: number | null;
  /** The legs whose outcome the gateway says was corrected. Its word proves nothing, and it is never passed over either. */
  statedCorrections?: StatedCorrection[];
  /** It came from a share link, which says nothing of corrections. */
  shared?: boolean;
}


/** A storage slot and what it has to hold, by your own record, after the block in which the leg on its chain ran. Without chainId every leg on an EVM chain is asked. */
export interface ExpectedPaymentSlot extends ExpectedSlot { chainId?: string | number }

export interface VerifyPaymentEvidenceOptions extends Omit<EvmRpcOptions, 'rpc'>, ResultsAccountOptions {
  /** Your own nodes, one for each EVM chain. A block that a file does not prove final is trusted when your node has it, final, with the same hash. */
  rpc?: readonly string[];
  /** Blocks that you vouch for. */
  trustedBlocks?: ZkevOptions['trustedBlocks'];
  require?: ZkevOptions['require'];
  /** Another release list than the one in the verifier. */
  releaseList?: unknown;
  /** Storage slots with the values that you expect. The answers stand in `legs[].expected_state` and change no verdict: read them, or use `slotsMet` on each. */
  expectedState?: readonly ExpectedPaymentSlot[];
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
  /** Who approved it: the keys, on which page of which authority, and through which delegates. null: the evidence does not show it, or the leg is not `verified`. */
  approvers: Approvers | null;
  /** On Midnight the outcome is the signed word of CERTEN's attestors, not a proof. */
  basis: 'proof' | 'attestors' | null;
  /**
   * How final the evidence proves the blocks it rests on, found here: 1, not at all, the blocks are final on your word or your node's; 2, their data is in a
   * batch in finalized Ethereum state; 3, they are final under the chain's own rules. null: the leg is not established, or it is on Midnight.
   */
  finality_level: 1 | 2 | 3 | null;
  reason: string | null;
  /**
   * Whether the outcome that this evidence shows still holds, by CERTEN's results account (`resultsAccount`): when a chain replaces a block, or a person rules, it is
   * corrected there. `not_known` is not "not corrected". A leg whose outcome was corrected is `failed`, with the reason `outcome_corrected`. null: the evidence shows
   * no outcome, or the leg is on Midnight, where entries are not corrected.
   */
  standing: Standing | null;
  /** What the gateway says of a correction of this leg; null: nothing. Evidence of another outcome than the one that it says holds now is not `verified`. */
  gateway_correction: StatedCorrection | null;
  /** Only there when you gave `expectedState`: one answer for each slot that was asked of this leg. `not_shown` is not "wrong"; a leg that is not `verified` shows none. */
  expected_state?: SlotAnswer[];
  summary: string[];
}
export interface PaymentEvidenceVerdict {
  /** `verified`: every leg of the payment, by the number that the evidence proves, has evidence that holds. It says what happened, which may be that a leg did not run: read `legs[].outcome`. */
  overall: 'verified' | 'partial' | 'failed' | 'no_evidence';
  /** The transaction asked about, or the one that the evidence is about. null: no evidence names one. */
  tx_hash: string | null;
  /** The number of legs that the evidence proves. null: none does, and then the payment is never `verified`. */
  leg_count: number | null;
  legs: PaymentEvidenceLeg[];
  notes: string[];
}

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bare = (h: unknown): string => String(h ?? '').toLowerCase().replace(/^0x/, '');
const HEX64 = /^[0-9a-f]{64}$/;

/** The hash in an Accumulate transaction as people have it: 64 hex digits in either case, with 0x or not, or the URL `acc://<hash>@<account>`. */
export function transactionHashOf(text: string): string | null {
  const m = /^(?:0x)?([0-9a-f]{64})$/i.exec(text.trim()) ?? /^acc:\/\/([0-9a-f]{64})(?:@\S*)?$/i.exec(text.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** The gateway's list of the files, held to its shape: a list that is none is refused by name (`EVIDENCE_LIST_UNREADABLE`). */
export function readEvidenceList(list: unknown): TransactionEvidence {
  const unreadable = (what: string): never => { throw new CertenError(`certen: the gateway's list of the evidence files cannot be read: ${what}. Nothing was checked.`, 0, 'EVIDENCE_LIST_UNREADABLE'); };
  const l = list as Partial<TransactionEvidence> | null;
  if (l === null || typeof l !== 'object' || !(Array.isArray(l.legs) || Array.isArray(l.evm_legs))) return unreadable('it has no legs');
  const file = (f: unknown): boolean => HEX64.test(String((f as { sha256?: unknown } | null)?.sha256));
  const at = (x: { leg_index?: unknown; chain_id?: unknown } | null): boolean => Number.isSafeInteger(x?.leg_index) && Number(x!.leg_index) >= 0 && Number.isSafeInteger(x!.chain_id);
  const [legs, evm] = [l.legs ?? [], l.evm_legs ?? []];
  if (!Array.isArray(legs) || !legs.every((x) => at(x) && file(x.entry) && file(x.release) && Array.isArray(x.bundles) && x.bundles.every(file))) return unreadable('a leg on Midnight does not name its files');
  if (!Array.isArray(evm) || !evm.every((x) => at(x) && HEX64.test(String(x.core_sha256)) && (x.file === null || file(x.file)))) return unreadable('a leg on an EVM chain does not name its file');
  return { ...(l as TransactionEvidence), legs };
}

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

/** The intent that `target`, an intent id or the Accumulate transaction hash of a kernel payment, names; null when the gateway has none. Hand it on: one look is enough. */
export async function intentOf(client: CertenClient, target: string): Promise<TransactionResponse | null> {
  const hash = transactionHashOf(target);
  if (!hash && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target)) return null;
  try {
    return hash ? await client.transaction.getByKernelTx(hash) : await client.transaction.get(target);
  } catch (err) {
    if (err instanceof CertenError && err.status === 404) return null;
    throw err;
  }
}

/** The intent id when `target`, an intent id or an Accumulate transaction hash, is a payment of yours from a kernel account; else null. */
export async function kernelPaymentOf(client: CertenClient, target: string): Promise<string | null> {
  const intent = await intentOf(client, target);
  return intent?.execution_mode === 'kernel' ? intent.intent_id : null;
}

/**
 * A link for someone without a CERTEN account: to a proof, by its proof id, or to the evidence of a payment from a kernel account, by its intent id. A proof
 * needs proof:read. The evidence of a payment needs transaction:read or transaction:write too, as reading it does: without them the id cannot even be told
 * from a proof id, so it is tried as one, and the refusal says what the key lacks.
 */
export async function shareEvidenceOrProof(client: CertenClient, id: string, params: { label?: string; expiresInHours?: number; maxViews?: number } = {}): Promise<ProofShare & { url?: string }> {
  let blind = false;
  const payment = await kernelPaymentOf(client, id).catch((err: unknown) => {
    if (!(err instanceof CertenError) || err.status !== 403) throw err;
    blind = true;
    return null;
  });
  if (payment) {
    const made = await client.transaction.shareEvidence(payment, params);
    return { ...made.share, url: made.url };
  }
  return client.proof.share(id, params).catch((err: unknown) => {
    if (!blind || !(err instanceof CertenError) || !(err.status === 404 || err.status >= 500)) throw err;
    const lacks = 'This API key may not read transactions. If the id is that of a payment from a kernel account, the link needs a key with proof:read and transaction:read (or transaction:write).';
    if (err.status === 404) throw new CertenError(`certen: no proof has the id ${id}. ${lacks}`, 403, 'EVIDENCE_SHARE_SCOPE_MISSING', { ...(err.requestId ? { requestId: err.requestId } : {}) });
    throw new CertenError(`${err.message} ${lacks}`, err.status, err.code, { ...(err.requestId ? { requestId: err.requestId } : {}), details: err.details, body: err.body });
  });
}

/**
 * The evidence of a payment of your own organisation, by its intent id; an empty list while there is none. Needs transaction:read. `asked`: what the caller
 * named, as it was given. When that is a transaction hash, evidence about any other one is refused, whichever payment the gateway maps it to. `known`: the
 * intent, when the caller has just read it (`intentOf`); it is then not read a second time.
 */
export async function loadPaymentEvidence(client: CertenClient, intentId: string, asked?: string, known?: TransactionResponse): Promise<PaymentEvidenceSource> {
  const evidence = await client.transaction.evidence(intentId).catch((err: unknown): TransactionEvidence => {
    if (err instanceof CertenError && err.code === 'KERNEL_EVIDENCE_NOT_FOUND') return { intent_id: intentId, legs: [] };
    throw err;
  });
  const intent = known ?? await client.transaction.get(intentId);
  return {
    evidence: readEvidenceList(evidence), file: async (sha) => (await client.transaction.evidenceFile(intentId, sha)).data,
    txHash: asked === undefined ? null : transactionHashOf(asked),
    statedTxHash: /([0-9a-f]{64})/i.exec(String(intent.accum_tx_hash ?? ''))?.[1]?.toLowerCase() ?? null, statedLegCount: intent.legs?.length || null, statedCorrections: statedCorrectionsOf(intent),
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
    shared: true,
    evidence: readEvidenceList(shared.evidence),
    file: async (sha) => {
      // The address is made here from the link itself: a list that names another host is never followed.
      const want = named(sha);
      const { data } = await axios.get(`${baseUrl.replace(/\/+$/, '')}${apiPath`/v1/proof/shared/${token}/${want}`}`, { responseType: 'arraybuffer', timeout: options.timeoutMs ?? 30_000, maxRedirects: 0, maxContentLength: MAX_EVIDENCE_FILE })
        .catch((e: { response?: { status?: number }; message?: string }) => {
          if (/maxContentLength/.test(String(e.message))) throw new CertenError(`certen: the shared evidence file ${want} is larger than any evidence file (${MAX_EVIDENCE_FILE} bytes), and was not read`, 0, 'EVIDENCE_FILE_TOO_LARGE');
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

/** Who approved, and what a storage slot holds, is said of a verified leg only, in its field and in its lines. */
export const onlyIfVerified = (l: PaymentEvidenceLeg): PaymentEvidenceLeg => {
  if (l.state === 'verified') return l;
  const slots = l.expected_state && slotsNotShown(l.expected_state);
  return { ...l, approvers: null, ...(slots ? { expected_state: slots } : {}), summary: [...withoutSlots(withoutApproval(l.summary)), ...slotLines(slots ?? [])] };
};

/** What the caller expects, held to its form: a mistake of his is refused by name, and never passes for a slot that is not shown. */
function expectedOf(asked: VerifyPaymentEvidenceOptions['expectedState']): ExpectedPaymentSlot[] {
  const wrong = (what: string): never => { throw new CertenError(`certen: expectedState takes { account, slot, value, chainId? }: ${what}`, 0, 'INVALID_ARGUMENT'); };
  if (asked === undefined) return [];
  if (!Array.isArray(asked)) return wrong('it is no list');
  for (const x of asked as readonly (Partial<ExpectedPaymentSlot> | null)[]) {
    for (const [name, size] of [['account', 20], ['slot', 32], ['value', 32]] as const) {
      if (!new RegExp(`^0x[0-9a-fA-F]{${2 * size}}$`).test(String(x?.[name]))) wrong(`${name} needs 0x and ${2 * size} hex digits`);
    }
    if (x!.chainId !== undefined && !/^[1-9][0-9]*$/.test(String(x!.chainId))) wrong('chainId is a decimal number');
  }
  return [...asked];
}
const askedOf = (l: { chain_id: number }, asked: readonly ExpectedPaymentSlot[]): ExpectedPaymentSlot[] => asked.filter((x) => x.chainId === undefined || String(x.chainId) === String(l.chain_id));
const leg = (at: { leg_index: number; chain_id: number }, rest: Partial<PaymentEvidenceLeg>): PaymentEvidenceLeg => onlyIfVerified({
  leg_index: at.leg_index, chain_id: at.chain_id, state: 'not_established', outcome: null, target_tx: null, account: null, intent_proven: null, approvers: null, basis: null, finality_level: null, reason: null, standing: null, gateway_correction: null, summary: [], ...rest,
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

/** What a file is about: true of it once the verifier has hashed its transaction, whatever else is missing (then the verifier gives no action key). */
export interface FileSubject { tx: string; leg_index: number; chain: string; legs: number }
export function subjectOfFile(v: ZkevAnswer, raw: Uint8Array): FileSubject | null {
  const said = /^leg (\d+) of (\d+)$/.exec(v.checks.find((c) => c.id === 'intent' && c.verdict === 'ok')?.detail ?? '');
  if (!said) return null;
  const doc = JSON.parse(new TextDecoder().decode(raw)) as { core?: { leg: { txHash: string; chainId: string } }; leg?: { txHash: string; chainId: string } };
  const ref = (doc.core ?? doc).leg!;
  return { tx: bare(ref.txHash), leg_index: Number(said[1]), chain: ref.chainId, legs: Number(said[2]) };
}

/** legs: how many the transaction has, as this evidence proves it. */
interface Judged { leg: PaymentEvidenceLeg; tx: string | null; legs: number | null }

type EvmRef = NonNullable<TransactionEvidence['evm_legs']>[number];
async function evmLeg(l: EvmRef, src: PaymentEvidenceSource, o: VerifyPaymentEvidenceOptions, nodes: Map<string, Node>, read: AccountRead | undefined): Promise<Judged> {
  const mine = askedOf(l, o.expectedState ?? []).map(({ account, slot, value }) => ({ account, slot, value }));
  // A leg whose file shows nothing still answers for each slot that was asked of it.
  const none = o.expectedState === undefined ? {} : { expected_state: mine.map((x): SlotAnswer => ({ ...x, result: 'not_shown', why: 'not_verified' })) };
  if (!l.file) return { leg: leg(l, { ...none, reason: 'the gateway cannot give the evidence file now: ask again later' }), tx: null, legs: null };
  const raw = await readEvidenceFile(src, l.file.sha256);
  let doc: unknown = null;
  try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { /* the check below refuses it */ }
  if (!isZkev(doc)) return { leg: leg(l, { ...none, state: 'failed', reason: 'the file is no evidence file of a kernel leg' }), tx: null, legs: null };

  const options: ZkevOptions = { ...(o.trustedBlocks ? { trustedBlocks: o.trustedBlocks } : {}), ...(o.require ? { require: o.require } : {}), ...(o.releaseList !== undefined ? { releaseList: o.releaseList } : {}), ...(mine.length > 0 ? { expectedState: mine } : {}) };
  const { v, said, contradiction } = await judgeWithNodes(raw, options, (chain) => nodes.get(chain));
  const is = subjectOfFile(v, raw);
  const known = { tx: is?.tx ?? null, legs: is?.legs ?? null };
  const standing = v.verdict === 'refused' ? null : standingOf(v, read);
  const about = {
    account: v.actionKey?.kernel ?? null, outcome: v.outcome?.status ?? null, target_tx: v.outcome?.transaction ?? null, intent_proven: v.intentProven, basis: 'proof' as const, standing, ...(o.expectedState === undefined ? {} : { expected_state: v.expectedState }),
    summary: standing?.state === 'corrected' ? [] : [...v.summary, ...(standing ? [standing.text] : [])],
  };
  const fail = (reason: string): Judged => ({ leg: leg(l, { ...about, state: 'failed', outcome: null, target_tx: null, reason }), ...known });
  const open = (reason: string): Judged => ({ leg: leg(l, { ...about, outcome: null, target_tx: null, reason }), ...known });
  if (contradiction) return fail(contradiction);
  if (v.verdict === 'refused') return fail(`${v.reason}: ${v.detail}`);
  if (v.evidenceHash !== null && bare(v.evidenceHash) !== bare(l.core_sha256)) return fail('the file proves something else than the core the list names');
  if (is && (is.chain !== String(l.chain_id) || is.leg_index !== l.leg_index)) return fail(`the file is about leg ${is.leg_index} on chain ${is.chain}, not about this leg`);
  if (standing?.state === 'corrected') return fail(`${OUTCOME_CORRECTED}: ${standing.text}`);
  if (standing?.state === 'differs') return open(`${ENTRY_DIFFERS}: ${standing.text}`);
  const correction = src.statedCorrections?.find((c) => c.leg_index === l.leg_index && c.chain_id === l.chain_id);
  if (correction && v.outcome && !(correction.now.outcome === v.outcome.status && bare(correction.now.block_hash) === bare(v.outcome.block.hash) && bare(correction.now.execute_tx) === bare(v.outcome.transaction))) {
    return open(`gateway_says_corrected: ${describeStatedCorrection(correction)} This evidence shows another outcome than that one.`);
  }
  if (v.verdict !== 'verified') return open(said ?? `${v.reason}: ${v.detail}`);
  if (!is) return open('the file does not show which payment and leg it is about');
  if (v.intentProven !== true) return open('the outcome holds, but the evidence does not show that the account\'s signers approved this payment');
  const missing = standingMissing(standing, read);
  if (standing && missing) return open(`${missing}: ${standing.text}`);
  return { leg: leg(l, { ...about, state: 'verified', approvers: v.approvers === 'not_shown' ? null : v.approvers, finality_level: v.block.level as 1 | 2 | 3 }), ...known };
}

interface MidnightCore {
  outcome?: { txHash?: string; network?: unknown; status?: unknown; settlingTx?: string; kernel?: string; kind?: unknown };
  authorization?: { evidence?: { items?: unknown[] } };
}
/** The leg of an entry, and how many there are: its place in the index of the transaction. A kernel is there once (INTENT_WIRE), under its last 20 bytes. */
function midnightSubject(core: MidnightCore): { leg_index: number; legs: number } | null {
  const o = core.outcome;
  const index = core.authorization?.evidence?.items?.[0];
  if (typeof index !== 'string' || !/^0x([0-9a-f]{2})+$/i.test(index)) return null;
  const r = readKernelIndex(index);
  if (!r.ok) return null;
  const at = r.legs.findIndex((x) => String(x.chainId) === String(o?.network) && bare(x.kernel) === bare(o?.kernel).slice(-40) && Number(x.kind) === Number(o?.kind));
  return at < 0 ? null : { leg_index: at, legs: r.legs.length };
}

async function midnightLeg(l: TransactionEvidence['legs'][number], src: PaymentEvidenceSource, o: VerifyPaymentEvidenceOptions, used: Set<string>): Promise<Judged> {
  const get = (sha: string) => readEvidenceFile(src, sha);
  const entry = await get(l.entry.sha256);
  let core: MidnightCore = {};
  try { core = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry)) as { core?: MidnightCore }).core ?? {}; } catch { /* the verifier refuses it */ }
  const outcome = core.outcome;
  const tx = HEX64.test(bare(outcome?.txHash)) ? bare(outcome?.txHash) : null;
  const say = (rest: Partial<PaymentEvidenceLeg>, legs: number | null = null): Judged => ({ leg: leg(l, { basis: 'attestors', ...rest }), tx, legs });
  if (o.midnightRelease === undefined) {
    return say({ reason: `name the attestors' release you trust: the gateway checked this leg against ${l.release.sha256}, compare it with the release notes` });
  }
  const release = await get(l.release.sha256);
  const bundles = await Promise.all(l.bundles.map((b) => get(b.sha256)));
  const pinned = named(bare(o.midnightRelease));
  const v = verifyMidnightEntry(entry, release, { releaseSha256: Uint8Array.from(pinned.match(/../g)!, (h) => parseInt(h, 16)), bundles });
  const about = { account: outcome?.kernel ?? null, intent_proven: v.authorization.result === 'verified' ? true : v.authorization.result === 'refused' ? false : null };
  for (const [part, x] of [['approval', v.authorization], ['outcome', v.execution]] as const) {
    if (x.result === 'refused') return say({ ...about, state: 'failed', reason: `${part} ${x.reason}: ${x.detail}` });
  }
  if (String(outcome?.network) !== String(l.chain_id)) return say({ ...about, state: 'failed', reason: `the entry is about network ${String(outcome?.network)}, not about this leg` });
  const is = midnightSubject(core);
  if (is?.leg_index !== l.leg_index) return say({ ...about, state: 'failed', reason: `the entry is about leg ${is?.leg_index ?? '?'}, not about this leg` });
  const key = `${tx} ${is.leg_index}`;
  if (used.has(key)) return say({ ...about, state: 'failed', reason: `an entry for leg ${is.leg_index} was counted already, and a leg counts once` });
  used.add(key);
  const ran = outcome?.status === 1 ? 'executed' as const : 'not_executed' as const;   // 1 is settled; the verifier takes only 1 to 4, and 2 to 4 are the ways to expire
  const summary = [`${v.execution.power} attestors signed that it ${ran === 'executed' ? 'ran' : 'did not run, and no longer can'} (${v.execution.threshold} are needed). That is their word, not a proof of the Midnight block.`,
    ...(o.resultsAccount === undefined ? [] : ['The results account that you named was not asked about this leg: the entries of legs on Midnight are not corrected there.'])];
  // Until the approval is proven the items, and with them the number of legs, are only what the entry says.
  if (v.authorization.result !== 'verified') return say({ ...about, summary, reason: `the approval is not shown: ${v.authorization.missing} missing` });
  return say({ ...about, summary, state: 'verified', outcome: ran, target_tx: ran === 'executed' ? outcome?.settlingTx ?? null : null }, is.legs);
}

const listed = (n: readonly number[]): string => (n.length === 1 ? `Leg ${n[0]}` : `Legs ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

/** Whether two answers name the same approvers, whatever the order of their fields. */
const sameNames = (a: unknown, b: unknown): boolean => {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b;
  const [x, y] = [a, b] as [Record<string, unknown>, Record<string, unknown>];
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((k) => k in y && sameNames(x[k], y[k]));
};

/** Checks every leg that has evidence. It throws when a node you named cannot answer or a file is not what its name says; a verdict is never made of that. */
export async function verifyPaymentEvidence(src: PaymentEvidenceSource, options: VerifyPaymentEvidenceOptions = {}): Promise<PaymentEvidenceVerdict> {
  const evidence = readEvidenceList(src.evidence);
  const hashOf = (text: string | null | undefined, whose: string): string | null => {
    if (text === null || text === undefined) return null;
    return transactionHashOf(text) ?? (() => { throw new CertenError(`certen: ${whose} is no Accumulate transaction hash (64 hex digits)`, 0, 'INVALID_ARGUMENT'); })();
  };
  const asked = hashOf(src.txHash, 'the transaction asked about');
  const stated = hashOf(src.statedTxHash, 'the transaction that the gateway states');
  const evm = evidence.evm_legs ?? [];
  const expected = expectedOf(options.expectedState);
  const nodes = await nodesOf(options);
  const read = options.resultsAccount === undefined || evm.length === 0 ? undefined : await readResultsAccount({ ...options, resultsAccount: options.resultsAccount });
  const idle = [...nodes.keys()].filter((chain) => !evm.some((l) => String(l.chain_id) === chain));
  const done: Judged[] = [];
  for (const l of evm) done.push(await evmLeg(l, src, options, nodes, read));
  const used = new Set<string>();
  for (const l of evidence.legs) done.push(await midnightLeg(l, src, options, used));

  // All legs are of one transaction: the one the caller asked about, else the one the gateway states, else the one that they all name.
  const named = done.find((d) => d.tx)?.tx ?? null;
  const tx = asked ?? stated ?? named;
  const legs = done.map(({ leg: l, tx: t }) => (t !== null && t !== tx ? onlyIfVerified({ ...l, state: 'failed' as const, outcome: null, target_tx: null, finality_level: null, reason: `the evidence is about transaction ${t}, not about ${tx}` }) : l))
    .sort((a, b) => a.leg_index - b.leg_index);
  // How many legs there are is what the transaction itself says, never what the gateway says.
  const count = done.find((d) => d.legs !== null && d.tx === tx)?.legs ?? null;
  const says = src.statedLegCount ?? null;
  const missing = Array.from({ length: count ?? 0 }, (_, i) => i).filter((i) => !legs.some((l) => l.leg_index === i));
  const twice = new Set(legs.map((l) => l.leg_index)).size !== legs.length;
  const notes: string[] = twice ? ['The list names one leg more than once.'] : [];
  if (idle.length > 0) notes.push(`Your node of chain ${idle.join(', ')} was not asked: no leg with evidence is there.`);
  for (const x of expected) {
    if (!evm.some((l) => askedOf(l, [x]).length > 0)) notes.push(`Not shown: what storage slot ${x.slot} of ${x.account} holds: no leg${x.chainId === undefined ? ' on an EVM chain' : ` on chain ${x.chainId}`} has evidence here.`);
  }
  if (count === null) notes.push(`Only the legs listed here were checked. Whether the payment has further legs is not shown${says === null ? '' : `; the gateway says it has ${says}`}.`);
  if (missing.length > 0) notes.push(`${listed(missing)} of the ${count} legs ${missing.length === 1 ? 'has' : 'have'} no evidence here: there is none yet, or this gateway does not list it.`);
  for (const c of src.statedCorrections ?? []) {
    const at = legs.find((l) => l.leg_index === c.leg_index && l.chain_id === c.chain_id);
    if (at) at.gateway_correction = c;
    notes.push(`${describeStatedCorrection(c)}${at?.state === 'verified' ? ' The evidence here proves the one that it says holds now.' : ''}${at?.standing?.state === 'not_known' ? ' That is the gateway\'s word: CERTEN\'s results account says it, and you can name it for this check.' : ''}`);
  }
  if (src.shared && options.resultsAccount === undefined && evm.length > 0) notes.push('A share link does not say whether an outcome was corrected later. CERTEN\'s results account says it: name it for this check, or ask whoever sent the link.');
  if (options.resultsAccount !== undefined && evidence.legs.length > 0) notes.push(`The results account that you named was not ${evm.length === 0 ? 'read at all: this payment has no evidence on an EVM chain' : 'asked about the legs on Midnight'}. The entries of legs on Midnight are not corrected there.`);
  if (count !== null && says !== null && says !== count) notes.push(`The gateway says that the payment has ${says} leg${says === 1 ? '' : 's'}; its transaction has ${count}. Only the transaction counts.`);
  if (asked === null && named !== null) notes.push(`What was checked is Accumulate transaction ${named}, the one that the evidence is about. That this is the payment you mean is yours to compare.`);
  else if (asked === null && stated !== null) notes.push(`The gateway says that this is Accumulate transaction ${stated}. No evidence here shows it.`);
  if (legs.some((l) => l.outcome === 'not_executed')) notes.push('A leg is proven NOT to have run: no value moved on that chain.');
  for (const l of evm) {
    const mine = legs.find((x) => x.leg_index === l.leg_index)?.finality_level ?? null;
    if (l.finality_level && mine !== null && l.finality_level > mine) notes.push(`The gateway says finality level ${l.finality_level} for leg ${l.leg_index}; its file proves level ${mine} here. Only what was proven here counts.`);
    const at = legs.find((x) => x.leg_index === l.leg_index);
    if (l.approvers?.state === 'checked' && at?.state === 'verified' && !sameNames(at.approvers?.authorities, l.approvers.authorities))
      notes.push(`The gateway names who approved leg ${l.leg_index}, and its evidence shows ${at.approvers === null ? 'nobody' : 'others'} here. Only what was proven here counts.`);
  }
  const whole = legs.every((l) => l.state === 'verified') && !twice && count !== null && missing.length === 0 && (says === null || says === count);
  return {
    overall: legs.length === 0 ? 'no_evidence' : legs.some((l) => l.state === 'failed') ? 'failed' : whole ? 'verified' : 'partial',
    tx_hash: asked ?? named, leg_count: count, legs, notes,
  };
}
