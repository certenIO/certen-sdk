/**
 * Offline verification of the signature envelope of a Grant (`certen.grant/v1`): did enough of the grantor's officers sign it, as Accumulate counts them?
 *
 * Written from transaction-controls docs/core/GRANT.md (section 5, GR-13, GR-14, GR-42, GR-99, GR-100) and Accumulate's executor (internal/core/execute/v2/block:
 * sig_user.go, sig_common.go, sig_authority.go, transaction.go). It imports no CERTEN code.
 *
 * An officer signs on the grantor's key page itself, or through their own key book when the page names that book as a delegate: then the signature carries `delegators`,
 * the pages signed for, nearest first. Accumulate counts the ENTRIES of a page and never the keys, so one key behind two entries counts twice: `counted` shows both numbers.
 *
 * The key pages are GIVEN, as they stood when the Grant was written. Nothing here can say that they are the chain's: `notVerified` names it.
 */
import { ed25519 } from '@noble/curves/ed25519';
import { p256 } from '@noble/curves/nist';
import { sha256 } from '@noble/hashes/sha2';
import { jcs } from './agent-pack.js';

/** A key page as it stood when the Grant was written. The last three members are needed on every page that a delegate's signature touches; a `responseThreshold` that is given counts for every signer. */
export interface KeyPageState {
  book: string;
  keyHashes: string[];
  threshold: number;
  version?: number;
  responseThreshold?: number;
  entries?: Array<{ keyHash?: string; delegate?: string }>;
}
export interface KeyPages { pages: Record<string, KeyPageState>; dataAccountAuthorities: string[]; keyHashConvention?: 'accumulate' }

/** What counts on a page of the grantor's book: entries of the page, and the distinct keys behind them. */
export interface PageCount { page: string; needed: number; entries: number; keys: number }
export type SignerCountVerdict = { ok: true; pages: string[]; counted: PageCount[] } | { ok: false; reason: string; detail?: string; counted?: PageCount[] };
export type PrincipalEnvelopeVerdict = { ok: true; hash: string; pages: string[]; counted: PageCount[]; verified: string[]; notVerified: string[] } | { ok: false; reason: string; detail?: string };
export type GrantEnvelopeVerdict = { ok: true; grantHash: string; pages: string[]; counted: PageCount[]; verified: string[]; notVerified: string[] } | { ok: false; reason: string; detail?: string };
export interface GrantSigner { page: string; keyHash: string; delegators?: readonly string[] }

export const GRANT_ENVELOPE_NOT_VERIFIED = ['key_pages_are_the_chains', 'subject_books_are_the_chains', 'grant_profile', 'grant_is_the_head', 'entry_is_on_chain'] as const;

