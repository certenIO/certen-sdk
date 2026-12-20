import { readFileSync, writeFileSync } from 'node:fs';
import type { Command } from 'commander';
import {
  CertenClient, CertenError, chainInfo, openKernelAccounts, buildKernelIntent, kernelEvmReaderFromRpc, kernelMidnightReader, kernelIntentFromJson, kernelIntentToJson, kernelReviewRefuses, reviewKernelIntent,
  type BuildKernelIntentParams, type KernelReleaseList, type KernelReviewContext, type KernelReviewFinding,
} from '@certen.io/sdk';
import { printOutput, human, isJsonMode } from '../output.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { getApiKey, getApiUrl } from '../config.js';
import { assertChain } from '../chains.js';
import { resolveSigner } from '../signer.js';
import { commandPrompter } from '../prompt.js';

/**
 * `certen kernel`: kernel intents, version 1 (certen-contracts kernel-spec, launch/INTENT_WIRE.md).
 *
 *   kernel build --spec <file> --rpc <chainId>=<url> ...   build the WriteData from calls or verifier ops, review it, print both
 *   kernel review <intent.json>                            review an intent (as `build` wrote it, or {account, items, header})
 *
 *   kernel accounts                                        the kernel accounts this organization pays for
 *   kernel create <identity> --chain --sign-with            data accounts, contract, first entries and payer, in one command
 *   kernel register --chain --kernel --key-page --sign-with    start paying for one: signs the gateway's text after checking it word for word
 *
 * `build` and `review` neither sign nor send. `build` reads each kernel's code and `epoch()` from the node named for its chain (the only network it touches);
 * `review` reads nothing. Both exit 1 when any finding refuses, and `build` then writes no intent. No release list is published yet:
 * pass one with --release (kernel-spec release/LAUNCH_SETS.md shape), or a control intent is refused and a payment warned.
 */

function readJson(path: string, what: string): unknown {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { throw new UsageError(`cannot read ${what} file ${JSON.stringify(path)}`, 'KERNEL_FILE_UNREADABLE'); }
  try { return JSON.parse(text); } catch { throw new UsageError(`${what} file ${JSON.stringify(path)} is not JSON`, 'KERNEL_FILE_UNREADABLE'); }
}

function reviewContext(opts: { release?: string; context?: string; now?: string }): KernelReviewContext {
  const ctx = (opts.context ? readJson(opts.context, 'review context') : {}) as KernelReviewContext;
  if (opts.release) ctx.release = readJson(opts.release, 'release list') as KernelReleaseList;
  if (opts.now !== undefined) {
    if (!/^\d+$/.test(opts.now)) throw new UsageError('--now must be Unix seconds', 'INVALID_ARGUMENT');
    ctx.now = Number(opts.now);
  }
  return ctx;
}

function renderFindings(findings: KernelReviewFinding[]): void {
  if (isJsonMode()) return;
  if (findings.length === 0) { human('  Review: no findings.'); return; }
  human('  Review:');
  for (const f of findings) human(`    ${f.level === 'refuse' ? 'REFUSE' : 'warn  '} ${f.rule}${f.leg !== undefined ? ` (leg ${f.leg}${f.call !== undefined ? `, call ${f.call}` : ''})` : ''}: ${f.message}`);
}

function refuse(findings: KernelReviewFinding[]): never {
  throw new CliError('the review refuses this kernel intent; nothing may be signed', 'KERNEL_REVIEW_REFUSED', EXIT.FAILED, false, { findings });
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

async function getClient(): Promise<CertenClient> {
  return new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });
}

