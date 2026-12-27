/** Blocks, transactions, receipts and events of the target chain (ZKEV1 4, annex A.1 and A.5), and what a state root says of an account (A.6). */
import { ascii, big, hex, join, keccak, plus, unhex, word, words, ZERO, type Hex } from '../bytes.js';
import type { Call } from '../kernel/abi.js';
import type { AdditionOf, Inclusion } from '../format.js';
import { form, Malformed, need, Refusal } from '../refusal.js';
import { isV5, type Row } from '../release.js';
import type { BlockName, Session } from '../session.js';
import type { Head, Records } from '../statement/steps.js';
import { items, MissingNode, Nodes, rlp, rlpList, str, uint, type Rlp } from './trie.js';

/** Runs f, and gives bytes of a wrong form this name. */
export function named<T>(reason: string, where: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw e instanceof Malformed ? new Refusal(reason, `${where}: ${e.message}`) : e;
  }
}

export interface Header { hash: Hex; /** its bytes */ raw: Hex; parent: Hex; state: Hex; transactions: Hex; receipts: Hex; number: bigint; timestamp: bigint; /** on Adiri only */ epoch: bigint }
export const readHeader = (raw: Hex, where: string): Header => named('header_rlp', where, () => {
  const b = unhex(raw);
  const f = rlpList(b);
  form(f.length <= 32, 'too many fields'); // 15 are read below
  f.forEach((x) => str(x));
  const h = (i: number): Hex => hex(str(f[i], 32));
  return { hash: keccak(b), raw, parent: h(0), state: h(3), transactions: h(4), receipts: h(5), number: uint(f[8]), timestamp: uint(f[11]), epoch: big(str(f[14], 8).subarray(0, 4)) };
});

export interface Transaction extends Call { hash: Hex; /** null: the envelope carries none */ chainId: bigint | null }
/** How many fields a typed transaction has, and where `to` is. The input is two behind. */
const TYPED: Record<number, readonly [number, number]> = { 1: [11, 4], 2: [12, 5], 4: [13, 5] };
/** The first byte, or 0 for a list. A trie holds no empty value. */
const typeOf = (raw: Uint8Array): number => (raw[0]! >= 0xc0 ? 0 : raw[0]!);
function transaction(raw: Uint8Array): Transaction {
  const type = typeOf(raw);
  const hash = keccak(raw);
  if (type === 0) {
    const f = rlpList(raw);
    form(f.length === 9, 'a legacy transaction');
    const v = uint(f[6], 32);
    return { type, hash, to: hex(str(f[3])), input: str(f[5]), chainId: v >= 35n ? (v - 35n) / 2n : null };
  }
  const known = TYPED[type];
  if (known === undefined) return { type, hash, to: '0x', input: new Uint8Array(), chainId: null };
  const f = rlpList(raw.subarray(1));
  form(f.length === known[0], 'a typed transaction');
  return { type, hash, to: hex(str(f[known[1]])), input: str(f[known[1] + 2]), chainId: uint(f[0], 32) };
}

export interface Log { address: Hex; topics: Hex[]; data: Uint8Array }
function receipt(raw: Uint8Array): { type: number; good: boolean; logs: Log[] } {
  const type = typeOf(raw);
  const f = rlpList(type === 0 ? raw : raw.subarray(1));
  const logs = items(f[3]).map((x): Log => {
    const log = items(x);
    form(log.length === 3, 'a log');
    return { address: hex(str(log[0], 20)), topics: items(log[1]).map((t) => hex(str(t, 32))), data: str(log[2]) };
  });
  return { type, good: f[0] instanceof Uint8Array && hex(f[0]) === '0x01', logs };
}
/** The key of a place in a block: the RLP of a number below 2^32. */
function indexKey(i: number): Uint8Array {
  if (i === 0) return Uint8Array.of(0x80);
  const h = i.toString(16);
  const b = unhex('0x' + (h.length % 2 === 1 ? '0' : '') + h);
  return i < 128 ? b : Uint8Array.of(0x80 + b.length, ...b);
}

