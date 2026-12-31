# Changelog — @certen.io/proof-verify

## 0.9.2 — the Midnight attestors' release of 31 December 2026 (unreleased; tag verify-v0.9.2 publishes it)

- **Update if you check Midnight payments. An older version refuses every write-back entry that names the attestors' new release**, with `release:parse: unknown field "batch"`
  (0.8.0 to 0.9.1) or `"statementV5"` (0.7.0). Nothing is wrong with the payment or its entry: this version verifies it.
- **There are two releases of the attestors now, and an entry is checked with the one that it names** (`core.attestors.release`): give `verifyMidnightEntry` that file and its SHA-256.
  - `12a5e26f5de6598e16debbeeea8e0a841cb7af74671ce685811d9e22b1d41ca8`: every entry that was signed before 31 December 2026, 02:30 UTC.
  - `c88629070db17e1956a7ca6afbd270f7be65125f909fe9bed7e38f0c525451c5`: the entries that were signed since. A payment from before that time can have a second entry that names it; both are good, each with its own release.
  The second is the first with statement version 5 and shared proofs beside version 4: same attestors, same record id. An entry with the other release is refused as `entry`, a file that does not have the sum you gave as `release:sha256`.
- **A payment that was proven together with others.** The new release allows one proof for many payments. `verifyMidnightEntry` checks such an entry whole, as the attestors' own verifier does: the proofs over the public
  values of the shared proof, that the payment is in it, the rules, the headers against the bundles. A second header at one height is the new refusal `header_fork`. A release that does not allow shared proofs refuses them.
  What no file can show stands in `authorization.detail`: whether the header where the shared proof begins was recent enough when the attestors signed, and still under the partition's newest validators.

## 0.9.1 — the release that begins on 1 January 2027 at 18:00 UTC (unreleased; tag verify-v0.9.1 publishes it)

- **Update before 1 January 2027, 18:00 UTC. An older version refuses the `zkev/1` file of every payment that is decided from then on**, with `release_unknown`, whatever the account's verifiers are. Such a file names the
  release `testnet-2027-01-01`, and the list in 0.9.0 and before does not have it. Nothing is wrong with the payment or its file: this version verifies it. Files of payments decided before that time are judged as before.
- The release list that this package carries has that second release. It keeps every verifier of the first one, and has two of statement version 5 (`payments` and `control`) beside them for each partition on each chain,
  for Accumulate's update KourouPatch2. The first release is unchanged.
- The list was read on 30 December 2026. So the answer on a payment decided between the reading of the old list and that of this one no longer has `release_list_older_than_block` under `notShown`.

## 0.9.0 — who else had to approve a payment (unreleased; tag verify-v0.9.0 publishes it)

- **The signatures of a Grant.** `verifyGrantEnvelope` says whether enough of the grantor's officers signed a Grant, as Accumulate counts them. An officer counts by a key on the grantor's page or through
  a key book that the page names as a delegate (`delegators` in the signature). `counted` shows entries and keys, because one key behind two entries counts twice. `countGrantSigners` gives the same count
  before anybody signs, and `verifyPrincipalEnvelope` judges registrations and mandates too. You give the key pages as they stood when the Grant was written: `notVerified` says that nobody checks them here.
- **A page's response threshold counts for every signer** (`responseThreshold` in the pages you give), as at Accumulate, not only when somebody signs as a delegate: one of two signatures no longer passes on a page that
  asks for two responses. A delegate is the same book however the page capitalises it, and two that differ by capitals alone are `chain_snapshot_malformed`.
- **Who approved a payment that was proven in a batch** can be shown under the header of the block after the payment, without steps to it: the proof of the batch names that header (`spec/ZKEV1.md` B.2, step 2).
- What is refused before signing says which it is: an authority that is missing from the transaction, or one that was not asked for.
- **Who else had to approve.** A payment can name further approvers in its header. The hash covered them, and the answer never said so. `furtherApprovers` and `summary` name each one now, with the page that the evidence
  shows its approval by, or that it shows none. Names that cannot be read are said to be there.

## 0.8.2 — what the payment claims, and who paid (unreleased; tag verify-v0.8.2 publishes it)

### Added
- **What the payment claims.** The answer on a `zkev/1` file has `claims`: the Grant, the subject, the mandate and the policy hash that the payer signed with the payment, and `summary` says that nobody checked
  them here. An order of the legs can stand before the claims, and `claims.order` names it. The verdict does not depend on it.
- **Who paid.** `account` in the answer on a `zkev/1` file is the Accumulate account that signed the payment, read from the signed transaction.
- **How many legs the payment has.** `instruction.legCount`: a file shows one of them.

## 0.8.1 (unreleased; tag verify-v0.8.1 publishes it)

Update from every earlier version that reads `zkev/1`: see the first line under Security.

### Security
- **A false file could write on the screen of its reader.** It was refused, with exit code 1, but the reason held text of the file with its line ends and terminal codes, so it could clear the screen and
  print a verdict of its own. The reason quotes such text now, and every line of `summary` and of `certen-verify` is one line of printable ASCII. `detail` can still be long: treat it as text, not as markup.
- A made-up file with a very large account value and many storage slots kept the caller busy for minutes to hours. Each value is read once now.

### Added
- **What was asked for.** The answer on a `zkev/1` file has `instruction`: the chain by name, and every call with its target, value and, for the three common token functions, payee and amount. `certen-verify` prints it, with the
  transaction to look up in a block explorer, the name of the chain, and that it is a test network. The verdict does not depend on it.
- When blocks need your word, all of them are named at once, each with the option to give. A refusal says what it means for the reader. Times have a date.
- The README begins with how to check a file, and `spec/ZKEV1.md`, `spec/ENTRIES.md` and `spec/REFUSALS.md` are in the package.

### Fixed
- A made-up file with very large trie nodes and many storage slots kept the caller busy for minutes to hours. Each node is read once now. No verdict changes.

## 0.8.0 — evidence of payments that statement version 5 proves (unreleased; tag verify-v0.8.0 publishes it)

### Added
- **Payments that statement version 5 proves**, as all are from Accumulate's KourouPatch1 and 2 on (`spec/ZKEV1.md` 5.1, 6.1a, 6.5a). A deployment in the release list can be for version 5: it names the
  adapter's role (`payments` or `control`) and the pairs of Accumulate version and level whose rules were examined. Files of version 4 are judged as before. The list in this package has no deployment for
  version 5 yet. New refusals `adapter_role` and `unknown_fields`, and the trust line `rules_not_examined`. Midnight entries (`certen.zkev.mn/1`) know version 5
  too, by the optional `statementV5` of an attestor release; a release without it answers as before.
  A release whose two programs are the same one is refused, and so is one where version 5 names a program of version 4.
  The release list for `zkev/1` is held to the same, and a row for version 5 needs a lowest height and an anchor that is not its light client.

### Changed
- The routing table of a network with one partition (one route of length 0) is read as Accumulate reads it: every account is there. It was refused.
- Ready for Accumulate's KourouPatch1: `updateKey` raises the version of its page, the ledger of a partition has chains for block hashes and outcomes, and its root index names the executor's version. Histories from before the patch read as before. The state tree of KourouPatch2, whose hashes carry a tag, is read in `zkev/1` files. In proof v2 documents it is not, and they are refused there.
- An evidence file for `zkev/1` is taken with at most 4,096 steps and 64 `records` files (`spec/ZKEV1.md` 2.1). One above that is `unverifiable` with `too_large`: it says nothing about the payment. This is counted before any proof is
  checked. A file at the limit can still take some 20 minutes: see the README for servers.
- `spec/ZKEV1.md` gives one order for all checks (section 8), so that two verifiers name the same first fault. 39 files with two faults, shared with the verifier in Go, are vectors here (`test/fixtures/zk-order`).

