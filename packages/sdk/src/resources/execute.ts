import { AxiosInstance } from 'axios';
import { checkIntentSigning, checkCosigning, CertenSigningDataError, type ControlVoteOptions, type SigningSummary } from '../signing-check.js';
import { uuid } from '../random.js';
import { omitUndefined, apiPath } from '../internal.js';
import { CertenError, CertenIntentFailedError, CertenProofNotAvailableError, CertenWaitTimeoutError } from '../errors.js';
import { classifyIntentStatus, describeKernelEnd, intentOutcome, type IntentStatusClass } from '../intent-states.js';
import { assertOwnOrigin } from '../origin.js';
import { headerFieldsBody } from '../header-fields.js';
import { assertCallEffects } from '../call-effects.js';
import { assertFundedForValue } from '../funding.js';
import { chainInfo, chainSlug } from '../chains.js';
import { recipientAddress } from '../address.js';
import { SignResource } from './sign.js';
import { IdentityResource } from './identity.js';
import type { ContractAddresses, ContractCall, HeaderFields, KernelPaymentWarning, ProofClass, TransactionExecution, TransactionIntent, TransactionResponse } from '../types.js';

/**
 * The proof-gated execution flow, as one call instead of four.
 *
 * The raw resources mirror the API: open an intent, sign what comes back, post the signature, poll, fetch
 * the proof. Every integration writes that same sequence, and every integration gets the same details
 * wrong — signing the ASCII of the hex instead of its bytes, dropping the idempotency key on a retry,
 * treating a `202` as completion, giving up during a proof cycle that legitimately takes two minutes.
 *
 * This existed twice already: once in the CARP escrow adapter and once in the example scripts, both
 * hand-rolled. Neither is escrow-shaped — it is just how you use the gateway — so it belongs here.
 *
 * YOUR KEY NEVER REACHES THIS CODE. You pass a `sign` function; the SDK hands it bytes and takes back a
 * signature. It cannot act without you.
 */

export interface SignFn {
  /** Sign the RAW BYTES of this hex string (do not hash it again, do not sign the ASCII). Return 128 hex. */
  (hashToSign: string): string | Promise<string>;
}

/** Under what a payment from a kernel account is made. Signed with it, in the header; the gateway holds each to Accumulate before it prepares anything. */
export interface ClaimFields {
  /** Whom the payment is for or about, e.g. the agent. Needs `grantRef`. `grantor` is needed when it is not the identity that pays. */
  subject?: { adi: string; type: 'agent' | 'merchant' | 'client'; grantor?: { adi: string; key_book: string }; key_book?: string; id?: string };
  /** The Grant version it is made under: the newest one. */
  grantRef?: { grantId: string; version: number; grantHash: string };
  /** The mandate version it is made under: the newest one. Needs `grantRef` and `subject`. */
  mandateRef?: { mandateId: string; version: number; mandateHash: string };
  /** The hash of the policy that you evaluated. Your word: nobody compares it. */
  policyHash?: string;
  /** The payment is above a limit for one payment, or calls something nobody can value, and waits for a signed exception. */
  exceptionRequested?: boolean;
}

export interface ProofGatedCallParams extends HeaderFields, ClaimFields {
  /** `kernel`: pay from the identity's kernel account. `fromAddress` is then the kernel, and may be left out where only one account can pay. */
  execution?: TransactionExecution;
  identityId: string;
  /** The signing identity's ADI, e.g. `acc://your-org.acme`. */
  adiUrl: string;
  /** The identity's abstract account — `msg.sender` on the destination chain. Required, except for a kernel payment. */
  fromAddress?: string;
  /** For a kernel payment: the data account that must pay, e.g. `acc://your-org.acme/kernel`. An entry on another one is refused before anything is signed. */
  account?: string;
  chain: string;
  chainId?: number;
  contractCall: ContractCall;
  /**
   * Override the CERTEN deployment addresses (anchor, abstractAccount, …). Omit unless you are
   * pointing at a non-standard deployment — the gateway applies the correct defaults.
   */
  contractAddresses?: ContractAddresses;
  sign: SignFn;
  publicKey: string;
  /** Nominate a seat on the page. Defaults to `publicKey`. */
  signerPublicKey?: string;
  /** Nominate which page of the book signs, e.g. `acc://panel.acme/book/2`. */
  signerKeyPage?: string;
  /**
   * Schedule the proof cycle: `on_demand` (default: starts now, and takes minutes, not seconds) or `on_cadence` (batched,
   * cheaper). It changes when the proof is produced, never what it proves.
   */
  proofClass?: ProofClass;
  idempotencyKey?: string;
  /**
   * Submit even if the abstract account is known to hold no gas.
   *
   * The guard refuses only on a POSITIVELY OBSERVED zero balance, because an intent that moves
   * value from an empty account is accepted, signed, submitted, and then parks at `anchoring`
   * forever with nothing reporting why. Set this when you are deliberately exercising that path.
   */
  skipFundingCheck?: boolean;
  /**
   * Called with what the signature will authorise, after the transaction the gateway returned was rebuilt and matched the request and
   * before anything is signed. Throw, or return `false`, to decline: nothing is signed.
   */
  beforeSign?: BeforeSign;
}

