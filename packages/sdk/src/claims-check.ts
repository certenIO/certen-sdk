/**
 * What a payment claims, held to the documents that it names (VF-26). The claims stand in the header of the payment, so they are in its evidence file; the Grant and the
 * mandate are data entries that anybody can read (`<grantor>/certen-grants`, `<grantor>/certen-mandates`). Nothing is fetched here: the documents are given.
 *
 * What this can show: that these documents are the ones the payment names, that they name each other and the subject, and that at the time `at` they allowed what the
 * payment did. What it cannot is in `notShown`, always. An exception that the producer claims makes nothing agree: it is his own word.
 */
import { checkMandate, mandateHash, mandateShape, type Mandate } from './agent/mandate.js';
import { checkAction } from './core/grant.js';
import { isUnderAdi, validateGrant, type Grant } from './core/grant-profile.js';
import { hashGrant } from './core/hashes.js';
import { validateRegistration } from './core/registry-profile.js';
import type { KernelClaims } from './kernel/claims.js';

/** One thing that left the account, as the check of a Grant takes it. */
export interface ClaimedAction { kind: string; chainId: number; source: string; beneficiary: string; asset: string; amount: string }
export interface ClaimResult {
  /** `payer`: whether whoever wrote the Grant has a say over the account that paid */
  claim: 'payer' | 'grant' | 'subject' | 'subject.keyBook' | 'subject.id' | 'mandate' | 'policyHash' | 'exception';
  /**
   * `not_checked`: no document was given for it, or there is nothing to hold it to (`not_compared`). It is never the same as `agrees`.
   * `needs_exception`: the payment is above the limit for one payment, or calls something nobody can value (`reason` says which), and the producer claims an
   * exception for it. Everything else holds. Whether that exception was signed is not known.
   */
  state: 'agrees' | 'differs' | 'needs_exception' | 'not_checked';
  /** the name of the rule that failed, or why it was not checked */
  reason: string | null;
  detail?: string;
}
export interface ClaimsCheck {
  /** `agrees` only when every claim but the policy hash was checked and agrees, no exception is needed, and all legs were seen. */
  verdict: 'agrees' | 'differs' | 'partial';
  results: ClaimResult[];
  /** The legs whose calls were held to the documents, counted from 0; `of`: how many the payment has, null when that is not known. Only for the check of a file. */
  legs?: { seen: number[]; of: number | null };
  notShown: string[];
}

const NOT_SHOWN = [
  'Whether this Grant and this mandate were the newest versions at that time. The accounts of the grantor say it: read them at a node of your own.',
  'Whether the subject was registered by the grantor and had accepted.',
  'Who approved the payment, and so whether the key books that the Grant asks for did.',
  'What else was spent under them in the same period.',
];
const WHOLE = 'The limits were held to the actions given here, each and all together for each asset, and to no other payment.';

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

/** The documents that the claims name, and the time to judge them at. */
export interface ClaimDocuments {
  /** Unix seconds: when the payment ran, or was signed */
  at: number;
  grant?: unknown;
  mandate?: unknown;
  /** The subject's entry in `<grantor>/certen-subjects`. Without it the subject is held to the Grant alone. */
  registration?: unknown;
  /** The authorities of the subject's ADI. Without them its key book is not compared. */
  subjectBooks?: readonly string[];
  /** The authorities of the ADI that paid. Needed when an agent pays from an account of its own: only then can the Grant of an overseer be told from a stranger's. */
  payerBooks?: readonly string[];
}

/**
 * `actions`: everything that the payment moves, of all its legs. A limit for one payment is held to each and to all of one asset together.
 * `payer`: the Accumulate account that signed the payment, or its ADI. Without it nobody can say whose Grant this is, and the verdict is at most `partial`.
 */
