/**
 * Kernel payments opened with `POST /v1/transaction` and `execution: "kernel"`: what must hold before one is signed.
 *
 * The gateway builds the entry, so the entry is read back here from its bytes and compared, call by call, with what the request asks for.
 * Nothing the gateway says about the entry is used. `checkKernelSigningData` then ties the entry to the transaction hash.
 */
import { KERNEL_ERROR_CODES, KERNEL_INDEX_MAGIC, KERNEL_KIND_EXECUTE, KERNEL_MEMO, KERNEL_WARM_UP_ITEM, encodeKernelHeader, isZero32, kernelHeaderAuthoritiesProblem, kernelFail, kernelTxHash, type Hex } from './wire.js';
import { KERNEL_DEFAULT_CHECK_RETURN, KERNEL_DEFAULT_MIN_GAS, decodeKernelIntent, type KernelIntent } from './build.js';

import type { KernelMidnightPayment } from './midnight.js';
import { claimsText, readClaims, type KernelClaims } from './claims.js';
import { KERNEL_ORDER_TEXT, kernelOrderOf, kernelOrderProblem, type KernelLegOrder } from './order.js';

type Rec = Record<string, unknown>;
const HEADER_FIELDS = new Set(['principal', 'initiator', 'memo', 'metadata', 'authorities']);
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const lc = (v: unknown): string => String(v ?? '').toLowerCase();

/**
 * Check the gateway's signing data for a kernel intent beyond the generic data-write check: the header names only fields 1 to 4 and
 * the further approvers asked for (`authorities`; 'any' for a transaction that somebody else opened, whose text names them), the body
 * is a non-scratch WriteData, the transaction hash recomputed from those bytes equals `expectedTxHash`, and the header is not exactly 64 bytes.
 * Accumulate would run a transaction with such a header, and no light client proves one (STATEMENTS I-2, B-3.9): the payment could be signed and
 * would never run. Principal and initiator alone are that long for every account URL of 29 characters. The gateway then adds the memo of kernel intents.
 */
