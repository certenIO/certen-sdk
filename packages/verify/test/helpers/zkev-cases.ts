// What zkev/1 has to say, as cases: the vectors of the specification, the recorded answers of the contract, and the rules that no vector can show.
// No test library here: the mutation tool runs the same cases (tools/zk-groth16/mutate.mjs). Cases about bytes are in zkev-byte-cases.ts.
import { createHash } from 'node:crypto';
import { unhex, word, ZERO, type Hex } from '../../src/zk/bytes.js';
import { HOP_STEPS, STEPS } from '../../src/zk/format.js';
import { canonical } from '../../src/zk/json.js';
import { kernelAddress, kernelUrlOk } from '../../src/zk/kernel/address.js';
import { decodeIndex, leafOf } from '../../src/zk/kernel/derivation.js';
import { checkEnds, checkReason, checkTimes, type Dead, type Life } from '../../src/zk/outcome/history.js';
import { Malformed, need, Refusal } from '../../src/zk/refusal.js';
import { checkReleaseList, readReleaseAccount, releaseAt, ReleaseBytesMissing } from '../../src/zk/release.js';
import { verifyZkev, type Options } from '../../src/zk/run.js';
import { Session } from '../../src/zk/session.js';
import { followSteps, type HeaderFiles, type Prove } from '../../src/zk/statement/steps.js';
import { merkleRoot } from '../../src/zk/statement/transaction.js';
import { derivationCases, sharedCases, SHARED, type Case as Index } from './derivation-cases.js';
import { byteCases, transactionCases } from './zkev-byte-cases.js';
import { runCases } from './zkev-run-cases.js';
import { historyCases } from './zkev-history-cases.js';
import { limitCases, orderCases } from './zkev-order-cases.js';
import { answerOf, fileVectors, standIn } from './zkev-files.js';

export interface Case { name: string; want: unknown; got: () => unknown }
type Read = (path: string) => string;
type Load = (path: string) => any;
const sha = (b: Uint8Array | string): Hex => `0x${createHash('sha256').update(b).digest('hex')}`;
const hexOf = (b: Uint8Array): Hex => '0x' + Buffer.from(b).toString('hex');

/** Made when it is first asked for. */
export function late<T>(f: () => T): () => T {
  let v: { is: T } | null = null;
  return () => (v ??= { is: f() }).is;
}
/** What a call says: its value, or the name of what it threw. */
export function said(f: () => unknown): unknown {
  try {
    return f();
  } catch (e) {
    if (e instanceof Refusal) return 'refused ' + e.reason;
    if (e instanceof Malformed) return 'Malformed';
    if (e instanceof ReleaseBytesMissing) return 'ReleaseBytesMissing';
    if (e instanceof RangeError) return 'RangeError';
    throw e;
  }
}

// ---- whole files

function files(load: Load, prove: Prove, kept: Map<string, any>): Case[] {
  const { vectors, bytesOf, listOf } = fileVectors(load, kept);
  const lists = new Map<string, any>();
  return vectors.map((v) => {
    const { headline: _, ...answer } = v.answer;
    // these answers were judged before 9.6; none of the files has an authority addition, and since then each answer says so
    if (answer.notShown !== undefined) answer.notShown = [...answer.notShown, 'authority_not_given'].sort();
    return {
      name: v.name, want: { ...v.expect, answer },
      got: () => {
        const list = lists.get(v.releaseList) ?? lists.set(v.releaseList, checkReleaseList(listOf(v))).get(v.releaseList);
        const r = said(() => verifyZkev(bytesOf(v), list, { trustedBlocks: v.trustedBlocks, require: v.require as Options['require'], finality: standIn(v.finality), prove })) as any;
        return typeof r === 'string' ? r : { verdict: r.verdict, reason: r.reason, answer: answerOf(r) };
      },
    };
  });
}

// ---- the block that ends a leg for good, on a chain with epochs of its own

