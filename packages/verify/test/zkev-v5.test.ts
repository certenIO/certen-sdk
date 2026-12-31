import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { join, sha256, unhex, word, words, ZERO, type Hex } from '../src/zk/bytes.js';
import { abiChains, directProofFor } from '../src/zk/kernel/abi.js';
import { accountId } from '../src/zk/kernel/address.js';
import { checkRecords } from '../src/zk/outcome/view.js';
import { checkReleaseList } from '../src/zk/release.js';
import { summaryOf } from '../src/zk/index.js';
import { Session } from '../src/zk/session.js';
import { checkStatement, mayBecome, mergeAgrees, versionOf, type Record } from '../src/zk/statement/statement.js';
import { decodeTransaction } from '../src/zk/statement/transaction.js';
import { EVENT } from '../src/zk/target/block.js';
import { MissingNode } from '../src/zk/target/trie.js';
import { at, blockOf, callOf, receiptOf } from './helpers/zkev-byte-cases.js';
import { LEDGER_EVENT, maker, OTHER, v5Cases, v5Row } from './helpers/zkev-v5-cases.js';

const load = (p: string): any => JSON.parse(readFileSync(new URL('../' + p, import.meta.url), 'utf8'));
const m = maker(load);
const refusal = (f: () => unknown): string => { try { f(); return 'ok'; } catch (e) { return (e as { reason?: string }).reason ?? (e as Error).constructor.name; } };
const WAS_V4 = 'executed-7c69d584';

describe('files of version 5', () => {
  for (const c of v5Cases()) {
    it(c.name, () => {
      const v = m.judge(m.make(c.base, c.change));
      expect([v.verdict, ...(v.reason === null ? [] : [v.reason])].join(' ') + (v.verdict === 'verified' ? ` +${v.trust.filter((t) => ['proof_checked_by_contract', 'rules_not_examined'].includes(t))}` : ''), v.detail ?? '')
        .toBe(c.want + (c.want === 'verified' ? ` +${c.trust}` : ''));
    }, 60_000);
  }
});

describe('the same files for the reference (tools/zkev/test_zkev.py)', () => {
  // Every text of more than 64 characters stands once, in `texts`, and its place in the file is "@" and its number.
  const texts = new Map<string, number>();
  const short = (v: any): any => (typeof v === 'string' ? (v.length <= 64 ? v : `@${texts.get(v) ?? texts.set(v, texts.size).get(v)!}`)
    : Array.isArray(v) ? v.map(short) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)])) : v);
  const lists: string[] = [];
  const place = (list: any): number => { const t = JSON.stringify(list); return lists.includes(t) ? lists.indexOf(t) : lists.push(t) - 1; };
  it('are those of the fixture. ZKEV_V5_WRITE=1 writes it', () => {
    const files = v5Cases().map((c) => {
      const x = m.make(c.base, c.change);
      const { evidenceHash, trust } = m.judge(x);
      return { name: c.name, want: c.want, trust: c.want === 'verified' ? trust : null, evidenceHash, good: x.good, trusted: x.trusted.map((t) => t.hash), chainId: x.core.leg.chainId, file: short(JSON.parse(new TextDecoder().decode(x.raw))), list: place(short(x.list)) };
    });
    const text = JSON.stringify({ files, lists: lists.map((l) => JSON.parse(l)), texts: [...texts.keys()] }) + '\n';
    const at = new URL('./fixtures/zk-v5/files.json', import.meta.url);
    if (process.env.ZKEV_V5_WRITE === '1') writeFileSync(at, text);
    expect(readFileSync(at, 'utf8') === text).toBe(true);
  }, 120_000);
});

