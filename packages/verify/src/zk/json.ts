/** The canonical JSON of ZKEV1 2.1, and shapes: what keys an object has, and what a leaf may be. */
import { ascii, type Hex } from './bytes.js';
import { need } from './refusal.js';

export const MAX_FILE = 64 * 1024 * 1024;
export const MAX_NODES = 8192;
/** The limits of an authority addition (9.6). */
const AUTHORITY = { accounts: 256, hops: 255, nodes: 65_536 };

const text = (s: string): string => JSON.stringify(s).replace(/[\x7f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** One text for one value: keys in order, no white space, and only ASCII. */
export function canonicalText(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonicalText).join(',') + ']';
  if (typeof v === 'string') return text(v);
  if (v === null || typeof v !== 'object') return String(v);
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().map((k) => text(k) + ':' + canonicalText(o[k])).join(',') + '}';
}
export const canonical = (v: unknown): Uint8Array => ascii(canonicalText(v));

/** Reads an object and refuses what is not in the canonical bytes: another order, a key twice, a fraction, a space. */
export function parse(raw: Uint8Array): Record<string, unknown> {
  need(raw.length <= MAX_FILE, 'too_large', 'the file');
  const said = new TextDecoder('utf-8', { ignoreBOM: true }).decode(raw); // a byte above 127 gives a character that the canonical text never has
  let v: unknown;
  let again: string | undefined;
  try {
    v = JSON.parse(said);
    again = canonicalText(v);
  } catch {
    // not JSON, or nested too deep to be a file of ours: refused in the next line
  }
  need(again === said, 'format', 'the bytes are not the canonical encoding');
  need(typeof v === 'object' && v !== null && !Array.isArray(v), 'format', 'not an object');
  return v as Record<string, unknown>;
}

/** A shape: it throws `format` for another value. T is the type of what it lets through. */
export interface Shape<T> { (v: unknown, at: string): void; readonly type?: T }
export type Of<S> = S extends Shape<infer T> ? T : never;
type Fields = Record<string, Shape<any>>;
type Obj<F extends Fields> = { [K in keyof F]: Of<F[K]> };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sameKeys = (v: Record<string, unknown>, f: Fields): boolean => Object.keys(v).length === Object.keys(f).length && Object.keys(f).every((k) => Object.hasOwn(v, k));

export const leaf = <T>(test: (v: unknown) => boolean): Shape<T> => (v, at) => need(test(v), 'format', at);
export const obj = <F extends Fields>(f: F): Shape<Obj<F>> => (v, at) => {
  need(isObject(v) && sameKeys(v, f), 'format', at + ': no object, or unknown or missing keys');
  for (const k of Object.keys(f)) f[k]!(v[k], at + '.' + k);
};
export const list = <T>(s: Shape<T>): Shape<T[]> => (v, at) => {
  need(Array.isArray(v), 'format', at + ': no list');
  v.forEach((x, i) => s(x, `${at}[${i}]`));
};
export const orNull = <T>(s: Shape<T>): Shape<T | null> => (v, at) => {
  if (v !== null) s(v, at);
};
/** One of several objects, told apart by their keys. */
export const either = <F extends Fields[]>(...forms: F): Shape<{ [I in keyof F]: Obj<F[I]> }[number]> => (v, at) => {
  const f = isObject(v) ? forms.find((x) => sameKeys(v, x)) : undefined;
  need(f !== undefined, 'format', at + ': none of the forms');
  obj(f)(v, at);
};
/** One of several objects, told apart by `kind`. */
export const kinds = <F extends Record<string, Fields>>(forms: F): Shape<{ [K in keyof F]: Obj<F[K]> & { kind: K } }[keyof F]> => (v, at) => {
  const f = isObject(v) && Object.hasOwn(forms, v.kind as string) ? forms[v.kind as string] : undefined;
  need(f !== undefined, 'format', at + '.kind');
  obj({ ...f, kind: anyText })(v, at);
};

const anyText = leaf<string>((v) => typeof v === 'string');
/** n bytes, or any number of them. */
export const bytes = (n?: number): Shape<Hex> => {
  const p = new RegExp(n === undefined ? '^0x(?:[0-9a-f]{2})*$' : `^0x[0-9a-f]{${2 * n}}$`);
  return leaf((v) => typeof v === 'string' && p.test(v));
};
/** A whole number in decimal text, below 2^bits. */
export const num = (bits: number): Shape<string> => leaf((v) => typeof v === 'string' && /^(?:0|[1-9][0-9]{0,77})$/.test(v) && BigInt(v) < 1n << BigInt(bits));
export const small = (low: number, high: number): Shape<number> => leaf((v) => Number.isInteger(v) && (v as number) >= low && (v as number) <= high);
export const oneOf = <const A extends readonly string[]>(...a: A): Shape<A[number]> => leaf((v) => a.includes(v as string));
export const plain: Shape<string> = leaf((v) => typeof v === 'string' && v.length <= 4096 && /^[\x20-\x7e]*$/.test(v));
export const yesNo: Shape<boolean> = leaf((v) => typeof v === 'boolean');
export const anything: Shape<unknown> = () => undefined;

/** 2.1: a set of nodes above what this verifier takes. */
export function sized(v: unknown): void {
  if (Array.isArray(v)) v.forEach(sized);
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) {
      need(k !== 'nodes' || (x as unknown[]).length <= MAX_NODES, 'too_large', 'nodes');
      sized(x);
    }
  }
}

/** The same for an authority addition, whose nodes are counted together. */
export function sizedAuthority(a: { accounts: readonly { chains: readonly { nodes: readonly unknown[] }[]; path: readonly unknown[] }[] }): void {
  need(a.accounts.length <= AUTHORITY.accounts, 'too_large', 'accounts');
  need(a.accounts.every((x) => x.path.length <= AUTHORITY.hops), 'too_large', 'path');
  need(a.accounts.flatMap((x) => x.chains).reduce((n, c) => n + c.nodes.length, 0) <= AUTHORITY.nodes, 'too_large', 'nodes');
}
