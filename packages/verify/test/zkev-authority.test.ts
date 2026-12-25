// Who approved (ZKEV1 9.6): the check against additions that the tests build themselves from recorded answers of Kermit, and against invented ones.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readAuthority, type Proven } from '../src/zk/authority/index.js';
import { Chain, indexEntry as readIndex, known, openAccount, Unshown } from '../src/zk/authority/account.js';
import { Pages } from '../src/zk/authority/page.js';
import { union } from '../src/zk/authority/wire.js';
import { decodeTransaction } from '../src/sigtypes/verify.js';
import { Refusal } from '../src/zk/refusal.js';
import { hashOf, idOf, indexOf, keyHash, page, pageState, Scene, type PageSpec } from './helpers/authority-scene.js';
import { accountBytes, accountOf, entryHash, headerOf, hx, indexEntry, KEY_TYPES, messageBytes, root, sha, signature, signatureBytes, stateOf, transactionBytes, transactionParts, un, uv, valueOf, type Entry, type Key, type World } from './helpers/authority-world.js';

const kermit = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/authority/kermit-20261224.json.gz', import.meta.url))).toString('utf8'));
const never = (() => { throw new Error('no proof is asked for'); }) as never;

/** The entries of a recorded chain. A write is only its hash. */
const recorded = (c: any[]): Entry[] => c.map((e) => {
  if (!e.message || e.message.transaction?.body.type === 'writeData') return { hash: un(e.entry) };
  return e.message.type === 'transaction' ? transactionParts(e.message.transaction) : { data: messageBytes(e.message) };
});
const world = (url: string): World => {
  const a = kermit.accounts[url];
  return { url, state: accountBytes(a.state), chains: Object.fromEntries(['main', 'main-index', 'signature', 'signature-index'].map((n) => [n, recorded(a.chains[n])])) };
};
const T = 'acc://zklc-kt-79009d.acme/';
const D = 'acc://zklc-kt-21de1a.acme/';
/** The four payments with more than one key of one page, and who approved each by A3-SIGNERS.md, which another program read from the same node. */
const PAYMENTS: [name: string, principal: string, hash: string, N: bigint, pages: string[], approvers: unknown[]][] = [
  ['delegated', T + 'dl-kernel', '23d829d21fa30a88c2ca807d0fcb7129e041fe240fa5f67d55b329feca65806c', 18911334n, [T + 'dlbook/1', T + 'book/1'],
    [[T + 'dlbook', T + 'dlbook/1', 2, 1, [[T + 'book', T + 'book/1', 1, 1, ['ed25519 a8786b89']]]]]],
  ['2 of 2', T + 'ms-kernel', 'bca5f69289885fbda3a0ad8bf5b118c77a6a432a8599612a69bf249e2b341f34', 18911314n, [T + 'msbook/1'],
    [[T + 'msbook', T + 'msbook/1', 3, 2, ['ed25519 2abd7425', 'ed25519 e5c1b84a']]]],
  ['two authorities, 2 of 3 and delegated', T + 'kernel', 'fddc2693bc2049603ad6395e301843930cad9c948d1da9f373d837ef902a3a5b', 20487615n, [T + 'book/2', T + 'book2/1', D + 'book/1'],
    [[T + 'book', T + 'book/2', 2, 2, ['ed25519 b7591d06', 'ed25519 2144cf40']], [T + 'book2', T + 'book2/1', 3, 1, [[D + 'book', D + 'book/1', 1, 1, ['ed25519 b7d26328']]]]]],
  ['6 of 6, six key types', D + 'kernel', 'f9db0e25552820e9d8d9ceda4e19076a4f5d24f0c3816babfa782806d2673053', 20483230n, [D + 'book/2'],
    [[D + 'book', D + 'book/2', 2, 6, ['legacyED25519 9536eb5b', 'rcd1 52174ef8', 'btc 15c7fec2', 'eth d3c92381', 'ecdsaSha256 639323cb', 'rsaSha256 3d3f9900']]]],
];
const short = (d: any): unknown[] => [d.page, d.version, d.threshold, d.signers.map((s: any) => (s.key ? `${s.type} ${s.key.slice(2, 10)}` : [s.delegate, ...short(s)]))];
const names = (a: any): unknown[] => a.authorities.map((x: any) => [x.authority, ...short(x)]);
/** every name that a case ended with */
const seen = new Set<string>();
function no(e: unknown): string {
  if (!(e instanceof Refusal || e instanceof Unshown)) throw e;
  const s = `${e instanceof Refusal ? 'refused' : 'unverifiable'} ${e.reason}`;
  seen.add(s);
  return s;
}
const HEIGHT = 20_600_000n;
const proven = (principal: string, hash: string, N: bigint, header: { hash: string }): Proven => ({
  row: { partition: 'DevNet.BVN1' } as Proven['row'], source: principal, txHash: '0x' + hash, transaction: transactionBytes(kermit.transactions[hash]), height: N + 1n,
  entry: BigInt(kermit.accounts[principal].chains.main.findIndex((e: any) => e.entry === hash)), heads: new Map([[HEIGHT, { hash: header.hash, next: '', seconds: 0n, nanos: 0n }]]),
});
const addition = (accounts: unknown[], appHash: Uint8Array): any => {
  const { aunts } = headerOf(appHash);
  return { accounts, core: '0x', format: 'zkev-add/1', header: { appHash: hx(appHash), aunts, height: String(HEIGHT), steps: [] }, kind: 'authority', roots: [] };
};

describe('payments that Kermit has', () => {
  it('the recorded entries are what the bytes of the builder hash to', () => {
    let n = 0;
    for (const a of Object.values<any>(kermit.accounts)) for (const c of Object.values<any>(a.chains)) recorded(c).forEach((x, i) => { if (!('hash' in x)) n++; expect(entryHash(x).toString('hex')).toBe(c[i].entry); });
    expect(n).toBeGreaterThan(200);
  });
  for (const [name, principal, hash, N, pages, want] of PAYMENTS) it(name, () => {
    const s = stateOf([principal, ...pages].map(world));
    const got = names(readAuthority([addition(s.accounts, s.root)], proven(principal, hash, N, headerOf(s.root)), never));
    expect(got).toEqual(want);
  });
  it('under the state root that the node gave, with its own paths', () => {
    for (const [, principal, hash, N, pages, want] of PAYMENTS.slice(0, 2)) {
      const l = [principal, ...pages].sort().map((u) => {
        const [e1, rest, ...path] = kermit.accounts[u].receipt;
        expect([e1.hash, un(rest.hash).length]).toEqual(['00'.repeat(32), 32]);
        return accountOf(world(u), path.map((x: any) => ({ hash: '0x' + x.hash, right: x.right === true })));
      });
      const root = un(kermit.accounts[principal].anchor);
      expect(names(readAuthority([addition(l, root)], proven(principal, hash, N, headerOf(root)), never))).toEqual(want);
    }
  });
});

// ---- an invented payment