/** The rule alone, with blocks that are given by their numbers, times and epochs (as C07 has them). */
export function judgeEnds(v: any): string {
  const block = ([number, hash, parent, timestamp, epoch]: [number, string, string, number, number]) => ({ number: BigInt(number), hash, parent, timestamp: BigInt(timestamp), epoch: BigInt(epoch) });
  const [D, S] = [block(v.block), new Session()];
  const created = { number: BigInt(v.created), hash: v.created === v.block[0] ? D.hash : 'created' };
  const life: Life = v.leftAt ? { epochs: [ZERO, word(1)], sets: [[], []], blocks: [created, { number: BigInt(v.leftAt), hash: 'left' }], before: Number(v.leftAt < v.block[0]) }
    : { epochs: [ZERO], sets: [[]], blocks: [created], before: 0 };
  const dead: Dead = { chain: 2017n, leg: { epoch: v.leftAt ? ZERO : word(9), notAfter: BigInt(v.notAfter), afterTx: ZERO }, time: BigInt(v.time), D, parentTime: BigInt(v.parentTime), reason: v.reason, afterRan: false };
  const r = said(() => {
    checkTimes(dead);
    need(D.timestamp >= dead.time, 'before_leg');
    checkReason(dead, life);
    checkEnds(v.ends && { before: v.ends.before.map(block), after: v.ends.after.map(block) }, dead, life, S);
    return 'held';
  });
  return r !== 'held' ? `${r}` : S.missing.length > 0 ? 'unverifiable ' + S.missing[0]!.reason : 'verified null';
}
const ends = (load: Load): Case[] => load('test/fixtures/zk/ends-vectors.json').map((v: any): Case => ({ name: v.name, want: `${v.expect.verdict} ${v.expect.reason}`, got: () => judgeEnds(v) }));

// ---- DerivationV1

function leafAndEntry(c: Index): { leaf: string; entryHash: string } | null {
  const legs = said(() => decodeIndex(unhex(c.index)));
  if (!Array.isArray(legs)) return null;
  const leg = legs.find((x) => String(x.chainId) === c.chainId && x.kernel === c.kernel);
  if (leg === undefined || c.others.length !== legs.length) return null;
  return { leaf: leafOf(leg, c.accountId, c.txHash), entryHash: sha(unhex(merkleRoot([sha(unhex(c.index)), ...c.others]))) };
}
export const indexes = (read: Read): Index[] => [...sharedCases(read(SHARED)), ...derivationCases()];
function derivation(read: Read, load: Load): Case[] {
  const { answers } = load('tools/zkev/sources/derivation.json');
  return indexes(read).map((c, i) => ({ name: `index ${i}, as the contract`, want: answers[i], got: () => leafAndEntry(c) }));
}

// ---- addresses

/** Each URL, and whether a kernel takes it (annex A.4). */
export const URLS: readonly (readonly [string, boolean])[] = [
  ['acc://a.acme/k', true], ['acc://a.acme/k/l', true], ['acc://a.acme', false], ['acc://a.acme/', false], ['acc://a.acme//k', false], ['acc://a.acme/.', false], ['acc://a.acme/..', false], ['acc://a.acme/...', false],
  ['acc://a.acme/a..b', true], ['acc://A.acme/k', false], ['acc://a.acme/K', false], ['http://a.acme/k', false], ['acc://a..acme/k', false], ['acc://.acme/k', false], ['acc://a.acme./k', false], ['acc://a.acme/k?x=1', false],
  ['acc://a.acme/k#x', false], ['acc://a.acme/k%20', false], ['acc://a.acme:80/k', false], ['acc://u@a.acme/k', false], ['acc://a.acme/k:l', true], ['acc://a.acme/k@l', true], ['acc://a.acme/k' + String.fromCharCode(10), false],
  ['acc://a.acme/~-._$&+=', true], ['acc://a_b.acme/k', false], ['acc://-a-.acme/k', true], ['acc://a.acme/k/', false], ["acc://a.acme/k'", false], ['acc://a.acme/k;l', false], ['acc://a.acme/' + String.fromCharCode(233), false],
  ['acc://a/k', true], ['acc://a/', false], ['acc://a.acme/' + 'k'.repeat(242), true], ['acc://a.acme/' + 'k'.repeat(243), false], ['', false], ['acc://', false], ['acc://a.acme/k/..', false], ['acc://a.acme/./k', false],
];

