/**
 * From an identity to kernel accounts that can pay, in one call: the control account's own key book, the two data accounts, the first entry of each,
 * the contract on each chain, and who pays. Every step looks first at what is there, so the same call after any stop goes on from it.
 */
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import type { IdentityKernel } from '../types.js';
import type { KernelSigner } from './control.js';
import { checkKernelWarmUpSigners, setupKernelAccounts, warmUpKernelAccounts, type KernelSetupParams } from './setup.js';

export interface OpenKernelAccountsParams extends Pick<KernelSetupParams, 'controlKeys' | 'controlThreshold' | 'controlBook' | 'controlSigners' | 'moreSigners' | 'sponsorKeyHashes' | 'fetch'> {
  identityId: string;
  /** Chain names, e.g. `['base-sepolia']`. */
  chains: string[];
  /** A key on the identity's key page. Not needed for an identity whose key CERTEN keeps, except to register. */
  signer: KernelSigner;
  /** Data account names under the identity. Default `kernel` and `control`. */
  account?: string;
  control?: string;
  /** The Accumulate node that says what is there. Default: the one GET /v1/chains names. */
  accumulateRpc?: string;
  /** Ask that this organization pays for the accounts. Default true; needs `billing:read` and `billing:write`. */
  register?: boolean;
  /** Default 30 minutes. After it the result says how far each chain has come; the same call goes on from there. */
  timeoutMs?: number;
  pollMs?: number;
  onStep?: (text: string) => void;
}

/** Is this account in the list of those paid for? By its whole address: on a Midnight network `kernel` is only the last 20 bytes of it. */
export function kernelAccountPaid(list: readonly { chain_id: number; kernel: string; address?: string | null }[], k: { chain_id: number; address?: string | null }): boolean {
  return !!k.address && list.some((x) => x.chain_id === k.chain_id && (x.address ?? x.kernel).toLowerCase() === k.address!.toLowerCase());
}

export interface OpenedKernelAccount extends IdentityKernel {
  registered: boolean;
}

/** What the gateway answers while an account that was just created is not there yet. */
const NOT_YET = ['ACCOUNT_UNREADABLE', 'KERNEL_ACCOUNTS_NOT_READY'];

export async function openKernelAccounts(client: CertenClient, p: OpenKernelAccountsParams): Promise<OpenedKernelAccount[]> {
  const until = Date.now() + (p.timeoutMs ?? 30 * 60_000);
  const step = p.onStep ?? (() => undefined);
  const sleep = () => new Promise((r) => { setTimeout(r, p.pollMs ?? 10_000); });
  if (p.chains.length === 0) throw new CertenError('certen: name at least one chain', 0, 'INVALID_ARGUMENT');
  const look = () => client.identity.get(p.identityId, { include: [] });

  const identity = await look();
  const page = identity.key_page_url;
  if (identity.status !== 'active' || !page) throw new CertenError(`certen: the identity is ${identity.status}; kernel accounts come after it is active`, 0, 'IDENTITY_NOT_ACTIVE');
  const { identityId: _id, chains: _chains, account: _account, register: _register, ...rest } = p;
  const setup = { ...rest, identity: identity.adi_url.toLowerCase(), page: page.toLowerCase(), principal: p.account ?? 'kernel', control: p.control ?? 'control' };

  await checkKernelWarmUpSigners(client, setup);
  const accounts = await setupKernelAccounts(client, setup);
  for (const a of accounts) if (a.state === 'exists') step(`${a.url}: there already`);
  const [account, control] = accounts.map((a) => a.url) as [string, string];
  // Before the order: the gateway makes no contract for accounts without an entry, because the first entry of an account cannot be proven.
  const wrote = await warmUpKernelAccounts(client, { ...setup, timeoutMs: Math.max(0, until - Date.now()) });
  const fresh = wrote.length > 0 || accounts.some((a) => a.state === 'created');

  const ordered: IdentityKernel[] = [];
  for (const chain of p.chains) {
    for (;;) {
      try {
        const k = await client.identity.createKernel(p.identityId, { chain, account, control });
        step(`${chain}: ${k.state}`);
        ordered.push(k);
        break;
      } catch (e) {
        if (!(fresh && e instanceof CertenError && NOT_YET.includes(String(e.code)) && Date.now() < until)) throw e;
        await sleep();
      }
    }
  }

  const payer = async () => (p.register === false ? [] : (await client.kernelAccounts.list()).data);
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
      await client.kernelAccounts.register({
        chainId: k.chain_id, kernel: k.address, keyPage: page, principal: account, control, publicKey: p.signer.publicKey, sign: (h) => p.signer.sign(h),
      });
      done = true;
    }
    step(`${k.chain}: ${k.state}${k.address ? ` at ${k.address}` : ''}${done ? ', registered' : ''}${k.reason ? `, ${k.reason}` : ''}`);
    out.push({ ...k, registered: done });
  }
  return out;
}
