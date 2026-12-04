/**
 * A Midnight leg's execution, compared with the caller's own view of the chain.
 *
 * `@certen.io/proof-verify`'s `verifyMidnightExecutionProof` checks a bundle's `5_execution_proof_midnight` from its own fields: the leaf, the
 * genuine account that consumed it, the payment, and the result hash the validators' quorum signed. What the component cannot show by itself is
 * that the transaction it describes is the chain's: its facts are what the validators' indexers and nodes reported. This module asks the
 * caller's own indexer and node, the way the validators' observer does (certen-validator pkg/midnight Observer.Observe):
 *
 * - the indexer's record of the transaction (block, status, every contract call with the state it left, every unshielded output) must hash to
 *   the component's result_hash - the same facts, byte for byte, as the quorum signed;
 * - the node's block at that height must be the component's block, and the node's finalized head at or past it.
 *
 * The endpoints are the CALLER's and are hardened as the EVM node is (`evm-rpc.ts`): http(s) only, no credential in the URL, no redirect, a
 * bounded reply in a bounded time, and only the host ever named, since a hosted endpoint can carry its key in the path. Unreadable is an error
 * with a code, never a pass.
 */
import { midnightObservationResultHash, type MidnightObservation } from '@certen.io/proof-verify';
import { CertenError } from './errors.js';
import { checkEvmRpcEndpoint, evmRpcCall } from './evm-rpc.js';
import { parseMidnightUnshieldedAddress } from './midnight-address.js';

export interface MidnightSourceOptions {
  /** Your Midnight indexer's GraphQL endpoint (for Preview, https://indexer.preview.midnight.network/api/v4/graphql). */
  indexer: string;
  /** Your Midnight node's JSON-RPC endpoint (for Preview, https://rpc.preview.midnight.network). */
  node: string;
  /** Injectable for tests; defaults to the platform `fetch`. */
  fetch?: typeof fetch;
  /** Default 10 seconds per request. */
  timeoutMs?: number;
}

/** The indexer query, word for word the validators' (certen-validator pkg/midnight txQuery). */
export const MIDNIGHT_TX_QUERY = `query($h: HexEncoded!) { transactions(offset: { hash: $h }) { hash block { height hash timestamp }
  ... on RegularTransaction { transactionResult { status }
    contractActions { address state ... on ContractCall { entryPoint } }
    unshieldedCreatedOutputs { owner tokenType value } } } }`;

const DEFAULT_TIMEOUT_MS = 10_000;
/** A transaction's record carries each touched contract's whole state: an account's is a few kilobytes, so this bounds it generously. */
const MAX_INDEXER_CHARS = 4_000_000;
const HEX64 = /^[0-9a-f]{64}$/;
const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function fail(message: string, code: string, details?: Record<string, unknown>): never {
  throw new CertenError(message, 0, code, details ? { details } : undefined);
}

/** Validates an endpoint and names its host (the same rules as an EVM node's). */
function endpoint(url: string, what: string): { url: string; host: string } {
  try {
    return checkEvmRpcEndpoint(url);
  } catch (e) {
    const why = e instanceof CertenError ? e.message.replace('the RPC endpoint', `the Midnight ${what}`) : `the Midnight ${what} is not a URL.`;
    return fail(why, 'MIDNIGHT_SOURCE_INVALID');
  }
}

