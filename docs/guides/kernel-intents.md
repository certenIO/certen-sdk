# Kernel intents (version 1)

A kernel account is one permanent contract per account on each EVM chain (`CertenKernel`). It runs call batches that its owner
writes to a **principal data account** on Accumulate, and changes its verifier set on intents written to a **control data
account**. The SDK builds those writes, reviews them the way every signing tool must, and signs them through the same governance
route the principal's own entries use. Authority for the format: certen-contracts `kernel-spec/derivation/DERIVATION_V1.md` and
`kernel-spec/launch/INTENT_WIRE.md`.

The payments and calls of an identity from its kernel account need none of this: `certen send`, `certen call` and `client.execute` with `execution: 'kernel'` do it
([first-proof-in-three-commands.md](first-proof-in-three-commands.md)). `client.execute` without it uses the format of before 2026-12-26, which the hosted gateway refuses.

## What it builds

One `WriteData` with a `DoubleHash` entry and the header memo `CERTEN_KERNEL_V1`:

| Item | Content |
|---|---|
| 0 | the **index**: magic `CERTEN-KERNEL-INDEX`, version 1, `n` legs of eight 32-byte words each (`chainId`, `kernel`, `kind`, `payloadHash`, `epoch`, `notBefore`, `notAfter`, `afterTx`) |
| `i` | the **payload** of leg `i`: `abi.encode(Call[])` for a payment (kind 1), `abi.encode(Op[], bytes32 salt)` for a verifier change (kind 2) |

```ts
import { buildKernelIntent, reviewKernelIntent, kernelEvmReaderFromRpc } from '@certen.io/sdk';
import { writeKernelIntent } from '@certen.io/sdk'; // Node entry

const intent = await buildKernelIntent({
  principalOrControlUrl: 'acc://harbor.acme/intents',
  legs: [{ chainId: 11155111, kernel: '0x…', calls: [{ target: '0x…', value: 10n ** 15n }] }],
  evm: kernelEvmReaderFromRpc({ '11155111': process.env.SEPOLIA_RPC! }),
});
const findings = reviewKernelIntent(intent, { release });            // show these before "sign"
await writeKernelIntent(client, { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer, review: { release } });
```

The builder:

- reads each leg's kernel code, then `epoch()` (eth_call, `latest`), through the reader you supply, immediately before encoding
  the index; a kernel with no code is refused (it has no epoch, and an undeployed address is never published or funded);
- defaults the window to `notBefore = now - 60 s`, `notAfter = now + 24 h`, and refuses a window that is over, inverted or longer
  than 7 days, and every other index rule (1 to 16 legs, one leg per (chain, kernel), a control leg alone);
- defaults each call to `minGas` 50,000 and `checkReturn` true (a call to the kernel itself, `approveHash`/`revokeHash`, gets 0 and
  false, which the kernel requires), and refuses `checkReturn: false` for a token's `transfer`, `transferFrom`, `approve`, `increaseAllowance` and
  `decreaseAllowance`, `increaseApproval` and `decreaseApproval` (`token_check_return`): a token that answers false would leave the payment spent and nothing moved.
  A token that answers false although it moved the money cannot be paid with through the builder: with the check the kernel undoes the transfer;
- refuses any header field but the memo and metadata: no `Expire`, `HoldUntil`, extra authorities, hash lock or field above 8 (D-2);
- signs no transaction whose header has exactly 64 bytes, which no light client can prove; the gateway adds the memo to it, so that it is longer;
- leaves `WriteToState` off unless asked (half the fee);
- checks the account URL against the kernel grammar (K-1.1, `CertenKernel._checkUrl`).

`writeKernelIntent` reviews first and refuses on any `refuse` finding, then sends the items as one governance `write_data`, checks
the returned transaction with the SDK's signing check, and additionally recomputes the transaction hash from a kernel header (fields
1 to 4 only) and the entry it built: a transaction carrying anything else gets no signature. It returns the Accumulate transaction
hash, which is what identifies a kernel intent.

The encoders are exported on their own (`encodeKernelIndex`, `parseKernelIndex`, `encodeKernelCalls`, `encodeKernelControl`,
`kernelEntryHash`, `encodeKernelHeader`, `kernelTxHash`, `kernelLeaf`, `deriveKernelLeaf`, `kernelAccountId`) and pass the 45
shared derivation vectors byte for byte.

### Midnight

A kernel on a Midnight network is another contract with the same index and another payload: 32-byte words, not an ABI. `kernel` is its full
32-byte address (the index carries the last 20 bytes), and a leg has one `payment`, or a `change` of its attestors:

```ts
import { kernelMidnightReader } from '@certen.io/sdk';

const intent = await buildKernelIntent({
  principalOrControlUrl: 'acc://harbor.acme/kernel',
  legs: [{ chainId: 6436001, kernel: '0x<64 hex>', payment: { to: 'mn_addr_preview1…', amount: 1_500_000n } }], // base units: 1.5 NIGHT
  midnight: kernelMidnightReader({ '6436001': { indexer: process.env.MIDNIGHT_INDEXER!, node: process.env.MIDNIGHT_NODE } }),
});
```

- The kernel is read from your own indexer, and with `node` the indexer's block must be your node's. It must be the released contract, bound
  to this network, and obey the account you write to.
- A shielded payment has `toKind: 'shielded'`, a shielded address, and a `token`: there is no shielded NIGHT. It moves at most 2^64 - 1.
- A contract cannot be paid. One entry makes one payment from a kernel; send a second one in an intent of its own.
- The outcome is attested by 3 of CERTEN's 4 Midnight attestors, one operator. That is weaker than on the EVM chains, where a contract checks proofs.
- The account is filled by calling its circuit `deposit` (`depositShielded` for shielded tokens) from your own wallet. A plain transfer to a
  contract is refused by Midnight, and CERTEN does not deposit for you.

The encoder writes the bytes of the validators' Go code and refuses what that code refuses (`test/fixtures/kernel/midnight-payloads.json`).

## The review rules

`reviewKernelIntent(intent, context)` returns `{ rule, level, message }` findings. A tool must not sign past a `refuse`.

