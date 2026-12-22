/**
 * Check what a gateway asks you to sign, before you sign it.
 *
 * Every external-mode signature this SDK makes (`execute.contractCall`, `execute.transfer`, `execute.cosign`, `CertenAgent`'s governance
 * operations, and the CLI's `--sign-with`) goes through here first. The gateway returns the unsigned transaction and the signature
 * metadata beside `hash_to_sign`; `@certen.io/proof-verify` rebuilds the transaction, recomputes every hash, and compares what it
 * would authorise with what the caller asked for. A disagreement throws `SIGNING_DATA_MISMATCH` naming the field; data the gateway did not
 * send throws `SIGNING_DATA_ABSENT`; and nothing is signed either way. There is no option that signs without the check.
 *
 * The verifier is an OPTIONAL peer dependency, loaded on first use so the API client keeps its one runtime dependency. Signing without it
 * installed is refused (`SIGNING_VERIFIER_UNAVAILABLE`), not waved through.
 */
import { CertenError } from './errors.js';
import { chainInfo, type ChainCatalogueEntry } from './chains.js';
import { recipientAddress } from './address.js';
import { MIDNIGHT_CONTRACT_RECIPIENT_REASON } from './midnight-address.js';
import { KERNEL_KIND_EXECUTE, kernelKeccak } from './kernel/wire.js';
import { hexToBytes as hexBytes } from './bytes.js';
import { checkKernelSigningData, matchKernelPayment, type KernelPaymentChain } from './kernel/signing.js';
import { describeKernelOrder, kernelOrderOf, type KernelLegOrder } from './kernel/order.js';
import type { KernelIntentLeg } from './kernel/build.js';
import { KERNEL_MIDNIGHT_ATTESTATION, type KernelMidnightPayment } from './kernel/midnight.js';
import type { Expectation, ExpectedLeg, ExpectedOperation, SigningSummary } from '@certen.io/proof-verify';

export type { Expectation, ExpectedLeg, ExpectedOperation, SigningSummary };

export const SIGNING_DATA_MISMATCH = 'SIGNING_DATA_MISMATCH';
export const SIGNING_DATA_ABSENT = 'SIGNING_DATA_ABSENT';
export const SIGNING_VERIFIER_UNAVAILABLE = 'SIGNING_VERIFIER_UNAVAILABLE';
export const SIGNING_EXPECTATION_UNAVAILABLE = 'SIGNING_EXPECTATION_UNAVAILABLE';

/** A signature was refused because what would be signed could not be shown to be what was asked for. `details` has `field`, `expected`, `actual`. */
export class CertenSigningDataError extends CertenError {
  constructor(message: string, code: string, details?: Record<string, unknown>) {
    super(message, 0, code, details ? { details } : undefined);
    this.name = 'CertenSigningDataError';
  }
}

type Verifier = typeof import('@certen.io/proof-verify');
const VERIFIER_MODULE: string = '@certen.io/proof-verify';
let loaded: Promise<Verifier> | undefined;

async function verifier(): Promise<Verifier> {
  // The specifier is not a literal on purpose: a browser bundle must not try to resolve the verifier (it uses node:crypto), and so does not.
  // In a browser this fails at run time as SIGNING_VERIFIER_UNAVAILABLE: signing there is refused, not unchecked.
  loaded ??= import(/* @vite-ignore */ VERIFIER_MODULE).catch((e: unknown) => {
    loaded = undefined;
    const missing = e && typeof e === 'object' && ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes((e as { code?: string }).code ?? '');
    throw new CertenSigningDataError(
      missing
        ? 'certen: refusing to sign. Checking what a gateway asks you to sign needs @certen.io/proof-verify (npm install @certen.io/proof-verify), and there is no option to sign without the check.'
        : `certen: refusing to sign. The signing-data verifier could not be loaded: ${e instanceof Error ? e.message : String(e)}`,
      SIGNING_VERIFIER_UNAVAILABLE,
    );
  });
  return loaded;
}

function asCertenError(v: Verifier, e: unknown): never {
  if (e instanceof v.SigningDataMismatch) {
    throw new CertenSigningDataError(`certen: ${e.message}`, SIGNING_DATA_MISMATCH, { field: e.field, expected: e.expected, actual: e.actual });
  }
  if (e instanceof v.SigningDataAbsent) {
    throw new CertenSigningDataError(`certen: ${e.message}`, SIGNING_DATA_ABSENT, { missing: e.missing });
  }
  if (e instanceof v.AbiUnsupported) {
    throw new CertenSigningDataError(`certen: refusing to sign. ${e.message}`, SIGNING_EXPECTATION_UNAVAILABLE);
  }
  throw e;
}

