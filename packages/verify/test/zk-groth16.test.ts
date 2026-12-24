// The Groth16 core of zkev/1 (OV-3): real and damaged proofs against the contracts and the reference, every bit class, points, pins, and what the
// code may import. The cases stand in helpers/groth16-cases.ts, so that the mutation and coverage runs use the same ones.
import { readdirSync, readFileSync } from 'node:fs';
import { bn254 } from '@noble/curves/bn254.js';
import { describe, expect, it } from 'vitest';
import * as api from '../src/zk/groth16/index.js';
import { cases } from './helpers/groth16-cases.js';

const root = new URL('../', import.meta.url);
const load = (p: string): any => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

describe('zkev/1 Groth16 core', () => {
  for (const c of cases(api, load)) it(c.name, () => expect(c.got()).toEqual(c.want));

  it('noble works on the pinned fields', () => {
    expect([bn254.fields.Fp.ORDER, bn254.fields.Fr.ORDER]).toEqual([api.P, api.R]);
  });

  it('reaches no network, file, clock or random source, and imports only noble and itself (V6)', () => {
    const dir = new URL('src/zk/', root);
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) {
      const text = readFileSync(new URL(f.replaceAll('\\', '/'), dir), 'utf8');
      const from = [...text.matchAll(/\bfrom\s+'([^']+)'/g)].map((m) => m[1]!);
      expect(from.filter((x) => !/^\.\.?\//.test(x) && !/^@noble\/(curves|hashes)\//.test(x)), f).toEqual([]);
      expect(text, f).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|XMLHttpRequest|WebSocket|\bprocess\.|\bglobalThis\b|Date\.now|Math\.random/);
    }
  });
});
