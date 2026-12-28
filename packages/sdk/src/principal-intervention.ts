/**
 * AGT-3 (transaction-controls docs/agentic/INTERVENTION.md sections 2, 3 and 5): the principal's interventions on an agent.
 *
 *   revokeGrant       the Grant superseded by a new version with an EMPTY validity (notAfter = notBefore), written through issueGrant
 *                     (so the core profile judges it first and the principal's own page signs it);
 *   revokeAgentKey    the owner's book removes the agent's key from the agent's key page: the existing governance remove_key, on the
 *                     agent's page, signed by the owner's own page (the gateway allows it only when the owner's book governs that book);
 *   cancelByRejectVote a required authority casts a REJECT vote on the pending Accumulate transaction (POST /v1/sign, vote reject), the
 *                     signing data rebuilt and matched to that transaction, vote and signer before the signature exists;
 *   replaceAgent      the old agent's registration retired, a new agent registered and its own Grant issued, by the principal.
 *
 * What none of these can do, stated with every result (DEC-2): before final approval a required authority's reject vote or key removal
 * stops the action; after certification exposure is limited to the exact approved action inside its window; there is no on-chain cancel.
 * A certified approval is never described as revoked.
 *
 * The seat's record (AGT-F135, INTERVENTION.md lines 3-5): each act is held by a named seat with a reason and is recorded in the seat's
 * decision log as `intervention.recorded` (DECISION.md section 9). That record is a named PERSON's act at the seat: the person submits it to
 * the Console (POST /agents/interventions, a person session), and the Console records only an act it has itself read on chain. The SDK holds
 * no person session and records nothing there; every result carries `seatRecord` (exactly the form that route takes), `recordedAtSeat:
 * false` and SEAT_RECORD_STATEMENT. A transaction hash the result does not have is ABSENT from `seatRecord` with a named reason in
 * `seatRecord.absent`, never a placeholder: the Console refuses a record without `txHash` (intervention_tx_invalid).
 */
import { CertenError } from './errors.js';
import { governanceSent, type SentWrite } from './send-state.js';
import { DEFAULT_ACCUMULATE_RPC } from './defaults.js';
import { accumulateNode } from './kernel/node.js';
import { standingEntries, type StandingEntry } from './principal-standing.js';
import { checkCosigning, checkGovernanceSigning } from './signing-check.js';
import { hashGrant } from './core/hashes.js';
import { buildPrincipalEntry, endedBy, endedOperation, issueGrant, PRINCIPAL_ENTRY_REFUSED_BY_CORE, writePrincipalEntrySteps, type PrincipalEntry, type PrincipalEntryKind, type PrincipalSigner, type PrincipalWriteResult } from './principal-entries.js';
import type { EntryOfficers } from './principal-officers.js';
import type { CertenClient } from './client.js';
import { resolveSignTarget } from './sign-target.js';
import type { SignResponse } from './types.js';

/** The revocation model in force (DEC-2), verbatim. Every revoke or cancel result carries it. */
export const EXPOSURE_WINDOW_STATEMENT =
  'Before final approval, a required authority\'s reject vote or key removal stops the action. After certification, exposure is limited to the exact approved action inside its window. No on-chain cancel.';

export const INTERVENTION_MALFORMED = 'INTERVENTION_MALFORMED';
const refuse = (message: string): never => { throw new CertenError(message, 0, INTERVENTION_MALFORMED); };
const isObj = (o: unknown): o is Record<string, unknown> => o !== null && typeof o === 'object' && !Array.isArray(o);
const SEAT = /^seat:[a-z0-9][a-z0-9._-]{0,62}$/;
const PAGE = /^acc:\/\/[a-z0-9][a-z0-9._-]*\.acme(\/[a-z0-9][a-z0-9._-]*)+\/[0-9]+$/;

/** Where the named person submits a seat record (certen-approval-console src/web/app.ts). */
export const SEAT_RECORD_ROUTE = 'POST /agents/interventions';

/** The sentence every intervention result carries next to `seatRecord`. */
export const SEAT_RECORD_STATEMENT =
  'This act is recorded in the seat\'s decision log only when the named person submits seatRecord at the seat (POST /agents/interventions) in a person session; the SDK holds no person session and has not recorded it, and the Console records only an act it reads on chain.';

/** The Console's acts: `revoke` (the Grant ended, with the key half), `replace` (the registration retired), `reject` (a reject vote). */
export type InterventionAct = 'revoke' | 'replace' | 'reject';

/**
 * Why a transaction hash is absent from a seat record:
 *   provider_signing_pending      the identity is provider-signed and the gateway has not returned the transaction hash yet;
 *   gateway_returned_none         the SDK signed and submitted and the gateway's answer named no transaction hash;
 *   tx_hash_unreadable            the gateway's value is neither a 64-hex transaction hash nor a TxID `acc://<hash>@<account>`;
 *   grant_write_not_in_this_call  revokeAgentKey performs the key half only; a revoke's txHash is the Grant write (revokeSeatRecord joins them).
 */
export type SeatRecordAbsenceCode = 'provider_signing_pending' | 'gateway_returned_none' | 'tx_hash_unreadable' | 'grant_write_not_in_this_call';
export interface SeatRecordAbsence { field: 'txHash' | 'keyTxHash'; code: SeatRecordAbsenceCode; detail: string }

/**
 * The form POST /agents/interventions takes: act, subject (the agent ADI), seat, reason, txHash (64 hex: the Accumulate transaction that IS
 * the act), keyTxHash (revoke: the key operation), replacedBy (replace: the successor agent ADI). `absent` is present only when a hash is
 * missing and names which and why; the Console reads only the form's own fields.
 */
export interface SeatRecord {
  act: InterventionAct;
  subject: string;
  seat: string;
  reason: string;
  txHash?: string;
  keyTxHash?: string;
  replacedBy?: string;
  absent?: SeatRecordAbsence[];
}

/** What every intervention result adds: the record for the named person, and that it is not recorded yet. */
export interface SeatRecordPart { seatRecord: SeatRecord; recordedAtSeat: false; seatRecordStatement: string }

