# @certen.io/proof-verify

Checks evidence of CERTEN payments on your own computer. It asks no server, and it contains no key of CERTEN.

## Somebody gave you an evidence file

```sh
npm install @certen.io/proof-verify
npx certen-verify evidence.json --require proven
```

Node 22 or 24. A check takes some seconds, and up to minutes for a payment on a chain whose light client was behind. The first line is the verdict, and the exit code says the same:

| Exit | First line | What to do |
|---|---|---|
| 0 | `VERIFIED` | The lines below say what was asked for, whether it ran, on which chain and in which transaction, and what you still have to trust. Compare payee and amount with your own books. |
| 1 | `REFUSED` | A check failed. The file proves nothing. `spec/REFUSALS.md` in this package explains the name. |
| 2 | `NOT ESTABLISHED` | Nothing is wrong, but something is missing. The next line says what. |
| 3 | `No answer` | Wrong use, or a fault here. It says nothing about the file. |
| 4 | `OUTCOME VERIFIED, INTENT NOT SHOWN` | The account did it, but nobody showed that its owners asked for it. |
| 5 | `OUTCOME VERIFIED, BUT NOT THE STATE THAT YOU EXPECT` | Only with `--expect-slot`. |

`--require proven` turns exit 4 into exit 2, and adds nothing to a file that is `VERIFIED` without it.

**When it asks for `--trusted-block`:** the file has no proof yet that a block is final, so you have to look for yourself. Open the block's number in a block explorer of the chain, or ask a node of your choice, for example
`curl -s -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["0x4979A91",false]}' https://your-node` (the number is in hexadecimal there), and compare the hash with the one
that `certen-verify` prints. Never take the hash from whoever gave you the file: that would only repeat what the file says.

**Test networks.** Every chain in this version's release list is a test network, and the answer says so. Coins and tokens there have no value.

Words in the answer: an *intent* is one transaction on Accumulate that says what one or more accounts shall do; a *leg* is its part for one account on one chain; the *kernel* is the contract that is this account; the
*deciding block* is the block of the target chain in which the leg ran, or after which it can no longer run; *level* 1 is a block that you vouch for, 2 and 3 are proofs in the file that it is final, 3 the stronger one; the
*release list* names the contracts, programs and checkpoints that count; a *segment* is one step of the light client that follows Accumulate; a *slot* is one place in the storage of a contract.

`npm audit` reports `axios`, an HTTP library that Accumulate's own SDK brings along. This package takes only the encodings from that SDK and never makes a request.

The rest of this page is for programs, and for evidence of before the kernels. For a file whose `format` begins with `zkev`, read "Evidence of a kernel account".

## Proof v2

An independent verifier for CERTEN proof v2 (the Accumulate side): it checks a proof offline, with no network, no
database and no CERTEN code in the trust path. It is the second implementation the proof v2 design requires
(certen-validator `docs/proof/PROOF_V2.md` §9); the first is the Go verifier in certen-validator `pkg/proof/v2`.

Install with `npm install @certen.io/proof-verify`. Requires **Node 22 or 24** (`engines.node >=22`). It also runs in browsers (Web Crypto).

```ts
import { verifyPortable } from '@certen.io/proof-verify';

const report = verifyPortable(JSON.parse(portableProofJson)); // throws VerifyError on anything that does not check
// report.certifiedBlock, report.anchorBlock, report.pages, report.setVerdict, ...
```

## Sign what you see

```ts
import { verifySigningData, SigningDataMismatch } from '@certen.io/proof-verify';

const summary = verifySigningData(gatewayResponse.signing_data, {
  adiUrl: 'acc://org.acme',
  legs: [{ chainId: 84532, target: '0x…', value: '0', callData: '0x…' }],
  signerPublicKey: myKeyHex,
});
summary.text; // what the signature will authorise, for a person to read
```

A gateway's `hash_to_sign` says nothing about what a signature on it authorises. `verifySigningData` rebuilds the unsigned transaction the gateway returned (`signing_data.transaction`,
`signing_data.signature_metadata`), recomputes the transaction hash, the signature-metadata hash and `sha256(sigMdHash || txHash)`, requires each to equal what the gateway sent, decodes what the
transaction authorises and requires that to match the expectation. A disagreement throws `SigningDataMismatch` naming the field; missing data throws `SigningDataAbsent`. There is no switch that skips
the check. The recipe is proved on seven transactions CERTEN put on the Kermit testnet (`test/fixtures/signing-vectors.json`): each rebuilt transaction hash is its id on chain and the signature each carries verifies over
the recomputed signing hash.

