import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import {
  CertenClient, CertenError, DEFAULT_ACCUMULATE_RPC, KERNEL_ERROR_CODES, KERNEL_MAX_WINDOW_S, KERNEL_OP_ADD, KERNEL_RELEASE_WINDOW_AHEAD_S, KERNEL_SHORT_WINDOW_S, chainInfo, describeKernelControl, readKernelAccountAuthorities, writeKernelIntent, openKernelAccounts, giveKernelOwnAuthority, separateKernelControl, buildKernelIntent, kernelEvmReaderFromRpc, isScopeRefusal, kernelNext, kernelFleet, type KernelNext, readKernelChangeFacts, kernelMidnightReader, kernelIntentFromJson, kernelIntentToJson, kernelReviewRefuses, reviewKernelIntent,
  type BuildKernelIntentParams, type KernelIntent, type KernelFleetAccount, type KernelFleetRow, type KernelReleaseList, type KernelReviewContext, type KernelReviewFinding,
} from '@certen.io/sdk';
import { printOutput, hint, human, isJsonMode } from '../output.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { getApiKey, getApiUrl } from '../config.js';
import { assertChain } from '../chains.js';
import { resolveSigner } from '../signer.js';
import { commandPrompter } from '../prompt.js';
import { parseRpc } from '../flag-parsers.js';
import { parseSpanMs } from '../duration.js';
import { printable } from '../gateway-text.js';
import { signingDeclined } from '../card.js';
import { ACCEPT_VOIDS_OPTION, askBeforeKernelSign, askBeforeVoids, confirmed } from '../kernel-plan.js';
import { PARTITION_OPTION } from '../control-vote.js';
import { controlParams, withControlOptions, type ControlFlags } from '../control-keys.js';

/**
 * `certen kernel`: kernel intents, version 1 (certen-contracts kernel-spec, launch/INTENT_WIRE.md).
 *
 *   kernel build --spec <file> --rpc <chainId>=<url> ...   build the WriteData from calls or verifier ops, review it, print both
 *   kernel review <intent.json>                            review an intent (as `build` wrote it, or {account, items, header})
 *
 *   kernel send <control.json> --release --key-page --sign-with    sign and send a change of who controls a kernel account, after showing it in words
 *
 *   kernel fleet --kernels --release --rpc --dir           the same question for many accounts at once: who is left, since when, and a spec file for each change that can be made now
 *   kernel next <kernel> --control --chain-id --rpc --release
 *                                                          moving an account on to the next pair of adapters: which of the two changes comes now, and its spec file
 *
 *   kernel accounts                                        the kernel accounts this organization pays for
 *   kernel stop <id>                                       stop paying for one of them
 *   kernel create <identity> --chain --sign-with --control-sign-with --control-key
 *                                                          control key book, data accounts, first entries, contract and payer, in one command
 *   kernel separate-control <identity> --sign-with ...     give the control account of an account set up earlier a key book of its own
 *   kernel own-authority <identity> --account --sign-with  give an account that obeys its identity a list of its own, held by the same key books as today
 *   kernel register --chain --kernel --key-page --sign-with    start paying for one: signs the gateway's text after checking it word for word
 *
 * `build` and `review` neither sign nor send; a payment is signed by `certen send` and `certen call`. `build` reads each kernel's code and `epoch()` from the node named for its chain; for a change of verifiers `build` and `review` also ask an Accumulate node where the account is and which level runs there;
 * `review` reads nothing. Both exit 1 when any finding refuses, and `build` then writes no intent. No release list is published yet:
 * pass one with --release (kernel-spec release/LAUNCH_SETS.md shape), or a control intent is refused and a payment warned.
 */

/** `--short` in seconds. */
const shortOf = (text: string | undefined): number | undefined => (text === undefined ? undefined : Math.floor(parseSpanMs(text, 'minutes', '--short', 'INVALID_ARGUMENT') / 1000));
/** What it waits for, and what else can run first: `say` begins with one sentence for each wait, and the one about `rivals` stands after them. */
const heard = (n: KernelNext): string[] => n.say.slice(0, n.waits.length + (n.rivals.length ? 1 : 0));

function minutesOf(text: string, flag = '--timeout'): number {
  const minutes = Number(text);
  if (!(minutes > 0 && minutes <= 1440)) throw new UsageError(`${flag} takes minutes, at most 1440`, 'INVALID_ARGUMENT');
  return minutes;
}

function readJson(path: string, what: string): unknown {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { throw new UsageError(`cannot read ${what} file ${JSON.stringify(path)}`, 'KERNEL_FILE_UNREADABLE'); }
  try { return JSON.parse(text); } catch { throw new UsageError(`${what} file ${JSON.stringify(path)} is not JSON`, 'KERNEL_FILE_UNREADABLE'); }
}

/** In each spec file that `kernel next` writes, so that it knows its own. */
const SPEC_BY = 'certen kernel next';
const taken = (path: string, option: string): UsageError => new UsageError(`${JSON.stringify(path)} is there and was not written by this run of \`certen kernel next\`, so it is left as it is. Name another file for ${option}, or move this one away.`, 'KERNEL_SPEC_FILE_TAKEN');
/** Made new, or not at all: what somebody put there while this command waited stays. */
function writeOwn(path: string, option: string, what: object): void {
  try { writeFileSync(path, JSON.stringify({ writtenBy: SPEC_BY, ...what }, null, 2) + '\n', { flag: 'wx' }); } catch (e) {
    throw (e as { code?: string }).code === 'EEXIST' ? taken(path, option) : e;
  }
}
/** Is there a file that this command wrote before? One that it did not write is left as it is, and ends the command. */
function isOwn(path: string, option: string): boolean {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return false;
    throw new UsageError(`cannot read ${JSON.stringify(path)}, which ${option} names`, 'KERNEL_FILE_UNREADABLE');
  }
  let own = false;
  try { own = (JSON.parse(text) as { writtenBy?: unknown } | null)?.writtenBy === SPEC_BY; } catch { /* not a file of this command */ }
  if (!own) throw taken(path, option);
  return true;
}
function dropOwn(path: string, option: string): void { if (isOwn(path, option)) rmSync(path); }
/** A node that did not answer now, or changed while it was read. */
const MAY_ANSWER_LATER = new Set(['KERNEL_ACCOUNT_UNREADABLE', 'EVM_RPC_UNREADABLE', 'EVM_RPC_ERROR', KERNEL_ERROR_CODES.epoch]);