export function checkClaims(a: { claims: KernelClaims; actions: readonly ClaimedAction[]; payer?: string } & ClaimDocuments): ClaimsCheck {
  const { claims: c, actions, at } = a;
  const results: ClaimResult[] = [];
  const say = (claim: ClaimResult['claim'], state: ClaimResult['state'], reason: string | null = null, detail?: string): void => { results.push({ claim, state, reason, ...(detail === undefined ? {} : { detail }) }); };
  type Bad = { reason: string; detail?: string } | null;
  /** Several actions of one payment add up; each limit is of one asset. `most`: the limit for one payment, for all of them together. */
  const each = (f: (x: ClaimedAction, cumulative: string, count: number) => { ok: boolean; reason?: string; detail?: string }, most: (x: ClaimedAction) => string | undefined, above: string): Bad => {
    const spent = new Map<string, { sum: bigint; count: number }>();
    if (actions.length === 0) return { reason: 'no_action' };
    for (const x of actions) {
      const key = `${x.chainId}:${x.asset}`;
      const before = spent.get(key) ?? { sum: 0n, count: 0 };
      const r = f(x, before.sum.toString(), before.count);
      if (!r.ok) return { reason: r.reason ?? 'refused', ...(r.detail === undefined ? {} : { detail: r.detail }) };
      const sum = before.sum + BigInt(x.amount);
      const limit = most(x);
      if (limit !== undefined && sum > BigInt(limit)) return { reason: above, detail: `all actions of the payment together: ${sum} of ${x.asset}` };
      spent.set(key, { sum, count: before.count + 1 });
    }
    return null;
  };
  /** Judged without the exception first: `agrees` has to hold without the producer's word for it. */
  let needed = false;
  const judge = (claim: 'grant' | 'mandate', held: (lift: boolean) => Bad): void => {
    const bad = held(false);
    if (bad === null) return say(claim, 'agrees');
    const still = c.exception === true ? held(true) : bad;
    if (still) return say(claim, 'differs', still.reason, still.detail);
    needed = true;
    return say(claim, 'needs_exception', bad.reason, `this holds only with the exception that the producer claims${bad.detail ? ` (${bad.detail})` : ''}`);
  };
  const limitOf = (g: Grant, x: ClaimedAction) => g.limits.find((l) => l.asset.chainId === x.chainId && l.asset.token === x.asset);

  let grant: Grant | null = null;
  if (c.grant) {
    const g = a.grant === undefined ? null : validateGrant(a.grant);
    if (g === null) say('grant', 'not_checked', 'no_document');
    else if (!g.ok) say('grant', 'differs', 'grant_malformed', g.reason);
    else if (hashGrant(g.grant) !== c.grant.grantHash) say('grant', 'differs', 'grant_hash_mismatch');
    else if (g.grant.grantId !== c.grant.grantId || g.grant.version !== c.grant.version || g.grant.grantor.adi !== c.grant.grantor) say('grant', 'differs', 'grant_names_differ');
    else {
      grant = g.grant;
      const payer = a.payer?.toLowerCase().match(/^acc:\/\/[^/]+/)?.[0];
      if (payer === undefined) say('payer', 'not_checked', a.payer === undefined ? 'no_payer' : 'payer_malformed');
      else if (payer === g.grant.grantor.adi) say('payer', 'agrees');
      else if (g.grant.subject.type !== 'agent' || g.grant.subject.adi !== payer) say('payer', 'differs', 'grant_payer_not_agent_subject', `${payer} is neither the grantor nor the agent of the Grant`);
      else if (a.payerBooks === undefined) say('payer', 'not_checked', 'not_compared', `whether ${g.grant.grantor.keyBook} is an authority of ${payer}`);
      else if (a.payerBooks.some((b) => b.toLowerCase() === g.grant.grantor.keyBook)) say('payer', 'agrees');
      else say('payer', 'differs', 'grantor_not_overseer_of_payer', `${g.grant.grantor.keyBook} is no authority of ${payer}`);
      // Who the subject is, is the next claim; here the Grant is held to the payment.
      judge('grant', (lift) => each((action, cumulative, count) => checkAction({
        grant, action, subject: { adi: g.grant.subject.adi, type: g.grant.subject.type }, now: at, usage: { cumulative, count }, liftPerTransaction: lift, rawException: lift,
      }), (x) => (lift ? undefined : limitOf(g.grant, x)?.perTransaction), 'limit_per_transaction_exceeded'));
    }
  }
  if (c.subject) {
    if (grant === null) say('subject', 'not_checked', 'no_grant');
    else if (grant.subject.adi !== c.subject.adi || grant.subject.type !== c.subject.type) say('subject', 'differs', 'grant_subject_mismatch');
    else {
      const bad = a.registration === undefined ? null : registrationDiffers(a.registration, grant);
      if (bad) say('subject', 'differs', bad.reason, bad.detail); else say('subject', 'agrees');
    }
    const book = c.subject.keyBook;
    if (book !== undefined) {
      if (a.subjectBooks === undefined) say('subject.keyBook', 'not_checked', 'not_compared');
      else if (isUnderAdi(book, c.subject.adi) && a.subjectBooks.some((b) => b.toLowerCase() === book)) say('subject.keyBook', 'agrees');
      else say('subject.keyBook', 'differs', 'subject_key_book_mismatch');
    }
    if (c.subject.id !== undefined) say('subject.id', 'not_checked', 'not_compared');
  }
  if (c.mandate) {
    if (a.mandate === undefined) say('mandate', 'not_checked', 'no_document');
    else if (mandateShape(a.mandate) !== null) say('mandate', 'differs', 'mandate_malformed', mandateShape(a.mandate)!);
    else if (mandateHash(a.mandate) !== c.mandate.mandateHash) say('mandate', 'differs', 'mandate_hash_mismatch');
    else if ((a.mandate as Mandate).mandateId !== c.mandate.mandateId || (a.mandate as Mandate).version !== c.mandate.version) say('mandate', 'differs', 'mandate_names_differ');
    else if (grant === null) say('mandate', 'not_checked', 'no_grant');
    else {
      const g = grant;
      if ((a.mandate as Mandate).principal.keyBook !== g.grantor.keyBook) say('mandate', 'differs', 'mandate_principal_not_grantor');
      else judge('mandate', (lift) => each((x, cumulative) => {
        const limit = limitOf(g, x);
        if (!limit) return { ok: false, reason: 'asset_not_in_scope' };
        return checkMandate({
          mandate: a.mandate, signerBook: (a.mandate as Mandate).principal.keyBook, lineage: { headHash: c.mandate!.mandateHash },
          grantHead: {
            grantId: g.grantId, version: g.version, hash: c.grant!.grantHash, subject: g.subject.adi, grantor: g.grantor.adi, validity: g.validity,
            perTransaction: limit.perTransaction, cumulative: limit.cumulative, beneficiaries: g.scope.beneficiaries,
          },
          payment: { beneficiary: { chainId: x.chainId, address: x.beneficiary }, asset: { chainId: x.chainId, token: x.asset }, amount: x.amount, at },
          usage: { cumulative }, ...(lift ? { lift: 'exact' } : {}),
        });
      }, () => (lift ? undefined : (a.mandate as Mandate).limits.perPayment), 'mandate_per_payment_exceeded'));
    }
  }
  if (c.policyHash) say('policyHash', 'not_checked', 'the word of the producer');
  // Not needed: every claim above holds without it, so nothing rests on it.
  if (c.exception) say('exception', 'not_checked', results.some((r) => r.claim === 'grant' && r.state === 'agrees') && !needed ? 'not_needed' : 'no_document');
  const counted = results.filter((r) => r.claim !== 'policyHash' && r.reason !== 'not_needed');
  return {
    verdict: results.some((r) => r.state === 'differs') ? 'differs' : counted.length > 0 && counted.every((r) => r.state === 'agrees') ? 'agrees' : 'partial',
    results,
    notShown: [...NOT_SHOWN, WHOLE, ...(c.exception ? ['Whether the exception that the payment says it needs was ever signed.'] : [])],
  };
}

