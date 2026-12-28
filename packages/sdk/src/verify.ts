/**
 * `@certen.io/sdk/verify`: verify a CERTEN proof instead of trusting a flag in it.
 *
 * A separate entry point, so the API client does not pull in the verifier (and its Accumulate encoder). It needs the
 * optional peer `@certen.io/proof-verify`; without it the import fails at once, naming the package.
 *
 * `verifyBundle` takes a proof bundle (or the proof v2 portable document itself) and returns one verdict per layer:
 *
 *   - the Accumulate side (trust base, L1-L4, G0, G1, the validator set, govRoot v3 or v4) is checked from the portable document
 *     `@certen.io/proof-verify` understands, and
 *   - the execution outcome (S6) from the bundle's own execution component, with the destination chain's block header
 *     when the caller supplies it. On a Midnight network the component is `5_execution_proof_midnight`, verified by
 *     `verifyMidnightExecutionProof` and compared with the caller's own Midnight indexer and node (`midnight-evidence.ts`).
 *
 * Nothing here reads a `verified` field of a bundle as a verdict. The bundle's own statements are returned under
 * `bundleStatements`, labelled as what the validators claimed, so a caller can show them and can see they were not used.
 */
import { decodeSharedBundle } from './shared-proof.js';
import {
  finality as proofFinality,
  noEvidence,
  verifyProofDocument,
  PORTABLE_FORMAT,
  COVERED_STATEMENTS,
  NOT_COVERED_STATEMENTS,
  type Layer,
  type Verification,
  type VerifyOptions,
  verifyMidnightExecutionProof,
  zkevEntry,
  type MidnightExecutionVerdict,
} from '@certen.io/proof-verify';
import { compareMidnightWithChain, midnightComponentOf, observeMidnightTransaction, readMidnightFinality, type MidnightChainCheck } from './midnight-evidence.js';
import { checkAgainstHeader, executionComponentOf, verifyExecutionProof, type ExecutionVerification } from './execution-proof.js';
import { CertenError } from './errors.js';
import { checkEvmRpcEndpoint, readEvmBlockHeader } from './evm-rpc.js';
import { checkNativeTransferEffect, type ReceiptEffect, type RecipientSnapshot } from './effect.js';
import { chainSlug } from './chains.js';
import { kernelClosed, intentOutcome } from './intent-states.js';
import { loadPaymentEvidence, readEvidenceFile, transactionHashOf, verifyPaymentEvidence, type PaymentEvidenceSource, type PaymentEvidenceVerdict, type VerifyPaymentEvidenceOptions } from './payment-evidence.js';
import { matchOrder, type VerifiedEntry } from './payment-order.js';
import { assembleReceipt, boundTransaction, type Receipt, type ReceiptProofInput, type ReceiptRequest, type ReceiptSigner } from './receipt.js';
import type { CertenClient } from './client.js';
import type { ChainReceipt, ChainsListResponse, TransactionResponse } from './types.js';

export * from '@certen.io/proof-verify';
export { intentOf, kernelPaymentOf, shareEvidenceOrProof, transactionHashOf, readEvidenceList, readEvidenceFile, loadPaymentEvidence, fetchSharedEvidence, sharedEvidenceOf, verifyPaymentEvidence } from './payment-evidence.js';
export type { PaymentEvidenceSource, PaymentEvidenceLeg, PaymentEvidenceVerdict, VerifyPaymentEvidenceOptions, FileSubject } from './payment-evidence.js';
export { statedCorrectionsOf, describeStatedCorrection, type StatedCorrection, type StatedOutcome } from './stated-correction.js';
export { readResultsAccount, RESULTS_ACCOUNT_LIMIT } from './results-account.js';
export type { ResultsAccountOptions } from './results-account.js';
export { readEvidenceFileKind, verifyEvidenceFile, paymentVerdictOfFile } from './evidence-file.js';
export { actionsOfCalls, checkClaims, checkClaimsOfFile, type ClaimDocuments, type ClaimResult, type ClaimsCheck, type ClaimedAction } from './claims-check.js';
export type { EvidenceFile, EvidenceFileVerdict, VerifyEvidenceFileOptions } from './evidence-file.js';

/** Why a live proof has no portable document: the gateway route that serves it is not there (RB7b-F30). */
export const PROOF_V2_EVIDENCE_NOT_SERVED = 'PROOF_V2_EVIDENCE_NOT_SERVED';

export interface VerifyBundleOptions extends VerifyOptions {
  /** An event the execution receipt must contain. */
  expect?: { address?: string; topic0?: string; topic1?: string };
  /** The block header (number, hash, receiptsRoot) from the destination chain's own RPC. Without it the receipts root is the validators' statement. */
  header?: { hash?: string; receiptsRoot?: string; number?: string };
  /**
   * The verification of the portable document, when the caller already made it. `verifyEvidence` does: judging the finality section registers the verifier's Kinds,
   * which is asynchronous, and this function is not. Without it the document is verified here, synchronously, and its finality section (S7) is not judged.
   */
  base?: Verification;
  /**
   * A Midnight bundle's component 5, as `verifyEvidence` judged it: `verifyMidnightExecutionProof`'s verdict (asynchronous: it loads Midnight's runtime), and the
   * comparison with your own indexer and node when you named them. Without it a Midnight bundle's outcome is not checked here.
   */
  midnight?: { verdict: MidnightExecutionVerdict; chainCheck: MidnightChainCheck | null };
}

