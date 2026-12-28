import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { correctionChain, readLegEntry, standingOf, verifyZkevFile, withStanding, type AccountRead, type LegEntry } from '../src/index.js';
import { ACCOUNT, BOOK, correct, entryHash, notRun, result, saysOf } from './helpers/entries.js';

/** The entries of a leg and their corrections (spec/ENTRIES.md), held to the bytes and the verdicts of the writer's own reader in Go. */
const dir = new URL('./fixtures/entries/', import.meta.url);
const raw = readFileSync(new URL('vectors.json', dir));
const go = JSON.parse(raw.toString()) as {
  entries: Record<string, string>; hashes: Record<string, string>; cases: { name: string; list: string[]; holds: string; chain: number }[]; refused: { name: string; bytes: string; other: boolean }[]; read: string[];
};
const utf8 = (s: string) => new TextEncoder().encode(s);
const read = (name: string): LegEntry => readLegEntry(utf8(go.entries[name]!))!;

describe('the bytes of Go', () => {
  it('are the ones of the manifest', () => expect(readFileSync(new URL('SHA256SUMS', dir), 'utf8').trim()).toMatch(new RegExp(`^${createHash('sha256').update(raw).digest('hex')} [ *]vectors.json$`)));
  it('every entry reads, with the hash that Go gives it', () => {
    expect(Object.keys(go.entries).length).toBeGreaterThan(35);
    for (const name of Object.keys(go.entries)) expect([name, read(name).hash, read(name).correction === null]).toEqual([name, go.hashes[name], name === 'first']);
    for (const s of go.read) expect(readLegEntry(utf8(s))).not.toBeNull();
  });
  it.each(go.refused.map((r) => [r.name, r] as const))('refused as Go refuses it: %s', (_, r) => {
    if (r.other) expect(readLegEntry(utf8(r.bytes))).toBeNull();
    else expect(() => readLegEntry(utf8(r.bytes))).toThrow(/^format/);
  });
  it('what is no entry at all is passed over', () => { for (const s of ['', 'x', 'null', '[]', '{}']) expect(readLegEntry(utf8(s))).toBeNull(); });
  it.each(go.cases.map((c) => [c.name, c] as const))('the chain, as Go follows it: %s', (_, c) => {
    const chain = correctionChain(read('first'), c.list.map(read));
    expect([chain.length, [read('first'), ...chain].at(-1)!.hash]).toEqual([c.chain, c.holds]);
  });
});

const base = (name: string) => readFileSync(new URL(`./fixtures/zk/bases/${name}.json`, import.meta.url));
const trusted = (JSON.parse(readFileSync(new URL('./fixtures/zk/core-vectors.json', import.meta.url), 'utf8')) as { name: string; trustedBlocks: { chainId: string; hash: `0x${string}` }[] }[]).find((v) => v.name === 'executed-7c69d584')!.trustedBlocks;
const v = await verifyZkevFile(base('executed-7c69d584'), { trustedBlocks: trusted });
const mine = saysOf(v);
const other = notRun(mine);
const account = (list: (Buffer | { bytes: Buffer; books: string[] | null })[]): AccountRead => ({ account: ACCOUNT, book: BOOK, entries: list.map((x, i) => ({ tx: String(i).padStart(64, '0'), data: [Buffer.isBuffer(x) ? x : x.bytes], books: Buffer.isBuffer(x) ? [BOOK] : x.books })) });
const first = result(v.actionKey, mine);
const wrong = result(v.actionKey, other);

