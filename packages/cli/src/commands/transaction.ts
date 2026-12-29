import { Command, Option } from 'commander';
import { checkIntentSigning, inspectSigningData, estimateFee, type IdentityResponse } from '@certen.io/sdk';
import { readFileSync } from 'node:fs';
import { CertenClient, chainInfo, describeKernelEnd, intentOutcome, type ReceiptRequest } from '@certen.io/sdk';
import { keepSigned } from '../receipt-flow.js';
import { getApiKey, getApiUrl } from '../config.js';
import { printOutput, hint, human, isJsonMode } from '../output.js';
import { printTransaction } from '../destination.js';
import { confirmBeforeSigning, contextValues } from '../card.js';
import { commandPrompter } from '../prompt.js';
import { resolveSigner } from '../signer.js';
import { assertChain } from '../chains.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { given } from '../given.js';
import { resolveWait, parseWaitBudget, waitForTransaction, exitForEnd, TX_WAIT } from '../wait.js';
import { assertFundedForValue } from '../funding-guard.js';
import { resolveContext, requireIdentity, requireChain, echoFromContext, sourceLabel } from '../context.js';
import { resolveCommandIdentity, abstractAccountFor, noAbstractAccount } from '../command-context.js';
import { resolveIdentityRef } from '../identity-ref.js';
import {
  AUTHORITY_HELP, EXPIRES_IN_HELP, HEADER_FIELDS_HELP, collect, parseAuthorityFlags, parseExpiresIn,
  withOutcomeFields, emitOutcomeHints,
} from '../header-flags.js';

async function getClient(): Promise<CertenClient> {
  return new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });
}

/** Whether the gateway returned something to sign at all. The hash that is signed is never read from here: it is the one that the check recomputes. */
function hasSigningData(result: unknown): boolean {
  const sd = (result as { signing_data?: { hash_to_sign?: string; data_for_signature?: string } }).signing_data;
  return Boolean(sd?.hash_to_sign ?? sd?.data_for_signature);
}

