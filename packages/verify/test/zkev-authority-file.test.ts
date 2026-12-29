// A whole evidence file with an `authority` addition (ZKEV1 9.6). The payment is real; the pages, the votes and the header above them are invented,
// so the proof of the step to that header is taken for good here, and only here: `prove` is a parameter of the internal check, not of the exported one.
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { withStanding } from '../src/entries.js';
import { sha256, word } from '../src/zk/bytes.js';
import { approvedBy, summaryOf, verifyZkevFile } from '../src/zk/index.js';
import { canonical } from '../src/zk/json.js';
import { checkReleaseList } from '../src/zk/release.js';
import { verifyZkev, type Options } from '../src/zk/run.js';
import { readHeader } from '../src/zk/target/block.js';
import { page, Scene } from './helpers/authority-scene.js';
import { headerOf, hx, KEY_TYPES, sha, stateOf, un } from './helpers/authority-world.js';
import { maker } from './helpers/zkev-v5-cases.js';

const load = (p: string): any => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const list = checkReleaseList(load('../spec/release-list.json'));
const core = load('./fixtures/zk/bases/executed-7c69d584.json');
const trustedBlocks = [core.outcome.block, core.authorization.event.header].map((h) => ({ chainId: '84532', hash: readHeader(h, 'x').hash }));
const pvs: Uint8Array[] = [];
const holds = ((a: any) => { pvs.push(a.publicValues); return { holds: true }; }) as never;
const ask = (additions: any[], o: Options = {}, c = core): any =>
  verifyZkev(canonical({ additions, core: c, format: 'zkev-file/1', segments: [] }), list, { prove: holds, trustedBlocks, ...o } as never);
const alone = ask([]);
const at = (i: number): bigint => BigInt(hx(pvs[0]!.subarray(32 * i, 32 * i + 32)));

const S = new Scene({ source: core.kernel.principalUrl, hash: core.leg.txHash, transaction: un(core.intent.transaction), N: at(3) - 1n, entry: Number(at(10)) });
const [ka, kb, P] = [S.key('a'), S.key('b', 'eth'), S.url('book/2')];
const signed = [ka, kb].map((key) => S.sign({ key, signer: P, version: 2 }));
const s = stateOf([S.principal([S.vote(S.url('book'), P, signed[1]!)]), page(S.page(P, [ka, kb], signed, { threshold: 2 }))]);
const { aunts, hash } = headerOf(s.root);
/** A step on from the last header of the core, to the invented one. */
const last = core.authorization.steps.updates.rest.at(-1);
const TO = BigInt(last.to) + 9n;
const wordsOf = (x: string): string[] => x.slice(2).match(/.{64}/g)!;
const step = (() => {
  const w = wordsOf(last.publicValues);
  const next = [...w];
  for (const [i, j] of [[3, 8], [4, 9], [5, 10], [6, 11], [7, 12]] as const) next[i] = w[j]!;
  next[8] = word(TO).slice(2);
  next[9] = hash.slice(2);
  next[11] = word(BigInt('0x' + w[11]) + 9n).slice(2);
  return { ...last, from: last.to, to: String(TO), publicValues: '0x' + next.join('') };
})();
const authority = (more: any = {}): any => ({ accounts: s.accounts, core: sha256(canonical(core)), format: 'zkev-add/1', header: { appHash: hx(s.root), aunts, height: String(TO), steps: [step] }, kind: 'authority', roots: [], ...more });
const names = { authorities: [{ authority: S.url('book'), page: P, version: 2, threshold: 2, signers: [{ key: hx(ka.hash), type: 'ed25519' }, { key: hx(kb.hash), type: 'eth' }] }] };
const plus = (x: string[], ...more: string[]): string[] => [...x, ...more].sort();
const check = (r: any): any => r.checks.find((c: any) => c.id === 'authority');

