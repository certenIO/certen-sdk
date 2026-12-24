/**
 * VR-F50: the embedded Sepolia ledger is extended from the root pin (period 1378) to the period of the head at the time of the run, in the
 * chained form of V2_SPEC_S7 4.3 (each appended committee is the next_sync_committee of an update signed by the committee before it). The
 * extension is judged by the verifier's own primitives against the file it extends, the published pins 9f4fc10f... kept byte for byte in
 * test/fixtures/finality/pins_published_9f4fc10f: the root and every existing entry are unchanged (extendPins), the whole ledger re-derives
 * from the root pin (verifyLedger), and each planted fault (forged link, skipped period, reordered link, changed root, truncated file, stale
 * hash pin, widened window) is refused by name while its near miss, the genuine file, is accepted.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2';
import { embeddedLedgerLinks, extendPins, nonLedgerEqual, verifyLedger } from '../../../src/proof-v2/finality/ledger.js';
import { PINS_SHA256, embeddedPins, embeddedPinsBytes, loadPins, parsePinsOverride, type Pins } from '../../../src/proof-v2/finality/pins.js';
import { LedgerReason, PinsReason } from '../../../src/proof-v2/finality/state.js';
import { hashTreeRootSyncCommitteeChecked } from '../../../src/proof-v2/finality/ethl1/index.js';
import * as lcssz from '../../../src/proof-v2/finality/ethsepolia/lcssz.js';
import { stateOf } from './recorded.js';
import { withoutBaseGames } from '../base_games.js';
import { sha256Hex } from './vectorset.js';

vi.setConfig({ testTimeout: 600_000 });

const here = dirname(fileURLToPath(import.meta.url));
const fin = join(here, '..', '..', '..', 'src', 'proof-v2', 'finality');
const OLD_SHA256 = '9f4fc10feca95909272c9f6eaef1a38d7a06110cfead0a88cb79e8ffd7a3d1cf';
const oldRaw = (): Uint8Array => readFileSync(join(here, '..', '..', 'fixtures', 'finality', 'pins_published_9f4fc10f', 'finality-pins.json'));
const oldPins = (): Pins => loadPins(oldRaw(), Uint8Array.from(Buffer.from(OLD_SHA256, 'hex')));
/** The first period whose final update cannot be reached from the root pin within max_links (64) links: 2026-12-18T09:31:12Z. */
const FIRST_UNREACHABLE = 1443n;

type Doc = { eth_sepolia: { anchors: Record<string, unknown>[] } } & Record<string, unknown>;
/** The embedded file as the ledger extensions alone make it. */
const extended = (): Uint8Array => withoutBaseGames(embeddedPinsBytes());
const doc = (): Doc => JSON.parse(Buffer.from(extended()).toString('utf8')) as Doc;
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
const render = (d: Doc): Uint8Array => new TextEncoder().encode(`${JSON.stringify(sorted(d), null, 2)}\n`);
const links = (): Map<bigint, Uint8Array> => embeddedLedgerLinks();
const idxOf = (d: Doc, period: number): number => d.eth_sepolia.anchors.findIndex((a) => a.period === period);

function refused(f: () => unknown, code: string, fields: Record<string, unknown>): void {
  const s = stateOf(f);
  expect(s.code).toBe(code);
  for (const [k, v] of Object.entries(fields)) expect(s.fields[k]).toEqual(v);
}
const accepted = (f: () => unknown): void => expect(f).not.toThrow();

