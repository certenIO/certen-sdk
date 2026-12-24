import { isZkev, PORTABLE_FORMAT, type ZkevAnswer, type ZkevOptions } from '@certen.io/proof-verify';
import { CertenError } from './errors.js';
import { judgeWithNodes, nodesOf, type PaymentEvidenceVerdict, type VerifyPaymentEvidenceOptions } from './payment-evidence.js';
import { sha256 } from './sha256.js';

/**
 * One evidence file, as the web app, a share link or the gateway gives it: the evidence of one leg of a payment from a kernel account (`zkev/1`, or the
 * container `zkev-file/1`), judged from its bytes by `@certen.io/proof-verify`, as the program `certen-verify` judges it. No server is asked, except nodes that
 * the caller names.
 */
export type EvidenceFile = { kind: 'kernel'; /** false: it names the format, but it is damaged, and will be refused */ json: boolean } | { kind: 'proof'; document: Record<string, unknown> };

const PROOF_MARKS = ['proof_v2', 'proof_components', 'bundle', 'bundle_id', 'bundle_version', 'verified', 'data'];
const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** What a file is, before anything in it is judged. Throws `EVIDENCE_FILE_UNKNOWN` for a file that is none, and `UNREADABLE_BUNDLE` for one that is not JSON. */
export function readEvidenceFileKind(raw: Uint8Array): EvidenceFile {
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A damaged evidence file is refused by the verifier as what it is. The error never quotes the file, which may be anything.
    if (/"zkev(-file)?\/1"/.test(text)) return { kind: 'kernel', json: false };
    throw new CertenError('certen: the file is not JSON. A binary bundle cannot be checked locally.', 0, 'UNREADABLE_BUNDLE');
  }
  if (isZkev(parsed)) return { kind: 'kernel', json: true };
  const doc = record(parsed);
  const format = typeof doc?.format === 'string' ? doc.format : '';
  if (doc && (format.startsWith(PORTABLE_FORMAT.replace(/\d+$/, '')) || PROOF_MARKS.some((k) => k in doc))) return { kind: 'proof', document: doc };

  const unknown = (what: string) => new CertenError(`certen: ${what}`, 0, 'EVIDENCE_FILE_UNKNOWN');
  const list = record(doc?.evidence) ?? doc;
  if (Array.isArray(list?.evm_legs) || Array.isArray(list?.legs)) throw unknown('this is the list of the evidence files of a payment, and not one of the files. Nothing was checked.');
  if (format.startsWith('certen-mn-') || record(record(doc?.core)?.actionKey)?.network !== undefined) {
    throw unknown('this is one of the several files that prove a leg on Midnight, and one alone proves nothing. Check the payment by its share link, with the attestors\' release that you trust.');
  }
  throw unknown('the file is neither the evidence file of a payment from a kernel account nor a CERTEN proof. Nothing was checked.');
}

export interface VerifyEvidenceFileOptions extends ZkevOptions, Pick<VerifyPaymentEvidenceOptions, 'rpc' | 'fetch' | 'timeoutMs'> {
  /** The Accumulate transaction of the payment you ask about. Evidence of another one, however good, is refused (`other_payment`). */
  payment?: string;
}
export interface EvidenceFileVerdict extends ZkevAnswer {
  /** SHA-256 of the file, by which the gateway names it. */
  file_sha256: string;
}

/** Judges the evidence file of a kernel payment. Its verdict is that of `verifyZkevFile`; only a payment or a node that you name can make it a refusal. */
export async function verifyEvidenceFile(raw: Uint8Array, options: VerifyEvidenceFileOptions = {}): Promise<EvidenceFileVerdict> {
  const { payment, rpc, fetch, timeoutMs, ...judge } = options;
  const want = payment === undefined ? null : /^(?:0x)?([0-9a-f]{64})$/i.exec(payment)?.[1]?.toLowerCase();
  if (want === undefined) throw new CertenError('certen: a payment is named by its Accumulate transaction hash, 64 hex digits', 0, 'INVALID_ARGUMENT');
  const file = readEvidenceFileKind(raw);
  if (file.kind !== 'kernel') throw new CertenError('certen: this is a CERTEN proof, and not the evidence file of a payment from a kernel account. Use verifyEvidence.', 0, 'NOT_A_KERNEL_PAYMENT');

  const nodes = await nodesOf({ ...(rpc ? { rpc } : {}), ...(fetch ? { fetch } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  const { v, said, contradiction } = await judgeWithNodes(raw, judge, (chain) => nodes.get(chain));
  const answer: EvidenceFileVerdict = { ...v, file_sha256: Array.from(sha256(raw), (x) => x.toString(16).padStart(2, '0')).join('') };
  const refuse = (reason: string, detail: string): EvidenceFileVerdict => ({
    ...answer, verdict: 'refused', reason, detail, intentProven: null, outcome: null, effects: null, trust: [], notShown: [], summary: [`Refused: ${reason}. ${detail}`],
  });
  if (v.verdict === 'refused') return file.json ? answer : { ...answer, detail: 'the file is not JSON', summary: ['Refused: the file is not JSON.'] };
  const about = v.actionKey?.txHash.toLowerCase().replace(/^0x/, '');
  if (want !== null && about !== want) return refuse('other_payment', `The file is about Accumulate transaction ${about ?? '(none shown)'}, not about ${want}.`);
  if (contradiction) return refuse('other_block', `${contradiction[0]!.toUpperCase()}${contradiction.slice(1)}.`);
  const idle = [...nodes.keys()].filter((chain) => chain !== v.actionKey?.chainId);
  const more = [...(said ? [`Not compared: ${said}.`] : []), ...(idle.length > 0 ? [`Not asked: your node of chain ${idle.join(', ')}. The file is about chain ${v.actionKey?.chainId ?? '?'}.`] : [])];
  return { ...answer, summary: [...answer.summary, ...more] };
}

/** The answer on a file in the shape of `verifyPaymentEvidence`: `verified` only when the outcome holds AND the approval of the account's signers is shown. */
export function paymentVerdictOfFile(v: EvidenceFileVerdict): PaymentEvidenceVerdict {
  const k = v.actionKey;
  const state = v.verdict === 'refused' ? 'failed' as const : v.verdict === 'verified' && v.intentProven === true ? 'verified' as const : 'not_established' as const;
  const whole = state === 'verified';
  const reason = whole ? null : v.verdict === 'verified' ? 'the outcome holds, but the evidence does not show that the account\'s signers approved this payment' : `${v.reason}: ${v.detail}`;
  return {
    overall: state === 'not_established' ? 'partial' : state,
    tx_hash: k ? k.txHash.toLowerCase().replace(/^0x/, '') : null,
    leg_count: null,
    legs: k ? [{
      leg_index: k.legIndex, chain_id: Number(k.chainId), state, outcome: whole ? v.outcome?.status ?? null : null, target_tx: whole ? v.outcome?.transaction ?? null : null,
      account: k.kernel, intent_proven: v.intentProven, basis: 'proof', finality_level: whole ? v.block.level as 1 | 2 | 3 : null, reason, summary: v.summary,
    }] : [],
    notes: [...(k ? [] : v.summary), 'Only the leg of this file was checked. Whether the payment has further legs is not shown.'],
  };
}
