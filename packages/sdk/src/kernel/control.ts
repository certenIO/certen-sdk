/**
 * Two key books for a kernel account: one that pays, one that controls.
 *
 * Whoever can write the control account can change the verifiers of the kernel account and so take it. Nobody can rescue the account when its control
 * keys are lost. So the control account has a key book of its own, with keys the customer names, none of which can pay, and with at least one key
 * more than it needs. The gateway refuses to order a kernel account that breaks one of these rules; this module sees it before anything is signed.
 *
 * What Accumulate does (accumulate v1.4.6, internal/core/execute/v2/chain): `CreateKeyBook` gives a book with one key, governed by itself; the other
 * keys follow with one `UpdateKeyPage` signed by the first. `CreateDataAccount` with a named authority, and `UpdateAccountAuth` with a new one, run only
 * when that book has signed too (`additionalAuthorities.TransactionIsReady`). Removing an authority needs the signature of every authority there is.
 */
import { hexToBytes, bytesToHex } from '../bytes.js';
import { sha256 } from '../sha256.js';
import { kernelFail, kernelUrlProblem } from './wire.js';

/** No control keys were named. */
export const KERNEL_CONTROL_KEYS_MISSING = 'KERNEL_CONTROL_KEYS_MISSING';
/** One lost key would be enough to lose the account: fewer than threshold + 1 keys. */
export const KERNEL_CONTROL_KEYS_TOO_FEW = 'KERNEL_CONTROL_KEYS_TOO_FEW';
/** The control account and the payment account can be signed for by one key book. */
export const KERNEL_CONTROL_BOOK_SHARED = 'KERNEL_CONTROL_BOOK_SHARED';
/** One key can sign for both accounts. */
export const KERNEL_CONTROL_KEY_SHARED = 'KERNEL_CONTROL_KEY_SHARED';
/** A key of CERTEN's sponsor can sign for one of the accounts. */
export const KERNEL_SPONSOR_KEY = 'KERNEL_SPONSOR_KEY';
/** Which keys are the sponsor's is not known, so that rule cannot be checked. */
export const KERNEL_SPONSOR_KEYS_UNKNOWN = 'KERNEL_SPONSOR_KEYS_UNKNOWN';
/** Not enough of the named keys are here to sign for the control book. */
export const KERNEL_CONTROL_SIGNERS_MISSING = 'KERNEL_CONTROL_SIGNERS_MISSING';
/** A book with this name is there and holds other keys than those named. */
export const KERNEL_CONTROL_BOOK_DIFFERS = 'KERNEL_CONTROL_BOOK_DIFFERS';
/** A step was signed and is not in a block yet, or waits for further signatures. The same call goes on from there. */
export const KERNEL_SETUP_WAITING = 'KERNEL_SETUP_WAITING';

export const KERNEL_CONTROL_BOOK_NAME = 'control-book';

export interface KernelControlPlan {
  book: string;
  page: string;
  /** SHA-256 of each named public key, in the order named. */
  keyHashes: string[];
  threshold: number;
}

/** Signs with one key. Keys kept elsewhere sign too: `sign` may take its time. */
export interface KernelSigner {
  publicKey: string;
  sign(hashHex: string): string | Promise<string>;
}

export const keyHashOf = (publicKey: string): string => bytesToHex(sha256(hexToBytes(publicKey)));

const MAKE_KEYS = 'Make at least 2 new keys, one more than must sign (`certen keys generate --name control-1`, or ed25519Signer() in the SDK), keep them in different places, and name their public keys.';
export const WHY_TWO_BOOKS = 'A kernel account needs a second key book for its control account, because whoever can pay must not be able to take the account, and nobody can rescue it when its control keys are lost.';

