import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CertenError } from '../src/index.js';
import { verifyBundle, verifyEvidence } from '../src/verify.js';
import { midnightComponentOf, observeMidnightTransaction } from '../src/midnight-evidence.js';

/**
 * A Midnight leg's outcome (S6): the bundle's `5_execution_proof_midnight` verified offline, then compared with the caller's own Midnight indexer and
 * node, as the validators' observer reads them.
 *
 * The bundle is the one the gateway served for CERTEN proof 58e2891e: 1.25 NIGHT executed on Midnight Preview by the account of acc://mn-e2e-mx8rssy0.acme
 * (transaction 723dcf8f, block 393785). The indexer and node answers are Preview's own, recorded for that transaction (Preview's public indexer and
 * node, 2026-12-04), and served here by a localhost indexer and node. Nothing is mocked.
 */
const bundle = JSON.parse(readFileSync(new URL('./fixtures/midnight-preview-bundle-58e2891e.json', import.meta.url), 'utf8'));
const chain = JSON.parse(readFileSync(new URL('./fixtures/midnight-preview-chain-723dcf8f.json', import.meta.url), 'utf8')) as {
  indexerResponse: { data: { transactions: Record<string, unknown>[] } };
  nodeResponses: Record<string, { result: unknown }>;
};
const component = midnightComponentOf(bundle)!;

type Answers = { indexer?: unknown; node?: Record<string, unknown> };
const servers: http.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

/** A localhost Midnight indexer (GraphQL) and node (JSON-RPC), answering as recorded unless told otherwise. */
async function midnight(answers: Answers = {}): Promise<{ indexer: string; node: string; asked: string[] }> {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (v: unknown) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      const msg = JSON.parse(body);
      if (req.url === '/api/v4/graphql') {
        asked.push(`indexer ${msg.variables.h}`);
        return json(answers.indexer ?? chain.indexerResponse);
      }
      asked.push(`node ${msg.method}`);
      const r = answers.node && msg.method in answers.node ? answers.node[msg.method] : chain.nodeResponses[msg.method]?.result;
      return json({ jsonrpc: '2.0', id: msg.id, result: r });
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { indexer: `${base}/api/v4/graphql`, node: base, asked };
}

const evidence = (b: unknown = bundle) => ({ bundle: b as Record<string, unknown>, portable: null });
const outcomeOf = (v: { layers: { id: string; verdict: string; reason?: string }[] }) => v.layers.find((l) => l.id === 'outcome')!;
const indexerWith = (change: (tx: Record<string, unknown>) => void) => {
  const r = structuredClone(chain.indexerResponse);
  change(r.data.transactions[0]!);
  return r;
};

