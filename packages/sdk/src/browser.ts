/**
 * The browser-safe surface of the SDK: the client, its resources, the typed errors, the status table, the chain catalogue and every
 * pure helper. Nothing reachable from here uses a Node built-in or a bare Node global (packages/sdk/test/browser-entry.test.ts
 * bundles it for a browser and runs it with `process`, `Buffer` and `require` removed).
 *
 * `package.json` points the `browser` export condition here, and `@certen.io/sdk/browser` names it explicitly. The default entry
 * (index.ts) is this plus the two modules that need Node: `CertenAgent` / `ed25519Signer` (local key handling with node:crypto) and
 * `fetchSharedProof` / `decodeSharedBundle` (gunzip with node:zlib).
 */
export { CertenClient, paginate, paginateWithTotal, DEFAULT_BASE_URL } from './client.js';
export * from './types.js';
export type { SignFn, ClaimFields, ProofGatedCallParams, TransferParams, SendParams, SentIntent, OpenedIntent, WaitUntil, IntentStateEvent } from './resources/execute.js';
export { wholeUnitAmountProblem } from './resources/execute.js';
// EVM addresses (EIP-55), the caller's own node, and the receipt: what happened, whether the proof holds, whether the value arrived. The pure
// assembly is here; reading and verifying (`buildReceipt`) needs the verifier and is in `@certen.io/sdk/verify`. See receipt.ts.
export { toChecksumAddress, evmAddressProblem, recipientAddress } from './address.js';
// Midnight addresses (Bech32m wallet addresses and 32-byte hex), normalised to the spelling CERTEN signs. See midnight-address.ts.
export {
  Bech32mError, bech32mDecode, bech32mEncode, midnightAddressHrp, parseMidnightUnshieldedAddress, normalizeMidnightAddress, midnightUnshieldedAddress,
  midnightShieldedAddressHrp, parseMidnightShieldedAddress, midnightShieldedAddress, MIDNIGHT_CONTRACT_RECIPIENT_REASON,
} from './midnight-address.js';
export type { MidnightTargetKind, MidnightAddressResult } from './midnight-address.js';
export {
  checkEvmRpcEndpoint, evmRpcCall, readEvmChainId, assertRpcChain, readEvmBalance, readEvmBlockHeader,
} from './evm-rpc.js';
export type { EvmRpcOptions } from './evm-rpc.js';
export { snapshotRecipient, checkNativeTransferEffect, noEffectToCheck } from './effect.js';
export type { EffectState, BalanceMove, ReceiptEffect, RecipientSnapshot, NativeEffectParams } from './effect.js';
export { assembleReceipt, estimateFee, RECEIPT_VERSION, EXECUTION_SKU } from './receipt.js';
export type {
  Receipt, ReceiptVerdict, ReceiptRequest, ReceiptSigner, ReceiptStage, ReceiptProof, ReceiptProofLayer, ReceiptProofInput, ReceiptKernelLeg, ReceiptGap, OrderMatch,
  ProofVerdict, StageState, VerificationLike, AssembleReceiptInput, FeeEstimate,
} from './receipt.js';
export {
  CertenError,
  CertenAuthError,
  CertenRateLimitError,
  CertenBadRequestError,
  CertenServerError,
  CertenPaymentRequiredError,
  CertenHeaderAuthorityNotExecutableError,
  CertenIntentFailedError,
  CertenWaitTimeoutError,
  CertenProofNotAvailableError,
  CertenForeignOriginError,
  CertenWebhookSignatureError,
  HEADER_AUTHORITY_NOT_EXECUTABLE,
} from './errors.js';
export type { WebhookSignatureFailure } from './errors.js';
// Signing and verifying webhook deliveries (HMAC-SHA256 over `t.body`), the typed events, and checking a stored delivery. Pure and
// portable: built on sha256.ts, so a receiver runs the same in Node, a Worker and a browser bundle. See webhook-signature.ts.
export {
  verifyWebhookSignature, constructWebhookEvent, constructWebhookEventFromRequest, isWebhookEvent, signWebhookPayload,
  parseWebhookSignatureHeader, canonicalizeWebhookPayload, checkWebhookDelivery,
  WEBHOOK_SIGNATURE_VERSION, DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  WEBHOOK_SIGNATURE_HEADER, WEBHOOK_EVENT_HEADER, WEBHOOK_DELIVERY_HEADER, WEBHOOK_TIMESTAMP_HEADER,
} from './webhook-signature.js';
export type {
  WebhookBody, WebhookHeaders, WebhookRequestLike, VerifyWebhookOptions, WebhookVerification, VerifiedWebhookSignature, ParsedWebhookSignature,
  SignWebhookOptions, SignedWebhook, ConstructWebhookEventOptions, ReceivedWebhook, DeliverySignatureRecord, WebhookDeliveryCheck,
} from './webhook-signature.js';
export { statedCorrectionsOf, describeStatedCorrection } from './stated-correction.js';
export type { StatedCorrection, StatedOutcome } from './stated-correction.js';
export { WEBHOOK_EVENTS, isKnownWebhookEvent, WEBHOOK_DELIVERY_STATUSES, isWebhookDeliveryStatus, webhookEndpointVerified, KERNEL_ACCOUNT_RULES, isKernelAccountRule } from './webhook-events.js';
export type { WebhookEventName, WebhookEventPayloads, WebhookIntentHeader, WebhookKernelAccount, WebhookKernelPayer, WebhookKernelPayment, KernelAccountRule, WebhookDeliveryStatus } from './webhook-events.js';
// Transaction-header fields (additional authorities, deadline): the validators the SDK runs before
// sending, exported so the CLI and MCP apply the identical rules. See header-fields.ts.
export {
  normalizeAdditionalAuthorities, normalizeExpiresAt, parseDuration, expiresIn, MAX_ADDITIONAL_AUTHORITIES,
  MAX_AUTHORITY_URL_LENGTH, GATEWAY_EXPIRY_MIN_S, GATEWAY_EXPIRY_MAX_S, LOCAL_EXPIRY_MIN_S, HEADER_FIELD_ERROR_CODES,
} from './header-fields.js';
// The event that a contract call from a kernel account must name, and its topic from its signature. See call-effects.ts.
export { assertCallEffects, eventTopic, CALL_EFFECT_ERROR_CODES } from './call-effects.js';
export type { ExpectedEvent } from './call-effects.js';
// Where an intent can be and what each status means: the one table wait(), the CLI and the MCP server share. See intent-states.ts.
export {
  INTENT_STATUS_CLASS, classifyIntentStatus, isTerminalIntentStatus, intentOutcome, describeKernelEnd, kernelEffectsOpen, EXECUTION_PROOF_UNAVAILABLE,
} from './intent-states.js';
export type { IntentStatusClass, KnownIntentStatus, IntentOutcome, IntentOutcomeName } from './intent-states.js';
export { describeReasonCode, isTransactionReasonCode, REASON_CODE_DESCRIPTIONS } from './reason-codes.js';
export type { PaymentResolution } from './errors.js';
export { runDoctor, CREDENTIALLED_CHECKS } from './doctor.js';
// Whether a signature or a write may have left before an error, and what it can be asked for by. See send-state.ts.
export { askFirst, onWriteLeft, sentInWords, type SendState, type SentWrite } from './send-state.js';
// Every error code this release knew the gateway to raise (the CLI uses it to tell a code `certen errors <CODE>` explains from one it cannot). See error-codes.ts.
export { VENDORED_ERROR_CODES } from './error-codes.js';
// Readiness for one identity on one chain, and the Accumulate key page read behind it. See readiness.ts and key-page.ts.
export { runReadiness, checkGas, checkKernelFunds, payingAccount, summarizeReadiness, READINESS_CHECKS, CONTEXT_CHECKS } from './readiness.js';
export type {
  Readiness, ReadinessCheck, ReadinessContext, ReadinessFix, ReadinessParams, ReadinessState, ReadinessStatus,
} from './readiness.js';
export { readKeyPage, verifyKeyPageHolds, keyHashesOf } from './key-page.js';
export type { KeyPageReading, KeyPageHold, KeyPageReadOptions } from './key-page.js';
// Splitting a share link into token and gateway is pure string work; fetching and decoding one (which gunzips) is Node-only. See
// share-target.ts and shared-proof.ts.
export { parseShareTarget } from './share-target.js';
// execution-proof.ts: verify a bundle's component 5 (the receipt and its trie proof) with no
// dependencies and no gateway — what a counterparty runs.
export {
  verifyExecutionProof, checkAgainstHeader, executionComponentOf, decodeReceipt, verifyTrieProof,
  keccak256, rlpDecode, rlpEncodeUint, bytesFrom,
} from './execution-proof.js';
export type { ExecutionProofComponent, ExecutionVerification, DecodedReceipt, DecodedLog } from './execution-proof.js';
// Standalone for the same reason: these carry their credential in the body and need no API key,
// so a caller using OAuth is not made to hold one. See oauth.ts.
export { fetchOAuthToken, refreshOAuthToken, revokeOAuthToken } from './oauth.js';
// Exported so a caller can split `mnemonic_retrieval.url` the same way the SDK does, rather than
// writing their own regex against a string whose parts they cannot afford to get wrong.
export { parseMnemonicTarget } from './resources/identity.js';
// Standalone for the same reason as the OAuth helpers: the caller has no credential yet, and
// obtaining its first one is the entire purpose. See registration.ts.
export { redeemRegistrationToken } from './registration.js';
// Keypair-proof self-service signup — no browser, no email, nobody at CERTEN. Standalone for the
// same reason: the caller holds nothing yet. See self-signup.ts.
export { selfSignup, requestSignupChallenge, completeSignup, signupMessage } from './self-signup.js';
export {
  CertenUnfundedAccountError, CertenUnderfundedAccountError, CertenFundingUnverifiableError, movesValue, normalizeChainId, assessGas, nativeAmountOf,
  nativeTransferUri, gasFundingPlan,
} from './funding.js';
export type { FundingUnverifiableReason, GasAssessment, GasFundingPlan } from './funding.js';
// The chain catalogue: the single source the CLI and MCP derive every chain table from. See chains.ts.
export {
  CHAIN_CATALOGUE, chainInfo, chainSlug, nativeSymbolFor, faucetForChain, defaultEnabledChains, enablableChains,
  parseEnabledChains, ChainConfigurationError, gatewayServes, chainAvailability, resolveEnabledChains,
  readNativeBalance, describeUnverifiable, gasReserveFor, parseUnits, formatUnits,
} from './chains.js';
export type {
  ChainCatalogueEntry, ChainFamily, ChainSupport, ServedChain, ChainAvailability, BalanceRow, NativeBalanceReading,
} from './chains.js';
// One resolver, shared by the CLI and MCP. Two copies of this would drift — see sign-target.ts.
export { resolveSignTarget } from './sign-target.js';

export type { SignTarget } from './sign-target.js';
export type { DoctorReport, DoctorCheck, CheckStatus } from './doctor.js';
// Kernel intents, version 1: index/payload/entry/tx-hash/leaf encoders, the builder, the signing-tool review and the status types. See kernel/.
export * from './kernel/index.js';
