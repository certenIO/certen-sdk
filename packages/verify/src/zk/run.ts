/** The verdict on one zkev/1 file (ZKEV1 1.1, 2, 7.3, 7.4, 8, 9): of a leg that ran, or of one that did not and no longer can. */
import { checkAuthority, type Approvers } from './authority/index.js';
import { hex, sha256, tail20, unhex, ZERO, type Hex } from './bytes.js';
import { ADDITION, ADDITION_KINDS, CORE, isHex, type Addition, type AdditionOf, type Core } from './format.js';
import { verifyBothStacks } from './groth16/index.js';
import { canonical, parse, sized, sizedAuthority } from './json.js';
import { isKernelCall } from './kernel/abi.js';
import { accountId } from './kernel/address.js';
import { checkAccumulateReceipt, checkLeg, checkProof, claimedRow, type LegFacts, type ProofFacts } from './leg.js';
import { need, quoted, Refusal } from './refusal.js';
import { inForce, type ReleaseList } from './release.js';
import { Session, type Check } from './session.js';
import { answerSlots, checkSlots, expectedSlots, shapeOfSlots, type ExpectedSlot, type ShownSlots, type SlotAnswer } from './slots.js';
import { SEGMENT_STEPS, type Prove } from './statement/steps.js';
import { allOurs, born, checkEnds, checkReason, checkTimes, isIn, launchSet, replay, type Dead, type Member, type Reason } from './outcome/history.js';
import { checkAfter, checkAnchored, checkControls, checkCreated, checkHistory, checkRecords, checkUnused, kernelCode, openView, shownMembers, type View } from './outcome/view.js';
import { EVENT, included, ofChain, readHeader, RecordsFile, type Header } from './target/block.js';

/** What a finality module says: the proof holds, it does not, or this verifier has no rule or no pins for such a proof. header: null when the file does not show it. */
export type Finality = (evidence: Uint8Array, chainId: bigint, block: { number: bigint; hash: Hex; header: Uint8Array | null }, level: 2 | 3) => { holds: true; restsOn: string } | { holds: false; why: string } | { holds: null; why: string };
export interface Options {
  /** Blocks that the caller vouches for. */
  trustedBlocks?: readonly { chainId: string; hash: Hex }[] | undefined;
  require?: readonly ('proven' | 'authority' | 'finality:2' | 'finality:3')[] | undefined;
  finality?: Finality | null;
  /** Storage slots, each with the value that the caller expects after the deciding block. The answer is in `expectedState` and changes no verdict. */
  expectedState?: readonly ExpectedSlot[] | undefined;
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
  release: { id: string; sha256: Hex } | null;
  /** null: nobody can say, as long as one block of the answer may be made up */
  intentProven: boolean | null;
  actionKey: { chainId: string; kernel: Hex; kind: number; legIndex: number; txHash: Hex } | null;
  outcome: { authorization: string; block: { hash: Hex; number: string; timestamp: string }; leaf: Hex; reason: Reason | null; status: 'executed' | 'not_executed'; /** the transaction in which it ran */ transaction: Hex | null } | null;
  effects: { declaration: null; verdict: string; which: never[]; why: null } | null;
  block: { basis: Basis; level: number };
  blocks: { role: string; number: string; hash: Hex; basis: Basis; level: number }[];
  /** the finality proofs that hold, and what each rests on */
  finality: { block: Hex; level: 2 | 3; restsOn: string }[];
  /** who approved: the pages of each authority and the keys on them. Counts only with `verified` */
  approvers: Approvers | 'not_shown';
  /** one for each slot that the caller asked for, in his order. Says a value with `verified` only */
  expectedState: SlotAnswer[];
  checks: Check[];
  trust: string[];
  notShown: string[];
}

