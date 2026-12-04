# Kernel intents (version 1)

A kernel account is one permanent contract per account on each EVM chain (`CertenKernel`). It runs call batches that its owner
writes to a **principal data account** on Accumulate, and changes its verifier set on intents written to a **control data
account**. The SDK builds those writes, reviews them the way every signing tool must, and signs them through the same governance
route the principal's own entries use. Authority for the format: certen-contracts `kernel-spec/derivation/DERIVATION_V1.md` and
`kernel-spec/launch/INTENT_WIRE.md`.

Nothing here touches the legacy `CERTEN_INTENT` path (`client.execute`), which is unchanged.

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
  false, which the kernel requires);
- refuses any header field but the memo and metadata: no `Expire`, `HoldUntil`, extra authorities, hash lock or field above 8 (D-2);
- leaves `WriteToState` off unless asked (half the fee);
- checks the account URL against the kernel grammar (K-1.1, `CertenKernel._checkUrl`).

`writeKernelIntent` reviews first and refuses on any `refuse` finding, then sends the items as one governance `write_data`, checks
the returned transaction with the SDK's signing check, and additionally recomputes the transaction hash from a kernel header (fields
1 to 4 only) and the entry it built: a transaction carrying anything else gets no signature. It returns the Accumulate transaction
hash, which is what identifies a kernel intent.

The encoders are exported on their own (`encodeKernelIndex`, `parseKernelIndex`, `encodeKernelCalls`, `encodeKernelControl`,
`kernelEntryHash`, `encodeKernelHeader`, `kernelTxHash`, `kernelLeaf`, `deriveKernelLeaf`, `kernelAccountId`) and pass the 45
shared derivation vectors byte for byte.

## The review rules

`reviewKernelIntent(intent, context)` returns `{ rule, level, message }` findings. A tool must not sign past a `refuse`.

| Rule | When | Level |
|---|---|---|
| `control_change` | any CONTROL leg: what changes, and table 3.4 of the kernel spec for the resulting set | warn |
| `verifier_not_released` | a verifier being added is not on the release list for that chain (address and code hash) | refuse |
| `release_list_missing` | no release list supplied | refuse for CONTROL, warn for EXECUTE |
| `call_defaults` | a call with `minGas` 0 or `checkReturn` false that the building tool did not set explicitly | warn |
| `control_pending` | another CONTROL intent for the same kernel is pending | warn |
| `account_busy` | another write to the same data account is open, or its authorities are being changed (the validators refuse a write that shares its block with another, or whose account's authorities change before they read it) | warn |
| `moment_sensitive` | an ERC-20/721 approval, or a swap with no minimum output (`KERNEL_MOMENT_SENSITIVE` lists the selectors) | warn |
| `control_authorities_equal` | the control account's authorities equal the principal's | warn |
| `kernel_no_code` | the kernel is known to hold no code | warn |
| `window` | less than 1 h of the window left / at or after `notAfter` | warn / refuse |
| `header_forbidden` | header fields D-2 forbids | refuse |
| `index_rules` | the index, the item shape (`[index, payload…]`) or a payload breaks a rule | refuse |

The review re-derives everything from the intent's items before judging, so it reviews the bytes that will be signed.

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

Neither signs nor sends. Both exit 1 when any finding refuses; `build` then prints no intent.
