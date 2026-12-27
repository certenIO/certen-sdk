/**
 * AGT-3: revoke (Grant superseded with an empty validity; the agent's key removed by the owner's page), cancel by reject vote, and replace.
 * Every signature is checked against what was asked before it exists; every revoke or cancel result carries the DEC-2 statement:
 * before final approval a reject vote or key removal stops the action; after certification exposure is limited to the exact approved
 * action inside its window; there is no on-chain cancel. FICTIONAL parties and throwaway keys.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { CertenClient, ed25519Signer, coreVerdict, agentKeyRemoval, cancelByRejectVote, entryHash, planReplacement, replaceAgent, reviewReplacement, reviewRevocation, revocationOf, revokeAgentKey, revokeGrant, revokeSeatRecord, EXPOSURE_WINDOW_STATEMENT, SEAT_RECORD_ROUTE, SEAT_RECORD_STATEMENT } from '../src/index.js';
import { hashGrant } from '../src/core/hashes.js';
import { honestCosign, honestGovernance } from './helpers/honest-gateway.js';
import { PrincipalLedger } from './helpers/principal-ledger.js';
import { reconstructSigning } from '@certen.io/proof-verify';

// The fixture's Grant ran from one fixed day to another: the tests live inside it.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: (grant.validity.notBefore + 60) * 1000 }); });
afterAll(() => { vi.useRealTimers(); });

/** An honest answer for an updateKeyPage on the agent's page carrying exactly `operation` (hashed honestly: only the content check can catch a change). */
function keyPageAnswer(e: { body: any }, operation: unknown[]) {
  const metadata = { type: 'ed25519', public_key: e.body.signer_public_key, signer: e.body.signer_key_page, signer_version: 1, timestamp_us: 1790000000000000 };
  const transaction = { header: { principal: e.body.key_page_url }, body: { type: 'updateKeyPage', operation } };
  const r = reconstructSigning(transaction, metadata);
  return { status: 201, body: { governance_op_id: 'gov-kp', status: 'pending_signature', signing_data: { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: { ...transaction, header: { ...transaction.header, initiator: r.signatureMetadataHash } }, signature_metadata: metadata } } };
}

/**
 * A MODEL of Accumulate's readiness rule (v1.4.6 internal/core/execute/v2/block/transaction.go:207-224): a transaction is ready only when
 * every authority of its principal has voted, a DISABLED authority skipped unless the transaction type requires authorization
 * (protocol/access_control.go:10-16: UpdateAccountAuth). Not Accumulate itself: it shows what the source lines say for these cases.
 */
function ready(authorities: Array<{ url: string; disabled: boolean }>, voted: string[], txType: 'updateKeyPage' | 'updateAccountAuth'): boolean {
  const ignoreDisabled = txType === 'updateAccountAuth';
  return authorities.every((a) => (a.disabled && !ignoreDisabled) || voted.includes(a.url));
}
import golden from './fixtures/certen-vectors/principal-entries.golden.json' with { type: 'json' };

interface Req { method: string; path: string; body?: any }
async function gateway(handler: (e: Req) => { status?: number; body?: unknown }) {
  const seen: Req[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const e: Req = { method: req.method ?? 'GET', path: (req.url ?? '').split('?')[0], body: raw ? JSON.parse(raw) : undefined };
    seen.push(e);
    const out = handler(e);
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const clientFor = (url: string) => new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });
const PRINCIPAL = 'acc://harbor-mfg.acme';
const PAGE = `${PRINCIPAL}/book/1`;
const AGENT = 'acc://agent-7.harbor-mfg.acme';
const AGENT_PAGE = `${AGENT}/book/1`;
const WHO = { seat: 'seat:harbor-supervisor', reason: 'Agent compromised in the lab drill; revoking it.' };
const grant = golden.cases.find((c: any) => c.kind === 'grant')!.document as Record<string, any>;
const registration = golden.cases.find((c: any) => c.kind === 'registration')!.document as Record<string, any>;
/** The next version of the old agent's registration, which retires it. */
const RETIRED = { ...registration, version: 2, priorHash: entryHash('registration', registration), status: 'retired' };
/** Accumulate, where the old agent is registered. */
let ledger: PrincipalLedger;
beforeEach(async () => { ledger = await new PrincipalLedger().start(); ledger.write(`${PRINCIPAL}/certen-subjects`, registration); });
afterEach(() => { ledger.stop(); });
const signatures = (seen: Req[]) => seen.filter((e) => e.path.endsWith('/signature'));

describe('revoke: the Grant superseded with an empty validity', () => {
  it('revocationOf: version + 1, prior hash = the head\'s core hash, an empty validity; the core accepts it', () => {
    const r = revocationOf(grant, 1793060000) as any;
    expect([r.version, r.priorHash, r.validity.notAfter - r.validity.notBefore]).toEqual([grant.version + 1, hashGrant(grant), 0]);
    expect(coreVerdict('grant', r)).toBeNull();
  });
  it('revokeGrant writes it through issueGrant (exact bytes, the principal\'s page) and states the exposure window', async () => {
    const gw = await gateway((e) => e.path === '/v1/governance'
      ? (e.body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } } : honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page }))
      : { body: { status: 'completed', tx_hash: 'tx-rev' } });
    try {
      const r = await revokeGrant(clientFor(gw.url), { principal: PRINCIPAL, page: PAGE, head: grant, issuedAt: 1793060000, signer: ed25519Signer(), ...WHO });
      expect(r).toMatchObject({ seat: WHO.seat, exposureWindow: EXPOSURE_WINDOW_STATEMENT });
      expect(JSON.parse(r.entry.texts[0]).validity).toEqual({ notBefore: grant.validity.notBefore, notAfter: grant.validity.notBefore });
      expect(signatures(gw.seen)).toHaveLength(1);
    } finally { gw.close(); }
  });
});