describe('version 4 and version 5 stay apart', () => {
  const said = (v: { verdict: string; reason: string | null }): unknown => [v.verdict, v.reason];
  it('a file of version 4 is judged as before, also in a release that has both', () => {
    const same = m.judge(m.old(WAS_V4, (r) => r));
    expect(said(same)).toEqual(['verified', null]);
    const beside = m.judge(m.old('executed-control-cff7de37', (r) => r));
    expect(beside.checks.find((c) => c.id === 'statement')?.detail).toBe('P_intent version 4');
  });
  it('a proof of version 4 counts for nothing at a deployment for version 5, and the other way round', () => {
    expect(said(m.judge(m.old(WAS_V4, v5Row)))).toEqual(['refused', 'intent_proven_log']);
    const { statementVersion: _s, role: _r, rules: _l, batchProgramA: _a, batchProgramB: _b, ...rest } = v5Row(load('spec/release-list.json').releases[0].deployments[0]);
    const back = m.make(WAS_V4, { row: (r) => ({ ...rest, ...Object.fromEntries(Object.entries(r).filter(([k]) => k in rest)), allowedExecutorVersions: [9], requiredFlags: 17 }) });
    expect(said(m.judge(back))).toEqual(['refused', 'intent_proven_log']);
  });
});

describe('the release list with a deployment for version 5 (5.1)', () => {
  const given = (rows: (row: any) => any[]): string => {
    const list = structuredClone(load('spec/release-list.json'));
    const [first, ...rest] = list.releases[0].deployments;
    list.releases[0].deployments = [...rows(v5Row(first)), ...rest];
    return refusal(() => checkReleaseList(list));
  };
  const pair = (version: number, level: number): any => ({ version, level });
  const no = 'RangeError';
  const without = (key: string) => (r: any): any[] => { const { [key]: _x, ...rest } = r; return [rest]; };
  const c = (r: any): any => ({ ...r, adapter: OTHER, role: 'control' });
  const last = load('spec/release-list.json').releases[0].deployments.at(-1), OLD = { A: last.intentProgramA, B: last.intentProgramB };
  it('a list with rows of version 4 alone is taken as before, whatever its programs and heights', () => {
    const list = structuredClone(load('spec/release-list.json'));
    for (const r of list.releases[0].deployments) Object.assign(r, { intentProgramB: r.intentProgramA, minHeaderHeight: '0', lightClient: r.anchor });
    expect(refusal(() => checkReleaseList(list))).toBe('ok');
  });
  for (const [name, want, rows] of [
    ['one row', 'ok', (r) => [r]],
    ['adapters A and C at one anchor', 'ok', (r) => [r, c(r)]],
    ['the same with another floor and other code', 'ok', (r) => [r, { ...c(r), minHeaderHeight: '7', adapterCodeHash: word(7) }]],
    ['another statement version', no, (r) => [{ ...r, statementVersion: 6 }]], ['version 4 by its number', no, (r) => [{ ...r, statementVersion: 4 }]],
    ['another role', no, (r) => [{ ...r, role: 'both' }]],
    ...['statementVersion', 'role', 'rules', 'intentProgramA', 'batchProgramA', 'batchProgramB'].map((k): [string, string, (r: any) => any[]] => [`without ${k}`, no, without(k)]),
    ['with a key of version 4', no, (r) => [{ ...r, requiredFlags: 17 }]], ['with a key that nobody knows', no, (r) => [{ ...r, more: 1 }]],
    ['no pair', no, (r) => [{ ...r, rules: [] }]], ['four pairs', 'ok', (r) => [{ ...r, rules: [pair(9, 2), pair(9, 3), pair(10, 0), pair(10, 1)] }]],
    ['five pairs', no, (r) => [{ ...r, rules: [pair(9, 2), pair(9, 3), pair(10, 0), pair(10, 1), pair(11, 0)] }]],
    ['version 9 with level 1', no, (r) => [{ ...r, rules: [pair(9, 1)] }]], ['version 10 with level 0', 'ok', (r) => [{ ...r, rules: [pair(10, 0)] }]], ['version 8', no, (r) => [{ ...r, rules: [pair(8, 9)] }]],
    ['pairs that fall', no, (r) => [{ ...r, rules: [pair(10, 0), pair(9, 2)] }]], ['a pair twice', no, (r) => [{ ...r, rules: [pair(9, 2), pair(9, 2)] }]],
    ['a higher version with a lower level', 'ok', (r) => [{ ...r, rules: [pair(9, 5), pair(10, 1)] }]],
    ['version 65535', no, (r) => [{ ...r, rules: [pair(65535, 0)] }]], ['level 65535', no, (r) => [{ ...r, rules: [pair(9, 65535)] }]], ['the highest of both', 'ok', (r) => [{ ...r, rules: [pair(65534, 65534)] }]],
    ['one adapter twice', no, (r) => [r, { ...r, role: 'control' }]],
    ['one anchor with two lists of rules', no, (r) => [r, { ...c(r), rules: [pair(9, 2), pair(10, 0)] }]], ['one anchor with two programs', no, (r) => [r, { ...c(r), intentProgramB: word(1) }]],
    ['one anchor with two light clients', no, (r) => [r, { ...c(r), lightClient: OTHER }]], ['one anchor for both versions', no, (r) => { const { statementVersion: _s, role: _r, rules: _l, batchProgramA: _a, batchProgramB: _b, ...v4 } = r; return [r, { ...v4, adapter: OTHER, allowedExecutorVersions: [9], requiredFlags: 17 }]; }],
    ['one program for both proof systems', no, (r) => [{ ...r, intentProgramB: r.intentProgramA }]],
    ...(['A', 'B'] as const).flatMap((five) => (['A', 'B'] as const).map((four): [string, string, (r: any) => any[]] => [`program ${five} is program ${four} of version 4, on another chain`, no, (r) => [{ ...r, [`intentProgram${five}`]: OLD[four] }]])),
    ...['intentProgramA', 'intentProgramB', 'batchProgramA'].map((k): [string, string, (r: any) => any[]] => [`${k} also as batchProgramB`, no, (r) => [{ ...r, batchProgramB: r[k] }]]),
    ...(['A', 'B'] as const).map((k): [string, string, (r: any) => any[]] => [`batch program ${k} is a program of version 4`, no, (r) => [{ ...r, [`batchProgram${k}`]: OLD[k] }]]),
    ['no lowest height', no, (r) => [{ ...r, minHeaderHeight: '0' }]], ['the lowest height 1', 'ok', (r) => [{ ...r, minHeaderHeight: '1' }]],
    ['an anchor that is its own light client', no, (r) => [{ ...r, lightClient: r.anchor }]],
    ['the same anchor on another chain, with other rules', 'ok', (r) => [r, { ...r, chainId: '1', rules: [pair(10, 0)] }]],
  ] as [string, string, (r: any) => any[]][]) it(name, () => expect(given(rows)).toBe(want));
  it('the list in this verifier names two deployments of version 5 for each partition and chain, in its last release only, and that keeps each row of version 4', () => {
    const [first, last] = load('spec/release-list.json').releases.map((r: any) => [4, 5].map((v) => r.deployments.filter((d: any) => (d.statementVersion ?? 4) === v)));
    expect([first[1].length, last[1].length]).toEqual([0, 24]);
    expect(last[0]).toEqual(first[0]);
  });
});

