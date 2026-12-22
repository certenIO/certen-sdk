import type { Command } from 'commander';
import type { KernelSetupParams, KernelSigner } from '@certen.io/sdk';
import { UsageError } from './errors.js';
import { getKeyInfo } from './keystore.js';
import { resolveSigner } from './signer.js';

/**
 * The options that name the keys of a kernel account's control key book. There is no default: which keys can change the account, and where they are kept,
 * is the owner's to say. Without them the SDK stops by name (KERNEL_CONTROL_KEYS_MISSING) before anything is signed, and says why there are two books.
 */
export interface ControlFlags { controlKey: string[]; controlSignWith: string[]; controlThreshold?: string; controlBook?: string; alsoSignWith?: string[] }

const collect = (v: string, all: string[]): string[] => [...all, v];

export function withControlOptions(command: Command): Command {
  return command
    .option('--control-sign-with <key>', 'Local key for the control key book that signs now; as many as --control-threshold', collect, [])
    .option('--control-key <key>', 'A further key of the control key book: its public key, or a local key\'s name. Have one more than must sign', collect, [])
    .option('--control-threshold <n>', 'How many control keys must sign (default: 1)')
    .option('--control-book <name>', 'Name of the control key book (default: control-book)');
}

const publicKeyOf = (given: string): string => (/^[0-9a-fA-F]{64}$/.test(given) ? given.toLowerCase() : getKeyInfo(given).publicKey);

export type ControlParams = Pick<KernelSetupParams, 'controlKeys' | 'controlThreshold' | 'controlBook' | 'controlSigners' | 'moreSigners'>;

/** What the options say, with the keys that sign unlocked. */
export async function controlParams(f: ControlFlags): Promise<ControlParams> {
  const threshold = f.controlThreshold === undefined ? undefined : Number(f.controlThreshold);
  if (threshold !== undefined && !(Number.isSafeInteger(threshold) && threshold > 0)) throw new UsageError('--control-threshold takes a whole number of at least 1', 'INVALID_ARGUMENT');
  const open = async (names: string[]): Promise<KernelSigner[]> => {
    const out: KernelSigner[] = [];
    for (const n of names) out.push(await resolveSigner(n));                   // one after the other: each may ask for its passphrase
    return out;
  };
  const named = f.controlKey.map(publicKeyOf);
  const controlSigners = await open(f.controlSignWith);
  // A key may be given both ways; it is one key.
  const controlKeys = [...controlSigners.map((s) => s.publicKey), ...named.filter((k) => !controlSigners.some((s) => s.publicKey.toLowerCase() === k))];
  return {
    ...(controlKeys.length > 0 ? { controlKeys, controlSigners } : {}), ...(threshold !== undefined ? { controlThreshold: threshold } : {}),
    ...(f.controlBook !== undefined ? { controlBook: f.controlBook } : {}), ...(f.alsoSignWith?.length ? { moreSigners: await open(f.alsoSignWith) } : {}),
  };
}
