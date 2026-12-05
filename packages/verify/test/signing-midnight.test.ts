import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  midnightExecutionCommitment,
  midnightShieldedExecutionCommitment,
  reconstructSigning,
  verifySigningData,
  SigningDataMismatch,
  MIDNIGHT_CONTRACT_RECIPIENT_REASON,
} from '../src/index.js';

/**
 * Sign what you see on a Midnight network. The transaction is a real CERTEN intent from the Kermit testnet (the single-leg native transfer vector)
 * with its cross-chain blob replaced by a Midnight leg; every hash is rebuilt by the recipe signing.test.ts proves against the network.
 */
const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/signing-vectors.json', import.meta.url), 'utf8')) as {
  vectors: { label: string; transaction: any; onChainSignature: Record<string, any> }[];
};
const base = vectors.find((v) => v.label === 'single-leg-native-transfer')!;
const metadata = {
  type: 'ed25519', public_key: base.onChainSignature.publicKey, signer: base.onChainSignature.signer,
  signer_version: base.onChainSignature.signerVersion, timestamp_us: base.onChainSignature.timestamp,
};

const CHAIN = 6436099;
const ACCOUNT = '9a'.repeat(32);
const RECIPIENT = '11'.repeat(32);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const commit = (amount: bigint, recipient = RECIPIENT) =>
  `0x${hex(midnightExecutionCommitment(CHAIN, 'user', Buffer.from(recipient, 'hex'), new Uint8Array(32), amount))}`;

type Leg = Record<string, any>;
const goodLeg = (): Leg => ({
  legId: 'leg-1', chainId: CHAIN, chain: 'midnight-local', from: ACCOUNT, deadline_timestamp: 1796290000,
  executionPayload: { target: RECIPIENT, targetKind: 'user', token: '', value: '1250000', chainId: CHAIN, callData: '', dataHash: '', executionCommitment: commit(1_250_000n) },
});

/** Signing data for the base transaction with these legs as its cross-chain blob. */
function signingData(legs: Leg[]) {
  const tx = structuredClone(base.transaction);
  const data: string[] = tx.body.entry.data;
  const cross = JSON.parse(Buffer.from(data[1], 'hex').toString('utf8'));
  cross.legs = legs;
  data[1] = Buffer.from(JSON.stringify(cross), 'utf8').toString('hex');
  const intent = JSON.parse(Buffer.from(data[0], 'hex').toString('utf8'));
  if (intent.leg_count !== undefined) {
    intent.leg_count = legs.length;
    data[0] = Buffer.from(JSON.stringify(intent), 'utf8').toString('hex');
  }
  const r = reconstructSigning(tx, metadata);
  return { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: tx, signature_metadata: metadata };
}

const refusal = (f: () => unknown): SigningDataMismatch => {
  try { f(); } catch (e) { if (e instanceof SigningDataMismatch) return e; throw e; }
  throw new Error('accepted');
};

