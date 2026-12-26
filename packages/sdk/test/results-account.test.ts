import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paymentVerdictOfFile, readEvidenceFileKind, readResultsAccount, RESULTS_ACCOUNT_LIMIT, standingOf, statedCorrectionsOf, verifyEvidenceFile, verifyPaymentEvidence, verifyZkevFile } from '../src/verify.js';
import { ACCOUNT, accountNode, answerOf, BOOK, correct, notRun, result, saysOf, txOf } from '../../verify/test/helpers/entries.js';

/** Whether an outcome was corrected later stands on the results account. Real evidence: payment 7c69d584 on Base Sepolia. */
const raw = readFileSync(new URL('../../verify/test/fixtures/zk/bases/executed-7c69d584.json', import.meta.url));
const bases = (name: string) => readFileSync(new URL(`../../verify/test/fixtures/zk/bases/${name}.json`, import.meta.url));
const vouchedFor = (name: string) => ({
  trustedBlocks: (JSON.parse(readFileSync(new URL('../../verify/test/fixtures/zk/core-vectors.json', import.meta.url), 'utf8')) as { name: string; trustedBlocks: { chainId: string; hash: `0x${string}` }[] }[]).find((x) => x.name === name)!.trustedBlocks,
  releaseList: JSON.parse(readFileSync(new URL('../../verify/test/fixtures/zk/release-lists/test-only-two-releases.json', import.meta.url), 'utf8')) as unknown,
});
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const trustedBlocks = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'].map((hash) => ({ chainId: '84532', hash: hash as `0x${string}` }));
const v = await verifyZkevFile(raw, { trustedBlocks });
const says = saysOf(v);
const other = notRun(says);
const first = result(v.actionKey, says);
const wrong = result(v.actionKey, other);
const on = (...a: Parameters<typeof accountNode>) => ({ resultsAccount: ACCOUNT, accumulateRpc: 'https://node.example/v3', accumulateFetch: accountNode(...a) });
const file = (o: object = {}) => verifyEvidenceFile(raw, { trustedBlocks, payment: TX, ...o });
const { file_sha256: sha } = await file();
const list = { intent_id: 'i', legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: v.evidenceHash!.slice(2), file: { sha256: sha, url: '' } }] };
const payment = (o: object = {}, blocks = trustedBlocks) => verifyPaymentEvidence({ evidence: list, file: async () => raw, txHash: TX }, { trustedBlocks: blocks, ...o });

