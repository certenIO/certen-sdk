/** The headers (ZKEV1 6.4): from the checkpoint of the release to every height that the statement names, one proven step after the other. */
import { ascii, sha256, unhex, words, MAX64, type Hex } from '../bytes.js';
import { SEGMENT, type Path, type Step, type Steps } from '../format.js';
import { verifyBothStacks } from '../groth16/index.js';
import { parse } from '../json.js';
import { need, Refusal } from '../refusal.js';
import type { Row } from '../release.js';
import { Session } from '../session.js';

const STEP_3 = sha256(ascii('ZKLC/P_step/v3'));
const AGG_1 = sha256(ascii('ZKLC/P_agg/v1'));
const E9 = 10n ** 9n;

export interface Head { hash: Hex; next: Hex; seconds: bigint; nanos: bigint }
export const sameHead = (a: Head, b: Head): boolean => a.hash === b.hash && a.next === b.next && a.seconds === b.seconds && a.nanos === b.nanos;
const later = (a: Head, b: Head): boolean => a.seconds > b.seconds || (a.seconds === b.seconds && a.nanos > b.nanos);

/** A file that shows what a light client holds (9.4). `head` null: it holds none at this height. The whole null: the file does not show this height. */
export interface Records {
  at(row: Row, height: bigint): { code: Hex; head: Head | null } | null;
  /** whether it showed a height that a step asked for, and whether each of its nodes was used */
  readonly asked: boolean;
  readonly used: boolean;
}
export interface HeaderFiles {
  /** segment files by name */
  segments: ReadonlyMap<Hex, Uint8Array>;
  /** the names of those that came in the container: a path has to name each */
  given: ReadonlySet<Hex>;
  records: readonly Records[];
  hops: readonly { from: string; to: string; steps: Step[] }[];
}
export type Prove = typeof verifyBothStacks;
/** The steps in one segment file. */
export const SEGMENT_STEPS = 100;

const programs = (a: Hex, b: Hex): [Uint8Array, Uint8Array] => [unhex(a), unhex(b)];
/** Both proofs of one statement, by exactly these two programs. */
export function bothProofs(prove: Prove, a: Hex, b: Hex, values: Uint8Array, proofA: Hex | null, proofB: Hex | null, where: string): void {
  const [pa, pb] = programs(a, b);
  const r = prove({ program: pa, publicValues: values, proof: proofA === null ? null : unhex(proofA) }, { program: pb, publicValues: values, proof: proofB === null ? null : unhex(proofB) }, [[pa, pb]]);
  if (r.holds !== true) throw new Refusal(r.reason, where);
}

class NoSegment extends Error {}

class Walker {
  /** every header on the update path */
  readonly up = new Map<bigint, Head>();
  /** and on the backfill paths */
  readonly back = new Map<bigint, Head>();
  readonly read = new Set<Hex>();
  readonly hopped = new Set<string>();
  constructor(readonly row: Row, readonly files: HeaderFiles, readonly prove: Prove, readonly S: Session, readonly size: number) {}

  /** The steps of a path, out of its segment files and then its rest. */
  *steps(path: Path): Generator<Step> {
    need(path.rest.length < this.size, 'step_cut', 'a full segment in the core');
    for (const name of path.segments) {
      const raw = this.files.segments.get(name);
      if (raw === undefined) throw new NoSegment(name);
      this.read.add(name);
      need(sha256(raw) === name, 'segment_hash', name);
      let g: { chainId: string; lightClient: Hex; steps: Step[] };
      try {
        const v = parse(raw);
        SEGMENT(v, 'segment');
        g = v as unknown as typeof g;
      } catch (e) {
        throw e instanceof Refusal ? new Refusal('segment_format', e.message) : e;
      }
      need(g.chainId === this.row.chainId && g.lightClient === this.row.lightClient, 'segment_format', 'of another light client');
      need(g.steps.length === this.size, 'step_cut', `${g.steps.length} steps in a segment`);
      yield* g.steps;
    }
    yield* path.rest;
  }

