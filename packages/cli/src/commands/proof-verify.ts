import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { CertenClient, CertenError, fetchSharedProof, decodeSharedBundle, type ChainReceipt } from '@certen.io/sdk';
import {
  verifyEvidence, loadProofEvidence, kernelPaymentOf, loadPaymentEvidence, sharedEvidenceOf, verifyPaymentEvidence, type BundleVerification, type PaymentEvidenceSource, type PaymentEvidenceVerdict,
} from '@certen.io/sdk/verify';
import { getApiKey, getApiUrl } from '../config.js';
import { printOutput, human, isJsonMode } from '../output.js';
import { CliError, UsageError, EXIT } from '../errors.js';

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

/** `certen proof verify` of a payment from a kernel account. The same exit codes. */
async function verifyPayment(target: string, src: PaymentEvidenceSource, opts: { rpc: string[]; trustedBlock: string[]; midnightRelease?: string }): Promise<void> {
  const trustedBlocks = opts.trustedBlock.map((b) => {
    const m = /^([1-9]\d*):(0x[0-9a-f]{64})$/.exec(b);
    if (!m) throw new UsageError('--trusted-block takes CHAIN:0x and 64 small hex digits', 'INVALID_ARGUMENT');
    return { chainId: m[1]!, hash: m[2] as `0x${string}` };
  });
  let v: PaymentEvidenceVerdict;
  try {
    v = await verifyPaymentEvidence(src, { rpc: opts.rpc, trustedBlocks, midnightRelease: opts.midnightRelease });
  } catch (err) {
    if (err instanceof CertenError && err.status === 0) throw new CliError(err.message.replace(/^certen: /, ''), err.code, EXIT.FAILED);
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
    .description('Verify a proof layer by layer, locally. A bundle file or share link is checked with no API key; the verdict never comes from a flag in the bundle.')
    .option('--rpc <url>', 'A JSON-RPC endpoint of the execution chain you trust: the block the evidence names is compared with the one it returns. For a payment from a kernel account on more than one chain, repeat it', collect, [] as string[])
    .option('--trusted-block <chain:hash>', 'A payment from a kernel account: a block you vouch for, from a source of your own; repeat for more', collect, [] as string[])
    .option('--midnight-release <sha256>', 'A payment from a kernel account on Midnight: the SHA-256 of the attestors\' release, from its release notes')
    .option('--expect <address:topic0[:topic1]>', 'An event the receipt must contain (contract address and event topic, optionally the first indexed argument)')
    .option('--midnight-indexer <url>', 'On Midnight: your own Midnight indexer (GraphQL). The transaction the proof describes is read from it as the validators read it and must hash to what they signed. Needs --midnight-node')
    .option('--midnight-node <url>', 'On Midnight: your own Midnight node (JSON-RPC). It must have the block the proof names at its height and have finalized it. Needs --midnight-indexer')
    .option('--govroot <hex>', 'A govRoot to compare the one computed here with: v3 for a 2.0 proof, v4 for 2.1. A value you hold from your own record; nothing on chain commits one')
    .action(async (target: string, opts: { rpc: string[]; trustedBlock: string[]; midnightRelease?: string; expect?: string; govroot?: string; midnightIndexer?: string; midnightNode?: string }) => {
      const fromFile = target.startsWith('@');
      const fromShare = /^https?:\/\//i.test(target) || /^cps_/.test(target);
      const client = fromFile || fromShare ? null : new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });

      let bundle: Record<string, unknown> | null = null;
      let portable: unknown = null;
      let notServed: { code: string; reason: string } | null = null;
      let gateway: ChainReceipt | null = null;
      let bundleError: string | null = null;

      if (fromShare) {
        const shared = await fetchSharedProof(target);
        const payment = sharedEvidenceOf(target, shared);
        if (payment) return verifyPayment('behind this link', payment, opts);
        bundle = decodeSharedBundle(shared.bundle);
        if (!bundle) throw new CliError('The shared bundle is not JSON this tool can read.', 'UNREADABLE_BUNDLE', EXIT.FAILED);
      } else if (fromFile) {
        const path = target.slice(1);
        try {
          bundle = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        } catch (err) {
          throw new UsageError(`Could not read ${path} as a JSON bundle: ${err instanceof Error ? err.message : String(err)}. A binary bundle cannot be checked locally.`, 'UNREADABLE_BUNDLE');
        }
        bundle = decodeSharedBundle(bundle.bundle ?? bundle) ?? bundle;
      } else {
        const elsewhere = await kernelPaymentOf(client!, target);
        if (elsewhere) return verifyPayment(elsewhere, await loadPaymentEvidence(client!, elsewhere), opts);
        const loaded = await loadProofEvidence(client!, target).catch((err) => {
          if (err instanceof CertenError && err.status === 0 && err.code === 'INVALID_PROOF_TARGET') throw new UsageError(err.message, err.code);
          if (err instanceof CertenError && err.status === 0 && err.code === 'NOTHING_TO_VERIFY') throw new CliError(err.message, err.code, EXIT.FAILED);
          throw err;
        });
        ({ bundle, portable, notServed, gateway, bundleError } = loaded);
      }

      if (opts.rpc.length > 1) throw new UsageError('this proof is of one chain: give one --rpc', 'INVALID_ARGUMENT');
      if (opts.trustedBlock.length > 0 || opts.midnightRelease) throw new UsageError('--trusted-block and --midnight-release are for a payment from a kernel account, and this is none', 'INVALID_ARGUMENT');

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
        if (err instanceof CertenError && err.code.startsWith('EVM_RPC_')) throw new CliError(err.message.replace(/^certen: /, ''), err.code, EXIT.FAILED);
        // The same for your Midnight indexer and node; naming only one of them, or one with a credential in its URL, is a usage error.
        if (err instanceof CertenError && (err.code === 'MIDNIGHT_SOURCE_INCOMPLETE' || err.code === 'MIDNIGHT_SOURCE_INVALID')) throw new UsageError(err.message.replace(/^certen: /, ''), err.code);
        if (err instanceof CertenError && err.code.startsWith('MIDNIGHT_')) throw new CliError(err.message.replace(/^certen: /, ''), err.code, EXIT.FAILED);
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
