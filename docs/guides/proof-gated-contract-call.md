# Guide — Proof-gating an arbitrary contract call

Your **kernel account** can call any function on any contract, and it makes only the calls that your key book signed: the account's contract checks a
zero-knowledge proof of the signature before it calls. Another target, another value or another byte of calldata has no such proof.

The proof guards what **your account** does. Who else may call the contract is decided by the contract: if a function is to run only with a proof,
let it accept calls from your kernel account only, for example by making the kernel account its owner. The concept is in
[proof-gated-enforcement.md](https://gateway.kompendium.co/reference); this is the wire format.

**You need** an identity with a kernel account on the chain ([kernel-intents.md](kernel-intents.md#kernel-accounts-for-an-identity)). The kernel account is
`msg.sender`, and it holds the coin that a call sends along.

CERTEN's validators were stopped on 2026-12-26. A payment without `"execution": "kernel"` is in their format and is refused (`422 LEGACY_INTAKE_CLOSED`).

---

## The call

Save this as `buy.json`:

```json
{
  "legs": [{
    "chain": "base-sepolia",
    "toAddress": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
    "amount": "0.0015",
    "contractCall": {
      "target": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
      "value": "1500000000000000",
      "functionSignature": "buy(bytes32)",
      "args": ["0x4d7953686f704f7264657200000000000000000000000000000000000000002a"],
      "expectedEvents": [{
        "contract": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
        "topic0": "<keccak256('Paid(bytes32,address)')>"
      }]
    }
  }]
}
```

```bash
certen tx create --identity <identity id> --execution kernel --intent @buy.json --sign-with dev --wait
```

It shows what the signature will authorise, read back from the bytes, asks, signs and waits.

The same call without a file. `--expect-event` names the event that shows that it worked, here `Paid(bytes32,address)` of the called contract (for another contract write its address before it, `0x…:Paid(bytes32,address)`):

```bash
certen call --identity <identity id> --chain base-sepolia --to 0x9F452b98e33fF3F973a12ee9333B33082D824816 \
  --fn 'buy(bytes32)' --arg 0x4d7953686f704f7264657200000000000000000000000000000000000000002a --value 1500000000000000 \
  --expect-event 'Paid(bytes32,address)' --sign-with dev --wait
```

`certen call` finds the kernel account by itself; `tx create` needs `--execution kernel`. A call that names no event is refused before anything is signed (`EFFECT_REQUIRED`).

| Field | Notes |
|---|---|
| `functionSignature` | Human-readable, e.g. `buy(bytes32)`, `note(bytes32,string)`. Not a selector. |
| `args` | In signature order. `bytes`/`bytes32` as `0x`-hex; ints as string or number — **use strings past 2^53**, where JSON numbers silently lose precision. |
| `value` | The coin sent with the call, in **wei**. `"0"` for a pure call. |
| `amount` (leg) | `"0"`, or the same sum as `value` in **whole units**: `"0.0015"` is 1500000000000000 wei. Anything else is refused (400). |
| `toAddress` | The same address as `target`. |
| `expectedEvents` | At least one, see below. Without it: 422 `EFFECT_REQUIRED`. |

The same over HTTP. The two steps of signing are those of every payment: rebuild and check what `signing_data` asks for, sign `hash_to_sign`, POST the signature to `submit_url`.

```bash
curl -X POST $CERTEN_API_URL/v1/transaction \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "identity_id": "<identity id>",
    "execution": "kernel",
    "intent": {
      "legs": [{
        "chain": "base-sepolia",
        "toAddress": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
        "amount": "0",
        "contractCall": {
          "target": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
          "value": "0",
          "functionSignature": "confirm(bytes32)",
          "args": ["0x4d7953686f704f7264657200000000000000000000000000000000000000002a"],
          "expectedEvents": [{
            "contract": "0x9F452b98e33fF3F973a12ee9333B33082D824816",
            "topic0": "<keccak256('Confirmed(bytes32)')>"
          }]
        }
      }]
    }
  }'
```

Then poll `GET /v1/transaction/{id}`. Expect about half an hour for each proof, one after the other. When it has run, `certen proof verify <intent id> --rpc <your node>` checks the
evidence on your own machine ([verify-a-proof.md](verify-a-proof.md)).

---

## What the call did: `expectedEvents`

A call that does not revert has not necessarily done anything. So a contract call names at least one event that shows its effect:

- `contract`: the contract that emits it. Not the kernel account itself.
- `topic0`: the keccak256 of the event's signature with its types alone, e.g. `Paid(bytes32,address)`.
- `dataHash`: optional, the keccak256 of the event's data that is not indexed, when an amount or a recipient in it matters.

The events are **not part of what is signed and no condition of the call**. The call runs first, and its receipt is looked at afterwards. The payment stays `executed` either way,
because it did run, and the leg's `effects` in `GET /v1/transaction/{id}` says what was found:

| `effects` | Meaning |
|---|---|
| `met` | the event is there |
| `unmet` | it is not |
| `unprovable` | another contract ran in the same transaction and could have emitted it |

For the last two the webhook `transaction.effect_not_shown` is sent. Read `effects`, not only the status, before you treat a call as done. `expectedState` names storage slots
in the same way, beside at least one event.

## When it does not run

- **The call reverts:** nothing of that chain's calls happened. The payment is not used up: whoever has its proof can run it again until its window ends. Do not sign a second one before that.
- **The window ends:** 24 hours after you opened it unless you say otherwise (`--expires-in 2h`, or `expires_at`; 7 days at most). A payment that has not run by then never runs, also when
  a signature was missing or the proof came too late. Leave room for the proof.
- **A further signer:** add its key book to the payment account, see [co-authority-approval.md](co-authority-approval.md). For this one payment
  only, name it in `additional_authorities` (`--authority`); a gateway whose proofs cannot carry that yet refuses it (422 `KERNEL_AUTHORITIES_ON_ACCOUNT`).

---

## Getting the calldata right

The failure that costs the most time is a silently mis-encoded argument, because the wrong call is then proven faithfully. Two habits:

- **Confirm the signature against the deployed ABI**, not the source you have locally. `note(bytes32,string)`
  and `note(string,bytes32)` are different functions with the same name.
- **Simulate first**, from your kernel account. `cast call` tells you in a second what the proof would tell you in half an hour.

```bash
cast call 0x9F452b98e33fF3F973a12ee9333B33082D824816 "buy(bytes32)" 0x4d7953686f704f7264657200000000000000000000000000000000000000002a \
  --from $KERNEL_ACCOUNT --value 1500000000000000 --rpc-url $BASE_SEPOLIA_RPC
```

## Several legs

`legs` is an array, and one signature covers all of them. Legs on **one chain** run together or not at all. Legs on **different chains** are independent: one can run and the other not.
`"executionMode": "sequential"` runs them one after the other, serviced by CERTEN and not enforced by the chains. If leg B must not happen unless leg A did, and they are on two
chains, sign B after you have seen A.

Full schema, including every leg field: **<https://gateway.kompendium.co/reference>**.
