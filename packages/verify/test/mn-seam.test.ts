/**
 * The proof check of the Midnight entry module cannot be replaced from outside: verifyMidnightEntry refuses an option it does not know by
 * name, `checker` first of all, and nothing the package publishes leads to the function that takes one (the tests' own seam).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import * as entryPoint from '../src/index.js';
import * as mn from '../src/mn/verify.js';

const dir = new URL('./fixtures/mn/first-midnight-payment/', import.meta.url);
const read = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`files/${n}`, dir)));
const set = JSON.parse(readFileSync(new URL('sets/eb1a6607ad6fccc9dfbb3280a29836e7c32f006a0752c4aa9d125a8c2d0dd403.json', dir), 'utf8')) as {
  entry: string; release: string; bundles: { sha256: string }[];
};
const payment = read(set.entry);
const release = read(set.release);
const good = { releaseSha256: new Uint8Array(createHash('sha256').update(release).digest()), bundles: set.bundles.map((b) => read(b.sha256)) };
const acceptAll = { checkPair: () => null };
const call = (o: unknown) => entryPoint.verifyMidnightEntry(payment, release, o as Parameters<typeof entryPoint.verifyMidnightEntry>[2]);

function refusedOption(o: unknown, option: string): void {
  const v = call(o);
  expect([v.authorization.result, v.authorization.reason, v.execution.result, v.execution.reason]).toEqual(['refused', 'options:unknown', 'refused', 'options:unknown']);
  expect(v.authorization.detail).toContain(option);
  expect(v.execution.detail).toContain(option);
}

describe('the proof check of verifyMidnightEntry', () => {
  it('cannot be passed as an option: `checker` is refused by name, whatever it holds', () => {
    for (const checker of [acceptAll, undefined, null, false, () => null]) refusedOption({ ...good, checker }, 'checker');
  });

  it('cannot be inherited: an options object or a polluted Object.prototype with a checker is refused', () => {
    refusedOption(Object.assign(Object.create({ checker: acceptAll }) as object, good), 'checker');
    const hidden = Object.create(Object.defineProperty({}, 'checker', { value: acceptAll, enumerable: false })) as object;
    refusedOption(Object.assign(hidden, good), 'checker');
    const proto = Object.prototype as unknown as Record<string, unknown>;
    proto.checker = acceptAll;
    try {
      refusedOption(good, 'checker');
    } finally {
      delete proto.checker;
    }
  });

  it('is not silently dropped with any other unknown option either: a misspelt name, a symbol, a hidden key', () => {
    refusedOption({ ...good, bundle: [] }, 'bundle');
    refusedOption({ ...good, releaseSha: good.releaseSha256 }, 'releaseSha');
    refusedOption({ ...good, [Symbol('proofs')]: 1 }, 'proofs');
    refusedOption(Object.defineProperty({ ...good }, 'trust', { value: 1, enumerable: false }), 'trust');
  });

  it('is not dropped when it is inherited and hidden: a class getter, a hidden key or a symbol on a prototype (M4 review 2 E2)', () => {
    class WithGetter {
      releaseSha256 = good.releaseSha256;
      bundles = good.bundles;
      get skipProofs(): boolean {
        return true;
      }
    }
    refusedOption(new WithGetter(), 'skipProofs');
    const hidden = Object.defineProperty({}, 'trust', { value: 1, enumerable: false });
    refusedOption(Object.assign(Object.create(hidden), good), 'trust');
    const sym = Symbol('proofs');
    refusedOption(Object.assign(Object.create({ [sym]: 1 }), good), 'proofs');
    class Plain {
      releaseSha256 = good.releaseSha256;
      bundles = good.bundles;
    }
    expect(call(new Plain()).authorization.reason).not.toBe('options:unknown');
  });

  it('refuses a key made enumerable on Object.prototype, and takes a plain object of another realm (M4 review 3 F2, F3)', () => {
    const proto = Object.prototype as unknown as Record<string, unknown>;
    proto.skipProofs = true;
    try {
      refusedOption({ ...good }, 'skipProofs');
    } finally {
      delete proto.skipProofs;
    }
    const foreign = runInNewContext('({})') as Record<string, unknown>;
    expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
    Object.assign(foreign, good);
    expect(call(foreign).authorization.reason).not.toBe('options:unknown');
    const foreignPolluted = runInNewContext('Object.prototype.trust = 1; ({})') as Record<string, unknown>;
    refusedOption(Object.assign(foreignPolluted, good), 'trust');
  });

  it('is not reachable from the entry point or a published subpath', () => {
    const internal = new Set<unknown>([mn.verifyEntryWithChecker, mn.groth16Checker]);
    expect([...internal].every((x) => x !== undefined)).toBe(true);
    const seen = new Set<unknown>();
    const walk = (x: unknown, at: string): void => {
      if (x === null || (typeof x !== 'object' && typeof x !== 'function') || seen.has(x)) return;
      seen.add(x);
      expect(internal.has(x), at).toBe(false);
      for (const k of Reflect.ownKeys(x)) {
        const d = Reflect.getOwnPropertyDescriptor(x, k);
        if (d !== undefined && 'value' in d) walk(d.value, `${at}.${String(k)}`);
      }
    };
    walk({ ...entryPoint }, 'index');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown>; main: string };
    expect(Object.keys(pkg.exports)).toEqual(['.', './package.json']);
    expect(pkg.exports['.']).toEqual({ types: './dist/index.d.ts', import: './dist/index.js', default: './dist/index.js' });
  });

  it('is not named by the published types', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const names = [...index.matchAll(/export (?:type )?\{([^}]*)\} from '\.\/mn\/[^']*'/g)].flatMap((m) => m[1]!.split(',').map((x) => x.trim())).sort();
    expect(names).toEqual(['MIDNIGHT_ENTRY_REFUSALS', 'MnAuthorization', 'MnExecution', 'MnVerdict', 'MnVerifyOptions', 'verifyMidnightEntry']);
    expect(index).not.toMatch(/export \* from '\.\/mn\//);
    const src = readFileSync(new URL('../src/mn/verify.ts', import.meta.url), 'utf8');
    const options = /export interface MnVerifyOptions \{([\s\S]*?)\n\}/.exec(src)![1]!;
    expect([...options.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1])).toEqual(['releaseSha256', 'bundles']);
  });
});