const core = JSON.parse(readFileSync(new URL('./fixtures/zk/bases/executed-7c69d584.json', import.meta.url), 'utf8'));
const S = new Scene({ source: core.kernel.principalUrl, hash: core.leg.txHash, transaction: un(core.intent.transaction), N: 20_027_323n, entry: 5 });
const book = S.url('book');
const P = S.url('book/2');
const [ka, kb, kc] = ['a', 'b', 'c'].map((x) => S.key(x)) as [Key, Key, Key];
interface Made { accounts: World[]; roots?: any[]; change?: (a: any) => void; facts?: Partial<Proven> }
/** The same answer over the state tree of before KourouPatch2 and over the tagged one. */
function judge(m: Made): unknown {
  const [old, tagged] = [judgeIn(m, false), judgeIn(m, true)];
  expect(tagged).toEqual(old);
  return old;
}
function judgeIn(m: Made, tagged: boolean): unknown {
  const s = stateOf(m.accounts, tagged);
  const a = addition(s.accounts, s.root);
  const list = [a];
  m.change?.(a);
  const facts: Proven = {
    row: { partition: 'DevNet.BVN3' } as Proven['row'], source: S.p.source, txHash: S.p.hash, transaction: S.p.transaction, height: S.p.N + 1n, entry: 5n,
    heads: new Map([[HEIGHT, { hash: headerOf(s.root).hash, next: '', seconds: 0n, nanos: 0n }]]), ...m.facts,
  };
  try {
    return names(readAuthority(a.twice ? (delete a.twice, [...list, ...list]) : list, facts, never));
  } catch (e) {
    return no(e);
  }
}
/** Two of three keys of one page. */
function two(o: { signed?: Uint8Array[]; cause?: number; page?: Partial<PageSpec> & { threshold?: number }; vote?: any; votes?: (cause: Uint8Array) => Uint8Array[]; stretch?: Parameters<Scene['principal']>[1]; edit?: (w: World, spec: World) => void } = {}): Made {
  const signed = o.signed ?? [S.sign({ key: ka, signer: P, version: 2 }), S.sign({ key: kb, signer: P, version: 2 })];
  const cause = signed.at(o.cause ?? -1)!;
  const p = page(S.page(P, [ka, kb, kc], signed, { threshold: 2, ...o.page }));
  const principal = S.principal(o.votes?.(cause) ?? [S.vote(book, P, cause, o.vote)], o.stretch);
  o.edit?.(p, principal);
  return { accounts: [principal, p] };
}
const of = (...k: Key[]): string[] => k.map((x) => `${x.type === 'btcLegacy' ? 'btclegacy' : x.type} ${x.hash.toString('hex').slice(0, 8)}`);
const AB = [[book, P, 2, 2, of(ka, kb)]];

describe('an invented payment', () => {
  it('two of three keys', () => expect(judge(two())).toEqual(AB));
  for (const type of KEY_TYPES) it(`a key of type ${type}, alone and through a delegate`, () => {
    const k = S.key('k', type);
    const one = S.url('book/1');
    const direct = S.sign({ key: k, signer: one, version: 1 });
    expect(judge({ accounts: [S.principal([S.vote(book, one, direct)]), page(S.page(one, [k], [direct]))] })).toEqual([[book, one, 1, 1, of(k)]]);
    const [mid, top] = [S.url('mid/1'), S.url('top/1')];
    const deep = S.sign({ key: k, signer: one, version: 1, way: [mid, top] });
    const first = S.vote(book, one, deep, { delegator: [mid, top] });
    const second = S.vote(S.url('mid'), mid, first, { delegator: [top] });
    expect(judge({ accounts: [S.principal([S.vote(S.url('top'), top, second)]), page(S.page(one, [k], [direct, deep])), page(S.page(mid, [book], [first])), page(S.page(top, [S.url('mid')], [second]))] }))
      .toEqual([[S.url('top'), top, 2, 1, [[S.url('mid'), mid, 2, 1, [[book, one, 1, 1, of(k)]]]]]]);
  }, 60_000);
});

// ---- each name, once at least

const R = (name: string): string => `refused ${name}`;
const U = (name: string): string => `unverifiable ${name}`;
const by = (key: Key, more: any = {}): Uint8Array => S.sign({ key, signer: P, version: 2, ...more });
const account = (a: any, url: string): any => a.accounts.find((x: any) => Buffer.from(x.state.slice(2), 'hex').includes(Buffer.from(url)));
const chain = (a: any, url: string, name: string): any => account(a, url).chains.find((c: any) => c.name === name);
const extra = (): World => page(S.page(S.url('zebra/1'), [ka], [S.sign({ key: ka, signer: S.url('zebra/1'), version: 1 })]));
const with2 = (m: Made, more: World): Made => ({ ...m, accounts: [...m.accounts, more] });
const changed = (o: Parameters<typeof two>[0], change: (a: any) => void): Made => ({ ...two(o), change });
const threshold = { type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: 2 }] };
const create = (keys: Key[]): any => ({ type: 'createKeyPage', keys: keys.map((k) => ({ keyHash: keyHash(k) })) });
const begin = (...keys: Key[]): any => ({ block: 1, principal: book, body: create(keys) });
const state = (version: number, keys: Key[], more: any = {}): any => pageState(P, version, keys.map((k) => ({ publicKeyHash: keyHash(k) })), { acceptThreshold: 2, ...more });
const signedIn = (blocks: number[], l: Uint8Array[]): any => l.map((data, i) => ({ block: blocks[i], data }));
/** a page that was changed four times more */
const longer = (): any => ({ main: [begin(ka, kb, kc), ...[2, 3, 4, 5, 6].map((block) => ({ block, body: threshold }))], state: state(6, [ka, kb, kc]) });
/** updateKey from c to d, begun by c */
const kd = S.key('d');
const swap = (more: any = {}): any => {
  const start = signature({ key: kc, signer: P, version: 2, timestamp: 5 }, Buffer.alloc(32));
  const initiator = root([sha(kc.publicKey), sha(Buffer.from(P)), sha(uv(2)), sha(uv(5))]).toString('hex');
  return { block: 50, body: { type: 'updateKey', newKeyHash: keyHash(kd) }, initiator, signature: start, ...more };
};
const raisedPage = (): any => ({ main: [begin(ka, kb, kc), { block: 2, body: threshold }, swap()], state: state(3, [ka, kb, kd]) });
const at = (version: number, key: Key): Uint8Array => S.sign({ key, signer: P, version });
const swapped = (change: any, keys = [ka, kb, kd]): Made => two({ page: { main: [begin(ka, kb, kc), { block: 2, body: threshold }, change], state: state(2, keys) } });