| Rule | When | Level |
|---|---|---|
| `control_change` | any CONTROL leg: what changes, and table 3.4 of the kernel spec for the resulting set | warn |
| `verifier_not_released` | a verifier being added is not on the release list for that chain (address and code hash) | refuse |
| `verifier_partition` | a light-client verifier being added reads another partition of Accumulate than the account is on | refuse |
| `verifier_partition_unknown` | the release list does not say which partition it reads, or nobody said where the account is (`partition`, `readAccountPartition`) | refuse |
| `kernel_two_partitions` | a light-client verifier is added, and the payment account is on another partition than the control account | refuse |
| `payment_partition_unknown` | a light-client verifier is added, and nobody said which partition the payment account is on (`kernelContext` reads it) | warn |
| `control_pair_incomplete` | the account would have adapter A without adapter C, or C without A; a half that the change does not touch counts too, unless a whole pair for the account's partition is there; it is only told when nothing is removed | refuse / warn |
| `control_pair_order` | a new pair is added and verifiers are removed in one change, or every verifier is removed / the old pair is removed and it is not known whether the new one is there | refuse / warn |
| `verifier_set_full` | the account would have more than four verifiers | refuse |
| `verifier_there`, `verifier_not_there` | the change adds a verifier that the kernel has, or removes one that it has not (`currentVerifiers`): it can only fail | refuse |
| `nobody_signs` | nobody signs any more for a verifier that is added, or for any that could prove the payment or change (`nobodySigns` in the release list, and every verifier of the validators, such as `V1`, that the list does not name in `somebodySigns`) | refuse |
| `epoch_passed` | another change of the kernel has run since this one was made (`currentEpochs`), so it can never run | refuse |
| `control_after_payment` | a change of verifiers that runs only after a payment (`afterTx`): it may never run, and holds up the one that is needed | refuse |
| `update_level` | at the level of Accumulate on the partition no verifier that stays can prove the change (`updateLevel`, read by `readKernelChangeFacts`) | refuse |
| `update_level_unknown` | that level was asked for and could not be read | refuse, or warn when the verifiers are not known |
| `update_coming` | the release list names adapters for the next rules of Accumulate, and after this change the account has no whole pair of them (one for payments and one for changes of control, over one anchor): it goes back to version 4 alone, stays with it, or keeps half a pair. From the update on it could not pay, or could never be changed again. The verifier of the validators counts only when the list names it in `somebodySigns`. Judged at every level, also when nobody gave one | refuse, or warn when the change only makes room |
| `update_coming_elsewhere` | the release list names adapters for the next rules only for other partitions than the account's, so nothing was compared | warn |
| `update_coming_unknown` | whether that is so hangs on what the account has now (`currentVerifiers`), or on its partition, and that was not given | refuse |
| `verifiers_unknown` | the change takes a verifier away that the release list does not name, and no whole pair of the list stays; or the list names none of those that stay as one that works. An older list does not know the newest pair, so review it with the present one; a stranger's goes when a pair of the list is there or `nobodySigns` names it | refuse |
| `verifiers_unknown` | the same, where the account has no room for the pair that the list names for its partition: then one of several that the list does not name goes in a change of its own first, as `certen kernel next` says, while one that works stays. The last one stays; one that the list names makes the room then. Also when it was not said what the account has (`currentVerifiers`), or where it is (`partition`) and nothing that stays reads the partition of what goes | warn |
| `release_list_missing` | no release list supplied, or a change of verifiers on a chain for which the list names none | refuse for CONTROL, warn for EXECUTE |
| `call_defaults` | a call with `minGas` 0 or `checkReturn` false that the building tool did not set explicitly | warn |
| `control_pending` | another CONTROL intent for the same kernel is pending | warn |
| `account_busy` | another write to the same data account is open, or its authorities are being changed (the validators refuse a write that shares its block with another, or whose account's authorities change before they read it) | warn |
| `moment_sensitive` | an ERC-20/721 approval, or a swap with no minimum output (`KERNEL_MOMENT_SENSITIVE` lists the selectors) | warn |
| `control_authorities_equal` | the control account's authorities equal the principal's | warn |
| `zero_target` | a call to the zero address: the kernel lets it through, and the coin is lost (the builder refuses it, `KERNEL_BUILD_INVALID`) | refuse |
| `kernel_no_code` | the kernel is known to hold no code | warn |
| `shielded_amount` | a shielded payment on Midnight of more than 2^64 - 1 | refuse |
| `window` | less than 1 h of the window left / at or after `notAfter` | warn / refuse |
| `header_forbidden` | header fields D-2 forbids | refuse |
| `index_rules` | the index, the item shape (`[index, payload…]`) or a payload breaks a rule | refuse |
| `claims` | the header says under which Grant, for whom, by which mandate or after which policy the payment is made: shown in words / it begins like that and cannot be read | warn / refuse |

The review re-derives everything from the intent's items before judging, so it reviews the bytes that will be signed.

For a change of verifiers `certen kernel build` and `certen kernel review` read the partition of the account and the level of Accumulate there themselves (`--accumulate-rpc`), and with `--rpc <chainId>=<url>` also which verifiers
the account has. What cannot be read is said (`update_level_unknown`, `update_coming_unknown`). In your own code call `readKernelChangeFacts` and hand its answer to `reviewKernelIntent`.

## What a payment claims: Grant, subject, mandate, policy

A payment made by an agent can say under which Grant, for whom, by which mandate and after which policy it was made:

```ts
await client.execute.send({
  identityId, chain: 'base-sepolia', toAddress, amount: '0.5', publicKey, sign, execution: 'kernel',
  subject: { adi: 'acc://agent-7.acme', type: 'agent' },
  grantRef: { grantId: 'vendors', version: 2, grantHash: '0x…' },
  mandateRef: { mandateId: 'november', version: 1, mandateHash: '0x…' },
  policyHash: '0x…',
});
```

The claims are written in the metadata of the transaction's header (`certen-claims/1;` and canonical JSON, at most 2048 bytes), so whoever signs the payment signs them, and they are in its evidence file.

| Who | Checks |
|---|---|
| The gateway, before it prepares the payment, when the signature comes in, and right before it hands the payment, or the last signature of a further signer, to Accumulate | On Accumulate: the Grant and the mandate are the newest versions and in force, the subject is the Grant's and has accepted, every call is within them. Else `GRANT_REFUSED`, `MANDATE_REFUSED` or `SUBJECT_UNPROVEN` with a `reason`; `CLAIMS_UNREADABLE` when it cannot read them. What else was spent in the same period is not counted |
| This SDK, before you or a further signer signs | The header has exactly the claims you asked for, and says them in words. It does not read the Grant |
| Anyone, afterwards | `verifyEvidenceFile` shows the claims (`claims`). `checkClaimsOfFile(answer, { at, grant, mandate, registration, subjectBooks })` holds these documents, which anybody can read from `<grantor>/certen-grants`, `<grantor>/certen-mandates`, `<grantor>/certen-subjects` and the subject's ADI, to the claims and to what the payment did, and names in `notShown` what that does not show. A file shows one leg: with others the verdict is at most `partial`, and `legs` says which was seen. Above a limit with an exception that the producer claims it says `needs_exception`, never `agrees` |

**A kernel account does not read claims.** It runs what the authorities of its data account signed. A false claim that did not come through the gateway is stopped only by an authority that checks, such as a policy signer on
that account. `policyHash` is your own word. Who approved the payment is not in the claims.

A limit for one payment holds for each call and for all calls and legs of one asset together. `exceptionRequested: true` says that the payment is above a limit for one payment and waits for a signed exception.

A payment whose chains run in an order carries claims too: the order stands first, `certen-order/1;on-failure=stop;certen-claims/1;{...}`, 2048 bytes for both. A payment with one of the two has that text
alone. A program that knows only the order refuses such a payment or holds it; it never runs it without its order.

## Moving on to the next pair of adapters

From Accumulate's KourouPatch1 and 2 on, a kernel account has two light-client verifiers that read one anchor: adapter A takes payments, and adapter C takes a change of
control when Accumulate has rules that A does not know, so that new rules stop payments but lock nobody out. In the release list each has a `role` (`payments`, `control`),
the `anchor` they share, and the `partition` of Accumulate whose blocks they read. Every other row needs a `partition` as well, but for the verifier that the validators
sign for: `V`, or `V` and a number, without a partition. An account and its verifiers are on **one** partition; no contract checks that, so the SDK
does, before the account is made (`KERNEL_PARTITION_DIFFERS`) and for every verifier that a change adds. All data accounts of one identity are on one partition. A kernel made with accounts of two identities can have them on two:
such a one can never pay and be changed through one pair, and `kernelContext`, `kernel create` and `kernel next` refuse it (`KERNEL_TWO_PARTITIONS`).

The next pair takes two changes, never one, because a verifier cannot prove its own removal:

1. Let the payments that are signed and have not run finish: every change of control voids them. Then add the new A and the new C, together. The verifiers of today prove this.
2. When it has run, let payments finish again, and remove the old ones, together. The new A proves this; C does not take it. If the account trusts another verifier besides (one that is not on the
   list, for example), that one may prove it as well: then let one payment run through the new A first, or nobody has seen it work.
   `V1` proves nothing: nobody signs for it since 2026-12-26, whether the release list says so (`nobodySigns`) or is silent; only a list that names it in `somebodySigns` says otherwise. An account that has only `V1` cannot be moved by anybody
   (`KERNEL_NOBODY_SIGNS`): send nothing to it, and make a new kernel account.

**Coming from statement version 4, there is a deadline.** Accumulate has two levels at which the verifiers change over. It records them for each partition, and `kernel next` reads them there:

| Level on the account's partition | Version 4 (a row without a `role`) | Version 5 (a pair with roles) |
|---|---|---|
| before KourouPatch1 | proves payments and changes | proves nothing |
| KourouPatch1, and not yet KourouPatch2 | proves nothing | proves nothing: make no change now |
| from KourouPatch2 on | proves nothing | proves payments and changes |

The two never work at the same time.

- The first change must be **written on Accumulate two blocks or more before** KourouPatch1 begins on the account's partition: the last signature counts, not the first. Better, it has run by then. Written in time it can
  still be proven and run afterwards, until its window ends, 7 days at most.
- After KourouPatch1 `kernel next` looks for such a change, by the block in which it was written and the block with which the new rules began on that partition, as your Accumulate node gives them, and says one of these:

| The account has only version 4, and | `kernel next` says |
|---|---|
| a change written in time waits to run | not yet, `execution`, with `block`, `rulesFrom` and `until`: do not give the account up, make no new one, send nothing to it and sign nothing until it has run. It cannot see whether the prover has kept the state of that block, and says so: ask CERTEN |
| such a change is past the end of its window | `KERNEL_UPDATE_PASSED`: it ran out |
| its change was written one block before the new rules, or later | `KERNEL_UPDATE_PASSED`: too late, it never runs |
| its change has a window that ends more than 7 days after the block in which it was written | `KERNEL_UPDATE_PASSED` (`window`): no verifier takes it |
| its change still waits for a signature | `KERNEL_UPDATE_PASSED`: let nobody sign it further |
| there is no change | `KERNEL_UPDATE_PASSED`: nobody can move it any more |
| none of these, and the account has a verifier that the release list does not name | `KERNEL_VERIFIERS_UNKNOWN`: nobody can say from here whether that one proves. Sign nothing, do not give the account up, find out what it is |
| a block, or what is on the control account, could not be read | `KERNEL_ACCOUNT_UNREADABLE`: nothing is known, ask again or name another node |

  `details.changes` of `KERNEL_UPDATE_PASSED` has each change with its reason. No payment from such an account can be proven, also while its change waits. The answer says on how many Accumulate nodes it rests. Do not give an
  account up on the word of one: name a second one, of somebody else, with `--second-accumulate-rpc`.
- Give the first change a **window of just under 7 days**; the usual one is 24 hours. The spec of `kernel next` asks for it (`windowSeconds`), `kernel build --window 7d` does it for a spec of your own, and `notAfter` in the
  spec goes before both. "Just under" is an hour less: the verifiers count from the time of a block, and the clock of your computer can be ahead of it. A window that ends more than 7 days after the block in which the change was written is taken by no verifier, whatever `notBefore` says: such a change never runs, and `kernel next` says so. (The verifiers count from the block after it: up to an hour beyond the 7 days it says that it is not known.) When less than 72 hours are left of the window of a change that waits, `kernel next` says
  so (`short`); `--short 24h` sets another limit.
- **Have only one change under way.** Only one can run in an epoch of the kernel, and the first to run voids the others. `kernel next` names every other change that the account has accepted, that can still run, and after which the account does not have the new pair (`rivals`). A second copy of the same change does no harm. One that leaves
  the account with version 4 alone is the worst: after KourouPatch1 nobody can pay from such an account or change it. Let nobody sign it further; when it has all its signatures, see to it that the right one is proven first.
  Before KourouPatch1 a signed change in a form that this SDK does not write holds the next one up too, until its window ends.
- A verifier that the release list does not name is not known to prove anything. So it is never the reason to call a change provable, and the last verifier that is known to prove is never named as one that can go. When the account is full and
  the change that makes room is signed or waits for signatures already, `kernel next` says to wait for it and not to sign a second one. When a change that waits there makes no room, it says what the account has after it, and to let nobody sign it further.
- A change of the rules that a ledger lists without a KourouPatch ends version 4 as KourouPatch1 does.
- The second change can be proven only from KourouPatch2 on: until then `kernel next` says not yet, `update`. After it there is no hurry; the old verifier proves nothing any more.
- An account that holds an adapter for changes of control of version 5 (C) is never given up, also without its partner. Until KourouPatch2 `kernel next` says not yet, `update`. At KourouPatch2 it says not yet, `special_proof`: C
  then takes a change only by a proof that gives no results, which an ordinary proof is not. Have such a proof made for the change that it names, or ask again at the level after it, from which C proves it as usual.
- When the level cannot be read, or two nodes do not agree, `kernel next` says not yet, `update_unknown`, and gives no change. `--wait` asks again.

Between two pairs that both have roles there is no deadline: from KourouPatch2 on both work until the old one is removed.

```bash
certen kernel next 0x<kernel> --control acc://harbor.acme/control --chain-id 84532 --rpc <your node> --release release.json \
  --anchor 0x<anchor of the new pair> --spec-out change.json --context-out context.json --wait 60 &&
certen kernel build --spec change.json --context context.json --release release.json --rpc 84532=<your node> --out intent.json &&
certen kernel send intent.json --context context.json --release release.json --rpc 84532=<your node> --key-page acc://harbor.acme/control-book/1 --sign-with control-1
```

Keep the `&&`: each step runs only when the one before it went well. `kernel next` signs nothing. It reads everything anew each time, so the same three commands do both changes. It first removes the `change.json` that it
wrote the last time, so an old change is not built again (a file that it did not write is left alone, `KERNEL_SPEC_FILE_TAKEN`); the same goes for
`context.json`. `send` reads the level of Accumulate again, and with `--rpc` it asks the kernel itself: a change that has run, that another change has overtaken, or that nothing the account has can prove at this level, is refused. For `harbor.acme`, from the pair A and C to A2 and C2:

| You run `kernel next` | It says | You do |
|---|---|---|
| at the start | `add`: A2 and C2 | build, send |
| before all control keys have signed | not yet, `signatures`: the hash of the change | the others sign, see below |
| when it is signed and has not run on the chain | not yet, `execution` | wait, or `--wait 60` |
| when it has run | `remove`: A and C (from version 4: not yet, `update`, until KourouPatch2 is on) | build, send |
| when that has run | `done`: "the account has A2 and C2, and no older adapter", and what else it still trusts | nothing |

Each of the other signers, with their own key:

```bash
certen pending sign <hash> --identity acc://harbor.acme --signer-url acc://harbor.acme/control-book/1 --public-key <their public key> \
  --sign-with <their key> --vote approve --context context.json --release release.json
```

A payment that has not run and would be void is also a "not yet", `payment`; `--void-payments` goes on all the same.
So are more than 1000 entries that wait on an account, `unseen`: anybody can put them there, and one that your signers have signed may be among those not looked at. Ask them, then `--accept-unseen`. "Not yet" exits 1 with `KERNEL_NEXT_NOT_YET` and writes no spec. With `--wait`, a node that does not
answer once ends nothing.

**Entries of strangers.** Anybody with a key page can put a transaction on the list of what waits on your account, also one that looks like this change. `kernel next` waits only for what a page of your account has
accepted, whatever is in the entry. It names the others as not yours: nobody has to sign them, and they hold up nothing. To make a change beside such a copy does no harm: at most one change can run in one epoch of the
kernel, and it refuses the other one (`WrongEpoch`). It looks at the first 1000 that wait, and says so when there are more. Of the written entries it reads back to the last change of this kernel, at most 1000; when that is not enough
it says not yet, `payment`, as an older payment could be lost.

**What it cannot read is not taken for nothing.** Whose an entry is follows from the pages that signed it, whatever kind of key they used. A signature, a list or a key page of the account that is missing, cut or not understood stops it
(`KERNEL_ACCOUNT_UNREADABLE`, no spec), and so does a node whose last block is older than ten minutes: name another node, or ask again. What cannot be read of a stranger's entry is named and holds up nothing. A yes to an older version of
your key page does not count any more, and it says so.

**An accepted change that is not this one** is named with what is different: other operations, a payment that has to run before it (`afterTx`), a header field, another kind of entry, or anything that this SDK does not write. With other
operations it is a "not yet", `different`: after it, another change may come next. Different in form, it may never run, and `kernel next` goes on beside it. Let nobody sign it further.

A change that not everybody signs, or that does not run in its window, changes nothing: `kernel next` says that it ran out and gives it again.

The payment account is taken to be `kernel` under the same identity; name another one with `--account`. The kernel itself is asked whether it obeys the two accounts (`KERNEL_ACCOUNT_DIFFERS`).
For an agent, `certen_kernel_next` says the same and gives the `intent` and the `context` that `certen_kernel_control_open` takes. Two adapters of one role on one anchor are allowed: name the one to use with `--payments-adapter` or `--control-adapter`. In code: `kernelNext`, `kernelContext`, `readKernelChangeFacts`. A further signer without
the context is refused a change to one half of a pair.

### When Accumulate moves your account to another partition

A pair of adapters reads the blocks of one partition of Accumulate. If the operators of Accumulate move your identity to another one, the pair that you have proves nothing there: the account can neither pay nor be changed.
So get it ready **before** the move, as soon as they tell you the partition:

```bash
certen kernel next 0x<kernel> --control acc://harbor.acme/control --chain-id 84532 --rpc <your node> --release release.json \
  --moving-to BVN2 --spec-out change.json --context-out context.json
```

It adds the pair for the new partition beside the one that works, and that change has to have run before the move. Whoever signs it with `--context context.json` is told that it rests on your word: no chain says that a move is coming.
Asked again, it says that the account is ready. It says so only when the new partition runs a level of Accumulate at which the new pair works (`move.ready`), and it says when what the account has pays nothing until the move. An account
that has only a verifier of statement version 4 has a second end, KourouPatch1 on the partition where it is now: from there until the move it can neither pay nor be changed. An account in the middle of a change of pairs has no room
for a third: the older pair goes first, both halves in one change, and both changes have to have run before the move. The older one is the one that the release list names first; `--keep-anchor` names the pair to keep instead. A pair for a third partition goes before that. Until the move the old pair pays, after it the new one does, and nothing stands still but the payments that were signed and not proven when the account was moved. Then ask without
`--moving-to`: the next change removes the old pair. Do not make that one before the move: the review
says so to everybody who signs a removal of verifiers that read another partition. Whoever else asks `kernel next` while some have signed the preparation needs `--moving-to` too; without it the answer says that a
preparation is there, and not to keep anybody from signing it.
A partition that is empty, where the account is already, or that Accumulate does not have is refused with `KERNEL_MOVING_TO`; when your node does not list its partitions, the answer says that nobody checked.

An account that was moved without this is refused with `KERNEL_PARTITION_MOVED`. Only Accumulate can help it, by moving it back; then get it ready as above. In code: `kernelNext({ ..., movingTo })`. The tools for agents do not take it:
whether a move is coming is for a person to say, so `certen_kernel_control_open` drops the word from a `context` that has it and refuses the pair.

### Many accounts at once

`certen kernel fleet` asks the same for a whole list and says who is left. It signs nothing: each change needs the keys of its owner.

```bash
certen kernel fleet --kernels kernels.json --release release.json --rpc 84532=<your node> --rpc 2017=<your node> --dir move
```

The list is the public list of kernel accounts, saved as a file, or `[{ "chainId": 84532, "kernel": "0x...", "control": "acc://harbor.acme/control" }]`; `--under harbor.acme` takes only the accounts of one owner. Each
account is in exactly one state:

| State | Means |
|---|---|
| `sign` | the change can be made now, nobody has begun; `move/<chain>-<kernel>.change.json` and `.context.json` go to `kernel build` and `kernel send` as above |
| `signing`, `running` | it waits for more signatures; it is signed and has not run |
| `waiting` | something else has to end first, for example Accumulate's update, or the move that the account is ready for; or an earlier look was told of a move and this one was not |
| `refused` | this account cannot be moved as it is, and why; `KERNEL_UPDATE_PASSED` means that nobody can move it any more, and that no change written in time waits either, `KERNEL_NOBODY_SIGNS` the same, because nobody signs any more for the verifiers that it has (make a new account), `KERNEL_PARTITION_MOVED` that Accumulate has it on a partition which none of its verifiers reads, `KERNEL_FLEET_LIST` that the list is wrong about it. Exit 1, `KERNEL_FLEET_REFUSED`, except for an account on Midnight, which is moved with `change` |
| `unread` | it could not be looked at, has no `--rpc`, or was there at the last look and is gone from the list (`--gone 84532:0x...` when that is right). Exit 1, `KERNEL_FLEET_UNREAD` |
| `done` | nothing is left |

With more than one pair for a partition name the anchor to move to, `--anchor`, once for each partition and chain: each is used where it fits. No account is left out, whatever happens to it. Run it again with the same `--dir`: it reads everything anew, replaces its files, and says since when each change is due, so an owner who does not sign is seen. Accounts that CERTEN has given up are
named with the reason and what they were in the middle of, and are not counted. The report says apart who has the new pair (`pair` of each row, `pairs` for all): `seated`, `coming`, `contested`, `missing`, `lost`, `unknown`, or `none` for Midnight:

| `pair` | Means |
|---|---|
| `seated` | the account has the new pair, and no other change that can still run takes it away. With `toRemove` it still has older adapters, and is not `done` |
| `coming` | the change that adds it has all its signatures, was shown to be written in time for a verifier that stays, with a window that this one takes, and no other change of this account that leaves it without the pair can run first. `short` beside it: less than 72 hours of its window are left (`--short` sets another limit); `short` of the report counts them |
| `contested` | another change can still run first, or takes the pair away: `rivals` has each by its hash, and what it leaves the account with (`pair`, `other`, `locked`, `unknown`) |
| `missing` | no such change is written, or it cannot run. Also an account that is got ready for a move and has only the pair for the partition to come: that one proves nothing before the move (`notes` says so) |
| `lost` | nobody can add it any more |
| `unknown` | something that this hangs on could not be read, or is not known |

**The word of the fleet alone is no permission to raise the level of Accumulate.** Before that every account has to be `seated`, or `coming` and not `short`; any other word is a no, and so is an account that is not on the list. And for each one that is
`coming` somebody has to have seen that the prover has kept the state of its block, which cannot be seen from here: without it that account is locked for good. No go, unless it is shown safe.

Strangers can put entries on an account. They change nothing, but when more than 1000 wait there, nobody sees from here whether one of the account's own is among them: the word is then `unknown`, also for an account that has the new pair, and
`--accept-unseen` does not change that. Do not give such an account up, and do not count it as ready either. Ask everybody who can sign for its control account whether they have signed another change, have the whole list of what waits there read at an
Accumulate node of your own, and let a person decide for this one account and write down why. Look again when fewer entries wait.

With `--second-accumulate-rpc` the last line says how many rows rest on the word of one node alone. `notices` in
`move/fleet.json` has the words to send to each owner. In code: `kernelFleet`.

When Accumulate is to move some of the owners, name them, `--moving-to harbor.acme=BVN2`, once for each identity: their accounts are got ready, and an account that is ready is `waiting` until the move. Without that, the fleet asks an
account that was got ready to remove the new pair again; the row (`elsewhere`), the command and the notice to its owner then say which partition that pair reads, and not to do it if a move is coming. The word is never read from the list.
Give it in every look until the move: a look without it asks nobody for anything and says so in the row (`moveUnsaid`). When no move is coming after all, `--not-moving harbor.acme`. When the account has been moved, the word does no harm: the
row says to leave it out, and the change after the move is asked for. In code: `movingTo` of an account, null for `--not-moving`.

## Verifier A, the ZK light client

Verifier A (accumulate-zk-lightclient, `docs/INTEGRATION.md`) certifies a leaf only when its proof carries `OWN_AUTHORITY` (4) and
`KERNEL_URL` (8). Several shapes execute on Accumulate and are still refused by A for good, so the SDK refuses them before signing.

**Accounts.** A data account created without authorities inherits its identity's, and A never certifies its intents. Create the kernel's
accounts with their own authority:

```ts
import { setupKernelAccounts, warmUpKernelAccounts } from '@certen.io/sdk';

const setup = {
  identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', principal: 'kernel', control: 'control', signer,
  controlKeys: [control1.publicKey, control2.publicKey, control3.publicKey], controlThreshold: 2, controlSigners: [control1, control2],
};
// Before anything is signed: would the gateway take the order? It refuses by the order's own code and holds nothing.
await client.identity.checkKernel(identityId, { chain: 'base-sepolia', account: 'acc://harbor.acme/kernel', control: 'acc://harbor.acme/control' });
await setupKernelAccounts(client, setup);     // the control key book, then both data accounts
await warmUpKernelAccounts(client, setup);    // the first entry of each, in a block of its own
await client.identity.createKernel(identityId, { chain: 'base-sepolia', account: 'acc://harbor.acme/kernel', control: 'acc://harbor.acme/control' });
```

`openKernelAccounts` does these steps in this order for every chain. Called alone, `setupKernelAccounts` and `warmUpKernelAccounts` order
nothing, so ask `checkKernel` first, or an order refused afterwards (a partition the chain does not serve, an old light client, no price,
no money) finds the accounts set up and signed for.

Each step goes through the governance route, and nothing is signed before the transaction the gateway returned was rebuilt and is the one
asked for: the new book's URL, its first key and no other authority; the control page's exact keys and threshold; for each data account
exactly one authority, so one that would inherit is never signed. An account that already exists is read from Accumulate and refused if it
inherits, with the remedy (`add_authority` with `account_url` the data account). The warm-up gives the
account a main-chain entry in an earlier block than the first intent, as the Kermit driver does. `planKernelAccounts` returns the same
operations without sending anything. `checkKernelAuthorityOperations(account, currentList, ops)` refuses any later `remove_authority` or
`disable_authority` that would leave the account without an enabled authority of its own.

**Intents.** `buildKernelIntentForA` (build, then `checkKernelIntentForA`), or `writeKernelIntent(..., { lightClient: {...} })`, refuse:

| Rule | Refused |
|---|---|
| `item_64_bytes` | an item of exactly 64 bytes (also refused by `buildKernelIntent` and `decodeKernelIntent` for every kernel intent) |
| `item_shape`, `leg_count` | anything but `[index, payload 1..n]`, 1 to 16 legs |
| `chain_id`, `chain_not_allowed`, `duplicate_chain` | a chain id that is not positive; a chain outside `allowedChainIds` (default `KERNEL_A_TESTNET_CHAIN_IDS`: 11155111, 84532, 421614, 2017); two legs on one chain unless `allowSameChainLegs` |
| `principal_spelling`, `network_host` | a header principal not byte for byte the account in the kernel grammar; an account on `acme`, `dn.acme`, `unknown`, `unknown.acme` or `bvn-*` |
| `header_forbidden` | a header field other than principal, initiator, memo, metadata |
| `window_past_header_limit`, `proving_room` | `notAfter` more than 7 days after now; less than `minProvingRoomS` (default 6 h) left for capture, proving and relaying |
| `own_authority_unknown`, `own_authority_missing` | the data account's own list not supplied (`accountAuthorities`, from `readKernelAccountAuthorities`), empty (inherited), or with no enabled entry |

`reviewKernelIntent` also refuses (`own_authority`) when the tool passes `accountAuthorities` and the account inherits.

The SDK rebuilds the four-leg Kermit intent `0e9c1ab5…0c3c` byte for byte (`test/kernel-lightclient.test.ts`, fixture
`test/fixtures/kernel/zklc-k2.json`): every item equals the committed entry and the transaction hash recomputes. To reproduce an entry of
`tools/devnet/build_intent.py`, pass its window (`notBefore = now`, `notAfter = now + window`) and each call's `minGas: 0, checkReturn: false`.

What a signing tool cannot decide alone: that no other write to the account lands in the same block (send one intent at a time; the review
warns with `account_busy` when it knows of another), that a capture is taken within the node's state retention (minutes on Kermit), and
that someone proves and relays before `notAfter`. That the control account's authorities differ from the principal's is kept by the set-up
([two key books](#two-key-books)); for an account from before, the review warns (`control_authorities_equal`) on control intents.

## No release list is published yet

The release list (per chain: the verifiers offered, `{ address, codeHash, name }`, and the kernel creation code hash) is data the
owner publishes (`kernel-spec/release/LAUNCH_SETS.md`). None is published yet, so the SDK ships **no addresses**: you pass the list
as an argument. Without one, every verifier change is refused and every payment carries a warning.

## Outcomes

`parseKernelIntentStatement` reads the bridge's statement for a kernel intent: `expired` (terminal), `settled` with the legs that did
not settle named (a partial settlement, `complete_partial`), `settled` alone (complete). Per-leg states (`certifying`, `settling`,
`settled`, `expired`, `refused`) and the expired reasons (`window_passed`, `epoch_moved`, `after_tx_unused`,
`executed_after_window`) are exported as types; `summarizeKernelLegs` applies the lifecycle table.

## CLI

```bash
certen kernel build --spec spec.json --rpc 11155111=https://your-node --release release.json --out intent.json
certen kernel review intent.json --release release.json
```

For a leg on Midnight name your indexer and node: `--midnight-indexer 6436001=https://… --midnight-node 6436001=https://…`.

Neither signs nor sends. Both exit 1 when any finding refuses; `build` then prints no intent.

A CONTROL intent (who controls the account) is signed and sent by

```bash
certen kernel send intent.json --release release.json --key-page acc://harbor.acme/control-book/1 --sign-with control-1
```

Before the key signs, it shows what the change voids: every payment of the account that has not run, and on an EVM chain every digest that the account approved before (EIP-1271).
CERTEN lists the payments it knows of. When there are any, or when CERTEN does not say which, the command asks once more. `--yes` does not answer for a list that is missing
(`KERNEL_VOIDS_UNKNOWN`): look yourself, then give `--accept-unlisted-voids`.

Where CERTEN keeps the key it signs in the same call, so the gateway refuses first with `CONTROL_VOIDS_UNSEEN` and the list, and signs only a request that names every payment on it.
The command shows the list, asks, and sends exactly what was shown; a list that has grown meanwhile is shown again. In the SDK `writeKernelIntent` does it with `beforeVoids`, and
`sendWithVoidsSeen` for any other request; without either the refusal is thrown. In MCP the answer is `voids_to_confirm`, and the next call names the list in `controlVoidsSeen`.

It demands the release list, reads from Accumulate which key books hold the account, reviews by its own clock, shows the changes in plain words and asks; a script
needs `--yes`. `writeKernelIntent(client, { ..., beforeSign })` is the same in the SDK. The MCP tool `certen_kernel_control_open` answers first with that text and opens
the change only for the hash of the text (`acceptedText`), after a person's yes; it holds no key. A key book that needs more signatures waits for them:
`certen pending sign`. Payments go by `certen send` and `certen call`; a call names with `--expect-event` at least one event that it will emit, e.g.
`certen call --execution kernel --chain base-sepolia --to 0x… --fn 'confirm(bytes32)' --arg 0x… --expect-event 'Confirmed(bytes32)' --sign-with me`.

## Kernel accounts for an identity

```bash
certen keys generate --name control-1
certen keys generate --name control-2          # keep this one somewhere else
certen kernel create <identity id> --chain base-sepolia --chain arbitrum-sepolia --sign-with me --control-sign-with control-1 --control-key control-2
```

or `openKernelAccounts(client, { identityId, chains, signer, controlKeys, controlSigners })` in the SDK. Both make the control key book
`<identity>/control-book`, create the data accounts `<identity>/kernel` (payments, under your own key book) and `<identity>/control` (changes of
verifiers, under the control key book), write the first entry into each, order the contract on each chain, and register your organization as
the payer. After a stop, run the same thing again: it goes on from where it is.

**A kernel account cannot be recovered.** There is no administrator, and CERTEN has no way in. The command says so before you sign.

- Nobody can move what it holds once none of its verifiers can check a proof any more: when their light clients have closed (21 days without an update), or after an
  update of Accumulate that none of them reads. On a Midnight network the account has attestors in the place of verifiers, and the same is true when too few of them sign.
- If too many control keys are lost, the verifiers can never be changed. Payments still run while one verifier works: move the funds to a new account then.
- If too many payment keys are lost, nobody can pay from it.

Before anything is signed, each chain's order is asked of the gateway (`client.identity.checkKernel`, `POST /v1/identity/{id}/kernels/check`): an
unknown chain, a partition the chain does not serve, a light client older than 7 days, contracts of the release that are not on the chain, the daily
limit and a balance that does not cover the price are refused by their codes, and nothing is held. The order checks it all again: a light client that
grows old while the accounts are set up is refused there, and the accounts stay set up under your keys; run the same call again later.

### What you see before you sign

`kernel create`, `kernel separate-control` and `kernel own-authority` (and `certen setup` where it opens a kernel account) first show every transaction they will sign, the
key pages and keys that sign it, and who holds each account afterwards: the key books, their pages, and how many of which keys must sign. A step that waits on Accumulate
already is named with its transaction (`pending`), and the key books whose holders have to sign elsewhere are named too (`waitsFor`). Then they ask. In a script, or
with `--json`, nothing is signed without `--yes`: the command stops with `CONFIRMATION_REQUIRED` (exit 2), and `error.details.plan` holds the plan.

All of that is read from an Accumulate node, the public Kermit node unless you name another with `--accumulate-rpc <url>` (`accumulateRpc` in the SDK). A node that the gateway
names is never used for it. One thing comes from the gateway, and the plan says so (`sponsorKeysFrom`): which keys are CERTEN's sponsor's, none of which may sign for
your accounts. In the SDK `sponsorKeyHashes` names them yourself. After the yes everything is read again, and a difference stops the command with `KERNEL_PLAN_CHANGED` before the first signature.

In the SDK `beforeSign: (plan) => boolean` does the same; `kernelSetupPlan`, `kernelSeparationPlan` and `giveKernelOwnAuthority` without `beforeSign` return the plan and sign nothing.

### Two key books

Whoever can write the control account can change the verifiers of the kernel account, and so take it. Nobody can rescue the account when its
control keys are lost. So the control account obeys a key book of its own, and there is no default for its keys: you make them, and you name
their public keys. `certen keys generate` or `ed25519Signer()` makes one on your machine; neither sends or prints a private key. A key held in
an HSM or elsewhere works too: `controlSigners` takes any `{ publicKey, sign }`, and `sign` may be asynchronous.

What stops the set-up before anything is signed:

| Code | What is wrong |
|---|---|
| `KERNEL_CONTROL_KEYS_MISSING` | no control keys were named, or one is no public key |
| `KERNEL_CONTROL_KEYS_TOO_FEW` | one lost key would lose the account for good: fewer than threshold + 1 entries, an entry that is a key and a book counted once, a book that holds only a key already on the page, or every page barred by its `transactionBlacklist` |
| `KERNEL_CONTROL_KEY_SHARED`, `KERNEL_CONTROL_BOOK_SHARED` | a key, or a key book, can sign for payments and for control, also through a delegate |
| `KERNEL_TOO_MANY_KEYS` | the payment account and the control account together can be signed for by more than 32 key books, 100 key pages or 1000 keys and delegates (`KERNEL_ACCOUNT_LIMITS`), or one of them alone by more than 32 books or 100 pages: the gateway would refuse the kernel order |
| `KERNEL_ACCOUNT_UNREADABLE` | an account, key book or key page cannot be read from the Accumulate node, or is not what it should be |
| `KERNEL_SPONSOR_KEY` | a key of CERTEN's sponsor is on a page that can sign for one of the accounts |
| `KERNEL_SPONSOR_KEYS_UNKNOWN` | the gateway does not name its sponsor's keys (`accumulate.sponsor_key_hashes` of `GET /v1/chains`), so that cannot be checked |
| `KERNEL_WAITING_DIFFERS` | the same step waits on Accumulate already, in a transaction whose header has something that these commands do not put there (`holdUntil`, `expire`, `authorities`, a memo, or anything else): it could run later, never, or need another book. Ask who made it |
| `KERNEL_CONTROL_SIGNERS_MISSING` | fewer control keys can sign now than the threshold; the control book signs its own set-up |
| `KERNEL_CONTROL_BOOK_DIFFERS` | a book of that name is there with other keys, another threshold, a second page, a delegate, a further authority or a `transactionBlacklist`; `kernelSetupSteps` and `certen_kernel_setup_plan` refuse it the same way |

`KERNEL_SETUP_WAITING` is no refusal: a step was signed and is not in a block yet, or waits for further signatures. The same call goes on: a step
that waits on Accumulate gets the signatures it still lacks, and no second one is made. When another key book of the identity has to sign too, its holders sign that
transaction (`certen pending sign`), and then the same call goes on.

An account whose authorities need more than one signature has its payments and control changes wait on Accumulate too. Each further signer votes with
`certen pending sign <transaction hash> --vote approve|reject|abstain`, `execute.cosign`, or `certen_sign_create`. What they are shown is read from the
transaction's own bytes: the account, the chain, every payment or change, and the end of the window. A yes is refused when the entry cannot be read whole,
when no light client could prove it (a header of 64 bytes), or when its window is over. A no and an abstention always pass, and say what was wrong.
Token transfers and approvals are said in words; of any other call all the bytes are shown. A yes to a change of who controls the account needs the published
release list (`--release <file>`, `release`, `releaseList` in MCP), or `--accept-unlisted-verifiers` (`acceptUnlistedVerifiers`; not in MCP) when you know every
verifier it adds. Without the list the text opens with a warning that names them.
A key that is on the account's page only through a delegated key book cannot vote this way yet: that takes a delegated signature, which the gateway does not make.

The order of the steps keeps the account yours at every point. The control book is made with one of your keys and gets the others, with its
threshold, in one transaction. The control account is created only afterwards, and Accumulate runs that transaction only when the control book
has signed it too, so there is never a control account that its book cannot sign for. `kernelSetupSteps` (SDK) and `certen_kernel_setup_plan`
(MCP) show beforehand what will be signed and by which key page.

### An account that has no authority of its own

A data account made without an authority obeys its identity's. It works on Accumulate, but no payment from it can be proven, so a kernel account
cannot use it. Give it a list of its own, with the same key books that hold it today:

```bash
certen kernel own-authority <identity id> --account data --sign-with me
```

or `giveKernelOwnAuthority(client, { identity, page, account: 'data', signer, beforeSign })`; without `beforeSign` the answer is the plan (`state: 'planned'`). It is one transaction, and Accumulate runs it only when every
key book it names has signed. Name the keys of further books with `--also-sign-with`; if their holders sign elsewhere, `--others-sign-later` signs
your part and leaves the change waiting for them. Run again, it finds the change that waits and adds only the signatures that are missing; it never makes a second one. Whoever could sign for the account before can afterwards, and nobody else. It refuses, with
`KERNEL_AUTHORITY_REFUSED` and before anything is signed, where that would not hold: the identity has a disabled authority, or its own key book does
not hold the account. `KERNEL_AUTHORITY_SIGNERS_MISSING` names the book whose keys are missing.

From then on a change of the identity's authorities no longer reaches the account: change both.

### An account set up under one key book

An account made before this has its control account under the key book that pays. It works, and whoever can pay can take it. Give the control
account a book of its own; its URL, the kernel account and the address stay as they are:

```bash
certen kernel separate-control <identity id> --sign-with me --control-sign-with control-1 --control-key control-2
```

or `separateKernelControl(client, { identity, page, control: 'control', signer, controlKeys, controlSigners })`. It makes the control book, adds
it as a second authority, and only then removes the one that pays. Accumulate needs the new book's signature for the addition and both books'
for the removal, so the old one never goes before the new one has shown that it can sign. After a stop, run it again.

The address is shown when the contract is there and CERTEN's own reading of the chain has confirmed its code, its two accounts and its
verifier. Until then the state is `ordered` or `confirming` and there is no address, because money sent to an address without its contract
cannot be moved. A contract that could not be deployed is `failed`, costs nothing, and can be ordered again.

`certen setup --execution kernel`, with the same `--control-...` options, does it as part of setting a machine up, and where the gateway takes new payments only from kernel accounts
(`kernel.required` of the chain in `GET /v1/chains`) `certen setup` does it without being asked. `certen status` and `certen send` use the
kernel account where it is the only one that can pay, or with `--execution kernel`. They compare the amount with what the account holds and
ask for no gas: CERTEN pays it. In the SDK this is `client.readiness({ identityId, chain, execution: 'auto' })`.

## Paying through `POST /v1/transaction`

Registering needs an API key with the scope `kernel:write` (or `billing:write`). The key that `certen login` or the portal gave you before that scope existed does not have it: run `certen login` again. `openKernelAccounts` and `certen kernel create` look
at the key first (`GET /v1/me`) and say so (`KERNEL_PAYER_SCOPE_MISSING`) before anything is signed, ordered or paid.

To stop paying for an account, list the accounts and end the registration by its id. What was admitted before is still sent and charged; new payments wait until somebody registers the account again. Revoking the API key does not end the paying.

```ts
const { data } = await client.kernelAccounts.list();
await client.kernelAccounts.stop(data[0].id);
```

```bash
certen kernel accounts
certen kernel stop <id>
```

The short way: the gateway builds the entry, the SDK reads it back from its bytes, compares every call with your request, and only then signs.

```ts
// once: your organization pays for the proofs and the gas of this account
await client.kernelAccounts.register({ chainId: 84532, kernel, keyPage: 'acc://org.acme/book/1', publicKey, sign });

const { intentId, status } = await client.execute.send({
  execution: 'kernel', identityId, chain: 'base-sepolia', toAddress, amount: '0.001', publicKey, sign,
});
await client.execute.wait(intentId);
```

```bash
certen kernel register --chain base-sepolia --kernel 0x… --key-page acc://org.acme/book/1 --sign-with dev
certen tx create --execution kernel --to-chain base-sepolia --to 0x… --amount 0.001 --sign-with dev
```

- `execute.contractCall` and `transaction.create` take `execution: 'kernel'` as well. A contract call names at least one event in `expectedEvents` (`EFFECT_REQUIRED` without it, before anything is
  sent); `eventTopic('Paid(bytes32,address)')` makes the `topic0`. With `create`, state the transfers as `legs`: amounts are in whole units, the
  value of a contract call is in wei. The single-transfer shape is refused, because it means base units there.
- The legs of one chain run together or not at all. Each chain runs its part on its own. To run one payment after another on the same chain, put the hash of the
  earlier one in `afterTx` of the leg.
- On a Midnight network the amount is in whole units of NIGHT (or of the token, with `tokenAddress` and `tokenDecimals`), `fromAddress` is the 32-byte
  address, and `targetKind: 'shielded'` pays a shielded address. `kernel register` there needs `--principal` and `--control` too.
- `status: 'queued'`: another write to the same account goes first. Yours is sent by itself; do not open it again.
- The window ends at `expiresAt`, or after 24 hours.
- The same idempotency key returns the same payment. If it was signed already, nothing is signed again.
- Nothing is signed (`SIGNING_DATA_MISMATCH`, with the field) when the entry has another recipient, value, call data, number of calls, chain, account, order or
  window than the request, a gas floor other than 50,000, or an unchecked token return.
