/**
 * A kernel on Midnight as it stands on the chain: its epoch, the accounts it obeys, the attestor records it holds.
 *
 * Midnight has no call that answers a question. What a contract holds is read from its serialized state (`midnight:contract-state[v8]:`),
 * which an indexer gives out. The decoder follows the validators' `pkg/midnight/mnstate`. Anything it does not know is unreadable, never a
 * kernel with other contents; a contract that can be read and is not the released kernel is `KERNEL_NOT_GENUINE`.
 */
import { sha256 } from '../sha256.js';
import { bytesToHex, concatBytes, hexToBytes, utf8 } from '../bytes.js';
import { KERNEL_ERROR_CODES, KERNEL_ZERO_HASH, hash32, hex0x, kernelFail, type Hex } from './wire.js';
import { checkEvmRpcEndpoint, evmRpcCall } from '../evm-rpc.js';

/** SHA-256 of the verifier key of each entry point of the released kernel. */
export const MIDNIGHT_KERNEL_OPS: Readonly<Record<string, string>> = Object.freeze({
  control: 'ce5d64b9556511a16ef01e19c879ad85ea2a75a8355ac1de39ac43bad0c4737b',
  deposit: 'f22102ffe64fee908f6fdeafeea611f984897ded404884093acc222520ca16f4',
  depositShielded: 'd398ad2cc84f5675a13237d0a83fc9ebf00d92705b4a39a30aae451f32ea3e8d',
  execute: 'b537f2280b1379dc667cabc048f205d7f5751d37bd0a7ba09db93f2b387cb15b',
});

export interface MidnightKernelState {
  chainId: bigint;
  /** The account id (kernelAccountId) of the data account whose payments it makes, and of the one that changes its attestors. */
  principalHash: Hex;
  controlHash: Hex;
  epoch: Hex;
  /** The ids of the attestor records it holds, in their places. */
  verifierIds: Hex[];
  /** The kernel's names (midnightUsedKey) of the transactions it has run. */
  used: Hex[];
}

const TAG = utf8('midnight:contract-state[v8]:');
const KEY_TAG = utf8('midnight:verifier-key[v7]:');
/** More looks at nodes than any kernel needs. Nodes are shared, so a small state could otherwise be made to take for ever. */
const MAX_VISITS = 500_000;

class Unknown extends Error {}
const unknown = (why: string): never => { throw new Unknown(why); };

