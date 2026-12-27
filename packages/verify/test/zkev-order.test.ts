// The vectors for the order of the checks of zkev/1 (ZKEV1 8) and for its limits (2.1): that they are the ones that the verifier in Go has, and the ones that
// helpers/zkev-order-cases.ts makes. What a verifier says of each is asked in zkev.test.ts, with all other cases.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { launchVectors, ORDER } from './helpers/zkev-order-cases.js';

const root = new URL('../', import.meta.url);
const read = (p: string): Buffer => readFileSync(new URL(p, root));
const sha = (b: Buffer): string => '0x' + createHash('sha256').update(b).digest('hex');
const kept = new Map<string, any>();
const load = (p: string): any => kept.get(p) ?? kept.set(p, JSON.parse(read(p).toString('utf8'))).get(p);

describe('the vectors for the order of the checks', () => {
  it('the vectors with two faults are the bytes that the Go verifier keeps', () => {
    const { files, source } = load(ORDER + 'MANIFEST.json');
    const all = readdirSync(new URL(ORDER, root), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'MANIFEST.json').length;
    expect(all).toBe(Object.keys(files).length);
    for (const [name, hash] of Object.entries(files)) expect(sha(read(ORDER + name)), name).toBe(hash);
    expect(source['order-vectors.json']).toBe('certen-proofs-service 21d1529f8854761ac439245c9f2b38dd04c85e62 pkg/zkev/testdata/order-vectors.json');
    expect([load(ORDER + 'order-vectors.json').length, load(ORDER + 'made-vectors.json').length]).toEqual([39, 46]);
  });

  it('the files with a launch set of their own, or with a CONTROL of such a kernel, are the ones that the helper makes. ZKEV_ORDER_WRITE=1 writes them and the manifest', () => {
    const launch = launchVectors(load);
    const others = load(ORDER + 'made-vectors.json').filter((v: { name: string }) => !/^(launch-set|control)\//.test(v.name));
    const text = '[\n' + [...others, ...launch].map((v) => JSON.stringify(v)).join(',\n') + '\n]\n';
    if (process.env.ZKEV_ORDER_WRITE === '1') {
      writeFileSync(new URL(ORDER + 'made-vectors.json', root), text);
      const m = load(ORDER + 'MANIFEST.json');
      writeFileSync(new URL(ORDER + 'MANIFEST.json', root), JSON.stringify({ ...m, files: { ...m.files, 'made-vectors.json': sha(Buffer.from(text)) } }, null, 1) + '\n');
    }
    expect(read(ORDER + 'made-vectors.json').toString('utf8') === text).toBe(true);
  });
});
