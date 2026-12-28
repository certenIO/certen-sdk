/**
 * The data accounts of a kernel account, each with an authority of its OWN (Node entry: signing needs the signing check, which needs proof-verify).
 *
 * Verifier A (the ZK light client) sets OWN_AUTHORITY only for a data account whose own authority list has an enabled entry
 * (accumulate-zk-lightclient `spec/STATEMENTS.md` 14.2 K-1; `docs/INTEGRATION.md` 4.1 and REMAINING T-1). An account created without
 * authorities inherits its identity's, and A then refuses every intent written to it, for good.
 *
 * The payment account obeys the identity's key book. The control account obeys a key book of its own, with keys the customer names (control.ts says
 * why, and which). In this order, each step signed only after the transaction the gateway returned was rebuilt and is exactly the one asked for:
 *
 * 1. `create_key_book`: the control book, with the first control key. Signed by the identity. CERTEN buys credits for its page.
 * 2. One key page update that puts the other control keys on it and sets the threshold. Signed by that first key. There is no state between: the
 *    book has either one key of the customer's or all of them.
 * 3. `create_data_account` for the payment account (authority: the identity's book) and for the control account (authority: the control book).
 *    Accumulate runs the second only when the control book has signed too, so no control account can exist that its book cannot sign for.
 * 4. One warm-up `write_data` per account (`warmUpKernelAccounts`), by the book of that account: a one-item entry that is not a kernel index, in an
 *    earlier block than the first intent (K-2: two writes in one block both lose OWN_AUTHORITY).
 *
 * Every step first looks on Accumulate at what is there. Stopped after any of them, all that exists is still held by the customer's keys, and the
 * same call goes on from there. A control account under the key book that pays is refused; `separateKernelControl` gives it a book of its own.
 */
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import { asOneWrite, type Left } from '../send-state.js';
import { bytesToHex, utf8 } from '../bytes.js';
import { checkParameters, type ParameterTable } from '../parameters.js';
import { KERNEL_WARM_UP_ITEM, kernelFail, kernelUrlProblem } from './wire.js';
import { KERNEL_AUTHORITY_REFUSED, checkKernelAuthorityOperations, kernelNetworkHostProblem, kernelOwnAuthorityProblem, kernelStateLengthProblem } from './lightclient.js';
import {
  KERNEL_CONTROL_BOOK_DIFFERS, KERNEL_CONTROL_BOOK_SHARED, KERNEL_CONTROL_SIGNERS_MISSING, KERNEL_SETUP_WAITING, KERNEL_SPONSOR_KEYS_UNKNOWN,
  kernelControlProblem, keyHashOf, planKernelControl, plannedSigners, type ControlPage, type KernelControlPlan, type KernelSigner, type Signers,
} from './control.js';
import { accumulateNode, pageOf, type AccumulateNode } from './node.js';
import { approveKernelPlan, holdersOf, keysOf, planNode, type BeforeKernelSign, type KernelHolder, type KernelSigningPlan } from './signing-plan.js';
import { act, GOES_ON, pause, showStep, there, waitingAs, type Party, type Run, type ShownParty, type ShownStep, type Signed, type Step } from './setup-steps.js';

/** A refusal of planKernelAccounts' inputs. */
export const KERNEL_ACCOUNT_PLAN_INVALID = 'KERNEL_ACCOUNT_PLAN_INVALID';
export { KERNEL_WARM_UP_ITEM };

export interface KernelAccountPlanParams {
  /** The identity (ADI), e.g. `acc://harbor.acme`. */
  identity: string;
  /** The key page that pays, e.g. `acc://harbor.acme/book/1`; its book becomes the payment account's own authority. */
  page: string;
  /** The principal data account: a name under the identity or its full URL. Default `kernel`. */
  principal?: string;
  /** The control data account (name or URL), or null for none. Default none. With it `controlKeys` are needed: there is no default for them. */
  control?: string | null;
  /** Public keys (64 hex) of the control account's own key book, at least `controlThreshold` + 1. None may be able to pay, and none may be CERTEN's. */
  controlKeys?: readonly string[];
  /** How many of them must sign. Default 1. */
  controlThreshold?: number;
  /** The control key book: a name under the identity or its full URL. Default `control-book`. */
  controlBook?: string;
  /** Plan one warm-up write per account (default true); sent by warmUpKernelAccounts. */
  warmUp?: boolean;
}

export interface KernelAccountPlanned {
  role: 'principal' | 'control';
  url: string;
  /** What is sent to the gateway. */
  operation: { type: 'create_data_account'; account_url: string; authority_url?: string };
  /** What the returned transaction must be, exactly: its own authority list names the one book. */
  expected: { type: 'create_data_account'; account_url: string; authorities: [string] };
  warmUp?: { type: 'write_data'; account_url: string; entries: [string] };
}

export type KernelBookOperation = { type: 'create_key_book'; book_url: string; public_key_hash: string };
export type KernelPageOperation = { type: 'add_key'; public_key_hash: string } | { type: 'set_threshold'; threshold: number };

export interface KernelAccountPlan {
  identity: string;
  book: string;
  page: string;
  accounts: KernelAccountPlanned[];
  /** The control account's own key book, when a control account is planned: what makes it, and what then puts the other keys and the threshold on it. */
  control?: KernelControlPlan & { create: KernelBookOperation; fill: KernelPageOperation[] };
}

const planFail = (m: string): never => kernelFail(KERNEL_ACCOUNT_PLAN_INVALID, m);

