import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { StatedApprovers } from '../src/types.js';

/** No whole evidence file with an `authority` addition is there yet, so the verifier's answer on a real file gets the names here. How they are found is tested in packages/verify. */
const approvers = { authorities: [{ authority: 'acc://a.acme/book', page: 'acc://a.acme/book/1', version: 1, threshold: 1, signers: [{ key: '0x11', type: 'ed25519' }] }] };
vi.mock('@certen.io/proof-verify', async (original) => {
  const real = await original<typeof import('@certen.io/proof-verify')>();
  return { ...real, verifyZkevFile: async (...a: Parameters<typeof real.verifyZkevFile>) => ({ ...(await real.verifyZkevFile(...a)), approvers }) };
});
const { verifyPaymentEvidence } = await import('../src/verify.js');

describe('who approved, in the evidence of a payment', () => {
  const core = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
  const sha = createHash('sha256').update(core).digest('hex');
  const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
  const trustedBlocks = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'].map((hash) => ({ chainId: '84532', hash: hash as `0x${string}` }));
  const all = (txHash: string, trusted = trustedBlocks, stated?: StatedApprovers) =>
    verifyPaymentEvidence({ evidence: { intent_id: 'i', legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: sha, file: { sha256: sha, url: '' }, ...(stated && { approvers: stated }) }] }, file: async () => core, txHash }, { trustedBlocks: trusted });
  const read = async (txHash: string, trusted = trustedBlocks) => (await all(txHash, trusted)).legs[0]!;

  it('is told for a verified leg, and for no other', async () => {
    expect(await read(TX)).toMatchObject({ state: 'verified', approvers });
    expect(await read(TX, [])).toMatchObject({ state: 'not_established', approvers: null });
    expect(await read('ab'.repeat(32))).toMatchObject({ state: 'failed', approvers: null });
  });
  it('is held against what the gateway calls checked, and the evidence counts', async () => {
    const [page] = approvers.authorities;
    const say = async (stated?: StatedApprovers, trusted = trustedBlocks) => (await all(TX, trusted, stated)).notes.filter((n) => n.includes('names who approved'));
    const { signers, threshold, version, ...rest } = page!;
    expect(await say({ state: 'checked', authorities: [{ signers, threshold, version, ...rest }] })).toEqual([]);
    expect(await say({ state: 'checked', authorities: [{ ...page!, version: 2 }] })).toEqual(['The gateway names who approved leg 0, and its evidence shows others here. Only what was proven here counts.']);
    // what the gateway does not call checked is no claim, and without an outcome here there is nothing to hold it against
    expect(await say({ state: 'stated', reason: 'block_authentication', authorities: [{ ...page!, version: 2 }] })).toEqual([]);
    expect(await say({ state: 'checked', authorities: [{ ...page!, version: 2 }] }, [])).toEqual([]);
    expect(await say()).toEqual([]);
  });
});
