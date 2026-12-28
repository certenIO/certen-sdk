import type { CertenClient, Identity, ReadinessCheck, TransactionResponse } from '@certen.io/sdk';
import { CertenError, CertenIntentFailedError, CertenWaitTimeoutError, checkGas, describeKernelEnd, describeReasonCode, intentOutcome, kernelEffectsOpen } from '@certen.io/sdk';
import { CliError, EXIT, type ExitCode } from './errors.js';
import { uuidArg } from './next-step.js';
import { printable } from './gateway-text.js';
import { hint, human, isJsonMode } from './output.js';
import { parseSpanMs } from './duration.js';

/**
 * Waiting for asynchronous work to finish.
 *
 * Two of this product's central operations return before they are usable — `POST /v1/identity`
 * answers 202 while provisioning continues, and a transaction intent takes a proof cycle of
 * minutes to reach a terminal state. Every document in the repo warns about both. The CLI
 * nonetheless printed the interim response and exited, leaving each user to write the same poll
 * loop, and leaving anyone who did not write one holding an identity that fails at the last step
 * of every flow with an error that never mentions provisioning.
 *
 * The polling shape here is lifted from `certen fund`, which got it right first: speak only when
 * something changes, treat a timeout as neither success nor failure, and never exit 0 on an
 * outcome a script would misread as done.
 */

/** `certen fund`'s defaults are 60 min / 5 s; these are per-operation because the work differs. */
export const IDENTITY_WAIT = { timeoutMin: 5, intervalSec: 3 };
/**
 * A proof cycle takes minutes, not seconds: measured on the hosted gateway, recent `on_demand` intents took a median of about
 * 26 minutes and a p90 of about an hour, so a wait of seven (which this was) ran out on most healthy intents. Ninety minutes is
 * past the p90 and still bounded, and a wait that does run out is resumable and says so (`certen watch`). Do NOT shorten this to
 * make a test faster — it is not a tunable delay.
 */
export const TX_WAIT = { timeoutMin: 90, intervalSec: 15 };
/**
 * Waiting for gas to arrive in an abstract account is waiting for a person (a faucet form, then a wallet confirmation) and then a block, so
 * it is minutes, not seconds. Half an hour is generous and still bounded: an unbounded wait is a hang to anything that is not a person.
 */
export const GAS_WAIT = { timeoutMin: 30, intervalSec: 6 };

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

/**
 * Sleep, but stop the moment the signal fires.
 *
 * Resolves rather than rejects on abort: the caller checks the signal itself, and a wait that unwinds through a rejection would have to be
 * caught in every place that waits.
 */
export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Should this invocation wait?
 *
 * Human mode waits by default, because "it is not ready yet" is an implementation detail nobody
 * asked to manage. JSON mode does NOT, because scripts already written against the old
 * fire-and-forget behaviour must not silently start blocking for minutes. Either default is
 * overridden by saying so explicitly.
 *
 * Read from `process.argv` rather than commander's parsed value: declaring `--no-wait` makes
 * commander default `opts.wait` to true, which erases the distinction between "defaulted" and
 * "asked for" — and that distinction is the whole rule.
 */
export function resolveWait(argv: string[] = process.argv): boolean {
  if (argv.includes('--no-wait')) return false;
  if (argv.includes('--wait')) return true;
  return !isJsonMode();
}

export interface WaitBudget { timeoutMs: number; intervalMs: number }

/**
 * Validate `--timeout` and `--poll-interval` BEFORE any network call.
 *
 * Checking after would mean a typo'd timeout had already opened an intent that the user then has
 * to wait out or abandon — the same reasoning `certen fund` applies to its own options.
 */
export function parseWaitBudget(
  timeout: string | undefined,
  pollInterval: string | undefined,
  defaults: { timeoutMin: number; intervalSec: number },
): WaitBudget {
  // `90s`, `6m` and `1h` say what they mean; a bare number keeps its old meaning (minutes, and seconds for the interval). The
  // per-operation defaults below are untouched: this is a way to write a budget down, never a way to shorten one.
  const timeoutMs = timeout === undefined
    ? defaults.timeoutMin * 60_000
    : parseSpanMs(timeout, 'minutes', '--timeout', 'INVALID_TIMEOUT');
  const intervalMs = pollInterval === undefined
    ? defaults.intervalSec * 1_000
    : parseSpanMs(pollInterval, 'seconds', '--poll-interval', 'INVALID_POLL_INTERVAL');
  return { timeoutMs, intervalMs };
}

/**
 * Statuses `POST /v1/identity` provisioning settles into.
 *
 * The gateway writes `active` or `error` (identity.orchestrator.ts). Anything else is treated as
 * still in flight, which is the safe direction: waiting longer for an unrecognised status costs
 * time, whereas calling it terminal would report an identity ready that never became one.
 */
