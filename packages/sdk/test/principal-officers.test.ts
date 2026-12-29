/**
 * T-429: officers who reach the organisation's page only through their own key book sign a Grant, and are counted as Accumulate counts them. The cases are a byte copy of transaction-controls
 * packages/core/fixtures/grant-delegation.v1.json; the Accumulate node here holds exactly the key pages of the case. FICTIONAL parties and throwaway keys.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CertenClient, countEntrySigners, delegatedEnvelopeDigestHex, ed25519Signer, issueGrant, revocationOf, revokeGrant, signEntryAsOfficer, DELEGATION_STATEMENT,
  type EntrySignature,
} from '../src/index.js';
import { honestGovernance } from './helpers/honest-gateway.js';
import { PrincipalLedger } from './helpers/principal-ledger.js';

const DIR = new URL('./fixtures/certen-vectors/', import.meta.url);
const bytes = readFileSync(new URL('grant-delegation.v1.json', DIR));
/* eslint-disable @typescript-eslint/no-explicit-any */
const V = JSON.parse(bytes.toString('utf8')) as { digests: any[]; cases: any[] };
const caseOf = (id: string) => V.cases.find((c) => c.id === id)!;
const open: Array<{ stop: () => void }> = [];
afterEach(() => { for (const s of open.splice(0)) s.stop(); });

/** The node with the key pages of a case: each book with its pages, and the subject with its books. */
async function nodeOf(input: any): Promise<PrincipalLedger> {
  const node = await new PrincipalLedger().start();
  open.push(node);
  const books = new Map<string, number>();
  for (const [url, p] of Object.entries<any>(input.chain.pages)) {
    books.set(p.book, Math.max(books.get(p.book) ?? 0, Number(url.split('/').at(-1))));
    node.accounts[url] = {
      type: 'keyPage', version: p.version, acceptThreshold: p.threshold, ...(p.responseThreshold ? { responseThreshold: p.responseThreshold } : {}),
      keys: (p.entries ?? p.keyHashes.map((keyHash: string) => ({ keyHash }))).map((e: any) => ({ ...(e.keyHash ? { publicKeyHash: e.keyHash } : {}), ...(e.delegate ? { delegate: e.delegate } : {}) })),
    };
  }
  for (const [url, pageCount] of books) node.accounts[url] = { type: 'keyBook', pageCount, authorities: [{ url }] };
  node.accounts[input.grant.subject.adi] = { type: 'identity', authorities: input.subjectBooks.map((url: string) => ({ url })) };
  return node;
}

async function gateway(principal: string) {
  const seen: Array<{ path: string; body: any }> = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const path = req.url ?? '', body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path, body });
    const out: any = path === '/v1/governance'
      ? honestGovernance(body.operations[0], principal, { id: body.operations[0].type === 'write_data' ? 'gov-write' : 'gov-create', publicKey: body.signer_public_key, keyPage: body.signer_key_page })
      : { body: { status: 'completed', tx_hash: 'ab'.repeat(32) } };
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  open.push({ stop: () => server.close() });
  return { seen, client: new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 }) };
}

const PRINCIPAL = 'acc://fic-grantor.acme', PAGE = `${PRINCIPAL}/book/1`;
const signaturesOf = (id: string): EntrySignature[] => structuredClone(caseOf(id).input.envelope.signatures);
const issue = async (id: string, officers: object = {}) => {
  const { input } = caseOf(id), node = await nodeOf(input), gw = await gateway(PRINCIPAL);
  const result = issueGrant(gw.client, { principal: PRINCIPAL, page: PAGE, grant: input.grant, signer: ed25519Signer(), officers: { signatures: signaturesOf(id), accumulateRpc: node.url, acceptDelegated: true, ...officers } });
  return { gw, result };
};