/** Run a check; a refusal is a CertenSigningDataError. */
async function run(f: (v: Verifier) => SigningSummary): Promise<SigningSummary> {
  const v = await verifier();
  try {
    return f(v);
  } catch (e) {
    return asCertenError(v, e);
  }
}

const unavailable = (why: string): never => {
  throw new CertenSigningDataError(`certen: refusing to sign. ${why}`, SIGNING_EXPECTATION_UNAVAILABLE);
};

// ── expectations from a request ─────────────────────────────────────────────────────────────────────

/** Whole units ("0.001") to base units, exactly. */
export function toBaseUnits(amount: string, decimals: number): string {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!m) return unavailable(`the amount ${JSON.stringify(amount)} is not a decimal number, so what it moves cannot be checked`);
  const frac = m[2] ?? '';
  if (frac.length > decimals) return unavailable(`the amount ${amount} has more than ${decimals} decimal places`);
  return (BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0')).toString();
}

interface CallLike { target: string; functionSignature?: string; args?: unknown[]; value?: string; expectedEvents?: Array<{ contract: string; topic0: string }> }

async function legFromCall(call: CallLike, chain: string | undefined, chainId: number | undefined): Promise<ExpectedLeg> {
  const id = chainId ?? chainInfo(chain)?.chainId;
  if (id === undefined) unavailable(`chain ${JSON.stringify(chain)} is not in the chain catalogue and no chainId was given, so the leg's chain cannot be checked`);
  const v = await verifier();
  let callData: string;
  try {
    callData = call.functionSignature ? v.encodeCall(call.functionSignature, call.args ?? []) : '0x';
  } catch (e) {
    return asCertenError(v, e);
  }
  return {
    chainId: id,
    target: call.target,
    value: call.value ?? '0',
    callData,
    ...(call.expectedEvents ? { expectedEvents: call.expectedEvents.map((e) => ({ contract: e.contract, topic0: e.topic0 })) } : {}),
  };
}

/**
 * The recipient a transfer leg signs, in the spelling the bridge writes on its chain: as given on an EVM chain (compared case-insensitively),
 * and on a Midnight network the 64 lower-case hex digits a wallet address or hex recipient normalises to (recipientAddress). A shielded
 * recipient (targetKind "shielded", given as its shielded address) signs its coin key as the target and its encryption key beside it, and both
 * must be what the leg pays. A recipient that does not read as an address of the chain's family is refused here: what the leg moves to could
 * not be checked.
 */
function signedTarget(chain: string, toAddress: unknown, targetKind: unknown): { target: string; encryptionKey?: string } {
  if (chainInfo(chain)?.family !== 'midnight') return { target: String(toAddress ?? '') };
  const kind = targetKind === undefined || targetKind === null || targetKind === '' ? 'user' : targetKind;
  // A transfer to a contract can never settle: a Midnight contract receives unshielded tokens only through its own circuit in the same
  // transaction, which an account transfer does not make (the ledger rejects it, and the validators refuse it at admission).
  if (kind === 'contract') return unavailable(MIDNIGHT_CONTRACT_RECIPIENT_REASON);
  if (kind !== 'user' && kind !== 'shielded') return unavailable(`targetKind ${JSON.stringify(targetKind)} is not "user", "contract" or "shielded"`);
  const r = recipientAddress(chain, toAddress, kind);
  if (!r.ok) return unavailable(r.problem);
  return r.encryptionKey !== undefined ? { target: r.address, encryptionKey: r.encryptionKey } : { target: r.address };
}

const HEX32 = /^(?:0x)?[0-9a-fA-F]{64}$/;
const ZERO32 = '0'.repeat(64);
const MAX_U128 = (1n << 128n) - 1n;
const MAX_SHIELDED = (1n << 64n) - 1n;

