import { AxiosInstance } from 'axios';
import { CertenError } from '../errors.js';
import { paginate, type CertenClient } from '../client.js';
import { verifyReceipt } from '../verify-receipt.js';
import type {
  BalanceResponse,
  QuoteResponse,
  ObligationsResponse,
  DepositTarget,
  DepositIntentStatus,
  PaymentRecord,
  PricingCatalog,
  PayerAddress,
  LedgerEntry,
  ReceiptSummary,
  Receipt,
  ReceiptProof,
  VerificationKeys,
  ReceiptVerification,
  Pagination,
} from '../types.js';
import { apiPath } from '../internal.js';


/**
 * Balance, commitments, and adding funds.
 *
 * The two numbers here are easy to confuse and only one of them is safe to act
 * on. `spendable_usd` is available balance plus any credit line. `remaining_usd`
 * (from `obligations`) subtracts what pending intents will consume when they
 * execute — and multi-signature intents can wait hours or weeks for quorum, so an
 * account can hold a balance that is entirely committed and still be refused on
 * its next call. Show or gate on `remaining_usd`.
 *
 * Funding has two attribution mechanisms and both are here.
 * `openPayment` declares an exact amount to send, matched inside a TTL — it needs
 * no registered wallet and suits a first deposit. `registerPayerAddress` records a
 * wallet once so every future send from it credits automatically.
 *
 * The second used to be omitted, on the stated grounds that asserting an address
 * belongs to your organization required a signed-in portal owner rather than a
 * machine key. That was simply wrong — the endpoint authenticates with an API key
 * carrying `billing:write` — and the omission mattered, because the gateway's own
 * 402 names registering a sender as the recommended fix.
 */
/**
 * Whole seconds until an ISO instant, or null if there is nothing usable to measure.
 *
 * Floored, never rounded up: a quote with 900ms left must not report 1 second and invite a caller
 * to act on it.
 */
function secondsUntil(iso: unknown): number | null {
  if (typeof iso !== 'string') return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((at - Date.now()) / 1000));
}

export class BillingResource {
  /**
   * `client` is the whole client, not just its HTTP handle, because verifying a receipt has to
   * reach the transparency log as well as billing. It is captured, never dereferenced during
   * construction — the client assigns its resources in sequence, so `transparency` does not exist
   * yet at this point but always does by the time anything here runs.
   */
  constructor(private http: AxiosInstance, private client: CertenClient) {}

  /**
   * Every priced operation and what it costs — one call, no guessing.
   *
   * `quote()` prices ONE sku on ONE chain and needs the sku name up front, which is the problem:
   * the names are not guessable (`identity.provision`, not `identity.create`), and nothing listed
   * them. Discovering the price of onboarding meant guessing a name, being refused, and guessing
   * again.
   *
   * Use this to find the sku, then `quote()` to get a binding price for a specific piece of work.
   * Requires `billing:read`.
   */
  async pricing(): Promise<PricingCatalog> {
    const { data } = await this.http.get('/v1/pricing');
    return data;
  }

  /** Available, held, credit line, and spendable. Requires `billing:read`. */
  async balance(): Promise<BalanceResponse> {
    const { data } = await this.http.get('/v1/billing/balance');
    return data;
  }

  /**
   * Price a piece of work before committing to it.
   *
   * Free, and the answer binds: pass the returned `id` as `quote_id` on the
   * transaction and that is the price, regardless of what gas does in between.
   * A quote is single-use and expires, so ask when you are ready to act.
   *
   * Worth checking `computation.gas_estimate_basis` on a cost-plus chain. A
   * `class_thin` basis means the proof class has its own cost history but too
   * little of it for the median to be stable — the number is indicative, and
   * can move materially as more of that class executes.
   */
  async quote(params: {
    chain: string;
    proofClass?: 'on_demand' | 'on_cadence';
    legCount?: number;
    sku?: string;
    additionalChains?: string[];
  }): Promise<QuoteResponse> {
    const { data } = await this.http.post('/v1/quote', {
      chain: params.chain,
      proof_class: params.proofClass,
      leg_count: params.legCount ?? 1,
      sku: params.sku,
      additional_chains: params.additionalChains,
    });
    return data;
  }

