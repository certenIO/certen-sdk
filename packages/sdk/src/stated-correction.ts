import type { TransactionResponse } from './types.js';

/** An outcome as the gateway states it. */
export interface StatedOutcome { outcome: string | null; reason: string | null; execute_tx: string | null; block_number: number | null; block_hash: string | null }
/** What the gateway says of a leg whose outcome was corrected: on an EVM chain, when the chain replaced a block or a person ruled. */
export interface StatedCorrection {
  leg_index: number; chain_id: number;
  /** How often. */
  count: number;
  /** The last time a person ruled, and no block was replaced. */
  ruled: boolean;
  /** What held at first, and what holds now. */
  first: StatedOutcome; now: StatedOutcome;
}

const text = (v: unknown): string | null => (v === undefined || v === null ? null : String(v).slice(0, 100));
const statedOutcome = (v: unknown): StatedOutcome => {
  const o = (v ?? {}) as Record<string, unknown>;
  return { outcome: text(o.outcome), reason: text(o.reason), execute_tx: text(o.execute_tx), block_number: o.block_number === undefined || o.block_number === null ? null : Number(o.block_number), block_hash: text(o.block_hash) };
};
/** The corrections that the gateway lists on the legs of an intent (`legs[].corrections`). */
export function statedCorrectionsOf(intent: Pick<TransactionResponse, 'legs'>): StatedCorrection[] {
  return (intent.legs ?? []).flatMap((l) => {
    const all = l.corrections as Record<string, unknown>[] | undefined;
    if (!Array.isArray(all) || all.length === 0) return [];
    return [{ leg_index: Number(l.leg_index), chain_id: Number(l.chain_id), count: Math.max(all.length, ...all.map((c) => Number(c?.number) || 0)), ruled: all[all.length - 1]?.ruled === true, first: statedOutcome(all[0]?.was), now: statedOutcome(l) }];
  });
}
const inWords = (o: StatedOutcome): string => (o.outcome === 'executed' ? `it ran, in ${o.execute_tx ?? 'a transaction that it does not name'}` : o.outcome === 'not_executed' ? `it did not run (${o.reason ?? 'no reason given'})` : 'no outcome') + (o.block_number === null ? '' : `, block ${o.block_number}`);
/** The same in a sentence. */
export const describeStatedCorrection = (c: StatedCorrection): string =>
  `The gateway says that the outcome of leg ${c.leg_index} was corrected ${c.count === 1 ? 'once' : `${c.count} times`}${c.ruled ? ', the last time by a person' : ''}. At first: ${inWords(c.first)}. Now: ${inWords(c.now)}.`;
