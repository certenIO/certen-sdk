import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { identity } from '@certen.io/proof-verify';

/**
 * `certen proof verify-identity <@document> --outcome-file <file>` (WP-S8-CLI, TypeScript half): the contract identity (S8) of a leg on its own exit path,
 * 0 / 5 / 10 / 20 / 30 / 40 / 2 as the Go tool's table, one line per row. `certen proof verify` is not touched: its options are the three it had, and its own suite
 * (proof-verify.test.ts) is unchanged. The positive path (VERIFIED) needs a producer-exported outcome file and member, which this suite does not carry.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'dist', 'index.js');
const run = promisify(execFile);
const fixture = JSON.parse(readFileSync(join(HERE, '..', '..', 'verify', 'test', 'fixtures', 'finality', 'doc_report1', 'settlements', 'outcome_84532.json'), 'utf8')) as {
  chain: number;
  settlement: { block_hash: string; block_header_rlp: string; tx_hash: string; tx_inclusion_proof: { leaf_index: number; leaf_value: string; proof_nodes: string[] }; receipt_inclusion_proof: { leaf_value: string; proof_nodes: string[] } };
};
const b64hex = (s: string): string => '0x' + Buffer.from(s, 'base64').toString('hex');

/** The block number of an RLP-encoded header: item 8 of its list. */
function headerNumber(headerHex: string): number {
  const b = Buffer.from(headerHex.slice(2), 'hex');
  let o = 1 + (b[0]! - 0xf7); // a header is a long list (0xf8..0xff)
  for (let i = 0; i < 8; i++) {
    const t = b[o]!;
    o += t < 0x80 ? 1 : t < 0xb8 ? 1 + (t - 0x80) : t < 0xc0 ? 1 + (t - 0xb7) + Number(BigInt('0x' + b.subarray(o + 1, o + 1 + (t - 0xb7)).toString('hex'))) : 1;
  }
  const t = b[o]!;
  return t < 0x80 ? t : Number(BigInt('0x' + b.subarray(o + 1, o + 1 + (t - 0x80)).toString('hex')));
}

const word = (n: number): string => '0x' + n.toString(16).padStart(2, '0').repeat(32);
const hx = (b: Uint8Array): string => '0x' + Buffer.from(b).toString('hex');
/**
 * EWA-F70 (proof-verify 0.4.4): an outcome evidence states `anchor.bundleId`, the anchor the settled call consumed its leaf under (the one LeafConsumed of its receipt,
 * topic 1). This settlement's receipt carries no LeafConsumed, so the id is unbound for it and any 32-byte id is a well-formed statement; were there one, its id is the only one.
 */
const bundleIdOf = (): string => {
  const r = identity.receiptFromBytes(Buffer.from(fixture.settlement.receipt_inclusion_proof.leaf_value, 'base64'));
  const lc = r.logs.filter((l) => l.topics.length === 3 && hx(l.topics[0]!) === hx(identity.LEAF_CONSUMED_TOPIC0));
  return lc.length === 1 ? hx(lc[0]!.topics[1]!) : word(6);
};
/** The outcome evidence the validators recorded for a real FICTIONAL payment on Base Sepolia (DAX gate run 2, scene D-01): its settled call emits exactly one LeafConsumed. */
const REAL = gunzipSync(readFileSync(join(HERE, '..', '..', 'verify', 'test', 'fixtures', 'identity', 'ewa-f70', 'd01-gate-run-2.outcome-evidence.json.gz'))).toString('utf8');
const REAL_BUNDLE_ID = '0x2723c2455a7235f4c422b3b7ad8bba5dbd35b0ddd0ff34a1fa0a6c3ac16e04da';
function outcome(over: (e: Record<string, any>) => void = () => undefined): string {
  const s = fixture.settlement;
  const e: Record<string, any> = {
    chainId: fixture.chain,
    anchor: { bundleId: bundleIdOf(), batchRoot: word(1), batchOperationId: word(2), accumulateSetRoot: word(3), incarnation: word(4), certenSetRoot: word(5) },
    quorum: { thresholdNumerator: 2, thresholdDenominator: 3, validators: [{ address: '0x' + '11'.repeat(20), votingPower: '10', blsPublicKey: 'ab'.repeat(96) }] },
    member: {
      leaf: { status: 1, tx: s.tx_hash, blockNumber: headerNumber(s.block_header_rlp), blockHash: s.block_hash },
      adiUrl: 'acc://example.acme',
      transaction: {
        header: s.block_header_rlp, index: s.tx_inclusion_proof.leaf_index, transaction: b64hex(s.tx_inclusion_proof.leaf_value), transactionProof: s.tx_inclusion_proof.proof_nodes.map(b64hex),
        receipt: b64hex(s.receipt_inclusion_proof.leaf_value), receiptProof: s.receipt_inclusion_proof.proof_nodes.map(b64hex),
      },
    },
  };
  over(e);
  return JSON.stringify(e);
}

const dir = mkdtempSync(join(tmpdir(), 'certen-verify-identity-'));
let n = 0;
const file = (text: string): string => {
  const p = join(dir, `f${n++}.json`);
  writeFileSync(p, text);
  return p;
};
async function cli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const r = await run(process.execPath, [CLI, ...args], { env: { ...process.env, NO_COLOR: '1' } });
    return { code: 0, out: r.stdout, err: r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof x.code === 'number' ? x.code : -1, out: x.stdout ?? '', err: x.stderr ?? '' };
  }
}

