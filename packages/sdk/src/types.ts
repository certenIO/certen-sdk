import type { KernelAccountRule } from './webhook-events.js';
import type { ClaimFields } from './resources/execute.js';

// ---- Client Options ----

/**
 * How this client authenticates. Exactly one of these three is needed.
 *
 * An API key is minted by a human in a portal or by approving a device — correct for a developer at
 * a terminal, and a dead end for anything unattended. OAuth client credentials are the machine
 * path: a human creates the client ONCE, and every process holding its id and secret authenticates
 * itself from then on, with no browser and nobody to wake up.
 */
export interface CertenClientOptions {
  /** A key from the portal or `certen login`. */
  apiKey?: string;
  /**
   * An OAuth2 access token you already hold. Sent as `Authorization: Bearer`.
   *
   * Expires in an hour and is NOT refreshed for you — pass `clientId`/`clientSecret` instead unless
   * you are managing the lifecycle yourself.
   */
  accessToken?: string;
  /**
   * OAuth2 client credentials. **The unattended path.**
   *
   * The client mints its own access token on first use and re-mints before expiry, so a long-lived
   * process keeps working without anyone touching it. The secret never leaves this machine — only
   * short-lived tokens go on the wire — and revoking the client kills every token it issued.
   *
   * Create one with `certen oauth-clients create --scopes …`, or `client.oauthClients.create()`.
   */
  clientId?: string;
  clientSecret?: string;
  /** Narrow what the minted token may do, within what the client was granted. */
  scope?: string;
  baseUrl?: string;
  /**
   * Per-request timeout in ms. Default 30_000.
   *
   * This was hardcoded, and the ceiling was reachable in normal use: `execute.proof()` falls back to
   * fetching the Accumulate merkle receipt, which can take longer than 30s on a busy network — so the
   * call failed as `NETWORK_ERROR` with no way for the caller to allow more time. Raise it when you
   * are on a slow link or fetching proofs.
   *
   * This bounds a SINGLE HTTP request, not `execute.wait()`, which polls to its own `timeoutMs`
   * budget (default 360s).
   */
  timeoutMs?: number;
}

// ---- Identity ----

export interface CreateIdentityParams {
  name: string;
  /**
   * SEND THIS. An identity registered with only a `publicKeyHash` cannot sign — create accepts it and every
   * later signing call rejects it, leaving an identity that consumes quota and can never be used.
   * `identity.update()` repairs one if the hash matches.
   */
  publicKey?: string;
  publicKeyHash?: string;
  chains?: string[];
  credits?: number;
  signingMode?: 'external' | 'provider';
  /**
   * Provider configuration — an OBJECT.
   *
   * This was declared `string` while the endpoint's schema is `{ type: 'object' }`, so passing a
   * provider name rejected with a 400 pointing at a field the caller believed they had set
   * correctly. Open-ended because the schema is `additionalProperties: true`.
   */
  signingProvider?: Record<string, unknown>;
  idempotencyKey?: string;
  // No `webhookUrl`: POST /v1/identity does not accept one. Fastify strips unknown properties, so passing
  // it was a silent no-op. Set it with `identity.update()`, which does accept it.
}

/**
 * RESPONSE TYPES ARE snake_case, BECAUSE THE API IS.
 *
 * These interfaces used to be camelCase while the resources did `return data` with no
 * transformation, so every declared response field was `undefined` at runtime. The mismatch was
 * invisible: TypeScript reported `intentId: string`, the value was `undefined`, and the failure
 * surfaced somewhere else entirely as a missing id. `execute.ts` was written against the real
 * shape and reads snake_case directly, which is why the one flow that had been exercised
 * end-to-end worked while the typed resources did not.
 *
 * Verified against the live OpenAPI spec and real responses on 2026-07-31. Request parameter
 * types stay camelCase — those are this SDK's own surface, and the resources map them to
 * snake_case on the way out.
 */
export interface ChainAccount {
  chain_id: string;
  address: string;
  status: string;
}

export interface Identity {
  id: string;
  adi_url: string;
  book_url: string | null;
  key_page_url: string | null;
  status: string;
  /**
   * Is this identity's key actually on its on-chain key page?
   *
   * `null` means the key page could not be read — **unknown, not usable**. Never treat null as a
   * soft yes; an Accumulate outage is exactly when a caller most needs to be told "I don't know".
   *
   * Before 0.5.0 the gateway derived this from a database column (whether a `public_key` had been
   * supplied), so it read `true` from the moment the identity row existed — including for an
   * identity whose provisioning had failed halfway and whose on-chain key page was held by the
   * CERTEN sponsor key rather than the customer's. It reported the reassuring answer on the one
   * failure where the distinction matters. It now reflects the chain.
   */
  can_sign?: boolean | null;
  error_message?: string | null;
  credit_balance: number;
  chain_accounts: ChainAccount[];
  /** Kernel accounts ordered for this identity. No address before a contract is there and checked. */
  kernels?: IdentityKernel[];
  created_at: string;
}

/**
 * What the identity endpoints return: the identity's own fields, plus the joined sub-resources.
 *
 * `extends Identity` rather than `{ identity: Identity }`. The gateway used to nest the identity
 * under an `identity` key on create, read and update, which made those the odd ones out —
 * `GET /v1/transaction/{id}` returns its fields bare and nests only the joined `proof`, and most of
 * the surface does the same. Two shapes for one idea meant a caller had to memorise which reads
 * were wrapped and which were bare, with no rule available to learn.
 *
 * Flattened in the gateway's 2026-08 break, taken while there were no external integrators — the
 * only moment it is cheap. `governance`, `balances` and `pending` stay nested, because that IS the
 * convention: a response carries its own fields bare and names anything joined onto it.
 *
 * **Migrating:** `result.identity.id` becomes `result.id`. If you need the identity alone, it is
 * structurally the same object — `const identity: Identity = result`.
 */
export interface IdentityResponse extends Identity {
  signing_mode?: string;
  signing_provider?: unknown;
  /** Only on create, and only once — the URL stops working after it is read. */
  mnemonic_retrieval?: { url: string; expires_in: number };
  /** Where to poll. Only on create. */
  status_url?: string;
  /**
   * How to wait, published by the gateway so no client has to invent a cadence. Only on create.
   *
   * `first_poll_after_seconds` is the one that matters: provisioning is a chain of Accumulate
   * transactions that each wait for the previous to anchor, so polling before then only spends
   * requests. `createAndWait()` honours this automatically.
   */
  polling?: {
    first_poll_after_seconds: number;
    interval_seconds: number;
    estimated_ready_in_seconds: number;
    terminal_states: string[];
  };
  warning?: string;
  /**
   * Free-form: the gateway serializes this subtree with mixed casing (`key_books` holds
   * `keyBookUrl`, `keyPages`, `signers[].keyAddress`) and `publicKeyHash` arrives as a
   * JSON-serialized Node Buffer. Typing it precisely would encode a shape that is itself a bug.
   */
  governance?: {
    authorities: number;
    total_signers: number;
    key_books: unknown[];
  };
  balances?: {
    chain_id: string;
    address: string;
    token: string;
    balance: string;
  }[];
  pending?: {
    total: number;
    urgent: number;
    governance: number;
    transactions: number;
  };
}

export interface DeleteIdentityResponse {
  deleted: boolean;
  id: string;
  adi_url: string;
  note?: string;
}

export interface UpdateIdentityParams {
  linkChains?: string[];
  unlinkChains?: string[];
  webhookUrl?: string;
  /** Repairs an identity created with only a `publicKeyHash`. The hash must match. */
  publicKey?: string;
}

/** @deprecated There is no identity list endpoint — `GET /v1/identities` does not exist. */
export interface ListIdentitiesParams {
  limit?: number;
  offset?: number;
}

// ---- Transaction ----

/**
 * A transaction intent. Two accepted shapes:
 *
 *  - a single native transfer: `{ fromChain, toChain, amount, fromAddress, toAddress, tokenSymbol }`
 *  - multi-leg / contract call: `{ adiUrl, legs: [...] }`, with `contractCall` on a leg for an arbitrary
 *    authorized function call
 *
 * Left open (`[k: string]: unknown`) deliberately: the gateway's own schema is `additionalProperties: true`
 * here, and a narrower type in the SDK than on the server would reject payloads the API accepts.
 */
/**
 * How the proof cycle is scheduled. A payment from a kernel account is always `on_demand`. It changes WHEN the proof is produced, never what it proves.
 *
 * - `on_demand` (default) — starts immediately. It takes minutes, not seconds, so poll rather than hold a request open.
 * - `on_cadence` — batched with other proofs. Cheaper per proof, higher latency.
 *   Use it for bulk settlement where nobody is watching the clock.
 *
 * A union rather than `string` because the two values are the whole vocabulary, and a typo previously
 * passed the gateway's validation and failed downstream in the proof service, far from its cause.
 */
export type ProofClass = 'on_demand' | 'on_cadence';

export interface TransactionIntent {
  [k: string]: unknown;
}

/**
 * Per-deployment CERTEN contract addresses, keyed by role.
 *
 * Open-ended because the gateway's schema is `additionalProperties: true` — a narrower type here
 * than on the server would reject payloads the API accepts.
 */
export interface ContractAddresses {
  anchor?: string;
  anchorV2?: string;
  abstractAccount?: string;
  entryPoint?: string;
  factory?: string;
  [k: string]: unknown;
}

export interface ContractCall {
  target: string;
  functionSignature: string;
  /** Native wei forwarded with the call. Default "0". A string, because wei past 2^53 loses precision. */
  value?: string;
  args?: unknown[];
  /**
   * Events the call must emit. A call from a kernel account needs at least one (`EFFECT_REQUIRED` without it): it is `executed` when it ran, and `effects` of the
   * leg says afterwards whether the events were there. `eventTopic('Paid(bytes32,address)')` makes the `topic0`.
   */
  expectedEvents?: Array<{ contract: string; topic0: string; dataHash?: string }>;
  /**
   * Storage slots that must hold a value after the block in which the call ran (20, 32 and 32 bytes as hex). In a kernel payment: beside at least one event, at most 16 on
   * one chain, each once. The leg says in `expected_state` what became of each; the payment is `executed` either way.
   */
  expectedState?: Array<{ account: string; slot: string; value: string }>;
}

