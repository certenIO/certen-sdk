import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Every TypeScript and JavaScript sample of every page for a reader (docs/security and docs/plans quote this repository's own code) is compiled against the built package, as its reader would, and each one that opens a payment must have
 * what the hosted gateway asks: `execution: 'kernel'`, the public key beside the signature, and an event for a contract call.
 */
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const under = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(join(dir, e.name)) : [join(dir, e.name)]));
const PAGES = ['README.md', 'AGENTS.md', 'llms.txt', 'llms-full.txt', 'packages/sdk/README.md', 'packages/cli/README.md', 'packages/mcp/README.md', 'packages/verify/README.md',
  ...under('docs').filter((p) => p.endsWith('.md') && !/docs.(security|plans)./.test(p)), ...under('skills').filter((p) => p.endsWith('.md'))].map((p) => p.replaceAll('\\', '/')).filter((p) => existsSync(join(ROOT, p)));

/** What the reader has already when a sample begins. A name that is not here fails the sample: say what it is, never `any`, which would hide a mistake. */
const HAS: Record<string, string> = {
  certen: "import('@certen.io/sdk').CertenClient", client: "import('@certen.io/sdk').CertenClient", agent: "import('@certen.io/sdk').CertenAgent",
  ...Object.fromEntries(['apiKey', 'identityId', 'intentId', 'id', 'publicKey', 'publicKeyHash', 'keyHash', 'secret', 'newSecret', 'oldSecret', 'endpointId', 'deliveryId', 'nodeYouTrust', 'reason', 'txHash',
    'ownerPublicKey', 'spareOwnerPublicKey', 'principal', 'agentPage', 'revocationKeyHash', 'page', 'orderId', 'hashToSign', 'portableProofJson', 'myKeyHex', 'releaseSha256',
    'operationId', 'keyPageUrl', 'keyBookUrl', 'g0Hash', 'g1Hash', 'g2Hash'].map((n) => [n, 'string'])),
  ...Object.fromEntries(['target', 'escrobot', 'usdc', 'to', 'toAddress', 'shippedTopic', 'kernel'].map((n) => [n, '`0x${string}`'])),
  ed25519Sign: '(hashHex: string) => string', sign: '(hashHex: string) => string', confirm: '(text: string) => Promise<boolean>', settle: '(intentId: string | null, deliveryId: string | null) => Promise<void>',
  ...Object.fromEntries(['signer', 'ownerSigner', 'control1', 'control2', 'control3'].map((n) => [n, "ReturnType<typeof import('@certen.io/sdk').ed25519Signer>"])),
  controlKeys: 'string[]', controlSigners: "ReturnType<typeof import('@certen.io/sdk').ed25519Signer>[]", identity: "import('@certen.io/sdk').Identity",
  intent: "{ legs: import('@certen.io/sdk').TransactionLeg[] }", head: "Parameters<typeof import('@certen.io/sdk').revokeGrant>[1]['head']", release: "NonNullable<Parameters<typeof import('@certen.io/sdk').reviewKernelIntent>[1]>['release']",
  request: 'Request', headers: "import('node:http').IncomingHttpHeaders", rawBytes: 'Uint8Array', bytes: 'Uint8Array', secretKey: 'Uint8Array', trustedBlocks: "NonNullable<Parameters<typeof import('@certen.io/sdk/verify').verifyEvidenceFile>[1]>['trustedBlocks']",
  header: "NonNullable<Parameters<typeof import('@certen.io/sdk/verify').verifyBundle>[1]>['header']",
  gatewayResponse: "import('@certen.io/sdk').CreateTransactionResponse", doc: "Parameters<typeof import('@certen.io/proof-verify').govRootV3FromPortable>[1]", expectGovRoot: 'string',
  entry: "Parameters<typeof import('@certen.io/proof-verify').verifyMidnightEntry>[0]", releaseFile: "Parameters<typeof import('@certen.io/proof-verify').verifyMidnightEntry>[1]", bundles: "Parameters<typeof import('@certen.io/proof-verify').verifyMidnightEntry>[2]['bundles']",
  pack: 'unknown', grant: 'unknown', log: 'unknown', bundle: "{ proof_components: Record<string, unknown> }",
};
/** The same word for another thing, in a sample that calls this function. */
const HERE: Record<string, Record<string, string>> = {
  revokeGrant: { signer: "Parameters<typeof import('@certen.io/sdk').revokeGrant>[1]['signer']" },
  govRootV3FromPortable: { doc: "{ evidence: { pages: Parameters<typeof import('@certen.io/proof-verify').govRootV3>[1] } }" },
  buildReceipt: { request: "NonNullable<Parameters<typeof import('@certen.io/sdk/verify').buildReceipt>[2]>['request']" },
  verifyMidnightEntry: { releaseSha256: "Parameters<typeof import('@certen.io/proof-verify').verifyMidnightEntry>[2]['releaseSha256']" },
};
const typeOf = (name: string, code: string): string => Object.entries(HERE).find(([fn, has]) => name in has && code.includes(`${fn}(`))?.[1][name] ?? HAS[name]!;

