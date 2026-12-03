# Error Handling

All error responses from the CERTEN Gateway API follow a consistent format and use standard HTTP status codes.

## Error Response Format

```json
{
  "error": "Human-readable error message",
  "code": "MACHINE_READABLE_CODE"
}
```

Validation errors include additional detail:

```json
{
  "error": "Validation error",
  "code": "VALIDATION_ERROR",
  "details": [
    {
      "keyword": "required",
      "params": { "missingProperty": "name" },
      "message": "must have required property 'name'"
    }
  ]
}
```

## Error Codes

The `Retryable` column is the contract. `CertenError.isRetryable` implements it, the CLI's `--json`
envelope reports it as `error.retryable`, and `packages/sdk/test/error-catalog.test.ts` fails if this
table, that getter, and the shared catalog in `tools/agentgen/lib/errors.mjs` ever disagree.

**Retry only the codes marked yes.** Every other code is a condition that will not change on its own,
so retrying it just burns attempts. The SDK already retries the retryable ones with exponential
backoff — a second retry loop wrapped around it is wrong.

| Code | HTTP Status | Retryable | Description |
|------|-------------|-----------|-------------|
| `BAD_REQUEST` | 400 | no | The request body or parameters are invalid |
| `VALIDATION_ERROR` | 400 | no | Request body failed schema validation |
| `UNAUTHORIZED` | 401 | no | Authentication is missing or invalid |
| `FORBIDDEN` | 403 | no | The API key is deactivated, expired, or lacks permission |
| `NOT_FOUND` | 404 | no | The requested resource does not exist or is not accessible |
| `CONFLICT` | 409 | no | The resource already exists (e.g., duplicate identity name) |
| `RATE_LIMIT_EXCEEDED` | 429 | yes | Too many requests; the SDK backs off and retries using `Retry-After` |
| `CHAIN_UNRESOLVED` | 400 | no | The chain identifier could not be resolved to a deployment |
| `PAYMENT_REQUIRED` | 402 | no | The balance does not cover this work; nothing was charged and no work started |
| `INSUFFICIENT_BALANCE` | 402 | no | The ledger refused the charge for lack of funds |
| `COMMITMENT_EXCEEDED` | 402 | no | The balance is already promised to pending intents awaiting quorum |
| `QUOTE_EXPIRED` | 409 | no | The quote expired before the work was submitted; request a new one |
| `QUOTE_MISMATCH` | 409 | no | The quote describes different work than what was submitted |
| `IDEMPOTENCY_KEY_IN_FLIGHT` | 409 | yes | An identical request with this key is still running; retry the SAME key |
| `IDEMPOTENCY_KEY_MISMATCH` | 409 | no | This key was already used with a different body; use a new key |
| `SHARE_NO_LONGER_VALID` | 410 | no | The share link was real and is now revoked, expired, or out of views |
| `PLAN_QUOTA_EXCEEDED` | 429 | no | A plan quota for the period is exhausted; waiting will not clear it |
| `TOO_MANY_REQUESTS` | 429 | yes | Generic throttle; wait for `Retry-After` |
| `SLOW_DOWN` | 429 | yes | Polling the device-authorization flow faster than it allows |
| `HEADER_AUTHORITY_NOT_EXECUTABLE` | 422 | no | The intent named `additional_authorities` on a gateway whose operator has opted out of them; ask the operator to allow them, or make the co-signer an account authority instead |
| `ADDITIONAL_AUTHORITIES_INVALID` | 400 | no | `additional_authorities` is not a list of at most 8 `acc://` key books, or its two spellings disagree |
| `ADDITIONAL_AUTHORITY_IS_PRINCIPAL_BOOK` | 400 | no | `additional_authorities` names the principal ADI's own key book, which already authorizes the intent |
| `CHAIN_NOT_ENABLED` | 422 | no | The chain exists in the CERTEN catalogue but this gateway has not enabled it; use a chain from `chains.list()` |
| `EXPIRES_AT_INVALID` | 400 | no | `expires_at` is not an RFC 3339 date-time with a timezone, or its two spellings disagree |
| `EXPIRES_AT_OUT_OF_RANGE` | 400 | no | `expires_at` is in the past, too soon, or too far ahead; the message states the accepted window |
| `INTENT_EXPIRED` | 409 | no | The intent passed its `expires_at` before it was signed; nothing was charged; create a new intent |
| `UNKNOWN_CHAIN` | 400 | no | No chain by that name is served; the message names the closest match |
| `INVALID_ADDRESS` | 400 | no | Not an EVM address (`0x` and 40 hex characters), or mixed case with a wrong EIP-55 checksum, which means a character is mistyped; the message says which |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | no | This operation spends the platform's funds and refuses to run without an `Idempotency-Key` header, so a repeat is never a second draw |
| `BALANCE_UNREADABLE` | 503 | yes | The chain's node did not answer, or did not answer with a balance; this is NOT a zero balance |
| `PROOF_V2_NOT_AVAILABLE` | 404 | no | The proof service has no v2 portable document for this proof id; the route does not say whether the id is unknown or the proof simply has none |
| `CREDIT_TOPUP_DISABLED` | 503 | no | Credit top-up is not enabled on this deployment; an operator turns it on, so retrying changes nothing |
| `CREDIT_TOPUP_LIMIT` | 429 | yes | This identity or organization has drawn its daily limit of credits; the message states how many remain |
| `DRIP_DISABLED` | 503 | no | The gas drip is not enabled on this deployment; an operator turns it on, so retrying changes nothing |
| `DRIP_UNAVAILABLE` | 503 | yes | The platform cannot send a drip on this chain right now (switched off for it, no amount set, or the sponsor wallet is too low); the message names which |
| `DRIP_LIMIT` | 429 | yes | A drip limit was reached: this account was already dripped within the cooldown, or the organization or the platform hit its daily ceiling; the message says which |
| `DRIP_TESTNET_ONLY` | 422 | no | The chain is not a testnet; the gas drip is for testnets only |
| `DRIP_RECIPIENT_REJECTS` | 422 | no | The account contract did not accept a plain transfer of the native token, so it cannot be dripped; nothing was sent |
| `INTERNAL_ERROR` | 500 | yes | An unexpected server error occurred |
| `BAD_GATEWAY` | 502 | yes | A downstream service (api-bridge, proofs service) returned an error |
| `NETWORK_ERROR` | — | yes | Synthesized by the SDK when the request never reached the gateway |
| `INTENT_FAILED` | — | no | Raised by `execute.wait()` when the intent reached `failed` or `expired`; `reasonCode` says why |
| `WAIT_TIMEOUT` | — | no | Raised by `execute.wait()` when time ran out; the intent may still complete; `lastStatus` / `lastClass` say what was last seen |
| `PROOF_NOT_ASSIGNED` | — | no | Raised by `execute.proof()` when the intent has no proof id or transaction hash; `reason` is `proof_pending`, `execution_proof_unavailable` or `not_assigned` |
| `FOREIGN_ORIGIN_URL` | — | no | The client refused a url outside its gateway's origin (a `submit_url`, a request url, or a redirect) before sending anything; `details` has `url`, `baseUrl`, `source` |
| `INVALID_PATH_PARAMETER` | — | no | An id, hash or token argument was empty, not text/number, or only dots, so it cannot name one resource; raised before any request |
| `WEBHOOK_SIGNATURE_INVALID` | 400 | no | Raised by `constructWebhookEvent` on the receiving side when a delivery is not accepted; `reason` is `missing-signature`, `malformed-signature`, `unsupported-version`, `signature-mismatch`, `timestamp-outside-tolerance` (authentic but older or newer than the tolerance) or `invalid-payload`; `hint` names the usual cause |
| `WEBHOOK_SECRET_INVALID` | — | no | The signing secret given to a webhook verifier or signer is missing, empty, not a string or shorter than 8 characters; raised before any comparison and never echoes the secret |
| `INVALID_WEBHOOK_OPTION` | — | no | A webhook option makes no sense: both or neither of `body` and `payload`, a non-finite or negative `toleranceSeconds`, a bad `now` or `timestamp`, or a delivery `status` that is not `pending`, `delivered`, `failed` or `dlq` (the gateway would answer it with an empty list) |
| `PROOF_V2_EVIDENCE_NOT_SERVED` | — | no | `proof.portable()`: the gateway serves no proof v2 document for this proof (a 404 or 501 on `GET /v1/proof/{id}/v2`); the Accumulate side cannot be checked locally. `PROOF_SERVICE_UNAVAILABLE` (a 5xx) is reported separately by `loadProofEvidence` |
| `SIGNING_DATA_MISMATCH` | — | no | Refused to sign: the transaction the gateway returned does not hash to what it sent, or is not what was asked for. `details` has `field`, `expected`, `actual`; nothing was signed |
| `SIGNING_DATA_ABSENT` | — | no | Refused to sign: the gateway returned no unsigned `transaction` or `signature_metadata` to check. There is no option to sign without them |
| `SIGNING_VERIFIER_UNAVAILABLE` | — | no | Refused to sign: `@certen.io/proof-verify` (an optional peer dependency) is not installed or cannot load, so the signing data cannot be checked |
| `SIGNING_EXPECTATION_UNAVAILABLE` | — | no | Refused to sign: the SDK cannot state what the request must produce (a token transfer, a tuple argument, a chain outside the catalogue, a governance operation without a verifier) |
| `SIGNING_DECLINED` | — | no | The `beforeSign` callback returned `false` after reading what the signature would authorise; nothing was signed |

