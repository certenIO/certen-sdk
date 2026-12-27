import { readFileSync, statSync } from 'node:fs';
import type { Command } from 'commander';
import { CertenClient, CertenError, fetchSharedProof, decodeSharedBundle, type ChainReceipt } from '@certen.io/sdk';
import {
  verifyEvidence, loadProofEvidence, intentOf, loadPaymentEvidence, sharedEvidenceOf, verifyPaymentEvidence, readEvidenceFileKind, transactionHashOf, verifyEvidenceFile, slotsMet, type EvidenceFileVerdict, type BundleVerification, type PaymentEvidenceSource, type PaymentEvidenceVerdict,
} from '@certen.io/sdk/verify';
import { getApiKey, getApiUrl } from '../config.js';
import { printOutput, human as print, isJsonMode } from '../output.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { parseRpc } from '../flag-parsers.js';
import { plainLine } from '../screen.js';

/** Whatever a file or a gateway put into it, a line here is one line. */
const human = (line: string): void => print(plainLine(line));
const reasonOf = (err: unknown): string => plainLine((err instanceof Error ? err.message : String(err)).replace(/^certen: /, ''));

/**
 * `certen proof verify`: check a proof, layer by layer, from its own bytes.
 *
 * The verdict comes from `@certen.io/sdk/verify` (and under it `@certen.io/proof-verify`) running here, on the document the
 * caller supplied or the gateway served. It is never read from a flag in the bundle: the bundle's own `verified` is printed as
 * the validators' statement and nothing more. Exit codes:
 *
 *   0  verified: every layer the document carries was checked here
 *   1  failed: a layer was checked and does not hold, or the input cannot be read
 *   2  usage error
 *   3  the gateway could not be reached (unchanged; nothing to do with the proof)
 *   4  partial: checked what is in the document, but a layer is not established (named)
 *   5  no evidence: nothing the Accumulate side can be checked from (PROOF_V2_EVIDENCE_NOT_SERVED for a live proof)
 *
 * The evidence FILE of a payment from a kernel account is judged as the program `certen-verify` judges it, and ends with that program's codes
 * (`verifyKernelFile` below), so the two can stand in for each other in a script.
 */

const short = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 22 && /^(0x)?[0-9a-f]+$/i.test(s) ? `${s.slice(0, 12)}…${s.slice(-6)}` : s;
};

const MARK: Record<string, string> = { verified: 'verified    ', failed: 'FAILED      ', not_checked: 'NOT CHECKED ', not_in_document: 'not carried ' };
const OVERALL_LINE: Record<string, string> = {
  verified: 'VERIFIED',
  partial: 'PARTIAL: what the document carries was checked, and the layers below are not established',
  failed: 'FAILED',
  no_evidence: 'NO EVIDENCE: nothing about the Accumulate side could be checked',
};

function exitFor(overall: string): number {
  if (overall === 'verified') return EXIT.OK;
  if (overall === 'failed') return EXIT.FAILED;
  if (overall === 'partial') return EXIT.PARTIAL;
  return EXIT.NO_EVIDENCE;
}

