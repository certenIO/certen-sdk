// An invented payment with invented pages and keys, for the transaction of a real core (7c69d584), so that a whole file can be made of it.
import { accountBytes, indexEntry, key, messageBytes, sha, signature, signatureBytes, transactionParts, un, type Entry, type Key, type KeyType, type Signs, type World } from './authority-world.js';

type Json = any;
export interface Payment { source: string; hash: string; transaction: Uint8Array; N: bigint; entry: number }
export interface Change { block: number; body?: Json; principal?: string; signature?: Json; initiator?: string }
export interface PageSpec {
  url: string;
  state: Json;
  /** the entries of the main chain, the creation first */
  main: Change[];
  /** what its signature chain took, in order */
  signed: { block: number; data?: Uint8Array; hash?: Uint8Array }[];
}
const later = (b: number): number => 9_000_000 + b; // blocks of a page are small numbers here

/** X-index for a chain whose entries came in these blocks. */
export function indexOf(blocks: readonly (number | bigint)[]): Entry[] {
  const out: Entry[] = [];
  blocks.forEach((b, i) => { if (i === blocks.length - 1 || blocks[i + 1] !== b) out.push({ hash: indexEntry(i, b) }); });
  return out;
}
export const mainEntry = (c: Change, url: string): Entry =>
  ({ ...transactionParts({ header: { principal: c.principal ?? url, initiator: c.initiator ?? '11'.repeat(32) }, body: c.body }), signature: c.signature ? signatureBytes(c.signature) : null });
export function page(p: PageSpec): World {
  return {
    url: p.url, state: accountBytes(p.state),
    chains: {
      main: p.main.map((c) => mainEntry(c, p.url)), 'main-index': indexOf(p.main.map((c) => later(c.block))),
      signature: p.signed.map((s) => (s.data ? { data: s.data } : { hash: s.hash! })), 'signature-index': indexOf(p.signed.map((s) => later(s.block))),
    },
  };
}
export const keyHash = (k: Key): string => k.hash.toString('hex');
export const pageState = (url: string, version: number, keys: Json[], more: Json = {}): Json =>
  ({ type: 'keyPage', url, creditBalance: 5, acceptThreshold: 1, version, keys: [...keys].sort((a, b) => ((a.publicKeyHash ?? '') < (b.publicKeyHash ?? '') ? -1 : 1)), ...more });
export const idOf = (hash: string, url: string): string => `acc://${hash.replace(/^0x/, '')}@${url.slice(6)}`;
export const hashOf = (data: Uint8Array): string => sha(data).toString('hex');

export class Scene {
  readonly root: string;
  constructor(readonly p: Payment) { this.root = p.source.split('/').slice(0, 3).join('/'); }
  url(path: string): string { return `${this.root}/${path}`; }
  get id(): string { return idOf(this.p.hash, this.p.source); }
  sign(s: Signs): Uint8Array { return signatureBytes(signature(s, un(this.p.hash), this.p.transaction)); }
  /** the executor's vote. cause: the entry that decided, on the page `origin` */
  vote(authority: string, origin: string, cause: Uint8Array, more: Json = {}): Uint8Array {
    return messageBytes({ type: 'signature', signature: { type: 'authority', origin, authority, txID: this.id, cause: idOf(hashOf(cause), origin), ...more } });
  }
  /** A page of these keys, made in one block. */
  page(url: string, keys: (Key | string)[], signed: Uint8Array[], more: Partial<PageSpec> & { threshold?: number; version?: number } = {}): PageSpec {
    // createKeyPage takes no delegate, so an entry gets it afterwards
    const first = keys.map((k) => ({ keyHash: typeof k === 'string' ? hashOf(Buffer.from(k)) : keyHash(k) }));
    const changes: Change[] = [{ block: 1, principal: url.slice(0, url.lastIndexOf('/')), body: { type: 'createKeyPage', keys: first } }];
    const operation = keys.flatMap((k, i) => (typeof k === 'string' ? [{ type: 'update', oldEntry: first[i], newEntry: { delegate: k } }] : []));
    if (operation.length > 0) changes.push({ block: 2, body: { type: 'updateKeyPage', operation } });
    if (more.threshold) changes.push({ block: 2, body: { type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: more.threshold }] } });
    return {
      url, main: changes, signed: signed.map((data, i) => ({ block: 100 + i, data })),
      state: pageState(url, changes.length, keys.map((k) => (typeof k === 'string' ? { delegate: k } : { publicKeyHash: keyHash(k) })), { acceptThreshold: more.threshold ?? 1 }),
      ...more,
    };
  }
  /** The account of the payment. votes: what the authorities said, in block N. */
  principal(votes: Uint8Array[], change: (l: { block: bigint; data?: Uint8Array; hash?: Uint8Array }[]) => void = () => undefined): World {
    const { N, entry, hash } = this.p;
    const payment = (more: Json = {}): Uint8Array => messageBytes({ type: 'creditPayment', paid: 10, payer: this.url('book/1'), initiator: true, txID: this.id, cause: idOf('22'.repeat(32), this.url('book/1')), ...more });
    const l: { block: bigint; data?: Uint8Array; hash?: Uint8Array }[] = [
      { block: N - 50n, data: messageBytes({ type: 'signatureRequest', authority: this.p.source, txID: idOf('33'.repeat(32), this.p.source), cause: idOf('22'.repeat(32), this.p.source) }) },
      { block: N - 20n, data: messageBytes({ type: 'signatureRequest', authority: this.p.source, txID: this.id, cause: idOf('22'.repeat(32), this.url('book/1')) }) },
      { block: N - 20n, data: payment() },
      ...votes.map((data) => ({ block: N, data })),
      { block: N + 3n, data: payment({ txID: idOf('44'.repeat(32), this.p.source) }) },
    ];
    change(l);
    return {
      url: this.p.source, state: accountBytes({ type: 'dataAccount', url: this.p.source, authorities: [{ url: this.url('book') }] }),
      chains: {
        main: Array.from({ length: entry + 2 }, (_, i) => ({ hash: i === entry ? un(hash) : sha(Buffer.from(`main ${i}`)) })), 'main-index': indexOf(Array.from({ length: entry + 2 }, (_, i) => N - BigInt(entry - i))),
        signature: l.map((x) => (x.data ? { data: x.data } : { hash: x.hash! })), 'signature-index': indexOf(l.map((x) => x.block)),
      },
      open: { main: (i) => i === entry },
    };
  }
  key(name: string, type: KeyType = 'ed25519'): Key { return key(type, name); }
}