describe('a payment proven in a batch, and the header of the block after it', () => {
  const m = maker((p) => load('../' + p));
  /** The payment stands some blocks before the header that the batch starts from, and no path of the core reaches the one after it. */
  const NEXT = BigInt(last.to) - 5n;
  const B = new Scene({ source: core.kernel.principalUrl, hash: core.leg.txHash, transaction: un(core.intent.transaction), N: NEXT - 1n, entry: Number(at(10)) });
  const both = [ka, kb].map((key) => B.sign({ key, signer: P, version: 2 }));
  const state = stateOf([B.principal([B.vote(S.url('book'), P, both[1]!)]), page(B.page(P, [ka, kb], both, { threshold: 2 }))]);
  const h = headerOf(state.root);
  /** The batch names `named` as the header after the block of the payment. */
  const judge = (named: string, header: any = {}): any => {
    const f = m.make('executed-7c69d584', { batch: {}, words: { 3: NEXT, 4: named as never } });
    const a = { ...authority({ accounts: state.accounts, core: sha256(canonical(f.core)) }), header: { appHash: hx(state.root), aunts: h.aunts, height: String(NEXT), steps: [], ...header } };
    return m.judge({ ...f, raw: canonical({ additions: [a], core: f.core, format: 'zkev-file/1', segments: [] } as never) });
  };
  it('shows who approved, with no step to it', () => {
    const r = judge(h.hash);
    expect([r.verdict, r.reason, r.detail]).toEqual(['verified', null, null]);
    expect(r.approvers).toEqual(names);
  }, 60_000);
  it.each<[string, () => any, string]>([
    ['the batch names another header there', () => judge('0x' + '77'.repeat(32)), 'authority_header'],
    ['the state root is another', () => judge(h.hash, { appHash: '0x' + '77'.repeat(32) }), 'authority_header'],
    ['the header of the next height', () => judge(h.hash, { height: String(NEXT + 1n) }), 'authority_header'],
    ['steps that begin at it, where nothing says who signs next', () => judge(h.hash, { height: String(TO), steps: [{ ...step, from: String(NEXT) }] }), 'step_chain_gap'],
  ])('refused: %s', (_what, run, reason) => {
    const r = run();
    expect([r.verdict, r.reason, r.approvers]).toEqual(['refused', reason, 'not_shown']);
  }, 60_000);
});

