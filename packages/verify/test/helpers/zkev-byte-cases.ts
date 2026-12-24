// Cases about bytes: the text of a file, RLP, tries, headers, envelopes, receipts, slots, the call of a proof, and Accumulate transactions.
import { createHash } from 'node:crypto';
import { big, keccak, plus, unhex, word, words, type Hex } from '../../src/zk/bytes.js';
import { ADDITION, CORE, SEGMENT } from '../../src/zk/format.js';
import { FORMS } from '../../src/zk/release.js';
import { anything, canonical, list, obj, parse, sized, yesNo, type Shape } from '../../src/zk/json.js';
import { directProof, isKernelCall, PROVE } from '../../src/zk/kernel/abi.js';
import { accountId } from '../../src/zk/kernel/address.js';
import { decodeIndex } from '../../src/zk/kernel/derivation.js';
import { checkStatement, eventsAgree, INTENT_BYTES, type Expected } from '../../src/zk/statement/statement.js';
import { Session } from '../../src/zk/session.js';
import { decodeTransaction, merkleRoot } from '../../src/zk/statement/transaction.js';
import { included, readHeader, RecordsFile, State } from '../../src/zk/target/block.js';
import { MissingNode, Nodes, rlp } from '../../src/zk/target/trie.js';
import { late, said, type Case } from './zkev-cases.js';

type Load = (path: string) => any;
const BACKSLASH = String.fromCharCode(92);
const hexOf = (b: Uint8Array): Hex => '0x' + Buffer.from(b).toString('hex');
const flat = (...b: Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(b));
const bytesOf = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'latin1'));
const zeros = (n: number): Uint8Array => new Uint8Array(n);
const many = (n: number, f: (i: number) => Item): Item[] => Array.from({ length: n }, (_, i) => f(i));

/** RLP the other way round, for making bytes. */
type Item = Uint8Array | Item[];
function rlpOf(v: Item): Uint8Array {
  const body = Array.isArray(v) ? flat(...v.map(rlpOf)) : v;
  const base = Array.isArray(v) ? 0xc0 : 0x80;
  if (base === 0x80 && body.length === 1 && body[0]! < 128) return body;
  if (body.length <= 55) return flat(Uint8Array.of(base + body.length), body);
  const n = num(body.length);
  return flat(Uint8Array.of(base + 55 + n.length), n, body);
}
function num(n: number): Uint8Array {
  const h = n === 0 ? '' : n.toString(16);
  return unhex('0x' + (h.length % 2 === 1 ? '0' : '') + h);
}
const byHash = (n: string[]): string[] => [...n].sort((a, b) => (keccak(unhex(a)) < keccak(unhex(b)) ? -1 : 1));
const to = zeros(20).fill(7);
const TO = hexOf(to);

type Add = (name: string, want: unknown, f: () => unknown) => void;

function texts(add: Add): void {
  const escape = (code: string): string => `${BACKSLASH}u${code}`;
  for (const bad of [' {}', '{} ', '{"b":1,"a":2}', '{"a":1,"a":1}', '{"a": 1}', '{"a":1.0}', '{"a":01}', '{"a":-0}', '{"a":1e2}', '[1]', '"x"', 'null', '1', '', '{', `{"a":"${escape('0041')}"}`, `{"a":"${String.fromCharCode(233)}"}`,
    String.fromCharCode(0xef, 0xbb, 0xbf) + '{}']) add('text ' + JSON.stringify(bad), 'refused format', () => parse(bytesOf(bad)));
  const good = `{"a":[1,"x",null,true,false],"b":{},"c":"${escape('007f')}${escape('00e9')}${escape('d83d')}${BACKSLASH}n${BACKSLASH}"${BACKSLASH}${BACKSLASH}"}`;
  for (const c of [127, 128, 255]) add(`byte ${c} as it is`, 'refused format', () => parse(flat(bytesOf('{"a":"'), Uint8Array.of(c), bytesOf('"}'))));
  add('a text that is canonical', good, () => Buffer.from(canonical(parse(bytesOf(good)))).toString());
}

