import { createHash } from 'node:crypto';
import {
  CertenError, CertenSigningDataError, DEFAULT_ACCUMULATE_RPC, DEFAULT_BASE_URL, buildKernelIntent, chainInfo, describeControlVoids, describeKernelControl, evmAddressProblem, kernelEvmReaderFromRpc, kernelIntentFromJson, kernelIntentToJson, kernelNext, kernelReviewRefuses, kernelSetupSteps, nativeSymbolFor,
  openKernelIntent, readKernelAccountAuthorities, readKernelChangeFacts, reviewKernelIntent, wholeUnitAmountProblem,
} from '@certen.io/sdk';
import type { CertenClient, KernelReleaseList, KernelReviewContext, Readiness, Receipt, ReceiptRequest } from '@certen.io/sdk';
import { ALLOW_ANY_CHAIN_ENV_VAR, assertChainUsable, configuredChains, receiptNodeFor, receiptNodeVar, RPC_URL_ENV_PREFIX } from './chains.js';
import { receiptDestination } from './destination.js';

/**
 * What `certen_readiness` and `certen_receipt` do around the SDK.
 *
 * The judgement is the SDK's: `client.readiness()` and `buildReceipt()` are what `certen status` and `certen receipt` render, and they are tested
 * there. What belongs HERE is this server's own rules, which an SDK user (who may well want a node of their own) does not share:
 *
 *   - **It never calls a node the caller names.** A server an agent drives, handed a URL, is a way to make that server probe the network it sits in. So
 *     neither tool takes an `rpc`. The execution layer is closed with a block header the caller fetched itself; the Accumulate endpoint for the
 *     independent key page read is the SDK's fixed default, the public Kermit node, or the OPERATOR's `CERTEN_ACCUMULATE_RPC` (server configuration, beside
 *     `CERTEN_ENABLED_CHAINS`), never an argument. A parameter this file does not read cannot be used, whatever a caller sends.
 *   - **Everything about the invocation is checked before a request is made**: the identity is a UUID, the chain is one this server enables, the amount
 *     is whole units, the recipient's checksum holds. A mistake is told as a mistake (status 0, nothing sent), not as a gateway answer to nonsense.
 *   - **It writes nothing.** The CLI keeps receipts under `~/.certen`; this server keeps no state, and the result is the record.
 */

type Env = Record<string, string | undefined>;

/** The Accumulate JSON-RPC endpoint for the independent key page read, set by whoever runs the server. Never an argument. */
export const ACCUMULATE_RPC_ENV_VAR = 'CERTEN_ACCUMULATE_RPC';
/** A second node, of somebody else, for what must not rest on one: that an account can never be changed any more. */
export const SECOND_ACCUMULATE_RPC_ENV_VAR = 'CERTEN_ACCUMULATE_RPC_SECOND';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_KEY_HASH = /^(0x)?[0-9a-f]{64}$/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TOPIC = /^0x[0-9a-fA-F]{64}$/;

export const refuse = (message: string, code: string): CertenError => new CertenError(message, 0, code);

/** An argument that would name a node to call, by any of the names an agent reaches for. */
const NODE_ARGUMENT = /^(rpc|rpcUrl|rpc_url|evmRpc|jsonRpc|accumulateRpc|accumulate_rpc|node|nodeUrl|node_url|url|uri|endpoint|host)$/i;

/**
 * Refuse an argument the tool does not have, by name, instead of ignoring it.
 *
 * Ignoring is the dangerous answer here: an agent that passes `rpc` and gets a normal result will believe the node was used, and a receipt whose effect
 * says "no node of yours was given" reads like an invitation to try again. So a name that means "call this node" says why it will not, and what to do
 * instead; any other unknown name lists the ones the tool takes. (The same choice `HEADER_FIELDS_UNSUPPORTED` made for header fields: refused, nothing sent.)
 */
export function onlyKnown(tool: string, where: string, args: Record<string, unknown>, known: readonly string[], instead: string): void {
  for (const key of Object.keys(args)) {
    if (known.includes(key)) continue;
    const place = where === 'arguments' ? 'argument' : `field in ${where}`;
    if (NODE_ARGUMENT.test(key)) {
      throw refuse(`${tool} never calls a node you name, so it has no "${key}" ${place}. ${instead}`, 'NODE_ARGUMENT_REFUSED');
    }
    throw refuse(`${tool} has no "${key}" ${place}. ${where === 'arguments' ? 'It takes' : 'That object takes'}: ${known.join(', ')}.`, 'UNKNOWN_ARGUMENT');
  }
}

/** What this server calls the types of JSON. */
const isOf = (type: unknown, v: unknown): boolean => (type === 'array' ? Array.isArray(v) : type === 'object' ? typeof v === 'object' && !Array.isArray(v) : type === 'integer' ? Number.isInteger(v)
  : type === 'string' || type === 'number' || type === 'boolean' ? typeof v === type : true);

/**
 * For every tool: an argument that its schema does not have is refused by name, and one of another type too (a deadline given as a number would be dropped, and the
 * payment opened without it). A client may check the schema, and need not. The tools that name what to do instead have checks of their own.
 */