interface Files { authority: AdditionOf<'authority'>[]; control: AdditionOf<'control'>[]; finality: AdditionOf<'finality'>[]; hop: AdditionOf<'hop'>[]; records: AdditionOf<'records'>[]; slots: AdditionOf<'slots'>[]; state: AdditionOf<'state'>[] }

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
  const files: Files = { authority: [], control: [], finality: [], hop: [], records: [], slots: [], state: [] };
  let last: string | null = null;
  for (const a of adds) {
    const kind = (a as { kind?: unknown } | null)?.kind;
    need(typeof kind === 'string', 'format', 'addition');
    need((ADDITION_KINDS as readonly string[]).includes(kind), 'addition_unknown', `this version knows no addition of the kind ${quoted(kind, 40)}`);
    ADDITION(a, 'addition');
    const x = a as Addition;
    if (x.kind === 'authority') sizedAuthority(x);
    else sized(a);
    if (x.kind === 'slots') shapeOfSlots(x);
    need(!('core' in x) || x.core === name, 'addition_core');
    need(x.kind !== 'state' || core.outcome.status === 'not_executed', 'addition_core', 'a state for a leg that ran');
    need(x.kind !== 'authority' || core.authorization.status === 'proven_on_chain', 'addition_core', 'approvers of a leg that is not proven');
    need(x.kind !== 'slots' || core.outcome.status === 'executed', 'addition_core', 'slots of a leg that did not run');
    const place = orderKey(x);
    need(last === null || place > last || (x.kind === 'authority' && place === last), 'format', 'the additions are not in order, or one is there twice');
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
      : a.kind === 'hop' ? [n(a.from), n(a.to)] : a.kind === 'authority' || a.kind === 'slots' ? [] : [a.block];
  return [a.kind, ...place].join(' ');
}

/** 7.3. -> the adapter that the kernel names, and the hash of the transaction */
function checkRun(core: Core, controls: Files['control'], f: LegFacts, D: Header, S: Session): { adapter: Hex; transaction: Hex } {
  const { event, block, reason, epochs, afterRun } = core.outcome;
  need(reason === null && epochs.length === 0 && afterRun === null, 'outcome_form', 'executed');
  checkControls(controls, [], f, true, S);
  need(event!.header === block, 'event_block');
  const { log, transaction } = included(event!, 'the run');
  need(log.address === f.leg.kernel, 'executed_log', 'address');
  need(log.topics.length === 3 && log.topics[0] === (f.leg.kind === 1 ? EVENT.executed : EVENT.control), 'executed_log', 'event');
  need(log.topics[1] === f.intent.hash, 'executed_log', 'transaction hash');
  need(hex(log.data.subarray(0, 32)) === f.leaf, 'executed_log', 'leaf');
  ofChain(transaction, f.chain, 'the run');
  need(f.leg.notBefore <= D.timestamp && D.timestamp <= f.leg.notAfter, 'window_rule');
  const adapter = tail20(log.topics[2]!);
  S.ok('kernel_call', isKernelCall(transaction, f.leg.kernel, f.leg.kind) ? 'direct' : 'wrapped');
  S.trust.add('checked_by_contract');
  return { adapter, transaction: transaction.hash };
}