export function registerKernelCommands(program: Command): void {
  const kernel = program
    .command('kernel')
    .description('Kernel intents (V1): build and review the WriteData a kernel account receives, and the accounts your organization pays for.');

  kernel
    .command('accounts')
    .description('The kernel accounts your organization pays for')
    .action(async () => { printOutput((await (await getClient()).kernelAccounts.list()) as unknown as Record<string, unknown>); });

  kernel
    .command('create')
    .description('Create kernel accounts for an identity: its data accounts, the contract on each chain, and who pays. Repeat it after a stop')
    .argument('<identity>', 'The identity id')
    .requiredOption('--chain <chain>', 'A chain, e.g. base-sepolia; repeat for more', collect, [])
    .requiredOption('--sign-with <key>', 'Local key on the identity\'s key page')
    .option('--account <name>', 'Data account for payments', 'kernel')
    .option('--control <name>', 'Data account for changes of verifiers', 'control')
    .option('--no-register', 'Do not ask that your organization pays for them')
    .option('--timeout <minutes>', 'How long to wait for the contracts', '30')
    .action(async (id: string, opts: { chain: string[]; signWith: string; account: string; control: string; register: boolean; timeout: string }) => {
      const chains = opts.chain.map((c) => assertChain(c, '--chain'));
      const minutes = Number(opts.timeout);
      if (!(minutes > 0 && minutes <= 1440)) throw new UsageError('--timeout takes minutes, at most 1440', 'INVALID_ARGUMENT');
      const client = await getClient();
      const signer = await resolveSigner(opts.signWith);
      const done = await openKernelAccounts(client, {
        identityId: id, chains, signer, account: opts.account, control: opts.control, register: opts.register, timeoutMs: minutes * 60_000,
        onStep: (t) => { if (!isJsonMode()) human(`  ${t}`); },
      });
      const open = done.filter((k) => k.state !== 'deployed');
      if (open.length > 0) {
        throw new CliError(`not deployed yet: ${open.map((k) => `${k.chain} (${k.reason ?? k.state})`).join(', ')}. The same command goes on from here.`,
          'KERNELS_INCOMPLETE', EXIT.FAILED, false, { identity_id: id, kernels: done });
      }
      printOutput({ kernels: done });
    });

  kernel
    .command('register')
    .description('Start paying for a kernel account: proofs and gas of its payments are then charged to your organization')
    .requiredOption('--chain <chain>', 'The chain the account is on, e.g. base-sepolia')
    .requiredOption('--kernel <address>', 'The kernel account')
    .option('--principal <url>', 'Its data account for payments; needed on a Midnight network')
    .option('--control <url>', 'Its data account for changes of attestors; needed on a Midnight network')
    .requiredOption('--key-page <url>', 'The page your key is on, e.g. acc://org.acme/book/1')
    .requiredOption('--sign-with <key>', 'Local key that may write the account\'s data account')
    .option('--yes', 'Say yes to the question in advance (asked at a terminal). The check of the text is never skipped')
    .action(async (opts: { chain: string; kernel: string; keyPage: string; signWith: string; principal?: string; control?: string; yes?: boolean }) => {
      const { chainId, family } = chainInfo(assertChain(opts.chain, '--chain'))!;
      const digits = family === 'midnight' ? 64 : 40;
      if (!new RegExp(`^0x[0-9a-fA-F]{${digits}}$`).test(opts.kernel)) throw new UsageError(`--kernel takes an address: 0x and ${digits} hex digits`, 'INVALID_ARGUMENT');
      if (family === 'midnight' && !(opts.principal && opts.control)) throw new UsageError('On a Midnight network --principal and --control are needed: a kernel there holds only the hashes of its data accounts', 'INVALID_ARGUMENT');
      const client = await getClient();
      const signer = await resolveSigner(opts.signWith);
      const prompter = commandPrompter();
      const done = await client.kernelAccounts.register({
        chainId, kernel: opts.kernel, keyPage: opts.keyPage, ...(opts.principal ? { principal: opts.principal } : {}), ...(opts.control ? { control: opts.control } : {}), publicKey: signer.publicKey, sign: (h) => signer.sign(h),
        beforeSign: async (text) => {
          human(text.split('\n').map((l) => `  ${l}`).join('\n'));
          return opts.yes || isJsonMode() || !prompter.interactive ? true : prompter.confirm('Sign this?', false);
        },
      });
      printOutput(done as unknown as Record<string, unknown>);
    });

  kernel
    .command('build')
    .description('Build a kernel intent from a spec file, review it, and print the findings and the intent')
    .requiredOption('--spec <file>', 'JSON: { principalOrControlUrl, legs: [{ chainId, kernel, calls | ops | payment | change, ... }], writeToState?, notBefore?, notAfter? }')
    .option('--rpc <chainId=url>', 'A node you trust for one chain, read for each kernel\'s code and epoch(); repeat per chain', collect, [])
    .option('--midnight-indexer <chainId=url>', 'A Midnight indexer you trust for one network, read for each kernel\'s state; repeat per network', collect, [])
    .option('--midnight-node <chainId=url>', 'A Midnight node you trust: the indexer must have the node\'s blocks', collect, [])
    .option('--release <file>', 'The release list (per chain: verifiers {address, codeHash, name}; kernelCreationHash)')
    .option('--context <file>', 'Review context JSON (currentVerifiers, pendingControlIntents, authorities, kernelHasCode)')
    .option('--out <file>', 'Also write the intent JSON to this file')
    .action(async (opts: { spec: string; rpc: string[]; midnightIndexer: string[]; midnightNode: string[]; release?: string; context?: string; out?: string }) => {
      const spec = readJson(opts.spec, 'spec') as Omit<BuildKernelIntentParams, 'evm' | 'midnight'>;
      const urls = (given: string[], flag: string): Record<string, string> => Object.fromEntries(given.map((r) => {
        const m = /^(\d+)=(.+)$/.exec(r);
        if (!m) throw new UsageError(`${flag} takes <chainId>=<url>`, 'INVALID_ARGUMENT');
        return [String(BigInt(m[1]!)), m[2]!];
      }));
      const rpcs = urls(opts.rpc, '--rpc');
      const nodes = urls(opts.midnightNode, '--midnight-node');
      const midnight = Object.fromEntries(Object.entries(urls(opts.midnightIndexer, '--midnight-indexer')).map(([id, indexer]) => [id, { indexer, ...(nodes[id] ? { node: nodes[id] } : {}) }]));
      let intent;
      try {
        intent = await buildKernelIntent({ ...spec, evm: kernelEvmReaderFromRpc(rpcs), midnight: kernelMidnightReader(midnight) });
      } catch (e) {
        if (e instanceof CertenError) throw new CliError(e.message, e.code, EXIT.FAILED, false, e.details as Record<string, unknown> | undefined);
        throw e;
      }
      const findings = reviewKernelIntent(intent, reviewContext(opts));
      renderFindings(findings);
      if (kernelReviewRefuses(findings)) refuse(findings);
      const json = kernelIntentToJson(intent);
      if (opts.out) writeFileSync(opts.out, JSON.stringify(json, null, 2) + '\n');
      if (!isJsonMode()) human('');
      printOutput({ findings, intent: json }, { forceJson: true });
    });

  kernel
    .command('review')
    .description('Review a kernel intent as a signing tool must before "sign" (INTENT_WIRE section 5)')
    .argument('<intent>', 'Intent JSON file: as `kernel build` writes it, or { account, items, header?, writeToState? }')
    .option('--release <file>', 'The release list (per chain: verifiers {address, codeHash, name}; kernelCreationHash)')
    .option('--context <file>', 'Review context JSON (currentVerifiers, pendingControlIntents, authorities, kernelHasCode)')
    .option('--now <seconds>', 'Judge the window at this Unix time instead of now')
    .action(async (file: string, opts: { release?: string; context?: string; now?: string }) => {
      const raw = readJson(file, 'intent') as Record<string, unknown>;
      let intent;
      try {
        intent = kernelIntentFromJson(raw.intent && typeof raw.intent === 'object' ? raw.intent : raw);
      } catch (e) {
        if (e instanceof CertenError) {
          const findings: KernelReviewFinding[] = [{ rule: 'index_rules', level: 'refuse', message: e.message }];
          renderFindings(findings);
          refuse(findings);
        }
        throw e;
      }
      const findings = reviewKernelIntent(intent, reviewContext(opts));
      renderFindings(findings);
      if (kernelReviewRefuses(findings)) refuse(findings);
      printOutput({ findings, refused: false }, { machineOnly: true });
    });
}