const ADI = /^acc:\/\/[a-z0-9][a-z0-9._-]*\.acme$/;
const agentAdi = (v: unknown, what: string): string => {
  const a = typeof v === 'string' ? v.trim().toLowerCase().replace(/\/+$/, '') : '';
  if (!ADI.test(a)) refuse(`${what} must be an agent ADI, acc://<name>.acme`);
  return a;
};

type TxReading = { hash: string } | { absent: SeatRecordAbsence };

/** A gateway's transaction hash read as the Console takes it (64 hex, lower case), or the named reason it is absent. */
function txOf(field: 'txHash' | 'keyTxHash', v: string | undefined, signedBy: 'principal' | 'provider', operation: string): TxReading {
  if (v === undefined || v === '') {
    return signedBy === 'provider'
      ? { absent: { field, code: 'provider_signing_pending', detail: `the identity is provider-signed and the gateway has not returned the transaction hash of ${operation} yet; read it from that operation once submitted` } }
      : { absent: { field, code: 'gateway_returned_none', detail: `the gateway's answer for ${operation} named no transaction hash` } };
  }
  const m = /^(?:acc:\/\/)?(?:0x)?([0-9a-fA-F]{64})(?:@.*)?$/.exec(v.trim());
  if (!m) return { absent: { field, code: 'tx_hash_unreadable', detail: `the gateway returned ${JSON.stringify(v)} for ${operation}, not a 64-hex transaction hash or TxID` } };
  return { hash: m[1]!.toLowerCase() };
}

function seatPart(r: { act: InterventionAct; subject: string; seat: string; reason: string }, hashes: Array<['txHash' | 'keyTxHash', TxReading]>, extra: { replacedBy?: string; absent?: SeatRecordAbsence[] } = {}): SeatRecordPart {
  const record: SeatRecord = { act: r.act, subject: r.subject, seat: r.seat, reason: r.reason };
  const absent: SeatRecordAbsence[] = [...(extra.absent ?? [])];
  for (const [field, h] of hashes) {
    if ('hash' in h) record[field] = h.hash; else absent.push(h.absent);
  }
  if (extra.replacedBy !== undefined) record.replacedBy = extra.replacedBy;
  if (absent.length > 0) record.absent = absent;
  return { seatRecord: record, recordedAtSeat: false, seatRecordStatement: SEAT_RECORD_STATEMENT };
}

/** A person-held act: a named seat and a reason of at least 10 characters (DECISION.md section 6, INTERVENTION.md). */
function act(a: { seat: unknown; reason: unknown }): { seat: string; reason: string } {
  if (typeof a.seat !== 'string' || !SEAT.test(a.seat)) refuse('a named seat is required (seat:<name>)');
  if (typeof a.reason !== 'string' || a.reason.trim().length < 10) refuse('a reason of at least 10 characters is required');
  return { seat: a.seat as string, reason: (a.reason as string).trim() };
}

/** The superseding version of a Grant: version + 1, prior hash = the head's hash, an EMPTY validity starting where the head's starts. */
export function revocationOf(head: unknown, issuedAt: number): Record<string, unknown> {
  if (!isObj(head) || !isObj(head.validity) || typeof head.version !== 'number') refuse('the current Grant head is required');
  const h = head as Record<string, any>;
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) refuse('issuedAt must be Unix seconds');
  let priorHash = '';
  try { priorHash = hashGrant(h); } catch (e) {
    throw new CertenError(`the core refuses the current Grant head: ${(e as Error).message}`, 0, PRINCIPAL_ENTRY_REFUSED_BY_CORE);
  }
  return { ...h, version: h.version + 1, priorHash, issuedAt, validity: { notBefore: h.validity.notBefore, notAfter: h.validity.notBefore } };
}

/** Signs nothing: for judging an entry before a key is used. */
const NO_KEY: PrincipalSigner = { publicKey: '00'.repeat(32), sign: () => '00'.repeat(64) };
const judge = (kind: PrincipalEntryKind, a: { principal: string; page: string }, document: unknown): PrincipalEntry =>
  buildPrincipalEntry({ kind, principal: a.principal, page: a.page, document, signer: NO_KEY });

/**
 * Everything about a revocation in two halves that can be judged without a request or a key: the Grant's superseding version by the core, the key
 * change, and that both halves are about ONE agent. Throws what the halves would throw. Call it before revokeGrant when revokeAgentKey follows:
 * else a mistyped key is refused only when the Grant has already ended. Returns the Grant entry that will be written, for a person to read
 * (its `issuedAt` is the time of this call).
 */
export function reviewRevocation(a: { principal: string; page: string; head: unknown; issuedAt?: number; key?: { agentPage: string; keyHash: string; revocationKeyHash: string }; seat: string; reason: string }): { grant: PrincipalEntry } {
  act(a);
  const grant = revocationOf(a.head, a.issuedAt ?? Math.floor(Date.now() / 1000));
  const subject = agentAdi((grant.subject as { adi?: unknown } | undefined)?.adi, 'the Grant head\'s subject');
  const entry = judge('grant', a, grant);
  if (a.key !== undefined) {
    const agentPage = typeof a.key.agentPage === 'string' ? a.key.agentPage.toLowerCase() : '';
    if (!PAGE.test(agentPage)) refuse('the agent key page must be a key page URL');
    agentKeyRemoval(a.key.keyHash, a.key.revocationKeyHash);
    const of = agentPage.split('/').slice(0, 3).join('/');
    if (of !== subject) refuse(`the two halves revoke different agents (${subject}, ${of})`);
  }
  return { grant: entry };
}

export interface RevokeGrantResult extends PrincipalWriteResult, SeatRecordPart { seat: string; reason: string; exposureWindow: string }

/**
 * Revoke the agent's Grant: write the superseding version with an empty validity (the core judges it; the principal's page signs).
 * `seatRecord`: act revoke, subject the Grant's agent, txHash the Grant write. With the key half (revokeAgentKey), join the two results with
 * revokeSeatRecord into the one record the seat takes. `officers`: they signed `revocationOf(head, issuedAt)`, so `issuedAt` is needed.
 */