describe('the record that several proofs make', () => {
  const states: Record[] = [0n, 1n, 32n, 33n].flatMap((f) => [0n, 131081n, 196617n].map((rules) => ({ flags: f | 12n, rules })));
  /** `_record` of CertenAnchorZKV5: null when it reverts or changes nothing. */
  const after = (q: Record | null, p: Record): Record | null => {
    if (q === null) return p;
    let { rules } = p;
    if (q.rules !== p.rules) {
      if (((q.flags ^ p.flags) & 32n) === 0n) return null;
      if ((p.flags & 32n) !== 0n) rules = q.rules;
    }
    const flags = ((q.flags | p.flags) & ~32n) | (q.flags & p.flags & 32n);
    return flags === q.flags && rules === q.rules ? null : { flags, rules };
  };
  const key = (a: Record, b: Record): string => [a.flags, a.rules, b.flags, b.rules].join();
  it('is one that the contract makes of this proof, and no other counts', () => {
    const made = new Set(states.flatMap((p) => [null, ...states].flatMap((q) => { const r = after(q, p); return r === null ? [] : [key(p, r)]; })));
    for (const p of states) for (const r of states) expect([key(p, r), mergeAgrees(p, r)]).toEqual([key(p, r), made.has(key(p, r))]);
    expect(made.size).toBeGreaterThan(states.length);
  });
  it('becomes only what later proofs can make of it', () => {
    for (const was of states) {
      const reached = new Set([key(was, was)]);
      for (let left: Record[] = [was]; left.length > 0;) {
        const q = left.pop()!;
        for (const p of states) { const r = after(q, p); if (r !== null && !reached.has(key(was, r))) { reached.add(key(was, r)); left.push(r); } }
      }
      for (const now of states) expect([key(was, now), mayBecome(was, now)]).toEqual([key(was, now), reached.has(key(was, now))]);
    }
  });
  it('keeps the flags of the account', () => expect([mergeAgrees({ flags: 13n, rules: 0n }, { flags: 9n, rules: 0n }), mayBecome({ flags: 13n, rules: 0n }, { flags: 9n, rules: 0n })]).toEqual([false, false]));
});