describe('the extended ledger', () => {
  it('reaches past period 1443 with one entry per period from the root pin, and the link files are exactly its entries', () => {
    const a = embeddedPins().ethSepolia!.anchors;
    expect(a[0]!.period).toBe(1378n);
    expect(a[a.length - 1]!.period).toBeGreaterThan(FIRST_UNREACHABLE);
    a.forEach((x, i) => expect(x.period).toBe(1378n + BigInt(i)));
    const l = links();
    expect([...l.keys()]).toEqual(a.map((x) => x.period));
    a.forEach((x) => expect(sha256Hex(l.get(x.period)!)).toBe(x.linkSha256));
    a.slice(1).forEach((x) => {
      expect(x.blockRoot).toBe('');
      expect(x.wspEpochs).toBeLessThanOrEqual(a[0]!.wspEpochs);
      expect(x.derivedBy[0]).toMatch(/^lc_link:/);
    });
  });

  it('the link files on disk (pins-links/) are the embedded ones, byte for byte', () => {
    const dir = join(fin, 'pins-links');
    const disk = readdirSync(dir).filter((n) => n.endsWith('.ssz'));
    const l = links();
    expect(disk.length).toBe(l.size);
    for (const n of disk) expect(Buffer.from(l.get(BigInt(n.slice(0, -4)))!).equals(readFileSync(join(dir, n)))).toBe(true);
  });

  it('extends the published 9f4fc10f pins: the same root, every existing entry and all non-ledger content unchanged', () => {
    const old = oldPins();
    expect(old.ethSepolia!.anchors.length).toBe(1);
    expect(nonLedgerEqual(oldRaw(), extended())).toBe(true);
    const ext = extendPins(old, extended(), links());
    expect(ext.ethSepolia!.anchors.length).toBe(embeddedPins().ethSepolia!.anchors.length);
    expect(ext.ethSepolia!.anchors[0]).toEqual(old.ethSepolia!.anchors[0]);
    const d = doc();
    const o = JSON.parse(Buffer.from(oldRaw()).toString('utf8')) as Doc;
    expect(d.eth_sepolia.anchors[0]).toEqual(o.eth_sepolia.anchors[0]);
  });

  it('re-derives from the root pin through every link (the offline --pins-selfcheck)', () => {
    accepted(() => verifyLedger(embeddedPins(), links()));
  });

  it('PINS_SHA256 is the sha256 of the embedded bytes and of finality-pins.json, and differs from the published 9f4fc10f', () => {
    expect(sha256Hex(embeddedPinsBytes())).toBe(PINS_SHA256);
    expect(sha256Hex(readFileSync(join(fin, 'finality-pins.json')))).toBe(PINS_SHA256);
    expect(PINS_SHA256).not.toBe(OLD_SHA256);
  });
});

