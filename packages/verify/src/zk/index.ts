/**
 * The door to src/zk: the verdict on one evidence file of zkev/1 (spec/ZKEV1.md). It needs no network, no server and no key of CERTEN. What the caller has to
 * know for himself is in the options: which blocks he trusts, when the file has no finality proof for them.
 */
import type { Approvers, Decided } from './authority/index.js';
import { hex, sha256, unhex, type Hex } from './bytes.js';
import { RISC0_KEY_DIGEST, SP1_VERIFIER_HASH } from './groth16/index.js';
import { builtInFinality } from './finality.js';
import { canonical } from './json.js';
import { claimsWords, readClaims, type ClaimsReading } from '../claims.js';
import { furtherApprovers, furtherLineOpen, furtherLines, type FurtherApprovers } from './further.js';
import { ASKED, chainWords, SAID, instructionLines, instructionOf, type Instruction } from './instruction.js';
import { checkReleaseList } from './release.js';
import { RELEASE_LIST_TEXT } from './release-list.js';
import { oneLine } from './refusal.js';
import { verifyZkev, type Options, type Verdict } from './run.js';
import { slotLines } from './slots.js';
import { decodeTransaction } from './statement/transaction.js';

export type { Approvers, Signer } from './authority/index.js';
export { furtherNotShown, type FurtherApprover, type FurtherApprovers } from './further.js';
export type { AskedCall, Instruction } from './instruction.js';
export { slotLines, slotsMet, slotsNotShown, withoutSlots, type ExpectedSlot, type SlotAnswer } from './slots.js';

export interface ZkevOptions {
  /** Blocks that you vouch for, with hashes from a source of your own. A block that the file proves final needs none. */
  trustedBlocks?: Options['trustedBlocks'];
  /** What has to hold for `verified`, beyond the outcome. Ask for `proven` before you pay, ship or book on the strength of an intent. */
  require?: Options['require'];
  /**
   * Storage slots, each with the value that it has to hold after the block in which the leg ran, by your own record: the file never says what was expected. The
   * answer stands in `expectedState` and does not change the verdict: read it, or use `slotsMet`.
   */
  expectedState?: Options['expectedState'];
  /** Segment files beside the evidence. */
  segments?: readonly Uint8Array[];
  /** Another release list than the one in this verifier. Throws a RangeError if it is none. */
  releaseList?: unknown;
}
export interface ZkevAnswer extends Verdict {
  release: { id: string; sha256: Hex; source: 'embedded' | 'caller' } | null;
  releaseList: { readAt: string; sha256: Hex };
  verifyingKeys: { risc0: Hex; sp1: Hex };
  /**
   * What the leg asks its account to do: the chain by name, and each call with its target, its value and, for the three common token functions, amount and payee.
   * Null when the answer has no outcome, or when the payload is not in the file. `outcome.status` says whether it ran. That a called contract then did what its
   * function is named for is not shown here.
   */
  instruction: Instruction | null;
  /**
   * What the payment claims in its header: a Grant, a subject, a mandate, a policy. `claims` when it is `state: "claims"`; `unreadable` for a text that begins like claims
   * and is none. It is signed with the payment, and nothing here says that it is true. The verdict does not depend on it. Null when the answer names no leg.
   */
  claims: ClaimsReading | null;
  /**
   * Who had to approve this payment besides the authorities of its account, as its header names them (field 7), and for each whether the evidence shows the approval.
   * `unreadable`: it names some, and nobody can say here whom. The verdict does not depend on it. Null when the answer names no leg.
   */
  furtherApprovers: FurtherApprovers | null;
  /** The Accumulate account that signed the payment (the principal of its transaction), as it is written there. Null when the answer names no leg. */
  account: string | null;
  /** Sentences for people. The first says what is proven, and no more. */
  summary: string[];
}

const KEYS = { risc0: hex(RISC0_KEY_DIGEST), sp1: SP1_VERIFIER_HASH as Hex };

/** Who that consensus is today, where it is not many. */
export const CONSENSUS: Readonly<Record<string, string>> = {
  2017: ' Adiri is a test network that one operator runs, so it is the word of that operator.',
  84532: ' For Base Sepolia that is the word of its one sequencer, until Ethereum Sepolia has the block (levels 2 and 3).',
  421614: ' For Arbitrum Sepolia that is the word of its one sequencer, until Ethereum Sepolia has the block (levels 2 and 3).',
};