export interface TransferParams extends HeaderFields, ClaimFields {
  /** `kernel`: pay from the identity's kernel account. `fromAddress` is then the kernel, and may be left out where only one account can pay. */
  execution?: TransactionExecution;
  identityId: string;
  /**
   * The signing identity's ADI, e.g. `acc://your-org.acme`.
   *
   * REQUIRED. Its absence is why this method never worked: the upstream native-transfer path reads
   * `intent.adiUrl` with no null check, so an intent without one threw upstream and came back as a
   * bodyless `502` — which reads as "the gateway is down", not "you omitted a field". See
   * certenIO/accumulate-api-bridge#1.
   *
   * Requiring it is not a breaking change in practice: every call that omitted it failed, so there
   * is no working code to break. It is the only one of the four fields that path needs which the
   * caller must supply — `id`, `initiatedBy` and `timestamp` are generated below.
   */
  adiUrl: string;
  fromChain: string;
  toChain: string;
  /** Required, except for a kernel payment. */
  fromAddress?: string;
  /** For a kernel payment: the data account that must pay, e.g. `acc://your-org.acme/kernel`. An entry on another one is refused before anything is signed. */
  account?: string;
  toAddress: string;
  /**
   * WHOLE UNITS as a decimal STRING: `"0.001"` is a thousandth of an ETH, `"1"` is one ETH.
   *
   * Not wei. The bridge multiplies this by the chain's decimals (`convertToBaseUnits`), so a caller
   * who sends wei here moves 10^18 times what they meant — and "1" for one wei moves a whole ETH,
   * which succeeds silently on a funded account. This comment said "base units (wei)" until
   * 2026-09-03, the exact inverse of what the wire does; the gateway's own schema had documented the
   * same inversion on the multi-leg shape since 2026-08-11. `transfer()` now refuses an integer of
   * ten or more digits, because no one means 10^9 whole ETH and everyone who writes it meant wei.
   *
   * A string, never a number: JSON numbers lose precision past 2^53 and "0.1" is not exactly 0.1.
   * Contrast `ContractCall.value`, which IS wei, because it is forwarded verbatim into the call.
   */
  amount: string;
  tokenSymbol?: string;
  /**
   * Midnight only: what the recipient is. `user` (the default) is an unshielded wallet address; `shielded` pays a shielded coin to a shielded
   * address (`toAddress` is then `mn_shield-addr_<networkId>1...`, which carries both its coin key and its encryption key) and needs
   * `tokenAddress` and `tokenDecimals`: there is no shielded NIGHT. `contract` is refused before signing (a Midnight contract cannot be paid
   * by an account transfer).
   */
  targetKind?: 'user' | 'shielded' | 'contract';
  /** Midnight only: the token type moved, 64 hex characters (NIGHT when absent; required for a shielded transfer). Sent to the bridge verbatim. */
  tokenAddress?: string;
  /** Midnight only: the decimals of `tokenAddress`'s token (an integer from 0 to 36), in which `amount` is read. Required with `tokenAddress`. */
  tokenDecimals?: number;
  sign: SignFn;
  publicKey: string;
  signerPublicKey?: string;
  signerKeyPage?: string;
  /**
   * Schedule the proof cycle: `on_demand` (default: starts now, and takes minutes, not seconds) or `on_cadence` (batched,
   * cheaper). It changes when the proof is produced, never what it proves.
   */
  proofClass?: ProofClass;
  idempotencyKey?: string;
  /** Submit even if the abstract account is known to hold no gas. See ProofGatedCallParams. */
  skipFundingCheck?: boolean;
  /** See ProofGatedCallParams. */
  beforeSign?: BeforeSign;
}

/**
 * `send`: a native transfer from an identity, with everything the identity already knows filled in.
 *
 * `transfer` wants the ADI and the abstract account written out, and omitting either produced a bodyless 502. A caller holding an identity id
 * should not have to look both up; `call` has always derived them and `send` is the same idea for a transfer. Everything else is a
 * `transfer` parameter and means the same thing.
 */
export interface SendParams extends HeaderFields, ClaimFields {
  /** `kernel`: pay from the identity's kernel account. `fromAddress` is then the kernel, and may be left out where only one account can pay. */
  execution?: TransactionExecution;
  identityId: string;
  /** The chain the value lands on, e.g. `base-sepolia`. */
  chain: string;
  /** The recipient: an EVM address. A mixed-case address whose EIP-55 checksum does not hold is refused. */
  toAddress: string;
  /** WHOLE UNITS as a decimal STRING (see `TransferParams.amount`). */
  amount: string;
  /**
   * The asset, when the caller names one. Only the chain's native token can be sent this way: what a token transfer moves (its contract and
   * decimals) is chosen downstream, so it cannot be checked before signing, and nothing is signed that cannot be checked. Anything else is
   * refused by name rather than guessed ("ETH" on a chain whose gas is TEL is not sent as TEL).
   */
  asset?: string;
  /** Skip the lookup of the ADI. */
  adiUrl?: string;
  /** Skip the lookup of the abstract account (`msg.sender` on the chain). */
  fromAddress?: string;
  /** See TransferParams. */
  account?: string;
  fromChain?: string;
  sign: SignFn;
  publicKey: string;
  signerPublicKey?: string;
  signerKeyPage?: string;
  proofClass?: ProofClass;
  idempotencyKey?: string;
  skipFundingCheck?: boolean;
  beforeSign?: BeforeSign;
}

