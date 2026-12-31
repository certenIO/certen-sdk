/**
 * Kernel intents, version 1: the review every signing tool runs before it shows "sign" (INTENT_WIRE.md section 5; KERNEL_SPEC.md
 * section 6 item 12). Each finding is `refuse` or `warn`; a tool must not sign past a `refuse`.
 *
 * | Rule id | When | Level |
 * |---|---|---|
 * | `control_change` | any CONTROL leg: what changes, and table 3.4 for the resulting set | warn |
 * | `verifier_not_released` | a verifier being added is not on the release list for that chain (address and code hash) | refuse |
 * | `helper_not_released` | a helper being set is not on that list (`helpers`): it can say yes to any signature question in the account's name | refuse |
 * | `verifier_partition` | a light-client verifier being added reads another partition of Accumulate than the account is on (partition.ts), or all that the kernel has (of a change: all that stay) do | refuse |
 * | `verifier_partition_unknown` | the list does not say which partition it reads, or the account's is not known | refuse |
 * | `kernel_two_partitions` | a light-client verifier is added, and the kernel's payment account is on another partition than its control account | refuse |
 * | `payment_partition_unknown` | a light-client verifier is added, and nobody said which partition the payment account is on | warn |
 * | `verifier_there`, `verifier_not_there` | the change adds a verifier that the kernel has, or removes one that it has not (`currentVerifiers`): it can only fail | refuse |
 * | `control_after_payment` | a change of verifiers that runs only after a payment (`afterTx`): no tool of CERTEN makes one, and it may never run | refuse |
 * | `update_level` | at the level of Accumulate on the partition (`updateLevel`) no verifier that stays can prove the change | refuse |
 * | `update_level_unknown` | that level was asked for and could not be read | refuse, or warn when the verifiers are not known |
 * | `update_coming` | the list names adapters for the next rules of Accumulate, and after this change the account has no whole pair of them: from the update on it could not pay, or could never be changed again. Judged at every level, also without `updateLevel` | refuse, or warn when the change only takes away what does not last |
 * | `update_coming_elsewhere` | the list names adapters for the next rules of Accumulate only for other partitions than the account's, so nothing was compared | warn |
 * | `update_coming_unknown` | whether that is so hangs on `currentVerifiers` or `partition`, which are not given | refuse |
 * | `verifiers_unknown` | the change takes a verifier away that the list does not name, and no whole pair of the list stays; or of what stays the list names none that works (an older list does not know the newest pair) | refuse |
 * | `verifiers_unknown` | the account has no room for the pair that the list names for its partition, and one of several that the list does not name goes in a change of its own; or `currentVerifiers` is not given; or `partition` is not, and nothing that stays reads the one of what goes | warn |
 * | `epoch_passed` | the kernel is in another epoch than the one the change was made for (`currentEpochs`): another change ran since | refuse |
 * | `control_pair_incomplete` | adapter A without adapter C or C without A is what the account would have; a half that the change does not touch counts when no whole pair for the account's partition is there, or that partition is not given | refuse / warn when nothing is removed |
 * | `control_pair_order` | a new pair is added and verifiers are removed in one change; or the old pair is removed, and whether the new one is there is not known | refuse / warn |
 * | `verifier_set_full` | more than four verifiers | refuse |
 * | `release_list_missing` | no release list supplied; or a change of verifiers on a chain for which the list names none | refuse for CONTROL, warn for EXECUTE |
 * | `call_defaults` | a call with minGas 0 or checkReturn false that the building tool did not set explicitly | warn |
 * | `control_pending` | another CONTROL intent for the same kernel is pending | warn |
 * | `account_busy` | another write to the same data account is open, or its authorities are being changed: the validators read the
 *   account only after the fact and refuse (D-7, fail closed) a write that shares its block with another or is followed by an
 *   authority change before they read it | warn |
 * | `moment_sensitive` | a call whose effect depends on the moment and carries no bound of its own (selector list below) | warn |
 * | `control_authorities_equal` | the control account's authorities equal the principal's | warn |
 * | `zero_target` | a call to the zero address, which the builder never writes: nobody holds it | refuse |
 * | `kernel_no_code` | a leg's kernel has no code on its chain (the builder refuses such a leg; review shows it) | warn |
 * | `window` | less than 1 h of a leg's window left: warn; after notAfter: refuse | warn / refuse |
 * | `header_forbidden` | header fields D-2 forbids | refuse |
 * | `index_rules` | the index, the item shape or a payload breaks a rule (an item of exactly 64 bytes included) | refuse |
 * | `claims` | the header claims a Grant, a subject, a mandate or a policy: in words / it begins like claims and cannot be read | warn / refuse |
 * | `own_authority` | the data account's own authority list, when supplied, is empty (inherited) or has no enabled entry | refuse |
 *
 * A change of attestors of a Midnight kernel is judged the same way, by the ids of the records. A payment of more than one shielded coin
 * can hold (`shielded_amount`) is refused: Midnight never runs it.
 *
 * The release list is data the owner publishes (kernel-spec `release/LAUNCH_SETS.md`). None is published yet: this SDK ships no
 * addresses and takes the list as an argument.
 */
import {
  KERNEL_KIND_CONTROL, KERNEL_KIND_EXECUTE, KERNEL_MEMO, KERNEL_OP_ADD, KERNEL_OP_REMOVE, KERNEL_OP_SET_HELPER,
  address20, hash32, type Hex, type KernelCall, type KernelOp, kernelHeaderAuthoritiesProblem,
} from './wire.js';
import { KERNEL_MIDNIGHT_MAX_SHIELDED, type KernelMidnightPayload } from './midnight.js';
import { decodeKernelIntent, type KernelIntent, type KernelIntentCall } from './build.js';
import { kernelOwnAuthorityProblem } from './lightclient.js';
import { KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, isPaired, isValidatorVerifier, changeProof, forUpdate, patchName, readsElsewhere, releaseRows, unlistedLeft, unlistedOf, unsignedOf, verifierProblems } from './partition.js';
import { claimsWords, readClaims } from './claims.js';
import { describeKernelOrder, kernelOrderOf, kernelOrderProblem, type KernelLegOrder } from './order.js';
import { chainInfo } from '../chains.js';
import { keccak256 } from '../execution-proof.js';
import { bytesToHex, utf8 } from '../bytes.js';
import { CertenError } from '../errors.js';