export function checkArguments(tool: { name: string; inputSchema: Record<string, unknown> }, args: Record<string, unknown>): void {
  if (OWN_CHECKS.has(tool.name)) return;
  const properties = (tool.inputSchema.properties ?? {}) as Record<string, { type?: unknown }>;
  onlyKnown(tool.name, 'arguments', args, Object.keys(properties), 'It asks the CERTEN gateway.');
  for (const [key, v] of Object.entries(args)) {
    const type = properties[key]!.type;
    if (given(v) && type !== undefined && ![type].flat().some((t) => isOf(t, v))) {
      throw refuse(`${tool.name}: "${key}" must be ${[type].flat().join(' or ')}, and not ${Array.isArray(v) ? 'array' : typeof v}. Nothing was sent.`, 'INVALID_ARGUMENT');
    }
  }
}

/** What a payment may be given, and need not: beside the intent, and in it, its legs and their calls. */
const MAY_BE_NULL = ['subject', 'additionalAuthorities', 'expiresAt', 'idempotencyKey'];
const LIMITS_IN_INTENT = ['executionMode', 'rollbackPolicy', 'rollback_policy', 'additionalAuthorities', 'expiresAt', 'grantRef', 'mandateRef', 'policyHash', 'exceptionRequested',
  'dependsOnLegs', 'depends_on_legs', 'afterTx', 'expectedEvents', 'expectedState'];
/**
 * A model whose client asks for every field sends `null` for what it does not mean. That is taken out here, at the door and for a payment only: the SDK refuses a
 * limit without a value, because in code it is one that got lost. Any other name keeps its null, and is refused as before where it is nearly one of these.
 */
export function leaveOutNull(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool !== 'certen_transaction_open') return args;
  const out = without(args, MAY_BE_NULL);
  if (plain(out.subject)) out.subject = without(plain(out.subject)!, ['grantor', 'key_book', 'id']);
  if (plain(out.intent)) {
    const intent = without(plain(out.intent)!, LIMITS_IN_INTENT);
    if (Array.isArray(intent.legs)) {
      intent.legs = intent.legs.map((l: unknown) => {
        if (!plain(l)) return l;
        const leg = without(plain(l)!, LIMITS_IN_INTENT);
        for (const k of ['contractCall', 'contract_call']) if (plain(leg[k])) leg[k] = without(plain(leg[k])!, LIMITS_IN_INTENT);
        return leg;
      });
    }
    out.intent = intent;
  }
  return out;
}
const without = (o: Record<string, unknown>, names: readonly string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== null || !names.includes(k)));

const OWN_CHECKS = new Set(['certen_kernel_next', 'certen_kernel_control_open', 'certen_readiness', 'certen_receipt', 'certen_chain_balance', 'certen_identity_readiness', 'certen_intent_quote', 'certen_credits_topup', 'certen_gas_drip']);

/** An optional argument that was given. A model that sends `null` for "not provided" has not provided it; it is not a malformed value. */
export const given = (value: unknown): boolean => value !== undefined && value !== null;