export interface TransactionLeg {
  legId?: string;
  chain?: string;
  chainId?: number;
  fromAddress?: string;
  toAddress?: string;
  amount?: string;
  contractCall?: ContractCall;
  [k: string]: unknown;
}

/**
 * How an intent runs. `kernel`: as one entry in the data account of a kernel account, which your key signs. A chain's legs run together or not
 * at all, each chain on its own. The accounts must be deployed, and registered with `POST /v1/kernel-accounts` for CERTEN to run the payment.
 */
export type TransactionExecution = 'kernel';

/** What a kernel payment says about itself beside the signing data. A warning never stops it. */
export interface KernelPaymentWarning { code: string; message: string }

export interface CreateTransactionParams {
  /** `kernel` is what the hosted gateway takes; without it the payment is in the format of before 2026-12-26, which that gateway refuses (`LEGACY_INTAKE_CLOSED`). A kernel payment states its transfers as `legs`, in whole units. */
  execution?: TransactionExecution;
  identityId: string;
  /**
   * REQUIRED by the API. A payment from a kernel account can name in it what it is made under: `grantRef`, `mandateRef`, `policyHash`, `exceptionRequested`
   * (`ClaimFields` says what each means).
   */
  intent: TransactionIntent;
  /** Whom the payment is for or about, e.g. an agent. Needs `intent.grantRef`. */
  subject?: ClaimFields['subject'];
  /**
   * Per-deployment contract addresses. An OBJECT keyed by role, not a list.
   *
   * This was declared as `string[]`, and `execute.contractCall` sent `[target]`. The endpoint
   * requires an object and rejects an array outright — `/contract_addresses must be object` — so
   * every call carrying it failed with a 400 that named a field the caller never set by hand.
   * The gateway applies sensible defaults when it is omitted, which is why omitting it works and
   * is the right default.
   *
   * Only set this to point at a non-standard deployment of the CERTEN contracts.
   */
  contractAddresses?: ContractAddresses;
  proofClass?: ProofClass;
  /** Which key PAGE signs, e.g. `acc://org.acme/book/2`. Must be in the same book. */
  signerKeyPage?: string;
  /** Which SEAT on the page signs, 64 hex. Defaults to the identity's bound key. */
  signerPublicKey?: string;
  /** Extra header authorities (`acc://` key books, at most 8): each must approve this one payment too. See `HeaderFields`. */
  additionalAuthorities?: string[];
  /** Accumulate deadline. See `HeaderFields.expiresAt`. */
  expiresAt?: string | Date;
  idempotencyKey?: string;
}

/**
 * Optional transaction-header fields accepted by every intent-opening call.
 *
 * Sent as `additional_authorities` and `expires_at`.
 */
export interface HeaderFields {
  /**
   * Key books (`acc://…`, at most 8) added to the Accumulate transaction header as authorities that
   * must also sign. Lowercased and de-duplicated before sending.
   *
   * Each must approve this one payment too, also one from a kernel account. For that a gateway whose proofs
   * cannot carry them yet refuses it (422 `KERNEL_AUTHORITIES_ON_ACCOUNT`). To make every payment wait for a
   * key book, add it to the payment account (`<adi>/kernel`). A gateway whose
   * operator has opted out (`INTENT_HEADER_AUTHORITIES=reject`) refuses it for every payment with HTTP 422
   * `HEADER_AUTHORITY_NOT_EXECUTABLE` (`CertenHeaderAuthorityNotExecutableError`).
   */
  additionalAuthorities?: string[];
  /**
   * Deadline for the Accumulate transaction: a `Date`, or an RFC 3339 string with an offset. Must be
   * 90 s to 7 days from now (the gateway's window is 60 s to 7 days; the SDK keeps a margin). If signatures are still missing when it passes, the intent ends
   * `failed` with `reason_code: expired` and nothing executes, so no gas is spent. `expiresIn('30m')`
   * builds one.
   */
  expiresAt?: string | Date;
}

/**
 * Why an intent ended where it did — `TransactionResponse.reason_code`.
 *
 * - `target_reverted` — CERTEN did everything; the destination contract rejected the call. A
 *   business outcome: retrying the identical call reverts again.
 * - `policy_denied` — a required policy seat refused to sign.
 * - `network_failed` — Accumulate or the execution network failed the transaction.
 * - `post_submission_timeout` — submitted, but no outcome was observed in time.
 * - `pre_submission_error` — the intent failed before it reached the network.
 * - `expired` — the Accumulate deadline (`expires_at`) passed before every signature arrived.
 *   Nothing executed; no fee or gas is charged.
 * - `expectation_unmet` — the call executed, but events it committed to (`expectedEvents`) are
 *   missing from the destination receipt. It is NOT a success.
 *
 * The response type also admits other strings: the gateway may add a value before this SDK knows
 * it, and treating an unknown reason as impossible would be the wrong failure.
 */
export type TransactionReasonCode =
  | 'target_reverted'
  | 'policy_denied'
  | 'network_failed'
  | 'post_submission_timeout'
  | 'pre_submission_error'
  | 'expired'
  | 'expectation_unmet'
  | 'validator_refused'
  | 'validator_unprocessed'
  | 'validator_expired'
  | 'proof_not_made'
  | 'not_paid_for'
  | 'proof_history_unavailable'
  | 'generation_retired'
  | 'relayer_exhausted'
  | 'expectation_unverifiable'
  | 'chain_settlement_failed'
  | 'validator_failed_unclassified'
  | 'execution_proof_unavailable';

/**
 * What a `completed` intent's success rests on.
 *
 * - `proof_artifact` — the proof service returned an indexed CERTEN proof artifact.
 * - `execution_observed` — execution was measured on the destination chain. For a contract call the
 *   gateway also checked the committed `expectedEvents` against the destination receipt; a mismatch
 *   ends `failed/expectation_unmet` instead of completing.
 *
 * Other strings are admitted for rows written by an older gateway.
 */
/**
 * What a `completed` status rests on. `proof_artifact`: the validators produced an indexed proof
 * (`proof_id`). `execution_observed`: the gateway observed the destination-chain settlement.
 * `chain_receipt` appears only on legacy rows. Treat an unknown value as "completed" and read
 * `proof_id` rather than branching on it.
 */
export type CompletionBasis = 'proof_artifact' | 'execution_observed' | 'chain_receipt';

/**
 * Present on a read that looked the proof id up because it was not yet recorded. A null `proof_id`
 * with `unavailable` is NOT "not anchored yet": the proof service failed to answer.
 */
export interface ProofLookup {
  state: 'resolved' | 'not_found' | 'unavailable';
  /** The proof service's HTTP status; null when it was unreachable. */
  status?: number | null;
  reason?: string;
}

/** One chain member's proof, as the validators recorded it. */
export interface ChainMemberProof {
  chain_id: number;
  /** For an intent on several chains: the indices of its request legs on this chain. */
  legs?: number[];
  proof_id: string;
  proof_bundle_url?: string | null;
  write_back_tx?: string | null;
}

/**
 * How far one proof of `TransactionResponse.proofs` has been carried toward finality on its own chain, AS THE VALIDATORS RECORDED IT (PROOF_V2 section 7).
 * The gateway never says `verified`: check it offline with `verifyEvidence` or `@certen.io/proof-verify`.
 */
export interface ProofFinality {
  /** `recorded`; `unavailable` (the proof service did not answer in time or answered something else: see `reason`, `status`, `detail`); or `chain_unsupported`. */
  state: 'recorded' | 'unavailable' | 'chain_unsupported' | (string & {});
  proof_id?: string;
  chain_id?: number;
  /** For an intent on several chains: the indices of its request legs on this chain. */
  legs?: number[];
  /** The highest level the validators hold evidence for. */
  level?: 'included' | 'l1_posted' | 'finalized' | (string & {});
  /** Each level's own state (`present`, `pending`, `unavailable`, `refused`, `not_applicable`, `not_judged`), as the builder stated it. */
  levels?: Record<string, unknown>;
  /** The level above `level` still being worked toward; null when there is none. */
  next_level?: 'l1_posted' | 'finalized' | null;
  /** When the builder expects `next_level`, if it said. */
  eta?: string | null;
  /** What `level` proves on this chain, and nothing more. */
  statement?: string;
  statement_source?: string;
  note?: string;
  leg?: Record<string, unknown> | null;
  reason?: string;
  status?: number | null;
  detail?: string;
}

export type ValidatorState =
  | 'not_discovered' | 'in_progress' | 'awaiting_signatures' | 'settling' | 'settled' | 'refused'
  | 'failed' | 'unavailable' | 'executed_proof_pending' | 'executed_proof_unavailable';

/** One chain member as the validators recorded it. */
export interface ValidatorMember {
  chain_id: number;
  recorded?: boolean;
  settlement?: 'settled' | 'reverted' | 'unobserved' | 'none' | null;
  proof_cycle?: 'written' | 'failed' | 'proof_pending' | 'proof_unavailable' | 'refused' | null;
  settlement_tx?: string | null;
  write_back_tx?: string | null;
  proof_id?: string | null;
  proof_bundle_url?: string | null;
  effects_proven?: boolean | null;
}

/** What the CERTEN validators recorded for an intent, followed until it is final. */
export interface ValidatorView {
  state: ValidatorState;
  /** When the validators entered this state, RFC 3339. */
  since?: string;
  /** Delivered on Accumulate and not discovered by the validators within the overdue window. */
  overdue?: boolean;
  /** Every chain member; null when the validators reported none. */
  members?: ValidatorMember[] | null;
  /** Set when the validators' final outcome contradicts how the gateway ended the intent. */
  disagreement?: { what: string; since?: string } | null;
}

/** @deprecated The flat shape this described was never accepted by POST /v1/transaction. Use `intent`. */
export interface LegacyFlatTransactionParams {
  identityId: string;
  type: string;
  to: string;
  amount: string;
  token?: string;
  chain?: string;
  memo?: string;
  idempotencyKey?: string;
}

/**
 * Signing data from `POST /v1/transaction` — a NEW intent.
 *
 * Distinct from `SignRequestSigningData` below, which is what `POST /v1/sign` returns for an
 * EXISTING transaction. They carry the bytes to sign under different names, and a single
 * `SigningData` type covering both is what let the wrong field name go unnoticed. Read
 * `hash_to_sign` here and `data_for_signature` there, or use `execute.*`, which handles it.
 */
