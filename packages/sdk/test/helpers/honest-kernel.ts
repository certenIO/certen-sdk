import { buildKernelIntent, claimsOfRequest, kernelChainsFromIntent, kernelOrderFromIntent, type BuildKernelIntentParams, type KernelEvmReader, type KernelLegOrder } from '../../src/index.js';
import { kernelKeccak } from '../../src/kernel/wire.js';
import { gatewayEffectRefusal } from './gateway-effect-rule.js';
import { honestGovernance } from './honest-gateway.js';

export const ADI = 'acc://seller-bot.acme';
export const KERNEL = `0x${'ab'.repeat(20)}`;
export const KERNEL2 = `0x${'ac'.repeat(20)}`;
const evm: KernelEvmReader = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };

export type Params = Pick<BuildKernelIntentParams, 'principalOrControlUrl' | 'legs' | 'notAfter' | 'notBefore' | 'order' | 'metadata' | 'claims'>;
/**
 * A gateway's answer to a kernel payment: its reading of the request, then what `change` makes of it, then a transaction whose hashes all agree.
 * A contract call that names no effect is refused, as the gateway refuses it.
 * The legs come from the SDK's own reading, so a test of that reading states its calls itself.
 */
export async function honestKernel(
  body: any, o: { change?: (p: Params) => void; more?: Record<string, unknown>; /** The approvers that the header names, in place of those asked for. */ approvers?: string[]; publicKey?: string; adi?: string } = {},
): Promise<{ status: number; body: any }> {
  const refused = gatewayEffectRefusal(body.intent, KERNEL);
  if (refused) return refused;
  const adi = o.adi ?? ADI;
  const chains = await kernelChainsFromIntent(body.intent);
  const p: Params = {
    principalOrControlUrl: `${adi}/kernel`,
    legs: chains.map((c) => ({ chainId: c.chainId, kernel: c.from ?? (c.chainId === 84532 ? KERNEL : KERNEL2), calls: c.calls.map((x) => ({ ...x })), ...(c.afterTx ? { afterTx: c.afterTx } : {}) })),
    ...(body.expires_at ? { notAfter: Math.floor(Date.parse(body.expires_at) / 1000) } : {}),
  };
  // As the gateway: an order between chains is asked for by the intent and written in the header (C06-A8).
  let order: KernelLegOrder | null = null;
  try { order = kernelOrderFromIntent(body.intent); } catch { order = null; }
  if (order) p.order = order;
  // And so are the claims of the request.
  const claims = claimsOfRequest(adi, body.intent, body.subject);
  if (claims) p.claims = claims;
  o.change?.(p);
  const k = await buildKernelIntent({ ...p, evm });
  const g: any = honestGovernance({ type: 'write_data', account_url: k.account, entries: k.items.map((i) => i.slice(2)) }, adi, {
    publicKey: o.publicKey ?? body.signer_public_key, ...(k.header.metadata ? { headerMetadata: String(k.header.metadata).slice(2) } : {}),
    // As the gateway of release 5: beside the intent, or in it.
    headerAuthorities: o.approvers ?? body.additional_authorities ?? body.intent.additionalAuthorities ?? [] });
  return { status: 201, body: {
    intent_id: 'intent-1', status: 'signing_required', execution: 'kernel', signing_mode: 'external', submit_url: '/v1/transaction/intent-1/signature', warnings: [{ code: 'order_unset', message: 'another payment is open' }],
    signing_data: { ...g.body.signing_data, kernel: { account: k.account, items: k.items } }, ...o.more,
  } };
}

/** The same for a request that pays the zero address, which the SDK's own builder refuses: another builder's entry, made by changing the target in the bytes and every hash after it. */
export async function honestToZero(body: any, publicKey: string): Promise<{ status: number; body: any }> {
  const [zero, there] = ['00'.repeat(20), 'e7'.repeat(20)];
  const r = await honestKernel(JSON.parse(JSON.stringify(body).replaceAll(zero, there)), { publicKey });
  const { account, items } = r.body.signing_data.kernel as { account: string; items: string[] };
  const payload = items[1]!.replaceAll(there, zero) as `0x${string}`;
  const index = items[0]!.replace(kernelKeccak(Buffer.from(items[1]!.slice(2), 'hex')).slice(2), kernelKeccak(Buffer.from(payload.slice(2), 'hex')).slice(2));
  const g: any = honestGovernance({ type: 'write_data', account_url: account, entries: [index, payload].map((i) => i.slice(2)) }, ADI, { publicKey });
  r.body.signing_data = { ...g.body.signing_data, kernel: { account, items: [index, payload] } };
  return r;
}
