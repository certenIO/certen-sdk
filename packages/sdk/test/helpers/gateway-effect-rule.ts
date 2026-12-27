import { evmAddressProblem } from '../../src/address.js';
import { parseUnits } from '../../src/chains.js';
import { eventTopic } from '../../src/index.js';

/**
 * The gateway's own rule on the effect of a contract call from a kernel account: api-gateway `src/services/kernel/translate.ts`, `contractCall`
 * (what it takes), `transactions.service.ts` (the event of the kernel itself, which needs the account: `kernel`) and `src/services/kernel/effects.ts` (what it looks at when
 * the call has run). A stand-in that takes less trouble than the
 * gateway lets a client pass here and be refused there, which is how `certen call` came to end in 422 EFFECT_REQUIRED every time.
 */
export function gatewayEffectRefusal(intent: any, kernel = ''): { status: number; body: { error: string; code: string } } | null {
  const refuse = (status: number, code: string, error: string) => ({ status, body: { error, code } });
  const given = (v: unknown) => v !== undefined && v !== null;
  const address = (v: unknown, where: string) => (!/^0x[0-9a-fA-F]{40}$/.test(String(v)) || /^0x0{40}$/.test(String(v)) ? refuse(400, 'KERNEL_INTENT_INVALID', `${where} must be an address (0x and 40 hex digits)`)
    : evmAddressProblem(v) ? refuse(400, 'KERNEL_INTENT_INVALID', `${where}: the checksum of ${String(v)} is wrong`) : null);
  for (const [i, leg] of (Array.isArray(intent?.legs) ? intent.legs : []).entries()) {
    const call = leg?.contractCall ?? leg?.contract_call;
    if (!given(call)) {
      const to = leg?.toAddress ?? leg?.to;
      const no = /^0x[0-9a-fA-F]{40}$/.test(String(to)) ? address(to, `intent.legs[${i}].toAddress`) : null;
      if (no) return no;
      continue;
    }
    const where = `intent.legs[${i}].contractCall`;
    const events = call.expectedEvents;
    if (!Array.isArray(events) || events.length === 0) {
      return refuse(422, 'EFFECT_REQUIRED', `${where}.expectedEvents: name at least one event the call will emit, so that its effect can be checked`);
    }
    for (const [j, e] of events.entries()) {
      const at = `${where}.expectedEvents[${j}]`;
      if (e === null || typeof e !== 'object' || Array.isArray(e)) return refuse(400, 'KERNEL_INTENT_INVALID', `${at} must be an object`);
      const extra = Object.keys(e).filter((k) => e[k] !== undefined && e[k] !== null && !['contract', 'topic0', 'dataHash'].includes(k));
      if (extra.length) return refuse(400, 'KERNEL_INTENT_INVALID', `${at}: ${extra.join(', ')} has no meaning in a kernel payment`);
      const no = address(e.contract, `${at}.contract`);
      if (no) return no;
      for (const k of ['topic0', 'dataHash']) {
        if ((k === 'topic0' || (e[k] !== undefined && e[k] !== null)) && !/^0x[0-9a-fA-F]{64}$/.test(String(e[k]))) return refuse(400, 'KERNEL_INTENT_INVALID', `${at}.${k} must be 0x and 64 hex digits`);
      }
      if (e.dataHash !== undefined && /^0x0{64}$/.test(String(e.dataHash))) return refuse(422, 'EFFECT_UNPROVABLE', `${at}.dataHash is all zeros, which is the hash of nothing`);
    }
    const no = address(call.target, `${where}.target`);
    if (no) return no;
    // The value of a call is contractCall.value, in wei; an amount beside it, in whole units, must say the same.
    if (given(leg.amount) && !/^0+(\.0+)?$/.test(String(leg.amount)) && parseUnits(leg.amount, 18) !== BigInt(call.value ?? 0)) {
      return refuse(400, 'KERNEL_INTENT_INVALID', `intent.legs[${i}]: amount and contractCall.value differ; the value sent with a call is contractCall.value, in wei`);
    }
    // The kernel emits this whatever its calls do.
    if (events.some((e: any) => String(e.contract).toLowerCase() === kernel.toLowerCase() && String(e.topic0).toLowerCase() === eventTopic('Executed(bytes32,bytes32,address)'))) {
      return refuse(422, 'EFFECT_UNPROVABLE', `intent.legs[${i}]: the event Executed of the kernel account itself comes with every payment and shows nothing of what the call did`);
    }
  }
  return null;
}