/** The words for the consensus of this chain, if it is not many. */
export const consensusOf = (chain: string | undefined): string => CONSENSUS[String(chain)] ?? '';

/** Whether a parsed file says that it is one of ours. It may still be refused. */
export const isZkev = (v: unknown): boolean => {
  const format = (v as { format?: unknown } | null | undefined)?.format;
  return typeof format === 'string' && format.startsWith('zkev');
};

/** The first sentence. It claims no more than what is proven. */
function headline({ actionKey: k, outcome: o }: Verdict): string {
  const where = `account ${k!.kernel}, ${chainWords(k!.chainId)}`;
  const end = o!.status === 'executed' ? `ran on ${where}.` : `did not run on ${where}, and can no longer run (${o!.reason}).`;
  if (o!.authorization === 'proven_on_chain') return `Leg ${k!.legIndex} of Accumulate transaction ${k!.txHash} ${end}`;
  return `NOT SHOWN: that anyone signed transaction ${k!.txHash}, or that Accumulate holds it. Leg ${k!.legIndex} of the file's transaction with this hash ${end}`;
}

const short = (key: string): string => `${key.slice(2, 10)}...`;
const signers = (d: Decided): string =>
  `page ${d.page}, version ${d.version}, ${d.signers.length} of the needed ${d.threshold}: ${d.signers.map((s) => ('key' in s ? `${s.type} ${short(s.key)}` : `${s.delegate} (${signers(s)})`)).join(', ')}`;
/** One line for each authority. */
export const approvedBy = (a: Approvers): string[] => a.authorities.map((x) => `${APPROVED}${x.authority}: ${signers(x)}.`);
const APPROVED = 'Approved by ';
/** The lines of an answer that turned out to be no more than partly established: who approved is said of a verified one only, and so is that what was asked for ran. */
export const withoutApproval = (summary: readonly string[]): string[] => summary.filter((x) => !x.startsWith(APPROVED)).map((x) => furtherLineOpen(x).replace(ASKED_AND, 'The file asks for'));
const ASKED_AND = new RegExp(`^(${ASKED}(run|not done)|${SAID}(not )?run)(?=:)`);
/** Seconds since 1970, with the date that a person can read. */
const when = (s: string): string => (/^\d{1,11}$/.test(s) ? `${s} (${new Date(Number(s) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC)` : s);
/** What a refusal means for the reader: its name alone tells a person nothing. */
const failed = (reason: string): string => reason === 'block_authentication' ? 'You gave the hash of this block with another chain number than the file does. Look at the number that you gave first: with a wrong one a right file is refused too. If yours is right, the file is wrong.' : `So a check on the file failed: it was changed, or put together wrongly${/release|deployment/.test(reason) ? ', or it is newer or older than the release list in use' : ''}. It proves nothing. Ask for the original.`;

/** What to do about the blocks that nothing speaks for: all of them at once, each with the option that is missing. */
function ownSource(v: Verdict): string[] {
  const open = v.blocks.filter((b) => b.basis === 'none');
  if (open.length === 0 || v.actionKey === null) return []; // without an outcome something else is missing, and these blocks do not settle it
  const chain = v.actionKey.chainId;
  const more = v.checks.some((c) => c.verdict === 'unverifiable' && c.id !== 'block_authentication' && c.reason !== 'block_authentication');
  return [
    `${more ? 'First' : 'To settle this'}, look up ${open.length === 1 ? 'this block' : `these ${open.length} blocks`} on ${chainWords(chain)} in a block explorer or at a node of your own choice, not of whoever gave you the file. If a hash is another one there, the file is wrong. If ${open.length === 1 ? 'it is' : 'all are'} the same, run this again with:`,
    ...open.map((b) => `--trusted-block ${chain}:${b.hash}   (block ${b.number})`),
    ...(more ? ['More than these blocks is missing or was asked for. The next answer says what is left.'] : []),
  ];
}