/** The limits of a file, in bytes and in nodes, and every form with each value changed, as the reference answers (tools/zkev/shape_answers.py). */
function forms(add: Add, load: Load): void {
  const file = (n: number): Uint8Array => { const b = new Uint8Array(n).fill(97); b.set(bytesOf('{"a":"')); b.set(bytesOf('"}'), n - 2); return b; };
  add('a file of 64 MiB', 67108864 - 8, () => (parse(file(67108864)).a as string).length);
  add('a file of a byte more', 'refused too_large', () => parse(file(67108865)));
  add('8,192 nodes, and one more', ['taken', 'refused too_large', 'refused too_large'], () => [{ nodes: many(8192, () => 0) }, { nodes: many(8193, () => 0) }, [{ a: { nodes: many(8193, () => 0) } }]].map((v) => said(() => { sized(v); return 'taken'; })));
  add('many of another thing', 'taken', () => { sized({ steps: many(8193, () => 0) }); return 'taken'; });
  add('an addition of a kind that is none, and nothing else', ['refused format', 'refused format'], () => ['other', 'constructor'].map((kind) => said(() => ADDITION({ kind }, 'x'))));
  add('another key in the place of one', ['refused format', 'refused format'], () => [[obj({ a: anything }), { b: 1 }], [obj({ a: anything, b: anything }), { a: 1, c: 1 }]].map(([f, v]) => said(() => (f as Shape<any>)(v, 'x'))));
  add('where a wrong value is', 'format: x.a[1].b', () => { try { obj({ a: list(obj({ b: yesNo })) })({ a: [{ b: true }, { b: 1 }] }, 'x'); } catch (e) { return (e as Error).message; } return ''; });
  add('a list where an object has to be', 'refused format', () => obj({})([], 'x'));
  const { forms: all, values } = load('tools/zkev/sources/shapes.json');
  const places = (v: any, at: (string | number)[] = []): (string | number)[][] => [at, ...(v !== null && typeof v === 'object' ? (Array.isArray(v) ? [...v.keys()] : Object.keys(v).sort()).flatMap((k) => places(v[k], [...at, k])) : [])];
  const changed = (v: any, [k, ...rest]: (string | number)[], f: (v: any) => any): any => {
    if (k === undefined) return f(v);
    const out = Array.isArray(v) ? [...v] : { ...v };
    out[k] = changed(v[k], rest, f);
    return out;
  };
  for (const [name, { sample, answers }] of Object.entries<any>(all)) {
    const shape: Shape<any> = FORMS[name as keyof typeof FORMS] ?? (name === 'core' ? CORE : name === 'segment' ? SEGMENT : ADDITION);
    const ask = (v: any): string => { const r = said(() => { shape(v, 'x'); return '1'; }); return r === 'refused format' ? '0' : String(r); };
    add(`the form of ${name}, with each value changed`, answers, () => places(sample).flatMap((at) => {
      const here = at.reduce((v, k) => v[k], sample);
      const keys = here !== null && typeof here === 'object' && !Array.isArray(here) ? Object.keys(here).sort() : null;
      const less = keys?.map((k) => changed(sample, at, ({ [k]: _, ...o }) => o)) ?? [];
      return [...values.map((x: any) => changed(sample, at, () => x)), ...less, ...(keys ? [changed(sample, at, (o) => ({ ...o, more: 0 }))] : [])].map(ask);
    }).join(''));
  }
}

function rlps(add: Add): void {
  let deep: Item = zeros(0);
  for (let i = 0; i < 64; i++) deep = [deep];
  add('lists 64 deep', true, () => Array.isArray(rlp(rlpOf(deep))));
  add('lists 65 deep', 'Malformed', () => rlp(rlpOf([deep])));
  for (const [name, b] of [['a byte after the item', '0x8000'], ['a long form for a short string', '0xb80161'], ['one byte in the string form', '0x8161'], ['cut', '0x8261'], ['nothing', '0x']] as const) add('RLP: ' + name, 'Malformed', () => rlp(unhex(b)));
}

/** A block with one transaction in it, as evidence for its first log: each of its tries is one leaf. change: the fields of the header. */
export function blockOf(tx: Uint8Array, receipt: Uint8Array, change = (f: Item[]): Item[] => f, index = 0, receiptIndex = index): any {
  const leaf = (v: Uint8Array, i: number): Uint8Array => rlpOf([flat(Uint8Array.of(0x20), rlpOf(num(i))), v]);
  const [t, r] = [leaf(tx, index), leaf(receipt, receiptIndex)];
  const root = (b: Uint8Array): Uint8Array => unhex(keccak(b));
  const f: Item[] = [zeros(32).fill(1), zeros(32), to, zeros(32).fill(2), root(t), root(r), zeros(256), zeros(0), num(9), num(1), num(1), num(5), zeros(0), zeros(32), zeros(8)];
  return { header: hexOf(rlpOf(change(f))), index, logIndex: 0, nodes: byHash([t, r].map(hexOf)) };
}
/** A block with two transactions, as evidence for a log of each. */
export function blockOfTwo(list: readonly [tx: Uint8Array, receipt: Uint8Array][], change: (f: Item[]) => Item[]): any[] {
  const tries = [0, 1].map((k) => trieOf(list.map((x, i) => [rlpOf(num(i)), x[k]!])));
  const [t, r] = tries.map((x) => unhex(keccak(x[0]!))) as [Uint8Array, Uint8Array];
  const one = blockOf(list[0]![0], list[0]![1], (f) => change(f.with(4, t).with(5, r)));
  return list.map((_, i) => ({ header: one.header, index: i, logIndex: 0, nodes: byHash(tries.flatMap((x) => [x[0]!, x[i + 1]!]).map(hexOf)) }));
}
export interface TestLog { address: Hex; topics: Hex[]; data: Hex }
export const receiptOf = (type: number, logs: TestLog[]): Uint8Array =>
  flat(Uint8Array.of(type), rlpOf([num(1), num(1), zeros(256), logs.map((l) => [unhex(l.address), l.topics.map(unhex), unhex(l.data)])]));
/** A type 2 transaction. */
export const callOf = (dest: Hex, input: Hex, chain: number): Uint8Array => flat(Uint8Array.of(2), rlpOf([num(chain), num(1), num(1), num(1), num(1), unhex(dest), num(0), unhex(input), [], num(1), num(1), num(1)]));
/** This block with another number and time. */
export const at = (number: bigint, time: bigint) => (f: Item[]): Item[] => f.with(8, num(Number(number))).with(11, num(Number(time)));

