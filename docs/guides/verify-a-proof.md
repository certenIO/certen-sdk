# Guide — Verifying a proof

The point of a proof is that your counterparty does not have to trust you, or Certen. A transaction hash is a
claim; a proof is evidence. This is how you hand one over and how the other side checks it.

**Prerequisite:** a payment that has run (see [external-signing.md](external-signing.md)). [How long it takes](#how-long-it-takes) is below.

---

## A payment from a kernel account

Every payment since 2026-12-26 is one. It has no proof bundle and no `proof_id`. Its evidence is files, one for each leg on an EVM chain, and the same commands check them:

```bash
certen proof verify <intent id | transaction hash | share link> --rpc <your node>     # one --rpc for each chain
certen proof share <intent id>                                                        # a link for someone without an account
certen proof open <share link> --out evidence                                         # its files, for certen-verify
```

- `verified` says that the evidence holds, not that money moved. Read what each leg did: `it ran`, or `it did NOT run`, which is proven just as well.
- A leg rests on the blocks its evidence names. Your own node confirms them, when it has them as final with the same hash; `--trusted-block chain:hash` names one
  you checked yourself. Without either the leg is `NOT CHECKED`, unless the file itself proves its block final.
- On Midnight the outcome is what CERTEN's attestors signed. It counts only against the release you name with `--midnight-release <sha256>`, from its release notes.
  There are two since 31 December 2026, and an entry is checked with the one that it names: without the option, the answer says which. Both sums are in the changelog of `@certen.io/proof-verify`, 0.9.2.
- Each EVM leg says the finality level that was proven here: 1, its blocks are final on your word or your node's; 2, their data is in a batch in finalized Ethereum state;
  3, they are final under the rules of the chain itself. The gateway states a level too; it is not used.
- The payment is `verified` only when every leg is. How many legs there are is read from the payment's own transaction, never from the gateway; with one missing or
  not established the answer is `PARTIAL`, and it names the missing legs. A single leg can be verified while the payment is partial.
- Ask by the transaction hash when you have it: evidence of any other transaction is then refused, whichever payment the gateway gives. Asked by an intent id or a link,
  the answer names the transaction it checked, and comparing that with your own record is yours.
- `proof share` needs a key with `proof:read`, and for the evidence of a payment `transaction:read` or `transaction:write` too (`EVIDENCE_SHARE_SCOPE_MISSING`). A link to a proof needs `proof:read` alone.

### One evidence file

Anyone who holds the evidence file of a leg (downloaded in the web app, from a share link or from the gateway) checks it offline, without an API key:

```bash
certen proof verify certen-evidence-<...>-leg0.json --payment <Accumulate transaction hash>
```

- The verdict, the words and the exit code are those of `certen-verify <file>`: `0` verified, `1` refused, `2` not established, `3` no answer, `4` the outcome is
  verified but not that the intent was signed. `@<file>` is the same. `--payment` refuses a file about another transaction, however good its evidence is.
- Mostly the file cannot show that its blocks are on the chain. It is then `NOT ESTABLISHED` until you name them with `--trusted-block chain:hash` or let
  a node of yours confirm them with `--rpc <url>`. Without `--rpc` nothing is asked over the network.
- Read the lines `Not shown:` and `Trusted:`. The file speaks of one leg (with `--json`, `about` says which, and of how many).
- Who approved: no file has the part for it yet. Today the answer says `Not shown: who approved`, and `--require authority` makes that `NOT ESTABLISHED`, for every payment. When a file has it, there is a line `Approved by <authority>: page <page>, version <n>, 2 of the needed 2: ed25519 b7591d06…, …` for each authority, with a delegate's own page in brackets (`--json`: `approvers`).
  The keys' signatures are then checked here. A key is not a person.
- A leg on Midnight is proven by several files, which are checked together through the share link. One of them alone is refused, as is any file that is neither
  such evidence nor a CERTEN proof (`EVIDENCE_FILE_UNKNOWN`).
- An outcome can be corrected later, when a chain replaced a block or a person ruled. That stands on CERTEN's results account on Accumulate, and no file shows it. Name
  the account with `--results-account acc://...` (and a node with `--accumulate-rpc`): evidence of an outcome that was corrected is then refused as `outcome_corrected`, and
  the answer says which outcome holds and what was written first. Without it the answer says `Not known: whether this outcome was corrected later`.
  With it, an account that cannot be read, or has no entry of the leg, leaves the outcome not established: a check that you asked for and that was not made is never `verified`.

In code: `verifyEvidenceFile(bytes, { payment, trustedBlocks })`. For a whole payment `loadPaymentEvidence` or `fetchSharedEvidence`, then `verifyPaymentEvidence`, all from `@certen.io/sdk/verify`. An AI agent uses `certen_payment_evidence_verify`, with `file` for a downloaded file.

## What a verifier should actually check

Handing over evidence is not verification. A counterparty checking it should satisfy themselves of three
separate things, and it is worth being explicit because checking only the first is common and nearly useless:

1. **Inclusion** — the authorizing transaction really is in Accumulate's state. That is the merkle receipt,
   verified against a block root they obtained independently, not one you sent them.
2. **Authorization** — the intent that was authorized is the operation they care about. Compare the
   operation's identity against their own record of what was agreed: recipient, amount, target contract,
   calldata. A valid proof of the *wrong* call is still a valid proof.
3. **Outcome** — the call executed and had the expected effect on the destination chain. If the intent
   declared `expectedEvents`, read what the answer says of each: for a payment from a kernel
   account the events are no condition of the call, it can have run without them. Without any,
   "executed without reverting" is all that is being claimed.

## The receipt is the one that works everywhere

`GET /v1/proof/tx/{txHash}/receipt` reads a merkle inclusion proof **directly from Accumulate**, which means
it works for *any* delivered transaction — including key-page and governance authorization transactions that
the proof-service does not index.

That is the endpoint to reach for when a `proof_id` lookup comes back empty for something you know executed.
Governance is the common case: the authorization happened on Accumulate, so it has a receipt, but it is not a
cross-chain proof cycle and has no `proof_id`.

```bash
curl "$CERTEN_API_URL/v1/proof/tx/<accumulate_tx_hash>/receipt" -H "X-API-Key: $API_KEY"
```

### How long it takes

Expect about half an hour for each zero-knowledge proof, one after the other, before a payment runs. `certen send`, `call` and `tx create --wait` wait up to 90 minutes and can be resumed with `certen watch <intent-id>`; a script should poll `GET /v1/transaction/{id}` (or take the webhook) and treat a wait that ran out as "not finished", never as a failure to retry.

## Independent verification, without this API

A verifier who does not trust the gateway should not be asking the gateway. Two routes:

- **Read Accumulate directly.** The authorization is a public transaction; anyone can query a node for it and
  verify the receipt against the network's own roots.
- **Read the destination chain.** The execution is a public transaction on Ethereum (or wherever it settled).
  The events are on chain.

Certen's value is that both of those checks are *possible*, not that its API asserts the answer.

---

# Payments of before 2026-12-26

CERTEN's validators proved those payments. They were stopped on 2026-12-26, and no new payment gets a proof of this kind. What they left stays readable and is checked as before; it has a `proof_id`.

## The reads

| Endpoint | What it gives you | Scope |
|---|---|---|
| `GET /v1/proof/{id}` | The proof artifact for a proof id | `proof:read` |
| `GET /v1/proof/{id}/bundle` | The full bundle — JSON, or a binary attachment | `proof:read` |
| `GET /v1/proof/{id}/custody` | The custody chain | `proof:read` |
| `GET /v1/proof/{id}/contract-identity` | The contract-identity state the validators recorded (`recorded`, `absent`, `malformed` or `too_large`); their record, not verified by the gateway | `proof:read` |
| `GET /v1/proof/tx/{txHash}/receipt` | An Accumulate-native merkle inclusion receipt, read from the network | `proof:read` |

```bash
curl "$CERTEN_API_URL/v1/proof/<proof_id>" -H "X-API-Key: $API_KEY"
curl "$CERTEN_API_URL/v1/proof/<proof_id>/bundle" -H "X-API-Key: $API_KEY" -o proof-bundle.bin
```

The bundle streams as `application/octet-stream` when the downstream returns binary, and as JSON otherwise —
so write it to a file rather than assuming a shape.

## Verify it yourself: `certen proof verify`

`certen proof verify <intent id | share link | @bundle.json>` (and the MCP tool `certen_proof_verify`, and `@certen.io/sdk/verify`) checks the proof here,
from its own bytes, and prints one verdict per layer with the evidence each was checked against. It never counts a `verified` flag in the bundle or the
gateway's own receipt; both are printed as what they are. Exit `0` means every layer the proof carries checked; `4` means a named layer is not established;
`1` names the layer a tamper is in; `5` means the gateway serves no proof v2 document for this proof. Add `--rpc` with your own node to compare the
execution receipt with a block header you fetched. See [CLI-CONTRACT](../CLI-CONTRACT.md) for the output.

An AI agent asks the MCP server instead: `certen_receipt { intentId }` does the whole of this in one call (the ids, the layers, whether the value arrived) and returns the same record
`certen receipt` prints. The server never calls a node you name, so the comparison with the execution chain is made by passing it the block header you fetched yourself
(`header: { receiptsRoot, hash, number }`); a header with no `receiptsRoot` compares nothing, and is refused rather than counted. If whoever runs the server configured a node for the chain
(`CERTEN_RPC_URL_<CHAIN>`), it reads the recipient's balance and compares the header itself, and a transfer can come back confirmed. A proof *share link* given to `certen_proof_verify` is opened
only on the server's own gateway or an origin its operator allows (`CERTEN_SHARE_ORIGINS`). `certen_readiness` is the question before it: can this identity, on this chain, act right now?

## What `verified` rests on

A proof the validators emit today is **evidence 2.1**; the verifier reads 2.0 and 2.1. The layers of a 2.1 proof, in the order `certen proof verify` prints them:

| Layer | What it establishes |
|---|---|
| `trust_base` | the document's genesis hashes to the incarnation pin the verifier ships with. This is the only trust input: nothing else needs supplying |
| `L4`, `L4_set` | the validator set, walked from genesis, and the set in force when the proof was made |
| `L1`, `L2`, `L3`, `G0` | the transaction's receipt chain into a Directory root the validators certified |
| `G1`, `G1_chains` | every page that decides who may approve the intent, on every partition, at its own block: which are authority books, which pages voted, which signed first (`G1.evidence.pages`, each with its `roles`) |
| `govRootV4` | the governance root derived from those facts (`govRootV3` for a 2.0 proof) |
| `S7` | staged finality of the settlement, judged against the Settlement (block header and inclusion proofs) in the bundle's own execution component. `l1_posted` today; `finalized` waits for the chain's own finality and is reported as pending, which does not stop `verified` |
| `outcome` | the execution receipt on the destination chain, against a block header **from your own node** (`--rpc`) and, if you pass it, the event it must contain (`--expect <address:topic0>`) |

Exit `0` (`overall: verified`) needs every one of them. Without `--rpc`, `outcome` is `not_checked` and the verdict is `partial` (exit `4`): the receipts root would otherwise be the validators' word about themselves.

A layer says `not_checked` when the verifier will not establish a fact, and names it (`g1_authority_not_ready{...}`): not a tamper, and not a pass. Anything that is wrong is `failed`, at the layer it is in, and the layers after it say `not reached`. `@certen.io/proof-verify` alone (`verifyPortableAny`) gives the report for either version; `certen proof verify`, the SDK's `verifyEvidence` and the MCP `certen_proof_verify` add the layers, the finality judgement and the outcome check.

A transaction that a separate identity signed first and paid for, one that is no authority of the account and casts no vote (the `*-erp` pattern), is proven only when the document carries that signature (the member `initiatingSignature`, which validators attach once their rules v16 are active). Without it `G1` is `not_checked` with `g1_initiator_signature_not_carried`: the page records the role, nothing proves it. With it the signature is proven completely or the document is refused by name: `g1_signature_invalid`, `g1_arrival_unproven`, `g1_block_before_signature`, `g1_executor_version_unproven`, `g1_delegation_depth_exceeded`, `g1_history_unavailable` (the page's history is not carried) or `g1_initiator_key_not_held` (no state of the page held the key, or the page blacklisted the transaction's type). Needs `@certen.io/proof-verify` 0.3.1 or later; 0.3.0 ignores the member.

### The root you expect

`--govroot <hex>` (`expectGovRoot` in the SDK) compares the root derived from the proof with a value you hold from your own record. It is optional: without it the layer still verifies, against the pinned incarnation alone, and a mismatch fails `govRootV4`. **There is no on-chain value to read it from.** The anchors the validators post are root-only, and `getAnchor(...).governanceRoot` is zero for them (read on Base Sepolia for two anchors a month apart), so do not look for one there.

### Reading who approved

`G1.evidence.pages` is how a counterparty sees that a second party approved. An intent governed by two books, because the intent account has both as authorities, lists both books as `authority-book` and both pages as `voter`, with `authorizationMode: authorities_required`. The intent also declares them (`authorization.authorities` in its governance section). Accumulate keeps a write to such an account `pending` until every required authority has signed, so a delivered intent carries every vote. See [co-authority-approval.md](co-authority-approval.md).

## Proof completeness

Fresh identities get the full governance proof chain — inclusion, governance correctness, and
governance-plus-outcome binding. Some very old accounts fall back to a partial middle stage for liveness,
because computing receipts across long anchor spans can hang the underlying node. Either way an intent always
completes and never drops to inclusion-only. If you are handing proofs to a counterparty who audits them,
create the identity fresh rather than reusing one from an early pilot.

Response shapes are defined by the proof-service and documented at
**<https://gateway.kompendium.co/reference>**.
