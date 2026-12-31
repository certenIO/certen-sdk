# Changelog — @certen.io/sdk

## Unreleased

The next version is 0.24.0 or later: the policy signer compares its own rule with this package every week, and takes 0.23.0 for the last version without the rule below.

- **`reviewKernelIntent` refuses a change that takes a verifier away which the release list does not name, unless a whole pair of the list stays** (`verifiers_unknown`, new), and one after which the list names none of the verifiers that stay as one that works. With a list of before
  the update, and with no level or level 0, the pair for the next rules could be taken away and version 4 left alone: from the update on the account would have been locked for good. A stranger's verifier goes when a whole pair of the list is there, or when the list names it in
  `nobodySigns`. Where the account has no room for the pair that the list names for its partition, one goes in a change of its own first, as `kernelNext` says: that is told and not refused, while one that works stays
  and another one that the list does not name is there. The last such one stays, or two changes would take a pair away that the list does not know; what `kernelNext` names to make room, before a move to another partition too, is what the review lets go, for every account that has no half of a pair. It is also told when what the account has (`currentVerifiers`) was not
  given, and when its `partition` was not and nothing that stays reads the partition of what goes.
- `writeKernelIntent` and `checkCosigning` refuse such a change too, and so do `certen kernel` and the tools of the MCP server. `openKernelIntent` reviews nothing, as before: review first. `acceptUnlistedVerifiers` of `checkCosigning` is about what is put in: a verifier that it covers may be the one that stays, and no unlisted one goes for
  that word. Without a list, or with one that has nothing for the chain, there is nothing to compare, and with that word a removal passes as before. A no is never held up.

## 0.23.0 — a change that was written before Accumulate's update still counts (unreleased; tag sdk-v0.23.0 publishes it)

Requires `@certen.io/proof-verify` `^0.9.0` for `@certen.io/sdk/verify`.

- **An account of statement version 4 is not called lost while a change that saves it can still run.** After KourouPatch1 `kernelNext` answered `KERNEL_UPDATE_PASSED` and advised a new account, also when the change to the
  new pair was signed, written two blocks or more before the update, and waited to be run. A verifier of version 4 still proves such a change, until its window ends. Now `kernelNext` looks for it on the control account and compares the block in
  which it was written with the block with which the new rules began: `waits` has it as `execution` with `block` and `rulesFrom` (new), and `say` tells what to do and what cannot be seen from here. `KERNEL_UPDATE_PASSED` now
  comes only when there is no such change, and `details.changes` says what was found: `ran_out`, `too_late`, `window`, `unsigned`, `cannot_run`, `other`. When a block or the entries cannot be read it is `KERNEL_ACCOUNT_UNREADABLE`. No payment is let
  through that was refused before.
- **The deadline is told as it is**: the change has to be written, with its last signature, two blocks or more before the update (`KERNEL_V4_BLOCKS_BEFORE`). It said that it had to have run.
- **A window of just under seven days for a change to the next adapters**: the `spec` of `kernelNext` asks for it (`windowSeconds`, new in `buildKernelIntent`; `KERNEL_RELEASE_WINDOW_AHEAD_S`). The default for all else stays 24
  hours. `short` marks a waiting change with less than 72 hours left; `shortSeconds` of the call sets another limit (`KERNEL_SHORT_WINDOW_S`).
- **`kernelFleet` tells who has the new pair apart from who is done**: `pair` in each row (`seated`, `coming`, `contested`, `missing`, `lost`, `unknown`, `none`) and `pairs` for all; `toRemove` has the older adapters that such an account still has, `short` how many of the
  `coming` have little time left. `coming` is said only when the change is shown to be written in time for a verifier that stays, with a window that ends at most seven days after its block (up to an hour more is not known, and so is a time that only one of two nodes says), and no other change that leaves the account without the pair can run first (`provable` of the wait). Before a move (`movingTo`) only a pair for the partition
  where the account is now counts. **It is no permission to raise the level of Accumulate**: whether the prover has kept the block is not seen.
- **Another change of the same epoch that can still run is named**: `newPair` and `rivals` of `kernelNext`, with what each leaves the account; one that would lock it is said in plain words. `rivals` and `short` in the rows of `kernelFleet`.
- **A verifier that the release list does not name counts as one of which nobody knows whether it proves.** It counted as proving, so version 4 was offered for removal although it was the only one known to prove, and a change was called ready after the update. Where nothing known proves,
  the answer is `KERNEL_VERIFIERS_UNKNOWN` (new), and `reviewKernelIntent` refuses the signature (`update_level`).
- **A change that makes room and is under way is waited for**: a full account got `KERNEL_NEXT_PAIR` and the advice to sign a removal, also when one was signed. Now `state` is `clear` with that change in `waits`. One that makes no room is named with what it leaves, and nobody is sent to sign it.
- Before KourouPatch1 a signed change in a form that this SDK does not write holds up the next one. A listed change of the rules without a KourouPatch ends version 4 as KourouPatch1 does, and counts as level 1.
- New required fields of what the SDK returns, for programs that build such an object themselves: `KernelNext.newPair` and `rivals`; `KernelFleet.pairs`, `toRemove` and `short`; `KernelFleetRow.pair`; `spec.windowSeconds`. New and optional: `NextAdapterStep.pairAddresses`.
  A `switch` over codes or states that has no default meets `KERNEL_VERIFIERS_UNKNOWN`, and `clear` where `KERNEL_NEXT_PAIR` was thrown.

## 0.22.0 — further approvers of one payment, an account that Accumulate is about to move, and nothing dropped without a word (unreleased; tag sdk-v0.22.0 publishes it)

Requires `@certen.io/proof-verify` `^0.9.0` for `@certen.io/sdk/verify`.

- **Several officers can sign one Grant, also through their own key books.** `signEntryAsOfficer` makes one officer's signature, and `issueGrant`, `revokeGrant`, `registerAgent` and `issueMandate` take them as `officers`. They
  are counted as Accumulate counts them before anything is sent, on the key pages that an Accumulate node gives; too few, or a signature that does not count, is `PRINCIPAL_OFFICERS_REFUSED`. `countEntrySigners` says beforehand
  whether they would be enough. One key behind two entries of a page counts twice, as at Accumulate, and the count says "2 entries, 1 key".
  An officer who is a delegate of the page needs `acceptDelegated: true` each time (`PRINCIPAL_DELEGATION_UNCONFIRMED`): **a gateway, signer, Console or verifier of before this release refuses the whole account, with every Grant in it.**
  The transaction itself is still signed by a key of the organisation's own page.
  **An enrolled agent's Grant is judged by the agent's own books**, those of its ADI or one below it, as every reader does. The book of the organisation, which stands on the agent's ADI as overseer, counted as the
  agent's, so officers could not sign a Grant for any enrolled agent. A disabled book counts for nothing, as for every reader. A Grant for an account whose own book the node spells with a capital is refused
  (`chain_snapshot_malformed`): it was written, and no reader took it.
