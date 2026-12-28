/**
 * Evidence files of version 5 as the outcome worker writes them (proofs, branch vr/r5-batch), from a simulated chain with the real code of the anchor
 * (light client, branch vr/c05-batch-anchor). Headers and light-client steps are recorded ones. Simulated are the chain's finality (its blocks are given as known), the proofs of the
 * intent and of the batches (made-up program ids and bytes) and the code of the adapters. The files are as they were written; so the maker of evidence and this verifier are held together here.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { word, type Hex } from '../src/zk/bytes.js';
import { canonical } from '../src/zk/json.js';
import { checkReleaseList } from '../src/zk/release.js';
import { verifyZkev } from '../src/zk/run.js';
import { readHeader, State } from '../src/zk/target/block.js';
import { proveV5 } from './helpers/zkev-v5-cases.js';

interface Worker { name: string; list: number; file: any; trusted: Hex[]; zeroSlot: boolean; want: string; trust: string[]; evidenceHash: Hex }
const at = new URL('./fixtures/zk-v5/worker.json', import.meta.url);

// anvil keeps a slot that was set and cleared again, with the value 0. No real chain does, and the verifier refuses it. For the one slot of the kernel where these files have it, and
// only here, it is read as what it means.
const slot = State.prototype.slot;
const readZero = (kernel: Hex): void => {
  State.prototype.slot = function (address, key) {
    try { return slot.call(this, address, key); } catch (e) { if (address === kernel && key === word(5)) return word(0); throw e; }
  };
};
afterEach(() => { State.prototype.slot = slot; });

const judge = (file: any, list: unknown, trusted: readonly Hex[], good = true) =>
  verifyZkev(canonical(file), checkReleaseList(list), { prove: proveV5(good), trustedBlocks: trusted.map((hash) => ({ chainId: file.core.leg.chainId, hash })) });
const said = (v: { verdict: string; reason: string | null }): string => [v.verdict, ...(v.reason === null ? [] : [v.reason])].join(' ');

/** ZKEV_V5_WORKER=<folder of the worker's *.json and *.list> writes the fixture. */
const folder = process.env.ZKEV_V5_WORKER;
if (folder !== undefined && existsSync(folder)) {
  const texts = new Map<string, number>();
  const short = (v: any): any => (typeof v === 'string' ? (v.length <= 64 ? v : `@${texts.get(v) ?? texts.set(v, texts.size).get(v)!}`)
    : Array.isArray(v) ? v.map(short) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)])) : v);
  const lists: string[] = [];
  const files = readdirSync(folder).filter((n) => n.endsWith('.json')).sort().map((n) => {
    const file = JSON.parse(readFileSync(`${folder}/${n}`, 'utf8'));
    // the worker's file has no `readAt`, which every list has to have: when it was read from its Accumulate account
    const list = JSON.stringify({ readAt: '0', ...JSON.parse(readFileSync(`${folder}/${n.replace(/json$/, 'list')}`, 'utf8')) });
    if (!lists.includes(list)) lists.push(list);
    const state = file.additions.filter((a: any) => a.kind === 'state');
    const events = [file.core.authorization.event, file.core.authorization.batch, file.core.outcome.created, ...file.additions.map((a: any) => a.event), ...state.flatMap((a: any) => a.later.proofs.map((p: any) => p.event))];
    const headers = [file.core.outcome.block, ...state.map((a: any) => a.block), ...events.filter(Boolean).map((e: any) => e.header)];
    const trusted = [...new Set(headers.map((h: Hex) => readHeader(h, 'x').hash))].sort();
    const zeroSlot = said(judge(file, JSON.parse(list), trusted)) === 'refused state_form';
    if (zeroSlot) readZero(file.core.leg.kernel);
    const v = judge(file, JSON.parse(list), trusted);
    State.prototype.slot = slot;
    return { name: n.replace(/-[0-9a-f]{8}\.json$/, ''), list: lists.indexOf(list), trusted, zeroSlot, want: said(v), trust: v.trust, evidenceHash: v.evidenceHash, file: short(file) };
  });
  const done = lists.map((l) => short(JSON.parse(l)));
  writeFileSync(at, JSON.stringify({ files, lists: done, texts: [...texts.keys()] }) + '\n');
}

const DATA = JSON.parse(readFileSync(at, 'utf8')) as { files: Worker[]; lists: unknown[]; texts: string[] };
const full = (v: any): any => (typeof v === 'string' ? (v[0] === '@' ? DATA.texts[Number(v.slice(1))] : v)
  : Array.isArray(v) ? v.map(full) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, full(x)])) : v);

describe('evidence that the outcome worker wrote of version 5', () => {
  it('has each kind of leg', () => expect(DATA.files.map((x) => `${x.name}${x.zeroSlot ? ' (zero slot)' : ''}: ${x.want}`)).toEqual([
    'TestBatchControl: verified',
    'TestBatchNotRun-proven_in_time (zero slot): verified',
    'TestBatchNotRun-proven_too_late (zero slot): verified',
    'TestBatchPayment-in_one_block: verified',
    'TestBatchPayment-in_two_batches,_the_first_without_the_rules: verified',
    'TestBatchPayment-one_after_the_other: verified',
    'TestBatchPayment-sent_twice: verified',
    'TestBatchPayment-with_another_section_behind_it: verified',
    'TestFiveControl: verified',
    'TestFiveNotRun-proved_in_time (zero slot): verified',
    'TestFiveNotRun-proved_too_late (zero slot): verified',
    'TestFivePayment-at_once: verified',
    'TestFivePayment-read_whole_later: verified',
    'TestFivePayment-results,_then_the_rules,_then: verified',
    'TestFivePayment-the_results_come_later: verified',
    'TestFivePayment-unread,_with_the_right_rules: verified',
    'TestFiveSameBlock: verified',
  ]));
  for (const x of DATA.files) {
    it(x.name, () => {
      const [file, list] = [full(x.file), full(DATA.lists[x.list])];
      if (x.zeroSlot) {
        expect(said(judge(file, list, x.trusted))).toBe('refused state_form');
        readZero(file.core.leg.kernel);
      }
      const v = judge(file, list, x.trusted);
      expect([said(v), v.trust, v.evidenceHash], v.detail ?? '').toEqual([x.want, x.trust, x.evidenceHash]);
      // the calls carry the public words, the chains and both proofs, so the proof of a leg that has one is judged here
      if (file.core.authorization.event !== null) {
        expect(v.checks.find((c) => c.id === 'authorization')?.detail).toBe(x.name.startsWith('TestBatch') ? 'direct, in a batch' : 'direct');
        expect(said(judge(file, list, x.trusted, false))).toBe('refused proof_invalid');
      }
    }, 120_000);
  }
});