`NETWORK_ERROR` is safe to retry **only** because every POST carries an `Idempotency-Key`. Without
one, a retried network error can open a second intent — on a value transfer, that means paying twice.
Do not disable `autoIdempotencyKey`. It also covers timeouts: if a call is slow rather than failing,
raise `timeoutMs` on the client instead of retrying.

**Errors without a `code`.** Some failures do not come from the gateway application — an edge-level
502 has a `text/plain` body and no `code` field. Since SDK 0.4.0 those are mapped to a documented
code by HTTP status (`502`/`503`/`504` → `BAD_GATEWAY`, `500` → `INTERNAL_ERROR`, and so on), so
`error.code` stays inside this table whichever layer failed. A `code` the gateway actually sends
always wins. Before 0.4.0 every edge 502 reported `UNKNOWN_ERROR`, so code branching on
`BAD_GATEWAY` never matched.

## HTTP Status Code Summary

| Status | Meaning |
|--------|---------|
| 200 | Success |
| 201 | Resource created |
| 400 | Bad request / validation error |
| 401 | Authentication required |
| 403 | Access denied |
| 404 | Not found |
| 409 | Conflict |
| 429 | Rate limited |
| 500 | Internal server error |
| 502 | Bad gateway (downstream failure) |

## Common Scenarios

