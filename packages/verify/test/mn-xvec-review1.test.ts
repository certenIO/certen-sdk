/**
 * The Go-written vectors review 1 of the Midnight entry module asked for: broken UTF-8 in a release (one U+FFFD for each byte, as Go reads
 * it), power summed by member and not by signature, duplicate keys, a second leg's payload, a P_agg proof under a release without agg
 * programs, a statement id nobody knows, and deep nesting.
 */
import { describe, expect, it } from 'vitest';
import { blob, comparable, goAnswer, NAMED_DIFFERENCE_DEEP_NESTING, runVector, XVEC_REVIEW1 } from './helpers/mn-xvec.js';

const V = XVEC_REVIEW1.vectors;

/** The deepest nesting of arrays in a file. */
function depth(b: Uint8Array): number {
  let d = 0;
  let max = 0;
  for (const c of b) {
    if (c === 0x5b) max = Math.max(max, ++d);
    else if (c === 0x5d) d--;
  }
  return max;
}

describe('Midnight entry cross-vectors of review 1', () => {
  it('holds every group', () => {
    const groups = new Map<string, number>();
    for (const v of V) groups.set(v.name, (groups.get(v.name) ?? 0) + 1);
    expect(Object.fromEntries(groups)).toEqual({
      TestXvecReview1Operators: 171, TestXvecReview1Names: 110, TestXvecReview1Power: 8, TestXvecReview1DuplicateKeys: 7, TestXvecReview1TwoLegs: 6,
      TestXvecReview1Agg: 4, TestXvecReview1Depth: 12,
    });
  });

  V.forEach((v, i) => {
    const deep = Math.max(depth(blob(v.entry)), depth(blob(v.release)), ...v.bundles.map((b) => depth(blob(b))));
    const title = `#${i} ${v.name}: ${v.authorization.result} ${v.authorization.reason} / ${v.execution.result} ${v.execution.reason}`;
    if (deep > 1000) {
      it(`${title}: named difference ${NAMED_DIFFERENCE_DEEP_NESTING}, ${deep} levels`, () => {
        const got = comparable(runVector(v));
        if (got.authorization.reason === 'internal') expect([got.authorization.result, got.execution.result, got.execution.reason]).toEqual(['refused', 'refused', 'internal']);
        else expect(got).toEqual(goAnswer(v));
      });
      return;
    }
    it(title, () => {
      expect(comparable(runVector(v))).toEqual(goAnswer(v));
    });
  });
});