const CASES: [name: string, want: unknown, made: () => Made][] = [
  ['two additions', R('authority_form'), () => changed({}, (a) => { a.twice = true; })],
  ['three aunts', R('authority_form'), () => changed({}, (a) => a.header.aunts.pop())],
  ['an account under a root that is not there', R('authority_form'), () => changed({}, (a) => { a.accounts[1].root = 1; })],
  ['a subtree of height 63', R('authority_form'), () => changed({}, (a) => { chain(a, S.p.source, 'main').nodes[0].height = 63; })],
  ['accounts out of order', R('authority_form'), () => changed({}, (a) => a.accounts.reverse())],
  ['one account twice', R('authority_form'), () => changed({}, (a) => a.accounts.push(a.accounts[1]))],
  ['a root of an account that is not there', R('authority_form'), () => changed({}, (a) => a.roots.push({ account: 2, chain: 'bpt', hash: a.header.appHash }))],
  ['another aunt', R('authority_header'), () => changed({}, (a) => { a.header.aunts[2] = a.header.aunts[1]; })],
  ['a header that no path reaches', R('authority_header'), () => changed({}, (a) => { a.header.height = '20600001'; })],
  ['a step from a header that no path reaches', R('step_chain_gap'), () => changed({}, (a) => { a.header.steps = [{ kind: 'direct', from: '5', to: '6' }]; })],
  ['a wrapped step', R('step_statement'), () => changed({}, (a) => { a.header.steps = [{ kind: 'wrapped', from: String(HEIGHT), to: '6' }]; })],
  ['another network', U('authority_state_unproven'), () => ({ ...two(), facts: { row: { partition: 'MainNet.BVN3' } as Proven['row'] } })],
  ['a path that turns the other way', R('authority_state'), () => changed({}, (a) => { a.accounts[1].path[0].right = !a.accounts[1].path[0].right; })],
  ['another hash on a path', R('authority_state'), () => changed({}, (a) => { a.accounts[1].path[0].hash = a.accounts[1].e1; })],
  ['a state that is cut', R('authority_state'), () => changed({}, (a) => { a.accounts[1].state = a.accounts[1].state.slice(0, -2); })],
  ['without the account of the payment', R('authority_state'), () => ({ accounts: two().accounts.slice(1) })],
  ['a chain more', U('authority_chains_unknown'), () => changed({}, (a) => a.accounts[1].chains.push({ name: 'zz', nodes: [] }))],
  ['a main chain without an entry', U('authority_chains_unknown'), () => changed({}, (a) => { chain(a, P, 'main').nodes = []; })],
  ['a subtree that does not fit its place', R('authority_chain'), () => changed({}, (a) => { chain(a, P, 'main').nodes[1] = { hash: a.accounts[1].e1, height: 1 }; })],
  ['an index that ends too early', R('authority_chain'), () => two({ edit: (w) => { w.chains['signature-index']!.pop(); } })],
  ['an index whose last entry is not opened', R('authority_chain'), () => two({ edit: (w) => { w.open = { 'signature-index': () => false }; } })],
  ['an index that falls', R('authority_chain'), () => two({ edit: (w) => { w.chains['signature-index']!.reverse(); } })],
  ['data of 64 bytes', R('authority_chain'), () => changed({}, (a) => { chain(a, P, 'signature').nodes[0] = { data: '0x' + '11'.repeat(64) }; })],
  ['data on a main chain', R('authority_chain'), () => changed({}, (a) => { chain(a, P, 'main').nodes[0] = { data: '0x01' }; })],
  ['a signature that nothing asks for', R('authority_chain'), () => changed({}, (a) => { chain(a, P, 'main').nodes[0].signature = hx(by(ka)); })],
  ['a write on a page', R('authority_chain'), () => two({ page: { main: [begin(ka, kb, kc), { block: 2, body: { type: 'writeData', entry: { type: 'doubleHash', data: ['00'] } } }] } })],
  ['a key signature on the chain of a data account', R('authority_chain'), () => two({ stretch: (l) => { l.splice(3, 0, { block: S.p.N, data: by(ka) }); } })],
  ['another block than the one of the votes', R('authority_block'), () => ({ ...two(), facts: { height: S.p.N } })],
  ['another place on the main chain', R('authority_transaction'), () => ({ ...two(), facts: { entry: 4n } })],
  ['another transaction', R('authority_transaction'), () => ({ ...two(), facts: { txHash: '0x' + '55'.repeat(32) } })],
  ['a page in the place of the account of the payment', R('authority_state'), () => two({ edit: (_, w) => { w.state = accountBytes(pageState(S.p.source, 1, [{ publicKeyHash: keyHash(ka) }])); } })],
  ['a payment of credits that did not begin it', R('authority_start'), () => two({ stretch: (l) => { l[2]!.data = messageBytes({ type: 'creditPayment', paid: 10, payer: S.url('book/1'), txID: S.id, cause: idOf('22'.repeat(32), S.url('book/1')) }); } })],
  ['the payment that began another one comes first', AB, () => two({ stretch: (l) => { l.splice(1, 0, { ...l[2]!, data: messageBytes({ type: 'creditPayment', payer: S.url('book/1'), initiator: true, txID: idOf('66'.repeat(32), S.p.source), cause: idOf('22'.repeat(32), S.url('book/1')) }) }, { block: S.p.N - 20n, hash: sha(Buffer.from('x')) }); } })],
  ['no payment that began it', R('authority_start'), () => two({ stretch: (l) => { l.splice(2, 1); } })],
  ['the payment that began it comes after the votes', R('authority_start'), () => two({ stretch: (l) => { l.push({ ...l.splice(2, 1)[0]!, block: S.p.N + 4n }); } })],
  ['a hash among the votes', U('authority_bytes_missing'), () => two({ stretch: (l) => { l.splice(3, 0, { block: S.p.N, hash: sha(Buffer.from('x')) }); } })],
  ['all authorities disabled, and one voted against', U('authority_none_accepted'), () => two({ vote: { vote: 'reject' } })],
  ['only a vote for another transaction', R('authority_missing'), () => two({ vote: { txID: idOf('66'.repeat(32), S.p.source) } })],
  ['one authority twice', R('authority_twice'), () => two({ votes: (c) => [S.vote(book, P, c), S.vote(book.toUpperCase().replace('ACC:', 'acc:'), P, c)] })],
  ['another kind of account in the place of the page', R('authority_page'), () => two({ edit: (w) => { w.state = accountBytes({ type: 'dataAccount', url: P }); } })],
  ['a vote that is for a delegator is none of an authority of the account', AB, () => two({ votes: (c) => [S.vote(book, P, c), S.vote(S.url('x'), S.url('x/1'), c, { delegator: [S.p.source] })] })],
  ['only votes for a delegator', R('authority_missing'), () => two({ votes: (c) => [S.vote(book, P, c, { delegator: [S.p.source] })] })],
  ['a page of another book', R('authority_page'), () => two({ votes: (c) => [S.vote(S.url('other'), P, c)] })],
  ['a page of another book whose name is as long', R('authority_page'), () => two({ votes: (c) => [S.vote(S.url('bank'), P, c)] })],
  ['the account of the payment as a page', R('authority_page'), () => { const m = two({ votes: (c) => [S.vote(S.p.source, S.p.source, c)] }); return { accounts: [m.accounts[0]!] }; }],
  ['a page that is not there', U('authority_bytes_missing'), () => ({ accounts: two().accounts.slice(0, 1) })],
  ['a main chain with a hash', U('authority_history_missing'), () => two({ edit: (w) => { w.open = { main: (i) => i > 0 }; w.chains.main![0] = { hash: entryHash(w.chains.main![0]!) }; } })],
  ['a main chain with a subtree', U('authority_history_missing'), () => two({ page: longer(), edit: (w) => { w.open = { main: (i) => i < 2 }; } })],
  ['a main chain whose index has a subtree', U('authority_history_missing'), () => two({ page: longer(), edit: (w) => { w.open = { 'main-index': (i) => i === 0 || i === 5 }; } })],
  ['the same page, all of it shown', [[book, P, 6, 2, of(ka, kb)]], () => two({ signed: [by(ka, { version: 6 }), by(kb, { version: 6 })], page: longer() })],
  ['a state with another threshold to reject', R('authority_history'), () => two({ page: { state: state(2, [ka, kb, kc], { rejectThreshold: 1 }) } })],
  ['a state with another threshold to respond', R('authority_history'), () => two({ page: { state: state(2, [ka, kb, kc], { responseThreshold: 1 }) } })],
  ['a beginning that is no creation', U('authority_history_missing'), () => two({ page: { main: [{ block: 1, body: threshold }], state: state(2, [ka, kb, kc]) } })],
  ['an operation that is not known here', U('authority_history_missing'), () => two({ page: { main: [begin(ka, kb, kc), { block: 2, body: threshold }, { block: 3, body: { type: 'updateAccountAuth', operations: [] } }], state: state(2, [ka, kb, kc]) } })],
  ['the creation of another page', R('authority_history'), () => two({ page: { main: [{ ...begin(ka, kb, kc), principal: S.url('other') }, { block: 2, body: threshold }], state: state(2, [ka, kb, kc]) } })],
  ['an operation on another page', R('authority_history'), () => two({ page: { main: [begin(ka, kb, kc), { block: 2, principal: S.url('book/3'), body: threshold }], state: state(2, [ka, kb, kc]) } })],
  ['a state with another threshold', R('authority_history'), () => two({ page: { state: state(2, [ka, kb, kc], { acceptThreshold: 1 }) } })],
  ['a state with another version', R('authority_history'), () => two({ page: { state: state(3, [ka, kb, kc]) } })],
  ['a state with another key', R('authority_history'), () => two({ page: { state: state(2, [ka, kb, kd]) } })],
  ['a state with a delegate more', R('authority_history'), () => two({ page: { state: pageState(P, 2, [ka, kb, kc].map((k, i) => ({ publicKeyHash: keyHash(k), ...(i === 0 && { delegate: S.url('x') }) })), { acceptThreshold: 2 }) } })],
  ['a new key, begun by the old one', AB, () => swapped(swap())],
  // from KourouPatch1 on an updateKey raises the version of the page; the page's state says whether this one did
  ['a new key that raised the version, and votes at the old one before it', AB, () => two({ page: { ...raisedPage(), signed: signedIn([40, 41], [by(ka), by(kb)]) } })],
  ['the same with votes after it', [[book, P, 3, 2, of(ka, kb)]], () => { const l = [at(3, ka), at(3, kb)]; return two({ signed: l, page: { ...raisedPage(), signed: signedIn([51, 60], l) } }); }],
  ['the new key and another one after it', [[book, P, 3, 2, of(kd, kb)]], () => { const l = [at(3, kd), at(3, kb)]; return two({ signed: l, page: { ...raisedPage(), signed: signedIn([50, 50], l) } }); }],
  ['a vote before a new key that raised the version does not count after it', U('authority_threshold'), () => { const l = [by(ka), at(3, kb)]; return two({ signed: l, page: { ...raisedPage(), signed: signedIn([40, 60], l) } }); }],
  ['a vote at the old version after it', R('authority_version'), () => { const l = [by(ka), by(kb)]; return two({ signed: l, page: { ...raisedPage(), signed: signedIn([51, 60], l) } }); }],
  ['a page two versions above its history', R('authority_history'), () => two({ page: { ...raisedPage(), state: state(4, [ka, kb, kd]) } })],
  ['a new key without the signature that began it', U('authority_history_missing'), () => swapped(swap({ signature: undefined }))],
  ['a new key with another signature', R('authority_history'), () => swapped(swap({ initiator: '77'.repeat(32) }))],
  ['a cause that is not on the page', U('authority_cause_elsewhere'), () => two({ votes: () => [S.vote(book, P, Buffer.from('elsewhere'))] })],
  ['a cause that may be in a part that is not opened', U('authority_bytes_missing'), () => two({ votes: () => [S.vote(book, P, Buffer.from('elsewhere'))], edit: (w) => { w.open = { signature: () => false }; } })],
  ['a cause of which only the hash is there', U('authority_bytes_missing'), () => two({ edit: (w) => { const l = w.chains.signature!; l[1] = { hash: entryHash(l[1]!) }; } })],
  ['a cause for another transaction', R('authority_cause'), () => two({ signed: [by(ka), signatureBytes(signature({ key: kb, signer: P, version: 2 }, Buffer.alloc(32, 9)))] })],
  ['a cause of another signer', R('authority_cause'), () => two({ signed: [by(ka), by(kb, { signer: S.url('book/3') })] })],
  ['a cause that only suggests', R('authority_cause'), () => two({ signed: [by(ka), by(kb), by(kc, { vote: 'suggest' })] })],
  ['a cause by way of another page', R('authority_cause'), () => two({ signed: [by(ka), by(kb, { way: [S.url('other/1')] })] })],
  ['a signature that is spoiled', R('authority_cause'), () => two({ signed: [by(ka), signatureBytes({ ...signature({ key: kb, signer: P, version: 2 }, un(S.p.hash)), signature: '00'.repeat(64) })] })],
  ['a vote that the signature leaves out', U('authority_vote_unsigned'), () => two({ signed: [by(ka), by(kb, { merkle: true })] })],
  ['a version that the page did not have', R('authority_version'), () => two({ signed: [by(ka), by(kb, { version: 3 })] })],
  ['a key that is not on the page', R('authority_key'), () => two({ signed: [by(ka), by(kd)] })],
  ['a delegate that is not on the page', R('authority_key'), () => { const v = S.vote(S.url('other'), S.url('other/1'), by(ka), { delegator: [P] }); return two({ signed: [by(ka), v] }); }],
  ['one of the two that are needed', U('authority_threshold'), () => two({ signed: [by(kb)] })],
  ['one key twice', U('authority_threshold'), () => two({ signed: [by(kb), by(kb, { timestamp: 9 })] })],
  ['decided before the cause', U('authority_threshold'), () => two({ signed: [by(ka), by(kb), by(kc)] })],
  ['two against', U('authority_threshold'), () => two({ signed: [by(ka, { vote: 'reject' }), by(kb, { vote: 'reject' })] })],
  ['nobody can decide any more', U('authority_threshold'), () => two({ signed: [by(ka, { vote: 'abstain' }), by(kb, { vote: 'abstain' })] })],
  ['the votes of an older version do not count', U('authority_threshold'), () => two({
    signed: [by(ka, { version: 1 }), by(kb)], page: { signed: signedIn([1, 100], [by(ka, { version: 1 }), by(kb)]) } })],
  ['a key that was replaced between the votes', U('authority_key_replaced'), () => { const l = [by(kc), by(kd)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([40, 60], l) } }); }],
  ['the older key again after its replacement', R('authority_key'), () => { const l = [by(ka), by(kc)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([40, 60], l) } }); }],
  // the executor empties the set of votes with each decision
  ['the keys signed before the payment began, and again after', AB, () => two({ signed: [by(ka, { timestamp: 1 }), by(kc), by(ka), by(kb)] })],
  ['a set that expired, and is not opened', [[book, P, 2, 2, of(kb, kc)]], () => two({ signed: [by(ka), by(kb), by(kc)], edit: (w) => { w.open = { signature: (i) => i > 0 }; } })],
  ['a set that expired, and is opened', U('authority_threshold'), () => two({ signed: [by(ka), by(kb), by(kc)] })],
  ['one against, and one who changed his mind', AB, () => two({ signed: [by(ka, { vote: 'reject' }), by(ka), by(kb)] })],
  // it counts by the number of the entry
  ['the key and the delegate of one entry are one voter', U('authority_threshold'), () => both([by(ka), DV], 1)],
  ['the last vote of one entry counts', [[book, P, 2, 2, [[S.url('other'), S.url('other/1'), 1, 1, of(kc)], ...of(kb)]]], () => both([by(ka), DV, by(kb)], 2)],
  ['a key and a delegate of two entries are two', [[book, P, 2, 2, [...of(kb), [S.url('other'), S.url('other/1'), 1, 1, of(kc)]]]], () => both([by(kb), DV], 1)],
  ['a delegate that only suggests after its vote keeps its vote', [[book, P, 2, 2, [[S.url('other'), S.url('other/1'), 1, 1, of(kc)], ...of(kb)]]], () => both([DV, dv({ vote: 'suggest' }), by(kb)], 2)],
  ['a delegate votes for another transaction, by another way, and only suggests: none of it counts', U('authority_threshold'), () => both([
    dv({ txID: idOf('66'.repeat(32), S.p.source) }), dv({ delegator: [P, S.url('x/1')] }), dv({ delegator: [S.url('x/1')] }), dv({ vote: 'suggest' }), by(kb)], 4)],
  ['a delegate as the cause, by another way', R('authority_cause'), () => both([by(kb), dv({ delegator: [S.url('x/1')] })], 1)],
  ['one against does not end a page that needs two', [[book, P, 2, 2, of(kb, kc)]], () => two({ signed: [by(kb), by(ka, { vote: 'reject' }), by(kc)] })],
  ['a page without a threshold, and its only key is against', U('authority_threshold'), () => ofBook({}, { vote: 'reject' })],
  ['a page that waits for two answers counts both, though one is enough to accept', [[book, P, 2, 1, of(ka, kb)]], () => two({ page: { main: [begin(ka, kb, kc), { block: 2, body: { type: 'updateKeyPage', operation: [{ type: 'setResponseThreshold', threshold: 2 }] } }], state: state(2, [ka, kb, kc], { acceptThreshold: 1, responseThreshold: 2 }) } })],
  ['a count that can no longer come out ends, and its votes are gone', U('authority_threshold'), () => two({ signed: [by(ka), by(kb, { vote: 'reject' }), by(kc, { vote: 'abstain' }), by(kb)] })],
  ['a new key in the block of the first of two votes', U('authority_key_replaced'), () => { const l = [by(ka), by(kb)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([50, 60], l) } }); }],
  ['the new key and another one, both in the block of its change', U('authority_key_replaced'), () => { const l = [by(kd), by(kb)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([50, 50], l) } }); }],
  ['votes of an earlier version do not count, and those after it do', [[book, P, 3, 2, of(ka, kb)]], () => { const l = [by(ka), by(ka, { version: 3 }), by(kb, { version: 3 })]; return two({ signed: l, page: { main: [begin(ka, kb, kc), { block: 2, body: threshold }, { block: 50, body: threshold }], state: state(3, [ka, kb, kc]), signed: signedIn([40, 60, 61], l) } }); }],
  ['a new key in the block of the second', U('authority_key_replaced'), () => { const l = [by(ka), by(kb)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([40, 50], l) } }); }],
  ['a new key before both votes', AB, () => { const l = [by(ka), by(kb)]; return two({ signed: l, page: { ...swapPage(), signed: signedIn([51, 60], l) } }); }],
  // what the operations do
  ['a page that createKeyBook made has no threshold', [[book, S.url('book/1'), 1, 1, of(ka)]], () => ofBook({})],
  ['and one with the threshold 1 is another', R('authority_history'), () => ofBook({ acceptThreshold: 1 })],
  ['an entry gets the delegate that another entry has', AB, () => two({ page: { main: [begin(ka, kb, kc), { block: 2, body: { type: 'updateKeyPage', operation: [
    { type: 'setThreshold', threshold: 2 }, { type: 'update', oldEntry: { keyHash: keyHash(ka) }, newEntry: { keyHash: keyHash(ka), delegate: S.url('x') } },
    { type: 'update', oldEntry: { keyHash: keyHash(kb) }, newEntry: { keyHash: keyHash(kb), delegate: S.url('x') } }] } }],
    state: pageState(P, 2, [ka, kb, kc].map((k) => ({ publicKeyHash: keyHash(k), ...(k !== kc && { delegate: S.url('x') }) })), { acceptThreshold: 2 }) } })],
  ['createKeyPage drops a delegate', AB, () => two({ page: { main: [{ block: 1, principal: book, body: { type: 'createKeyPage', keys: [ka, kb, kc].map((k) => ({ keyHash: keyHash(k), delegate: S.url('x') })) } }, { block: 2, body: threshold }] } })],
  ['one key in two entries', U('authority_key_twice'), () => two({ page: { main: [begin(ka, kb, kb), { block: 2, body: threshold }], state: state(2, [ka, kb, kb]) } })],
  ['a page of 29 characters, whose header has 64 bytes', [[S.url('ten'), S.url('ten/1'), 1, 1, of(ka)]], () => { const u = S.url('ten/1'); const d = S.sign({ key: ka, signer: u, version: 1 }); return { accounts: [S.principal([S.vote(S.url('ten'), u, d)]), page(S.page(u, [ka], [d]))] }; }],
  ['an account that nothing uses', R('authority_not_needed'), () => with2(two(), extra())],
];
/** an entry with the key a and the delegate `other`, and one with b */
const dv = (more: any): Uint8Array => S.vote(S.url('other'), S.url('other/1'), S.sign({ key: kc, signer: S.url('other/1'), version: 1, way: [P] }), { delegator: [P], ...more });
const DV = dv({});
const both = (l: Uint8Array[], last: number): Made => {
  const spec = S.page(P, [ka, kb], l);
  const p = page({ ...spec, main: [begin(ka, kb), { block: 2, body: { type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: 2 }, { type: 'update', oldEntry: { keyHash: keyHash(ka) }, newEntry: { keyHash: keyHash(ka), delegate: S.url('other') } }] } }],
    state: pageState(P, 2, [{ publicKeyHash: keyHash(ka), delegate: S.url('other') }, { publicKeyHash: keyHash(kb) }], { acceptThreshold: 2 }) });
  const other = page(S.page(S.url('other/1'), [kc], [S.sign({ key: kc, signer: S.url('other/1'), version: 1, way: [P] })]));
  return { accounts: [S.principal([S.vote(book, P, l[last]!)]), p, other] };
};
const ofBook = (more: any, how: any = {}): Made => {
  const u = S.url('book/1');
  const d = S.sign({ key: ka, signer: u, version: 1, ...how });
  const w = page({ ...S.page(u, [ka], [d]), main: [{ block: 1, principal: S.root, body: { type: 'createKeyBook', url: book, publicKeyHash: keyHash(ka) } }], state: pageState(u, 1, [{ publicKeyHash: keyHash(ka) }], { acceptThreshold: 0, ...more }) });
  return { accounts: [S.principal([S.vote(book, u, d)]), w] };
};
const swapPage = (): any => ({ main: [begin(ka, kb, kc), { block: 2, body: threshold }, swap()], state: state(2, [ka, kb, kd]) });