export type KernelReviewRule =
  | 'control_change' | 'verifier_not_released' | 'helper_not_released' | 'release_list_missing' | 'call_defaults' | 'control_pending' | 'moment_sensitive'
  | 'control_authorities_equal' | 'kernel_no_code' | 'window' | 'header_forbidden' | 'index_rules' | 'account_busy' | 'own_authority' | 'shielded_amount'
  | 'leg_order' | 'claims' | 'zero_target' | 'verifier_partition' | 'verifier_partition_unknown' | 'kernel_two_partitions' | 'payment_partition_unknown' | 'verifier_there' | 'verifier_not_there' | 'epoch_passed' | 'control_after_payment' | 'update_level' | 'update_level_unknown' | 'update_coming' | 'update_coming_elsewhere' | 'update_coming_unknown' | 'control_pair_incomplete' | 'control_pair_order' | 'verifier_set_full' | 'nobody_signs' | 'verifiers_unknown';

export interface KernelReviewFinding {
  rule: KernelReviewRule;
  level: 'refuse' | 'warn';
  message: string;
  /** The leg the finding is about, when it is about one. */
  leg?: number;
  /** The call within that leg, when it is about one. */
  call?: number;
}

export interface KernelReleaseVerifier {
  /** On a Midnight network the id of the attestor record, 32 bytes; it fixes the record, and `codeHash` is not looked at. */
  address: string;
  codeHash: string;
  /** `V` or `V` and a number is the verifier that the validators sign for, and only without a `partition`; `A` or `A` and a number a light-client verifier (table 3.4). No other name says anything. */
  name: string;
  /** The partition of Accumulate whose blocks it reads, e.g. `BVN1`. A row that names one is compared with the account's; a row that names none is refused, but for that of the validators. */
  partition?: string;
  /** For a pair of adapters (statement version 5): `payments` is adapter A, `control` adapter C, which changes the verifiers when Accumulate's rules are new. */
  role?: 'payments' | 'control';
  /** The anchor that both adapters of the pair read. */
  anchor?: string;
}

/** One release (LAUNCH_SETS.md rule 1): the kernel creation code hash and, per chain, the verifiers offered. */
export interface KernelReleaseList {
  release?: string;
  kernelCreationHash: string;
  /**
   * Keyed by decimal chain id. The pairs of a partition stand oldest first: where an account has two and one has to go before a move, the one named first goes. `nobodySigns`: addresses of verifiers for which nobody signs any more, such as `V1` since the validators were stopped. An account may still have one, and it proves nothing. It
   * stands beside the rows and not in them. `somebodySigns`: addresses of verifiers of the validators (`V1`) for which somebody signs; only such a one can prove anything, a list that names it in neither says that nobody signs, and `nobodySigns` goes before it. Both stand beside the rows: older readers pass over a member of a chain that they do not know, and the Console refuses a row with one.
   */
  chains: Record<string, { verifiers: KernelReleaseVerifier[]; /** The approval helpers offered. */ helpers?: KernelReleaseVerifier[]; nobodySigns?: string[]; somebodySigns?: string[] }>;
}

export interface KernelReviewContext {
  /** Unix seconds; default the local clock. */
  now?: number;
  /** The release list. Absent or null: `release_list_missing`. */
  release?: KernelReleaseList | null;
  /** The kernel's current verifier set (`verifiers()`), keyed `${chainId}:${kernel}` (lowercase): lets `control_change` name the resulting set. */
  currentVerifiers?: Record<string, string[]>;
  /** The kernel's `epoch()` now, with the same keys. A leg made for another one can never run. */
  currentEpochs?: Record<string, string>;
  /** The KourouPatch level that Accumulate runs at on the partition (`readKernelChangeFacts`). Null: it was asked for and could not be read. Absent: nobody asked, and nothing is judged by it. */
  updateLevel?: number | null;
  /** The partition of Accumulate that this data account is on (`readAccountPartition`). A light-client verifier for another one is refused, and one that cannot be compared too. */
  partition?: string;
  /** The partition of the kernel's account for payments. `kernelContext` reads both. */
  paymentPartition?: string;
  /** The partition that Accumulate will move the account to, by your word: a pair for it is then no error, and you are told what it rests on. */
  movingTo?: string;
  /** Which account that is, for a tool that reads the partitions again. */
  paymentAccount?: string;
  /** Whether each kernel holds code, keyed `${chainId}:${kernel}` (lowercase). Unknown kernels are not judged. */
  kernelHasCode?: Record<string, boolean>;
  /** CONTROL intents already pending (signed by some but not executed) for any kernel. */
  pendingControlIntents?: { chainId: bigint | number | string; kernel: string; txHash?: string }[];
  /** The authorities (key book URLs) of the kernel's two data accounts, when the tool knows them. */
  authorities?: { principal: string[]; control: string[] };
  /** Other writes to this intent's data account not yet settled or expired (any kind), as the tool knows them. */
  openWritesOnAccount?: { txHash?: string }[];
  /** Whether a change of this data account's authorities is pending or about to be sent. */
  authorityChangePending?: boolean;
  /**
   * This data account's OWN authority list as read from Accumulate (`readKernelAccountAuthorities`). When given, an empty list (the
   * account inherits) or one with no enabled entry is refused: verifier A never certifies such an account's intents (STATEMENTS 14.2 K-1).
   */
  accountAuthorities?: { url?: string | null; disabled?: boolean | null }[] | null;
}

/** KERNEL_SPEC.md table 3.4, as a signing tool must show it before any control intent. */
export const KERNEL_SET_TABLE: readonly { set: string; controls: string; freezes: string }[] = [
  { set: 'V (launch)', controls: 'The validator set and its governance', freezes: 'The validator set stopping' },
  { set: 'A', controls: 'Nobody, once owners can prove without CERTEN', freezes: 'Any row of 3.2, for good' },
  { set: 'A + V', controls: 'The validator set and its governance', freezes: 'Both stopping' },
  { set: 'A + W', controls: 'Not offered (3.3)', freezes: '' },
  // The pair of statement version 5. C proves a change of control under rules of Accumulate that A does not know, so new rules stop payments and lock nobody out.
  { set: 'A + C', controls: 'Nobody, once owners can prove without CERTEN', freezes: 'Any row of 3.2, for good, but new rules of Accumulate stop payments only until the next pair is added' },
];

