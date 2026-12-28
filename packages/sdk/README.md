# @certen.io/sdk

TypeScript client for the [CERTEN Gateway](https://gateway.kompendium.co/reference) — proof-gated
cross-chain execution on Accumulate.

**Docs: <https://docs.kompendium.co>** · **Get an API key: <https://gateway.kompendium.co/portal>**

```bash
npm install @certen.io/sdk
```

Requires **Node 22 or 24** (`engines.node >=22`). To sign through the SDK, also install the optional peer `@certen.io/proof-verify` (see *Every signature is checked first*).

```ts
import { CertenClient } from '@certen.io/sdk';

const certen = new CertenClient({ apiKey: process.env.CERTEN_API_KEY! });

// One call: opens the intent, signs what comes back, submits the signature.
const { intentId } = await certen.execute.transfer({
  execution: 'kernel',               // from the identity's kernel account
  identityId,
  adiUrl: 'acc://your-org.acme',
  fromChain: 'accumulate',
  toChain: 'base-sepolia',
  toAddress: '0xBe00…9251',
  amount: '0.001',                   // WHOLE units, as a string
  publicKey,                         // the key that signs, 64 hex
  sign: (hashHex) => ed25519Sign(hashHex),   // YOU hold the key
});

await certen.execute.wait(intentId);                            // about half an hour for each proof (budget: 90 min)
const evidence = await certen.transaction.evidence(intentId);   // the files that your counterparty checks
```

`execution: 'kernel'` is needed: CERTEN's validators, and the abstract accounts they paid from, were stopped on 2026-12-26, and a payment without it is refused (`LEGACY_INTAKE_CLOSED`). The identity
must have a kernel account on the chain: `openKernelAccounts`, or `certen setup` in the CLI.

`execute.send` is the same transfer with everything the identity already knows filled in: it derives the ADI from `identityId`, and refuses before the network is
touched or anything is signed a recipient that is not an address (or whose EIP-55 checksum fails), an asset that is not the chain's native token, an amount that is zero or looks like wei,
and a chain the catalogue does not know.

```ts
const { intentId, fromAddress } = await certen.execute.send({
  execution: 'kernel', identityId, chain: 'base-sepolia', toAddress: '0xBe00…9251', amount: '0.001', sign: (hashHex) => ed25519Sign(hashHex), publicKey,
});
```

Prefer `execute.*` — it is the same flow every integration writes, with the details that are easy to
get wrong already handled. The raw resources are there when you need to drive the steps yourself:

```ts
const opened = await certen.transaction.create({ execution: 'kernel', identityId, intent });   // intent: { legs: [...] }
// `signing_data` is absent in provider mode, where the gateway holds the key and there is
// nothing for you to sign.
const hash = opened.signing_data?.hash_to_sign;
if (!hash) throw new Error('provider mode: no signature required from you');
await certen.transaction.submitSignature(opened.intent_id, {
  signature: ed25519Sign(hash),
  publicKey,
});
```

**Your key never leaves your process.** The gateway computes what must be signed and you decide whether to
sign it. That is the supported posture for anything carrying value — see
[the external-signing guide](https://docs.kompendium.co/external-signing.html).

---

## Configuration

```ts
new CertenClient({
  apiKey: 'ck_live_…',           // required
  baseUrl: 'https://…',           // optional — see precedence below
  maxRetries: 3,                  // default 3
  baseBackoffMs: 250,
  maxBackoffMs: 8_000,
  autoIdempotencyKey: true,       // default: every POST gets one
});
```

**Base URL precedence:** `options.baseUrl` → `$CERTEN_API_URL` → `https://gateway.kompendium.co`. The env var
is there so a deployment can be retargeted at staging or a self-hosted gateway without a code change.

**The client only talks to its own gateway.** Every request URL, every `submit_url` a response names, and every redirect must stay
on the base URL's origin; anything else is refused with `FOREIGN_ORIGIN_URL` before a credential is attached or anything is signed.
Every id, hash or token you pass is encoded as exactly one path segment; an empty one, or one made only of dots, is refused
with `INVALID_PATH_PARAMETER` instead of reaching a different route.

## Browsers

`@certen.io/sdk` runs in a browser through the **`browser` export condition** (webpack, Vite, esbuild and rollup select it
automatically), or explicitly as `@certen.io/sdk/browser`. That entry is the client, its resources, the typed errors, the status
table, the chain catalogue and the pure helpers; it uses Web Crypto and no Node module. Two things need Node and are only in the default entry:
`CertenAgent` / `ed25519Signer` (a local signing key) and `fetchSharedProof` / `decodeSharedBundle` (gunzip). A browser sends no
`User-Agent` (it forbids scripts setting one). `verifyReceipt` uses Web Crypto's ed25519; a runtime without it reports the signature
check as `skipped`, never as `ok`. CI bundles the browser entry and runs it with `process`, `Buffer` and `require` removed.

## Every signature is checked first

`execute.contractCall`, `execute.transfer`, `execute.cosign` and `CertenAgent`'s governance operations never sign a bare `hash_to_sign`. They rebuild the transaction the gateway returned
(`signing_data.transaction`, `signing_data.signature_metadata`), recompute every hash and match what it would authorise to your request, then sign; any disagreement throws
`SIGNING_DATA_MISMATCH` naming the field, and nothing is signed. `beforeSign(summary)` shows what the signature authorises and may decline. There is no option to sign without the check. It needs the
optional peer `@certen.io/proof-verify`, and a gateway that returns the unsigned transaction; in a browser, signing through the SDK is refused until the verifier runs there.

## Verify a proof: `@certen.io/sdk/verify`

A separate entry point, so the API client stays light: it needs the optional peer `@certen.io/proof-verify` (and, under it, the Accumulate encoder).

```ts
import { CertenClient } from '@certen.io/sdk';
import { loadProofEvidence, verifyBundle, bundleInputOf } from '@certen.io/sdk/verify';

const client = new CertenClient({ apiKey });
const evidence = await loadProofEvidence(client, intentId);          // bundle + proof v2 document (or why there is none)
const v = verifyBundle(bundleInputOf(evidence), { header });         // header: the execution chain's block header, from your own node
v.overall;  // 'verified' | 'partial' | 'failed' | 'no_evidence'
v.layers;   // one verdict per layer, with the evidence it was checked against
```

This is for payments of before 2026-12-26. A payment from a kernel account has evidence files instead: `loadPaymentEvidence`, `verifyPaymentEvidence`, below.

The Accumulate side is checked from the proof v2 portable document, the execution outcome from the bundle's own receipt. A `verified` field in a
bundle is never read as a verdict (it comes back as `bundleStatements`), and neither is the gateway's own receipt. When the gateway serves no
proof v2 document for a proof, `proof.portable()` throws `PROOF_V2_EVIDENCE_NOT_SERVED` and `loadProofEvidence` reports it as `notServed`: the result is
`no_evidence`, never a pass.

### An evidence file of a kernel payment

```ts
import { verifyEvidenceFile } from '@certen.io/sdk/verify';
const v = await verifyEvidenceFile(bytes, { payment: txHash, trustedBlocks });   // the file from the web app, a share link or the gateway, as it is
v.verdict;       // 'verified' | 'refused' | 'unverifiable'
v.intentProven;  // `verified` is about what happened on the chain: this says whether the intent is proven as well
v.summary;       // sentences: what is proven, what is not shown, what is still trusted
```

It is the answer of `verifyZkevFile`, offline. `payment` refuses a file about another transaction. A file of another kind throws `EVIDENCE_FILE_UNKNOWN`, and a proof
of before the kernels `NOT_A_KERNEL_PAYMENT`: that one goes to `verifyEvidence`.

### The receipt

`buildReceipt` is the whole answer to "what happened": it reads the intent, verifies its proof **here**, optionally reads the recipient's balance from **a node of yours**, and assembles one record
(`assembleReceipt` is the pure half, in the main entry, and needs no verifier).

```ts
import { buildReceipt } from '@certen.io/sdk/verify';

const receipt = await buildReceipt(client, intentId, { rpc: process.env.MY_NODE, request });
receipt.verdict;  // 'verified' | 'partial' | 'failed' | 'pending' | 'unproven'
receipt.gaps;     // what is not established, one entry each: empty exactly when verdict is 'verified'
receipt.ids;      // intent, Accumulate tx, destination tx (from the verified proof), proof id
```

`verified` needs the proof to verify **and** the value to have arrived. The proof's execution layer stays unchecked until the receipts root is compared with a header from a node you named, so without
`rpc` a receipt is `partial` and says which layer. When the process must not call a node itself (a server an agent drives), fetch the block header from your own node and pass it as `header:
{ receiptsRoot, hash?, number? }` instead: it closes the same layer, cannot read the recipient (so a transfer stays `partial`), is refused with `INVALID_HEADER` if it has no `receiptsRoot` (a header
with nothing to compare is not a comparison), and cannot be combined with `rpc`. `@certen.io/mcp`'s `certen_receipt` is this call. A proof that could not be fetched is `unavailable` (not "no evidence"), a recipient that could not be read is `unreadable`, and neither is ever turned
into a pass. `rpc` is yours: no CERTEN credential is sent to it, no redirect is followed, and its URL (which can carry a key) is never put in a message or the receipt, only its host.

## What it does for you

**Automatic idempotency on POSTs.** Every POST gets a generated `Idempotency-Key` so a retried network error
is safe to replay. This matters more than it sounds: without one, a timeout is indistinguishable from success,
and a blind retry can open a second intent or burn identity quota. Opt out per-client with
`autoIdempotencyKey: false`, or per-route with `noAutoIdempotencyRoutes`.

**Retries with backoff, and rate-limit awareness.** Transient failures retry with exponential backoff. On a
`429` the client remembers the reset window and pre-emptively waits rather than hammering.

**Typed errors.** Catch the class you care about instead of matching on status codes:

```ts
import { CertenAuthError, CertenRateLimitError, CertenBadRequestError, CertenServerError } from '@certen.io/sdk';

try {
  await certen.identity.create({ name: 'buyer-bot', publicKey, publicKeyHash });
} catch (e) {
  if (e instanceof CertenBadRequestError) { /* your request — fix and retry */ }
  if (e instanceof CertenRateLimitError)  { /* back off; e carries the reset */ }
  if (e instanceof CertenAuthError)       { /* key is wrong, revoked, or lacks the scope */ }
  if (e instanceof CertenServerError)     { /* gateway or downstream — safe to retry */ }
}
```

**Pagination helpers.** `paginate` and `paginateWithTotal` iterate a paged endpoint as an async generator.

## An agent, as one object

`CertenAgent` is the composition an autonomous agent needs: one identity, accounts on any chain,
and every proof-gated verb, with the key held by a signer that never leaves the process.

```ts
import { CertenClient, CertenAgent, ed25519Signer } from '@certen.io/sdk';

const signer = ed25519Signer(process.env.AGENT_SEED);            // 64 hex; or ed25519Signer() and persist .seedHex
const agent = new CertenAgent(new CertenClient({ apiKey }), signer);

const kernel = { controlKeys: [ownerPublicKey, spareOwnerPublicKey], controlSigners: [ownerSigner] };   // the owner's keys, not the agent's
await agent.provision({ name: 'seller-bot', chains: ['base-sepolia'], kernel });
await agent.linkChain('arbitrum-sepolia', { kernel });            // same ADI, no new identity, no new key

const intent = await agent.call({
  chain: 'base-sepolia',
  call: { target: escrobot, functionSignature: 'ship(bytes32,string)', args: [orderId, 'TRACK-1'],
          expectedEvents: [{ contract: escrobot, topic0: shippedTopic }] },
});
await agent.wait(intent.intentId);
const link = await agent.share(intent.intentId);                  // verifiable by a stranger, no account needed

await agent.token({ chain: 'base-sepolia', token: usdc, to, amount: '1000000' });   // 1 USDC, proof-gated
await agent.governance.requireSigner('acc://owner-policy.acme/book');               // the owner's rules gate every spend
await agent.governance.requireSigner('acc://owner-policy.acme/book', { account: 'book' }); // ...and who may act for the agent
```

Resume an existing agent by passing its saved `state` (identity id, ADI, accounts) as the third
constructor argument. An escrow or any other contract ABI belongs on top of `call()`, not inside.

With `kernel` an agent gets a kernel account: made as `certen kernel create` makes it, or found when it is there. It needs a second key book with keys that are not the agent's. Without `kernel` it
gets an abstract account, the kind of before 2026-12-26, which the hosted gateway refuses (`LEGACY_INTAKE_CLOSED`).

```ts
const paid = await agent.transfer({ chain: 'base-sepolia', to, amount: '0.001' });
paid.execution;                                                   // 'kernel', from paid.fromAddress
```

An agent with both kinds on a chain pays from the kernel account. Before it opens such a payment it makes the checks of `certen send`, and it refuses one
(`KERNEL_ACCOUNT_LACKS_SIGNER`) that a key book on the identity must sign and the kernel account does not ask for: a kernel account has authorities of
its own. `governance.requireSigner(book)` sets both. An older saved state still loads; `refresh()` finds a kernel account that was made elsewhere.

## A principal's interventions, and the seat's record

`revokeGrant`, `revokeAgentKey`, `cancelByRejectVote` and `replaceAgent` are the principal's acts on its agent, each held by a named
seat (`seat:<name>`) with a reason of at least 10 characters, and each done on chain by the principal's key. Every result carries
`seatRecord`: exactly the form the Console's `POST /agents/interventions` takes (`act`, `subject`, `seat`, `reason`, `txHash`, plus
`keyTxHash` on a revoke and `replacedBy` on a replace; hashes are 64 lower-case hex), with `recordedAtSeat: false` and
`SEAT_RECORD_STATEMENT`. The act is recorded in the seat's decision log only when the named person submits `seatRecord` at the seat, in a
person session; the SDK holds no person session and records nothing there, and the Console records only an act it reads on chain.

```ts
import { revokeGrant, revokeAgentKey, revokeSeatRecord } from '@certen.io/sdk';

// signer: { publicKey, sign }, whose `sign` returns the signature itself and no Promise
const grant = await revokeGrant(client, { principal, page, head, signer, seat: 'seat:harbor-supervisor', reason });
const key = await revokeAgentKey(client, { principal, page, agentPage, keyHash, revocationKeyHash, signer, seat: 'seat:harbor-supervisor', reason });
const { seatRecord } = revokeSeatRecord(grant, key);   // one revoke: txHash = the Grant write, keyTxHash = the key operation
// the named person submits seatRecord at the seat: POST /agents/interventions
```

`replaceAgent` makes three writes: it retires the old agent's registration, registers the new agent, and issues its Grant. It reads your Accumulate node first (`accumulateRpc`; default the public Kermit node), writes nothing
that is there already, and refuses (`INTERVENTION_STANDS`) what would stand beside another entry. When it stops in the middle, the error's `guidance` says which writes are out and which are left, and the same call goes on
(`INTERVENTION_STOPPED`). Before each write it reads Accumulate again. A write that waits in line is never called "not made", and one whose operation ended without effect is made again under a new key.
Look at `oldAgentRetired` and `say`: with a page that needs several signatures nothing has run yet when it returns. The Grant and the key of the old agent stay valid until `revokeGrant` and `revokeAgentKey` end them.
`planReplacement` shows all of it without a key; give what it returned as `reviewed`, and other documents than the ones that were read are refused.

A hash the result does not have is absent from `seatRecord`, and `seatRecord.absent` names it and why
(`provider_signing_pending`, `gateway_returned_none`, `tx_hash_unreadable`, or for `revokeAgentKey` alone `grant_write_not_in_this_call`);
the Console refuses a record without `txHash`. `cancelByRejectVote` takes `subject`, the agent whose pending transaction it rejects.

## Resources

| | |
|---|---|
| `certen.identity` | `create` · `get` · `update` · `retire` · `readiness` · `topUpCredits` · `drip` |
| `certen.transaction` | `create` · `quote` · `submitSignature` · `get` · `list` |
| `certen.chains` | `list` · `get` · `enabled` · `balance` |
| `certen.sign` | `create` · `submitSignature` |
| `certen.governance` | `create` · `submitSignature` · `get` |
| `certen.pending` | `list` |
| `certen.portfolio` | `get` |
| `certen.webhooks` | `register` · `list` · `update` · `remove` · `rotateSecret` · `verify` · `deliveries` · `delivery` · `checkDelivery` · `redeliver` |
| `certen.admin` | `createOrg` · `createApiKey` · `listApiKeys` · `revokeApiKey` · `rotateApiKey` · `getAuditLog` · `getUsage` |

The gateway serves ~80 endpoints; this covers the integration surface. For anything else, the
[live spec](https://gateway.kompendium.co/docs/json) is authoritative and the client's `request` path will
carry it.

## Chains

One typed catalogue, `CHAIN_CATALOGUE`, holds every chain fact the SDK, the CLI and the MCP server use:
slug, numeric id, gas token and decimals, block time, faucet, aliases, and whether it is on by default.

| Chain | Id | Gas | Default |
|---|---|---|---|
| `ethereum-sepolia` | 11155111 | ETH | on |
| `base-sepolia` | 84532 | ETH | on |
| `arbitrum-sepolia` | 421614 | ETH | on |
| `telcoin-adiri` — Telcoin's **Adiri testnet** | 2017 | TEL (18 decimals) | off |

The catalogue says what a chain IS; the gateway says whether it may be used. Offer what
`client.chains.enabled(configured?)` returns: the configured chains (default: the three above) that
`GET /v1/chains` serves right now. `parseEnabledChains('…,telcoin-adiri')` turns a setting into that list
and refuses an unknown or retired chain by name.

The funding guard reads each chain's own gas token (`readNativeBalance`). On Adiri an empty TEL account
throws `CertenUnfundedAccountError`; a gas balance it cannot identify (an unknown chain, a balance row that
is not the chain's gas token, or an unreadable one) throws `CertenFundingUnverifiableError` rather than
letting the intent through.

## Reads, estimates, and two calls that spend the platform's funds

```ts
// Reads (nothing is spent or created)
await certen.chains.balance('base-sepolia', '0x…');            // any address's native balance, as a decimal string: '0.25'; '0' is an empty account
await certen.identity.readiness(id, { chain: 'base-sepolia' }); // identity, key, credits, chain account + balance, org balance: one read, facts only
await certen.transaction.quote({ execution: 'kernel', identityId, intent });   // what it would cost and whether it would be admitted: an ESTIMATE, nothing created

// Calls that spend the PLATFORM's funds. Each needs an Idempotency-Key and is OFF unless the deployment's operator switched it on.
await certen.identity.topUpCredits(id, { credits: 500, idempotencyKey: 'order-4411' }); // sponsor-paid ACME credits (1 credit = $0.01)
await certen.identity.drip(id, 'base-sepolia', { idempotencyKey: 'drip-77' });          // testnet gas to the identity's own account
```

`balance` needs an API key (it reads through the gateway's node), and a node that did not answer is `BALANCE_UNREADABLE`, never a zero.
`readiness` reports **facts and says nothing like "ready"**; each section has its own `state`, and an `unreadable` one does not fail the others.
`client.readiness()` is the longer way to the same question: it checks the key page against Accumulate itself, which the gateway's aggregate does not.

`topUpCredits` and `drip` return `202` with `status: 'unconfirmed'` when nobody can say whether the money moved. **That is data, not an error:
read the balance before asking again**, because a new key is a second draw. Pass your own `idempotencyKey` so a retry after a crash reuses the
same one; left out, the SDK generates one for that call (and the same one on its own internal retries). Both are refused with a code you can
read when switched off (`CREDIT_TOPUP_DISABLED`, `DRIP_DISABLED`; not retried), limited (`CREDIT_TOPUP_LIMIT`, `DRIP_LIMIT`), or, for the drip,
aimed at something that is not a testnet (`DRIP_TESTNET_ONLY`). The drip sends nothing anywhere you name: the destination is the account the
gateway recorded for the identity and the amount is the operator's.

## Three things to know

**Identity creation is asynchronous.** `identity.create` resolves with a `202`-shaped result and provisioning
continues. Poll `identity.get` until the status is terminal, and check `can_sign` before building on it.

**A payment takes about half an hour for each proof, one after the other**, not seconds. Do not wrap it in a short timeout: `execute.wait()` budgets 90 minutes.

**`vote` is `approve` | `reject` | `abstain`** — a lowercase string, not a number, and not `accept`.

## Deadlines, header authorities and failure reasons

`execute.contractCall`, `execute.transfer`, `transaction.create`, `agent.call` and `agent.transfer` accept
`expiresAt` (a `Date` or RFC 3339 string, or `expiresIn('30m')`; 90 s to 7 days ahead — the gateway allows 60 s, the SDK keeps a margin) and `additionalAuthorities` (`acc://` key
books, at most 8). Both are validated before anything is sent.

- **`expiresAt`** — unsigned past the deadline, the intent ends `failed` with `reason_code: 'expired'`:
  nothing executes, no fee or gas.
- **`additionalAuthorities`** — key books written into the transaction header: each must approve this one payment too. For a payment from a kernel account a gateway whose proofs cannot carry them yet refuses it (422 `KERNEL_AUTHORITIES_ON_ACCOUNT`). To make every payment wait for a key book, add it to the payment account (`<adi>/kernel`).
  (`governance` `add_authority` with `account_url` the payment account.) A gateway whose operator has opted out of the field throws
  `CertenHeaderAuthorityNotExecutableError`.
- **`execute.wait()` throws `CertenIntentFailedError`** on a failed intent, with `reasonCode`
  (`'expired'`, `'expectation_unmet'`, `'target_reverted'`, …). `describeReasonCode()` renders it.
  `expectation_unmet` means the call ran but its `expectedEvents` are missing: it is not a success.

## Webhooks: verify that an event came from CERTEN

Every delivery is signed (`X-Certen-Signature: t=<unix>,v1=<HMAC-SHA256 of t + "." + body>`). Verify the **raw bytes** that arrived:

```ts
import { constructWebhookEventFromRequest, isWebhookEvent, CertenWebhookSignatureError } from '@certen.io/sdk';

export async function POST(request: Request) {            // Next.js / Hono / Workers / Bun / Deno
  try {
    const hook = await constructWebhookEventFromRequest(request, process.env.CERTEN_WEBHOOK_SECRET!);
    if (isWebhookEvent(hook, 'transaction.completed')) await settle(hook.payload.intent_id, hook.deliveryId);
    return new Response(null, { status: 204 });
  } catch (err) {
    if (err instanceof CertenWebhookSignatureError) return new Response(err.reason, { status: 400 });
    throw err;
  }
}
```

`constructWebhookEvent({ body, headers, secret })` is the same for Node and Express (`express.raw`, not `express.json`);
`verifyWebhookSignature` returns the verdict as data; `signWebhookPayload` signs the way the gateway does, to try a receiver
before the first real event; `webhooks.checkDelivery(id, secret)` answers "is my secret the right one?" from a delivery
the gateway recorded. All of it is pure and portable (it runs in the browser entry too). A missing or too-short secret
**throws** instead of verifying, because an HMAC under an empty key is computable. `X-Certen-Event` and
`X-Certen-Delivery` sit outside the signature; the guide says what that means for your handler.

When an event does not arrive, `webhooks.deliveries({ status: 'dlq' })` lists the deliveries that used every retry (`'pending'`, `'delivered'`,
`'failed'` and `'dlq'` are the four statuses; `last_error` says why), asked of the gateway rather than filtered from a page. An unknown status
is refused before the request, because the gateway answers it with an empty list that reads as "nothing has failed". `webhooks.list()` reports
each endpoint's verification as `verified_at`, not `verified` (only `register` and `verify` send that), so read it with `webhookEndpointVerified(endpoint)`.

## Kernel intents (version 1)

`buildKernelIntent` builds the `WriteData` a kernel account's principal or control data account receives (the index, one ABI payload
per leg, memo `CERTEN_KERNEL_V1`), reading each kernel's `epoch()` through an EVM reader you supply and refusing an undeployed kernel,
a forbidden header field or a window that is over. `reviewKernelIntent` applies the signing-tool rules (refuse or warn) and
`writeKernelIntent` signs through the governance write_data route after the review. No release list is published yet: the SDK ships
no verifier addresses and takes the list as an argument. A change of control voids the payments that have not run: `beforeVoids` is asked with them, and with `payments: null` when the gateway does not say
which there are (in the CLI that is `--accept-unlisted-voids`). Where CERTEN keeps the key nothing is signed without that answer (`CONTROL_VOIDS_UNSEEN`).

`openKernelAccounts` sets a kernel account up. It needs `controlKeys`, public keys that you name for a second key book: whoever can pay must not be
able to take the account. `separateKernelControl` gives an account set up earlier such a book. See [Kernel intents](https://github.com/certenIO/certen-sdk/blob/main/docs/guides/kernel-intents.md).

## Guides

- [Onboard an identity](https://docs.kompendium.co/onboard-an-identity.html)
- [Sign while holding your own key](https://docs.kompendium.co/external-signing.html)
- [Proof-gate a contract call](https://docs.kompendium.co/proof-gated-contract-call.html)
- [M-of-N panels](https://docs.kompendium.co/multisig-panel.html)
- [Verify a proof](https://docs.kompendium.co/verify-a-proof.html)
- [Receive webhooks](https://github.com/certenIO/certen-sdk/blob/main/docs/guides/receive-webhooks.md)
- [Kernel intents](https://github.com/certenIO/certen-sdk/blob/main/docs/guides/kernel-intents.md)

## License

MIT