/** Whom the payment is for, as JSON or a file with it. What it must hold is the SDK's rule and the gateway's. */
function subjectFlag(v: string): { adi: string; type: 'agent' | 'merchant' | 'client' } {
  let subject: unknown;
  try { subject = JSON.parse(v.startsWith('@') ? readFileSync(v.slice(1), 'utf8') : v); } catch (err) {
    throw new UsageError(`--subject is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, 'INVALID_SUBJECT_JSON');
  }
  if (typeof subject !== 'object' || subject === null || Array.isArray(subject)) throw new UsageError('--subject is an object with adi and type', 'INVALID_SUBJECT_JSON');
  return subject as { adi: string; type: 'agent' | 'merchant' | 'client' };
}

function intentIdOf(result: unknown): string | undefined {
  const r = result as { intent_id?: string; intentId?: string };
  return r.intent_id ?? r.intentId;
}

/**
 * Name the next command once an intent has settled.
 *
 * The proof is what the intent was FOR — it is the artifact handed to a counterparty — and until
 * now nothing in the CLI ever mentioned it. `certen proof` arrives in Phase 3; the hint points at
 * it either way, because the sequence is the thing worth teaching and the command is imminent.
 */
function emitTerminalHints(result: Record<string, unknown>, intentId: string): void {
  if (isJsonMode()) return;
  const o = intentOutcome(result as { status?: unknown; reason_code?: unknown });
  const proofId = result.proof_id as string | undefined;

  const end = describeKernelEnd(result);
  if (end && o.outcome !== 'failed') {
    human('');
    human(`  Intent ${intentId} is ${o.status}. ${end}`);
    hint('');
    hint(`Next: certen proof verify ${intentId}`);
    return;
  }

  if (o.outcome === 'completed') {
    human('');
    human(`  Intent ${intentId} is ${o.status}.`);
    hint('');
    hint(proofId
      ? `Next: certen proof get ${proofId}`
      : `Next: certen proof get ${intentId}`);
    return;
  }

  if (o.outcome === 'completed_unproven') {
    human('');
    human(`  Intent ${intentId} executed, but its proof can never be produced (${o.reason}). Billed gas only, fee waived.`);
    hint('');
    hint('There is no proof to fetch or verify for this intent.');
    return;
  }

  if (o.outcome === 'executed') {
    hint('');
    hint(`Executed on its chain; the proof bundle is still being produced. Follow it with: certen tx status ${intentId} --wait`);
    return;
  }

  if (o.outcome !== 'failed') {
    hint('');
    hint(`Still ${o.status || 'unknown'}. Follow it with: certen tx status ${intentId} --wait`);
  }
}

/** The heading `tx create --help` puts plumbing options under. */
const ADVANCED_OPTIONS = 'Advanced options (key pages, contract addresses, another source chain):';

export function registerTransactionCommands(program: Command): void {
  const tx = program.command('tx').description('Transaction lifecycle');

  tx
    .command('create')
    .description('Open a transaction intent (returns signing_data — you sign it, then `tx sign`)')
    // The API takes an `intent` object, not flat to/amount/type fields. The flags below build the simple
    // native-transfer shape; `--intent` takes a JSON file or literal for multi-leg and contract-call
    // intents, which have no sensible flag representation.
    .option('--identity <ref>', 'Identity: UUID, ADI URL or name (default: your context, see `certen context`)')
    .option('--intent <json>', 'Intent as JSON, or @path/to/intent.json. Overrides the flags below.')
    // The plumbing options are listed under their own heading (commander's help groups), not hidden or removed: they work as they always
    // did, and a person typing `tx create --help` for the first time meets the flags a transfer needs before the ones a key page needs.
    .addOption(new Option('--from-chain <chain>', 'Source chain').default('accumulate').helpGroup(ADVANCED_OPTIONS))
    .option('--to-chain <chain>', 'Destination chain, e.g. ethereum-sepolia (default: your context)')
    .option('--from <address>', "Source address (default: the identity's abstract account on --to-chain)")
    .option('--to <address>', 'Destination address')
    // WHOLE units, not base units. "1" is one ETH. This said "base units (wei)"
    // until 2026-08-11 — the inverse, and inverted in the dangerous direction:
    // someone passing "1" to mean one wei moves a whole ETH, which on a funded
    // account succeeds silently.
    .option('--amount <amount>', 'Amount in whole units — "1" = 1 ETH, "0.5" = half. Pass as a string')
    .option('--token <symbol>', 'Token symbol')
    .addOption(new Option('--contract-address <addr...>', 'Contract addresses this intent touches').helpGroup(ADVANCED_OPTIONS))
    .addOption(new Option('--signer-key-page <url>', 'Which key page signs, e.g. acc://org.acme/book/2').helpGroup(ADVANCED_OPTIONS))
    .addOption(new Option('--signer-public-key <hex>', 'Which seat on the page signs (64 hex)').helpGroup(ADVANCED_OPTIONS))
    // Validated here so a typo is caught before a request goes out, rather than surfacing from the
    // proof service later with no obvious connection to the flag that caused it.
    .addOption(
      new Option(
        '--proof-class <class>',
        'When the proof runs: on_demand starts now (the cycle takes minutes); on_cadence batches it (cheaper)',
      ).choices(['on_demand', 'on_cadence']),
    )
    .addOption(new Option('--execution <how>', 'kernel: pay from the identity\'s kernel account (--from then names it, if there are several). Legs on several chains in order: '
      + 'give --intent with executionMode sequential (rollbackPolicy stop or continue_on_failure); the order is signed and serviced, not enforced').choices(['kernel']))
    .option('--subject <json|@file>', 'Kernel payment: whom it is for, {"adi":"acc://agent-7.acme","type":"agent"}. Needs grantRef in --intent (mandateRef, policyHash and exceptionRequested go there too)')
    .option('--idempotency-key <key>', 'Idempotency key (one is generated if omitted)')
    .option('--sign-with <key>', 'Local key: sign the returned hash and submit it in one step')
    .option('--wait', 'Wait for the proof cycle to reach a terminal state (default off with --json)')
    .option('--no-wait', 'Return as soon as the signature is submitted')
    .option('--timeout <duration>', `How long to wait (90s, 6m, 1h; a bare number is minutes. Default ${TX_WAIT.timeoutMin}m)`)
    .option('--poll-interval <interval>', `How often to check (2s, 1m; a bare number is seconds. Default ${TX_WAIT.intervalSec}s)`)
    .option('--force', 'Submit even if the abstract account has no gas to execute with')
    .option('--yes', 'Say yes to the confirmation in advance (it is only asked at a terminal, with --sign-with). The check of what is signed is never skipped')
    .option('--authority <acc-url>', AUTHORITY_HELP, collect)
    .option('--expires-in <duration>', EXPIRES_IN_HELP)
    .addHelpText('after', HEADER_FIELDS_HELP)
    .action(async (opts) => {
      // Flag checks that need no network come first, as in `certen call`.
      const subject = opts.subject ? subjectFlag(opts.subject) : undefined;
      const additionalAuthorities = parseAuthorityFlags(opts.authority);
      parseExpiresIn(opts.expiresIn); // validated now, measured just before the intent is opened

      // The context, locally: which identity, and (when the intent is built from flags) which chain. An `--intent` names its own
      // chains, so the context chain is not consulted for it. This moves value, so a chain that is not a known testnet is refused as
      // a default (context.ts). A signing key is deliberately NOT defaulted: leaving `--sign-with` out of `tx create` is a
      // supported mode (open the intent, return signing data for an external signer), and signing there on a guess would start
      // signing for people who rely on it.
      const ctx = resolveContext(
        { identity: opts.identity, chain: opts.toChain },
        { valueMoving: true, fields: opts.intent ? ['identity'] : ['identity', 'chain'] },
      );
      requireIdentity(ctx);
      const chainFrom = opts.intent ? undefined : ctx.chain;
      const toChain: string | undefined = opts.intent ? opts.toChain : chainFrom?.value;

      // Chains are checked before the signer is unlocked, so a typo costs a message rather than a
      // passphrase prompt followed by a gateway rejection.
      if (toChain) assertChain(toChain, chainFrom ? sourceLabel(chainFrom, '--to-chain') : '--to-chain');
      // `--from-chain` defaults to `accumulate`, which is not an EVM chain and is not in the
      // supported set; only validate it when the caller named an EVM chain explicitly.
      if (opts.fromChain && opts.fromChain !== 'accumulate') assertChain(opts.fromChain, '--from-chain');

      if (!opts.intent) {
        // Several linked chains and none chosen is a question that lists them, not a missing flag.
        if (!toChain && ctx.candidates.chain.length > 1 && opts.to && opts.amount) requireChain(ctx, '--to-chain');
        // `--from` is no longer on this list: it is derived from the identity when not given, exactly as `certen call` does.
        const missing = [
          !toChain && '--to-chain',
          !opts.to && '--to',
          !opts.amount && '--amount',
        ].filter(Boolean);

        if (missing.length > 0) {
          throw new UsageError(
            `A simple transfer needs ${missing.join(', ')}. `
            + 'Give --to-chain, --to and --amount (--identity, --to-chain and --from come from your context when left out: certen context), '
            + 'or pass --intent for a multi-leg or contract-call intent.',
            'INCOMPLETE_INTENT',
          );
        }
      }

      const wait = resolveWait();
      const budget = parseWaitBudget(opts.timeout, opts.pollInterval, TX_WAIT);
      const client = await getClient();

      // The identity as a UUID, however it was named. Echoed (unless typed) once it resolves.
      const who = await resolveCommandIdentity(ctx, client, 'id');
      echoFromContext('chain', chainFrom);

      // Deriving `--from` needs the identity. The one read also carries what the funding guard and the signing summary need (the
      // per-chain balances and the ADI), so none of them reads it again. With an explicit `--from` or an `--intent` nothing here
      // needs the identity, and no read is made, exactly as before.
      let identityRead: IdentityResponse | undefined;
      let fromAddress: string | undefined = opts.from;
      // A kernel account is not among an identity's abstract accounts; the gateway knows the one that can pay, and the card shows it.
      const kernel = opts.execution === 'kernel';
      if (!opts.intent && !fromAddress && !kernel) {
        identityRead = await client.identity.get(who.id!, { include: ['balances'] });
        fromAddress = abstractAccountFor(identityRead, toChain!);
        if (!fromAddress) {
          // Naming the fix precisely: the identity exists, it simply has no such account on this chain.
          const no = await noAbstractAccount(client, identityRead, toChain!,
            `Identity ${identityRead.adi_url} has no abstract account on ${toChain}, so it has no msg.sender there.`,
            (kernel) => ({
              message: `Identity ${identityRead!.adi_url} pays from its kernel account ${kernel} on ${toChain}. Add --execution kernel to the same command.`,
              next: 'certen tx create --help',
            }));
          throw new CliError(no.message, 'NO_ABSTRACT_ACCOUNT', EXIT.FAILED, false, undefined, no.next);
        }
        hint(`using from ${fromAddress} (derived: the abstract account of ${identityRead.adi_url} on ${toChain})`);
      }

      // Resolve (and unlock) the signer BEFORE opening the intent. Prompting for a passphrase
      // after the intent exists would leave an unsigned intent behind every time someone
      // mistypes it or hits Ctrl-C at the prompt.
      const signer = opts.signWith ? await resolveSigner(opts.signWith) : null;

      let intent: Record<string, unknown>;
      if (opts.intent) {
        const raw = opts.intent.startsWith('@')
          ? readFileSync(opts.intent.slice(1), 'utf8')
          : opts.intent;
        try {
          intent = JSON.parse(raw);
        } catch (err) {
          const where = opts.intent.startsWith('@') ? opts.intent.slice(1) : '--intent';
          throw new UsageError(
            `${where} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
            'INVALID_INTENT_JSON',
          );
        }
      } else if (kernel) {
        if (opts.fromChain && opts.fromChain !== 'accumulate' && opts.fromChain !== toChain) {
          throw new UsageError('A kernel account pays on its own chain: leave --from-chain out.', 'INCOMPLETE_INTENT');
        }
        // As a leg: there an amount is in whole units, as --amount is.
        intent = { legs: [{ chain: toChain, ...(fromAddress ? { fromAddress } : {}), toAddress: opts.to, amount: String(opts.amount), ...(opts.token ? { tokenSymbol: opts.token } : {}) }] };
      } else {
        // The gateway rejects a native transfer without `fromAddress` ("Native transfer intent is missing required
        // field(s): fromAddress"), which is why it is derived above when not given, rather than left for the gateway to refuse in
        // the API's field names. Everything required was checked before the network was touched.
        intent = {
          fromChain: opts.fromChain,
          toChain,
          fromAddress,
          toAddress: opts.to,
          amount: String(opts.amount),
          tokenSymbol: opts.token,
        };
      }

      // Checked after the intent is assembled and BEFORE it is opened: an intent that cannot
      // execute should never exist. See funding-guard.ts for why this only ever refuses on a
      // positively observed zero.
      const executionChain = (intent.toChain ?? intent.to_chain ?? toChain) as string | undefined;
      // The identity read above, when there is one, already carries the balances: no second read of the same numbers.
      // It knows abstract accounts only, so a kernel account is not judged by it.
      if (!kernel) await assertFundedForValue(client, who.id!, executionChain, intent, Boolean(opts.force), identityRead?.balances);

      // One deadline for the request and for the check of what comes back: computed twice, the two differ as soon as a second has passed.
      const expiresAt = parseExpiresIn(opts.expiresIn);

      const result = await client.transaction.create({
        identityId: who.id!,
        execution: opts.execution,
        intent,
        contractAddresses: opts.contractAddress,
        signerKeyPage: opts.signerKeyPage,
        proofClass: opts.proofClass,
        signerPublicKey: opts.signerPublicKey ?? signer?.publicKey,
        // The deadline is computed after the signer prompt and the funding check, so none of that time comes out of it.
        ...given({ subject, additionalAuthorities, expiresAt, idempotencyKey: opts.idempotencyKey }),
      });

      if (!signer) {
        printOutput(result as unknown as Record<string, unknown>);
        return;
      }

      const intentId = intentIdOf(result);
      const signingData = (result as unknown as { signing_data?: unknown }).signing_data;
      if (!hasSigningData(result) || !intentId) {
        // Provider mode (the gateway holds a key) returns no signing data. Printing the intent and
        // stopping is honest; pretending we signed something we never saw is not.
        printOutput(result as unknown as Record<string, unknown>);
        // Not a usage error: the invocation was well-formed and the gateway accepted it. The
        // intent exists. This is an operation that could not be completed the way it was asked
        // for, which is exactly what exit 1 means.
        throw new CliError(
          'Intent opened but returned no hash to sign — this gateway is in provider mode for that '
          + 'identity, so --sign-with does not apply. The intent above was created.',
          'NO_SIGNING_DATA',
          EXIT.FAILED,
        );
      }

      // Rebuild the transaction the gateway returned, recompute every hash and match it to THIS request before a signature exists.
      // A mismatch, or no transaction to rebuild, ends the command here with nothing signed.
      const adiUrl = typeof intent.adiUrl === 'string' && intent.adiUrl
        ? intent.adiUrl
        : (identityRead?.adi_url ?? (await client.identity.get(who.id!)).adi_url);
      const summary = await checkIntentSigning(signingData, {
        intentId,
        adiUrl,
        intent,
        subject,
        signerPublicKey: signer.publicKey,
        signerKeyPage: opts.signerKeyPage,
        additionalAuthorities,
        expiresAt,
        ...(kernel ? { execution: 'kernel' as const } : {}),
      });
      for (const w of result.warnings ?? []) hint(`  note: ${w.message}`);

      // A person reads what was rebuilt, and says yes, before the signature. Piped, or with --yes or --json, the card is shown and it goes on.
      const prompter = commandPrompter();
      const asked = (kernel && !opts.intent ? (intent.legs as Record<string, unknown>[])[0] : intent) as { toAddress?: unknown; amount?: unknown; tokenSymbol?: unknown };
      await confirmBeforeSigning({
        headline: asked.toAddress !== undefined && asked.amount !== undefined
          ? `Send ${String(asked.amount)} ${String(asked.tokenSymbol ?? '')} on ${executionChain ?? 'the destination chain'}`.replace(/ +/g, ' ')
          : 'Open and sign this intent',
        rows: [
          ...(typeof asked.toAddress === 'string' ? [['to', asked.toAddress] as [string, string]] : []),
          ...(fromAddress ? [['from', fromAddress] as [string, string]] : []),
        ],
        chain: executionChain,
        fee: !opts.yes && !isJsonMode() && prompter.interactive && executionChain ? await estimateFee(client, executionChain) : undefined,
        summary,
        keyName: opts.signWith,
        fromContext: contextValues([
          { field: 'identity', resolved: ctx.identity, shown: adiUrl },
          ...(chainFrom ? [{ field: 'chain' as const, resolved: chainFrom, shown: executionChain ?? chainFrom.value }] : []),
        ]),
      }, { yes: opts.yes, intentId });

      // What a file with an intent asks for is not told in one line: its receipt is tied by the hash alone.
      const request: ReceiptRequest | null = opts.intent ? null : {
        kind: 'transfer', chain: String(toChain), chain_id: chainInfo(String(toChain))?.chainId ?? null, identity_id: who.id!, adi_url: adiUrl, from: fromAddress ?? null, to: opts.to,
        amount: String(opts.amount), asset: opts.token ?? null, contract_call: null,
      };
      const keep = (status: 'signing_required' | 'submitted'): void => {
        if (kernel) keepSigned({ intentId, gateway: getApiUrl(), request, signedWith: { key: opts.signWith!, public_key_hash: signer.publicKeyHash }, signedTransaction: summary.hashes.transaction }, status);
      };
      const signature = signer.sign(summary.hashes.toSign);
      keep('signing_required');
      const signed = await client.transaction.submitSignature(intentId, { signature, publicKey: signer.publicKey });
      keep('submitted');

      if (!wait) {
        printOutput(signed as unknown as Record<string, unknown>);
        hint('');
        hint(`The proof cycle runs now (it takes minutes, not seconds). Check with: certen tx status ${intentId}`);
        return;
      }

      const final = await waitForTransaction(client, intentId, budget);
      process.exitCode = exitForEnd(final, summary.hashes.transaction);
      printTransaction(final);
      emitTerminalHints(final, intentId);
    });

  tx
    .command('sign <id>')
    .description('Submit a signature for a transaction')
    .option('--sign-with <key>', 'Refused: a bare hash is never signed (use tx create --sign-with)')
    .option('--hash <hex>', 'Refused: a bare hash is never signed')
    .option('--signature <sig>', 'Signature (hex) — for an HSM or air-gapped signer, made after `tx inspect`')
    .option('--public-key <key>', 'Public key (hex), required with --signature')
    .action(async (id: string, opts) => {
      // --signature/--public-key were required options, so there was no way to sign from the CLI
      // itself. They are now optional and --sign-with is the alternative; supplying neither is
      // still an error, just a more useful one.
      let signature: string;
      let publicKey: string;

      if (opts.signWith && opts.signature) {
        throw new UsageError('Pass either --sign-with or --signature, not both.', 'CONFLICTING_SIGNING_FLAGS');
      }
      if (opts.signWith || opts.hash) {
        // Signing a hash someone typed in cannot be checked against anything. `tx create --sign-with` opens the intent and signs it in
        // one step, after rebuilding and matching it; `tx inspect` shows what a hash_to_sign would authorise before you sign it elsewhere.
        throw new UsageError(
          'Refusing to sign a bare hash. Use `tx create --sign-with <key>`, which rebuilds the transaction, checks it against your request and '
          + 'shows it before signing; or run `tx inspect <id>`, then pass --signature and --public-key. There is no option to sign blind.',
          'BLIND_SIGNING_REFUSED',
        );
      } else {
        if (!opts.signature || !opts.publicKey) {
          throw new UsageError(
            'Provide --sign-with <key> --hash <hex>, or both --signature and --public-key.',
            'MISSING_SIGNATURE',
          );
        }
        signature = opts.signature;
        publicKey = opts.publicKey;
      }

      const client = await getClient();
      const result = await client.transaction.submitSignature(id, { signature, publicKey });
      printOutput(result as unknown as Record<string, unknown>);
    });

  tx
    .command('inspect <id>')
    .description('Rebuild what an open intent asks to be signed, check every hash, and show what a signature would authorise. Signs nothing.')
    .option('--intent <json|@file>', 'The intent as you sent it: with it, the transaction is also matched to your request')
    .option('--subject <json|@file>', 'The subject as you sent it, when you sent one (with --intent)')
    .option('--identity <ref>', 'The identity the intent belongs to: UUID, ADI URL or name (with --intent, to learn its ADI)')
    .option('--signer-public-key <hex>', 'The key that will sign: the signature metadata must name it')
    .action(async (id: string, opts) => {
      const client = await getClient();
      const intent = await client.transaction.get(id);
      const sd = (intent as unknown as { signing_data?: unknown }).signing_data;
      if (!sd) {
        throw new CliError(
          `Intent ${id} carries no signing data (status ${String((intent as { status?: unknown }).status)}): there is nothing to sign.`,
          'NO_SIGNING_DATA',
          EXIT.FAILED,
        );
      }
      let summary;
      if (opts.intent) {
        const raw = opts.intent.startsWith('@') ? readFileSync(opts.intent.slice(1), 'utf8') : opts.intent;
        let asked: Record<string, unknown>;
        try { asked = JSON.parse(raw); } catch (err) {
          throw new UsageError(`--intent is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, 'INVALID_INTENT_JSON');
        }
        const adiUrl = typeof asked.adiUrl === 'string' && asked.adiUrl
          ? asked.adiUrl
          : opts.identity ? ((await resolveIdentityRef(opts.identity, { client, need: 'adi' })).adi_url ?? '') : '';
        summary = await checkIntentSigning(sd, { intentId: id, adiUrl, intent: asked, ...(opts.subject ? { subject: subjectFlag(opts.subject) } : {}), ...((sd as { kernel?: unknown }).kernel ? { execution: 'kernel' as const } : {}), ...(opts.signerPublicKey ? { signerPublicKey: opts.signerPublicKey } : {}) });
      } else {
        summary = await inspectSigningData(sd, { signerPublicKey: opts.signerPublicKey });
      }
      printOutput({ intent_id: id, matched_to_request: Boolean(opts.intent), signing: summary } as unknown as Record<string, unknown>);
      hint(summary.text);
      if (!opts.intent) hint('Every hash was recomputed and agrees. Without --intent this cannot say whether it is what you meant: read the lines above.');
    });

  tx
    .command('status <id>')
    .description('Get transaction status, optionally waiting for it to settle')
    // `status` defaults to a single read in BOTH modes — unlike `create`. Asking "what is it now"
    // and asking "tell me when it is done" are different questions, and a status command that
    // silently blocked for seven minutes would be the wrong answer to the first one.
    .option('--wait', 'Poll until the intent reaches a terminal state')
    .option('--timeout <duration>', `How long to wait with --wait (90s, 6m, 1h; a bare number is minutes. Default ${TX_WAIT.timeoutMin}m)`)
    .option('--poll-interval <interval>', `How often to check (2s, 1m; a bare number is seconds. Default ${TX_WAIT.intervalSec}s)`)
    .action(async (id: string, opts: { wait?: boolean; timeout?: string; pollInterval?: string }) => {
      const budget = parseWaitBudget(opts.timeout, opts.pollInterval, TX_WAIT);
      const client = await getClient();

      if (!opts.wait) {
        // reason_code, completion_basis, expires_at and additional_authorities are always present
        // in the output (null when unset), so a script need not probe for them.
        const result = withOutcomeFields(await client.transaction.get(id) as unknown as Record<string, unknown>);
        printTransaction(result);
        emitOutcomeHints(result);
        emitTerminalHints(result, id);
        return;
      }

      const final = withOutcomeFields(await waitForTransaction(client, id, budget));
      process.exitCode = exitForEnd(final);
      printTransaction(final);
      emitOutcomeHints(final);
      emitTerminalHints(final, id);
    });

  tx
    .command('list')
    .description('List transactions')
    .option('--limit <n>', 'Max results', parseInt)
    .option('--offset <n>', 'Offset', parseInt)
    // Paging by hand is the kind of arithmetic a CLI should absorb. Without this, answering "how
    // many intents failed this month" from the terminal meant a loop incrementing --offset and
    // knowing when to stop — and getting that wrong reads as "there were none".
    .option('--all', 'Fetch every page, not just the first')
    .action(async (opts) => {
      const client = await getClient();

      if (opts.all) {
        if (opts.offset !== undefined) {
          throw new UsageError(
            '--all starts from the beginning, so --offset has no meaning with it. Use one or the other.',
            'CONFLICTING_PAGING_FLAGS',
          );
        }
        const transactions = [];
        // --limit is the PAGE size here, not a cap: the whole point of --all is that the caller
        // stops thinking about page boundaries.
        for await (const tx of client.transaction.listAll(opts.limit ?? 100)) transactions.push(tx);
        printOutput({ transactions } as unknown as Record<string, unknown>);
        return;
      }

      const result = await client.transaction.list({
        limit: opts.limit,
        offset: opts.offset,
      });
      printOutput(result as unknown as Record<string, unknown>);
    });
}
