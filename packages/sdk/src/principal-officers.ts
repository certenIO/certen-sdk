/**
 * Several officers sign one entry of their organisation (T-429): a Grant, the registration of a subject, a mandate.
 *
 * An officer signs with a key on the organisation's own page, or with a key of a book that the page names as a delegate. The second kind of signature carries `delegators`, the pages signed for, nearest
 * first, and is made over them (transaction-controls docs/core/GRANT.md, section 5). Accumulate counts the entries of a page and not the keys, so one key behind two entries counts twice: `words` says so.
 *
 * Every reader of before this form refuses such an envelope, and with it EVERY Grant in the same account. So it is written only on the caller's word (`acceptDelegated`), each time.
 */
import { CertenError } from './errors.js';
import { bytesToHex, hexToBytes, utf8 } from './bytes.js';
import { sha256 } from './sha256.js';
import { accumulateNode, pageOf, type AccumulateAccount, type AccumulateNode } from './kernel/node.js';
import { DEFAULT_ACCUMULATE_RPC } from './defaults.js';
import { entriesOf } from './kernel/control.js';
import { loadVerifier } from './signing-check.js';
import { canonicalJson, ENTRY_TAGS, envelopeDigestHex, PRINCIPAL_ENTRY_MALFORMED, PRINCIPAL_PAGE_INVALID, PRINCIPAL_WRITE_UNSIGNED, principalBookOf, principalDocument, taggedPreimage, type PrincipalEntryKind, type PrincipalSigner } from './principal-entries.js';

/** A signature of a delegate, and no word that every reader is new enough for it. */
export const PRINCIPAL_DELEGATION_UNCONFIRMED = 'PRINCIPAL_DELEGATION_UNCONFIRMED';
/** The signatures do not carry the entry; `details` has the reason, and what was counted. */
export const PRINCIPAL_OFFICERS_REFUSED = 'PRINCIPAL_OFFICERS_REFUSED';
/** What cannot be read is not judged. */
export const PRINCIPAL_PAGES_UNREADABLE = 'PRINCIPAL_PAGES_UNREADABLE';

export const DELEGATION_STATEMENT = 'Every program that reads this account must know signatures of delegates (CERTEN release 5: gateway, policy signer, Console, certen-approve and @certen.io/proof-verify 0.9.0 or later). '
  + 'An older one refuses the WHOLE account, with every Grant in it, and an entry on Accumulate cannot be taken back.';

export interface EntrySignature { alg: string; page: string; publicKey: string; signature: string; /** The pages signed for as a delegate, nearest first; the last is a page of the organisation's book. */ delegators?: string[] }
/** Who has signed or would sign: a signature, or as much of it as is known before it is made. */
export type EntrySigner = Pick<EntrySignature, 'page' | 'publicKey' | 'delegators'>;
/** The signatures of the envelope (exactly these, the writer's own is not added), the Accumulate node that the key pages are read from (by default the public Kermit node), and the word that a delegate's signature needs. */
export interface PagesFrom { accumulateRpc?: string; fetch?: typeof fetch }
export interface EntryOfficers extends PagesFrom { signatures: EntrySignature[]; acceptDelegated?: boolean }
const nodeOf = (o: PagesFrom): AccumulateNode => accumulateNode(o.accumulateRpc ?? DEFAULT_ACCUMULATE_RPC, o.fetch ? { fetch: o.fetch } : {});
export interface OfficerCount { ok: boolean; reason?: string; detail?: string; /** On the organisation's own pages: how many of their entries count, and how many keys are behind them. */ counted: Array<{ page: string; needed: number; entries: number; keys: number }>; /** The same as one line for a person. */ words: string }

