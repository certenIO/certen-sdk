// Cases about bytes: the text of a file, RLP, tries, headers, envelopes, receipts, slots, the call of a proof, and Accumulate transactions.
import { createHash } from 'node:crypto';
import { keccak, unhex, word, type Hex } from '../../src/zk/bytes.js';
import { canonical, parse } from '../../src/zk/json.js';
import { directProof, PROVE } from '../../src/zk/kernel/abi.js';
import { decodeTransaction, merkleRoot } from '../../src/zk/statement/transaction.js';
import { included, readHeader, State } from '../../src/zk/target/block.js';
import { MissingNode, Nodes, rlp } from '../../src/zk/target/trie.js';
import { said, type Case } from './zkev-cases.js';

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
  add('a text that is canonical', good, () => Buffer.from(canonical(parse(bytesOf(good)))).toString());
}

function rlps(add: Add): void {
  let deep: Item = zeros(0);
  for (let i = 0; i < 64; i++) deep = [deep];
  add('lists 64 deep', true, () => Array.isArray(rlp(rlpOf(deep))));
  add('lists 65 deep', 'Malformed', () => rlp(rlpOf([deep])));
  for (const [name, b] of [['a byte after the item', '0x8000'], ['a long form for a short string', '0xb80161'], ['one byte in the string form', '0x8161'], ['cut', '0x8261'], ['nothing', '0x']] as const) add('RLP: ' + name, 'Malformed', () => rlp(unhex(b)));
}