  /** Along one path. start null: a backfill, which begins at a header of the update path. -> the header it begins at and the last one. */
  walk(path: Path, start: [bigint, Head] | null): { from: bigint | undefined; end: [bigint, Head] } {
    const backfill = start === null;
    let at = start;
    let from: bigint | undefined;
    for (const s of this.steps(path)) {
      const [a, b] = [BigInt(s.from), BigInt(s.to)];
      if (at === null) {
        const head = this.up.get(a);
        need(head !== undefined, 'step_chain_gap', `the update path has no header ${a}`);
        at = [a, head];
      }
      from ??= a;
      need(a === at[0], 'step_chain_gap', `a step from ${a}, after header ${at[0]}`);
      need(b > a, 'step_statement', 'height');
      at = [b, s.kind === 'direct' ? this.direct(s, at[1], backfill) : this.wrapped(s, at[1])];
      (backfill ? this.back : this.up).set(...at);
    }
    need(at !== null && BigInt(path.to) === at[0], 'step_not_needed', 'the path does not end at its `to`');
    return { from, end: at };
  }

  direct(s: Extract<Step, { kind: 'direct' }>, start: Head, backfill: boolean): Head {
    const { row } = this;
    const raw = unhex(s.publicValues);
    const aggregate = raw.length === 480 && !backfill; // where the row names no aggregate programs, the programs differ below
    need(aggregate || raw.length === 512, 'step_statement', 'the length of the public values');
    const w = words(raw);
    const n = (i: number): bigint => BigInt(w[i]!);
    need(w[0] === (aggregate ? AGG_1 : STEP_3) && n(1) === (aggregate ? 1n : 3n), 'step_statement', 'statement or version');
    need(w[2] === row.chainIdHash, 'step_statement', 'another partition');
    need(n(3) === BigInt(s.from) && n(8) === BigInt(s.to), 'step_statement', 'heights');
    need(sameHead({ hash: w[4]!, next: w[5]!, seconds: n(6), nanos: n(7) }, start), 'step_statement', 'it does not start at the header before');
    need(n(8) > n(3), 'step_statement', 'height');
    const end: Head = { hash: w[9]!, next: w[10]!, seconds: n(11), nanos: n(12) };
    need(later(end, start) && end.seconds <= MAX64 && end.nanos < E9, 'step_statement', 'time');
    need(aggregate || n(15) >= 1n, 'step_statement', 'no item');
    need(!backfill || n(15) === 1n, 'step_statement', 'a backfill of more than one item');
    const [a, b] = aggregate ? [row.aggProgramA, row.aggProgramB] : [row.stepProgramA, row.stepProgramB];
    need(s.programA === a && s.programB === b, 'step_statement', 'other programs');
    bothProofs(this.prove, s.programA, s.programB, raw, s.proofA, s.proofB, `the step from ${s.from} to ${s.to}`);
    return end;
  }

  /** A wrapped step states a header. A hop of direct steps proves it from the one before, and the light client holds it. */
  wrapped(s: Extract<Step, { kind: 'wrapped' }>, start: Head): Head {
    const { S, row } = this;
    const end: Head = { hash: s.headerHash, next: s.nextValidatorsHash, seconds: BigInt(s.seconds), nanos: BigInt(s.nanos) };
    need(later(end, start), 'step_statement', 'time');
    const shown = this.files.records.map((r) => r.at(row, BigInt(s.to))).filter((x) => x !== null);
    if (shown.length === 0) S.unverifiable('headers', 'step_record_missing', `nothing shows that the light client holds header ${s.to}`);
    for (const { code, head } of shown) {
      need(code === row.lightClientCodeHash, 'light_client_code', 'records');
      need(head !== null && sameHead(head, end), 'step_record', `the light client holds another header at ${s.to}, or none`);
    }
    this.hopped.add(`${s.from} ${s.to}`);
    const hop = this.files.hops.find((h) => h.from === s.from && h.to === s.to);
    if (hop === undefined || hop.steps.length === 0) {
      S.unverifiable('headers', 'step_hop_missing', `nothing proves the way from ${s.from} to ${s.to}`);
      return end;
    }
    let at: [string, Head] = [s.from, start];
    for (const p of hop.steps) {
      need(p.kind === 'direct', 'step_statement', 'a wrapped step in a hop');
      need(p.from === at[0], 'step_chain_gap', `in the hop to ${s.to}`);
      at = [p.to, this.direct(p, at[1], false)];
    }
    need(at[0] === s.to && sameHead(at[1], end), 'step_hop', 'the proofs end at another header than the step');
    return end;
  }
}

