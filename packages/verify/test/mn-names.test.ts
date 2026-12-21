/**
 * The fixtures of the Midnight entry module are the bytes their sources wrote (test/fixtures/mn/MANIFEST.json), and its refusal names are
 * the Go module's Names: the same list in the same order, each answered by some Go-written vector. Go answers thirteen more `header:` names
 * of the light-client rules than its Names lists; each of those is answered by a vector too.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonParse } from '../src/mn/canon.js';
import { MIDNIGHT_ENTRY_REFUSALS } from '../src/mn/verify.js';
import { blob, fixture, XVEC, XVEC_RAW, XVEC_REVIEW1 } from './helpers/mn-xvec.js';

const manifest = JSON.parse(fixture('MANIFEST.json').toString('utf8')) as { sha256: Record<string, string> };
const HEADER_RULES_BEYOND_NAMES = [
  'header:AlreadyStored', 'header:BadPublicValuesLength', 'header:HeaderFromTheFuture', 'header:NotBeforeHead', 'header:NotBelowHead', 'header:NotForward',
  'header:NotFromAStoredHeader', 'header:NotOneHop', 'header:TimeWentBack', 'header:ValidatorSetChanged', 'header:ValueOutOfRange', 'header:WrongGuestVersion',
  'header:WrongStatement',
];

describe('Midnight entry fixtures and names', () => {
  it('holds every fixture byte for byte as the manifest names it', () => {
    for (const [name, sum] of Object.entries(manifest.sha256)) expect([name, createHash('sha256').update(fixture(name)).digest('hex')]).toEqual([name, sum]);
    expect(createHash('sha256').update(XVEC_RAW).digest('hex')).toBe(manifest.sha256['zkevmn-xvec.json']);
    expect(XVEC.format).toBe('certen-mn4-xvec/1');
    expect(XVEC.vectors.length).toBe(480);
    expect(XVEC.canon.length).toBe(4);
  });

  it("answers by the Go module's Names, in its order", () => {
    expect([...MIDNIGHT_ENTRY_REFUSALS]).toEqual(XVEC.names);
  });

  it('has a Go-written vector for every name, and no answer outside Names but the light-client rules', () => {
    const answered = new Set<string>();
    for (const v of [...XVEC.vectors, ...XVEC_REVIEW1.vectors]) for (const r of [v.authorization.reason, v.execution.reason]) if (r !== '') answered.add(r);
    expect(MIDNIGHT_ENTRY_REFUSALS.filter((n) => !answered.has(n))).toEqual([]);
    expect([...answered].filter((n) => !MIDNIGHT_ENTRY_REFUSALS.includes(n)).sort()).toEqual(HEADER_RULES_BEYOND_NAMES);
  });

  it("orders keys by code point as Go's canon.Parse does: U+FFFF before U+10000, U+E000 before U+1F600", () => {
    for (const c of XVEC.canon) {
      let ok = true;
      try {
        canonParse(blob(c.bytes));
      } catch {
        ok = false;
      }
      expect([c.bytes, ok]).toEqual([c.bytes, c.ok]);
    }
    expect(XVEC.canon.map((c) => c.ok)).toEqual([true, false, true, false]);
  });
});