describe('a Midnight bundle', () => {
  it('reads the recorded transaction as the validators observed it', async () => {
    const m = await midnight();
    const obs = await observeMidnightTransaction({ indexer: m.indexer }, component.tx_hash as string);
    expect(obs.height).toBe(393785n);
    expect(obs.status).toBe('SUCCESS');
    expect(obs.calls.map((c) => c.entryPoint)).toEqual(['execute']);
    expect(Buffer.from(obs.outputs[0]!.owner).toString('hex')).toBe('d2151183275ae9d6b7b42b8d9746c06f0b05926430eaff71614f6e29117d19e4');
    expect(obs.outputs[0]!.value).toBe(1250000n);
  });

  it('is verified when the component verifies and your indexer and node agree', async () => {
    const m = await midnight();
    const v = await verifyEvidence(evidence(), { midnightIndexer: m.indexer, midnightNode: m.node });
    const o = outcomeOf(v);
    expect(o.verdict).toBe('verified');
    expect(v.nodeConsulted).toBe(true);
    expect(v.midnightExecution?.verdict).toMatchObject({ state: 'verified', amount: '1250000', leaf: component.leaf });
    expect(v.midnightExecution?.chainCheck).toMatchObject({ ok: true, observed: { resultHash: component.result_hash, nodeBlockHash: component.block_hash, finalizedHeight: '394095' } });
    expect(m.asked).toEqual([`indexer ${component.tx_hash}`, 'node chain_getBlockHash', 'node chain_getFinalizedHead', 'node chain_getHeader']);
  });

  it('is not checked, never verified, without your own indexer and node', async () => {
    const v = await verifyEvidence(evidence());
    const o = outcomeOf(v);
    expect(o.verdict).toBe('not_checked');
    expect(o.reason).toContain('still the validators\' report');
    expect(v.midnightExecution?.verdict.state).toBe('verified');
    expect(v.midnightExecution?.chainCheck).toBeNull();
    expect(v.nodeConsulted).toBe(false);
  });

  it('is not checked by the synchronous verifyBundle, which cannot load Midnight\'s runtime', () => {
    const o = outcomeOf(verifyBundle(bundle));
    expect(o.verdict).toBe('not_checked');
    expect(o.reason).toContain('verifyEvidence');
  });

  it('fails when the component does not verify, and asks no one', async () => {
    const forged = structuredClone(bundle);
    forged.proof_components['5_execution_proof_midnight'].transfer.amount = '12500000';
    const m = await midnight();
    const v = await verifyEvidence(evidence(forged), { midnightIndexer: m.indexer, midnightNode: m.node });
    const o = outcomeOf(v);
    expect(o.verdict).toBe('failed');
    expect(o.reason).toContain('the leaf recomputed from the transfer');
    expect(v.overall).toBe('failed');
    expect(m.asked).toEqual([]);
  });

  const disagreements: [string, Answers, string][] = [
    ['your indexer saw another payment', { indexer: indexerWith((t) => { (t.unshieldedCreatedOutputs as { value: string }[])[0]!.value = '1250001'; }) }, 'hashes to'],
    ['your indexer saw another account state', { indexer: indexerWith((t) => { (t.contractActions as { state: string }[])[0]!.state += '00'; }) }, 'hashes to'],
    ['your indexer places it in another block', { indexer: indexerWith((t) => { (t.block as { hash: string }).hash = '11'.repeat(32); }) }, 'places the transaction in block'],
    ['your node has another block at that height', { node: { chain_getBlockHash: `0x${'22'.repeat(32)}` } }, 'your node\'s block 393785 is'],
    ['your node has no block at that height', { node: { chain_getBlockHash: null } }, 'your node has no block 393785'],
    ['your node has not finalized the block', { node: { chain_getHeader: { number: `0x${(393784).toString(16)}` } } }, 'finalized up to block 393784'],
  ];
  for (const [name, answers, reason] of disagreements) {
    it(`fails when ${name}`, async () => {
      const m = await midnight(answers);
      const v = await verifyEvidence(evidence(), { midnightIndexer: m.indexer, midnightNode: m.node });
      const o = outcomeOf(v);
      expect(o.verdict).toBe('failed');
      expect(o.reason).toContain(reason);
      expect(v.midnightExecution?.chainCheck?.ok).toBe(false);
    });
  }

  it('is an error, never a pass, when your indexer does not have the transaction', async () => {
    const m = await midnight({ indexer: { data: { transactions: [] } } });
    await expect(verifyEvidence(evidence(), { midnightIndexer: m.indexer, midnightNode: m.node })).rejects.toMatchObject({ code: 'MIDNIGHT_INDEXER_NO_TRANSACTION' });
  });

  it('is an error when your node cannot be reached, naming only its host', async () => {
    const m = await midnight();
    const node = 'http://127.0.0.1:9/secret-key-in-path';
    const err = await verifyEvidence(evidence(), { midnightIndexer: m.indexer, midnightNode: node, timeoutMs: 2000 }).catch((e) => e);
    expect(err).toBeInstanceOf(CertenError);
    expect(err.code).toBe('MIDNIGHT_NODE_UNREADABLE');
    expect(err.message).not.toContain('secret-key-in-path');
  });

  it('refuses half a source, and a source with a credential', async () => {
    const m = await midnight();
    await expect(verifyEvidence(evidence(), { midnightIndexer: m.indexer })).rejects.toMatchObject({ code: 'MIDNIGHT_SOURCE_INCOMPLETE' });
    await expect(verifyEvidence(evidence(), { midnightIndexer: m.indexer.replace('http://', 'http://user:pw@'), midnightNode: m.node }))
      .rejects.toMatchObject({ code: 'MIDNIGHT_SOURCE_INVALID' });
    expect(m.asked).toEqual([]);
  });
});
