import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kernelKeccak } from '../../sdk/src/kernel/wire.js';
import { buildProgram } from '../dist/index.js';
import { commandsOf, fences, guideGateway, paymentsOf, refusedByCli } from './helpers/guide.js';

/**
 * The guides, typed in as they stand: each command goes through the built CLI against a gateway on 127.0.0.1 that has the real one's rules, and each
 * payment in them through the same rules. More pages, from another repository: CERTEN_GUIDES, paths with a semicolon between.
 */
const here = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const RUN = [
  ...['docs/guides/proof-gated-contract-call.md', 'docs/guides/co-authority-approval.md'].map(here),
  ...(process.env.CERTEN_GUIDES ?? '').split(';').filter(Boolean),
];
const READ = [...RUN, ...['docs/guides/kernel-intents.md', 'docs/guides/first-proof-in-three-commands.md', 'docs/guides/onboard-an-identity.md', 'docs/guides/verify-a-proof.md', 'docs/guides/multisig-panel.md', 'docs/guides/external-signing.md', 'packages/cli/README.md', 'skills/certen/SKILL.md', 'README.md'].map(here)];
const page = (p: string) => readFileSync(p, 'utf8');
const topics = (s: string) => s.replace(/<keccak256\('([^']+)'\)>/g, (_m, sig: string) => kernelKeccak(new TextEncoder().encode(sig)));

describe('every command in the guides is one that the CLI has', () => {
  it.each(READ.map((p) => [basename(p), p]))('%s', (_n, p) => {
    const program = buildProgram();
    const wrong = fences(page(p)).flatMap((f) => {
      const argvs = commandsOf(f);
      return argvs.map((argv) => refusedByCli(program, argv)).filter((r) => r !== null).map((r) => `line ${f.line}: ${r}`);
    });
    expect(wrong).toEqual([]);
  });
});

describe('the commands and the JSON of a guide go as far as a network', () => {
  let g: Awaited<ReturnType<typeof guideGateway>>;
  beforeAll(async () => { g = await guideGateway(); }, 60_000);
  afterAll(() => g.close());
  it.each(RUN.map((p) => [basename(p), p]))('%s', async (_n, p) => {
    const md = page(p);
    const wrong: string[] = [];
    await g.key('dev');
    let ran = 0;
    for (const f of fences(md)) {
      const name = f.lang === 'json' ? /`([\w-]+\.json)`/.exec(f.before)?.[1] : undefined;
      if (name && name !== 'response.json') g.file(name, topics(f.body));
      for (const pay of paymentsOf(`\`\`\`${f.lang}\n${topics(f.body)}\`\`\`\n`)) {
        if (pay.body.execution !== 'kernel' && f.section?.includes('LEGACY_INTAKE_CLOSED')) continue;        // shown as one that is refused
        if (!pay.json) wrong.push(`line ${f.line}: curl sends JSON without saying so`);
        const r = await g.pay(pay.body);
        ran += 1;
        if (r.status !== 201) wrong.push(`line ${f.line}: ${r.status} ${r.body.code}: ${r.body.error}`);
      }
      for (const argv of commandsOf(f, { key: g.publicKey(), url: g.url })) {
        ran += 1;
        const r = await g.reaches(argv);
        if (r) wrong.push(`line ${f.line}: certen ${argv.join(' ')}: ${r}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(ran, 'nothing was taken out of the page').toBeGreaterThan(0);
  }, 600_000);
});

/** The checks themselves: each fault that a reader ran into, put back into a page, is seen. */
describe('a planted fault is seen', () => {
  let g: Awaited<ReturnType<typeof guideGateway>>;
  beforeAll(async () => { g = await guideGateway(); await g.key('dev'); }, 60_000);
  afterAll(() => g.close());
  const sh = (body: string) => commandsOf({ lang: 'bash', body: `${body}\n`, line: 1, before: '' }, { key: 'ab'.repeat(32), url: 'http://127.0.0.1:1' })[0]!;
  it.each([
    ['an option that does not exist', 'certen tx create --expect-nothing x --to 0xRecipient', /has no option --expect-nothing/],
    ['a command that does not exist', 'certen payments create', /no such command/],
    ['an argument that is missing', 'certen kernel create --chain base-sepolia --sign-with dev', /needs <identity>/],
    ['an option that must be there', 'certen kernel create <uuid> --chain base-sepolia', /needs --sign-with/],
  ])('%s', (_n, line, says) => expect(refusedByCli(buildProgram(), sh(line))).toMatch(says));
  it.each([
    ['an account in the old format', 'certen identity create --name my-company --sign-with dev --chains base-sepolia', /LEGACY_INTAKE_CLOSED/],
    ['a kernel account without control keys', 'certen kernel create <uuid> --chain base-sepolia --sign-with dev', /KERNEL_CONTROL_KEYS_MISSING/],
    ['a bare hash', 'certen keys sign --name dev --hash 12ab', /BLIND_SIGNING_REFUSED/],
  ])('%s', async (_n, line, says) => { expect(await g.reaches(sh(line))).toMatch(says); }, 120_000);
  it('a call without an event, and a payment in the old format', async () => {
    const call = { target: `0x${'11'.repeat(20)}`, value: '0', functionSignature: 'buy()', args: [] };
    expect((await g.pay({ execution: 'kernel', intent: { legs: [{ chain: 'base-sepolia', contractCall: call }] } })).body.code).toBe('EFFECT_REQUIRED');
    expect((await g.pay({ intent: { toChain: 'base-sepolia', amount: '1' } })).body.code).toBe('LEGACY_INTAKE_CLOSED');
  });
});
