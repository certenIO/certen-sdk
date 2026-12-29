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

**Retry only the codes marked yes, and never a write whose outcome is not known.** The column is the gateway's own
word for each code, not a reading of the HTTP status. It says whether the condition can pass, not whether your write was
done. From the moment a signature or a write may have left, no error is retryable, whatever its code: after a 5xx or a
408, after no answer, and also when a later read of the same call is what failed. Such an error has `outcomeUnknown: true`
and `sent`, the writes with the ids to ask for them by, because a second one could pay twice. A 4xx to the only send is a
refusal: nothing left. So is a 5xx whose entry in `GET /v1/errors` has `nothing_done: true` (`CAPACITY_EXHAUSTED`, for one).
The one exception is `PREPARED_REQUEST_GONE`, which itself says that an earlier signature may have
arrived: read the transaction by its hash first, and do not prepare it again before that.
After `WRITE_NOT_SEEN` sign the same request again, by the same id, and never create a new one.
`CertenError.guidance` says what to do: ask for the status by its id or by the transaction's hash,
or send exactly the same request with the same `Idempotency-Key` where the gateway answers a repeat for the first one.
Every other code is a condition that will not change on its own, so retrying it just burns attempts. The SDK already retries the retryable ones with exponential
backoff — a second retry loop wrapped around it is wrong.

