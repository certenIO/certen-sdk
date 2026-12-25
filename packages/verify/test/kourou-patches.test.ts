/**
 * What KourouPatch1 and 2 of Accumulate change for a verifier: later fields of known objects, and an updateKey that raises the version of its page. The bytes and
 * the JSON are Accumulate's own (tools/kourou-vectors/main.go); an object of before the patch keeps its bytes.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeObject, networkGlobals } from '../src/proof-v2/accumulate.js';
import { decodeNetworkGlobals } from '../src/proof-v2/netrecord.js';
import { AccUrl } from '../src/s3/acc.js';
import { firstRaising, replay, type ReplayEvent } from '../src/s3/govvote.js';
import { nodeFromJson, unionFromJson } from '../src/s3/jsonwire.js';
import { KeyPage } from '../src/s3/model.js';
import { nodeToJson } from '../src/s3/nodejson.js';
import { decodeObject, decodeUnion, encodeNode, type WireNode } from '../src/sigtypes/wire.js';
import { underRoot } from '../src/zk/authority/account.js';
import { keyOf, object, union } from '../src/zk/authority/wire.js';

interface Vector { name: string; class: string; union?: string; hex: string; json: any }
const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/kourou-patches.json', import.meta.url), 'utf8')) as { vectors: Vector[] };
const un = (h: string): Uint8Array => new Uint8Array(Buffer.from(h, 'hex'));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const named = (n: string): Vector => vectors.find((v) => v.name === n)!;

describe('the bytes and the JSON of Accumulate', () => {
  it('has the vectors', () => expect(vectors.length).toBe(17));
  for (const v of vectors) {
    it(v.name, () => {
      const read = v.union ? decodeUnion(v.union, un(v.hex))! : decodeObject(v.class, un(v.hex));
      expect([read.cls, read.extra.length, hex(encodeNode(read))]).toEqual([v.class, 0, v.hex]);
      const fromJson = v.union ? unionFromJson(v.union, v.json, 'v')! : nodeFromJson(v.class, v.json, 'v');
      expect(hex(encodeNode(fromJson))).toBe(v.hex);
      // a ledger's executorVersion is written as a number, which only its bytes beside it make up for: not a matter of the patches
      if (v.class !== 'SystemLedger') {
        const back = nodeToJson(read, v.union);
        expect(hex(encodeNode(v.union ? unionFromJson(v.union, back, 'v')! : nodeFromJson(v.class, back, 'v')))).toBe(v.hex);
      }
      // the strict reading of "who approved" explains every byte
      expect(hex(encodeNode(v.union ? union(v.union, un(v.hex)) : object(v.class, un(v.hex))))).toBe(v.hex);
    });
  }
  it('the state behind a vote is read, and part of what is hashed', () => {
    const v = named('a vote with what decided it');
    const decision = unionFromJson('Signature', v.json, 'v')!.fields.get('decision') as WireNode;
    expect(['signerVersion', 'keyCount', 'acceptThreshold', 'rejectThreshold', 'responseThreshold'].map((n) => decision.fields.get(n))).toEqual([3n, 4n, 2n, 1n, 2n]);
    expect((decision.fields.get('signatures') as Uint8Array[]).map(hex)).toEqual(['01'.repeat(32), '02'.repeat(32)]);
    for (const [k, x] of [['keyCount', 5], ['signatures', ['01'.repeat(32)]], ['signatures', ['02'.repeat(32), '01'.repeat(32)]]] as const) {
      expect(hex(encodeNode(unionFromJson('Signature', { ...v.json, decision: { ...v.json.decision, [k]: x } }, 'v')!))).not.toBe(v.hex);
    }
    expect(() => unionFromJson('Signature', { ...v.json, decision: { ...v.json.decision, signatures: [null] } }, 'v')).toThrow();
    expect(() => unionFromJson('Signature', { ...v.json, decision: { ...v.json.decision, signatures: ['01'] } }, 'v')).toThrow();
  });
  it('a version that no Accumulate has is not read', () => {
    const v = named('an entry of the root index with the version');
    expect(() => nodeFromJson('IndexEntry', { ...v.json, executorVersion: 'v9' }, 'v')).toThrow();
    expect(() => decodeObject('IndexEntry', un(v.hex.replace(/0609$/, '0663')))).toThrow();
  });
  it('a field after the last one that is known stays unknown', () => {
    const v = named('a vote with what decided it');
    expect(decodeUnion('Signature', un(v.hex + '0a01'))!.extra.length).toBe(2);
    expect(() => union('Signature', un(v.hex + '0a01'))).toThrow();
  });
});

describe('the globals of the network', () => {
  for (const v of vectors.filter((x) => x.class === 'NetworkGlobals')) {
    it(v.name, () => {
      const g = decodeNetworkGlobals(un(v.hex));
      expect(hex(encodeObject(g))).toBe(v.hex);
      expect(g.asObject().kourouPatch).toBe(v.json.kourouPatch);
      // the rendering is what the next record is compared with
      expect(hex(encodeObject(networkGlobals(g.asObject())))).toBe(v.hex);
    });
  }
  it('a level is a whole number, and field 9 is unknown', () => {
    const v = named('globals at level 2');
    for (const kourouPatch of ['2', -1, 1.5, true]) expect(() => networkGlobals({ ...decodeNetworkGlobals(un(v.hex)).asObject(), kourouPatch })).toThrow();
    expect(() => decodeNetworkGlobals(un(v.hex + '0901'))).toThrow(/unknown field 9/);
  });
});

describe('the version of a page after an updateKey', () => {
  const url = AccUrl.parse('acc://vr-t249.acme/book/1')!;
  const key = (n: number): Uint8Array => new Uint8Array(32).fill(n);
  const genesis = (): KeyPage => {
    const p = new KeyPage(url, 1n, 1n);
    for (const n of [1, 9]) p.addKeySpec({ publicKeyHash: key(n), lastUsedOn: 0n, delegate: null });
    return p;
  };
  const txn = (body: any): WireNode => nodeFromJson('Transaction', { header: { principal: url.toString(), initiator: '11'.repeat(32) }, body }, 't');
  const rotate = (from: number, localBlock: number): ReplayEvent => ({ entryHash: 'aa'.repeat(32), localBlock, initiator: { payer: url, keyHash: key(from) }, txn: txn({ type: 'updateKey', newKeyHash: hex(key(from + 1)) }) });
  const change = (localBlock: number): ReplayEvent => ({ entryHash: 'bb'.repeat(32), localBlock, txn: txn({ type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: 1 }] }) });
  const versions = (events: ReplayEvent[], proven: bigint): number[] => replay(genesis(), 1, events, proven).states.map((s) => Number(s.page.version));
  const three = [rotate(1, 5), change(6), rotate(2, 7), rotate(3, 9)];

  it('none raised it, all did, or the last ones did', () => {
    expect(versions(three, 2n)).toEqual([1, 1, 2, 2, 2]);
    expect(versions(three, 3n)).toEqual([1, 1, 2, 2, 3]);
    expect(versions(three, 4n)).toEqual([1, 1, 2, 3, 4]);
    expect(versions(three, 5n)).toEqual([1, 2, 3, 4, 5]);
    expect(replay(genesis(), 1, three, 4n).head.keys.map((k) => k.publicKeyHash[0])).toEqual([4, 9]);
  });
  it('a version that they cannot explain leaves another head than the proven page', () => {
    expect(firstRaising(genesis(), three, 1n)).toBeUndefined();
    for (const proven of [1n, 6n]) expect(replay(genesis(), 1, three, proven).head.version).not.toBe(proven);
  });
  it('the patch does not begin inside a block', () => {
    const same = [rotate(1, 5), rotate(2, 5)];
    expect(() => versions(same, 2n)).toThrow(/of which only one raised/);
    expect([versions(same, 1n), versions(same, 3n)]).toEqual([[1, 1, 1], [1, 2, 3]]);
  });
});

describe('a duration in JSON', () => {
  const read = (blockInterval: unknown): string => hex(encodeNode(nodeFromJson('NetworkGlobals', { blockInterval }, 'v')));
  it('is read as Accumulate writes it', () => {
    expect([read({ seconds: 3 }), read({ seconds: 1, nanoseconds: 500_000_000 }), read({ nanoseconds: 7 })]).toEqual(['070300', '070180cab5ee01', '070007']);
  });
  it('and in no other form', () => {
    for (const x of [null, 3, '3s', [3], { seconds: -1 }, { seconds: 1.5 }, { seconds: '3' }, { nanoseconds: 1_000_000_000 }, { seconds: 9_223_372_036 }, { seconds: 3, minutes: 1 }]) expect(() => read(x)).toThrow();
  });
});

describe('the state tree of KourouPatch2', () => {
  const { rows } = JSON.parse(readFileSync(new URL('./fixtures/authority/state-trees.json', import.meta.url), 'utf8')) as {
    rows: { block: number; tagged: boolean; url: string; key: string; value: string; root: string; path: { hash: string; right: boolean }[] }[];
  };
  const flip = (h: string): string => h.slice(0, -1) + (h.endsWith('0') ? '1' : '0');
  for (const r of rows) {
    it(`block ${r.block}, ${r.tagged ? 'tagged' : 'not tagged'}`, () => {
      expect(keyOf(r.url.toLowerCase())).toBe(r.key);
      expect(underRoot(r.value, r.key, r.path, r.root)).toBe(true);
      expect(underRoot(flip(r.value), r.key, r.path, r.root)).toBe(false);
      expect(underRoot(r.value, r.key, r.path.slice(1), r.root)).toBe(false);
      expect(underRoot(r.value, r.key, r.path.map((s, i) => (i === 1 ? { ...s, right: !s.right } : s)), r.root)).toBe(false);
      expect(underRoot(r.value, r.key, r.path.map((s, i) => (i === 2 ? { ...s, hash: flip(s.hash) } : s)), r.root)).toBe(false);
      // the key is in a tagged leaf, and only there
      expect(underRoot(r.value, flip(r.key), r.path, r.root)).toBe(!r.tagged);
    });
  }
  it('has both trees', () => expect(new Set(rows.map((r) => r.tagged)).size).toBe(2));
});
