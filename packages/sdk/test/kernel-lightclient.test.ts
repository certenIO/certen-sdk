/**
 * Kernel intents for verifier A (the ZK light client): the k2 Kermit entry reproduced byte for byte, A's client-side refusals, kernel data
 * accounts created with their own authority, and authority changes that would make an account inherit. No network: the EVM reader is a
 * fake, the Accumulate node a fake fetch, the gateway an in-process HTTP server. The k2 fixture is a Kermit TESTNET test identity's write
 * (accumulate-zk-lightclient corpus); everything else is FICTIONAL.
 */
import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { reconstructSigning } from '@certen.io/proof-verify';
import {
  CertenClient, ed25519Signer, KERNEL_A_TESTNET_CHAIN_IDS, KERNEL_EPOCH_SELECTOR, KERNEL_WARM_UP_ITEM, buildKernelIntent, buildKernelIntentForA,
  checkKernelAuthorityOperations, checkKernelIntentForA, decodeKernelIntent, encodeKernelHeader, kernelALimits, kernelNetworkHostProblem,
  kernelOwnAuthorityProblem, kernelTxHash, planKernelAccounts, readKernelAccountAuthorities, reviewKernelIntent, setupKernelAccounts,
  warmUpKernelAccount, writeKernelIntent, type KernelAOptions, type KernelEvmReader, type KernelIntent,
} from '../src/index.js';
import { honestGovernance } from './helpers/honest-gateway.js';
import k2 from './fixtures/kernel/zklc-k2.json' with { type: 'json' };

const ZERO = '0x' + '00'.repeat(32);
const evmWith = (epoch = ZERO): KernelEvmReader => ({
  async getCode() { return '0x6080'; },
  async call(_c, _to, data) { return data === KERNEL_EPOCH_SELECTOR ? epoch : '0x'; },
});
const OWN = [{ url: 'acc://harbor.acme/book' }];
const NOW = 1_800_000_000;
const PRINCIPAL = 'acc://harbor.acme/kernel';
const K1 = '0x' + '1a'.repeat(20);
const K2 = '0x' + '2b'.repeat(20);
const TO = '0x' + '77'.repeat(20);
const call = { target: TO, value: 1n, minGas: 0, checkReturn: false };
const intentOn = (chains: (number | bigint)[], over: Record<string, unknown> = {}) => buildKernelIntent({
  principalOrControlUrl: PRINCIPAL, evm: evmWith(), now: NOW, notBefore: NOW, notAfter: NOW + 86_400,
  legs: chains.map((c) => ({ chainId: c, kernel: K1, calls: [call] })), ...over,
});
const ok: KernelAOptions = { now: NOW, accountAuthorities: OWN };
const ruleIds = (i: KernelIntent, o: KernelAOptions = ok) => kernelALimits(i, o).map((f) => f.rule);

describe('k2: the four-leg Kermit kernel intent, rebuilt by the SDK', () => {
  const { inputs } = k2;
  const build = () => buildKernelIntentForA({
    principalOrControlUrl: k2.account, evm: evmWith(inputs.epoch), now: inputs.now,
    notBefore: inputs.now, notAfter: inputs.now + inputs.window,
    legs: inputs.chainIds.map((c) => ({ chainId: c, kernel: inputs.kernel, calls: [{ target: inputs.target, value: inputs.value, minGas: 0, checkReturn: false }] })),
    lightClient: { accountAuthorities: k2.accountRecord.authorities },
  });

  it('produces exactly the committed items (index and four payloads), byte for byte', async () => {
    const intent = await build();
    expect(intent.items).toEqual(k2.items.map((h) => h.toLowerCase()));
    expect(intent.items.map((h) => (h.length - 2) / 2)).toEqual([1120, 288, 288, 288, 288]);
  });

  it('hashes, with the transaction\'s own header, to the executed transaction hash', async () => {
    const intent = await build();
    const header = encodeKernelHeader({ principal: k2.header.principal, initiator: '0x' + k2.header.initiator, memo: k2.header.memo });
    expect(kernelTxHash(header, intent.entryHash)).toBe(k2.txHash);
  });

  it('passes every rule of A at the moment it was built, with the account\'s captured own authority', async () => {
    const intent = await build();
    expect(kernelALimits(intent, { now: inputs.now, accountAuthorities: k2.accountRecord.authorities })).toEqual([]);
    expect(KERNEL_A_TESTNET_CHAIN_IDS.map(Number)).toEqual(inputs.chainIds);
  });

  it('the decoded committed entry re-encodes to the same bytes (a tool shown only the items agrees)', () => {
    const d = decodeKernelIntent({ account: k2.account, items: k2.items });
    expect(d.legs.map((g) => Number(g.chainId))).toEqual(inputs.chainIds);
    expect(d.legs.every((g) => g.calls![0]!.minGas === 0n && g.calls![0]!.checkReturn === false && g.epoch === ZERO)).toBe(true);
  });
});

