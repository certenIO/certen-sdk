import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { CertenClient, fetchSharedProof, type TransactionEvidence } from '../src/index.js';
import { fetchSharedEvidence, intentOf, kernelPaymentOf, loadPaymentEvidence, sharedEvidenceOf, shareEvidenceOrProof, verifyPaymentEvidence, verifyZkevFile, type PaymentEvidenceSource } from '../src/verify.js';

/** Real evidence: payment 7c69d584 on Base Sepolia, and the first Midnight payment (public chain data). */
const fx = new URL('../../verify/test/fixtures/', import.meta.url);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const core = readFileSync(new URL('zk/bases/executed-7c69d584.json', fx));
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const BLOCK = { number: 74046825, hash: '0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336' as const };
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
/** The block in which the payment was proven, which the evidence rests on too. */
const PROVEN = { number: 74020710, hash: '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85' as const };
const evm = (over: object = {}) => ({ leg_index: 0, chain_id: 84532, core_sha256: sha(core), file: { sha256: sha(core), url: 'https://elsewhere.example/x' }, ...over });
const of = (evidence: Partial<TransactionEvidence>, files: Uint8Array[] = [core], rest: Partial<PaymentEvidenceSource> = {}): PaymentEvidenceSource => {
  const by = new Map(files.map((f) => [sha(f), f]));
  return { evidence: { intent_id: 'i', legs: [], ...evidence }, file: async (h) => by.get(h)!, txHash: TX, ...rest };
};
const others = 'Legs 1, 2 and 3 of the 4 legs have no evidence here: there is none yet, or this gateway does not list it.';
const base = (name: string) => readFileSync(new URL(`zk/bases/${name}.json`, fx));
const vouchedFor = (name: string) => ({
  trustedBlocks: (JSON.parse(readFileSync(new URL('zk/core-vectors.json', fx), 'utf8')) as { name: string; trustedBlocks: { chainId: string; hash: `0x${string}` }[] }[]).find((v) => v.name === name)!.trustedBlocks,
  releaseList: JSON.parse(readFileSync(new URL('zk/release-lists/test-only-two-releases.json', fx), 'utf8')) as unknown,
});
/** The list entry of one of these files: what it says of itself, and its core. */
const listedAs = (file: Buffer) => {
  const d = JSON.parse(file.toString());
  const leg = (d.core ?? d).leg;
  return { tx: leg.txHash.slice(2) as string, ref: (core: string) => ({ leg_index: leg.legIndex as number, chain_id: Number(leg.chainId), core_sha256: core, file: { sha256: sha(file), url: '' } }) };
};
const whole = async (name: string, rest: Partial<PaymentEvidenceSource> = {}) => {
  const file = base(name);
  const of1 = listedAs(file);
  const core = (await verifyZkevFile(file, vouchedFor(name))).evidenceHash!.slice(2);
  return of({ evm_legs: [of1.ref(core)] }, [file], { txHash: of1.tx, ...rest });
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
  it('one leg of four is verified as a leg, and the payment is partial, naming the others; the gateway\'s word on their number changes nothing', async () => {
    for (const statedLegCount of [undefined, null, 1, 4]) {
      const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { statedLegCount }), vouched);
      expect([v.overall, v.leg_count, v.legs[0]!.state, v.notes[0]]).toEqual(['partial', 4, 'verified', others]);
      expect(v.notes.some((n) => /^The gateway says that the payment has 1 leg; its transaction has 4/.test(n))).toBe(statedLegCount === 1);
    }
  });

  it('a payment of one leg is verified by that leg, unless the gateway says that there are more', async () => {
    const o = vouchedFor('executed-27a6f15d');
    expect(await verifyPaymentEvidence(await whole('executed-27a6f15d', { statedLegCount: 1 }), o)).toMatchObject({ overall: 'verified', leg_count: 1, notes: [] });
    const more = await verifyPaymentEvidence(await whole('executed-27a6f15d', { statedLegCount: 2 }), o);
    expect([more.overall, more.leg_count, more.legs[0]!.state]).toEqual(['partial', 1, 'verified']);
  });

  it('a leg whose approval is not shown is not verified, though its outcome holds', async () => {
    const v = await verifyPaymentEvidence(await whole('not-executed-epoch-moved-80b43429'), vouchedFor('not-executed-epoch-moved-80b43429'));
    expect([v.overall, v.leg_count]).toEqual(['partial', 1]);
    expect(v.legs[0]).toMatchObject({ state: 'not_established', outcome: null, target_tx: null, finality_level: null, intent_proven: false, reason: expect.stringMatching(/signers approved/) });
  });

  it('a file that lacks its state proof is not established, and never said to be about something else', async () => {
    const name = 'not-executed-epoch-moved-80b43429';
    const file = Buffer.from(JSON.stringify(JSON.parse(base(name).toString()).core));      // the state proof is in the additions, which are gone
    const { tx, ref } = listedAs(file);
    for (const txHash of [tx, null]) {
      const v = await verifyPaymentEvidence(of({ evm_legs: [ref(sha(file))] }, [file], { txHash }), vouchedFor(name));
      expect(v.legs[0], v.legs[0]!.reason ?? '').toMatchObject({ state: 'not_established', outcome: null });
      expect([v.overall, v.tx_hash]).toEqual(['partial', tx]);
    }
    const other = await verifyPaymentEvidence(of({ evm_legs: [ref(sha(file))] }, [file]), vouchedFor(name));
    expect([other.overall, other.legs[0]!.reason]).toEqual(['failed', `the evidence is about transaction ${tx}, not about ${TX}`]);
  });

  it('takes the transaction asked about in any of its forms, and refuses what is none', async () => {
    for (const txHash of [TX.toUpperCase(), `0x${TX}`, `acc://${TX}@harbor.acme/kernel`]) {
      const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { txHash }), vouched);
      expect([v.legs[0]!.state, v.tx_hash], txHash).toEqual(['verified', TX]);
    }
    for (const txHash of ['', TX.slice(1), ID]) await expect(verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { txHash }), vouched), txHash).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('refuses a list that is none by name, and reads one without Midnight legs', async () => {
    for (const evidence of [null, {}, { legs: null }, { legs: [{}] }, { legs: [], evm_legs: {} }, { evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: sha(core) }] }, { evm_legs: [null] }]) {
      await expect(verifyPaymentEvidence({ ...of({}), evidence: evidence as never }), JSON.stringify(evidence)).rejects.toMatchObject({ code: 'EVIDENCE_LIST_UNREADABLE' });
    }
    expect((await verifyPaymentEvidence({ ...of({}), evidence: { intent_id: 'i', evm_legs: [evm()] } as never }, vouched)).legs[0]!.state).toBe('verified');
  });

  it('verifies the leg when its block is vouched for, and says what happened', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }), vouched);
    expect(v).toMatchObject({ overall: 'partial', tx_hash: TX, notes: [others] });
    expect(v.legs[0]).toMatchObject({ state: 'verified', outcome: 'executed', intent_proven: true, basis: 'proof', target_tx: '0xac7f9e1e2a3538dddddb99ded50b620661bbce63e7f248840d2dbcdb3495b9cb' });
  });

  it('says the finality level that it found itself, and never the one that the gateway states', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 3 })] }), vouched);
    expect([v.overall, v.legs[0]!.finality_level, v.notes]).toEqual(['partial', 1, [others, 'The gateway says finality level 3 for leg 0; its file proves level 1 here. Only what was proven here counts.']]);
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 1 })] }), vouched)).notes).toEqual([others]);
    const other = await verifyPaymentEvidence(of({ evm_legs: [evm({ finality_level: 3 })] }, [core], { txHash: 'ab'.repeat(32) }), vouched);
    expect([other.overall, other.legs[0]!.finality_level]).toEqual(['failed', null]);
  });

  it('level 3 for a file that proves its blocks final, on nobody\'s word: the leg of the same payment on Adiri', async () => {
    const file = gunzipSync(readFileSync(new URL('finality/container/adiri-level3-7c69d584.json.gz', fx)));
    const at = evm({ leg_index: 3, chain_id: 2017, core_sha256: 'a3d2b4bd791029d671927e5c5eb79f907b8b9dc0a29657162d16e1883e83101f', file: { sha256: sha(file), url: '' }, finality_level: 3 });
    const v = await verifyPaymentEvidence(of({ evm_legs: [at] }, [file]));
    expect([v.overall, v.notes]).toEqual(['partial', ['Legs 0, 1 and 2 of the 4 legs have no evidence here: there is none yet, or this gateway does not list it.']]);
    expect(v.legs[0]).toMatchObject({ state: 'verified', outcome: 'executed', finality_level: 3, target_tx: '0x7a668b34ea014285b01fe9aa1dcbbff004179f959eb9f143d991ddff95f82ee3' });
  });

  it('establishes nothing without a source for the block, and shows no outcome then', async () => {
    const v = await verifyPaymentEvidence(of({ evm_legs: [evm()] }));
    expect(v.overall).toBe('partial');
    expect(v.legs[0]).toMatchObject({ state: 'not_established', outcome: null, target_tx: null, finality_level: null });
  });

  it('takes the block from your node only when the node has it, final, with the same hash', async () => {
    const src = of({ evm_legs: [evm()] });
    expect((await verifyPaymentEvidence(src, at(node(84532, BLOCK.number, { [BLOCK.number]: BLOCK.hash, [PROVEN.number]: PROVEN.hash })))).legs[0]!.state).toBe('verified');
    const early = await verifyPaymentEvidence(src, at(node(84532, BLOCK.number - 1, { [BLOCK.number]: BLOCK.hash, [PROVEN.number]: PROVEN.hash })));
    expect([early.overall, early.legs[0]!.reason]).toEqual(['partial', expect.stringMatching(/as final yet/)]);
    const other = await verifyPaymentEvidence(src, at(node(84532, BLOCK.number, { [BLOCK.number]: `0x${'11'.repeat(32)}`, [PROVEN.number]: PROVEN.hash })));
    expect([other.overall, other.legs[0]!.outcome, other.legs[0]!.reason]).toEqual(['failed', null, expect.stringMatching(/another block/)]);
    await expect(verifyPaymentEvidence(src, at(node(84532, BLOCK.number, {})))).rejects.toMatchObject({ code: 'EVM_RPC_NO_BLOCK' });
    const wrong = await verifyPaymentEvidence(src, at(node(1, BLOCK.number, {})));
    expect([wrong.overall, wrong.notes]).toEqual(['partial', ['Your node of chain 1 was not asked: no leg with evidence is there.', others]]);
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

  it('is partial while a file is away or a leg is named twice, and says what was checked when nobody asked for a transaction', async () => {
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm({ file: null })] }))).overall).toBe('partial');
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm(), evm()] }, [core]), vouched)).overall).toBe('partial');
    expect((await verifyPaymentEvidence(of({}))).overall).toBe('no_evidence');
    const link = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { txHash: null }), vouched);
    expect([link.overall, link.legs[0]!.state, link.tx_hash]).toEqual(['partial', 'verified', TX]);
    expect(link.notes.join()).toMatch(new RegExp(`What was checked is Accumulate transaction ${TX}.*yours to compare`));
    const lied = await verifyPaymentEvidence(of({ evm_legs: [evm()] }, [core], { txHash: null, statedTxHash: 'ab'.repeat(32) }), vouched);
    expect([lied.overall, lied.legs[0]!.outcome, lied.tx_hash]).toEqual(['failed', null, TX]);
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
    expect([v.legs[0]!.approvers, v.legs[0]!.summary.length, v.notes.length]).toEqual([null, 1, 0]);
    // an account that was named and not asked is told of at the leg and for the payment
    const named = await verifyPaymentEvidence(src(), { midnightRelease: set.release, resultsAccount: 'acc://certen-protocol.acme/execution-results' });
    expect([named.overall, named.legs[0]!.standing]).toEqual(['verified', null]);
    expect(named.legs[0]!.summary[1]).toMatch(/^The results account that you named was not asked about this leg/);
    expect(named.notes[0]).toMatch(/^The results account that you named was not read at all: this payment has no evidence on an EVM chain/);
  });
  it('counts for the leg it proves, once: listed as another leg or listed twice it fails', async () => {
    const o = { midnightRelease: set.release };
    expect((await verifyPaymentEvidence(src(), o)).leg_count).toBe(1);
    const moved = await verifyPaymentEvidence(src({ leg_index: 1 }), o);
    expect([moved.overall, moved.legs[0]]).toMatchObject(['failed', { state: 'failed', outcome: null, reason: expect.stringMatching(/about leg 0, not about this leg/) }]);
    for (const second of [legOf(), legOf({ leg_index: 1 })]) {
      const v = await verifyPaymentEvidence(of({ legs: [legOf(), second] }, files, { txHash: tx, statedLegCount: 2 }), o);
      expect([v.overall, v.legs.filter((l) => l.state === 'verified').length]).toEqual(['failed', 1]);
    }
    expect((await verifyPaymentEvidence(of({ legs: [legOf(), legOf()] }, files, { txHash: tx }), o)).legs[1]!.reason).toMatch(/counts once/);
  }, 300_000);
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
  const list = { intent_id: ID, legs: [], evm_legs: [evm()] };
  const clientOf = (url: string) => new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 } as never);

  it('never follows a file of a link to another place, and stops at a file larger than any evidence', async () => {
    const elsewhere = await stub(() => [200, core]);
    const s = http.createServer((q, r) => (q.url!.endsWith(sha(core)) ? void r.writeHead(302, { location: `${elsewhere.url}/x` }).end() : void r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ proof_id: null, shared: true, evidence: list }))));
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    open.push(s);
    const src = (await fetchSharedEvidence(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/proof/shared/cps_t`))!;
    await expect(verifyPaymentEvidence(src, vouched)).rejects.toMatchObject({ name: 'CertenError' });
    expect(elsewhere.asked).toEqual([]);

    const huge = http.createServer((q, r) => (q.url!.endsWith(sha(core)) ? void r.writeHead(200).end(Buffer.alloc(65 * 1024 * 1024)) : void r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ proof_id: null, shared: true, evidence: list }))));
    await new Promise<void>((ok) => huge.listen(0, '127.0.0.1', ok));
    open.push(huge);
    const big = (await fetchSharedEvidence(`http://127.0.0.1:${(huge.address() as AddressInfo).port}/v1/proof/shared/cps_t`))!;
    await expect(verifyPaymentEvidence(big, vouched)).rejects.toMatchObject({ code: 'EVIDENCE_FILE_TOO_LARGE' });
    await expect(clientOf(`http://127.0.0.1:${(huge.address() as AddressInfo).port}`).transaction.evidenceFile(ID, sha(core))).rejects.toMatchObject({ code: 'EVIDENCE_FILE_TOO_LARGE' });
  });

  it('refuses the evidence of another payment that the gateway maps the asked hash to; for an id it says what was checked', async () => {
    const asked = 'ab'.repeat(32);
    const intent = { intent_id: ID, execution_mode: 'kernel', accum_tx_hash: TX, legs: [{}] };
    const g = await stub((p) => (p.endsWith(sha(core)) ? [200, core] : p.endsWith('/evidence') ? [200, list] : [200, intent]));
    const client = clientOf(g.url);
    const v = await verifyPaymentEvidence(await loadPaymentEvidence(client, (await kernelPaymentOf(client, asked))!, asked), vouched);
    expect([v.overall, v.tx_hash, v.legs[0]!.outcome, v.legs[0]!.reason]).toEqual(['failed', asked, null, `the evidence is about transaction ${TX}, not about ${asked}`]);
    const byId = await verifyPaymentEvidence(await loadPaymentEvidence(client, ID, ID), vouched);
    expect([byId.legs[0]!.state, byId.notes.join()]).toEqual(['verified', expect.stringContaining(`What was checked is Accumulate transaction ${TX}`)]);
    // What the gateway itself states of its own payment is held against the evidence too.
    intent.accum_tx_hash = asked;
    expect((await verifyPaymentEvidence(await loadPaymentEvidence(client, ID), vouched)).overall).toBe('failed');
  });

  describe('a link to share', () => {
    const PROOF = '11111111-2222-4333-8444-555555555555';
    /** A gateway for a key with these scopes, with one proof and one kernel payment. */
    const scoped = async (...scopes: string[]) => {
      const g = http.createServer((q, r) => {
        const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        const no = (need: string) => send(403, { error: `Insufficient scope. Required: ${need}`, code: 'FORBIDDEN' });
        const reads = scopes.includes('transaction:read') || scopes.includes('transaction:write');
        if (q.url === `/v1/proof/${PROOF}/share`) return send(201, { id: 's0', proof_id: PROOF, url: 'https://g.example/p' });
        if (q.url!.startsWith('/v1/proof/')) return send(404, { error: 'Proof not found', code: 'NOT_FOUND' });
        if (q.url === `/v1/transaction/${ID}/evidence/share`) return reads && scopes.includes('proof:read') ? send(201, { share: { id: 's1', intent_id: ID }, url: 'https://g.example/e' }) : no('proof:read and transaction:read or transaction:write');
        if (!reads) return no('transaction:read or transaction:write');
        return q.url === `/v1/transaction/${ID}` ? send(200, { intent_id: ID, execution_mode: 'kernel' }) : send(404, { error: 'x', code: 'NOT_FOUND' });
      });
      await new Promise<void>((ok) => g.listen(0, '127.0.0.1', ok));
      open.push(g);
      return clientOf(`http://127.0.0.1:${(g.address() as AddressInfo).port}`);
    };
    it('to a proof needs proof:read alone; to evidence, transaction:read or transaction:write as well, and that is said by name', async () => {
      const only = await scoped('proof:read');
      expect(await shareEvidenceOrProof(only, PROOF)).toMatchObject({ url: 'https://g.example/p' });
      await expect(shareEvidenceOrProof(only, ID)).rejects.toMatchObject({ status: 403, code: 'EVIDENCE_SHARE_SCOPE_MISSING', message: expect.stringMatching(/proof:read and transaction:read \(or transaction:write\)/) });
      await expect(only.transaction.shareEvidence(ID)).rejects.toMatchObject({ status: 403, code: 'EVIDENCE_SHARE_SCOPE_MISSING', message: expect.stringMatching(/proof:read, and transaction:read or transaction:write.*Insufficient scope/) });
      for (const more of ['transaction:read', 'transaction:write']) expect(await shareEvidenceOrProof(await scoped('proof:read', more), ID)).toMatchObject({ id: 's1', url: 'https://g.example/e' });
      await expect(shareEvidenceOrProof(await scoped('proof:read', 'transaction:read'), '99999999-2222-4333-8444-555555555555')).rejects.toMatchObject({ status: 404 });
    });
  });

  it('reads a share link without a key, and each file from the host of the link, whatever address the list gives', async () => {
    const g = await stub((p) => (p === '/v1/proof/shared/cps_t' ? [200, { proof_id: null, shared: true, expires_at: '', view_count: 1, evidence: list }] : p === `/v1/proof/shared/cps_t/${sha(core)}` ? [200, core] : [404, {}]));
    const src = (await fetchSharedEvidence(`${g.url}/v1/proof/shared/cps_t`))!;
    const v = await verifyPaymentEvidence(src, vouched);
    expect(v.legs[0]!.state).toBe('verified');
    // a link carries nothing of corrections, so its user is told where they stand; a payment read with a key is not told so
    const link = /^A share link does not say whether an outcome was corrected later/;
    expect(v.notes.filter((n) => link.test(n))).toHaveLength(1);
    expect((await verifyPaymentEvidence(of({ evm_legs: [evm()] }), vouched)).notes.filter((n) => link.test(n))).toEqual([]);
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
    expect((await verifyPaymentEvidence(await loadPaymentEvidence(client, ID), vouched)).legs[0]!.state).toBe('verified');
    // Whoever has read the intent hands it on, and it is not read again.
    g.asked.length = 0;
    const known = (await intentOf(client, TX))!;
    await loadPaymentEvidence(client, ID, TX, known);
    expect(g.asked.map((a) => a[0])).toEqual([`/v1/kernel-intents/${TX}`, `/v1/transaction/${ID}/evidence`]);
    there = false;
    expect(await verifyPaymentEvidence(await loadPaymentEvidence(client, ID))).toMatchObject({ overall: 'no_evidence', leg_count: null, tx_hash: null, notes: [expect.stringMatching(/the gateway says it has 1/), expect.stringMatching(new RegExp(`The gateway says that this is Accumulate transaction ${TX}`))] });
  });
});