describe('evidence against the results account', () => {
  it('without the account, the answer says that it is not known, and the verdict stays', async () => {
    const f = await file();
    expect([f.verdict, f.standing!.state, f.summary.at(-1)]).toEqual(['verified', 'not_known', expect.stringMatching(/^Not known: whether this outcome was corrected later/)]);
    expect(paymentVerdictOfFile(f).legs[0]).toMatchObject({ state: 'verified', standing: { state: 'not_known', corrections: null } });
    expect((await payment()).legs[0]).toMatchObject({ state: 'verified', standing: { state: 'not_known' }, summary: expect.arrayContaining([expect.stringMatching(/^Not known: whether/)]) });
  });
  it('the outcome holds; after a correction it still says what was written first', async () => {
    expect((await file(on([first]))).standing).toMatchObject({ state: 'holds', corrections: 0 });
    const list = [wrong, correct(wrong, says, true)];
    expect(await file(on(list))).toMatchObject({ verdict: 'verified', standing: { state: 'holds', corrections: 1, ruled: true, first: { status: 'not_executed', entry_tx: txOf(0) }, now: { status: 'executed', entry_tx: txOf(1) } } });
    const p = await payment(on(list));
    expect(p.legs[0]).toMatchObject({ state: 'verified', outcome: 'executed', standing: { corrections: 1 } });
    expect(p.legs[0]!.summary.at(-1)).toMatch(/Corrected once\. Written first: it did not run.*a person ruled/);
  });
  it('an outcome that was corrected later is refused by name, as a file and as a payment, whether its blocks are vouched for or not', async () => {
    const o = on([first, correct(first, other)]);
    const f = await file(o);
    expect(f).toMatchObject({ verdict: 'refused', reason: 'outcome_corrected', outcome: null, standing: { state: 'corrected' } });
    expect(paymentVerdictOfFile(f)).toMatchObject({ overall: 'failed', legs: [{ state: 'failed', outcome: null, target_tx: null, reason: expect.stringMatching(/^outcome_corrected: Another outcome holds now/), standing: { now: { status: 'not_executed' } } }] });
    for (const blocks of [trustedBlocks, []]) {
      const p = await payment(o, blocks);
      expect(p).toMatchObject({ overall: 'failed', legs: [{ state: 'failed', outcome: null, target_tx: null, finality_level: null, reason: expect.stringMatching(/^outcome_corrected: /) }] });
      expect(p.legs[0]!.summary).toEqual([]);
    }
  });
  it('an account that says another outcome, and never this one: not established', async () => {
    expect(await file(on([wrong]))).toMatchObject({ verdict: 'unverifiable', reason: 'entry_differs' });
    expect((await payment(on([wrong]))).legs[0]).toMatchObject({ state: 'not_established', outcome: null, reason: expect.stringMatching(/^entry_differs: /) });
  });
  it('reads the account to its end, over several pages', async () => {
    const list = [first, ...Array.from({ length: 45 }, () => Buffer.from('{}')), correct(first, other)];
    const read = await readResultsAccount(on(list));
    expect('entries' in read && [read.entries.length, read.book, standingOf(v, read)!.state]).toEqual([48, BOOK, 'corrected']);
  });
  it.each([
    ['the node gives fewer entries than it says', [[first], { short: true }], /shows 3 entries .* and does not give entry 2/],
    ['the last entry cannot be read', [[first, correct(first, other)], { cut: true }], /entry 2 of .* cannot be read/],
    ['the node is behind', [[first], { behindMs: 11 * 60_000 }], /is behind: its last block is of/],
    ['the account is not there', [[first], { missing: true }], /is not there/],
    ['two key books hold it', [[first], { authorities: [{ url: BOOK }, { url: 'acc://x.acme/book' }] }], /not held by exactly one key book/],
    ['its key book is switched off', [[first], { authorities: [{ url: BOOK, disabled: true }] }], /not held by exactly one key book/],
    ['the key book of the account said no to a correction', [[first, { bytes: correct(first, other), vote: 'reject' }]], /does not show who signed/],
    ['nobody shows who signed', [[first, { bytes: correct(first, other), book: null }]], /does not show who signed/],
  ] as [string, Parameters<typeof accountNode>, RegExp][])('not known, and never "not corrected", when %s', async (_n, a, why) => {
    const f = await file(on(...a));
    expect([f.verdict, f.reason, f.standing!.state, f.standing!.corrections, f.standing!.text]).toEqual(['unverifiable', 'standing_not_known', 'not_known', null, expect.stringMatching(why)]);
    expect(f.standing!.text).toMatch(/^Not known: whether this outcome was corrected later/);
  });
  it('a payment of one leg is `verified` as a whole only when the account that was named answers', async () => {
    const [bytes, o] = [bases('executed-27a6f15d'), vouchedFor('executed-27a6f15d')];
    const v1 = await verifyZkevFile(bytes, o);
    const leg = JSON.parse(bytes.toString());
    const ref = (leg.core ?? leg).leg;
    const src = { evidence: { intent_id: 'i', legs: [], evm_legs: [{ leg_index: ref.legIndex, chain_id: Number(ref.chainId), core_sha256: v1.evidenceHash!.slice(2), file: { sha256: 'aa'.repeat(32), url: '' } }] }, file: async () => bytes, txHash: ref.txHash.slice(2) };
    src.evidence.evm_legs[0]!.file.sha256 = createHash('sha256').update(bytes).digest('hex');
    const mine = result(v1.actionKey, saysOf(v1));
    const dead = (async () => { throw new Error('connect refused'); }) as unknown as typeof fetch;
    const said = async (more: object) => { const p = await verifyPaymentEvidence(src, { ...o, ...more }); return [p.overall, p.legs[0]!.state, p.legs[0]!.outcome, p.legs[0]!.reason?.split(':')[0] ?? null]; };
    expect(await said({})).toEqual(['verified', 'verified', 'executed', null]);
    expect(await said(on([mine]))).toEqual(['verified', 'verified', 'executed', null]);
    for (const [how, reason] of [[on([mine], { behindMs: 11 * 60_000 }), 'standing_not_known'], [on([mine], { short: true }), 'standing_not_known'], [{ ...on([mine]), accumulateFetch: dead }, 'standing_not_known'], [on([mine], { missing: true }), 'standing_not_known'], [on([]), 'no_entry']] as const) {
      expect(await said(how)).toEqual(['partial', 'not_established', null, reason]);
    }
  });
  it('an account with more entries than are read is said to be so at once; what comes meanwhile is read too', async () => {
    let asked = 0;
    const huge = (async (_: unknown, init: { body: string }) => { asked++; const { params: { query } } = JSON.parse(init.body); return new Response(JSON.stringify({ result: query ? { records: [{}], total: RESULTS_ACCOUNT_LIMIT + 1, lastBlockTime: new Date().toISOString() } : { account: { type: 'dataAccount', url: ACCOUNT, authorities: [{ url: BOOK }] } } })); }) as unknown as typeof fetch;
    expect((await file({ ...on([]), accumulateFetch: huge }))).toMatchObject({ reason: 'standing_not_known', standing: { text: expect.stringMatching(/has 20001 entries, and no more than 20000 are read/) } });
    expect(asked).toBe(2);
    // 200 entries at first; the correction comes while they are read.
    const list = [first, ...Array.from({ length: 198 }, () => Buffer.from('{}'))];
    const [early, late] = [answerOf(list), answerOf([...list, correct(first, other)])];
    let n = 0;
    const grows = (async (_: unknown, init: { body: string }) => new Response(JSON.stringify((++n < 5 ? early : late)(init.body)))) as unknown as typeof fetch;
    expect((await file({ ...on([]), accumulateFetch: grows })).reason).toBe('outcome_corrected');
  });
  it('what the gateway says of a correction is told, and evidence of another outcome than its present one is not `verified`', async () => {
    const now = { outcome: v.outcome!.status, reason: null, execute_tx: v.outcome!.transaction, block_number: Number(v.outcome!.block.number), block_hash: v.outcome!.block.hash };
    const was = { outcome: 'not_executed', reason: 'window_passed', execute_tx: null, block_number: 5, block_hash: '0x05' };
    const intent = (leg: object, ...corrections: object[]) => ({ legs: [{ leg_index: 0, chain_id: 84532, ...leg, corrections }, { leg_index: 1, chain_id: 2017 }] }) as never;
    const ask = (leg: object, ...c: object[]) => verifyPaymentEvidence({ evidence: list, file: async () => raw, txHash: TX, statedCorrections: statedCorrectionsOf(intent(leg, ...c)) }, { trustedBlocks });
    const same = await ask(now, { number: 1, was }, { number: 2, was: now, ruled: true });
    expect(same.legs[0]).toMatchObject({ state: 'verified', gateway_correction: { count: 2, ruled: true, first: was, now } });
    expect(same.notes.find((x) => /corrected/.test(x))).toMatch(/^The gateway says that the outcome of leg 0 was corrected 2 times, the last time by a person\. At first: it did not run \(window_passed\), block 5\. Now: it ran, in 0x.* proves the one that it says holds now\. That is the gateway's word/);
    for (const other of [was, { ...now, execute_tx: `0x${'1'.repeat(64)}` }, { ...now, block_hash: `0x${'1'.repeat(64)}` }, {}]) {
      const gone = await ask(other, { number: 1, was: now });
      expect(gone.legs[0]).toMatchObject({ state: 'not_established', outcome: null, target_tx: null, reason: expect.stringMatching(/^gateway_says_corrected: The gateway says .* corrected once\./) });
    }
    expect((await ask(now)).legs[0]).toMatchObject({ state: 'verified', gateway_correction: null });
  });
  it('a node that does not answer is "not known" too; an account or a node that is none is a mistake of the caller', async () => {
    const dead = (async () => { throw new Error('connect refused'); }) as unknown as typeof fetch;
    expect((await file({ ...on([first]), accumulateFetch: dead })).standing).toMatchObject({ state: 'not_known', text: expect.stringMatching(/connect refused/) });
    for (const resultsAccount of ['certen', 'acc://x.acme', 'https://x/y']) await expect(file({ ...on([first]), resultsAccount })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(file({ ...on([first]), accumulateRpc: 'http://node.example' })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
  });
  it('an entry in place of a file is said to be one', () => {
    for (const e of [first, correct(first, other)]) expect(() => readEvidenceFileKind(e)).toThrow(/an entry of the results account \(certen-exec-(result|correction)\/1\), and proves nothing by itself/);
  });
  it('reads the account of the first Midnight payment as Kermit gave it: its creation and an entry by its key book', async () => {
    // The other two records of the file are of another account.
    const records = (JSON.parse(readFileSync(new URL('./fixtures/results-account-kermit.json', import.meta.url), 'utf8')) as any[]).slice(0, 2); // eslint-disable-line @typescript-eslint/no-explicit-any
    const account = 'acc://certen-mnattest-wb.acme/execution-results';
    const book = 'acc://certen-mnattest-wb.acme/book';
    const node = (async (_: unknown, init: { body: string }) => {
      const { params: { query } } = JSON.parse(init.body);
      return new Response(JSON.stringify({ result: query ? { records: records.slice(query.range.start), total: records.length, lastBlockTime: new Date().toISOString() } : { account: { type: 'dataAccount', url: account, authorities: [{ url: book }] } } }));
    }) as unknown as typeof fetch;
    const read = await readResultsAccount({ resultsAccount: account, accumulateFetch: node });
    if (!('entries' in read)) throw new Error(read.unreadable);
    expect(read.entries.map((e) => [e.tx.slice(0, 8), e.data.length, e.books])).toEqual([['0fea0194', 0, null], ['d969f500', 1, [book]]]);
    expect(standingOf(v, read)!.state).toBe('no_entry');
  });
  it('the helper is a node of its own', () => expect(answerOf([])(JSON.stringify({ id: 1, params: { scope: 'acc://other.acme/x' } }))).toMatchObject({ error: { code: -33404 } }));
});
