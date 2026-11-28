// EWA-F70: the outcome evidence's `anchor.bundleId` is bound to the chain, on REAL data. The fixture is the outcome evidence the validators recorded for a real FICTIONAL
// tokenized-deposit payment on Base Sepolia (DAX gate run 2, scene D-01; sha256 c54dc35d940d48c676d5ef0dd5df05c5a8a835db53e21c7222c3924df0c8fb6e of the uncompressed file):
// its settled call (the account's execute) emits exactly one LeafConsumed whose anchor id (topic 1) is the bundle id the file states. Before this check the reader never read the
// member, so a file with ONE hex digit of anchor.bundleId changed still built the leg and the S8 phase answered as if nothing changed (the tcl stranger saw exit 0, verified,
// S8 PENDING). Now the changed id is refused by name before any S8 row, and a file without the member is refused by the strict reader.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { keccak_256 } from '@noble/hashes/sha3';
import { describe, expect, it } from 'vitest';
import { identity } from '../../src/index.js';

const REAL = gunzipSync(readFileSync(fileURLToPath(new URL('../fixtures/identity/ewa-f70/d01-gate-run-2.outcome-evidence.json.gz', import.meta.url)))).toString('utf8');
const BUNDLE_ID = '0x2723c2455a7235f4c422b3b7ad8bba5dbd35b0ddd0ff34a1fa0a6c3ac16e04da';
/** the real file with one hex digit of the bundle id changed (the recorded tamper) */
const tampered = (): string => {
  const at = REAL.indexOf(`"bundleId":"${BUNDLE_ID}"`) + '"bundleId":"0x'.length + 10;
  return `${REAL.slice(0, at)}${REAL[at] === '0' ? '1' : '0'}${REAL.slice(at + 1)}`;
};
const leg = (text: string) => {
  const ev = identity.readOutcomeEvidence(text);
  return { ev, leg: identity.settlementFromOutcome(ev) };
};

describe('EWA-F70: anchor.bundleId of the outcome evidence is bound to the settled call', () => {
  it('the event signature is the manifest\'s LeafConsumed topic', () => {
    expect(Buffer.from(identity.LEAF_CONSUMED_TOPIC0).toString('hex')).toBe(Buffer.from(keccak_256(new TextEncoder().encode('LeafConsumed(bytes32,bytes32,bytes32)'))).toString('hex'));
    expect(Buffer.from(identity.LEAF_CONSUMED_TOPIC0).toString('hex')).toBe('f65d46899882fe56bab13370dcd464db22e179625c161992c07d962286f7ea73');
  });
  it('the real file: the stated bundle id is the anchor of the one LeafConsumed of the settled call (bound), and the leg context builds', () => {
    const { ev, leg: l } = leg(REAL);
    expect(ev.anchor.bundleId).toBe(BUNDLE_ID);
    const ctx = identity.legContextFromOutcome(ev, l, undefined);
    expect(identity.bindOutcomeBundleId(ev, ctx.tx!, ctx.receipt!)).toBe('bound');
  });
  it('one hex digit of anchor.bundleId changed: refused by name (outcome_bundle_id_mismatch), naming both ids', () => {
    const { ev, leg: l } = leg(tampered());
    expect(() => identity.legContextFromOutcome(ev, l, undefined)).toThrow(identity.OutcomeFileError);
    expect(() => identity.legContextFromOutcome(ev, l, undefined)).toThrow(new RegExp(`^outcome_bundle_id_mismatch: the outcome evidence states anchor.bundleId 0x[0-9a-f]{64}, and the settled call LeafConsumed names anchor ${BUNDLE_ID}$`));
  });
  it('the document judgement with the tampered file ends with proofverify: outcome_bundle_id_mismatch and no S8 row (never verified)', async () => {
    const j = await identity.judgeContractIdentityDocument(JSON.stringify({ contractIdentity: {} }), tampered());
    expect(j.s8).toBeUndefined();
    expect(j.exit).not.toBe(0);
    expect(j.text).toMatch(/proofverify: outcome_bundle_id_mismatch: /);
  });
  it('a file without anchor.bundleId, or with one that is not 32 bytes, is refused by the strict reader', () => {
    const drop = JSON.parse(REAL) as { anchor: Record<string, unknown> };
    delete drop.anchor['bundleId'];
    expect(() => identity.readOutcomeEvidence(JSON.stringify(drop))).toThrow(/anchor\.bundleId is missing/);
    const short = JSON.parse(REAL) as { anchor: Record<string, unknown> };
    short.anchor['bundleId'] = '0x1234';
    expect(() => identity.readOutcomeEvidence(JSON.stringify(short))).toThrow(/anchor\.bundleId is not 32 bytes of hex/);
  });
  it('a call with no single LeafConsumed of the called account is unbound here (step 3 then never lets S8 reach VERIFIED or PENDING)', () => {
    const { ev } = leg(REAL);
    expect(identity.bindOutcomeBundleId(ev, { to: new Uint8Array(20) }, { logs: [] })).toBe('unbound');
  });
});