- The readiness check says how many signatures a key page needs by both of its thresholds: Accumulate decides nothing before the page has the answers that it asks for (`responseThreshold`, new in
  `KeyPageReading`; `response_threshold` in the check's data where the page sets one).
- `isScopeRefusal(error)` tells the gateway's 403 for a scope that the key lacks from its other 403s, such as `ORG_SUSPENDED`.
- **`kernelAccounts.stop(id)`** ends that your organization pays for a kernel account. What was admitted before is still sent and charged. `KERNEL_REGISTERED_AGAIN` names the id that still pays.
- **Paying for kernel accounts needs the scope `kernel:write` (or `billing:write`).** A key of before it is told to run `certen login` again (`KERNEL_PAYER_SCOPE_MISSING`) in place of a bare 403, and `openKernelAccounts` looks (`GET /v1/me`)
  before it signs, orders or pays anything. With `register: false` it does not ask.
- Webhook events `kernel.payer_registered` and `kernel.payer_stopped`: another organization pays for a kernel account that yours registered before or had CERTEN deploy, or no longer does (`WebhookKernelPayer`; `registration_id` is null when yours never registered it).
- `billing.openPayment` takes `token` where a chain takes more than one stablecoin, and `accepted_tokens` in the answer names them. An answer for another token is refused (`DEPOSIT_TOKEN_DIFFERS`).
- **Breaking: `V1` proves nothing unless the release list names it in `somebodySigns`.** The validators are off since 2026-12-26. A list that marked it neither way let it count as one that can prove a change or a payment, so a change that nobody can prove passed.
- **Breaking: a parameter that a call does not have is refused, by name** (`INVALID_ARGUMENT`; nothing is asked for or signed). `additional_authorities`, `approvers`, `deadline` or `idempotency_key` on `execute.send`, `transfer`,
  `contractCall`, `cosign`, `transaction.create` or an action of `CertenAgent` were dropped, and the payment was signed without its approver, its deadline or its key. The answer names the parameter that was probably meant.
  So is a limit that is there without a value: `additionalAuthorities`, `expiresAt`, a claim or a `vote` that is `undefined`, `null` or empty (`idempotencyKey` and `beforeSign` only when `null` or empty). **Leave out what you do not mean.** `additionalAuthorities: []` still means none.
  The members of a kernel payment's `intent`, its legs and calls are held to the same rule (`KERNEL_INTENT_INVALID`), and so is the spec of `buildKernelIntent` (`after_tx`, `notafter`, `min_gas`).
  `openKernelAccounts`, `setupKernelAccounts`, `warmUpKernelAccounts` and `separateKernelControl` refuse them too: `controlTreshold: 2` opened an account with a threshold of 1.
- `writeKernelIntent` and `openKernelIntent` refuse an intent whose header has further authorities, or metadata: the order of the legs and the claims. That way of writing has no place for them, and they were left out. Pay with `execute.send` or
  `transaction.create`. `checkKernelSigningData` compares the metadata too.
- `intent.additionalAuthorities`, which the gateway takes beside `additional_authorities`, is read and held to the transaction. When both are there they must be the same.
- `execute.cosign` hands on every option of the check of a change of control (`partition`, `currentVerifiers` and the others), not only the release list.
- `execute.send` and `agent.transfer` take `chainId` and refuse one that is not that of `chain`.
- `checkKernelFunds` says what a kernel account holds, by its own address, against what it is to pay; `payingAccount` says which account of an identity pays on a chain; `gasFundingPlan` takes `kernel: true`.
- **A change of control that would lock the account at Accumulate's next update is refused** (`update_coming` of `reviewKernelIntent`), also days before the update and also when nobody gave a level. Once the release list names a pair of
  statement version 5 for the account's partition, a change that leaves the account without a whole pair (`payments` and `control`, one anchor) goes back to what proves nothing from KourouPatch1 on: the account could
  then not pay, or never be changed again. With a release list there is no way to say yes to it; without one nothing can be compared, and `acceptUnlistedVerifiers` signs on the caller's word alone, as before. The verifier of the validators (`V1`)
  counts only when the list names it in the new member `somebodySigns` of the chain. When the list names adapters only for other partitions, that is said (`update_coming_elsewhere`).
  Adding the new pair, removing the old one after that, and moving from pair to pair stay as they were; a change that only makes room is a warning.
  When `currentVerifiers` or `partition` is missing and the answer hangs on it, that is `update_coming_unknown` and refused too: **a further signer who removes an old pair has to give `currentVerifiers`**, where it was a warning before.
- `checkReturn: false` is refused for `increaseApproval` and `decreaseApproval` too, as for the other token calls. `deferred` and `delayed` of a kernel payment have types.
- **A release list that names no verifier for the chain is no release list** (`release_list_missing`): a change of verifiers there was signed without a word, also one of attestors on Midnight.
- **An account can be got ready before Accumulate moves it to another partition** (`movingTo` of `kernelNext`, `nextAdapterStep`, `reviewKernelIntent` and the options for a yes to a change of control; `certen kernel next
  --moving-to`). The pair of adapters for the new partition is added beside the one that works. Without that word such a pair is refused as before (`verifier_partition`); with it, whoever signs is told what it rests on. The step that
  removes a pair for another partition says to keep it when a move is coming (`elsewhere`), and so does the notice of `kernelFleet`, which takes `movingTo` for each account. An account with two whole pairs is told to remove the older one
  first. The level of the other partition is looked at (`move.ready`), and an account that cannot pay until the move is told so. An empty partition, the present one, or one that Accumulate does not have is `KERNEL_MOVING_TO`.
  A verifier for which nobody signs any more helps no move and is no pair to move to; where there is no room it is the one to remove first. An account whose only working pair reads the partition it goes to is told to wait for the move.
  A pair for a third partition is cleared away first, both halves together; `keepAnchor` (`--keep-anchor`) names which of two pairs stays. The review warns of every removal of verifiers that read another partition, so a further signer sees it,
  and the text of `certen_kernel_control_open` has it. A preparation that some have signed is named as one (`differing[].forPartition`) and not as a change to turn down. `kernelFleet` keeps the word of an earlier look (`moveUnsaid`,
  taken back with `movingTo: null`), and refuses one word for all accounts.
- **Further approvers of one kernel payment** (`additionalAuthorities`). `encodeKernelHeader` writes them, `checkKernelSigningData` takes the ones that were asked for and refuses a transaction that names others, fewer or none, and
  the text before signing lists them ("also requires"). It needs a gateway whose proofs carry them; until then the answer is `KERNEL_AUTHORITIES_ON_ACCOUNT`, as before.
  Each must be the URL of a key book in the spelling that signers write (`acc://firm.acme/book`). `additionalAuthorities` mends capitals and a trailing slash; a user, a port, a path of dots, a host that
  ends in a number or a letter outside ASCII is refused, and a transaction that has such a name in its header gets no yes: nobody could sign it, and it would stand still.
- `readUpdateLevel`, and `updateLevelOf` in the options for a yes to a change of control: a further signer is refused a change that nothing left on the account can prove at the level that Accumulate runs now.
- `kernelNext` waits (`unseen`) when more than 1000 entries wait on an account, and goes on with `acceptUnseen`. It was a note before.
- A stranger can no longer stop a set-up. Of a waiting step whose header has more than the set-up writes, only one that a key book of the account has signed is refused (`KERNEL_WAITING_DIFFERS`).
- `kernelNext` compares what a node shows of a written entry with the hash that names it, passes over an entry that is no list of items, and asks about the entries of strangers eight at a time.
- `readKernelVerifiers` refuses an answer with no verifier: a kernel always has one.
- A write of `replaceAgent` is refused (`INTERVENTION_STANDS`) also while the node does not show the registration that is retired, as it can while Accumulate moves the identity.
- **`openKernelAccounts` waits until the public list of checked accounts names a new account**, within its `timeoutMs`. That list is some minutes behind a deployment, so opening an account could
  end with `KERNEL_NOT_LISTED` after everything had been paid for; a second call then went through.
- **What a payment waits for, and why one ended.** `TransactionResponse.waits_for` and the webhook event `transaction.waiting` say when CERTEN does not take up a payment for want of something that you can change: the
  balance does not cover it, the billing account is not active, or nobody pays for the kernel account. The estimate has the gate `WAITS_FOR_FUNDS`, and readiness `payments_wait_without_funds`.
- New reason code `not_paid_for`: the window of the payment passed while it waited so. A payment that an authority voted down ends with `policy_denied`, and one whose approvers came too late with `expired`; the gateway
  gave both as `validator_expired`. The words for `policy_denied` name the authority.

## 0.21.0 — what a payment claims, many kernel accounts at once, and replacing an agent in one go (unreleased; tag sdk-v0.21.0 publishes it)

Requires `@certen.io/proof-verify` `^0.8.2` for `@certen.io/sdk/verify`. Made for the gateway whose description is in `spec/openapi.json`.

### Added
- **A kernel payment can say under which Grant, for whom, by which mandate and after which policy it was made**: `subject`, `grantRef`, `mandateRef`, `policyHash` and `exceptionRequested` in `execute.send`,
  `transaction.create` and `CertenAgent`. They are signed in the header of the payment. The SDK signs only exactly the claims that were asked for and says them in words, also to a further signer, who gives
  no approval to claims that cannot be read. The gateway checks them on Accumulate (`GRANT_REFUSED`, `MANDATE_REFUSED`, `CLAIMS_UNREADABLE`); a kernel account does not.
  They can stand behind an order of the legs (`certen-order/1;on-failure=stop;certen-claims/1;{...}`); an SDK before this one refuses such a payment. `checkClaims` and
  `checkClaimsOfFile` (`@certen.io/sdk/verify`) hold the Grant and the mandate to a payment afterwards, and the subject's registration and key books when they are given. They never say `agrees` on the producer's word: for
  a payer that the grantor has no say over it is `differs` (`payerBooks`: the authorities of an agent that pays from its own account); above
  the limit for one payment (each call, and all calls of one asset together) with an exception that the producer claims it is `needs_exception`; the subject's `id`, and a key book without `subjectBooks`, are `not_compared`; and
  a file that shows one leg of several is at most `partial`, with the legs that were seen in `legs`. Before, such a payment was refused.
- **A verifier for which nobody signs any more.** The validators were stopped on 2026-12-26, so `V1` proves nothing. The release list can say so for a chain (`nobodySigns`, addresses beside the rows; readers before this one pass over it).
  `kernelNext`, `kernelFleet` and `reviewKernelIntent` count such a verifier as held and never as one that can prove. An account that has nothing else is refused with `KERNEL_NOBODY_SIGNS`: nobody can move it, and a new account is the
  way. Review rule `nobody_signs`; `unsigned` in the answers names them. A mark that cannot be read is `KERNEL_RELEASE_MALFORMED`. A list without the mark is read as before.
- **`kernelFleet`**: `kernelNext` for a list of kernel accounts. Each account comes out in one state (`sign`, `signing`, `running`, `waiting`, `refused`, `unread`, `done`), also one that cannot be read, cannot be moved or is
  gone from the list since the last look; with since when its change is due, the change for `buildKernelIntent`, and the words for its owner. Reads only. Each row says which verifiers the validators sign for (`others`),
  what was not confirmed (`notes`), and which Accumulate nodes said the same (`nodes`).
- `planReplacement`: what `replaceAgent` would write, beside what stands on Accumulate. Reads only.
- `kernelNext` gives `notes` and `nodes`: a second Accumulate node that did not answer, and which nodes agreed.
- The result of a principal's write has `writeStatus`, how far the write is. `governance.create` takes an `idempotencyKey`.

### Changed
- `doctor` says what stands still when the gateway reports that its background worker is not alive (`worker`). The entitlement of the validators, which it named before, does not exist any more; `ENTITLEMENT_UNAVAILABLE` left the
  gateway's error codes, and `KERNEL_GIVEN_UP` came.
- **`replaceAgent` reads Accumulate before it writes** (`accumulateRpc`; default the public Kermit node). A document that is there already, or waits there for signatures, is not written again; one that would stand beside
  another entry is refused with `INTERVENTION_STANDS`. After a stop in the middle the same call goes on, and the error says which writes are out, which are left, and how to go on. Before, a second call wrote everything
  again and spoiled the registrations and the Grant for good.
- The result of `replaceAgent` has the `status` of each write, `oldAgentRetired`, and `say`. The old agent is called retired only when that stands on Accumulate. `writeOperationId` is absent for a write that an earlier call made.
- `say` says that the old agent's Grant and key stay valid, and what ends both.
- `replaceAgent` takes `reviewed`, the hashes that a person has read, and refuses other documents.

### Fixed
- `replaceAgent` stops with `INTERVENTION_STOPPED`, and its `guidance` begins with the way on. A write that is in line is never called not made. An operation that ended without effect no longer blocks the repeat for a day: the next one has its
  own idempotency key; so does the one after a write that failed, such as a retirement that a second signer refused. Accumulate is read again before the second and the third write. A write that Accumulate refuses ends the call, and
  the writes after it are not made.
- A claim that is there without a value (`grantRef: undefined`), and a name that is nearly one (`grantref`, `grant_ref`), are refused by `execute` and `CertenAgent`. Such a payment was signed as one that claims nothing.
- `replaceAgent` and `reviewReplacement` refuse a new registration that is not `active`, one that lets the old agent submit for the new one, a retirement that is a version 1, a new Grant that has already ended, and a document that cannot be copied; `reviewReplacement` says in `notes` when the new Grant begins later. `replaceAgent` writes the documents as they were when it was called.
- `writeKernelIntent` and `openKernelIntent` refuse a kernel intent with an order of its legs, claims or other metadata in its header (`KERNEL_HEADER_FORBIDDEN`). They wrote it without, so that legs ran without their order. Pay with
  `execute.send` or `transaction.create`.
- `secondAccumulateRpc` of `kernelNext` is asked where the payment account is too, and before an account is refused for having its two accounts on two partitions.
- **An account that Accumulate has moved to another partition.** `kernelNext` offered a change that adds the pair of the new partition and said that the account's verifiers prove it. They read the old partition and prove nothing
  there. It now refuses with `KERNEL_PARTITION_MOVED` when nothing the account has can prove the change, and otherwise says who can. Where there is no room for the
  new pair it first removes the adapters of the old partition (`state: 'clear'`), and never the verifier that can still prove. `secondAccumulateRpc` is asked for the partition too. `reviewKernelIntent` refuses a payment or a change that no verifier of the kernel can prove for
  this reason (`verifier_partition`), when it is given the partition and the current verifiers.

## 0.20.1 — `webhooks.rotateSecret` and `webhooks.verify` (unreleased; tag sdk-v0.20.1 publishes it)

Requires `@certen.io/proof-verify` `^0.8.0`.

### Added
- `reviewReplacement` and `reviewRevocation`: all that can be judged about `replaceAgent`, and about `revokeGrant` followed by `revokeAgentKey`, without a request or a key.

### Fixed
- `replaceAgent` judges all three documents before the first write. A new Grant that the core refuses was found only after the old agent had been retired.
- `webhooks.rotateSecret(id)` without a secret sends `{}`. It sent no body, which the gateway refuses with 400.
- The type of `webhooks.verify(id)` has `error`, why the endpoint did not answer. The gateway sends `verified` and `error` and no other field of the endpoint; the type still has those, so nothing that compiles stops compiling.

## 0.20.0 — statement version 5, and the partition of a verifier (unreleased; tag sdk-v0.20.0 publishes it)

Requires `@certen.io/proof-verify` `^0.8.0`.

### Security
- **The partition of a kernel account's verifiers, and pairs of adapters.** A light-client verifier reads one partition of Accumulate, and no contract refuses one for another partition. Now a change of
  control that adds such a verifier is refused by `reviewKernelIntent`, `writeKernelIntent` and `checkCosigning` when it reads another partition than the account is on (`verifier_partition`), or when
  that is not known (`verifier_partition_unknown`): the release list names it (`partition`), and `readAccountPartition` reads the account's. `openKernelAccounts` stops with
  `KERNEL_PARTITION_DIFFERS`, before anything is signed, when the gateway names another partition than Accumulate. **A release list without `partition` for a light-client verifier is refused now.**
  A row that names a partition is always compared; the only row that needs none is that of the validators, called `V` or `V` and a number. A half that a change leaves behind is refused too.
  An anchor can have two adapters of one role; `nextAdapterStep` takes `paymentsAdapter` and `controlAdapter` to choose. The partition is read for a removal as well.
  For the adapters A and C of statement version 5 (`role`, `anchor` in the list): half a pair is refused (`control_pair_incomplete`), and so are adding the new pair and removing the old one in one
  change (`control_pair_order`) and a fifth verifier (`verifier_set_full`). `nextAdapterStep` and `readKernelVerifiers` say which change comes next.

- **The two data accounts of a kernel account have to be on one partition.** `kernelContext`, `kernelNext` and `openKernelAccounts` refuse two (`KERNEL_TWO_PARTITIONS`) before anything is signed, and the review refuses to add a
  light-client verifier to such a kernel (`kernel_two_partitions`), or says that nobody checked it (`payment_partition_unknown`, a warning). `KernelReviewContext` and `ControlVoteOptions` take `paymentPartition`.
- `buildKernelIntent` refuses `checkReturn: false` for a token's transfer or approval (`KERNEL_BUILD_INVALID`, rule `token_check_return`). Without it the kernel does not read the token's answer,
  and a refusal of false leaves the payment spent and nothing moved. Any other call can still turn it off.

### Added
- `kernelNext` waits only for an entry that a page of the account has accepted, whatever is in it; the others are in `notYours` and hold up nothing. An accepted change that is not exactly this one is in `differing`, with what
  is different. It reads the level of Accumulate on the partition (`updateLevel`): statement version 4 proves nothing from KourouPatch1 on (`KERNEL_V4_ENDS_AT_LEVEL`), version 5 nothing before KourouPatch2
  (`KERNEL_V5_BEGINS_AT_LEVEL`). Coming from version 4 the first change has to run before the one and the second waits for the other (`update`); a level that cannot be read is a wait of its own (`update_unknown`). An account that
  nothing can change any more is refused by name (`KERNEL_UPDATE_PASSED`), and only two nodes that agree (`secondAccumulateRpc`) say to give it up.
  An account that holds an adapter for changes of control of version 5 is not given up: at KourouPatch2 it waits as `special_proof`, and `update_level` warns there and does not refuse.
  What it reads is known or it stops with `KERNEL_ACCOUNT_UNREADABLE`: signatures of every kind of key count for the page that gave them, and a list that is cut or not found, a signature of the account that is not understood, or a
  node whose last block is older than ten minutes is never taken for "nothing there". What is not understood in the entry of a stranger is named and holds up nothing.
  `others` names what else the account trusts. `readKernelChangeFacts` reads the facts for a change again just before it is signed.
- The review refuses to add a verifier that is there or to remove one that is not (`verifier_there`, `verifier_not_there`), a change made for an earlier epoch (`epoch_passed`, with `currentEpochs`), one that
  runs only after a payment (`control_after_payment`), and one that nothing can prove at the level of Accumulate (`update_level`, `update_level_unknown`, with `updateLevel`).
- No message has more of an Accumulate node's address than the host, and one with a user name or a password is refused.
- `kernelNext` leads a kernel account to the next pair of adapters from start to end: the change to make now, or what has to end first (signatures, the run of a signed change, a payment that would be void), and at the end that the old
  pair is gone. `kernelContext` reads the verifiers, the two data accounts (`KERNEL_ACCOUNT_DIFFERS` when the kernel obeys others) and their partition.
- `eventTopic(signature)` gives the `topic0` of an event. A contract call from a kernel account that names no `expectedEvents` is refused before anything is sent (`EFFECT_REQUIRED`), as the gateway refuses it.
- For the next update of Accumulate: the notice `accumulate_update` in `KERNEL_ACCOUNT_RULES`, `kernel.next_accounts` (`KernelNextAccounts`, with `valid_from`) and `kernel_absent` in the chain registry,
  `notices` in `KernelOrderCheck`, and the code `KERNEL_RELEASE_OUTDATED`: no kernel account is ordered where Accumulate was updated and the release has no verifier for it. Nothing is held.
  `KERNEL_RELEASE_EARLY` is the reverse: the release is for an update that is not active yet. `KERNEL_RULES_MISMATCH` refuses a payment that the account's own verifiers could never prove;
  `kernel_rules` in `TransactionQuoteResponse` says it before.
- `transaction.quote` takes `identityId`: `kernel_rules` judges the kernel accounts of that identity, and is `unknown` without it.
- `identity.drip` takes `account` (`kernel`, or the data account that a kernel account obeys), and its answer has `kind` and `account`.
- `transaction.retired(hash)`: what became of a payment in the format before kernel accounts (`GET /v1/retired-payments/{hash}`). It says `not_executed` or nothing: never pay again because of a 404.

### Changed
- The README and the texts on `additionalAuthorities` and waiting describe payments from a kernel account (`execution: 'kernel'`), the only ones that the hosted gateway takes since 2026-12-26. No behaviour changes.
- `VENDORED_ERROR_CODES` has all 150 codes of the gateway, three more than 0.19.0; the gateway marks 23 of its 5xx codes `nothing_done`, two more.

## 0.19.0 — the control account of a kernel account gets a key book of its own (unreleased; tag sdk-v0.19.0 publishes it)

Requires `@certen.io/proof-verify` `^0.7.0`.

Needs a gateway that serves `create_key_book` and names `accumulate.sponsor_key_hashes`; with an older one the set-up stops by name.

### Security
- `execute.cosign` signed the field `data_for_signature` of the gateway's answer, while `checkCosigning` checked `hash_to_sign` when both were there: a gateway that lied could get a signature on
  another transaction than the one shown. It now signs only the hash that was recomputed here, and two different hashes are refused. Every earlier version is affected.
- `selfSignup` signed the 32 bytes that the gateway sent as a nonce, which could have been the hash of a transaction. It now signs `signupMessage(publicKey, nonce)`, a text made here, and refuses a gateway
  that does not send the same text (`SIGNUP_GATEWAY_TOO_OLD`, `SIGNUP_MESSAGE_MISMATCH`). `completeSignup` takes a signature on that text. A key that has signed for an older version is not affected, unless a gateway lied.
- The receipt of a payment from a kernel account is held to your order. The gateway names the transaction, so evidence that holds could be of somebody else's payment. `buildReceipt` takes
  `signedTransaction`, the hash that you signed: another one is `failed`. Without it the evidence is compared with `request` (payer, chain, recipient, asset, amount), and a difference is `failed`. With
  neither, the new gap `PAYMENT_NOT_TIED` is named and the verdict is at most `partial`. `proof.tied_by` and `ids.accumulate_tx_source` say what holds. `agent.receipt(id)` uses what the agent signed.
- `CertenAgent` pays only from the data account that it checked the owner's limits for: an entry on another one is refused before signing. `execute.send`, `transfer` and `contractCall` take `account`.
- A payment to the zero address is refused before signing too, also when the gateway built the entry (`SIGNING_DATA_MISMATCH`, rule `zero_target`).
- A helper that the release list does not name (`helpers`) is refused like an unknown verifier (`helper_not_released`), for the first signer too.
- `axios` is `^1.22.0`: 1.20.0 has GHSA-6746-99mh-37fc and GHSA-26pv-57r2-4g6r. The axios 0.27.2 that `@certen.io/proof-verify` brings along is loaded and never sends anything.

### Changed
- Types for what the gateway adds: `kernel.new_accounts` and the contracts' `status` in the chain registry, `control_voids` in the signing data and in the answer to a signature, and the
  kernel account rule `chains_not_provable`.
- Where CERTEN keeps the key, a change of control is refused with `CONTROL_VOIDS_UNSEEN` and the payments that it voids. `writeKernelIntent` shows them to `beforeVoids` and, after a yes, sends exactly
  that list (`controlVoidsSeen`); a list that has grown is shown again. Without `beforeVoids` the refusal is thrown. `sendWithVoidsSeen` does the same for `governance.create` and `sign.create`.
- `describeKernelEnd` names effects that were not met or cannot be shown; `kernelEffectsOpen(tx)` lists them. `StatedSlot` has `reason` where a storage slot will never be read (`not_shown`); one that is still
  asked for is "not proven yet".
- `writeKernelIntent({ beforeVoids })` asks with what a change of control voids, before the key signs; `describeControlVoids(intent, control_voids)` has the words. `checkCosigning` says the same
  to everybody who adds a signature.
- `execute.wait()` ends when the gateway has closed a payment from a kernel account at `executed` (no record on Accumulate will come); before, it ran to its limit. `intentOutcome(tx)` is then
  `terminal`, and has `partial: true` when only a part of the payment ran. `describeKernelEnd(tx)` says how it ended and whether its evidence is there yet. All reason codes of the gateway are described.
- `verifyPaymentEvidence(src, { expectedState })` answers for storage slots in `legs[].expected_state`, as `verifyEvidenceFile` does for one file.
- A kernel payment or call to the zero address is refused: by the builder (`KERNEL_BUILD_INVALID`), and as the finding `zero_target` in an entry from elsewhere, which can still be read and voted down.
- `writeKernelIntent` takes `beforeSign`: asked before the gateway hears of the intent, with a CONTROL's changes in plain words (`describeKernelControl`). After the yes
  the review runs again. Its signer may be asynchronous, and the result has the gateway's `status`. `openKernelIntent` prepares and checks one without signing.
- The receipt of a payment from a kernel account is built from its evidence, checked here leg by leg: `Receipt.proof.legs` has the verdict, the outcome, the target transaction and the
  finality level of each. Evidence that is not there yet is `pending`; before, every such receipt said that there was no evidence. `buildReceipt` takes
  `evidence` (nodes of further chains, blocks you vouch for, the Midnight release). New gap code `LEG_NOT_EXECUTED`.
- A yes to a change of who controls a kernel account is refused by `checkCosigning`, `inspectSigningData` and `execute.cosign` without `release` (the published list) or `acceptUnlistedVerifiers`.
- `isRetryable` is the gateway's own word for each of its codes, no longer the HTTP status: `WRITE_NOT_SEEN` (504) and 22 other codes with a 5xx or 429 are not retryable, `ACCOUNT_BUSY` and
  three other 409s are. From the moment a signature or a write may have left (any 5xx to it but the 21 codes the gateway marks `nothing_done`, a 408, no answer, or a later read of the same call that failed) an error has
  `outcomeUnknown: true` and is never retryable, whatever its code; `sent` names what left, by id and transaction, and `guidance` says how to find out, `idempotencyKey` is the key to repeat it with. The client repeats a write by itself only where the gateway says that a second one does no harm,
  and not after a timeout or an answer without a code. `PREPARED_REQUEST_GONE` counts as such a failure: its `guidance` says to read the first transaction,
  not to prepare it again. The kernel set-ups do not give a signature again of which nobody knows what became.
- `DRIP_UNAVAILABLE` is not retryable and not repeated: nothing was sent, and the same key is refused.
- A kernel payment whose transaction header has exactly 64 bytes is not signed (`KERNEL_HEADER_FORBIDDEN`): no light client can prove it. The gateway adds the memo `CERTEN_KERNEL_V1` there.
- `checkCosigning` and `inspectSigningData` read the payments and control changes of kernel accounts, on EVM and on Midnight, from the transaction's own bytes, so an account
  that needs more than one signature or a second key book can finish or refuse them. Before, every such vote ended in `SIGNING_DATA_MISMATCH` at the memo. The summary names the account,
  the chain, each payment or change and the end of the window. A yes is refused when the entry cannot be read whole, when its header has 64 bytes and when its window is over; a no and
  an abstention always pass and say what was wrong.
- `VENDORED_ERROR_CODES` has all 147 codes of the gateway; it lacked 76.
- What a kernel tool signs next is read from `accumulateRpc`, by default `DEFAULT_ACCUMULATE_RPC` (the public Kermit node), and never from the node that the gateway names.
- `giveKernelOwnAuthority` signs only after `beforeSign(plan)` returned true. Without it the answer is `{ state: 'planned', plan }` and nothing is signed. A change that waits on
  Accumulate already is signed, and no second one is made. `setupKernelAccounts`, `warmUpKernelAccounts`, `separateKernelControl` and `openKernelAccounts` take `beforeSign` too;
  `kernelSetupPlan` and `kernelSeparationPlan` return the plan alone. Every step of these set-ups that waits on Accumulate already is signed, not made again: the plan names its
  transaction (`steps[].pending`) and the key books whose holders sign elsewhere (`waitsFor`). Of a transaction that waits, the vote of a key counts only for the version of the page it was given to,
  and the word of a delegate not beside votes for an older one. One whose header has anything but its principal and initiator is never signed: `KERNEL_WAITING_DIFFERS`. `sponsorKeysFrom` says who named the sponsor's keys.
  New refusals: `SIGNING_DECLINED`, `KERNEL_PLAN_CHANGED`.
- Storage slots: `contractCall.expectedState` names slots with the value that a kernel payment must leave in them, `legs[].expected_state` says what became of each (`StatedSlot`), and the webhook
  `transaction.effect_not_shown` lists those with another value. `verifyEvidenceFile(file, { expectedState })` checks them from the evidence file alone: `met`, `not_met` with `found`, or `not_shown` with the reason.
- What the gateway says of the approvers is typed: `StatedApprovers` (`checked`, `stated`, `not_shown`) at `evm_legs[].approvers` of `TransactionEvidence`, and the webhook `transaction.approvers_shown`.
  `verifyPaymentEvidence` has a note when the evidence does not show the names that the gateway calls checked.
- `verifyPaymentEvidence` and `paymentVerdictOfFile` give `legs[].approvers`: who approved a verified leg (keys, pages, delegates), or null when the evidence does not show it. A leg read through a
  share link has a note that the link says nothing of later corrections. A leg on Midnight says itself that the results account was not asked about it.
- A payment is `verified` only with evidence for every leg, by the number of legs its own transaction has. `PaymentEvidenceSource` has `statedTxHash` and `statedLegCount` for what the
  gateway says (`legCount` is gone), and `txHash` is what the caller asks about: `loadPaymentEvidence(client, id, asked)`. An entry of the attestors counts for the leg it proves, once.
- `verifyEvidenceFile` also answers `about` (transaction, leg, chain, number of legs), and no longer refuses the right payment as `other_payment` when a part of the file is missing.
- `shareEvidenceOrProof(client, id)` makes either kind of link. A key without the scopes for evidence gets `EVIDENCE_SHARE_SCOPE_MISSING`. A list of evidence files that is none is
  `EVIDENCE_LIST_UNREADABLE`, and a file above 64 MiB `EVIDENCE_FILE_TOO_LARGE`.
- What can sign for the payment account and the control account together is limited as the gateway limits it: 32 key books, 100 key pages and
  1000 keys and delegates (`KERNEL_ACCOUNT_LIMITS`, `kernelLimitProblem`). Past them the set-up stops before anything is signed with
  `KERNEL_TOO_MANY_KEYS`, where the kernel order was refused after signing. One account alone past 32 books or 100 pages now also stops with
  `KERNEL_TOO_MANY_KEYS`; before, it stopped with `KERNEL_ACCOUNT_UNREADABLE`.
- `setupKernelAccounts` and `openKernelAccounts` make a second key book for the control account and need `controlKeys` (public keys, at least
  threshold + 1) and `controlSigners` for it. There is no default: without them they stop with `KERNEL_CONTROL_KEYS_MISSING`. Before, both data
  accounts obeyed the identity's one key book, so whoever could pay could also take the kernel account.
- One key book, a common key, a sponsor key or a book without a spare key is refused by name before anything is signed.
- `openKernelAccounts` writes the first entry of both accounts before it orders the contract, as the gateway asks.
- The control rules are the gateway's: each page entry is one vote (a key and a book in one entry count once), every single lost key is tried, a page
  barred by its `transactionBlacklist` from `updateKeyPage` or `updateAccountAuth` is no control, disabled authorities are counted, and a page needs the
  larger of its accept and response thresholds. `kernelSetupSteps` holds a control book that is there to the same checks as the set-up.
- `client.identity.checkKernel()` (`POST /v1/identity/{id}/kernels/check`) asks whether a kernel order would be taken now; `openKernelAccounts`
  asks it for every chain before anything is signed and refuses by the gateway's code. Needs a gateway with that route. A check that could not
  decide a rule (KERNEL_CHAIN_UNREADABLE, ACCOUNT_UNREADABLE) is said as "cannot be ordered yet", naming the rules.
- Every refusal comes before the first signature: `separateKernelControl` judges the books that will stay on the control account before it signs,
  and the warm-up (also in `openKernelAccounts`, before the set-up) settles who writes each first entry before it writes one.
- An account that exists and inherits is refused as before; one whose control account obeys the paying book is refused with `KERNEL_CONTROL_BOOK_SHARED`.

### Added
- `CertenAgent` works with a kernel account: `provision({ kernel })` and `linkChain(chain, { kernel })` make or find it with `openKernelAccounts`, `state.kernels` keeps it, and `transfer`, `token`
  and `call` pay from it when there is one, after the checks of `certen send`; the answer has `execution: 'kernel'` and `fromAddress`. A payment that a signer of the identity would not be asked for is refused
  (`KERNEL_ACCOUNT_LACKS_SIGNER`), and `governance.requireSigner` / `releaseSigner` reach the kernel account too. `share()` links to the evidence of such a payment. `beforeSign` on every action.
  Agents without a kernel account do as before, and their saved state loads.
- The evidence of a payment from a kernel account is checked here: `loadPaymentEvidence` (your own payment) or `fetchSharedEvidence` (a share link, no key), then
  `verifyPaymentEvidence`, from `@certen.io/sdk/verify`. `client.transaction.shareEvidence()` makes the link. `TransactionEvidence` has `evm_legs`.
  Needs a gateway that serves the evidence of EVM legs.
- `verifyEvidenceFile` judges one downloaded evidence file of such a payment offline, and refuses it for another payment than the one named. `readEvidenceFileKind` says what
  a file is, and refuses one that is neither such evidence nor a CERTEN proof.
- `verifyPaymentEvidence` says for each EVM leg `finality_level`, 1, 2 or 3: how final the evidence proves its blocks, found here. When the gateway states a higher one, a note says so.
- `resultsAccount` (and `accumulateRpc`) of `verifyPaymentEvidence` and `verifyEvidenceFile`: CERTEN's results account on Accumulate, which says whether an outcome was corrected later. `standing` has
  the outcome that holds, what was written first and whether a person ruled. Evidence of a corrected outcome is refused (`outcome_corrected`). An account that is not named
  gives `not_known`. One that is named and cannot be read to its end, or has no entry of the leg, leaves the leg `not_established`: the check was asked for. `readResultsAccount` reads it, and nothing but the node you name is asked.
- What the gateway says of a corrected outcome: `legs[].corrections` (`KernelLegCorrection`), `corrected_from` on the webhooks of a payment (`WebhookKernelPayment`), and `gateway_correction` on a leg of
  `verifyPaymentEvidence`, with a note. Evidence of another outcome than the one that the gateway says holds now is not `verified`.
- Webhook events `transaction.evidence_pending` (a leg ran, its evidence is not there yet, and the outcome can still change) and `transaction.effect_not_shown`, with their payloads.
- `intentOf` reads the intent once for `loadPaymentEvidence` and `loadProofEvidence`, which take it as their last argument.
- `giveKernelOwnAuthority` gives a data account that inherits its authority a list of its own, with exactly the key books that hold it today, in one
  transaction that each of them signs. It refuses what would change who holds the account. The set-up's refusal of such an account now names it.
- `separateKernelControl` gives the control account of an account set up earlier its own key book, and `warmUpKernelAccounts` writes the first entries
  that are missing. `kernelSetupSteps` says beforehand what will be signed, and by which key page.
- `moreSigners` for a payment page that needs several signatures.
- The webhook events `kernel_account.at_risk` and `kernel_account.well`.
- `KERNEL_ACCOUNT_RULES`, `KernelAccountRule` and `isKernelAccountRule`: the rules a problem of `kernel_account.at_risk` names (`problems[].rule`).

## 0.18.0 — shielded Midnight transfers: shielded addresses, and the pre-sign check of a shielded or token leg (unreleased; tag sdk-v0.18.0 publishes it)

Needs `@certen.io/proof-verify` `^0.6.0`.

### Added
- `parseMidnightShieldedAddress(value)` reads a shielded address (`mn_shield-addr_<networkId>1...`, `mn_shield-addr1...` on mainnet) as
  `{ coinKey, encryptionKey, networkId }`. The payload must be exactly 64 bytes (coin key, then encryption key), and neither key may be zero,
  as the validator's `ParseShieldedAddress` reads it. Also added: `midnightShieldedAddress(coinKey, encryptionKey, networkId)` and
  `midnightShieldedAddressHrp(networkId)`.
- `MidnightTargetKind` includes `shielded`. With it, `normalizeMidnightAddress` and `recipientAddress` take a shielded address on their
  network only (hex cannot carry both keys) and answer its coin key as `address`, beside `encryptionKey`.
- `execute.transfer` takes `targetKind`, `tokenAddress` and `tokenDecimals` and sends them in the intent, as the bridge's single-leg Midnight
  shape reads them.
- The pre-sign check (`legsFromIntent`, run by every `execute.transfer`) states a Midnight leg's token, as the bridge builds it:
  - `tokenAddress` (or `asset.address`) is the 64-hex token type, with `tokenDecimals` (or `asset.decimals`) an integer in [0, 36];
  - without a token, the leg moves NIGHT at 6 decimals;
  - the amount is exact in those decimals, in [1, 2^128), and at most 2^64 - 1 for a shielded coin.
  A shielded leg is stated as its coin key (`target`), `encryptionKey` and `token`. The verifier then refuses a leg that pays another
  encryption key or token than was asked.

### Changed
- A Midnight token transfer is no longer refused as "chosen downstream": on Midnight the token is its stated type.
- Refused before signing (`SIGNING_EXPECTATION_UNAVAILABLE`), each by name:
  - a shielded leg with no token, or with NIGHT's all-zero type (there is no shielded NIGHT);
  - a token without its decimals;
  - a symbol other than NIGHT with no token type.
  EVM legs are unchanged.
- `legsFromIntent` names an unknown `targetKind` as not "user", "contract" or "shielded".
- A verified Midnight outcome's layer evidence states `recipientKind`, and `recipientEncryptionKey` for a shielded recipient.
- `execute.transfer`'s funding check judges only the gas when a `tokenAddress` is named. The amount is then not in the native token.

### Fixed
- A read from the caller's own node (`evmRpcCall`: the chain id, a balance, a block header, `eth_call`, Midnight's `chain_get*`) is resent once,
  on a new connection and within the same deadline, when the connection is dropped under it before any answer. A node, or the proxy before
  it, closes a connection it has held idle; when this process was busy past that timeout, the next read was written to the dead connection
  and reported as "could not be reached". `send --rpc` lost its effect check this way on a loaded machine, right after the proof check: the
  receipt said `unreadable` where the node would have confirmed the transfer (EWA-F97 is the same failure, already fixed in the gateway
  client). A method that is not a read is never resent.