function blocks(add: Add): void {
  const logs: Item = [[to, [zeros(32)], num(1)]];
  const receipt: Item[] = [num(1), num(1), zeros(256), logs];
  const legacy = (o: Record<number, Item> = {}, n = 9): Uint8Array => rlpOf(many(n, (i) => o[i] ?? (i === 3 ? to : i === 5 ? num(9) : i === 6 ? num(2 * 84532 + 35) : num(1))));
  const typed = (type: number, n: number, dest: number, o: Record<number, Item> = {}): Uint8Array => flat(Uint8Array.of(type), rlpOf(many(n, (i) => o[i] ?? (i === dest ? to : i === dest + 2 ? num(9) : i === 0 ? num(5) : num(1)))));
  const seen = (b: any) => (): unknown => {
    const { transaction: t, log, block: h } = included(b, 'x');
    return [t.type, t.to, hexOf(t.input), t.chainId === null ? null : String(t.chainId), log.address, [h.number, h.timestamp, h.epoch].join()];
  };
  const rc = rlpOf(receipt);
  const rcOf = (type: number): Uint8Array => flat(Uint8Array.of(type), rc);
  const end = [TO, '9,5,0'];
  const bad = 'refused receipt';
  const good = [0, TO, '0x09', '84532', ...end];
  add('a legacy transaction', good, seen(blockOf(legacy(), rc)));
  for (const i of [1, 15, 16, 127, 128, 255, 256, 4095, 4096, 70000]) add(`transaction ${i} of a block`, good, seen(blockOf(legacy(), rc, undefined, i)));
  for (const [v, chain] of [[27, null], [28, null], [34, null], [35, '0'], [36, '0'], [37, '1']] as const) add(`a legacy transaction with v ${v}`, [0, TO, '0x09', chain, ...end], seen(blockOf(legacy({ 6: num(v) }), rc)));
  const wide = zeros(32).fill(255);
  add('a v of 32 bytes', [0, TO, '0x09', String((2n ** 256n - 36n) / 2n), ...end], seen(blockOf(legacy({ 6: wide }), rc)));
  add('a v of 33 bytes', bad, seen(blockOf(legacy({ 6: zeros(33).fill(1) }), rc)));
  add('a chain of 32 bytes', [2, TO, '0x09', String(2n ** 256n - 1n), ...end], seen(blockOf(typed(2, 12, 5, { 0: wide }), rcOf(2))));
  add('a chain of 33 bytes', bad, seen(blockOf(typed(2, 12, 5, { 0: zeros(33).fill(1) }), rcOf(2))));
  for (const [type, n, i] of [[1, 11, 4], [2, 12, 5], [4, 13, 5]] as const) {
    add(`type ${type}`, [type, TO, '0x09', '5', ...end], seen(blockOf(typed(type, n, i), rcOf(type))));
    for (const m of [n - 1, n + 1]) add(`type ${type} with ${m} fields`, bad, seen(blockOf(typed(type, m, i), rcOf(type))));
    for (const [what, o] of [['to', { [i]: [to] }], ['the input', { [i + 2]: [] }], ['the chain', { 0: [] }]] as [string, Record<number, Item>][]) add(`type ${type}, a list in the place of ${what}`, bad, seen(blockOf(typed(type, n, i, o), rcOf(type))));
  }
  add('type 3', [3, '0x', '0x', null, ...end], seen(blockOf(typed(3, 14, 5), rcOf(3))));
  for (const type of [126, 191]) add(`type ${type}`, [type, '0x', '0x', null, ...end], seen(blockOf(flat(Uint8Array.of(type), num(1)), rcOf(type))));
  add('an empty list, which is no type 192', bad, seen(blockOf(Uint8Array.of(0xc0), rcOf(0xc0))));
  add('the receipt of another type', bad, seen(blockOf(typed(2, 12, 5), rcOf(1))));
  for (const [name, r] of [['of a failed transaction', [zeros(0), ...receipt.slice(1)]], ['with a list as status', [[num(1)], ...receipt.slice(1)]], ['of three fields', [num(1), num(1), logs]], ['with a string for its logs', [...receipt.slice(0, 3), num(1)]]] as [string, Item][]) {
    add('a receipt ' + name, bad, seen(blockOf(legacy(), rlpOf(r))));
  }
  for (const [name, x] of [['two fields', [[to, []]]], ['four fields', [[to, [], num(1), num(1)]]], ['topics as a string', [[to, to, num(1)]]], ['topics as an empty string', [[to, zeros(0), num(1)]]], ['a short address', [[num(1), [], num(1)]]],
    ['a short topic', [[to, [num(1)], num(1)]]], ['data as a list', [[to, [], []]]], ['a string', [to]], ['none', []]] as [string, Item][]) {
    add('a log: ' + name, bad, seen(blockOf(legacy(), rlpOf([...receipt.slice(0, 3), x]))));
  }
  add('a legacy transaction of 8 fields', bad, seen(blockOf(legacy({}, 8), rc)));
  add('a header with an epoch and 32 fields', [0, TO, '0x09', '84532', TO, '9,5,16777474'], seen(blockOf(legacy(), rc, (f) => [...f.slice(0, 14), unhex('0x0100010200000009'), ...many(17, () => num(1))])));
  for (const [name, f] of [['14 fields', (f) => f.slice(0, 14)], ['33 fields', (f) => [...f, ...many(18, () => num(1))]], ['a list among the fields', (f) => [...f, []]], ['a short nonce', (f) => [...f.slice(0, 14), num(1)]],
    ['a number with a zero in front', (f) => f.with(8, unhex('0x0009'))], ['a time in 9 bytes', (f) => f.with(11, zeros(9).fill(1))], ['a number of 9 bytes', (f) => f.with(8, zeros(9).fill(1))], ['a short root', (f) => f.with(3, num(1))]] as [string, (f: Item[]) => Item[]][]) {
    add('a header: ' + name, 'refused header_rlp', seen(blockOf(legacy(), rc, f)));
  }
  const b = blockOf(legacy(), rc);
  add('nodes in the other order', 'refused format', seen({ ...b, nodes: [...b.nodes].reverse() }));
  add('a node twice', 'refused format', seen({ ...b, nodes: [b.nodes[0], ...b.nodes] }));
  for (const i of [0, 1]) add(`without node ${i}`, bad, seen({ ...b, nodes: [b.nodes[i]] }));
  add('a receipt without a transaction', bad, seen({ ...blockOf(legacy(), rc, undefined, 0, 1), index: 1 }));
  add('a transaction without a receipt', bad, seen(blockOf(legacy(), rc, undefined, 0, 1)));
  add('no such transaction', bad, seen({ ...b, index: 1 }));
  add('no such log', bad, seen({ ...b, logIndex: 1 }));
  add('a node that nothing used', 'refused node_unused', seen({ ...b, nodes: byHash([...b.nodes, '0xc0']) }));
  add('a number of 8 bytes', String(2n ** 64n - 1n), () => String(readHeader(blockOf(legacy(), rc, (f) => f.with(8, zeros(8).fill(255))).header, 'x').number));
  add('the parts of a header', [keccak(unhex(b.header)), hexOf(zeros(32).fill(1)), hexOf(zeros(32).fill(2))], () => { const h = readHeader(b.header, 'x'); return [h.hash, h.parent, h.state]; });
}

