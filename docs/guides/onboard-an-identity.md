# Guide — Onboarding an identity

An **identity** is an Accumulate ADI (`acc://your-org.acme`) with a key book and a key page. It is the thing that signs and is named as an
authority. What holds the money is its **kernel account**, a contract on each chain you choose, which pays only with a proof that your key book signed.

**Creation is asynchronous.** `POST /v1/identity` returns `202` and provisioning continues in the background.
Code that assumes a synchronous `201` will race.

---

## The short version: `certen setup`

If you are not integrating against the raw API, the CLI does all of this, waits for the identity to
become genuinely usable, and tells you what is still missing:

```bash
npm install -g @certen.io/cli
certen keys generate --name control-1     # two control keys, for the kernel account
certen keys generate --name control-2     # keep this one somewhere else
certen setup --control-sign-with control-1 --control-key control-2    # signing key, account, identity, kernel account, checks — until it says "Ready"
certen send 0.0001 ETH --to 0xRecipient   # the first transfer; it ends in a receipt: what is verified, and what is not
certen receipt                            # the record again, whenever you want it
```

The control keys can change how the kernel account is verified, and so who can take it. They must not be able to pay, and nobody can replace them when they are lost. That is
why you make them yourself: without them `setup` stops with `KERNEL_CONTROL_KEYS_MISSING`, with everything before that step saved.

`certen setup` makes the signing key first, then the account it creates (`--new-account`, no browser) or signs you in to the one you have
(`--existing-account`, device authorization: you never copy an API key), then the identity, then the kernel account (several minutes). It
is idempotent: it creates only what is missing and reuses the identity it recorded on a previous run, which matters because an organization
made with a key may hold one identity until it is approved. It reads the key page from Accumulate itself, so there is no `curl` to run and no
`can_sign` to interpret by hand (the three-valued field below is still what it waits on). It exits `0` only when you can act, and saves the identity,
key and chain as your context so the commands after it need none of them. If it stops, it says why and ends with `next: <command>`.

```bash
certen status                  # is THIS identity, on THIS chain, with THIS key able to act? names the first thing in the way
certen identity list           # the identities of your organization (UUID, ADI, status)
certen identity retire <id> --yes   # free the quota slot of an identity you no longer need (it never touches the on-chain ADI)
```

When `setup` says **Ready**, fill the account: send the chain's coin from any wallet to the kernel account's address, which `setup` and `certen status` print. It needs only what it is to send;
CERTEN pays the gas of its payments. Then `certen send` is the first thing to do with the identity: it checks readiness again before it asks for your passphrase, shows what the signature will authorise, signs, waits for
the proof (about half an hour), verifies the proof here and writes `~/.certen/receipts/<intent-id>.json`. Exit `0` there means **verified**, `4` means done but not fully verified (it names what is missing). See
[first-proof-in-three-commands.md](first-proof-in-three-commands.md) for what each line of the receipt means; the contract-call route (`certen call`) is described there too.

`certen login` and `certen init` are the same steps one at a time, and unchanged.

---

## The raw API path (advanced)

Everything below is what `setup` does on your behalf, for when you are building the same flow yourself, against the API or with the SDK.

```bash
export CERTEN_API_URL="https://gateway.kompendium.co"
export API_KEY="ck_live_..."
```

## 1. Generate a key — locally, and keep it

```js
import nacl from 'tweetnacl';
import { createHash } from 'node:crypto';

const kp = nacl.sign.keyPair();
const publicKey = Buffer.from(kp.publicKey).toString('hex');                  // 64 hex
const publicKeyHash = createHash('sha256').update(kp.publicKey).digest('hex'); // 64 hex
// kp.secretKey never leaves your process.
```

## 2. Create the identity

**Send `public_key`, not just `public_key_hash`.** An identity registered with only the hash cannot sign —
that combination was once accepted here and then rejected at signing time, leaving an identity that consumed
quota and could never be used. `PATCH /v1/identity/:id` can repair one if the hash matches, but supplying the
key up front is the path that works.