type Obj = Record<string, unknown>;
type No = { ok: false; reason: string; detail?: string };
const no = (reason: string, detail?: string): No => (detail === undefined ? { ok: false, reason } : { ok: false, reason, detail });
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o: Obj, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const isUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= 512 && /^acc:\/\/[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/.test(v);
const isHex = (v: unknown, chars?: number): v is string => typeof v === 'string' && /^([0-9a-f]{2})+$/.test(v) && (chars === undefined || v.length === chars);
const isCount = (v: unknown, least: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= least;
const bookOf = (page: unknown): string | null => (isUrl(page) ? /^(acc:\/\/[^/]+\/.+)\/[1-9][0-9]{0,4}$/.exec(page)?.[1] ?? null : null);
const bytesOf = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** the host of a URL is the ADI's own, or that of an ADI below it */
const belongsTo = (url: string, adi: string): boolean => { const [a, b] = [url, adi].map((u) => u.slice(6).split('/')[0]!); return a === b || a!.endsWith(`.${b}`); };

/** SHA-256 over every part with its length (4 bytes, big-endian) before it. */
function taggedHash(...parts: Array<string | Uint8Array>): Uint8Array {
  const h = sha256.create();
  for (const p of parts) {
    const b = typeof p === 'string' ? new TextEncoder().encode(p) : p;
    const n = new Uint8Array(4);
    new DataView(n.buffer).setUint32(0, b.length);
    h.update(n).update(b);
  }
  return h.digest();
}

/** Protocol limit of Accumulate, and the limits of one envelope (GR-46). */
const MOST_DELEGATORS = 20, MOST_SIGNATURES = 16, MOST_BYTES = 16_384;
/** The DER bytes before the point of a P-256 key: Accumulate stores and hashes such a key in this form. */
const SPKI = '3059301306072a8648ce3d020106082a8648ce3d03010703420004';

interface Sig { alg: string; page: string; publicKey: string; signature: string; delegators?: string[] }

function membersOf(o: Obj, needed: string[], allowed: string[], where: string): No | null {
  const unknown = Object.keys(o).find((k) => !needed.includes(k) && !allowed.includes(k));
  if (unknown !== undefined) return no('envelope_unknown_field', where);
  const missing = needed.find((k) => own(o, k) === undefined);
  return missing === undefined ? null : no('envelope_missing_field', `${where} ${missing}`);
}

function readEnvelope(v: unknown): { ok: true; tag: string; hash: string; signatures: Sig[] } | No {
  if (!isObj(v)) return no('envelope_malformed', 'not an object');
  const m = membersOf(v, ['payloadTag', 'payloadHash', 'signatures'], [], 'envelope');
  if (m) return m;
  const { payloadTag: tag, payloadHash: hash, signatures: sigs } = v;
  if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) return no('envelope_malformed', 'payloadTag');
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/.test(hash)) return no('envelope_malformed', 'payloadHash');
  if (!Array.isArray(sigs) || sigs.length === 0) return no('envelope_malformed', 'signatures');
  if (sigs.length > MOST_SIGNATURES) return no('envelope_too_large', 'signatures');
  for (const [i, s] of (sigs as unknown[]).entries()) {
    const at = `signature ${i}`;
    if (!isObj(s)) return no('envelope_malformed', at);
    const wrong = membersOf(s, ['alg', 'page', 'publicKey', 'signature'], ['delegators'], at);
    if (wrong) return wrong;
    if (typeof s.alg !== 'string' || !isUrl(s.page) || !isHex(s.publicKey) || !isHex(s.signature)) return no('envelope_malformed', at);
    const pk = s.publicKey;
    if (s.alg === 'ed25519' && (pk.length !== 64 || s.signature.length !== 128)) return no('envelope_malformed', at);
    if (s.alg === 'ecdsa-p256-sha256' && (s.signature.length !== 128 || !((pk.length === 130 && pk.startsWith('04')) || (pk.length === 182 && pk.startsWith(SPKI))))) return no('envelope_malformed', at);
    if ('delegators' in s) {
      const d = s.delegators;
      if (!Array.isArray(d) || d.length < 1 || d.length > MOST_DELEGATORS || bookOf(s.page) === null || !d.every((u) => bookOf(u) !== null)) return no('envelope_malformed', at);
    }
  }
  let text: string;
  try { text = jcs(v); } catch { return no('envelope_malformed', 'not canonical JSON'); }
  return new TextEncoder().encode(text).length > MOST_BYTES ? no('envelope_too_large', 'text') : { ok: true, tag, hash, signatures: sigs as Sig[] };
}

function pagesReadable(v: unknown): v is KeyPages {
  if (!isObj(v) || !isObj(v.pages) || !Array.isArray(v.dataAccountAuthorities) || !v.dataAccountAuthorities.every(isUrl)) return false;
  if (v.keyHashConvention !== undefined && v.keyHashConvention !== 'accumulate') return false;
  return Object.entries(v.pages).every(([url, p]) => isUrl(url) && isObj(p) && isUrl(p.book) && Array.isArray(p.keyHashes) && p.keyHashes.every((h) => isHex(h, 64)) && isCount(p.threshold, 1)
    && (p.responseThreshold === undefined || isCount(p.responseThreshold, 0)));
}

/** What a page has to reach. The signatures of an envelope are accepts only, so it is the larger of its two thresholds (transaction.go: no decision below the response threshold, then the accept threshold). */
const neededOn = (p: KeyPageState): number => Math.max(p.threshold, p.responseThreshold ?? 0);

