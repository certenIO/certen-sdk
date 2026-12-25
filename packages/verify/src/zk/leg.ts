/**
 * The leg and the kernel of a core (ZKEV1 5 in part, 7.1, 7.2), and the authorisation of a proven one (6). What the target chain says of the outcome is
 * judged by the caller, run.ts.
 */
import { concat, hex, keccak, sha256, unhex, words, type Hex } from './bytes.js';
import type { AccumulateReceipt, Core } from './format.js';
import { directProof, PROVE, type ProofCall } from './kernel/abi.js';
import { accountId, kernelAddress, kernelUrlOk } from './kernel/address.js';
import { decodeIndex, leafOf, WEEK, type Leg } from './kernel/derivation.js';
import { Malformed, need, Refusal } from './refusal.js';
import { releaseHash, type KernelBuild, type Release, type ReleaseList, type Row } from './release.js';
import type { Session } from './session.js';
import { checkStatement, eventsAgree, INTENT_BYTES, statementOfEvents, type Statement } from './statement/statement.js';
import { bothProofs, followSteps, type HeaderFiles, type Head, type Prove } from './statement/steps.js';
import { decodeTransaction, type Transaction as Intent } from './statement/transaction.js';
import { firstProof, isBy, type Header } from './target/block.js';

const named = <T>(reason: string, f: () => T): T => {
  try {
    return f();
  } catch (e) {
    throw e instanceof Malformed ? new Refusal(reason, e.message) : e;
  }
};

export interface LegFacts {
  release: Release;
  /** the deployments of the release on this chain */
  rows: Row[];
  build: KernelBuild;
  chain: bigint;
  intent: Intent;
  leg: Leg;
  accountId: Hex;
  leaf: Hex;
}

/** The release that the core names, the transaction, the leg and the kernel. */
export function checkLeg(core: Core, list: ReleaseList, S: Session): LegFacts {
  const { leg: ref, kernel: k } = core;
  S.release = core.release;
  const release = list.releases.find((r) => r.id === core.release.id);
  need(release !== undefined, 'release_unknown', core.release.id);
  need(releaseHash(release) === core.release.sha256, 'release_unknown', `the hash is not that of ${release.id}`);
  const rows = release.deployments.filter((r) => r.chainId === ref.chainId);
  need(rows.length > 0, 'chain_not_in_release', ref.chainId);
  S.ok('release', release.id);

  const intent = named('intent_encoding', () => decodeTransaction(unhex(core.intent.transaction)));
  need(intent.hash === ref.txHash, 'intent_mismatch', `the transaction hashes to ${intent.hash}`);
  const legs = named('index_invalid', () => decodeIndex(intent.items[0]!));
  need(intent.items.length === legs.length + 1, 'index_invalid', 'the number of items');
  const leg = legs[ref.legIndex];
  need(leg !== undefined, 'leg_mismatch', 'no such leg');
  need(leg.chainId === BigInt(ref.chainId), 'leg_mismatch', 'chain');
  need(leg.kernel === ref.kernel, 'leg_mismatch', 'kernel');
  need(leg.kind === ref.kind, 'leg_mismatch', 'kind');
  if (core.outcome.status === 'executed' && core.authorization.status === 'proven_on_chain') { // the adapter opened every item
    need(intent.items.every((x) => x.length !== 64), 'item_64_bytes');
    need(legs.every((x, i) => keccak(intent.items[i + 1]!) === x.payloadHash), 'leaf_mismatch', 'a payload is not the one that the index names');
  }
  S.ok('intent', `leg ${ref.legIndex} of ${legs.length}`);

  need(kernelUrlOk(k.principalUrl) && kernelUrlOk(k.controlUrl), 'kernel_url');
  const build = release.kernels.find((b) => b.creationHash === k.creationHash);
  need(build !== undefined, 'kernel_build', k.creationHash);
  const address = kernelAddress(build, k);
  need(address === ref.kernel, 'kernel_address', `the construction gives ${address}`);
  const source = leg.kind === 1 ? k.principalUrl : k.controlUrl;
  need(intent.principal === source, 'kernel_source', intent.principal);
  const id = accountId(source);
  S.ok('kernel', 'address from its construction');
  return { release, rows, build, chain: leg.chainId, intent, leg, accountId: id, leaf: leafOf(leg, id, intent.hash) };
}

