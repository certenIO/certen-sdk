/** Who approved a leg (ZKEV1 9.6). The file shows accounts of Accumulate with all their chains, under a state root that a proven header has. */
import { concat, sha256, unhex, type Hex } from '../bytes.js';
import type { AdditionOf } from '../format.js';
import { need } from '../refusal.js';
import type { Row } from '../release.js';
import type { Session } from '../session.js';
import { followDirect, type Head, type Prove } from '../statement/steps.js';
import { decodeTxn } from '../../s3/model.js';
import { ledgerIndex, openAccount, shown, Unshown, type Account } from './account.js';
import { Pages, type Decided } from './page.js';
import { count, isMessage, isVote, same, text, texts, type WireNode } from './wire.js';

export type { Decided, Signer } from './page.js';
export interface Approvers { authorities: ({ authority: string } & Decided)[] }

/** What the check takes from the core. */
export interface Proven {
  row: Row;
  source: string;
  txHash: Hex;
  transaction: Uint8Array;
  /** words 3 and 10 of the statement */
  height: bigint;
  entry: bigint;
  /** every header that the paths of the core reach */
  heads: ReadonlyMap<bigint, Head>;
  /** word 4, when the payment was proven in a batch: the hash of the header at `height`, which no path of the core has to reach */
  bound?: Hex;
}

/** Networks that never ran an executor whose data entries can look like an account (9.6, "An account value"). */
const NETWORKS = ['DevNet'];
const leafHash = (value: Hex): Hex => sha256(concat(Uint8Array.of(0, 10, 32), unhex(value)));
const node = (l: Hex, r: Hex): Hex => sha256(concat(Uint8Array.of(1), unhex(l), unhex(r)));
const partitionUrl = (p: string): string => (p === 'directory' ? 'acc://dn.acme' : `acc://bvn-${p}.acme`);

function checkForm(files: readonly AdditionOf<'authority'>[]): AdditionOf<'authority'> {
  need(files.length === 1, 'authority_form', 'more than one');
  const f = files[0]!;
  need(f.header.aunts.length === 4, 'authority_form', 'aunts');
  f.accounts.forEach((a, i) => {
    need(a.root <= f.roots.length && (i === 0 || a.root >= f.accounts[i - 1]!.root), 'authority_form', `the root of account ${i}`);
    for (const c of a.chains) need(c.nodes.every((n) => !('height' in n) || n.height <= 62), 'authority_form', `a height in ${c.name} of account ${i}`);
  });
  f.roots.forEach((r, k) => need(r.account < f.accounts.length && f.accounts[r.account]!.root <= k, 'authority_form', `the account of root ${k + 1}`));
  return f;
}

/** Step 2: that the header at this height is proven, and has this state root. */
function checkHeader({ header: h }: AdditionOf<'authority'>, p: Proven, prove: Prove): void {
  const height = BigInt(h.height);
  // of the header that the statement of a batch names only the hash is known, and not who signs the next one: it can be named here, and no step begins at it
  const hash = h.steps.length > 0 ? followDirect(h.steps, p.heads, height, p.row, prove).hash : p.heads.get(height)?.hash ?? (height === p.height ? p.bound : undefined);
  need(hash !== undefined, 'authority_header', `the core does not reach header ${height}`);
  const [a, b, c, d] = h.aunts as [Hex, Hex, Hex, Hex];
  need(node(d, node(node(b, node(leafHash(h.appHash), a)), c)) === hash, 'authority_header', `header ${height} has another state root`);
}

/** Steps 3 and 4: the accounts, each under its root, and each root in its account. */
function openAll(f: AdditionOf<'authority'>, p: Proven): Account[] {
  const dot = p.row.partition.lastIndexOf('.');
  shown(NETWORKS.includes(p.row.partition.slice(0, dot)), 'authority_state_unproven', `nobody looked at what the state of ${p.row.partition} can hold`);
  const accounts: Account[] = [];
  const partitions = [p.row.partition.slice(dot + 1).toLowerCase()];
  for (let k = 0; k <= f.roots.length; k++) {
    if (k > 0) partitions.push(partitionOf(f.roots[k - 1]!, accounts, partitions));
    const root = k === 0 ? f.header.appHash : f.roots[k - 1]!.hash;
    for (const a of f.accounts.filter((x) => x.root === k)) {
      const before = accounts.at(-1);
      accounts.push(openAccount(a, root, before?.root === k ? before.key : null));
    }
  }
  return accounts;
}
/** The partition whose state root this is: an entry that only the system writes, in the ledger or the anchors of a partition. */
function partitionOf(r: AdditionOf<'authority'>['roots'][number], accounts: readonly Account[], partitions: readonly string[]): string {
  const a = accounts[r.account]!;
  const here = partitions[a.root]!;
  const where = `${r.hash} in ${r.chain} of ${a.url}`;
  const c = a.chains.get(r.chain);
  need(c !== undefined && [...c.entries.values()].some((e) => e.hash === r.hash), 'authority_root', where);
  if (a.state.cls === 'SystemLedger') {
    need(a.key === `${partitionUrl(here)}/ledger` && r.chain === 'bpt', 'authority_root', where);
    need(a.chains.get('bpt-index')!.index.at(-1)!.block <= ledgerIndex(a), 'authority_root', `${a.url} is older than its chain`);
    return here;
  }
  const x = /^anchor\(([a-z0-9]+)\)-bpt$/.exec(r.chain)?.[1];
  need(a.state.cls === 'AnchorLedger' && a.key === `${partitionUrl(here)}/anchors` && x !== undefined && (here === 'directory' || x === 'directory'), 'authority_root', where);
  return x;
}

