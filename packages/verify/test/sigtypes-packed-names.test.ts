// A program that packs this package into one file renames a class whose name is taken there. The reader must not depend on that name.
import { core } from 'accumulate-sdk-opendlt';
import { describe, expect, it } from 'vitest';
import { unionMember } from '../src/sigtypes/wire.js';

const UNIONS = ['Account', 'Signature', 'TransactionBody', 'KeyPageOperation', 'AccountAuthOperation', 'DataEntry'];
const classes = Object.entries(core).filter((e): e is [string, any] => typeof e[1] === 'function');
const members = (): Record<string, string> =>
  Object.fromEntries(UNIONS.flatMap((u) => Array.from({ length: 256 }, (_, t) => {
    try { return [`${u} ${t}`, unionMember(u, BigInt(t))]; } catch { return [`${u} ${t}`, 'none']; }
  })));

describe('the class of a union value, when the classes have other names', () => {
  it('is the same as before', () => {
    const before = members();
    expect(before['Account 9']).toBe('KeyPage');
    expect(Object.values(before).filter((x) => x !== 'none').length).toBeGreaterThan(80);
    const names = classes.map(([, c]) => c.name);
    try {
      for (const [k, c] of classes) Object.defineProperty(c, 'name', { value: `${k}$1`, configurable: true });
      expect(members()).toEqual(before);
    } finally {
      classes.forEach(([, c], i) => Object.defineProperty(c, 'name', { value: names[i], configurable: true }));
    }
  });
});
