#!/usr/bin/env node
/**
 * certen-verify FILE: judges one evidence file, and asks nobody. It reads the file, the release list and the pins that are built in, and nothing else.
 * The files of before the kernels are a proof v2 portable document, or a bundle with that document as `proof_v2`.
 */
import { readFileSync } from 'node:fs';
import { isLegEntry, withStanding } from '../entries.js';
import { oneLine } from '../zk/refusal.js';
import { isZkev, slotsMet, verifyZkevFile, type ZkevOptions } from '../zk/index.js';
import { judgeOld, type Told } from './old.js';

const USAGE = `certen-verify FILE [options]

Checks an evidence file here, without any network.

  --trusted-block CHAIN:HASH   a block that you took from a source of your own (zkev/1; may be repeated)
  --require WHAT               proven, authority, finality:2 or finality:3 (zkev/1; may be repeated)
  --expect-slot ACCOUNT:SLOT:VALUE   a storage slot and what it has to hold after the block in which the leg ran, by your
                               own record (zkev/1; may be repeated)
  --segment FILE               a segment file beside the evidence (zkev/1; may be repeated)
  --release-list FILE          another release list than the one in this program (zkev/1)
  --json                       the whole answer as JSON

An outcome can be corrected later, when the chain has replaced a block. That stands on CERTEN's results account on
Accumulate, which this program does not read: it says so. "certen proof verify --results-account" reads it.

Exit: 0 verified, 1 refused, 2 not established, 3 no answer (bad use, no such file, or a fault here),
      4 the outcome is verified, but nobody showed that the intent was signed (zkev/1),
      5 the outcome is verified, but a slot of --expect-slot holds another value, or the file does not show it (zkev/1)`;

const WORD: Record<number, string> = { 0: 'VERIFIED', 1: 'REFUSED', 2: 'NOT ESTABLISHED', 4: 'OUTCOME VERIFIED, INTENT NOT SHOWN', 5: 'OUTCOME VERIFIED, BUT NOT THE STATE THAT YOU EXPECT' };

async function judgeZkev(raw: Uint8Array, o: ZkevOptions): Promise<Told> {
  const r = withStanding(await verifyZkevFile(raw, o));
  const exit = r.verdict === 'refused' ? 1 : r.verdict === 'unverifiable' ? 2 : !slotsMet(r.expectedState) ? 5 : r.intentProven ? 0 : 4;
  return { json: r, lines: r.summary, exit };
}

async function main(args: string[]): Promise<number> {
  const o: Required<Pick<ZkevOptions, 'trustedBlocks' | 'require' | 'segments' | 'expectedState'>> & ZkevOptions = { trustedBlocks: [], require: [], segments: [], expectedState: [] };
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
      if (m === null) throw new RangeError('--trusted-block needs CHAIN:0x..., with 64 small hex digits');
      o.trustedBlocks = [...o.trustedBlocks, { chainId: m[1]!, hash: m[2] as `0x${string}` }];
    } else if (a === '--require') o.require = [...o.require, value(a) as NonNullable<ZkevOptions['require']>[number]];
    else if (a === '--expect-slot') {
      const [account = '', slot = '', expected = '', ...more] = value(a).split(':');
      if (more.length > 0) throw new RangeError('--expect-slot needs ACCOUNT:SLOT:VALUE');
      o.expectedState = [...o.expectedState, { account, slot, value: expected }];
    } else if (a === '--segment') o.segments = [...o.segments, readFileSync(value(a))];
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
  else if (isLegEntry(doc)) throw new RangeError(`this is an entry of the results account (${(doc as { format: string }).format}) and proves nothing by itself: verify the file that its evidence names`);
  else if (args.length > (json ? 2 : 1)) throw new RangeError('these options are for a file of zkev/1, and this is none');
  else told = await judgeOld(doc);
  if (json) console.log(JSON.stringify(told.json, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v), 1).split('\n').map(oneLine).join('\n')); // still the same JSON
  else console.log([WORD[told.exit], ...told.lines.map((l) => '  ' + oneLine(l))].join('\n'));
  return told.exit;
}

main(process.argv.slice(2)).then((code) => (process.exitCode = code), (e: unknown) => {
  console.error(`No answer: ${oneLine(e instanceof Error ? e.message : String(e))}\n\n${USAGE}`);
  process.exitCode = 3;
});