/** The execution component's verification as plain JSON (no bigint), so a result can be printed or returned as it is. */
export interface ExecutionSummary {
  ok: boolean;
  chainId: string;
  txHash: string;
  blockNumber: number;
  blockHash?: string;
  receiptsRoot: string;
  transactionIndex: number;
  status?: number;
  logs: { address: string; topics: string[]; data: string }[];
  expectedLogFound?: boolean;
  caveats: string[];
  error?: string;
}

function summarise(v: ExecutionVerification): ExecutionSummary {
  return {
    ok: v.ok, chainId: v.chainId, txHash: v.txHash, blockNumber: v.blockNumber, ...(v.blockHash ? { blockHash: v.blockHash } : {}), receiptsRoot: v.receiptsRoot,
    transactionIndex: v.transactionIndex, ...(v.receipt ? { status: v.receipt.status } : {}), logs: v.receipt?.logs ?? [],
    ...(v.expectedLogFound !== undefined ? { expectedLogFound: v.expectedLogFound } : {}), caveats: v.caveats, ...(v.error ? { error: v.error } : {}),
  };
}

export interface BundleVerification extends Verification {
  /** The execution component's verification, when the bundle carries one. */
  execution: ExecutionSummary | null;
  /** A Midnight bundle's component 5 verdict, and the comparison with your own indexer and node; null for any other bundle. */
  midnightExecution: { verdict: MidnightExecutionVerdict; chainCheck: MidnightChainCheck | null } | null;
  /** The block-header comparison, when a header was supplied. */
  headerCheck: { ok: boolean; reasons: string[] } | null;
  /** What the bundle itself says about its verification. Reported, never used. */
  bundleStatements: { verified?: unknown; chainedProofVerified?: unknown };
  /** True when the portable document was found in the input. */
  evidenceFound: boolean;
}

/** The portable document in whatever the caller has: the document itself, or a bundle that embeds it as `proof_v2`. */
export function portableDocumentOf(input: unknown): Record<string, unknown> | null {
  const o = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
  if (!o) return null;
  if (o.format === PORTABLE_FORMAT) return o;
  const inner = (o.bundle && typeof o.bundle === 'object' ? (o.bundle as Record<string, unknown>) : o).proof_v2;
  return inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : null;
}

export function verifyBundle(input: unknown, opts: VerifyBundleOptions = {}): BundleVerification {
  const doc = portableDocumentOf(input);
  const base: Verification = opts.base ?? (doc
    ? verifyProofDocument(doc, opts)
    : noEvidence(`${PROOF_V2_EVIDENCE_NOT_SERVED}: the input carries no proof v2 portable document, so the Accumulate side cannot be checked here`));

  const component = executionComponentOf(input);
  const midnightComponent = component ? null : midnightComponentOf(input);
  let execution: ExecutionSummary | null = null;
  let headerCheck: BundleVerification['headerCheck'] = null;
  let outcome: Layer;
  const outcomeBase = { id: 'outcome', statement: 'S6', title: 'The execution on the destination chain' };
  if (midnightComponent) {
    outcome = midnightOutcome(outcomeBase, midnightComponent, opts.midnight);
  } else if (!component) {
    outcome = { ...outcomeBase, verdict: 'not_checked', evidence: {}, reason: 'the bundle carries no execution proof (component 5); read the destination chain' };
  } else {
    const raw = verifyExecutionProof(component, opts.expect);
    if (opts.header && raw.ok) headerCheck = checkAgainstHeader(raw, opts.header);
    execution = summarise(raw);
    const evidence = { chainId: raw.chainId, transaction: raw.txHash, block: raw.blockNumber, receiptsRoot: raw.receiptsRoot, status: raw.receipt?.status, expectedEventFound: raw.expectedLogFound ?? null, headerChecked: headerCheck?.ok ?? null };
    if (!raw.ok) outcome = { ...outcomeBase, verdict: 'failed', evidence, reason: raw.error ?? 'the receipt does not verify' };
    else if (raw.expectedLogFound === false) outcome = { ...outcomeBase, verdict: 'failed', evidence, reason: 'the expected event is not in the receipt' };
    else if (headerCheck && !headerCheck.ok) outcome = { ...outcomeBase, verdict: 'failed', evidence, reason: `the block header from your RPC disagrees: ${headerCheck.reasons.join('; ')}` };
    else if (!headerCheck) outcome = { ...outcomeBase, verdict: 'not_checked', evidence, reason: 'the receipt is in the bundle\'s receipts root, which is still the validators\' statement until it is compared with a block header from your own RPC' };
    else outcome = { ...outcomeBase, verdict: 'verified', evidence };
  }

  const layers = base.layers.map((l) => (l.id === 'outcome' ? outcome : l));
  const inScope = layers.filter((l) => l.verdict !== 'not_in_document');
  const anyFailed = inScope.some((l) => l.verdict === 'failed');
  const allVerified = inScope.every((l) => l.verdict === 'verified');
  const overall: Verification['overall'] = !doc && !component && !midnightComponent ? 'no_evidence' : anyFailed ? 'failed' : allVerified ? 'verified' : 'partial';
  const verified = overall === 'verified';
  // A verified bundle rests on a verified document, whose own lists already name what its finality section established (S7 at the level reached); S6 is added.
  const documentStatements = base.overall === 'verified' ? base.covers : COVERED_STATEMENTS;
  const documentNotCoveredStatements = base.overall === 'verified' ? base.notCovered : NOT_COVERED_STATEMENTS;
  const failedLayer = layers.find((l) => l.verdict === 'failed');

  const bundle = (input && typeof input === 'object' ? (((input as Record<string, unknown>).bundle as Record<string, unknown> | undefined) ?? (input as Record<string, unknown>)) : {}) as Record<string, unknown>;
  const chained = (bundle.proof_components as Record<string, Record<string, unknown>> | undefined)?.['3_chained_proof'];
  return {
    ...base,
    overall,
    independent: verified,
    layers,
    covers: verified ? [...documentStatements, 'S6'] : [],
    notCovered: verified ? documentNotCoveredStatements.filter((s) => s !== 'S6') : [...COVERED_STATEMENTS, ...NOT_COVERED_STATEMENTS],
    ...(failedLayer ? { failure: { layer: failedLayer.id, message: failedLayer.reason ?? 'failed' } } : {}),
    execution,
    midnightExecution: midnightComponent ? (opts.midnight ?? null) : null,
    headerCheck,
    bundleStatements: { verified: bundle.verified, chainedProofVerified: chained?.verified },
    evidenceFound: Boolean(doc),
  };
}