export async function revokeGrant(client: CertenClient, a: { principal: string; page: string; head: unknown; issuedAt?: number; signer: PrincipalSigner; seat: string; reason: string; officers?: EntryOfficers }): Promise<RevokeGrantResult> {
  const who = act(a);
  if (a.officers && a.issuedAt === undefined) refuse('officers signed a revocation of one time: give its issuedAt');
  const grant = revocationOf(a.head, a.issuedAt ?? Math.floor(Date.now() / 1000));
  const subject = agentAdi((grant.subject as { adi?: unknown } | undefined)?.adi, 'the Grant head\'s subject');
  const r = await issueGrant(client, { principal: a.principal, page: a.page, grant, signer: a.signer, ...(a.officers ? { officers: a.officers } : {}) });
  const part = seatPart({ act: 'revoke', subject, ...who }, [['txHash', txOf('txHash', r.writeTx, r.writeSignedBy, `the Grant write (operation ${r.writeOperationId})`)]]);
  return { ...r, ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };
}

/** The governance operation that removes the agent's key, as the gateway names it. */
const hash64 = (h: unknown, what: string): string => {
  if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h.replace(/^0x/, '').toLowerCase())) refuse(`${what} must be 64 hex characters`);
  return (h as string).replace(/^0x/, '').toLowerCase();
};

/**
 * The key half of a revocation (AGT-F32): ONE updateKeyPage that ADDS the owner-held revocation key and then REMOVES the agent's key.
 * Accumulate refuses to delete the last key of a book's page 1 (internal/core/execute/v2/chain/update_key_page.go:248), so a remove
 * alone fails on chain for a one-key agent page; with the owner's key added first the page stays usable.
 */
export function agentKeyRemoval(keyHash: string, revocationKeyHash: string): Array<{ type: 'add_key' | 'remove_key'; public_key_hash: string }> {
  const agent = hash64(keyHash, 'the agent key hash');
  const owner = hash64(revocationKeyHash, 'the owner-held revocation key hash');
  if (agent === owner) refuse('the revocation key must not be the agent key');
  return [{ type: 'add_key', public_key_hash: owner }, { type: 'remove_key', public_key_hash: agent }];
}

export interface RevokeKeyResult extends SeatRecordPart { governanceOperationId: string; txHash?: string; agentPage: string; seat: string; reason: string; exposureWindow: string }

/**
 * Remove the agent's key from the agent's key page, signed by the OWNER's page. The signing data is rebuilt and must be exactly an
 * updateKeyPage of the agent's page removing exactly that key, signed by the owner's key on the owner's page; nothing is signed otherwise.
 * `seatRecord`: act revoke, subject the agent page's ADI, keyTxHash this key operation; its txHash is ABSENT (grant_write_not_in_this_call)
 * because a revoke's txHash is the Grant write: join this result with revokeGrant's through revokeSeatRecord.
 */
export async function revokeAgentKey(client: CertenClient, a: { principal: string; page: string; agentPage: string; keyHash: string; revocationKeyHash: string; signer: PrincipalSigner; seat: string; reason: string }): Promise<RevokeKeyResult> {
  const who = act(a);
  const agentPage = typeof a.agentPage === 'string' ? a.agentPage.toLowerCase() : '';
  if (!PAGE.test(agentPage)) refuse('the agent key page must be a key page URL');
  const ops = agentKeyRemoval(a.keyHash, a.revocationKeyHash);
  const subject = agentPage.split('/').slice(0, 3).join('/');
  const created = await client.governance.create({ identity: a.principal, operations: ops, keyPageUrl: agentPage, signerKeyPage: a.page, signerPublicKey: a.signer.publicKey });
  if (created.signing_mode !== 'provider' && created.signing_data) {
    await checkGovernanceSigning(created.signing_data, { adiUrl: agentPage.split('/').slice(0, 3).join('/'), operations: ops, signerPublicKey: a.signer.publicKey, signerKeyPage: a.page });
    const hash = String((created.signing_data as { hash_to_sign?: unknown }).hash_to_sign ?? '');
    const submitted = await client.governance.submitSignature(created.governance_op_id, { signature: a.signer.sign(hash), publicKey: a.signer.publicKey });
    const tx = (submitted as { tx_hash?: string }).tx_hash;
    const part = keyPart(created.governance_op_id, tx, 'principal');
    return { governanceOperationId: created.governance_op_id, ...(tx ? { txHash: tx } : {}), agentPage, ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };
  }
  const part = keyPart(created.governance_op_id, created.tx_hash, 'provider');
  return { governanceOperationId: created.governance_op_id, ...(created.tx_hash ? { txHash: created.tx_hash } : {}), agentPage, ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };

  function keyPart(operationId: string, tx: string | undefined, signedBy: 'principal' | 'provider'): SeatRecordPart {
    const grantHalf: SeatRecordAbsence = { field: 'txHash', code: 'grant_write_not_in_this_call', detail: 'a revoke\'s txHash is the Grant write (revokeGrant); join the two results with revokeSeatRecord(grantResult, keyResult)' };
    return seatPart({ act: 'revoke', subject, ...who }, [['keyTxHash', txOf('keyTxHash', tx, signedBy, `the key operation (governance operation ${operationId})`)]], { absent: [grantHalf] });
  }
}

/**
 * The ONE seat record of a revoke done in two calls (revokeGrant, then revokeAgentKey): txHash from the Grant write, keyTxHash from the key
 * operation, each half's absence carried by name. The halves must be one act: the same agent, seat and reason (refused otherwise).
 */
