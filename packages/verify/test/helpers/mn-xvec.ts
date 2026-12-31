/**
 * The Go-written cross-vectors of the Midnight entry module (test/fixtures/mn/zkevmn-xvec.json, written by midnight-attestor pkg/zkevmn at
 * 1cc1943 with a recorder around Verify: every Verify call of its own tests, plus the vectors of an export test kept in the midnight-attestor repository) and the checker
 * seams they name, ported from the Go tests: the rebinding hook (hook_test.go), intentOnly and acceptAll (names_test.go), and the real
 * checkers. The Go hook and the real checker are memoised by input, as Go's memo is: the checkers are deterministic.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { groth16Checker, verifyEntryWithChecker, type CheckerError, type MnVerdict, type ProofChecker } from '../../src/mn/verify.js';

export interface XChecker { kind: string; base?: string; id?: string; err?: string; name?: string; panic?: boolean }
export interface XVec {
  name: string;
  entry: string;
  release: string;
  releaseSha256: string;
  bundles: string[];
  checker: XChecker;
  tempDirIsFile?: boolean;
  authorization: { result: string; reason: string; missing: string; labels: string[]; unverifiable: string[] };
  execution: { result: string; reason: string; threshold: number; power: number; recordId: string; labels: string[] };
}

const fixtures = new URL('../fixtures/mn/', import.meta.url);
export const XVEC_RAW = readFileSync(new URL('zkevmn-xvec.json', fixtures));
export const XVEC = JSON.parse(XVEC_RAW.toString('utf8')) as { format: string; source: string; names: string[]; vectors: XVec[]; canon: { bytes: string; ok: boolean }[]; blobs: Record<string, string> };
/** The vectors review 1 asked for, Go-written the same way (by a test kept in the midnight-attestor repository). */
export const XVEC_REVIEW1 = JSON.parse(readFileSync(new URL('zkevmn-xvec-review1.json', fixtures), 'utf8')) as { format: string; vectors: XVec[]; blobs: Record<string, string> };
/** Statement version 5, Go-written by the file beside it (midnight-attestor 0574622). */
export const XVEC_V5 = JSON.parse(readFileSync(new URL('zkevmn-xvec-v5.json', fixtures), 'utf8')) as { format: string; vectors: XVec[]; blobs: Record<string, string> };
/** Shared proofs and releases with `batch`, Go-written by the file beside it (midnight-attestor 58dafa6). */
export const XVEC_BATCH = JSON.parse(readFileSync(new URL('zkevmn-xvec-batch.json', fixtures), 'utf8')) as { format: string; vectors: XVec[]; blobs: Record<string, string> };
export const fixture = (name: string): Buffer => readFileSync(new URL(name, fixtures));

const blobCache = new Map<string, Uint8Array>();
export function blob(k: string): Uint8Array {
  let b = blobCache.get(k);
  if (b === undefined) {
    b = new Uint8Array(Buffer.from((XVEC.blobs[k] ?? XVEC_REVIEW1.blobs[k] ?? XVEC_V5.blobs[k] ?? XVEC_BATCH.blobs[k])!, 'base64'));
    blobCache.set(k, b);
  }
  return b;
}
export const unhex = (h: string): Uint8Array => new Uint8Array(Buffer.from(h.replace(/^0x/, ''), 'hex'));

const memo = new Map<string, CheckerError | null>();
/** The real checkers, memoised by the digest of their inputs. */
export const realMemo: ProofChecker = {
  checkPair(a, b, pv, pa, pb) {
    const h = createHash('sha256');
    for (const x of [a, b, pv, Uint8Array.of(0), pa, Uint8Array.of(0), pb]) h.update(x);
    const k = h.digest('hex');
    if (!memo.has(k)) memo.set(k, groth16Checker.checkPair(a, b, pv, pa, pb));
    return memo.get(k)!;
  },
};

