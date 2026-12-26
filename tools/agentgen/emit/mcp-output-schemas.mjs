import { toJsonSchema, successSchemaOf } from '../lib/jsonschema.mjs';

/**
 * The MCP tools' `outputSchema`, generated from the gateway's own response schemas in the vendored spec.
 *
 * Three kinds of tool:
 *   - PASSTHROUGH: the tool returns the gateway's response body unchanged, so its schema is that response's schema, converted to
 *     JSON Schema (jsonschema.mjs). Everything not listed below is one; the generator FAILS if such a tool has no documented object
 *     response, so a tool cannot silently end up without a schema.
 *   - EXTENDED: the response plus fields the tool adds. The added fields are declared here, next to the tool they belong to.
 *   - CUSTOM: the tool builds its own result (verification reports, the enabled-chain report, the whoami summary, the doctor report ...).
 *     Those schemas are written by hand in packages/mcp/src/output-schemas.ts, and packages/mcp/test/structured-output.test.ts runs every
 *     tool and validates what it really returns against them.
 *
 * Where the gateway documents a response only as `object`, the tool's schema is `{"type":"object"}`: it says exactly as much as the
 * gateway does, and no more.
 */

/** Tools whose result the tool itself builds. Their schemas live in packages/mcp/src/output-schemas.ts. */
export const CUSTOM_TOOLS = [
  'certen_admin_revoke_api_key',   // the gateway answers 204 with no body; the SDK returns {success, message}
  'certen_billing_verify_receipt', // a ReceiptVerification built client-side from four requests
  'certen_chains_enabled',         // the configured chain set narrowed by the gateway's list
  'certen_doctor',                 // a DoctorReport assembled from several calls
  'certen_identity_create',        // 202 with no documented body, or the identity once it can sign
  'certen_kernel_control_open',    // the change in plain words, then the prepared entry with what its signature authorises
  'certen_kernel_next',            // kernelNext(): which of the two changes to the next pair of adapters comes now
  'certen_kernel_setup_plan',      // kernelSetupSteps(): what a kernel account's set-up will have signed, judged here
  'certen_proof_get',              // execute.proof(): a proof or a receipt, tagged with `kind`
  'certen_payment_evidence_verify', 'certen_proof_verify',           // a summary built from the receipt
  'certen_readiness',              // client.readiness(): ordered checks from five reads and an Accumulate node
  'certen_receipt',                // buildReceipt(): the intent, its proof verified here, and the effect, as one record
  'certen_whoami',                 // a reduced view of the balance
  'certen_agent_cancel_by_reject_vote', // AGT-3: the sign request plus the seat, reason and exposure-window statement
];

/** What `intentOutcome()` returns (packages/sdk/src/intent-states.ts); pinned by a test that feeds it every status. */
export const INTENT_OUTCOME_SCHEMA = {
  type: 'object',
  description: 'The named state of the action itself: completed, completed_unproven, executed, failed, pending or unknown.',
  properties: {
    status: { type: 'string', description: "The gateway's status, verbatim." },
    class: { type: 'string', enum: ['in_flight', 'executed', 'terminal_success', 'terminal_gas_only', 'terminal_failure', 'unknown'] },
    terminal: { type: 'boolean' },
    outcome: { type: 'string', enum: ['completed', 'completed_unproven', 'executed', 'failed', 'pending', 'unknown'] },
    partial: { type: 'boolean', enum: [true], description: 'Only for a payment from a kernel account of which one leg ran and another did not: no success as a whole.' },
    reason: { type: ['string', 'null'], description: 'For completed_unproven always execution_proof_unavailable; for a failure the gateway reason_code.' },
  },
  required: ['status', 'class', 'terminal', 'outcome', 'reason'],
  additionalProperties: false,
};