export function revokeSeatRecord(grantResult: RevokeGrantResult, keyResult: RevokeKeyResult): SeatRecordPart {
  const g = isObj(grantResult) && isObj(grantResult.seatRecord) ? (grantResult.seatRecord as SeatRecord) : null;
  const k = isObj(keyResult) && isObj(keyResult.seatRecord) ? (keyResult.seatRecord as SeatRecord) : null;
  if (g === null || k === null || g.act !== 'revoke' || k.act !== 'revoke') return refuse('revokeSeatRecord takes a revokeGrant result and a revokeAgentKey result');
  const keyHalfOnly = (r: SeatRecord) => (r.absent ?? []).some((x) => x.code === 'grant_write_not_in_this_call');
  if (keyHalfOnly(g) || g.keyTxHash !== undefined || !keyHalfOnly(k) || k.txHash !== undefined) return refuse('revokeSeatRecord takes the revokeGrant result first and the revokeAgentKey result second');
  if (g.subject !== k.subject) refuse(`the two halves revoke different agents (${g.subject}, ${k.subject})`);
  if (g.seat !== k.seat) refuse(`the two halves are held by different seats (${g.seat}, ${k.seat}): one record has one seat`);
  if (g.reason !== k.reason) refuse('the two halves give different reasons: one record has one reason');
  const record: SeatRecord = { act: 'revoke', subject: g.subject, seat: g.seat, reason: g.reason };
  if (g.txHash !== undefined) record.txHash = g.txHash;
  if (k.keyTxHash !== undefined) record.keyTxHash = k.keyTxHash;
  const absent = [...(g.absent ?? []).filter((x) => x.field === 'txHash'), ...(k.absent ?? []).filter((x) => x.field === 'keyTxHash')];
  if (absent.length > 0) record.absent = absent;
  return { seatRecord: record, recordedAtSeat: false, seatRecordStatement: SEAT_RECORD_STATEMENT };
}

export interface RejectVoteOpened extends SeatRecordPart { created: SignResponse; txHash: string; seat: string; reason: string }

/**
 * The first half of a cancel by reject vote, shared by cancelByRejectVote (which then checks and signs with the key it holds) and the MCP tool
 * certen_agent_cancel_by_reject_vote (which holds no key and returns the signing data to be signed elsewhere): the named seat and reason, the
 * agent (`subject`), the pending transaction and the signing page are checked, the REJECT sign request is opened for `publicKey`, and the seat
 * record is built. Nothing is signed here; the caller checks `created.signing_data` against the transaction, the vote and the signer before any
 * signature exists.
 */
export async function openRejectVote(client: CertenClient, a: { identity: string; subject: string; txHash: string; signerUrl: string; publicKey: string; seat: string; reason: string }): Promise<RejectVoteOpened> {
  const who = act(a);
  const subject = agentAdi(a.subject, 'the subject (the agent whose pending transaction is rejected)');
  let tx = '';
  try {
    const t = resolveSignTarget(String(a.txHash));
    if (t.type === 'pending_tx') tx = t.targetId;
  } catch { /* refused below */ }
  if (tx === '') refuse('the pending transaction must be a transaction hash or TxID');
  if (typeof a.signerUrl !== 'string' || !PAGE.test(a.signerUrl.toLowerCase())) refuse('the signing page must be a key page URL');
  const part = seatPart({ act: 'reject', subject, ...who }, [['txHash', { hash: tx }]]);
  const created = await client.sign.create({ type: 'pending_tx', targetId: tx, identity: a.identity, signerUrl: a.signerUrl, publicKey: a.publicKey, vote: 'reject' });
  return { created, txHash: tx, ...who, ...part };
}

export interface CancelResult extends SeatRecordPart { signRequestId: string; status: string; txHash: string; vote: 'reject'; seat: string; reason: string; exposureWindow: string }

/**
 * Cancel by reject vote: a required authority's REJECT on the pending transaction. The reject is a verdict only when the book can no
 * longer reach its threshold; then Accumulate rejects the transaction and nothing executes. It stops an action only before final approval.
 * `subject` is the agent ADI whose pending transaction is rejected (the seat record's subject; required). `seatRecord`: act reject, txHash the
 * pending transaction. In provider signing mode the gateway casts the vote; the Console records the act only once it reads the vote on chain.
 */
export async function cancelByRejectVote(client: CertenClient, a: { identity: string; subject: string; txHash: string; signerUrl: string; signer: PrincipalSigner; seat: string; reason: string }): Promise<CancelResult> {
  const { created, txHash: tx, seat, reason, ...part } = await openRejectVote(client, { identity: a.identity, subject: a.subject, txHash: a.txHash, signerUrl: a.signerUrl, publicKey: a.signer.publicKey, seat: a.seat, reason: a.reason });
  const who = { seat, reason };
  if (created.signing_mode === 'provider' || !created.signing_data) {
    return { signRequestId: created.sign_request_id, status: created.status, txHash: tx, vote: 'reject', ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };
  }
  // The transaction, the vote (reject) and the signer are rebuilt and matched before the signature exists.
  const checked = await checkCosigning(created.signing_data, { transactionHash: tx, signerPublicKey: a.signer.publicKey, signerKeyPage: a.signerUrl, vote: 'reject' });
  const submitted = await client.sign.submitSignature(created.sign_request_id, { signature: a.signer.sign(checked.hashes.toSign), publicKey: a.signer.publicKey });
  return { signRequestId: created.sign_request_id, status: String((submitted as { status?: unknown }).status ?? created.status), txHash: tx, vote: 'reject', ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };
}

/** Something stands on Accumulate already that this replacement would write over, or does not stand where it has to. Nothing was signed or sent. */
export const INTERVENTION_STANDS = 'INTERVENTION_STANDS';
/** A call of several writes ended after a part of them, by something that is no answer of the gateway, such as a key that was removed (`cause` has it), or because Accumulate refused one of them. `guidance` says what is out. */
export const INTERVENTION_STOPPED = 'INTERVENTION_STOPPED';

export interface ReplaceDocuments { principal: string; page: string; retiredRegistration: unknown; newRegistration: unknown; newGrant: unknown; seat: string; reason: string }

