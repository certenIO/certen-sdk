/**
 * VR-F50 item 1: a real Ethereum Sepolia block finalized after 2026-12-18T09:31:12Z (the end of what the root pin reaches within max_links),
 * with its real eth-sepolia/finalized/v1 proof recorded from public data (tools/finality-pins/record-young-block.mjs; fixture
 * eth_sepolia_f50). Under the published pins 9f4fc10f... the verifier cannot judge it (finality_not_judged: the proof's anchor period is beyond
 * that ledger, finality_ledger_behind, and a proof from the root pin would need more than 64 links); under the extended built-in pins it is judged and holds.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { builtInFinality, finalityOf } from '../../../src/zk/finality.js';
import { registerKinds } from '../../../src/proof-v2/finality/surface.js';
import { loadPins } from '../../../src/proof-v2/finality/pins.js';
import { sha256Hex } from './vectorset.js';

vi.setConfig({ testTimeout: 600_000 });

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, '..', '..', 'fixtures', 'finality', 'eth_sepolia_f50');
const rd = (n: string): Buffer => readFileSync(join(DIR, n));
const manifest = JSON.parse(rd('MANIFEST.json').toString('utf8')) as {
  anchor_period: number;
  links: number;
  final_update: { signature_period: number };
  files: Record<string, string>;
};
const leg = JSON.parse(rd('leg.json').toString('utf8')) as { chain: string; number: string; hash: `0x${string}`; header: `0x${string}`; timestamp: string };
const OLD_SHA256 = '9f4fc10feca95909272c9f6eaef1a38d7a06110cfead0a88cb79e8ffd7a3d1cf';
const oldPins = () => loadPins(readFileSync(join(here, '..', '..', 'fixtures', 'finality', 'pins_published_9f4fc10f', 'finality-pins.json')), Uint8Array.from(Buffer.from(OLD_SHA256, 'hex')));
/** 2026-12-18T09:31:12Z, the start of sync-committee period 1443 (genesis 1655733600 + 1443 * 98304 s). */
const LIMIT = 1655733600 + 1443 * 98304;

const judge = (f: Awaited<ReturnType<typeof builtInFinality>>) =>
  f(new Uint8Array(rd('evidence.bin')), BigInt(leg.chain), { number: BigInt(leg.number), hash: leg.hash, header: Uint8Array.from(Buffer.from(leg.header.slice(2), 'hex')) }, 3);

describe('a Sepolia block finalized after 2026-12-18T09:31Z (fixture eth_sepolia_f50)', () => {
  it('is the recorded set: every file hashes as its manifest says, and the block is younger than the old limit', () => {
    for (const [n, h] of Object.entries(manifest.files)) expect(sha256Hex(rd(n))).toBe(h);
    expect(LIMIT).toBe(Date.parse('2026-12-18T09:31:12Z') / 1000);
    expect(Number(leg.timestamp)).toBeGreaterThan(LIMIT);
    expect(manifest.final_update.signature_period).toBeGreaterThanOrEqual(1443);
    expect(manifest.anchor_period).toBeGreaterThan(1378);
    expect(manifest.final_update.signature_period - 1378).toBeGreaterThan(64);
  });

  it('under the published pins 9f4fc10f it is not judged (finality_not_judged): the anchor period is beyond that ledger (finality_ledger_behind)', async () => {
    const said = judge(finalityOf(await registerKinds(), oldPins()));
    expect(said.holds).toBeNull();
    expect(said.why).toMatch(/^finality_ledger_behind\{/);
  });

  it('under the built-in (extended) pins it is judged and holds, resting on the Sepolia sync committee', async () => {
    const said = judge(await builtInFinality());
    expect(said).toEqual({ holds: true, restsOn: "the sync committee of Ethereum Sepolia, followed from a committee that is pinned in this verifier" });
  });

  it('near miss: the same proof with one byte of the final update signature flipped is a no under the built-in pins, not a yes', async () => {
    const ev = new Uint8Array(rd('evidence.bin'));
    // the final update (recorded beside the proof) ends with sync_committee_signature (96 B) and signature_slot (8 B)
    const fu = rd('final_update.ssz');
    const start = Buffer.from(ev).indexOf(fu);
    expect(start).toBeGreaterThan(0);
    const at = start + fu.length - 8 - 96 + 5;
    ev[at] ^= 0x01;
    const f = await builtInFinality();
    const said = f(ev, BigInt(leg.chain), { number: BigInt(leg.number), hash: leg.hash, header: Uint8Array.from(Buffer.from(leg.header.slice(2), 'hex')) }, 3);
    expect(said.holds).not.toBe(true);
  });
});
