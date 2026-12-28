# `@certen.io/mcp`

A [Model Context Protocol](https://modelcontextprotocol.io) server for the
[CERTEN Gateway](https://gateway.kompendium.co/reference) — proof-gated cross-chain execution on
Accumulate.

**Read-only by default. It holds no signing key and cannot sign.**

## Install

```bash
npm install -g @certen.io/mcp
```

Requires **Node 22 or 24** (`engines.node >=22`).

Claude Desktop / any MCP client (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "certen": {
      "command": "certen-mcp",
      "env": { "CERTEN_API_KEY": "ck_live_..." }
    }
  }
}
```

## Protocol revisions

`certen-mcp` speaks **MCP 2026-07-28** and, from the same process, the four earlier revisions (**2025-11-25, 2025-06-18, 2025-03-26,
2024-11-05**). A client chooses by how it opens:

- **2026-07-28 (stateless).** No `initialize`. Every request carries `_meta["io.modelcontextprotocol/protocolVersion"]` and
  `_meta["io.modelcontextprotocol/clientCapabilities"]`; every result carries `resultType: "complete"`; lists and `resources/read`
  carry `ttlMs` and `cacheScope`; `server/discover` reports the supported versions, capabilities and instructions. A version the
  server does not serve is answered with `-32022` listing the ones it does.
- **Earlier revisions.** `initialize` negotiates one of them. `annotations` are sent from 2025-03-26 and `outputSchema` /
  `structuredContent` from 2025-06-18; a 2024-11-05 client gets neither.

Interop is tested with the official clients, one per revision (`packages/mcp/test/interop.test.ts`): `@modelcontextprotocol/client`
2.3.1 for 2026-07-28 (pinned, `auto`, and its legacy default) and `@modelcontextprotocol/sdk` 1.32.1, 1.13.0, 1.12.1 and 1.0.2 for
the others. They are exact-pinned **devDependencies**, never installed with the package: the server's only runtime dependency is the CERTEN SDK.

## What a tool tells a client

Every tool carries MCP **annotations** derived from the metadata the server already enforces with: `readOnlyHint` is false exactly
for the 16 tools that change something; revoke, retire, rotate, update and the signature submissions are `destructiveHint: true`;
every tool is `openWorldHint: true`. Annotations are hints, not enforcement: the `confirm:true` stop and `CERTEN_MCP_ALLOW_WRITES`
are what enforce.

Every tool also declares an **`outputSchema`** and returns **`structuredContent`** that conforms to it, alongside the JSON text. Most
schemas are generated from the gateway's own response schemas (`npm run agentgen`; CI fails if they are stale); the 15 tools that
build their own result have schemas written beside the server code, and a test runs all 62 tools and validates what each returns. A
`confirmation_required` stop and any failure are returned with `isError: true` and no `structuredContent`.

## It also serves the documentation

Nine MCP *resources*, so an agent can read the rules rather than guess them: the quickstart, the full
API digest, the error catalogue, the CLI JSON contract, and five task guides (onboarding an identity,
signing while holding your own key, proof-gating a contract call, M-of-N panels, verifying a proof).

An agent finds them with `resources/list`. A human configuring the server would not have known they
were there, which is why they are listed here — they are the fastest answer to "what can this do".

## Two things this server will not do

**It will not sign.** There is no code path that accepts a private key, a mnemonic or a passphrase —
a test asserts that no tool parameter is even named like one. The flow is: open an intent, get back
`hash_to_sign`, sign it wherever your key actually lives, submit the signature. The server sees the
hash and the signature, never the key. That is the SDK's central guarantee, and an autonomous
process holding a key would undo it.

**It will not write unless you say so.** Write tools are not registered at all unless
`CERTEN_MCP_ALLOW_WRITES=1`. The gate is in the server, not in a prompt: a tool that is never
registered cannot be called by a confused model, a prompt injection, or a bug. A tool registered
with "please don't call this" in its description can be called by all three.

```bash
certen-mcp                              # 42 read tools
CERTEN_MCP_ALLOW_WRITES=1 certen-mcp    # 62 tools
```

Every tool that changes something additionally requires `confirm: true`. Called without it, the tool
returns a description of what it *would* do and changes nothing — so the first call can never be the
destructive one.

## Configuration

| | |
|---|---|
| `CERTEN_API_KEY` | Required for gateway calls. Documentation resources work without it. |
| `CERTEN_API_URL` | Gateway base URL. Defaults to `https://gateway.kompendium.co`. |
| `CERTEN_MCP_ALLOW_WRITES` | Exactly `1` enables write tools. `true`, `yes` and `0` do not. |
| `CERTEN_ENABLED_CHAINS` | Comma-separated chains this server accepts in tool calls. Unset means the three live testnets (`ethereum-sepolia`, `base-sepolia`, `arbitrum-sepolia`). Telcoin Adiri (`telcoin-adiri`, chain 2017) is **off by default**: add it here, and it is used only while the gateway also lists it as served. |
| `CERTEN_ALLOW_ANY_CHAIN` | Exactly `1` skips chain-name checking, for a chain the gateway serves that this catalogue does not list. |
| `CERTEN_ACCUMULATE_RPC` | An Accumulate JSON-RPC endpoint (e.g. `https://kermit.accumulatenetwork.io/v3`) for the independent key page read in `certen_readiness` and the reads of `certen_kernel_setup_plan`. Unset, both use the public Kermit node, never one that the gateway names. It is **server configuration, never a tool argument**: no tool takes a node to call. |
| `CERTEN_ACCUMULATE_RPC_SECOND` | A second Accumulate endpoint, of somebody else, for `certen_kernel_next`: which level of Accumulate runs then has to be the same at both. Without it no answer says that an account is to be given up. |
| `CERTEN_RPC_URL_<CHAIN>` | A node **you** trust on one chain, e.g. `CERTEN_RPC_URL_BASE_SEPOLIA=https://…` (the slug upper-cased, anything else an underscore). With one, `certen_receipt` for that chain reads the recipient's balance before and after the execution block and compares the proof's block header itself, so a transfer can be **confirmed** and the receipt **verified**. Its chain id is checked first; only its host is ever shown, never the URL (hosted nodes put a key in it). `certen_chains_enabled` reports `receiptNode` per chain. Unset, a transfer's effect stays `unchecked`. |
| `CERTEN_SHARE_ORIGINS` | Comma-separated origins (e.g. `https://gateway.other.example`) whose proof **share links** `certen_proof_verify` may open, besides this server's own gateway. A link on any other origin is refused before a request (`SHARE_ORIGIN_NOT_ALLOWED`); a bare `cps_` token is the configured gateway's. Needed only to verify a proof shared from a *different* deployment. |

A chain name is checked against the SDK's catalogue before anything is sent (`certen_quote`, `certen_billing_register_payer`,
`certen_identity_create`, `certen_readiness`, `certen_receipt`, `certen_chain_balance`, `certen_identity_readiness`, `certen_gas_drip`, and every chain named in an intent opened with
`certen_transaction_open` or estimated with `certen_intent_quote`). A typo or an unlisted chain
comes back as `UNSUPPORTED_CHAIN` naming the alternatives; `certen_chains_enabled` lists what is usable now. The gateway's own
answer for an opt-in chain is told apart: not listed at all is `unknown_chain`, listed but switched off is `chain_not_enabled`.