  /**
   * Re-read a quote you already have.
   *
   * Quotes are single-use and expire, and there was no way to ask about one after it was issued —
   * so a caller who priced some work, got interrupted, and came back had to either guess whether
   * their quote was still good or throw it away and ask again. Guessing wrong means a 400 in the
   * middle of a transaction; throwing it away means the price can move underneath them.
   *
   * `quote()` CREATES; this one READS. Requires `billing:read`.
   */
  async quoteById(id: string): Promise<QuoteResponse & { seconds_remaining: number | null }> {
    const { data } = await this.http.get(apiPath`/v1/quote/${id}`);
    // `seconds_remaining` is computed HERE rather than left to the caller.
    //
    // The question anyone reads a quote back to answer is "can I still use this?", and answering it
    // from `expires_at` means parsing a timestamp and subtracting against a clock — three chances
    // to get a timezone or a unit wrong, on a value that decides whether a submission is refused
    // partway through the work. `null` when the gateway sent no expiry, which is not the same as
    // zero and must not be mistaken for it.
    return { ...data, seconds_remaining: secondsUntil(data?.expires_at) };
  }

  /**
   * Pending intents and what they will cost — including `remaining_usd`, the
   * amount that may actually be committed to new work.
   */
  async obligations(): Promise<ObligationsResponse> {
    const { data } = await this.http.get('/v1/billing/obligations');
    return data;
  }

  // ── Evidence ────────────────────────────────────────────────────────────────────────────────
  //
  // What was I charged, and can I prove it? These four endpoints existed on the gateway from the
  // start and had no client surface at all — so the one question an enterprise finance or audit
  // function actually asks could only be answered by hand-rolling HTTP. The evidence was there and
  // unreachable, which for an auditor is the same as absent.

  /**
   * Every balance change, newest first. Requires `billing:read`.
   *
   * The append-only, double-entry record behind the balance: what moved, when, and why. Corrections
   * appear as new REVERSING entries rather than edits, so the history is what happened.
   *
   * Use `ledgerAll()` to walk the whole thing.
   */
  async ledger(params: { limit?: number; offset?: number } = {}): Promise<{ entries: LedgerEntry[]; pagination?: Pagination }> {
    const { data } = await this.http.get('/v1/billing/ledger', {
      params: { limit: params.limit ?? 50, offset: params.offset ?? 0 },
    });
    return data;
  }

  /**
   * Every ledger entry, paging automatically.
   *
   * ```ts
   * for await (const entry of certen.billing.ledgerAll()) { ... }
   * ```
   *
   * The endpoint returns no total and no `has_more`, so termination is inferred from a short page —
   * which is why this belongs here once rather than in every caller that gets the condition subtly
   * wrong and silently reports a partial ledger as complete.
   */
  ledgerAll(pageSize = 100): AsyncIterableIterator<LedgerEntry> {
    return paginate<LedgerEntry>(
      async (limit, offset) => {
        const page = await this.ledger({ limit, offset });
        return { items: page.entries ?? [], hasMore: page.pagination?.has_more };
      },
      pageSize,
    );
  }

  /** Signed receipts for every payment, charge, refund and adjustment. Requires `billing:read`. */
  async receipts(
    params: { limit?: number; offset?: number } = {},
  ): Promise<{ receipts: ReceiptSummary[]; pagination?: Pagination }> {
    const { data } = await this.http.get('/v1/billing/receipts', {
      params: { limit: params.limit ?? 50, offset: params.offset ?? 0 },
    });
    return data;
  }

  /** Every receipt, paging automatically. */
  receiptsAll(pageSize = 100): AsyncIterableIterator<ReceiptSummary> {
    return paginate<ReceiptSummary>(
      async (limit, offset) => {
        const page = await this.receipts({ limit, offset });
        return { items: page.receipts ?? [], hasMore: page.pagination?.has_more };
      },
      pageSize,
    );
  }

  /**
   * One receipt, with its signature, its computation inputs, and the gateway's own verification.
   *
   * `verification` is CERTEN checking CERTEN, which settles nothing by itself. What makes the
   * receipt evidence is that every check in it is reproducible by you: verify `signature` against
   * `verificationKeys()`, reproduce `digest` from `body`, and fetch `receiptProof()` to show the
   * receipt is in a log that was anchored on Accumulate.
   */
  async receipt(id: string): Promise<Receipt> {
    const { data } = await this.http.get(apiPath`/v1/billing/receipts/${id}`);
    return data;
  }

  /**
   * The transparency-log inclusion proof for a receipt.
   *
   * **Store it alongside the receipt.** It remains valid forever against the tree head it names,
   * and that head is pinned on Accumulate — so the proof outlives any cooperation from CERTEN,
   * which is the entire point of it existing.
   *
   * Defaults to the newest ANCHORED head; a proof against an unanchored head is only as good as our
   * word. Only receipts with `logged: true` have one — expect a 404 otherwise.
   */
  async receiptProof(id: string, params: { treeSize?: number } = {}): Promise<ReceiptProof> {
    const { data } = await this.http.get(
      apiPath`/v1/billing/receipts/${id}/proof`,
      params.treeSize ? { params: { tree_size: params.treeSize } } : undefined,
    );
    return data;
  }