## One verdict per layer

```ts
import { verifyProofDocument } from '@certen.io/proof-verify';

const v = verifyProofDocument(doc, { expectGovRoot });  // never throws for a document that does not check
v.overall;   // 'verified' | 'partial' | 'failed' | 'no_evidence'
v.layers;    // [{ id, statement, title, verdict, evidence, reason? }, ...]
v.failure;   // { layer, message } for the first layer that failed
```

Layers: `trust_base`, `L4` (the spine), `L1`, `L2`, `L3`, `G0`, `G1`, `G1_chains`, `L4_set`, `govRootV3`. A tamper fails at the layer it is in and every later layer is
`not_checked` ("not reached"). `G1b`, `G2`, `L5` and `outcome` are `not_in_document`: the portable document does not carry them (the SDK's
`verifyBundle` checks `outcome` from the bundle's execution receipt). `overall` is `verified` only when every layer in the document's scope is verified, and
`covers` / `notCovered` say which statements of docs/proof/PROOF_V2.md §3 that does and does not establish. A `verified` field in a document is never read.

## Key signatures: every type Accumulate accepts

`verifyKeySignature(decodeSignature(bytes), { txHash, transaction?, networkName?, where? })` verifies a user's key signature from its Accumulate binary encoding
exactly as Accumulate's executor does, for every type it accepts on a key page - `ed25519`, `legacyED25519`, `rcd1`, `btc`, `btclegacy`, `eth`, `rsaSha256`,
`ecdsaSha256` and `typedData` - directly or as the innermost signature of a delegation chain of at most 20. It returns the innermost type, the delegators, the
key hash the type defines (the page-entry hash: sha256, the RCD hash, ripemd160(sha256), or the keccak address), and which digest form carried the signature, or throws
the refusal or named state: `SignatureInvalid`, `NotKeySignature`, `DelegationDepthExceeded`, `TypedDataChainIdMismatch`, `ExecutorGateNotMet`,
`ExecutorVersionUnproven` (`g1_executor_version_unproven`: `rsaSha256`, `ecdsaSha256` and `typedData` exist only from executor version v2-vandenberg, `eth`'s raw
r||s rule from v2-baikonur, and a signature's block must prove it), `TransactionUnavailableForTypedData`, `NetworkNameUnproven`. `verdictOf(err)` gives the
shared-vector vocabulary (`accepted`, `refused:*`, `named:*`). Whether the key hash is on the signer's page at the signature's block is the caller's: it holds the page.

It accepts what Accumulate's Go `Verify` accepts and nothing it refuses: no low-S rule, a lax DER reader for `btc`/`btclegacy` (trailing bytes and non-minimal integers
pass), a strict one for `ecdsaSha256`, a 64- or 65-byte r||s for `eth` and `typedData` with any V, PKCS#1 v1.5 over the digest as the *already-hashed* value for
`rsaSha256` (which Web Crypto and `node:crypto` cannot express, so it is done here on `BigInt`s), and the EIP-712 digest of the whole transaction for `typedData`
(`eip712Hash`, with the type dictionary generated from Accumulate's source by `tools/gen-eip712-schema.mjs`). The mathematics is `@noble/curves` and `@noble/hashes`,
pinned exactly; nothing here implements a curve. `test/fixtures/sigtypes` holds the 154 vectors the validator's `govsig` package wrote (verdict, key hash, digest form for
each) with their manifest hash, and four more corpora written by Accumulate itself: EIP-712 digests over every user transaction body, URLs, and byte-level mutations of the
signatures and of the transactions; this package must agree with Go on every one.

## Cross-identity and delegated approvals: evidence 2.1

`verifyPortableAny(doc)` verifies a portable proof of either version: evidence 2.0 as before, evidence 2.1 with `verifyPortable21` (the validator's S3 verifier). A 2.1
document proves every page that decides who may approve an intent at the block of its own partition - the principal's account, the authorities' books and pages on other
identities and other partitions, delegates followed to the protocol's depth of 20, the pages that initiated the transaction - and the authority votes as the principal's
signature chain records them. Its report lists each proven page with its partition, block and roles, and every fact it could not establish as a named state carrying the
partition and block it was judged at (`NamedState`, `State`): `g1_page_block_mismatch`, `g1_foreign_partition_mismatch`, `g1_partition_anchor_unavailable`,
`g1_arrival_unproven`, `g1_authority_not_ready`, `g1_executor_version_unsupported`, `g1_executor_override_unsupported` and the rest of the validator's list. Nothing is
assumed: the executor version at a block comes from the pinned activation table (`kermitExecutorActivations`, a trust input published with the proof), the routing table is
proven or its absence is named, and an arrival is the block of the page's own signature-index chain.

A transaction can be initiated by a page that is not an authority and does not vote (a separate identity that signs first and pays, while the authorities vote
afterwards). Its signature is in no vote's cause chain, so the document carries it as the optional member `initiatingSignature`: the signature, the receipt that places it in
its page's signature chain, the signature-index entries that fix the block it arrived in, and the page's certified history. The verifier proves the member completely or
refuses the document by name, never a partial answer: the page is a proven page (`g1_initiator_page_unproven`), the transaction names an initiator and this signature is the
one it names (`g1_role_mismatch`), the signature decodes, is not an authority signature and is the message its chain entry holds (`g1_signature_invalid`), it arrived in the
block the signature-index chain gives (`g1_arrival_unproven`, `g1_block_before_signature`), it signs this transaction with a key type the executor version in force admits
(`g1_signature_invalid`, `g1_executor_version_unproven`, `g1_delegation_depth_exceeded`), it was made from the page it is recorded on, and a state of the page at the signer
version during the arrival block held the key and did not blacklist the transaction's type (`g1_history_unavailable` when the history is not carried,
`g1_initiator_key_not_held` when no state held it). `initiator-signer` is then a PROVEN role of the payer and of every delegator of the signature. A document without the
member verifies exactly as before: a page that records the role is listed as declared and the report says `g1_initiator_signature_not_carried`, which the binding refuses.
What the member does not prove: that each delegation of a delegated initiating signature was admitted by the executor when the signature arrived. The member is read from
a document that claims 2.1 only. In the validators' rules v16 (not in force until its version-2 activation is accepted on chain) it is read from the height after that
activation; `judgeProofV2` takes that answer as the optional input `memberInForce` and, absent or false, judges a 2.1 document as the rules v15 binary did, with the member
cleared.

The consensus-side pieces are here too, each reaching the validator's verdict: `bindProofV21` (the binding of the report to the intent's governing facts,
`governingFactsFromVoteEvidence`), `govRootV4FromPortable` / `govRootV4FromHashes` (the cross-partition govRoot: pages root, votes root, `encodeVoteV4`, G1 under
`certen:g1:v4`, G2 under `certen:g2:v4`, the root under `certen:govroot:v4`), `proofV2Root`, `judgeProofV2` with the decode of a certificate's proof v2
(`unmarshalCertifiedEvidence`, `evidence20View`).