export interface Found { block: Header; transaction: Transaction; logs: Log[]; log: Log }
/** A transaction that succeeded, and one of its logs, under the roots of a header. */
export function included(inc: Inclusion, where: string): Found {
  const block = readHeader(inc.header, where);
  const nodes = new Nodes(inc.nodes, where);
  const found = named('receipt', where, () => {
    try {
      const key = indexKey(inc.index);
      const [t, r] = [nodes.get(block.transactions, key), nodes.get(block.receipts, key)];
      form(t !== null && r !== null, 'no transaction at this index');
      return { t: transaction(t), r: receipt(r) };
    } catch (e) {
      throw e instanceof MissingNode ? new Malformed(`no node ${e.message}`) : e;
    }
  });
  need(found.r.type === found.t.type, 'receipt', `${where}: type`);
  need(found.r.good, 'receipt', `${where}: the transaction failed`);
  need(nodes.allUsed, 'node_unused', where);
  const log = found.r.logs[inc.logIndex];
  need(log !== undefined, 'receipt', `${where}: no such log`);
  return { block, transaction: found.t, logs: found.r.logs, log };
}
/** 7.3: an envelope that carries a chain id carries this one. */
export const ofChain = (t: Transaction, chain: bigint, where: string): void => need(t.chainId === null || t.chainId === chain, 'transaction_chain', where);

const topic = (signature: string): Hex => keccak(ascii(signature));
export const EVENT = {
  proven: topic('IntentProven(bytes32,bytes32,bytes32,uint64,uint64,uint32,uint32)'),
  ledger: topic('IntentLedgerHeaders(bytes32,uint64,bytes32,uint64,bytes32)'),
  /** version 5: directly after every IntentProven, of which a hash can have several. Its last word says whether that one was the first */
  ledgerV5: topic('IntentLedgerHeader(bytes32,uint64,bytes32,bool)'),
  /** 6.1b: a section of a batch was taken, and a payment was recorded out of one */
  section: topic('BatchSectionAccepted(bytes32,bytes)'),
  inBatch: topic('IntentInBatch(bytes32,bytes32,bytes32,uint64)'),
  executed: topic('Executed(bytes32,bytes32,address)'),
  control: topic('ControlApplied(bytes32,bytes32,address,bytes32)'),
  created: topic('KernelCreated(string,string,bytes32,bytes32)'),
  added: topic('VerifierAdded(address,bytes32)'),
  removed: topic('VerifierRemoved(address)'),
};

/** 6.1b: what the anchor says of a payment that it recorded out of a batch: the section, and the header under which the payment was proven. */
export interface InBatch { section: Hex; header: Hex; seconds: bigint }
/**
 * An IntentProven of this row's anchor for this hash, and the event of the ledger headers that follows it: in version 4 only the first one has that. In version 5 every proof that
 * made or changed the record has it, and it says which one made it (`first`).
 */
export function firstProof(event: Inclusion, row: Row, txHash: Hex, chain: bigint, reason: string, S: Session): Found & { account: Hex; proven: Hex[]; ledger: Hex[]; first: boolean; batch: InBatch | null } {
  const what = isV5(row) ? 'the proof' : 'the first proof';
  const f = included(event, what);
  const { log } = f;
  const { anchor } = row;
  const [ledger, size] = isV5(row) ? [EVENT.ledgerV5, 96] : [EVENT.ledger, 128];
  need(log.address === anchor && log.topics.length === 3 && log.topics[0] === EVENT.proven && log.data.length === 160, reason, 'another event');
  need(log.topics[1] === txHash, reason, 'of another transaction hash');
  const next = f.logs[event.logIndex + 1];
  need(next !== undefined && next.address === anchor && next.topics.length === 2 && next.topics[0] === ledger && next.topics[1] === txHash && next.data.length === size, reason, isV5(row) ? 'without the event of its ledger header' : 'not the first proof');
  const said = words(next.data);
  const first = !isV5(row) || said[2] === word(1);
  need(first || said[2] === ZERO, reason, 'neither the first proof nor a later one');
  ofChain(f.transaction, chain, what);
  S.restsOn(what, f.block);
  const third = isV5(row) ? f.logs[event.logIndex + 2] : undefined;
  const isInBatch = third !== undefined && third.address === anchor && third.topics.length === 3 && third.topics[0] === EVENT.inBatch && third.topics[1] === txHash && third.data.length === 64;
  const batch = isInBatch ? { section: third.topics[2]!, header: hex(third.data.subarray(0, 32)), seconds: big(third.data.subarray(32)) } : null;
  return { ...f, batch, account: log.topics[2]!, proven: words(log.data), ledger: said, first };
}