/** The control book as it will be. Refuses, before anything is asked or signed, what no kernel account may have. */
export function planKernelControl(p: { identity: string; paymentBook: string; controlKeys?: readonly string[]; controlThreshold?: number; controlBook?: string }): KernelControlPlan {
  const given = p.controlKeys ?? [];
  if (given.length === 0) kernelFail(KERNEL_CONTROL_KEYS_MISSING, `${WHY_TWO_BOOKS} ${MAKE_KEYS}`);
  const keys = given.map((k) => String(k).trim().toLowerCase().replace(/^0x/, ''));
  const wrong = keys.find((k) => !/^[0-9a-f]{64}$/.test(k));
  if (wrong !== undefined) kernelFail(KERNEL_CONTROL_KEYS_MISSING, `${JSON.stringify(wrong.slice(0, 12))}... is not the public key of a control key (64 hex digits). ${MAKE_KEYS}`);
  const threshold = p.controlThreshold ?? 1;
  if (!Number.isSafeInteger(threshold) || threshold < 1) kernelFail(KERNEL_CONTROL_KEYS_TOO_FEW, `the control threshold must be a whole number of at least 1, not ${String(threshold)}`);
  const distinct = new Set(keys);
  if (distinct.size !== keys.length) kernelFail(KERNEL_CONTROL_KEYS_TOO_FEW, 'the same control key is named twice; a copy of a key is no spare key');
  if (keys.length < threshold + 1) {
    kernelFail(KERNEL_CONTROL_KEYS_TOO_FEW, `${threshold} of ${keys.length} control keys must sign, so one lost key would lose the kernel account for good. Name at least ${threshold + 1} keys, or lower the threshold.`);
  }
  const name = p.controlBook ?? KERNEL_CONTROL_BOOK_NAME;
  const book = (name.startsWith('acc://') ? name : `${p.identity}/${name}`).toLowerCase();
  const problem = kernelUrlProblem(book) ?? (book.startsWith(`${p.identity}/`) && !book.slice(p.identity.length + 1).includes('/') ? null : `it must be a direct child of ${p.identity}`);
  if (problem) kernelFail(KERNEL_CONTROL_BOOK_DIFFERS, `the control book ${JSON.stringify(book)} cannot be made: ${problem}`);
  if (book === p.paymentBook) kernelFail(KERNEL_CONTROL_BOOK_SHARED, `${book} is the key book that pays. ${WHY_TWO_BOOKS} Give it another name.`);
  return { book, page: `${book}/1`, keyHashes: keys.map(keyHashOf), threshold };
}

// ── who can sign ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ControlPage { url: string; need: number; keys: string[]; delegates: string[]; credits: number }
/** Everything that can sign for an account: its key books, those that govern them, and those that stand on their pages. */
export interface Signers { books: Set<string>; pages: ControlPage[] }

/** The rules between the two sides, for books that are there and for books that are only planned. Null: all are kept. `own`: the books the control account names itself. */
export function kernelControlProblem(pays: Signers, controls: Signers, own: readonly string[], sponsorKeyHashes: readonly string[]): { code: string; message: string } | null {
  const sponsored = [...pays.pages, ...controls.pages].find((p) => p.keys.some((k) => sponsorKeyHashes.includes(k)));
  if (sponsored) {
    return { code: KERNEL_SPONSOR_KEY, message: `${sponsored.url} holds a sponsor key of CERTEN, which could move what the kernel account holds. Wait until the identity is active, or put a key of your own there and remove that one.` };
  }
  const book = [...pays.books].find((b) => controls.books.has(b));
  if (book) return { code: KERNEL_CONTROL_BOOK_SHARED, message: `${book} can sign for the payment account and for the control account. ${WHY_TWO_BOOKS}` };
  for (const p of pays.pages) {
    const c = controls.pages.find((x) => x.keys.some((k) => p.keys.includes(k)));
    if (c) return { code: KERNEL_CONTROL_KEY_SHARED, message: `One key stands on ${p.url}, for payments, and on ${c.url}, for control, so whoever holds it can pay and can also take the kernel account. Name another control key.` };
  }
  const tight = own.find((b) => !controls.pages.some((p) => p.url.startsWith(`${b}/`) && p.keys.length + p.delegates.length > p.need));
  if (tight) return { code: KERNEL_CONTROL_KEYS_TOO_FEW, message: `One lost key would be enough to lose ${tight}, and with it the kernel account, for good. Put one more key on its page, held somewhere else.` };
  return null;
}

export const plannedSigners = (c: KernelControlPlan): Signers => ({ books: new Set([c.book]), pages: [{ url: c.page, need: c.threshold, keys: c.keyHashes, delegates: [], credits: 0 }] });
