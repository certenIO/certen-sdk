import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { CertenClient } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';
import { honestCosign } from '../../sdk/test/helpers/honest-gateway.js';
import { KERNEL } from '../../sdk/test/helpers/honest-kernel.js';
import { CODE, PAYEE, SECOND, VERIFIER, broken, control, payment, type Pending } from '../../sdk/test/helpers/kernel-pending.js';

/** The sign tools on a waiting payment of a kernel account: what it says comes from the transaction's own bytes, and nothing is signed here. */
async function call(name: string, args: Record<string, unknown>, tx: Pending, level: number | null = 0) {
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const q = JSON.parse(raw);
    // The operator's Accumulate node: no test asks the public one.
    if (q.method === 'network-status') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: { routing: { routes: [{ length: 1, partition: 'BVN1' }, { length: 1, value: 1, partition: 'BVN1' }] } } }));
    if (q.method === 'query') {
      const url = q.params.scope, activations = [{ block: 3, version: 'v2-jiuquan' }, ...Array.from({ length: level ?? 0 }, (_, i) => ({ block: 5 + i, version: 'v2-kourou', kourouPatch: i + 1 }))];
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: { account: { type: 'systemLedger', url, activations: level === null ? 'x' : activations }, lastBlockTime: new Date().toISOString() } }));
    }
    const v = q.vote;
    const out = honestCosign(tx, { publicKey: SECOND.publicKey, signer: SECOND.page, vote: v === 'approve' ? 'accept' : v });
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const client = new CertenClient({ apiKey: 'k', baseUrl: url, maxRetries: 0 });
    const env = { CERTEN_API_KEY: 'k', CERTEN_MCP_ALLOW_WRITES: '1', CERTEN_ACCUMULATE_RPC: url } as NodeJS.ProcessEnv;
    const res = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { identity: 'acc://bank.acme', signerUrl: SECOND.page, publicKey: SECOND.publicKey, confirm: true, ...args } } }, createHandlers({ env, client }));
    return JSON.parse((res?.result as { content: { text: string }[] }).content[0]!.text);
  } finally { srv.closeAllConnections?.(); srv.close(); }
}

describe('a waiting kernel payment', () => {
  it('certen_sign_create says what a yes pays, by transaction and by inbox id, and refuses one nobody can read or another one', async () => {
    const tx = await payment();
    for (const targetId of [tx.txid, 'f47ac10b-58cc-4372-a567-0e02b2c3d479']) {
      const out = await call('certen_sign_create', { targetId, vote: 'approve' }, tx);
      expect(out.signing).toMatchObject({ kind: 'kernel payment', legs: [{ target: PAYEE, valueWei: '1000' }] });
      const bad = await call('certen_sign_create', { targetId: targetId === tx.txid ? broken(tx).txid : targetId, vote: 'approve' }, broken(tx));
      expect(bad.signing).toBeUndefined();
      expect(bad.signing_check).toMatchObject({ ok: false, code: 'SIGNING_DATA_MISMATCH' });
    }
    expect((await call('certen_sign_create', { targetId: tx.txid, vote: 'approve' }, await payment({ value: 1001n }))).signing_check).toMatchObject({ ok: false, details: { field: 'transaction_hash' } });
  });

  it('an approve of a change of control needs the release list; there is no way past it here', async () => {
    const tx = await control();
    const bad = await call('certen_sign_create', { targetId: tx.txid, vote: 'approve' }, tx);
    expect(bad.signing).toBeUndefined();
    expect(bad.signing_check.message).toMatch(/no release list supplied/);
    const releaseList = { kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: CODE, name: 'V1' }], somebodySigns: [VERIFIER] } } };
    expect((await call('certen_sign_create', { targetId: tx.txid, vote: 'approve', releaseList }, tx)).signing).toMatchObject({ kind: 'kernel control change' });
    expect((await call('certen_sign_create', { targetId: tx.txid, vote: 'reject' }, tx)).signing.text[1]).toMatch(/WARNING/);
  });

  it('an approve of a change that nothing left on the account can prove at the level of Accumulate is refused', async () => {
    const old = { address: `0x${'d4'.repeat(20)}`, codeHash: `0x${'d4'.repeat(32)}`, name: 'A4', partition: 'BVN1' };
    const tx = await control([{ kind: 'add', addr: VERIFIER, codeHash: CODE }]);
    const context = { currentVerifiers: { [`84532:${KERNEL.toLowerCase()}`]: [old.address] } };
    const releaseList = { kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: CODE, name: 'V1' }, old], somebodySigns: [VERIFIER] } } };
    const ask = (level: number | null, vote = 'approve') => call('certen_sign_create', { targetId: tx.txid, vote, releaseList, context }, tx, level);
    expect((await ask(0)).signing).toMatchObject({ kind: 'kernel control change' });
    expect((await ask(1)).signing_check).toMatchObject({ ok: false, details: { rule: 'kernel_update_level' } });
    expect((await ask(null)).signing_check).toMatchObject({ ok: false, details: { rule: 'kernel_update_level_unknown' } });
    expect((await ask(1, 'reject')).signing).toMatchObject({ kind: 'kernel control change' });
  });

  it('certen_agent_cancel_by_reject_vote turns it down, also when nobody can read it', async () => {
    for (const tx of [await payment(), broken(await payment())]) {
      const out = await call('certen_agent_cancel_by_reject_vote', { txHash: tx.txid, subject: 'acc://seller-bot.acme', seat: 'seat:officer', reason: 'not a payment we know' }, tx);
      expect(out.signing.text[0]).toMatch(/^You are about to sign: a no to a kernel (payment|entry)/);
    }
  });
});
