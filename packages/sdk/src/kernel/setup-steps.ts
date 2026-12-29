/**
 * One step of a kernel account's set-up: opened through the gateway's governance route, rebuilt and matched to what was asked for, signed by as many
 * keys as its book needs, by a second book where Accumulate asks for one, and then looked for on Accumulate.
 */
import { governanceSent, type Left } from '../send-state.js';
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import { CertenSigningDataError, checkGovernanceSigning, SIGNING_DATA_MISMATCH, type ExpectedOperation } from '../signing-check.js';
import { kernelFail } from './wire.js';
import { KERNEL_SETUP_WAITING, keyHashOf, type KernelSigner } from './control.js';
import { extraOf, furthest, pageOf, votesOn, type AccumulateNode, type PendingTransaction } from './node.js';

/** `unsure`: the word of a delegate may count already, so perhaps not all of these keys are needed. */
export interface Party { page: string; signers: readonly KernelSigner[]; unsure?: boolean }
export interface Run {
  client: CertenClient;
  identity: string;
  pay: Party;
  poll: number;
  until: number;
  step: (text: string) => void;
  /** Says what waits on Accumulate already, so that a step that was made before is signed and not made again. Without it every step is made. */
  node?: AccumulateNode;
  /** Noted for every signature that was sent (send-state.ts). */
  left: Left;
}
/** What a set-up that stopped after a signature says. */
export const GOES_ON = 'The same call looks at what is on Accumulate first and goes on from there: make it again, and do not make its steps yourself.';
export interface Step {
  /** Sent to the gateway, and what the transaction it returns must be. */
  operations: Record<string, unknown>[];
  expected: ExpectedOperation[];
  /** The account the transaction is written to, exactly. */
  principal: string;
  by: Party;
  /** A second book that must sign the same transaction, or several. */
  also?: Party | readonly Party[];
  pageUrl?: string;
  /** Books that govern the account already, which the gateway may name again so that they stay. */
  kept?: string[];
}
export interface Signed { tx?: string; signedBy: 'principal' | 'provider' }

export const pause = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
const hashIn = (tx: unknown): string | undefined => /[0-9a-f]{64}/i.exec(String(tx ?? ''))?.[0]?.toLowerCase();

/** What the gateway answers while a transaction that was just sent is not to be seen yet, or its account is busy. Asking for the data to sign sends nothing. */
const notYet = (e: unknown): boolean => e instanceof CertenError && (e.status >= 500 || refused(e));
/** The same once a signature was given: only an answer that says it was not sent. After any other the next call looks at what waits on Accumulate first. */
const refused = (e: unknown): boolean => e instanceof CertenError && (e.status === 404 || e.code === 'ACCOUNT_BUSY' || e.code === 'ACCUMULATE_UNREADABLE');

const plain = (u: unknown): string => String(u ?? '').toLowerCase().replace(/\/+$/, '');
export const bookOf = (page: string): string => page.slice(0, page.lastIndexOf('/'));