/** What `send` opened, with the two values it derived so the caller can show them. */
export interface SentIntent extends OpenedIntent {
  adiUrl: string;
  /** Absent when a kernel payment left the choice of the account to the gateway; `signing.legs[0].from` is the account then. */
  fromAddress?: string;
  chain: string;
}

/**
 * Refuse locally what the gateway would either reject as a bodyless 502 or, worse, accept.
 *
 * - `adiUrl` missing: the upstream path dereferences it with no null check. TypeScript makes it
 *   required, but a JavaScript caller or a spread from a partial object still reaches here.
 * - `amount` not a decimal string: the bridge's converter splits on "." and pads; anything else is
 *   garbage in, and garbage here is money.
 * - `amount` an integer of ten or more digits: that is wei written into a whole-unit field. The
 *   largest native supply on any supported chain is under 10^9 whole units, so no genuine transfer
 *   trips this and every mistaken one does.
 */
export function assertTransferParams(p: TransferParams): void {
  if (!p.adiUrl || !p.adiUrl.startsWith('acc://')) {
    throw new Error('transfer: adiUrl is required (the signing identity\'s ADI, e.g. acc://your-org.acme)');
  }
  const problem = wholeUnitAmountProblem(p.amount);
  if (problem) throw new Error(`transfer: ${problem}`);
}

/**
 * What is wrong with an amount that is meant to be in WHOLE units, or undefined when nothing is.
 *
 * One rule for every place a person or a program writes such an amount - the transfer itself and anything that asks "could this be
 * sent" (`certen status --amount`) - so they cannot disagree about what a mistake looks like.
 */
export function wholeUnitAmountProblem(value: unknown): string | undefined {
  const amount = String(value ?? '');
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    return `amount must be a decimal string in WHOLE units, e.g. "0.001" — got ${JSON.stringify(value)}`;
  }
  if (/^\d{10,}$/.test(amount)) {
    return `amount "${amount}" looks like wei. This field is WHOLE units — "0.001" for a thousandth of an ETH. `
      + 'The bridge multiplies by the chain decimals, so wei here moves 10^18 times what you meant.';
  }
  return undefined;
}

/** See `ProofGatedCallParams.beforeSign`. */
export type BeforeSign = (summary: SigningSummary) => boolean | void | Promise<boolean | void>;

export interface OpenedIntent {
  intentId: string;
  /** What the signature authorised, as rebuilt from the transaction the gateway returned (see signing-check.ts). */
  signing?: SigningSummary;
  accumTxHash?: string;
  signingMode?: string;
  /** Kernel payment: `submitted`, or `queued` when other writes to the same account go first. */
  status?: string;
  warnings?: KernelPaymentWarning[];
}

/**
 * What `wait()` stops at. `terminal` (the default) is any final state: `completed`, `completed_unproven` or a failure.
 * `executed` also returns as soon as the action has executed on its chain, without waiting for its proof bundle.
 */
export type WaitUntil = 'terminal' | 'executed';

/** One change of status seen by `wait()`, delivered to `onState`. */
export interface IntentStateEvent {
  intentId: string;
  /** The gateway's status, verbatim. */
  status: string;
  /** What the status means for a waiting caller; see `intent-states.ts`. `executed` is not terminal and not a failure. */
  class: IntentStatusClass;
  /** The response that carried it. */
  transaction: TransactionResponse;
}

/**
 * Proof fetches get a longer budget than the client's 30s default.
 *
 * Measured against the live gateway: fetching the Accumulate merkle receipt exceeded 30s and failed
 * as `NETWORK_ERROR`. Retrieving evidence for an already-completed transaction is exactly the call
 * that should wait rather than fail — nothing is pending on it, and the alternative is telling a
 * caller their proof does not exist when it does. Override per call with `proof(id, { timeoutMs })`.
 */
const PROOF_TIMEOUT_MS = 120_000;

export class ExecuteResource {
  constructor(
    private http: AxiosInstance,
    private newIdempotencyKey: () => string,
  ) {}