describe('each refusal', () => {
  for (const [name, want, made] of CASES) it(`${name}: ${typeof want === 'string' ? want : 'approved'}`, () => expect(judge(made())).toEqual(want));
  it('a delegate that voted in the block in which the page changed', () => {
    const one = S.url('book/1');
    const books = S.url('books/1');
    const deep = S.sign({ key: ka, signer: one, version: 1, way: [books] });
    const v = S.vote(book, one, deep, { delegator: [books] });
    const add = { type: 'updateKeyPage', operation: [{ type: 'add', entry: { keyHash: keyHash(kb) } }] };
    const give = { type: 'updateKeyPage', operation: [{ type: 'update', oldEntry: { keyHash: keyHash(kc) }, newEntry: { delegate: book } }] };
    const both = (block: number): Made => ({ accounts: [
      S.principal([S.vote(S.url('books'), books, v)]), page(S.page(one, [ka], [deep])),
      page(S.page(books, [book], [v], {
        main: [{ block: 1, principal: S.url('books'), body: { type: 'createKeyPage', keys: [{ keyHash: keyHash(kc) }] } }, { block: 2, body: give }, { block, body: add }],
        state: pageState(books, 3, [{ delegate: book }, { publicKeyHash: keyHash(kb) }]),
      })),
    ] });
    expect(judge(both(100))).toBe(U('authority_order'));
    expect((judge(both(101)) as any)[0].slice(1, 3)).toEqual([books, 2]);
    expect((judge(both(99)) as any)[0].slice(1, 3)).toEqual([books, 3]);
  });
  it.each([[20, null], [21, R('authority_page')]])('a way of %i delegates', (n, want) => {
    const at = Array.from({ length: n + 1 }, (_, i) => S.url(`d${i}/1`));   // d0 votes for the payment, the last one has the key
    let c = S.sign({ key: ka, signer: at[n]!, version: 1, way: at.slice(0, n).reverse() });
    const accounts = [page(S.page(at[n]!, [ka], [c]))];
    for (let i = n - 1; i >= 0; i--) {
      c = S.vote(S.url(`d${i + 1}`), at[i + 1]!, c, { delegator: at.slice(0, i + 1).reverse() });
      accounts.push(page(S.page(at[i]!, [S.url(`d${i + 1}`)], [c])));
    }
    const r = judge({ accounts: [S.principal([S.vote(S.url('d0'), at[0]!, c)]), ...accounts] });
    if (want === null) expect(JSON.stringify(r)).toContain(JSON.stringify(of(ka))); else expect(r).toEqual(want);
  });
  it('a signature by another way than the one that is followed is not of that way', () => {
    const [one, mid, x] = [S.url('book/1'), S.url('mid/1'), S.url('x/1')];
    const run = (way: string[]): unknown => {
      const deep = S.sign({ key: ka, signer: one, version: 1, way });
      const v = S.vote(book, one, deep, { delegator: [mid] });
      return judge({ accounts: [S.principal([S.vote(S.url('mid'), mid, v)]), page(S.page(one, [ka], [deep])), page(S.page(mid, [book], [v]))] });
    };
    expect(run([mid])).toEqual([[S.url('mid'), mid, 2, 1, [[book, one, 1, 1, of(ka)]]]]);
    expect([run([x]), run([]), run([mid, x])]).toEqual([R('authority_cause'), R('authority_cause'), R('authority_cause')]);
  });
  it('a lite identity, which no payment of an ADI can have', () => {
    const lite = 'acc://' + keyHash(ka).slice(0, 40) + sha(Buffer.from(keyHash(ka).slice(0, 40))).subarray(28).toString('hex');
    const s = S.sign({ key: ka, signer: lite, version: 1 });
    expect(judge({ accounts: [S.principal([S.vote(lite, lite, s)])] })).toBe(R('authority_page'));
    const w = page({ url: lite, state: { type: 'liteIdentity', url: lite }, main: [], signed: [{ block: 100, data: s }] });
    expect(judge(with2(two(), w))).toBe(R('authority_state'));
  });
  it('a delegate with two entries votes for the first one', () => {
    const [low, high] = [ka, kb].sort((a, b) => Buffer.compare(a.hash, b.hash)) as [Key, Key];
    const run = (k: Key): unknown => {
      const l = [by(k), DV];
      const update = (x: Key): object => ({ type: 'update', oldEntry: { keyHash: keyHash(x) }, newEntry: { keyHash: keyHash(x), delegate: S.url('other') } });
      const p = page({ ...S.page(P, [ka, kb], l), main: [begin(ka, kb), { block: 2, body: { type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: 2 }, update(ka), update(kb)] } }],
        state: pageState(P, 2, [ka, kb].map((x) => ({ publicKeyHash: keyHash(x), delegate: S.url('other') })), { acceptThreshold: 2 }) });
      return judge({ accounts: [S.principal([S.vote(book, P, DV)]), p, page(S.page(S.url('other/1'), [kc], [S.sign({ key: kc, signer: S.url('other/1'), version: 1, way: [P] })]))] });
    };
    expect(run(low)).toBe(U('authority_threshold'));
    expect(run(high)).toEqual([[book, P, 2, 2, [...of(high), [S.url('other'), S.url('other/1'), 1, 1, of(kc)]]]]);
  });
  it('directions that no key has', () => {
    const w = page(S.page(P, [ka], []));
    const run = (n: number) => (): unknown => {
      const path = Array.from({ length: n }, () => ({ hash: hx(sha(Buffer.from('x'))), right: true }));
      return openAccount({ ...stateOf([w]).accounts[0], path }, hx(path.reduce((v) => sha(v, sha(Buffer.from('x'))), valueOf(w))), null);
    };
    expect(run(3)).not.toThrow();
    expect(run(256)).toThrow('authority_state');
  });
  it('a signature that cannot be judged', () => {
    const u = S.url('book/1');
    const d = S.sign({ key: S.key('k', 'typedData'), signer: u, version: 1 });
    const { accounts } = stateOf([page(S.page(u, [S.key('k', 'typedData')], [d]))]);
    const a = openAccount({ ...accounts[0], path: [] }, hx(valueOf(page(S.page(u, [S.key('k', 'typedData')], [d])))), null);
    const about = { hash: S.p.hash, id: S.id.toLowerCase(), transaction: decodeTransaction(S.p.transaction) };
    const run = (network: string) => (): unknown => new Pages(new Map([[u, a]]), { ...about, network }).judge(book, u, idOf(hashOf(d), u), []);
    expect(run('DevNet')).not.toThrow();
    try { run('')(); } catch (e) { no(e); }
    expect(run('')).toThrow('authority_vote_unjudged');
  });
});

