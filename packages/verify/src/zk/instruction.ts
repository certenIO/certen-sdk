/**
 * What a leg asks its account to do, read from the payload that the index names, for people and for programs that pay or book on it. It judges nothing: the
 * verdict does not depend on it, and what a called contract then did is another question.
 */
import { big, concat, equal, hex, keccak, tail20, unhex, word, type Hex } from './bytes.js';
import { decodeIndex } from './kernel/derivation.js';
import { decodeTransaction } from './statement/transaction.js';

export interface AskedCall {
  /** The contract or account that is called. */
  to: Hex;
  /** The coin of the chain that goes with the call, in its smallest unit. */
  value: string;
  /** What the call data means, when it has exactly the form of one of three token functions. The contract at `to` need not be a token. */
  token: { function: 'transfer' | 'approve' | 'transferFrom'; from: Hex | null; to: Hex; amount: string } | null;
  data: Hex;
  /** Whether the call had to answer `true` or nothing. Without it, a token that answered `false` was not noticed. */
  checkReturn: boolean;
}
export interface Instruction {
  /** The chain by name, when this verifier knows it. */
  chain: { id: string; name: string | null; testNetwork: boolean | null };
  /** `calls` for a payment or another action; `control` for a change of who may move the account. */
  kind: 'calls' | 'control';
  /** Null for a CONTROL, and for a payload that is not a list of calls in its one right form. */
  calls: AskedCall[] | null;
  /** How many legs the payment has. This is what one of them asks for (`actionKey.legIndex`); a file says nothing of what the others ask for. */
  legCount: number;
}

interface Chain { name: string; coin: string }
/** The chains of the release list. All of them are test networks. */
export const TEST_CHAINS: Readonly<Record<string, Chain>> = {
  2017: { name: 'Telcoin Adiri', coin: 'TEL' },
  84532: { name: 'Base Sepolia', coin: 'ETH' },
  421614: { name: 'Arbitrum Sepolia', coin: 'ETH' },
  11155111: { name: 'Ethereum Sepolia', coin: 'ETH' },
};
const known = (id: string): Chain | undefined => (Object.hasOwn(TEST_CHAINS, id) ? TEST_CHAINS[id] : undefined);
/** `chain 84532 (Base Sepolia, a test network)`. */
export const chainWords = (id: string): string => {
  const c = known(id);
  return `chain ${id}${c === undefined ? '' : ` (${c.name}, a test network)`}`;
};

const w32 = (x: bigint | number): Uint8Array => unhex(word(x));
const pad = (b: Uint8Array): Uint8Array => concat(b, new Uint8Array((32 - (b.length % 32)) % 32));

/** `abi.encode(Call[])`, only in the form that Solidity writes: read, written anew, and compared. Null for anything else. */
export function readCalls(b: Uint8Array): { to: Hex; value: bigint; data: Uint8Array; checkReturn: boolean }[] | null {
  const at = (p: number): Uint8Array => b.subarray(p, p + 32);
  const small = (p: number): number => {
    const x = p + 32 <= b.length ? big(at(p)) : MAX;
    return x > BigInt(b.length) ? -1 : Number(x);
  };
  if (small(0) !== 32) return null;
  const n = small(32);
  if (n < 0 || n * 192 > b.length) return null;
  const calls: { to: Hex; value: bigint; data: Uint8Array; checkReturn: boolean }[] = [];
  const parts: Uint8Array[] = [];
  let next = 32 * n;
  for (let i = 0; i < n; i++) {
    if (small(64 + 32 * i) !== next) return null; // so the parts follow one another, and no byte is read twice
    const p = 64 + next;
    const length = small(p + 160);
    if (length < 0 || p + 192 + length > b.length) return null;
    const [to, check] = [at(p), big(at(p + 128))];
    if (big(to) >> 160n !== 0n || check > 1n) return null;
    const data = b.subarray(p + 192, p + 192 + length);
    const part = concat(to, at(p + 32), w32(160), at(p + 96), at(p + 128), w32(length), pad(data));
    parts.push(part);
    next += part.length;
    calls.push({ to: tail20(hex(to)), value: big(at(p + 32)), data, checkReturn: check === 1n });
  }
  return equal(b, concat(w32(32), w32(n), b.subarray(64, 64 + 32 * n), ...parts)) ? calls : null;
}
const MAX = 1n << 256n;