  /**
   * Authorize an arbitrary contract call, gated on proof.
   *
   * Opens the intent, signs what the gateway returns, and posts the signature back. Resolves once YOUR
   * signature is in — which on an M-of-N page is not the same as executed. Follow with `wait()`.
   */
  async contractCall(p: ProofGatedCallParams): Promise<OpenedIntent> {
    // Local checks first: a malformed header field costs a message, not a portfolio read.
    const header = headerFieldsBody(p);

    if (p.execution === 'kernel') {
      // No `amount`: a leg's amount is in whole units, and the value of a call is in wei, inside the call.
      return this.openKernel(p, { legId: 'leg-1', chain: p.chain, chainId: p.chainId, fromAddress: p.fromAddress, contractCall: p.contractCall }, header);
    }
    refuseClaims('contractCall', p);
    if (!p.fromAddress) throw new Error('contractCall: fromAddress is required (the identity\'s abstract account on the chain)');

    // Before the intent exists, not after: an intent that can never execute should never be
    // opened. A call forwarding no value is unaffected — the guard checks the amount first.
    if (!p.skipFundingCheck) {
      await assertFundedForValue(this.http, {
        identityId: p.identityId,
        chain: p.chain,
        amount: p.contractCall.value,
        // A call's value is wei, unlike a transfer's whole-unit amount.
        amountUnit: 'base',
      });
    }

    const intent: TransactionIntent = {
      adiUrl: p.adiUrl,
      legs: [{
        legId: 'leg-1',
        chain: p.chain,
        chainId: p.chainId,
        fromAddress: p.fromAddress,
        toAddress: p.contractCall.target,
        // The leg's value must match the call's, or a payable call goes out with the wrong wei attached
        // and the proof faithfully proves the wrong call.
        amount: p.contractCall.value ?? '0',
        contractCall: p.contractCall,
      }],
    };

    return this.open({
      identity_id: p.identityId,
      intent,
      // NOT the call target. `contract_addresses` names the CERTEN deployment (anchor, anchorV2,
      // abstractAccount, entryPoint, factory) and must be an OBJECT — this sent `[target]`, which
      // the endpoint rejects with `/contract_addresses must be object`, so every contractCall
      // failed with a 400 naming a field the caller never set. The gateway applies the right
      // defaults when it is omitted, so omitting it is correct; `contractAddresses` overrides it
      // only for a non-standard deployment.
      contract_addresses: p.contractAddresses,
      signer_public_key: p.signerPublicKey ?? p.publicKey,
      proof_class: p.proofClass,
      signer_key_page: p.signerKeyPage,
      ...header,
    }, p.sign, p.signerPublicKey ?? p.publicKey, p.idempotencyKey, p.beforeSign);
  }

  /** Authorize a native transfer, gated on proof. Same flow, simpler intent. */
  async transfer(p: TransferParams): Promise<OpenedIntent> {
    const header = headerFieldsBody(p);

    if (p.execution === 'kernel') {
      assertTransferParams(p);
      if (p.fromChain !== 'accumulate' && chainInfo(p.fromChain)?.slug !== chainInfo(p.toChain)?.slug) throw new Error('transfer: a kernel account pays on its own chain, so fromChain is toChain or "accumulate"');
      return this.openKernel(p, {
        legId: 'leg-1', chain: p.toChain, fromAddress: p.fromAddress, toAddress: p.toAddress, amount: p.amount,
        tokenSymbol: p.tokenSymbol, tokenAddress: p.tokenAddress, tokenDecimals: p.tokenDecimals, targetKind: p.targetKind,
      }, header);
    }
    refuseClaims('transfer', p);
    if (!p.fromAddress) throw new Error('transfer: fromAddress is required (the identity\'s abstract account on the chain)');

    if (!p.skipFundingCheck) {
      await assertFundedForValue(this.http, {
        identityId: p.identityId,
        // The abstract account that pays is the one on the chain the value lands on.
        chain: p.toChain,
        amount: p.amount,
        // A named token type is not the native token: only the gas is judged, as for any token.
        tokenSymbol: p.tokenSymbol ?? (p.tokenAddress ? p.tokenAddress : undefined),
      });
    }

    assertTransferParams(p);
    return this.open({
      identity_id: p.identityId,
      intent: {
        // The upstream native-transfer path requires adiUrl, id, initiatedBy AND timestamp, none of
        // which appear in the transfer shape the API documents. Omitting any one of them produces a
        // bodyless 502 rather than a validation error: `adiUrl` is dereferenced with no null check,
        // and `new Date(intent.timestamp).toISOString()` throws RangeError on undefined. Verified
        // field by field against the live gateway — see certenIO/accumulate-api-bridge#1.
        //
        // The multi-leg branch upstream already defaults id/initiatedBy/timestamp itself; this path
        // does not, so the SDK supplies them. Once the upstream defaults them too, these become
        // harmless no-ops rather than load-bearing.
        adiUrl: p.adiUrl,
        id: uuid(),
        initiatedBy: p.adiUrl,
        timestamp: Date.now(),
        fromChain: p.fromChain,
        toChain: p.toChain,
        fromAddress: p.fromAddress,
        toAddress: p.toAddress,
        amount: p.amount,
        tokenSymbol: p.tokenSymbol,
        tokenAddress: p.tokenAddress,
        tokenDecimals: p.tokenDecimals,
        targetKind: p.targetKind,
      },
      signer_public_key: p.signerPublicKey ?? p.publicKey,
      proof_class: p.proofClass,
      signer_key_page: p.signerKeyPage,
      ...header,
    }, p.sign, p.signerPublicKey ?? p.publicKey, p.idempotencyKey, p.beforeSign);
  }