/** Tools that return a gateway response PLUS fields the tool adds. */
// What a tool adds to the gateway's own response. `signing` is the rebuilt summary of what a signature would authorise; `signing_check` is present
// instead when the gateway's transaction could not be checked, and then the hash must not be signed.
const SIGNING_ADDITIONS = {
  signing: { type: 'object', additionalProperties: true },
  signing_check: {
    type: 'object',
    properties: { ok: { type: 'boolean', enum: [false] }, code: { type: 'string' }, message: { type: 'string' }, details: { type: 'object', additionalProperties: true } },
    required: ['ok', 'code', 'message'],
    additionalProperties: false,
  },
};
// `destination` is the validators' record of the destination transaction. Wherever a tool returns it, the tool adds this note beside it (and only when there is a
// destination to caveat): packages/mcp/src/destination.ts. The transaction list's rows carry it too, but those rows are open objects, so the page schema is unchanged.
const DESTINATION_ADDITIONS = {
  destination_note: { type: 'string', description: 'Present exactly when `destination` is: it is the validators\' record, not verified by the gateway, and not proof.' },
};
// What the two tools that spend the platform's funds add to the gateway's answer: the key the request carried (so a retry can reuse it) and what the status means.
const SPEND_ADDITIONS = {
  idempotency_key: { type: 'string', description: 'The Idempotency-Key this request carried. Pass the same key to repeat the SAME request; a new key is a new draw on the platform\'s funds.' },
  next_step: { type: 'string', description: 'What the status means and what to read or do next, in words. `unconfirmed` is not a success.' },
};
export const EXTENDED_TOOLS = {
  certen_credits_topup: { add: SPEND_ADDITIONS, required: ['idempotency_key', 'next_step'] },
  certen_execute_wait: { add: { outcome: INTENT_OUTCOME_SCHEMA, evidence_note: { type: 'string', description: 'How a payment from a kernel account ended, and whether its evidence is there yet. What the gateway says, not checked.' }, effects_open: { type: 'array', items: { type: 'object', properties: { leg_index: { type: 'integer' }, state: { type: 'string', enum: ['not_there', 'not_shown'] }, reason: { type: 'string', description: 'Why a storage slot will never be read.' } }, required: ['leg_index', 'state'], additionalProperties: false }, description: 'Legs of a kernel account that ran without what was declared of them. What the gateway says, not checked.' }, ...DESTINATION_ADDITIONS }, required: ['outcome'] },
  certen_gas_drip: { add: SPEND_ADDITIONS, required: ['idempotency_key', 'next_step'] },
  certen_transaction_get: { add: DESTINATION_ADDITIONS, required: [] },
  certen_transaction_open: { add: { ...SIGNING_ADDITIONS, ...DESTINATION_ADDITIONS }, required: [] },
  certen_sign_create: { add: SIGNING_ADDITIONS, required: [] },
};

/** `name -> METHOD /path` for every tool in tools.ts, read from the source so the generator and the server cannot disagree. */
export function toolEndpoints(toolsSource) {
  const starts = [...toolsSource.matchAll(/name: '(certen_[a-z_]+)'/g)];
  const out = new Map();
  starts.forEach((m, i) => {
    const block = toolsSource.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : toolsSource.length);
    const e = /endpoint: '([A-Z]+ \/[^']*)'/.exec(block);
    if (e) out.set(m[1], e[1]);
  });
  return out;
}

export function emitMcpOutputSchemas({ spec, toolsSource }) {
  const components = spec.components?.schemas ?? {};
  const endpoints = toolEndpoints(toolsSource);
  const schemas = {};
  const problems = [];

  for (const [name, endpoint] of [...endpoints].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (CUSTOM_TOOLS.includes(name)) continue;
    const raw = successSchemaOf(spec, endpoint);
    if (!raw) { problems.push(`${name}: ${endpoint} documents no JSON success response`); continue; }
    const schema = toJsonSchema(raw, components);
    if (schema.type !== 'object') { problems.push(`${name}: the response of ${endpoint} is not an object schema (type ${JSON.stringify(schema.type)})`); continue; }
    const ext = EXTENDED_TOOLS[name];
    if (ext) {
      schema.properties = { ...(schema.properties ?? {}), ...ext.add };
      schema.required = [...new Set([...(schema.required ?? []), ...ext.required])];
    }
    schemas[name] = schema;
  }
  for (const name of CUSTOM_TOOLS) if (!endpoints.has(name)) problems.push(`${name} is listed as custom but is not a tool in tools.ts`);
  for (const name of Object.keys(EXTENDED_TOOLS)) if (!schemas[name]) problems.push(`${name} is extended but has no base schema`);
  if (problems.length) throw new Error(`mcp output schemas cannot be generated:\n  ${problems.join('\n  ')}`);

  return `// GENERATED by tools/agentgen/emit/mcp-output-schemas.mjs from spec/openapi.json and packages/mcp/src/tools.ts. Do not edit.
// \`npm run agentgen\` rewrites it and \`npm run agentgen:check\` fails CI when it is stale.
// Tools whose result the tool builds itself (${CUSTOM_TOOLS.length}) have hand-written schemas in output-schemas.ts.

export const GENERATED_OUTPUT_SCHEMAS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = ${JSON.stringify(schemas, null, 2)};
`;
}
