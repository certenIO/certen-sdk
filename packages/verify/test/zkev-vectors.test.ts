// The zkev/1 vectors, the release list and the refusal catalogue agree with each other. The verifier itself comes later (OV-3 on):
// these tests hold the material that it will be judged by. Offline.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { bn254 } from '@noble/curves/bn254.js';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { checkA, checkB } from './helpers/zkev-groth16.js';

const file = (p: string): Buffer => readFileSync(new URL(p, import.meta.url));
const json = (p: string): any => JSON.parse(file(p).toString('utf8'));
const sha = (b: Uint8Array): string => '0x' + createHash('sha256').update(b).digest('hex');
const ZK = './fixtures/zk/';
const SPEC = '../spec/';

/** ZKEV1.md 2.1: keys sorted, no spaces. Every string in these files is ASCII. */
const canonical = (v: any): string => {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
};
const apply = (base: any, ops: any[]): any => {
  let v = structuredClone(base);
  for (const [op, path, a, b, hex] of ops) {
    if (path.length === 0) { v = structuredClone(a); continue; }
    const at = path.slice(0, -1).reduce((x: any, k: any) => x[k], v);
    const k = path.at(-1);
    if (op === 'set') at[k] = structuredClone(a);
    else if (op === 'del') delete at[k];
    else at[k] = at[k].slice(0, 2 + 2 * a) + hex.slice(2) + at[k].slice(2 + 2 * b);
  }
  return v;
};
const manifest = json(ZK + 'MANIFEST.json');
const cores: any[] = json(ZK + 'core-vectors.json');
const pairs: any[] = json(ZK + 'pair-vectors.json');
const steps: any[] = json(ZK + 'step-vectors.json');
const ends: any[] = json(ZK + 'ends-vectors.json');
const byName = new Map<string, any>(manifest.vectors.map((v: any) => [v.name, v]));
const base = new Map<string, any>(readdirSync(new URL(ZK + 'bases/', import.meta.url)).map((f) => [f.slice(0, -5), json(ZK + 'bases/' + f)]));
const bytesOf = (v: any): Buffer =>
  v.run ? Buffer.alloc(v.run[1], v.run[0], 'hex') : v.raw !== undefined ? Buffer.from(v.raw, 'latin1') : Buffer.from(canonical(apply(base.get(v.base), v.ops)));

