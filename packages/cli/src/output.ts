import {
  CertenError,
  CertenPaymentRequiredError,
  CertenHeaderAuthorityNotExecutableError,
  HEADER_AUTHORITY_NOT_EXECUTABLE,
  HEADER_FIELD_ERROR_CODES,
  CALL_EFFECT_ERROR_CODES,
  askFirst,
  onWriteLeft,
  type SentWrite,
} from '@certen.io/sdk';
import { getOutputFormat } from './config.js';
import { CliError, EXIT, type ExitCode } from './errors.js';
import { nextStepFor } from './next-step.js';
import { plain, plainLine } from './screen.js';

/**
 * Two output modes with different audiences and different guarantees.
 *
 * Table mode is for humans and is NOT a contract — column widths and wording may change.
 *
 * JSON mode is a machine contract: exactly one envelope object on stdout and nothing else, every
 * human-facing line on stderr, and an exit code that says which kind of failure occurred. See
 * docs/CLI-CONTRACT.md. The single-object guarantee is why payloads are buffered rather than
 * printed as they arrive: a command that prints twice would otherwise emit two top-level objects
 * and break every streaming JSON parser pointed at it.
 */

let jsonMode = false;
/** Payloads collected in JSON mode, flushed as one envelope when the command finishes. */
let collected: unknown[] = [];
let flushed = false;

/** What has left in this run, or may have, from every client that the command made. */
let sentWrites: SentWrite[] = [];
let stopNoting: (() => void) | undefined;
/** Called once at the start of a run. */
export function noteWrites(): void {
  stopNoting?.();
  sentWrites = [];
  stopNoting = onWriteLeft((w) => { sentWrites.push(w); });
}

export function setJsonMode(on: boolean): void {
  jsonMode = on;
}

export function isJsonMode(): boolean {
  return jsonMode;
}

/** Test seam: reset module state between cases. */
export function resetOutput(): void {
  jsonMode = false;
  collected = [];
  flushed = false;
}

/**
 * Print a result. In JSON mode this buffers; call `flushSuccess()` once the command completes.
 */
export function printOutput(
  data: Record<string, unknown>[] | Record<string, unknown>,
  opts?: {
    forceJson?: boolean;
    /**
     * Emit for machines only, and print nothing in table mode.
     *
     * For a command that renders its own readable summary. Without this the payload and the summary
     * both reach a person, so every figure appears twice — and any long or nested field (a payment
     * URI, a credit object) lands in the middle of the instructions someone is trying to follow.
     */
    machineOnly?: boolean;
  },
): void {
  if (jsonMode) {
    collected.push(data);
    return;
  }

  const format = opts?.forceJson ? 'json' : getOutputFormat();
  if (format === 'json') {
    console.log(plain(JSON.stringify(data, null, 2)));
    return;
  }

  if (opts?.machineOnly) return;
  printTable(data);
}

/**
 * A human-facing note — "API key saved", "(no keys)".
 *
 * In JSON mode this goes to stderr, because stdout is reserved for the single envelope. In table
 * mode it is ordinary output and goes to stdout.
 */
/** A text is ONE line, whatever a gateway or a file put into it, so that it cannot begin another. A text of our own with several lines is given as a list. */
export function human(message: string | readonly string[]): void {
  const said = typeof message === 'string' ? plainLine(message) : message.map(plainLine).join('\n');
  if (jsonMode) console.error(said);
  else console.log(said);
}

/** A hint or warning. Always stderr — it is never the result of the command. */
export function hint(message: string | readonly string[]): void {
  console.error(typeof message === 'string' ? plainLine(message) : message.map(plainLine).join('\n'));
}

