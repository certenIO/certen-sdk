/**
 * Kernel data accounts with their OWN authority (Node entry: signing needs the signing check, which needs proof-verify).
 *
 * Verifier A (the ZK light client) sets OWN_AUTHORITY only for a data account whose own authority list has an enabled entry
 * (accumulate-zk-lightclient `spec/STATEMENTS.md` 14.2 K-1; `docs/INTEGRATION.md` 4.1 and REMAINING T-1). An account created without
 * authorities inherits its identity's, and A then refuses every intent written to it, for good. The Kermit driver of that repository
 * (`tools/kermit/driver/main.go`, `setup`) creates the test kernel account as `CreateDataAccount(adi, "kernel").WithAuthority(adi, "book")`,
 * then makes one warm-up write so the account has a main-chain entry in an earlier block than the first intent (K-2).
 *
 * The same steps through the gateway's two-phase governance route, signed by the identity's own key page:
 *
 * 1. `create_data_account` for the principal account (and the control account, when named). The transaction the gateway returns is
 *    rebuilt and must carry EXACTLY the authority list `[<identity>/<book>]` in its body (proof-verify `checkDataOperation`): a
 *    `CreateDataAccount` with no authorities (inherited) or any other list is never signed.
 * 2. One warm-up `write_data` per account (`warmUpKernelAccount`, as the driver does), sent once the creation has executed: a one-item
 *    entry that is not a kernel index. It is a separate call because the account must exist before the gateway can prepare a write to it,
 *    and because a warm-up and an intent must never share a block (K-2: two writes in one block both lose OWN_AUTHORITY).
 *
 * An account that already exists is not created again. With `accumulateRpc` its own authority list is read and judged; an account that
 * inherits is refused (`KERNEL_AUTHORITY_REFUSED`) with the remedy (`add_authority` with `account_url` the data account). Without it the
 * result says `ownAuthority: 'unchecked'`.
 *
 * Not decidable here: the kernel's tool rule that the control account's authorities differ from the principal's. The gateway's
 * create_data_account always names the identity's own book, so both accounts start with the same list; `reviewKernelIntent` warns
 * (`control_authorities_equal`) on every control intent until the owner changes one of them.
 */
import type { CertenClient } from '../client.js';
import { CertenError } from '../errors.js';
import { checkGovernanceSigning, type ExpectedOperation } from '../signing-check.js';
import type { PrincipalSigner } from '../principal-entries.js';
import { bytesToHex, utf8 } from '../bytes.js';
import { kernelFail, kernelUrlProblem } from './wire.js';
import { KERNEL_AUTHORITY_REFUSED, kernelNetworkHostProblem, kernelOwnAuthorityProblem, readKernelAccountAuthorities } from './lightclient.js';

/** A refusal of planKernelAccounts' inputs. */
export const KERNEL_ACCOUNT_PLAN_INVALID = 'KERNEL_ACCOUNT_PLAN_INVALID';
/** The single item of the warm-up entry. Not a kernel index, not 64 bytes, not four items (validators' CERTEN_INTENT recogniser). */
export const KERNEL_WARM_UP_ITEM = 'CERTEN kernel account warm-up';

export interface KernelAccountPlanParams {
  /** The identity (ADI), e.g. `acc://harbor.acme`. */
  identity: string;
  /** The signing key page, e.g. `acc://harbor.acme/book/1`; its book becomes the accounts' own authority. */
  page: string;
  /** The principal data account: a name under the identity or its full URL. Default `kernel`. */
  principal?: string;
  /** The control data account (name or URL), or null for none. Default none. */
  control?: string | null;
  /** Plan one warm-up write per account (default true); sent by warmUpKernelAccount. */
  warmUp?: boolean;
}

export interface KernelAccountPlanned {
  role: 'principal' | 'control';
  url: string;
  /** What is sent to the gateway. */
  operation: { type: 'create_data_account'; account_url: string };
  /** What the returned transaction must be, exactly: its own authority list names the book. */
  expected: { type: 'create_data_account'; account_url: string; authorities: [string] };
  warmUp?: { type: 'write_data'; account_url: string; entries: [string] };
}

export interface KernelAccountPlan {
  identity: string;
  book: string;
  page: string;
  accounts: KernelAccountPlanned[];
}

const planFail = (m: string): never => kernelFail(KERNEL_ACCOUNT_PLAN_INVALID, m);

