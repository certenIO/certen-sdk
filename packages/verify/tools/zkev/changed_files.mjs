// Asks src/zk about every file that changed_files.py wrote, and compares the whole answer with that of the reference: verdict, reason, checks, facts,
// blocks, trust. Only the words of a detail, and what a reader is told in sentences, are left out.
//   node changed_files.mjs OUT.jsonl.gz
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { createGunzip } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { build, load } from '../zk-groth16/build.mjs';

const out = build('changed-' + process.pid);
const at = (f) => import(pathToFileURL(`${out}/${f}`).href);
const { verifyZkev } = await at('src/zk/run.js');
const { checkReleaseList } = await at('src/zk/release.js');
const { once } = await at('test/helpers/zkev-files.js');
const { judgeEnds } = await at('test/helpers/zkev-cases.js');
const list = checkReleaseList(load('test/fixtures/zk/release-lists/test-only-two-releases.json'));
const FIELDS = ['verdict', 'reason', 'evidenceHash', 'evidenceSize', 'intentProven', 'actionKey', 'outcome', 'effects', 'block', 'blocks', 'trust', 'notShown'];
const part = (r) => ({ ...Object.fromEntries(FIELDS.map((k) => [k, r[k]])), checks: r.checks.map((c) => `${c.id} ${c.verdict} ${c.reason}`) });
const count = {};
const reasons = {};
let differ = 0;
for await (const line of createInterface({ input: createReadStream(process.argv[2]).pipe(createGunzip()) })) {
  const x = JSON.parse(line);
  let [want, got] = [x.ends ? `${x.answer[0]} ${x.answer[1]}` : part(x.answer)];
  try {
    got = x.ends ? judgeEnds(x.ends).replace('refused refused', 'refused') : part(verifyZkev(Buffer.from(x.raw), list, { trustedBlocks: x.trusted.map(([chainId, hash]) => ({ chainId, hash })), prove: once }));
  } catch (e) {
    got = String(e);
  }
  count[x.part] = (count[x.part] ?? 0) + 1;
  const why = `${x.part} ${x.answer.reason ?? x.answer[1] ?? 'verified'}`;
  reasons[why] = (reasons[why] ?? 0) + 1;
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(got)), want) && differ++ < 5) console.log('DIFFERS', x.part, JSON.stringify(want), '\n   got', JSON.stringify(got));
}
console.log(count, differ, 'differ');
if (process.argv.includes('--reasons')) console.log(reasons);
process.exit(differ === 0 ? 0 : 1);
