# zkev/1: evidence for one leg of a kernel intent

Draft 2, 2026-12-19, for hostile review. Draft 2 takes in F1, F4 and M5 of `evidence/C07/REVIEW-DESIGN-1.md`. F2, F3, F5 to F8, M1, M2, M4 are open here until C07 draft 2 gives the wording (section 13). Programme VR, child C08, phase OV-1. Nothing here is frozen.
Law: VR `DESIGN.md` 3, 4, 6, 7; `children/C08`; OV runbook OV-1; lead decisions on C07 C5, C6, C9.
Sources: LC = accumulate-zk-lightclient `dcce98ac`, KS = certen-contracts `b8a2b693` (`kernel-spec/`), ST = LC `spec/STATEMENTS.md`, SB = LC `spec/SPEC-B-accumulate.md`.
Companions: `public-inputs.md` (both proof systems), `zkev1.schema.json`, `release.schema.json`, `refusals.json` (the names), `REFUSALS.md` (the same, as a table).

## 1. What the file answers

For one leg, named by its **action key** (chain id, kernel, kind, Accumulate transaction hash, leg index):

1. **Authorised.** Accumulate's consensus executed the transaction under the account's own authority.
2. **Bound.** The transaction names this kernel, on this chain, with this payload.
3. **Outcome.** Either the kernel executed the leg, or no execution is possible any more. There is no outcome "refused".
4. **Where.** The deciding block, and how that block is known to be on the real chain.

**Rule: nothing in the file is believed.** Each field is *recomputed* (R), compared with a *pinned* release value (P), *proven* (Z: zero-knowledge proof, M: Merkle proof to a block header), or is a *selector* (S: it only says what to check, and a wrong value makes a check fail). Section 4 gives the letter for each field.

### 1.1 One header is not a chain

Anyone can write a block header, a state and a receipt that agree with each other. So a core alone never gives `verified`. The deciding block must be **authenticated** in one of two ways:

- `finality`: a finality addition (section 9) at level 2 or 3, judged by the existing finality modules against their pins. These name the chain, so this also proves which chain the block is from.
- `caller`: the caller passes `trustedBlock {chainId, hash}`, which it got elsewhere. The outcome writer passes the block its independent providers agree on. A person can copy the hash from any explorer.

Without either, the answer is `unverifiable{block_authentication}`, with all other checks listed. This closes C07 risk 3.

## 2. Files

| Format | Content |
|---|---|
| `zkev/1` | the **core**. `evidenceHash = sha256(core bytes)`. Never changes once written |
| `zkev-add/1` | one addition, keyed by the core hash. Append-only. Never changes the core hash |
| `zkev-file/1` | `{"additions":[…],"core":{…},"format":"zkev-file/1"}`, for handing over. `additions` ascend by (kind, level) without repeats |

A verifier accepts a bare core or a `zkev-file/1`. The hash is always over the canonical bytes of the core object.

