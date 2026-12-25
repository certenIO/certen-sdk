// Takes the states in which the gateway can leave a payment out of the gateway's own source, at one commit, for packages/sdk/test/gateway-states.test.ts.
//   node scripts/refresh-gateway-states.mjs <gateway checkout> <commit>
// Reads that checkout only. A place that is not found stops it: a list is never written shorter than the source has it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const [repo, commit] = process.argv.slice(2);
if (!repo || !commit) { console.error('usage: node scripts/refresh-gateway-states.mjs <gateway checkout> <commit>'); process.exit(2); }
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const source = {};
const read = (path) => { const text = git('show', `${commit}:${path}`); source[path] = createHash('sha256').update(text).digest('hex'); return text; };
const words = (path, text, find) => {
  const list = [...(find.exec(text)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  if (list.length === 0) throw new Error(`${path}: ${find} is not there`);
  return list;
};

const intents = 'src/services/kernel/intents.service.ts';
const kernel = read(intents);
const preflight = 'src/scripts/migrate-preflight.ts';
const settlement = 'src/services/billing/settlement.service.ts';
const out = {
  commit: git('rev-parse', commit).trim(),
  statuses: words(preflight, read(preflight), /table: 'gateway_intents',\s+column: 'status',\s+allowed: \[([^\]]*)\]/),
  kernel_statuses: words(intents, kernel, /interface KernelSummary \{\s+status: ([^;]*);/),
  kernel_leg_statuses: words(intents, kernel, /KERNEL_LEG_STATUSES = \[([^\]]*)\]/),
  kernel_phases: words(intents, kernel, /PHASES = \[([^\]]*)\]/),
  // The states with which a kernel payment gets its completed_at; `executed` gets it when no record on Accumulate will come (`final`).
  kernel_closed: [...words(intents, kernel, /'kernel_outcome' : null, s\.status === 'failed' \? code : null, why,\s+(s\.status === '[^\n]*?) \|\| final\]/), 'executed'],
  reason_codes: words(settlement, read(settlement).replace(/^ {2}([a-z_]+): '[a-z_]+',$/gm, "'$1'"), /REASON_TO_OUTCOME: [^=]*= \{([\s\S]*?)\n\};/),
  source,
};
writeFileSync(new URL('../packages/sdk/test/fixtures/gateway-states.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log(out);