```bash
curl -X POST $CERTEN_API_URL/v1/identity \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "name": "buyer-bot",
    "public_key": "<64 hex>",
    "public_key_hash": "<64 hex>",
    "credits": 50000
  }'
# → 202 { "identity": { "id": "<uuid>", "status": "creating", ... } }
```

Name no chain here. `chains` (`--chains` in the CLI) opens an account in the format of CERTEN's validators, which were stopped on 2026-12-26, and is refused:
`422 LEGACY_INTAKE_CLOSED`. The account on a chain comes in step 4.

`credits` funds Accumulate operations for the identity. Without credits its votes and transactions fail to
submit — and that failure looks like an unrelated network problem, so fund at create time.

## 3. Wait for provisioning, then check `can_sign`

```bash
curl "$CERTEN_API_URL/v1/identity/<uuid>" -H "X-API-Key: $API_KEY"
```

Poll until `status` is terminal, then **verify `can_sign` is true before building anything on it**. That one
field is the difference between an identity that works and one that will fail at the last step of every
flow. If provisioning failed, `error_message` says why; provisioning retries on transient faults.

`can_sign` has three values, not two. `null` means the on-chain key page **could not be read** — unknown,
not usable. Never round it up to a soft yes: an Accumulate outage is exactly when that distinction matters
most, and an identity reported ready on a `null` is one that fails at signing time with no explanation.

The CLI encodes all three outcomes:

```bash
certen identity create --name buyer-bot --sign-with dev --wait
# waits for status terminal AND can_sign === true; exits non-zero on false OR null
```

Subscribe to [webhooks](https://gateway.kompendium.co/reference) instead of polling if you are onboarding more than a handful.

## 4. Open the kernel account on each chain

This is several signed steps (a second key book, two data accounts, the contract), so use the CLI, or `openKernelAccounts` in the SDK:

```bash
certen keys generate --name control-1
certen keys generate --name control-2     # keep this one somewhere else
certen kernel create <uuid> --chain base-sepolia --sign-with dev --control-sign-with control-1 --control-key control-2
```

It shows what it will sign, and that nobody can recover the account, and asks; in a script give `--yes`. After a stop, run the same line again: it goes on from where it is. What each step
is for is in [kernel-intents.md](kernel-intents.md#kernel-accounts-for-an-identity).

The address it prints is `msg.sender` for anything the identity executes, so it is what your contracts should be told about. Send it the coin that it is to pay with, and
only after the command says that the account is deployed. It appears on the identity under `kernels`.

`chain_accounts` are the abstract accounts of before 2026-12-26. They stay readable, and no new payment can leave from them on the hosted gateway.

---

## Quota, and cleaning up

Organizations have an identity cap. Test identities count against it, and a failed one used to count too.

```bash
curl -X DELETE "$CERTEN_API_URL/v1/identity/<uuid>" -H "X-API-Key: $API_KEY"
```

That **retires** the identity and frees the slot. It is a soft delete inside Certen only — the on-chain ADI,
its key book, and its key page are untouched and keep existing on Accumulate. So it releases quota; it does
not destroy anything, and it is not a way to revoke a key. If you are iterating in a test org, retire as you
go — hitting the cap mid-integration is avoidable and confusing when it happens.

## Checklist

1. Key generated locally; secret key never sent anywhere.
2. `public_key` **and** `public_key_hash` both sent at create.
3. `Idempotency-Key` sent — a retried create otherwise burns quota on a duplicate.
4. Waited for a terminal status; **`can_sign` is true**.
5. `credits` funded.
6. Kernel account deployed, its address recorded, and the control keys kept apart from the key that pays.

Next: [external-signing.md](external-signing.md) — the flow every integration uses.

Full schema: **<https://gateway.kompendium.co/reference>**.
