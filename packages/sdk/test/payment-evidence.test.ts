import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { CertenClient, fetchSharedProof, type TransactionEvidence } from '../src/index.js';
import { fetchSharedEvidence, kernelPaymentOf, loadPaymentEvidence, sharedEvidenceOf, verifyPaymentEvidence, type PaymentEvidenceSource } from '../src/verify.js';

/** Real evidence: payment 7c69d584 on Base Sepolia, and the first Midnight payment (public chain data). */
const fx = new URL('../../verify/test/fixtures/', import.meta.url);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const core = readFileSync(new URL('zk/bases/executed-7c69d584.json', fx));
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const BLOCK = { number: 74046825, hash: '0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336' as const };
/** The block in which the payment was proven, which the evidence rests on too. */
const PROVEN = { number: 74020710, hash: '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85' as const };
const evm = (over: object = {}) => ({ leg_index: 0, chain_id: 84532, core_sha256: sha(core), file: { sha256: sha(core), url: 'https://elsewhere.example/x' }, ...over });
const of = (evidence: Partial<TransactionEvidence>, files: Uint8Array[] = [core], rest: Partial<PaymentEvidenceSource> = {}): PaymentEvidenceSource => {
  const by = new Map(files.map((f) => [sha(f), f]));
  return { evidence: { intent_id: 'i', legs: [], ...evidence }, file: async (h) => by.get(h)!, txHash: TX, legCount: 1, ...rest };
};
const vouched = { trustedBlocks: [BLOCK, PROVEN].map((b) => ({ chainId: '84532', hash: b.hash })) };

