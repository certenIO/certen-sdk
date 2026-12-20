/** A file of before the kernels, as certen-verify judges it: a proof v2 portable document, or a bundle with that document as `proof_v2`. */
import { parseSettlementJSON, SettlementJsonError } from '../proof-v2/finality/settlementjson.js';
import { verifyProofDocumentWithKinds } from '../proof-v2/finality/surface.js';
import { PORTABLE_FORMAT } from '../proof-v2/verify.js';

/** json: the whole answer. lines: the same for people. exit: the code of the program. */
export interface Told { json: unknown; lines: string[]; exit: number }

/** The execution on the target chain that a bundle carries: its finality section is judged against it. Without one that can be read, that section says that nothing was judged. */
function executionOf(bundle: any): { chain: bigint; settlement: ReturnType<typeof parseSettlementJSON>; source: string } | undefined {
  const part = bundle?.proof_components?.['5_execution_proof'];
  if (!/^[0-9]+$/.test(String(part?.chain_id))) return undefined;
  try {
    return { chain: BigInt(part.chain_id), settlement: parseSettlementJSON(JSON.stringify(part)), source: 'the execution in the bundle' };
  } catch (e) {
    if (e instanceof SettlementJsonError) return undefined;
    throw e;
  }
}

/** The layers of a portable document, as `verifyProofDocument` gives them. */
export async function judgeOld(file: any): Promise<Told> {
  const bundle = file?.format === PORTABLE_FORMAT ? undefined : (file?.bundle ?? file);
  const doc = bundle?.proof_v2 ?? file;
  if (doc === file && bundle?.proof_components) return { json: { overall: 'no_evidence' }, lines: ['The bundle carries no document that can be checked (proof_v2).'], exit: 2 };
  const settlement = executionOf(bundle);
  const v = await verifyProofDocumentWithKinds(doc, settlement ? { finality: { settlement } } : {});
  const { report: _, finality, ...json } = v;
  const lines = v.layers.map((l) => `${l.id}: ${l.verdict.replaceAll('_', ' ')}. ${l.title}${l.reason ? ` (${l.reason})` : ''}`);
  if (v.failure) lines.unshift(`Refused at ${v.failure.layer}: ${v.failure.message}`);
  if (v.overall === 'verified') lines.push(`Proven here: ${v.covers.join(', ')}. Not covered by this file: ${v.notCovered.join(', ')}.`, "Trusted: Accumulate's own validators, from the first set that is pinned in this verifier.");
  return { json: { ...json, finality: finality?.text }, lines, exit: v.overall === 'verified' ? 0 : v.overall === 'failed' ? 1 : 2 };
}