/**
 * A transfer on a Midnight network as the bridge builds it (api-bridge CertenIntentService midnightLegProblems and midnightLegBlob), so the
 * expected leg states every field its execution commitment binds:
 *
 * - the recipient (signedTarget): a user address, or a shielded address as its coin key and encryption key;
 * - the token, read as the bridge reads it: `tokenAddress` (or `asset.address`) verbatim as the 64-hex token type, with `tokenDecimals` (or
 *   `asset.decimals`) an integer in [0, 36] required beside it; NIGHT (32 zero bytes, 6 decimals) when no token is named. A shielded transfer
 *   requires a token, never the all-zero type: there is no shielded NIGHT. A token symbol other than NIGHT without a token type is refused:
 *   on Midnight a token is its type, and a symbol alone names none;
 * - the amount in the token's base units, exactly (never truncated), in [1, 2^128), and at most 2^64 - 1 for a shielded coin.
 *
 * What cannot be stated is refused here, before anything is signed.
 */
function midnightExpectedLeg(info: ChainCatalogueEntry, src: Record<string, unknown>, where: string): ExpectedLeg {
  const kind = src.targetKind === undefined || src.targetKind === null || src.targetKind === '' ? 'user' : src.targetKind;
  const to = signedTarget(info.slug, src.toAddress, src.targetKind);
  const shielded = kind === 'shielded';
  const asset = src.asset && typeof src.asset === 'object' ? (src.asset as Record<string, unknown>) : {};
  const tokenAddress = src.tokenAddress ?? asset.address;
  const tokenDecimals = src.tokenDecimals ?? asset.decimals;
  const tokenSymbol = src.tokenSymbol ?? asset.symbol;
  let token: string;
  let decimals: number;
  if (tokenAddress !== undefined && tokenAddress !== null && String(tokenAddress).trim() !== '') {
    const t = String(tokenAddress).trim();
    if (!HEX32.test(t)) return unavailable(`${where} names the token ${JSON.stringify(tokenAddress)}, which is not a Midnight token type (64 hex characters)`);
    token = t.replace(/^0x/, '').toLowerCase();
    if (shielded && token === ZERO32) {
      return unavailable(`${where} is shielded and names NIGHT's all-zero token type: there is no shielded NIGHT on Midnight, so a shielded transfer names the shielded token it moves`);
    }
    if (!Number.isInteger(tokenDecimals) || (tokenDecimals as number) < 0 || (tokenDecimals as number) > 36) {
      return unavailable(`${where} names the token ${token} without its decimals (tokenDecimals, an integer from 0 to 36), so the amount it moves cannot be stated`);
    }
    decimals = tokenDecimals as number;
  } else if (shielded) {
    return unavailable(`${where} is shielded and names no token: there is no shielded NIGHT on Midnight, so a shielded transfer names the shielded token type it moves (tokenAddress) and its decimals (tokenDecimals)`);
  } else if (tokenSymbol !== undefined && tokenSymbol !== null && String(tokenSymbol).trim() !== '' && String(tokenSymbol).trim().toUpperCase() !== info.nativeSymbol.toUpperCase()) {
    return unavailable(`${where} names the token ${JSON.stringify(tokenSymbol)} but no token type: on Midnight a token is its 64-hex type (tokenAddress), which a symbol does not name`);
  } else {
    token = ZERO32;
    decimals = info.nativeDecimals;
  }
  const value = toBaseUnits(String(src.amount ?? ''), decimals);
  const units = BigInt(value);
  if (units < 1n || units > MAX_U128) return unavailable(`${where} moves ${units} base units, not an amount in [1, 2^128)`);
  if (shielded && units > MAX_SHIELDED) return unavailable(`${where} moves ${units} base units, more than 2^64 - 1: a shielded transfer moves one shielded coin, and Midnight makes none larger`);
  return { chainId: info.chainId, ...to, token, value, callData: '0x' };
}