| Code | HTTP Status | Retryable | Description |
|------|-------------|-----------|-------------|
| `BAD_REQUEST` | 400 | no | The request body or parameters are invalid |
| `VALIDATION_ERROR` | 400 | no | Request body failed schema validation |
| `UNAUTHORIZED` | 401 | no | Authentication is missing or invalid |
| `FORBIDDEN` | 403 | no | The API key is deactivated, expired, or lacks permission |
| `GRANT_REFUSED` | 422 | no | The Grant named by intent.grantRef does not allow this payment, read on Accumulate before it was prepared, or again right before it, or the last signature of a further signer, was sent. `reason` says why. The version: grant_version_unknown, grant_hash_mismatch, grant_superseded, grant_revoked, grant_expired, grant_not_yet_valid, or a rule of the lineage (lineage_empty: there is no such Grant). The parties: grant_subject_mismatch, subject_key_book_mismatch, grant_payer_not_agent_subject, grantor_not_overseer_of_payer. The payment: action_not_in_scope, source_not_in_scope, beneficiary_not_in_scope, asset_not_in_scope, raw_requires_exception, limit_per_transaction_exceeded, limit_cumulative_exceeded and limit_count_exceeded (each call, and all calls of this one payment together), condition_failed. Name the newest version of the Grant, or change the payment. For a payment above the limit of one payment that waits for a signed exception, send intent.exceptionRequested. |
| `NOT_FOUND` | 404 | no | The requested resource does not exist or is not accessible |
| `CONFLICT` | 409 | no | The resource already exists (e.g., duplicate identity name) |
| `RATE_LIMIT_EXCEEDED` | 429 | yes | Too many requests; the SDK backs off and retries using `Retry-After` |
| `CHAIN_UNRESOLVED` | 400 | no | The chain identifier could not be resolved to a deployment |
| `CLAIMS_UNREADABLE` | 503 | yes | The Grant, the mandate or an account they stand on cannot be read on Accumulate now, so what the payment claims was not checked and nothing was prepared or sent. Try again. |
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
| `HEADER_AUTHORITY_NOT_EXECUTABLE` | 422 | no | The intent named `additional_authorities` on a gateway whose operator has opted out of them. For a payment from a kernel account add the co-signer's key book to the payment account (`<adi>/kernel`) |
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
| `DRIP_UNAVAILABLE` | 503 | no | The platform cannot send a drip on this chain right now (switched off for it, no amount set, or the sponsor wallet is too low); the message names which. Nothing was sent: ask again later with a new `Idempotency-Key`, or use a faucet |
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
| `ACCOUNT_BUSY` | 409 | yes | Another write of the same data account is on its way to a block, so this signature was not sent. Send the same signature again in a few seconds. |
| `DATA_ACCOUNT_EXISTS` | 409 | no | create_data_account names an account that already exists; it is not created again and its authority set is left as it is. Write to the existing account with write_data, or name another account. |
| `DATA_ACCOUNT_URL_INVALID` | 400 | no | account_url of a create_data_account or write_data operation is not an account under the identity's own ADI (create_data_account: a direct child of it). Name an account of the identity's own ADI, e.g. acc://<adi>/certen-mandates. |
| `DATA_ENTRY_INVALID` | 400 | no | write_data entries is not a list of 1 to 64 elements, each hex of whole bytes. Send each element of the entry as even-length hex; the bytes are written unchanged. |
| `DATA_ENTRY_TOO_LARGE` | 400 | no | The write_data entry is over 20480 bytes across its elements, the bound on one Accumulate data entry. Write a smaller entry. |
| `DATA_OPERATION_MALFORMED` | 400 | no | A create_data_account names entries, or an authority_url that is not a key book of the same ADI that is there; or a write_data names an authority. Send create_data_account with account_url, and with authority_url only for another key book of the identity (made before with create_key_book); send write_data with account_url and entries only. |
| `DATA_OPERATION_SINGLE` | 400 | no | A request carries more than one create_data_account or write_data operation. Send one data operation per request. |
| `EFFECT_REQUIRED` | 422 | no | A contract call names no event that would show its effect. Add contractCall.expectedEvents. |
| `EFFECT_UNPROVABLE` | 422 | no | The stated effect cannot be shown by the logs of the transaction. State an event that the call causes, instead of a storage value, a dataHash of zeros or the Executed event of the kernel itself. |
| `GRANT_REF_MALFORMED` | 422 | no | intent.grantRef is not exactly {grantId, version, grantHash}: grantId matching [a-z0-9][a-z0-9._-]{0,62}, version an integer from 1 up to 2^53-1 (a number, not a string), grantHash 0x and 64 lower-case hex. The message names the member. The bridge refuses the same shapes by the same name. A producer with no Grant omits the member. Send grantRef inside intent as {"grantId":"...","version":1,"grantHash":"0x..."}, or omit it. |
| `IDENTITY_BOOK_INVALID` | 400 | no | The identity has no key book of its own that holds its key page, so a data account cannot be given the identity's own book as its sole authority. Set the identity's book_url to its own key book. |
| `IDENTITY_KEY_PAGE_FOREIGN` | 400 | no | The identity's key page is not in its own ADI; a data operation is signed by the identity's own page only. Set the identity's key_page_url to a page of its own key book. |
| `IDENTITY_KEY_PAGE_MISSING` | 400 | no | The identity has no key page configured; a data operation is signed by the identity's own page only. Set the identity's key_page_url. |
| `IDENTITY_NOT_ACTIVE` | 409 | no | The identity is not active yet, and its kernel accounts are created after it is. Wait until the identity is active, then send the request again. |
| `KERNEL_ACCOUNT_AMBIGUOUS` | 409 | no | More than one kernel account could make the payment. Name it with intent.account, or with fromAddress on the legs. |
| `KERNEL_ACCOUNT_MISMATCH` | 400 | no | fromAddress is not a kernel account of one data account of this identity on every chain of the payment, or the Midnight kernel named for registration obeys other accounts. Send `fromAddress` of one kernel data account of the identity, the same on every chain, or leave it out. |
| `KERNEL_ACCOUNT_UNSAFE` | 409 | no | The kernel account could be lost or taken over as it is set up, and nobody can rescue it later. `rules` names every rule it breaks. Do what the text says for each rule, then send the request again. |
| `KERNEL_ACCOUNTS_INVALID` | 400 | no | The two data accounts named for the kernel cannot be used: they are one account, or no direct accounts of the identity. Name two different data accounts of the identity. |
| `KERNEL_ACCOUNTS_NOT_READY` | 409 | no | A data account that the kernel would obey is of another type, or its authorities are not its own. The text names it. Set the account up as the text says, then send the request again. |
| `KERNEL_AUTHORITIES_ON_ACCOUNT` | 422 | no | This gateway's proofs cannot carry additional authorities of a single kernel payment yet. To have a further key book approve every payment, add it to the data account of the kernel. |
| `CHAIN_NOT_SERVED` | 409 | no | The served list of CERTEN on Accumulate does not have this chain, or has it off. Nothing new is taken on there. A change of control that only removes verifiers, or adds one that the list names, still goes through. Choose a chain that GET /v1/chains shows with kernel accounts. |
| `CHAIN_PAUSED` | 409 | yes | The served list of CERTEN on Accumulate has this chain paused: no new payment and no new account. Changes of control go on. Wait until GET /v1/chains shows kernel accounts on the chain again. |
| `SERVED_LIST_UNREAD` | 503 | yes | What CERTEN serves is written on Accumulate, and this deployment has not been able to read it yet, so it takes on nothing new. A payment that CERTEN has begun to carry out goes on; one that is signed and not begun waits, and ends with its window if that comes first. Send the same request again in a few minutes. |
| `VERIFIER_NOT_SERVED` | 409 | no | The served list of CERTEN on Accumulate does not have the verifier that the payment, or the new account, would go through. Add a verifier that GET /v1/chains names to the account with a change of control, which still goes through, or pay from another account. |
| `KERNEL_CHAIN_UNSUPPORTED` | 422 | no | There are no kernel accounts on this chain. Choose a chain on which `chains.list()` shows kernel accounts. |
| `KERNEL_CLAIMS_UNSUPPORTED` | 422 | no | intent.subject: the subject of a kernel payment is named beside intent, not in it. |
| `KERNEL_DEPLOY_LIMIT` | 429 | yes | An organisation that has not been approved yet has ordered its kernel accounts for today. Try again tomorrow, or ask CERTEN to approve the organisation. |
| `KERNEL_ENTRY_UNPROVABLE` | 400 | no | A write_data entry whose first element is a kernel intent index (CERTEN-KERNEL-INDEX) has a shape no verifier can certify: an element of exactly 64 bytes, an index that is not 96 + 256 n bytes with 1 to 16 legs, or an element count other than one index plus one payload per leg. Build the entry with @certen.io/sdk buildKernelIntent (or buildKernelIntentForA for the ZK light client): [index, payload 1, ..., payload n], no 64-byte element. |
| `KERNEL_EVIDENCE_BUSY` | 503 | yes | The gateway already holds the most evidence files it sends at once (6), or this organisation, with the holders of its share links, already has its share of them (2). A download that outlasts its window (30 s + 1 s per MiB) is closed. Retry after the Retry-After seconds. Download the files one after the other. |
| `KERNEL_EVIDENCE_ELSEWHERE` | 404 | no | A payment from a kernel account has evidence files and no proof artifact, so the proof routes have nothing of it. Read evidence_url of the answer; while it is null there is no evidence, and transaction_url says how far the payment has come. |
| `KERNEL_EVIDENCE_NOT_FOUND` | 404 | no | The transaction is no kernel payment of this organisation with evidence, or the file does not belong to it. Evidence exists when a leg states evidence_sha256. |
| `KERNEL_GIVEN_UP` | 409 | no | That kernel account can no longer be repaired, so CERTEN does not serve it. The text says why. Nothing was prepared or registered. Pay from another account of the identity, or have a new one made. Send no money to this one. |
| `KERNEL_INTENT_INVALID` | 400 | no | A member of the kernel payment is missing, malformed, or has no meaning there. The message names it. |
| `KERNEL_INTENT_REFUSED` | 422 | no | The payment breaks a rule of the kernel, so it could never run. The message names the rule. |
| `KERNEL_NAME_TAKEN` | 409 | no | Another Midnight kernel account ends in the same 20 bytes, by which CERTEN's services name it. The second is not served. Use another kernel account. Ask CERTEN if this one is needed. |
| `KERNEL_NOT_DEPLOYED` | 409 | no | The identity has no kernel account on that chain. Deploy one on the chain the message names. Send no money to an address before that. |
| `KERNEL_NOT_GENUINE` | 422 | no | The contract at that Midnight address is not the released kernel, or is bound to another network. Check chain and address. Send it nothing. |
| `KERNEL_NOT_LISTED` | 404 | no | That address is not in the list of checked kernel accounts on this chain. Check chain and address. A new account is listed a few minutes after its deployment is final. |
| `KERNEL_ORDER_CHANGED` | 409 | yes | The order for this kernel account ended while it was asked for again. Send the request again. |
| `KERNEL_ORDERED_ELSEWHERE` | 409 | no | The kernel of these data accounts was ordered by another organisation. Use the organisation that ordered it, or other data accounts. |
| `KERNEL_PARTITION_UNSUPPORTED` | 422 | no | CERTEN has no verifier on this chain for the part of Accumulate that the identity is on. Choose a chain that GET /v1/chains names for this partition. |
| `KERNEL_REGISTERED_AGAIN` | 409 | no | The registration that was to be stopped is over, but the account was registered again since, and this organization still pays for it. Stop the registration whose id the message names. If a key was stolen, revoke it first. |
| `KERNEL_RELEASE_OUTDATED` | 503 | yes | Accumulate was updated, and the release that kernel accounts are made from has no verifier for its new rules yet. Nothing was ordered or held. Wait until GET /v1/chains names the partition of the identity again. |
| `KERNEL_RELEASE_EARLY` | 503 | yes | The release that kernel accounts are made from is for the rules after Accumulate's next update, which is not active yet. Nothing was ordered or held. Wait until GET /v1/chains names the partition of the identity again. |
| `KERNEL_RULES_MISMATCH` | 409 | no | The verifiers that the kernel account trusts can prove no payment under the rules that Accumulate runs now, so the payment could never run. Nothing was prepared or sent. Do what the text says: change the verifiers of the account, wait for the update, or pay from another account. |
| `KERNEL_QUOTE_UNSUPPORTED` | 422 | no | A kernel payment is priced when it is admitted and takes no quote. Leave quote_id out. |
| `KERNEL_REGISTRATION_REFUSED` | 403 | no | The challenge, its signature, or the authority of the signing key over the kernel's principal does not hold. Ask for a new challenge and sign its text with a key that is on a page of a key book of the principal. |
| `KEY_BOOK_EXISTS` | 409 | no | create_key_book names an account that already exists; it is not created again. Use the book as it is, or name another one. |
| `KEY_BOOK_INVALID` | 400 | no | A create_key_book is not one operation with book_url, a direct child of the identity, and public_key_hash, the SHA-256 of its first key. Name both, and nothing else but credits_acme. The other keys and the threshold follow with add_key and set_threshold, signed by that first key. |
| `KEY_BOOK_NOT_GOVERNED` | 400 | no | A remove_key names a key page of another ADI's book, and this identity's own book is not an explicit authority of that book. Name a page of your own book, or have your book added as an authority of the agent's key book first. |
| `KEY_PAGE_LAST_KEY` | 400 | no | The key-page operations would leave the page with no key. Nobody could sign for it, and Accumulate refuses to delete the last key of a book's page 1. Add the replacement key in the same request, before the remove (e.g. an owner-held revocation key). |
| `KEY_PAGE_URL_INVALID` | 400 | no | key_page_url is not a key page URL (acc://<adi>/<book>/<n>). Name the key page, e.g. acc://agent-7.example.acme/book/1. |
| `LEGACY_INTAKE_CLOSED` | 422 | no | This gateway no longer accepts payments or accounts in the validator-settled format, or an approval of a payment already written in it, nor quotes its price. Nothing was charged, signed or written. Use a kernel account; the refusal of a quote states what one costs in `kernel_prices`. Rejecting a waiting payment is still possible. |
| `MANDATE_REFUSED` | 422 | no | The mandate named by intent.mandateRef does not allow this payment. `reason` says why: mandate_missing, mandate_not_of_grant, mandate_hash_mismatch, mandate_superseded, mandate_withdrawn, mandate_expired, mandate_not_yet_valid, mandate_grant_not_head, mandate_exceeds_grant, mandate_asset_mismatch, mandate_beneficiary_not_listed, mandate_per_payment_exceeded and mandate_cumulative_exceeded (each call, and all calls of this one payment together), or a rule of its account. Name the newest version of the mandate, or change the payment. |
| `MANDATE_REF_MALFORMED` | 422 | no | intent.mandateRef is not exactly {mandateId, version, mandateHash}, or is sent without subject and intent.grantRef. |
| `MIDNIGHT_CONTRACT_RECIPIENT` | 422 | no | A Midnight leg pays a contract (targetKind "contract"). A Midnight contract receives unshielded tokens only through its own circuit in the same transaction, which an account transfer does not make, so the transfer could never settle and the validators refuse it. Refused before anything is prepared or signed. Pay a user address (targetKind "user", the default): a Midnight wallet address or its 64 hex digits; or, for a shielded token, a shielded address (targetKind "shielded", mn_shield-addr...). |
| `ORDER_NEEDS_LINKED_INTENTS` | 422 | no | All or nothing between chains was asked for (executionMode `atomic`); no relayer can undo a leg that has run on another chain. Ask for executionMode `sequential` (served in order), or send the later part as its own payment when the first is `executed`. |
| `ORDER_NOT_UNDERSTOOD` | 422 | no | The metadata of the header begins with certen-order but is neither certen-order/1;on-failure=stop nor certen-order/1;on-failure=continue; no relayer would run it. Use one of the two texts, or other metadata. |
| `ORDER_WINDOW_TOO_SHORT` | 422 | no | The legs run one after the other, and the window is shorter than the time they take as CERTEN measures it now. Set expires_at to the time the message names, or later. |
| `POLICY_HASH_MALFORMED` | 422 | no | intent.policyHash is not 0x followed by 64 lower-case hex digits. A producer that declares no policy hash omits the member. Send policyHash inside intent as 0x and 64 lower-case hex, or omit it. |
| `PROOF_V2_BUSY` | 503 | yes | The gateway is already streaming the most proof v2 documents it serves at once (8), or this organisation already holds its share of them (2), or the proof service is serving its limit of large documents. A document is streamed at the pace its reader takes it, so the number of open streams is bounded, and a stream that makes no progress for 30 s, or outlasts its window (30 s + 1 s per MiB), is closed to give its slot back. Nothing was requested from the proof service by the gateway-side refusals. Retry after the Retry-After seconds. Reading the document at once, and from fewer concurrent requests, frees a slot sooner. |
| `SIGNER_KEY_PAGE_INVALID` | 400 | no | signer_key_page is a page of another key book of the identity, and this operation cannot be signed by it, or its key was not named. Name signer_public_key. Such a page signs changes of its own book's pages (key_page_url) and write_data; everything else is signed by the identity's own page. |
| `SPONSOR_KEY_PRESENT` | 409 | no | A key page of the identity still holds the key CERTEN created it with, which could move what the kernel account holds. Wait until the identity is active, or remove that key. |
| `SUBJECT_GRANT_REF_REQUIRED` | 422 | no | A subject was named without intent.grantRef. A Grant's subject resolves only through the registry of the Grant's grantor, so the grantor cannot be known without the Grant; the request is refused before anything is read or prepared. Send intent.grantRef {grantId, version, grantHash} with the subject (and subject.grantor when the grantor is not the submitter). |
| `SUBJECT_UNPROVEN` | 422 | no | The subject named in `subject` is not established by the chain, so the intent was refused before anything was prepared. The subject is resolved ONLINE (GR-58 to GR-62): through the registry of the grantor of the Grant named by intent.grantRef, with the subject itself accepting it, and reading no key page and no past state. The body carries `state: "subject_unproven"` and a `reason` from the closed set of GRANT.md GR-30. The request: asserted_malformed, expect_type_malformed (no valid type was stated). The registry: registry_unreadable (the gateway could not read, or has no, registry; it may clear later), not_registered, registry_owner_mismatch, registry_ambiguous, registration_schema_mixed, registration_unverified, registration_malformed, registration_principal_mismatch, registration_fork, registration_version_gap, registration_prior_mismatch, registration_principal_changed, registration_type_changed, registration_time_regress, registration_status_transition_invalid, principal_is_subject, subject_suspended, subject_retired, submitter_not_authorized, subject_type_mismatch. The acceptance: subject_acceptance_missing (the subject never accepted, or the acceptance was not in force when the registration was written), subject_acceptance_revoked, acceptance_account_not_subject, acceptance_malformed. The accounts the Grant, the registry and the acceptance live in must be owner-only and written only after creation: account_authority_not_owner_only, account_authority_includes_subject, account_authority_changed, account_authority_unreadable, account_history_unreadable, account_history_incomplete, account_owner_mismatch, and account_entry_undecodable (one bad entry refuses the whole account). The Grant lineage: lineage_empty (no such Grant on the chain), lineage_unreadable, lineage_unverified_version, lineage_fork, lineage_version_gap, lineage_prior_mismatch, lineage_time_regress, lineage_subject_changed, lineage_grantor_changed, grant_hash_mismatch, as the core names them. Register the subject in the registry of the grantor (a data entry in <grantor-adi>/certen-subjects written by the grantor, naming this submitter or the grantor as the submitter) and have the subject accept it (certen.acceptance/v1 in <subject-adi>/certen-acceptances), then send intent.grantRef and `subject` with its ADI, its type and, when the submitter is not the grantor, subject.grantor {adi, key_book}. |
| `WRITE_NOT_SEEN` | 504 | no | A signed write was sent several times and Accumulate never showed it. Sign the same request again, by its id: its transaction stays the same, so it cannot run twice. Do not create a new request; that would be a second one. If the answer is PREPARED_REQUEST_GONE, follow that code. |
| `PREPARED_REQUEST_GONE` | 409 | no | The prepared request was already used for a send, or is too old (10 minutes to an hour, by its kind), so it cannot be signed any more. An earlier signature of it may still have arrived. First read the transaction by its hash. Create a new request only when that one was never signed, or is not on Accumulate and its window (expires_at), when it has one, has passed: before that, a new one can run beside it. |
| `CONTROL_VOIDS_UNSEEN` | 409 | no | CERTEN keeps the key of this identity and would sign a change of who controls a kernel account at once. It voids payments that have not run, and the request does not name all of them; or CERTEN could not list them. Nothing was signed. Show the person what `control_voids` in the answer lists, or that it cannot be listed. Only after their yes send the same request again with exactly the hashes that were shown (`controlVoidsSeen`; `[]` when they could not be listed). `certen kernel send` and `certen pending sign` ask by themselves. |
| `RETIRED_PAYMENTS_BUSY` | 503 | yes | The gateway is already reading the records of the most payments in the retired format that it reads at once. It says nothing about whether the payment was executed. Ask again after the Retry-After seconds; do not make the payment again because of it. |

`NETWORK_ERROR` is retryable for a read, and for a write when no connection was made. After a lost connection the SDK
itself repeats a write only with the same `Idempotency-Key`, on a route that answers for the first one; after a timeout
it does not. A new request, with a new key, can open a second intent — on a value transfer, that means paying twice.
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
gateway whose operator has opted out of them (`INTENT_HEADER_AUTHORITIES=reject`). For a payment from a kernel
account a gateway whose proofs cannot carry the field yet refuses it with 422 `KERNEL_AUTHORITIES_ON_ACCOUNT`.
A key book that must approve every payment belongs on the payment account (`<adi>/kernel`). The SDK raises
`CertenHeaderAuthorityNotExecutableError`, whose `guidance` says what to do instead: make the party
that must co-sign an authority on the account that pays. Retrying the same request is refused again.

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
