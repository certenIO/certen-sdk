import { expect, it, vi } from 'vitest';

/**
 * A yes to a change of control is checked with what the signer says: the release list, the partitions, the verifiers there are now, where the account moves to. One that
 * `execute.cosign` left behind would be a check with less than was given, and nobody would hear of it.
 */
const check = vi.hoisted(() => vi.fn());
vi.mock('../src/signing-check.js', async (real) => ({ ...await real<object>(), checkCosigning: check }));
import { CertenClient, type ControlVoteOptions } from '../src/index.js';

const vote = { accumTxHash: 'ab'.repeat(32), identity: 'acc://org.acme', signerUrl: 'acc://org.acme/book/1', publicKey: '11'.repeat(32) };
const options: Required<ControlVoteOptions> = {
  release: { schema: 'a list' } as never, partition: 'BVN1', paymentPartition: 'BVN2', movingTo: 'BVN3', partitionOf: (async () => 'BVN1') as never,
  updateLevelOf: (async () => 5) as never, currentVerifiers: { '84532:0x01': ['0x02'] } as never, acceptUnlistedVerifiers: true,
};
const client = () => {
  const c = new CertenClient({ apiKey: 'k', baseUrl: 'http://127.0.0.1:9', maxRetries: 0 });
  vi.spyOn((c.execute as unknown as { http: { post: (...a: unknown[]) => unknown } }).http, 'post').mockImplementation(async () => ({ data: { sign_request_id: 's', signing_data: { data_for_signature: 'cd'.repeat(32) } } }));
  return c;
};
const asked = async (more: Partial<ControlVoteOptions>) => {
  check.mockReset().mockRejectedValue(new Error('checked'));
  await expect(client().execute.cosign({ ...vote, sign: async () => { throw new Error('signed'); }, ...more })).rejects.toThrow('checked');
  const { transactionHash: _t, signerPublicKey: _k, signerKeyPage: _p, vote: _v, ...handed } = check.mock.calls[0]![1];
  return handed;
};

it('execute.cosign hands on every option of the check as it was given, and none that was not', async () => {
  expect(await asked(options)).toEqual(options);
  for (const [k, v] of Object.entries(options)) expect(await asked({ [k]: v })).toEqual({ [k]: v });
  expect(await asked({})).toEqual({});
});
