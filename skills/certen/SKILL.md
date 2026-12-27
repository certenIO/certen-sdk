---
name: certen
description: Give this agent a CERTEN identity and let it execute proof-gated actions on any chain it is linked to. It never spends without the owner's explicit consent.
version: 0.3.0
metadata:
  openclaw:
    requires:
      bins: [node, certen]
    install:
      - kind: node
        package: "@certen.io/cli"
        bins: [certen]
---

# CERTEN for agents

CERTEN gives an agent an on-chain identity it does not custody a key for, accounts on the supported
chains that only execute what a zero-knowledge proof shows the identity signed, and a receipt a stranger can verify
without trusting the agent or its owner. Use it for anything where money is at stake and more than
one party has to agree: escrow legs, settlement, arbitration, insurance, a regulator's seat.

Do NOT use it for chat, discovery, or small per-message fees. A proof costs money (`certen pricing --json` and the quote say how much)
and takes about half an hour. Putting that in front of a $3 fee
makes everything slow and proves nothing anyone needs proved.

Every command below prints JSON with `--json`, wrapped as `{"ok": true, "data": ...}` on success
and `{"ok": false, "error": {"code": ..., "message": ..., "retryable": ..., "next": ...}}` on failure. Read `data`, never the prose.

**The path is three commands: `certen setup`, `certen send`, `certen receipt`** (and `certen status` whenever you want to know what is in the way).
On a failure, branch on `error.code`, and read **`error.next`**: the one command that moves forward (`certen status`,
`certen setup`, `certen watch <intent-id>`, `certen <command> --help`). It is a single `certen ...` line built by the CLI itself, never copied from the gateway,
and `<angle>` tokens are values for the owner to choose. It is a hint, not a licence: **a `next` that creates, spends or signs (`setup`, `fund`, `send`, `call`) still needs the
owner's yes, exactly as the consent rules below say**; one that only reads (`status`, `watch`, `receipt`, `errors <CODE>`, `--help`) you may run.

## Consent, before anything else

An identity costs money. Every proof-gated action costs money and moves the owner's funds. So:

1. Quote first: `certen quote --chain <chain> --json` and `certen balance --json`. For a send, `certen send <amount> <asset> --to <address> --dry-run --json` is the gateway's **estimate** of that very send
   (it creates, signs and charges nothing, and lists what it did not check: show the owner those lists with the figure).
2. Show the owner the cost and the balance.
3. Ask, in plain words, whether to proceed. Do not proceed on silence.
4. Only then run the action. Never run `setup`, `send`, `identity create`, `call`, `tx create`, `governance
   *`, `credits topup` or `gas --drip` without an explicit yes for that specific action. The last two spend the **platform's** money, not the owner's: they refuse to run without `--yes` when nobody
   is at a terminal, and `--yes` is the owner's word, not yours. They print an Idempotency-Key: to repeat one, pass the same `--idempotency-key`, never a new one, and treat
   `CREDIT_TOPUP_UNCONFIRMED` / `DRIP_UNCONFIRMED` as "may have been applied" (read with `certen identity readiness` / `certen gas --wait` first).

If the owner has not told you which chain, use `base-sepolia` on testnet. It is the cheapest
chain CERTEN runs and every command here works on it. `telcoin-adiri` (chain 2017) is Telcoin's
Adiri testnet, whose gas is TEL rather than ETH; use it only when the owner asks for it, has set
`CERTEN_ENABLED_CHAINS` to include it, and `certen chains --refresh` lists it.

## One-time setup (owner runs this, or you run it with consent)

```bash
# with nobody at a terminal, the owner first sets CERTEN_KEY_PASSPHRASE to the passphrase of owner-1 (see below)
certen setup --yes --json --new-account --org-name <owner>-<handle> --name <handle> --key agent --no-passphrase --no-keyring --chain base-sepolia --control-sign-with owner-1 --control-key owner-2
certen status --json      # is this identity, on this chain, with this key, ready? exit 0 only when it is
```

