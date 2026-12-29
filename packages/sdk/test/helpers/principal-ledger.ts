import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** An Accumulate node with the principal's own data accounts, as `planReplacement` asks it (JSON-RPC v3). An account is there from its first entry on. */
export class PrincipalLedger {
  written: Record<string, Array<{ hash: string; data: string[] }>> = {};
  waiting: Record<string, Array<{ hash: string; data: string[]; page: string }>> = {};
  /** How old its last block is, in seconds. */
  age = 5;
  /** It does not answer. */
  silent = false;
  /** Accounts that are no data account of the principal: key books, key pages, ADIs. One given here goes before what was written. */
  accounts: Record<string, object> = {};
  asked = 0;
  /** Called at each question: the world goes on while somebody waits. */
  onAsk?: () => void;
  url = '';
  private server?: http.Server;

  /** The same document is the same transaction here, unless `salt` says otherwise. */
  static entry(document: object, salt = ''): { hash: string; data: string[] } {
    const text = JSON.stringify(document);
    return { hash: createHash('sha256').update(text + salt).digest('hex'), data: [Buffer.from(text).toString('hex'), '7b7d'] };
  }
  write(account: string, document: object): string { const e = PrincipalLedger.entry(document); (this.written[account] ??= []).push(e); return e.hash; }
  /** What a gateway was asked to write. */
  writeElements(account: string, data: string[]): string { const hash = createHash('sha256').update(data.join()).digest('hex'); (this.written[account] ??= []).push({ hash, data }); return hash; }
  wait(account: string, document: object, page: string): string { const e = PrincipalLedger.entry(document, 'waits'); (this.waiting[account] ??= []).push({ ...e, page }); return e.hash; }

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; }).on('end', () => {
        this.asked++;
        this.onAsk?.();
        if (this.silent) return void res.writeHead(502).end('no');
        const { id, params } = JSON.parse(raw), result = this.answer(params.scope, params.query);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result: { ...result, lastBlockTime: new Date(Date.now() - this.age * 1000).toISOString() } } : { error: { code: -33404, message: 'not found' } }) }));
      });
    });
    await new Promise<void>((r) => { this.server!.listen(0, '127.0.0.1', r); });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop(): void { this.server?.close(); }

  private answer(scope: string, query?: { queryType: string; range: { start: number; count: number } }): object | undefined {
    if (!query && this.accounts[scope]) return { account: { url: scope, ...this.accounts[scope] } };
    const [done, waits] = [this.written[scope], this.waiting[scope]];
    if (!done && !waits) return undefined;
    if (!query) return { account: { type: 'dataAccount', url: scope, authorities: [] } };
    const message = (e: { hash: string; data: string[] }) => ({ recordType: 'message', id: `acc://${e.hash}@${scope.slice(6)}`, message: { type: 'transaction', transaction: { header: { principal: scope }, body: { type: 'writeData', entry: { type: 'doubleHash', data: e.data } } } } });
    const all = query.queryType === 'pending'
      ? (waits ?? []).map((e) => ({ ...message(e), signatures: { records: [{ account: { type: 'keyPage', url: e.page }, signatures: { records: [{ message: { type: 'signature', signature: { type: 'ed25519', publicKey: '31'.repeat(32), signer: e.page, signerVersion: 1 } } }] } }] } }))
      : (done ?? []).map((e, index) => ({ recordType: 'chainEntry', name: 'main', index, entry: e.hash, value: message(e) }));
    return { recordType: 'range', start: query.range.start, total: all.length, records: all.slice(query.range.start, query.range.start + query.range.count) };
  }
}
