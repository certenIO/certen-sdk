/**
 * The verdict on one zkev/1 file of a leg that ran (ZKEV1 1.1, 2, 7.3, 8, 9.1). A file of a leg that did not run is judged up to its outcome: what can be
 * refused before it is refused here, and for the rest there is no answer (NotThisOutcome), never `verified`. Not exported by the package.
 */
import { hex, sha256, tail20, unhex, type Hex } from './bytes.js';
import { ADDITION, ADDITION_KINDS, CORE, isHex, type Addition, type AdditionOf, type Core } from './format.js';
import { verifyBothStacks } from './groth16/index.js';
import { canonical, parse, sized } from './json.js';
import { isKernelCall } from './kernel/abi.js';
import { checkAccumulateReceipt, checkLeg, checkProof, claimedRow, type LegFacts } from './leg.js';
import { need, Refusal } from './refusal.js';
import { inForce, type ReleaseList } from './release.js';
import { Session, type Check } from './session.js';
import type { Prove } from './statement/steps.js';
import { EVENT, included, ofChain, readHeader, RecordsFile, type Header } from './target/block.js';

/** What a finality module says: the proof holds, it does not, or this verifier has no rule or no pins for such a proof. */
export type Finality = (evidence: Uint8Array, chainId: bigint, number: bigint, hash: Hex, level: 2 | 3) => { holds: true } | { holds: false; why: string } | { holds: null };
export interface Options {
  /** Blocks that the caller vouches for. */
  trustedBlocks?: readonly { chainId: string; hash: Hex }[];
  require?: readonly ('proven' | 'authority' | 'finality:2' | 'finality:3')[];
  finality?: Finality | null;
  /** Segment files beside the evidence, by name. */
  segments?: ReadonlyMap<Hex, Uint8Array>;
  /** The check of both proofs. For tests only. */
  prove?: Prove;
}
export type Basis = 'finality' | 'caller' | 'none';
export interface Verdict {
  verdict: 'verified' | 'refused' | 'unverifiable';
  reason: string | null;
  detail: string | null;
  evidenceHash: Hex | null;
  evidenceSize: string | null;
  /** null: nobody can say, as long as one block of the answer may be made up */
  intentProven: boolean | null;
  actionKey: { chainId: string; kernel: Hex; kind: number; legIndex: number; txHash: Hex } | null;
  outcome: { authorization: string; block: { hash: Hex; number: string; timestamp: string }; leaf: Hex; reason: null; status: 'executed'; transaction: Hex } | null;
  effects: { declaration: null; verdict: string; which: never[]; why: null } | null;
  block: { basis: Basis; level: number };
  blocks: { role: string; number: string; hash: Hex; basis: Basis; level: number }[];
  checks: Check[];
  trust: string[];
  notShown: string[];
}

/** The file is about a leg that did not run, and nothing before its outcome is wrong. */
export class NotThisOutcome extends Error {}

interface Files { control: AdditionOf<'control'>[]; finality: AdditionOf<'finality'>[]; hop: AdditionOf<'hop'>[]; records: AdditionOf<'records'>[]; state: AdditionOf<'state'>[] }