/** 7.4. -> the states that show it, and the verifiers of the kernel during the leg's epoch, or else at D */
function checkNotRun(core: Core, files: Files, f: LegFacts, D: Header, parent: Header, ours: readonly Member[], S: Session): { views: View[]; chosen: readonly Member[] } {
  const { outcome: out, kernel: k } = core;
  const { reason } = out;
  need(reason !== null, 'outcome_form', 'not executed');
  need(out.afterRun === null || f.leg.afterTx !== ZERO, 'outcome_form', 'afterRun without afterTx');
  if (files.state.length === 0) S.unverifiable('state', 'state', 'the file holds no state proof, so nothing shows that the leg did not run');
  const views = files.state.map((x) => openView(x, D, S));
  const dead: Dead = { chain: f.chain, leg: f.leg, time: BigInt(core.leg.time), D, parentTime: parent.timestamp, reason, afterRan: out.afterRun !== null };
  checkTimes(dead);
  const created = checkCreated(out.created!, f, D, S);
  const { life, steps } = replay(out.epochs, born(launchSet(k.launchVerifiers, k.launchCodeHashes, f.leg.kernel), created), null, D, S, f.leg.kernel);
  const code = kernelCode(f, [accountId(k.principalUrl), accountId(k.controlUrl)]);
  const at = views.map((v) => {
    const x = checkHistory(v, life, code, f, D, S);
    if (!allOurs(shownMembers(x.kernel), ours)) S.trust.add('kernel_other_verifiers');
    return { v, ...x };
  });
  const leaves = checkControls(files.control, [...steps, ...at.flatMap((x) => x.steps)], f, views.length > 0, S);
  for (const x of at) checkUnused(x.v, x.kernel, f, leaves, S);
  checkAfter(out, views, f, D, S);
  need(D.timestamp >= dead.time, 'before_leg', 'the deciding block is older than the leg');
  checkReason(dead, life);
  for (const v of views) checkEnds(v.ends, dead, life, S);
  return { views, chosen: life.sets.at(life.epochs.indexOf(f.leg.epoch))! };
}

/** 2.1: the work that a proven leg asks for, counted before any of its steps, headers and records is looked at. */
function checkWork(core: Core, files: Files): void {
  const { updates, backfills } = core.authorization.steps!;
  const steps = [updates, ...backfills].reduce((n, p) => n + p.rest.length + SEGMENT_STEPS * p.segments.length, 0) + files.hop.reduce((n, x) => n + x.steps.length, 0);
  need(steps <= 4096, 'too_large', `${steps} steps`);
  need(files.records.length <= 64, 'too_large', `${files.records.length} records files`);
}

/** Which blocks have a finality proof that holds, or one that cannot be judged. */
interface Finals { finality: Verdict['finality']; final: ReadonlyMap<Hex, number>; unjudged: ReadonlyMap<Hex, string> }
/** 9.1: the finality proofs. */
function checkFinality(additions: readonly AdditionOf<'finality'>[], chain: string, o: Options, S: Session): Finals {
  const finality: Verdict['finality'] = [];
  const final = new Map<Hex, number>();
  const unjudged = new Map<Hex, string>();
  for (const a of additions) {
    const h = S.blocks.find((x) => x.block.hash === a.block)?.block;
    need(h !== undefined, 'finality_invalid', 'for a block that the answer does not rest on');
    need(a.level === 2 || a.level === 3, 'finality_invalid', 'level');
    const said = o.finality?.(unhex(a.evidence), BigInt(chain), { number: h.number, hash: h.hash, header: h.raw === undefined ? null : unhex(h.raw) }, a.level) ?? { holds: null, why: 'no finality module' };
    if (said.holds === true) {
      finality.push({ block: h.hash, level: a.level, restsOn: said.restsOn });
      final.set(h.hash, Math.max(a.level, final.get(h.hash) ?? a.level));
    } else if (said.holds === null) unjudged.set(h.hash, said.why); // that says nothing about the file
    else throw new Refusal('finality_invalid', said.why);
  }
  return { finality, final, unjudged };
}

/** 1.1: what speaks for each block that the answer rests on. */
function checkBlocks({ final, unjudged }: Finals, chain: string, o: Options, S: Session): Verdict['blocks'] {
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
    if (unjudged.has(b.hash)) S.unverifiable('finality', 'finality_not_judged', `this verifier cannot judge the finality proof of block ${b.number} (${b.role}): ${unjudged.get(b.hash)}`, true);
    else S.unverifiable('block_authentication', 'block_authentication', `nothing shows that block ${b.number} is on the chain (${b.role})`, true);
  }
  return blocks;
}

/** Names of missing parts that only make the answer weaker: what the file shows is told all the same. */
const ONLY_WEAKER = ['block_authentication', 'finality_not_judged', 'finality_level', 'authority', 'not_proven'];