/**
 * The outcome layer of a Midnight bundle. Verified only when the component verifies offline AND your own indexer and node agree with it: until then the
 * transaction it describes is the validators' report, as an EVM receipts root is until it is compared with your own block header.
 */
function midnightOutcome(
  base: { id: string; statement: string; title: string },
  component: Record<string, unknown>,
  judged: VerifyBundleOptions['midnight'],
): Layer {
  const evidence: Record<string, unknown> = { chainId: component.chain_id, transaction: component.tx_hash, block: component.block_height, account: component.account, leaf: component.leaf };
  if (!judged) {
    return { ...base, verdict: 'not_checked', evidence, reason: 'a Midnight execution proof is verified asynchronously (it loads Midnight\'s runtime): use verifyEvidence, or pass its verdict as `midnight`' };
  }
  const { verdict, chainCheck } = judged;
  if (verdict.state === 'refuted') return { ...base, verdict: 'failed', evidence: { ...evidence, reason: verdict.reason }, reason: verdict.detail };
  if (verdict.state === 'unverifiable') return { ...base, verdict: 'not_checked', evidence: { ...evidence, reason: verdict.reason }, reason: verdict.detail };
  const proved = {
    ...evidence, recipientKind: verdict.recipientKind, recipient: verdict.recipient,
    ...(verdict.recipientEncryptionKey !== undefined ? { recipientEncryptionKey: verdict.recipientEncryptionKey } : {}), token: verdict.token, amount: verdict.amount, resultHash: verdict.resultHash,
    finality: verdict.finality, chainChecked: chainCheck?.ok ?? null,
  };
  if (chainCheck && !chainCheck.ok) return { ...base, verdict: 'failed', evidence: proved, reason: `your Midnight indexer and node disagree: ${chainCheck.reasons.join('; ')}` };
  if (!chainCheck) {
    return { ...base, verdict: 'not_checked', evidence: proved, reason: 'the Midnight execution proof verifies offline, but the transaction it describes is still the validators\' report until it is compared with your own Midnight indexer and node' };
  }
  // What your indexer and node said is under the result's midnightExecution.chainCheck.observed; the layer's evidence stays flat for printing.
  return { ...base, verdict: 'verified', evidence: proved };
}

// ── fetching the evidence for a live target ─────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^(0x)?[0-9a-f]{64}$/i;

export interface LoadedEvidence {
  /** The bundle, when the gateway served one as JSON. */
  bundle: Record<string, unknown> | null;
  /** Why there is no bundle: the gateway served none, or served bytes that are not JSON. Reported; never replaced by a guess. */
  bundleError: string | null;
  /** The proof v2 portable document, when the gateway served one. */
  portable: unknown;
  /** Why there is no portable document: PROOF_V2_EVIDENCE_NOT_SERVED (none for this proof) or PROOF_SERVICE_UNAVAILABLE (a 5xx; not the same as none). */
  notServed: { code: string; reason: string } | null;
  /** The gateway's own receipt, fetched for information only. It is never part of a verdict. */
  gateway: ChainReceipt | null;
}

/**
 * Fetch what a verifier needs for an intent id, a proof id or an Accumulate transaction hash: the bundle, the portable
 * document, and (for information only) the gateway's receipt. A missing document is returned as `notServed`, never thrown, and
 * never replaced by anything the gateway merely asserts.
 */
