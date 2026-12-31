# zkev/1: evidence for one leg of a kernel intent

Draft 9, 2026-12-19. It follows section 11 of C07's draft 7, with one change to it: the salt of the kernel is in the core (3, 7.2). Review 2 of this text failed draft 8 with one blocker (the salt) and five serious points, none of which let a false file pass. Draft 9 answered it, and review 3 passed it (2026-12-20). The review of OV-3 added one rule, for an `id` that an account holds twice (5). The five notes of review 3 are in this text: what `validFrom` means and what a broken list gives (5), and the words for a list that is not published yet (8). Item 24, the ends of an Adiri epoch (7.4 "Adiri"), is frozen: both reviews passed it and nothing in it has changed. The form in which the release list is published is approved (`RELEASE-LIST-PROPOSAL.md`); its account does not exist yet. On 2026-12-26 a second verifier, in Go, was compared with the first on files with two faults and with random changes: each place where the two differed or the text had more than one reading has one rule now (most of them orders of checks, in 2.2, 6.3, 6.4, 7.3, 8 and 9), and steps and `records` files have a limit (2.1). Programme VR, child C08, phase OV-1.
Law: VR `DESIGN.md` 3, 4, 6, 7; `children/C08`; OV runbook OV-1; lead decisions on C07 C5, C6, C9.
Sources: LC = accumulate-zk-lightclient `dcce98ac`, KS = certen-contracts `b8a2b693` (`kernel-spec/`), ST = LC `spec/STATEMENTS.md`, SB = LC `spec/SPEC-B-accumulate.md`.
Companions: `public-inputs.md` (both proof systems), `zkev1.schema.json`, `release.schema.json`, `refusals.json` (the names), `REFUSALS.md` (the same, as a table). With `public-inputs.md` and annex A, this text is enough to write a verifier: no contract and no other specification has to be read.

## 1. What the file answers

For one leg, named by its **action key** (chain id, kernel, kind, Accumulate transaction hash, leg index):

1. **Authorised.** Accumulate's consensus executed the transaction under the account's own authority. **Not every `verified` file shows this.** Where it is not proven (6.5, two of the three statuses) the first sentence of the answer says so, `intentProven` is `false`, and a caller who asks for `proven` gets `unverifiable` (section 8).
2. **Bound.** The transaction names this kernel, on this chain, with this payload.
3. **Outcome.** Either the kernel executed the leg, or no execution is possible any more. There is no outcome "refused".
4. **Where.** The deciding block, and how that block is known to be on the real chain.

**Rule: nothing in the file is believed.** Each field is *recomputed* (R), compared with a *pinned* release value (P), *proven* (Z: zero-knowledge proof, M: Merkle proof to a block header), or is a *selector* (S: it only says what to check, and a wrong value makes a check fail). Section 4 gives the letter for each field.

### 1.1 One header is not a chain

Anyone can write a block header, a state and a receipt that agree with each other. So a file alone never gives `verified`. **Every block that the answer rests on** must be authenticated in one of two ways:

- `finality`: a finality addition (9.1) at level 2 or 3, judged by the existing finality modules against their pins. These name the chain, so this also proves which chain the block is from.
- `caller`: the caller passes `trustedBlocks [{chainId, hash}]`, which it got elsewhere. The outcome writer passes the blocks its independent providers agree on. A person can copy the hashes from any explorer.

The answer rests on these blocks, and lists them (`blocks`, section 8):
- D, the deciding block;
- W, the block of the state, when there is a `state` addition (9.2);
- the block of every event in the file: the creation of the kernel, every CONTROL, the first proofs and the runs;
- the block of every `records` file (9.4);
- the four blocks of `epochEnds` (7.4, Adiri).

A header can be made up, and only its number says on which side of D an event is. So an event counts only when its block is authenticated. D's parent needs nothing, as D names it. A step needs nothing: a direct one is proven by itself, and a wrapped one by its hop (9.5). The block of a CONTROL is the one that the core names.

A needed block that nobody names is `unverifiable{block_authentication}`, with all other checks listed. If only a finality addition speaks for it, and this verifier cannot judge that one (9.1), it is `unverifiable{finality_not_judged}`. The first such block in the order of `blocks` gives the name, and it comes before any other missing part. A block that finality shows has the basis `finality`, also when the caller names it as well. A needed block that the caller names for another chain only is `refused{block_authentication}`, also when a finality addition speaks for it: the two contradict each other. Entries for blocks that are not needed change nothing. This closes C07 risk 3.

## 2. Files

| Format | Content |
|---|---|
| `zkev/1` | the **core**. `evidenceHash = sha256(core bytes)`. Never changes once written |
| `zkev-add/1` | one addition (section 9): `authority`, `finality`, `state`, `records` or `slots`, which name the core they belong to, or `control` or `hop`, which serve every core that asks for them. Many may exist. Never changes the core hash |
| `zkev-seg/1` | 100 header steps that the core names by hash (6.4) |
| `zkev-file/1` | `{"additions":[…],"core":{…},"format":"zkev-file/1","segments":[…]}`, for handing over. `additions`: ascending by `kind`, at most one `authority` (two are `authority_form`) and at most one `slots`, and inside a kind `control` by (header, index, log index) of the event, `finality` by (block, level), `hop` by (from, to) as numbers, `records` and `state` by block. `segments`: the bytes of segment files as hex, ascending by their SHA-256. No repeats. The additions are judged one after the other, all rules for one before the next is looked at (section 8, 2). |

A verifier accepts a bare core or a `zkev-file/1`. The hash is always over the canonical bytes of the core object: it covers no addition and no segment file, only the names of the segments.

### 2.1 Canonical bytes
The encoding of `certen-exec-result/1` (midnight-attestor `pkg/canon`): UTF-8 JSON, keys sorted by code point, no white space, no floats, no duplicate key.
- Integers that always fit 32 bits (`kind`, `legIndex`, `index`, `logIndex`, `level`) are JSON numbers, without sign, fraction or exponent.
- Chain ids, heights and other wide integers are decimal strings without leading zeros (`"0"` is zero). A `chainId` is below 2^256. Every other one is below 2^64: `time`, `blockNumber`, `from`, `to`, `seconds`. A wider one is `format`, also where nothing else reads it.
- `kind` is 1 or 2, `legIndex` 0 to 15, `index` and `logIndex` 0 to 2^31, `nanos` 0 to 999,999,999, `level` 0 to 9. Text has at most 4,096 characters.
- Bytes are lowercase `0x` hex with an even number of digits; empty is `"0x"`.
- Strings hold printable ASCII only (0x20 to 0x7e), and none needs an escape except `"` and `\`.
- **Every key is always present.** `null` is allowed only where the schema says so, and section 4 ties it to a checked fact. Unknown and missing keys are refused.

A reader re-encodes what it read and refuses the file (`format`) if one byte differs.
**The schema holds the shape and nothing else.** What breaks a count or a rule that has a name of its own gets that name, not `format`: 100 or more steps in `rest` and a segment without 100 (`step_cut`), a wrapped step in a hop (`step_statement`), a list in `epochEnds` without two blocks (`epoch_edges`), a finality level other than 2 or 3 (`finality_invalid`).
**Size.** This verifier takes files up to 64 MiB and 8,192 nodes in a set. A file above that is `unverifiable{too_large}`, not refused: it may be true, and another verifier may take it. The size of the file is looked at before all else, and the length of each `nodes` as soon as the shape of the core, or of the addition, that holds it is found right. So for the core it comes before everything that the file says. For an `authority` addition the limits are 256 accounts, 255 hops in a path and 65,536 nodes in all. A `slots` addition names 1,024 slots at most.
**Steps.** A file has at most 4,096 steps: those in `rest` of every path, 100 for each segment that a path names, and those of every `hop`. It has at most 64 `records` files. Above that it is `unverifiable{too_large}`. This is counted before the first `records` file is opened (section 8), and `evidenceHash` is there. There is no limit on one node: whoever relays a leg through a wrapper can make its receipt as long as he likes (C07 11, item 20).

### 2.2 Proof node sets
A `nodes` array holds Merkle-Patricia nodes (RLP), **strictly ascending by keccak-256, unique, and each one used** by a walk this document requires. Another order, or a node twice, is `format`. The order is judged when the set is opened, directly after the header of its block was read, and not while the file is read. A set that no check opens is not judged. An extra node is `refused{node_unused}`. A missing one is `unverifiable` with the name of the fact it was needed for. Nodes shorter than 32 bytes live inside their parent and are not listed. The root node is always listed. Annex A.1 says how a walk goes.
So for a given block and set of facts there is exactly one array.

## 3. Shape of the core

```
{ "format": "zkev/1",
  "release": { "id", "sha256" },
  "leg": { "chainId", "kernel", "kind", "legIndex", "time", "txHash" },   // time T: 7.4
  "intent": { "transaction" },
  "kernel": { "creationHash", "salt", "principalUrl", "controlUrl", "launchVerifiers": [], "launchCodeHashes": [] },
  "authorization": {
     "status": "proven_on_chain" | "not_proven_on_chain" | "verifier_not_in_release",
     "adapter", "anchor", "lightClient",            // null unless proven
     "event": Inclusion | null,                     // the first IntentProven on that anchor
     "steps": { "backfills": [ Path ], "updates": Path } | null,   // null unless proven
     "batch": Inclusion,                            // only for a payment of a batch, else the key is not there (6.1b)
     "accumulateReceipt": Receipt | null },         // in the other two cases
  "outcome": {
     "status": "executed" | "not_executed",
     "reason": null | "epoch_moved" | "after_tx_unused" | "window_passed",
     "block": <header RLP>,                         // the deciding block D
     "parent": <header RLP> | null,                 // not executed
     "event": Inclusion | null,                     // executed: Executed or ControlApplied
     "created": Inclusion | null,                   // not executed: KernelCreated
     "epochs": [ Epoch ],                           // not executed: every CONTROL of this kernel up to D, in the order of the chain
     "afterRun": Inclusion | null } }               // window_passed with an afterTx: the Executed event of that leg

Epoch     = { "blockHash", "blockNumber", "changes": [ Change ], "salt", "txHash" }
Change    = { "add", "codeHash" } | { "remove" }                  // address of a verifier; in the order of the logs

Inclusion = { "header", "index", "logIndex", "nodes" }
Step      = { "kind": "direct", "from", "to", "programA", "programB", "proofA", "proofB", "publicValues" }
          | { "kind": "wrapped", "from", "to", "headerHash", "nextValidatorsHash", "seconds", "nanos" }