export function checkKernelSigningData(signingData: unknown, intent: KernelIntent, expectedTxHash: string, authorities: readonly string[] | 'any' = []): { memo?: string; writeToState: boolean; txHash: Hex } {
  const sd = isRec(signingData) ? signingData : {};
  const tx = isRec(sd.transaction) ? sd.transaction : kernelFail(KERNEL_ERROR_CODES.signing, 'signing data has no transaction');
  const header = isRec(tx.header) ? tx.header : kernelFail(KERNEL_ERROR_CODES.signing, 'transaction has no header');
  const body = isRec(tx.body) ? tx.body : kernelFail(KERNEL_ERROR_CODES.signing, 'transaction has no body');
  const extra = Object.keys(header).filter((k) => !HEADER_FIELDS.has(k) && header[k] !== undefined && header[k] !== null);
  if (extra.length) kernelFail(KERNEL_ERROR_CODES.header, `the gateway's transaction header carries ${extra.join(', ')}; a kernel intent carries none (D-2)`, { rule: 'D-2', fields: extra });
  const books = header.authorities === undefined || header.authorities === null || (Array.isArray(header.authorities) && header.authorities.length === 0) ? [] : header.authorities as string[];
  if (books.length || !Array.isArray(books)) {
    const problem = kernelHeaderAuthoritiesProblem(books);
    if (problem) kernelFail(KERNEL_ERROR_CODES.header, `${problem} (STATEMENTS 20.4)`, { rule: 'D-2', fields: ['authorities'] });
  }
  if (authorities !== 'any') {
    const names = (l: readonly string[]) => JSON.stringify(l.map((b) => lc(b).replace(/\/+$/, '')).sort());
    if (names(books) !== names(authorities)) {
      kernelFail(KERNEL_ERROR_CODES.header, `the gateway's transaction header carries authorities ${books.join(', ') || '(none)'}; ${authorities.length ? `asked for were ${authorities.join(', ')}` : 'none were asked for'}${authorities.some((b) => !names(books).includes(names([b]).slice(1, -1))) ? '. It would run without an approval that was asked for' : ''}`, { rule: 'D-2', fields: ['authorities'] });
    }
  }
  if (body.type !== 'writeData') kernelFail(KERNEL_ERROR_CODES.signing, `the transaction is ${String(body.type)}, not writeData (D-1)`);
  if (body.scratch === true) kernelFail(KERNEL_ERROR_CODES.signing, 'the transaction writes a scratch entry (D-1)');
  const writeToState = body.writeToState === true;
  const memo = typeof header.memo === 'string' && header.memo ? header.memo : undefined;
  const metadata = typeof header.metadata === 'string' && header.metadata ? header.metadata : undefined;
  const asked = intent.header?.metadata ? lc(intent.header.metadata).replace(/^0x/, '') : undefined, there = metadata ? lc(metadata).replace(/^0x/, '') : undefined;
  if (asked !== there) {
    kernelFail(KERNEL_ERROR_CODES.signing, `refusing to sign: the header's metadata (the order of the legs, what is claimed) is ${there ?? 'not there'}, and this intent has ${asked ?? 'none'}`, { rule: 'metadata', field: 'transaction.header.metadata' });
  }
  const initiator = typeof header.initiator === 'string' ? header.initiator : undefined;
  const headerBytes = encodeKernelHeader({
    principal: String(header.principal ?? ''),
    ...(initiator ? { initiator: initiator.startsWith('0x') ? initiator : '0x' + initiator } : {}),
    ...(memo ? { memo } : {}),
    ...(metadata ? { metadata: metadata.startsWith('0x') ? metadata : '0x' + metadata } : {}),
    ...(books.length ? { authorities: books } : {}),
  });
  const txHash = kernelTxHash(headerBytes, intent.entryHash, writeToState);
  if (txHash.slice(2) !== String(expectedTxHash).toLowerCase().replace(/^0x/, '')) {
    kernelFail(KERNEL_ERROR_CODES.signing, 'the transaction does not hash, from a kernel header and the entry built here, to the hash returned: it carries something a kernel intent does not');
  }
  if (headerBytes.length === 64) {
    kernelFail(KERNEL_ERROR_CODES.header, `refusing to sign: the header of the transaction has exactly 64 bytes, and no light client can prove a transaction with such a header, so it would never run. Nothing was signed. The gateway needs an update: a newer one adds the memo ${KERNEL_MEMO} here.`, { rule: 'I-2', field: 'transaction.header', bytes: 64 });
  }
  return { ...(memo ? { memo } : {}), writeToState, txHash };
}

const INDEX_START = [...KERNEL_INDEX_MAGIC].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const WARM_UP = [...KERNEL_WARM_UP_ITEM].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

/** What a transaction writes to a data account of a kernel, as far as it can be read from its own bytes. */
export interface KernelEntryRead {
  /** The entry that the set-up writes first, which pays nothing and changes nothing. */
  warmUp?: true;
  /** The entry, read whole. */
  intent?: KernelIntent;
  /** Why the entry could not be read whole. */
  unreadable?: Error;
}

/**
 * Read the kernel entry of a transaction from the transaction itself: the account it is written to, the items and the header. What the gateway says
 * beside it (`signing_data.kernel`) is not looked at. Null: the transaction writes no kernel entry. An entry whose first item only begins as an index
 * does is one, `unreadable`; so nobody takes it for something else.
 */
export function readKernelEntry(signingData: unknown): KernelEntryRead | null {
  const tx = isRec(signingData) && isRec(signingData.transaction) ? signingData.transaction : {};
  const body = isRec(tx.body) ? tx.body : {};
  const items = isRec(body.entry) && Array.isArray(body.entry.data) ? body.entry.data.map((h) => lc(h).replace(/^0x/, '')) : [];
  if (body.type !== 'writeData' || !items.length) return null;
  if (items.length === 1 && items[0] === WARM_UP) return { warmUp: true };
  if (!items[0]!.startsWith(INDEX_START)) return null;
  const header = isRec(tx.header) ? tx.header : {};
  const metadata = typeof header.metadata === 'string' && header.metadata ? `0x${lc(header.metadata).replace(/^0x/, '')}` : undefined;
  try {
    const { metadata: _, ...rest } = header;
    return { intent: decodeKernelIntent({
      account: String(header.principal ?? ''), items: items.map((i) => `0x${i}`), header: { ...rest, ...(metadata ? { metadata } : {}) }, writeToState: body.writeToState === true,
    }) };
  } catch (e) {
    return { unreadable: e instanceof Error ? e : new Error(String(e)) };
  }
}

