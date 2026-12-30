import { SEAT_RECORD_STATEMENT } from '@certen.io/sdk';
import { GENERATED_OUTPUT_SCHEMAS } from './output-schemas.generated.js';

/**
 * `outputSchema` for every tool.
 *
 * Most schemas are GENERATED (output-schemas.generated.ts, by `npm run agentgen`) from the gateway's own response schemas, because most
 * tools return the gateway's body unchanged. The tools below build their own result, so their schemas are written here, next to nothing
 * else: `packages/mcp/test/structured-output.test.ts` runs every one of these tools and validates what it really returns against its
 * schema, and a generator check (`tools/agentgen/emit/mcp-output-schemas.mjs` CUSTOM_TOOLS) fails if this list and that one disagree.
 *
 * A server that declares an `outputSchema` MUST return structured results that conform to it (MCP 2026-07-28, Tools).
 */

type Schema = Record<string, unknown>;

const str: Schema = { type: 'string' };
const bool: Schema = { type: 'boolean' };
const strOrNull: Schema = { type: ['string', 'null'] };

/** A page that decided, as part of an answer on who approved. A delegate's own page is one level down, and may go on. */
const page = (more: Schema, required: string[], signer: Schema): Schema => ({
  type: 'object',
  properties: { ...more, page: str, version: { type: 'integer' }, threshold: { type: 'integer' }, signers: { type: 'array', items: signer } },
  required: [...required, 'page', 'version', 'threshold', 'signers'],
  additionalProperties: false,
});
const keySigner: Schema = { type: 'object', properties: { key: str, type: str }, required: ['key', 'type'], additionalProperties: false };
const approvingPage = (more: Schema, required: string[]): Schema =>
  page(more, required, { anyOf: [keySigner, page({ delegate: str }, ['delegate'], { type: 'object' })] });
/** An outcome as the results account says it (StandingOutcome in packages/verify/src/entries.ts). */
const standingOutcome: Schema = {
  type: ['object', 'null'],
  properties: {
    status: { type: 'string', enum: ['executed', 'not_executed'] }, reason: strOrNull, transaction: strOrNull,
    block: { type: 'object', properties: { number: str, hash: str }, required: ['number', 'hash'], additionalProperties: false }, evidence_sha256: str, entry_tx: str,
  },
  required: ['status', 'reason', 'transaction', 'block', 'evidence_sha256', 'entry_tx'],
  additionalProperties: false,
};

/** An outcome as the gateway says it (StatedOutcome in packages/sdk/src/payment-evidence.ts). */
const statedOutcome: Schema = {
  type: 'object',
  properties: { outcome: strOrNull, reason: strOrNull, execute_tx: strOrNull, block_number: { type: ['integer', 'null'] }, block_hash: strOrNull },
  required: ['outcome', 'reason', 'execute_tx', 'block_number', 'block_hash'],
  additionalProperties: false,
};

const checkSchema: Schema = {
  type: 'object',
  properties: {
    name: str,
    status: { type: 'string', enum: ['ok', 'failed', 'skipped'] },
    detail: str,
  },
  required: ['name', 'status', 'detail'],
  additionalProperties: false,
};

/** One readiness check (ReadinessCheck in packages/sdk/src/readiness.ts). */
const readinessCheck: Schema = {
  type: 'object',
  properties: {
    name: str,
    status: { type: 'string', enum: ['ok', 'warn', 'fail', 'unknown', 'skipped'] },
    detail: str,
    code: str,
    fix: {
      type: 'object',
      properties: { text: str, command: str, url: str },
      required: ['text'],
      additionalProperties: false,
    },
    data: { type: 'object', additionalProperties: true },
  },
  required: ['name', 'status', 'detail'],
  additionalProperties: false,
};

/** What intentOutcome() names (packages/sdk/src/intent-states.ts); the same two lists the generator's INTENT_OUTCOME_SCHEMA pins. */
const INTENT_CLASSES = ['in_flight', 'executed', 'terminal_success', 'terminal_gas_only', 'terminal_failure', 'unknown'];
const INTENT_OUTCOMES = ['completed', 'completed_unproven', 'executed', 'failed', 'pending', 'unknown'];

/** Reduced from the gateway's own balance schema, so the types cannot drift from it. */
function fromBalance(...keys: string[]): Schema {
  const balance = GENERATED_OUTPUT_SCHEMAS.certen_billing_balance as { properties?: Record<string, Schema> };
  const out: Record<string, Schema> = {};
  for (const k of keys) out[k] = balance.properties?.[k] ?? {};
  return out;
}

