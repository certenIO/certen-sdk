import { buildKernelIntent, kernelChainsFromIntent, kernelOrderFromIntent, type BuildKernelIntentParams, type KernelEvmReader, type KernelLegOrder } from '../../src/index.js';
import { honestGovernance } from './honest-gateway.js';

export const ADI = 'acc://seller-bot.acme';
export const KERNEL = `0x${'ab'.repeat(20)}`;
export const KERNEL2 = `0x${'ac'.repeat(20)}`;
const evm: KernelEvmReader = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };

export type Params = Pick<BuildKernelIntentParams, 'principalOrControlUrl' | 'legs' | 'notAfter' | 'notBefore' | 'order' | 'metadata'>;
/**
 * A gateway's answer to a kernel payment: its reading of the request, then what `change` makes of it, then a transaction whose hashes all agree.
 * The legs come from the SDK's own reading, so a test of that reading states its calls itself.
 */
export async function honestKernel(
  body: any, o: { change?: (p: Params) => void; more?: Record<string, unknown>; publicKey?: string; adi?: string } = {},
): Promise<{ status: number; body: any }> {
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
  o.change?.(p);
  const k = await buildKernelIntent({ ...p, evm });
  const g: any = honestGovernance({ type: 'write_data', account_url: k.account, entries: k.items.map((i) => i.slice(2)) }, adi, {
    publicKey: o.publicKey ?? body.signer_public_key, ...(k.header.metadata ? { headerMetadata: String(k.header.metadata).slice(2) } : {}) });
  return { status: 201, body: {
    intent_id: 'intent-1', status: 'signing_required', execution: 'kernel', signing_mode: 'external', submit_url: '/v1/transaction/intent-1/signature', warnings: [{ code: 'order_unset', message: 'another payment is open' }],
    signing_data: { ...g.body.signing_data, kernel: { account: k.account, items: k.items } }, ...o.more,
  } };
}
