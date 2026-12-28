/** P_intent (ZKEV1 6.1): version 4 with 19 words, and version 5 with 17 (6.1a). */
import { ascii, sha256, word, MAX64, ZERO, type Hex } from '../bytes.js';
import { abiChains } from '../kernel/abi.js';
import { need } from '../refusal.js';
import { isV5, type Row, type RowV5 } from '../release.js';
import type { Session } from '../session.js';

export const INTENT_BYTES = 608;
export const INTENT_BYTES_V5 = 544;
const ID = [1, 2, 3, 4, 5].map((v) => sha256(ascii(`ZKLC/P_intent/v${v}`))) as [Hex, Hex, Hex, Hex, Hex];
/** The adapter takes no leg without these: the account has authorities of its own, and its URL is one that a kernel can have. */
const KERNEL_FLAGS = 12n;
/** Only a batch has it: the transaction names more authorities than the account has, and all of them accepted. */
const EXTRA_AUTHORITIES = 64n;
const RESULTS = 1n;
/** Version 5: the ledger of Accumulate held something that the program did not read. */
const UNKNOWN_FIELDS = 32n;
/** What a version is, besides the rules that both have: its number, the bits of word 12 that it knows, and where the ledger headers stand (height, hash). */
const FORM = {
  4: { version: 4n, id: ID[3], known: 29n, ledger: [[16, 15], [18, 17]] },
  5: { version: 5n, id: ID[4], known: 45n, ledger: [[16, 15]] },
} as const;
const formOf = (row: Row): (typeof FORM)[4 | 5] => FORM[isV5(row) ? 5 : 4];
export const versionOf = (row: Row): string => `P_intent version ${formOf(row).version}`;

/** Null: a wrapped call does not show this word. */
export type Statement = readonly (Hex | null)[];
export interface Expected { row: Row; principal: string; accountId: Hex; txHash: Hex; entryHash: Hex; /** the rules that only the adapter has bind only a leg that ran */ ran: boolean; /** version 5: the list that came with a direct call */ chains: readonly bigint[] | null; /** 6.1b */ batch?: boolean }

/** The words of a wrapped call, from the two events of the anchor and what the anchor's code fixes. Words 4 and 14 are in no event, and in version 5 word 5 neither. */
export const statementOfEvents = (row: Row, txHash: Hex, account: Hex, proven: readonly Hex[], ledger: readonly Hex[]): Statement => {
  const { version, id } = formOf(row);
  return [id, word(version), row.chainIdHash, proven[1]!, null, isV5(row) ? null : word(BigInt(row.chainId)), word(row.anchor), account, txHash, proven[0]!, proven[2]!, proven[4]!, proven[3]!, ZERO, null,
    ledger[1]!, ledger[0]!, ...(isV5(row) ? [] : [ledger[3]!, ledger[2]!])];
};

/** The heights that the statement names, each with its hash. The first is that of the header under which it was proven. */
export const headersOf = (row: Row, pv: Statement): (readonly [bigint, Hex | null])[] => [[3, 4] as const, ...formOf(row).ledger].map(([height, hash]) => [BigInt(pv[height]!), pv[hash]!] as const);

/** Whether the two events say the same as the words of a direct call. Word 8 is judged with the statement; in version 5 words 11 and 12 with the record. */
export const eventsAgree = (pv: Statement, account: Hex, proven: readonly Hex[], ledger: readonly Hex[], v5 = false): boolean =>
  ([[3, proven[1]], [7, account], [9, proven[0]], [10, proven[2]], [15, ledger[1]], [16, ledger[0]], ...(v5 ? [] : [[11, proven[4]], [12, proven[3]], [17, ledger[3]], [18, ledger[2]]] as const)] as const)
    .every(([i, v]) => pv[i] === v);

/** What the anchor held of flags and rules after a proof. In version 5 that is more than the proof says, when there was one before it. */
export interface Record { flags: bigint; rules: bigint }
export const recordOf = (proven: readonly Hex[]): Record => ({ flags: BigInt(proven[3]!), rules: BigInt(proven[4]!) });

/** 6.1a: whether the anchor of version 5 can have come from a proof that says `s` to a record that says `r`. A proof that read all of the ledger settles the rules. */
export function mergeAgrees(s: Record, r: Record): boolean {
  const has = (x: Record, bit: bigint): boolean => (x.flags & bit) !== 0n;
  if (!mayBecome(s, r)) return false;
  if (has(r, UNKNOWN_FIELDS)) return s.flags === r.flags; // else the proof changed nothing, and then there is no event
  return !has(s, UNKNOWN_FIELDS) || has(s, RESULTS); // a proof before this one had read the ledger whole, and this one brought the results
}
/** 9.2: whether a later proof can have made `now` of the record `was`. */
export function mayBecome(was: Record, now: Record): boolean {
  if (((was.flags ^ now.flags) & ~(RESULTS | UNKNOWN_FIELDS)) !== 0n || (was.flags & RESULTS & ~now.flags) !== 0n || (now.flags & UNKNOWN_FIELDS & ~was.flags) !== 0n) return false;
  return was.rules === now.rules || ((was.flags ^ now.flags) & UNKNOWN_FIELDS) !== 0n;
}

