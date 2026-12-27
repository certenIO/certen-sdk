// What the door of src/zk says, and what the finality modules say to it. The real proofs are those of test/fixtures/finality, each under the pins it came with:
// most are older than the ledger of Sepolia's committees that is built in now. No test library here: tools/zk-groth16/mutate.mjs uses these too.
import { encodeContainer } from '../../src/proof-v2/finality/codec.js';
import { embeddedPins, parsePinsOverride } from '../../src/proof-v2/finality/pins.js';
import type { Registry } from '../../src/proof-v2/finality/registry.js';
import { registerKinds } from '../../src/proof-v2/finality/surface.js';
import { hex, keccak, sha256, unhex, type Hex } from '../../src/zk/bytes.js';
import { CANNOT_JUDGE, finalityOf, RESTS_ON } from '../../src/zk/finality.js';
import { CONSENSUS, consensusOf, isZkev, summaryOf, verifyZkevFile } from '../../src/zk/index.js';
import { canonical } from '../../src/zk/json.js';
import { checkReleaseList } from '../../src/zk/release.js';
import { verifyZkev } from '../../src/zk/run.js';
import type { Prove } from '../../src/zk/statement/steps.js';
import { fileVectors, type FileVector } from './zkev-files.js';

export type ReadBytes = (path: string) => Uint8Array;
export interface DoorCase { name: string; want: unknown; got: () => unknown }

interface Real { kind: string; chain: bigint; level: 2 | 3; number: bigint; hash: Hex; header: Uint8Array; evidence: Uint8Array; pins: Uint8Array | null }
/** One real proof of each kind, made from the chains. pins null: those that are built in take it. */
function realProofs(bytes: ReadBytes): Real[] {
  const F = 'test/fixtures/finality/';
  const json = (p: string): any => JSON.parse(Buffer.from(bytes(F + p)).toString('utf8'));
  const row = (kind: string, leg: any, evidence: string, pins: string | null): Real => ({
    kind, level: kind.includes('posted') ? 2 : 3, chain: BigInt(leg.chain), number: BigInt(leg.number), hash: leg.hash,
    header: unhex(`0x${(leg.header_rlp ?? leg.header_hex ?? leg.header).replace(/^0x/, '')}`), evidence: bytes(F + evidence), pins: pins === null ? null : bytes(F + pins),
  });
  const named = (file: string, name: string): any => json(file).vectors.find((v: any) => v.name === name).leg;
  return [
    row('eth-sepolia/finalized/v1', json('eth_sepolia2/cases/valid_legacy.json').leg, 'eth_sepolia2/raw/legacy/evidence.bin', null),
    row('base-sepolia/l1_posted/v1', json('base_posted1/legs/a.json'), 'base_posted1/evidence/valid_a.bin', 'doc_report1/pins/base_posted_a.json'),
    row('base-sepolia/finalized/v1', json('base_final1/legs/leg_47898494.json'), 'base_final1/evidence/valid_leg_47898494.bin', 'base_final1/pins/main.json'),
    row('arb-sepolia/l1_posted/v1', json('arb_posted1/cases/valid_live.json').leg, 'arb_posted1/raw/evidence.bin', 'arb_posted1/pins/main.json'),
    row('arb-sepolia/finalized/v1', named('arb_final1/vectors.json', 'real_valid'), 'arb_final1/evidence/real_valid.bin', 'doc_report1/pins/arb_final_real.json'),
    row('adiri/finalized/v1', named('adiri3/vectors.json', 'live-500749-epoch600'), 'adiri3/evidence/live-500749-epoch600.bin', null),
  ];
}