### Fixed
Found by comparing with a second verifier, written in Go from the specification. No file that is right gets another answer.
- **0.7.0 called some incomplete files false.** For a payment that did not run, when the file lacked a part of the state that shows whether an earlier adapter had a proof, and had the event of that proof, the answer was `refused` with
  `proof_event_missing`. Nothing in such a file is wrong; it is `unverifiable` with `state` now. If 0.7.0 refused a file with that name, ask this version again.
- **0.7.0 could say `verified` of a file that names the wrong adapter**, when an earlier adapter of the release had the same anchor (version 4). Only a made-up block shows two first proofs of one anchor, so the caller had to vouch for that
  block. It is `refused` with `canonical_choice` now. The release list inside the package has one adapter for each anchor on each chain, so nobody who used it could be hit: only a caller with a release list of his own,
  with two adapters of version 4 on one anchor. If that is you, judge the files of payments that did not run again with this version. Everybody else only updates.
- A history that the kernel's contract cannot have is `refused`. Some of these were passed over, and a file about a kernel without any verifier could be `verified`. Only a made-up block can show such a thing, so the caller had to vouch for it.
  `epoch_history`: a launch set that is not one to four verifiers, each with a code hash; one twice; the zero address or the kernel itself as a verifier, or removing the zero address; the code hash of an address without code; more than
  four changes in one CONTROL; a CONTROL that leaves no verifier. `control_receipt`: a CONTROL certified by a verifier that the kernel did not have, or by one that is gone after a removal. `spec/ZKEV1.md` 7.4 and 9.3 list what is judged.
- `require: ['proven']` adds `not_proven` to the checks also when the outcome is open. The verdict is the same.
- For a leg that ran, a wrong `authorization.status` is named after the faults of its event, as section 8 has it. The verdict is the same, `refused`.

## 0.7.0 — evidence files of kernel accounts (`zkev/1`), and the program `certen-verify` (unreleased; tag verify-v0.7.0 publishes it)

0.6.0 does not know these files. It never calls one verified, but its answer (`verifyProofDocument`: `failed`; `verifyPortable`: an unknown format) reads like a bad proof and only means an old package.

### Security
- `npm audit` names axios 0.27.2 below `accumulate-sdk-opendlt` in an install of this package. Nothing here uses it: only the API clients of accumulate-sdk-opendlt do, and this package takes only its encoding and
  its hashes. A program of yours that uses those clients itself is exposed; an `overrides` entry for axios in your own package.json changes that.
- `verifySigningData` refuses an answer whose `hash_to_sign` and `data_for_signature` differ. It checked the first, and a caller that signed the second signed something unchecked.

### Added
- `withoutSlots`: a summary without the lines that say what a storage slot holds.
- `zkevEntry(bytes)` reads the transaction hash, the data account and the items of the entry in an evidence file. It checks nothing: ask it only about a file that `verifyZkevFile` verified.
- `verifyZkevFile(bytes, options)` judges an evidence file of format `zkev/1` (`spec/ZKEV1.md`): both zero-knowledge proofs (SP1 and RISC Zero), the
  kernel's address and release, the run on the target chain or the proof that the leg can never run, and the finality of the blocks. No network.
- `certen-verify FILE` does the same on a command line, for these files and for proof v2 documents and bundles. Exit 0 verified, 1 refused,
  2 not established, 3 no answer, 4 outcome verified but nobody showed that the intent was signed, 5 outcome verified but not the storage slots that you expect.
  A proof v2 document whose walk throws a named state (a signature, a role, a fold that does not hold) is refused with that state, as in Go; a document
  without its bundle's execution, or with page chains not captured, is not established (exit 2). Only a bundle with its document and execution verifies.
- `readLegEntry`, `correctionChain`, `standingOf` and `withStanding` read the entries of a leg on the results account, `certen-exec-result/1` and `certen-exec-correction/1`
  (`spec/ENTRIES.md`), follow its corrections to the end, and refuse a file whose outcome was corrected later (`outcome_corrected`). An account that was given and does not answer is `unverifiable` (`standing_not_known`, `no_entry`). `certen-verify` reads no account, and says that it does not know.
- **Who approved.** A file can have an `authority` addition (`spec/ZKEV1.md` 9.6 and annex B). Then `approvers` names the keys, the page of each authority with its version and threshold, and the
  delegates, all checked here from the bytes of Accumulate; `summary` has a line for each authority in a verified file only (`withoutApproval` takes them out for a caller who does not count one), `trust` says what this rests on. `require: ['authority']` asks for it. An addition
  that shows too little leaves `approvers: 'not_shown'` and the verdict as it is; a wrong one refuses the file.
- **Storage slots.** A file can have a `slots` addition (`spec/ZKEV1.md` 9.8): the proof of storage slots after the block in which the leg ran. Give what you expect as `expectedState: [{ account, slot, value }]`, or
  `--expect-slot ACCOUNT:SLOT:VALUE` on the command line; the answer says `met`, `not_met` with the value `found`, or `not_shown` with the reason, and never takes a missing proof for zero. The verdict does not depend
  on it. `slotsMet` tells whether all are met, and `certen-verify` ends with 5 when the outcome is verified and one is not.
- A key page made by `createKeyPage` does not have the delegate that the transaction names beside a key, as Accumulate's executor makes it. The history of such a page was refused before.
- So was the history of a page with a transaction whose header or body has exactly 64 bytes, to which Accumulate adds a zero byte: a page with a URL of 62 characters that got credits.
- `isZkev` tells the two kinds of file apart.
- `verifyMidnightEntry(entry, releaseFile, options)` judges the write-back entry of a Midnight payment (`certen-exec-result/1`, module `mn`) offline, with
  the verdicts and refusal names of the Go reference (midnight-attestor `pkg/zkevmn`): the authorization from both proofs and header bundles, the
  execution as attested by a threshold of the release's attestors. `MIDNIGHT_ENTRY_REFUSALS` lists the names of the
  Go module's own list, in its order, the thirteen light-client `header:` rules included. An option the function does not have is refused as `options:unknown`.
- `verifySigningData` with `dataEntry` checks the hashes, the vote and the signer of a data entry that is no CERTEN intent and that the caller reads itself.
- `verifySigningData` matches a `create_key_book` operation: the ADI as principal, exactly the book and the first key asked for, and no authority besides.

Known limits: who approved is shown only when the file has an `authority` addition for it. An effect declaration cannot be read yet and gives `effects_format`.

### Changed
- The built-in finality pins extend the Sepolia sync-committee ledger from the root pin (period 1378) to period 1445, one entry per period, each
  committee proven by the signatures of the one before it (VR-F50). Sepolia finality, and the L1 finality under Base Sepolia and Arbitrum
  Sepolia, is judged again for blocks after 2026-12-18T09:31Z (until the end of period 1509, 2027-03-04T15:04Z, without a further extension). `PINS_SHA256`
  is now `ffa70d97...e976` (was `9f4fc10f...d1cf`, which this file extends: the root and every other value are unchanged). Upkeep is one command,
  `npm run pins:extend-sepolia` (`tools/finality-pins/README.md`).
- The finality pins know the two dispute-game implementations that Base Sepolia registered on 2026-11-04 (`0x4234216f...50af`) and 2026-12-05
  (`0xbd53275a...ea19`), so Base Sepolia finality (level 3) is judged again. Their code is that of the pinned build of base/contracts v8.4.0 but for
  the three program hashes. `PINS_SHA256` is now `c490f470...c10f`. The next rotation: `node tools/finality-pins/extend-base-game.mjs`.

## 0.6.0 — shielded Midnight transfers: component 5 verified, and a shielded leg checked before signing (unreleased; tag verify-v0.6.0 publishes it)

New exported API, so a minor release. Phase B of the Midnight executor: a version 2 CERTEN account pays a shielded coin of a shielded token to
a user's shielded address with `executeShielded`. certen-validator verifies such a component 5 in Go (`pkg/proof/midnight_execution_proof.go`)
and admits such a leg in `pkg/consensus/midnight_member.go`; this release checks both here, with the same rules.