describe('kernelALimits: the shapes A refuses for good', () => {
  it('a well-formed testnet intent passes', async () => {
    expect(ruleIds(await intentOn([11155111, 84532]))).toEqual([]);
  });
  it('an item of exactly 64 bytes', async () => {
    const i = await intentOn([11155111]);
    expect(ruleIds({ ...i, items: [...i.items, '0x' + 'ab'.repeat(64)] })).toContain('item_64_bytes');
    expect(() => decodeKernelIntent({ account: PRINCIPAL, items: [i.items[0]!, '0x' + 'ab'.repeat(64)] })).toThrow(expect.objectContaining({ code: 'KERNEL_INDEX_INVALID', details: { rule: 'item_64_bytes', item: 1 } }));
  });
  it('a chain outside the testnets, unless the caller lists it', async () => {
    const i = await intentOn([31337]);
    expect(ruleIds(i)).toEqual(['chain_not_allowed']);
    expect(ruleIds(i, { ...ok, allowedChainIds: [31337] })).toEqual([]);
    expect(ruleIds(await intentOn([1]))).toEqual(['chain_not_allowed']);
  });
  it('two legs on one chain (different kernels), unless allowed', async () => {
    const i = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm: evmWith(), now: NOW, notBefore: NOW, notAfter: NOW + 86_400,
      legs: [{ chainId: 84532, kernel: K1, calls: [call] }, { chainId: 84532, kernel: K2, calls: [call] }] });
    expect(ruleIds(i)).toEqual(['duplicate_chain']);
    expect(ruleIds(i, { ...ok, allowSameChainLegs: true })).toEqual([]);
  });
  it('leg counts: 16 legs pass on 16 allowed chains, a zero chain id never builds', async () => {
    const chains = Array.from({ length: 16 }, (_, k) => 1000 + k);
    expect(ruleIds(await intentOn(chains), { ...ok, allowedChainIds: chains })).toEqual([]);
    await expect(intentOn([0])).rejects.toMatchObject({ code: 'KERNEL_BUILD_INVALID' });
    await expect(intentOn(Array.from({ length: 17 }, (_, k) => 1000 + k))).rejects.toMatchObject({ code: 'KERNEL_INDEX_INVALID' });
  });
  it('a principal not spelled in the kernel grammar, and a network host', async () => {
    const i = await intentOn([11155111]);
    expect(ruleIds({ ...i, header: { ...i.header, principal: 'acc://Harbor.acme/kernel' } })).toEqual(['principal_spelling']);
    expect(kernelNetworkHostProblem('acc://bvn-apollo.acme/x')).toMatch(/K-3/);
    expect(kernelNetworkHostProblem('acc://dn.acme/x')).toMatch(/K-3/);
    expect(kernelNetworkHostProblem('acc://harbor.acme/x')).toBeNull();
    const n = await buildKernelIntent({ principalOrControlUrl: 'acc://bvn-apollo.acme/kernel', evm: evmWith(), now: NOW, notAfter: NOW + 86_400, legs: [{ chainId: 84532, kernel: K1, calls: [call] }] });
    expect(ruleIds(n)).toEqual(['network_host']);
  });
  it('a header field A cannot prove', async () => {
    const i = await intentOn([11155111]);
    expect(ruleIds({ ...i, header: { ...i.header, expire: { atTime: 1 } } })).toEqual(['header_forbidden']);
  });
  it('a notAfter past now + 7 days, and too little room left to prove', async () => {
    const late = await intentOn([11155111], { notBefore: NOW + 2 * 86_400, notAfter: NOW + 8 * 86_400 });
    expect(ruleIds(late)).toEqual(['window_past_header_limit']);
    const tight = await intentOn([11155111], { notAfter: NOW + 3600 });
    expect(ruleIds(tight)).toEqual(['proving_room']);
    expect(ruleIds(tight, { ...ok, minProvingRoomS: 0 })).toEqual([]);
  });
  it('an account whose own authority is unknown, inherited, disabled or without a URL', async () => {
    const i = await intentOn([11155111]);
    expect(ruleIds(i, { now: NOW })).toEqual(['own_authority_unknown']);
    expect(ruleIds(i, { now: NOW, accountAuthorities: [] })).toEqual(['own_authority_missing']);
    expect(ruleIds(i, { now: NOW, accountAuthorities: [{ url: 'acc://harbor.acme/book', disabled: true }] })).toEqual(['own_authority_missing']);
    expect(ruleIds(i, { now: NOW, accountAuthorities: [{}] })).toEqual(['own_authority_missing']);
    expect(kernelOwnAuthorityProblem([{ url: 'acc://a.acme/book', disabled: true }, { url: 'acc://b.acme/book' }])).toBeNull();
  });
  it('checkKernelIntentForA throws KERNEL_A_REFUSED with every finding; buildKernelIntentForA returns nothing A refuses', async () => {
    const i = await intentOn([31337]);
    expect(() => checkKernelIntentForA(i, { now: NOW, accountAuthorities: [] })).toThrow(expect.objectContaining({ code: 'KERNEL_A_REFUSED' }));
    try { checkKernelIntentForA(i, { now: NOW, accountAuthorities: [] }); } catch (e) {
      expect(((e as { details: { findings: { rule: string }[] } }).details.findings).map((f) => f.rule)).toEqual(['chain_not_allowed', 'own_authority_missing']);
    }
    await expect(buildKernelIntentForA({ principalOrControlUrl: PRINCIPAL, evm: evmWith(), now: NOW, legs: [{ chainId: 31337, kernel: K1, calls: [call] }], lightClient: { accountAuthorities: OWN } }))
      .rejects.toMatchObject({ code: 'KERNEL_A_REFUSED' });
  });
});