/** The legs a `{ legs: [...] }` intent must produce. A leg whose meaning the SDK cannot state is refused, not skipped. */
export async function legsFromIntent(intent: Record<string, unknown>): Promise<ExpectedLeg[]> {
  const raw = intent.legs;
  if (Array.isArray(raw)) {
    const out: ExpectedLeg[] = [];
    for (const [i, l] of raw.entries()) {
      const leg = (l ?? {}) as Record<string, unknown>;
      const call = leg.contractCall as CallLike | undefined;
      const midnight = chainInfo((leg.chainId ?? leg.chain) as string | number | undefined);
      if (call) {
        out.push(await legFromCall(call, leg.chain as string | undefined, leg.chainId as number | undefined));
      } else if (midnight?.family === 'midnight') {
        out.push(midnightExpectedLeg(midnight, leg, `leg ${i + 1}`));
      } else if (leg.tokenAddress || leg.tokenSymbol) {
        unavailable(`leg ${i + 1} moves a token; the token contract and its decimals are chosen downstream, so what it moves cannot be checked here`);
      } else {
        const info = chainInfo((leg.chainId ?? leg.chain) as string | number | undefined);
        if (!info) unavailable(`leg ${i + 1} names a chain outside the catalogue, so what it moves cannot be checked`);
        out.push({ chainId: info!.chainId, ...signedTarget(info!.slug, leg.toAddress, leg.targetKind), value: toBaseUnits(String(leg.amount ?? ''), info!.nativeDecimals), callData: '0x' });
      }
    }
    return out;
  }
  if (intent.toChain && intent.toAddress && intent.amount !== undefined) {
    const midnight = chainInfo((intent.toChainId ?? intent.toChain) as string | number);
    if (midnight?.family === 'midnight') return [midnightExpectedLeg(midnight, intent, 'the transfer')];
    if (intent.tokenSymbol && String(intent.tokenSymbol).toUpperCase() !== chainInfo(intent.toChain as string)?.nativeSymbol.toUpperCase()) {
      unavailable('a token transfer\'s contract and decimals are chosen downstream, so what it moves cannot be checked here');
    }
    const info = chainInfo((intent.toChainId ?? intent.toChain) as string | number);
    if (!info) return unavailable(`chain ${JSON.stringify(intent.toChain)} is not in the chain catalogue, so what the transfer moves cannot be checked`);
    return [{ chainId: info.chainId, ...signedTarget(info.slug, intent.toAddress, intent.targetKind), value: toBaseUnits(String(intent.amount), info.nativeDecimals), callData: '0x' }];
  }
  return unavailable('the intent has neither legs nor a transfer shape the SDK can state the meaning of');
}

// ── the checks ──────────────────────────────────────────────────────────────────────────────────────

export interface IntentSigningContext {
  intentId?: string;
  adiUrl: string;
  /** The intent as sent. */
  intent: Record<string, unknown>;
  signerPublicKey?: string;
  signerKeyPage?: string;
  additionalAuthorities?: string[];
  expiresAt?: Date | string;
  /** `kernel`: the intent was opened with `execution: "kernel"`. */
  execution?: 'kernel';
}

/** The payment that a leg on a Midnight network must carry. A kernel there makes one payment for one entry, and calls no contract. */
function kernelMidnightChain(info: ChainCatalogueEntry, src: Record<string, unknown>, where: string, before: KernelPaymentChain[]): KernelPaymentChain {
  if (src.contractCall ?? src.contract_call) return unavailable(`${where}: a kernel on ${info.slug} makes payments and calls no contract`);
  if (before.some((c) => c.chainId === info.chainId)) return unavailable(`${where}: a kernel on ${info.slug} makes one payment for each entry; send the second in an intent of its own`);
  const asset = (src.asset && typeof src.asset === 'object' ? src.asset : {}) as Record<string, unknown>;
  const symbol = src.tokenSymbol ?? asset.symbol;
  const type = src.tokenAddress ?? asset.address;
  if (type !== undefined && symbol !== undefined && symbol !== null) {
    // The NIGHT type takes the symbol NIGHT, as at the gateway; any other type has no symbol that the chain names.
    if (typeof type === 'string' && /^(0x)?0{64}$/.test(type)) {
      if (String(symbol).toUpperCase() !== info.nativeSymbol.toUpperCase()) return unavailable(`${where}: ${String(symbol)} is not the native asset of ${info.slug} (${info.nativeSymbol}), whose type tokenAddress names`);
    } else return unavailable(`${where}: tokenSymbol of a Midnight token cannot be checked, because nothing on the chain names it; leave it out`);
  }
  const leg = midnightExpectedLeg(info, { ...src, toAddress: src.toAddress ?? src.to }, where);
  const from = (src.fromAddress ?? src.from) as string | undefined;
  if (from !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(from)) return unavailable(`${where}: fromAddress is the address of the kernel, 0x and 64 hex digits`);
  const zero = `0x${ZERO32}`;
  const shielded = leg.encryptionKey !== undefined;
  return {
    chainId: info.chainId, ...(from ? { from } : {}), ...(src.afterTx ? { afterTx: src.afterTx as string } : {}), calls: [],
    payment: {
      kind: shielded ? 'shielded' : 'unshielded', token: `0x${leg.token!}`, amount: BigInt(leg.value!), recipient: shielded ? zero : `0x${leg.target!}`,
      coinKey: shielded ? `0x${leg.target!}` : zero, encKey: shielded ? `0x${leg.encryptionKey!}` : zero,
    },
  };
}