const IDENTITY_IN_FLIGHT = ['provisioning', 'pending', 'creating'];

function isTerminalIdentityStatus(status: string): boolean {
  return !IDENTITY_IN_FLIGHT.includes(status);
}

/** Say it once, when it changes — a five-minute wait should not be a wall of identical lines. */
function progress(): (message: string) => void {
  let last = '';
  return (message: string) => {
    if (isJsonMode() || message === last) return;
    last = message;
    human(`  ${message}`);
  };
}

/**
 * Poll an identity until it is genuinely usable.
 *
 * "Usable" is `status` terminal AND `can_sign === true`, and those are two separate conditions
 * that fail for different reasons:
 *
 * - `can_sign === false` — provisioning finished but the key on the on-chain key page is not
 *   yours. The identity exists, consumes quota, and can never sign.
 * - `can_sign === null` — the key page could not be READ. That is unknown, not a soft yes; an
 *   Accumulate outage is exactly when this distinction matters most. Reporting it as ready would
 *   be the one wrong answer, so this keeps polling and, if the budget runs out, says plainly that
 *   it could not determine the answer.
 */
export async function waitForIdentity(
  client: CertenClient,
  id: string,
  budget: WaitBudget,
): Promise<Identity> {
  const say = progress();
  const deadline = Date.now() + budget.timeoutMs;
  let last: Identity | undefined;

  say('Provisioning. This takes a minute or two on Accumulate.');

  while (Date.now() < deadline) {
    // The response IS the identity — the gateway no longer nests it under an `identity` key.
    const identity = await client.identity.get(id);
    last = identity;
    say(`Status: ${identity.status}.`);

    if (isTerminalIdentityStatus(identity.status)) {
      if (identity.can_sign === true) return identity;

      if (identity.can_sign === false) {
        throw new CliError(
          `Identity ${id} finished provisioning as "${identity.status}" but cannot sign — its key `
          + 'page is not held by your key. It will fail at the signing step of every flow.'
          + (identity.error_message ? ` Gateway said: ${identity.error_message}` : ''),
          'IDENTITY_CANNOT_SIGN',
          EXIT.FAILED,
        );
      }

      if (identity.status === 'error') {
        throw new CliError(
          `Identity ${id} failed to provision.`
          + (identity.error_message ? ` ${identity.error_message}` : ' The gateway gave no reason.'),
          'IDENTITY_PROVISIONING_FAILED',
          EXIT.FAILED,
        );
      }
      // Terminal status, can_sign null: the key page could not be read. Keep asking — this is
      // usually transient — and fall through to the unknown-answer error if it never resolves.
      say(`Status: ${identity.status}, waiting on the key page to confirm it holds your key.`);
    }

    await sleep(budget.intervalMs);
  }

  const minutes = Math.round(budget.timeoutMs / 60_000);

  if (last && isTerminalIdentityStatus(last.status) && last.can_sign == null) {
    throw new CliError(
      `Identity ${id} is "${last.status}" but whether it can sign could not be determined — the `
      + 'on-chain key page was unreadable for the whole wait. The identity may be fine; Accumulate '
      + `may not be. Check again: certen identity get ${id}`,
      'IDENTITY_CAN_SIGN_UNKNOWN',
      EXIT.FAILED,
    );
  }

  // Neither success nor failure: provisioning may still complete. Say which it is, and do not
  // exit 0 — a script must not read "still working" as "ready".
  throw new CliError(
    `Identity ${id} is still "${last?.status ?? 'unknown'}" after ${minutes} min. It may yet `
    + `finish. Check with: certen identity get ${id}`,
    'IDENTITY_WAIT_TIMEOUT',
    EXIT.FAILED,
  );
}

/**
 * Poll a transaction intent to a terminal state.
 *
 * Delegates to the SDK's `execute.wait()` rather than re-implementing the loop, so the CLI, the MCP server and an SDK caller agree
 * on which statuses are terminal (one table, `intent-states.ts`). The SDK signals a failed intent with `CertenIntentFailedError`
 * and a wait that ran out with `CertenWaitTimeoutError`; both are translated here into typed CLI errors so the exit code and the
 * `--json` envelope carry a code a caller can branch on.
 *
 * `executed` is reported as progress and does not end the wait: the action ran on its chain and the proof bundle is still being
 * produced. `completed_unproven` ends it successfully (exit 0) but is announced as what it is, and the JSON keeps the status
 * `completed_unproven`: the action executed, and its proof can never be produced.
 *
 * A payment from a kernel account that the gateway has closed at `executed` ends it too: no record on Accumulate will come. `evidence_note` says so, and
 * whether the evidence is there yet; `exitForEnd` tells a part from the whole.
 *
 * `signal` stops the wait without stopping the intent (it keeps running on the gateway) and ends it as `INTERRUPTED` / exit 130, the
 * shell's own convention for Ctrl-C; the caller says how to pick it back up. `onPoll` sees every reading, so a caller that has to save
 * state when the wait ends any way at all (a failed intent, a timeout, Ctrl-C) holds the last thing the gateway said.
 */