  /**
   * The public keys receipts and tree heads are signed with.
   *
   * Deliberately unauthenticated on the gateway, and it should stay that way in your integration
   * too: a verification key you can only obtain by asking us nicely could not settle a dispute
   * with us.
   */
  async verificationKeys(): Promise<VerificationKeys> {
    const { data } = await this.http.get('/v1/billing/receipts/verification-key');
    return data;
  }

  /**
   * Check a receipt yourself, against independently published data.
   *
   * Recomputes the digest from the body, verifies the ed25519 signature against the PUBLISHED key
   * set, recomputes the salted leaf, folds the RFC 6962 audit path, and compares the result with a
   * signed tree head fetched separately — not with the root that travelled inside the proof, which
   * would be comparing the proof with itself.
   *
   * Never throws for a failed check: `verified` is false and the reason is in `checks`. A check that
   * could not be run is `skipped`, and `complete` goes false — a verifier that cannot reach the log
   * must say so rather than imply a pass.
   */
  verifyReceipt(id: string): Promise<ReceiptVerification> {
    return verifyReceipt(this.client, id);
  }

  /**
   * Register a wallet you pay from, so every future deposit from it credits automatically.
   *
   * This is the difference between funding once and funding repeatedly. `openPayment` opens a
   * single-use intent matched on the EXACT amount within a TTL — right for a first deposit, and a
   * step before every send thereafter. A registered address needs none of that: money arriving from
   * it is attributed to this organization on sight.
   *
   * **The gateway's own 402 recommends doing this, and until now no client could.** Its `how_to_pay`
   * block names `POST /v1/billing/deposit-addresses` as the recommended fix, while this SDK omitted
   * it on the stated grounds that it needed a portal session rather than a machine key. That was
   * wrong: the endpoint takes an API key with `billing:write`, which is exactly what an autonomous
   * caller settling its own 402 is holding.
   *
   * An address belongs to ONE organization per chain. A duplicate is rejected rather than merged,
   * because ambiguous attribution means crediting the wrong customer — expect a 409.
   */
  async registerPayerAddress(params: {
    chain: string;
    address: string;
    label?: string;
  }): Promise<PayerAddress> {
    const { data } = await this.http.post('/v1/billing/deposit-addresses', {
      chain: params.chain,
      address: params.address,
      ...(params.label ? { label: params.label } : {}),
    });
    return data;
  }

  /** Wallets registered for automatic attribution. Requires `billing:read`. */
  async payerAddresses(): Promise<{ addresses: PayerAddress[] }> {
    const { data } = await this.http.get('/v1/billing/deposit-addresses');
    return data;
  }

  /**
   * Where to send stablecoin, optionally opening a single-use payment matched on
   * the exact amount.
   *
   * Omit `amountUsd` to read the deposit address without opening anything — an
   * intent for an unspecified amount could never be matched. Requires
   * `billing:fund` (or `billing:write`).
   *
   * A chain can take several tokens (`accepted_tokens`); `token` names one, by its symbol or address, and without it the gateway chooses. An answer for another token is refused.
   */
  async openPayment(params: { chain: string; amountUsd?: string; token?: string }): Promise<DepositTarget> {
    const { token } = params;
    if (token !== undefined && (typeof token !== 'string' || !token.trim())) throw new CertenError('certen: token is the symbol or the address of a token, or is left out. Nothing was opened.', 0, 'INVALID_ARGUMENT');
    const { data } = await this.http.post('/v1/billing/deposits', {
      chain: params.chain,
      ...(params.amountUsd ? { amount_usd: params.amountUsd } : {}),
      ...(token ? { token } : {}),
    });
    // A gateway that does not know `token` drops it and names its first one: another token sent to that address would be credited to nobody.
    if (token && ![data?.token_symbol, data?.token_address].some((x) => String(x).toLowerCase() === token.toLowerCase())) {
      const opened = data?.deposit_intent;
      const left = opened ? `The gateway opened payment ${opened.reference} for it, which stays open until ${opened.expires_at} and then ends by itself: send nothing for it.` : 'No payment was opened.';
      throw new CertenError(`certen: ${token} was asked for and the gateway answered with ${data?.token_symbol} on ${data?.chain}. Send nothing to the address of that answer in ${token}. Either this gateway does not know the choice of a token yet, or take ${data?.token_symbol}. ${left}`, 0, 'DEPOSIT_TOKEN_DIFFERS');
    }
    return data;
  }

