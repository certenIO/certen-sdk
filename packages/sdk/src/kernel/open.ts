/**
 * From an identity to kernel accounts that can pay, in one call: the control account's own key book, the two data accounts, the first entry of each,
 * the contract on each chain, and who pays. Every step looks first at what is there, so the same call after any stop goes on from it.
 */
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import { payerScopeMissing } from '../resources/kernel-accounts.js';
import { checkParameters, type ParameterTable } from '../parameters.js';
import { asOneWrite, type Left } from '../send-state.js';
import type { IdentityKernel, KernelOrderCheck } from '../types.js';
import type { KernelSigner } from './control.js';
import { checkKernelWarmUpSigners, kernelAccountUrls, kernelSetupPlan, setupKernelAccounts, warmUpKernelAccounts, type KernelSetupParams } from './setup.js';
import { approveKernelPlan, planNode } from './signing-plan.js';
import { KERNEL_PARTITION_DIFFERS, samePartition } from './partition.js';
import { readKernelPartitions } from './context.js';
import { GOES_ON } from './setup-steps.js';

export interface OpenKernelAccountsParams extends Pick<KernelSetupParams, 'controlKeys' | 'controlThreshold' | 'controlBook' | 'controlSigners' | 'moreSigners' | 'sponsorKeyHashes' | 'fetch' | 'accumulateRpc' | 'beforeSign'> {
  identityId: string;
  /** Chain names, e.g. `['base-sepolia']`. */
  chains: string[];
  /** A key on the identity's key page. Not needed for an identity whose key CERTEN keeps, except to register. */
  signer: KernelSigner;
  /** Data account names under the identity. Default `kernel` and `control`. */
  account?: string;
  control?: string;
  /** Ask that this organization pays for the accounts. Default true; needs `billing:read` and `kernel:write` (or `billing:write`), and says so before anything is signed or ordered. */
  register?: boolean;
  /** Default 30 minutes. After it the result says how far each chain has come; the same call goes on from there. */
  timeoutMs?: number;
  pollMs?: number;
  onStep?: (text: string) => void;
}

const OPEN_TABLE: ParameterTable<OpenKernelAccountsParams> = {
  identityId: 0, chains: 0, signer: 0, account: 0, control: 0, register: 0, timeoutMs: 0, pollMs: 0, onStep: 0,
  controlKeys: 2, controlThreshold: 2, controlBook: 0, controlSigners: 0, moreSigners: 0, sponsorKeyHashes: 0, fetch: 0, accumulateRpc: 0, beforeSign: 2,
};

/** Is this account in the list of those paid for? By its whole address: on a Midnight network `kernel` is only the last 20 bytes of it. */
export function kernelAccountPaid(list: readonly { chain_id: number; kernel: string; address?: string | null }[], k: { chain_id: number; address?: string | null }): boolean {
  return !!k.address && list.some((x) => x.chain_id === k.chain_id && (x.address ?? x.kernel).toLowerCase() === k.address!.toLowerCase());
}

export interface OpenedKernelAccount extends IdentityKernel {
  registered: boolean;
}

/** What the gateway answers while an account that was just created is not there yet. */
/** The order could not be judged: something could not be read. */
const UNDECIDED = ['KERNEL_CHAIN_UNREADABLE', 'ACCOUNT_UNREADABLE'];
const NOT_YET = ['ACCOUNT_UNREADABLE', 'KERNEL_ACCOUNTS_NOT_READY'];

