import { describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { encodeCall, reconstructSigning } from '@certen.io/proof-verify';
import { CertenClient, checkIntentSigning, kernelChainsFromIntent } from '../src/index.js';
import { KEY_PAGE } from './helpers/honest-gateway.js';
import { ADI, honestKernel, honestToZero, KERNEL, type Params } from './helpers/honest-kernel.js';

/** Kernel payments through POST /v1/transaction: the entry is read from its bytes, and nothing but the payment asked for is signed. */
const ACCOUNT = `${ADI}/kernel`;
const PUBKEY = '11'.repeat(32);
const TO = `0x${'22'.repeat(20)}`;
const EVIL = `0x${'dd'.repeat(20)}`;
const TOKEN = `0x${'33'.repeat(20)}`;
const answer = (body: any, change?: (p: Params) => void, more: Record<string, unknown> = {}) => honestKernel(body, { change, more, publicKey: PUBKEY });

async function gateway(change?: (p: Params) => void, more: Record<string, unknown> = {}, tamper: (b: any) => void = () => {}, toZero = false) {
  const seen: { path: string; body: any }[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const e = { path: req.url ?? '', body: raw ? JSON.parse(raw) : undefined };
    seen.push(e);
    const out: any = e.path === '/v1/transaction' ? await (toZero ? honestToZero(e.body, PUBKEY) : answer(e.body, change, more)).catch((err) => ({ status: 500, body: { error: { code: 'TEST_GATEWAY', message: String(err) } } })) : { body: { intent_id: 'intent-1', status: 'queued', writes_before: 2 } };
    if (e.path === '/v1/transaction' && out.status === 201) tamper(out.body);
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
  return { seen, client, close: () => server.close() };
}

const SEND = { execution: 'kernel' as const, identityId: 'id-1', adiUrl: ADI, chain: 'base-sepolia', toAddress: TO, amount: '0.001', publicKey: PUBKEY };
const CALL = {
  execution: 'kernel' as const, identityId: 'id-1', adiUrl: ADI, fromAddress: KERNEL, chain: 'base-sepolia', publicKey: PUBKEY,
  contractCall: { target: TO, functionSignature: 'confirm(bytes32)', args: [`0x${'ab'.repeat(32)}`], value: '5', expectedEvents: [{ contract: TO, topic0: `0x${'01'.repeat(32)}` }] },
};

async function refused(run: (c: CertenClient, sign: () => string) => Promise<unknown>, field: RegExp, change?: (p: Params) => void, tamper?: (b: any) => void) {
  const g = await gateway(change, {}, tamper);
  let signed = 0;
  try {
    const err: any = await run(g.client, () => { signed++; return 'ff'.repeat(64); }).then(() => null, (e) => e);
    expect(err?.code).toBe('SIGNING_DATA_MISMATCH');
    expect(`${err.details?.field ?? ''} ${err.message}`).toMatch(field);
    expect(signed).toBe(0);
    expect(g.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(0);
  } finally { g.close(); }
}

describe('a kernel payment', () => {
  it('to the zero address is refused at signing, whoever built it', async () => {
    const zero = `0x${'00'.repeat(20)}`;
    // An entry that this SDK's builder would not write: the target is changed in the bytes, and everything around them is made again.
    for (const run of [
      (c: CertenClient, sign: () => string) => c.execute.send({ ...SEND, toAddress: zero, sign }),
      (c: CertenClient, sign: () => string) => c.execute.contractCall({ ...CALL, contractCall: { ...CALL.contractCall, target: zero }, sign }),
    ]) {
      let signed = 0;
      const g = await gateway(undefined, {}, undefined, true);
      const err: any = await run(g.client, () => { signed++; return 'ff'.repeat(64); }).then(() => null, (e) => e);
      g.close();
      expect([err?.code, err?.details?.rule, signed]).toEqual(['SIGNING_DATA_MISMATCH', 'zero_target', 0]);
      expect(err.message).toMatch(/zero address/);
    }
  });
  it('is sent as a leg in whole units, checked, signed, and says what it authorises', async () => {
    const g = await gateway();
    try {
      let text = '';
      const out = await g.client.execute.send({ ...SEND, sign: (h) => `sig:${h}`, beforeSign: (s) => { text = s.text.join('\n'); } });
      expect(g.seen[0]!.body).toMatchObject({ execution: 'kernel', intent: { adiUrl: ADI, legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '0.001' }] } });
      expect(g.seen[1]!.body.signature).toBe(`sig:${out.signing!.hashes.toSign}`);
      expect(out).toMatchObject({ status: 'queued', warnings: [{ code: 'order_unset' }], signing: { kind: 'kernel payment', legs: [{ from: KERNEL, target: TO, valueWei: '1000000000000000', chainId: 84532 }] } });
      expect(text).toContain(KERNEL);
      expect(text).toContain('value 1000000000000000 wei');
    } finally { g.close(); }
  });

  it('a contract call carries its value in wei and no amount, and says that the events are not signed', async () => {
    const g = await gateway();
    try {
      const out = await g.client.execute.contractCall({ ...CALL, sign: () => 'ff'.repeat(64) });
      expect(g.seen[0]!.body.intent.legs[0]).not.toHaveProperty('amount');
      expect(out.signing!.legs[0]).toMatchObject({ valueWei: '5', callData: encodeCall('confirm(bytes32)', CALL.contractCall.args), expectedEvents: [] });
      expect(out.signing!.text.join('\n')).toMatch(/events you expect are not part of what is signed/);
    } finally { g.close(); }
  });

  const other: [string, RegExp, (p: Params) => void][] = [
    ['another recipient', /target/, (p) => { p.legs[0]!.calls![0]!.target = EVIL; }],
    ['another value', /value/, (p) => { p.legs[0]!.calls![0]!.value = 5n; }],
    ['added call data', /call data/, (p) => { p.legs[0]!.calls![0]!.data = '0x01020304'; }],
    ['a second call', /number of calls/, (p) => { p.legs[0]!.calls!.push({ target: EVIL, value: 1n }); }],
    ['a second chain', /number of chains/, (p) => { p.legs.push({ chainId: 421614, kernel: KERNEL, calls: [{ target: EVIL, value: 1n }] }); }],
    ['another chain', /chain/, (p) => { p.legs[0]!.chainId = 421614; }],
    ['a change of verifiers instead', /kind/, (p) => { delete p.legs[0]!.calls; p.legs[0]!.ops = [{ kind: 'remove', addr: EVIL }]; }],
    ['a gas floor no block can meet', /minGas/, (p) => { p.legs[0]!.calls![0]!.minGas = 10n ** 12n; }],
    ['a token refusal that goes unseen', /checkReturn/, (p) => { p.legs[0]!.calls![0]!.checkReturn = false; }],
    ['an account of somebody else', /account/, (p) => { p.principalOrControlUrl = 'acc://seller-bot.acme.evil.acme/kernel'; }],
    ['an order that was not asked for', /afterTx/, (p) => { p.legs[0]!.afterTx = `0x${'09'.repeat(32)}`; }],
    ['a window of six days', /end of the window/, (p) => { p.notAfter = Math.floor(Date.now() / 1000) + 6 * 86400; }],
    ['a window that opens in an hour', /start of the window/, (p) => { p.notBefore = Math.floor(Date.now() / 1000) + 3600; }],
  ];
  it.each(other)('is not signed with %s, though every hash agrees', (_n, field, change) =>
    refused((c, sign) => c.execute.send({ ...SEND, sign }), field, change));

  it('is not signed from another account than the one named, or with another end', async () => {
    await refused((c, sign) => c.execute.send({ ...SEND, fromAddress: KERNEL, sign }), /paying account/, (p) => { p.legs[0]!.kernel = EVIL; });
    const expiresAt = new Date(Date.now() + 3600_000);
    await refused((c, sign) => c.execute.send({ ...SEND, expiresAt, sign }), /end of the window/, (p) => { p.notAfter = Number(p.notAfter) + 60; });
  });

  it('is not signed when the items shown are not the ones in the transaction', async () => {
    const honest = (await answer({ intent: { legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '0.001' }] } })).body.signing_data.kernel.items;
    await refused((c, sign) => c.execute.send({ ...SEND, sign }), /entry|data/, (p) => { p.legs[0]!.calls![0]!.target = EVIL; }, (b) => { b.signing_data.kernel.items = honest; });
  });

  it('is not signed with a header of 64 bytes, which no light client can prove; with the memo that the gateway adds there it is', async () => {
    const account = `${ADI}/kernels`;
    expect(account).toHaveLength(29);
    await refused((c, sign) => c.execute.send({ ...SEND, sign }), /exactly 64 bytes, and no light client can prove.*Nothing was signed.*gateway needs an update/, (p) => { p.principalOrControlUrl = account; });
    const intent = { adiUrl: ADI, account, legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '0.001' }] };
    const sd = (await honestKernel({ intent }, { publicKey: PUBKEY, change: (p) => { p.principalOrControlUrl = account; } })).body.signing_data;
    const header = { ...sd.transaction.header, memo: 'CERTEN_KERNEL_V1' };
    const r = reconstructSigning({ ...sd.transaction, header }, sd.signature_metadata);
    const fixed = { ...sd, transaction: { ...sd.transaction, header }, transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign };
    const context = { adiUrl: ADI, intent, execution: 'kernel' as const, signerPublicKey: PUBKEY, signerKeyPage: KEY_PAGE };
    expect((await checkIntentSigning(fixed, context)).kind).toBe('kernel payment');
    await expect(checkIntentSigning(sd, context)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
  });

  it('is signed with the further approvers that were asked for, and with no others (T-332)', async () => {
    const intent = { adiUrl: ADI, account: ACCOUNT, legs: [{ chain: 'base-sepolia', toAddress: TO, amount: '0.001' }] };
    const sd = (await answer({ intent })).body.signing_data;
    const books = ['acc://bank.acme/book', 'acc://auditor.acme/book'];
    const named = (authorities: unknown) => {
      const header = { ...sd.transaction.header, authorities };
      const r = reconstructSigning({ ...sd.transaction, header }, sd.signature_metadata);
      return { ...sd, transaction: { ...sd.transaction, header }, transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign };
    };
    const check = (data: unknown, additionalAuthorities?: string[]) => checkIntentSigning(data, { adiUrl: ADI, intent, execution: 'kernel', signerPublicKey: PUBKEY, signerKeyPage: KEY_PAGE, ...(additionalAuthorities ? { additionalAuthorities } : {}) });
    const s = await check(named(books), [...books].reverse());
    expect([s.additionalAuthorities, s.text.filter((l) => /also requires/.test(l))]).toEqual([books, ['  also requires     acc://bank.acme/book, acc://auditor.acme/book']]);
    for (const [data, asked] of [
      [named(books), undefined], [named(books), [books[0]!]], [named([books[0]]), books], [sd, books], [named([...books, 'acc://evil.acme/book']), books],
      [{ ...named(books), transaction_hash: sd.transaction_hash, hash_to_sign: sd.hash_to_sign }, books],
    ] as const) {
      await expect(check(data, asked as string[] | undefined)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    }
  });

  it('is not signed twice: the same key again finds it submitted, and it is still checked', async () => {
    const g = await gateway(undefined, { status: 'submitted', idempotent: true });
    try {
      let signed = 0;
      const out = await g.client.execute.send({ ...SEND, idempotencyKey: 'k', sign: () => { signed++; return 'ff'.repeat(64); } });
      expect(out).toMatchObject({ status: 'submitted', intentId: 'intent-1' });
      expect(signed).toBe(0);
    } finally { g.close(); }
    await refused((c, sign) => c.execute.send({ ...SEND, sign }), /target/, (p) => { p.legs[0]!.calls![0]!.target = EVIL; }, (b) => { b.status = 'submitted'; });
  });

  it('several legs: one batch for each chain, tokens with their decimals, and an order only where it was asked for', async () => {
    const afterTx = '0a'.repeat(32);
    const intent = { adiUrl: ADI, account: ACCOUNT, legs: [
      { chain: 'base-sepolia', toAddress: TO, amount: '1.5', tokenAddress: TOKEN, tokenDecimals: 6, fromAddress: KERNEL, afterTx },
      { chain: 'arbitrum-sepolia', toAddress: TO, amount: '1' },
      { chain: 'base-sepolia', toAddress: EVIL, amount: '2' },
    ] };
    const a = await answer({ intent });
    const s = await checkIntentSigning(a.body.signing_data, { adiUrl: ADI, intent, execution: 'kernel', signerPublicKey: PUBKEY, signerKeyPage: KEY_PAGE });
    expect(s.legs.map((l) => [l.chain, l.target, l.valueWei, l.callData])).toEqual([
      ['base-sepolia', TOKEN, '0', encodeCall('transfer(address,uint256)', [TO, '1500000'])],
      ['base-sepolia', EVIL, '2000000000000000000', '0x'],
      ['arbitrum-sepolia', TO, '1000000000000000000', '0x'],
    ]);
    expect(s.text.join('\n')).toMatch(/only after payment 0x0a0a/);
    expect(s.text.join('\n')).toMatch(/each chain runs its part on its own/);
    const check = (more: object, i: Record<string, unknown> = intent) => checkIntentSigning(a.body.signing_data, { adiUrl: ADI, intent: i, execution: 'kernel', ...more }).then(() => 'signed', (e) => e.code);
    expect(await check({})).toBe('signed');
    expect(await check({ signerPublicKey: '12'.repeat(32) })).toBe('SIGNING_DATA_MISMATCH');
    expect(await check({ signerKeyPage: 'acc://seller-bot.acme/book/2' })).toBe('SIGNING_DATA_MISMATCH');
    expect(await check({ additionalAuthorities: ['acc://x.acme/book'] })).toBe('SIGNING_DATA_MISMATCH');
    expect(await check({}, { ...intent, account: `${ADI}/other` })).toBe('SIGNING_DATA_MISMATCH');
    expect(await check({}, { ...intent, legs: [...intent.legs].reverse() })).toBe('SIGNING_DATA_MISMATCH');
  });

  it('refuses what it cannot state: the single-transfer shape, a token without decimals, a symbol alone, another kind of chain', async () => {
    const g = await gateway();
    try {
      await expect(g.client.transaction.create({ identityId: 'i', execution: 'kernel', intent: { toChain: 'base-sepolia', toAddress: TO, amount: '1' } })).rejects.toMatchObject({ code: 'KERNEL_INTENT_INVALID' });
      expect(g.seen).toHaveLength(0);
    } finally { g.close(); }
    const leg = { chain: 'base-sepolia', toAddress: TO, amount: '1' };
    for (const intent of [{ toChain: 'base-sepolia', toAddress: TO, amount: '1' }, { legs: [] }, { legs: [{ ...leg, tokenAddress: TOKEN }] }, { legs: [{ ...leg, tokenSymbol: 'USDC' }] },
      { legs: [{ ...leg, chain: 'midnight-preview' }] }, { legs: [{ ...leg, chainId: 421614 }] }, { legs: [{ ...leg, amount: '1e3' }] }, { legs: [{ ...leg, toAddress: '0x12' }] }]) {
      await expect(kernelChainsFromIntent(intent)).rejects.toMatchObject({ code: 'SIGNING_EXPECTATION_UNAVAILABLE' });
    }
  });

  it('without it, the paying account is still required', async () => {
    const g = await gateway();
    try { await expect(g.client.execute.contractCall({ ...CALL, execution: undefined, fromAddress: undefined, sign: () => '' })).rejects.toThrow(/fromAddress is required/); } finally { g.close(); }
  });
});
