# Changelog — @certen.io/mcp

## Unreleased

- **The text that a person says yes to in `certen_kernel_control_open` has two more warnings of the review** ("Mind: ..."): that the change takes a verifier away which the release list does not name (`verifiers_unknown`), and that the account has no whole pair for the next rules of
  Accumulate after it (`update_coming`). They stood in `findings` alone, which the agent reads and the person does not.

## 0.18.0 — a change that was written before Accumulate's update still counts (unreleased; tag mcp-v0.18.0 publishes it)

Requires `@certen.io/sdk` `^0.23.0` and `@certen.io/proof-verify` `^0.9.0`.

- **`certen_kernel_next` does not call an account of version 4 lost while a change that saves it can still run.** `waits` has `block`, `rules_from`, `provable` and `short` (new), `new_pair` says whether
  the account has the new pair or is shown to get it, and `rivals` which other changes can run first (both new and always there). `change` can be `clear`: the change that makes room is under way; and `state` is `clear` when it can be made now, which the output schema did not allow. The `intent` that it gives has a window of just under seven days
  in place of 24 hours.

## 0.17.0 — an argument that a tool does not have is refused (unreleased; tag mcp-v0.17.0 publishes it)

Requires `@certen.io/sdk` `^0.22.0` and `@certen.io/proof-verify` `^0.9.0`.

- **`certen_kernel_accounts`** lists the kernel accounts that the organization pays for, and **`certen_kernel_account_stop`** (a write tool) ends the paying for one of them. It takes the account's address (`kernel`) and `chain_id` beside the `id` and refuses when they do not belong together (`KERNEL_REGISTRATION_DIFFERS`) or the id is not in the list (`KERNEL_REGISTRATION_NOT_LISTED`); without `confirm` it shows the account.
- `certen_kernel_account_stop` says why the list of accounts was refused: it answered every 403, that of a suspended organization too, with "lacks the scope billing:read".
- `V1` counts as a verifier for which nobody signs, also when the release list is silent about it.
- **Every tool refuses an argument that its schema does not have** (`UNKNOWN_ARGUMENT`), and one of another type (`INVALID_ARGUMENT`), before anything is sent. `additional_authorities` or `expiresAt: 1800000000` on `certen_transaction_open` was
  dropped, and the payment opened without its approver or its deadline. There, `null` for `subject`, `additionalAuthorities`, `expiresAt` or `idempotencyKey`, or for a limit inside `intent`, means that it is not given, for clients that fill every field.
- `certen_kernel_next` waits (`unseen`) when more entries wait on an account than are looked at; `acceptUnseen` goes on, when the person said so. `certen_sign_create` refuses a yes to a change of verifiers that nothing left can prove at the level of Accumulate now (with `releaseList` and `context`).
- `certen_kernel_control_open` and `certen_sign_create` refuse a change of verifiers that leaves the account with nothing for Accumulate's next update (`update_coming`), or that may do so (`update_coming_unknown`, without `currentVerifiers`).
- `certen_kernel_control_open` drops `movingTo` from the `context` that an agent gives. That Accumulate is about to move an account is a person's word; with it the pair of another partition would pass, and the text to say yes to did not name it.

## 0.16.0 — payments under a Grant (unreleased; tag mcp-v0.16.0 publishes it)

Requires `@certen.io/sdk` `^0.21.0` and `@certen.io/proof-verify` `^0.8.2`.

### Added
- `certen_transaction_open` takes `subject`: with `grantRef`, `mandateRef` and `policyHash` in the intent, a payment from a kernel account says under which Grant and for whom it is made, and that is signed with it.
- `certen_kernel_next` says when nobody signs any more for the verifiers that an account has (`KERNEL_NOBODY_SIGNS`), and `unsigned` names such verifiers beside others. For that the release list has to have `nobodySigns`.

## 0.15.1 — the text of a tool's result cannot steer a screen (unreleased; tag mcp-v0.15.1 publishes it)

Requires `@certen.io/sdk` `^0.20.0`.

### Security
- The text of a tool's result shows control characters and direction marks as `\uXXXX`. JSON left those above U+007F raw, so a file or a gateway could steer the screen of a client that shows the text. The value is the same when it is parsed.

## 0.15.0 — the partition of a kernel account's verifiers (unreleased; tag mcp-v0.15.0 publishes it)

Requires `@certen.io/sdk` `^0.20.0`.

### Security
- `certen_kernel_control_open` and `certen_sign_create` read from Accumulate which partition a kernel account is on, for an added and for a removed verifier, and refuse a light-client verifier for another one, half a pair of adapters, and a new pair
  that is added while the old one is removed. The release list names the `partition` of such a verifier. `certen_sign_create` takes `context`: the verifiers the account has now.

### Added
- `certen_kernel_next`: which of the two changes to the next pair of adapters comes now, or what has to end first, with `intent` and `context` for `certen_kernel_control_open`. It reads the operator's node of the chain (`CERTEN_RPC_URL_<CHAIN>`).
  It names entries of strangers (`not_yours`), what else the account trusts (`others`) accepted changes that are not this one (`differing`) and the level of Accumulate (`update_level`, with `update`, `update_unknown` and `special_proof` as reasons to wait). `CERTEN_ACCUMULATE_RPC_SECOND` names a second Accumulate node.
- `certen_kernel_control_open` reads both partitions of a change of verifiers again, always; with the operator's node of the chain the kernel itself says its accounts, verifiers and epoch.
  **New for those who use it already, where the operator has a node of the chain (`CERTEN_RPC_URL_<CHAIN>`):** that node must answer, or the change is not opened; and a payment account that is not called `kernel` must be named in
  the context (`paymentAccount`), or the change is refused with `KERNEL_ACCOUNT_DIFFERS`.
