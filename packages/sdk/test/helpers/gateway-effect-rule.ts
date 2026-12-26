/**
 * The gateway's own rule on the effect of a contract call from a kernel account: api-gateway `src/services/kernel/translate.ts`, `contractCall`
 * (what it takes) and `src/services/kernel/effects.ts` (what it looks at when the call has run). A stand-in that takes less trouble than the
 * gateway lets a client pass here and be refused there, which is how `certen call` came to end in 422 EFFECT_REQUIRED every time.
 */
export function gatewayEffectRefusal(intent: any): { status: number; body: { error: string; code: string } } | null {
  const refuse = (status: number, code: string, error: string) => ({ status, body: { error, code } });
  for (const [i, leg] of (Array.isArray(intent?.legs) ? intent.legs : []).entries()) {
    const call = leg?.contractCall ?? leg?.contract_call;
    if (call === undefined || call === null) continue;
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
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(e.contract)) || /^0x0{40}$/.test(e.contract)) return refuse(400, 'KERNEL_INTENT_INVALID', `${at}.contract must be an address (0x and 40 hex digits)`);
      for (const k of ['topic0', 'dataHash']) {
        if ((k === 'topic0' || (e[k] !== undefined && e[k] !== null)) && !/^0x[0-9a-fA-F]{64}$/.test(String(e[k]))) return refuse(400, 'KERNEL_INTENT_INVALID', `${at}.${k} must be 0x and 64 hex digits`);
      }
      if (e.dataHash !== undefined && /^0x0{64}$/.test(String(e.dataHash))) return refuse(422, 'EFFECT_UNPROVABLE', `${at}.dataHash is all zeros, which is the hash of nothing`);
    }
  }
  return null;
}
