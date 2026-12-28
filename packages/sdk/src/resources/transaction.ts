import { AxiosInstance } from 'axios';
import { omitUndefined, apiPath } from '../internal.js';
import { paginate } from '../client.js';
import { MAX_EVIDENCE_FILE } from '../defaults.js';
import { CertenError } from '../errors.js';
import { headerFieldsBody } from '../header-fields.js';
import { LIMITS_TABLE, checkParameters, kernelIntentProblem, type ParameterTable } from '../parameters.js';
import { assertCallEffects } from '../call-effects.js';
import { sha256 } from '../sha256.js';
import type {
  CreateTransactionParams,
  CreateTransactionResponse,
  TransactionResponse,
  ListTransactionsResponse,
  SubmitSignatureParams,
  SubmitSignatureResponse,
  ListTransactionsParams,
  TransactionQuoteParams,
  TransactionQuoteResponse,
  TransactionEvidence,
  RetiredPayment,
  ProofShare,
} from '../types.js';

const { grantRef: _g, mandateRef: _m, policyHash: _p, exceptionRequested: _e, beforeSign: _b, ...HEADER_LIMITS } = LIMITS_TABLE;
/** The other claims stand in `intent`, and nothing is signed here that could be asked about. */
const CREATE_PARAMETERS: ParameterTable<CreateTransactionParams> = {
  ...HEADER_LIMITS, execution: 0, identityId: 0, intent: 0, contractAddresses: 0, proofClass: 0, signerKeyPage: 0, signerPublicKey: 0,
};

export class TransactionResource {
  constructor(private http: AxiosInstance) {}

  /**
   * Open a transaction intent.
   *
   * This previously sent a flat `{ type, to, amount, token, chain, memo }` body and never sent `intent`,
   * which the API REQUIRES — so every call 400'd. The mistake was invisible because the SDK's own tests
   * only exercised retry and error plumbing against a mock that accepted anything;
   * `test/contract.test.ts` now validates request shapes against a snapshot of the live OpenAPI spec.
   */
  async create(params: CreateTransactionParams): Promise<CreateTransactionResponse> {
    checkParameters('an intent', params, CREATE_PARAMETERS);
    // Validated before anything is sent — see header-fields.ts.
    const header = headerFieldsBody(params);
    if (params.execution === 'kernel' && !Array.isArray(params.intent?.legs)) {
      throw new CertenError('certen: a kernel payment states its transfers as `legs` (amounts in whole units). The single-transfer shape means base units there, so it is not sent.', 0, 'KERNEL_INTENT_INVALID');
    }
    if (params.execution === 'kernel') {
      const why = kernelIntentProblem(params.intent);
      if (why !== null) throw new CertenError(`certen: ${why}. Nothing was asked for or signed.`, 0, 'KERNEL_INTENT_INVALID');
      assertCallEffects(params.intent);
    }
    const headers: Record<string, string> = {};
    if (params.idempotencyKey) {
      headers['Idempotency-Key'] = params.idempotencyKey;
    }
    const { data } = await this.http.post(
      '/v1/transaction',
      omitUndefined({
        identity_id: params.identityId,
        execution: params.execution,
        intent: params.intent,
        subject: params.subject,
        contract_addresses: params.contractAddresses,
        proof_class: params.proofClass,
        signer_key_page: params.signerKeyPage,
        signer_public_key: params.signerPublicKey,
        ...header,
      }),
      { headers },
    );
    return data;
  }

  /**
   * Preflight an intent: what it would cost and whether the gateway would admit it, **with nothing created, charged or signed**.
   *
   * **An estimate, and it says so**: the response's `estimate` is always `true`, `checked` lists the gates it evaluated and `not_checked`
   * what it did not look at (it cannot know the signature will be valid or the chain will be reachable). `billing.state` is `priced`,
   * `disabled` or `not_gated`; a funds shortfall is reported as a fact in `billing.funds`, not as a 402 error. Safe to repeat.
   *
   * Takes the same `intent` as `create()`. Needs the scope that lets you open a transaction. Show the price from here instead of a guess,
   * and still treat the figure as what admission would say now, not a promise.
   */
  async quote(params: TransactionQuoteParams): Promise<TransactionQuoteResponse> {
    const { data } = await this.http.post(
      '/v1/transaction/quote',
      omitUndefined({ intent: params.intent, proof_class: params.proofClass, execution: params.execution, identity_id: params.identityId }),
    );
    return data;
  }

  async submitSignature(id: string, params: SubmitSignatureParams): Promise<SubmitSignatureResponse> {
    const { data } = await this.http.post(apiPath`/v1/transaction/${id}/signature`, {
      signature: params.signature,
      public_key: params.publicKey,
    });
    return data;
  }

  async get(id: string): Promise<TransactionResponse> {
    const { data } = await this.http.get(apiPath`/v1/transaction/${id}`);
    return data;
  }

  /** A kernel payment by its Accumulate transaction: the same answer as `get()`, also for one written without this API. Needs transaction:read. */
  async getByKernelTx(txHash: string): Promise<TransactionResponse> {
    const { data } = await this.http.get(apiPath`/v1/kernel-intents/${txHash}`);
    return data;
  }

