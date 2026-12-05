import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as runtime from '@midnightntwrk/onchain-runtime-v4';
import {
  verifyMidnightExecutionProof,
  midnightTransferLeaf,
  midnightObservationResultHash,
  parseMidnightTransfer,
  readMidnightAccount,
  MIDNIGHT_ACCOUNT_VERIFIER_KEYS,
  MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION,
  MIDNIGHT_EXECUTION_REASONS as R,
  MIDNIGHT_FINALITY_STATEMENT,
} from '../src/index.js';
import type { MidnightExecutionProof } from '../src/index.js';

/**
 * A Midnight leg's component 5, judged as certen-validator pkg/proof VerifyMidnightExecutionProof judges it. The fixture is a real settlement on Midnight
 * Preview: the bundle the gateway serves for CERTEN proof 58e2891e (intent b6db83ae, 1.25 NIGHT from a CERTEN account), whose leaf and result hash the
 * validators computed in Go. Verifying it as written proves the TypeScript leaf, result hash and account reading agree with Go's on chain data.
 */
const fx = JSON.parse(readFileSync(new URL('./fixtures/midnight-execution-preview.json', import.meta.url), 'utf8')) as {
  component: MidnightExecutionProof;
  otherAccountState: { chainId: string; state: string };
};
const fresh = (): MidnightExecutionProof => structuredClone(fx.component);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const verify = (c: unknown) => verifyMidnightExecutionProof(c, { runtime: runtime as never });

/** Re-derives the leaf and result hash after a change, so the check under test is the one that refuses. */
function reseal(c: MidnightExecutionProof): MidnightExecutionProof {
  c.leaf = hex(midnightTransferLeaf(parseMidnightTransfer(c.transfer)));
  c.result_hash = hex(midnightObservationResultHash({
    txHash: c.tx_hash, height: BigInt(c.block_height), blockHash: c.block_hash, blockTimeMillis: BigInt(c.block_time), status: c.status,
    calls: c.calls.map((x) => ({ address: Buffer.from(x.address, 'hex'), entryPoint: x.entry_point, state: Buffer.from(x.state, 'hex') })),
    outputs: c.outputs.map((o) => ({ owner: Buffer.from(o.owner, 'hex'), token: Buffer.from(o.token, 'hex'), value: BigInt(o.value) })),
  }));
  return c;
}

