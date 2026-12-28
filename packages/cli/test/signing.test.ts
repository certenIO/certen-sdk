import { createPublicKey, verify } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { reconstructSigning } from '@certen.io/proof-verify';
import { honestIntent, honestGovernance, honestCosign } from '../../sdk/test/helpers/honest-gateway.js';
import { KERNEL } from '../../sdk/test/helpers/honest-kernel.js';
import { PAIRS, RELEASE } from '../../sdk/test/helpers/kernel-moving.js';
import { broken, control, cosignData, payment, CODE, PAYEE, VERIFIER } from '../../sdk/test/helpers/kernel-pending.js';

/**
 * Sign what you see, through the CLI.
 *
 * Every command that signs locally rebuilds the transaction the gateway returned, matches it to the request, prints what the signature
 * will authorise, and only then signs. A gateway that returns anything else gets no signature and the command exits 1 with
 * SIGNING_DATA_MISMATCH. A bare hash is never signed: `--sign-with` + `--hash` is refused by name (exit 2), with no option to override.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'index.js');
const run = promisify(execFile);
const ID = '11111111-2222-4333-8444-555555555555';
const ADI = 'acc://sign-test.acme';
const ABSTRACT = `0x${'ab'.repeat(20)}`;
const TO = `0x${'be'.repeat(20)}`;
const real = JSON.parse(readFileSync(join(HERE, '..', '..', 'verify', 'test', 'fixtures', 'signing-vectors.json'), 'utf8')).vectors.find((v: any) => v.label === 'four-leg');
const TXID = real.txid.match(/[0-9a-f]{64}/)[0];

interface Req { method: string; path: string; body?: any }
type Out = { status?: number; body?: unknown };
async function stub(handler: (e: Req) => Promise<Out> | Out) {
  const seen: Req[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const e: Req = { method: req.method ?? 'GET', path: (req.url ?? '').split('?')[0], body: raw ? JSON.parse(raw) : undefined };
      seen.push(e);
      Promise.resolve(handler(e)).then((out) => { res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body ?? {})); })
        .catch(() => { res.statusCode = 500; res.end('{}'); });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

interface Run { stdout: string; stderr: string; code: number }
async function certen(args: string[], url: string, home: string): Promise<Run> {
  const env = { ...(process.env as Record<string, string>), HOME: home, USERPROFILE: home, CERTEN_API_URL: url, CERTEN_API_KEY: 'ck_live_test' };
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env, encoding: 'utf8', cwd: home, timeout: 60000 });
    return { stdout, stderr, code: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code: e.code ?? -1 };
  }
}
/** A home with a key called `dev`, and that key's public key. */
async function homeWithKey(): Promise<{ home: string; publicKey: string }> {
  const home = mkdtempSync(join(tmpdir(), 'certen-sign-'));
  const r = await certen(['--json', 'keys', 'generate', '--name', 'dev', '--no-passphrase'], 'http://127.0.0.1:1', home);
  const out = JSON.parse(r.stdout.trim()).data as { public_key?: string; publicKey?: string };
  return { home, publicKey: (out.public_key ?? out.publicKey)! };
}
const errorOf = (r: Run) => (JSON.parse(r.stdout.trim()) as { error?: { code: string; details?: any } }).error;

const identity = { id: ID, adi_url: ADI, book_url: `${ADI}/book`, key_page_url: `${ADI}/book/1`, status: 'active', can_sign: true, credit_balance: 500, chain_accounts: [{ chain_id: '11155111', address: ABSTRACT, status: 'deployed' }], created_at: '2026-01-01T00:00:00Z' };
const blobs = (tx: any) => tx.body.entry.data.map((h: string) => JSON.parse(Buffer.from(h, 'hex').toString()));
const setBlobs = (tx: any, b: unknown[]) => { tx.body.entry.data = b.map((x) => Buffer.from(JSON.stringify(x)).toString('hex')); };

