import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  midnightExecutionCommitment,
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
