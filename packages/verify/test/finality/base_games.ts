/**
 * The pins without the rows of Base's rotated games, which tools/finality-pins/extend-base-game.mjs added and base-games.json records: the file as the
 * extensions of the Sepolia ledger alone make it. What VR-F50 claims of an extension is judged on it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export type Game = { impl: string; code_hash: string; same_code_as: string; base_sha256: string; new_sha256: string; published: string; hosts: string[] };
export const games = (JSON.parse(readFileSync(join(here, '..', '..', 'tools', 'finality-pins', 'base-games.json'), 'utf8')) as { games: Game[] }).games;

export function withoutBaseGames(raw: Uint8Array): Buffer {
  const d = JSON.parse(Buffer.from(raw).toString('utf8')) as { base_sepolia: { impl_pins: Record<string, unknown> } };
  for (const g of games) delete d.base_sepolia.impl_pins[g.code_hash];
  return Buffer.from(`${JSON.stringify(d, null, 2)}\n`);
}
