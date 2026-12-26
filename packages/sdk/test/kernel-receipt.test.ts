import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleReceipt, CertenClient, type Receipt, type ReceiptRequest } from '../src/index.js';
import { zkevEntry } from '@certen.io/proof-verify';
import { decodeKernelCalls } from '../src/kernel/wire.js';
import { buildReceipt, verifyZkevFile } from '../src/verify.js';

/** The receipt of a payment from a kernel account: its evidence is checked here, leg by leg. Real evidence: 7c69d584, leg 0 of 4 on Base Sepolia, and cfdc0555, of one leg. */
const fx = new URL('../../verify/test/fixtures/zk/', import.meta.url);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const read = (name: string) => readFileSync(new URL(`bases/${name}.json`, fx));
const vectors = JSON.parse(readFileSync(new URL('core-vectors.json', fx), 'utf8')) as { name: string; trustedBlocks: { chainId: string; hash: `0x${string}` }[] }[];
const releaseList = JSON.parse(readFileSync(new URL('release-lists/test-only-two-releases.json', fx), 'utf8')) as unknown;
const known = (name: string) => ({ trustedBlocks: vectors.find((v) => v.name === name)!.trustedBlocks, releaseList });
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';

const about = async (name: string) => {
  const file = read(name);
  const doc = JSON.parse(file.toString());
  const at = (doc.core ?? doc).leg;
  const v = await verifyZkevFile(file, known(name));
  return { file, tx: String(at.txHash).slice(2), leg: at.legIndex as number, chain: Number(at.chainId), kernel: String(at.kernel), core: v.evidenceHash!.slice(2), ran: v.outcome! };
};
/** The first call of the file's own leg, read from the words of its transaction. */
const firstCall = (doc: { core?: unknown }): { target: string; value: bigint } => {
  const core = (doc.core ?? doc) as { intent: { transaction: string }; leg: { legIndex: number } };
  const payload = decodeKernelCalls(zkevEntry(core).items[1 + core.leg.legIndex]!);
  return { target: payload[0]!.target, value: payload[0]!.value };
};
type About = Awaited<ReturnType<typeof about>>;

