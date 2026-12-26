# The published form of the release list

**Proposed by C08 and approved by the lead, 2026-12-19: the form, the keys and the names of the formats.** Not part of `zkev/1`, and used by nothing yet. The rules are those of C07 C9. The account and its book do not exist: they come with C10, in the owner's signing session. Nothing has been written to Accumulate.

Code: `tools/zkev/release_list.py`. Vectors: `release-list-proposal-vectors.json`.

## 1. On Accumulate: the release by its hash

Accumulate takes no transaction above 20,480 bytes. The release in `release-list.json` has 95,007 bytes, nearly all of it the code of two kernel builds. **So an entry cannot hold a release.** It names one:

```
{"format":"certen-release-entry/1","id","sha256","validFrom"}
```

Canonical bytes (ZKEV1 2.1), the single data field of one `WriteData` to the main chain. `sha256` is over the canonical bytes of the release object, so it is the value that a core already names in `release.sha256`.

The bytes of the release are handed over beside it. Any copy will do: the hash decides.
**What this costs:** somebody must keep those bytes. If nobody has them, no reader can say whether the entry is `malformed`, and he must stop instead of guessing: `release_bytes_missing`.
So CERTEN also writes the bytes, in pieces, to a second data account, `release-bytes`. No rule reads that account. It is only one more place to fetch a copy from.

## 2. The list file

```
{"format":"certen-release-list-published/1",
 "account", "book",          // the data account, and the one book whose entries count
 "readAt",                   // time of the newest Accumulate header the reader had, in seconds
 "entries":[Entry]}          // every entry of the account, void ones too
Entry = {"position",         // on the main chain, from 0. null for a scratch write
         "mainChain",        // false for a scratch write
         "time",             // of Accumulate header N+1, where block N executed the entry
         "txHash",
         "book",             // the book that approved it
         "data",             // the bytes of the entry, hex
         "release",          // the bytes that the entry names, hex. null when it names none
         "void"}             // null, or the reason
```

| `void` | The first that is true |
|---|---|
| `not_on_main_chain` | a scratch write |
| `wrong_signer` | approved by another book |
| `malformed` | `data` is not an entry of section 1, or the bytes it names are no release with this `id` and `validFrom` |
| `names_asserter` | the release names an effect asserter |
| `id_taken` | an earlier valid entry has this `id`, with the same content or with other |
| `published_late` | `time` is less than an hour before `validFrom`. The first entry that is void for no other reason is excepted |
| `valid_from_taken` | an earlier valid entry has this `validFrom` |

**The first valid entry of an `id` counts. A later one changes nothing,** whatever it says: nobody can take an entry back, so one slip must not stop every verifier. The `id` and the `validFrom` of a void entry stay free: after a malformed entry a good one with the same `id` counts.
Whoever builds a list from the account names the entries that do not count, each with its reason, in his answer. So a list built this way never has an `id` or a `validFrom` twice. A finished list file that has one twice is refused all the same (ZKEV1 section 5): no account gives such a list.

Positions ascend and times do not go back, else the file is refused (`list_order`). A reader works out `void` himself, and refuses a file that says something else (`list_void`).
The embedded `release-list.json` is then the valid releases of such a file, in its order, with its `readAt`.

A release can hold deployments for version 5 of the statement beside those for version 4 (ZKEV1 5.1): they have the keys `statementVersion`, `role` and `rules`. The format names stay: no list with either kind stands on Accumulate yet, and a reader that does not know a key takes the release for none. A release with a deployment that no anchor can be is `malformed`.

## 3. Which release judges a block

As in ZKEV1 section 5: the latest begun, or else the first of the list. Only a reading with `readAt` at or after the block's time counts, and two operators must have one: else `release_list_old`. If they give different releases: `providers_disagree`.

## 4. What the file does not prove

`position`, `time`, `book` and `txHash` are statements. A stranger checks them by reading the account on two nodes. A proof of each entry to an Accumulate header could be added later as one more key.

## 5. Open

1. The account, its book and `release-bytes` (C10).
2. The layout of the pieces in `release-bytes`. No rule depends on it.
