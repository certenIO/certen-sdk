// A node:test file, named .nodetest.mjs so that vitest's default discovery (*.test.*) does not collect it (T-3F); run it with
// `npm run test:zk-coverage` in packages/verify.
// Line and branch coverage of src/zk by the cases of test/helpers (OV standard V7: lines 95 %, branches 90 %). From packages/verify:
//   node --enable-source-maps --test --experimental-test-coverage --test-coverage-include='**/.zk-groth16/**/src/zk/**' --test-coverage-lines=95 --test-coverage-branches=90 tools/zk-groth16/coverage.nodetest.mjs
import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { build, casesOf, zkevCasesOf } from './build.mjs';

const out = build('coverage');
const all = await casesOf(out);
test('every case', () => {
  for (const c of all) deepEqual(c.got(), c.want, c.name);
});
const answered = new Map();
const { verifyBothStacks } = await import(new URL('../../node_modules/.zk-groth16/coverage/src/zk/groth16/index.js', import.meta.url).href);
const once = (a, b, programs) => {
  const k = [a.program, a.publicValues, a.proof, b.program, b.publicValues, b.proof, ...programs.flat()].map((x) => (x === null ? '-' : Buffer.from(x).toString('hex'))).join();
  return answered.get(k) ?? answered.set(k, verifyBothStacks(a, b, programs)).get(k);
};
const files = await zkevCasesOf(out, once);
test('every case of zkev/1', () => {
  for (const c of files) deepEqual(c.got(), c.want, c.name);
});
