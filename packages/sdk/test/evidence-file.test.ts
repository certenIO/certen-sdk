import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { StatedSlot } from '../src/types.js';
import { paymentVerdictOfFile, readEvidenceFileKind, verifyEvidenceFile, verifyZkevFile, withStanding } from '../src/verify.js';

/** The evidence file of a kernel payment, as the web app, a share link and the gateway give it. Real evidence: payment 7c69d584 on Base Sepolia. */
const fx = new URL('../../verify/test/fixtures/', import.meta.url);
const raw = readFileSync(new URL('zk/bases/executed-7c69d584.json', fx));
const doc = JSON.parse(raw.toString());
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const BLOCK = { number: 74046825, hash: '0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336' as const };
const PROVEN = { number: 74020710, hash: '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85' as const };
const trustedBlocks = [BLOCK, PROVEN].map((b) => ({ chainId: '84532', hash: b.hash }));
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
const codeOf = (f: () => unknown): string => { try { f(); return 'none'; } catch (e) { return (e as { code: string }).code; } };

describe('the evidence file of a kernel payment', () => {
  it('has the answer of the verifier, word for word, and the name of the file', async () => {
    for (const o of [{}, { trustedBlocks }]) {
      const { file_sha256, about, ...answer } = await verifyEvidenceFile(raw, o);
      expect(answer).toEqual(withStanding(await verifyZkevFile(raw, o)));
      expect(file_sha256).toBe(createHash('sha256').update(raw).digest('hex'));
      expect(about).toEqual({ tx: TX, leg_index: 0, chain: '84532', legs: 4 });
    }
    expect((await verifyEvidenceFile(raw, { trustedBlocks, payment: `acc://${TX}@harbor.acme/kernel` })).verdict).toBe('verified');
    expect((await verifyEvidenceFile(raw, { trustedBlocks, payment: TX })).verdict).toBe('verified');
    expect((await verifyEvidenceFile(raw, { trustedBlocks, payment: `0x${TX.toUpperCase()}` })).verdict).toBe('verified');
  });

  it('is refused for another payment, with nothing said of an outcome, whether its block is vouched for or not', async () => {
    const other = TX.replace(/f$/, 'e');
    for (const o of [{}, { trustedBlocks }]) {
      const v = await verifyEvidenceFile(raw, { ...o, payment: other });
      expect([v.verdict, v.reason, v.outcome, v.intentProven]).toEqual(['refused', 'other_payment', null, null]);
      expect(v.summary).toEqual([`Refused: other_payment. The file is about Accumulate transaction ${TX}, not about ${other}.`]);
      expect(paymentVerdictOfFile(v)).toMatchObject({ overall: 'failed', tx_hash: TX, legs: [{ state: 'failed', outcome: null, target_tx: null }] });
    }
    await expect(verifyEvidenceFile(raw, { payment: TX.slice(1) })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('without its state proof the right payment is not established, and never refused as another; a wrong one still is', async () => {
    const at = (p: string) => readFileSync(new URL(`zk/${p}`, fx), 'utf8');
    const { core } = JSON.parse(at('bases/not-executed-epoch-moved-80b43429.json'));      // without the additions, where the state proof is
    const o = { trustedBlocks: JSON.parse(at('core-vectors.json')).find((x: any) => x.name === 'not-executed-epoch-moved-80b43429').trustedBlocks, releaseList: JSON.parse(at('release-lists/test-only-two-releases.json')) };
    const payment = core.leg.txHash as string;
    const v = await verifyEvidenceFile(bytes(core), { ...o, payment });
    const alone = await verifyZkevFile(bytes(core), o);
    expect([v.verdict, v.reason, v.actionKey]).toEqual(['unverifiable', alone.reason, null]);
    expect(paymentVerdictOfFile(v)).toMatchObject({ overall: 'partial', tx_hash: payment.slice(2), leg_count: 1, legs: [{ leg_index: 0, state: 'not_established', outcome: null }] });
    expect(await verifyEvidenceFile(bytes(core), { ...o, payment: 'ab'.repeat(32) })).toMatchObject({ verdict: 'refused', reason: 'other_payment' });
  });

  it('of which nothing can be said, because it is larger than the verifier takes, is not refused as another payment: it is said that it shows none', async () => {
    const v = await verifyEvidenceFile(Buffer.concat([raw, Buffer.alloc(64 * 1024 * 1024, ' ')]), { trustedBlocks, payment: TX });
    expect([v.verdict, v.reason, v.about, v.outcome]).toEqual(['unverifiable', 'too_large', null, null]);
    expect(v.summary.at(-1)).toMatch(/does not show which payment it is about/);
  });

  it('is refused when one byte of any part is changed', async () => {
    const parts: (string | number)[][] = [];
    const walk = (v: any, at: (string | number)[]): void => {
      for (const k of Object.keys(v)) (v[k] !== null && typeof v[k] === 'object' ? walk(v[k], [...at, k]) : typeof v[k] === 'string' && parts.push([...at, k]));
    };
    walk(doc, []);
    expect(parts.length).toBeGreaterThan(80);
    const got: Record<string, string> = {};
    for (const p of parts) {
      const d = structuredClone(doc);
      const holder = p.slice(0, -1).reduce((x: any, k) => x[k], d);
      const s = holder[p.at(-1)!] as string;
      const i = s.length >> 1;
      holder[p.at(-1)!] = s.slice(0, i) + (s[i] === '0' ? '1' : '0') + s.slice(i + 1);
      const changed = bytes(d);
      expect([changed.length, changed.filter((b, n) => b !== raw[n]).length], p.join('.')).toEqual([raw.length, 1]);
      const v = await verifyEvidenceFile(changed, { trustedBlocks }).catch((e: { code: string }) => ({ verdict: e.code }));
      if (v.verdict !== 'refused') got[p.join('.')] = v.verdict;
    }
    expect(got).toEqual({
      'format': 'EVIDENCE_FILE_UNKNOWN',                       // it no longer says that it is one: refused by name
      'authorization.event.header': 'unverifiable',            // the header of a block that nobody has heard of, and that nobody vouches for
    });
  }, 300_000);

  it('is refused when it is cut short, and never passes for a file of another kind', async () => {
    const v = await verifyEvidenceFile(raw.subarray(0, raw.length - 1), { trustedBlocks });
    expect([v.verdict, v.reason]).toEqual(['refused', 'format']);
    expect((await verifyEvidenceFile(bytes({ ...doc, verified: true, proof_v2: {} }), { trustedBlocks })).verdict).toBe('refused');
  });

  it('asks a node only when one is named, and takes a block from it only when it has it, final, with the same hash', async () => {
    const node = (chain: number, finalized: number, hashes: Record<number, string>) => (async (_: string, init: { body: string }) => {
      const { method, params, id } = JSON.parse(init.body) as { method: string; params: string[]; id: number };
      const n = params[0] === 'finalized' ? finalized : Number(params[0]);
      const result = method === 'eth_chainId' ? `0x${chain.toString(16)}` : params[0] === 'finalized' ? { number: `0x${n.toString(16)}` } : hashes[n] ? { number: params[0], hash: hashes[n] } : null;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const ask = (chain: number, last: number, hashes: Record<number, string>) => verifyEvidenceFile(raw, { rpc: ['https://node.example'], fetch: node(chain, last, hashes) });
    const real = { [BLOCK.number]: BLOCK.hash, [PROVEN.number]: PROVEN.hash };
    expect((await ask(84532, BLOCK.number, real)).verdict).toBe('verified');
    const early = await ask(84532, BLOCK.number - 1, real);
    expect([early.verdict, early.summary.at(-1)]).toEqual(['unverifiable', expect.stringMatching(/^Not compared: .*as final yet/)]);
    const other = await ask(84532, BLOCK.number, { ...real, [BLOCK.number]: `0x${'11'.repeat(32)}` });
    expect([other.verdict, other.reason, other.outcome]).toEqual(['refused', 'other_block', null]);
    await expect(ask(84532, BLOCK.number, {})).rejects.toMatchObject({ code: 'EVM_RPC_NO_BLOCK' });
    const idle = await ask(1, BLOCK.number, real);
    expect([idle.verdict, idle.summary.at(-1)]).toEqual(['unverifiable', expect.stringMatching(/^Not asked: your node of chain 1/)]);
  });

  it('is a payment verdict of one leg of four, which is verified as a leg only with the approval', async () => {
    const good = await verifyEvidenceFile(raw, { trustedBlocks, payment: TX });
    expect(paymentVerdictOfFile(good)).toMatchObject({ overall: 'partial', tx_hash: TX, leg_count: 4, notes: ['Only leg 0 of 4 was checked. Nothing is said here of leg 1, 2, 3.'], legs: [{ leg_index: 0, chain_id: 84532, state: 'verified', outcome: 'executed', finality_level: 1 }] });
    expect(paymentVerdictOfFile({ ...good, intentProven: false })).toMatchObject({ overall: 'partial', legs: [{ state: 'not_established', outcome: null, target_tx: null, finality_level: null }] });
    expect(paymentVerdictOfFile(await verifyEvidenceFile(raw))).toMatchObject({ overall: 'partial', legs: [{ outcome: null }] });
  });

  it('names who approved in the leg, only when it is verified', async () => {
    const good = await verifyEvidenceFile(raw, { trustedBlocks });
    const approvers = { authorities: [{ authority: 'acc://a.acme/book', page: 'acc://a.acme/book/1', version: 1, threshold: 1, signers: [{ key: '0x11' as const, type: 'ed25519' }] }] };
    expect([good.approvers, paymentVerdictOfFile(good).legs[0]!.approvers]).toEqual(['not_shown', null]);
    expect(paymentVerdictOfFile({ ...good, approvers }).legs[0]!.approvers).toEqual(approvers);
    expect(paymentVerdictOfFile({ ...good, approvers, intentProven: false }).legs[0]!.approvers).toBeNull();
    expect(paymentVerdictOfFile({ ...good, approvers, verdict: 'unverifiable' }).legs[0]!.approvers).toBeNull();
    expect(await verifyEvidenceFile(raw, { trustedBlocks, require: ['authority'] })).toMatchObject({ verdict: 'unverifiable', reason: 'authority' });
    // a file that is refused here names nobody
    expect((await verifyEvidenceFile(raw, { trustedBlocks, payment: 'ab'.repeat(32) })).approvers).toBe('not_shown');
  });

  it('says of each storage slot that you name what it held after the block, by the file alone, and nothing of a file that does not count', async () => {
    const made = gunzipSync(readFileSync(new URL('worker/executed-cfdc0555-slots.json.gz', fx)));
    const file = JSON.parse(made.toString());
    const { address, slots } = file.additions[0].accounts[1];
    const one = `0x${'1'.padStart(64, '0')}`;
    const blocks = (await verifyEvidenceFile(made)).blocks.map((b) => ({ chainId: '84532', hash: b.hash as `0x${string}` }));
    const expectedState = [{ account: address, slot: slots[1], value: one }, { account: address, slot: slots[0], value: one }];
    const v = await verifyEvidenceFile(made, { trustedBlocks: blocks, expectedState });
    expect([v.verdict, v.expectedState]).toEqual(['verified', [{ ...expectedState[0], result: 'met' }, { ...expectedState[1], result: 'not_met', found: `0x${'0'.repeat(64)}` }]]);
    const other = await verifyEvidenceFile(made, { trustedBlocks: blocks, expectedState, payment: TX });
    expect([other.reason, other.expectedState.map((x) => [x.result, x.why, x.found])]).toEqual(['other_payment', [['not_shown', 'not_verified', undefined], ['not_shown', 'not_verified', undefined]]]);
    expect(other.summary.filter((x) => /as you expect/i.test(x))).toEqual([]);
    const states: StatedSlot[] = [{ ...expectedState[0]!, result: 'not_read' }, { ...expectedState[1]!, result: 'not_met', found: one }];
    expect(states.length).toBe(2);
  });
  it('is the verdict of the whole payment when its transaction has one leg', async () => {
    const one = JSON.parse(readFileSync(new URL('zk/core-vectors.json', fx), 'utf8')).find((x: any) => x.name === 'executed-27a6f15d');
    const v = await verifyEvidenceFile(readFileSync(new URL('zk/bases/executed-27a6f15d.json', fx)), { trustedBlocks: one.trustedBlocks, releaseList: JSON.parse(readFileSync(new URL('zk/release-lists/test-only-two-releases.json', fx), 'utf8')) });
    expect(paymentVerdictOfFile(v)).toMatchObject({ overall: 'verified', leg_count: 1, notes: [], legs: [{ state: 'verified', finality_level: v.block.level }] });
  });
});

describe('what a file is', () => {
  const mn = new URL('mn/first-midnight-payment/files/', fx);
  it('knows the evidence of a kernel payment, bare and with additions, and the proofs of before', () => {
    expect(readEvidenceFileKind(raw).kind).toBe('kernel');
    expect(readEvidenceFileKind(readFileSync(new URL('zk/bases/not-executed-epoch-moved-80b43429.json', fx))).kind).toBe('kernel');
    for (const d of [{ verified: true }, { proof_components: {} }, { bundle: { proof_v2: {} } }, { format: 'certen-proof-v2-accumulate-portable/1' }]) expect(readEvidenceFileKind(bytes(d))).toEqual({ kind: 'proof', document: d });
  });
  it.each([
    ['nothing of ours', bytes({ hello: 1 }), /neither the evidence file/],
    ['a list', bytes([doc]), /neither the evidence file/],
    ['a word', bytes('verified'), /neither the evidence file/],
    ['the answer of the gateway that lists the files', bytes({ intent_id: 'i', legs: [], evm_legs: [] }), /the list of the evidence files/],
    ['the answer behind a share link', bytes({ proof_id: null, shared: true, evidence: { intent_id: 'i', legs: [] } }), /the list of the evidence files/],
    ...readdirSync(mn).map((f): [string, Buffer, RegExp] => [`a Midnight file ${f.slice(0, 8)}`, readFileSync(new URL(f, mn)), /several files that prove a leg on Midnight/]),
  ])('refuses %s by name', (_, file, why) => {
    expect(codeOf(() => readEvidenceFileKind(file))).toBe('EVIDENCE_FILE_UNKNOWN');
    expect(() => readEvidenceFileKind(file)).toThrow(why);
  });
  it('never repeats what an unreadable file holds', () => {
    const secret = Buffer.from('SECRET=abcdef');
    expect(codeOf(() => readEvidenceFileKind(secret))).toBe('UNREADABLE_BUNDLE');
    expect(() => readEvidenceFileKind(secret)).toThrow(/^(?!.*(SECRET|abcdef))/);
  });
  it('sends a proof of before to its own check', async () => {
    await expect(verifyEvidenceFile(bytes({ verified: true }))).rejects.toMatchObject({ code: 'NOT_A_KERNEL_PAYMENT' });
  });
});
