# CERTEN TypeScript SDK

> Proof-gated cross-chain execution on Accumulate. Package: `@certen.io/sdk` (v{{SDK_VERSION}}).

## Install
```
npm install @certen.io/sdk
```

## Canonical usage
Open a proof-gated intent, sign it, submit the signature — one call. Then wait, then take the proof.
```ts
import { CertenClient, eventTopic } from '@certen.io/sdk';

const certen = new CertenClient({ apiKey: process.env.CERTEN_API_KEY! });

const { intentId } = await certen.execute.contractCall({
  execution: 'kernel', identityId, adiUrl: 'acc://seller-bot.acme',   // from the identity's kernel account
  chain: 'base-sepolia', chainId: 84532,
  contractCall: {
    target, functionSignature: 'confirm(bytes32)', args: [orderId],
    expectedEvents: [{ contract: target, topic0: eventTopic('Confirmed(bytes32)') }],   // at least one, or 422 EFFECT_REQUIRED
  },
  publicKey,
  sign: (hashHex) => ed25519Sign(hashHex),   // YOU hold the key
});

await certen.execute.wait(intentId);                               // minutes (budget: 90 min)
const evidence = await certen.transaction.evidence(intentId);      // the files that your counterparty checks
```

A native transfer from an identity's kernel account (the ADI is derived from the identity), and the receipt it ends in:
```ts
import { buildReceipt } from '@certen.io/sdk/verify';

const sent = await certen.execute.send({
  execution: 'kernel', identityId, chain: 'base-sepolia', toAddress, amount: '0.0001', asset: 'ETH',   // whole units; the chain's native token only
  publicKey, sign: (hashHex) => ed25519Sign(hashHex),
});
await certen.execute.wait(sent.intentId);
const receipt = await buildReceipt(certen, sent.intentId, { rpc: nodeYouTrust, signedTransaction: sent.accumTxHash });  // verifies the evidence here, of the transaction you signed; reads the recipient from YOUR node
// receipt.verdict: 'verified' | 'partial' | 'failed' | 'pending' | 'unproven'. receipt.gaps names what is not established.
```

## Receiving webhooks
Events are pushed to a URL you register; every delivery is signed. Verify the RAW request bytes (not a parsed-and-reserialized body), then act on `payload`.
```ts
import { constructWebhookEventFromRequest, isWebhookEvent, CertenWebhookSignatureError } from '@certen.io/sdk';

const hook = await constructWebhookEventFromRequest(request, process.env.CERTEN_WEBHOOK_SECRET!);   // throws CertenWebhookSignatureError (.reason) -> answer 400
if (isWebhookEvent(hook, 'transaction.completed')) await settle(hook.payload.intent_id, hook.deliveryId);
```
- Header `X-Certen-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`; the body is the payload's canonical JSON, with no `{event,data}` envelope. `±300s` replay window.
- `X-Certen-Event` and `X-Certen-Delivery` are NOT signed. Route on the event, act on `payload`. `deliveryId` is stable across retries and `redeliver` -- dedupe on it.
- `verifyWebhookSignature({ body | payload, signature | headers, secret })` returns `{ ok, reason, hint }` as data. `secret` may be an array while rotating. A missing or short secret THROWS (`WEBHOOK_SECRET_INVALID`): never read it as `''`.
- `signWebhookPayload(secret, payload, { event, deliveryId })` makes a valid delivery to test a receiver. `webhooks.checkDelivery(id, secret)` says whether a secret signed a recorded delivery. `webhooks.rotateSecret(id, { secret })` rotates to a value you chose, so a receiver accepting both has no failed deliveries.
- CLI: `certen webhooks sign | check-signature | check-delivery <id>` (the secret comes from `$CERTEN_WEBHOOK_SECRET` or `--secret-file`, never a flag). The MCP server has no webhook-secret tool by design: it never accepts key material.

## Rules
- **Your key never reaches this SDK.** You pass a `sign` function; it gets bytes and returns a signature.
  Sign the RAW BYTES of the hex string — do not hash it again, and do not sign the ASCII of the hex.
- **Every POST carries an Idempotency-Key.** The SDK adds one for you. A network error is otherwise
  indistinguishable from success, and a blind retry opens a SECOND intent — on a transfer, that is paying
  twice. Do not disable `autoIdempotencyKey` on anything carrying value.
- **`execution: 'kernel'` on every payment and call.** The hosted gateway takes only those; without it 422 `LEGACY_INTAKE_CLOSED`. CERTEN's validators, and the abstract accounts they paid from, were
  stopped on 2026-12-26. The identity needs a kernel account on the chain (`openKernelAccounts`, `certen setup`, `certen kernel create`), and with it two control keys that cannot pay.
