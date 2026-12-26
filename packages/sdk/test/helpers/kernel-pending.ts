import { readFileSync } from 'node:fs';
import { buildKernelIntent, encodeKernelIndex, encodeKernelMidnightPayload, kernelKeccak, midnightKernelWord, type BuildKernelIntentParams, type KernelMidnightPayload } from '../../src/index.js';
import { honestCosign, honestGovernance } from './honest-gateway.js';
import { ADI, KERNEL } from './honest-kernel.js';

/** Kernel entries that wait on Accumulate for a further signature, as the gateway returns them for one. */
export const ACCOUNT = `${ADI}/kernel`;
export const CONTROL = `${ADI}/kernel-control`;
export const PAYEE = `0x${'22'.repeat(20)}`;
export const VERIFIER = `0x${'5a'.repeat(20)}`;
export const CODE = `0x${'5b'.repeat(32)}`;
export const SECOND = { publicKey: '12'.repeat(32), page: 'acc://bank.acme/book/1' };
export const now = () => Math.floor(Date.now() / 1000);

export interface Pending { transaction: any; txid: string }
const evm = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };

/** The transaction that a first signer opened with these items. */
export function pending(account: string, items: string[]): Pending {
  const t = honestGovernance({ type: 'write_data', account_url: account, entries: items.map((i) => i.replace(/^0x/, '')) }, ADI).body.signing_data;
  return { transaction: t.transaction, txid: t.transaction_hash };
}

export async function payment(o: Partial<BuildKernelIntentParams> & { to?: string; value?: bigint; chainId?: number; data?: string } = {}): Promise<Pending> {
  const { to = PAYEE, value = 1000n, chainId = 84532, data = '0x', ...more } = o;
  const k = await buildKernelIntent({ principalOrControlUrl: ACCOUNT, evm, legs: [{ chainId, kernel: KERNEL, calls: [{ target: to, value, data }] }], ...more } as BuildKernelIntentParams);
  return pending(k.account, k.items);
}

export const control = async (ops: unknown[] = [{ kind: 'add', addr: VERIFIER, codeHash: CODE }, { kind: 'remove', addr: PAYEE }]): Promise<Pending> => {
  const k = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm, legs: [{ chainId: 84532, kernel: KERNEL, ops, salt: `0x${'01'.repeat(32)}` }] } as BuildKernelIntentParams);
  return pending(k.account, k.items);
};

const V = JSON.parse(readFileSync(new URL('../fixtures/kernel/midnight-payloads.json', import.meta.url), 'utf8'));
export const MIDNIGHT = V.address as string;
/** The Midnight cases of the validators' Go code, with a window that is open now. */
export function midnight(kind: 'unshielded' | 'shielded' | 'control'): { tx: Pending; given: any } {
  const g = V.good.find((x: any) => (kind === 'control' ? x.kind === 2 && x.added : x.kind === 1 && (x.payment.tag === 2) === (kind === 'shielded')));
  const p: KernelMidnightPayload = g.kind === 1
    ? { address: V.address, kind: 1, payment: { kind, token: g.payment.color, amount: BigInt(g.payment.amount), recipient: g.payment.recipient, coinKey: g.payment.coinKey, encKey: g.payment.encKey } } as KernelMidnightPayload
    : { address: V.address, kind: 2, salt: g.control.salt, ops: g.control.ops.map((o: any) => ({ op: o.op === 1 ? 'add' : 'remove', id: o.id })), added: { keys: g.added.keys.map((k: any) => ({ x: BigInt(k.x), y: BigInt(k.y) })), powers: g.added.powers, threshold: g.added.threshold } };
  const item = encodeKernelMidnightPayload(p, BigInt(V.network));
  const index = encodeKernelIndex([{ chainId: BigInt(V.network), kernel: midnightKernelWord(V.address), kind: g.kind, payloadHash: kernelKeccak(item), epoch: g.epoch, notBefore: BigInt(now() - 60), notAfter: BigInt(now() + 7200), afterTx: `0x${'00'.repeat(32)}` }]);
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
  return { tx: pending(g.kind === 1 ? ACCOUNT : CONTROL, [hex(index), hex(item)]), given: g };
}

/** The signing data for a vote of the second signer. */
export const votes = { approve: 'accept', reject: 'reject', abstain: 'abstain' } as const;
export const cosignData = (tx: { transaction: any }, vote: keyof typeof votes, page = SECOND.page, publicKey = SECOND.publicKey) =>
  honestCosign({ transaction: tx.transaction, txid: '' }, { publicKey, signer: page, vote: votes[vote] }).body.signing_data;

/** The items of a payment to `payee` as another builder would write them when nobody is paid: the zero address, and an index that names the payload. */
export function toNobody(items: string[], payee = PAYEE): string[] {
  const [index, item] = items.map((i) => i.toLowerCase().replace(/^0x/, '')) as [string, string];
  const hash = (hex: string) => String(kernelKeccak(Buffer.from(hex, 'hex'))).replace(/^0x/, '');
  const burnt = item.replace(payee.slice(2), '00'.repeat(20));
  if (burnt === item || !index.includes(hash(item))) throw new Error('fixture: not a payment to this payee');
  return [index.replace(hash(item), hash(burnt)), burnt];
}

/** The same transaction with one byte of an item changed: its index then names another payload, and nobody can read it. */
export function broken(tx: Pending): Pending {
  const data = [...tx.transaction.body.entry.data];
  data[1] = data[1].slice(0, -2) + (data[1].endsWith('00') ? '01' : '00');
  return pending(tx.transaction.header.principal, data);
}