The two control keys are the **owner's**, made by the owner with `certen keys generate --name owner-1` and `--name owner-2`, and never the agent's own: they can change how the agent's kernel account is
verified, and so who can take it; they must not be able to pay; and nobody can replace them when they are lost. Never make them for the owner, and tell the owner to keep one elsewhere. `--yes` also
says yes to opening the account, so show the owner this paragraph first.

`certen keys generate` encrypts them with the owner's passphrase, and `setup` (and `kernel create`) signs with `owner-1`. At a terminal it asks for the passphrase, so the simplest is that the **owner runs
the command**. Where you run it, nobody can be asked: it stops with `PASSPHRASE_REQUIRED` unless the owner has set `CERTEN_KEY_PASSPHRASE` in the environment for that one command. Never ask the owner to tell
you the passphrase, never write it into a file or a command line, and tell the owner to unset it afterwards: with it and the key file, one can change the account.

`setup` is one resumable command: the signing key first (an Ed25519 key that never leaves this machine), then an organization created **by that key** (`--new-account`: it
proves you hold the key, with a $10 trial; no browser, nothing to copy), then the identity, then its kernel account on the chain (several minutes), then the on-chain checks. Run the same line again and it continues. It
exits `0` only when the identity can act; otherwise the envelope carries `error.details.readiness` with the first blocker, and `error.next` is the command to run (`certen status`, or the
blocker's own fix).
**Then the owner fills the account**: the chain's coin, to the kernel account's address in `certen status --json`, once it is deployed. It needs only what it is to send; CERTEN pays the gas. `certen status --amount <n> --json` says whether it is enough.
An owner who already has an organization uses `--existing-account` instead (a person approves this machine in the portal), or `--token <registration token>`.
`--no-passphrase` stores the key unencrypted (file permissions only), which an unattended agent needs; a person with a passphrase should say so instead. The API key is stored in
`~/.certen/config.json`, and only its prefix is printed. Nothing goes into this skill's environment, and nothing needs to.

The older steps are still there one at a time: `certen keys generate --name agent --no-passphrase`, `certen signup --with-key agent --org-name <owner>-<handle> --no-keyring`,
`certen init`, and `certen doctor --json` (names the one thing blocking you, across the whole setup).

**Sandboxed hosts:** if this agent runs in a container whose home directory is wiped between
sessions, `~/.certen` vanishes with it. Persist `~/.certen/keys/agent.json` and
`~/.certen/config.json` in the workspace and restore them at session start, or the identity you
created cannot be signed for.

## Where am I

Run `scripts/where-am-i.sh` (bundled; `accounts` are the kernel accounts, by chain id) or the three commands inside it:

```bash
certen whoami --json          # org, key prefix, gateway, standing
certen identity list --json   # identities and their accounts per chain
certen balance --json         # spendable, held, and whether a shortfall is refused or only recorded
certen status --json          # ready to act on this chain with this key? the first thing in the way, and its fix (exit 0 only when ready)
```

`balance.enforcing` is the fact that matters: `false` means the gateway meters and records
shortfalls but refuses nothing (testnet today); `true` means a run short of funds stops with a 402.

## Get an identity

```bash
certen identity create --name <handle> --sign-with agent --wait --json
# the owner runs this one, or sets CERTEN_KEY_PASSPHRASE for it, as for setup
certen kernel create <id> --chain base-sepolia --sign-with agent --control-sign-with owner-1 --control-key owner-2 --yes --json
```

The result carries `id` (a uuid: use it in every later command), `adi_url` (the identity itself,
`acc://<handle>.acme`). `kernel create` opens its account on a chain; that address is this
agent's `msg.sender` there. `setup` does both.

One identity, many chains, no new identity and no new key: the same `kernel create` with another `--chain`.

## Send value, and keep the receipt

A plain transfer of the chain's native token (ETH on Base Sepolia) is one command, and it ends in a receipt:

```bash
certen send 0.0001 ETH --to <0xRecipient> --dry-run --json     # every check, nothing signed or sent. Look at it first
certen send 0.0001 ETH --to <0xRecipient> --yes --wait --json  # after the owner's consent: sign, wait, verify the proof, write the receipt
certen receipt <intent_id> --json                              # the same record, any time, re-verified here
certen watch <intent_id> --json                                # pick a wait back up (the intent keeps running if you stop)
```

- **`--yes` is required when no one is at a terminal**, and it is your consent made in advance: pass it only after the consent steps above. Without it, `send` exits `2`
  (`CONFIRMATION_REQUIRED`) before it reads a passphrase. `--yes` skips the question, never the check that the transaction the gateway returned is the one you asked for;
  the same `--yes` exists on `call`, `tx create`, `governance` and `pending sign`, which print what the signature authorises and then sign.
- The amount is **whole units** (`0.0001` is a ten-thousandth of an ETH, never wei). `send` moves the chain's **native** token only and refuses any other asset by name; for a token use `certen call` with
  `transfer(address,uint256)`. A recipient with a bad EIP-55 checksum is refused (`INVALID_ADDRESS`): fix the address, do not retry.
- It checks readiness before it unlocks anything. `NOT_READY` carries `error.details.readiness`: read `first_blocker` and its `fix`. An account that holds too little is `KERNEL_ACCOUNT_UNDERFUNDED`, with the `shortfall`: the owner sends it. Do not use `--force` to get past it
  unless the owner asks, and do not treat `unknown` as ready.
- **Report the receipt's `verdict`, never "it went through".** Exit `0` means **verified** (the evidence checked here, and the value arrived); `4` means **partial** or still pending, and `data.receipt.gaps` says what is not
  established; `5` means no evidence is served; `1` means failed (`TX_FAILED`, or evidence that does not hold); `130` means the wait was stopped and the intent is still running (`error.details.resume`).
  Never describe a `partial` receipt as verified. If the owner gave you a node they trust on the chain, pass `--rpc <url>` (or set `CERTEN_RPC_URL`): without one the block in which the payment ran is mostly
  not confirmed, and the verdict stays `partial` naming it. That is the honest answer, not an error to work around.
- `--wait` is off by default with `--json`: pass it, or the command returns once the signature is in (`send` exits `0`, the receipt reads `pending`) and you follow with `certen watch <intent_id> --json`.
  A payment takes about half an hour for each proof; do not shorten the wait.
- The receipt is saved to `~/.certen/receipts/<intent_id>.json` (no secret in it). `certen receipt --share` makes a link a counterparty can verify with no key.

## Execute something, proof-gated

Any contract call from the agent's kernel account. The account's contract makes exactly this call (target, value and
calldata), and only with a proof that the identity signed it, or nothing.

```bash
certen call --identity <id> --chain base-sepolia --to <contract> \
  --fn "ship(bytes32,string)" --arg 0x<orderId> --arg "TRACK-1" \
  --expect-event "Shipped(bytes32)" \
  --sign-with agent --wait --json
```

- Once the agent's identity, key and chain are chosen (`certen use identity|key|chain`, shown by `certen context`), `--identity`, `--chain` and
  `--sign-with` can be left out; each value taken from context is echoed on stderr, and an ambiguous or mainnet default is refused, not guessed.
- `--expect-event` names an event that the contract emits when the call has worked; a call from a kernel account without one is refused (`EFFECT_REQUIRED`). Its signature with the types alone, or
  `<address>:` before it when another contract emits it. Take the event from the contract's ABI or ask the owner; never invent one: the call would run and `effects` would say `unmet`.
- `--value <wei>` forwards native value with the call. Wei, as a string.
- An ERC-20 move is a call on the token contract: `--to <token> --fn "transfer(address,uint256)"
  --arg <to> --arg <amount in the token's base units> --expect-event "Transfer(address,address,uint256)"`. USDC has 6 decimals.
- `--expires-in 6h` (s, m, h, d) ends the window: 24 hours unless you say otherwise, 7 days at most. What has not run by then never runs, also a payment that is signed. Each proof takes about half
  an hour, one after the other, so leave hours: too short a window is refused (`CAPACITY_EXHAUSTED`) or runs out first.
- Do not use `--authority acc://…` (header authority). A payment from a kernel account refuses it
  (`KERNEL_AUTHORITIES_ON_ACCOUNT`): the owner adds the key book to the payment account (`<adi>/kernel`), and every payment waits for it.

Wait for the outcome with `certen tx status <intent_id> --wait --json`. Failures mean different
things — read `reason_code`:

- `target_reverted` — CERTEN did its whole job and the contract said no. A business outcome.
  Retrying the identical call reverts again.
- `expired` — the window ended before the payment ran: a signature was missing, or the proof came too
  late. Nothing executed. Open a new intent if it should still happen.
- `expectation_unmet` — the call ran but the events it committed to are missing from the receipt.
  It is NOT a success; do not report it as one.
- anything else — CERTEN did not complete. Infrastructure or funding. Read `certen errors --json`
  for the code you got.

## Hand the counterparty a proof, not a promise

```bash
certen proof verify <intent_id> --rpc <node> --json   # every leg, checked here from its own evidence
certen proof share <intent_id> --hours 72 --json      # a link that resolves with NO API key
```

The evidence is there some minutes after the payment ran. Until then wait and retry; do not send the counterparty a
bare transaction hash instead. They open the link with `certen proof open <link> --out evidence` and check the files
themselves (`certen proof verify <file> --rpc <their node>`): mostly only a node of their own can say that the file's block is on the chain. Then they
trust neither you nor CERTEN's servers for a payment on an EVM chain. On Midnight the outcome rests on the signatures of CERTEN's attestors.

`certen proof verify` exits `0` only when every leg is verified, and `4` when something is not established, which it names. Ask by the hash
of the transaction that was signed when you have it. (Payments of before 2026-12-26 have a `proof_id` and a proof of layers instead; the same command reads them.)
`certen proof verify <file> --payment <hash>` checks a downloaded evidence file of a kernel payment offline, with the codes of `certen-verify`
(`2`: not established, `4`: the outcome holds, but not that the intent was signed; neither is a verified payment).
Never report a proof as verified because a bundle says `verified`; report the verdict this command prints.

Every command that signs with `--sign-with` rebuilds the transaction the gateway returned and shows what the
signature authorises first (the confirmation card: a person at a terminal is asked; where no one can be, `send` requires `--yes`, which is the consent you give in advance, and the older commands go ahead). If it refuses
(`SIGNING_DATA_MISMATCH`, `SIGNING_DATA_ABSENT`), do not sign by another
route and do not retry with a bare hash: tell the owner. The consent rules above are unchanged.

## Being regulated

The owner can make their policy signer a required co-signer on this identity. From then on every
transaction this agent submits waits until the owner's rules approve it, and the agent cannot opt
out. The owner runs:

```bash
certen governance add-authority --identity acc://<handle>.acme \
  --account acc://<handle>.acme/kernel --authority acc://<owner-policy>.acme/book --sign-with agent --json
```

Once that is in place, a `call` or `tx create` returns with the transaction pending; the policy
signer decides and the transaction proceeds or is rejected. Treat `pending` as normal, not as an
error. `certen pending list --json` shows what is waiting.

## When something refuses you

- `CHAIN_NOT_PRICEABLE`: CERTEN's price book will not sell on that chain right now. That is on
  CERTEN's side; tell the owner and try another chain.
- `CHAIN_SUSPENDED`: the chain is paused while costs are investigated. Wait `retry_after_sec`.
- `402` / `INSUFFICIENT_BALANCE`: only when `enforcing` is true. `certen fund <usd> --chain
  <chain> --json` prints where to send testnet USDC.
- `LEGACY_INTAKE_CLOSED`: the payment does not say `--execution kernel`, or the identity has no kernel account there. `certen status --json` says which.
- Evidence that is still `pending`: normal for some minutes after a leg ran. Wait.
- Anything else: read `error.code`, then `error.next` (for a code the gateway publishes it is `certen errors <CODE>`, which says whose side it is and whether retrying can help).
  Retry only when `error.retryable` is true.

Never work around a refusal by changing amounts, retrying in a loop, or using another identity.
Report it to the owner with the code and the exact message.