### 2.1 Canonical bytes
The encoding of `certen-exec-result/1` (midnight-attestor `pkg/canon`): UTF-8 JSON, keys sorted by code point, no white space, no floats, no duplicate key.
- Integers that always fit 32 bits (`kind`, `legIndex`, `index`, `logIndex`, `level`) are JSON numbers, without sign, fraction or exponent.
- Chain ids, heights and other wide integers are decimal strings without leading zeros (`"0"` is zero).
- Bytes are lowercase `0x` hex with an even number of digits; empty is `"0x"`.
- Strings hold printable ASCII only (0x20 to 0x7e), and none needs an escape except `"` and `\`.
- **Every key is always present.** `null` is allowed only where the schema says so, and section 4 ties it to a checked fact. Unknown and missing keys are refused.

A reader re-encodes what it read and refuses the file (`format`) if one byte differs. Limits: file 64 MiB, 4,096 header steps, 8,192 nodes per set, 65,536 bytes per node. A file over a limit is `refused{too_large}`.

### 2.2 Proof node sets
A `nodes` array holds Merkle-Patricia nodes (RLP), **strictly ascending by keccak-256, unique, and each one used** by a walk this document requires. An extra node is `refused{node_unused}`. A missing one is `unverifiable` with the name of the fact it was needed for. Nodes shorter than 32 bytes live inside their parent and are not listed. The root node is always listed.
So for a given block and set of facts there is exactly one array.

## 3. Shape of the core

```
{ "format": "zkev/1",
  "release": { "id", "sha256" },
  "leg": { "chainId", "kernel", "kind", "legIndex", "txHash" },
  "intent": { "transaction" },
  "kernel": { "creationHash", "principalUrl", "controlUrl", "launchVerifiers": [], "launchCodeHashes": [] },
  "authorization": {
     "status": "proven_on_chain" | "not_proven_on_chain" | "verifier_not_in_release",
     "adapter", "anchor", "lightClient",            // null unless proven
     "event": Inclusion | null,                     // the first IntentProven on that anchor
     "steps": [ Step ],                             // P_step chain, ascending by "to"
     "accumulateReceipt": Receipt | null },         // in the other two cases
  "outcome": {
     "status": "executed" | "not_executed",
     "reason": null | "epoch_moved" | "after_tx_unused" | "window_passed",
     "block": <header RLP>,                         // the deciding block D
     "parent": <header RLP> | null,                 // not executed
     "event": Inclusion | null,                     // Executed or ControlApplied
     "epochs": [ { "salt", "txHash" } ],            // not executed: every CONTROL of this kernel up to D
     "predecessor": { "transaction", "accumulateReceipt" } | null },
  "state": { "nodes": [] } | null }

Inclusion = { "header", "index", "logIndex", "nodes" }
Step      = { "kind": "direct", "from", "to", "programA", "programB", "proofA", "proofB", "publicValues" }
          | { "kind": "wrapped", "from", "to" }
