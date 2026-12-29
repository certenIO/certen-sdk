/** The binary Accumulate transaction, read strictly (ZKEV1 7.1 and annex A.2). Header fields 3, 5, 6 and 8 are hashed and never read. Field 4, the metadata, and field 7, the
 * further approvers, are handed on and judged by nothing here (../../claims.ts, ../further.ts). */
import { asText, concat, equal, hex, sha256, unhex, type Hex } from '../bytes.js';
import { form } from '../refusal.js';

const LONGEST = 1 << 24;

class Reader {
  at = 0;
  constructor(readonly b: Uint8Array) {}
  get done(): boolean {
    return this.at === this.b.length;
  }
  /** A number: 7 bits a byte, the low ones first, in its shortest form. Each one is a field or a length, so one above 64 bits is refused where it is used. */
  number(): number {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      const c = this.b[this.at++];
      if (c === undefined) return form(false, 'a number runs past the end') as never;
      n += (c & 127) * scale;
      if (c < 128) {
        form(scale === 1 || c !== 0, 'a number is not in its shortest form');
        return n;
      }
    }
  }
  take(n: number): Uint8Array {
    form(n <= this.b.length - this.at, 'a value runs past the end');
    return this.b.subarray(this.at, (this.at += n));
  }
  value(): Uint8Array {
    const n = this.number();
    form(n < LONGEST, 'a value is too long');
    return this.take(n);
  }
  rest(): Uint8Array {
    return this.take(this.b.length - this.at);
  }
}

/** Accumulate's root of a list: a binary counter of full trees, then folded from the smallest up, the larger one on the left. */
export function merkleRoot(leaves: readonly Hex[]): Hex {
  const pair = (a: Hex, b: Hex): Hex => sha256(concat(unhex(a), unhex(b)));
  const full: (Hex | null)[] = [];
  for (let h of leaves) {
    let i = 0;
    for (; full[i]; i++) {
      h = pair(full[i]!, h);
      full[i] = null;
    }
    full[i] = h;
  }
  return full.filter((x) => x !== null).reduce((root, x) => pair(x!, root!))!;
}

export interface Transaction {
  hash: Hex;
  principal: string;
  /** field 4 of the header; null when it has none */
  metadata: Hex | null;
  /** field 7 of the header, each entry as it stands; empty when it has none */
  approvers: Uint8Array[];
  /** item 0 is the index, the others are the payloads */
  items: Uint8Array[];
  entryHash: Hex;
}

export function decodeTransaction(raw: Uint8Array): Transaction {
  const whole = new Reader(raw);
  form(whole.number() === 1, 'no header');
  const header = whole.value();
  form(whole.number() === 2, 'no body');
  const body = new Reader(whole.value());
  form(whole.done, 'bytes after the body');
  form(header.length !== 64, 'a header of 64 bytes');

  const h = new Reader(header);
  let last = 0;
  let principal: string | null = null;
  let metadata: Hex | null = null;
  const approvers: Uint8Array[] = [];
  while (!h.done) {
    const f = h.number();
    form(f <= 8 && (f > last || (f === last && f === 7)), 'the fields of the header');
    last = f;
    if (f === 2) form(h.take(32).some((c) => c !== 0), 'the initiator is zero');
    else {
      const v = h.value();
      form(v.length > 0, 'an empty field is written');
      if (f === 1) principal = asText(v);
      if (f === 4) metadata = hex(v);
      if (f === 7) approvers.push(v);
    }
  }
  form(principal !== null, 'no principal, or not in ASCII');

  form(equal(body.take(3), Uint8Array.of(1, 5, 2)), 'the body is not WriteData with an entry');
  const entry = new Reader(body.value());
  const rest = body.rest();
  form(rest.length === 0 || equal(rest, Uint8Array.of(4, 1)), 'fields of the body after the entry');
  form(equal(entry.take(2), Uint8Array.of(1, 3)), 'not a DoubleHash entry');
  const items: Uint8Array[] = [];
  while (!entry.done) {
    form(entry.number() === 2, 'the fields of the entry');
    items.push(entry.value());
  }
  form(items.length > 0, 'an entry without items');
  const entryHash = sha256(unhex(merkleRoot(items.map(sha256))));
  const bodyHash = sha256(concat(unhex(sha256(concat(Uint8Array.of(1, 5), rest))), unhex(entryHash)));
  return { hash: sha256(concat(unhex(sha256(header)), unhex(bodyHash))), principal, metadata, approvers, items, entryHash };
}
