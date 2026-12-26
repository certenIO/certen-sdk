/** Midnight entries whose payment is proven by statement version 5: Go and TypeScript answer the same, name by name. */
import { describe, expect, it } from 'vitest';
import { blob, comparable, goAnswer, runVector, unhex, XVEC, XVEC_V5 } from './helpers/mn-xvec.js';
import { parseRelease } from '../src/mn/release.js';
import { verifyEntryWithChecker } from '../src/mn/verify.js';
import { STATEMENT_ID_V5, headerWords } from '../src/mn/statement.js';

const V = XVEC_V5.vectors;
const answers = (reason: string): number => V.filter((v) => v.authorization.reason === reason).length;

describe('Midnight entries of statement version 5', () => {
  it('has every refusal of the statement, and both versions accepted', () => {
    expect(['', 'statement:2', 'statement:3', 'statement:4', 'statement:5', 'statement:7', 'statement:9', 'binding', 'header_unknown', 'headers:refs', 'proof', 'request:proof_length', 'commitment', 'leaf_mismatch', 'release:parse'].map((r) => [r, answers(r) > 0]).filter(([, x]) => !x)).toEqual([]);
    const ok = V.filter((v) => v.authorization.result === 'verified').map((v) => v.name);
    expect(ok).toContain('version 5');
    expect(ok).toContain('version 4 beside it');
    expect(V.length).toBe(78);
  });
  V.forEach((v) => it(`${v.name}: ${v.authorization.result} ${v.authorization.reason}`, () => expect(comparable(runVector(v))).toEqual(goAnswer(v))));
});

describe('a release', () => {
  const of = (name: string) => parseRelease(blob(V.find((v) => v.name === name)!.release));
  it('names the programs and rules of version 5 apart from those of version 4', () => {
    const [with5, without] = [of('version 5'), of('release without version 5')];
    expect(with5.intent.v5).not.toBeNull();
    expect(with5.intent.v4).toEqual(without.intent.v4);
    expect(with5.intent.v5).not.toEqual(with5.intent.v4);
    expect(with5.statement.rules).toEqual([131081n]);
    expect(without.intent.v5).toBeNull();
    expect(without.statement.rules).toEqual([]);
    expect(parseRelease(blob(XVEC.vectors[0]!.release)).intent.v5).toBeNull();
  });
  it('has its proofs checked against the programs of the version of the statement', () => {
    for (const [name, of5] of [['version 5', true], ['version 4 beside it', false]] as const) {
      const v = V.find((x) => x.name === name)!;
      const asked: unknown[] = [];
      verifyEntryWithChecker(blob(v.entry), blob(v.release), { releaseSha256: unhex(v.releaseSha256), bundles: v.bundles.map(blob) }, { checkPair: (a, b) => { asked.push([a, b]); return null; } });
      const { intent } = of(name);
      const ids = of5 ? intent.v5! : intent.v4;
      expect(asked).toContainEqual([ids.a, ids.b]);
      expect(asked).not.toContainEqual([(of5 ? intent.v4 : intent.v5!).a, (of5 ? intent.v4 : intent.v5!).b]);
    }
  });
  it('the id of version 5, and the headers that a statement names', () => {
    expect(STATEMENT_ID_V5).toEqual(unhex('098456b7e2ab940f008ec357180da611a24ed5f11e15190aa3f334c651a4c456'));
    expect([headerWords(new Uint8Array(544)).length, headerWords(new Uint8Array(608)).length]).toEqual([2, 3]);
  });
});