describe('reviewKernelIntent: own_authority', () => {
  it('refuses an account that inherits, when the tool supplies its list; says nothing when it does not', async () => {
    const i = await intentOn([11155111]);
    expect(reviewKernelIntent(i, { now: NOW, accountAuthorities: [] }).filter((f) => f.rule === 'own_authority')).toMatchObject([{ level: 'refuse' }]);
    expect(reviewKernelIntent(i, { now: NOW, accountAuthorities: OWN }).some((f) => f.rule === 'own_authority')).toBe(false);
    expect(reviewKernelIntent(i, { now: NOW }).some((f) => f.rule === 'own_authority')).toBe(false);
  });
});

describe('checkKernelAuthorityOperations: no change may leave a kernel account without an own, enabled authority', () => {
  const acct = 'acc://harbor.acme/kernel';
  const one = [{ url: 'acc://harbor.acme/book' }];
  const two = [{ url: 'acc://harbor.acme/book' }, { url: 'acc://ops.acme/book' }];
  it('removing or disabling the last enabled entry is refused', () => {
    expect(() => checkKernelAuthorityOperations(acct, one, [{ type: 'remove_authority', authority_url: 'acc://harbor.acme/book', account_url: acct }])).toThrow(expect.objectContaining({ code: 'KERNEL_AUTHORITY_REFUSED' }));
    expect(() => checkKernelAuthorityOperations(acct, two, [{ type: 'disable_authority', authority_url: 'acc://harbor.acme/book', account_url: acct }, { type: 'disable_authority', authority_url: 'acc://ops.acme/book/', account_url: acct + '/' }])).toThrow(expect.objectContaining({ code: 'KERNEL_AUTHORITY_REFUSED' }));
  });
  it('removing one of two, or replacing (add then remove), passes; other accounts are not judged', () => {
    expect(checkKernelAuthorityOperations(acct, two, [{ type: 'remove_authority', authority_url: 'acc://ops.acme/book', account_url: acct }])).toEqual([{ url: 'acc://harbor.acme/book', disabled: false }]);
    expect(checkKernelAuthorityOperations(acct, one, [{ type: 'add_authority', authority_url: 'acc://new.acme/book', account_url: acct }, { type: 'remove_authority', authority_url: 'acc://harbor.acme/book', account_url: acct }])).toEqual([{ url: 'acc://new.acme/book', disabled: false }]);
    expect(checkKernelAuthorityOperations(acct, one, [{ type: 'remove_authority', authority_url: 'acc://harbor.acme/book', account_url: 'acc://harbor.acme/other' }])).toHaveLength(1);
    expect(checkKernelAuthorityOperations(acct, one, [{ type: 'remove_authority', authority_url: 'acc://harbor.acme/book' }])).toHaveLength(1);
  });
});