/** Step 5: the votes that let the transaction run, all of them. */
function votesOf(a: Account | undefined, p: Proven, id: string): WireNode[] {
  need(a?.state.cls === 'DataAccount', 'authority_state', `the account ${p.source} is not in the file`);
  const N = p.height - 1n;
  const last = a.chains.get('signature-index')!.index.find((x) => x.block === N);
  need(last !== undefined, 'authority_block', `no signature of ${a.url} is shown for block ${N}`);
  need(a.chains.get('main')!.entries.get(p.entry)?.hash === p.txHash, 'authority_transaction', `entry ${p.entry} of ${a.url}`);
  const chain = a.chains.get('signature')!.entries;
  const start = [...chain].find(([at, { signed: s }]) => at <= last.source && s?.cls === 'CreditPayment' && s.fields.get('initiator') === true && text(s, 'txID').toLowerCase() === id)?.[0];
  need(start !== undefined, 'authority_start', `the payment that began ${p.txHash}`);
  const votes: WireNode[] = [];
  let voted = false;
  for (let at = start; at <= last.source; at++) {
    const s = chain.get(at)?.signed;
    shown(s !== undefined, 'authority_bytes_missing', `entry ${at} of the signature chain of ${a.url}`);
    need(isMessage(s) || isVote(s), 'authority_chain', `entry ${at} of the signature chain of ${a.url}: a ${s.cls}`);
    if (!isVote(s) || text(s, 'txID').toLowerCase() !== id || texts(s, 'delegator').length > 0) continue;
    voted = true;
    if (count(s, 'vote') === 0n) votes.push(s);
  }
  need(voted, 'authority_missing', 'no authority voted');
  // an account whose authorities are all disabled runs a transaction after a vote of any kind
  shown(votes.length > 0, 'authority_none_accepted', 'authorities voted, and none accepted');
  votes.sort((x, y) => (text(x, 'authority').toLowerCase() < text(y, 'authority').toLowerCase() ? -1 : 1));
  votes.forEach((v, i) => need(i === 0 || !same(text(v, 'authority'), text(votes[i - 1]!, 'authority')), 'authority_twice', text(v, 'authority')));
  return votes;
}

/** The whole of step 1 to 8. Throws a Refusal, or Unshown. */
export function readAuthority(files: readonly AdditionOf<'authority'>[], p: Proven, prove: Prove): Approvers {
  const f = checkForm(files);
  checkHeader(f, p, prove);
  const accounts = openAll(f, p);
  const byUrl = new Map<string, Account>();
  for (const a of accounts) {
    if (a.state.cls === 'SystemLedger' || a.state.cls === 'AnchorLedger') continue;
    need(!byUrl.has(a.key), 'authority_form', `${a.url} under two roots`);
    byUrl.set(a.key, a);
  }
  const principal = byUrl.get(p.source.toLowerCase());
  const id = `acc://${p.txHash.slice(2)}@${p.source.slice('acc://'.length)}`.toLowerCase();
  const votes = votesOf(principal, p, id);
  const pages = new Pages(byUrl, { hash: p.txHash, id, transaction: decodeTxn(p.transaction), network: p.row.partition.slice(0, p.row.partition.lastIndexOf('.')) });
  const authorities = votes.map((v) => ({ authority: text(v, 'authority'), ...pages.judge(text(v, 'authority'), text(v, 'origin'), text(v, 'cause'), []) }));
  const used = new Set<Account>([principal!, ...pages.used]);
  for (const a of used) if (a.root > 0) used.add(accounts[f.roots[a.root - 1]!.account]!); // a set takes in what is added on the way
  accounts.forEach((a) => need(used.has(a), 'authority_not_needed', a.url));
  f.roots.forEach((r, k) => need([...used].some((a) => a.root === k + 1), 'authority_not_needed', `root ${r.hash}`));
  return { authorities };
}

/** The check as a part of section 8: a refusal refuses the file, and what is not shown only leaves the approvers out. proven null: the headers of the core are not all there. */
export function checkAuthority(files: readonly AdditionOf<'authority'>[], proven: Proven | null, S: Session, prove: Prove): Approvers | null {
  if (files.length === 0) {
    S.notShown.add('authority_not_given');
    return null;
  }
  try {
    if (proven !== null) {
      const a = readAuthority(files, proven, prove);
      S.ok('authority', `${a.authorities.length} authorities`);
      S.trust.add('accumulate_votes');
      S.notShown.add('rejections');
      return a;
    }
  } catch (e) {
    if (!(e instanceof Unshown)) throw e;
    S.checks.push({ id: 'authority', verdict: 'unverifiable', reason: e.reason, detail: e.detail });
  }
  S.notShown.add('authority_unverifiable');
  return null;
}