- A kernel account whose two data accounts are on two partitions of Accumulate gets no light-client verifier: `kernel_two_partitions`.
- `certen_transaction_open` says how a contract call names its `expectedEvents`, and refuses one from a kernel account that names none before anything is sent.
- `certen_intent_quote` takes `identity_id`: `kernel_rules` says whether that identity's kernel accounts could run the payment now.
- `certen_gas_drip` takes `kernel_account`: the drip goes to a kernel account of the identity.

### Fixed
- `certen_transaction_open` and `certen_intent_quote` said that amounts are in base units, for `legs` too, where `amount` is in **whole units**: a model that followed it could ask for 10^18 times too much. The texts now say which
  is which. Both refuse, before anything is opened, a leg whose amount can only be wei (`INVALID_AMOUNT`): 10^13 or more of a native coin, or beside a contract call the digits of its `value`. The amount of a token is not judged.
  An amount with a fraction of zeros (`"1000000000000000000.0"`) is judged like the number without it.
- `certen_transaction_open` refuses the shape {fromChain,toChain,...} with `execution` `kernel` itself, before any request (`KERNEL_INTENT_INVALID`); the gateway reads its amount in base units.
- `execution` of both tools no longer reads as if it could be left out: the hosted gateway refuses a payment without `kernel`.
- `certen_execute_wait` says how long a payment from a kernel account takes.

## 0.14.0 — `certen_kernel_setup_plan` (unreleased; tag mcp-v0.14.0 publishes it)

Requires `@certen.io/sdk` `^0.19.0` and `@certen.io/proof-verify` `^0.7.0`.

### Security
- `certen_receipt` never says `verified` of a kernel payment that nothing ties to the caller's order: it takes `transactionHash` (the hash that was signed) and `transfer.from`, names the gap
  `PAYMENT_NOT_TIED` without them, and is `failed` for another payment. `proof.tied_by` says what holds.

### Changed
- Where CERTEN keeps the key, a change of control is signed only with `controlVoidsSeen`: `certen_kernel_control_open` answers first with `voids_to_confirm`, and `certen_sign_create` with
  `CONTROL_VOIDS_UNSEEN`; both have `voids` and `voided_payments` to show to the person. The server never fills the list in.
- `certen_execute_wait` has `effects_open`: the legs that ran without what was declared of them, with `reason` where a storage slot will never be read.
- `certen_kernel_control_open` names what to sign, `signing.hashes.toSign`, and has `voids` where CERTEN signed too.
- The receipt of a payment from a kernel account is built from its evidence, checked here leg by leg: `proof.legs` of `certen_receipt` has the verdict, the outcome, the target transaction and the
  finality level of each. Evidence that is not there yet is `pending`; before, every such receipt said that there was no evidence.
  The operator's nodes of all its chains are used. `destination_note` names CERTEN's outcome service where the validators recorded nothing.
- `certen_sign_create` takes `releaseList`: without it `signing_check` refuses an approve of a change of who controls a kernel account.
- Once a write of a tool call may have left, its error is never `retryable`, whichever request failed: it has `sent` (the ids), `guidance` (ask for the status first) and a note not to call the tool again. `retryable` follows the gateway's word for each code.
- `certen_sign_create` and `certen_agent_cancel_by_reject_vote` say in `signing` what a waiting payment or control change of a kernel account would do, read from the transaction's
  own bytes; before, `signing_check` refused each of them.

### Added
- `certen_kernel_control_open` answers with `voids`: the payments and approved digests that the change takes away.
- `certen_payment_evidence_verify` takes `expectedState`: storage slots with the values that you expect, answered in `legs[].expected_state`.
- `certen_execute_wait` ends when the gateway has closed a payment from a kernel account at `executed`; `outcome.partial` says that only a part ran, `evidence_note` whether its evidence is there yet.
- **`certen_kernel_control_open`** (write tier) opens a change of who controls a kernel account, in two calls: the first sends nothing and answers with the change in plain
  words for a person; the second needs the hash of that text. The release list is an argument without a default. The server signs nothing.
- `certen_readiness` takes `execution: "kernel"`, to judge for the kernel account of an identity that has both kinds.
- **`certen_kernel_setup_plan`** (read tier) shows what setting up a kernel account will have signed, in order and by which key page, and refuses by name
  what no kernel account may have: control keys nobody named, too few of them, or a key or key book that can also pay. Public keys only. `accounts` says who holds each account
  afterwards and `node` which Accumulate node said so: the public one, or `CERTEN_ACCUMULATE_RPC`; never one that the gateway names.
  A step has `pending` when it waits on Accumulate already, and `waits_for` when another key book has to sign it. `sponsor_keys_from` says who named the sponsor's keys.
- **`certen_payment_evidence_verify`** (read tier) checks the evidence of a payment from a kernel account here, leg by leg, by intent id, transaction hash or share link.
  `verified` needs every leg of the payment's own transaction (`leg_count`); `notes` names those that are missing.
  `legs[].finality_level` is how final the evidence proves the blocks of an EVM leg, found by this server.
  `legs[].approvers` names who approved a verified leg: the page of each authority, its keys and delegates; null when the evidence does not show it.
  `resultsAccount` names CERTEN's results account on Accumulate: `legs[].standing` says whether the outcome was corrected later, and evidence of a corrected one is `failed` (`outcome_corrected`);
  an account that does not answer leaves the leg `not_established`. `legs[].gateway_correction` is what the gateway says of a correction.
  `certen_proof_verify` names it when it is given a link to such evidence. With `file` it checks one downloaded evidence file offline, for the transaction in `target`.

## 0.13.0 — requires `@certen.io/sdk` `^0.18.0` and `@certen.io/proof-verify` `^0.6.0` (unreleased; tag mcp-v0.13.0 publishes it)