/** One chain of a kernel payment as the request asks for it: its calls run together, in this order. */
export interface KernelPaymentChain {
  chainId: number;
  /** The kernel named by the request (`fromAddress`), if it names one. */
  from?: string;
  afterTx?: string;
  calls: { target: string; value: string; data: string }[];
  /** On a Midnight network, where `calls` is empty: the one payment, as the entry must carry it. `from` is then the kernel's 32-byte address. */
  payment?: KernelMidnightPayment;
}

export interface KernelPaymentRequest {
  adiUrl: string;
  /** The data account named by the request (`intent.account`), if it names one. */
  account?: string;
  chains: KernelPaymentChain[];
  /** The end the request sets; without one, no later than 24 hours from now. */
  expiresAt?: Date | string;
  /**
   * The order the request asks for between its chains (kernel/order.ts). Then the header's metadata must be exactly its text, the last leg ends
   * at the request's end and each other leg before the one after it. Without one, the header carries no order.
   */
  order?: KernelLegOrder;
  /** The claims that the request makes (kernel/claims.ts). Then the header's metadata must be exactly their text. Without them it carries no claims. */
  claims?: KernelClaims;
  /** Unix seconds; default the local clock. */
  now?: number;
}

const DAY_S = 86_400;
const CLOCK_S = 900;

/**
 * The payment in `signingData.kernel.items`, read from its bytes, or a refusal (`KERNEL_SIGNING_MISMATCH` with `field`, `expected`, `actual`)
 * when it is not exactly the payment that was asked for.
 *
 * When the request names no kernel, the gateway chose it. That cannot move anything of somebody else's: a kernel obeys only its own data account,
 * and the account is checked to belong to `adiUrl`. The chosen address is in the result, for a person to read.
 */