describe('zkev/1 vectors', () => {
  it('MANIFEST.json names every file with its hash', () => {
    for (const [name, hash] of Object.entries(manifest.files)) expect(sha(file(ZK + name)), name).toBe(hash);
    const all = (d: string): string[] => readdirSync(new URL(ZK + d, import.meta.url), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? all(d + e.name + '/') : [d + e.name]));
    expect(all('').filter((f) => f !== 'MANIFEST.json').sort()).toEqual(Object.keys(manifest.files).sort());
  });

  it('has enough of both kinds, and no name twice', () => {
    const good = manifest.vectors.filter((v: any) => v.expect.verdict === 'verified').length;
    expect(good).toBeGreaterThanOrEqual(12);
    expect(manifest.vectors.length - good).toBeGreaterThanOrEqual(150);
    expect(byName.size).toBe(manifest.vectors.length);
    expect(cores.length + pairs.length + steps.length + ends.length).toBe(manifest.vectors.length);
  });

  it('every vector rebuilds to the bytes that the oracles judged', () => {
    for (const v of cores) expect(sha(bytesOf(v)), v.name).toBe(byName.get(v.name).sha256);
    for (const p of pairs) {
      const { programA, programB, publicValuesA, publicValuesB, proofA, proofB } = p;
      expect(sha(Buffer.from(canonical({ programA, programB, publicValuesA, publicValuesB, proofA, proofB }))), p.name).toBe(byName.get(p.name).sha256);
    }
    for (const { checkpoint, hops, named, records, segments, size, steps: s, name } of steps) {
      expect(sha(Buffer.from(canonical({ checkpoint, hops, named, records, segments, size, steps: s }))), name).toBe(byName.get(name).sha256);
    }
  });

  it('the histories of Adiri epochs are the ones that were judged, and their answers are the ones written by hand at C07', () => {
    for (const { name, expect: e, ...body } of ends) {
      expect(sha(Buffer.from(canonical(body))), name).toBe(byName.get(name).sha256);
      expect(e, name).toEqual(byName.get(name).expect);
    }
    expect(ends.length).toBeGreaterThan(50);
  });

  it('the reference says what is expected, for every vector', () => {
    for (const v of manifest.vectors) expect(v.oracles.reference, v.name).toEqual(v.expect);
  });

  it('the contracts do not contradict it, and were asked wherever they could judge', () => {
    // a contract may accept what only zkev/1 forbids; each such vector is named by its reason
    const stricter = new Set(['trailing_bytes', 'stack_missing', 'program_id', 'public_values_mismatch_between_stacks', 'step_hop_missing', 'step_record_missing', 'segment_missing']);
    const goodProof = /(^executed-with-state-cfdc0555|\/(proof-of-another-intent|authorization-of-another-intent|proof-claimed|event-for-not-proven|shown-as-proven|with-an-anchor-part|set-after-the-control-taken|proof-claimed-by-the-block|proof-in-the-wrong-part|later-proof-claimed-with-another-number|step-hex-upper-case))$/;
    let asked = 0;
    for (const v of manifest.vectors) {
      const s = v.oracles.solidity;
      expect(s, v.name).not.toBeNull();
      const said = [s.intent, s.steps, s.a, s.b].filter(Boolean);
      expect(said.length === 0 ? typeof s.why : s.why, v.name).toBe(said.length === 0 ? 'string' : null);
      if (said.length === 0) continue;
      asked++;
      if (v.class === 'steps') { // each proof alone: how steps join is not a question for a contract
        const changed = v.expect.reason === 'groth16_a' || /-from-another-(hash|validators|seconds|nanoseconds)$|(a-backfill-of-two-items|a-step-as-late-as-its-start|aggregate\/another-program|a-step-down-in-the-hop)$/.test(v.name);
        expect(said, v.name).toEqual([changed ? 'revert' : 'accept']);
      } else if (v.expect.verdict === 'verified') expect(said, v.name).not.toContain('revert');
      else if (!stricter.has(v.expect.reason) && !goodProof.test(v.name)) expect(said, v.name).toContain('revert');
    }
    expect(asked).toBeGreaterThanOrEqual(150);
  });

  // the names of 9.6 are newer than these vectors: test/zkev-authority.test.ts has a case for each
  it('every refusal name has a vector, and every reason is a name of the catalogue with that verdict', () => {
    const names = new Set<string>(json(SPEC + 'refusals.json').filter((r: any) => !r.section.startsWith('9.6') && r.section !== '9.8').map((r: any) => `${r.verdict} ${r.name}`)); // those have tests of their own
    const seen = new Set<string>();
    for (const { name, expect: e } of manifest.vectors) {
      if (e.verdict === 'verified') { expect(e.reason, name).toBeNull(); continue; }
      expect(names.has(`${e.verdict} ${e.reason}`), `${name}: ${e.verdict} ${e.reason}`).toBe(true);
      seen.add(`${e.verdict} ${e.reason}`);
    }
    for (const { want } of json('./fixtures/zk-v5/files.json').files) if (want !== 'verified') seen.add(want);
    expect([...names].filter((n) => !seen.has(n))).toEqual([]);
  });

  it('no answer says more than what is proven', () => {
    let not = 0;
    for (const { name, expect: e, answer: a } of cores) {
      if (e.verdict !== 'verified') { expect(a.headline, name).toBeUndefined(); continue; }
      const proven = a.outcome.authorization === 'proven_on_chain';
      expect(a.intentProven, name).toBe(proven);
      expect(a.headline.startsWith('Leg '), name).toBe(proven);
      expect(a.headline.startsWith('NOT SHOWN: that anyone signed transaction '), name).toBe(!proven);
      expect(a.notShown.includes('accumulate_not_proven'), name).toBe(!proven);
      expect(a.trust.includes('proof_systems'), name).toBe(proven);
      not += proven ? 0 : 1;
    }
    expect(not).toBeGreaterThan(10);
  });

  it('every file that gets past its shape fits the JSON schema', () => {
    const schema = json(SPEC + 'zkev1.schema.json');
    const ajv = new Ajv2020({ strict: false });
    const core = ajv.compile(schema);
    const whole = ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/file' });
    let n = 0;
    for (const v of cores) {
      if (['format', 'too_large', 'addition_unknown', 'version_unknown'].includes(v.expect.reason)) continue;
      const f = JSON.parse(bytesOf(v).toString());
      const valid = f.format === 'zkev-file/1' ? whole : core;
      expect(valid(f) || valid.errors, v.name).toBe(true);
      n++;
    }
    expect(n).toBeGreaterThan(900);
  });

  it('every verified core fits the JSON schema', () => {
    const valid = new Ajv2020({ strict: false }).compile(json(SPEC + 'zkev1.schema.json'));
    for (const v of cores) {
      const ok = v.expect.verdict === 'verified';
      if (ok) expect(valid(JSON.parse(bytesOf(v).toString())) || valid.errors, v.name).toBe(true);
    }
    expect(valid({ ...structuredClone(base.values().next().value), note: 1 })).toBe(false);
  });

  it('no file with a wrapped step is verified without a hop and a record for it', () => {
    const all = (p: any, files: any = {}): any[] => [...p.segments.flatMap((n: string) => JSON.parse(Buffer.from(files[n].slice(2), 'hex').toString()).steps), ...p.rest];
    let n = 0;
    const held = (name: string, steps: any, hops: any[], records: any[], files?: any): void => {
      for (const s of [...steps.backfills, steps.updates].flatMap((p: any) => all(p, files)).filter((x: any) => x.kind === 'wrapped')) {
        const hop = hops.filter((h: any) => h.from === s.from && h.to === s.to);
        expect(hop.length === 1 && hop[0].steps.length > 0 && hop[0].steps.every((x: any) => x.kind === 'direct'), name).toBe(true);
        expect(records.length, name).toBeGreaterThan(0);
        n++;
      }
    };
    for (const v of cores.filter((x) => x.expect.verdict === 'verified')) {
      const f = JSON.parse(bytesOf(v).toString());
      const of = (kind: string): any[] => (f.additions ?? []).filter((a: any) => a.kind === kind);
      const s = (f.core ?? f).authorization.steps;
      if (s !== null && (f.segments ?? []).length === 0) held(v.name, s, of('hop'), of('records'));
    }
    for (const v of steps.filter((x) => x.expect.verdict === 'verified')) held(v.name, v.steps, v.hops, v.records, v.segments);
    expect(n).toBeGreaterThan(10);
  });

  it('every segment file of a true path fits its schema and is named by its hash', () => {
    const schema = json(SPEC + 'zkev1.schema.json');
    const valid = new Ajv2020({ strict: false }).compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/segment' });
    let n = 0;
    for (const v of steps.filter((x) => x.expect.verdict === 'verified')) {
      for (const [name, hex] of Object.entries<string>(v.segments)) {
        const raw = Buffer.from(hex.slice(2), 'hex');
        const g = JSON.parse(raw.toString());
        expect(sha(raw), v.name).toBe(name);
        expect(canonical(g), v.name).toBe(raw.toString());
        expect(g.steps.length, v.name).toBe(v.size);
        // how many steps a segment holds is a rule with its own name (step_cut), not a matter of shape
        expect(valid(g) || valid.errors, v.name).toBe(true);
        n++;
      }
    }
    expect(n).toBeGreaterThan(10);
  });
});

