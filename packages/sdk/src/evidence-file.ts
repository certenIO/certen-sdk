import { isZkev, PORTABLE_FORMAT, type ZkevAnswer, type ZkevOptions } from '@certen.io/proof-verify';
import { CertenError } from './errors.js';
import { judgeWithNodes, nodesOf, subjectOfFile, transactionHashOf, type FileSubject, type PaymentEvidenceVerdict, type VerifyPaymentEvidenceOptions } from './payment-evidence.js';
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
  /** The Accumulate transaction of the payment you ask about: its hash, or its `acc://<hash>@...` URL. Evidence of another one, however good, is refused (`other_payment`). */
  payment?: string;
}
export interface EvidenceFileVerdict extends ZkevAnswer {
  /** SHA-256 of the file, by which the gateway names it. */
  file_sha256: string;
  /** The payment and the leg that the file is about, and how many legs the payment has: what its transaction itself says. null: the file does not show it. */
  about: FileSubject | null;
}

/** Judges the evidence file of a kernel payment. Its verdict is that of `verifyZkevFile`; only a payment or a node that you name can make it a refusal. */
export async function verifyEvidenceFile(raw: Uint8Array, options: VerifyEvidenceFileOptions = {}): Promise<EvidenceFileVerdict> {
  const { payment, rpc, fetch, timeoutMs, ...judge } = options;
  const want = payment === undefined ? null : transactionHashOf(payment);
  if (payment !== undefined && want === null) throw new CertenError('certen: a payment is named by its Accumulate transaction hash, 64 hex digits, and not by an intent id: the file holds none', 0, 'INVALID_ARGUMENT');
  const file = readEvidenceFileKind(raw);
  if (file.kind !== 'kernel') throw new CertenError('certen: this is a CERTEN proof, and not the evidence file of a payment from a kernel account. Use verifyEvidence.', 0, 'NOT_A_KERNEL_PAYMENT');

  const nodes = await nodesOf({ ...(rpc ? { rpc } : {}), ...(fetch ? { fetch } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  const { v, said, contradiction } = await judgeWithNodes(raw, judge, (chain) => nodes.get(chain));
  // The verifier gives no action key while a part is missing (a state proof), and still has hashed the transaction: the right payment is then not established.
  const is = subjectOfFile(v, raw);
  const answer: EvidenceFileVerdict = { ...v, about: is, file_sha256: Array.from(sha256(raw), (x) => x.toString(16).padStart(2, '0')).join('') };
  const refuse = (reason: string, detail: string): EvidenceFileVerdict => ({
    ...answer, verdict: 'refused', reason, detail, intentProven: null, outcome: null, effects: null, trust: [], notShown: [], summary: [`Refused: ${reason}. ${detail}`],
  });
  if (v.verdict === 'refused') return file.json ? answer : { ...answer, detail: 'the file is not JSON', summary: ['Refused: the file is not JSON.'] };
  if (want !== null && is !== null && is.tx !== want) return refuse('other_payment', `The file is about Accumulate transaction ${is.tx}, not about ${want}.`);
  if (contradiction) return refuse('other_block', `${contradiction[0]!.toUpperCase()}${contradiction.slice(1)}.`);
  const idle = [...nodes.keys()].filter((chain) => chain !== is?.chain);
  const more = [...(want !== null && is === null ? ['The file does not show which payment it is about, so nothing says that it is the one you ask about.'] : []), ...(said ? [`Not compared: ${said}.`] : []), ...(idle.length > 0 ? [`Not asked: your node of chain ${idle.join(', ')}. The file is about chain ${is?.chain ?? '?'}.`] : [])];
  return { ...answer, summary: [...answer.summary, ...more] };
}

/**
 * The answer of `verifyEvidenceFile` in the shape of `verifyPaymentEvidence`. The leg is `verified` only when the outcome holds AND the approval of the
 * account's signers is shown; the payment only when that leg is all of it, by the number of legs that the file itself proves.
 */
export function paymentVerdictOfFile(v: EvidenceFileVerdict): PaymentEvidenceVerdict {
  const k = v.actionKey;
  const is = v.about;
  const state = v.verdict === 'refused' ? 'failed' as const : v.verdict === 'verified' && v.intentProven === true ? 'verified' as const : 'not_established' as const;
  const holds = state === 'verified';
  const count = v.verdict === 'refused' ? null : is?.legs ?? null;
  const reason = holds ? null : v.verdict === 'verified' ? 'the outcome holds, but the evidence does not show that the account\'s signers approved this payment' : `${v.reason}: ${v.detail}`;
  const others = Array.from({ length: count ?? 0 }, (_, i) => i).filter((i) => i !== is!.leg_index);
  return {
    overall: state === 'failed' ? 'failed' : holds && count === 1 ? 'verified' : 'partial',
    tx_hash: is?.tx ?? null, leg_count: count,
    legs: is ? [{
      leg_index: is.leg_index, chain_id: Number(is.chain), state, outcome: holds ? v.outcome?.status ?? null : null, target_tx: holds ? v.outcome?.transaction ?? null : null,
      account: k?.kernel ?? null, intent_proven: v.intentProven, basis: 'proof', finality_level: holds ? v.block.level as 1 | 2 | 3 : null, reason, summary: v.summary,
    }] : [],
    notes: [
      ...(is ? [] : v.summary),
      ...(count === null ? ['Only the leg of this file was checked. Whether the payment has further legs is not shown.'] : []),
      ...(others.length > 0 ? [`Only leg ${is!.leg_index} of ${count} was checked. Nothing is said here of leg ${others.join(', ')}.`] : []),
    ],
  };
}