### Added
- `verifyMidnightExecutionProof` verifies a shielded transfer (`recipient_kind` `shielded`, `recipient` its coin public key and
  `recipient_encryption_key` its encryption public key):
  - the leaf is the shielded leaf (`certen:mn:shielded:v1`, binding both keys);
  - the entry point, and the matching call on the account, is `executeShielded`;
  - the account must be version 2, checked before its consumed leaves (`shielded_needs_version_2`, a new reason);
  - no unshielded output is required (a shielded payment shows no owner or value on chain; `outputs` is an empty list).
  A verified verdict now states `recipientKind`, and `recipientEncryptionKey` for a shielded recipient.
- Account versions. `readMidnightAccount` reads a ledger of 8 fields (version 1) or 9 (version 2), then requires exactly that version's
  operations and keys. `MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION` pins them: version 2 is version 1's `deposit`, `execute` and `rotate`
  (byte-identical) plus `depositShielded` and `executeShielded`. `MidnightAccountState` gains `version` and `shieldedCoins` (each token type
  to its coin: nonce, color, value, mtIndex). A coin under another type than its own, or of value 0, is not a genuine account.
- `midnightShieldedExecutionCommitment(chainId, coinKey, encryptionKey, token, amount)`: kind `0x03`, the coin key as the recipient, the
  encryption key appended (Go `ShieldedExecutionCommitment`).
- `midnightTransferKind`, `midnightTransferEntryPoint`, `MIDNIGHT_SHIELDED_TRANSFER_DOMAIN`, `MIDNIGHT_EXECUTE_SHIELDED_ENTRY_POINT`, and the
  `MidnightRecipientKind` and `MidnightShieldedCoin` types.
- `verifySigningData` accepts a Midnight leg with `targetKind` `shielded`. It needs a non-zero coin key (`target`) and encryption key
  (`targetEncryptionKey`), and a non-zero token (there is no shielded NIGHT). The value must be in [1, 2^64 - 1]. The commitment is the
  shielded one. `SummaryLeg.midnight` states `targetKind` `shielded` and `encryptionKey`.
- `ExpectedLeg.encryptionKey` and `ExpectedLeg.token`. When given, a Midnight leg must name exactly them (`legs[i].encryptionKey`,
  `legs[i].token`). The commitment binds both, so the request is held to them too.

### Changed
- `MIDNIGHT_ACCOUNT_VERIFIER_KEYS` is documented as version 1's keys (unchanged values). Genuineness now reads the ledger first, then the
  version's operations, as the validator's `CheckGenuine` does. A wrong operation count is named with the version's count.
- `parseMidnightTransfer` refuses an unknown `recipient_kind` as not "user", "contract" or "shielded". It also refuses
  `recipient_encryption_key` on a user or contract recipient.
- `verifySigningData` refuses `targetEncryptionKey` on a user leg (only a shielded recipient has one).

### Tests
- `test/fixtures/midnight-component5-shielded.json` is the validator's vector, copied unchanged: a version 2 account on the local network and
  two `executeShielded` transactions. `test/midnight-execution.test.ts` (70) checks:
  - both executes verify, and their leaves are the contract's own;
  - the account's coin and consumed leaves are read;
  - the refusals: encryption key, coin key, token or amount substituted, read as a user, no or empty encryption key, `execute` stated, the
    other execute's state, `executeShielded` with another key, a further operation;
  - a shielded transfer on the version 1 Preview account is refused as `shielded_needs_version_2`.
- `test/signing-midnight.test.ts` (43) checks the Go commitment vectors and the shielded leg's acceptance and refusals.

## 0.5.0 — a Midnight leg's execution proof (component 5) verified offline (unreleased; tag verify-v0.5.0 publishes it)

New exported API, so a minor release. A Midnight leg's outcome is the bundle's `5_execution_proof_midnight`, which certen-validator builds and
verifies in Go (`pkg/proof/midnight_execution.go`). This release checks the same component here, in the same order, with the same refusals.

### Added
- `verifyMidnightExecutionProof(component, { runtime? })`, async, never rejects. It answers `verified` (with the chain, transaction, block, account,
  consumed leaf, operation, recipient, token, amount, result hash and the finality statement), `refuted` with a named reason, or `unverifiable`
  (`runtime_unavailable`) when Midnight's ledger runtime cannot be loaded. It checks:
  - the leaf, recomputed from the transfer (`certen:mn:transfer:v1`);
  - a user recipient;
  - a successful `execute` call on the account;
  - the finality statement, word for word;
  - the account's state after the call. That state must be a genuine CERTEN account: exactly the `deposit`, `execute` and `rotate` operations,
    each with its pinned verifier key, and no maintenance committee. It must be for this chain, ADI and governing book, with the leaf consumed;
  - the recipient paid the amount in the token;
  - the result hash, recomputed from the observation (`certen:midnight-observation:v1`).
- `midnightTransferLeaf`, `midnightObservationResultHash`, `parseMidnightTransfer` and `readMidnightAccount` (the account's validators,
  powers, threshold, epoch and consumed leaves, each validator key checked on the JubJub curve).
- `MIDNIGHT_ACCOUNT_VERIFIER_KEYS` (the sha256 of each operation's tagged verifier key, as certen-midnight's build pins them) and the
  `MIDNIGHT_EXECUTION_REASONS` list.

### Dependencies
- `@midnightntwrk/onchain-runtime-v4` `4.0.2`, an optional peer dependency (WASM, no dependencies of its own). It reads the account's
  serialized state exactly as Midnight's ledger does, and the verifier loads it only when it is needed. It is the same version, with the same
  integrity value, as certen-midnight's lockfile. Without it, a Midnight component is answered `unverifiable`, never verified.

### Tests
- `test/midnight-execution.test.ts` (42). The real component the gateway served for a Preview transfer (proof 58e2891e, transaction 723dcf8f)
  is verified. Each refusal is produced from it, including account states built with the runtime: `execute` with the deposit key, an extra
  operation, a maintenance committee. Every verdict was compared with Go's, 38 of 38 equal.

## 0.4.4 — the outcome evidence's anchor bundle id is bound to the settled call (unreleased; tag verify-v0.4.4 publishes it)

A soundness fix (finding EWA-F70). In 0.4.3 the outcome evidence reader (`proof-v2/identity/outcomefile.ts` `readOutcomeEvidence`) never read
`anchor.bundleId`, so a proof whose outcome evidence carried a changed bundle id was still answered verified (S8 pending): the field was bound to nothing.

### Changed
- `anchor.bundleId` in the outcome evidence is required and must be 32 bytes.
- `bindOutcomeBundleId`: the bundle id must equal the anchor id of the single `LeafConsumed` event of the settled call's receipt (topic 1); a different id is
  refused by name, `outcome_bundle_id_mismatch`, naming both ids, and the document judgement answers with no S8 row (exit 2), never verified.
- A settled call with no single `LeafConsumed` (an indirect or infrastructure call) is answered `unbound`; S8 step 3 already refuses such a path as unproven or
  not applicable, so it never reaches verified or pending.

### Tests
- `test/identity/outcome-bundle-id.test.ts` (6) on real outcome evidence (a recorded settled payment, gzipped fixture): accepted as recorded, a one-hex-digit
  bundle id change refused by name.

## 0.4.3 — the fifteenth decision-log kind, intervention.recorded, and the specification's log refusal order (released as verify-v0.4.3)

No API change. The decision-log check `verifyAgentPack` applies to a pack's log slice is raised to the specification (transaction-controls docs/core/DECISION.md section 9, finding AGT-F135 / DE-109, transaction-controls pl/agt-7-raise 0fffc72).