export function matchKernelPayment(signingData: unknown, r: KernelPaymentRequest): KernelIntent {
  const sd = isRec(signingData) ? signingData : {};
  const tx = isRec(sd.transaction) ? sd.transaction : {};
  const header = isRec(tx.header) ? tx.header : {};
  const items = isRec(sd.kernel) ? sd.kernel.items : undefined;
  const differs = (field: string, expected: unknown, actual: unknown): never =>
    kernelFail(KERNEL_ERROR_CODES.signing, `refusing to sign: ${field} is ${String(actual)}, and the request says ${String(expected)}`, { field, expected: String(expected), actual: String(actual) });
  if (!Array.isArray(items) || !items.every((i) => typeof i === 'string')) return kernelFail(KERNEL_ERROR_CODES.signing, 'refusing to sign: the signing data does not hold the items of a kernel payment');

  const account = String(header.principal ?? '');
  const adi = lc(r.adiUrl).replace(/\/+$/, '');
  if (!adi || !lc(account).startsWith(`${adi}/`)) differs('the account', `an account of ${adi}`, account);
  if (r.account !== undefined && lc(account) !== lc(r.account).replace(/\/+$/, '')) differs('the account', r.account, account);

  const intent = decodeKernelIntent({ account, items: items as string[] });
  const metadata = typeof header.metadata === 'string' && header.metadata ? header.metadata : undefined;
  let order: KernelLegOrder | null;
  try { order = kernelOrderOf(metadata); } catch (e) { return differs('the order of the legs', r.order ?? 'none', e instanceof Error ? e.message : String(e)); }
  if (metadata) intent.header = { ...intent.header, metadata: (metadata.startsWith('0x') ? metadata : `0x${metadata}`) as Hex };
  if ((r.order ?? null) !== order) differs('the order of the legs', r.order ? KERNEL_ORDER_TEXT[r.order] : 'none', order ? KERNEL_ORDER_TEXT[order] : 'none');
  const claims = readClaims(metadata);
  const [asked, there] = [r.claims ? claimsText(r.claims, order) : null, claims.state === 'claims' ? claims.text : null];
  if (claims.state === 'unreadable' || asked !== there) differs('what it claims (Grant, subject, mandate, policy)', asked ?? 'nothing', claims.state === 'unreadable' ? claims.why : there ?? 'nothing');
  if (order && intent.legs.length > 1) {
    const problem = kernelOrderProblem(intent.legs);
    if (problem) differs('the windows of the legs', 'each leg ending after the one before it, on chains of their own', problem);
  }
  if (intent.legs.length !== r.chains.length) differs('the number of chains', r.chains.length, intent.legs.length);
  const now = r.now ?? Math.floor(Date.now() / 1000);
  const end = r.expiresAt === undefined ? null : Math.floor(new Date(r.expiresAt).getTime() / 1000);
  for (const [i, leg] of intent.legs.entries()) {
    const want = r.chains[i]!;
    const at = `chain ${want.chainId}: `;
    if (leg.kind !== KERNEL_KIND_EXECUTE) differs(`${at}the kind`, 'a payment', 'a change of verifiers');
    if (leg.chainId !== BigInt(want.chainId)) differs(`leg ${i + 1}: the chain`, want.chainId, leg.chainId);
    const paysFrom = leg.midnight?.address ?? leg.kernel;
    if (want.from !== undefined && paysFrom !== lc(want.from)) differs(`${at}the paying account`, want.from, paysFrom);
    const after = want.afterTx ? `0x${lc(want.afterTx).replace(/^0x/, '')}` : null;
    if (after ? leg.afterTx !== after : !isZero32(leg.afterTx)) differs(`${at}afterTx`, after ?? 'none', leg.afterTx);
    // In an order every leg but the last ends earlier (its turn leaves time for those after it); none ends after the request's end.
    const last = !order || i === intent.legs.length - 1;
    if (end !== null ? (last ? leg.notAfter !== BigInt(end) : leg.notAfter >= BigInt(end) || leg.notAfter <= BigInt(now)) : leg.notAfter > BigInt(now + DAY_S + CLOCK_S)) {
      differs(`${at}the end of the window`, end === null ? 'within 24 hours' : last ? end : `before ${end}`, leg.notAfter);
    }
    if (leg.notBefore > BigInt(now + CLOCK_S)) differs(`${at}the start of the window`, 'now', leg.notBefore);
    if (want.payment || leg.midnight) {
      const got = leg.midnight?.kind === KERNEL_KIND_EXECUTE ? leg.midnight.payment : undefined;
      for (const f of ['kind', 'token', 'amount', 'recipient', 'coinKey', 'encKey'] as const) {
        if (want.payment?.[f] !== got?.[f]) differs(`${at}the payment's ${f}`, want.payment?.[f], got?.[f]);
      }
      continue;
    }
    const calls = leg.calls ?? [];
    if (calls.length !== want.calls.length) differs(`${at}the number of calls`, want.calls.length, calls.length);
    for (const [k, call] of calls.entries()) {
      const w = want.calls[k]!;
      const c = `${at}call ${k + 1}: `;
      if (call.target !== lc(w.target)) differs(`${c}the target`, w.target, call.target);
      if (call.value !== BigInt(w.value)) differs(`${c}the value`, w.value, call.value);
      if (call.data !== lc(w.data)) differs(`${c}the call data`, w.data, call.data);
      // Another value here can make a call fail for ever, or hide that a token refused it.
      if (call.minGas !== KERNEL_DEFAULT_MIN_GAS) differs(`${c}minGas`, KERNEL_DEFAULT_MIN_GAS, call.minGas);
      if (call.checkReturn !== KERNEL_DEFAULT_CHECK_RETURN) differs(`${c}checkReturn`, KERNEL_DEFAULT_CHECK_RETURN, call.checkReturn);
    }
  }
  return intent;
}
