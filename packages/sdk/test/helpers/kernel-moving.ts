import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildKernelIntent, kernelAccountId, kernelKeccak } from '../../src/index.js';
import { pending } from './kernel-pending.js';

/** A chain with one kernel, and an Accumulate with its two data accounts, in one process: for moving on to the next pair of adapters. */
export const MOVING = { chainId: 84532, kernel: `0x${'ab'.repeat(20)}`, control: 'acc://harbor.acme/control', account: 'acc://harbor.acme/kernel' };
const half = (name: string, n: string, role: 'payments' | 'control', anchor: string, partition: string) =>
  ({ address: `0x${n.repeat(20)}`, codeHash: `0x${n.repeat(32)}` as `0x${string}`, name, role, anchor: `0x${anchor.repeat(20)}`, partition });
export const PAIRS = {
  A: half('A', 'a1', 'payments', 'e1', 'BVN1'), C: half('C', 'c1', 'control', 'e1', 'BVN1'), A2: half('A2', 'a2', 'payments', 'e2', 'BVN1'), C2: half('C2', 'c2', 'control', 'e2', 'BVN1'),
  /** Of statement version 4: it reads only blocks from before Accumulate's update. */
  OLD: { address: `0x${'d4'.repeat(20)}`, codeHash: `0x${'d4'.repeat(32)}` as `0x${string}`, name: 'A4', partition: 'BVN1' },
  /** The validators sign for it. */
  V1: { address: `0x${'b1'.repeat(20)}`, codeHash: `0x${'b1'.repeat(32)}` as `0x${string}`, name: 'V1' },
  /** The next pair, but for another partition. */
  A9: half('A9', 'a9', 'payments', 'e9', 'BVN2'), C9: half('C9', 'c9', 'control', 'e9', 'BVN2'),
};
/** Here somebody still signs for V1, and the list says so; `nobodySigns` beside it comes before that. */
export const RELEASE = { kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: { [MOVING.chainId]: { verifiers: Object.values(PAIRS), somebodySigns: [PAIRS.V1.address] } } };

const word = (hex: string): string => hex.replace(/^0x/, '').padStart(64, '0');
const selector = (s: string): string => String(kernelKeccak(new TextEncoder().encode(s))).replace(/^0x/, '').slice(0, 8);
const [VERIFIERS, EPOCH, CONTROL_HASH, PRINCIPAL_HASH, IS_USED] = ['verifiers()', 'epoch()', 'controlHash()', 'principalHash()', 'isUsed(uint8,bytes32)'].map(selector) as [string, string, string, string, string];

/** The control key of harbor, and that of a stranger who has a key page of their own. */
export const OURS = { page: 'acc://harbor.acme/control-book/1', publicKey: '31'.repeat(32) }, STRANGER = { page: 'acc://stranger.acme/book/1', publicKey: '66'.repeat(32) };
type Entry = { hash: string; transaction: any; signatures?: any };

const sha = (...b: Uint8Array[]): Buffer => { const h = createHash('sha256'); b.forEach((x) => h.update(x)); return h.digest(); };
const root = (h: Buffer[]): Buffer => { if (h.length < 2) return h[0] ?? Buffer.alloc(0); let n = 1; while (n * 2 < h.length) n *= 2; return sha(root(h.slice(0, n)), root(h.slice(n))); };
/** The hash of a data entry's transaction as Accumulate makes it (protocol/transaction_hash.go). Null where it has what is not written out here. */
export function hashOf(t: { header: any; body: any }): string | null {
  const { principal, initiator, memo, metadata, authorities = [], ...rest } = t.header, { type, entry, writeToState, ...more } = t.body;
  if (type !== 'writeData' || entry?.type !== 'doubleHash' || Object.keys({ ...rest, ...more }).length || Object.keys(entry).some((k) => !['type', 'data'].includes(k)) || !(entry.data ?? []).every((x: unknown) => typeof x === 'string')) return null;
  const field = (n: number, v?: Buffer): Buffer => { if (!v?.length) return Buffer.alloc(0); const len: number[] = []; let l = v.length; for (; l > 127; l >>= 7) len.push((l & 127) | 128); return Buffer.concat([Buffer.from([n, ...len, l]), v]); };
  const header = Buffer.concat([field(1, Buffer.from(principal)), initiator ? Buffer.concat([Buffer.from([2]), Buffer.from(initiator, 'hex')]) : Buffer.alloc(0), field(3, Buffer.from(memo ?? '')), field(4, Buffer.from(metadata ?? '', 'hex')), ...authorities.map((a: string) => field(7, Buffer.from(a)))]);
  const body = sha(sha(Buffer.from(writeToState ? '01050401' : '0105', 'hex')), sha(root((entry.data ?? []).map((x: string) => sha(Buffer.from(x, 'hex'))))));
  return sha(sha(header), body).toString('hex');
}