/** 2: a bare core, or a container with its additions and segments in their order. */
function open(raw: Uint8Array, S: Session, sawCore: (bytes: Uint8Array) => void): { core: Core; files: Files; segments: Map<Hex, Uint8Array> } {
  const v = parse(raw);
  const segments = new Map<Hex, Uint8Array>();
  let [bare, adds]: [unknown, unknown[]] = [v, []];
  if (v.format === 'zkev-file/1') {
    need(Object.keys(v).join() === 'additions,core,format,segments' && Array.isArray(v.additions), 'format', 'container');
    need(Array.isArray(v.segments) && v.segments.every(isHex), 'format', 'segments');
    let last = '';
    for (const x of v.segments as Hex[]) {
      const b = unhex(x);
      const name = sha256(b);
      need(name > last, 'format', 'the segments are not in order, or one is there twice');
      segments.set(name, b);
      last = name;
    }
    [bare, adds] = [v.core, v.additions as unknown[]];
  }
  CORE(bare, 'core');
  sized(bare);
  const core = bare as Core;
  const bytes = canonical(core);
  sawCore(bytes);
  const name = sha256(bytes);
  S.ok('format', `${bytes.length} bytes`);
  const files: Files = { control: [], finality: [], hop: [], records: [], state: [] };
  let last: string | null = null;
  for (const a of adds) {
    const kind = (a as { kind?: unknown } | null)?.kind;
    need(typeof kind === 'string', 'format', 'addition');
    need((ADDITION_KINDS as readonly string[]).includes(kind), 'addition_unknown', kind.slice(0, 40));
    ADDITION(a, 'addition');
    sized(a);
    const x = a as Addition;
    need(!('core' in x) || x.core === name, 'addition_core');
    need(x.kind !== 'state' || core.outcome.status === 'not_executed', 'addition_core', 'a state for a leg that ran');
    const place = orderKey(x);
    need(last === null || place > last, 'format', 'the additions are not in order, or one is there twice');
    last = place;
    (files[x.kind] as Addition[]).push(x);
  }
  return { core, files, segments };
}
/** A text that sorts as the additions have to: by kind, then inside the kind. No hex digit and no figure sorts before the space. */
function orderKey(a: Addition): string {
  const n = (x: number | string): string => String(x).padStart(20, '0');
  const place = a.kind === 'control' ? [a.event.header, n(a.event.index), n(a.event.logIndex)]
    : a.kind === 'finality' ? [a.block, n(a.level)]
      : a.kind === 'hop' ? [n(a.from), n(a.to)] : [a.block];
  return [a.kind, ...place].join(' ');
}

/** 9.3, for a leg that ran: each file is read, so that a broken one is refused by its own name, and then no element of the core asks for it. */
function refuseControls(files: readonly AdditionOf<'control'>[], f: LegFacts): void {
  for (const x of files) {
    const { log, transaction } = included(x.event, 'the receipt of a CONTROL');
    need(log.address === f.leg.kernel && log.topics.length === 3 && log.topics[0] === EVENT.control, 'control_receipt', 'not this event of this kernel');
    ofChain(transaction, f.chain, 'the receipt of a CONTROL');
  }
  need(files.length === 0, 'control_receipt', 'a file that no CONTROL in the core asks for');
}

/** 7.3. -> the adapter that the kernel names, and the hash of the transaction */
function checkRun(core: Core, f: LegFacts, D: Header, S: Session): { adapter: Hex; transaction: Hex } {
  const { event, block } = core.outcome;
  need(event!.header === block, 'event_block');
  const { log, transaction } = included(event!, 'the run');
  need(log.address === f.leg.kernel, 'executed_log', 'address');
  need(log.topics.length === 3 && log.topics[0] === (f.leg.kind === 1 ? EVENT.executed : EVENT.control), 'executed_log', 'event');
  need(log.topics[1] === f.intent.hash, 'executed_log', 'transaction hash');
  need(hex(log.data.subarray(0, 32)) === f.leaf, 'executed_log', 'leaf');
  ofChain(transaction, f.chain, 'the run');
  need(f.leg.notBefore <= D.timestamp && D.timestamp <= f.leg.notAfter, 'window_rule');
  const adapter = tail20(log.topics[2]!);
  need(f.rows.some((r) => r.adapter === adapter) === (core.authorization.status === 'proven_on_chain'), 'authorization_status', `the leg ran through ${adapter}`);
  S.ok('kernel_call', isKernelCall(transaction, f.leg.kernel, f.leg.kind) ? 'direct' : 'wrapped');
  return { adapter, transaction: transaction.hash };
}