describe('the shared cases', () => {
  it('are the pinned copy', () => {
    const pin = JSON.parse(readFileSync(new URL('PIN.json', DIR), 'utf8')).newer['grant-delegation.v1.json'];
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(pin.sha256);
    expect(V.cases).toHaveLength(40);
  });
  it('what a delegate signs is the same here', () => {
    expect(V.digests.length).toBeGreaterThan(0);
    for (const d of V.digests) if (d.delegators) expect(delegatedEnvelopeDigestHex(d.payloadTag, d.payloadHash, d.page, d.delegators)).toBe(d.digest);
  });
});

describe('a Grant that officers sign through their own key books', () => {
  it('is written with their signatures and no other, and the result says what counted', async () => {
    const { gw, result } = await issue('gd-01');
    const r = await result;
    expect(JSON.parse(r.entry.texts[1])).toEqual(caseOf('gd-01').input.envelope);
    expect(r.officers).toMatchObject({ ok: true, counted: [{ page: PAGE, needed: 2, entries: 2, keys: 2 }] });
    expect(gw.seen.filter((e) => e.path === '/v1/governance').at(-1)!.body.operations[0].entries).toEqual(r.entry.elements);
  });

  it('is refused without the caller\'s word that every reader is new enough, in plain words, before anything is asked for', async () => {
    const { gw, result } = await issue('gd-01', { acceptDelegated: undefined });
    await expect(result).rejects.toMatchObject({ code: 'PRINCIPAL_DELEGATION_UNCONFIRMED', message: expect.stringContaining(DELEGATION_STATEMENT) });
    expect(DELEGATION_STATEMENT).toMatch(/older one refuses the WHOLE account, with every Grant in it/);
    expect(gw.seen).toEqual([]);
  });

  // Every case that the shared file refuses for its signatures, its path or its count, on a node that has the pages of that case.
  const REFUSED = ['threshold_not_met', 'signature_invalid', 'delegated_signer_not_on_page', 'delegation_not_on_page', 'signer_not_grantor', 'grant_signed_by_subject'];
  const refused = V.cases.filter((c) => !c.expect.ok && REFUSED.includes(c.expect.reason) && Object.values<any>(c.input.chain.pages).every((p) => p.entries));
  it('there are cases of each kind', () => expect(new Set(refused.map((c) => c.expect.reason)).size).toBe(REFUSED.length));
  it.each(refused.map((c) => [c.id, c.expect.reason, c.title]))('%s is refused as %s and nothing is asked for: %s', async (id, reason) => {
    const { gw, result } = await issue(id);
    const e = await result.then(() => null, (x: any) => x);
    expect([e?.code, e?.details?.reason], String(e?.message)).toEqual(['PRINCIPAL_OFFICERS_REFUSED', reason]);
    expect(gw.seen).toEqual([]);
  });

  it('a key page that the node does not show is never "nobody" and never "enough"', async () => {
    const { input } = caseOf('gd-01'), node = await nodeOf(input), gw = await gateway(PRINCIPAL);
    delete node.accounts[input.envelope.signatures[0].page];
    const a = { principal: PRINCIPAL, page: PAGE, grant: input.grant, signer: ed25519Signer(), officers: { signatures: signaturesOf('gd-01'), accumulateRpc: node.url, acceptDelegated: true } };
    await expect(issueGrant(gw.client, a)).rejects.toMatchObject({ code: 'PRINCIPAL_PAGES_UNREADABLE' });
    node.silent = true;
    await expect(issueGrant(gw.client, a)).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
    expect(gw.seen).toEqual([]);
  });

  it('an account that somebody else holds too is refused', async () => {
    const { input } = caseOf('gd-01'), node = await nodeOf(input), gw = await gateway(PRINCIPAL);
    node.accounts[`${PRINCIPAL}/certen-grants`] = { type: 'dataAccount', authorities: [{ url: 'acc://other.acme/book' }] };
    await expect(issueGrant(gw.client, { principal: PRINCIPAL, page: PAGE, grant: input.grant, signer: ed25519Signer(), officers: { signatures: signaturesOf('gd-01'), accumulateRpc: node.url, acceptDelegated: true } }))
      .rejects.toMatchObject({ code: 'PRINCIPAL_OFFICERS_REFUSED', details: { reason: 'grantor_not_authority' } });
  });
});

