import { readFileSync } from 'node:fs';
import { DEFAULT_ACCUMULATE_RPC, readAccountPartition, readUpdateLevel, type ControlVoteOptions, type KernelReleaseList, type KernelReviewContext } from '@certen.io/sdk';
import { UsageError } from './errors.js';
import { parseRpc } from './flag-parsers.js';

/** For a yes to a change of who controls a kernel account (`pending sign`, `keys sign`): the published list, or the person's word that they know who is put in. */
export const RELEASE_OPTION = ['--release <file>', 'Published release list (JSON): needed for a yes to a change of who controls a kernel account'] as const;
export const ACCEPT_UNLISTED_OPTION = ['--accept-unlisted-verifiers', 'Say yes to such a change although no release list names the verifiers it adds: you know them'] as const;

export const PARTITION_OPTION = ['--partition <name>', 'The partition of Accumulate that the kernel account\'s data accounts are on, e.g. BVN1: a verifier for another one is refused'] as const;
export const CONTEXT_OPTION = ['--context <file>', 'What `certen kernel next --context-out` wrote: the verifiers the account has now, and its partition'] as const;

const fileOf = <T>(path: string, what: string): T => {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch (e) {
    throw new UsageError(`cannot read the ${what} ${JSON.stringify(path)}: ${e instanceof Error ? e.message : String(e)}`, 'KERNEL_FILE_UNREADABLE');
  }
};

/** `reads`: this command may ask an Accumulate node for the partition when nobody gave it, and which level of Accumulate runs there now, whatever a file says. `keys sign` never does: it works without a network. */
export function controlVoteOptions(o: { release?: string; acceptUnlistedVerifiers?: boolean; partition?: string; context?: string; accumulateRpc?: string }, reads = false): ControlVoteOptions {
  const context = o.context === undefined ? {} : fileOf<KernelReviewContext>(o.context, 'review context');
  const partition = o.partition ?? context?.partition;
  const rpc = parseRpc(o.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC;
  return {
    ...(o.acceptUnlistedVerifiers ? { acceptUnlistedVerifiers: true } : {}),
    ...(o.release === undefined ? {} : { release: fileOf<KernelReleaseList>(o.release, 'release list') }),
    ...(partition ? { partition } : reads ? { partitionOf: (account: string) => readAccountPartition(account, { rpc }) } : {}),
    ...(reads ? { updateLevelOf: (at: string) => readUpdateLevel(at, { rpc }) } : {}),
    ...(context?.paymentPartition ? { paymentPartition: context.paymentPartition } : {}),
    ...(context?.movingTo ? { movingTo: context.movingTo } : {}),
    ...(context?.currentVerifiers ? { currentVerifiers: context.currentVerifiers } : {}),
  };
}
