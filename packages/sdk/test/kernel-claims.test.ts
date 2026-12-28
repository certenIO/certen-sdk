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
    expect(createHash('sha256').update(at('../src/kernel/claims.ts')).digest('hex')).toBe('f1954b90a9e12853495b756c7e2e571fe1e671bb32962879fab62626c06a4a16');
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
  describe('behind an order of the legs', () => {
    const STOP = 'certen-order/1;on-failure=stop', GOON = 'certen-order/1;on-failure=continue';
    it('is one text, the order first, and each of the two is read from it', () => {
      expect([claimsText(ALL, 'stop'), claimsText(ALL, 'continue'), claimsText(ALL, null)]).toEqual([`${STOP};${TEXT}`, `${GOON};${TEXT}`, TEXT]);
      for (const order of ['stop', 'continue'] as const) {
        for (const m of [claimsMetadata(ALL, order), `0x${claimsMetadata(ALL, order)}`]) {
          expect(readClaims(m)).toEqual({ state: 'claims', claims: ALL, order, text: claimsText(ALL, order) });
          expect(kernelOrderOf(m)).toBe(order);
        }
      }
      expect(() => claimsText(ALL, 'after' as never)).toThrow(RangeError);
    });
    it.each([
      ['the claims first', `${TEXT};${STOP}`], ['no semicolon', `${STOP}${TEXT}`], ['a space after the semicolon', `${STOP}; ${TEXT}`], ['a space at the end', `${STOP};${TEXT} `], ['nothing behind it', `${STOP};`], ['a note', `${STOP};a note`],
      ['two orders', `${STOP};${GOON};${TEXT}`], ['the claims twice', `${STOP};${TEXT};${TEXT}`], ['another version of the order', `certen-order/2;on-failure=stop;${TEXT}`], ['another version of the claims', `${STOP};${TEXT.replace('/1;', '/2;')}`],
      ['another spelling of the claims', `${STOP};${TEXT.replace('":2', '": 2')}`], ['capitals', `CERTEN-ORDER/1;on-failure=stop;${TEXT}`], ['a claim that is none', `${STOP};${CLAIMS_PREFIX}{}`],
    ])('%s: neither an order, nor claims, nor "nothing"', (_n, t) => {
      expect(readClaims(hex(t)).state).toBe('unreadable');
      // Claims first are no order to a reader of the order; it is the reader of the claims that refuses them.
      if (t.startsWith(CLAIMS_PREFIX)) expect(kernelOrderOf(hex(t))).toBeNull(); else expect(() => kernelOrderOf(hex(t))).toThrow(expect.objectContaining({ code: 'KERNEL_ORDER_NOT_UNDERSTOOD' }));
    });
    it('2048 bytes are for both together', () => {
      const of = (n: number) => ({ grant: { ...ALL.grant!, grantor: `acc://${'g'.repeat(500)}` }, policyHash: H('c'), subject: { adi: `acc://${'a'.repeat(500)}`, type: 'agent' as const, keyBook: `acc://${'b'.repeat(400)}/${'k'.repeat(n)}`, id: '~'.repeat(256) } });
      const room = CLAIMS_MAX_BYTES - claimsText(of(1)).length + 1;
      expect(claimsText(of(room)).length).toBe(CLAIMS_MAX_BYTES);
      expect(() => claimsText(of(room), 'stop')).toThrow(/at most 2048/);
      expect(claimsText(of(room - STOP.length - 1), 'stop').length).toBe(CLAIMS_MAX_BYTES);
      expect(readClaims(hex(`${STOP};${claimsText(of(room))}`)).state).toBe('unreadable');
    });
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
  it('refused: claims on a payment that asked for none', async () => {
    const sd = (await answer()).body.signing_data;
    await expect(check(sd, { legs: [leg] }, null)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(/what it claims/) });
  });
  describe('with an order of the legs', () => {
    const intent = { adiUrl: ADI, ...asked, executionMode: 'sequential', legs: [leg, { ...leg, chain: 'arbitrum-sepolia' }] };
    const expires_at = new Date((Math.floor(Date.now() / 1000) + 86_400) * 1000).toISOString();
    const made = (change?: (p: Params) => void) => honestKernel({ intent, subject, expires_at }, { publicKey: PUB, ...(change ? { change } : {}) });
    const both = async (sd: unknown, i: object = intent, who: unknown = subject) =>
      checkIntentSigning(sd, { adiUrl: ADI, intent: i as never, subject: who, execution: 'kernel', signerPublicKey: PUB, signerKeyPage: KEY_PAGE, expiresAt: expires_at });
    it('signs both, and says both in words', async () => {
      const { signing_data } = (await made()).body;
      expect(Buffer.from(signing_data.transaction.header.metadata, 'hex').toString()).toMatch(/^certen-order\/1;on-failure=stop;certen-claims\/1;\{"grant"/);
      const text = (await both(signing_data)).text.join('\n');
      expect(text).toContain('the chains run one after the other');
      expect(text).toContain('Claims to be for the agent acc://agent-7.acme.');
    });
    it.each<[string, RegExp, (p: Params) => void]>([
      ['the claims are left out', /what it claims/, (p) => { delete p.claims; }], ['the order is left out', /order of the legs/, (p) => { delete p.order; }], ['another order', /order of the legs/, (p) => { p.order = 'continue'; }],
      ['another Grant behind the order', /what it claims/, (p) => { p.claims = { ...p.claims, grant: { ...p.claims!.grant!, grantHash: H('d') } }; }],
    ])('refused: %s', async (_n, says, change) => {
      await expect(both((await made(change)).body.signing_data)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', message: expect.stringMatching(says) });
    });
    it('refused: an order or claims that the request does not have', async () => {
      const { signing_data } = (await made()).body;
      await expect(both(signing_data, { ...intent, executionMode: undefined })).rejects.toMatchObject({ message: expect.stringMatching(/order of the legs/) });
      await expect(both(signing_data, { ...intent, grantRef: undefined, mandateRef: undefined, policyHash: undefined }, null)).rejects.toMatchObject({ message: expect.stringMatching(/what it claims/) });
    });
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
      // Without the claim that was meant the payment would be signed as one that claims nothing.
      const before = seen.length, { grantRef, ...rest } = asked as any, plain = { identityId: 'i', adiUrl: ADI, chain: 'base-sepolia', toAddress: TO, amount: '0.001', publicKey: PUB, sign: () => 'ff'.repeat(64), execution: 'kernel' as const };
      for (const [bad, meant] of [
        [{ ...rest, grantRef: undefined }, 'grantRef is there and undefined'], [{ subject: undefined }, 'subject is there and undefined'], [{ exceptionRequested: undefined }, 'exceptionRequested is there and undefined'],
        ...['grantref', 'grant_ref', 'grantRefs', 'GrantRef', 'grantReference', 'grantRfe', 'grant', 'gratnRef'].map((k) => [{ [k]: grantRef }, 'Is grantRef meant'] as const),
        ...[['subjcet', 'subject'], ['Subject', 'subject'], ['mandate', 'mandateRef'], ['madateRef', 'mandateRef'], ['policy_hash', 'policyHash'], ['polcyHash', 'policyHash'], ['exceptionRequest', 'exceptionRequested'], ['excepionRequested', 'exceptionRequested']].map(([k, is]) => [{ [k!]: 'x' }, `Is ${is} meant`] as const),
        [{ claims: asked }, 'The claims are subject, grantRef, mandateRef, policyHash, exceptionRequested'],
      ] as const) {
        await expect(client.execute.send({ ...plain, ...bad } as never), meant).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining(meant) });
      }
      expect(seen).toHaveLength(before);
      await client.execute.send({ ...plain, chainId: 84532, signerPublicKey: undefined, signerKeyPage: undefined, account: undefined, proofClass: undefined, idempotencyKey: undefined, additionalAuthorities: undefined, expiresAt: undefined, beforeSign: undefined, memo: undefined } as never);
      expect(seen.length).toBeGreaterThan(before);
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
  const run = (o: Partial<Parameters<typeof checkClaims>[0]> = {}, calls = [call('5000000000')]) => checkClaims({ claims, actions: actionsOfCalls(84532, account, calls), at: paid.at, grant, mandate, payer: `${grant.grantor.adi}/payments`, ...o });
  const reasons = (r: ReturnType<typeof run>) => r.results.filter((x) => x.state === 'differs').map((x) => `${x.claim} ${x.reason}`);
  it('agree, and what they cannot show is said', () => {
    const r = run();
    expect([r.verdict, r.results.map((x) => `${x.claim} ${x.state}`)]).toEqual(['agrees', ['payer agrees', 'grant agrees', 'subject agrees', 'mandate agrees', 'policyHash not_checked']]);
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
    const half = String(BigInt(most) / 2n);
    expect(reasons(run({}, [call(half), call(half)]))).toEqual([]);                       // near miss: together exactly the limit
    const differ = ['grant limit_per_transaction_exceeded', 'mandate mandate_per_payment_exceeded'];
    expect(reasons(run({}, [call(String(BigInt(most) + 1n))]))).toEqual(differ);
    expect(reasons(run({}, [call(half), call(half), call('1')]))).toEqual(differ);
    expect(reasons(run({}, [1, 2, 3, 4].map(() => call(most))))).toEqual(differ);         // each at the limit, together far above it
    const claimed = { claims: { ...claims, exception: true as const } };
    expect(reasons(run(claimed, [1, 2, 3, 4].map(() => call(most))))).toEqual([]);
    expect(reasons(run(claimed, [...[1, 2, 3, 4].map(() => call(most)), call('1')]))).toEqual(['grant limit_cumulative_exceeded', 'mandate mandate_cumulative_exceeded']);
  });
  it('an exception that the producer claims makes nothing agree: above the limit it is said to be above the limit', () => {
    const most = BigInt(grant.limits[0].perTransaction);
    const claimed = { claims: { ...claims, exception: true as const } };
    const above = run(claimed, [call(String(most + 1n))]);
    const of = (r: typeof above, claim: string) => r.results.find((x) => x.claim === claim);
    expect(above.verdict).toBe('partial');
    expect(of(above, 'grant')).toEqual({ claim: 'grant', state: 'needs_exception', reason: 'limit_per_transaction_exceeded', detail: expect.stringMatching(/exception that the producer claims/) });
    expect(of(above, 'mandate')).toMatchObject({ state: 'needs_exception', reason: 'mandate_per_payment_exceeded' });
    expect(of(above, 'exception')).toEqual({ claim: 'exception', state: 'not_checked', reason: 'no_document' });
    expect(above.notShown.at(-1)).toMatch(/exception .* ever signed/);
    // Within the limit nothing rests on it.
    const within = run(claimed, [call(String(most))]);
    expect([within.verdict, of(within, 'grant')?.state, of(within, 'exception')]).toEqual(['agrees', 'agrees', { claim: 'exception', state: 'not_checked', reason: 'not_needed' }]);
  });
  it('what is said of the subject is held to its registration and its key books, and what cannot be compared is not called agreed', () => {
    const registration = { schema: 'certen.subject/v2', adi: grant.subject.adi, version: 1, priorHash: null, type: 'agent', principal: grant.grantor, responsibleSeat: 'seat:ops', submitters: [], status: 'active', registeredAt: 1 };
    const who = (more: object, docs: object = {}) => run({ claims: { ...claims, subject: { ...claims.subject!, ...more } }, ...docs });
    const said = (r: ReturnType<typeof run>) => r.results.filter((x) => x.claim.startsWith('subject')).map((x) => `${x.claim} ${x.state} ${x.reason}`);
    const book = `${grant.subject.adi}/book`;
    expect([who({ keyBook: book, id: 'approved by harbor treasury' }).verdict, said(who({ keyBook: book, id: 'approved by harbor treasury' }))]).toEqual(['partial',
      ['subject agrees null', 'subject.keyBook not_checked not_compared', 'subject.id not_checked not_compared']]);
    expect([who({ keyBook: book }, { subjectBooks: [book], registration }).verdict, said(who({ keyBook: book }, { subjectBooks: [book], registration }))]).toEqual(['agrees', ['subject agrees null', 'subject.keyBook agrees null']]);
    expect(said(who({ keyBook: 'acc://thief.acme/book' }, { subjectBooks: [book] }))).toEqual(['subject agrees null', 'subject.keyBook differs subject_key_book_mismatch']);
    // A book of somebody else that is an authority of the subject is not the subject's own.
    expect(said(who({ keyBook: 'acc://thief.acme/book' }, { subjectBooks: [book, 'acc://thief.acme/book'] }))).toEqual(['subject agrees null', 'subject.keyBook differs subject_key_book_mismatch']);
    for (const [change, reason] of [[{ type: 'client' }, 'registration_type_mismatch'], [{ adi: 'acc://other.acme' }, 'registration_subject_mismatch'], [{ status: 'suspended' }, 'subject_not_active'],
      [{ principal: { adi: 'acc://thief.acme', keyBook: 'acc://thief.acme/book' } }, 'registration_principal_mismatch'], [{ type: 'robot' }, 'registration_malformed']] as const) {
      expect(said(who({}, { registration: { ...registration, ...change } }))).toEqual([`subject differs ${reason}`]);
    }
  });
  it('the calls of a leg as actions: coin and token of one call are two, an unknown function is raw', () => {
    expect(actionsOfCalls(1, account, [{ to: TO, value: '3', token: null, data: '0x' }, { ...call('5'), value: '2' }, { to: TO, value: '0', token: null, data: '0x12345678' }]).map((x) => [x.kind, x.beneficiary, x.asset, x.amount])).toEqual([
      ['native.transfer', TO, 'native', '3'], ['native.transfer', token, 'native', '2'], ['erc20.transfer', payee, token, '5'], ['raw', TO, 'native', '0']]);
  });
  it('a Grant from somebody who has no say over the payer proves nothing', () => {
    const payer = (o: Parameters<typeof run>[0]) => { const x = run(o); return [x.verdict, x.results.filter((y) => y.claim === 'payer').map((y) => `${y.state} ${y.reason}`)[0]]; };
    const { keyBook } = grant.grantor;
    expect(payer({ payer: 'acc://victim.acme/payments' })).toEqual(['differs', 'differs grant_payer_not_agent_subject']);
    expect(payer({ payer: `${grant.grantor.adi}x/payments` })).toEqual(['differs', 'differs grant_payer_not_agent_subject']);
    expect(payer({ payer: undefined })).toEqual(['partial', 'not_checked no_payer']);
    expect(payer({ payer: 'harbor' })).toEqual(['partial', 'not_checked payer_malformed']);
    // The agent pays from an account of its own: the grantor has to be an authority of it.
    const own = { payer: `${grant.subject.adi}/payments` };
    expect(payer(own)).toEqual(['partial', 'not_checked not_compared']);
    expect(payer({ ...own, payerBooks: [`${grant.subject.adi}/book`] })).toEqual(['differs', 'differs grantor_not_overseer_of_payer']);
    expect(payer({ ...own, payerBooks: [`${grant.subject.adi}/book`, keyBook.toUpperCase()] })).toEqual(['agrees', 'agrees null']);
    // A merchant that a Grant names is no payer of it.
    const shop = { ...grant, subject: { ...grant.subject, type: 'merchant' } };
    expect(payer({ ...own, payerBooks: [keyBook], mandate: undefined, grant: shop, claims: { grant: { ...claims.grant!, grantHash: hashGrant(shop) } } })).toEqual(['differs', 'differs grant_payer_not_agent_subject']);
  });
  it('the name of the grantor, and the principal of the mandate, are the Grant\'s', () => {
    expect(reasons(run({ claims: { ...claims, grant: { ...claims.grant!, grantor: 'acc://stranger.acme' } } }))).toEqual(['grant grant_names_differ']);
    const other = { ...mandate, principal: { adi: 'acc://stranger.acme', keyBook: 'acc://stranger.acme/book' } };
    expect(reasons(run({ mandate: other, claims: { ...claims, mandate: { ...claims.mandate!, mandateHash: mandateHash(other) } } }))).toEqual(['mandate mandate_principal_not_grantor']);
  });
  it('of a file, only when its verdict holds and its payment is shown to be signed', () => {
    const v = { verdict: 'verified', intentProven: true, account: `${grant.grantor.adi}/payments`, actionKey: { chainId: '84532', kernel: account, legIndex: 0 }, instruction: { calls: [call('5')], legCount: 1 }, claims: { state: 'claims', claims } };
    const docs = { at: paid.at, grant, mandate };
    expect(checkClaimsOfFile(v, docs)?.verdict).toBe('agrees');
    expect(checkClaimsOfFile({ ...v, account: 'acc://victim.acme/payments' }, { ...docs, payer: `${grant.grantor.adi}/payments` } as never)?.verdict).toBe('differs');       // the file says who paid, nobody else
    expect(checkClaimsOfFile({ ...v, account: null }, docs)?.verdict).toBe('partial');
    for (const o of [{ verdict: 'refused' }, { verdict: 'unverifiable' }, { intentProven: false }, { intentProven: null }, { instruction: null }, { claims: { state: 'unreadable' } }, { claims: null }]) expect(checkClaimsOfFile({ ...v, ...o } as never, docs)).toBeNull();
    // A file holds one leg. The others can be above the limits, or outside the Grant, and nobody saw them.
    const two = checkClaimsOfFile({ ...v, actionKey: { ...v.actionKey, legIndex: 1 }, instruction: { ...v.instruction, legCount: 3 } }, docs)!;
    expect([two.verdict, two.legs]).toEqual(['partial', { seen: [1], of: 3 }]);
    expect(two.notShown.join(' ')).toMatch(/only leg 1 .*of 3 .*others were not seen/);
    expect(two.results.find((x) => x.claim === 'grant')?.state).toBe('agrees');
    expect(two.notShown.join(' ')).not.toMatch(/This payment alone/);
    const unknown = checkClaimsOfFile({ ...v, instruction: { calls: v.instruction.calls } }, docs)!;
    expect([unknown.verdict, unknown.legs]).toEqual(['partial', { seen: [0], of: null }]);
    expect(checkClaimsOfFile(v, docs)?.legs).toEqual({ seen: [0], of: 1 });
    const over = checkClaimsOfFile({ ...v, instruction: { calls: [call('5', TO)], legCount: 2 } }, docs)!;
    expect(over.verdict).toBe('differs');
  });
});
