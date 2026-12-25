import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { genesisPage } from '../src/s3/govvote.js';
import { object, union } from '../src/zk/authority/wire.js';

/** T-178. The cases are shared: the Go twin (liteclient proof/govvote/genesis.go) has to give the same. */
const { cases } = JSON.parse(readFileSync(new URL('./fixtures/s3/create-key-page.json', import.meta.url), 'utf8')) as {
  cases: { name: string; page: string; header: string; body: string; want: object | null }[];
};
const raw = (x: string): Uint8Array => Uint8Array.from(Buffer.from(x.slice(2), 'hex'));

describe('the page that createKeyPage makes', () => {
  for (const c of cases) it(c.name, () => {
    const make = () => genesisPage(c.page, { cls: 'Transaction', fields: new Map([['header', object('TransactionHeader', raw(c.header))], ['body', union('TransactionBody', raw(c.body))]]), extra: new Uint8Array(), empty: false });
    if (c.want === null) return expect(make).toThrow(/createKeyPage key spec carries/);
    const p = make();
    expect({
      version: Number(p.version), acceptThreshold: Number(p.acceptThreshold), rejectThreshold: Number(p.rejectThreshold), responseThreshold: Number(p.responseThreshold),
      keys: p.keys.map((k) => ({ publicKeyHash: '0x' + Buffer.from(k.publicKeyHash).toString('hex'), delegate: k.delegate })),
    }).toEqual(c.want);
  });
});
