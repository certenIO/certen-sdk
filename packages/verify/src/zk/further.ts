/**
 * Who has to approve one payment besides the authorities of its account: field 7 of its Accumulate header (ZKEV1 8). Accumulate holds the payment until each of
 * them has approved. The names are read from the signed bytes. They change no verdict.
 */
import type { Approvers } from './authority/index.js';

const MOST = 16;
const LONGEST = 1024;

export interface FurtherApprover {
  /** As the payment names it. */
  approver: string;
  /** `shown`: the evidence shows its accepting vote, and the page that gave it. `not_shown`: it does not, which is no word against the payment. */
  approved: 'shown' | 'not_shown';
  page: string | null;
  version: number | null;
}
/** `unreadable`: the payment names some, and this verifier cannot say whom. Never take that for a payment without further approvers. */
export type FurtherApprovers = { state: 'none' } | { state: 'named'; approvers: FurtherApprover[] } | { state: 'unreadable'; why: string };

/** The names, by the rule of the light client (STATEMENTS 20.4), and as text. Each name once. `shown` is who approved, or null when that is not shown or does not count. */
export function furtherApprovers(names: readonly Uint8Array[], shown: Approvers | null): FurtherApprovers {
  const not = (why: string): FurtherApprovers => ({ state: 'unreadable', why });
  if (names.length === 0) return { state: 'none' };
  if (names.length > MOST) return not(`${names.length} names, more than ${MOST}`);
  const said = new Map<string, FurtherApprover>();
  for (const [i, b] of names.entries()) {
    if (b.length > LONGEST) return not(`name ${i + 1} has ${b.length} bytes, more than ${LONGEST}`);
    let approver: string;
    try { approver = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b); } catch { return not(`name ${i + 1} is not text in UTF-8`); }
    if (!/^acc:\/\//i.test(approver)) return not(`name ${i + 1} is no address of Accumulate (acc://)`);
    const key = lower(approver);
    const by = shown?.authorities.find((a) => lower(a.authority) === key);
    if (!said.has(key)) said.set(key, { approver, approved: by ? 'shown' : 'not_shown', page: by?.page ?? null, version: by?.version ?? null });
  }
  return { state: 'named', approvers: [...said.values()] };
}
/** ASCII only: other letters are other names. */
const lower = (x: string): string => x.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The same names, when what the evidence shows of them does not count (any more). */
export const furtherNotShown = (f: FurtherApprovers | null): FurtherApprovers | null =>
  (f?.state === 'named' ? { state: 'named', approvers: f.approvers.map((a) => ({ ...a, approved: 'not_shown' as const, page: null, version: null })) } : f);

const SAYS = ', named by the payment itself: ';
const NOT = 'NOT SHOWN that it approved.';
/** A name that could be taken for a part of the sentence stands in quotes. */
const quoted = (x: string): string => (/^acc:\/\/[\w.~/@:%-]+$/i.test(x) ? x : JSON.stringify(x));
/** One line for each. `proven`: the answer is verified, and shows that Accumulate executed the payment. */
export function furtherLines(f: FurtherApprovers | null, proven: boolean): string[] {
  if (f?.state === 'unreadable') return [`The payment names further approvers, and the list cannot be read: ${f.why}. Do not take it for a payment without them.`];
  if (f?.state !== 'named') return [];
  return f.approvers.map((a) => `Further approver ${quoted(a.approver)}${SAYS}${a.approved === 'shown' ? `approved, by page ${a.page}, version ${a.version}.`
    : `${NOT}${proven ? " By Accumulate's rules the payment runs only once it has; by which page and key is not in what this file shows." : ''}`}`);
}
/** The line of one of them, when the answer turned out to be no more than partly established. */
export const furtherLineOpen = (line: string): string => (line.startsWith('Further approver ') && line.includes(SAYS) ? line.slice(0, line.lastIndexOf(SAYS)) + SAYS + NOT : line);