### Changed
- `intervention.recorded` is a known kind (the fifteenth). Its payload must carry the strings `act`, `subject`, `seat`, `by` and `reason` and `txHash` as `0x` + 64 lower-hex; `act` is `revoke`, `replace` or `reject`; `subject` is an `acc://` URL of at most 512 characters whose segments are lowercase (`[a-z0-9][a-z0-9._-]*`); `seat` is `seat:<name>` (`^seat:[a-z0-9][a-z0-9._-]{0,62}$`); `by` is not empty after trimming; `reason` is at least 10 characters after trimming. Further members are allowed. 0.4.2 refused any log holding one as `log_kind_unknown`.
- The log entries are judged in the specification's order with its names: kind, payload, `at`, genesis, sequence, prev, entry hash. A sequence fault is now `log_seq_gap` or `log_seq_out_of_order` (0.4.2: `log_seq_invalid`); a refused pack still reports it as `log_invalid: <reason> (seq <n>)`.
- Judged by the specification's decision-log vectors dl-01..dl-48 (copied byte for byte from 0fffc72, pinned by sha256; dl-35..dl-48 are the new kind). Every verdict, reason and seq is the specification's. The two vectors that judge a pinned head (dl-12, dl-14) verify as a chain here, because a pin is judged by the pack's own `logHead` check. The agent-evidence vectors ae-01..ae-32 are unchanged and still pass.

## 0.4.2 — the effective decision and outcome of an agent pack are the last logged ones (unreleased; tag verify-v0.4.2 publishes it)

No API change. `verifyAgentPack` is raised to the specification (transaction-controls docs/agentic/EVIDENCE-AGT.md section 6 and EVIDENCE.md EV-10, finding AGT-F125). 0.4.1 demanded exactly one approving `decision.issued` and exactly one `outcome.recorded` for the request, so it refused every real executed pack: the Console appends an outcome entry when the outcome changes (the destination transaction found after the relay).

### Changed
- The timing check reads only the log entries up to the record's `logHead.seq`. The effective decision is the LAST `decision.issued` for the request: it must be `approve` and be the pack's decision (`nonce`, `issuedAt`, `expiresAt`), and `timing.approvedAt` must equal both `decision.issuedAt` and that entry's `at`. The effective outcome is the LAST `outcome.recorded` for the request: its `relayedAt` must be an integer equal to `timing.relayedAt`. Every other rule is unchanged.
- Judged by the specification's vectors ae-01..ae-32 (ae-29..ae-32 appended by AGT-F125; the fixture is re-copied byte for byte and re-pinned by sha256, ae-01..ae-28 unchanged), plus a real gate-run executed pack (FICTIONAL parties) that 0.4.1 refused.

## 0.4.1 — an executed agent pack must name its destination transaction (unreleased; tag verify-v0.4.1 publishes it)

No API change. `verifyAgentPack` is raised to the specification (transaction-controls docs/agentic/EVIDENCE-AGT.md section 1, finding AGT-F116).

### Changed
- A pack whose `record.outcome.status` is `executed` must carry `record.outcome.destinationTx` as `0x` + 64 lower-hex (the Base Sepolia transaction); absent, `""` or any other value is refused `agent_evidence_destination_missing`, element `record.outcome.destinationTx`. 0.4.0 accepted such a pack. Refused, failed and expired outcomes may still carry none; the core C5 record check is unchanged.
- Judged by the specification's vectors ae-01..ae-28 (ae-25..ae-28 appended by AGT-F116; the fixture is re-copied byte for byte and re-pinned by sha256, ae-01..ae-24 unchanged).

## 0.4.0 — the offline check of an agent-payment evidence pack (tag verify-v0.4.0)

Additive, no API break: every name the entry exported before keeps its value (the entry test pins the old list and the eight new names).

### Added
- **`verifyAgentPack({ pack, grant, log, agentIntentHash? })`**: checks a `certen.agent-evidence/v1` pack (the C5 record of an agent payment, transaction-controls docs/agentic/EVIDENCE-AGT.md) offline, with no CERTEN code: every element present; the record's instruction is the principal's mandate (`mandateHash`), never the agent's own stated intent; the core C5 record against the Grant document, the decoded request, the decision record and the hash-chained decision log; the mandate bound to the record's Grant version; above the Grant's per-payment limit an exception that hashes, fits the vendor-payment profile (two DISTINCT named officers, per-payment lift only, not outliving the Grant, never the agent), covers the request, was valid at the approval, matches the officers' first approving votes and was consumed exactly once by this request after them; and the approval-to-relay timing against the logged decision and outcome with the DEC-2 default window (5400 s). Every refusal names its reason and the element; `notVerified` names what an offline check cannot establish (that the officer list is the chain's officers book, the relay clock, the officers' on-chain signatures, settlement, Grant head and policy content).
- `mandateHashOf`, `exceptionHashOf`, `requestHashOf`, `agentPackCanonical` (RFC 8785), `AGENT_PACK_SCHEMA`, `AGENT_PACK_NOT_VERIFIED`, `DEC2_DEFAULT_WINDOW_SECONDS`.
- Judged by the specification's vectors `agent-evidence.json` ae-01..ae-24 (copied byte for byte, pinned by sha256): every verdict and reason is the specification's; plus mutations the vectors do not cover (a second consumption, one officer with two keys, a relay at the window end, an extra lift or threshold one re-hashed, an unknown element, one changed hex digit in the log, unreadable input).

## 0.3.1 — the initiating signature of a non-voting initiator (2026-11-13)

Additive verification, no API break: a document that does not carry the new member verifies exactly as before (every committed fixture and verdict is unchanged).

### Added
- **Evidence 2.1 members: `initiatingSignature`.** A transaction can be initiated by a page that is not an authority and does not vote (a separate identity that signs first and pays, the authorities voting afterwards: the transaction-controls `*-erp` pattern). Its signature is in no vote's cause chain, so rules v16 of the validators add it to evidence 2.1 as an optional member (page, message, signature, block, receipt, arrival; the page's certified history rides in its page state). `verifyPortable21` proves it completely or refuses the document by name: the page is a proven page, the signature is the one the transaction header names as its initiator, it is the message its chain entry holds, it arrived in the block the signature-index chain gives, it signs this transaction with a key type the executor version in force admits, it was made from the page it is recorded on, and a state of the page at the signer version during the arrival block held the key and did not blacklist the type. `initiator-signer` is then a PROVEN role of the payer and of every delegator of the signature; there is no "carried but partly unproven" state. A document without the member keeps the old verdict: the role is declared and the report says `g1_initiator_signature_not_carried`.
- New named states: `g1_initiator_key_not_held` (no state of the page held the key, or the page blacklisted the type) and `g1_history_unavailable` (the member is carried without its page's certified history; the validator has had this name since its assembler, the table here lacked it).
- The size a document is judged at counts the member (`evidenceJson`, `checkEvidenceBudget`), and the capture-time budget has its twin (`checkClosureBudgetInitiating`, 6,000 bytes for the proof the assembler adds). These and `withoutInitiatingSignature` are module-internal: the package entry keeps exactly the names it exported before (the entry test pins them), so the public surface is unchanged.
- The optional input `memberInForce` of `judgeProofV2`: before the member's activation (rules v16, a version-2 activation accepted on chain) a 2.1 document is judged as the rules v15 binary judged it, with the member cleared; absent or false is that. `unmarshalCertifiedEvidence` and `decodeEvidenceFull` keep the member of a document that claims 2.1 and drop it from one that claims 2.0.
- Checked against the validator's new frozen suite `xpartition7` (22 documents, 4 verified and 18 refused by name, commit 54e82d20 of `pl/dax-1-g42-validator`, copied byte for byte and pinned by hash): the named state with the partition and block, or the report with every proven and declared role, is Go's on all of them; 107 tests and a 35-mutation sweep of the new logic.

### Fixed
- The certificate evidence form of `unmarshalCertifiedEvidence` / `decodeEvidenceFull` / `marshalEvidence` lacked `links` and `genesisLink` (evidence 2.1 members since RB9-F5); a certificate document that carried them was decoded without them.

### Release order
Verifiers first: a validator fleet that has activated rules v16 emits the member, and a verifier older than this release ignores it. Release this package before the validators' v16 activation and before any release that raises its floor to `^0.3.1`.

## 0.3.0 — verification of evidence 2.1, and the governance pin a signer accepts (2026-11-06)

Evidence 2.1 is what the validators have emitted since the G1 activation, and `verifyProofDocument` accepted 2.0 only: every proof the live gateway served came back "failed at trust_base: not a v2 Accumulate proof" through `certen proof verify`, the SDK's `verifyEvidence` and the MCP tool. `verifyPortableAny` already verified 2.1; the layer report did not.

### Fixed
- **`verifyProofDocument` verifies a 2.1 document, layer by layer.** The layers are those of 2.0 (`trust_base`, `L4`, `L1`, `L2`, `L3`, `G0`, `G1`, `G1_chains`, `L4_set`) with `govRootV4` where 2.0 has `govRootV3`. They are built from the same walk the validator's verifier makes: `verifyPortable21` takes an optional trace (stage by stage, as 2.0's does) and changes no verdict. A plain refusal is a `failed` layer; a named state (a fact the verifier will not establish, with the partition and block it was judged at) is `not_checked` with that name; a fact in `report.unproven` keeps `G1` from reading `verified`. A document without `govRootV3Inputs` is `not_checked` at `govRootV4`, not failed. Checked against every document of the Go-written conformance corpus (135) and a real proof from the hosted gateway (`test/fixtures/live21-base-sepolia`).
- **`expectGovRoot` compares the root of the document's version** (v3 for 2.0, v4 for 2.1); a mismatch fails the layer. It is a value you hold from somewhere else: nothing on chain commits one (the anchors are root-only, `governanceRoot` is zero).
- **`verifySigningData` accepts the pin the gateway puts ahead of an `addAuthority`.** An account that inherits its ADI's authorities loses them when it is given one of its own, so the gateway adds them back in the same transaction (`certen governance add-authority --account <adi>/data` returns `[own book, the one asked for]`) and the exact-match check refused it. Accepted now: the signer's own ADI book first, each once, then exactly what was asked for. A pin of any other book is refused unless named in the new `Expectation.pinnedAuthorities`; any other extra, reordered or foreign operation is refused as before. `SigningSummary.pinnedAuthorities` lists what was pinned and the text says so.