export class Moving {
  /** The KourouPatch level in the ledger of the partition; null: no answer that says it. */
  level: number | null = 2;
  /** The level of one partition, where it is another one. */
  levels: Record<string, number | null> = {};
  /** The partitions that the node lists beside the directory; null: it gives no list. */
  all: string[] | null = ['BVN1', 'BVN2', 'BVN3'];
  /** The block with which the first level began, and the block in which each written entry stands (by hash; else `block`, else one long after that first block, or long before it while the level is 0). As on the network of T-498 the ledger lists nothing before the first level. */
  turned = 2000;
  block?: number;
  blocks: Record<string, number> = {};
  /** The time of that block, in Unix seconds; null: the receipt does not say it. Else it is now. */
  times: Record<string, number | null> = {};
  /** That list as it is, in the place of `level`. */
  activations?: unknown;
  has: { address: string }[] = [PAIRS.A, PAIRS.C];
  epoch = 1;
  control = MOVING.control;
  account = MOVING.account;
  /** The partition of each identity; BVN1 when it is not here. */
  partitions: Record<string, string> = {};
  /** Written on Accumulate, oldest first, by account; and what waits there for signatures. */
  written: { hash: string; transaction: any }[] = [];
  waiting: Entry[] = [];
  used = new Set<string>();
  /** Every question that was asked, in short. */
  asked: string[] = [];
  /** Called at each question for the epoch: the world goes on while somebody waits. */
  onAsk?: () => void;
  /** Books that govern the control book, and sign for nothing else. */
  governs: string[] = [];
  /** Accounts that the node does not have. */
  absent: string[] = [];
  /** The kind of question about entries (`pending`, `chain`) that is answered with no list. */
  empty = '';
  /** The key books that both data accounts name. */
  books = ['acc://harbor.acme/control-book'];
  /** Books that the pages take as delegates. */
  delegates: string[] = [];
  /** What is known of a transaction elsewhere: by `acc://<hash>@<account>`. */
  there: Record<string, object> = {};
  /** The accounts name no key book. */
  noBooks = false;
  /** How old the last block of the node is, in seconds; null: it does not say. */
  age: number | null = 5;
  /** Puts another answer in the place of one about Accumulate; `undefined`: `not found`. */
  alter?: (answer: any, params: any) => any;
  /** The next so many answers are lost. */
  silent = 0;
  private server?: http.Server;
  url = '';

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; }).on('end', () => {
        const q = JSON.parse(raw);
        this.asked.push(q.method === 'query' ? `${q.method} ${q.params.query?.queryType} ${q.params.scope}` : q.method);
        if (this.silent > 0 && q.method === 'network-status') { this.silent--; return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }
        if (q.method === 'query' && this.absent.includes(q.params.scope)) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { code: -33404, message: 'not found' } }));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: q.id, ...this.result(q.method, q.params) }));
      });
    });
    await new Promise<void>((r) => { this.server!.listen(0, '127.0.0.1', r); });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop(): void { this.server?.close(); }

  private result(method: string, params: any): object {
    let r = this.answer(method, params) as any;
    if (method === 'query') {
      // As Accumulate gives it (internal/api/v3/querier.go): each answer has the time of the last block.
      if (r === undefined) return { error: { code: -33404, message: 'not found' } };
      if (this.age !== null) r = { ...r, lastBlockTime: new Date(Date.now() - this.age * 1000).toISOString() };
      if (this.alter) r = this.alter(r, params);
      if (r === undefined) return { error: { code: -33404, message: 'not found' } };
    }
    return { result: r };
  }
  private answer(method: string, params: any): unknown {
    if (method === 'eth_chainId') return `0x${MOVING.chainId.toString(16)}`;
    if (method === 'eth_getCode') return '0x6080';
    if (method === 'eth_call') {
      const data = String(params[0].data).slice(2);
      switch (data.slice(0, 8)) {
        case VERIFIERS: return `0x${[0, 1, 2, 3].map((i) => word(this.has[i]?.address ?? '')).join('')}${'00'.repeat(128)}`;
        case EPOCH: this.onAsk?.(); return `0x${word(this.epoch.toString(16))}`;
        case CONTROL_HASH: return kernelAccountId(this.control);
        case PRINCIPAL_HASH: return kernelAccountId(this.account);
        case IS_USED: return `0x${word(this.used.has(data.slice(8)) ? '1' : '0')}`;
        default: throw new Error(`the kernel has no ${data.slice(0, 8)}`);
      }
    }
    if (method === 'network-status') {
      return { ...(this.all ? { network: { networkName: 'Test', partitions: [...this.all.map((id) => ({ id, type: 'blockValidator' })), { id: 'Directory', type: 'directory' }] } } : {}), routing: { routes: [{ length: 1, partition: 'BVN1' }, { length: 1, value: 1, partition: 'BVN1' }], overrides: Object.entries(this.partitions).map(([account, partition]) => ({ account, partition })) } };
    }
    if (this.empty && params.query && (params.query.queryType === 'pending') === (this.empty === 'pending')) return {};
    const at = (list: Entry[]) => list.filter((t) => t.transaction.header.principal === params.scope)
      .map((t, index) => ({ hash: t.hash, index, transaction: t.transaction, signatures: t.signatures }));
    const message = (t: Entry) => ({ ...(t.signatures ? { signatures: t.signatures } : {}), recordType: 'message', id: `acc://${t.hash}@${String(params.scope).slice(6)}`, message: { type: 'transaction', transaction: t.transaction } });
    const { queryType, range } = params.query ?? {};
    if (queryType === 'pending') { const all = at(this.waiting); return { recordType: 'range', start: range.start, total: all.length, records: all.slice(range.start, range.start + range.count).map(message) }; }
    if (queryType === 'chain' && params.query.entry !== undefined) {
      const index = at(this.written).findIndex((t) => t.hash === params.query.entry), t = at(this.written)[index];
      if (!t) return undefined;
      // `received` is the block in which it was first seen, long before its last signature.
      return { recordType: 'chainEntry', name: 'main', index: index + 1, entry: t.hash, value: { ...message(t), received: 7 }, ...(params.query.includeReceipt ? { receipt: { start: t.hash, end: t.hash, anchor: 'ee'.repeat(32), entries: [], localBlock: this.blocks[t.hash] ?? this.block ?? (this.level === 0 ? 1000 : this.turned + 500), ...(this.times[t.hash] === null ? {} : { localBlockTime: new Date((this.times[t.hash] ?? Math.floor(Date.now() / 1000)) * 1000).toISOString().replace('.000Z', 'Z') }), majorBlock: 3 } } : {}) };
    }
    if (queryType === 'chain') {
      // First of all stands the transaction that made the account, and its principal is the identity, not the account.
      const made = { hash: createHash('sha256').update(`made ${params.scope}`).digest('hex'), transaction: { header: { principal: /^acc:\/\/[^/]+/.exec(params.scope)![0] }, body: { type: 'createDataAccount', url: params.scope } }, signatures: undefined };
      const all = [made, ...at(this.written)].map((t, index) => ({ ...t, index }));
      const start = range.fromEnd ? Math.max(0, all.length - range.count) : range.start;
      return { recordType: 'range', start, total: all.length, records: all.slice(start, start + range.count).map((t) => ({ recordType: 'chainEntry', name: 'main', ...(t.index ? { index: t.index } : {}), entry: t.hash, value: message(t) })) };
    }
    const url = String(params.scope);
    if (/^acc:\/\/[0-9a-f]{64}@/.test(url)) return this.there[url];
    const at_ = /^acc:\/\/bvn-(.+)\.acme\/ledger$/i.exec(url)?.[1], level = at_ !== undefined && at_ in this.levels ? this.levels[at_]! : this.level;
    if (url.endsWith('/ledger')) return { account: level === null ? { type: 'unknown', url } : { type: 'systemLedger', url, activations: this.activations ?? Array.from({ length: level }, (_, i) => ({ blockIndex: this.turned + i, version: 'v2-kourou', kourouPatch: i + 1 })) } };
    if (url.endsWith('-book')) return { account: { type: 'keyBook', url, pageCount: 1, authorities: [{ url }, ...(url.endsWith('/control-book') ? this.governs.map((x) => ({ url: x })) : [])] } };
    if (url.endsWith('-book/1')) return { account: { type: 'keyPage', url, version: 3, acceptThreshold: 2, creditBalance: 1000, keys: [{ publicKeyHash: createHash('sha256').update(Buffer.from(OURS.publicKey, 'hex')).digest('hex') }, ...this.delegates.map((delegate) => ({ delegate }))] } };
    return { account: { type: 'dataAccount', url, authorities: this.noBooks ? [] : this.books.map((x) => ({ url: x })) } };
  }

  private get evm() { return { getCode: async () => '0x6080' as const, call: async () => `0x${word(this.epoch.toString(16))}` as `0x${string}` }; }
  private async entry(url: string, leg: object, window: { now: number; notAfter: number }): Promise<Entry> {
    const k = await buildKernelIntent({ principalOrControlUrl: url, evm: this.evm, legs: [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ...leg }], notBefore: window.now, ...window } as never);
    const t = pending(k.account, k.items);
    return { hash: t.txid, transaction: { ...t.transaction, header: { ...t.transaction.header, principal: url } } };
  }
  private window(ends: number) { const now = Math.floor(Date.now() / 1000); // More than a week ahead it only begins an hour before its end, as the kernel takes no window longer than a week.
    return { now: now + (ends > 6 * 86_400 ? ends - 3600 : Math.min(0, ends) - 60), notAfter: now + ends }; }
  /** The entry with a signature: `vote` as Accumulate writes it, nothing for accept. */
  signed(e: Entry, by: { page: string; publicKey: string } = OURS, vote?: string, signerVersion = 3): Entry {
    return { ...e, signatures: { recordType: 'range', start: 0, total: 1, records: [{ recordType: 'signatureSet', account: { type: 'keyPage', url: by.page }, signatures: { recordType: 'range', start: 0, total: 1,
      records: [{ recordType: 'message', message: { type: 'signature', signature: { type: 'ed25519', publicKey: by.publicKey, signer: by.page, signerVersion, ...(vote ? { vote } : {}) } } }] } }] } };
  }
  /** What a stranger puts on the list of our account: the vote is `suggest`, and Accumulate takes it from any page with credits. */
  async suggested(ops: object[], ends = 3600): Promise<Entry> { return this.signed(await this.change(ops, ends), STRANGER, 'suggest'); }
  /** A change of verifiers in the epoch of now, whose window ends in so many seconds. */
  change(ops: object[], ends = 3600) { return this.entry(this.control, { ops }, this.window(ends)); }
  /** The same change, but only after a payment: no tool of ours writes one, so its index is written by hand. */
  async changeAfter(ops: object[], afterTx: string): Promise<Entry> {
    const e = await this.change(ops), data = [...e.transaction.body.entry.data] as string[];
    data[0] = `${data[0]!.slice(0, -64)}${afterTx}`;
    return this.with(e, { data });
  }
  /** The entry with other fields, and a hash of its own. */
  with(e: Entry, more: { header?: object; body?: object; entry?: object; data?: string[] }): Entry {
    const t = e.transaction, entry = { ...t.body.entry, ...(more.data ? { data: more.data } : {}), ...more.entry };
    const transaction = { header: { ...t.header, ...more.header }, body: { ...t.body, entry, ...more.body } };
    return { ...e, hash: hashOf(transaction) ?? createHash('sha256').update(e.hash + JSON.stringify(more)).digest('hex'), transaction };
  }
  payment(ends = 3600) { return this.entry(this.account, { calls: [{ target: `0x${'22'.repeat(20)}`, value: 1n, data: '0x' }] }, this.window(ends)); }
}
/** The change that has run. */
export function ran(w: Moving, has: { address: string }[]): void { w.has = has; w.epoch++; }
