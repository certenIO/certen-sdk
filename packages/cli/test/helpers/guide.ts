import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { ADI, KERNEL, honestKernel } from '../../../sdk/test/helpers/honest-kernel.js';
import { gatewayEffectRefusal } from '../../../sdk/test/helpers/gateway-effect-rule.js';
import { World } from '../../../sdk/test/helpers/kernel-world.js';
import { certen, newHome, readKeyFile, type RunResult } from './run-cli.js';

/**
 * What a guide tells its reader to type, taken out of the guide itself: its commands and its JSON. The tests run them, so that a guide which no longer
 * fits the CLI or the gateway's rules goes red.
 */
export interface Fence { lang: string; body: string; line: number; before: string; section?: string }

/** The fenced blocks of a page, with the paragraph before each and the text of its section so far. */
export function fences(md: string): Fence[] {
  const out: Fence[] = [];
  let open: Fence | null = null;
  let before = '';
  let said = '';
  let section = '';
  for (const [i, raw] of md.replace(/\r\n/g, '\n').split('\n').entries()) {
    const mark = /^\s*(`{3,})\s*(\w*)\s*$/.exec(raw);
    if (open && mark && !mark[2]) { out.push(open); open = null; continue; }
    if (open) { open.body += `${raw}\n`; continue; }
    if (mark) { open = { lang: mark[2]!, body: '', line: i + 1, before, section }; before = ''; said = ''; continue; }
    section = /^#/.test(raw) ? raw : `${section}\n${raw}`;
    if (raw.trim()) { said = said ? `${said} ${raw.trim()}` : raw.trim(); before = said; } else said = '';
  }
  if (open) throw new Error(`the block that starts at line ${open.line} has no end`);
  return out;
}

const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const HASH = '7c'.repeat(32);
/** A public key that no test signs with: only a payment's hash is made with it. */
const PUBLIC_KEY = '11'.repeat(32);
const WORD = `0x${'01'.repeat(32)}`;
const TARGET = `0x${'11'.repeat(20)}`;

/** What stands for a placeholder where a command is run. One that is not known here throws: say what it means, or the command is not checked. */
function filled(name: string, key: string, url: string): string {
  if (/^(your |the )?(identity[ -]?id|id|uuid|intent[ -]id)$/i.test(name)) return ID;
  if (/hash/i.test(name)) return HASH;
  if (/public.key|key, 64 hex|^B's key$/i.test(name)) return key;
  if (/^chain$/i.test(name)) return 'base-sepolia';
  if (/^(owner|handle|name)$/i.test(name)) return 'probe';
  if (/node/i.test(name)) return `${url}/node`;
  if (/key/i.test(name)) return 'dev';
  if (/contract|kernel|emitter|target|recipient/i.test(name)) return TARGET;
  if (/^topic0$/i.test(name)) return HASH.replace(/^/, '0x');
  if (/^anchor/i.test(name)) return TARGET;
  if (/^amount$/i.test(name)) return '0.0001';
  if (/^asset$/i.test(name)) return 'ETH';
  if (/^address$/i.test(name)) return TARGET;
  if (/^file$/i.test(name)) return 'evidence.json';
  if (/order|transfer/i.test(name)) return '01'.repeat(32);
  throw new Error(`nothing is known to stand for <${name}>`);
}

/**
 * The arguments of each `certen` command in a shell block, placeholders filled. With `at` (the key and the address of the gateway that they will run against)
 * a placeholder that is not known throws; without it any word stands for it, which is enough to see whether the CLI has such a command.
 * ``only`: the commands that begin with this (a pattern).
 */
export function commandsOf(f: Fence, at?: { key: string; url: string }, only = ''): string[][] {
  if (!['bash', 'sh', 'shell'].includes(f.lang)) return [];
  const text = f.body.replace(/\\\n/g, ' ').split('\n').filter((l) => new RegExp(`^certen ${only}`).test(l.trim())).join('\n')
    .replace(/<([^<>\n]+)>/g, (_m, n: string) => (at ? filled(n, at.key, at.url) : 'word'))
    .replace(/(--arg\s+)["']?0x(…|\.\.\.)["']?/g, `$1${WORD}`).replace(/0x(…|\.\.\.|[A-Z][A-Za-z]+)/g, TARGET);
  const out: string[][] = [];
  for (const line of text.split('\n')) {
    const words: string[] = [];
    let word: string | null = null;
    let quote = '';
    const done = (): void => { if (word !== null) words.push(word); word = null; };
    const ends = (): void => { done(); if (words[0] === 'certen') out.push(words.slice(1)); words.length = 0; };
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i]!;
      if (quote) { if (c === quote) quote = ''; else word = (word ?? '') + c; continue; }
      if (c === '"' || c === "'") { quote = c; word ??= ''; continue; }
      if (c === '#' && word === null) break;
      if (line.startsWith('&&', i)) { ends(); i += 1; continue; }
      if (/\s/.test(c)) { done(); continue; }
      word = (word ?? '') + c;
    }
    if (quote) throw new Error(`line ${f.line}: a quote is not closed: ${line}`);
    ends();
  }
  return out;
}

/** Why the CLI would not even take this command line, or null: an unknown command or option, one that is missing, a value that is missing. */
export function refusedByCli(program: Command, argv: string[]): string | null {
  let at = program;
  // A synopsis (`certen gas [--wait]`, `certen call … --wait`, `add-key | remove-key`) leaves things out on purpose: its options are looked at, not what it lacks.
  const whole = !argv.some((a) => /^(…|\.\.\.|\|)$|^\[|\]$/.test(a));
  let args = whole ? [...argv] : argv.slice(0, argv.includes('|') ? argv.indexOf('|') : undefined).filter((a) => !/^(…|\.\.\.)$/.test(a)).map((a) => a.replace(/^\[|\]$/g, ''));
  while (args[0]?.startsWith('--')) {
    const o = program.options.find((x) => x.long === args[0]);
    if (!o) return `certen has no option ${args[0]}`;
    args = args.slice(o.required ? 2 : 1);
  }
  while (args.length && at.commands.some((c) => c.name() === args[0] || c.aliases().includes(args[0]!))) {
    at = at.commands.find((c) => c.name() === args[0] || c.aliases().includes(args[0]!))!;
    args = args.slice(1);
  }
  const path: string[] = [];
  for (let c: Command | null = at; c?.parent; c = c.parent) path.unshift(c.name());
  if (at.commands.length && !args.includes('--help')) return `no such command: certen ${[...path, args[0] ?? ''].join(' ')}`;
  const options = [...at.options, ...program.options];
  const seen = new Set<string>();
  let words = 0;
  while (args.length) {
    const a = args.shift()!;
    if (a === '--help' || a === '-h') return null;
    if (!a.startsWith('-') || a === '-') { words += 1; continue; }
    const o = options.find((x) => x.long === a.split('=')[0] || x.short === a);
    if (!o) return `certen ${path.join(' ')} has no option ${a}`;
    seen.add(o.attributeName());
    if (o.required && !a.includes('=') && (args.length === 0 || args.shift()!.startsWith('--'))) return `certen ${path.join(' ')} ${a} needs a value`;
    if (o.variadic) while (args.length && !args[0]!.startsWith('-')) args.shift();
  }
  if (!whole) return null;
  const missing = at.options.find((o) => o.mandatory && !seen.has(o.attributeName()) && (o.defaultValue === undefined || (Array.isArray(o.defaultValue) && !o.defaultValue.length)));
  if (missing) return `certen ${path.join(' ')} needs ${missing.long}`;
  const wanted = at.registeredArguments;
  if (words < wanted.filter((w) => w.required).length) return `certen ${path.join(' ')} needs <${wanted[words]!.name()}>`;
  if (words > wanted.length && !wanted.at(-1)?.variadic) return `certen ${path.join(' ')} takes ${wanted.length} arguments, not ${words}`;
  return null;
}

/** The body of each `curl ... -d '{...}'` of a page that opens a payment, and how it is sent. */
export function paymentsOf(md: string): Array<{ line: number; json: boolean; body: any }> {
  const out: Array<{ line: number; json: boolean; body: any }> = [];
  for (const f of fences(md)) {
    for (const m of f.body.matchAll(/curl [^]*?\/v1\/transaction(?=[\s"'])([^]*?)-d '([^]*?)'\s*(?:\n|$)/g)) {
      out.push({ line: f.line, json: /content-type:\s*application\/json/i.test(m[0]), body: JSON.parse(m[2]!.replace(/<keccak256\((?:\\")?([^)]*\))(?:\\")?\)>/g, HASH.replace(/^/, '0x')).replace(/0x<\w+>/g, WORD).replace(/<your kernel account>/g, KERNEL).replace(/<contract>|0xRecipient|0xYourContract/g, TARGET).replace(/<[^<>]*public key[^<>]*>/g, PUBLIC_KEY).replace(/<[^<>]*id[^<>]*>/g, ID)) });
    }
  }
  return out;
}

/** The same for `curl ... /v1/identity -d '{...}'`, which makes an identity. */
export function identitiesOf(md: string): any[] {
  return fences(md).flatMap((f) => [...f.body.matchAll(/curl [^]*?\/v1\/identity(?=[\s"'])[^]*?-d '([^]*?)'\s*(?:\n|$)/g)].map((m) => JSON.parse(m[1]!)));
}

/** The gateway as far as a payment needs it, with its own rules; everything else ends in STAND_IN_STOP, which is where a network would have been asked. */
export async function guideGateway() {
  const asked: string[] = [];
  let last: unknown = null;
  let publicKey = '';
  // A request that the stand-in cannot read is answered, or the one who asked would wait for ever.
  const s = http.createServer((q, r) => void answer(q, r).catch((e: unknown) => r.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e), code: 'STAND_IN_FAILED' }))));
  const answer = async (q: http.IncomingMessage, r: http.ServerResponse) => {
    let raw = '';
    for await (const c of q) raw += c;
    const path = q.url!.split('?')[0]!;
    asked.push(`${q.method} ${path}`);
    const send = (status: number, body: unknown) => void r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const kernel = { chain: 'base-sepolia', chain_id: 84532, account: `${ADI}/kernel`, control_account: `${ADI}/control`, address: KERNEL, kernel: KERNEL, state: 'deployed' };
    const identity = { id: ID, adi_url: ADI, book_url: `${ADI}/book`, key_page_url: `${ADI}/book/1`, status: 'active', can_sign: true, credit_balance: 500, chain_accounts: [], kernels: [kernel] };
    const old = { error: 'the format of before 2026-12-26', code: 'LEGACY_INTAKE_CLOSED' };
    if (path === '/v1/identity' && q.method === 'POST') return JSON.parse(raw).chains?.length ? send(422, old) : send(202, { identity, status_url: `/v1/identity/${ID}` });
    if (path === '/v1/identity') return send(200, { identities: [identity], pagination: { limit: 100, offset: 0, total: 1 } });
    if (path === `/v1/identity/${ID}` && q.method === 'PATCH') return JSON.parse(raw).link_chains?.length ? send(422, old) : send(200, identity);
    if (path === `/v1/identity/${ID}`) return send(200, identity);
    if (path === '/v1/chains') return send(200, { chains: [{ id: 'base-sepolia', chainId: 84532, family: 'evm', displayName: 'Base Sepolia', environment: 'testnet', explorer: 'https://x', status: 'live', contracts: {}, enabled: true, kernel: { partitions: ['bvn1'], required: true } }] });
    if (path.endsWith('/balance')) return send(200, { balance: '1', currency: 'USD', available_usd: '5', spendable_usd: '5', status: 'active' });
    if (path === '/v1/transaction' && q.method === 'POST') {
      const body = JSON.parse(raw);
      if (body.execution !== 'kernel') return send(422, old);
      const no = gatewayEffectRefusal(body.intent, KERNEL);
      if (no) return send(no.status, no.body);
      const a = await honestKernel(body, { publicKey: body.signer_public_key ?? publicKey });
      last = { ...a.body, intent_id: ID };
      return send(a.status, last);
    }
    if (path.endsWith('/signature')) return send(200, { status: 'submitted' });
    return send(501, { error: 'the stand-in gateway ends here', code: 'STAND_IN_STOP' });
  };
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const home = newHome();
  const run = (argv: string[]) => certen(argv, { home, apiUrl: url, env: { CERTEN_API_KEY: 'ck_test_fictional' }, timeoutMs: 60_000 });
  const keys = new Set<string>();
  const key = async (name: string, passphrase?: string) => {
    if (keys.has(name)) return;
    keys.add(name);
    const r = await (passphrase ? certen(['keys', 'generate', '--name', name], { home, env: { CERTEN_KEY_PASSPHRASE: passphrase } }) : run(['keys', 'generate', '--name', name, '--no-passphrase']));
    if (r.code !== 0) throw new Error(r.stderr);
    if (!publicKey) publicKey = publicKeyOf(name);
  };
  /** Against an Accumulate and a gateway that know no kernel account yet; it goes on to the question whether to sign. */
  const createKernel = async (argv: string[], env: Record<string, string>): Promise<RunResult> => {
    const world = new World({ publicKey: publicKeyOf(argv[argv.indexOf('--sign-with') + 1]!) });
    await world.start();
    try {
      const [id, chain] = [argv.indexOf(ID), argv.indexOf('--chain') + 1];
      return await certen(['--json', ...argv.with(id, 'i1').with(chain, 'base-sepolia'), '--no-register', '--accumulate-rpc', `${world.url}/acc`], { home, apiUrl: world.url, env: { CERTEN_API_KEY: 'ck_test_fictional', ...env } });
    } finally { world.stop(); }
  };
  /**
   * With `control` the control keys are made as `certen keys generate --name <key>` makes them for a person, encrypted with that passphrase; `given`: whether the one who
   * runs the command supplies it. Runs the command as far as it goes. Null when it came to where a network would be asked, or to the
   * question whether to sign; else how it was refused.
   */
  const reaches = async (argv: string[], control?: { passphrase: string; given: boolean }): Promise<string | null> => {
    if (argv[0] === 'keys' && argv[1] === 'generate') { await key(argv[argv.indexOf('--name') + 1]!); return null; }
    for (const [i, a] of argv.entries()) if (['--sign-with', '--control-sign-with', '--control-key', '--also-sign-with'].includes(a)) await key(argv[i + 1]!, a.startsWith('--control') ? control?.passphrase : undefined);
    if (argv.includes('@response.json')) {
      await key(argv[argv.indexOf('--name') + 1]!);
      if (!last) throw new Error('no payment came before the command that signs its answer');
      writeFileSync(join(home, 'response.json'), JSON.stringify(last));
    }
    const named = argv.indexOf('--public-key');
    if (named >= 0 && argv[named + 1] === publicKey && argv.includes('--sign-with')) argv = argv.with(named + 1, publicKeyOf(argv[argv.indexOf('--sign-with') + 1]!));
    if (argv[0] === 'kernel' && argv[1] === 'create') return refusal(await createKernel(argv, control?.given ? { CERTEN_KEY_PASSPHRASE: control.passphrase } : {}));
    const whole = argv.map((a) => a.replace(/acc:\/\/[a-z0-9-]+\.acme/g, ADI)).filter((a) => a !== '--wait' && a !== '--yes');
    if (['call', 'send'].includes(argv[0]!) || (argv[0] === 'tx' && argv[1] === 'create')) whole.push('--yes');
    return refusal(await run(['--json', ...whole]));
  };
  const publicKeyOf = (name: string): string => readKeyFile(home, name).publicKey as string;
  const refusal = (r: RunResult): string | null => {
    const e = (() => { try { return JSON.parse(r.stdout.trim().split('\n').at(-1)!).error; } catch { return null; } })();
    if (r.code === 0 || ['STAND_IN_STOP', 'CONFIRMATION_REQUIRED'].includes(e?.code)) return null;
    return `${e?.code ?? `exit ${r.code}`}: ${e?.message ?? r.stderr}`.slice(0, 400);
  };
  return { asked, url, home, reaches, key, publicKey: () => publicKey,
    pay: async (body: unknown) => { const r = await fetch(`${url}/v1/transaction`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; },
    open: async (body: unknown) => { const r = await fetch(`${url}/v1/identity`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; },
    file: (name: string, body: string) => writeFileSync(join(home, name), body),
    close: () => { s.closeAllConnections(); s.close(); } };
}
