import type { AxiosInstance } from 'axios';
import { utf8, bytesToHex } from '../bytes.js';
import { CertenAuthError, CertenError } from '../errors.js';
import { apiPath } from '../internal.js';
import { isKernelMidnightChain } from '../kernel/midnight.js';
import type { SignFn } from './execute.js';

/** A kernel account this organization pays for. */
export interface KernelAccount {
  id: string;
  chain_id: number;
  /** 20 bytes. On a Midnight network the last 20 of `address`. */
  kernel: string;
  /** On a Midnight network: the account's address, 32 bytes. */
  address?: string;
  /** The Accumulate account whose entries the kernel executes. */
  principal: string;
  /** The Accumulate account whose entries change the kernel's verifiers. */
  control: string;
  created_at: string;
}

/** A registration that is over. The account itself stays as it is, and nobody pays for it until somebody registers it again. */
export interface StoppedKernelAccount extends KernelAccount {
  stopped_at: string;
}

/** The API key may not say who pays for a kernel account, or not read it. */
export const KERNEL_PAYER_SCOPE_MISSING = 'KERNEL_PAYER_SCOPE_MISSING';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `certen login` and the portal give `kernel:write` since the gateway of T-422; a key of before stays without it. */
export const payerScopeMissing = (scope: 'kernel:write' | 'billing:read', left: string, requestId?: string): CertenError => new CertenAuthError(
  `certen: this API key may not ${scope === 'billing:read' ? 'read' : 'say'} which kernel accounts your organization pays for: it lacks the scope ${scope}. ${left} `
  + 'Run `certen login` again, or make a new key in the portal, and use that one: a key of before has not got the scope, and it cannot be added to it.', 403, KERNEL_PAYER_SCOPE_MISSING, requestId ? { requestId } : {});

/** Whether this is the gateway's refusal for a scope that the API key lacks. It answers 403 for other reasons too, a suspended organization for one, and those say their own. */
export const isScopeRefusal = (e: unknown): e is CertenError => e instanceof CertenError && e.status === 403 && e.code === 'FORBIDDEN' && /insufficient scope/i.test(e.message);

/** The gateway's bare 403 for a missing scope, in words that say what to do. Any other error stays what it is. */
async function mayPay<T>(left: string, ask: () => Promise<T>): Promise<T> {
  try { return await ask(); } catch (e) {
    if (isScopeRefusal(e)) throw payerScopeMissing('kernel:write', left, e.requestId);
    throw e;
  }
}

export interface RegisterKernelAccountParams {
  chainId: number;
  /** The account's address: 20 bytes on an EVM chain, 32 on a Midnight network. */
  kernel: string;
  /** The page your key is on; its book may write the kernel's data account. */
  keyPage: string;
  /** The data account it must belong to, when you know it: another one is refused before anything is signed. */
  principal?: string;
  /** The data account that changes its attestors. On a Midnight network it and `principal` are needed: a kernel there holds only their hashes. */
  control?: string;
  publicKey: string;
  /** Receives the hex of the bytes of the text, as every other signer here receives the hex of what it signs. */
  sign: SignFn;
  /** Sees the text before it is signed. Throw, or return `false`, to decline. */
  beforeSign?: (text: string) => boolean | void | Promise<boolean | void>;
}

/**
 * The kernel accounts an organization pays for. CERTEN proves and runs a kernel payment only when somebody pays for the account; which account
 * it is decides who, so registering needs a signature by a key that may write its data account.
 */
export class KernelAccountsResource {
  constructor(private http: AxiosInstance) {}

  /** The 500 newest. Requires `billing:read`. */
  async list(): Promise<{ data: KernelAccount[] }> {
    const { data } = await this.http.get('/v1/kernel-accounts');
    return data;
  }

  /**
   * Register an account: ask for the text, check that it says this and nothing else, sign it, send the signature. Requires `kernel:write` (or `billing:write`).
   * It goes on until `stop()` ends it, also after the API key is revoked.
   *
   * The text must be word for word the known one. It is signed as it is, without a hash, so a text of the gateway's own choosing would be a
   * signature over bytes nobody read. An answer that was lost is not repeated: `list()` says whether it went through.
   */
  async register(p: RegisterKernelAccountParams): Promise<KernelAccount> {
    const midnight = isKernelMidnightChain(p.chainId);
    if (midnight && !(p.principal && p.control)) throw new CertenError('certen: a kernel account on a Midnight network is registered with its two data accounts, principal and control', 0, 'INVALID_ARGUMENT');
    const { data: c } = await mayPay('Nothing was signed.', () => this.http.post('/v1/kernel-accounts/challenge', { chain_id: p.chainId, kernel: p.kernel, key_page: p.keyPage, ...(midnight ? { principal: p.principal, control: p.control } : {}) }));
    const lines = String(c?.message ?? '').split('\n');
    const known: [string, RegExp | string][] = [
      ['CERTEN: pay for this kernel account', ''], ['organisation: ', /^[0-9a-f-]{36}$/], ['chain: ', String(p.chainId)], ['kernel: ', p.kernel.toLowerCase()],
      ['principal: ', p.principal?.toLowerCase() ?? /^acc:\/\/[a-z0-9._/-]{1,255}$/], ...(midnight ? [['control: ', p.control!.toLowerCase()] as [string, string]] : []), ['key page: ', p.keyPage], ['challenge: ', String(c?.id)], ['valid until: ', /^\d{4}-\d\d-\d\dT[\d:.]{8,12}Z$/],
    ];
    const bad = known.findIndex(([head, rest], i) => {
      const line = lines[i] ?? '';
      const value = line.slice(head.length);
      return !line.startsWith(head) || (typeof rest === 'string' ? value !== rest : !rest.test(value));
    });
    if (bad >= 0 || lines.length !== known.length) {
      throw new CertenError(`certen: refusing to sign. The text to sign is not the registration that was asked for (line ${(bad < 0 ? known.length : bad) + 1}). Nothing was signed.`, 0, 'SIGNING_DATA_MISMATCH');
    }
    if (p.beforeSign && (await p.beforeSign(c.message)) === false) throw new CertenError('certen: signing declined by the caller. Nothing was signed.', 0, 'SIGNING_DECLINED');
    const signature = await p.sign(bytesToHex(utf8(c.message)));
    const { data } = await this.http.post('/v1/kernel-accounts', { challenge_id: c.id, public_key: p.publicKey, signature });
    return data;
  }

  /**
   * Stop paying for a kernel account, by the `id` that `list()` names. New payments of it are no longer charged to this organization, and wait until somebody registers it again; what was admitted before is still
   * sent and charged. Needs no key of the account. Safe to repeat. Requires `kernel:write` (or `billing:write`).
   *
   * Revoking the API key that registered an account does not end the paying: after a theft revoke the key first, then list, stop what you do not know, and list again. `KERNEL_REGISTERED_AGAIN` (409): that
   * registration is over, but the organization pays for the account under a newer one, whose id the message names.
   */
  async stop(id: string): Promise<StoppedKernelAccount> {
    if (typeof id !== 'string' || !UUID.test(id)) throw new CertenError('certen: stop() takes the id of a registration, a UUID, as kernelAccounts.list() names it, and not the address of the account. Nothing was sent.', 0, 'INVALID_ARGUMENT');
    const { data } = await mayPay('Nothing was stopped.', () => this.http.delete(apiPath`/v1/kernel-accounts/${id}`));
    return data;
  }
}