Receipt   = { "anchor", "entries": [ { "hash", "right" } ] }
```

The file holds no derived value: no leaf, slot key, account state or block number. The transaction and the receipt are the values at `index` in the two tries, and the proof of the intent is the input of that transaction (6.2). The verifier derives them all, so there is nothing to disagree with.

## 4. Fields

| Field | Check |
|---|---|
| `release.id`, `release.sha256` | P: equal to a release in the verifier's own list, and that release is in force at D (section 5) |
| `leg.*` | S, then R: must equal what `intent.transaction` says at `legIndex` |
| `intent.transaction` | R: decodes strictly and hashes to `leg.txHash` |
| `kernel.creationHash` | P: a kernel build of the release |
| `kernel.*Url`, `launch*` | R: with the pinned creation code they give the address `leg.kernel` |
| `authorization.status` | M: the verifier set and the anchor's record say which (6.5) |
| `authorization.adapter`, `anchor`, `lightClient` | P: one deployment of the release, all three from the same row |
| `Inclusion` | M: transaction and receipt at `index` under the header's roots. `logIndex` counts inside this receipt, from 0 |
| the proof of the intent, `steps` | Z |
| `step.from`, `step.to` | S for `direct` (must equal the public values), M for `wrapped` |
| `accumulateReceipt` | R to its own `anchor`, and **that anchor is not proven** (section 6.5) |
| `outcome.status`, `reason` | M: section 7 |
| `outcome.block`, `parent` | R: `parent` hashes to D's parent hash. D itself: section 1.1 |
| `outcome.epochs` | R: a hash chain from zero to the epoch in the state of D |
| `outcome.predecessor` | R: hashes to the leg's `afterTx`. `null` is a statement that is not proven (section 7.4) |
| `state.nodes` | M under D's state root, and for `epoch_moved` also under its parent's (6.5). `null` means the builder could not get them: `unverifiable{state}` |

## 5. Release list

`{"format":"certen-release-list/1","releases":[…]}` (schema `release.schema.json`), embedded in the verifier. Nothing a file says about a release is believed. A caller may pass another list only by name (`trustedRelease`); the answer then says so.

- `sha256` of a release is over the canonical bytes of that release object.
- **In force (C07 C9).** The release whose `validFrom` is the latest at or before D's timestamp. Two releases never share a `validFrom`. Another one is `refused{release_not_in_force}`.
- **A release must be published before its `validFrom`.** Otherwise entries already written would change their evidence. The generator refuses a `validFrom` in the past, except for the first release.
- **A release is cumulative.** It lists every deployment still accepted, of every generation. Leaving one out withdraws it from `validFrom` on.
- A deployment row holds: chain id, partition, `chainIdHash`, adapter, anchor, light client and both proof verifiers (address and runtime code hash), program ids for intent, step and aggregate, allowed executor versions, required flags, lowest header height, and the **checkpoint**: height, header hash, next validators hash, seconds, nanoseconds.
- **The checkpoint is always the light client's own first header**, in every release. A release must not move it up: a first proof may name any header the light client ever accepted, however old (`CertenAnchorZKV4.sol:214`), and a header below a raised checkpoint could never be reached. The price is a longer step chain: about 5 steps a day, 2 KB each. The generator takes the value from the contract's constants, so the plan cannot set it.
- A leg run through a verifier that the release does not list (another verifier such as V1, the v2 and v3 adapters) still has a true outcome: `verifier_not_in_release` (6.5). Its authorisation is not judged.
- Evidence names no address that the release does not hold. **The right code at another address is refused** (`adapter_not_in_release`, `anchor_not_in_release`, `light_client_not_in_release`): the wiring between the three is in constructor values, so equal code says nothing about what it trusts.
- A kernel build holds creation code, runtime code, deployer, salt and the places of the two account ids. Two are listed: the release build, and the build of the test kernel `0xe20a…74f9` (same source, other compiler settings and salt).
- `effectAsserter` is `null` until DESIGN 7 is built.

## 6. Authorisation

### 6.1 The statement
The public values are 608 bytes, 19 words (ST 17.2, 17.6).

| Word | Must be | Refusal |
|---|---|---|
| 0 | `sha256("ZKLC/P_intent/v4")` | `statement_id` (`statement_version` if it is the id of v1, v2 or v3) |
| 1 | 4 | `guest_version` |
| 2 | the row's `chainIdHash` | `chain_id_hash` |
| 3 | base header height H: below 2^64, at least the row's lowest height | `header_height` |
| 4 | base header hash | section 6.4 |
| 5 | `leg.chainId` | `statement_chain` |
| 6 | the row's anchor address, left padded | `statement_anchor` |
| 7 | `sha256` of the source URL text, with `acc://` | `statement_account` |
| 8 | `leg.txHash` | `statement_tx` |
| 9 | entry hash of the items | `leaf_mismatch` |
| 10 | below 2^64 | `statement_range` |
| 11 | an allowed executor version | `executor_version` |
| 12 | no bit outside 29; all required flags, and always bits 2 and 3 (12) | `flags_unknown`, `flags_required` |
| 13 | zero | `statement_range` |
| 14 | `sha256` of the source URL text without `acc://` | `statement_account` |
| 15, 16 and 17, 18 | hash and height of the two ledger headers, heights below 2^64 | `header_height`, section 6.4 |

The **source URL** is `principalUrl` for kind 1 and `controlUrl` for kind 2. It must be, byte for byte, the principal in the transaction header (`kernel_source`).

### 6.2 Direct or wrapped (C07 C6)
A proof call is **direct** when all of this holds for the transaction that emitted the event:
- its envelope is legacy, type 1, 2 or 4, and `to` is the anchor (or the light client, for a header);
- its input is exactly the canonical ABI encoding of `proveIntent(bytes,bytes,bytes)` (or `update` or `backfill`, same arguments): offsets 0x60 and the next two in order, zero padding, nothing after;
- public values are 608 (512) bytes, proof A is 356, proof B is 260.

Otherwise it is **wrapped**. The length rule matters: both contracts ignore bytes after a proof, so a longer proof is accepted on chain and would otherwise block the entry.

The verifier decides this from the transaction. A core has no field for it, so it cannot claim the wrong one.