/** A trie of a few values under keys of one length that differ in their first nibble: a branch of leaves. The branch comes first. */
function trieOf(list: [Uint8Array, Uint8Array][]): Uint8Array[] {
  const nibble = (k: Uint8Array): number => k[0]! >> 4;
  if (new Set(list.map(([k]) => nibble(k))).size !== list.length) throw new Error('two keys begin with the same nibble');
  const leaves = list.map(([k, v]) => rlpOf([flat(Uint8Array.of(0x30 + (k[0]! & 15)), k.subarray(1)), v]));
  const branch = many(17, () => zeros(0));
  list.forEach(([k], i) => (branch[nibble(k)] = unhex(keccak(leaves[i]!))));
  return [rlpOf(branch), ...leaves];
}
const legacyTransaction = (): Uint8Array => rlpOf(many(9, () => num(1)));

/** One trie: an extension, branches with leaves inside and behind hashes, and a value in a branch. */
function tries(add: Add): void {
  const none = zeros(0);
  const long = zeros(40).fill(3);
  const ref = (b: Uint8Array): Uint8Array => unhex(keccak(b));
  const farLeaf = rlpOf([unhex('0x31'), long]);
  const branch = rlpOf([[unhex('0x32'), num(5)], ref(farLeaf), ...many(14, () => none), num(6)]);
  const ext = rlpOf([unhex('0x00ab'), ref(branch)]);
  const odd = rlpOf([unhex('0x1c'), ref(branch)]);
  const top = rlpOf([ref(ext), [unhex('0x3c'), num(7)], ref(odd), ...many(14, () => none)]);
  const set = (...n: Uint8Array[]): Nodes => new Nodes(byHash(n.map(hexOf)), 'x');
  const get = (root: Uint8Array, key: string, ...n: Uint8Array[]) => (): unknown => {
    const t = set(...n);
    try {
      const v = t.get(keccak(root), unhex(key));
      return [v && hexOf(v), t.allUsed];
    } catch (e) {
      if (e instanceof MissingNode) return 'missing';
      throw e;
    }
  };
  for (const [name, want, f] of [
    ['a leaf inside a node', ['0x07', false], get(top, '0x1c', top, ext)], ['a leaf inside a node, of another key', [null, true], get(top, '0x1d', top)], ['an empty place', [null, true], get(top, '0x3d', top)],
    ['no node at the root', 'missing', get(top, '0x1c')], ['a node missing on the way', 'missing', get(top, '0x0ab0', top)], ['a key that ends in a branch without a value', [null, true], get(top, '0x', top)],
    ['an odd extension', ['0x05', true], get(top, '0x2c02', top, odd, branch)], ['an odd extension of another path', [null, true], get(top, '0x2d02', top, odd)],
    ['the value of a branch', ['0x06', true], get(ext, '0xab', ext, branch)], ['a leaf inside, after an extension', ['0x05', true], get(ext, '0xab02', ext, branch)], ['a leaf behind a hash', [hexOf(long), true], get(ext, '0xab11', ext, branch, farLeaf)],
    ['an even extension of another path', [null, true], get(ext, '0xac11', ext)], ['an extension longer than the key', [null, true], get(rlpOf([unhex('0x00abcd'), ref(branch)]), '0xab', rlpOf([unhex('0x00abcd'), ref(branch)]))],
    ['a leaf, and a key that goes on', [null, true], get(rlpOf([unhex('0x20ab'), long]), '0xabcd', rlpOf([unhex('0x20ab'), long]))], ['a leaf longer than the key', [null, true], get(rlpOf([unhex('0x20abcd'), long]), '0xab', rlpOf([unhex('0x20abcd'), long]))],
    ['the empty trie', [null, true], () => { const t = set(); return [t.get(keccak(Uint8Array.of(0x80)), unhex('0x00')), t.allUsed]; }],
    ['a walk that fails uses nothing', [null, false, '0x07', false], () => { const t = set(top, ext); const r = t.tryWalk(() => t.get(keccak(top), unhex('0x0ab0'))); return [r, t.allUsed, hexOf(t.get(keccak(top), unhex('0x1c'))!), t.allUsed]; }],
    ['another fault in a walk is not a missing node', 'Malformed', () => set(rlpOf(num(1))).tryWalk(() => set(rlpOf(num(1))).get(keccak(rlpOf(num(1))), unhex('0x00')))],
  ] as [string, unknown, () => unknown][]) add('trie: ' + name, want, f);
  for (const [name, n] of [['a node of three items', [unhex('0x20ab'), long, num(1)]], ['a path of type 4', [unhex('0x40ab'), long]], ['an even path with a second nibble', [unhex('0x21ab'), long]], ['an even extension with a second nibble', [unhex('0x01ab'), long.subarray(0, 32)]],
    ['no path', [none, long]], ['a path that is a list', [[], long]], ['an empty leaf', [unhex('0x20ab'), none]], ['a leaf of a list', [unhex('0x20ab'), []]], ['an empty extension', [unhex('0x00'), long.subarray(0, 32)]],
    ['a name of 31 bytes', [unhex('0x00ab'), long.subarray(0, 31)]], ['a string', num(1)]] as [string, Item][]) add('trie: ' + name, 'Malformed', get(rlpOf(n), '0xab', rlpOf(n)));
  const listAsValue = rlpOf([...many(16, () => none), []]);
  add('trie: a list as the value of a branch', 'Malformed', get(listAsValue, '0x', listAsValue));

  // an account and its slots
  const key = (k: string): Uint8Array => flat(Uint8Array.of(0x20), unhex(keccak(unhex(k))));
  const state = (value: Uint8Array, change = (f: Item[]): Item[] => f) => (): unknown => {
    const slot = rlpOf([key(word(3)), value]);
    const account = rlpOf([key(TO), rlpOf(change([num(1), num(1), ref(slot), zeros(32).fill(8)]))]);
    const s = new State(keccak(account), set(account, slot));
    const other = hexOf(zeros(20));
    return [s.slot(TO, word(3)), s.slot(TO, word(4)), s.account(TO)!.code, s.account(other), s.slot(other, word(3))];
  };
  const rest = [word(0), hexOf(zeros(32).fill(8)), null, word(0)];
  add('a slot', [word(258), ...rest], state(rlpOf(unhex('0x0102'))));
  add('a slot of one byte', [word(5), ...rest], state(rlpOf(num(5))));
  add('a slot of 32 bytes', [hexOf(zeros(32).fill(1)), ...rest], state(rlpOf(zeros(32).fill(1))));
  for (const [name, v] of [['33 bytes', zeros(33).fill(1)], ['a zero in front', unhex('0x0001')], ['nothing', none], ['a list', [num(1)]]] as [string, Item][]) add('a slot: ' + name, 'Malformed', state(rlpOf(v)));
  const light = late(() => { // what a light client holds of header 7
    const base = keccak(unhex(word(7) + word(3).slice(2)));
    const slotOf = (i: bigint, v: Uint8Array): [Uint8Array, Uint8Array] => [unhex(keccak(unhex(word(BigInt(base) + i)))), rlpOf(v)];
    const packed = flat(Uint8Array.of(0xee), num(0x01020304), unhex('0x0506070809101112')); // a byte of another field, nanoseconds, seconds
    const root = trieOf([slotOf(0n, zeros(32).fill(0xaa)), slotOf(1n, zeros(32).fill(0xbb)), slotOf(2n, packed)]);
    const account = rlpOf([key(TO), rlpOf([num(1), num(1), ref(root[0]!), zeros(32).fill(8)])]);
    return [keccak(account), [...root, account]] as const;
  });
  const recorded = (address: Hex, ...heights: bigint[]) => (): unknown => {
    const [root, nodes] = light();
    const header = blockOf(legacyTransaction(), receiptOf(2, []), (f) => f.with(3, unhex(root))).header;
    const S = new Session();
    const r = new RecordsFile({ kind: 'records', format: 'zkev-add/1', core: word(1), block: header, nodes: byHash(nodes.map(hexOf)) }, S);
    return [...heights.map((h) => r.at({ lightClient: address } as any, h)), r.asked, r.used, S.blocks.map((b) => b.role)];
  };
  const role = ['the block of a records file'];
  const held = { code: hexOf(zeros(32).fill(8)), head: { hash: '0x' + 'aa'.repeat(32), next: '0x' + 'bb'.repeat(32), seconds: 0x0506070809101112n, nanos: 0x01020304n } };
  add('a record of a light client', [held, true, true, role], recorded(TO, 7n));
  add('no record at this height', [{ ...held, head: null }, true, false, role], recorded(TO, 8n));
  add('no light client at this address', [{ code: '0x', head: null }, true, false, role], recorded(hexOf(zeros(20)), 7n));
  add('a records file without nodes shows nothing', [null, false, false, role], () => {
    const S = new Session();
    const r = new RecordsFile({ kind: 'records', format: 'zkev-add/1', core: word(1), block: blockOf(legacyTransaction(), receiptOf(2, [])).header, nodes: ['0x80'] }, S);
    return [r.at({ lightClient: TO } as any, 7n), r.asked, r.used, S.blocks.map((b) => b.role)];
  });
  add('an account of five fields', 'Malformed', state(rlpOf(num(1)), (f) => [...f, num(1)]));
}