describe('a file with an authority addition', () => {
  it('names who approved', () => {
    const r = ask([authority()], { require: ['authority', 'proven'] });
    expect([r.verdict, r.reason, r.detail]).toEqual(['verified', null, null]);
    expect(r.approvers).toEqual(names);
    expect(check(r)).toMatchObject({ verdict: 'ok', reason: null });
    const line = `Approved by ${S.url('book')}: page ${P}, version 2, 2 of the needed 2: ed25519 ${hx(ka.hash).slice(2, 10)}..., eth ${hx(kb.hash).slice(2, 10)}....`;
    const told = (v: any): string[] => summaryOf(v, true, { readAt: '0', sha256: '0x00' });
    expect(told(r)).toContain(line);
    expect(told(r).filter((x) => /undefined|who approved/.test(x))).toEqual([]);
    expect(told(r).some((x) => x.startsWith('Not shown: Votes against'))).toBe(true);
    expect(told(r).some((x) => x.startsWith("Trusted: That Accumulate's executor took and counted these votes"))).toBe(true);
    // names count only with `verified`
    expect(told(ask([authority()], { trustedBlocks: [] })).filter((x) => x.startsWith('Approved by'))).toEqual([]);
    const by = { delegate: 'acc://b.acme/book', page: 'acc://b.acme/book/1', version: 1, threshold: 1, signers: names.authorities[0]!.signers.slice(0, 1) };
    expect(approvedBy({ authorities: [{ authority: 'acc://a.acme/book', page: 'acc://a.acme/book/1', version: 3, threshold: 1, signers: [by] }] }))
      .toEqual([`Approved by acc://a.acme/book: page acc://a.acme/book/1, version 3, 1 of the needed 1: acc://b.acme/book (page acc://b.acme/book/1, version 1, 1 of the needed 1: ed25519 ${hx(ka.hash).slice(2, 10)}...).`]);
    expect(r.trust).toEqual(plus(alone.trust, 'accumulate_votes'));
    expect(r.notShown).toEqual(plus(alone.notShown.filter((x: string) => x !== 'authority_not_given'), 'rejections'));
    expect(r.evidenceHash).toBe(alone.evidenceHash);
    // the check stands before those of the blocks and of what the caller asked for
    expect(ask([authority()], { trustedBlocks: [] }).checks.map((c: any) => c.id).slice(-4)).toEqual(['headers', 'authority', 'block_authentication', 'block_authentication']);
  });
  it('says it in the form that the outcome worker and the gateway read', () => {
    // proofs service pkg/outcome/worker/approvers.go, and api-gateway src/services/kernel/approvers.ts
    const REASON = /^[a-z][a-z0-9_]{0,63}$/;
    const read = (r: any): unknown => {
      const a = JSON.parse(JSON.stringify(withStanding({ summary: [], ...r }), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v)));
      if (a.approvers !== 'not_shown') return [a.approvers, a.verdict === 'verified', a.verdict === 'verified' ? null : a.reason];
      const why = a.checks.find((c: any) => c.id === 'authority')?.reason ?? a.notShown.find((x: string) => x.startsWith('authority_'));
      return why === undefined ? null : ['not_shown', false, REASON.test(why) ? why : 'no form'];
    };
    const form = (x: any): void => {
      expect(Object.keys(x).filter((k) => k !== 'authority' && k !== 'delegate').sort()).toEqual(['page', 'signers', 'threshold', 'version']);
      expect([/^acc:\/\/[^\s]{1,500}$/.test(x.page), x.version >= 1, x.threshold >= 1, x.signers.length > 0]).toEqual([true, true, true, true]);
      for (const y of x.signers) if ('delegate' in y) form(y); else expect([Object.keys(y).sort(), /^0x([0-9a-f]{2}){20,64}$/.test(y.key), /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(y.type)]).toEqual([['key', 'type'], true, true]);
    };
    const full: any = read(ask([authority()]));
    expect(full).toEqual([names, true, null]);
    for (const x of full[0].authorities) form(x);
    expect(read(ask([authority()], { trustedBlocks: [] }))).toEqual([names, false, 'block_authentication']);
    expect(read(alone)).toEqual(['not_shown', false, 'authority_not_given']);
    const short = authority();
    short.accounts = short.accounts.filter((x: any) => !Buffer.from(x.state.slice(2), 'hex').includes(P));
    expect(read(ask([short]))).toEqual(['not_shown', false, 'authority_bytes_missing']);
    // a refused file is no evidence: its own reason says why, and the worker keeps nothing of its approvers
    const wrong = ask([authority({ header: { ...authority().header, appHash: hx(sha(Buffer.from('x'))) } })]);
    expect([wrong.verdict, wrong.approvers, wrong.reason, read(wrong)]).toEqual(['refused', 'not_shown', 'authority_header', null]);
    // every name for a key type that is given has the gateway's form
    expect(KEY_TYPES.filter((t) => !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(t))).toEqual([]);
  });
  it('has steps that follow one another up to the height of its header', () => {
    const w = wordsOf(step.publicValues);
    const next = [...w];
    for (const [i, j] of [[3, 8], [4, 9], [5, 10], [6, 11], [7, 12]] as const) next[i] = w[j]!;
    next[8] = word(TO + 9n).slice(2);
    next[11] = word(BigInt('0x' + w[11]) + 9n).slice(2);
    const more = { ...step, from: String(TO), to: String(TO + 9n), publicValues: '0x' + next.join('') };
    const run = (height: bigint, ...steps: any[]) => ask([authority({ header: { appHash: hx(s.root), aunts, height: String(height), steps } })]).reason;
    expect(run(TO + 1n, step)).toBe('step_chain_gap');
    expect(run(TO + 9n, step, { ...more, from: String(TO - 1n) })).toBe('step_chain_gap');
    expect(run(TO + 9n, step, more)).not.toBe('step_chain_gap');
  });
  it('a file without one says that it has none', () => {
    expect([alone.verdict, alone.approvers, alone.notShown.includes('authority_not_given'), check(alone)]).toEqual(['verified', 'not_shown', true, undefined]);
    expect(ask([], { require: ['authority'] })).toMatchObject({ verdict: 'unverifiable', reason: 'authority' });
  });
  it('what is not shown leaves the verdict, and the names out', () => {
    const accounts = s.accounts.slice(1); // without the page
    const r = ask([authority({ accounts })]);
    expect([r.verdict, r.approvers]).toEqual(['verified', 'not_shown']);
    expect(check(r)).toMatchObject({ verdict: 'unverifiable', reason: 'authority_bytes_missing' });
    expect(r.notShown).toEqual(plus(alone.notShown.filter((x: string) => x !== 'authority_not_given'), 'authority_unverifiable'));
    expect(r.trust).toEqual(alone.trust);
    expect(summaryOf(r, true, { readAt: '0', sha256: '0x00' })).toContain(`Not shown: who approved. The file has a part for that, and it is not enough: ${check(r).detail}.`);
    expect(ask([authority({ accounts })], { require: ['authority'] })).toMatchObject({ verdict: 'unverifiable', reason: 'authority' });
  });
  it('a wrong one refuses the file', () => {
    const r = ask([authority({ header: { ...authority().header, appHash: '0x' + '11'.repeat(32) } })]);
    expect([r.verdict, r.reason, r.approvers, r.outcome]).toEqual(['refused', 'authority_header', 'not_shown', null]);
  });
  it('two, one of another core, and one for a leg that is not proven', () => {
    expect(ask([authority(), authority()]).reason).toBe('authority_form');
    expect(ask([authority({ core: '0x' + '11'.repeat(32) })]).reason).toBe('addition_core');
    const other = load('./fixtures/zk/bases/executed-verifier-not-in-release-synthetic.json');
    expect(ask([authority({ core: sha256(canonical(other)) })], {}, other)).toMatchObject({ verdict: 'refused', reason: 'addition_core' });
  });
  it('the shape', () => {
    for (const bad of [{ roots: null }, { extra: 1 }, { header: { ...authority().header, height: '01' } }, { accounts: [{ ...s.accounts[0], root: -1 }] }, { accounts: [{ ...s.accounts[0], chains: [{ name: 'main', nodes: [{ data: '0x', height: 0 }] }] }] }]) {
      expect(ask([authority(bad)]).reason).toBe('format');
    }
  });
  it('fits the JSON schema, and the shapes that are no format do not', () => {
    const schema = load('../spec/zkev1.schema.json');
    const fits = new Ajv2020({ strict: false }).compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/file' });
    const whole = (more: any): any => ({ additions: [authority(more)], core, format: 'zkev-file/1', segments: [] });
    expect(fits(whole({})) || fits.errors).toBe(true);
    for (const bad of [{ roots: null }, { extra: 1 }, { accounts: [{ ...s.accounts[0], root: -1 }] }]) expect(fits(whole(bad))).toBe(false);
  });
  it('the limits: accounts, the length of a path, and all nodes together', () => {
    const a = s.accounts[0];
    const hop = a.path[0];
    const node = { hash: hx(s.root), height: 0 };
    const of = (n: number): any => ({ ...a, chains: [{ name: 'main', nodes: Array.from({ length: n }, () => node) }] });
    const reason = (accounts: any[]): string => ask([authority({ accounts })]).reason;
    expect([reason(Array(257).fill(a)), reason([{ ...a, path: Array(256).fill(hop) }]), reason([of(65_000), of(537)])]).toEqual(['too_large', 'too_large', 'too_large']);
    expect([reason(Array(256).fill(a)), reason([{ ...a, path: Array(255).fill(hop) }]), reason([of(65_000), of(536)])]).toEqual(['authority_form', 'authority_state', null]);
  });
  it('a block that nobody vouches for: the names stay and do not count', () => {
    const r = ask([authority()], { trustedBlocks: [] });
    expect([r.verdict, r.reason, r.approvers]).toEqual(['unverifiable', 'block_authentication', names]);
  });
  it('the exported check does not take a proof for good', async () => {
    const r = await verifyZkevFile(canonical({ additions: [authority()], core, format: 'zkev-file/1', segments: [] }), { trustedBlocks });
    expect([r.verdict, r.reason, r.approvers]).toEqual(['refused', 'groth16_a', 'not_shown']);
  });
});