  /**
   * Authorize a native transfer from an identity, deriving the ADI and the abstract account from it.
   *
   * Every refusal below happens before the network is touched or, when the identity must be read, before anything is opened or signed:
   * a recipient that is not an address (or whose checksum fails), an asset that is not the chain's native token, an amount that is zero or
   * looks like wei, a chain the catalogue does not know. The signature check that follows (`transfer` → `checkIntentSigning`) is not optional.
   */
  async send(p: SendParams): Promise<SentIntent> {
    const info = chainInfo(p.chain);
    if (!info) {
      throw new CertenError(`certen: send: "${p.chain}" is not a chain this client knows, so what a transfer there moves cannot be checked before signing.`, 0, 'UNSUPPORTED_CHAIN');
    }
    // By the chain's family: an EVM address (EIP-55 checked) on an EVM chain; a wallet address or 32-byte hex on a Midnight network,
    // normalised to the 64 hex digits the leg signs, and refused when its prefix names another Midnight network.
    const recipient = recipientAddress(info.slug, p.toAddress);
    if (!recipient.ok) throw new CertenError(`certen: send: ${recipient.problem}`, 0, 'INVALID_ADDRESS');
    const toAddress = recipient.address;
    const asset = p.asset?.trim();
    if (asset && asset.toUpperCase() !== info.nativeSymbol.toUpperCase()) {
      throw new CertenError(
        `certen: send: ${info.slug} moves ${info.nativeSymbol}, not ${asset}. Only a chain's native token can be sent this way: what a token transfer moves `
        + '(the token contract and its decimals) is chosen downstream, so it cannot be checked before signing, and nothing is signed that cannot be checked.',
        0, 'UNSUPPORTED_ASSET',
      );
    }
    const amountProblem = wholeUnitAmountProblem(p.amount);
    if (amountProblem) throw new CertenError(`certen: send: ${amountProblem}`, 0, 'INVALID_AMOUNT');
    if (!/[1-9]/.test(p.amount)) throw new CertenError('certen: send: the amount must be greater than zero.', 0, 'INVALID_AMOUNT');

    let adiUrl = p.adiUrl;
    let fromAddress = p.fromAddress;
    const kernel = p.execution === 'kernel';
    if (!adiUrl || (!fromAddress && !kernel)) {
      const identity = await new IdentityResource(this.http).get(p.identityId, { include: [] });
      if (identity.can_sign === false) {
        throw new CertenError(`certen: send: identity ${identity.adi_url} cannot sign - its key page is not held by your key. This would fail at the signing step.`, 0, 'IDENTITY_CANNOT_SIGN');
      }
      adiUrl ??= identity.adi_url;
      if (!kernel) fromAddress ??= (identity.chain_accounts ?? []).find((a) => chainSlug(a.chain_id) === info.slug && a.address)?.address;
      if (!fromAddress && !kernel) {
        throw new CertenError(
          `certen: send: identity ${identity.adi_url} has no abstract account on ${info.slug}, so it has no msg.sender there. Link the chain first.`,
          0, 'NO_ABSTRACT_ACCOUNT',
        );
      }
    }

    const opened = await this.transfer({
      execution: p.execution,
      identityId: p.identityId,
      adiUrl: adiUrl!,
      fromChain: p.fromChain ?? 'accumulate',
      toChain: info.slug,
      fromAddress,
      account: p.account,
      ...claimFields(p),
      toAddress,
      amount: p.amount,
      sign: p.sign,
      publicKey: p.publicKey,
      signerPublicKey: p.signerPublicKey,
      signerKeyPage: p.signerKeyPage,
      proofClass: p.proofClass,
      idempotencyKey: p.idempotencyKey,
      skipFundingCheck: p.skipFundingCheck,
      beforeSign: p.beforeSign,
      additionalAuthorities: p.additionalAuthorities,
      expiresAt: p.expiresAt,
    });
    return { ...opened, adiUrl: adiUrl!, fromAddress, chain: info.slug };
  }

  /**
   * Add a co-signature to a transaction another seat opened — the second half of an M-of-N panel.
   *
   * `vote` is a lowercase string: `approve`, `reject`, or `abstain`. Not `accept`, and not a number. The
   * vote is folded into the signature preimage, so it is fixed when the signing data is created — you
   * cannot ask for signing data and decide the vote afterwards.
   */
  async cosign(p: {
    accumTxHash: string;
    identity: string;
    signerUrl: string;
    publicKey: string;
    sign: SignFn;
    vote?: 'approve' | 'reject' | 'abstain';
    beforeSign?: BeforeSign;
  } & ControlVoteOptions): Promise<Record<string, unknown>> {
    const prep = await new SignResource(this.http).create({
      type: 'pending_tx',
      targetId: p.accumTxHash,
      identity: p.identity,
      signerUrl: p.signerUrl,
      publicKey: p.publicKey,
      vote: p.vote ?? 'approve',
    });

    // `POST /v1/sign` names the bytes `data_for_signature`; only the intent flow calls it
    // `hash_to_sign`. This used to read both because the raw post returned `any` — going through
    // the typed resource makes the second name a compile error, and it never arrives here.
    if (!prep?.signing_data?.data_for_signature) throw new Error(`certen: no signing data returned for ${p.accumTxHash}`);
    // A spent sign_request_id 404s rather than replaying, so never retry by resubmitting — request fresh
    // signing data instead.
    const url = prep.submit_url ?? apiPath`/v1/sign/${prep.sign_request_id}/signature`;
    // The gateway names where the signature goes; it must be the gateway. Checked before anything is signed, not only before it is sent.
    assertOwnOrigin(url, this.http.defaults.baseURL, 'submit_url');
    // What is about to be signed is rebuilt from the transaction the gateway returned and checked against THIS request: the existing
    // transaction's own hash, the vote, the key and the page. A mismatch, or no transaction to rebuild, throws before any signature.
    const summary = await checkCosigning(prep.signing_data, { transactionHash: p.accumTxHash, signerPublicKey: p.publicKey, signerKeyPage: p.signerUrl, vote: p.vote ?? 'approve',
      ...(p.release !== undefined ? { release: p.release } : {}), ...(p.acceptUnlistedVerifiers !== undefined ? { acceptUnlistedVerifiers: p.acceptUnlistedVerifiers } : {}) });
    await confirm(p.beforeSign, summary);

    // The hash that was recomputed here, never a field of the answer.
    const signature = await p.sign(summary.hashes.toSign);
    const { data } = await this.http.post(url, { signature, public_key: p.publicKey });
    return data;
  }

