import { readFileSync } from 'node:fs';
import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SigningDataMismatch, reconstructSigning, verifySigningData } from '../src/index.js';

/**
 * A kernel account whose control account obeys a key book of its own, as Kermit holds it (acc://certen-kernel-t1.acme): the creation of that book, and
 * the creation of the control account under it, which both books signed. The network proves the recipe; the check accepts exactly what was asked for.
 */
const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/signing-vectors-two-books.json', import.meta.url), 'utf8')) as {
  vectors: { label: string; txid: string; transaction: any; signatures: { publicKey: string; signature: string; signer: string; signerVersion: number; timestamp: number }[] }[];
};
const [book, account] = vectors as [(typeof vectors)[number], (typeof vectors)[number]];
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const meta = (s: (typeof book.signatures)[number]) => ({ type: 'ed25519', public_key: s.publicKey, signer: s.signer, signer_version: s.signerVersion, timestamp_us: s.timestamp });
const holds = (s: (typeof book.signatures)[number], hash: string) =>
  verify(null, Buffer.from(hash, 'hex'), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(s.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(s.signature, 'hex'));
const ADI = 'acc://certen-kernel-t1.acme';
/** As a bridge opens it for this signer (a header naming its metadata), or as it hands the open transaction to the next signer. */
const signingData = (v: typeof book, i = 0) => {
  const t = i === 0 ? { ...v.transaction, header: { principal: v.transaction.header.principal } } : v.transaction;
  const r = reconstructSigning(t, meta(v.signatures[i]!), i > 0);
  return { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: i === 0 ? { ...t, header: { ...t.header, initiator: r.initiator } } : t, signature_metadata: meta(v.signatures[i]!) };
};
const field = (f: () => unknown) => { try { f(); return 'accepted'; } catch (e) { return e instanceof SigningDataMismatch ? e.field : String(e); } };

describe('the recipe, proved by the network', () => {
  for (const v of vectors) {
    // The tool that opened these (the kernel launch driver, not CERTEN's bridge) named its initiator and signed in its own way, so its signatures do not
    // prove the signing recipe here, and are not counted as if they did. What they do prove: the transaction, as this package encodes it, is the one on chain.
    it(`${v.label}: rebuilt from its JSON, it hashes to its id on chain`, () => {
      const txid = /[0-9a-f]{64}/.exec(v.txid)![0];
      for (const s of v.signatures) expect(reconstructSigning(v.transaction, meta(s), true).transactionHash).toBe(txid);
      expect(holds(v.signatures[0]!, txid)).toBe(false);
    });
  }
  it('the control account needed the signature of its own book, besides the one that pays', () => {
    expect(account.signatures.map((s) => s.signer).sort()).toEqual([`${ADI}/book-control/1`, `${ADI}/book/1`]);
  });
});

describe('create_key_book: exactly the book and the key asked for', () => {
  const asked = { type: 'create_key_book' as const, book_url: `${ADI}/book-control`, public_key_hash: book.transaction.body.publicKeyHash };
  const check = (sd: unknown, op: object = asked) => verifySigningData(sd, { adiUrl: ADI, governance: [op as never] });
  const changed = (body: object, header: object = {}) => {
    const t = { header: { principal: book.transaction.header.principal, ...header }, body: { ...book.transaction.body, ...body } };
    const r = reconstructSigning(t, meta(book.signatures[0]!));
    return { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: { ...t, header: { ...t.header, initiator: r.initiator } }, signature_metadata: meta(book.signatures[0]!) };
  };
  it('accepts it, and says what it does', () => {
    const s = check(signingData(book));
    expect([s.kind, s.operations]).toEqual(['key book creation', [{ type: 'createKeyBook', url: `${ADI}/book-control`, publicKeyHash: asked.public_key_hash }]]);
  });
  it.each([
    ['another key', asked, { publicKeyHash: 'ee'.repeat(32) }, {}, 'transaction.body.publicKeyHash'],
    ['another book', asked, { url: `${ADI}/book-x` }, {}, 'transaction.body.url'],
    ['a book governed by the paying one too', asked, { authorities: [`${ADI}/book`] }, {}, 'transaction.body.authorities'],
    ['a field nobody asked for', asked, { pageCount: 2 }, {}, 'transaction.body'],
    ['another principal', asked, {}, { principal: 'acc://other.acme' }, 'transaction.header.principal'],
    ['an authority in the header', asked, {}, { authorities: [`${ADI}/book`] }, 'transaction.header.authorities'],
    ['a key page instead', asked, { type: 'createKeyPage' }, {}, 'transaction.body.type'],
  ])('refuses %s', (_n, op, body, header, where) => {
    expect(field(() => check(changed(body, header), op))).toBe(where);
  });
  it('refuses one asked for together with something else', () => {
    expect(field(() => verifySigningData(signingData(book), { adiUrl: ADI, governance: [asked, { type: 'add_key', public_key_hash: asked.public_key_hash }] }))).toBe('governance');
  });
});

describe('create_data_account under the control book, as each of its two signers sees it', () => {
  const asked = { type: 'create_data_account' as const, account_url: `${ADI}/control`, authorities: [`${ADI}/book-control`] };
  it('accepts it for both, and refuses it named under the paying book', () => {
    expect(field(() => verifySigningData(signingData(account), { adiUrl: ADI, governance: [asked] }))).toBe('accepted');
    const next = signingData(account, 1);
    expect(field(() => verifySigningData(next, { adiUrl: ADI, governance: [asked], transactionHash: /[0-9a-f]{64}/.exec(account.txid)![0] }, { existing: true }))).toBe('accepted');
    expect(field(() => verifySigningData(signingData(account), { adiUrl: ADI, governance: [{ ...asked, authorities: [`${ADI}/book`] }] }))).toBe('transaction.body.authorities');
  });
});