- *Direct:* the public values and proofs are the arguments. The two events must say the same as the public values (`intent_proven_log`); word 8 is judged by the table in 6.1 (`statement_tx`).
- *Wrapped:* there are no proof bytes that can be checked. The words are rebuilt: 3, 7, 8, 9, 10, 11, 12 from `IntentProven`; 15 to 18 from `IntentLedgerHeaders`; 4 from the light client's record at word 3; 14 from the anchor's record; 0, 1, 2, 5, 6, 13 are fixed by the anchor's code and row. All checks of 6.1 and 6.4 run on them. What vouches for the proof is then the anchor's code, so the answer carries the trust line `proof_checked_by_contract`.

A wrapped core can be `verified` only because D is authenticated (1.1). Without that, anyone could invent one.

### 6.3 Groth16
Both stacks, over the same public values, as `public-inputs.md` says. There is one copy of the public values, so the two stacks cannot differ. Order: `stack_missing` (a proof is `null`), `program_id`, `trailing_bytes` or `proof_length`, `selector`, `exit_code`, `vk_root`, `groth16_a`, `groth16_b`.
A coordinate at or above P, a point off the curve and a G2 point outside the subgroup are `groth16_a` or `groth16_b`. A proof byte string is not unique (Groth16 proofs can be re-randomised), so nothing may be keyed on it.

### 6.4 Headers: two checks, both required (DEC-OV1)
Three heights are named: H (word 3), and the two ledger headers (words 16, 18).

**`full`.** `steps` is the set of hops from the row's checkpoint to each named height, strictly ascending by `to`, each `to` once, each hop needed.
- `from` is the checkpoint height or the `to` of an earlier step, else `refused{step_chain_gap}`.
- Direct: 512 bytes (else `public_values_length`), word 0 `sha256("ZKLC/P_step/v3")`, word 1 is 3, word 2 the `chainIdHash`, words 3 to 7 equal the stored start (height, hash, next validators hash, seconds, nanoseconds), word 8 above word 3, time strictly later, word 15 at least 1 and all numbers inside their widths (heights and seconds 64 bits, nanoseconds below 10^9). Both proofs verify under the step program ids. Words 8 to 12 become the new stored header. A wrong value is `refused{step_statement}`.
- Wrapped: start and end come from the light client's records in D's state. Trust line `header_checked_by_contract`.
- A named height no step reaches, and that is not the checkpoint: `unverifiable{header_full}`.
- 480 bytes is a `P_agg` statement (ST 15): word 0 `sha256("ZKLC/P_agg/v1")`, word 1 is 1, no word 15, the aggregate program ids. Only for a row that has them: the light client of BVN1 does, those of BVN2 and BVN3 do not.

**`anchored`.** In D's state the light client's record at each named height, and at the end of each wrapped step, holds that hash. No record: `refused{header_anchored}`. Missing nodes: `unverifiable{header_anchored}`.

Both must give the same hash and the same time at each height, and equal words 4, 15, 17. A difference between the two modes is `refused{header_fork}`. A difference from the statement is `refused{header_hash}`.

**Time rule (D-8).** `notAfter <= seconds of header H + 7 days`, else `refused{time_rule}`.

**Who signed first.** The rule for the canonical hop is C07 C7: each height is stored once per light client (`update` goes above the head, `backfill` never overwrites), so its event is unique. The file does not prove that a direct step's bytes are those of that event. Another valid proof of the same hop would give another core hash, never another truth.

### 6.5 Which anchor, and when there is none
- *Executed:* the adapter is the `verifier` in the kernel's log. In the release: `proven_on_chain`. Not in the release: `verifier_not_in_release`.
- *Not executed:* the release adapters in the kernel's verifier set **during the leg's epoch**, in the order of the release rows. That set is fixed between two CONTROLs.
  - Reason `epoch_moved`: the CONTROL in D may have changed the set, so it is read in the state of D's **parent**, where the epoch must be the leg's. No kernel code there and epoch 0: the launch set. Another epoch there means that the leg's epoch began and ended inside D. No block's end state shows its set: `unverifiable{verifier_set}`.
  - Otherwise the epoch is still the leg's at D, or the kernel never had it by D: the set at D (the launch set, if the kernel has no code at D).
  - No release adapter in that set: `verifier_not_in_release`.
