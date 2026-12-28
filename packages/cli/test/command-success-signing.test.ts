import { createPublicKey, sign as edSign, generateKeyPairSync, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPOSURE_WINDOW_STATEMENT, envelopeDigestHex } from '@certen.io/sdk';
import { certen, envelope, type RunResult } from './helpers/run-cli.js';
import { giveKey } from './helpers/send-env.js';
import { homeFor, startSpecStub, type Stub } from './helpers/stub-gateway.js';
import { honestCosign, honestGovernance, honestKeyPageChange } from '../../sdk/test/helpers/honest-gateway.js';
import { PrincipalLedger } from '../../sdk/test/helpers/principal-ledger.js';

/**
 * The commands that have an Accumulate transaction built, signed and submitted (`governance`, `agent`, `pending submit`), run as the built program until
 * they succeed. The gateway builds the transaction from the request it received, with real hashes; each test then holds three things together: the
 * request is what the command line said, the signature that arrived is this key's over that transaction, and the card named the change before it.
 */
const SDK_FIXTURES = new URL('../../sdk/test/fixtures/certen-vectors/', import.meta.url);
const golden = JSON.parse(readFileSync(new URL('principal-entries.golden.json', SDK_FIXTURES), 'utf8')).cases as Array<{ kind: string; document: Record<string, any>; hash: string }>;
const documentOf = (kind: string) => golden.find((c) => c.kind === kind)!;
const pendingTx = JSON.parse(readFileSync(new URL('../../verify/test/fixtures/signing-vectors.json', import.meta.url), 'utf8')).vectors.find((v: { label: string }) => v.label === 'four-leg');
const TXID = /[0-9a-f]{64}/.exec(pendingTx.txid)![0];

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const TX = 'ab'.repeat(32);
const PRINCIPAL = 'acc://harbor-mfg.acme';
const PAGE = `${PRINCIPAL}/book/1`;
const AGENT = 'acc://agent-7.harbor-mfg.acme';
const NEXT_AGENT = 'acc://agent-8.harbor-mfg.acme';
const SEAT = ['--seat', 'seat:harbor-supervisor', '--reason', 'Agent compromised in the lab drill.'];

vi.setConfig({ testTimeout: 120_000 }); // several processes to a test
const open: Array<{ close: () => unknown }> = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });

const signs = (publicKey: string, hash: string, signature: string): boolean => verify(null, Buffer.from(hash, 'hex'),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(signature, 'hex'));

interface Built { op: any; body: any; hash: string; transaction: any }
/** A gateway that builds what it is asked for, and a home with the key `dev`. `built`: each transaction; `signatures`: each signature that came for one. */
async function start(identity: string, o: { existing?: string[]; submit?: (n: number) => { status?: number; body: Record<string, unknown> } } = {}) {
  const built: Built[] = [];
  const signatures: Array<{ signature: string; public_key: string }> = [];
  const gateway = await startSpecStub({
    'POST /v1/governance': ({ body }) => {
      const op = body.operations[0];
      if (op.type === 'create_data_account' && o.existing?.includes(op.account_url)) return { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } };
      const who = { id: OP, publicKey: body.signer_public_key, keyPage: body.signer_key_page ?? `${identity}/book/1` };
      const answer = body.key_page_url ? honestKeyPageChange(body.operations, body.key_page_url, who) : honestGovernance(op, identity, who);
      built.push({ op, body, hash: answer.body.signing_data.hash_to_sign, transaction: answer.body.signing_data.transaction });
      return answer;
    },
    // As the gateway makes each one: it waits for a first signature.
    'GET /v1/governance/{id}': () => ({ body: { governance_op_id: OP, status: 'signing_required' } }),
    'POST /v1/governance/{id}/signature': ({ body }) => { signatures.push(body); return o.submit?.(signatures.length) ?? { body: { governance_op_id: OP, status: 'completed', tx_hash: TX } }; },
    'POST /v1/sign': ({ body }) => {
      const answer = honestCosign(pendingTx, { publicKey: body.public_key, signer: body.signer_url, vote: body.vote === 'approve' ? 'accept' : body.vote }, OP); // Accumulate's name for the yes
      built.push({ op: body, body, hash: answer.body.signing_data.data_for_signature, transaction: answer.body.signing_data.transaction });
      return answer;
    },
    'POST /v1/sign/{id}/signature': ({ body }) => { signatures.push(body); return { body: { status: 'submitted', tx_hash: TX, signature_count: 1 } }; },
  });
  open.push(gateway);
  const home = homeFor(gateway.url, { identity: false });
  const { publicKey, keyHash } = await giveKey(home);
  const save = (name: string, value: unknown): string => { const f = join(home, name); writeFileSync(f, JSON.stringify(value)); return f; };
  return {
    gateway, home, publicKey, keyHash, built, signatures, save,
    run: (args: string[]): Promise<RunResult> => certen(args, { home, apiUrl: gateway.url }),
    /** One signature for each transaction, by this key, over that transaction. */
    held: () => {
      expect(signatures).toHaveLength(built.length);
      signatures.forEach((s, i) => expect([s.public_key, signs(publicKey, built[i]!.hash, s.signature)]).toEqual([publicKey, true]));
    },
  };
}
const ok = (r: RunResult): Record<string, any> => {
  expect(r.code, r.stdout + r.stderr).toBe(0);
  const said = envelope(r);
  expect(said.ok).toBe(true);
  return said.data!;
};

