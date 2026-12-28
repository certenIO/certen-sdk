import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error - plain .mjs generator module
import { toJsonSchema, successSchemaOf } from '../../../tools/agentgen/lib/jsonschema.mjs';

/**
 * A stand-in gateway for the MCP tests: it answers every route the vendored spec documents with an example built from THAT route's own
 * success schema, so what a tool receives is shaped the way the real gateway's replies are (the gateway serialises through the same
 * schemas). Shared by structured-output.test.ts and interop.test.ts.
 */
export const SPEC = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'spec', 'openapi.json'), 'utf8'));

/** An instance that satisfies a JSON Schema. */
export function example(s: any): any {
  if (s === undefined || s === true || (typeof s === 'object' && Object.keys(s).length === 0)) return 'example';
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum)) return s.enum.find((v: unknown) => v !== null) ?? null;
  if (s.oneOf) return example(s.oneOf[0]);
  if (s.anyOf) return example(s.anyOf.find((x: any) => x.type !== 'null') ?? s.anyOf[0]);
  if (s.allOf) return Object.assign({}, ...s.allOf.map(example));
  const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') ?? 'null' : s.type;
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(s.properties ?? {})) out[k] = example(v);
      return out;
    }
    case 'array': return [example(s.items ?? {})];
    case 'string': return 'x'.repeat(Math.max(1, s.minLength ?? 1));
    case 'integer': case 'number': return Math.max(1, s.minimum ?? 1);
    case 'boolean': return true;
    case 'null': return null;
    default: return 'example';
  }
}

/**
 * `signing_data.transaction` and `signing_data.signature_metadata` are the unsigned transaction and the signature's metadata, which the
 * tools REBUILD the hashes from and refuse to sign on if they disagree. An example generated from the schema ("x", 1, true) is not hash-consistent
 * signing material, and the verifier correctly rejects it (`signature_metadata.public_key: invalid hex`), so the stub leaves them out, as it did
 * before the vendored spec described them: the tools then report the signing data as absent instead of as forged. What the verifier does with
 * REAL signing material is covered where an honest gateway can be built (packages/sdk/test/helpers/honest-gateway.ts, packages/verify/test).
 */
function withoutUnverifiableSigningMaterial(body: unknown): unknown {
  const sd = (body as { signing_data?: Record<string, unknown> } | null)?.signing_data;
  if (sd && typeof sd === 'object') {
    delete sd.transaction;
    delete sd.signature_metadata;
  }
  return body;
}

const routes = Object.entries(SPEC.paths).flatMap(([template, ops]: [string, any]) =>
  Object.entries(ops).map(([method, op]: [string, any]) => ({
    method: method.toUpperCase(),
    re: new RegExp(`^${template.replace(/[{][^}]+[}]/g, '[^/]+')}$`),
    status: Object.keys(op.responses ?? {}).map(Number).find((c) => c >= 200 && c < 300) ?? 200,
    schema: successSchemaOf(SPEC, `${method.toUpperCase()} ${template}`),
  })));

export const PAID_KERNEL_ACCOUNT = {
  id: '396f863c-879c-4046-8591-3f0405c5f6bd', chain_id: 84532, kernel: `0x${'1a'.repeat(20)}`, principal: 'acc://harbor.acme/kernel', control: 'acc://harbor.acme/control', created_at: '2026-01-01T00:00:00Z',
};

/** The spec documents a few responses only as "object"; where a tool needs a field the gateway really sends, the stub sends it. */
export const FIXED_RESPONSES: Array<{ method: string; re: RegExp; body: unknown }> = [
  { method: 'GET', re: /^\/v1\/chains$/, body: { accumulate: { sponsor_key_hashes: ['5b'.repeat(32)] }, chains: [{ id: 'ethereum-sepolia', chainId: 11155111 }, { id: 'base-sepolia', chainId: 84532 }, { id: 'arbitrum-sepolia', chainId: 421614 }] } },
  // a payment from a kernel account, by its transaction, with a leg whose file cannot be read now
  { method: 'GET', re: /^\/v1\/kernel-intents\/[^/]+$/, body: { intent_id: 'k1', status: 'completed', execution_mode: 'kernel', accum_tx_hash: 'ab'.repeat(32), legs: [{ leg_index: 0 }] } },
  { method: 'GET', re: /^\/v1\/transaction\/k1\/evidence$/, body: { intent_id: 'k1', legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: 'cd'.repeat(32), file: null }] } },
  // the one account that the organisation pays for: certen_kernel_account_stop looks for the id and the address that it is given in this list
  { method: 'GET', re: /^\/v1\/kernel-accounts$/, body: { data: [PAID_KERNEL_ACCOUNT] } },
  // a terminal status, so certen_execute_wait returns instead of waiting out its budget on an invented one; and a destination, so the tools that return a
  // transaction are run with the field (and the note they put beside it) present
  {
    method: 'GET', re: /^\/v1\/transaction\/[^/]+$/,
    body: {
      intent_id: 'i1', status: 'completed', proof_id: 'p1', created_at: '2026-01-01T00:00:00Z',
      destination: { chain_id: 84532, tx_hash: `0x${'ab'.repeat(32)}`, settlement: 'settled', source: 'validators' },
    },
  },
];

export interface SpecGateway { url: string; seen: string[]; close: () => Promise<void> }

export async function startSpecGateway(): Promise<SpecGateway> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    seen.push(`${req.method} ${path}`);
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      const forced = FIXED_RESPONSES.find((f) => f.method === req.method && f.re.test(path));
      if (forced) { res.statusCode = 200; return void res.end(JSON.stringify(forced.body)); }
      const route = routes.find((r) => r.method === req.method && r.re.test(path));
      if (!route) { res.statusCode = 404; return void res.end(JSON.stringify({ code: 'NOT_FOUND', error: `no route ${req.method} ${path}` })); }
      res.statusCode = route.status;
      if (route.status === 204 || !route.schema) return void res.end();
      res.end(JSON.stringify(withoutUnverifiableSigningMaterial(example(toJsonSchema(route.schema, SPEC.components?.schemas ?? {})))));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    seen,
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