/** The call of a real proof, and any word of its frame changed. */
function proofCalls(add: Add, load: Load): void {
  const real = load('tools/zkev/sources/base-sepolia-history.json').transactions.map((t: any) => t.tx).find((t: any) => t.input.startsWith(PROVE));
  const input = unhex(real.input);
  const size = Number('0x' + real.input.slice(2 + 2 * 100, 2 + 2 * 132)); // the length of the public values
  const direct = (b: Uint8Array, type = 2, dest = real.to, selectors = [PROVE]): boolean => directProof({ type, to: dest, input: b }, real.to, selectors, size) !== null;
  add('a direct proof', [true, true, false, false, false, false, false], () => [direct(input), direct(input, 0), direct(input, 3), direct(input, 2, TO), direct(flat(input, zeros(1))), direct(input.subarray(0, -1)), direct(input, 2, real.to, [])]);
  const values: [number, number][] = [[128, size], [128 + size + 32, 356], [128 + size + 32 + 384 + 32, 260]]; // where the values are: they are judged elsewhere
  add('a direct proof with any byte of its frame changed', [], () => Array.from({ length: input.length - 4 }, (_, i) => i).filter((i) => i % 32 >= 30 || i % 32 === 0).filter((i) => {
    const b = Uint8Array.from(input);
    b[4 + i]! ^= 1;
    return direct(b) !== values.some(([from, n]) => i >= from && i < from + n);
  }));
}