export async function doorCases(read: (path: string) => string, bytes: ReadBytes, prove: Prove, kept = new Map<string, any>()): Promise<DoorCase[]> {
  const out: DoorCase[] = [];
  const add = (name: string, want: unknown, got: () => unknown): void => void out.push({ name, want, got });
  const registry = await registerKinds();

  // ---- the modules
  add('what this verifier cannot judge, and says so', ['batch_format_unsupported', 'contract_identity_unproven', 'epoch_record_codec_unsupported', 'finality_chain_unsupported', 'finality_evidence_too_large',
    'finality_evidence_unrecognised', 'finality_fork_unsupported', 'finality_ledger_behind', 'finality_pin_unknown', 'finality_pin_window', 'finality_pins_corrupt', 'finality_verifier_failed', 'game_type_unsupported',
    'header_chain_exceeds_bound', 'l1_batch_header_unknown', 'pin_mismatch'], () => [...CANNOT_JUDGE].sort());
  add('what a proof of each kind rests on, in words', {
  'eth-sepolia/finalized/v1': "the sync committee of Ethereum Sepolia, followed from a committee that is pinned in this verifier",
  'base-sepolia/l1_posted/v1': "Base's one batch sender, who put the data of this block on Ethereum Sepolia, and Sepolia's sync committee, for that being final. Nobody has confirmed the block to Sepolia yet",
  'base-sepolia/finalized/v1': "Base's dispute game on Ethereum Sepolia, which nobody won against in time, whoever can change its contracts, and Sepolia's sync committee",
  'arb-sepolia/l1_posted/v1': "Arbitrum's batch poster, who put the data of this block on Ethereum Sepolia, and Sepolia's sync committee, for that being final. Nobody has confirmed the block to Sepolia yet",
  'arb-sepolia/finalized/v1': "Arbitrum's assertion on Ethereum Sepolia, which its contracts confirmed, whoever can change these contracts, and Sepolia's sync committee",
  'adiri/finalized/v1': "the signatures of Adiri's committee, followed from a first committee that is pinned in this verifier. One operator runs this test network, so it is that operator's word",
  }, () => RESTS_ON);
  const real: Real[] = kept.get('real') ?? kept.set('real', realProofs(bytes)).get('real');
  for (const r of real) {
    const ask = finalityOf(registry, r.pins === null ? embeddedPins() : parsePinsOverride(r.pins));
    const say = (o: Partial<Omit<Real, 'header'>> & { header?: Uint8Array | null } = {}): unknown => {
      const x = { ...r, ...o };
      const said = ask(x.evidence, x.chain, { number: x.number, hash: x.hash, header: x.header ?? null }, x.level);
      return said.holds === true ? said.restsOn : `${said.holds} ${said.why.split('{')[0]}`;
    };
    add(`${r.kind}: a real proof`, RESTS_ON[r.kind], () => say());
    add(`${r.kind}: of another number`, 'false finality_block_mismatch', () => say({ number: r.number + 1n }));
    add(`${r.kind}: of another block`, 'false finality_block_mismatch', () => say({ hash: `0x${'11'.repeat(32)}` }));
    add(`${r.kind}: of another chain`, 'false finality_evidence_malformed', () => say(r.level === 2 ? { chain: r.chain === 84532n ? 421614n : 84532n } : { chain: r.chain === 2017n ? 84532n : 2017n }));
    add(`${r.kind}: the file does not show the header`, 'null the file does not show the header of this block', () => say({ header: null }));
    add(`${r.kind}: an altered byte`, true, () => /^false /.test(String(say({ evidence: Uint8Array.from(r.evidence, (b, i) => (i === r.evidence.length - 40 ? b ^ 1 : b)) }))));
  }
  const none = { number: 1n, hash: `0x${'00'.repeat(32)}` as Hex, header: new Uint8Array() };
  const embedded = finalityOf(registry, embeddedPins());
  const adiri = real[5]!.evidence;
  const short = (r: { holds: boolean | null }): string => `${r.holds} ${((r as { why?: string }).why ?? '').split('{')[0]}`;
  add('level 2 of a chain that has none', ['false level_not_applicable', 'false level_not_applicable'], () => [11155111n, 2017n].map((c) => short(embedded(adiri, c, none, 2))));
  add('a chain without pins', 'null finality_chain_unsupported', () => short(embedded(adiri, 1n, none, 3)));
  add('bytes that are no container', 'null finality_evidence_unrecognised', () => short(embedded(new Uint8Array(40), 2017n, none, 3)));
  add('a container cut short', 'false finality_evidence_malformed', () => short(embedded(adiri.subarray(0, 30), 2017n, none, 3)));
  const container = (kind: string, chain = 84532n, level = 3): Uint8Array => encodeContainer({ header: { kind, chain, level, blockNumber: 1n, blockHash: new Uint8Array(32) }, body: new Uint8Array() });
  add('a later version of a kind', 'null no rule for "base-sepolia/finalized/v2"', () => short(embedded(container('base-sepolia/finalized/v2'), 84532n, none, 3)));
  add('a later version, for another chain or level than the file says', ['false finality_evidence_malformed', 'false finality_evidence_malformed'],
    () => [container('base-sepolia/finalized/v2', 421614n), container('base-sepolia/finalized/v2', 84532n, 2)].map((b) => short(embedded(b, 84532n, none, 3))));
  add("another chain's kind", 'false finality_evidence_malformed', () => short(embedded(container('adiri/finalized/v1'), 84532n, none, 3)));
  // VR-F50: the built-in ledger now reaches this proof's committee, so "later than the ledger" is shown under the pins it extends (9f4fc10f, root pin only)
  const rootOnly = finalityOf(registry, parsePinsOverride(bytes('test/fixtures/finality/pins_published_9f4fc10f/finality-pins.json')));
  add('a committee of Sepolia that is later than the ledger it is judged under', 'null l1_finality_unproven', () => short(rootOnly(real[1]!.evidence, real[1]!.chain, real[1]!, 2)));
  add('the same proof under the built-in ledger, which reaches its committee', RESTS_ON['base-sepolia/l1_posted/v1'], () => {
    const s = embedded(real[1]!.evidence, real[1]!.chain, real[1]!, 2);
    return s.holds === true ? s.restsOn : short(s);
  });
  add('a fault that is none of the modules', 'TypeError', () => {
    try {
      return finalityOf(null as unknown as Registry, embeddedPins())(adiri, 2017n, none, 3);
    } catch (e) {
      return (e as Error).name;
    }
  });

  // ---- what a module is handed for the blocks of a file: the number, the hash, and the header with that hash
  const { vectors, bytesOf, listOf } = fileVectors((p) => kept.get(p) ?? kept.set(p, JSON.parse(read(p))).get(p), kept);
  const held = (base: string): FileVector => vectors.find((v) => v.base === base && v.expect.verdict === 'verified')!;
  const parsed = (v: FileVector): any => JSON.parse(Buffer.from(bytesOf(v)).toString('latin1'));
  /** The file with more additions. The kinds stand in the order control, finality, hop, records, state. */
  const withFinality = (v: FileVector, proofs: { block: string; evidence: string; level: number }[], drop: (a: any) => boolean = () => false): Uint8Array => {
    const file = parsed(v);
    const core = file.core ?? file;
    const old: any[] = (file.additions ?? []).filter((a: any) => !drop(a));
    const ours = proofs.map((p) => ({ ...p, core: sha256(canonical(core)), format: 'zkev-add/1', kind: 'finality' })).sort((a, b) => (a.block < b.block ? -1 : 1));
    return canonical({ additions: [...old.filter((a) => a.kind === 'control'), ...ours, ...old.filter((a) => a.kind !== 'control')], core, format: 'zkev-file/1', segments: file.segments ?? [] });
  };
  for (const base of ['executed-7c69d584', 'not-executed-window-removed-and-added-synthetic', 'not-executed-window-after-tx-ran-later-state-synthetic', 'not-executed-proven-after-the-block-cfdc0555']) {
    const handed = (drop?: (a: any) => boolean): unknown => {
      const v = held(base);
      const list = checkReleaseList(listOf(v));
      const blocks = verifyZkev(bytesOf(v), list, { prove }).blocks;
      const seen: unknown[] = [];
      verifyZkev(withFinality(v, blocks.map((b, i) => ({ block: b.hash, evidence: `0x0${i}`, level: 2 })), drop), list, { prove, finality: (evidence, chain, b, level) => {
        const said = blocks[evidence[0]!]!;
        seen.push(chain === 84532n && level === 2 && String(b.number) === said.number && b.hash === said.hash && (b.header === null ? `no header: ${said.role}` : keccak(b.header) === b.hash));
        return { holds: null, why: 'only asked' };
      } });
      return seen.length === blocks.length ? [...new Set(seen)].sort() : `${seen.length} of ${blocks.length}`;
    };
    add(`${base}: the modules get every block, with its header`, [true], () => handed());
    if (base.includes('removed-and-added')) add(`${base}: the header of a CONTROL stands in its receipt only`, ['no header: a CONTROL', true], () => handed((a) => a.kind === 'control'));
  }

  // ---- the answer
  const [good, dead, foreign] = [held('executed-7c69d584'), held('not-executed-window-cfdc0555'), held('executed-verifier-not-in-release-synthetic')];
  const ask = async (v: FileVector, o: any = {}, raw = bytesOf(v)): Promise<any> => verifyZkevFile(raw, { releaseList: listOf(v), trustedBlocks: v.trustedBlocks as any, ...o });
  const block = verifyZkev(bytesOf(good), checkReleaseList(listOf(good)), { prove }).blocks[0]!.hash;
  const proven = (evidence: Uint8Array, level: 2 | 3): Uint8Array => withFinality(good, [{ block, evidence: hex(evidence), level }]);
  const [ran, notRun, unsigned, own, unsure, refused, ofAnother, ofLater] = await Promise.all([
    ask(good), ask(dead), ask(foreign), ask(good, { releaseList: undefined }), ask(good, { trustedBlocks: [] }), verifyZkevFile(canonical({ format: 'zkev/1' })),
    ask(good, {}, proven(real[1]!.evidence, 2)), ask(good, {}, proven(container('base-sepolia/finalized/v2'), 3)),
  ]);
  const L = '0x…';
  const plain = (r: any): string[] => r.summary.map((s: string) => s.replace(/0x[0-9a-f]{64}/g, L).replace(/0x[0-9a-f]{40}/, 'K').replace(/read at \d+ \([-\d]+ [\d:]+ UTC\)/, 'read at T').replace(/block: \d+/, 'block: N').replace(/block \d+/, 'block N'));
  const base = 'chain 84532 (Base Sepolia, a test network)';
  const asked = (did: string, wei: number): string => `Asked for, and ${did}: send ${wei} of the smallest unit of ETH to K.`;
  const shown = 'Shown: Accumulate executed this transaction, which it does only once the authorities of the account have signed as their rules ask. Who they were is another question: see below.';
  const place = (r: any): string => `Deciding block: N, ${L}.${r.outcome.transaction === null ? '' : ` The transaction there, to look up in a block explorer: ${L}.`}`;
  const proof = `Trusted: That nobody can forge a proof of both SP1 and RISC Zero: their Groth16 circuits, the setups behind them and the curve BN254. That the two programs in the release list do what their specification says. That the two verifying keys built into this verifier are the right ones: SP1 ${L}, RISC Zero ${L}. Both proofs are checked here with the same curve code and the same SHA-256, so a mistake there would count for both.`;
  const accumulate = "Trusted: Accumulate's own validators, for what is on Accumulate.";
  const listed = (whose: string, inIt: string): string => `Trusted: The release list ${whose}, ${L}, read at T: the addresses, programs and checkpoints in it${inIt}. A newer list may refuse what this one accepts.`;
  const given = listed('that you gave', ' are only as good as your source for them');
  const chain = "Trusted: The target chain's consensus. For Base Sepolia that is the word of its one sequencer, until Ethereum Sepolia has the block (levels 2 and 3).";
  const nobody = 'Not shown: who approved. The file carries no signature of a key holder.';
  const noEffect = 'The leg declares no effect, so none was checked: what its calls did inside other contracts is not shown.';
  const yours = 'Trusted: You gave the hash of one or more blocks. This answer is only as good as your source for them.';
  const contract = "Trusted: What the contracts checked when the leg ran is not checked again here: that the leg ran once only, and that the account's verifier accepted it. Which other verifiers the account accepts is not shown.";
  const other = 'Trusted: The account also accepts a verifier that is not in the release list. That party can move it too.';
  const older = (r: any): string[] => (r.notShown.includes('release_list_older_than_block') ? ['Not shown: Whether a newer release list refuses this. The one used here was read at T, before the deciding block.'] : []);
  add('what a reader is told of a leg that ran', [`Leg 0 of Accumulate transaction ${L} ran on account K, ${base}.`, asked('run', 1000), place(ran), shown, noEffect, nobody, ...older(ran), accumulate, yours, contract, proof, given, chain], () => plain(ran));
  add('of one that did not', [`Leg 0 of Accumulate transaction ${L} did not run on account K, ${base}, and can no longer run (window_passed).`, asked('not done', 1), place(notRun), shown, nobody, ...older(notRun), accumulate, yours, other, proof, given, chain], () => plain(notRun));
  add('of one that nobody showed to be signed', [
    `NOT SHOWN: that anyone signed transaction ${L}, or that Accumulate holds it. Leg 0 of the file's transaction with this hash ran on account K, ${base}.`, asked('run', 1).replace('Asked for, and run', "The file's transaction says, and it was run"), place(unsigned), noEffect,
    'Not shown: That Accumulate holds this transaction, or that anyone signed it. What the account did does not depend on it.', nobody, 'Not shown: The time at which Accumulate took the leg. It is only stated.', ...older(unsigned),
    'Not shown: Who let this leg pass, or could have. A verifier of the account is not in the release list.', accumulate, yours, contract, given, chain,
  ], () => plain(unsigned));
  add('of one whose blocks nobody vouches for', ['Not established: block_authentication. nothing shows that block N is on the chain (the deciding block)', true, unsure.blocks.filter((b: any) => b.basis === 'none').map((b: any) => `--trusted-block 84532:${b.hash}   (block ${b.number})`), noEffect, nobody], () => {
    const [a, b, ...rest] = plain(unsure);
    const flags = unsure.summary.filter((s: string) => s.startsWith('--trusted-block '));
    return [a, b!.startsWith('To settle this, look up ') && b!.includes(base), flags, ...rest.slice(flags.length + 1, flags.length + 3)];
  });
  add('of one that is refused', [2, true, 'So a check on the file failed: it was changed, or put together wrongly. It proves nothing. Ask for the original.', null, null], () => [refused.summary.length, refused.summary[0]!.startsWith('Refused: format. '), refused.summary[1], refused.release, refused.instruction]);
  add('a real proof, of another block', ['refused', 'finality_invalid', true], () => [ofAnother.verdict, ofAnother.reason, ofAnother.detail.startsWith('finality_block_mismatch')]);
  add('a proof that this verifier has no rule for, of a block that the caller vouches for', ['verified', 'caller', true], () => [ofLater.verdict, ofLater.block.basis,
    ofLater.summary.includes('Not shown: Whether a finality proof in the file holds: this verifier has no module, no rule or no pins for it. It was not counted.')]);
  add('whose release list it was', ['caller', 'embedded', listed('in this verifier', '')], () => [ran.release.source, own.release.source, plain(own).find((s) => s.includes('release list in this'))]);
  const spec = JSON.parse(read('spec/release-list.json'));
  add('which release it was', [(parsed(good).core ?? parsed(good)).release, sha256(canonical(spec)), spec.readAt], () => [{ id: own.release.id, sha256: own.release.sha256 }, own.releaseList.sha256, own.releaseList.readAt]);
  add('the verifying key of SP1, and who approved', [JSON.parse(read('tools/zkev/keys.json')).sp1.verifierHash, 'not_shown'], () => [ran.verifyingKeys.sp1.replace(/^0x/, ''), ran.approvers]);
  add('who the consensus of a target chain is, where it is not many', {
  2017: ' Adiri is a test network that one operator runs, so it is the word of that operator.',
  84532: ' For Base Sepolia that is the word of its one sequencer, until Ethereum Sepolia has the block (levels 2 and 3).',
  421614: ' For Arbitrum Sepolia that is the word of its one sequencer, until Ethereum Sepolia has the block (levels 2 and 3).',
  }, () => CONSENSUS);
  add('the words for a chain of many, and for one of few', ['', '', CONSENSUS[2017]], () => [undefined, '11155111', '2017'].map(consensusOf));
  add('a finality proof is told of with the number of its block', ['Trusted: for block 8 being final (level 3): them.'], () => {
    const v: any = { verdict: 'refused', reason: 'x', detail: 'y', approvers: 'not_shown', expectedState: [], checks: [], notShown: [], trust: [], blocks: [{ hash: '0x07', number: '7' }, { hash: '0x08', number: '8' }], finality: [{ block: '0x08', level: 3, restsOn: 'them' }] };
    return summaryOf({ ...v, verdict: 'unverifiable' }, true, { readAt: '0', sha256: '0x00' }).slice(-1);
  });
  const beside = await (async () => {
    const v = vectors.find((x) => x.name === 'executed-cfdc0555/segment-of-99-steps')!;
    const whole = parsed(v);
    const bare = canonical({ ...whole, segments: [] });
    const o = { releaseList: listOf(v), trustedBlocks: v.trustedBlocks as any };
    return [(await verifyZkevFile(bare, o)).reason, (await verifyZkevFile(bare, { ...o, segments: whole.segments.map(unhex) })).reason];
  })();
  add('a segment file beside the evidence', ['segment_missing', 'step_cut'], () => beside);
  add('which files are ours', [true, true, true, false, false, false, false, false, false], () => [{ format: 'zkev/1' }, { format: 'zkev-file/1' }, { format: 'zkev/9' }, { format: 'certen-proof/2' }, {}, null, 'zkev', { format: 5 }, ['zkev']].map(isZkev));
  return out;
}