const PAGE = /^acc:\/\/[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+\/[1-9][0-9]{0,4}$/;
const bookOf = (page: string): string => page.slice(0, page.lastIndexOf('/'));
const refuse = (code: string, message: string, details?: unknown): never => { throw new CertenError(message, 0, code, details === undefined ? undefined : { details }); };

function pathOf(page: unknown, delegators: unknown): { page: string; delegators?: string[] } {
  const all = [page, ...(delegators === undefined ? [] : Array.isArray(delegators) && delegators.length > 0 ? delegators as unknown[] : [null])].map((u) => (typeof u === 'string' ? u.toLowerCase() : ''));
  if (all.length > 21 || !all.every((u) => PAGE.test(u))) refuse(PRINCIPAL_PAGE_INVALID, 'a signer needs its key page, and as a delegate the 1 to 20 key pages signed for, nearest first');
  return { page: all[0]!, ...(all.length > 1 ? { delegators: all.slice(1) } : {}) };
}

/** What a delegate signs: SHA-256(lp("certen:envelope-sig:v2") || lp(tag) || lp(hash bytes) || lp(page) || lp(each page signed for)), as hex. */
export function delegatedEnvelopeDigestHex(payloadTag: string, payloadHash: string, page: string, delegators: readonly string[]): string {
  if (!/^0x[0-9a-f]{64}$/.test(payloadHash)) refuse(PRINCIPAL_ENTRY_MALFORMED, 'payloadHash must be 0x + 64 lowercase hex');
  return bytesToHex(sha256(taggedPreimage(ENTRY_TAGS.delegatedEnvelopeSig, [utf8(payloadTag), hexToBytes(payloadHash.slice(2)), utf8(page), ...delegators.map(utf8)])));
}

/** One officer's signature of a document. Nothing is sent. The document is judged first, as it is before it is written. */
export function signEntryAsOfficer(a: { kind: PrincipalEntryKind; document: unknown; page: string; delegators?: readonly string[]; signer: PrincipalSigner }): EntrySignature {
  const at = pathOf(a.page, a.delegators);
  const top = at.delegators?.at(-1) ?? at.page;
  const { tag, hash } = principalDocument(a.kind, top.split('/').slice(0, 3).join('/'), top, a.document);
  if (!/^[0-9a-f]{64}$/.test(String(a.signer?.publicKey ?? ''))) refuse(PRINCIPAL_ENTRY_MALFORMED, 'the signer\'s public key must be 32 bytes of lowercase hex (ed25519)');
  const digest = at.delegators ? delegatedEnvelopeDigestHex(tag, hash, at.page, at.delegators) : envelopeDigestHex(tag, hash, at.page);
  const signature = String(a.signer.sign(digest)).replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signature)) refuse(PRINCIPAL_WRITE_UNSIGNED, 'the signer returned no 64-byte signature');
  return { alg: 'ed25519', page: at.page, publicKey: a.signer.publicKey, signature, ...(at.delegators ? { delegators: at.delegators } : {}) };
}

const hostOf = (url: string): string => url.slice('acc://'.length).split('/')[0]!;
/**
 * A book of the subject: of its own ADI or one below it. The ADI of an enrolled agent also carries the book of its organisation, as overseer; that one is the organisation's. Every reader of a Grant takes
 * the same books (transaction-controls packages/core/src/reader.ts `ownBooks`), so what is refused here is what they would refuse.
 */
const isBookOf = (book: string, adi: string): boolean => hostOf(book) === hostOf(adi) || hostOf(book).endsWith(`.${hostOf(adi)}`);

/**
 * The authorities of an account that count: a disabled one does for no reader (transaction-controls provision/src/dax4/world-read.ts, the signer's node-source.ts). Where the authority of the whole account
 * is switched off, the node client marks every one, and they stay, as those readers take them.
 */
const enabled = (a: AccumulateAccount): string[] => a.authorities!.filter((x) => a.authDisabled === true || x.disabled !== true).map((x) => String(x.url ?? ''));

/** The key pages that these signers name and those of the subject, as the node gives them now, and who holds the account that is written to. */
async function pagesNow(node: AccumulateNode, signers: readonly EntrySigner[], book: string, subject: string, account: string) {
  const unread = (what: string): never => refuse(PRINCIPAL_PAGES_UNREADABLE, `The Accumulate node ${node.host} does not show ${what}, so it is not known whether these signatures are enough. Nothing was signed or sent.`);
  const who = await node.account(subject);
  if (who === null || !Array.isArray(who.authorities) || who.authorities.length === 0) return unread(`who holds ${subject}`);
  const subjectBooks = [...new Set(enabled(who).map((u) => u.toLowerCase()))].filter((b) => isBookOf(b, subject));
  const wanted = new Set(signers.flatMap((s) => [s.page, ...(s.delegators ?? [])]));
  for (const b of subjectBooks) {
    const n = (await node.account(b))?.pageCount;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > 100) return unread(`the pages of ${b}`);
    for (let i = 1; i <= n; i++) wanted.add(`${b}/${i}`);
  }
  const pages: Record<string, unknown> = {};
  for (const url of wanted) {
    const a = await node.account(url);
    if (a?.type !== 'keyPage') return unread(`${url} as a key page`);
    const p = pageOf(url, a);
    // `need` is the larger of the two thresholds, which is what a page has to reach.
    pages[url] = { book: bookOf(url), keyHashes: p.keys, threshold: p.need, version: p.version, responseThreshold: 0, entries: entriesOf(p).map((e) => ({ ...(e.key !== undefined ? { keyHash: e.key } : {}), ...(e.delegate !== undefined ? { delegate: e.delegate } : {}) })) };
  }
  const there = await node.account(account);
  if (there !== null && !Array.isArray(there.authorities)) return unread(`who holds ${account}`);
  // An account that is not there is made with the organisation's book as its only authority. The names are passed on as the node gives them: readers refuse an account whose book is spelt with a capital.
  return { chain: { pages, dataAccountAuthorities: there === null ? [book] : enabled(there), keyHashConvention: 'accumulate' as const }, subjectBooks };
}

