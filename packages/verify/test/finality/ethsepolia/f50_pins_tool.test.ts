/**
 * VR-F50: the committed extension is exactly what tools/finality-pins/extend-sepolia.mjs writes, so the upkeep command reproduces it: the
 * new pins file is the published 9f4fc10f file with entries appended (rendered the way the validator's cmd/finalitypins renders), the
 * generated TypeScript (embedded pins, embedded links, PINS_SHA256) is the generator's output for the committed files, and every appended
 * entry's derived_by is what pins-links/DERIVATION.json records of the checks that were run.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module of the tool, without type declarations
import { anchorEntry, appendAnchors, derivedByOf, family, linksEmbeddedTs, pinsEmbeddedTs, publicationRule, renderPins, withPinsSha256 } from '../../../tools/finality-pins/lib.mjs';
import { PINS_SHA256 } from '../../../src/proof-v2/finality/pins.js';
import { games, withoutBaseGames } from '../base_games.js';

const here = dirname(fileURLToPath(import.meta.url));
const fin = join(here, '..', '..', '..', 'src', 'proof-v2', 'finality');
const rd = (...p: string[]): Buffer => readFileSync(join(fin, ...p));
const oldRaw = readFileSync(join(here, '..', '..', 'fixtures', 'finality', 'pins_published_9f4fc10f', 'finality-pins.json'));
const now = rd('finality-pins.json');
type Anchor = { period: number; committee_root: string; derived_by: string[]; link_sha256: string; wsp_epochs: number; block_root?: string };
const anchorsOf = (b: Buffer): Anchor[] => (JSON.parse(b.toString('utf8')) as { eth_sepolia: { anchors: Anchor[] } }).eth_sepolia.anchors;
const diskLinks = (): Map<number, Buffer> => {
  const m = new Map<number, Buffer>();
  for (const n of readdirSync(join(fin, 'pins-links'))) if (n.endsWith('.ssz')) m.set(Number(n.slice(0, -4)), rd('pins-links', n));
  return m;
};

describe('the rendering and the append', () => {
  it('the published file re-renders byte for byte, and appending nothing gives it back', () => {
    expect(renderPins(JSON.parse(oldRaw.toString('utf8'))).equals(oldRaw)).toBe(true);
    expect(appendAnchors(oldRaw, []).equals(oldRaw)).toBe(true);
  });

  it('the committed file is the published file with its appended entries, nothing else changed', () => {
    const more = anchorsOf(now).slice(anchorsOf(oldRaw).length);
    expect(more.length).toBeGreaterThan(0);
    expect(appendAnchors(oldRaw, more).equals(withoutBaseGames(now))).toBe(true);
  });

  it('an append that skips a period, repeats one, or carries a block_root is refused before anything is rendered', () => {
    const [a, b] = anchorsOf(now).slice(1, 3);
    expect(() => appendAnchors(oldRaw, [b])).toThrow(/does not follow 1378/);
    expect(() => appendAnchors(oldRaw, [a, a])).toThrow(/does not follow/);
    expect(() => appendAnchors(oldRaw, [{ ...a, block_root: `0x${'00'.repeat(32)}` }])).toThrow(/block_root/);
    expect(() => appendAnchors(Buffer.concat([oldRaw, Buffer.from(' ')]), [a])).toThrow(/re-render/);
  });

  it('anchorEntry pins the link by sha256 and refuses an empty derived_by', () => {
    const link = diskLinks().get(1400)!;
    const e = anchorEntry({ period: 1400, committeeRoot: '0x00', wspEpochs: 279, link, derivedBy: ['x'] });
    expect(e.link_sha256).toBe(anchorsOf(now).find((x) => x.period === 1400)!.link_sha256);
    expect(() => anchorEntry({ period: 1400, committeeRoot: '0x00', wspEpochs: 279, link, derivedBy: [] })).toThrow(/derived_by/);
  });
});

describe('the generated TypeScript is the generator output for the committed files', () => {
  it('pins-embedded.ts', () => {
    const ts = rd('pins-embedded.ts').toString('utf8');
    expect(pinsEmbeddedTs(ts, now.toString('utf8'))).toBe(ts);
  });
  it('pins-links-embedded.ts', () => {
    expect(linksEmbeddedTs(diskLinks())).toBe(rd('pins-links-embedded.ts').toString('utf8'));
  });
  it('PINS_SHA256 in pins.ts, and the rewrite refuses a file without exactly one constant', () => {
    const ts = rd('pins.ts').toString('utf8');
    expect(withPinsSha256(ts, PINS_SHA256)).toBe(ts);
    expect(() => withPinsSha256(ts.replace('export const PINS_SHA256', 'export const PINS_SHA'), PINS_SHA256)).toThrow(/0 PINS_SHA256/);
    expect(() => withPinsSha256(`${ts}\n${ts}`, PINS_SHA256)).toThrow(/2 PINS_SHA256/);
  });
});

describe('DERIVATION.json is the record of every appended entry', () => {
  const d = JSON.parse(rd('pins-links', 'DERIVATION.json').toString('utf8')) as {
    runs: {
      min_clients: number;
      publication_rule: string;
      base_sha256: string;
      new_sha256: string;
      link_source: string;
      periods: {
        period: number;
        committee_root: string;
        link_sha256: string;
        agreed_families: string[];
        beacon_api_families: string[];
        rule_4_3b_met: boolean;
        accepted_under: string;
        checks: { method: string; impl: string; host: string; endpoint: string; registry_endpoint?: string; result: string }[];
      }[];
    }[];
  };
  it('the runs chain from 9f4fc10f to the committed sha256 and every appended period is recorded once', () => {
    expect(d.runs[0]!.base_sha256).toBe('9f4fc10feca95909272c9f6eaef1a38d7a06110cfead0a88cb79e8ffd7a3d1cf');
    // the runs and the rows of Base's games (base-games.json) are the steps of one chain
    const steps = new Map([...d.runs, ...games].map((r) => [r.base_sha256, r.new_sha256]));
    expect(steps.size).toBe(d.runs.length + games.length);
    let at = d.runs[0]!.base_sha256;
    for (let i = 0; i < d.runs.length + games.length; i++) at = steps.get(at) ?? 'a gap';
    expect(at).toBe(PINS_SHA256);
    const periods = d.runs.flatMap((r) => r.periods.map((p) => p.period));
    expect(periods).toEqual(anchorsOf(now).slice(1).map((a) => a.period));
  });
  it('each entry carries the root, link and derived_by its checks give, no disagreement, and at least min_clients implementations by the plain Beacon API (4.3(b))', () => {
    const byPeriod = new Map(anchorsOf(now).map((a) => [a.period, a]));
    for (const r of d.runs) {
      const linkHost = r.link_source.slice(r.link_source.lastIndexOf('@') + 1);
      for (const p of r.periods) {
        const a = byPeriod.get(p.period)!;
        expect([a.committee_root, a.link_sha256]).toEqual([p.committee_root, p.link_sha256]);
        expect(p.checks.some((c) => c.result === 'disagree')).toBe(false);
        const { derivedBy, families, apiFamilies } = derivedByOf(linkHost, p.checks);
        expect(a.derived_by).toEqual(derivedBy);
        expect(families).toEqual(p.agreed_families);
        expect(r.min_clients).toBeGreaterThanOrEqual(2);
        expect(apiFamilies.length).toBeGreaterThanOrEqual(r.min_clients);
        expect(a.derived_by.filter((x) => x.startsWith('beacon_api:')).length).toBeGreaterThanOrEqual(2);
        expect(new Set(p.checks.filter((c) => c.result === 'agree').map((c) => family(c.impl))).size).toBe(families.length);
        // review VR-F50-1 D1: the rule each period met is recorded, never claimed beyond the beacon_api families that agreed
        expect(p.beacon_api_families).toEqual(apiFamilies);
        const rule = publicationRule(apiFamilies);
        expect(p.rule_4_3b_met).toBe(rule.spec);
        expect(p.accepted_under).toBe(rule.spec ? '4.3(b)' : 'OQ-VR29 default: Lodestar + one other named implementation');
        expect(r.publication_rule === 'spec' ? rule.spec : rule.lodestarPlusOne).toBe(true);
        for (const c of p.checks.filter((x) => x.result === 'agree')) {
          // the implementation is the body of /eth/v1/node/version from the node that answered (named by endpoint behind a balancer), and a
          // beacon_api check took its registry from that same node
          expect(c.impl).toMatch(/^[A-Za-z]+\/v?\d/);
          if (c.method === 'beacon_api') expect(c.registry_endpoint).toBe(c.endpoint);
        }
      }
    }
  });
});

describe('publicationRule: 4.3(b) as written, and the OQ-VR29 default beside it', () => {
  it('4.3(b) is met by Lighthouse and Lodestar only; Lodestar + Prysm meets only the OQ-VR29 default; neither is met without Lodestar', () => {
    expect(publicationRule(['Lighthouse', 'Lodestar'])).toEqual({ spec: true, lodestarPlusOne: true });
    expect(publicationRule(['Lodestar', 'Prysm'])).toEqual({ spec: false, lodestarPlusOne: true });
    expect(publicationRule(['Lighthouse', 'Prysm'])).toEqual({ spec: false, lodestarPlusOne: false });
    expect(publicationRule(['Lodestar'])).toEqual({ spec: false, lodestarPlusOne: false });
    expect(publicationRule(['Nimbus', 'Prysm', 'Teku'])).toEqual({ spec: false, lodestarPlusOne: false });
  });
  it('an unattributed answer counts for no family', () => {
    const { apiFamilies } = derivedByOf('h', [
      { method: 'beacon_api', impl: 'unattributed', host: 'h', endpoint: 'x', result: 'unattributed' },
      { method: 'beacon_api', impl: 'Lodestar/v2.1.0', host: 'h', endpoint: '', result: 'agree' },
    ]);
    expect(apiFamilies).toEqual(['Lodestar']);
  });
});