export function openKernelAccounts(client: CertenClient, p: OpenKernelAccountsParams): Promise<OpenedKernelAccount[]> {
  return asOneWrite((left) => openKernelAccountsSteps(client, p, left), GOES_ON);
}
async function openKernelAccountsSteps(client: CertenClient, p: OpenKernelAccountsParams, left: Left): Promise<OpenedKernelAccount[]> {
  checkParameters('an opening of kernel accounts', p, OPEN_TABLE);
  const until = Date.now() + (p.timeoutMs ?? 30 * 60_000);
  const step = p.onStep ?? (() => undefined);
  const sleep = () => new Promise((r) => { setTimeout(r, p.pollMs ?? 10_000); });
  if (p.chains.length === 0) throw new CertenError('certen: name at least one chain', 0, 'INVALID_ARGUMENT');
  const look = () => client.identity.get(p.identityId, { include: [] });

  const identity = await look();
  const page = identity.key_page_url;
  if (identity.status !== 'active' || !page) throw new CertenError(`certen: the identity is ${identity.status}; kernel accounts come after it is active`, 0, 'IDENTITY_NOT_ACTIVE');
  const { identityId: _id, chains: _chains, account: _account, register: _register, beforeSign, ...rest } = p;
  const setup = { ...rest, identity: identity.adi_url.toLowerCase(), page: page.toLowerCase(), principal: p.account ?? 'kernel', control: p.control ?? 'control' };

  // Who pays is said last, when the accounts were ordered and paid for. So a key that may not say it stops here.
  const payer = async () => (p.register === false ? [] : (await client.kernelAccounts.list()).data);
  const urls = kernelAccountUrls(setup);
  let registers: string[] = [];
  if (p.register !== false) {
    const may = (await client.me()).scopes as unknown;
    if (!Array.isArray(may)) throw new CertenError('certen: the gateway did not say what this API key may do (`scopes` of GET /v1/me), so whether it may register the accounts is not known. Nothing was signed or ordered.', 0, 'KERNEL_PAYER_SCOPE_UNKNOWN');
    const has = (...any: string[]) => ['*', ...any].some((x) => may.includes(x)), left = 'Nothing was signed, ordered or paid.';
    if (!has('billing:read')) throw payerScopeMissing('billing:read', left);
    const theirs = await payer();
    registers = p.chains.filter((chain) => !identity.kernels?.some((k) => k.chain === chain && k.account === urls.account && k.control === urls.control && kernelAccountPaid(theirs, k)));
    if (registers.length > 0 && !has('kernel:write', 'billing:write')) throw payerScopeMissing('kernel:write', left);
  }

  // Before anything is signed: would the gateway take the order of each chain? It answers the order's own refusals that do not rest on the two
  // accounts, by their codes, and holds nothing. The accounts themselves are held to the gateway's rules by the set-up, before its first signature.
  const checked = new Map<string, KernelOrderCheck>();
  for (const chain of p.chains) {
    try { checked.set(chain, await client.identity.checkKernel(p.identityId, { chain, ...urls })); } catch (e) {
      if (e instanceof CertenError) {
        // A rule the gateway could not decide (a chain or Accumulate it could not read) is no refusal of the order: it cannot be ordered yet.
        const open = (e.body as { not_checked?: { rule?: unknown }[] } | undefined)?.not_checked?.map((u) => String(u.rule));
        const said = UNDECIDED.includes(e.code)
          ? `certen: the kernel account on ${chain} cannot be ordered yet: the gateway could not decide ${open?.length ? open.join(', ') : 'every rule of the order'}. Nothing was signed; ask again later: ${e.message}`
          : `certen: the kernel account on ${chain} would not be ordered, so nothing was signed: ${e.message}`;
        throw new CertenError(said, e.status, e.code, { ...(e.requestId ? { requestId: e.requestId } : {}), details: e.details, body: e.body });
      }
      throw e;
    }
  }
  // Both accounts on one partition, as an account of the identity is; and the verifiers of a new account read the partition that the gateway names. For an identity on another one the account would take money and never pay.
  const { partition: home } = await readKernelPartitions(urls, { node: planNode(setup) });
  for (const [chain, c] of checked) {
    if (!samePartition(String(c.partition), home)) {
      throw new CertenError(`certen: the kernel account on ${chain} would trust verifiers for partition ${JSON.stringify(c.partition)}, but ${setup.identity} is on ${home}, so it could never pay. Nothing was signed.`, 0, KERNEL_PARTITION_DIFFERS);
    }
  }
  await checkKernelWarmUpSigners(client, setup);
  if (beforeSign) {
    // Asked once, for all of it: the set-up, the first entries, and that this organisation pays.
    await approveKernelPlan(beforeSign, () => kernelSetupPlan(client, setup, 'all', registers));
  }
  const accounts = await setupKernelAccounts(client, setup);
  for (const a of accounts) {
    if (a.state === 'exists') step(`${a.url}: there already`);
    else left({ request: 'POST /v1/governance', kind: 'record', id: a.url });
  }
  const [account, control] = accounts.map((a) => a.url) as [string, string];
  // Before the order: the gateway makes no contract for accounts without an entry, because the first entry of an account cannot be proven.
  const wrote = await warmUpKernelAccounts(client, { ...setup, timeoutMs: Math.max(0, until - Date.now()) });
  for (const url of wrote) left({ request: 'POST /v1/governance', kind: 'record', id: url });
  const fresh = wrote.length > 0 || accounts.some((a) => a.state === 'created');

  const ordered: IdentityKernel[] = [];
  for (const chain of p.chains) {
    for (;;) {
      try {
        let k: IdentityKernel;
        try { k = await client.identity.createKernel(p.identityId, { chain, account, control }); } catch (e) {
          // It was asked before the set-up. A light client can grow older than allowed while the accounts are set up; that is said in these words.
          if (e instanceof CertenError && e.code === 'KERNEL_LIGHT_CLIENT_OLD') {
            const head = checked.get(chain)?.light_client_head;
            throw new CertenError(`certen: the light client on ${chain} was ${head ? `${Math.floor((Date.now() / 1000 - head) / 3600)} hours` : 'too'} old at the order, `
              + `though it was young enough when it was asked before the set-up. Your two accounts are set up and stay under your keys; order again once CERTEN has `
              + `brought the light client up to date (openKernelAccounts again does only what is left). ${e.message}`, e.status, e.code, { ...(e.requestId ? { requestId: e.requestId } : {}), details: e.details, body: e.body });
          }
          throw e;
        }
        step(`${chain}: ${k.state}`);
        ordered.push(k);
        left({ request: 'POST /v1/identity/{id}/kernels', kind: 'identity', id: p.identityId });
        break;
      } catch (e) {
        if (!(fresh && e instanceof CertenError && NOT_YET.includes(String(e.code)) && Date.now() < until)) throw e;
        await sleep();
      }
    }
  }

  const paid = await payer();
  const registered = (k: IdentityKernel, list: typeof paid) => kernelAccountPaid(list, k);

  const mine = (all: IdentityKernel[] | undefined) => ordered.map((o) => all?.find((k) => k.chain_id === o.chain_id && k.account === account && k.control === control) ?? o);
  let now = mine((await look()).kernels);
  while (now.some((k) => k.state !== 'deployed' && k.state !== 'failed') && Date.now() < until) {
    await sleep();
    now = mine((await look()).kernels);
  }

  const out: OpenedKernelAccount[] = [];
  for (const k of now) {
    let done = registered(k, paid);
    if (!done && p.register !== false && k.state === 'deployed' && k.address) {
      for (let waits = false; ;) {
        try {
          await client.kernelAccounts.register({
            chainId: k.chain_id, kernel: k.address, keyPage: page, principal: account, control, publicKey: p.signer.publicKey, sign: (h) => p.signer.sign(h),
          });
          break;
        } catch (e) {
          // The gateway takes the account from the list of checked ones, which names a new one some minutes after its deployment.
          if (!(e instanceof CertenError && e.code === 'KERNEL_NOT_LISTED' && Date.now() < until)) throw e;
          if (!waits) step(`${k.chain}: deployed; waiting until the list of checked accounts names it`);
          waits = true;
          await sleep();
        }
      }
      left({ request: 'POST /v1/kernel-accounts', kind: 'record', id: k.address });
      done = true;
    }
    step(`${k.chain}: ${k.state}${k.address ? ` at ${k.address}` : ''}${done ? ', registered' : ''}${k.reason ? `, ${k.reason}` : ''}`);
    out.push({ ...k, registered: done });
  }
  return out;
}
