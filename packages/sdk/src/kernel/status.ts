/**
 * Kernel intents, version 1: outcomes (INTENT_WIRE.md section 4).
 *
 * Per leg the validators keep a state; the intent's lifecycle row carries a summary. api-bridge maps the kernel summary onto its own
 * statement: `expired` stays `expired` (terminal), and `complete_partial` becomes `settled` with a reason naming the legs that did not
 * settle. The gateway shows the bridge's statement unchanged. This module types those values and reads that statement.
 *
 * It is separate from intent-states.ts on purpose: that table holds the statuses the GATEWAY writes for legacy intents, and a test keeps it
 * to exactly those. Nothing here changes it.
 */

/** A leg's state. */
export const KERNEL_LEG_STATES = ['certifying', 'settling', 'settled', 'expired', 'refused'] as const;
export type KernelLegState = (typeof KERNEL_LEG_STATES)[number];
export const KERNEL_LEG_TERMINAL: Readonly<Record<KernelLegState, boolean>> = { certifying: false, settling: false, settled: true, expired: true, refused: true };

/** Why a leg expired; each read from the chain, never assumed. */
export const KERNEL_EXPIRED_REASONS = ['window_passed', 'epoch_moved', 'after_tx_unused', 'executed_after_window'] as const;
export type KernelExpiredReason = (typeof KERNEL_EXPIRED_REASONS)[number];
/** Why a leg yields no leaf: `kernel_rule:<D-n>: <why>` from derivation.Check. */
export type KernelRefusedReason = `kernel_rule:${string}`;

/** A reverted attempt is not a state: it is recorded, and the leg stays settling or certifying. */
export interface KernelAttemptReverted {
  kind: 'attempt_reverted';
  evmTxHash: string;
  error: string;
}

export interface KernelLegStatus {
  state: KernelLegState;
  reason?: KernelExpiredReason | KernelRefusedReason | string;
  attempts?: KernelAttemptReverted[];
}

/** The lifecycle summary values (`intent_lifecycle.status`); `expired` and `complete_partial` are new with kernel intents. */
export const KERNEL_LIFECYCLE_STATUSES = ['in_process', 'settling', 'complete', 'failed', 'expired', 'complete_partial'] as const;
export type KernelLifecycleStatus = (typeof KERNEL_LIFECYCLE_STATUSES)[number];

export interface KernelLifecycleSummary {
  status: KernelLifecycleStatus;
  failure_class?: 'refused';
  error_message?: string;
}

/**
 * The summary row for a set of legs, per the table in INTENT_WIRE section 4. Legs are named by their index in the intent (`leg0`, `leg1`…)
 * unless `names` is given.
 */
export function summarizeKernelLegs(legs: KernelLegStatus[], names?: string[]): KernelLifecycleSummary {
  const name = (i: number) => names?.[i] ?? `leg${i}`;
  if (legs.some((l) => l.state === 'settling')) return { status: 'settling' };
  if (legs.length === 0 || legs.some((l) => l.state === 'certifying')) return { status: 'in_process' };
  if (legs.every((l) => l.state === 'settled')) return { status: 'complete' };
  if (legs.every((l) => l.state === 'refused')) return { status: 'failed', failure_class: 'refused', error_message: String(legs[0]!.reason ?? '') };
  const settled = legs.some((l) => l.state === 'settled');
  const list = legs.map((l, i) => ({ l, i })).filter(({ l }) => l.state !== 'settled').map(({ l, i }) => `${name(i)}=${l.reason ?? l.state}`).join('; ');
  if (!settled) return { status: 'expired', error_message: `kernel_expired: ${list}` };
  return { status: 'complete_partial', error_message: list };
}

export interface KernelLegReason {
  /** The leg as the statement names it. */
  leg: string;
  reason: string;
  /** Whether the reason is one of the expired reasons, a refusal, or not known to this SDK. */
  state: 'expired' | 'refused' | 'unknown';
}

/** Split a per-leg list (`kernel_expired: leg0=window_passed; leg1=kernel_rule:D-7: …`) into its parts. */
export function parseKernelLegReasons(message: string | null | undefined): KernelLegReason[] {
  if (typeof message !== 'string' || !message.trim()) return [];
  const body = message.replace(/^\s*kernel_expired:\s*/, '');
  const out: KernelLegReason[] = [];
  for (const part of body.split(';')) {
    const p = part.trim();
    const eq = p.indexOf('=');
    if (eq <= 0) continue;
    const leg = p.slice(0, eq).trim();
    const reason = p.slice(eq + 1).trim();
    const state = (KERNEL_EXPIRED_REASONS as readonly string[]).includes(reason) ? 'expired' : reason.startsWith('kernel_rule:') ? 'refused' : 'unknown';
    out.push({ leg, reason, state });
  }
  return out;
}

export type KernelIntentLifecycle = KernelLifecycleStatus | 'unknown';

export interface KernelIntentStatement {
  /** The status as received, verbatim. */
  status: string;
  /** What it means for a kernel intent. */
  lifecycle: KernelIntentLifecycle;
  terminal: boolean;
  /** The legs that did not settle, when the statement names them. */
  legs: KernelLegReason[];
  /** The statement's reason text, verbatim (error_message, reason or reason_code, the first present). */
  reason: string | null;
}

const IN_PROCESS = new Set(['in_process', 'created', 'submitted', 'processing', 'certifying', 'pending', 'signing_required', 'anchoring']);

/**
 * Read the statement api-bridge (and, unchanged, the gateway) returns for a kernel intent. Never invents a state: a status it does not
 * know is `unknown` and not terminal.
 */
export function parseKernelIntentStatement(statement: { status?: unknown; error_message?: unknown; reason?: unknown; reason_code?: unknown; failure_class?: unknown } | null | undefined): KernelIntentStatement {
  const status = typeof statement?.status === 'string' ? statement.status : '';
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
  const reason = pick(statement?.error_message) ?? pick(statement?.reason) ?? pick(statement?.reason_code);
  const legs = parseKernelLegReasons(reason);
  const make = (lifecycle: KernelIntentLifecycle, terminal: boolean): KernelIntentStatement => ({ status, lifecycle, terminal, legs, reason });
  switch (status) {
    case 'expired': return make('expired', true);
    case 'complete_partial': return make('complete_partial', true);
    // the bridge's mapping of complete_partial; with no leg named, every leg settled
    case 'settled': return make(legs.length ? 'complete_partial' : 'complete', true);
    case 'complete': case 'completed': return make('complete', true);
    case 'failed': return make('failed', true);
    case 'settling': return make('settling', false);
    default: return IN_PROCESS.has(status) ? make('in_process', false) : make('unknown', false);
  }
}
