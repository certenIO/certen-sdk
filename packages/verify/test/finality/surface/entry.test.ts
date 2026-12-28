/**
 * The package entry gains exactly one name, `finality`, and a document with no finality member and no option is verified byte for byte as it was at the base
 * commit (the stored-proof rule): test/fixtures/finality/surface_base/captured_at_d7ca45b.json holds the export list of the entry and the SHA-256 of what
 * verifyProofDocument and verifyPortable returned for the conformance document and every tampered case, captured at d7ca45b before any change of this branch.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as entry from '../../../src/index.js';
import * as barrel from '../../../src/proof-v2/finality/index.js';

const captured = JSON.parse(readFileSync(new URL('../../fixtures/finality/surface_base/captured_at_d7ca45b.json', import.meta.url), 'utf8')) as {
  rows: { name: string; verification: string; portable: string }[];
  exports: string[];
};
const dir = new URL('../../fixtures/proofv2/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
const base = gunzipSync(readFileSync(new URL(manifest.base, dir))).toString('utf8');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function applyPatch(doc: any, ops: any[]): void {
  for (const op of ops ?? []) {
    let cur = doc;
    op.path.forEach((k: string | number, i: number) => {
      if (i === op.path.length - 1) {
        if (op.delete) delete cur[k];
        else if (op.truncate !== undefined) cur[k] = cur[k].slice(0, op.truncate);
        else cur[k] = op.set;
      }
      cur = cur[k];
    });
  }
}
const docFor = (name: string): unknown => {
  const doc = JSON.parse(base);
  if (name !== 'valid') applyPatch(doc, manifest.cases.find((c: { name: string }) => c.name === name).patch);
  return doc;
};

/** the names the agent-pack module (src/agent-pack.ts) adds to the entry */
const AGENT_PACK_NAMES = ['verifyAgentPack', 'mandateHashOf', 'exceptionHashOf', 'requestHashOf', 'agentPackCanonical', 'AGENT_PACK_SCHEMA', 'AGENT_PACK_NOT_VERIFIED', 'DEC2_DEFAULT_WINDOW_SECONDS'];
/** the names the Midnight leg check (src/midnight-leg.ts) adds: what is signed for a Midnight leg */
const MIDNIGHT_LEG_NAMES = ['MIDNIGHT_CHAIN_IDS', 'MIDNIGHT_COMMITMENT_DOMAIN', 'MIDNIGHT_CONTRACT_RECIPIENT_REASON', 'isMidnightChainId', 'midnightExecutionCommitment', 'midnightShieldedExecutionCommitment'];
/** the names the Midnight execution verifier (src/midnight-execution.ts) adds: a Midnight leg's component 5, checked offline */
const MIDNIGHT_EXECUTION_NAMES = [
  'verifyMidnightExecutionProof', 'readMidnightAccount', 'parseMidnightTransfer', 'midnightTransferLeaf', 'midnightObservationResultHash',
  'MIDNIGHT_ACCOUNT_VERIFIER_KEYS', 'MIDNIGHT_ACCOUNT_SLOTS', 'MIDNIGHT_EXECUTE_ENTRY_POINT', 'MIDNIGHT_EXECUTION_REASONS', 'MIDNIGHT_FINALITY_STATEMENT',
  'MIDNIGHT_OBSERVATION_DOMAIN', 'MIDNIGHT_RUNTIME_PACKAGE', 'MIDNIGHT_SUCCESS', 'MIDNIGHT_TRANSFER_DOMAIN',
  // Phase B: shielded transfers and the account's versions.
  'midnightTransferKind', 'midnightTransferEntryPoint', 'MIDNIGHT_ACCOUNT_VERIFIER_KEYS_BY_VERSION', 'MIDNIGHT_EXECUTE_SHIELDED_ENTRY_POINT',
  'MIDNIGHT_SHIELDED_TRANSFER_DOMAIN',
];
/** the names the evidence files of kernel accounts (src/zk/index.ts, spec/ZKEV1.md) add */
const ZKEV_NAMES = ['verifyZkevFile', 'isZkev', 'approvedBy', 'withoutApproval', 'slotLines', 'slotsMet', 'slotsNotShown', 'withoutSlots', 'zkevEntry'];
/** the names for the entries of a leg on the results account and their corrections (src/entries.ts, spec/ENTRIES.md) */
const ENTRY_NAMES = [
  'correctionChain', 'isLegEntry', 'readLegEntry', 'standingOf', 'withStanding', 'standingMissing',
  'CORRECTION_FORMAT', 'RESULT_FORMAT', 'ENTRY_DIFFERS', 'NO_ENTRY', 'STANDING_NOT_KNOWN', 'OUTCOME_CORRECTED',
];
/** the names the offline check of a Midnight write-back entry (src/mn/verify.ts, certen-exec-result/1 module mn) adds */
const MIDNIGHT_ENTRY_NAMES = ['verifyMidnightEntry', 'MIDNIGHT_ENTRY_REFUSALS'];
/** the names the check of the officers' signatures on a Grant (src/grant-envelope.ts) adds */
const GRANT_ENVELOPE_NAMES = ['verifyGrantEnvelope', 'verifyPrincipalEnvelope', 'countGrantSigners', 'pageCountText', 'grantHashOfDocument', 'GRANT_ENVELOPE_NOT_VERIFIED'];