// ---- accounts under an older root, and under one of another partition

const ledger = (name: string, bpt: Uint8Array[], o: { index?: number; blocks?: number[]; time?: Uint8Array } = {}): World => ({
  url: `acc://${name}.acme/ledger`, state: accountBytes({ type: 'systemLedger', url: `acc://${name}.acme/ledger`, index: o.index ?? 900, timestamp: '2026-12-24T00:00:00.000Z' }),
  chains: {
    bpt: bpt.map((hash) => ({ hash })), 'bpt-index': indexOf(o.blocks ?? bpt.map((_, i) => 10 + i)), main: [{ hash: sha(Buffer.from('l')) }], root: [{ hash: sha(Buffer.from('r')) }],
    'root-index': [{ hash: indexEntry(0, 900, 0, o.time ?? Buffer.from([4, 3])) }],
  },
});
const anchors = (name: string, from: string[], x: string, roots: Uint8Array[]): World => {
  const one = (k: string): Record<string, Entry[]> => {
    const l = k === x ? roots.map((hash) => ({ hash })) : [{ hash: sha(Buffer.from(k)) }];
    return { [`anchor(${k})-bpt`]: l, [`anchor(${k})-bpt-index`]: indexOf(l.map((_, i) => 5 + i)), [`anchor(${k})-root`]: [{ hash: sha(Buffer.from(k)) }], [`anchor(${k})-root-index`]: indexOf([5]) };
  };
  const single = (n: string): Record<string, Entry[]> => ({ [n]: [{ hash: sha(Buffer.from(n)) }], [`${n}-index`]: indexOf([5]) });
  return {
    url: `acc://${name}.acme/anchors`, state: accountBytes({ type: 'anchorLedger', url: `acc://${name}.acme/anchors`, sequence: from.map((k) => ({ url: `acc://${k === 'directory' ? 'dn' : `bvn-${k.toUpperCase()}`}.acme` })) }),
    chains: { ...Object.assign({}, ...from.map(one)), ...single('anchor-sequence'), ...single('main'), 'major-block': [{ hash: sha(Buffer.from('mb')) }], ...single('signature') },
  };
};
/** lists[k]: the accounts under root k, made when the roots above it are known. A later root is in an account of an earlier one. */
function layered(top: (old: Buffer) => { accounts: World[]; via: string; chain: string }, old: World[], change: (a: any) => void = () => undefined): unknown {
  const below = stateOf(old.map((w) => ({ ...w, root: 1 })));
  const t = top(below.root);
  const s = stateOf(t.accounts);
  const at = s.accounts.findIndex((a) => Buffer.from(a.state.slice(2), 'hex').includes(Buffer.from(t.via)));
  const a = { ...addition([...s.accounts, ...below.accounts], s.root), roots: [{ account: at, chain: t.chain, hash: hx(below.root) }] };
  change(a);
  return judged(a, s.root);
}
function judged(a: any, appHash: Uint8Array): unknown {
  try {
    return names(readAuthority([a], { row: { partition: 'DevNet.BVN3' } as Proven['row'], source: S.p.source, txHash: S.p.hash, transaction: S.p.transaction, height: S.p.N + 1n, entry: 5n,
      heads: new Map([[HEIGHT, { hash: headerOf(appHash).hash, next: '', seconds: 0n, nanos: 0n }]]) }, never));
  } catch (e) {
    return no(e);
  }
}
describe('other roots', () => {
  const [mine, its] = two().accounts as [World, World];
  const L = (o = {}, name = 'bvn-BVN3') => (old: Buffer) => ({ accounts: [mine, ledger(name, [sha(Buffer.from('0')), old, sha(Buffer.from('2'))], o)], via: '/ledger', chain: 'bpt' });
  const A = (from = ['directory'], x = 'directory', name = 'bvn-BVN3', chain = `anchor(${x})-bpt`) => (old: Buffer) => ({ accounts: [mine, anchors(name, from, x, [sha(Buffer.from('0')), old])], via: '/anchors', chain });
  const cases: [string, unknown, () => unknown][] = [
    ['an older root of the same partition', AB, () => layered(L(), [its])],
    ['a root of the directory', AB, () => layered(A(), [its])],
    ['the ledger of another partition', R('authority_root'), () => layered(L({}, 'bvn-BVN1'), [its])],
    ['the anchors of another partition', R('authority_root'), () => layered(A(['directory'], 'directory', 'bvn-BVN1'), [its])],
    ['a ledger that is older than its chain', R('authority_root'), () => layered(L({ index: 11 }), [its])],
    ['a ledger of the block of its last root', AB, () => layered(L({ index: 12 }), [its])],
    ['the same root in another chain of the ledger', R('authority_root'), () => layered((old) => { const t = L()(old); t.accounts[1]!.chains.root = [{ hash: old }]; return t; }, [its], (a) => { a.roots[0].chain = 'root'; })],
    ['a root index without a time', R('authority_chain'), () => layered(L({ time: Buffer.alloc(0) }), [its])],
    ['a root index with one field more', R('authority_chain'), () => layered(L({ time: Buffer.from([4, 3, 5, 2]) }), [its])],
    ['another chain of the ledger', R('authority_root'), () => layered(L(), [its], (a) => { a.roots[0].chain = 'root'; })],
    ['a chain of roots of another kind', R('authority_root'), () => layered(A(), [its], (a) => { a.roots[0].chain = 'anchor(directory)-root'; })],
    ['a chain that is not there', R('authority_root'), () => layered(A(), [its], (a) => { a.roots[0].chain = 'anchor(bvn1)-bpt'; })],
    ['an entry that is not opened', R('authority_root'), () => layered((old) => { const t = L()(old); t.accounts[1]!.open = { bpt: (i) => i === 2 }; return t; }, [its])],
    ['a chain of a data account', R('authority_root'), () => layered((old) => { const t = L()(old); return { ...t, accounts: [{ ...mine, chains: { ...mine.chains, main: mine.chains.main!.map((e, i) => (i === 5 ? e : i === 0 ? { hash: old } : e)) } , open: { main: (i: number) => i === 5 || i === 0 } }], via: S.p.source, chain: 'main' }; }, [its])],
    ['anchors of a block partition from another one', U('authority_chains_unknown'), () => layered(A(['bvn1'], 'bvn1'), [its])],
    ['a root that is there twice, and used once', R('authority_not_needed'), () => layered(L(), [its], (a) => { a.roots.push(a.roots[0]); })],
    ['a root that nothing uses', R('authority_not_needed'), () => layered((old) => { const t = L()(old); t.accounts.push(its); return t; }, [])],
    ['the page of the payment under two roots', R('authority_form'), () => layered((old) => { const t = L()(old); t.accounts.push(its); return t; }, [its])],
  ];
  it('a page of a third partition, by way of the directory', () => {
    // root 0 of BVN3 -> its anchors -> the directory -> its anchors -> BVN1, where the page lives
    const parts = ['bvn1', 'bvn2', 'bvn3', 'directory'];
    const go = (chain = 'anchor(bvn1)-bpt', x = 'bvn1'): unknown => {
      const far = stateOf([{ ...its, root: 2 }]);
      const dn = anchors('dn', parts, x, [far.root]);
      if (chain === 'main') dn.chains.main = [{ hash: far.root }];
      const mid = stateOf([{ ...dn, root: 1 }]);
      const top = stateOf([mine, anchors('bvn-BVN3', ['directory'], 'directory', [mid.root])]);
      const at = top.accounts.findIndex((a) => Buffer.from(a.state.slice(2), 'hex').includes('/anchors'));
      const roots = [{ account: at, chain: 'anchor(directory)-bpt', hash: hx(mid.root) }, { account: 2, chain, hash: hx(far.root) }];
      return judged({ ...addition([...top.accounts, ...mid.accounts, ...far.accounts], top.root), roots }, top.root);
    };
    expect(go()).toEqual(AB);
    expect(go('main')).toBe(R('authority_root'));
  });
  for (const [name, want, f] of cases) it(name, () => expect(f()).toEqual(want));
});