const pair = (x: { version: number; level: number }): bigint => BigInt(x.version) + 65536n * BigInt(x.level);
/** Version first, then level: a later version has every level of the one before. */
const place = (rules: bigint): bigint => (rules & 65535n) * 65536n + (rules >> 16n);
/** The anchor's `known`, and the results of the block. */
const isListed = (row: RowV5, rules: bigint): boolean => row.rules.some((x) => pair(x) === rules);
const saidRules = (rules: bigint): string => (rules === 0n ? 'none recorded' : `version ${rules & 65535n}, level ${rules >> 16n}`);

/** 6.5a: which records an adapter of version 5 takes. A leg that ran through it shows that it took this one: a record that both know well never changes again. */
export function checkAdapter(row: RowV5, r: Record, kind: number, ran: boolean, S: Session): void {
  const [listed, whole, results] = [isListed(row, r.rules), (r.flags & UNKNOWN_FIELDS) === 0n, (r.flags & RESULTS) !== 0n];
  const normal = listed && whole && results;
  if (!normal) S.trust.add('rules_not_examined');
  if (!ran) return;
  if (row.role === 'payments') {
    need(listed, 'executor_version', saidRules(r.rules));
    need(whole, 'unknown_fields', 'the ledger held fields that the program did not read');
    need(results, 'flags_required', String(r.flags));
  } else {
    need(kind === 2, 'adapter_role', 'the adapter for CONTROL takes no payment');
    need(!normal, 'adapter_role', 'the adapter for CONTROL takes no record that the other one takes');
  }
}

export function checkStatement(pv: Statement, x: Expected): void {
  const { row } = x;
  const { version, id, known } = formOf(row);
  const n = (i: number): bigint => BigInt(pv[i]!);
  need(!ID.slice(0, Number(version) - 1).includes(pv[0]!), 'statement_version');
  need(pv[0] === id, 'statement_id');
  need(n(1) === version, 'guest_version', String(n(1)));
  need(pv[2] === row.chainIdHash, 'chain_id_hash');
  need(n(3) >= (x.ran ? BigInt(row.minHeaderHeight) : 1n) && n(3) <= MAX64, 'header_height', String(n(3)));
  if (!isV5(row)) need(n(5) === BigInt(row.chainId), 'statement_chain', String(n(5)));
  else if (x.chains !== null) checkChains(x.chains, pv[5]!, BigInt(row.chainId));
  need(pv[6] === word(row.anchor), 'statement_anchor');
  need(pv[7] === sha256(ascii(x.principal)), 'statement_account', 'word 7');
  need(pv[8] === x.txHash, 'statement_tx');
  need(pv[9] === x.entryHash, 'leaf_mismatch', 'the entry hash');
  need(n(10) <= MAX64, 'statement_range', 'word 10');
  if (isV5(row)) need(n(11) < 1n << 32n && (n(11) === 0n || place(n(11)) >= place(pair(row.rules[0]!))), 'executor_version', saidRules(n(11)));
  else need(row.allowedExecutorVersions.some((v) => BigInt(v) === n(11)), 'executor_version', String(n(11)));
  need((n(12) & ~(x.batch === true ? known | EXTRA_AUTHORITIES : known)) === 0n, 'flags_unknown', String(n(12)));
  const must = (isV5(row) ? 0n : BigInt(row.requiredFlags)) | (x.ran ? KERNEL_FLAGS : 0n);
  need((n(12) & must) === must, 'flags_required', String(n(12)));
  need(n(13) === 0n, 'statement_range', 'word 13');
  need(pv[14] === null || pv[14] === x.accountId, 'statement_account', 'word 14');
  need(headersOf(row, pv).every(([height]) => height <= MAX64), 'header_height', 'the ledger headers');
}

/** 6.1a, word 5: 1 to 32 chains, strictly rising, this one among them, and the statement names exactly this list. */
export function checkChains(chains: readonly bigint[], named: Hex, chain: bigint): void {
  need(chains.length >= 1 && chains.length <= 32, 'statement_chain', `${chains.length} chains`);
  need(chains.every((x, i) => i === 0 || x > chains[i - 1]!), 'statement_chain', 'the chains do not rise');
  need(sha256(abiChains(chains)) === named, 'statement_chain', 'the statement names another list than the call');
  need(chains.includes(chain), 'statement_chain', `the proof is not for chain ${chain}`);
}