describe('the key pages as Accumulate reads them (T-449)', () => {
  const pagesBytes = readFileSync(new URL('grant-pages.v1.json', DIR));
  const P = JSON.parse(pagesBytes.toString('utf8')) as { cases: any[] };
  it('the cases are the pinned copy', () => {
    const pin = JSON.parse(readFileSync(new URL('PIN.json', DIR), 'utf8')).newer['grant-pages.v1.json'];
    expect([createHash('sha256').update(pagesBytes).digest('hex'), P.cases.length]).toEqual([pin.sha256, 17]);
  });
  // The writer reads the pages itself, so a case is told by the thresholds and the spelling alone. A threshold that is no number is no page of a node.
  const usable = P.cases.filter((c) => c.expect.reason !== 'chain_snapshot_malformed');
  it.each(usable.map((c) => [c.id, c.title, c]))('%s %s', async (_id, _title, c) => {
    const input = structuredClone(c.input);
    input.chain.pages[`${input.subjectBooks[0]}/1`] ??= { book: input.subjectBooks[0], keyHashes: ['ab'.repeat(32)], threshold: 1 };
    const node = await nodeOf(input), gw = await gateway(PRINCIPAL);
    const r = await issueGrant(gw.client, { principal: PRINCIPAL, page: PAGE, grant: input.grant, signer: ed25519Signer(), officers: { signatures: input.envelope.signatures, accumulateRpc: node.url, acceptDelegated: true } }).then(() => 'ok', (e: any) => e.details?.reason ?? e);
    expect(r).toBe(c.expect.ok ? 'ok' : c.expect.reason);
  });
});

describe('the books of the subject are those of its own ADI, as every reader takes them (T-449)', () => {
  const issueWith = async (authorities: string[], more: (node: PrincipalLedger, input: any) => void = () => undefined) => {
    const input = structuredClone(caseOf('gd-01').input), node = await nodeOf(input), gw = await gateway(PRINCIPAL);
    node.accounts[input.grant.subject.adi].authorities = authorities.map((url) => ({ url }));
    more(node, input);
    return issueGrant(gw.client, { principal: PRINCIPAL, page: PAGE, grant: input.grant, signer: ed25519Signer(), officers: { signatures: signaturesOf('gd-01'), accumulateRpc: node.url, acceptDelegated: true } }).then(() => 'ok', (e: any) => e.details?.reason ?? e.code);
  };
  const [own] = caseOf('gd-01').input.subjectBooks as [string];
  it('an enrolled agent, whose ADI carries the book of its organisation as overseer, gets its Grant', async () => {
    expect(await issueWith([own, `${PRINCIPAL}/book`])).toBe('ok');
    expect(await issueWith([own, 'acc://nobody-reads-this.acme/book'])).toBe('ok');
  });
  it('a book of the subject stays one: in capitals, or of an ADI below it, and one that cannot be read refuses', async () => {
    const adi = own.replace(/\/book$/, ''), below = adi.replace('acc://', 'acc://desk.');
    expect(await issueWith([own.replace('acc://a', 'acc://A')])).toBe('ok');
    expect(await issueWith([own.replace('acc://a', 'acc://A')], (node) => { delete node.accounts[`${own}/1`]; })).toBe('PRINCIPAL_PAGES_UNREADABLE');
    expect(await issueWith([own, `${below}/book`])).toBe('PRINCIPAL_PAGES_UNREADABLE');
  });
  it('a key of the subject still signs nothing for it, and a name that only ends alike is no book of it', async () => {
    const keysOf = (input: any) => input.chain.pages[input.envelope.signatures[0].page].keyHashes.map((publicKeyHash: string) => ({ publicKeyHash }));
    expect(await issueWith([own], (node, input) => { node.accounts[`${own}/1`].keys = keysOf(input); })).toBe('grant_signed_by_subject');
    const alike = `${own.replace('acc://', 'acc://x').replace(/\/book$/, '')}/book`;
    expect(await issueWith([own, alike])).toBe('ok');
  });
  // T-460: what every reader of the account does with it (transaction-controls provision/src/dax4/world-read.ts, the signer's node-source.ts): a disabled authority counts for nothing.
  it('a book of the subject that is disabled is none: its pages are not asked for', async () => {
    const adi = own.replace(/\/book$/, '');
    const disabled = (node: PrincipalLedger) => { node.accounts[adi].authorities = [{ url: own, disabled: true }, { url: `${PRINCIPAL}/book` }]; delete node.accounts[`${own}/1`]; };
    expect(await issueWith([own], disabled)).toBe('ok');
    // where the whole account is open to everybody, its books are still its books
    expect(await issueWith([own], (node) => { node.accounts[adi].authDisabled = true; delete node.accounts[`${own}/1`]; })).toBe('PRINCIPAL_PAGES_UNREADABLE');
  });
  it('an account of Grants whose book is disabled, or is spelt with a capital, is one that no reader takes: nothing is written', async () => {
    const grants = (authorities: object[]) => (node: PrincipalLedger) => { node.accounts[`${PRINCIPAL}/certen-grants`] = { type: 'dataAccount', authorities }; };
    expect(await issueWith([own], grants([{ url: `${PRINCIPAL}/book` }]))).toBe('ok');
    expect(await issueWith([own], grants([{ url: `${PRINCIPAL}/book`, disabled: true }]))).toBe('grantor_not_authority');
    expect(await issueWith([own], grants([{ url: `${PRINCIPAL}/book`.replace('fic-grantor', 'FIC-Grantor') }]))).toBe('chain_snapshot_malformed');
  });
});