- For each such adapter, the anchor's record of `txHash` in D's state says whether it was proven at or before D. None: `not_proven_on_chain`. Otherwise the first such row is the one to show; another is `refused{canonical_choice}`. Its `event` is the first on that anchor. **An `IntentProven` after D is ignored (C07 C5)**: D's state cannot show it.
- *First event.* The anchor emits `IntentLedgerHeaders` directly after the first `IntentProven` for a hash and never again. So the next log must be that event for the same hash; otherwise `refused{intent_proven_log}`.
- *What is not proven:* that the header of `event` is on D's chain, when it is another block. Nothing rests on it. The record in D's state is what shows the proof was accepted, and the record and the event must agree.
- The anchor's record must equal the statement: words 7, 9, 14, 3, 10, 11, and word 12 (`anchor_record`). Flag bits 0 and 4 may be set in the record and not in word 12: the anchor adds them when a later proof has them.
- *Not proven:* the state shows a zero record for every release anchor concerned. It speaks of those anchors only. If the set also held a verifier outside the release, the trust line `kernel_other_verifiers` says so.
- *Verifier not in the release:* no anchor part. `adapter`, `anchor`, `lightClient` and `event` are `null`, `steps` is `[]`, `accumulateReceipt` is present. The outcome is checked in full: the kernel's log, its state and the leaf. Nothing is said about the proof, and the answer carries the trust line `verifier_not_in_release`. The address of the verifier is in the kernel's log.
- A status that the chain contradicts is `refused{authorization_status}`.

**Open, stated:** for a leg never proven on chain, `accumulateReceipt` ends at a root that no signed header in the file covers. It proves nothing about Accumulate, and the answer says so (`accumulate_not_proven`). The outcome does not need it: the chain shows that the leg did not run and cannot run. An addition that carries a signed header and a receipt to it can close this; its name `accumulate` is reserved.

## 7. Outcome

### 7.1 The leg
`intent.transaction` is the binary Accumulate transaction, read by the strict decoder of SB 1.3 and 3: header (fields 1 to 8 in order, principal required, not 64 bytes), body `WriteData` with a `DoubleHash` entry, no `Scratch`. Else `intent_encoding`. `txHash = sha256(sha256(header) || sha256(sha256(body without entry) || entryHash))`.
Item 0 is the index (LC `DerivationV1.sol`, `legCount` and `find`). The leg at `legIndex` must have the action key's chain, kernel and kind, and item `legIndex + 1` must hash (keccak-256) to its payload hash. The number of items is one more than the number of legs. For an executed leg with status `proven_on_chain` the adapter opened every item, so every item must match its leg and none may be 64 bytes long (`item_64_bytes`). Another verifier need not have done that. The **leaf** is recomputed as `DerivationV1.derive` does.

### 7.2 The kernel
- Address: CREATE2 with the pinned deployer, salt 0 and `keccak256(creationCode || abi.encode(principalUrl, controlUrl, launchVerifiers, launchCodeHashes))`. URLs obey the kernel's grammar (KS 1.1). Else `kernel_address`.
- State at D: the code hash equals the pinned runtime code with the two account ids put in its immutable places. Else `refused{kernel_code}`.
- No account, or no code, is allowed only for `not_executed`, and is proven by an exclusion proof. Then all slots are zero.

Slots read at D (KS 1.2): epoch (1), verifiers (2 to 5), `used[kind, txHash]`, and `used[1, afterTx]` when `afterTx` is not zero. LC contracts: anchor record of `txHash` at `keccak256(txHash || 0)`, four slots, in each release anchor concerned; light client record of height h at `keccak256(h || 3)`, three slots, for every height section 6.4 names. Both layouts are confirmed with `forge inspect … storageLayout` on `dcce98ac`. Code hashes of the anchor and light client that are used equal the release (`anchor_code`, `light_client_code`).