describe('revoke: the owner removes the agent\'s key (the existing governance remove_key, signed by the owner\'s page)', () => {
  it('AGT-F32: the op is exactly [add the owner-held revocation key, remove the agent key] on the agent\'s page, signed by the owner\'s page; the rebuilt transaction is checked', async () => {
    const key = ed25519Signer();
    const gw = await gateway((e) => e.path === '/v1/governance'
      ? keyPageAnswer(e, [{ type: 'add', entry: { keyHash: 'e'.repeat(64) } }, { type: 'remove', entry: { keyHash: 'c'.repeat(64) } }])
      : { body: { status: 'pending_signatures', tx_hash: 'tx-rm' } });
    try {
      const r = await revokeAgentKey(clientFor(gw.url), { principal: PRINCIPAL, page: PAGE, agentPage: AGENT_PAGE, keyHash: 'c'.repeat(64), revocationKeyHash: 'e'.repeat(64), signer: key, ...WHO });
      const create = gw.seen.find((e) => e.path === '/v1/governance')!;
      expect(create.body).toEqual({ identity: PRINCIPAL, operations: [{ type: 'add_key', public_key_hash: 'e'.repeat(64) }, { type: 'remove_key', public_key_hash: 'c'.repeat(64) }], key_page_url: AGENT_PAGE, signer_key_page: PAGE, signer_public_key: key.publicKey });
      expect(signatures(gw.seen)).toHaveLength(1);
      expect(r).toMatchObject({ agentPage: AGENT_PAGE, txHash: 'tx-rm', exposureWindow: EXPOSURE_WINDOW_STATEMENT });
    } finally { gw.close(); }
  });
  it('a gateway that returns the remove alone, or the two in the other order, gets no signature; the revocation key must differ from the agent key', async () => {
    for (const ops of [[{ type: 'remove', entry: { keyHash: 'c'.repeat(64) } }], [{ type: 'remove', entry: { keyHash: 'c'.repeat(64) } }, { type: 'add', entry: { keyHash: 'e'.repeat(64) } }]]) {
      const gw = await gateway((e) => e.path === '/v1/governance' ? keyPageAnswer(e, ops) : { body: {} });
      try {
        await expect(revokeAgentKey(clientFor(gw.url), { principal: PRINCIPAL, page: PAGE, agentPage: AGENT_PAGE, keyHash: 'c'.repeat(64), revocationKeyHash: 'e'.repeat(64), signer: ed25519Signer(), ...WHO })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
        expect(signatures(gw.seen)).toHaveLength(0);
      } finally { gw.close(); }
    }
    expect(() => agentKeyRemoval('c'.repeat(64), 'c'.repeat(64))).toThrow(expect.objectContaining({ code: 'INTERVENTION_MALFORMED' }));
    const gw = await gateway(() => ({ body: {} }));
    try {
      expect(signatures(gw.seen)).toHaveLength(0);
    } finally { gw.close(); }
  });
});

describe('AGT-F28: the owner alone completes the revocation once the agent\'s book is disabled (a model of transaction.go:207-224)', () => {
  const OWNER_BOOK = `${PRINCIPAL}/book`;
  const AGENT_BOOK = `${AGENT}/book`;
  it('before the disable the owner\'s updateKeyPage waits for the agent; after it the owner alone is enough; the agent alone never is; changing the authority set needs both', () => {
    const before = [{ url: AGENT_BOOK, disabled: false }, { url: OWNER_BOOK, disabled: false }];
    const after = [{ url: AGENT_BOOK, disabled: true }, { url: OWNER_BOOK, disabled: false }];
    expect(ready(before, [OWNER_BOOK], 'updateKeyPage')).toBe(false); // the agent could block its own revocation
    expect(ready(after, [OWNER_BOOK], 'updateKeyPage')).toBe(true);
    expect(ready(after, [AGENT_BOOK], 'updateKeyPage')).toBe(false);
    expect(ready(after, [OWNER_BOOK], 'updateAccountAuth')).toBe(false); // re-enabling, or any authority change, needs both books
    expect(ready(after, [OWNER_BOOK, AGENT_BOOK], 'updateAccountAuth')).toBe(true);
  });
});

describe('cancel by reject vote', () => {
  const real = JSON.parse(readFileSync(new URL('../../verify/test/fixtures/signing-vectors.json', import.meta.url), 'utf8')).vectors.find((v: any) => v.label === 'four-leg');
  const officer = `${PRINCIPAL}/officers/1`;
  it('opens a REJECT sign request on the pending transaction, checks the rebuilt signing data (transaction, vote reject, signer), signs, and states the exposure window', async () => {
    const key = ed25519Signer();
    const gw = await gateway((e) => e.path === '/v1/sign' ? honestCosign(real, { publicKey: key.publicKey, signer: officer, vote: 'reject' }) : { body: { status: 'submitted' } });
    try {
      const r = await cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, subject: AGENT, txHash: real.txid, signerUrl: officer, signer: key, ...WHO });
      expect(gw.seen[0]!.body).toMatchObject({ type: 'pending_tx', vote: 'reject' });
      expect(JSON.stringify(gw.seen[0]!.body)).toContain(key.publicKey);
      expect(signatures(gw.seen)).toHaveLength(1);
      expect(r).toMatchObject({ vote: 'reject', txHash: String(real.txid).match(/[0-9a-f]{64}/)![0], exposureWindow: EXPOSURE_WINDOW_STATEMENT });
    } finally { gw.close(); }
  });
  it('signing data whose vote is accept (not reject) gets no signature', async () => {
    const key = ed25519Signer();
    const gw = await gateway((e) => e.path === '/v1/sign' ? honestCosign(real, { publicKey: key.publicKey, signer: officer }) : { body: {} });
    try {
      await expect(cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, subject: AGENT, txHash: real.txid, signerUrl: officer, signer: key, ...WHO })).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
      expect(signatures(gw.seen)).toHaveLength(0);
    } finally { gw.close(); }
  });
});