const TOKEN = { '0xa9059cbb': ['transfer', 2], '0x095ea7b3': ['approve', 2], '0x23b872dd': ['transferFrom', 3] } as const;
function tokenCall(data: Uint8Array): AskedCall['token'] {
  const f = TOKEN[hex(data.subarray(0, 4)) as keyof typeof TOKEN];
  if (f === undefined || data.length !== 4 + 32 * f[1]) return null;
  const w = Array.from({ length: f[1] }, (_, i) => hex(data.subarray(4 + 32 * i, 36 + 32 * i)));
  const who = w.slice(0, -1);
  if (who.some((x) => BigInt(x) >> 160n !== 0n)) return null;
  return { function: f[0], from: f[1] === 3 ? tail20(who[0]!) : null, to: tail20(who.at(-1)!), amount: String(BigInt(w.at(-1)!)) };
}

/** What leg `legIndex` of this transaction asks. Null when its payload is not in the file or is not the one that the index names. */
export function instructionOf(transaction: Hex, legIndex: number): Instruction | null {
  const { items } = decodeTransaction(unhex(transaction));
  const legs = decodeIndex(items[0]!);
  const leg = legs[legIndex];
  const legCount = legs.length;
  const payload = items[legIndex + 1];
  if (leg === undefined || payload === undefined || keccak(payload) !== leg.payloadHash) return null;
  const id = String(leg.chainId);
  const c = known(id);
  const chain = { id, name: c?.name ?? null, testNetwork: c === undefined ? null : true };
  if (leg.kind !== 1) return { chain, kind: 'control', calls: null, legCount };
  const calls = readCalls(payload);
  return { chain, kind: 'calls', legCount, calls: calls && calls.map((x) => ({ to: x.to, value: String(x.value), token: tokenCall(x.data), data: hex(x.data), checkReturn: x.checkReturn })) };
}

const SHOWN = 16;
function callWords(c: AskedCall, coin: string): string {
  const value = c.value === '0' ? '' : ` It sends ${c.value} of the smallest unit of ${coin} with the call.`;
  if (c.data === '0x') return c.value === '0' ? `an empty call to ${c.to}.` : `send ${c.value} of the smallest unit of ${coin} to ${c.to}.`;
  const t = c.token;
  if (t === null) return `call ${c.to} with ${c.data.length / 2 - 1} bytes of data${c.data.length >= 10 ? `, function ${c.data.slice(0, 10)}` : ''}.${value}`;
  const unnoticed = c.checkReturn ? '' : ' Had the token answered "false", the leg would not have noticed.';
  // approve and transferFrom have the same form for a token of single items (an NFT), where the last word is the number of one item
  if (t.function === 'transfer') return `send ${t.amount} units to ${t.to} of the token at ${c.to}, in the token's smallest unit.${unnoticed}${value}`;
  const what = t.function === 'approve' ? `allow ${t.to} to take up to ${t.amount}` : `send ${t.amount} from ${t.from} to ${t.to}`;
  return `${what}, of the token at ${c.to}. The number is an amount in the token's smallest unit, or the number of one item if the token is an NFT.${unnoticed}${value}`;
}
export const ASKED = 'Asked for, and ';
/** The same where nobody showed that anyone signed. */
export const SAID = "The file's transaction says, and it was ";
/** Lines for people. `ran`: whether the leg ran; null when that is not established. `signed`: whether it is shown that Accumulate executed the transaction. */
export function instructionLines(x: Instruction | null, ran: boolean | null, signed = true): string[] {
  const asks = ran === null ? 'The file asks for' : signed ? `${ASKED}${ran ? 'run' : 'not done'}` : `${SAID}${ran ? '' : 'not '}run`;
  if (x === null) return ['What the leg asks for is not in this file.'];
  if (x.kind === 'control') return [`${asks}: a CONTROL. It can change who may move this account.`];
  if (x.calls === null) return ['What the leg asks for has a form that this verifier cannot read.'];
  if (x.calls.length === 0) return [`${asks}: nothing. The list of calls is empty.`];
  const coin = known(x.chain.id)?.coin ?? "the chain's coin";
  const more = x.calls.length - SHOWN;
  return [...x.calls.slice(0, SHOWN).map((c) => `${asks}: ${callWords(c, coin)}`), ...(more > 0 ? [`And ${more} more calls: see \`instruction\` in the JSON.`] : [])];
}