describe('readKernelAccountAuthorities: the own list, read only', () => {
  const answer = (account: unknown) => (async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { recordType: 'account', account } }), { status: 200 })) as unknown as typeof fetch;
  it('reads the captured k2 account: one own, enabled authority', async () => {
    const seen: string[] = [];
    const f = (async (_u: string, init: RequestInit) => { seen.push(String(init.body)); return answer(k2.accountRecord)(); }) as unknown as typeof fetch;
    const r = await readKernelAccountAuthorities(k2.account, { rpc: 'https://node.example/v3', fetch: f });
    expect(r).toEqual({ url: k2.account, type: 'dataAccount', authorities: [{ url: 'acc://zklc-kt-79009d.acme/book', disabled: false }] });
    expect(JSON.parse(seen[0]!)).toMatchObject({ method: 'query', params: { scope: k2.account } });
    expect(kernelOwnAuthorityProblem(r.authorities)).toBeNull();
  });
  it('an inherited account reads as an empty list; other records and endpoints are refused', async () => {
    const r = await readKernelAccountAuthorities(PRINCIPAL, { rpc: 'http://127.0.0.1:26660/v3', fetch: answer({ type: 'dataAccount', url: PRINCIPAL }) });
    expect(r.authorities).toEqual([]);
    await expect(readKernelAccountAuthorities(PRINCIPAL, { rpc: 'https://n.example/v3', fetch: answer({ type: 'tokenAccount', url: PRINCIPAL }) })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
    await expect(readKernelAccountAuthorities(PRINCIPAL, { rpc: 'https://n.example/v3', fetch: answer({ type: 'dataAccount', url: 'acc://other.acme/kernel' }) })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
    await expect(readKernelAccountAuthorities(PRINCIPAL, { rpc: 'http://node.example/v3', fetch: answer({}) })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
  });
});

// ── account set-up through an in-process gateway ─────────────────────────────────────────────────────────────

interface Req { method: string; path: string; body?: any }
async function gateway(handler: (e: Req) => { status?: number; body?: unknown }) {
  const seen: Req[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const entry: Req = { method: req.method ?? 'GET', path: (req.url ?? '').split('?')[0]!, body: raw ? JSON.parse(raw) : undefined };
    seen.push(entry);
    const out = handler(entry);
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const clientFor = (url: string) => new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });
const ADI = 'acc://harbor.acme';
const PAGE = `${ADI}/book/1`;
const honest = (exists: string[] = []) => (e: Req) => {
  if (e.path === '/v1/governance') {
    const op = e.body.operations[0];
    if (op.type === 'create_data_account' && exists.includes(op.account_url)) return { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } };
    return honestGovernance(op, ADI, { id: `gov-${op.type}-${op.account_url.split('/').pop()}`, publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page });
  }
  if (e.path.endsWith('/signature')) return { body: { status: 'completed', tx_hash: 'tx-' + e.path.split('/')[3] } };
  return { status: 404, body: {} };
};
/** A gateway that would create the account WITHOUT authorities (it would inherit), hashed honestly so only the content check catches it. */
const inheriting = (e: Req) => {
  const op = e.body.operations[0];
  const metadata = { type: 'ed25519', public_key: e.body.signer_public_key, signer: e.body.signer_key_page, signer_version: 1, timestamp_us: 1790000000000000 };
  const transaction = { header: { principal: ADI }, body: { type: 'createDataAccount', url: op.account_url } };
  const r = reconstructSigning(transaction, metadata);
  return { status: 201, body: { governance_op_id: 'gov-inherit', status: 'pending_signature', signing_data: { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: { ...transaction, header: { ...transaction.header, initiator: r.signatureMetadataHash } }, signature_metadata: metadata } } };
};