  /**
   * What became of a payment in the format before kernel accounts (`CERTEN_INTENT`), by its Accumulate transaction. CERTEN no longer executes that format.
   * The one answer is `not_executed`, given only when it is certain. Every error (a 404, a 503, no answer) says neither that it ran nor
   * that it did not: **never pay again because of one.** Public.
   */
  async retired(txHash: string): Promise<RetiredPayment> {
    if (!/^(0x)?[0-9a-f]{64}$/i.test(txHash)) throw new CertenError('txHash is the hash of an Accumulate transaction: 64 hexadecimal characters', 0, 'INVALID_ARGUMENT');
    const { data } = await this.http.get(apiPath`/v1/retired-payments/${txHash}`);
    // Somebody may sign a second payment because of this answer, so only one about this payment, in these words, is one.
    if (data?.status !== 'not_executed' || data.reason_code !== 'generation_retired' || String(data.tx_hash).toLowerCase() !== txHash.replace(/^0x/i, '').toLowerCase()) {
      throw new CertenError('The gateway gave no clear answer about this payment. That does not say whether it ran, so do not make it again because of this.', 0, 'INVALID_RESPONSE');
    }
    return data;
  }

  /** The evidence files of a kernel payment, by SHA-256. `loadPaymentEvidence` and `verifyPaymentEvidence` (`@certen.io/sdk/verify`) read and check them. */
  async evidence(id: string): Promise<TransactionEvidence> {
    const { data } = await this.http.get(apiPath`/v1/transaction/${id}/evidence`);
    return data;
  }

  /** One evidence file, as its bytes. Refused (`EVIDENCE_HASH_MISMATCH`) unless they hash to `sha256`: the gateway only passes them on. */
  async evidenceFile(id: string, sha256Hex: string): Promise<{ data: Uint8Array; contentType: string }> {
    const want = String(sha256Hex).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(want)) throw new CertenError('certen: an evidence file is named by its SHA-256, 64 hex digits', 0, 'INVALID_ARGUMENT');
    const response = await this.http.get(apiPath`/v1/transaction/${id}/evidence/${want}`, { responseType: 'arraybuffer', maxContentLength: MAX_EVIDENCE_FILE }).catch((err: unknown) => {
      if (!/maxContentLength/.test(String((err as Error)?.message))) throw err;
      throw new CertenError(`certen: the evidence file ${want} is larger than any evidence file (${MAX_EVIDENCE_FILE} bytes), and was not read`, 0, 'EVIDENCE_FILE_TOO_LARGE');
    });
    const data = typeof Buffer !== 'undefined' ? Buffer.from(response.data as ArrayBuffer) : new Uint8Array(response.data as ArrayBuffer);
    const got = Array.from(sha256(data), (b) => b.toString(16).padStart(2, '0')).join('');
    if (got !== want) throw new CertenError(`certen: the evidence file ${want} that was received hashes to ${got}`, 0, 'EVIDENCE_HASH_MISMATCH');
    return { data, contentType: String(response.headers['content-type'] ?? 'application/octet-stream') };
  }

  /**
   * A link to the evidence of a kernel payment, for someone without a CERTEN account. The url is returned once. Listed and revoked with the other links
   * (`client.proof.shares()`, `revokeShare()`). Needs proof:read, and transaction:read or transaction:write: who may not read the evidence may not hand it on either.
   */
  async shareEvidence(id: string, params: { label?: string; expiresInHours?: number; maxViews?: number } = {}): Promise<{ share: ProofShare; url: string; warning?: string }> {
    const { data } = await this.http.post(apiPath`/v1/transaction/${id}/evidence/share`, omitUndefined({
      label: params.label, expires_in_hours: params.expiresInHours, max_views: params.maxViews,
    })).catch((err: unknown) => {
      if (!(err instanceof CertenError) || err.status !== 403) throw err;
      throw new CertenError(`certen: a link to the evidence of a payment needs an API key with proof:read, and transaction:read or transaction:write. The gateway says: ${err.message}`, 403, 'EVIDENCE_SHARE_SCOPE_MISSING', { ...(err.requestId ? { requestId: err.requestId } : {}), body: err.body });
    });
    return data;
  }

  // Declared `{ transactions, pagination }`; the endpoint returns `{ transactions, limit, offset }`
  // with no pagination object at all.
  async list(params?: ListTransactionsParams): Promise<ListTransactionsResponse> {
    const { data } = await this.http.get('/v1/transactions', {
      params: {
        limit: params?.limit,
        offset: params?.offset,
      },
    });
    return data;
  }

  /**
   * Every transaction, fetched a page at a time.
   *
   * ```ts
   * for await (const tx of certen.transaction.listAll()) { … }
   * ```
   *
   * The `paginate` helper has been exported since 0.2.0, but it takes a callback returning
   * `{ items }` and NO method on this SDK returns that shape — `list()` returns `{ transactions }`.
   * So the helper could not be used without first hand-writing the adapter it should have contained:
   *
   * ```ts
   * paginate((limit, offset) =>
   *   certen.transaction.list({ limit, offset }).then((r) => ({ items: r.transactions })))
   * ```
   *
   * Exporting a helper that composes with nothing it ships beside is worse than not exporting one:
   * it reads as a solved problem. The adapter lives here now, once, instead of in every caller.
   */
  listAll(pageSize = 100): AsyncIterableIterator<TransactionResponse> {
    return paginate<TransactionResponse>(
      async (limit, offset) => {
        const page = await this.list({ limit, offset });
        // `has_more` when the gateway sends it. Short-page inference otherwise, which ends a walk
        // early whenever the last page happens to be exactly full.
        return { items: page.transactions ?? [], hasMore: page.pagination?.has_more };
      },
      pageSize,
    );
  }
}
