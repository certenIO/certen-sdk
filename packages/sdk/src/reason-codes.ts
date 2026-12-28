import type { TransactionReasonCode } from './types.js';

/**
 * One sentence per `reason_code`, fit to show a person.
 *
 * A `Record` over the union rather than a switch with a default, so adding a value to
 * `TransactionReasonCode` without describing it is a compile error.
 *
 * Held, denied and expired are three different outcomes and are worded so they cannot be confused:
 * a denial is a party saying no, an expiry is a deadline passing with signatures still missing.
 */
export const REASON_CODE_DESCRIPTIONS: Readonly<Record<TransactionReasonCode, string>> = {
  target_reverted:
    'The destination contract rejected the call. CERTEN completed its part; retrying the identical call reverts again.',
  policy_denied:
    'An authority that has to approve it voted no. Nothing executed.',
  network_failed:
    'The network failed the transaction. Nothing is known to have executed.',
  post_submission_timeout:
    'The transaction was submitted but no outcome was observed in time. Check the destination chain before retrying.',
  pre_submission_error:
    'The intent failed before it was submitted. Nothing executed.',
  expired:
    'The deadline (expires_at) passed before every required signature arrived. Nothing executed and no fee or gas was charged.',
  expectation_unmet:
    'The call executed but the events it committed to (expectedEvents) are missing from the destination receipt. This is not a success.',
  validator_refused:
    'The validators refused the intent as it is written. Nothing executed.',
  validator_unprocessed:
    'The validators could not process the intent. Nothing executed and nothing is charged.',
  validator_expired:
    'No leg of the payment can run any more: its window passed, or its kernel changed, before it ran. Nothing executed and nothing is charged.',
  proof_not_made:
    'The window of the payment passed because CERTEN could not make its proof. Nothing executed and nothing is charged.',
  not_paid_for:
    'The window of the payment passed while it waited for its payer: not enough balance, a billing account that is not active, or a kernel account that nobody pays for. Nothing executed and nothing is charged.',
  proof_history_unavailable:
    'The Accumulate node that was read no longer has what the proof needs. Nothing executed and nothing is charged. A new intent can work.',
  generation_retired:
    'Only the former CERTEN validators could settle this kind of payment, and they were stopped. Nothing executed and nothing is charged. Pay from a kernel account.',
  relayer_exhausted:
    'CERTEN could not pay for the work on the chain. That is not a fault of the intent.',
  expectation_unverifiable:
    'The events that the call committed to (expectedEvents) could not be read in time. Check the destination chain before retrying.',
  chain_settlement_failed:
    'A chain of the intent did not settle. Another one may have: check the destination chains before retrying.',
  validator_failed_unclassified:
    'The validators failed the intent and recorded no reason. Check the destination chain before retrying.',
  execution_proof_unavailable:
    'The action executed, and its proof can never be produced.',
};

export function isTransactionReasonCode(code: unknown): code is TransactionReasonCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(REASON_CODE_DESCRIPTIONS, code);
}

/** A readable line for any `reason_code`, including one this SDK release does not know. */
export function describeReasonCode(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  return isTransactionReasonCode(code)
    ? REASON_CODE_DESCRIPTIONS[code]
    : `The gateway reported reason "${code}", which this SDK version does not recognise.`;
}
