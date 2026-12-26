import { chainInfo } from './chains.js';
import { CertenError } from './errors.js';
import { decodeKernelMidnightPayload, isKernelMidnightChain, type KernelMidnightPayment } from './kernel/midnight.js';
import { KERNEL_KIND_EXECUTE, decodeKernelCalls, readKernelIndex, type Hex, type KernelCall } from './kernel/wire.js';
import type { OrderMatch, ReceiptRequest } from './receipt.js';
import { kernelChainsFromIntent } from './signing-check.js';

/** An entry whose evidence was verified: the data account that it was written to, where the evidence shows it, and its items. */
export interface VerifiedEntry { account: string | null; items: readonly string[] }

interface Leg { chainId: number; from: string; calls: KernelCall[]; payment?: KernelMidnightPayment }

function legsOf(items: readonly string[]): Leg[] | null {
  const index = readKernelIndex(items[0] as Hex);
  if (!index.ok || items.length !== index.legs.length + 1) return null;
  return index.legs.map((g, i): Leg => {
    const payload = items[i + 1] as Hex;
    if (isKernelMidnightChain(g.chainId)) {
      const p = decodeKernelMidnightPayload(payload, g);
      return { chainId: Number(g.chainId), from: p.address, calls: [], ...(p.kind === KERNEL_KIND_EXECUTE ? { payment: p.payment } : {}) };
    }
    return { chainId: Number(g.chainId), from: g.kernel, calls: g.kind === KERNEL_KIND_EXECUTE ? decodeKernelCalls(payload) : [] };
  });
}

const PAYMENT_FIELDS = ['kind', 'token', 'amount', 'recipient', 'coinKey', 'encKey'] as const;

/**
 * Whether a verified entry is the payment that was asked for. The gateway says which transaction belongs to an intent, so evidence that holds may be of a payment that somebody else
 * made. What differs is never explained away, and what is not known here is named: only an order whose payer, chain, recipient, asset and amount are all known can tie an entry.
 */
export async function matchOrder(entry: VerifiedEntry, request: ReceiptRequest | null): Promise<OrderMatch> {
  if (!request) return { missing: 'what you asked for is not on record here' };
  const lc = (x: unknown): string => String(x).toLowerCase();
  let legs: Leg[] | null = null;
  try { legs = legsOf(entry.items); } catch (err) { if (!(err instanceof CertenError)) throw err; }
  if (!legs) return { missing: 'its entry cannot be read' };

  const chain = chainInfo(request.chain);
  if (!chain) return { missing: `${request.chain} is no chain of the catalogue` };
  const there = legs.filter((l) => l.chainId === chain.chainId);
  if (there.length === 0) return { differs: `it runs on ${legs.map((l) => chainInfo(l.chainId)?.slug ?? l.chainId).join(', ')}, and you asked for ${chain.slug}` };
  const { from, adi_url: adi } = request;
  const mine = from ? there.filter((l) => l.from === lc(from)) : there;
  if (mine.length === 0) return { differs: `the account that pays is ${there.map((l) => l.from).join(', ')}, and yours is ${from}` };
  if (adi && entry.account && !lc(entry.account).startsWith(`${lc(adi).replace(/\/+$/, '')}/`)) return { differs: `the account that pays is ${entry.account}, which is none of ${adi}` };

  let missing: string | null = from || (adi && entry.account) ? null : 'the account that pays for your order is not on record here';
  if (request.kind === 'contract_call') {
    const c = request.contract_call;
    // Any way of writing the same number is the same number; what is none is not compared, and named.
    const stated = c?.value_wei === null || c?.value_wei === undefined ? null : String(c.value_wei).trim();
    const value = stated !== null && /^(\d+|0x[0-9a-f]+)$/i.test(stated) ? BigInt(stated) : null;
    if (stated !== null && value === null) missing ??= `the value of your call (${stated}) is no number`;
    const same = (x: KernelCall): boolean => x.target === lc(c!.target) && (value === null || BigInt(x.value) === value);
    if (c && !mine.some((l) => l.calls.some(same))) return { differs: `it makes no call to ${c.target} with ${value ?? 'any'} wei` };
    return { missing: missing ?? (c ? 'the arguments of the call you asked for are not on record here' : 'the call you asked for is not on record here') };
  }

  if (!request.to || !request.amount) return { missing: missing ?? 'the recipient and the amount of your order are not on record here' };
  try {
    const [want] = await kernelChainsFromIntent({ legs: [{ chain: chain.slug, toAddress: request.to, amount: request.amount, ...(request.asset ? { tokenSymbol: request.asset } : {}) }] });
    const call = want!.calls[0];
    const found = mine.some((l) => (want!.payment
      ? l.payment !== undefined && PAYMENT_FIELDS.every((f) => l.payment![f] === want!.payment![f])
      : l.calls.some((x) => x.target === lc(call!.target) && String(x.value) === call!.value && x.data === call!.data)));
    if (!found) return { differs: `it has no payment of ${call ? `${call.value} wei` : `${want!.payment!.amount} base units`} to ${request.to}` };
  } catch (err) {
    if (!(err instanceof CertenError)) throw err;
    missing ??= `your order cannot be compared with it: ${err.message.replace(/^certen: /, '').replace(/\.$/, '')}`;
  }
  if (!missing && (legs.length > 1 || mine[0]!.calls.length > 1)) missing = 'the transaction does more than the one payment you asked for';
  return missing ? { missing } : {};
}