const open: http.Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });
/** A gateway with this payment. `evidence`: what it answers for the list. */
async function gateway(tx: object, evidence: [number, unknown], files: Buffer[] = []) {
  const asked: string[] = [];
  const s = http.createServer((q, r) => {
    const path = q.url!.split('?')[0]!;
    asked.push(path);
    const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const file = files.find((f) => path.endsWith(sha(f)));
    if (file) return send(200, file);
    if (path === `/v1/transaction/${ID}`) return send(200, { intent_id: ID, identity_id: 'i1', execution_mode: 'kernel', created_at: '2026-12-01T00:00:00Z', proof_id: null, ...tx });
    if (path === `/v1/transaction/${ID}/evidence`) return send(...evidence);
    return send(404, { error: 'x', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  open.push(s);
  return { client: new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, maxRetries: 0 }), asked };
}
const listed = (a: About, over: object = {}) => ({ leg_index: a.leg, chain_id: a.chain, core_sha256: a.core, file: { sha256: sha(a.file), url: '' }, ...over });
const stated = (a: About, over: object = {}) => ({ leg_index: a.leg, chain_id: a.chain, outcome: a.ran.status, execute_tx: a.ran.transaction, block_number: Number(a.ran.block.number), write_back_tx: null, ...over });
const NOT_YET: [number, unknown] = [404, { error: 'x', code: 'KERNEL_EVIDENCE_NOT_FOUND' }];
const call: ReceiptRequest = { kind: 'contract_call', chain: 'base-sepolia', chain_id: 84532, identity_id: 'i1', adi_url: null, from: null, to: null, amount: null, asset: null, contract_call: null };

describe('the receipt of a kernel payment', () => {
  it('is verified by its evidence, with the verdict, the transaction and the finality level of the leg', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a, { write_back_tx: 'cd'.repeat(32) })] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { request: call, registry: null, evidence: known('executed-cfdc0555'), signedTransaction: a.tx });
    expect([r.proof.tied_by, r.ids.accumulate_tx_source]).toEqual(['signed', 'signed']);
    expect([r.receipt_version, r.verdict, r.gaps, r.proof.verdict, r.proof.checked_here]).toEqual([1, 'verified', [], 'verified', true]);
    expect(r.proof.legs).toEqual([expect.objectContaining({ leg_index: a.leg, chain_id: a.chain, chain: 'base-sepolia', verdict: 'verified', outcome: 'executed', target_tx: a.ran.transaction, finality_level: 1, basis: 'proof', reason: null })]);
    expect(r.ids).toMatchObject({ destination_tx: a.ran.transaction, destination_tx_source: 'proof', proof_id: null, write_back_tx: 'cd'.repeat(32) });
    // It has no proof bundle, and none is looked for.
    expect(g.asked.filter((p) => p.startsWith('/v1/proof'))).toEqual([]);
  });
  it('is partial while a block is on nobody\'s word, and names the node that would settle it', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a)] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: { releaseList } });
    expect([r.verdict, r.proof.verdict, r.proof.node_checked, r.gaps.map((x) => x.code)]).toEqual(['partial', 'partial', false, ['NODE_NOT_CONSULTED']]);
    expect(r.proof.legs![0]).toMatchObject({ verdict: 'not_established', outcome: null, target_tx: null, finality_level: null, stated_tx: a.ran.transaction });
    expect(r.ids.destination_tx).toBeNull();
    const down = await buildReceipt(g.client, ID, { registry: null, evidence: { releaseList }, rpc: 'http://127.0.0.1:1' });
    expect([down.proof.verdict, down.gaps[0]!.code, down.gaps[0]!.text]).toEqual(['partial', 'NODE_NOT_CONSULTED', expect.stringMatching(/node you gave could not be used/)]);
  });
  it.each([
    ['completed, and no list yet', { status: 'completed' }, NOT_YET],
    ['completed, and an empty list', { status: 'completed' }, [200, { intent_id: ID, legs: [], evm_legs: [] }]],
    ['executed', { status: 'executed' }, NOT_YET],
    ['listed, and its file not to be had now', { status: 'completed' }, 'null'],
  ] as const)('%s: pending, and never "no evidence"', async (_n, tx, evidence) => {
    const a = await about('executed-cfdc0555');
    const list = evidence === 'null' ? [200, { intent_id: ID, legs: [], evm_legs: [listed(a, { file: null })] }] : evidence;
    const g = await gateway({ ...tx, accum_tx_hash: a.tx, legs: [stated(a)] }, list as [number, unknown]);
    const r = await buildReceipt(g.client, ID, { registry: null });
    expect([r.verdict, r.proof.verdict, r.proof.legs![0]!.verdict]).toEqual(['pending', 'pending', 'pending']);
    expect(r.gaps.map((x) => x.code)).toContain('PROOF_PENDING');
    expect(JSON.stringify(r)).not.toMatch(/no.evidence/i);
  });
  it('that no evidence will come is said only when the gateway has closed the payment without it', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'executed', completed_at: '2026-12-01T01:00:00Z', accum_tx_hash: a.tx, legs: [stated(a)] }, NOT_YET);
    const r = await buildReceipt(g.client, ID, { registry: null });
    expect([r.verdict, r.proof.verdict, r.gaps[0]!.code]).toEqual(['partial', 'no_evidence', 'PROOF_NO_EVIDENCE']);
  });
  it('one leg verified and three still to come: pending, each leg on its own', async () => {
    const a = await about('executed-7c69d584');
    const legs = [0, 1, 2, 3].map((leg_index) => (leg_index === a.leg ? stated(a) : { leg_index, chain_id: 11155111, outcome: 'executed', execute_tx: `0x${'33'.repeat(32)}` }));
    const g = await gateway({ status: 'executed', accum_tx_hash: a.tx, legs }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('executed-7c69d584') });
    expect([r.verdict, r.proof.verdict, r.proof.legs!.map((l) => l.verdict)]).toEqual(['pending', 'pending', ['verified', 'pending', 'pending', 'pending']]);
    expect(r.ids.destination_tx).toBeNull();
  });
  it('evidence that holds, and the record on Accumulate still to be written: pending, with the evidence shown', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'executed', accum_tx_hash: a.tx, legs: [stated(a)] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('executed-cfdc0555'), signedTransaction: a.tx });
    expect([r.verdict, r.proof.verdict, r.gaps.map((x) => x.code)]).toEqual(['pending', 'verified', ['INTENT_NOT_TERMINAL']]);
  });
  it('fails for the evidence of another payment', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: 'ab'.repeat(32), legs: [stated(a)] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('executed-cfdc0555') });
    expect([r.verdict, r.proof.verdict, r.gaps[0]!.code, r.ids.destination_tx]).toEqual(['failed', 'failed', 'PROOF_LAYER_FAILED', null]);
  });
  it('proof that the payment did NOT run is no verified receipt', async () => {
    const a = await about('not-executed-window-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a, { outcome: 'executed' })] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('not-executed-window-cfdc0555'), signedTransaction: a.tx });
    expect(r.proof.legs![0]).toMatchObject({ verdict: 'verified', outcome: 'not_executed', target_tx: null });
    expect([r.verdict, r.gaps.map((x) => x.code), r.ids.destination_tx]).toEqual(['failed', ['LEG_NOT_EXECUTED'], null]);
  });
  it('a list that cannot be read is not fetched, which is neither pending nor none', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a)] }, [503, { error: 'busy', code: 'KERNEL_EVIDENCE_BUSY' }]);
    const r = await buildReceipt(g.client, ID, { registry: null });
    expect([r.verdict, r.proof.verdict, r.gaps[0]!.code]).toEqual(['partial', 'unavailable', 'PROOF_NOT_FETCHED']);
  });
  it('a transfer whose recipient nobody looked at stays partial', async () => {
    const a = await about('executed-cfdc0555');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a)] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('executed-cfdc0555'), request: { ...call, kind: 'transfer', to: `0x${'22'.repeat(20)}`, amount: '0.000000000000000001', asset: 'ETH' }, signedTransaction: a.tx, sender: { address: '0x1', before: '1', after: '0' } });
    expect([r.verdict, r.gaps.map((x) => x.code), r.effect.detail.includes('abstract')]).toEqual(['partial', ['EFFECT_UNCHECKED'], false]);
  });
});