/** Calls of the kernel with every word and length changed, as the reference answers them (tools/zkev/kernel_calls.py, the same changes in the same order). */
function kernelCalls(add: Add, load: Load): void {
  const { calls, kernel } = load('tools/zkev/sources/kernel-calls.json');
  const places = [[31, 1], [31, 2], [30, 1], [27, 1], [23, 1], [11, 1], [0, 128]] as const;
  calls.forEach((c: any, k: number) => {
    const input = unhex(c.input);
    const ask = (b: Uint8Array, type = 2, dest = kernel, kind = c.kind): boolean => isKernelCall({ type, to: dest, input: b }, kernel, kind);
    add(`kernel call ${k}`, [c.direct, c.direct, c.direct, c.direct, false, false, false], () => [ask(input), ask(input, 0), ask(input, 1), ask(input, 4), ask(input, 3), ask(input, 2, TO), ask(input, 2, kernel, 3 - c.kind)]);
    add(`kernel call ${k}, changed`, c.answers, () => {
      if (c.answers === '') return '';
      const out: boolean[] = [];
      for (let w = 4; w < input.length - 31; w += 32) {
        for (const [i, bit] of places) {
          const b = Uint8Array.from(input);
          b[w + i]! ^= bit;
          out.push(ask(b));
        }
      }
      for (const n of [1, 2, 20, 32, 33, 64, input.length >> 1, input.length - 4, input.length]) out.push(ask(input.subarray(0, input.length - n)));
      for (const n of [1, 32, 64]) out.push(ask(flat(input, zeros(n))));
      return out.map(Number).join('');
    });
  });
}

/** The 19 words of a real statement, and each rule about them. */
function statements(add: Add, load: Load): void {
  const core = load('test/fixtures/zk/bases/executed-7c69d584.json');
  const row = load('spec/release-list.json').releases[0].deployments.find((r: any) => r.adapter === core.authorization.adapter && r.chainId === core.leg.chainId);
  const t = decodeTransaction(unhex(core.intent.transaction));
  const proof = included(core.authorization.event, 'x');
  const call = directProof(proof.transaction, row.anchor, [PROVE], INTENT_BYTES)!;
  const pv = words(call.publicValues);
  const x: Expected = { row, principal: t.principal, accountId: accountId(t.principal), txHash: t.hash, entryHash: t.entryHash, ran: true };
  const tag = (v: number): Hex => '0x' + createHash('sha256').update(`ZKLC/P_intent/v${v}`).digest('hex');
  const is = (name: string, i: number, v: Hex | bigint | null, ran: string, not = ran, change = {}): void => {
    for (const [r, want] of [[true, ran], [false, not]] as const) {
      add(`statement: ${name}${r ? '' : ', of a leg that did not run'}`, want === 'ok' ? want : 'refused ' + want, () => {
        checkStatement(pv.with(i, v === null ? null as any : typeof v === 'bigint' ? word(v) : v), { ...x, ran: r, row: { ...row, ...change } });
        return 'ok';
      });
    }
  };
  is('the real one', 0, pv[0]!, 'ok');
  for (const v of [1, 2, 3]) is(`version ${v}`, 0, tag(v), 'statement_version');
  for (const v of [0, 5]) is(`the tag of version ${v}`, 0, tag(v), 'statement_id');
  for (const v of [3n, 5n]) is(`guest version ${v}`, 1, v, 'guest_version');
  is('another partition', 2, word(1), 'chain_id_hash');
  const lowest = { minHeaderHeight: '5' };
  for (const [v, ran, not] of [[0n, 'header_height', 'header_height'], [1n, 'header_height', 'ok'], [4n, 'header_height', 'ok'], [5n, 'ok', 'ok'], [2n ** 64n - 1n, 'ok', 'ok'], [2n ** 64n, 'header_height', 'header_height']] as const) is(`header ${v} where 5 is the lowest`, 3, v, ran, not, lowest);
  is('another chain', 5, 1n, 'statement_chain');
  is('another anchor', 6, word(1), 'statement_anchor');
  is('another account', 7, word(1), 'statement_account');
  is('another transaction', 8, word(1), 'statement_tx');
  is('another entry', 9, word(1), 'leaf_mismatch');
  is('word 10 at its highest', 10, 2n ** 64n - 1n, 'ok');
  is('word 10 above', 10, 2n ** 64n, 'statement_range');
  const executors = { allowedExecutorVersions: [9, 10] };
  for (const [v, want] of [[8n, 'executor_version'], [9n, 'ok'], [10n, 'ok'], [11n, 'executor_version']] as const) is(`executor ${v} where 9 and 10 may be`, 11, v, want, want, executors);
  for (const bit of [1n, 5n, 6n, 255n]) is(`flag ${bit}, which nobody knows`, 12, (1n << bit) | 29n, 'flags_unknown');
  for (const [v, need, ran, not] of [[12n, 0, 'ok', 'ok'], [13n, 0, 'ok', 'ok'], [8n, 0, 'flags_required', 'ok'], [4n, 0, 'flags_required', 'ok'], [0n, 0, 'flags_required', 'ok'], [12n, 17, 'flags_required', 'flags_required'], [28n, 17, 'flags_required', 'flags_required'],
    [13n, 17, 'flags_required', 'flags_required'], [17n, 17, 'flags_required', 'ok'], [29n, 17, 'ok', 'ok']] as const) is(`flags ${v} where ${need} are required`, 12, v, ran, not, { requiredFlags: need });
  is('word 13', 13, 1n, 'statement_range');
  is('no word 14', 14, null, 'ok');
  is('another word 14', 14, word(1), 'statement_account');
  for (const i of [16, 18]) {
    is(`word ${i} at its highest`, i, 2n ** 64n - 1n, 'ok');
    is(`word ${i} above`, i, 2n ** 64n, 'header_height');
  }
  const { logs, log } = proof;
  const [a, b] = [words(log.data), words(logs[core.authorization.event.logIndex + 1]!.data)];
  const agree = (v: readonly Hex[]): boolean => eventsAgree(v, log.topics[2]!, a, b);
  add('the two events and the statement, with each word changed', [3, 7, 9, 10, 11, 12, 15, 16, 17, 18], () => (agree(pv) ? pv.map((_, i) => i).filter((i) => !agree(pv.with(i, word(99)))) : 'no'));
}