describe('governance: each operation is requested, checked, shown, signed and submitted', () => {
  const HASH = 'cc'.repeat(32);
  const BOOK = 'acc://owner-policy.acme/book';
  it.each([
    [['governance', 'remove-key', '--public-key-hash', HASH], { type: 'remove_key', public_key_hash: HASH }, { header: PAGE, body: { type: 'updateKeyPage', operation: [{ type: 'remove', entry: { keyHash: HASH } }] } }],
    [['governance', 'set-threshold', '--threshold', '2'], { type: 'set_threshold', threshold: 2 }, { header: PAGE, body: { type: 'updateKeyPage', operation: [{ type: 'setThreshold', threshold: 2 }] } }],
    [['governance', 'remove-authority', '--authority', BOOK, '--account', 'book'], { type: 'remove_authority', authority_url: BOOK, account_url: `${PRINCIPAL}/book` },
      { header: `${PRINCIPAL}/book`, body: { type: 'updateAccountAuth', operations: [{ type: 'removeAuthority', authority: BOOK }] } }],
    [['governance', 'add-delegate', '--delegate-url', BOOK], { type: 'add_delegate', delegate_url: BOOK }, { header: PAGE, body: { type: 'updateKeyPage', operation: [{ type: 'add', entry: { delegate: BOOK } }] } }],
  ])('%j', async (args, operation, transaction) => {
    const g = await start(PRINCIPAL);
    const r = await g.run(['--json', ...args, '--identity', PRINCIPAL, '--sign-with', 'dev']);
    expect(ok(r)).toMatchObject({ governance_op_id: OP, status: 'completed', tx_hash: TX });
    expect(g.built.map((b) => b.body)).toEqual([{ identity: PRINCIPAL, operations: [operation], signer_public_key: g.publicKey }]);
    expect({ header: g.built[0]!.transaction.header.principal, body: g.built[0]!.transaction.body }).toEqual(transaction);
    g.held();
    expect(r.stderr).toContain(`Change who may sign for ${PRINCIPAL}`);
    expect(r.stderr).toContain(JSON.stringify(operation));
    expect(r.stderr).toContain(`You are about to sign: ${transaction.body.type}`);
  });

  it('governance inspect shows a change of someone else and signs nothing; governance sign takes the signature that was made elsewhere', async () => {
    const pair = generateKeyPairSync('ed25519');
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    const { signing_data } = honestGovernance({ type: 'set_threshold', threshold: 2 }, PRINCIPAL, { id: OP, publicKey }).body;
    const taken: unknown[] = [];
    const gateway = await startSpecStub({
      'GET /v1/governance/{id}': () => ({ body: { governance_op_id: OP, status: 'signing_required', signing_data } }),
      'POST /v1/governance/{id}/signature': ({ body }) => { taken.push(body); return { body: { governance_op_id: OP, status: 'completed', tx_hash: TX } }; },
    });
    open.push(gateway);
    const at = { home: homeFor(gateway.url, { identity: false }), apiUrl: gateway.url };
    const seen = await certen(['--json', 'governance', 'inspect', OP, '--signer-public-key', publicKey], at);
    const hash = ok(seen).signing.hashes.toSign;
    expect([envelope(seen).data!.governance_op_id, hash]).toEqual([OP, signing_data.hash_to_sign]);
    expect(seen.stderr).toMatch(/updateKeyPage[^]*Every hash was recomputed and agrees/);
    expect(gateway.seen.map((q) => `${q.method} ${q.path}`)).toEqual([`GET /v1/governance/${OP}`]);

    const signature = edSign(null, Buffer.from(hash, 'hex'), pair.privateKey).toString('hex');
    const args = ['governance', 'sign', OP, '--signature', signature, '--public-key', publicKey];
    expect(ok(await certen(['--json', ...args], at))).toEqual({ governance_op_id: OP, status: 'completed', tx_hash: TX });
    expect(taken).toEqual([{ signature, public_key: publicKey }]);
    const plain = await certen(args, at);
    expect([plain.code, /status\s+completed/.test(plain.stdout), plain.stdout.includes(TX)], plain.stderr).toEqual([0, true, true]);
  });
});

