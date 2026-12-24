/**
 * The quick set (`npm run test:quick`, vitest.quick.config.ts): the same files as the full suite, but of the big Go-written sweeps (the byte-level
 * corpora, the mutations of evidence 2.1, the certify1 differential) only the cases that bring something new: the first case of each kind of change with
 * each verdict Go gave it, and the first case of each verdict with each state or code. So every kind of change is judged with every verdict it can
 * have (its good and its bad cases), and every refusal Go names is reached once; only the repetitions are left to the full suite, `npm test`, which is
 * the one that counts. The sample is taken over the whole corpus before it is split into files, so a split corpus is not sampled once per file.
 */
export const QUICK = process.env.CERTEN_VERIFY_QUICK === '1';

/** The kind of a change: its first operation, without the path it is applied at and without the bytes or number it writes. */
export const kindOf = (op: string): string => op.split(' + ')[0]!.split('@')[0]!.replace(/([-_][0-9a-fx]+)+$/, '');

interface Case {
  op: string;
  expect: { v: string; code?: string; state?: { code: string } };
}

/** All of them, or in the quick set the cases that bring a new pair of kind and verdict, or of verdict and code. */
export function quickOf<T extends Case>(all: readonly T[]): T[] {
  return QUICK ? sampleOf(all) : [...all];
}

/** The pairs a case brings: its kind of change with its verdict, and its verdict with its state or code. */
export const pairsOf = (t: Case): string[] => [`kind ${kindOf(t.op)} ${t.expect.v}`, `code ${t.expect.v} ${t.expect.code ?? t.expect.state?.code ?? ''}`];

/** The cases that bring a pair not seen before, in the order of the corpus. */
export function sampleOf<T extends Case>(all: readonly T[]): T[] {
  const seen = new Set<string>();
  return all.filter((t) => {
    const pairs = pairsOf(t);
    const fresh = pairs.some((p) => !seen.has(p));
    for (const p of pairs) seen.add(p);
    return fresh;
  });
}
