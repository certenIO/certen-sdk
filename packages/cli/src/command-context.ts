import { payingAccount, type CertenClient, type Identity } from '@certen.io/sdk';
import { CliError, UsageError, EXIT } from './errors.js';
import { printable } from './gateway-text.js';
import { normalizeChain } from './chains.js';
import { keyExists } from './keystore.js';
import {
  echoFromContext, requireIdentity, type Resolved, type ResolvedContext,
} from './context.js';
import { resolveIdentityRef, type ResolvedIdentity } from './identity-ref.js';
import { chainArg, uuidArg } from './next-step.js';

/**
 * What nearly every command does with the context, in one place: resolve the identity, say where it came from, and when a value
 * that came from context turns out wrong, blame the context rather than the command line.
 */

const BLAMED = new Set([
  'INVALID_IDENTITY_REF', 'UNKNOWN_IDENTITY_ALIAS', 'AMBIGUOUS_IDENTITY', 'IDENTITY_NOT_FOUND', 'IDENTITY_ID_UNRESOLVED',
]);

/**
 * An identity value from context that no longer resolves (a profile naming an alias that was since retired) must not read as if
 * the person had just typed it. The error says where it came from and how to change it.
 */
function blame(err: unknown, source: Resolved): unknown {
  if (source.source === 'flag' || !(err instanceof UsageError) || !BLAMED.has(err.code)) return err;
  return new UsageError(
    `${err.message} (This identity came from ${source.detail}. Pass --identity to use another, or change it with: certen use identity <ref>)`,
    err.code,
  );
}

/**
 * The identity a command acts as: the flag, or the context's, resolved to the form(s) the command needs.
 *
 * `need` says which: `id` for a UUID route, `adi` for the governance route, `any` for a route that takes either. Only what is asked
 * for is looked up, so a command that needs the ADI and has it recorded makes no request. The value is echoed on stderr unless the
 * person typed it, AFTER it resolves, so the echo can show the ADI a person recognises rather than the UUID stored in the profile.
 */
export async function resolveCommandIdentity(
  ctx: ResolvedContext,
  client: Pick<CertenClient, 'identity' | 'portfolio'> | undefined,
  need: 'id' | 'adi' | 'any',
  flag = '--identity',
): Promise<ResolvedIdentity> {
  const wanted = requireIdentity(ctx, flag);
  let resolved: ResolvedIdentity;
  try {
    resolved = await resolveIdentityRef(wanted.value, { client, need });
  } catch (err) {
    throw blame(err, wanted);
  }
  echoFromContext('identity', wanted, resolved.adi_url ?? resolved.id);
  return resolved;
}

/**
 * A signing key that came from the environment or a profile must still be a key on this machine. A profile naming a key that was since
 * deleted must not read as if the person had just typed it, so the error says where the name came from and how to change it.
 */
export function assertContextKeyExists(key: Resolved): void {
  if (key.source === 'flag' || keyExists(key.value)) return;
  throw new UsageError(
    `There is no signing key named "${key.value}" on this machine (it came from ${key.detail}). `
    + 'Pass --sign-with <key>, or choose another with: certen use key <name>. Yours: certen keys list',
    'UNKNOWN_KEY',
  );
}

/** The abstract account an identity has on a chain, from whichever spelling of `chain_id` the gateway used. */
export function abstractAccountFor(identity: Identity, chain: string): string | undefined {
  const want = normalizeChain(chain);
  return (identity.chain_accounts ?? [])
    .find((account) => normalizeChain(account.chain_id) === want && account.address)?.address;
}

/** `--execution kernel`, as the commands that ask about a payment take it. */
export const EXECUTION_HELP = 'kernel: the identity\'s kernel account (default: where it is the only one that can pay)';

/**
 * The kernel account that pays on a chain, by the rule of `status` and `send`. Undefined where an abstract account pays; `none` where the gateway takes payments only from kernel accounts and the identity has none there.
 * The registry is asked only where it decides. One that cannot be read says nothing: then the abstract account is meant, as it was.
 */
export async function kernelThatPays(
  client: Pick<CertenClient, 'chains'>, identity: Pick<Identity, 'chain_accounts' | 'kernels'>, chain: string, execution?: 'kernel',
): Promise<{ address: string; account: string } | 'none' | undefined> {
  const alone = payingAccount(identity, chain, { execution: execution ?? 'auto' });
  const registry = alone.byKernel || !alone.account ? undefined : await client.chains.list().catch(() => undefined);
  const { byKernel, kernel } = registry ? payingAccount(identity, chain, { execution: 'auto', registry }) : alone;
  if (!byKernel) return undefined;
  if (!kernel) return 'none';
  if (kernel.state !== 'deployed' || !kernel.address) {
    const said = `This identity's kernel account on ${chain} is ${printable(kernel.state, 40)}${kernel.reason ? ` (${printable(kernel.reason, 200)})` : ''}, so it can neither hold nor pay anything yet.`;
    const next = `certen status --chain ${chainArg(chain)}`;
    if (kernel.state === 'failed') throw new CliError(said, 'KERNEL_ACCOUNT_FAILED', EXIT.FAILED, false, undefined, next);
    throw new CliError(said, 'KERNEL_ACCOUNT_PENDING', EXIT.FAILED, true, undefined, next);
  }
  return { address: kernel.address, account: kernel.account };
}

/**
 * What to say, and the next command, where an identity has no abstract account on a chain. An account linked with `identity link-chain` is in the format of before
 * 2026-12-26: a gateway that takes payments only from kernel accounts refuses it, so there the fix is the kernel account. `old` is what the command says else, and
 * `withKernel` what its question comes to for an identity that has one.
 */
export async function noAbstractAccount(
  client: Pick<CertenClient, 'chains'>,
  identity: Pick<Identity, 'id' | 'adi_url' | 'kernels'>,
  chain: string,
  old: string,
  withKernel?: (address: string) => { message: string; next: string },
): Promise<{ message: string | string[]; next: string }> {
  const kernel = (identity.kernels ?? []).find((k) => normalizeChain(k.chain) === chain && k.state === 'deployed' && k.address);
  if (kernel && withKernel) return withKernel(kernel.address!);
  const open = `certen kernel create ${uuidArg(identity.id)} --chain ${chainArg(chain)} --sign-with <key> --control-sign-with <key> --control-key <key>`;
  // A registry that cannot be read says nothing: then both ways are named.
  const required = await client.chains.list().then((r) => r.chains.find((c) => normalizeChain(c.id) === chain)?.kernel?.required, () => undefined);
  if (required) return { message: [`Identity ${identity.adi_url} has no account on ${chain}, and this gateway takes payments there only from kernel accounts. Open one:`, `  ${open}`], next: open };
  const link = `certen identity link-chain ${uuidArg(identity.id)} --chain ${chainArg(chain)}`;
  return { message: [`${old} Link the chain: ${link}`, `Where the gateway takes only kernel accounts (the hosted one), open one instead: ${open}`], next: link };
}