describe('officers with keys of their own', () => {
  const D = 'acc://fic-officer-a.acme/book', B = `${PRINCIPAL}/book`;
  const hashOf = (publicKey: string) => createHash('sha256').update(Buffer.from(publicKey, 'hex')).digest('hex');
  /** The organisation's page has one officer's key and the book of another; two have to sign. */
  async function world(oneKey = false) {
    const [own, far] = [ed25519Signer(), ed25519Signer()];
    const input = structuredClone(caseOf('gd-01').input);
    const lower = oneKey ? own : far;
    const page = (book: string, threshold: number, entries: any[]) => ({ book, threshold, version: 4, responseThreshold: 0, entries, keyHashes: entries.flatMap((e) => e.keyHash ?? []) });
    input.chain.pages[PAGE] = page(B, 2, [{ keyHash: hashOf(own.publicKey) }, { delegate: D }]);
    input.chain.pages[`${D}/1`] = page(D, 1, [{ keyHash: hashOf(lower.publicKey) }]);
    return { own, lower, input, node: await nodeOf(input), gw: await gateway(PRINCIPAL) };
  }

  it('one signs directly, one as a delegate; before that the count is shown: 1 of 2, then 2 of 2', async () => {
    const w = await world(), document = w.input.grant;
    const signers = [{ page: PAGE, publicKey: w.own.publicKey }, { page: `${D}/1`, publicKey: w.lower.publicKey, delegators: [PAGE] }];
    const count = (n: number) => countEntrySigners({ accumulateRpc: w.node.url, kind: 'grant', document, signers: signers.slice(0, n) });
    expect(await count(1)).toEqual({ ok: false, reason: 'threshold_not_met', detail: `${PAGE} 1 of 2`, counted: [{ page: PAGE, needed: 2, entries: 1, keys: 1 }], words: `${PAGE}: 1 of 2 needed, 1 entry, 1 key` });
    expect(await count(2)).toMatchObject({ ok: true, words: `${PAGE}: 2 of 2 needed, 2 entries, 2 keys` });
    const signatures = [signEntryAsOfficer({ kind: 'grant', document, page: PAGE, signer: w.own }), signEntryAsOfficer({ kind: 'grant', document, page: `${D}/1`, delegators: [PAGE], signer: w.lower })];
    const r = await issueGrant(w.gw.client, { principal: PRINCIPAL, page: PAGE, grant: document, signer: w.own, officers: { signatures, accumulateRpc: w.node.url, acceptDelegated: true } });
    expect(r.officers?.words).toBe(`${PAGE}: 2 of 2 needed, 2 entries, 2 keys`);
  });

  it('one key behind both entries counts twice, as at Accumulate, and it is said before he signs', async () => {
    const w = await world(true);
    const c = await countEntrySigners({ accumulateRpc: w.node.url, kind: 'grant', document: w.input.grant, signers: [{ page: PAGE, publicKey: w.own.publicKey }, { page: `${D}/1`, publicKey: w.own.publicKey, delegators: [PAGE] }] });
    expect(c).toMatchObject({ ok: true, words: `${PAGE}: 2 of 2 needed, 2 entries, 1 key` });
  });

  it('they revoke a Grant: what they signed is the revocation of one time', async () => {
    const w = await world(), head = w.input.grant, issuedAt = head.issuedAt + 60, document = revocationOf(head, issuedAt);
    const signatures = [signEntryAsOfficer({ kind: 'grant', document, page: PAGE, signer: w.own }), signEntryAsOfficer({ kind: 'grant', document, page: `${D}/1`, delegators: [PAGE], signer: w.lower })];
    const a = { principal: PRINCIPAL, page: PAGE, head, signer: w.own, seat: 'seat:supervisor', reason: 'the agent is compromised', officers: { signatures, accumulateRpc: w.node.url, acceptDelegated: true } };
    await expect(revokeGrant(w.gw.client, a)).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
    await expect(revokeGrant(w.gw.client, { ...a, issuedAt: issuedAt + 1 })).rejects.toMatchObject({ code: 'PRINCIPAL_OFFICERS_REFUSED', details: { reason: 'signature_invalid' } });
    expect(w.gw.seen).toEqual([]);
    const r = await revokeGrant(w.gw.client, { ...a, issuedAt });
    expect(JSON.parse(r.entry.texts[0])).toMatchObject({ version: 2, validity: { notBefore: head.validity.notBefore, notAfter: head.validity.notBefore } });
  });

  it('officers with keys of the organisation\'s own page need no such word: every reader knows that form', async () => {
    const w = await world(), signatures = [signEntryAsOfficer({ kind: 'grant', document: w.input.grant, page: PAGE, signer: w.own })];
    w.node.accounts[PAGE] = { ...w.node.accounts[PAGE], acceptThreshold: 1 };
    const r = await issueGrant(w.gw.client, { principal: PRINCIPAL, page: PAGE, grant: w.input.grant, signer: w.own, officers: { signatures, accumulateRpc: w.node.url } });
    expect(JSON.parse(r.entry.texts[1]).signatures).toEqual(signatures);
    expect(signatures[0]).not.toHaveProperty('delegators');
  });

  it('no signature at all is refused', async () => {
    const { gw, result } = await issue('gd-01', { signatures: [] });
    await expect(result).rejects.toMatchObject({ code: 'PRINCIPAL_OFFICERS_REFUSED' });
    expect(gw.seen).toEqual([]);
  });

  it.each([[[]], [['acc://x.acme']], [Array.from({ length: 21 }, () => PAGE)], ['x']])('a path that is none is refused before a key is used: %j', (delegators) => {
    const signer = { publicKey: 'aa'.repeat(32), sign: () => { throw new Error('a key was used'); } };
    expect(() => signEntryAsOfficer({ kind: 'grant', document: caseOf('gd-01').input.grant, page: `${D}/1`, delegators: delegators as string[], signer })).toThrow(expect.objectContaining({ code: 'PRINCIPAL_PAGE_INVALID' }));
  });
});
