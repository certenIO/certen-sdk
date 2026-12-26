import type { AccountEntry, AccountRead } from '@certen.io/proof-verify';
import { hexToBytes } from './bytes.js';
import { DEFAULT_ACCUMULATE_RPC } from './defaults.js';
import { CertenError } from './errors.js';
import { accumulateNode, KERNEL_ACCOUNT_UNREADABLE } from './kernel/node.js';

/** Where CERTEN writes what became of each leg, and corrects it when another outcome holds later. You name both: the gateway's word for them counts for nothing. */
export interface ResultsAccountOptions {
  /** The data account of the entries, `acc://...`. Without it nothing says whether an outcome was corrected later, and the answer says so. */
  resultsAccount?: string;
  /** The Accumulate node that is asked for it. Default: DEFAULT_ACCUMULATE_RPC. */
  accumulateRpc?: string;
  /** For tests and proxies: how that node is asked. */
  accumulateFetch?: typeof fetch;
}

/** A node that is further behind than this may not have the newest entries. */
const BEHIND_MS = 10 * 60_000;
/** An account with more entries is not read: that is said at once, and what is asked of it is not known. */
export const RESULTS_ACCOUNT_LIMIT = 20_000;
const lower = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');

/** The key books that signed a transaction, as the node lists its signatures: those of the pages whose keys signed, and those that voted themselves. null: it lists none. */
function booksOf(value: any): string[] | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out = new Set<string>();
  for (const set of (value?.signatures?.records ?? []) as any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const m of (set?.signatures?.records ?? []) as any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
      const s = m?.message?.type === 'signature' ? m.message.signature : undefined;
      if (!s || String(s.vote ?? 'accept').toLowerCase() !== 'accept') continue;
      if (s.type === 'authority') { if (s.authority && !s.delegator?.length) out.add(lower(s.authority)); } else if (/\/\d+$/.test(String(s.signer))) out.add(lower(s.signer).replace(/\/\d+$/, ''));
    }
  }
  return out.size > 0 ? [...out] : null;
}

function entryOf(r: any, index: number, account: string): AccountEntry { // eslint-disable-line @typescript-eslint/no-explicit-any
  const fail = (what: string): never => { throw new CertenError(`certen: entry ${index} of ${account} ${what}`, 0, KERNEL_ACCOUNT_UNREADABLE); };
  const tx = String(r?.entry ?? '').toLowerCase();
  const t = r?.value?.message?.transaction;
  if (Number(r?.index ?? 0) !== index) return fail('has another place in the answer');
  if (!/^[0-9a-f]{64}$/.test(tx) || typeof t?.body?.type !== 'string' || !String(r.value.id).toLowerCase().startsWith(`acc://${tx}@`)) return fail('cannot be read');
  if (t.body.type !== 'writeData') return { tx, data: [], books: null };
  const data = t.body.entry?.data;
  if (!Array.isArray(data) || !data.every((x) => typeof x === 'string' && /^([0-9a-f]{2})*$/i.test(x))) return fail('has data that cannot be read');
  return { tx, data: data.map((x: string) => hexToBytes(x)), books: booksOf(r.value) };
}

/** All of the results account, from its first entry to its last. What goes wrong is an answer too, `unreadable`: then it is not known whether an outcome was corrected. */
export async function readResultsAccount(o: ResultsAccountOptions & { resultsAccount: string; timeoutMs?: number }): Promise<AccountRead> {
  const account = lower(o.resultsAccount);
  if (!/^acc:\/\/[^/\s]+\/\S+$/.test(account)) throw new CertenError('certen: the results account is a data account, acc://<identity>/<name>', 0, 'INVALID_ARGUMENT');
  const node = accumulateNode(o.accumulateRpc ?? DEFAULT_ACCUMULATE_RPC, { ...(o.accumulateFetch ? { fetch: o.accumulateFetch } : {}), ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) });
  try {
    const a = await node.account(account);
    if (a === null) return { unreadable: `${account} is not there, says ${node.host}.` };
    if (a.type !== 'dataAccount') return { unreadable: `${account} is no data account.` };
    const books = (a.authorities ?? []).filter((x) => !x.disabled).map((x) => lower(x.url));
    if (books.length !== 1 || (a.authorities ?? []).length !== 1) return { unreadable: `${account} is not held by exactly one key book of its own, so nothing says whose entries count.` };
    const { records, asOf } = await node.mainChain(account, RESULTS_ACCOUNT_LIMIT);
    if (asOf === null || Date.now() - asOf > BEHIND_MS) return { unreadable: `${node.host} ${asOf === null ? 'does not say how far it is' : `is behind: its last block is of ${new Date(asOf).toISOString()}`}.` };
    return { account, book: books[0]!, entries: records.map((r, i) => entryOf(r, i, account)) };
  } catch (err) {
    if (err instanceof CertenError && err.code === KERNEL_ACCOUNT_UNREADABLE) return { unreadable: `${err.message.replace(/^certen: /, '').replace(/\.$/, '')}.` };
    throw err;
  }
}