export interface IntentSigningData {
  request_id?: string;
  transaction_hash?: string;
  /** Sign the RAW BYTES of this hex. Do not hash it again; do not sign its ASCII. */
  hash_to_sign: string;
  /** Only for a change of who controls a kernel account: what it voids, as the gateway knows it. It is not part of what is signed. `describeControlVoids` says it in words. */
  control_voids?: ControlVoids | ControlVoidsUnread;
}

/**
 * What a change of who controls a kernel account takes away: every payment that was signed before and has not run, and every digest that the account approved before. The gateway
 * lists the payments that it knows of; what another organisation prepared and did not send is not among them.
 */
export interface ControlVoids {
  as_of: string;
  chain_id: number;
  kernel: string;
  payments: Array<{ tx_hash: string }>;
  /** Digests approved for EIP-1271 (an order, a permit). All are void, and nobody keeps a list. Absent for Midnight, which has none. */
  approvals?: { voided: 'all'; listed: false };
  message: string;
}
/** The gateway could not read what the transaction writes, or the kernel account is none of your organisation's. This is not an empty list. */
export interface ControlVoidsUnread { listed: false; message: string }

/** Signing data from `POST /v1/sign` — co-signing something that already exists. */
export interface SignRequestSigningData {
  /** Same contract as `hash_to_sign`, different name. See `IntentSigningData`. */
  data_for_signature: string;
  transaction_hash?: string;
  signer_url?: string;
  signer_version?: number;
  timestamp?: number;
  /** Only for a change of who controls a kernel account: what it voids, as the gateway knows it. `checkCosigning` says it in the text of its summary. */
  control_voids?: ControlVoids | ControlVoidsUnread;
}

/** Response to `POST /v1/transaction` — the intent was opened, not executed. */
export interface CreateTransactionResponse {
  intent_id: string;
  status: string;
  /** `external` (you hold the key) or `provider` (the gateway signs). */
  signing_mode?: 'external' | 'provider';
  /** Absent in provider mode — there is nothing for you to sign. */
  signing_data?: IntentSigningData;
  submit_url?: string | null;
  /**
   * Null on an idempotent replay of an intent that has not been submitted yet — the echo carries
   * the stored row, and these columns are null until the transaction reaches Accumulate.
   */
  tx_hash?: string | null;
  proof_id?: string | null;
  /** True when this is an idempotent replay echoing the original intent. */
  idempotent?: boolean;
  /** `kernel` for a kernel payment; the members below come with it. */
  execution?: TransactionExecution | (string & {});
  /** Kernel payment: the data account that is written. */
  account?: string;
  /** Kernel payment: one entry for each chain. For showing only; what is signed is read from the entry itself. */
  kernel_legs?: Array<Record<string, unknown>>;
  warnings?: KernelPaymentWarning[];
  expires_at?: string | null;
}

/**
 * Response to `GET /v1/transaction/{id}`.
 *
 * The `| null` on several fields is not defensive typing. The gateway declared them
 * `type: 'string'` in its response schema, and fast-json-stringify coerces a null to `""` rather
 * than rejecting it — so a transaction with no proof reported `proof_id: ""`, on all 205 intents in
 * the production table. The gateway now declares those fields nullable and returns a real null, and
 * these types say so. A caller writing `tx.proof_id != null` gets the right answer on both, which
 * was not true of `""`.
 */
/** One correction of a leg, as the gateway lists it: another outcome holds since then. `was` is what held before, and `told` what this API had said, or null. */
export interface KernelLegCorrection {
  number: number;
  was: Record<string, unknown>;
  told?: Record<string, unknown> | null;
  /** A person ruled: no block was replaced. */
  ruled?: true;
  replaced_block: { number: number; hash: string; found_hash: string };
  at: string;
}

export interface TransactionResponse {
  intent_id: string;
  identity_id: string;
  status: string;
  /**
   * What the payment waits for, while it is not over. Of a kernel payment that CERTEN does not take up for want of something that you can change: `code` (`insufficient_funds`,
   * `account_suspended`, `kernel_unregistered`), `message` and `until`, the end of its window. With status `queued`, why its write waits: `reason` and `since`.
   */
  waits_for?: { code?: string; message?: string; until?: string; leg_index?: number; reason?: string; since?: string };
  /** The prover takes a leg of this kernel payment later, because the account has `cap` proofs in work already: that frees at `frees_at`. Absent when it is not so. */
  deferred?: { limit?: string; cap?: number; frees_at?: string; message?: string };
  /** CERTEN has no proof of a leg of this kernel payment and makes none, for `reason`; unless somebody else runs it, it ends with its window, and nothing is charged. Absent when it is not so. */
  delayed?: { reason?: string; since?: string; message?: string };
  intent_type?: string;
  /** Null until the intent has been submitted to Accumulate. */
  accum_tx_hash?: string | null;
  /** Null until the proof cycle completes. Absent is the same as null here. */
  proof_id?: string | null;
  proof_bundle_url?: string | null;
  error_message?: string | null;
  /**
   * Why the intent ended where it did. Null while in flight or when no reason was recorded; absent
   * on an older gateway. `describeReasonCode()` renders it for a person.
   */
  reason_code?: TransactionReasonCode | (string & {}) | null;
  /** Header authorities the intent was opened with, normalised by the gateway. */
  additional_authorities?: string[] | null;
  /** The Accumulate deadline the intent was opened with, RFC 3339. */
  expires_at?: string | null;
  /** What a `completed` status rests on. Null until completed. */
  completion_basis?: CompletionBasis | (string & {}) | null;
  /** Present when this read had to look the proof id up; tells "not anchored yet" from "proof service down". */
  proof_lookup?: ProofLookup | null;
  /** Every chain member's proof, one per chain the intent settles on. Empty until the validators produced one. */
  proofs?: ChainMemberProof[];
  /** How far each proof of `proofs` has been carried toward finality on its own chain, in the same order. The validators' record, not verified by the gateway. */
  finality?: ProofFinality[];
  /**
   * The one transaction this intent made on its destination chain, as the validators recorded it. Null until they have recorded one, and
   * null for an intent on several chains (it names one transaction, so it does not guess). Not verified by the gateway.
   */
  destination?: TransactionDestination | null;
  /** `kernel` for a payment from a kernel account; the four members below come with it. */
  execution_mode?: 'kernel' | (string & {});
  /** Kernel payment: one leg of it ran and another did not. */
  partial?: boolean;
  /** Kernel payment: why a leg did not run. */
  kernel_reason?: string | null;
  /** Kernel payment: each leg with its outcome, as CERTEN recorded it. The outcome is the one that holds now; `corrections` is there when another one was told before. */
  legs?: Array<Record<string, unknown> & { corrections?: KernelLegCorrection[]; /** Who approved the payment, as the gateway says it. Absent: nothing is stated. */ approvers?: StatedApprovers; /** The storage slots of `expectedState`, as the gateway says it. An empty list: no slot was declared. Absent: the slots were not looked at yet, or the gateway is older. */ expected_state?: StatedSlot[] | null }>;
  /** Kernel payment: the address of its evidence files, or null while there are none. `loadPaymentEvidence` reads them. Absent from an older gateway. */
  evidence_url?: string | null;
  /** What the validators recorded for this intent. Null until first observed. */
  validator?: ValidatorView | null;
  created_at: string;
  updated_at?: string;
  /** Null while the transaction is still in flight — the gateway has always sent a real null here. */
  completed_at?: string | null;
  proof?: {
    id: string;
    bundle_url?: string | null;
    layers?: unknown;
    governance?: unknown;
    attestations?: unknown;
  };
}

export interface ListTransactionsResponse {
  transactions: TransactionResponse[];
  limit: number;
  offset: number;
  /** Loop until `has_more` is false. Absent on a gateway older than 2026-08. */
  pagination?: Pagination;
}

/** Response to `POST /v1/transaction/{id}/signature`. */
export interface SubmitSignatureResponse {
  intent_id: string;
  /** Kernel payment: `queued` when other writes to the same account go first. It is sent by itself; do not open it again. */
  status: string;
  tx_hash?: string;
  /** With `queued`: how many writes go first. */
  writes_before?: number;
  reason?: string;
}

export interface SubmitSignatureParams {
  signature: string;
  publicKey: string;
}

export interface ListTransactionsParams {
  limit?: number;
  offset?: number;
}

// ---- Governance ----

/**
 * Governance against an identity's key page, its account authorities, or its key book.
 *
 * `operations` is an array so several changes are authorized together — removing a compromised seat and
 * adding its replacement is one quorum, not two. Three KINDS exist and cannot be mixed in one request:
 * key-page (`add_key`, `remove_key`, `set_threshold`, `add_delegate`, `remove_delegate`), authority
 * (`add_authority`, `remove_authority`), and `create_key_page`. `create_key_book` (`book_url`, `public_key_hash`) comes alone, as do
 * `create_data_account` (`account_url`, and `authority_url` for another book of the identity) and `write_data`.
 */
export interface GovernanceParams {
  /** The ADI, e.g. `acc://panel.acme` — NOT a uuid. */
  identity: string;
  operations: Array<Record<string, unknown>>;
  keyPageUrl?: string;
  signerKeyPage?: string;
  signerPublicKey?: string;
  /** The same key with the same request is answered with the operation of the first one. Default: a new key for each call. */
  idempotencyKey?: string;
  /**
   * Only where CERTEN keeps the key and a change of who controls a kernel account is signed at once: the transaction hash of every payment that the person was shown as void with it
   * (`[]` when none was listed). Without it the gateway signs nothing and answers `CONTROL_VOIDS_UNSEEN` with the list. Never fill it in from the answer unseen: `sendWithVoidsSeen` asks.
   */
  controlVoidsSeen?: readonly string[];
}

/** Response to `POST /v1/governance` — the operation was opened, not executed. */
export interface CreateGovernanceResponse {
  governance_op_id: string;
  status: string;
  tx_hash?: string;
  signing_mode?: 'external' | 'provider';
  signing_data?: IntentSigningData;
  /** In provider mode, where there is no signing data: what the signed change of control voids, when the gateway says it. */
  control_voids?: ControlVoids | ControlVoidsUnread;
  submit_url?: string;
}

/** Response to `GET /v1/governance/{id}`. */
export interface GovernanceResponse {
  governance_op_id: string;
  identity_id: string;
  operation_type: string;
  status: string;
  request_payload?: unknown;
  signing_data?: IntentSigningData;
  accum_tx_hash?: string;
  created_at: string;
  completed_at?: string;
}