  /**
   * Poll an intent to a terminal state.
   *
   * A payment runs after its zero-knowledge proof is made: about half an hour for each proof, one after the other. So the default budget is 90 minutes, and a timeout of a minute or ten will fire on
   * a healthy intent. Running out of time is `CertenWaitTimeoutError`: the intent is NOT failed and may yet complete, so
   * check it again (`transaction.get`) or wait again; never open a second one.
   *
   * What each status does (one table, `intent-states.ts`):
   * - `completed` / `proven`: resolves. Executed and proven.
   * - `completed_unproven`: RESOLVES, with that status. The action executed but its proof can never be produced, so this is not a
   *   failure and not "completed"; read it with `intentOutcome(tx)` (`outcome: 'completed_unproven'`,
   *   `reason: 'execution_proof_unavailable'`).
   * - `executed`: not terminal. The action ran and the proof bundle is pending, so `wait()` keeps polling; it is reported through
   *   `onState`, and `until: 'executed'` returns at it instead. A payment from a kernel account that the gateway has closed at `executed` RESOLVES: no record on
   *   Accumulate will come. `intentOutcome(tx).partial` says that only a part of it ran, and `describeKernelEnd(tx)` whether its evidence is there yet.
   * - `failed` / `expired`: throws `CertenIntentFailedError`.
   * - anything else: keeps polling. If time runs out, throws `CertenWaitTimeoutError` carrying the last status (an unrecognised
   *   one is reported as `unknown`, never assumed terminal).
   */
  async wait(
    intentId: string,
    { timeoutMs = 5_400_000, intervalMs = 15_000, onPoll, onState, until = 'terminal', signal }: {
      timeoutMs?: number;
      intervalMs?: number;
      /** Called with every poll's response. */
      onPoll?: (tx: TransactionResponse) => void;
      /** Called once per change of status (including the first), with its class. */
      onState?: (event: IntentStateEvent) => void;
      /** Return at `executed` (the action ran; proof pending) instead of waiting for a final state. */
      until?: WaitUntil;
      /**
       * Stop waiting when this fires. Throws `CertenError` `WAIT_ABORTED`: the intent is NOT cancelled, it keeps running on the
       * gateway, and the error carries its id and last status so the caller can say how to pick the wait back up.
       */
      signal?: AbortSignal;
    } = {},
  ): Promise<TransactionResponse> {
    if (until !== 'terminal' && until !== 'executed') {
      throw new Error(`certen: wait \`until\` must be 'terminal' or 'executed', got ${JSON.stringify(until)}`);
    }
    const deadline = Date.now() + timeoutMs;
    let last: TransactionResponse | undefined;
    let lastStatus: string | undefined;
    const aborted = (): CertenError => new CertenError(
      `certen: stopped waiting for intent ${intentId}${lastStatus ? ` (last status ${lastStatus})` : ''}. The intent keeps running.`,
      0, 'WAIT_ABORTED', { details: { intent_id: intentId, last_status: lastStatus ?? null } },
    );
    while (Date.now() < deadline) {
      if (signal?.aborted) throw aborted();
      // One poll that times out or meets a 5xx is not the end of the intent. The client already
      // retries such a request a few times; if it still fails, keep waiting for the deadline the
      // caller set rather than throwing away a wait that may be minutes in — a slow gateway answer
      // used to abort a proof-gated call that then completed on chain anyway.
      let data: unknown;
      try { ({ data } = await this.http.get(apiPath`/v1/transaction/${intentId}`, signal ? { signal } : undefined)); }
      catch (err) {
        if (signal?.aborted) throw aborted();
        if (err instanceof CertenError && err.isRetryable && Date.now() + intervalMs < deadline) { await sleepUnlessAborted(intervalMs, signal); continue; }
        throw err;
      }
      last = data as TransactionResponse;
      onPoll?.(last);
      const outcome = intentOutcome(last);
      if (outcome.status !== lastStatus) {
        lastStatus = outcome.status;
        onState?.({ intentId, status: outcome.status, class: outcome.class, transaction: last });
      }
      switch (outcome.class) {
        case 'terminal_success':
        case 'terminal_gas_only':
          return last;
        case 'executed':
          // Closed by the gateway: a payment from a kernel account whose record on Accumulate will not come.
          if (until === 'executed' || outcome.terminal) return last;
          break;
        case 'terminal_failure': {
          const msg = (last as unknown as { error_message?: string }).error_message ?? '';
          // The reason travels with the error: `expired`, `expectation_unmet` and `target_reverted`
          // want three different responses, and a caller should not have to re-fetch to tell them apart.
          const reason = last.reason_code ?? null;
          const end = describeKernelEnd(last);
          throw new CertenIntentFailedError(
            `certen: intent ${intentId} ${outcome.status}${reason ? ` (${reason})` : ''}${msg ? `: ${msg}` : ''}${end ? `${/[.!?]$/.test(msg) ? '' : '.'} ${end}` : ''}`,
            intentId, reason, last,
          );
        }
        default:
          break; // in_flight, or a status this client does not know: not terminal, keep waiting
      }
      // Never sleep past the caller's deadline: a 100ms budget with the default 8s interval used to take 8s to give up.
      await sleepUnlessAborted(Math.max(0, Math.min(intervalMs, deadline - Date.now())), signal);
    }
    if (signal?.aborted) throw aborted();
    // Deliberately neither success nor failure — the intent may still complete. Say which it is.
    const seen = lastStatus ?? null;
    const cls = seen === null ? null : classifyIntentStatus(seen);
    throw new CertenWaitTimeoutError(
      `certen: intent ${intentId} still ${seen ?? 'unknown'} after ${timeoutMs}ms`
      + (cls === 'unknown' ? ' (a status this client does not recognise)' : '')
      + (cls === 'executed' ? ' (the action executed; its proof is still being produced)' : ''),
      intentId, timeoutMs, seen, cls, last,
    );
  }