describe('planKernelAccounts', () => {
  it('names a book of its own as each account\'s authority, and plans a warm-up that is no kernel entry', () => {
    const p = planKernelAccounts({ identity: ADI, page: PAGE, control: 'kernel-control', controlKeys: ['21'.repeat(32), '22'.repeat(32)] });
    expect(p.book).toBe(`${ADI}/book`);
    expect(p.accounts.map((a) => [a.role, a.url, a.expected.authorities])).toEqual([['principal', `${ADI}/kernel`, [`${ADI}/book`]], ['control', `${ADI}/kernel-control`, [`${ADI}/control-book`]]]);
    expect(Buffer.from(p.accounts[0]!.warmUp!.entries[0], 'hex').toString()).toBe(KERNEL_WARM_UP_ITEM);
    expect(planKernelAccounts({ identity: ADI, page: PAGE, warmUp: false }).accounts[0]!.warmUp).toBeUndefined();
  });
  it('refuses what A could never prove or the gateway never creates', () => {
    const bad = (p: Record<string, unknown>) => expect(() => planKernelAccounts({ identity: ADI, page: PAGE, ...p })).toThrow(expect.objectContaining({ code: 'KERNEL_ACCOUNT_PLAN_INVALID' }));
    bad({ principal: 'Kernel' });
    bad({ principal: 'kernel/' });
    bad({ principal: 'a/b' });
    bad({ principal: 'acc://other.acme/kernel' });
    bad({ principal: 'book' });
    bad({ control: 'kernel' });
    bad({ identity: 'acc://Harbor.acme' });
    bad({ identity: 'acc://bvn-apollo.acme', page: 'acc://bvn-apollo.acme/book/1' });
    bad({ page: 'acc://other.acme/book/1' });
  });
});