function addresses(load: Load): Case[] {
  const list = checkReleaseList(load('spec/release-list.json'));
  const build = (h: string) => list.releases[0]!.kernels.find((k) => k.creationHash === h)!;
  const [t1, zk, bvn2] = [load('spec/records/kernel-deployment.json'), load('spec/records/kernel-deployment-test.json'), load('tools/zkev/sources/bvn2.json')];
  const base = (n: string): any => load(`test/fixtures/zk/bases/${n}.json`);
  const [first, bvn3] = [base('executed-27a6f15d'), base('executed-7c69d584')];
  const t1Made = { salt: load('spec/records/kernel-build.json').salt, principalUrl: t1.principal, controlUrl: t1.control, launchVerifiers: [t1.verifier], launchCodeHashes: [t1.verifierCodeHash] };
  const zkMade = { salt: zk.salt, principalUrl: zk.principal, controlUrl: zk.control, launchVerifiers: first.kernel.launchVerifiers, launchCodeHashes: first.kernel.launchCodeHashes };
  const at = (name: string, made: any, creationHash: string, want: string): Case => ({ name: 'the live kernel of ' + name, want, got: () => kernelAddress(build(creationHash), made) });
  return [
    at('certen-kernel-t1.acme, the release build on four chains', t1Made, t1.creationHash, t1.kernel),
    at('zklc-kt-79009d.acme, on BVN1', zkMade, zk.creationHash, zk.kernel),
    at('zklc-kt-21de1a.acme, on BVN2', bvn2.construction, bvn2.construction.creationHash, bvn2.address),
    at('zklc-kt-ca10a6.acme, on BVN3', bvn3.kernel, bvn3.kernel.creationHash, bvn3.leg.kernel),
    ...URLS.map(([u, want]) => ({ name: `URL ${JSON.stringify(u.slice(0, 30))} of ${u.length}`, want, got: () => kernelUrlOk(u) })),
  ];
}

// ---- steps

function steps(load: Load, prove: Prove): Case[] {
  const row = checkReleaseList(load('spec/release-list.json')).releases[0]!.deployments.find((r) => r.chainId === '84532')!;
  const judge = (v: any, { by = prove, given = [] as Hex[], S = new Session() } = {}): string => {
    const records = v.records.map((x: any) => ({
      asked: false, used: true,
      at(r: any, height: bigint) {
        if (x.height !== String(height)) return null;
        this.asked = true;
        return { code: r.lightClientCodeHash, head: { hash: x.headerHash, next: x.nextValidatorsHash, seconds: BigInt(x.seconds), nanos: BigInt(x.nanos) } };
      },
    }));
    const segments = new Map<Hex, Uint8Array>(Object.entries<string>(v.segments).map(([k, b]) => [k, unhex(b)]));
    const beside: HeaderFiles = { segments, given: new Set(given), records, hops: v.hops };
    const r = said(() => {
      STEPS(v.steps, 'steps');
      v.hops.forEach((h: any) => HOP_STEPS(h.steps, 'hop'));
      followSteps(v.steps, { ...row, checkpoint: v.checkpoint ?? row.checkpoint }, Object.entries<Hex | null>(v.named).map(([h, x]) => [BigInt(h), x] as const), beside, S, by, v.size);
      return 'held';
    });
    if (r !== 'held') return String(r);
    return S.missing.length > 0 ? 'unverifiable ' + S.missing[0]!.reason : 'verified null';
  };
  const vectors: any[] = load('test/fixtures/zk/step-vectors.json');
  const out = vectors.map((v): Case => ({ name: v.name, want: `${v.expect.verdict} ${v.expect.reason}`, got: () => judge(v) }));
  /** a vector with a change */
  const add = (name: string, want: unknown, of: string, change: (v: any) => void, o: any = {}): void => void out.push({ name: 'steps: ' + name, want, got: () => {
    const v = structuredClone(vectors.find((x) => x.name === 'steps/' + of));
    change(v);
    return judge(v, typeof o === 'function' ? o(v) : o);
  } });
  const same = (): void => undefined;
  const segments = (v: any): Hex[] => Object.keys(v.segments).filter((k) => JSON.stringify(v.steps).includes(k));
  add('every segment comes in the container', 'verified null', 'every-step', same, (v: any) => ({ given: segments(v) }));
  add('a segment in the container that no path names', 'refused step_not_needed', 'every-step', same, (v: any) => ({ given: [...segments(v), word(1)] }));
  add('a backfill without a step', 'refused step_not_needed', 'every-step', (v) => v.steps.backfills.unshift({ rest: [], segments: [], to: '5' }));
  const wrapped = 'wrapped/the-last-step';
  const hop = (v: any): any => v.hops[0];
  for (const [name, o] of [['begins at', { to: '1' }], ['ends at', { from: '1' }]] as const) {
    add(`a false hop first that ${name} the same height`, 'refused step_not_needed', wrapped, (v) => v.hops.unshift({ ...hop(v), steps: [{ ...hop(v).steps[0], from: '2' }], ...o }));
  }
  const put = (s: any, i: number, x: Hex): void => void (s.publicValues = s.publicValues.slice(0, 2 + 64 * i) + x.slice(2) + s.publicValues.slice(2 + 64 * (i + 1)));
  add('a wrapped step to its own height', 'refused step_statement', wrapped, (v) => { const s = v.steps.updates.rest.at(-1); s.to = s.from; });
  add('a step in a hop to its own height', 'refused step_statement', wrapped, (v) => { const s = hop(v).steps[0]; s.to = s.from; put(s, 8, word(BigInt(s.from))); });
  add('a hop that proves the right header at another height', 'refused step_hop', wrapped, (v) => { const s = hop(v).steps[0]; s.to = '19700999'; put(s, 8, word(19700999)); }, { by: () => ({ holds: true }) });
  const first = (v: any): any => v.steps.updates.rest[0];
  add('the highest time', 'refused groth16_a', 'every-step', (v) => put(first(v), 11, word(2n ** 64n - 1n)));
  add('a time above', 'refused step_statement', 'every-step', (v) => put(first(v), 11, word(2n ** 64n)));
  add('the most nanoseconds', 'refused groth16_a', 'every-step', (v) => put(first(v), 12, word(999_999_999)));
  add('a whole second of nanoseconds', 'refused step_statement', 'every-step', (v) => put(first(v), 12, word(10n ** 9n)));
  out.push({ name: 'steps: the checks when files are missing', want: ['headers step_record_missing', 'headers step_hop_missing', 'headers segment_missing'], got: () => {
    const S = new Session();
    const missing = vectors.find((v) => v.expect.reason === 'segment_missing')!;
    judge({ ...vectors.find((v) => v.name === 'steps/' + wrapped), hops: [], records: [] }, { S });
    judge(missing, { S });
    return S.checks.map((c) => `${c.id} ${c.reason}`);
  } });
  return out;
}