/** A page's entries by key and by delegate, once it is given whole. */
function entriesOf(url: string, p: KeyPageState | undefined): { needed: number; keys: Map<string, number>; delegates: Map<string, number> } | No {
  // A page given without its entries says nothing about delegates: that is not "it has none".
  if (p === undefined || p.version === undefined || p.responseThreshold === undefined || p.entries === undefined) return no('delegation_snapshot_missing', url);
  const wrong = no('chain_snapshot_malformed', url);
  if (bookOf(url) !== p.book || !isCount(p.version, 1) || !Array.isArray(p.entries) || p.threshold > p.entries.length || p.responseThreshold > p.entries.length) return wrong;
  const keys = new Map<string, number>(), delegates = new Map<string, number>();
  for (const [i, e] of (p.entries as unknown[]).entries()) {
    if (!isObj(e) || Object.keys(e).some((k) => k !== 'keyHash' && k !== 'delegate') || (e.keyHash === undefined && e.delegate === undefined)) return wrong;
    if (e.keyHash !== undefined) { if (!isHex(e.keyHash, 64) || keys.has(e.keyHash)) return wrong; keys.set(e.keyHash, i); }
    // Accumulate keeps a delegate's name as it was written and compares it without regard to capitals (protocol/authority.go, pkg/url/url.go), so two that differ by those alone are one.
    if (e.delegate !== undefined) { if (typeof e.delegate !== 'string' || e.delegate === '' || delegates.has(e.delegate.toLowerCase())) return wrong; delegates.set(e.delegate.toLowerCase(), i); }
  }
  if (p.keyHashes.length !== keys.size || p.keyHashes.some((h) => !keys.has(h))) return wrong;
  return { needed: neededOn(p), keys, delegates };
}

interface Party { pages: KeyPages; grantorBook: string; subjectAdi: string; subjectBooks: string[] }
const ofSubject = (book: string, a: Party): boolean => a.subjectBooks.includes(book) || belongsTo(book, a.subjectAdi);
const subjectKeys = (a: Party): Set<string> => new Set(Object.values(a.pages.pages).filter((p) => ofSubject(p.book, a)).flatMap((p) => p.keyHashes));

/** What one page holds on one delegation path: which entries have signed, and with which keys. */
interface Collected { page: string; path: string[]; by: Map<number, Set<string>> }

/**
 * The count, signer by signer. `check` is asked after a signer's place on the pages is known (the signature itself is checked there).
 * A book votes when one of its pages has enough entries on one path. Its vote ends everything its pages had collected, on every path, and is one entry of the next page.
 */
function tally(a: Party, signers: Iterable<GrantSigner>, check: (i: number) => No | null = () => null): SignerCountVerdict {
  const given = (url: string): KeyPageState | undefined => own(a.pages.pages, url) as KeyPageState | undefined;
  const missing = a.subjectBooks.find((b) => !Object.values(a.pages.pages).some((p) => p.book === b));
  if (missing !== undefined) return no('delegation_snapshot_missing', missing);
  const banned = subjectKeys(a);
  let open: Collected[] = [];
  let voted: PageCount | null = null;
  let i = -1;
  for (const s of signers) {
    i++;
    const route = [s.page, ...(s.delegators ?? [])];
    if (banned.has(s.keyHash)) return no('grant_signed_by_subject');
    const theirs = route.find((u) => { const b = bookOf(u); return b !== null && ofSubject(b, a); });
    if (theirs !== undefined) return no('grant_signed_by_subject', theirs);
    if (bookOf(route.at(-1)) !== a.grantorBook) return no('signer_not_grantor');
    const whole = [];
    for (const u of route) { const e = entriesOf(u, given(u)); if ('ok' in e) return e; whole.push(e); }
    for (let k = 1; k < route.length; k++) if (!whole[k]!.delegates.has(bookOf(route[k - 1])!)) return no('delegation_not_on_page', `${bookOf(route[k - 1])} on ${route[k]}`);
    let entry = whole[0]!.keys.get(s.keyHash);
    if (entry === undefined) return s.delegators?.length ? no('delegated_signer_not_on_page', s.page) : no('signer_not_grantor');
    const refused = check(i);
    if (refused) return refused;
    // The signature is placed on its page; as long as that makes a book vote, the vote is placed on the page above.
    let keys = new Set([s.keyHash]);
    for (let k = 0; ; k++) {
      const page = route[k]!, path = route.slice(k + 1);
      let c = open.find((x) => x.page === page && x.path.length === path.length && x.path.every((u, n) => u === path[n]));
      if (!c) open.push((c = { page, path, by: new Map() }));
      c.by.set(entry, keys);
      keys = new Set([...c.by.values()].flatMap((x) => [...x]));
      if (c.by.size < whole[k]!.needed) break;
      open = open.filter((x) => bookOf(x.page) !== bookOf(page));
      if (path.length === 0) { voted ??= { page, needed: whole[k]!.needed, entries: c.by.size, keys: keys.size }; break; }
      entry = whole[k + 1]!.delegates.get(bookOf(page)!)!;
    }
  }
  if (voted) return { ok: true, pages: [voted.page], counted: [voted] };
  const so = open.map((c) => { const e = entriesOf(c.page, given(c.page)) as { needed: number }; return { top: c.path.length === 0, page: c.page, needed: e.needed, entries: c.by.size, keys: new Set([...c.by.values()].flatMap((x) => [...x])).size }; })
    .sort((x, y) => (x.page < y.page ? -1 : x.page > y.page ? 1 : 0));
  return { ...no('threshold_not_met', so.map((c) => `${c.page} ${c.entries} of ${c.needed}`).join(', ')), counted: so.filter((c) => c.top).map(({ top: _, ...c }) => c) };
}

