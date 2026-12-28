import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertLegAmounts } from '../../mcp/src/amounts.js';
import { commandsOf, fences, guideGateway, identitiesOf, paymentsOf, type Fence } from './helpers/guide.js';
import { certen, CLI, envelope, newHome } from './helpers/run-cli.js';
import { FAKE, startSetupGateway } from './helpers/setup-gateway.js';

/**
 * The pages that lead to a first payment teach the kernel way, since the hosted gateway refuses every other. Each command that makes an account or pays, and each
 * JSON body, is used as it stands against a gateway on 127.0.0.1 that takes only kernel accounts. Other pages: CERTEN_GUIDES, paths with a semicolon between.
 */
const PAGES = process.env.CERTEN_GUIDES
  ? process.env.CERTEN_GUIDES.split(';').filter(Boolean)
  : ['docs/guides/first-proof-in-three-commands.md', 'docs/guides/onboard-an-identity.md', 'docs/guides/external-signing.md', 'docs/guides/multisig-panel.md',
    'packages/cli/README.md', 'skills/certen/SKILL.md', 'llms.txt'].map((p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url)));
/** Words of the old way that name no command: how long the validators took, and what an account without gas does. */
const OLD = [/26 (minutes|at the median)/, /validator work/, /parks? at `?anchoring/, /holds no testnet gas/, /0xYourAbstractAccount/];
/** `certen keys generate --name <key>` makes an encrypted key, and that is what the pages let a person type for the control keys. */
const PASSPHRASE = 'a passphrase of the owner';

type Way = (argv: string[], given: boolean) => Promise<string | null>;
const errorOf = (r: { code: number; stdout: string; stderr: string }): string | null => {
  if (r.code === 0) return null;
  const e = (envelope(r as never).error ?? {}) as { code?: string; message?: string };
  return `${e.code ?? `exit ${r.code}`}: ${e.message ?? r.stderr}`.slice(0, 300);
};
const flat = ['--yes', '--no-passphrase', '--no-keyring', '--poll-interval', '0.1'];
const without = (argv: string[], ...names: string[]) => argv.filter((a, i) => !names.includes(a) && !names.includes(argv[i - 1]!));

/** `setup` on a machine that has the control keys which a person made before it, encrypted, and nothing else. `given`: whether the passphrase is there. */
const setUp = async (argv: string[], given = true) => {
  const g = await startSetupGateway({ kernelsAfterReads: 1 });
  const home = newHome();
  for (const name of argv.filter((_a, i) => ['--control-sign-with', '--control-key'].includes(argv[i - 1]!))) {
    const made = await certen(['keys', 'generate', '--name', name], { home, env: { CERTEN_KEY_PASSPHRASE: PASSPHRASE } });
    expect(made.code, made.stderr).toBe(0);
  }
  const page = without(argv, '--org-name', '--name').filter((a) => !['--new-account', '--json', ...flat.slice(0, 3)].includes(a));
  const r = await certen(['--json', ...page, '--new-account', '--org-name', 'acme', '--name', 'probe', ...flat, '--accumulate-rpc', `${g.url}/acc/v3`], { home, apiUrl: g.url, ...(given ? { env: { CERTEN_KEY_PASSPHRASE: PASSPHRASE } } : {}) });
  return { g, home, r };
};

let guide: Awaited<ReturnType<typeof guideGateway>>;
let ready: Awaited<ReturnType<typeof setUp>>;
beforeAll(async () => {
  guide = await guideGateway();
  await guide.key('dev');
  for (const [what, name] of [['identity', '396f863c-879c-4046-8591-3f0405c5f6bd'], ['key', 'dev'], ['chain', 'base-sepolia']]) expect(await guide.reaches(['use', what!, name!])).toBeNull();
  ready = await setUp(['setup', '--control-sign-with', 'c1', '--control-key', 'c2']);
  expect(ready.r.code, ready.r.stderr).toBe(0);
  ready.g.fund();
}, 240_000);
afterAll(async () => { guide?.close(); await ready?.g.close(); });

const ways: Array<[RegExp, Way]> = [
  [/^setup\b/, async (argv, given) => { const { g, r } = await setUp(argv, given); await g.close(); return errorOf(r); }],
  // The payment itself, by the identity that `setup` has made ready. A page's own `--sign-with` and node belong to its reader.
  // It has done its part once the signature is in; what comes after is not this gateway's.
  [/^send\b/, async (argv) => {
    const signed = () => ready.g.count('POST /v1/transaction/intent-1/signature');
    const before = signed();
    const r = await certen(['--json', ...without(argv, '--rpc', '--sign-with', '--identity').filter((a) => !['--yes', '--json', '--wait', '--no-wait'].includes(a)), '--yes', '--no-wait'], { home: ready.home, apiUrl: ready.g.url });
    return signed() > before ? null : errorOf(r) ?? (argv.includes('--dry-run') ? null : 'nothing was signed');
  }],
  [/^quote\b/, async (argv) => errorOf(await certen(['--json', ...argv.filter((a) => a !== '--json')], { home: ready.home, apiUrl: ready.g.url }))],
  [/^(tx create|call|identity create|identity link-chain|kernel create|keys sign)\b/, (argv, given) => guide.reaches(argv.filter((a) => a !== '--json'), { passphrase: PASSPHRASE, given })],
];
/** Shell blocks whole; in the text only what opens an account or a payment in the old way, since a name in a sentence is no command to type. */
const typed = (md: string): Fence[] => [...fences(md),
  ...[...md.replace(/^\s*```[^]*?^\s*```/gm, (m) => m.replace(/[^\n]/g, '')).matchAll(/`(certen (?:identity link-chain|[^`]*--chains|tx create [^`]*--to |(?:quote|send) <amount>)[^`]*)`/g)].map((m) => ({ lang: 'bash', body: `${m[1]!.replace(/\s+/g, ' ')}\n`, line: 0, before: '' }))];