function render(target: string, v: BundleVerification, extra: { gateway: ChainReceipt | null; notServed: { code: string; reason: string } | null }): void {
  human('');
  human(`  Proof ${target}`);
  human(`  Verdict: ${OVERALL_LINE[v.overall] ?? v.overall}`);
  human('');
  for (const l of v.layers) {
    human(`  ${l.id.padEnd(10)} ${MARK[l.verdict]} ${l.title}`);
    if (l.verdict === 'verified') {
      const ev = Object.entries(l.evidence).filter(([, x]) => x !== null && x !== undefined);
      if (ev.length) human(`             ${ev.map(([k, x]) => `${k} ${short(x)}`).join(' · ')}`);
    } else if (l.reason) {
      human(`             ${l.reason}`);
    }
  }
  human('');
  if (v.overall === 'verified') {
    human(`  Checked here from the proof's own bytes, with CERTEN not trusted: ${v.covers.join(', ')}.`);
    human(`  Not covered by this proof: ${v.notCovered.join(', ')}. A valid proof of the WRONG call is still a valid proof: compare the`);
    human('  operation against your own record of what was agreed.');
  } else if (v.overall === 'failed') {
    human(`  FAILED at ${v.failure?.layer}: ${v.failure?.message}. Do not rely on this proof.`);
  } else if (v.overall === 'partial') {
    human('  This is not a verified proof. The layers marked NOT CHECKED rest on someone\'s word until they are established.');
  } else if (extra.notServed) {
    human(`  ${extra.notServed.code}: ${extra.notServed.reason}`);
  }
  const st = v.bundleStatements;
  if (st.verified !== undefined || st.chainedProofVerified !== undefined) {
    human(`  The bundle says verified=${String(st.verified ?? st.chainedProofVerified)}. That is the validators' statement about themselves. It was not used.`);
  }
  if (extra.gateway) {
    human(`  The gateway also reports this transaction as ${extra.gateway.anchored ? 'anchored' : 'NOT anchored'}. That is the gateway answering, not verification, and it was not used.`);
  }
  human('');
}

const FINALITY_LINE = {
  1: 'the evidence does not prove its blocks final: you vouched for them',
  2: 'the data of its blocks is in a batch in finalized Ethereum state',
  3: 'its blocks are final under the rules of the chain itself',
} as const;

function renderPayment(target: string, v: PaymentEvidenceVerdict): void {
  human('');
  human(`  Payment ${target}`);
  if (v.tx_hash) human(`  Accumulate transaction ${v.tx_hash}`);
  human(`  Verdict: ${v.overall === 'partial' ? 'PARTIAL: not every leg is established' : v.overall === 'no_evidence' ? 'NO EVIDENCE' : OVERALL_LINE[v.overall]}`);
  human('');
  for (const l of v.legs) {
    const ran = l.outcome === 'executed' ? 'it ran' : l.outcome === 'not_executed' ? 'it did NOT run' : 'what happened is not established';
    human(`  leg ${l.leg_index} on chain ${l.chain_id}  ${l.state === 'verified' ? 'verified    ' : l.state === 'failed' ? 'FAILED      ' : 'NOT CHECKED '} ${ran}${l.target_tx ? `, in ${l.target_tx}` : ''}`);
    if (l.reason) human(`             ${l.reason}`);
    if (l.finality_level) human(`             Finality level proven here: ${l.finality_level}, ${FINALITY_LINE[l.finality_level]}`);
    for (const line of l.summary) human(`             ${line}`);
  }
  human('');
  for (const n of v.notes) human(`  ${n}`);
  if (v.overall === 'verified') human('  A valid proof of the WRONG payment is still a valid proof: compare the transaction with your own record of what was agreed.');
  human('');
}

interface Options {
  rpc: string[]; trustedBlock: string[]; midnightRelease?: string; expect?: string; govroot?: string; midnightIndexer?: string; midnightNode?: string;
  payment?: string; require: string[]; segment: string[]; expectSlot: string[]; releaseList?: string;
  resultsAccount?: string; accumulateRpc?: string;
}

/** Where it stands whether an outcome was corrected later. Both are named here, and never by the gateway. */
function resultsOf(o: Options): { resultsAccount?: string; accumulateRpc?: string } {
  if (o.accumulateRpc !== undefined && o.resultsAccount === undefined) throw new UsageError('--accumulate-rpc names the node for --results-account: give both', 'INVALID_ARGUMENT');
  return { ...(o.resultsAccount !== undefined ? { resultsAccount: o.resultsAccount } : {}), ...(o.accumulateRpc !== undefined ? { accumulateRpc: parseRpc(o.accumulateRpc)! } : {}) };
}