  /**
   * The evidence to hand a counterparty, so they verify rather than trust.
   *
   * Falls back to the Accumulate merkle receipt when there is no cross-chain `proof_id` — which is the
   * normal case for a governance or authorization transaction, and the case where a naive lookup returns
   * empty and looks like a bug.
   */
  async proof(
    intentId: string,
    { timeoutMs = PROOF_TIMEOUT_MS }: { timeoutMs?: number } = {},
  ): Promise<
    | { kind: 'certen-proof'; proofId: string; proof: unknown; intent: TransactionResponse }
    | { kind: 'accumulate-receipt'; txHash: string; receipt: unknown; intent: TransactionResponse }
  > {
    const { data: intent } = await this.http.get(apiPath`/v1/transaction/${intentId}`);
    const proofId = (intent as { proof_id?: string }).proof_id;
    if (proofId) {
      const { data: proof } = await this.http.get(apiPath`/v1/proof/${proofId}`, { timeout: timeoutMs });
      return { kind: 'certen-proof', proofId, proof, intent };
    }
    const hash = String((intent as { accum_tx_hash?: string }).accum_tx_hash ?? '').match(/([a-f0-9]{64})/)?.[1];
    if (!hash) {
      // Which kind of "nothing" it is decides what the caller does next, so say it rather than collapsing them.
      const o = intentOutcome(intent as { status?: unknown; reason_code?: unknown });
      const reason = o.outcome === 'executed' ? 'proof_pending'
        : o.outcome === 'completed_unproven' ? 'execution_proof_unavailable'
        : 'not_assigned';
      throw new CertenProofNotAvailableError(
        `certen: intent ${intentId} has neither a proof_id nor an Accumulate transaction hash`
        + (reason === 'proof_pending' ? ' (the action executed; its proof is still being produced)' : '')
        + (reason === 'execution_proof_unavailable' ? ' (the action executed and its proof can never be produced)' : ''),
        intentId, reason, intent,
      );
    }
    const { data: receipt } = await this.http.get(apiPath`/v1/proof/tx/${hash}/receipt`, { timeout: timeoutMs });
    return { kind: 'accumulate-receipt', txHash: hash, receipt, intent };
  }

  // ── shared open-and-sign ──────────────────────────────────────────────────────────────────────────

  /** One leg from a kernel account. The funds of the account are not looked at here: they are not among what the gateway reports for an identity. */
  private openKernel(p: ProofGatedCallParams | TransferParams, leg: Record<string, unknown>, header: Record<string, unknown>): Promise<OpenedIntent> {
    const publicKey = p.signerPublicKey ?? p.publicKey;
    assertCallEffects({ legs: [leg] });
    const { subject, ...inIntent } = claimFields(p);
    return this.open({
      identity_id: p.identityId, execution: 'kernel', intent: { adiUrl: p.adiUrl, ...(p.account ? { account: p.account } : {}), legs: [omitUndefined(leg)], ...inIntent },
      ...(subject ? { subject } : {}),
      signer_public_key: publicKey, signer_key_page: p.signerKeyPage, proof_class: p.proofClass, ...header,
    }, p.sign, publicKey, p.idempotencyKey, p.beforeSign);
  }

