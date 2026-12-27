#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Command, CommanderError } from 'commander';
import { CertenError } from '@certen.io/sdk';
import { EXIT, type ExitCode } from './errors.js';
import { setJsonMode, flushSuccess, emitFailure, noteWrites } from './output.js';
import { commandTree } from './help-json.js';
import { extractProfileFlag } from './global-flags.js';
import { setProfileOverride } from './config.js';
import { plain } from './screen.js';
import { setActiveCommand } from './next-step.js';

/** Read the version from package.json — dist/ sits one level below the manifest. */
function readVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf-8')).version as string;
  } catch {
    return '0.0.0-unknown';
  }
}
import { registerAuthCommands } from './commands/auth.js';
import { registerKeysCommands } from './commands/keys.js';
import { registerIdentityCommands } from './commands/identity.js';
import { registerTransactionCommands } from './commands/transaction.js';
import { registerPendingCommands } from './commands/pending.js';
import { registerGovernanceCommands } from './commands/governance.js';
import { registerAgentCommands } from './commands/agent.js';
import { registerPortfolioCommands } from './commands/portfolio.js';
import { registerAdminCommands } from './commands/admin.js';
import { registerBillingCommands } from './commands/billing.js';
import { registerCreditsCommands } from './commands/credits.js';
import { registerChainsCommands } from './commands/chains.js';
import { registerWhoamiCommands } from './commands/whoami.js';
import { registerDoctorCommands } from './commands/doctor.js';
import { registerStatusCommands } from './commands/status.js';
import { registerProofCommands } from './commands/proof.js';
import { registerCallCommands } from './commands/call.js';
import { registerSendCommands } from './commands/send.js';
import { registerReceiptCommands } from './commands/receipt.js';
import { registerInitCommands } from './commands/init.js';
import { registerSetupCommands } from './commands/setup.js';
import { registerGasCommands } from './commands/gas.js';
import { registerContextCommands } from './commands/context.js';
import { registerSignupCommands } from './commands/signup.js';
import { registerWebhookCommands } from './commands/webhooks.js';
import { registerOAuthClientCommands } from './commands/oauth-clients.js';
import { registerOrgCommands } from './commands/orgs.js';
import { registerErrorsCommands } from './commands/errors-catalogue.js';
import { registerKernelCommands } from './commands/kernel.js';
import { formatRootHelp } from './help-root.js';
import { IDENTITY_EXIT_CODES } from './commands/proof-verify-identity.js';

const VERSION = readVersion();

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('certen')
    .description('CERTEN Gateway CLI')
    // Was hardcoded to 0.1.0 while package.json said 0.2.0, so `certen --version` reported a
    // release that does not exist. Read it from the manifest so the two cannot drift again.
    .version(VERSION)
    // Declared so it appears in --help. It is stripped from argv before parsing (see run()), because
    // a global flag that may appear after a subcommand is not something commander models.
    .option('--json', 'Emit one JSON envelope on stdout; human output goes to stderr')
    // Also stripped from argv before parsing (see run()). Declared so it is listed in --help and --help --json.
    .option('--profile <name>', 'Run as this profile: its gateway, credential and context (default: CERTEN_PROFILE, the saved active profile, or "default")');

  registerSignupCommands(program);
  registerSetupCommands(program);
  registerInitCommands(program);
  registerGasCommands(program);
  registerContextCommands(program);
  registerChainsCommands(program);
  registerAuthCommands(program);
  registerKeysCommands(program);
  registerDoctorCommands(program);
  registerStatusCommands(program);
  registerWhoamiCommands(program);
  registerIdentityCommands(program);
  registerTransactionCommands(program);
  registerSendCommands(program);
  registerCallCommands(program);
  registerReceiptCommands(program);
  registerProofCommands(program);
  registerPendingCommands(program);
  registerGovernanceCommands(program);
  registerAgentCommands(program);
  registerPortfolioCommands(program);
  registerBillingCommands(program);
  registerCreditsCommands(program);
  registerAdminCommands(program);
  registerWebhookCommands(program);
  registerOAuthClientCommands(program);
  registerOrgCommands(program);
  registerErrorsCommands(program);
  registerKernelCommands(program);

  // Every command, not just the root. `exitOverride()` is NOT inherited by subcommands, so without
  // this walk a missing required flag on `identity create` called process.exit(1) inside commander:
  // stdout stayed empty, no envelope was ever emitted, and a usage error was indistinguishable from
  // a failed request. Every nested command has to opt in explicitly.
  applyExitOverride(program);

  // Which command is running, for the `next:` line of a failure (next-step.ts). An action's own throw is covered by this hook; commander's
  // usage errors fire BEFORE any hook, and are covered by the per-command exit callback above.
  program.hook('preAction', (_thisCommand, actionCommand) => setActiveCommand(commandPath(actionCommand as Command)));

  // Grouped by journey stage rather than alphabetically. Applied AFTER every command is
  // registered, so nothing can be missing from the listing it builds. Subcommand help is
  // untouched — see help-root.ts.
  program.configureHelp({ formatHelp: formatRootHelp });
  return program;
}

/** `['tx', 'create']` for `certen tx create`; empty for the program itself. */
function commandPath(cmd: Command): string[] {
  const path: string[] = [];
  for (let c: Command | null = cmd; c !== null && c.parent !== null; c = c.parent) path.unshift(c.name());
  return path;
}