describe('storage slots of a payment', () => {
  const file = gunzipSync(readFileSync(new URL('worker/executed-cfdc0555-slots.json.gz', fx)));
  const { address: account, slots: [never, mark] } = JSON.parse(file.toString()).additions[0].accounts[1] as { address: string; slots: [string, string] };
  const trustedBlocks = ['0xbd0799211bb1a888abae2c7249d77f107be54eb4b532da532da5feaf7005e256', '0x4e1fab2b496b9c437b67c904f58e070a26c8507abb216cd34f16489d610bc91c'].map((hash) => ({ chainId: '84532', hash: hash as `0x${string}` }));
  const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
  const { tx, ref } = listedAs(file);
  const src = async (o: Partial<PaymentEvidenceSource> = {}) => of({ evm_legs: [ref((await verifyZkevFile(file, { trustedBlocks })).evidenceHash!.slice(2))] }, [file], { txHash: tx, ...o });
  const good = { account, slot: mark, value: word(1) };

  it('each is answered on the leg of its chain, and changes no verdict; without the question nothing is there', async () => {
    const v = await verifyPaymentEvidence(await src(), { trustedBlocks, expectedState: [good, { ...good, value: word(2), chainId: 84532 }, { ...good, slot: word(9) }, { ...good, chainId: 421614 }] });
    expect(v.legs[0]).toMatchObject({ state: 'verified', expected_state: [{ ...good, result: 'met' }, { result: 'not_met', found: word(1) }, { result: 'not_shown', why: 'not_given' }] });
    expect(v.legs[0]!.expected_state).toHaveLength(3);
    expect(v.notes.filter((n) => /storage slot/.test(n))).toEqual([`Not shown: what storage slot ${mark} of ${account} holds: no leg on chain 421614 has evidence here.`]);
    const plain = await verifyPaymentEvidence(await src(), { trustedBlocks });
    expect([plain.overall, plain.legs[0]!.expected_state]).toEqual([v.overall, undefined]);
    expect(never).not.toBe(mark);
  });

  it('a leg that is not verified says no value, in no field and in no line', async () => {
    const list = (await src()).evidence.evm_legs!;
    const cases: [string, PaymentEvidenceSource, object][] = [
      ['blocks not vouched for', await src(), {}],
      ['another payment', await src({ txHash: 'ab'.repeat(32) }), { trustedBlocks }],
      ['another core', of({ evm_legs: [{ ...list[0]!, core_sha256: 'cd'.repeat(32) }] }, [file], { txHash: tx }), { trustedBlocks }],
      ['no file now', of({ evm_legs: [{ ...list[0]!, file: null }] }, [], { txHash: tx }), { trustedBlocks }],
    ];
    for (const [what, s, o] of cases) {
      const l = (await verifyPaymentEvidence(s, { ...o, expectedState: [good] })).legs[0]!;
      expect(l.state, what).not.toBe('verified');
      expect(l.expected_state, what).toEqual([{ ...good, result: 'not_shown', why: 'not_verified' }]);
      expect(l.summary.filter((x) => /you expect/.test(x)), what).toEqual([]);
      expect(l.summary.filter((x) => /^Not shown: what storage slot/.test(x)), what).toHaveLength(1);
    }
  });

  it('what is in no form is refused, also where there is no evidence yet', async () => {
    for (const bad of [{ ...good, slot: '0x1' }, { ...good, account: 'x' }, { ...good, value: 1 }, { ...good, chainId: 'base' }, null]) {
      await expect(verifyPaymentEvidence(of({}), { expectedState: [bad] as never }), JSON.stringify(bad)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    await expect(verifyPaymentEvidence(of({}), { expectedState: good as never })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect((await verifyPaymentEvidence(of({}), { expectedState: [good] })).notes.some((n) => /no leg on an EVM chain has evidence here/.test(n))).toBe(true);
  });
});