class Bytes {
  at = 0;
  constructor(readonly b: Uint8Array) {}
  byte(): number { return this.at < this.b.length ? this.b[this.at++]! : unknown('cut off'); }
  take(n: number): Uint8Array {
    if (n > this.b.length - this.at) unknown('cut off');
    this.at += n;
    return this.b.subarray(this.at - n, this.at);
  }
  /** A SCALE compact integer. */
  number(): number {
    const first = this.byte();
    const mode = first & 3;
    const rest = this.take(mode === 3 ? (first >> 2) + 4 : (1 << mode) - 1);
    let v = 0n;
    for (let i = rest.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(rest[i]!);
    if (mode !== 3) v = (v << 6n) | BigInt(first >> 2);
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : unknown('a number past 2^53');
  }
  vec(): Uint8Array { return this.take(this.number()); }
}

interface Stored { data: Uint8Array; children: Stored[] }
class Node extends Bytes {
  private next = 0;
  constructor(private readonly s: Stored, private readonly left: { visits: number }) {
    super(s.data);
    if (--left.visits < 0) unknown('too many nodes');
  }
  child(): Node { return this.next < this.s.children.length ? new Node(this.s.children[this.next++]!, this.left) : unknown('a child is missing'); }
}

/** The atoms of an aligned value: little-endian, without the zero bytes at their end. */
function atoms(data: Uint8Array): Uint8Array[] {
  const r = new Bytes(data);
  // The first two bits are flags; five, seven and seven more are a number.
  const flagged = (): { many: boolean; sized: boolean; n: number } => {
    const first = r.byte();
    let n = first & 0x1f;
    if (first & 0x20) {
      const second = r.byte();
      n |= (second & 0x7f) << 5;
      if (second & 0x80) n |= (r.byte() & 0x7f) << 12;
    }
    return { many: (first & 0x80) !== 0, sized: (first & 0x40) !== 0, n };
  };
  const atom = (f: { many: boolean; sized: boolean; n: number }): Uint8Array => (f.many ? unknown('an atom of another kind') : f.sized ? r.take(f.n) : Uint8Array.of(f.n));
  const f = flagged();
  return f.many ? Array.from({ length: f.n }, () => atom(flagged())) : [atom(f)];
}

type Nibbles = readonly number[];
/** Every value of a Merkle-Patricia trie with its path. */
function trie(n: Node, path: Nibbles = []): { path: Nibbles; value: Node }[] {
  const kind = n.byte();
  if (kind === 0) return [];
  n.number(); // how many are below
  if (kind === 1) return [{ path, value: n.child() }];
  if (kind === 2) return Array.from({ length: 16 }, (_, i) => trie(n.child(), [...path, i])).flat();
  if (kind === 3) {
    const length = n.byte();
    const nibbles = [...n.vec()].flatMap((c) => [c >> 4, c & 15]);
    if (nibbles.length !== length && nibbles.length !== length + 1) unknown('a path of another length');
    return trie(n.child(), [...path, ...nibbles.slice(0, length)]);
  }
  if (kind === 4) return [{ path, value: n.child() }, ...trie(n.child(), path)];
  return unknown(`a node of kind ${kind}`);
}

function entries<V>(n: Node, key: (k: Node) => string, value: (v: Node) => V): Map<string, V> {
  const out = new Map<string, V>();
  for (const e of trie(n.child())) {
    const k = key(e.value.child());
    if (out.has(k)) unknown('a key twice');
    out.set(k, value(e.value.child()));
  }
  return out;
}

const bytes32 = (a: Uint8Array | undefined): Hex => {
  if (!a || a.length > 32) return unknown('not 32 bytes');
  const b = new Uint8Array(32);
  b.set(a);
  return hex0x(b);
};

type Value = null | Uint8Array[] | Map<string, Value> | { list: Value[] };
function valueOf(n: Node): Value {
  const kind = n.byte();
  if (kind === 0) return null;
  if (kind === 1) return atoms(n.child().b);
  if (kind === 2) return entries(n, (k) => bytes32(atoms(k.b)[0]), valueOf);
  if (kind !== 3) return unknown(`a value of kind ${kind}`);
  const found = new Map(trie(n.child()).map((e) => [Number(`0x0${e.path.map((x) => x.toString(16)).join('')}`), valueOf(e.value)]));
  return { list: Array.from({ length: found.size }, (_, i) => (found.has(i) ? found.get(i)! : unknown('a gap in a list'))) };
}

/** The entry point's verifier key as Midnight writes it with its tag, null without one. */
function operation(n: Node): Uint8Array | null {
  if (n.byte() !== 0) unknown('a verifier key of the old kind');
  if (n.byte() === 0) return null;
  const from = n.at;
  n.vec();
  return concatBytes(KEY_TAG, n.b.subarray(from, n.at));
}

function decode(raw: Uint8Array): { state: Value; operations: Map<string, Uint8Array | null>; committee: number } {
  const r = new Bytes(raw);
  if (bytesToHex(r.take(Math.min(TAG.length, raw.length))) !== bytesToHex(TAG)) unknown('it is not a contract-state[v8]');
  const nodes: Stored[] = [];
  for (let left = r.number(); left > 0; left--) {
    const children: Stored[] = [];
    for (let kids = r.number(); kids > 0; kids--) children.push(nodes[r.number()] ?? unknown('a child after its parent'));
    nodes.push({ children, data: r.vec() });
  }
  if (r.at !== raw.length) unknown('bytes after the state');
  const root = new Node(nodes.at(-1) ?? unknown('it is empty'), { visits: MAX_VISITS });
  const state = valueOf(root);
  root.child();
  root.child(); // the reference counts of the storage
  const operations = entries(root, (k) => new TextDecoder('utf-8', { fatal: true }).decode(new Bytes(k.b).vec()), operation);
  return { state, operations, committee: root.number() };
}

/**
 * The kernel in a serialized contract state. Refuses with `KERNEL_NOT_GENUINE` a contract that is not the released kernel bound to this
 * network, and with `KERNEL_EPOCH_UNREADABLE` a state that this version of the SDK does not know. `ops` are for tests.
 */
export function decodeMidnightKernel(raw: Uint8Array | Hex, chainId: bigint | number, ops: Readonly<Record<string, string>> = MIDNIGHT_KERNEL_OPS): MidnightKernelState {
  const wrong = (why: string): never => kernelFail(KERNEL_ERROR_CODES.notGenuine, `the contract is not a CERTEN kernel: ${why}`);
  try {
    const c = decode(typeof raw === 'string' ? hexToBytes(raw) : raw);
    if ([...c.operations.keys()].sort().join() !== Object.keys(ops).sort().join()) wrong('it has other entry points');
    for (const [name, want] of Object.entries(ops)) {
      if (bytesToHex(sha256(c.operations.get(name) ?? new Uint8Array(0))) !== want) wrong(`the verifier key of ${name} is not the released one`);
    }
    if (c.committee !== 0) wrong(`${c.committee} key(s) can change it`);
    const f = c.state !== null && 'list' in c.state ? c.state.list : unknown('its ledger is not a list');
    if (f.length !== 8) unknown(`its ledger has ${f.length} fields`);
    const cell = (i: number): Uint8Array[] => { const v = f[i]!; return Array.isArray(v) ? v : unknown(`field ${i} has another form`); };
    const map = (i: number): string[] => { const v = f[i]!; return v instanceof Map ? [...v.keys()] : unknown(`field ${i} has another form`); };
    const ids = cell(4).map(bytes32);
    const held = ids.filter((x) => x !== KERNEL_ZERO_HASH);
    const k: MidnightKernelState = {
      chainId: BigInt(`0x0${bytesToHex(Uint8Array.from(cell(0)[0] ?? []).reverse())}`), principalHash: bytes32(cell(1)[0]), controlHash: bytes32(cell(2)[0]),
      epoch: bytes32(cell(3)[0]), verifierIds: held, used: map(6),
    };
    map(7);
    if (ids.length !== 4 || held.length === 0 || ids.slice(0, held.length).join() !== held.join() || new Set(held).size !== held.length
      || [...held].sort().join() !== map(5).sort().join()) wrong('its attestor ids and records do not fit together');
    if (k.chainId !== BigInt(chainId)) wrong(`it is bound to network ${k.chainId}`);
    return k;
  } catch (e) {
    if (e instanceof Unknown || e instanceof RangeError || e instanceof TypeError) return kernelFail(KERNEL_ERROR_CODES.epoch, `the state of the contract cannot be read: ${e.message}`);
    throw e;
  }
}

/** What the builder reads of Midnight: the kernel at an address, or null when there is no contract. */
export interface KernelMidnightReader {
  kernel(chainId: bigint, address: Hex): Promise<MidnightKernelState | null>;
}

const MAX_REPLY_CHARS = 8_000_000;
/** A newest block older than this is no present: an indexer that stands still answers for any old block. Midnight makes one about every 6 seconds. */
export const KERNEL_MIDNIGHT_MAX_AGE_S = 300;

/**
 * A reader over the caller's own indexers, one per Midnight network, and where one is given the caller's own node, whose block at the height
 * read must be the indexer's. The URLs are treated as every node URL in this SDK: only the host is ever named, no redirect is followed.
 */
export function kernelMidnightReader(
  sources: Record<string, { indexer: string; node?: string }>, opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): KernelMidnightReader {
  return {
    async kernel(chainId, address) {
      const unread = (why: string): never => kernelFail(KERNEL_ERROR_CODES.epoch, `Midnight (chain ${chainId}) cannot be read: ${why}`);
      const s = sources[chainId.toString()] ?? unread('no indexer was given for it');
      const { url, host } = checkEvmRpcEndpoint(s.indexer);
      const ask = async (query: string, variables: Record<string, unknown>): Promise<Record<string, any>> => {
        let text: string;
        try {
          const r = await (opts.fetch ?? fetch)(url, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }), redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
          });
          if (!r.ok) return unread(`the indexer at ${host} answered HTTP ${r.status}`);
          text = await r.text();
        } catch (e) {
          if ((e as { code?: unknown }).code === KERNEL_ERROR_CODES.epoch) throw e;
          return unread(`the indexer at ${host} did not answer`);
        }
        let a: { data?: Record<string, any>; errors?: unknown[] } | null = null;
        if (text.length <= MAX_REPLY_CHARS) try { a = JSON.parse(text); } catch { /* said below */ }
        return a?.data && !a.errors?.length ? a.data : unread(`the indexer at ${host} gives no usable answer`);
      };
      const { block } = await ask('query { block { height hash timestamp } }', {});
      if (!Number.isSafeInteger(block?.height) || typeof block?.hash !== 'string') return unread('the indexer names no newest block');
      if (!Number.isSafeInteger(block.timestamp)) return unread('the indexer gives no time for its newest block');
      const age = Math.floor((Date.now() - block.timestamp) / 1000);
      if (age > KERNEL_MIDNIGHT_MAX_AGE_S) return unread(`its newest block is ${age} s old, more than ${KERNEL_MIDNIGHT_MAX_AGE_S}`);
      if (age < -60) return unread('its newest block is from the future');
      if (s.node) {
        const at = String(await evmRpcCall({ rpc: s.node, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) }, 'chain_getBlockHash', [block.height])).toLowerCase();
        if (at.replace(/^0x/, '') !== block.hash.toLowerCase().replace(/^0x/, '')) return unread(`the indexer and the node have different blocks ${block.height}`);
      }
      const { contract } = await ask('query($a: HexEncoded!, $h: Int!) { contract(address: $a, offset: { height: $h }) { state } }',
        { a: hash32(address, 'the kernel address').slice(2), h: block.height });
      if (contract === null) return null;
      if (typeof contract?.state !== 'string' || !/^([0-9a-fA-F]{2})+$/.test(contract.state)) return unread('the indexer gives no state');
      return decodeMidnightKernel(contract.state, chainId);
    },
  };
}