describe('a Midnight execution proof', () => {
  it('verifies the Preview settlement as the validators wrote it', async () => {
    const v = await verify(fresh());
    expect(v).toEqual({
      state: 'verified', chainId: 6436001, txHash: '723dcf8fb182fb725419310d855d66e6dffbf0782a856bc5d1503a9c54ed33b5', blockHeight: 393785,
      account: '632bd6ac34c71f3554acf2342385b49c796f50580f58df14b46641209dd1b5cc',
      leaf: 'e638de7108413ec9600b506b1f382ac7a70f4e9a63fe2e8c9a37782c71e330f3', operationId: fx.component.transfer.operation_id, recipientKind: 'user',
      recipient: 'd2151183275ae9d6b7b42b8d9746c06f0b05926430eaff71614f6e29117d19e4', token: '00'.repeat(32), amount: '1250000',
      resultHash: '073f48b2b095f1f028543bff2e96bd605651aa3ed89abe3490e5bb055da1c1e5', finality: MIDNIGHT_FINALITY_STATEMENT,
    });
  });

  it('reads the account with Midnight\'s runtime: genuine, chain 6436001, the leaf consumed, 7 validators at threshold 5', () => {
    const a = readMidnightAccount(runtime as never, Buffer.from(fx.component.contract_state, 'hex'));
    expect(a.chainId).toBe(6436001n);
    expect(a.consumed.has(fx.component.leaf)).toBe(true);
    expect(hex(a.adiHash)).toBe(fx.component.transfer.adi_hash);
    expect(a.powers.filter((p) => p > 0)).toHaveLength(7);
    expect(a.threshold).toBe(5);
    expect(a.version).toBe(1);
    expect(a.shieldedCoins.size).toBe(0);
  });

  it('is unverifiable, never verified, without Midnight\'s runtime', async () => {
    const v = await verifyMidnightExecutionProof(fresh(), { runtime: async () => { throw new Error('Cannot find package'); } });
    expect(v).toMatchObject({ state: 'unverifiable', reason: R.runtimeUnavailable });
  });

  const refusals: [string, (c: MidnightExecutionProof) => MidnightExecutionProof | unknown, string][] = [
    ['another amount than the leaf binds', (c) => { c.transfer.amount = '1250001'; return c; }, R.leafMismatch],
    ['another recipient than the leaf binds', (c) => { c.transfer.recipient = '11'.repeat(32); return c; }, R.leafMismatch],
    ['a leaf stated for another transfer', (c) => { c.leaf = '00'.repeat(32); return c; }, R.leafMismatch],
    ['the transfer on another chain', (c) => { c.transfer.chain_id = 6436002; return c; }, R.chainMismatch],
    ['the proof for another account', (c) => { c.account = '11'.repeat(32); return c; }, R.accountMismatch],
    ['a contract recipient', (c) => { c.transfer.recipient_kind = 'contract'; return c; }, R.contractRecipient],
    ['a failed transaction', (c) => { c.status = 'FAILURE'; return c; }, R.notSuccess],
    ['a partly successful transaction', (c) => { c.status = 'PARTIAL_SUCCESS'; return c; }, R.notSuccess],
    ['another entry point', (c) => { c.entry_point = 'deposit'; return c; }, R.entryPoint],
    ['a block past the finalized head', (c) => { c.finalized_height = c.block_height - 1; return c; }, R.notFinalized],
    ['another finality statement', (c) => { c.finality = 'final'; return c; }, R.finalityStatement],
    ['a state no execute on the account left', (c) => { c.calls[0].entry_point = 'rotate'; return c; }, R.noExecute],
    ['a stated state that is not the call\'s', (c) => { c.contract_state = fx.otherAccountState.state; return c; }, R.noExecute],
    ['the state of another CERTEN account', (c) => { c.contract_state = c.calls[0].state = fx.otherAccountState.state; return reseal(c); }, R.accountChain],
    ['a state that does not decode', (c) => { c.contract_state = c.calls[0].state = c.contract_state.slice(0, 200); return reseal(c); }, R.notGenuine],
    ['an ADI the account is not', (c) => { c.transfer.adi_hash = '22'.repeat(32); return reseal(c); }, R.accountADI],
    ['an authority book the account is not governed by', (c) => { c.transfer.authority_book = '33'.repeat(32); return reseal(c); }, R.accountBook],
    ['a leaf the account did not consume', (c) => { c.transfer.not_after += 1; return reseal(c); }, R.leafNotConsumed],
    ['a recipient paid less', (c) => { c.outputs[0].value = '1249999'; return reseal(c); }, R.recipientNotPaid],
    ['a recipient paid in another token', (c) => { c.outputs[0].token = '01'.repeat(32); return reseal(c); }, R.recipientNotPaid],
    ['no outputs', (c) => { c.outputs = []; return reseal(c); }, R.recipientNotPaid],
    ['a result the quorum did not sign', (c) => { c.result_hash = '44'.repeat(32); return c; }, R.resultHash],
    ['another block than the quorum signed', (c) => { c.block_hash = '55'.repeat(32); return c; }, R.resultHash],
    ['another block time than the quorum signed', (c) => { c.block_time += 1; return c; }, R.resultHash],
    ['an output the quorum did not see', (c) => { c.outputs.push({ owner: '66'.repeat(32), token: '00'.repeat(32), value: '1' }); return c; }, R.resultHash],
    ['an upper-case transaction hash', (c) => { c.tx_hash = c.tx_hash.toUpperCase(); return c; }, R.malformed],
    ['a 0x account', (c) => { c.account = '0x' + c.account; return c; }, R.malformed],
    ['a non-canonical amount', (c) => { c.transfer.amount = '01250000'; return c; }, R.malformed],
    ['a zero amount', (c) => { c.transfer.amount = '0'; return c; }, R.malformed],
    ['an amount of 2^128', (c) => { c.transfer.amount = (1n << 128n).toString(); return c; }, R.malformed],
    ['a chain id beyond what JSON carries exactly', (c) => { c.chain_id = 2 ** 53; return c; }, R.malformed],
    ['an unknown recipient kind', (c) => { (c.transfer as { recipient_kind: string }).recipient_kind = 'wallet'; return c; }, R.malformed],
    ['upper-case state hex', (c) => { c.contract_state = c.contract_state.toUpperCase(); return c; }, R.malformed],
    ['no component', () => null, R.malformed],
  ];
  /** The live account's state, changed by Midnight's own runtime and serialized again: a contract that is not a genuine CERTEN account. */
  function rebuilt(change: (cs: InstanceType<typeof runtime.ContractState>) => void): (c: MidnightExecutionProof) => MidnightExecutionProof {
    return (c) => {
      const cs = runtime.ContractState.deserialize(Buffer.from(c.contract_state, 'hex'));
      change(cs);
      c.contract_state = c.calls[0].state = hex(cs.serialize());
      return reseal(c);
    };
  }
  const withKey = (vk: Uint8Array) => {
    const op = new runtime.ContractOperation();
    op.verifierKey = vk;
    return op;
  };
  refusals.push(
    ["an execute circuit that is not the account's (the deposit circuit's key)", rebuilt((cs) => cs.setOperation('execute', withKey(cs.operation('deposit')!.verifierKey))), R.notGenuine],
    ['a further operation', rebuilt((cs) => cs.setOperation('drain', withKey(cs.operation('execute')!.verifierKey))), R.notGenuine],
    ['a maintenance committee that could replace the circuits', rebuilt((cs) => {
      (cs as unknown as { maintenanceAuthority: unknown }).maintenanceAuthority = new runtime.ContractMaintenanceAuthority(
        [runtime.signatureVerifyingKey(runtime.sampleSigningKey())], 1);
    }), R.notGenuine],
  );

  it('rebuilds the live state unchanged when nothing is changed, so each refusal below is its change alone', async () => {
    const same = rebuilt(() => {})(fresh());
    expect(same.contract_state).toBe(fx.component.contract_state);
    expect((await verify(same)).state).toBe('verified');
  });

  it('names what makes a rebuilt contract not a CERTEN account', async () => {
    const detail = async (m: (c: MidnightExecutionProof) => MidnightExecutionProof) => {
      const v = await verify(m(fresh()));
      return v.state === 'refuted' ? v.detail : v.state;
    };
    expect(await detail(rebuilt((cs) => cs.setOperation('execute', withKey(cs.operation('deposit')!.verifierKey))))).toContain(
      `its execute verifier key is ${'f22102ffe64fee908f6fdeafeea611f984897ded404884093acc222520ca16f4'}`);
    expect(await detail(rebuilt((cs) => cs.setOperation('drain', withKey(cs.operation('execute')!.verifierKey))))).toContain('its operations are [deposit drain execute rotate]');
    expect(await detail(rebuilt((cs) => {
      (cs as unknown as { maintenanceAuthority: unknown }).maintenanceAuthority = new runtime.ContractMaintenanceAuthority(
        [runtime.signatureVerifyingKey(runtime.sampleSigningKey())], 1);
    }))).toContain('it is upgradable (a maintenance committee of 1 keys)');
  });

  for (const [name, mutate, reason] of refusals) {
    it(`is refuted with ${name}`, async () => {
      const v = await verify(mutate(fresh()));
      expect(v.state).toBe('refuted');
      expect(v.state === 'refuted' && v.reason).toBe(reason);
    });
  }
});