const CREATE = ['--json', 'tx', 'create', '--identity', ID, '--to-chain', 'ethereum-sepolia', '--from', ABSTRACT, '--to', TO, '--amount', '0.001', '--sign-with', 'dev', '--no-wait', '--force'];
/** The ledger of a partition at this level of Accumulate; null: one that cannot be read. */
const ledger = (e: Req, level: number | null) => ({ jsonrpc: '2.0', id: (e.body as any).id, result: { lastBlockTime: new Date().toISOString(), account: { type: 'systemLedger', url: (e.body as any).params.scope,
  activations: level === null ? 'x' : [{ block: 3, version: 'v2-jiuquan' }, ...Array.from({ length: level }, (_, i) => ({ block: 5 + i, version: 'v2-kourou', kourouPatch: i + 1 }))] } } });
const isOpen = (e: Req) => e.path === '/v1/transaction' && e.method === 'POST';
const sigPosts = (g: { seen: Req[] }) => g.seen.filter((e) => e.path.endsWith('/signature') && e.method === 'POST');

describe('tx create --sign-with', () => {
  it('signs the transaction it asked for, and shows what the signature authorises before signing', async () => {
    const { home } = await homeWithKey();
    const g = await stub((e) => {
      if (e.path === `/v1/identity/${ID}`) return { body: identity };
      if (isOpen(e)) return honestIntent(e.body, { adiUrl: ADI });
      return { body: { ok: true, intent_id: 'intent-1', status: 'submitted' } };
    });
    try {
      const r = await certen(CREATE, g.url, home);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toMatch(/You are about to sign: cross-chain intent \(intent intent-1\)/);
      expect(r.stderr).toMatch(/plain transfer to 0xbebebebebebebebebebebebebebebebebebebebe, value 1000000000000000 wei/i);
      expect(sigPosts(g)).toHaveLength(1);
    } finally { await g.close(); }
  }, 120000);

  it('signs the hash it recomputed, not one the answer names somewhere else', async () => {
    const { home, publicKey } = await homeWithKey();
    let right = '';
    const g = await stub(async (e) => {
      if (e.path === `/v1/identity/${ID}`) return { body: identity };
      if (!isOpen(e)) return { body: { ok: true, intent_id: 'intent-1', status: 'submitted' } };
      const h = await honestIntent(e.body, { adiUrl: ADI });
      const { hash_to_sign, ...sd } = (h.body as any).signing_data;
      right = hash_to_sign;
      return { ...h, body: { ...(h.body as object), signing_data: { ...sd, data_for_signature: right }, signingData: { hashToSign: 'cd'.repeat(32), dataToSign: 'cd'.repeat(32) } } };
    });
    try {
      const r = await certen(CREATE, g.url, home);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' });
      const { signature } = sigPosts(g)[0]!.body as { signature: string };
      expect([right, 'cd'.repeat(32)].map((x) => verify(null, Buffer.from(x, 'hex'), key, Buffer.from(signature, 'hex')))).toEqual([true, false]);
    } finally { await g.close(); }
  }, 120000);

  it('refuses a transaction whose recipient was swapped, even with every hash recomputed to match: exit 1, nothing signed', async () => {
    const { home } = await homeWithKey();
    const g = await stub(async (e) => {
      if (e.path === `/v1/identity/${ID}`) return { body: identity };
      if (!isOpen(e)) return { body: { ok: true } };
      const h = await honestIntent(e.body, { adiUrl: ADI });
      const sd = (h.body as any).signing_data;
      const b = blobs(sd.transaction);
      b[1].legs[0].executionPayload.target = `0x${'dd'.repeat(20)}`;
      setBlobs(sd.transaction, b);
      const { initiator, ...header } = sd.transaction.header;
      const r = reconstructSigning({ header, body: sd.transaction.body }, sd.signature_metadata);
      sd.transaction.header = { ...header, initiator: r.signatureMetadataHash };
      sd.transaction_hash = r.transactionHash;
      sd.hash_to_sign = r.hashToSign;
      return h;
    });
    try {
      const r = await certen(CREATE, g.url, home);
      expect(r.code).toBe(1);
      expect(errorOf(r)).toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'legs[0].target' } });
      expect(sigPosts(g)).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);

  it('refuses a gateway that returns only a hash, as every gateway did before: nothing to check, nothing signed', async () => {
    const { home } = await homeWithKey();
    const g = await stub((e) => {
      if (e.path === `/v1/identity/${ID}`) return { body: identity };
      if (isOpen(e)) return { status: 201, body: { intent_id: 'intent-1', signing_data: { hash_to_sign: 'ab'.repeat(32) } } };
      return { body: { ok: true } };
    });
    try {
      const r = await certen(CREATE, g.url, home);
      expect(r.code).toBe(1);
      expect(errorOf(r)?.code).toBe('SIGNING_DATA_ABSENT');
      expect(sigPosts(g)).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);
});

describe('a bare hash is never signed', () => {
  it('tx sign --sign-with --hash is refused by name, exit 2, and contacts no gateway', async () => {
    const { home } = await homeWithKey();
    const g = await stub(() => ({ body: {} }));
    try {
      const r = await certen(['--json', 'tx', 'sign', 'intent-1', '--sign-with', 'dev', '--hash', 'ab'.repeat(32)], g.url, home);
      expect(r.code).toBe(2);
      expect(errorOf(r)?.code).toBe('BLIND_SIGNING_REFUSED');
      expect(g.seen).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);

  it('pending submit and governance sign refuse it too', async () => {
    const { home } = await homeWithKey();
    const g = await stub(() => ({ body: {} }));
    try {
      for (const args of [['pending', 'submit', 'sr-1'], ['governance', 'sign', 'gov-1']]) {
        const r = await certen(['--json', ...args, '--sign-with', 'dev', '--hash', 'ab'.repeat(32)], g.url, home);
        expect(r.code, args.join(' ')).toBe(2);
        expect(errorOf(r)?.code).toBe('BLIND_SIGNING_REFUSED');
      }
      expect(g.seen).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);

  it('a signature made elsewhere is still accepted (--signature, --public-key)', async () => {
    const { home } = await homeWithKey();
    const g = await stub(() => ({ body: { status: 'submitted' } }));
    try {
      const r = await certen(['--json', 'tx', 'sign', 'intent-1', '--signature', 'ab'.repeat(64), '--public-key', '11'.repeat(32)], g.url, home);
      expect(r.code).toBe(0);
      expect(g.seen[0].path).toBe('/v1/transaction/intent-1/signature');
    } finally { await g.close(); }
  }, 120000);
});

describe('tx inspect', () => {
  it('recomputes every hash and prints what a signature would authorise, signing nothing', async () => {
    const { home } = await homeWithKey();
    const opened = await honestIntent({ intent: { adiUrl: ADI, toChain: 'ethereum-sepolia', toAddress: TO, amount: '0.001' }, signer_public_key: '11'.repeat(32) }, { intentId: 'intent-1' });
    const g = await stub((e) => (e.path === '/v1/transaction/intent-1' ? { body: { intent_id: 'intent-1', status: 'signing_required', signing_data: (opened.body as any).signing_data } } : { body: {} }));
    try {
      const r = await certen(['--json', 'tx', 'inspect', 'intent-1'], g.url, home);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toMatch(/You are about to sign/);
      expect(JSON.parse(r.stdout.trim()).data).toMatchObject({ intent_id: 'intent-1', matched_to_request: false });
      expect(sigPosts(g)).toHaveLength(0);
      // with the request, it is matched too: another recipient is refused
      const wrong = await certen(['--json', 'tx', 'inspect', 'intent-1', '--intent', JSON.stringify({ adiUrl: ADI, toChain: 'ethereum-sepolia', toAddress: `0x${'dd'.repeat(20)}`, amount: '0.001' })], g.url, home);
      expect(wrong.code).toBe(1);
      expect(errorOf(wrong)?.code).toBe('SIGNING_DATA_MISMATCH');
    } finally { await g.close(); }
  }, 120000);
});

describe('governance <operation> --sign-with', () => {
  const ADD = ['--json', 'governance', 'add-key', '--identity', ADI, '--public-key-hash', 'cc'.repeat(32), '--sign-with', 'dev'];

  it('signs the key change it asked for', async () => {
    const { home, publicKey } = await homeWithKey();
    const g = await stub((e) => (e.path === '/v1/governance' && e.method === 'POST' ? honestGovernance(e.body.operations[0], ADI, { publicKey }) : { body: { status: 'submitted' } }));
    try {
      const r = await certen(ADD, g.url, home);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stderr).toMatch(/You are about to sign: updateKeyPage/);
      expect(g.seen.filter((x) => x.path.endsWith('/signature'))).toHaveLength(1);
    } finally { await g.close(); }
  }, 120000);

  it('refuses a transaction that adds a different key: exit 1, nothing signed', async () => {
    const { home, publicKey } = await homeWithKey();
    const g = await stub((e) => (e.path === '/v1/governance' && e.method === 'POST'
      ? honestGovernance({ type: 'add_key', public_key_hash: 'ee'.repeat(32) }, ADI, { publicKey }) : { body: {} }));
    try {
      const r = await certen(ADD, g.url, home);
      expect(r.code).toBe(1);
      expect(errorOf(r)).toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'transaction.body.operation' } });
      expect(g.seen.filter((x) => x.path.endsWith('/signature'))).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);
});

describe('pending sign --sign-with', () => {
  const SIGN = (key: string) => ['--json', 'pending', 'sign', TXID, '--identity', 'acc://panel.acme', '--signer-url', 'acc://panel.acme/book/1', '--public-key', key, '--sign-with', 'dev'];

  it('co-signs the transaction it named, after rebuilding it', async () => {
    const { home, publicKey } = await homeWithKey();
    const g = await stub((e) => (e.path === '/v1/sign' ? honestCosign(real, { publicKey, signer: 'acc://panel.acme/book/1' }) : { body: { status: 'submitted' } }));
    try {
      const r = await certen(SIGN(publicKey), g.url, home);
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(sigPosts(g)).toHaveLength(1);
    } finally { await g.close(); }
  }, 120000);

  it('refuses when the gateway returns a different transaction than the hash named', async () => {
    const other = JSON.parse(readFileSync(join(HERE, '..', '..', 'verify', 'test', 'fixtures', 'signing-vectors.json'), 'utf8')).vectors.find((v: any) => v.label === 'two-leg');
    const { home, publicKey } = await homeWithKey();
    const g = await stub((e) => (e.path === '/v1/sign' ? honestCosign(other, { publicKey, signer: 'acc://panel.acme/book/1' }) : { body: { status: 'submitted' } }));
    try {
      const r = await certen(SIGN(publicKey), g.url, home);
      expect(r.code).toBe(1);
      expect(errorOf(r)).toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'transaction_hash' } });
      expect(sigPosts(g)).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);

  it('`pending sign` and `keys sign` take the word for a move from the context, say it, and sign nothing without it', async () => {
    const { home, publicKey } = await homeWithKey(), page = 'acc://panel.acme/book/1';
    const tx = await control([PAIRS.A9, PAIRS.C9].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })));
    const list = join(home, 'release.json'), context = join(home, 'context.json'), data = join(home, 'sd.json');
    writeFileSync(list, JSON.stringify(RELEASE));
    writeFileSync(data, JSON.stringify(cosignData(tx, 'approve', page, publicKey)));
    for (const [movingTo, code] of [[undefined, 1], ['BVN3', 1], ['BVN2', 0]] as const) {
      writeFileSync(context, JSON.stringify({ partition: 'BVN1', paymentPartition: 'BVN1', currentVerifiers: { [`84532:${KERNEL}`]: [PAIRS.A.address, PAIRS.C.address] }, movingTo }));
      const g = await stub((e) => (e.body?.method === 'query' ? { body: ledger(e, 2) } : e.path === '/v1/sign' ? honestCosign(tx, { publicKey, signer: page, vote: 'accept' }) : { body: { status: 'submitted' } }));
      try {
        const pending = await certen([...SIGN(publicKey).map((x) => (x === TXID ? tx.txid : x)), '--vote', 'approve', '--release', list, '--context', context, '--accumulate-rpc', g.url], g.url, home);
        const keys = await certen(['--json', 'keys', 'sign', '--name', 'dev', '--signing-data', `@${data}`, '--existing', '--release', list, '--context', context], g.url, home);
        expect([movingTo, pending.code, sigPosts(g).length, keys.code], pending.stdout + pending.stderr + keys.stdout + keys.stderr).toEqual([movingTo, code, code ? 0 : 1, code]);
        for (const r of [pending, keys]) {
          if (code) expect(errorOf(r)?.message).toMatch(/A9 .*reads partition BVN2, but/);
          else expect(r.stderr).toMatch(/nothing until Accumulate has moved the account to BVN2/);
        }
      } finally { await g.close(); }
    }
  }, 120000);

  it('`pending sign` asks which level of Accumulate runs now, and says no yes to a change that nothing can prove at it', async () => {
    const { home, publicKey } = await homeWithKey(), page = 'acc://panel.acme/book/1';
    const tx = await control([PAIRS.A, PAIRS.C].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })));
    const list = join(home, 'release.json'), context = join(home, 'context.json');
    writeFileSync(list, JSON.stringify(RELEASE));
    writeFileSync(context, JSON.stringify({ partition: 'BVN1', paymentPartition: 'BVN1', currentVerifiers: { [`84532:${KERNEL}`]: [PAIRS.OLD.address] }, updateLevel: 0 }));
    for (const [level, vote, code] of [[1, 'approve', 'kernel_update_level'], [null, 'approve', 'kernel_update_level_unknown'], [0, 'approve', undefined], [1, 'reject', undefined]] as const) {
      const g = await stub((e) => (e.body?.method === 'query' ? { body: ledger(e, level) } : e.path === '/v1/sign' ? honestCosign(tx, { publicKey, signer: page, vote: vote === 'approve' ? 'accept' : vote }) : { body: { status: 'submitted' } }));
      try {
        const r = await certen([...SIGN(publicKey).map((x) => (x === TXID ? tx.txid : x)), '--vote', vote, '--release', list, '--context', context, '--accumulate-rpc', g.url], g.url, home);
        expect([level, vote, r.code === 0 ? undefined : errorOf(r)?.details?.rule, sigPosts(g).length], r.stdout + r.stderr).toEqual([level, vote, code, code ? 0 : 1]);
      } finally { await g.close(); }
    }
  }, 120000);

  it('a yes to a change of control needs the list or the switch, and a second hash under the other name is never signed', async () => {
    const { home, publicKey } = await homeWithKey();
    const tx = await control(), pay = await payment();
    const list = join(home, 'release.json');
    writeFileSync(list, JSON.stringify({ kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: CODE, name: 'V1' }], somebodySigns: [VERIFIER] } } }));
    const vote = async (named: typeof tx, extra: string[], change: object = {}) => {
      const g = await stub((e) => {
        if (e.path !== '/v1/sign') return { body: { status: 'submitted' } };
        const r = honestCosign(named, { publicKey, signer: 'acc://panel.acme/book/1', vote: 'accept' });
        return { ...r, body: { ...r.body, signing_data: { ...r.body.signing_data, ...change } } };
      });
      try {
        const r = await certen([...SIGN(publicKey).map((x) => (x === TXID ? named.txid : x)), '--vote', 'approve', ...extra], g.url, home);
        return { code: r.code, signed: sigPosts(g).length, said: r.stderr, error: r.code === 0 ? undefined : errorOf(r) };
      } finally { await g.close(); }
    };
    expect(await vote(tx, [])).toMatchObject({ code: 1, signed: 0, error: { code: 'SIGNING_DATA_MISMATCH' } });
    // With the partition named, nobody asks an Accumulate node for it: no test asks the public one.
    expect((await vote(tx, ['--release', list, '--partition', 'BVN1'])).signed).toBe(1);
    const known = await vote(tx, ['--accept-unlisted-verifiers']);
    expect(known).toMatchObject({ code: 0, signed: 1 });
    expect(known.said).toContain(`WARNING: ${VERIFIER}`);
    expect(known.said).toContain('that was signed before and has not run is void');
    const page = 'acc://panel.acme/book/1';
    const two = { hash_to_sign: cosignData(pay, 'approve', page, publicKey).data_for_signature, data_for_signature: cosignData(tx, 'approve', page, publicKey).data_for_signature };
    expect(await vote(pay, [], two)).toMatchObject({ code: 1, signed: 0, error: { code: 'SIGNING_DATA_MISMATCH' } });
  }, 120000);

  it('a waiting payment of a kernel account is shown in words and signed, yes or no; one that cannot be read, or another one, is only turned down', async () => {
    const { home, publicKey } = await homeWithKey();
    const tx = await payment();
    const unreadable = broken(tx);
    const vote = async (named: string, returned: typeof tx, v: 'approve' | 'reject') => {
      const g = await stub((e) => (e.path === '/v1/sign' ? honestCosign(returned, { publicKey, signer: 'acc://panel.acme/book/1', vote: v === 'approve' ? 'accept' : v }) : { body: { status: 'submitted' } }));
      try {
        const r = await certen([...SIGN(publicKey).map((a) => (a === TXID ? named : a)), '--vote', v], g.url, home);
        return { code: r.code, signed: sigPosts(g).length, said: r.stderr, error: r.code === 0 ? undefined : errorOf(r) };
      } finally { await g.close(); }
    };
    const yes = await vote(tx.txid, tx, 'approve');
    expect(yes, yes.said).toMatchObject({ code: 0, signed: 1 });
    expect(yes.said).toMatch(new RegExp(`a kernel payment[^]*on base-sepolia[^]*plain transfer to ${PAYEE}, value 1000 wei`));
    const no = await vote(tx.txid, tx, 'reject');
    expect(no, no.said).toMatchObject({ code: 0, signed: 1 });
    expect(no.said).toContain('a no to a kernel payment');
    expect(await vote(unreadable.txid, unreadable, 'approve')).toMatchObject({ code: 1, signed: 0, error: { code: 'SIGNING_DATA_MISMATCH' } });
    expect(await vote(unreadable.txid, unreadable, 'reject')).toMatchObject({ code: 0, signed: 1 });
    expect(await vote(tx.txid, await payment({ value: 1001n }), 'approve')).toMatchObject({ code: 1, signed: 0, error: { code: 'SIGNING_DATA_MISMATCH' } });
  }, 120000);

  it('without --sign-with it creates the request and warns, in the output, that the data was NOT checked when the gateway returned nothing to check', async () => {
    const { home, publicKey } = await homeWithKey();
    const g = await stub((e) => (e.path === '/v1/sign'
      ? { status: 201, body: { sign_request_id: 'sr-1', status: 'signing_required', signing_data: { data_for_signature: 'cd'.repeat(32), transaction_hash: TXID } } }
      : { body: {} }));
    try {
      const args = SIGN(publicKey).filter((a) => a !== '--sign-with' && a !== 'dev');
      const r = await certen(args, g.url, home);
      expect(r.code).toBe(0);
      expect(r.stderr).toMatch(/WARNING: the signing data was NOT checked \(SIGNING_DATA_ABSENT\)/);
      expect(JSON.parse(r.stdout.trim()).data.signing_unchecked.code).toBe('SIGNING_DATA_ABSENT');
    } finally { await g.close(); }
  }, 120000);

  it('refuses --sign-with for an inbox id, which does not name the transaction', async () => {
    const { home, publicKey } = await homeWithKey();
    const g = await stub(() => ({ body: {} }));
    try {
      const r = await certen(['--json', 'pending', 'sign', '046db52f-3828-4116-93ce-ce0aea04a244', '--sign-with', 'dev', '--public-key', publicKey], g.url, home);
      expect(r.code).toBe(2);
      expect(errorOf(r)?.code).toBe('SIGN_WITH_NEEDS_TRANSACTION');
      expect(g.seen).toHaveLength(0);
    } finally { await g.close(); }
  }, 120000);
});

