import { VENDORED_ERROR_CODES } from './error-codes.js';

/**
 * What the gateway says about sending a write a second time (`x-retry-safety` in `spec/openapi.json`):
 *
 * - `idempotent`: the second one changes nothing further.
 * - `idempotent-with-key`: it answers for the first one when both carry the same Idempotency-Key.
 * - `guarded-by-state`: the first one moved the thing on, so the second one is refused.
 *
 * A write that is not here is `unsafe`, or newer than this list, and is never repeated on its own. `packages/sdk/test/write-retry.test.ts` keeps the
 * list equal to the specification.
 */
export type RetrySafety = 'idempotent' | 'idempotent-with-key' | 'guarded-by-state';

export const WRITE_RETRY_SAFETY: Readonly<Record<string, RetrySafety>> = {
  'PATCH /v1/identity/{id}': 'idempotent',
  'PATCH /v1/webhooks/endpoints/{id}': 'idempotent',
  'POST /v1/admin/api-keys': 'idempotent-with-key',
  'POST /v1/admin/billing/payments/{id}/attribute': 'guarded-by-state',
  'POST /v1/admin/billing/price-books': 'guarded-by-state',
  'POST /v1/admin/billing/price-books/{id}/assign': 'idempotent',
  'POST /v1/admin/billing/reconcile': 'idempotent',
  'POST /v1/admin/billing/run-balance-check': 'idempotent',
  'POST /v1/admin/billing/signing-keys/{keyId}/revoke': 'idempotent',
  'POST /v1/admin/org': 'idempotent-with-key',
  'POST /v1/admin/org/{id}/webhook': 'idempotent',
  'POST /v1/admin/orgs/{id}/approve': 'idempotent',
  'POST /v1/admin/orgs/{id}/suspend': 'idempotent',
  'POST /v1/billing/deposit-addresses': 'guarded-by-state',
  'POST /v1/governance': 'idempotent-with-key',
  'POST /v1/governance/{id}/signature': 'guarded-by-state',
  'POST /v1/identity': 'idempotent-with-key',
  'POST /v1/identity/{id}/chain-accounts/{chain}/drip': 'idempotent-with-key',
  'POST /v1/identity/{id}/credits': 'idempotent-with-key',
  'POST /v1/identity/{id}/kernels': 'idempotent',
  'POST /v1/identity/{id}/kernels/check': 'idempotent',
  'POST /v1/kernel-accounts': 'guarded-by-state',
  'POST /v1/oauth/revoke': 'idempotent',
  'POST /v1/portal/device/approve': 'idempotent',
  'POST /v1/portal/device/deny': 'idempotent',
  'POST /v1/portal/funding/addresses': 'guarded-by-state',
  'POST /v1/portal/invites': 'guarded-by-state',
  'POST /v1/registration-tokens/redeem': 'guarded-by-state',
  'POST /v1/sign': 'idempotent-with-key',
  'POST /v1/sign/{id}/signature': 'guarded-by-state',
  'POST /v1/signup': 'guarded-by-state',
  'POST /v1/transaction': 'idempotent-with-key',
  'POST /v1/transaction/quote': 'idempotent',
  'POST /v1/transaction/{id}/signature': 'guarded-by-state',
  'POST /v1/webhooks/endpoints/{id}/verify': 'idempotent',
};

const PATTERNS = Object.entries(WRITE_RETRY_SAFETY).map(([route, safety]) => {
  const [method, path] = route.split(' ') as [string, string];
  return { method, segments: path.split('/'), safety };
});

/** What the transport says when no connection was made, so nothing left this process. Any other failure without an answer may have come after the send. */
const NEVER_SENT = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ERR_TLS_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/;
export const neverSent = (transportCode: string | undefined): boolean => NEVER_SENT.test(transportCode ?? '');

/**
 * Whether this failure leaves open if the write was done: no answer after it may have left, or an answer that is no refusal and has no code of the
 * gateway's catalogue. A 4xx is a refusal, except 408.
 */
export function leavesWriteOpen(status: number, gatewayCode: string | undefined, transportCode: string | undefined): boolean {
  if (status === 0) return !neverSent(transportCode);
  if (status >= 400 && status < 500 && status !== 408) return false;
  return gatewayCode === undefined || !VENDORED_ERROR_CODES.includes(gatewayCode);
}

/** The gateway's word on repeating this POST or PATCH; undefined: unsafe, or not known. */
export function retrySafetyOf(method: string, url: string): RetrySafety | undefined {
  const at = url.indexOf('/v1/');
  if (at < 0) return undefined;
  const segments = url.slice(at).split(/[?#]/)[0]!.split('/');
  // A route without parameters is matched before one that has them.
  const fits = PATTERNS.filter((p) => p.method === method.toUpperCase() && p.segments.length === segments.length
    && p.segments.every((s, i) => s === segments[i] || (s.startsWith('{') && segments[i] !== '')));
  return (fits.find((p) => !p.segments.some((s) => s.startsWith('{'))) ?? fits[0])?.safety;
}
