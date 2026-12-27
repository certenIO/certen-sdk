/**
 * A payment that was proven together with others (ZKEV1 6.1b, P_batch). The anchor took a section of the batch, and then recorded the payment out of it: here the
 * record leads to the section, the section to the proof, and the proof to a header T that the steps of the file reach.
 */
import { ascii, concat, hex, sha256, unhex, word, words, MAX64, type Hex } from '../bytes.js';
import type { Inclusion } from '../format.js';
import { abiBytes, abiTuple, directBatch, directLeaf, SECTION_BYTES } from '../kernel/abi.js';
import { need } from '../refusal.js';
import type { RowV5 } from '../release.js';
import type { Session } from '../session.js';
import { EVENT, included, isBefore, ofChain, type firstProof } from '../target/block.js';
import { checkChains, mergeAgrees, recordOf, statementOfEvents, type Record, type Statement } from './statement.js';
import { bothProofs, type Head, type Prove } from './steps.js';

const BATCH_ID = sha256(ascii('ZKLC/P_batch/v1'));
const [LEAF, BRANCH] = [Uint8Array.of(0), Uint8Array.of(1)];
/** The most payments in one section. */
const MOST = 64n;

export interface BatchFacts {
  /** the words of the statement, as one of version 5 */
  pv: Statement;
  /** the time of the header under which the payment was proven */
  seconds: bigint;
  /** the header that the proof starts from, which the light client holds */
  start: { height: bigint; head: Head };
}

/** proof: what the event of the record says. inc: the event that shows the section. */
export function openBatch(inc: Inclusion, event: Inclusion, proof: ReturnType<typeof firstProof>, row: RowV5, txHash: Hex, chain: bigint, S: Session, prove: Prove): BatchFacts {
  const said = proof.batch!;
  const what = 'the batch';
  const f = included(inc, what);
  const { log } = f;
  need(log.address === row.anchor && log.topics.length === 2 && log.topics[0] === EVENT.section, 'batch_section', 'another event');
  const raw = log.data.subarray(64, 64 + SECTION_BYTES);
  need(hex(log.data) === hex(abiTuple([abiBytes(raw)])) && raw.length === SECTION_BYTES, 'batch_section', 'the data of the event');
  need(sha256(raw) === log.topics[1], 'batch_section', 'the event names another section');
  need(log.topics[1] === said.section, 'batch_section', 'the payment was recorded out of another section');
  ofChain(f.transaction, chain, what);
  need(isBefore({ block: f.block, at: inc }, { block: proof.block, at: event }), 'batch_section', 'after the payment was recorded');
  S.restsOn(what, f.block);

  const s = words(raw);
  const n = (i: number): bigint => BigInt(s[i]!);
  need(s[0] === row.chainIdHash, 'chain_id_hash', 'the section');
  need(s[1] === word(row.anchor), 'statement_anchor', 'the section');
  need([2, 5, 8, 10].every((i) => n(i) <= MAX64) && n(6) < 10n ** 9n && n(10) >= 1n && n(10) <= MOST, 'batch_section', 'a number out of its range');
  need(proof.ledger[0] === s[8] && proof.ledger[1] === s[9], 'batch_section', 'the event names another ledger header than the section');

  // the record
  const call = directLeaf(proof.transaction, row.anchor);
  const pv = [...statementOfEvents(row, txHash, proof.account, proof.proven, proof.ledger)];
  pv[4] = said.header;
  if (call === null) S.trust.add('proof_checked_by_contract');
  else {
    need(hex(call.section) === hex(raw), 'batch_leaf', 'the call holds another section');
    const root = call.path.reduce((h, other, i) => sha256((call.right >> i) & 1 ? concat(BRANCH, unhex(h), unhex(other)) : concat(BRANCH, unhex(other), unhex(h))), sha256(concat(LEAF, call.leaf)));
    need(root === s[11], 'batch_leaf', 'the path does not lead to the root of the section');
    const w = words(call.leaf);
    const same = ([[0, txHash], [1, proof.account], [2, proof.proven[0]], [4, proof.proven[1]], [7, proof.proven[2]], [5, said.header], [6, word(said.seconds)]] as const).every(([i, v]) => w[i] === v);
    need(same, 'batch_leaf', 'the events differ from the leaf');
    const [own, record]: [Record, Record] = [{ rules: BigInt(w[8]!), flags: BigInt(w[9]!) }, recordOf(proof.proven)];
    need(mergeAgrees(own, record), 'batch_leaf', 'no anchor makes this record of the leaf');
    const equal = own.rules === record.rules && own.flags === record.flags;
    need(equal || !proof.first, 'batch_leaf', 'the first proof makes the record that it says');
    if (!equal) S.trust.add('proof_checked_by_contract'); // an earlier proof is behind the rest
    [pv[14], pv[11], pv[12]] = [w[3]!, w[8]!, w[9]!];
  }
  S.ok('authorization', call === null ? 'wrapped, in a batch' : 'direct, in a batch');

  // the proof
  const facts = { pv, seconds: said.seconds, start: { height: n(2), head: { hash: s[3]!, next: s[4]!, seconds: n(5), nanos: n(6) } } };
  const x = directBatch(f.transaction, row.anchor);
  if (x === null) {
    S.trust.add('proof_checked_by_contract');
    return facts;
  }
  const p = words(x.publicValues);
  need(p[0] === BATCH_ID, 'statement_id', 'the batch');
  need(p[1] === word(1), 'guest_version', 'the batch');
  need(p[2] === sha256(x.sections), 'batch_section', 'the proof is for other sections');
  need(hex(x.sections.subarray(SECTION_BYTES * x.index, SECTION_BYTES * (x.index + 1))) === hex(raw), 'batch_section', 'the call names another section');
  checkChains(x.chains, s[12]!, chain);
  bothProofs(prove, row.batchProgramA, row.batchProgramB, x.publicValues, hex(x.proofA), hex(x.proofB), what);
  S.ok('groth16', 'both stacks, for the batch');
  return facts;
}