### 7.3 Executed
D is the block of the log. `event.header` equals `block`, else `event_block`. The log's address is the kernel; topic 0 is `Executed(bytes32,bytes32,address)` for kind 1 or `ControlApplied(bytes32,bytes32,address,bytes32)` for kind 2; topic 1 is `txHash`; data word 0 is the leaf; topic 2 is the adapter. Else `executed_log`. Receipt status is 1. `used[kind, txHash]` is 1 at D (`replay_slot_unset`). D's timestamp is inside the leg's window (`window_rule`). If the epoch at D is still the leg's, the adapter must be in slots 2 to 5 (`adapter_not_in_kernel`); if a CONTROL in the same block moved it, the kernel's own code did that check. `reason`, `parent`, `predecessor` are `null`, `epochs` is `[]`.
If the transaction's envelope carries a chain id, it equals `leg.chainId` (`transaction_chain`); the same for `authorization.event`.

### 7.4 Not executed
`used[kind, txHash]` is 0 at D (`replay_slot_set`). Let t be D's timestamp, p its parent's, and the **epoch history** the list e0 = 0, e(i+1) = `keccak256(e(i), salt, txHash)` over `outcome.epochs`. Its last value must be the epoch in D's state (`epoch_history`). So the history is complete: nothing can be left out.

| Reason | True when |
|---|---|
| `epoch_moved` | the leg's epoch is in the history and is not the last; D holds the `ControlApplied` (`outcome.event`) whose new epoch is the one directly after it |
| `after_tx_unused` | `afterTx` is not zero, the predecessor qualifies, `used[1, afterTx]` is 0 at D, and p <= predecessor's `notAfter` < t |
| `window_passed` | p <= `notAfter` < t |

If the stated reason is not true: `refused{outcome_reason}`. **Lowest block wins; on a tie epoch, then predecessor, then window.** So the verifier also refuses (`canonical_choice`):
- `after_tx_unused` or `window_passed` when the leg's epoch is in the history but not last (it moved at or before D);
- `window_passed` when a qualifying predecessor is unused at D and its `notAfter` < t;
- `epoch_moved` or `after_tx_unused` when the leg's `notAfter` < p (the window closed in an earlier block), and `epoch_moved` when a qualifying unused predecessor's `notAfter` < p.

Comparisons of time use "<" as written: D is the first block past x exactly when p <= x < t.

A leg whose epoch is **not in the history** has an epoch the kernel does not have yet. That is not `epoch_moved` (C07 C3). It ends by window or predecessor.

*Predecessor.* It qualifies when its transaction is an EXECUTE intent on this kernel's principal account with a leg for this chain and kernel. That it was on the account's main chain in time (C07 C4) is **not proven** here. `null` with a non-zero `afterTx` says it does not exist or does not qualify; also not proven. Either way only the choice between two true reasons depends on it, and the answer carries the trust line `predecessor_unproven`.

`event` is `null` except for `epoch_moved`. `parent` is never `null`.

### 7.5 Effects
`no_effect_declared` for an executed leg, `not_executed` otherwise. If the release names an asserter and a call in the payload targets it, this version answers `unverifiable{effects_format}`: it never says "no effect" when there is one.

## 8. Order of checks and the answer

The first failure in this order names the reason, so that all implementations agree:
1. `too_large`, `format` 2. additions name this core (`addition_core`) and are known (`addition_unknown`) 3. release, chain 4. intent and leg (7.1) 5. kernel address and source 6. D's header, `parent`, release in force 7. state: kernel code and slots 8. outcome (7.3, 7.4) 9. adapter, anchor, light client: release, kernel set, code 10. anchor code, event, light client code and records, event against statement, anchor record 11. statement words in order 12. proof A, proof B 13. steps in order, then `full`, `anchored`, `header_fork`, `header_hash`, `time_rule` 14. `node_unused` 15. effects 16. additions 17. `block_authentication`.