### Tests
- `test/evm-rpc.test.ts`: a node that resets every call arriving on a reused connection is still read, with at most one resend per read
  (fails before the fix); a node that drops every connection is still unreadable after one resend, and `eth_sendRawTransaction` is sent once.
- `test/midnight-chains.test.ts`: the Go shielded-address vector, its round trip, and the refusals (wrong network, wrong prefix, 32 or 65-byte
  payload, zero key, bad checksum); shielded and token legs stated from both intent shapes, and their refusals; a shielded pre-sign check passing,
  and refused for another encryption key or token.
- `test/signing-flow.test.ts`: `execute.transfer` of a shielded coin sends its kind and token and signs. It refuses a gateway that pays
  another token or encryption key, even when that leg's commitment is honest to it. It refuses a shielded transfer with no token.

## 0.17.0 — a Midnight leg's outcome verified, and compared with your own Midnight indexer and node (unreleased; tag sdk-v0.17.0 publishes it)

Needs `@certen.io/proof-verify` `^0.5.0`.

### Added
- **verifyEvidence checks a Midnight bundle's outcome.** The bundle's `5_execution_proof_midnight` is verified with proof-verify's
  `verifyMidnightExecutionProof`. With `midnightIndexer` and `midnightNode` (your own, both or neither), the transaction is then read from your
  indexer as the validators' observer reads it. It must hash to the result hash they signed. Your node must have the same block at its height
  and have finalized it. The outcome layer is:
  - `verified` only when both checks hold;
  - `failed` on a refuted component or any disagreement, which is named;
  - `not_checked` without your sources (the chain is then still the validators' report), or when Midnight's runtime is not installed.
  Each result is under `midnightExecution` (`verdict`, `chainCheck`).
- `observeMidnightTransaction`, `readMidnightFinality`, `compareMidnightWithChain`, `midnightComponentOf` and `MIDNIGHT_TX_QUERY` (the same query
  as the validators' observer).
- Errors, none of which is ever a pass:
  - `MIDNIGHT_SOURCE_INCOMPLETE` (one source without the other);
  - `MIDNIGHT_SOURCE_INVALID` (not http(s), or a credential in the URL);
  - `MIDNIGHT_INDEXER_UNREADABLE`, `MIDNIGHT_INDEXER_NO_TRANSACTION` and `MIDNIGHT_NODE_UNREADABLE`. These name the host, never the URL.

### Changed
- `verifyBundle`, which is synchronous and cannot load Midnight's runtime, answers a Midnight outcome `not_checked` and points to `verifyEvidence`.

### Tests
- `test/verify-midnight.test.ts` (14). The bundle the gateway served for a Preview transfer (proof 58e2891e) is checked against a localhost
  indexer and node serving Preview's recorded answers. Each disagreement fails by name: payment, account state, block, node block hash,
  missing block, not finalized.

## 0.16.2 — a reset on a reused connection resends only an idempotent request, and a write without an Idempotency-Key is never repeated (unreleased; tag sdk-v0.16.2 publishes it)

### Fixed
- **buildReceipt keeps its explorer link under load (EWA-F97).** A request written to a pooled keep-alive connection the gateway had
  already closed for idleness was answered with a reset and surfaced as `NETWORK_ERROR`, even with `maxRetries: 0`. An IDEMPOTENT
  request (GET, HEAD, OPTIONS, PUT, DELETE) is now resent once on a new connection after such a reset; it does not count against
  `maxRetries`.
- **A write is never sent again outside the caller's attempt policy (EWA-F126).** A reset on a reused connection does not prove the
  gateway never read the request, so a write carrying an Idempotency-Key is repeated only inside `maxRetries`, always with the same
  key. A CLI spend (`maxRetries: 0`) stays one attempt.
- **The counted retry no longer repeats a write without an Idempotency-Key** after no answer, a 5xx or a 408, where the work may
  already have been done; only a 429 (refused before any work) is retried for such a write. Idempotent methods and keyed writes retry
  as before.

## 0.16.1 — the optional verifier peer is raised to `@certen.io/proof-verify` `^0.4.4` (unreleased; tag sdk-v0.16.1 publishes it)

No API change. `@certen.io/sdk/verify` re-exports the verifier, and `^0.4.3` let an install resolve 0.4.3, which does not bind an outcome
evidence's `anchor.bundleId` to the settled call: a proof whose bundle id was changed was still answered verified (finding EWA-F70,
fixed in proof-verify 0.4.4). The peer range is now `^0.4.4`, so no install of this release can pair it with a verifier that lacks the binding.

## 0.16.0 — each intervention hands the named person the seat's record (released as sdk-v0.16.0)

Requires `@certen.io/proof-verify` `^0.4.3`: an agent pack whose decision log holds `intervention.recorded` (the record below, once the
seat accepts it) is refused by 0.4.2 as `log_kind_unknown`, and `@certen.io/sdk/verify` re-exports `verifyAgentPack`.

Finding AGT-F135 (transaction-controls INTERVENTION.md lines 3-5): every intervention is held by a named seat with a reason and recorded in
the seat's decision log. 0.15.0 required the seat and the reason and only echoed them back; nothing tied them to the act.

### Added
- **`seatRecord` on every intervention result** (`revokeGrant`, `revokeAgentKey`, `cancelByRejectVote`, `replaceAgent`): exactly the form
  the Console's `POST /agents/interventions` takes, `{ act, subject, seat, reason, txHash, keyTxHash?, replacedBy? }`, with `txHash` the
  64-hex Accumulate transaction that is the act: the Grant write (revoke), the pending transaction (reject), the retirement's write
  (replace, with `replacedBy` the new agent ADI). Each result also carries `recordedAtSeat: false` and `seatRecordStatement`
  (`SEAT_RECORD_STATEMENT`): the act is recorded in the seat's decision log only when the named person submits `seatRecord` at the seat
  (`SEAT_RECORD_ROUTE`, `POST /agents/interventions`) in a person session. The SDK holds no person session and records nothing there.
- **A hash the result does not have is absent, by name.** `seatRecord.absent` lists each missing hash with a code:
  `provider_signing_pending` (a provider-signed identity whose gateway has not returned the hash yet), `gateway_returned_none`,
  `tx_hash_unreadable` (the gateway's value, quoted, is neither a 64-hex hash nor a TxID) and, for `revokeAgentKey`,
  `grant_write_not_in_this_call`: its record carries the key operation as `keyTxHash` and no `txHash`, because a revoke's `txHash` is the
  Grant write.
- **`revokeSeatRecord(grantResult, keyResult)`** joins the two calls of a revoke into the one record the seat takes (`txHash` from the
  Grant write, `keyTxHash` from the key operation, each half's absence carried). Halves of different agents, seats or reasons, or passed
  in the wrong order, are refused (`INTERVENTION_MALFORMED`).
- **`openRejectVote(client, { identity, subject, txHash, signerUrl, publicKey, seat, reason })`**: the first half of `cancelByRejectVote`
  (the checks, the REJECT sign request, the seat record; nothing signed), for a caller that holds no key and has the signing data signed
  elsewhere. `cancelByRejectVote` is built on it, and so is the MCP tool `certen_agent_cancel_by_reject_vote`.
- `PrincipalWriteResult.writeSignedBy` (`principal` or `provider`): who signed the entry's write.
- Types `RejectVoteOpened`, `SeatRecord`, `SeatRecordPart`, `SeatRecordAbsence`, `SeatRecordAbsenceCode`, `InterventionAct`.

### Changed
- **`cancelByRejectVote` requires `subject`**, the agent ADI whose pending transaction is rejected (the seat record's subject; the
  authority's `identity` is not the agent). A call without it is refused before any request (`INTERVENTION_MALFORMED`).
- `revokeGrant` refuses a Grant head whose subject is not an agent ADI, and `replaceAgent` a registration whose `adi` is not one, before
  anything is signed.

## 0.15.0 — a principal's agent: enrollment, Grant, mandate, revoke, cancel by reject vote and replace (2026-11-21)

Requires `@certen.io/proof-verify` `^0.4.1` (an executed agent payment's evidence pack must name its destination transaction).

### Added
- **Agent enrollment state** — `agentEnrollmentState`, `agentAuthorityOperation`, `agentBookDisableOperation`, `isUnderAdi`: the steps that put the principal's book on the agent's ADI and key book as a required authority and disable the agent's own book, judged from the chain.
- **Principal entries** — `registerAgent`, `issueGrant`, `issueMandate` (and `buildPrincipalEntry`, `writePrincipalEntry`, `entryHash`, `entryTag`, `envelopeDigestHex`, `canonicalJson`, `coreVerdict`): the principal registers its agent, issues the Grant and signs the mandate through the gateway's data operations, each judged with pinned copies of the core profile functions before anything is signed (`PRINCIPAL_ENTRY_REFUSED_BY_CORE`).
- **Intervention** — `revokeGrant`, `revokeAgentKey`, `agentKeyRemoval`, `revocationOf`, `cancelByRejectVote`, `replaceAgent`: revoke (the Grant superseded with ended validity, the agent's key replaced by the owner's), cancel a pending intent by a required authority's reject vote, and replace the agent under the same Grant lineage. `EXPOSURE_WINDOW_STATEMENT` is the sentence every revocation surface carries: a payment already certified before a revocation can still execute inside its window.

## 0.14.1 — requires the verifier that reads the initiating-signature member (2026-11-13)

No change to the SDK's own code. The floor of `@certen.io/proof-verify` is raised to `^0.3.1` so a fresh install cannot keep 0.3.0 in the tree: `verifyEvidence` (and `./verify`) judge evidence 2.1 with it, and 0.3.0 ignores the member `initiatingSignature` that rules v16 of the validators add, so for a transaction initiated by a separate, non-voting initiator it reports the role as declared (`g1_initiator_signature_not_carried`) and does not verify S3. 0.3.1 proves the member or refuses the document by name.

## 0.14.0 — evidence 2.1 through `verifyEvidence`, body-less POSTs, and proof-cycle timing that matches the gateway (2026-11-06)

Needs `@certen.io/proof-verify` with the 2.1 layer report (same release).

### Fixed
- **`verifyEvidence` verifies the proofs the gateway serves today (evidence 2.1).** It registers the finality kinds and judges the finality section (S7) against the Settlement in the bundle's own execution component (header and inclusion proofs, which the verifier checks itself), only for a document that carries a finality section. A verified result's `covers` names `S7(<level>)` and `S6`; without a header of your own the outcome stays `not_checked` and the result `partial`. `verifyBundle` stays synchronous and takes an optional `base` verification; called without one it does not judge S7.
- **A request with no body carries no `Content-Type`.** The client set `application/json` on every request, so a body-less POST (the gas drip) was rejected by the gateway as malformed JSON before its route ran, whether or not the drip was enabled, and the real reason (`DRIP_DISABLED`) never reached the caller.
- **`execute.wait()` defaults to 90 minutes (interval 15 s), not 6 minutes (8 s).** A proof cycle takes minutes, not seconds: measured on the hosted gateway, recent `on_demand` intents took a median of about 26 minutes and a p90 of about an hour, so the old budget ran out on most healthy intents. A wait that runs out is still `CertenWaitTimeoutError`, which says the intent may yet complete. **Behaviour change** for callers that relied on the default to give up early: pass `timeoutMs`.
- **`doctor` stops calling an intent stalled after 15 minutes** (now 90): a healthy one routinely takes longer.
- The "60–110 seconds" claim is removed from the documentation, JSDoc and `llms.txt`.

### Added
- `checkGovernanceSigning({ pinnedAuthorities })`, for the gateway's pin of inherited authorities (see `@certen.io/proof-verify`).
- **`proof.contractIdentity(proofId)`**: `GET /v1/proof/{id}/contract-identity`, the contract-identity state the validators recorded for a proof, returned as the gateway sent it.
- **`TransactionResponse.finality`** and the **`ProofFinality`** type: how far each proof has been carried toward finality on its own chain, as the validators recorded it. The gateway already returned it; the type did not declare it.

## 0.13.0 — webhook signing and verification, and webhook deliveries you can ask for by status (2026-11-01)

### Webhook signing and verification

Additive. The gateway has always signed every webhook delivery and its customer guide has always told receivers to `import { verifyWebhookSignature } from '@certen.io/sdk'`; the SDK had no such export, so every receiver hand-rolled the HMAC. The scheme (`X-Certen-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>`, body = the payload's canonical JSON) was read from the gateway's signer and delivery code, and this release is checked against vectors produced by running that code.

#### Added
- **`verifyWebhookSignature({ body | payload, signature | headers, secret, toleranceSeconds?, now? })`**: the verdict as data (`ok`, or `reason` + `hint`). Verifies the raw bytes; `payload` accepts an already-parsed body for a framework that parsed it first. `secret` may be an array, for the window around a rotation (`secretIndex` says which matched). The signature is checked before the clock, so `timestamp-outside-tolerance` always means an authentic signature that is old or skewed, never a forgery. When a mismatch is the body having been re-serialized (the usual mistake) the hint says so.
- **`constructWebhookEvent`, `constructWebhookEventFromRequest`, `isWebhookEvent`**: verify and parse in one call (throws `CertenWebhookSignatureError`, status 400, `.reason`), for Node (`Buffer` + `req.headers`) and for Fetch-style requests (Next.js, Hono, Workers, Bun, Deno). `ReceivedWebhook` keeps the authenticated `payload` and `timestamp` apart from `type` and `deliveryId`, which come from headers the signature does not cover.
- **`signWebhookPayload(secret, payload, { timestamp?, event?, deliveryId? })`**: signs the way the gateway does, returning the body and the delivery headers, to exercise a receiver before the first real event. **`canonicalizeWebhookPayload`** is the gateway's canonical JSON (byte-identical on JSON values; it throws on a `Date`, `Map`, cycle or `NaN` where the gateway would sign `{}`).
- **`webhooks.checkDelivery(id, secret)`** and **`checkWebhookDelivery(delivery, secret)`**: reproduce the signature the gateway recorded for a delivery attempt, answering "is my secret the one it signed with?". The secret is used locally and never sent.
- **`webhooks.rotateSecret(id, { secret? })`**: the gateway has always accepted a caller-chosen secret (16-255 characters); the SDK could not send one. With your own value a receiver can be switched to accept both secrets before rotating, so there is no window of failed deliveries. Called with no argument it behaves exactly as before.
- **`WEBHOOK_EVENTS`, `WebhookEventPayloads`, `isKnownWebhookEvent`**: the events and the body of each, transcribed from the gateway's event registry (events are pushed, so they are not in the OpenAPI document). **`WebhookDelivery`** now declares the fields the gateway returns (`last_error`, `dlq_at`, `signature_version`, `signature_hex`, `signed_at_unix`, `signed_canonical_payload`, `delivery_id_header`).
- Error codes `WEBHOOK_SIGNATURE_INVALID` (400), `WEBHOOK_SECRET_INVALID` and `INVALID_WEBHOOK_OPTION`.
- Guide: `docs/guides/receive-webhooks.md`.

#### Behaviour worth knowing
- **A missing, empty or shorter-than-8-character secret throws `WEBHOOK_SECRET_INVALID` instead of verifying.** HMAC under an empty key is computable, so a receiver that read an unset environment variable as `''` (the gateway guide's own snippet does) would accept a forged delivery. `toleranceSeconds` must be finite; to check an old capture pass `now`.
- Portable: the HMAC is built on the SDK's existing `sha256.ts`, so it is in the browser entry and runs without `node:crypto`. It is held to RFC 4231 and to `node:crypto` at every length around the block boundary.

### Webhook deliveries: ask for one status, and a `WebhookEndpoint` that matches what `list` sends

Additive, plus one type that stops claiming a field the gateway does not send.

#### Added
- **`webhooks.deliveries({ status })` and `webhooks.deliveriesAll(pageSize, { status })`**: the gateway has always filtered `GET /v1/webhooks/deliveries` on `status` (and the OpenAPI document lists it); the SDK could not send it, so finding the dead-letter queue meant paging through everything. The filter is the gateway's, so a page is a page of that status. **`WEBHOOK_DELIVERY_STATUSES`** (`pending`, `delivered`, `failed`, `dlq`), **`WebhookDeliveryStatus`** and **`isWebhookDeliveryStatus`** name the four, taken from the CHECK constraint on the gateway's `webhook_deliveries.status` and from the code that sets each.
- **`webhookEndpointVerified(endpoint)`**: whether an endpoint passed its verification ping, from whichever field the route returned.
- `WebhookEndpoint` now declares `verified_at`, `last_success_at` and `consecutive_failures`, which `list` sends. `consecutive_failures` counts failed delivery attempts (every retry adds one) since the last success, and is what the gateway checks before it switches an endpoint off (`is_active: false`).

#### Changed
- **An unknown `status` throws `INVALID_WEBHOOK_OPTION` before the request.** The gateway does not validate it: `?status=DLQ` or `?status=succeeded` is answered with `{ deliveries: [] }`, which reads as "nothing has failed". `deliveriesAll` throws at the call, not on the first iteration.
- **`WebhookEndpoint.verified` is optional, and `verification_error` too.** They were typed as always present. Only `register` and `verify` send `verified`; `list` and `update` send `verified_at`, so reading `endpoint.verified` on a listed endpoint was `undefined`, and `!endpoint.verified` called every verified endpoint unverified. Code that read it as a plain `boolean` now needs a decision for `undefined`: `webhookEndpointVerified(endpoint)` makes it.
- `WebhookDelivery.error` is marked `@deprecated`: the gateway has never sent it; the reason is `last_error`.

## 0.12.1 — peer range follows @certen.io/proof-verify 0.2.0 (2026-10-26)

No code change; the optional peer `@certen.io/proof-verify` range moves from ^0.1.0 to ^0.2.0 (a caret range on 0.x does not cross a minor).

## 0.12.0 — the gateway asks: readiness, quote, credit top-up, gas drip, any-address balance, and the destination transaction (CLI UX, Phase G; 2026-10-17)

Additive. `@certen.io/cli` 0.12.0 and `@certen.io/mcp` 0.7.0 need this release, so it goes out first. Needs a gateway that serves the five operations (deployed 2026-10-16); against an older one each answers `ENDPOINT_NOT_ON_GATEWAY`. Two of the calls spend the platform's funds and are off unless the deployment's operator switched them on.

### Added
- **`chains.balance(chain, address)`**: the native balance of any EVM address on a chain the gateway serves, as a decimal string (`'0'` is a successful read of an empty account). Needs an API key. A mistyped address is refused before any request with `INVALID_ADDRESS` (a mixed-case address whose EIP-55 checksum fails names the correct capitalisation); a node that did not answer is `BALANCE_UNREADABLE`, never a zero.
- **`identity.readiness(id, { chain? })`**: the identity, whether its key is on its key page, its credits, optionally one chain's account and native balance, and the organisation's spendable balance, in one read. It reports facts and says nothing like "ready"; each section carries its own `state`. It does not check the key page against Accumulate itself, which `client.readiness()` does.
- **`identity.topUpCredits(id, { credits, idempotencyKey? })`**: sponsor-paid credits for the identity's key page (1 credit = $0.01; `credits` is a count, never ACME). Refuses anything but a whole number of at least 1 before any request. The gateway requires an `Idempotency-Key`: the SDK always sends one, yours if given, otherwise one it generates (the same one on its own internal retries), even with `autoIdempotencyKey: false`. Answered 202; `status: 'unconfirmed'` is returned as data, because the credits may have been applied.
- **`identity.drip(id, chain, { idempotencyKey? })`**: a testnet gas drip to the identity's own deployed account. The request carries no body: the destination is the gateway's record and the amount is the operator's. `sent`, `skipped` and `unconfirmed` are all answers.
- **`transaction.quote({ intent, proofClass? })`**: what an intent would cost and whether it would be admitted, with nothing created, charged or signed. An estimate (`estimate: true`), with the gates it checked and the ones it did not.
- **`TransactionResponse.destination`** (`TransactionDestination`): the one transaction the intent made on its destination chain, **as the validators recorded it**. Not verified by the gateway; null until recorded and null for an intent on several chains.
- **The eleven error codes the gateway added are known to the SDK** (`BALANCE_UNREADABLE`, `CREDIT_TOPUP_DISABLED`, `CREDIT_TOPUP_LIMIT`, `DRIP_DISABLED`, `DRIP_LIMIT`, `DRIP_RECIPIENT_REJECTS`, `DRIP_TESTNET_ONLY`, `DRIP_UNAVAILABLE`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_ADDRESS`, `PROOF_V2_NOT_AVAILABLE`): they are in `VENDORED_ERROR_CODES`, so `doctor` no longer reports the gateway as ahead of the SDK for them, and in `docs/errors.md`.

### Changed
- **`CertenError.isRetryable` is false for `CREDIT_TOPUP_DISABLED` and `DRIP_DISABLED`** (both 503): a feature the operator has not switched on does not switch on by retrying, so the client's automatic retry no longer repeats them.
- The vendored spec is refreshed to the deployed gateway (131 operations): the five above, `GET /v1/proof/{id}/v2` (no longer a pending route), `destination`, and `signing_data.transaction` / `signing_data.signature_metadata` on the prepare responses, which the SDK already read.

### Known
- `CREDIT_TOPUP_LIMIT` and `DRIP_LIMIT` are 429s the gateway's catalogue marks retryable, so the client retries them a few times with backoff. They are daily and cooldown limits, which an immediate retry cannot clear, as `PLAN_QUOTA_EXCEEDED` already is. The SDK mirrors the catalogue (a test requires the two to agree); the fix belongs in the gateway's catalogue first.

## 0.11.0 — readiness, gas, receipts and sending from an identity (CLI UX plan, 2026-10-16)

Additive: every item is described in the sections that follow, and nothing that works today is removed or renamed. Three behaviours get stricter, and each is a fix or can be bypassed:
the funding guard on `execute.contractCall` / `execute.transfer` now also refuses an account that is positively known to be short (`skipFundingCheck: true` bypasses it exactly as before);
`verifyEvidence` and `verifyBundle` no longer read a missing or empty block header as agreement; and `fetchSharedProof` refuses to be redirected off the origin it was pointed at.
`@certen.io/cli` 0.11.0 and `@certen.io/mcp` 0.6.0 need this release, so it goes out first.

### Included — a node for the recipient, and a share fetch that stays on its origin (CLI UX, Phase 6 follow-ups)

Additive, plus one hardening. A maintainer versions and publishes this; the MCP server's operator-configured node and share-origin rule need it.

### Added
- **`effectRpc` on `buildReceipt`**: a node used ONLY to read the recipient's balance (before the execution block and at it). It never closes the proof's execution layer; that is `header`'s job (or `rpc`'s). For a process that takes the block header from its caller but has a node of its own for the one thing a header cannot say, whether the value arrived. Where `rpc` is also given, the recipient is read from `effectRpc` and the proof layer from `rpc`. Checked and reported exactly as `rpc` is (the chain id first, no credential, no redirect, only the host shown). `header` together with `rpc` is still `CONFLICTING_OPTIONS`; `header` together with `effectRpc` is the case it is for.

### Changed
- **`fetchSharedProof` refuses to be redirected off the origin it was pointed at** (`FOREIGN_ORIGIN_URL`, `source: 'redirect'`, not retryable). It sends no credential, so nothing could leak, but a host that was allowed (by a server's operator, or by a person typing a link) must not be able to send the request somewhere nobody chose by answering `302`. The authenticated client has refused this since RB7b; the standalone redeemer follows the same rule now. A redirect within the origin (a moved path) still works. A caller that relied on a share link redirecting to another host will now get that error.

### Included — a block header you fetched yourself (CLI UX, Phase 6)

Additive. Nothing that works today changes. A maintainer versions and publishes this; the MCP server's `certen_receipt` and the checked `header` of `certen_proof_verify` need it.

### Added
- **`header` on `verifyEvidence` and `buildReceipt` (`@certen.io/sdk/verify`)**: a block header you fetched from a node you trust, `{ receiptsRoot, hash?, number? }`, compared with the proof's execution layer. It is the way to close that layer when the process must not call a node of its own (a server an agent drives, which must not probe the network it sits in), where `rpc` has the SDK fetch the header itself. It cannot read the recipient's balance, so a transfer's effect stays `unchecked` and the receipt is not `verified`. `header` together with `rpc` is `CONFLICTING_OPTIONS`; in `buildReceipt` both this and a bad header are refused before the first request, so they are never turned into a "gap".
- **`assertComparableHeader(header)`** and the `ComparableHeader` type: the one check of a header a caller hands in. A header is a comparison only if it carries the receipts root the proof commits to (`0x` + 32 bytes). `hash` and `number` are checked when present, and a malformed one is refused rather than ignored. Throws `INVALID_HEADER` (status 0) naming the field, never the value. Returns only the three fields that are compared, with `number` as a string.

### Fixed
- **A header with nothing to compare no longer reads as a comparison that passed.** `verifyBundle` compares the fields a header has and finds no disagreement in the ones it lacks, so `{}` (or a bare block number, which the bundle itself states) made the execution layer `verified` with `headerCheck.ok: true`. `verifyEvidence` and `buildReceipt` now refuse it with `INVALID_HEADER`; `verifyBundle` itself is unchanged (it takes whatever it is given: pass it a header through `assertComparableHeader`). This is the same hole the node fallback had before Phase 4 closed it.
- `verifyEvidence`'s `nodeConsulted` is now true only when a header was actually compared: a header handed in for a proof with no execution component compared nothing and no longer says it did.

### Included — the error codes the gateway publishes, as a constant (CLI UX, Phase 5)

Additive. Nothing that works today changes. A maintainer versions and publishes this.

### Added
- **`VENDORED_ERROR_CODES`**, exported from the default and browser entries: every error code this release knew the gateway to raise (the list `client.doctor()` already compares the live catalogue with, and which `packages/sdk/test/error-catalog.test.ts` holds equal to `spec/errors.json`). The CLI uses it to tell a code that `certen errors <CODE>` can explain from one it cannot, so that every failure can end with the one command to run next (`error.next`). A `readonly string[]`; it is a snapshot of this release, not the live catalogue (`client.admin.errors()` is that).

### Included — the receipt, and sending from an identity (CLI UX, Phase 4)

Additive, with one fix to a verifier that was too forgiving (below). Nothing else that works today changes. A maintainer versions and publishes this.

### Added
- **The receipt**: the one record of an intent, assembled. `assembleReceipt({ intentId, transaction, request?, proof?, effect?, registry?, previous?, … })` is **pure** (it makes no request) and returns a `Receipt` (`receipt_version: 1`): the ids to keep (the Accumulate transaction, the destination transaction with `destination_tx_source` saying whether it came from the **verified execution proof** or the validators' own `settlement_tx`, never a guess, and the proof id), four `stages`, the proof's verdict layer by layer, the `effect`, an explorer link where the registry names an EVM explorer, and a `verdict` of `verified` · `partial` · `failed` · `pending` · `unproven` with the `gaps` that explain it. **The verdict is the weakest honest reading**: a PARTIAL or NO EVIDENCE proof is never verified, a proof that could not be fetched is `unavailable` (not the same as there being none), and a verified proof whose value-arrival check was `unchecked`, `unreadable` or `not_observed` is PARTIAL, so `gaps` is `[]` whenever the verdict is `verified`. Assembling again from fresher inputs keeps `created_at`, the request and the pre-signing snapshot. Exported from the default and browser entries, with `RECEIPT_VERSION` and the types (`Receipt`, `ReceiptVerdict`, `ReceiptProof`, `ReceiptStage`, `ReceiptGap`, `ReceiptRequest`, …).
- **`buildReceipt(client, intentId, options)` and `verifyEvidence(evidence, options)` in `@certen.io/sdk/verify`**, where the verifier lives. `buildReceipt` reads the intent (unless you hand it the one you just read), and for a completed one loads its proof evidence and verifies it **here** with `verifyBundle` (never reading a flag in the bundle as a verdict), compares the proof's block header with a node you name, reads the recipient's balance from it, and assembles. Each step may fail without failing the receipt: a gap is data. `verifyEvidence` is the part of `certen proof verify` that used to be inline in the CLI (fetch the header of the block the bundle says the action ran in, from a node you name, and compare), so the CLI's `proof verify`, `send`, `watch` and `receipt` cannot disagree about what a header check means.
- **`loadProofEvidence(client, target, known?)`** takes a third parameter, the intent as the caller has just read it (`{ proof_id, accum_tx_hash }`), so the target is not read a second time.
- **`client.execute.send(params)`**, with `SendParams` and `SentIntent`: a native transfer from an identity, with the ADI and the abstract account derived from it (one identity read, skipped when you pass them), the same way `contractCall` has always been derived by the CLI. Everything it refuses, it refuses before anything is opened or signed: a recipient that is not an address or whose EIP-55 checksum fails (`INVALID_ADDRESS`), an asset that is not the chain's native token (`UNSUPPORTED_ASSET`: what a token transfer moves is chosen downstream and cannot be checked before signing), a wei-looking or zero amount (`INVALID_AMOUNT`), a chain the catalogue does not know (`UNSUPPORTED_CHAIN`), an identity that cannot sign (`IDENTITY_CANNOT_SIGN`) or has no abstract account on the chain (`NO_ABSTRACT_ACCOUNT`). It is `transfer()` underneath, so the signing check is not optional and `beforeSign` can decline.
- **`execute.wait(id, { signal })`**: stop waiting when an `AbortSignal` fires. It throws `CertenError` `WAIT_ABORTED` (`details.intent_id`, `details.last_status`), wakes from its sleep at once, and **does not cancel the intent**, which keeps running on the gateway. Without a signal the wait is exactly what it was.
- **`toChecksumAddress(address)` and `evmAddressProblem(value)`**: EIP-55. A mixed-case address whose checksum does not hold is refused with the correct capitalisation named; all-lower and all-upper addresses carry no checksum and are accepted. It never throws for a refusal (a non-string is "a value of type …").
- **Your own node**: `checkEvmRpcEndpoint`, `evmRpcCall`, `readEvmChainId`, `assertRpcChain`, `readEvmBalance` and `readEvmBlockHeader`, hardened like the Accumulate key-page read: http(s) only, no username or password in the URL, no redirect followed, the reply bounded in size and time, no CERTEN credential sent. **Only the node's host is ever put in a message**, because hosted providers carry an API key in the path. `assertRpcChain` refuses a node on another network (`EVM_RPC_WRONG_CHAIN`, with `expected` and `actual`). Codes: `EVM_RPC_INVALID`, `EVM_RPC_UNREADABLE`, `EVM_RPC_ERROR`, `EVM_RPC_WRONG_CHAIN`, `EVM_RPC_CHAIN_UNKNOWN`, `EVM_RPC_NO_BLOCK`.
- **Did the value arrive?** `snapshotRecipient({ rpc, chain, address })` takes the recipient's balance before signing, after checking the node is on the chain, and `checkNativeTransferEffect({ chain, recipient, amount, rpc?, before?, atBlock?, sender? })` judges it afterwards: `confirmed` (the balance rose by at least the amount; "exactly" or "at least", since other transfers can be included), `not_observed`, `unchecked` (no node given: the gateway cannot read another address, and its report is never counted as the recipient), `unreadable` or `not_applicable`. It never throws: a node that cannot be read is `unreadable`, which is not the same as the balance not having risen. The sender's side (the abstract account, as the gateway reports it) is supporting evidence and never decides the state.
- **`estimateFee(client, chain)`**: what a send will cost, as far as the gateway has published it: the price book's `proof.execute` entry for the chain (or `*`) and the catalogue's gas reserve, labelled an estimate. Never throws: a price book that cannot be read, or has no entry, is `state: 'unavailable'`, not a number.

### Fixed
- **`verifyEvidence` (the code behind `proof verify --rpc`) no longer reads a node that has no such block as agreement.** When the node returned no block (pruned, lagging, or on another network), the header handed to the verifier was a bare block number, which `checkAgainstHeader` compared with itself, so the execution layer read `verified` against a node that never had the block. It now throws `EVM_RPC_NO_BLOCK`, and does the same for a header that carries no receipts root. In `buildReceipt` the node is then reported as not consulted (the gap `NODE_NOT_CONSULTED`, naming why) and the proof is checked without it.

### Included — funding a gas gap (CLI UX, Phase 3)

Additive. Nothing that works today changes. A maintainer versions and publishes this.

### Added
- **`gasFundingPlan({ chain, address, balance?, amount?, reserve? })`**: what to tell someone whose abstract account needs gas. The least that lets a transaction run (`minimum`: the catalogue's gas reserve, an **estimate**, plus any `amount` about to be moved), how much to send so the next few sends do not each need a faucet visit (`suggested`: ten reserves), what to send now given what the account already holds (`send`), whether the balance already clears the minimum (`satisfied`: an unknown balance is never satisfied), the faucet, an EIP-681 link, and the instructions in words, including the two-step route for a faucet that refuses a contract address. A chain with no estimate gets no number and says so, rather than a figure nobody measured. Words only: it names no CLI command.
- **`nativeTransferUri({ chain, address, amount? })`**: an EIP-681 request for a native transfer, `ethereum:<address>@<chainId>?value=<wei>`, with the amount as **integer wei computed with BigInt** (a float would print a value wallets refuse, and drop digits). `undefined`, never a guess, for a chain the catalogue does not know, an address that is not 20 bytes of hex, or an amount with more decimals than the token has. The address is used exactly as the gateway reported it.
- **`checkGas(client, { identityId, chain, amount?, tokenSymbol?, gasReserve? })`**: the gas check of `readiness()` on its own, for a caller waiting for one number to change. The same function `readiness()` calls, so a wait and `status` cannot disagree about when an account counts as funded; one request per call (the identity read). Never throws for a read that failed: an `unknown` check with the HTTP status in `data.status`, so a poller can tell a rejected key from a gateway having a bad moment.


### Included — readiness (CLI UX, Phase 2)

Additive. Nothing that works today changes, except that the funding guard on `execute.contractCall` / `execute.transfer` now also refuses an account that is positively known to be short (below), which `skipFundingCheck: true` bypasses exactly as before. A maintainer versions and publishes this.

### Added
- **`client.readiness({ identityId, chain, keyHash?, amount?, tokenSymbol?, gasReserve?, accumulateRpc?, scope? })`**: is this identity, on this chain, able to act right now, and if not, what is the first thing in the way? An ordered list of checks (`gateway`, `credential`, `identity`, `chain`, `key page`, `accumulate credits`, `gateway balance`, `gas`), each `ok` | `warn` | `fail` | `unknown` | `skipped` with a stable `code`, a `fix` in plain words (`text`, and a `url` where the SDK knows one) and the `data` the verdict was drawn from, plus `ready`, `state` (`ready` | `blocked` | `unconfirmed`), `first_blocker` and the resolved `context`. Never throws for a failed check, and **never ready over an unknown**: a check that could not be answered leaves the list `unconfirmed`. The same length however far the run got (a skipped check is reported, not omitted). `scope: 'context'` runs only what depends on the identity and chain. `summarizeReadiness(checks)` is the verdict rule, exported so a caller that adds a check of its own gets it from the same place. `READINESS_CHECKS` and `CONTEXT_CHECKS` list the names.
- **The key page, read from Accumulate**: `readKeyPage(url, { rpc })`, `verifyKeyPageHolds(url, keyHash, { rpc })` and `keyHashesOf(account)`. The documented `curl` to the Accumulate API as code. No CERTEN credential is sent to the node (it is a different origin), no redirect is followed, the reply is size-bounded and the wait is bounded. A page that could not be read is `unreadable`, never `absent`. It trusts the Accumulate node it asked and does not check a Merkle receipt; it does not use `@certen.io/proof-verify` (nothing is binary-encoded, and the verifier would put `node:crypto` in the browser entry). The gateway's two spellings of a key hash (a hex string, a serialised Node Buffer) are both read.
- **`assessGas({ chain, reading, amount?, reserve? })`** is the one comparison behind the SDK guard, the CLI guard and `readiness()`: `empty` | `short` (`kind: 'amount' | 'gas'`, with the `shortfall`) | `sufficient` (`estimated`: whether a gas reserve was part of the judgement) | `unknown` (carrying the reading). Exact integer arithmetic in base units; an unreadable balance is `unknown`, never zero and never funded. `nativeAmountOf` takes the native part of an amount (a token transfer's is none) and converts a wei `value`.
- **`CertenUnderfundedAccountError`** (`ABSTRACT_ACCOUNT_UNDERFUNDED`, never retryable).
- **The chain catalogue's `gasReserve`**, `gasReserveFor(chain)`, `parseUnits(value, decimals)` and `formatUnits(value, decimals)`. `gasReserve` is the native balance, in whole units, an abstract account should hold on top of any amount for one execution to be plausible. **It is an estimate, not a quote**: a planning figure (`ethereum-sepolia` 0.001, `base-sepolia` and `arbitrum-sepolia` 0.0001), not a measurement, because the gateway publishes no per-execution gas figure. Telcoin Adiri has none and is checked on the amount alone. Everything that shows it calls it an estimate and a caller can override it.
- **`doctor({ includeRegistry: true })`** also hands back the chain registry its first check read, and `readiness({ scope: 'context', registry })` takes one, so a caller that runs both pays for the public registry once. Without the option the report is exactly what it was.
- `wholeUnitAmountProblem(amount)`: the rule `execute.transfer` applies to a whole-unit amount (a decimal string; ten or more digits is wei), exported so anything that asks "could this be sent" applies the same one.

### Changed
- **The funding guard compares the balance with the amount and an estimate of the gas, not only with zero.** `assertFundedForValue` (used by `execute.contractCall` and `execute.transfer`) still throws `CertenUnfundedAccountError` on a balance that is positively zero and `CertenFundingUnverifiableError` on one it cannot identify, and never blocks on a portfolio it could not read or an account with no balance reported yet. It now also throws `CertenUnderfundedAccountError` for a balance that is positive but below the amount being moved (a fact), or below the amount plus the gas estimate (an estimate, said so). A contract call's `value` is wei and a transfer's `amount` is whole units: the guard now takes the unit explicitly (`amountUnit: 'base' | 'whole'`) instead of leaving it to the digits, and does not count a token transfer's amount against the native balance (`tokenSymbol`). `skipFundingCheck: true` bypasses all of it.

## 0.10.0 — RB7b: verify what you trust, sign what you see (2026-10-09)

Every item below is also described in the sections that follow, or in the 0.9.x entries it refines. **Breaking** changes are marked; the minor carries them (0.x).

### Breaking
- **Node 22 or 24.** `engines.node` is `>=22`; Node 18 and 20 are end of life and are no longer tested.
- **Every external-mode signature is checked before it is made** (`SIGNING_DATA_MISMATCH`, `SIGNING_DATA_ABSENT`, `SIGNING_EXPECTATION_UNAVAILABLE`, `SIGNING_VERIFIER_UNAVAILABLE`). There is no way to sign without the check, and it needs
  the optional peer `@certen.io/proof-verify` and a gateway that returns `signing_data.transaction` and `signing_data.signature_metadata`. Token transfers are refused rather than signed unchecked.
- **`ChainAvailability` state `not-served` is replaced by `unlisted` (`unknown_chain`) and `disabled` (`chain_not_enabled`).** A chain the gateway does not list and a chain it lists as switched off are different answers.
- **`proof.bundle()` is typed `Uint8Array`** (a `Buffer` under Node, so runtime behaviour is unchanged).
- **`execute.wait()`** knows `executed` (non-terminal, reported through `onState`; `until: 'executed'` is supported), `completed_unproven` (resolves, reason `execution_proof_unavailable`) and `expired` (a failure; it used to poll to the timeout).
  A timeout is `WAIT_TIMEOUT` and a missing proof assignment is `PROOF_NOT_ASSIGNED`; both are typed errors with the last status they saw.
- **A request, a `submit_url` or a redirect that leaves the gateway's origin is refused** (`FOREIGN_ORIGIN_URL`) before anything is signed or any credential is attached.
- **An empty, null or dot-only id in a path is refused** (`INVALID_PATH_PARAMETER`); every id, hash and token is encoded as one path segment.
- `admin.revokeApiKey`, `webhooks.remove` and the third 204 DELETE resolve `{ success: true }` / `{ deleted: true }` instead of `""`.
- Requires `axios >=1.20.0`.

### Added
- `@certen.io/sdk/browser`: a browser-safe entry (Web Crypto, portable byte helpers, a pure `sha256`), selected by the `browser` export condition. `CertenAgent`, `ed25519Signer`, `fetchSharedProof` and `decodeSharedBundle` stay Node-only.
- `@certen.io/sdk/verify`, `proof.portable()`, `beforeSign` and the signing checks (below).
- The chain catalogue, including Telcoin Adiri (a testnet; it needs `CERTEN_ENABLED_CHAINS` and the gateway listing it): `unknown_chain` and `chain_not_enabled`, checked before a request is sent.
- The SDK's own version in the `User-Agent` (none from a browser). `verifyReceipt` reports a runtime without ed25519 as `skipped`, never `ok`.

### Fixed
- A foreign `submit_url` or a plain 307 redirect used to receive the API key; ids such as `proof.get("a/../admin")` used to call another endpoint.
- Four load-sensitive tests (retry backoff, wait timeouts) no longer depend on machine load.
- `loadProofEvidence` (so `certen proof verify` and `certen_proof_verify`) refused any bundle whose content type was not JSON, but the gateway serves a JSON bundle as `application/octet-stream`; the execution component was dropped and the outcome layer reported as having no execution proof. The bytes are now decoded (JSON or gzip-compressed JSON) whatever the content type. Found by the first live proof, which now verifies end to end (exit 0) with `--rpc`.

### Included — every external-mode signature is checked first (RB7b Phase F)

### Changed (breaking)
- `execute.contractCall`, `execute.transfer`, `execute.cosign` and `CertenAgent`'s governance operations rebuild the transaction the gateway returned, recompute every hash and
  match it to the request before they sign, and refuse with `SIGNING_DATA_MISMATCH` (field named), `SIGNING_DATA_ABSENT`, `SIGNING_EXPECTATION_UNAVAILABLE` or
  `SIGNING_VERIFIER_UNAVAILABLE`. There is no option to sign without the check. **This needs a gateway that returns `signing_data.transaction` and
  `signing_data.signature_metadata`; against a gateway that does not, every external-mode signature is refused.** Release only after that gateway change is deployed.
- Signing needs the optional peer `@certen.io/proof-verify` (loaded on first use, so the API client keeps its one runtime dependency). In a browser, signing through the SDK is refused
  (`SIGNING_VERIFIER_UNAVAILABLE`) until the verifier runs there.

### Added
- `beforeSign(summary)` on `contractCall` / `transfer` / `cosign`: what the signature will authorise, after the check and before the signature; return `false` to decline (`SIGNING_DECLINED`).
  `OpenedIntent.signing` carries the same summary.
- `checkIntentSigning`, `checkCosigning`, `checkGovernanceSigning`, `inspectSigningData`, `legsFromIntent`, `CertenSigningDataError`.
### Included — verify a proof instead of trusting it (RB7b Phase E)

### Added
- `@certen.io/sdk/verify`: `verifyBundle` (one verdict per layer from a bundle or a proof v2 document), `loadProofEvidence`, `bundleInputOf`,
  `portableDocumentOf`, and everything `@certen.io/proof-verify` exports. An optional peer dependency, so the API client does not pull in the verifier.
- `proof.portable(proofId)` (`GET /v1/proof/{id}/v2`): the proof v2 portable document. A 404/501 is `PROOF_V2_EVIDENCE_NOT_SERVED`; the route is specified in
  the RB7b gateway notes and is not deployed yet, so it is listed in `tools/agentgen/pending-routes.json`.

### Changed
- Nothing in the default entry changes; a bundle's own `verified` flag is still returned as data and is not a verdict anywhere in the SDK.
### Included — transaction deadlines, header authorities, failure reasons

### Added
- `expiresAt` (Date | RFC 3339 string) and `additionalAuthorities` (acc:// key books, max 8) on
  `execute.contractCall`, `execute.transfer`, `transaction.create`, `agent.call`, `agent.transfer`
  and `agent.token`, sent as `expires_at` / `additional_authorities` and validated before any request.
  `expiresIn("30m")` and `parseDuration()` build a deadline. The checks mirror the gateway: authorities are
  trimmed, lowercased, stripped of trailing slashes, need a non-empty host, at most 512 characters, and at
  most 8 distinct after de-duplication; `expiresAt` must be 90 s (gateway minimum 60 s, plus latency margin)
  to 7 days ahead.
- `CertenHeaderAuthorityNotExecutableError` for HTTP 422 `HEADER_AUTHORITY_NOT_EXECUTABLE`, with
  `guidance`. The gateway refuses header authorities by default because validators do not yet execute
  intents that carry them.
- `TransactionReasonCode` (now including `expired` and `expectation_unmet`), `CompletionBasis`,
  `describeReasonCode()`; `TransactionResponse` gains `reason_code`, `additional_authorities`,
  `expires_at` and `completion_basis`.

### Changed
- `execute.wait()` throws `CertenIntentFailedError` (a `CertenError`, code `INTENT_FAILED`) on a failed
  intent, carrying `reasonCode`; the message now includes the reason in parentheses.

## 0.9.0 — verify the outcome from the bundle's own bytes

### Added — `verifyExecutionProof`, `checkAgainstHeader`, `decodeSharedBundle`

A proof bundle now carries component 5, the execution proof: the receipt of the target-chain
transaction and the Merkle-Patricia inclusion proofs the validators' RB-2 gate verified against the
block header (raw trie nodes and the leaf value, so nothing has to be fetched). This module checks
it with no dependencies and no gateway:

```ts
import { fetchSharedProof, decodeSharedBundle, executionComponentOf, verifyExecutionProof, checkAgainstHeader } from '@certen.io/sdk';

const shared = await fetchSharedProof(link);                      // no API key
const bundle = decodeSharedBundle(shared.bundle)!;                 // the share endpoint returns bytes
const v = verifyExecutionProof(executionComponentOf(bundle)!, { address: LEDGER, topic0: CLAIM_PAID });
// v.ok: the receipt with these logs is in a receipts trie with root v.receiptsRoot
// v.expectedLogFound: the event is in it
const header = (await rpc('eth_getBlockByNumber', ['0x' + v.blockNumber.toString(16), false])).result;
checkAgainstHeader(v, header).ok;                                  // and that root IS block N's header
```

What it proves and what it does not, in the function's own words (`caveats`): the receipt is in a
trie with that root; that the root is the header of block N is the validator's statement until you
compare it to a header from an RPC you trust. keccak-256, RLP and the trie walk are implemented in
the module (Node has SHA-3 but not Ethereum's keccak padding); the test walks a real Base Sepolia
receipt at index 23 of block 46437431 to its root and refuses a tampered root, receipt or proof.

Bundles from validators older than certen-validator PR #5 carry no component 5; the verifier says
so rather than guessing.

## 0.8.2 — waits that survive a slow poll

### Fixed — `execute.wait` and `identity.createAndWait` no longer give up on one failed poll

Both loops threw on the first GET that timed out or met a 5xx, even with minutes left on the
caller's deadline. For `createAndWait` that also lost the new identity's id, so the next attempt
provisioned a second identity. Now a retryable failure (the client has already retried it) sleeps
one interval and polls again until the deadline; a terminal status or a non-retryable error still
ends the wait at once. Seen in the field on 2026-09-05: an identity poll that the gateway did not
answer for two minutes, and a transaction poll that timed out once while the leg completed on chain.

## 0.8.1 — the owner governs the key book too

### Added — `requireSigner(book, { account })` and `releaseSigner(book, { account })`

Accumulate authorizes each account by ITS OWN authority set, and a key book's default authority is
itself. So a policy signer named on the identity gates every spend but not `addSeat` /
`setThreshold` on the agent's page: an agent could reseat itself without its owner noticing.
`{ account: 'book' }` names the same book on the agent's key book (`acc://<adi>/book`), so who
may act for the agent is also the owner's decision, and the agent cannot undo it with its own key.
A full account URL under the identity is accepted too. Needs api-gateway with `account_url` on
authority operations (PR #34, deployed 2026-09-05).

```ts
await agent.governance.requireSigner('acc://owner-policy.acme/book');                     // every spend
await agent.governance.requireSigner('acc://owner-policy.acme/book', { account: 'book' }); // every seat and threshold
```

## 0.8.0 — an agent is one object

### Added — `CertenAgent`: one identity, any chain, every verb an autonomous agent needs

```ts
import { CertenClient, CertenAgent, ed25519Signer } from '@certen.io/sdk';

const signer = ed25519Signer(process.env.AGENT_SEED);          // or ed25519Signer() and persist .seedHex
const agent = new CertenAgent(new CertenClient({ apiKey }), signer);
await agent.provision({ name: 'seller-bot', chains: ['base-sepolia'] });
await agent.linkChain('arbitrum-sepolia');                      // same ADI, same key book, no new identity
const intent = await agent.call({ chain: 'base-sepolia', call: { target, functionSignature: 'ship(bytes32,string)', args } });
await agent.wait(intent.intentId);
const link = await agent.share(intent.intentId);                // a URL a stranger verifies with no account
await agent.governance.requireSigner('acc://owner-policy.acme/book');  // the owner's policy signer gates every spend
```

Every integration composed the resources by hand and made the same mistakes — the ASCII of a hash
signed instead of its bytes, a transfer with no ADI, a token amount in whole units, a governance
operation created and never signed, a share link minted before the proof existed. `CertenAgent`
is that composition written once and tested for each of those. It is escrow-free: an escrow ABI
is one partner's contract, and it belongs on top of `call()`, not inside the core.

`ed25519Signer(seedHex?)` makes a signer from a 32-byte seed, or a fresh key when called without
one. The agent holds a signer and hands the gateway signatures; the key never leaves.

`token()` moves an ERC-20 as a proof-gated `transfer(to, amount)` on the token contract, gated on
the `Transfer` event, with the amount in the token's base units. `governance.requireSigner(book)`
names a key book as a required authority, which is how the headless policy signer regulates an
agent without changing how the agent builds transactions.

### Fixed — `execute.transfer()` documented `amount` as wei; the wire takes WHOLE units

The bridge multiplies `amount` by the chain's decimals. This SDK said "base units (wei)" — the exact
inverse — so a caller following the doc would move 10^18 times what they meant, and `"1"` for one wei
would move a whole ETH, silently, on a funded account. The doc now says whole units, and
`transfer()` refuses locally, before any request: an integer of ten or more digits (that is wei in
every real case), a non-decimal string, and a missing `adiUrl` (which the bridge turned into a
bodyless 502). `ContractCall.value` is unchanged and IS wei, because it is forwarded verbatim.

## 0.7.1 — share links honour the TTL you asked for

### Fixed — `proof.share()` sent a field the gateway does not read

`share()` put the requested lifetime on the wire as `expires_in`. The gateway reads
`expires_in_hours`. The unknown field was ignored and the requested TTL silently discarded, so
**every share link got the 168h default** regardless of what was asked for — a link meant to expire
in an hour outlived its purpose by a week.

Nothing errored, and the response looked correct, so the only way to notice was to read the
returned `expires_at` and compare it with what you passed.

```ts
// now actually expires in 72h
await certen.proof.share(proofId, { expiresInHours: 72 });

// also newly plumbed through — the gateway has always accepted it
await certen.proof.share(proofId, { maxViews: 1 });
```

`expiresIn` is still accepted as a deprecated alias for `expiresInHours`, so existing callers keep
working — and now actually get the lifetime they asked for.

## 0.7.0 — one response shape, and nulls that stay null

**Breaking.** Requires a gateway from 2026-08 or later. An older gateway sends the previous shape and
this version will not read it; 0.6.0 and a current gateway are likewise incompatible. Upgrade both.
### Added — `selfSignup`: an organization from a keypair, with nobody in the loop

CERTEN is non-custodial, and every route to an organization still required a human — ours in an
approvals queue, theirs in a browser, or an existing customer handing over a registration token.
That made CERTEN a friction point in the one flow where it should be invisible.

The anchor is now an Ed25519 keypair: free to create, impossible for us to hold, needs no inbox and
no browser, and a credential the caller needs anyway since every CERTEN identity is an Ed25519 key.
One step does two jobs.

```ts
const { org, api_key } = await selfSignup({
  publicKey: myPublicKeyHex,
  sign: (nonceHex) => signWithMyKey(nonceHex),   // detached ed25519 over the nonce BYTES
});
```

`sign` is a callback rather than a key parameter, deliberately: the private half never reaches this
SDK. `requestSignupChallenge` and `completeSignup` are exported for callers driving the two steps
themselves.

Challenge-response, because one step is not enough — a caller signing something they chose proves
possession at a moment of their choosing and can be replayed forever. The nonce is server-issued,
single-use, short-lived, and optionally bound to the key at issue time so an observer cannot race to
answer it. **It is consumed whether or not the signature verified**, so a retry needs a fresh
challenge; a nonce that survived a failed check would be an oracle. One key provisions one
organization, ever.

### Added — `redeemRegistrationToken`, `client.registrationTokens`

An organization could only be born in a browser. Creation happened inside the Firebase login
exchange, so a platform could not provision its customers, a CI job could not create a scratch org,
and an agent could not take its first step — every automated path stopped and waited for a person.

A human still decides an org may exist; the decision and the provisioning no longer have to happen
at the same keyboard. An owner mints a token with `client.registrationTokens.mint()` (scope
`org:invite`), and whatever holds it calls `redeemRegistrationToken(token)` once to get a new
organization and its first API key.

`redeem` is standalone rather than a client method, for the same reason as `fetchOAuthToken`: the
caller has no credential, and obtaining one is the entire purpose.

What the new org will be — its plan, and what its first key may do — is fixed by the MINTER. A
redeemer able to choose those would be choosing what someone else is billed for. Operator and
wildcard scopes cannot be granted this way, and neither can `org:invite` itself, so one decision
cannot become an unbounded tree of organizations.

Single-use and claimed atomically, so a race cannot produce two organizations; expiring; revocable
until redeemed. Unknown, expired, revoked and already-spent tokens are all reported identically, and
the SDK says so in the error rather than letting a bare 404 read as a wrong URL.

### Added — machine authentication end to end

With this and client-credentials auth, the whole first-run journey now runs unattended: redeem a
token, get a key, create an identity, pay, prove the work. That path had never been testable without
a human in the middle, which is why the one journey every customer walks was the one with no
automated coverage.

### Changed — `billing.quoteById` returns `seconds_remaining`

It returned `status` and `expires_at` and left the caller to parse a timestamp and subtract against a
clock — on the value that decides whether a submission is refused partway through the work. The
seconds are computed here instead. `null` when the gateway sent no expiry, which is not the same as
zero and must not be read as it.

### Fixed — a gateway older than the client now says so

`certen pricing` against production answered `Error [NOT_FOUND]: Not Found`. The command is
advertised in the CLI's own `--help`, and the message gave no way to tell whether the key lacked
access, the resource was missing, or — the actual cause — `GET /v1/pricing` was not deployed yet.

Both cases are 404s, but they are cleanly distinguishable: an unmatched route carries no `code` and
a `Route GET:/v1/x not found` message, while every handler-raised 404 carries a `code`. An unmatched
route now raises `ENDPOINT_NOT_ON_GATEWAY`, naming the method and path and saying the deployment is
behind this client.

Clients and the gateway deploy separately, so this is not an edge case — it is the state of things
during every release window.

### Fixed — `webhooks.deliveries` documented a scope that did not work

This method said it required `webhook:read`. It did not: `GET /v1/webhooks/deliveries` was missed
when the webhook group moved off `admin:*` and still demanded an admin scope, so a key holding
`webhook:read` could list endpoints and fetch one delivery by id, and could not list deliveries at
all — the one thing the group exists for.

The same off-by-one gave `POST /v1/admin/org` a `webhook:write` alternative, letting a key scoped to
webhooks create organizations. Both are fixed in the gateway, and both are now enforced by tests
rather than remembered. Requires the 2026-08 gateway.

### Added — `identity.retrieveMnemonic`

The most dangerous gap on the surface. Creating an identity with `signing_mode: "provider"` never
returns the mnemonic inline — it returns a `mnemonic_retrieval.url` whose token is consumed
atomically on first read and expires in about ten minutes. Nothing in this SDK could issue that
request, so a caller who did not hand-roll HTTP lost the seed permanently, on the one flow where
CERTEN generates the key material.

Takes the URL from the create response, or an id and token separately. `parseMnemonicTarget` is
exported for anyone who needs to split it themselves.

`createAndWait` now carries `mnemonic_retrieval` through instead of discarding it — but it is a
safety net, not the path: that call may wait five minutes against a token that lives ten. For
provider mode, `create()`, collect, then poll.

### Added — `client.oauthClients`

Tokens could be obtained and revoked from code; the client that issues them could only be created by
a human in the portal. So an integration could authenticate itself and not provision itself.

`list`, `create`, `remove`, `rotateSecret`.

**The operations moved from `/v1/admin/oauth-clients` to `/v1/oauth-clients`**, with the new
`oauth:read` alongside `oauth:write`. Same misfiling webhooks had: the rows are org-scoped and the
create route already refused to cross orgs without admin scope, so this was always a customer
capability wearing an operator's path. Listing your own clients also required a WRITE scope, which
it no longer does. Existing `admin:*` keys still work.

### Added — `admin.errors`

The error catalogue was published on the gateway and then had no client method for a release, so the
codes stayed exactly as discoverable as before — by provoking them. Reads from the LIVE gateway,
which is the point: the vendored `spec/errors.json` is only as current as this release, and a
deployment ahead of it raises codes the local copy has never seen.

### Added — `billing.quoteById`

A quote could be issued and never read back. Someone who priced work, was interrupted, and returned
had to guess whether their quote was still good or burn it and let the price move. `quote()` creates;
this reads. Returns `status` alongside `expires_at`, which are the two ways a quote stops being
usable.

### Added — `fetchOAuthToken`, `refreshOAuthToken`, `revokeOAuthToken`

The whole OAuth2 token lifecycle was unreachable. A service using client credentials could obtain a
token only by hand-rolling HTTP, and could not give one back at all — so the response to a suspected
leak was to open a browser.

Standalone functions rather than client methods, for the same reason as `fetchSharedProof`: both
endpoints carry their credential in the BODY and need no API key. A service using OAuth holds a
client id and secret, so routing these through a constructor demanding `apiKey` would ask for the
one credential such a caller does not have.

Two behaviours worth knowing, both documented on the functions. A refresh token is single-use, and
replaying a spent one revokes its entire descendant chain — deliberate theft detection, so store the
new pair before doing anything else. And revocation deliberately never reveals whether a token
existed: success means "not valid now", not "was valid before".

### Added — `client.webhooks`

CERTEN has pushed events all along, with a delivery queue, a retry policy and a published
signature-verification guide. None of it had a client surface, so an endpoint could be registered
nowhere and a failed delivery could be neither seen nor retried — the worst shape for a push
mechanism, because a dropped delivery and an event that never fired look identical from outside.

`list`, `register`, `update`, `remove`, `rotateSecret`, `verify`, `deliveries`, `deliveriesAll`,
`delivery`, `redeliver`.

**The operations moved from `/v1/admin/webhooks/*` to `/v1/webhooks/*`**, and from `admin:write` to
the new `webhook:read` / `webhook:write`. The data was always org-scoped — every endpoint belongs to
the calling organization — so both the path and the scope overstated what this is: reaching your own
webhooks required a scope that also grants revoking every API key in the organization, attributing
payments and publishing price books. Existing `admin:*` keys still work.

### Fixed — `isRetryable` was wrong for two codes, in both directions

HTTP status alone decides retryability correctly almost everywhere, and gets exactly two cases
backwards. Both are now decided by the code:

- `IDEMPOTENCY_KEY_IN_FLIGHT` is a 409, which reads as "do not retry" — but it means an identical
  request is already running, and retrying the SAME key is the correct response. It was being
  treated as terminal, failing a request that would have succeeded moments later.
- `PLAN_QUOTA_EXCEEDED` is a 429, which reads as "back off and retry" — but it is a quota for the
  billing period, not a rate. Backing off never clears it, so the retries were spent for nothing.

### Added — 12 more error codes documented

The catalogue described 9 of the 40 codes the gateway can raise, and the gaps were the ones a client
most needs: `PAYMENT_REQUIRED`, `INSUFFICIENT_BALANCE`, `COMMITMENT_EXCEEDED`, `QUOTE_EXPIRED`,
`QUOTE_MISMATCH`, both idempotency codes, `SHARE_NO_LONGER_VALID`, and the throttles.

The gateway now publishes its catalogue at `GET /v1/errors`, and it is vendored here as
`spec/errors.json` exactly as the OpenAPI document is. A test relates the two: this SDK may not
document a code the gateway cannot raise, and the two may not disagree about status or
retryability. Previously they were unrelated lists, free to drift the moment either side changed.

### Fixed — the client-side rate-limit throttle, which had never worked and could hang a caller

Two bugs in the same few lines, found while making retries honour `Retry-After`.

`x-ratelimit-reset` is SECONDS REMAINING, not a Unix timestamp — the gateway sends `56` for a
60-second window. The SDK computed `Number(reset) * 1000`, producing an instant in 1970, so the
guard that waits for the window never fired. The throttle has never run.

Correcting the arithmetic alone would have been far worse than the bug: `reset` comes back on EVERY
response, so a corrected-but-unconditional version would sleep the full remaining window before
every request — turning a 60/min limit into roughly one request a minute. It now engages only once
`x-ratelimit-remaining` reaches zero.

Separately, that wait had no ceiling. A 429 carrying `Retry-After: 3600` parked the next request for
an hour inside the HTTP client, ignoring both `maxBackoffMs` and the per-request timeout, with no
way out. It is now capped at `maxBackoffMs`.

### Changed — retries honour `Retry-After`

Exponential backoff is a guess made without information; `Retry-After` is the gateway stating when
the window reopens. Retrying earlier cannot succeed, and each early attempt still counts against the
limit. The header wins when present, capped at `maxBackoffMs` and jittered.

### Changed — `error.details` carries the gateway's per-field validation entries

They arrived only on `body` before, which is not where anyone looks, so a tool rendering
`error.details` showed nothing for the one error class where per-field structure is most useful.
`retryAfter` keeps its place alongside.

### Added — `client.me()`

Who this credential is and what it may do, in one call: the organization (with its name), the
GRANTED scopes, and the key or the signed-in user depending on which credential was sent.

`GET /v1/me` accepted only a portal session until now, so a machine holding an API key could learn
neither its organization nor its own permissions — the two things anyone needs immediately after
minting a key. Clients resorted to probing endpoints and reading the 403s to guess.

Check `scopes` before starting a flow rather than after. A missing scope otherwise surfaces as a 403
partway through, by which point some of the work may already have happened.

### Changed — `identity.get()` takes `include`, and `createAndWait()` stops paying for data it discards

`GET /v1/identity/{id}` enriches with `governance`, `balances` and `pending` by default. Each is a
live query: governance and balances hit the network, and **balances runs once per linked chain**.
The parameter controlling this was neither in the OpenAPI document nor exposed here, so nobody could
opt out.

`createAndWait()` was the worst case. It polls every 3 seconds for up to 90 — around thirty rounds —
and reads exactly two fields, `status` and `can_sign`, both of which the gateway computes BEFORE any
enrichment runs. Every poll was fetching governance, per-chain balances and pending counts and
throwing them away. It now polls with `include: []` and does one enriched read at the end, so what
it returns is unchanged.

`identity.get(id, { include: [...] })` exposes the choice. Omitting the option omits the parameter
entirely, keeping the gateway default — sending `include=` and sending nothing are different
requests, and conflating them would strip enrichments from every ordinary read.

**This needs the matching gateway fix to do anything.** `?include=` arrives as an empty string,
which the route treated as falsy and turned back into the full default — so the one spelling that
reads as "give me nothing" was the spelling that fetched everything. Against a gateway older than
that fix, `include: []` is simply ignored rather than harmful.

### Changed — `transaction.listAll()` also stops on `has_more`

Every paged list on the gateway now publishes `pagination.has_more`, including `/v1/transactions`,
which previously echoed `limit` and `offset` with no way to tell the last page from a full one.
`listAll()` uses it and falls back to short-page inference against an older gateway.

### Changed — `paginate()` stops on `has_more` instead of guessing

The gateway now returns `pagination: { limit, offset, has_more, returned }` on the ledger, receipts
and payments lists. Eleven list endpoints paged three different ways and six reported nothing at
all, so walking one meant inferring the end from a short page.

That inference is wrong in one specific case, and it fails silently: **a final page that lands
exactly on the page size is indistinguishable from a full one.** So the walk either stops a page
early — reporting a partial ledger as complete, which for a reconciliation is worse than an error —
or spends an extra request discovering an empty page.

`paginate()`, `ledgerAll()` and `receiptsAll()` use `has_more` when it is present and fall back to
short-page inference when it is not, since the SDK is regularly pointed at an older gateway. A
server that reports `has_more: true` while returning no rows now terminates the loop rather than
spinning forever — a hang in an unattended script being worse than a wrong answer.

### Changed — `doctor()` distinguishes an entitlement outage from a component outage

The gateway now reports `entitlement_unpublished` and `entitlement_expired` as not-ready. When no
valid entitlement epoch is published, validators refuse EVERY intent on the fleet — an outage that
stops execution of work that already exists, as opposed to a dry sponsor, which stops identity
creation silently behind a 202. The two need different responses, so `doctor()` names them
differently instead of printing a reason token.

### Added — `fetchSharedProof()`, for the person a share link is FOR

The SDK could create a share, list shares and revoke a share — every operation for the sender — and
had nothing at all for the recipient, who is the reason the feature exists.

`fetchSharedProof(link)` is a standalone export, not a client method, and that is the point: the
endpoint takes no API key because "requiring a Certen credential to verify a Certen proof would
defeat the purpose", and putting the only client-side way to redeem behind a constructor that
demands an `apiKey` would have reimposed exactly that requirement.

Pass the link as received. The origin comes from the link itself — a proof shared from one
deployment is never fetched from another, where the token means nothing and the resulting 404 would
read as "this proof never existed". A bare token works too, with `baseUrl`.

A 410 is surfaced distinctly from a 404: the link WAS real and is now revoked, expired, or out of
views, so the recipient is told to ask for a fresh one rather than that the proof does not exist.
`proof.shared(link)` is the equivalent for a caller who already holds a client.

### Added — `client.health.ready()`, and a `doctor()` check that tells a CERTEN outage from your setup

`doctor()` proved the gateway was there with `GET /v1/chains`. That is a static registry read: it
keeps returning 200 while the database, the api-bridge, the proof service or Accumulate are down. So
a CERTEN-side outage and a broken local setup produced the same report — "gateway reachable: ok" —
and sent the reader hunting through their own configuration for a fault that was never theirs.

The new `platform ready` check reads the public readiness probe and names what is down, with a fix
that says explicitly there is nothing on your side to change.

The case that earns the round trip is `sponsor_below_floor`: when the onboarding sponsor runs dry,
identity creation returns 202 and then **never completes** — every visible signal says it worked.
Nothing else in the report could see it. A low-but-serving sponsor is a `warn` and does not fail the
run, because failing on it would train people to ignore the check.

`health.ready()` does NOT throw on 503. A not-ready answer IS the answer and carries the reasons;
turning it into an exception would discard the only useful part. It needs no API key, so a caller
whose credential is being rejected can still find out whether the platform is the problem.

### Changed — `createAndWait()` uses the cadence the gateway publishes

`POST /v1/identity` now returns a `polling` block: when to make the FIRST request, how often after
that, the typical total, and which statuses are terminal. It was a `status_url` and nothing else,
so every client invented a cadence — this one polled every 3 seconds starting immediately, against
an operation that is a chain of anchored Accumulate transactions and cannot complete in under a
minute. Roughly twenty requests spent before anything could possibly have changed.

An explicit `intervalMs` still overrides it completely, a gateway that sends no `polling` block
falls back to the previous numbers, and the published first-poll delay is clamped to the caller
timeout so a long advertised delay can never overshoot a short budget.

### Added — `client.transparency` and `billing.verifyReceipt()`

The transparency log had no client surface, which made the receipts unverifiable in practice. A
receipt's own instructions say to check its folded root against the signed head at that tree size —
and `/v1/transparency/heads/{treeSize}` was unreachable, so the instruction could not be followed
without hand-rolling HTTP. A verification procedure nobody can run is not a verification procedure.

`client.transparency` exposes `log()`, `heads()`, `head(treeSize)`, `consistency(first, second)`,
`priceBooks()` and `fx(id)`. None require an API key, deliberately: evidence obtainable only by
asking CERTEN could not settle a dispute with CERTEN.

`billing.verifyReceipt(id)` runs the whole procedure and returns a per-check report — digest
recomputed from the body, ed25519 signature checked against the PUBLISHED key set, salted leaf
recomputed, audit path folded and compared against a head fetched **separately**. Comparing the
proof with the `root_hash` that travelled inside it would prove nothing; the independent fetch is
the check.

It never throws for a failed check, and a check it could not run is `skipped` — which leaves both
`verified` and `complete` false. "I could not check" and "it checks out" are the two answers a
dispute must never confuse, so an unreachable log can never produce a pass.

Verified against a real signed receipt on a running gateway: digest, signature, inclusion and root
all reproduce; the anchor check correctly reports `skipped` when no anchored head covers the receipt
yet.

### Added — the evidence trail: `ledger`, `receipts`, `receipt`, `receiptProof`, `verificationKeys`

"What was I charged, and can I prove it?" The gateway has answered this from the start — an
append-only double-entry ledger, ed25519-signed receipts, RFC 6962 inclusion proofs against
Accumulate-anchored tree heads — and none of it had a client surface. For an audit or finance
function, evidence reachable only by hand-rolling HTTP may as well not exist.

- `ledger()` / `ledgerAll()` — every balance change, newest first. Corrections are new REVERSING
  entries, never edits.
- `receipts()` / `receiptsAll()` — each carries `signed` and `logged`; `logged` is what decides
  whether a proof can be fetched at all.
- `receipt(id)` — signature, computation inputs, and the gateway's own `verification` block.
- `receiptProof(id)` — the inclusion proof. **Store it with the receipt**: it stays valid forever
  against a head pinned on Accumulate, so the evidence outlives CERTEN's cooperation.
- `verificationKeys()` — the public keys, so a signature can be checked without trusting the
  response that carried it.

Read `covering_head`, not `head`, when asking whether a receipt is anchored. `head` is the head at
that tree size and may not itself be anchored, while a later anchored root still commits to the
leaf — so `head.anchor_status` reads "unanchored" for every receipt between anchors.

Verified against a real signed receipt from a running gateway using only what these methods return:
the digest recomputes from `body`, the ed25519 signature verifies against the published key, the
salted leaf hash matches, and the six-node audit path folds to `root_hash`. Nothing from the
gateway's own `verification` block was used — that block is CERTEN checking CERTEN, and its worth
is only that every check in it is reproducible, which is now what the SDK makes possible.

The list endpoints report no total and no `has_more`, so `ledgerAll()` and `receiptsAll()` infer
termination from a short page. That lives here once rather than in every caller that gets it subtly
wrong and reports a partial ledger as complete.

### Added — `billing.registerPayerAddress()` and `billing.payerAddresses()`

Register the wallet you pay from once, and every future deposit from it credits automatically — no
payment intent, no exact-amount matching, no expiry.

**The gateway's own 402 recommended this and no client could do it.** The PAYMENT_REQUIRED body
names `POST /v1/billing/deposit-addresses` under `how_to_pay.register_sender`, while this SDK
omitted it on the stated grounds that it required a signed-in portal owner rather than a machine
key. That was wrong — the endpoint authenticates with an API key carrying `billing:write`, which is
exactly what an autonomous caller settling its own refusal is holding. The advice in the refusal
pointed at a raw endpoint the reader had to call by hand.

An address belongs to ONE organization per chain; a duplicate is rejected with a 409 rather than
merged, because ambiguous attribution would credit the wrong customer.

### Changed — affordability is one call, and `doctor()` drops a round trip

`BalanceResponse` now carries `remaining_usd`, `pending_intents` and `uncovered_usd`. **Gate on
`remaining_usd`.** `spendable_usd` ignores work already committed, and CERTEN charges a
multi-signature intent when quorum is reached — which can be weeks after it was opened — so an
account can show a healthy spendable balance that is entirely spoken for and still be refused.

Reading the safe number used to require a second request to `/v1/billing/obligations`. `doctor()`
made exactly that call for exactly that one field; it no longer does, taking it from **5 round trips
to 4**. `obligations()` stays, and is still the way to see WHICH intents claimed the balance.

The fields are optional in the type because an older gateway does not send them. Clients fall back
to `obligations()` when `remaining_usd` is absent rather than treating `spendable_usd` as safe.

### Added — `billing.pricing()`, so prices stop having to be guessed

`quote()` prices ONE sku on ONE chain and needs the sku name up front. Nothing published those
names, and they are not guessable: it is `identity.provision`, not `identity.create`. Finding out
what onboarding cost meant guessing a name, reading the refusal, and guessing again.

`billing.pricing()` returns the whole catalogue in one call — every sku, every chain, and the
`price_book_version` and `price_book_hash` that quotes and receipts also carry, so a price seen here
can be traced through to the charge.

Read `mode` before reporting a number. `flat` means `platform_fee_usd` is the whole charge; `quoted`
means gas is measured at execution and added, so the figure is a floor. `max_charge_usd` is `null`
when uncapped and stays null — it is not flattened to a string or a zero.

Requires a gateway with `GET /v1/pricing` (2026-08 or later).

### Changed — `doctor()` asks the gateway one question once, and overlaps the rest

Measured against the live gateway before and after: **6 round trips to 5**, and **~1570ms to ~1195ms**
of wall time.

The credential check proved the key by reading the balance and then discarded the answer, so the
balance check fetched it again — two of six round trips spent asking one question twice. And the
remaining reads (portfolio, obligations, recent intents) answer unrelated questions but were awaited
one after another, so the command cost their sum.

They now run concurrently and the probe's balance is reused. The checks are still reported in the
same order with the same verdicts — only the I/O overlaps.

This is the command someone runs when they are already stuck, which is the worst moment to spend
latency on nothing.

### Added — `listAll()` iterators that need no adapter

```ts
for await (const tx of certen.transaction.listAll()) { … }
for await (const action of certen.pending.listAll({ identity })) { … }
for await (const { item, index, total } of certen.admin.auditLogAll({ from })) { … }
```

`paginate` has been exported since 0.2.0 and composed with nothing this SDK ships: it takes a
callback returning `{ items }`, and no method returns that shape — `list()` returns
`{ transactions }`, `shares()` returns `{ shares }`. Using it meant hand-writing the adapter it
should have contained, in every caller:

```ts
paginate((limit, offset) =>
  certen.transaction.list({ limit, offset }).then((r) => ({ items: r.transactions })))
```

An exported helper that cannot be used as shipped is worse than none, because it reads as a solved
problem. `paginate` and `paginateWithTotal` remain exported for endpoints the SDK does not model and
for paginating your own API.

`auditLogAll` yields `{ item, index, total }` rather than bare entries — that endpoint returns a real
total, and an audit export is long enough to want a progress line and long enough that a silent
early stop matters.

### Breaking — identity and deposit responses are no longer wrapped

The gateway used to nest the resource under a single key on some endpoints and return it bare on
others, with no rule distinguishing them. Four operations were the odd ones out and have been
flattened.

```ts
// before
const { identity } = await client.identity.get(id);
identity.can_sign;

// after — the response IS the identity, with its sub-resources beside it
const identity = await client.identity.get(id);
identity.can_sign;
identity.governance;          // unchanged: a joined sub-resource stays named
```

Affects `identity.create()`, `identity.get()`, `identity.update()`, `billing.payment()` and
`admin.createOrg()`. `IdentityResponse` now `extends Identity`, so an `IdentityResponse` is usable
anywhere an `Identity` was. `OrgResponse` carries `id` / `name` / `plan` / `created_at` directly.

`createAndWait()` and `execute.*` are unaffected — they return the same values as before.

The change is breaking, and was taken deliberately while there are no external integrators. The
alternatives were to break real callers later or to carry both shapes indefinitely. See the
gateway's `docs/api-conventions.md`.

### Fixed — a field with no value is `null`, not `""`

`proof_id`, `proof_bundle_url`, `accum_tx_hash` and `error_message` were typed `string` and arrived
as `""` when the gateway had no value. The gateway declared them `type: 'string'`, and its serializer
coerces a null to an empty string rather than rejecting it — so `proof_id` was `""` on all 205
intents in the production table, meaning every transaction response ever served.

`""` is falsy, so `if (tx.proof_id)` happened to work. `tx.proof_id != null` did not: it is **true**
for `""`, and that caller went on to request a proof by empty id. Worse for `error_message`, where a
completed transaction reported an error message that was merely empty rather than absent.

These are now `string | null` and the gateway sends a real null.

### Fixed — `can_sign: null` is no longer reported as `false`

`can_sign` is three-valued: `true`, `false`, and `null` meaning *the on-chain key page could not be
read*. The gateway declared it `type: 'boolean'`, and the serializer turned that null into `false` —
collapsing "we could not check" into "this identity cannot sign".

It rounded down rather than up, so nobody was told they could sign when they could not. What was
lost is the distinction: "definitively cannot sign, repair with `identity.update({ publicKey })`"
and "we could not check, retry" have different fixes, and callers were shown the first when the
truth was the second.

### Changed — `waitForPayment` no longer depends on watching the payments feed

The gateway now closes a deposit intent when its payment credits, however the payer was identified.
The feed watch is kept — the SDK is versioned independently and may be pointed at an older gateway,
and a deposit for the wrong amount still credits your balance without ever matching the intent.

## 0.6.0 — diagnosis, proofs, device authorization, and a guard that refuses to strand your money

### Added — `client.doctor()`

An ordered list of checks that **never throws for a failed check** — a diagnosis that cannot report
a broken setup is useless. Read `report.ok` and the per-check status. It catches, in order: gateway
unreachable, a credential rejected (401) or merely unscoped (403), no active identity, an abstract
account with no gas, a balance entirely committed to pending intents, an expired trial, and intents
that anchored but never executed.

The check list is the same length however far the run got, so a skipped check is visibly skipped
rather than absent. `CREDENTIALLED_CHECKS` is exported for callers that need to mark the same set.

### Added — `client.proof`, `client.chains`, `client.device`

`proof` covers the artifact, the bundle, custody, share links, and the Accumulate merkle receipt.
**A 5xx from the proof-service does not mean the proof is missing** — that service and Accumulate
fail independently, and the receipt keeps working when the proof-service does not.

`chains` is the public contract registry and needs no API key, which makes it usable before a
credential exists. `device` is the RFC 8628 device authorization grant, so a terminal can obtain its
own key without a human copying a secret.

### Added — `identity.createAndWait()`

`create()` returns 202 and provisioning continues, so its response says nothing about whether the
identity works. This waits for `status` terminal AND `can_sign === true`, and distinguishes all
three values of `can_sign`: `false` is a failure, `null` is UNKNOWN and never rounds up to ready,
and a timeout is neither success nor failure.

### Behavioural change — `execute.transfer` and `execute.contractCall` refuse an unfunded account

An intent that moves value from an empty abstract account is accepted, signed and submitted — every
call returns success — and then parks at `anchoring` forever, because the execution leg cannot run
on chain. Nothing in any API response says so.

Both methods now check first and throw `CertenUnfundedAccountError` before submitting. **The check
refuses only on a positively observed zero balance**: if the balance cannot be read, the intent
proceeds, because a guard that blocked on missing data would break real work every time the
portfolio view lagged. Opt out with `skipFundingCheck: true`.

It also normalizes the two spellings the gateway uses for a chain id — `GET /v1/portfolio` returns a
slug on some chain accounts and a numeric EVM id on others, in the same response.

## 0.5.0 — balance, funding, and a 402 that carries its own fix

### Added — `client.billing`

Balance, commitments, and adding funds. Two methods worth reading the docstrings for:

`obligations()` returns `remaining_usd` — spendable minus what pending intents will consume — and
that, not `balance()`, is the number to gate work on. A multi-signature intent can wait weeks for
quorum, so an account can hold a balance that is entirely committed and still be refused on its
next call.

`waitForPayment()` polls until a deposit is credited or its window closes, and RETURNS the terminal
status rather than throwing on expiry. An expired payment is an ordinary outcome the caller should
report, not an exception.

Registering a payer address is deliberately absent: it asserts that deposits from a wallet belong to
your organization, so it stays a signed-in owner/admin action in the portal rather than something a
machine key can do.

### Added — `CertenPaymentRequiredError`, and the response body on every error

**Behavioural change: HTTP 402 no longer arrives as `CertenBadRequestError`.** Code that caught
`CertenBadRequestError` to handle payment failures must catch `CertenPaymentRequiredError` instead.
The two were worth separating: nothing is wrong with a refused request — it is priced, valid, and
would succeed once funded — and a host product needs that distinction to choose between a top-up
prompt and a validation message.

The gateway mints a payment target with the refusal, and the SDK was discarding it: `details`
carried only `retryAfter`, so a body containing an address, an exact amount, a reference and a
deep link was reduced to a message string. `CertenError.body` now carries the parsed response for
every error, and the 402 subclass reads it through typed accessors — `shortfallUsd`, `quoteId`,
`resolution`, `portalUrl`, `cliCommand`, `pendingIntents`, `isCommitmentExceeded`, and a `summary`
fit to show a person.

`summary` exists so callers do not each re-derive the sentence and get the commitment case wrong:
under `COMMITMENT_EXCEEDED`, waiting for pending intents to settle frees the same capacity, so
advising only "add funds" is incomplete.

Never retryable, and it must not be retried: only money changes the outcome.


### Fixed — `execute.contractCall()` now works at all

**Breaking, type-level: `contractAddresses` is an object, not `string[]`.**

`execute.contractCall()` sent `contract_addresses: [contractCall.target]`. That field is an OBJECT
naming the CERTEN deployment (`anchor`, `anchorV2`, `abstractAccount`, `entryPoint`, `factory`) — not
your call target, and not a list. The endpoint rejected every such call with
`400 /contract_addresses must be object`, so the method had never worked on any chain.

It is no longer sent at all: the gateway applies the correct defaults. Pass `contractAddresses` only
to target a non-standard deployment.

Verified against production on base-sepolia: opened, signed and submitted, where the same call
returned 400 before.

### Fixed — `CreateIdentityParams.signingProvider` is an object

Declared `string` while the endpoint's schema is `{ type: 'object' }`, so a provider name was
rejected with a 400 naming a field the caller believed they had set correctly.

### Changed — the contract fixture now pins property TYPES

Both bugs above are the same class, and the contract test could not see either: it recorded property
*names* only, so it confirmed `contract_addresses` was an allowed key while the SDK sent it in a
shape the API rejects. The fixture now records each request property's JSON type and
`contract.test.ts` asserts it, with `number`/`integer` handled the way JSON Schema does.

### Fixed — `execute.transfer()` now works at all

**Breaking: `TransferParams.adiUrl` is required.** Not breaking in practice — every call that
omitted it failed, so there is no working code to break.

`execute.transfer()` returned a bodyless `502` on every invocation. The cause was not the gateway
being down: the upstream native-transfer path requires four fields that **do not appear in the
transfer shape the API documents** — `adiUrl`, `id`, `initiatedBy` and `timestamp` — and omitting any
one of them crashes it rather than returning a validation error. `adiUrl` is dereferenced with no
null check (`TypeError`), and `new Date(intent.timestamp).toISOString()` throws `RangeError` on
`undefined`. The equivalent multi-leg path defaults the last three for the caller; this one does not.

The SDK now supplies all four: you pass `adiUrl`, and `id`, `initiatedBy` and `timestamp` are
generated. Verified end-to-end against production — intent opened, signed externally, submitted,
`anchoring` → `completed` in 94s, and the resulting Accumulate transaction confirmed `delivered`
on kermit.

This is a workaround for certenIO/accumulate-api-bridge#1. Once that path defaults the three
generated fields, they become harmless no-ops rather than load-bearing.

`execute.contractCall()` was never affected — it sends the multi-leg shape, which is handled
correctly upstream.

### Changed — `Identity.can_sign` is now `boolean | null`

The gateway changed what this field means, and the type follows.

It used to be derived from a database column — effectively "was a public key supplied" — so it read
`true` from the moment the identity row existed. On 2026-08-01 an Accumulate outage killed
provisioning between "create the ADI under the sponsor key" and "swap the customer's key in",
leaving an ADI on chain held by the **CERTEN sponsor key** rather than the customer. The gateway
reported `status: "error"` and `can_sign: true` for it. On the one failure where the distinction
matters most, the field asserted the reassuring answer.

It is now derived from the on-chain key page: is this identity's key hash actually on it?

- `true` — the key is on the page. The identity can sign.
- `false` — the page was read and the key is not on it.
- **`null` — the page could not be read. Unknown, NOT usable.**

**Treat `null` as "do not proceed".** It is deliberately not `true`: an Accumulate outage is exactly
when a caller most needs to be told the truth is unavailable rather than handed an optimistic
default. If you were doing `if (identity.can_sign)`, that still behaves correctly — `null` is falsy.
If you were doing `if (identity.can_sign === false)`, add the null case.

## 0.4.0 — a reachable timeout, and error codes that match the documentation

Both of these were found by running the SDK against the live gateway. Neither is visible against a
mock that always answers JSON promptly, which is why neither was caught before.

### Added — `timeoutMs` client option

```ts
const certen = new CertenClient({ apiKey, timeoutMs: 90_000 });
```

The per-request timeout was hardcoded at 30s with no way to change it, and the ceiling was reachable
in ordinary use: `execute.proof()` falls back to fetching the Accumulate merkle receipt, which can
take longer than 30s. The call failed as `NETWORK_ERROR` and the caller could do nothing about it —
the SDK reported that a proof could not be retrieved when it existed and was simply slow.

This bounds a single HTTP request. It is not `execute.wait()`, which polls to its own budget
(default 360s).

### Changed — `execute.proof()` gets its own budget, and accepts an override

Proof fetches now allow 120s rather than the client default, and take an override:

```ts
await certen.execute.proof(intentId, { timeoutMs: 30_000 });
```

Retrieving evidence for an already-completed transaction is the call that should wait rather than
fail: nothing is pending on it, and the alternative is telling a caller their proof does not exist
when it does.

### Fixed — errors no longer report codes outside the documented catalog

An error response with no machine-readable `code` now maps to a documented code by HTTP status
(`502/503/504 → BAD_GATEWAY`, `500 → INTERNAL_ERROR`, `404 → NOT_FOUND`, and so on). A `code` the
gateway actually sends always wins; a status with no mapping still reports `UNKNOWN_ERROR`.

Previously any non-JSON error body left `data.code` undefined and produced `UNKNOWN_ERROR`. That is
not hypothetical — an edge-level 502 has a `text/plain` body, so **every edge 502 surfaced as
`UNKNOWN_ERROR`**, and code branching on `BAD_GATEWAY`, exactly as `docs/errors.md` instructs,
silently never matched.

`isRetryable` is derived from the HTTP status and was always correct, so retry behaviour does not
change. Only the reported `code` does. If you were special-casing `UNKNOWN_ERROR` to catch 5xx, you
can now branch on the documented codes instead.

## 0.3.1 — documentation links that work off GitHub

No code changes.

The README linked its guides with repository-relative paths (`../../docs/guides/...`). Those resolve
on GitHub and are **dead on the npm package page**, which renders the README standalone and where
`docs/` is not part of the tarball. Every guide link a reader followed from npm 404'd. They now point
at <https://docs.kompendium.co>, which publishes the same guides.

Also adds the documentation and API-key links to the top of the README, and corrects a link to the
policy signer that pointed at a GitHub org that does not exist.

## 0.3.0 — response types now describe what the API actually returns

**Breaking, at the type level only. No runtime behavior changed.**

Every response interface was camelCase (`intentId`, `signingData.dataToSign`, `adiUrl`,
`creditBalance`). The API is snake_case, and the resources do `return data` with no transformation —
so every one of those declared fields was `undefined` at runtime while TypeScript insisted it was a
`string`. The failure was silent in the worst way: code compiled, ran, and produced `undefined`
somewhere far from the cause.

`execute.*` was never affected. It was written against real responses and reads snake_case directly,
which is why the one flow that had been exercised end-to-end worked while the typed resources did not.

If you were already compensating with `as any` or reading snake_case at runtime, your code was
correct and keeps working — you can now delete the casts. If you were trusting the types, your code
was silently broken and will now fail to compile, which is the point.

### Changed — all response types are snake_case

`IdentityResponse` · `TransactionResponse` · `GovernanceResponse` · `SignResponse` ·
`PortfolioResponse` · `PendingActionsResponse` · `OrgResponse` · `ApiKeyResponse` ·
`ApiKeyListItem` · `AuditLogEntry` · `UsageSummaryResponse` · `ChainAccount` · `ChainBalance` ·
`PortfolioIdentity` · `PendingAction`.

### Changed — `create` and `get` no longer share a type

`POST /v1/transaction` and `GET /v1/transaction/{id}` return different shapes, and one
`TransactionResponse` covering both hid it. Same for governance.

- `transaction.create` → **`CreateTransactionResponse`** (`intent_id`, `signing_data`, `submit_url`, `idempotent`)
- `transaction.get` → `TransactionResponse` (`accum_tx_hash`, `proof`, timestamps)
- `transaction.submitSignature` → **`SubmitSignatureResponse`**
- `transaction.list` → **`ListTransactionsResponse`**. It declared `{ transactions, pagination }`; the endpoint returns `{ transactions, limit, offset }` and has no pagination object.
- `governance.create` → **`CreateGovernanceResponse`**, `governance.submitSignature` → **`SubmitGovernanceSignatureResponse`**
- `sign.submitSignature` → **`SubmitSignSignatureResponse`**
- `identity.retire` → **`DeleteIdentityResponse`**

### Changed — `SigningData` split in two

The two endpoints that return signing data carry the bytes under **different names**, and a single
shared type is what let that go unnoticed:

- **`IntentSigningData`** (`POST /v1/transaction`) — the bytes are in **`hash_to_sign`**
- **`SignRequestSigningData`** (`POST /v1/sign`) — the bytes are in **`data_for_signature`**

Both mean the same thing: sign the RAW BYTES of that hex. Do not hash it again; do not sign its
ASCII. `execute.*` handles the distinction for you.

### Added

- `Identity` and `DeleteIdentityResponse` types; `can_sign` and `error_message` on `Identity`.
  `can_sign` derives from the on-chain key page, not the provisioning state machine, so it can read
  `true` while `status` is still `creating` — check both.
- `user_has_signed`, `required_signatures`, `is_ready`, `identity_url` on `PendingAction`, and
  `stats` on `PendingActionsResponse`.
- **`test/response-shape.test.ts`** — pins every declared response type against the gateway's own
  OpenAPI response schemas. The existing contract test only ever checked the REQUEST direction,
  which is precisely why this drifted. Verified to fail when a camelCase key is reintroduced.
- **`scripts/build-contract-fixture.mjs`** — regenerates the contract fixture from the live spec.
  The old fixture was hand-shaped and captured no responses at all; the test file said "then
  regenerate the fixture" without saying how.

## 0.2.0 — first published version

**0.1.0 was never published.** Three of its methods could not work against the live API. They were found
while preparing the package for release, by comparing what the SDK sends against the gateway's own OpenAPI
spec. Nothing in the existing test suite could have caught them: those tests exercise retry, idempotency,
and error mapping against a local mock that accepts any body, and a mock answering 200 to anything will
never tell you the request was wrong.

### Fixed — methods that could not work

- **`transaction.create` sent no `intent`.** It sent a flat `{ type, to, amount, token, chain, memo }` body.
  `POST /v1/transaction` requires `identity_id` and `intent`, and accepts none of those six fields — so every
  call returned 400. Now takes `{ identityId, intent, contractAddresses?, proofClass?, signerKeyPage?,
  signerPublicKey?, idempotencyKey? }`, matching the API, including multi-leg and `contractCall` intents.
- **`governance.create` omitted both required fields.** It sent `{ identity_id, operation_type, payload }`;
  the API requires `identity` (the ADI, not a uuid) and `operations` (an **array**, so several changes are
  authorized under one quorum). Every call returned 400.
- **`identity.list` called a route that does not exist.** `GET /v1/identities` returns 404 — the gateway has
  no plural collection route. **Removed** rather than shipped as a dead method. Track the ids you create.

### Fixed — silent no-ops

- **`identity.create` no longer sends `webhook_url`.** `POST /v1/identity` does not accept it, and Fastify
  strips unknown properties, so the option did nothing while appearing to work. Set it via `identity.update()`,
  which does accept it. `create` now also supports `signingMode`, `signingProvider`, and `idempotencyKey`.
- **`identity.get` no longer sends an `include` query parameter.** The route takes none; it was ignored.

### Added

- **`identity.retire(id)`** — `DELETE /v1/identity/{id}`, which frees the org's identity quota. Soft delete
  inside Certen only: the on-chain ADI, key book, and key page are untouched.
- **`DEFAULT_BASE_URL` is exported**, and the base URL now resolves `options.baseUrl` → `$CERTEN_API_URL` →
  `https://gateway.kompendium.co`. The previous default was `https://api.certen.io`, which resolves — to the
  Certen marketing site. A client built without an explicit `baseUrl` returned HTML for every call.
- **`test/contract.test.ts`** — validates the request every method produces against a vendored snapshot of
  the gateway's OpenAPI spec: path exists, method exists, required fields present, no field the endpoint
  would strip. This is the guard that would have caught all of the above. Refresh it with the command at the
  bottom of this file when the API changes.
- Publish metadata: `files`, `exports`, `engines`, repository, keywords, `prepack` build, README, LICENSE.

### Changed

- `license` corrected to **MIT**. `package.json` claimed Apache-2.0 while `LICENSE` is MIT.

## Also fixed, in the gateway

Six routes — `/v1/transactions`, `/v1/pending`, `/v1/portfolio`, `/v1/admin/usage`, `/v1/admin/audit-log`,
and `/v1/admin/webhooks/deliveries` — read query parameters but declared no `querystring` schema, so
`@fastify/swagger` emitted no `parameters` and the spec reported that they took none.

The routes worked. The damage was to everyone reading the spec instead of the source: a client generated
from it had no paging at all, and `/v1/pending` silently lost the `identity` and `category` filters a signer
needs to find its own work. All six now declare their parameters, guarded on both sides —
`test/integration/openapi-snapshot.test.ts` in the gateway, and `test/contract.test.ts` here.

Refresh this package's contract fixture after an API change, from the gateway root:

```bash
REGEN_SDK_CONTRACT=1 npx vitest run test/integration/openapi-snapshot.test.ts
```

The fixture is generated from `buildServer()` rather than from the deployed gateway on purpose: the SDK
must be tested against the code it ships beside, not against whatever happens to be live.