`test/fixtures/s3` holds the 100 conformance documents of the validator's seven `xpartition` suites byte for byte (manifest hash pinned), the committed govRoot v4 golden,
the real Kermit document, and corpora the validator's own functions wrote - 1,257 mutations of the documents, 556 mutations of the intent scenarios and the 50 named cases of the binding tests, 433
mutations of the vote evidence, 4,898 mutations and 73 more texts of a certificate's proof v2, 324 vote encodings, the pinned tables (284 probes, 1,024 transaction types),
1,408 routes and 112 `judgeProofV2` scenarios - from the programs in `test/fixtures/s3/gen`; this package must agree with Go on every one. `test/fixtures/s3-dax1g` holds the 22
documents of the validator's `xpartition7` suite (the initiating-signature member: 4 verified, 18 refused by name) byte for byte, pinned by hash.

## Evidence of a kernel account: `zkev/1`

```ts
import { verifyZkevFile } from '@certen.io/proof-verify';
const r = await verifyZkevFile(bytes, { require: ['proven'] });
```

or `certen-verify FILE`. Both work without any network. `r.verdict` is `verified`, `refused` or `unverifiable`, with a named `reason`. `r.summary` says in
plain sentences what is proven, what is not shown, and what is still trusted. Ask for `proven` before you pay or ship on the strength of an intent:
`verified` alone is about what happened on the target chain, not about who signed.

**On a server, give it a worker or a process of its own, and a time limit.** `verifyZkevFile` returns a promise but does its work in one piece: until it is done, the thread that called it does nothing else. A proven payment
takes about 0.25 seconds for each step of its light client that the file holds. At most 4,096 steps are taken, which is up to 20 minutes for the steps; a file with more is `unverifiable` with `too_large`.