function trustedBlocksOf(opts: Options): { chainId: string; hash: `0x${string}` }[] {
  return opts.trustedBlock.map((b) => {
    const m = /^([1-9]\d*):(0x[0-9a-f]{64})$/.exec(b);
    if (!m) throw new UsageError('--trusted-block takes CHAIN:0x and 64 small hex digits', 'INVALID_ARGUMENT');
    return { chainId: m[1]!, hash: m[2] as `0x${string}` };
  });
}

/** What stands for the target of a share link in the answer: the link itself is a secret. */
const BEHIND_LINK = 'behind this link';
const FILE_ONLY = '--payment, --require, --expect-slot, --segment and --release-list are for the evidence file of a payment from a kernel account';
const hasFileOptions = (o: Options): boolean => o.payment !== undefined || o.require.length > 0 || o.segment.length > 0 || o.expectSlot.length > 0 || o.releaseList !== undefined;
const refuseFileOptions = (opts: Options): void => {
  if (hasFileOptions(opts)) throw new UsageError(`${FILE_ONLY}, and this is none`, 'INVALID_ARGUMENT');
};
/** The same options on a payment from a kernel account that is named by an id, a hash or a link: the way to its file. `link`: the target is one already. */
const refuseWithoutFile = (opts: Options, link: boolean): void => {
  if (!hasFileOptions(opts)) return;
  const get = link ? 'certen proof open <share link> --out evidence' : 'certen proof share <intent id>, then certen proof open <share link> --out evidence';
  throw new UsageError(`${FILE_ONLY}. This is such a payment, but it was named by its ${link ? 'share link' : 'id or hash'}, and these options are checked on the downloaded file of one leg. Download it (${get}; or the gateway's evm_legs[].file) and run: certen proof verify @<file> with the same options. Nothing was checked.`, 'INVALID_ARGUMENT');
};

/** The codes and the words of `certen-verify`, whose twin this is: 3 is "no answer", and never a verdict. */
const FILE_EXIT = { verified: 0, refused: 1, notEstablished: 2, noAnswer: 3, intentNotShown: 4, slotNotShown: 5 } as const;
const FILE_WORD: Record<number, string> = { 0: 'VERIFIED', 1: 'REFUSED', 2: 'NOT ESTABLISHED', 4: 'OUTCOME VERIFIED, INTENT NOT SHOWN', 5: 'OUTCOME VERIFIED, BUT NOT THE STATE THAT YOU EXPECT' };
const slotOf = (x: string): { account: string; slot: string; value: string } => {
  const [account = '', slot = '', value = '', ...more] = x.split(':');
  if (more.length > 0) throw new UsageError('--expect-slot takes ACCOUNT:SLOT:VALUE', 'INVALID_ARGUMENT');
  return { account, slot, value };
};

async function verifyKernelFile(raw: Uint8Array, opts: Options): Promise<void> {
  let v: EvidenceFileVerdict;
  try {
    if (opts.expect || opts.govroot || opts.midnightIndexer || opts.midnightNode || opts.midnightRelease) {
      throw new UsageError('--expect, --govroot and the --midnight options are not for the evidence file of a payment from a kernel account on an EVM chain', 'INVALID_ARGUMENT');
    }
    const read = (path: string): Buffer => {
      try { return readFileSync(path); } catch { throw new UsageError(`Could not read ${path}`, 'INPUT_UNREADABLE'); }
    };
    let releaseList: unknown;
    if (opts.releaseList !== undefined) {
      try { releaseList = JSON.parse(read(opts.releaseList).toString('utf8')); } catch (e) { throw e instanceof UsageError ? e : new UsageError(`${opts.releaseList} is not JSON`, 'INPUT_UNREADABLE'); }
    }
    v = await verifyEvidenceFile(raw, {
      trustedBlocks: trustedBlocksOf(opts), require: opts.require as NonNullable<Parameters<typeof verifyEvidenceFile>[1]>['require'], segments: opts.segment.map(read), expectedState: opts.expectSlot.map(slotOf),
      ...(opts.releaseList !== undefined ? { releaseList } : {}), ...(opts.rpc.length > 0 ? { rpc: opts.rpc } : {}), ...(opts.payment !== undefined ? { payment: opts.payment } : {}), ...resultsOf(opts),
    });
  } catch (err) {
    // A RangeError is the verifier's word for a requirement or a release list that is none.
    const code = err instanceof CliError || err instanceof CertenError ? err.code : err instanceof RangeError ? 'INVALID_ARGUMENT' : 'UNKNOWN_ERROR';
    throw new CliError(`No answer: ${reasonOf(err)}`, code, FILE_EXIT.noAnswer);
  }
  const exit = v.verdict === 'refused' ? FILE_EXIT.refused : v.verdict !== 'verified' ? FILE_EXIT.notEstablished : !slotsMet(v.expectedState) ? FILE_EXIT.slotNotShown : v.intentProven === true ? FILE_EXIT.verified : FILE_EXIT.intentNotShown;
  if (isJsonMode()) printOutput(JSON.parse(JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? String(x) : x))) as Record<string, unknown>);
  else for (const l of [FILE_WORD[exit]!, ...v.summary.map((x) => '  ' + x)]) human(l);
  process.exitCode = exit;
}