describe('a Midnight leg', () => {
  it('commits as the validator computes it (Go midnight.ExecutionCommitment: chain 6436099, user 32x0x11, NIGHT, 1250000)', () => {
    expect(commit(1_250_000n)).toBe('0xc4b919c908736c2a3e99d8353c9d7d1349bce70da43d1303e1bac8c3a58d9453');
  });

  it('is accepted as the SDK asks for it, and the summary states what the account will execute', () => {
    const s = verifySigningData(signingData([goodLeg()]), { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250000', callData: '0x' }] });
    expect(s.legs).toHaveLength(1);
    expect(s.legs[0]).toMatchObject({
      chainId: CHAIN, from: ACCOUNT, target: RECIPIENT, valueWei: '1250000', callData: '', callDataBytes: 0,
      midnight: { account: ACCOUNT, targetKind: 'user', token: '00'.repeat(32), deadline: 1796290000, executionCommitment: commit(1_250_000n) },
    });
  });

  it('is refused when the request differs from what it moves', () => {
    const sd = signingData([goodLeg()]);
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250001', callData: '0x' }] })).field).toBe('legs[0].value');
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: CHAIN, target: '22'.repeat(32), value: '1250000', callData: '0x' }] })).field).toBe('legs[0].target');
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250000', callData: '0x12' }] })).field).toBe('legs[0].callData');
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: 6436002, target: RECIPIENT, value: '1250000' }] })).field).toBe('legs[0].chainId');
  });

  const bad: [string, (l: Leg) => void, string, string?][] = [
    ['a commitment to another amount', (l) => { l.executionPayload.value = '1250001'; }, 'legs[0].executionPayload.executionCommitment'],
    ['a commitment to another recipient', (l) => { l.executionPayload.target = '22'.repeat(32); }, 'legs[0].executionPayload.executionCommitment'],
    ['a commitment to another token', (l) => { l.executionPayload.token = '33'.repeat(32); }, 'legs[0].executionPayload.executionCommitment'],
    ['a contract recipient', (l) => { l.executionPayload.targetKind = 'contract'; }, 'legs[0].executionPayload.targetKind', MIDNIGHT_CONTRACT_RECIPIENT_REASON],
    ['an unknown recipient kind', (l) => { l.executionPayload.targetKind = 'wallet'; }, 'legs[0].executionPayload.targetKind'],
    ['calldata', (l) => { l.executionPayload.callData = '0x00'; }, 'legs[0].executionPayload.callData'],
    ['a data hash', (l) => { l.executionPayload.dataHash = '0x' + '00'.repeat(32); }, 'legs[0].executionPayload.dataHash'],
    ['EVM events', (l) => { l.executionPayload.expectedEvents = [{ contract: '0x', topic0: '0x' }]; }, 'legs[0].executionPayload'],
    ['a short recipient', (l) => { l.executionPayload.target = '1234'; }, 'legs[0].executionPayload.target'],
    ['a short account', (l) => { l.from = '0x1234'; }, 'legs[0].from'],
    ['no deadline', (l) => { delete l.deadline_timestamp; }, 'legs[0].deadline_timestamp'],
    ['a zero amount', (l) => { l.executionPayload.value = '0'; }, 'legs[0].executionPayload.value'],
    ['an amount of 2^128', (l) => { l.executionPayload.value = (1n << 128n).toString(); }, 'legs[0].executionPayload.value'],
    ['a leg naming another chain', (l) => { l.chainId = 6436002; }, 'legs[0].chainId'],
  ];
  for (const [name, mutate, field, reason] of bad) {
    it(`is refused with ${name}`, () => {
      const leg = goodLeg();
      mutate(leg);
      const e = refusal(() => verifySigningData(signingData([leg]), {}));
      expect(e.field).toBe(field);
      if (reason) expect(e.message).toContain(reason);
    });
  }

  it('is refused beside another leg: an intent on Midnight has exactly one', () => {
    const evm = { legId: 'leg-2', chainId: 11155111, executionPayload: { target: '0x32422604b797f0a135d8F28B84Ce72EefA185FC8', value: '1', chainId: 11155111, callData: '0x', dataHash: '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470' } };
    expect(refusal(() => verifySigningData(signingData([goodLeg(), evm]), {})).field).toBe('legs');
    expect(refusal(() => verifySigningData(signingData([evm, goodLeg()]), {})).field).toBe('legs');
  });
});

/**
 * A shielded Midnight leg (Phase B): a shielded coin of a shielded token, paid to a shielded address (coin public key, encryption public key) by a
 * version 2 account's executeShielded. It is checked as the validator's MidnightMemberFor checks it (pkg/consensus/midnight_member.go).
 */
