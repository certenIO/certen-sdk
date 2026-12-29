/** Who has to approve one payment besides the authorities of its account: field 7 of the header, told and never judged (ZKEV1 8). */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withStanding } from '../src/entries.js';
import { unhex, type Hex } from '../src/zk/bytes.js';
import { furtherApprovers, furtherLines } from '../src/zk/further.js';
import { oneLine } from '../src/zk/refusal.js';
import { told, verifyZkevFile, withoutApproval } from '../src/zk/index.js';
import { checkReleaseList } from '../src/zk/release.js';
import { decodeTransaction } from '../src/zk/statement/transaction.js';

const bytes = (p: string): Buffer => readFileSync(new URL(p, import.meta.url));
const load = (p: string): any => JSON.parse(bytes(p).toString('utf8'));
const vectors: { name: string; transaction: Hex; txHash: Hex; want: any }[] = load('./fixtures/zkev-further/further-approvers.json');
const NAME = 'acc://zklc-other.acme/book';
const pageOf = (authority: string): any => ({ authorities: [{ authority, page: `${authority}/2`, version: 7, threshold: 1, signers: [{ key: `0x${'ab'.repeat(32)}`, type: 'ed25519' }] }] });

describe('the names in the header', () => {
  it('the file is the one that the Go verifier writes (proofs-service pkg/zkev/testdata)', () => {
    expect(createHash('sha256').update(bytes('./fixtures/zkev-further/further-approvers.json')).digest('hex')).toBe('fa79912f14544d187f6d790e2998974cfe1bbb2a20e99061e0add1ae16f45a6d');
    expect(vectors.length).toBeGreaterThan(17);
  });
  for (const v of vectors) {
    it(v.name, () => {
      const t = decodeTransaction(unhex(v.transaction));
      expect(t.hash).toBe(v.txHash);
      expect(furtherApprovers(t.approvers, null)).toEqual(v.want);
    });
  }
});

describe('the words for a name', () => {
  const raw = bytes('./fixtures/zkev-further/further-words.json');
  it('are those of the Go verifier, letter for letter (proofs-service pkg/zkev/testdata)', () => {
    expect(createHash('sha256').update(raw).digest('hex')).toBe('64602895c439c42ad611a2e31e1f6d0fc2d67512d7eb54f71d763e308081e41d');
    const words: { name: string; line: string }[] = JSON.parse(raw.toString('utf8'));
    expect(words.length).toBeGreaterThan(12);
    for (const { name, line } of words) expect(furtherLines(furtherApprovers([new TextEncoder().encode(name)], null), false).map(oneLine)).toEqual([line]);
  });
});