/**
 * The chains and calls a kernel payment must carry: the legs of one chain are one batch, in their order. Amounts are in WHOLE units, a call's
 * value in wei. A leg whose meaning cannot be stated here is refused.
 */
export async function kernelChainsFromIntent(intent: Record<string, unknown>): Promise<KernelPaymentChain[]> {
  const legs = intent.legs;
  if (!Array.isArray(legs) || legs.length === 0) return unavailable('a kernel payment is stated as `legs`, whose amounts are in whole units; the single-transfer shape means base units there, which is easily confused');
  for (const claim of ['grantRef', 'policyHash', 'subject']) {
    if (intent[claim] !== undefined && intent[claim] !== null) return unavailable(`intent.${claim} cannot be carried in a kernel payment`);
  }
  const chains: KernelPaymentChain[] = [];
  /** The names of the legs so far, for dependsOnLegs. On another chain it asks for an order (kernelOrderFromIntent). */
  const named = new Set<string>();
  const v = await verifier();
  const encode = (sig: string, args: unknown[]): string => {
    try { return v.encodeCall(sig, args); } catch (e) { return asCertenError(v, e); }
  };
  for (const [i, l] of legs.entries()) {
    const leg = (l ?? {}) as Record<string, unknown>;
    const where = `leg ${i + 1}`;
    const info = chainInfo((leg.chainId ?? leg.chain) as string | number | undefined);
    if (!info) return unavailable(`${where} names no chain of the catalogue`);
    if (leg.chain !== undefined && chainInfo(leg.chain as string)?.chainId !== info.chainId) return unavailable(`${where}: chain and chainId name different chains`);
    const depends = leg.dependsOnLegs ?? leg.depends_on_legs ?? [];
    if (!Array.isArray(depends)) return unavailable(`${where}: dependsOnLegs must be a list`);
    for (const d of depends) {
      if (!named.has(String(d))) return unavailable(`${where}: it depends on ${String(d)}, which is no leg before it`);
    }
    named.add(leg.legId !== undefined && leg.legId !== null ? String(leg.legId) : `leg-${i + 1}`);
    if (info.family === 'midnight') {
      chains.push(kernelMidnightChain(info, leg, where, chains));
      continue;
    }
    const asset = (leg.asset && typeof leg.asset === 'object' ? leg.asset : {}) as Record<string, unknown>;
    const token = leg.tokenAddress ?? asset.address;
    const decimals = leg.tokenDecimals ?? asset.decimals;
    const symbol = leg.tokenSymbol ?? asset.symbol;
    const contract = (leg.contractCall ?? leg.contract_call) as CallLike | undefined;
    const to = leg.toAddress ?? leg.to;
    let call: KernelPaymentChain['calls'][number];
    if (contract) {
      if (!contract.functionSignature) return unavailable(`${where}: the contract call has no functionSignature`);
      call = { target: contract.target, value: String(contract.value ?? '0'), data: encode(contract.functionSignature, contract.args ?? []) };
    } else {
      const r = recipientAddress(info.slug, to);
      if (!r.ok) return unavailable(`${where}: ${r.problem}`);
      if (token) {
        if (!Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 255) return unavailable(`${where}: a token needs tokenDecimals; without them the amount cannot be stated`);
        call = { target: String(token), value: '0', data: encode('transfer(address,uint256)', [r.address, toBaseUnits(String(leg.amount ?? ''), decimals as number)]) };
      } else {
        if (symbol !== undefined && String(symbol).toUpperCase() !== info.nativeSymbol.toUpperCase()) return unavailable(`${where}: ${String(symbol)} is not the native asset of ${info.slug}; a token needs its tokenAddress`);
        call = { target: r.address, value: toBaseUnits(String(leg.amount ?? ''), info.nativeDecimals), data: '0x' };
      }
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(call.target) || !/^\d+$/.test(call.value)) return unavailable(`${where}: its target or value cannot be read`);
    const from = (leg.fromAddress ?? leg.from) as string | undefined;
    const afterTx = leg.afterTx as string | undefined;
    const same = chains.find((c) => c.chainId === info.chainId);
    if (!same) { chains.push({ chainId: info.chainId, ...(from ? { from } : {}), ...(afterTx ? { afterTx } : {}), calls: [call] }); continue; }
    if (from && same.from && from.toLowerCase() !== same.from.toLowerCase()) return unavailable(`${where}: the legs of one chain are paid from one account`);
    if (afterTx && same.afterTx && afterTx.toLowerCase().replace(/^0x/, '') !== same.afterTx.toLowerCase().replace(/^0x/, '')) {
      return unavailable(`${where}: the legs of one chain run together, so they wait for one afterTx, not two`);
    }
    if (from) same.from ??= from;
    if (afterTx) same.afterTx ??= afterTx;
    same.calls.push(call);
  }
  // An order between chains goes into the header (kernel/order.ts); what no relayer could keep, `atomic` for one, is refused here too.
  if (chains.length > 1) kernelOrderFromIntent(intent);
  return chains;
}