/** What a transaction does, one line for each change; null when it does something else, or something more. */
function linesOf({ type, ...rest }: Record<string, unknown>): string[] | null {
  const only = (...names: string[]): boolean => Object.keys(rest).every((k) => names.includes(k));
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []);
  const books = list(rest.authorities).map(plain);
  const entry = (rest.entry ?? {}) as { type?: unknown; data?: unknown };
  if (type === 'createKeyBook') return only('url', 'publicKeyHash', 'authorities') && books.length === 0 ? [`book ${plain(rest.url)} ${plain(rest.publicKeyHash)}`] : null;
  if (type === 'createDataAccount') return only('url', 'authorities') ? [`account ${plain(rest.url)} ${books.join(' ')}`] : null;
  if (type === 'writeData') return only('entry') && entry.type === 'doubleHash' ? [`write ${list(entry.data).map(plain).join(' ')}`] : null;
  if (type === 'updateAccountAuth') return list(rest.operations).map((o) => `${String(o.type)} ${plain(o.authority)}`);
  if (type === 'updateKeyPage') return list(rest.operation).map((o) => `${String(o.type)} ${o.type === 'setThreshold' ? Number(o.threshold) : plain((o.entry as { keyHash?: unknown } | undefined)?.keyHash)}`);
  return null;
}
function lineFor(o: ExpectedOperation): string {
  switch (o.type) {
    case 'create_key_book': return `book ${plain(o.book_url)} ${plain(o.public_key_hash)}`;
    case 'create_data_account': return `account ${plain(o.account_url)} ${o.authorities.map(plain).join(' ')}`;
    case 'write_data': return `write ${o.entries.map(plain).join(' ')}`;
    case 'add_authority': return `addAuthority ${plain(o.authority_url)}`;
    case 'remove_authority': return `removeAuthority ${plain(o.authority_url)}`;
    case 'add_key': return `add ${plain(o.public_key_hash)}`;
    case 'remove_key': return `remove ${plain(o.public_key_hash)}`;
    case 'set_threshold': return `setThreshold ${Number(o.threshold)}`;
    default: return `? ${o.type}`;
  }
}

/** Of what waits on an account, the transaction that does exactly this step. The authorities that the gateway may name again, so that they stay, may come before it. */
export async function waitingAs(node: AccumulateNode, all: readonly PendingTransaction[], s: Pick<Step, 'principal' | 'expected' | 'kept'>): Promise<PendingTransaction | undefined> {
  const want = s.expected.map(lineFor);
  const kept = (s.kept ?? []).map((b) => `addAuthority ${plain(b)}`);
  return furthest(node, all.filter((t) => {
    const has = t.principal === plain(s.principal) ? linesOf(t.body) : null;
    if (!has || has.length < want.length) return false;
    const ahead = has.length - want.length;
    return has.slice(0, ahead).every((l) => kept.includes(l)) && want.every((l, i) => has[ahead + i] === l);
  }));
}

/** Which of these keys a waiting transaction still lacks: none of a book that has voted, none that has signed, and no more than the page may need. */
async function lacks(node: AccumulateNode, open: PendingTransaction, parties: readonly Party[]): Promise<Party[]> {
  const out: Party[] = [];
  for (const p of parties) {
    const a = open.voted.has(bookOf(p.page)) ? null : await node.account(p.page);
    if (!a) continue;
    const page = pageOf(p.page, a);
    const has = votesOn(open, page);
    // Of a page whose key CERTEN keeps, the caller's key is not one: the gateway signed for it when it made the transaction.
    const signers = p.signers.filter((k) => page.keys.includes(keyHashOf(k.publicKey)) && !has.keys.has(keyHashOf(k.publicKey)));
    out.push({ page: p.page, signers: signers.slice(0, Math.max(0, page.need - has.count)), ...(has.unsure > 0 ? { unsure: true } : {}) });
  }
  return out;
}

export interface ShownStep {
  operations: object[];
  /** The key pages that sign it here. */
  signedBy: string[];
  /** It waits on Accumulate already, in this transaction: that one is signed, and no second one is made. */
  pending?: string;
  /** Key books whose holders have to sign it elsewhere before it runs. */
  waitsFor?: string[];
}
/** Who can sign as this page. Without `signers` it is only known that the page signs. `kept`: a page whose key CERTEN may keep. `planned`: its keys are still to be put on it. */
export interface ShownParty { page: string; signers?: readonly KernelSigner[]; kept?: boolean; planned?: boolean }