const sel = (signature: string): Hex => '0x' + bytesToHex(keccak256(utf8(signature)).subarray(0, 4));

/**
 * The moment-sensitive heuristic: selectors whose effect depends on when they run, and where to find their own bound. `bound` reads the
 * call data and says whether a bound is present; absent means the call never carries one (an ERC-20 approval has no expiry).
 * Deliberately short and documented: it is a warning, not a guarantee, and an unlisted call is not judged safe.
 */
export const KERNEL_MOMENT_SENSITIVE: readonly { signature: string; selector: Hex; why: string; bound?: (args: Uint8Array) => boolean }[] = (() => {
  const w = (args: Uint8Array, i: number): bigint => {
    if (args.length < 32 * (i + 1)) return 0n;
    let v = 0n;
    for (let k = 0; k < 32; k++) v = (v << 8n) | BigInt(args[32 * i + k]!);
    return v;
  };
  const rows: { signature: string; why: string; bound?: (args: Uint8Array) => boolean }[] = [
    { signature: 'approve(address,uint256)', why: 'an ERC-20 approval has no expiry: the spender can use it at any later moment', bound: (a) => w(a, 1) === 0n },
    { signature: 'increaseAllowance(address,uint256)', why: 'an allowance has no expiry' },
    { signature: 'setApprovalForAll(address,bool)', why: 'an operator approval has no expiry', bound: (a) => w(a, 1) === 0n },
    { signature: 'swapExactTokensForTokens(uint256,uint256,address[],address,uint256)', why: 'a swap without a minimum output takes whatever price the moment gives', bound: (a) => w(a, 1) !== 0n },
    { signature: 'swapExactTokensForETH(uint256,uint256,address[],address,uint256)', why: 'a swap without a minimum output takes whatever price the moment gives', bound: (a) => w(a, 1) !== 0n },
    { signature: 'swapExactETHForTokens(uint256,address[],address,uint256)', why: 'a swap without a minimum output takes whatever price the moment gives', bound: (a) => w(a, 0) !== 0n },
    { signature: 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))', why: 'a swap without amountOutMinimum takes whatever price the moment gives', bound: (a) => w(a, 6) !== 0n },
    { signature: 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', why: 'a swap without amountOutMinimum takes whatever price the moment gives', bound: (a) => w(a, 5) !== 0n },
  ];
  return rows.map((r) => ({ ...r, selector: sel(r.signature) }));
})();

const legKey = (chainId: bigint | number | string, kernel: string): string => `${BigInt(chainId)}:${kernel.toLowerCase()}`;
const normUrl = (u: string): string => String(u).trim().toLowerCase().replace(/\/+$/, '');
const ALLOWED_HEADER = new Set(['principal', 'memo', 'metadata', 'initiator', 'authorities']);

function released(release: KernelReleaseList, chainId: bigint, op: KernelOp): KernelReleaseVerifier | undefined {
  const entry = release.chains?.[chainId.toString()];
  return (op.kind === KERNEL_OP_SET_HELPER ? entry?.helpers : entry?.verifiers)?.find((v) => {
    try { return address20(v.address, 'release address') === op.addr && hash32(v.codeHash, 'release codeHash') === op.codeHash; } catch { return false; }
  });
}

function nameOf(release: KernelReleaseList | null | undefined, chainId: bigint, addr: string): string {
  const v = release?.chains?.[chainId.toString()]?.verifiers?.find((x) => String(x.address).toLowerCase() === addr);
  return v ? v.name : addr;
}

function setRow(release: KernelReleaseList | null | undefined, chainId: bigint, set: string[]): string {
  const all = releaseRows(release, chainId), dead = unsignedOf(all, set);
  const rows = set.map((a) => all.find((x) => String(x.address).toLowerCase() === a) ?? { address: a, codeHash: '', name: a });
  const pair = (['payments', 'control'] as const).every((role) => rows.some((r) => r.role === role));
  const isA = (r: KernelReleaseVerifier): boolean => isPaired(r) || /^a\d*$/i.test(r.name);
  const hasV = rows.some(isValidatorVerifier);
  const hasA = rows.some(isA);
  const other = rows.filter((r) => !isValidatorVerifier(r) && !isA(r));
  const row = other.length ? undefined : hasA && hasV ? KERNEL_SET_TABLE[2] : pair ? KERNEL_SET_TABLE[4] : hasA ? KERNEL_SET_TABLE[1] : hasV ? KERNEL_SET_TABLE[0] : undefined;
  return row ? `this is row "${row.set}" of table 3.4: controls the account besides the ADI: ${row.controls}; freezes it: ${row.freezes}${dead.length ? `. Nobody signs for ${dead.map((r) => r.name).join(' and ')} any more, so nothing can be proven through ${dead.length > 1 ? 'them' : 'it'}` : ''}` : 'table 3.4 has no row for this set';
}

const CALL_WORDS: Record<string, { words: number; addresses: number[]; say: (w: (i: number) => string, n: (i: number) => bigint, target: string) => string }> = {
  [sel('transfer(address,uint256)')]: { words: 2, addresses: [0], say: (w, n, t) => `transfers ${n(1)} base units of token ${t} to ${w(0)}` },
  [sel('transferFrom(address,address,uint256)')]: { words: 3, addresses: [0, 1], say: (w, n, t) => `transfers ${n(2)} base units (or, of an NFT, number ${n(2)}) of token ${t} from ${w(0)} to ${w(1)}` },
  [sel('approve(address,uint256)')]: { words: 2, addresses: [0], say: (w, n, t) => `lets ${w(0)} spend ${n(1) === (1n << 256n) - 1n ? 'any amount' : `up to ${n(1)} base units (or, of an NFT, number ${n(1)})`} of token ${t}, at any later time` },
};
const KERNEL_CALL_WORDS: typeof CALL_WORDS = {
  [sel('approveHash(bytes32,address,uint64)')]: { words: 3, addresses: [1], say: (w, n) => `approves the hash 0x${n(0).toString(16).padStart(64, '0')} for ${w(1)} until second ${n(2)}: whoever holds what it stands for can use it in the account's name` },
  [sel('revokeHash(bytes32,address)')]: { words: 2, addresses: [1], say: (w, n) => `takes back the approval of the hash 0x${n(0).toString(16).padStart(64, '0')} for ${w(1)}` },
};