/** What is wrong with a page, and how much of it was used. A section or a paragraph that names the day of the change shows the old way as history. */
const faults = async (md: string) => {
  const wrong: string[] = [];
  let ran = 0;
  for (const f of typed(md)) {
    if (/2026-12-26/.test(f.before)) continue;
    const at = `\`\`\`${f.lang}\n${f.body}\`\`\`\n`;
    for (const pay of paymentsOf(at)) {
      if (f.section?.includes('LEGACY_INTAKE_CLOSED') && pay.body.execution !== 'kernel') continue;
      ran += 1;
      const r = await guide.pay(pay.body);
      if (r.status !== 201) wrong.push(`line ${f.line}: ${r.status} ${r.body.code}`);
      // The gateway takes any number of whole coins, so a sum in wei is seen by the rule of the MCP tools.
      try { assertLegAmounts(pay.body.intent); } catch (e) { wrong.push(`line ${f.line}: ${(e as Error).message}`); }
    }
    for (const body of identitiesOf(at)) { ran += 1; const r = await guide.open(body); if (r.status !== 202) wrong.push(`line ${f.line}: ${r.status} ${r.body.code}`); }
    for (const argv of commandsOf(f, { key: guide.publicKey(), url: guide.url }, '(?:setup|send|quote(?! --)|tx create|call|identity create|identity link-chain|kernel create|keys sign)\\b')) {
      if (argv.some((a) => /^(…|\.\.\.|\|)$|^\[|\]$/.test(a)) || argv.includes('--help')) continue;
      // Where nobody is at a terminal, the passphrase of an encrypted key is there only when the page has said how to give it.
      const given = !argv.some((a) => a === '--yes' || a === '--json') || f.body.includes('CERTEN_KEY_PASSPHRASE');
      ran += 1;
      const r = await ways.find(([w]) => w.test(argv.join(' ')))![1](argv, given);
      if (r) wrong.push(`line ${f.line}: certen ${argv.join(' ')}: ${r}`);
    }
  }
  // A payment takes about half an hour for each proof, one after the other.
  for (const [all, n, unit] of md.matchAll(/--expires-in (\d+)([smhd])\b/g)) if (Number(n) * { s: 1, m: 60, h: 3600, d: 86400 }[unit as 's' | 'm' | 'h' | 'd'] < 7200) wrong.push(`too short for two proofs: ${all}`);
  for (const p of md.replace(/\r\n/g, '\n').split('\n\n')) if (!/2026-12-26/.test(p)) for (const o of OLD) if (o.test(p)) wrong.push(`the old way: ${o.exec(p)![0]}`);
  return { wrong, ran };
};

/** Git's bash on Windows: the `bash` of the system there is another machine (WSL). */
const BASH = process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git/bin/bash.exe') : 'bash';
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

