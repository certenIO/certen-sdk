/**
 * The live golden: the first real Midnight payment's write-back entry, its release and its seven header bundles (state/vr/evidence/C12/
 * first-midnight-payment, files named by SHA-256), checked offline with this package's own Groth16 checkers and nothing else. Go's
 * pkg/zkevmn.Verify answers authorization verified (headers:bundle, kernel_state unverifiable) and execution attested with power 4 of
 * threshold 3 (zkevmn-check.go.txt); a one-byte flip in the middle of the entry is refused `entry`.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyMidnightEntry, MIDNIGHT_ENTRY_REFUSALS } from '../src/index.js';

const dir = new URL('./fixtures/mn/first-midnight-payment/', import.meta.url);
const read = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`files/${n}`, dir)));
const set = JSON.parse(readFileSync(new URL('sets/eb1a6607ad6fccc9dfbb3280a29836e7c32f006a0752c4aa9d125a8c2d0dd403.json', dir), 'utf8')) as {
  entry: string;
  release: string;
  bundles: { name: string; sha256: string }[];
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const entry = read(set.entry);
const release = read(set.release);
const bundles = set.bundles.map((b) => read(b.sha256));
const opt = { releaseSha256: new Uint8Array(createHash('sha256').update(release).digest()), bundles };

describe('the first real Midnight payment, verified offline', () => {
  it('holds files whose names are their SHA-256, and bundles whose entry hashes are the names the set gives', () => {
    for (const n of readdirSync(new URL('files/', dir))) expect(sha(read(n))).toBe(n);
    for (const [i, b] of set.bundles.entries()) expect(createHash('sha256').update(createHash('sha256').update(bundles[i]!).digest()).digest('hex')).toBe(b.name);
  });

  it('is authorized (verified from header bundles, kernel state not checkable offline) and attested by 4 of threshold 3, as Go answers', () => {
    const v = verifyMidnightEntry(entry, release, opt);
    expect(v.authorization).toMatchObject({ result: 'verified', reason: '', missing: '', labels: ['headers:bundle'], unverifiable: ['kernel_state'] });
    expect(v.execution).toMatchObject({
      result: 'attested', reason: '', threshold: 3, power: 4, labels: ['sharedNode'],
      recordId: '0x7fba6eaa8eccdec54773881b6f038395ba2347b16ef8d8e4fdbbb4a37d5ddbd7',
    });
    expect(v.execution.result).not.toBe('verified');
  });

  it('refuses the entry with one byte flipped in its middle, both verdicts `entry`', () => {
    const e = entry.slice();
    e[Math.floor(e.length / 2)]! ^= 1;
    const v = verifyMidnightEntry(e, release, opt);
    expect([v.authorization.result, v.authorization.reason, v.execution.result, v.execution.reason]).toEqual(['refused', 'entry', 'refused', 'entry']);
  });

  it('answers unverifiable{headers} without the last bundle, and refuses another release by its SHA-256', () => {
    const v = verifyMidnightEntry(entry, release, { ...opt, bundles: bundles.slice(0, -1) });
    expect([v.authorization.result, v.authorization.missing, v.execution.result]).toEqual(['unverifiable', 'headers', 'attested']);
    const w = verifyMidnightEntry(entry, release, { ...opt, releaseSha256: new Uint8Array(32) });
    expect([w.authorization.reason, w.execution.reason]).toEqual(['release:sha256', 'release:sha256']);
    expect(MIDNIGHT_ENTRY_REFUSALS).toContain('release:sha256');
  });
});