/**
 * `"12.340000"` -> `"$12.34"`, and `"-72.355716"` -> `"-$72.36"`.
 *
 * One implementation, here, because there were two. `billing.ts` handled a leading minus and
 * `whoami.ts` did not, so the same drawn-down account rendered `-$72.35` in one command and the
 * malformed `$-72.35` in the other. A money formatter is exactly the kind of four-line helper that
 * gets copied rather than imported, and exactly the kind where the copy is wrong in the case nobody
 * had yet.
 *
 * Works on the STRING. The gateway sends fixed-point decimal strings, and parsing money into a
 * float to format it reintroduces the representation error those strings exist to avoid. The cents
 * are rounded half-up from the remaining digits rather than truncated, so a balance of
 * `-72.355716` reads `-$72.36` — a displayed figure should never flatter the account by a cent.
 */
export function usd(amount: string | number): string {
  const raw = String(amount);
  const negative = raw.trimStart().startsWith('-');
  const [whole, frac = ''] = raw.replace('-', '').split('.');

  // Round on the digit AFTER the cents, carrying into the whole part when it overflows.
  const cents = Number((frac + '000').slice(0, 3));
  let dollars = BigInt(whole || '0');
  let rounded = Math.round(cents / 10);
  if (rounded === 100) { dollars += 1n; rounded = 0; }

  // A residue too small to show is not a debt. `-0.004` rounding to `-$0.00` would be the only
  // place in the CLI where zero has a sign.
  const sign = negative && (dollars !== 0n || rounded !== 0) ? '-' : '';
  return `${sign}$${dollars}.${String(rounded).padStart(2, '0')}`;
}

/**
 * Emit the success envelope. No-op outside JSON mode, and safe to call more than once.
 *
 * A command that produced no payload still emits `{"ok":true,"data":null}` rather than nothing, so
 * a caller can always parse stdout instead of special-casing empty output.
 */
export function flushSuccess(): void {
  if (!jsonMode || flushed) return;
  flushed = true;
  const data = collected.length === 0 ? null : collected.length === 1 ? collected[0] : collected;
  process.stdout.write(`${plain(JSON.stringify({ ok: true, data }))}\n`);
}

interface ErrorLike {
  message?: string;
  code?: string;
  status?: number;
  requestId?: string;
  isRetryable?: boolean;
  exitCode?: number;
  details?: Record<string, unknown>;
}

/**
 * Emit the failure envelope (JSON mode) or a human error line (table mode), and return the exit code.
 *
 * `retryable` is taken from the SDK's own `CertenError.isRetryable` wherever the error came from the
 * gateway, so the CLI and the SDK hand an automated caller the identical retry decision. That
 * equivalence is the property worth having: a script can switch transports without re-deriving which
 * failures are worth another attempt.
 */