### Added
- `Verification.govRootV4`; `Verification.report` is `Report | Report21`.

## 0.2.0 — staged finality (S7), the S8 contract-identity verifier, post-Denim Base legs (2026-10-26)

Minor release: a large additive surface since 0.1.0 (the sections below were written as Unreleased while it was built). New public namespaces `finality` and `identity`; `identity.verifyContractIdentity` is the S8 verifier and judges the portable document's `contractIdentity` member. The embedded finality pins change (PINS_SHA256 now 9f4fc10f...d1cf: a `base_sepolia.post_denim` capability row), so this release and the validators of the same date judge Base legs alike; a verifier without the row refuses post-Denim Base blocks as `batch_format_unsupported{post_denim}`. Base post-Denim batches are located by timestamp AND the full parent hash (five blocks share a second). `s6` replay verification now returns the link of a proven slot. Not independently reviewed; see the repository TECH_DEBT.md of the validator programme for the owner-paused items.


## Unreleased — WP-S8-7a part 1: the S8 contract-identity verifier foundation (2026-10-25)

### Added
- WP-S8-7b-2 + WP-S8-8: steps 21, 23 and 24 (`steps2c.ts`: registry object, owner pin, registry link via S9 or the manifest history with the F17 precedence, rules_not_judged, level binding to S7), the manifest extension merge with the no-shadow rule (`extension.ts`: `withExtension`, `findDuplicateKey`, `manifest_shadow` / `manifest_unknown`), the supersede of the part table, the report objects (registry, authority, S6, residuals, rules_judged) and the canonical report (`reportmap.ts`: `reportObject`, `canonicalReport`, `validateReport`). The library entry is `identity.verifyContractIdentity(container, manifest, extension, legContext)` (`surface.ts`, over `productionVerifier()`: every step of every package, no stand-in); the root exports it as the namespace `identity`, like `finality`. `verified_core` is a headline of its own and is never printed as `verified`. The final gate `test/identity/gate-all.test.ts` runs all 291 vectors of the ten published sets through the production verifier and judges them as Go does; there is no document or CLI wiring yet (the validator's cmd/proofverify has none).
- WP-S8-7b-1: steps 15, 16, 17, 18, 18b, 19, 20 and 22 of the S8 verifier (`steps2b1.ts`, `steps2b2.ts`): the attest part, the header link (same block, EIP-2935 hop chain, spine), the attestation transaction and receipt with the strict ABI decode (`abiattest.ts`, `attest.ts`), the message binding, the authorization state of the anchor at both stations with the byte rule and flips, attestation uniqueness, the authorization rules, and rule IB. The gate `test/identity/gate-2b.test.ts` judges all 38 vectors of s8_2b1_1 and all 75 of s8_2b2_1 identical to Go; steps 21, 23 and 24 stay test stand-ins until 7b-2.
- WP-S8-7a part 2: steps 1b-14 of the S8 verifier (`steps2a*.ts`: settlement facts and path, account identity, strings, immutables, CREATE2 provenance, anchor pointer, anchor record, verifier chain, state at settlement, authority level), the step runner (`runner.ts`: prelude, execution order, part merge, node accounting, report), the leg context (`context.ts`), proven reads (`reads.ts`, `slots.ts`), the strict settlement-call ABI decoder (`abidec.ts`) and the manifest accessors. The gate `test/identity/gate-2a.test.ts` judges all 106 vectors of s8_2a_1 and 3 of s8_2a_2 identical to Go (steps 15-24 are the test stand-ins `test/identity/standins.ts`, replaced step by step by packages 7b-1 and 7b-2). The manifest extension merge (`WithExtension`) is not in this release.
- `src/proof-v2/identity`: the TypeScript twin of the validator's pkg/contractidentity, foundation only: canonical form (`canon`), the closed vocabularies and the named-state registry (`states`, `names` generated from names_gen.go), the strict container decoder (`codec`, errors identical to Go on every decode vector), step 0 (manifest pin, schema, chain row), the step table (`steps`), headline algebra and expectation matching (`report`), the vector inputs loader and the prelude (`runner`). Steps 1b-24 are NOT in this release: a verifier built from an incomplete registry is refused at construction. Not exported from the package root; nothing in the existing verdicts changes.
- `test/fixtures/identity`: byte-identical copies of the validator's published S8 vector sets (ten sets, 291 vectors, 1207 files pinned by vectors/PINS.json), `.gitattributes` `* -text`; `test/identity` pins PINS.json and the index MANIFEST.json by sha256, re-hashes every file, and runs all 291 vectors through steps 0-1 (16 are decided by them and identical to Go).

## Unreleased — R12-OUTCOME-TX: the finality member may carry the settlement header (leg.headerRlp) (2026-10-25)

### Added
- `finality.leg` accepts the OPTIONAL `headerRlp` (lower-case hex, no 0x, at most 16384 bytes): `parseSection` reads it strictly (`leg.headerRlp`: `not_lowercase_hex`, `bad_value`; an unknown spelling is still `unknown_key`) and `carriedLegRef` binds it: `keccak256(header)` must equal `blockHash` and the block number read positionally must equal `blockNumber`, else `finality_chain_broken{seq 0, check leg_binding}` whose `want`/`got` name only the differing member. `judgeFinalityText` with no Settlement source but a carried header recomputes D0 from that block and judges the addenda (`verifyCarried`); level 1 is not claimed (`finality_included_unavailable{reason: no_settlement}`), the headline is the highest verified addendum level. `newSectionWithHeader`, `carriedLegWithHeaderOf`. A leg without the member is read and rendered exactly as before; no state was added (`states.json` is unchanged). The Go twin is certen-validator `pkg/finality` (branch pv2/rb12-outcome-tx).
- New byte-identical fixture set `test/fixtures/finality/finality_chain3` (14 leg vectors over two real headers, manifest sha256 867e31da...a178) and `chain3.test.ts`.
- Deploy order: this verifier (and the Go `proofverify`) before the proof service composes the member; a verifier without it refuses a leg that carries it (`unknown_key`).
- There is no outcome-evidence file path in this package, so the validator's `proofverify --outcome-file` fix (the member's settlement, not the recorder's block) has no twin here.

## Unreleased — R12-SPEC-Q1: the Base l1_posted sequencing window is judged on the completing frame only (2026-10-25)

### Fixed
- `base-sepolia/l1_posted/v1` no longer refuses a channel with a frame below the batch's L1 origin (`l < epochNum`): OP derivation has no lower bound and op-batcher streams the ready frames of an open channel. The window is `last frame L1 block - epochNum <= seqWindowSize` on the completing frame (Go `pkg/finality/baseposted/verify.go`, validator branch pv2/rb12-specq1). The channel-timeout rule is unchanged. A verdict that was `batch_outside_sequencing_window` for such a channel is now `ok`.
- New byte-identical fixture set `test/fixtures/finality/base_posted4` (8 cases, manifest sha256 674fb621...d817) and `vectors_set4.test.ts`; the two tests that pinned the lower bound (`synth.test.ts`, `units_d2fix.test.ts`) follow the rule. `finality_base_posted1..3` are unchanged.

## Unreleased — RB12 TS opssync: the pins walk and the Adiri refusals follow Go's RB12-OPS-A1 hardening, and the audit corners N-1, N-2, N-3 are closed (2026-10-24)

### Fixed (the pins file is a trust input, and its first defect is a function of its bytes)
- Two keys of one object that is not a struct (the raw chain sections, `logic_pins`, every object under a wrongly typed field) that differ only in letter case are `finality_pins_corrupt{duplicate_key, key}`, judged before the order rule, the
  second spelling in document order named, whatever the roles or values (Go `walkKeys` + `foldKey`, origin/pv2/rb12-ops-a1 @4c6b8d26). The fold is Unicode SIMPLE folding (the equivalence of `strings.EqualFold` and `encoding/json`), from a table
  generated by Go (`foldkey-data.ts`: go1.25.1, Unicode 15.0.0; the digest of the mapping of all 1,114,112 code points is Go's and is recomputed by the test), walked by code point. Kelvin sign, long s, sharp s, final sigma and astral letters fold as in Go;
  `toLowerCase`/`toUpperCase` would not.
- A number token that does not convert to a finite float64 (`1e309`, `1e1000`) is `finality_pins_corrupt{not_json}` at the point of the walk where Go's `json.Decoder.Token` reads it (audit N-1); an extension file with one is `not_json`, as in Go,
  not `non_ledger_content_differs`. `1e308` and underflow to zero still load.
- The walk, the extension comparison (`goValue`, `deepEqual`) keep their own stacks: a file nested to Go's limit (10,000 containers open at once) loads or is refused exactly as Go does and no depth ends in `RangeError` (audit N-2).
- A violation of the key "" (an empty member name) is named without a key field, as Go does (`parsePins`: `if key != ""`); TS carried `"key":""` (found by a surviving hand mutant of the walk, not by the corpus).
- `verifySpine` states `finality_evidence_malformed{spine, spine_empty}` itself on an empty spine (Go does since OPS-A1) instead of failing on the missing last header.

### Corrected statements (claims = code)
- arbfinal `pins.ts` header and the 2026-10-24 arbfinal entry claimed that TS was "stricter than a lucky Go run" in two places and that "a file with one defect answers identically in Go and here". Go now sorts the same way and refuses the case-variant keys earlier, so the
  sentence is replaced by what the code does: a pins file with a case-variant pair never reaches the arbfinal loader (it is `duplicate_key` at the walk, for the same role as well as for conflicting ones); the loader's own guard
  (`pin_mismatch{logic_pins}` for different roles, one entry for the same role) answers a Pins built in memory, exactly as Go's `LoadPins` does, and is tested as unreachable from a file.

### Verified
- Ports of Go's `pins_det_rb12_test.go` (finality, arbfinal, baseposted, basefinal), `record_digests_index_rb12_test.go` and `spine_empty_rb12_internal_test.go`; TS already matched Go for baseposted, basefinal and the Adiri table index (shown by the ports, not assumed).
- A Go-judged supplement `test/fixtures/finality/pins_opssync_x` (247 vectors, verdict text recorded from Go at 4c6b8d26, MANIFEST recomputed in a test).
- Two-seed differential against Go (8,562 mutated pins files and CFA1 chains (4,281 per seed), 0 verdict differences; 1,072 and 1,048 differences at the base commit).

## Unreleased — RB12 TS arbfinal: `arb-sepolia/finalized/v1`, with the proven wallet route (2026-10-24)

### Added
- The TypeScript `arb-sepolia/finalized/v1` verifier (`src/proof-v2/finality/arbfinal`, exported as the `arbfinal` namespace, registered by `registerAllKinds` in the validator's order after
  `arb-sepolia/l1_posted/v1`): the body codec, the Rollup identity under S and under K, the assertion node and its parent's ConfigData under S, the L2 header spine, the node-size split
  (`max_node_bytes` off the transaction and receipt proof paths), and the confirmation-path classifier. `UNPORTED_KIND_ROWS` loses this row (it is empty once the `eth-sepolia/finalized/v1` port is merged too).
- The wallet route is proven, not read from calldata: `proveWallet` is true only if, under K's state root, the callee is an existing account with the pinned `validator_wallet_proxy` code hash, its
  EIP-1967 implementation slot holds exactly the pinned implementation address, and that implementation is an existing account with the pinned `validator_wallet_logic` code hash. Any error is
  false, never a throw. A callee that is not proven is `confirmation_path_unproven{indirect}`.
- go-ethereum semantics where Go uses go-ethereum: `Receipt.UnmarshalBinary` (legacy and typed 1-4 receipts, status or post-state, logs), the ValidatorWallet ABI decode of the four entry points
  with the canonical re-pack rule (unpack, then pack, must equal the input: dirty address bits, offset gaps, trailing words, padding garbage and unequal batch arrays are refused), `tx.Hash()` (the
  sidecar of a network-form blob transaction stays out of the hash) and the pins loader in Go's order (`proxy_slots.wallet_impl`, `confirm_path.validator_wallet_impl`, the two wallet roles in
  `logic_pins`; nothing defaulted; a pins override file without the four wallet pins is `pin_mismatch{field}`).
- Byte-identical copies of the validator's `finality_arb_final1` (125), `finality_arb_final2` (15), `finality_arb_final3` (86, the wallet-proof set) and `finality_arb_force1` (the real owner
  force-confirmation) at `cbb6373`, the two real wallet runtime codes, and a harness that adds the four wallet pins to the stored pins files of sets 1 and 2 re-serialized with sorted keys. The 13
  superseded verdicts of sets 1 and 2 are judged by the verdict now (`SUPERSEDED.md`), each carried again in set 3. `test/fixtures/finality/arb_final_x` is a TS-held supplement (8 worlds judged
  by the Go verifier; the framework header reader is applied to K's header only), not a Go-published set.

### Verification
- Every one of the 226 Go vectors and the force fixture is judged with the Go-recorded canonical verdict; the fixtures were run against the base commit in a detached worktree (516 of 551 new
  tests fail there; the 35 that pass need no kind).
- Two-seed differential against the Go verifier (throwaway generator over `synthworld` worlds and byte, structure, pins and leg mutations plus receipt, transaction, ABI and pins decoder corpora):
  16,773 inputs, 0 verdict differences; the same kind corpus through the registry at the base commit differs on 2,644 of 2,804 and 2,647 of 2,801 inputs.
- A 279-mutant hand-mutation gate over the eight files (266 killed, 12 equivalent with reasons in `test/finality/arbfinal/mutation_equivalents_rb12.json`, 1 no-op control).

### Two places where Go depends on its random map order, made deterministic here
- Case-variant duplicate `logic_pins` keys naming different roles are `pin_mismatch{logic_pins}` (Go keeps whichever its map visits last); with several bad selectors or topics the first in sorted name
  order is named (Go names a random one). A file with one defect answers identically in Go and here.
- Documented residuals of the wallet route, restated from the Go review (V-RB12-E1RAISE W17, W18, W19 and N5; the byte-identical `arb_final3/README.md` carries the same sentence; no check exists in either verifier): [W17] the inner confirmAssertion arguments are not bound to the assertion hash; [W18] the other calls of the batch and the gas-refunder callback are not constrained; [W19] a same-block swap and restore at K is invisible (the wallet identity is judged at the end of block K, as the Rollup logic code is). [N5] For the wallet route "not fast/force" therefore rests on anyTrustFastConfirmer == 0 at the end of K and on the Rollup owner not being able to set and unset it inside block K. Only a Rollup-privileged party can exploit it (it also could force-confirm, which is logged). The same paragraph heads `arbfinal/confirm.ts`; `test/finality/arbfinal/units_residuals.test.ts` pins both texts and shows each residual in an accepted world.

### Two places where Go depended on its random map order, made deterministic here (corrected by RB12 TS opssync, see the entry above this one)
- Case-variant duplicate `logic_pins` keys naming different roles were `pin_mismatch{logic_pins}` in this loader (Go kept whichever its map visited last); with several bad selectors or topics the first in sorted name
  order is named (Go named a random one). Go has since fixed both (RB12-OPS-A1) and refuses ANY two spellings of one key in a raw object at the framework walk; what the TS code does now is stated in the opssync entry.

## Unreleased — RB12 TS surface: the finality section in the public verifier (2026-10-23)

### Added
- `export * as finality from './proof-v2/finality/index.js'` in the package entry: the only name the entry gains (the other 171 names are unchanged); `finality.registerAllKinds` and `finality.embeddedPins` are reachable through it,
  and the built `dist/index.d.ts` type-checks for a consumer with `skipLibCheck: false`.
- An optional finality section (S7), the TypeScript twin of Go `proofverify --finality-file` (`reportFinalityFile` + `printReport`): the document's `finality` member (certen-finality-addenda/1) is read as Go reads it, the
  Settlement is verified, D0 is recomputed from its block and never read from the file, the carried `leg` must equal that block, and each addendum is judged by its registered Kind. It appears as `Verification.finality` and the layer `S7`
  in `verifyProofDocument`, and as `Report.finality` in `verifyPortable`, when the document carries a `finality` member or the caller passes `finality` (`VerifyOptions.finality`, or the third argument of `verifyPortable`):
  `{ settlement: { chain, settlement, source }, pins, registry, subject }`, all optional. Without a Settlement the section judges no level and says so by name (`finality_included_unavailable`, summary-only).
- `finality.verifyProofDocumentWithKinds`, `finality.verifyPortableWithKinds` and `finality.registerKinds`: the asynchronous entries that register every ported Kind first (lazily, once, under the embedded pins as Go does);
  a registration or pins failure is a named result of the section (`DocumentFinality.wiring`), never an exception and never a skipped section. The synchronous entries judge with the `registry` the caller passes.
- `finality.parseSettlementJSON`: reads `ethproof.Settlement` JSON as `encoding/json` does (fold-matched members, hexutil raw tokens, `[32]byte` as numbers with extra elements skipped, base64 with CR/LF ignored); `finality.judgeFinalityText`,
  `judgeFinalityDocument`, `renderReport` and `notCoveredByThePins` are the section's pieces.

### Behaviour
- A document with no `finality` member and no option is verified byte for byte as before (the SHA-256 of `verifyProofDocument` and `verifyPortable` for the conformance document and its 21 tampered cases is unchanged from d7ca45b).
- The section is a layer like the others and decides the overall verdict as Go's combined proofverify decides its exit code (failed beats summary-only beats verified): it can weaken `overall` and never strengthen it, a core failure stays
  the first failure, and `covers` names `S7(<level>)` (and `notCovered` drops `S7`) only for a verified overall.

### Tests
- `test/finality/surface`: the 261-case Settlement reader probe against Go's `encoding/json` (equal on all), the Go oracle set `test/fixtures/finality/doc_report1` (51 documents judged by `reportFinalityFile` and 19 `printReport` reports, recorded at cbb6373; the same text, headline and exit code), hostile input
  (non-object member, `null`, repeated and case-folded keys, depth bomb, 300,000-element arrays, trailing bytes, wrong format), the Settlement reader and base64 boundaries, lazy wiring and failure, the layer composition, and the public entry.
- Two-seed differential against Go (2,380 mutated finality members, Settlements and pins overrides, 0 differences; the first run found one in the Settlement reader, fixed) and a hand-mutation gate over the files written
  (204 mutants over the files written: 190 killed, 14 equivalent, 0 unexplained; the equivalents with reasons in `test/finality/surface/mutation_equivalents_rb12.json`).


## Unreleased — RB12 TS base: the Base finalized and Base l1_posted verifiers follow the Go review fixes (2026-10-23)

### Fixed (false accepts, `base-sepolia/finalized/v1`)
- A header without a withdrawals root is `output_root_mismatch{computed: 0x00..00}` whatever the claim (a zero claim used to match the absent root); the header must be the block the game implies
  (`header.number == outBlock`).
- The pinned game build's `asr` is required and must be the AnchorStateRegistry proven at Portal slot 62, and its optional `dgf` the factory proven at ASR slot 1; otherwise
  `contract_identity_unproven{role: game_impl}`.
- A zero code-hash key in `impl_pins` / `proxy_pins` is `finality_pins_corrupt`; `ImplRow` completeness compares `args_len` without int64 wrap (`n_intermediate = 2^59 + 20` is no longer complete).

### Fixed (`base-sepolia/l1_posted/v1`)
- Every deposit transaction is type `0x7e` and no batch transaction is one or empty (`batch_binding_mismatch{field: deposit_txs | batch_txs}`).
- The channel timeout is chosen per frame by the timestamp of the L1 block that holds it (50 from `granite_time`, the Bedrock 300 before); `granite_time` and `channel_timeout_granite` are required
  pins; the KZG pin is read from the `shared` section (the embedded pins did not load for this kind before: it failed closed on the moved KZG pin).
- The OP Brotli channel is read strictly (empty stream, early end, a byte after the stream); caps up to 2^64-1 neither wrap nor refuse; `frame - first` and `l - epoch` are compared without wrap.

### Changed
- `state.ts`: `EvidenceReason` +29 members, `IncludedReason.NoBlockHeader`, typed `LedgerReason` and `PinMismatchField` (the current registry's closed sets); `conformance.test.ts` is green again and covers the four
  codes whose entry grew since the per-port registries.

### Added (tests)
- Byte-identical copies of the validator's `finality_base_final2`, `finality_base_posted2` and `finality_base_posted3` and their parity tests.
- Two-seed differential against the Go verifiers (3,220 mutated Base inputs, 0 verdict differences; run against the base commit it shows 232) and a 210-mutant hand-mutation gate over the changed files
  (199 killed, 11 equivalent with reasons in `mutation_equivalents_rb12.json` beside each kind's tests).

## Unreleased — RB12 TS integration: the staged-finality (S7) verifiers in one branch (2026-10-23)

### Added
- The S7 finality verifiers of the RB11 TypeScript stack, integrated on one linear branch (`src/proof-v2/finality`): the framework core (container, addendum, pins, registry, the level-1
  derivation, the report; judges the validator's `finality_chain1` and `finality_chain2` sets), the Sepolia beacon light-client verifier (`ethl1`; the 143 `finality_ethl1_v2` cases and the
  official `single_merkle_proof` subset), `base-sepolia/l1_posted/v1` (28 Go vectors), `base-sepolia/finalized/v1` (23 live and 73 judge-level `finality_base_final1` vectors),
  `arb-sepolia/l1_posted/v1` (63 Go vectors) and `adiri/finalized/v1` (`finality_adiri3` and `finality_adiri4`, with the genesis link checked at load).
- `registerAllKinds(reg, pins)` (`finality/allkinds.ts`), the twin of the validator's `allkinds.Register`: wires the four ported Kinds in the validator's order; the Adiri registration is
  asynchronous and fails closed (a genesis link the pins do not vouch for rejects with `finality_pins_corrupt` and nothing is registered). `UNPORTED_KIND_ROWS` names the two table rows
  that have no TypeScript Kind yet (`arb-sepolia/finalized/v1`, `eth-sepolia/finalized/v1`); judging evidence of those rows answers `finality_evidence_unrecognised`.
- The finality barrel exports every chain package under its own namespace (`adiri`, `arbposted`, `basefinal`, `baseposted`, `ethl1`; their names collide, so no `export *`).

### Changed
- The embedded finality pins and `PINS_SHA256` are the validator's `pv2/rb11-e1-raise` file (`fdba733e...5440`; before: the framework's Sepolia-only `507d72b3...`): they now carry the
  Adiri, Arbitrum, Base and shared (KZG) sections and the Sepolia root anchor (period 1378).
- The current state registry (`test/fixtures/finality/finality/states.json`) is the validator's `pv2/rb11-e1-raise` registry; the registry that `finality_chain2`'s manifest pins moved,
  byte for byte, to `test/fixtures/finality/finality_chain2_registry/states.json`.

### Not changed
- No verdict of `verifyPortable`, `verifyPortable21` or any earlier layer; the finality barrel is not exported from the package entry point yet.
- Not yet in TypeScript (see the RB12-TS-INT check-in gap table): the two missing Kinds, the Go fixes made after each port's base commit, and the registry changes they carry.

## Unreleased — RB9 Phase D: cross-identity and delegated approvals in TypeScript (2026-10-18)

### Added
- `verifyPortable21` / `verifyPortableAny`: the validator's evidence 2.1 verifier (pages on every partition at their own block, roles, the certified timeline, the routing proof, the
  executor-version table, delegation to depth 20) with its report and its named states (`NamedState`, `State`); reaches the validator's verdict on all 100 documents of its seven
  `xpartition` suites, the real Kermit document and 1,257 Go-judged mutations of them.
- `bindProofV21`, `bindProofV2`, `governingFactsFromVoteEvidence`, `govRootV4FromPortable`, `govRootV4FromHashes`, `encodeVoteV4`, `proofV2Root`, `judgeProofV2`,
  `unmarshalCertifiedEvidence`, `evidence20View`: the consensus-side binding, the cross-partition govRoot (reproducing the committed golden), and the decode and gating of a certificate's
  proof v2, each checked against corpora the validator wrote.

### Changed
- `verifyPortable` (evidence 2.0) refuses a document that carries evidence 2.1 members (anchors, votes, a routing proof, a page's partition or roles), as the validator's does; before, they
  were ignored.

## Unreleased — RB8 Phase C: every key-signature type Accumulate accepts (2026-10-17)

### Added
- `verifyKeySignature`, `decodeSignature`, `decodeTransaction`, `unwrap`, `publicKeyHash`, `eip712Hash`, `transactionHash`, `checkExecutorGate` and the typed refusals: verification of
  `ed25519`, `legacyED25519`, `rcd1`, `btc`, `btclegacy`, `eth`, `rsaSha256`, `ecdsaSha256` and `typedData` key signatures, directly or delegated, from Accumulate's binary encoding,
  reaching the verdict, key hash and digest form of the validator's Go `govsig` package on its 154 shared vectors (G-42). Until now the only key-signature verifier here was the
  Directory spine's, which refused every type but `ed25519`, `rcd1` and `legacyED25519` by name.
- Accumulate's binary reader and writer (`decodeObject`, `encodeNode`) over the SDK's field metadata, its URL parser and writer, and the executor-version gate with Kermit's
  activation table - each checked against Accumulate's own output (EIP-712 digests over all 23 user transaction bodies that reach EIP-712; 3,077 URL strings; byte-level mutations of
  the 154 vectors' signatures and of the EIP-712 corpus's transactions, 5,891 in all).
- Direct dependencies `@noble/curves` 1.9.7 and `@noble/hashes` 1.8.0, pinned exactly (both already in the lockfile through `accumulate-sdk-opendlt`).

### Not changed
- The spine's `verifySignature` and every existing verdict, hash and golden.

## 0.1.0 — RB7b: verify what you trust, sign what you see (2026-10-09)

The offline verifier for Certen proofs: a proof v2 portable document (`certen-proof-v2-accumulate-portable/1`) or a proof bundle, checked layer by layer with no network and no gateway, and the signing check a client runs before it signs.
Node 22 or 24, and browsers (Web Crypto). It verifies the 22 cross-language conformance cases the Go verifier produced, with the same verdicts and the same govRoot v3 (`0477ea2c…`).

- Per-layer verdicts (`verified`, `failed`, `not_checked`, `not_in_document`); the overall result is `verified` only when every layer the document carries was checked here. `G1b`, `G2` and `L5` are `not_in_document`, and the execution outcome needs the target chain's block header from the caller.
- Applies a proven write to the network or globals account in the spine as Go does, and accepts the `rcd1` and legacy ed25519 key signatures Go accepts.
- A validator set that changed after genesis is reported as not established (`L4_set` and `govRootV3` are `not_checked`, the overall result `partial`), never `failed`: govRoot v3 commits a set proven from genesis and fails closed on anything weaker, as Go does, but that is a limit of the evidence, not a tamper. Shown on a synthetic whole document with a network update in its spine (conformance `network-update`, with 17 tampered twins), which Go and this verifier both run.
- Encodes with `accumulate-sdk-opendlt` 2.5.2 exactly; none of the four earlier workarounds remain.

### Included — sign what you see (RB7b Phase F)

### Added
- `verifySigningData(signing_data, expectation)`: rebuilds the unsigned transaction a gateway asks to be signed, recomputes the transaction hash, the signature
  metadata hash and the signing hash, requires them to equal what the gateway sent, decodes what the transaction authorises (CERTEN intent legs; key-page, account-authority
  and key-page-creation changes) and requires it to match the request. `SigningDataMismatch` (`SIGNING_DATA_MISMATCH`, with the field) and `SigningDataAbsent`
  (`SIGNING_DATA_ABSENT`); no switch skips the check. Co-signatures keep the original initiator (`{ existing: true }`).
- `reconstructSigning`, `encodeCall` (a small Solidity ABI encoder for building the calldata a request means), `AbiUnsupported`.
- Proved on seven transactions CERTEN put on the Kermit testnet: each rebuilt transaction hash is its id on chain, and the signature each carries verifies over the recomputed signing hash.
## 0.1.0 — first release

An independent verifier for CERTEN proof v2 (the Accumulate side), published so the CLI, the MCP server and the SDK's
`@certen.io/sdk/verify` can check a proof instead of trusting a flag in it.

- `verifyPortable` / `verifyProofDocument`: the portable document, verified offline from the incarnation pin: the validator-set spine
  (ed25519, rcd1 and legacy ed25519 key signatures; a proven write to the network or globals account is applied as Go does),
  the transaction receipt to a certified Directory root, the partition anchor, the governing pages and the validator set in force.
- `verifyProofDocument` reports one verdict per layer (`trust_base`, `L1`-`L4`, `G0`, `G1`, `G1_chains`, `L4_set`, `govRootV3`) and
  names what the document does not carry (`G1b`, `G2`, `L5`, `outcome`); a tamper fails at the layer it is in.
- `govRootV3` / `govRootV3FromPortable`: the per-intent commitment every validator signs, derived from the verified facts.
- Every field of a document is read through a typed reader that names what is missing or malformed; no `any` in the verifier.
- Runs against the cross-language conformance suite certen-validator generates, and against Go-produced binary vectors for the
  network and globals records.
- Requires Node >= 22. Depends on `accumulate-sdk-opendlt` 2.5.2, pinned exactly: its encoder is consensus-critical here.