/** Response to `POST /v1/governance/{id}/signature`. */
export interface SubmitGovernanceSignatureResponse {
  governance_op_id: string;
  status: string;
  tx_hash?: string;
  /** What a change of control voids, as of the moment it was sent. */
  control_voids?: ControlVoids | ControlVoidsUnread;
}

export interface SubmitGovernanceSignatureParams {
  signature: string;
  publicKey: string;
}

// ---- Pending Actions ----

export interface PendingAction {
  id: string;
  identity_id: string | null;
  identity_url?: string | null;
  category: string;
  type: string;
  status: string;
  tx_hash: string;
  tx_id: string | null;
  principal: string | null;
  transaction_type: string | null;
  collected_signatures: number;
  total_authorities: number;
  required_signatures?: number;
  approved_authorities: number;
  /** Whether the caller's own key has already signed — the field most inboxes filter on. */
  user_has_signed?: boolean;
  awaiting_authorities?: unknown;
  is_ready?: boolean;
  chain_status?: unknown;
  /**
   * What the transaction states it is FOR.
   *
   * Frequently the only thing that separates a legitimate request from an unexplained one, because
   * an authority transaction is pending on an account the signer does not own — leaving `type` and
   * `principal` to say nothing more than "writeData" against an unfamiliar URL.
   *
   * UNTRUSTED. Written by whoever built the transaction, who for an authority transaction is not
   * the signer. Render as plain text, never as markup, and never as though CERTEN vouched for it.
   */
  memo?: string | null;
  expires_at: string | null;
  discovered_at: string;
  created_at?: string;
}

export interface PendingActionsResponse {
  actions: PendingAction[];
  stats?: {
    total: number;
    urgent: number;
    governance: number;
    transactions: number;
    awaiting_others: number;
  };
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
}

export interface ListPendingParams {
  identity?: string;
  status?: string;
  category?: string;
  limit?: number;
  offset?: number;
}

// ---- Sign ----

/**
 * Parameters for `POST /v1/sign`.
 *
 * A discriminated union rather than one interface with everything optional, because the three target
 * types do not take the same fields and the difference is not cosmetic:
 *
 * - `pending_action` takes an inbox id (a UUID). The gateway derives the identity, signer and key
 *   from the inbox row, so none of them need to be sent.
 * - `pending_tx` takes a raw Accumulate transaction hash. Nothing backs it in the inbox, so the
 *   caller MUST supply `identity`, `signerUrl` and `publicKey` — the compiler enforces that here
 *   rather than leaving it to a gateway 400.
 * - `transaction` is rejected by the gateway; use `POST /v1/transaction/{id}/signature` instead.
 *
 * `pending_tx` used to be missing from the union entirely, which is why callers wanting it either
 * cast to `never` or bypassed this resource with a raw `http.post`.
 */
export type SignRequestParams =
  | {
      type: 'pending_action';
      targetId: string;
      identity?: string;
      signerUrl?: string;
      vote?: string;
      /** As `GovernanceParams.controlVoidsSeen`: for a yes to a change of control that CERTEN signs with the key it keeps. */
      controlVoidsSeen?: readonly string[];
      signature?: string;
      publicKey?: string;
    }
  | {
      type: 'pending_tx';
      targetId: string;
      identity: string;
      signerUrl: string;
      publicKey: string;
      vote?: string;
      /** As `GovernanceParams.controlVoidsSeen`: for a yes to a change of control that CERTEN signs with the key it keeps. */
      controlVoidsSeen?: readonly string[];
      signature?: string;
    }
  | {
      type: 'transaction';
      targetId: string;
    };

/** Response to `POST /v1/sign`. */
export interface SignResponse {
  sign_request_id: string;
  status: string;
  tx_hash?: string;
  signature_count?: number;
  signing_mode?: 'external' | 'provider';
  signing_data?: SignRequestSigningData;
  /** In provider mode, where there is no signing data: what the signed change of control voids. */
  control_voids?: ControlVoids | ControlVoidsUnread;
  submit_url?: string;
  expires_at?: string;
}

/**
 * Response to `POST /v1/sign/{id}/signature`.
 *
 * A spent `sign_request_id` 404s rather than replaying, so a failed submit must be retried by
 * requesting fresh signing data — never by resubmitting the same id.
 */
export interface SubmitSignSignatureResponse {
  status: string;
  tx_hash?: string;
  signature_count?: number;
}

export interface SubmitSignSignatureParams {
  signature: string;
  publicKey: string;
}

// ---- Portfolio ----

export interface ChainBalance {
  chain_id: string;
  address: string;
  deployed: boolean;
  balances: { token: string; balance: string }[];
}

export interface PortfolioIdentity {
  /**
   * The UUID the other identity routes take.
   *
   * Added in the gateway's 2026-08 release. There is no identity collection endpoint, so
   * `portfolio.get()` is the only way to enumerate an org's identities — and without the id it
   * could not answer the question people actually reach for it with, since the UUID is shown once
   * at create time and every other route is keyed by it. Absent when talking to an older gateway.
   */
  id?: string;
  adi_url: string;
  status: string;
  credit_balance: number;
  chains: ChainBalance[];
  pending_actions: number;
}

export interface PortfolioResponse {
  identities: PortfolioIdentity[];
  total_chains: number;
}

// ---- Admin ----

export interface CreateOrgParams {
  name: string;
  plan?: string;
  webhookUrl?: string;
}

/**
 * The organization's own fields, at the top level.
 *
 * Nested under `organization` until the gateway's 2026-08 break — one of four operations that
 * wrapped their resource while the rest of the surface returned it bare. See the note on
 * `IdentityResponse`.
 */
export interface OrgResponse {
  id: string;
  name: string;
  plan: string;
  created_at: string;
}

export interface CreateApiKeyParams {
  name: string;
  orgId: string;
  permissions?: string[];
  rateLimitRpm?: number;
  expiresAt?: string;
}

export interface ApiKeyResponse {
  api_key: {
    id: string;
    /** The only time the secret is ever returned. It cannot be retrieved again. */
    key: string;
    name: string;
    prefix: string;
    rate_limit_rpm: number;
    permissions?: string[];
    created_at: string;
  };
  warning: string;
}

export interface ApiKeyListItem {
  id: string;
  name: string;
  prefix: string;
  org_id: string;
  permissions: string[];
  rate_limit_rpm: number;
  is_active: boolean;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
}

export interface AuditLogEntry {
  id: number;
  org_id: string;
  api_key_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  request_summary: Record<string, unknown> | null;
  response_status: number | null;
  created_at: string;
}

