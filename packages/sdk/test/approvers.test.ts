import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { StatedApprovers } from '../src/types.js';

/** No whole evidence file with an `authority` addition is there yet, so the verifier's answer on a real file gets the names here. How they are found is tested in packages/verify. */
const approvers = { authorities: [{ authority: 'acc://a.acme/book', page: 'acc://a.acme/book/1', version: 1, threshold: 1, signers: [{ key: '0x11', type: 'ed25519' }] }] };
vi.mock('@certen.io/proof-verify', async (original) => {
  const real = await original<typeof import('@certen.io/proof-verify')>();
  return { ...real, verifyZkevFile: async (...a: Parameters<typeof real.verifyZkevFile>) => {
    const v = await real.verifyZkevFile(...a);
    return { ...v, approvers, summary: v.verdict === 'verified' ? [...v.summary, ...real.approvedBy(approvers)] : v.summary };
  } };
});
const { verifyPaymentEvidence, verifyEvidenceFile, paymentVerdictOfFile } = await import('../src/verify.js');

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
  it('and in words for a verified one only: not when the evidence is good and about another payment, or the gateway says it was corrected', async () => {
    const words = (l: { summary: string[] }) => l.summary.filter((x) => x.startsWith('Approved by'));
    expect(words(await read(TX))).toEqual([expect.stringMatching(/^Approved by acc:\/\/a\.acme\/book: page/)]);
    expect(words(await read('ab'.repeat(32)))).toEqual([]);
    const at = (rest: object, leg_index = 0) => verifyPaymentEvidence({ evidence: { intent_id: 'i', legs: [], evm_legs: [{ leg_index, chain_id: 84532, core_sha256: sha, file: { sha256: sha, url: '' } }] }, file: async () => core, txHash: TX, ...rest }, { trustedBlocks });
    const now = { outcome: 'not_executed', reason: 'window_passed', execute_tx: null, block_number: 1, block_hash: `0x${'11'.repeat(32)}` };
    const corrected = (await at({ statedCorrections: [{ leg_index: 0, chain_id: 84532, count: 1, ruled: false, first: now, now }] } as never)).legs[0]!;
    expect([corrected.state, words(corrected)]).toEqual(['not_established', []]);
    const wrongLeg = (await at({}, 1)).legs[0]!;
    expect([wrongLeg.state, words(wrongLeg)]).toEqual(['failed', []]);
  });
  it('in the answer on a file by itself too: an outcome without the approval of the payment names nobody', async () => {
    const v = await verifyEvidenceFile(core, { trustedBlocks });
    const words = (x: typeof v) => { const p = paymentVerdictOfFile(x); return [...p.notes, ...p.legs.flatMap((l) => l.summary)].filter((l) => l.startsWith('Approved by')).length; };
    expect([v.verdict, words(v)]).toEqual(['verified', 1]);
    expect(words({ ...v, intentProven: null })).toBe(0);
    expect(words({ ...v, intentProven: null, about: null })).toBe(0);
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