describe('pending sign where CERTEN keeps the key', () => {
  const [A, B] = ['0a'.repeat(32), '0b'.repeat(32)];
  const said = (...p: string[]) => ({ as_of: 'x', chain_id: 84532, kernel: `0x${'ab'.repeat(20)}`, payments: p.map((tx_hash) => ({ tx_hash })), message: 'm' });
  const go = async (list: object, flags: string[], json = true) => {
    const g = await stub((e) => {
      if (e.path !== '/v1/sign') return { status: 404, body: { error: 'x', code: 'NOT_FOUND' } };
      const seen = (e.body as any).control_voids_seen as string[] | undefined;
      const all = ((list as any).payments ?? []) as { tx_hash: string }[];
      if (!seen || all.some((p) => !seen.includes(p.tx_hash))) return { status: 409, body: { error: 'x', code: 'CONTROL_VOIDS_UNSEEN', control_voids: list } };
      return { status: 201, body: { sign_request_id: 'r1', status: 'submitted', signing_mode: 'provider', tx_hash: 'cd'.repeat(32) } };
    });
    const { home } = await homeWithKey();
    try {
      const r = await certen([...(json ? ['--json'] : []), 'pending', 'sign', '7c1e3b0a-5d2f-4c6e-9a1b-0e8f2d4a6b13', ...flags], g.url, home);
      return { r, sent: g.seen.filter((e) => e.path === '/v1/sign').map((e) => (e.body as any).control_voids_seen) };
    } finally { await g.close(); }
  };
  it('shows what a change of control takes away and signs nothing without a yes; then it sends exactly the list', async () => {
    const first = await go(said(A, B), []);
    expect([first.r.code, first.sent]).toEqual([2, [undefined]]);
    expect(first.r.stdout).toContain('CONFIRMATION_REQUIRED');
    for (const h of [A, B, 'chain 84532']) expect(first.r.stderr + first.r.stdout).toContain(h);
    // Nobody has said yes to anything here before, so an empty list is asked about too.
    const none = await go(said(), []);
    expect([none.r.code, none.sent]).toEqual([2, [undefined]]);
    expect((await go(said(), ['--yes'])).sent).toEqual([undefined, []]);
    const yes = await go(said(A, B), ['--yes']);
    expect([yes.r.code, yes.sent], yes.r.stdout + yes.r.stderr).toEqual([0, [undefined, [A, B]]]);
    expect(yes.r.stderr).toContain(A);
  }, 60_000);
  it('--yes does not answer for a list that CERTEN cannot give; --accept-unlisted-voids does', async () => {
    const unread = { listed: false, message: 'm' };
    const no = await go(unread, ['--yes']);
    expect([no.r.code, no.sent]).toEqual([2, [undefined]]);
    expect(no.r.stdout).toContain('KERNEL_VOIDS_UNKNOWN');
    const own = await go(unread, ['--accept-unlisted-voids']);
    expect([own.r.code, own.sent]).toEqual([0, [undefined, []]]);
  }, 60_000);
});

