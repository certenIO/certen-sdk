/** The release list (ZKEV1 5, release.schema.json), and the reading of a list from its Accumulate account (RELEASE-LIST-PROPOSAL.md). */
import { sha256, unhex, type Hex } from './bytes.js';
import { anything, bytes, canonical, canonicalText, either, list, num, obj, oneOf, orNull, parse, plain, small, yesNo, type Of } from './json.js';
import { need } from './refusal.js';

const H32 = bytes(32);
const ADDRESS = bytes(20);
/** What a deployment has for every version of P_intent. */
const COMMON = {
  chainId: num(256), partition: plain, chainIdHash: H32, minHeaderHeight: num(64),
  adapter: ADDRESS, anchor: ADDRESS, lightClient: ADDRESS, verifierA: ADDRESS, verifierB: ADDRESS,
  adapterCodeHash: H32, anchorCodeHash: H32, lightClientCodeHash: H32, verifierACodeHash: H32, verifierBCodeHash: H32,
  intentProgramA: H32, intentProgramB: H32, stepProgramA: H32, stepProgramB: H32, aggProgramA: orNull(H32), aggProgramB: orNull(H32),
  checkpoint: obj({ height: num(64), headerHash: H32, nextValsHash: H32, timeSeconds: num(64), timeNanos: num(64) }),
};
const V4 = { ...COMMON, requiredFlags: small(0, 29), allowedExecutorVersions: list(small(1, 255)) };
/** 5.1. A pair in `rules` is an Accumulate version and its KourouPatch level; the list is that of the anchor. */
const V5 = { ...COMMON, statementVersion: small(5, 5), role: oneOf('payments', 'control'), rules: list(obj({ version: small(9, 65534), level: small(0, 65534) })), batchProgramA: H32, batchProgramB: H32 };
const ROW = either(V4, V5);
const BUILD = obj({
  creationCode: bytes(), creationHash: H32, runtimeCode: bytes(), deployer: ADDRESS, principalHashOffsets: list(small(0, 24576)), controlHashOffsets: list(small(0, 24576)),
});
const RELEASE = obj({ id: plain, validFrom: num(64), deployments: list(ROW), effectAsserter: anything, kernels: list(BUILD) });
const LIST = obj({ format: oneOf('certen-release-list/1'), readAt: num(64), releases: list(RELEASE) });
export type Row = Of<typeof ROW>;
/** A deployment for P_intent version 5. */
export type RowV5 = Extract<Row, { rules: unknown }>;
export const isV5 = (r: Row): r is RowV5 => 'rules' in r;
export type KernelBuild = Of<typeof BUILD>;
export type Release = Of<typeof RELEASE>;
export type ReleaseList = Of<typeof LIST>;

const twice = (a: readonly string[]): boolean => new Set(a).size !== a.length;
/** 5.1: what the constructor of the anchor takes: one to four pairs, rising by version and then by level, none before the tagged state tree (9 with level 2). */
const goodRules = (l: RowV5['rules']): boolean => {
  const place = (x: RowV5['rules'][number]): number => x.version * 65536 + x.level;
  return l.length >= 1 && l.length <= 4 && place(l[0]!) >= 9 * 65536 + 2 && l.every((x, i) => i === 0 || place(x) > place(l[i - 1]!));
};
/** 5.1: adapters that share an anchor differ in nothing that the anchor or its light client fixes. */
const ofAnchor = (r: Row): string => {
  const { adapter: _a, adapterCodeHash: _c, minHeaderHeight: _m, ...rest } = r;
  return canonicalText({ ...rest, role: null });
};
/** 5.1: what proves an intent at this deployment, alone or in a batch. */
const programsOf = (r: Row): Hex[] => [r.intentProgramA, r.intentProgramB, ...(isV5(r) ? [r.batchProgramA, r.batchProgramB] : [])];
/** 5.1: the programs of version 4 in the same release prove another statement, and an anchor is no light client. */
const goodV5 = (rows: readonly Row[]): boolean => rows.every((r) => !isV5(r) || (goodRules(r.rules)
  && !twice(programsOf(r)) && r.minHeaderHeight !== '0' && r.anchor !== r.lightClient
  && rows.every((x) => isV5(x) || !programsOf(x).some((p) => programsOf(r).includes(p)))
  && rows.every((x) => x.chainId !== r.chainId || (x === r || x.adapter !== r.adapter) && (x.anchor !== r.anchor || ofAnchor(x) === ofAnchor(r)))));
/** Whether a release that has the shape can be used: rows, kernel builds, and no build twice. */
const usable = (r: Release): boolean => r.deployments.length > 0 && r.kernels.length > 0 && !twice(r.kernels.map((k) => k.creationHash)) && goodV5(r.deployments);

/** The list that a verifier works with. Throws when it is none: then there is no answer, as that is no fault of a file. */
export function checkReleaseList(v: unknown): ReleaseList {
  let good = true;
  try {
    LIST(v, 'release list');
  } catch {
    good = false;
  }
  const l = v as ReleaseList;
  if (!good || l.releases.length === 0 || !l.releases.every(usable) || twice(l.releases.map((r) => r.id)) || twice(l.releases.map((r) => r.validFrom))) {
    throw new RangeError('the release list does not fit its schema, is empty somewhere, has an id, a validFrom or a creationHash twice, or has a deployment for version 5 that no anchor can be');
  }
  return l;
}