- **A payment takes about half an hour for each proof, one after the other.** `execute.wait()` budgets 90 minutes by default. Do not wrap it in a short
  timeout; it will fire on a healthy intent. A wait that runs out is not a failed intent: check it again, never open a second.
- **Identity creation is asynchronous.** `identity.create` returns `202` and provisioning continues. Poll
  `identity.get` until the status is terminal and `can_sign` is true before you try to sign with it.
- **`vote` is `approve` | `reject` | `abstain`** — lowercase string, not a number, not `accept`. It is folded
  into the signature preimage, so it is fixed when signing data is created: you cannot request signing data
  and pick the vote afterwards.
- **Amounts are STRINGS.** A leg's `amount` is in whole units, `contractCall.value` in base units (wei). A JSON number loses precision past 2^53.
- **A new kernel account holds nothing.** It must hold what it is to send; **CERTEN pays the gas**. Send it the chain's coin only after it is deployed. `certen send` and `client.readiness()` check it
  (`KERNEL_ACCOUNT_UNDERFUNDED`).
- **Chains: three live testnets, plus Telcoin Adiri on request.** `ethereum-sepolia` (11155111),
  `base-sepolia` (84532) and `arbitrum-sepolia` (421614) are on by default; their gas is ETH.
  `telcoin-adiri` (2017) is **Telcoin's Adiri testnet**, whose gas is **TEL** (18 decimals); it is
  off unless your configuration enables it (`CERTEN_ENABLED_CHAINS` for the CLI, `chains.enabled([...])`
  in the SDK) AND the gateway serves it. Other chains `GET /v1/chains` lists are not supported. The
  SDK's `CHAIN_CATALOGUE` holds each chain's id, gas token, decimals, block time and faucet;
  `client.chains.enabled()` is what to offer — the configured chains the gateway serves right now.
- **`contract_addresses` is an OBJECT, not a list**, and you almost never set it. It names the CERTEN
  deployment (`anchor`, `abstractAccount`, …), not your call target; the gateway supplies the right
  defaults. Passing an array is rejected with `/contract_addresses must be object`.
- **Errors are typed:** catch `CertenError` and branch on `.code`. **Retry ONLY when `.isRetryable`
  is true** — the gateway's word for each code, not the HTTP status. Once a signature or a write may have left
  (`outcomeUnknown`: any 5xx but those marked `nothing_done` in `GET /v1/errors`, a 408, a lost answer, or a later read of the same call that failed) nothing is retryable, whatever its code: a second one could pay twice. `.guidance`
  says what to do and `.sent` names the id: ask for the status first; after `WRITE_NOT_SEEN` sign the SAME request again by its id, never create a new one; after `PREPARED_REQUEST_GONE` read the first transaction by its hash, and make a new request only when it was never signed, or is not on Accumulate and its window has passed. The SDK already repeats, with backoff, what can be repeated without harm, so a second retry loop around it is wrong. Every other code is a condition that will
  not change on its own. Full table: the **Error catalog** in `llms-full.txt`.
- **A receipt's `verdict` is the weakest honest reading, and PARTIAL is not verified.** `verified` needs the proof to verify HERE (never a flag in a bundle) and the value to have arrived;
  the block in which the payment ran mostly stays unconfirmed until a node you trust (`rpc`) has it, and the recipient's balance is only ever read from that
  node (the gateway cannot read another address). `execute.send()` signs the chain's native token only and refuses a recipient whose EIP-55 checksum fails.
- **A kernel payment has no `proof_id`:** its evidence is `transaction.evidence(intentId)`. `execute.proof()` is for payments of before 2026-12-26, and falls back to the Accumulate merkle receipt when an intent has no cross-chain
  `proof_id`, as for governance and authorization transactions.

## Diagnosing a setup
`client.doctor()` returns an ordered list of checks and never throws for a failed one. Run it before
concluding that something is broken in your own code — most of what it catches is invisible until it
surfaces somewhere unrelated:
```ts
const report = await certen.doctor();
if (!report.ok) console.error(report.checks.filter(c => c.status === 'fail'));
```
It catches, in order: gateway unreachable · credential rejected (401) or merely unscoped (403) · no active
identity · an abstract account (before 2026-12-26) with no gas ·
a balance entirely committed to pending intents · an expired trial.

