/** Entries of a results account, made here as the writer makes them, and an Accumulate node that shows that account. The bytes themselves are held to Go's in entries.test.ts. */
import { createHash } from 'node:crypto';

/* eslint-disable @typescript-eslint/no-explicit-any */
const canon = (v: any): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v !== null && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
export const entryHash = (b: Uint8Array): string => `0x${createHash('sha256').update(createHash('sha256').update(b).digest()).digest('hex')}`;
export const ACCOUNT = 'acc://certen-results.acme/execution-results';
export const BOOK = 'acc://certen-results.acme/writer-book';

/** What an answer of the verifier shows, as an entry says it. */
export const saysOf = (v: { outcome: any; effects: any; evidenceHash: string | null; evidenceSize: string | null }) => ({
  effects: v.effects, outcome: v.outcome, evidence: { format: 'zkev/1', location: `zkev/1/${v.evidenceHash!.slice(2)}`, sha256: v.evidenceHash, size: v.evidenceSize },
});
/** The same leg, but it did not run: another block, another evidence. */
export const notRun = (says: any, n = 1) => ({
  effects: { declaration: null, verdict: 'not_executed', which: [], why: null },
  evidence: { ...says.evidence, location: `zkev/1/${String(n).repeat(64)}`, sha256: `0x${String(n).repeat(64)}` },
  outcome: { ...says.outcome, block: { hash: `0x${'7'.repeat(64)}`, number: '74046999', timestamp: '1798000000' }, reason: 'window_passed', status: 'not_executed', transaction: null },
});
export const result = (actionKey: any, says: any): Buffer => Buffer.from(canon({ core: { actionKey, ...says, outcomeProof: null }, format: 'certen-exec-result/1', module: 'evm', signatures: [] }));
/** `before`: the bytes that it corrects. ruled: a person did, and no block was replaced. */
export const correct = (before: Buffer, says: any, ruled = false): Buffer => {
  const { core } = JSON.parse(before.toString());
  const { effects, evidence, outcome } = core;
  const { hash, number } = outcome.block;
  return Buffer.from(canon({
    core: { actionKey: core.actionKey, ...says, outcomeProof: null, corrects: entryHash(before), was: { effects, evidence, outcome }, replacedBlock: { found: ruled ? hash : `0x${'8'.repeat(64)}`, hash, number } },
    format: 'certen-exec-correction/1', module: 'evm', signatures: [],
  }));
};

export interface Shown { bytes: Uint8Array; /** the key book that signed it; null: the node does not show who did */ book?: string | null; vote?: string }
/** The answer of a node to one JSON-RPC body. `break`: what goes wrong. */
export function answerOf(entries: (Uint8Array | Shown)[], o: { behindMs?: number; short?: boolean; cut?: boolean; authorities?: object[]; missing?: boolean } = {}) {
  const list = entries.map((e) => (e instanceof Uint8Array ? { bytes: e } : e) as Shown);
  const tx = (i: number) => createHash('sha256').update(`entry ${i}`).digest('hex');
  const creation = { recordType: 'chainEntry', entry: tx(-1), value: { id: `acc://${tx(-1)}@certen-results.acme`, message: { transaction: { header: {}, body: { type: 'createDataAccount' } } } } };
  const records = [creation, ...list.map(({ bytes, book = BOOK, vote }, i) => ({
    recordType: 'chainEntry', index: i + 1, entry: tx(i),
    value: {
      id: `acc://${tx(i)}@${ACCOUNT.slice(6)}`,
      message: { type: 'transaction', transaction: o.cut && i === list.length - 1 ? undefined : { header: { principal: ACCOUNT }, body: { type: 'writeData', entry: { type: 'doubleHash', data: [Buffer.from(bytes).toString('hex')] } } } },
      signatures: { records: book === null ? [] : [{ account: { type: 'keyPage', url: `${book}/1` }, signatures: { records: [{ message: { type: 'signature', signature: { type: 'ed25519', publicKey: 'ab'.repeat(32), signer: `${book}/1`, signerVersion: 1, ...(vote ? { vote } : {}) } } }] } }] },
    },
  }))];
  return (body: string): object => {
    const { id, params: { scope, query } } = JSON.parse(body);
    if (o.missing || scope.toLowerCase() !== ACCOUNT) return { jsonrpc: '2.0', id, error: { code: -33404, message: `${scope} not found` } };
    if (!query) return { jsonrpc: '2.0', id, result: { recordType: 'account', account: { type: 'dataAccount', url: ACCOUNT, authorities: o.authorities ?? [{ url: BOOK }] } } };
    const { start, count } = query.range;
    const some = o.short && start > 0 ? [] : records.slice(start, start + count);
    return { jsonrpc: '2.0', id, result: { recordType: 'range', records: some, start, total: records.length + (o.short ? 1 : 0), lastBlockTime: new Date(Date.now() - (o.behindMs ?? 0)).toISOString() } };
  };
}
export const accountNode = (...a: Parameters<typeof answerOf>): typeof fetch => {
  const answer = answerOf(...a);
  return (async (_: unknown, init: { body: string }) => new Response(JSON.stringify(answer(init.body)), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
};
/** The transaction in which that node shows the entry with this place in the list. */
export const txOf = (i: number): string => createHash('sha256').update(`entry ${i}`).digest('hex');