/** A node of one chain: its last final block, and the hashes it holds. */
const node = (chain: number, finalized: number, hashes: Record<number, string>) => (async (_: string, init: { body: string }) => {
  const { method, params, id } = JSON.parse(init.body) as { method: string; params: string[]; id: number };
  const n = params[0] === 'finalized' ? finalized : Number(params[0]);
  const result = method === 'eth_chainId' ? `0x${chain.toString(16)}` : params[0] === 'finalized' ? { number: `0x${n.toString(16)}` } : hashes[n] ? { number: params[0], hash: hashes[n] } : null;
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;
const at = (fetch: typeof globalThis.fetch) => ({ rpc: ['https://node.example'], fetch });

describe('the evidence of a kernel payment on an EVM chain', () => {
  it('verifies the leg when its block is vouched for, and says what happened', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }), vouched);
    expect(v).toMatchObject({ overall: 'verified', tx_hash: TX, notes: [] });
    expect(v.legs[0]).toMatchObject({ state: 'verified', outcome: 'executed', intent_proven: true, basis: 'proof', target_tx: '0xac7f9e1e2a3538dddddb99ded50b620661bbce63e7f248840d2dbcdb3495b9cb' });
  });

  it('says the finality level that it found itself, and never the one that the gateway states', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 3 })] }), vouched);
    expect([v.overall, v.legs[0]!.finality_level, v.notes]).toEqual(['verified', 1, ['The gateway says finality level 3 for leg 0; its file proves level 1 here. Only what was proven here counts.']]);
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 1 })] }), vouched)).notes).toEqual([]);
    const other = await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 3 })] }, [core], { txHash: 'ab'.repeat(32) }), vouched);
    expect([other.overall, other.legs[0]!.finality_level]).toEqual(['failed', null]);
  });

  it('level 3 for a file that proves its blocks final, on nobody\'s word: the leg of the same payment on Adiri', async () => {
    const file = gunzipSync(readFileSync(new URL('finality/container/adiri-level3-7c69d584.json.gz', fx)));
    const at = evm({ leg_index: 3, chain_id: 2017, core_sha256: 'a3d2b4bd791029d671927e5c5eb79f907b8b9dc0a29657162d16e1883e83101f', file: { sha256: sha(file), url: '' }, finality_level: 3 });
    const v = await verifyPaymentEvidence(of({ evm_legs: [at] }, [file]));
    expect([v.overall, v.notes]).toEqual(['verified', []]);
    expect(v.legs[0]).toMatchObject({ outcome: 'executed', finality_level: 3, target_tx: '0x7a668b34ea014285b01fe9aa1dcbbff004179f959eb9f143d991ddff95f82ee3' });
  });

  it('establishes nothing without a source for the block, and shows no outcome then', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }));
    expect(v.overall).toBe('partial');
    expect(v.legs[0]).toMatchObject({ state: 'not_established', outcome: null, target_tx: null, finality_level: null });
  });

  it('takes the block from your node only when the node has it, final, with the same hash', async () => {
    const src = of({ evm_legs: [evm()] });
    expect((await verifyPaymentEvidence(src, at(node(84532, BLOCK.number, { [BLOCK.number]: BLOCK.hash, [PROVEN.number]: PROVEN.hash })))).overall).toBe('verified');
    const early = await verifyPaymentEvidence(src, at(node(84532, BLOCK.number - 1, { [BLOCK.number]: BLOCK.hash, [PROVEN.number]: PROVEN.hash })));
    expect([early.overall, early.legs[0]!.reason]).toEqual(['partial', expect.stringMatching(/as final yet/)]);
    const other = await verifyPaymentEvidence(src, at(node(84532, BLOCK.number, { [BLOCK.number]: `0x${'11'.repeat(32)}`, [PROVEN.number]: PROVEN.hash })));
    expect([other.overall, other.legs[0]!.outcome, other.legs[0]!.reason]).toEqual(['failed', null, expect.stringMatching(/another block/)]);
    await expect(verifyPaymentEvidence(src, at(node(84532, BLOCK.number, {})))).rejects.toMatchObject({ code: 'EVM_RPC_NO_BLOCK' });
    const wrong = await verifyPaymentEvidence(src, at(node(1, BLOCK.number, {})));
    expect([wrong.overall, wrong.notes]).toEqual(['partial', ['Your node of chain 1 was not asked: no leg with evidence is there.']]);
  });

  it.each([
    ['another payment', { txHash: 'ab'.repeat(32) }, {}, /not about ab/],
    ['another leg', {}, { leg_index: 1 }, /leg 0 on chain 84532/],
    ['another chain', {}, { chain_id: 421614 }, /leg 0 on chain 84532/],
    ['another core than the list names', {}, { core_sha256: 'cd'.repeat(32) }, /something else than the core/],
  ])('fails when the file is evidence of %s', async (_, rest, over, reason) => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm(over)] }, [core], rest), vouched);
    expect([v.overall, v.legs[0]!.state, v.legs[0]!.outcome, v.legs[0]!.target_tx]).toEqual(['failed', 'failed', null, null]);
    expect(v.legs[0]!.reason).toMatch(reason);
  });

  it('fails a changed or foreign file, and throws for bytes that do not hash to their name', async () => {
    const bad = Buffer.from(core.toString().replace('7c69d584', '7c69d585'));
    expect(bad.equals(core)).toBe(false);
    for (const f of [bad, Buffer.from('{"verified":true}'), Buffer.from([1, 2, 3])]) {
      const v = await verifyPaymentEvidence(of({ evm_legs: [evm({ file: { sha256: sha(f), url: '' }, core_sha256: sha(f) })] }, [f]), vouched);
      expect([v.overall, v.legs[0]!.outcome]).toEqual(['failed', null]);
    }
    await expect(verifyPaymentEvidence({ ...of({ evm_legs: [evm()] }), file: async () => bad })).rejects.toMatchObject({ code: 'EVIDENCE_HASH_MISMATCH' });
  });

  it('is partial while a leg has no evidence, its file is away, or nobody says how many legs there are but the ones that are there hold', async () => {
    const two = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { legCount: 2 }), vouched);
    expect([two.overall, two.notes]).toEqual(['partial', ['1 of the 2 legs have no evidence yet.']]);
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm({ file: null })] }))).overall).toBe('partial');
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm(), evm()] }, [core], { legCount: 2 }), vouched)).overall).toBe('partial');
    expect((await verifyPaymentEvidence(of({}))).overall).toBe('no_evidence');
    const link = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { txHash: null, legCount: null }), vouched);
    expect([link.overall, link.tx_hash]).toEqual(['verified', TX]);
    expect(link.notes.join()).toMatch(/further legs is not shown.*yours to compare/);
  });
});

