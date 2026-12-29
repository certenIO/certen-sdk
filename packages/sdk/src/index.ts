/**
 * The SDK's default entry (Node): everything in the browser-safe surface, plus the two parts that need Node.
 * See browser.ts for the portable half and why the split exists.
 */
export * from './browser.js';

// Standalone on purpose: redeeming a share link needs no API key and therefore no client. Node-only because a shared bundle may be
// gzipped (node:zlib). See shared-proof.ts.
export { fetchSharedProof, decodeSharedBundle } from './shared-proof.js';

// An autonomous agent's identity and every proof-gated verb it needs, composed once. Node-only: it holds and uses a local ed25519 key
// through node:crypto. See agent.ts.
export { CertenAgent, ed25519Signer } from './agent.js';
export type { AgentIntent, AgentKernelAccount, AgentKernelSetup, AgentOptions, AgentSigner, AuthorityChange, CertenAgentState, ProvisionParams } from './agent.js';

export {
  CertenSigningDataError, checkIntentSigning, checkCosigning, checkGovernanceSigning, inspectSigningData, kernelChainsFromIntent, kernelOrderFromIntent, legsFromIntent, toBaseUnits, kernelClaimsFromIntent,
  SIGNING_DATA_MISMATCH, SIGNING_DATA_ABSENT, SIGNING_VERIFIER_UNAVAILABLE, SIGNING_EXPECTATION_UNAVAILABLE,
} from './signing-check.js';
export type { SigningSummary, ExpectedLeg, ExpectedOperation, Expectation, ControlVoteOptions } from './signing-check.js';
export type { BeforeSign } from './resources/execute.js';
// Kernel intents: review, then sign and submit through the governance write_data route (Node: the signing check needs proof-verify). See kernel/write.ts.
export { writeKernelIntent, openKernelIntent, sendWithVoidsSeen, checkKernelSigningData } from './kernel/write.js';
export { isScopeRefusal, KERNEL_PAYER_SCOPE_MISSING, type KernelAccount, type RegisterKernelAccountParams, type StoppedKernelAccount } from './resources/kernel-accounts.js';
export { matchKernelPayment } from './kernel/signing.js';
// The order of the legs on several chains (C06-A8): the header's metadata, kept by CERTEN's relayer (serviced, not enforced).
export {
  KERNEL_ORDER_TEXT, KERNEL_ORDER_GUARANTEE, KERNEL_ORDER_SENTENCE, KERNEL_ORDER_DEFAULT_LEG_S, KERNEL_ORDER_NOT_UNDERSTOOD,
  kernelOrderMetadata, kernelOrderOf, kernelOrderedEnds, describeKernelOrder, kernelOrderProblem, type KernelLegOrder,
} from './kernel/order.js';
// The claims of a payment (Grant, subject, mandate, policy): the header's metadata, signed with it, and read by no kernel.
export { CLAIMS_MAX_BYTES, CLAIMS_PREFIX, claimsMetadata, claimsOfRequest, claimsProblem, claimsText, claimsWords, orderBesideClaims, readClaims, type ClaimsOrder, type ClaimsReading, type KernelClaims } from './kernel/claims.js';
export type { KernelPaymentChain, KernelPaymentRequest } from './kernel/signing.js';
export type { KernelWriteResult } from './kernel/write.js';
export { giveKernelOwnAuthority, KERNEL_AUTHORITY_SIGNERS_MISSING, type KernelOwnAuthority, type KernelOwnAuthorityParams } from './kernel/own-authority.js';
// Kernel data accounts created with their OWN authority (verifier A's OWN_AUTHORITY), signed through the governance route. See kernel/setup.ts.
export { kernelAccountPaid, openKernelAccounts, type OpenKernelAccountsParams, type OpenedKernelAccount } from './kernel/open.js';
export { DEFAULT_ACCUMULATE_RPC } from './defaults.js';
export { KERNEL_SIGNING_DECLINED, KERNEL_PLAN_CHANGED, type BeforeKernelSign, type KernelHolder, type KernelSigningPlan } from './kernel/signing-plan.js';
export { planKernelAccounts, kernelSetupSteps, kernelSetupPlan, setupKernelAccounts, separateKernelControl, kernelSeparationPlan, warmUpKernelAccount, warmUpKernelAccounts, KERNEL_ACCOUNT_PLAN_INVALID, KERNEL_WARM_UP_ITEM } from './kernel/setup.js';
export type {
  KernelAccountPlan, KernelAccountPlanParams, KernelAccountPlanned, KernelAccountSetupResult, KernelBookOperation, KernelControlSeparation, KernelPageOperation, KernelSetupParams, KernelSetupStep,
} from './kernel/setup.js';
export {
  KERNEL_CONTROL_BOOK_DIFFERS, KERNEL_CONTROL_BOOK_NAME, KERNEL_CONTROL_BOOK_SHARED, KERNEL_CONTROL_KEYS_MISSING, KERNEL_CONTROL_KEYS_TOO_FEW, KERNEL_CONTROL_KEY_SHARED,
  KERNEL_ACCOUNT_LIMITS, KERNEL_CONTROL_SIGNERS_MISSING, KERNEL_SETUP_WAITING, KERNEL_SPONSOR_KEY, KERNEL_SPONSOR_KEYS_UNKNOWN, KERNEL_TOO_MANY_KEYS, kernelLimitProblem, type KernelControlPlan, type KernelSigner,
} from './kernel/control.js';
export { KERNEL_WAITING_DIFFERS } from './kernel/node.js';
export { agentEnrollmentState, agentAuthorityOperation, agentBookDisableOperation, isUnderAdi } from './agent-enrollment.js';
export { countEntrySigners, delegatedEnvelopeDigestHex, signEntryAsOfficer, DELEGATION_STATEMENT, PRINCIPAL_DELEGATION_UNCONFIRMED, PRINCIPAL_OFFICERS_REFUSED, PRINCIPAL_PAGES_UNREADABLE } from './principal-officers.js';
export type { EntryOfficers, EntrySignature, EntrySigner, OfficerCount, PagesFrom } from './principal-officers.js';
export { buildOfficersEntry, buildPrincipalEntry, canonicalJson, coreVerdict, PRINCIPAL_ENTRY_REFUSED_BY_CORE, entryHash, entryTag, envelopeDigestHex, issueGrant, issueMandate, registerAgent, taggedPreimage, writePrincipalEntry, ENTRY_TAGS, PRINCIPAL_ACCOUNTS, PRINCIPAL_ENTRY_MALFORMED, PRINCIPAL_ENTRY_NOT_PRINCIPALS, PRINCIPAL_PAGE_INVALID, PRINCIPAL_WRITE_UNSIGNED } from './principal-entries.js';
export type { PrincipalEntry, PrincipalEntryKind, PrincipalSigner, PrincipalWriteResult } from './principal-entries.js';
export { agentKeyRemoval, cancelByRejectVote, openRejectVote, planReplacement, replaceAgent, reviewReplacement, reviewRevocation, revocationOf, revokeAgentKey, revokeGrant, revokeSeatRecord, EXPOSURE_WINDOW_STATEMENT, INTERVENTION_MALFORMED, INTERVENTION_STANDS, INTERVENTION_STOPPED, SEAT_RECORD_ROUTE, SEAT_RECORD_STATEMENT } from './principal-intervention.js';
export type { CancelResult, InterventionAct, PlannedWrite, RejectVoteOpened, ReplaceDocuments, ReplacementPlan, ReplaceResult, ReplaceWrite, RevokeGrantResult, RevokeKeyResult, SeatRecord, SeatRecordAbsence, SeatRecordAbsenceCode, SeatRecordPart } from './principal-intervention.js';
export type { AgentEnrollmentFacts, AgentEnrollmentState, AgentEnrollmentStep, AgentEnrollmentVerdict, AuthorityEntry, SignedDocumentFacts } from './agent-enrollment.js';
