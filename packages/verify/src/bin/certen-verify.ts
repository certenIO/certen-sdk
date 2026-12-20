#!/usr/bin/env node
/**
 * certen-verify FILE: judges one evidence file, and asks nobody. It reads the file, the release list and the pins that are built in, and nothing else.
 * The files of before the kernels are a proof v2 portable document, or a bundle with that document as `proof_v2`.
 */
import { readFileSync } from 'node:fs';
import { isZkev, verifyZkevFile, type ZkevOptions } from '../zk/index.js';
import { parseSettlementJSON, SettlementJsonError } from '../proof-v2/finality/settlementjson.js';
import { verifyProofDocumentWithKinds } from '../proof-v2/finality/surface.js';
import { PORTABLE_FORMAT } from '../proof-v2/verify.js';

const USAGE = `certen-verify FILE [options]

Checks an evidence file here, without any network.

  --trusted-block CHAIN:HASH   a block that you took from a source of your own (zkev/1; may be repeated)
  --require WHAT               proven, authority, finality:2 or finality:3 (zkev/1; may be repeated)
  --segment FILE               a segment file beside the evidence (zkev/1; may be repeated)
  --release-list FILE          another release list than the one in this program (zkev/1)
  --json                       the whole answer as JSON

Exit: 0 verified, 1 refused, 2 not established, 3 no answer (bad use, no such file, or a fault here),
      4 the outcome is verified, but nobody showed that the intent was signed (zkev/1)`;

type Told = { json: unknown; lines: string[]; exit: number };
const WORD: Record<number, string> = { 0: 'VERIFIED', 1: 'REFUSED', 2: 'NOT ESTABLISHED', 4: 'OUTCOME VERIFIED, INTENT NOT SHOWN' };

async function judgeZkev(raw: Uint8Array, o: ZkevOptions): Promise<Told> {
  const r = await verifyZkevFile(raw, o);
  const exit = r.verdict === 'refused' ? 1 : r.verdict === 'unverifiable' ? 2 : r.intentProven ? 0 : 4;
  return { json: r, lines: r.summary, exit };
}

/** The execution on the target chain that a bundle carries: its finality section is judged against it. Without one that can be read, that section says that nothing was judged. */
function executionOf(bundle: any): { chain: bigint; settlement: ReturnType<typeof parseSettlementJSON>; source: string } | undefined {
  const part = bundle?.proof_components?.['5_execution_proof'];
  if (!/^[0-9]+$/.test(String(part?.chain_id))) return undefined;
  try {
    return { chain: BigInt(part.chain_id), settlement: parseSettlementJSON(JSON.stringify(part)), source: 'the execution in the bundle' };
  } catch (e) {
    if (e instanceof SettlementJsonError) return undefined;
    throw e;
  }
}

/** The layers of a portable document, as `verifyProofDocument` gives them. */
async function judgeOld(file: any): Promise<Told> {
  const bundle = file?.format === PORTABLE_FORMAT ? undefined : (file?.bundle ?? file);
  const doc = bundle?.proof_v2 ?? file;
  if (doc === file && bundle?.proof_components) return { json: { overall: 'no_evidence' }, lines: ['The bundle carries no document that can be checked (proof_v2).'], exit: 2 };
  const settlement = executionOf(bundle);
  const v = await verifyProofDocumentWithKinds(doc, settlement ? { finality: { settlement } } : {});
  const { report: _, finality, ...json } = v;
  const lines = v.layers.map((l) => `${l.id}: ${l.verdict.replaceAll('_', ' ')}. ${l.title}${l.reason ? ` (${l.reason})` : ''}`);
  if (v.failure) lines.unshift(`Refused at ${v.failure.layer}: ${v.failure.message}`);
  if (v.overall === 'verified') lines.push(`Proven here: ${v.covers.join(', ')}. Not covered by this file: ${v.notCovered.join(', ')}.`, "Trusted: Accumulate's own validators, from the first set that is pinned in this verifier.");
  return { json: { ...json, finality: finality?.text }, lines, exit: v.overall === 'verified' ? 0 : v.overall === 'failed' ? 1 : 2 };
}

async function main(args: string[]): Promise<number> {
  const o: Required<Pick<ZkevOptions, 'trustedBlocks' | 'require' | 'segments'>> & ZkevOptions = { trustedBlocks: [], require: [], segments: [] };
  const files: string[] = [];
  let json = false;
  const rest = [...args];
  const value = (name: string): string => {
    const v = rest.shift();
    if (v === undefined) throw new RangeError(`${name} needs a value`);
    return v;
  };
  for (let a = rest.shift(); a !== undefined; a = rest.shift()) {
    if (a === '--help') {
      console.log(USAGE);
      return 0;
    } else if (a === '--json') json = true;
    else if (a === '--trusted-block') {
      const m = /^([1-9]\d*):(0x[0-9a-f]{64})$/.exec(value(a));
      if (m === null) throw new RangeError('--trusted-block needs CHAIN:0x…, with 64 small hex digits');
      o.trustedBlocks = [...o.trustedBlocks, { chainId: m[1]!, hash: m[2] as `0x${string}` }];
    } else if (a === '--require') o.require = [...o.require, value(a) as NonNullable<ZkevOptions['require']>[number]];
    else if (a === '--segment') o.segments = [...o.segments, readFileSync(value(a))];
    else if (a === '--release-list') o.releaseList = JSON.parse(readFileSync(value(a), 'utf8'));
    else if (a.startsWith('-')) throw new RangeError(`unknown option ${a}`);
    else files.push(a);
  }
  if (files.length !== 1) throw new RangeError('give one file');
  const raw = readFileSync(files[0]!);
  let doc: unknown;
  let told: Told;
  try {
    doc = JSON.parse(raw.toString('utf8'));
  } catch {
    doc = undefined;
  }
  if (doc === undefined) told = { json: { verdict: 'refused', reason: 'format' }, lines: ['Refused: the file is not JSON.'], exit: 1 };
  else if (isZkev(doc)) told = await judgeZkev(raw, o);
  else if (args.length > (json ? 2 : 1)) throw new RangeError('these options are for a file of zkev/1, and this is none');
  else told = await judgeOld(doc);
  if (json) console.log(JSON.stringify(told.json, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v), 1));
  else console.log([WORD[told.exit], ...told.lines.map((l) => '  ' + l)].join('\n'));
  return told.exit;
}

main(process.argv.slice(2)).then((code) => (process.exitCode = code), (e: unknown) => {
  console.error(`No answer: ${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
  process.exitCode = 3;
});