export function emitFailure(err: unknown): ExitCode {
  // One run is one thing: once a signature or a write of it may have left, what fails after it is not "nothing was submitted" and not worth a repeat,
  // whichever request it was. The rule is the SDK's (send-state.ts), for its own errors and for those that are made here.
  if (err instanceof CertenError) err.followsSending(sentWrites);
  const sent = err instanceof CertenError ? err.sent ?? [] : sentWrites;
  const e = (err ?? {}) as ErrorLike;
  const message = e.message ?? String(err);
  const code = e.code ?? 'UNKNOWN_ERROR';
  const inviting = (e instanceof CliError ? e.retryable : Boolean(e.isRetryable)) || resolveExitCode(e) === EXIT.UNREACHABLE;
  const open = sent.length > 0 && (inviting || code === 'UNKNOWN_ERROR' || (err instanceof CertenError && err.outcomeUnknown));
  const retryable = open ? false : e instanceof CliError ? e.retryable : Boolean(e.isRetryable);
  const resolved = resolveExitCode(e);
  const exitCode = open && resolved === EXIT.UNREACHABLE ? EXIT.FAILED : resolved;
  // Exactly one command to run next, for every failure (next-step.ts says where it comes from). Never taken from gateway text.
  const next = nextStepFor(err, undefined, open ? sent : undefined);

  // A refusal for lack of funds is the one failure that carries its own fix, so it
  // is rendered rather than reduced to a code and a message. The developer is
  // already in a terminal; the next command belongs there, not in documentation.
  const payment = err instanceof CertenPaymentRequiredError ? err : null;

  // The other refusal that carries its remedy: header authorities are refused by design, and
  // retrying cannot help. Keyed on the code as well as the class, so an error that lost its class
  // on the way here still gets the guidance.
  const guidance = err instanceof CertenHeaderAuthorityNotExecutableError
    ? err.guidance
    : code === HEADER_AUTHORITY_NOT_EXECUTABLE
      ? new CertenHeaderAuthorityNotExecutableError(message, e.status ?? 422, code).guidance
      // A write that may have been done: how to find out, instead of sending it again.
      : err instanceof CertenError ? err.guidance : open ? askFirst(sent) : undefined;

  if (jsonMode) {
    flushed = true;
    process.stdout.write(
      `${plain(JSON.stringify({
        ok: false,
        error: {
          code,
          message,
          retryable,
          // Additive, and always present: the one command that moves forward from here. A consumer that ignores unknown keys is unaffected.
          next,
          ...(e.status !== undefined ? { status: e.status } : {}),
          ...(e.requestId ? { requestId: e.requestId } : {}),
          // A failure that still produced a result carries it, rather than throwing the result
          // away in order to signal the failure. See CliError.details.
          ...(e.details ? { details: e.details } : {}),
          ...(guidance ? { guidance } : {}),
          // What had left before this error, with the ids to ask for it by.
          ...(sent.length > 0 ? { sent } : {}),
          // Additive: a consumer that ignores unknown keys is unaffected, and one
          // that wants to settle automatically no longer has to parse prose.
          ...(payment
            ? {
              shortfall_usd: payment.shortfallUsd,
              quote_id: payment.quoteId,
              resolve: payment.resolution,
            }
            : {}),
        },
      }))}\n`,
    );
  } else {
    // Only a message of this program has lines of its own. One of a gateway, a library or a file is one line, so that it cannot write another.
    const said = e instanceof CliError && e.hasLines ? plain(message) : plainLine(message);
    console.error(code === 'UNKNOWN_ERROR' ? `Error: ${said}` : `Error [${plainLine(code)}]: ${said}`);
    if (payment) emitPaymentFix(payment);
    if (guidance) {
      console.error('');
      console.error(`  ${plain(guidance)}`);
      if (code === HEADER_AUTHORITY_NOT_EXECUTABLE) console.error('  Nothing was opened, signed or charged.');
    }
    // The LAST line, whatever else was said above it: the thing to type.
    console.error(`  next: ${plainLine(next)}`);
  }

  return exitCode;
}

/**
 * Print the way out of a 402.
 *
 * All on stderr: it is guidance, not the result of the command, and a caller
 * piping stdout must still get clean output (or, in JSON mode, exactly one
 * envelope). The closing line matters as much as the address — a developer whose
 * request was refused needs to know nothing was charged and nothing started.
 */
function emitPaymentFix(payment: CertenPaymentRequiredError): void {
  console.error('');
  console.error(plainLine(`  ${payment.summary}`));

  const r = payment.resolution;
  if (r) {
    console.error('');
    console.error(plainLine(`  Send exactly ${r.amount_usd} USD on ${r.chain} to:`));
    console.error(plainLine(`      ${r.to_address}`));
    console.error(plainLine(`  Reference ${r.payment_intent}`));
    console.error('');
    console.error(plainLine(`  Or run:  ${r.cli_command}`));
    console.error(plainLine(`  Portal:  ${r.portal_url}`));
  }

  if (payment.quoteId) {
    console.error('');
    console.error(plainLine(`  Then retry with --quote-id ${payment.quoteId} to keep this price.`));
  }

  console.error('');
  console.error('  Nothing was charged and no work was started.');
}

