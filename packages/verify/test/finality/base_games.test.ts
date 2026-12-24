/**
 * T-145: Base rotates the implementation of its dispute games with each prover, and only the three program hashes in the code change. The tool adds a row
 * for such a rotation and for nothing else.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module of the tool, without type declarations
import { check, checkPublished, hashesOf, rowOf, withRow } from '../../tools/finality-pins/extend-base-game.mjs';
import { parseBasePins, rowComplete } from '../../src/proof-v2/finality/basefinal/pins.js';
import { PINS_SHA256, embeddedPins, embeddedPinsBytes, parsePinsOverride } from '../../src/proof-v2/finality/pins.js';
import { registerKinds } from '../../src/proof-v2/finality/surface.js';
import { finalityOf } from '../../src/zk/finality.js';
import { games, withoutBaseGames } from './base_games.js';
import { sha256Hex } from './ethsepolia/vectorset.js';

type Row = Record<string, unknown> & { impl: string; tee_image_hash: string; zk_range_hash: string; zk_aggregate_hash: string };
const text = Buffer.from(embeddedPinsBytes()).toString('utf8');
const rows = (JSON.parse(text) as { base_sepolia: { impl_pins: Record<string, Row> } }).base_sepolia.impl_pins;
const known = rows['0x80e5c0bb48b8a222e8883e2f0729264857211cc906da8971fe8309466981ecaf']!;

describe('the rows of Base\'s rotated games', () => {
  it('the implementation that is live since 2026-12-05 and the one before it are pinned, with everything the verifier needs', () => {
    const p = parseBasePins(embeddedPins());
    for (const impl of ['4234216f1648a8119c6e41e6c0c73956ecc850af', 'bd53275ae41202c3eca97cbb1bdb7c8db5b4ea19']) {
      const row = [...p.impl.values()].find((r) => Buffer.from(r.impl).toString('hex') === impl);
      expect(row && rowComplete(row, p.layouts)).toBe(true);
    }
  });

  it('differ from the row of the pinned build in the address, the program hashes and the first game only', () => {
    expect(check()).toEqual([]);
    for (const g of games) {
      expect(g.hosts.length).toBeGreaterThanOrEqual(2);
      const [a, b] = [rows[g.code_hash]!, rows[g.same_code_as]!];
      expect(Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort())
        .toEqual(['first_game_created', 'first_game_dgf_index', 'impl', 'tee_image_hash', 'zk_aggregate_hash', 'zk_range_hash']);
      expect(Object.keys(a)).toEqual(Object.keys(b));
    }
  });

  it('every step from the published ledger file to this one is recorded', () => {
    const last = games[games.length - 1]!;
    if (last.new_sha256 === PINS_SHA256) expect(sha256Hex(withoutBaseGames(embeddedPinsBytes()))).toBe(games[0]!.base_sha256);
    games.slice(1).forEach((g, i) => expect(g.base_sha256).toBe(games[i]!.new_sha256));
  });
});

describe('the tool takes a rotation and no other build', () => {
  const h = (c: string): string => `0x${c.repeat(64)}`;
  const made = (r: Pick<Row, 'tee_image_hash' | 'zk_range_hash' | 'zk_aggregate_hash'>, tail = '00'): string =>
    `0x6080${r.tee_image_hash.slice(2)}7f${r.zk_range_hash.slice(2)}60${r.tee_image_hash.slice(2)}55${r.zk_aggregate_hash.slice(2)}${tail}`;
  const next = { tee_image_hash: h('a'), zk_range_hash: h('b'), zk_aggregate_hash: h('c') };

  it('reads the three hashes out of the code', () => {
    expect(hashesOf(known, made(known), made(next))).toEqual(next);
  });

  it('refuses a byte elsewhere, another length, and a hash that is not the same at each place', () => {
    expect(() => hashesOf(known, made(known), made(next, '01'))).toThrow(/outside the three program hashes/);
    expect(() => hashesOf(known, made(known), `${made(next)}00`)).toThrow(/another build: \d+ bytes/);
    const code = made(next);
    const second = code.lastIndexOf('a'.repeat(64));
    expect(() => hashesOf(known, made(known), `${code.slice(0, second)}d${code.slice(second + 1)}`)).toThrow(/tee_image_hash is not one value/);
  });

  it('needs Base\'s own record to name the same contract and the same constructor words', () => {
    const file = JSON.parse(readFileSync(new URL('../fixtures/finality/base_games/2026-12-07-addresses.json', import.meta.url), 'utf8')) as Record<string, string>;
    const live = Object.values(rows).find((r) => r.impl === '0xbd53275ae41202c3eca97cbb1bdb7c8db5b4ea19')!;
    expect(() => checkPublished(file, live.impl, live, known)).not.toThrow();
    expect(() => checkPublished(file, known.impl, live, known)).toThrow(/names/);
    expect(() => checkPublished(file, live.impl, { ...live, zk_range_hash: h('b') }, known)).toThrow(/words 6 /);
    expect(() => checkPublished(file, live.impl, live, { ...known, asr: `0x${'11'.repeat(20)}` })).toThrow(/words 1 /);
    expect(() => checkPublished({ ...file, aggregateVerifierConstructorArgs: '0x' }, live.impl, live, known)).toThrow(/18/);
  });

  it('adds one row, and never a second for the same code', () => {
    const out = JSON.parse(withRow(text, h('e'), rowOf(known, known.impl, next, {}))) as typeof rows & { base_sepolia: { impl_pins: Record<string, Row> } };
    expect(Object.keys(out.base_sepolia.impl_pins).length).toBe(Object.keys(rows).length + 1);
    expect(out.base_sepolia.impl_pins[h('e')]!.first_game_created).toBeUndefined();
    expect(() => withRow(text, games[0]!.code_hash, known)).toThrow(/pinned already/);
  });
});

describe('a real proof that rests on a game of 2026-12-05', () => {
  // made from the live chain on 2026-12-24 by certen-proofs-service pkg/outcome/finality (TestLive): block 72000000 of Base Sepolia, level 3
  const at = (name: string) => readFileSync(new URL(`../fixtures/finality/base_games/${name}`, import.meta.url));
  const proof = gunzipSync(at('base-72000000-level3.bin.gz'));
  const block = { number: 72000000n, hash: '0x71cac19569946b86c04e8e3880a17983ee655f7988f6f387001893dc03e012de' as const, header: new Uint8Array(gunzipSync(at('base-72000000.header.bin.gz'))) };

  it('holds with the row, cannot be judged without it, and holds for no other block or bytes', async () => {
    const kinds = await registerKinds();
    const judge = finalityOf(kinds, embeddedPins());
    expect(judge(proof, 84532n, block, 3)).toMatchObject({ holds: true });
    const before = finalityOf(kinds, parsePinsOverride(withoutBaseGames(embeddedPinsBytes())))(proof, 84532n, block, 3);
    expect(before).toMatchObject({ holds: null, why: expect.stringMatching(/contract_identity_unproven/) });
    expect(judge(proof, 84532n, { ...block, number: 72000001n }, 3).holds).not.toBe(true);
    const bad = Uint8Array.from(proof);
    bad[bad.length - 1]! ^= 1;
    expect(judge(bad, 84532n, block, 3).holds).not.toBe(true);
  }, 120_000);
});