/** What a call does, for someone who did not ask for it: the common token calls in words, any other with all of its bytes. */
export function describeKernelCall(call: Pick<KernelCall, 'target' | 'data'>, kernel: string): string {
  const data = call.data.toLowerCase();
  const known = (call.target.toLowerCase() === kernel.toLowerCase() ? KERNEL_CALL_WORDS : CALL_WORDS)[data.slice(0, 10)];
  const word = (i: number): string => data.slice(10 + 64 * i, 74 + 64 * i);
  // An address has 12 zero bytes before it; anything else is not the call it looks like.
  if (known && data.length === 10 + 64 * known.words && known.addresses.every((i) => /^0{24}/.test(word(i)))) {
    return known.say((i) => `0x${word(i).slice(24)}`, (i) => BigInt(`0x${word(i)}`), call.target);
  }
  return `what this call does is not known here; all of its bytes: ${data}`;
}

/** Each change of a control entry, in words. */
export function describeKernelOps(ops: KernelOp[]): string[] {
  const said = ops.map((o) => o.kind === KERNEL_OP_ADD ? `add verifier ${o.addr} (code ${o.codeHash})` : o.kind === KERNEL_OP_REMOVE ? `remove verifier ${o.addr}`
    : o.kind === KERNEL_OP_SET_HELPER ? (o.addr === '0x' + '00'.repeat(20) ? 'clear the helper' : `set helper ${o.addr} (code ${o.codeHash})`) : `unknown op ${o.kind}`);
  return said.length ? said : ['no operations (the epoch changes)'];
}

/** The same for a change of attestors of a Midnight kernel. `name` says what a record is called, where a release list names it. */
export function describeKernelMidnightOps(p: Extract<KernelMidnightPayload, { kind: 2 }>, name: (id: string) => string = (id) => id): string[] {
  const said = p.ops.map((o) => `${o.op} attestor record ${name(o.id)}`
    + (o.op === 'add' ? ` (${p.added!.powers.filter((x) => x > 0).length} attestors, ${p.added!.threshold} of ${p.added!.powers.reduce((a, b) => a + b, 0)} must sign)` : ''));
  return said.length ? said : ['no operations (the epoch changes)'];
}

/**
 * What a CONTROL intent changes, in the words a person reads before signing: for each kernel whose verifiers it changes, and until when it can run. A verifier on
 * the release list has its name there beside its address.
 */
export function describeKernelControl(intent: KernelIntent, release?: KernelReleaseList | null): string[] {
  const name = (chainId: bigint) => (id: string): string => { const n = nameOf(release, chainId, id.toLowerCase()); return n === id.toLowerCase() ? id : `${id} (${n})`; };
  return intent.legs.filter((l) => l.kind === KERNEL_KIND_CONTROL).flatMap((leg) => {
    const said = leg.midnight?.kind === KERNEL_KIND_CONTROL ? describeKernelMidnightOps(leg.midnight, name(leg.chainId))
      : describeKernelOps(leg.ops ?? []).map((line, i) => { const a = leg.ops?.[i]?.addr; return a ? line.replace(a, name(leg.chainId)(a)) : line; });
    return [
      `on ${chainInfo(Number(leg.chainId))?.slug ?? 'a chain'} (chain ${leg.chainId}), who can move what kernel account ${leg.midnight?.address ?? leg.kernel} holds is changed, not after ${new Date(Number(leg.notAfter) * 1000).toISOString()}:`,
      ...(/^0x0+$/.test(leg.afterTx) ? [] : [`  only after transaction ${leg.afterTx}`]),
      ...said.map((x) => `  ${x}`),
      '  whoever these changes put in charge can move what the account holds',
    ];
  });
}

/**
 * What a CONTROL intent voids, in the words a person reads before signing. That it voids every payment not yet run, and on an EVM chain every approved digest, follows from the
 * kernel itself. Which payments those are is the gateway's word (`signing_data.control_voids`): it is not part of what is signed, and an answer about another account, or in
 * another form, counts as none.
 */
export function describeControlVoids(intent: KernelIntent, said: unknown): ControlVoidsShown {
  const v = voidsSaid(said);
  const leg = intent.legs.find((l) => l.kind === KERNEL_KIND_CONTROL);
  if (!leg) return { lines: [], payments: null };
  const kernel = leg.midnight?.address ?? leg.kernel;
  const bare = (x: unknown): string => String(x).toLowerCase().replace(/^0x/, '');
  const listed = hashesOf(v.payments);
  const payments = listed && String(v.chain_id) === String(leg.chainId) && bare(v.kernel) === bare(kernel) ? listed : null;
  return voidsInWords(kernel, leg.midnight !== undefined, payments);
}

/** What a change of control voids, as a person is shown it. `payments`: the ones that are listed; null when none are listed in a form that can be read, which is not "none". */
export interface ControlVoidsShown { lines: string[]; payments: string[] | null }

const voidsSaid = (said: unknown): { chain_id?: unknown; kernel?: unknown; payments?: unknown } => (said !== null && typeof said === 'object' ? said : {});
function hashesOf(payments: unknown): string[] | null {
  if (!Array.isArray(payments)) return null;
  const all = payments.map((p) => String((p as { tx_hash?: unknown } | null)?.tx_hash).toLowerCase().replace(/^0x/, ''));
  return all.every((h) => /^[0-9a-f]{64}$/.test(h)) ? all : null;
}

/** The same for a transaction that is not at hand, where CERTEN keeps the key and signs it: which account it is about is then the gateway's word too. */
export function describeUnseenVoids(said: unknown): ControlVoidsShown {
  const v = voidsSaid(said);
  const named = /^0x([0-9a-f]{40}|[0-9a-f]{64})$/i.test(String(v.kernel)) && /^\d+$/.test(String(v.chain_id));
  const payments = named ? hashesOf(v.payments) : null;
  return voidsInWords(named ? `kernel account ${String(v.kernel).toLowerCase()} on chain ${String(v.chain_id)}` : 'the kernel account that it changes', named && String(v.kernel).length === 66, payments);
}

