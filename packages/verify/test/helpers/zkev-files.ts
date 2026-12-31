// The zkev/1 vectors as the files they stand for, and what a verifier has to say of each. No test library here: tools use these too.
import { verifyBothStacks } from '../../src/zk/groth16/index.js';

export type Load = (path: string) => any;
const FIX = 'test/fixtures/zk/';

/** ZKEV1 2.1. Every string in these files is ASCII. */
export const canonicalText = (v: any): string => {
  if (Array.isArray(v)) return '[' + v.map(canonicalText).join(',') + ']';
  if (v !== null && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonicalText(v[k])).join(',') + '}';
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

/** The published list as it was when the vectors were judged: MANIFEST.json has its hash. How they fare with the list of today: zkev-shipped-list.test.ts. */
export const LIST_OF_THE_VECTORS = 'test/fixtures/zk-release/list-of-the-vectors.json';

export interface FileVector { name: string; base: string; expect: { verdict: string; reason: string | null }; answer: any; releaseList: string; require: string[]; trustedBlocks: { chainId: string; hash: string }[]; finality: any[] | null }
/** set: `core`, the vectors of the specification, or a set of test/fixtures/zk-order, which has release lists of its own and the same bases. */
export function fileVectors(load: Load, kept = new Map<string, any>(), set = 'core'): { vectors: FileVector[]; bytesOf: (v: FileVector) => Uint8Array; listOf: (v: FileVector) => any } {
  const bases = new Map<string, any>();
  const lists = new Map<string, any>([['release', load(LIST_OF_THE_VECTORS)]]);
  const get = (m: Map<string, any>, k: string, path: string): any => m.get(k) ?? m.set(k, load(path)).get(k);
  return {
    vectors: load(set === 'core' ? FIX + 'core-vectors.json' : `test/fixtures/zk-order/${set}-vectors.json`),
    bytesOf: (v: any) => kept.get('bytes ' + v.name) ?? kept.set('bytes ' + v.name, v.run ? Uint8Array.from(Buffer.alloc(v.run[1], v.run[0], 'hex')) : Uint8Array.from(Buffer.from(v.raw ?? canonicalText(apply(get(bases, v.base, `${FIX}bases/${v.base}.json`), v.ops ?? [])), 'latin1'))).get('bytes ' + v.name),
    listOf: (v) => get(lists, v.releaseList, (['hidden-row', 'twin-row'].includes(v.releaseList) ? 'test/fixtures/zk-order/' : FIX) + `release-lists/${v.releaseList}.json`),
  };
}

/** The stand-in for a finality module that a vector names: it takes exactly the proofs of its table. */
export const standIn = (table: any[] | null) => (table === null ? null : (evidence: Uint8Array, chainId: bigint, { number, hash }: { number: bigint; hash: string }, level: number) => {
  const p = table.find((x) => x.evidence === '0x' + Buffer.from(evidence).toString('hex'));
  if (p === undefined) return { holds: null, why: 'not in the table' } as const;
  return p.chainId === String(chainId) && p.number === String(number) && p.hash === hash && p.level === level ? { holds: true, restsOn: 'the table' } as const : { holds: false, why: 'it proves something else' } as const;
});

/** The parts of a verdict that a vector fixes. The first sentence for people is not built yet, so it is left out on both sides. */
export function answerOf(r: any): any {
  if (r.verdict === 'refused') return { evidenceHash: r.evidenceHash, evidenceSize: r.evidenceSize };
  const { actionKey, block, blocks, effects, evidenceHash, evidenceSize, intentProven, outcome } = r;
  const out: any = { actionKey, block, blocks, effects, evidenceHash, evidenceSize, intentProven, outcome, missing: [...new Set(r.checks.filter((c: any) => c.verdict === 'unverifiable').map((c: any) => c.reason))].sort() };
  if (r.verdict === 'verified') Object.assign(out, { kernelCall: r.checks.find((c: any) => c.id === 'kernel_call')?.detail ?? null, notShown: r.notShown, trust: r.trust });
  return out;
}

const seen = new Map<string, ReturnType<typeof verifyBothStacks>>();
const hexOf = (b: Uint8Array | null): string => (b === null ? '-' : Buffer.from(b).toString('hex'));
/** The real check of both proofs, done once for each pair: many vectors share their proofs. */
export const once: typeof verifyBothStacks = (a, b, programs) => {
  const k = [a.program, a.publicValues, a.proof, b.program, b.publicValues, b.proof, ...programs.flat()].map(hexOf).join();
  return seen.get(k) ?? seen.set(k, verifyBothStacks(a, b, programs)).get(k)!;
};