/** The operations that set up a kernel's data accounts with their own authority. No network; refuses anything A could never prove, and a control account without keys of its own. */
export function planKernelAccounts(p: KernelAccountPlanParams): KernelAccountPlan {
  const plan = planOf(p);
  plan.accounts.forEach(provable);
  return plan;
}
/** An account made as planned is not one that the light client refuses for its length. One that is there already is judged by the authorities it has. */
const provableProblem = (a: KernelAccountPlanned) => kernelStateLengthProblem(a.url, a.expected.authorities.map((url) => ({ url })));
function provable(a: KernelAccountPlanned): void {
  const length = provableProblem(a);
  if (length) planFail(length);
}
function planOf(p: KernelAccountPlanParams): KernelAccountPlan {
  const identity = String(p?.identity ?? '');
  if (!/^acc:\/\/[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.acme$/.test(identity)) planFail(`identity ${JSON.stringify(identity)} is not a lower-case ADI URL (acc://<name>.acme)`);
  const page = String(p.page ?? '');
  const m = /^(acc:\/\/[^/]+\/[a-z0-9][a-z0-9._-]*)\/([1-9][0-9]*)$/.exec(page);
  if (!m || !page.startsWith(identity + '/')) planFail(`page ${JSON.stringify(page)} is not a key page of ${identity} (acc://<adi>/<book>/<n>, lower case)`);
  const book = m![1]!;
  const host = kernelNetworkHostProblem(identity);
  if (host) planFail(host);
  const warm = p.warmUp !== false;
  const make = (role: 'principal' | 'control', url: string, own: string): KernelAccountPlanned => {
    return {
      role, url,
      operation: { type: 'create_data_account', account_url: url, ...(own === book ? {} : { authority_url: own }) },
      expected: { type: 'create_data_account', account_url: url, authorities: [own] },
      ...(warm ? { warmUp: { type: 'write_data' as const, account_url: url, entries: [bytesToHex(utf8(KERNEL_WARM_UP_ITEM))] as [string] } } : {}),
    };
  };
  const principal = accountUrl(identity, book, p.principal ?? 'kernel', 'principal');
  const accounts = [make('principal', principal, book)];
  if (p.control === undefined || p.control === null) return { identity, book, page, accounts };
  const c = controlUrlOf({ identity, book, principal }, p.control);
  const own = planKernelControl({ ...p, identity, paymentBook: book });
  if (own.book === principal || own.book === c) planFail(`the control key book and an account cannot have one name (${own.book})`);
  accounts.push(make('control', c, own.book));
  return { identity, book, page, accounts, control: { ...own, create: bookOperation(own, own.keyHashes[0]!), fill: fillOperations(own, own.keyHashes[0]!) } };
}

function accountUrl(identity: string, book: string, name: string, role: string): string {
  const u = name.startsWith('acc://') ? name : `${identity}/${name}`;
  const g = kernelUrlProblem(u);
  if (g) planFail(`the ${role} account ${JSON.stringify(u)} is not in the kernel grammar (A sets no KERNEL_URL for it): ${g}`);
  if (!u.startsWith(identity + '/') || u.slice(identity.length + 1).includes('/')) planFail(`the ${role} account ${u} must be a direct child of ${identity}`);
  if (u === book) planFail(`the ${role} account cannot be the key book`);
  return u;
}
function controlUrlOf(p: { identity: string; book: string; principal: string }, name: string): string {
  const c = accountUrl(p.identity, p.book, name, 'control');
  if (c === p.principal) planFail('the control account must differ from the principal account');
  return c;
}

const bookOperation = (c: KernelControlPlan, first: string): KernelBookOperation => ({ type: 'create_key_book', book_url: c.book, public_key_hash: first });
const fillOperations = (c: KernelControlPlan, first: string): KernelPageOperation[] => [
  ...c.keyHashes.filter((k) => k !== first).map((k) => ({ type: 'add_key' as const, public_key_hash: k })),
  ...(c.threshold > 1 ? [{ type: 'set_threshold' as const, threshold: c.threshold }] : []),
];

export interface KernelAccountSetupResult {
  role: 'principal' | 'control';
  url: string;
  state: 'created' | 'exists';
  /** `own`: created with the book named, or read with an enabled own entry. `unchecked`: exists, and no node was given to read it. */
  ownAuthority: 'own' | 'unchecked';
  /** The key book the account obeys. */
  book?: string;
  signedBy?: 'principal' | 'provider';
  createTx?: string;
}

/** Who signs, where Accumulate is read, and how long to wait. */
export interface KernelSetupParams extends KernelAccountPlanParams {
  /** A key on `page`. Not used for an identity whose key CERTEN keeps. */
  signer: KernelSigner;
  /** Further keys of `page`, when it needs more than one signature. */
  moreSigners?: readonly KernelSigner[];
  /** Those of the control keys that sign now, as many as the threshold. Needed until the control account is there and has its first entry. */
  controlSigners?: readonly KernelSigner[];
  /** The Accumulate node that says what is there. Default: DEFAULT_ACCUMULATE_RPC. The one that the gateway names is never used. */
  accumulateRpc?: string;
  /** Sees what will be signed and who holds each account afterwards, before the first signature. Only `true` lets it be signed. `kernelSetupSteps` and `kernelSeparationPlan` say it without signing. */
  beforeSign?: BeforeKernelSign;
  /** SHA-256 of CERTEN's sponsor keys. Default: those GET /v1/chains names. */
  sponsorKeyHashes?: readonly string[];
  fetch?: typeof fetch;
  /** Default 30 minutes and 10 seconds. */
  timeoutMs?: number;
  pollMs?: number;
  onStep?: (text: string) => void;
}

/** What a set-up takes, for `checkParameters`: a threshold or a last question under another name would open an account that was not meant. */
export const SETUP_TABLE: ParameterTable<KernelSetupParams> = {
  identity: 0, page: 0, principal: 0, control: 0, controlKeys: 2, controlThreshold: 2, controlBook: 0, warmUp: 0, signer: 0, moreSigners: 0, controlSigners: 0, accumulateRpc: 0, beforeSign: 2, sponsorKeyHashes: 0, fetch: 0, timeoutMs: 0, pollMs: 0, onStep: 0,
};

const run = (client: CertenClient, left: Left, identity: string, page: string, p: Pick<KernelSetupParams, 'signer' | 'moreSigners' | 'pollMs' | 'timeoutMs' | 'onStep'>, node?: AccumulateNode): Run => ({
  ...(node ? { node } : {}),
  client, left, identity, pay: { page, signers: [p.signer, ...(p.moreSigners ?? [])] },
  poll: p.pollMs ?? 10_000, until: Date.now() + (p.timeoutMs ?? 30 * 60_000), step: p.onStep ?? (() => undefined),
});

// ── what is there ────────────────────────────────────────────────────────────────────────────────────────────

type OwnBooks = { url: string; disabled: boolean }[];
const enabled = (own: OwnBooks): string[] => own.filter((b) => !b.disabled).map((b) => b.url);
/** Every authority, disabled ones too: who may sign is judged over all of them, as the gateway's judge does, since a disabled one can be enabled again. */
const every = (own: OwnBooks): string[] => own.map((b) => b.url);

/** The node to read, and the sponsor's keys. */
async function network(client: CertenClient, p: Pick<KernelSetupParams, 'accumulateRpc' | 'sponsorKeyHashes' | 'fetch'>): Promise<{ node: AccumulateNode; sponsors: string[] }> {
  const said = p.sponsorKeyHashes ? undefined : (await client.chains.list()).accumulate;
  const sponsors = p.sponsorKeyHashes ?? said?.sponsor_key_hashes ?? [];
  if (sponsors.length === 0 || !sponsors.every((h) => /^[0-9a-f]{64}$/i.test(h))) {
    kernelFail(KERNEL_SPONSOR_KEYS_UNKNOWN, 'this gateway does not say which keys are its sponsor\'s, so it cannot be checked that none of them can sign for the kernel account. Nothing was signed.');
  }
  return { node: planNode(p), sponsors: sponsors.map((h) => h.toLowerCase()) };
}

/** The authorities a data account names itself, or null when it is not there. */
async function ownBooks(node: AccumulateNode, url: string): Promise<OwnBooks | null> {
  const a = await node.account(url);
  if (a === null) return null;
  if (a.type !== 'dataAccount') return planFail(`${url} is a ${String(a.type)}, not a data account`);
  return (a.authorities ?? []).map((x) => ({ url: String(x.url ?? '').toLowerCase().replace(/\/+$/, ''), disabled: x.disabled === true }));
}

function insist(problem: { code: string; message: string } | null, more = ''): void {
  if (problem) kernelFail(problem.code, `${problem.message}${more} Nothing was signed.`);
}
const SEPARATE = 'Give the control account a key book of its own: `certen kernel separate-control`, or separateKernelControl() in the SDK.';

/** Those who sign for the control book. They must be named keys, and enough of them. */
function controlParty(c: KernelControlPlan, signers: readonly KernelSigner[] = []): Party {
  const hashes = signers.map((s) => keyHashOf(s.publicKey));
  if (new Set(hashes).size !== hashes.length || !hashes.every((h) => c.keyHashes.includes(h))) {
    kernelFail(KERNEL_CONTROL_SIGNERS_MISSING, 'a control signer is not one of the named control keys, or is given twice. Nothing was signed.');
  }
  if (signers.length < c.threshold) {
    kernelFail(KERNEL_CONTROL_SIGNERS_MISSING, `the control book signs its own set-up and that of the control account, so ${c.threshold} of the ${c.keyHashes.length} control keys must sign now, and ${signers.length} can. Nothing was signed.`);
  }
  return { page: c.page, signers: signers.slice(0, c.threshold) };
}

/**
 * The control book as it is: null while it is not there, else the one named key it was made with (`only`) or all the named keys and the threshold
 * (`whole`). Anything else there under that name is refused by name; setupKernelAccounts and kernelSetupSteps both look through this.
 */
async function lookControlBook(node: AccumulateNode, c: KernelControlPlan): Promise<{ page: ControlPage; only: string | null; whole: boolean } | null> {
  const book = await node.account(c.book);
  const a = book?.type === 'keyBook' ? await node.account(c.page) : book;
  if (book === null || a === null) return null;                                               // both come in one block; a node may show one first
  const page = pageOf(c.page, a);
  const governs = (book.authorities ?? []).map((x) => String(x.url).toLowerCase().replace(/\/+$/, ''));
  const only = page.keys.length === 1 && page.entries?.length === 1 && page.need === 1 && c.keyHashes.includes(page.keys[0]!) ? page.keys[0]! : null;
  const whole = page.need === c.threshold && page.keys.length === c.keyHashes.length && page.entries?.length === c.keyHashes.length && c.keyHashes.every((k) => page.keys.includes(k));
  if (book.type !== 'keyBook' || page.delegates.length > 0 || page.barred || Number(book.pageCount ?? 1) !== 1 || governs.length !== 1 || governs[0] !== c.book || !(only || whole)) {
    return kernelFail(KERNEL_CONTROL_BOOK_DIFFERS, `${c.book} is there and is not the control book you named: it must be governed by itself alone, may change its keys, and hold exactly the named keys, ${c.threshold} of which must sign. Name another book, or the keys and the threshold it has.`);
  }
  return { page, only, whole };
}

/** The key that a control book is made with: that of a creation that waits already, else the first that signs. */
async function firstKey(node: AccumulateNode, identity: string, c: KernelControlPlan, wanted: string): Promise<string> {
  const open = await node.pending(identity);
  for (const k of [wanted, ...c.keyHashes]) if (await waitingAs(node, open, { principal: identity, expected: [bookOperation(c, k)] })) return k;
  return wanted;
}

/** The control book, whole: made if it is not there, its keys and threshold set if that is still to do, and with credits to sign. */
async function controlBook(r: Run, node: AccumulateNode, c: KernelControlPlan, by: Party): Promise<void> {
  const make = async (first: string): Promise<string | undefined> => {
    const op = bookOperation(c, first);
    try { return (await act(r, { operations: [op], expected: [op], principal: r.identity, by: r.pay })).tx; } catch (e) {
      if (e instanceof CertenError && e.code === 'KEY_BOOK_EXISTS') return undefined;          // it came into a block meanwhile; the next look sees it
      throw e;
    }
  };
  const look = () => lookControlBook(node, c);

  let now = await look();
  if (now === null) {
    const tx = await make(await firstKey(node, r.identity, c, keyHashOf(by.signers[0]!.publicKey)));
    now = await there(r, `The control key book ${c.book}`, tx, look);
    r.step(`${c.book}: created with one of your control keys`);
  }
  // Only the key the book was made with can add the others: is it here, before anything more is signed (credits included)?
  const key = now.whole ? undefined : by.signers.find((k) => keyHashOf(k.publicKey) === now!.only);
  if (!now.whole && !key) return kernelFail(KERNEL_CONTROL_SIGNERS_MISSING, `${c.page} holds one key so far (hash ${now.only!.slice(0, 12)}...), and only that one can add the others. Sign with it first. Nothing more was signed.`);
  // A page without credits cannot sign. The gateway buys them once the book is there; asked again, it does only that.
  for (let n = 1; now.page.credits <= 0; n++) {
    if (Date.now() >= r.until) kernelFail(KERNEL_SETUP_WAITING, `${c.page} has no credits yet, so it cannot sign. The same call goes on from here.`);
    if (n % 6 === 3) await make(now.page.keys[0]!);
    await pause(r.poll);
    now = await there(r, c.book, undefined, look);
  }
  if (now.whole || !key) return;
  const ops = fillOperations(c, now.only!);
  const { tx } = await act(r, { operations: ops, expected: ops, principal: c.page, by: { page: c.page, signers: [key] }, pageUrl: c.page });
  await there(r, `The keys of ${c.page}`, tx, async () => ((await look())?.whole ? true : null));
  r.step(`${c.page}: ${c.keyHashes.length} control keys, ${c.threshold} must sign`);
}

const creation = (r: Run, acc: KernelAccountPlanned, also?: Party): Step => ({ operations: [acc.operation], expected: [acc.expected], principal: r.identity, by: r.pay, ...(also ? { also } : {}) });
/** The same for a person to read: it names the book that will hold the account also where the gateway is not told, because it is the one that pays. */
const creationShown = (identity: string, acc: KernelAccountPlanned): Pick<Step, 'principal' | 'operations' | 'expected'> => ({
  principal: identity, operations: [{ ...acc.operation, authority_url: acc.expected.authorities[0] }], expected: [acc.expected],
});

/** Creates a data account whose only authority is the one planned, and waits until Accumulate shows exactly that. */
async function dataAccount(r: Run, node: AccumulateNode, acc: KernelAccountPlanned, also?: Party): Promise<KernelAccountSetupResult> {
  const own = acc.expected.authorities[0];
  let made: Signed | undefined;
  try {
    made = await act(r, creation(r, acc, also));
  } catch (e) {
    if (!(e instanceof CertenError && e.code === 'DATA_ACCOUNT_EXISTS')) throw e;
  }
  const has = await there(r, acc.url, made?.tx, () => ownBooks(node, acc.url));
  if (has.length !== 1 || has[0]!.url !== own || has[0]!.disabled) kernelFail(KERNEL_AUTHORITY_REFUSED, `${acc.url} is there and does not obey ${own} alone. Send its kernel account nothing.`, { account: acc.url, rule: 'K-1' });
  r.step(`${acc.url}: created, obeys ${own}`);
  return { role: acc.role, url: acc.url, state: 'created', ownAuthority: 'own', book: own, ...(made ? { signedBy: made.signedBy } : {}), ...(made?.tx ? { createTx: made.tx } : {}) };
}

/**
 * Create the kernel's data accounts, and the key book of the control account, as the file comment says. The rules of control.ts are checked against
 * Accumulate before the first signature. Without a control account only the payment account is made.
 */
export function setupKernelAccounts(client: CertenClient, a: KernelSetupParams): Promise<KernelAccountSetupResult[]> {
  return asOneWrite((left) => setupKernelAccountsSteps(client, a, left), GOES_ON);
}
async function setupKernelAccountsSteps(client: CertenClient, a: KernelSetupParams, left: Left): Promise<KernelAccountSetupResult[]> {
  checkParameters('a set-up of kernel accounts', a, SETUP_TABLE);
  if (a.control === undefined || a.control === null) {
    const pays = planOf({ ...a, control: null });
    if (a.beforeSign) await approveKernelPlan(a.beforeSign, () => paymentPlan(pays, a));
    return [await paymentAccountOnly(run(client, left, pays.identity, pays.page, a), pays.accounts[0]!, pays, a)];
  }
  const two = { ...a, control: a.control };
  if (a.beforeSign) await approveKernelPlan(a.beforeSign, () => kernelSetupPlan(client, two, 'accounts'));
  const { node, principal, payOwn, control, own, plan } = await judged(client, two);
  const r = run(client, left, a.identity, a.page, a, node);
  const exists = (role: 'principal' | 'control', url: string, has: OwnBooks): KernelAccountSetupResult => ({ role, url, state: 'exists', ownAuthority: 'own', book: enabled(has)[0]! });
  const payment = async () => (payOwn ? exists('principal', principal.url, payOwn) : dataAccount(r, node, principal));
  if (own) return [await payment(), exists('control', control, own)];
  const by = controlParty(plan!.control!, a.controlSigners);
  await controlBook(r, node, plan!.control!, by);
  return [await payment(), await dataAccount(r, node, plan!.accounts[1]!, by)];
}

/** The set-up of the payment account alone. */
async function paymentPlan(pays: KernelAccountPlan, a: KernelSetupParams): Promise<KernelSigningPlan> {
  const node = planNode(a);
  const acc = pays.accounts[0]!;
  const has = await ownBooks(node, acc.url);
  if (!has) provable(acc);
  const all = has ? [] : [await showStep(node, creationShown(pays.identity, acc), [{ page: pays.page, signers: [a.signer, ...(a.moreSigners ?? [])], kept: true }], [...await identityBooks(node, pays.identity), ...acc.expected.authorities])];
  return {
    node: node.host, identity: pays.identity, ...gather(all, pays.page),
    accounts: [{ url: acc.url, holders: await holdersOf(node, has && has.length > 0 ? every(has) : [pays.book]) }],
  };
}

/** What `setupKernelAccounts` ('accounts'), `warmUpKernelAccounts` ('entries') or both together will sign, with these keys. Refuses keys that cannot. */
export async function kernelSetupPlan(client: CertenClient, a: KernelSetupParams & { control: string }, part: 'accounts' | 'entries' | 'all', registers: string[] = []): Promise<KernelSigningPlan> {
  const s = await setupSteps(client, a, { pay: [a.signer, ...(a.moreSigners ?? [])], control: a.controlSigners ?? [] });
  const all = s.all.filter((x) => part === 'all' || ((x.shown.operations[0] as { type: string }).type === 'write_data') === (part === 'entries'));
  // The payment key signs the registration too, that this organisation pays, also when nothing else is left.
  if (registers.length > 0) all.push({ shown: { operations: [], signedBy: [] }, keys: [{ page: a.page, signers: [a.signer] }] });
  const { steps, ...rest } = gather(all, a.page);
  return { node: s.node, identity: s.identity, steps: steps.filter((x) => x.operations.length > 0), ...rest, accounts: s.accounts, ...(registers.length > 0 ? { registers } : {}), sponsorKeysFrom: s.sponsorKeysFrom };
}

/** The steps, each key once by its page (the page that pays first), and every book that has to sign elsewhere. */
function gather(all: { shown: ShownStep; keys: Party[] }[], first: string): Pick<KernelSigningPlan, 'steps' | 'keys' | 'waitsFor'> {
  const by = new Map<string, KernelSigner[]>();
  for (const p of all.flatMap((x) => x.keys)) by.set(p.page, [...(by.get(p.page) ?? []), ...p.signers.filter((s) => !by.get(p.page)?.some((k) => k.publicKey === s.publicKey))]);
  const waits = [...new Set(all.flatMap((x) => x.shown.waitsFor ?? []))];
  return { steps: all.map((x) => x.shown), keys: [...by].sort(([p], [q]) => Number(q === first) - Number(p === first)).map(([p, signers]) => keysOf(p, signers)), ...(waits.length > 0 ? { waitsFor: waits } : {}) };
}

/** The books that must sign what is created under an identity. */
async function identityBooks(node: AccumulateNode, identity: string): Promise<string[]> {
  return ((await node.account(identity))?.authorities ?? []).filter((x) => x.disabled !== true).map((x) => String(x.url ?? '').toLowerCase().replace(/\/+$/, ''));
}

/** A control book as it is planned. */
const plannedHolder = (c: KernelControlPlan): KernelHolder => ({ book: c.book, direct: true, pages: [{ url: c.page, need: c.threshold, keyHashes: [...c.keyHashes], delegates: [] }] });

type Judged = Omit<KernelSetupParams, 'signer' | 'moreSigners' | 'controlSigners' | 'control'> & { control: string };
/** What is there, held against the rules together with what is planned. Refuses by name; signs nothing. `plan` is absent when the control account is there. */
async function judged(client: CertenClient, a: Judged) {
  const pays = planOf({ ...a, control: null });
  const principal = pays.accounts[0]!;
  const control = controlUrlOf({ ...pays, principal: principal.url }, a.control);
  const { node, sponsors } = await network(client, a);
  const [payOwn, own] = [await ownBooks(node, principal.url), await ownBooks(node, control)];
  if (payOwn) refuseInherited(principal.url, payOwn, giveOwn(principal.url));
  else provable(principal);
  refuseInherited(control, own, SEPARATE);
  const payers = await node.signers([pays.book, ...every(payOwn ?? [])]);
  const found: { node: AccumulateNode; principal: KernelAccountPlanned; payOwn: OwnBooks | null; control: string; own: OwnBooks | null; plan?: KernelAccountPlan; book?: Awaited<ReturnType<typeof lookControlBook>> } = { node, principal, payOwn, control, own };
  if (own) {
    const problem = kernelControlProblem(payers, await node.signers(every(own)), enabled(own), sponsors);
    insist(problem, problem?.code === KERNEL_CONTROL_BOOK_SHARED ? ` ${SEPARATE}` : '');
    return found;
  }
  const plan = planOf(a);
  provable(plan.accounts[1]!);
  const c = plan.control!;
  insist(kernelControlProblem(payers, plannedSigners(c), [c.book], sponsors));
  // A control book that is there already is held to the rules as it is: lookControlBook refuses it unless it holds the named keys alone, with the named
  // threshold, governed by itself, with no delegate and no blacklist. Such a book is the planned one, which was just judged.
  const book = await lookControlBook(node, c);
  return { ...found, plan, book };
}

export interface KernelSetupStep extends ShownStep {
  operations: (KernelBookOperation | KernelPageOperation | KernelAccountPlanned['operation'] | NonNullable<KernelAccountPlanned['warmUp']>)[];
}

/**
 * What the set-up of these two accounts still has to have signed, in order, judged by the same rules as `setupKernelAccounts` and refused by the same
 * names. Reads Accumulate, needs public keys only, signs nothing. No steps: both accounts are there and have their first entries.
 */
export async function kernelSetupSteps(client: CertenClient, a: Judged): Promise<{ identity: string; account: string; control: string; steps: KernelSetupStep[]; node: string; accounts: KernelSigningPlan['accounts']; sponsorKeysFrom: 'gateway' | 'caller' }> {
  const { all, ...rest } = await setupSteps(client, a);
  return { ...rest, steps: all.map((x) => x.shown as KernelSetupStep) };
}

async function setupSteps(client: CertenClient, a: Judged, signers?: { pay: readonly KernelSigner[]; control: readonly KernelSigner[] }) {
  const { node, principal, payOwn, control, own, plan, book } = await judged(client, a);
  const all: { shown: ShownStep; keys: Party[] }[] = [];
  const add = async (s: Pick<Step, 'principal' | 'operations' | 'expected'>, by: ShownParty[], needs: readonly string[]) => { all.push(await showStep(node, s, by, needs)); };
  const pay: ShownParty = { page: a.page, kept: true, ...(signers ? { signers: signers.pay } : {}) };
  const roots = await identityBooks(node, a.identity);
  const c = plan?.control;
  const theirs: ShownParty[] = c ? [{ page: c.page, planned: !book?.whole, ...(signers ? controlParty(c, signers.control) : {}) }] : [];
  if (c) {
    const first = book?.only ?? (book ? c.keyHashes[0]! : await firstKey(node, a.identity, c, theirs[0]!.signers ? keyHashOf(theirs[0]!.signers[0]!.publicKey) : c.keyHashes[0]!));
    if (!book) await add({ principal: a.identity, operations: [bookOperation(c, first)], expected: [bookOperation(c, first)] }, [pay], roots);
    // Only the key that the book was made with signs this.
    const alone = theirs[0]!.signers?.filter((k) => keyHashOf(k.publicKey) === first);
    if (!book?.whole) await add({ principal: c.page, operations: fillOperations(c, first), expected: fillOperations(c, first) }, [{ page: c.page, ...(alone ? { signers: alone } : {}) }], [c.book]);
  }
  if (!payOwn) await add(creationShown(a.identity, principal), [pay], [...roots, ...principal.expected.authorities]);
  if (c) await add(creationShown(a.identity, plan!.accounts[1]!), [pay, ...theirs], [...roots, c.book]);
  for (const [url, has] of [[principal.url, payOwn], [control, own]] as const) {
    if (has && await node.entries(url) > 0) continue;
    const books = has ? enabled(has) : url === control ? [c!.book] : principal.expected.authorities;
    const by = url !== control ? [pay] : c ? theirs : signers ? await writersOf(node, url, signers.control) : books.map((b) => ({ page: `${b}/1` }));
    await add({ principal: url, operations: [firstEntry(url)], expected: [firstEntry(url)] }, by, books);
  }
  const accounts = [
    { url: principal.url, holders: await holdersOf(node, payOwn ? every(payOwn) : principal.expected.authorities) },
    { url: control, holders: c ? [plannedHolder(c)] : await holdersOf(node, every(own!)) },
  ];
  return { identity: a.identity, account: principal.url, control, all, node: node.host, accounts, sponsorKeysFrom: sponsorKeysFrom(a) };
}
const sponsorKeysFrom = (a: { sponsorKeyHashes?: readonly string[] }): 'gateway' | 'caller' => (a.sponsorKeyHashes ? 'caller' : 'gateway');

/** The URLs of the two accounts as the set-up names them, without any key. */
export function kernelAccountUrls(a: Pick<KernelSetupParams, 'identity' | 'page' | 'principal'> & { control: string }): { account: string; control: string } {
  const plan = planOf({ ...a, control: null } as KernelAccountPlanParams);
  const account = plan.accounts[0]!.url;
  return { account, control: controlUrlOf({ ...plan, principal: account }, a.control) };
}

const giveOwn = (account: string) => `Give it its own, held by the same books as today: \`certen kernel own-authority <identity id> --account ${account} --sign-with <key>\`, or giveKernelOwnAuthority() in the SDK.`;
function refuseInherited(url: string, has: OwnBooks | null, remedy: string): void {
  const p = has && kernelOwnAuthorityProblem(has);
  if (p) kernelFail(KERNEL_AUTHORITY_REFUSED, `${url} already exists and ${p.replace(/^the account /, 'it ')}. ${remedy}`, { account: url, rule: 'K-1' });
  const length = has && kernelStateLengthProblem(url, has);
  if (length) planFail(length);
}

async function paymentAccountOnly(r: Run, acc: KernelAccountPlanned, plan: KernelAccountPlan, a: KernelSetupParams): Promise<KernelAccountSetupResult> {
  const books = () => ownBooks(accumulateNode(a.accumulateRpc!, a.fetch ? { fetch: a.fetch } : {}), acc.url);
  // The planned length matters only for an account that is still to be made.
  if (provableProblem(acc) && !(a.accumulateRpc && await books())) provable(acc);
  try {
    // A caller who neither names a node nor looks at a plan gets what it always got: Accumulate is not read.
    const made = await act(a.accumulateRpc || a.beforeSign ? { ...r, node: planNode(a) } : r, creation(r, acc));
    return { role: acc.role, url: acc.url, state: 'created', ownAuthority: 'own', signedBy: made.signedBy, ...(made.tx ? { createTx: made.tx } : {}) };
  } catch (e) {
    if (!(e instanceof CertenError && e.code === 'DATA_ACCOUNT_EXISTS')) throw e;
  }
  if (!a.accumulateRpc) return { role: acc.role, url: acc.url, state: 'exists', ownAuthority: 'unchecked' };
  refuseInherited(acc.url, await books() ?? [], giveOwn(acc.url));
  return { role: acc.role, url: acc.url, state: 'exists', ownAuthority: 'own' };
}

/**
 * The warm-up write of one kernel data account (planKernelAccounts' `warmUp` operation), signed by a page of the key book that account obeys: for the
 * control account `page` is the control page. Send it after the account's creation has executed and before the first intent, never in the same block.
 */
export function warmUpKernelAccount(
  client: CertenClient,
  a: Pick<KernelSetupParams, 'identity' | 'page' | 'principal' | 'signer' | 'moreSigners' | 'pollMs' | 'timeoutMs'>,
): Promise<{ url: string; tx?: string; signedBy: 'principal' | 'provider' }> {
  return asOneWrite((left) => warmUpKernelAccountSteps(client, a, left), GOES_ON);
}
async function warmUpKernelAccountSteps(client: CertenClient, a: Pick<KernelSetupParams, 'identity' | 'page' | 'principal' | 'signer' | 'moreSigners' | 'pollMs' | 'timeoutMs'>, left: Left): Promise<{ url: string; tx?: string; signedBy: 'principal' | 'provider' }> {
  const plan = planOf({ identity: a.identity, page: a.page, ...(a.principal !== undefined ? { principal: a.principal } : {}), warmUp: true });
  const acc = plan.accounts[0]!;
  const r = run(client, left, plan.identity, plan.page, a);
  const w = await act(r, { operations: [acc.warmUp!], expected: [acc.warmUp!], principal: acc.url, by: r.pay });
  return { url: acc.url, ...(w.tx ? { tx: w.tx } : {}), signedBy: w.signedBy };
}

const firstEntry = (url: string): NonNullable<KernelAccountPlanned['warmUp']> => ({ type: 'write_data', account_url: url, entries: [bytesToHex(utf8(KERNEL_WARM_UP_ITEM))] });

/** Writes the first entry of each of the two accounts that has none, and waits until it is in a block. An account that has one needs no signature. */
export function warmUpKernelAccounts(client: CertenClient, a: KernelSetupParams & { control: string }): Promise<string[]> {
  return asOneWrite((left) => warmUpKernelAccountsSteps(client, a, left), GOES_ON);
}
async function warmUpKernelAccountsSteps(client: CertenClient, a: KernelSetupParams & { control: string }, left: Left): Promise<string[]> {
  checkParameters('the first entries of kernel accounts', a, SETUP_TABLE);
  const plan = planOf({ ...a, control: null });
  const principal = plan.accounts[0]!.url;
  const control = controlUrlOf({ ...plan, principal }, a.control);
  if (a.beforeSign) await approveKernelPlan(a.beforeSign, () => kernelSetupPlan(client, a, 'entries'));
  const { node } = await network(client, a);
  const r = run(client, left, plan.identity, plan.page, a, node);
  const written: string[] = [];
  // Who writes each first entry is settled for both before the first is signed.
  const todo: [string, Party[]][] = [];
  for (const url of [principal, control]) {
    if (await node.entries(url) > 0) continue;
    todo.push([url, url === control ? await writersOf(node, url, a.controlSigners ?? []) : [r.pay]]);
  }
  for (const [url, by] of todo) {
    const entry = firstEntry(url);
    const w = await act(r, { operations: [entry], expected: [entry], principal: url, by: by[0]!, also: by.slice(1) });
    await there(r, `The first entry of ${url}`, w.tx, async () => (await node.entries(url) > 0 ? true : null));
    r.step(`${url}: first entry written`);
    written.push(url);
  }
  return written;
}

/**
 * Refuses, before anything is signed, a control account that is there without its first entry when the named control signers cannot write it.
 * openKernelAccounts asks this before the set-up, whose signatures would otherwise come before the refusal of the warm-up.
 */
export async function checkKernelWarmUpSigners(client: CertenClient, a: KernelSetupParams & { control: string }): Promise<void> {
  const plan = planOf({ ...a, control: null });
  const control = controlUrlOf({ ...plan, principal: plan.accounts[0]!.url }, a.control);
  const { node } = await network(client, a);
  if (await ownBooks(node, control) !== null && await node.entries(control) === 0) await writersOf(node, control, a.controlSigners ?? []);
}

/** For each of the account's own books the page on which enough of these keys stand. A book without one has holders who sign elsewhere; one book must have it. */
async function writersOf(node: AccumulateNode, url: string, signers: readonly KernelSigner[]): Promise<Party[]> {
  const pages: Signers['pages'] = [];
  const out: Party[] = [];
  for (const book of enabled(await ownBooks(node, url) ?? [])) {
    const of = (await node.signers([book])).pages;
    pages.push(...of);
    for (const p of of) {
      const mine = signers.filter((s) => p.keys.includes(keyHashOf(s.publicKey)));
      if (mine.length >= p.need) { out.push({ page: p.url, signers: mine.slice(0, p.need) }); break; }
    }
  }
  if (out.length > 0) return out;
  return kernelFail(KERNEL_CONTROL_SIGNERS_MISSING, `${url} still needs its first entry, and only its own key book can write it: ${pages.map((p) => `${p.need} of the keys on ${p.url}`).join(' or ')} must sign.`);
}

// ── an account that was set up under one book ────────────────────────────────────────────────────────────────

export interface KernelControlSeparation {
  control: string;
  book: string;
  /** `already`: it had a key book of its own, and nothing was signed. */
  state: 'separated' | 'already';
  /** The books that could sign for it before and no longer can. */
  removed: string[];
}

/**
 * Give the control account of a kernel account that was set up under one key book a book of its own. The control account keeps its URL, so the kernel
 * account and its address stay as they are.
 *
 * 1. The control book is made whole, as in the set-up. Nothing about the account has changed yet.
 * 2. `add_authority`: Accumulate runs it only when the new book has signed the same transaction with its whole threshold. From then on both books must
 *    sign whatever is written to the account, so the new one has shown that it can.
 * 3. `remove_authority` of the book that pays. Accumulate asks both books for this one as well: could the new one not sign any more, the old one
 *    would stay. After it only the new book can change the account.
 *
 * Stopped after any step, the same call goes on from there.
 */
export function separateKernelControl(client: CertenClient, a: KernelSetupParams & { control: string }): Promise<KernelControlSeparation> {
  return asOneWrite((left) => separateKernelControlSteps(client, a, left), GOES_ON);
}
async function separateKernelControlSteps(client: CertenClient, a: KernelSetupParams & { control: string }, left: Left): Promise<KernelControlSeparation> {
  checkParameters('a key book of its own for a control account', a, SETUP_TABLE);
  if (a.beforeSign) await approveKernelPlan(a.beforeSign, () => kernelSeparationPlan(client, a));
  const j = await separation(client, a);
  if ('state' in j) return j;
  const { pays, url, node, sponsors, payers, paying, own, c, by } = j;
  const r = run(client, left, pays.identity, pays.page, a, node);
  await controlBook(r, node, c, by);

  const change = (type: 'add_authority' | 'remove_authority', authority: string) => act(r, {
    operations: [{ type, authority_url: authority, account_url: url }], expected: [{ type, authority_url: authority }], principal: url, by: r.pay, also: by, kept: [pays.book],
  });
  const obeys = async (test: (b: OwnBooks) => boolean) => { const b = await ownBooks(node, url); return b && test(b) ? b : null; };
  let now = own;
  if (!enabled(now).includes(c.book)) {
    const { tx } = await change('add_authority', c.book);
    now = await there(r, `${c.book} as an authority of ${url}`, tx, () => obeys((b) => enabled(b).includes(c.book)));
    r.step(`${url}: ${c.book} signs for it now, together with the book that pays`);
  }
  const removed = paying(now);
  for (const book of removed) {
    // What stays must hold an enabled authority, and it must be the new book.
    const stays = checkKernelAuthorityOperations(url, now, [{ type: 'remove_authority', authority_url: book, account_url: url }]);
    if (!stays.some((b) => b.url === c.book && !b.disabled)) kernelFail(KERNEL_AUTHORITY_REFUSED, `${c.book} would not hold ${url} after ${book} is removed, so it was not removed.`);
    const { tx } = await change('remove_authority', book);
    now = await there(r, `${url} without ${book}`, tx, () => obeys((b) => !b.some((x) => x.url === book)));
    r.step(`${url}: ${book}, which pays, can no longer sign for it`);
  }
  const problem = kernelControlProblem(payers, await node.signers(every(now)), enabled(now), sponsors);
  if (problem) kernelFail(problem.code, `${problem.message} The control book holds ${url}, and this is still to do.`);
  return { control: url, book: c.book, state: 'separated', removed };
}

/** What `separateKernelControl` will sign, and who holds the control account afterwards. Signs nothing; it refuses what that call refuses. */
export async function kernelSeparationPlan(client: CertenClient, a: KernelSetupParams & { control: string }): Promise<KernelSigningPlan> {
  const j = await separation(client, a);
  if ('state' in j) return { node: planNode(a).host, identity: a.identity, steps: [], keys: [], accounts: [] };
  const { pays, url, node, paying, own, c, by } = j;
  const book = await lookControlBook(node, c);
  const all: { shown: ShownStep; keys: Party[] }[] = [];
  const pay: ShownParty = { page: pays.page, signers: [a.signer, ...(a.moreSigners ?? [])], kept: true };
  const roots = await identityBooks(node, pays.identity);
  const theirs: ShownParty = { ...by, planned: !book?.whole };
  const add = async (s: Pick<Step, 'principal' | 'operations' | 'expected' | 'kept'>, parties: ShownParty[], needs: readonly string[]) => { all.push(await showStep(node, s, parties, needs)); };
  const first = book?.only ?? (book ? c.keyHashes[0]! : await firstKey(node, pays.identity, c, keyHashOf(by.signers[0]!.publicKey)));
  if (!book) await add({ principal: pays.identity, operations: [bookOperation(c, first)], expected: [bookOperation(c, first)] }, [pay], roots);
  if (!book?.whole) await add({ principal: c.page, operations: fillOperations(c, first), expected: fillOperations(c, first) }, [{ page: c.page, signers: by.signers.filter((k) => keyHashOf(k.publicKey) === first) }], [c.book]);
  const holding = own.length > 0 ? every(own) : roots;
  const change = (type: 'add_authority' | 'remove_authority', authority_url: string) => add(
    { principal: url, operations: [{ type, authority_url, account_url: url }], expected: [{ type, authority_url }], kept: [pays.book] }, [pay, theirs], [...holding, c.book]);
  if (!enabled(own).includes(c.book)) await change('add_authority', c.book);
  for (const b of paying(own)) await change('remove_authority', b);
  const staying = own.map((b) => b.url).filter((b) => b !== c.book && !paying(own).includes(b));
  return {
    node: node.host, identity: pays.identity, ...gather(all, pays.page), sponsorKeysFrom: sponsorKeysFrom(a),
    accounts: [{ url, holders: [plannedHolder(c), ...(staying.length > 0 ? await holdersOf(node, staying) : [])] }],
  };
}

/** What is there, held against the rules together with the control book that is planned. Signs nothing. */
async function separation(client: CertenClient, a: KernelSetupParams & { control: string }) {
  const pays = planOf({ ...a, control: null });
  const principal = pays.accounts[0]!.url;
  const url = controlUrlOf({ ...pays, principal }, a.control);
  const { node, sponsors } = await network(client, a);
  const own = await ownBooks(node, url);
  if (own === null) return planFail(`${url} is not there. \`certen kernel create\` makes it with a key book of its own.`);
  const payers = await node.signers([pays.book, ...every(await ownBooks(node, principal) ?? [])]);
  const paying = (list: OwnBooks) => list.map((b) => b.url).filter((b) => payers.books.has(b));
  const lengthOf = (list: readonly { url: string; disabled?: boolean }[]) => { const l = kernelStateLengthProblem(url, list); if (l) planFail(l); };
  if (own.length > 0 && paying(own).length === 0) {
    lengthOf(own);
    insist(kernelControlProblem(payers, await node.signers(every(own)), enabled(own), sponsors));
    return { control: url, book: enabled(own)[0] ?? own[0]!.url, state: 'already', removed: [] } satisfies KernelControlSeparation as KernelControlSeparation;
  }
  const c = planOf(a).control!;
  insist(kernelControlProblem(payers, plannedSigners(c), [c.book], sponsors));
  if (own.some((b) => b.url === c.book && b.disabled)) kernelFail(KERNEL_CONTROL_BOOK_DIFFERS, `${c.book} is an authority of ${url} and is disabled there. Enable it, then go on. Nothing was signed.`);
  // The account as it will be: the books that do not pay stay (disabled ones too), the new book comes, those that pay go. Judged now, before the first
  // signature; the same check runs again at the end, against what Accumulate then shows.
  const staying = own.filter((b) => b.url !== c.book && !payers.books.has(b.url));
  lengthOf([...staying, { url: c.book }]);
  if (staying.length > 0) {
    const kept = await node.signers(every(staying));
    const planned = plannedSigners(c);
    const after = { books: new Set([...kept.books, ...planned.books]), pages: [...kept.pages, ...planned.pages] };
    insist(kernelControlProblem(payers, after, [c.book, ...enabled(staying)], sponsors), ` ${staying.map((b) => b.url).join(', ')} would stay on ${url}.`);
  }
  return { pays, url, node, sponsors, payers, paying, own, c, by: controlParty(c, a.controlSigners) };
}