`client.readiness({ identityId, chain, keyHash?, amount? })` asks the narrower question asked just before sending: is *this* identity, on *this*
chain, able to act? It returns ordered checks (`gateway`, `credential`, `identity`, `chain`, `key page`, `accumulate credits`, `gateway balance`,
`gas`), each `ok` | `warn` | `fail` | `unknown` | `skipped`, with a stable `code` and a `fix`, plus `ready`, `state` and `first_blocker`. It never throws for
a failed check and is **never `ready` over an `unknown`**. The key page is read from an Accumulate node as well as from the gateway, and when the two
disagree that is a blocker (`KEY_PAGE_DISAGREES`). The `gas` check compares the kernel account's balance with the amount
(CERTEN pays the gas); for an abstract account, with the amount plus an *estimate* of the gas.
```ts
const r = await certen.readiness({ identityId: identity.id, chain: 'base-sepolia', keyHash, amount: '0.001' });
if (!r.ready) console.error(r.state, r.first_blocker);   // 'blocked' or 'unconfirmed'
```

## CLI (no code required)
The golden path is three commands. Everything else is a piece of it, or a different job.
```bash
npm install -g @certen.io/cli
certen keys generate --name control-1    # once: two control keys, which cannot pay; keep control-2 somewhere else. They are encrypted: with nobody at a terminal, `setup` and `kernel create` need CERTEN_KEY_PASSPHRASE
certen keys generate --name control-2
certen setup --control-sign-with control-1 --control-key control-2   # signing key, account, identity, kernel account, checks; resumable; exit 0 only when ready
certen send 0.0001 ETH --to 0x…   # a native transfer: checks, confirms, signs, waits, verifies the proof here, writes a receipt
certen receipt [<intent-id>]    # the receipt again: ids, whether the proof holds, whether the value arrived; re-verified here
certen status                   # is this identity, on this chain, with this key ready? exit 0 only when it is
certen watch <intent-id>        # wait for an intent to finish (Ctrl-C stops the wait, not the intent), then show its receipt
certen balance <address>        # the native balance of ANY EVM address on --chain, read through the gateway's node (a failed read is an error, never a 0)
certen send 0.0001 ETH --to 0x… --dry-run   # the gateway's ESTIMATE for that send, and every check: creates, charges and signs nothing; lists what it did not check (`certen quote <amount> <asset> --to 0x…` prints that estimate alone)
certen identity readiness       # the gateway's facts about the identity from one read, section by section; facts only, no "ready" verdict
certen call --to 0x… --fn 'confirm(bytes32)' --arg 0x… --expect-event 'Confirmed(bytes32)' --wait     # a proof-gated contract call (identity, chain and key from context)
certen proof verify <intent-id> --rpc <node>   # the evidence of a payment, checked here; `certen proof share <intent-id>` makes a link for the other side
certen doctor                   # names the one thing blocking you
certen login                    # device authorization — no key is ever copied by hand (setup --existing-account does this)
certen init                     # signing key, identity, funding; idempotent (setup is the strict form: exit 0 only when ready)
```
`certen --help` leads with those five (`setup`, `send`, `call`, `status`, `receipt`) and puts plumbing (`tx`, `admin`, `webhooks`, `orgs`, …) under "Advanced"; nothing is hidden.
- **Say it once.** `certen use identity|key|chain <value>` chooses them, `certen context` shows what the next command will use and why,
  and `--profile <name>` switches between setups (each with its own gateway and API key). After that `--identity`, `--chain` and
  `--sign-with` (on `call` and `identity create`) can be left out. Whatever is taken from context is echoed on stderr, and a chain that is not a known
  testnet is never taken from a default by a command that moves value. `--identity` takes a UUID, an `acc://` ADI URL or a name.