### Missing API Key

```
HTTP 401
{ "error": "Missing X-API-Key header" }
```

### Invalid Request Body

```
HTTP 400
{ "error": "identity_id is required", "code": "BAD_REQUEST" }
```

### Resource Not Found

```
HTTP 404
{ "error": "Identity not found", "code": "NOT_FOUND" }
```

### Downstream Service Failure

```
HTTP 502
{ "error": "Failed to prepare transaction intent", "code": "BAD_GATEWAY" }
```

### Rate Limited

```
HTTP 429
{ "error": "Rate limit exceeded", "code": "RATE_LIMIT_EXCEEDED" }
```

### Header Authorities Refused

```
HTTP 422
{ "error": "…", "code": "HEADER_AUTHORITY_NOT_EXECUTABLE" }
```

The request named `additional_authorities` (SDK `additionalAuthorities`, CLI `--authority`) on a
gateway whose operator has opted out of them (`INTENT_HEADER_AUTHORITIES=reject`). CERTEN
validators count and prove a header authority's signature (proof v2 role `header-authority`), so on a
gateway running `allow` the intent executes once every named book has signed. The SDK raises
`CertenHeaderAuthorityNotExecutableError`, whose `guidance` says what to do instead: ask the operator to
allow header authorities, make the party that must co-sign an authority on the **account**, or have it
accept in a separate transaction first. Retrying the same request is refused again.

## Why an intent failed: `reason_code`

A request can succeed and the intent can still fail later. `GET /v1/transaction/{id}` then reports
`status: failed` and a `reason_code`. `execute.wait()` throws `CertenIntentFailedError` with that
value as `reasonCode`, and `describeReasonCode()` turns it into one sentence.

| `reason_code` | Meaning |
|---|---|
| `target_reverted` | The destination contract rejected the call. CERTEN completed its part; the identical call reverts again. |
| `policy_denied` | A policy refused the intent. Nothing executed. |
| `network_failed` | The network failed the transaction. |
| `post_submission_timeout` | Submitted, but no outcome was observed in time. Check the chain before retrying. |
| `pre_submission_error` | Failed before submission. Nothing executed. |
| `expired` | `expires_at` passed before every required signature arrived. Nothing executed; no fee or gas. |
| `expectation_unmet` | The call executed but its committed `expectedEvents` are missing from the destination receipt. Not a success. |

Held (still `pending`), denied (`policy_denied`) and expired (`expired`) are three different outcomes.

## Retry Guidance

- **4xx errors**: Do not retry automatically. Fix the request and try again.
- **429 errors**: Wait until the `X-RateLimit-Reset` timestamp, then retry.
- **502 errors**: Retry with exponential backoff. The downstream service may be temporarily unavailable.
- **500 errors**: Retry with exponential backoff. If persistent, contact support.