/** list: what checkReleaseList let through. */
export function verifyZkev(raw: Uint8Array, list: ReleaseList, o: Options = {}): Verdict {
  const S = new Session();
  const prove = o.prove ?? verifyBothStacks;
  const asked = expectedSlots(o.expectedState ?? []);
  let shown: ShownSlots = new Map();
  let evidence: Uint8Array | null = null;
  /** what the file shows, once nothing in it is wrong */
  let facts: Pick<Verdict, 'actionKey' | 'approvers' | 'blocks' | 'effects' | 'finality'> & { outcome: NonNullable<Verdict['outcome']> } | null = null;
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
    const parent = ran ? null : readHeader(out.parent!, 'outcome.parent');
    need(parent === null || parent.hash === D.parent, 'parent_link');
    const force = inForce(list.releases, D.timestamp);
    need(force.id === f.release.id, 'release_not_in_force', `in force: ${force.id}`);
    S.ok('block', `number ${D.number}`);

    const ours = f.rows.map((r): Member => [r.adapter, r.adapterCodeHash]);
    const run = parent === null ? checkRun(core, files.control, f, D, S) : null;
    const { views, chosen } = parent === null ? { views: [], chosen: ours } : checkNotRun(core, files, f, D, parent, ours, S);
    S.ok('outcome', run === null ? `not executed: ${out.reason}` : 'executed');

    if (auth.status === 'proven_on_chain') S.trust.add('proof_systems');
    const row = claimedRow(core, f);
    const known = f.rows.some((r) => r.adapter === run?.adapter);
    need(run === null || auth.status === (known ? 'proven_on_chain' : 'verifier_not_in_release'), 'authorization_status', `the leg ran through ${run?.adapter}`);
    need(run === null || row === null || run.adapter === row.adapter, 'canonical_choice', 'the leg ran through another adapter of the release');
    const trusted = f.rows.filter((r) => isIn(chosen, [r.adapter, r.adapterCodeHash]));
    for (const v of views) checkRecords(v, auth.adapter, trusted, f, S);
    let proof: ProofFacts | null = null;
    if (row !== null) {
      need(trusted.includes(row), 'authorization_status', 'the kernel did not trust this adapter');
      checkWork(core, files);
      const records = files.records.map((x) => new RecordsFile(x, S));
      const given = { segments: new Map([...(o.segments ?? []), ...segments]), given: new Set(segments.keys()), records, hops: files.hop };
      proof = checkProof(core, f, row, D, out.event, given, S, prove);
      for (const v of views) checkAnchored(v, proof, ref.time, row, f, S);
    } else {
      const unknown = auth.status === 'verifier_not_in_release';
      need(run !== null || unknown !== allOurs(chosen, ours), 'authorization_status', 'the verifier set says otherwise');
      checkAccumulateReceipt(auth.accumulateReceipt!, f.intent.hash);
      need(files.records.length === 0 && files.hop.length === 0 && segments.size === 0, 'step_not_needed', 'records, hops or segments for a leg without steps');
      for (const x of ['accumulate_not_proven', 'leg_time_unproven', ...(unknown ? ['verifier_not_in_release'] : [])]) S.notShown.add(x);
      S.ok('authorization', unknown ? "not judged: the kernel's verifier is not in this release" : 'not proven on this chain at or before the deciding block');
    }
    for (const v of views) {
      need(!v.whole || v.state.nodes.allUsed, 'node_unused', 'state');
      S.ok('state', `at block ${v.W.number}`);
    }
    // then nothing is told, so the answer below never says "no effect" for such a release
    if (ran && f.release.effectAsserter !== null) S.unverifiable('effects', 'effects_format', 'this version cannot read effect declarations');
    const finals = checkFinality(files.finality, ref.chainId, o, S);
    const approvers = checkAuthority(files.authority, row === null || proof === null || proof.heads === null ? null : {
      row, source: f.intent.principal, txHash: f.intent.hash, transaction: unhex(core.intent.transaction), height: BigInt(proof.pv[3]!), entry: BigInt(proof.pv[10]!), heads: proof.reached,
      ...('batch' in auth ? { bound: proof.pv[4]! } : {}),
    }, S, prove);
    shown = checkSlots(files.slots, D, S);
    const blocks = checkBlocks(finals, ref.chainId, o, S);
    if (blocks.some((b) => b.basis === 'caller')) S.trust.add('block_from_caller');
    const level = Math.min(...blocks.map((b) => b.level));
    for (const r of o.require ?? []) {
      if (r === 'authority') {
        if (approvers === null) S.unverifiable('require', 'authority', 'the file does not show who approved');
      } else if (r === 'proven') {
        if (auth.status !== 'proven_on_chain' || blocks.some((b) => b.basis === 'none') || S.missing.some((x) => !ONLY_WEAKER.includes(x.reason))) S.unverifiable('require', 'not_proven', 'no proof that Accumulate executed this transaction, so nothing shows that it was signed');
      } else if (r !== 'finality:2' && r !== 'finality:3') throw new RangeError(`unknown requirement ${String(r)}`);
      else if (level < Number(r.slice(-1))) S.unverifiable('require', 'finality_level', `level ${level}, asked for ${r.slice(-1)}`);
    }
    const first = S.missing[0];
    if (first !== undefined) [verdict, reason, detail] = ['unverifiable', first.reason, first.detail];
    facts = {
      actionKey: { chainId: ref.chainId, kernel: ref.kernel, kind: ref.kind, legIndex: ref.legIndex, txHash: ref.txHash }, blocks, finality: finals.finality, approvers: approvers ?? 'not_shown',
      effects: { declaration: null, verdict: ran ? 'no_effect_declared' : 'not_executed', which: [], why: null },
      outcome: { authorization: auth.status, block: { hash: D.hash, number: String(D.number), timestamp: String(D.timestamp) }, leaf: f.leaf, reason: out.reason, status: out.status, transaction: run && run.transaction },
    };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    [verdict, reason, detail] = [e.reason === 'too_large' ? 'unverifiable' : 'refused', e.reason, e.detail]; // a file above what this verifier takes says nothing about the leg
    S.checks.push({ id: reason, verdict, reason, detail });
  }
  const told = S.missing.every((x) => ONLY_WEAKER.includes(x.reason)) ? facts : null;
  if (told === null && S.trust.delete('accumulate_votes')) { // names count only with an outcome
    S.notShown.delete('rejections');
    S.notShown.add('authority_unverifiable');
  }
  /** the weakest of what speaks for the blocks */
  const basis: Basis = told === null ? 'none' : (['none', 'caller', 'finality'] as const).find((b) => told.blocks.some((x) => x.basis === b))!;
  const bytes = evidence as Uint8Array | null;
  const expectedState = answerSlots(asked, verdict === 'verified' ? shown : null);
  if (expectedState.some((x) => x.result !== 'not_shown')) S.notShown.add('slot_writer');
  return {
    verdict, reason, detail, evidenceHash: bytes && sha256(bytes), evidenceSize: bytes && String(bytes.length), release: S.release,
    intentProven: basis === 'none' ? null : told!.outcome.authorization === 'proven_on_chain',
    actionKey: told && told.actionKey, outcome: told && told.outcome, effects: told && told.effects,
    block: { basis, level: told === null ? 1 : Math.min(...told.blocks.map((b) => b.level)) }, blocks: facts === null ? [] : facts.blocks, finality: facts === null ? [] : facts.finality,
    approvers: told === null ? 'not_shown' : told.approvers, expectedState, checks: S.checks, trust: [...S.trust].sort(), notShown: [...S.notShown].sort(),
  };
}