/** h is D or a block before it, if its number is true. */
export const isBy = (h: BlockName, D: BlockName): boolean => h.number < D.number || h.hash === D.hash;
/** Whether an event stands before another one: in an earlier block, or earlier in the same one. */
export const isBefore = (a: { block: BlockName; at: Inclusion }, b: { block: BlockName; at: Inclusion }): boolean =>
  (a.block.hash === b.block.hash ? a.at.index < b.at.index || (a.at.index === b.at.index && a.at.logIndex < b.at.logIndex) : a.block.number < b.block.number);
/** h comes after D and not after W, if its number is true. */
export const isLater = (h: BlockName, D: BlockName, W: BlockName): boolean => (D.number < h.number && h.number < W.number) || (h.hash === W.hash && W.hash !== D.hash);

/** Accounts and slots under one state root. */
export class State {
  /** What each account value says, by the value itself: a file can make every address lead to one large value, and each slot asks for its account. */
  private readonly said = new WeakMap<Uint8Array, { storage: Hex; code: Hex }>();
  constructor(readonly root: Hex, readonly nodes: Nodes) {}
  /** null: there is no such account */
  account(address: Hex): { storage: Hex; code: Hex } | null {
    const v = this.nodes.get(this.root, unhex(keccak(unhex(address)))); // always walked, for the walk says which nodes are used
    if (v === null) return null;
    let a = this.said.get(v);
    if (a === undefined) {
      const f = rlpList(v);
      form(f.length === 4, 'an account');
      this.said.set(v, (a = { storage: hex(str(f[2], 32)), code: hex(str(f[3], 32)) }));
    }
    return a;
  }
  slot(address: Hex, key: Hex): Hex {
    const a = this.account(address);
    const v = a === null ? null : this.nodes.get(a.storage, unhex(keccak(unhex(key))));
    if (v === null) return ZERO;
    const x = str(rlp(v));
    form(x.length > 0 && x.length <= 32 && x[0] !== 0, 'the value of a slot');
    return word(hex(x));
  }
}

/** The light client's record of a header: the slot of a map at slot 3, and the two behind it (A.6). */
function storedHead(st: State, lightClient: Hex, height: bigint): Head | null {
  const base = keccak(unhex(join(word(height), word(3))));
  const hash = st.slot(lightClient, base);
  if (hash === ZERO) return null;
  const [next, rest] = [st.slot(lightClient, plus(base, 1n)), unhex(st.slot(lightClient, plus(base, 2n)))];
  return { hash, next, seconds: big(rest.subarray(24)), nanos: big(rest.subarray(20, 24)) };
}

/** A `records` file (9.4): the storage of a light client at some block, for one or more wrapped steps. */
export class RecordsFile implements Records {
  asked = false;
  private readonly state: State;
  constructor(add: AdditionOf<'records'>, S: Session) {
    const block = readHeader(add.block, 'records.block');
    S.restsOn('the block of a records file', block);
    this.state = new State(block.state, new Nodes(add.nodes, 'records'));
  }
  get used(): boolean {
    return this.state.nodes.allUsed;
  }
  at(row: Row, height: bigint): { code: Hex; head: Head | null } | null {
    const got = named('state_form', 'records', () => this.state.nodes.tryWalk(() => ({ code: this.state.account(row.lightClient)?.code ?? '0x', head: storedHead(this.state, row.lightClient, height) })));
    this.asked ||= got !== null;
    return got;
  }
}