/** The first proof of the hash 1 in an anchor of version 5. */
const once5 = (row: any): unknown => blockOf(callOf(OTHER, '0x01', Number(row.chainId)), receiptOf(2, [
  { address: row.anchor, topics: [EVENT.proven, word(1), word(2)], data: join(...[3, 4, 5, 13, 131081].map((x) => word(x))) },
  { address: row.anchor, topics: [LEDGER_EVENT, word(1)], data: join(word(6), word(7), word(1)) },
]), at(9n, 9n));

describe('an adapter before the one that the file names (6.5)', () => {
  const row = { ...v5Row(load('spec/release-list.json').releases[0].deployments[0]), role: 'control' };
  const [first, second] = [{ ...row, adapter: OTHER }, row];
  const view = (exists: number | null, proofs: unknown[] = []): any => ({ later: { proofs }, whole: true, state: { slot: () => { if (exists === null) throw new MissingNode('x'); return word(BigInt(exists) << 192n); } } });
  const ask = (v: any, rows: any[], adapter: Hex | null): unknown => {
    const S = new Session();
    return [refusal(() => checkRecords(v, adapter, rows, { intent: { hash: word(1) }, chain: BigInt(row.chainId) } as any, S)), S.missing.map((x) => x.reason)];
  };
  it('has the same anchor: then the file has to name that one', () => {
    expect(ask(view(1), [first, second], row.adapter)).toEqual(['canonical_choice', []]);
    expect(ask(view(1), [second, first], row.adapter)).toEqual(['ok', []]);
  });
  it('has another anchor: then its first proof has to be shown, once for both adapters', () => {
    const other = { ...first, anchor: OTHER };
    expect(ask(view(1), [other, second], row.adapter)).toEqual(['proof_event_missing', []]);
    expect(ask(view(0), [other, second], row.adapter)).toEqual(['ok', []]);
    expect(ask(view(0, [{}]), [other, second], row.adapter)).toEqual(['state_events', []]);
    expect(ask(view(null), [other, second], row.adapter)).toEqual(['ok', ['state']]);
    const event = (adapter: Hex): any => ({ adapter, event: once5(row) });
    const pair = [first, second];
    expect(ask(view(1, [event(OTHER)]), pair, null)).toEqual(['ok', []]);
    expect(ask(view(1, [event(OTHER), event(row.adapter)]), pair, null)).toEqual(['state_events', []]);
    expect(ask(view(1, [event(row.adapter)]), pair, null)).toEqual(['proof_event_missing', []]);
  });
});

