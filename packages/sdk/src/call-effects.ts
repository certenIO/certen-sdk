import { CertenError } from './errors.js';
import { chainInfo } from './chains.js';
import { kernelKeccak } from './kernel/wire.js';

/**
 * What a contract call from a kernel account must name before the gateway takes it: at least one event that the call will emit. A kernel proves
 * that the call ran and did not fail; whether it did what was wanted is read from its events, so a call that names none is refused with
 * `EFFECT_REQUIRED` (HTTP 422). The same rule is applied here, before anything is sent or signed.
 */
export interface ExpectedEvent { contract: string; topic0: string; dataHash?: string }

/** Codes of the local refusals below. Status 0: raised before any request. */
export const CALL_EFFECT_ERROR_CODES: readonly string[] = ['EFFECT_REQUIRED', 'INVALID_EVENT_SIGNATURE'];

const TYPE = /^(address|bool|string|bytes([1-9]|[12][0-9]|3[0-2])?|u?int(8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256))(\[[0-9]*\])*$/;

/**
 * The first topic of an event: the Keccak-256 of its signature, `Paid(bytes32,address)`. Types only, as Solidity hashes them: `uint` is spelled
 * `uint256`, and neither `indexed` nor a parameter's name belongs in it. Anything else is refused, because it would hash to an event that never comes.
 */
export function eventTopic(signature: string): string {
  const text = String(signature ?? '').trim().replace(/^event\s+/, '').replace(/\s*([(),])\s*/g, '$1');
  const m = /^[A-Za-z_$][A-Za-z0-9_$]*\((.*)\)$/.exec(text);
  const bad = (why: string): never => {
    throw new CertenError(`"${signature}" is not the signature of an event: ${why}. Write the name and the types alone, e.g. Paid(bytes32,address)`, 0, 'INVALID_EVENT_SIGNATURE');
  };
  if (!m) return bad('it is not name(type,type)');
  // A tuple is hashed as its members in brackets, so the brackets are looked past and each member is checked.
  let depth = 0;
  for (const c of m[1]!) { if (c === '(') depth += 1; if (c === ')') depth -= 1; if (depth < 0) break; }
  if (depth !== 0) return bad('its brackets do not match');
  if (m[1] !== '') {
    const flat = m[1]!.replace(/\)(\[[0-9]*\])*/g, '').replace(/\(/g, '');
    for (const t of flat.split(',')) {
      if (/^u?int(\[|$)/.test(t)) return bad(`write ${t.replace(/int/, 'int256')} for ${t}`);
      if (!TYPE.test(t)) return bad(t === '' ? 'a type is missing' : `"${t}" is no type`);
    }
  }
  return kernelKeccak(new TextEncoder().encode(text));
}

/** Throws `EFFECT_REQUIRED` for the first contract call among the legs of a kernel payment that names no event. */
export function assertCallEffects(intent: { legs?: unknown } | undefined): void {
  if (!Array.isArray(intent?.legs)) return;
  for (const [i, l] of intent.legs.entries()) {
    const leg = (l ?? {}) as Record<string, unknown>;
    const call = (leg.contractCall ?? leg.contract_call) as { expectedEvents?: unknown } | undefined | null;
    if (call === undefined || call === null) continue;
    // A kernel on a Midnight network calls no contract, with an event or without one: that is the gateway's answer to give.
    if (chainInfo((leg.chainId ?? leg.chain) as string | number | undefined)?.family === 'midnight') continue;
    if (Array.isArray(call.expectedEvents) && call.expectedEvents.length > 0) continue;
    throw new CertenError(
      `certen: legs[${i}].contractCall names no event, so nobody could say whether the call did what you wanted. A call from a kernel account needs at least one: `
      + 'expectedEvents: [{ contract, topic0: eventTopic("Paid(bytes32,address)") }]',
      0, 'EFFECT_REQUIRED', { details: { leg: i } },
    );
  }
}
