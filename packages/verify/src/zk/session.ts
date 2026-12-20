/** What one judgement collects on its way: the checks, what is relied on, what is not shown, and the blocks that somebody has to vouch for. */
import type { Hex } from './bytes.js';

export interface Check { id: string; verdict: 'ok' | 'refused' | 'unverifiable'; reason: string | null; detail: string }
/** Facts of a block that the answer rests on (1.1). */
export interface BlockName { hash: Hex; number: bigint }

export class Session {
  readonly checks: Check[] = [];
  readonly trust = new Set<string>(['accumulate_consensus', 'release_list', 'target_chain_consensus']);
  readonly notShown = new Set<string>();
  readonly missing: { reason: string; detail: string }[] = [];
  readonly blocks: { role: string; block: BlockName }[] = [];

  ok(id: string, detail = ''): void {
    this.checks.push({ id, verdict: 'ok', reason: null, detail });
  }
  /** A part is missing. The other checks go on, and the first such name is the answer. `first`: it comes before all the others. */
  unverifiable(id: string, reason: string, detail: string, first = false): void {
    this.missing[first ? 'unshift' : 'push']({ reason, detail });
    this.checks.push({ id, verdict: 'unverifiable', reason, detail });
  }
  restsOn(role: string, block: BlockName): void {
    if (!this.blocks.some((x) => x.block.hash === block.hash)) this.blocks.push({ role, block });
  }
}