export async function waitForTransaction(
  client: CertenClient,
  intentId: string,
  budget: WaitBudget,
  hooks: { signal?: AbortSignal; onPoll?: (tx: TransactionResponse) => void } = {},
): Promise<Record<string, unknown>> {
  const say = progress();
  say(`Waiting for the proof cycle. It takes minutes, not seconds (about half an hour for each proof). Ctrl-C is safe: certen watch ${intentId} picks it up.`);
  let told = '', deferred = '', delayed = '';

  try {
    const result = await client.execute.wait(intentId, {
      timeoutMs: budget.timeoutMs,
      intervalMs: budget.intervalMs,
      ...(hooks.signal ? { signal: hooks.signal } : {}),
      onPoll: (tx) => {
        hooks.onPoll?.(tx);
        const waits = printable(tx.waits_for?.message, 400);
        if (waits && waits !== told) say(waits);
        told = waits;
        // Why a payment that is signed and paid for does not run yet (T-412). The time at which its turn comes moves, and that alone is nothing new.
        const later = tx.deferred === undefined ? deferred : `${tx.deferred.limit} ${tx.deferred.cap}`;
        if (later !== deferred) say(printable(tx.deferred?.message, 400) || 'CERTEN proves this payment later: its account has as many proofs in work as it may have.');
        deferred = later;
        const none = tx.delayed === undefined ? delayed : String(tx.delayed.reason);
        if (none !== delayed) say(printable(tx.delayed?.message, 600) || `CERTEN has no proof of this payment (${printable(none, 60)}).`);
        delayed = none;
      },
      onState: (event) => {
        if (event.class === 'executed' && !intentOutcome(event.transaction).terminal) {
          say('Status: executed. The action ran on its chain; its proof is still being produced.');
        } else if (event.class === 'unknown') {
          say(`Status: ${event.status} (not a status this CLI recognises; still waiting).`);
        } else {
          say(`Status: ${event.status}.`);
        }
      },
    });
    if (intentOutcome(result).outcome === 'completed_unproven') {
      say('The action executed, but its proof can never be produced (billed gas only, fee waived). There is nothing to verify.');
    }
    const end = describeKernelEnd(result);
    if (end) say(end);
    return { ...result, ...(end ? { evidence_note: end } : {}) } as unknown as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof CertenError && err.code === 'WAIT_ABORTED') {
      throw new CliError(
        `${message.replace(/^certen: /, '')}`,
        'INTERRUPTED',
        EXIT.INTERRUPTED,
        false,
        { intent_id: intentId, ...((err.details as Record<string, unknown> | undefined) ?? {}) },
      );
    }
    if (err instanceof CertenIntentFailedError) {
      // The reason is the part a caller acts on — `expired` wants a new intent, `expectation_unmet`
      // wants the target investigated, `target_reverted` wants neither a retry nor a support ticket.
      // It rides in `details`, which is additive to the envelope.
      const reason = describeReasonCode(err.reasonCode);
      throw new CliError(
        [message.replace(/^certen: /, ''), ...(reason ? [`  ${reason}`] : [])],
        'TX_FAILED',
        EXIT.FAILED,
        false,
        { intent_id: intentId, reason_code: err.reasonCode, reason: reason ?? null },
      );
    }
    // A timeout is not a failed intent — it may still complete — and conflating the two would tell a user their work was lost.
    if (err instanceof CertenWaitTimeoutError) {
      throw new CliError(
        `${message.replace(/^certen: /, '')}. It may yet complete. Check with: certen tx status ${intentId}`,
        'TX_WAIT_TIMEOUT',
        EXIT.FAILED,
        false,
        { intent_id: intentId, last_status: err.lastStatus, last_class: err.lastClass, timeout_ms: err.timeoutMs },
      );
    }
    throw new CliError(message.replace(/^certen: /, ''), 'TX_FAILED', EXIT.FAILED, false, undefined, `certen receipt ${uuidArg(intentId, '<intent-id>')}`);
  }
}

/**
 * The exit code of a wait that ended without an error: 4 when only a part of a payment from a kernel account ran, or when an event or storage slot that was declared of it is not
 * there or cannot be shown, so that no script takes it for done. 1 when `signed` was signed for it here and the gateway tells of another transaction.
 */
