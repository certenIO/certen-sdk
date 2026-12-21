/**
 * Part 3 of 4 of the Go/TypeScript cross-vectors of the Midnight entry module (test/helpers/mn-xvec.ts): every vector gives the same
 * verdicts and the same refusal names in TypeScript as in Go, or is a named difference.
 */
import { describe, expect, it } from 'vitest';
import { comparable, goAnswer, part, runVector, XVEC, NAMED_DIFFERENCE_SCRATCH_DIR } from './helpers/mn-xvec.js';

const sameInputs = (a: (typeof XVEC.vectors)[number], b: (typeof XVEC.vectors)[number]): boolean =>
  a.entry === b.entry && a.release === b.release && a.releaseSha256 === b.releaseSha256 && JSON.stringify(a.bundles) === JSON.stringify(b.bundles) &&
  JSON.stringify(a.checker) === JSON.stringify(b.checker);

describe('Midnight entry cross-vectors, part 3 of 4', () => {
  for (const v of part(2, 4)) {
    const at = XVEC.vectors.indexOf(v);
    if (v.tempDirIsFile === true) {
      it(`#${at} ${v.name}: named difference ${NAMED_DIFFERENCE_SCRATCH_DIR} (Go ${v.authorization.reason}; TypeScript has no scratch directory)`, () => {
        expect(v.authorization).toMatchObject({ result: 'refused', reason: 'internal' });
        const twin = XVEC.vectors.find((x) => x !== v && x.tempDirIsFile !== true && sameInputs(x, v));
        expect(twin, 'Go answered the same inputs with a working scratch directory').toBeDefined();
        expect(comparable(runVector(v))).toEqual(goAnswer(twin!));
      });
      continue;
    }
    it(`#${at} ${v.name}: ${v.authorization.result} ${v.authorization.reason}${v.authorization.missing} / ${v.execution.result} ${v.execution.reason}`, () => {
      expect(comparable(runVector(v))).toEqual(goAnswer(v));
    });
  }
});
