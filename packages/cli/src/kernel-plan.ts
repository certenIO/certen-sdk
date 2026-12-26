import type { BeforeKernelSign, KernelSigningPlan } from '@certen.io/sdk';
import { signingDeclined } from './card.js';
import { CliError, EXIT } from './errors.js';
import { hint, isJsonMode } from './output.js';
import { commandPrompter, type Prompter } from './prompt.js';

/**
 * The step before a kernel command signs: what will be signed, by which keys, and who holds each account afterwards, as an Accumulate node of the person's
 * choosing says it. Shown on stderr, so `--json` keeps stdout for its one envelope. Then a yes: of the person at the terminal, or `--yes` in a script.
 */
const operation = (o: Record<string, unknown>): string => {
  const at = String(o.account_url ?? o.key_page_url ?? '');
  switch (o.type) {
    case 'create_key_book': return `create the key book ${o.book_url}, its first key ${o.public_key_hash}`;
    case 'create_data_account': return `create the data account ${at}, held by ${o.authority_url}`;
    case 'add_authority': return `add ${o.authority_url} as an authority of ${at}`;
    case 'remove_authority': return `remove ${o.authority_url} from the authorities of ${at}`;
    case 'write_data': return `write the first entry of ${at}`;
    case 'add_key': return `add the key ${o.public_key_hash}`;
    case 'remove_key': return `remove the key ${o.public_key_hash}`;
    case 'set_threshold': return `let ${o.threshold} keys have to sign`;
    default: return JSON.stringify(o);
  }
};

/** What a person must know before they open an account: nobody has a way in when its proofs can no longer be checked (kernel-spec, THREATS). */
export const NO_RECOVERY = 'A kernel account cannot be recovered; there is no administrator, and CERTEN has no way in. Nobody can move what it holds once none of its verifiers can check a proof any more: when their light clients have closed (21 days without an update), or after an update of Accumulate that none of them reads. If too many control keys are lost, the verifiers can never be changed: move the funds to a new account while payments still run. If too many payment keys are lost, nobody can pay from it. On a Midnight network the account has attestors in the place of verifiers: nobody can move what it holds when too few of them sign.';

export function planLines(p: KernelSigningPlan): string[] {
  const out = [`This will be signed for ${p.identity} (read from the Accumulate node ${p.node}):`];
  p.steps.forEach((s, i) => {
    out.push(`  ${i + 1}. ${s.operations.map((o) => operation(o as Record<string, unknown>)).join('; ')}`, s.signedBy.length > 0 ? `     signed by ${s.signedBy.join(' and ')}` : '     nothing more to sign here');
    if (s.pending) out.push(`     on Accumulate already, in transaction ${s.pending}: no second one is made`);
    if (s.waitsFor?.length) out.push(`     runs only after the holders of ${s.waitsFor.join(', ')} have signed it too`);
  });
  if (p.registers?.length) out.push(`  ${p.steps.length + 1}. that your organization pays for the account on ${p.registers.join(', ')}`);
  if (p.pending) out.push(`  It is on Accumulate already, in transaction ${p.pending}, and waits: that one is signed, and no second one is made.`);
  if (p.keys.length > 0) out.push('With these keys:', ...p.keys.map((k) => `  ${k.page}: ${k.publicKeys.join(', ')}`));
  out.push('Who holds each account afterwards:');
  for (const a of p.accounts) {
    out.push(`  ${a.url}`);
    for (const h of a.holders) {
      out.push(`    ${h.book}${h.direct ? '' : ' (through a delegate)'}`);
      for (const g of h.pages) out.push(`      page ${g.url.slice(g.url.lastIndexOf('/') + 1)}, ${g.need} of ${g.keyHashes.length + g.delegates.length} must sign: ${[...g.keyHashes.map((k) => `key hash ${k}`), ...g.delegates].join(', ')}`);
    }
  }
  if (p.sponsorKeysFrom) out.push(`None of these keys is one of CERTEN's sponsor, by the list that ${p.sponsorKeysFrom === 'gateway' ? 'the gateway gives' : 'you gave'}.`);
  if (p.registers?.length || p.steps.some((s) => s.operations.some((o) => (o as { type?: string }).type === 'create_data_account'))) out.push(NO_RECOVERY);
  if (p.waitsFor?.length && !p.steps.some((s) => s.waitsFor?.length)) out.push(`It runs only after the holders of ${p.waitsFor.join(', ')} have signed it too.`);
  return out;
}

/** Without a person and without `--yes` nothing is signed: the plan comes back with the refusal, for a script to compare. */
export function confirmed(yes: boolean, details: Record<string, unknown>, question: string, prompter: Prompter): Promise<boolean> {
  if (yes) return Promise.resolve(true);
  if (isJsonMode() || !prompter.interactive) {
    throw new CliError('Nothing was signed: what would be signed is shown above and in the details. Look at it, then run the same command with --yes.', 'CONFIRMATION_REQUIRED', EXIT.USAGE, false, details);
  }
  return prompter.confirm(question, false);
}

export const ACCEPT_VOIDS_OPTION = ['--accept-unlisted-voids', 'Sign a change of who controls a kernel account although CERTEN did not say which payments it takes away: you have looked yourself'] as const;

/**
 * Show what a change of control voids. The first yes was to the change itself; a payment that it takes away is news, so that is asked for again, and so is a change of which CERTEN
 * did not say what it takes away: only a list that is there and empty needs no second yes, and none counts as the first where nothing was asked before (`first`). `--yes` was given before anybody could know, so it does not answer for a list that is missing.
 */
export function askBeforeVoids(yes: boolean, prompter: Prompter, acceptUnlisted = false, first = false) {
  return async ({ lines, payments }: { lines: string[]; payments: string[] | null }): Promise<boolean> => {
    hint(['', ...lines, ''].map((l) => `  ${l}`).join('\n'));
    if ((payments?.length === 0 && !first) || (payments === null && acceptUnlisted)) return true;
    if (payments === null && yes) {
      throw new CliError(
        'Nothing was signed: CERTEN did not say which payments of this account the change takes away, and --yes does not answer for that. Look which payments are open, then run it again with --accept-unlisted-voids.',
        'KERNEL_VOIDS_UNKNOWN', EXIT.USAGE, false, { voids: lines },
      );
    }
    return confirmed(yes, { voids: lines }, first ? 'This changes who controls a kernel account, and CERTEN signs it now. Go on?' : 'Sign it all the same?', prompter);
  };
}

export function askBeforeKernelSign(yes: boolean, prompter: Prompter = commandPrompter()): BeforeKernelSign {
  return async (plan) => {
    hint(['', ...planLines(plan), ''].map((l) => `  ${l}`).join('\n'));
    if (!(await confirmed(yes, { plan }, 'Sign this?', prompter))) throw signingDeclined();
    return true;
  };
}
