import { readFileSync, statSync } from 'node:fs';
import { EXPOSURE_WINDOW_STATEMENT, openRejectVote } from '@certen.io/sdk';
import { CertenError, CertenSigningDataError, describeKernelEnd, intentOutcome, isScopeRefusal, kernelEffectsOpen, resolveSignTarget, fetchSharedProof, decodeSharedBundle, checkIntentSigning, checkCosigning, inspectSigningData, WEBHOOK_DELIVERY_STATUSES, type SigningSummary } from '@certen.io/sdk';
import { DEFAULT_ACCUMULATE_RPC, KERNEL_V4_ENDS_AT_LEVEL, KERNEL_V5_BEGINS_AT_LEVEL, readAccountPartition, readUpdateLevel, type CertenClient, type KernelAccount, type KernelReleaseList, type KernelReviewContext, type WebhookDeliveryStatus } from '@certen.io/sdk';
import { assertChainUsable, assertIntentChains, enabledChainReport } from './chains.js';
import { ACCUMULATE_RPC_ENV_VAR, voidsSeenOf, runKernelControlOpen, runKernelNext, runKernelSetupPlan, runReadinessTool, runReceiptTool, shareSource } from './agent-tools.js';
import { assertKernelLegs, assertLegAmounts } from './amounts.js';
import { withDestinationNote, withDestinationNotes } from './destination.js';
import {
  runChainBalanceTool, runCreditsTopupTool, runGasDripTool, runIdentityReadinessTool, runIntentQuoteTool,
} from './gateway-tools.js';

/**
 * Tool definitions, split into two tiers.
 *
 * READ tools are always available. WRITE tools are only registered when `CERTEN_MCP_ALLOW_WRITES=1`
 * — the gate is at the server level, not in a prompt. A tool that is never registered cannot be
 * called by a confused model, a prompt injection, or a bug; a tool that is registered with
 * "please don't call this" in its description can be called by all three.
 *
 * Three invariants hold across this file, and `test/tiers.test.ts` enforces each:
 *
 *   1. **No tool ever accepts a private key or produces a signature.** The signing flow is: open an
 *      intent, receive `hash_to_sign`, sign it wherever the key actually lives, submit the
 *      signature. The server sees the hash and the signature — never the key. The SDK's central
 *      guarantee is that your key never reaches it, and a server that autonomously held one would
 *      undo that.
 *   2. **Every write tool requires `confirm: true`.** Without it the tool returns a description of
 *      what it *would* do and changes nothing.
 *   3. **No tool takes a JSON-RPC node to call.** A parameter naming a node (`rpc`, …) would let a
 *      prompt-injected model make this server probe whatever network it sits in. Where a check needs a
 *      node's answer (the execution chain's block header), the CALLER fetches it and passes the answer
 *      in; where the server must call one (Accumulate, for the independent key page read), the operator
 *      configures it (`CERTEN_ACCUMULATE_RPC`) or it is the SDK's fixed default. A proof SHARE
 *      link is the only URL-shaped thing a caller hands over, and it does not choose a host either:
 *      `certen_proof_open_shared` takes only its token and asks this server's own gateway;
 *      `certen_proof_verify` opens a link only on this server's gateway or an origin its operator listed
 *      (`CERTEN_SHARE_ORIGINS`), refuses a redirect off it, and sends a bare token to this server's
 *      gateway. So no tool lets a caller choose what the server connects to. The test names every
 *      parameter that looks like a URL, so a new one is a visible decision.
 *
 * There is deliberately NO tool that funds the ORGANISATION, in either tier. Balance and obligations are
 * readable so an agent can say what work will cost and why a call was refused — but opening a payment or
 * registering a payer address is spending on the operator's behalf, and an agent that could do it
 * would be an agent that can move money. Those stay on the portal and the CLI, where a human is
 * present. Reading is explanation; the remedy belongs to the person.
 *
 * Two write-tier tools do spend, and the difference is whose money: `certen_credits_topup` and `certen_gas_drip`
 * draw on the PLATFORM's sponsor account, never on the organisation's balance. They are the narrowest spending
 * a tool can offer: the gateway ships them OFF, limits each request and each day, and takes no destination and no
 * amount from the caller (credits go to the identity's own key page; the drip goes to the identity's own account
 * in the operator's amount). Here they are write-tier, `confirm:true`, and return the Idempotency-Key they used so
 * that a retry can never be a second draw.
 */

export type Tier = 'read' | 'write';

/** The registration that the id names, when its account is the one that was named too, on the chain that was named: one address stands on several chains. An id alone would stop the wrong payer without anybody seeing it. */
async function payerToStop(c: CertenClient, a: Record<string, unknown>): Promise<KernelAccount> {
  const id = s(a, 'id').toLowerCase(), named = s(a, 'kernel').toLowerCase();
  const { data } = await c.kernelAccounts.list().catch((e: unknown) => {
    if (!isScopeRefusal(e)) throw e;
    throw new CertenError('This API key may not list the kernel accounts that the organization pays for: it lacks the scope billing:read, so the account cannot be compared. Nothing was stopped. The person can run `certen login` again.', 403, 'KERNEL_PAYER_SCOPE_MISSING');
  });
  const k = data.find((x) => x.id === id);
  if (!k) {
    throw new CertenError(`${id} is not among the kernel accounts that the organization pays for now. ${data.length >= 500
      ? 'The list holds only the 500 newest: it can be an older one, or its paying is over already. The person can stop an older one with `certen kernel stop <id>`.'
      : 'Its paying can be over already: read certen_kernel_accounts again.'} Nothing was stopped.`, 0, 'KERNEL_REGISTRATION_NOT_LISTED');
  }
  const chain = Number(a.chain_id);
  if (chain !== k.chain_id || ![k.address, k.kernel].some((x) => x?.toLowerCase() === named)) {
    throw new CertenError(`${id} is the registration of ${k.address ?? k.kernel} on chain ${k.chain_id}, and ${named} on chain ${String(a.chain_id)} was named. Nothing was stopped. Ask the person which of the two they mean.`, 0, 'KERNEL_REGISTRATION_DIFFERS');
  }
  return k;
}

export interface ToolDef {
  name: string;
  /** Visibility gate: whether this tool is registered at all without CERTEN_MCP_ALLOW_WRITES=1. */
  tier: Tier;
  /**
   * Confirmation gate: whether this tool CHANGES something, and so must be called twice.
   *
   * Deliberately independent of `tier`. The admin read tools sit in the write tier because they
   * enumerate credentials and belong behind the same door as rotating them — but there is nothing
   * to confirm about a list, and demanding confirm:true for a read would train a model to pass it
   * reflexively, which is exactly the habit the gate exists to prevent.
   */
  mutates: boolean;
  /**
   * For a mutating tool: may it destroy or overwrite something that cannot be got back? (MCP `destructiveHint`.)
   * True for anything that revokes, retires, rotates, overwrites, or sends a signature that executes on chain. False for a tool that only
   * adds (opens an intent, registers an address, redelivers a webhook). Ignored for a tool that does not mutate.
   */
  destructive?: boolean;
  /**
   * For a mutating tool: does calling it again with the same arguments leave the world as the first call did? (MCP `idempotentHint`.)
   * Claimed only where the gateway makes it so (a second revoke finds the key already gone); never for a call that would open a second
   * intent, deliver again, or whose spent id is refused rather than replayed. Ignored for a tool that does not mutate.
   */
  idempotent?: boolean;
  /** For a mutating tool: what the call would change, read and shown before it is confirmed. Its fields go into the unconfirmed answer; a refusal here is the answer. */
  preview?: (client: CertenClient, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  description: string;
  /** The gateway operation this reaches, as `METHOD /path` — checked against the vendored spec. */
  endpoint: string;
  /**
   * Further operations a COMPOSITE tool reaches, in the same `METHOD /path` form.
   *
   * A tool that answers one question by making several calls would otherwise understate what it
   * touches, and `endpoint` alone would quietly become a half-truth as soon as the first composite
   * tool landed. Every entry here is checked against the vendored spec and against the read-tier
   * scope rule exactly as `endpoint` is, so declaring more can only ever constrain a tool further.
   */
  alsoReaches?: string[];
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  /**
   * `env` is the configuration the server was started with (`createHandlers({ env })`), for the settings that belong to the operator and never to
   * a caller. A tool that predates it reads `process.env` through `chains.ts`; the same object in production, and the reason new tools take it:
   * a test can say what the operator configured without touching the process.
   */
  run: (client: CertenClient, args: Record<string, unknown>, env?: NodeJS.ProcessEnv) => Promise<unknown>;
}

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

/** Every write tool carries this, and refuses to act without it. */
const CONFIRM = {
  type: 'boolean',
  description:
    'Must be true to actually perform this action. Call once without it to see exactly what would '
    + 'happen, then call again with confirm:true. This is a deliberate stop before an irreversible step.',
};

function s(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v.length === 0) throw new Error(`missing required string: ${key}`);
  return v;
}

const MAX_EVIDENCE_FILE = 64 * 1024 * 1024;
/** The bytes of a plain file on this machine. A path to another machine is refused before it is opened, as every address is that a model could name; no error says what a file holds. */
function localFile(path: string): Uint8Array {
  const unreadable = (why: string) => new CertenError(`The evidence file cannot be read: ${why}.`, 0, 'EVIDENCE_FILE_UNREADABLE');
  if (/^[\\/]{2}/.test(path) || /^[a-z][a-z0-9+.-]+:/i.test(path)) throw unreadable('it has to be a path on the machine of this server');
  const at = statSync(path, { throwIfNoEntry: false });
  if (!at?.isFile()) throw unreadable('there is no such file');
  if (at.size > MAX_EVIDENCE_FILE) throw unreadable('it is larger than any evidence file');
  try { return readFileSync(path); } catch { throw unreadable('this server may not open it'); }
}

