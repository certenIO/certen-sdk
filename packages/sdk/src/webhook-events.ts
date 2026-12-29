/**
 * The events the gateway pushes to a webhook endpoint, and the body each one carries.
 *
 * **Provenance.** Webhook events are pushed, not served, so they are not in `spec/openapi.json` and `agentgen` cannot check this file.
 * It is transcribed from the gateway's event registry (`src/webhooks/event-types.ts`), which is the gateway's own single source of
 * truth: dispatching an event whose name is not in that registry throws. If the gateway adds an event or a field, this file is behind
 * until someone copies it, so treat it as a convenience for the common case and not a closed list:
 *
 *   - `isWebhookEvent` narrows a received webhook to one of these, and is false for an event this SDK does not know.
 *   - A payload only ever grows (a field is added, never renamed; an incompatible change is a NEW event name), so a field missing
 *     from a type here is present at runtime, not absent.
 *
 * The body on the wire is the payload alone. There is no `{ event, data }` envelope — the event name travels in the
 * `X-Certen-Event` header, which the signature does NOT cover. See `ReceivedWebhook`.
 */

import type { KernelLegCorrection, StatedApprovers, StatedSlot, WebhookEndpoint } from './types.js';

export const WEBHOOK_EVENTS = {
  TransactionCompleted: 'transaction.completed',
  TransactionFailed: 'transaction.failed',
  /** The action executed on its chain and its proof is still being produced. Not a failure and not the end. */
  TransactionExecuted: 'transaction.executed',
  /** A leg of a payment from a kernel account was seen to run, and its evidence is not there yet: the outcome can still change. Not the end, and no reason to act as if it were paid. */
  TransactionEvidencePending: 'transaction.evidence_pending',
  /** The action executed and its proof can never be produced (an operator declared it, with the evidence). Terminal. */
  TransactionProofUnavailable: 'transaction.proof_unavailable',
  /** A payment from a kernel account ran, and an event that its contract call was to cause is not shown, or a storage slot that it was to set holds another value. The payment stays executed. */
  TransactionEffectNotShown: 'transaction.effect_not_shown',
  /** The evidence of a leg of a payment from a kernel account now shows who approved it, and CERTEN's separate verifier confirmed the names. It can come long after the outcome, and changes nothing of it. */
  TransactionApproversShown: 'transaction.approvers_shown',
  /** CERTEN does not take up a leg of a kernel payment for want of something that you can change: money, an active billing account, or an organisation that pays for the kernel account. No end. */
  TransactionWaiting: 'transaction.waiting',
  GovernanceCompleted: 'governance.completed',
  /** A transaction is NEWLY awaiting this organization's signature — the push signal that replaces polling `GET /v1/pending`. */
  InboxActionPending: 'inbox.action_pending',
  InboxActionSigned: 'inbox.action_signed',
  /** The ping sent on registration and by `webhooks.verify(id)`. Answer 2xx; there is nothing to act on. */
  WebhookVerify: 'webhook.verify',
  BillingPaymentReceived: 'billing.payment_received',
  BillingCharged: 'billing.charged',
  /** Spendable balance fell to the configured floor. Fired on the way DOWN, not at zero. */
  BillingBalanceLow: 'billing.balance_low',
  BillingDepositUnattributed: 'billing.deposit_unattributed',
  BillingCreditWarning: 'billing.credit_warning',
  BillingAccountSuspended: 'billing.account_suspended',
  BillingAccountReinstated: 'billing.account_reinstated',
  BillingTrialExpiring: 'billing.trial_expiring',
  /** A kernel account broke a rule that keeps it from being frozen or lost. Nobody can rescue one afterwards: act on `problems`. */
  KernelAccountAtRisk: 'kernel_account.at_risk',
  /** Every rule is kept again. */
  KernelAccountWell: 'kernel_account.well',
  /** Another organization now pays for a kernel account that yours registered before. If you know nothing of it, look at the key book of the payment account. */
  KernelPayerRegistered: 'kernel.payer_registered',
  /** The one that paid for such an account pays no longer: new payments of it wait until somebody registers it. */
  KernelPayerStopped: 'kernel.payer_stopped',
} as const;

