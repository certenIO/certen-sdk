/**
 * The envelope of a Grant, judged by the shared cases of transaction-controls: byte copies of packages/core/fixtures/grant-delegation.v1.json (T-429), grant-pages.v1.json (T-449) and
 * docs/core/vectors/grant-signature.json, each pinned here. This package was written from the specification and imports none of the code that made them.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countGrantSigners, GRANT_ENVELOPE_NOT_VERIFIED, pageCountText, verifyGrantEnvelope, verifyPrincipalEnvelope } from '../src/index.js';
import { jcs } from '../src/agent-pack.js';

const load = (name: string, sha: string) => {
  const bytes = readFileSync(new URL(`./fixtures/grant-envelope/${name}`, import.meta.url));
  it(`${name} is the pinned copy`, () => expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return JSON.parse(bytes.toString('utf8')) as { cases: any[] };
};
const delegation = load('grant-delegation.v1.json', '60cdd7ec6e4b1ca036ee72f650a75739c1dd0813c80e2de81d4d6e186d719000');
const pages = load('grant-pages.v1.json', '455c4db7988b7a0b9e94a4d21d32f4ec1a2636cc873986a0f0cfb877b57e511d');
const direct = load('grant-signature.json', '172cae78bab79389ce80dd2465ad3fcd99f58950d8676d1a21555419046c4c3a');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const copy = (v: any): any => JSON.parse(JSON.stringify(v));

describe('the shared cases', () => {
  it('all of them are here', () => expect([delegation.cases.length, pages.cases.length, direct.cases.length]).toEqual([40, 17, 22]));
  for (const c of [...delegation.cases, ...pages.cases, ...direct.cases]) {
    it(`${c.id} ${c.title}`, () => {
      const r = verifyGrantEnvelope(copy(c.input));
      expect({ ok: r.ok, reason: r.ok ? undefined : r.reason }).toEqual({ ok: c.expect.ok, reason: c.expect.reason });
      if (r.ok) { expect(r.pages).toEqual(c.expect.pages); if (c.expect.counted) expect(r.counted).toEqual(c.expect.counted); }
      else if (c.expect.reason === 'threshold_not_met' && c.expect.detail) expect(r.detail).toBe(c.expect.detail);
    });
  }
});

describe('the registration of a subject and a mandate are signed by the same rule', () => {
  const key = generateKeyPairSync('ed25519');
  const publicKey = key.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const keyHash = createHash('sha256').update(Buffer.from(publicKey, 'hex')).digest('hex');
  const lp = (...parts: Array<string | Buffer>) => createHash('sha256').update(Buffer.concat(parts.flatMap((p) => { const n = Buffer.alloc(4); n.writeUInt32BE(Buffer.byteLength(p)); return [n, Buffer.from(p as string)]; }))).digest();
  const O = 'acc://harbor-mfg.acme/book', D = 'acc://officers.acme/book', S = 'acc://agent-7.harbor-mfg.acme';
  const page = (book: string, entries: object[], keyHashes: string[]) => ({ book, keyHashes, threshold: 1, version: 1, responseThreshold: 0, entries });
  const chain = { pages: { [`${O}/1`]: page(O, [{ delegate: D }], []), [`${D}/1`]: page(D, [{ keyHash }], [keyHash]), [`${S}/book/1`]: page(`${S}/book`, [{ keyHash: 'aa'.repeat(32) }], ['aa'.repeat(32)]) }, dataAccountAuthorities: [O] };
  const signed = (document: object, tag: string, delegators: string[]) => {
    const hash = lp(tag, jcs(document));
    return { payloadTag: tag, payloadHash: `0x${hash.toString('hex')}`, signatures: [{ alg: 'ed25519', page: `${D}/1`, publicKey, signature: sign(null, lp('certen:envelope-sig:v2', tag, hash, `${D}/1`, ...delegators), key.privateKey).toString('hex'), delegators }] };
  };
  it.each([
    ['certen:subject:v2', { schema: 'certen.subject/v2', adi: S, principal: { adi: 'acc://harbor-mfg.acme', keyBook: O } }, 'signer_not_principal', 'registration_hash_mismatch'],
    ['certen:mandate:v1', { schema: 'certen.mandate/v1', agent: { adi: S }, principal: { adi: 'acc://harbor-mfg.acme', keyBook: O } }, 'mandate_signer_not_principal', 'mandate_hash_mismatch'],
  ])('%s', (tag, document, stranger, other) => {
    const judge = (x: object) => verifyPrincipalEnvelope({ document, envelope: signed(document, tag, [`${O}/1`]), chain, subjectBooks: [`${S}/book`], ...x });
    expect(judge({})).toMatchObject({ ok: true, counted: [{ page: `${O}/1`, needed: 1, entries: 1, keys: 1 }] });
    expect(judge({ envelope: signed(document, tag, [`${D}/1`]) })).toMatchObject({ ok: false, reason: stranger });
    expect(judge({ document: { ...document, more: 1 } })).toMatchObject({ ok: false, reason: other });
    expect(judge({ document: { ...document, schema: 'certen.exception/v1' } })).toEqual({ ok: false, reason: 'document_malformed' });
  });
});

describe('what a reader and an issuer are told', () => {
  it('the count of direct signers names what the page asks for, its response threshold too', () => {
    const r = verifyGrantEnvelope(copy(pages.cases[2].input));
    expect(r.ok && r.counted.map((c) => [c.needed, c.entries, c.keys])).toEqual([[2, 2, 2]]);
  });

  it('what this cannot show is named: the pages are given, not read from the chain', () => {
    const r = verifyGrantEnvelope(copy(delegation.cases[0].input));
    expect(r.ok && r.notVerified).toEqual([...GRANT_ENVELOPE_NOT_VERIFIED]);
  });
  it('two entries with one key are counted as Accumulate counts them, and said', () => {
    const c = delegation.cases.find((x) => x.expect.ok && x.expect.counted?.[0].keys < x.expect.counted?.[0].entries);
    const r = verifyGrantEnvelope(copy(c.input));
    expect(r.ok && pageCountText(r.counted[0]!)).toMatch(/2 of 2 needed, 2 entries, 1 key$/);
  });
  it('the same count is had before anybody signs', () => {
    let asked = 0;
    for (const c of delegation.cases) {
      if (!c.expect.ok && c.expect.reason !== 'threshold_not_met') continue;
      if (!c.input.envelope.signatures.some((s: { delegators?: unknown }) => s.delegators)) continue;
      const signers = c.input.envelope.signatures.map((s: { page: string; publicKey: string; delegators?: string[] }) => ({ page: s.page, keyHash: createHash('sha256').update(Buffer.from(s.publicKey, 'hex')).digest('hex'), ...(s.delegators ? { delegators: s.delegators } : {}) }));
      const r = countGrantSigners({ signers, chain: c.input.chain, grantorBook: c.input.grant.grantor.keyBook, subjectAdi: c.input.grant.subject.adi, subjectBooks: c.input.subjectBooks });
      expect(r.ok, c.id).toBe(c.expect.ok);
      if (c.expect.counted) expect(r.counted, c.id).toEqual(c.expect.counted);
      asked++;
    }
    expect(asked).toBeGreaterThan(12);
  });
  it('nothing made up makes it throw', () => {
    for (const bad of [null, 7, 'x', [], {}, { pages: null }, { payloadTag: 1 }, { signatures: [null] }]) {
      for (const k of ['grant', 'envelope', 'chain', 'subjectBooks']) expect(verifyGrantEnvelope({ ...copy(delegation.cases[0].input), [k]: k === 'subjectBooks' && Array.isArray(bad) ? [7] : bad })).toMatchObject({ ok: false });
    }
  });
});
