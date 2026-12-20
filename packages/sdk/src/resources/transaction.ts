import { AxiosInstance } from 'axios';
import { omitUndefined, apiPath } from '../internal.js';
import { paginate } from '../client.js';
import { CertenError } from '../errors.js';
import { headerFieldsBody } from '../header-fields.js';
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
} from '../types.js';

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
    // Validated before anything is sent — see header-fields.ts.
    const header = headerFieldsBody(params);
    if (params.execution === 'kernel' && !Array.isArray(params.intent?.legs)) {
      throw new CertenError('certen: a kernel payment states its transfers as `legs` (amounts in whole units). The single-transfer shape means base units there, so it is not sent.', 0, 'KERNEL_INTENT_INVALID');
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
      omitUndefined({ intent: params.intent, proof_class: params.proofClass, execution: params.execution }),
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
