/** The field readers of midnight-attestor pkg/wire and pkg/zkevmn (fields): lowercase 0x-hex, fixed lengths, decimal Uint<64>. */

/** wire.Hex: an error text, or the bytes. n < 0: any length. */
export function readHex(s: string, n: number): Uint8Array | string {
  // strings.ToLower(s) != s also refuses any letter that has a lower case
  if (!s.startsWith('0x') || s.toLowerCase() !== s) return 'not lowercase 0x-hex';
  const h = s.slice(2);
  if (h.length % 2 !== 0 || !/^[0-9a-f]*$/.test(h)) return 'bad hex';
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  if (n >= 0 && b.length !== n) return `${b.length} bytes, want ${n}`;
  return b;
}

/** A decimal Uint<64>: no sign, no leading zero, in range; an error text, or the value. */
export function readDec(s: string): bigint | string {
  if (s === '' || (s.length > 1 && s[0] === '0') || !/^[0-9]+$/.test(s)) return 'not a canonical decimal';
  const v = BigInt(s);
  return v < 1n << 64n ? v : 'not a Uint<64>';
}

/** Readers that keep the first error in errs and give a zero value after it (zkevmn fields). */
export function hexField(errs: string[], name: string, s: string, n = -1): Uint8Array {
  const r = readHex(s, n);
  if (typeof r === 'string') {
    errs.push(`${name}: ${r}`);
    return new Uint8Array(n < 0 ? 0 : n);
  }
  return r;
}
export const h32Field = (errs: string[], name: string, s: string): Uint8Array => hexField(errs, name, s, 32);
export function decField(errs: string[], name: string, s: string): bigint {
  const r = readDec(s);
  if (typeof r === 'string') {
    errs.push(`${name} is not a decimal Uint<64>`);
    return 0n;
  }
  return r;
}