/** A block with one transaction in it: each of its tries is one leaf. */
function blocks(add: Add): void {
  const leaf = (v: Uint8Array): Uint8Array => rlpOf([unhex('0x2080'), v]); // index 0 has the key 0x80
  const logs: Item = [[to, [zeros(32)], num(1)]];
  const receipt: Item[] = [num(1), num(1), zeros(256), logs];
  const same = (f: Item[]): Item[] => f;
  const block = (tx: Uint8Array, rc: Uint8Array, change = same): any => {
    const root = (b: Uint8Array): Uint8Array => unhex(keccak(leaf(b)));
    const f: Item[] = [zeros(32), zeros(32), to, zeros(32), root(tx), root(rc), zeros(256), zeros(0), num(9), num(1), num(1), num(5), zeros(0), zeros(32), zeros(8)];
    return { header: hexOf(rlpOf(change(f))), index: 0, logIndex: 0, nodes: byHash([leaf(tx), leaf(rc)].map(hexOf)) };
  };
  const legacy = (o: Record<number, Item> = {}, n = 9): Uint8Array => rlpOf(many(n, (i) => o[i] ?? (i === 3 ? to : i === 5 ? num(9) : i === 6 ? num(2 * 84532 + 35) : num(1))));
  const typed = (type: number, n: number, at: number, o: Record<number, Item> = {}): Uint8Array => flat(Uint8Array.of(type), rlpOf(many(n, (i) => o[i] ?? (i === at ? to : i === at + 2 ? num(9) : i === 0 ? num(5) : num(1)))));
  const seen = (b: any) => (): unknown => {
    const { transaction: t, log, block: h } = included(b, 'x');
    return [t.type, t.to, hexOf(t.input), t.chainId === null ? null : String(t.chainId), log.address, [h.number, h.timestamp, h.epoch].join()];
  };
  const rc = rlpOf(receipt);
  const rcOf = (type: number): Uint8Array => flat(Uint8Array.of(type), rc);
  const end = [TO, '9,5,0'];
  const bad = 'refused receipt';
  add('a legacy transaction', [0, TO, '0x09', '84532', ...end], seen(block(legacy(), rc)));
  for (const [v, chain] of [[27, null], [28, null], [34, null], [35, '0'], [36, '0'], [37, '1']] as const) add(`a legacy transaction with v ${v}`, [0, TO, '0x09', chain, ...end], seen(block(legacy({ 6: num(v) }), rc)));
  for (const [type, n, i] of [[1, 11, 4], [2, 12, 5], [4, 13, 5]] as const) {
    add(`type ${type}`, [type, TO, '0x09', '5', ...end], seen(block(typed(type, n, i), rcOf(type))));
    for (const m of [n - 1, n + 1]) add(`type ${type} with ${m} fields`, bad, seen(block(typed(type, m, i), rcOf(type))));
    for (const [what, o] of [['to', { [i]: [to] }], ['the input', { [i + 2]: [] }], ['the chain', { 0: [] }]] as [string, Record<number, Item>][]) add(`type ${type}, a list in the place of ${what}`, bad, seen(block(typed(type, n, i, o), rcOf(type))));
  }
  add('type 3', [3, '0x', '0x', null, ...end], seen(block(typed(3, 14, 5), rcOf(3))));
  add('type 126', [126, '0x', '0x', null, ...end], seen(block(flat(Uint8Array.of(126), num(1)), rcOf(126))));
  add('the receipt of another type', bad, seen(block(typed(2, 12, 5), rcOf(1))));
  for (const [name, r] of [['of a failed transaction', [zeros(0), ...receipt.slice(1)]], ['with a list as status', [[num(1)], ...receipt.slice(1)]], ['of three fields', [num(1), num(1), logs]], ['with a string for its logs', [...receipt.slice(0, 3), num(1)]]] as [string, Item][]) {
    add('a receipt ' + name, bad, seen(block(legacy(), rlpOf(r))));
  }
  for (const [name, x] of [['two fields', [[to, []]]], ['topics as a string', [[to, to, num(1)]]], ['a short address', [[num(1), [], num(1)]]], ['a short topic', [[to, [num(1)], num(1)]]], ['data as a list', [[to, [], []]]], ['a string', [to]], ['none', []]] as [string, Item][]) {
    add('a log: ' + name, bad, seen(block(legacy(), rlpOf([...receipt.slice(0, 3), x]))));
  }
  add('a legacy transaction of 8 fields', bad, seen(block(legacy({}, 8), rc)));
  add('a header with an epoch and 32 fields', [0, TO, '0x09', '84532', TO, '9,5,258'], seen(block(legacy(), rc, (f) => [...f.slice(0, 14), unhex('0x0000010200000009'), ...many(17, () => num(1))])));
  for (const [name, f] of [['14 fields', (f) => f.slice(0, 14)], ['33 fields', (f) => [...f, ...many(18, () => num(1))]], ['a list among the fields', (f) => [...f, []]], ['a short nonce', (f) => [...f.slice(0, 14), num(1)]],
    ['a number with a zero in front', (f) => f.with(8, unhex('0x0009'))], ['a number of 9 bytes', (f) => f.with(8, zeros(9).fill(1))], ['a short root', (f) => f.with(3, num(1))]] as [string, (f: Item[]) => Item[]][]) {
    add('a header: ' + name, 'refused header_rlp', seen(block(legacy(), rc, f)));
  }
  const b = block(legacy(), rc);
  add('nodes in the other order', 'refused format', seen({ ...b, nodes: [...b.nodes].reverse() }));
  add('a node twice', 'refused format', seen({ ...b, nodes: [b.nodes[0], ...b.nodes] }));
  for (const i of [0, 1]) add(`without node ${i}`, bad, seen({ ...b, nodes: [b.nodes[i]] }));
  add('no such transaction', bad, seen({ ...b, index: 1 }));
  add('no such log', bad, seen({ ...b, logIndex: 1 }));
  add('a node that nothing used', 'refused node_unused', seen({ ...b, nodes: byHash([...b.nodes, '0xc0']) }));
  add('a header is named by its hash', keccak(unhex(b.header)), () => readHeader(b.header, 'x').hash);
}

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
  for (const [name, n] of [['a node of three items', [num(1), num(1), num(1)]], ['a path of type 4', [unhex('0x41'), long]], ['an even path with a second nibble', [unhex('0x21ab'), long]], ['an even extension with a second nibble', [unhex('0x01ab'), long.subarray(0, 32)]],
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
  add('a slot of 32 bytes', [hexOf(zeros(32).fill(1)), ...rest], state(rlpOf(zeros(32).fill(1))));
  for (const [name, v] of [['33 bytes', zeros(33).fill(1)], ['a zero in front', unhex('0x0001')], ['nothing', none], ['a list', [num(1)]]] as [string, Item][]) add('a slot: ' + name, 'Malformed', state(rlpOf(v)));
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

export function byteCases(load: Load): Case[] {
  const out: Case[] = [];
  const add: Add = (name, want, f) => void out.push({ name, want, got: () => said(f) });
  texts(add);
  rlps(add);
  blocks(add);
  tries(add);
  proofCalls(add, load);
  return out;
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
  add('an initiator with one bit', ['acc://a/k', 1], make(flat(principal, Uint8Array.of(2), zeros(32).fill(1, 31)), item(3)));
  const bodyAt = head.length + 2;
  for (const [name, b] of [
    ['a byte more', flat(good, zeros(1))], ['a byte less', good.subarray(0, -1)], ['nothing', zeros(0)], ['only a header', good.subarray(0, bodyAt)], ['the body first', flat(good.subarray(bodyAt), good.subarray(0, bodyAt))],
    ['no principal', make(initiator, item(3))], ['an empty principal', make(flat(field(1, zeros(0)), initiator), item(3))], ['a principal outside ASCII', make(field(1, Uint8Array.of(200)), item(3))], ['a field twice', make(flat(head, memo, memo), item(3))],
    ['fields in another order', make(flat(initiator, principal), item(3))], ['field 9', make(flat(head, field(9, bytesOf('m'))), item(3))], ['field 0', make(flat(field(0, bytesOf('m')), head), item(3))], ['an initiator of zeros', make(flat(principal, Uint8Array.of(2), zeros(32)), item(3))],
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