const subjectOf = (kind: PrincipalEntryKind, d: Record<string, unknown>): string => String(kind === 'registration' ? d.adi : (d[kind === 'grant' ? 'subject' : 'agent'] as { adi?: unknown }).adi);

/** Whether these signers would be enough, on the key pages as they are now. For showing it before anybody signs: it judges no signature. */
export async function countEntrySigners(a: PagesFrom & { kind: PrincipalEntryKind; document: unknown; signers: readonly EntrySigner[] }): Promise<OfficerCount> {
  const v = await loadVerifier();
  const signers = a.signers.map((s) => ({ ...pathOf(s.page, s.delegators), publicKey: s.publicKey }));
  const book = String(principalBookOf(a.kind, (a.document ?? {}) as Record<string, unknown>) ?? '');
  const { d, account } = principalDocument(a.kind, book.split('/').slice(0, 3).join('/'), `${book}/1`, a.document);
  const { chain, subjectBooks } = await pagesNow(nodeOf(a), signers, book, subjectOf(a.kind, d), account);
  const r = v.countGrantSigners({ signers: signers.map((s) => ({ page: s.page, keyHash: bytesToHex(sha256(hexToBytes(s.publicKey))), ...(s.delegators ? { delegators: s.delegators } : {}) })), chain, grantorBook: book, subjectAdi: subjectOf(a.kind, d), subjectBooks });
  const counted = r.counted ?? [];
  const words = counted.length > 0 ? counted.map(v.pageCountText).join('; ') : r.ok ? '' : `${r.reason}${r.detail ? ` (${r.detail})` : ''}`;
  return r.ok ? { ok: true, counted, words } : { ok: false, reason: r.reason, ...(r.detail ? { detail: r.detail } : {}), counted, words };
}

/**
 * The envelope of these signatures, once they are shown to be enough: each signature is checked, and all are counted on the key pages as the node gives them now. Refused: a delegate's signature without the
 * caller's word, a signature that is not over this document, and too few.
 */
export async function officersEnvelope(o: EntryOfficers, a: { kind: PrincipalEntryKind; document: Record<string, unknown>; book: string; tag: string; hash: string; account: string }): Promise<{ envelope: string; count: OfficerCount }> {
  const signatures = o.signatures.map((s) => ({ alg: s.alg, publicKey: s.publicKey, signature: s.signature, ...pathOf(s.page, s.delegators) }));
  if (signatures.length === 0) refuse(PRINCIPAL_OFFICERS_REFUSED, 'Nobody has signed this entry. Nothing was signed or sent.');
  if (signatures.some((s) => s.delegators) && o.acceptDelegated !== true) refuse(PRINCIPAL_DELEGATION_UNCONFIRMED, `This entry is signed by a delegate. ${DELEGATION_STATEMENT} Say that you know it (acceptDelegated: true). Nothing was signed or sent.`);
  const v = await loadVerifier();
  const envelope = { payloadTag: a.tag, payloadHash: a.hash, signatures };
  const { chain, subjectBooks } = await pagesNow(nodeOf(o), signatures, a.book, subjectOf(a.kind, a.document), a.account);
  const r = v.verifyPrincipalEnvelope({ document: a.document, envelope, chain, subjectBooks });
  if (!r.ok) return refuse(PRINCIPAL_OFFICERS_REFUSED, `These signatures do not carry the ${a.kind}: ${r.reason}${r.detail ? ` (${r.detail})` : ''}. Nothing was signed or sent.`, { reason: r.reason, ...(r.detail ? { detail: r.detail } : {}) });
  return { envelope: canonicalJson(envelope), count: { ok: true, counted: r.counted, words: r.counted.map(v.pageCountText).join('; ') } };
}