export function exitForEnd(tx: Record<string, unknown>, signed?: string): ExitCode {
  const named = tx.execution_mode === 'kernel' && signed ? /[0-9a-f]{64}/i.exec(String(tx.accum_tx_hash ?? ''))?.[0].toLowerCase() : undefined;
  if (named && named !== signed!.toLowerCase()) {
    hint(`WARNING: what the gateway says is about transaction ${named}, and the one that was signed here is ${signed}. What became of yours is not known.`);
    return EXIT.FAILED;
  }
  return intentOutcome(tx).partial || kernelEffectsOpen(tx).length > 0 ? EXIT.PARTIAL : EXIT.OK;
}

/**
 * Is this gas reading a gap that SENDING FUNDS fixes?
 *
 * An empty or short account is. So is one whose balance the gateway has not reported yet (a fresh account may not be indexed for a minute): the
 * next poll may see it. A gas row that cannot be IDENTIFIED (the wrong token, a chain this client does not know) is not fixed by sending
 * anything, and waiting for it would be waiting for nothing. Used by `setup` and `gas` so they agree on when a wait is worth starting.
 */
export function gasGapIsFundable(check: ReadinessCheck): boolean {
  if (check.status === 'fail') return check.code === 'KERNEL_ACCOUNT_UNDERFUNDED' || check.code === 'ABSTRACT_ACCOUNT_UNFUNDED' || check.code === 'ABSTRACT_ACCOUNT_UNDERFUNDED';
  return check.status === 'unknown' && check.data?.reading === 'no-balances';
}

/** How a wait for gas ended. A timeout is neither success nor failure: the funds may still arrive, and the caller says how to continue. */
export type FundsWait =
  | { result: 'arrived'; check: ReadinessCheck }
  | { result: 'timeout'; check: ReadinessCheck; waitedMs: number }
  | { result: 'interrupted'; check?: ReadinessCheck };

/**
 * Poll one abstract account's gas until it clears the readiness check.
 *
 * It asks the SDK's `checkGas`, the very judgement `status` and `readiness()` make, so this wait and those cannot disagree about when an
 * account counts as funded. One request per poll (the identity read); the registry, the Accumulate key page and the organization's balance
 * cannot change while someone is at a faucet, and asking for them every few seconds would be noise on the gateway and on a public node.
 *
 * - A check that could not be answered (`unknown`) is not an arrival and not a failure: keep asking. Unless the gateway said the credential is
 *   rejected (401) or the identity is gone (404), which no amount of waiting fixes.
 * - `onCheck` is called with every reading so the caller can say what it sees. It decides when to speak (only when the balance changes).
 * - The budget is never shortened to make something feel faster; `sleep`, `now` and `signal` are injectable so a test does not have to wait.
 */
export async function waitForGas(
  client: CertenClient,
  params: { identityId: string; chain: string; amount?: string; gasReserve?: string | null },
  budget: WaitBudget,
  hooks: {
    onCheck?: (check: ReadinessCheck) => void;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    now?: () => number;
    signal?: AbortSignal;
    /** The reading, where it is not the gas of an abstract account: what a kernel account holds. */
    read?: () => Promise<ReadinessCheck>;
  } = {},
): Promise<FundsWait> {
  const nap = hooks.sleep ?? sleepUnlessAborted;
  const now = hooks.now ?? Date.now;
  const started = now();
  const deadline = started + budget.timeoutMs;
  let last: ReadinessCheck | undefined;

  for (;;) {
    if (hooks.signal?.aborted) return { result: 'interrupted', check: last };
    const check = await (hooks.read ? hooks.read() : checkGas(client, params));
    last = check;
    hooks.onCheck?.(check);

    if (check.status === 'ok' || check.status === 'warn') return { result: 'arrived', check };

    const http = typeof check.data?.status === 'number' ? check.data.status : undefined;
    if (check.status === 'unknown' && http === 401) {
      throw new CliError('The gateway rejected this API key while waiting for gas. Sign in again, then run the command again.', 'CREDENTIAL_REJECTED', EXIT.FAILED);
    }
    if (check.status === 'unknown' && http === 404 && !hooks.read) {
      throw new CliError(`The gateway has no identity ${params.identityId} in this organization any more. Nothing to wait for.`, 'IDENTITY_NOT_FOUND', EXIT.FAILED);
    }

    const left = deadline - now();
    if (left <= 0) return { result: 'timeout', check, waitedMs: now() - started };
    await nap(Math.min(budget.intervalMs, left), hooks.signal);
    if (hooks.signal?.aborted) return { result: 'interrupted', check: last };
  }
}