describe('the evidence of a kernel payment on Midnight', () => {
  const dir = new URL('mn/first-midnight-payment/', fx);
  const set = JSON.parse(readFileSync(new URL(`sets/${readdirSync(new URL('sets/', dir))[0]}`, dir), 'utf8')) as { entry: string; release: string; bundles: { name: string; sha256: string }[] };
  const read = (h: string) => readFileSync(new URL(`files/${h}`, dir));
  const ref = (h: string) => ({ sha256: h, url: '' });
  const files = [set.entry, set.release, ...set.bundles.map((b) => b.sha256)].map(read);
  const legOf = (over: object = {}) => ({ leg_index: 0, chain_id: 6436001, entry: ref(set.entry), release: ref(set.release), bundles: set.bundles.map((b) => ({ name: b.name, ...ref(b.sha256) })), ...over });
  const tx = '1757eece474fedbe7689868e298bf53da1f9dbb34a9a1ea7d42bd7516cd1e17c';
  const src = (over: object = {}, rest: Partial<PaymentEvidenceSource> = {}) => of({ legs: [legOf(over)] }, files, { txHash: tx, ...rest });

  it('holds against the release the caller names, and says that it is the attestors\' word', async () => {
    const v = await verifyPaymentEvidence(src(), { midnightRelease: set.release });
    expect(v.overall).toBe('verified');
    expect(v.legs[0]).toMatchObject({ outcome: 'executed', basis: 'attestors', intent_proven: true, target_tx: '0x7a240f776a7a77206a10dbcd50e85466b5f0861d05a646151b76b50d53e136f6' });
    expect(v.legs[0]!.summary[0]).toMatch(/^4 attestors signed.*not a proof/);
  });
  it('takes no release from the gateway: without one of the caller it is not established, with another one it fails', async () => {
    const none = await verifyPaymentEvidence(src());
    expect([none.overall, none.legs[0]!.outcome, none.legs[0]!.reason]).toEqual(['partial', null, expect.stringContaining(set.release)]);
    expect((await verifyPaymentEvidence(src(), { midnightRelease: 'ab'.repeat(32) })).overall).toBe('failed');
  });
  it('fails for another payment or network, and does not establish an approval whose headers are missing', async () => {
    const o = { midnightRelease: set.release };
    expect((await verifyPaymentEvidence(src({}, { txHash: 'ab'.repeat(32) }), o)).overall).toBe('failed');
    expect((await verifyPaymentEvidence(src({ chain_id: 1 }), o)).legs[0]).toMatchObject({ state: 'failed', reason: expect.stringMatching(/network 6436001/) });
    expect((await verifyPaymentEvidence(src({ bundles: legOf().bundles.slice(0, -1) }), o)).legs[0]).toMatchObject({ state: 'not_established', outcome: null });
  });
});

describe('where the evidence comes from', () => {
  const open: http.Server[] = [];
  afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });
  const stub = async (answer: (path: string) => [number, unknown]) => {
    const asked: [string, string | undefined][] = [];
    const s = http.createServer((q, r) => {
      asked.push([q.url!, q.headers['x-api-key'] as string | undefined]);
      const [status, body] = answer(q.url!);
      r.writeHead(status, { 'content-type': 'application/json' }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    });
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    open.push(s);
    return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked };
  };
  const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
  const list = { intent_id: ID, legs: [], evm_legs: [evm()] };

  it('reads a share link without a key, and each file from the host of the link, whatever address the list gives', async () => {
    const g = await stub((p) => (p === '/v1/proof/shared/cps_t' ? [200, { proof_id: null, shared: true, expires_at: '', view_count: 1, evidence: list }] : p === `/v1/proof/shared/cps_t/${sha(core)}` ? [200, core] : [404, {}]));
    const src = (await fetchSharedEvidence(`${g.url}/v1/proof/shared/cps_t`))!;
    expect((await verifyPaymentEvidence(src, vouched)).overall).toBe('verified');
    expect(g.asked).toEqual([['/v1/proof/shared/cps_t', undefined], [`/v1/proof/shared/cps_t/${sha(core)}`, undefined]]);
    expect(sharedEvidenceOf('cps_t', await stub(() => [200, { proof_id: 'p', bundle: {} }]).then((b) => fetchSharedProof('cps_t', { baseUrl: b.url })))).toBeNull();
  });

  it('knows a payment of your own by its id and by its transaction, and has an empty list while there is no evidence', async () => {
    const intent = { intent_id: ID, execution_mode: 'kernel', accum_tx_hash: TX, legs: [{}] };
    let there = true;
    const g = await stub((p) => (p === `/v1/transaction/${ID}` || p === `/v1/kernel-intents/${TX}` ? [200, intent] : p === `/v1/transaction/${ID}/evidence` ? (there ? [200, list] : [404, { error: 'x', code: 'KERNEL_EVIDENCE_NOT_FOUND' }])
      : p.endsWith(sha(core)) ? [200, core] : [404, { error: 'x', code: 'NOT_FOUND' }]));
    const client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: g.url, maxRetries: 0 } as never);
    expect([await kernelPaymentOf(client, ID), await kernelPaymentOf(client, `0x${TX.toUpperCase()}`), await kernelPaymentOf(client, 'ab'.repeat(32)), await kernelPaymentOf(client, 'x')]).toEqual([ID, ID, null, null]);
    expect((await verifyPaymentEvidence(await loadPaymentEvidence(client, ID), vouched)).overall).toBe('verified');
    there = false;
    expect(await verifyPaymentEvidence(await loadPaymentEvidence(client, ID))).toMatchObject({ overall: 'no_evidence', leg_count: 1 });
  });
});