/** What the payment claims, never as something that was found true. */
const claimLines = (c: ClaimsReading | null): string[] => (c?.state === 'claims' ? claimsWords(c.claims).map((x) => `The payment says of itself, and nobody checked it here: ${x}`)
  : c?.state === 'unreadable' ? [`The payment carries claims that cannot be read: ${c.why}. Do not take it for one without claims.`] : []);

/** Every line is one line of printable ASCII, whatever the file holds. */
export const summaryOf = (v: Verdict, own: boolean, list: ZkevAnswer['releaseList'], asked: Instruction | null = null, claimed: ClaimsReading | null = null, further: FurtherApprovers | null = null): string[] => linesOf(v, own, list, asked, claimed, further).map(oneLine);
function linesOf(v: Verdict, own: boolean, list: ZkevAnswer['releaseList'], asked: Instruction | null, claimed: ClaimsReading | null, further: FurtherApprovers | null): string[] {
  if (v.verdict === 'refused') return [`Refused: ${v.reason}. ${v.detail === '' ? 'The parts of the file do not fit together.' : v.detail}`, failed(v.reason!), ...slotLines(v.expectedState)];
  const notShown: Record<string, string> = {
    authority_not_given: 'who approved. The file carries no signature of a key holder.',
    authority_unverifiable: `who approved. The file has a part for that, and it is not enough: ${v.checks.find((c) => c.id === 'authority')?.detail ?? 'the headers of the evidence are not all there'}.`,
    rejections: 'Votes against, and signatures that came after the decision. A key is not a person.',
    accumulate_not_proven: 'That Accumulate holds this transaction, or that anyone signed it. What the account did does not depend on it.',
    finality_not_judged: 'Whether a finality proof in the file holds: this verifier has no module, no rule or no pins for it. It was not counted.',
    leg_time_unproven: 'The time at which Accumulate took the leg. It is only stated.',
    release_list_older_than_block: `Whether a newer release list refuses this. The one used here was read at ${when(list.readAt)}, before the deciding block.`,
    slot_writer: 'Which transaction wrote these storage slots. A value is that after the whole deciding block, and another transaction of the block may have written it. It is as final as that block, and may have changed since.',
    verifier_not_in_release: 'Who let this leg pass, or could have. A verifier of the account is not in the release list.',
  };
  const trust: Record<string, string> = {
    accumulate_votes: "That Accumulate's executor took and counted these votes by its own rules. Its state root holds the contents of its chains, not their names. The keys' signatures were checked here. A page on another partition rests also on the validators of that partition and of the directory. Assumed, as no hash shows it: that these accounts have the chains that Accumulate gives them, and that an address lives on one partition only.",
    accumulate_consensus: "Accumulate's own validators, for what is on Accumulate.",
    release_list: `The release list ${own ? 'in this verifier' : 'that you gave'}, ${list.sha256}, read at ${when(list.readAt)}: the addresses, programs and checkpoints ${own ? 'in it' : 'in it are only as good as your source for them'}. A newer list may refuse what this one accepts.`,
    target_chain_consensus: `The target chain's consensus.${consensusOf(v.actionKey?.chainId)}`,
    proof_systems: `That nobody can forge a proof of both SP1 and RISC Zero: their Groth16 circuits, the setups behind them and the curve BN254. That the two programs in the release list do what their specification says. That the two verifying keys built into this verifier are the right ones: SP1 ${KEYS.sp1}, RISC Zero ${KEYS.risc0}. Both proofs are checked here with the same curve code and the same SHA-256, so a mistake there would count for both.`,
    block_from_caller: 'You gave the hash of one or more blocks. This answer is only as good as your source for them.',
    checked_by_contract: "What the contracts checked when the leg ran is not checked again here: that the leg ran once only, and that the account's verifier accepted it. Which other verifiers the account accepts is not shown.",
    kernel_other_verifiers: 'The account also accepts a verifier that is not in the release list. That party can move it too.',
    rules_not_examined: "The rules by which Accumulate ran this transaction are not shown to be ones that the release list names: the proof found others, or none, or left out the block's results, or the ledger held a part that it did not read. What it says of the execution then rests on those rules giving the parts it read the same meaning.",
    proof_checked_by_contract: 'The zero-knowledge proof of the intent is not in a form that can be checked here. The anchor contract checked it.',
  };
  const said = v.verdict === 'verified' ? [
    headline(v), ...instructionLines(asked, v.outcome!.status === 'executed', v.intentProven === true),
    `Deciding block: ${v.outcome!.block.number}, ${v.outcome!.block.hash}.${v.outcome!.transaction === null ? '' : ` The transaction there, to look up in a block explorer: ${v.outcome!.transaction}.`}`,
    ...(v.intentProven === true ? ['Shown: Accumulate executed this transaction, which it does only once the authorities of the account have signed as their rules ask. Who they were is another question: see below.'] : []),
  ] : [`Not established: ${v.reason}. ${v.detail}`, ...ownSource(v), ...(asked === null ? [] : instructionLines(asked, null))];
  if (v.effects?.verdict === 'no_effect_declared') said.push('The leg declares no effect, so none was checked: what its calls did inside other contracts is not shown.');
  return [
    ...said, ...claimLines(claimed),
    ...(v.verdict !== 'verified' || v.approvers === 'not_shown' ? [] : approvedBy(v.approvers)),
    ...furtherLines(further, v.verdict === 'verified' && v.intentProven === true),
    ...slotLines(v.expectedState, v.outcome?.block.number),
    ...v.notShown.map((x) => `Not shown: ${notShown[x]}`),
    ...v.trust.map((x) => `Trusted: ${trust[x]}`),
    ...v.finality.map((x) => `Trusted: for block ${v.blocks.find((b) => b.hash === x.block)!.number} being final (level ${x.level}): ${x.restsOn}.`),
  ];
}