describe('keys sign', () => {
  it('refuses a bare hash by name, exit 2', async () => {
    const { home } = await homeWithKey();
    const r = await certen(['--json', 'keys', 'sign', '--name', 'dev', '--hash', 'ab'.repeat(32)], 'http://127.0.0.1:1', home);
    expect(r.code).toBe(2);
    expect(errorOf(r)?.code).toBe('BLIND_SIGNING_REFUSED');
  }, 120000);

  it('needs signing data when given nothing', async () => {
    const { home } = await homeWithKey();
    const r = await certen(['--json', 'keys', 'sign', '--name', 'dev'], 'http://127.0.0.1:1', home);
    expect(r.code).toBe(2);
    expect(errorOf(r)?.code).toBe('MISSING_SIGNING_DATA');
  }, 120000);

  it('rebuilds the signing data offline, shows what it authorises, and signs exactly the recomputed hash', async () => {
    const { home, publicKey } = await homeWithKey();
    const open = await honestIntent({ intent: { adiUrl: ADI, legs: [{ chainId: 11155111, toAddress: TO, amount: '0', contractCall: { target: TO } }] } }, { publicKey });
    const sd = (open.body as any).signing_data;
    const file = join(home, 'sd.json');
    writeFileSync(file, JSON.stringify(sd));
    const r = await certen(['--json', 'keys', 'sign', '--name', 'dev', '--signing-data', `@${file}`], 'http://127.0.0.1:1', home);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const data = JSON.parse(r.stdout.trim()).data;
    expect(data.hash_signed).toBe(sd.hash_to_sign);
    expect(r.stderr).toMatch(/You are about to sign/);
  }, 120000);

  it('signs nothing when the hash the gateway sent is not the one the transaction hashes to', async () => {
    const { home, publicKey } = await homeWithKey();
    const open = await honestIntent({ intent: { adiUrl: ADI, legs: [{ chainId: 11155111, toAddress: TO, amount: '0', contractCall: { target: TO } }] } }, { publicKey });
    const sd = { ...(open.body as any).signing_data, hash_to_sign: 'cd'.repeat(32) };
    const file = join(home, 'sd.json');
    writeFileSync(file, JSON.stringify(sd));
    const r = await certen(['--json', 'keys', 'sign', '--name', 'dev', '--signing-data', `@${file}`], 'http://127.0.0.1:1', home);
    expect(r.code).toBe(1);
    expect(errorOf(r)?.code).toBe('SIGNING_DATA_MISMATCH');
  }, 120000);
});