describe('a file against the account', () => {
  it('the helper writes what the reader takes, with the hash of Accumulate', () => {
    expect(v.verdict).toBe('verified');
    expect(readLegEntry(first)).toMatchObject({ hash: entryHash(first), says: mine, correction: null });
    expect(readLegEntry(correct(first, other))!.correction!.corrects).toBe(entryHash(first));
  });
  it('the same outcome and no correction: it holds, and says so', () => {
    const r = withStanding(v, account([first]));
    expect(r).toMatchObject({ verdict: 'verified', standing: { state: 'holds', corrections: 0, ruled: false } });
    expect(r.summary.at(-1)).toMatch(/says the same outcome .* and no correction of it/);
  });
  it('who approved is said of a verified file only: not when the account that was named says something else, nothing, or cannot be read', () => {
    const names = { ...v, summary: [v.summary[0]!, 'Approved by acc://a.acme/book: page acc://a.acme/book/1.', ...v.summary.slice(1)] };
    const said = (r: { summary: string[] }) => r.summary.filter((x) => x.startsWith('Approved by')).length;
    expect(said(withStanding(names, account([first])))).toBe(1);
    expect(said(withStanding(names))).toBe(1);
    for (const read of [account([wrong]), account([])]) {
      const r = withStanding(names, read);
      expect([r.verdict, said(r)]).toEqual(['unverifiable', 0]);
      expect(r.summary.length).toBe(names.summary.length - 1);
      expect(r.summary.some((x) => /^(Asked for, and|The file's transaction says)/.test(x))).toBe(false);
    }
  });
  it('corrected later: refused by name, with what holds now and what was written first', () => {
    const r = withStanding(v, account([first, correct(first, other)]));
    expect(r).toMatchObject({ verdict: 'refused', reason: 'outcome_corrected', outcome: null, furtherApprovers: null, effects: null, intentProven: null, standing: { state: 'corrected', corrections: 1, ruled: false, first: { status: 'executed' }, now: { status: 'not_executed', reason: 'window_passed' } } });
    expect(r.summary).toEqual([expect.stringMatching(/^Refused: outcome_corrected\. Another outcome holds now .* Corrected once\. Written first: it ran, in transaction 0x.* What holds now: it did not run and no longer can \(window_passed\).* The chain has another block 74046825 now/)]);
  });
  it('it is a refusal also while the blocks of the file have no source', async () => {
    const open = await verifyZkevFile(base('executed-7c69d584'));
    expect([open.verdict, withStanding(open, account([first, correct(first, other)])).reason]).toEqual(['unverifiable', 'outcome_corrected']);
  });
  it('a person ruled: said in words', () => {
    const r = withStanding(v, account([first, correct(first, other, true)]));
    expect(r.standing).toMatchObject({ state: 'corrected', ruled: true, text: expect.stringMatching(/No block was replaced: .* a person ruled/) });
    const back = correct(correct(first, other, true), mine);
    expect(withStanding(v, account([first, correct(first, other, true), back])).standing).toMatchObject({ state: 'holds', ruled: false, text: expect.stringMatching(/In a correction before the last one a person ruled/) });
  });
  it('the file of the corrected outcome holds, and says what was written first', () => {
    const r = withStanding(v, account([wrong, correct(wrong, mine)]));
    expect(r).toMatchObject({ verdict: 'verified', standing: { state: 'holds', corrections: 1, first: { status: 'not_executed' }, now: { status: 'executed' } } });
    expect(r.summary.at(-1)).toMatch(/This is the outcome that holds now.* Corrected once\. Written first: it did not run/);
  });
  it('an outcome that came back holds, and the chain has no upper limit', () => {
    const list = [first];
    for (let i = 0; i < 24; i++) list.push(correct(list.at(-1)!, i % 2 ? mine : other));
    expect(withStanding(v, account(list)).standing).toMatchObject({ state: 'holds', corrections: 24 });
    expect(withStanding(v, account(list.slice(0, -1)))).toMatchObject({ verdict: 'refused', standing: { corrections: 23 } });
  });
  it('another file of the same outcome is the same outcome', () => {
    const elsewhere = { ...mine, evidence: { ...mine.evidence, sha256: `0x${'9'.repeat(64)}`, location: `zkev/1/${'9'.repeat(64)}` } };
    expect(standingOf(v, account([result(v.actionKey, elsewhere)]))!.state).toBe('holds');
  });
  it('an account that never said it: not established, by name', () => {
    expect(withStanding(v, account([wrong]))).toMatchObject({ verdict: 'unverifiable', reason: 'entry_differs', standing: { state: 'differs' } });
  });
  it('what others write, or another leg, or bytes that are none, count for nothing', () => {
    const by = (bytes: Buffer, ...books: string[]) => ({ bytes, books });
    const c = correct(first, other);
    for (const list of [[first, by(c, 'acc://evil.acme/book')], [first, Buffer.from(c.toString().replace('"signatures":[]', '"signatures":[ ]'))], [first, correct(result({ ...v.actionKey, legIndex: 1 }, mine), other)],
      [result({ ...v.actionKey, legIndex: 1 }, other), first], [Buffer.from('{}'), first]]) expect(standingOf(v, account(list))).toMatchObject({ state: 'holds', corrections: 0 });
    expect(standingOf(v, account([by(first, BOOK.toUpperCase().replace('ACC', 'acc'))]))!.state).toBe('holds');
  });
  it('an entry with a second item is none', () => {
    const a = account([first, correct(first, other)]) as Extract<AccountRead, { account: string }>;
    const two = { ...a, entries: a.entries.map((e, i) => (i === 1 ? { ...e, data: [...e.data, new Uint8Array(1)] } : e)) };
    expect(standingOf(v, two)).toMatchObject({ state: 'holds', corrections: 0 });
  });
  it.each([
    ['not read', undefined, /was not read here/],
    ['not to its end', { unreadable: 'it stopped at entry 7.' }, /could not be read to its end: it stopped/],
    ['nobody shows who signed an entry about this leg', account([first, { bytes: correct(first, other), books: null }]), /does not show who signed/],
    ['only another key book wrote of it', account([{ bytes: first, books: ['acc://old.acme/book'] }]), /another key book than/],
  ])('not known, and never "not corrected": %s', (_n, a, why) => {
    const r = withStanding(v, a);
    expect([r.standing!.state, r.standing!.corrections]).toEqual(['not_known', null]);
    expect(r.standing!.text).toMatch(/^Not known: whether this outcome was corrected later/);
    expect(r.standing!.text).toMatch(why);
    // Nobody asked: it is only said. The account was named: the check that was asked for is not made, and the outcome is not established.
    if (a === undefined) expect([r.verdict, r.reason, r.summary.at(-1)]).toEqual(['verified', null, r.standing!.text]);
    else expect([r.verdict, r.reason, r.summary[0]]).toEqual(['unverifiable', 'standing_not_known', `Not established: standing_not_known. ${r.standing!.text}`]);
  });
  it('no entry yet is said as that; an answer without an outcome has no standing', async () => {
    expect(withStanding(v, account([]))).toMatchObject({ verdict: 'unverifiable', reason: 'no_entry', standing: { state: 'no_entry', text: expect.stringMatching(/says nothing of this leg yet/) } });
    const open = await verifyZkevFile(base('executed-7c69d584'));
    expect(withStanding(open, account([]))).toMatchObject({ verdict: 'unverifiable', reason: open.reason });
    const refused = await verifyZkevFile(new TextEncoder().encode('{}'));
    expect(withStanding(refused, account([first]))).toEqual({ ...refused, standing: null });
  });
});

describe('certen-verify', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [new URL('../dist/bin/certen-verify.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), ...args], { encoding: 'utf8' });
  it('says that it does not know of corrections, and takes no entry for evidence', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const at = mkdtempSync(join((await import('node:os')).tmpdir(), 'certen-entry-'));
    writeFileSync(join(at, 'file.json'), base('executed-7c69d584'));
    writeFileSync(join(at, 'entry.json'), correct(first, other));
    const r = run(join(at, 'file.json'), ...trusted.flatMap((b) => ['--trusted-block', `${b.chainId}:${b.hash}`]));
    expect([r.status, r.stdout.trim().split('\n').at(-1)!.trim()]).toEqual([0, expect.stringMatching(/^Not known: whether this outcome was corrected later/)]);
    const e = run(join(at, 'entry.json'));
    expect([e.status, e.stderr]).toEqual([3, expect.stringMatching(/entry of the results account \(certen-exec-correction\/1\) and proves nothing/)]);
  });
});