/**
 * The order an intent asks for between its chains, as the gateway reads it (C06-A8): `sequential`, `rollbackPolicy: stop`, or a dependency on a
 * leg of another chain ask for one (`continue_on_failure` with them: the later legs run even when one before could not). Null: each chain on its own.
 */
export function kernelOrderFromIntent(intent: Record<string, unknown>): KernelLegOrder | null {
  const legs = (Array.isArray(intent.legs) ? intent.legs : []) as Record<string, unknown>[];
  const chainOf = (l: Record<string, unknown>) => chainInfo((l?.chainId ?? l?.chain) as string | number | undefined)?.chainId;
  const names = new Map<string, number | undefined>(legs.map((l, i) => [String(l?.legId ?? `leg-${i + 1}`), chainOf(l)]));
  const chains: (number | undefined)[] = [];
  let cross = false, back = false;
  for (const l of legs) {
    const c = chainOf(l);
    if (chains.includes(c) && chains[chains.length - 1] !== c) back = true;
    if (!chains.includes(c)) chains.push(c);
    const deps = (l?.dependsOnLegs ?? l?.depends_on_legs ?? []) as unknown[];
    if (Array.isArray(deps) && deps.some((d) => names.has(String(d)) && names.get(String(d)) !== c)) cross = true;
  }
  if (chains.length < 2) return null;
  const mode = intent.executionMode, rollback = intent.rollbackPolicy ?? intent.rollback_policy;
  if (mode === 'atomic') return unavailable('all or nothing between chains cannot be kept; no relayer can undo a leg that has run');
  if (mode === 'parallel' && (rollback === 'stop' || cross)) return unavailable('executionMode parallel with an order between chains asks for two things at once');
  const order: KernelLegOrder | null = rollback === 'stop' || ((mode === 'sequential' || cross) && rollback !== 'continue_on_failure') ? 'stop'
    : rollback === 'continue_on_failure' && (mode === 'sequential' || cross) ? 'continue' : null;
  if (order && back) return unavailable('in an order, the legs of one chain come next to each other');
  return order;
}

/** The entry is read from its bytes and matched to the request; then the transaction must be exactly that entry, written by the stated key. */
async function checkKernelPayment(signingData: unknown, c: IntentSigningContext): Promise<SigningSummary> {
  if (c.additionalAuthorities?.length) return unavailable('a kernel payment is approved by the authorities of its data account; it takes no additional ones');
  const chains = await kernelChainsFromIntent(c.intent);
  // The end the request sets: an entry good for longer is not what was asked for.
  const inner = c.intent.expiresAt;
  if (inner !== undefined && inner !== null && (typeof inner !== 'string' || !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(inner) || Number.isNaN(Date.parse(inner)))) {
    return unavailable('intent.expiresAt is no time (an ISO 8601 time with its zone)');
  }
  const seconds = (t: Date | string) => Math.floor(new Date(t).getTime() / 1000);
  if (typeof inner === 'string' && c.expiresAt !== undefined && seconds(inner) !== seconds(c.expiresAt)) return unavailable('expiresAt and intent.expiresAt differ');
  const end = c.expiresAt ?? (typeof inner === 'string' ? inner : undefined);
  const order = kernelOrderFromIntent(c.intent);
  try {
    const account = c.intent.account as string | undefined;
    const intent = matchKernelPayment(signingData, { adiUrl: c.adiUrl, chains, ...(account ? { account } : {}), ...(end ? { expiresAt: end } : {}), ...(order ? { order } : {}) });
    const s = await checkGovernanceSigning(signingData, {
      adiUrl: c.adiUrl,
      operations: [{ type: 'write_data', account_url: intent.account, entries: intent.items.map((i) => i.slice(2)) }],
      ...(c.signerPublicKey ? { signerPublicKey: c.signerPublicKey } : {}),
      ...(c.signerKeyPage ? { signerKeyPage: c.signerKeyPage } : {}),
    });
    checkKernelSigningData(signingData, intent, s.hashes.transaction);
    return describeKernelPayment(s, intent, c);
  } catch (e) {
    if (e instanceof CertenSigningDataError || !(e instanceof CertenError)) throw e;
    throw new CertenSigningDataError(`certen: ${e.message}`, SIGNING_DATA_MISMATCH, { ...(e.details as Record<string, unknown> | undefined), rule: e.code });
  }
}