export type WebhookEventName = typeof WEBHOOK_EVENTS[keyof typeof WEBHOOK_EVENTS];

const KNOWN: ReadonlySet<string> = new Set<string>(Object.values(WEBHOOK_EVENTS));

/** True when `name` is an event this SDK has a payload type for. A `false` is not an error: the gateway may be newer than the SDK. */
export function isKnownWebhookEvent(name: string | null | undefined): name is WebhookEventName {
  return typeof name === 'string' && KNOWN.has(name);
}

/** The header conditions an intent was created with. `null` when none were requested. */
export interface WebhookIntentHeader {
  additional_authorities?: string[] | null;
  expires_at?: string | null;
}

/**
 * The rules the gateway's daily check holds a kernel account to (api-gateway src/services/kernel/account-checks.ts `KERNEL_RULES`), and its own
 * `unreadable`: the account could not be read completely for a day. `accumulate_update` breaks no rule: it is a notice, that the account trusts only
 * verifiers from before the next update of Accumulate and must add the new ones before it. A problem of `kernel_account.at_risk` names one of them. A newer gateway may name
 * a rule this SDK does not list yet: the `message` says what to do either way.
 */
export const KERNEL_ACCOUNT_RULES = [
  'sponsor_key', 'not_a_data_account', 'own_authority', 'warm_up_write', 'chains_not_provable', 'length_not_provable', 'shared_key_book', 'shared_key', 'too_many_keys',
  'spare_control_key', 'partition_differs', 'partition_not_served', 'code_not_confirmed', 'verifier_missing', 'light_client_old', 'release_entry_missing', 'unreadable', 'accumulate_update',
] as const;

export type KernelAccountRule = typeof KERNEL_ACCOUNT_RULES[number];

const RULES: ReadonlySet<string> = new Set<string>(KERNEL_ACCOUNT_RULES);

/** True when `rule` is one this SDK lists. A `false` is not an error: the gateway may be newer than the SDK. */
export function isKernelAccountRule(rule: string | null | undefined): rule is KernelAccountRule {
  return typeof rule === 'string' && RULES.has(rule);
}

/** The whole list as it is now, not only what is new. */
export interface WebhookKernelAccount {
  chain: string;
  chain_id: number;
  kernel: string;
  /** The payment account and the control account on Accumulate. */
  account: string;
  control: string;
  /** Each broken rule (and the notice `accumulate_update`) by its name, with what to do. `about`: which of the two accounts, where each must keep the rule. Empty when it is well. */
  problems: Array<{ rule: KernelAccountRule | (string & {}); about?: string; message: string }>;
  checked_at: string;
}

/** A kernel account that your organization registered before, and that another one pays for now or no longer. The event does not say who. */
export interface WebhookKernelPayer {
  chain: string;
  chain_id: number;
  kernel: string;
  /** The payment account and the control account on Accumulate. */
  account: string;
  control: string;
  /** Your own last registration of the account, which is over. null: CERTEN deployed the account for you, and you never registered it. */
  registration_id: string | null;
  at: string;
}

/** On the event of a payment from a kernel account. */
export interface WebhookKernelPayment {
  execution_mode?: 'kernel' | (string & {});
  /** Some legs ran and some did not. */
  partial?: boolean;
  /**
   * This event replaces an earlier one: the outcome of a leg was corrected after the payment had ended, and this is the status that was told before (it may be the same as
   * now, with another transaction or block). Act on it as on a new outcome: what you did on the earlier event may be wrong. `legs[].corrections` says what held before.
   */
  corrected_from?: string;
  legs?: Array<Record<string, unknown> & { corrections?: KernelLegCorrection[] }>;
}