/** 9.1 and 1.1: what speaks for each block that the answer rests on. */
function checkBlocks(additions: readonly AdditionOf<'finality'>[], chain: string, o: Options, S: Session): Verdict['blocks'] {
  const final = new Map<Hex, number>();
  const unjudged = new Set<Hex>();
  for (const a of additions) {
    const h = S.blocks.find((x) => x.block.hash === a.block)?.block;
    need(h !== undefined, 'finality_invalid', 'for a block that the answer does not rest on');
    need(a.level === 2 || a.level === 3, 'finality_invalid', 'level');
    const said = o.finality?.(unhex(a.evidence), BigInt(chain), h.number, h.hash, a.level) ?? { holds: null };
    if (said.holds === true) final.set(h.hash, Math.max(a.level, final.get(h.hash) ?? a.level));
    else if (said.holds === null) unjudged.add(h.hash); // that says nothing about the file
    else throw new Refusal('finality_invalid', said.why);
  }
  const trusted = o.trustedBlocks ?? [];
  const blocks = S.blocks.map(({ role, block }) => {
    const here = trusted.some((x) => x.hash === block.hash && x.chainId === chain);
    need(here || !trusted.some((x) => x.hash === block.hash), 'block_authentication', `the caller says that block ${block.number} is of another chain`);
    const basis: Basis = final.has(block.hash) ? 'finality' : here ? 'caller' : 'none';
    return { role, number: String(block.number), hash: block.hash, basis, level: final.get(block.hash) ?? 1 };
  });
  if (unjudged.size > 0) S.notShown.add('finality_not_judged');
  for (const b of [...blocks].reverse()) {
    if (b.basis !== 'none') continue;
    if (unjudged.has(b.hash)) S.unverifiable('finality', 'finality_not_judged', `this verifier cannot judge the finality proof of block ${b.number} (${b.role})`, true);
    else S.unverifiable('block_authentication', 'block_authentication', `nothing shows that block ${b.number} is on the chain (${b.role})`, true);
  }
  return blocks;
}

/** Names of missing parts that only make the answer weaker: what the file shows is told all the same. */
const ONLY_WEAKER = ['block_authentication', 'finality_not_judged', 'finality_level', 'authority', 'not_proven'];