/** One of the three writes of a replacement, and how far it is. */
export interface ReplaceWrite {
  entry: PrincipalEntry;
  /** `completed`: it stands on Accumulate. Every other word (`pending_signatures`, `queued`, `submitted`) says that it is out and is not known to have run. */
  status: string;
  /** Accumulate had this very document already, or it waited there: this call did not write it. */
  alreadyThere: boolean;
  accountCreated: boolean;
  createTx?: string;
  writeTx?: string;
  /** Absent when this call did not write it. */
  writeOperationId?: string;
  writeSignedBy?: 'principal' | 'provider';
  /** Operations of earlier calls for this very write that ended without one: what they were to sign is gone, and Accumulate does not show it. */
  insteadOf?: string[];
  /** Another entry of the same agent or Grant that came after this one, in words: that one counts now, and not this. */
  followedBy?: string;
}
export interface ReplaceResult extends SeatRecordPart {
  /** The write that retires the old agent. That it was made does not say that the old agent is retired: `oldAgentRetired` does. */
  retired: ReplaceWrite;
  registered: ReplaceWrite;
  grant: ReplaceWrite;
  /** True only when the retirement stands on Accumulate. */
  oldAgentRetired: boolean;
  /** How far each write is and what is left to do, in plain words. */
  say: string[];
  seat: string;
  reason: string;
  exposureWindow: string;
}

/** `to write`: Accumulate does not have it. `waiting`: it waits there for more signatures. `written`: it stands there. The last two are not written again. */
export interface PlannedWrite {
  entry: PrincipalEntry;
  state: 'to write' | 'waiting' | 'written';
  tx?: string;
  /** Another entry of the same agent or Grant that came after this one, in words: that one counts now. */
  followedBy?: string;
}
export interface ReplacementPlan { retired: PlannedWrite; registered: PlannedWrite; grant: PlannedWrite; notes: string[] }

type Step = 'retired' | 'registered' | 'grant';
const STEPS: readonly Step[] = ['retired', 'registered', 'grant'];
const STEP_NAMES: Record<Step, string> = { retired: 'the retirement of the old agent', registered: 'the registration of the new agent', grant: 'the Grant of the new agent' };

/**
 * Replace: the old agent's registration goes to `retired` (its next version), the new agent is registered under the same principal, and
 * its own Grant is issued (a new grantId: GR-22 keeps a lineage's subject). All three documents are judged by the core before anything is signed or sent.
 *
 * Three writes, one after the other, and Accumulate is read before the first (`accumulateRpc`; default: the public Kermit node). A document that stands or waits there already is not written again, and
 * one that would be a second version beside what stands is refused (`INTERVENTION_STANDS`). It is read again before the second and the third. So after a stop in the middle the SAME call goes on where it
 * stopped. What may still be on its way at the gateway is asked for under the key of the first call, and is answered with the first operation (the gateway keeps a key for a day). When what that operation was to
 * sign is no longer there, it is asked for under a next key, which follows from the operation: only when the gateway says that it still waits for a signature, which it says only of a transaction that
 * Accumulate did not show, and when your node, read again, does not show the document either. The same holds for an operation of an earlier call that failed, such as one that a second signer refused.
 * A write that Accumulate refuses in THIS call ends the call: the writes after it are not made.
 *
 * The old agent's Grant and its key are NOT ended by this: `revokeGrant` and `revokeAgentKey` end them. `say` says so too, and how far each write is: with a page that needs several signatures none
 * of the three has run when this returns.
 *
 * `reviewed`: what `reviewReplacement` or `planReplacement` gave a person to read. Documents with other hashes are refused; without it, nothing ties this call to what was read.
 * `command`: how this very call is written, for the error after a stop; default: words for a program.
 * `seatRecord`: act replace, subject the retired agent, txHash the retirement's write, replacedBy the new agent ADI.
 */
export async function replaceAgent(client: CertenClient, given: ReplaceDocuments & { signer: PrincipalSigner; accumulateRpc?: string; accumulateFetch?: typeof fetch; command?: string; reviewed?: Record<Step, { hash: string } | { entry: { hash: string } }> }): Promise<ReplaceResult> {
  // What is judged is what is written, also when the caller changes its documents during the first write.
  const a = { ...given, ...copied(given) };
  const { who, subject, replacedBy } = replacementParties(a);
  const plan = await planReplacement(a, a);
  for (const step of STEPS) {
    const r = a.reviewed?.[step];
    if (a.reviewed !== undefined && (r === undefined || ('entry' in r ? r.entry.hash : r.hash) !== plan[step].entry.hash)) refuse(`${STEP_NAMES[step]} is another document than the one that was reviewed. Nothing was signed or sent`);
  }
  const documents: Record<Step, unknown> = { retired: a.retiredRegistration, registered: a.newRegistration, grant: a.newGrant };
  const done: Partial<Record<Step, ReplaceWrite>> = {};
  const sent: SentWrite[] = [];
  // From a write that nobody had signed before this call, no earlier call came to a later one.
  let first = false;
  for (const step of STEPS) {
    try {
      done[step] = await makeWrite(client, a, step, documents[step], plan, (w) => { sent.push(w); }, () => { first = true; });
    } catch (thrown) {
      const begun = Object.keys(done).length > 0;
      // What a signer throws says nothing of the writes before it.
      const e = thrown instanceof CertenError || (!begun && sent.length === 0) ? thrown
        : Object.assign(new CertenError(thrown instanceof Error ? thrown.message : String(thrown), 0, INTERVENTION_STOPPED), { cause: thrown });
      if (e instanceof CertenError) {
        const open = e.outcomeUnknown;
        e.followsSending(sent);
        if (open || begun || endedOperation(e)) e.stoppedAt(stopWords({ done, at: step, e, open, plan, first, command: a.command }));
      }
      throw e;
    }
  }
  const { retired, registered, grant } = done as Record<Step, ReplaceWrite>;
  const oldAgentRetired = retired.status === 'completed' && retired.followedBy === undefined;
  const part = seatPart({ act: 'replace', subject, ...who }, [['txHash', txOf('txHash', retired.writeTx, retired.writeSignedBy ?? 'principal', `the retirement write (operation ${retired.writeOperationId ?? 'of an earlier call'})`)]], { replacedBy });
  const say = [
    oldAgentRetired ? `${subject} is retired: its registration says so on Accumulate.`
      : retired.followedBy !== undefined ? `Whether ${subject} is retired has to be looked at: ${STEP_NAMES.retired} ${farAs(retired)}.`
        : `${subject} is NOT retired yet. ${upper(STEP_NAMES.retired)} ${farAs(retired)}. Until it has run, the old agent is active.`,
    ...(['registered', 'grant'] as const).map((s) => `${upper(STEP_NAMES[s])} (${replacedBy}) ${farAs(done[s]!)}.`),
    oldAgentKeeps(a.principal, subject), ...plan.notes,
  ];
  return { retired, registered, grant, oldAgentRetired, say, ...who, exposureWindow: EXPOSURE_WINDOW_STATEMENT, ...part };
}

