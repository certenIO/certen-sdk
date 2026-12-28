# Guide — A second organisation's approval on a payment account

One organisation (call it **A**) makes payments. A second (**B**: an auditor, a registry, a counterparty) must approve each one before it can run. This is not a panel on one key page
([multisig-panel.md](multisig-panel.md)): B has its own identity, its own key book and its own keys, and the rule lives on A's payment account, so it holds for every payment that A makes from it.

The mechanism is Accumulate's own: an account's **authorities** are the key books that must sign for it. Make B's book an authority of A's payment account (`<adi>/kernel`), and every
payment waits for B's vote. The header field `additional_authorities` (`--authority`) asks for a further approval of one payment only, and A decides each time whether to ask: it is no rule that binds A.
For a payment from a kernel account it needs a gateway whose proofs carry it; one that cannot yet answers `422 KERNEL_AUTHORITIES_ON_ACCOUNT`.

These steps were run end to end on Kermit and Base Sepolia in the format of before 2026-12-26, with two identities in one organisation. With a kernel account Accumulate keeps the same rule;
that way has not been run end to end yet.

A needs an identity with a kernel account: [kernel-intents.md](kernel-intents.md#kernel-accounts-for-an-identity).

## 1. A makes B's book an authority of its payment account

```bash
certen governance add-authority \
  --identity acc://a-corp.acme \
  --account  acc://a-corp.acme/kernel \
  --authority acc://b-corp.acme/book \
  --sign-with a-key
```

Name the account: without `--account` the change goes to the identity itself, and payments do not wait for B. `<adi>/kernel` is the name that `certen kernel create` gives the payment account. That account has
A's own book on its list from the start, and must keep it: the change adds B's book beside it.

The card shows the change before A signs. For an account with no list of its own the gateway first adds the books that hold it today, so that they are not lost; the CLI accepts A's own book and nothing else, unless
you name it after confirming it yourself (`--pinned-authority <book>`).

## 2. B accepts being added

The transaction does **not** run when A signs. Accumulate asks every book that is being added to accept, and the transaction stays `pending` until enough keys of B's book have signed. (It is easy to mistake for a
hang: the gateway reports `pending_signatures`, and the status does not make plain that B is being waited for.)

B finds it and approves, checking what it approves:

```bash
certen pending list --identity acc://b-corp.acme
certen pending sign <transaction hash> \
  --identity acc://b-corp.acme --signer-url acc://b-corp.acme/book/1 \
  --public-key <B's key, 64 hex> --vote approve --sign-with b-key
```

`pending sign` rebuilds the transaction from the gateway's bytes, checks the hash it is asked to sign against it, and prints what it would approve before it asks. When the transaction has run,
`acc://a-corp.acme/kernel` lists both books under its authorities (`query` the account on any Accumulate node to see it).

## 3. Every payment of A now waits for B

A pays as usual (`certen send`, `certen tx create --execution kernel`). A's signature counts for A's book, and the entry on `acc://a-corp.acme/kernel` stays `pending` on Accumulate until B's book has signed **that**
transaction, in the same way:

```bash
certen pending sign <the payment's transaction hash> --identity acc://b-corp.acme --signer-url acc://b-corp.acme/book/1 \
  --public-key <B's key, 64 hex> --vote approve --sign-with b-key
```

What B is shown is read from the transaction's own bytes: the account, the chain, every call (target, value, call data) and the end of the window. B compares it with **its own record** of what it expects to approve.
The events that a call should emit (`expectedEvents`) are not in the transaction, so B does not approve them. If B votes `reject`, the payment cannot run.

**The window goes on while B decides.** A payment that has not run when its window ends never runs: 24 hours after A opened it, unless A said otherwise (`--expires-in`, 7 days at most). B's time comes out of
it, and so does the proof afterwards: about half an hour for each, one after the other.

## 4. Seeing that B approved

No file has it yet. Today the command below answers `Not shown: who approved` and `NOT ESTABLISHED` for every payment, whoever approved it.

```bash
certen proof verify <intent-id> --rpc <your node> --require authority
```

When a file has the part for it, there is for each authority a line `Approved by <book>: page <page>, version <n>, 1 of the needed 1: <key>`, one for A's book and one for B's. The signatures are then checked on your machine, from the evidence file.
The status of the payment shows the same as `legs[].approvers`. A counterparty
without an account can check the file too: [verify-a-proof.md](verify-a-proof.md).

## What to remember

- Adding an authority needs that authority's acceptance. Plan for B to be waited on, and say so to A.
- B approves each payment, not once. The rule is on the account.
- **B's rule covers payments, not control.** Whoever holds the keys of A's control account (`acc://a-corp.acme/control`) can change who verifies the kernel account, and so take it, without B. If B must have a say
  in that too, make B's book an authority of the control account as well.
- Taking B off the list is `certen governance remove-authority` on the same account, and it needs the signature of every authority there is, so B's too (not run here).
- If B's keys are lost, no payment can run any more.
