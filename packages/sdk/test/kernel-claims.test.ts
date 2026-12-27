/**
 * VF-26: a kernel payment says under which Grant, for which subject, by which mandate and after which policy it was made. The claims are the header's metadata,
 * so they are signed with the payment; the SDK signs exactly what it asked for, shows it in words, and holds it to the documents afterwards. FICTIONAL parties.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { encodeCall } from '@certen.io/proof-verify';
import {
  CLAIMS_MAX_BYTES, CLAIMS_PREFIX, CertenClient, checkCosigning, checkIntentSigning, claimsMetadata, claimsOfRequest, claimsProblem, claimsText, claimsWords, kernelOrderOf, readClaims,
  type KernelClaims,
} from '../src/index.js';
import { actionsOfCalls, checkClaims, checkClaimsOfFile } from '../src/verify.js';
import { mandateHash } from '../src/agent/mandate.js';
import { hashGrant } from '../src/core/hashes.js';
import { KEY_PAGE } from './helpers/honest-gateway.js';
import { ADI, KERNEL, honestKernel, type Params } from './helpers/honest-kernel.js';
import { SECOND, cosignData, payment } from './helpers/kernel-pending.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const H = (c: string) => `0x${c.repeat(64)}`;
const ALL: KernelClaims = {
  grant: { grantor: 'acc://harbor.acme', grantId: 'g1', version: 2, grantHash: H('a') }, subject: { adi: 'acc://agent-7.acme', type: 'agent' },
  mandate: { mandateId: 'm1', version: 1, mandateHash: H('b') }, policyHash: H('c'),
};
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const TEXT = `certen-claims/1;{"grant":{"grantHash":"${H('a')}","grantId":"g1","grantor":"acc://harbor.acme","version":2},"mandate":{"mandateHash":"${H('b')}","mandateId":"m1","version":1},`
  + `"policyHash":"${H('c')}","subject":{"adi":"acc://agent-7.acme","type":"agent"}}`;

describe('the text', () => {
  it('is the same file in the verifier, and the one that the gateway and the signer pin', () => {
    const at = (p: string) => readFileSync(new URL(p, import.meta.url));
    expect(at('../src/kernel/claims.ts').equals(at('../../verify/src/claims.ts'))).toBe(true);
    expect(createHash('sha256').update(at('../src/kernel/claims.ts')).digest('hex')).toBe('22829dee42808a4fcb86e4fe49019383b94e61f0dc2739a0d745eb6506d2ff45');
  });
  it('is one for one set of claims, whatever the order of the members, and is read back', () => {
    expect(claimsText(ALL)).toBe(TEXT);
    expect(claimsText(Object.fromEntries(Object.entries(ALL).reverse()) as KernelClaims)).toBe(TEXT);
    for (const m of [claimsMetadata(ALL), `0x${claimsMetadata(ALL)}`, claimsMetadata(ALL).toUpperCase()]) expect(readClaims(m)).toEqual({ state: 'claims', claims: ALL, text: TEXT });
  });
  it('a header without it claims nothing; to a reader of the order it is no order, and an order is no claim', () => {
    for (const m of [undefined, null, '', '0x', hex('a note'), hex('certen-order/1;on-failure=stop'), hex('certen'), hex(' certen-claims/1;{}')]) expect(readClaims(m)).toEqual({ state: 'none' });
    expect(kernelOrderOf(claimsMetadata(ALL))).toBeNull();
  });
  it.each([
    ['another version', TEXT.replace('/1;', '/2;')], ['capitals', TEXT.replace('certen', 'CERTEN')], ['the name alone', 'certen-claims'], ['a space at the end', `${TEXT} `], ['a space inside', TEXT.replace('":2', '": 2')],
    ['members in another order', TEXT.replace(/^(.*;)\{(.*),("policyHash":"[^"]*")/, '$1{$3,$2')], ['a member twice', TEXT.replace('"version":2', '"version":1,"version":2')], ['an escape for a plain letter', TEXT.replace('"g1"', '"\\u0067' + '1"')],
    ['a member that means nothing', TEXT.replace(/\}$/, ',"x":1}')], ['2.0 for 2', TEXT.replace(':2}', ':2.0}')], ['no claim', `${CLAIMS_PREFIX}{}`], ['a list', `${CLAIMS_PREFIX}[]`], ['no JSON', CLAIMS_PREFIX],
    ['a subject without its Grant', TEXT.replace(/"grant":\{[^}]*\},/, '')], ['__proto__', `${CLAIMS_PREFIX}{"__proto__":{"grant":1}}`],
  ])('never taken for "no claims": %s', (_n, t) => {
    expect(t).not.toBe(TEXT);
    expect(readClaims(hex(t)).state).toBe('unreadable');
  });
  it('nor bytes that are no text, metadata that is no hex, or a text that is too long', () => {
    expect([`${hex(TEXT)}ff`, 'zz', 7, `${hex(CLAIMS_PREFIX)}${'20'.repeat(CLAIMS_MAX_BYTES)}`].map((m) => readClaims(m).state)).toEqual(['unreadable', 'unreadable', 'unreadable', 'unreadable']);
  });
  it.each<[string, unknown]>([
    ['a hash in capitals', { grant: { ...ALL.grant, grantHash: H('A') } }], ['a version that is a text', { grant: { ...ALL.grant, version: '2' } }], ['version 0', { grant: { ...ALL.grant, version: 0 } }],
    ['a mandate without a subject', { grant: ALL.grant, mandate: ALL.mandate }], ['an exception to nothing', { policyHash: H('c'), exception: true }], ['exception false', { grant: ALL.grant, exception: false }],
    ['a type nobody knows', { grant: ALL.grant, subject: { adi: 'acc://a.acme', type: 'person' } }], ['an account for an ADI', { grant: ALL.grant, subject: { adi: 'acc://a.acme/x', type: 'agent' } }],
    ['a reference with a line end', { grant: ALL.grant, subject: { ...ALL.subject, id: 'a\nb' } }], ['a member more', { grant: { ...ALL.grant, note: 'x' } }], ['nothing', {}], ['a member of the prototype', { toString: 1 }],
  ])('is not written: %s', (_n, c) => {
    expect(claimsProblem(c)).toBeTypeOf('string');
    expect(() => claimsText(c as KernelClaims)).toThrow(RangeError);
  });
  it('near misses are written: a Grant alone, a policy alone, a reference and a key book, an exception', () => {
    const more = [{ grant: ALL.grant }, { policyHash: H('c') }, { grant: ALL.grant, exception: true }, { grant: ALL.grant, subject: { ...ALL.subject, id: 'order "7" \\ x', keyBook: 'acc://agent-7.acme/book' } }] as KernelClaims[];
    for (const c of more) expect(readClaims(claimsMetadata(c))).toMatchObject({ state: 'claims', claims: c });
    for (const line of more.flatMap(claimsWords)) expect(line).toMatch(/^[ -~]+$/);
  });
  it('the request in the words of the API becomes these claims; the Grant is the payer\'s unless a grantor is named', () => {
    const intent = { legs: [], grantRef: { grantId: 'g1', version: 2, grantHash: H('a') }, mandateRef: ALL.mandate, policyHash: H('c') };
    expect(claimsOfRequest('acc://Harbor.acme/', intent, { adi: 'acc://Agent-7.acme', type: 'agent' })).toEqual(ALL);
    const other = claimsOfRequest('acc://payer.acme', intent, { adi: 'acc://agent-7.acme', type: 'agent', grantor: { adi: 'acc://harbor.acme', key_book: 'acc://harbor.acme/book' }, key_book: 'acc://agent-7.acme/book', id: '7' });
    expect(other).toEqual({ ...ALL, subject: { ...ALL.subject, keyBook: 'acc://agent-7.acme/book', id: '7' } });
    expect([claimsOfRequest(ADI, { legs: [] }), claimsOfRequest(ADI, { exceptionRequested: false, policyHash: null }, null)]).toEqual([null, null]);
    for (const [i, s] of [[{ legs: [] }, { adi: 'acc://a.acme', type: 'agent' }], [intent, 'acc://a.acme'], [intent, { adi: 'acc://a.acme' }], [intent, { adi: 'acc://a.acme', type: 'agent', grantor: {} }], [{ grantRef: 'g1' }, undefined], [{ mandateRef: ALL.mandate }, undefined]] as const) {
      expect(() => claimsOfRequest(ADI, i, s)).toThrow(RangeError);
    }
  });
});

const PUB = '11'.repeat(32);
const TO = `0x${'22'.repeat(20)}`;
const asked = { grantRef: { grantId: 'g1', version: 2, grantHash: H('a') }, mandateRef: ALL.mandate!, policyHash: H('c') };
const subject = { adi: 'acc://agent-7.acme', type: 'agent' as const };
const leg = { chain: 'base-sepolia', toAddress: TO, amount: '0.001' };

describe('nothing is signed but the claims that were asked for', () => {
  const answer = (o: { change?: (p: Params) => void } = {}) => honestKernel({ intent: { adiUrl: ADI, legs: [leg], ...asked }, subject }, { publicKey: PUB, ...o });
  const check = async (sd: unknown, intent: object = { legs: [leg], ...asked }, who: unknown = subject) =>
    checkIntentSigning(sd, { adiUrl: ADI, intent: intent as never, subject: who, execution: 'kernel', signerPublicKey: PUB, signerKeyPage: KEY_PAGE });
  it('signs them, and says them in words that promise nothing', async () => {
    const s = await check((await answer()).body.signing_data);
    const text = s.text.join('\n');
    expect(text).toContain(`Claims the Grant g1, version 2, of ${ADI} (${H('a')}).`);
    expect(text).toContain('Claims to be for the agent acc://agent-7.acme.');
    expect(text).toContain('Claims the mandate m1, version 1');
    expect(text).toMatch(/a kernel does not check what a payment claims/);
  });
  it.each<[string, (p: Params) => void]>([
    ['left out', (p) => { delete p.claims; }], ['another Grant', (p) => { p.claims = { ...p.claims, grant: { ...p.claims!.grant!, grantHash: H('d') } }; }], ['another subject', (p) => { p.claims = { ...p.claims, subject: { adi: 'acc://thief.acme', type: 'agent' } }; }],
    ['an exception that nobody asked for', (p) => { p.claims = { ...p.claims, exception: true }; }], ['a note in their place', (p) => { delete p.claims; p.metadata = `0x${hex('a note')}`; }],
  ])('refused: %s', async (_n, change) => {
    await expect(check((await answer({ change })).body.signing_data)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/what it claims/) });
  });
  it('refused: claims on a payment that asked for none, and an order beside claims', async () => {
    const sd = (await answer()).body.signing_data;
    await expect(check(sd, { legs: [leg] }, null)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/what it claims/) });
    const two = { ...asked, executionMode: 'sequential', legs: [leg, { ...leg, chain: 'arbitrum-sepolia' }] };
    await expect(check(sd, two)).rejects.toMatchObject({ code: 'SIGNING_EXPECTATION_UNAVAILABLE', message: expect.stringMatching(/order cannot carry claims/) });
  });
  it('two chains without an order carry them', async () => {
    const intent = { adiUrl: ADI, ...asked, legs: [leg, { ...leg, chain: 'arbitrum-sepolia' }] };
    const a = await honestKernel({ intent, subject }, { publicKey: PUB });
    expect((await check(a.body.signing_data, intent)).text.join('\n')).toContain('Claims the Grant g1');
  });
  it('the SDK sends them where the API takes them, and an action without a kernel account does not drop them', async () => {
    const seen: any[] = [];
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : undefined;
      seen.push({ path: req.url, body });
      const out = req.url === '/v1/transaction' ? await honestKernel(body, { publicKey: PUB }) : { status: 200, body: { status: 'submitted' } };
      res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
      const send = { identityId: 'i', adiUrl: ADI, chain: 'base-sepolia', toAddress: TO, amount: '0.001', publicKey: PUB, sign: () => 'ff'.repeat(64), subject, ...asked, exceptionRequested: true };
      const { signing } = await client.execute.send({ ...send, execution: 'kernel' });
      expect(signing.text.join('\n')).toContain('needs a signed exception');
      expect(seen[0].body).toMatchObject({ execution: 'kernel', subject, intent: { ...asked, exceptionRequested: true } });
      expect(seen[1].path).toMatch(/signature$/);
      await expect(client.execute.send({ ...send, fromAddress: KERNEL })).rejects.toThrow(/subject goes with a payment from a kernel account/);
      await client.transaction.create({ identityId: 'i', execution: 'kernel', intent: { adiUrl: ADI, legs: [leg], ...asked }, subject });
      expect(seen.at(-1).body.subject).toEqual(subject);
    } finally { server.close(); }
  });
});

describe('a further signer', () => {
  const vote = (tx: Awaited<ReturnType<typeof payment>>, v: 'approve' | 'reject') => checkCosigning(cosignData(tx, v, SECOND.page), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: v });
  const withMetadata = async (m: string) => {
    const tx = await payment();
    const transaction = { ...tx.transaction, header: { ...tx.transaction.header, metadata: m } };
    return { transaction, txid: cosignData({ transaction } as never, 'approve').transaction_hash } as typeof tx;
  };
  it('reads the claims before a yes', async () => {
    expect((await vote(await withMetadata(claimsMetadata(ALL)), 'approve')).text.join('\n')).toContain('Claims the mandate m1');
  });
  it('gives no yes to claims that cannot be read; a no passes and says why', async () => {
    const tx = await withMetadata(hex(`${TEXT} `));
    await expect(vote(tx, 'approve')).rejects.toMatchObject({ message: expect.stringMatching(/begins with certen-claims/) });
    expect((await vote(tx, 'reject')).text.join('\n')).toMatch(/begins with certen-claims/);
    expect((await vote(await withMetadata(hex('a note')), 'approve')).kind).toBe('kernel payment');
  });
});

describe('afterwards, with the documents', () => {
  const vector = (f: string, id: string) => JSON.parse(readFileSync(new URL(`./fixtures/certen-vectors/${f}.json`, import.meta.url), 'utf8')).cases.find((x: any) => x.id === id).input;
  const grant = JSON.parse(vector('agent-grant', 'ag-00').text);
  const { mandate, payment: paid } = vector('agent-mandate', 'md-01');
  const [account, token, payee] = [grant.scope.accounts[0].address, grant.scope.assets[0].token, paid.beneficiary.address];
  const claims: KernelClaims = {
    grant: { grantor: grant.grantor.adi, grantId: grant.grantId, version: 1, grantHash: hashGrant(grant) }, subject: { adi: grant.subject.adi, type: 'agent' },
    mandate: { mandateId: mandate.mandateId, version: 1, mandateHash: mandateHash(mandate) }, policyHash: H('c'),
  };
  const call = (amount: string, to = payee) => ({ to: token, value: '0', token: { function: 'transfer', to, amount }, data: encodeCall('transfer(address,uint256)', [to, amount]) });
  const run = (o: Partial<Parameters<typeof checkClaims>[0]> = {}, calls = [call('5000000000')]) => checkClaims({ claims, actions: actionsOfCalls(84532, account, calls), at: paid.at, grant, mandate, ...o });
  const reasons = (r: ReturnType<typeof run>) => r.results.filter((x) => x.state === 'differs').map((x) => `${x.claim} ${x.reason}`);
  it('agree, and what they cannot show is said', () => {
    const r = run();
    expect([r.verdict, r.results.map((x) => `${x.claim} ${x.state}`)]).toEqual(['agrees', ['grant agrees', 'subject agrees', 'mandate agrees', 'policyHash not_checked']]);
    expect(r.notShown.join(' ')).toMatch(/newest versions.*Who approved.*What else was spent/);
  });
  it('without a document it is not checked, and that is never "agrees"', () => {
    expect([run({ mandate: undefined }).verdict, run({ grant: undefined }).verdict, run({ claims: { policyHash: H('c') } }).verdict]).toEqual(['partial', 'partial', 'partial']);
  });
  it('differ by name', () => {
    expect(reasons(run({ grant: { ...grant, issuedAt: grant.issuedAt + 1 } }))).toEqual(['grant grant_hash_mismatch']);
    expect(reasons(run({ claims: { ...claims, grant: { ...claims.grant!, version: 2 } } }))).toEqual(['grant grant_names_differ']);
    expect(reasons(run({ claims: { ...claims, subject: { adi: 'acc://thief.acme', type: 'agent' } } }))).toEqual(['subject grant_subject_mismatch']);
    expect(reasons(run({ mandate: { ...mandate, issuedAt: 1 } }))).toEqual(['mandate mandate_hash_mismatch']);
    expect(reasons(run({ at: grant.validity.notAfter }))).toEqual(['grant grant_expired', 'mandate mandate_expired']);
    expect(reasons(run({ at: grant.validity.notAfter - 1 }))).toEqual([]);
    expect(reasons(run({}, [call('5', TO)]))).toEqual(['grant beneficiary_not_in_scope', 'mandate mandate_beneficiary_not_listed']);
    expect(reasons(run({}, []))).toEqual(['grant no_action', 'mandate no_action']);
  });
  it('several calls of one payment add up; one above the limit for one payment needs the exception that it names', () => {
    const [most, all] = [grant.limits[0].perTransaction, grant.limits[0].cumulative.amount];
    expect(BigInt(all) / BigInt(most)).toBe(4n);
    expect(reasons(run({}, [1, 2, 3, 4].map(() => call(most))))).toEqual([]);
    expect(reasons(run({}, [...[1, 2, 3, 4].map(() => call(most)), call('1')]))).toEqual(['grant limit_cumulative_exceeded', 'mandate mandate_cumulative_exceeded']);
    const above = [call(String(BigInt(most) + 1n))];
    expect(reasons(run({}, above))).toEqual(['grant limit_per_transaction_exceeded', 'mandate mandate_per_payment_exceeded']);
    const lifted = run({ claims: { ...claims, exception: true } }, above);
    expect([lifted.verdict, lifted.notShown.at(-1)]).toEqual(['agrees', expect.stringMatching(/exception .* ever signed/)]);
  });
  it('the calls of a leg as actions: coin and token of one call are two, an unknown function is raw', () => {
    expect(actionsOfCalls(1, account, [{ to: TO, value: '3', token: null, data: '0x' }, { ...call('5'), value: '2' }, { to: TO, value: '0', token: null, data: '0x12345678' }]).map((x) => [x.kind, x.beneficiary, x.asset, x.amount])).toEqual([
      ['native.transfer', TO, 'native', '3'], ['native.transfer', token, 'native', '2'], ['erc20.transfer', payee, token, '5'], ['raw', TO, 'native', '0']]);
  });
  it('of a file, only when its verdict holds and its payment is shown to be signed', () => {
    const v = { verdict: 'verified', intentProven: true, actionKey: { chainId: '84532', kernel: account }, instruction: { calls: [call('5')] }, claims: { state: 'claims', claims } };
    const docs = { at: paid.at, grant, mandate };
    expect(checkClaimsOfFile(v, docs)?.verdict).toBe('agrees');
    for (const o of [{ verdict: 'refused' }, { verdict: 'unverifiable' }, { intentProven: false }, { intentProven: null }, { instruction: null }, { claims: { state: 'unreadable' } }, { claims: null }]) expect(checkClaimsOfFile({ ...v, ...o } as never, docs)).toBeNull();
  });
});