/** So many operations for one write, each after the end of the one before, and then a person has to look. */
const MOST_OPERATIONS = 20;
/**
 * One of the three writes, unless Accumulate has it. The plan was read before the first; before each later one, and before one is asked for under a next key, it is read again: somebody else can have
 * written meanwhile. `unsigned`: nobody had signed this write before.
 */
async function makeWrite(client: CertenClient, a: ReplaceDocuments & { signer: PrincipalSigner; accumulateRpc?: string; accumulateFetch?: typeof fetch }, step: Step, document: unknown, plan: ReplacementPlan, left: (w: SentWrite) => void, unsigned: () => void): Promise<ReplaceWrite> {
  const insteadOf: string[] = [];
  for (let now = step === 'retired' ? plan[step] : await plannedStep(a, step, plan); ; now = await plannedStep(a, step, plan)) {
    const { entry, state, tx, followedBy } = now;
    const more = { ...(insteadOf.length ? { insteadOf } : {}), ...(followedBy !== undefined ? { followedBy } : {}) };
    if (state !== 'to write') return { entry, status: state === 'written' ? 'completed' : 'pending_signatures', alreadyThere: true, accountCreated: false, ...(tx ? { writeTx: tx } : {}), ...more };
    try {
      const idempotencyKey = `certen-replace-${entry.hash.replace(/^0x/, '')}${insteadOf.length ? `-after-${insteadOf.at(-1)}` : ''}`;
      const { writeStatus, ...w } = await writePrincipalEntrySteps(client, { kind: entry.kind, principal: a.principal, page: a.page, document, signer: a.signer, idempotencyKey }, left, insteadOf.length ? undefined : unsigned);
      left(governanceSent(w.writeOperationId, w.writeTx));
      if (writeStatus === 'failed') throw endedBy(new CertenError(`Accumulate refused ${STEP_NAMES[step]} (${byWhich({ ...w, status: writeStatus, alreadyThere: false })}), so it was not written.`, 0, INTERVENTION_STOPPED), w.writeOperationId, 'refused');
      return { ...w, status: writeStatus, alreadyThere: false, ...more };
    } catch (e) {
      const end = e instanceof CertenError ? endedOperation(e) : undefined;
      if (end === undefined || end.how === 'refused' || insteadOf.includes(end.id) || insteadOf.length + 1 >= MOST_OPERATIONS) throw e;
      insteadOf.push(end.id);
    }
  }
}
/** This write as Accumulate shows it now. What the same reading shows of the later ones goes into `plan`, for whoever is told how far they are. */
async function plannedStep(a: ReplaceDocuments & { accumulateRpc?: string; accumulateFetch?: typeof fetch }, step: Step, plan: ReplacementPlan): Promise<PlannedWrite> {
  const read = await judgedPlan(a, a, `${upper(STEP_NAMES[step])} was not written.`);
  for (const later of STEPS.slice(STEPS.indexOf(step) + 1)) {
    try { plan[later] = read[later](); } catch (e) { if (!(e instanceof CertenError)) throw e; } // said when its turn comes
  }
  return plan[step] = read[step]();
}

const upper = (s: string): string => s[0]!.toUpperCase() + s.slice(1);
const byWhich = (w: ReplaceWrite): string => [w.writeOperationId && `governance operation ${w.writeOperationId}`, w.writeTx && `transaction ${w.writeTx}`].filter(Boolean).join(', ');
/** How far a write is, never more than what is known. */
function farAs(w: ReplaceWrite): string {
  const instead = w.insteadOf?.length ? `in place of governance operation ${w.insteadOf.join(', ')}, which ended without a write that Accumulate shows` : '';
  const by = byWhich(w) || instead ? ` (${[byWhich(w), instead].filter(Boolean).join('; ')})` : '';
  if (w.status === 'completed') return `stands on Accumulate${by}${w.followedBy ? `, but another entry came after it, and that one counts: ${w.followedBy}` : ''}`;
  if (w.status === 'pending_signatures') return `waits for more signatures${by}`;
  if (w.status === 'queued') return `stands in line at the gateway behind another write to the same account${by}`;
  return `was sent and is not known to have run, status ${JSON.stringify(w.status)}${by}`;
}
/** What a replacement does not end, and what does. */
const oldAgentKeeps = (principal: string, old: string): string => `The Grant and the key of ${old} are not ended by this and stay valid: what is signed with that key and needs no approval seat is not stopped. To end both: `
  + `certen agent revoke --identity ${principal} --grant <file of its Grant> --agent-page <its key page> --agent-key-hash <hash of its key> --revocation-key-hash <hash of a key of yours> --seat <seat> --reason <why> --sign-with <key>`;

/**
 * After a stop: what goes on, which writes are out and which are left. "Not made" is said only of what cannot be on its way: by what Accumulate showed last (`plan`), and only when nobody had come so far
 * before this call (`first`).
 */
