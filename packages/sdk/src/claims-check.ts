/**
 * What a payment claims, held to the documents that it names (VF-26). The claims stand in the header of the payment, so they are in its evidence file; the Grant and the
 * mandate are data entries that anybody can read (`<grantor>/certen-grants`, `<grantor>/certen-mandates`). Nothing is fetched here: the documents are given.
 *
 * What this can show: that these documents are the ones the payment names, that they name each other and the subject, and that at the time `at` they allowed what the
 * payment did. What it cannot is in `notShown`, always.
 */
import { checkMandate, mandateHash, mandateShape, type Mandate } from './agent/mandate.js';
import { checkAction } from './core/grant.js';
import { validateGrant, type Grant } from './core/grant-profile.js';
import { hashGrant } from './core/hashes.js';
import type { KernelClaims } from './kernel/claims.js';

/** One thing that left the account, as the check of a Grant takes it. */
export interface ClaimedAction { kind: string; chainId: number; source: string; beneficiary: string; asset: string; amount: string }
export interface ClaimResult {
  claim: 'grant' | 'subject' | 'mandate' | 'policyHash';
  /** `not_checked`: no document was given for it, or there is nothing to hold it to. It is never the same as `agrees`. */
  state: 'agrees' | 'differs' | 'not_checked';
  /** the name of the rule that failed, or why it was not checked */
  reason: string | null;
  detail?: string;
}
export interface ClaimsCheck {
  /** `agrees` only when every claim but the policy was checked and agrees. */
  verdict: 'agrees' | 'differs' | 'partial';
  results: ClaimResult[];
  notShown: string[];
}

const NOT_SHOWN = [
  'Whether this Grant and this mandate were the newest versions at that time. The accounts of the grantor say it: read them at a node of your own.',
  'Whether the subject was registered by the grantor and had accepted.',
  'Who approved the payment, and so whether the key books that the Grant asks for did.',
  'What else was spent under them in the same period. This payment alone was held to the limits.',
];

type Asked = { to: string; value: string; token: { function: string; to: string; amount: string } | null; data: string };
/** The actions in the calls of a leg, as `instruction.calls` of the verifier has them: the native value of a call and what a token function moves are two. */
export function actionsOfCalls(chainId: number, source: string, calls: readonly Asked[]): ClaimedAction[] {
  return calls.flatMap((c): ClaimedAction[] => {
    const native = (kind: string): ClaimedAction => ({ kind, chainId, source, beneficiary: c.to, asset: 'native', amount: c.value });
    if (c.data === '0x') return [native('native.transfer')];
    if (c.token === null) return [native('raw')];
    const token = { kind: c.token.function === 'approve' ? 'erc20.approve' : 'erc20.transfer', chainId, source, beneficiary: c.token.to, asset: c.to, amount: c.token.amount };
    return c.value === '0' ? [token] : [native('native.transfer'), token];
  });
}