describe('setupKernelAccounts: created with their own authority, never inherited', () => {
  it('creates the payment account, signed only after its transaction names exactly the book; then the warm-up (the control account: kernel-two-books.test.ts)', async () => {
    const key = ed25519Signer();
    const gw = await gateway(honest());
    try {
      const r = await setupKernelAccounts(clientFor(gw.url), { identity: ADI, page: PAGE, signer: key });
      expect(r).toMatchObject([{ role: 'principal', state: 'created', ownAuthority: 'own', signedBy: 'principal', createTx: 'tx-gov-create_data_account-kernel' }]);
      expect(gw.seen.filter((e) => e.path === '/v1/governance').map((e) => e.body.operations[0])).toEqual([{ type: 'create_data_account', account_url: `${ADI}/kernel` }]);
      const w = await warmUpKernelAccount(clientFor(gw.url), { identity: ADI, page: PAGE, signer: key });
      expect(w).toMatchObject({ url: `${ADI}/kernel`, signedBy: 'principal', tx: 'tx-gov-write_data-kernel' });
    } finally { gw.close(); }
  });
  it('a gateway that would create the account without authorities (inherited) gets no signature', async () => {
    const gw = await gateway((e) => (e.path === '/v1/governance' ? inheriting(e) : { status: 500 }));
    try {
      await expect(setupKernelAccounts(clientFor(gw.url), { identity: ADI, page: PAGE, signer: ed25519Signer() })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
      expect(gw.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(0);
    } finally { gw.close(); }
  });
  it('an existing account is read when a node is given: own authority accepted, inherited refused with the remedy', async () => {
    const gw = await gateway(honest([`${ADI}/kernel`]));
    // A list is asked for with a query, and has the shape of one; no entry waits.
    const node = (account: unknown) => (async (_url: unknown, init: { body: string }) => new Response(JSON.stringify({ result: JSON.parse(init.body).params?.query ? { recordType: 'range', start: 0, total: 0 } : { recordType: 'account', account } }), { status: 200 })) as unknown as typeof fetch;
    try {
      expect(await setupKernelAccounts(clientFor(gw.url), { identity: ADI, page: PAGE, signer: ed25519Signer() })).toEqual([{ role: 'principal', url: `${ADI}/kernel`, state: 'exists', ownAuthority: 'unchecked' }]);
      expect(await setupKernelAccounts(clientFor(gw.url), { identity: ADI, page: PAGE, signer: ed25519Signer(), accumulateRpc: 'https://n.example/v3', fetch: node({ type: 'dataAccount', url: `${ADI}/kernel`, authorities: [{ url: `${ADI}/book` }] }) }))
        .toEqual([{ role: 'principal', url: `${ADI}/kernel`, state: 'exists', ownAuthority: 'own' }]);
      await expect(setupKernelAccounts(clientFor(gw.url), { identity: ADI, page: PAGE, signer: ed25519Signer(), accumulateRpc: 'https://n.example/v3', fetch: node({ type: 'dataAccount', url: `${ADI}/kernel` }) }))
        .rejects.toThrow(/certen kernel own-authority <identity id> --account acc:\/\/harbor\.acme\/kernel --sign-with <key>/);
    } finally { gw.close(); }
  });
});

describe('writeKernelIntent with lightClient: A\'s refusals come before the gateway', () => {
  it('an intent A would refuse never reaches the gateway', async () => {
    const gw = await gateway(honest());
    try {
      const intent = await intentOn([31337]);
      await expect(writeKernelIntent(clientFor(gw.url), { intent, identity: ADI, page: PAGE, signer: ed25519Signer(), review: { now: NOW, accountAuthorities: OWN }, lightClient: {} }))
        .rejects.toMatchObject({ code: 'KERNEL_A_REFUSED' });
      expect(gw.seen).toHaveLength(0);
    } finally { gw.close(); }
  });
  it('an intent A accepts goes on to the review and the gateway', async () => {
    const gw = await gateway(honest());
    try {
      const intent = await intentOn([11155111]);
      const r = await writeKernelIntent(clientFor(gw.url), { intent, identity: ADI, page: PAGE, signer: ed25519Signer(), review: { now: NOW, accountAuthorities: OWN }, lightClient: {} });
      expect(r.signedBy).toBe('principal');
      expect(gw.seen.filter((e) => e.path === '/v1/governance').map((e) => e.body.operations[0].entries)).toEqual([intent.items.map((h) => h.slice(2))]);
    } finally { gw.close(); }
  });
});