## Tools

**Read tier** (always available)

| Tool | |
|---|---|
| `certen_identity_get` | One identity. Check `can_sign` before relying on it. |
| `certen_portfolio_get` | Balances across every identity and chain. |
| `certen_transaction_get` | Status of one intent. |
| `certen_transaction_list` | Recent intents. |
| `certen_pending_list` | The pending actions inbox. |
| `certen_governance_get` | Status of a governance operation. |
| `certen_proof_get` | The proof for a completed intent. |
| `certen_execute_wait` | Poll to a terminal state — **takes minutes**. |
| `certen_readiness` | **Can this identity, on this chain, act right now?** One call: ordered checks, a `fix` in words for each, never `ready` over an `unknown`. |
| `certen_kernel_next` | **Moving a kernel account on to the next pair of adapters**: which of the two changes comes now, or what it waits for. Needs the operator's node of the chain. |
| `certen_kernel_setup_plan` | **What a kernel account's set-up will have signed**, by which key page, and whether its two key books keep the rules. Public keys only. |
| `certen_payment_evidence_verify` | **Whether the evidence of a payment from a kernel account holds**, checked here, leg by leg, and whether each leg ran. With `file`, one downloaded evidence file, offline. |
| `certen_receipt` | **What happened to this intent?** One call: the ids to keep, the proof verified here layer by layer, and what of the effect is established. |
| `certen_chain_balance` | **The native balance of ANY EVM address** on a chain, through the gateway's own node. `"0"` is a real read; an unreadable balance is an error, never a zero. |
| `certen_identity_readiness` | **Facts about an identity in one read**: key on its key page, credits, optionally one chain's account and balance, the organization's spendable balance. Facts only, never "ready". |
| `certen_intent_quote` | **An ESTIMATE for an intent**: its price and whether it would be admitted. Creates, charges and signs nothing; not a quote (no `quote_id`). |

