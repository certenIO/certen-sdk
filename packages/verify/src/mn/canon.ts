/**
 * JSON as the Midnight attestor's Go code reads and writes it (midnight-attestor pkg/canon, pkg/wire; DESIGN_SPEC 9 W3).
 *
 * parseJson reads any JSON text into a tree that keeps every key in document order and every number as its literal; canonParse is
 * canon.Parse (UTF-8, no duplicate key, numbers only Uint<32>, and the bytes must be exactly the canonical encoding of what they hold);
 * canonEncode is canon.Encode (keys sorted by code point, no whitespace, only the escapes JSON requires, \u00xx in lower case).
 */

export type JValue =
  | { readonly t: 'obj'; readonly entries: readonly (readonly [string, JValue])[] }
  | { readonly t: 'arr'; readonly items: readonly JValue[] }
  | { readonly t: 'str'; readonly v: string }
  | { readonly t: 'num'; readonly raw: string }
  | { readonly t: 'bool'; readonly v: boolean }
  | { readonly t: 'null' };

export class JsonError extends Error {}
const fail = (why: string): never => {
  throw new JsonError(why);
};

const WS = new Set([' ', '\t', '\n', '\r']);

/** Any JSON text (RFC 8259 grammar, as encoding/json reads it). Duplicate keys are refused when noDuplicates is set. */
export function parseJson(text: string, opts: { noDuplicates: boolean; maxDepth?: number } = { noDuplicates: true }): JValue {
  let i = 0;
  const maxDepth = opts.maxDepth ?? 10000;
  const ws = (): void => {
    while (i < text.length && WS.has(text[i]!)) i++;
  };
  const str = (): string => {
    if (text[i] !== '"') fail('string expected');
    i++;
    let out = '';
    for (;;) {
      if (i >= text.length) fail('unterminated string');
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return out;
      }
      if (c < 0x20) fail('control character in a string');
      if (c !== 0x5c) {
        out += text[i];
        i++;
        continue;
      }
      const e = text[i + 1];
      i += 2;
      switch (e) {
        case '"': out += '"'; break;
        case '\\': out += '\\'; break;
        case '/': out += '/'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'u': {
          const h = text.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(h)) fail('bad \\u escape');
          i += 4;
          let cp = parseInt(h, 16);
          if (cp >= 0xd800 && cp < 0xdc00 && text.slice(i, i + 2) === '\\u' && /^[dD][c-fC-F][0-9a-fA-F]{2}$/.test(text.slice(i + 2, i + 6))) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (parseInt(text.slice(i + 2, i + 6), 16) - 0xdc00);
            i += 6;
          } else if (cp >= 0xd800 && cp < 0xe000) cp = 0xfffd;
          out += String.fromCodePoint(cp);
          break;
        }
        default:
          fail('bad escape');
      }
    }
  };
  const value = (depth: number): JValue => {
    if (depth > maxDepth) fail('exceeded max depth');
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const entries: [string, JValue][] = [];
      const seen = new Set<string>();
      ws();
      if (text[i] === '}') {
        i++;
        return { t: 'obj', entries };
      }
      for (;;) {
        ws();
        const k = str();
        if (opts.noDuplicates && seen.has(k)) fail(`duplicate key ${JSON.stringify(k)}`);
        seen.add(k);
        ws();
        if (text[i] !== ':') fail('colon expected');
        i++;
        entries.push([k, value(depth + 1)]);
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return { t: 'obj', entries };
        }
        fail('comma or } expected');
      }
    }
    if (c === '[') {
      i++;
      const items: JValue[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return { t: 'arr', items };
      }
      for (;;) {
        items.push(value(depth + 1));
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return { t: 'arr', items };
        }
        fail(', or ] expected');
      }
    }
    if (c === '"') return { t: 'str', v: str() };
    for (const [lit, v] of [['true', { t: 'bool', v: true }], ['false', { t: 'bool', v: false }], ['null', { t: 'null' }]] as const) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return v as JValue;
      }
    }
    const m = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 4096));
    if (!m || m[0] === '' || m[0] === '-') fail('value expected');
    i += m![0].length;
    return { t: 'num', raw: m![0] };
  };
  const v = value(1);
  ws();
  if (i !== text.length) fail('data after the value');
  return v;
}

/** The leading part of a JSON text that is one value, and whether only whitespace follows it (encoding/json's Decode, then Token). */
export const isWs = (c: string): boolean => WS.has(c);

const utf8 = new TextDecoder('utf-8', { fatal: true });
const enc = new TextEncoder();

/** Code-point order of two strings. */
export function codePointLess(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < x.length && i < y.length; i++) {
    const p = x[i]!.codePointAt(0)!;
    const q = y[i]!.codePointAt(0)!;
    if (p !== q) return p - q;
  }
  return x.length - y.length;
}

function encStr(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

function encode(v: JValue): string {
  switch (v.t) {
    case 'obj': {
      const es = [...v.entries].sort((a, b) => codePointLess(a[0], b[0]));
      return '{' + es.map(([k, x]) => encStr(k) + ':' + encode(x)).join(',') + '}';
    }
    case 'arr':
      return '[' + v.items.map(encode).join(',') + ']';
    case 'str':
      return encStr(v.v);
    case 'num':
      return v.raw;
    case 'bool':
      return v.v ? 'true' : 'false';
    case 'null':
      return 'null';
  }
}

/** canon.Encode. */
export const canonEncode = (v: JValue): Uint8Array => enc.encode(encode(v));

function onlyUint32(v: JValue): void {
  if (v.t === 'num') {
    if (/[.eE+-]/.test(v.raw)) fail(`number ${v.raw} is not a Uint<32>`);
    if (!/^(0|[1-9][0-9]*)$/.test(v.raw) && !/^[0-9]+$/.test(v.raw)) fail('number');
    if (BigInt(v.raw) > 0xffffffffn) fail(`number ${v.raw} is not a Uint<32>`);
  } else if (v.t === 'obj') v.entries.forEach(([, x]) => onlyUint32(x));
  else if (v.t === 'arr') v.items.forEach(onlyUint32);
}

/** canon.Parse: the value, or a JsonError. */
export function canonParse(data: Uint8Array): JValue {
  let text: string;
  try {
    text = utf8.decode(data);
  } catch {
    return fail('not UTF-8');
  }
  // a BOM is not JSON; TextDecoder would drop it silently
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) fail('not JSON');
  const v = parseJson(text, { noDuplicates: true });
  onlyUint32(v);
  const again = canonEncode(v);
  if (again.length !== data.length || again.some((b, k) => b !== data[k])) fail('not in canonical form');
  return v;
}

// ── builders (canon.Obj, Arr, Str, Num, Dec, Hex) ──────────────────────────────────────────────────────────────────────────────────

export const obj = (m: Record<string, JValue>): JValue => ({ t: 'obj', entries: Object.entries(m) });
export const arr = (...items: JValue[]): JValue => ({ t: 'arr', items });
export const str = (v: string): JValue => ({ t: 'str', v });
export const num = (n: number): JValue => ({ t: 'num', raw: String(n) });
export const dec = (n: bigint): JValue => ({ t: 'str', v: n.toString(10) });
export const hexv = (b: Uint8Array): JValue => ({ t: 'str', v: '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') });