Path      = { "rest": [ Step ], "segments": [ <sha256 of a segment file> ], "to" }
Segment   = { "chainId", "format": "zkev-seg/1", "lightClient", "steps": [ 100 Steps ] }     // a file of its own
Receipt   = { "anchor", "entries": [ { "hash", "right" } ] }
```

**A CONTROL leaves small values only (C07 D12).** Anybody may relay it through a contract that makes its receipt as long as a block allows. So the receipt is a file of its own (9.3).

**The core holds only what D fixes.** No state proof is in it, and nothing that depends on when or by whom it was written. What a state must show is in the `state` addition (9.2).

The file holds no derived value: no leaf, slot key, account state or block number. The transaction and the receipt are the values at `index` in the two tries, and the proof of the intent is the input of that transaction (6.2). The verifier derives them all, so there is nothing to disagree with.

## 4. Fields

| Field | Check |
|---|---|
| `release.id`, `release.sha256` | P: equal to a release in the verifier's own list, and that release is in force at D (section 5) |
| `leg.*` but `time` | S, then R: must equal what `intent.transaction` says at `legIndex` |
| `leg.time` | R when `proven_on_chain`: the time of the header at word 3. Otherwise not proven (`leg_time_unproven`) |
| `intent.transaction` | R: decodes strictly and hashes to `leg.txHash` |
| `kernel.creationHash` | P: a kernel build of the release |
| `kernel.salt`, `kernel.*Url`, `launch*` | R: with the pinned deployer and creation code they give the address `leg.kernel`. Every salt is allowed |
| `authorization.status` | executed: M, the adapter in the kernel's log. Not executed: M, the verifier set and the anchor's record in the state of W (6.5, 9.2) |
| `authorization.adapter`, `anchor`, `lightClient` | P: one deployment of the release, all three from the same row |
| `Inclusion` | M: transaction and receipt at `index` under the header's roots. `logIndex` counts inside this receipt, from 0 |
| `authorization.batch` | M, and Z for its proofs (6.1b) |
| the proof of the intent, `steps` | Z |
| `steps.*.segments` | R: the SHA-256 of the file given under this name |
| `steps.*.to`, `step.from`, `step.to` | S for `direct` (must equal the public values), and R: where the path stands |
| values of a `wrapped` step | M: the light client's record in a `records` file (9.4). Z: the hop that leads to them (9.5) |
| `accumulateReceipt` | R to its own `anchor`, and **that anchor is not proven** (section 6.5) |
| `outcome.status`, `reason` | M: section 7 |
| `outcome.block`, `parent` | R: `parent` hashes to D's parent hash. D itself: section 1.1 |
| `outcome.epochs` | R: the epochs are a hash chain from zero, and with those of the `state` addition they end at the epoch and the set in the state of W. M: the receipt of each (9.3) |
| `outcome.created`, `afterRun` | M: the kernel's events |

## 5. Release list

`{"format":"certen-release-list/1","readAt","releases":[…]}` (schema `release.schema.json`), embedded in the verifier. `readAt` is the time, in seconds, at which the list was read. Nothing a file says about a release is believed. A caller may pass another list only by name (`trustedRelease`); the answer then says so. A list, from whomever, that does not fit the schema, or that holds one `id` or one `validFrom` twice, or one `creationHash` twice in a release, gives **no answer** (exit code 3): it is not a fault of the file, and a list made from the account by the rules below never has that. Only a named effect asserter is let through to section 7, which answers `unverifiable{effects_format}`.

- `sha256` of a release is over the canonical bytes of that release object.
- The file of a release list may end in one line feed, which its hash does not cover.
- **`validFrom` is the time from which a release replaces the one before it.** It is the first time of a block that this release judges and the one before does not. The first release of the list has none before it: it judges every earlier block as well (next rule). The time is chosen no earlier than the day (UTC) on which they were deployed, and may be the start of that day: before the deployment there is no code at these addresses, so nothing could have run through them. It is no statement about when they were deployed. The `id` of a release is `testnet-` and the day (UTC) of its `validFrom`; the second stands in `validFrom` alone. So a day has one release at the most.
- **In force (C07 C9).** The release whose `validFrom` is the latest at or before D's timestamp. If there is none, the **first of the list**, not the one with the lowest `validFrom`: a later entry may name an earlier time, and an answer already given must not change when it appears. Two releases never share a `validFrom`. Another one is `refused{release_not_in_force}`.
- **Published in time (C07 C9, rules 1 and 2).** The list is an Accumulate data account with its own book. A release counts only if its entry is on the account's main chain, is signed by that book, parses, and its time is at least one hour before its `validFrom`; the first that meets the other conditions is excepted. So a release whose `validFrom` lies in the past when the account is made counts only as the first entry; `testnet-2026-12-19` is that entry (section 13). **Of two entries with one `id`, or with one `validFrom`, the first valid one counts and the later one changes nothing,** also when its content differs. The account only grows, so one slip must not stop every verifier. The later one is named in the answer of whoever builds the list. A void entry stays void, and its `id` and `validFrom` stay free. C07's `list.go` holds these rules, but for the `id`. The list here holds the releases that count, in the order of the account. The account does not exist yet. `RELEASE-LIST-PROPOSAL.md` has the approved form in which position, time, signing book and voidness of each entry reach a reader.
- **Read late enough (rule 3).** A list may judge D only if it was read at an Accumulate block at or after D's timestamp, from two operators. A verifier with an embedded list cannot read again. So its answer names the list by its hash and its date (`releaseList`), the line `release_list` says that a newer list may refuse what this one accepts, and when D is later than `readAt` the answer also has `release_list_older_than_block` under `notShown`. The writer holds the leg (`release_list_old`). Until the account exists, `readAt` is the start of the day on which the records were read from the chains.
- **No effect asserter** in this format. Naming one needs `certen-release-list/2`.
- **Records must be permanent (C07 1.4).** A later state speaks for D only if nothing can rewrite or replace the records. The generator reads the code of each row from two providers and refuses a row whose anchor, light client or kernel holds `DELEGATECALL`, `CALLCODE`, `SELFDESTRUCT`, `CREATE` or `CREATE2`, or is an EIP-7702 delegation. That an anchor logs every first record, and that the storage layout is the one of 9.2, is read from the source of the pinned code, not by a tool.
- **A release is cumulative.** It lists every deployment still accepted, of every generation. Leaving one out withdraws it from `validFrom` on.
- A deployment row holds: chain id, partition, `chainIdHash`, adapter, anchor, light client and both proof verifiers (address and runtime code hash), program ids for intent, step and aggregate, allowed executor versions, required flags, lowest header height, and the **checkpoint**: height, header hash, next validators hash, seconds, nanoseconds.
- **The checkpoint is always the light client's own first header**, in every release. A release must not move it up: a first proof may name any header the light client ever accepted, however old (`CertenAnchorZKV4.sol:214`), and a header below a raised checkpoint could never be reached. The price is a longer step chain: about 5 steps a day, 2 KB each. The generator takes the value from the contract's constants, so the plan cannot set it.
- A leg run through a verifier that the release does not list (another verifier such as V1, the v2 and v3 adapters) still has a true outcome: `verifier_not_in_release` (6.5). Its authorisation is not judged.
- Evidence names no address that the release does not hold. **The right code at another address is refused** (`adapter_not_in_release`, `anchor_not_in_release`, `light_client_not_in_release`): the wiring between the three is in constructor values, so equal code says nothing about what it trusts.
- A kernel build holds creation code, runtime code, deployer and the places of the two account ids, under its `creationHash`. **`creationHash` is unique in a release**, as 7.2 finds the build by it. Two builds are listed: the release build, and a second build (the same source with other compiler settings). The salt is no part of a build: it is in the core (7.2). That `creationHash` is the hash of `creationCode` is not checked here: a wrong one shows as `kernel_address`.
- `effectAsserter` is `null` until DESIGN 7 is built.

### 5.1 A deployment for P_intent version 5
From KourouPatch1 and 2 on, payments are proven by version 5 of the statement (ST 19). Its anchor and its two adapters are other contracts, so they are other rows, beside those of version 4. **A row for version 4 is as before, byte for byte, and so is everything that this text says of it.** The published list has no row for version 5 yet: nothing is deployed.

Such a row has the keys of 5 without `allowedExecutorVersions` and `requiredFlags`, and five more:

| Key | Value |
|---|---|
| `statementVersion` | `5`. A row without this key is for version 4 |
| `role` | `payments`: adapter A (`KernelAdapterV9`), for payments and CONTROLs under rules that were examined. `control`: adapter C (`KernelAdapterV9Control`), for CONTROLs that A does not take, so that an account is not locked in when Accumulate changes its rules |
| `rules` | the list of the anchor, for both roles: 1 to 4 pairs `{"version","level"}`, an executor version of Accumulate and the level of its KourouPatch. They rise, by version and then by level. The lowest is at least version 9 with level 2, where the tagged state tree begins, and no number is 65535, which stands for every larger one |
| `batchProgramA`, `batchProgramB` | the ids of the programs of `P_batch` (6.1b) |

A list is none (no answer, exit code 3) when a pair breaks this, when a row for version 5 has one id twice among `intentProgramA`, `intentProgramB`, `batchProgramA` and `batchProgramB`, or has in one of these four places one of the two intent ids of a row for version 4 of the same release, on any chain, or `minHeaderHeight` 0, or an `anchor` that is its `lightClient`, when a chain has one adapter twice in a release and one of the two is for version 5, or when two rows of one chain name one anchor and differ in anything but `adapter`, `adapterCodeHash`, `role` and `minHeaderHeight`.
A new kernel is made with the pair {A, C}, and both name one anchor.

## 6. Authorisation

### 6.1 The statement
The public values are 608 bytes, 19 words (ST 17.2, 17.6).

| Word | Must be | Refusal |
|---|---|---|
| 0 | `sha256("ZKLC/P_intent/v4")` | `statement_id` (`statement_version` if it is the id of v1, v2 or v3) |
| 1 | 4 | `guest_version` |
| 2 | the row's `chainIdHash` | `chain_id_hash` |
| 3 | base header height H: below 2^64, and for a leg that ran at least the row's lowest height | `header_height` |
| 4 | base header hash | section 6.4 |
| 5 | `leg.chainId` | `statement_chain` |
| 6 | the row's anchor address, left padded | `statement_anchor` |
| 7 | `sha256` of the source URL text, with `acc://` | `statement_account` |
| 8 | `leg.txHash` | `statement_tx` |
| 9 | entry hash of the items | `leaf_mismatch` |
| 10 | below 2^64 | `statement_range` |
| 11 | an allowed executor version | `executor_version` |
| 12 | no bit outside 29; all required flags, and bits 2 and 3 (12) for a leg that ran | `flags_unknown`, `flags_required` |
| 13 | zero | `statement_range` |
| 14 | `sha256` of the source URL text without `acc://` | `statement_account` |
| 15, 16 and 17, 18 | hash and height of the two ledger headers, heights below 2^64 | `header_height`, section 6.4 |

**What binds only a leg that ran.** The anchor records more than the adapter accepts: only the adapter asks for flag bits 2 and 3, the row's lowest height, the time rule (6.4), items that match the index and are not 64 bytes long (7.1). A leg that fails one of these is recorded and can never run. Its outcome `not_executed` is true, so these rules are checked only when the outcome is `executed`. For the others word 3 is at least 1 and word 12 has the required flags of the row.
So `proven_on_chain` means "the anchor recorded the proof", never "the adapter would have accepted it".

The **source URL** is `principalUrl` for kind 1 and `controlUrl` for kind 2. It must be, byte for byte, the principal in the transaction header (`kernel_source`).

### 6.1a The statement, version 5
For a row with `statementVersion` 5 the public values are 544 bytes, 17 words (ST 19). What this table does not name is as in 6.1.

| Word | Must be | Refusal |
|---|---|---|
| 0 | `sha256("ZKLC/P_intent/v5")` | `statement_id` (`statement_version` if it is the id of v1 to v4) |
| 1 | 5 | `guest_version` |
| 5 | `sha256(abi.encode(uint256[]))` of the list of chains in the call. The list has 1 to 32 chain ids, strictly rising, and `leg.chainId` is one of them | `statement_chain` |
| 11 | the rules of the block, `version + 65536 * level` (131081 is version 9 with level 2), below 2^32; or 0: the ledger names none. If it is not 0, the pair is not below the lowest of the row, by version and then by level | `executor_version` |
| 12 | no bit outside 45. Bit 0: the results of the block bear out the execution. Bits 2 and 3 as in version 4, needed for a leg that ran. Bit 5: the ledger held fields that the program did not read | `flags_unknown`, `flags_required` |
| 15, 16 | hash and height of the one ledger header. It may be the header of words 3 and 4 | `header_height`, section 6.4 |

There are no words 17 and 18. The anchor records statements that no adapter takes: under other rules, without results, with unread fields. So these are no refusals of the statement; 6.5a says what an adapter asks.

**The record is made by several proofs.** The anchor keeps one record for a hash, and each `IntentProven` shows the flags and rules that the record has *after* that proof:
- bit 0 stays once a proof had it; bit 5 stays only as long as every proof had it;
- of two proofs with different rules the one without bit 5 counts. If both or neither have it, the later one reverts;
- a proof that changes nothing gives no event.

For a direct call words 11 and 12 are therefore compared with the event by this rule and not one by one: some record before it, or none, and this proof give exactly the record of the event. Else `intent_proven_log`. For the first proof (6.5) there is none before it. Where the event says other flags or rules than the statement, an earlier proof is behind the difference, which the file does not hold: the answer then has the trust line `proof_checked_by_contract`.

### 6.1b A payment of a batch (version 5 anchors)
The anchor of version 5 also takes payments that were proven together (ST 20, `P_batch`): `proveBatch` accepts one **section** of a batch, 13 words, and `recordLeaf` then writes the record of one payment, whose ten words, the **leaf**, lead by a path to the section's root. The record is the same as after `proveIntent`, and so are its rules (6.1a), 6.5 and 6.5a.

**Which way it was, the event says.** (A log with another number of topics or words is not that event.) The log directly after `IntentLedgerHeader` is `IntentInBatch` of the same anchor for the same hash: then the event of the core is one of a batch, and else not. A log of that shape from another contract is not looked at. `authorization` then has one key more, `batch`: the Inclusion of the event `BatchSectionAccepted` of the same anchor whose `sectionHash` is that of `IntentInBatch`. The key is there exactly in this case (`authorization_form`). An anchor emits this event once for a section, so there is one choice.

The statement is put together and judged by the tables of 6.1 and 6.1a, in the order of the words. The words come from:

| Word | From |
|---|---|
| 3, 7, 8, 9, 10, 11, 12 | leaf words 4, 1, 0, 2, 7, 8, 9, in a direct call; from `IntentProven` in a wrapped one |
| 4 | leaf word 5, or `headerHash` of `IntentInBatch` |
| 14 | leaf word 3; not shown in a wrapped call |
| 15, 16 | section words 9 and 8. Those of `IntentLedgerHeader` are the same (check 2) |
| 0, 1, 2, 5, 6, 13 | not of this statement: the section is judged instead |

Word 12 may also have bit 6 (64): the transaction names more authorities than the account has. It says nothing against the payment, and a later record keeps it.

Checks, in this order, after the event of the proof and before the words of the table:
1. `batch` opens as every event does (7.3); its log is `BatchSectionAccepted` with one topic after the first and as data exactly the ABI encoding of 416 bytes; their SHA-256 is the topic, and that is `sectionHash` in `IntentInBatch`. It stands before the event of the core: in an earlier block, or earlier in the same one. Else `batch_section`. Its block is one that the answer rests on, with the role `batch`.
2. The section: word 0 is the row's `chainIdHash` (`chain_id_hash`), word 1 the row's anchor, left padded (`statement_anchor`), words 2, 5, 8 and 10 below 2^64, word 6 below 10^9, word 10 at least 1 and at most 64, and words 8 and 9 those of `IntentLedgerHeader` (`batch_section`).
3. *`recordLeaf` is direct* when 6.2 holds for it with the canonical encoding of `recordLeaf(bytes,bytes,bytes32[],uint256)`, a section of 416 bytes, a leaf of 320, at most 6 steps, and a last argument below 2^(number of steps). Then its section is the one of the event, the leaf leads to word 11 (`sha256(0x00 || leaf)`, then `sha256(0x01 || left || right)`; bit i of the last argument says that the other hash stands on the right), the leaf says the same as `IntentProven` by the rule of 6.1a, and its words 5 and 6 are those of `IntentInBatch`. Else `batch_leaf`. Otherwise it is wrapped, the words are those of the events, the anchor's code vouches for the path, and the answer has the trust line `proof_checked_by_contract`.
4. *`proveBatch` is direct* when 6.2 holds for it with the canonical encoding of `proveBatch(bytes,uint256[],bytes,uint256,bytes,bytes)`, public values of 96 bytes, 1 to 8 sections of 416 bytes, an index below their number, proof A of 356 and proof B of 260 bytes. Then: public word 0 is `sha256("ZKLC/P_batch/v1")` (`statement_id`), word 1 is 1 (`guest_version`), word 2 is the SHA-256 of the sections, and the section at the index is the one of the event (`batch_section`); the list of chains is judged as word 5 in 6.1a, against section word 12 (`statement_chain`); both proofs verify with the batch programs of the row (6.3). Otherwise it is wrapped: `proof_checked_by_contract`.

**Headers.** One height is named, not two: word 2 of the section, the header `T` that the proof starts from, with its hash (word 3). `steps` leads to it as in 6.4 and to nothing else, and the header reached must also have words 4, 5 and 6 as its next validators hash, seconds and nanoseconds (`header_hash`). The headers of the payment and of the ledger state are not on the light client; the proof leads from `T` to them. The time of the payment's header is leaf word 6: `leg.time` is that (`leg_time`), and the time rule (D-8) uses it.

**What it does not show.** That the light client did not already hold another header at the height of the payment is a rule of the anchor's code (ST 20.6). The answer says `checked_by_contract` for it, as for the rules of the adapter.

**The state of a leg that did not run** (9.2): check 6 is as before; check 7 is for `T` instead of the named headers. **For every row of version 5** the record has a fifth slot, r + 4, with the time of the payment's header, and it is compared with `leg.time` in check 6 (`anchor_record`).

### 6.2 Direct or wrapped (C07 C6)
A proof call is **direct** when all of this holds for the transaction that emitted the event:
- its envelope is legacy, type 1, 2 or 4, and `to` is the anchor (or the light client, for a header);
- its input is exactly the canonical ABI encoding of `proveIntent(bytes,bytes,bytes)` (or `update` or `backfill`, same arguments): offsets 0x60 and the next two in order, zero padding, nothing after;
- public values are 608 bytes, proof A is 356, proof B is 260. For a header: 512 bytes, or 480 for `update` when the row has aggregate program ids (6.4).

*Version 5:* the function is `proveIntent(bytes,uint256[],bytes,bytes)`, the public values are 544 bytes, and the first offset is 0x80. The second argument is the list of chains of word 5.

Otherwise it is **wrapped**. The length rule matters: both contracts ignore bytes after a proof, so a longer proof is accepted on chain and would otherwise block the entry.

The verifier decides this from the transaction. A core has no field for it, so it cannot claim the wrong one.

