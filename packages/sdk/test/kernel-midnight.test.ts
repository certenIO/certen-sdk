/**
 * Kernel legs on a Midnight network: the bytes are those of the validators' Go code, a leg that Go refuses is refused, and a payment is
 * signed only when the entry holds exactly that payment. No network: the indexer and the node are in-process servers.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CertenClient, KERNEL_MIDNIGHT_ATTESTATION, MIDNIGHT_KERNEL_OPS, bech32mEncode, buildKernelIntent, checkIntentSigning, decodeKernelIntent, decodeKernelMidnightPayload, decodeMidnightKernel,
  encodeKernelIndex, encodeKernelMidnightPayload, isKernelMidnightChain, kernelAccountId, kernelChainsFromIntent, kernelIntentFromJson, kernelIntentToJson, kernelKeccak, kernelMidnightReader,
  kernelReviewRefuses, matchKernelPayment, midnightKernelLeaf, midnightKernelWord, midnightPayloadBody, midnightRecordId, midnightUsedKey, parseKernelIndex, reviewKernelIntent,
  type BuildKernelIntentParams, type KernelMidnightPayload, type KernelMidnightReader, type KernelMidnightRecord,
} from '../src/index.js';
import { honestGovernance } from './helpers/honest-gateway.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/kernel/${name}`, import.meta.url), 'utf8'));
const V = fixture('midnight-payloads.json');
const S = fixture('midnight-states.json');
const NET = BigInt(V.network);
const WORD = midnightKernelWord(V.address);
const recordOf = (r: any): KernelMidnightRecord => ({ keys: r.keys.map((k: any) => ({ x: BigInt(k.x), y: BigInt(k.y) })), powers: r.powers, threshold: r.threshold });
const payloadOf = (g: any): KernelMidnightPayload => (g.kind === 1
  ? { address: V.address, kind: 1, payment: { kind: g.payment.tag === 2 ? 'shielded' : 'unshielded', token: g.payment.color, amount: BigInt(g.payment.amount), recipient: g.payment.recipient, coinKey: g.payment.coinKey, encKey: g.payment.encKey } }
  : { address: V.address, kind: 2, salt: g.control.salt, ops: g.control.ops.map((o: any) => ({ op: o.op === 1 ? 'add' : 'remove', id: o.id })), ...(g.added ? { added: recordOf(g.added) } : {}) });
const bytes = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const taken = (item: Uint8Array, kind: 1 | 2): string => {
  try { decodeKernelMidnightPayload(item, { kind, kernel: WORD, chainId: NET }); return '1'; } catch (e: any) {
    if (e.code !== 'KERNEL_PAYLOAD_INVALID') throw e;
    return '0';
  }
};

describe('the payload of a Midnight kernel, against the validators\' Go code', () => {
  for (const g of V.good) {
    it(`${g.name}: the same bytes, body, index and leaf`, () => {
      const p = payloadOf(g);
      expect(Buffer.from(encodeKernelMidnightPayload(p, NET)).toString('hex')).toBe(g.item.slice(2));
      expect(decodeKernelMidnightPayload(g.item, { kind: g.kind, kernel: WORD, chainId: NET })).toEqual(p);
      expect(midnightPayloadBody(p)).toBe(g.body);
      const leg = { chainId: NET, kernel: WORD, kind: g.kind, payloadHash: kernelKeccak(bytes(g.item)), epoch: g.epoch, notBefore: BigInt(V.notBefore), notAfter: BigInt(V.notAfter), afterTx: g.afterTx };
      expect(Buffer.from(encodeKernelIndex([leg])).toString('hex')).toBe(g.index.slice(2));
      expect(midnightKernelLeaf(leg, p, kernelAccountId(V.account), g.txHash)).toBe(g.leaf);
      expect(midnightUsedKey(g.kind, g.txHash)).toBe(g.usedKey);
    });
    it(`${g.name}: takes and refuses the same changed payloads`, () => {
      const item = bytes(g.item);
      let got = '';
      for (let w = 0; w < item.length / 32; w++) for (const place of V.places) for (const value of V.values) {
        const b = item.slice();
        b[32 * w + place] = value;
        got += taken(b, g.kind);
      }
      expect(got).toBe(g.changed);
    });
    it(`${g.name}: takes and refuses the same lengths, a change that stops before its operations included`, () => {
      const whole = new Uint8Array([...bytes(g.item), ...new Uint8Array(64)]);
      let got = '';
      for (let n = 0; n <= (whole.length - 64) / 32 + 2; n++) for (const off of V.offs) {
        if (32 * n + off > whole.length) continue;
        for (let ops = 0; ops <= 5; ops++) {
          const b = whole.slice(0, 32 * n + off);
          if (g.kind === 2 && n > 5) b[5 * 32 + 31] = ops;
          got += taken(b, g.kind);
        }
      }
      expect(got).toBe(g.lengths);
    });
  }
  for (const r of V.refusals) it(`refused as in Go: ${r.name}`, () => expect(taken(bytes(r.item), r.kind)).toBe('0'));
  it('names attestor records as the kernel does', () => {
    for (const r of V.records) expect(midnightRecordId(BigInt(r.network), recordOf(r.record))).toBe(r.id);
  });
  it('reads the entries of the attestors\' own tool, and writes the same bytes', () => {
    for (const m of V.mntool) {
      const i = decodeKernelIntent({ account: V.account, items: m.items });
      expect(i.legs).toHaveLength(1);
      const leg = i.legs[0]!;
      expect(leg).toMatchObject({ chainId: NET, kind: m.kind, payloadHash: `0x${m.payloadHash}`, midnight: { address: `0x${m.kernel}` } });
      expect(midnightPayloadBody(leg.midnight!)).toBe(`0x${m.body}`);
      expect(Buffer.from(encodeKernelMidnightPayload(leg.midnight!, NET)).toString('hex')).toBe(m.items[1]);
      expect(kernelIntentFromJson(kernelIntentToJson(i))).toEqual(i);
    }
  });
  it('the encoder writes nothing that the decoder refuses', () => {
    const [pay, change] = [payloadOf(V.good[0]), payloadOf(V.good[6])] as any[];
    const no = (p: any) => expect(() => encodeKernelMidnightPayload(p, NET)).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }));
    no({ ...pay, payment: { ...pay.payment, kind: 'contract' } });
    no({ ...pay, payment: { ...pay.payment, amount: 0n } });
    no({ ...pay, payment: { ...pay.payment, amount: 1n << 128n } });
    no({ ...change, added: undefined });
    no({ ...change, ops: [...change.ops.slice(1)] });
    no({ ...change, ops: [change.ops[0], { op: 'set_helper', id: change.ops[1].id }] });
    no({ ...change, added: { ...change.added, powers: change.added.powers.slice(1) } });
    expect(() => encodeKernelMidnightPayload(change, NET + 1n)).toThrow(/does not have the id/);
  });
});

describe('a kernel read from the chain', () => {
  const none = Object.fromEntries(Object.keys(MIDNIGHT_KERNEL_OPS).map((k) => [k, createHash('sha256').digest('hex')]));
  it('is the genuine kernel of Preview', () => {
    const k = decodeMidnightKernel(S.preview.state, NET);
    expect(k.chainId).toBe(NET);
    expect(k.verifierIds.length).toBeGreaterThan(0);
    expect(() => decodeMidnightKernel(S.preview.state, 6436002)).toThrow(expect.objectContaining({ code: 'KERNEL_NOT_GENUINE', message: expect.stringContaining('bound to network 6436001') }));
    expect(() => decodeMidnightKernel(S.preview.state, NET, { ...MIDNIGHT_KERNEL_OPS, execute: none.execute! })).toThrow(/verifier key of execute/);
    expect(() => decodeMidnightKernel(S.preview.state, NET, {})).toThrow(/other entry points/);
  });
  it('has the same fields as the kernel\'s own contract shows', () => {
    const l = S.local[0];
    expect(decodeMidnightKernel(l.state, NET, none)).toMatchObject({ principalHash: `0x${l.ledger.principalHash}`, controlHash: `0x${l.ledger.controlHash}`, epoch: `0x${l.ledger.epoch}` });
    // The later states of the local kernel have no entry points, so nothing of them is believed.
    for (const s of S.local.slice(1)) expect(decodeMidnightKernel(s.state, NET, {})).toMatchObject({ epoch: `0x${s.ledger.epoch}`, verifierIds: s.ledger.verifierIds.filter((x: string) => !/^0+$/.test(x)).map((x: string) => `0x${x}`) });
    expect(() => decodeMidnightKernel(S.local[1].state, NET)).toThrow(/other entry points/);
  });
  it('every cut and every changed byte is refused or gives a kernel with another content, never an unnamed error', () => {
    const raw = bytes(S.local[0].state);
    for (let i = 0; i < raw.length; i++) {
      expect(() => decodeMidnightKernel(raw.slice(0, i), NET, none)).toThrow(expect.objectContaining({ code: 'KERNEL_EPOCH_UNREADABLE' }));
      const b = raw.slice();
      b[i] = b[i]! ^ 0x55;
      try { decodeMidnightKernel(b, NET, none); } catch (e: any) { expect(['KERNEL_EPOCH_UNREADABLE', 'KERNEL_NOT_GENUINE']).toContain(e.code); }
    }
  });
});

const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
async function serve(answer: (body: any) => unknown): Promise<string> {
  const s = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const a = answer(JSON.parse(raw));
    res.writeHead(typeof a === 'number' ? a : 200, { 'content-type': 'application/json' }).end(JSON.stringify(a));
  });
  servers.push(s);
  await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); });
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const indexer = (over: (q: string) => unknown = () => undefined) => serve(({ query, variables }) => over(query)
  ?? (query.includes('contract(') ? { data: { contract: variables.a === S.preview.kernel.slice(2) && variables.h === 900 ? { state: S.preview.state } : null } } : { data: { block: { height: 900, hash: 'ab'.repeat(32), timestamp: Date.now() } } }));

describe('kernelMidnightReader', () => {
  it('reads a kernel as of the newest block, and says when there is none', async () => {
    const r = kernelMidnightReader({ [String(NET)]: { indexer: await indexer() } });
    expect(await r.kernel(NET, S.preview.kernel)).toEqual(decodeMidnightKernel(S.preview.state, NET));
    expect(await r.kernel(NET, V.address)).toBeNull();
    await expect(r.kernel(6436002n, V.address)).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
  });
  it('believes the indexer only while the node has the same block', async () => {
    const node = (hash: string) => serve((q) => ({ jsonrpc: '2.0', id: q.id, result: q.method === 'chain_getBlockHash' && q.params[0] === 900 ? hash : null }));
    const at = async (hash: string) => kernelMidnightReader({ [String(NET)]: { indexer: await indexer(), node: await node(hash) } }).kernel(NET, S.preview.kernel);
    expect((await at(`0x${'ab'.repeat(32)}`))!.chainId).toBe(NET);
    await expect(at(`0x${'ac'.repeat(32)}`)).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE', message: expect.stringContaining('different blocks') });
  });
  it('refuses a newest block older than five minutes: an indexer that stands still answers for the past (review M3-1 N-4)', async () => {
    const at = (timestamp: unknown) => async () => kernelMidnightReader({ [String(NET)]: { indexer: await indexer((q) => (q.includes('contract(') ? undefined : { data: { block: { height: 900, hash: 'ab'.repeat(32), timestamp } } })) } }).kernel(NET, S.preview.kernel);
    expect((await (await at(Date.now() - 290_000))())!.chainId).toBe(NET);
    await expect((await at(Date.now() - 310_000))()).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE', message: expect.stringMatching(/newest block is 3\d\d s old, more than 300/) });
    await expect((await at(Date.now() + 120_000))()).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE', message: expect.stringMatching(/from the future/) });
    await expect((await at(undefined))()).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE', message: expect.stringMatching(/no time/) });
  });
  for (const [name, over] of [
    ['an error', () => ({ errors: [{ message: 'x' }], data: { block: { height: 1, hash: 'a' } } })], ['HTTP 500', () => 500], ['no block', () => ({ data: { block: null } })],
    ['a state that is not hex', (q: string) => (q.includes('contract(') ? { data: { contract: { state: 'zz' } } } : undefined)],
    ['a contract without a state', (q: string) => (q.includes('contract(') ? { data: {} } : undefined)],
  ] as [string, (q: string) => unknown][]) {
    it(`an indexer that gives ${name} is unreadable, never "no kernel"`, async () => {
      await expect(kernelMidnightReader({ [String(NET)]: { indexer: await indexer(over) } }).kernel(NET, S.preview.kernel)).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
    });
  }
});

const ADI = 'acc://harbor.acme';
const ACCOUNT = `${ADI}/kernel`;
const CONTROL = `${ADI}/control`;
const EPOCH = `0x${'e0'.repeat(32)}`;
const HEX = '77'.repeat(32);
const USER = bech32mEncode('mn_addr_preview', bytes(HEX));
const SHIELDED = bech32mEncode('mn_shield-addr_preview', bytes('0c'.repeat(32) + '0e'.repeat(32)));
const TOKEN = '09'.repeat(32);
const midnight: KernelMidnightReader = {
  kernel: async (chainId, address) => (address === V.address ? { chainId, principalHash: kernelAccountId(ACCOUNT), controlHash: kernelAccountId(CONTROL), epoch: EPOCH, verifierIds: [V.records[0].id], used: [] } : null),
};
const NOW = 1_797_700_000;
type Leg = BuildKernelIntentParams['legs'][number];
const build = (leg: Partial<Leg>, over: Partial<BuildKernelIntentParams> = {}) => buildKernelIntent({ principalOrControlUrl: ACCOUNT, midnight, now: NOW, legs: [{ chainId: NET, kernel: V.address, ...leg }], ...over });

describe('building and reviewing', () => {
  it('a payment: one leg, named by 20 bytes, the full address in the payload, the epoch read last', async () => {
    const i = await build({ payment: { to: USER, amount: 1_500_000n } });
    expect(i.items).toHaveLength(2);
    expect(parseKernelIndex(i.index)).toEqual([expect.objectContaining({ chainId: NET, kernel: WORD, kind: 1, epoch: EPOCH, payloadHash: kernelKeccak(bytes(i.items[1]!)) })]);
    expect(i.legs[0]!.midnight).toEqual({ address: V.address, kind: 1, payment: { kind: 'unshielded', token: `0x${'00'.repeat(32)}`, amount: 1_500_000n, recipient: `0x${HEX}`, coinKey: `0x${'00'.repeat(32)}`, encKey: `0x${'00'.repeat(32)}` } });
    expect(kernelReviewRefuses(reviewKernelIntent(i, { now: NOW }))).toBe(false);
    const s = await build({ payment: { to: SHIELDED, toKind: 'shielded', amount: 5, token: TOKEN } });
    expect(s.legs[0]!.midnight).toMatchObject({ payment: { kind: 'shielded', coinKey: `0x${'0c'.repeat(32)}`, encKey: `0x${'0e'.repeat(32)}`, recipient: `0x${'00'.repeat(32)}`, token: `0x${TOKEN}` } });
  });
  it('a leg on an EVM chain beside it keeps its own payload', async () => {
    const evm = { getCode: async () => '0x60', call: async () => `0x${'07'.repeat(32)}` };
    const i = await build({}, { evm, legs: [{ chainId: 84532, kernel: `0x${'ab'.repeat(20)}`, calls: [{ target: `0x${'22'.repeat(20)}`, value: 1n }] }, { chainId: NET, kernel: V.address, payment: { to: USER, amount: 1 } }] });
    expect(i.legs.map((l) => [l.chainId, !!l.calls, !!l.midnight])).toEqual([[84532n, true, false], [NET, false, true]]);
    await expect(build({}, { legs: [{ chainId: 84532, kernel: `0x${'ab'.repeat(20)}`, calls: [{ target: `0x${'22'.repeat(20)}` }] }] })).rejects.toThrow(/evm must provide/);
  });
  const no: [string, Partial<Leg>, RegExp][] = [
    ['a contract as recipient', { payment: { to: HEX, toKind: 'contract' as never, amount: 1 } }, /cannot be paid/],
    ['an address of another network', { payment: { to: bech32mEncode('mn_addr_preprod', bytes(HEX)), amount: 1 } }, /preprod/],
    ['an unshielded address for a shielded payment', { payment: { to: USER, toKind: 'shielded', amount: 1, token: TOKEN } }, /payment\.to/],
    ['shielded NIGHT', { payment: { to: SHIELDED, toKind: 'shielded', amount: 1 } }, /no shielded NIGHT/],
    ['more than one shielded coin can hold', { payment: { to: SHIELDED, toKind: 'shielded', amount: 1n << 64n, token: TOKEN } }, /2\^64 - 1/],
    ['nothing to pay', { payment: { to: USER, amount: 0 } }, /amount is zero/],
    ['calls', { calls: [{ target: `0x${'22'.repeat(20)}` }] }, /not calls or ops/],
    ['both a payment and a change', { payment: { to: USER, amount: 1 }, change: {} }, /exactly one/],
    ['a 20-byte address', { kernel: WORD, payment: { to: USER, amount: 1 } }, /32 bytes/],
    ['no contract at the address', { kernel: `0x${'01'.repeat(32)}`, payment: { to: USER, amount: 1 } }, /no kernel is deployed/],
    ['a change written to the account for payments', { change: {} }, /does not obey/],
  ];
  for (const [name, leg, why] of no) it(`refuses ${name}`, async () => { await expect(build(leg)).rejects.toThrow(why); });
  it('refuses a payment on an EVM chain, and a Midnight leg without a reader', async () => {
    const evm = { getCode: async () => '0x60', call: async () => `0x${'07'.repeat(32)}` };
    await expect(build({}, { evm, legs: [{ chainId: 84532, kernel: `0x${'ab'.repeat(20)}`, payment: { to: USER, amount: 1 } }] })).rejects.toThrow(/for a Midnight network/);
    await expect(build({ payment: { to: USER, amount: 1 } }, { midnight: undefined })).rejects.toThrow(/midnight must provide/);
  });
  it('a change of attestors says what stands after it, and an unknown record is refused', async () => {
    const added = recordOf(V.good[6].added);
    const id = midnightRecordId(NET, added);
    const i = await build({ change: { add: added, remove: [V.records[3].id] } }, { principalOrControlUrl: CONTROL });
    expect(i.kind).toBe('control');
    const release = (address: string) => ({ kernelCreationHash: `0x${'aa'.repeat(32)}`, chains: { [String(NET)]: { verifiers: [{ address, codeHash: '', name: 'CERTEN BVN1' }] } } });
    const key = `${NET}:${WORD}`;
    const ok = reviewKernelIntent(i, { now: NOW, release: release(id), currentVerifiers: { [key]: [V.records[3].id] } });
    expect(kernelReviewRefuses(ok)).toBe(false);
    expect(ok.find((f) => f.rule === 'control_change')!.message).toMatch(/add attestor record CERTEN BVN1 \(4 attestors, 3 of 4 must sign\); remove attestor record 0x.*Resulting set: \{CERTEN BVN1\}/);
    expect(reviewKernelIntent(i, { now: NOW, release: release(V.records[3].id) }).filter((f) => f.level === 'refuse').map((f) => f.rule)).toEqual(['verifier_not_released']);
    expect(ok.filter((f) => f.rule === 'control_change')).toHaveLength(1);
    // T-408: with a list that does not name the network a removal was checked against nothing, and nobody said so.
    const goes = await build({ change: { remove: [V.records[3].id] } }, { principalOrControlUrl: CONTROL });
    const refused = (r: ReturnType<typeof release>) => reviewKernelIntent(goes, { now: NOW, release: r }).filter((f) => f.level === 'refuse').map((f) => f.rule);
    expect(refused({ ...release(id), chains: { 84532: release(id).chains[String(NET)]! } })).toEqual(['release_list_missing']);
    expect(refused(release(id))).toEqual([]);
  });
  it('a shielded payment that Midnight never runs is refused in the review of somebody else\'s entry', () => {
    const g = V.good[4];
    expect(reviewKernelIntent(decodeKernelIntent({ account: ACCOUNT, items: [g.index, g.item] }), { now: NOW }).filter((f) => f.level === 'refuse').map((f) => f.rule)).toEqual(['shielded_amount']);
    const ok = V.good[3];
    expect(reviewKernelIntent(decodeKernelIntent({ account: ACCOUNT, items: [ok.index, ok.item] }), { now: NOW }).map((f) => f.rule)).not.toContain('shielded_amount');
  });
  it('an EVM payload in a Midnight leg, and the other way round, is refused', async () => {
    const g = V.good[0];
    const leg = { ...parseKernelIndex(g.index)[0]!, chainId: 84532n };
    expect(() => decodeKernelIntent({ account: ACCOUNT, items: [encodeKernelIndex([leg]), g.item] })).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }));
    expect([6436000, 6436001n, 6436002, 6436099, 84532, 6436003].map(isKernelMidnightChain)).toEqual([true, true, true, true, false, false]);
  });
});

describe('a payment through the gateway is signed only as asked', () => {
  const PUBKEY = '11'.repeat(32);
  const ask = (leg: Record<string, unknown> = {}) => ({ adiUrl: ADI, legs: [{ chain: 'midnight-preview', fromAddress: V.address, toAddress: USER, amount: '1.5', ...leg }] });
  const check = async (intent: Record<string, unknown>, got: Partial<Leg>, over: Partial<BuildKernelIntentParams> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const k = await build(got, { now, ...over });
    const g: any = honestGovernance({ type: 'write_data', account_url: k.account, entries: k.items.map((i) => i.slice(2)) }, ADI, { publicKey: PUBKEY });
    return checkIntentSigning({ ...g.body.signing_data, kernel: { account: k.account, items: k.items } }, { adiUrl: ADI, intent, signerPublicKey: PUBKEY, execution: 'kernel' });
  };
  const paid = { payment: { to: USER, amount: 1_500_000n } };
  it('and says from where, how much, to whom, and who attests the outcome', async () => {
    const s = await check(ask(), paid);
    expect(s.legs).toEqual([expect.objectContaining({ chainId: 6436001, from: V.address, target: HEX, valueWei: '1500000', midnight: expect.objectContaining({ targetKind: 'user', token: '00'.repeat(32) }) })]);
    const text = s.text.join('\n');
    expect(text).toContain('unshielded payment of 1500000 base units of NIGHT');
    expect(text).toContain(`attested by ${KERNEL_MIDNIGHT_ATTESTATION}`);
    expect(KERNEL_MIDNIGHT_ATTESTATION).toBe('3 of CERTEN\'s 4 Midnight attestors, one operator');
    const sh = await check(ask({ toAddress: SHIELDED, targetKind: 'shielded', tokenAddress: TOKEN, tokenDecimals: 0, amount: '5' }), { payment: { to: SHIELDED, toKind: 'shielded', token: TOKEN, amount: 5 } });
    expect(sh.legs[0]!.midnight).toMatchObject({ targetKind: 'shielded', encryptionKey: '0e'.repeat(32), token: TOKEN });
  });
  const other: [string, Partial<Leg>, RegExp][] = [
    ['another amount', { payment: { to: USER, amount: 1_500_001n } }, /amount/],
    ['another recipient', { payment: { to: '78'.repeat(32), amount: 1_500_000n } }, /recipient/],
    ['another token', { payment: { to: USER, amount: 1_500_000n, token: TOKEN } }, /token/],
    ['a shielded payment', { payment: { to: SHIELDED, toKind: 'shielded', token: TOKEN, amount: 1_500_000n } }, /kind/],
    ['a payment after another', { ...paid, afterTx: `0x${'cc'.repeat(32)}` }, /afterTx/],
  ];
  for (const [name, got, why] of other) {
    it(`refuses ${name}`, async () => { await expect(check(ask(), got)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(why) }); });
  }
  it('refuses a shielded payment to another coin key or another encryption key (review M3-1 S1, S2)', async () => {
    const shielded = (coin: string, enc: string) => bech32mEncode('mn_shield-addr_preview', Uint8Array.from(Buffer.from(coin.repeat(32) + enc.repeat(32), 'hex')));
    const asked = ask({ toAddress: shielded('0c', '0e'), targetKind: 'shielded', tokenAddress: TOKEN, tokenDecimals: 0, amount: '5' });
    const to = (a: string) => ({ payment: { to: a, toKind: 'shielded' as const, token: TOKEN, amount: 5 } });
    await expect(check(asked, to(shielded('0c', '0e')))).resolves.toBeTruthy();
    await expect(check(asked, to(shielded('0d', '0e')))).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/coinKey/) });
    await expect(check(asked, to(shielded('0c', '0f')))).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/encKey/) });
  });
  it('refuses a payer that has only the last 20 bytes of the one asked for (review M3-1 S3)', async () => {
    const twin = `0x${'77'.repeat(12)}${V.address.slice(-40)}`;
    const all: KernelMidnightReader = { kernel: async (c) => ({ ...(await midnight.kernel(c, V.address))!, chainId: c }) };
    await expect(check(ask(), paid, { midnight: all, legs: [{ chainId: NET, kernel: twin, ...paid }] })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/paying account/) });
  });
  it('refuses another kernel, a change of attestors, and one leg more', async () => {
    await expect(check(ask({ fromAddress: `0x${'a1'.repeat(32)}` }), paid)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    const all: KernelMidnightReader = { kernel: async (c, a) => ({ ...(await midnight.kernel(c, V.address))!, controlHash: kernelAccountId(ACCOUNT), chainId: c, epoch: a }) };
    await expect(check(ask(), { change: {} }, { midnight: all })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    const leg = { chainId: NET, kernel: V.address, ...paid };
    await expect(check(ask(), paid, { midnight: all, legs: [leg, { ...leg, kernel: `0x${'a1'.repeat(32)}` }] })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/number of chains/) });
  });
  it('refuses a payment where the request states none', async () => {
    const k = await build(paid, {});
    const sd = { transaction: { header: { principal: k.account } }, kernel: { items: k.items } };
    const chains = [{ chainId: NET, calls: [] }];
    expect(() => matchKernelPayment(sd, { adiUrl: ADI, chains, now: NOW })).toThrow(/the payment's kind/);
  });
  it('states nothing it cannot check', async () => {
    const no = (legs: Record<string, unknown>[], why: RegExp) => expect(kernelChainsFromIntent({ legs })).rejects.toThrow(why);
    const leg = ask().legs[0]!;
    await no([{ ...leg, targetKind: 'contract' }], /contract/);
    await no([{ ...leg, contractCall: { target: `0x${'22'.repeat(20)}` } }], /calls no contract/);
    await no([leg, { ...leg, amount: '2' }], /one payment/);
    await no([{ ...leg, fromAddress: WORD }], /64 hex digits/);
    await no([{ ...leg, tokenSymbol: 'DUST' }], /token/);
    const night = { ...leg, tokenAddress: '00'.repeat(32), tokenDecimals: 6 };   // the NIGHT type, as the gateway reads it (review M3-2 S-2)
    await no([{ ...night, tokenSymbol: 'USDC' }], /USDC is not the native asset/);
    expect((await kernelChainsFromIntent({ legs: [{ ...night, tokenSymbol: 'night' }] }))[0]!.payment).toMatchObject({ token: `0x${'00'.repeat(32)}`, amount: 1_500_000n });
    await no([{ ...leg, tokenAddress: TOKEN, tokenDecimals: 0, tokenSymbol: 'USDC' }], /tokenSymbol of a Midnight token cannot be checked/);   // as the gateway (review M3-1 M-3)
  });
});

it('a shielded payment is opened as one: the kind goes to the gateway', async () => {
  const asked: any[] = [];
  const url = await serve((b) => { asked.push(b); return 500; });
  const client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });
  await expect(client.execute.transfer({
    execution: 'kernel', identityId: 'i1', adiUrl: ADI, fromChain: 'accumulate', toChain: 'midnight-preview', toAddress: SHIELDED, amount: '5', targetKind: 'shielded', tokenAddress: TOKEN, tokenDecimals: 0,
    publicKey: '11'.repeat(32), sign: () => 'ff',
  })).rejects.toThrow();
  expect(asked[0].intent.legs[0]).toMatchObject({ targetKind: 'shielded', tokenAddress: TOKEN, tokenDecimals: 0 });
});

describe('registering a kernel account on Midnight', () => {
  const org = '11111111-1111-4111-8111-111111111111';
  const run = async (control: string, p: Record<string, unknown> = {}) => {
    const asked: any[] = [];
    const url = await serve((b) => { asked.push(b); return b.challenge_id ? { kernel: WORD, address: V.address } : {
      id: 'c1', message: ['CERTEN: pay for this kernel account', `organisation: ${org}`, `chain: ${NET}`, `kernel: ${V.address}`, `principal: ${ACCOUNT}`, `control: ${control}`, `key page: ${ADI}/book/1`, 'challenge: c1', 'valid until: 2026-12-20T10:00:00.000Z'].join('\n') }; });
    const client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });
    return { asked, done: client.kernelAccounts.register({ chainId: Number(NET), kernel: V.address, keyPage: `${ADI}/book/1`, principal: ACCOUNT, control: CONTROL, publicKey: '11'.repeat(32), sign: () => 'ff', ...p }) };
  };
  it('names both data accounts, in the request and in the text signed', async () => {
    const r = await run(CONTROL);
    expect(await r.done).toEqual({ kernel: WORD, address: V.address });
    expect(r.asked[0]).toEqual({ chain_id: Number(NET), kernel: V.address, key_page: `${ADI}/book/1`, principal: ACCOUNT, control: CONTROL });
    await expect((await run(`${ADI}/other`)).done).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    await expect((await run(CONTROL, { control: undefined })).done).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});