export interface WebhookEventPayloads {
  'transaction.completed': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    proof_id: string | null;
    proof_bundle_url: string | null;
    /** Present for an intent on several chains: every chain's proof, in the order the intent declares them. */
    proofs?: Array<{ chain_id: number; legs: number[]; proof_id: string | null; proof_bundle_url: string | null }>;
    /**
     * How completion was established. `proof_artifact`: the proof service holds a bundled proof (`proof_id` is set).
     * `execution_observed`: a measured cost event proves a target-chain leg landed (`proof_id` may be null — verify the receipt
     * yourself). `chain_receipt` is legacy and no longer emitted.
     */
    completion_basis: 'proof_artifact' | 'execution_observed' | 'chain_receipt' | 'kernel_outcome' | null;
    status: 'completed';
  } & WebhookIntentHeader & WebhookKernelPayment;
  'transaction.failed': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string | null;
    status: 'failed';
    reason: string;
    /**
     * A stable value (see `describeReasonCode`). A deadline-derived `expired` can be followed, within the gateway's recheck window,
     * by `transaction.completed` for the same intent: treat the later event as authoritative.
     */
    reason_code?: string | null;
    error_message?: string | null;
  } & WebhookIntentHeader & WebhookKernelPayment;
  'transaction.executed': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    status: 'executed';
    reason: string;
  } & WebhookIntentHeader & WebhookKernelPayment;
  /** Once for each leg and transaction, before `transaction.executed`. */
  'transaction.evidence_pending': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    status: 'processing';
    /** The leg that ran, and the transaction in which it was seen. */
    leg_index: number;
    chain_id: number;
    execute_tx: string;
    reason: string;
  } & WebhookIntentHeader & WebhookKernelPayment;
  /** Once for each leg, after `transaction.executed`: the receipt is read after the outcome. */
  'transaction.effect_not_shown': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    execution_mode: 'kernel';
    leg_index: number;
    chain_id: number;
    execute_tx: string;
    /** `unmet`: the event is not in the receipt, or a storage slot holds another value (`effects_why` is then `expected_state`). `unprovable`: the execution came inside a transaction of somebody else, who could have planted it. `effects_why` says more. */
    effects: 'unmet' | 'unprovable';
    effects_why: 'expected_state' | (string & {});
    /** With `effects_why` `expected_state`: each slot that holds another value than declared, with the value `found`. */
    expected_state?: StatedSlot[];
  };
  /** Once for each leg and evidence, and never for names that are not checked. */
  'transaction.approvers_shown': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    execution_mode: 'kernel';
    /** The status of the payment at that time, which this event does not change. */
    status: string;
    leg_index: number;
    chain_id: number;
    execute_tx: string | null;
    evidence_sha256: string;
    evidence_url: string;
    approvers: Extract<StatedApprovers, { state: 'checked' }>;
  };
  /** Once each time a leg comes to wait. It goes on by itself when that has changed, and ends with its window (`until`). */
  'transaction.waiting': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    execution_mode: 'kernel';
    /** The status of the payment, which this event does not change. */
    status: string;
    leg_index: number;
    chain_id: number;
    code: 'insufficient_funds' | 'account_suspended' | 'kernel_unregistered' | (string & {});
    message: string;
    /** The figures, for the organisation that pays only. */
    reason?: string;
    until: string;
  };
  'transaction.proof_unavailable': {
    intent_id: string;
    identity_id: string | null;
    tx_hash: string;
    status: 'completed_unproven';
    reason_code: 'execution_proof_unavailable';
    reason: string;
  } & WebhookIntentHeader;
  'governance.completed': {
    governance_op_id: string;
    operation_type: 'keypage_update' | 'keypage_create' | 'keybook_create' | 'account_auth_update' | 'data_account_create' | 'data_write';
    tx_hash: string;
  };
  'inbox.action_pending': {
    pending_action_id: string;
    identity_id: string;
    identity_url: string;
    tx_hash: string;
    /** `governance` | `transactions` | `unknown` */
    category: string;
    /** The Accumulate transaction type, e.g. `writeData`. */
    transaction_type: string | null;
    expires_at: string | null;
  };
  'inbox.action_signed': {
    pending_action_id: string | null;
    sign_request_id?: string;
    tx_hash: string;
    vote: string;
    signature_count: number;
    signing_mode?: 'provider' | 'external';
  };
  'webhook.verify': {
    challenge: string;
    endpoint_id: string;
  };
  // Money crosses the wire as fixed-6dp decimal STRINGS, never JSON numbers: a float round-trip can move a cent.
  'billing.payment_received': {
    payment_id: string | null;
    receipt_id: string;
    rail: string;
    amount_usd: string;
    balance_usd: string;
  };
  'billing.charged': {
    receipt_id: string;
    ref_type: string | null;
    ref_id: string | null;
    amount_usd: string;
    platform_fee_usd: string;
    gas_usd: string;
    balance_usd: string;
  };
  'billing.balance_low': {
    balance_usd: string;
    spendable_usd: string;
    threshold_usd: string;
  };
  'billing.deposit_unattributed': {
    payment_id: string;
    chain: string;
    tx_hash: string;
    from_address: string;
    amount_usd: string;
  };
  'billing.credit_warning': {
    drawn_usd: string;
    credit_limit_usd: string;
    remaining_usd: string;
    percent_used: number;
    suspends_at_usd: string;
    how_to_pay: { cli: string; portal: string };
  };
  'billing.account_suspended': {
    reason: string;
    drawn_usd: string;
    credit_limit_usd: string;
    restores_when: string;
    how_to_pay: { cli: string; portal: string };
  };
  'billing.account_reinstated': {
    available_usd: string;
    reason: string;
  };
  'billing.trial_expiring': {
    expires_at: string;
    days_remaining: number;
    credit_label: string | null;
    remaining_usd: string;
    how_to_continue: string;
  };
  'kernel_account.at_risk': WebhookKernelAccount;
  'kernel_account.well': WebhookKernelAccount;
  'kernel.payer_registered': WebhookKernelPayer & { /** Your organization paid for the account until now, and pays no longer. */ replaced: boolean };
  'kernel.payer_stopped': WebhookKernelPayer;
}