/** The release for a block with this time: the latest begun, or else the first of the list. */
export function inForce(releases: readonly Release[], time: bigint): Release {
  const begun = releases.filter((r) => BigInt(r.validFrom) <= time);
  return (begun.length > 0 ? begun : releases.slice(0, 1)).reduce((a, b) => (BigInt(b.validFrom) > BigInt(a.validFrom) ? b : a));
}

// ---- the account

/** Seconds between an entry and its validFrom. */
const LEAD = 3600n;
const VOID = ['not_on_main_chain', 'wrong_signer', 'malformed', 'names_asserter', 'id_taken', 'published_late', 'valid_from_taken'] as const;
export type VoidReason = (typeof VOID)[number];
const ENTRY = obj({ format: oneOf('certen-release-entry/1'), id: plain, sha256: H32, validFrom: num(64) });
const PUBLISHED = obj({
  book: plain, data: bytes(), mainChain: yesNo, position: orNull(num(64)), release: orNull(bytes()), time: num(64), txHash: H32, void: orNull(oneOf(...VOID)),
});
const ACCOUNT = obj({ account: plain, book: plain, entries: list(PUBLISHED), format: oneOf('certen-release-list-published/1'), readAt: num(64) });
/** What is read from outside. */
export const FORMS = { list: LIST, account: ACCOUNT, entry: ENTRY };
export type ReleaseAccount = Of<typeof ACCOUNT>;

/** Nobody gave the bytes that an entry names. Then nobody can say whether the entry is malformed. */
export class ReleaseBytesMissing extends Error {}

/** The release that an entry names, or null when it names none in the right form. Data above the 20,480 bytes that Accumulate takes is never in it: the longest text has 4,096. */
function releaseOf(e: Of<typeof PUBLISHED>): Release | null {
  const read = <T>(b: Uint8Array, shape: (v: unknown, at: string) => void): T | null => {
    try {
      const v = parse(b);
      shape(v, 'entry');
      return v as T;
    } catch {
      return null;
    }
  };
  const x = read<Of<typeof ENTRY>>(unhex(e.data), ENTRY);
  if (x === null) return null;
  if (e.release === null || sha256(unhex(e.release)) !== x.sha256) throw new ReleaseBytesMissing(x.sha256);
  const r = read<Release>(unhex(e.release), RELEASE);
  return r !== null && usable(r) && r.id === x.id && r.validFrom === x.validFrom ? r : null;
}

/**
 * The releases that count, in the order of the account, and the entries that do not, with the reason. The first valid entry of an id counts; a later one
 * changes nothing. Refuses a file that says something else of an entry than these rules do.
 */
export function readReleaseAccount(v: unknown): { releases: Release[]; ignored: { entry: number; reason: VoidReason }[] } {
  ACCOUNT(v, 'release account');
  const a = v as ReleaseAccount;
  const releases: Release[] = [];
  const ignored: { entry: number; reason: VoidReason }[] = [];
  let last: [bigint, bigint] | null = null;
  a.entries.forEach((e, i) => {
    need(e.mainChain === (e.position !== null), 'list_order', 'only an entry of the main chain has a position');
    need(BigInt(e.time) <= BigInt(a.readAt), 'list_order', 'an entry is younger than the reading');
    if (e.position !== null) {
      const at: [bigint, bigint] = [BigInt(e.position), BigInt(e.time)];
      need(last === null || (at[0] > last[0] && at[1] >= last[1]), 'list_order', 'the entries are not in the order of the account');
      last = at;
    }
    const r = e.mainChain && e.book === a.book ? releaseOf(e) : null;
    const reason: VoidReason | null = !e.mainChain ? 'not_on_main_chain'
      : e.book !== a.book ? 'wrong_signer'
        : r === null ? 'malformed'
          : r.effectAsserter !== null ? 'names_asserter'
            : releases.some((x) => x.id === r.id) ? 'id_taken'
              : releases.length > 0 && BigInt(r.validFrom) < BigInt(e.time) + LEAD ? 'published_late'
                : releases.some((x) => x.validFrom === r.validFrom) ? 'valid_from_taken' : null;
    need(e.void === reason, 'list_void', `entry ${i}: ${reason} by the rules`);
    if (reason !== null) ignored.push({ entry: i, reason });
    else releases.push(r!);
  });
  return { releases, ignored };
}

/** The release for a block with this time, from the readings of several operators, or what holds the leg. */
export function releaseAt(readings: readonly { operator: string; account: unknown }[], time: bigint): { release: Release } | { held: 'release_list_old' | 'providers_disagree' } {
  let found: Release | null = null;
  const operators = new Set<string>();
  for (const { operator, account } of readings) {
    const { releases } = readReleaseAccount(account);
    if (BigInt((account as ReleaseAccount).readAt) < time || releases.length === 0) continue;
    operators.add(operator);
    const r = inForce(releases, time);
    if (found !== null && releaseHash(r) !== releaseHash(found)) return { held: 'providers_disagree' };
    found = r;
  }
  return operators.size >= 2 ? { release: found! } : { held: 'release_list_old' };
}

/** The name of a release in a core, and of a list in an answer. */
export const releaseHash = (r: Release | ReleaseList): Hex => sha256(canonical(r));