export async function loadProofEvidence(
  client: CertenClient,
  target: string,
  /** The intent, when the caller has just read it (a wait ends holding one): the target is then not read a second time. */
  known?: { proof_id?: string | null; accum_tx_hash?: string | null },
): Promise<LoadedEvidence> {
  let proofId: string | undefined;
  let txHash: string | undefined;
  if (HEX64.test(target)) {
    txHash = target.replace(/^0x/, '');
  } else if (UUID.test(target)) {
    try {
      const intent = known ?? ((await client.transaction.get(target)) as unknown as { proof_id?: string; accum_tx_hash?: string });
      proofId = intent.proof_id || undefined;
      txHash = intent.accum_tx_hash?.match(/([a-f0-9]{64})/i)?.[1];
    } catch (err) {
      if (err instanceof CertenError && err.status === 404) proofId = target; // not an intent: a proof id
      else throw err;
    }
  } else {
    throw new CertenError(`"${target}" is not a proof id, an intent id, or a transaction hash. Pass a UUID or a 64-character hex hash.`, 0, 'INVALID_PROOF_TARGET');
  }
  if (!proofId && !txHash) {
    throw new CertenError(`Nothing to verify for ${target}: it has neither a proof id nor an Accumulate transaction hash.`, 0, 'NOTHING_TO_VERIFY');
  }

  let bundle: Record<string, unknown> | null = null;
  let bundleError: string | null = null;
  let portable: unknown = null;
  let notServed: LoadedEvidence['notServed'] = null;
  if (proofId) {
    try {
      const raw = await client.proof.bundle(proofId);
      // The bytes decide, not the content type: the gateway serves a JSON bundle as application/octet-stream (it streams whatever the
      // proof service stored), and a bundle can be gzip-compressed. Refusing on the header would drop the execution component from a bundle
      // that has one, and report an outcome layer as unchecked for the wrong reason.
      const parsed = decodeSharedBundle({ data: Array.from(raw.data) });
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) bundle = parsed;
      else bundleError = `the gateway served the bundle as ${raw.contentType}, and its bytes are not a JSON proof bundle this tool can read`;
    } catch (err) {
      if (!(err instanceof CertenError) || err.status < 400) throw err; // the bundle may be unavailable; the document is asked for separately
      bundleError = `the bundle could not be fetched (${err.status})`;
    }
    try {
      portable = await client.proof.portable(proofId);
    } catch (err) {
      if (!(err instanceof CertenError)) throw err;
      if (err.code === PROOF_V2_EVIDENCE_NOT_SERVED) notServed = { code: err.code, reason: err.message };
      else if (err.status >= 500) notServed = { code: 'PROOF_SERVICE_UNAVAILABLE', reason: `the proof service answered ${err.status}, so no proof v2 document could be fetched (that is not the same as there being none)` };
      else throw err;
    }
  } else {
    notServed = { code: PROOF_V2_EVIDENCE_NOT_SERVED, reason: 'this transaction has no proof id, so the gateway holds no proof v2 document for it' };
  }
  let gateway: ChainReceipt | null = null;
  if (txHash) {
    try { gateway = await client.proof.receipt(txHash); } catch { gateway = null; }
  }
  return { bundle, bundleError, portable, notServed, gateway };
}

/** The input verifyBundle takes for loaded evidence. */
export function bundleInputOf(e: Pick<LoadedEvidence, 'bundle' | 'portable'>): unknown {
  return e.portable ? { ...(e.bundle ?? {}), proof_v2: e.portable } : e.bundle;
}

// ── checking loaded evidence ────────────────────────────────────────────────────────────────────────