An `unverifiable` is recorded and checking goes on where it can. The top answer is `refused` if any check refused, else `unverifiable` if any is (the first in order), else `verified`. A crash or an internal error is never an answer: it must not exit as `verified` (exit codes: 0 verified, 1 refused, 2 unverifiable, 3 no answer).

```
{ "verdict": "verified" | "refused" | "unverifiable", "reason": null | name, "detail": text,
  "evidenceHash", "evidenceSize", "release": { "id", "sha256", "source": "embedded" | "caller" },
  "actionKey": { "chainId", "kernel", "kind", "legIndex", "txHash" },
  "outcome": { "status", "reason", "block": { "hash", "number", "timestamp" }, "transaction", "leaf", "authorization" } | null,
  "effects": { "declaration", "verdict", "which", "why" } | null,
  "block": { "basis": "finality" | "caller" | "none", "level": 1 | 2 | 3 },
  "approvers": "not_shown" | { … },
  "checks": [ { "id", "verdict", "reason", "detail" } ],
  "trust": [ name ], "summary": [ plain sentences ] }
```

- `actionKey`, `outcome`, `effects` use the key names and encodings of `certen-exec-result/1`, so the writer compares them as bytes. `outcome` is `null` unless checks 1 to 15 all passed; it is then filled also when only `block_authentication` is missing.
- `trust` always holds `accumulate_consensus`, `release_list`, `target_chain_consensus`, plus the lines named above, plus `block_from_caller` when the basis is `caller`, and `kernel_other_verifiers` when slots 2 to 5 hold an address that is not a release adapter: that party can also move this account.
- A caller may ask for more: `require: ["finality:2" | "finality:3" | "authority"]`. Missing is `unverifiable{finality_level}` or `unverifiable{authority}`. **Stripping an addition therefore lowers the answer, never silently:** without finality the block is not authenticated, and without `authority` the answer always says `approvers: not_shown`.

## 9. Additions

`{"core":<hash>,"evidence":<hex>,"format":"zkev-add/1","kind":"finality","level":2|3}`

`evidence` is a CFE1 container, judged by the existing finality registry against D's (chain id, number, hash). Its kind, chain, level and block must match, else `refused{finality_invalid}`. A proof for a block on a fork names another hash and is refused there. A level the chain does not have is refused. Older events in the file (`IntentProven`, headers) need no finality of their own: their effect is in D's state.

Reserved, refused as `addition_unknown` by this draft: `authority` (who approved, C08 WP1; outside the core because signatures can be added later), `accumulate` (6.5), `outcome_proof` (Infrix).

## 10. Canonical choice, for builders

Two honest builders on different days must write the same bytes. All reads are of blocks that end up final.

| Part | Choice |
|---|---|
| D | 7.3 and 7.4 |
| `IntentProven` | first at or before D by (block, log position), 6.5 |
| Proof bytes | from that transaction if direct, else `wrapped` |
| Steps | for each named height its one event, then back by `from` to the checkpoint. `from` of a wrapped `update` is the head before it (the event before it) |
| Transactions, receipts | the bytes in the block's tries |
| Node sets | 2.2 |
| Release | section 5 |
| Not in the core | who signed, finality, provider answers, wall-clock time, host names, anything a service decided |

