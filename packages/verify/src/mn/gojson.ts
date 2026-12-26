/**
 * What Go's encoding/json does when it decodes a JSON value into the structs of the Midnight attestor (DisallowUnknownFields on):
 * a key names a field by its exact name or, failing that, by Go's case folding; a later key overwrites what an earlier one set, and a
 * struct already in place is decoded into, not replaced; null leaves a string, a number or a struct as it was and makes a slice nil;
 * a value of another type, a number out of range and an unknown key are errors. The Go code the module mirrors only asks whether
 * decoding failed, so the first error is enough.
 */
import type { JValue } from './canon.js';

export type Schema =
  | { readonly k: 'string' }
  | { readonly k: 'int'; readonly min: bigint; readonly max: bigint }
  | { readonly k: 'raw' }
  | { readonly k: 'slice'; readonly of: Schema }
  /** *T: null while nothing named it, and again after a null. */
  | { readonly k: 'ptr'; readonly of: Schema }
  | { readonly k: 'struct'; readonly fields: readonly (readonly [string, Schema])[]; readonly exact?: boolean };

export class GoDecodeError extends Error {}
const bad = (why: string): never => {
  throw new GoDecodeError(why);
};

export const S: Schema = { k: 'string' };
export const RAW: Schema = { k: 'raw' };
export const U8: Schema = { k: 'int', min: 0n, max: 255n };
export const U32: Schema = { k: 'int', min: 0n, max: 0xffffffffn };
export const INT: Schema = { k: 'int', min: -(1n << 63n), max: (1n << 63n) - 1n };
export const slice = (of: Schema): Schema => ({ k: 'slice', of });
export const ptr = (of: Schema): Schema => ({ k: 'ptr', of });
export const struct = (fields: Record<string, Schema>, exact = false): Schema => ({ k: 'struct', fields: Object.entries(fields), exact });

/** encoding/json's foldName: every rune to the smallest rune of its Go SimpleFold set (src/s3/fold.ts, from a Go-written table). */
export { foldName } from '../s3/fold.js';
import { foldName } from '../s3/fold.js';

/** A Go value: string, bigint, JValue (raw) or undefined (nil raw), array or null (slice), record (struct). */
export type GoValue = string | bigint | JValue | undefined | GoValue[] | null | { [k: string]: GoValue };

export function zero(s: Schema): GoValue {
  switch (s.k) {
    case 'string': return '';
    case 'int': return 0n;
    case 'raw': return undefined;
    case 'slice': case 'ptr': return null;
    case 'struct': return Object.fromEntries(s.fields.map(([n, f]) => [n, zero(f)]));
  }
}

function intOf(raw: string, s: { min: bigint; max: bigint }): bigint {
  if (!/^-?(0|[1-9][0-9]*)$/.test(raw)) bad(`number ${raw} is not an integer`);
  // strconv.ParseUint takes no sign, not even "-0"
  if (s.min >= 0n && raw.startsWith('-')) bad(`number ${raw} is not unsigned`);
  const v = BigInt(raw);
  if (v < s.min || v > s.max) bad(`number ${raw} out of range`);
  return v;
}

/** Decode v into the place s, which holds cur. */
export function decodeInto(s: Schema, v: JValue, cur: GoValue = zero(s)): GoValue {
  if (s.k === 'raw') return v;
  if (v.t === 'null') return s.k === 'slice' || s.k === 'ptr' ? null : cur;
  switch (s.k) {
    case 'string':
      return v.t === 'str' ? v.v : bad('not a string');
    case 'int':
      return v.t === 'num' ? intOf(v.raw, s) : bad('not a number');
    case 'slice': {
      if (v.t !== 'arr') return bad('not an array');
      const old = Array.isArray(cur) ? cur : [];
      return v.items.map((x, i) => decodeInto(s.of, x, i < old.length ? old[i] : zero(s.of)));
    }
    case 'ptr':
      return decodeInto(s.of, v, cur === null ? zero(s.of) : cur);
    case 'struct': {
      if (v.t !== 'obj') return bad('not an object');
      const out: { [k: string]: GoValue } = { ...(cur as { [k: string]: GoValue }) };
      const exact = new Map(s.fields.map(([n, f]) => [n, f] as const));
      const folded = new Map<string, string>();
      for (const [n] of s.fields) if (!folded.has(foldName(n))) folded.set(foldName(n), n);
      for (const [k, x] of v.entries) {
        const name = exact.has(k) ? k : s.exact ? undefined : folded.get(foldName(k));
        if (name === undefined) bad(`unknown field ${JSON.stringify(k)}`);
        out[name!] = decodeInto(exact.get(name!)!, x, out[name!]);
      }
      return out;
    }
  }
}

/** Decode a whole value into a zero struct of schema s. */
export const decode = <T>(s: Schema, v: JValue): T => decodeInto(s, v) as unknown as T;