function stopWords(x: { done: Partial<Record<Step, ReplaceWrite>>; at: Step; e: CertenError; open: boolean; plan: ReplacementPlan; first: boolean; command: string | undefined }): string {
  const { done, at, e, open, plan, first, command } = x;
  const end = endedOperation(e), op = end?.id ?? e.sent?.at(-1)?.id;
  const stands = e.code === INTERVENTION_STANDS;
  const again = command ? 'run the same command again, with the same files' : 'make the same call again, with the same three documents and the same signer';
  const reads = 'It reads Accumulate first, writes nothing that is there, and meets what may be on its way under the same key.';
  const seen = (s: Step): string => (plan[s].state === 'written' ? 'stands on Accumulate' : 'waits for more signatures') + (plan[s].tx ? ` (transaction ${plan[s].tx})` : '');
  const [out, left] = [STEPS.filter((s) => !done[s] && plan[s].state !== 'to write' && !(s === at && open)), STEPS.filter((s) => !done[s] && plan[s].state === 'to write' && !(s === at && (open || end !== undefined || stands)))];
  const names = (xs: readonly Step[]): string => xs.map((s) => STEP_NAMES[s]).join(' and ');
  return [
    // The same call would meet the same thing again: the way on is in the message.
    stands ? `The message says what stands in the way and what to do. The same ${command ? 'command' : 'call'} stops here again until that is done.`
      : end?.how === 'refused' ? `To go on, look first why Accumulate refused it (governance operation ${end.id}), and then ${again}. ${reads} It asks for a new operation then.`
        : `To go on, ${again}. ${reads}`,
    ...(e.code === 'IDEMPOTENCY_KEY_MISMATCH' ? ['The gateway has this very write from another signer or for another page. It goes on with that signer, or by itself as soon as Accumulate shows the write. Do not write it in another way: a second one beside it would spoil both for good.'] : []),
    ...(stands ? [] : ['Do not make new versions of the documents for it.']),
    'A replacement is three writes, and this one stopped in the middle.',
    ...STEPS.flatMap((s) => (done[s] ? [`Out: ${STEP_NAMES[s]}, which ${farAs(done[s]!)}.`] : out.includes(s) ? [`Out: ${STEP_NAMES[s]}, which ${seen(s)}.`] : [])),
    ...(open ? [`Not known: ${STEP_NAMES[at]}, which may have been sent${op ? ` (governance operation ${op})` : ''}.`] : []),
    ...(end !== undefined && !open ? [`Ended without a write: ${STEP_NAMES[at]}.`] : []),
    ...(left.length ? [first ? `Not made: ${names(left)}.` : `Not looked at: ${names(left)}. An earlier call may have sent ${left.length > 1 ? 'them' : 'it'}, so do not write ${left.length > 1 ? 'them' : 'it'} in another way.`] : []),
    // Last, with nothing behind it that would be copied with it.
    ...(command && !stands ? [`The command that goes on: ${command}`] : []),
  ].join(' ');
}

function copied(a: ReplaceDocuments): Pick<ReplaceDocuments, 'retiredRegistration' | 'newRegistration' | 'newGrant'> {
  const copy = (doc: unknown, what: string): unknown => {
    try { return structuredClone(doc); } catch { return refuse(`${what} is not JSON: it has something in it that cannot be copied, such as a function`); }
  };
  return { retiredRegistration: copy(a.retiredRegistration, 'the retired registration'), newRegistration: copy(a.newRegistration, 'the new registration'), newGrant: copy(a.newGrant, 'the new Grant') };
}

/**
 * Everything about a replacement that can be judged without a request or a key: the act, and all three documents by the core. NOT judged: whether they
 * follow what stands on Accumulate (`planReplacement` does that). Throws what replaceAgent would throw; returns the three entries that will be written, for a person to
 * read, and `notes`: what a person should not miss in them.
 */
export function reviewReplacement(a: ReplaceDocuments): { retired: PrincipalEntry; registered: PrincipalEntry; grant: PrincipalEntry; notes: string[] } {
  const { notes } = replacementParties(a);
  return { retired: judge('registration', a, a.retiredRegistration), registered: judge('registration', a, a.newRegistration), grant: judge('grant', a, a.newGrant), notes };
}

/**
 * `reviewReplacement`, and then what stands on Accumulate: which of the three is there already, which waits for signatures, and which is left to write. Reads only. Refused with `INTERVENTION_STANDS`:
 * a retirement that is not the next version of the registration that stands, another registration of the new agent, and another Grant with this grantId. Refused by name too when the node does not say it.
 */
export async function planReplacement(a: ReplaceDocuments, o: { accumulateRpc?: string; accumulateFetch?: typeof fetch } = {}): Promise<ReplacementPlan> {
  const p = await judgedPlan(a, o, 'Nothing was signed or sent.');
  return { retired: p.retired(), registered: p.registered(), grant: p.grant(), notes: p.notes };
}