/** What comes now, by `NextAdapterStep.state`. */
const BEFORE_MOVE = { clear: 'make room: remove', add: 'add', remove: 'remove', done: 'ready' } as const;
const CHANGE = { clear: 'First make room: remove', add: 'First change: add', remove: 'Second change: remove', done: 'Done' } as const;
const FLEET_BY = 'certen kernel fleet';
const identityOf = (url: string): string => url.replace(/^acc:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
/** An account that CERTEN has given up; `was`: how it stood at the last look that saw it. */
interface GivenUp { chainId: string; kernel: string; reason: string; was?: Pick<KernelFleetRow, 'state' | 'change' | 'since'> }
interface FleetFile { writtenBy: string; at: number; under: string[]; files: string[]; rows: KernelFleetRow[]; givenUp?: GivenUp[] }
/** What the last look left in the folder; null for a new or empty one. A folder that holds something and no fleet.json of ours is not taken; beside ours, a foreign file is left alone. */
function lastFleet(dir: string, under: string[]): FleetFile | null {
  if (!existsSync(dir)) return null;
  const there = readdirSync(dir);
  if (there.length === 0) return null;
  const last = there.includes('fleet.json') ? readJson(join(dir, 'fleet.json'), 'fleet') as Partial<FleetFile> | null : null;
  if (last?.writtenBy !== FLEET_BY || !Array.isArray(last.rows) || !Array.isArray(last.files)) {
    throw new UsageError(`${JSON.stringify(dir)} holds something else, or a fleet.json that \`certen kernel fleet\` did not write, so it is left as it is. Name a new folder with --dir`, 'KERNEL_FLEET_FOLDER');
  }
  // A look at some would forget since when the others are due, and one at more would call them new.
  if (String(last.under) !== String(under)) throw new UsageError(`the last look in ${JSON.stringify(dir)} was ${last.under?.length ? `at ${last.under.join(', ')} only` : 'at all accounts'} (--under). Look at the same ones, or name another folder with --dir`, 'KERNEL_FLEET_FOLDER');
  return last as FleetFile;
}
/** The accounts of a list: the public list of discovery (`kernels`, of which only those with the verdict `kernel` count; those that CERTEN has given up are named with the reason), or an array of { chainId, kernel, control, account? }. */
function fleetAccounts(path: string, under: string[]): { accounts: KernelFleetAccount[]; notLookedAt: { chainId: string; kernel: string; verdict: string }[]; givenUp: GivenUp[] } {
  const raw = readJson(path, 'list of accounts') as { kernels?: unknown } | unknown[] | null;
  const list = Array.isArray(raw) ? raw : raw?.kernels;
  if (!Array.isArray(list)) throw new UsageError(`${JSON.stringify(path)} is no list of kernel accounts`, 'KERNEL_FLEET_LIST');
  const entries = list as Record<string, unknown>[];
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  /** An entry that says nothing about its owner may be anybody's. */
  const ours = (control: string): boolean => under.length === 0 || control === '' || under.includes(identityOf(control));
  const kernels = entries.filter((k) => k?.verdict === undefined || k.verdict === 'kernel');
  const all: KernelFleetAccount[] = kernels.map((k, i) => {
    const kernel = text(k?.kernel), control = text(k?.control) ?? text(k?.controlURL), account = text(k?.account) ?? text(k?.principalURL), chainId = String(k?.chainId ?? '');
    if (!/^\d+$/.test(chainId) || !kernel || !/^0x[0-9a-f]+$/i.test(kernel)) throw new UsageError(`${JSON.stringify(path)}: account ${i + 1} has no chainId or kernel`, 'KERNEL_FLEET_LIST');
    // Without a control account it is a line of its own in the answer (KERNEL_FLEET_LIST), and ends no look at the others.
    return { chainId, kernel, control: control ?? '', ...(account ? { account } : {}) };
  });
  const accounts = all.filter((a) => ours(a.control));
  const keyOf = (a: { chainId: unknown; kernel: string }): string => `${a.chainId}:${a.kernel.toLowerCase()}`;
  const givenUp: GivenUp[] = [];
  for (const k of entries.filter((x) => x?.verdict === 'given-up' && ours(text(x.controlURL) ?? text(x.control) ?? text(x.principalURL) ?? ''))) {
    const chainId = String(k.chainId ?? ''), kernel = text(k.kernel) ?? '', reason = text(k.reason) ?? 'the list gives no reason';
    const both = accounts.filter((a) => keyOf(a) === keyOf({ chainId, kernel }));
    if (both.length) {
      for (const a of both) a.problem = `The list names this kernel twice: as an account, and as one that is given up (${reason}). Find out which is right; until then nothing is to be signed for it, and no money sent to it.`;
    } else if (!/^\d+$/.test(chainId) || !/^0x[0-9a-f]+$/i.test(kernel)) {
      accounts.push({ chainId, kernel, control: text(k.controlURL) ?? text(k.control) ?? '', problem: `The list says that this account is given up (${reason}), and its chain ${JSON.stringify(chainId)} or its kernel ${JSON.stringify(kernel)} is none. Find out which account is meant.` });
    } else if (!givenUp.some((g) => keyOf(g) === keyOf({ chainId, kernel }))) givenUp.push({ chainId, kernel, reason });
  }
  if (accounts.length === 0 && givenUp.length === 0) throw new UsageError(`${JSON.stringify(path)} has no kernel account${under.length ? ` under ${under.join(' or ')}` : ''}`, 'KERNEL_FLEET_LIST');
  const notLookedAt = entries.filter((k) => k?.verdict !== undefined && k.verdict !== 'kernel' && k.verdict !== 'given-up').map((k) => ({ chainId: String(k.chainId ?? ''), kernel: String(k.kernel ?? ''), verdict: String(k.verdict) }));
  return { accounts, notLookedAt, givenUp };
}

/** `--moving-to` of the fleet: which identities a person says that Accumulate will move, and where to. Never read from the list of accounts, which anybody can get an entry on. */
function movingIdentities(given: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of given) {
    const m = /^(?:acc:\/\/)?([^/=\s]+)=(\S+)$/i.exec(g.trim());
    if (!m) throw new UsageError(`--moving-to takes <identity>=<partition>, e.g. harbor.acme=BVN2, and not ${JSON.stringify(g)}`, 'INVALID_ARGUMENT');
    const id = m[1]!.toLowerCase(), before = out.get(id);
    if (before !== undefined && before.toLowerCase() !== m[2]!.toLowerCase()) throw new UsageError(`--moving-to names two partitions for ${id}: ${before} and ${m[2]}`, 'INVALID_ARGUMENT');
    out.set(id, m[2]!);
  }
  return out;
}

const LEVEL_NODE_OPTION = ['--accumulate-rpc <url>', 'For a change of verifiers: the Accumulate node that says which partition the account is on and which level of Accumulate runs there. Default: the public Kermit node'] as const;

function reviewContext(opts: { release?: string; context?: string; now?: string; partition?: string }): KernelReviewContext {
  const ctx = (opts.context ? readJson(opts.context, 'review context') : {}) as KernelReviewContext;
  if (opts.release) ctx.release = readJson(opts.release, 'release list') as KernelReleaseList;
  if (opts.partition) ctx.partition = opts.partition;
  if (opts.now !== undefined) {
    if (!/^\d+$/.test(opts.now)) throw new UsageError('--now must be Unix seconds', 'INVALID_ARGUMENT');
    ctx.now = Number(opts.now);
  }
  return ctx;
}

/**
 * For a change of verifiers: what `kernel send` reads again before it signs is read here too, and goes before what a file says. The nodes of `--rpc` say which verifiers the account has,
 * and Accumulate says where it is and which level runs there. What cannot be read is said by the review (`update_level_unknown`), and the words of the file stay.
 */