describe('pending submit', () => {
  it('pending submit hands over a signature made elsewhere, over the hash that pending sign printed', async () => {
    const g = await start(PRINCIPAL);
    const opened = ok(await g.run(['--json', 'pending', 'sign', TXID, '--identity', PRINCIPAL, '--signer-url', PAGE, '--public-key', g.publicKey, '--vote', 'approve']));
    expect([opened.sign_request_id, g.signatures]).toEqual([OP, []]);
    const data = g.save('data.json', { signing_data: opened.signing_data });
    const { signature } = ok(await g.run(['--json', 'keys', 'sign', '--name', 'dev', '--existing', '--signing-data', `@${data}`]));
    const args = ['pending', 'submit', OP, '--signature', signature, '--public-key', g.publicKey];
    expect(ok(await g.run(['--json', ...args]))).toEqual({ status: 'submitted', tx_hash: TX, signature_count: 1 });
    g.held();
    expect(g.gateway.seen.at(-1)!.path).toBe(`/v1/sign/${OP}/signature`);
    const plain = await g.run(args);
    expect([plain.code, /status\s+submitted/.test(plain.stdout)], plain.stderr).toEqual([0, true]);
  });
});

describe('agent: the steps of the agent', () => {
  it('agent enroll-status: enrolled, with nothing left to do, also under --require-enrolled', async () => {
    const g = await start(AGENT);
    const book = { url: `${PRINCIPAL}/book`, disabled: false };
    const doc = { signerBook: book.url, accountAuthorities: [book] };
    const facts = g.save('facts.json', {
      agentAdi: AGENT, principalAdi: PRINCIPAL, principalBook: book.url, adiAuthorities: [{ url: `${AGENT}/book`, disabled: false }, book], keyBookAuthorities: [{ url: `${AGENT}/book`, disabled: true }, book],
      pendingAuthorityAdds: {}, registryResolve: { ok: true, subject: { adi: AGENT, type: 'agent' } }, grant: doc, mandate: doc,
    });
    const args = ['agent', 'enroll-status', '--facts', facts, '--require-enrolled'];
    expect(ok(await g.run(['--json', ...args]))).toEqual({ enrolled: true, state: 'enrolled', next: null });
    const plain = await g.run(args);
    expect([plain.code, /state\s+enrolled/.test(plain.stdout), g.gateway.seen]).toEqual([0, true, []]);
  });

  it.each([
    ['identity', ['agent', 'add-authority', '--principal-book', `${PRINCIPAL}/book`, '--account', 'identity'], { type: 'add_authority', authority_url: `${PRINCIPAL}/book` }, AGENT, { type: 'addAuthority', authority: `${PRINCIPAL}/book` }],
    ['book', ['agent', 'add-authority', '--principal-book', `${PRINCIPAL}/book`, '--account', 'book'], { type: 'add_authority', authority_url: `${PRINCIPAL}/book`, account_url: `${AGENT}/book` }, `${AGENT}/book`, { type: 'addAuthority', authority: `${PRINCIPAL}/book` }],
    ['own book', ['agent', 'disable-book'], { type: 'disable_authority', authority_url: `${AGENT}/book`, account_url: `${AGENT}/book` }, `${AGENT}/book`, { type: 'disable', authority: `${AGENT}/book` }],
  ])('%s: %j', async (_what, args, operation, principal, change) => {
    const g = await start(AGENT);
    const r = await g.run(['--json', ...args, '--identity', AGENT, '--sign-with', 'dev']);
    expect(ok(r)).toMatchObject({ governance_op_id: OP, status: 'completed', tx_hash: TX });
    expect(g.built.map((b) => b.body)).toEqual([{ identity: AGENT, operations: [operation], signer_public_key: g.publicKey }]);
    expect(g.built[0]!.transaction).toMatchObject({ header: { principal }, body: { type: 'updateAccountAuth', operations: [change] } });
    g.held();
    expect(r.stderr).toMatch(/You are about to sign: updateAccountAuth/);
  });
});

/** The document and its envelope, as the transaction carries them; the envelope has to be this key's, for this page. */
function entryOf(b: Built, publicKey: string): Record<string, any> {
  const [doc, env] = b.transaction.body.entry.data.map((h: string) => JSON.parse(Buffer.from(h, 'hex').toString()));
  expect(env.signatures).toEqual([{ alg: 'ed25519', page: PAGE, publicKey, signature: expect.any(String) }]);
  expect(signs(publicKey, envelopeDigestHex(env.payloadTag, env.payloadHash, PAGE), env.signatures[0].signature)).toBe(true);
  return doc;
}