/** What stands, read once, and the judgement of each write by it. `nothing`: what a refusal says of the call it ends. */
async function judgedPlan(a: ReplaceDocuments, o: { accumulateRpc?: string; accumulateFetch?: typeof fetch }, nothing: string): Promise<Record<Step, () => PlannedWrite> & { notes: string[] }> {
  const { notes, ...entries } = reviewReplacement(a);
  const node = accumulateNode(o.accumulateRpc ?? DEFAULT_ACCUMULATE_RPC, o.accumulateFetch ? { fetch: o.accumulateFetch } : {});
  const book = a.page.toLowerCase().replace(/\/[0-9]+$/, '');
  const stop = (why: string): never => { throw new CertenError(`${why} ${nothing}`, 0, INTERVENTION_STANDS); };
  const subjects = await standingEntries(node, entries.retired.account, book, 'registration', nothing);
  const grants = await standingEntries(node, entries.grant.account, book, 'grant', nothing);
  const about = (e: StandingEntry): string => `version ${JSON.stringify(e.document.version ?? null)} (${e.hash}, transaction ${e.tx}${e.waits ? ', which waits for more signatures' : ''})`;
  /** `same`: every entry of this agent or this Grant. */
  const here = (entry: PrincipalEntry, same: readonly StandingEntry[]): PlannedWrite | null => {
    const at = same.findIndex((x) => x.hash === entry.hash), e = same[at];
    if (!e) return null;
    const after = e.waits ? undefined : same.slice(at + 1).filter((x) => x.hash !== entry.hash).at(-1);
    return { entry, state: e.waits ? 'waiting' : 'written', tx: e.tx, ...(after ? { followedBy: `${about(after)}, ${saysOf(after)}` } : {}) };
  };
  const [old, next] = [a.retiredRegistration, a.newRegistration] as Array<Record<string, unknown>>;
  const ofAdi = (d: Record<string, unknown>): StandingEntry[] => subjects.filter((e) => e.document.adi === d.adi);
  /** The registration that is retired stands there from before the first write on. An answer without it is no answer: Accumulate may be moving the identity, and then "nothing there" would be taken for leave to write a second entry. */
  const seen = (): void => {
    if (ofAdi(old!).length === 0) stop(`${node.host} shows no registration of ${String(old!.adi)} in ${entries.retired.account}, where it has to stand, so what else it does not show is not known. Accumulate may be moving the identity to another partition, or the node may not have all of it.`);
  };

  return {
    notes,
    retired: () => here(entries.retired, ofAdi(old!)) ?? ((): PlannedWrite => {
      const mine = ofAdi(old!), waits = mine.find((e) => e.waits), head = mine.filter((e) => !e.waits).at(-1);
      if (!head) return stop(`${node.host} shows no registration of ${String(old!.adi)} in ${entries.retired.account}, so there is none to retire. Is that the right agent, and the right Accumulate node?`);
      if (waits) return stop(`Another change of the registration of ${String(old!.adi)} waits for signatures: ${about(waits)}. Let it finish or end first.`);
      if (head.document.status === 'retired') return stop(`${String(old!.adi)} is retired already, by ${about(head)}, and nothing can follow a retirement. To go on with an earlier replacement, give the documents of then.`);
      if (head.hash !== old!.priorHash || old!.version !== Number(head.document.version) + 1) {
        return stop(`The retired registration does not follow what stands: ${about(head)}. It has to be version ${Number(head.document.version) + 1} with that hash as its priorHash; it is version ${JSON.stringify(old!.version)} with ${JSON.stringify(old!.priorHash)}. Written, it would spoil the registration for good.`);
      }
      return { entry: entries.retired, state: 'to write' };
    })(),
    registered: () => here(entries.registered, ofAdi(next!)) ?? ((): PlannedWrite => {
      seen();
      const other = ofAdi(next!).at(-1);
      return other ? stop(`${String(next!.adi)} has another registration already: ${about(other)}. A second one beside it would spoil both for good. If that one is right, give it as the new registration; else change it with certen agent register.`) : { entry: entries.registered, state: 'to write' };
    })(),
    grant: () => {
      const id = (a.newGrant as Record<string, unknown>).grantId, same = grants.filter((e) => e.document.grantId === id), there = here(entries.grant, same);
      if (there) return there;
      seen();
      const other = same.at(-1), now = ofAdi(next!).at(-1);
      if (other) return stop(`There is another Grant ${JSON.stringify(id)} already: ${about(other)}. A second one beside it would spoil both for good. If that one is right, give it as the new Grant; else take another grantId.`);
      return now && now.document.status !== 'active' ? stop(`${String(next!.adi)} is no longer active: ${about(now)}, ${saysOf(now)}. A Grant for it would do nothing.`) : { entry: entries.grant, state: 'to write' };
    },
  };
}
/** What a later entry says, so far as it matters for one before it. */
function saysOf({ document: d }: StandingEntry): string {
  if (typeof d.status === 'string') return `status ${JSON.stringify(d.status)}`;
  const ends = isObj(d.validity) ? d.validity.notAfter : undefined;
  return typeof ends !== 'number' ? 'with no end that can be read' : ends * 1000 <= Date.now() ? `a Grant that has ended (notAfter ${ends})` : `valid until notAfter ${ends}`;
}

function replacementParties(a: Omit<ReplaceDocuments, 'principal' | 'page'>) {
  const who = act(a);
  if (!isObj(a.retiredRegistration) || a.retiredRegistration.status !== 'retired') refuse('the old agent\'s registration must be its next version with status retired');
  if (!isObj(a.newRegistration) || !isObj(a.newGrant)) refuse('the new registration and the new Grant are required');
  const nr = a.newRegistration as Record<string, any>;
  const ng = a.newGrant as Record<string, any>;
  const old = a.retiredRegistration as Record<string, any>;
  const subject = agentAdi(old.adi, 'the retired registration\'s ADI');
  const replacedBy = agentAdi(nr.adi, 'the new registration\'s ADI');
  if (replacedBy === subject) refuse('the new agent must be another ADI than the retired one');
  if (!isObj(ng.subject) || ng.subject.adi !== nr.adi) refuse('the new Grant must name the new agent as its subject');
  // A first version follows nothing: beside the registration that stands it would be a fork, and no reader would call the old agent retired.
  if (typeof old.version === 'number' && old.version < 2) refuse('the retired registration is a version 1: it has to be the next version of the one that stands, with that one\'s hash as its priorHash');
  for (const [doc, what] of [[nr, 'registration'], [ng, 'Grant']] as const) if (typeof doc.version === 'number' && doc.version > 1) refuse(`the new ${what} is a version ${doc.version}: that of a new agent is its first, version 1`);
  // Both would be written, and would leave the principal without a working agent. What they should be instead is not guessed.
  if (nr.status === 'retired') refuse('the new registration is itself retired, so the new agent could do nothing');
  if (nr.status !== 'active') refuse(`the new registration has the status ${JSON.stringify(nr.status)}, and only an active agent can do anything`);
  if (Array.isArray(nr.submitters) && nr.submitters.some((s) => typeof s === 'string' && s.trim().toLowerCase().replace(/\/+$/, '') === subject)) refuse(`the new registration names the old agent ${subject} among its submitters, so the old one could act for the new one`);
  const ends = isObj(ng.validity) ? ng.validity.notAfter : undefined;
  if (typeof ends === 'number' && ends * 1000 <= Date.now()) refuse(`the new Grant has already ended (notAfter ${ends}), so the new agent could do nothing`);
  const begins = isObj(ng.validity) ? ng.validity.notBefore : undefined;
  const notes = typeof begins === 'number' && Number.isSafeInteger(begins) && begins < 1e11 && begins * 1000 > Date.now()
    ? [`The new Grant begins only at ${new Date(begins * 1000).toISOString().replace('.000Z', 'Z')}: until then the new agent can do nothing.`] : [];
  return { who, subject, replacedBy, notes };
}