/** Why this registration is not one that makes the Grant's subject what the Grant says, or null. */
function registrationDiffers(document: unknown, grant: Grant): { reason: string; detail?: string } | null {
  const r = validateRegistration(document);
  if (!r.ok) return { reason: 'registration_malformed', detail: r.reason };
  const { adi, type, principal, status } = r.registration;
  if (adi !== grant.subject.adi) return { reason: 'registration_subject_mismatch', detail: adi };
  if (principal.adi !== grant.grantor.adi || principal.keyBook !== grant.grantor.keyBook) return { reason: 'registration_principal_mismatch', detail: principal.adi };
  if (type !== grant.subject.type) return { reason: 'registration_type_mismatch', detail: type };
  return status === 'active' ? null : { reason: 'subject_not_active', detail: status };
}

/**
 * The same for the answer on an evidence file (`verifyEvidenceFile`, `verifyZkevFile`). Null when it says nothing that can be held to anything: the file is not `verified`,
 * it does not show that Accumulate executed the payment, the calls cannot be read, or the payment makes no claims that can be read.
 * A file shows the calls of one leg. When the payment has others, or that is not known, the verdict is at most `partial`, and `legs` and `notShown` say which was seen.
 */
export function checkClaimsOfFile(
  v: { verdict: string; intentProven?: boolean | null; account?: string | null; actionKey: { chainId: string; kernel: string; legIndex: number } | null; instruction: { calls: readonly Asked[] | null; legCount?: number } | null; claims: { state: string; claims?: KernelClaims } | null },
  documents: ClaimDocuments,
): ClaimsCheck | null {
  if (v.verdict !== 'verified' || v.intentProven !== true || v.actionKey === null || !v.instruction?.calls || v.claims?.state !== 'claims') return null;
  const r = checkClaims({ claims: v.claims.claims!, actions: actionsOfCalls(Number(v.actionKey.chainId), v.actionKey.kernel.toLowerCase(), v.instruction.calls), ...documents, ...(v.account ? { payer: v.account } : {}) });
  const [leg, of] = [v.actionKey.legIndex, v.instruction.legCount ?? null];
  if (of === 1) return { ...r, legs: { seen: [leg], of } };
  return {
    ...r, legs: { seen: [leg], of }, verdict: r.verdict === 'agrees' ? 'partial' : r.verdict,
    notShown: [...r.notShown, of === null ? `Whether the payment has other legs. This file shows only leg ${leg} (counted from 0).`
      : `This file shows only leg ${leg} (counted from 0) of ${of} legs of the payment. The others were not seen and were held to nothing, also not to the limits together with this one.`],
  };
}
