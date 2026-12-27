import { CertenError } from '@certen.io/sdk';

/**
 * More whole coins than there are of any native coin that CERTEN pays in: about 10^8 ETH, 10^11 TEL, 2.4 * 10^10 NIGHT. A leg that asks for this many can only be a
 * number of base units (wei) put where whole units belong; 10^13 wei are 0.00001 ETH, so nearly every such mix-up is above it.
 */
const NO_COIN_HAS = 10n ** 13n;
/** The whole part of an amount without a fraction, or with one of zeros: "5.0" is 5 to the gateway. */
const whole = (v: string): bigint | null => { const m = /^([0-9]+)(?:\.0*)?$/.exec(v); return m ? BigInt(m[1]!) : null; };
const given = (v: unknown): boolean => v !== undefined && v !== null;

/** Refuse, before any request, the single-transfer shape for a payment from a kernel account: the gateway reads its `amount` as base units, and only `legs` can be checked here. */
export function assertKernelLegs(intent: unknown, execution: unknown): void {
  if (execution !== 'kernel' || Array.isArray((intent as { legs?: unknown } | null | undefined)?.legs)) return;
  throw new CertenError('A payment from a kernel account states its transfers as `legs`: {legs:[{chain,toAddress,amount}]}, with `amount` in WHOLE units. '
    + 'The shape {fromChain,toChain,...} means base units there, so it is not sent. Nothing was opened.', 0, 'KERNEL_INTENT_INVALID');
}

/**
 * Refuse, before anything is opened, a leg whose `amount` can only be base units written where whole units belong. It refuses no amount that could be meant:
 * for a coin the bound above, and beside a contract call an amount that repeats `value` digit for digit, which the gateway refuses too since the two then differ.
 * A token has no such bound (its supply can be anything), so the amount of a token leg is not judged.
 */
export function assertLegAmounts(intent: unknown): void {
  const legs = (intent as { legs?: unknown } | null | undefined)?.legs;
  if (!Array.isArray(legs)) return;
  for (const [i, leg] of (legs as Array<Record<string, unknown> | null>).entries()) {
    const amount = String(leg?.amount ?? '');
    const units = whole(amount);
    if (!leg || units === null || units === 0n) continue;
    const call = (leg.contractCall ?? leg.contract_call) as { value?: unknown } | null | undefined;
    const token = given(leg.tokenAddress) || given((leg.asset as { address?: unknown } | null | undefined)?.address);
    const repeatsValue = given(call) && /^[0-9]+$/.test(String(call!.value ?? '')) && BigInt(String(call!.value)) === units;
    if (!repeatsValue && (token || units < NO_COIN_HAS)) continue;
    throw new CertenError(`intent.legs[${i}].amount is ${amount}. An amount is in WHOLE units ("0.001" is a thousandth of an ETH), and this can only be base units (wei). `
      + (repeatsValue ? 'Beside a contract call leave it out or write "0": `contractCall.value` says, in wei, what the call sends. ' : 'Ask the person which sum is meant. ') + 'Nothing was opened.', 0, 'INVALID_AMOUNT');
  }
}
