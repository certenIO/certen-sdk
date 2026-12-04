import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as runtime from '@midnightntwrk/onchain-runtime-v4';
import {
  verifyMidnightExecutionProof,
  midnightTransferLeaf,
  midnightObservationResultHash,
  parseMidnightTransfer,
  readMidnightAccount,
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
      leaf: 'e638de7108413ec9600b506b1f382ac7a70f4e9a63fe2e8c9a37782c71e330f3', operationId: fx.component.transfer.operation_id,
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
