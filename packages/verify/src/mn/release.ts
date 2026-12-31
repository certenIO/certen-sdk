/**
 * The Midnight attestors' release list (DESIGN_SPEC 14), read as midnight-attestor pkg/release (Parse) and pkg/wire (Decode) read it, and
 * trusted as pkg/zkevmn trustedRelease trusts it: its SHA-256 is the one the release notes give, its proof lengths and verifier code
 * hashes are the checkers' own (pkg/wiring CheckRelease), its record id is recordIdOf(network, members, threshold).
 */
import { sha256 } from '@noble/hashes/sha2';
import { JsonError, parseJson } from './canon.js';
import { decode, GoDecodeError, INT, ptr, S, slice, struct, U32, type Schema } from './gojson.js';
import type { PartitionConfig } from './headers.js';
import { FIELD, inSubgroup, isIdentity, onCurve, type Point } from './jubjub.js';
import { checkRecord, emptyRecord, eq, isZeroBytes, recordIdOf, type Record8 } from './leaf.js';
import { refuse } from './refusal.js';
import { decodeGoUtf8 } from '../s3/jsonx.js';
import { bindingAddress, STATEMENT_ID, STATEMENT_ID_BATCH, STATEMENT_ID_V5, validateStatementRelease, type StatementRelease } from './statement.js';
import { readDec, readHex } from './wire.js';

export const RELEASE_FORMAT = 'certen-mn-release/1';
/** The checkers' pins (midnight-attestor pkg/zkcheck ProofLenA/B and constants.go, from testdata/bytecode/provenance.json). */
export const PROOF_LEN_SP1 = 356;
export const PROOF_LEN_RISC0 = 260;
export const CODE_SHA256_SP1 = '0x8305046bd3397804ccef30519270f750ea9a8499ad4f8ec7af74bacdb8e20795';
export const CODE_KECCAK_SP1 = '0x99c9f19b55b8572abeb32b9f59cd835d3a77d142569106504718356984ae7b59';
export const CODE_SHA256_RISC0 = '0xfa676df974c8f914d6126dbbe19350104c4ec10c5b8e381a989a31d99a09fbca';
export const CODE_KECCAK_RISC0 = '0x2d10ac61263606c1905c0f9fdd0825bbd88bc3509082e62b91eb4e74934aae71';

const e = (m: Record<string, Schema>): Schema => struct(m, true);
const KEY = e({ x: S, y: S });
const VERIFIER = e({ version: S, codeSha256: S, codeKeccak: S, deployed: slice(e({ chainId: S, address: S, block: S })) });
const FILE = e({
  format: S,
  network: S,
  binding: e({ id: S, address: S, source: S }),
  statement: e({ statementId: S, guestVersion: INT, length: INT, knownFlags: INT, requiredFlags: INT, executorVersions: slice(U32), programIds: e({ intentA: S, intentB: S }), source: S }),
  // Blocks from KourouPatch2 on. A release without it serves version 4 only, as every release before it did.
  statementV5: ptr(e({ statementId: S, guestVersion: INT, length: INT, knownFlags: INT, requiredFlags: INT, rules: slice(U32), programIds: e({ intentA: S, intentB: S }), source: S })),
  // One proof for many payments. A release without it refuses them.
  batch: ptr(e({
    statementId: S, guestVersion: INT, length: INT, sectionLength: INT, leafLength: INT, knownFlags: INT, requiredFlags: INT, rules: slice(U32),
    programIds: e({ intentA: S, intentB: S }), source: S,
  })),
  midnight: e({ genesisHash: S, source: S, nodes: slice(e({ slot: INT, operator: S, endpoint: S })), independentNodes: S }),
  proofLengths: e({ sp1: INT, risc0: INT, source: S }),
  verifiers: e({ sp1: VERIFIER, risc0: VERIFIER }),
  partitions: slice(e({
    chainIdHash: S, name: S, programIds: e({ stepA: S, stepB: S, aggA: S, aggB: S, source: S }),
    checkpoint: e({ height: S, headerHash: S, nextValidatorsHash: S, timeSeconds: S, timeNanos: U32, source: S }),
    stalenessSeconds: S, maxClockDriftSeconds: S, anchored: slice(e({ chainId: S, lightClient: S, rpc: S })),
  })),
  kernel: e({ release: S, opsSha256: e({ execute: S, control: S, deposit: S, depositShielded: S }), source: S }),
  foreignAttestorRecords: slice(e({ recordId: S, source: S })),
  attestors: e({ recordId: S, threshold: INT, members: slice(e({ slot: INT, power: INT, kernelKey: KEY, outcomeKey: KEY })) }),
  writeBack: e({ principal: S, signer: S }),
  servedKernels: slice(S),
  images: e({ attestor: S, aggregator: S, writer: S }),
});

