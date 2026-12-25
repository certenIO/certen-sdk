// A file with storage slots that the outcome worker made (certen-proofs-service pkg/outcome/worker, TestTheFileWithStorageSlotsAtTheRealVerifier, which makes these bytes
// again): the real payment cfdc0555, run on a chain of the tests, with everything checked and nothing in place of it. The caller vouches for the two blocks.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { hex, unhex, word, ZERO } from '../src/zk/bytes.js';
import { slotsMet, verifyZkevFile } from '../src/zk/index.js';
import { canonical } from '../src/zk/json.js';
import { readHeader } from '../src/zk/target/block.js';
import { nodeSet } from './helpers/zkev-trie.js';

const raw = gunzipSync(readFileSync(new URL('./fixtures/worker/executed-cfdc0555-slots.json.gz', import.meta.url)));
const file = JSON.parse(raw.toString());
const slots = file.additions[0];
const trustedBlocks = [file.core.outcome.block, file.core.authorization.event.header].map((h: string) => ({ chainId: '84532', hash: readHeader(h, 'x').hash as `0x${string}` }));
const [nobody, kernel] = slots.accounts.map((a: any) => a.address);
/** The kernel's own mark that the leg ran (ZKEV1 A.6), and a slot that nobody wrote. */
const [never, used] = slots.accounts[1].slots;
const expectedState = [{ account: kernel, slot: used, value: word(1) }, { account: kernel, slot: never, value: ZERO }, { account: nobody, slot: used, value: ZERO }, { account: kernel, slot: used, value: ZERO }];

it('the verifier reads the slots of a file that the outcome worker made', async () => {
  expect(createHash('sha256').update(raw).digest('hex')).toBe('1e00bc0b082ff590a2423e7acf2cbd59203b3796961e97b1c638484b0b8ee0d6');
  expect([kernel, slots.kind, file.additions.length]).toEqual([file.core.leg.kernel, 'slots', 1]);
  const v = await verifyZkevFile(raw, { trustedBlocks, expectedState });
  expect([v.verdict, v.reason, v.intentProven, v.outcome!.status]).toEqual(['verified', null, true, 'executed']);
  expect(v.expectedState.map((x) => [x.result, x.found])).toEqual([['met', undefined], ['met', undefined], ['met', undefined], ['not_met', word(1)]]);
  expect(slotsMet(v.expectedState.slice(0, 3))).toBe(true);
  // the worker writes no value, and nobody's expectation
  expect(Object.keys(slots).sort()).toEqual(['accounts', 'core', 'format', 'kind', 'nodes']);
}, 120_000);

it('with any node of it changed or taken out, not every value is shown, and none is wrong', async () => {
  const truth = [word(1), ZERO, ZERO, word(1)];
  for (const n of slots.nodes as string[]) {
    const rest = slots.nodes.filter((x: string) => x !== n);
    const other = unhex(n);
    other[other.length - 1]! ^= 1;
    for (const nodes of [rest, nodeSet([...rest.map(unhex), other])]) {
      const v = await verifyZkevFile(canonical({ ...file, additions: [{ ...slots, nodes }] }), { trustedBlocks, expectedState });
      expect(v.verdict).toBe('verified');
      expect(v.expectedState.some((x) => x.result === 'not_shown' && x.why === 'nodes_missing'), hex(other).slice(0, 20)).toBe(true);
      v.expectedState.forEach((x, i) => { if (x.result !== 'not_shown') expect(x.found ?? x.value).toBe(truth[i]); });
    }
  }
}, 900_000);