async function withChangeFacts(intent: KernelIntent, review: KernelReviewContext, rpcs: Record<string, string>, accumulateRpc: string | undefined): Promise<KernelReviewContext> {
  if (!review.release || !intent.legs.some((l) => l.ops?.some((o) => o.kind === 1 || o.kind === 2))) return review;
  const read = (nodes: Record<string, string>) => readKernelChangeFacts({
    intent, paymentAccount: review.paymentAccount, accumulateRpc: parseRpc(accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC, evm: kernelEvmReaderFromRpc(nodes), hasNode: (id) => nodes[id.toString()] !== undefined,
  });
  // That the accounts are the wrong ones is an answer. Everything else is a node that gave none.
  const judged = (e: unknown): void => { if (e instanceof CertenError && ['KERNEL_ACCOUNT_DIFFERS', 'KERNEL_TWO_PARTITIONS'].includes(e.code ?? '')) throw new CliError(e.message, e.code!, EXIT.FAILED, false, e.details as Record<string, unknown> | undefined); };
  try { return { ...review, ...await read(rpcs) }; } catch (e) { judged(e); }
  try { return { ...review, ...await read({}) }; } catch (e) { judged(e); return { ...review, updateLevel: null }; }
}

function renderFindings(findings: KernelReviewFinding[]): void {
  if (isJsonMode()) return;
  if (findings.length === 0) { human('  Review: no findings.'); return; }
  human('  Review:');
  for (const f of findings) human(`    ${f.level === 'refuse' ? 'REFUSE' : 'warn  '} ${f.rule}${f.leg !== undefined ? ` (leg ${f.leg}${f.call !== undefined ? `, call ${f.call}` : ''})` : ''}: ${f.message}`);
}

function refuse(findings: KernelReviewFinding[]): never {
  throw new CliError('the review refuses this kernel intent; nothing may be signed', 'KERNEL_REVIEW_REFUSED', EXIT.FAILED, false, { findings });
}

const urlsByChain = (given: string[], flag: string): Record<string, string> => Object.fromEntries(given.map((r) => {
  const m = /^(\d+)=(.+)$/.exec(r);
  if (!m) throw new UsageError(`${flag} takes <chainId>=<url>`, 'INVALID_ARGUMENT');
  return [String(BigInt(m[1]!)), m[2]!];
}));

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

async function getClient(): Promise<CertenClient> {
  return new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });
}

/** The commands that sign show first what they will sign, and say from which node they know. */
const signs = (c: Command): Command => c
  .option('--accumulate-rpc <url>', 'The Accumulate node that says what is there and who holds it. Default: the public Kermit node; never one that the gateway names')
  .option('--yes', 'Say yes in advance to what is shown before anything is signed. Needed in a script and with --json');
interface SignFlags { accumulateRpc?: string; yes?: boolean }
const signing = (o: SignFlags) => {
  const accumulateRpc = parseRpc(o.accumulateRpc);
  return { ...(accumulateRpc ? { accumulateRpc } : {}), beforeSign: askBeforeKernelSign(o.yes === true) };
};