type Key = { x: string; y: string };
type Verifier = { version: string; codeSha256: string; codeKeccak: string; deployed: { chainId: string; address: string; block: string }[] | null };
interface File {
  format: string; network: string;
  binding: { id: string; address: string; source: string };
  statement: { statementId: string; guestVersion: bigint; length: bigint; knownFlags: bigint; requiredFlags: bigint; executorVersions: bigint[] | null; programIds: { intentA: string; intentB: string }; source: string };
  /** `rules`: executor version + 65536 * patch level, the examined ones. */
  statementV5: { statementId: string; guestVersion: bigint; length: bigint; knownFlags: bigint; requiredFlags: bigint; rules: bigint[] | null; programIds: { intentA: string; intentB: string }; source: string } | null;
  /** `rules` as in statementV5; the lengths are those of the public values, of a section and of a payment in it. */
  batch: {
    statementId: string; guestVersion: bigint; length: bigint; sectionLength: bigint; leafLength: bigint; knownFlags: bigint; requiredFlags: bigint; rules: bigint[] | null;
    programIds: { intentA: string; intentB: string }; source: string;
  } | null;
  midnight: { genesisHash: string; source: string; nodes: { slot: bigint; operator: string; endpoint: string }[] | null; independentNodes: string };
  proofLengths: { sp1: bigint; risc0: bigint; source: string };
  verifiers: { sp1: Verifier; risc0: Verifier };
  partitions: {
    chainIdHash: string; name: string; programIds: { stepA: string; stepB: string; aggA: string; aggB: string; source: string };
    checkpoint: { height: string; headerHash: string; nextValidatorsHash: string; timeSeconds: string; timeNanos: bigint; source: string };
    stalenessSeconds: string; maxClockDriftSeconds: string; anchored: { chainId: string; lightClient: string; rpc: string }[] | null;
  }[] | null;
  kernel: { release: string; opsSha256: { execute: string; control: string; deposit: string; depositShielded: string }; source: string };
  foreignAttestorRecords: { recordId: string; source: string }[] | null;
  attestors: { recordId: string; threshold: bigint; members: { slot: bigint; power: bigint; kernelKey: Key; outcomeKey: Key }[] | null };
  writeBack: { principal: string; signer: string };
  servedKernels: string[] | null;
  images: { attestor: string; aggregator: string; writer: string };
}

export interface MemberKeys { slot: number; power: number; kernel: Point; outcome: Point }

export interface ProgramPair { a: Uint8Array; b: Uint8Array }

export interface MnRelease {
  sha256: Uint8Array;
  statement: StatementRelease;
  /** The program ids of the statement, by its version; those of version 5 and of shared proofs are null where they are not served. */
  intent: { v4: ProgramPair; v5: ProgramPair | null; batch: ProgramPair | null };
  partition: PartitionConfig;
  sharedNode: boolean;
  proofLenSP1: number;
  proofLenRISC0: number;
  codeSha256SP1: string;
  codeKeccakSP1: string;
  codeSha256Risc0: string;
  codeKeccakRisc0: string;
  recordId: Uint8Array;
  foreign: Uint8Array[];
  members: MemberKeys[];
  threshold: number;
}

/** Go's unicode.IsSpace, for strings.TrimSpace. */
const GO_SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/u;

class ReleaseErrors {
  readonly list: string[] = [];
  recordId = false;
  add(err: string | null): void {
    if (err !== null) this.list.push(err);
  }
}

