/**
 * The `finality` additions of a file (ZKEV1 9.1), judged by the modules of proof-v2/finality under their pins. Nothing is judged here: this hands the
 * block over, and sorts the named states of the modules into "it does not hold" and "this verifier cannot say".
 */
import { decodeContainer, defaultLimits } from '../proof-v2/finality/codec.js';
import { embeddedPins, type Pins } from '../proof-v2/finality/pins.js';
import type { Registry } from '../proof-v2/finality/registry.js';
import { Code, FinalityStateError } from '../proof-v2/finality/state.js';
import { registerKinds } from '../proof-v2/finality/surface.js';
import { kindFor } from '../proof-v2/finality/table.js';
import { unhex } from './bytes.js';
import type { Finality } from './run.js';

/**
 * States that speak of this verifier and not of the block: a chain, a form, a fork or a contract that it has no pins or no rule for, or more than it
 * takes. A newer verifier may say yes. Every other state is a no. test/zkev-door.test.ts has the whole list of both.
 */
export const CANNOT_JUDGE: ReadonlySet<string> = new Set([
  Code.ChainUnsupported, Code.EvidenceUnrecognised, Code.EvidenceTooLarge, Code.PinsCorrupt, Code.PinUnknown, Code.VerifierFailed,
  'batch_format_unsupported', 'contract_identity_unproven', 'epoch_record_codec_unsupported', 'finality_fork_unsupported', 'finality_ledger_behind',
  'finality_pin_window', 'game_type_unsupported', 'header_chain_exceeds_bound', 'l1_batch_header_unknown', 'pin_mismatch',
]);

/** What a proof of this kind rests on, for people. */
export const RESTS_ON: Readonly<Record<string, string>> = {
  'eth-sepolia/finalized/v1': "the sync committee of Ethereum Sepolia, followed from a committee that is pinned in this verifier",
  'base-sepolia/l1_posted/v1': "Base's one batch sender, who put the data of this block on Ethereum Sepolia, and Sepolia's sync committee, for that being final. Nobody has confirmed the block to Sepolia yet",
  'base-sepolia/finalized/v1': "Base's dispute game on Ethereum Sepolia, which nobody won against in time, whoever can change its contracts, and Sepolia's sync committee",
  'arb-sepolia/l1_posted/v1': "Arbitrum's batch poster, who put the data of this block on Ethereum Sepolia, and Sepolia's sync committee, for that being final. Nobody has confirmed the block to Sepolia yet",
  'arb-sepolia/finalized/v1': "Arbitrum's assertion on Ethereum Sepolia, which its contracts confirmed, whoever can change these contracts, and Sepolia's sync committee",
  'adiri/finalized/v1': "the signatures of Adiri's committee, followed from a first committee that is pinned in this verifier. One operator runs this test network, so it is that operator's word",
};

/** pins: those that the modules judge under. */
export function finalityOf(registry: Registry, pins: Pins): Finality {
  return (evidence, chain, { number, hash, header }, level) => {
    try {
      const kind = kindFor(chain, level);
      const h = decodeContainer(evidence, defaultLimits()).header;
      // a later version of the kind for this chain and level: no rule for it here. The registry says it too, but only of a kind that its caller names
      if (h.chain === chain && h.level === level && registry.kind(h.kind) === undefined) return { holds: null, why: `no rule for ${JSON.stringify(h.kind)}` };
      if (header === null) return { holds: null, why: 'the file does not show the header of this block' };
      const none = new Uint8Array();
      registry.judgeAddendum({ chain, number, hash: unhex(hash), headerRlp: header }, { chain, level, kind, evidence, seq: 1n, proofId: none, prevHash: none, ownHash: none }, pins);
      return { holds: true, restsOn: RESTS_ON[kind]! };
    } catch (e) {
      if (!(e instanceof FinalityStateError)) throw e;
      // what is wrong with the proof about Sepolia stands inside the state of a chain that lives on it
      const code = e.code === 'l1_finality_unproven' ? String(e.fields.inner) : e.code;
      return CANNOT_JUDGE.has(code) ? { holds: null, why: e.toString() } : { holds: false, why: e.toString() };
    }
  };
}

/** The modules with the pins that are built in. */
export const builtInFinality = async (): Promise<Finality> => finalityOf(await registerKinds(), embeddedPins());