describe('a shielded Midnight leg', () => {
  const COIN = '34d93d47d05ccd6e5ed022d075d880d61accbaff4d41b14c6d5b4da77f9cdeda';
  const ENC = '0c5cfbf4feb6bc72c4af36d3131c3bbac72657f29f4fbf82197755606433ac9e';
  const TOKEN = '6ac0f1c3e57dce7914db621fb1f366dc055f030737a83bcf698d4986363ec32d';
  const b = (h: string) => Buffer.from(h, 'hex');
  const shieldedCommit = (amount: bigint, coin = COIN, enc = ENC, token = TOKEN) => `0x${hex(midnightShieldedExecutionCommitment(CHAIN, b(coin), b(enc), b(token), amount))}`;
  const shieldedLeg = (): Leg => ({
    legId: 'leg-1', chainId: CHAIN, chain: 'midnight-local', from: ACCOUNT, deadline_timestamp: 1796290000,
    executionPayload: {
      target: COIN, targetKind: 'shielded', targetEncryptionKey: ENC, token: TOKEN, value: '60', chainId: CHAIN, callData: '', dataHash: '',
      executionCommitment: shieldedCommit(60n),
    },
  });

  it('commits as the validator computes it (Go midnight.ShieldedExecutionCommitment vectors)', () => {
    const k = (x: number) => new Uint8Array(32).fill(x);
    expect(hex(midnightShieldedExecutionCommitment(6436099, k(0x77), k(0x78), k(0x5e), 40n))).toBe('214c33ce251ebf3625455c0918a0835d2d44efbf22e19833a40600e649b3584a');
    expect(hex(midnightShieldedExecutionCommitment(6436001, k(0x77), k(0x78), k(0x5e), (1n << 64n) - 1n))).toBe('67b18980cfcd0ce14c7d9c9e33474eb8398316703842ddbb51a396b5d6474ddb');
    // Kind 0x03 and the appended encryption key make it another commitment than an unshielded one to the coin key.
    expect(hex(midnightShieldedExecutionCommitment(6436099, k(0x77), k(0x78), k(0x5e), 40n))).not.toBe(hex(midnightExecutionCommitment(6436099, 'user', k(0x77), k(0x5e), 40n)));
  });

  it('refuses to commit to a zero key, a short key or an amount outside [1, 2^128)', () => {
    const k = (x: number, n = 32) => new Uint8Array(n).fill(x);
    expect(() => midnightShieldedExecutionCommitment(CHAIN, k(0), k(0x78), k(0x5e), 1n)).toThrow(/coin key and an encryption key/);
    expect(() => midnightShieldedExecutionCommitment(CHAIN, k(0x77), k(0), k(0x5e), 1n)).toThrow(/coin key and an encryption key/);
    expect(() => midnightShieldedExecutionCommitment(CHAIN, k(0x77, 31), k(0x78), k(0x5e), 1n)).toThrow(/32 bytes/);
    expect(() => midnightShieldedExecutionCommitment(CHAIN, k(0x77), k(0x78), k(0x5e), 0n)).toThrow(/amount/);
    expect(() => midnightShieldedExecutionCommitment(CHAIN, k(0x77), k(0x78), k(0x5e), 1n << 128n)).toThrow(/amount/);
  });

  it('is accepted as asked for, and the summary states the shielded address, token and commitment', () => {
    const s = verifySigningData(signingData([shieldedLeg()]), { legs: [{ chainId: CHAIN, target: COIN, value: '60', callData: '0x', encryptionKey: `0x${ENC.toUpperCase()}` }] });
    expect(s.legs[0]).toMatchObject({
      chainId: CHAIN, from: ACCOUNT, target: COIN, valueWei: '60', callData: '', callDataBytes: 0,
      midnight: { account: ACCOUNT, targetKind: 'shielded', encryptionKey: ENC, token: TOKEN, deadline: 1796290000, executionCommitment: shieldedCommit(60n) },
    });
    expect(s.text.join('\n')).toContain(`shielded: coin key ${COIN}, encryption key ${ENC}, token ${TOKEN}`);
  });

  it('accepts the largest shielded coin, 2^64 - 1', () => {
    const leg = shieldedLeg();
    leg.executionPayload.value = ((1n << 64n) - 1n).toString();
    leg.executionPayload.executionCommitment = shieldedCommit((1n << 64n) - 1n);
    expect(verifySigningData(signingData([leg]), {}).legs[0].valueWei).toBe('18446744073709551615');
  });

  it('is refused when the request names another encryption key than the leg pays', () => {
    const sd = signingData([shieldedLeg()]);
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: CHAIN, target: COIN, value: '60', encryptionKey: '79'.repeat(32) }] })).field).toBe('legs[0].encryptionKey');
    expect(refusal(() => verifySigningData(sd, { legs: [{ chainId: CHAIN, target: '79'.repeat(32), value: '60' }] })).field).toBe('legs[0].target');
  });

  it('is refused when the request names another token than the leg moves, though the commitment is honest to the leg', () => {
    const want = { chainId: CHAIN, target: COIN, value: '60', encryptionKey: ENC };
    const sd = signingData([shieldedLeg()]);
    expect(verifySigningData(sd, { legs: [{ ...want, token: `0x${TOKEN.toUpperCase()}` }] }).legs[0].midnight!.token).toBe(TOKEN);
    const e = refusal(() => verifySigningData(sd, { legs: [{ ...want, token: '5e'.repeat(32) }] }));
    expect(e.field).toBe('legs[0].token');
    // An unshielded leg moving NIGHT is refused when another token was asked for, and accepted for NIGHT's all-zero type.
    const night = signingData([goodLeg()]);
    expect(refusal(() => verifySigningData(night, { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250000', token: TOKEN }] })).field).toBe('legs[0].token');
    expect(verifySigningData(night, { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250000', token: '00'.repeat(32) }] }).legs).toHaveLength(1);
  });

  it('is refused when an unshielded leg is asked for with an encryption key', () => {
    expect(refusal(() => verifySigningData(signingData([goodLeg()]), { legs: [{ chainId: CHAIN, target: RECIPIENT, value: '1250000', encryptionKey: ENC }] })).field).toBe('legs[0].encryptionKey');
  });

  const badShielded: [string, (l: Leg) => void, string, string?][] = [
    ['a commitment to another encryption key', (l) => { l.executionPayload.targetEncryptionKey = '79'.repeat(32); }, 'legs[0].executionPayload.executionCommitment'],
    ['a commitment to another coin key', (l) => { l.executionPayload.target = '79'.repeat(32); }, 'legs[0].executionPayload.executionCommitment'],
    ['a commitment to another token', (l) => { l.executionPayload.token = '5e'.repeat(32); }, 'legs[0].executionPayload.executionCommitment'],
    ['a commitment to another amount', (l) => { l.executionPayload.value = '61'; }, 'legs[0].executionPayload.executionCommitment'],
    ['the unshielded commitment to the coin key', (l) => { l.executionPayload.executionCommitment = `0x${hex(midnightExecutionCommitment(CHAIN, 'user', b(COIN), b(TOKEN), 60n))}`; }, 'legs[0].executionPayload.executionCommitment'],
    ['no encryption key', (l) => { delete l.executionPayload.targetEncryptionKey; }, 'legs[0].executionPayload.targetEncryptionKey'],
    ['a short encryption key', (l) => { l.executionPayload.targetEncryptionKey = '1234'; }, 'legs[0].executionPayload.targetEncryptionKey'],
    ['a zero encryption key', (l) => { l.executionPayload.targetEncryptionKey = '00'.repeat(32); }, 'legs[0].executionPayload.targetEncryptionKey', 'a coin key and an encryption key'],
    ['a zero coin key', (l) => { l.executionPayload.target = '00'.repeat(32); }, 'legs[0].executionPayload.target', 'a coin key and an encryption key'],
    ['a short coin key', (l) => { l.executionPayload.target = '1234'; }, 'legs[0].executionPayload.target'],
    ['no token (there is no shielded NIGHT)', (l) => { l.executionPayload.token = ''; }, 'legs[0].executionPayload.token', 'there is no shielded NIGHT'],
    ['an absent token', (l) => { delete l.executionPayload.token; }, 'legs[0].executionPayload.token', 'there is no shielded NIGHT'],
    ['the all-zero token', (l) => { l.executionPayload.token = '00'.repeat(32); }, 'legs[0].executionPayload.token', 'never all zero'],
    ['a malformed token', (l) => { l.executionPayload.token = 'xyz'; }, 'legs[0].executionPayload.token'],
    ['an amount above the largest shielded coin', (l) => { l.executionPayload.value = (1n << 64n).toString(); }, 'legs[0].executionPayload.value', 'the largest shielded coin'],
    ['a zero amount', (l) => { l.executionPayload.value = '0'; }, 'legs[0].executionPayload.value'],
    ['no deadline', (l) => { delete l.deadline_timestamp; }, 'legs[0].deadline_timestamp'],
  ];
  for (const [name, mutate, field, reason] of badShielded) {
    it(`is refused with ${name}`, () => {
      const leg = shieldedLeg();
      mutate(leg);
      const e = refusal(() => verifySigningData(signingData([leg]), {}));
      expect(e.field).toBe(field);
      if (reason) expect(e.message).toContain(reason);
    });
  }

  it('refuses an encryption key on a user leg: only a shielded recipient has one', () => {
    const leg = goodLeg();
    leg.executionPayload.targetEncryptionKey = ENC;
    const e = refusal(() => verifySigningData(signingData([leg]), {}));
    expect(e.field).toBe('legs[0].executionPayload.targetEncryptionKey');
    expect(e.message).toContain('only a shielded one has one');
    // An empty one is no encryption key.
    leg.executionPayload.targetEncryptionKey = '';
    expect(verifySigningData(signingData([leg]), {}).legs[0].midnight).toMatchObject({ targetKind: 'user' });
    expect(verifySigningData(signingData([leg]), {}).legs[0].midnight!.encryptionKey).toBeUndefined();
  });
});