No tool changes. With these releases, `certen_proof_verify`'s `midnightExecution.verdict` verifies a shielded Midnight transfer (a version 2
account's `executeShielded`), stating its recipient kind and encryption key.

## 0.12.0 — `certen_proof_verify` reports a Midnight leg's execution proof; `certen_chains_enabled` names the Midnight networks (unreleased; tag mcp-v0.12.0 publishes it)

Needs `@certen.io/sdk` `^0.17.0` and `@certen.io/proof-verify` `^0.5.0`.

### Added
- **`certen_proof_verify` returns `midnightExecution`** (null for any other chain). Its `verdict` is a Midnight leg's execution proof
  (component 5), checked here from the bundle. Its `chainCheck` is always null, because this server reads no Midnight indexer or node: a server
  that fetches whatever address it is given can be made to probe its own network. The outcome layer therefore stays NOT CHECKED, and the
  description says how to close it. The output schema declares the field, closed.

### Fixed
- `certen_chains_enabled`'s description said Telcoin Adiri was the only chain off by default. Since the SDK's catalogue named them (PR #76), the four
  Midnight networks are opt-in too, and `optIn` lists each one with how to enable it. The description now names them, and the test expects every
  opt-in chain. It had failed since the catalogue change.

## 0.11.1 — requires `@certen.io/proof-verify` `^0.4.4` (unreleased; tag mcp-v0.11.1 publishes it)

Needs `@certen.io/sdk` `^0.16.1` and `@certen.io/proof-verify` `^0.4.4`. No tool changes. Under `^0.4.3` an install could resolve proof-verify
0.4.3, which accepted a changed outcome evidence `anchor.bundleId` (finding EWA-F70); 0.4.4 refuses it.

## 0.11.0 — `certen_agent_cancel_by_reject_vote` names the agent and returns the seat's record (released as mcp-v0.11.0)

Needs `@certen.io/sdk` `^0.16.0` and `@certen.io/proof-verify` `^0.4.3` (the same release).

Finding AGT-F135: a cancel by reject vote is held by a named seat with a reason and recorded in the seat's decision log. 0.10.0 took the
seat and the reason and only echoed them back.

### Changed
- **`certen_agent_cancel_by_reject_vote` requires `subject`**, the agent ADI whose pending transaction is rejected (the seat record's
  subject). A call without it, or with a subject that is not an agent ADI (`acc://<name>.acme`), is refused before any request. The signing
  page (`signerUrl`) must now be a key page URL, as the SDK requires.
- **It returns `seatRecord`, `recordedAtSeat: false` and `seatRecordStatement`**: the SDK's seat record, built by the SDK's own
  `openRejectVote` (the first half of `cancelByRejectVote`: one implementation; the SDK half then signs with a key it holds, this server holds
  none and returns the checked signing data). `seatRecord` is the form the named person submits at the seat (`POST /agents/interventions`)
  so the act is recorded in the seat's decision log; this server holds no person session and records nothing there. Its output schema
  declares the three members.

## 0.10.0 — cancel an agent's pending intent by reject vote (2026-11-21)

Needs `@certen.io/sdk` `^0.15.0` and `@certen.io/proof-verify` `^0.4.1` (the same release).

### Added
- **`certen_agent_cancel_by_reject_vote`** — a required authority cancels a pending agent intent by casting a reject vote (sign what you see; nothing signs without an explicit key). Counted in the MCP interop checks.

## 0.9.1 — requires the verifier that reads the initiating-signature member (2026-11-13)

No change to the MCP server's own code. The floors are raised: `@certen.io/proof-verify` `^0.3.1` and `@certen.io/sdk` `^0.14.1`, so `certen_proof_verify` and `certen_receipt` verify a transaction initiated by a separate, non-voting initiator (rules v16 evidence 2.1) instead of reporting its initiator role as declared. Needs the `@certen.io/sdk` of the same release.

## 0.9.0 — evidence 2.1 verification, and tool descriptions that match the proof cycle (2026-11-06)

Needs the `@certen.io/sdk` of the same release.

### Fixed
- **`certen_proof_verify` and `certen_receipt` verify the proofs the gateway serves today** (evidence 2.1), through the SDK's `verifyEvidence`.
- **`certen_execute_wait` no longer says it takes 60-110 seconds.** It says minutes (a median of about 26 on the hosted gateway), that its 360 s default budget is shorter than a typical cycle so `WAIT_TIMEOUT` is to be expected and is not a failure, and to call again. The same correction is made in the `proofClass` description, the server instructions and the README.

## 0.8.0 — `certen_webhook_deliveries` takes a `status`, and `certen_webhook_endpoints` names the field it returns (2026-11-01)

Additive: one optional parameter. No tool is removed or renamed, no parameter becomes required, and the server still holds no key. Needs `@certen.io/sdk` 0.13.0, which carries `webhooks.deliveries({ status })`; the range is raised with it.

- **`certen_webhook_deliveries` accepts `status`** (`pending`, `delivered`, `failed`, `dlq`), asked of the gateway, so an agent debugging a missing event can ask for the dead-letter queue (`dlq`) or the deliveries that were never attempted (`failed`) instead of paging through everything. An unknown value is refused before the request: the gateway answers it with an empty list, which an agent would read as "nothing has failed". The description now says `last_error` is the reason.
- **`certen_webhook_endpoints` named a field the list does not return.** Its description told an agent to read `verified`; the list route sends `verified_at` (null = never verified, or the URL changed since), which the description now names, together with `consecutive_failures` and `last_success_at`, which say why the gateway switched an endpoint off.

## 0.7.1 — depends on @certen.io/proof-verify 0.2.0 (2026-10-26)

No code change; the dependency range moves from ^0.1.0 to ^0.2.0.

## 0.7.0 — the gateway asks over MCP: any-address balance, identity facts, an intent estimate, sponsor-paid credits and gas, and the destination transaction (CLI UX, Phase G; 2026-10-17)

Additive: five tools (three read, two write) and one added field on the tools that return a transaction. No tool is removed or renamed, no parameter becomes required, and the server still holds no key and still registers no write tool without `CERTEN_MCP_ALLOW_WRITES=1`.
Needs the `@certen.io/sdk` release that carries `chains.balance`, `identity.readiness`, `identity.topUpCredits`, `identity.drip`, `transaction.quote` and `TransactionResponse.destination`, so the SDK goes out first and this package's `@certen.io/sdk` range is raised with it (a maintainer versions both).
Against a gateway that does not serve the operations, each tool answers `ENDPOINT_NOT_ON_GATEWAY`.

### Added
- **`certen_chain_balance { chain, address }`** (read). The native balance (ETH, or TEL on Telcoin Adiri) of ANY EVM address on a chain this server enables, through the gateway's own node. `balance` is a decimal string; `"0"` is a real read. A balance that could not be read is `BALANCE_UNREADABLE` (retryable) and never a zero. A mistyped address is `INVALID_ADDRESS` before any request, and the address is checked before the chain.
- **`certen_identity_readiness { identity_id, chain? }`** (read). The gateway's one-read FACTS about an identity: the identity, whether its key is on its key page, the page's credits, with `chain` that chain's account and balance, and the organization's spendable balance. It says nothing like "ready"; each section has its own `state` and an `unreadable` one is unknown, not a yes. It differs from `certen_readiness`, which judges from several reads and compares the key page with Accumulate (and the description of each says so).
- **`certen_intent_quote { intent, proof_class? }`** (read). An ESTIMATE of an intent's price and whether it would be admitted now; nothing is created, charged, held or signed, and `estimate` is always true. `checked` and `not_checked` are returned whole. It is not `certen_quote`, which is a price-book quote for one sku and returns a binding `quote_id` (both descriptions now say which to pick). The gateway gates this operation by `transaction:write`, so a read-only key gets a 403 although the tool creates nothing; `tiers.test.ts` names it as the one preflight allowed to need a write scope.
- **`certen_credits_topup { identity_id, credits, idempotency_key?, confirm }`** (write; spends the PLATFORM's funds). Credits for the identity's key page, paid by the sponsor account, never the organization. `credits` is a COUNT of credits (1 = $0.01), never ACME, and anything but a whole number of at least 1 is refused before any request. The result is the gateway's answer plus `idempotency_key` and `next_step`: `submitted` is not confirmed, and `unconfirmed` (or any status this server does not know) says the credits MAY have been applied and to read them back with `certen_identity_readiness`, not to ask again.
- **`certen_gas_drip { identity_id, chain, idempotency_key?, confirm }`** (write; spends the PLATFORM's funds, testnets only). A small fixed amount of native token to the identity's own deployed account. There is no destination and no amount to choose; an argument naming either (`to`, `address`, `amount`, ...) is refused by name. `sent` carries the hash and link, `skipped` says nothing was sent, `unconfirmed` says it may have been sent and to read the balance with `certen_chain_balance`.
- **The Idempotency-Key is returned, and carried on a failure.** The SDK makes a key when it is given none and keeps it, which is fine for code that retries on its own and unsafe for an agent: after a timeout it would hold no key and its next call would be a second draw. These two tools make the key themselves, pass it to the SDK, and return it as `idempotency_key` (and as `error.idempotency_key` on a failure, with `guidance` to repeat THAT request when the outcome is unknown). A key is 1 to 128 characters from letters, digits and `. _ : -`.
- **A switched-off feature is said plainly.** `CREDIT_TOPUP_DISABLED` and `DRIP_DISABLED` come back as an error with `guidance` that the operator has not switched it on, that it is a setting and not a fault, and that retrying cannot change it (the SDK does not retry them either). The limits (`CREDIT_TOPUP_LIMIT`, `DRIP_LIMIT`) say not to vary the key or the amount to get around them.
- **`destination` on the transactions the tools return, with its caveat.** `certen_transaction_get`, `certen_execute_wait`, `certen_transaction_open` and `certen_transaction_list` return the gateway's `destination` (`chain_id`, `tx_hash`, `settlement`, `source: "validators"`) untouched, and now add `destination_note` beside it, in the text and in the structured output, whenever a destination is present: it is the destination transaction AS THE VALIDATORS RECORDED IT, not verified by the gateway and not proof. A null or absent destination carries no note. `certen_receipt` gains `destination` (null when the gateway has none) and the same note; **this is the one place the receipt differs from the document `certen receipt --json` returns**, and `ids.destination_tx_source` still says whether the receipt's own hash came from the proof or only from the validators.
- Annotations: the two write tools are `readOnlyHint: false`, `destructiveHint: false` (they add) and `idempotentHint: false` (with no key given, each call is its own request). The server's instructions to a client now say these two spend the platform's funds.

### Changed
- The descriptions of `certen_quote` and `certen_readiness` each point at the look-alike that was added (`certen_intent_quote`, `certen_identity_readiness`) and say which one to pick. The header comment on the tier split now says what the two spending tools are, and why they are not a funding tool (they draw on the sponsor, never on the organization).
- The runners for the new tools are in `src/gateway-tools.ts`, and the argument helpers in `src/agent-tools.ts` (`refuse`, `onlyKnown`, `given`, `uuid`, `chainName`) are exported for them. Nothing that called them changes.

### Counts
- 55 tools (was 50); 38 are read-tier (was 35); 14 change something (was 12). Ten tools still build their own result and have a hand-written `outputSchema`; the new tools take the gateway's response schema from the spec (the two spending tools extend it with `idempotency_key` and `next_step`).

## 0.6.0 — ready? and what happened? for an agent, and a confirmed transfer (CLI UX plan, 2026-10-16)

Additive: two read-tier tools (ready? and what happened?), a fix to an existing one, two operator settings (`CERTEN_RPC_URL_<CHAIN>`, `CERTEN_SHARE_ORIGINS`) and one added field (`receiptNode` on
`certen_chains_enabled`). No tool is removed or renamed, no parameter becomes required, no write tool moves, and the server still holds no key. Needs `@certen.io/sdk` 0.11.0, so the SDK goes out first.

### Included — a confirmed transfer over MCP, and no tool lets a caller choose a host (CLI UX, Phase 6 follow-ups)

Two operator settings, one tightening of an existing tool, one added field. No tool is removed or renamed and no parameter becomes required. Needs the `@certen.io/sdk` release that carries `effectRpc` and the redirect guard, so the SDK goes out first.

### Added
- **`CERTEN_RPC_URL_<CHAIN>`** (server configuration; the chain slug upper-cased, anything that is not a letter or digit an underscore: `CERTEN_RPC_URL_BASE_SEPOLIA`). A node the OPERATOR trusts, per chain. With one, `certen_receipt` for that chain reads the recipient's balance before the execution block and at it (the node's chain id is checked first) and, when the
  caller passed no `header`, compares the proof's block header with it too: **a transfer receipt can now be `confirmed`, and `verified`**, from a node the server read. The chain is the one the caller described (`transfer.chain` / `call.chain`), else the one the validators' record says the intent ran on; with neither, no node is used. A caller's own `header` still decides the
  proof layer, and the node then reads only the recipient. A node on another chain, without history, down, or a setting that is not a usable URL leaves a named gap (`EFFECT_UNREADABLE`, `NODE_NOT_CONSULTED`), never a pass; only its host is ever shown, never its URL (which can carry a key). A caller still cannot name a node: `rpc` and friends are refused. An agent's own claim of a balance is still not a reading, and cannot upgrade a verdict.
- **`receiptNode: boolean`** on each chain in `certen_chains_enabled`: whether the operator configured such a node, so an agent knows whether fetching a header and a balance itself is still worth doing. An added field on a closed schema (updated).
- **`CERTEN_SHARE_ORIGINS`** (server configuration; comma-separated origins): other deployments whose proof share links `certen_proof_verify` may open. See Changed.

### Changed
- **`certen_proof_verify` given a share link opens it only on this server's own gateway or an origin the operator listed in `CERTEN_SHARE_ORIGINS`.** It used to fetch from whatever origin the link named, so a caller chose a host the server connected to; and a bare `cps_` token went to the default gateway rather than the one the server is configured for. A link elsewhere is
  `SHARE_ORIGIN_NOT_ALLOWED` (nothing requested; the message names the variable), a list that does not parse is `SHARE_ORIGINS_INVALID` (refused by name, not skipped), a bare token is this gateway's, and a fetch redirected off its origin is refused. **Behaviour change:** a counterparty verifying a proof shared from a different deployment now needs the operator to list that origin. After this no tool lets a caller
  choose what the server connects to.
- `certen_chains_enabled` reads its chain settings from the server's `env` (the same object as `process.env` in production).

### Corrected
- Earlier notes (Phase 6 ledger, `AGENTS.md`, this README) said `certen_proof_open_shared` also fetched from the link's origin. It never did: it takes only the token from a link and asks the server's own gateway. Only `certen_proof_verify` named a host.

### Included — ready? and what happened? for an agent (CLI UX, Phase 6)

Two read-tier tools, one fix to an existing one, and nothing else that works today changes: no tool is removed or renamed, no parameter becomes required, no write tool moves. The server still holds no key,
still signs nothing, and still registers no write tool without `CERTEN_MCP_ALLOW_WRITES=1`. A maintainer versions and publishes this (it needs the `@certen.io/sdk` release that carries
`client.readiness()`, `buildReceipt` and the `header` option, so the SDK goes out first).

### Added
- **`certen_readiness { identityId, chain, keyHash?, amount?, tokenSymbol? }`** (read). "Can this identity, on this chain, act right now?" in one call instead of five: the gateway, the credential, the identity, the chain, the key page,
  the Accumulate credits, the organization's balance and the abstract account's gas, in dependency order, each `ok` | `warn` | `fail` | `unknown` | `skipped` with a stable `code` and a `fix` in words. It is `client.readiness()`, the same
  judgement `certen status` renders. Gate on `state`: `ready`, `blocked` (read `first_blocker`) or `unconfirmed` (nothing failed, something could not be answered: **not** ready; an `unknown` is never read as `ok`).
  - Give `keyHash` (the SHA-256 of the signing key's *public* key) and the key page is read from an Accumulate node as well as from the gateway; two reads that disagree are a blocker (`KEY_PAGE_DISAGREES`). Without it the check is a `warn`: the gateway's word alone.
  - The Accumulate endpoint is the one the gateway's chain registry advertises, or **`CERTEN_ACCUMULATE_RPC`** (new, server configuration beside `CERTEN_ENABLED_CHAINS`). It is never an argument.
  - Checked before a request is made: the identity is a UUID, the chain is one this server enables, the amount is whole units (a wei-looking one is refused), the key hash is 64 hex.
  - **An argument it does not have is refused by name, not ignored** (`UNKNOWN_ARGUMENT`, listing the ones it takes; `NODE_ARGUMENT_REFUSED` for `rpc`, `accumulateRpc`, `url`, `endpoint`, `node` and the like, saying why and what to do instead). An agent that passes `rpc` and gets a normal result would believe the node was used. The same rule holds for both tools, and for the fields inside `transfer`, `call` and `call.expect`.
- **`certen_receipt { intentId, header?, transfer?, call? }`** (read). "What happened to this intent?" in one call instead of four: the ids to keep (the intent, the Accumulate transaction, the destination transaction and a link to it), the proof
  verified here layer by layer, and what of the effect is established. It is `buildReceipt()`, the document `certen receipt --json` returns (`docs/CLI-CONTRACT.md` section 10). `verdict` is `verified` · `partial` · `failed` · `pending` · `unproven`; `gaps`
  names what is not established and is empty exactly when the verdict is `verified`; PARTIAL and NO EVIDENCE are never verified; a proof service answering 5xx is `unavailable`, not "no evidence".
  - The execution layer stays `not_checked` until you pass **`header`**, the block header you fetched from your own node. This server never calls a node you name, so there is no `rpc` argument.
  - It cannot read a recipient's balance. A `transfer { chain, to, amount }` has an `unchecked` effect and a receipt that is not `verified` until you have read the recipient yourself; `call { chain, expect }` looks for the event in the proof's own execution receipt.
  - It writes nothing. The CLI keeps receipts in `~/.certen/receipts`; this server keeps no state.
- `ToolDef.run` receives the server's `env` as a third argument, so a tool can read operator configuration without touching `process.env`. Existing tools ignore it.

### Fixed
- **`certen_proof_verify` no longer reads an empty header as a comparison that passed.** `header` went to the verifier as given, so `{}` or only the block number (which the bundle itself states) found nothing to disagree with and the execution layer
  came back `verified` with `headerCheck.ok: true`, having compared nothing. A header now needs a `receiptsRoot` (and a malformed `hash` or `number` is refused rather than ignored): otherwise `INVALID_HEADER`, before the proof is fetched.
  This is a behaviour change to an existing tool, in the direction "unknown is not ok". A caller that sent a complete header (`receiptsRoot`, `hash`, `number`, as the tool's own description asked) is unaffected.

### Counts
- 50 tools (was 48); 35 are read-tier (was 33). Ten tools build their own result and have a hand-written `outputSchema`.

## 0.5.0 — RB7b: verify what you trust, sign what you see (2026-10-09)

**Breaking** changes are marked; the minor carries them (0.x).

### Breaking
- **Node 22 or 24** (`engines.node >=22`).
- **`certen_proof_verify` takes `target` and verifies locally** (see below); the result is per-layer, and `independent` is true only when every layer the proof carries was checked.
- **A confirmation stop is `isError: true`** (it was a success result), so a client that treated any non-error as done no longer mistakes a stop for completion.
- **`certen_execute_wait`** returns the named `outcome` (`pending`, `executed`, `completed`, `completed_unproven`, `failed`, `unknown`) and accepts `until: 'executed'`; tool errors carry `timeout` and failure details.
- A chain the catalogue does not know, or Adiri without `CERTEN_ENABLED_CHAINS`, is refused before anything is sent.

### Added
- MCP revisions **2026-07-28** (stateless: per-request version in `_meta`, `server/discover`, `resultType`, cache hints, `-32022`) alongside 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05, proved against the official client of each.
- Annotations (read-only, destructive, idempotent, open-world) and an `outputSchema` with `structuredContent` on all 48 tools; the hints are withheld from a client that predates them. They are hints: `confirm: true` and `CERTEN_MCP_ALLOW_WRITES` still enforce.
- `certen_chains_enabled` (read), the signing summary, and an `exports` map.
- Builds on the workspace SDK, so header fields go through the SDK's validation; the `HEADER_FIELDS_UNSUPPORTED` workaround is gone.

### Included — the signing summary (RB7b Phase F)

### Added
- `certen_transaction_open` and `certen_sign_create` return `signing`, the rebuilt summary of what a signature on the returned hash would authorise (matched to the request, or to the transaction named), or `signing_check`
  (`ok:false`, `code`, `message`) when the gateway's transaction could not be checked, in which case the hash must not be signed. The intent or request is returned either way. The server still signs nothing and holds no key.
### Included — `certen_proof_verify` verifies (RB7b Phase E)

### Changed (breaking)
- `certen_proof_verify` takes `target` (an intent id, a proof id, a transaction hash or a share link) instead of `txHash`, verifies locally, and returns the per-layer
  result described in docs/CLI-CONTRACT.md (`overall`, `independent`, `layers`, `covers`, `notCovered`, `failure`, `execution`, `bundleStatements`, `evidence`, `gateway`). `independent` is true
  only when every layer the proof carries was checked here. The server stays read-only and never fetches a URL the caller names: the execution chain's block header is
  passed in as `header`, not fetched.
### Included — header fields on `certen_transaction_open`

### Added
- Optional `additionalAuthorities` and `expiresAt` on `certen_transaction_open`. Refused with
  `HEADER_FIELDS_UNSUPPORTED` (nothing sent) when the installed `@certen.io/sdk` predates them, rather than
  silently dropped. Tool errors now include `guidance` and `reason_code` when the SDK error carries them.

## 0.4.2 — the server starts when you install it

### Fixed — the same silent entrypoint as the CLI

`certen-mcp` compared `import.meta.url` against an unresolved `process.argv[1]` to decide whether
it had been run as a program. A POSIX install exposes it through a symlink in `node_modules/.bin`,
`import.meta.url` is the resolved real path, and so the comparison was false: the process started
nothing and exited 0. To an MCP client that is a server closing the pipe on connect, with no error
to read.

Unaffected on Windows, where npm writes a `.cmd` shim carrying the real path. `realpathSync` now
resolves `argv[1]` first so the two sides are comparable. See `@certen.io/cli` 0.7.2 — same bug,
same line, found there first.

## 0.4.1 — sign a pending action by its inbox id

### Added — the sign tool takes the id an agent actually has

`certen_sign` accepted only a transaction hash, so an agent that had just listed the pending inbox
held exactly the id the tool would not take. It now accepts the inbox UUID, a 64-hex hash, a
0x-prefixed hash, or a TxID, and infers which is which — the forms are disjoint, so no `type`
parameter is needed and none can be got wrong.

Resolution is `resolveSignTarget` from `@certen.io/sdk`, shared with the CLI rather than
reimplemented. A drifted copy would sign the wrong preimage and produce a valid signature attached
to nothing.

Unchanged: this server still holds no key and cannot sign. It exchanges an id for a
`hash_to_sign`; the signature is produced wherever the key actually lives.

## 0.4.0 — one response shape

**Breaking.** Requires a gateway from 2026-08 or later, and `@certen.io/sdk` >= 0.7.0.

### Added — `certen_errors`, `certen_quote_get`

Both read-tier. `certen_errors` is the one that changes agent behaviour: `retryable` says whether
repeating a request can ever work, and an `audience: platform` code says there is nothing in the
request to change — so an agent stops sending someone to debug their own setup during our outage.

`certen_quote_get` checks whether a quote obtained earlier in a conversation can still be used. A
quote is single-use and expires, and a spent one is refused at submission, partway into the work.

Deliberately NOT exposed: retrieving a provider-mode mnemonic, and creating or rotating an OAuth
client secret. Both hand long-lived key material to a model, and neither is something an agent
should be doing on someone's behalf. They are in the SDK and the CLI, where a person is holding it.

### Added — `certen_webhook_endpoints`, `certen_webhook_deliveries`, `certen_webhook_redeliver`

An agent asked "why did the event not arrive" had nothing to look at. `certen_webhook_deliveries` is
the tool to reach for first — a failed delivery and an event that never fired are indistinguishable
without it.

Redelivering is write-tier and requires `confirm:true`: it is one of the few genuinely
non-idempotent operations on the API, because delivering again is the entire point.

### Added — `certen_proof_open_shared`

Reads a proof from a share link, with no API key. Its description tells the agent that a 410 means
the link was real and has lapsed — so the response is to ask for a new link, not to tell the user
their proof does not exist.

### Added — `certen_platform_ready`

An agent had no way to tell a CERTEN outage from a user misconfiguration, and most errors look
identical either way — so the likely response was to send someone debugging their own setup during
an outage. The tool description flags `sponsor_below_floor` as a hard stop on creating identities,
because that failure returns 202 and then never completes.

### Added — `certen_billing_verify_receipt`, `certen_transparency_log`, `certen_transparency_price_books`

An agent asked to prove a charge could previously only quote CERTEN's own `verification` block back
at the user. `certen_billing_verify_receipt` performs the checks against independently published
data and returns a per-check report.

Its description tells the agent the thing it would otherwise get wrong: report `verified` only when
`complete` is also true, because a `skipped` check is not a pass — announcing a receipt "verified"
on the strength of checks that never ran would be the worst available error here.

### Added — `certen_billing_ledger`, `_receipts`, `_receipt`, `_verification_keys`

An agent asked "what were we charged for, and can you prove it" had no tool that could answer.

`certen_billing_receipt` takes `includeProof` rather than shipping a separate proof tool, because an
agent asking for proof wants both and a not-yet-logged receipt should not lose it the receipt — that
case returns the receipt with `proof: null` and a plain explanation.

The tool descriptions carry the two things an agent gets wrong unprompted: `verification` is CERTEN
checking its own work and must not be reported as independent confirmation, and anchoring must be
read from `covering_head` rather than `head`.

### Added — `certen_billing_register_payer` and `certen_billing_payer_addresses`

An agent that hit PAYMENT_REQUIRED was told, in the refusal itself, to register the sending wallet —
and had no tool for it. Registering is now a write-tier tool requiring `confirm:true`, because it
asserts that money arriving from an address belongs to this organization: registering someone
else's wallet would credit their deposits here, and an address belongs to only one organization per
chain. Reading the registered list is read-tier.

### Changed — `certen_billing_balance` answers affordability on its own

Its description told the agent to also call `certen_billing_obligations` before concluding that work
was affordable. The balance now carries `remaining_usd`, so one call settles it, and the description
says plainly to gate on that rather than on `spendable_usd`. `certen_billing_obligations` is still
the tool for seeing which intents claimed the balance.

### Fixed — the server reports its real version

`serverInfo.version` was the literal `0.1.0`, written once and never updated, so every MCP client
completing a handshake against 0.2.0, 0.3.0 and 0.4.0 was told it was talking to 0.1.0 — the wrong
answer for a client deciding whether a tool it needs exists, and the wrong version on any bug
report. It is now read from package.json, and a test pins the two together.

### Added — `certen_pricing` and `certen_quote`

An agent could read the balance but could not find out what anything cost. There was no quote tool
at all, and no way to discover a sku name — they are not guessable (`identity.provision`, not
`identity.create`), so "can I afford this" was unanswerable without leaving the tool surface.

`certen_pricing` returns the whole catalogue in one call, for exploring. `certen_quote` returns a
binding price for specific work, whose `quote_id` fixes the charge when the transaction is opened.
Both are read-tier and neither mutates anything.

The `mode` field is called out in the tool description because it changes what the number means:
`quoted` prices are a floor with gas added at execution, and must not be reported to a user as a
total.

### Fixed — `certen_identity_create` no longer advertises a call that cannot succeed

The tool required `name` and `publicKeyHash` and marked `publicKey` optional, while the gateway
REJECTS an external identity that has no `public_key` — the hash alone cannot sign. An agent
following the tool's own schema made a call that could only ever return 400.

Both key fields are now required. The gateway's OpenAPI is also at fault and has been corrected: it
declared `required: ['name']` with no descriptions, so anything generated from it inherits the same
gap.

### Changed — creating an identity WAITS by default

`create` returns 202 and provisioning continues, so the old instruction was "poll
certen_identity_get until status is terminal and can_sign is true". That is several more tool calls,
and it asks an agent to re-implement a contract it can get wrong invisibly: `can_sign` is
three-valued, and reading `null` as either false or ready yields an identity that fails at the last
step of every later flow.

One call now returns an identity that can actually sign. Pass `wait: false` for the old behaviour.

### Breaking — identity tool results are no longer wrapped

Identity results carried the identity under an `identity` key. It is now at the top level, matching
the API and every other tool. An agent reading `result.identity.can_sign` must read
`result.can_sign`.

### Fixed — absent fields are `null` rather than `""` or `false`

`proof_id` and friends are `null` when there is no value, and `can_sign` is `null` — not `false` —
when the on-chain key page could not be read. An agent deciding whether an identity is usable was
previously told a definite "no" in a case that was actually "unknown".

## 0.3.0 — an agent can diagnose its own broken setup

### Added — five read-tier tools

`certen_doctor`, `certen_chains_list`, `certen_whoami`, `certen_proof_receipt` and
`certen_proof_verify`.

`certen_proof_verify` exists to stop an agent concluding "verified" from a successful proof fetch.
It reports three separate judgements — inclusion, authorization, outcome — establishes only the
first, and only as something the gateway asserted, and returns `independent: false` to say so.

`certen_proof_receipt` reads the Accumulate merkle receipt directly, which is the read that works
when `certen_proof_get` does not: the proof-service and Accumulate fail independently.

### Added — `alsoReaches` on a tool definition

A composite tool reaches several endpoints, and `endpoint` alone would have understated what it
touches. Every entry is checked against the vendored spec and the read-tier scope rule exactly as
`endpoint` is, so declaring more can only constrain a tool further. A new invariant also asserts no
read-tier tool reaches `/v1/admin/*`.

Writes remain gated behind `CERTEN_MCP_ALLOW_WRITES=1`; no tool accepts key material; `signup` is
deliberately not a tool, because account creation is a human act.

## 0.2.0 — an agent can see what work costs, and explain a refusal

### Added — `certen_billing_balance` and `certen_billing_obligations`

Read tools, so an agent can say what work will cost and why a call was refused. The obligations
description points at `remaining_usd` rather than the balance, for the same reason the SDK does:
pending multi-signature intents can commit a balance for weeks.

There is deliberately **no funding tool**, in either tier. Reading is explanation; opening a payment
or registering a payer address is spending on the operator's behalf, and an agent able to do that
would be an agent that can move money. Those stay on the portal and the CLI, where a person is
present. The omission is recorded in the invariants at the top of `tools.ts` so it is not "completed"
later by mistake.

### Changed — a payment refusal is reported with its remedy

A 402 used to reduce to a bare message, leaving an agent able only to say "it failed" and likely to
retry — which cannot succeed until money moves. The error now carries the shortfall, the payment
target, and an explicit instruction not to retry but to report the amount and link to its operator.

## 0.1.0 — initial release

A [Model Context Protocol](https://modelcontextprotocol.io) server for the CERTEN Gateway, so an AI
agent can query identities, transactions, portfolios and proofs — and, when explicitly permitted,
authorize execution.

Two properties define this package, and both are enforced by tests rather than documented and hoped
for:

- **It holds no signing key and cannot sign.** No tool accepts a private key, mnemonic or
  passphrase; a test asserts no tool parameter is even *named* like one. The flow is: open an intent,
  receive `hash_to_sign`, sign it wherever the key actually lives, submit the signature. The server
  sees the hash and the signature, never the key.
- **It is read-only unless told otherwise.** Write tools are not registered at all unless
  `CERTEN_MCP_ALLOW_WRITES=1` (exactly `1` — `true`, `yes` and `0` do not enable them). The gate is
  in the server, not in a prompt: an unregistered tool cannot be called by a confused model, a prompt
  injection, or a bug.

### Added

- **8 read tools**: `identity_get`, `portfolio_get`, `transaction_get`, `transaction_list`,
  `pending_list`, `governance_get`, `proof_get`, `execute_wait`.
- **13 further tools behind the write gate**: identity create/update/retire, transaction open and
  submit-signature, sign create and submit-signature, governance submit-signature, and the admin
  tools. Every tool that *changes* something additionally requires `confirm: true`; called without
  it, the tool describes what it would do and changes nothing, so the first call can never be the
  destructive one. Tools that only read do not ask for confirmation — demanding it for a list trains
  a model to pass `confirm:true` reflexively, which is the habit that makes the gate worthless where
  it matters.
- **Documentation as MCP resources**: `llms.txt`, `llms-full.txt`, the error catalog, the CLI
  contract, and the five task guides, so a client gets CERTEN's semantics without a web fetch.
- `certen_execute_wait` states in its description that it takes 60–110 seconds, so a client does not
  read a normal proof cycle as a hang and retry it.

### Notes

The only runtime dependency is `@certen.io/sdk`. MCP's stdio transport is newline-delimited
JSON-RPC 2.0 — a small, stable surface implemented directly in `src/protocol.ts`. For a server that
can authorize value-bearing operations, every transitive dependency it does not have is supply-chain
risk it does not carry.

The documentation it serves lives outside this package directory, so `prepack` copies it into
`bundled/`. Without that step the package would install cleanly, start cleanly, list its tools, and
serve zero resources — a failure invisible in the monorepo, where the repo root is right there and
every lookup succeeds. CI packs the tarball, installs it, speaks MCP to it, and fails if it serves
none.