function partyOf(a: { chain: unknown; grantorBook: string; subjectAdi: string; subjectBooks: unknown }): Party | No {
  if (!pagesReadable(a.chain) || !Array.isArray(a.subjectBooks) || !a.subjectBooks.every(isUrl)) return no('chain_snapshot_malformed');
  return { pages: a.chain, grantorBook: a.grantorBook, subjectAdi: a.subjectAdi, subjectBooks: a.subjectBooks as string[] };
}

/** Whether these signers would be enough, asked BEFORE anybody signs. Every page must be given with its entries. */
export function countGrantSigners(a: { signers: readonly GrantSigner[]; chain: unknown; grantorBook: string; subjectAdi: string; subjectBooks: unknown }): SignerCountVerdict {
  const p = partyOf(a);
  return 'ok' in p ? p : tally(p, a.signers);
}

/** "2 of 2 needed, 2 entries, 1 key": the count in words. */
export const pageCountText = (c: PageCount): string => `${c.page}: ${c.entries} of ${c.needed} needed, ${c.entries} ${c.entries === 1 ? 'entry' : 'entries'}, ${c.keys} ${c.keys === 1 ? 'key' : 'keys'}`;

/** SHA-256 over the Grant's canonical text, under its tag. */
export const grantHashOfDocument = (grant: unknown): string => `0x${hexOf(taggedHash('certen:grant:v1', jcs(grant)))}`;

function holds(e: { tag: string; hash: string }, s: Sig): boolean {
  const said = [e.tag, bytesOf(e.hash.slice(2)), s.page] as const;
  const digest = s.delegators ? taggedHash('certen:envelope-sig:v2', ...said, ...s.delegators) : taggedHash('certen:envelope-sig:v1', ...said);
  try {
    if (s.alg === 'ed25519') return ed25519.verify(bytesOf(s.signature), digest, bytesOf(s.publicKey), { zip215: false });
    return p256.verify(bytesOf(s.signature), sha256(digest), bytesOf(s.publicKey.slice(-130)), { prehash: false, lowS: false });
  } catch { return false; } // no point of the curve: nobody signed
}

const member = (d: Obj, k: string, m: string): unknown => { const o = own(d, k); return isObj(o) ? own(o, m) : undefined; };
/** The three documents an organisation signs with its own book, and whom each is about. The names of the refusals are those of the specification for each. */
const DOCUMENTS: Record<string, { tag: string; owner: string; about: (d: Obj) => unknown; names: Record<string, string> }> = {
  'certen.grant/v1': { tag: 'certen:grant:v1', owner: 'grantor', about: (d) => member(d, 'subject', 'adi'), names: {} },
  'certen.subject/v2': {
    tag: 'certen:subject:v2', owner: 'principal', about: (d) => own(d, 'adi'),
    names: { signer_not_grantor: 'signer_not_principal', grant_signed_by_subject: 'registration_signed_by_subject', grant_hash_mismatch: 'registration_hash_mismatch', grant_authority_includes_subject: 'registration_authority_includes_subject', grantor_not_authority: 'principal_not_authority' },
  },
  'certen.mandate/v1': {
    tag: 'certen:mandate:v1', owner: 'principal', about: (d) => member(d, 'agent', 'adi'),
    names: { signer_not_grantor: 'mandate_signer_not_principal', grant_signed_by_subject: 'mandate_signed_by_agent', grant_hash_mismatch: 'mandate_hash_mismatch', grant_authority_includes_subject: 'mandate_authority_includes_agent', grantor_not_authority: 'mandate_principal_not_authority' },
  },
};

/** Judges the envelope of a Grant against the key pages as they stood when it was written. Never throws; every refusal has a name. */
export function verifyGrantEnvelope(a: { grant: unknown; envelope: unknown; chain: unknown; subjectBooks: unknown }): GrantEnvelopeVerdict {
  if (!isObj(a.grant) || a.grant.schema !== 'certen.grant/v1') return no('grant_malformed');
  const r = verifyPrincipalEnvelope({ ...a, document: a.grant });
  if (!r.ok) return no(r.reason === 'document_malformed' ? 'grant_malformed' : r.reason, r.detail);
  return { ok: true, grantHash: r.hash, pages: r.pages, counted: r.counted, verified: r.verified, notVerified: [...GRANT_ENVELOPE_NOT_VERIFIED] };
}