function intentOf(file: unknown): Hex {
  const doc = (file instanceof Uint8Array ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file)) : file) as { core?: unknown };
  return ((doc.core ?? doc) as { intent: { transaction: Hex } }).intent.transaction;
}

/**
 * What the payment in an evidence file says, read from the bytes of its Accumulate transaction: the hash of them, the data account they write to, and the items of the
 * entry (the index, then one payload for each leg). It judges nothing: `verifyZkevFile` says whether the file holds. Throws where there is no such transaction.
 */
export function zkevEntry(file: unknown): { txHash: Hex; account: string; items: Hex[] } {
  const t = decodeTransaction(unhex(intentOf(file)));
  return { txHash: t.hash, account: t.principal, items: t.items.map((i) => hex(i)) };
}

/** Judges one file of zkev/1. Throws only when there is no answer: a release list that is none, an unknown requirement, or a fault in this program. */
export async function verifyZkevFile(raw: Uint8Array, options: ZkevOptions = {}): Promise<ZkevAnswer> {
  const own = options.releaseList === undefined;
  const list = checkReleaseList(own ? JSON.parse(RELEASE_LIST_TEXT) : options.releaseList);
  const { trustedBlocks, require, expectedState, segments = [] } = options;
  const v = verifyZkev(raw, list, { trustedBlocks, require, expectedState, segments: new Map(segments.map((b) => [sha256(b), b])), finality: await builtInFinality() });
  return told(v, raw, own, list);
}

/** What the answer says beside the verdict. */
export function told(v: Verdict, raw: Uint8Array, own: boolean, list: ReturnType<typeof checkReleaseList>): ZkevAnswer {
  const instruction = v.actionKey === null ? null : instructionOf(intentOf(raw), v.actionKey.legIndex);
  const tx = v.actionKey === null ? null : decodeTransaction(unhex(intentOf(raw)));
  const claims = tx && readClaims(tx.metadata);
  // As with the other approvers, only a verified answer says that somebody approved.
  const further = tx && furtherApprovers(tx.approvers, v.verdict === 'verified' && v.approvers !== 'not_shown' ? v.approvers : null);
  const releaseList = { readAt: list.readAt, sha256: sha256(canonical(list)) };
  return {
    ...v, release: v.release && { ...v.release, source: own ? 'embedded' : 'caller' }, releaseList, verifyingKeys: KEYS, instruction, claims, furtherApprovers: further, account: tx && tx.principal,
    summary: summaryOf(v, own, releaseList, instruction, claims, further),
  };
}