/** Every member of a document has its own row: `label  value`, the label with `under` in front. */
function everyMember(card: string, document: unknown, under = ''): void {
  const rows = card.split('\n').map((l) => l.trim());
  const walk = (v: any, label: string): void => {
    if (v !== null && typeof v === 'object' && Object.keys(v).length > 0 && !(Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object'))) {
      for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? `${label}[${k}]` : label ? `${label}.${k}` : k);
      return;
    }
    const value = typeof v === 'string' ? v : JSON.stringify(v);
    expect(rows.some((l) => l.startsWith(`${label} `) && l.slice(label.length).trim().startsWith(value)), `${label}  ${value}`).toBe(true);
  };
  walk(document, under);
}

describe('agent: the acts of the principal', () => {
  it.each([
    [['agent', 'register'], 'registration', 'certen-subjects'],
    [['agent', 'issue-grant'], 'grant', 'certen-grants'],
    [['agent', 'issue-mandate'], 'mandate', 'certen-mandates'],
  ])('%j: makes the account when it is not there, then writes the document', async (command, kind, name) => {
    const { document, hash } = documentOf(kind);
    const account = `${PRINCIPAL}/${name}`;
    const g = await start(PRINCIPAL);
    const r = await g.run(['--json', ...command, '--identity', PRINCIPAL, '--document', g.save('doc.json', document), '--sign-with', 'dev']);
    expect(ok(r)).toMatchObject({ account, payloadHash: hash, accountCreated: true, createTx: TX, writeTx: TX, writeOperationId: OP });
    expect(g.built.map((b) => [b.op.type, b.op.account_url, b.body.identity, b.body.signer_key_page])).toEqual([['create_data_account', account, PRINCIPAL, PAGE], ['write_data', account, PRINCIPAL, PAGE]]);
    expect(entryOf(g.built[1]!, g.publicKey)).toEqual(document);
    g.held();
    // The card says what will be signed, and claims no check that has not been made yet.
    expect(r.stderr).toContain(`Write the ${kind} of ${PRINCIPAL} to ${account}`);
    expect(r.stderr).toContain(hash);
    everyMember(r.stderr, document);
    expect(r.stderr).toContain(`one more first for each account that is not there yet and is made: ${account}`);
    expect(r.stderr).toContain('nothing has been signed yet');
    expect(r.stderr).not.toContain('it was rebuilt from the gateway');
  });

  it('agent register as a person reads it, into an account that is there', async () => {
    const { document, hash } = documentOf('registration');
    const g = await start(PRINCIPAL, { existing: [`${PRINCIPAL}/certen-subjects`] });
    const r = await g.run(['agent', 'register', '--identity', PRINCIPAL, '--document', g.save('doc.json', document), '--sign-with', 'dev']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`payloadHash\\s+${hash}[^]*accountCreated\\s+false`));
    g.held();
  });

  /** Accumulate, where the old agent is registered. */
  const accumulate = async (registration: object): Promise<PrincipalLedger> => {
    const node = await new PrincipalLedger().start();
    open.push({ close: () => node.stop() });
    node.write(`${PRINCIPAL}/certen-subjects`, registration);
    return node;
  };
  const existing = ['certen-subjects', 'certen-grants'].map((x) => `${PRINCIPAL}/${x}`);

  it('agent revoke: the Grant is ended and the key of the agent replaced, in the two transactions that the card names', async () => {
    const { document, hash } = documentOf('grant');
    const [agentKey, ownerKey] = ['c1'.repeat(32), 'e2'.repeat(32)];
    const g = await start(PRINCIPAL, { existing });
    const r = await g.run(['--json', 'agent', 'revoke', '--identity', PRINCIPAL, '--grant', g.save('grant.json', document), ...SEAT, '--sign-with', 'dev',
      '--agent-page', `${AGENT}/book/1`, '--agent-key-hash', agentKey, '--revocation-key-hash', ownerKey]);
    const said = ok(r);
    expect(said).toMatchObject({ grant: { account: `${PRINCIPAL}/certen-grants`, writeTx: TX }, key: { agentPage: `${AGENT}/book/1`, txHash: TX }, exposureWindow: EXPOSURE_WINDOW_STATEMENT, recordedAtSeat: false });
    expect(said.seatRecord).toEqual({ act: 'revoke', subject: AGENT, seat: SEAT[1], reason: SEAT[3], txHash: TX, keyTxHash: TX });
    expect(g.built).toHaveLength(2);
    const { notBefore } = document.validity;
    expect(entryOf(g.built[0]!, g.publicKey)).toEqual({ ...document, version: document.version + 1, priorHash: hash, issuedAt: expect.any(Number), validity: { notBefore, notAfter: notBefore } });
    expect(g.built[1]!.transaction).toMatchObject({ header: { principal: `${AGENT}/book/1` }, body: { type: 'updateKeyPage', operation: [{ type: 'add', entry: { keyHash: ownerKey } }, { type: 'remove', entry: { keyHash: agentKey } }] } });
    g.held();
    for (const part of [`Revoke the agent Grant of ${PRINCIPAL}`, document.grantId, AGENT, `${AGENT}/book/1`, agentKey, ownerKey, 'then one for the key change', SEAT[1]!, SEAT[3]!, EXPOSURE_WINDOW_STATEMENT, 'nothing has been signed yet']) expect(r.stderr).toContain(part);
  });

  /** Two have to sign: one by a key of the organisation's page, one through a book of their own that the page names. */
  const officersWorld = async () => {
    const { document } = documentOf('grant');
    const [B, D] = [`${PRINCIPAL}/book`, 'acc://officer.acme/book'];
    const g = await start(PRINCIPAL, { existing });
    const node = await new PrincipalLedger().start();
    open.push({ close: () => node.stop() });
    const pageWith = (need: number, keys: object[]) => ({ type: 'keyPage', version: 1, acceptThreshold: need, keys });
    Object.assign(node.accounts, {
      [`${B}/1`]: pageWith(2, [{ publicKeyHash: g.keyHash }, { delegate: D }]), [`${D}/1`]: pageWith(1, [{ publicKeyHash: g.keyHash }]),
      [AGENT]: { type: 'identity', authorities: [{ url: `${AGENT}/book` }] }, [`${AGENT}/book`]: { type: 'keyBook', pageCount: 1 }, [`${AGENT}/book/1`]: pageWith(1, [{ publicKeyHash: 'c1'.repeat(32) }]),
      [`${PRINCIPAL}/certen-grants`]: { type: 'dataAccount', authorities: [{ url: B }] },
    });
    const officer = (doc: string, out: string, ...more: string[]) => g.run(['--json', 'agent', 'officer-sign', '--document', doc, '--accumulate-rpc', node.url, '--out', join(g.home, out), '--sign-with', 'dev', ...more]);
    return { document, g, node, D, officer, file: (n: string) => join(g.home, n) };
  };

  it('agent officer-sign and issue-grant --signatures: one officer on the page, one as a delegate, and what counts is said before each signature', async () => {
    const { document, g, node, D, officer, file } = await officersWorld();
    const doc = g.save('doc.json', document);
    const first = await officer(doc, 'one.json', '--page', PAGE);
    expect(ok(first)).toMatchObject({ enough: false, count: `${PAGE}: 1 of 2 needed, 1 entry, 1 key` });
    expect(first.stderr).toMatch(/would count\s+acc:.*1 of 2 needed, 1 entry, 1 key, not enough yet/);
    const second = await officer(doc, 'two.json', '--page', `${D}/1`, '--delegators', PAGE, '--signatures', file('one.json'));
    expect(ok(second)).toMatchObject({ enough: true, count: `${PAGE}: 2 of 2 needed, 2 entries, 1 key`, signature: { delegators: [PAGE] } });
    expect(second.stderr).toContain('refuses the WHOLE account');
    expect(g.gateway.seen).toEqual([]);

    const issue = (...more: string[]) => g.run(['--json', 'agent', 'issue-grant', '--identity', PRINCIPAL, '--document', doc, '--accumulate-rpc', node.url, '--sign-with', 'dev', '--yes', '--signatures', file('one.json'), ...more]);
    const unconfirmed = await issue(file('two.json'));
    expect([unconfirmed.code, unconfirmed.stderr + unconfirmed.stdout]).toEqual([2, expect.stringMatching(/PRINCIPAL_DELEGATION_UNCONFIRMED/)]);
    expect(unconfirmed.stderr + unconfirmed.stdout).toMatch(/older one refuses the WHOLE account[^]*--accept-delegated/);
    const few = await issue('--accept-delegated');
    expect([few.code, few.stderr + few.stdout]).toEqual([2, expect.stringMatching(/PRINCIPAL_OFFICERS_REFUSED/)]);
    expect(g.gateway.seen).toEqual([]);

    const done = await issue(file('two.json'), '--accept-delegated');
    expect(ok(done)).toMatchObject({ writeTx: TX, officers: `${PAGE}: 2 of 2 needed, 2 entries, 1 key` });
    expect(done.stderr).toMatch(/they count\s+acc:.*2 of 2 needed, 2 entries, 1 key/);
    const [text, env] = g.built[0]!.transaction.body.entry.data.map((h: string) => JSON.parse(Buffer.from(h, 'hex').toString()));
    expect(text).toEqual(document);
    expect(env.signatures).toEqual(['one.json', 'two.json'].map((f) => JSON.parse(readFileSync(file(f), 'utf8'))));
    g.held();
  });

  it('agent revocation, officer-sign, revoke --signatures: officers end a Grant; a delegate that the page does not name is told before he signs', async () => {
    const { document, g, node, D, officer, file } = await officersWorld();
    const grant = g.save('grant.json', document), issuedAt = String(document.issuedAt + 60);
    expect(ok(await g.run(['--json', 'agent', 'revocation', '--grant', grant, '--issued-at', issuedAt, '--out', file('end.json')]))).toMatchObject({ document: { version: document.version + 1 } });
    ok(await officer(file('end.json'), 'one.json', '--page', PAGE));
    ok(await officer(file('end.json'), 'two.json', '--page', `${D}/1`, '--delegators', PAGE, '--signatures', file('one.json')));
    const args = ['--json', 'agent', 'revoke', '--identity', PRINCIPAL, '--grant', grant, ...SEAT, '--accumulate-rpc', node.url, '--sign-with', 'dev', '--signatures', file('one.json'), file('two.json'), '--accept-delegated'];
    expect((await g.run(args)).code).toBe(2);
    expect(g.gateway.seen).toEqual([]);
    expect(ok(await g.run([...args, '--issued-at', issuedAt]))).toMatchObject({ grant: { writeTx: TX } });
    expect(JSON.parse(Buffer.from(g.built[0]!.transaction.body.entry.data[0], 'hex').toString())).toEqual(JSON.parse(readFileSync(file('end.json'), 'utf8')));
    g.held();

    node.accounts['acc://stranger.acme/book/1'] = node.accounts[`${D}/1`]!;
    const stranger = await officer(file('end.json'), 'three.json', '--page', 'acc://stranger.acme/book/1', '--delegators', PAGE);
    expect([stranger.code, stranger.stderr + stranger.stdout]).toEqual([2, expect.stringMatching(/delegation_not_on_page/)]);
  });

  it('agent cancel: a REJECT vote on that transaction and on no other', async () => {
    const page = `${PRINCIPAL}/officers/1`;
    const g = await start(PRINCIPAL);
    const r = await g.run(['--json', 'agent', 'cancel', TXID, '--identity', PRINCIPAL, '--subject', AGENT, '--signer-url', page, ...SEAT, '--sign-with', 'dev']);
    expect(ok(r)).toMatchObject({ signRequestId: OP, status: 'submitted', txHash: TXID, vote: 'reject', seatRecord: { act: 'reject', subject: AGENT, txHash: TXID } });
    expect(g.built.map((b) => b.body)).toEqual([{ type: 'pending_tx', target_id: TXID, identity: PRINCIPAL, signer_url: page, public_key: g.publicKey, vote: 'reject' }]);
    g.held();
    for (const part of [`Cast a REJECT vote on pending transaction ${TXID}`, AGENT, page, SEAT[1]!, EXPOSURE_WINDOW_STATEMENT, 'nothing has been signed yet']) expect(r.stderr).toContain(part);
  });

  it('agent replace: the old agent retired, the new one registered, and its own Grant', async () => {
    const registration = documentOf('registration').document;
    const now = Math.floor(Date.now() / 1000);
    const grant = { ...documentOf('grant').document, validity: { notBefore: now, notAfter: now + 86_400 } };
    const docs = [{ ...registration, version: 2, priorHash: documentOf('registration').hash, status: 'retired' }, { ...registration, adi: NEXT_AGENT }, { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEXT_AGENT } }];
    const g = await start(PRINCIPAL, { existing });
    const node = await accumulate(registration);
    const r = await g.run(['--json', 'agent', 'replace', '--identity', PRINCIPAL, '--retire', g.save('old.json', docs[0]), '--register', g.save('new.json', docs[1]), '--grant', g.save('grant.json', docs[2]), ...SEAT, '--sign-with', 'dev', '--accumulate-rpc', node.url]);
    expect(ok(r)).toMatchObject({ oldAgentRetired: true, writes: { retire: { status: 'completed', alreadyThere: false, writeTx: TX, writeOperationId: OP }, register: { status: 'completed' }, grant: { status: 'completed' } } });
    expect(ok(r).seatRecord).toEqual({ act: 'replace', subject: AGENT, seat: SEAT[1], reason: SEAT[3], txHash: TX, replacedBy: NEXT_AGENT });
    expect(g.built.map((b) => b.op.account_url)).toEqual([existing[0], existing[0], existing[1]]);
    expect(g.built.map((b) => entryOf(b, g.publicKey))).toEqual(docs);
    g.held();
    (['retired', 'registration', 'grant'] as const).forEach((under, i) => everyMember(r.stderr, docs[i], under));
    expect(r.stderr).toContain(`${grant.validity.notAfter} (${new Date(grant.validity.notAfter * 1000).toISOString().slice(0, 19)}Z)`);
    expect(r.stderr).toMatch(/order +three writes, one after the other/);
    expect(r.stderr).toMatch(/compared +with what stands on Accumulate, by 127\.0\.0\.1:\d+: the retirement follows the registration that stands/);
    expect(r.stderr).toMatch(new RegExp(`stays valid +the Grant and the key of ${AGENT}: this does not end them\\. certen agent revoke --identity ${PRINCIPAL} .* ends both`));
    expect(ok(r).say.join('\n')).toMatch(/not ended by this and stay valid.*certen agent revoke/);
    expect(r.stderr).toMatch(/signatures +up to: for each document one for itself and one for its transaction/);
    for (const part of [`Replace an agent of ${PRINCIPAL}`, AGENT, NEXT_AGENT, 'agent8-vendor-pay', `${grant.validity.notAfter}`, SEAT[1]!, 'nothing has been signed yet']) expect(r.stderr).toContain(part);
  });

  it('agent replace that stops in the middle names what is out and what is left, and the command it gives goes on from there', async () => {
    const registration = documentOf('registration').document, now = Math.floor(Date.now() / 1000);
    const docs = [{ ...registration, version: 2, priorHash: documentOf('registration').hash, status: 'retired' }, { ...registration, adi: NEXT_AGENT },
      { ...documentOf('grant').document, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEXT_AGENT }, validity: { notBefore: now + 86_400, notAfter: now + 2 * 86_400 } }];
    let down = true;
    const g = await start(PRINCIPAL, { existing, submit: (n) => (down && n % 2 === 0 ? { status: 503, body: { error: 'down', code: 'UPSTREAM_UNAVAILABLE' } } : { body: { governance_op_id: OP, status: down ? 'completed' : 'pending_signatures', tx_hash: TX } }) });
    const node = await accumulate(registration);
    const args = ['agent', 'replace', '--identity', PRINCIPAL, '--retire', g.save('old.json', docs[0]), '--register', g.save('new.json', docs[1]), '--grant', g.save('the grant.json', docs[2]), ...SEAT, '--sign-with', 'dev', '--accumulate-rpc', `${node.url}/key-in-the-path`];
    const stopped = await g.run(['--json', ...args]);
    expect(stopped.code).toBe(1);
    const { guidance } = envelope(stopped).error!;
    expect(guidance).toMatch(/Out: the retirement of the old agent, which stands on Accumulate.*Not known: the registration of the new agent.*Not made: the Grant of the new agent/);
    expect(guidance).toContain(`certen agent replace --identity ${PRINCIPAL} --retire `);
    expect(guidance).toMatch(/--grant "[^"]*the grant\.json" --seat seat:harbor-supervisor --reason "Agent compromised in the lab drill\." --sign-with dev --accumulate-rpc "<the same node>"$/);
    expect(stopped.stdout + stopped.stderr).not.toContain('key-in-the-path');
    // An address with nothing in it that could be a key is said, so the command can be run as it stands.
    const plain = await g.run(['--json', ...args.slice(0, -1), node.url]);
    expect(envelope(plain).error!.guidance).toMatch(new RegExp(`--sign-with dev --accumulate-rpc ${node.url}$`));
    expect(stopped.stderr).toMatch(/note +The new Grant begins only at/);
    // The way on comes first, without the general words that forbid what it says. Under a profile, the command has it too, and no shell of Windows breaks its paths.
    expect(guidance).toMatch(/^To go on, run the same command again/);
    expect(guidance).not.toMatch(/as a new request|\\/);
    expect(guidance).not.toContain('--profile');
    // A profile has a gateway and an API key of its own.
    const file = join(g.home, '.certen', 'config.json'), config = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...config, profiles: { ...config.profiles, prod: { api_key: config.api_key, api_url: config.api_url } } }));
    const prod = await g.run(['--json', ...args.slice(0, -1), node.url, '--profile', 'prod']);
    expect(envelope(prod).error!.guidance).toMatch(/The command that goes on: certen --profile prod agent replace /);
    expect(prod.stderr).toContain('certen --profile prod agent revoke --identity');

    down = false;
    node.write(existing[0]!, docs[0]!); // what was out stands there now
    const on = await g.run(args);
    expect(on.code, on.stderr).toBe(0);
    expect(on.stderr).toMatch(/there already +retire \(transaction [0-9a-f]{64}\): not written again/);
    expect(on.stderr).toMatch(/order +left to write: register, grant, one after the other/);
    expect(on.stdout).toMatch(new RegExp(`${AGENT} is retired[^]*The registration of the new agent \\(${NEXT_AGENT}\\) waits for more signatures[^]*The Grant of the new agent[^]*stay valid`));
    expect(g.built.slice(-2).map((b) => entryOf(b, g.publicKey))).toEqual([docs[1], docs[2]]);

    // Made anew with a further version, it is refused before anything is asked of the gateway.
    const before = g.gateway.seen.length;
    const further = await g.run(['--json', ...args.map((x) => (x.endsWith('old.json') ? g.save('older.json', { ...docs[0], version: 3, priorHash: `0x${'aa'.repeat(32)}` }) : x))]);
    expect([further.code, envelope(further).error?.code, g.gateway.seen.length]).toEqual([1, 'INTERVENTION_STANDS', before]);
  });

  it('agent replace whose first write waits for signatures does not say that the old agent is retired', async () => {
    const registration = documentOf('registration').document, now = Math.floor(Date.now() / 1000);
    const docs = [{ ...registration, version: 2, priorHash: documentOf('registration').hash, status: 'retired' }, { ...registration, adi: NEXT_AGENT },
      { ...documentOf('grant').document, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEXT_AGENT }, validity: { notBefore: now, notAfter: now + 86_400 } }];
    const g = await start(PRINCIPAL, { existing, submit: () => ({ body: { governance_op_id: OP, status: 'pending_signatures', tx_hash: TX } }) });
    const node = await accumulate(registration);
    const r = await g.run(['--json', 'agent', 'replace', '--identity', PRINCIPAL, '--retire', g.save('old.json', docs[0]), '--register', g.save('new.json', docs[1]), '--grant', g.save('grant.json', docs[2]), ...SEAT, '--sign-with', 'dev', '--accumulate-rpc', node.url]);
    expect(ok(r)).toMatchObject({ oldAgentRetired: false, writes: { retire: { status: 'pending_signatures', writeTx: TX, writeOperationId: OP } } });
    expect(ok(r).say[0]).toMatch(/is NOT retired yet.*waits for more signatures.*the old agent is active/);
  });

  it('replace and revoke judge everything before the first request: nothing half done', async () => {
    const [registration, grant] = [documentOf('registration').document, documentOf('grant').document];
    const g = await start(PRINCIPAL, { existing });
    const docs = [{ ...registration, version: 2, priorHash: documentOf('registration').hash, status: 'retired' }, { ...registration, adi: NEXT_AGENT }, { ...grant, grantId: 'agent8-vendor-pay', subject: { type: 'agent', adi: NEXT_AGENT }, validity: { ...grant.validity, notAfter: 'later' } }];
    const replace = await g.run(['--json', 'agent', 'replace', '--identity', PRINCIPAL, '--retire', g.save('old.json', docs[0]), '--register', g.save('new.json', docs[1]), '--grant', g.save('grant.json', docs[2]), ...SEAT, '--sign-with', 'dev']);
    expect([replace.code, envelope(replace).error?.code]).toEqual([2, 'PRINCIPAL_ENTRY_REFUSED_BY_CORE']);
    const revoke = (page: string, key: string) => g.run(['--json', 'agent', 'revoke', '--identity', PRINCIPAL, '--grant', g.save('head.json', grant), ...SEAT, '--sign-with', 'dev', '--agent-page', page, '--agent-key-hash', key, '--revocation-key-hash', 'e2'.repeat(32)]);
    for (const r of [await revoke(`${AGENT}/book/1`, 'c1'.repeat(31)), await revoke(`${NEXT_AGENT}/book/1`, 'c1'.repeat(32))]) expect([r.code, envelope(r).error?.code]).toEqual([2, 'INTERVENTION_MALFORMED']);
    expect(g.gateway.seen).toEqual([]);
  });

  it('a gateway that writes something else gets no signature for it', async () => {
    const g = await start(PRINCIPAL, { existing });
    const other = await startSpecStub({
      'POST /v1/governance': ({ body }) => (body.operations[0].type === 'create_data_account' ? { status: 409, body: { error: 'exists', code: 'DATA_ACCOUNT_EXISTS' } }
        : honestGovernance({ ...body.operations[0], entries: ['7b7d', '7b7d'] }, PRINCIPAL, { id: OP, publicKey: body.signer_public_key })),
      'POST /v1/governance/{id}/signature': () => ({ body: { status: 'completed', tx_hash: TX } }),
    });
    open.push(other);
    const r = await certen(['--json', 'agent', 'issue-grant', '--identity', PRINCIPAL, '--document', g.save('doc.json', documentOf('grant').document), '--sign-with', 'dev', '--yes'], { home: g.home, apiUrl: other.url });
    expect([r.code, envelope(r).error?.code]).toEqual([1, 'SIGNING_DATA_MISMATCH']);
    expect(other.seen.filter((q) => q.path.endsWith('/signature'))).toEqual([]);
  });
});
