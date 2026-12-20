// Line and branch coverage of src/zk/groth16 by the cases of test/helpers/groth16-cases.ts (OV standard V7: lines 95 %, branches 90 %). From packages/verify:
//   node --enable-source-maps --test --experimental-test-coverage --test-coverage-include='**/.zk-groth16/**/src/zk/**' --test-coverage-lines=95 --test-coverage-branches=90 tools/zk-groth16/coverage.test.mjs
import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { build, casesOf } from './build.mjs';

const all = await casesOf(build('coverage'));
test('every case', () => {
  for (const c of all) deepEqual(c.got(), c.want, c.name);
});