describe('a chain by itself', () => {
  const h = (x: string): `0x${string}` => hx(sha(Buffer.from(x)));
  const join = (l: string, r: string): `0x${string}` => hx(sha(Buffer.concat([l, r].map((x) => Buffer.from(x.slice(2), 'hex')))));
  const make = (name: string, nodes: any[], users = true) => () => new Chain(name, nodes, 'acc://a.acme/1', users);
  const no = (f: () => unknown): unknown => { try { f(); return 'taken'; } catch (e) { return (e as { reason?: string }).reason; } };

  const at = (source: number, block: number) => ({ hash: hx(Buffer.concat([Buffer.from([...(source ? [1, source] : []), 3, block, 32]), Buffer.alloc(32)]).subarray(0, 32)) });

  it('has a subtree only where one can begin, or the same root would give other numbers', () => {
    const ab = { hash: join(h('a'), h('b')), height: 1 };
    const right = make('scratch', [ab, { hash: h('c') }])();
    expect([right.count, right.anchor, [...right.entries.keys()]]).toEqual([3n, join(ab.hash, h('c')), [2n]]);
    expect(no(make('scratch', [{ hash: h('c') }, ab]))).toBe('authority_chain');
  });
  it('has an index that rises, in the entries and in the blocks', () => {
    expect(no(make('main-index', [at(1, 5), at(2, 6)]))).toBe('taken');
    for (const [s, b] of [[1, 6], [0, 6], [2, 5], [2, 4]] as const) expect(no(make('main-index', [at(1, 5), at(s, b)])), `${s} ${b}`).toBe('authority_chain');
  });
  it('is closed by its index from the first entry to the last, and has no block where the index has a gap', () => {
    const leaf = (x: string) => ({ hash: h(x) });
    const five = make('main', ['a', 'b', 'c', 'd', 'e'].map(leaf))();
    const [one, two, three, last5] = [at(0, 5), at(1, 6), at(2, 7), at(4, 9)];
    const under = { hash: join(one.hash, two.hash), height: 1 };
    const close = (nodes: any[]) => no(() => five.close(make('main-index', nodes)()));
    expect(close([one, two, three, last5])).toBe('taken');
    expect(close([under, three, last5])).toBe('authority_chain');                              // its first entry is not there by itself
    expect(close([one, two, { hash: join(three.hash, last5.hash), height: 1 }])).toBe('authority_chain'); // nor its last
    expect(close([at(0, 5), at(4, 6), under])).toBe('authority_chain');                         // more of the index follows
    expect(close([one, two, three])).toBe('authority_chain');                                  // it ends before the chain does
    expect(close([one, two, three, at(5, 9)])).toBe('authority_chain');                        // or after it
    // entries 2 and 3 of the index are not shown: the next one that is there says nothing of what they cover
    const gap = make('main-index', [one, two, { hash: join(three.hash, at(3, 8).hash), height: 1 }, last5])();
    expect([gap.blockOf(0n), gap.blockOf(1n)]).toEqual([5n, 6n]);
    expect(no(() => gap.blockOf(2n))).toBe('authority_bytes_missing');
    expect(no(() => gap.blockOf(4n))).toBe('authority_bytes_missing');
  });
  it('has no signature of 64 bytes, which could be two hashes', () => {
    const of64 = (n: number): Uint8Array => messageBytes({ type: 'creditPayment', payer: `acc://${'a'.repeat(n)}` });
    const n = 64 - of64(20).length + 20;
    expect([of64(n).length, of64(n + 1).length]).toEqual([64, 65]);
    expect([no(make('signature', [{ data: hx(of64(n)) }])), no(make('signature', [{ data: hx(of64(n + 1)) }]))]).toEqual(['authority_chain', 'taken']);
  });
  it('is opened only where its content is read', () => {
    const data = { data: hx(by(ka)) };
    expect(no(make('signature', [data]))).toBe('taken');
    expect([no(make('scratch', [data])), no(make('main', [data])), no(make('signature', [data], false))]).toEqual(['authority_chain', 'authority_chain', 'authority_chain']);
  });
});

