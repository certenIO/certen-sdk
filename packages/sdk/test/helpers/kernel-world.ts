import { createHash, createPublicKey, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { reconstructSigning } from '@certen.io/proof-verify';
import { CertenClient, DEFAULT_ACCUMULATE_RPC, ed25519Signer } from '../../src/index.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Accumulate and a gateway in one process, for the set-up of kernel accounts. Accumulate's rules are those of accumulate v1.4.6
 * (internal/core/execute/v2: create_key_book, create_data_account, update_key_page, update_account_auth, utils.additionalAuthorities): signatures are
 * verified, a transaction runs when every authority of its principal and every book it newly names has signed with a page's whole threshold, and a page
 * without credits cannot sign. The gateway builds transactions as the bridge does.
 */
export const ADI = 'acc://harbor.acme';
export const AT = `0x${'ab'.repeat(20)}`;
export const seed = (n: number) => ed25519Signer(n.toString(16).padStart(2, '0').repeat(32));
export const payer = seed(0x07);
export const [c1, c2, c3] = [seed(0x21), seed(0x22), seed(0x23)];
export const sponsor = seed(0x99);
export const hashOf = (publicKey: string) => createHash('sha256').update(Buffer.from(publicKey, 'hex')).digest('hex');
const lower = (u: string) => u.toLowerCase().replace(/\/+$/, '');
const bookOf = (page: string) => page.replace(/\/\d+$/, '');
const good = (hash: string, signature: string, publicKey: string) => verify(null, Buffer.from(hash, 'hex'),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(signature, 'hex'));

export interface Options { provider?: boolean; adi?: string; /** The key on the payment page. Default: payer's. */ publicKey?: string }

export class World {
  accounts: Record<string, any> = {};
  entries: Record<string, number> = {};
  /** versions: that of the page when it was last signed for. delegates: books that have voted for a page, by page. votes: those that count now. past: those that did their work or that a change of the page voided. agreed: the books that have voted, by page. */
  pending = new Map<string, { transaction: any; votes: Map<string, Set<string>>; past?: Map<string, Set<string>>; agreed?: Map<string, string>; versions?: Map<string, number>; delegates?: Map<string, string[]> }>();
  /** Every transaction that ran: its principal and body. */
  ran: { principal: string; body: any }[] = [];
  /** What was asked for and done, in short. */
  log: string[] = [];
  kernels: any[] = [];
  paid: any[] = [];
  /** Signatures given so far. */
  signatures = 0;
  /** What the gateway says a change of control voids. */
  voids: object | null = null;
  /** The power goes at this signature: before it reaches Accumulate, or just after. */
  cut: { at: number; after: boolean } | null = null;
  /** The answer to this signature, though it was taken: the gateway cannot say what became of it. */
  unsure: { at: number; status: number; code?: string } | null = null;
  dead = false;
  stopAt?: string;
  fail = false;
  never = false;
  /** So many times the list of checked accounts does not name a new account yet. */
  listedAfter = 0;
  /** What the API key may do. */
  scopes: unknown = ['identity:write', 'governance:write', 'billing:read', 'billing:fund', 'kernel:write'];
  noCredits = 0;
  otherPrincipal?: string;
  /** A gateway that changes what it was asked for. */
  tamper?: (principal: string, body: any) => { principal: string; body: any };
  /** A gateway that puts more into the header of what it makes. */
  header?: object;
  /** A node that does not show what else is in a header. */
  hidesHeader = false;
  sponsors: string[] | undefined = [hashOf(sponsor.publicKey)];
  /** The gateway refuses the kernel order with this, at the check before the set-up and at the order alike, as the real one judges both the same way. */
  refuseOrder?: { status: number; code: string; not_checked?: { rule: string; message: string }[] };
  /** Only the order refuses with this: what changed after the check (a light client that grew old). */
  refuseOrderLater?: { status: number; code: string };
  /** Kernel order checks asked. */
  checks = 0;
  /** Books whose holders sign elsewhere and agree to every transaction: their vote is taken as given. */
  others = new Set<string>();
  private publicKeys = new Map<string, string>();
  private prepared = new Map<string, any>();
  private server?: Server;
  private restore?: () => void;
  /** Questions to the node that the gateway names: it is the gateway's own, and nothing may rest on it. */
  gatewayNodeAsked = 0;
  url = '';

  readonly adi: string;
  constructor(readonly o: Options = {}) {
    this.adi = o.adi ?? ADI;
    this.accounts[this.adi] = { type: 'identity', url: this.adi, authorities: [{ url: `${this.adi}/book` }] };
    this.book(`${this.adi}/book`, 1, o.publicKey ?? payer.publicKey);
  }

  book(url: string, need: number, ...publicKeys: string[]): void {
    this.accounts[url] = { type: 'keyBook', url, authorities: [{ url }], pageCount: 1 };
    this.accounts[`${url}/1`] = { type: 'keyPage', url: `${url}/1`, keyBook: url, version: 1, creditBalance: 50_000, ...(need > 1 ? { acceptThreshold: need } : {}), keys: publicKeys.map((k) => ({ publicKeyHash: hashOf(k) })) };
  }
  /** An account set up before there were two books. */
  oneBook(): void {
    for (const n of ['kernel', 'control']) { this.accounts[`${this.adi}/${n}`] = { type: 'dataAccount', url: `${this.adi}/${n}`, authorities: [{ url: `${this.adi}/book` }] }; this.entries[`${this.adi}/${n}`] = 1; }
  }

  // ── Accumulate ──
  private voted(tx: { votes: Map<string, Set<string>>; delegates?: Map<string, string[]> }, book: string): string | undefined {
    if (this.others.has(book)) return `${book}/1`;
    const n = this.accounts[book]?.pageCount ?? 0;
    return Array.from({ length: n }, (_, i) => this.accounts[`${book}/${i + 1}`]).find((p) => {
      const on = new Set(p.keys.map((k: any) => k.publicKeyHash));
      return [...(tx.votes.get(p.url) ?? [])].filter((k) => on.has(k)).length + (tx.delegates?.get(p.url) ?? []).filter((d) => p.keys.some((k: any) => k.delegate === d)).length >= (p.acceptThreshold ?? 1);
    })?.url;
  }
  /** The authorities that hold an account: its own, else those of the nearest parent that has any (executor v2 utils.go getAccountAuthoritySet). */
  holds(url: string): any[] {
    for (let at = lower(url); at.length > 'acc://'.length; at = at.slice(0, at.lastIndexOf('/'))) {
      const own = this.accounts[at]?.authorities ?? [];
      if (own.length > 0) return own;
    }
    throw new Error(`root account of ${url} has an empty authority set`);
  }
  private needs(t: any): string[] {
    const p = this.accounts[lower(t.header.principal)];
    if (!p) throw new Error(`no principal ${t.header.principal}`);
    const own = p.type === 'keyPage' ? [p.keyBook] : this.holds(p.url).filter((a: any) => !a.disabled || t.body.type === 'updateAccountAuth').map((a: any) => a.url);
    const named = t.body.type === 'updateAccountAuth' ? t.body.operations.filter((x: any) => x.type === 'addAuthority').map((x: any) => x.authority) : t.body.authorities ?? [];
    return [...new Set([...own, ...named].map(lower))];
  }
  sign(hash: string, page: string, publicKey: string, signature: string, toSign: string): void {
    const tx = this.pending.get(hash)!;
    const p = this.accounts[page];
    if (!good(toSign, signature, publicKey)) throw new Error('bad signature');
    if (!p?.keys.some((k: any) => k.publicKeyHash === hashOf(publicKey))) throw new Error(`key not on ${page}`);
    if (!(p.creditBalance > 0)) throw new Error(`insufficient credits: ${page}`);
    const [past, agreed, versions] = [tx.past ??= new Map(), tx.agreed ??= new Map(), tx.versions ??= new Map()];
    const book = bookOf(page);
    if (agreed.has(book)) throw new Error(`${book} has already voted`);
    const over = (url: string) => { past.set(url, new Set([...(past.get(url) ?? []), ...(tx.votes.get(url) ?? [])])); tx.votes.delete(url); tx.delegates?.delete(url); };
    // sig_common.go addSignature: a vote from a newer version of the page puts an end to those of the older one.
    if (versions.has(page) && versions.get(page) !== p.version) over(page);
    versions.set(page, p.version);
    if (!tx.votes.has(page)) tx.votes.set(page, new Set());
    tx.votes.get(page)!.add(hashOf(publicKey));
    this.publicKeys.set(hashOf(publicKey), publicKey);
    // sig_common.go maybeSendAuthoritySignature: a book that reaches its threshold sends its own vote to the principal, and the votes of its keys are cleared.
    const needed = this.needs(tx.transaction);
    for (const b of needed) {
      const by = agreed.has(b) ? undefined : this.voted(tx, b);
      if (!by) continue;
      agreed.set(b, by);
      for (const url of [...tx.votes.keys()]) if (bookOf(url) === b) over(url);
    }
    if (needed.every((b) => agreed.has(b))) { this.pending.delete(hash); this.run(tx.transaction); }
  }
  private run({ header, body }: any): void {
    const at = lower(header.principal);
    const p = this.accounts[at];
    if (body.type === 'createKeyBook' || body.type === 'createDataAccount') { if (this.accounts[lower(body.url)]) return; }
    if (body.type === 'createKeyBook') {
      const url = lower(body.url);
      this.accounts[url] = { type: 'keyBook', url, authorities: [{ url }, ...(body.authorities ?? []).map((a: string) => ({ url: a }))], pageCount: 1 };
      this.accounts[`${url}/1`] = { type: 'keyPage', url: `${url}/1`, keyBook: url, version: 1, keys: [{ publicKeyHash: body.publicKeyHash }] };
    } else if (body.type === 'createDataAccount') {
      this.accounts[lower(body.url)] = { type: 'dataAccount', url: lower(body.url), ...(body.authorities?.length ? { authorities: body.authorities.map((u: string) => ({ url: u })) } : {}) };
    } else if (body.type === 'updateKeyPage') {
      for (const x of body.operation) {
        if (x.type === 'add') p.keys.push({ publicKeyHash: x.entry.keyHash });
        else if (x.type === 'remove') p.keys = p.keys.filter((k: any) => k.publicKeyHash !== x.entry.keyHash);
        else if (x.threshold > p.keys.length) throw new Error('threshold');
        else p.acceptThreshold = x.threshold;
      }
      p.version++;
    } else if (body.type === 'updateAccountAuth') {
      p.authorities ??= [];
      for (const x of body.operations) p.authorities = x.type === 'addAuthority' ? [...p.authorities, { url: x.authority }] : p.authorities.filter((a: any) => a.url !== x.authority);
    } else this.entries[at] = (this.entries[at] ?? 0) + 1;
    this.ran.push({ principal: at, body });
    this.log.push(`${body.type} ${(body.type.startsWith('create') ? lower(body.url) : at).slice(this.adi.length + 1)}`);
  }

  /**
   * The signatures of a waiting transaction as API v3 lists them (internal/api/v3/load.go loadTransactionSignaturesV2): a set for each page, and always one for
   * the principal, where the votes of whole books are. `historical` stands on each that is not active any more, never on the vote of a
   * book. Seen so on Kermit: fixtures/kermit-waiting-two-books.json.
   */
  private signaturesOf(hash: string, t: { transaction: any; votes: Map<string, Set<string>>; past?: Map<string, Set<string>>; agreed?: Map<string, string>; versions?: Map<string, number>; delegates?: Map<string, string[]> }): any[] {
    const set = (type: string, url: string, records: any[]) => ({ recordType: 'signatureSet', account: { type, url }, signatures: { recordType: 'range', records, start: 0, total: records.length } });
    const key = (page: string, k: string, old: boolean) => ({ recordType: 'message', ...(old ? { historical: true } : {}), message: { type: 'signature', signature: { type: 'ed25519', publicKey: this.publicKeys.get(k), signer: page, signerVersion: t.versions?.get(page) ?? 1 } } });
    const word = (page: string, authority: string) => ({ recordType: 'message', message: { type: 'signature', signature: { type: 'authority', origin: `${authority}/1`, authority, delegator: [page] } } });
    const at = lower(t.transaction.header.principal);
    const pages = [...new Set([...t.votes.keys(), ...(t.past?.keys() ?? []), ...(t.delegates?.keys() ?? [])])];
    return [
      ...pages.map((p) => set('keyPage', p, [...[...(t.past?.get(p) ?? [])].map((k) => key(p, k, true)), ...[...(t.votes.get(p) ?? [])].map((k) => key(p, k, false)), ...(t.delegates?.get(p) ?? []).map((b) => word(p, b))])),
      set(this.accounts[at]?.type, at, [...(t.agreed ?? [])].map(([authority, origin]) => ({ recordType: 'message', message: { type: 'signature', signature: { type: 'authority', origin, authority, txID: `acc://${hash}@${at.slice(6)}` } } }))),
    ];
  }

  // ── the gateway ──
  private build(q: any): { principal: string; body: any } {
    const [op] = q.operations;
    if (op.type === 'create_key_book') return { principal: this.adi, body: { type: 'createKeyBook', url: op.book_url, publicKeyHash: op.public_key_hash } };
    if (op.type === 'create_data_account') return { principal: this.adi, body: { type: 'createDataAccount', url: op.account_url, authorities: [op.authority_url ?? `${this.adi}/book`] } };
    if (op.type === 'write_data') return { principal: op.account_url, body: { type: 'writeData', entry: { type: 'doubleHash', data: op.entries } } };
    if (/authority/.test(op.type)) {
      // api-gateway governance.orchestrator.ts: the first authority of an account that has none comes with those of the identity, the identity's own book first.
      const book = `${this.adi}/book`;
      const asked = q.operations.map((x: any) => ({ type: x.type === 'add_authority' ? 'addAuthority' : 'removeAuthority', authority: x.authority_url }));
      const adds = asked.filter((x: any) => x.type === 'addAuthority').map((x: any) => x.authority);
      let kept: string[] = [];
      if (adds.length > 0 && (this.accounts[op.account_url].authorities ?? []).length === 0) {
        const root = (this.accounts[this.adi].authorities ?? []).map((a: any) => lower(a.url));
        const others = root.filter((u: string) => u !== book && !adds.includes(u));
        kept = root.length === 0 ? [book] : root.includes(book) ? [book, ...others] : others;
      }
      return { principal: op.account_url, body: { type: 'updateAccountAuth', operations: [...kept.map((authority) => ({ type: 'addAuthority', authority })), ...asked.filter((x: any) => !(x.type === 'addAuthority' && kept.includes(x.authority)))] } };
    }
    return { principal: q.key_page_url ?? `${this.adi}/book/1`, body: { type: 'updateKeyPage', operation: q.operations.map((x: any) => (x.type === 'set_threshold' ? { type: 'setThreshold', threshold: x.threshold } : { type: x.type === 'add_key' ? 'add' : 'remove', entry: { keyHash: x.public_key_hash } })) } };
  }
  private data(transaction: any, signer: string, publicKey: string, existing: boolean) {
    const metadata = { type: 'ed25519', public_key: publicKey, signer, signer_version: this.accounts[signer]?.version ?? 1, timestamp_us: 1790000000000000 + this.prepared.size, ...(existing ? { vote: 'accept' } : {}) };
    const r = reconstructSigning(transaction, metadata, existing);
    const tx = existing ? transaction : { ...transaction, header: { ...transaction.header, initiator: r.signatureMetadataHash } };
    return { hash: r.transactionHash, toSign: r.hashToSign, tx, metadata };
  }
  private fund(book: string): void { if (this.noCredits > 0) this.noCredits--; else if (this.accounts[`${book}/1`]) this.accounts[`${book}/1`].creditBalance = 2500; }

  /** The partition that the node names for every identity. */
  partition = 'BVN1';
  answer(method: string, path: string, q: any): { status: number; body: any } {
    const no = (status: number, code: string) => ({ status, body: { error: code, code } });
    // A whole request (`POST /v1/identity/i1/kernels`) or a whole path: the order is not its check (`.../kernels/check`).
    if (this.stopAt && (`${method} ${path}` === this.stopAt || path === this.stopAt)) return no(503, 'DOWN');
    if (path === '/acc') {
      // Accumulate's own answer has more; every identity of this world is on one partition.
      if (q.method === 'network-status') return { status: 200, body: { result: { routing: { overrides: [], routes: [{ length: 1, partition: this.partition }, { length: 1, value: 1, partition: this.partition }] } } } };
      const { scope, query } = q.params;
      if (query?.queryType === 'pending') {
        const all = [...this.pending].filter(([, t]) => lower(t.transaction.header.principal) === lower(scope));
        const records = all.slice(query.range.start, query.range.start + query.range.count).map(([hash, t]) => ({
          recordType: 'message', id: `acc://${hash}@${lower(scope).slice(6)}`, message: { type: 'transaction', transaction: this.hidesHeader ? { ...t.transaction, header: { principal: t.transaction.header.principal, initiator: t.transaction.header.initiator } } : t.transaction }, status: 'pending',
          signatures: { recordType: 'range', records: this.signaturesOf(hash, t) },
        }));
        return { status: 200, body: { result: { recordType: 'range', records, start: query.range.start, total: all.length, lastBlockTime: new Date().toISOString() } } };
      }
      if (query) return { status: 200, body: { result: { recordType: 'range', start: 0, total: this.entries[lower(scope)] ?? 0 } } };
      // The ledger of its partition says that Accumulate runs KourouPatch2, unless the test wrote another one.
      const ledger = `acc://bvn-${lower(this.partition).replace(/^bvn-/, '')}.acme/ledger`;
      const a = this.accounts[lower(scope)] ?? (lower(scope) === ledger ? { type: 'systemLedger', url: ledger, activations: [{ blockIndex: 5, version: 'v2-kourou', kourouPatch: 2 }] } : undefined);
      return { status: 200, body: a ? { result: { recordType: 'account', account: a, lastBlockTime: new Date().toISOString() } } : { error: { code: -33404, message: `account ${scope} not found` } } };
    }
    if (path === '/node-of-the-gateway') { this.gatewayNodeAsked++; return no(500, 'NOT_THE_CALLERS_NODE'); }
    if (path === '/v1/chains') return { status: 200, body: { accumulate: { api: `${this.url}/node-of-the-gateway`, ...(this.sponsors ? { sponsor_key_hashes: this.sponsors } : {}) }, chains: [] } };
    if (method === 'GET' && path.startsWith('/v1/identity/')) {
      const out = this.kernels.map((k) => ({ ...k }));
      if (!this.never) for (const k of this.kernels) { // it moves on between two looks
        if (k.state === 'confirming') Object.assign(k, { state: 'deployed', address: AT });
        if (k.state === 'ordered') Object.assign(k, this.fail ? { state: 'failed', reason: 'reverted' } : { state: 'confirming' });
      }
      return { status: 200, body: { id: 'i1', adi_url: this.adi, key_page_url: `${this.adi}/book/1`, status: 'active', kernels: out } };
    }
    if (path === '/v1/governance') {
      const op = q.operations[0];
      if (op.type === 'create_key_book' && this.accounts[op.book_url]) {
        if (this.accounts[`${op.book_url}/1`].creditBalance > 0) return no(409, 'KEY_BOOK_EXISTS');
        this.fund(op.book_url);
        return { status: 201, body: { governance_op_id: 'none', status: 'completed' } };
      }
      if (op.type === 'create_data_account' && this.accounts[op.account_url]) return no(409, 'DATA_ACCOUNT_EXISTS');
      let t = this.build(q);
      if (this.tamper) t = this.tamper(t.principal, t.body);
      const page = q.signer_key_page ?? `${this.adi}/book/1`;
      const byGateway = this.o.provider && bookOf(page) === `${this.adi}/book`;
      const d = this.data({ header: { principal: t.principal, ...this.header }, body: t.body }, page, byGateway ? payer.publicKey : q.signer_public_key, false);
      const id = `gov-${this.prepared.size}`;
      this.prepared.set(id, { ...d, page, op });
      if (byGateway) {
        this.take(id, payer.publicKey, payer.sign(d.toSign) as string);
        return { status: 201, body: { governance_op_id: id, status: 'pending_signatures', signing_mode: 'provider', tx_hash: `acc://${d.hash}@${this.adi.slice(6)}` } };
      }
      return { status: 201, body: { governance_op_id: id, status: 'signing_required', signing_data: { transaction_hash: d.hash, hash_to_sign: d.toSign, transaction: d.tx, signature_metadata: d.metadata, ...(this.voids ? { control_voids: this.voids } : {}) } } };
    }
    if (path === '/v1/sign') {
      const t = this.pending.get(q.target_id);
      if (!t) return no(404, 'NOT_FOUND');
      const d = this.data(t.transaction, q.signer_url, q.public_key, true);
      const id = `sign-${this.prepared.size}`;
      this.prepared.set(id, { ...d, page: q.signer_url });
      return { status: 201, body: { sign_request_id: id, status: 'signing_required', signing_data: { transaction_hash: d.hash, data_for_signature: d.toSign, transaction: d.tx, signature_metadata: d.metadata } } };
    }
    const m = /^\/v1\/(?:governance|sign)\/([^/]+)\/signature$/.exec(path);
    if (m) {
      if (this.cut && this.signatures + 1 === this.cut.at && !this.cut.after) { this.dead = true; return no(503, 'DOWN'); }
      this.take(m[1]!, q.public_key, q.signature);
      if (this.cut && this.signatures === this.cut.at) { this.dead = true; return no(503, 'DOWN'); }
      if (this.unsure && this.signatures === this.unsure.at) return { status: this.unsure.status, body: { error: 'x', ...(this.unsure.code ? { code: this.unsure.code } : {}) } };
      return { status: 200, body: { status: 'submitted', tx_hash: `acc://${this.prepared.get(m[1]!).hash}@${this.adi.slice(6)}` } };
    }
    if (path === '/v1/identity/i1/kernels/check') {
      this.checks++;
      if (this.refuseOrder) return { status: this.refuseOrder.status, body: { error: this.refuseOrder.code, code: this.refuseOrder.code, ...(this.refuseOrder.not_checked ? { not_checked: this.refuseOrder.not_checked } : {}) } };
      const chain_id = { 'base-sepolia': 84532, 'telcoin-adiri': 2017 }[q.chain as string] ?? Number(q.chain);
      return { status: 200, body: { chain: q.chain, chain_id, partition: 'bvn1', state: this.kernels.find((x) => x.chain_id === chain_id)?.state ?? 'can_order', light_client_head: Math.floor(Date.now() / 1000) - 3600, light_client_max_age_s: 604800 } };
    }
    if (path === '/v1/identity/i1/kernels') {
      if (this.refuseOrder) return no(this.refuseOrder.status, this.refuseOrder.code);
      if (this.refuseOrderLater) return no(this.refuseOrderLater.status, this.refuseOrderLater.code);
      if (![q.account, q.control].every((a: string) => this.entries[a]! > 0)) return no(409, 'KERNEL_ACCOUNTS_NOT_READY');
      const chain_id = q.chain === 'base-sepolia' ? 84532 : 2017;
      let k = this.kernels.find((x) => x.chain_id === chain_id);
      if (!k || k.state === 'failed') {
        this.kernels = this.kernels.filter((x) => x !== k);
        this.kernels.push(k = { chain: q.chain, chain_id, state: 'ordered', account: q.account, control: q.control });
        this.log.push(`order ${q.chain}`);
      }
      return { status: 202, body: k };
    }
    if (path === '/v1/me') return { status: 200, body: { auth_method: 'api_key', org: { id: '1'.repeat(36), name: null }, scopes: this.scopes } };
    if (path === '/v1/kernel-accounts' && method === 'GET') return { status: 200, body: { data: this.paid } };
    if (path === '/v1/kernel-accounts/challenge') {
      if (this.listedAfter-- > 0) return no(404, 'KERNEL_NOT_LISTED');
      const message = ['CERTEN: pay for this kernel account', `organisation: ${'1'.repeat(36)}`, `chain: ${q.chain_id}`, `kernel: ${q.kernel}`, `principal: ${this.otherPrincipal ?? `${this.adi}/kernel`}`,
        `key page: ${q.key_page}`, 'challenge: c1', 'valid until: 2026-12-20T10:00:00.000Z'].join('\n');
      return { status: 200, body: { id: 'c1', message, chain: q.chain_id } };
    }
    if (path === '/v1/kernel-accounts') { this.log.push('register'); this.paid.push({ chain_id: this.kernels[this.paid.length].chain_id, kernel: AT, principal: `${this.adi}/kernel` }); return { status: 201, body: this.paid.at(-1) }; }
    return no(404, 'NOT_FOUND');
  }
  private take(id: string, publicKey: string, signature: string): void {
    const d = this.prepared.get(id);
    if (!this.pending.has(d.hash)) this.pending.set(d.hash, { transaction: d.tx, votes: new Map() });
    this.sign(d.hash, d.page, publicKey, signature, d.toSign);
    this.signatures++;
    if (d.op?.type === 'create_key_book') this.fund(d.op.book_url);
  }

  async start(): Promise<CertenClient> {
    this.server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => { raw += d; }).on('end', () => {
        let r: { status: number; body: any };
        try { r = this.dead ? { status: 503, body: { error: 'down', code: 'DOWN' } } : this.answer(req.method!, req.url!.split('?')[0]!, raw ? JSON.parse(raw) : undefined); } catch (e) { r = { status: 400, body: { error: String(e), code: 'REFUSED' } }; }
        res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
      });
    });
    await new Promise<void>((r) => { this.server!.listen(0, '127.0.0.1', r); });
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    // The SDK's default node is a real one: here it is this Accumulate, and nothing leaves the machine.
    const real = globalThis.fetch;
    const here = ((input: any, init?: any) => real(String(input?.url ?? input) === new URL(DEFAULT_ACCUMULATE_RPC).href ? `${this.url}/acc` : input, init)) as typeof fetch;
    globalThis.fetch = here;
    this.restore = () => { if (globalThis.fetch === here) globalThis.fetch = real; };
    return new CertenClient({ apiKey: 'k', baseUrl: this.url, maxRetries: 0 } as never);
  }
  stop(): void { this.restore?.(); this.server?.closeAllConnections(); this.server?.close(); }
}