describe('planted faults are refused by name; the genuine extension is the near miss that is accepted', () => {
  const P = 1400;
  const ext = (d: Doc, l = links()): unknown => extendPins(oldPins(), render(d), l);

  it('near miss: the genuine extension, re-rendered from its own document, is accepted', () => {
    expect(Buffer.from(render(doc())).equals(Buffer.from(extended()))).toBe(true);
    accepted(() => ext(doc()));
  });

  it('1a forged link: one byte of the sync aggregate signature of the update of period 1400 flipped, link_sha256 re-pinned to it', () => {
    const d = doc();
    const l = links();
    const forged = Uint8Array.from(l.get(BigInt(P))!);
    forged[forged.length - 8 - 96 + 10] ^= 0x01;
    l.set(BigInt(P), forged);
    d.eth_sepolia.anchors[idxOf(d, P)]!.link_sha256 = sha256Hex(forged);
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.LinkRefused, inner: 'finality_signature_invalid' });
  });

  it('1b forged link: another committee for period 1400 (one key replaced), committee_root and link_sha256 re-pinned to it', () => {
    const d = doc();
    const l = links();
    const forged = Uint8Array.from(l.get(BigInt(P))!);
    const next = lcssz.nextCommittee(lcssz.layoutOfUpdate(forged), forged); // a view into forged
    next.set(next.slice(48, 96), 0); // key 0 := key 1: a committee nobody signed for
    l.set(BigInt(P), forged);
    const a = d.eth_sepolia.anchors[idxOf(d, P)]!;
    a.link_sha256 = sha256Hex(forged);
    expect(a.committee_root).not.toBe(`0x${Buffer.from(hashTreeRootSyncCommitteeChecked(next)).toString('hex')}`);
    a.committee_root = `0x${Buffer.from(hashTreeRootSyncCommitteeChecked(next)).toString('hex')}`;
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.LinkRefused });
  });

  it('2 skipped period: the entry of period 1400 and its link removed', () => {
    const d = doc();
    const l = links();
    d.eth_sepolia.anchors.splice(idxOf(d, P), 1);
    l.delete(BigInt(P));
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P + 1), reason: LedgerReason.PeriodNotNext, predecessor_period: BigInt(P - 1) });
  });

  it('3a reordered entries: 1400 and 1401 swapped in the ledger', () => {
    const d = doc();
    const i = idxOf(d, P);
    const [x, y] = [d.eth_sepolia.anchors[i]!, d.eth_sepolia.anchors[i + 1]!];
    d.eth_sepolia.anchors[i] = y;
    d.eth_sepolia.anchors[i + 1] = x;
    refused(() => ext(d), 'finality_pins_corrupt', { reason: PinsReason.AnchorPeriodNotAscending });
  });

  it('3b reordered links: the link files of 1400 and 1401 swapped, the entries left as they are', () => {
    const l = links();
    const [x, y] = [l.get(BigInt(P))!, l.get(BigInt(P + 1))!];
    l.set(BigInt(P), y);
    l.set(BigInt(P + 1), x);
    refused(() => ext(doc(), l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.LinkSha256Mismatch });
  });

  it('3c reordered links, re-pinned: the swapped files with link_sha256 re-pinned to them', () => {
    const d = doc();
    const l = links();
    const [x, y] = [l.get(BigInt(P))!, l.get(BigInt(P + 1))!];
    l.set(BigInt(P), y);
    l.set(BigInt(P + 1), x);
    d.eth_sepolia.anchors[idxOf(d, P)]!.link_sha256 = sha256Hex(y);
    d.eth_sepolia.anchors[idxOf(d, P + 1)]!.link_sha256 = sha256Hex(x);
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.CommitteeRootMismatch });
  });

  it('4a changed root: the root committee_root altered', () => {
    const d = doc();
    const r = d.eth_sepolia.anchors[0]!;
    r.committee_root = `0x${'ab'.repeat(32)}`;
    refused(() => ext(d), 'finality_ledger_extension_invalid', { period: 1378n, reason: LedgerReason.BaseNotPrefix, index: 0n });
    refused(() => verifyLedger(parsePinsOverride(render(d)), links()), 'finality_ledger_extension_invalid', { period: 1378n, reason: LedgerReason.RootPinUnverifiable });
  });

  it('4b changed root: the root block_root altered', () => {
    const d = doc();
    d.eth_sepolia.anchors[0]!.block_root = `0x${'cd'.repeat(32)}`;
    refused(() => ext(d), 'finality_ledger_extension_invalid', { period: 1378n, reason: LedgerReason.BaseNotPrefix, index: 0n });
    refused(() => verifyLedger(parsePinsOverride(render(d)), links()), 'finality_ledger_extension_invalid', { period: 1378n, reason: LedgerReason.RootPinUnverifiable });
  });

  it('5a truncated file: the pins file cut in half, and cut by its last byte', () => {
    const raw = extended();
    refused(() => extendPins(oldPins(), raw.subarray(0, raw.length >> 1), links()), 'finality_pins_corrupt', {});
    refused(() => parsePinsOverride(raw.subarray(0, raw.length - 2)), 'finality_pins_corrupt', {});
  });

  it('5b truncated file: the ledger cut before its last entry is a prefix the extension still names, but a link file cut short is refused', () => {
    const d = doc();
    d.eth_sepolia.anchors.pop();
    accepted(() => ext(d));
    const l = links();
    // cut by 424 bytes it is no longer a Gloas update (26,424 B); read by the length rule as an Electra one, it names another committee
    const short = l.get(BigInt(P))!.subarray(0, 26_000);
    l.set(BigInt(P), short);
    d.eth_sepolia.anchors[idxOf(d, P)]!.link_sha256 = sha256Hex(short);
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.CommitteeRootMismatch });
    // cut to a few bytes it is no update at all
    const stub = l.get(BigInt(P))!.subarray(0, 16);
    l.set(BigInt(P), stub);
    d.eth_sepolia.anchors[idxOf(d, P)]!.link_sha256 = sha256Hex(stub);
    refused(() => ext(d, l), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.LinkRefused });
  });

  it('6 hash pin left stale: the new bytes against the old 9f4fc10f pin, and the old bytes against the new pin', () => {
    refused(() => loadPins(embeddedPinsBytes(), Uint8Array.from(Buffer.from(OLD_SHA256, 'hex'))), 'finality_pins_corrupt', { reason: PinsReason.SHA256Mismatch });
    refused(() => loadPins(oldRaw(), Uint8Array.from(Buffer.from(PINS_SHA256, 'hex'))), 'finality_pins_corrupt', { reason: PinsReason.SHA256Mismatch });
    accepted(() => loadPins(embeddedPinsBytes(), sha256(embeddedPinsBytes())));
  });

  it('7 widened window: an appended entry with wsp_epochs above the base ledger', () => {
    const d = doc();
    d.eth_sepolia.anchors[idxOf(d, P)]!.wsp_epochs = 280;
    refused(() => ext(d), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.WspWidened });
  });

  it('8 a block_root on an appended entry', () => {
    const d = doc();
    d.eth_sepolia.anchors[idxOf(d, P)]!.block_root = `0x${'ef'.repeat(32)}`;
    refused(() => ext(d), 'finality_ledger_extension_invalid', { period: BigInt(P), reason: LedgerReason.BlockRootOnAppendedEntry });
  });
});