`r.approvers` names who approved: for each authority the page, its version and threshold, and the keys or delegates that signed. The format has a part for that (`authority`). No file has it yet, so today it is `not_shown`, and `require: ['authority']` makes an otherwise verified file `unverifiable`.

`expectedState: [{ account, slot, value }]` (`--expect-slot ACCOUNT:SLOT:VALUE`) checks storage slots after the block in which the leg ran, when the file has their proof: `r.expectedState` says `met`,
`not_met` with the value `found`, or `not_shown`. The verdict does not depend on it: read it, or use `slotsMet`.

`certen proof verify <file>` of `@certen.io/cli` gives the same verdict and the same exit code for such a file.

A block counts when the file proves it final, or when you name it (`trustedBlocks`, `--trusted-block CHAIN:HASH`) from a source of your own.
The format is in `spec/ZKEV1.md`, in this package too.

`r.instruction` says what the leg asks for: the chain by name, and each call with its target, its value and, for `transfer`, `approve` and `transferFrom`, payee and amount in the token's smallest unit (for `approve` and `transferFrom` the number of one item, if the token is an NFT). `r.outcome.status` says
whether it ran. It is what the owners asked for only when `r.intentProven` is true. That the called contract then did what its function is named for is not checked, and the contract need not be a token.

`r.claims` says what the payer claimed when it signed: `{ state: 'claims', claims, text }` with a Grant, a subject, a mandate or a policy hash, `{ state: 'none' }`, or `{ state: 'unreadable', why }`. It is the
payer's word: nothing here checks it, and the kernel did not. `checkClaimsOfFile` of `@certen.io/sdk/verify` holds it to the documents that it names.

`r.furtherApprovers` says who had to approve this payment besides the authorities of its account: `{ state: 'named', approvers: [{ approver, approved, page, version }] }`, with `approved` `shown` (and the page) or
`not_shown` for each, `{ state: 'none' }`, or `{ state: 'unreadable', why }` for names that cannot be read; that one is no payment without further approvers. The verdict does not depend on it. The lines of `summary` say the same.

An outcome can be corrected later. That stands on CERTEN's results account on Accumulate, and `verifyZkevFile` and `certen-verify` do not read it. Bring its entries to `withStanding(answer, read)`:
a file whose outcome was corrected is then refused as `outcome_corrected`, and `standing` says what holds now and what was written first (`spec/ENTRIES.md`). `certen proof verify --results-account` and
`readResultsAccount` of `@certen.io/sdk/verify` read the account.

## The write-back entry of a Midnight payment: `certen-exec-result/1`, module `mn`

```ts
import { verifyMidnightEntry } from '@certen.io/proof-verify';
const v = verifyMidnightEntry(entry, releaseFile, { releaseSha256, bundles });
```

No network. `releaseSha256` comes from the release notes, not from the file. The entry names its release in `core.attestors.release`, and is checked with that one: `12a5e26f…1ca8` for entries signed before 31 December 2026, 02:30 UTC,
`c8862907…51c5` for those since (whole in `CHANGELOG.md`, 0.9.2). There are two separate answers. `v.authorization` is `verified` when both
zero-knowledge proofs, the header bundles and the entry's items show that the intent was authorized on Accumulate; its label `headers:bundle` says the
headers came from bundles, and `kernel_state` stays listed in `unverifiable`, because no file can show the state of the kernel on Midnight.
`v.execution` is `attested`, never `verified`: a threshold of the release's attestors signed the outcome. Without a bundle the entry needs, the
authorization is `unverifiable` with `missing` `headers`.

**The label `sharedNode` on an attested outcome** means that the release does not claim independent Midnight nodes for its attestors: they may all have
read the same node. The first real payment carries this label.
- You may conclude that enough attestors signed exactly this outcome, and that it belongs to this intent. The authorization does not depend on it.
- You may not conclude that several independent parties saw the payment on Midnight. Four signatures can rest on what one node said, and if that node lied,
  the outcome is false although every signature is good. Before you rely on the payment, look up `core.outcome.settlingTx` of the entry on a Midnight node you trust.
- No label means only that the release states a different operator for each node. This function cannot check that statement.

A refusal carries a name: one from `MIDNIGHT_ENTRY_REFUSALS` (the light-client `header:` rules such as `header:NotForward` included), or `options:unknown`
for an option the function does not have. The proof check cannot be replaced by an option.
Handle a name you do not know as a refusal. JSON nested thousands of levels deep may be refused as `internal`, where the Go verifier gives another name.

