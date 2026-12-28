/**
 * What stands already in one of the principal's own data accounts (`certen-subjects`, `certen-grants`), and what waits there for more signatures. Read from an Accumulate node and never from
 * the gateway. A second entry with a version that is there makes a fork, and a fork is refused by every reader for good: so `replaceAgent` looks here before it writes.
 */
import { hexToBytes } from './bytes.js';
import { CertenError } from './errors.js';
import { KERNEL_ACCOUNT_UNREADABLE, type AccumulateNode } from './kernel/node.js';
import { entryHash, type PrincipalEntryKind } from './principal-entries.js';

export interface StandingEntry {
  document: Record<string, unknown>;
  hash: string;
  /** The Accumulate transaction, 64 hex. */
  tx: string;
  /** Signed by the principal's book, and not yet by enough of it. */
  waits: boolean;
}

/** A node that is further behind than this may not have the newest entries. */
const BEHIND_MS = 10 * 60_000;
/** An account with more entries is not read, and then nothing is written either. */
const MOST = 20_000;

const documentOf = (body: any): Record<string, unknown> | null => { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (body?.type !== 'writeData') return null;
  const first = body.entry?.data?.[0];
  try {
    const d = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(String(first)))) as unknown;
    return d !== null && typeof d === 'object' && !Array.isArray(d) ? d as Record<string, unknown> : null;
  } catch { return null; } // something else than a document: no reader takes it for one
};

/** Every document in the account, in the order in which it was written, and after them those that wait. An account that is not there has none. `nothing`: what a refusal says of the call it ends. */
export async function standingEntries(node: AccumulateNode, account: string, book: string, kind: PrincipalEntryKind, nothing = 'Nothing was signed or sent.'): Promise<StandingEntry[]> {
  const fail = (what: string): never => { throw new CertenError(`${account} cannot be judged by the Accumulate node ${node.host}: ${what}. ${nothing}`, 0, KERNEL_ACCOUNT_UNREADABLE); };
  const a = await node.account(account);
  if (a === null) return [];
  if (a.type !== 'dataAccount') return fail('it is no data account');
  const entry = (document: Record<string, unknown> | null, tx: string, waits: boolean): StandingEntry[] => {
    if (document === null) return [];
    try { return [{ document, hash: entryHash(kind, document), tx, waits }]; } catch { return []; }
  };
  // Those that wait first: one that gets its last signature meanwhile is then found among the written ones. Anybody can put an entry there, so only one that a page of the principal's book signed counts.
  const waiting = (await node.pending(account)).filter((t) => t.principal === account && [...t.signed.keys()].some((page) => page.startsWith(`${book}/`)));
  const { records, asOf } = await node.mainChain(account, MOST);
  if (asOf === null || Date.now() - asOf > BEHIND_MS) return fail(asOf === null ? 'it does not say how far it is' : `it is behind, its last block is of ${new Date(asOf).toISOString()}`);
  const written = records.flatMap((r) => {
    const x = r as { entry?: unknown; value?: { message?: { transaction?: { body?: { type?: unknown } } } } } | null;
    const tx = String(x?.entry ?? '').toLowerCase(), body = x?.value?.message?.transaction?.body;
    if (!/^[0-9a-f]{64}$/.test(tx) || typeof body?.type !== 'string') return fail('it gives an entry that cannot be read');
    return entry(documentOf(body), tx, false);
  });
  return [...written, ...waiting.filter((t) => !written.some((w) => w.tx === t.hash)).flatMap((t) => entry(documentOf(t.body), t.hash, true))];
}
