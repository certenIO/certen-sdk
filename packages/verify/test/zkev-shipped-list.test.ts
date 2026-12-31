// The frozen vectors were judged with the list of their day (fixtures/zk-release/list-of-the-vectors.json). Here every vector that names the published list is judged with
// the one that this verifier ships as well. Each answer has to be the same in every member, but for one note: a list that was read later is older than fewer blocks.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readHeader } from '../src/zk/target/block.js';
import { checkReleaseList, type ReleaseList } from '../src/zk/release.js';
import { verifyZkev, type Options } from '../src/zk/run.js';
import { fileVectors, LIST_OF_THE_VECTORS, once, standIn, type FileVector } from './helpers/zkev-files.js';

const NOTE = 'release_list_older_than_block';
const load = (p: string): any => JSON.parse(readFileSync(new URL('../' + p, import.meta.url), 'utf8'));
const [before, shipped] = [LIST_OF_THE_VECTORS, 'spec/release-list.json'].map((p) => checkReleaseList(load(p))) as [ReleaseList, ReleaseList];
const kept = new Map<string, any>();
const sets = ['core', 'order', 'made'].map((s) => fileVectors(load, kept, s));
const all = sets.flatMap(({ vectors, bytesOf }) => vectors.filter((v) => v.releaseList === 'release').map((v) => ({ v, raw: bytesOf(v) })));
const judge = ({ v, raw }: { v: FileVector; raw: Uint8Array }, list: ReleaseList): any =>
  verifyZkev(raw, list, { trustedBlocks: v.trustedBlocks as any, require: v.require as Options['require'], finality: standIn(v.finality) as any, prove: once });
/** The time of the deciding block, read from the file; null where the file is too broken to have one. */
const timeOf = (raw: Uint8Array): bigint | null => {
  try {
    const x = JSON.parse(new TextDecoder().decode(raw));
    return readHeader((x.core ?? x).outcome.block, 'x').timestamp;
  } catch { return null; }
};

describe('every vector that names the published list, with the list that is shipped', () => {
  it('gets the same answer in every member, but for the note that the list is older than the block, which goes where the list was read after it and nowhere else', () => {
    const [lost, stayed, other]: string[][] = [[], [], []];
    for (const x of all) {
      const [was, is] = [judge(x, before), judge(x, shipped)];
      const time = timeOf(x.raw);
      const stays = was.notShown.includes(NOTE) && (time === null || time > BigInt(shipped.readAt));
      const want = { ...was, notShown: was.notShown.filter((n: string) => n !== NOTE || stays) };
      try { expect(is).toEqual(want); } catch (e) { other.push(`${x.v.name}: ${(e as Error).message}`); }
      if (was.notShown.includes(NOTE)) (is.notShown.includes(NOTE) ? stayed : lost).push(x.v.name);
    }
    expect(other).toEqual([]);
    expect([all.length, lost.length, stayed.length]).toEqual([378, 325, 0]);
  }, 300_000);

  it('keeps the note where the block is one second later than the reading, and loses it from the second of the reading on', () => {
    const x = all.find(({ v }) => v.name === 'executed-7c69d584')!;
    const time = timeOf(x.raw)!;
    const noted = [time - 1n, time].map((readAt) => judge(x, { ...shipped, readAt: String(readAt) }));
    expect(noted.map((r) => [r.verdict, r.notShown.includes(NOTE)])).toEqual([['verified', true], ['verified', false]]);
  });
});