**A payment can share its proof with others.** Then the entry holds the public values of the shared proof with the payment's place in it, and everything above is checked for this payment. `v.authorization.detail` then says what is
not: whether the header where the shared proof begins was recent enough when the attestors signed, and still under the partition's newest validators. Only they could check that, against their clock.

## Agent-payment evidence packs

```js
import { verifyAgentPack } from '@certen.io/proof-verify';

const v = verifyAgentPack({ pack, grant, log });   // never throws; { ok: false, reason, element } names what failed
```

A `certen.agent-evidence/v1` pack is the record of one payment an AI agent made under its principal's mandate: the core C5 record,
the mandate, the decoded request, the decision, the two-officer exception when the payment was above the agent's cap, and the
approval-to-relay timing. `verifyAgentPack` recomputes every hash from the documents the pack carries and checks them against the
hash-chained decision log, with no CERTEN code and no network. It does not establish, and lists by name in `notVerified`: that the
officer list is the officers book on chain, the relay clock, the officers' signatures on the Accumulate transaction and settlement;
check those with the proof itself (`verifyProofDocument`) and a chain reader.

## A Midnight leg's execution (component 5)

```js
import { verifyMidnightExecutionProof } from '@certen.io/proof-verify';

const v = await verifyMidnightExecutionProof(bundle.proof_components['5_execution_proof_midnight']);
// { state: 'verified', txHash, blockHeight, account, leaf, recipientKind, recipient, recipientEncryptionKey?, amount, resultHash, finality, ... }
// | { state: 'refuted', reason, detail } | { state: 'unverifiable', reason: 'runtime_unavailable', detail }
```

This checks a transfer that CERTEN's validators executed on Midnight, from the component alone:

- The leaf is recomputed from the transfer (`certen:mn:shielded:v1` for a shielded recipient, which binds its coin key and its encryption key).
- The call is a successful `execute` on the account (`executeShielded` for a shielded transfer).
- The account is a genuine CERTEN account, read from its state after the call with Midnight's own ledger runtime:
  - a known version, by its ledger's shape: version 1 (8 fields) or version 2 (9: its shielded coins);
  - exactly that version's operations, each with its pinned verifier key (`MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION`: version 1 has
    `deposit`, `execute` and `rotate`; version 2 adds `depositShielded` and `executeShielded`);
  - no maintenance committee;
  - this chain, ADI and governing book.
- A shielded transfer is on a version 2 account (`shielded_needs_version_2` otherwise).
- The leaf is consumed in that state.
- A user recipient was paid. A shielded payment shows no owner or value on chain, so `outputs` is an empty list: the shielded leaf consumed in a
  genuine version 2 account proves it, since only the pinned `executeShielded` circuit consumes one, paying exactly its token and amount.
- The result hash the validators signed is the observation's own.

It is not a check of the chain. Whether the transaction is on Midnight in a finalized block is the validators' statement (`finality`) until
you compare the component with your own indexer and node. `@certen.io/sdk/verify`'s `verifyEvidence` does that with `midnightIndexer` and
`midnightNode`, and so does `certen proof verify --midnight-indexer --midnight-node`.

The runtime, `@midnightntwrk/onchain-runtime-v4` `4.0.2`, is an optional peer dependency. Install it to verify Midnight components.
Without it, the answer is `unverifiable`, never verified.

## What it checks

1. **The trust base.** The genesis network definition and globals are bound to the pinned incarnation identity:
   `keccak256("certen:incarnation:v1" || ... || sha256(network record) || sha256(globals record))` must equal the pin.
2. **The validator-set spine** from major block 1: every Directory self-anchor's ed25519 signatures, by active
   Directory validators, meeting the threshold the globals set; every network update proven into its anchor's root.
3. **The transaction.** One continuous receipt from the transaction hash to a Directory root that the spine certifies.
4. **The partition anchor** the Directory executed for the transaction's block, proven into the same root; it names
   the block and the partition's state root.
5. **The governing pages** as of that block, each proven into that state root.
6. **The validator set in force**, proven at a certified state root, its chain heights bound, equal to the set the walk
   derived, at the certified block itself or at a later one reached by its own runs.
7. **The Accumulate set root.** `report.accumulateSetRoot` is the `certen:accval:v1` root of the set the spine derived,
   with its accept threshold, under the pin: the value a V8.2 anchor must have committed for the proof to be about this
   set. Each page's chains are reported in `report.pageChains`: bound (with the main chain's height at the anchor's
   block) when captured roots prove against the page's receipt, otherwise named unbound with the capture's reason. Roots
   that are captured but do not bind are refused.