/**
 * The gateway names the transaction of an intent. cfdc0555 pays 1 wei from the kernel 0xe20a4b... of acc://zklc-kt-79009d.acme/kernel to 0x2222.... It stands here for a payment that
 * somebody made: the evidence is right, and whose order it is has to come from the caller.
 */
describe('whose payment a receipt is about', () => {
  const OPTS = { registry: null, evidence: known('executed-cfdc0555') } as const;
  const ACC = 'acc://zklc-kt-79009d.acme';
  const paid = { ...call, contract_call: null, kind: 'transfer' as const, to: `0x${'22'.repeat(20)}`, amount: '0.000000000000000001', asset: 'ETH' };
  const world = async (tx: object = {}, name = 'executed-cfdc0555') => {
    const a = await about(name);
    return { a, ...(await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a)], ...tx }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file])) };
  };
  const codes = (r: Receipt) => r.gaps.map((x) => x.code);

  it('without the hash that was signed and without the order, it is a named gap and never VERIFIED', async () => {
    const { client, a } = await world();
    for (const request of [undefined, call, { ...paid, to: null }]) {
      const r = await buildReceipt(client, ID, { ...OPTS, request });
      expect([r.verdict, r.proof.verdict, r.proof.tied_by, codes(r).includes('PAYMENT_NOT_TIED'), r.ids.accumulate_tx_source]).toEqual(['partial', 'partial', null, true, 'gateway']);
      expect(r.gaps.find((x) => x.code === 'PAYMENT_NOT_TIED')!.text).toMatch(/The gateway named this transaction.*nothing here ties it to your order/);
      expect(r.stages.find((x) => x.id === 'proof_verified')!.state).toBe('unknown');
      // What was seen is still told.
      expect(r.proof.legs![0]).toMatchObject({ verdict: 'verified', target_tx: a.ran.transaction });
      expect(r.headline).not.toMatch(/^VERIFIED/);
    }
  });
  it('a second look does not turn the hash that the gateway named into yours', async () => {
    const { client } = await world();
    const first = await buildReceipt(client, ID, { ...OPTS });
    const again = await buildReceipt(client, ID, { ...OPTS, previous: first });
    expect([again.verdict, codes(again)]).toEqual(['partial', ['PAYMENT_NOT_TIED']]);
    const mine = await buildReceipt(client, ID, { ...OPTS, signedTransaction: `0x${first.ids.accumulate_tx_hash!.toUpperCase()}` });
    const later = await buildReceipt(client, ID, { ...OPTS, previous: mine });
    expect([mine.verdict, later.verdict, later.ids.accumulate_tx_source]).toEqual(['verified', 'verified', 'signed']);
  });
  it('fails when the gateway names another transaction than the one that was signed, with evidence and without', async () => {
    const other = 'ab'.repeat(32);
    const { client, a } = await world();
    const r = await buildReceipt(client, ID, { ...OPTS, request: call, signedTransaction: other });
    expect([r.verdict, r.proof.verdict, r.ids.accumulate_tx_hash, r.ids.accumulate_tx_source, r.ids.destination_tx]).toEqual(['failed', 'failed', other, 'signed', null]);
    expect(JSON.stringify(r.gaps)).toContain(a.tx);
    for (const tx of [{ status: 'executed' }, { status: 'completed' }, { status: 'executed', completed_at: '2026-12-01T01:00:00Z' }]) {
      const g = await gateway({ ...tx, accum_tx_hash: a.tx, legs: [stated(a)] }, NOT_YET);
      const none = await buildReceipt(g.client, ID, { registry: null, signedTransaction: other });
      expect([none.verdict, none.ids.accumulate_tx_hash, none.headline.includes(a.tx) && none.headline.includes(other)]).toEqual(['failed', other, true]);
    }
    // Before it ran, the difference is told and the hash that was signed is kept.
    const early = assembleReceipt({ intentId: ID, transaction: { intent_id: ID, identity_id: 'i1', execution_mode: 'kernel', status: 'submitted', accum_tx_hash: a.tx, created_at: 'x' } as never, signedTransaction: other });
    expect([early.verdict, codes(early), early.ids.accumulate_tx_hash]).toEqual(['pending', ['INTENT_NOT_TERMINAL', 'PAYMENT_NOT_TIED'], other]);
  });
  it('evidence of the transaction that was signed holds, whatever else the gateway names', async () => {
    const { client, a } = await world({ accum_tx_hash: 'ab'.repeat(32) });
    const r = await buildReceipt(client, ID, { ...OPTS, signedTransaction: a.tx });
    expect([r.verdict, r.ids.accumulate_tx_hash, r.ids.destination_tx]).toEqual(['verified', a.tx, a.ran.transaction]);
  });
  it('fails when the gateway names another transaction than in the receipt that was saved', async () => {
    const { client, a } = await world();
    const saved = { ...(await buildReceipt(client, ID, { ...OPTS })) };
    const other = { ...saved, ids: { ...saved.ids, accumulate_tx: 'cd'.repeat(32), accumulate_tx_hash: 'cd'.repeat(32) } };
    expect((await buildReceipt(client, ID, { ...OPTS, previous: other })).verdict).toBe('failed');
    // One saved while nothing was signed yet was only prepared: the gateway may have prepared it again.
    const prepared = { ...other, status: { ...other.status, gateway_status: 'signing_required' } };
    const r = await buildReceipt(client, ID, { ...OPTS, previous: prepared });
    expect([r.verdict, r.ids.accumulate_tx_hash]).toEqual(['partial', a.tx]);
  });
  it('is tied by the order when the account, the chain, the recipient, the asset and the amount are the same', async () => {
    const { client, a } = await world();
    for (const who of [{ from: a.kernel }, { from: a.kernel.toUpperCase().replace('0X', '0x') }, { adi_url: ACC }]) {
      const r = await buildReceipt(client, ID, { ...OPTS, request: { ...paid, ...who } });
      expect([r.proof.verdict, r.proof.tied_by, codes(r)]).toEqual(['verified', 'request', ['EFFECT_UNCHECKED']]);
    }
  });
  it.each([
    ['the account', { from: `0x${'99'.repeat(20)}` }, /the account/],
    ['the identity', { adi_url: 'acc://harbor.acme' }, /the account/],
    ['an identity whose name only begins the same', { adi_url: 'acc://zklc-kt-79009d.acm' }, /the account/],
    ['the chain', { chain: 'arbitrum-sepolia', chain_id: 421614 }, /arbitrum-sepolia/],
    ['the recipient', { to: `0x${'23'.repeat(20)}` }, /0x2323/],
    ['the amount', { amount: '0.001' }, /1000000000000000/],
  ])('fails for an order that differs in %s', async (_n, more, words) => {
    const { client, a } = await world();
    for (const signedTransaction of [undefined, a.tx]) {
      const r = await buildReceipt(client, ID, { ...OPTS, signedTransaction, request: { ...paid, adi_url: ACC, ...more } });
      expect([r.verdict, r.proof.verdict, r.proof.legs![0]!.verdict, r.ids.destination_tx]).toEqual(['failed', 'failed', 'failed', null]);
      expect(r.headline).toMatch(words);
    }
  });
  it('a payer, an asset or a call that is not on record is not tied', async () => {
    const { client } = await world();
    for (const request of [paid, { ...paid, adi_url: ACC, asset: 'USDC' }, { ...call, adi_url: ACC, contract_call: { target: paid.to, function_signature: 'x()', value_wei: '1' } }]) {
      const r = await buildReceipt(client, ID, { ...OPTS, request });
      expect([r.verdict, r.proof.tied_by, codes(r).includes('PAYMENT_NOT_TIED')]).toEqual(['partial', null, true]);
    }
    const r = await buildReceipt(client, ID, { ...OPTS, request: { ...call, adi_url: ACC, contract_call: { target: `0x${'23'.repeat(20)}`, function_signature: 'x()', value_wei: '1' } } });
    expect(r.verdict).toBe('failed');
  });
  it('takes a value or an amount that is written in another way for the same', async () => {
    const { client, a } = await world();
    for (const value_wei of ['1', '01', '0001', '0x1', '0x01']) {
      const r = await buildReceipt(client, ID, { ...OPTS, signedTransaction: a.tx, request: { ...call, adi_url: ACC, contract_call: { target: paid.to, function_signature: 'x()', value_wei } } });
      expect([value_wei, r.proof.verdict, r.proof.tied_by]).toEqual([value_wei, 'verified', 'signed']);
    }
    for (const [value_wei, verdict] of [['010', 'failed'], ['0', 'failed'], ['one', 'verified']]) {
      const r = await buildReceipt(client, ID, { ...OPTS, signedTransaction: a.tx, request: { ...call, adi_url: ACC, contract_call: { target: paid.to, function_signature: 'x()', value_wei: value_wei! } } });
      expect([value_wei, r.proof.verdict]).toEqual([value_wei, verdict]);
    }
    for (const amount of ['00.000000000000000001', '.000000000000000001']) {
      const r = await buildReceipt(client, ID, { ...OPTS, signedTransaction: a.tx, request: { ...paid, adi_url: ACC, amount } });
      expect([amount, r.proof.verdict]).toEqual([amount, 'verified']);
    }
  });
  it('an order that is only a part of the payment is not tied by it', async () => {
    const a = await about('executed-7c69d584');
    const g = await gateway({ status: 'completed', accum_tx_hash: a.tx, legs: [stated(a)] }, [200, { intent_id: ID, legs: [], evm_legs: [listed(a)] }], [a.file]);
    const doc = JSON.parse(a.file.toString());
    const { target, value } = firstCall(doc);
    const amount = `${value / 10n ** 18n}.${String(value % 10n ** 18n).padStart(18, '0')}`;
    const r = await buildReceipt(g.client, ID, { registry: null, evidence: known('executed-7c69d584'), request: { ...paid, from: a.kernel, to: target, amount } });
    expect([r.verdict, r.proof.tied_by, r.gaps.find((x) => x.code === 'PAYMENT_NOT_TIED')?.text]).toEqual(['partial', null, expect.stringMatching(/more than/)]);
  });
  it('that a payment did NOT run is not said of yours while nothing ties it to your order', async () => {
    const { client } = await world({}, 'not-executed-window-cfdc0555');
    const r = await buildReceipt(client, ID, { registry: null, evidence: known('not-executed-window-cfdc0555') });
    expect([r.verdict, codes(r)]).toEqual(['partial', ['PAYMENT_NOT_TIED', 'LEG_NOT_EXECUTED']]);
    expect(r.headline).toMatch(/nothing here ties it to your order/);
  });
  it('refuses a hash that is none, and one that the saved receipt contradicts, before it asks anybody', async () => {
    const { client, a, asked } = await world();
    await expect(buildReceipt(client, ID, { ...OPTS, signedTransaction: 'abc' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    const mine = await buildReceipt(client, ID, { ...OPTS, signedTransaction: a.tx });
    asked.length = 0;
    await expect(buildReceipt(client, ID, { ...OPTS, previous: mine, signedTransaction: 'ab'.repeat(32) })).rejects.toMatchObject({ code: 'CONFLICTING_OPTIONS' });
    expect(asked).toEqual([]);
  });
});