describe('the chains of the system accounts of Kermit', () => {
  // the list of names is no hash; these are the four real pairs, and each gives the value that the node's own receipt goes through
  const anchorOf = (slots: (string | null)[] | undefined): Buffer => (slots ?? []).reduce<Buffer | null>((a, x) => (x === null ? a : a === null ? un(x) : sha(un(x), a)), null) ?? Buffer.alloc(32);
  for (const [url, x] of Object.entries<any>(kermit.systems)) it(url, () => {
    const names = x.chains.map((c: any) => c.name);
    expect(known(union('Account', accountBytes(x.state)), url.toLowerCase(), names)).toBe(true);
    expect(known(union('Account', accountBytes(x.state)), url.toLowerCase(), names.slice(1))).toBe(false);
    for (const r of x.receipts) expect(sha(root(x.chains.map((c: any) => anchorOf(c.state))), Buffer.alloc(32)).toString('hex')).toBe(r[1].hash);
  });
  it('a ledger has two more chains from KourouPatch1 on, the outcomes from the first transaction on', () => {
    const [url, x] = Object.entries<any>(kermit.systems).find(([, y]) => y.state.type === 'systemLedger')!;
    const has = (...more: string[]): boolean => known(union('Account', accountBytes(x.state)), url.toLowerCase(), [...x.chains.map((c: any) => c.name), ...more].sort());
    const [blocks, outcomes] = [['block-hash', 'block-hash-index'], ['outcome', 'outcome-index']] as const;
    expect([has(), has(...blocks), has(...blocks, ...outcomes)]).toEqual([true, true, true]);
    expect([has(...outcomes), has('block-hash'), has(...blocks, 'outcome'), has(...blocks, ...outcomes, 'other')]).toEqual([false, false, false, false]);
  });
  it('an index entry of the root chain has a source, a block and a time', () => {
    const e = (more: number[], anchor = 0): unknown => readIndex(hx(indexEntry(6, 900, anchor, Buffer.from(more))), true);
    expect(e([4, 3])).toEqual({ source: 6n, block: 900n });
    expect([e([]), e([4, 3, 5, 2]), e([4, 3], 7), e([4, 0])]).toEqual([null, null, null, null]);
    // from KourouPatch1 on it names the executor's version, in the root index only
    expect([e([4, 3, 6, 9]), e([4, 3, 6, 0]), e([6, 9]), e([4, 3, 6, 9, 7, 1])]).toEqual([{ source: 6n, block: 900n }, null, null, null]);
    expect(readIndex(hx(indexEntry(6, 900, 5, Buffer.from([6, 9]))), false)).toBeNull();
    const raw = (...b: number[]): unknown => readIndex(hx(Buffer.concat([Buffer.from(b), Buffer.alloc(32)]).subarray(0, 32)), true);
    expect(raw(1, 6, 3, 9, 4, 3, 32)).toEqual({ source: 6n, block: 9n });
    expect([raw(1, 6, 3, 9, 4, 3, 32, 0, 5), raw(1, 6, 3, 9, 4, 3, 32, ...Array(24).fill(0), 1)]).toEqual([null, null]);     // something after the end
    const wide = Array(8).fill(255);
    expect([raw(3, 9, 4, ...wide, 1, 32), raw(1, ...wide, 1, 3, 9, 4, ...Array(4).fill(255), 1, 32), raw(1, ...wide, 1, 3, 9, 4, ...Array(5).fill(255), 1, 32)])
      .toEqual([{ source: 0n, block: 9n }, { source: 2n ** 57n - 1n, block: 9n }, null]);                             // 18 bytes and 19
    expect([raw(1, ...wide, 1, 3, 9, 4, ...Array(4).fill(255), 1, 6, 9, 32), raw(1, ...wide, 1, 3, 9, 4, ...Array(5).fill(255), 1, 6, 9, 32)]).toEqual([{ source: 2n ** 57n - 1n, block: 9n }, null]);
  });
});