/**
 * Phase B: a shielded transfer's component 5, judged as certen-validator pkg/proof VerifyMidnightExecutionProof judges it. The fixture is the validator's own
 * testdata/midnight-component5-shielded.json, copied unchanged: a version 2 account on the local Midnight network holding a test shielded token, and two
 * quorum-signed executeShielded transactions, every value read from the chain (its `source` says how). Each component is built from an execute as the
 * validator's NewMidnightExecutionProof builds it; the leaves are the ones the compiled contract's own circuit computed.
 */
const sv = JSON.parse(readFileSync(new URL('./fixtures/midnight-component5-shielded.json', import.meta.url), 'utf8')) as {
  source: string; account: string; adiHash: string; chainId: string; governingBook: string; token: string;
  executes: {
    operationId: string; authorityPage: string; color: string; amount: string; recipientKind: string; recipient: string; recipientEncryptionKey: string;
    notBefore: string; notAfter: string; leaf: string; stateAfter: string;
    observation: {
      txHash: string; height: number; blockHash: string; blockTimeMillis: number; status: string; finalizedHeight: number;
      calls: { address: string; entryPoint: string; state: string }[]; outputs: { owner: string; token: string; value: string }[] | null;
    };
  }[];
};

function shieldedComponent(i: number): MidnightExecutionProof {
  const e = sv.executes[i];
  const o = e.observation;
  const chainId = Number(sv.chainId);
  const outputs = (o.outputs ?? []).map((x) => ({ owner: x.owner, token: x.token, value: x.value }));
  const calls = o.calls.map((x) => ({ address: x.address, entry_point: x.entryPoint, state: x.state }));
  const result = midnightObservationResultHash({
    txHash: o.txHash, height: BigInt(o.height), blockHash: o.blockHash, blockTimeMillis: BigInt(o.blockTimeMillis), status: o.status,
    calls: calls.map((x) => ({ address: Buffer.from(x.address, 'hex'), entryPoint: x.entry_point, state: Buffer.from(x.state, 'hex') })),
    outputs: outputs.map((x) => ({ owner: Buffer.from(x.owner, 'hex'), token: Buffer.from(x.token, 'hex'), value: BigInt(x.value) })),
  });
  return {
    chain_id: chainId, tx_hash: o.txHash, block_height: o.height, block_hash: o.blockHash, block_time: o.blockTimeMillis, status: o.status,
    entry_point: 'executeShielded', account: sv.account, leaf: e.leaf,
    transfer: {
      chain_id: chainId, account: sv.account, adi_hash: sv.adiHash, operation_id: e.operationId, authority_book: sv.governingBook,
      authority_page: Number(e.authorityPage), color: e.color, amount: e.amount, recipient_kind: e.recipientKind as 'shielded', recipient: e.recipient,
      recipient_encryption_key: e.recipientEncryptionKey, not_before: Number(e.notBefore), not_after: Number(e.notAfter),
    },
    calls, outputs, contract_state: e.stateAfter, result_hash: hex(result), finalized_height: o.finalizedHeight, finality: MIDNIGHT_FINALITY_STATEMENT,
  };
}

