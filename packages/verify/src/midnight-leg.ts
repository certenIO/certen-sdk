/**
 * A leg on a Midnight network, as the CERTEN validators admit it (independant_validator pkg/consensus/midnight_member.go) and its account executes
 * it: one transfer from a CERTEN account contract, unshielded to a user address, or (a version 2 account's executeShielded) a shielded coin of a
 * shielded token to a user's shielded address. There is no calldata and there are no EVM events; what binds the leg is its execution commitment,
 * recomputed here from the fields a person is shown:
 *
 *   SHA-256("certen:mn:commit:v1" ‖ chainId (u64 BE) ‖ kind (0x01 user, 0x02 contract) ‖ recipient (32) ‖ token (32) ‖ amount (u128 BE))
 *   SHA-256("certen:mn:commit:v1" ‖ chainId (u64 BE) ‖ 0x03 ‖ coinKey (32) ‖ token (32) ‖ amount (u128 BE) ‖ encryptionKey (32))   (shielded)
 *
 * The kind byte fixes the length, so both encodings are unambiguous (pkg/midnight ExecutionCommitment, ShieldedExecutionCommitment).
 *
 * A contract recipient is refused: a Midnight contract receives unshielded tokens only through its own circuit in the same transaction, which an
 * account transfer does not make, so the ledger rejects it (and the validators refuse it).
 */
import { sha256 } from '@noble/hashes/sha2';

/** CERTEN's reserved ids for the Midnight networks: mainnet, Preview, Preprod, the local network. */
export const MIDNIGHT_CHAIN_IDS: ReadonlySet<number> = new Set([6436000, 6436001, 6436002, 6436099]);

export const isMidnightChainId = (id: number): boolean => MIDNIGHT_CHAIN_IDS.has(id);

export const MIDNIGHT_COMMITMENT_DOMAIN = 'certen:mn:commit:v1';

/** The reason a contract recipient is refused, word for word as the validator, gateway and SDK state it. */
export const MIDNIGHT_CONTRACT_RECIPIENT_REASON =
  'pays a contract: a Midnight contract receives unshielded tokens only through its own circuit in the same transaction, which an account transfer does not make; pay a user address';

const MAX_U128 = (1n << 128n) - 1n;

/** 32 bytes from 64 hex digits (an optional 0x is accepted, as the validator's ParseHex32 does). undefined when not exactly that. */
export function hex32(v: unknown): Uint8Array | undefined {
  if (typeof v !== 'string') return undefined;
  const h = v.startsWith('0x') || v.startsWith('0X') ? v.slice(2) : v;
  if (!/^[0-9a-fA-F]{64}$/.test(h)) return undefined;
  return Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
}

const be = (v: bigint, bytes: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
};

function commit(parts: Uint8Array[]): Uint8Array {
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return sha256(buf);
}

/** The execution commitment of an unshielded transfer (see the header). amount must be in [1, 2^128). */
export function midnightExecutionCommitment(chainId: number | bigint, kind: 'user' | 'contract', recipient: Uint8Array, token: Uint8Array, amount: bigint): Uint8Array {
  if (recipient.length !== 32 || token.length !== 32) throw new RangeError('recipient and token are 32 bytes');
  if (amount < 1n || amount > MAX_U128) throw new RangeError('amount must be in [1, 2^128)');
  return commit([new TextEncoder().encode(MIDNIGHT_COMMITMENT_DOMAIN), be(BigInt(chainId), 8), Uint8Array.of(kind === 'user' ? 1 : 2), recipient, token, be(amount, 16)]);
}

/**
 * The execution commitment of a shielded transfer (see the header): to the shielded address (coin public key, encryption public key), both
 * non-zero, of a shielded token. amount must be in [1, 2^128); the validators further refuse a shielded leg above 2^64 - 1, the largest coin.
 */
export function midnightShieldedExecutionCommitment(chainId: number | bigint, coinKey: Uint8Array, encryptionKey: Uint8Array, token: Uint8Array, amount: bigint): Uint8Array {
  if (coinKey.length !== 32 || encryptionKey.length !== 32 || token.length !== 32) throw new RangeError('coin key, encryption key and token are 32 bytes');
  if (amount < 1n || amount > MAX_U128) throw new RangeError('amount must be in [1, 2^128)');
  if (coinKey.every((b) => b === 0) || encryptionKey.every((b) => b === 0)) throw new RangeError('a shielded recipient needs a coin key and an encryption key');
  return commit([new TextEncoder().encode(MIDNIGHT_COMMITMENT_DOMAIN), be(BigInt(chainId), 8), Uint8Array.of(3), coinKey, token, be(amount, 16), encryptionKey]);
}