/** How a step will go: what waits already, which pages and keys sign here, and which of the books that Accumulate asks (`needs`) have to sign elsewhere. */
export async function showStep(node: AccumulateNode, s: Pick<Step, 'principal' | 'operations' | 'expected' | 'kept'>, by: readonly ShownParty[], needs: readonly string[]): Promise<{ shown: ShownStep; keys: Party[] }> {
  const open = await waitingAs(node, await node.pending(s.principal), s);
  const waits = new Set(needs.filter((b) => !open?.voted.has(b) && !by.some((p) => bookOf(p.page) === b)));
  const signedBy: string[] = [];
  const keys: Party[] = [];
  for (const { page: url, signers, kept, planned } of by) {
    if (open?.voted.has(bookOf(url))) continue;
    const a = signers ? await node.account(url) : null;
    const page = a ? pageOf(url, a) : null;
    const mine = signers?.filter((k) => page?.keys.includes(keyHashOf(k.publicKey))) ?? [];
    if (!page || (!open && (planned || (kept && mine.length === 0)))) {
      signedBy.push(url);
      if (signers) keys.push({ page: url, signers });
      continue;
    }
    const now = open ? (await lacks(node, open, [{ page: url, signers: signers! }]))[0]!.signers : mine;
    if (now.length > 0) { signedBy.push(url); keys.push({ page: url, signers: now }); }
    if (votesOn(open, page).count + now.length < page.need) waits.add(bookOf(url));
  }
  return { shown: { operations: s.operations, signedBy, ...(open ? { pending: open.hash } : {}), ...(waits.size > 0 ? { waitsFor: [...waits] } : {}) }, keys };
}

/**
 * Makes a step and signs it. One that waits on Accumulate already, from a call that stopped, gets the signatures it still lacks: a second one would wait
 * beside it, and fail when the first has run.
 */
export async function act(r: Run, s: Step): Promise<Signed> {
  const open = r.node && await waitingAs(r.node, await r.node.pending(s.principal), s);
  if (r.node && open) {
    const left = await lacks(r.node, open, [s.by, ...[s.also ?? []].flat()]);
    const o = s.expected[0] as { account_url?: string; book_url?: string };
    r.step(`${o.account_url ?? o.book_url ?? s.principal}: this step waits on Accumulate already (transaction ${open.hash}); ${left.some((p) => p.signers.length > 0) ? 'signing that one' : 'nothing more to sign here'}`);
    await cosign(r, s, open.hash, left);
    return { tx: open.hash, signedBy: 'principal' };
  }
  const context = { adiUrl: r.identity, principal: s.principal, operations: s.expected, ...(s.kept ? { pinnedAuthorities: s.kept } : {}) };
  const first = s.by.signers[0]!;
  const made = await r.client.governance.create({
    identity: r.identity, operations: s.operations, ...(s.pageUrl ? { keyPageUrl: s.pageUrl } : {}), signerKeyPage: s.by.page, signerPublicKey: first.publicKey,
  });
  // An identity whose key CERTEN keeps: the gateway has signed as its page.
  const byGateway = made.signing_mode === 'provider' || !made.signing_data;
  let tx = made.tx_hash;
  if (!byGateway) {
    const seen = await checkGovernanceSigning(made.signing_data, { ...context, signerPublicKey: first.publicKey, signerKeyPage: s.by.page });
    onlyOurHeader(made.signing_data);
    const sent = await r.client.governance.submitSignature(made.governance_op_id, { signature: await first.sign(seen.hashes.toSign), publicKey: first.publicKey });
    tx = sent.tx_hash ?? seen.hashes.transaction;
    r.left(governanceSent(made.governance_op_id, tx));
    await more(r, s, seen.hashes.transaction, context, [...s.by.signers.slice(1).map((k) => [s.by.page, k] as const), ...second(s)]);
  } else {
    r.left(governanceSent(made.governance_op_id, tx));
    if (second(s).length > 0) await more(r, s, hashIn(tx), context, second(s));
  }
  return { ...(tx ? { tx } : {}), signedBy: byGateway ? 'provider' : 'principal' };
}