  private async open(
    body: Record<string, unknown>,
    sign: SignFn,
    publicKey: string,
    idempotencyKey?: string,
    beforeSign?: BeforeSign,
  ): Promise<OpenedIntent> {
    // An Idempotency-Key is not optional. A network error here is indistinguishable from success, and a
    // retry without one opens a SECOND intent — which on a value transfer means paying twice.
    const key = idempotencyKey ?? this.newIdempotencyKey();
    const { data: prep } = await this.http.post('/v1/transaction', omitUndefined(body), {
      headers: { 'Idempotency-Key': key },
    });

    const kernel = body.execution === 'kernel';
    const sd = (prep as { signing_data?: { hash_to_sign?: string; transaction_hash?: string } }).signing_data;
    if (!sd?.hash_to_sign) {
      // Provider mode (the gateway holds a key) returns no signing data. Continuing would let the caller
      // believe they authorized something they never signed.
      throw new Error(
        `certen: no signing_data on intent ${(prep as { intent_id?: string }).intent_id} `
        + `(signing_mode=${(prep as { signing_mode?: string }).signing_mode}). This flow requires external `
        + 'mode, where you hold the key.',
      );
    }

    // Where the signature goes is named by the response, so it is checked BEFORE anything is signed: a foreign url means the response
    // cannot be trusted, and a signature produced for it would be one more thing to leak.
    const submitUrl = (prep as { submit_url?: string }).submit_url
      ?? apiPath`/v1/transaction/${(prep as { intent_id?: string }).intent_id}/signature`;
    assertOwnOrigin(submitUrl, this.http.defaults.baseURL, 'submit_url');

    // Rebuild the transaction the gateway returned, recompute every hash, and compare what it would authorise with what was asked for.
    // Any disagreement throws here, before a signature exists. There is no way to sign without this.
    const intent = (body.intent ?? {}) as Record<string, unknown>;
    const summary = await checkIntentSigning((prep as { signing_data: unknown }).signing_data, {
      intentId: (prep as { intent_id?: string }).intent_id,
      adiUrl: String(intent.adiUrl ?? ''),
      intent,
      signerPublicKey: publicKey,
      signerKeyPage: body.signer_key_page as string | undefined,
      additionalAuthorities: body.additional_authorities as string[] | undefined,
      expiresAt: body.expires_at as string | undefined,
      subject: body.subject,
      ...(kernel ? { execution: 'kernel' as const } : {}),
    });
    const opened: OpenedIntent = {
      signing: summary,
      intentId: (prep as { intent_id: string }).intent_id,
      // Recomputed here for a kernel payment: a receipt is held to it.
      accumTxHash: kernel ? summary.hashes.transaction : sd.transaction_hash,
      signingMode: (prep as { signing_mode?: string }).signing_mode,
      ...(kernel ? { status: (prep as { status?: string }).status, warnings: (prep as { warnings?: KernelPaymentWarning[] }).warnings ?? [] } : {}),
    };
    // The same key again after the signature was in, or an identity the gateway signs for: there is nothing left to sign.
    if (kernel && opened.status !== 'signing_required') return opened;
    await confirm(beforeSign, summary);

    const signature = await sign(sd.hash_to_sign);
    const { data: done } = await this.http.post(submitUrl, { signature, public_key: publicKey });
    return kernel ? { ...opened, status: (done as { status?: string } | undefined)?.status ?? 'submitted' } : opened;
  }
}

const CLAIM_FIELDS = ['subject', 'grantRef', 'mandateRef', 'policyHash', 'exceptionRequested'] as const;
/** One letter more, less, other, or two that changed places: 1 each. */
function lettersApart(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? d[i - 2]![j - 2]! + 1 : Infinity;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), swapped);
    }
  }
  return d[a.length]![b.length]!;
}
/** The claim that a parameter of another name was meant to be. */
function claimMeantBy(name: string): string | undefined {
  const plain = name.toLowerCase().replace(/[^a-z]/g, '');
  const begins = /^(grant|mandate|exception|subject|claim|policyh)/.exec(plain)?.[1];
  return CLAIM_FIELDS.find((k) => k.toLowerCase().startsWith(begins ?? '-')) ?? CLAIM_FIELDS.find((k) => lettersApart(plain, k.toLowerCase()) <= (k === 'subject' ? 1 : 2)) ?? (begins ? 'grantRef' : undefined);
}
/**
 * The claims among the parameters of an action, and nothing else of them. A payment without the claim that was meant would be signed as one that claims nothing, so a claim that is there without a value,
 * and a name that is nearly one, are refused.
 */
export function claimFields(p: ClaimFields): ClaimFields {
  const refuse = (why: string): never => { throw new CertenError(`certen: ${why}. Nothing was asked for or signed.`, 0, 'INVALID_ARGUMENT'); };
  for (const k of Object.keys(p)) {
    if ((CLAIM_FIELDS as readonly string[]).includes(k)) { if (p[k as keyof ClaimFields] === undefined) refuse(`${k} is there and undefined: leave it out for a payment that claims nothing by it, or give it its value`); continue; }
    const meant = claimMeantBy(k);
    if (meant !== undefined) refuse(`${JSON.stringify(k)} is no parameter of a payment. Is ${meant} meant? The claims are ${CLAIM_FIELDS.join(', ')}`);
  }
  return Object.fromEntries(CLAIM_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
}

/** Claims are never dropped without a word: only a payment from a kernel account has the place for them. */
function refuseClaims(where: string, p: ClaimFields): void {
  const [named] = Object.keys(claimFields(p));
  if (named) throw new Error(`${where}: ${named} goes with a payment from a kernel account (execution: 'kernel')`);
}

/** The caller's last word: it sees what the signature authorises, and may decline. */
async function confirm(beforeSign: BeforeSign | undefined, summary: SigningSummary): Promise<void> {
  if (!beforeSign) return;
  if ((await beforeSign(summary)) === false) {
    throw new CertenSigningDataError('certen: signing declined by the caller after reading what it would authorise. Nothing was signed.', 'SIGNING_DECLINED');
  }
}

/** Sleep, but wake the moment the signal fires: a Ctrl-C should not wait out a poll interval. Resolves (never rejects); the caller checks the signal. */
function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