  /**
   * Status of a payment you opened. Requires `billing:read`.
   *
   * Use this rather than watching the balance: a second deposit or a charge in the
   * same window moves the balance too, so inferring from it reports the wrong
   * payment as matched.
   */
  /**
   * Payments the gateway has seen, most recent first.
   *
   * Distinct from a deposit INTENT. A payment can be credited without ever matching an intent —
   * see `waitForPayment` — so this is the record that says whether money actually arrived.
   */
  async payments(params: { limit?: number } = {}): Promise<{ payments: PaymentRecord[]; pagination?: Pagination }> {
    const { data } = await this.http.get('/v1/billing/payments', {
      params: { limit: params.limit ?? 10 },
    });
    return data;
  }

  async payment(reference: string): Promise<DepositIntentStatus> {
    const { data } = await this.http.get(
      apiPath`/v1/billing/deposits/${reference}`,
    );
    // The response IS the intent. It used to arrive under an `intent` key with nothing beside it,
    // so the wrapper carried no information — the clearest case of the inconsistency the gateway's
    // 2026-08 break removed.
    return data as DepositIntentStatus;
  }

  /**
   * Resolve once the payment is credited, or when it expires.
   *
   * Returns the terminal status rather than throwing on expiry — an expired
   * payment is an ordinary outcome the caller should report, not an error. Only a
   * genuine transport or auth failure throws.
   *
   * **It watches the payment feed as well as the intent, and that is not belt-and-braces.**
   *
   * It began as a workaround for a gateway bug: the gateway closed a deposit intent only when the
   * payment had been attributed BY that intent, and since attribution tries a registered payer
   * address first — and the funding flow registers the sender — a paid intent was never closed.
   * Observed live: 1 USDC credited in seconds with `attribution: registered_address` while the
   * intent sat `open` with `matched_at: null`, until it expired an hour later. Watching only the
   * intent reported "not credited" on money that had already arrived. The gateway now closes the
   * intent on credit regardless of how the org was identified.
   *
   * The feed watch stays, for two reasons that outlive that bug. The SDK is versioned separately
   * and is regularly pointed at an older gateway, where the old behaviour is still live. And the
   * intent can only ever report money that matched it: a deposit for the wrong amount, or one sent
   * before the intent was opened, still credits the balance and still answers the caller's actual
   * question — did my money arrive.
   *
   * On that path the returned status is synthesised with `status: 'matched'` and the credited
   * payment's id, because from the caller's point of view the money arrived.
   */
  async waitForPayment(
    reference: string,
    opts: {
      intervalMs?: number;
      timeoutMs?: number;
      onPoll?: (status: DepositIntentStatus) => void;
    } = {},
  ): Promise<DepositIntentStatus> {
    const intervalMs = opts.intervalMs ?? 5_000;
    const timeoutMs = opts.timeoutMs ?? 60 * 60 * 1_000;
    const deadline = Date.now() + timeoutMs;

    // Payments already credited before this wait started are not evidence for it. Anything at or
    // after this instant is.
    const since = Date.now();

    for (;;) {
      const status = await this.payment(reference);
      opts.onPoll?.(status);
      if (status.status !== 'open') return status;

      const credited = await this.creditedSince(since, status.amount_usd);
      if (credited) {
        const matched: DepositIntentStatus = {
          ...status,
          status: 'matched',
          matched_at: credited.created_at ?? new Date().toISOString(),
          payment_id: credited.id ?? null,
        };
        opts.onPoll?.(matched);
        return matched;
      }

      if (new Date(status.expires_at).getTime() <= Date.now()) return status;
      if (Date.now() >= deadline) return status;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  /**
   * A credited payment of this amount that arrived after `since`, if there is one.
   *
   * Returns null on any failure: an unavailable payments feed must never turn a wait that would
   * otherwise have succeeded into an error, and the intent poll above remains the primary signal.
   */
  private async creditedSince(since: number, amountUsd: string): Promise<PaymentRecord | null> {
    try {
      const { payments } = await this.payments({ limit: 10 });
      return (payments ?? []).find((p) => {
        if (p.status !== 'credited') return false;
        if (String(p.amount_usd) !== String(amountUsd)) return false;
        const at = Date.parse(String(p.created_at ?? ''));
        // A missing timestamp cannot be placed in time, so it is not treated as evidence.
        return Number.isFinite(at) && at >= since - 60_000;
      }) ?? null;
    } catch {
      return null;
    }
  }
}