/** A block header that is a real comparison: it carries the receipts root the proof commits to. */
export interface ComparableHeader {
  /** 0x-prefixed, 32 bytes. */
  receiptsRoot: string;
  /** 0x-prefixed, 32 bytes. */
  hash?: string;
  /** Hex (`0x2c4a0b7`) or decimal, as a string: the form a node sends it in, normalised so the verifier reads one type. */
  number?: string;
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const HEX_QUANTITY = /^0x[0-9a-fA-F]+$/;
const DECIMAL = /^\d+$/;

/**
 * Check a block header a CALLER hands in (it fetched it from its own node), and keep only what is compared.
 *
 * `verifyBundle` compares whatever fields the header has and finds no disagreement in the ones it lacks, so `{}` - or a bare block number,
 * which the bundle itself supplied - is "a comparison" that compared nothing, and the execution layer read VERIFIED. A header is a
 * comparison only if it carries the receipts root the proof commits to; the hash and the number are checked too when present, and a
 * malformed one is refused rather than ignored, because half a header is not something to trust the other half of.
 *
 * Throws `INVALID_HEADER` (status 0: nothing was sent). The message names the field, never the value.
 */
export function assertComparableHeader(header: unknown): ComparableHeader {
  const bad = (why: string): never => {
    throw new CertenError(`certen: the block header cannot be compared with the proof: ${why}`, 0, 'INVALID_HEADER');
  };
  if (header === null || typeof header !== 'object' || Array.isArray(header)) {
    return bad('a header is an object { receiptsRoot, hash?, number? } fetched from your own node.');
  }
  const h = header as Record<string, unknown>;
  if (h.receiptsRoot === undefined || h.receiptsRoot === null || h.receiptsRoot === '') {
    return bad('it has no receiptsRoot, so nothing in it could disagree with the proof (a block number alone is something the bundle already states). Pass the block\'s receiptsRoot.');
  }
  if (typeof h.receiptsRoot !== 'string' || !HEX32.test(h.receiptsRoot)) {
    return bad('receiptsRoot is not 32 bytes of 0x-prefixed hex.');
  }
  const out: ComparableHeader = { receiptsRoot: h.receiptsRoot };
  if (h.hash !== undefined && h.hash !== null) {
    if (typeof h.hash !== 'string' || !HEX32.test(h.hash)) return bad('hash is not 32 bytes of 0x-prefixed hex.');
    out.hash = h.hash;
  }
  if (h.number !== undefined && h.number !== null) {
    const n = h.number;
    const text = typeof n === 'number' ? String(n) : n;
    const ok = typeof text === 'string' && (HEX_QUANTITY.test(text) || DECIMAL.test(text)) && Number.isSafeInteger(Number(text));
    if (!ok) return bad('number is not a non-negative block number (hex such as 0x2c4a0b7, or decimal).');
    out.number = text as string;
  }
  return out;
}

export interface VerifyEvidenceOptions {
  /**
   * A block header you fetched yourself, from a node you trust: the bundle's receipts root and block hash are compared with it. The way to close
   * the execution layer when this process must not call a node of its own (a server an agent drives). Checked by `assertComparableHeader`. Not
   * together with `rpc`.
   */
  header?: { receiptsRoot?: string; hash?: string; number?: string | number };
  /** A JSON-RPC endpoint of the execution chain you trust: the bundle's receipts root and block hash are compared with the header it returns. */
  rpc?: string;
  /** An event the execution receipt must contain. */
  expect?: { address?: string; topic0?: string; topic1?: string };
  /** A govRoot to compare the one computed here with (v3 for a 2.0 document, v4 for 2.1), from a source of your own. See `VerifyOptions.expectGovRoot`. */
  expectGovRoot?: string;
  /**
   * On a Midnight network, your own Midnight indexer (GraphQL) and node (JSON-RPC): the transaction the bundle's component 5 describes is read from the indexer as the
   * validators read it and must hash to the result they signed, and the node must have its block and have finalized it. Both or neither.
   */
  midnightIndexer?: string;
  midnightNode?: string;
  /** Injectable for tests; defaults to the platform `fetch`. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The Settlement the finality section is judged against: the chain and the header and inclusion proofs of the bundle's execution component, read the way the validator reads them. */
function settlementOf(component: object | null): NonNullable<NonNullable<VerifyOptions['finality']>['settlement']> | undefined {
  if (!component) return undefined;
  const chainId = String((component as { chain_id?: unknown }).chain_id);
  const chain = /^[0-9]+$/.test(chainId) ? BigInt(chainId) : undefined;
  if (chain === undefined) return undefined;
  try {
    return { chain, settlement: proofFinality.parseSettlementJSON(JSON.stringify(component)), source: 'bundle execution component' };
  } catch (e) {
    // A component whose proofs the validator's own reader would refuse supplies no Settlement: the section then judges nothing, and says so.
    if (e instanceof proofFinality.SettlementJsonError) return undefined;
    throw e;
  }
}

/**
 * Verify evidence that has been loaded (from the gateway, a file or a share link), with the caller's own node closing the execution layer.
 *
 * This is the part of `certen proof verify` that used to live inline in the CLI: fetch the header of the block the bundle says the action ran
 * in, from a node the caller named, and hand it to `verifyBundle`, which compares the receipts root and block hash. It is here so the CLI's
 * `proof verify`, `send`, `watch` and `receipt` cannot disagree about what a header check means.
 *
 * It does NOT ask the node which chain it is on: the comparison of block hash and receipts root fails for another chain's block, which is
 * `failed` with the reason. A node that cannot be reached throws (`EVM_RPC_UNREADABLE`), and so does one that has no such block or sends no
 * receipts root (`EVM_RPC_NO_BLOCK`): a person who asked for an independent check must not be handed a result that quietly lacks it, and
 * "the node compared nothing" is never "the node agrees".
 */
export async function verifyEvidence(
  evidence: Pick<LoadedEvidence, 'bundle' | 'portable'>,
  options: VerifyEvidenceOptions = {},
): Promise<BundleVerification & { nodeConsulted: boolean }> {
  if (options.header !== undefined && options.rpc) {
    throw new CertenError('certen: give a block header or a node to fetch one from, not both: which one decided the execution layer would be a guess.', 0, 'CONFLICTING_OPTIONS');
  }
  if (Boolean(options.midnightIndexer) !== Boolean(options.midnightNode)) {
    throw new CertenError('certen: name both your Midnight indexer and your Midnight node: the indexer says what the transaction did, the node that its block is the chain\'s and final; one alone compares half.', 0, 'MIDNIGHT_SOURCE_INCOMPLETE');
  }
  const component = evidence.bundle ? executionComponentOf(evidence.bundle) : null;
  const midnightComponent = !component && evidence.bundle ? midnightComponentOf(evidence.bundle) : null;
  let midnight: VerifyBundleOptions['midnight'];
  if (midnightComponent) {
    const verdict = await verifyMidnightExecutionProof(midnightComponent);
    let chainCheck: MidnightChainCheck | null = null;
    if (verdict.state === 'verified' && options.midnightIndexer && options.midnightNode) {
      const src = { indexer: options.midnightIndexer, node: options.midnightNode, fetch: options.fetch, timeoutMs: options.timeoutMs };
      const obs = await observeMidnightTransaction(src, verdict.txHash);
      const fin = await readMidnightFinality(src, obs.height);
      chainCheck = compareMidnightWithChain(midnightComponent as { result_hash: string; block_hash: string; block_height: number }, obs, fin);
    }
    midnight = { verdict, chainCheck };
  }
  let header: { hash?: string; receiptsRoot?: string; number?: string } | undefined;
  // A header the caller fetched is checked before anything else, so a header that compares nothing fails loudly rather than passing quietly.
  const supplied = options.header !== undefined ? assertComparableHeader(options.header) : undefined;
  if (supplied) header = supplied;
  if (options.rpc && component) {
    const first = verifyExecutionProof(component, options.expect);
    if (first.ok) {
      const node = { rpc: options.rpc, fetch: options.fetch, timeoutMs: options.timeoutMs };
      header = await readEvmBlockHeader(node, first.blockNumber);
      // A node with no such block, or one that sends a header without the receipts root, has compared NOTHING. The old fallback handed
      // `verifyBundle` a bare `{ number }`, which `checkAgainstHeader` passes (the number matches what was asked), so a node that did not
      // have the block made the execution layer read VERIFIED. It is an error instead: not "the proof disagrees" (a pruned or lagging node
      // says nothing about the proof) and never a pass. Only the host is named: the URL can carry the node's key.
      if (!header || !header.receiptsRoot) {
        const { host } = checkEvmRpcEndpoint(options.rpc);
        throw new CertenError(
          header
            ? `certen: the node at ${host} sent the header of block ${first.blockNumber} without a receipts root, so nothing could be compared with the proof.`
            : `certen: the node at ${host} has no block ${first.blockNumber} (it may be pruned, lagging or on another network), so nothing could be compared with the proof.`,
          0, 'EVM_RPC_NO_BLOCK', { details: { host, block: first.blockNumber } },
        );
      }
    }
  }
  // The Accumulate side is verified here, asynchronously, so the finality section (S7) is judged by every ported Kind against the Settlement the bundle's own
  // execution component carries: the header and inclusion proofs the verifier checks itself. Without a component there is no Settlement, and S7 says so.
  const input = bundleInputOf(evidence);
  const doc = portableDocumentOf(input);
  const settlement = settlementOf(component);
  const base = doc
    ? await proofFinality.verifyProofDocumentWithKinds(doc, { expectGovRoot: options.expectGovRoot, ...(settlement && proofFinality.carriesFinality(doc) ? { finality: { settlement } } : {}) })
    : undefined;
  const v = verifyBundle(input, { expect: options.expect, header, expectGovRoot: options.expectGovRoot, ...(base ? { base } : {}), ...(midnight ? { midnight } : {}) });
  // "Consulted" means a header (or, on Midnight, your indexer and node) was actually COMPARED: one handed in for a proof with no such component compared nothing.
  return Object.assign(v, { nodeConsulted: (header !== undefined && v.headerCheck !== null) || Boolean(midnight?.chainCheck) });
}

// ── the receipt ─────────────────────────────────────────────────────────────────────────────────────

export interface BuildReceiptOptions {
  /** The gateway's address, recorded in the receipt. */
  gateway?: string | null;
  /** What was asked for. Kept from `previous` when omitted. */
  request?: ReceiptRequest | null;
  signedWith?: ReceiptSigner | null;
  /** The receipt as it was last saved: its creation time, request and pre-signing snapshot are kept. */
  previous?: Receipt | null;
  /**
   * For a payment from a kernel account: the hash of the Accumulate transaction that YOU signed (`accumTxHash` of what opened it). The gateway only says which transaction belongs to an
   * intent, and it could name somebody else's: without this hash, or an order (`request`) that says who pays whom how much, the receipt is never `verified` (`PAYMENT_NOT_TIED`).
   * It is kept in the receipt, so a later one with `previous` is held to it too.
   */
  signedTransaction?: string;
  /** The intent as the caller last read it (a wait ends holding one), so it is not read again. */
  transaction?: TransactionResponse;
  /** The chain registry, when the caller holds it (for explorer links). Read once if omitted; a registry that cannot be read only costs the links. */
  registry?: ChainsListResponse | null;
  /** A node you trust on the execution chain: closes the proof's execution layer, and reads the recipient's balance. */
  rpc?: string;
  /**
   * A block header you fetched yourself from a node you trust: closes the proof's execution layer when this process must not call a node (a
   * server an agent drives). It cannot read the recipient's balance, so a transfer's effect stays `unchecked`. Checked by `assertComparableHeader`;
   * not together with `rpc`; both are refused before anything is requested.
   */
  header?: VerifyEvidenceOptions['header'];
  /**
   * A node used ONLY to read the recipient's balance (before the execution block and at it). It never closes the proof's execution layer: that is `header`'s job
   * (or `rpc`'s). It exists for a process that takes the block header from its caller but has its own node for the one thing a caller's header cannot say, whether
   * the value arrived: a server whose operator configured a node per chain. Where `rpc` is also given, the recipient is read from this one and the proof layer
   * from `rpc`. Checked, hardened and reported exactly as `rpc` is (the chain id first, no credential, no redirect, only the host ever shown).
   */
  effectRpc?: string;
  /**
   * For a payment from a kernel account, whose evidence is checked leg by leg: your nodes of further chains (`rpc`), blocks you vouch for, the attestors' release
   * you trust for Midnight, the results account. `rpc` and `header.hash` above count here too.
   */
  evidence?: Omit<VerifyPaymentEvidenceOptions, 'fetch' | 'timeoutMs'>;
  /** An event the execution receipt must contain. */
  expect?: { address?: string; topic0?: string; topic1?: string };
  /** The recipient's balance taken before signing. */
  snapshot?: RecipientSnapshot | null;
  /** The abstract account's native balance (whole units) before signing and now, as the gateway reports them. */
  sender?: { address: string; before: string | null; after: string | null };
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}

/**
 * Everything known about one intent, in one record: what happened, the ids to keep, whether the proof holds, and whether the value arrived.
 *
 * The steps, each of which may fail without failing the receipt (a gap is data, and is named in `gaps`):
 *  1. read the intent (unless the caller just did);
 *  2. if it completed, load its proof evidence and verify it HERE with `verifyBundle`, never taking a flag in the bundle as a verdict;
 *  3. with a node of the caller's, compare the proof's block header and read the recipient's balance;
 *  4. assemble the record (`assembleReceipt`, pure).
 * A payment from a kernel account has no proof bundle: step 2 loads its evidence and checks each leg (`verifyPaymentEvidence`).
 *
 * It reads and verifies; it signs and sends nothing. A proof that cannot be fetched is `unavailable`, which is a gap and not a verdict.
 */
export async function buildReceipt(client: CertenClient, intentId: string, options: BuildReceiptOptions = {}): Promise<Receipt> {
  // A header handed in is judged before the first request: a header that compares nothing, or one given beside a node, is a mistake to be
  // told about, and must not be turned into a "gap" that reads as the node having failed.
  if (options.header !== undefined) {
    if (options.rpc) {
      throw new CertenError('certen: give a block header or a node to fetch one from, not both: which one decided the execution layer would be a guess.', 0, 'CONFLICTING_OPTIONS');
    }
    assertComparableHeader(options.header);
  }
  const signed = options.signedTransaction === undefined ? null : transactionHashOf(options.signedTransaction);
  if (options.signedTransaction !== undefined && !signed) throw new CertenError('certen: signedTransaction is no Accumulate transaction hash (64 hex digits).', 0, 'INVALID_ARGUMENT');
  const before = options.previous?.ids;
  if (signed && before?.accumulate_tx_source === 'signed' && before.accumulate_tx_hash !== signed) {
    throw new CertenError(`certen: the saved receipt is about the transaction ${before.accumulate_tx_hash}, which was signed for this intent, and signedTransaction is ${signed}. One intent has one transaction: name the right one.`, 0, 'CONFLICTING_OPTIONS');
  }
  const transaction = options.transaction ?? (await client.transaction.get(intentId));
  const outcome = intentOutcome(transaction);
  const request = options.request ?? options.previous?.request ?? null;

  let proof: ReceiptProofInput | null = null;
  let verification: (BundleVerification & { nodeConsulted: boolean }) | null = null;
  const kernel = transaction.execution_mode === 'kernel';
  if (kernel && (outcome.outcome === 'completed' || outcome.outcome === 'executed')) {
    proof = await kernelProofInput(client, intentId, transaction, options, request);
  } else if (outcome.outcome === 'completed') {
    let evidence: LoadedEvidence | null = null;
    let unavailable: string | null = null;
    try {
      evidence = await loadProofEvidence(client, intentId, transaction);
    } catch (err) {
      if (!(err instanceof CertenError)) throw err;
      unavailable = err.message.replace(/^certen: /, '');
    }
    // The proof service answering 5xx is "unavailable", which is not "there is none": `loadProofEvidence` reports it as not served, and reading
    // that as NO EVIDENCE would tell someone their proof does not exist when the service had a bad moment (and would skip the retry).
    if (evidence && !evidence.bundle && !evidence.portable && evidence.notServed?.code === 'PROOF_SERVICE_UNAVAILABLE') {
      unavailable = evidence.notServed.reason;
      evidence = null;
    }
    if (evidence) {
      let nodeError: string | null = null;
      try {
        verification = await verifyEvidence(evidence, { rpc: options.rpc, header: options.header, expect: options.expect, fetch: options.fetch, timeoutMs: options.timeoutMs });
      } catch (err) {
        // The node was asked for and could not be used. The proof is still checked, without it, and the gap names why.
        if (!(err instanceof CertenError)) throw err;
        nodeError = err.message.replace(/^certen: /, '');
        verification = await verifyEvidence(evidence, { expect: options.expect });
      }
      proof = {
        verification, notServed: evidence.notServed, bundleError: evidence.bundleError, nodeConsulted: verification.nodeConsulted, nodeError,
      };
    } else {
      proof = { verification: null, unavailable };
    }
  }

  // The effect, once there is something to compare. A transfer is judged from the recipient's side with the caller's node; a call by the
  // event it was told to expect.
  let effect: ReceiptEffect | null = null;
  if (request?.kind === 'transfer' && request.amount && request.to) {
    effect = outcome.outcome === 'completed' || kernelClosed(transaction)
      ? await checkNativeTransferEffect({
        chain: request.chain, recipient: request.to, amount: request.amount, rpc: options.effectRpc ?? options.rpc,
        atBlock: kernel ? kernelBlockOf(transaction, proof, request.chain) : verification?.execution?.ok ? verification.execution.blockNumber : undefined,
        before: options.snapshot ?? options.previous?.recipient_snapshot ?? undefined,
        // Its balance is the abstract account's, which a kernel payment does not touch.
        sender: kernel ? undefined : options.sender, fetch: options.fetch, timeoutMs: options.timeoutMs,
      })
      : { kind: 'native_transfer', state: 'unchecked', amount: request.amount, detail: 'Not checked yet: the transfer has not completed.' };
  } else if (request?.kind === 'contract_call' && options.expect && outcome.outcome === 'completed') {
    const found = verification?.execution?.expectedLogFound ?? null;
    effect = {
      kind: 'contract_call', state: found === true ? 'confirmed' : found === false ? 'not_observed' : 'unchecked',
      detail: found === true ? 'The expected event is in the proof\'s receipt.' : found === false ? 'The expected event is NOT in the proof\'s receipt.' : kernel ? 'The expected event could not be looked for: the evidence of a kernel payment does not show the events of the call.' : 'The expected event could not be looked for: the proof carries no execution receipt.',
      expected_event: { found },
    };
  }

  let registry = options.registry ?? null;
  if (registry === null && options.registry === undefined) {
    try { registry = await client.chains.list(); } catch { registry = null; }
  }

  return assembleReceipt({
    intentId, transaction, request, signedWith: options.signedWith, gateway: options.gateway, registry, proof, effect,
    snapshot: options.snapshot, signedTransaction: signed, previous: options.previous, now: options.now,
  });
}

/** The evidence of a kernel payment, checked here. A node that cannot be used costs its word and not the check; a list or file that cannot be had is `unavailable`. */
async function kernelProofInput(client: CertenClient, intentId: string, transaction: TransactionResponse, o: BuildReceiptOptions, request: ReceiptRequest | null): Promise<ReceiptProofInput> {
  const words = (err: unknown): string => {
    if (!(err instanceof CertenError)) throw err;
    return err.message.replace(/^certen: /, '').replace(/\.$/, '');
  };
  try {
    // Evidence of another transaction than the one that was signed, or that the saved receipt is about, is no evidence of this payment.
    const src = await loadPaymentEvidence(client, intentId, boundTransaction(transaction, o.previous, o.signedTransaction).hash ?? undefined, transaction);
    const waiting = (src.evidence.evm_legs ?? []).filter((l) => l.file === null).map((l) => l.leg_index);
    const { rpc: more = [], trustedBlocks = [], ...rest } = o.evidence ?? {};
    const rpc = [...new Set([...(o.rpc ? [o.rpc] : []), ...more])];
    const hash = o.header?.hash as `0x${string}` | undefined;
    const vouched = [...trustedBlocks, ...(hash ? [...new Set((src.evidence.evm_legs ?? []).map((l) => String(l.chain_id)))].map((chainId) => ({ chainId, hash })) : [])];
    const base = { ...rest, trustedBlocks: vouched, fetch: o.fetch, timeoutMs: o.timeoutMs };
    let nodeError: string | null = null;
    const evidence = await verifyPaymentEvidence(src, { ...base, rpc }).catch((err: unknown) => {
      nodeError = words(err);
      if (rpc.length === 0) throw err;
      return verifyPaymentEvidence(src, base);
    });
    // Level 1 rests on a block that somebody vouched for: here the caller, or the caller's node.
    const mine = evidence.legs.some((l) => l.finality_level === 1) && ((rpc.length > 0 && nodeError === null) || hash !== undefined);
    const entry = await verifiedEntry(src, evidence);
    return { verification: null, kernel: { evidence, waiting, order: entry && await matchOrder(entry, request) }, nodeConsulted: mine, nodeError };
  } catch (err) {
    return { verification: null, unavailable: words(err) };
  }
}

/** The entry that the first verified leg proves. All verified legs are of one transaction. */
async function verifiedEntry(src: PaymentEvidenceSource, seen: PaymentEvidenceVerdict): Promise<VerifiedEntry | null> {
  const holds = (l: { leg_index: number; chain_id: number }): boolean => seen.legs.some((x) => x.state === 'verified' && x.leg_index === l.leg_index && x.chain_id === l.chain_id);
  const evm = (src.evidence.evm_legs ?? []).find((l) => l.file !== null && holds(l));
  if (evm) return zkevEntry(await readEvidenceFile(src, evm.file!.sha256));
  const midnight = src.evidence.legs.find(holds);
  if (!midnight) return null;
  const doc = JSON.parse(new TextDecoder().decode(await readEvidenceFile(src, midnight.entry.sha256))) as { core: { authorization: { evidence: { items: string[] } } } };
  // An entry of the attestors does not name the data account.
  return { account: null, items: doc.core.authorization.evidence.items };
}

/** The block of the leg on this chain, by the gateway's word: only where the evidence proves the transaction that it names. The balance is read from the caller's node. */
function kernelBlockOf(tx: TransactionResponse, proof: ReceiptProofInput | null, chain: string): number | undefined {
  const at = proof?.kernel?.evidence.legs.filter((l) => l.state === 'verified' && l.target_tx && chainSlug(l.chain_id) === chainSlug(chain)) ?? [];
  const said = at.length === 1 ? tx.legs?.find((l) => l.leg_index === at[0]!.leg_index && String(l.execute_tx).toLowerCase() === at[0]!.target_tx!.toLowerCase()) : undefined;
  return typeof said?.block_number === 'number' ? said.block_number : undefined;
}