/** The same for any of the three documents that an organisation signs with its own book: a Grant, the registration of a subject, a mandate. */
export function verifyPrincipalEnvelope(a: { document: unknown; envelope: unknown; chain: unknown; subjectBooks: unknown }): PrincipalEnvelopeVerdict {
  const d = a.document;
  const kind = isObj(d) && typeof d.schema === 'string' && Object.prototype.hasOwnProperty.call(DOCUMENTS, d.schema) ? DOCUMENTS[d.schema]! : null;
  if (!isObj(d) || kind === null) return no('document_malformed');
  const r = judge(kind.tag, member(d, kind.owner, 'keyBook'), kind.about(d), d, a);
  return r.ok ? r : no(kind.names[r.reason] ?? r.reason, r.detail);
}

function judge(tag: string, book: unknown, adi: unknown, document: Obj, a: { envelope: unknown; chain: unknown; subjectBooks: unknown }): PrincipalEnvelopeVerdict {
  if (!isUrl(book) || !isUrl(adi)) return no('document_malformed');
  let hash: string;
  try { hash = `0x${hexOf(taggedHash(tag, jcs(document)))}`; } catch { return no('document_malformed'); }
  const e = readEnvelope(a.envelope);
  if (!e.ok) return e;
  const p = partyOf({ chain: a.chain, grantorBook: book, subjectAdi: adi, subjectBooks: a.subjectBooks });
  if ('ok' in p) return p;
  if (e.tag !== tag) return no('payload_tag_mismatch');
  if (e.hash !== hash) return no('grant_hash_mismatch');
  if (p.pages.dataAccountAuthorities.some((b) => ofSubject(b, p))) return no('grant_authority_includes_subject');
  if (!p.pages.dataAccountAuthorities.includes(book)) return no('grantor_not_authority');

  const keyHash = (s: Sig): string => hexOf(sha256(bytesOf(s.publicKey)));
  const usable = (s: Sig): No | null => {
    if (s.alg !== 'ed25519' && s.alg !== 'ecdsa-p256-sha256') return no('signature_alg_unsupported');
    return p.pages.keyHashConvention === 'accumulate' && s.alg !== 'ed25519' && s.publicKey.length !== 182 ? no('signer_key_form_invalid') : null;
  };
  const good = (r: { pages: string[]; counted: PageCount[] }): PrincipalEnvelopeVerdict => ({
    ok: true, hash, pages: r.pages, counted: r.counted, verified: ['document_hash', 'envelope_signatures', 'officers_counted_as_accumulate_counts'], notVerified: ['key_pages_are_the_chains', 'subject_books_are_the_chains', 'document_profile', 'document_is_the_newest', 'entry_is_on_chain'],
  });

  if (e.signatures.some((s) => s.delegators)) {
    let unusable: No | null = null;
    // One after the other, as they are counted: the first thing that is wrong is the one that is named.
    const signers = function* (): Generator<GrantSigner> { for (const s of e.signatures) { if ((unusable = usable(s))) return; yield { page: s.page, keyHash: keyHash(s), ...(s.delegators ? { delegators: s.delegators } : {}) }; } };
    const r = tally(p, signers(), (i) => (holds(e, e.signatures[i]!) ? null : no('signature_invalid')));
    if (unusable) return unusable;
    return r.ok ? good(r) : no(r.reason, r.detail);
  }

  // No delegate anywhere: the pages may be given without their entries, and each key on a page is one entry of it.
  const banned = subjectKeys(p);
  const signed = new Map<string, Set<string>>();
  for (const s of e.signatures) {
    const u = usable(s);
    if (u) return u;
    const k = keyHash(s), page = own(p.pages.pages, s.page) as KeyPageState | undefined;
    if (banned.has(k)) return no('grant_signed_by_subject');
    if (page?.book !== book || !page.keyHashes.includes(k)) return no('signer_not_grantor');
    if (!holds(e, s)) return no('signature_invalid');
    signed.set(s.page, (signed.get(s.page) ?? new Set()).add(k));
  }
  const counted = [...signed].map(([page, k]) => ({ page, needed: neededOn(p.pages.pages[page]!), entries: k.size, keys: k.size })).filter((c) => c.entries >= c.needed).sort((x, y) => (x.page < y.page ? -1 : 1));
  return counted.length ? good({ pages: counted.map((c) => c.page), counted }) : no('threshold_not_met');
}