describe('what the answer says of them', () => {
  const list = checkReleaseList(load('../spec/release-list.json'));
  const real = load('./fixtures/zk/bases/executed-7c69d584.json');
  const devnet = vectors.at(-1)!.transaction;
  /** The same payment with another name of as many bytes. */
  const naming = (name: string): Hex => {
    expect(name.length).toBe(NAME.length);
    return devnet.replace(Buffer.from(NAME).toString('hex'), Buffer.from(name).toString('hex')) as Hex;
  };
  /** A judged answer, told with the transaction of another payment: the verdict stays what it was. */
  const answer = async (transaction: Hex, change: object = {}): Promise<any> => {
    const raw = new TextEncoder().encode(JSON.stringify(real));
    const at = [real.outcome.block, real.authorization.event.header];
    const { readHeader } = await import('../src/zk/target/block.js');
    const v = await verifyZkevFile(raw, { trustedBlocks: at.map((h: any) => ({ chainId: '84532', hash: readHeader(h, 'x').hash })) });
    expect([v.verdict, v.intentProven]).toEqual(['verified', true]);
    return told({ ...v, ...change } as never, new TextEncoder().encode(JSON.stringify({ intent: { transaction } })), true, list);
  };
  const lines = (a: { summary: string[] }): string[] => a.summary.filter((x) => /urther approver/.test(x));

  it('nothing of a payment without them', async () => {
    const a = await answer(real.intent.transaction);
    expect([a.furtherApprovers, lines(a)]).toEqual([{ state: 'none' }, []]);
  });
  it('that the evidence does not show the approval', async () => {
    const a = await answer(devnet);
    expect(a.furtherApprovers).toEqual({ state: 'named', approvers: [{ approver: NAME, approved: 'not_shown', page: null, version: null }] });
    expect(lines(a)).toEqual([`Further approver ${NAME}, named by the payment itself: NOT SHOWN that it approved. By Accumulate's rules the payment runs only once it has; by which page and key is not in what this file shows.`]);
    // who approved for the account says nothing of the further one
    expect((await answer(devnet, { approvers: pageOf('acc://zklc-devnet.acme/book') })).furtherApprovers.approvers[0].approved).toBe('not_shown');
  });
  it('that it is shown, and by which page', async () => {
    const a = await answer(devnet, { approvers: pageOf('acc://ZKLC-other.acme/book') });
    expect(a.furtherApprovers).toEqual({ state: 'named', approvers: [{ approver: NAME, approved: 'shown', page: 'acc://ZKLC-other.acme/book/2', version: 7 }] });
    expect(lines(a)).toEqual([`Further approver ${NAME}, named by the payment itself: approved, by page acc://ZKLC-other.acme/book/2, version 7.`]);
    // no more than partly established: the name stays, the approval goes
    expect(lines({ summary: withoutApproval(a.summary) })).toEqual([`Further approver ${NAME}, named by the payment itself: NOT SHOWN that it approved.`]);
  });
  it('an approval counts with `verified` only', async () => {
    const open = await answer(devnet, { approvers: pageOf(NAME), verdict: 'unverifiable', reason: 'block_authentication', detail: 'x', intentProven: null });
    expect([open.furtherApprovers.approvers[0].approved, lines(open)]).toEqual(['not_shown', [`Further approver ${NAME}, named by the payment itself: NOT SHOWN that it approved.`]]);
    const unproven = await answer(devnet, { intentProven: false });
    expect(lines(unproven)[0]).toMatch(/NOT SHOWN that it approved\.$/);
    const a = await answer(devnet, { approvers: pageOf(NAME) });
    const s = withStanding(a, { unreadable: 'the node was silent' });
    expect([s.verdict, s.furtherApprovers, lines(s)]).toEqual(['unverifiable', { state: 'named', approvers: [{ approver: NAME, approved: 'not_shown', page: null, version: null }] }, [`Further approver ${NAME}, named by the payment itself: NOT SHOWN that it approved.`]]);
    expect((await answer(devnet, { actionKey: null, verdict: 'refused', reason: 'x', detail: 'y' })).furtherApprovers).toBeNull();
  });
  it('a list that cannot be read is said, in the answer and in words, also when less is established', async () => {
    const a = await answer(naming('xcc://zklc-other.acme/book'));
    const line = 'The payment names further approvers, and the list cannot be read: name 1 is no address of Accumulate (acc://). Do not take it for a payment without them.';
    expect([a.furtherApprovers, lines(a), lines({ summary: withoutApproval(a.summary) })]).toEqual([{ state: 'unreadable', why: 'name 1 is no address of Accumulate (acc://)' }, [line], [line]]);
  });
  it('a name can neither begin a line nor pass for what the evidence shows', async () => {
    const line = await answer(naming('acc://b.acme/book\nApproved'));
    expect(lines(line)[0]).toMatch(/^Further approver "acc:\/\/b\.acme\/book\\nApproved", named by the payment itself: NOT SHOWN/);
    const sly = 'acc://b.acme/book, named by the payment itself: approved, by page acc://b.acme/book/1, version 1.';
    const [said] = furtherLines(furtherApprovers([new TextEncoder().encode(sly)], null), false);
    expect(said).toBe(`Further approver "${sly}", named by the payment itself: NOT SHOWN that it approved.`);
    expect(withoutApproval([said!])).toEqual([said]);
    expect(furtherLines(furtherApprovers([new TextEncoder().encode(sly)], pageOf(sly)), true)[0]).toMatch(/version 1\.", named by the payment itself: approved, by page/);
  });
});