describe('statements of a devnet with KourouPatch2', () => {
  const { chains, statements } = load('test/fixtures/zk-v5/devnet-statements.json');
  const base = load('spec/release-list.json').releases[0].deployments[0];
  it('has the four that were copied', () => expect([Object.keys(statements).length, sha256(readFileSync(new URL('./fixtures/zk-v5/devnet-statements.json', import.meta.url)))]).toEqual([4, '0xfdcde93dc93209d1a5ce8bdbe2ce467c4400a4bb2fbe6f196095d67104be96f2']));
  for (const [name, s] of Object.entries<any>(statements)) {
    it(name, () => {
      const [real, t] = [words(unhex(s.words)), decodeTransaction(unhex(s.transaction))];
      // the program passes word 5 on; these witnesses hold the bare chain id there, which no anchor of version 5 takes
      const pv = real.with(5, sha256(abiChains(chains.map(BigInt))));
      const row = { ...v5Row(base), chainId: chains[0], chainIdHash: pv[2], anchor: '0x' + pv[6]!.slice(26) };
      expect(versionOf(row)).toBe('P_intent version 5');
      const x = { row, principal: t.principal, accountId: accountId(t.principal), txHash: t.hash, entryHash: t.entryHash, ran: BigInt(pv[12]!) === 13n, chains: chains.map(BigInt) };
      expect([name.startsWith('two'), refusal(() => checkStatement(pv, { ...x, ran: true }))]).toEqual([!x.ran, x.ran ? 'ok' : 'flags_required']); // two of them are no accounts of a kernel
      expect([real[5], refusal(() => checkStatement(real, x))]).toEqual([word(BigInt(chains[0])), 'statement_chain']);
      expect(refusal(() => checkStatement(pv, x))).toBe('ok');
      expect(pv.map((_, i) => refusal(() => checkStatement(pv.with(i, word((1n << 255n) + 99n)), x))).filter((r) => r === 'ok').length).toBe(2); // words 4 and 15 are judged with the headers
    });
  }
});

describe('a direct call of version 5', () => {
  it('is read back from its bytes, and from no others', () => {
    const { core } = m.make(WAS_V4);
    const input = unhex(core.authorization.event.nodes.find((n: Hex) => n.includes(sha256(new TextEncoder().encode('ZKLC/P_intent/v5')).slice(2)))!);
    const at = Buffer.from(input).indexOf(Buffer.from(ZERO.slice(2, 64) + '80', 'hex')) - 4;
    const size = 4 + 128 + 32 + 544 + 32 + 64 + 32 + 384 + 32 + 288;
    const call = { type: 2, to: OTHER, input: Uint8Array.from(input.subarray(at, at + size)) };
    const got = directProofFor(call, OTHER, 544)!;
    expect([got.publicValues.length, got.chains, got.proofA.length, got.proofB.length]).toEqual([544, [84532n, 11155111n], 356, 260]);
    expect(directProofFor({ ...call, type: 3 }, OTHER, 544)).toBeNull();
    expect(directProofFor(call, core.leg.kernel, 544)).toBeNull();
    for (const cut of [1, 32, size - 4, size - 160, size - 740]) expect(directProofFor({ ...call, input: call.input.subarray(0, size - cut) }, OTHER, 544)).toBeNull();
    // each word of the frame: the four offsets, the lengths, the padding
    for (const byte of [3, 4 + 31, 4 + 63, 4 + 95, 4 + 127, 4 + 128 + 31, 4 + 128 + 576 + 31, size - 1]) expect(directProofFor({ ...call, input: call.input.with(byte, call.input[byte]! ^ 1) }, OTHER, 544)).toBeNull();
  });
});

describe('the words for people', () => {
  it('say when the rules are not among those of the list', () => {
    const v = m.judge(m.make('executed-control-cff7de37', { row: (r) => ({ ...r, role: 'control' }), words: { 11: 0n } }));
    const lines = summaryOf(v, true, { readAt: '1', sha256: ZERO });
    expect(lines.filter((l) => l.startsWith('Trusted: The rules by which Accumulate ran this transaction')).length).toBe(1);
    expect(lines.some((l) => l.includes('undefined'))).toBe(false);
  });
});