function describeMidnightPayment(leg: KernelIntentLeg, account: string, p: KernelMidnightPayment, chain: string, text: string[]): SigningSummary['legs'][number] {
  const shielded = p.kind === 'shielded';
  const to = shielded ? p.coinKey : p.recipient;
  text.push(`  on ${chain} (chain ${leg.chainId}), from kernel account ${account}, not after ${new Date(Number(leg.notAfter) * 1000).toISOString()}:`);
  if (!/^0x0+$/.test(leg.afterTx)) text.push(`                    only after payment ${leg.afterTx}`);
  text.push(`    ${p.kind} payment of ${p.amount} base units of ${/^0x0+$/.test(p.token) ? 'NIGHT' : `token ${p.token}`} to ${to}${shielded ? ` (encrypted to ${p.encKey})` : ''}`);
  text.push(`    its outcome is attested by ${KERNEL_MIDNIGHT_ATTESTATION}`);
  return {
    legId: `${chain}-1`, role: 'payment', chain, chainId: Number(leg.chainId), from: account, target: to.slice(2), valueWei: p.amount.toString(),
    callData: '0x', callDataBytes: 0, dataHash: kernelKeccak(new Uint8Array(0)), expectedEvents: [], expectedStateSlots: 0,
    midnight: { account: account.slice(2), targetKind: shielded ? 'shielded' : 'user', ...(shielded ? { encryptionKey: p.encKey.slice(2) } : {}), token: p.token.slice(2), deadline: Number(leg.notAfter), executionCommitment: leg.payloadHash },
  };
}

function describeKernelPayment(s: SigningSummary, intent: ReturnType<typeof matchKernelPayment>, c: IntentSigningContext): SigningSummary {
  const when = (t: bigint): string => new Date(Number(t) * 1000).toISOString();
  const end = when(intent.legs.reduce((m, l) => (l.notAfter > m ? l.notAfter : m), 0n));
  const text = [`You are about to sign: a kernel payment${c.intentId ? ` (intent ${c.intentId})` : ''}`, ...s.text.filter((l) => /^  (written to|signed as) /.test(l))];
  const legs = intent.legs.flatMap((leg) => {
    const chain = chainInfo(Number(leg.chainId))?.slug ?? String(leg.chainId);
    if (leg.midnight?.kind === KERNEL_KIND_EXECUTE) return [describeMidnightPayment(leg, leg.midnight.address, leg.midnight.payment, chain, text)];
    text.push(`  on ${chain} (chain ${leg.chainId}), all together or not at all, from kernel account ${leg.kernel}, not after ${when(leg.notAfter)}:`);
    if (!/^0x0+$/.test(leg.afterTx)) text.push(`                    only after payment ${leg.afterTx}`);
    return (leg.calls ?? []).map((call, k) => {
      const bytes = (call.data.length - 2) / 2;
      text.push(`    ${bytes === 0 ? 'plain transfer' : `call with ${bytes} bytes of calldata (${call.data.slice(0, 10)}${bytes > 4 ? '...' : ''})`} to ${call.target}, value ${call.value} wei`);
      return {
        legId: `${chain}-${k + 1}`, role: 'payment', chain, chainId: Number(leg.chainId), from: leg.kernel, target: call.target, valueWei: call.value.toString(),
        callData: call.data, callDataBytes: bytes, dataHash: kernelKeccak(hexBytes(call.data)), expectedEvents: [], expectedStateSlots: 0,
      };
    });
  });
  const order = kernelOrderOf(intent.header.metadata as string | undefined);
  if (order) text.push(`  ${describeKernelOrder(order, intent.legs.map((l) => chainInfo(Number(l.chainId))?.slug ?? String(l.chainId)))}`);
  else if (intent.legs.length > 1) text.push('  each chain runs its part on its own: one may run and another not');
  const asked = (c.intent.legs as Array<{ contractCall?: { expectedEvents?: unknown[] } }>).some((l) => l?.contractCall?.expectedEvents?.length);
  if (asked) text.push('  the events you expect are not part of what is signed; they are looked at after it has run');
  text.push(`  signing hash      ${s.hashes.toSign}`);
  return { ...s, kind: 'kernel payment', ...(c.intentId ? { intentId: c.intentId } : {}), expiresAt: end, legs, operations: [], text };
}