- *Direct:* the public values and proofs are the arguments. The two events must say the same as the public values (`intent_proven_log`); word 8 is judged by the table in 6.1 (`statement_tx`).
- *Wrapped:* there are no proof bytes that can be checked. The words are rebuilt: 3, 7, 8, 9, 10, 11, 12 from `IntentProven`; 15 to 18 from `IntentLedgerHeaders`; 0, 1, 2, 5, 6, 13 are fixed by the anchor's code and row. Word 4, and again 15 and 17, are the hashes of the headers that the steps reach. Word 14 is the hash of the source URL, which the leaf fixes; for a leg that did not run the record shows it. All checks of 6.1 and 6.4 run on them. What vouches for the proof is then the anchor's code, so the answer carries the trust line `proof_checked_by_contract`. The status is `proven_on_chain` all the same. *Version 5:* words 15 and 16 come from `IntentLedgerHeader`, and word 5 is not shown: the anchor compared it with the list in the call. The words that a wrapped call does not show are passed over, and the others are judged in the order of their numbers.

A wrapped core can be `verified` only because D is authenticated (1.1). Without that, anyone could invent one.

### 6.3 Groth16
Both stacks, over the same public values, as `public-inputs.md` says. There is one copy of the public values, so the two stacks cannot differ. Order: `stack_missing` (a proof is `null`), `program_id`; then for proof A `trailing_bytes` or `proof_length`, `selector`, `exit_code`, `vk_root`, `groth16_a`; then for proof B `trailing_bytes` or `proof_length`, `selector`, `groth16_b`. A step whose statement is wrong is `step_statement`, also when it has no proof.
A coordinate at or above P, a point off the curve and a G2 point outside the subgroup are `groth16_a` or `groth16_b`. A proof byte string is not unique (Groth16 proofs can be re-randomised), so nothing may be keyed on it.

### 6.4 Headers (DEC-OV1)
Three heights are named: H (word 3), and the two ledger headers (words 16, 18). In version 5 there are two: words 3 and 16. For a payment of a batch there is one: the header that the batch starts from (6.1b).

Two checks exist. `full`, here, is in the core. `anchored` (9.2) is in the `state` addition: the light client holds exactly these headers. A leg that did not run needs both. A leg that ran takes no `state` addition, so there the second was done by the anchor contract, which takes no proof under a header that the light client does not hold (`CertenAnchorZKV4.sol:243`), and the answer says `checked_by_contract`.

**`full`: the steps (C07 C7).** `updates` is the path of the light client's `HeadUpdated` events from the checkpoint to the last one needed. `backfills` has one path for each distinct named height that was backfilled, ascending by height. Each begins at a header on the update path.

*Cut.* Each path is cut from its start: steps 1 to 100 are the first segment, and so on. `segments` names the full ones, `rest` holds the 0 to 99 steps after them. A segment file is `{"chainId","format":"zkev-seg/1","lightClient","steps":[100 steps]}` in the canonical bytes of 2.1, and its name is the SHA-256 of them. It is given beside the evidence under its name, or inside `zkev-file/1`.

Checked, along each path:
- `rest` has fewer than 100 steps, a segment exactly 100 (`step_cut`). A named file that nobody gives is `unverifiable{segment_missing}`, never `verified`. The walk ends there: the updates come first, then each backfill path, and in a path one segment after the other. A fault before the missing segment counts. Nothing behind it is judged: no step, segment, path, named height, hop or `records` file, not `leg_time` and not `time_rule`, also where the time stands in a leaf (6.1b). One whose bytes have another hash is `segment_hash`. One that is not canonical, or names another chain or light client, is `segment_format`.
- Each step starts at the height where the path stands: the checkpoint, or the end of the step before it. A backfill path starts at a header on the update path. Else `step_chain_gap`.
- *Direct:* 512 bytes, word 0 `sha256("ZKLC/P_step/v3")`, word 1 is 3, word 2 the `chainIdHash`, words 3 to 7 equal the header reached so far (height, hash, **next validators hash**, seconds, nanoseconds), word 8 above word 3 and equal to `to`, time strictly later (seconds, then nanoseconds), all numbers of the public values inside their widths (heights and seconds 64 bits, nanoseconds below 10^9), word 15 at least 1, and **exactly 1 in a backfill path**. The programs are the step programs of the row, and both proofs verify. Words 8 to 12 are the new header. Any wrong length, value or program is `step_statement`.
- 480 bytes is a `P_agg` statement (ST 15): word 0 `sha256("ZKLC/P_agg/v1")`, word 1 is 1, no word 15, the aggregate program ids. Only on the update path, and only for a row that has these ids: the light client of BVN1 does, those of BVN2 and BVN3 do not.
- *Wrapped:* the proof bytes are out of reach, so the step states the header. Three checks, in this order:
  1. the height is above the one before, and the time is strictly later (`step_statement`);
  2. a `records` file (9.4) shows that the light client holds exactly this header. No file shows it: `unverifiable{step_record_missing}`. Another header, or none at that height: `step_record`;
  3. a `hop` file (9.5) leads by valid proofs from the header before to this one. None, or an empty one: `unverifiable{step_hop_missing}`.

  The hop is what makes the step true. Without it one wrapped step could stand for any number of updates, and everything before it would be unproven (C07 review 5, B1).
- Each path ends at its `to`, and a path has at least one step, except `updates` when no update is needed: then both lists are empty and `to` is the checkpoint. The end of `updates` is a named height or the start of a backfill path. A backfill path ends at a named height that is not on the update path. No path is there twice or out of order. A container holds no segment that no path names, no hop that no wrapped step asks for, and no `records` file that shows no such step. Else `step_not_needed`. A `records` file that lacks a node for the only header it could show is such a file: it is `step_not_needed`, not `unverifiable{step_record_missing}`, which is for a step about which no file is there, or only files that show others. None of this is judged while a segment file is missing. It holds for a leg without steps too: its container has none of the three.
- A named height that no path reaches: `step_chain_gap`.
- *Order.* For a path: `step_cut` for its `rest`; its segments and then its `rest`, step by step; a path without a step, or one that ends elsewhere than at `to`, is `step_not_needed`. For a direct step: `step_chain_gap`, `step_statement`, the proofs. For a wrapped one: `step_chain_gap`, `step_statement`, for each `records` file that shows the header `light_client_code` and then `step_record`, then the hop. Directly after a backfill path: its end is on the update path, or nobody names it, or the paths do not ascend (`step_not_needed`). After all paths: each named height in the order of the words (`step_chain_gap`, `header_hash`); the end of `updates`; the segments given in the container; the hops; then for each `records` file `step_not_needed` and `node_unused`. A segment file from outside the container that no path names is passed over.

A verifier may remember a segment it has checked, by name, program ids and start header.

A header that differs from words 4, 15 or 17 is `refused{header_hash}`.

**Time rule (D-8), for a leg that ran.** `notAfter <= seconds of header H + 7 days`, else `refused{time_rule}`.

**What a step does not show.** Which hops are in the core follows from C07 C7: each height is stored once per light client (`update` goes above the head, `backfill` never overwrites), so its event is unique. Nothing in a core proves that a step, direct or wrapped, is the one in that event, nor that the light client took it by `update` rather than `backfill`. Another valid proof or path to the same header gives another core hash, never another truth. For a wrapped step this holds only because of its hop.

### 6.5 Which anchor, and when there is none
- *Executed:* the adapter is the `verifier` in the kernel's log. In the release: `proven_on_chain`, and `adapter` is that one (`canonical_choice`). Not in the release: `verifier_not_in_release`.
- *Not executed:* the **set S** is the kernel's verifier set during the leg's epoch, from the replay of 7.4. If the kernel never had that epoch by D, it is the set at D. A verifier is **ours** when its address and its code hash in the set are those of one adapter row of the release. The first that fits, in this order:

| Case | Status |
|---|---|
| some verifier of S is ours and its anchor held a record of `txHash` at the end of D | `proven_on_chain`, the first such row in the order of the release |
| every verifier of S is ours | `not_proven_on_chain` |
| otherwise | `verifier_not_in_release` |

- The core alone can only show that S allows the status. Whether a record existed at D comes from the state of W (9.2). So a core of a leg that did not run is never `verified` without it.
- Another row than the first is `refused{canonical_choice}`. The `event` is the first on that anchor. **An `IntentProven` after D does not count (C07 C5).**
- *First event.* The anchor emits `IntentLedgerHeaders` directly after the first `IntentProven` for a hash and never again. So the next log must be that event for the same hash; otherwise `refused{intent_proven_log}`. The log must come from the same anchor: a contract in the same transaction can write a log of that shape.
- *First event, version 5.* The anchor emits `IntentLedgerHeader` directly after **every** `IntentProven`, so it must follow. Its last word, `first`, is 1 for the proof that made the record and 0 for one that changed it; any other value is refused. A leg that ran may name either, by the rule of 6.5a; one that did not run names the first. With `first` the event says exactly what the statement says in words 11 and 12, as there was no proof before it. All of it: `intent_proven_log`.
- *Executed:* the proof comes before the run, in an earlier block or earlier in the same one.
- The anchor's record must equal the statement (9.2).
- *Verifier not in the release:* no anchor part. `adapter`, `anchor`, `lightClient` and `event` and `steps` are `null`, `accumulateReceipt` is present. The outcome is checked in full. Nothing is said about the proof, and the answer has `verifier_not_in_release` under `notShown`. The address of the verifier is in the kernel's log.
- A status that the chain contradicts is `refused{authorization_status}`.

### 6.5a Which records an adapter takes (version 5)
A record is **normal** when its pair of rules is on the list of the row, bit 5 is not set and bit 0 is. A normal record never changes again: another clean proof with other rules reverts, and nothing takes the results away.

| The leg ran through | The record in the event | Refusal |
|---|---|---|
| `payments` (A) | normal | `executor_version`: the pair is not listed. `unknown_fields`: bit 5. `flags_required`: no results |
| `control` (C) | not normal, and the leg is a CONTROL | `adapter_role` |

For A the event is therefore the one that made the record normal, and there is only one. For C a record that is normal in an event before the run was normal at the run, and C would have refused it.

For a leg that did not run neither rule is asked, as for the other rules of the adapter (6.1): `proven_on_chain` says that the anchor holds the proof. **Whenever the record is not normal the answer has the trust line `rules_not_examined`.**

Adapters A and C of one kernel have one anchor, so a record is there for both. For a leg that did not run the core names the first of the two in the release, and another is `canonical_choice`.

**Open, stated (6.5):** for a leg never proven on chain, `accumulateReceipt` ends at a root that no signed header in the file covers. It proves nothing about Accumulate: the transaction may have been made up for the file. The answer says so in its first sentence and under `notShown` (`accumulate_not_proven`). The outcome does not need it: the chain shows that the leg did not run and cannot run. An addition that carries a signed header and a receipt to it can close this; its name `accumulate` is reserved.

## 7. Outcome

