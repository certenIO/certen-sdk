/** Byte strings, for this folder only. */
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A pinned constant: 0x and whole bytes in lower case. */
export const pinned = (hex: string): Uint8Array => Uint8Array.from({ length: hex.length / 2 - 1 }, (_, i) => parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16));

export function ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < b.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

export const reversed = (b: Uint8Array): Uint8Array => Uint8Array.from(b).reverse();

export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Whether a proof holds. An object and not a name or null, so that "no answer" cannot be read as "it holds". */
export type Held<Reason extends string> = { readonly holds: true } | { readonly holds: false; readonly reason: Reason };
export const HOLDS = Object.freeze({ holds: true } as const);
export const refused = <Reason extends string>(reason: Reason): Held<Reason> => ({ holds: false, reason });

/** A program id comes from the release list or from a file whose shape was checked: another length is a fault of the caller. */
export function needProgramId(b: Uint8Array): void {
  if (b.length !== 32) throw new RangeError(`a program id of ${b.length} bytes`);
}