export function byteCases(load: Load): Case[] {
  const out: Case[] = [];
  const add: Add = (name, want, f) => void out.push({ name, want, got: () => said(f) });
  texts(add);
  rlps(add);
  blocks(add);
  tries(add);
  const legWords = [1n, 5n, 1n, 6n, 0n, 1n, 2n, 0n].map((x) => word(x));
  const index = (...w: (Hex | bigint)[]) => (): unknown => decodeIndex(unhex('0x' + w.map((x) => (typeof x === 'bigint' ? word(x) : x).slice(2)).join(''))).length;
  const magic = ('0x' + Buffer.from('CERTEN-KERNEL-INDEX').toString('hex')).padEnd(66, '0');
  add('the number in no bytes', '0', () => String(big(zeros(0))));
  add('the slot behind the last one', word(0), () => plus(word(2n ** 256n - 1n), 1n));
  add('an index of one leg', 1, index(magic, 1n, 1n, ...legWords));
  add('an index of no leg', 'Malformed', index(magic, 1n, 0n));
  for (const b of [1n, 2n ** 248n]) {
    add(`an index with ${b} more as version`, 'Malformed', index(magic, 1n + b, 1n, ...legWords));
    add(`an index with ${b} more as count`, 'Malformed', index(magic, 1n, 1n + b, ...legWords));
  }
  add('an index and a byte', 'Malformed', () => decodeIndex(flat(unhex(magic), unhex(word(1)), unhex(word(1)), ...legWords.map(unhex), zeros(1))));
  forms(add, load);
  proofCalls(add, load);
  kernelCalls(add, load);
  statements(add, load);
  return out;
}

/** An Accumulate transaction with these items. */
export function makeTransaction(principal: string, list: Uint8Array[]): Uint8Array {
  const long = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...long(Math.floor(n / 128))]);
  const field = (n: number, v: Uint8Array): Uint8Array => flat(Uint8Array.of(n, ...long(v.length)), v);
  return flat(field(1, flat(field(1, bytesOf(principal)), Uint8Array.of(2), zeros(32).fill(1))), field(2, flat(Uint8Array.of(1, 5), field(2, flat(Uint8Array.of(1, 3), ...list.map((x) => field(2, x)))))));
}