export const CUSTOM_OUTPUT_SCHEMAS: Readonly<Record<string, Schema>> = {
  // The gateway answers 204 with no body; the SDK returns { success: true } (a failure throws).
  certen_admin_revoke_api_key: {
    type: 'object',
    properties: { success: { type: 'boolean', enum: [true] } },
    required: ['success'],
    additionalProperties: false,
  },

  // ReceiptVerification (packages/sdk/src/types.ts): verified only when EVERY check is ok; complete says none were skipped.
  certen_billing_verify_receipt: {
    type: 'object',
    properties: { receipt_id: str, verified: bool, complete: bool, checks: { type: 'array', items: checkSchema } },
    required: ['receipt_id', 'verified', 'complete', 'checks'],
    additionalProperties: false,
  },

  // enabledChainReport() in chains.ts.
  certen_chains_enabled: {
    type: 'object',
    properties: {
      enabled: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            slug: str, chainId: { type: 'integer' }, displayName: str, environment: str, support: { type: 'string', enum: ['live', 'opt-in'] },
            nativeSymbol: str, faucet: strOrNull, blocksOnlyWithTraffic: bool, receiptNode: bool,
          },
          required: ['slug', 'chainId', 'displayName', 'environment', 'support', 'nativeSymbol', 'faucet', 'blocksOnlyWithTraffic', 'receiptNode'],
          additionalProperties: false,
        },
      },
      configured: { type: 'array', items: str },
      defaultSet: { type: 'array', items: str },
      optIn: {
        type: 'array',
        items: {
          type: 'object',
          properties: { slug: str, enabled: bool, servedByGateway: bool, howToEnable: strOrNull },
          required: ['slug', 'enabled', 'howToEnable'],
          additionalProperties: false,
        },
      },
      note: str,
    },
    required: ['enabled', 'configured', 'defaultSet', 'optIn', 'note'],
    additionalProperties: false,
  },

  // DoctorReport (packages/sdk/src/doctor.ts).
  certen_doctor: {
    type: 'object',
    properties: {
      ok: bool,
      unreachable: bool,
      checks: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: str, status: { type: 'string', enum: ['ok', 'warn', 'fail', 'skipped'] }, detail: str, fix: str },
          required: ['name', 'status', 'detail'],
          additionalProperties: false,
        },
      },
    },
    required: ['ok', 'unreachable', 'checks'],
    additionalProperties: false,
  },

  // With wait:false the gateway's 202 (no documented body); with wait:true the identity once it can sign. Both are objects.
  certen_identity_create: {
    type: 'object',
    description: 'The 202 body from the gateway (wait:false) or the identity once it can sign (wait:true).',
    additionalProperties: true,
  },

  // execute.proof(): a CERTEN proof, or the Accumulate receipt when the intent has no cross-chain proof id.
  certen_proof_get: {
    type: 'object',
    oneOf: [
      {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['certen-proof'] }, proofId: str, proof: {}, intent: { type: 'object', additionalProperties: true } },
        required: ['kind', 'proofId', 'proof', 'intent'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['accumulate-receipt'] }, txHash: str, receipt: {}, intent: { type: 'object', additionalProperties: true } },
        required: ['kind', 'txHash', 'receipt', 'intent'],
        additionalProperties: false,
      },
    ],
  },

  // The per-layer verification (verifyBundle in @certen.io/sdk/verify): one verdict per layer, the statements covered, and the
  // evidence found. Closed, so a field added to the SDK result that the schema does not know fails the structured-output test.
  certen_payment_evidence_verify: {
    type: 'object',
    properties: {
      overall: { type: 'string', enum: ['verified', 'partial', 'failed', 'no_evidence'] },
      tx_hash: { type: ['string', 'null'] },
      leg_count: { type: ['integer', 'null'] },
      legs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            leg_index: { type: 'integer' },
            chain_id: { type: 'integer' },
            state: { type: 'string', enum: ['verified', 'failed', 'not_established'] },
            outcome: { type: ['string', 'null'], enum: ['executed', 'not_executed', null] },
            target_tx: { type: ['string', 'null'] },
            account: { type: ['string', 'null'] },
            intent_proven: { type: ['boolean', 'null'] },
            approvers: {
              type: ['object', 'null'],
              properties: { authorities: { type: 'array', items: approvingPage({ authority: str }, ['authority']) } },
              required: ['authorities'],
              additionalProperties: false,
            },
            basis: { type: ['string', 'null'], enum: ['proof', 'attestors', null] },
            finality_level: { type: ['integer', 'null'], enum: [1, 2, 3, null] },
            reason: { type: ['string', 'null'] },
            standing: {
              type: ['object', 'null'],
              properties: {
                state: { type: 'string', enum: ['holds', 'corrected', 'differs', 'no_entry', 'not_known'] },
                corrections: { type: ['integer', 'null'] }, ruled: bool, first: standingOutcome, now: standingOutcome, text: str,
              },
              required: ['state', 'corrections', 'ruled', 'first', 'now', 'text'],
              additionalProperties: false,
            },
            gateway_correction: {
              type: ['object', 'null'],
              properties: { leg_index: { type: 'integer' }, chain_id: { type: 'integer' }, count: { type: 'integer' }, ruled: bool, first: statedOutcome, now: statedOutcome },
              required: ['leg_index', 'chain_id', 'count', 'ruled', 'first', 'now'],
              additionalProperties: false,
            },
            // Only there when expectedState was asked.
            expected_state: {
              type: 'array',
              items: {
                type: 'object',
                properties: { account: str, slot: str, value: str, result: { type: 'string', enum: ['met', 'not_met', 'not_shown'] }, found: str, why: { type: 'string', enum: ['not_verified', 'not_given', 'nodes_missing'] } },
                required: ['account', 'slot', 'value', 'result'],
                additionalProperties: false,
              },
            },
            summary: { type: 'array', items: str },
          },
          required: ['leg_index', 'chain_id', 'state', 'outcome', 'target_tx', 'account', 'intent_proven', 'approvers', 'basis', 'finality_level', 'reason', 'standing', 'gateway_correction', 'summary'],
          additionalProperties: false,
        },
      },
      notes: { type: 'array', items: str },
    },
    required: ['overall', 'tx_hash', 'leg_count', 'legs', 'notes'],
    additionalProperties: false,
  },
  certen_proof_verify: {
    type: 'object',
    properties: {
      overall: { type: 'string', enum: ['verified', 'partial', 'failed', 'no_evidence'] },
      independent: bool,
      layers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: str,
            statement: str,
            title: str,
            verdict: { type: 'string', enum: ['verified', 'failed', 'not_checked', 'not_in_document'] },
            evidence: { type: 'object', additionalProperties: true },
            reason: str,
          },
          required: ['id', 'statement', 'title', 'verdict', 'evidence'],
          additionalProperties: false,
        },
      },
      covers: { type: 'array', items: str },
      notCovered: { type: 'array', items: str },
      failure: { type: 'object', properties: { layer: str, message: str }, required: ['layer', 'message'], additionalProperties: false },
      govRootV3: str,
      // The root derived from a proof of evidence 2.1 (the layer `govRootV4`); `govRootV3` is the one for evidence 2.0. Each is present only for its own evidence.
      govRootV4: str,
      // The finality section (S7), present when the proof document carries one: how far each leg was carried on its own chain, as the verifier judged it.
      finality: { type: 'object', additionalProperties: true },
      execution: { type: ['object', 'null'], additionalProperties: true },
      // A Midnight leg's component 5 (null for any other chain): the offline verdict, and the comparison with a Midnight indexer and node. This server
      // reads none, so `chainCheck` is null here and the outcome layer stays NOT CHECKED: the chain is the validators' report until compared.
      midnightExecution: {
        type: ['object', 'null'],
        properties: {
          verdict: { type: 'object', properties: { state: { type: 'string', enum: ['verified', 'refuted', 'unverifiable'] } }, required: ['state'], additionalProperties: true },
          chainCheck: { type: ['object', 'null'], additionalProperties: true },
        },
        required: ['verdict', 'chainCheck'],
        additionalProperties: false,
      },
      headerCheck: { type: ['object', 'null'], additionalProperties: true },
      bundleStatements: { type: 'object', additionalProperties: true },
      evidenceFound: bool,
      evidence: { type: 'object', properties: { found: bool, code: str, reason: str, bundleError: str }, required: ['found'], additionalProperties: false },
      gateway: { type: ['object', 'null'], additionalProperties: true },
    },
    required: ['overall', 'independent', 'layers', 'covers', 'notCovered', 'execution', 'midnightExecution', 'headerCheck', 'bundleStatements', 'evidenceFound', 'evidence', 'gateway'],
    additionalProperties: false,
  },

  // Readiness (packages/sdk/src/readiness.ts). Closed at the top and in each check, so a field added to the SDK result fails the structured-output
  // test until this says what it is; `data` is open on purpose (the SDK documents it as open: fields are only ever added).
  // runKernelControlOpen() in agent-tools.ts: `to_confirm` has the words for a person and nothing else happened; `opened` has the signing data.
  certen_kernel_control_open: {
    type: 'object',
    properties: {
      state: { type: 'string', enum: ['to_confirm', 'voids_to_confirm', 'opened'] }, account: str, how: str, text_hash: str,
      text: { type: 'array', items: str }, changes: { type: 'array', items: str },
      findings: {
        type: 'array',
        items: {
          type: 'object', properties: { rule: str, level: { type: 'string', enum: ['refuse', 'warn'] }, message: str, leg: { type: 'integer' }, call: { type: 'integer' } },
          required: ['rule', 'level', 'message'], additionalProperties: false,
        },
      },
      governance_op_id: str, status: str, tx_hash: str,
      // What the change voids, in words; `voided_payments` are the ones to name in `controlVoidsSeen`, null when they are not known.
      voids: { type: 'array', items: str }, voided_payments: { type: ['array', 'null'], items: str },
      signing_data: { type: 'object', additionalProperties: true },
      signing: { type: 'object', additionalProperties: true },
      signing_check: { type: 'object', properties: { ok: { type: 'boolean', enum: [false] }, code: str, message: str }, required: ['ok', 'code', 'message'], additionalProperties: false },
    },
    required: ['state', 'account', 'how', 'text', 'text_hash', 'changes', 'findings'],
    additionalProperties: false,
  },
  // runKernelNext() in agent-tools.ts, over the SDK's kernelNext(). `intent` is what kernelIntentToJson() writes.
  certen_kernel_next: {
    type: 'object',
    properties: {
      state: { type: 'string', enum: ['clear', 'add', 'remove', 'not_yet', 'done'] }, change: { type: 'string', enum: ['clear', 'add', 'remove', 'done'] }, how: str, say: { type: 'array', items: str },
      waits: {
        type: 'array',
        items: {
          type: 'object', properties: { why: { type: 'string', enum: ['signatures', 'execution', 'different', 'payment', 'unseen', 'update', 'update_unknown', 'special_proof'] }, tx_hash: str, account: str, until: { type: 'integer' },
            // The block in which a change was written, that with which the new rules began, whether a verifier that stays can prove it from that block (not there: not known), and whether less than 72 hours of its window are left.
            block: { type: 'integer' }, rules_from: { type: 'integer' }, provable: { type: 'boolean' }, short: { type: 'boolean' } },
          required: ['why', 'account'], additionalProperties: false,
        },
      },
      // Changes that the account has accepted and that are not exactly the one that comes now.
      differing: {
        type: 'array',
        items: {
          type: 'object', properties: { tx_hash: str, account: str, signed: { type: 'boolean' }, until: { type: 'integer' }, differs: { type: 'array', items: str }, for_partition: str },
          required: ['tx_hash', 'account', 'signed', 'until', 'differs'], additionalProperties: false,
        },
      },
      // Entries that nobody of the account has accepted; the first 20, and how many there are.
      not_yours: { type: 'array', items: { type: 'object', properties: { tx_hash: str, account: str }, required: ['tx_hash', 'account'], additionalProperties: false } }, not_yours_count: { type: 'integer' },
      // The KourouPatch level of Accumulate on the partition; null: not known.
      update_level: { type: ['integer', 'null'] }, others: { type: 'array', items: str },
      // Of `others`: nobody signs for them any more, so they prove nothing.
      unsigned: { type: 'array', items: str },
      // Whether the account has the new pair, or is shown to get it; with `contested` the other changes that can run first, and what each leaves the account with.
      new_pair: { type: 'string', enum: ['seated', 'coming', 'contested', 'missing', 'unknown'] },
      rivals: {
        type: 'array',
        items: { type: 'object', properties: { tx_hash: str, signed: { type: 'boolean' }, until: { type: 'integer' }, leaves: { type: 'string', enum: ['pair', 'other', 'locked', 'unknown'] } }, required: ['tx_hash', 'signed', 'leaves'], additionalProperties: false },
      },
      pair: { type: 'object', additionalProperties: true },
      context: {
        type: 'object', properties: { currentVerifiers: { type: 'object', additionalProperties: { type: 'array', items: str } }, partition: str, paymentPartition: str, controlAccount: str, paymentAccount: str },
        required: ['currentVerifiers', 'partition', 'paymentPartition', 'controlAccount', 'paymentAccount'], additionalProperties: false,
      },
      intent: { type: ['object', 'null'], additionalProperties: true },
    },
    required: ['state', 'change', 'how', 'say', 'waits', 'not_yours', 'not_yours_count', 'differing', 'update_level', 'others', 'unsigned', 'new_pair', 'rivals', 'pair', 'context', 'intent'],
    additionalProperties: false,
  },
  // runKernelSetupPlan() in agent-tools.ts, over the SDK's kernelSetupSteps().
  certen_kernel_setup_plan: {
    type: 'object',
    properties: {
      identity: str, account: str, control: str, state: { type: 'string', enum: ['to_do', 'done'] }, how: str,
      steps: {
        type: 'array',
        items: {
          type: 'object',
          properties: { operations: { type: 'array', items: { type: 'object', properties: { type: str }, required: ['type'], additionalProperties: true } }, signed_by: { type: 'array', items: str }, pending: str, waits_for: { type: 'array', items: str } },
          required: ['operations', 'signed_by'],
          additionalProperties: false,
        },
      },
      node: str,
      sponsor_keys_from: { type: 'string', enum: ['gateway', 'caller'] },
      accounts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: str,
            holders: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  book: str, direct: bool,
                  pages: { type: 'array', items: { type: 'object', properties: { url: str, need: { type: 'integer' }, key_hashes: { type: 'array', items: str }, delegates: { type: 'array', items: str } }, required: ['url', 'need', 'key_hashes', 'delegates'], additionalProperties: false } },
                },
                required: ['book', 'direct', 'pages'],
                additionalProperties: false,
              },
            },
          },
          required: ['url', 'holders'],
          additionalProperties: false,
        },
      },
    },
    required: ['identity', 'account', 'control', 'state', 'how', 'steps', 'node', 'accounts'],
    additionalProperties: false,
  },

  certen_readiness: {
    type: 'object',
    properties: {
      ready: bool,
      state: { type: 'string', enum: ['ready', 'blocked', 'unconfirmed'] },
      first_blocker: { anyOf: [readinessCheck, { type: 'null' }] },
      checks: { type: 'array', items: readinessCheck },
      context: {
        type: 'object',
        properties: {
          identity_id: str, adi_url: strOrNull, key_page_url: strOrNull, chain: str,
          abstract_account: strOrNull, kernel_account: strOrNull, accumulate_rpc: strOrNull, key_hash: strOrNull,
        },
        required: ['identity_id', 'adi_url', 'key_page_url', 'chain', 'abstract_account', 'accumulate_rpc', 'key_hash'],
        additionalProperties: false,
      },
    },
    required: ['ready', 'state', 'first_blocker', 'checks', 'context'],
    additionalProperties: false,
  },

  // The receipt (packages/sdk/src/receipt.ts), the same document `certen receipt --json` returns (docs/CLI-CONTRACT.md section 10). Closed at the top
  // and in each named block; `request`, `signed_with`, `recipient_snapshot` and the per-layer `evidence` are open objects the SDK documents as such.
  certen_receipt: {
    type: 'object',
    properties: {
      receipt_version: { type: 'integer', enum: [1] },
      intent_id: str,
      kind: { type: 'string', enum: ['transfer', 'contract_call', 'intent', 'unknown'] },
      created_at: str,
      updated_at: str,
      gateway: strOrNull,
      request: { type: ['object', 'null'], additionalProperties: true },
      signed_with: { type: ['object', 'null'], additionalProperties: true },
      status: {
        type: 'object',
        properties: {
          gateway_status: str,
          class: { type: 'string', enum: INTENT_CLASSES },
          outcome: { type: 'string', enum: INTENT_OUTCOMES },
          terminal: bool,
          reason_code: strOrNull, reason: strOrNull, completion_basis: strOrNull, validator_state: strOrNull,
        },
        required: ['gateway_status', 'class', 'outcome', 'terminal', 'reason_code', 'reason', 'completion_basis', 'validator_state'],
        additionalProperties: false,
      },
      ids: {
        type: 'object',
        properties: {
          intent_id: str, accumulate_tx: strOrNull, accumulate_tx_hash: strOrNull, accumulate_tx_source: { type: ['string', 'null'], enum: ['signed', 'gateway', null] }, destination_tx: strOrNull,
          destination_tx_source: { type: ['string', 'null'], enum: ['proof', 'validators', null] },
          destination_chain: strOrNull, destination_block: { type: ['integer', 'null'] }, proof_id: strOrNull, write_back_tx: strOrNull,
        },
        required: ['intent_id', 'accumulate_tx', 'accumulate_tx_hash', 'destination_tx', 'destination_tx_source', 'destination_chain', 'destination_block', 'proof_id', 'write_back_tx'],
        additionalProperties: false,
      },
      links: {
        type: 'object',
        properties: { destination_tx: strOrNull, accumulate_explorer: strOrNull },
        required: ['destination_tx', 'accumulate_explorer'],
        additionalProperties: false,
      },
      stages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', enum: ['signed', 'anchored', 'executed', 'proof_verified'] },
            label: str,
            state: { type: 'string', enum: ['done', 'pending', 'failed', 'unknown', 'skipped'] },
            detail: str,
          },
          required: ['id', 'label', 'state'],
          additionalProperties: false,
        },
      },
      effect: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['native_transfer', 'contract_call', 'none'] },
          state: { type: 'string', enum: ['confirmed', 'not_observed', 'unchecked', 'unreadable', 'not_applicable'] },
          detail: str,
          amount: str,
          symbol: str,
          recipient: { type: 'object', additionalProperties: true },
          sender: { type: 'object', additionalProperties: true },
          expected_event: { type: 'object', properties: { found: { type: ['boolean', 'null'] } }, required: ['found'], additionalProperties: false },
        },
        required: ['kind', 'state', 'detail'],
        additionalProperties: false,
      },
      proof: {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['verified', 'partial', 'failed', 'no_evidence', 'pending', 'unavailable', 'not_applicable'] },
          detail: str,
          checked_here: bool,
          node_checked: bool,
          layers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: str, title: str,
                verdict: { type: 'string', enum: ['verified', 'failed', 'not_checked', 'not_in_document'] },
                reason: str, statement: str,
                evidence: { type: 'object', additionalProperties: true },
              },
              required: ['id', 'title', 'verdict'],
              additionalProperties: false,
            },
          },
          layers_total: { type: 'integer' },
          layers_verified: { type: 'integer' },
          layers_not_carried: { type: 'integer' },
          not_established: {
            type: 'array',
            items: { type: 'object', properties: { id: str, title: str, reason: str }, required: ['id', 'title', 'reason'], additionalProperties: false },
          },
          proof_id: strOrNull,
          evidence: {
            type: 'object',
            properties: { found: bool, code: str, reason: str, bundle_error: str },
            required: ['found'],
            additionalProperties: false,
          },
          // Only for a payment from a kernel account: its evidence, leg by leg, and what ties it to the caller's order.
          tied_by: { type: ['string', 'null'], enum: ['signed', 'request', null] },
          legs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                leg_index: { type: 'integer' }, chain_id: { type: 'integer' }, chain: str,
                verdict: { type: 'string', enum: ['verified', 'failed', 'not_established', 'pending'] },
                outcome: { type: ['string', 'null'], enum: ['executed', 'not_executed', null] },
                target_tx: strOrNull,
                finality_level: { type: ['integer', 'null'], enum: [1, 2, 3, null] },
                basis: { type: ['string', 'null'], enum: ['proof', 'attestors', null] },
                reason: strOrNull, stated_tx: strOrNull,
              },
              required: ['leg_index', 'chain_id', 'chain', 'verdict', 'outcome', 'target_tx', 'finality_level', 'basis', 'reason', 'stated_tx'],
              additionalProperties: false,
            },
          },
        },
        required: ['verdict', 'detail', 'checked_here', 'node_checked', 'layers', 'layers_total', 'layers_verified', 'layers_not_carried', 'not_established', 'proof_id', 'evidence'],
        additionalProperties: false,
      },
      verdict: { type: 'string', enum: ['verified', 'partial', 'failed', 'pending', 'unproven'] },
      headline: str,
      gaps: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            code: {
              type: 'string',
              enum: [
                'INTENT_NOT_TERMINAL', 'PROOF_PENDING', 'PROOF_NOT_FETCHED', 'PROOF_NO_EVIDENCE', 'PROOF_LAYER_NOT_ESTABLISHED', 'PROOF_LAYER_FAILED',
                'NODE_NOT_CONSULTED', 'EFFECT_UNCHECKED', 'EFFECT_UNREADABLE', 'EFFECT_NOT_OBSERVED', 'LEG_NOT_EXECUTED', 'PAYMENT_NOT_TIED',
              ],
            },
            text: str,
          },
          required: ['code', 'text'],
          additionalProperties: false,
        },
      },
      recipient_snapshot: { type: ['object', 'null'], additionalProperties: true },
      // Added by this server, not part of the CLI's receipt: the gateway's record of the destination transaction (receiptDestination in destination.ts), on the
      // VALIDATORS' word. The shape is the gateway's own `destination`; the note is present exactly when the object is.
      destination: {
        type: ['object', 'null'],
        properties: {
          chain_id: { type: 'integer' },
          tx_hash: str,
          settlement: { type: ['string', 'null'] },
          source: { type: 'string', enum: ['validators', 'outcome_service'] },
        },
        additionalProperties: false,
      },
      destination_note: str,
    },
    required: [
      'receipt_version', 'intent_id', 'kind', 'created_at', 'updated_at', 'gateway', 'request', 'signed_with', 'status', 'ids', 'links', 'stages',
      'effect', 'proof', 'verdict', 'headline', 'gaps', 'recipient_snapshot', 'destination',
    ],
    additionalProperties: false,
  },

  // A reduced view of the balance; the money fields take their types from the gateway's balance schema.
  /** AGT-3: the sign-request answer of a REJECT vote, plus the person-held act and the exposure-window truth (closed at the top level). */
  certen_agent_cancel_by_reject_vote: {
    type: 'object',
    properties: {
      ...((GENERATED_OUTPUT_SCHEMAS.certen_sign_create as { properties?: Record<string, Schema> }).properties ?? {}),
      signing: { type: 'object', additionalProperties: true },
      signing_check: { type: 'object', additionalProperties: true },
      vote: { type: 'string', enum: ['reject'] },
      seat: str,
      reason: str,
      exposure_window: { type: 'string', const: 'Before final approval, a required authority\'s reject vote or key removal stops the action. After certification, exposure is limited to the exact approved action inside its window. No on-chain cancel.' },
      // AGT-F135: the form POST /agents/interventions takes (the SDK's SeatRecord); a reject always carries its txHash, the pending transaction
      seatRecord: {
        type: 'object',
        properties: {
          act: { type: 'string', const: 'reject' },
          subject: { type: 'string', pattern: '^acc://[a-z0-9][a-z0-9._-]*\\.acme$' },
          seat: { type: 'string', pattern: '^seat:[a-z0-9][a-z0-9._-]{0,62}$' },
          reason: { type: 'string', minLength: 10 },
          txHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        },
        required: ['act', 'subject', 'seat', 'reason', 'txHash'],
        additionalProperties: false,
      },
      recordedAtSeat: { type: 'boolean', const: false },
      seatRecordStatement: { type: 'string', const: SEAT_RECORD_STATEMENT },
    },
    required: ['vote', 'seat', 'reason', 'exposure_window', 'seatRecord', 'recordedAtSeat', 'seatRecordStatement'],
    additionalProperties: false,
  },
  certen_whoami: {
    type: 'object',
    properties: {
      account_status: (GENERATED_OUTPUT_SCHEMAS.certen_billing_balance as { properties?: Record<string, Schema> }).properties?.status ?? {},
      ...fromBalance('spendable_usd', 'available_usd', 'held_usd'),
      credit: { type: ['object', 'null'], additionalProperties: true },
      suspended_reason: strOrNull,
      organization: str,
    },
    required: ['account_status', 'credit', 'suspended_reason', 'organization'],
    additionalProperties: false,
  },
};

/** The `outputSchema` of a tool, or undefined for a name that has none. */
export function outputSchemaFor(toolName: string): Schema | undefined {
  return CUSTOM_OUTPUT_SCHEMAS[toolName] ?? (GENERATED_OUTPUT_SCHEMAS[toolName] as Schema | undefined);
}