describe('what else the pages give their reader', () => {
  it('where-am-i.sh names the kernel account of an identity, and whether it is deployed', async () => {
    const bin = join(newHome(), 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'certen'), `#!/usr/bin/env bash\nexec node '${CLI.replaceAll('\\', '/')}' "$@"\n`);
    chmodSync(join(bin, 'certen'), 0o755);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CERTEN_') && k.toUpperCase() !== 'PATH'));
    const out = await new Promise<string>((ok, no) => {
      execFile(BASH, [join(ROOT, 'skills/certen/scripts/where-am-i.sh')], { env: { ...env, PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: ready.home, USERPROFILE: ready.home, NO_PROXY: '127.0.0.1', CERTEN_API_URL: ready.g.url } },
        (e, stdout, stderr) => (e ? no(new Error(`${e.message}\n${stderr}`)) : ok(stdout)));
    });
    const at = JSON.parse(out).identities[0];
    expect(at, out).toBeDefined();
    expect(at.accounts).toEqual({ 84532: { address: FAKE.kernel, state: 'deployed' } });
  }, 120_000);

  it('the pages that name who approved say that no file has it yet', () => {
    const pages = ['README.md', 'llms.txt', 'packages/sdk/README.md', 'packages/cli/README.md', 'packages/mcp/README.md', 'packages/verify/README.md', 'skills/certen/SKILL.md', ...readdirSync(join(ROOT, 'docs/guides')).map((p) => `docs/guides/${p}`)];
    const text = pages.map((p) => [p, readFileSync(join(ROOT, p), 'utf8').replace(/\s+/g, ' ')] as const).filter(([, t]) => /--require authority|require: \['authority'\]/.test(t));
    expect(text.map(([p]) => p)).toContain('docs/guides/verify-a-proof.md');
    for (const [p, t] of text) { expect(t, p).toMatch(/[Nn]o file has (the part for )?it yet/); expect(t, p).not.toMatch(/Not every file has/); }
  });
});

describe('the first pages teach the kernel way', () => {
  it.each(PAGES.map((p) => [basename(p), p]))('%s', async (_n, p) => {
    const { wrong, ran } = await faults(readFileSync(p, 'utf8'));
    expect(wrong).toEqual([]);
    expect(ran, 'nothing was taken out of the page').toBeGreaterThan(0);
  }, 900_000);

  it.each([
    ['setup without control keys', '```bash\ncerten setup\n```\n', /KERNEL_CONTROL_KEYS_MISSING/],
    ['an identity with a linked chain', "```bash\ncurl -X POST \"$URL/v1/identity\" -d '{ \"name\": \"a\", \"public_key\": \"<64 hex>\", \"chains\": [\"base-sepolia\"] }'\n```\n", /422 LEGACY_INTAKE_CLOSED/],
    ['link-chain in a sentence', 'Then `certen identity link-chain <id> --chain base-sepolia` links it.\n', /LEGACY_INTAKE_CLOSED/],
    ['a transfer that does not say kernel', '```bash\ncerten tx create --to 0xRecipient --amount 0.0001 --sign-with dev\n```\n', /--execution kernel/],
    ['an estimate for an account that the gateway takes no payment from', 'First `certen quote <amount> <asset> --to <address> --execution abstract --json`.\n', /Allowed choices are kernel/],
    ['a sum in wei', "```bash\ncurl -X POST \"$URL/v1/transaction\" -d '{ \"identity_id\": \"<identity id>\", \"execution\": \"kernel\", \"signer_public_key\": \"<public key>\", \"intent\": { \"legs\": [{ \"chain\": \"base-sepolia\", \"toAddress\": \"0xRecipient\", \"amount\": \"100000000000000\" }] } }'\n```\n", /WHOLE units/],
    ['set-up without a terminal and without the passphrase', '```bash\ncerten setup --yes --json --control-sign-with owner-1 --control-key owner-2\n```\n', /PASSPHRASE_REQUIRED/],
    ['a kernel account without a terminal and without the passphrase', '```bash\ncerten kernel create <id> --chain base-sepolia --sign-with agent --control-sign-with owner-1 --control-key owner-2 --yes --json\n```\n', /PASSPHRASE_REQUIRED/],
    ['a window that ends before the proofs are made', 'Give `--expires-in 30m` with it.\n', /too short/],
    ['the time that validators took', 'It takes 26 minutes.\n', /the old way/],
  ])('a planted fault is seen: %s', async (_n, md, says) => {
    const { wrong } = await faults(md);
    expect(wrong.length, wrong.join('\n')).toBe(1);
    expect(wrong[0]).toMatch(says);
  }, 120_000);
});