describe('noble bn254 (1.9.7)', () => {
  it('pairs: e(aP, bQ) = e(P, Q)^(ab), and not for another product', () => {
    const { Fp12 } = bn254.fields;
    const [P, Q, a, b] = [bn254.G1.ProjectivePoint.BASE, bn254.G2.ProjectivePoint.BASE, 123456789n, 987654321n];
    const left = bn254.pairing(P.multiply(a), Q.multiply(b));
    expect(Fp12.eql(left, Fp12.pow(bn254.pairing(P, Q), a * b))).toBe(true);
    expect(Fp12.eql(left, Fp12.pow(bn254.pairing(P, Q), a * b + 1n))).toBe(false);
  });

  it('judges every pair of real and damaged proofs as the reference and the contracts do', () => {
    const b = (h: string): Buffer => Buffer.from(h.slice(2), 'hex');
    for (const p of pairs) {
      let reason: string | null;
      if ([p.programA, p.programB, p.proofA, p.proofB].includes(null)) reason = 'stack_missing';
      else if (p.publicValuesA !== p.publicValuesB) reason = 'public_values_mismatch_between_stacks';
      else if (!p.programs.some(([x, y]: string[]) => x === p.programA && y === p.programB)) reason = 'program_id';
      else reason = checkA(b(p.programA), b(p.publicValuesA), b(p.proofA)) ?? checkB(b(p.programB), b(p.publicValuesB), b(p.proofB));
      expect(reason, p.name).toBe(p.expect.reason);
    }
  });
});