function voidsInWords(kernel: string, midnight: boolean, payments: string[] | null): ControlVoidsShown {
  return {
    payments,
    lines: [
      `When it runs, every payment of ${kernel} that was signed before and has not run is void${midnight ? '' : ', and so is every digest the account approved before (EIP-1271, for example an order or a permit)'}.`,
      ...(payments === null ? ['CERTEN did not say which payments of this account have not run.']
        : payments.length === 0 ? ['CERTEN knows of no payment of this account that has not run. One that another organisation prepared is not counted.']
          : [`CERTEN knows of ${payments.length} that ${payments.length === 1 ? 'has' : 'have'} not run, and there can be more:`, ...payments.map((h) => `  ${h}`)]),
      ...(payments?.length === 0 ? [] : ['Let the payments run first, or make them again afterwards.']),
    ],
  };
}

/** What a change of attestors of a Midnight kernel does, and whether each added record is released. */
function reviewMidnightChange(p: Extract<KernelMidnightPayload, { kind: 2 }>, at: { i: number; key: string; chainId: bigint }, context: KernelReviewContext, out: KernelReviewFinding[]): void {
  const name = (id: string): string => nameOf(context.release, at.chainId, id);
  const said = describeKernelMidnightOps(p, name).join('; ');
  const current = context.currentVerifiers?.[at.key]?.map((a) => a.toLowerCase());
  const set = current && [...new Set([...current, ...p.ops.filter((o) => o.op === 'add').map((o) => o.id)])].filter((id) => !p.ops.some((o) => o.op === 'remove' && o.id === id));
  const resulting = set ? ` Resulting set: {${set.map(name).join(', ')}}.` : ' The current set was not supplied, so the resulting set is not named.';
  out.push({ rule: 'control_change', level: 'warn', leg: at.i, message: `change of attestors on kernel ${p.address}, chain ${at.chainId}: ${said}.${resulting} Whoever holds enough of their keys can move what the account holds, and without them it stands still` });
  for (const o of p.ops) {
    if (o.op === 'add' && context.release && !context.release.chains?.[at.chainId.toString()]?.verifiers?.some((v) => String(v.address).toLowerCase() === o.id)) {
      out.push({ rule: 'verifier_not_released', level: 'refuse', leg: at.i, message: `attestor record ${o.id} is not on the release list for chain ${at.chainId}` });
    }
  }
}