/** The operations that set up a kernel's data accounts with their own authority. No network; refuses anything A could never prove. */
export function planKernelAccounts(p: KernelAccountPlanParams): KernelAccountPlan {
  const identity = String(p?.identity ?? '');
  if (!/^acc:\/\/[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.acme$/.test(identity)) planFail(`identity ${JSON.stringify(identity)} is not a lower-case ADI URL (acc://<name>.acme)`);
  const page = String(p.page ?? '');
  const m = /^(acc:\/\/[^/]+\/[a-z0-9][a-z0-9._-]*)\/([1-9][0-9]*)$/.exec(page);
  if (!m || !page.startsWith(identity + '/')) planFail(`page ${JSON.stringify(page)} is not a key page of ${identity} (acc://<adi>/<book>/<n>, lower case)`);
  const book = m![1]!;
  const host = kernelNetworkHostProblem(identity);
  if (host) planFail(host);
  const urlOf = (name: string, role: string): string => {
    const u = name.startsWith('acc://') ? name : `${identity}/${name}`;
    const g = kernelUrlProblem(u);
    if (g) planFail(`the ${role} account ${JSON.stringify(u)} is not in the kernel grammar (A sets no KERNEL_URL for it): ${g}`);
    if (!u.startsWith(identity + '/') || u.slice(identity.length + 1).includes('/')) planFail(`the ${role} account ${u} must be a direct child of ${identity}`);
    if (u === book) planFail(`the ${role} account cannot be the key book`);
    return u;
  };
  const warm = p.warmUp !== false;
  const make = (role: 'principal' | 'control', url: string): KernelAccountPlanned => ({
    role, url,
    operation: { type: 'create_data_account', account_url: url },
    expected: { type: 'create_data_account', account_url: url, authorities: [book] },
    ...(warm ? { warmUp: { type: 'write_data' as const, account_url: url, entries: [bytesToHex(utf8(KERNEL_WARM_UP_ITEM))] as [string] } } : {}),
  });
  const accounts = [make('principal', urlOf(p.principal ?? 'kernel', 'principal'))];
  if (p.control !== undefined && p.control !== null) {
    const c = urlOf(p.control, 'control');
    if (c === accounts[0]!.url) planFail('the control account must differ from the principal account');
    accounts.push(make('control', c));
  }
  return { identity, book, page, accounts };
}

export interface KernelAccountSetupResult {
  role: 'principal' | 'control';
  url: string;
  state: 'created' | 'exists';
  /** `own`: created with the book named, or read with an enabled own entry. `unchecked`: exists, and no node was given to read it. */
  ownAuthority: 'own' | 'unchecked';
  signedBy?: 'principal' | 'provider';
  createTx?: string;
}

async function signed(client: CertenClient, plan: KernelAccountPlan, signer: PrincipalSigner, operation: Record<string, unknown>, expected: Record<string, unknown>): Promise<{ tx?: string; signedBy: 'principal' | 'provider' }> {
  const created = await client.governance.create({ identity: plan.identity, operations: [operation], signerKeyPage: plan.page, signerPublicKey: signer.publicKey });
  if (created.signing_mode === 'provider' || !created.signing_data) return { ...(created.tx_hash ? { tx: created.tx_hash } : {}), signedBy: 'provider' };
  await checkGovernanceSigning(created.signing_data, { adiUrl: plan.identity, operations: [expected as unknown as ExpectedOperation], signerPublicKey: signer.publicKey, signerKeyPage: plan.page });
  const hash = String((created.signing_data as { hash_to_sign?: unknown }).hash_to_sign ?? '');
  const submitted = await client.governance.submitSignature(created.governance_op_id, { signature: signer.sign(hash), publicKey: signer.publicKey });
  const tx = (submitted as { tx_hash?: string }).tx_hash;
  return { ...(tx ? { tx } : {}), signedBy: 'principal' };
}

/**
 * Create the kernel's data accounts with their own authority (see the file comment), signed by the identity's own page.
 * `accumulateRpc` (optional) is used only to read an account that already exists.
 */
export async function setupKernelAccounts(
  client: CertenClient,
  a: KernelAccountPlanParams & { signer: PrincipalSigner; accumulateRpc?: string; fetch?: typeof fetch },
): Promise<KernelAccountSetupResult[]> {
  const plan = planKernelAccounts(a);
  const out: KernelAccountSetupResult[] = [];
  for (const acc of plan.accounts) {
    let created: { tx?: string; signedBy: 'principal' | 'provider' } | undefined;
    try {
      created = await signed(client, plan, a.signer, acc.operation, acc.expected);
    } catch (e) {
      if (!(e instanceof CertenError && e.code === 'DATA_ACCOUNT_EXISTS')) throw e;
    }
    if (!created) {
      if (!a.accumulateRpc) { out.push({ role: acc.role, url: acc.url, state: 'exists', ownAuthority: 'unchecked' }); continue; }
      const r = await readKernelAccountAuthorities(acc.url, { rpc: a.accumulateRpc, ...(a.fetch ? { fetch: a.fetch } : {}) });
      const p = kernelOwnAuthorityProblem(r.authorities);
      if (p) kernelFail(KERNEL_AUTHORITY_REFUSED, `${acc.url} already exists and ${p.replace(/^the account /, 'it ')}. Give it its own: governance add_authority with authority_url ${plan.book} and account_url ${acc.url}`, { account: acc.url, rule: 'K-1' });
      out.push({ role: acc.role, url: acc.url, state: 'exists', ownAuthority: 'own' });
      continue;
    }
    out.push({ role: acc.role, url: acc.url, state: 'created', ownAuthority: 'own', signedBy: created.signedBy, ...(created.tx ? { createTx: created.tx } : {}) });
  }
  return out;
}

/**
 * The warm-up write of one kernel data account (planKernelAccounts' `warmUp` operation), signed by the identity's own page. Send it after
 * the account's creation has executed and before the first intent, never in the same block as an intent.
 */
export async function warmUpKernelAccount(
  client: CertenClient,
  a: Omit<KernelAccountPlanParams, 'control' | 'warmUp'> & { signer: PrincipalSigner },
): Promise<{ url: string; tx?: string; signedBy: 'principal' | 'provider' }> {
  const plan = planKernelAccounts({ identity: a.identity, page: a.page, ...(a.principal !== undefined ? { principal: a.principal } : {}), warmUp: true });
  const acc = plan.accounts[0]!;
  const w = await signed(client, plan, a.signer, acc.warmUp!, acc.warmUp!);
  return { url: acc.url, ...(w.tx ? { tx: w.tx } : {}), signedBy: w.signedBy };
}