describe('release list', () => {
  const list = json(SPEC + 'release-list.json');
  const sources = json(SPEC + 'records/SOURCES.json');

  it('is canonical and valid, and goes on from the one that the vectors were judged with', () => {
    expect(file(SPEC + 'release-list.json').toString()).toBe(canonical(list) + '\n');
    const before = json('./fixtures/zk-release/list-of-the-vectors.json');
    expect(sha(Buffer.from(canonical(before)))).toBe(manifest.releaseListSha256);
    expect(list.releases.slice(0, before.releases.length)).toEqual(before.releases);
    expect(Number(list.readAt)).toBeGreaterThanOrEqual(Number(before.readAt));
    const valid = new Ajv2020({ strict: false }).compile(json(SPEC + 'release.schema.json'));
    expect(valid(list) || valid.errors).toBe(true);
  });

  it('holds only addresses, program ids and code hashes that stand in a record, and the records are the ones named', () => {
    const records = Object.keys(sources).map((n) => {
      expect(sha(file(SPEC + 'records/' + n)), n).toBe(sources[n].sha256);
      return file(SPEC + 'records/' + n).toString().toLowerCase();
    }).join('\n');
    for (const r of list.releases) {
      for (const d of r.deployments) {
        for (const [k, v] of Object.entries(d)) {
          if (typeof v === 'string' && v.startsWith('0x')) expect(records.includes(v), `${r.id} ${d.partition} ${d.chainId} ${k}`).toBe(true);
        }
      }
    }
  });

  it("keeps each light client's own checkpoint in every release", () => {
    const own = json(SPEC + 'records/checkpoints.json').chains;
    for (const r of list.releases) {
      for (const d of r.deployments) {
        for (const [k, v] of Object.entries(d.checkpoint)) expect(own[d.chainId][d.lightClient][k], `${r.id} ${d.partition} ${d.chainId} ${k}`).toBe(v);
      }
    }
  });

  it('no tool holds an address of a deployment', () => {
    const dir = new URL('../tools/zkev/', import.meta.url);
    const code = readdirSync(dir).filter((f) => /\.(py|mjs)$/.test(f)).map((f) => [f, readFileSync(new URL(f, dir), 'utf8').toLowerCase()] as const);
    expect(code.length).toBeGreaterThan(8);
    for (const d of list.releases.flatMap((r: any) => r.deployments)) {
      for (const k of ['adapter', 'anchor', 'lightClient', 'verifierA', 'verifierB']) {
        for (const [f, t] of code) expect(t.includes(d[k].slice(2)), `${f} holds the ${k} ${d[k]}`).toBe(false);
      }
    }
    expect(existsSync(new URL('gen_release.py', dir))).toBe(true);
  });
});