describe('a shielded Midnight execution proof', () => {
  it('is the validator\'s vector, unchanged: two executeShielded on a version 2 account, no unshielded output', () => {
    expect(sv.source).toMatch(/^independant_validator pkg\/midnight TestWriteShieldedComponent5VectorLocalNetwork/);
    expect(sv.executes).toHaveLength(2);
    for (const e of sv.executes) {
      expect(e.recipientKind).toBe('shielded');
      expect(e.observation.outputs ?? []).toHaveLength(0);
      expect(e.observation.calls.map((c) => c.entryPoint)).toEqual(['executeShielded']);
    }
  });

  it('recomputes the leaf the contract\'s own circuit consumed, for both executes', () => {
    for (const [i, e] of sv.executes.entries()) {
      expect(hex(midnightTransferLeaf(parseMidnightTransfer(shieldedComponent(i).transfer))), `execute ${i}`).toBe(e.leaf);
    }
  });

  for (const i of [0, 1]) {
    it(`verifies execute ${i} as the validators would write it, stating the shielded recipient`, async () => {
      const e = sv.executes[i];
      const c = shieldedComponent(i);
      expect(await verify(c)).toEqual({
        state: 'verified', chainId: 6436099, txHash: e.observation.txHash, blockHeight: e.observation.height, account: sv.account, leaf: e.leaf,
        operationId: e.operationId, recipientKind: 'shielded', recipient: e.recipient, recipientEncryptionKey: e.recipientEncryptionKey, token: sv.token,
        amount: e.amount, resultHash: c.result_hash, finality: MIDNIGHT_FINALITY_STATEMENT,
      });
    });
  }

  it('verifies after a JSON round trip, with outputs an empty list', async () => {
    const raw = JSON.stringify(shieldedComponent(0));
    expect(raw).toContain('"outputs":[]');
    expect(raw).toContain(`"recipient_encryption_key":"${sv.executes[0].recipientEncryptionKey}"`);
    expect((await verify(JSON.parse(raw))).state).toBe('verified');
  });

  it('reads the version 2 account with Midnight\'s runtime: its shielded coin of the token, spent by the second execute', () => {
    const a0 = readMidnightAccount(runtime as never, Buffer.from(sv.executes[0].stateAfter, 'hex'));
    const a1 = readMidnightAccount(runtime as never, Buffer.from(sv.executes[1].stateAfter, 'hex'));
    for (const a of [a0, a1]) {
      expect(a.version).toBe(2);
      expect(a.chainId).toBe(6436099n);
      expect(hex(a.adiHash)).toBe(sv.adiHash);
      expect(hex(a.governingBook)).toBe(sv.governingBook);
    }
    // After the first execute the account holds one coin of the token: what the second execute then pays, in full.
    expect([...a0.shieldedCoins.keys()]).toEqual([sv.token]);
    const coin = a0.shieldedCoins.get(sv.token)!;
    expect({ nonce: hex(coin.nonce), color: hex(coin.color), value: coin.value, mtIndex: coin.mtIndex }).toEqual({
      nonce: '07dd0c040d962db7ab74cabd2f94e86236ce5e563ef9b414cc68ed210f728e00', color: sv.token, value: BigInt(sv.executes[1].amount), mtIndex: 43n,
    });
    expect(a1.shieldedCoins.size).toBe(0);
    expect(a0.consumed.has(sv.executes[0].leaf)).toBe(true);
    expect(a0.consumed.has(sv.executes[1].leaf)).toBe(false);
    expect(a1.consumed.has(sv.executes[0].leaf) && a1.consumed.has(sv.executes[1].leaf)).toBe(true);
  });

  it('pins version 2 as version 1\'s three circuits, byte-identical, and depositShielded and executeShielded', () => {
    expect(MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION[1]).toEqual(MIDNIGHT_ACCOUNT_VERIFIER_KEYS);
    expect(MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION[2]).toEqual({
      ...MIDNIGHT_ACCOUNT_VERIFIER_KEYS,
      depositShielded: 'd04ae6635f0b2f40295e85ea816a4a842a080db8204187d9061e6ec789f1511a',
      executeShielded: '1633b2c8957af79d340d1e34caa40f5a1095da81984df8944879a2e595a5e0a6',
    });
    expect(Object.keys(MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION).sort()).toEqual(['1', '2']);
  });

  /** The version 2 account's state, changed by Midnight's own runtime and serialized again: a contract that is not a genuine CERTEN account. */
  const rebuiltV2 = (change: (cs: InstanceType<typeof runtime.ContractState>) => void) => (c: MidnightExecutionProof): MidnightExecutionProof => {
    const cs = runtime.ContractState.deserialize(Buffer.from(c.contract_state, 'hex'));
    change(cs);
    c.contract_state = c.calls[0].state = hex(cs.serialize());
    return reseal(c);
  };
  const withKeyV2 = (vk: Uint8Array) => {
    const op = new runtime.ContractOperation();
    op.verifierKey = vk;
    return op;
  };

  it('rebuilds the version 2 state unchanged when nothing is changed, so each refusal below is its change alone', async () => {
    const same = rebuiltV2(() => {})(shieldedComponent(0));
    expect(same.contract_state).toBe(sv.executes[0].stateAfter);
    expect((await verify(same)).state).toBe('verified');
  });

  const shieldedRefusals: [string, (c: MidnightExecutionProof) => MidnightExecutionProof | unknown, string, RegExp?][] = [
    // The signed leaf binds the encryption key: a payment re-pointed to another viewer is another leaf.
    ['the encryption key substituted', (c) => { c.transfer.recipient_encryption_key = '79'.repeat(32); return c; }, R.leafMismatch],
    ['the coin key substituted', (c) => { c.transfer.recipient = '79'.repeat(32); return c; }, R.leafMismatch],
    ['another token', (c) => { c.transfer.color = '5e'.repeat(32); return c; }, R.leafMismatch],
    ['another amount', (c) => { c.transfer.amount = '61'; return c; }, R.leafMismatch],
    ['the transfer read as unshielded, to a user', (c) => { c.transfer.recipient_kind = 'user'; delete c.transfer.recipient_encryption_key; return c; }, R.leafMismatch],
    ['the transfer read as unshielded with the encryption key left in', (c) => { c.transfer.recipient_kind = 'user'; return c; }, R.malformed, /recipient_encryption_key is set for a "user" recipient/],
    ['no encryption key', (c) => { delete c.transfer.recipient_encryption_key; return c; }, R.malformed, /recipient_encryption_key/],
    ['an empty encryption key', (c) => { c.transfer.recipient_encryption_key = ''; return c; }, R.malformed, /recipient_encryption_key/],
    ['an upper-case encryption key', (c) => { c.transfer.recipient_encryption_key = c.transfer.recipient_encryption_key!.toUpperCase(); return c; }, R.malformed],
    ['a zero encryption key', (c) => { c.transfer.recipient_encryption_key = '00'.repeat(32); return c; }, R.malformed, /coin key and an encryption key/],
    ['the unshielded execute stated as the entry point', (c) => { c.entry_point = 'execute'; return c; }, R.entryPoint, /is not the account's executeShielded/],
    ['a call that is the unshielded execute', (c) => { c.calls[0].entry_point = 'execute'; return reseal(c); }, R.noExecute, /made no executeShielded/],
    ['the other execute\'s state stated', (c) => { c.contract_state = sv.executes[1].stateAfter; return c; }, R.noExecute],
    ['a leaf the account did not consume', (c) => { c.transfer.not_after += 1; return reseal(c); }, R.leafNotConsumed],
    ['an unshielded output the quorum did not see', (c) => { c.outputs.push({ owner: c.transfer.recipient, token: c.transfer.color, value: c.transfer.amount }); return c; }, R.resultHash],
    ['outputs that are not a list', (c) => { (c as unknown as { outputs: unknown }).outputs = null; return c; }, R.malformed, /outputs is not a list/],
    ['executeShielded with the execute circuit\'s key', rebuiltV2((cs) => cs.setOperation('executeShielded', withKeyV2(cs.operation('execute')!.verifierKey))), R.notGenuine,
      /its executeShielded verifier key is [0-9a-f]{64}, the account contract's is 1633b2c8957af79d340d1e34caa40f5a1095da81984df8944879a2e595a5e0a6/],
    ['a further operation on a version 2 account', rebuiltV2((cs) => cs.setOperation('drain', withKeyV2(cs.operation('execute')!.verifierKey))), R.notGenuine,
      /its operations are \[deposit depositShielded drain execute executeShielded rotate\], a version 2 account's are 5/],
  ];
  for (const [name, mutate, reason, detail] of shieldedRefusals) {
    it(`is refuted with ${name}`, async () => {
      const v = await verify(mutate(shieldedComponent(0)));
      expect(v.state).toBe('refuted');
      expect(v.state === 'refuted' && v.reason).toBe(reason);
      if (detail) expect(v.state === 'refuted' && v.detail).toMatch(detail);
    });
  }

  it('is refuted on a version 1 account, whose executes are unshielded only, before its consumed leaves are read', async () => {
    // The Preview settlement's component, its transfer made shielded and its call executeShielded, the leaf and result resealed: everything holds but
    // the account's version.
    const c = fresh();
    c.transfer.recipient_kind = 'shielded';
    c.transfer.recipient = '77'.repeat(32);
    c.transfer.recipient_encryption_key = '78'.repeat(32);
    c.entry_point = 'executeShielded';
    c.calls[0].entry_point = 'executeShielded';
    c.outputs = [];
    const v = await verify(reseal(c));
    expect(v).toMatchObject({ state: 'refuted', reason: R.shieldedNeedsVersion2 });
    expect(v.state === 'refuted' && v.detail).toContain('a shielded transfer settles only on a version 2 account; this one is version 1');
  });

  it('still verifies an unshielded transfer on a version 1 account, which the version 2 pins do not touch', async () => {
    expect((await verify(fresh())).state).toBe('verified');
  });
});
