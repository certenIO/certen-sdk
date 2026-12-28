import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { certen, envelope, newHome } from './helpers/run-cli.js';

/**
 * Every command but one (NOT_PROVEN) has a test in which the built program does what it says and exits 0. This is where that is looked up: the commands come from
 * `certen --help --json`, so a new one is red here until its test is written and named below, and one that is gone has to leave the table.
 *
 * The file has to contain the command as it is typed, in one string or as a list of arguments. That cannot show that the run succeeds. For the first
 * table every exit code of a run of the whole suite was written down, and each line is a file in which its command had ended in 0; whoever adds a line
 * makes sure of the same.
 */
const PROVEN_IN: Record<string, string> = {
  login: 'signup.test.ts',
  signup: 'signup.test.ts',
  setup: 'setup.test.ts',
  init: 'measure-onboarding.test.ts',
  gas: 'gas-drip.test.ts',
  context: 'context-commands.test.ts',
  'use identity': 'context-commands.test.ts',
  'use key': 'context-commands.test.ts',
  'use chain': 'context-commands.test.ts',
  'use gateway': 'context-commands.test.ts',
  'use profile': 'context-commands.test.ts',
  'use allow-mainnet-default': 'context-commands.test.ts',
  chains: 'measure-onboarding.test.ts',
  'auth login': 'command-success.test.ts',
  'auth revoke-token': 'command-success.test.ts',
  'auth logout': 'command-success.test.ts',
  'auth status': 'conformance.test.ts',
  'keys generate': 'command-success.test.ts',
  'keys list': 'key-unlock-commands.test.ts',
  'keys show': 'measure-onboarding.test.ts',
  'keys sign': 'command-success-signing.test.ts',
  'keys verify': 'keystore-errors.test.ts',
  'keys unlock': 'command-success.test.ts',
  'keys lock': 'key-unlock-commands.test.ts',
  'keys delete': 'command-success.test.ts',
  'keys path': 'command-success.test.ts',
  doctor: 'doctor-context.test.ts',
  status: 'status.test.ts',
  whoami: 'measure-onboarding.test.ts',
  'identity create': 'identity-wait.test.ts',
  'identity list': 'measure-onboarding.test.ts',
  'identity get': 'context-wiring.test.ts',
  'identity readiness': 'identity-readiness.test.ts',
  'identity retire': 'context-wiring.test.ts',
  'identity link-chain': 'context-wiring.test.ts',
  'identity mnemonic': 'phase6-gaps.test.ts',
  'tx create': 'context-wiring.test.ts',
  'tx sign': 'signing.test.ts',
  'tx inspect': 'signing.test.ts',
  'tx status': 'measure-onboarding.test.ts',
  'tx list': 'command-success.test.ts',
  send: 'send.test.ts',
  call: 'context-wiring.test.ts',
  receipt: 'receipt-command.test.ts',
  watch: 'kernel-receipt.test.ts',
  'proof get': 'measure-onboarding.test.ts',
  'proof bundle': 'proof.test.ts',
  'proof custody': 'command-success.test.ts',
  'proof share': 'proof-payment.test.ts',
  'proof open': 'proof.test.ts',
  'proof shares list': 'command-success.test.ts',
  'proof shares revoke': 'proof.test.ts',
  'proof verify': 'proof-payment.test.ts',
  'pending list': 'context-wiring.test.ts',
  'pending sign': 'command-success-signing.test.ts',
  'pending submit': 'command-success-signing.test.ts',
  'governance add-key': 'context-wiring.test.ts',
  'governance remove-key': 'command-success-signing.test.ts',
  'governance set-threshold': 'command-success-signing.test.ts',
  'governance add-authority': 'context-wiring.test.ts',
  'governance remove-authority': 'command-success-signing.test.ts',
  'governance add-delegate': 'command-success-signing.test.ts',
  'governance inspect': 'command-success-signing.test.ts',
  'governance sign': 'command-success-signing.test.ts',
  'agent enroll-status': 'command-success-signing.test.ts',
  'agent add-authority': 'command-success-signing.test.ts',
  'agent register': 'command-success-signing.test.ts',
  'agent issue-grant': 'command-success-signing.test.ts',
  'agent officer-sign': 'command-success-signing.test.ts',
  'agent revocation': 'command-success-signing.test.ts',
  'agent issue-mandate': 'command-success-signing.test.ts',
  'agent revoke': 'command-success-signing.test.ts',
  'agent disable-book': 'command-success-signing.test.ts',
  'agent cancel': 'command-success-signing.test.ts',
  'agent replace': 'command-success-signing.test.ts',
  portfolio: 'context-wiring.test.ts',
  balance: 'address-balance.test.ts',
  pricing: 'billing.test.ts',
  quote: 'phase6-gaps.test.ts',
  ledger: 'billing.test.ts',
  'receipts list': 'command-success.test.ts',
  'receipts get': 'billing.test.ts',
  verify: 'billing.test.ts',
  'payers list': 'billing.test.ts',
  'payers add': 'billing.test.ts',
  fund: 'billing.test.ts',
  'credits topup': 'credits-topup.test.ts',
  'admin api-keys list': 'command-success.test.ts',
  'admin api-keys create': 'scopes.test.ts',
  'admin api-keys rotate': 'command-success.test.ts',
  'admin api-keys revoke': 'command-success.test.ts',
  'admin audit-log': 'command-success.test.ts',
  'admin usage': 'command-success.test.ts',
  scopes: 'scopes.test.ts',
  'webhooks list': 'webhooks-deliveries.test.ts',
  'webhooks add': 'command-success.test.ts',
  'webhooks remove': 'command-success.test.ts',
  'webhooks verify': 'command-success.test.ts',
  'webhooks rotate-secret': 'command-success.test.ts',
  'webhooks deliveries': 'webhooks-deliveries.test.ts',
  'webhooks redeliver': 'command-success.test.ts',
  'webhooks sign': 'webhooks-signing.test.ts',
  'webhooks check-signature': 'webhooks-signing.test.ts',
  'webhooks check-delivery': 'webhooks-signing.test.ts',
  'oauth-clients list': 'phase6-gaps.test.ts',
  'oauth-clients create': 'phase6-gaps.test.ts',
  'oauth-clients rotate-secret': 'phase6-gaps.test.ts',
  'oauth-clients remove': 'phase6-gaps.test.ts',
  'orgs invite': 'command-success.test.ts',
  'orgs list': 'command-success.test.ts',
  'orgs revoke': 'command-success.test.ts',
  errors: 'phase6-gaps.test.ts',
  'kernel accounts': 'command-success.test.ts',
  'kernel stop': 'command-success.test.ts',
  'kernel create': 'kernel.test.ts',
  'kernel separate-control': 'kernel.test.ts',
  'kernel own-authority': 'kernel.test.ts',
  'kernel register': 'kernel.test.ts',
  'kernel build': 'kernel.test.ts',
  'kernel fleet': 'kernel-fleet.test.ts',
  'kernel next': 'kernel.test.ts',
  'kernel send': 'kernel.test.ts',
  'kernel review': 'kernel.test.ts',
};