/** Words 5, 6, 8, 9, 14: the words the Go vectors rebind from the real EVM-bound statement to the Midnight action. */
const REBOUND = new Set([5, 6, 8, 9, 14]);
function onlyRebound(pv: Uint8Array, base: Uint8Array): boolean {
  if (pv.length !== base.length || pv.length !== 608) return false;
  for (let i = 0; i < 19; i++) {
    if (REBOUND.has(i)) continue;
    for (let j = 32 * i; j < 32 * i + 32; j++) if (pv[j] !== base[j]) return false;
  }
  return true;
}
/** hook_test.go: a statement that differs from the base only in the rebound words is checked as the base statement, by the real checkers. */
export const hook = (base: Uint8Array): ProofChecker => ({
  checkPair: (a, b, pv, pa, pb) => realMemo.checkPair(a, b, onlyRebound(pv, base) ? base : pv, pa, pb),
});
export const acceptAll: ProofChecker = { checkPair: () => null };

const eqb = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export function checkerOf(c: XChecker): ProofChecker {
  switch (c.kind) {
    case 'real':
      return realMemo;
    case 'hook':
      return hook(unhex(c.base!));
    case 'acceptAll':
      return acceptAll;
    case 'intentOnly': {
      const base = hook(unhex(c.base!));
      const id = unhex(c.id!);
      return {
        checkPair(a, b, pv, pa, pb) {
          if (!eqb(a, id)) return base.checkPair(a, b, pv, pa, pb);
          if (c.panic) throw new Error('checker');
          switch (c.err) {
            case 'named':
              return { refusalName: c.name!, message: c.name! };
            case 'disagree':
              return { isCheckerDisagreement: true, message: 'p1 != p2' };
            case 'plain':
              return { message: 'x' };
            default:
              return null;
          }
        },
      };
    }
  }
  throw new Error(`no checker ${c.kind}`);
}

export const runVector = (v: XVec): MnVerdict =>
  verifyEntryWithChecker(blob(v.entry), blob(v.release), { releaseSha256: unhex(v.releaseSha256), bundles: v.bundles.map(blob) }, checkerOf(v.checker));

/** The comparable part of a verdict (Detail texts are not compared: they are prose). */
export function comparable(v: MnVerdict): Omit<XVec, 'name' | 'entry' | 'release' | 'releaseSha256' | 'bundles' | 'checker' | 'tempDirIsFile'> {
  const a = v.authorization;
  const e = v.execution;
  return {
    authorization: { result: a.result, reason: a.reason, missing: a.missing, labels: a.labels, unverifiable: a.unverifiable },
    execution: { result: e.result, reason: e.reason, threshold: e.threshold, power: e.power, recordId: e.recordId.replace(/^0x/, ''), labels: e.labels },
  };
}
export const goAnswer = (v: XVec): ReturnType<typeof comparable> => ({ authorization: v.authorization, execution: v.execution });

/**
 * Named differences: vectors where TypeScript cannot give Go's answer by construction. Go's replay writes a light-client store into a
 * scratch directory, and a scratch directory that cannot be made is `internal`; the TypeScript store lives in memory, has no scratch
 * directory and so cannot fail that way. Such a vector is answered as the same entry with a working directory: Go's own answer for
 * that is the vector recorded just before it, and the test holds TypeScript to it.
 */
export const NAMED_DIFFERENCE_SCRATCH_DIR = 'scratch-dir';

/**
 * Named difference: JSON nested thousands of levels deep. Go reads up to 10,000 levels without its stack mattering; the TypeScript reader
 * is recursive, and where the JavaScript stack ends (some thousands of levels, it depends on the runtime) both verdicts are `internal`.
 * TypeScript is only ever weaker there.
 */
export const NAMED_DIFFERENCE_DEEP_NESTING = 'deep-nesting';

/** The vectors of part i of n (the suite runs in parallel parts). */
export const part = (i: number, n: number): XVec[] => XVEC.vectors.filter((_, k) => k % n === i);