/** Reads a transaction from the caller's indexer and returns it as the validators observe it (certen-validator pkg/midnight Observer.Observe). */
export async function observeMidnightTransaction(o: Pick<MidnightSourceOptions, 'indexer' | 'fetch' | 'timeoutMs'>, txHash: string): Promise<MidnightObservation> {
  const { url, host } = endpoint(o.indexer, 'indexer');
  const tx = txHash.toLowerCase().replace(/^0x/, '');
  if (!HEX64.test(tx)) fail(`certen: ${JSON.stringify(txHash)} is not a Midnight transaction hash.`, 'MIDNIGHT_SOURCE_INVALID');
  const doFetch = o.fetch ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!doFetch) fail('certen: this environment has no fetch, so the indexer cannot be asked.', 'MIDNIGHT_INDEXER_UNREADABLE');
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let text: string;
  try {
    const res = await doFetch!(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: MIDNIGHT_TX_QUERY, variables: { h: tx } }),
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) fail(`certen: the Midnight indexer at ${host} answered HTTP ${res.status}.`, 'MIDNIGHT_INDEXER_UNREADABLE', { host, status: res.status });
    text = await res.text();
  } catch (err) {
    if (err instanceof CertenError) throw err;
    const why = controller.signal.aborted ? `did not answer within ${timeoutMs / 1000}s` : 'could not be reached';
    return fail(`certen: the Midnight indexer at ${host} ${why}.`, 'MIDNIGHT_INDEXER_UNREADABLE', { host });
  } finally {
    clearTimeout(timer);
  }
  if (text.length > MAX_INDEXER_CHARS) fail(`certen: the Midnight indexer at ${host} sent a reply too large to be one transaction.`, 'MIDNIGHT_INDEXER_UNREADABLE', { host });
  const bad = (why: string): never => fail(`certen: the Midnight indexer at ${host}: ${why}`, 'MIDNIGHT_INDEXER_UNREADABLE', { host, transaction: tx });
  let body: { data?: { transactions?: unknown[] }; errors?: unknown[] };
  try {
    body = JSON.parse(text);
  } catch {
    return bad('the reply is not JSON.');
  }
  if (body.errors?.length) bad('it answered with an error.');
  const list = body.data?.transactions;
  if (!Array.isArray(list) || list.length === 0) {
    return fail(`certen: the Midnight indexer at ${host} has no transaction ${tx} (it may be lagging or on another network), so nothing could be compared with the proof.`,
      'MIDNIGHT_INDEXER_NO_TRANSACTION', { host, transaction: tx });
  }
  if (list.length !== 1) bad(`it reports ${list.length} transactions with hash ${tx}.`);
  const t = list[0] as {
    hash?: string; block?: { height?: number; hash?: string; timestamp?: number }; transactionResult?: { status?: string } | null;
    contractActions?: { address?: string; state?: string; entryPoint?: string }[]; unshieldedCreatedOutputs?: { owner?: string; tokenType?: string; value?: string }[];
  };
  if (String(t.hash).toLowerCase() !== tx) bad(`it answered for transaction ${t.hash}, not ${tx}.`);
  if (!t.transactionResult) bad('it is not a regular transaction.');
  const b = t.block ?? {};
  if (!Number.isSafeInteger(b.height) || (b.height as number) < 0 || !Number.isSafeInteger(b.timestamp) || typeof b.hash !== 'string') bad('its block is malformed.');
  const hexBytes = (s: unknown, n: number | null, what: string): Uint8Array => {
    if (typeof s !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(s) || (n !== null && s.length !== 2 * n)) return bad(`malformed ${what}.`);
    return Uint8Array.from((s.match(/../g) ?? []).map((x) => parseInt(x, 16)));
  };
  const obs: MidnightObservation = {
    txHash: tx, height: BigInt(b.height as number), blockHash: (b.hash as string).toLowerCase().replace(/^0x/, ''), blockTimeMillis: BigInt(b.timestamp as number),
    status: String(t.transactionResult!.status ?? ''), calls: [], outputs: [],
  };
  for (const a of t.contractActions ?? []) {
    obs.calls.push({ address: hexBytes(a.address, 32, 'contract address'), entryPoint: a.entryPoint ?? '', state: hexBytes(a.state, null, 'contract state') });
  }
  for (const u of t.unshieldedCreatedOutputs ?? []) {
    let owner: string;
    try {
      owner = parseMidnightUnshieldedAddress(String(u.owner)).address;
    } catch (e) {
      return bad(`output owner: ${(e as Error).message}`);
    }
    if (typeof u.value !== 'string' || !/^[0-9]+$/.test(u.value)) bad(`malformed output value ${JSON.stringify(u.value)}.`);
    obs.outputs.push({ owner: hexBytes(owner, 32, 'output owner'), token: hexBytes(u.tokenType, 32, 'token type'), value: BigInt(u.value as string) });
  }
  return obs;
}