/** The path that a target names: after `@`, or as it stands when it is no id, hash or link. null: it names something to fetch. */
function pathOf(target: string): string | null {
  if (target.startsWith('@')) return target.slice(1);
  if (/^https?:\/\//i.test(target) || /^cps_/.test(target) || transactionHashOf(target) !== null || /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target)) return null;
  try {
    if (statSync(target, { throwIfNoEntry: false })?.isFile()) return target;
  } catch { /* what cannot be a path is no file */ }
  throw new UsageError(`"${target}" is no file here, and no proof id, intent id, transaction hash or share link. Nothing was checked.`, 'INVALID_PROOF_TARGET');
}

/** `certen proof verify` of a payment from a kernel account. The same exit codes. */
async function verifyPayment(target: string, src: PaymentEvidenceSource, opts: Options): Promise<void> {
  refuseWithoutFile(opts, target === BEHIND_LINK);
  const trustedBlocks = trustedBlocksOf(opts);
  let v: PaymentEvidenceVerdict;
  try {
    v = await verifyPaymentEvidence(src, { rpc: opts.rpc, trustedBlocks, midnightRelease: opts.midnightRelease, ...resultsOf(opts) });
  } catch (err) {
    if (err instanceof CertenError && err.status === 0) throw new CliError(reasonOf(err), err.code, EXIT.FAILED);
    throw err;
  }
  if (isJsonMode()) printOutput(v as unknown as Record<string, unknown>);
  else renderPayment(target, v);
  process.exitCode = exitFor(v.overall);
}

const collect = (value: string, previous: string[]): string[] => [...previous, value];

export function registerProofVerify(proof: Command): void {
  proof
    .command('verify <target>')
    .description('Verify a proof layer by layer, locally, by its id, transaction hash, share link or file. A file (a path, or @path) or a share link is checked with no API key; the verdict never comes from a flag in the bundle.')
    .option('--rpc <url>', 'A JSON-RPC endpoint of the execution chain you trust: the block the evidence names is compared with the one it returns. For a payment from a kernel account on more than one chain, repeat it', collect, [] as string[])
    .option('--trusted-block <chain:hash>', 'A payment from a kernel account: a block you vouch for, from a source of your own; repeat for more', collect, [] as string[])
    .option('--payment <hash>', 'The evidence file of a payment from a kernel account: the Accumulate transaction you ask about. A file about another one is refused')
    .option('--require <what>', 'Such a file: proven, authority, finality:2 or finality:3 has to hold too; repeat for more', collect, [] as string[])
    .option('--expect-slot <account:slot:value>', 'Such a file: a storage slot and what it has to hold after the block in which the payment ran, by your own record; repeat for more', collect, [] as string[])
    .option('--segment <file>', 'Such a file: a segment file beside it; repeat for more', collect, [] as string[])
    .option('--release-list <file>', 'Such a file: another release list than the one in this program')
    .option('--midnight-release <sha256>', 'A payment from a kernel account on Midnight: the SHA-256 of the attestors\' release, from its release notes')
    .option('--results-account <url>', 'A payment from a kernel account: CERTEN\'s results account on Accumulate, from a source of your own. It says whether an outcome was corrected later. Without it that is not known, and the answer says so. With it, an account that does not answer leaves the outcome not established')
    .option('--accumulate-rpc <url>', 'With --results-account: the Accumulate node to read it from (default: the public Kermit node, never one the gateway names)')
    .option('--expect <address:topic0[:topic1]>', 'An event the receipt must contain (contract address and event topic, optionally the first indexed argument)')
    .option('--midnight-indexer <url>', 'On Midnight: your own Midnight indexer (GraphQL). The transaction the proof describes is read from it as the validators read it and must hash to what they signed. Needs --midnight-node')
    .option('--midnight-node <url>', 'On Midnight: your own Midnight node (JSON-RPC). It must have the block the proof names at its height and have finalized it. Needs --midnight-indexer')
    .option('--govroot <hex>', 'A govRoot to compare the one computed here with: v3 for a 2.0 proof, v4 for 2.1. A value you hold from your own record; nothing on chain commits one')
    .addHelpText('after', `
The evidence file of a payment from a kernel account (from the CERTEN web app, a share link or the gateway) is checked offline, as
certen-verify checks it, and ends with the codes of certen-verify:
  0 verified   1 refused   2 not established (mostly: name its block with --trusted-block or --rpc)
  3 no answer (bad use, or a node that cannot answer)   4 the outcome is verified, but not that the intent was signed
  5 the outcome is verified, but a slot of --expect-slot holds another value, or the file does not show it
Everything else ends with 0 verified, 1 failed, 2 usage error, 3 gateway unreachable, 4 partial, 5 no evidence.`)
    .action(async (target: string, opts: Options) => {
      const path = pathOf(target);
      const fromShare = /^https?:\/\//i.test(target) || /^cps_/.test(target);
      const client = path !== null || fromShare ? null : new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });

      let bundle: Record<string, unknown> | null = null;
      let portable: unknown = null;
      let notServed: { code: string; reason: string } | null = null;
      let gateway: ChainReceipt | null = null;
      let bundleError: string | null = null;

      if (fromShare) {
        const shared = await fetchSharedProof(target);
        const payment = sharedEvidenceOf(target, shared);
        if (payment) return verifyPayment(BEHIND_LINK, payment, opts);
        bundle = decodeSharedBundle(shared.bundle);
        if (!bundle) throw new CliError('The shared bundle is not JSON this tool can read.', 'UNREADABLE_BUNDLE', EXIT.FAILED);
      } else if (path !== null) {
        let raw: Buffer;
        try {
          raw = readFileSync(path);
        } catch (err) {
          throw new UsageError(`Could not read ${path}: ${reasonOf(err)}`, 'UNREADABLE_BUNDLE');
        }
        let file;
        try {
          file = readEvidenceFileKind(raw);
        } catch (err) {
          if (err instanceof CertenError && err.code === 'UNREADABLE_BUNDLE') throw new UsageError(`Could not read ${path} as a JSON bundle: ${reasonOf(err)}`, 'UNREADABLE_BUNDLE');
          if (err instanceof CertenError) throw new CliError(`${path}: ${reasonOf(err)}`, 'EVIDENCE_FILE_UNKNOWN', EXIT.FAILED);
          throw err;
        }
        if (file.kind === 'kernel') return verifyKernelFile(raw, opts);
        bundle = decodeSharedBundle(file.document.bundle ?? file.document) ?? file.document;
      } else {
        const hash = transactionHashOf(target);
        // A key with proof:read alone may not look the payment up, and has always been able to check a proof by its transaction.
        let denied: CertenError | null = null;
        const intent = await intentOf(client!, target).catch((err: unknown) => {
          if (hash === null || !(err instanceof CertenError) || err.status !== 403) throw err;
          denied = err;
          return null;
        });
        if (intent?.execution_mode === 'kernel') return verifyPayment(intent.intent_id, await loadPaymentEvidence(client!, intent.intent_id, target, intent), opts);
        // The intent was read above. An id that names none is a proof id.
        const loaded = await loadProofEvidence(client!, hash ?? target, hash ? undefined : intent ?? { proof_id: target }).catch((err) => {
          if (err instanceof CertenError && err.status === 0 && err.code === 'INVALID_PROOF_TARGET') throw new UsageError(reasonOf(err), err.code);
          if (err instanceof CertenError && err.status === 0 && err.code === 'NOTHING_TO_VERIFY') throw new CliError(reasonOf(err), err.code, EXIT.FAILED);
          throw err;
        });
        if (denied && !loaded.bundle && !loaded.portable) throw denied;
        ({ bundle, portable, notServed, gateway, bundleError } = loaded);
      }

      refuseFileOptions(opts);
      if (opts.rpc.length > 1) throw new UsageError('this proof is of one chain: give one --rpc', 'INVALID_ARGUMENT');
      if (opts.trustedBlock.length > 0 || opts.midnightRelease || opts.resultsAccount !== undefined || opts.accumulateRpc !== undefined) throw new UsageError('--trusted-block, --midnight-release, --results-account and --accumulate-rpc are for a payment from a kernel account, and this is none', 'INVALID_ARGUMENT');

      // The outcome layer compares the receipts root with a header from the caller's own RPC. Fetching it and comparing is the SDK's
      // (`verifyEvidence`), the same code `send`, `watch` and `receipt` use, so they cannot disagree about what a header check means.
      let expect: { address?: string; topic0?: string; topic1?: string } | undefined;
      if (opts.expect) {
        const [address, topic0, topic1] = opts.expect.split(':');
        expect = { address: address || undefined, topic0: topic0 || undefined, topic1: topic1 || undefined };
      }
      let v;
      try {
        v = await verifyEvidence({ bundle, portable }, {
          rpc: opts.rpc[0], expect, expectGovRoot: opts.govroot, midnightIndexer: opts.midnightIndexer, midnightNode: opts.midnightNode,
        });
      } catch (err) {
        // A node that was named and cannot answer for this block (unreachable, or without the block) is not a verdict: an independent check
        // that was asked for and not made must not come back looking like one that passed. The URL is never repeated, it can carry a key.
        if (err instanceof CertenError && err.code.startsWith('EVM_RPC_')) throw new CliError(reasonOf(err), err.code, EXIT.FAILED);
        // The same for your Midnight indexer and node; naming only one of them, or one with a credential in its URL, is a usage error.
        if (err instanceof CertenError && (err.code === 'MIDNIGHT_SOURCE_INCOMPLETE' || err.code === 'MIDNIGHT_SOURCE_INVALID')) throw new UsageError(reasonOf(err), err.code);
        if (err instanceof CertenError && err.code.startsWith('MIDNIGHT_')) throw new CliError(reasonOf(err), err.code, EXIT.FAILED);
        throw err;
      }

      if (isJsonMode()) {
        const { report: _report, ...rest } = v;
        void _report;
        printOutput({
          ...rest,
          evidence: { found: v.evidenceFound, ...(notServed ? { code: notServed.code, reason: notServed.reason } : {}), ...(bundleError ? { bundleError } : {}) },
          gateway: gateway ? { anchored: gateway.anchored, tx_hash: gateway.tx_hash, anchor: gateway.receipt?.anchor ?? null, note: 'asked of the gateway; not used in the verdict' } : null,
        } as unknown as Record<string, unknown>);
      } else {
        render(target, v, { gateway, notServed });
      }
      process.exitCode = exitFor(v.overall);
    });
}