function h32(errs: ReleaseErrors, field: string, s: string): Uint8Array {
  const r = readHex(s, 32);
  if (typeof r === 'string') {
    errs.add(`${field}: ${r}`);
    return new Uint8Array(32);
  }
  return r;
}
function u64(errs: ReleaseErrors, field: string, s: string): bigint {
  const r = readDec(s);
  if (typeof r === 'string') {
    errs.add(`${field}: ${r}`);
    return 0n;
  }
  return r;
}
const needSource = (field: string, s: string): string | null => (GO_SPACE.test(s) ? `release: ${field} has no provenance` : null);

function point(k: Key): Point | string {
  const x = readHex(k.x, 32);
  const y = readHex(k.y, 32);
  if (typeof x === 'string' || typeof y === 'string') return 'member key: bad hex';
  const p = { x: x.reduce((v, b) => (v << 8n) | BigInt(b), 0n), y: y.reduce((v, b) => (v << 8n) | BigInt(b), 0n) };
  if (p.x >= FIELD || p.y >= FIELD) return 'release: member key coordinate is not canonical';
  if (!onCurve(p) || isIdentity(p) || !inSubgroup(p)) return 'release: member key is not a non-identity point of the prime subgroup';
  return p;
}

/** release.RecordIDOf: the id, or an error text. */
function recordIdFor(network: bigint, members: MemberKeys[], threshold: bigint): Uint8Array | string {
  const r: Record8 = emptyRecord();
  for (const m of members) {
    if (m.slot < 0 || m.slot >= 8 || m.power < 1 || m.power > 65535) return `member slot ${m.slot} power ${m.power} out of range`;
    r.keys[m.slot] = m.kernel;
    r.powers[m.slot] = m.power;
  }
  if (threshold < 1n || threshold > 0xffffffffn) return `threshold ${threshold} out of range`;
  r.threshold = Number(threshold);
  const bad = checkRecord(r);
  return bad === null ? recordIdOf(network, r) : `bad_record: ${bad}`;
}

/** release.Parse: the release, or a refusal release:parse or release:record_id (the latter whenever the record id is among the errors). */
export function parseRelease(b: Uint8Array): MnRelease {
  const errs = new ReleaseErrors();
  const r = check(b, errs);
  if (errs.recordId) refuse('release:record_id', errs.list.join('; '));
  if (r === null || errs.list.length > 0) refuse('release:parse', errs.list.join('; '));
  return r!;
}

function readFile(b: Uint8Array): File | string {
  let i = 0;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0d || b[i] === 0x0a)) i++;
  if (i >= b.length || b[i] !== 0x7b) return 'the body is not a JSON object';
  try {
    // as encoding/json reads it: one U+FFFD for each byte of a broken sequence, where TextDecoder gives one for the whole sequence
    const text = decodeGoUtf8(b);
    return decode<File>(FILE, parseJson(text, { noDuplicates: true }));
  } catch (x) {
    if (x instanceof JsonError || x instanceof GoDecodeError) return x.message;
    throw x;
  }
}