export interface AuditLogResponse {
  entries: AuditLogEntry[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
}

export interface UsageSummaryResponse {
  period: {
    from: string;
    to: string;
  };
  total_requests: number;
  successful_requests: number;
  by_endpoint: { endpoint: string; count: number }[];
  daily: { date: string; count: number }[];
}

// ── Billing ────────────────────────────────────────────────────────────────
//
// Every amount is a fixed-6dp decimal STRING ("12.340000"), never a number.
// Parsing money into a float loses cents at scale; compare and display the
// string, or convert to an integer number of micro-dollars.

/** One priced operation, on one chain. */
export interface PricingItem {
  /** e.g. `identity.provision`, `account.deploy`, `proof.execute`. */
  sku: string;
  /** The chain it applies to. `"*"` is the fallback for any chain without its own entry. */
  chain: string;
  /**
   * `flat` — `platform_fee_usd` is the whole price.
   * `quoted` — gas is measured at execution and added, so the total depends on chain conditions.
   */
  mode: 'flat' | 'quoted';
  platform_fee_usd: string;
  gas_buffer_bps: number;
  min_charge_usd: string;
  /** null when uncapped. */
  max_charge_usd: string | null;
}

/**
 * Everything CERTEN charges for, and what it costs.
 *
 * Added in the gateway's 2026-08 release. Before it, prices could only be discovered one at a time
 * through `quote()`, against sku names that are not guessable — it is `identity.provision`, not
 * `identity.create` — so finding one meant guessing and reading the refusal.
 *
 * `price_book_version` and `price_book_hash` are the same values quotes and receipts carry, so a
 * price seen here can be traced through to the charge.
 */
export interface PricingCatalog {
  price_book_version: string;
  price_book_hash: string;
  currency: string;
  items: PricingItem[];
}

/**
 * One permission a key can be granted.
 *
 * `operations` is derived from the gateway's live route table, so it says what is actually
 * enforced rather than what someone remembered to document.
 */
export interface ScopeInfo {
  name: string;
  description: string;
  /** `operator` scopes are for the fee console and platform staff, not customer keys. */
  audience: 'customer' | 'operator';
  /** Operations requiring this scope, as `METHOD /path`. Empty for `*`, which satisfies all. */
  operations: string[];
}

/** An OAuth2 client as any READ returns it — deliberately without a secret. */
export interface OAuthClient {
  id: string;
  client_id: string;
  org_id: string;
  /** What tokens minted by this client are allowed to do. */
  scopes: string[];
  is_active: boolean;
  created_at: string;
  last_rotated_at?: string | null;
}

/**
 * What `create()` and `rotateSecret()` return.
 *
 * `client_secret` is present here and NOWHERE else. There is no endpoint that will tell you again.
 */
export interface OAuthClientCredentials {
  client_id: string;
  client_secret: string;
  org_id?: string;
  scopes?: string[];
  warning?: string;
}

/** A nonce to sign, from `requestSignupChallenge`. Single-use and short-lived. */
export interface SignupChallenge {
  /** 32 bytes of hex. Never sign it bare: 32 bytes chosen by somebody else can be the hash of a transaction. Sign `signupMessage(publicKey, nonce)`. */
  nonce: string;
  /** The text to sign, for a challenge that names a public key. Absent from a gateway that is older than it. */
  message?: string;
  expires_in: number;
  algorithm: string;
  instructions: string;
}

/** A registration token as a READ returns it — state, never the token itself. */
export interface RegistrationToken {
  id: string;
  /** A recognisable fragment, so a list is readable without being redeemable. */
  token_prefix: string;
  state: 'active' | 'redeemed' | 'revoked' | 'expired';
  org_name: string | null;
  plan: string;
  /** Scopes the redeemed org's first key receives. */
  permissions: string[];
  expires_at: string;
  revoked_at: string | null;
  redeemed_at: string | null;
  /** The organization this became. Null until redeemed. */
  redeemed_org_id: string | null;
  note: string | null;
  created_at: string;
}

/** What `mint()` returns. `token` appears here and nowhere else, ever. */
export interface MintedRegistrationToken extends RegistrationToken {
  token: string;
  warning?: string;
}

/**
 * What redeeming produces: a new organization and its first API key.
 *
 * `api_key` is returned once. The token is single-use, so failing to store it cannot be fixed by
 * redeeming again.
 */
export interface RedeemedRegistration {
  org: { id: string; name: string; plan: string };
  api_key: string;
  key_prefix: string;
  permissions: string[];
  warning?: string;
}

/** One entry in the published error catalogue. See `admin.errors()`. */
export interface ErrorCodeInfo {
  code: string;
  status: number;
  meaning: string;
  /** Will repeating this EXACT request eventually work? Not a statement about fault. */
  retryable: boolean;
  /** `platform` means there is nothing the caller can change. */
  audience: 'caller' | 'platform';
  /** Only on a 5xx, and only true: it is raised before the request changed or sent anything. */
  nothing_done?: boolean;
  /** What to do next, when there is something to do. */
  action?: string;
}

/**
 * Who a credential is, and what it may do.
 *
 * One shape for both an API key and a portal session: `key` is populated for the former, `user` and
 * `orgs` for the latter, and everything else is common so a single parser reads either.
 *
 * `scopes` is the field worth having. Before this existed, an API key could not learn its own
 * permissions, so clients inferred them by making calls and seeing which ones came back 403 —
 * `certen whoami` literally reported `scopes_observed` derived that way.
 */
export interface MeResponse {
  auth_method: 'api_key' | 'oauth' | 'session';
  org: { id: string; name: string | null };
  /** What this credential may do. `*` is the wildcard. Enumerate them with `admin.scopes()`. */
  scopes: string[];
  key: { id: string; rate_limit_rpm: number | null } | null;
  user: { id: string; email: string | null; source: string } | null;
  active_org_id: string | null;
  role: string | null;
  orgs: Array<{ org_id: string; name: string | null; role: string }>;
}

/**
 * An OAuth2 token pair.
 *
 * `refresh_token` is single-use: exchanging it yields a new pair and spends the old one. Replaying a
 * spent refresh token revokes the entire descendant chain — deliberate theft detection, so store
 * the new pair before doing anything else with it.
 */
export interface OAuthTokens {
  access_token: string;
  token_type: string;
  /** Seconds. Currently 3600. */
  expires_in: number;
  refresh_token?: string;
  /** Seconds. Currently 30 days. */
  refresh_expires_in?: number;
  /** Space-delimited granted scopes. */
  scope?: string;
  [k: string]: unknown;
}

/** A registered webhook endpoint. The signing secret is returned only when it is created or rotated. */
export interface WebhookEndpoint {
  id: string;
  url: string;
  /** Events this endpoint receives. Empty or absent means everything. */
  event_types: string[];
  description: string | null;
  is_active: boolean;
  /**
   * Whether the verification ping succeeded. An unverified endpoint may still be delivered to.
   *
   * Only `register` answers with this. `list` and `update` answer with `verified_at` instead, so on an endpoint
   * from either of those this is `undefined`, not `false` (it was typed as a plain `boolean` and read as "unverified" for every
   * endpoint a list returned). Use `webhookEndpointVerified(endpoint)` to read either.
   */
  verified?: boolean;
  /** When the endpoint was last verified; `null` if it never was, or if its URL changed since (an update clears it). Sent by `list` and `update`. */
  verified_at?: string | null;
  /** Why the verification ping failed. Sent by `register`; `list` does not carry it, and `verify` answers `{ verified, error }`. */
  verification_error?: string | null;
  /** When a delivery to this endpoint last succeeded. Sent by `list`. */
  last_success_at?: string | null;
  /**
   * Delivery ATTEMPTS to this endpoint that failed since its last success. It counts attempts, not deliveries: one event that is
   * retried twelve times and never answered adds twelve. One success resets it to 0, and the gateway disables the endpoint
   * (`is_active: false`) when it reaches its limit (100 by default). Sent by `list` and `update`.
   */
  consecutive_failures?: number;
  created_at: string;
  [k: string]: unknown;
}

/**
 * One delivery attempt.
 *
 * The field worth reading is whichever explains a failure — status code, error, attempt count.
 * Without this a failed delivery is indistinguishable from an event that never fired.
 */
export interface WebhookDelivery {
  id: string;
  event_type?: string;
  /**
   * One of `WEBHOOK_DELIVERY_STATUSES` (`pending`, `delivered`, `failed`, `dlq`). Typed as a plain string so a status the gateway adds later is
   * not a type error on a response; `isWebhookDeliveryStatus` narrows it, and `deliveries({ status })` takes the narrow type.
   */
  status?: string;
  attempts?: number;
  response_status?: number | null;
  /** @deprecated The gateway has never sent this. It names the failure in `last_error`. */
  error?: string | null;
  created_at?: string;
  delivered_at?: string | null;
  /** Why the last attempt failed, or why the delivery was never attempted. `null` once it is delivered. */
  last_error?: string | null;
  /** When the delivery was moved to the dead-letter queue after its last attempt, if it was. */
  dlq_at?: string | null;
  /**
   * What the gateway signed on the LAST attempt, so a receiver can reproduce it: `signature_hex` is HMAC-SHA256(secret,
   * `${signed_at_unix}.${signed_canonical_payload}`). All null until an attempt has been made. See `checkWebhookDelivery`
   * and `webhooks.checkDelivery`.
   */
  signature_version?: string | null;
  signature_hex?: string | null;
  signed_at_unix?: number | null;
  signed_canonical_payload?: string | null;
  /** The `X-Certen-Delivery` header value: one per delivery, the same on every retry and on `redeliver`. */
  delivery_id_header?: string | null;
  [k: string]: unknown;
}

/**
 * Where a page sits in a list.
 *
 * **Loop until `has_more` is false.** Do not infer the end from a short page: a final page that
 * lands exactly on the page size is indistinguishable from a full one, so that inference stops a
 * page early and reports a partial result as complete — silently.
 *
 * Optional on responses because an older gateway does not send it; `paginate()` falls back then.
 */
export interface Pagination {
  limit: number;
  offset: number;
  has_more: boolean;
  returned: number;
}

/**
 * One line of the append-only, double-entry ledger.
 *
 * Every balance change has an entry here, and corrections appear as new REVERSING groups rather
 * than edits — so the history is what happened, not what it was later decided should have happened.
 * This is the record that answers "where did my money go".
 */
export interface LedgerEntry {
  id: string;
  /** e.g. `available`, `held`, `revenue_platform_fee`, `recovery_gas`. */
  account: string;
  /** Signed. Negative leaves the account. */
  amount_usd: string;
  /** e.g. `capture`, `hold`, `release`, `deposit`, `reversal`. */
  kind: string;
  ref_type: string | null;
  ref_id: string | null;
  memo: string | null;
  created_at: string;
}

/** A receipt as it appears in a list — enough to find the one you want. */
export interface ReceiptSummary {
  id: string;
  /** Monotonic per organization. A string because it can exceed 2^53. */
  receipt_number: string;
  /** `charge`, `payment`, `refund`, `adjustment`. */
  type: string;
  amount_usd: string;
  currency: string;
  ref_type: string | null;
  ref_id: string | null;
  digest: string;
  /** Whether an ed25519 signature exists. Fetch the receipt to check it. */
  signed: boolean;
  /** Whether it has been written to the transparency log. Only then is a proof available. */
  logged: boolean;
  issued_at: string;
}

/**
 * A receipt with its evidence.
 *
 * Three independent layers, and they answer different challenges:
 *   - `signature` — CERTEN issued this. Verify against `billing.verificationKeys()`.
 *   - the transparency log — CERTEN did not later hide or edit it. See `receiptProof()`.
 *   - `computation` — the amount is a consequence of measured on-chain gas, a hashed price book and
 *     a signed FX rate, not an assertion.
 *
 * `verification` is the gateway checking its own work, which is worth exactly nothing on its own;
 * its value is that every check in it is reproducible by you from published data.
 */
export interface Receipt extends ReceiptSummary {
  entry_group_id: string | null;
  /** The canonical JSON that was signed and hashed. Reproduce `digest` from this. */
  body: unknown;
  signature: string | null;
  key_id: string | null;
  algorithm: 'ed25519' | null;
  /** Ties the charge to a published price book. */
  price_book_hash: string | null;
  computation: unknown;
  /** Position in the transparency log. Null until it has been logged. */
  leaf_seq: number | null;
  verification?: unknown;
}

/**
 * A proof bundle received through a share link.
 *
 * `bundle` is fetched live rather than snapshotted when the link was made, so a share can never
 * serve a superseded artifact.
 */
export interface SharedProof {
  /** null for a payment from a kernel account. */
  proof_id: string | null;
  shared: boolean;
  expires_at: string;
  /** How many times the link has been redeemed, including this one. Some links are view-capped. */
  view_count: number;
  /** The proof bundle. Not there for a payment from a kernel account. */
  bundle?: unknown;
  /** The evidence of a payment from a kernel account: `sharedEvidenceOf` and `verifyPaymentEvidence` in `@certen.io/sdk/verify`. */
  evidence?: TransactionEvidence;
}

/**
 * Whether CERTEN can serve, and what is wrong when it cannot.
 *
 * `reasons` carries coarse tokens. The ones worth acting on differently:
 *
 * - `sponsor_below_floor` — identity creation will return 202 and then NEVER complete. Do not
 *   create identities until this clears; every signal you would normally trust says it worked.
 * - `sponsor_low_warning` — appears alongside `ready: true`. A scheduling signal, not an outage.
 * - `worker` — the background worker has not been alive for five minutes. Payments already sent are not
 *   followed or settled, and deposits are not credited, until it is back; do not send anything again.
 * - `database`, `api_bridge`, `proofs_service`, `accumulate` — a component is down. None of these
 *   are anything a caller can fix by changing their own setup.
 */
export interface ReadinessReport {
  /** True only on a 200 whose status is `ready`. */
  ready: boolean;
  status: string;
  reasons: string[];
  sponsor_identities_remaining?: number | null;
  degraded?: boolean;
  [k: string]: unknown;
}

/** What the transparency log is and how far it has grown. */
export interface TransparencyLogInfo {
  tree_size?: number;
  latest_head?: TransparencyHead | null;
  latest_anchored_head?: TransparencyHead | null;
  [k: string]: unknown;
}

/** Proof that the log at `second` extends the log at `first` without rewriting it. */
export interface ConsistencyProof {
  first: number;
  second: number;
  /** Fold per RFC 6962 section 2.1.2. */
  proof: string[];
  first_root?: string;
  second_root?: string;
  [k: string]: unknown;
}

/** A price book as published, with the window it was in force. */
export interface PublishedPriceBook {
  version: string;
  kind: string;
  document_hash: string;
  effective_from: string;
  effective_to: string | null;
  document?: unknown;
  [k: string]: unknown;
}

/** A signed native-to-USD rate, observed at a moment. */
export interface FxObservation {
  id: string;
  native_symbol?: string;
  usd_per_native_micro?: string;
  observed_at?: string;
  signature?: string | null;
  [k: string]: unknown;
}

/** A signed tree head, and where it is anchored on Accumulate. */
export interface TransparencyHead {
  tree_size: number;
  root_hash: string;
  signature: string | null;
  key_id: string | null;
  anchor_status: string;
  anchor_tx_hash: string | null;
  anchor_account_url: string | null;
  anchor_block_time: string | null;
  anchor_block_time_source?: string | null;
  /**
   * True only when `anchor_block_time` is the minor block's own timestamp. When false the time is a
   * loose upper bound; trusting it as exact would overstate what the anchor proves.
   */
  timestamp_attested?: boolean;
  is_same_head?: boolean;
}

/**
 * An RFC 6962 inclusion proof: this receipt is a leaf of the log at `tree_size`.
 *
 * **Keep it with the receipt.** It stays valid forever against that head, which is itself pinned on
 * Accumulate — so the evidence survives even if CERTEN does not.
 *
 * Read `covering_head`, not `head`, when asking whether it is anchored. `head` is the head at this
 * tree size, which may not itself have been anchored; `covering_head` is the head that carries the
 * on-chain anchor, and a later root still commits to this leaf. A verifier reading only
 * `head.anchor_status` concludes "unanchored" for every receipt between anchors.
 */
export interface ReceiptProof {
  receipt_id: string;
  leaf_hash: string;
  /** Yours alone. Leaves are salted so a published root discloses nothing. */
  leaf_salt: string;
  leaf_index: number;
  tree_size: number;
  root_hash: string;
  audit_path: string[];
  head: TransparencyHead | null;
  covering_head: TransparencyHead | null;
  /** How to check each layer yourself, in words. */
  verification?: Record<string, string>;
}

/** One check in a receipt verification. `skipped` is never a pass. */
export interface ReceiptCheck {
  name: 'digest' | 'signature' | 'inclusion' | 'root' | 'anchor' | string;
  status: 'ok' | 'failed' | 'skipped';
  detail: string;
}

/**
 * The result of checking a receipt yourself.
 *
 * `verified` is true only when EVERY check passed. `complete` says whether any were skipped — an
 * unreachable transparency log skips the inclusion checks rather than passing them, because "I
 * could not check" and "it checks out" are the two answers a dispute must never confuse.
 */
export interface ReceiptVerification {
  receipt_id: string;
  verified: boolean;
  complete: boolean;
  checks: ReceiptCheck[];
}

/** The public keys receipts and tree heads are signed with. */
export interface VerificationKeys {
  keys: Array<{
    key_id: string;
    algorithm: string;
    public_key: string;
    [k: string]: unknown;
  }>;
  [k: string]: unknown;
}

/**
 * A wallet you send from, registered so its deposits credit automatically.
 *
 * The alternative — a one-time payment matched on the exact amount — has to be opened before every
 * send and expires. Registering the sender once removes that step for good.
 */
export interface PayerAddress {
  id: string;
  chain: string;
  address: string;
  label: string | null;
  is_active: boolean;
  /** When ownership was confirmed, if it has been. */
  verified_at: string | null;
  created_at: string;
}

export interface BalanceResponse {
  currency: string;
  available_usd: string;
  held_usd: string;
  /** The credit line IN FORCE. Zero once an expiring grant has lapsed. */
  credit_limit_usd: string;
  /** available + credit line. NOT what may be committed — gate on `remaining_usd`. */
  spendable_usd: string;
  /**
   * **The number to gate on.** `spendable_usd` minus what pending intents will consume.
   *
   * CERTEN charges a multi-signature intent when quorum is reached, which can be weeks after it was
   * opened — so an account can show a healthy `spendable_usd` that is entirely committed and still
   * be refused on its next call. Reading this used to mean a second request to
   * `/v1/billing/obligations`; it now travels with the balance, so affordability costs one call.
   *
   * Goes NEGATIVE when commitments exceed capacity, rather than clamping: the size of the gap is
   * what says how much to add. Optional only because an older gateway does not send it.
   */
  remaining_usd?: string;
  /** Whether a call is refused with 402 when the balance does not cover it. False does not mean that payments go through. */
  enforcing?: boolean;
  /** Always true: whatever `enforcing` says, a payment from a kernel account waits until the balance covers it (`waits_for`), and ends with its window. Absent from an older gateway. */
  payments_wait_without_funds?: true;
  /** How many pending intents claimed it. `obligations()` says which. */
  pending_intents?: number;
  /** The part of those commitments not already covered by a hold. */
  uncovered_usd?: string;
  status: 'active' | 'suspended' | 'closed';
  /** Why service stopped. Without it `status: suspended` is unactionable. */
  suspended_reason?: string | null;
  /**
   * The credit line, and the points at which it changes what you can do.
   *
   * `suspends_at_usd` is the one an autonomous caller needs: it is the drawdown
   * at which work stops being accepted. Publishing it is what makes it possible
   * to top up BEFORE being cut off rather than after.
   */
  credit?: {
    kind: 'none' | 'trial' | 'comp' | 'terms';
    label: string | null;
    /** The limit as granted, before expiry. Differs from credit_limit_usd only for a lapsed grant. */
    granted_limit_usd: string;
    expires_at: string | null;
    expired: boolean;
    warns_at_usd: string;
    suspends_at_usd: string;
  };
}

/** A price, fixed at a moment, from published inputs. Free to ask for. */
export interface QuoteResponse {
  /**
   * The id to pass back as `quote_id` to lock this price.
   *
   * The wire field is `quote_id`, not `id`. This type declared `id`, so every read of it was
   * `undefined` — `certen quote` printed an empty id and then advised passing it, which is the one
   * thing a quote exists to enable. `id` is kept as an optional alias so any caller that already
   * reads it keeps compiling, but `quote_id` is the field the gateway actually sends.
   */
  quote_id: string;
  /** @deprecated The gateway sends `quote_id`. Always undefined in practice. */
  id?: string;
  sku: string;
  chain: string;
  chains?: string[] | null;
  leg_count: number;
  proof_class: 'on_demand' | 'on_cadence' | null;
  platform_fee_usd: string;
  gas_usd: string;
  total_usd: string;
  /** Ceiling CERTEN promises. Gas over this is absorbed, not passed on. */
  max_total_usd: string;
  expires_at: string;
  computation?: {
    /**
     * Which cost history priced the gas.
     *
     * `class_thin` means the proof class has its own history but too little of
     * it for the median to be stable — the price is indicative rather than firm.
     */
    gas_estimate_basis?: 'class_specific' | 'class_thin' | 'unclassified_fallback';
    [k: string]: unknown;
  };
  /**
   * Where this quote stands. Only returned when reading one back with `quoteById()` — a quote you
   * just created is `active` by construction, so the create response does not repeat it.
   *
   * A quote is single-use: once it has priced a transaction it is spent, and passing it again is
   * refused. `expires_at` is the other way it stops being usable.
   */
  status?: string;
}

export interface Obligation {
  intent_id: string;
  status: string;
  chain: string;
  estimated_usd: string;
  covered_by_hold: boolean;
  created_at: string;
}

export interface ObligationsResponse {
  pending_intents: number;
  estimated_total_usd: string;
  /** The part of the pending cost with no hold behind it yet. */
  uncovered_usd: string;
  spendable_usd: string;
  /** Spendable minus uncovered commitments. The number to gate new work on. */
  remaining_usd: string;
  shortfall_usd: string;
  enforcing: boolean;
  obligations: Obligation[];
}

export interface DepositIntent {
  reference: string;
  amount_usd: string;
  expires_at: string;
}

export interface DepositTarget {
  chain: string;
  chain_id: number;
  token_symbol: string;
  token_address: string;
  token_decimals: number;
  deposit_address: string;
  min_confirmations: number;
  /** Null when no amount was supplied — nothing was opened. */
  deposit_intent: DepositIntent | null;
  /** Every token that is credited on this chain, the one above first. Name another one with `token` of `openPayment`. Absent from an older gateway. */
  accepted_tokens?: Array<{ token_symbol: string; token_address: string; deposit_address: string }>;
  note: string;
}

/**
 * A payment the gateway has seen and, usually, credited.
 *
 * `attribution` says HOW it was credited: `registered_address` means the sending wallet is a
 * known payer for the organization, and the payment never needed a deposit intent at all.
 */
export interface PaymentRecord {
  id?: string;
  rail?: string;
  status?: string;
  amount_usd?: string;
  chain?: string;
  token_symbol?: string;
  from_address?: string;
  tx_hash?: string;
  confirmations?: number;
  attribution?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface DepositIntentStatus {
  reference: string;
  status: 'open' | 'matched' | 'expired' | 'cancelled';
  amount_usd: string;
  expires_at: string;
  matched_at: string | null;
  payment_id: string | null;
}

// ---- Chains (public contract registry) ----

/**
 * One deployed contract.
 *
 * `verified` means the address was confirmed to carry bytecode via `eth_getCode`. Non-EVM entries
 * are transcribed from validator configuration and are never independently verified — so `false`
 * there means "not checkable this way", not "suspect".
 */
export interface ContractEntry {
  address: string;
  verified?: boolean;
  /** `retired`: no new payment uses this contract. The contracts of this list belong to payments that validators settle; those of kernel accounts are in `kernel.new_accounts`. */
  status?: 'active' | 'retired' | (string & {});
  /** Only present for EVM families; other explorers differ enough that a guessed path would 404. */
  explorer_url?: string;
  [key: string]: unknown;
}

/**
 * What a new kernel account is made of and trusts, for identities on one Accumulate partition. An EVM chain names the release and its three contracts, and Midnight the record
 * of its attestors. This is what the gateway says: hold it to the release list that you trust before you rely on it.
 */
export interface KernelNewAccounts {
  partition: string;
  /** The release (EVM). */
  release?: string;
  /** Hash of the kernel's creation code (EVM). */
  kernel_build?: string;
  adapter?: string;
  adapter_code_hash?: string;
  /** The second adapter of a pair (statement version 5): it takes the changes of control that `adapter` does not, when Accumulate has new rules. */
  control_adapter?: string;
  control_adapter_code_hash?: string;
  anchor?: string | null;
  light_client?: string;
  /** Id of the attestors' record (Midnight). */
  attestors?: string;
  [key: string]: unknown;
}

/** The same for a release that has not begun (EVM). */
export interface KernelNextAccounts extends KernelNewAccounts {
  /** Unix seconds: from then on new accounts are made from it. An account that exists adds its two adapters with one control entry before then: after the update of Accumulate that comes with it nobody can change the account. */
  valid_from: number;
}

/**
 * A network in the registry.
 *
 * The casing is mixed on the wire and that is not a mistake here: the gateway serialises its
 * static registry (`chainId`, `displayName`) and adds its own fields (`explorer_url`) around it.
 * Renaming either side in this type would describe a response the gateway does not send.
 */
export interface ChainEntry {
  id: string;
  chainId: number | null;
  family: string;
  displayName: string;
  environment: string;
  explorer: string;
  status: string;
  contracts: Record<string, ContractEntry>;
  /**
   * The gateway's enable switch for this network, once it publishes one. `false` means listed but
   * not served; the SDK never offers such a chain. Absent on a gateway that predates the switch,
   * where being listed is what serving means.
   */
  enabled?: boolean;
  /** Native gas token symbol (`ETH`, `TEL`), when the gateway publishes it. */
  nativeSymbol?: string;
  /** Native gas token decimals, when the gateway publishes it. */
  nativeDecimals?: number;
  /** Typical seconds per block, when the gateway publishes it. */
  blockSeconds?: number;
  /** Kernel accounts on this chain: for identities on which partitions, whether a new payment must come from one, and what a new one is made of (one entry for each partition). */
  kernel?: { partitions: string[]; required?: boolean; new_accounts?: KernelNewAccounts[]; /** Absent when no later release is known. */ next_accounts?: KernelNextAccounts[] };
  /** In the place of `kernel` where no kernel account can be made. `release_outdated`: Accumulate was updated and the release has no verifier for its new rules yet; `release_early`: the release is for the rules after an update that is not active yet. */
  kernel_absent?: { reason: 'network_not_supported' | 'chain_not_in_release' | 'not_set_up' | 'release_unreadable' | 'release_outdated' | 'release_early' | (string & {}); message: string };
  [key: string]: unknown;
}

export interface ChainsListResponse {
  version: string;
  last_updated: string;
  accumulate: {
    network: string; environment: string; api: string; explorer: string;
    /** SHA-256 of the keys CERTEN makes new identities with. No kernel account may be signed for by one of them. */
    sponsor_key_hashes?: string[];
  };
  count: number;
  chains: ChainEntry[];
}

export interface ChainDetailResponse {
  chain: ChainEntry;
}

// ---- Proofs ----

/**
 * A proof artifact.
 *
 * Deliberately open: the shape is defined by the proof-service and the gateway documents it as
 * `additionalProperties: true`. Pinning fields here would encode one version of a downstream
 * contract this SDK does not own, and would start lying the first time it changed.
 */
export interface ProofArtifact {
  [key: string]: unknown;
}

export interface ProofCustody {
  [key: string]: unknown;
}

/**
 * An Accumulate merkle inclusion receipt, read live from the network.
 *
 * `anchored` is the field that matters: a transaction can be `delivered` and not yet anchored, and
 * only an anchored transaction has an inclusion proof a counterparty can check against a block
 * root they obtained themselves.
 */
export interface ChainReceipt {
  tx_hash: string;
  status: string;
  principal?: string | null;
  tx_type?: string | null;
  anchored: boolean;
  chain_index?: number | null;
  block_time?: string | null;
  found?: boolean;
  receipt?: {
    start?: string;
    end?: string;
    anchor?: string;
    entries?: unknown[];
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface ProofShare {
  id?: string;
  proof_id?: string | null;
  /** The payment, for a link to the evidence of a payment from a kernel account. */
  intent_id?: string;
  /** Returned once, at creation. Later reads expose only `token_prefix`. */
  token?: string;
  token_prefix?: string;
  url?: string;
  label?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
  view_count?: number;
  last_viewed_at?: string | null;
  [key: string]: unknown;
}

export interface ProofSharesResponse {
  shares: ProofShare[];
  [key: string]: unknown;
}

// ---- Device authorization (RFC 8628) ----

export interface DeviceAuthorization {
  /** Returned ONCE. The gateway stores only its HMAC. Possession of it is the authorization. */
  device_code: string;
  /** The short code a human reads off the terminal and types into the portal. */
  user_code: string;
  verification_uri: string;
  /** Prefills the portal field. Following it does NOT approve — approval is always a click. */
  verification_uri_complete?: string;
  expires_in: number;
  /** Seconds. Poll no faster than this. */
  interval: number;
}

export interface DeviceAuthorizationStatus {
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'claimed';
  /** Present ONLY in the first response after approval, and never again. */
  api_key?: string;
  key_prefix?: string;
  key_id?: string;
  org_id?: string;
  permissions?: string[];
  interval?: number;
  note?: string;
  warning?: string;
}

// ── The gateway asks of the CLI UX plan (PLAN §6): G1 drip, G4 readiness, G5 quote, G6 top-up, the balance read and the destination ─────

/**
 * The one transaction an intent made on its destination chain, **as the validators recorded it**. The gateway does not verify the hash;
 * `source` says whose word it is. Read it back from the chain (or `buildReceipt`) before treating the transfer as having happened.
 */
export interface TransactionDestination {
  /** The destination chain's numeric id. */
  chain_id?: number;
  /** The destination-chain transaction hash, as the validators recorded it. */
  tx_hash?: string;
  /** What the validators recorded became of the transaction; null when they have not stated it. */
  settlement?: 'settled' | 'reverted' | 'unobserved' | 'none' | (string & {}) | null;
  /** Whose word this is: the validators', or for a kernel payment CERTEN's outcome service, which read it from the chain. */
  source?: 'validators' | 'outcome_service';
}

/** `GET /v1/chains/{id}/addresses/{address}/balance`: the native balance of any address, as the chain's node answered it. */
export interface AddressBalanceResponse {
  /** The registry id of the chain that was read. */
  chain: string;
  chain_id: number;
  /** The address in its EIP-55 checksummed form, whatever case it was sent in. */
  address: string;
  /** Whole units of the native token as a decimal string, e.g. `0.25`. `0` is a successful read of an empty account. */
  balance: string;
  /** The native token: `ETH`, or `TEL` on Telcoin Adiri. */
  symbol: string;
  /** When the gateway read the balance (RFC 3339). Not a block time. */
  read_at: string;
}

/** `GET /v1/identity/{id}/readiness`: facts about whether an identity can act, one section each. It says nothing like "ready"; read the facts. */
export interface IdentityReadinessResponse {
  identity: {
    id?: string;
    adi_url?: string;
    key_page_url?: string | null;
    /** creating, active, suspended, error, revoked or deleted. */
    status?: string;
    /** Why provisioning failed, when status is `error`. */
    error_message?: string | null;
  };
  can_sign: {
    state?: 'ok' | 'unreadable';
    /** Is the identity's key on its key page. Null exactly when `state` is `unreadable`. */
    value?: boolean | null;
  };
  credits: {
    /** In credits. */
    value?: number;
    /** `recorded` is the stored figure from provisioning, shown when the key page could not be read. */
    source?: 'key_page' | 'recorded';
  };
  /** Null unless a `chain` was asked for. */
  chain: {
    chain?: string;
    chain_id?: number;
    account?: {
      /** `not_linked`, or the account's status: `deploying`, `deployed`, `failed`. */
      state?: string;
      address?: string | null;
    };
    balance?: {
      state?: 'ok' | 'unreadable' | 'not_applicable';
      /** With `ok`: whole units of the native token as a decimal string. `0` is a successful read of an empty account. */
      balance?: string;
      /** With `ok`: `ETH`, or `TEL` on Telcoin Adiri. */
      symbol?: string;
      /** With `ok`: when the balance was read. */
      read_at?: string;
      /** With `unreadable`: the error code (BALANCE_UNREADABLE, BAD_GATEWAY). */
      code?: string;
      /** With `not_applicable`: why there is nothing to read. */
      reason?: string;
    };
  } | null;
  org: {
    state?: 'ok' | 'billing_disabled' | 'not_permitted' | 'unreadable';
    /** With `ok`: spendable less what pending intents will consume. */
    remaining_usd?: string;
    /** With `ok`. */
    spendable_usd?: string;
    /** With `ok`: whether a call is refused on a shortfall (true) or it is only recorded. */
    enforcing?: boolean;
    /** With `ok`, always true: a payment from a kernel account waits until the balance covers it, whatever `enforcing` says. Absent from a gateway before this one. */
    payments_wait_without_funds?: true;
    /** With `ok`: the organisation's billing account status. */
    status?: string;
    /** With `not_permitted`: the scope that shows this section. */
    scope?: string;
  };
  /** When the gateway assembled the answer. Each section is as of its own read, moments apart. */
  read_at: string;
}

export interface TransactionQuoteParams {
  /** The intent you would submit. Its legs (`chain` on each) decide what is priced. */
  intent: TransactionIntent;
  /** `on_demand` or `on_cadence`. Omitted, it is priced as unclassified, as admission does. */
  proofClass?: 'on_demand' | 'on_cadence';
  /** `kernel`: the price of a kernel payment, one charge for each chain. */
  execution?: TransactionExecution;
  /** Of a kernel payment: whose kernel accounts `kernel_rules` judges. Without it `kernel_rules` is `unknown`. */
  identityId?: string;
}

/**
 * `POST /v1/transaction/quote`: what a transaction would cost and whether it would be admitted, with nothing created or charged.
 * **An estimate, not a quote**: it promises nothing, and `not_checked` lists what was not looked at.
 */
export interface TransactionQuoteResponse {
  /** Always true: this is not a quote and promises nothing. */
  estimate: true;
  /** RFC 3339. Everything below is as of this moment. */
  evaluated_at: string;
  /** What the request is priced on. Null where nothing is priced. */
  request: {
    chains?: string[];
    /** The primary chain. */
    chain?: string;
    leg_count?: number;
    proof_class?: string | null;
  } | null;
  /** The gates evaluated. */
  checked: string[];
  /** What was NOT looked at. */
  not_checked: string[];
  /**
   * A kernel payment only: whether the verifiers that the paying kernel account trusts can prove a payment under the rules that Accumulate runs now. `mismatch`: creating it
   * would be refused with `code`, and `reason` says what to do. `unknown`: something could not be read. Absent where the gateway cannot judge it.
   */
  kernel_rules?: { state: 'fits' | 'mismatch' | 'unknown'; chain?: string; kernel?: string; code?: 'KERNEL_RULES_MISMATCH' | (string & {}); reason?: string };
  /** `{ state: 'disabled' }` where nothing is priced (an older gateway also said `not_gated`); otherwise `state: 'priced'` with `enforcing`, `price` and `funds`. */
  billing: {
    state?: 'disabled' | 'not_gated' | 'priced';
    /** Whether the call is refused on a shortfall (true). Where it is not, a payment without money waits: `funds.gate`. */
    enforcing?: boolean;
    price?: {
      sku?: string;
      /** What admission would price this at now. */
      total_usd?: string;
      platform_fee_usd?: string;
      /** Zero on a flat-priced chain: its fee is all-in. */
      gas_usd?: string;
      /** The cap admission would promise. */
      max_total_usd?: string;
      /** What the gas figure rests on: class_specific, class_thin, unclassified_fallback or flat_priced. */
      gas_basis?: string | null;
      price_book_version?: string;
    };
    funds?: {
      state?: 'ok' | 'unreadable';
      spendable_usd?: string;
      /** Spendable less what pending intents will consume: the figure to gate on. */
      remaining_usd?: string;
      /** How much more would cover this request and what is already committed. */
      shortfall_usd?: string;
      covered?: boolean;
      /** The 402 the call would be answered with now, only where that gate enforces. `WAITS_FOR_FUNDS`: it is not refused, but CERTEN does not carry the payment out before the balance covers `max_total_usd`, and it ends with its window. */
      gate?: 'passes' | 'PAYMENT_REQUIRED' | 'COMMITMENT_EXCEEDED' | 'WAITS_FOR_FUNDS';
    };
  };
}

export interface CreditTopUpParams {
  /** Whole credits to add (1 credit = $0.01). The deployment limits it per request (500 by default). */
  credits: number;
  /**
   * Makes a repeat safe. A top-up spends the platform's ACME, so the gateway REQUIRES a key and a repeated one is never a second draw.
   * Pass your own to make a retry after a crash or timeout safe; left out, the SDK generates one for this call.
   */
  idempotencyKey?: string;
}

/**
 * `POST /v1/identity/{id}/credits`: the key page's credits were topped up by the platform. Answered 202: the transaction is submitted,
 * not confirmed. `status: 'unconfirmed'` means the outcome is unknown and it MAY have been applied: read the balance before repeating.
 */
export interface CreditTopUpResponse {
  topup_id: string;
  identity_id: string;
  key_page_url: string;
  credits: number;
  /** `submitted`: accepted, not yet confirmed. `unconfirmed`: not known; may have been applied. */
  status: 'submitted' | 'unconfirmed';
  /** The Accumulate transaction id the bridge returned; null when it did not return one. */
  tx_id: string | null;
  /** The page's credits just before the top-up; null when they could not be read. */
  credits_before: number | null;
  note: string;
}

export interface ChainDripParams {
  /**
   * The gateway REQUIRES a key and a repeated one is never a second drip. Pass your own to make a retry after a crash or timeout safe;
   * left out, the SDK generates one for this call.
   */
  idempotencyKey?: string;
  /**
   * `kernel`: to the identity's kernel account on the chain. With several there, the data account that the kernel obeys (`acc://…/kernel`). Never a chain address.
   * Left out: its deployed account, or its kernel account where it has no other.
   */
  account?: string;
}

/**
 * `POST /v1/identity/{id}/chain-accounts/{chain}/drip`: a testnet gas drip to the identity's own account (deployed or kernel), paid by the platform.
 * The amount and the destination are the operator's and the gateway's record; neither is the caller's. Answered 200 (sent, or skipped)
 * or 202 (`unconfirmed`: it may have been sent).
 */
export interface ChainDripResponse {
  drip_id: string;
  identity_id: string;
  /** The registry id of the chain. */
  chain: string;
  chain_id: number;
  /** The account the gateway recorded for this identity on this chain: the only place the drip can go. */
  address: string;
  /** Present when the drip went to a kernel account. */
  kind?: 'kernel';
  /** With `kind: 'kernel'`: the data account that the kernel account obeys. */
  account?: string;
  /** `sent`: mined. `skipped`: the account already held enough, nothing sent. `unconfirmed`: it may have been sent. */
  status: 'sent' | 'skipped' | 'unconfirmed';
  tx_hash: string | null;
  /** What the bridge reports it sent, in whole units of the native token. */
  amount: string | null;
  symbol: string | null;
  explorer_url: string | null;
  note: string;
}

/** The page of an authority or a delegate that decided, its version and threshold then, and who signed: keys, or delegates with a page of their own. */
export interface ApprovingPage {
  page: string; version: number; threshold: number;
  /** `key`: the hash of the key as the page has it. A key is not a person. */
  signers: ({ key: string; type: string } | ({ delegate: string } & ApprovingPage))[];
}
/**
 * A storage slot that you named in `expectedState`, as the gateway says it: the state after the whole block in which the leg ran. `met`: it held `value`; `not_met`: it held
 * `found`; `not_read`: nothing is proven of it yet, and with a `reason` nothing will be: `state_gone`, no node has the state of that block any more; `not_proven_in_time`, it could not be
 * proven while they had it. `verifyEvidenceFile(file, { expectedState })` (`@certen.io/sdk/verify`) checks it from the evidence file, without the gateway.
 */
export interface StatedSlot { account: string; slot: string; value: string; result: 'met' | 'not_met' | 'not_read'; found?: string; reason?: 'state_gone' | 'not_proven_in_time' | (string & {}) }

/**
 * Who approved a kernel payment, as the gateway says it. `checked`: CERTEN's separate verifier confirmed the names from the signatures in the evidence. `stated`: only the file says
 * so, and `reason` says why they are not confirmed: do not show them as checked. `not_shown`: no names, and why. `verifyPaymentEvidence` checks them itself (`legs[].approvers`).
 */
export type StatedApprovers =
  | { state: 'checked'; authorities: ({ authority: string } & ApprovingPage)[] }
  | { state: 'stated'; reason: string; authorities: ({ authority: string } & ApprovingPage)[] }
  | { state: 'not_shown'; reason: string };

/** `GET /v1/retired-payments/{hash}`: a payment in the format before kernel accounts that certainly nobody executed. */
export interface RetiredPayment { tx_hash: string; status: 'not_executed'; reason_code: 'generation_retired'; block_time: string; message: string }
/** A file of a kernel payment's evidence: its SHA-256 and where it is served. */
export interface EvidenceFileRef { sha256: string; url: string }
/** `GET /v1/transaction/{id}/evidence`: for each leg with evidence, the files its check needs. `verifyPaymentEvidence` (`@certen.io/sdk/verify`) checks them. */
export interface TransactionEvidence {
  intent_id: string;
  /** Legs on Midnight. */
  legs: { leg_index: number; chain_id: number; entry: EvidenceFileRef; release: EvidenceFileRef; bundles: (EvidenceFileRef & { name: string })[] }[];
  /** Legs on EVM chains: the one file that proves the outcome, or null while the gateway cannot read it. Not there from an older gateway. */
  evm_legs?: {
    leg_index: number; chain_id: number; core_sha256: string; file: EvidenceFileRef | null;
    /** How final the gateway says that the file proves the block to be: 1, 2 or 3; null, not stated. Not there from an older gateway. `verifyPaymentEvidence` finds it itself. */
    finality_level?: 1 | 2 | 3 | null;
    /** Who approved the payment by this file, as the gateway says it. Absent: nothing is stated of it. */
    approvers?: StatedApprovers;
  }[];
}

/** `POST /v1/identity/{id}/kernels/check`: the order would be taken now (`can_order`), or there is one (its state). Nothing was held or written. */
export interface KernelOrderCheck {
  chain: string;
  chain_id: number;
  partition: string;
  state: 'can_order' | IdentityKernel['state'];
  /** Unix seconds of the newest header of the light client the kernel would trust; null where attestors sign. */
  light_client_head: number | null;
  /** It must stay younger than this, or the order is refused. */
  light_client_max_age_s: number;
  /** What does not stop the order and has to be done all the same, by the names of `KERNEL_ACCOUNT_RULES`: `accumulate_update`, the verifiers to add before the next update of Accumulate. Absent when there is nothing. */
  notices?: { rule: KernelAccountRule | (string & {}); message: string }[];
}

/** A kernel account of an identity on one chain. */
export interface IdentityKernel {
  chain: string;
  chain_id: number;
  /** `ordered`: to be deployed. `confirming`: deployed, not yet checked. `failed`: order it again. */
  state: 'ordered' | 'confirming' | 'deployed' | 'failed';
  /** The data account whose entries the kernel executes. */
  account: string;
  /** The data account whose entries change its verifiers. */
  control: string;
  /** Only when `deployed`. */
  address?: string;
  reason?: string;
  tx_hash?: string;
  /** On a Midnight network: who says what became of a payment ("3 of CERTEN's 4 Midnight attestors, one operator"). No contract checks a proof there. */
  attested_by?: string;
  /** On a Midnight network, once `deployed`: how the owner fills the account from their own wallet. CERTEN does not deposit for anybody. */
  deposit?: { network: string; address: string; circuit: string; shielded_circuit: string; how: string };
}