export function registerKernelCommands(program: Command): void {
  const kernel = program
    .command('kernel')
    .description('Kernel intents (V1): build and review the WriteData a kernel account receives, and the accounts your organization pays for.');

  kernel
    .command('accounts')
    .description('The kernel accounts your organization pays for')
    .action(async () => { printOutput((await (await getClient()).kernelAccounts.list()) as unknown as Record<string, unknown>); });

  kernel
    .command('stop')
    .description('Stop paying for a kernel account. What was admitted before is still sent and charged; new payments of it wait until somebody registers it again')
    .argument('<id>', 'The id that `certen kernel accounts` names')
    .option('--yes', 'Say yes in advance. Needed in a script and with --json')
    .action(async (id: string, opts: { yes?: boolean }) => {
      const client = await getClient();
      // Shown before it is ended. One that is not in the list can be over already, or older than the 500 newest: the gateway's answer says which.
      const listed = await client.kernelAccounts.list().catch((e: unknown) => {
        if (!isScopeRefusal(e)) throw e;
        if (opts.yes) return null;
        throw new CliError('This API key may not list the kernel accounts that your organization pays for (it lacks the scope billing:read), so the account cannot be shown. Nothing was stopped. '
          + 'Run `certen login` again, or give --yes to stop paying by the id alone.', 'KERNEL_PAYER_SCOPE_MISSING', EXIT.FAILED, false, { id });
      });
      const account = listed?.data.find((k) => k.id === id.toLowerCase()) ?? null;
      if (!listed) hint(`  The account of ${id} could not be shown before it is stopped: this API key lacks the scope billing:read. Going on by the id alone, as --yes says.`);
      else human(account ? `  ${account.address ?? account.kernel} on chain ${account.chain_id}, which obeys ${account.principal}` : `  ${id} is not among the accounts that your organization pays for now${listed.data.length >= 500 ? ' (the 500 newest; it can be an older one)' : ''}.`);
      if (!opts.yes && (isJsonMode() || !commandPrompter().interactive)) {
        throw new CliError('Nothing was stopped. Look at the account in the details, then run the same command with --yes.', 'CONFIRMATION_REQUIRED', EXIT.USAGE, false, { id, account });
      }
      if (!opts.yes && !(await commandPrompter().confirm('Stop paying for it?', false))) throw new CliError('Nothing was stopped.', 'STOP_DECLINED', EXIT.FAILED);
      printOutput((await client.kernelAccounts.stop(id)) as unknown as Record<string, unknown>);
    });

  signs(withControlOptions(kernel
    .command('create')
    .description('Create kernel accounts for an identity: its two key books and data accounts, the contract on each chain, and who pays. Repeat it after a stop')
    .argument('<identity>', 'The identity id')
    .requiredOption('--chain <chain>', 'A chain, e.g. base-sepolia; repeat for more', collect, [])
    .requiredOption('--sign-with <key>', 'Local key on the identity\'s key page')
    .option('--account <name>', 'Data account for payments', 'kernel')
    .option('--control <name>', 'Data account for changes of verifiers', 'control')
    .option('--also-sign-with <key>', 'A further local key of the identity\'s key page, when that needs more than one; repeat for more', collect, [])
    .option('--no-register', 'Do not ask that your organization pays for them')
    .option('--timeout <minutes>', 'How long to wait for each block and for the contracts', '30')))
    .action(async (id: string, opts: ControlFlags & { chain: string[]; signWith: string; account: string; control: string; register: boolean; timeout: string } & SignFlags) => {
      const how = signing(opts);
      const chains = opts.chain.map((c) => assertChain(c, '--chain'));
      const minutes = minutesOf(opts.timeout);
      const client = await getClient();
      const signer = await resolveSigner(opts.signWith);
      const done = await openKernelAccounts(client, {
        identityId: id, chains, signer, ...await controlParams(opts), account: opts.account, control: opts.control, register: opts.register, timeoutMs: minutes * 60_000, ...how,
        onStep: (t) => { if (!isJsonMode()) human(`  ${t}`); },
      });
      const open = done.filter((k) => k.state !== 'deployed');
      if (open.length > 0) {
        throw new CliError(`not deployed yet: ${open.map((k) => `${k.chain} (${k.reason ?? k.state})`).join(', ')}. The same command goes on from here.`,
          'KERNELS_INCOMPLETE', EXIT.FAILED, false, { identity_id: id, kernels: done });
      }
      printOutput({ kernels: done });
    });

  signs(withControlOptions(kernel
    .command('separate-control')
    .description('Give the control account of a kernel account a key book of its own, when it still obeys the one that pays. Repeat it after a stop')
    .argument('<identity>', 'The identity id')
    .requiredOption('--sign-with <key>', 'Local key on the identity\'s key page')
    .option('--also-sign-with <key>', 'A further local key of that page, when it needs more than one; repeat for more', collect, [])
    .option('--account <name>', 'Data account for payments', 'kernel')
    .option('--control <name>', 'Data account for changes of verifiers', 'control')
    .option('--timeout <minutes>', 'How long to wait for the blocks', '30')))
    .action(async (id: string, opts: ControlFlags & { signWith: string; account: string; control: string; timeout: string } & SignFlags) => {
      const how = signing(opts);
      const minutes = minutesOf(opts.timeout);
      const client = await getClient();
      const identity = await client.identity.get(id, { include: [] });
      if (!identity.key_page_url) throw new CliError(`${identity.adi_url} has no key page yet`, 'IDENTITY_CANNOT_SIGN', EXIT.FAILED);
      const done = await separateKernelControl(client, {
        identity: identity.adi_url.toLowerCase(), page: identity.key_page_url.toLowerCase(), principal: opts.account, control: opts.control,
        signer: await resolveSigner(opts.signWith), ...await controlParams(opts), timeoutMs: minutes * 60_000, ...how, onStep: (t) => { if (!isJsonMode()) human(`  ${t}`); },
      });
      printOutput(done as unknown as Record<string, unknown>);
    });

  signs(kernel
    .command('own-authority')
    .description('Give a data account that inherits its authority a list of its own, with exactly the key books that hold it today. A kernel account needs that')
    .argument('<identity>', 'The identity id')
    .requiredOption('--account <name>', 'The data account: a name under the identity, or its full URL')
    .requiredOption('--sign-with <key>', 'Local key on the identity\'s key page')
    .option('--also-sign-with <key>', 'A further local key, of that page or of another key book that holds the account; repeat for more', collect, [])
    .option('--others-sign-later', 'Sign although another book cannot with these keys: the change then waits until its holders have signed too')
    .option('--timeout <minutes>', 'How long to wait for the block', '30'))
    .action(async (id: string, opts: { account: string; signWith: string; alsoSignWith: string[]; othersSignLater?: boolean; timeout: string } & SignFlags) => {
      const how = signing(opts);
      const minutes = minutesOf(opts.timeout);
      const client = await getClient();
      const identity = await client.identity.get(id, { include: [] });
      if (!identity.key_page_url) throw new CliError(`${identity.adi_url} has no key page yet`, 'IDENTITY_CANNOT_SIGN', EXIT.FAILED);
      const signer = await resolveSigner(opts.signWith);
      const moreSigners = [];
      for (const key of opts.alsoSignWith) moreSigners.push(await resolveSigner(key));
      const done = await giveKernelOwnAuthority(client, {
        identity: identity.adi_url, page: identity.key_page_url, account: opts.account, signer, moreSigners, othersSignLater: opts.othersSignLater === true,
        timeoutMs: minutes * 60_000, ...how, onStep: (t) => { if (!isJsonMode()) human(`  ${t}`); },
      });
      if (done.state !== 'already' && !isJsonMode()) human(`  A later change of the authorities of ${done.followed} no longer reaches ${done.account}: change both.`);
      printOutput(done as unknown as Record<string, unknown>);
    });

  kernel
    .command('register')
    .description('Start paying for a kernel account: proofs and gas of its payments are then charged to your organization')
    .requiredOption('--chain <chain>', 'The chain the account is on, e.g. base-sepolia')
    .requiredOption('--kernel <address>', 'The kernel account')
    .option('--principal <url>', 'Its data account for payments; needed on a Midnight network')
    .option('--control <url>', 'Its data account for changes of attestors; needed on a Midnight network')
    .requiredOption('--key-page <url>', 'The page your key is on, e.g. acc://org.acme/book/1')
    .requiredOption('--sign-with <key>', 'Local key that may write the account\'s data account')
    .option('--yes', 'Say yes in advance to the text that is shown before it is signed. Needed in a script and with --json. The check of the text is never skipped')
    .action(async (opts: { chain: string; kernel: string; keyPage: string; signWith: string; principal?: string; control?: string; yes?: boolean }) => {
      const { chainId, family } = chainInfo(assertChain(opts.chain, '--chain'))!;
      const digits = family === 'midnight' ? 64 : 40;
      if (!new RegExp(`^0x[0-9a-fA-F]{${digits}}$`).test(opts.kernel)) throw new UsageError(`--kernel takes an address: 0x and ${digits} hex digits`, 'INVALID_ARGUMENT');
      if (family === 'midnight' && !(opts.principal && opts.control)) throw new UsageError('On a Midnight network --principal and --control are needed: a kernel there holds only the hashes of its data accounts', 'INVALID_ARGUMENT');
      const client = await getClient();
      const signer = await resolveSigner(opts.signWith);
      const prompter = commandPrompter();
      const done = await client.kernelAccounts.register({
        chainId, kernel: opts.kernel, keyPage: opts.keyPage, ...(opts.principal ? { principal: opts.principal } : {}), ...(opts.control ? { control: opts.control } : {}), publicKey: signer.publicKey, sign: (h) => signer.sign(h),
        beforeSign: async (text) => {
          human(text.split('\n').map((l) => `  ${l}`));
          if (!(await confirmed(opts.yes === true, { text }, 'Sign this?', prompter))) throw signingDeclined();
          return true;
        },
      });
      printOutput(done as unknown as Record<string, unknown>);
    });

  kernel
    .command('build')
    .description('Build a kernel intent from a spec file, review it, and print the findings and the intent')
    .requiredOption('--spec <file>', 'JSON: { principalOrControlUrl, legs: [{ chainId, kernel, calls | ops | payment | change, ... }], writeToState?, notBefore?, notAfter?, windowSeconds? }')
    .option('--window <time>', 'How long the intent can run from now, e.g. 7d, 36h: at most 7d, which is taken as an hour less, as nothing longer is proven. Default: what the spec says, else 24h. Take 7d for a change that moves an account to new adapters; the spec of `kernel next` has it already')
    .option('--rpc <chainId=url>', 'A node you trust for one chain, read for each kernel\'s code and epoch(); repeat per chain', collect, [])
    .option('--midnight-indexer <chainId=url>', 'A Midnight indexer you trust for one network, read for each kernel\'s state; repeat per network', collect, [])
    .option('--midnight-node <chainId=url>', 'A Midnight node you trust: the indexer must have the node\'s blocks', collect, [])
    .option('--release <file>', 'The release list (per chain: verifiers {address, codeHash, name}; kernelCreationHash)')
    .option('--context <file>', 'Review context JSON (currentVerifiers, pendingControlIntents, authorities, kernelHasCode)')
    .option(...PARTITION_OPTION)
    .option(...LEVEL_NODE_OPTION)
    .option('--out <file>', 'Also write the intent JSON to this file')
    .action(async (opts: { spec: string; rpc: string[]; midnightIndexer: string[]; midnightNode: string[]; release?: string; context?: string; partition?: string; accumulateRpc?: string; window?: string; out?: string }) => {
      const { writtenBy: _writtenBy, ...spec } = readJson(opts.spec, 'spec') as Omit<BuildKernelIntentParams, 'evm' | 'midnight'> & { writtenBy?: string };
      if (opts.window !== undefined) {
        const seconds = Math.floor(parseSpanMs(opts.window, 'minutes', '--window', 'INVALID_ARGUMENT') / 1000);
        if (seconds < 1 || seconds > KERNEL_MAX_WINDOW_S) throw new UsageError('--window takes at most 7d: the verifiers take nothing longer', 'INVALID_ARGUMENT');
        if (spec.notAfter !== undefined || (Array.isArray(spec.legs) && spec.legs.some((l) => l?.notAfter !== undefined))) throw new UsageError('--window and notAfter in the spec both say when the window ends; leave one out', 'INVALID_ARGUMENT');
        spec.windowSeconds = Math.min(seconds, KERNEL_RELEASE_WINDOW_AHEAD_S);
      }
      const rpcs = urlsByChain(opts.rpc, '--rpc');
      const nodes = urlsByChain(opts.midnightNode, '--midnight-node');
      const midnight = Object.fromEntries(Object.entries(urlsByChain(opts.midnightIndexer, '--midnight-indexer')).map(([id, indexer]) => [id, { indexer, ...(nodes[id] ? { node: nodes[id] } : {}) }]));
      let intent;
      try {
        intent = await buildKernelIntent({ ...spec, evm: kernelEvmReaderFromRpc(rpcs), midnight: kernelMidnightReader(midnight) });
      } catch (e) {
        if (e instanceof CertenError) throw new CliError(e.message, e.code, EXIT.FAILED, false, e.details as Record<string, unknown> | undefined);
        throw e;
      }
      const findings = reviewKernelIntent(intent, await withChangeFacts(intent, reviewContext(opts), rpcs, opts.accumulateRpc));
      renderFindings(findings);
      if (kernelReviewRefuses(findings)) refuse(findings);
      const json = kernelIntentToJson(intent);
      if (opts.out) writeFileSync(opts.out, JSON.stringify(json, null, 2) + '\n');
      const now = Math.floor(Date.now() / 1000), ends = intent.legs.filter((l) => l.ops?.some((o) => o.kind === KERNEL_OP_ADD)).map((l) => Number(l.notAfter));
      if (ends.some((e) => e - now < KERNEL_SHORT_WINDOW_S)) hint('This change adds a verifier, and its window ends in less than three days: it has to be signed, proven and run before that. `--window 7d` gives it just under 7 days.');
      if (!isJsonMode()) human('');
      printOutput({ findings, intent: json }, { forceJson: true });
    });

  kernel
    .command('next')
    .description('Move a kernel account on to the next pair of adapters: says which of the two changes comes now (add the new pair, then remove the old one) and writes its spec. Reads only, signs nothing')
    .argument('<kernel>', 'The kernel\'s address on its chain')
    .requiredOption('--control <url>', 'The data account for changes of verifiers, e.g. acc://org.acme/control')
    .option('--account <url>', 'The data account for payments, when it is not `kernel` under the same identity. The kernel says itself whether it is this one')
    .requiredOption('--chain-id <id>', 'The chain, e.g. 84532')
    .requiredOption('--rpc <url>', 'A node of that chain that you trust: the verifiers the account has now are read from it')
    .requiredOption('--release <file>', 'The release list you trust')
    .option('--anchor <address>', 'The anchor of the pair to move to; needed when the list has more than one pair for the partition')
    .option('--payments-adapter <address>', 'Its adapter for payments; needed when the anchor has more than one')
    .option('--control-adapter <address>', 'Its adapter for changes of control; needed when the anchor has more than one')
    .option('--accumulate-rpc <url>', 'The Accumulate node that says which partition the account is on. Default: the public Kermit node')
    .option('--second-accumulate-rpc <url>', 'An Accumulate node of somebody else: which level of Accumulate runs then has to be the same at both. Without it no answer tells you to give an account up')
    .option('--moving-to <partition>', 'The partition that Accumulate will move the account to, when the people who run it have said so, e.g. BVN2: adds the pair for it beside the one that works now, while that one can still prove it. Refused when it is empty, or where the account is already')
    .option('--keep-anchor <address>', 'With --moving-to, when the account has two whole pairs for the partition it is on: the anchor of the pair that stays until the move. Else the one stays that the release list names last')
    .option('--void-payments', 'Go on although payments that have not run are lost by the change')
    .option('--accept-unseen', 'Go on although more entries wait on an account than are looked at (1000). Anybody can put them there; ask the signers of the account first whether they have signed another one')
    .option('--wait <minutes>', 'When it is not yet time for the next change, ask again until it is, at most this long')
    .option('--every <seconds>', 'How often to ask while waiting', '30')
    .option('--short <time>', 'With less than this left of its window, a change that waits is called short, e.g. 72h, 24h. Default 72h: each proof takes about half an hour, and those of many accounts are made one after the other')
    .option('--spec-out <file>', 'Write the change for `kernel build --spec`: a new file, or the one this command wrote the last time')
    .option('--context-out <file>', 'Write what was read for `--context` of `kernel build`, `kernel send`, `pending sign` and `keys sign`: a new file, or the one this command wrote the last time')
    .action(async (address: string, opts: { control: string; account?: string; chainId: string; rpc: string; release: string; voidPayments?: boolean; acceptUnseen?: boolean; wait?: string; every: string; anchor?: string; paymentsAdapter?: string; controlAdapter?: string; accumulateRpc?: string; secondAccumulateRpc?: string; movingTo?: string; keepAnchor?: string; short?: string; specOut?: string; contextOut?: string }) => {
      if (!/^\d+$/.test(opts.chainId)) throw new UsageError('--chain-id takes a number, e.g. 84532', 'INVALID_ARGUMENT');
      const chainId = String(BigInt(opts.chainId));
      // Before a file is touched: an unset variable would else ask the ordinary question, whose answer takes away what was got ready.
      if (opts.movingTo !== undefined && opts.movingTo.trim() === '') throw new UsageError('--moving-to names no partition. Name the one that the people who run Accumulate have told you, e.g. BVN2, or leave it out when no move is coming.', 'KERNEL_MOVING_TO');
      if (opts.keepAnchor !== undefined && opts.movingTo === undefined) throw new UsageError('--keep-anchor says which pair stays until a move, so it needs --moving-to', 'INVALID_ARGUMENT');
      const release = readJson(opts.release, 'release list') as KernelReleaseList;
      const second = parseRpc(opts.secondAccumulateRpc), shortSeconds = shortOf(opts.short);
      const until = opts.wait === undefined ? 0 : Date.now() + minutesOf(opts.wait, '--wait') * 60_000;
      const every = Number(opts.every);
      if (!(every > 0 && every <= 3600)) throw new UsageError('--every takes seconds, at most 3600', 'INVALID_ARGUMENT');
      const ask = () => kernelNext({
        chainId, kernel: address, control: opts.control, ...(opts.account ? { account: opts.account } : {}), evm: kernelEvmReaderFromRpc({ [chainId]: opts.rpc }), release,
        accumulateRpc: parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC, ...(opts.anchor ? { anchor: opts.anchor } : {}), voidPayments: opts.voidPayments === true, acceptUnseen: opts.acceptUnseen === true, ...(shortSeconds === undefined ? {} : { shortSeconds }), ...(second ? { secondAccumulateRpc: second } : {}), ...(opts.movingTo !== undefined ? { movingTo: opts.movingTo } : {}),
        ...(opts.keepAnchor ? { keepAnchor: opts.keepAnchor } : {}), ...(opts.paymentsAdapter ? { paymentsAdapter: opts.paymentsAdapter } : {}), ...(opts.controlAdapter ? { controlAdapter: opts.controlAdapter } : {}),
      });
      // A spec of the change before must not be built once more, so it goes before anything is asked. The context stays until there is a new one: while a change waits, its other signers check it with this file.
      if (opts.contextOut) isOwn(opts.contextOut, '--context-out');
      if (opts.specOut) dropOwn(opts.specOut, '--spec-out');
      let step = await ask();
      const tell = (now: string): void => { if (now !== told && !isJsonMode()) human(now.split('\n').map((l) => `  ${l}`)); told = now; };
      let told = '';
      while (step.waits.length && Date.now() < until) {
        tell(heard(step).join('\n'));
        await new Promise((r) => setTimeout(r, Math.min(every * 1000, Math.max(0, until - Date.now()))));
        // Hundreds of questions to somebody's node: one without an answer ends nothing. The last one that failed is said when the time is over.
        try { step = await ask(); } catch (e) {
          if (!(e instanceof CertenError) || !MAY_ANSWER_LATER.has(e.code) || Date.now() >= until) throw e;
          tell(`Asked again without an answer, and will go on: ${e.message}`);
        }
      }
      const { context, spec, state } = step;
      const { partition } = context;
      const current = Object.values(context.currentVerifiers)[0]!;
      // Not yet is a failure, so that a script does not build on: with a spec file of the change before, it would make that one a second time.
      if (step.waits.length || (state !== 'done' && !step.ready)) {
        throw new CliError(`${step.waits.some((x) => x.rulesFrom !== undefined) ? 'the change that moves the account is signed and has not run' : state === 'done' ? 'it cannot be said yet that all is done' : `the ${state === 'clear' ? 'change that makes room' : state === 'add' ? 'first change' : 'second change'} cannot be made yet`}. ${heard(step).join(' ')} No spec was written.`, 'KERNEL_NEXT_NOT_YET', EXIT.FAILED, true, { state, waits: step.waits, notYours: step.notYours, differing: step.differing, newPair: step.newPair, rivals: step.rivals, updateLevel: step.updateLevel, current, partition, notes: step.notes });
      }
      if (spec && opts.specOut) writeOwn(opts.specOut, '--spec-out', spec);
      if (opts.contextOut) { dropOwn(opts.contextOut, '--context-out'); writeOwn(opts.contextOut, '--context-out', context); }
      if (!isJsonMode()) { human(`  ${step.move === undefined ? CHANGE[state] : state === 'done' && !step.move.ready ? `Before the move to ${step.move.to}: nothing to sign, and not ready yet` : `Before the move to ${step.move.to}: ${BEFORE_MOVE[state]}`}`); step.say.forEach((l, i) => human(`  ${i + 1}. ${l}`)); human(''); }
      printOutput({ ...step, current, partition } as unknown as Record<string, unknown>, { forceJson: true });
    });

  kernel
    .command('fleet')
    .description('Many kernel accounts on their way to the next pair of adapters: who is left and since when, and a spec file for each change that can be made now. Reads only, signs nothing')
    .requiredOption('--kernels <file>', 'The accounts: the public list of kernel accounts as a file, or an array of { chainId, kernel, control, account? }')
    .requiredOption('--release <file>', 'The release list you trust')
    .requiredOption('--dir <folder>', 'Where the report (fleet.json) and the spec files go: a new folder, or the one of the last look, which then says since when each change is due')
    .option('--rpc <chainId=url>', 'A node you trust for one chain; repeat per chain. An account on a chain without one is said as not read', collect, [])
    .option('--under <identity>', 'Only accounts whose control account is under this identity; repeat', collect, [])
    .option('--anchor <address>', 'The anchor of the pair to move to; needed when the list has more than one pair for a partition. Repeat it for accounts on several partitions or chains: each is used where it fits', collect, [])
    .option('--moving-to <identity=partition>', 'An identity that Accumulate will move to another partition, when the people who run it have said so, e.g. harbor.acme=BVN2; repeat. Its accounts are got ready for it, and not asked to undo that. Name it in every look until it has moved', collect, [])
    .option('--not-moving <identity>', 'An identity that an earlier look was told will move, and that will not: its accounts are looked at as all others again; repeat', collect, [])
    .option('--gone <chainId:kernel>', 'An account of the last look that may be missing from the list: it is left out from now on; repeat', collect, [])
    .option('--accumulate-rpc <url>', 'The Accumulate node that says which partition each account is on. Default: the public Kermit node')
    .option('--second-accumulate-rpc <url>', 'An Accumulate node of somebody else: where each account is and which level of Accumulate runs then has to be the same at both')
    .option('--short <time>', 'With less than this left of its window, a change that waits is called short, e.g. 72h, 24h. Default 72h: each proof takes about half an hour, and those of many accounts are made one after the other')
    .action(async (opts: { kernels: string; release: string; dir: string; rpc: string[]; under: string[]; anchor: string[]; gone: string[]; movingTo: string[]; notMoving: string[]; accumulateRpc?: string; secondAccumulateRpc?: string; short?: string }) => {
      const shortSeconds = shortOf(opts.short);
      const under = [...new Set(opts.under.map(identityOf))].sort();
      const { accounts: listed, notLookedAt, givenUp } = fleetAccounts(opts.kernels, under);
      const notKernels = notLookedAt.length;
      const moving = movingIdentities(opts.movingTo);
      for (const id of moving.keys()) if (!listed.some((a) => identityOf(a.control) === id)) throw new UsageError(`--moving-to names ${id}, and no account of the list is under it`, 'INVALID_ARGUMENT');
      const staying = new Set(opts.notMoving.map(identityOf));
      for (const id of staying) {
        if (moving.has(id)) throw new UsageError(`--moving-to and --not-moving both name ${id}`, 'INVALID_ARGUMENT');
        if (!listed.some((a) => identityOf(a.control) === id)) throw new UsageError(`--not-moving names ${id}, and no account of the list is under it`, 'INVALID_ARGUMENT');
      }
      const accounts = listed.map((a) => { const id = identityOf(a.control), to = staying.has(id) ? null : moving.get(id); return to === undefined ? a : { ...a, movingTo: to }; });
      for (const g of opts.gone) if (!/^\d+:0x[0-9a-f]+$/i.test(g)) throw new UsageError('--gone takes <chainId>:<kernel>, e.g. 84532:0xabc...', 'INVALID_ARGUMENT');
      const release = readJson(opts.release, 'release list') as KernelReleaseList;
      const rpcs = urlsByChain(opts.rpc, '--rpc');
      const first = parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC, second = parseRpc(opts.secondAccumulateRpc);
      const last = lastFleet(opts.dir, under);
      // A change of the last look may have run since, so none of its files stays, also when this look ends in an error. Since when each change is due stays.
      if (last) {
        for (const name of last.files) if (/^\d+-0x[0-9a-f]+\.(change|context)\.json$/.test(name)) rmSync(join(opts.dir, name), { force: true });
        writeFileSync(join(opts.dir, 'fleet.json'), JSON.stringify({ ...last, files: [] }, null, 2) + '\n');
      }
      for (const g of givenUp) {
        const same = (x: { chainId: string; kernel: string }): boolean => x.chainId === g.chainId && x.kernel.toLowerCase() === g.kernel.toLowerCase();
        const row = last?.rows.find(same), was = row ? { state: row.state, change: row.change, since: row.since } : last?.givenUp?.find(same)?.was;
        if (was) g.was = was;
      }
      const f = await kernelFleet({
        accounts, evm: kernelEvmReaderFromRpc(rpcs), hasNode: (id) => rpcs[id] !== undefined, release, ...(last ? { before: last.rows } : {}), accumulateRpc: first, ...(shortSeconds === undefined ? {} : { shortSeconds }),
        ...(opts.anchor.length ? { anchors: opts.anchor } : {}), gone: [...opts.gone, ...givenUp.map((g) => `${g.chainId}:${g.kernel}`)], ...(second ? { secondAccumulateRpc: second } : {}),
      });
      mkdirSync(opts.dir, { recursive: true });
      const files: string[] = [];
      for (const r of f.rows) {
        if (!r.spec) continue;
        for (const [what, body] of [['change', r.spec], ['context', r.context]] as const) {
          const name = `${r.chainId}-${r.kernel}.${what}.json`;
          writeFileSync(join(opts.dir, name), JSON.stringify({ writtenBy: FLEET_BY, ...body }, null, 2) + '\n');
          files.push(name);
        }
      }
      writeFileSync(join(opts.dir, 'fleet.json'), JSON.stringify({ writtenBy: FLEET_BY, under, files, ...f, givenUp, notLookedAt }, null, 2) + '\n');
      const hours = Math.round((shortSeconds ?? KERNEL_SHORT_WINDOW_S) / 360) / 10;
      if (!isJsonMode()) {
        for (const r of f.rows) {
          human(`  ${r.state.padEnd(8)} ${printable(r.chainId, 40).padEnd(9)} ${printable(r.kernel, 80)}  ${printable(r.control, 200)}${r.change ? `  ${r.movingTo === undefined ? CHANGE[r.change].toLowerCase() : `${r.change === 'remove' ? 'after' : 'before'} the move to ${printable(r.movingTo, 40)}: ${BEFORE_MOVE[r.change]}`}` : ''}${r.since === null ? '' : `, due since ${new Date(r.since * 1000).toISOString().slice(0, 10)}`}`);
          if (r.state !== 'sign' && r.state !== 'done') human(`           ${printable(r.say[0] ?? '', 1200)}`);
          if (r.state === 'sign' && r.elsewhere) human(`           ${printable(r.elsewhere.say, 1200)}`);
          if (r.unknown?.length) human(`           It has ${r.unknown.join(' and ')} too, which the release list does not name: whoever stands behind it can move what the account holds.`);
          if (r.others?.length) human(`           It trusts ${r.others.join(' and ')} too, for which the validators sign: whoever has their keys can move what the account holds.`);
          if (r.unsigned?.length) human(`           It has ${r.unsigned.join(' and ')} too, for which nobody signs any more: it proves nothing, and whoever still has its keys can move what the account holds.`);
          for (const n of r.notes ?? []) human(`           ${printable(n, 600)}`);
          if (r.rivals?.length) human(`           ${r.pair === 'contested' ? 'Another change of this account can still run, so do not count on the new pair' : 'Other changes'}: ${r.rivals.map((x) => `${x.txHash} (${x.signed ? 'signed' : 'waits for signatures'}${x.leaves === 'locked' ? ', and would LOCK the account for good' : x.leaves === 'unknown' ? ', and what it leaves is not known' : ''})`).join(', ')}.`);
          if (r.short) human(`           Less than ${hours} hours are left of the window of its change: have it proven and run first.`);
          if (r.toRemove?.length) human(`           It has the new pair. The change that is left removes ${r.toRemove.join(' and ')}.`);
        }
        for (const g of givenUp) human(`  given up ${g.chainId.padEnd(9)} ${g.kernel}: ${printable(g.reason, 400)}. CERTEN serves it no more. Send no money to it.${g.was?.change ? ` At the last look that saw it, it was in the middle: ${CHANGE[g.was.change].toLowerCase()} (${g.was.state}).` : ''}`);
        if (f.rows.length === 0) human(`  There is nothing to move: ${givenUp.length > 1 ? `all ${givenUp.length} accounts` : 'the one account'}${under.length ? ` under ${under.join(' or ')}` : ' of the list'} ${givenUp.length > 1 ? 'are' : 'is'} given up.`);
        const { seated, coming, contested, missing, lost, unknown } = f.pairs;
        human(`  New pair: ${seated} of ${f.rows.length} accounts have it${f.toRemove ? ` (${f.toRemove} of them still have older adapters to remove)` : ''}${coming ? `, ${coming} have it on the way (written in time on Accumulate, not run yet${f.short ? `; ${f.short} of them with less than ${hours} hours left` : ''})` : ''}${contested ? `, ${contested} not sure: another change can run first` : ''}, ${missing} not yet${lost ? `, ${lost} can never get it` : ''}${unknown ? `, ${unknown} not known` : ''}.`);
        const alone = second ? f.rows.filter((r) => r.nodes && r.nodes.length < 2).length : 0;
        human(`  ${f.count.done} of ${f.rows.length} done, ${f.left} left, ${f.changesLeft} changes to go${f.changesUnknown ? `, and ${f.changesUnknown} accounts whose next change is not known` : ''}${givenUp.length ? `, ${givenUp.length} given up and not counted` : ''}${alone ? `; ${alone} ${alone > 1 ? 'rest' : 'rests'} on the word of one Accumulate node alone` : ''}. The files are in ${opts.dir}.${notKernels ? ` ${notKernels} entries of the list are no kernel account by its own verdict and were not looked at; fleet.json names them (notLookedAt).` : ''}`);
      }
      if (f.count.unread > 0) {
        throw new CliError(`${f.count.unread} of ${f.rows.length} accounts could not be read, so nobody can say yet who is left. Everything else is in ${JSON.stringify(join(opts.dir, 'fleet.json'))}.`, 'KERNEL_FLEET_UNREAD', EXIT.FAILED, false,
          { count: f.count, pairs: f.pairs, short: f.short, toRemove: f.toRemove, unread: f.rows.filter((r) => r.state === 'unread').map((r) => ({ chainId: r.chainId, kernel: r.kernel, code: r.code, why: r.say[0] })) });
      }
      // An account on Midnight is moved in another way, and says nothing against this list.
      const refused = f.rows.filter((r) => r.state === 'refused' && r.code !== 'KERNEL_FLEET_MIDNIGHT');
      if (refused.length > 0) {
        throw new CliError(`${refused.length} of ${f.rows.length} accounts cannot be moved as they are, each for its own reason. Everything is in ${JSON.stringify(join(opts.dir, 'fleet.json'))}.`, 'KERNEL_FLEET_REFUSED', EXIT.FAILED, false,
          { count: f.count, pairs: f.pairs, short: f.short, toRemove: f.toRemove, refused: refused.map((r) => ({ chainId: r.chainId, kernel: r.kernel, code: r.code, why: r.say[0] })) });
      }
      printOutput({ ...f, notKernels, notLookedAt, givenUp, dir: opts.dir, files } as unknown as Record<string, unknown>, { machineOnly: true });
    });

  signs(kernel
    .command('send')
    .description('Sign and send a change of who controls a kernel account (a CONTROL intent of `kernel build`): reviewed against the release list, shown in plain words, and signed after a yes')
    .argument('<intent>', 'Intent JSON file, as `kernel build` writes it')
    .requiredOption('--release <file>', 'The release list you trust: a change to a verifier that is not on it is refused')
    .requiredOption('--key-page <url>', 'The page your key is on, of a key book that holds the control account, e.g. acc://org.acme/control-book/1')
    .requiredOption('--sign-with <key>', 'Local key on that page')
    .option(...ACCEPT_VOIDS_OPTION)
    .option('--rpc <chainId=url>', 'A node you trust for one chain: the kernel itself then says which accounts it obeys, which verifiers it has, and whether another change has run since; repeat per chain', collect, [])
    .option('--context <file>', 'Review context JSON (currentVerifiers, pendingControlIntents, authorities, kernelHasCode)'))
    .action(async (file: string, opts: { release: string; keyPage: string; signWith: string; rpc: string[]; context?: string; acceptUnlistedVoids?: boolean } & SignFlags) => {
      const raw = readJson(file, 'intent') as Record<string, unknown>;
      const review = reviewContext(opts);
      // The window is judged by the clock of this computer, whatever the file says: a signature given after its end is lost.
      delete review.now;
      const intent = kernelIntentFromJson(raw.intent && typeof raw.intent === 'object' ? raw.intent : raw);
      if (intent.kind !== 'control') throw new UsageError('This is a payment. `certen send` and `certen call` sign those; `kernel send` signs a change of who controls a kernel account.', 'INVALID_ARGUMENT');
      const { authorities } = await readKernelAccountAuthorities(intent.account, { rpc: parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC });
      review.accountAuthorities = authorities;
      // What the node says goes before what a file says.
      if (intent.legs.some((l) => l.ops?.some((o) => o.kind === 1 || o.kind === 2))) {
        const rpcs = urlsByChain(opts.rpc, '--rpc');
        const without = intent.legs.map((l) => l.chainId.toString()).filter((id) => !rpcs[id]);
        // A node for another chain would be asked nothing, and the kernel would seem to have been asked.
        if (opts.rpc.length && without.length) throw new UsageError(`--rpc names no node for chain ${without.join(', ')}, where this change runs, so the kernel there cannot be asked. Give --rpc ${without[0]}=<url>.`, 'INVALID_ARGUMENT');
        delete review.paymentPartition;
        Object.assign(review, await readKernelChangeFacts({
          intent, paymentAccount: review.paymentAccount, accumulateRpc: parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC,
          evm: kernelEvmReaderFromRpc(rpcs), hasNode: (id) => rpcs[id.toString()] !== undefined,
        }));
      }
      const before = reviewKernelIntent(intent, review);
      if (kernelReviewRefuses(before)) { renderFindings(before); refuse(before); }

      const signer = await resolveSigner(opts.signWith);
      const prompter = commandPrompter();
      const done = await writeKernelIntent(await getClient(), {
        // `kernelIntentFromJson` took an account URL and nothing else; its identity is the part before the first name.
        intent, identity: /^acc:\/\/[^/]+/i.exec(intent.account)![0], page: opts.keyPage, signer, review,
        beforeSign: async ({ text, findings }) => {
          const lines = [
            `This will be signed: a change of who controls a kernel account, written to ${intent.account}`, ...text.map((l) => `  ${l}`),
            `It is held by ${authorities.filter((x) => !x.disabled).map((x) => x.url).join(', ')}, and runs only when each has signed.`,
            `With this key: ${signer.publicKey} on ${opts.keyPage}`, ...findings.map((f) => `${f.rule}: ${f.message}`),
          ];
          hint(['', ...lines, ''].map((l) => `  ${l}`));
          if (!(await confirmed(opts.yes === true, { text: lines.join('\n'), changes: text, findings }, 'Sign this?', prompter))) throw signingDeclined();
          return true;
        },
        beforeVoids: askBeforeVoids(opts.yes === true, prompter, opts.acceptUnlistedVoids === true),
      });
      if (!isJsonMode()) human('  Signed and sent. If its key book needs more signatures, it waits for them: certen pending list.');
      printOutput({ account: intent.account, changes: describeKernelControl(intent, review.release), ...done } as unknown as Record<string, unknown>);
    });

  kernel
    .command('review')
    .description('Review a kernel intent as a signing tool must before "sign" (INTENT_WIRE section 5)')
    .argument('<intent>', 'Intent JSON file: as `kernel build` writes it, or { account, items, header?, writeToState? }')
    .option('--release <file>', 'The release list (per chain: verifiers {address, codeHash, name}; kernelCreationHash)')
    .option('--context <file>', 'Review context JSON (currentVerifiers, pendingControlIntents, authorities, kernelHasCode)')
    .option(...PARTITION_OPTION)
    .option('--rpc <chainId=url>', 'For a change of verifiers: a node you trust for one chain, which then says which verifiers the account has; repeat per chain', collect, [])
    .option(...LEVEL_NODE_OPTION)
    .option('--now <seconds>', 'Judge the window at this Unix time instead of now')
    .action(async (file: string, opts: { rpc: string[]; release?: string; context?: string; now?: string; partition?: string; accumulateRpc?: string }) => {
      const raw = readJson(file, 'intent') as Record<string, unknown>;
      let intent;
      try {
        intent = kernelIntentFromJson(raw.intent && typeof raw.intent === 'object' ? raw.intent : raw);
      } catch (e) {
        if (e instanceof CertenError) {
          const findings: KernelReviewFinding[] = [{ rule: 'index_rules', level: 'refuse', message: e.message }];
          renderFindings(findings);
          refuse(findings);
        }
        throw e;
      }
      const findings = reviewKernelIntent(intent, await withChangeFacts(intent, reviewContext(opts), urlsByChain(opts.rpc, '--rpc'), opts.accumulateRpc));
      renderFindings(findings);
      if (kernelReviewRefuses(findings)) refuse(findings);
      printOutput({ findings, refused: false }, { machineOnly: true });
    });
}