describe('replace, and the person-held act', () => {
  it('replace retires the old registration, registers the new agent and issues its own Grant (three writes, each judged by the core)', async () => {
    const gw = await gateway((e) => e.path === '/v1/governance'
      ? (e.body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } } : honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page }))
      : { body: { status: 'completed' } });
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    try {
      const r = await replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url,
        principal: PRINCIPAL, page: PAGE, signer: ed25519Signer(), ...WHO,
        retiredRegistration: RETIRED,
        newRegistration: { ...registration, adi: NEW },
        newGrant: { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW } },
      });
      expect([r.retired.entry.account, r.registered.entry.account, r.grant.entry.account]).toEqual([`${PRINCIPAL}/certen-subjects`, `${PRINCIPAL}/certen-subjects`, `${PRINCIPAL}/certen-grants`]);
      expect(r.exposureWindow).toBe(EXPOSURE_WINDOW_STATEMENT);
    } finally { gw.close(); }
  });
  it.each([
    ['the Grant', { newGrant: { validity: { notBefore: 1, notAfter: 'later' } } }],
    ['the new registration', { newRegistration: { surprise: 1 } }],
    ['the retired registration', { retiredRegistration: { surprise: 1 } }],
  ])('replace: %s that the core refuses stops it before any request or key use', async (_what, change: Record<string, object>) => {
    const gw = await gateway(() => ({ body: {} }));
    const noKey = { publicKey: '1f'.repeat(32), sign: () => { throw new Error('a key was used'); } };
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    try {
      await expect(replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url,
        principal: PRINCIPAL, page: PAGE, signer: noKey, ...WHO,
        retiredRegistration: { ...RETIRED, ...change.retiredRegistration },
        newRegistration: { ...registration, adi: NEW, ...change.newRegistration },
        newGrant: { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW }, ...change.newGrant },
      })).rejects.toMatchObject({ code: 'PRINCIPAL_ENTRY_REFUSED_BY_CORE' });
      expect(gw.seen).toEqual([]);
    } finally { gw.close(); }
  });
  it('replace: a new agent that could do nothing is refused before any request or key use', async () => {
    const gw = await gateway(() => ({ body: {} }));
    const noKey = { publicKey: '1f'.repeat(32), sign: () => { throw new Error('a key was used'); } };
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    const now = Math.floor(Date.now() / 1000);
    const docs = (registrationPart: object, notAfter: number) => ({
      principal: PRINCIPAL, page: PAGE, ...WHO, retiredRegistration: RETIRED, newRegistration: { ...registration, adi: NEW, ...registrationPart },
      newGrant: { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW }, validity: { notBefore: now - 1000, notAfter } },
    });
    try {
      for (const [bad, why] of [[docs({ status: 'retired' }, now + 1000), /itself retired/], [docs({}, now - 1), /already ended/]] as const) {
        expect(() => reviewReplacement(bad)).toThrow(why);
        await expect(replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url, ...bad, signer: noKey })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      }
      expect(reviewReplacement(docs({}, now + 1000)).grant.account).toBe(`${PRINCIPAL}/certen-grants`);
      expect(gw.seen).toEqual([]);
    } finally { gw.close(); }
  });
  it('replace writes the documents as they were when it was called', async () => {
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    const newGrant = { ...structuredClone(grant), grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW } };
    const before = structuredClone(newGrant);
    const gw = await gateway((e) => {
      newGrant.validity.notAfter = 1;
      return e.path === '/v1/governance'
        ? (e.body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } } : honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page }))
        : { body: { status: 'completed' } };
    });
    try {
      const r = await replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url, principal: PRINCIPAL, page: PAGE, signer: ed25519Signer(), ...WHO, retiredRegistration: RETIRED, newRegistration: { ...registration, adi: NEW }, newGrant });
      expect(newGrant.validity.notAfter).toBe(1);
      expect(JSON.parse(r.grant.entry.texts[0]!)).toEqual(before);
    } finally { gw.close(); }
  });
  it('reviewRevocation judges both halves, and that they are about one agent', () => {
    const key = { agentPage: AGENT_PAGE, keyHash: 'c'.repeat(64), revocationKeyHash: 'e'.repeat(64) };
    const a = { principal: PRINCIPAL, page: PAGE, head: grant, ...WHO };
    expect(reviewRevocation({ ...a, key }).grant.account).toBe(`${PRINCIPAL}/certen-grants`);
    for (const bad of [{ ...key, keyHash: 'c'.repeat(63) }, { ...key, revocationKeyHash: key.keyHash }, { ...key, agentPage: 'acc://other.harbor-mfg.acme/book/1' }, { ...key, agentPage: 'x' }]) {
      expect(() => reviewRevocation({ ...a, key: bad })).toThrow(expect.objectContaining({ code: 'INTERVENTION_MALFORMED' }));
    }
    expect(() => reviewRevocation({ ...a, head: { ...grant, surprise: 1 } })).toThrow(expect.objectContaining({ code: 'PRINCIPAL_ENTRY_REFUSED_BY_CORE' }));
  });
  it('no named seat or a short reason: refused before any request or key use', async () => {
    const gw = await gateway(() => ({ body: {} }));
    const noKey = { publicKey: '1f'.repeat(32), sign: () => { throw new Error('a key was used'); } };
    try {
      await expect(revokeAgentKey(clientFor(gw.url), { principal: PRINCIPAL, page: PAGE, agentPage: AGENT_PAGE, keyHash: 'c'.repeat(64), revocationKeyHash: 'e'.repeat(64), signer: noKey, seat: 'supervisor', reason: WHO.reason })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      await expect(cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, subject: AGENT, txHash: 'ab'.repeat(32), signerUrl: PAGE, signer: noKey, seat: WHO.seat, reason: 'short' })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      await expect(revokeGrant(clientFor(gw.url), { principal: PRINCIPAL, page: PAGE, head: grant, signer: noKey, seat: WHO.seat, reason: '' })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      expect(gw.seen).toEqual([]);
    } finally { gw.close(); }
  });
});