function applyExitOverride(cmd: Command): void {
  // The callback must throw (commander falls through to process.exit when it returns). It also records WHICH command found the problem, so
  // the failure can end `next: certen <that command> --help`: CommanderError does not say, and argv is not safe to re-parse for it.
  cmd.exitOverride((err) => {
    setActiveCommand(commandPath(cmd));
    throw err;
  });
  cmd.configureOutput({ writeErr: (text) => { process.stderr.write(plain(text)); } });
  for (const sub of cmd.commands) applyExitOverride(sub as Command);
}

/**
 * Map a thrown value to an exit code, and emit the matching envelope.
 *
 * The four codes exist so an automated caller never has to parse English to decide what to do:
 * `2` means fix the invocation, `3` means the gateway was unreachable and nothing was submitted,
 * `1` means the gateway answered and said no.
 */
function handleError(err: unknown): ExitCode {
  if (err instanceof CommanderError) {
    // --help and --version are successful terminations that commander reports by throwing.
    if (err.exitCode === 0 || err.code === 'commander.helpDisplayed' || err.code === 'commander.version') {
      return EXIT.OK;
    }
    return emitFailure({
      message: err.message.replace(/^error: /, ''),
      code: 'USAGE_ERROR',
      exitCode: EXIT.USAGE,
    });
  }

  if (err instanceof CertenError) {
    // Pass the ERROR, not a copy of its fields.
    //
    // This used to flatten it into an object literal. The literal carried the same
    // values but destroyed the class identity, so a 402 reached the reporter as an
    // anonymous shape and its payment target was silently dropped — the refusal
    // printed a code and a message while the fix sat unread on the error.
    //
    // Nothing is lost by passing the instance: message, code, status and requestId
    // are all readable on it, and `isRetryable` is a getter, so the SDK's own retry
    // judgement still reaches both transports.
    return emitFailure(err);
  }

  return emitFailure(err);
}

export async function run(argv: string[]): Promise<ExitCode> {
  // `--json` is resolved before parsing so it applies to every code path, including failures that
  // happen while resolving credentials — those must be reportable in the envelope too.
  const json = argv.includes('--json');
  setJsonMode(json);
  setActiveCommand([]);
  noteWrites();
  let cleanArgv = argv.filter((a) => a !== '--json');

  // `--profile` is global like `--json`: taken out of argv here so it works before or after the subcommand. A bad one is a usage
  // error raised BEFORE anything reads a credential, and it is reported in the envelope like any other failure.
  try {
    const global = extractProfileFlag(cleanArgv);
    cleanArgv = global.argv;
    setProfileOverride(global.profile);
  } catch (err) {
    setProfileOverride(undefined);
    return handleError(err);
  }

  const program = buildProgram();

  // `certen --help --json` answers "what can this CLI do" in one call, instead of scraping help
  // text once per subcommand.
  if (json && (cleanArgv.includes('--help') || cleanArgv.includes('-h'))) {
    process.stdout.write(`${commandTree(program, VERSION)}\n`);
    return EXIT.OK;
  }

  try {
    await program.parseAsync(cleanArgv);
    flushSuccess();
    // A command that finished and printed its result may still have a verdict that is not success (`proof verify`, `keys verify`):
    // it says so with process.exitCode. The entrypoint used to assign EXIT.OK over it, so those commands exited 0 on a failed check.
    const requested = Number(process.exitCode ?? EXIT.OK);
    // `proof verify-identity` has its own exit codes (Freeze item 6: 10, 20, 30, 40 beside 0, 2 and 5); every other value is still a failure
    return ((Object.values(EXIT) as number[]).includes(requested) || IDENTITY_EXIT_CODES.includes(requested) ? requested : EXIT.FAILED) as ExitCode;
  } catch (err) {
    return handleError(err);
  }
}

/* c8 ignore start — entrypoint wiring, exercised by the conformance suite as a subprocess */
/**
 * Was this file run as the program, rather than imported by a test?
 *
 * `import.meta.url` is always the REAL path of this module — node resolves symlinks before it
 * records one. `process.argv[1]` is not: it is the path as typed. Every POSIX install of this
 * package puts a SYMLINK at `node_modules/.bin/certen` pointing into `dist/`, and `npx` is no
 * exception, so on Linux and macOS the two strings never matched and this comparison was false
 * for every real user. The CLI then did nothing at all: no parse, no request, no output, exit 0.
 * "It seems to run and prints nothing" is exactly what a silent `if` at the bottom of a binary
 * looks like from outside.
 *
 * Windows hid it, which is why it shipped. npm writes a `.cmd` shim there instead of a symlink,
 * and the shim invokes node on the real path — so argv[1] arrived already resolved and the guard
 * passed. Every test hid it too: they all spawn `node dist/index.js` directly, never through the
 * installed bin, which is the only path with a symlink in it.
 *
 * Resolving argv[1] the way node already resolved `import.meta.url` is what makes the two
 * comparable. `realpathSync` throws on a path that does not exist, and a path that does not
 * exist is not this module either way, so the fallback is the unresolved string rather than a
 * crash in the first statement the binary runs.
 */
function isMainModule(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  let resolved = argv1;
  try {
    resolved = realpathSync(argv1);
  } catch {
    // Ignored: see above — the comparison below reaches the same answer without throwing.
  }
  return import.meta.url === pathToFileURL(resolved).href;
}

if (isMainModule()) {
  run(process.argv).then((code) => {
    process.exitCode = code;
  });
}
/* c8 ignore stop */