/**
 * From the checkpoint to every named height. named: [height, hash], a null hash for one that the statement does not show. -> the headers, and in `reached` each
 * other one on the way, or null when a segment file is missing: then the session says so.
 */
export function followSteps(steps: Steps, row: Row, named: readonly (readonly [bigint, Hex | null])[], files: HeaderFiles, S: Session, prove: Prove = verifyBothStacks, size = SEGMENT_STEPS, reached: Map<bigint, Head> = new Map()): Map<bigint, Head> | null {
  const c = row.checkpoint;
  const start: [bigint, Head] = [BigInt(c.height), { hash: c.headerHash, next: c.nextValsHash, seconds: BigInt(c.timeSeconds), nanos: BigInt(c.timeNanos) }];
  const w = new Walker(row, files, prove, S, size);
  w.up.set(...start);
  const needed = new Set<bigint | undefined>(named.map(([x]) => x));
  const ends = new Map<bigint, Head>();
  let last = 0n;
  let end: bigint;
  try {
    end = w.walk(steps.updates, start).end[0];
    for (const p of steps.backfills) {
      const { from, end: [height, head] } = w.walk(p, null);
      need(!w.up.has(height) && named.some(([x]) => x === height), 'step_not_needed', `a path to height ${height}`);
      need(height > last, 'step_not_needed', 'the paths do not ascend, or one is there twice');
      needed.add(from);
      ends.set(height, head);
      last = height;
    }
  } catch (e) {
    if (!(e instanceof NoSegment)) throw e;
    S.unverifiable('headers', 'segment_missing', `no file for segment ${e.message}`);
    return null;
  }
  const known = new Map<bigint, Head>();
  for (const [height, hash] of named) {
    const head = w.up.get(height) ?? ends.get(height);
    need(head !== undefined, 'step_chain_gap', `no path to header ${height}`);
    need(hash === null || head.hash === hash, 'header_hash', `height ${height}`);
    known.set(height, head);
  }
  for (const x of [...w.up, ...w.back]) reached.set(...x);
  need(needed.has(end), 'step_not_needed', 'updates after the last one needed'); // without an update that is the checkpoint, where every path begins
  need([...files.given].every((x) => w.read.has(x)), 'step_not_needed', 'a segment that no path names');
  need(files.hops.every((h) => w.hopped.has(`${h.from} ${h.to}`)), 'step_not_needed', 'a hop that no wrapped step asks for');
  for (const r of files.records) {
    need(r.asked, 'step_not_needed', 'a records file that shows no header of a wrapped step');
    need(r.used, 'node_unused', 'records');
  }
  return known;
}

/** 9.6: one update path of direct steps from any header that is reached to this height. */
export function followDirect(steps: readonly Step[], reached: ReadonlyMap<bigint, Head>, height: bigint, row: Row, prove: Prove): Head {
  const w = new Walker(row, { segments: new Map(), given: new Set(), records: [], hops: [] }, prove, new Session(), SEGMENT_STEPS);
  let at = BigInt(steps[0]!.from);
  let head = reached.get(at);
  need(head !== undefined, 'step_chain_gap', `the core does not reach header ${at}`);
  for (const s of steps) {
    need(s.kind === 'direct', 'step_statement', 'a wrapped step to the header of the accounts');
    need(BigInt(s.from) === at, 'step_chain_gap', `a step from ${s.from}, after header ${at}`);
    head = w.direct(s, head, false);
    at = BigInt(s.to);
  }
  need(at === height, 'step_chain_gap', `the steps end at ${at}, and not at ${height}`);
  return head;
}