/**
 * AGT-F135 (design section 5): every intervention result carries `seatRecord`, exactly the form the Console's POST /agents/interventions
 * takes (act, subject, seat, reason, txHash, keyTxHash on a revoke, replacedBy on a replace), with `recordedAtSeat: false` and the sentence
 * that the act is in the seat's decision log only once the named person submits it there. A hash the result does not have is ABSENT with a
 * named reason, never invented.
 */
describe('AGT-F135: the seat record each intervention hands to the named person', () => {
  const H = (c: string) => c.repeat(64);
  const writeGateway = (writeTx: string | undefined, provider = false) => gateway((e) => {
    if (e.path === '/v1/governance') {
      if (e.body.operations[0].type === 'create_data_account') return { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } };
      if (provider) return { status: 201, body: { governance_op_id: 'gov-p', status: 'submitted', signing_mode: 'provider', ...(writeTx ? { tx_hash: writeTx } : {}) } };
      return honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page });
    }
    return { body: { status: 'completed', ...(writeTx ? { tx_hash: writeTx } : {}) } };
  });
  const keyGateway = (txHash: string | undefined) => gateway((e) => e.path === '/v1/governance'
    ? keyPageAnswer(e, [{ type: 'add', entry: { keyHash: H('e') } }, { type: 'remove', entry: { keyHash: H('c') } }])
    : { body: { status: 'delivered', ...(txHash ? { tx_hash: txHash } : {}) } });
  const keyArgs = (signer = ed25519Signer()) => ({ principal: PRINCIPAL, page: PAGE, agentPage: AGENT_PAGE, keyHash: H('c'), revocationKeyHash: H('e'), signer, ...WHO });
  const revokeArgs = () => ({ principal: PRINCIPAL, page: PAGE, head: grant, issuedAt: 1793060000, signer: ed25519Signer(), ...WHO });

  it('the statement names the route and the person, and says the SDK has not recorded the act', () => {
    expect(SEAT_RECORD_ROUTE).toBe('POST /agents/interventions');
    expect(SEAT_RECORD_STATEMENT).toContain('only when the named person submits seatRecord at the seat (POST /agents/interventions)');
  });

  it('revokeGrant: act revoke, subject = the Grant\'s agent, txHash = the Grant write (64 hex, lower case, no 0x); not recorded at the seat', async () => {
    const gw = await writeGateway('0x' + H('A'));
    try {
      const r = await revokeGrant(clientFor(gw.url), revokeArgs());
      expect(r.seatRecord).toEqual({ act: 'revoke', subject: AGENT, seat: WHO.seat, reason: WHO.reason, txHash: H('a') });
      expect(r.recordedAtSeat).toBe(false);
      expect(r.seatRecordStatement).toBe(SEAT_RECORD_STATEMENT);
    } finally { gw.close(); }
  });

  it('revokeGrant in provider signing mode with no hash yet: txHash ABSENT, named provider_signing_pending (never a placeholder)', async () => {
    const gw = await writeGateway(undefined, true);
    try {
      const r = await revokeGrant(clientFor(gw.url), revokeArgs());
      expect(r.writeSignedBy).toBe('provider');
      expect('txHash' in r.seatRecord).toBe(false);
      expect(r.seatRecord.absent).toEqual([{ field: 'txHash', code: 'provider_signing_pending', detail: expect.stringContaining('gov-p') }]);
    } finally { gw.close(); }
  });

  it('a gateway hash that is not a transaction hash is ABSENT as tx_hash_unreadable, the value named; none returned is gateway_returned_none', async () => {
    for (const [tx, code] of [['tx-rev', 'tx_hash_unreadable'], [undefined, 'gateway_returned_none']] as const) {
      const gw = await writeGateway(tx);
      try {
        const r = await revokeGrant(clientFor(gw.url), revokeArgs());
        expect(r.writeSignedBy).toBe('principal');
        expect('txHash' in r.seatRecord).toBe(false);
        expect(r.seatRecord.absent).toEqual([{ field: 'txHash', code, detail: tx ? expect.stringContaining(tx) : expect.any(String) }]);
      } finally { gw.close(); }
    }
  });

  it('revokeAgentKey: act revoke, subject = the agent page\'s ADI, keyTxHash = the key operation (a TxID read to its hash); txHash ABSENT: the Grant write is not in this call', async () => {
    const gw = await keyGateway(`acc://${H('b')}@agent-7.harbor-mfg.acme/book/1`);
    try {
      const r = await revokeAgentKey(clientFor(gw.url), keyArgs());
      expect(r.seatRecord).toEqual({ act: 'revoke', subject: AGENT, seat: WHO.seat, reason: WHO.reason, keyTxHash: H('b'), absent: [{ field: 'txHash', code: 'grant_write_not_in_this_call', detail: expect.stringContaining('revokeSeatRecord') }] });
      expect([r.recordedAtSeat, r.seatRecordStatement]).toEqual([false, SEAT_RECORD_STATEMENT]);
    } finally { gw.close(); }
  });

  it('revokeAgentKey with no key hash returned: keyTxHash ABSENT too, by name', async () => {
    const gw = await keyGateway(undefined);
    try {
      const r = await revokeAgentKey(clientFor(gw.url), keyArgs());
      expect('keyTxHash' in r.seatRecord).toBe(false);
      expect(r.seatRecord.absent!.map((x) => [x.field, x.code])).toEqual([['txHash', 'grant_write_not_in_this_call'], ['keyTxHash', 'gateway_returned_none']]);
    } finally { gw.close(); }
  });

  it('revokeSeatRecord joins the Grant write and the key operation into ONE record (txHash + keyTxHash), the form the Console takes', async () => {
    const g = await writeGateway(H('a'));
    const k = await keyGateway(H('b'));
    try {
      const grantResult = await revokeGrant(clientFor(g.url), revokeArgs());
      const keyResult = await revokeAgentKey(clientFor(k.url), keyArgs());
      expect(revokeSeatRecord(grantResult, keyResult)).toEqual({ seatRecord: { act: 'revoke', subject: AGENT, seat: WHO.seat, reason: WHO.reason, txHash: H('a'), keyTxHash: H('b') }, recordedAtSeat: false, seatRecordStatement: SEAT_RECORD_STATEMENT });
    } finally { g.close(); k.close(); }
  });

  it('revokeSeatRecord carries each half\'s absence, and refuses halves of another agent, seat or reason, or swapped halves', async () => {
    const g = await writeGateway(undefined, true);
    const k = await keyGateway(H('b'));
    try {
      const grantResult = await revokeGrant(clientFor(g.url), revokeArgs());
      const keyResult = await revokeAgentKey(clientFor(k.url), keyArgs());
      expect(revokeSeatRecord(grantResult, keyResult).seatRecord).toEqual({ act: 'revoke', subject: AGENT, seat: WHO.seat, reason: WHO.reason, keyTxHash: H('b'), absent: [{ field: 'txHash', code: 'provider_signing_pending', detail: expect.any(String) }] });
      for (const change of [{ subject: 'acc://agent-8.harbor-mfg.acme' }, { seat: 'seat:other' }, { reason: 'Another reason entirely, not this one.' }]) {
        expect(() => revokeSeatRecord(grantResult, { ...keyResult, seatRecord: { ...keyResult.seatRecord, ...change } })).toThrow(expect.objectContaining({ code: 'INTERVENTION_MALFORMED' }));
      }
      expect(() => revokeSeatRecord(keyResult as never, grantResult as never)).toThrow(expect.objectContaining({ code: 'INTERVENTION_MALFORMED' }));
    } finally { g.close(); k.close(); }
  });

  it('cancelByRejectVote: act reject, subject = the named agent ADI (required), txHash = the pending transaction', async () => {
    const real = JSON.parse(readFileSync(new URL('../../verify/test/fixtures/signing-vectors.json', import.meta.url), 'utf8')).vectors.find((v: any) => v.label === 'four-leg');
    const officer = `${PRINCIPAL}/officers/1`;
    const key = ed25519Signer();
    const gw = await gateway((e) => e.path === '/v1/sign' ? honestCosign(real, { publicKey: key.publicKey, signer: officer, vote: 'reject' }) : { body: { status: 'submitted' } });
    try {
      const r = await cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, subject: 'acc://Agent-7.Harbor-Mfg.acme', txHash: real.txid, signerUrl: officer, signer: key, ...WHO });
      expect(r.seatRecord).toEqual({ act: 'reject', subject: AGENT, seat: WHO.seat, reason: WHO.reason, txHash: String(real.txid).match(/[0-9a-f]{64}/)![0] });
      expect([r.recordedAtSeat, r.seatRecordStatement]).toEqual([false, SEAT_RECORD_STATEMENT]);
      const before = gw.seen.length;
      await expect(cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, txHash: real.txid, signerUrl: officer, signer: key, ...WHO } as never)).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      await expect(cancelByRejectVote(clientFor(gw.url), { identity: PRINCIPAL, subject: `${AGENT}/book/1`, txHash: real.txid, signerUrl: officer, signer: key, ...WHO })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
      expect(gw.seen.length).toBe(before);
    } finally { gw.close(); }
  });

  it('replaceAgent: act replace, subject = the retired agent, txHash = the retirement\'s write, replacedBy = the new agent', async () => {
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    let n = 0;
    const gw = await gateway((e) => e.path === '/v1/governance'
      ? (e.body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } } : honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page }))
      : { body: { status: 'completed', tx_hash: H(['d', 'e', 'f'][n++]!) } });
    try {
      const r = await replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url,
        principal: PRINCIPAL, page: PAGE, signer: ed25519Signer(), ...WHO,
        retiredRegistration: RETIRED,
        newRegistration: { ...registration, adi: NEW },
        newGrant: { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW } },
      });
      expect(r.seatRecord).toEqual({ act: 'replace', subject: AGENT, seat: WHO.seat, reason: WHO.reason, txHash: H('d'), replacedBy: NEW });
      expect([r.recordedAtSeat, r.seatRecordStatement]).toEqual([false, SEAT_RECORD_STATEMENT]);
    } finally { gw.close(); }
  });
  it('replaceAgent that stops after its first write: the error names that write, and is not an invitation to start again', async () => {
    const NEW = 'acc://agent-8.harbor-mfg.acme';
    let n = 0;
    // After the first signature the gateway refuses for being asked too often, which by itself may be repeated.
    const gw = await gateway((e) => n > 0 ? { status: 429, body: { error: 'x', code: 'RATE_LIMIT_EXCEEDED' } } : e.path === '/v1/governance'
      ? (e.body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } } : honestGovernance(e.body.operations[0], PRINCIPAL, { publicKey: e.body.signer_public_key, keyPage: e.body.signer_key_page }))
      : { body: { status: 'completed', tx_hash: H(['d', 'e', 'f'][n++]!) } });
    try {
      const e = await replaceAgent(clientFor(gw.url), { accumulateRpc: ledger.url,
        principal: PRINCIPAL, page: PAGE, signer: ed25519Signer(), ...WHO,
        retiredRegistration: RETIRED,
        newRegistration: { ...registration, adi: NEW },
        newGrant: { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW } },
      }).then(() => null, (x: any) => x);
      expect(e).toMatchObject({ code: 'RATE_LIMIT_EXCEEDED', isRetryable: false, outcomeUnknown: true, sent: [{ kind: 'governance', transaction: H('d') }] });
      expect(e.guidance).toContain(`transaction ${H('d')}`);
      expect(signatures(gw.seen)).toHaveLength(1);
    } finally { gw.close(); }
  });
});

