# zkev/1: every refusal

Generated from `refusals.json`. The section is that of `ZKEV1.md`. `block_authentication` has both verdicts: refused when the caller names the block for another chain, unverifiable when nobody names one that the answer rests on.

## Refused: the file is wrong

| Name | Section | When |
|---|---|---|
| `format` | 2.1, 2.2 | not canonical JSON of the schema, a number wider than its field, or nodes, additions or segments out of order or twice |
| `addition_core` | 9 | the addition names another core, is a state for a leg that ran, names storage slots of a leg that did not run, or shows the approvers of a leg that is not proven |
| `control_receipt` | 9.3 | the receipt of a CONTROL shows another block, epoch or changes than the core and the state give, or a certifying verifier that the kernel did not have or that is gone after a removal, is no CONTROL of this kernel, is there twice, or nobody asks for it and a state is there |
| `addition_unknown` | 9 | a kind of addition this version does not know |
| `release_unknown` | 5 | the id is not in the list, or the hash is not that release's |
| `chain_not_in_release` | 5 | no deployment on this chain |
| `release_not_in_force` | 5 | another release was in force at the deciding block |
| `intent_encoding` | 7.1, A.2 | the Accumulate transaction does not decode strictly |
| `intent_mismatch` | 7.1 | the transaction has another hash than the action key |
| `index_invalid` | 7.1, A.3 | item 0 is not a valid index, or the number of items is wrong |
| `leg_mismatch` | 7.1 | the leg at this place has another chain, kernel or kind, or does not exist |
| `leaf_mismatch` | 6.1, 7.1 | a payload is not the one the index names, or word 9 is not the entry hash |
| `item_64_bytes` | 7.1 | an executed leg's intent has an item of 64 bytes |
| `kernel_url` | 7.2, A.4 | an account URL is outside the kernel's grammar |
| `kernel_build` | 7.2 | the creation code is not a build of the release |
| `kernel_address` | 7.2 | the construction gives another address |
| `kernel_source` | 6.1 | the transaction is not on the account this kind of leg needs |
| `kernel_code` | 7.2 | other code at the kernel address, or none |
| `header_rlp` | 3, A.1 | not a block header |
| `outcome_form` | 7.3, 7.4 | fields that do not belong to this status or reason, or that are missing |
| `parent_link` | 7.4 | `parent` is not the parent of `block` |
| `state_form` | 2.2 | a trie node or an account value is malformed |
| `replay_slot_set` | 9.2 | the kernel marked the transaction as used and nothing shows a later use by something else, or the reverse |
| `event_block` | 7.3 | the event is in another block than the deciding one |
| `receipt` | 4 | the transaction or receipt is not in the block, or it failed, or the log does not exist |
| `node_unused` | 2.2 | a trie node that no check needs |
| `executed_log` | 7.3 | the log is not this kernel's event for this transaction, or has another leaf |
| `transaction_chain` | 7.3 | the transaction was signed for another chain |
| `window_rule` | 7.3 | the block is outside the leg's window |
| `adapter_not_in_release` | 5, 6.5 | the adapter is not in the release |
| `anchor_not_in_release` | 5 | the anchor is not that adapter's in the release |
| `light_client_not_in_release` | 5 | the light client is not that anchor's in the release |
| `epoch_history` | 7.4, 9.2 | the list of CONTROLs does not lead to the kernel's epoch and its four verifier places, or an element of it, or an event of `later`, is on the wrong side of the deciding block, or no kernel can have such a launch set or make such a change |
| `outcome_reason` | 7.4, 9.2 | the stated reason is not the reason at this block |
| `created_log` | 7.4 | `created` is not the creation of this kernel |
| `kernel_not_created` | 7.4 | the kernel is younger than the deciding block |
| `after_tx_unproven` | 7.4, 9.2 | the run of `afterTx` is not this kernel's event for it, is not shown, or is shown by the deciding block and comes after it |
| `before_leg` | 7.4 | the deciding block is older than the leg |
| `leg_time` | 6.4 | `leg.time` is not the time of the header that the statement names |
| `epoch_edges` | 7.4 | the ends of an Adiri epoch are not two pairs of neighbouring blocks at the ends of the epoch of the deciding block, or one is there that nobody asks for, or on another chain |
| `canonical_choice` | 6.5, 7.4 | true, but an earlier block or another row of the release is the one to show |
| `authorization_status` | 6.5 | the anchors, the event or the verifier set say something else |
| `authorization_form` | 6.5 | fields that do not belong to this status, or that are missing |
| `accumulate_receipt` | 6.5 | the receipt does not lead to its anchor |
| `anchor_code` | 9.2 | other code at the anchor address |
| `light_client_code` | 9.2, 9.4 | other code at the light client address |
| `anchor_record` | 9.2 | the anchor's record is missing or differs from the statement |
| `intent_proven_log` | 6.1a, 6.5 | not the anchor's first event for this transaction (version 5: not one that made or changed the record), or it differs from the statement |
| `statement_id` | 6.1 | not a P_intent statement |
| `statement_version` | 6.1, 6.1a | an older version of P_intent than the deployment is for |
| `guest_version` | 6.1, 6.1a | word 1 is not the version that the deployment is for |
| `chain_id_hash` | 6.1 | the statement is for another partition |
| `header_height` | 6.1 | a height below the lowest allowed, or too wide |
| `statement_chain` | 6.1, 6.1a | the statement is for another target chain. In version 5: the chains in the call are not 1 to 32 rising ones with this one among them, or word 5 is not their hash |
| `statement_anchor` | 6.1 | the statement is for another anchor |
| `statement_account` | 6.1 | words 7 or 14 are not the source account |
| `statement_tx` | 6.1 | word 8 is not the transaction |
| `statement_range` | 6.1 | word 10 too wide, or word 13 not zero |
| `executor_version` | 6.1, 6.1a, 6.5a | an Accumulate executor version that is not allowed. In version 5: a pair below the lowest of the anchor, or a leg that ran through adapter A under one that is not listed |
| `flags_unknown` | 6.1 | an undefined flag bit |
| `flags_required` | 6.1, 6.1a, 6.5a | a required flag is missing |
| `unknown_fields` | 6.5a | a leg ran through adapter A, and the anchor's record says that the ledger held fields that no proof read |
| `batch_section` | 6.1b | the section of the batch is not that of the payment, comes after it, was not taken by this anchor, or has a number out of its range, or its proof is for others |
| `batch_leaf` | 6.1b | the payment in the call does not lead to the root of its section, or the events say something else than it |
| `adapter_role` | 6.5a | a leg ran through adapter C, and it is a payment, or the anchor's record is one that adapter A takes |
| `public_values_mismatch_between_stacks` | 12 | a pair of proof files with different public values |
| `stack_missing` | 6.3 | a proof of one stack is missing |
| `program_id` | 6.3, 12 | a pair of proof files for programs that belong to no release |
| `trailing_bytes` | 6.3 | bytes after the proof |
| `proof_length` | 6.3 | the proof is too short |
| `selector` | 6.3 | another verifier version |
| `exit_code` | 6.3 | stack A: the program did not end well |
| `vk_root` | 6.3 | stack A: another recursion key |
| `groth16_a` | 6.3 | stack A does not verify |
| `groth16_b` | 6.3 | stack B does not verify |
| `step_chain_gap` | 6.4 | a step does not start where its path stands, a backfill path starts at no header of the updates, or no path leads to a named height |
| `step_statement` | 6.4 | a step with a wrong value, length, partition or program, or a step in a hop that is not direct |
| `step_not_needed` | 6.4 | a path, the end of the updates, a segment, a hop or a records file that nothing needs, also for a leg without steps, or a path that ends at another height than its `to` |
| `step_record` | 6.4, 9.4 | the light client holds another header than the wrapped step states, or none |
| `step_hop` | 6.4, 9.5 | the proofs of a hop end at another header than the wrapped step states |
| `step_cut` | 6.4 | a segment that does not hold 100 steps, or 100 or more steps outside the segments |
| `segment_hash` | 6.4, 9.7 | a segment file under the name of another |
| `segment_format` | 6.4 | a segment file that is not canonical, or is of another light client |
| `header_anchored` | 9.2 | the light client has no header at this height |
| `header_fork` | 9.2 | the steps and the light client give different headers |
| `header_hash` | 6.4 | the statement names another header hash |
| `time_rule` | 6.4 | the leg's window ends more than 7 days after the header |
| `state_before_block` | 9.2 | the state is of a block before the deciding one, or of another with its number |
| `block_time_invalid` | 7.4 | on Adiri also: the leg can still run in the next epoch of the chain. Elsewhere: the deciding block is older than the block before it |
| `state_events` | 9.2 | an element of `later` is wrong or not needed |
| `proof_event_missing` | 9.2 | an anchor holds a record, and its first event is not shown |
| `finality_invalid` | 9.1 | the finality evidence was judged and does not hold, its level is neither 2 nor 3, or it is for a block that the answer does not rest on |
| `block_authentication` | 1.1 | the caller names a needed block for another chain |
| `authority_form` | 9.6, B.1 | wrong numbers or order of accounts and roots, not four aunts, a subtree higher than 62, or a second such addition |
| `authority_header` | 9.6, B.2 | the core does not reach the header, or the header has another state root |
| `authority_root` | 9.6, B.2 | another state root is not an entry that only the system writes, in the ledger or the anchors of its partition |
| `authority_state` | 9.6, B.1 | an account does not decode, has another type, is not under its root, or the account of the payment is not there |
| `authority_chain` | 9.6, B.1 | a chain does not fold, is not closed by its index, or an entry of it is none that this chain can have |
| `authority_block` | 9.6, B.2 | no signature on the account of the payment is shown for the block in which it ran |
| `authority_transaction` | 9.6, B.2 | the main chain of the account has another transaction at the place that the statement names |
| `authority_start` | 9.6, B.2 | the payment of credits that began the transaction is not shown before the votes |
| `authority_missing` | 9.6, B.2 | no authority voted |
| `authority_twice` | 9.6, B.2 | one authority accepted twice |
| `authority_page` | 9.6, B.2 | a vote comes from an account that is no page of the book, or by way of more than 20 pages |
| `authority_history` | 9.6, B.3 | the main chain of a page does not lead to its state |
| `authority_cause` | 9.6, B.2 | what a vote names as its cause is no vote of that page for this transaction |
| `authority_version` | 9.6, B.2 | a key signed for a version that the page did not have then |
| `authority_key` | 9.6, B.2 | a voter was not on the page then |
| `authority_not_needed` | 9.6, B.2 | an account or a root that nothing uses |