/** `has`: the names of the SDK that the samples above it on its page import. A sample goes on from those, as its reader does; any other it has to import itself. */
interface Sample { page: string; line: number; code: string; has?: ReadonlySet<string> }
const imported = (code: string): string[] => [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@certen\.io\/sdk'/g)].flatMap((m) => m[1]!.split(',').map((x) => x.replace(/^\s*type\s/, '').trim()).filter(Boolean));
const samplesOf = (page: string, md: string): Sample[] => {
  const out: Sample[] = [];
  let open: Sample | null = null;
  for (const [i, l] of md.replace(/\r\n/g, '\n').split('\n').entries()) {
    if (open) { if (/^\s*```\s*$/.test(l)) { out.push(open); open = null; } else open.code += `${l}\n`; } else if (/^\s*```(ts|js|typescript|javascript)\s*$/.test(l)) open = { page, line: i + 2, code: '' };
  }
  const has = new Set<string>();
  for (const s of out) { s.has = new Set(has); for (const n of imported(s.code)) has.add(n); }
  return out;
};

/** Packages of others that a sample uses, as far as it uses them. */
const OTHERS = `
declare module 'tweetnacl' { const nacl: { sign: { detached(m: Uint8Array, k: Uint8Array): Uint8Array; keyPair(): { publicKey: Uint8Array; secretKey: Uint8Array } } }; export default nacl; }
declare module 'express' {
  type Response = { status(n: number): Response; json(v: unknown): Response; end(): void };
  type Request = { body: Buffer; headers: import('node:http').IncomingHttpHeaders };
  const express: { (): { post(path: string, raw: unknown, handler: (req: Request, res: Response) => unknown): void }; raw(o: { type: string }): unknown };
  export default express;
}`;
const OPTIONS: ts.CompilerOptions = {
  strict: true, noEmit: true, skipLibCheck: true, allowJs: true, checkJs: false, target: ts.ScriptTarget.ES2022, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: ['node'], typeRoots: [join(ROOT, 'node_modules/@types')],
};
const known = ts.createCompilerHost(OPTIONS);
const read = new Map<string, ts.SourceFile | undefined>();

/** What the compiler says of the samples, each a module of its own beside the SDK's tests, so that `@certen.io/sdk` is the built package. */
function compiled(samples: Sample[]): string[] {
  const file = (s: number) => join(ROOT, `packages/sdk/test/__sample_${s}.mts`).replaceAll('\\', '/');
  const text = new Map<string, string>();
  const shims = join(ROOT, 'packages/sdk/test/__others.d.ts').replaceAll('\\', '/');
  text.set(shims, OTHERS);
  const host: ts.CompilerHost = { ...known,
    fileExists: (f) => text.has(f) || known.fileExists(f), readFile: (f) => text.get(f) ?? known.readFile(f),
    getSourceFile: (f, v) => { if (text.has(f)) return ts.createSourceFile(f, text.get(f)!, v); if (!read.has(f)) read.set(f, known.getSourceFile(f, v)); return read.get(f); } };
  const given = samples.map(() => new Set<string>());
  const program = () => { samples.forEach((s, i) => text.set(file(i), `${[...given[i]!].map((n) => `declare const ${n}: ${typeOf(n, s.code)};`).join(' ')} export {}; ${s.code}`)); return ts.createProgram([shims, ...samples.map((_s, i) => file(i))], OPTIONS, host); };
  const found = (p: ts.Program) => samples.flatMap((s, i) => {
    const src = p.getSourceFile(file(i))!;
    return [...p.getSyntacticDiagnostics(src), ...p.getSemanticDiagnostics(src)].map((d) => ({ s, i, d, says: ts.flattenDiagnosticMessageText(d.messageText, ' '), line: s.line + src.getLineAndCharacterOfPosition(d.start ?? 0).line }));
  });
  const missing = (d: { d: ts.Diagnostic; says: string }) => ([2304, 2552, 18004].includes(d.d.code) ? /'([^']+)'/.exec(d.says)![1]! : null);
  for (const d of found(program())) {
    const n = missing(d);
    if (n && samples[d.i]!.has?.has(n)) samples[d.i] = { ...d.s, code: samples[d.i]!.code.includes(`import { ${n} } from '@certen.io/sdk'; `) ? samples[d.i]!.code : `import { ${n} } from '@certen.io/sdk'; ${samples[d.i]!.code}` };
    else if (n && n in HAS) given[d.i]!.add(n);
  }
  return found(program()).map((d) => `${d.s.page}:${d.line}: TS${d.d.code} ${d.says}`.slice(0, 400));
}

/** What a call that opens, signs or prices a payment leaves out, and one that makes the account an agent pays from. The compiler does not say it: the format of before 2026-12-26 is still in the types. */
function leavesOut(s: Sample): string[] {
  const out: string[] = [];
  const src = ts.createSourceFile('s.ts', s.code, ts.ScriptTarget.ES2022, true);
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit);
    if (!ts.isCallExpression(n)) return;
    const agent = /\bagent\.(call|provision|linkChain)$/.exec(n.expression.getText())?.[1];
    const what = /\b(?:certen|client)\.(execute\.(?:transfer|contractCall|send|token)|transaction\.(?:create|quote|submitSignature))$/.exec(n.expression.getText())?.[1];
    if (!what && !agent) return;
    const o = n.arguments.at(what === 'transaction.submitSignature' || agent === 'linkChain' ? 1 : 0);
    const field = (name: string) => (o && ts.isObjectLiteralExpression(o) ? o.properties.find((p) => p.name?.getText() === name) : undefined);
    const no = (name: string) => out.push(`${s.page}:${s.line + src.getLineAndCharacterOfPosition(n.getStart()).line}: ${what ?? `agent.${agent}`} without ${name}`);
    if (agent && agent !== 'call' && !field('kernel')) no('kernel');
    if (agent === 'call' && !/expectedEvents: \[\{/.test(field('call')?.getText() ?? '')) no('expectedEvents');
    if (!what) return;
    if (what !== 'transaction.submitSignature' && !/'kernel'/.test(field('execution')?.getText() ?? '')) no("execution: 'kernel'");
    for (const name of what.startsWith('execute.') ? ['publicKey', 'sign'] : what === 'transaction.submitSignature' ? ['publicKey', 'signature'] : []) if (!field(name)) no(name);
    if (what === 'execute.contractCall' && !/expectedEvents: \[\{/.test(field('contractCall')?.getText() ?? '')) no('expectedEvents');
  };
  visit(src);
  return out;
}

describe('the samples of the pages', () => {
  const samples = PAGES.flatMap((p) => samplesOf(p, readFileSync(join(ROOT, p), 'utf8')));
  it('compile against the built package', () => {
    expect(existsSync(join(ROOT, 'packages/sdk/dist/index.d.ts')), 'the package is not built').toBe(true);
    expect(samples.length, 'the samples were not found').toBeGreaterThan(40);
    expect(compiled([...samples])).toEqual([]);
  }, 300_000);
  it('carry every field that the hosted gateway asks of a payment', () => {
    expect(samples.flatMap(leavesOut)).toEqual([]);
  });
  it('a planted fault is seen: no public key, no event, the old format, a name that nothing explains', () => {
    const at = (code: string): Sample => ({ page: 'planted.md', line: 1, code });
    const send = "await certen.execute.send({ execution: 'kernel', identityId, chain: 'base-sepolia', toAddress, amount: '0.001', publicKey, sign });\n";
    expect(compiled([at(send)])).toEqual([]);
    expect(leavesOut(at(send))).toEqual([]);
    expect(compiled([at(send.replace('publicKey, ', ''))]).join()).toMatch(/publicKey/);
    expect(leavesOut(at(send.replace('publicKey, ', '')))).toEqual(['planted.md:1: execute.send without publicKey']);
    expect(leavesOut(at(send.replace("execution: 'kernel', ", '')))).toEqual(["planted.md:1: execute.send without execution: 'kernel'"]);
    expect(leavesOut(at("await certen.execute.contractCall({ execution: 'kernel', contractCall: { target }, publicKey, sign });\n"))).toEqual(['planted.md:1: execute.contractCall without expectedEvents']);
    expect(compiled([at('await certen.execute.wait(whoKnows);\n')]).join()).toMatch(/whoKnows/);
    // a name of the SDK that is not imported here, nor above on the page
    const page = (...codes: string[]) => samplesOf('planted.md', codes.map((c) => `\`\`\`ts\n${c}\n\`\`\`\n`).join(''));
    const uses = "console.log(eventTopic('Paid(bytes32)'));";
    expect(compiled(page(uses)).join()).toMatch(/planted\.md:2: .*eventTopic/);
    expect(compiled(page(uses, `import { eventTopic } from '@certen.io/sdk';\n${uses}`)).join()).toMatch(/^planted\.md:2: [^,]*eventTopic[^,]*$/);
    expect(compiled(page(`import { eventTopic } from '@certen.io/sdk';\n${uses}`, uses))).toEqual([]);
    // an agent's calls
    expect(leavesOut(at("await agent.call({ chain: 'base-sepolia', call: { target } });\nawait agent.provision({ name: 'a', chains: ['base-sepolia'] });\nawait agent.linkChain('base-sepolia');\n")))
      .toEqual(['planted.md:1: agent.call without expectedEvents', 'planted.md:2: agent.provision without kernel', 'planted.md:3: agent.linkChain without kernel']);
    expect(leavesOut(at("await agent.linkChain('base-sepolia', { kernel });\n"))).toEqual([]);
  }, 300_000);
});