/**
 * Where a delivery stands, as the gateway records it (`webhook_deliveries.status` carries a CHECK constraint on exactly these four).
 *
 * Transcribed from the gateway like the events above, with one difference that matters: `GET /v1/webhooks/deliveries?status=` does
 * NOT validate its value. A status that is not one of these (a typo, the wrong case) is not an error there, it is an empty page, which
 * reads as "nothing has failed". `webhooks.deliveries({ status })` refuses an unknown one before it sends the request.
 *
 *   - `pending`   queued, or an attempt failed and a retry is scheduled (`last_error` says why that attempt failed).
 *   - `delivered` the endpoint answered 2xx.
 *   - `failed`    never attempted: no active destination, no usable secret, or the URL was refused by the outbound rules. Retrying
 *                 changes nothing until the endpoint is fixed; `last_error` names which.
 *   - `dlq`       every retry was used and the delivery was moved to the dead-letter queue (`dlq_at`). `webhooks.redeliver(id)`
 *                 queues it again.
 */
export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'delivered', 'failed', 'dlq'] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/** True for one of the four statuses a delivery can have. Case-sensitive, as the gateway's filter is. */
export function isWebhookDeliveryStatus(value: unknown): value is WebhookDeliveryStatus {
  return typeof value === 'string' && (WEBHOOK_DELIVERY_STATUSES as readonly string[]).includes(value);
}

/**
 * Whether an endpoint passed its verification ping, from whichever field the route that returned it carries: `verified` from `register`
 * and `verify`, `verified_at` from `list` and `update`. `undefined` means the response said neither, which is not the same as `false`
 * (reading `endpoint.verified` on a listed endpoint gives `undefined`, and `!undefined` called every verified endpoint unverified).
 */
export function webhookEndpointVerified(endpoint: Pick<WebhookEndpoint, 'verified' | 'verified_at'>): boolean | undefined {
  if (typeof endpoint.verified === 'boolean') return endpoint.verified;
  if (endpoint.verified_at !== undefined) return endpoint.verified_at !== null;
  return undefined;
}