## Unverifiable: something is not shown

| Name | Section | When |
|---|---|---|
| `too_large` | 2.1 | the file or a list of nodes is larger than this verifier takes, or the file has more steps or `records` files than it takes |
| `state` | 9.2 | a leg that did not run without a state proof, or a node is missing |
| `segment_missing` | 6.4, 9.7 | nobody gave the file of a segment |
| `control_receipt_missing` | 9.3 | nobody gave the receipt of a CONTROL |
| `epoch_edges_missing` | 7.4 | the ends of the epoch of the deciding block on Adiri are not shown |
| `step_record_missing` | 6.4, 9.4 | nothing shows that the light client holds the header of a wrapped step |
| `step_hop_missing` | 6.4, 9.5 | no proofs lead to the header of a wrapped step |
| `effects_format` | 7.5 | the leg ran under a release that names an effect asserter, whose format this version cannot read |
| `block_authentication` | 1.1 | nothing shows that a block that the answer rests on is on the chain |
| `finality_level` | 8 | below the level the caller asked for |
| `authority` | 8 | the caller asked who approved, and the file does not show it |
| `finality_not_judged` | 9.1 | the only thing that speaks for a needed block is a finality proof that this verifier cannot judge |
| `not_proven` | 8 | the caller asked for a proven intent, and nothing proves that Accumulate executed it |
| `slot_nodes_missing` | 9.8 | a part of the proof of a storage slot is missing. This does not lower the verdict: nothing is then said of that slot |
| `authority_chains_unknown` | 9.6, B.1 | an account has other chains than those known here, or an empty one. This and the names below do not lower the verdict: they only leave the approvers out |
| `authority_state_unproven` | 9.6, B.4 | nobody examined what the state of this Accumulate network can hold |
| `authority_bytes_missing` | 9.6, B.2 | a page, or the bytes of a signature or an index entry that is needed, is not in the file |
| `authority_history_missing` | 9.6, B.3 | the history of a page is not all there, or has something whose effect is not known here |
| `authority_none_accepted` | 9.6, B.2 | authorities voted and none accepted, as can be when all of them are disabled |
| `authority_order` | 9.6, B.2 | a page changed in the block of a vote, and which came first is open |
| `authority_key_replaced` | 9.6, B.2 | an updateKey stands between two votes that count together, or may stand there |
| `authority_key_twice` | 9.6, B.3 | a page has one key in two entries |
| `authority_threshold` | 9.6, B.2 | the votes that are shown do not decide at the one that Accumulate decided at |
| `authority_cause_elsewhere` | 9.6, B.2 | the whole signature chain of a page is shown, and the cause of a vote is not on it |
| `authority_vote_unsigned` | 9.6, B.2 | a signature does not cover the vote that it was counted for |
| `authority_vote_unjudged` | 9.6, B.2 | a signature that this verifier cannot judge |