/**
 * The one command that no test has seen succeed. It is refused, pending or unusable in proof-verify-identity.test.ts, never VERIFIED: that takes a proof
 * document with the finality evidence of a settlement and its contract-identity member, and the outcome evidence of the same settlement. The repository has
 * the last two for Sepolia block 11980020 (identity vector VS8-184.verified) and not the first; without it the answer is
 * `REFUSED: contract_identity_context_incomplete{missing=["s7"]}`, exit 40. The line goes when that evidence is recorded; no other may be added.
 */
const NOT_PROVEN = ['proof verify-identity'];

interface Entry { path: string; commands: Entry[] }
const leaves = (entry: Entry): string[] => (entry.commands.length > 0 ? entry.commands.flatMap(leaves) : [entry.path.replace(/^certen /, '')]);
/** What a test file runs, as words: `['keys', 'path']` and `keys path` read the same. */
const words = (source: string): string => ` ${source.replace(/['"`,[\]\s]+/g, ' ')} `;
/** The commands without a line in `table`, the lines without a command, and the lines whose file does not run the command. */
function gaps(commands: string[], table: Record<string, string>, fileText: (file: string) => string): string[] {
  return [
    ...commands.filter((c) => !Object.hasOwn(table, c)).map((c) => `${c}: no test in which it succeeds is named in command-coverage.test.ts`),
    ...Object.keys(table).filter((c) => !commands.includes(c)).map((c) => `${c}: is not a command of certen`),
    ...Object.entries(table).filter(([c, file]) => !words(fileText(file)).includes(` ${c} `)).map(([c, file]) => `${c}: ${file} does not run it`),
  ];
}

const here = new URL('./', import.meta.url);
const files = new Set(readdirSync(here));
const read = (file: string): string => (files.has(file) ? readFileSync(new URL(file, here), 'utf8') : '');

describe('every command but the one that is named has a test in which it succeeds', () => {
  it('certen --help --json and the table name the same commands, and each file runs its own', async () => {
    const r = await certen(['--help', '--json'], { home: newHome() });
    expect(r.code, r.stderr).toBe(0);
    const commands = leaves(envelope(r).data as unknown as Entry);
    expect(commands.length).toBeGreaterThan(100);
    expect(NOT_PROVEN.filter((c) => !commands.includes(c) || Object.hasOwn(PROVEN_IN, c))).toEqual([]);
    expect(NOT_PROVEN).toHaveLength(1);
    expect(gaps(commands.filter((c) => !NOT_PROVEN.includes(c)), PROVEN_IN, read)).toEqual([]);
  });

  it('is red for a new command, for one that is gone, and for a file that does not run it', () => {
    const text = (file: string) => (file === 'a.test.ts' ? "certen(['keys', 'path'])" : '');
    expect(gaps(['keys path'], { 'keys path': 'a.test.ts' }, text)).toEqual([]);
    expect(gaps(['keys path', 'keys new'], { 'keys path': 'a.test.ts' }, text)).toEqual(['keys new: no test in which it succeeds is named in command-coverage.test.ts']);
    expect(gaps([], { 'keys path': 'a.test.ts' }, text)).toEqual(['keys path: is not a command of certen']);
    expect(gaps(['keys path'], { 'keys path': 'gone.test.ts' }, text)).toEqual(['keys path: gone.test.ts does not run it']);
  });
});