/** Transactions of Accumulate: the fields and their order. */
export function transactionCases(load: Load): Case[] {
  const real = load('test/fixtures/zk/bases/executed-7c69d584.json');
  const field = (n: number, v: Uint8Array): Uint8Array => flat(Uint8Array.of(n, v.length), v);
  const principal = field(1, bytesOf('acc://a/k'));
  const initiator = flat(Uint8Array.of(2), zeros(32).fill(1));
  const item = (n: number): Uint8Array => field(2, zeros(n).fill(5));
  const memo = field(3, bytesOf('m'));
  const make = (header: Uint8Array, items: Uint8Array, tail = zeros(0), type = Uint8Array.of(1, 5, 2)): Uint8Array => {
    const entry = flat(Uint8Array.of(1, 3), items);
    return flat(field(1, header), field(2, flat(type, Uint8Array.of(entry.length), entry, tail)));
  };
  const head = flat(principal, initiator);
  const good = make(head, item(3));
  const out: Case[] = [];
  const add = (name: string, want: unknown, b: Uint8Array): void => void out.push({ name: 'transaction: ' + name, want, got: () => said(() => { const t = decodeTransaction(b); return [t.principal, t.items.length]; }) });
  out.push({ name: 'transaction: the real one', want: [real.leg.txHash, real.kernel.principalUrl], got: () => { const t = decodeTransaction(unhex(real.intent.transaction)); return [t.hash, t.principal]; } });
  add('a small one', ['acc://a/k', 1], good);
  add('write to state', ['acc://a/k', 1], make(head, item(3), Uint8Array.of(4, 1)));
  add('every field of the header', ['acc://a/k', 2], make(flat(head, ...[3, 4, 5, 6, 7, 7, 8].map((n) => field(n, bytesOf('m')))), flat(item(3), item(64))));
  // 14 bytes stand before the item in the body
  add('a body of 2^24 - 1 bytes', ['acc://a/k', 1], makeTransaction('acc://a/k', [zeros((1 << 24) - 15)]));
  out.push({ name: 'transaction: a body of 2^24 bytes', want: 'Malformed', got: () => said(() => decodeTransaction(makeTransaction('acc://a/k', [zeros((1 << 24) - 14)]))) });
  for (const n of [0, 127, 128, 129, 16384]) add(`an item of ${n} bytes`, ['acc://a/k', 2], makeTransaction('acc://a/k', [zeros(3), zeros(n)]));
  add('a principal with byte 127', ['acc://a/' + String.fromCharCode(127), 1], make(flat(field(1, flat(bytesOf('acc://a/'), Uint8Array.of(127))), initiator), item(3)));
  add('an initiator with one bit', ['acc://a/k', 1], make(flat(principal, Uint8Array.of(2), zeros(32).fill(1, 31)), item(3)));
  const bodyAt = head.length + 2;
  for (const [name, b] of [
    ['a byte more', flat(good, zeros(1))], ['a byte less', good.subarray(0, -1)], ['nothing', zeros(0)], ['only a header', good.subarray(0, bodyAt)], ['the body first', flat(good.subarray(bodyAt), good.subarray(0, bodyAt))],
    ['no principal', make(initiator, item(3))], ['an empty principal', make(flat(field(1, zeros(0)), initiator), item(3))], ['a principal outside ASCII', make(field(1, Uint8Array.of(200)), item(3))], ['a principal with byte 128', make(flat(field(1, flat(bytesOf('acc://a/'), Uint8Array.of(128))), initiator), item(3))], ['a field twice', make(flat(head, memo, memo), item(3))],
    ['fields in another order', make(flat(initiator, principal), item(3))], ['field 7 after 8', make(flat(head, field(8, bytesOf('m')), field(7, bytesOf('m'))), item(3))], ['an entry that is longer than the body', flat(field(1, head), field(2, flat(Uint8Array.of(1, 5, 2, 8, 1, 3), item(3))))],
    ['a number that has no end', Uint8Array.of(1, 0x80)], ['a number of 200 bytes', flat(Uint8Array.of(1), zeros(200).fill(0x80), Uint8Array.of(1), good)], ['field 9', make(flat(head, field(9, bytesOf('m'))), item(3))], ['field 0', make(flat(field(0, bytesOf('m')), head), item(3))], ['an initiator of zeros', make(flat(principal, Uint8Array.of(2), zeros(32)), item(3))],
    ['a header of 64 bytes', make(flat(head, field(3, zeros(64 - head.length - 2).fill(65))), item(3))], ['another body', make(head, item(3), undefined, Uint8Array.of(1, 6, 2))], ['no item', make(head, zeros(0))], ['another field in the entry', make(head, memo)],
    ['write to state 0', make(head, item(3), Uint8Array.of(4, 0))], ['scratch', make(head, item(3), Uint8Array.of(3, 1))], ['a number in a longer form', flat(Uint8Array.of(1, 0x80 + head.length, 0), head, good.subarray(bodyAt))],
    ['a number of 11 bytes', flat(Uint8Array.of(1), zeros(10).fill(0x81), Uint8Array.of(1), good)], ['a number above 64 bits', flat(Uint8Array.of(1), zeros(9).fill(0xff), Uint8Array.of(2), good)], ['a value of 2^24 bytes', flat(Uint8Array.of(1, 0x80, 0x80, 0x80, 8), zeros(1 << 24))],
    ['another kind of entry', make(head, item(3), undefined, Uint8Array.of(1, 5, 3))],
  ] as [string, Uint8Array][]) add(name, 'Malformed', b);
  const sha = (b: Uint8Array): Hex => `0x${createHash('sha256').update(b).digest('hex')}`;
  const pair = (a: Hex, b: Hex): Hex => sha(flat(unhex(a), unhex(b)));
  const [a, b, c, d, e, f, g] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => sha(bytesOf(x))) as [Hex, Hex, Hex, Hex, Hex, Hex, Hex];
  const four = pair(pair(a, b), pair(c, d));
  out.push({ name: 'the root of 1, 2, 3, 5 and 7 hashes', want: [a, pair(a, b), pair(pair(a, b), c), pair(four, e), pair(four, pair(pair(e, f), g))], got: () => [1, 2, 3, 5, 7].map((n) => merkleRoot([a, b, c, d, e, f, g].slice(0, n))) });
  return out;
}
