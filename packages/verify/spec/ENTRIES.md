# The entries of a leg on the results account

What became of a leg of a kernel intent on an EVM chain stands on a data account on Accumulate, one entry for each leg. An entry stays for ever. When another outcome holds later, a second entry corrects it. This text says how to read both. The reader in this package is `src/entries.ts`; the bytes that the writer makes, and what its own reader says of them, are in `test/fixtures/entries/vectors.json`.

**An entry is no proof.** It says who says what. The file that its `evidence` names proves the outcome: verify that one (`ZKEV1.md`).

## `certen-exec-result/1`, module `evm`

The first entry of a leg. UTF-8 JSON in the one form of `ZKEV1.md` 2.1, as the one item of a `writeData`:

```
{"core":{"actionKey":{"chainId","kernel","kind","legIndex","txHash"},
         "effects":{"declaration","verdict","which","why"},
         "evidence":{"format":"zkev/1","location":"zkev/1/<sha256 without 0x>","sha256","size"},
         "outcome":{"authorization","block":{"hash","number","timestamp"},"leaf","reason","status","transaction"},
         "outcomeProof":null},
 "format":"certen-exec-result/1","module":"evm","signatures":[]}
```

`actionKey`, `outcome` and `effects` are those of the answer on the file (`ZKEV1.md` 8), and `evidence.sha256` is the hash of its core. The hash of an entry is `sha256(sha256(bytes))`. Bytes that are not in this form, or that contradict themselves, are no entry and say nothing.

## `certen-exec-correction/1`, module `evm`

An entry that corrects another entry of the same leg. The first entry stays on the account, unchanged. Encoding, address and hash (`sha256(sha256(bytes))`) are those of `certen-exec-result/1`, and so are `actionKey`, `effects`, `evidence`, `outcome` and `outcomeProof` in `core`; they say the outcome that holds now. `core` has three more keys:

- `corrects`: the hash of the entry that it follows: the leg's first entry, or the correction before this one.
- `was`: `{effects, evidence, outcome}` of that entry, exactly as it says them.
- `replacedBlock`: `{found, hash, number}`: the block that the chain does not have any more, and the one it has there now. **`found` equal to `hash`: no block was replaced.** Two judgements by the same block contradicted each other, and a person ruled. The block is then the one that decided the outcome before (`was.outcome.block`), and a correction that names another one is none.

**Reading.** Take the leg's first entry. Go through the corrections in the order of the account, only those written by the same key book. One counts when its leg is the same, `corrects` is the hash of the entry that holds until then, and `was` is what that entry says; it holds from there on. Every other one, also a copy, says nothing. So of two corrections of one entry the first on the account counts, and those that follow the other one do not. An outcome may come back later in the chain with the same `evidence.sha256`; do not drop it as a copy. A writer stops at five; a reader follows the chain to its end, however long. `was.evidence.sha256` differs from `evidence.sha256`. A reader that knows only `certen-exec-result/1` passes corrections over and reads the first entry, without an error; it does not learn that another outcome holds.

A correction is no proof by itself: verify the file that its `evidence` names.

## What this package says of a file (`withStanding`)

The outcome that a file proves is compared with the entry that holds now. Another file may show the same outcome, so `outcome` and `effects` are compared, and not the hash of the evidence.

| `standing.state` | When | The answer on the file |
|---|---|---|
| `holds` | the account says the same outcome now. `corrections`, `first` and `now` say whether it was corrected before, and what was written first | as it was |
| `corrected` | an entry before the last one says it | `refused`, `outcome_corrected` |
| `differs` | no entry says it, and the account says another one | `unverifiable`, `entry_differs` |
| `no_entry` | the account was read to its end and has no entry of this leg | `unverifiable`, `no_entry` |
| `not_known` | the account was not read, or not to its end; the node is behind or does not show who signed the entry; the first entry is by another key book than the one that holds the account | not read, because nobody named the account: as it was. Named, and not known: `unverifiable`, `standing_not_known`. **Never read this as "not corrected"** |

Whoever names the account asks for this check, so an answer without it is never `verified`. An answer that is `unverifiable` or `refused` for a reason of the file keeps that reason.

`outcome_corrected`, `entry_differs`, `no_entry` and `standing_not_known` are not in `refusals.json`: that list is what a file alone can give. `ruled` is `true` when a person ruled in the last correction.