### Ready? and what happened?

These two replace what an agent otherwise stitches together from five and four calls, and say what they could **not** establish.

**`certen_readiness { identityId, chain, keyHash?, amount?, tokenSymbol? }`** returns the SDK's `client.readiness()`: `gateway`, `credential`, `identity`, `chain`,
`key page`, `accumulate credits`, `gateway balance` and `gas`, in dependency order, each `ok` · `warn` · `fail` · `unknown` · `skipped` with a stable `code` and a
`fix.text`. Gate on `state`: `ready`, `blocked` (read `first_blocker`) or `unconfirmed` (nothing failed, something could not be answered; **not** ready). Give `keyHash`
(the SHA-256 of the signing key's *public* key, never the key) and the key page is read from an Accumulate node as well as from the gateway; two reads that disagree
are a blocker. The gas check is an estimate and says so. A wei-looking `amount` is refused before any request.

**`certen_receipt { intentId, header?, transfer?, call? }`** returns the receipt `certen receipt --json` returns (`docs/CLI-CONTRACT.md` section 10). `verdict` is
`verified` · `partial` · `failed` · `pending` · `unproven`, and `gaps` names what is not established; PARTIAL and NO EVIDENCE are never verified, and a proof service that
answers 5xx is `unavailable`, not "no evidence". The proof's execution layer stays `not_checked` until you pass `header` (`{ receiptsRoot, hash?, number? }`), the block header
you fetched from **your own node**; a header with no `receiptsRoot` compares nothing and is refused. Say what the intent was and the receipt can say what of its effect is
established: `transfer { chain, to, amount }` for a native transfer (where the operator set `CERTEN_RPC_URL_<CHAIN>` the server reads the recipient itself and the effect can be `confirmed`; otherwise it cannot, so the effect is `unchecked` and the receipt is not `verified` until you have read the recipient yourself),
`call { chain, expect: { address, topic0 } }` for a contract call (the event is looked for in the proof's own execution receipt). It does not wait (`certen_execute_wait` first),
and it writes nothing: the CLI keeps receipts in `~/.certen`, this server keeps no state.

Neither takes a node to call. The server never connects to a JSON-RPC node a caller names, which is why there is a `header` argument and not an `rpc` one, and why an `rpc` (or `url`, `node`, …)
passed anyway is refused by name (`NODE_ARGUMENT_REFUSED`) rather than silently ignored. No tool lets a caller choose a host at all: a proof *share link* is the only URL-shaped thing
a caller hands over, and `certen_proof_open_shared` takes only its token and asks this server's own gateway, while `certen_proof_verify` opens a link only on that gateway or an origin the
operator listed in `CERTEN_SHARE_ORIGINS`, and refuses to be redirected off it.

### Look before you act, and the two that spend the platform's funds

**Three read tools** (the gateway's newer operations, always available):

- **`certen_chain_balance { chain, address }`** is the native balance of *any* EVM address on a chain the server enables, not only the caller's own accounts. `balance` is a decimal
  string in whole units; `"0"` is a real read (the node answered and the account is empty); a balance that could not be read is the error `BALANCE_UNREADABLE` (retryable) and is
  never a zero. A mistyped address (a mixed-case one whose EIP-55 checksum fails) is `INVALID_ADDRESS` before any request, naming the capitalisation it would accept.
- **`certen_identity_readiness { identity_id, chain? }`** is the gateway's own one-read **facts** about an identity, and never a verdict. Each section has its own `state`: `can_sign`
  `unreadable` is unknown (not a soft yes), `credits.source` `recorded` is the figure stored at provisioning, a chain balance is `unreadable` with its error code (never 0), the
  organization section is `not_permitted` without `billing:read`. It differs from `certen_readiness`, which judges (`ready` | `blocked` | `unconfirmed`, a `fix` in words, and the key
  page compared with Accumulate itself) from several reads: use this one to look, and to read credits or a balance back after a top-up or a drip; use `certen_readiness` before
  signing or sending. `certen_platform_ready` is about CERTEN itself.
- **`certen_intent_quote { execution: "kernel", identity_id, intent, proof_class? }`** is the gateway's **estimate** of what an intent would cost and whether it would be admitted *now*, with nothing created, charged,
  held or signed. It is not a quote: there is no `quote_id`, it promises nothing, and `evaluated_at` is the moment it is true. `estimate` is always `true`, `checked` lists the gates
  evaluated and `not_checked` what was not (the identity and its key page, destination-chain gas, quota, header conditions, the bridge's own validation): relay both. A funds shortfall is a
  fact in `billing.funds`, not an error. It differs from `certen_quote`, which is a price-book quote for one sku on one chain and returns the **binding** `quote_id` you open the transaction
  with. The gateway gates this operation by the `transaction:write` scope (it rehearses creating one), so a read-only key is refused with a 403 although it creates nothing.

**Two write tools that spend the PLATFORM's funds** (`CERTEN_MCP_ALLOW_WRITES=1`, `confirm: true`; not registered otherwise). They draw on CERTEN's sponsor account, never on the
organization's balance, and the gateway ships them **off**: `CREDIT_TOPUP_DISABLED` / `DRIP_DISABLED` mean the operator has not switched the feature on (a setting, not a fault; retrying
cannot change it, and the result says so). Each is also limited per request and per day.

- **`certen_credits_topup { identity_id, credits, idempotency_key? }`** adds credits to the identity's key page. **1 credit = $0.01**, and `credits` is a **count of credits**
  (300 is $3.00), never an amount of ACME; anything but a whole number of at least 1 is refused before any request. The answer is never "applied": `submitted` means the bridge accepted a
  transaction and the network has not confirmed it, and `unconfirmed` means the outcome is **unknown** and the credits **may** have been applied (`next_step` says to read them back with
  `certen_identity_readiness` and compare with `credits_before`, not to ask again).
- **`certen_gas_drip { identity_id, chain, kernel_account?, idempotency_key? }`** sends the identity's own account (deployed, or its kernel account) on a **testnet** a small, fixed amount of native token. There is no destination
  and no amount to choose (an argument naming either is refused by name); the account is the gateway's record and the amount is the operator's setting. `sent` carries `tx_hash` and
  `explorer_url`; `skipped` means the account already held enough and nothing was sent; `unconfirmed` means it may have been sent (read the balance with `certen_chain_balance`).

Both always carry an **Idempotency-Key**, which the gateway requires and which makes a repeat safe: this server sends yours or makes one, and **returns it as `idempotency_key`** (on a
failure as well, `error.idempotency_key`). Repeat a request with the **same** key and it can never be a second draw; a **new** key is a new draw. That is why, after a timeout or an
`unconfirmed` answer, the next step is to read the state or to repeat with the same key. Their annotations say `readOnlyHint: false`, `destructiveHint: false` (they add) and
`idempotentHint: false` (with no key given, each call makes its own).

**The destination transaction.** `certen_transaction_get`, `certen_execute_wait`, `certen_transaction_open`, `certen_transaction_list` and `certen_receipt` return `destination`
(`chain_id`, `tx_hash`, `settlement`) when the gateway has one, **as the validators recorded it: not verified by the gateway, and not proof.** A `destination_note` saying so travels with it,
in the text and in the structured output, whenever it is present; `null` (not recorded yet, or an intent on several chains) carries no note. The receipt's `ids.destination_tx_source`
says whether its own hash came from the `proof` or only from the `validators`. `certen_receipt` is the one that checks the proof.

**Write tier** (`CERTEN_MCP_ALLOW_WRITES=1`)

Identity `create` / `update` / `retire`; `credits_topup` and `gas_drip` (they spend the platform's funds); `transaction_open` and `transaction_submit_signature`;
`sign_create` and `sign_submit_signature`; `kernel_control_open`; `kernel_account_stop`; `governance_submit_signature`; and the admin tools
(`list_api_keys`, `audit_log`, `usage`, `rotate_api_key`, `revoke_api_key`).

The admin read tools sit in the write tier because they enumerate credentials and belong behind the
same door as rotating them — but they do not ask for confirmation, because there is nothing to
confirm about a list, and demanding it for reads trains a model to pass `confirm:true` reflexively.

### Storage slots, and the end of a kernel payment

`certen_payment_evidence_verify` takes `expectedState: [{ account, slot, value, chainId? }]`: what storage slots had to hold after the block in which the payment ran, by your own record. `legs[].expected_state` answers
`met`, `not_met` with `found`, or `not_shown` with `why`; the verdict stays what it was. `certen_execute_wait` also ends when the gateway has closed a kernel payment at `executed`: `outcome.partial` says that only a
part of it ran, and `evidence_note` whether its evidence is there yet. `effects_open` names the legs that ran without what was declared of them; with `reason`, a storage slot will never be read.

### Change who controls a kernel account

**`certen_kernel_control_open { intent, release, keyPage, signerPublicKey, context?, acceptedText?, confirm }`** (write tier) takes a CONTROL intent of `certen kernel build` and
the release list that the person trusts (there is no default). The first call sends and signs nothing: `state` is `to_confirm` and `text` says in plain words who is put in
charge. A person reads it. Only the second call, with `acceptedText` set to `text_hash`, has the entry prepared; `signing` is then what a signature authorises, or
`signing_check` says why its hash must not be signed. `certen_governance_submit_signature` takes the signature, made where the key lives.
`voids` says which payments the change takes away. Where CERTEN keeps the key the state is first `voids_to_confirm`, with nothing signed: after the person's yes, call again with `controlVoidsSeen`, exactly
`voided_payments`, or `[]` when that is null, which means that they are not known (the CLI's `--accept-unlisted-voids`). `certen_sign_create` does the same for an approve.

### Cancel an agent's pending transaction by reject vote

**`certen_agent_cancel_by_reject_vote { txHash, identity, subject, signerUrl, publicKey, seat, reason, confirm }`** (write tier) opens a
REJECT sign request on a pending Accumulate transaction for a required authority, as a person-held act: a named seat (`seat:<name>`), a
reason of at least 10 characters, and `subject`, the agent whose transaction it cancels. It signs nothing: it returns the signing data,
rebuilt and matched to that transaction, the reject vote and the signer, to be signed elsewhere. It also returns `seatRecord` (the SDK's
`openRejectVote`, the same record `cancelByRejectVote` returns), `recordedAtSeat: false` and `seatRecordStatement`: the act is recorded in
the seat's decision log only when the named person submits `seatRecord` at the seat (`POST /agents/interventions`) in a person session.
This server holds no person session and records nothing there.

## Resources

The server serves this repo's documentation over the protocol, so a client gets CERTEN's semantics
without a web fetch: `certen://docs/llms.txt`, `certen://docs/llms-full.txt`,
`certen://docs/errors`, `certen://docs/cli-contract`, and the five guides under `certen://guides/`.

Read `certen://docs/llms.txt` first. Most integration mistakes come from not knowing that a proof
cycle legitimately takes minutes.

## No third-party dependencies

The only runtime dependency is `@certen.io/sdk`. MCP's stdio transport is newline-delimited
JSON-RPC 2.0 — a small, stable surface implemented directly in `src/protocol.ts`. For a server that
can authorize value-bearing operations, every transitive dependency it does not have is
supply-chain risk it does not carry.

## License

MIT