describe('certen proof verify-identity', () => {
  it('states its own exit codes in its help, and the 5 that is not proof verify\'s NO_EVIDENCE', async () => {
    const r = await cli('proof', 'verify-identity', '--help');
    expect(r.code).toBe(0);
    expect(r.out).toContain('--outcome-file');
    expect(r.out).toContain('5 here is "not applicable"');
    expect(r.out).toContain('NO_EVIDENCE');
  });

  it('leaves `certen proof verify` with the three options it had', async () => {
    const r = await cli('proof', 'verify', '--help');
    expect(r.code).toBe(0);
    for (const o of ['--rpc', '--expect', '--govroot']) expect(r.out).toContain(o);
    expect(r.out).not.toContain('outcome-file');
    expect(r.out).not.toContain('contract-identity');
  });

  it('refuses a proof id or link, a missing outcome file and an unreadable file, each as proofverify: <error> with exit 2 (or a usage error)', async () => {
    const doc = file('{}');
    const a = await cli('proof', 'verify-identity', '11111111-2222-4333-8444-555555555555', '--outcome-file', file(outcome()));
    expect([a.code, a.out.startsWith('proofverify: verify-identity takes a portable proof document file')]).toEqual([2, true]);
    const b = await cli('proof', 'verify-identity', `@${doc}`);
    expect(b.code).not.toBe(0);
    const c = await cli('proof', 'verify-identity', `@${doc}`, '--outcome-file', join(dir, 'missing.json'));
    expect([c.code, c.out.startsWith('proofverify: ')]).toEqual([2, true]);
    const d = await cli('proof', 'verify-identity', `@${join(dir, 'missing.json')}`, '--outcome-file', file(outcome()));
    expect([d.code, d.out.startsWith('proofverify: ')]).toEqual([2, true]);
  });

  it('judges a document against the real settlement: the S7 report first, then one S8 row, and it never exits 0 without a member the verifier accepts', async () => {
    const out = file(outcome());
    for (const [doc, code, text] of [
      ['{}', undefined, 'contract identity: '],
      ['{"contractIdentity":null}', undefined, 'contract identity: '],
      ['{"contractIdentity":{"format":"certen-contract-identity/2"}}', 40, 'contract identity: REFUSED: contract_identity_evidence_unrecognised{'],
      ['{"contractIdentity":{"format":"certen-contract-identity/1","x":1}}', 2, 'proofverify: contractIdentity member'],
    ] as const) {
      const r = await cli('proof', 'verify-identity', `@${file(doc)}`, '--outcome-file', out);
      expect(r.code, `${doc}\n${r.out}\n${r.err}`).not.toBe(0);
      if (code !== undefined) expect(r.code, `${doc}
${r.out}`).toBe(code);
      expect(r.out, doc).toContain(text);
      expect(r.out, doc).not.toContain('VERIFIED at');
    }
  });

  it('an outcome evidence that settles nothing or is not an outcome evidence is exit 2 with no report', async () => {
    for (const bad of ['{', outcome((e) => { e['member'].leaf.status = 3; }), outcome((e) => { e['member'].leaf.blockNumber += 1; })]) {
      const r = await cli('proof', 'verify-identity', `@${file('{}')}`, '--outcome-file', file(bad));
      expect([r.code, r.out.startsWith('proofverify: '), r.out.includes('contract identity:')]).toEqual([2, true, false]);
    }
  });

  it('an outcome evidence without anchor.bundleId, or with one that is not 32 bytes, is exit 2 with no report (EWA-F70)', async () => {
    for (const [bad, text] of [
      [outcome((e) => { delete e['anchor'].bundleId; }), 'proofverify: anchor.bundleId is missing'],
      [outcome((e) => { e['anchor'].bundleId = '0x1234'; }), 'proofverify: anchor.bundleId is not 32 bytes of hex'],
    ] as const) {
      const r = await cli('proof', 'verify-identity', `@${file('{}')}`, '--outcome-file', file(bad));
      expect([r.code, r.out.startsWith(text), r.out.includes('contract identity:')], r.out).toEqual([2, true, false]);
    }
  });

  it('the real recorded outcome evidence reaches the S8 row, and the same file with one hex digit of its bundle id changed is refused by name with no S8 row (EWA-F70)', async () => {
    expect(REAL).toContain(`"bundleId":"${REAL_BUNDLE_ID}"`);
    const doc = file('{"contractIdentity":{}}');
    const ok = await cli('proof', 'verify-identity', `@${doc}`, '--outcome-file', file(REAL));
    expect(ok.out, ok.out).toContain('contract identity: ');
    expect(ok.out).not.toContain('outcome_bundle_id_mismatch');
    const at = REAL.indexOf(`"bundleId":"${REAL_BUNDLE_ID}"`) + '"bundleId":"0x'.length + 10;
    const tampered = `${REAL.slice(0, at)}${REAL[at] === '0' ? '1' : '0'}${REAL.slice(at + 1)}`;
    const r = await cli('proof', 'verify-identity', `@${doc}`, '--outcome-file', file(tampered));
    expect(r.code, r.out).toBe(2);
    expect(r.out).toMatch(new RegExp(`proofverify: outcome_bundle_id_mismatch: the outcome evidence states anchor.bundleId 0x[0-9a-f]{64}, and the settled call LeafConsumed names anchor ${REAL_BUNDLE_ID}`));
    expect(r.out).not.toContain('contract identity:');
    expect(r.out).not.toContain('VERIFIED at');
  });

  it('a document that is not one JSON object ends with the finality phase FAILED (exit 1) and no S8 row', async () => {
    const r = await cli('proof', 'verify-identity', `@${file('[1]')}`, '--outcome-file', file(outcome()));
    expect([r.code, r.out.includes('contract identity')]).toEqual([1, false]);
  });
});