/** Whether the book of this page has said yes, now that `last` has signed: looks until the node shows one or the other. */
async function enough(r: Run, s: Step, transaction: string, page: string, last: KernelSigner): Promise<boolean> {
  for (;;) {
    const t = (await r.node!.pending(s.principal)).find((x) => x.hash === transaction);
    if (!t || t.voted.has(bookOf(page))) return true;
    if (t.signed.get(plain(page))?.keys.has(keyHashOf(last.publicKey)) || Date.now() >= r.until) return false;
    await pause(r.poll);
  }
}

/** Signs a transaction that waits on Accumulate already, with each of these keys: after it is rebuilt and matched to the step, as a new one is. */
export async function cosign(r: Run, s: Step, transaction: string, parties: readonly Party[]): Promise<void> {
  const context = { adiUrl: r.identity, principal: s.principal, operations: s.expected, ...(s.kept ? { pinnedAuthorities: s.kept } : {}) };
  for (const p of parties) {
    for (const [i, k] of p.signers.entries()) {
      if (i > 0 && p.unsure && r.node && await enough(r, s, transaction, p.page, p.signers[i - 1]!)) break;
      await more(r, s, transaction, context, [[p.page, k]]);
    }
  }
}

/** What is signed has the header of these set-ups and nothing else in it, whoever says so: the gateway that made it, or the node that lists it. */
function onlyOurHeader(data: unknown): void {
  const [x] = extraOf(((data as { transaction?: { header?: object } } | undefined)?.transaction?.header) ?? {});
  if (x) throw new CertenSigningDataError(`certen: refusing to sign. The header of the transaction has ${JSON.stringify(x.name).slice(0, 60)}: ${JSON.stringify(x.value)?.slice(0, 160)}, which was not asked for and is not in the plan. Nothing was signed with this key.`, SIGNING_DATA_MISMATCH, { field: `transaction.header.${x.name}`, expected: undefined, actual: x.value });
}

const second = (s: Step) => [s.also ?? []].flat().flatMap((p: Party) => p.signers.map((k) => [p.page, k] as const));

/** Further signatures of the same transaction. Each signer sees the change itself again: the first signature may have been the gateway's own. */
async function more(r: Run, s: Step, hash: string | undefined, context: Parameters<typeof checkGovernanceSigning>[1], keys: (readonly [string, KernelSigner])[]): Promise<void> {
  if (keys.length > 0 && !hash) kernelFail(KERNEL_SETUP_WAITING, `the gateway did not name the transaction that ${second(s)[0]?.[0] ?? s.by.page} must sign too; the same call tries it again`);
  for (const [page, key] of keys) {
    for (let n = 1; ; n++) {
      let given = false;
      try {
        const open = await r.client.sign.create({ type: 'pending_tx', targetId: hash!, identity: r.identity, signerUrl: page, publicKey: key.publicKey, vote: 'approve' });
        const seen = await checkGovernanceSigning(open.signing_data, { ...context, signerPublicKey: key.publicKey, signerKeyPage: page }, { transactionHash: hash! });
        onlyOurHeader(open.signing_data);
        const signature = await key.sign(seen.hashes.toSign);
        given = true;
        await r.client.sign.submitSignature(open.sign_request_id, { signature, publicKey: key.publicKey });
        r.left({ request: 'POST /v1/sign', kind: 'sign', id: open.sign_request_id, transaction: hash! });
        break;
      } catch (e) {
        if (!(given ? refused(e) : notYet(e)) || n >= 12 || Date.now() >= r.until) throw e;
        await pause(r.poll);
      }
    }
  }
}

/** Looks until what a step made is there. */
export async function there<T>(r: Run, what: string, tx: string | undefined, look: () => Promise<T | null>): Promise<T> {
  for (;;) {
    const t = await look();
    if (t !== null) return t;
    if (Date.now() >= r.until) {
      return kernelFail(KERNEL_SETUP_WAITING, `${what}: signed and not on Accumulate yet${tx ? ` (transaction ${tx})` : ''}. It waits for its block or for further signatures. The same call goes on from here.`, tx ? { transaction: tx } : undefined);
    }
    await pause(r.poll);
  }
}