## govRoot v3

govRoot v3 (certen-validator `docs/proof/GOVROOT_V3.md`) is the per-intent commitment every validator signs, built from
a verified report. The facts come from the report; the inputs that are not proof facts (sha256 of each governance
level's canonical v2 JSON, the key page, key book and operation id) travel in the portable proof's `govRootV3Inputs`
block.

```ts
import { verifyPortable, govRootV3FromPortable, govRootV3 } from '@certen.io/proof-verify';

const report = verifyPortable(doc);
const { root, pagesRoot, slots } = govRootV3FromPortable(report, doc); // inputs from doc.govRootV3Inputs
// or, with the inputs supplied separately:
govRootV3(report, doc.evidence.pages, { g0Hash, g1Hash, g2Hash, keyPageUrl, keyBookUrl, operationId });
```

- Ten slots, each `keccak256(tag || ":" || payload)` under `certen:l1:v3` ... `certen:g2:v3`, folded under the 32-byte
  domain `certen:govroot:v3` (`computeGovRootV3`, `govRootV3SlotHash`, `GOVROOT_V3_TAGS`).
- `pagesRoot` commits the proven pages sorted by canonical URL, each with its bound byte and main chain height
  (`pagesRootV3`). The key page and book are committed as `keccak256` of their canonical spelling (`canonicalAccSpelling`,
  `hashUrlString`), Go's exactly: trimmed as `strings.TrimSpace`, lowered one code point at a time as `unicode.ToLower`.
- `accumulateSetRoot(validators, threshold, incarnation)` is the `certen:accval:v1` reduction on its own.

Every refusal is Go's and throws `VerifyError`: a missing or malformed input, any zero slot (the first missing one is
named), a set verdict weaker than `verified`, evidence pages that disagree with the report, a page captured twice, and
no pages at all (`g1_historical_unavailable`).

## How it stays independent

The proof travels as Accumulate's own JSON. This verifier rebuilds each object with
[`accumulate-sdk-opendlt`](https://www.npmjs.com/package/accumulate-sdk-opendlt) and re-encodes it with its own encoder,
so every hash and signature is computed over bytes produced here; a decoding handed in is never trusted, only
reproduced.

The SDK is pinned to exactly **2.5.2**. Its encoder matches the network's in the four places where 2.4.0 did not
(fixed upstream in 2.5.0): an empty struct is written as `0x80` (Go `encoding.EmptyObject`), a key page's transaction
blacklist is Go's bitmask, a zero time is omitted as Go omits it, and a message nested in a `SequencedMessage` is built as its
real class. `test/upstream-encoder.test.ts` asserts each against bytes the Go implementation produced and fails on 2.4.0,
and the conformance suite and the govRoot v3 goldens pin every hash. An encoder change is consensus-critical, so the pin
moves only as a deliberate bump with the conformance suite re-run, never through a range.

## Scope and refusals

- Spine signatures: `ed25519`, `rcd1` and `legacyED25519` are verified, which are the key signatures Go's `KeySignature.Verify` accepts
  for a 32-byte validator key. Any other type is refused by name (`signature_type_unsupported`).
- A proven write to `acc://dn.acme/network` or `acc://dn.acme/globals` is **applied**, as Go's `applyProvenUpdate` does: the
  record is decoded (`src/proof-v2/netrecord.ts`), the set and thresholds the spine tracks change, a definition whose version is
  not above the current one is a counted no-op, and the next anchor is held to the new set (an anchor in the update's own block
  may be signed by the set before it). The binary decoder is checked against vectors Go produced
  (`test/fixtures/netrecords.json`, from certen-validator `cmd/netrecordvectors`, which also records Go's verdict on each key signature type in `test/fixtures/keysignatures.json`) and proves every decode by re-encoding it with
  the SDK's encoder: a record that does not encode back to the written bytes is refused (`network_update_undecodable`).

## Conformance

`test/fixtures/proofv2` holds the conformance suite certen-validator generates (`cmd/proofv2conformance`): a live Kermit
proof and 21 tamper patches. This package and the Go verifier must reach the same verdict on every case, and the same
report on the valid one, govRoot v3 included; the suite also pins the valid case's Accumulate set root to Go's golden. Refresh the fixtures only by copying that generator's output; never edit them by hand.
