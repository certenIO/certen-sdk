import { readFileSync } from 'node:fs';
import type { ControlVoteOptions, KernelReleaseList } from '@certen.io/sdk';
import { UsageError } from './errors.js';

/** For a yes to a change of who controls a kernel account (`pending sign`, `keys sign`): the published list, or the person's word that they know who is put in. */
export const RELEASE_OPTION = ['--release <file>', 'Published release list (JSON): needed for a yes to a change of who controls a kernel account'] as const;
export const ACCEPT_UNLISTED_OPTION = ['--accept-unlisted-verifiers', 'Say yes to such a change although no release list names the verifiers it adds: you know them'] as const;

export function controlVoteOptions(o: { release?: string; acceptUnlistedVerifiers?: boolean }): ControlVoteOptions {
  const accept = o.acceptUnlistedVerifiers ? { acceptUnlistedVerifiers: true } : {};
  if (o.release === undefined) return accept;
  try { return { ...accept, release: JSON.parse(readFileSync(o.release, 'utf8')) as KernelReleaseList }; } catch (e) {
    throw new UsageError(`cannot read the release list ${JSON.stringify(o.release)}: ${e instanceof Error ? e.message : String(e)}`, 'KERNEL_FILE_UNREADABLE');
  }
}