/** list: what checkReleaseList let through. */
export function verifyRun(raw: Uint8Array, list: ReleaseList, o: Options = {}): Verdict {
  const S = new Session();
  const prove = o.prove ?? verifyBothStacks;
  let evidence: Uint8Array | null = null;
  /** what the file shows, once nothing in it is wrong */
  let facts: Pick<Verdict, 'actionKey' | 'blocks' | 'effects'> & { outcome: NonNullable<Verdict['outcome']> } | null = null;
  let [verdict, reason, detail]: [Verdict['verdict'], string | null, string | null] = ['verified', null, null];
  try {
    const { core, files, segments } = open(raw, S, (b) => (evidence = b));
    const { leg: ref, outcome: out, authorization: auth } = core;
    const f = checkLeg(core, list, S);

    const D = readHeader(out.block, 'outcome.block');
    S.restsOn('the deciding block', D);
    if (D.timestamp > BigInt(list.readAt)) S.notShown.add('release_list_older_than_block');
    const ran = out.status === 'executed';
    need((out.parent === null) === ran, 'outcome_form', 'parent');
    need((out.created === null) === ran, 'outcome_form', 'created');
    need((out.event === null) !== ran, 'outcome_form', 'event');
    if (!ran) need(readHeader(out.parent!, 'outcome.parent').hash === D.parent, 'parent_link');
    const force = inForce(list.releases, D.timestamp);
    need(force.id === f.release.id, 'release_not_in_force', `in force: ${force.id}`);
    S.ok('block', `number ${D.number}`);
    if (!ran) throw new NotThisOutcome('this function judges legs that ran');

    need(out.reason === null && out.epochs.length === 0 && out.afterRun === null, 'outcome_form', 'executed');
    need(auth.status !== 'not_proven_on_chain', 'authorization_status', 'a verifier accepted a leg that ran');
    refuseControls(files.control, f);
    const run = checkRun(core, f, D, S);
    S.trust.add('checked_by_contract');
    S.ok('outcome', 'executed');

    if (auth.status === 'proven_on_chain') S.trust.add('proof_systems');
    const row = claimedRow(core, f);
    if (row !== null) {
      need(run.adapter === row.adapter, 'canonical_choice', 'the leg ran through another adapter of the release');
      const records = files.records.map((x) => new RecordsFile(x, S));
      const given = { segments: new Map([...(o.segments ?? []), ...segments]), given: new Set(segments.keys()), records, hops: files.hop };
      checkProof(core, f, row, D, out.event!, given, S, prove);
    } else {
      checkAccumulateReceipt(auth.accumulateReceipt!, f.intent.hash);
      need(files.records.length === 0 && files.hop.length === 0 && segments.size === 0, 'step_not_needed', 'records, hops or segments for a leg without steps');
      for (const x of ['accumulate_not_proven', 'leg_time_unproven', 'verifier_not_in_release']) S.notShown.add(x);
      S.ok('authorization', "not judged: the kernel's verifier is not in this release");
    }
    // then nothing is told, so the answer below never says "no effect" for such a release
    if (f.release.effectAsserter !== null) S.unverifiable('effects', 'effects_format', 'this version cannot read effect declarations');
    const blocks = checkBlocks(files.finality, ref.chainId, o, S);
    if (blocks.some((b) => b.basis === 'caller')) S.trust.add('block_from_caller');
    const level = Math.min(...blocks.map((b) => b.level));
    for (const r of o.require ?? []) {
      if (r === 'authority') S.unverifiable('require', 'authority', 'the file does not show who approved');
      else if (r === 'proven') {
        if (auth.status !== 'proven_on_chain' || blocks.some((b) => b.basis === 'none')) S.unverifiable('require', 'not_proven', 'no proof that Accumulate executed this transaction, so nothing shows that it was signed');
      } else if (r !== 'finality:2' && r !== 'finality:3') throw new RangeError(`unknown requirement ${String(r)}`);
      else if (level < Number(r.slice(-1))) S.unverifiable('require', 'finality_level', `level ${level}, asked for ${r.slice(-1)}`);
    }
    const first = S.missing[0];
    if (first !== undefined) [verdict, reason, detail] = ['unverifiable', first.reason, first.detail];
    facts = {
      actionKey: { chainId: ref.chainId, kernel: ref.kernel, kind: ref.kind, legIndex: ref.legIndex, txHash: ref.txHash }, blocks,
      effects: { declaration: null, verdict: 'no_effect_declared', which: [], why: null },
      outcome: { authorization: auth.status, block: { hash: D.hash, number: String(D.number), timestamp: String(D.timestamp) }, leaf: f.leaf, reason: null, status: 'executed', transaction: run.transaction },
    };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    [verdict, reason, detail] = [e.reason === 'too_large' ? 'unverifiable' : 'refused', e.reason, e.detail]; // a file above what this verifier takes says nothing about the leg
    S.checks.push({ id: reason, verdict, reason, detail });
  }
  const told = S.missing.every((x) => ONLY_WEAKER.includes(x.reason)) ? facts : null;
  /** the weakest of what speaks for the blocks */
  const basis: Basis = told === null ? 'none' : (['none', 'caller', 'finality'] as const).find((b) => told.blocks.some((x) => x.basis === b))!;
  const bytes = evidence as Uint8Array | null;
  return {
    verdict, reason, detail, evidenceHash: bytes && sha256(bytes), evidenceSize: bytes && String(bytes.length),
    intentProven: basis === 'none' ? null : told!.outcome.authorization === 'proven_on_chain',
    actionKey: told && told.actionKey, outcome: told && told.outcome, effects: told && told.effects,
    block: { basis, level: told === null ? 1 : Math.min(...told.blocks.map((b) => b.level)) }, blocks: facts === null ? [] : facts.blocks,
    checks: S.checks, trust: [...S.trust].sort(), notShown: [...S.notShown].sort(),
  };
}