### 7.1 The leg
`intent.transaction` is the binary Accumulate transaction, read by the strict decoder of SB 1.3 and 3: header (fields 1 to 8, ascending, each at most once but 7, the initiator 32 bytes, the others length-prefixed, none empty; principal required, ASCII; not 64 bytes in all), body `WriteData` with a `DoubleHash` entry, no `Scratch`. Else `intent_encoding`. Annex A.2 has the bytes. **The contents of header fields 3 to 8 are hashed and never judged** (section 8 says what `furtherApprovers` tells of field 7), so any bytes pass: a transaction with an odd memo or an `Expire` is on Accumulate all the same, and its outcome is true. (The proof's own program is stricter: it refuses a memo that is not UTF-8 and every field above 4. Such a leg can never be proven.) `txHash = sha256(sha256(header) || sha256(sha256(body without entry) || entryHash))`.
Item 0 is the index (annex A.3; LC `DerivationV1.sol`, `legCount` and `find`). The leg at `legIndex` must have the action key's chain, kernel and kind. The number of items is one more than the number of legs. For an executed leg with status `proven_on_chain` the adapter opened every item, so none may be 64 bytes long (`item_64_bytes`, for all items first), and every item must hash (keccak-256) to its leg's payload hash (`leaf_mismatch`). For every other leg neither is checked: the leaf takes the payload hash from the index, and a wrong item only means that our adapter would refuse the leg. The **leaf** is recomputed (annex A.3).

### 7.2 The kernel
- Address: CREATE2 with the deployer of the build, `kernel.salt` and `keccak256(creationCode || abi.encode(principalUrl, controlUrl, launchVerifiers, launchCodeHashes))`. The URLs obey the kernel's grammar (annex A.4), else `kernel_url`. Another address is `kernel_address`, so a wrong salt is too.
- **Every salt is allowed.** The leaf and the action key hold the kernel's address, so two kernels of one account are two accounts here, and neither can use a leg of the other. Other launch verifiers give another address under the same salt as well: nothing on chain says which kernel is "the" kernel of an account, and this answer does not say it either. Salt 0 is a rule for our own deployments (KS 1.1), not for the proof. One address has one salt, so it gives a core no second form. This salt and the salts of the epochs (7.4) have nothing to do with each other.
- **Code.** The kernel's address depends on its creation code, it cannot destroy itself and it delegates to nobody (KS). So a log from that address comes from that code. For a leg that did not run, the state of W shows the code as well (`kernel_code`), and `KernelCreated` shows that the kernel was there by D: a kernel that is not there decides nothing (C07 C2).

### 7.3 Executed
D is the block of the log. `event.header` equals `block`, else `event_block`. The log's address is the kernel; topic 0 is `Executed(bytes32,bytes32,address)` for kind 1 or `ControlApplied(bytes32,bytes32,address,bytes32)` for kind 2; topic 1 is `txHash`; data word 0 is the leaf; topic 2 is the adapter. Else `executed_log`. Receipt status is 1. D's timestamp is inside the leg's window (`window_rule`). `reason`, `parent`, `created` and `afterRun` are `null`, `epochs` is `[]`. Order: these fields (`outcome_form`); a `control` file, which a leg that ran never has: each is opened and judged by itself (9.3), and then it is `control_receipt`; `event_block`; the event; `window_rule`.

**Why this log is enough.** The kernel writes it only after, in the same call, its verifier answered 1 with the code hash it has stored, and after it set `used[kind, txHash]`. Our adapter answers only when the anchor holds a record for this hash and leaf with the flags and the time it wants, and the anchor makes that record only from a proof under headers that the light client holds. So for an executed leg those facts were **checked by contracts and not here**, and the answer always says so: `checked_by_contract`. It also cannot say which other verifiers the account accepts.

**Direct or wrapped kernel call (C07 B4).** The call is *direct* when its envelope is legacy, type 1, 2 or 4, `to` is the kernel, and the input equals, byte for byte, the canonical ABI encoding of its own decoded arguments, for `execute` (kind 1) or `control` (kind 2). Every other is *wrapped*. A call whose last padding bytes are cut off runs on the chain, and libraries differ on whether it decodes: here it is wrapped. The answer lists this as the check `kernel_call`. No verdict of this version depends on it; the effects format will need it.
**Chain of a transaction.** If the envelope of a transaction carries a chain id, it equals `leg.chainId`, else `transaction_chain`. This holds for the transaction of **every event in the file**: the run, the creation, every CONTROL, the first proofs, the runs of `afterTx` and `legRun`.
**Order for every event.** The header (`header_rlp`), the order of the nodes (`format`), the transaction and the receipt (`receipt`), `node_unused`, the log at `logIndex` (`receipt`). Then the rules for the log, then `transaction_chain`, then where the event stands (`kernel_not_created`, after or by D, before the run). For the run of a leg under another hash (`afterRun`, `legRun`) the hash in topic 1 comes after `transaction_chain`. Of an address in a topic only the low 20 bytes are read.

### 7.4 Not executed
The core says why the leg was dead at D. That it did not run is in the state of W (9.2).

**T, the floor.** `leg.time` is T: the time in seconds of the Accumulate header after the block that executed the transaction. D's timestamp is at or above T, else `refused{before_leg}`. So a leg written today for an epoch that ended last year is decided today, not last year. For `proven_on_chain` T equals the light client's time at word 3 (`leg_time`). Otherwise nothing in the file proves T, and the answer has `leg_time_unproven` under `notShown`. For a leg that ran without a proof it stands there too, and changes nothing.

**Creation.** `created` is the kernel's `KernelCreated` (`created_log`), in D or before it (`kernel_not_created`): the state of a later block does not show that the kernel was there at D. `event` is `null`.

**Epoch history.** e0 = 0 and e(i+1) = `keccak256(e(i), salt, txHash)` over `outcome.epochs`: the CONTROLs by the end of D. With those of the `state` addition the last value must be the epoch in the state of W. So nothing can be left out.
The verifier sets are replayed from the launch set with the `changes` of each element:
- they are applied one by one, in their order. **An addition takes the first free place, as the kernel does** (KS 397 to 402): after a removal a new verifier can stand before an older one. What the kernel's constructor and `control` cannot do is refused, as far as a file shows it:
  - the launch set has one to four verifiers, each with a code hash, none twice;
  - no launch verifier and no added one is the zero address or the kernel itself;
  - the code hash of a launch verifier or an added one is neither zero nor the keccak256 of nothing: an address with one of these has no code;
  - one CONTROL shows at most four changes (MAX_OPS). Its changes of the helper are not shown, so they are not counted;
  - a verifier that is added was not there, a removed one was, and there is no fifth;
  - after a CONTROL that removed one, the set is not empty. Between two of its changes it may be.

  Two more need the receipt and are judged there (9.3): which verifier certified the CONTROL, and that it stays. Not judged, because no file shows it: whether the address had code of that hash then, and whether that code only points to other code (EIP-7702);
- block numbers do not go down from the creation on, and each element is by D (9.2): its number is below D's, or its hash is D's. That number and hash belong together is judged with its receipt (9.3);
- the four places at the end, after the CONTROLs of the `state` addition too, equal slots 2 to 9 in the state of W, place by place, free places included.

That the `changes` and the block are the true ones is shown by the receipt of each CONTROL (9.3). The state of W alone does not show it: an earlier set leaves no trace there.

Every one of these blocks is authenticated (1.1), so the logs are the kernel's own and the sets are proven. The salt is in no log: the epoch proves it.
Everything wrong in this part is `refused{epoch_history}`.

**Times.** D is not older than its parent: else `refused{block_time_invalid}`. On Adiri above epoch 0 this is judged further down.

**Reasons (C07 C2, C4).** At the end of a block with time t the leg is dead for the first of these that is true:

| Reason | True when |
|---|---|
| `epoch_moved` | the kernel has had the leg's epoch, and its epoch is another now. An epoch never returns |
| `after_tx_unused` | the leg's `notAfter` < t, `afterTx` is not zero, and that leg had not run on this kernel |
| `window_passed` | the leg's `notAfter` < t, and `afterTx` is zero or had run |

**`afterRun`** is the kernel's `Executed` event for `afterTx`, in D or before it (`after_tx_unproven`). It is there exactly when the reason is `window_passed` and `afterTx` is not zero. Shown without an `afterTx`: `outcome_form`, before anything else of the outcome. Shown for another reason, with an `afterTx`: the reason is judged first, with the run as shown. Where `notAfter` is past and the epoch has not moved, that makes `after_tx_unused` false (`outcome_reason`). Where the stated reason is right all the same (`epoch_moved`), it is `outcome_form`.

So one block has one answer, and no tie remains. A leg whose epoch is **not in the history** has an epoch the kernel does not have yet. That is not `epoch_moved`: the leg waits for its window.
`after_tx_unused` says only that the kernel held no EXECUTE under the hash `afterTx` at the end of D. It does not say that the hash names anything, that the named transaction never runs, or that this alone stopped the leg. No page or API may read it as "the earlier payment failed".

**D is the lowest block with code at the kernel, a timestamp at or above T, and a true reason.** The verifier checks D and the block before it:
- the stated reason is the one at D, else `outcome_reason`;
- D's parent does not decide: its timestamp is below T, or no reason is true there, or the kernel was created in D. Else `canonical_choice`. The parent's epoch and set are those before the CONTROLs that name D as their block. The run of `afterTx` does not matter here: it chooses the word, not the block. A CONTROL that decides needs no second copy: it is in `epochs`.

One block earlier is enough: a dead leg stays dead, as long as block times do not go back. Equal times are fine: Adiri has them. Only D and its parent are compared (C07 review 4, N5). If times went back somewhere before D's parent, an earlier block could also have had a true reason. The statement stays true: the leg is dead at D, and can never run. Only "the lowest block" would then be wrong, and two builders could differ.

`parent` is never `null`.

**Adiri (chain 2017): the ends of an epoch.** The chain's epoch of a block is the first 4 of the 8 bytes of its header's `nonce`. The other 4 are the round, which no rule reads and which is seldom zero. Inside an epoch, block time does not run back. The first block of an epoch may be earlier than the block before it. So a leg whose window has passed in one epoch could still run in the next. Therefore, on this chain only, **D is the lowest block that is dead for good**: C2 holds there, and the kernel had left the leg's epoch by the end of it, or the first block of the next epoch of the chain has a time above `notAfter` and at or above T.

What must be shown is in `epochEnds` of the `state` addition (9.2): `{"after":[…],"before":[…]}`, with E the epoch of D:
- `before`: the last block of E-1 and the first of E;
- `after`: the last block of E and the first of E+1.

Below, a time is *too late* when it is above `notAfter` and at or above T. The parent counts only when the kernel was not created in D. This switches off only "the parent is too late". That the parent is later than D, and rule 1, hold in any case. `left` is the block in which the kernel left the leg's epoch. D is *first* when the second header of `before` is D.

| | Needed when |
|---|---|
| `after` | the reason is not `epoch_moved`; or it is, the parent's time is too late, and D is not first |
| `before` | E is above 0, and: `left` is before D; or the parent is later than D; or the reason is `epoch_moved` and the parent's time is too late |

Neither is needed, or the chain is another one: `epochEnds` is `null`, else `epoch_edges`. One is needed and `epochEnds` is `null`: `unverifiable{epoch_edges_missing}`. A list that nobody needs is `[]`. A pair has the numbers n and n+1, the second names the first as its parent, and their epochs are the two named above. Else `epoch_edges`.

Then, in this order:
1. D is older than its parent and is not first: `block_time_invalid`;
2. `after`, for a reason of the window: the first block of E+1 is not too late: `block_time_invalid`, the leg can still run. For `epoch_moved`: it is too late: `canonical_choice`, the parent was dead for good;
3. D is first, the reason is `epoch_moved`, and the times of the parent and of D are both too late: `canonical_choice`, the last block of E-1 was dead for good;
4. `before`, and the kernel had left the epoch by the last block of E-1, whose time is at or above T: `canonical_choice`.

The rule for the parent above is narrower here: with the reason `epoch_moved`, a parent at which only the window had passed is judged by these four. An equal answer for every time and block is shown by random histories (`test_zkev.py`), and the rule reads a real epoch of the chain.

### 7.5 Effects
`no_effect_declared` for an executed leg, `not_executed` otherwise. If the release names an asserter, this version answers `unverifiable{effects_format}` for every leg that ran: the form of a named asserter is in no text, so nobody can say which calls target it. A leg that did not run is `not_executed` under any release.
No declared slot is part of the outcome, of `effects` or of the entry (lead decision, 2026-12-19). A customer who named storage slots checks them himself, beside the verdict: 9.8.

## 8. Order of checks and the answer

The first failure in this order names the reason, so that all implementations agree:
1. `too_large` for the file, `format`: the container; `segments`; the shape of the core; `too_large` for its sets.
2. Each addition, one after the other: `kind` is text (`format`); it is known (`addition_unknown`); its shape (`format`); `too_large`; the lists of `slots` (`format`); it names this core and can stand beside it (`addition_core`); its place after the one before (`format`).
3. Release, chain.
4. Intent and leg (7.1).
5. `kernel_url`, `kernel_build`, `kernel_address`, `kernel_source`.
6. D's header; `parent`, `created` and `event` are there or `null` as the status wants (`outcome_form`); `parent` is the parent; the release in force.
7. The outcome. *Ran:* 7.3. *Did not run:* `reason`, then `afterRun` without an `afterTx` (`outcome_form`); for each state W, check 1 of 9.2, the headers of `epochEnds` and the order of its nodes; the two times; the creation; the history by D; for each state check 2; the CONTROL files (9.3); for each state check 3; the run of `afterTx` in the core, then for each state check 4; the floor; the reason; the parent; for each state the ends of the epoch (7.4, Adiri).
8. The form of the authorization (`authorization_form`); adapter, anchor, light client; for a leg that did not run, for each state the records (check 5); the status against the log or the set (`authorization_status`), and for a leg that ran the adapter (`canonical_choice`).
9. For a proven leg the limits on steps and `records` files, then the header and the order of the nodes of each `records` file; the event of the proof. For another leg `accumulate_receipt`, and then a hop, a `records` file or a segment is `step_not_needed`.
10. The words of the statement in their order, proof A, proof B. For a payment of a batch the checks of 6.1b come first, the two proofs of the batch among them, and then the words of its table.
11. The paths (6.4), `leg_time`, `time_rule`.
12. For each state checks 6 to 7 of 9.2; then for each state check 8.
13. Effects.
14. The `finality` additions, then `authority` (two are `authority_form`), then `slots`.
15. The blocks (1.1), then what the caller asked for, in his order.

An `unverifiable` is recorded and checking goes on where it can. **Each slot of a state is read on its own** (9.2, 6.5): the code of an account, the epoch, the replay slot, each of the eight slots of the verifiers, each of the four of a record (five in version 5) and of the three of a header. A missing node hides the slots behind it and no other, so a wrong slot beside a missing one is `refused`. All slots of a check are read before one of them is judged, so `state_form` comes before what the slots say. The top answer is `refused` if any check refused, else `unverifiable` if any is (a block without a basis before the others, then the first in order), else `verified`. A crash or an internal error is never an answer.

**`verified` is about the outcome. It does not say that the intent was signed.** That is `intentProven`. A program has two ways to keep them apart, and must use one: ask for `proven`, or read `intentProven`. So that a script which looks only at the exit code is not misled, a command line has a code of its own for it, and one for storage slots:

| Exit | Meaning |
|---|---|
| 0 | `verified`, and `intentProven` is `true` |
| 1 | `refused` |
| 2 | `unverifiable` |
| 3 | no answer |
| 4 | `verified`, but nobody showed that the intent was signed or that Accumulate holds it |
| 5 | `verified`, but a storage slot that the caller asked for is `not_met` or `not_shown` (9.8). It comes before 4: the caller asked for the slot himself. `intentProven` still says the other |

A command line that lets the caller name the payment (`--payment HASH`) gives no answer (3) for a file about another one, as that says nothing against the file. A file that is refused keeps 1, and one without an outcome 2.

```
{ "verdict": "verified" | "refused" | "unverifiable", "reason": null | name, "detail": text,
  "evidenceHash": null | hash, "evidenceSize": null | size, "release": { "id", "sha256", "source": "embedded" | "caller" } | null,
  "releaseList": { "readAt", "sha256" }, "verifyingKeys": { "risc0", "sp1" },
  "intentProven": true | false | null,
  "actionKey": { "chainId", "kernel", "kind", "legIndex", "txHash" },
  "outcome": { "status", "reason", "block": { "hash", "number", "timestamp" }, "transaction", "leaf", "authorization" } | null,
  "effects": { "declaration", "verdict", "which", "why" } | null,
  "block": { "basis": "finality" | "caller" | "none", "level": 1 | 2 | 3 },
  "blocks": [ { "role", "number", "hash", "basis", "level" } ],   // every block that the answer rests on
  "finality": [ { "block": hash, "level": 2 | 3, "restsOn": text } ],   // each finality proof of the file that holds, and who could still make it false
  "approvers": "not_shown" | { "authorities": [ { "authority", "page", "version", "threshold", "signers": [ { "key", "type" } | { "delegate", "page", "version", "threshold", "signers" } ] } ] },
  "furtherApprovers": { "state": "none" } | { "state": "named", "approvers": [ { "approver", "approved": "shown" | "not_shown", "page", "version" } ] } | { "state": "unreadable", "why" } | null,
  "expectedState": [ { "account", "slot", "value", "result": "met" | "not_met" | "not_shown", "found"?, "why"? } ],   // 9.8: one for each slot that the caller asked for
  "checks": [ { "id", "verdict", "reason", "detail" } ],
  "trust": [ name ], "notShown": [ name ], "summary": [ plain sentences ] }
```

**`furtherApprovers`** tells field 7 of the transaction's header: who has to approve this one payment besides the authorities of its account. No verdict depends on it. It is `null` where `actionKey` is, `none` without the field, and
`unreadable` when there are more than 16 entries, or one of them is longer than 1,024 bytes, is not UTF-8, or does not begin with `acc://` in any case; the first such entry is named in `why`. Else each name stands there once (ASCII case aside), in the order of the header,
as it is written first. `approved` is `shown`, with page and version, when the verdict is `verified` and `approvers` has an authority of that name (ASCII case aside); else `not_shown`, with `null` for both. A verifier that does not judge the addition `authority` says
`not_shown` for all. `summary` has a line for each name, and one for `unreadable`: a reader is never left to think that there were none.

**The first sentence of `summary`** claims no more than what is proven. K is the kernel, C the chain id, H the transaction hash, n the leg index:
- `proven_on_chain`: "Leg n of Accumulate transaction H ran on account K, chain C."
- the two other statuses: "NOT SHOWN: that anyone signed transaction H, or that Accumulate holds it. Leg n of the file's transaction with this hash ran on account K, chain C."
- for a leg that did not run, "did not run on account K, chain C, and can no longer run (reason)." stands in the place of "ran on account K, chain C."

This entry is one string, also where it has two full stops. A page or API that shows only one entry shows this one, whole. In `summary`, a name of `notShown` gives a line that begins with "Not shown:", and only what is relied on begins with "Trusted:".

| `trust` | Present when |
|---|---|
| `accumulate_consensus`, `release_list`, `target_chain_consensus` | always. The line for `release_list` names the list by its hash and says whose it is: the one in the verifier, or the one that the caller gave. It does not call the list published as long as the release account does not exist |
| `proof_systems` | `proven_on_chain`. The line says what is taken for true: nobody can forge a proof of SP1 **and** of RISC Zero (the two Groth16 circuits, the setups behind them, the curve BN254); the programs named in the release list do what their specification says; and the two verifying keys, which are built into the verifier and are **not** in the release list, are the right ones. It also says that the two stacks are two proof systems and not two programs: in one verifier they share the field and curve code and SHA-256. They are two implementations only together with the second verifier, in Go |
| `checked_by_contract` | the leg ran (7.3), or its payment is one of a batch (6.1b) |
| `proof_checked_by_contract` | the proof call is wrapped (6.2), or, in version 5, an earlier proof is behind the flags or rules of the record (6.1a) |
| `rules_not_examined` | the anchor's record is not normal (6.5a): Accumulate ran the block by rules that the release list does not name, or that the ledger does not name, or the results are missing, or the ledger held something that the program did not read. What the proof says of the execution then rests on those rules giving the parts that it read the same meaning. The record is the one directly after the event of the core, also for a leg that did not run. |
| `block_from_caller` | the caller vouches for one of the blocks |
| `accumulate_votes` | `approvers` has names. The line says that Accumulate's executor took and counted the votes by its own rules, that a page on another partition rests also on the validators of that partition and of the directory, and what annex B.4 assumes |
| `kernel_other_verifiers` | slots 2 to 9 in the state of W hold a verifier that is not ours: that party can also move this account. Only places whose address and code hash are both shown count. |

| `notShown` | Present when |
|---|---|
| `accumulate_not_proven`, `leg_time_unproven` | the status is not `proven_on_chain` |
| `verifier_not_in_release` | that status (6.5) |
| `release_list_older_than_block` | D is later than the list's `readAt` (section 5) |
| `finality_not_judged` | a finality addition could not be judged (9.1) |
| `authority_not_given` | the file has no `authority` addition |
| `authority_unverifiable` | it has one, and that does not show enough (9.6) |
| `slot_writer` | a slot of `expectedState` is `met` or `not_met`: which transaction of the block wrote it, and what it holds later |
| `rejections` | `approvers` has names: votes against, and signatures after the decision, are not named. A key is not a person |

`verifyingKeys` names the two keys by the hashes that their makers use: for SP1 the verifier hash, whose first 4 bytes are the selector of proof A; for RISC Zero the digest of the verifying key (`public-inputs.md` 2 and 3).

- `evidenceHash` and `evidenceSize` are those of the core, and `null` when the file was refused or too large before a core of the right shape was found. A core with too many nodes counts as not found, though its shape was right.
- `actionKey`, `outcome`, `effects` use the key names and encodings of `certen-exec-result/1`, so the writer compares them as bytes. The three are `null` together, unless checks 1 to 13 all passed. `outcome` is filled also when only a basis for a block, or something that the caller asked for, is missing. It then says what the file shows **if** its blocks are on the chain, and counts only with `verified`.
- `intentProven` is `null` when `outcome` is, **and when one of `blocks` has the basis `none`**: such a block, and all that it shows, may be made up. Else it says whether `outcome.authorization` is `proven_on_chain`. `require: proven` adds `not_proven` to the checks whenever `intentProven` is not `true`; a block without a basis still gives the name.
- `block` is the weakest of `blocks`: `none` before `caller` before `finality`, and the lowest level. Whenever `outcome` is `null` it is `none`, level 1.
- `blocks` stands in the order in which the checks first need each block, and a block is there once, with the role of its first use: `the deciding block`; for each state `the block of the state` and then `an end of the chain's epoch`, those of `before` first; `the kernel's creation`; `a CONTROL`, those of the core, then those of each state; for each state `a later run of the same hash`; `the run of afterTx`, that of the core, then those of the states; for each state `the first proof` of `later.proofs`; `the block of a records file`; `the first proof` of `authorization`, which is `the proof` in version 5; last `batch` (6.1b). It is empty when the file was refused or too large.
- `checks[].id` is one of: `format`, `release`, `intent`, `kernel`, `block`, `state`, `kernel_state`, `control_receipt`, `after_tx`, `epoch_ends`, `outcome`, `kernel_call`, `anchor_state`, `header_state`, `authorization`, `statement`, `groth16`, `headers`, `anchored`, `effects`, `finality`, `authority`, `slots`, `block_authentication`, `require`; for what ended the check, the name of the refusal (or `too_large`). One id can stand there more than once. Its `detail` is for people and not fixed.
- **An answer that is `refused` or `too_large`** says nothing about the leg. In it `actionKey`, `outcome`, `effects` and `intentProven` are `null`, `blocks` and `finality` are empty and `block` is `none`, level 1. `release`, `trust`, `notShown` and `checks` hold what the verifier had met by then: two verifiers need not agree on them.
- A verifier may also tell what the leg asks for, read from the payload that the index names, when that is `abi.encode(Call[])` in the one form that Solidity writes. It is no part of the answer that two verifiers have to share, no verdict depends on it, and it says what was asked, not what a called contract did.
- A verifier may also tell what the payment claims in field 4 of its header (`claims`): the text `certen-claims/1;` and canonical JSON, a Grant, a subject, a mandate, a policy hash. It reads them from the transaction whose hash the leg ran, so they were signed with it. Nobody's word is checked here, no verdict depends on it, and it is no part of the answer that two verifiers have to share. A text that begins with `certen-claims` in any case and is not that one spelling is told as unreadable, never as "no claims".
- A caller may ask for more: `require: ["proven" | "finality:2" | "finality:3" | "authority"]`. Missing is `unverifiable` with the name `not_proven`, `finality_level` or `authority`. Another word is no answer, never passed over. **Whoever pays, ships or books on the strength of an intent asks for `proven`.** **Stripping an addition therefore lowers the answer, never silently:** without finality the blocks are not authenticated, without the state a leg that did not run is not `verified`, and without `authority` the answer always says `approvers: not_shown`.

## 9. Additions

`authority`, `finality`, `state`, `records` and `slots` are keyed by `core`, the hash of the core. `control` and `hop` have no such key, as one file serves every core. The core's hash covers none of them, and the entry names the core only. That costs nothing: each proves itself against a block or by its proofs, so it does not matter who supplies it. **A false file says nothing about the core.** The verdict is about what was handed over: whoever gets `refused` for one of these files can ask for another copy.

### 9.1 `finality`
`{"block":<hash>,"core":<hash>,"evidence":<hex>,"format":"zkev-add/1","kind":"finality","level":2|3}`

One for each block of 1.1 that is shown to be final. `evidence` is a CFE1 container, judged by the existing finality registry against that block's (chain id, number, hash). Its kind, chain, level and block must match, else `refused{finality_invalid}`. A proof for a block on a fork names another hash and is refused there. A level other than 2 or 3 is refused, and so is evidence for a block that the answer does not rest on: these two are found without judging the evidence. A level the chain does not have is refused by the module.

**"I cannot judge" is not "it is false".** A verifier may lack the finality module, the pins for this chain, or the rule for this kind of evidence. Then the addition is neither counted nor refused: its block has no basis from it. If the caller names the block, that is the basis. If nobody does, the answer is `unverifiable{finality_not_judged}`, and another verifier may well say `verified`. In both cases `notShown` has `finality_not_judged`. The checks name it only when nobody else speaks for the block.
A module is asked with the evidence, the chain id, the number, the hash and the level, and has three answers: it holds, it does not, cannot judge.
One block may have several additions, with different levels. All that can be judged must hold, and the highest level counts.
A module also needs the **header** of the block, to bind the proof to it. A verifier takes it from the file. The file does not show the header of a CONTROL without its `control` addition: then its finality proof cannot be judged.
For each proof that holds, the answer says in `finality` and in `summary` what it rests on: for Ethereum Sepolia its sync committee; for level 2 of Base and Arbitrum Sepolia their one batch sender and Sepolia's sync committee; for level 3 their contracts on Sepolia, whoever can change them, and Sepolia's sync committee; for Adiri its committee, which is **one operator** on that test network.

### 9.2 `state`
`{"block":<header RLP>,"core":<hash>,"epochEnds":null|{"after":[header RLP],"before":[header RLP]},"format":"zkev-add/1","kind":"state","later":{"afterRun":Inclusion|null,"epochs":[Epoch],"legRun":Inclusion|null,"proofs":[{"adapter","event":Inclusion}]},"nodes":[]}`

`block` is the header of **W: any final block at or after D**. `nodes` are proofs under its state root. `later` shows what happened after D and up to W, and nothing else. Anyone can make such an addition, on any day, from an ordinary node. Two people get other additions and the same core. **One core can have several**, with different W. A verifier checks each one in the file: a false one is not excused by a true one.

**Only for a leg that did not run.** On a leg that ran it is `refused{addition_core}`.

Why a later block can speak for D: the facts needed only ever change one way, or leave an event.

| Fact at D | From W |
|---|---|
| the leg had not run | `used` is never cleared, so 0 at W means 0 at D. 1 at W: another verifier of the kernel used the same hash for something else, as a dead leg cannot run. `legRun` is that event |
| the kernel was there | not shown by W. `outcome.created` shows it |
| `afterTx` had run, or not | 0 at W: not at D. 1 at W: its one `Executed` event says when |
| epoch and verifier set | the epoch at W is a hash chain over all CONTROLs, so none can be left out, and their events say which came by D |
| the anchor's record | never deleted, written with its first event. None at W: none at D |
| the light client's headers | written once per height |

Checks, in this order. Section 8 says how they stand between the checks of the core:
1. W is D, or its number is above D's. Else `refused{state_before_block}`.
2. The kernel's code is the pinned runtime code with the two account ids in its immutable places (`kernel_code`). `epochs` continues the replay of 7.4 with every CONTROL after D up to W, and ends at the epoch and the four places of W. **Every event in `later` is after D and up to W.** Else `epoch_history`.
3. `used[kind, txHash]` is 0 and no later use is shown, or it is 1 and one is (`replay_slot_set`). This comes first, also before `state_events` below, but for one case: a `legRun` for a CONTROL leg is `state_events` whatever the slot says. The later use has another leaf than the leg: the leg itself running after D is `replay_slot_set` too. *Kind 1:* `legRun` is the kernel's `Executed` for this hash. *Kind 2:* the CONTROL under this hash is in `epochs`, its leaf is in its receipt, and `legRun` is `null`. Another hash or kind in `legRun`, or one for a CONTROL leg, is `state_events`.
4. `afterTx` not zero and the reason not `epoch_moved`: the slot `used[1, afterTx]` is 1 exactly when one of `outcome.afterRun` and `later.afterRun` is there. The first is by D. Both are the kernel's `Executed` for exactly that hash. Else `after_tx_unproven`. In every other case `later.afterRun` is `null`, else `state_events`: once the epoch has moved, a run of the earlier leg after D says nothing about this one, and a builder does not put it in. When the slot is not shown, the two runs are still opened and judged, and their number is not.
5. For each row of the release whose adapter is in S, in order, up to the row the core names: the anchor has no record of `txHash`, or the next element of `proofs` names this adapter and shows its first proof (6.5), else `proof_event_missing`. No element is left over (`state_events`); this last one is judged only when no slot of this state was missing so far. *Version 5:* the element is the event with `first` 1, else `state_events`. Two rows with one anchor have one element, that of the first of them. If the anchor is that of the row the core names, the core names the wrong row: `canonical_choice`. In version 5 this comes before the element is looked at, in version 4 after a good element. **A row whose fourth slot is not shown is passed over, and with it the next element of `proofs` when it names this row**: nothing is judged of the two, and the block of that event is not among `blocks`. **A record whose flag byte (A.6, byte 7 of the fourth slot) is not 1 is no record**, whatever its other slots hold and whether or not they are shown.
6. *`proven_on_chain`:* Order: the fourth slot of the record and the code are read, `anchor_code`, no record (`anchor_record`); then the other slots are read, three, and in version 5 the one with the time as well, and all are compared. The anchor has the release's code (`anchor_code`). Its record equals the statement: words 7, 9, 14, 3, 10, 11 and 12 (`anchor_record`). Flag bits 0 and 4 may be set in the record and not in word 12: the anchor adds them when a later proof has them. *Version 5:* flags and rules are compared with those in the event: bit 0 may have been added and bit 5 taken away, and the rules may be others only where bit 5 was taken away (6.1a).
7. *`proven_on_chain`:* **`anchored`.** The light client has the release's code (`light_client_code`) and holds at every named height the header that the steps lead to: hash, next validators hash, seconds and nanoseconds. No record: `header_anchored`. Another: `header_fork`. When a segment file is missing only the first part can be checked.
8. Every node was used (`node_unused`). A missing one is `unverifiable{state}`.

An event "after D and up to W" has a number between the two, or is in W itself. An event "by D" has a lower number, or is in D itself.

Slots (KS 1.2; annex A.6 has the bytes): epoch 1, verifiers 2 to 5, their code hashes 6 to 9, `used` at `keccak256(keccak256(kind, txHash), 12)`. Anchor record of `txHash` at `keccak256(txHash, 0)`, four slots. Light client record of height h at `keccak256(h, 3)`, three slots. Both contract layouts are confirmed with `forge inspect … storageLayout` on `dcce98ac`.

Reserved, refused as `addition_unknown` by this draft: `accumulate` (6.5), `outcome_proof` (Infrix).

### 9.3 `control`
`{"event":Inclusion of ControlApplied,"format":"zkev-add/1","kind":"control"}`

One for each element of `outcome.epochs` and of `later.epochs`, found by kernel and transaction hash. Checked after the history, in the order of the chain:
- the header has the number and the hash that the element names;
- the log at `logIndex` is `ControlApplied` of this kernel with this `txHash`, and its second data word is the epoch that the hash chain gives;
- the kernel's `VerifierAdded` and `VerifierRemoved` logs between the kernel's `ControlApplied` or `KernelCreated` before it in the same receipt (or the start of the receipt) and this log are exactly `changes`, in order. A change of the kernel's helper contracts is another event and is not in `changes`;
- last, the verifier that certified it, the third topic of `ControlApplied` (12 zero bytes, then the address), was in the set before the CONTROL. If the CONTROL removed a verifier, it is in the set after it too. The kernel does nothing else (7.4). Without the receipt neither is judged.

Each file is judged by itself first, in the order of the file: its event, its log, that no file before it is for the same CONTROL, the form of the changes in its receipt. Then the elements, in the order of the chain. Then a file that no element asks for.
Anything else is `refused{control_receipt}`, so is a second file for one CONTROL, and a file that no element asks for. For a leg that did not run, the last of these needs a `state` addition: without one the file may belong to a later CONTROL, and the answer is `unverifiable{state}`, which is there anyway: the file adds nothing to it. No file: `unverifiable{control_receipt_missing}`.

### 9.4 `records`
`{"block":<header RLP>,"core":<hash>,"format":"zkev-add/1","kind":"records","nodes":[]}`

The light client's records of the wrapped steps (6.4), in the state of any final block. The block must be authenticated (1.1). There may be several files; together they show every wrapped step, and where two show the same one both must agree. The account holds the release's code (`light_client_code`). A file shows a header when it has every node for the code and the header's three slots; a file that lacks one shows nothing of it. Every file shows at least one header of a wrapped step (`step_not_needed`, 6.4), and every node was used (`node_unused`). A leg that ran can have such files too: they are no `state` addition. The nodes that a file used for a header that it does not show whole do not count as used.

### 9.5 `hop`
`{"format":"zkev-add/1","from","kind":"hop","steps":[direct Step],"to"}`

For the wrapped step with the same `from` and `to`. `steps` holds one direct step or more. Each is checked as a step of the **update** path (6.4), also when the wrapped step is a backfill: any number of items from 1, and 480 bytes where the row has aggregate program ids. The first starts at the header before the wrapped step, each other one where the last ended (`step_chain_gap`), and the last header is the step's own: height, hash, next validators hash and time (`step_hop`). A wrapped step in a hop is `step_statement`.

A hop has no date and no author. Whoever has the proofs can make it, and any later prover can make them again from Accumulate's headers.

### 9.6 `authority`
Who approved the leg: the keys, on which page of which authority, and through which delegates. It is outside the core because it can be made later. Form, checks and reasons are in annex B; in short: accounts of Accumulate, each with its state and all its chains, under a state root that a proven header holds. The votes on the account of the payment lead to the pages, a page's main chain gives what it was at each vote, and each key's signature over this transaction is checked.

Only for a core with `proven_on_chain`, else `addition_core`; at most one in a file. The check stands after the finality proofs and before the blocks (section 8, after 14).
- **Refused** in this check refuses the file, as for every addition.
- **Unverifiable does not lower the verdict:** the outcome does not rest on who approved. `approvers` is then `not_shown`, `checks` has `authority` with the name, and `notShown` has `authority_unverifiable`. When a segment file of the core is missing, the check is not made and only `notShown` says so.
- `require: authority` is met only by names, else `unverifiable{authority}`.
- `approvers`: authorities ascending by URL; the signers in the order in which their counted votes came, only accepting ones. `key` is the hash that the page has, `type` Accumulate's name of the signature type (`ed25519`, `rcd1`, ...). A threshold of 0 is told as 1. The names stay when a block has no basis, as `outcome` does, and count only with `verified`.
- `summary` of a `verified` file has one line for each authority: "Approved by acc://…/book: page acc://…/book/2, version 2, 2 of the needed 2: ed25519 b7591d06…, ed25519 2144cf40…." A delegate stands with its own page in brackets.

### 9.7 Segment files
A segment is no addition: it is part of what the core names (6.4). It is handed over in `segments` of a `zkev-file/1`, or as a file of its own. Any copy will do. A lost one can be made again from the light client's logs and the input of its transactions.

### 9.8 `slots`
`{"accounts":[{"address","slots":[<32 bytes>]}],"core":<hash>,"format":"zkev-add/1","kind":"slots","nodes":[]}`

Storage slots of any accounts, by a proof from the state root of D. A customer who named slots that his payment must set checks them alone with it: what the outcome worker, the gateway or anybody else says of them does not count.
- **The block is D**, whose header is in the core. The addition names no block, no state root and **no value**, and nobody's expectation: the verifier computes each value, and only the caller knows what he expects.
- `accounts` ascend by address and `slots` inside an account ascend. None is there twice, there is one account at least, and each has one slot at least: else `format`. More than 1,024 slots are `too_large`. `nodes` is one set (2.2) for all of them: the nodes from the state root to each account, and from the storage root of each account that is there to each of its slots.
- Only for a leg that ran, else `addition_core`; at most one in a file, for all slots.
- Each slot is read on its own, in the order of the file. A slot, or an account, that is not there is **zero, by the proof that it is not there**. A missing node is no zero: the check `slots` is then `unverifiable{slot_nodes_missing}`, and nothing is said of the slots behind it. A changed node, a node of another block and one of another account have another hash, so that the right one is missing. A node or a value in no form is `refused{state_form}`. When none is missing, each node was used, else `refused{node_unused}`.
- **Unverifiable does not lower the verdict**, and neither does a value that nobody expects: the leg ran all the same. `outcome`, `effects` and `reason` never depend on this addition, unless it is refused.

The caller gives `expectedState`, a list of `{ account, slot, value }` with 20, 32 and 32 bytes as hex of either case. Another form is no answer (exit 3), as it says nothing about the file. The answer has one element for each, in his order, also when he asks for one slot twice:
- `met`: the slot holds `value`. `not_met`: it holds `found`.
- `not_shown`, with `why`: `not_given` (the addition does not name the slot, or there is none), `nodes_missing`, or `not_verified`. **Values count only with `verified`**: an answer that is `refused` or `unverifiable` for any reason, or that the results account takes back (`ENTRIES.md`), has `not_shown` everywhere.

What `met` says and what it does not:
- it is the state **after the whole block D**. Another transaction of the same block may have written the slot, before or after the leg. `notShown` has `slot_writer`, and `summary` says it;
- it is as final as D is, on the same basis (1.1, 9.1);
- it says nothing of any later block.

Whoever makes this addition needs a node that still has the state of D. The outcome worker makes it when it is asked for slots, and keeps it. It learns the accounts and slots, and never the values that are expected. `certen-verify` takes `--expect-slot ACCOUNT:SLOT:VALUE`.

## 10. Canonical choice, for builders

Two honest builders on different days must write the same core. Additions may differ. All reads are of blocks that end up final.

| Part | Choice |
|---|---|
| D | 7.3 and 7.4 |
| T | the time of Accumulate header N+1, where block N executed the transaction. A proven leg names that header in word 3 |
| `IntentProven` | 6.5: the row first, then the first event at or before D by (block, log position) on that anchor. Version 5, a leg that ran through adapter A: the first whose record is normal; through adapter C: the last before the run |
| Proof bytes | from that transaction if direct, else `wrapped` |
| `kernel.salt` | the first 32 bytes of the input to the deployer, in the transaction that made the kernel. If another contract called the deployer, a trace of that transaction shows the input. A writer who has neither holds the leg |
| `created`, `epochs`, `afterRun` | 7.4. The salt of an epoch is in the CONTROL's payload on Accumulate, or in the input of its transaction |
| Steps | 6.4 and C07 C7: one path of updates to the last one needed, one path for each named height that was backfilled, cut from the start. An `update` starts at the light client's `HeadUpdated` or `Checkpoint` directly before it in the order of the logs, a `backfill` at the height its event states |
| Transactions, receipts | the bytes in the block's tries |
| Node sets | 2.2 |
| Release | section 5 |
| Not in the core | who signed, finality, provider answers, wall-clock time, host names, anything a service decided |

**No state of D is needed.** The core is made of headers, transactions, receipts and logs, which ordinary nodes keep. For the `state` addition a builder takes the proof at the head, waits until that block is final, and takes another if it was replaced. A proof missed today can be made next year: this replaces the recorder of C07 draft 3. The same holds for a kernel found late, or a leg of last year.

## 11. Ways a file could pass and still be false

| # | Attack | What stops it |
|---|---|---|
| 1 | A made-up block with a made-up execution | 1.1: never `verified` without an authenticated D, and W |
| 2 | Parts of two intents, each valid | every part is tied to `leg.txHash` or the leaf: transaction, words 8 and 9, both events, the record, the used slot |
| 3 | Another leg of the same intent | the leaf holds chain, kernel, kind and payload; `legIndex` must match |
| 4 | A genuine block of another chain | finality pins name the chain; a caller's block names it; signed transactions carry it |
| 5 | Own light client, anchor or adapter with the right code | 5: addresses from the release only |
| 6 | Own kernel with a planted verifier | CREATE2 fixes the launch set; the log must name a release adapter; other verifiers are reported |
| 7 | Not executed, shown before the window closed | p and t are in the linked headers |
| 8 | Not executed, with an epoch that never existed | epoch history ends at the epoch of W |
| 8b | An event after D shown as before it, or the other way round, under a made-up header | 1.1: the block of every event must be authenticated |
| 8c | A state from before D, or of another chain | `state_before_block`; W must be authenticated |
| 8d | A leg shown as dead at a block where the kernel did not exist yet | `KernelCreated` by D |
| 8a | A leg written for a long dead epoch, decided in the past | 7.4: T. For a leg not proven on chain T is only stated: the answer says so |
| 9 | A later, weaker or stronger proof | first event by log order, the record in the state of W, all flags compared |
| 9b | A run of the other kind under the same hash, shown as the run of this leg, or as the reason for a set slot | 7.3, 9.2 check 3: event and slot are those of the kind |
| 9a | The verifier set after the CONTROL that killed the leg shown as the set of the leg, or a made-up history of sets | 7.4: the replay ends at the epoch and the slots of W, and every CONTROL shows its receipt from an authenticated block |
| 10 | `wrapped` used to hide a bad proof of the intent | wrapped only if the transaction is not direct. Not run: the records at W show that the contracts accepted it. Run: the kernel's log does |
| 10g | A leaf of another batch, or a section that the anchor never took | 6.1b: `IntentInBatch` names the section, and `BatchSectionAccepted` of the same anchor shows it |
| 10h | A batch proven from a header that is not on the chain | 6.1b: `steps` leads to it from the checkpoint |
| 10a | `wrapped` used to hide a bad step, or to jump over many | 6.4: the hop proves the whole way, and the light client holds the header |
| 10e | A hop or record for another step, or a made-up record | the hop starts and ends at the headers of the path; the block of the record must be authenticated |
| 10f | Another receipt for a CONTROL, or the changes in another order | 9.3: block, epoch and changes must be those of the core |
| 10b | A step left out, doubled, moved, or a cut in another place | 6.4: one path, one cut, every end needed |
| 10c | A missing file passed over | `unverifiable{segment_missing}`; stripping the files of a container lowers the answer |
| 10d | A step from the right header with another validator set | word 5 equals the header reached |
| 11 | Proof for a fork of Accumulate | `full` and `anchored` must agree |
| 12 | Old executor version, old statement | words 0, 1, 11 |
| 12a | A payment proven under rules that nobody examined, shown as an ordinary one | 6.5a: adapter A never took it; for a leg that did not run the answer says `rules_not_examined` |
| 12b | A proof made for other chains | word 5 is the hash of the list in the call, and this chain is on it |
| 13 | Executed leg shown as not executed | used slot at W, and D is past every chance to run |
| 13a | A made-up intent, run through an own verifier on a kernel with the URL of somebody else, handed over as "signed" | nothing stops the file: its outcome is true. The first sentence, `intentProven`, the exit code and `require: proven` say that no signature was shown |
| 14 | A finality proof for another block | bound to the hash of a block that the answer rests on |
| 14a | A storage slot said to hold what it does not, or said to be zero because a part of the proof was taken out | 9.8: the walk starts at the state root of D in the core, a value is computed and never read, and a missing node gives `not_shown` |
| 15 | Junk that changes the hash but not the meaning | one encoding, sorted and used nodes, no unknown keys. **Not complete:** see below |

Not stopped, and without effect on any fact: `accumulateReceipt` can be any path from `txHash` (6.5), `leg.time` of a leg not proven on chain can be any value that lets the same block decide (7.4), and a step can carry another valid proof of the same hop, or stand as a backfill where the light client took an update (6.4). Each gives another file with the same answer and another `evidenceHash`. So equal facts do not imply equal hashes: a hash names one core, and which one is canonical follows from section 10, not from `verified`.

Not stopped, because an offline verifier cannot see a log that the file leaves out: a leg that ran through adapter C has one anchor event for each proof of its statement, and the record of the anchor changes with each. A file may name any of them that 6.5a takes, so there are several `verified` files of one leg, with the same facts and trust lines and other values of `evidenceHash`. Section 10 asks the builder for the last one; that an earlier one was named cannot be told from the file.

Not stopped, and said in the answer: Accumulate's consensus or the target chain's consensus being wrong; a wrong release list; for a leg never proven on chain, whether Accumulate holds it (6.5); T (7.4).

## 12. Differences from the OV text

| OV | Here | Why |
|---|---|---|
| `zk` holds public values and proofs of the intent | not a field: they are the input of the transaction in `event` | one copy cannot differ from itself. The names `public_values_mismatch_between_stacks` and `program_id` stay for pairs of exported proof files (the `pair` vectors), `stack_missing` for these and for steps |
| State proof at D in the core | a `state` addition from any later block | C07 review 3, D5; lead decision. Writers get the same bytes, and nothing has to be caught live |
| `anchored` required for every core (DEC-OV1) | a check of the `state` addition | the same decision |
| Verdict at level 1 | `unverifiable` unless the caller names the blocks | OV-1-A2: otherwise a made-up block passes |
| First event over all anchors (C07: by block and log index) | by anchor; between anchors, by release row | the state proves which anchors hold a record, not in which order they got it |
| `finality` inside the file | an addition | C08, DESIGN 4 |
| `outcome` reserved for Infrix | the chain's outcome; Infrix is the reserved addition `outcome_proof` | C08 |
| Midnight legs | not in this version: `chain_not_in_release` | the authorisation part can be reused unchanged; a Midnight module needs its own deciding block |

## 13. Open

| Item | State |
|---|---|
| C07 draft 7, section 11 | taken in: items 1 to 24. For item 4, one finality addition stands for one block (lead decision). Item 24 is frozen |
| The release list on Accumulate | the form is approved; the account, its book and a reader for them come with C10. Until then the list has a date, and no proof of it |
| A hash used by D for something else | when another verifier used the leg's hash by D, the leg did not run and the replay slot is 1 at D. No core can show an outcome: `refused{replay_slot_set}`. Accepted by the lead: there is no entry, and the writer's state is `foreign_leaf` |
| The first entry of the account | **settled by the lead.** The first release of the list, `testnet-2026-12-19`, will be the first entry; the list has a second one, `testnet-2027-01-01`, since 30 December 2026. The `validFrom` of the first is before the account exists, and the first entry alone is excepted from the rule of one hour (section 5); as a later entry it would be void. Nothing was published before it, and it holds every row that an earlier draft had in a release of 2026-12-09, so nothing is withdrawn. A block before its `validFrom` is judged by it too, as it is the first of the list |
| V6 adapters (P_gov v2) | not in this format (VR-F36). A statement for them does not exist yet |
| Review 3, B7 | the effects format does not exist. This version answers `no_effect_declared`, `not_executed` or `unverifiable{effects_format}`, nothing else |
| Legs never proven on chain | `accumulateReceipt` reaches no signed header (6.5), and T is only stated. One addition with a signed header can close both |

## Annex A. Bytes

Everything here is the layout of other systems, as their pinned contracts and encoders have it. Numbers in words are big-endian. "Word" is 32 bytes; a shorter value in a word is padded with zeros on the left, unless the text says otherwise.

### A.1 Target chain
**RLP.** Strict: one item and nothing after it; a byte below 0x80 stands for itself and has no other form; a length up to 55 has the short form; a long length has no leading zero byte; no item runs past the end of the list that holds it. Lists are at most 64 deep. An integer has no leading zero byte, and zero is the empty string.

**Block header.** A list of 15 to 32 byte strings, none of them a list. Fields, from 0: 0 parent hash, 3 state root, 4 transactions root, 5 receipts root, each of 32 bytes; 8 number and 11 timestamp, integers below 2^64; 14 nonce, 8 bytes. The others are hashed and not read. The block's hash is the keccak-256 of the whole. Anything else is `header_rlp`.

**Tries.** The key in the transactions and receipts tries is the RLP of `index` as an integer; in the state trie keccak-256 of the address; in a storage trie keccak-256 of the slot as a word. A walk goes over the nibbles of the key, high nibble first. The root is found by its hash. A node is a list of 17 (branch: 16 children, then a value) or of 2 (path, then a value or a child). The first nibble of a path is 0 or 1 in an extension, 2 or 3 in a leaf; it is odd when the number of nibbles that follow is odd, and when it is even the second nibble is zero. A child is the hash of a node (32 bytes), a node itself (a list), or empty. An extension has at least one nibble. The walk proves that the key is **absent** when it comes to an empty child, to a leaf with another rest of the path, to an extension that leads elsewhere, to an empty value in a branch, or when the root is `keccak256(0x80)`. A node that is not in the file is missing, and any other form is wrong: in a state `state_form`, in a block `receipt` (there a missing node is `receipt` too). A walk judges what it meets: the form of the node, its path, the child that it follows and the value at which it ends. It does not judge the other children, nor the size of a node. In an account only the storage root and the code hash are read.

**Account.** A list of 4: nonce, balance, storage root, code hash (the last two of 32 bytes). **Slot.** The value is an RLP string of 1 to 32 bytes without a leading zero byte, padded to a word. An absent slot is zero, and so is every slot of an absent account.

**Transaction.** The first byte is at or above 0xc0: legacy, a list of 9: nonce, gas price, gas, `to`, value, `input`, v, r, s. Its chain id is (v - 35) / 2, rounded down, when v is at least 35, else it has none. (v, and a chain id in a list, are below 2^256.) Else the first byte is the type, and a list follows:

| Type | Fields | `chainId` | `to` | `input` |
|---|---|---|---|---|
| 1 | 11 | 0 | 4 | 6 |
| 2 | 12 | 0 | 5 | 7 |
| 4 | 13 | 0 | 5 | 7 |

The fields in this table are byte strings, not lists; else the transaction is `receipt`. Of any other type only the type and the hash are known: it has no chain id to compare, and no call in it is direct. The transaction's hash is the keccak-256 of the whole, with the type byte.

**Receipt.** The type byte, unless legacy, then a list of at least 4: 0 the status, which is `0x01`, 3 the logs. The type is that of the transaction. A log is a list of 3: address (20 bytes), topics (a list of 32-byte strings), data. Anything else is `receipt`.

### A.2 The Accumulate transaction
`uv` is an unsigned varint: 7 bits a byte, low bits first, the high bit set on all but the last byte, at most 10 bytes, below 2^64, no longer than needed. `LV(x)` is `uv(length) || x`, with a length below 2^24. Field numbers are `uv` too.
```
transaction = 01 LV(header) 02 LV(body)                  nothing after it
header      = fields n || value, n ascending from 1 to 8, each at most once but 7:
              01 LV(principal URL)       required, ASCII
              02 <32 bytes>              the initiator: no length before it, not all zero. It may be left out
              03 to 08: LV(not empty)
              The header is not 64 bytes long
body        = 01 05  02 LV(entry)  [ 04 01 ]             WriteData, with or without WriteToState
entry       = 01 03  ( 02 LV(item) ) one or more times   DoubleHash
```
- `entryHash = sha256(M)`, M the Merkle root over the SHA-256 of each item: a binary counter of pending perfect subtrees, `node = sha256(left || right)` without a prefix, folded at the end from the smallest up, the larger subtree on the left. For 1 item M is its hash; for 3 items `sha256(sha256(h1 || h2) || h3)`.
- `txHash = sha256( sha256(header) || sha256( sha256(rest) || entryHash ) )`, `rest` the bytes `01 05`, and `04 01` after them when they are there.
- `accumulateReceipt`: h begins as `txHash`; for each entry h becomes `sha256(h || hash)` when `right` is true, else `sha256(hash || h)`. The last h is `anchor`.

### A.3 The index and the leaf
Item 0 is `96 + 256 n` bytes: the ASCII text `CERTEN-KERNEL-INDEX`, padded with zeros on the **right** to a word; the word 1; the word n, 1 to 16; then 8 words for each leg:

| Word | Content | Rule |
|---|---|---|
| 0 | chain id | not zero |
| 1 | kernel | an address, not zero |
| 2 | kind | 1 or 2 |
| 3 | payload hash | |
| 4 | epoch | |
| 5 | notBefore | at or below notAfter |
| 6 | notAfter | below 2^64, at most 604,800 above notBefore |
| 7 | afterTx | zero for none |

No two legs have the same chain and kernel. A leg of kind 2 is the only one. Else `index_invalid`.

The **leaf** is the keccak-256 of 12 words: `keccak256("certen:kernel:v1")`, 1, chain id, kernel, account id, kind, payload hash, `txHash`, epoch, notBefore, notAfter, afterTx. The **account id** is the SHA-256 of the source URL without `acc://`.

### A.4 The grammar of an account URL
9 to 255 characters; `acc://`; a host of one or more labels of `a-z 0-9 -`, with one dot between two labels; then one or more times `/` and a segment of `a-z 0-9 - . _ ~ $ & + = : @`. No label and no segment is empty, and no segment is made of dots only.

### A.5 Calls and events
A selector or topic 0 is the keccak-256 of the signature: its first 4 bytes, or all. The ABI encoding is the canonical one: heads, then tails in order without a gap, offsets from the start of their tuple, lengths in words, and bytes padded with zeros to a word.

| Call | To |
|---|---|
| `proveIntent(bytes,bytes,bytes)` | the anchor: public values, proof A, proof B |
| `proveIntent(bytes,uint256[],bytes,bytes)` | the anchor of version 5: public values, chains, proof A, proof B |
| `proveBatch(bytes,uint256[],bytes,uint256,bytes,bytes)` | the anchor of version 5: public values, chains, sections, index, proof A, proof B (6.1b) |
| `recordLeaf(bytes,bytes,bytes32[],uint256)` | the same: section, leaf, path, on which side each hash of the path stands |
| `update(bytes,bytes,bytes)`, `backfill(bytes,bytes,bytes)` | the light client: the same three |
| `execute((uint32,bytes32,bytes32,uint64,uint64,bytes32),(address,uint256,bytes,uint256,bool)[],address,bytes)` | the kernel, kind 1 |
| `control((uint32,bytes32,bytes32,uint64,uint64,bytes32),(uint8,address,bytes32)[],bytes32,address,bytes)` | the kernel, kind 2. The third argument is the salt |

| Event | Topics after the first | Data, in words |
|---|---|---|
| `Executed(bytes32,bytes32,address)` | `txHash`, verifier | leaf |
| `ControlApplied(bytes32,bytes32,address,bytes32)` | `txHash`, verifier | leaf, new epoch |
| `KernelCreated(string,string,bytes32,bytes32)` | none | not read: the address fixes them |
| `VerifierAdded(address,bytes32)` | verifier | code hash. Exactly one word |
| `VerifierRemoved(address)` | verifier | none |
| `IntentProven(bytes32,bytes32,bytes32,uint64,uint64,uint32,uint32)` | `txHash`, statement word 7 | statement words 9, 3, 10, 12, 11. Exactly five |
| `IntentLedgerHeaders(bytes32,uint64,bytes32,uint64,bytes32)` | `txHash` | statement words 16, 15, 18, 17: height before hash. Exactly four |
| `IntentLedgerHeader(bytes32,uint64,bytes32,bool)` | `txHash` | version 5: statement words 16, 15, and `first`, 0 or 1. Exactly three |
| `BatchSectionAccepted(bytes32,bytes)` | `sectionHash` | the section: offset, length 416, 13 words. Exactly fifteen words |
| `IntentInBatch(bytes32,bytes32,bytes32,uint64)` | `txHash`, `sectionHash` | leaf words 5 and 6. Exactly two |
| `HeadUpdated(uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)` | height | for builders only: header hash, next validators hash, seconds, nanoseconds, two more |
| `HeaderBackfilled(uint64,uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)` | height, height it starts from | the same |

An address in a topic is in the low 20 bytes. The constructor of a kernel logs `VerifierAdded` for each launch verifier and then `KernelCreated`: these are no changes of a CONTROL in the same transaction (9.3).
CREATE2: the address is the low 20 bytes of `keccak256(0xff || deployer || salt || keccak256(creationCode || arguments))`, with the deployer and the creation code of the build and the salt of the core, the arguments being the ABI encoding of `(string,string,address[],bytes32[])`.

### A.6 Storage
`keccak256(a, b)` below is over two words. A slot key plus i is an addition modulo 2^256.

| Contract | Key | Word |
|---|---|---|
| kernel | 1 | epoch |
| | 2 to 5, 6 to 9 | the four verifiers (low 20 bytes), their code hashes. A free place: both zero |
| | `keccak256(keccak256(kind, txHash), 12)` | used: 1, else 0 |
| anchor | r = `keccak256(txHash, 0)` | statement word 7 |
| | r + 1 | statement word 9 |
| | r + 2 | statement word 14 |
| | r + 3 | packed, see below |
| | r + 4 | version 5: the seconds of the header of statement word 3, a number below 2^64 |
| light client | h = `keccak256(height, 3)` | header hash. Zero: no such header |
| | h + 1 | next validators hash |
| | h + 2 | packed, see below |

Packed words, by byte, 0 the highest:
- anchor, r + 3: byte 7 is 1 when there is a record; 8 to 11 executor version (version 5: version + 65536 * level); 12 to 15 flags; 16 to 23 statement word 10; 24 to 31 statement word 3. Bytes 0 to 6 are unused and not compared.
- light client, h + 2: 20 to 23 nanoseconds; 24 to 31 seconds. Bytes 0 to 19 are unused and not compared.

## Annex B. The addition `authority`
Checked by `packages/verify` (`src/zk/authority`). Rules of Accumulate's executor v2 are named as in LC `spec/SPEC-C-governance.md` (`C-n.m`). A step with a letter is one of B.2.

### B.1 Form
```
{ "accounts":[Account], "core":<hash>, "format":"zkev-add/1", "header":Header, "kind":"authority", "roots":[Root] }
Header  = { "appHash", "aunts":[4 hashes], "height":dec, "steps":[direct Step] }
Root    = { "account":n, "chain":text, "hash" }           // an entry of that chain of accounts[n]
Account = { "chains":[Chain], "e1", "e3", "path":[Hop], "root":n, "state":hex }
Hop     = { "hash", "right" }                             // right: this other hash stands on the right
Chain   = { "name", "nodes":[Node] }                      // from entry 0 to the end, nothing left out; empty: []
Node    = { "hash", "height" }                            // 2^height entries as one subtree; height 0 is one entry
        | { "data" }                                      // signature chain: the bytes of the message
        | { "body", "header", "signature":hex|null }      // main chain: the transaction
```
`root` = 0 is `header.appHash`; `root` = k > 0 is `roots[k-1]`. `account`, `root` and `height` of a node are JSON numbers; `header.height` is a decimal string. `roots[k-1].account` names an account whose own `root` is below k. `accounts` ascending by (`root`, URL in lower case), each pair once; the same principal or page twice, under two roots, is refused. At most one `authority` addition in a file. Only for a core with `proven_on_chain`, else `addition_core`. At most 256 accounts, 255 hops in a path and 65,536 nodes in all, else `unverifiable{too_large}`. H(a,b) = sha256(a || b). URLs are compared in lower case.

**Fold.** v := H(v, hash) when `right`, else H(hash, v).
**Chain.** Begin with count 0 and no slots. A node of height h (at most 62) needs count mod 2^h = 0. Its value is carried like an appended subtree: from k = h up, while slot k is taken: value := H(slot k, value), and slot k is free; then it is put into the free slot. count += 2^h. The anchor is the slots folded from the smallest up: a := slot, then a := H(slot, a); of an empty chain it is 32 zero bytes (SB B-6.2). So every entry has a fixed number, and what is not opened is seen. Else `authority_chain`.
The hash of `data` is its SHA-256; of a transaction it is H(sha256(header), sha256(body)). A body of type 5 (WriteData) hashes otherwise and never stands on a page: opened, it is `authority_chain`. `data` of 64 bytes is refused (`authority_chain`). `header` and `body` may have 64: a header with a principal of 29 characters and an initiator has. Accumulate puts one zero byte after a header or a body of exactly 64 bytes in a transaction that it makes itself (`adjust64`, executor v2: a payment of credits to a page of 62 characters has such a header) and hashes the 65 bytes. So a `header` or `body` of 65 bytes whose last is zero, and whose first 64 are strictly decoded, is read as those 64; its hash is that of all 65. No other byte may follow, and `data` is never padded. No inner node can pass for a transaction all the same: the closing fixes the count of the chain, the count fixes the shape of the tree, and so the place of each entry.

**Account.** e0 = sha256(state); e2: the anchors of `chains` in order, folded like a chain of so many entries; V = H(H(e0,e1),H(e2,e3)); `path` leads from V to `root`. Else `authority_state`. The way is folded as SB B-7 says, or, for a state tree of KourouPatch2, from the leaf sha256(0xFE, key, V) with branches sha256(0xFF, left, right), key = the hash of the URL in the tree (SB B-7.1); `path` has the branches only. Either may reach the root: nodes of 65 and of 64 bytes meet only in a collision.
The directions of `path` have to fit the key of the URL (SB B-7.1, B-7.5): from the root side there are rising heights h in 0..254 with `right` = bit h of the key. (As I-7 of STATEMENTS: this binds little alone, as heights are not hashed.)
`state` is Accumulate's strict encoding (SB 1, 8), of the type and URL that the check at hand asks for: 11 (data account), 9 (key page), 14 (partition ledger), 1 (anchors). Of 14 only fields 1 to 3 are read, of 1 fields 1, 2 and the URLs in 7; the rest must still be well formed. Else `authority_state`.

**The names of chains** are not hashed, so the list is fixed by rule and closed by the index chains:
| Account | Chains, exactly, in this order |
|---|---|
| 11, 9 | `main, main-index, signature, signature-index`, or these with `scratch, scratch-index` after `main-index` |
| `<P>/ledger` | `bpt, bpt-index, main, root, root-index`; from KourouPatch1 on these with `block-hash, block-hash-index` before `bpt`; from the first outcome on these with `outcome, outcome-index` after `main` as well |
| `<P>/anchors` | for each x: `anchor(x)-bpt, anchor(x)-bpt-index, anchor(x)-root, anchor(x)-root-index`; then `anchor-sequence, anchor-sequence-index, main, main-index, major-block, signature, signature-index`. x is `directory` on a block partition; on the directory it is each `bvn-x.acme` of field 7 and `directory`, ascending |

Another list, or a chain of these without an entry: `unverifiable{authority_chains_unknown}`. (Only `scratch`, `signature` and their index chains of 11 and 9 may be empty, both together.) `main` of a ledger and `major-block` of `anchors` have no index chain, so their size is not closed. Nothing is read from them, no root may name them, and as in every chain of 14 and 1 no node with bytes stands there.
**Closing.** For every pair X, X-index, whether it is used or not: entry 0 and the last entry of X-index are opened (a `hash` of height 0) and decode by the narrow rule SB B-5.32 to (source, block); opened entries rise in both; the last one has source = count of X - 1. An entry of `root-index` of a ledger has exactly the fields 1 (source, left out when 0), 3 (block) and 4 (time), as the executor writes it (`block_end.go`), and at most 18 bytes of content like the others; from KourouPatch1 on it may have field 6 (the executor's version) after them, and then at most 20. Else `authority_chain`. *Block of entry i* of X: that of the first index entry with source >= i. The one before it must be opened too, unless it is the first; else `authority_bytes_missing`.

### B.2 Checks, in this order
The check ends at its first finding.

1. **Form** (`authority_form`): the rules above on numbers and order, a second `authority` in the file.
2. **Header.** `steps`: one update path as in a hop (9.5; refusals `step_statement`, `step_chain_gap`, and those of 6.3), from any header that the core's paths reach, to `height`. Without steps, `height` is a header that the core's paths reach, or, for a payment that was proven in a batch (6.1b), word 3 of its statement: that header has the hash in word 4. No step begins at that one unless a path reaches it, as the statement does not name its next validators. `appHash` is field 10 of the 14 of that header (CometBFT): leaf = sha256(00 || 0a 20 || appHash), inner = sha256(01 || l || r); `aunts` from below: field 11 (right), 8-9 (left), 12-13 (right), 0-7 (left). Else `authority_header`.
3. **Networks.** The network of the core's row is on the list of B.4, else `unverifiable{authority_state_unproven}`.
4. **For k = 0, 1, ...**: root k, then the accounts with `root` = k in their order: names, chains, closing, state, path. Every root belongs to a partition: root 0 to that of the core's row. Root k > 0 is an opened entry (height 0) with this `hash` in this `chain` of its account, and that account is
   - `<P>/ledger`, type 14, P the partition of the root it stands under, `chain` = `bpt`: the root belongs to P. The block of the last entry of `bpt-index` is not above field 3 (`Index`) of the state; or
   - `<P>/anchors`, type 1, P likewise, `chain` = `anchor(x)-bpt`: the root belongs to x (`directory`: `dn.acme`; else `bvn-x.acme`). P or x is the directory.
   Anything else is `authority_root`. `<P>` is made from the partition by STATEMENTS 16.2. Under any root the accounts that a root names are only these two; all others are of type 11 or 9.
5. **Principal.** The account with the source URL (6.1), type 11; none: `authority_state`. N = word 3 - 1. `signature-index` has an opened entry with block N, else `authority_block`. Entry number *word 10* of `main` is `leg.txHash`, else `authority_transaction`. *The stretch:* the entries of `signature` from the `CreditPayment` with this `TxID` and `Initiator` true (none opened: `authority_start`) to the `source` of block N. All of it is opened (else `unverifiable{authority_bytes_missing}`), and each `data` is a message of type 6 or 7 or a signature of type 13, else `authority_chain`.
   *The votes* are those of type 13 in it with this `TxID`, no `Delegator`, and `Vote` accept. No vote of type 13 with this `TxID` and no `Delegator` at all: `authority_missing`. Some, and none accepts: `unverifiable{authority_none_accepted}`, as an account whose authorities are all disabled runs a transaction after a vote of any kind (C-1.24). Two of one `Authority`: `authority_twice`.
6. **For each vote, ascending by `Authority`:** step 7 for its Authority, Origin, Cause, and the empty way.
7. **Page P = Origin, for a book B and a way W** (the pages that B signs for, nearest first; at most 20). P is a page of B (`B/n`), else `authority_page`. The account P is in the file (else `authority_bytes_missing`), of type 9 (else `authority_page`).
   - a. *History.* `main` and `main-index` are opened whole (else `unverifiable{authority_history_missing}`). The replay (B.3) ends in `state`, but for credits, last use, block threshold and blacklist, else `authority_history`.
   - b. *Range.* In `signature`, the entry whose hash is that of `Cause` (none: `unverifiable{authority_cause_elsewhere}` when every entry of the chain is there by itself, else `authority_bytes_missing`), and the opened entries directly before it without a gap. Each `data` is a signature of type 13, a key signature, type 11 around one, or a message of type 6 or 7, else `authority_chain`. `Cause` itself given as a hash only: `authority_bytes_missing`.
   - c. *Votes for this transaction by the way W:* a vote of type 13 with this TxID and `Delegator` = [P] + W; or a key signature whose signer is P, whose wrappers from the inside out name W, and which verifies over **this** `txHash` (SPEC-C 2.3, `sigtypes`; no gate on the executor's version, as the chain shows that it was taken). All others are passed over. One that verifies only in the Merkle form, which does not sign the vote (C-2.27), is `unverifiable{authority_vote_unsigned}`. One whose signer and way fit and that the library cannot judge (`named:` in `sigtypes`) is `unverifiable{authority_vote_unjudged}`. `Cause` must be such a vote, else `authority_cause`.
   - d. *Page at a vote.* The states that P had in the vote's block: the last one of an earlier block, and those made in it. A key vote: those of version `SignerVersion` (none: `authority_version`) with an entry for the hash of its key; a delegate's vote: those with an entry for that `Authority`. None: `authority_key`. Two that differ in version: `unverifiable{authority_order}`. Two of one version: the later.
   - e. *Count* like the executor (C-3.18, C-3.20). The set begins empty. For each vote: when its page has another version than the set, the set is emptied. A vote belongs to the **number** of its entry on that page, by whichever of key and delegate it came; a second vote of one entry replaces the first and takes its place in time. All votes of a set have to stand on one state of the page: when an `updateKey` lies between two of them, or in the block of one so that the order is open, `unverifiable{authority_key_replaced}`, judged before the count, as `updateKey` can move the entries (C-1.9, C-1.15). Then, with a, r, all = accepting, rejecting, all votes and n = entries of the page: nothing while all < response threshold; else accept if a >= accept threshold (0 is 1); else reject if r >= reject threshold (0: the accept threshold); else abstain if a + n - all and r + n - all are both too few.
     A decision before `Cause` empties the set, as the executor does with each vote it sends, and counting goes on. At `Cause` the set decides *accept*, else `unverifiable{authority_threshold}`: what else empties a set (its expiry, a vote by another way, a decision of another page of the book) is not seen, so a count that does not come out says nothing against the file.
   - f. *Delegate:* step 7 for each counted accepting vote of type 13, in the order of the votes, with its Authority, Origin, Cause and its `Delegator` as the way. A rejecting one is counted and not followed.
8. Every account and root was used, else `authority_not_needed`.

### B.3 Replay of a page
Entry 0 makes it: `createIdentity` (its `KeyHash`) and `createKeyPage` (the key hashes of its `Keys`; the executor drops a `Delegate` there): version 1, accept 1; `createKeyBook` (its `PublicKeyHash`): version 1, accept **0**, which the executor leaves unset. 0 counts as 1 only in step 7e and in the answer; `syntheticCreateIdentity`: the account with this URL. Another beginning (genesis): `unverifiable{authority_history_missing}`.
`updateKeyPage`: its operations in order, then version + 1, by the table below. `updateKey`: the version stays, and from KourouPatch1 on it rises by one. The file does not say from which entry on: the opened whole chain and the version in the proven `state` do. n = that version - the version after the creation - the number of `updateKeyPage`; the last n `updateKey` raised it. n below 0 or above their number, or one block with an `updateKey` that raised it and one that did not: `authority_history`. `signature` of the node is the signature that began it: its metadata or Merkle hash is `Initiator` in `header`. Signer = this page: the entry with its key; else the entry that delegates to the signer's book. That entry gets the new key hash. No `signature` there: `authority_history_missing`; a wrong one: `authority_history`. An operation that Accumulate would refuse is `authority_history`. `syntheticDepositCredits` and `burnCredits` change nothing here. Any other type is `unverifiable{authority_history_missing}`: what it does to a page is not known here. An updateKeyPage or updateKey for another principal is `authority_history`. The block of a state is that of its entry in `main`.

| Operation (type) | What it does; what Accumulate would refuse is `authority_history` |
|---|---|
| update (1) | finds the old entry, by key hash if it has one and that is found, else by delegate; the new one, found likewise, must not be at another position. So an entry may get a delegate that another one has. It gets the new key hash and the new delegate, also none |
| remove (2) | finds the entry likewise and takes it out; not the last one of page 1. Each of the three thresholds above the number of entries becomes that number |
| add (3) | an entry that is not found likewise, not empty |
| setThreshold (4) | the accept threshold: 1 to the number of entries |
| updateAllowed (5) | nothing here |
| setRejectThreshold (6), setResponseThreshold (7) | below the number of entries |

An updateKey finds its entry as said, keeps the delegate, and the new hash must not be another entry's. A delegate is found by its URL; a page's URL counts as its book. The end fits `state` when version, the three thresholds and the entries (key hash, delegate) are the same, the entries in any order. A state with one key hash in two entries is `unverifiable{authority_key_twice}`: the executor's search picks one of them, and which is not known here.

### B.4 Why each value is what it is taken for
Under a state root there are also values that users had a part in, and the tree hashes neither a leaf's key nor its depth. So a path alone shows nothing, and the check never takes the end of a path for more than its opened content shows. A node counts as the value of account A only if its first element is the hash of bytes *in the file* that strictly decode as an account of the asked type with the URL A, its chain list is the fixed one, and all its index chains close. That nothing but an account can have this form was examined for the core's own statement (STATEMENTS 3.4, residuals 2 and 9, two reviews): transactions, messages and data entries of executor v2 cannot. An old entry type of executor v1 can. So the check holds **only for networks where that is excluded**. The list has one line, Kermit (`DevNet.*`): genesis at an executor v2, no imported history (`KERMIT-EXECUTOR-SCAN.md`). Every other network is `authority_state_unproven` until it has been examined.

Every place where a path ends:
| Value | Why it can be nothing else |
|---|---|
| `appHash` | fixed place 10 of 14, fixed depth, under a header hash that the core or a step proves |
| state root in `<P>/ledger` `bpt` | the account as said above; URL and type are the partition's own, which no user can create or write. The chain is at its fixed place, and entry and count are closed by `bpt-index`. The executor writes there only its own state root at the start of a block (SB B-9.2) |
| state root in `anchor(x)-bpt` | likewise; written only when an anchor of x was accepted (SB B-9.20 to B-9.22). A sum over chains (`-root`) is not a state root and stands at another fixed place |
| entry of a main chain | opened: header and body decode strictly and the hash is computed. The closed count fixes its place, so it is no inner node. The executor appends only what ran (SB B-6.20) |
| entry of a signature chain | opened: strictly decoded message, hash computed. It means: taken by this account, no more. Which transaction it is for is in `TxID`, or is checked by the key's signature |
| index entry | the narrow decoder; a random value passes below 2^-100 (SB B-5.32) |
| entry of `root-index` | fields 1, 3, 4, and 6 from KourouPatch1 on, and no other, at most 18 bytes (20 with field 6): at least 11 zero bytes after the 0x20, and the two to four field numbers at their places. A random value passes below 2^-100 here too. Nothing is read from it but that it closes `root` |
| a `hash` or subtree that is not opened | nothing is concluded from it but its size, and the size is closed by the index chain, but for `main` of a ledger and `major-block` of `anchors`, of which nothing is concluded |
| `e1`, `e3` | nothing is ever read from them |

What remains an assumption, and is said in `trust`:
- *The chain lists.* No hash shows the names. Residual 2 of STATEMENTS 3.4 examined data accounts, with the two lists. Pages meet its premise (`main` is never empty, no entry is chosen freely); 4 chains read as 6 and 6 read as 4 both fail at the first or last index entry. For the ledgers and `anchors`: when the real list is the fixed one, other contents need a collision of SHA-256; for another real list nothing was examined. The evidence for Kermit: the lists and anchors of all eight accounts of its four partitions, read on 2026-12-24, give exactly the value in the node's own receipt (test "the chains of the system accounts of Kermit").
- *The root an account stands under.* A ledger's `bpt` and an `anchors` account hold older and foreign roots under the present one, and neither depth nor heights are hashed. So one long `path` can run through them, and `root` says where the way was said to begin, no more: the account may be an older view, or of another partition. An older view is harmless: the principal's must hold block N, a page's the deciding vote with all changes before it, and chains only grow. For another partition the assumption is **one URL, one partition**. No rule asks for the partition of a data account or page; only `<P>/ledger` and `<P>/anchors` are tied to one, by their own URL.

### B.5 Rules of reading
1. A vote *suggest* (3) stands only on the signature chain (C-3.17): passed over, not counted in `all`; as `Cause` it is `authority_cause`.
2. Every opened node is strictly decoded where its chain is folded, used or not. `data` is a message 6 or 7, or a signature 11, 13 or one of the nine key types; the first bytes `01 06` and `01 07` are read as messages. Else, and for a node form in the wrong chain (`data` outside `signature`; a transaction outside `main`; either in accounts 14 and 1), `authority_chain`. The limits of steps 5 and step 7b come there.
3. Strict: the decoded value encodes to the same bytes at every depth (but for the one zero byte after 64 in a `header` or `body`, 9.6); URLs by SB B-2.3, TxIDs by B-2.8 (no escape, user info or query).
4. `root` numbers and their order, `roots[k].account`, a height above 62, the count of aunts and a second `authority` are judged in step 1. The order of URLs and a URL twice under one root, when the state is decoded: `authority_form` too.
5. Within an account: state decodes, type (`authority_state`); order of URLs; chain names (`authority_chains_unknown`); then each chain, fold and decode (`authority_chain`); closing; then directions and fold of the path (`authority_state`).
6. `too_large` counts for the whole file, as for every `nodes`. The builder never writes such an addition.
7. A segment file of the core is missing: the check is not made, `notShown` has `authority_unverifiable`.
8. A first step that does not begin at a reached header, a gap, or an end other than `header.height`: `step_chain_gap`. Steps to a height that is reached anyway are allowed.
9. Step 5: the start is the lowest such payment at or below `source`. Entry word 10 of `main` inside a subtree: `authority_transaction`. No opened entry of block N: `authority_block`.
10. step 7c, typedData: the transaction is `intent.transaction`; the network's name is the part of the row's chain ID before the last dot.
11. `approvers` stand only when `outcome` is not null. Else `notShown` has `authority_unverifiable`, and neither `accumulate_votes` nor `rejections` is there.
12. `signature` of a transaction node is not null and the body is no updateKey, or it does not decode strictly: `authority_chain`.
13. `Cause` stands twice on the opened part: the first one counts.
14. A way of more than 20 pages: `authority_page`. So is an Origin that is no `B/n`, thus also a lite identity.
15. Entry 0 of a page is one of the four creations, but makes another page: `authority_history`.
16. `roots`: `chain` is no chain of the account, or no opened entry of it has the hash: `authority_root`.
