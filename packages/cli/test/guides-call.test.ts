import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandsOf, fences, guideGateway } from './helpers/guide.js';

/** Every `certen call` that a page shows, typed in as it stands: the built CLI, against a gateway on 127.0.0.1 that has the real one's rule on effects. */
const PAGES = ['docs/guides/first-proof-in-three-commands.md', 'docs/guides/kernel-intents.md', 'packages/cli/README.md', 'skills/certen/SKILL.md', 'llms.txt'];
const read = (p: string) => readFileSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8');
/** In a shell block, or between backticks in the text; one that leaves something out (`…`) is no command to type. */
const calls = (md: string) => [
  ...fences(md).map((f) => (f.lang ? f : { ...f, lang: 'bash' })),
  ...[...md.replace(/^\s*```[^]*?^\s*```/gm, '').matchAll(/`(certen call [^`]*)`/g)].map((m) => ({ lang: 'bash', body: `${m[1]!.replace(/\s+/g, ' ')}\n`, line: 0, before: '' })),
];

describe('every certen call in the pages is taken', () => {
  let g: Awaited<ReturnType<typeof guideGateway>>;
  // The context that `certen setup` leaves behind: the pages leave out what comes from it.
  beforeAll(async () => {
    g = await guideGateway();
    await g.key('dev');
    for (const [what, name] of [['identity', '396f863c-879c-4046-8591-3f0405c5f6bd'], ['key', 'dev'], ['chain', 'base-sepolia']]) expect(await g.reaches(['use', what!, name!])).toBeNull();
  }, 120_000);
  afterAll(() => g.close());
  const refusals = async (md: string) => {
    const seen: string[] = [];
    let ran = 0;
    for (const f of calls(md)) {
      for (const argv of commandsOf(f, { key: g.publicKey(), url: g.url }, 'call')) {
        if (!argv.includes('--fn')) continue;
        ran += 1;
        const r = await g.reaches(argv);
        if (r) seen.push(`certen ${argv.join(' ')}: ${r}`);
      }
    }
    return { seen, ran };
  };
  it.each(PAGES)('%s', async (p) => {
    const { seen, ran } = await refusals(read(p));
    expect(seen).toEqual([]);
    expect(ran, 'no call was taken out of the page').toBeGreaterThan(0);
  }, 300_000);
  it('one that names no event is seen', async () => {
    const md = read('packages/cli/README.md').replaceAll(" --expect-event 'Confirmed(bytes32)'", '');
    const { seen, ran } = await refusals(md);
    expect([seen.length, ran > 0]).toEqual([ran, true]);
    expect(seen[0]).toContain('EFFECT_REQUIRED');
  }, 300_000);
});