/** Review a kernel intent. Re-derives everything from the intent's items first: a tool reviews the bytes it will sign. */
export function reviewKernelIntent(intent: KernelIntent, context: KernelReviewContext = {}): KernelReviewFinding[] {
  const out: KernelReviewFinding[] = [];
  const now = BigInt(context.now ?? Math.floor(Date.now() / 1000));

  // header (D-2)
  const header = (intent?.header ?? {}) as Record<string, unknown>;
  const extra = Object.keys(header).filter((k) => !ALLOWED_HEADER.has(k) && header[k] !== undefined && header[k] !== null);
  if (extra.length) out.push({ rule: 'header_forbidden', level: 'refuse', message: `the header carries ${extra.join(', ')}; a kernel intent carries no Expire, HoldUntil, hash lock or field above 8 (D-2)` });
  const books = header.authorities;
  if (books !== undefined && books !== null && !(Array.isArray(books) && books.length === 0)) {
    const problem = kernelHeaderAuthoritiesProblem(books);
    if (problem) out.push({ rule: 'header_forbidden', level: 'refuse', message: `${problem} (STATEMENTS 20.4)` });
  }
  if (header.memo !== undefined && header.memo !== '' && header.memo !== KERNEL_MEMO) out.push({ rule: 'header_forbidden', level: 'refuse', message: `the memo is ${JSON.stringify(header.memo)}, not ${KERNEL_MEMO}` });

  // the bytes: index rules, item shape, canonical payloads. Nothing below is judged on anything but what this re-derives.
  let it: KernelIntent;
  try {
    it = decodeKernelIntent({ account: intent.account, items: intent.items, header, writeToState: intent.writeToState });
    if (intent.index !== undefined && String(intent.index).toLowerCase() !== it.index) throw new CertenError('the intent\'s index is not its item 0', 0, 'KERNEL_INDEX_INVALID');
    for (const [i, g] of (intent.legs ?? []).entries()) {
      const d = it.legs[i];
      if (!d || String(g.payload).toLowerCase() !== d.payload) throw new CertenError(`leg ${i}'s payload is not item ${i + 1}`, 0, 'KERNEL_INDEX_INVALID');
    }
  } catch (e) {
    out.push({ rule: 'index_rules', level: 'refuse', message: e instanceof Error ? e.message : String(e) });
    return out;
  }
  // leg_order (C06-A8): the order in the header's metadata, in words, for whoever signs; or why no relayer would run it.
  let order: KernelLegOrder | null = null;
  let understood = true;
  try { order = kernelOrderOf(header.metadata as string | undefined); } catch (e) {
    understood = false;
    out.push({ rule: 'leg_order', level: 'refuse', message: e instanceof Error ? e.message : String(e) });
  }
  if (order) {
    const problem = it.legs.length > 1 ? kernelOrderProblem(it.legs) : null;
    if (problem) out.push({ rule: 'leg_order', level: 'refuse', message: `the legs have an order, and ${problem}` });
    else out.push({ rule: 'leg_order', level: 'warn', message: describeKernelOrder(order, it.legs.map((l) => chainInfo(Number(l.chainId))?.slug ?? `chain ${l.chainId}`)) });
  }
  // claims (VF-26): what the header claims, in words, for whoever signs. Nothing here says that they are true.
  const claimed = readClaims(header.metadata);
  if (claimed.state === 'unreadable' && understood) out.push({ rule: 'claims', level: 'refuse', message: claimed.why });
  if (claimed.state === 'claims') out.push({ rule: 'claims', level: 'warn', message: claimsWords(claimed.claims).join(' ') });
  // account_busy: the validators judge D-7 from the account as they read it after the fact; a write sharing its block with
  // another, or followed by an authority change before they read it, is refused and lost (validator kernel/v1-intents).
  const open = context.openWritesOnAccount ?? [];
  if (open.length || context.authorityChangePending) {
    const why = [open.length ? `${open.length} other write(s) to ${it.account} are still open` : '',
      context.authorityChangePending ? `a change of ${it.account}'s authorities is pending` : ''].filter(Boolean).join(' and ');
    out.push({ rule: 'account_busy', level: 'warn', message: `${why}; the validators refuse a kernel intent whose block holds another write to its account, or whose account's authorities change before they read it. Send it alone and change authorities only after it settles` });
  }

  if (context.accountAuthorities !== undefined && context.accountAuthorities !== null) {
    const p = kernelOwnAuthorityProblem(context.accountAuthorities);
    if (p) out.push({ rule: 'own_authority', level: 'refuse', message: `${it.account}: ${p}` });
  }

  // carry the building tool's explicit marks (only these come from the object rather than the bytes)
  for (const [i, leg] of it.legs.entries()) {
    for (const [k, call] of (leg.calls ?? []).entries()) {
      const e = (intent.legs?.[i]?.calls?.[k] as KernelIntentCall | undefined)?.explicit;
      if (e) (call as KernelIntentCall).explicit = e;
    }
  }

  const release = context.release;
  const control = it.legs.some((g) => g.kind === KERNEL_KIND_CONTROL);
  if (!release) {
    out.push(control
      ? { rule: 'release_list_missing', level: 'refuse', message: 'no release list supplied: a verifier change cannot be checked against the published list (none is published yet)' }
      : { rule: 'release_list_missing', level: 'warn', message: 'no release list supplied: the kernels\' verifiers are not checked against a published release' });
  }

  for (const [i, leg] of it.legs.entries()) {
    const key = legKey(leg.chainId, leg.kernel);
    if (context.kernelHasCode?.[key] === false) {
      out.push({ rule: 'kernel_no_code', level: 'warn', leg: i, message: `kernel ${leg.kernel} has no code on chain ${leg.chainId}: never show it as an address to send funds to, never publish it` });
    }
    const left = leg.notAfter - now;
    if (left <= 0n) out.push({ rule: 'window', level: 'refuse', leg: i, message: `leg ${i}'s window ended at ${leg.notAfter}; no signature may be added after notAfter` });
    else if (left < 3600n) out.push({ rule: 'window', level: 'warn', leg: i, message: `leg ${i} has ${left} s of its window left (less than 1 h)` });

    // An account that Accumulate has moved: what the kernel has reads the blocks of the partition where it was.
    const rowsHere = releaseRows(release, leg.chainId), goes = new Set((leg.ops ?? []).filter((o) => o.kind === KERNEL_OP_REMOVE).map((o) => o.addr.toLowerCase()));
    const stays = (context.currentVerifiers?.[key] ?? []).map((a) => a.toLowerCase()).filter((a) => a !== '0x' + '00'.repeat(20) && !goes.has(a));
    const away = context.partition === undefined || leg.midnight ? [] : readsElsewhere(rowsHere, stays, context.partition);
    const dead = leg.midnight ? [] : unsignedOf(rowsHere, stays);
    const moved = away.length > 0 && away.length === stays.length, silent = dead.length > 0 && away.length + dead.length === stays.length;
    if (silent) {
      out.push({ rule: 'nobody_signs', level: 'refuse', leg: i, message: `nobody signs for ${dead.map((v) => v.name).join(' and ')} any more${away.length ? `, and ${away.map((v) => `${v.name} reads ${v.partition}`).join(', ')}, not ${context.partition}` : ''}: nothing that kernel ${leg.kernel} has${goes.size ? ' after this change' : ''} can prove this ${leg.kind === KERNEL_KIND_CONTROL ? 'change' : 'payment'}, so it can never run` });
    } else if (moved) {
      out.push({ rule: 'verifier_partition', level: 'refuse', leg: i, message: `this account is on partition ${context.partition}, and ${away.map((v) => `${v.name} reads ${v.partition}`).join(', ')}: nothing that kernel ${leg.kernel} has${goes.size ? ' after this change' : ''} can prove this ${leg.kind === KERNEL_KIND_CONTROL ? 'change' : 'payment'}, so it can never run` });
    }

    if (leg.midnight?.kind === KERNEL_KIND_EXECUTE && leg.midnight.payment.kind === 'shielded' && leg.midnight.payment.amount > KERNEL_MIDNIGHT_MAX_SHIELDED) {
      out.push({ rule: 'shielded_amount', level: 'refuse', leg: i, message: `leg ${i} pays ${leg.midnight.payment.amount}, more than one shielded coin can hold (2^64 - 1); Midnight never runs it` });
    }
    if (leg.kind === KERNEL_KIND_CONTROL) {
      const ops = leg.ops ?? [];
      let resulting = '';
      const current = context.currentVerifiers?.[key];
      if (current) {
        const set = current.map((a) => a.toLowerCase()).filter((a) => a !== '0x' + '00'.repeat(20));
        for (const o of ops) {
          if (o.kind === KERNEL_OP_ADD && !set.includes(o.addr)) set.push(o.addr);
          if (o.kind === KERNEL_OP_REMOVE && set.includes(o.addr)) set.splice(set.indexOf(o.addr), 1);
        }
        const names = set.map((a) => nameOf(release, leg.chainId, a));
        resulting = ` Resulting set: {${names.join(', ')}}; ${setRow(release, leg.chainId, set)}.`;
      } else {
        resulting = ' The current set was not supplied, so the resulting set is not named.';
      }
      if (leg.midnight?.kind === KERNEL_KIND_CONTROL) reviewMidnightChange(leg.midnight, { i, key, chainId: leg.chainId }, context, out);
      const table = KERNEL_SET_TABLE.map((r) => `${r.set}: controls ${r.controls}${r.freezes ? `; freezes: ${r.freezes}` : ''}`).join(' | ');
      if (!leg.midnight) out.push({ rule: 'control_change', level: 'warn', leg: i, message: `verifier change on kernel ${leg.kernel}, chain ${leg.chainId}: ${describeKernelOps(ops).join('; ')}.${resulting} Table 3.4: ${table}` });
      if (!leg.midnight && !/^0x0+$/.test(leg.afterTx)) {
        out.push({ rule: 'control_after_payment', level: 'refuse', leg: i, message: `this change runs only after payment ${leg.afterTx}: when that payment does not run, neither does the change, and it holds up the one that is needed. No tool of CERTEN makes such a change. Vote no, and make it without (kernelNext, \`certen kernel next\`)` });
      }
      if (!leg.midnight && release && context.updateLevel !== undefined && ops.some((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE)) {
        // The kernel takes a removal only from a verifier that stays (CertifierRemoved).
        const rows = rowsHere, gone = new Set(ops.filter((o) => o.kind === KERNEL_OP_REMOVE).map((o) => o.addr.toLowerCase()));
        const stay = current?.map((a) => a.toLowerCase()).filter((a) => a !== '0x' + '00'.repeat(20) && !gone.has(a));
        const level = context.updateLevel, on = context.partition === undefined ? '' : ` on partition ${context.partition}`;
        // Those that prove at every level: what the validators sign for.
        const always = stay?.some((a) => [KERNEL_V4_ENDS_AT_LEVEL - 1, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL].every((n) => changeProof(rows, [a], n) === 'proves'));
        const can = level !== null && stay && !moved && !silent ? changeProof(rows, context.partition === undefined ? stay : stay.filter((a) => readsElsewhere(rows, [a], context.partition!).length === 0), level) : null;
        if (level === null && !always && !silent) {
          out.push({ rule: 'update_level_unknown', level: stay ? 'refuse' : 'warn', leg: i, message: `it could not be read which level of Accumulate runs${on}, and on that hangs whether anything can prove this change. Ask again` });
        } else if (level !== null && can === 'special') {
          out.push({ rule: 'update_level', level: 'warn', leg: i, message: `Accumulate runs ${patchName(level)}${on}, and of the verifiers that stay only the one for changes of control can prove this change: by a proof that gives no results, or in the usual way from the next level on. An ordinary proof is refused on the chain. Sign it only when such a proof is made for it` });
        } else if (level !== null && (can === 'later' || can === 'never')) {
          out.push({ rule: 'update_level', level: 'refuse', leg: i, message: `Accumulate runs ${level === 0 ? 'without a patch' : patchName(level)}${on}, and no verifier that stays after this change can prove it at that level: one of statement version 4 proves nothing from ${patchName(KERNEL_V4_ENDS_AT_LEVEL)} on, one of version 5 nothing before ${patchName(KERNEL_V5_BEGINS_AT_LEVEL)}${stay && unlistedOf(rows, stay).length ? `, and nobody can say whether ${unlistedOf(rows, stay).join(' and ')}, which the release list does not name, proves anything` : ''}. So it must not be signed now; one that had all its signatures before can still run. Ask what comes next (kernelNext, \`certen kernel next\`)` });
        }
      }
      const epochNow = context.currentEpochs?.[key];
      if (epochNow !== undefined && epochNow.toLowerCase() !== leg.epoch.toLowerCase()) {
        out.push({ rule: 'epoch_passed', level: 'refuse', leg: i, message: `another change of kernel ${leg.kernel} has run since this one was made, so this one can never run. Ask what comes next (kernelNext, \`certen kernel next\`) and build it again` });
      }
      if (!leg.midnight && current) {
        // The kernel does the operations one after the other, and the whole change fails with one of them.
        const set = new Set(current.map((a) => a.toLowerCase()));
        for (const o of ops) {
          const a = o.addr.toLowerCase();
          if (o.kind === KERNEL_OP_ADD && set.has(a)) out.push({ rule: 'verifier_there', level: 'refuse', leg: i, message: `kernel ${leg.kernel} has the verifier ${a} already, so a change that adds it fails` });
          if (o.kind === KERNEL_OP_REMOVE && !set.has(a)) out.push({ rule: 'verifier_not_there', level: 'refuse', leg: i, message: `kernel ${leg.kernel} does not have the verifier ${a}, so a change that removes it fails. If this change has been made before, it has run` });
          if (o.kind === KERNEL_OP_ADD) set.add(a);
          if (o.kind === KERNEL_OP_REMOVE) set.delete(a);
        }
      }
      for (const o of ops) {
        if (o.kind === KERNEL_OP_SET_HELPER && o.addr !== '0x' + '00'.repeat(20) && release && !released(release, leg.chainId, o)) {
          out.push({ rule: 'helper_not_released', level: 'refuse', leg: i, message: `helper ${o.addr} with code ${o.codeHash} is not on the release list for chain ${leg.chainId}; a helper can say yes to any signature question in the account's name` });
        }
        if (o.kind !== KERNEL_OP_ADD || !release) continue;
        for (const v of unsignedOf(rowsHere, [o.addr])) out.push({ rule: 'nobody_signs', level: 'refuse', leg: i, message: `nobody signs for ${v.name} (${o.addr}) any more: added, it proves nothing, and whoever has its old keys can move what the account holds` });
        if (!released(release, leg.chainId, o)) {
          out.push({ rule: 'verifier_not_released', level: 'refuse', leg: i, message: `verifier ${o.addr} with code ${o.codeHash} is not on the release list for chain ${leg.chainId}` });
        }
      }
      if (!leg.midnight && release) {
        for (const p of verifierProblems({ ops, rows: rowsHere, current, partition: context.partition, paymentPartition: context.paymentPartition, movingTo: context.movingTo })) out.push({ ...p, leg: i });
      }
      if (release && (leg.midnight?.kind === KERNEL_KIND_CONTROL || ops.some((o) => o.kind === KERNEL_OP_ADD || o.kind === KERNEL_OP_REMOVE)) && !release.chains?.[leg.chainId.toString()]?.verifiers?.length) {
        out.push({ rule: 'release_list_missing', level: 'refuse', leg: i, message: `the release list names no verifier for chain ${leg.chainId}, so this verifier change cannot be checked against it, nor whether the account could still pay after the next update of Accumulate` });
      }
      const coming = leg.midnight || !release ? 'kept' : forUpdate({ ops, rows: rowsHere, current, partition: context.partition, movingTo: context.movingTo });
      // Said once: these refuse the same leg for what it leaves the account with, and what they ask for puts this right too, or brings it up again.
      const said = ['update_level', 'control_pair_order', 'control_pair_incomplete', 'verifier_partition'];
      if (coming === 'elsewhere') {
        out.push({ rule: 'update_coming_elsewhere', level: 'warn', leg: i, message: `the release list names adapters for the next rules of Accumulate only for another partition than ${context.partition}, so it was not checked whether the account has one after this change` });
      } else if (coming !== 'kept' && coming !== 'unlisted' && !out.some((f) => f.leg === i && f.level === 'refuse' && said.includes(f.rule))) {
        const from = patchName(KERNEL_V4_ENDS_AT_LEVEL), at = context.partition === undefined ? '' : ` for partition ${context.partition}`;
        const end = `From ${from} on such an account could not pay, or could never be changed again, and nobody can help it then`;
        out.push(coming === 'unknown'
          ? { rule: 'update_coming_unknown', level: 'refuse', leg: i, message: `it is not known whether the account has a whole pair of adapters for the next rules of Accumulate after this change: ${current ? 'which partition it is on (partition) was not given' : 'which verifiers it has now (currentVerifiers) was not given'}. ${end}. Read both from the chain (kernelContext, \`certen kernel next --context-out\`) and ask again` }
          : { rule: 'update_coming', level: coming === 'lost' ? 'refuse' : 'warn', leg: i, message: `after this change the account has no whole pair of adapters for the next rules of Accumulate, though the release list names one${at}: one for payments and one for changes of control, over one anchor. ${end}. ${coming === 'lost' ? 'Add the pair, both halves in one change, and leave it there' : 'Add the pair before that'} (kernelNext, \`certen kernel next\`)` });
      }
      const left = leg.midnight || !release ? null : unlistedLeft({ ops, rows: rowsHere, current, partition: context.partition, movingTo: context.movingTo });
      // Said once too. An added verifier that the list does not name is refused as such, and with the word of a signer who knows it (acceptUnlistedVerifiers) it may be what stays; that word says nothing about what goes.
      const before = [...said, 'update_coming', 'update_coming_unknown', 'nobody_signs', 'release_list_missing', 'verifier_not_there', ...(left?.verdict === 'goes' ? [] : ['verifier_not_released'])];
      if (left && left.verdict !== 'fine' && !out.some((f) => f.leg === i && f.level === 'refuse' && before.includes(f.rule))) {
        const them = left.who.length === 1 ? 'it' : 'them', who = left.who.join(' and '), at = `chain ${leg.chainId}`;
        const again = 'Review it with the present release list: an older one does not know the newest pair';
        const rest = left.verdict === 'goes' || left.verdict === 'room' ? `Nobody can tell from it whether ${them === 'it' ? 'that is' : 'those are'} what the account needs after the next update of Accumulate, or a stranger's` : '';
        out.push(left.verdict === 'unknown'
          ? { rule: 'verifiers_unknown', level: 'warn', leg: i, message: who
            ? `this change takes ${who} away, which reads one partition of Accumulate, and nothing that stays and works reads the same one. Whether the account is there is not known (partition): if it is, nothing is left that proves anything for it. Say where it is and ask again`
            : 'it is not known which verifiers the account has now (currentVerifiers), so it was not checked whether one stays that the release list names. Read them from the chain (kernelContext, `certen kernel next --context-out`) and ask again' }
          : left.verdict === 'room' ? { rule: 'verifiers_unknown', level: 'warn', leg: i, message: `this change takes ${who} away, and the release list does not name ${them} for ${at}. ${rest}. It makes the room that the pair of the list needs: an account has room for four. Be sure that you know what ${them} is, take nothing else away, and add that pair next. ${again}` }
          : { rule: 'verifiers_unknown', level: 'refuse', leg: i, message: left.verdict === 'goes'
            ? `this change takes ${who} away, and the release list does not name ${them} for ${at}, nor does a whole pair stay that it names. ${rest}. ${again}. To be rid of a stranger's, add a pair of the list first, and where there is no room for one take away one that the list names (or, of several that it does not name, a single one) in a change of its own; or take a list that names ${them} in nobodySigns`
            : who ? `after this change the account has only ${who}, and the release list names none of them for ${at} as one that works${context.partition === undefined ? '' : ` on partition ${context.partition}`}. Nobody can tell from it whether the account could still pay, or ever be changed again. ${again}`
              : 'after this change the account has no verifier, so it could neither pay nor ever be changed again. Add one of the release list first' });
      }
      const pending = (context.pendingControlIntents ?? []).filter((p) => legKey(p.chainId, p.kernel) === key);
      if (pending.length) {
        out.push({ rule: 'control_pending', level: 'warn', leg: i, message: `${pending.length} other control intent(s) for this kernel are pending; changes meant to land together belong in one intent` });
      }
      if (context.authorities) {
        const a = [...new Set(context.authorities.principal.map(normUrl))].sort();
        const b = [...new Set(context.authorities.control.map(normUrl))].sort();
        if (a.length && JSON.stringify(a) === JSON.stringify(b)) {
          out.push({ rule: 'control_authorities_equal', level: 'warn', leg: i, message: 'the control account has the same authorities as the principal account: whoever can pay can also change the verifiers (K-2 rule 7)' });
        }
      }
    }

    if (leg.kind === KERNEL_KIND_EXECUTE) {
      for (const [k, call] of (leg.calls ?? []).entries()) {
        const c = call as KernelIntentCall;
        if (c.target === '0x' + '00'.repeat(20)) {
          out.push({ rule: 'zero_target', level: 'refuse', leg: i, call: k, message: `call ${k} goes to the zero address with ${c.value} wei: the kernel lets it through, nobody holds that address, and what is sent there is lost` });
        }
        if (c.target !== leg.kernel) {
          const loose: string[] = [];
          if (c.minGas === 0n && !c.explicit?.minGas) loose.push('minGas 0');
          if (!c.checkReturn && !c.explicit?.checkReturn) loose.push('checkReturn false');
          if (loose.length) out.push({ rule: 'call_defaults', level: 'warn', leg: i, call: k, message: `call ${k} to ${c.target} has ${loose.join(' and ')}, not set explicitly (defaults: minGas 50,000, checkReturn true)` });
        }
        const s = momentSensitive(c);
        if (s) out.push({ rule: 'moment_sensitive', level: 'warn', leg: i, call: k, message: `call ${k} to ${c.target} is ${s.signature}: ${s.why}, and this batch carries no bound of its own` });
      }
    }
  }
  return out;
}

function momentSensitive(c: KernelCall): (typeof KERNEL_MOMENT_SENSITIVE)[number] | undefined {
  const data = c.data.toLowerCase();
  if (data.length < 10) return undefined;
  const row = KERNEL_MOMENT_SENSITIVE.find((r) => r.selector === data.slice(0, 10));
  if (!row) return undefined;
  const args = Uint8Array.from((data.slice(10).match(/../g) ?? []).map((h) => parseInt(h, 16)));
  return row.bound && row.bound(args) ? undefined : row;
}

/** True when any finding refuses. */
export const kernelReviewRefuses = (findings: KernelReviewFinding[]): boolean => findings.some((f) => f.level === 'refuse');