it('each name of 9.6 in the catalogue has a case above, and each case a name there', () => {
  const all = JSON.parse(readFileSync(new URL('../spec/refusals.json', import.meta.url), 'utf8')) as { name: string; section: string; verdict: string }[];
  expect([...seen].filter((x) => x.includes(' authority_')).sort()).toEqual(all.filter((x) => x.section.startsWith('9.6')).map((x) => `${x.verdict} ${x.name}`).sort());
});

/** Accumulate puts a zero byte after a header or a body of exactly 64 bytes in a transaction that it makes itself: a deposit of credits, for one. */
describe('a deposit of credits on the page', () => {
  const book62 = (n: number): string => S.url('b'.repeat(n - 2 - S.url('').length));
  const deposit = (n: number, body: any = { type: 'syntheticDepositCredits', cause: idOf('77'.repeat(32), S.p.source), initiator: S.p.source, amount: 5000 }, pad = (x: Buffer) => (x.length === 64 ? Buffer.concat([x, Buffer.alloc(1)]) : x)) => {
    const b = book62(n);
    const u = `${b}/1`;
    const p = transactionParts({ header: { principal: u }, body });
    const d = S.sign({ key: ka, signer: u, version: 1 });
    const w = page(S.page(u, [ka], [d]));
    w.chains.main!.push({ header: pad(p.header), body: pad(p.body), signature: null });
    w.chains['main-index'] = indexOf([1, 2].map(BigInt));
    return { header: p.header.length, body: p.body.length, want: [[b, u, 1, 1, of(ka)]], got: judge({ accounts: [S.principal([S.vote(b, u, d)]), w] }) };
  };
  it.each([[61, 63], [62, 64], [63, 65]])('a page of %i characters, whose header has %i bytes', (n, bytes) => {
    const r = deposit(n);
    expect(r.header).toBe(bytes);
    expect(r.got).toEqual(r.want);
  });
  it('a body of 64 bytes', () => {
    const short = Array.from({ length: 80 }, (_, i) => i + 1).map((i) => ({ type: 'syntheticDepositCredits', initiator: `acc://${'c'.repeat(i)}`, amount: 5000 })).find((x) => transactionParts({ header: { principal: P }, body: x }).body.length === 64);
    expect(short).toBeDefined();
    const r = deposit(40, short);
    expect([r.body, r.got]).toEqual([64, r.want]);
  });
  it('and nothing else after the 64 bytes, nor after another number of them', () => {
    const with_ = (n: number, tail: string) => deposit(n, undefined, (x) => (x.length === (n === 62 ? 64 : 63) ? Buffer.concat([x, Buffer.from(tail, 'hex')]) : x)).got;
    expect(with_(62, '00')).toEqual(deposit(62).want);
    for (const [n, tail] of [[62, '0000'], [62, '01'], [61, '00'], [61, '0000']] as const) expect(with_(n, tail), `${n} ${tail}`).toEqual(R('authority_chain'));
  });
});
