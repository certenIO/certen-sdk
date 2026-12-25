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

/** Show what a change of control voids. The first yes was to the change itself; a payment that it takes away is news, so that is asked for again. */
export function askBeforeVoids(yes: boolean, prompter: Prompter) {
  return async ({ lines, payments }: { lines: string[]; payments: string[] | null }): Promise<boolean> => {
    hint(['', ...lines, ''].map((l) => `  ${l}`).join('\n'));
    return !payments?.length || confirmed(yes, { voids: lines }, 'Sign it all the same?', prompter);
  };
}

export function askBeforeKernelSign(yes: boolean, prompter: Prompter = commandPrompter()): BeforeKernelSign {
  return async (plan) => {
    hint(['', ...planLines(plan), ''].map((l) => `  ${l}`).join('\n'));
    if (!(await confirmed(yes, { plan }, 'Sign this?', prompter))) throw signingDeclined();
    return true;
  };
}