function resolveExitCode(e: ErrorLike): ExitCode {
  if (typeof e.exitCode === 'number') return e.exitCode as ExitCode;
  // The SDK's own header-field refusals (a bad authority, a deadline out of range or already
  // passed, a malformed duration) also carry status 0 — they were raised before any request. They
  // are wrong input, not an unreachable gateway, and must not exit 3 inviting a retry.
  if (e.status === 0 && e.code !== undefined && HEADER_FIELD_ERROR_CODES.includes(e.code)) return EXIT.USAGE;
  // So is a call from a kernel account that names no event.
  if (e.status === 0 && e.code !== undefined && CALL_EFFECT_ERROR_CODES.includes(e.code)) return EXIT.USAGE;
  // An empty or dot-only id is the same kind of mistake: wrong input, raised before any request.
  if (e.status === 0 && e.code === 'INVALID_PATH_PARAMETER') return EXIT.USAGE;
  // `NETWORK_ERROR` is how the SDK reports "the request never reached the gateway", and exit 3 promises exactly that: nothing was
  // submitted, so a retry cannot double-execute. Other SDK errors also carry status 0, but they are not that. `WAIT_TIMEOUT`,
  // `INTENT_FAILED` and `PROOF_NOT_ASSIGNED` are raised about an intent the gateway already holds; reporting them as unreachable
  // would tell a script it is safe to open the intent again. They are a failed operation: exit 1. (A status-0 error with no code
  // at all is still treated as unreachable.)
  // A write whose connection was lost, or that got no answer in time, may be there already: that is a failure to look into, not exit 3.
  if (e instanceof CertenError && e.outcomeUnknown) return EXIT.FAILED;
  if (e.code === 'NETWORK_ERROR' || (e.status === 0 && e.code === undefined)) return EXIT.UNREACHABLE;

  // Falling through to FAILED is correct for a genuine operation failure and WRONG for a plain
  // `throw new Error('you forgot a flag')`, which should be a usage error and exit 2. Several
  // commands shipped that mistake, and it is invisible: both cases exit 1 and read identically.
  // There is no safe way to guess here — a bare Error carries nothing to distinguish them — so
  // the fix is at the throw site, and this makes the throw site findable rather than silent.
  if (process.env.CERTEN_DEBUG === '1' && e.code === undefined) {
    const name = (e as { constructor?: { name?: string } }).constructor?.name ?? 'unknown';
    console.error(
      `[certen debug] exit 1 from an untyped ${name} — if this is a wrong invocation it should `
      + 'throw UsageError and exit 2.',
    );
  }
  return EXIT.FAILED;
}

// ── table rendering (human mode only) ───────────────────────────────────────────────────────────

function printTable(data: Record<string, unknown>[] | Record<string, unknown>): void {
  // Single object: print key-value pairs
  if (!Array.isArray(data)) {
    const entries = Object.entries(data);
    const maxKeyLen = Math.max(...entries.map(([k]) => k.length));
    for (const [key, value] of entries) {
      const displayValue = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
      console.log(plainLine(`${key.padEnd(maxKeyLen + 2)}${displayValue}`));
    }
    return;
  }

  // Array: print table
  if (data.length === 0) {
    console.log('(no results)');
    return;
  }

  const columns = Object.keys(data[0]);
  const widths: Record<string, number> = {};

  for (const col of columns) {
    widths[col] = col.length;
  }

  for (const row of data) {
    for (const col of columns) {
      const val = formatCell(row[col]);
      widths[col] = Math.max(widths[col], val.length);
    }
  }

  // Header
  const header = columns.map((c) => c.toUpperCase().padEnd(widths[c])).join('  ');
  console.log(plainLine(header));
  console.log(columns.map((c) => '-'.repeat(widths[c])).join('  '));

  // Rows
  for (const row of data) {
    const line = columns.map((c) => formatCell(row[c]).padEnd(widths[c])).join('  ');
    console.log(line);
  }
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  return plainLine(typeof value === 'object' ? JSON.stringify(value) : String(value));
}