function check(b: Uint8Array, errs: ReleaseErrors): MnRelease | null {
  const f = readFile(b);
  if (typeof f === 'string') {
    errs.add(f);
    return null;
  }
  if (f.format !== RELEASE_FORMAT) {
    errs.add('release: unknown format');
    return null;
  }
  const net = readDec(f.network);
  if (typeof net === 'string') {
    errs.add('network: ' + net);
    return null;
  }
  const bid = u64(errs, 'binding.id', f.binding.id);
  const addr = readHex(f.binding.address, 20);
  const want = bindingAddress(net);
  if (typeof addr === 'string') errs.add('binding.address: ' + addr);
  else if (!eq(addr, want)) errs.add('release: binding.address is not the DESIGN 4.5 derivation for this network');
  errs.add(needSource('binding', f.binding.source));
  const s = f.statement;
  if (s.guestVersion !== 4n || s.length !== 608n || s.knownFlags !== 29n || s.requiredFlags !== 29n) errs.add('release: statement must be P_intent v4, 608 bytes, flags 29/29');
  const sidRaw = readHex(s.statementId, 32);
  if (typeof sidRaw === 'string') errs.add('statement.statementId: ' + sidRaw);
  else if (!eq(sidRaw, STATEMENT_ID)) errs.add('release: statement.statementId is not sha256("ZKLC/P_intent/v4")');
  const intentA = h32(errs, 'statement.programIds.intentA', s.programIds.intentA);
  const intentB = h32(errs, 'statement.programIds.intentB', s.programIds.intentB);
  if (eq(intentA, intentB)) errs.add('release: statement.programIds must differ: each stack has its own program');
  errs.add(needSource('statement', s.source));
  const s5 = f.statementV5;
  let v5: ProgramPair | null = null;
  if (s5 !== null) {
    if (s5.guestVersion !== 5n || s5.length !== 544n || s5.knownFlags !== 45n || s5.requiredFlags !== 13n) errs.add('release: statementV5 must be P_intent v5, 544 bytes, flags 45/13');
    const id = readHex(s5.statementId, 32);
    if (typeof id === 'string') errs.add('statementV5.statementId: ' + id);
    else if (!eq(id, STATEMENT_ID_V5)) errs.add('release: statementV5.statementId is not sha256("ZKLC/P_intent/v5")');
    v5 = { a: h32(errs, 'statementV5.programIds.intentA', s5.programIds.intentA), b: h32(errs, 'statementV5.programIds.intentB', s5.programIds.intentB) };
    if (isZeroBytes(v5.a) || isZeroBytes(v5.b) || eq(v5.a, v5.b) || [v5.a, v5.b].some((x) => eq(x, intentA) || eq(x, intentB))) errs.add('release: statementV5.programIds must be set and differ, and none of them is one of version 4');
    if ((s5.rules ?? []).length === 0) errs.add('release: statementV5 names no rules');
    errs.add(needSource('statementV5', s5.source));
  }
  const sb = f.batch;
  let batch: ProgramPair | null = null;
  if (sb !== null) {
    if (sb.guestVersion !== 1n || sb.length !== 96n || sb.sectionLength !== 416n || sb.leafLength !== 320n || sb.knownFlags !== 109n || sb.requiredFlags !== 13n) {
      errs.add('release: batch must be P_batch v1, 96 bytes, sections of 416 and leaves of 320 bytes, flags 109/13');
    }
    const id = readHex(sb.statementId, 32);
    if (typeof id === 'string') errs.add('batch.statementId: ' + id);
    else if (!eq(id, STATEMENT_ID_BATCH)) errs.add('release: batch.statementId is not sha256("ZKLC/P_batch/v1")');
    batch = { a: h32(errs, 'batch.programIds.intentA', sb.programIds.intentA), b: h32(errs, 'batch.programIds.intentB', sb.programIds.intentB) };
    const others = [intentA, intentB, ...(v5 === null ? [] : [v5.a, v5.b])];
    if (isZeroBytes(batch.a) || isZeroBytes(batch.b) || eq(batch.a, batch.b) || others.some((x) => eq(x, batch!.a) || eq(x, batch!.b))) {
      errs.add('release: batch.programIds must be set and differ, and none of them is one of another statement');
    }
    if ((sb.rules ?? []).length === 0) errs.add('release: batch names no rules');
    errs.add(needSource('batch', sb.source));
  }
  const m = f.midnight;
  h32(errs, 'midnight.genesisHash', m.genesisHash);
  errs.add(needSource('midnight', m.source));
  const nodes = m.nodes ?? [];
  if (nodes.length === 0) errs.add('release: no Midnight node');
  let sharedNode = false;
  if (m.independentNodes === 'false') sharedNode = true;
  else if (m.independentNodes === 'true') {
    const ops = new Set<string>();
    for (const n of nodes) {
      if (ops.has(n.operator)) errs.add('release: independentNodes "true" needs a distinct operator per node');
      ops.add(n.operator);
    }
  } else errs.add('release: independentNodes must be "true" or "false"');
  const pl = f.proofLengths;
  if (pl.sp1 <= 0n || pl.risc0 <= 0n || pl.sp1 > 65535n || pl.risc0 > 65535n) errs.add('release: proofLengths must be Uint<16> > 0');
  errs.add(needSource('proofLengths', pl.source));
  for (const [name, v] of [['sp1', f.verifiers.sp1], ['risc0', f.verifiers.risc0]] as const) {
    if (typeof readHex(v.codeSha256, 32) === 'string' || typeof readHex(v.codeKeccak, 32) === 'string') errs.add(`verifiers.${name}: code hash`);
    if (v.version === '') errs.add(`release: verifiers.${name}.version empty`);
    const dep = v.deployed ?? [];
    if (dep.length === 0) errs.add(`release: verifiers.${name} has no deployed entry`);
    for (const d of dep) {
      if (typeof readDec(d.chainId) === 'string' || typeof readHex(d.address, 20) === 'string' || typeof readDec(d.block) === 'string') errs.add('deployed');
    }
  }
  const parts = f.partitions ?? [];
  if (parts.length !== 1) {
    errs.add('release: exactly one partition (R2-2)');
    return null;
  }
  const p = parts[0]!;
  const chainRaw = readHex(p.chainIdHash, 32);
  const chain = typeof chainRaw === 'string' ? new Uint8Array(32) : chainRaw;
  if (typeof chainRaw === 'string') errs.add('partition.chainIdHash: ' + chainRaw);
  else if (p.name !== '' && !eq(sha256(new TextEncoder().encode(p.name)), chain)) errs.add('release: partition chainIdHash is not sha256(name)');
  const cfg: PartitionConfig = {
    chainIdHash: chain,
    stepA: h32(errs, 'programIds.stepA', p.programIds.stepA),
    stepB: h32(errs, 'programIds.stepB', p.programIds.stepB),
    aggA: h32(errs, 'programIds.aggA', p.programIds.aggA),
    aggB: h32(errs, 'programIds.aggB', p.programIds.aggB),
    stalenessSeconds: 0n,
    maxClockDrift: 0n,
    checkpoint: { height: 0n, headerHash: new Uint8Array(32), nextValsHash: new Uint8Array(32), timeSeconds: 0n, timeNanos: 0n },
  };
  errs.add(needSource('partition.programIds', p.programIds.source));
  cfg.stalenessSeconds = u64(errs, 'stalenessSeconds', p.stalenessSeconds);
  cfg.maxClockDrift = u64(errs, 'maxClockDriftSeconds', p.maxClockDriftSeconds);
  const cp = p.checkpoint;
  cfg.checkpoint = {
    height: u64(errs, 'checkpoint.height', cp.height),
    headerHash: h32(errs, 'checkpoint.headerHash', cp.headerHash),
    nextValsHash: h32(errs, 'checkpoint.nextValidatorsHash', cp.nextValidatorsHash),
    timeSeconds: u64(errs, 'checkpoint.timeSeconds', cp.timeSeconds),
    timeNanos: cp.timeNanos,
  };
  if (cp.timeNanos >= 1_000_000_000n) errs.add('release: checkpoint.timeNanos must be < 1e9');
  errs.add(needSource('checkpoint', cp.source));
  for (const a of p.anchored ?? []) {
    if (typeof readDec(a.chainId) === 'string' || typeof readHex(a.lightClient, 20) === 'string') errs.add('anchored');
  }
  const statement: StatementRelease = { network: net, bindingId: bid, bindingAddress: want, chainIdHash: chain, executorVersions: s.executorVersions ?? [], rules: s5?.rules ?? [], batchRules: sb?.rules ?? [] };
  errs.add(validateStatementRelease(statement));
  const ops = f.kernel.opsSha256;
  for (const h of [ops.execute, ops.control, ops.deposit, ops.depositShielded]) h32(errs, 'kernel.opsSha256', h);
  errs.add(needSource('kernel', f.kernel.source));
  const recordId = h32(errs, 'attestors.recordId', f.attestors.recordId);
  const foreign: Uint8Array[] = [];
  for (const fr of f.foreignAttestorRecords ?? []) {
    const id = h32(errs, 'foreignAttestorRecords.recordId', fr.recordId);
    errs.add(needSource('foreignAttestorRecords', fr.source));
    if (eq(id, recordId)) errs.add('release: own record listed as foreign');
    foreign.push(id);
  }
  const a = f.attestors;
  let total = 0n;
  const slots = new Set<bigint>();
  const keysSeen = new Set<string>();
  const seen = (q: Point): boolean => {
    const k = `${q.x},${q.y}`;
    const dup = keysSeen.has(k);
    keysSeen.add(k);
    return dup;
  };
  let membersOK = true;
  const members: MemberKeys[] = [];
  for (const mb of a.members ?? []) {
    if (mb.slot < 0n || mb.slot > 3n || slots.has(mb.slot) || mb.power < 1n || mb.power > 65535n) {
      errs.add('release: member slot 0..3 unique, power 1..65535');
      membersOK = false;
    }
    slots.add(mb.slot);
    total += mb.power;
    const kp = point(mb.kernelKey);
    const op = point(mb.outcomeKey);
    if (typeof kp === 'string' || typeof op === 'string') {
      errs.add(typeof kp === 'string' ? kp : (op as string));
      membersOK = false;
      continue;
    }
    members.push({ slot: Number(mb.slot), power: Number(mb.power), kernel: kp, outcome: op });
    // both keys are recorded, as Go's `seen(kp) || seen(op)` does only when the first is new
    if (seen(kp) || seen(op)) errs.add(`release: member slot ${mb.slot}: key repeated across members or roles`);
  }
  if (a.threshold < 1n || a.threshold > total) {
    errs.add('release: threshold must be 1..total power');
    membersOK = false;
  }
  if (membersOK) {
    const id = recordIdFor(net, members, a.threshold);
    if (typeof id === 'string') {
      errs.add(`record_id: release: attestors are not a record the kernel accepts: ${id}`);
      errs.recordId = true;
    } else if (!eq(id, recordId)) {
      errs.add('record_id: release: attestors.recordId is not recordIdOf(network, members, threshold)');
      errs.recordId = true;
    }
  }
  if (f.servedKernels === null) errs.add('release: no list of served kernels');
  for (const k of f.servedKernels ?? []) h32(errs, 'servedKernels', k);
  if (f.writeBack.principal === '' || f.writeBack.signer === '') errs.add('release: writeBack principal and signer required');
  return {
    sha256: sha256(b), statement, intent: { v4: { a: intentA, b: intentB }, v5, batch }, partition: cfg, sharedNode,
    proofLenSP1: Number(pl.sp1), proofLenRISC0: Number(pl.risc0),
    codeSha256SP1: f.verifiers.sp1.codeSha256, codeKeccakSP1: f.verifiers.sp1.codeKeccak,
    codeSha256Risc0: f.verifiers.risc0.codeSha256, codeKeccakRisc0: f.verifiers.risc0.codeKeccak,
    recordId, foreign, members, threshold: Number(a.threshold),
  };
}

/** zkevmn trustedRelease: release:parse, release:record_id, release:sha256 or release:proof_lengths, else the release. */
export function trustedRelease(b: Uint8Array, notesSha256: Uint8Array): MnRelease {
  const rel = parseRelease(b);
  if (!eq(rel.sha256, notesSha256)) refuse('release:sha256', 'the release file is not the one the release notes sign off');
  if (rel.proofLenSP1 !== PROOF_LEN_SP1 || rel.proofLenRISC0 !== PROOF_LEN_RISC0 || rel.codeSha256SP1 !== CODE_SHA256_SP1 || rel.codeKeccakSP1 !== CODE_KECCAK_SP1 ||
    rel.codeSha256Risc0 !== CODE_SHA256_RISC0 || rel.codeKeccakRisc0 !== CODE_KECCAK_RISC0) {
    refuse('release:proof_lengths', "the release's proof lengths or verifier code are not the checkers' pins");
  }
  const id = recordIdFor(rel.statement.network, rel.members, BigInt(rel.threshold));
  if (typeof id === 'string' || !eq(id, rel.recordId)) refuse('release:record_id', 'attestors.recordId is not recordIdOf(network, members, threshold)');
  return rel;
}