/** Before signing a new intent (`POST /v1/transaction`). */
export async function checkIntentSigning(signingData: unknown, c: IntentSigningContext): Promise<SigningSummary> {
  if (!c.adiUrl) unavailable('the identity\'s ADI is not known, so where the intent must be written cannot be checked');
  if (c.execution === 'kernel') return checkKernelPayment(signingData, c);
  const legs = await legsFromIntent(c.intent);
  return run((v) => v.verifySigningData(signingData, {
    ...(c.intentId ? { intentId: c.intentId } : {}),
    adiUrl: c.adiUrl,
    legs,
    ...(c.signerPublicKey ? { signerPublicKey: c.signerPublicKey } : {}),
    ...(c.signerKeyPage ? { signerKeyPage: c.signerKeyPage } : {}),
    additionalAuthorities: c.additionalAuthorities ?? [],
    ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}),
  }));
}

export interface CosignContext {
  /** The existing transaction the signature is for. */
  transactionHash: string;
  signerPublicKey: string;
  signerKeyPage: string;
  vote: 'approve' | 'reject' | 'abstain';
}

/** Before co-signing a transaction that already exists (`POST /v1/sign`): its own hash, the vote, and the signer. */
export async function checkCosigning(signingData: unknown, c: CosignContext): Promise<SigningSummary> {
  return run((v) => v.verifySigningData(signingData, {
    transactionHash: c.transactionHash.replace(/^acc:\/\//, '').match(/[0-9a-f]{64}/i)?.[0] ?? c.transactionHash,
    signerPublicKey: c.signerPublicKey,
    signerKeyPage: c.signerKeyPage,
    vote: c.vote,
  }, { existing: true }));
}

export interface GovernanceSigningContext {
  adiUrl: string;
  /** The exact account the change is made to (the key page, or the account whose authorities change), when you know it. Without it, any account of the identity passes. */
  principal?: string;
  operations: ExpectedOperation[];
  signerPublicKey?: string;
  signerKeyPage?: string;
  /**
   * Key books you have confirmed, from a source other than the gateway, are already authorities of the account being changed. The gateway pins an account's inherited
   * authorities ahead of an authority it adds (so the account keeps them); the signer's own ADI book is always accepted as such a pin, any other only if named here.
   */
  pinnedAuthorities?: string[];
}

/**
 * Before signing a governance change (`POST /v1/governance`), or before adding a signature to one that is already open (`POST /v1/sign`, with
 * `existing`): the change itself is matched, not only its hash, so it holds also where the gateway opened it with a key it keeps.
 */
export async function checkGovernanceSigning(
  signingData: unknown, c: GovernanceSigningContext, existing?: { transactionHash: string; vote?: 'approve' },
): Promise<SigningSummary> {
  return run((v) => v.verifySigningData(signingData, {
    ...(existing ? { transactionHash: existing.transactionHash, vote: existing.vote ?? 'approve' } : {}),
    adiUrl: c.adiUrl,
    governance: c.operations,
    ...(c.principal ? { principal: c.principal } : {}),
    ...(c.pinnedAuthorities?.length ? { pinnedAuthorities: c.pinnedAuthorities } : {}),
    ...(c.signerPublicKey ? { signerPublicKey: c.signerPublicKey } : {}),
    ...(c.signerKeyPage ? { signerKeyPage: c.signerKeyPage } : {}),
  }, existing ? { existing: true } : {}));
}

/**
 * Rebuild and describe signing data without a request to compare it with: every hash is recomputed and must match, and the summary says what
 * the signature would authorise. It cannot say whether that is what you meant, so it is for inspecting and for a person to read, and signing
 * after it is the person's decision. `existing` is for a co-signature on a transaction that already exists.
 */
export async function inspectSigningData(signingData: unknown, opts: { existing?: boolean; signerPublicKey?: string } = {}): Promise<SigningSummary> {
  return run((v) => v.verifySigningData(signingData, opts.signerPublicKey ? { signerPublicKey: opts.signerPublicKey } : {}, { existing: opts.existing === true }));
}