/** The node's block hash at a height and its finalized head's height, as the validators read them. */
export async function readMidnightFinality(o: Pick<MidnightSourceOptions, 'node' | 'fetch' | 'timeoutMs'>, height: bigint): Promise<{ blockHash: string | null; finalizedHeight: bigint }> {
  const { host } = endpoint(o.node, 'node');
  const rpc = { rpc: o.node, fetch: o.fetch, timeoutMs: o.timeoutMs };
  const call = async (method: string, params: unknown[]) => {
    try {
      return await evmRpcCall(rpc, method, params);
    } catch (e) {
      const why = e instanceof CertenError ? e.message.replace(/^certen: the node/, 'certen: the Midnight node') : `certen: the Midnight node at ${host} could not be read.`;
      return fail(why, 'MIDNIGHT_NODE_UNREADABLE', { host, method });
    }
  };
  const canon = await call('chain_getBlockHash', [Number(height)]);
  const head = await call('chain_getFinalizedHead', []);
  if (typeof head !== 'string') fail(`certen: the Midnight node at ${host} sent no finalized head.`, 'MIDNIGHT_NODE_UNREADABLE', { host });
  const hdr = (await call('chain_getHeader', [head])) as { number?: unknown } | null;
  const n = typeof hdr?.number === 'string' && /^0x[0-9a-fA-F]+$/.test(hdr.number) ? BigInt(hdr.number) : null;
  if (n === null) fail(`certen: the Midnight node at ${host} sent a finalized header without a number.`, 'MIDNIGHT_NODE_UNREADABLE', { host });
  return { blockHash: typeof canon === 'string' ? canon.toLowerCase().replace(/^0x/, '') : null, finalizedHeight: n as bigint };
}

export interface MidnightChainCheck {
  ok: boolean;
  reasons: string[];
  /** What your sources said. */
  observed: { resultHash: string; blockHash: string; height: string; nodeBlockHash: string | null; finalizedHeight: string };
}

/**
 * Compares a component (already verified by `verifyMidnightExecutionProof`) with your indexer's observation and your node's chain: the observation
 * must hash to the component's result_hash, and your node must have the component's block at its height and have finalized it.
 */
export function compareMidnightWithChain(
  component: { result_hash: string; block_hash: string; block_height: number },
  obs: MidnightObservation,
  fin: { blockHash: string | null; finalizedHeight: bigint },
): MidnightChainCheck {
  const reasons: string[] = [];
  const resultHash = toHex(midnightObservationResultHash(obs));
  if (resultHash !== component.result_hash) {
    reasons.push(`your indexer's record of the transaction hashes to ${resultHash}; the validators signed ${component.result_hash}`);
  }
  if (obs.blockHash !== component.block_hash || obs.height !== BigInt(component.block_height)) {
    reasons.push(`your indexer places the transaction in block ${obs.height} (${obs.blockHash}); the proof says block ${component.block_height} (${component.block_hash})`);
  }
  if (fin.blockHash === null) reasons.push(`your node has no block ${component.block_height}`);
  else if (fin.blockHash !== component.block_hash) reasons.push(`your node's block ${component.block_height} is ${fin.blockHash}; the proof says ${component.block_hash}`);
  if (fin.finalizedHeight < BigInt(component.block_height)) {
    reasons.push(`your node has finalized up to block ${fin.finalizedHeight}, not yet block ${component.block_height}`);
  }
  return {
    ok: reasons.length === 0, reasons,
    observed: { resultHash, blockHash: obs.blockHash, height: obs.height.toString(), nodeBlockHash: fin.blockHash, finalizedHeight: fin.finalizedHeight.toString() },
  };
}

/** The bundle's Midnight component 5, or null. */
export function midnightComponentOf(bundle: unknown): Record<string, unknown> | null {
  const b = bundle as Record<string, unknown> | null;
  const pc = (b?.proof_components ?? (b?.bundle as Record<string, unknown> | undefined)?.proof_components) as Record<string, unknown> | undefined;
  const c = pc?.['5_execution_proof_midnight'];
  return c && typeof c === 'object' ? (c as Record<string, unknown>) : null;
}