// ---- the release account

const VOID = ['not_on_main_chain', 'wrong_signer', 'malformed', 'names_asserter', 'id_taken', 'published_late', 'valid_from_taken', null];
function account(load: Load): Case[] {
  const embedded = load('spec/release-list.json');
  const { vectors } = load('spec/release-list-proposal-vectors.json');
  /** the short form of a vector -> a list file (tools/zkev/release_list.py, published) */
  const published = (v: any, readAt: string): any => ({
    account: v.account, book: v.book, format: 'certen-release-list-published/1', readAt,
    entries: v.entries.map(({ release: s, names, ...e }: any) => {
      if (!s) return { ...e, release: null };
      const r = { ...embedded.releases.find((x: any) => x.id === s.of), ...s.set };
      for (const k of s.twice ?? []) r[k] = [r[k][0], ...r[k]];
      for (const k of s.reverse ?? []) r[k] = [...r[k]].reverse();
      const raw = canonical(r);
      return { ...e, data: hexOf(canonical({ format: 'certen-release-entry/1', id: r.id, sha256: sha(raw), validFrom: r.validFrom, ...names })), release: hexOf(raw) };
    }),
  });
  const out: Case[] = [];
  const changed = (of: () => any, i: number, o: any) => () => said(() => { const v = of(); return readReleaseAccount({ ...v, entries: v.entries.with(i, { ...v.entries[i], ...o }) }); });
  for (const v of vectors) {
    const readings = late(() => v.readings.map((r: any) => ({ operator: r.operator, account: published(v, r.readAt) })));
    for (const [time, want] of Object.entries(v.inForce)) {
      out.push({ name: `${v.name} at ${time}`, want, got: () => {
        const r = releaseAt(readings(), BigInt(time));
        return 'held' in r ? r.held : r.release.id;
      } });
    }
    out.push({
      name: v.name + ': what is ignored', want: [v.entries.flatMap((e: any, entry: number) => (e.void ? [{ entry, reason: e.void }] : [])), true],
      got: () => {
        const { releases, ignored } = readReleaseAccount(readings()[0].account);
        return [ignored, releases.length === 0 || checkReleaseList({ format: 'certen-release-list/1', readAt: readings()[0].account.readAt, releases }).releases === releases];
      },
    });
    const good = late(() => published(v, '9999999999'));
    v.entries.forEach((e: any, i: number) => {
      for (const x of VOID.filter((y) => y !== e.void)) out.push({ name: `${v.name}: entry ${i} as ${x}`, want: 'refused list_void', got: changed(good, i, { void: x }) });
    });
  }
  const good = late(() => published(vectors.find((v: any) => v.name === 'void-entries'), '9000000'));
  for (const [name, want, i, o] of [
    ['a position too high', 'refused list_order', 1, { position: '9' }], ['younger than the next', 'refused list_order', 6, { time: '1000000' }], ['a position twice', 'refused list_order', 2, { position: '7' }],
    ['the position of the one before', 'refused list_order', 4, { position: '2' }], ['younger than the reading', 'refused list_order', 7, { time: '9000001' }], ['no position', 'refused list_order', 1, { position: null }],
    ['nobody has the bytes', 'ReleaseBytesMissing', 1, { release: null }], ['other bytes', 'ReleaseBytesMissing', 1, { release: '0x00' }],
  ] as const) out.push({ name: 'void-entries: ' + name, want, got: changed(good, i, o) });
  const r0 = embedded.releases[0];
  for (const [name, v] of [
    ['null', null], ['another format', { ...embedded, format: 'x' }], ['no release', { ...embedded, releases: [] }], ['one id twice', { ...embedded, releases: [r0, { ...r0, validFrom: '1' }] }],
    ['one date twice', { ...embedded, releases: [r0, { ...r0, id: 'x' }] }], ['no deployment', { ...embedded, releases: [{ ...r0, deployments: [] }] }], ['no build', { ...embedded, releases: [{ ...r0, kernels: [] }] }],
    ['a second release without a build', { ...embedded, releases: [r0, { ...r0, id: 'x', validFrom: '1', kernels: [] }] }],
    ['a build twice', { ...embedded, releases: [{ ...r0, kernels: [...r0.kernels, r0.kernels[0]] }] }],
  ] as [string, unknown][]) out.push({ name: 'a release list: ' + name, want: 'RangeError', got: () => said(() => checkReleaseList(v)) });
  out.push({ name: 'a release list with one deployment and one build', want: 1, got: () => checkReleaseList({ ...embedded, releases: [{ ...r0, deployments: r0.deployments.slice(0, 1), kernels: r0.kernels.slice(0, 1) }] }).releases.length });
  out.push({ name: 'nobody needs the bytes of an entry by another signer, or beside the main chain', want: [7, 7], got: () => [0, 2].map((i) => { const a = good(); return readReleaseAccount({ ...a, entries: a.entries.with(i, { ...a.entries[i], release: null }) }).ignored.length; }) });
  const empty = late(() => ({ ...good(), entries: [] }));
  const ask = (...list: any[]) => (): unknown => { const r = releaseAt(list.map((account, i) => ({ operator: 'abc'[i]!, account: account() })), 2500000n); return 'held' in r ? r.held : r.release.id; };
  const shorter = late(() => ({ ...good(), entries: good().entries.slice(0, 2) }));
  for (const [name, want, got] of [['two operators that agree', 'the-second', ask(good, good)], ['an empty one counts for nothing', 'release_list_old', ask(good, empty)], ['two beside an empty one', 'the-second', ask(empty, good, good)],
    ['two that disagree', 'providers_disagree', ask(good, shorter)], ['one that disagrees with two', 'providers_disagree', ask(good, good, shorter)], ['one alone', 'release_list_old', ask(good)]] as const) out.push({ name: 'readings: ' + name, want, got });
  out.push({ name: 'an account of another form', want: 'refused format', got: () => said(() => readReleaseAccount({ ...good(), more: 1 })) });
  return out;
}

/** The small cases come first: the mutation tool stops at the first one that notices. kept: what was read and made, for a caller that asks many times. */
export function cases(read: Read, prove: Prove, kept = new Map<string, any>()): Case[] {
  const load: Load = (p) => kept.get(p) ?? kept.set(p, JSON.parse(read(p))).get(p);
  return [...addresses(load), ...byteCases(load), ...transactionCases(load), ...derivation(read, load), ...ends(load), ...historyCases(load, prove, kept), ...steps(load, prove), ...runCases(load, prove), ...limitCases(load), ...orderCases(load, prove, kept), ...files(load, prove, kept), ...account(load)];
}