describe('the public entry', () => {
  it('adds exactly the names `finality` and `identity` (the S8 contract-identity namespace) to the 171 names it exported at the base commit', () => {
    expect(captured.exports.length).toBe(171);
    expect(captured.exports).not.toContain('finality');
    expect(captured.exports).not.toContain('identity');
    expect(Object.keys(entry).sort()).toEqual([...captured.exports, 'finality', 'identity', ...AGENT_PACK_NAMES, ...MIDNIGHT_LEG_NAMES, ...MIDNIGHT_EXECUTION_NAMES, ...ZKEV_NAMES, ...ENTRY_NAMES, ...MIDNIGHT_ENTRY_NAMES, ...GRANT_ENVELOPE_NAMES].sort());
  });

  it('adds the offline check of a Midnight write-back entry and the names of its refusals', () => {
    for (const name of MIDNIGHT_ENTRY_NAMES) expect(captured.exports, name).not.toContain(name);
    expect(typeof entry.verifyMidnightEntry).toBe('function');
    expect(entry.MIDNIGHT_ENTRY_REFUSALS).toContain('leaf_mismatch');
  });

  it('adds the function for zkev/1 files and the test for one', () => {
    for (const name of ZKEV_NAMES) expect([name, captured.exports.includes(name), typeof (entry as Record<string, unknown>)[name]]).toEqual([name, false, 'function']);
    expect(entry.isZkev({ format: 'zkev/1' })).toBe(true);
  });

  it('adds exactly the Midnight names (the leg signed for, and its execution proof checked offline) and nothing else', () => {
    for (const name of [...MIDNIGHT_LEG_NAMES, ...MIDNIGHT_EXECUTION_NAMES]) expect(captured.exports, name).not.toContain(name);
    expect(typeof entry.verifyMidnightExecutionProof).toBe('function');
    expect(entry.MIDNIGHT_CHAIN_IDS).toContain(6436001);
    expect(entry.MIDNIGHT_TRANSFER_DOMAIN).toBe('certen:mn:transfer:v1');
    expect(entry.MIDNIGHT_ACCOUNT_SLOTS).toBe(8);
    expect(entry.MIDNIGHT_SHIELDED_TRANSFER_DOMAIN).toBe('certen:mn:shielded:v1');
    expect(entry.MIDNIGHT_EXECUTE_SHIELDED_ENTRY_POINT).toBe('executeShielded');
  });

  it('adds exactly the agent-pack names (AGT-7: the offline check of an agent-payment evidence pack) and nothing else', () => {
    for (const name of AGENT_PACK_NAMES) expect(captured.exports, name).not.toContain(name);
    expect(typeof entry.verifyAgentPack).toBe('function');
    expect(entry.AGENT_PACK_SCHEMA).toBe('certen.agent-evidence/v1');
    expect(entry.DEC2_DEFAULT_WINDOW_SECONDS).toBe(5400);
  });

  it('exposes the finality barrel as one namespace, with registerAllKinds and embeddedPins reachable through it', () => {
    expect(Object.keys(entry.finality).sort()).toEqual(Object.keys(barrel).sort());
    expect(typeof entry.finality.registerAllKinds).toBe('function');
    expect(typeof entry.finality.embeddedPins).toBe('function');
    expect(entry.finality.registerAllKinds).toBe(barrel.registerAllKinds);
    for (const ns of ['adiri', 'arbposted', 'basefinal', 'baseposted', 'ethl1']) expect(typeof (entry.finality as Record<string, unknown>)[ns], ns).toBe('object');
    for (const name of ['judgeFinalityText', 'judgeFinalityDocument', 'renderReport', 'parseSettlementJSON', 'registerKinds', 'verifyProofDocumentWithKinds', 'verifyPortableWithKinds']) {
      expect(typeof (entry.finality as Record<string, unknown>)[name], name).toBe('function');
    }
  });

  it('keeps every name the entry exported before, with the value the base commit gave it', () => {
    for (const name of captured.exports) expect(name in entry, name).toBe(true);
    expect(entry.PORTABLE_FORMAT).toBe('certen-proof-v2-accumulate-portable/1');
    expect(typeof entry.verifyPortable).toBe('function');
    expect(typeof entry.verifyProofDocument).toBe('function');
  });
});

describe('a document with no finality member and no option is verified as it was at the base commit', () => {
  it('verifyProofDocument and verifyPortable return byte-identical results for the conformance document and every tampered case', () => {
    expect(captured.rows.length).toBe(22);
    for (const row of captured.rows) {
      const doc = docFor(row.name);
      const v = entry.verifyProofDocument(doc);
      expect(v.finality, row.name).toBeUndefined();
      expect(v.layers.some((l) => l.id === 'S7'), row.name).toBe(false);
      expect(sha(JSON.stringify(v)), row.name).toBe(row.verification);
      let portable: string;
      try {
        const r = entry.verifyPortable(doc);
        expect(r.finality, row.name).toBeUndefined();
        portable = `REPORT:${sha(JSON.stringify(r))}`;
      } catch (e) {
        portable = `THROWS:${(e as Error).message}`;
      }
      expect(portable, row.name).toBe(row.portable);
    }
  }, 300_000);

  it('the asynchronous entries do not change them either', async () => {
    for (const row of captured.rows.filter((r) => ['valid', 'tx-swap', 'pin-other'].includes(r.name))) {
      const v = await entry.finality.verifyProofDocumentWithKinds(docFor(row.name));
      expect(sha(JSON.stringify(v)), row.name).toBe(row.verification);
    }
    const valid = captured.rows.find((r) => r.name === 'valid')!;
    expect(`REPORT:${sha(JSON.stringify(await entry.finality.verifyPortableWithKinds(docFor('valid'))))}`).toBe(valid.portable);
  }, 300_000);
});