export function checkClaims(a: { claims: KernelClaims; actions: readonly ClaimedAction[]; /** Unix seconds: when the payment ran, or was signed */ at: number; grant?: unknown; mandate?: unknown }): ClaimsCheck {
  const { claims: c, actions, at } = a;
  const results: ClaimResult[] = [];
  const say = (claim: ClaimResult['claim'], state: ClaimResult['state'], reason: string | null = null, detail?: string): void => { results.push({ claim, state, reason, ...(detail === undefined ? {} : { detail }) }); };
  /** Several actions of one payment add up; each limit is of one asset. */
  const each = (f: (x: ClaimedAction, cumulative: string, count: number) => { ok: boolean; reason?: string; detail?: string }): { reason: string; detail?: string } | null => {
    const spent = new Map<string, { sum: bigint; count: number }>();
    if (actions.length === 0) return { reason: 'no_action' };
    for (const x of actions) {
      const key = `${x.chainId}:${x.asset}`;
      const before = spent.get(key) ?? { sum: 0n, count: 0 };
      const r = f(x, before.sum.toString(), before.count);
      if (!r.ok) return { reason: r.reason ?? 'refused', ...(r.detail === undefined ? {} : { detail: r.detail }) };
      spent.set(key, { sum: before.sum + BigInt(x.amount), count: before.count + 1 });
    }
    return null;
  };

  let grant: Grant | null = null;
  if (c.grant) {
    const g = a.grant === undefined ? null : validateGrant(a.grant);
    if (g === null) say('grant', 'not_checked', 'no_document');
    else if (!g.ok) say('grant', 'differs', 'grant_malformed', g.reason);
    else if (hashGrant(g.grant) !== c.grant.grantHash) say('grant', 'differs', 'grant_hash_mismatch');
    else if (g.grant.grantId !== c.grant.grantId || g.grant.version !== c.grant.version || g.grant.grantor.adi !== c.grant.grantor) say('grant', 'differs', 'grant_names_differ');
    else {
      grant = g.grant;
      // Who the subject is, is the next claim; here the Grant is held to the payment.
      const bad = each((action, cumulative, count) => checkAction({
        grant, action, subject: { adi: g.grant.subject.adi, type: g.grant.subject.type }, now: at, usage: { cumulative, count }, liftPerTransaction: c.exception === true, rawException: c.exception === true,
      }));
      if (bad) say('grant', 'differs', bad.reason, bad.detail); else say('grant', 'agrees');
    }
  }
  if (c.subject) {
    if (grant === null) say('subject', 'not_checked', 'no_grant');
    else if (grant.subject.adi !== c.subject.adi || grant.subject.type !== c.subject.type) say('subject', 'differs', 'grant_subject_mismatch');
    else say('subject', 'agrees');
  }
  if (c.mandate) {
    if (a.mandate === undefined) say('mandate', 'not_checked', 'no_document');
    else if (mandateShape(a.mandate) !== null) say('mandate', 'differs', 'mandate_malformed', mandateShape(a.mandate)!);
    else if (mandateHash(a.mandate) !== c.mandate.mandateHash) say('mandate', 'differs', 'mandate_hash_mismatch');
    else if ((a.mandate as Mandate).mandateId !== c.mandate.mandateId || (a.mandate as Mandate).version !== c.mandate.version) say('mandate', 'differs', 'mandate_names_differ');
    else if (grant === null) say('mandate', 'not_checked', 'no_grant');
    else {
      const g = grant;
      const bad = each((x, cumulative) => {
        const limit = g.limits.find((l) => l.asset.chainId === x.chainId && l.asset.token === x.asset);
        if (!limit) return { ok: false, reason: 'asset_not_in_scope' };
        return checkMandate({
          mandate: a.mandate, signerBook: (a.mandate as Mandate).principal.keyBook, lineage: { headHash: c.mandate!.mandateHash },
          grantHead: {
            grantId: g.grantId, version: g.version, hash: c.grant!.grantHash, subject: g.subject.adi, grantor: g.grantor.adi, validity: g.validity,
            perTransaction: limit.perTransaction, cumulative: limit.cumulative, beneficiaries: g.scope.beneficiaries,
          },
          payment: { beneficiary: { chainId: x.chainId, address: x.beneficiary }, asset: { chainId: x.chainId, token: x.asset }, amount: x.amount, at },
          usage: { cumulative }, ...(c.exception ? { lift: 'exact' } : {}),
        });
      });
      const book = (a.mandate as Mandate).principal.keyBook !== g.grantor.keyBook ? { reason: 'mandate_principal_not_grantor' } : null;
      const wrong = book ?? bad;
      if (wrong) say('mandate', 'differs', wrong.reason, (wrong as { detail?: string }).detail); else say('mandate', 'agrees');
    }
  }
  if (c.policyHash) say('policyHash', 'not_checked', 'the word of the producer');
  const counted = results.filter((r) => r.claim !== 'policyHash');
  return {
    verdict: results.some((r) => r.state === 'differs') ? 'differs' : counted.length > 0 && counted.every((r) => r.state === 'agrees') ? 'agrees' : 'partial',
    results,
    notShown: [...NOT_SHOWN, ...(c.exception ? ['Whether the exception that the payment says it needs was ever signed.'] : [])],
  };
}

/**
 * The same for the answer on an evidence file (`verifyEvidenceFile`, `verifyZkevFile`). Null when it says nothing that can be held to anything: the file is not `verified`,
 * it does not show that Accumulate executed the payment, the calls cannot be read, or the payment makes no claims that can be read.
 */
export function checkClaimsOfFile(
  v: { verdict: string; intentProven?: boolean | null; actionKey: { chainId: string; kernel: string } | null; instruction: { calls: readonly Asked[] | null } | null; claims: { state: string; claims?: KernelClaims } | null },
  documents: { at: number; grant?: unknown; mandate?: unknown },
): ClaimsCheck | null {
  if (v.verdict !== 'verified' || v.intentProven !== true || v.actionKey === null || !v.instruction?.calls || v.claims?.state !== 'claims') return null;
  return checkClaims({ claims: v.claims.claims!, actions: actionsOfCalls(Number(v.actionKey.chainId), v.actionKey.kernel.toLowerCase(), v.instruction.calls), ...documents });
}
