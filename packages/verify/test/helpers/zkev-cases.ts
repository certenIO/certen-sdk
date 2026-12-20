// What zkev/1 has to say, as cases: the vectors of the specification, the recorded answers of the contract, and the rules that no vector can show.
// No test library here: the mutation tool runs the same cases (tools/zk-groth16/mutate.mjs). Cases about bytes are in zkev-byte-cases.ts.
import { createHash } from 'node:crypto';
import { unhex, type Hex } from '../../src/zk/bytes.js';
import { HOP_STEPS, STEPS } from '../../src/zk/format.js';
import { canonical } from '../../src/zk/json.js';
import { kernelAddress, kernelUrlOk } from '../../src/zk/kernel/address.js';
import { decodeIndex, leafOf } from '../../src/zk/kernel/derivation.js';
import { Malformed, Refusal } from '../../src/zk/refusal.js';
import { checkReleaseList, readReleaseAccount, releaseAt, ReleaseBytesMissing } from '../../src/zk/release.js';
import { NotThisOutcome, verifyRun, type Options } from '../../src/zk/run.js';
import { Session } from '../../src/zk/session.js';
import { followSteps, type HeaderFiles, type Prove } from '../../src/zk/statement/steps.js';
import { merkleRoot } from '../../src/zk/statement/transaction.js';
import { derivationCases, sharedCases, SHARED, type Case as Index } from './derivation-cases.js';
import { byteCases, transactionCases } from './zkev-byte-cases.js';
import { answerOf, fileVectors, standIn } from './zkev-files.js';

export interface Case { name: string; want: unknown; got: () => unknown }
type Read = (path: string) => string;
type Load = (path: string) => any;
const sha = (b: Uint8Array | string): Hex => `0x${createHash('sha256').update(b).digest('hex')}`;
const hexOf = (b: Uint8Array): Hex => '0x' + Buffer.from(b).toString('hex');

/** Made when it is first asked for. */
function late<T>(f: () => T): () => T {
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
    if (e instanceof NotThisOutcome) return 'NotThisOutcome';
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
    return {
      name: v.name, want: { ...v.expect, answer },
      got: () => {
        const list = lists.get(v.releaseList) ?? lists.set(v.releaseList, checkReleaseList(listOf(v))).get(v.releaseList);
        const r = said(() => verifyRun(bytesOf(v), list, { trustedBlocks: v.trustedBlocks, require: v.require as Options['require'], finality: standIn(v.finality), prove })) as any;
        return typeof r === 'string' ? r : { verdict: r.verdict, reason: r.reason, answer: answerOf(r) };
      },
    };
  });
}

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
  return load('test/fixtures/zk/step-vectors.json').map((v: any): Case => ({
    name: v.name, want: v.expect,
    got: () => {
      const S = new Session();
      const records = v.records.map((x: any) => ({
        asked: false, used: true,
        at(r: any, height: bigint) {
          if (x.height !== String(height)) return null;
          this.asked = true;
          return { code: r.lightClientCodeHash, head: { hash: x.headerHash, next: x.nextValidatorsHash, seconds: BigInt(x.seconds), nanos: BigInt(x.nanos) } };
        },
      }));
      const segments = new Map<Hex, Uint8Array>(Object.entries<string>(v.segments).map(([k, b]) => [k, unhex(b)]));
      const beside: HeaderFiles = { segments, given: new Set(), records, hops: v.hops };
      const r = said(() => {
        STEPS(v.steps, 'steps');
        v.hops.forEach((h: any) => HOP_STEPS(h.steps, 'hop'));
        followSteps(v.steps, { ...row, checkpoint: v.checkpoint ?? row.checkpoint }, Object.entries<Hex | null>(v.named).map(([h, x]) => [BigInt(h), x] as const), beside, S, prove, v.size);
        return 'held';
      });
      if (r !== 'held') return { verdict: 'refused', reason: String(r).slice('refused '.length) };
      return S.missing.length > 0 ? { verdict: 'unverifiable', reason: S.missing[0]!.reason } : { verdict: 'verified', reason: null };
    },
  }));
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
    ['younger than the reading', 'refused list_order', 7, { time: '9000001' }], ['no position', 'refused list_order', 1, { position: null }],
    ['nobody has the bytes', 'ReleaseBytesMissing', 1, { release: null }], ['other bytes', 'ReleaseBytesMissing', 1, { release: '0x00' }],
  ] as const) out.push({ name: 'void-entries: ' + name, want, got: changed(good, i, o) });
  const r0 = embedded.releases[0];
  for (const [name, v] of [
    ['null', null], ['another format', { ...embedded, format: 'x' }], ['no release', { ...embedded, releases: [] }], ['one id twice', { ...embedded, releases: [r0, { ...r0, validFrom: '1' }] }],
    ['one date twice', { ...embedded, releases: [r0, { ...r0, id: 'x' }] }], ['no deployment', { ...embedded, releases: [{ ...r0, deployments: [] }] }], ['no build', { ...embedded, releases: [{ ...r0, kernels: [] }] }],
    ['a build twice', { ...embedded, releases: [{ ...r0, kernels: [...r0.kernels, r0.kernels[0]] }] }],
  ] as [string, unknown][]) out.push({ name: 'a release list: ' + name, want: 'RangeError', got: () => said(() => checkReleaseList(v)) });
  return out;
}

/** The small cases come first: the mutation tool stops at the first one that notices. kept: what was read and made, for a caller that asks many times. */
export function cases(read: Read, prove: Prove, kept = new Map<string, any>()): Case[] {
  const load: Load = (p) => kept.get(p) ?? kept.set(p, JSON.parse(read(p))).get(p);
  return [...addresses(load), ...byteCases(load), ...transactionCases(load), ...derivation(read, load), ...account(load), ...steps(load, prove), ...files(load, prove, kept)];
}
