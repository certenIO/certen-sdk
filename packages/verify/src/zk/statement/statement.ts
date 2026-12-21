/** P_intent version 4: 19 words (ZKEV1 6.1). */
import { ascii, sha256, word, MAX64, ZERO, type Hex } from '../bytes.js';
import { need } from '../refusal.js';
import type { Row } from '../release.js';

export const INTENT_BYTES = 608;
const V4 = sha256(ascii('ZKLC/P_intent/v4'));
const OLDER = [1, 2, 3].map((v) => sha256(ascii(`ZKLC/P_intent/v${v}`)));
/** The bits of word 12 that this version knows, and those without which the adapter takes no leg. */
const KNOWN_FLAGS = 29n;
const KERNEL_FLAGS = 12n;

/** Null: a wrapped call does not show this word. */
export type Statement = readonly (Hex | null)[];
export interface Expected { row: Row; principal: string; accountId: Hex; txHash: Hex; entryHash: Hex; /** the rules that only the adapter has bind only a leg that ran */ ran: boolean }

/** The words of a wrapped call, from the two events of the anchor and what the anchor's code fixes. Words 4 and 14 are in no event. */
export const statementOfEvents = (row: Row, txHash: Hex, account: Hex, proven: readonly Hex[], ledger: readonly Hex[]): Statement =>
  [V4, word(4), row.chainIdHash, proven[1]!, null, word(BigInt(row.chainId)), word(row.anchor), account, txHash, proven[0]!, proven[2]!, proven[4]!, proven[3]!, ZERO, null,
    ledger[1]!, ledger[0]!, ledger[3]!, ledger[2]!];

/** Whether the two events say the same as the words of a direct call. Word 8 is judged with the statement. */
export const eventsAgree = (pv: Statement, account: Hex, proven: readonly Hex[], ledger: readonly Hex[]): boolean =>
  ([[3, proven[1]], [7, account], [9, proven[0]], [10, proven[2]], [11, proven[4]], [12, proven[3]], [15, ledger[1]], [16, ledger[0]], [17, ledger[3]], [18, ledger[2]]] as const)
    .every(([i, v]) => pv[i] === v);

export function checkStatement(pv: Statement, x: Expected): void {
  const n = (i: number): bigint => BigInt(pv[i]!);
  need(!OLDER.includes(pv[0]!), 'statement_version');
  need(pv[0] === V4, 'statement_id');
  need(n(1) === 4n, 'guest_version', String(n(1)));
  need(pv[2] === x.row.chainIdHash, 'chain_id_hash');
  need(n(3) >= (x.ran ? BigInt(x.row.minHeaderHeight) : 1n) && n(3) <= MAX64, 'header_height', String(n(3)));
  need(n(5) === BigInt(x.row.chainId), 'statement_chain', String(n(5)));
  need(pv[6] === word(x.row.anchor), 'statement_anchor');
  need(pv[7] === sha256(ascii(x.principal)), 'statement_account', 'word 7');
  need(pv[8] === x.txHash, 'statement_tx');
  need(pv[9] === x.entryHash, 'leaf_mismatch', 'the entry hash');
  need(n(10) <= MAX64, 'statement_range', 'word 10');
  need(x.row.allowedExecutorVersions.some((v) => BigInt(v) === n(11)), 'executor_version', String(n(11)));
  need((n(12) & ~KNOWN_FLAGS) === 0n, 'flags_unknown', String(n(12)));
  const must = BigInt(x.row.requiredFlags) | (x.ran ? KERNEL_FLAGS : 0n);
  need((n(12) & must) === must, 'flags_required', String(n(12)));
  need(n(13) === 0n, 'statement_range', 'word 13');
  need(pv[14] === null || pv[14] === x.accountId, 'statement_account', 'word 14');
  need(n(16) <= MAX64 && n(18) <= MAX64, 'header_height', 'the ledger headers');
}