**State proofs are needed at exactly D**, and for `epoch_moved` at its parent too (the kernel's account and slots 1 to 5). Public nodes serve them for a short time only (measured 2026-12-19, see the report): the newest block only on Adiri, between 100 and 1,000 blocks on Arbitrum Sepolia and Sepolia, under 10,000 on Base Sepolia. So a builder takes them when D appears, before D is final, and keeps them; or it needs an archive node.

## 11. Ways a file could pass and still be false

| # | Attack | What stops it |
|---|---|---|
| 1 | A made-up block with a made-up execution | 1.1: never `verified` without an authenticated D |
| 2 | Parts of two intents, each valid | every part is tied to `leg.txHash` or the leaf: transaction, words 8 and 9, both events, both records, the used slot |
| 3 | Another leg of the same intent | the leaf holds chain, kernel, kind and payload; `legIndex` must match |
| 4 | A genuine block of another chain | finality pins name the chain; a caller's block names it; signed transactions carry it |
| 5 | Own light client, anchor or adapter with the right code | 5: addresses from the release only |
| 6 | Own kernel with a planted verifier | CREATE2 fixes the launch set; the log must name a release adapter; other verifiers are reported |
| 7 | Not executed, shown before the window closed | p and t are in the linked headers |
| 8 | Not executed, with an epoch that never existed | epoch history ends at the proven epoch |
| 9 | A later, weaker or stronger proof | first event by log order, D's state, all flags compared |
| 9a | The verifier set after the CONTROL that killed the leg shown as the set of the leg | 6.5: the state of the parent, whose epoch must be the leg's |
| 10 | `wrapped` used to hide a bad proof | wrapped only if the transaction is not direct; the record in D's state shows the contract accepted it |
| 11 | Proof for a fork of Accumulate | `full` and `anchored` must agree |
| 12 | Old executor version, old statement | words 0, 1, 11 |
| 13 | Executed leg shown as not executed | used slot at D, and D is past every chance to run |
| 14 | A finality proof for another block | bound to D's hash |
| 15 | Junk that changes the hash but not the meaning | one encoding, sorted and used nodes, no unknown keys. **Not complete:** see below |

Not stopped, and without effect on any fact: the header of `authorization.event`, when it is not D, can be altered or made up around the same transaction and receipt (6.5). `accumulateReceipt` can be any path from `txHash` (6.5), and a step can carry another valid proof of the same hop (6.4). Each gives another file with the same answer and another `evidenceHash`. So equal facts do not imply equal hashes: a hash names one file, and which file is the canonical one follows from section 10, not from `verified`.

Not stopped, and said in the answer: Accumulate's consensus or the target chain's consensus being wrong; a wrong release list; for a leg never proven on chain, whether Accumulate holds it (6.5); whether the predecessor landed in time (7.4).

## 12. Differences from the OV text

| OV | Here | Why |
|---|---|---|
| `zk` holds public values and proofs of the intent | not a field: they are the input of the transaction in `event` | one copy cannot differ from itself. The names `public_values_mismatch_between_stacks`, `program_id` and `stack_missing` stay, for steps and for pairs of exported proof files (the `pair` vectors) |
| Verdict at level 1 | `unverifiable` unless the caller names the block | OV-1-A2: otherwise a made-up block passes |
| First event over all anchors (C07: by block and log index) | by anchor; between anchors, by release row | D's state proves which anchors hold a record, not in which order they got it |
| `finality` inside the file | an addition | C08, DESIGN 4 |
| `outcome` reserved for Infrix | the chain's outcome; Infrix is the reserved addition `outcome_proof` | C08 |
| Midnight legs | not in this version: `chain_not_in_release` | the authorisation part can be reused unchanged; a Midnight module needs its own deciding block |

## 13. Open until C07 draft 2

These rules are not final, and no outcome vector may be frozen on them. Draft 2 of the C07 design will end with a list "changes for ZKEV1".

| Review item | What is open here |
|---|---|
| F2 | 6.5 filters by the release (address). Whether the code hash must also match for the filter, and the order between anchors, is C07's word. This draft takes the order of the release rows |
| F3 | 7.4 accepts `after_tx_unused` although a verifier outside the release could still run the predecessor under another leaf. The same trick leaves a leg whose hash is used with another leaf: neither outcome of section 7 is true then, and the file is refused |
| F5 | D can lie before the leg existed, and before the first release. Then `release_not_in_force`. A floor for D changes 7.4 (p and t) and 6.5 (the parent of D no longer shows the leg's epoch) |
| F6 | section 10: who keeps the state proofs |
| F7 | 7.5: a slot value at the end of D is not the leg's own effect |
| F8 | 7.4: that a predecessor did not land is not proven, and the block time that counts (header N+1) is not named |
| M1, M2 | C07 copies 6.2 and "at D" from here |
| M4 | section 5 has the rule that a release is published before its `validFrom`. The age limit of a list is the writer's |