function optS(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function optN(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'number' ? v : undefined;
}

// ── read tier ───────────────────────────────────────────────────────────────────────────────────

const READ_TOOLS: ToolDef[] = [
  {
    name: 'certen_identity_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/identity/{id}',
    description:
      'Fetch one identity by id. Check `can_sign` before assuming the identity can authorize '
      + 'anything: provisioning is asynchronous, so an identity can exist while still unable to sign.',
    inputSchema: {
      type: 'object',
      properties: { identityId: str('Identity UUID') },
      required: ['identityId'],
      additionalProperties: false,
    },
    run: (c, a) => c.identity.get(s(a, 'identityId')),
  },
  {
    name: 'certen_portfolio_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/portfolio',
    description: 'Balances across every identity and chain in the organization. Optionally filtered to one identity.',
    inputSchema: {
      type: 'object',
      properties: { identityId: str('Optional identity UUID to filter to') },
      additionalProperties: false,
    },
    run: (c, a) => c.portfolio.get(optS(a, 'identityId')),
  },
  {
    name: 'certen_pricing',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/pricing',
    description:
      'Everything CERTEN charges for and what it costs, in one call. Start here when asked what an '
      + 'operation costs or whether the organization can afford it — the sku names are not guessable '
      + '(it is `identity.provision`, not `identity.create`), and this is the only place they are '
      + 'published. `mode` decides how to read the price: `flat` means `platform_fee_usd` is the '
      + 'whole charge, `quoted` means gas is measured at execution and added, so treat that number '
      + 'as a floor and never quote it to a user as a total. `chain: "*"` applies to any chain '
      + 'without an entry of its own. For a binding price on specific work, follow with certen_quote.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.billing.pricing(),
  },
  {
    name: 'certen_quote',
    tier: 'read',
    mutates: false,
    endpoint: 'POST /v1/quote',
    description:
      'A binding price for one specific piece of work. Free, and the answer holds: pass the returned '
      + '`quote_id` when opening the transaction and that is the charge regardless of what gas does '
      + 'in between. Single-use and short-lived, so ask when ready to act, not while exploring — use '
      + 'certen_pricing for that. Get `sku` from certen_pricing rather than guessing it. Worth '
      + 'reporting `computation.gas_estimate_basis` when it is `class_thin`: the estimate is '
      + 'indicative and can move materially. This is a price-book quote for one sku on one chain. To '
      + 'learn what a whole intent would cost and whether the gateway would admit it, with nothing '
      + 'held and no `quote_id`, use certen_intent_quote instead (an estimate, not a quote).',
    inputSchema: {
      type: 'object',
      properties: {
        chain: str('Chain the work executes on, e.g. base-sepolia'),
        sku: str('Operation to price, e.g. identity.provision. Names come from certen_pricing.'),
        proofClass: str('on_cadence (batched, cheaper) or on_demand (immediate). Default on_cadence.'),
        legCount: num('Number of legs in the intent. Default 1.'),
      },
      required: ['chain'],
      additionalProperties: false,
    },
    run: async (c, a) => c.billing.quote({
      chain: await assertChainUsable(c, s(a, 'chain')),
      sku: optS(a, 'sku'),
      proofClass: optS(a, 'proofClass') as 'on_demand' | 'on_cadence' | undefined,
      legCount: optN(a, 'legCount'),
    }),
  },
  {
    name: 'certen_billing_balance',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/balance',
    description:
      'What the organization can spend, and what is actually left after work already committed. '
      + 'Gate on `remaining_usd`, NOT on `spendable_usd`: a multi-signature intent is charged when '
      + 'quorum is reached, which can be weeks after it was opened, so an account can show a healthy '
      + 'spendable balance that is entirely spoken for and still be refused. This one call answers '
      + '"can I afford this" — reach for certen_billing_obligations only to see WHICH intents '
      + 'claimed it. Also carries the credit terms: `credit.suspends_at_usd` is the drawdown at '
      + 'which service stops, so a top-up can happen before the refusal rather than after.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.billing.balance(),
  },
  {
    name: 'certen_billing_ledger',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/ledger',
    description:
      'Every balance change on this organization, newest first — the append-only double-entry record '
      + 'behind the balance. Use it to answer "where did my money go" and to reconcile a period. '
      + 'Corrections appear as new REVERSING entries rather than edits, so a negative entry beside a '
      + 'positive one of the same size is a correction, not a duplicate charge. Amounts are signed: '
      + 'negative leaves the account.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: num('How many entries. Default 50, max 200.'),
        offset: num('Skip this many, for paging.'),
      },
      additionalProperties: false,
    },
    run: (c, a) => c.billing.ledger({ limit: optN(a, 'limit'), offset: optN(a, 'offset') }),
  },
  {
    name: 'certen_billing_receipts',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/receipts',
    description:
      'Signed receipts for every charge, payment, refund and adjustment, newest first. Each carries '
      + '`signed` and `logged`: `logged` means it is in the transparency log and an inclusion proof '
      + 'can be fetched, and certen_billing_receipt will return one only for those. Use this to find '
      + 'a receipt id, then certen_billing_receipt for the evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: num('How many receipts. Default 50, max 200.'),
        offset: num('Skip this many, for paging.'),
      },
      additionalProperties: false,
    },
    run: (c, a) => c.billing.receipts({ limit: optN(a, 'limit'), offset: optN(a, 'offset') }),
  },
  {
    name: 'certen_billing_receipt',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/receipts/{id} (+ /proof)',
    description:
      'One receipt with its evidence: the ed25519 signature (CERTEN issued this), the computation '
      + 'inputs (the amount follows from measured gas, a hashed price book and a signed FX rate), '
      + 'and — with includeProof — the transparency-log inclusion proof (CERTEN did not later hide '
      + 'or edit it). Do NOT present the `verification` block as independent confirmation: it is '
      + 'CERTEN checking its own work, and its value is only that each check is reproducible from '
      + 'published data. When reporting whether a receipt is anchored, read `proof.covering_head`, '
      + 'NOT `proof.head` — the head at this tree size may not itself be anchored while a later '
      + 'anchored root still commits to the leaf, so `head` reads "unanchored" for any receipt '
      + 'between anchors. Trust `anchor_block_time` as exact only when `timestamp_attested` is true.',
    inputSchema: {
      type: 'object',
      properties: {
        receiptId: str('Receipt id, from certen_billing_receipts'),
        includeProof: bool('Also fetch the inclusion proof. Only for receipts with logged: true.'),
      },
      required: ['receiptId'],
      additionalProperties: false,
    },
    run: async (c, a) => {
      const id = s(a, 'receiptId');
      const receipt = await c.billing.receipt(id);
      if (a.includeProof !== true) return receipt;
      // Folded into one tool rather than two: an agent asking "prove this charge" wants both, and
      // a missing proof is an ordinary state (not yet logged) that must not lose it the receipt.
      try {
        return { ...receipt, proof: await c.billing.receiptProof(id) };
      } catch {
        return {
          ...receipt,
          proof: null,
          proof_unavailable:
            'Not in the transparency log yet. The receipt and its signature stand; an inclusion '
            + 'proof becomes available once it is logged.',
        };
      }
    },
  },
  {
    name: 'certen_billing_verify_receipt',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/receipts/{id} + /proof + /v1/transparency/heads/{treeSize}',
    description:
      'Check a receipt against independently published data and return a per-check report. Use this '
      + 'rather than the `verification` block on the receipt itself: that block is CERTEN checking '
      + 'CERTEN, while this recomputes the digest, verifies the signature against the PUBLISHED key '
      + 'set, folds the audit path, and compares the result with a tree head fetched separately. '
      + 'Report `verified` only when it is true AND `complete` is true — a `skipped` check means a '
      + 'check could not be run, which is NOT a pass, and telling a user their receipt "verified" on '
      + 'the strength of skipped checks would be the worst possible error here.',
    inputSchema: {
      type: 'object',
      properties: { receiptId: str('Receipt id, from certen_billing_receipts') },
      required: ['receiptId'],
      additionalProperties: false,
    },
    run: (c, a) => c.billing.verifyReceipt(s(a, 'receiptId')),
  },
  {
    name: 'certen_proof_open_shared',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/proof/shared/{token}',
    description:
      'Read a proof someone shared with you, from the share link they sent. Needs no API key and no '
      + 'CERTEN account — requiring a credential to verify a CERTEN proof would defeat the purpose '
      + 'of sharing one. Pass the link exactly as received; the token is extracted from it. A 410 '
      + 'means the link was real and is now revoked, expired, or out of views, so the right response '
      + 'is to ask for a fresh link — NOT to tell the user the proof does not exist.',
    inputSchema: {
      type: 'object',
      properties: {
        link: str('The share link as received, or the bare token'),
      },
      required: ['link'],
      additionalProperties: false,
    },
    run: (c, a) => c.proof.shared(s(a, 'link')),
  },
  {
    name: 'certen_webhook_endpoints',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/webhooks/endpoints',
    description:
      'Webhook endpoints registered for this organization. `is_active` and `verified_at` (null = never '
      + 'verified, or its URL changed since) are the two fields that decide whether anything actually '
      + 'arrives — an inactive or unverified endpoint explains "the event never fired" far more often '
      + 'than a missing event does. `consecutive_failures` and `last_success_at` say why an endpoint '
      + 'was switched off: `consecutive_failures` counts failed delivery attempts (every retry adds one) since the last success, and the gateway disables an endpoint when it reaches its limit.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.webhooks.list(),
  },
  {
    name: 'certen_webhook_deliveries',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/webhooks/deliveries',
    description:
      'Delivery attempts, newest first, with the status and error for each. Reach for this FIRST '
      + 'when someone reports a missing event: a failed delivery and an event that never happened '
      + 'look identical from outside, and only this tells them apart. `last_error` says why one '
      + 'failed. Pass `status: "dlq"` to see only the ones that used every retry, or `"failed"` for '
      + 'the ones never attempted (no usable destination or secret, or a URL the outbound rules '
      + 'refuse) — asked of the gateway, so the page is a page of that status. Either can be sent '
      + 'again with certen_webhook_redeliver.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: num('How many. Default 50.'),
        offset: num('Skip this many, for paging.'),
        status: {
          type: 'string',
          enum: [...WEBHOOK_DELIVERY_STATUSES],
          description: 'Only deliveries in this status. pending = queued or awaiting a retry; delivered = the endpoint answered 2xx; failed = never attempted; dlq = every retry used.',
        },
      },
      additionalProperties: false,
    },
    run: (c, a) => c.webhooks.deliveries({
      limit: optN(a, 'limit'),
      offset: optN(a, 'offset'),
      // Checked by the SDK too: the gateway answers an unknown status with an empty list, not an error.
      ...(optS(a, 'status') !== undefined ? { status: optS(a, 'status') as WebhookDeliveryStatus } : {}),
    }),
  },
  {
    name: 'certen_scopes',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/scopes',
    description:
      'Every permission an API key can be granted, what each covers, and which operations require '
      + 'it. Read this BEFORE creating a key or advising anyone on permissions. Never suggest `*` '
      + 'as a default: granting it because the right scope is unclear hands a key that only needed '
      + 'to read a balance the ability to retire identities and publish price books. Prefer the '
      + 'narrowest scopes that cover the intended operations — `operations` is derived from the '
      + 'live route table, so it says what is actually enforced. Scopes marked `operator` are for '
      + 'the fee console and platform staff, not customer keys. Needs no API key.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.admin.scopes(),
  },
  {
    name: 'certen_errors',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/errors',
    description:
      'Every error code this API can return, what each means, and whether retrying the same '
      + 'request can ever succeed. Read this BEFORE deciding what to do about a failure, and '
      + 'especially before retrying: `retryable` answers "will repeating this exact request '
      + 'eventually work?", NOT "whose fault is it" — a 503 from an unavailable rate oracle is '
      + 'retryable, a 402 is not, because retrying without paying changes nothing. A write whose outcome '
      + 'is not known (no answer, a code this SDK does not know) is never retryable: ask for its status '
      + 'first. After WRITE_NOT_SEEN sign the SAME request again, by its id; never create a new one. After '
      + 'PREPARED_REQUEST_GONE read the first transaction by its hash; do not open it again before that. `audience: '
      + 'platform` means there is nothing in the request to change, so tell the user it is ours '
      + 'and stop rather than sending them to debug their own setup. Read from the LIVE gateway, '
      + 'so it includes codes newer than this SDK. Needs no API key.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.admin.errors(),
  },
  {
    name: 'certen_quote_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/quote/{id}',
    description:
      'Read back a quote that was already issued, to find out whether its price can still be '
      + 'used. A quote is SINGLE-USE and expires, so check `status` and `expires_at` before '
      + 'passing a quote_id you obtained earlier in the conversation — a spent or expired quote is '
      + 'refused at submission, partway into the work. Use this rather than asking for a new quote '
      + 'when one may still be good: re-quoting is free but lets the price move. Requires '
      + 'billing:read.',
    inputSchema: {
      type: 'object',
      properties: { quote_id: str('The quote_id returned when the quote was created.') },
      required: ['quote_id'],
      additionalProperties: false,
    },
    run: (c, a) => c.billing.quoteById(String(a.quote_id)),
  },
  {
    name: 'certen_platform_ready',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/health/ready',
    description:
      'Whether CERTEN can actually serve right now. Call this BEFORE concluding that a failure is '
      + 'the user\'s configuration — most other errors look identical whether the fault is theirs or '
      + 'ours, and sending someone to debug their own setup during a CERTEN outage wastes their time '
      + 'entirely. `reasons` names what is down. Treat `sponsor_below_floor` as a hard stop on '
      + 'creating identities: creation still returns 202 and then never completes, so every signal '
      + 'you would normally trust will say it worked. `sponsor_low_warning` appears with '
      + '`ready: true` and is a scheduling signal, not an outage. Needs no API key.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.health.ready(),
  },
  {
    name: 'certen_transparency_log',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transparency',
    description:
      'The public transparency log: how large it is and where its roots are anchored on Accumulate. '
      + 'This is the structure that makes a receipt checkable rather than merely signed. Needs no '
      + 'API key, by design — evidence obtainable only by asking CERTEN could not settle a dispute '
      + 'with CERTEN.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.transparency.log(),
  },
  {
    name: 'certen_transparency_price_books',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transparency/price-books',
    description:
      'Every published price book with its hash and the window it was in force. A receipt carries '
      + '`price_book_hash`; this is where that hash resolves to actual prices, which is what shows a '
      + 'charge matched the prices published AT THE TIME rather than prices chosen afterwards. Use '
      + 'certen_pricing for what things cost now; use this to audit a past charge.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.transparency.priceBooks(),
  },
  {
    name: 'certen_billing_verification_keys',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/receipts/verification-key',
    description:
      'The public keys receipts and transparency tree heads are signed with, so a signature can be '
      + 'checked without trusting the response that carried it. Unauthenticated by design — a '
      + 'verification key obtainable only by asking CERTEN could not settle a dispute with CERTEN.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.billing.verificationKeys(),
  },
  {
    name: 'certen_billing_payer_addresses',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/deposit-addresses',
    description:
      'Wallets whose deposits credit this organization automatically. An empty list means every '
      + 'deposit needs a one-time payment intent opened for the exact amount first — see '
      + 'certen_billing_register_payer to remove that step permanently.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.billing.payerAddresses(),
  },
  {
    name: 'certen_kernel_accounts',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/kernel-accounts',
    description:
      'The kernel accounts whose payments are charged to this organization, the 500 newest: chain, address and data account of each, and the `id` that certen_kernel_account_stop takes. '
      + 'It goes on when the API key that registered one is revoked, so after a theft of a key show this list to the person and ask which of them are not theirs.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.kernelAccounts.list(),
  },
  {
    name: 'certen_billing_obligations',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/obligations',
    description:
      'Work already committed and what it will cost. `remaining_usd` is the amount that may actually '
      + 'be committed to something new — spendable minus what pending intents will consume. Gate on '
      + 'that, not on the balance: a multi-signature intent can wait weeks for quorum, so an account '
      + 'can hold a balance that is entirely spoken for and still be refused on its next call.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.billing.obligations(),
  },
  {
    name: 'certen_transaction_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transaction/{id}',
    description:
      'Status of one transaction intent. Terminal states are completed/delivered/proven (success) '
      + 'and failed/error. Anything else means it is still in flight. On failure `reason_code` says why: '
      + '`expired` (deadline passed with signatures missing, nothing executed), `expectation_unmet` (the call '
      + 'ran but its committed events are missing, NOT a success), `target_reverted` (the contract said no). '
      + '`destination` is the destination-chain transaction (hash, chain, `settlement`) AS THE VALIDATORS RECORDED IT: not verified by the gateway '
      + 'and not proof, which is why `destination_note` says so whenever it is present. null means not recorded yet, or an intent on several chains '
      + '(read `validator.members`). Check it with certen_receipt before telling anyone the transfer happened. '
      + 'For a payment from a kernel account `legs[].corrections` is there when the outcome of a leg was corrected after it had been told: `was` held before, the leg itself says what holds now. Tell the person that it changed.',
    inputSchema: {
      type: 'object',
      properties: { intentId: str('Intent id returned when the transaction was opened') },
      required: ['intentId'],
      additionalProperties: false,
    },
    run: async (c, a) => withDestinationNote(await c.transaction.get(s(a, 'intentId'))),
  },
  {
    name: 'certen_transaction_list',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transactions',
    description:
      'List transaction intents, most recent first. A row that carries a `destination` is the validators\' record of the destination transaction, not verified by the gateway '
      + '(`destination_note` says so on that row); see certen_transaction_get.',
    inputSchema: {
      type: 'object',
      properties: { limit: num('Max results'), offset: num('Offset') },
      additionalProperties: false,
    },
    run: async (c, a) => withDestinationNotes(await c.transaction.list({ limit: optN(a, 'limit'), offset: optN(a, 'offset') })),
  },
  {
    name: 'certen_pending_list',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/pending',
    description: 'The pending actions inbox — things waiting on a signature or an approval.',
    inputSchema: {
      type: 'object',
      properties: {
        identityId: str('Filter by identity'),
        status: str('Filter by status'),
        category: str('Filter by category'),
        limit: num('Max results'),
        offset: num('Offset'),
      },
      additionalProperties: false,
    },
    run: (c, a) =>
      c.pending.list({
        identity: optS(a, 'identityId'),
        status: optS(a, 'status'),
        category: optS(a, 'category'),
        limit: optN(a, 'limit'),
        offset: optN(a, 'offset'),
      } as never),
  },
  {
    name: 'certen_governance_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/governance/{id}',
    description:
      'Status and details of a governance operation — its type, original request, signing data, '
      + 'resulting Accumulate transaction hash and timestamps.',
    inputSchema: {
      type: 'object',
      properties: { governanceId: str('Governance operation id') },
      required: ['governanceId'],
      additionalProperties: false,
    },
    run: (c, a) => c.governance.get(s(a, 'governanceId')),
  },
  {
    name: 'certen_proof_get',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/proof/{id}',
    description:
      'The proof for a completed intent — the evidence to hand a counterparty so they verify rather '
      + 'than trust. Falls back to the Accumulate merkle receipt when an intent has no cross-chain '
      + 'proof_id, which is normal for governance and authorization transactions.',
    inputSchema: {
      type: 'object',
      properties: { intentId: str('Intent id') },
      required: ['intentId'],
      additionalProperties: false,
    },
    run: (c, a) => c.execute.proof(s(a, 'intentId')),
  },
  {
    name: 'certen_execute_wait',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transaction/{id}',
    description:
      'Poll an intent until it reaches a terminal state. THIS TAKES MINUTES, NOT SECONDS: a payment runs '
      + 'after its zero-knowledge proof is made, about half an hour for each proof, one after the other. That is '
      + 'not a tunable delay. Do not treat a slow response as a hang, and do not retry it as if it had failed: a second call just '
      + 'starts a second poll against the same intent. The default budget is 360s, which is SHORTER than a typical cycle, so expect '
      + 'WAIT_TIMEOUT and call again (or raise timeoutMs); it is not a failure. Prefer certen_transaction_get if you only want the current state. '
      + 'The result carries `outcome`, the named state: `completed` (executed and proven); '
      + '`completed_unproven` (the action EXECUTED but its proof can never be produced - gas only, fee waived, '
      + 'nothing to verify; this is not a failure and not "completed"); `executed` (only with until:"executed": the '
      + 'action ran on its chain and the proof bundle is still being produced), and for a payment from a kernel account that the gateway has CLOSED there (`terminal` true): no record on Accumulate will come. '
      + '`partial` true means that only a part of such a payment ran: never report it as paid. `evidence_note` says in words how a kernel payment ended and whether its evidence is there yet. `effects_open` names each leg that ran without what was declared of it: `not_there`, or `not_shown`, with `reason` where a storage slot will never be read: do not report that as done. A failed or expired intent comes back '
      + 'as an INTENT_FAILED error with its reason_code. If time runs out the error is WAIT_TIMEOUT with the last '
      + 'status seen: the intent may still complete, so check it again rather than opening a second one. A `destination` in the result is the '
      + 'validators\' record of the destination transaction, not verified by the gateway (`destination_note` says so); certen_receipt is what checks the proof.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: str('Intent id'),
        timeoutMs: num('Give up after this many ms (default 360000)'),
        until: {
          type: 'string',
          enum: ['terminal', 'executed'],
          description:
            'terminal (default): wait for a final state. executed: return as soon as the action has executed on '
            + 'its chain, without waiting for its proof bundle.',
        },
      },
      required: ['intentId'],
      additionalProperties: false,
    },
    run: async (c, a) => {
      const until = optS(a, 'until');
      if (until !== undefined && until !== 'terminal' && until !== 'executed') {
        throw new Error(`until must be "terminal" or "executed", got ${JSON.stringify(until)}`);
      }
      const tx = await c.execute.wait(s(a, 'intentId'), { timeoutMs: optN(a, 'timeoutMs') ?? 360_000, until });
      const note = describeKernelEnd(tx);
      const open = kernelEffectsOpen(tx);
      return { ...withDestinationNote(tx), outcome: intentOutcome(tx), ...(note ? { evidence_note: note } : {}), ...(open.length > 0 ? { effects_open: open } : {}) };
    },
  },
  {
    name: 'certen_chains_list',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains',
    description:
      'Which chains CERTEN is deployed on, with the anchor, account-factory and verifier contract '
      + 'addresses per network and whether each was confirmed on chain. Needs no API key, so it is '
      + 'also the cheapest way to check the gateway is reachable. Use it to resolve a chain name '
      + 'before naming one in an intent, rather than guessing.',
    inputSchema: {
      type: 'object',
      properties: {
        family: str('Filter by family: evm, solana, move, near, ton, tron'),
        verifiedOnly: {
          type: 'boolean',
          description:
            'Only networks whose contracts are all on-chain verified. Non-EVM entries are '
            + 'transcribed from validator config and can never satisfy this — that is accurate, '
            + 'not an omission.',
        },
      },
      additionalProperties: false,
    },
    run: (c, a) => c.chains.list({
      family: optS(a, 'family'),
      verifiedOnly: a.verifiedOnly === true ? true : undefined,
    }),
  },
  {
    name: 'certen_chains_enabled',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains',
    description:
      'The chains this server will accept in a tool call right now: the configured set (CERTEN_ENABLED_CHAINS, or the three live '
      + 'testnets by default) narrowed to those the gateway lists as served. Use it, not certen_chains_list, to decide which chain '
      + 'to name. Telcoin Adiri (chain 2017) and the Midnight networks (midnight-preview, midnight-preprod, midnight-mainnet, midnight-local) are OFF by '
      + 'default: each appears in "enabled" only when the server was started with it '
      + 'enabled AND the gateway serves it, and "optIn" says how to enable it. A chain not in "enabled" is refused before anything is sent. '
      + '`receiptNode` is true when the operator configured a node this server can read for the chain (CERTEN_RPC_URL_<CHAIN>): certen_receipt then reads a recipient\'s '
      + 'balance and closes a proof\'s execution layer itself, so fetching them yourself is only needed where it is false.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c, _a, env = process.env) => enabledChainReport(c, env),
  },
  {
    name: 'certen_doctor',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains',
    alsoReaches: ['GET /v1/billing/balance', 'GET /v1/billing/obligations', 'GET /v1/portfolio', 'GET /v1/transactions'],
    description:
      'Diagnose this setup and report what is blocking it, as an ordered list of checks. Run this '
      + 'FIRST when something is failing for a reason that is not obvious — most of what it catches '
      + 'is invisible until it surfaces far from its cause: a key with no billing scope, an org with '
      + 'no active identity, an abstract account (the kind of before 2026-12-26) with no gas'
      + ', or a balance entirely committed to pending intents. Never throws for '
      + 'a failed check; read report.ok and the per-check status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.doctor(),
  },
  {
    name: 'certen_whoami',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/billing/balance',
    description:
      'What standing the configured credential has: whether the gateway accepts it, the account '
      + 'status, what is spendable, and any credit line with its expiry. The organization NAME and '
      + 'the role of the caller are deliberately absent — no API-key-authenticated endpoint '
      + 'returns either, and reporting a guess would be worse than reporting nothing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async (c) => {
      const balance = await c.billing.balance();
      return {
        account_status: balance.status,
        spendable_usd: balance.spendable_usd,
        available_usd: balance.available_usd,
        held_usd: balance.held_usd,
        credit: balance.credit ?? null,
        suspended_reason: balance.suspended_reason ?? null,
        organization: 'not exposed to API keys — visible only in the portal',
      };
    },
  },
  {
    name: 'certen_proof_receipt',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/proof/tx/{txHash}/receipt',
    description:
      'The Accumulate merkle inclusion receipt for a transaction, read from the network rather than '
      + 'from the proof-service. This is the read that works when certen_proof_get does not: the two '
      + 'are served by independent systems, so a 5xx from the proof-service does NOT mean the proof '
      + 'is missing. It is also the only route for governance and key-page authorizations, which '
      + 'carry no proof_id by design. `anchored` is the field that matters — a delivered but '
      + 'unanchored transaction has no inclusion proof yet.',
    inputSchema: {
      type: 'object',
      properties: { txHash: str('Accumulate transaction hash (64 hex)') },
      required: ['txHash'],
      additionalProperties: false,
    },
    run: (c, a) => c.proof.receipt(s(a, 'txHash')),
  },
  {
    name: 'certen_proof_verify',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/proof/{id}/bundle',
    description:
      'Verify a proof LOCALLY, layer by layer, and report exactly which layers were checked and which were not. The Accumulate side '
      + '(genesis pin, validator quorum from genesis, transaction receipt to a certified Directory root, partition anchor, governing '
      + 'pages, validator set, govRoot: v3 for a document of evidence 2.0, v4 for evidence 2.1, which is what the validators emit now; the '
      + 'finality section, when the document carries one) is checked here from the proof v2 document, not taken from the gateway; the execution '
      + 'outcome is checked from the execution receipt in the bundle itself. On a Midnight leg, the execution proof (midnightExecution.verdict) is '
      + 'checked here from the bundle, but this server reads no Midnight indexer or node, so the outcome layer stays NOT CHECKED: whether the '
      + 'transaction is on Midnight and finalized is the report of the validators until compared with your own (certen proof verify --midnight-indexer '
      + '--midnight-node). A flag in the bundle saying "verified" is NEVER used: it is '
      + 'returned as bundleStatements, the statement the validators make about themselves. overall is verified only when every layer the '
      + 'document carries was checked here; partial names the layers that were not established; failed names the layer that does '
      + 'not hold; no_evidence (PROOF_V2_EVIDENCE_NOT_SERVED) means the gateway serves no proof v2 document for this proof, so '
      + 'nothing about the Accumulate side could be checked. independent is true only for verified. A valid proof of the WRONG call '
      + 'is still a valid proof: authorization (does the operation match what was agreed) is never established by this tool, and '
      + 'asking the gateway is not independent verification. To close the outcome layer, fetch the block header of the execution chain '
      + 'yourself and pass it as header. A proof SHARE link is opened only if it is on this server\'s own gateway or on an origin its operator '
      + 'listed in CERTEN_SHARE_ORIGINS; a link anywhere else is refused (SHARE_ORIGIN_NOT_ALLOWED) before any request, and a bare cps_ token '
      + 'is this gateway\'s. A downloaded evidence file of a payment from a kernel account goes to certen_payment_evidence_verify.',
    inputSchema: {
      type: 'object',
      properties: {
        target: str('An intent id, a proof id, an Accumulate transaction hash (64 hex), or a proof share link (on this server\'s gateway, or an origin its operator allows)'),
        header: {
          type: 'object',
          description:
            'The execution chain block header you fetched from your own node: { receiptsRoot, hash, number (hex) }. Without it the receipts root is only what the validators say it is. '
            + 'receiptsRoot is required: a header without it (an empty one, or only the block number the bundle itself states) compares nothing, and is refused rather than read as a comparison that passed.',
          properties: { number: { type: 'string' }, hash: { type: 'string' }, receiptsRoot: { type: 'string' } },
          required: ['receiptsRoot'],
          additionalProperties: false,
        },
        expect: {
          type: 'object',
          description: 'An event the execution receipt must contain',
          properties: { address: { type: 'string' }, topic0: { type: 'string' }, topic1: { type: 'string' } },
          additionalProperties: false,
        },
        govRoot: str('A govRoot (hex; v3 for a 2.0 proof, v4 for 2.1) from your own record, to compare the one computed here with. Nothing on chain commits one'),
      },
      required: ['target'],
      additionalProperties: false,
    },
    run: async (c, a, env = process.env) => {
      // Loaded on first use: the verifier brings the Accumulate encoder with it, which the other 49 tools never need.
      const { verifyEvidence, loadProofEvidence, assertComparableHeader } = await import('@certen.io/sdk/verify');
      const target = s(a, 'target');
      // A header is a comparison only if it carries the receipts root the proof commits to. `{}` or a bare block number used to be handed to the
      // verifier as it was, found nothing to disagree about, and read the execution layer VERIFIED. Refused here, before anything is fetched.
      const header = a.header === undefined || a.header === null ? undefined : assertComparableHeader(a.header);
      let evidence;
      if (/^https?:\/\//i.test(target) || /^cps_/.test(target)) {
        // The host is decided by this server's configuration, never by the link: the gateway it is set up for, or an origin its operator listed. The fetch also
        // refuses to be redirected off that origin (the SDK's rule), so an allowed host cannot send it elsewhere.
        const shared = await fetchSharedProof(target, { baseUrl: shareSource(target, env).baseUrl });
        if (shared.evidence) throw new CertenError('This link is to the evidence of a payment from a kernel account. Use certen_payment_evidence_verify.', 0, 'KERNEL_EVIDENCE_ELSEWHERE');
        evidence = { bundle: decodeSharedBundle(shared.bundle), bundleError: null as string | null, portable: null as unknown, notServed: null as { code: string; reason: string } | null, gateway: null };
        if (!evidence.bundle) throw new CertenError('The shared bundle is not JSON this tool can read.', 0, 'UNREADABLE_BUNDLE');
      } else {
        evidence = await loadProofEvidence(c, target);
      }
      const opt = (k: string) => (a[k] && typeof a[k] === 'object' ? (a[k] as Record<string, string | undefined>) : undefined);
      const v = await verifyEvidence(evidence, {
        header,
        expect: opt('expect'),
        expectGovRoot: typeof a.govRoot === 'string' ? a.govRoot : undefined,
      });
      const { report: _report, nodeConsulted: _consulted, ...rest } = v;
      void _report;
      void _consulted;
      return {
        ...rest,
        evidence: { found: v.evidenceFound, ...(evidence.notServed ? { code: evidence.notServed.code, reason: evidence.notServed.reason } : {}), ...(evidence.bundleError ? { bundleError: evidence.bundleError } : {}) },
        gateway: evidence.gateway
          ? { anchored: evidence.gateway.anchored, tx_hash: evidence.gateway.tx_hash, anchor: evidence.gateway.receipt?.anchor ?? null, note: 'asked of the gateway; not used in the verdict' }
          : null,
      };
    },
  },
  {
    name: 'certen_payment_evidence_verify',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transaction/{id}/evidence',
    alsoReaches: ['GET /v1/transaction/{id}', 'GET /v1/kernel-intents/{tx_hash}', 'GET /v1/transaction/{id}/evidence/{sha256}', 'GET /v1/proof/shared/{token}', 'GET /v1/proof/shared/{token}/{sha256}'],
    description:
      'Check the evidence of a payment from a KERNEL account LOCALLY, leg by leg. Such a payment has evidence files and no proof bundle (certen_proof_verify answers KERNEL_EVIDENCE_ELSEWHERE for it). '
      + 'overall says whether the evidence holds, NOT that money moved: read legs[].outcome. `verified` with outcome `not_executed` proves that the leg did not run and no longer can. '
      + 'verified needs every leg: leg_count is how many the payment\'s own transaction has, never the gateway\'s word, and notes names the legs that are missing. '
      + 'partial: a leg is not established (its reason says why, mostly that a block has no source you named) or has no evidence yet; failed: a file does not hold or is about something else; '
      + 'no_evidence: none is there yet. outcome is null whenever a leg is not established: never report such a leg as paid. An EVM leg rests on the blocks that its evidence names: a block '
      + 'the file does not prove final counts only when you pass its hash in trustedBlocks, read from a node of your own. This server asks no node you name. finality_level is how final the file proves those blocks, found here: 1 not at all (your word), 2 their data is in finalized Ethereum state, 3 final under the chain\'s own rules. legs[].approvers names who approved a verified leg: for each authority its page, version, threshold and signers, a key with its type or a delegate with its own page. null means that the evidence does not show it, never that nobody approved. On Midnight the outcome is the signed word '
      + 'of CERTEN\'s attestors (basis `attestors`), and counts only against the release you name in midnightRelease. An outcome can be corrected later, when its chain replaced a block or a person ruled: that stands on CERTEN\'s results account. legs[].standing says whether the outcome of this evidence still holds, how often it was corrected, what was written first and what holds now; a leg whose outcome was corrected is failed with the reason outcome_corrected. Pass resultsAccount for it, else standing.state is not_known, which never means "not corrected": say so. When you pass it and the account cannot be read to its end, or has no entry of the leg, the leg is not_established. legs[].gateway_correction is what the gateway itself says of a correction, with a line in notes: always pass that on; a leg whose evidence shows another outcome than the gateway says holds now is not_established. Compare tx_hash with your own record of what was agreed: for a transaction hash as target, evidence of any other transaction is failed; for an id it is what the evidence is about. '
      + 'expectedState asks what storage slots held after the block in which a leg ran: legs[].expected_state says `met`, `not_met` with what it held (`found`), or `not_shown` with why. It changes no verdict, so read it: a payment can be verified and a slot hold another value. '
      + 'A share link is opened only on this server\'s gateway or an origin its operator allows. An evidence file that the person downloaded (from the web app, a link or the gateway) is checked with '
      + '`file`, its path on the machine of this server: nobody is asked then (but the results account, when you name it), the answer is about the one leg of the file (so overall is partial for a payment with more legs, while that leg is verified), and a file about another transaction than `target` is failed.',
    inputSchema: {
      type: 'object',
      properties: {
        target: str('An intent id, an Accumulate transaction hash (64 hex), or a share link to the evidence of a payment. With `file`: the transaction hash of the payment you ask about'),
        file: str('The path of one downloaded evidence file on the machine of this server. It is checked offline, from its own bytes'),
        trustedBlocks: {
          type: 'array',
          description: 'Blocks you vouch for, with hashes from a node of your own, never from the evidence itself',
          items: { type: 'object', properties: { chainId: { type: 'string', pattern: '^[1-9][0-9]*$' }, hash: { type: 'string', pattern: '^0x[0-9a-f]{64}$' } }, required: ['chainId', 'hash'], additionalProperties: false },
        },
        expectedState: {
          type: 'array',
          maxItems: 1024,
          description: 'Storage slots and what each has to hold after the block in which the payment ran there, by the person\'s own record and never from the evidence or the gateway. Without chainId every leg on an EVM chain is asked. The answers are in legs[].expected_state',
          items: {
            type: 'object',
            properties: {
              account: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' }, slot: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' }, value: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' },
              chainId: { type: 'string', pattern: '^[1-9][0-9]*$' },
            },
            required: ['account', 'slot', 'value'],
            additionalProperties: false,
          },
        },
        midnightRelease: str('The SHA-256 of the attestors\' release you trust, from its release notes, for a leg on Midnight'),
        resultsAccount: str('CERTEN\'s results account on Accumulate (acc://...), from a source of the person, never from the evidence or the gateway. It says whether an outcome was corrected later'),
      },
      required: ['target'],
      additionalProperties: false,
    },
    run: async (c, a, env = process.env) => {
      const { intentOf, loadPaymentEvidence, paymentVerdictOfFile, sharedEvidenceOf, transactionHashOf, verifyEvidenceFile, verifyPaymentEvidence } = await import('@certen.io/sdk/verify');
      const target = s(a, 'target');
      const none = () => new CertenError('This is no payment of yours from a kernel account. For a proof, use certen_proof_verify.', 0, 'NOT_A_KERNEL_PAYMENT');
      const blocks = (a.trustedBlocks ?? []) as { chainId: string; hash: `0x${string}` }[];
      if (!Array.isArray(blocks) || blocks.some((b) => !/^[1-9]\d*$/.test(String(b?.chainId)) || !/^0x[0-9a-f]{64}$/.test(String(b?.hash)))) {
        throw new CertenError('trustedBlocks takes { chainId, hash }: a decimal chain id and 0x with 64 small hex digits.', 0, 'INVALID_ARGUMENT');
      }
      const results = typeof a.resultsAccount === 'string' ? { resultsAccount: a.resultsAccount, ...(env.CERTEN_ACCUMULATE_RPC ? { accumulateRpc: env.CERTEN_ACCUMULATE_RPC } : {}) } : {};
      const slots = a.expectedState === undefined ? {} : { expectedState: a.expectedState as { account: string; slot: string; value: string; chainId?: string }[] };
      if (a.file !== undefined) {
        if (transactionHashOf(target) === null) throw new CertenError('With file, target is the Accumulate transaction hash of the payment you ask about (64 hex).', 0, 'INVALID_ARGUMENT');
        if (a.midnightRelease !== undefined) throw new CertenError('midnightRelease is not for a file: the evidence of a leg on Midnight is several files. Use its share link.', 0, 'INVALID_ARGUMENT');
        if (Array.isArray(a.expectedState) && a.expectedState.some((x) => (x as { chainId?: unknown } | null)?.chainId !== undefined)) {
          throw new CertenError('With file, an expected slot takes no chainId: the file is about one leg on one chain.', 0, 'INVALID_ARGUMENT');
        }
        return paymentVerdictOfFile(await verifyEvidenceFile(localFile(s(a, 'file')), { payment: target, trustedBlocks: blocks, ...slots, ...results }));
      }
      let src;
      if (/^https?:\/\//i.test(target) || /^cps_/.test(target)) {
        const at = shareSource(target, env);
        src = sharedEvidenceOf(target, await fetchSharedProof(target, at), at);
      } else {
        const intent = await intentOf(c, target);
        src = intent?.execution_mode === 'kernel' ? await loadPaymentEvidence(c, intent.intent_id, target, intent) : null;
      }
      if (!src) throw none();
      return verifyPaymentEvidence(src, { trustedBlocks: blocks, ...slots, ...results, ...(typeof a.midnightRelease === 'string' ? { midnightRelease: a.midnightRelease } : {}) });
    },
  },
  {
    name: 'certen_readiness',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/identity/{id}',
    alsoReaches: ['GET /v1/chains', 'GET /v1/billing/balance', 'GET /v1/portfolio'],
    description:
      'Can THIS identity, on THIS chain, act right now? One call instead of five: the gateway, the credential, the identity, the chain, the key page, the Accumulate credits, '
      + 'the organization\'s gateway balance and what the account on the chain holds (a kernel account needs no gas), in dependency order, each `ok` | `warn` | `fail` | `unknown` | `skipped` with a stable `code` '
      + 'and a `fix` stated in words. Gate on `state`, not on one check: `ready` means every check is ok or warn; `blocked` means something failed (read `first_blocker`); '
      + '`unconfirmed` means nothing failed but something could not be answered, and it is NOT ready - an `unknown` is never read as `ok`. Pass `keyHash` (the SHA-256 of the signing '
      + 'key\'s PUBLIC key; never the key itself) and the key page is read from an Accumulate node as well as from the gateway, and two reads that disagree are a blocker '
      + '(`KEY_PAGE_DISAGREES`); without it the check is a `warn`, which is only the gateway\'s word. That read goes to the public Kermit node, never one that the gateway names, or to '
      + 'CERTEN_ACCUMULATE_RPC if the operator set it: this tool never calls a node you name (an argument that names one is refused). Gas is the account\'s balance against `amount` (whole units as a string, never wei) '
      + 'plus an estimate of the gas, labelled as one: the gateway publishes no per-execution figure. '
      + 'Run it before certen_transaction_open, and when something is not working. Creates and changes nothing; the balance check is `unknown` for a key without billing:read. '
      + 'It JUDGES. For the gateway\'s own facts about an identity in one cheap read, with no verdict and no Accumulate comparison, use certen_identity_readiness; '
      + 'for whether CERTEN itself can serve, certen_platform_ready.',
    inputSchema: {
      type: 'object',
      properties: {
        identityId: str('The identity\'s id (UUID); certen_portfolio_get lists them. An acc:// URL is not accepted.'),
        chain: str('The chain about to be used, e.g. base-sepolia. certen_chains_enabled lists what this server accepts.'),
        keyHash: str('SHA-256 of the signing key\'s PUBLIC key, 64 hex characters. Never the key itself. Without it the key page is not compared with Accumulate.'),
        amount: str('The native amount about to be moved, in whole units as a string ("0.001"), never wei. Judged together with an estimate of the gas.'),
        tokenSymbol: str('The token being moved when it is not the chain\'s native one: the amount is then not counted against the gas balance.'),
        execution: { type: 'string', enum: ['kernel'], description: 'OPTIONAL. Judge for a payment from the identity\'s kernel account. Left out, that is judged by itself where the chain takes nothing else, or where the identity has a kernel account there and no abstract account. `context.kernel_account` is the address to pay from; open the payment with `execution: "kernel"`.' },
      },
      required: ['identityId', 'chain'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runReadinessTool(c, a, env),
  },
  {
    name: 'certen_kernel_setup_plan',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains',
    description:
      'What setting up a kernel account will have signed, in order and by which key page, checked against Accumulate before anybody signs (node: which node said it; never one the gateway names), and who holds each account afterwards (accounts). A kernel account needs TWO key books: the '
      + 'identity\'s own pays, and a second one, with other keys, holds the control account. Whoever can pay must not be able to take the account, and nobody can rescue it when its '
      + 'control keys are lost. So this refuses by name: no control keys (`KERNEL_CONTROL_KEYS_MISSING`; there is no default, ask the person), fewer than threshold + 1 '
      + '(`KERNEL_CONTROL_KEYS_TOO_FEW`), a key or book that also pays (`KERNEL_CONTROL_KEY_SHARED`, `KERNEL_CONTROL_BOOK_SHARED`), a key of CERTEN\'s sponsor (`KERNEL_SPONSOR_KEY`). '
      + 'Takes PUBLIC keys only. Creates and signs nothing: the holder of the keys runs `certen kernel create` or openKernelAccounts().',
    inputSchema: {
      type: 'object',
      properties: {
        identity: str('The identity, e.g. acc://harbor.acme'),
        keyPage: str('The key page that pays, e.g. acc://harbor.acme/book/1'),
        controlKeys: { type: 'array', items: { type: 'string' }, description: 'PUBLIC keys (64 hex digits) for the control key book: at least one more than must sign, kept in different places, none of them on the paying book. Ask the person for them.' },
        controlThreshold: num('How many control keys must sign (default 1)'),
        controlBook: str('Name of the control key book (default control-book)'),
        account: str('Name of the data account for payments (default kernel)'),
        control: str('Name of the data account for control (default control)'),
      },
      required: ['identity', 'keyPage'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runKernelSetupPlan(c, a, env),
  },
  {
    name: 'certen_kernel_next',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains',
    description:
      'Moving a kernel account on to the next pair of adapters takes TWO changes of control: add the new pair, and when that has run, remove the old one. This says where the account is on that way, from the chain and '
      + 'from Accumulate: `clear` (the account is full: a change that makes room comes first), `add` or `remove` (make this change now; `intent` and `context` are ready for certen_kernel_control_open), `not_yet` (`waits` says for what: signatures, the run of a signed change, a payment '
      + 'that the change would void, another change that the account has accepted, `unseen`: more entries wait there than are looked at, a later level of Accumulate, `update_unknown`: that level could not be read, or `special_proof`: the account can be saved, but not in the usual way; `say` has the two ways, and it must NOT be given up), or `done` (the old pair is gone; `others` is what the account still trusts besides the new one). A verifier of statement version 4 proves nothing from ' + `KourouPatch${KERNEL_V4_ENDS_AT_LEVEL} of Accumulate on, one of version 5 nothing before KourouPatch${KERNEL_V5_BEGINS_AT_LEVEL}` + '. So coming from version 4 there is a DEADLINE: everybody must have signed the first change, so that it is written on Accumulate two blocks or more before '
      + `KourouPatch${KERNEL_V4_ENDS_AT_LEVEL}` + '; better, it has RUN by then. Written in time it can still run afterwards, until its window ends: `not_yet` with `execution`, `block` and `rules_from`. Such an account must NOT be given up: say the first line of `say`, and make no new account. `short`: less than 72 hours of the window are left. `new_pair` is `coming` only when that change is shown to be in time, with a window that the verifier takes, and no change that leaves the account without the pair can run first; before a move of the account neither it nor `seated` is said of a pair for the partition to come; `contested` means that another change can (`rivals` has each, and what it leaves; `locked`: nobody could then pay from the account or change it): say that to the person at once. `KERNEL_VERIFIERS_UNKNOWN`: the account has a verifier that the release list does not name, and nothing else that proves; do not give it up, have the person find out what it is. With no such change nobody can change the account any more (`KERNEL_UPDATE_PASSED` says what was found; when it says that it rests on one node, do not tell the person to give the account up). `KERNEL_ACCOUNT_UNREADABLE`: something could not be read, so nothing is known; ask again. `KERNEL_PARTITION_MOVED`: Accumulate has the account on another partition than its verifiers read, so nothing that it has can prove a change or a payment; have a second node asked before anybody gives it up. `KERNEL_NOBODY_SIGNS`: nobody signs any more for any verifier that it has, so nobody can move it or pay from it, for good; say so, and that a new kernel account is the way. `not_yours` are entries that no page of the account has accepted: nobody has to sign them. `differing` are accepted changes that are not this one, with what differs. Ask it again after each change, and whenever somebody stopped halfway: everything is read anew. Sends and signs nothing. Refused by name: the payment and the control account on two '
      + 'partitions of Accumulate (`KERNEL_TWO_PARTITIONS`), a kernel that obeys other accounts than the ones named (`KERNEL_ACCOUNT_DIFFERS`), no node of the operator for the chain (`KERNEL_NODE_NOT_CONFIGURED`), '
      + 'and a pair that is not clear from the list (`KERNEL_NEXT_PAIR`: ask the person for the anchor).',
    inputSchema: {
      type: 'object',
      properties: {
        chain: str('The chain the kernel account is on, e.g. base-sepolia'),
        kernel: str('The address of the kernel account'),
        control: str('Its data account for changes of verifiers, e.g. acc://harbor.acme/control'),
        account: str('Its data account for payments, when that is not `kernel` under the same identity'),
        release: { type: 'object', description: 'The release list that the person trusts, as for certen_kernel_control_open. Never make one up' },
        anchor: str('The anchor of the pair to move to; needed when the list has more than one pair for the partition'),
        paymentsAdapter: str('Its adapter for payments, when the anchor has more than one'),
        controlAdapter: str('Its adapter for changes of control, when the anchor has more than one'),
        voidPayments: { type: 'boolean', description: 'true: go on although payments that have not run are lost. Only when the PERSON said so' },
        acceptUnseen: { type: 'boolean', description: 'true: go on although more entries wait on an account than are looked at (`unseen`). Only when the PERSON said that its signers have signed no other one' },
      },
      required: ['chain', 'kernel', 'control', 'release'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runKernelNext(c, a, env),
  },
  {
    name: 'certen_receipt',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/transaction/{id}',
    alsoReaches: ['GET /v1/proof/{id}/bundle', 'GET /v1/proof/tx/{txHash}/receipt', 'GET /v1/chains', 'GET /v1/transaction/{id}/evidence', 'GET /v1/transaction/{id}/evidence/{sha256}'],
    description:
      'Everything known about one intent, in one call instead of four: what happened, the ids to keep (the intent, the Accumulate transaction, the destination transaction and a link '
      + 'to it), whether the proof holds, and what of the effect is established. It reads the intent, fetches its proof (the bundle, the proof v2 document and the Accumulate receipt) '
      + 'and verifies it HERE, layer by layer, from the proof\'s own bytes; a flag in the bundle saying "verified" is never used. `verdict` is the weakest honest reading: `verified` | '
      + '`partial` | `failed` | `pending` | `unproven`. PARTIAL and NO EVIDENCE are NOT verified; `gaps` names, one by one, what is not established, and is empty exactly when the verdict is '
      + '`verified`. A proof service answering 5xx is `unavailable` (try again), which is not "no evidence". The proof\'s execution layer stays `not_checked` until it is compared with a '
      + 'block `header` YOU fetched from your own node ({ receiptsRoot, hash?, number? }; a header with no receiptsRoot compares nothing and is refused): this tool never calls a node '
      + 'you name, and an argument that names one (rpc, url, ...) is refused, not ignored. Where the OPERATOR configured a node for the chain (CERTEN_RPC_URL_<CHAIN>; '
      + 'certen_chains_enabled reports it as `receiptNode`), this tool uses it: it reads the recipient\'s balance before and after the execution block, and, if you passed no `header`, '
      + 'compares the proof\'s block header with it too, so a transfer can be CONFIRMED and the receipt VERIFIED. Without one it cannot read a recipient\'s balance. Pass `transfer` { chain, to, amount } for a native transfer and its effect is `unchecked`, so the receipt is '
      + 'not VERIFIED, until you have read the recipient from your own node; pass `call` { chain, expect: { address, topic0 } } for a contract call and the event is looked for in the '
      + 'proof\'s own execution receipt. With neither there is no request on record, the effect is `not_applicable`, and VERIFIED then speaks to the proof only. Does not wait: '
      + 'certen_execute_wait first (minutes), or read `pending` and come back. Reads only; it keeps no state and writes nothing (the CLI keeps receipts in ~/.certen; here the '
      + 'result is the record). The same document as `certen receipt --json`, plus `destination`: the gateway\'s record of the destination transaction (hash, chain_id, `settlement`; null '
      + 'when it has none), AS THE VALIDATORS RECORDED IT and not verified by the gateway, with `destination_note` saying so. `ids.destination_tx_source` says where the receipt\'s own '
      + 'hash came from: `proof` (the execution proof carries it) or `validators` (their word only). Neither is by itself confirmation that a transfer happened: read `verdict` and `effect`. '
      + 'A payment from a KERNEL account has no proof id: its evidence is checked here instead, and `proof.legs` has, for each leg, the verdict, the outcome, the target transaction and the '
      + 'finality level that the evidence proves; a leg whose evidence is not there yet is `pending`. `header.hash` vouches for a block of it, and the operator\'s nodes of all its chains are used. '
      + 'The gateway only SAYS which transaction belongs to the intent, and it could name somebody else\'s payment: pass `transactionHash`, the hash that was signed, and another one that the gateway names is `failed`. '
      + 'Without it, `transfer` with `from` (the kernel account that pays) is compared with the evidence; with neither, the gap PAYMENT_NOT_TIED is named and the receipt is never `verified`. '
      + '`proof.tied_by` says which of them holds.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: str('The intent\'s id (UUID), returned when it was opened.'),
        transactionHash: str('For a payment from a kernel account: the hash of the Accumulate transaction that was SIGNED for it, by your own record (signing.hashes.transaction of what opened it), never copied from an answer of the gateway about this intent.'),
        header: {
          type: 'object',
          description:
            'The execution chain\'s block header for the block the proof says the action ran in, fetched from your own node: { receiptsRoot, hash, number (hex) }. Closes the proof\'s '
            + 'execution layer. receiptsRoot is required; a header without it is refused, not read as a comparison that passed.',
          properties: { receiptsRoot: { type: 'string' }, hash: { type: 'string' }, number: { type: 'string' } },
          required: ['receiptsRoot'],
          additionalProperties: false,
        },
        transfer: {
          type: 'object',
          description: 'This intent was a native transfer: { chain, to, amount, from? } (whole units as a string; `from` is the kernel account that pays). The receipt then states that the recipient\'s balance was not checked, rather than being silent about it.',
          properties: { chain: { type: 'string' }, to: { type: 'string' }, amount: { type: 'string' }, from: { type: 'string' } },
          required: ['chain', 'to', 'amount'],
          additionalProperties: false,
        },
        call: {
          type: 'object',
          description: 'This intent was a contract call: { chain, expect? }. With expect { address, topic0, topic1? } the event is looked for in the proof\'s execution receipt.',
          properties: {
            chain: { type: 'string' },
            expect: {
              type: 'object',
              properties: { address: { type: 'string' }, topic0: { type: 'string' }, topic1: { type: 'string' } },
              required: ['address', 'topic0'],
              additionalProperties: false,
            },
          },
          required: ['chain'],
          additionalProperties: false,
        },
      },
      required: ['intentId'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runReceiptTool(c, a, env),
  },
  {
    name: 'certen_chain_balance',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/chains/{id}/addresses/{address}/balance',
    description:
      'The native-token balance (ETH, or TEL on Telcoin Adiri) of ANY EVM address on a chain this server enables, read through the gateway\'s own node: the wallet that will fund an account, a recipient, '
      + 'a sponsor, not only the caller\'s linked accounts (certen_portfolio_get reads those). Use it to answer "does this address hold anything" before and after a transfer or a gas drip. '
      + '`balance` is whole units as a decimal STRING, never a number, so no precision is lost; `"0"` is a real read (the node answered and the account is empty). A balance that could not be read '
      + 'is the retryable error BALANCE_UNREADABLE and is NEVER reported as zero: do not tell anyone an account is empty on the strength of an error. `read_at` is when the gateway read it, not a block time. '
      + 'A mixed-case address must carry its EIP-55 checksum, otherwise INVALID_ADDRESS (naming the capitalisation it would accept) before any request; an all-lower-case address is read as given. '
      + 'Free and changes nothing. Needs portfolio:read, identity:read or identity:write.',
    inputSchema: {
      type: 'object',
      properties: {
        chain: str('Chain to read, e.g. base-sepolia. certen_chains_enabled lists what this server accepts.'),
        address: str('The EVM address to read, 0x followed by 40 hex characters. Any address, not only one of your own.'),
      },
      required: ['chain', 'address'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runChainBalanceTool(c, a, env),
  },
  {
    name: 'certen_identity_readiness',
    tier: 'read',
    mutates: false,
    endpoint: 'GET /v1/identity/{id}/readiness',
    description:
      'Facts about one identity in ONE gateway read: the identity and its status, whether its key is on its key page (`can_sign`), the page\'s credits, with `chain` that chain\'s account and its native balance, '
      + 'and the organization\'s spendable balance. It reports FACTS and never a verdict: it does not say "ready", because whether a balance is enough gas or a fee affordable is a judgement against figures only the caller knows. '
      + 'Read each section on its own, because a section that could not be read does not take the others with it: `can_sign.state` `unreadable` (value null) is unknown, not a soft yes; `credits.source` `recorded` '
      + 'is the figure stored at provisioning, not the key page\'s own; a chain balance `unreadable` carries its error code and is never 0; `org` is `not_permitted` without billing:read and `billing_disabled` where billing is off. '
      + 'HOW IT DIFFERS: certen_readiness JUDGES (ordered checks, `ready` | `blocked` | `unconfirmed`, a fix in words, the key page also compared with Accumulate itself) and takes several reads; this is the one cheap read with no judgement '
      + 'and no Accumulate comparison. Use this to look, and to read credits or a balance back after certen_credits_topup or certen_gas_drip; use certen_readiness before signing or sending. '
      + 'certen_platform_ready is about CERTEN itself, not an identity. Free and changes nothing. Needs identity:read or identity:write.',
    inputSchema: {
      type: 'object',
      properties: {
        identity_id: str('The identity\'s id (UUID); certen_portfolio_get lists them. An acc:// URL is not accepted.'),
        chain: str('Optional. A chain to include that chain\'s account and native balance for, e.g. base-sepolia. Omitted, the `chain` section is null.'),
      },
      required: ['identity_id'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runIdentityReadinessTool(c, a, env),
  },
  {
    name: 'certen_intent_quote',
    tier: 'read',
    mutates: false,
    endpoint: 'POST /v1/transaction/quote',
    description:
      'An ESTIMATE of what an intent would cost and whether the gateway would admit it right now, with nothing created, charged, held or signed. It is not a quote: there is no `quote_id`, it promises nothing, '
      + 'and it holds only as of `evaluated_at` (balances move, a chain can be suspended, the FX rate shifts). `estimate` is always true. Always relay `not_checked` with the answer: it lists what was NOT looked at '
      + '(the identity and its key page, destination-chain gas, quota, header conditions, the bridge\'s own validation), so an estimate that finds nothing wrong is never more than `checked`. A funds shortfall is '
      + 'reported as a fact in `billing.funds` (`covered`, `shortfall_usd`), not as an error; where billing is off, `billing.state` says nothing is priced. Takes the intent you would pass to certen_transaction_open, '
      + 'and the same chain rule applies. HOW IT DIFFERS from certen_quote: that is a price-book quote for one sku on one chain and returns a BINDING `quote_id` to open the transaction with; this estimates a whole '
      + 'intent\'s price and admission and binds nothing. certen_pricing says what operations cost in general. Free. The gateway requires the transaction:write scope for it (it rehearses creating a transaction), '
      + 'so a read-only key is refused with a 403 even though this creates nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        intent: {
          type: 'object',
          description:
            'The intent you would pass to certen_transaction_open: {legs:[{chain,toAddress,amount}]}, or a leg with `contractCall` '
            + '({fromChain,toChain,...} without `execution` `kernel` is the format of before 2026-12-26, which the hosted gateway refuses; with it that shape reads `amount` in base units, so state `legs`). In `legs`, `amount` is in WHOLE units ("0.001" ETH), `contractCall.value` in base units (wei), both STRINGS. Every chain it names must be one this server enables.',
        },
        execution: {
          type: 'string',
          enum: ['kernel'],
          description:
            '`kernel`: price a payment that runs from the identity\'s kernel account. Needed on the hosted gateway: without it the format is the one of before 2026-12-26, which it refuses with LEGACY_INTAKE_CLOSED; leave it out only on a gateway of your own that still takes that. State it as `legs` (amounts in WHOLE units, e.g. "0.5"; a call\'s value in wei); '
            + 'the legs of one chain run together or not at all, each chain on its own.',
        },
        proof_class: {
          type: 'string',
          enum: ['on_demand', 'on_cadence'],
          description: 'How you would ask for the proof cycle, as in certen_transaction_open. Left out, the intent is priced as unclassified, as admission does.',
        },
        identity_id: str('With `execution: kernel`: the identity that would pay (UUID). Then `kernel_rules` says whether its kernel accounts could run the payment now; `mismatch` means it would be refused. Without it `kernel_rules` is `unknown`.'),
      },
      required: ['intent'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runIntentQuoteTool(c, a, env),
  },
];

/**
 * What the caller must know about the signing data the gateway just returned: either the rebuilt summary of what a signature would authorise, or why
 * it could not be checked. Never thrown: the intent or request already exists, and an agent has to be told both things.
 */
async function signingFor(created: { signing_data?: unknown }, check: () => Promise<SigningSummary>): Promise<Record<string, unknown>> {
  if (!created.signing_data) return {}; // provider mode: there is nothing for the caller to sign
  try {
    return { signing: await check() };
  } catch (e) {
    if (e instanceof CertenSigningDataError) return { signing_check: { ok: false, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
    throw e;
  }
}

// ── write tier ──────────────────────────────────────────────────────────────────────────────────

const WRITE_TOOLS: ToolDef[] = [
  {
    name: 'certen_webhook_redeliver',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/webhooks/deliveries/{id}/redeliver',
    description:
      'Send a failed delivery again. Genuinely NOT idempotent — each call delivers again, which is '
      + 'the entire point — so confirm the receiver can handle a repeat before using it. Check '
      + 'certen_webhook_deliveries first: redelivering to an endpoint that is inactive or failing '
      + 'verification will fail the same way it did the first time.',
    inputSchema: {
      type: 'object',
      properties: {
        deliveryId: str('Delivery id, from certen_webhook_deliveries'),
        confirm: CONFIRM,
      },
      required: ['deliveryId', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) => c.webhooks.redeliver(s(a, 'deliveryId')),
  },
  {
    name: 'certen_billing_register_payer',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: true,
    endpoint: 'POST /v1/billing/deposit-addresses',
    description:
      'Register a wallet this organization pays from, so every future deposit sent from it is '
      + 'credited automatically with no payment intent and no exact-amount matching. This is what a '
      + 'PAYMENT_REQUIRED refusal recommends: its `how_to_pay.register_sender` names this endpoint. '
      + 'Only register an address the user has confirmed is theirs — an address belongs to ONE '
      + 'organization per chain, a duplicate is rejected rather than merged (409), and registering '
      + 'someone else\'s wallet would credit their money here. It does not move funds or verify '
      + 'ownership; it only says where deposits will come from.',
    inputSchema: {
      type: 'object',
      properties: {
        chain: str('Chain the wallet sends on, e.g. base-sepolia'),
        address: str('The sending wallet address, 0x followed by 40 hex characters'),
        label: str('A name for the user\'s own reference'),
        confirm: CONFIRM,
      },
      required: ['chain', 'address', 'confirm'],
      additionalProperties: false,
    },
    run: async (c, a) => c.billing.registerPayerAddress({
      chain: await assertChainUsable(c, s(a, 'chain')),
      address: s(a, 'address'),
      label: optS(a, 'label'),
    }),
  },
  {
    name: 'certen_kernel_account_stop',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: true,
    endpoint: 'DELETE /v1/kernel-accounts/{id}',
    alsoReaches: ['GET /v1/kernel-accounts'],
    description:
      'Stop paying for a kernel account, by the `id`, the address and the chain that certen_kernel_accounts names; it is refused when they do not belong together. Without `confirm` the answer shows the account. New payments of it then wait until somebody registers it again, which takes a signature by a key of the account; what was admitted '
      + 'before is still sent and charged. Show the person the account and its address first, and stop only one that they named. KERNEL_REGISTERED_AGAIN means that the organization pays for the account under a newer id, '
      + 'which the message names: ask again before you stop that one.',
    inputSchema: {
      type: 'object',
      properties: { id: str('The id of the registration (UUID), not the address of the account'), kernel: str('The address of the account, as the person named it: `address` of the list where there is one, else `kernel`'), chain_id: num('The `chain_id` of the account that the person means: the same address stands on several chains'), confirm: CONFIRM },
      required: ['id', 'kernel', 'chain_id', 'confirm'],
      additionalProperties: false,
    },
    preview: async (c, a) => {
      const k = await payerToStop(c, a);
      return { account: { id: k.id, chain_id: k.chain_id, address: k.address ?? k.kernel, data_account: k.principal, control_account: k.control, created_at: k.created_at } };
    },
    run: async (c, a) => c.kernelAccounts.stop((await payerToStop(c, a)).id),
  },
  {
    name: 'certen_identity_create',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/identity',
    description:
      'Provision a new identity. Consumes organization identity quota. '
      + 'By default this WAITS until the identity is genuinely usable — provisioned AND able to '
      + 'sign — which takes a minute or two of real on-chain work. Pass wait:false to get the 202 '
      + 'back immediately, then poll certen_identity_get until status is terminal AND can_sign is '
      + 'true (can_sign has three values: true, false, and null meaning "could not check" — never '
      + 'treat null as usable). '
      + 'Both publicKey and publicKeyHash are required: the hash alone cannot sign, and an identity '
      + 'created without the key is rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('Identity name — must be unique in the org'),
        publicKeyHash: str('sha256 of the RAW 32-byte public key, hex'),
        publicKey: str('Public key, 64-char hex. REQUIRED — the hash alone cannot sign.'),
        chains: { type: 'array', items: { type: 'string' }, description: 'Chains to link: an account in the format of before 2026-12-26, which the hosted gateway refuses. Leave it out: the holder of the keys opens a kernel account (certen_kernel_setup_plan)' },
        credits: num('Initial credits'),
        wait: bool('Wait until the identity can actually sign (default true)'),
        timeoutMs: num('How long to wait when wait is true (default 300000)'),
        confirm: CONFIRM,
      },
      // `publicKey` is REQUIRED, matching the gateway.
      //
      // It was optional here while the gateway rejects an external identity that lacks it — so an
      // agent following this schema made a call that could only ever 400. The gateway added that
      // rejection because the hash alone produces an identity that can never sign, cannot be
      // repaired, and still consumes the org's quota; advertising it as optional handed agents the
      // exact mistake the gateway had just been taught to refuse.
      required: ['name', 'publicKeyHash', 'publicKey', 'confirm'],
      additionalProperties: false,
    },
    // Waits by default.
    //
    // `create` returns 202 and provisioning continues, so its response says nothing about whether
    // the identity works. The instruction "poll certen_identity_get until terminal and can_sign is
    // true" is several more tool calls, and it asks the agent to re-implement a contract it can get
    // wrong in a way that is invisible: `can_sign` is three-valued, and reading null as false — or
    // as ready — produces an identity that fails at the last step of every later flow.
    //
    // `createAndWait` already encodes that correctly, including distinguishing a timeout (provisioning
    // may yet finish) from a genuine failure. One call, and the agent gets an identity it can use.
    run: async (c, a) => {
      const params = {
        name: s(a, 'name'),
        publicKeyHash: s(a, 'publicKeyHash'),
        publicKey: optS(a, 'publicKey'),
        chains: Array.isArray(a.chains)
          ? await Promise.all((a.chains as unknown[]).map((x) => assertChainUsable(c, String(x))))
          : undefined,
        credits: optN(a, 'credits'),
      };
      return a.wait === false
        ? c.identity.create(params)
        : c.identity.createAndWait(params, { timeoutMs: optN(a, 'timeoutMs') ?? 300_000 });
    },
  },
  {
    name: 'certen_identity_update',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: true,
    endpoint: 'PATCH /v1/identity/{id}',
    description: 'Link or unlink chains on an identity, or set its webhook URL.',
    inputSchema: {
      type: 'object',
      properties: {
        identityId: str('Identity UUID'),
        linkChains: { type: 'array', items: { type: 'string' }, description: 'Chains to link: an account in the format of before 2026-12-26, which the hosted gateway refuses. Leave it out: the holder of the keys opens a kernel account (certen_kernel_setup_plan)' },
        unlinkChains: { type: 'array', items: { type: 'string' }, description: 'Chains to unlink' },
        webhookUrl: str('Webhook URL'),
        confirm: CONFIRM,
      },
      required: ['identityId', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) =>
      c.identity.update(s(a, 'identityId'), {
        linkChains: Array.isArray(a.linkChains) ? (a.linkChains as string[]) : undefined,
        unlinkChains: Array.isArray(a.unlinkChains) ? (a.unlinkChains as string[]) : undefined,
        webhookUrl: optS(a, 'webhookUrl'),
      } as never),
  },
  {
    name: 'certen_identity_retire',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: true,
    endpoint: 'DELETE /v1/identity/{id}',
    description: 'Retire an identity, freeing its quota slot. Not reversible.',
    inputSchema: {
      type: 'object',
      properties: { identityId: str('Identity UUID'), confirm: CONFIRM },
      required: ['identityId', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) => c.identity.retire(s(a, 'identityId')),
  },
  // The two tools below SPEND the platform's funds (its sponsor account), never the organisation's balance. `destructive: false`: they only add (credits, native
  // token). `idempotent: false`: called again with the same arguments and no `idempotency_key`, each call makes its own key and is its own draw. Only a repeat
  // WITH the same key is one request, which is why the key is returned and the description says to keep it.
  {
    name: 'certen_credits_topup',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/identity/{id}/credits',
    description:
      'SPENDS THE PLATFORM\'S FUNDS. Adds Accumulate credits to an identity\'s key page, paid by CERTEN\'s sponsor account; the organization is not charged. 1 credit = $0.01, and `credits` is a COUNT of credits '
      + '(300 is $3.00 of credits), never an amount of ACME. Use it only when certen_identity_readiness shows `credits.value` low (an identity is provisioned with a fixed grant, and a write spends a fraction of a credit) '
      + 'and a person has agreed. It is OFF on most deployments (CREDIT_TOPUP_DISABLED: the operator has not switched it on; say so plainly, retrying cannot enable it), limited per request (500 credits by default) '
      + 'and per day per identity and organization (CREDIT_TOPUP_LIMIT; a top-up whose outcome was not known counts). The gateway requires an Idempotency-Key: this tool sends yours, or makes one, and RETURNS it as '
      + '`idempotency_key` (on a failure too). KEEP IT: a repeat with the same key is never a second draw, and a repeat with a new key is. The answer is never "applied": `submitted` means the bridge accepted a '
      + 'transaction and the network has not confirmed it; `unconfirmed` means the outcome is UNKNOWN and the credits MAY have been applied. After `unconfirmed`, or after a timeout, do NOT top up again with a new '
      + 'key: read the credits back with certen_identity_readiness and compare with `credits_before`; to repeat the request itself, pass the same `idempotency_key`. A `credits` that is not a whole number of at least 1 '
      + 'is refused before any request. Requires identity:write, and confirm:true.',
    inputSchema: {
      type: 'object',
      properties: {
        identity_id: str('The identity whose key page is topped up (UUID); certen_portfolio_get lists them.'),
        credits: { type: 'integer', minimum: 1, description: 'How many CREDITS to add: a whole number of at least 1. 1 credit = $0.01. A count of credits, never an amount of ACME.' },
        idempotency_key: str('Optional. Your own key for this request (1 to 128 characters: letters, digits, . _ : -). Left out, one is made and returned. Pass the SAME key to repeat the SAME request; never a new one after a timeout or an unconfirmed answer.'),
        confirm: CONFIRM,
      },
      required: ['identity_id', 'credits', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) => runCreditsTopupTool(c, a),
  },
  {
    name: 'certen_gas_drip',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/identity/{id}/chain-accounts/{chain}/drip',
    description:
      'SPENDS THE PLATFORM\'S FUNDS, ON TESTNETS ONLY. Asks the platform\'s sponsor wallet to send the identity\'s own account on `chain` (deployed or kernel) a small, fixed amount of native token (ETH, or TEL on Telcoin Adiri) '
      + 'so it can pay for its first transactions without a faucet. There is no destination and no amount to name: the account is one that the gateway recorded for the identity (`kernel_account` asks for a kernel account) and the amount is the '
      + 'operator\'s setting; an argument naming either is refused. Use it when certen_identity_readiness (with `chain`) or certen_chain_balance shows the account short of gas, and a person has agreed. '
      + 'Result `status`: `sent` (the gateway reports it mined: `tx_hash`, `explorer_url`), `skipped` (the account already held enough; nothing was sent), or `unconfirmed` (the drip MAY have been sent and counts '
      + 'against the limits as if it had: do NOT drip again with a new key, read the balance with certen_chain_balance first). It is OFF on most deployments (DRIP_DISABLED: the operator has not switched it on; '
      + 'say so plainly, retrying cannot enable it; fund the account from a faucet instead), allowed once per account and chain per cooldown and under a daily ceiling (DRIP_LIMIT), and refused on any chain '
      + 'that is not a testnet (DRIP_TESTNET_ONLY). The gateway requires an Idempotency-Key: this tool sends yours, or makes one, and RETURNS it as `idempotency_key` (on a failure too). KEEP IT: a repeat with '
      + 'the same key is never a second drip, and a repeat with a new key is. Requires identity:write, and confirm:true.',
    inputSchema: {
      type: 'object',
      properties: {
        identity_id: str('The identity whose own account is dripped (UUID); certen_portfolio_get lists them.'),
        chain: str('The testnet the account is on, e.g. base-sepolia. certen_chains_enabled lists what this server accepts.'),
        kernel_account: str('Optional. `kernel`: to the identity\'s kernel account there. With several on the chain, the data account that the kernel obeys (acc://…/kernel). Never a chain address.'),
        idempotency_key: str('Optional. Your own key for this request (1 to 128 characters: letters, digits, . _ : -). Left out, one is made and returned. Pass the SAME key to repeat the SAME request; never a new one after a timeout or an unconfirmed answer.'),
        confirm: CONFIRM,
      },
      required: ['identity_id', 'chain', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runGasDripTool(c, a, env),
  },
  {
    name: 'certen_transaction_open',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/transaction',
    description:
      'Open a transaction intent and return its `signing_data.hash_to_sign`, with `signing`: what a signature on it would authorise, rebuilt '
      + 'from the transaction the gateway returned and matched to this request (principal, each leg\'s chain, target, value and calldata, events, deadline, '
      + 'authorities). Show `signing.text` to the person who will sign. If `signing_check` is present instead, the gateway\'s transaction could NOT be '
      + 'checked or did not match: DO NOT SIGN the hash; its `code` and `message` say why. '
      + 'THIS SERVER DOES NOT SIGN AND HOLDS NO KEY. Nothing executes until a signature is submitted '
      + 'with certen_transaction_submit_signature. Sign the RAW BYTES of the returned hex hash '
      + 'wherever the key actually lives — do not hash it again and do not sign the ASCII of the hex. '
      + '`null` for `subject`, `additionalAuthorities`, `expiresAt` or `idempotencyKey`, or for a limit inside `intent`, means that it is not given.',
    inputSchema: {
      type: 'object',
      properties: {
        identityId: str('Identity UUID that will sign'),
        intent: {
          type: 'object',
          description:
            'A payment: {legs:[{chain,toAddress,amount}]}, with `execution` `kernel` '
            + '({fromChain,toChain,...} without it is the format of before 2026-12-26, which the hosted gateway refuses with LEGACY_INTAKE_CLOSED; with `execution` `kernel` that shape means base units: it is refused with KERNEL_INTENT_INVALID before anything is opened, so state `legs`). In `legs`, `amount` is in WHOLE units ("0.001" ETH), `contractCall.value` in base units (wei), both STRINGS. A contract call is `contractCall` on a leg: '
            + '{target,functionSignature,args,value,expectedEvents:[{contract,topic0,dataHash?}]}. With `execution` `kernel` it must name at least one event '
            + '(topic0 is the keccak256 of e.g. "Paid(bytes32,address)"), or it is refused with EFFECT_REQUIRED before anything is opened; ask the person which event shows that the call worked, never invent one.',
        },
        // An OBJECT keyed by role — not a list, and not the address being called. Declared as a string
        // array, this invited exactly the payload the endpoint rejects with
        // `/contract_addresses must be object`: the same bug that made every SDK contractCall fail with
        // a 400 naming a field the caller never set by hand.
        contractAddresses: {
          type: 'object',
          description:
            'Override the CERTEN deployment addresses (anchor, anchorV2, abstractAccount, entryPoint, '
            + 'factory). OMIT unless targeting a non-standard deployment — the gateway applies the '
            + 'correct defaults. This is NOT the contract you are calling.',
        },
        signerKeyPage: str('Which key page signs, e.g. acc://org.acme/book/2'),
        signerPublicKey: str('Which seat on the page signs, 64-char hex'),
        proofClass: {
          type: 'string',
          enum: ['on_demand', 'on_cadence'],
          description:
            'When the proof cycle runs. `on_demand` (default) starts immediately and takes minutes, '
            + 'not seconds. `on_cadence` batches it with other proofs: cheaper. Affects when '
            + 'the proof is produced, never what it proves.',
        },
        additionalAuthorities: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', pattern: '^acc://' },
          description:
            'OMIT unless the user names a further key book that must approve this one payment (acc:// URLs, at most 8). For a payment from a kernel account a gateway '
            + 'whose proofs cannot carry it yet refuses it (422 KERNEL_AUTHORITIES_ON_ACCOUNT). To make every payment wait for a key book, add it to the payment account (<adi>/kernel). '
            + 'A gateway whose operator has opted out refuses it for every payment (HEADER_AUTHORITY_NOT_EXECUTABLE).',
        },
        subject: {
          type: 'object',
          properties: {
            adi: str('The ADI of the subject, e.g. acc://agent-7.acme'), type: { type: 'string', enum: ['agent', 'merchant', 'client'] },
            grantor: { type: 'object', properties: { adi: { type: 'string' }, key_book: { type: 'string' } }, required: ['adi', 'key_book'], description: 'Who gave the Grant, when it is not the identity that pays.' },
            key_book: { type: 'string' }, id: str('Your own reference. It is written on Accumulate, where everybody can read it.'),
          },
          required: ['adi', 'type'],
          additionalProperties: false,
          description:
            'OPTIONAL. Whom a payment from a kernel account is for, e.g. the agent. Needs `intent.grantRef` {grantId, version, grantHash}; `intent.mandateRef` {mandateId, version, mandateHash}, '
            + '`intent.policyHash` and `intent.exceptionRequested` go beside it. All of them are signed with the payment. The gateway holds the Grant, the subject and the mandate to '
            + 'Accumulate and refuses by name what does not hold (GRANT_REFUSED, SUBJECT_UNPROVEN, MANDATE_REFUSED). The kernel account itself does not check them.',
        },
        expiresAt: str(
          'OPTIONAL deadline, RFC 3339 with an offset (e.g. 2026-09-14T12:30:00Z), between 90 seconds and 7 days from now '
          + '(the gateway minimum is 60 s; 90 s leaves room for request latency). If signatures '
          + 'are still missing when it passes, the intent ends failed with reason_code "expired" and nothing executes.',
        ),
        execution: {
          type: 'string',
          enum: ['kernel'],
          description:
            '`kernel`: the payment or call runs from the identity\'s kernel account (certen_readiness has it as `context.kernel_account`). Needed on the hosted gateway: without it the format is the one of before 2026-12-26, which it refuses with LEGACY_INTAKE_CLOSED; leave it out only on a gateway of your own that still takes that. State it as `legs` (amounts in WHOLE units, e.g. "0.5"; a call\'s value in wei); '
            + 'the legs of one chain run together or not at all, each chain on its own unless the intent asks for an order: `executionMode` `sequential` '
            + '(or `rollbackPolicy` `stop`) runs the chains one after the other in the order of the legs, held back after one that cannot run; with '
            + '`rollbackPolicy` `continue_on_failure` the later ones run all the same. The order is signed (the header\'s metadata) and is SERVICED, not '
            + 'enforced: a third party who proves a later leg himself can run it early. The signing check names it in words.',
        },
        idempotencyKey: str('Idempotency key. One is generated if omitted — do not omit it on a retry.'),
        confirm: CONFIRM,
      },
      required: ['identityId', 'intent', 'confirm'],
      additionalProperties: false,
    },
    run: async (c, a) => {
      assertKernelLegs(a.intent, a.execution);
      assertLegAmounts(a.intent);
      await assertIntentChains(c, a.intent);
      const created = await c.transaction.create({
        identityId: s(a, 'identityId'),
        execution: optS(a, 'execution'),
        intent: a.intent as never,
        // Pass through only when it is the object the endpoint expects; an array here is the caller
        // misreading the field, and forwarding it just produces a confusing 400.
        contractAddresses: (a.contractAddresses && typeof a.contractAddresses === 'object'
          && !Array.isArray(a.contractAddresses)) ? (a.contractAddresses as never) : undefined,
        signerKeyPage: optS(a, 'signerKeyPage'),
        signerPublicKey: optS(a, 'signerPublicKey'),
        proofClass: optS(a, 'proofClass') as never,
        // Validated (and normalised) by the SDK before anything is sent; a bad value is refused there.
        // There and null or empty: handed on as it is, and refused there. A payment is not opened without what was named.
        ...Object.fromEntries(['subject', 'additionalAuthorities', 'expiresAt', 'idempotencyKey'].filter((k) => k in a).map((k) => [k, a[k]])),
      } as never);
      // The intent is open now. Whether its signing data can be trusted is reported WITH it, never instead of it: an agent must see both.
      const intent = a.intent as Record<string, unknown>;
      const signing = await signingFor(created as unknown as { signing_data?: unknown; intent_id?: string }, async () => {
        const adiUrl = typeof intent.adiUrl === 'string' && intent.adiUrl ? intent.adiUrl : (await c.identity.get(s(a, 'identityId'))).adi_url;
        return checkIntentSigning((created as { signing_data?: unknown }).signing_data, {
          intentId: (created as { intent_id?: string }).intent_id,
          adiUrl,
          intent,
          subject: a.subject,
          signerPublicKey: optS(a, 'signerPublicKey'),
          signerKeyPage: optS(a, 'signerKeyPage'),
          ...(a.additionalAuthorities ? { additionalAuthorities: a.additionalAuthorities as string[] } : {}),
          expiresAt: optS(a, 'expiresAt'),
          ...(a.execution === 'kernel' ? { execution: 'kernel' as const } : {}),
        });
      });
      return { ...withDestinationNote(created as unknown as Record<string, unknown>), ...signing };
    },
  },
  {
    name: 'certen_transaction_submit_signature',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: false,
    endpoint: 'POST /v1/transaction/{id}/signature',
    description:
      'Submit a signature you produced elsewhere, authorizing the intent to execute. '
      + 'THIS IS THE POINT OF NO RETURN — after this the transaction is relayed and executes on '
      + 'chain. The signature must come from the key nominated when the intent was opened.',
    inputSchema: {
      type: 'object',
      properties: {
        intentId: str('Intent id'),
        signature: str('Signature over hash_to_sign, 128-char hex'),
        publicKey: str('Public key that produced the signature, 64-char hex'),
        confirm: CONFIRM,
      },
      required: ['intentId', 'signature', 'publicKey', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) =>
      c.transaction.submitSignature(s(a, 'intentId'), {
        signature: s(a, 'signature'),
        publicKey: s(a, 'publicKey'),
      } as never),
  },
  {
    name: 'certen_sign_create',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/sign',
    description:
      'Open a sign request — a vote on a multi-signature transaction. Returns signing data to be '
      + 'signed elsewhere. `vote` is a lowercase string: approve, reject or abstain (not "accept", '
      + 'not a number). The vote is folded into the signature preimage, so it is fixed here and '
      + 'cannot be changed when the signature is submitted. '
      + 'The kind of target is INFERRED from targetId, so there is no type to choose: a UUID is an '
      + 'inbox action id from certen_pending_list and the gateway derives the signer from it, while '
      + 'a 64-character transaction hash (bare, 0x-prefixed, or as an acc://<hash>@<account> TxID) '
      + 'has no inbox row behind it and REQUIRES identity, signerUrl and publicKey. Pass a UUID '
      + 'straight through from certen_pending_list rather than re-deriving a hash. '
      + 'Where CERTEN keeps the key it signs in this call. An approve of a change of who controls a kernel account is then refused first with CONTROL_VOIDS_UNSEEN and nothing signed: `voids` says '
      + 'what the change takes away. Show it to the person, and only after THEIR yes call again with `controlVoidsSeen`, exactly `voided_payments`, or [] when that is null: which payments are lost is then NOT known, and the person has to be told so.',
    inputSchema: {
      type: 'object',
      properties: {
        targetId: str(
          'Inbox action id (UUID) from certen_pending_list, or an Accumulate transaction hash / TxID',
        ),
        identity: str('Identity ADI, e.g. acc://org.acme — required with a transaction hash'),
        signerUrl: str('Signer URL — required with a transaction hash'),
        publicKey: str('Public key that will sign, 64-char hex — required with a transaction hash'),
        vote: { type: 'string', enum: ['approve', 'reject', 'abstain'], description: 'Vote to cast' },
        releaseList: { type: 'object', description: 'Published release list, from the person and never from a transaction: needed for an approve of a change of who controls a kernel account' },
        context: { type: 'object', description: 'OPTIONAL with releaseList: { currentVerifiers: { "<chain id>:<kernel>": [addresses] } }, the verifiers the kernel account has now. Without it an approve of a change to one half of a pair of adapters is refused, and so is one that takes an adapter away once the list has a pair for the next rules of Accumulate (update_coming_unknown)' },
        controlVoidsSeen: { type: 'array', items: { type: 'string' }, maxItems: 10000, description: 'Only where CERTEN keeps the key: the transaction hash of every payment that the PERSON was shown as void with this change of control, [] when none was listed. Leave it out the first time; never fill it in without their yes.' },
        confirm: CONFIRM,
      },
      // Only targetId is unconditionally required: an inbox id derives the other three. The hash
      // path still needs them, and `run` refuses with a message naming what is missing — a schema
      // cannot express "required only when targetId is a hash", and marking them required outright
      // would make the inbox path unusable.
      required: ['targetId', 'confirm'],
      additionalProperties: false,
    },
    run: async (c, a, env = process.env) => {
      const target = resolveSignTarget(s(a, 'targetId'));
      const vote = optS(a, 'vote') ?? 'approve';
      const seen = voidsSeenOf(a);
      const known = a.context as KernelReviewContext | undefined;
      const list = a.releaseList ? {
        release: a.releaseList as KernelReleaseList, ...(known?.currentVerifiers ? { currentVerifiers: known.currentVerifiers } : {}), ...(known?.paymentPartition ? { paymentPartition: known.paymentPartition } : {}),
        partitionOf: (account: string) => readAccountPartition(account, { rpc: env[ACCUMULATE_RPC_ENV_VAR]?.trim() || DEFAULT_ACCUMULATE_RPC }),
        updateLevelOf: (partition: string) => readUpdateLevel(partition, { rpc: env[ACCUMULATE_RPC_ENV_VAR]?.trim() || DEFAULT_ACCUMULATE_RPC }),
      } : {};
      if (target.type === 'pending_action') {
        const created = await c.sign.create({
          type: 'pending_action',
          targetId: target.targetId,
          identity: optS(a, 'identity'),
          signerUrl: optS(a, 'signerUrl'),
          publicKey: optS(a, 'publicKey'),
          vote,
          ...(seen ? { controlVoidsSeen: seen } : {}),
        });
        // An inbox id does not name the transaction, so the data can be rebuilt and described but not matched to anything the caller named.
        const sd = (created as unknown as { signing_data?: unknown }).signing_data as { transaction?: unknown } | undefined;
        const signing = await signingFor(created as never, () => inspectSigningData(sd, { existing: true, ...list }));
        return { ...(created as unknown as Record<string, unknown>), ...signing };
      }
      const missing = (['identity', 'signerUrl', 'publicKey'] as const).filter((k) => !optS(a, k));
      if (missing.length > 0) {
        // Name the fields AND the reason, so the model can fix the call rather than retry it
        // unchanged. A transaction hash carries no inbox row, so nothing on the gateway side can
        // supply these.
        throw new CertenError(
          `certen: signing by transaction hash requires ${missing.join(', ')}. `
          + 'targetId is a transaction hash, which has no pending-action row behind it, so the '
          + 'gateway cannot derive the signer. An inbox action id (UUID) from certen_pending_list '
          + 'needs none of them.',
          0,
          'MISSING_SIGNER_DETAILS',
        );
      }
      const created = await c.sign.create({
        type: 'pending_tx',
        targetId: target.targetId,
        identity: s(a, 'identity'),
        signerUrl: s(a, 'signerUrl'),
        publicKey: s(a, 'publicKey'),
        vote,
        ...(seen ? { controlVoidsSeen: seen } : {}),
      });
      // For a transaction named by hash the data is rebuilt and matched to THAT transaction, the vote, the signer and the page.
      const signing = await signingFor(created as never, () => checkCosigning((created as unknown as { signing_data?: unknown }).signing_data, {
        transactionHash: target.targetId,
        signerPublicKey: optS(a, 'publicKey')!,
        signerKeyPage: optS(a, 'signerUrl')!,
        vote: vote as 'approve' | 'reject' | 'abstain',
        ...list,
      }));
      return { ...(created as unknown as Record<string, unknown>), ...signing };
    },
  },
  {
    name: 'certen_agent_cancel_by_reject_vote',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/sign',
    description:
      'Cancel by reject vote (AGT-3): open a REJECT sign request on a PENDING Accumulate transaction, for a required authority, as a '
      + 'person-held act with a named seat (seat:<name>) and a reason of at least 10 characters, for the agent named by subject. Returns signing '
      + 'data to be signed elsewhere, rebuilt and matched to that transaction, the reject vote and the signer, and seatRecord: the form the named '
      + 'person submits at the seat (POST /agents/interventions) so the act is recorded in the seat\'s decision log; this server holds no person '
      + 'session and records nothing there (recordedAtSeat: false). '
      + `${EXPOSURE_WINDOW_STATEMENT} A reject is a verdict only when the book can no longer reach its threshold.`,
    inputSchema: {
      type: 'object',
      properties: {
        txHash: str('The pending Accumulate transaction: 64-hex hash, 0x-prefixed, or acc://<hash>@<account> TxID'),
        identity: str('Identity ADI the vote is cast as, e.g. acc://org.acme'),
        subject: str('The agent ADI whose pending transaction is rejected (the seat record\'s subject), e.g. acc://agent-7.org.acme'),
        signerUrl: str('The required authority\'s key page that votes'),
        publicKey: str('Public key that will sign, 64-char hex'),
        seat: str('The named seat that acts, seat:<name>'),
        reason: str('Why, at least 10 characters'),
        confirm: CONFIRM,
      },
      required: ['txHash', 'identity', 'subject', 'signerUrl', 'publicKey', 'seat', 'reason', 'confirm'],
      additionalProperties: false,
    },
    run: async (c, a) => {
      // The SDK's own first half of cancelByRejectVote (one implementation): seat, reason, subject, transaction and page checked, the REJECT sign
      // request opened, the seat record built. The SDK half signs with a key it holds; this server holds none and returns the checked signing data.
      const o = await openRejectVote(c, { identity: s(a, 'identity'), subject: s(a, 'subject'), txHash: s(a, 'txHash'), signerUrl: s(a, 'signerUrl'), publicKey: s(a, 'publicKey'), seat: s(a, 'seat'), reason: s(a, 'reason') });
      const signing = await signingFor(o.created as never, () => checkCosigning((o.created as unknown as { signing_data?: unknown }).signing_data, {
        transactionHash: o.txHash, signerPublicKey: s(a, 'publicKey'), signerKeyPage: s(a, 'signerUrl'), vote: 'reject',
      }));
      return {
        ...(o.created as unknown as Record<string, unknown>), ...signing, vote: 'reject', seat: o.seat, reason: o.reason, exposure_window: EXPOSURE_WINDOW_STATEMENT,
        seatRecord: o.seatRecord, recordedAtSeat: o.recordedAtSeat, seatRecordStatement: o.seatRecordStatement,
      };
    },
  },
  {
    name: 'certen_sign_submit_signature',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: false,
    endpoint: 'POST /v1/sign/{id}/signature',
    description:
      'Submit the signature for a sign request, casting the vote. A spent sign request 404s rather '
      + 'than replaying — on failure, open a fresh sign request instead of resubmitting.',
    inputSchema: {
      type: 'object',
      properties: {
        signRequestId: str('Sign request id'),
        signature: str('Signature, 128-char hex'),
        publicKey: str('Public key that produced it, 64-char hex'),
        confirm: CONFIRM,
      },
      required: ['signRequestId', 'signature', 'publicKey', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) =>
      c.sign.submitSignature(s(a, 'signRequestId'), {
        signature: s(a, 'signature'),
        publicKey: s(a, 'publicKey'),
      }),
  },
  {
    name: 'certen_kernel_control_open',
    tier: 'write',
    mutates: true,
    destructive: false,
    idempotent: false,
    endpoint: 'POST /v1/governance',
    description:
      'Open a change of WHO CONTROLS a kernel account (a CONTROL intent: verifiers or attestors added or removed). Whoever such a change puts in charge can move everything the account holds. '
      + 'Two calls, with a PERSON between them. The first sends and signs nothing: it reviews the change against the release list and answers `to_confirm` with `text`, the change in plain words. '
      + 'Show it word for word to the person who controls the account. Only after THEIR yes, call again with `acceptedText` set to `text_hash`; do not say yes for them. Then the entry is prepared, '
      + 'and `signing` is there if the signing data is exactly this change; with `signing_check` instead, DO NOT SIGN. '
      + '`voids` says what the change takes away: payments of the account that have not run, and digests it approved. Show it to the person before the signature is made. '
      + 'THIS SERVER DOES NOT SIGN AND HOLDS NO KEY: sign the raw bytes of `signing.hashes.toSign` where the key lives, then certen_governance_submit_signature. '
      + 'Where CERTEN keeps the key it would sign at once, so the answer is first `voids_to_confirm`, with nothing signed: show `voids`, and after THEIR yes call again with `controlVoidsSeen`, exactly the list that was shown. '
      + 'A verifier that is not on `release` is refused (KERNEL_REVIEW_REFUSED); there is no default list, and an agent must not make one up. '
      + 'So is a light-client verifier for another partition of Accumulate than the account is on (verifier_partition), one adapter of a pair without the other (control_pair_incomplete), and a new pair added '
      + 'and the old one removed in one change (control_pair_order). Once the list has a pair for the next rules of Accumulate, a change that leaves the account with none of them is refused too (update_coming): '
      + 'from that update on the account could neither pay nor be changed, for good. Moving on takes two: add the new pair; when that has run, remove the old one. Payments that wait are lost by each, so let them finish first.',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'object', description: 'The CONTROL intent as `certen kernel build` or kernelIntentToJson() writes it' },
        release: { type: 'object', description: 'The release list that the person trusts: { kernelCreationHash, chains: { "<chain id>": { verifiers: [{ address, codeHash, name, partition, role, anchor }], nobodySigns: [addresses for which nobody signs any more], somebodySigns: [addresses of verifiers of the validators for which somebody signs] } } }. Required' },
        keyPage: str('The key page that signs, of a key book that holds the control account, e.g. acc://harbor.acme/control-book/1'),
        signerPublicKey: str('The PUBLIC key that will sign, 64-char hex'),
        context: { type: 'object', description: 'OPTIONAL facts for the review: `context` of certen_kernel_next, or { currentVerifiers, paymentAccount, pendingControlIntents, authorities }' },
        acceptedText: str('`text_hash` of the text that the person said yes to. Leave it out the first time'),
        controlVoidsSeen: { type: 'array', items: { type: 'string' }, maxItems: 10000, description: 'Only where CERTEN keeps the key: the transaction hash of every payment that the PERSON was shown as void with this change of control, [] when none was listed. Leave it out the first time; never fill it in without their yes.' },
        confirm: CONFIRM,
      },
      required: ['intent', 'release', 'keyPage', 'signerPublicKey', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a, env = process.env) => runKernelControlOpen(c, a, env),
  },
  {
    name: 'certen_governance_submit_signature',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: false,
    endpoint: 'POST /v1/governance/{id}/signature',
    description:
      'Submit a signature for a governance operation — changing delegates, thresholds or key pages. '
      + 'Governance changes alter who can authorize future transactions, so a mistake here is not '
      + 'limited to one transaction.',
    inputSchema: {
      type: 'object',
      properties: {
        governanceId: str('Governance operation id'),
        signature: str('Signature, 128-char hex'),
        publicKey: str('Public key that produced it, 64-char hex'),
        confirm: CONFIRM,
      },
      required: ['governanceId', 'signature', 'publicKey', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) =>
      c.governance.submitSignature(s(a, 'governanceId'), {
        signature: s(a, 'signature'),
        publicKey: s(a, 'publicKey'),
      } as never),
  },
  {
    name: 'certen_admin_list_api_keys',
    tier: 'write',
    mutates: false,
    endpoint: 'GET /v1/admin/api-keys',
    description:
      'List the organization API keys. Read-only, but in the write tier because it enumerates '
      + 'credentials and belongs behind the same gate as rotating them.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (c) => c.admin.listApiKeys(),
  },
  {
    name: 'certen_admin_audit_log',
    tier: 'write',
    mutates: false,
    endpoint: 'GET /v1/admin/audit-log',
    description:
      'Organization audit log entries — who did what, and when. Filterable by action and date range.',
    inputSchema: {
      type: 'object',
      properties: {
        action: str('Filter by action'),
        from: str('From date, ISO'),
        to: str('To date, ISO'),
        limit: num('Max results'),
        offset: num('Offset'),
      },
      additionalProperties: false,
    },
    run: (c, a) =>
      c.admin.getAuditLog({
        action: optS(a, 'action'),
        from: optS(a, 'from'),
        to: optS(a, 'to'),
        limit: optN(a, 'limit'),
        offset: optN(a, 'offset'),
      } as never),
  },
  {
    name: 'certen_admin_usage',
    tier: 'write',
    mutates: false,
    endpoint: 'GET /v1/admin/usage',
    description:
      'Organization usage summary over a date range — call volume and quota consumption.',
    inputSchema: {
      type: 'object',
      properties: { from: str('From date, ISO'), to: str('To date, ISO') },
      additionalProperties: false,
    },
    run: (c, a) => c.admin.getUsage({ from: optS(a, 'from'), to: optS(a, 'to') }),
  },
  {
    name: 'certen_admin_rotate_api_key',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: false,
    endpoint: 'POST /v1/admin/api-keys/{id}/rotate',
    description:
      'Rotate an API key: mints a replacement and revokes the old one. Anything still using the old '
      + 'key breaks immediately. The new key is shown once.',
    inputSchema: {
      type: 'object',
      properties: { apiKeyId: str('API key UUID'), confirm: CONFIRM },
      required: ['apiKeyId', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) => c.admin.rotateApiKey(s(a, 'apiKeyId')),
  },
  {
    name: 'certen_admin_revoke_api_key',
    tier: 'write',
    mutates: true,
    destructive: true,
    idempotent: true,
    endpoint: 'DELETE /v1/admin/api-keys/{id}',
    description: 'Revoke an API key. Immediate and not reversible.',
    inputSchema: {
      type: 'object',
      properties: { apiKeyId: str('API key UUID'), confirm: CONFIRM },
      required: ['apiKeyId', 'confirm'],
      additionalProperties: false,
    },
    run: (c, a) => c.admin.revokeApiKey(s(a, 'apiKeyId')),
  },
];

export const ALL_TOOLS: ToolDef[] = [...READ_TOOLS, ...WRITE_TOOLS];

/** Writes are opt-in through the environment, never through a prompt. */
export function writesAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CERTEN_MCP_ALLOW_WRITES === '1';
}

/**
 * The MCP tool annotations for a tool, derived from the metadata the server already enforces with; nothing here is a second opinion.
 *
 *   readOnlyHint     = !mutates                   (the admin read tools sit in the write TIER but change nothing)
 *   destructiveHint  = mutates && destructive     (only meaningful when not read-only)
 *   idempotentHint   = mutates && idempotent      (only meaningful when not read-only)
 *   openWorldHint    = true                       (every tool reaches the CERTEN gateway, an external system)
 *
 * Clients must treat annotations as untrusted hints unless the server is trusted, so they describe behaviour and enforce nothing;
 * the confirm:true gate and the write-tier switch are what enforce it.
 */
export function annotationsFor(tool: ToolDef): { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean } {
  if (!tool.mutates) return { readOnlyHint: true, openWorldHint: true };
  return { readOnlyHint: false, destructiveHint: tool.destructive === true, idempotentHint: tool.idempotent === true, openWorldHint: true };
}

export function activeTools(env: NodeJS.ProcessEnv = process.env): ToolDef[] {
  return writesAllowed(env) ? ALL_TOOLS : READ_TOOLS;
}

export { READ_TOOLS, WRITE_TOOLS };