- **`send`, then `receipt`.** `certen send <amount> <asset> --to <address>` moves the chain's **native** token (whole units, never wei; any other asset is refused by name, because what a
  token transfer moves cannot be checked before signing). It checks readiness before it asks for a passphrase, refuses a recipient whose EIP-55 checksum fails, shows a confirmation card with what
  the signature authorises (rebuilt from the gateway's bytes and matched to the request), signs, waits for the proof and the payment, verifies the evidence locally, and writes
  `~/.certen/receipts/<intent>.json`. **Every command that signs shows that card; the question is asked only at a terminal.** `--yes` says yes in advance (required for `send` when no one is at a terminal) and
  never skips the check of what is signed. The receipt's `verdict` is `verified` · `partial` · `failed` · `pending` · `unproven`, with every unestablished thing named in `gaps`; **`send`, `receipt` and `watch`
  exit `0` only for `verified`**, `4` for partial or pending, `5` for no evidence, `130` for Ctrl-C. PARTIAL and NO EVIDENCE are never verified, and mostly a node you trust
  (`--rpc <url>` or `CERTEN_RPC_URL`) is needed for `verified`. Shape and codes: `docs/CLI-CONTRACT.md` section 10.
- **Two commands spend the PLATFORM's money, not yours, and need a person's say-so:** `certen credits topup --credits <n>` (credits for a key page; a count of credits, 1 credit = $0.01, never ACME) and
  `certen gas --drip` (testnet coin for the account that pays, a kernel account too: that one needs none for gas, only what it is to send). Both are off unless the operator enables them (`CREDIT_TOPUP_DISABLED`, `DRIP_DISABLED`). With nobody at a terminal they exit `2` unless `--yes` is
  passed (`--json` is not consent), so do not pass it unasked. They print the Idempotency-Key they used: **repeat with the same `--idempotency-key`, never a new one** (a new key is a second draw), and treat
  `CREDIT_TOPUP_UNCONFIRMED` / `DRIP_UNCONFIRMED` (exit `1`) as "may have been applied": read first (`certen identity readiness`, `certen gas --wait`). `send`, `receipt`, `watch` and `tx status` also show `destination`, the destination transaction **as recorded by the validators; not verified**: not proof. `docs/CLI-CONTRACT.md` section 16.
- `--timeout` takes units: `90s`, `6m`, `1h` (a bare number is minutes).
- **`--json` emits exactly one envelope object on stdout**, nothing else. Human output goes to stderr.
  Success is `{"ok":true,"data":{...}}`; failure is `{"ok":false,"error":{"code","message","retryable","next"}}`.
- **Every failure carries `error.next`: the ONE command to run next** (a single `certen ...` line; `<angle>` tokens are values you choose). Examples: no API key → `certen setup`; the identity
  cannot sign → `certen status`; a wait ran out → `certen watch <intent-id>`; a wrong flag → `certen <command> --help`; a code the gateway publishes →
  `certen errors <CODE>`. In table mode it is the last stderr line, `  next: <command>`. It is built by the CLI and never from gateway text, and it is a hint to run, not a promise it fixes the cause:
  branch on `error.code`, and still ask before running one that creates, spends or signs.
- **Exit codes:** `0` ok · `1` operation failed · `2` usage error · `3` gateway unreachable. Branch on these
  without parsing text. (`4` and `5` are the verdicts of `proof verify`, `send`, `receipt` and `watch`: partial or pending, and no evidence; `130` is Ctrl-C while waiting.)
- A failure that still produced a result carries it under `error.details` — `certen --json doctor` returns
  every check that way, so signalling the failure never costs you the diagnosis.
- Failures carry the same codes and `retryable` flag as the SDK, so the retry decision is identical either way.
- `certen --help --json` returns the whole command tree (commands, flags, types) in one call.

## MCP (an AI agent, no code)
`@certen.io/mcp` (`certen-mcp`) is a Model Context Protocol server over the same gateway. It is read-only unless started with `CERTEN_MCP_ALLOW_WRITES=1`, **holds no signing key and cannot sign**, and
every tool that changes something needs `confirm: true`. Two read tools answer the two questions around every action:
- `certen_readiness { identityId, chain, keyHash?, amount? }` — can THIS identity, on THIS chain, act right now? The checks `client.readiness()` makes, in one call. Gate on `state`: `ready`, `blocked`
  (read `first_blocker`) or `unconfirmed`, which is **not** ready (an `unknown` is never read as `ok`). `keyHash` is the SHA-256 of the signing key's *public* key; with it the key page is read from Accumulate
  as well as from the gateway. Fixes are in words (`fix.text`), never a CLI command.
- `certen_receipt { intentId, header?, transfer?, call? }` — what happened to this intent: the ids to keep, the proof verified here layer by layer, and what of the effect is established. It is the document
  `certen receipt --json` returns. `verdict` is `verified` · `partial` · `failed` · `pending` · `unproven`; **PARTIAL and NO EVIDENCE are never verified**, and `gaps` says what is missing. The server **never calls a
  node you name**: close the proof's execution layer by passing the block `header` you fetched from your own node (`{ receiptsRoot, hash?, number? }`; one with no `receiptsRoot` compares nothing and is refused), and
  read the recipient's balance yourself (a described `transfer` is `unchecked`, so the receipt is not `verified`, until you have) **unless the operator configured a node for the chain**
  (`CERTEN_RPC_URL_<CHAIN>`; `certen_chains_enabled` reports `receiptNode`), in which case the server reads the recipient and compares the proof's block header itself and a transfer can be `confirmed`. It keeps no state and writes nothing.
The Accumulate endpoint for the key page read is the gateway's own advertisement, or the operator's `CERTEN_ACCUMULATE_RPC`; neither tool has an `rpc` argument. **No tool lets a caller choose a host the server connects to:**
a proof share link given to `certen_proof_verify` is opened only on the server's own gateway or an origin its operator listed in `CERTEN_SHARE_ORIGINS`. Read `certen://docs/llms.txt` first.

A kernel account is set up by the holder of its keys, not by this server. `certen_kernel_setup_plan { identity, keyPage, controlKeys, controlThreshold? }` shows beforehand what will be signed and by which key page,
and refuses by name what no kernel account may have: control keys nobody named, too few of them, or a key or key book that can also pay. Public keys only.
Pay and call from one with `certen_transaction_open { ..., execution: "kernel" }`. `certen_kernel_control_open` changes WHO CONTROLS it: the first call returns the change in plain words; show it to the person,
and only after their yes call again with `acceptedText`. Never say yes for them, and never make up a `release` list.
`certen_kernel_next { chain, kernel, control, release, anchor? }` leads a kernel account to the next pair of adapters, which takes two such changes: it says `clear` (the account is full, so a change that makes room comes first), `add`, `remove`, `not_yet` (with what it waits for) or `done`. A verifier of statement version 4 proves nothing from KourouPatch1 of Accumulate on, so coming from one the first change must have all its signatures, and be written on Accumulate, two blocks or more before it. Written in time it can still run afterwards, until its window ends: `not_yet` with `execution`, `block` and `rules_from`, and then never give the account up (`KERNEL_UPDATE_PASSED`: no such change waits, nobody can change the account any more, and with one node that is not certain; `KERNEL_VERIFIERS_UNKNOWN`: it has a verifier that the release list does not name, so nobody can say). `new_pair: contested` means that another change of the account can run first (`rivals`; `locked`: nobody could then pay from the account or change it): say that to the person at once; one of version 5 proves nothing before KourouPatch2. `special_proof` in what it waits for: the account can be saved, by a proof that gives no results or at the next level, so never give it up. `not_yours` are entries that no page of the account has accepted, which nobody has to sign; `differing` are accepted changes that are not this one. It gives
`intent` and `context` for `certen_kernel_control_open`. Ask it again after each change, and whenever somebody stopped halfway. The operator sets the chain's node (`CERTEN_RPC_URL_<CHAIN>`).

Three more read tools look before you act, and two write tools spend the **platform's** funds (CERTEN's sponsor account, never the organization's balance):
- `certen_chain_balance { chain, address }` — the native balance of ANY EVM address on a chain the server enables. `balance` is a decimal string and `"0"` is a real read; a balance that could not be read is the
  error `BALANCE_UNREADABLE`, never a zero.
- `certen_identity_readiness { identity_id, chain? }` — the gateway's one-read FACTS about an identity (key on its key page, credits, optionally one chain's account and balance, the organization's spendable balance). It
  reports facts and never "ready"; an `unreadable` section is unknown. `certen_readiness` is the one that judges.
- `certen_intent_quote { execution: "kernel", identity_id, intent, proof_class? }` — an ESTIMATE of an intent's price and admission, with nothing created or charged; `estimate` is always true and `not_checked` says what was not looked at. It is not `certen_quote`,
  the price-book quote that returns a binding `quote_id`.
- `certen_credits_topup { identity_id, credits, idempotency_key?, confirm }` (write tier) — credits for an identity's key page. 1 credit = $0.01 and `credits` is a count of credits, never ACME. `submitted` is not confirmed;
  `unconfirmed` means the credits MAY have been applied: read them back with `certen_identity_readiness` and do not top up again with a new key.
- `certen_gas_drip { identity_id, chain, idempotency_key?, confirm }` (write tier) — a small fixed amount of native token to the identity's own account on a TESTNET. No destination and no amount to choose.
  `sent`, `skipped` (nothing sent) and `unconfirmed` (it may have been sent: read `certen_chain_balance`) are all answers.
Both spending tools are off on most deployments (`CREDIT_TOPUP_DISABLED`, `DRIP_DISABLED`: the operator has not switched them on, so retrying cannot help), always carry an Idempotency-Key, and **return the key they used**
(`idempotency_key`, also on a failure): a repeat with the same key is never a second draw, a new key is. A transaction's `destination` (hash, chain, `settlement`) is **as the validators recorded it, not verified by the gateway and
not proof**; `destination_note` says so beside it.

## Resources
- Full API digest: `llms-full.txt`
- Repository guide (build/test/lint, for working ON this SDK): `AGENTS.md`
- Task-shaped guides: `docs/guides/`
- Live API reference (authoritative): <https://gateway.kompendium.co/reference>