function plain(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function uuid(args: Record<string, unknown>, key: string, code: string, what: string): string {
  const v = args[key];
  if (typeof v !== 'string' || !UUID.test(v)) {
    throw refuse(`${key} must be ${what} as a UUID (it looks like 396f863c-879c-4046-8591-3f0405c5f6bd), got ${JSON.stringify(v)}.`, code);
  }
  return v;
}

export function chainName(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw refuse(`${where} needs a chain, e.g. "base-sepolia".`, 'MISSING_CHAIN');
  return value;
}

/** A whole-unit amount, as a string: the same rule `certen send` and `certen status --amount` apply, including the refusal of wei. */
function amountOf(value: unknown, where: string): string {
  if (typeof value !== 'string') throw refuse(`${where} must be a decimal STRING in whole units, e.g. "0.001" (a JSON number loses precision), got ${JSON.stringify(value)}.`, 'INVALID_AMOUNT');
  const problem = wholeUnitAmountProblem(value);
  if (problem) throw refuse(problem, 'INVALID_AMOUNT');
  return value;
}

// ── the set-up of a kernel account ─────────────────────────────────────────────────────────────────────

const PRIVATE_LOOKING = /^(0x)?[0-9a-f]{128}$/i;

/**
 * What the set-up of a kernel account will have signed, judged by the SDK's rules (kernelSetupSteps). It takes public keys only and signs nothing: which
 * keys can change the account, and where they are kept, is the person's to decide, so without them the SDK's own refusal says why and how to make them.
 */
export async function runKernelSetupPlan(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<Record<string, unknown>> {
  const tool = 'certen_kernel_setup_plan';
  onlyKnown(tool, 'arguments', args, ['identity', 'keyPage', 'controlKeys', 'controlThreshold', 'controlBook', 'account', 'control'], 'It reads the public Accumulate node, or the one that the operator names.');
  const text = (key: string): string | undefined => {
    const v = args[key];
    if (!given(v)) return undefined;
    if (typeof v !== 'string') throw refuse(`${key} must be a string`, 'INVALID_ARGUMENT');
    return v;
  };
  const keys = given(args.controlKeys) ? args.controlKeys : undefined;
  if (keys !== undefined && !(Array.isArray(keys) && keys.every((k) => typeof k === 'string'))) throw refuse('controlKeys must be a list of public keys (64 hex digits each)', 'INVALID_ARGUMENT');
  if ((keys as string[] | undefined)?.some((k) => PRIVATE_LOOKING.test(k))) throw refuse('A control key has 128 hex digits, as a private key with its public half has. Send public keys only (64 hex digits), and treat that key as exposed.', 'PRIVATE_KEY_REFUSED');
  const threshold = args.controlThreshold;
  if (given(threshold) && !Number.isSafeInteger(threshold)) throw refuse('controlThreshold must be a whole number', 'INVALID_ARGUMENT');
  const rpc = env[ACCUMULATE_RPC_ENV_VAR]?.trim();
  const [account, control, book] = [text('account'), text('control'), text('controlBook')];
  const plan = await kernelSetupSteps(client, {
    identity: (text('identity') ?? '').toLowerCase(), page: (text('keyPage') ?? '').toLowerCase(), control: control ?? 'control',
    ...(account !== undefined ? { principal: account } : {}), ...(keys ? { controlKeys: keys as string[] } : {}), ...(given(threshold) ? { controlThreshold: threshold as number } : {}),
    ...(book !== undefined ? { controlBook: book } : {}), ...(rpc ? { accumulateRpc: rpc } : {}),
  });
  return {
    identity: plan.identity, account: plan.account, control: plan.control, state: plan.steps.length === 0 ? 'done' : 'to_do',
    steps: plan.steps.map((s) => ({ operations: s.operations, signed_by: s.signedBy, ...(s.pending ? { pending: s.pending } : {}), ...(s.waitsFor ? { waits_for: s.waitsFor } : {}) })),
    sponsor_keys_from: plan.sponsorKeysFrom,
    node: plan.node,
    accounts: plan.accounts.map((a) => ({ url: a.url, holders: a.holders.map((h) => ({ book: h.book, direct: h.direct, pages: h.pages.map((p) => ({ url: p.url, need: p.need, key_hashes: p.keyHashes, delegates: p.delegates })) })) })),
    how: plan.steps.length === 0
      ? 'Both data accounts are there, each under its own key book, with their first entries. `certen kernel create` orders the contract; no control key is needed.'
      : 'The holder of the keys runs `certen kernel create <identity id> --chain <chain> --sign-with <key> --control-sign-with <key> --control-key <key>`, or openKernelAccounts() in the SDK. Both show what they will sign, ask, and check every transaction before they sign it.',
  };
}

/**
 * Open a change of who controls a kernel account, in two calls. The first sends nothing: it answers with the changes in plain words, for a person to say yes to.
 * The second needs the hash of exactly that text. It is asked for before the gateway hears of the change, because a gateway that holds the key signs at once.
 */
/** `controlVoidsSeen`: the payments that the person was shown, held to its form. */
export function voidsSeenOf(args: Record<string, unknown>): string[] | undefined {
  if (!given(args.controlVoidsSeen)) return undefined;
  const list = Array.isArray(args.controlVoidsSeen) ? args.controlVoidsSeen.map((h) => String(h).toLowerCase().replace(/^0x/, '')) : [''];
  if (!list.every((h) => /^[0-9a-f]{64}$/.test(h))) throw refuse('controlVoidsSeen must be the list of transaction hashes (64 hex digits each) that the person was shown as void, [] when none was listed.', 'INVALID_ARGUMENT');
  return list;
}

/**
 * Which of the two changes to the next pair of adapters comes now, or what has to end first (the SDK's kernelNext). The chain is read from the operator's node
 * and never from one that the caller names; the change is built here, so that certen_kernel_control_open can take it as it is.
 */
export async function runKernelNext(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<Record<string, unknown>> {
  onlyKnown('certen_kernel_next', 'arguments', args, ['chain', 'kernel', 'control', 'account', 'release', 'anchor', 'paymentsAdapter', 'controlAdapter', 'voidPayments', 'acceptUnseen'],
    `It reads the nodes of the operator: ${RPC_URL_ENV_PREFIX}<CHAIN> and ${ACCUMULATE_RPC_ENV_VAR}.`);
  const text = (key: string): string | undefined => {
    const v = args[key];
    if (!given(v)) return undefined;
    if (typeof v !== 'string') throw refuse(`${key} must be a string`, 'INVALID_ARGUMENT');
    return v;
  };
  for (const key of ['voidPayments', 'acceptUnseen']) if (given(args[key]) && typeof args[key] !== 'boolean') throw refuse(`${key} must be true or false`, 'INVALID_ARGUMENT');
  const release = plain(args.release);
  if (!release || !plain(release.chains)) throw refuse('release must be the release list, as the person trusts it. There is no default: ask for it.', 'KERNEL_RELEASE_LIST_MISSING');
  const chain = await assertChainUsable(client, text('chain') ?? '', env);
  const info = chainInfo(chain);
  if (!info?.chainId || info.family !== 'evm') throw refuse(`${chain} is not an EVM chain: pairs of adapters are only there.`, 'INVALID_ARGUMENT');
  const url = receiptNodeFor(chain, env);
  if (!url) throw refuse(`The operator of this server set no node for ${chain} (${receiptNodeVar(chain)}), so the verifiers of the account cannot be read. The person can run \`certen kernel next\` with a node of their own.`, 'KERNEL_NODE_NOT_CONFIGURED');
  const evm = kernelEvmReaderFromRpc({ [String(info.chainId)]: url });
  const [account, anchor, paymentsAdapter, controlAdapter] = [text('account'), text('anchor'), text('paymentsAdapter'), text('controlAdapter')];
  const second = env[SECOND_ACCUMULATE_RPC_ENV_VAR]?.trim();
  const next = await kernelNext({
    ...(second ? { secondAccumulateRpc: second } : {}),
    chainId: info.chainId, kernel: text('kernel') ?? '', control: text('control') ?? '', evm, release: release as unknown as KernelReleaseList, accumulateRpc: env[ACCUMULATE_RPC_ENV_VAR]?.trim() || DEFAULT_ACCUMULATE_RPC,
    ...(account ? { account } : {}), ...(anchor ? { anchor } : {}), ...(paymentsAdapter ? { paymentsAdapter } : {}), ...(controlAdapter ? { controlAdapter } : {}), voidPayments: args.voidPayments === true, acceptUnseen: args.acceptUnseen === true,
  });
  // A change that gets the account ready for a move is not one to turn down, and that a move is coming is the person's to say.
  const early = next.differing.find((d) => d.forPartition !== undefined)?.forPartition;
  const ready = `A change in \`differing\` adds verifiers for partition ${early}: so an account is got ready before Accumulate moves it there. Say that to the person, and keep nobody from signing it: whether the move is coming is theirs to know, and \`certen kernel next --moving-to\` takes it.`;
  const intent = next.spec ? kernelIntentToJson(await buildKernelIntent({ ...next.spec, evm })) : null;
  return {
    state: next.waits.length ? 'not_yet' : next.state === 'done' ? 'done' : next.ready ? next.state : 'not_yet', change: next.state, say: next.say,
    waits: next.waits.map((w) => ({ why: w.why, account: w.account, ...(w.txHash === undefined ? {} : { tx_hash: w.txHash }), ...(w.until === undefined ? {} : { until: w.until }), ...(w.block === undefined ? {} : { block: w.block }), ...(w.rulesFrom === undefined ? {} : { rules_from: w.rulesFrom }), ...(w.provable === undefined ? {} : { provable: w.provable }), ...(w.short ? { short: true } : {}) })),
    not_yours: next.notYours.slice(0, 20).map((x) => ({ tx_hash: x.txHash, account: x.account })), not_yours_count: next.notYours.length, update_level: next.updateLevel, others: next.others, unsigned: next.unsigned,
    differing: next.differing.map((d) => ({ tx_hash: d.txHash, account: d.account, signed: d.signed, until: d.until, differs: d.differs, ...(d.forPartition === undefined ? {} : { for_partition: d.forPartition }) })),
    new_pair: next.newPair, rivals: next.rivals.map((r) => ({ tx_hash: r.txHash, signed: r.signed, ...(r.until === undefined ? {} : { until: r.until }), leaves: r.leaves })),
    pair: next.pair, context: next.context, intent,
    how: next.state === 'done' && !next.waits.length ? early !== undefined ? ready : `Nothing is left to do. Say to the person that the account has moved on and the old pair is gone${next.unsigned.length ? `, that it still has ${next.unsigned.join(' and ')}, for which nobody signs any more` : ''}${next.others.length > next.unsigned.length ? `, and that it still trusts ${next.others.filter((x) => !next.unsigned.includes(x)).join(' and ')}` : ''}.`
      : next.ready ? 'Nothing was sent or signed. Give `intent`, `context` and the same release to certen_kernel_control_open, which shows the change in words for the person to say yes to. Say all of `say` too: it has the deadline, when there is one. After it has run, call this again.'
        : 'Nothing to sign now. Tell the person what it waits for (`waits`), and call this again later. Make no second change meanwhile. Entries in `not_yours` are not part of this: nobody has to sign them, also when one looks like this change. For one in `differing` say what differs' + (early === undefined ? ', and ask nobody to sign it. ' : `. ${ready} `) + 'voidPayments: true only when the PERSON says that the payments named may be lost; acceptUnseen: true only when the PERSON says that the signers have signed nothing else.',
  };
}

export async function runKernelControlOpen(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<Record<string, unknown>> {
  onlyKnown('certen_kernel_control_open', 'arguments', args, ['intent', 'release', 'keyPage', 'signerPublicKey', 'context', 'acceptedText', 'controlVoidsSeen', 'confirm'],
    `The Accumulate node that is read is the public one, or the operator's ${ACCUMULATE_RPC_ENV_VAR}.`);
  const release = plain(args.release);
  if (!release || !plain(release.chains)) throw refuse('release must be the release list, { kernelCreationHash, chains: { <chain id>: { verifiers: [{ address, codeHash, name }] } } }, as the person trusts it. There is no default: ask for it.', 'KERNEL_RELEASE_LIST_MISSING');
  const keyPage = typeof args.keyPage === 'string' ? args.keyPage.toLowerCase() : '';
  if (!/^acc:\/\/[^/]+\/.+\/\d+$/.test(keyPage)) throw refuse('keyPage must be the key page that signs, of a key book that holds the control account, e.g. acc://harbor.acme/control-book/1.', 'INVALID_ARGUMENT');
  const key = typeof args.signerPublicKey === 'string' ? args.signerPublicKey.toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(key)) throw refuse('signerPublicKey must be the PUBLIC key that will sign: 64 hex digits.', 'INVALID_ARGUMENT');
  if (given(args.context) && !plain(args.context)) throw refuse('context must be an object.', 'INVALID_ARGUMENT');
  const voidsSeen = voidsSeenOf(args);
  const whole = plain(args.intent);
  const intent = kernelIntentFromJson(plain(whole?.intent) ?? whole);
  if (intent.kind !== 'control') throw refuse('This intent is a payment. certen_transaction_open with execution "kernel" opens those.', 'INVALID_ARGUMENT');

  const rpc = env[ACCUMULATE_RPC_ENV_VAR]?.trim() || DEFAULT_ACCUMULATE_RPC;
  const { authorities } = await readKernelAccountAuthorities(intent.account, { rpc });
  // Read here, whatever the context says: an added verifier must read the partition that the account is on, and so must what stays after a removal.
  const changesVerifiers = intent.legs.some((l) => l.ops?.some((o) => o.kind === 1 || o.kind === 2));
  // The clock is this server's: a window that is over stays over, whatever the context says.
  // And that Accumulate is about to move the account is a person's word. It would let the pair of another partition pass, and the text that the person says yes to does not have it.
  const { now: _now, movingTo: _word, ...context } = (plain(args.context) ?? {}) as KernelReviewContext;
  // Where the operator has a node of the chain, the kernel itself says which accounts it obeys, which verifiers it has and whether the change can still run.
  const nodes = Object.fromEntries(intent.legs.flatMap((l) => { const url = receiptNodeFor(chainInfo(Number(l.chainId))?.slug, env); return url ? [[l.chainId.toString(), url]] : []; }));
  if (changesVerifiers) {
    delete context.paymentPartition;
    Object.assign(context, await readKernelChangeFacts({
      intent, paymentAccount: typeof context.paymentAccount === 'string' ? context.paymentAccount : undefined, accumulateRpc: rpc, evm: kernelEvmReaderFromRpc(nodes), hasNode: (id) => nodes[id.toString()] !== undefined,
    }));
  }
  const review: KernelReviewContext = { ...context, release: release as unknown as KernelReleaseList, accountAuthorities: authorities };
  const findings = reviewKernelIntent(intent, review);
  if (kernelReviewRefuses(findings)) {
    throw new CertenError(`the review refuses this change, and nothing was sent: ${findings.filter((f) => f.level === 'refuse').map((f) => `${f.rule}: ${f.message}`).join(' | ')}`, 0, 'KERNEL_REVIEW_REFUSED', { details: { findings } });
  }

  const changes = describeKernelControl(intent, review.release);
  const text = [
    `You are asked to change who controls a kernel account, by an entry on ${intent.account}`, ...changes.map((l) => `  ${l}`),
    // Said by the review and not by the agent: a removal that may take away what the account was got ready for a move with, or one of which nobody knows what it is, and an account that has no pair for the next rules.
    ...findings.filter((f) => ['verifier_partition', 'verifiers_unknown', 'update_coming'].includes(f.rule)).map((f) => `  Mind: ${f.message}`),
    `The account is held by ${authorities.filter((x) => !x.disabled).map((x) => x.url).join(', ')}, and the change runs only when each has signed.`,
    `Signed with the key ${key} on ${keyPage}`, `Entry ${intent.entryHash}`,
  ];
  const text_hash = createHash('sha256').update(text.join('\n')).digest('hex');
  const seen = { account: intent.account, text, text_hash, changes, findings };
  if (!given(args.acceptedText)) {
    return { state: 'to_confirm', ...seen, how: 'Nothing was sent or signed. Show `text` to the person, word for word. Only after THEIR yes, call again with acceptedText: text_hash. Do not answer for them.' };
  }
  if (args.acceptedText !== text_hash) throw refuse('acceptedText is not the hash of the text for this change: what the person said yes to is something else. Nothing was sent. Call without it, and show the text again.', 'KERNEL_TEXT_NOT_ACCEPTED');

  // Never filled in here: a list that the caller has not sent goes back to be shown.
  let opening: Awaited<ReturnType<typeof openKernelIntent>>;
  try {
    opening = await openKernelIntent(client, { intent, identity: /^acc:\/\/[^/]+/i.exec(intent.account)![0], page: keyPage, signerPublicKey: key, ...(voidsSeen ? { controlVoidsSeen: voidsSeen } : {}) });
  } catch (err) {
    if (!(err instanceof CertenError) || err.code !== 'CONTROL_VOIDS_UNSEEN') throw err;
    const { lines, payments } = describeControlVoids(intent, (err.body as { control_voids?: unknown } | null)?.control_voids);
    if (voidsSeen && (payments ?? []).every((h) => voidsSeen.includes(h))) throw err;
    return {
      state: 'voids_to_confirm', ...seen, voids: lines, voided_payments: payments,
      how: `CERTEN holds the key and signs in one call, so NOTHING is signed yet. Show \`voids\` to the person, word for word${payments === null ? ': which payments are lost is NOT known' : ''}. Only after THEIR yes, call again with the same arguments and `
        + `controlVoidsSeen: ${payments === null ? '[]' : 'exactly `voided_payments`'}. If one more payment came in between, the new list comes back.`,
    };
  }
  const { created, check } = opening;
  const opened = {
    state: 'opened', ...seen, governance_op_id: created.governance_op_id, ...(created.status ? { status: created.status } : {}), ...(created.tx_hash ? { tx_hash: created.tx_hash } : {}),
    ...(created.signing_data ? { signing_data: created.signing_data } : {}),
  };
  if (!created.signing_data) {
    const voids = created.control_voids === undefined && voidsSeen
      ? voidsSeen.length > 0 ? ['It voids the payments that were shown before:', ...voidsSeen.map((h) => `  ${h}`)] : ['No payment was named as void before it was signed.']
      : describeControlVoids(intent, created.control_voids).lines;
    return { ...opened, voids, how: 'The gateway holds the key and has signed it. Show `voids` to the person: what the change takes away. If the account needs more signatures, they are given with certen_sign_create.' };
  }
  try {
    const { summary } = await check();
    const voids = describeControlVoids(intent, created.signing_data.control_voids);
    return {
      ...opened, voids: voids.lines, signing: { ...summary, kind: 'kernel control change', text: [...text, ...voids.lines, `signing hash ${summary.hashes.toSign}`] },
      how: 'Show `voids` to the person before the signature: what this change takes away. THIS SERVER DOES NOT SIGN. Sign the raw bytes of signing.hashes.toSign where the key lives, then certen_governance_submit_signature.',
    };
  } catch (e) {
    // It is open at the gateway now, so both are said: that it is, and that its hash must not be signed.
    if (!(e instanceof CertenSigningDataError || e instanceof CertenError)) throw e;
    return { ...opened, signing_check: { ok: false, code: e.code, message: e.message }, how: 'DO NOT SIGN: what the gateway returned is not this change, or could not be checked.' };
  }
}

// ── share links ───────────────────────────────────────────────────────────────────────────────────────

/** Other deployments whose proof share links this server may open, set by whoever runs it (comma-separated origins). Never an argument. */
export const SHARE_ORIGINS_ENV_VAR = 'CERTEN_SHARE_ORIGINS';

const originOf = (value: string): string | undefined => {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The origins the operator listed. A setting that does not parse is refused by name, never skipped: a typo that quietly narrowed the list would look like a
 * counterparty's link being broken, and one that quietly widened it would be worse. (The same rule `CERTEN_ENABLED_CHAINS` follows.)
 */
function listedShareOrigins(env: Env): string[] {
  const out: string[] = [];
  for (const entry of (env[SHARE_ORIGINS_ENV_VAR] ?? '').split(',').map((e) => e.trim()).filter(Boolean)) {
    const origin = originOf(entry);
    if (!origin) {
      throw refuse(`${SHARE_ORIGINS_ENV_VAR} names "${entry}", which is not an http(s) origin (e.g. https://gateway.example). Fix the setting; no share link is opened until it parses.`, 'SHARE_ORIGINS_INVALID');
    }
    out.push(origin);
  }
  return out;
}

/**
 * Where a proof SHARE link may be fetched from, or a refusal before any request.
 *
 * The SDK's `fetchSharedProof` takes a link's own origin, so the host fetched from was whichever one a caller wrote into the link, and a bare `cps_` token
 * went to the DEFAULT gateway rather than the one this server is configured for. A server that connects wherever a prompt says is a way to make it probe the
 * network it sits in. So: the gateway this server is configured for, or an origin its operator listed, and nothing else. A bare token is this gateway's.
 */
export function shareSource(target: string, env: Env): { baseUrl: string } {
  const configured = env.CERTEN_API_URL || DEFAULT_BASE_URL;
  const listed = listedShareOrigins(env);
  const text = target.trim();
  if (!/^https?:\/\//i.test(text)) return { baseUrl: configured.replace(/\/+$/, '') };
  let origin: string;
  try { origin = new URL(text).origin; } catch { throw refuse(`"${target}" is not a share link (expected https://<gateway>/v1/proof/shared/<token>).`, 'INVALID_SHARE_LINK'); }
  const own = originOf(configured);
  if (origin === own || listed.includes(origin)) return { baseUrl: origin };
  throw refuse(
    `The share link is on ${origin}, which this server does not open links from. It opens links on its own gateway${own ? ` (${own})` : ''} and on origins its operator lists in `
    + `${SHARE_ORIGINS_ENV_VAR} (comma-separated, e.g. ${SHARE_ORIGINS_ENV_VAR}=${origin}). Nothing was requested.`,
    'SHARE_ORIGIN_NOT_ALLOWED',
  );
}

// ── certen_readiness ──────────────────────────────────────────────────────────────────────────────────

/** Is this identity, on this chain, able to act right now? One call, ordered checks, never ready over an unknown. */
export async function runReadinessTool(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<Readiness> {
  // Every check on the arguments comes before the first request.
  onlyKnown('certen_readiness', 'arguments', args, ['identityId', 'chain', 'keyHash', 'amount', 'tokenSymbol', 'execution'],
    `The Accumulate node for the key page read is the public Kermit node, never one the gateway names, or the operator's ${ACCUMULATE_RPC_ENV_VAR}.`);
  const identityId = uuid(args, 'identityId', 'INVALID_IDENTITY_ID', 'the identity\'s id (an acc:// URL is not accepted: certen_portfolio_get lists the ids)');
  const rawChain = chainName(args.chain, 'certen_readiness');
  let keyHash: string | undefined;
  if (given(args.keyHash)) {
    if (typeof args.keyHash !== 'string' || !HEX_KEY_HASH.test(args.keyHash)) {
      throw refuse('keyHash must be the SHA-256 of the signing key\'s PUBLIC key: 64 hex characters.', 'INVALID_KEY_HASH');
    }
    keyHash = args.keyHash.replace(/^0x/i, '').toLowerCase();
  }
  const amount = given(args.amount) ? amountOf(args.amount, 'amount') : undefined;
  const tokenSymbol = typeof args.tokenSymbol === 'string' && args.tokenSymbol !== '' ? args.tokenSymbol : undefined;
  if (given(args.tokenSymbol) && tokenSymbol === undefined) throw refuse('tokenSymbol must be a token symbol such as "USDC".', 'INVALID_TOKEN');

  if (given(args.execution) && args.execution !== 'kernel') throw refuse('execution takes "kernel", or is left out.', 'INVALID_ARGUMENT');

  const chain = await assertChainUsable(client, rawChain, env);
  return client.readiness({
    execution: args.execution === 'kernel' ? 'kernel' : 'auto',
    identityId,
    chain,
    keyHash,
    amount,
    tokenSymbol,
    // The operator's endpoint, or (when unset) the one the gateway's registry advertises. Never from `args`.
    accumulateRpc: env[ACCUMULATE_RPC_ENV_VAR] || undefined,
    // The set this server accepts anywhere else, so a chain it would refuse in another tool cannot read as fine here. The deliberate escape
    // (a chain the gateway serves that the catalogue does not list) judges by the gateway's registry alone, as the other tools do.
    configuredChains: env[ALLOW_ANY_CHAIN_ENV_VAR] === '1' ? undefined : configuredChains(env),
  });
}

// ── certen_receipt ────────────────────────────────────────────────────────────────────────────────────

/** What the caller says the intent was, so the receipt can say what of it is established. Neither is needed to read a receipt. */
interface Described {
  request: ((identityId: string) => ReceiptRequest) | null;
  expect: { address: string; topic0: string; topic1?: string } | undefined;
}

const FETCH_THE_HEADER = 'To close the proof\'s execution layer, fetch the block header from your own node and pass it as header: { receiptsRoot, hash, number }.';

async function describeIntent(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<Described> {
  const transfer = given(args.transfer) ? plain(args.transfer) : undefined;
  const call = given(args.call) ? plain(args.call) : undefined;
  if (given(args.transfer) && !transfer) throw refuse('transfer must be an object { chain, to, amount, from? }.', 'INVALID_TRANSFER');
  if (given(args.call) && !call) throw refuse('call must be an object { chain, expect? }.', 'INVALID_CALL');
  if (transfer) onlyKnown('certen_receipt', 'transfer', transfer, ['chain', 'to', 'amount', 'from'], FETCH_THE_HEADER);
  if (call) {
    onlyKnown('certen_receipt', 'call', call, ['chain', 'expect'], FETCH_THE_HEADER);
    const expectObject = plain(call.expect);
    if (expectObject) onlyKnown('certen_receipt', 'call.expect', expectObject, ['address', 'topic0', 'topic1'], FETCH_THE_HEADER);
  }
  if (transfer && call) throw refuse('Give transfer or call, not both: an intent is one or the other.', 'CONFLICTING_OPTIONS');
  if (!transfer && !call) return { request: null, expect: undefined };

  if (transfer) {
    // Everything checked before the chain is (which can ask the gateway about an opt-in chain), so a bad invocation sends nothing.
    if (typeof transfer.to !== 'string' || transfer.amount === undefined) {
      throw refuse('transfer needs { chain, to, amount }: the chain, the recipient address and the amount in whole units.', 'INVALID_TRANSFER');
    }
    const problem = evmAddressProblem(transfer.to);
    if (problem) throw refuse(problem, 'INVALID_ADDRESS');
    const payer = given(transfer.from) ? evmAddressProblem(transfer.from as string) : undefined;
    if (payer) throw refuse(`transfer.from: ${payer}`, 'INVALID_ADDRESS');
    const amount = amountOf(transfer.amount, 'transfer.amount');
    if (!/[1-9]/.test(amount)) throw refuse('transfer.amount must be greater than zero.', 'INVALID_AMOUNT');
    const raw = chainName(transfer.chain, 'transfer');
    const chain = await assertChainUsable(client, raw, env);
    const to = transfer.to;
    const from = given(transfer.from) ? String(transfer.from) : null;
    return {
      expect: undefined,
      request: (identityId) => ({
        kind: 'transfer', chain, chain_id: chainInfo(chain)?.chainId ?? null, identity_id: identityId, adi_url: null,
        from, to, amount, asset: nativeSymbolFor(chain) ?? null, contract_call: null,
      }),
    };
  }

  const c = call!;
  let expect: Described['expect'];
  if (given(c.expect)) {
    const e = plain(c.expect);
    const topic1 = e?.topic1;
    if (!e || typeof e.address !== 'string' || !ADDRESS.test(e.address) || typeof e.topic0 !== 'string' || !TOPIC.test(e.topic0)
      || (given(topic1) && (typeof topic1 !== 'string' || !TOPIC.test(topic1)))) {
      throw refuse('call.expect must be { address, topic0, topic1? }: the emitting contract (0x + 40 hex) and the event\'s topic (0x + 64 hex).', 'INVALID_EXPECTATION');
    }
    expect = { address: e.address, topic0: e.topic0, ...(typeof topic1 === 'string' ? { topic1 } : {}) };
  }
  const chain = await assertChainUsable(client, chainName(c.chain, 'call'), env);
  return {
    expect,
    request: (identityId) => ({
      kind: 'contract_call', chain, chain_id: chainInfo(chain)?.chainId ?? null, identity_id: identityId, adi_url: null,
      from: null, to: null, amount: null, asset: null, contract_call: null,
    }),
  };
}

/** The receipt, plus what the gateway recorded as the intent's destination transaction. See `destination.ts`. */
export type ReceiptResult = Receipt & ReturnType<typeof receiptDestination>;

/**
 * Everything known about one intent: what happened, the ids to keep, whether the proof holds, and what of the effect is established.
 * The document is the CLI's (`certen receipt`, docs/CLI-CONTRACT.md section 10), with one addition that only this server makes: the gateway's own record of the
 * destination transaction (`destination`, null when it has none) and, with one, the note that it is the validators' word and not verified. The receipt's
 * `ids.destination_tx_source` already says where ITS hash came from; `destination` also carries what the validators say became of the transaction (`settlement`).
 */
export async function runReceiptTool(client: CertenClient, args: Record<string, unknown>, env: Env): Promise<ReceiptResult> {
  onlyKnown('certen_receipt', 'arguments', args, ['intentId', 'transactionHash', 'header', 'transfer', 'call'], FETCH_THE_HEADER);
  const intentId = uuid(args, 'intentId', 'INVALID_INTENT_ID', 'the intent\'s id');
  // The verifier is loaded on first use: it brings the Accumulate encoder, which the other tools never need.
  const { buildReceipt, assertComparableHeader, transactionHashOf } = await import('@certen.io/sdk/verify');
  // Checked first, before anything is read, so a header that compares nothing is refused and not turned into a verdict.
  const header = given(args.header) ? assertComparableHeader(args.header) : undefined;
  const signedTransaction = given(args.transactionHash) ? transactionHashOf(String(args.transactionHash)) : undefined;
  if (signedTransaction === null) throw refuse('transactionHash must be the hash of the Accumulate transaction that was signed: 64 hex digits.', 'INVALID_ARGUMENT');
  const described = await describeIntent(client, args, env);

  const transaction = await client.transaction.get(intentId);
  const request = described.request ? described.request(transaction.identity_id) : null;

  // The operator's node for the chain, if there is one. The chain is what the caller described, else the one the validators say the intent ran on; with neither,
  // no node is used (which one would be a guess).
  const chain = request?.chain ?? chainInfo(transaction.validator?.members?.[0]?.chain_id)?.slug;
  const node = receiptNodeFor(chain, env);
  // A caller's block header decides the proof layer when it gives one (and the node then reads only the recipient); without one the node does both jobs.
  const nodes = node === undefined ? {} : header ? { effectRpc: node } : { rpc: node };

  // A payment from a kernel account may have a leg on each of several chains: the operator's node of each.
  const more = transaction.execution_mode !== 'kernel' ? []
    : (transaction.legs ?? []).map((l) => receiptNodeFor(chainInfo(l.chain_id as number)?.slug, env)).filter((n): n is string => n !== undefined);

  const receipt = await buildReceipt(client, intentId, {
    transaction,
    header,
    ...(signedTransaction ? { signedTransaction } : {}),
    expect: described.expect,
    request,
    gateway: env.CERTEN_API_URL || DEFAULT_BASE_URL,
    ...nodes,
    ...(more.length > 0 ? { evidence: { rpc: [...new Set(more)] } } : {}),
  });
  return { ...receipt, ...receiptDestination(transaction) };
}