/** The deployment that a proven core names: adapter, anchor and light client from one row. */
export function claimedRow(core: Core, f: LegFacts): Row | null {
  const a = core.authorization;
  if (a.status !== 'proven_on_chain') {
    need([a.adapter, a.anchor, a.lightClient, a.event, a.steps].every((x) => x === null) && a.accumulateReceipt !== null, 'authorization_form');
    return null;
  }
  need([a.adapter, a.anchor, a.lightClient, a.event, a.steps].every((x) => x !== null) && a.accumulateReceipt === null, 'authorization_form');
  const row = f.rows.find((r) => r.adapter === a.adapter);
  need(row !== undefined, 'adapter_not_in_release', String(a.adapter));
  need(a.anchor === row.anchor, 'anchor_not_in_release', String(a.anchor));
  need(a.lightClient === row.lightClient, 'light_client_not_in_release', String(a.lightClient));
  return row;
}

/**
 * The proof of the intent: the event of the first one, its statement, both proofs and the steps to its headers. run: the place of the run, when the leg
 * ran. -> what the anchor and the light client must hold.
 */
export function checkProof(core: Core, f: LegFacts, row: Row, D: Header, run: { index: number; logIndex: number } | null, files: HeaderFiles, S: Session, prove: Prove): ProofFacts {
  const { event, steps } = core.authorization;
  const p = firstProof(event!, row.anchor, f.intent.hash, f.chain, 'intent_proven_log', S);
  need(isBy(p.block, D), 'intent_proven_log', 'after the deciding block');
  if (run !== null && p.block.hash === D.hash) {
    need(event!.index < run.index || (event!.index === run.index && event!.logIndex < run.logIndex), 'intent_proven_log', 'after the leg ran');
  }
  const call: ProofCall | null = directProof(p.transaction, row.anchor, [PROVE], INTENT_BYTES);
  const pv = call === null ? statementOfEvents(row, f.intent.hash, p.account, p.proven, p.ledger) : words(call.publicValues);
  if (call === null) S.trust.add('proof_checked_by_contract');
  else need(eventsAgree(pv, p.account, p.proven, p.ledger), 'intent_proven_log', 'the event differs from the statement');
  S.ok('authorization', call === null ? 'wrapped' : 'direct');

  checkStatement(pv, { row, principal: f.intent.principal, accountId: f.accountId, txHash: f.intent.hash, entryHash: f.intent.entryHash, ran: run !== null });
  S.ok('statement', 'P_intent version 4');
  if (call !== null) {
    bothProofs(prove, row.intentProgramA, row.intentProgramB, call.publicValues, hex(call.proofA), hex(call.proofB), 'the intent');
    S.ok('groth16', 'both stacks');
  }
  const heights = ([[3, 4], [16, 15], [18, 17]] as const).map(([height, hash]) => [BigInt(pv[height]!), pv[hash]!] as const);
  const reached = new Map<bigint, Head>();
  const heads = followSteps(steps!, row, heights, files, S, prove, undefined, reached);
  if (heads === null) return { pv, heights, heads, reached };
  const base = heads.get(heights[0]![0])!;
  need(base.seconds === BigInt(core.leg.time), 'leg_time', `the header of the statement has the time ${base.seconds}`);
  need(run === null || f.leg.notAfter <= base.seconds + WEEK, 'time_rule');
  S.ok('headers', 'from the checkpoint');
  return { pv, heights, heads, reached };
}

/** The statement, the headers that it names, and those that the steps lead to; null when a segment file is missing. */
export interface ProofFacts { pv: Statement; heights: readonly (readonly [bigint, Hex | null])[]; heads: Map<bigint, Head> | null; /** every header that a path leads to */ reached: ReadonlyMap<bigint, Head> }

/** The path inside Accumulate of a leg that was never proven. Its end is not proven either (6.5). */
export function checkAccumulateReceipt(r: AccumulateReceipt, txHash: Hex): void {
  const end = r.entries.reduce((h, e) => sha256(e.right ? concat(unhex(h), unhex(e.hash)) : concat(unhex(e.hash), unhex(h))), txHash);
  need(end === r.anchor, 'accumulate_receipt');
}