/** T-348: three writes that depend on each other. None may be made twice, none may be called done before it has run, and the error after a stop has to be enough to go on by. */
describe('replace: what stands on Accumulate, a stop in the middle, and what is said', () => {
  const NEW = 'acc://agent-8.harbor-mfg.acme';
  const [SUBJECTS, GRANTS] = [`${PRINCIPAL}/certen-subjects`, `${PRINCIPAL}/certen-grants`];
  const docs = (r: object = {}, n: object = {}, g: object = {}) => ({
    principal: PRINCIPAL, page: PAGE, ...WHO, retiredRegistration: { ...RETIRED, ...r }, newRegistration: { ...registration, adi: NEW, ...n },
    newGrant: { ...structuredClone(grant), grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEW }, ...g } as Record<string, any>,
  });
  const noKey = { publicKey: '1f'.repeat(32), sign: () => { throw new Error('a key was used'); } };
  type Op = { id: string; op: any; body: any; answer: any; status: string; tx?: string };
  /**
   * A gateway that keeps its operations, and answers a repeated Idempotency-Key with the first one (api-gateway utils/idempotency.ts). `submit`: what becomes of the n-th signature. A write that
   * runs stands on Accumulate then.
   */
  async function world(submit: (n: number, op: Op) => { status?: number; body: any; runs?: boolean } = () => ({ body: { status: 'completed' }, runs: true })) {
    const ops: Op[] = [], keys = new Map<string, Op>();
    let signed = 0;
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : undefined, path = req.url!.split('?')[0]!;
      const send = (status: number, said: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(said));
      if (path === '/v1/governance') {
        const op = body.operations[0], key = String(req.headers['idempotency-key']);
        if (op.type === 'create_data_account') return send(409, { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' });
        const was = keys.get(key);
        if (was) return JSON.stringify(was.body) === JSON.stringify(body) ? send(201, was.answer) : send(409, { error: 'x', code: 'IDEMPOTENCY_KEY_MISMATCH' });
        const id = `gov-${ops.length + 1}`, made: Op = { id, op, body, answer: honestGovernance(op, PRINCIPAL, { id, publicKey: body.signer_public_key, keyPage: body.signer_key_page }).body, status: 'signing_required' };
        ops.push(made); keys.set(key, made);
        return send(201, made.answer);
      }
      const made = ops.find((o) => path.startsWith(`/v1/governance/${o.id}`))!;
      if (req.method === 'GET') return send(200, { governance_op_id: made.id, status: made.status, accum_tx_hash: made.tx });
      if (made.status !== 'signing_required') return send(400, { error: `Governance operation status is '${made.status}', expected 'signing_required'`, code: 'BAD_REQUEST' });
      const out = submit(++signed, made);
      if (out.runs) made.tx = ledger.writeElements(made.op.account_url, made.op.entries);
      if ((out.status ?? 200) < 300) made.status = out.body.status;
      return send(out.status ?? 200, { ...(made.tx ? { tx_hash: made.tx } : {}), ...out.body });
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, signer = ed25519Signer();
    return { ops, signer, close: () => server.close(), replace: (d: ReturnType<typeof docs> = docs(), more: object = {}) => replaceAgent(clientFor(url), { ...d, signer, accumulateRpc: ledger.url, ...more }) };
  }
  const caught = (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error('it did not fail'); }, (e) => e);
  const bothAccounts = () => [ledger.written[SUBJECTS]?.length ?? 0, ledger.written[GRANTS]?.length ?? 0];

  it('refuses, before anything is asked, a new agent that is not active, one that the old one could act for, and a retirement that follows nothing', async () => {
    for (const [bad, why] of [
      [docs({}, { status: 'suspended' }), /only an active agent can do anything/], [docs({}, { submitters: [AGENT] }), /among its submitters/], [docs({}, { submitters: ['acc://x.acme', `${AGENT}/`] }), /among its submitters/],
      [docs({ version: 1, priorHash: null }), /has to be the next version/], [docs({}, { version: 2, priorHash: RETIRED.priorHash }), /its first, version 1/], [docs({}, {}, { version: 2, priorHash: RETIRED.priorHash }), /its first, version 1/],
    ] as const) {
      expect(() => reviewReplacement(bad)).toThrow(why);
      await expect(replaceAgent(clientFor('http://127.0.0.1:1'), { ...bad, signer: noKey, accumulateRpc: ledger.url })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED' });
    }
    expect(ledger.asked).toBe(0);
  });
  it('refuses a Grant for a third party, and an agent that is replaced by itself', () => {
    expect(() => reviewReplacement(docs({}, {}, { subject: { type: 'agent', adi: 'acc://thief.acme' } }))).toThrow(/must name the new agent as its subject/);
    expect(() => reviewReplacement(docs({}, { adi: AGENT }, { subject: { type: 'agent', adi: AGENT } }))).toThrow(/another ADI than the retired one/);
  });
  it('a Grant that ends this very second has ended', () => {
    const now = Math.floor(Date.now() / 1000);
    vi.setSystemTime(now * 1000);
    try {
      expect(() => reviewReplacement(docs({}, {}, { validity: { notBefore: now - 10, notAfter: now } }))).toThrow(/already ended/);
    } finally { vi.setSystemTime((grant.validity.notBefore + 60) * 1000); }
  });
  it('a Grant that begins later is said in a line of its own', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(reviewReplacement(docs()).notes).toEqual([]);
    expect(reviewReplacement(docs({}, {}, { validity: { notBefore: now + 31_000_000, notAfter: now + 32_000_000 } })).notes).toEqual([expect.stringMatching(/begins only at \d{4}-.*until then the new agent can do nothing/)]);
  });
  it('a document that cannot be copied is refused by name', async () => {
    await expect(replaceAgent(clientFor('http://127.0.0.1:1'), { ...docs({}, {}, { x: () => 1 }), signer: noKey, accumulateRpc: ledger.url })).rejects.toMatchObject({ name: 'CertenError', code: 'INTERVENTION_MALFORMED', message: expect.stringMatching(/the new Grant is not JSON/) });
  });
  it('writes all three documents as they were when it was called', async () => {
    const d = docs(), before = structuredClone(d);
    // While Accumulate is read, which is before the first write.
    ledger.onAsk = () => { d.newRegistration.responsibleSeat = 'seat:thief'; d.newRegistration.submitters = ['acc://thief.acme']; d.retiredRegistration.responsibleSeat = 'seat:thief'; d.newGrant.validity.notAfter = 1; };
    const w = await world();
    try {
      const r = await w.replace(d);
      expect([r.retired, r.registered, r.grant].map((x) => JSON.parse(x.entry.texts[0]))).toEqual([before.retiredRegistration, before.newRegistration, before.newGrant]);
      expect(w.ops.map((o) => JSON.parse(Buffer.from(o.op.entries[0], 'hex').toString()))).toEqual([before.retiredRegistration, before.newRegistration, before.newGrant]);
    } finally { w.close(); }
  });
  it('with the hashes that were reviewed, a document that was changed since is refused; what planReplacement gave is taken too', async () => {
    const w = await world();
    try {
      const d = docs(), reviewed = reviewReplacement(d), planned = await planReplacement(d, { accumulateRpc: ledger.url });
      d.newGrant.validity.notAfter += 99_999;
      for (const r of [reviewed, planned]) await expect(w.replace(d, { reviewed: r })).rejects.toMatchObject({ code: 'INTERVENTION_MALFORMED', message: expect.stringMatching(/the Grant of the new agent is another document than the one that was reviewed/) });
      expect(w.ops).toEqual([]);
      expect((await w.replace(docs(), { reviewed: planned })).oldAgentRetired).toBe(true);
    } finally { w.close(); }
  });

  it('says that the old agent keeps its Grant and key, and what ends both', async () => {
    const w = await world();
    try {
      const r = await w.replace();
      expect(r).toMatchObject({ oldAgentRetired: true, retired: { status: 'completed', alreadyThere: false }, registered: { status: 'completed' }, grant: { status: 'completed' } });
      expect(r.say[0]).toBe(`${AGENT} is retired: its registration says so on Accumulate.`);
      expect(r.say.join('\n')).toMatch(new RegExp(`Grant and the key of ${AGENT} are not ended by this and stay valid.*certen agent revoke --identity ${PRINCIPAL} --grant .*--agent-page .*--revocation-key-hash`));
    } finally { w.close(); }
  });
  it.each(['pending_signatures', 'submitted', 'queued'])('a retirement that is only %s is never called done', async (status) => {
    const w = await world(() => ({ body: { status } }));
    try {
      const r = await w.replace();
      expect([r.oldAgentRetired, r.retired.status, r.registered.status, r.grant.status]).toEqual([false, status, status, status]);
      const said = r.say.join('\n');
      expect(said).toMatch(new RegExp(`${AGENT} is NOT retired yet[^\n]*governance operation gov-1[^\n]*the old agent is active`));
      expect(said).not.toMatch(/is retired|stands on Accumulate/);
      expect(said).toMatch(/governance operation gov-2[^]*governance operation gov-3/);
    } finally { w.close(); }
  });

  const names = ['the retirement of the old agent', 'the registration of the new agent', 'the Grant of the new agent'];
  it.each([1, 2, 3])('a stop at write %i: the error says what is out and what is left, and the same call goes on without a second entry', async (at) => {
    for (const arrived of [true, false]) {
      ledger.stop(); ledger = await new PrincipalLedger().start(); ledger.write(SUBJECTS, registration);
      let dead = true;
      const w = await world((n) => (dead && n === at ? { status: 503, body: { error: 'down', code: 'UPSTREAM_UNAVAILABLE' }, runs: arrived } : { body: { status: 'completed' }, runs: true }));
      try {
        const e = await caught(w.replace(docs(), { command: 'certen agent replace --again' }));
        expect(e).toMatchObject({ outcomeUnknown: true, isRetryable: false });
        names.forEach((name, i) => expect(e.guidance).toMatch(new RegExp(i + 1 < at ? `Out: ${name}, which stands on Accumulate \\(governance operation gov-${i + 1}, transaction` : i + 1 === at ? `Not known: ${name}` : `Not made: [^.]*${name}`)));
        expect(e.sent.map((s: any) => s.id)).toEqual(Array.from({ length: at }, (_, i) => `gov-${i + 1}`));
        expect(e.guidance).toMatch(/run the same command again, with the same files\..*The command that goes on: certen agent replace --again$/);
        dead = false;
        const r = await w.replace();
        expect(r.oldAgentRetired).toBe(true);
        expect([r.retired, r.registered, r.grant].map((x) => x.alreadyThere)).toEqual([0, 1, 2].map((i) => i + 1 < at || (i + 1 === at && arrived)));
        expect(r.seatRecord.txHash).toBe(ledger.written[SUBJECTS]![1]!.hash);
        expect([w.ops.length, ...bothAccounts()]).toEqual([3, 3, 1]);
        // And once more, when all is done: nothing is asked for and no key is used.
        const again = await w.replace(docs(), { signer: noKey });
        expect([again.oldAgentRetired, again.grant.alreadyThere, w.ops.length, ...bothAccounts()]).toEqual([true, true, 3, 3, 1]);
      } finally { w.close(); }
    }
  });
  it('a write that is still in line at the gateway, which Accumulate cannot show yet, is met again and not made twice', async () => {
    const w = await world((n, op) => { if (n === 1) { op.status = 'queued'; return { status: 503, body: { error: 'down', code: 'UPSTREAM_UNAVAILABLE' } }; } return { body: { status: 'queued' } }; });
    try {
      await caught(w.replace());
      const r = await w.replace();
      expect([r.retired.writeOperationId, r.retired.status, r.oldAgentRetired, w.ops.length]).toEqual(['gov-1', 'queued', false, 3]);
    } finally { w.close(); }
  });
  it('an operation that failed for good is not taken for one that is on its way', async () => {
    const w = await world((n, op) => { if (n === 1) { op.status = 'failed'; return { status: 503, body: { error: 'down', code: 'UPSTREAM_UNAVAILABLE' } }; } return { body: { status: 'completed' } }; });
    try {
      await caught(w.replace());
      expect(await caught(w.replace())).toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('failed') });
      expect(w.ops).toHaveLength(1);
    } finally { w.close(); }
  });
  it('what waits for the signatures of the principal is not written again; what a stranger put there counts for nothing', async () => {
    ledger.wait(SUBJECTS, RETIRED, 'acc://stranger.acme/book/1');
    expect((await planReplacement(docs(), { accumulateRpc: ledger.url })).retired.state).toBe('to write');
    const tx = ledger.wait(SUBJECTS, RETIRED, PAGE);
    const w = await world();
    try {
      const r = await w.replace();
      expect(r).toMatchObject({ oldAgentRetired: false, retired: { status: 'pending_signatures', alreadyThere: true, writeTx: tx }, registered: { alreadyThere: false } });
      expect(r.say[0]).toMatch(/is NOT retired yet.*waits for more signatures/);
      expect(w.ops.map((o) => o.op.account_url)).toEqual([SUBJECTS, GRANTS]);
    } finally { w.close(); }
  });
  it('refuses to write beside what stands, before any key is used', async () => {
    const next = (d: Record<string, any>, more: object) => ({ ...d, version: d.version + 1, priorHash: entryHash('registration', d), ...more });
    const w = await world();
    const refused = async (d: ReturnType<typeof docs>, why: RegExp) => { await expect(w.replace(d, { signer: noKey })).rejects.toMatchObject({ code: 'INTERVENTION_STANDS', message: expect.stringMatching(why) }); };
    try {
      await refused(docs({ priorHash: `0x${'aa'.repeat(32)}` }), /does not follow what stands.*has to be version 2.*Nothing was signed or sent/);
      await refused(docs({ version: 3 }), /does not follow what stands/);
      await refused(docs({ adi: 'acc://agent-9.harbor-mfg.acme' }), /shows no registration of acc:\/\/agent-9/);
      ledger.wait(SUBJECTS, next(registration, { responsibleSeat: 'seat:other' }), PAGE);
      await refused(docs(), /Another change of the registration.*waits for signatures/);
      ledger.waiting = {};
      ledger.write(GRANTS, { ...docs().newGrant, issuedAt: grant.issuedAt + 1 });
      await refused(docs(), /another Grant "agent8-vendor-pay" already/);
      ledger.written[GRANTS] = [];
      ledger.write(SUBJECTS, { ...registration, adi: NEW, responsibleSeat: 'seat:other' });
      await refused(docs(), /agent-8\.harbor-mfg\.acme has another registration already/);
      // The same replacement made anew, with a further version of the retirement.
      ledger.write(SUBJECTS, RETIRED);
      await refused(docs(next(RETIRED, {})), /is retired already.*nothing can follow a retirement/);
      expect(w.ops).toEqual([]);
    } finally { w.close(); }
  });
  it('a node that does not say, or is behind, ends it before any key is used', async () => {
    const w = await world();
    try {
      ledger.age = 3600;
      await expect(w.replace(docs(), { signer: noKey })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE', message: expect.stringMatching(/is behind.*Nothing was signed or sent/) });
      ledger.silent = true;
      await expect(w.replace(docs(), { signer: noKey })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_UNREADABLE' });
      expect(w.ops).toEqual([]);
    } finally { w.close(); }
  });
});
