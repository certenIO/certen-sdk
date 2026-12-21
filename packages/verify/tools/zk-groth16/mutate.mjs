#!/usr/bin/env node
// Mutation testing of src/zk (OV standard V11): of groth16 with test/helpers/groth16-cases.ts, with --part zkev of the rest with zkev-cases.ts, or with --part door of finality.ts and index.ts with zkev-door-cases.ts. Every operator, condition, number, text, call and list element of the code is changed, one at a
// time (of && and || each side is also taken out), and the cases have to notice. pins.ts is left out: tools/check-pins.mjs compares it with its sources byte for byte.
//   node tools/zk-groth16/mutate.mjs [--part zkev|door] [--jobs 1] [--only <text>] [--out result.json] [--since result.json]   since: not again what was killed there
// A mutant that nothing notices has to stand in equivalents.json with the reason why it changes no answer. Exit 1 for any other, and for a stale entry.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deepStrictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import ts from 'typescript';
import { build, casesOf, compiled, doorCasesOf, read, root, sources, zkevCasesOf } from './build.mjs';

const K = ts.SyntaxKind;
const SWAP = { [K.EqualsEqualsEqualsToken]: ['!=='], [K.ExclamationEqualsEqualsToken]: ['==='], [K.LessThanToken]: ['<=', '>='], [K.LessThanEqualsToken]: ['<', '>'],
  [K.GreaterThanToken]: ['>=', '<='], [K.GreaterThanEqualsToken]: ['>', '<'], [K.PlusToken]: ['-'], [K.MinusToken]: ['+'], [K.AsteriskToken]: ['+'], [K.SlashToken]: ['*'],
  [K.AmpersandAmpersandToken]: ['||'], [K.BarBarToken]: ['&&'], [K.LessThanLessThanToken]: ['>>'], [K.BarToken]: ['&'], [K.QuestionQuestionToken]: ['&&'],
  [K.PlusEqualsToken]: ['-='], [K.MinusEqualsToken]: ['+='] };
const CALLS = { every: 'some', some: 'every', subarray: null, reverse: null, negate: null };
/** Which argument of a call is only words for people. */
const WORDS = { need: 2, form: 1, 'S.ok': 1, 'S.unverifiable': 2, included: 1, readHeader: 1, named: 1, kernelLog: 1,  ofChain: 2, Nodes: 1, bothProofs: 6,  CORE: 1, ADDITION: 1, SEGMENT: 1, ACCOUNT: 1, LIST: 1, shape: 1 };

function mutants(file) {
  const text = read(file);
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const out = [];
  const put = (n, to, what) => {
    const at = src.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    out.push({ file, line: at, near: text.split('\n')[at - 1].trim().slice(0, 60), what: `${what}: ${n.getText().slice(0, 60).replace(/\s+/g, ' ')} -> ${to || 'gone'}`, text: text.slice(0, n.getStart()) + to + text.slice(n.getEnd()) });
  };
  const walk = (n) => {
    if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isBinaryExpression(n)) for (const to of SWAP[n.operatorToken.kind] ?? []) put(n.operatorToken, to, 'operator in ' + n.getText().slice(0, 40).replace(/\s+/g, ' '));
    if (ts.isBinaryExpression(n) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(n.operatorToken.kind)) for (const side of [n.left, n.right]) put(n, `(${side.getText()})`, 'one side');
    if (ts.isConditionalExpression(n) || ts.isIfStatement(n)) for (const to of ['true', 'false']) put(n.condition ?? n.expression, to, 'condition');
    if (ts.isNumericLiteral(n)) for (const d of [1, -1]) put(n, `(${Number(n.text) + d})`, 'number');
    if (ts.isBigIntLiteral(n)) put(n, `${BigInt(n.text.slice(0, -1)) + 1n}n`, 'number');
    if (ts.isStringLiteral(n)) put(n, "'other'", 'text');
    if (ts.isPrefixUnaryExpression(n) && n.operator === K.ExclamationToken) put(n, n.operand.getText(), 'not');
    if (n.kind === K.TrueKeyword || n.kind === K.FalseKeyword) put(n, n.kind === K.TrueKeyword ? 'false' : 'true', 'truth');
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && Object.hasOwn(CALLS, n.expression.name.text)) {
      const to = CALLS[n.expression.name.text];
      if (to) put(n.expression.name, to, 'call'); else put(n, n.expression.expression.getText(), 'call');
    }
    if (ts.isExpressionStatement(n) || ts.isThrowStatement(n)) put(n, ';', 'statement');
    if (ts.isReturnStatement(n) && n.expression && !/^(null|true|false)$/.test(n.expression.getText())) put(n, 'return null;', 'return');
    if (ts.isArrayLiteralExpression(n)) for (const e of n.elements) put(e, '', 'element');
    if (ts.isCallExpression(n) && /^(concat|struct)$/.test(n.expression.getText())) for (const e of n.arguments.slice(1)) put(e, '...[]', 'argument');
    if (ts.isThrowStatement(n)) return; // the words of a fault are no answer
    const words = ts.isCallExpression(n) || ts.isNewExpression(n) ? WORDS[n.expression.getText()] : undefined;
    ts.forEachChild(n, (c) => {
      if (words === undefined || n.arguments.indexOf(c) !== words || ts.isConditionalExpression(c) || ts.isArrowFunction(c)) walk(c);
    });
  };
  walk(src);
  return out;
}

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);

const part = opt('--part', 'groth16');
const zkev = part !== 'groth16';
const AT_THE_DOOR = ['src/zk/finality.ts', 'src/zk/index.ts'];
/** The spoken list is compared with its source by a test, byte for byte. */
const partOf = (f) => (f.startsWith('src/zk/groth16/') ? 'groth16' : AT_THE_DOOR.includes(f) ? 'door' : f.endsWith('/release-list.ts') ? '' : 'zkev');
const ours = part === 'door' ? doorCasesOf : zkevCasesOf;
const digest = (a, b, programs) => {
  const h = createHash('sha256');
  for (const x of [a.program, a.publicValues, a.proof, b.program, b.publicValues, b.proof, ...programs.flat()]) h.update(x === null ? '-' : `${x.length} `).update(x ?? '');
  return h.digest('hex');
};
/** The pairings are the work of the other part. Here each real answer is worked out once, by the unchanged code. */
async function proving(out, known) {
  const { verifyBothStacks } = await import(pathToFileURL(join(out, 'src/zk/groth16/index.js')).href);
  return (a, b, programs) => (known[digest(a, b, programs)] ??= verifyBothStacks(a, b, programs));
}

const toFront = (front, name) => {
  if (front.includes(name)) front.splice(front.indexOf(name), 1);
  front.unshift(name);
  front.length = Math.min(front.length, 60);
};
// One worker judges many mutants, each in a folder of its own, since a module is loaded once for each path. It stops at the first case that notices, and
// asks the cases first that noticed the mutants before.
if (!isMainThread) {
  const { run, id, memo, front } = workerData;
  Object.assign(compiled, workerData.compiled);
  const kept = new Map();
  let n = 0;
  parentPort.on('message', async ({ file, text }) => {
    const name = `mutant-${run}-${id}-${n++}-${Date.now()}`;
    let said = 'KILLED the module does not load';
    try {
      const out = build(name, { [file]: text }, part === 'door');
      const all = zkev ? await ours(out, await proving(out, memo.proofs), kept) : await casesOf(out);
      const last = /^bit in byte|as the contract$/; // the many that look alike
      const byName = new Map(all.map((c) => [c.name, c]));
      const order = new Set([...front.map((x) => byName.get(x)).filter(Boolean), ...all.filter((x) => !last.test(x.name)), ...all]);
      for (const c of order) {
        said = 'KILLED ' + c.name;
        deepStrictEqual(c.got(), c.want);
      }
      said = 'SURVIVED';
    } catch {
      toFront(front, said.slice('KILLED '.length));
    }
    rmSync(join(root, 'node_modules', '.zk-groth16', name), { recursive: true, force: true });
    parentPort.postMessage(said);
  });
} else await main();

async function main() {
const equivalents = JSON.parse(readFileSync(new URL('equivalents.json', import.meta.url), 'utf8'));
const only = opt('--only', '');
const nameOf = (m) => `${m.file} ${m.what} | ${m.near}`;
const earlier = opt('--since', '') ? JSON.parse(readFileSync(opt('--since', ''), 'utf8')) : [];
const open = new Set(earlier.filter((r) => r.status !== 'killed').map(nameOf)); // two mutants can have one name
const before = earlier.filter((r) => r.status === 'killed' && !open.has(nameOf(r)));
const done = new Set(before.map(nameOf));
const todo = sources.filter((f) => partOf(f) === part && !f.endsWith('/pins.ts')).flatMap(mutants).filter((m) => `${m.file}:${m.line} ${m.what}`.includes(only) && !done.has(nameOf(m)));
if (args.includes('--list')) {
  console.log(JSON.stringify(todo.map(({ text: _, ...m }) => m)));
  process.exit(0);
}
const run = `${process.pid}`; // a folder for this run only: two runs at once must not write over each other
const memo = { proofs: {} };
{ // the code as it stands has to pass, or every mutant would count as killed. The sources may change while this runs
  const out = build('unchanged-' + run, {}, part === 'door');
  const all = zkev ? await ours(out, await proving(out, memo.proofs)) : await casesOf(out);
  for (const c of all) deepStrictEqual(c.got(), c.want, c.name);
  rmSync(out, { recursive: true, force: true });
}
const still = new Set(sources.flatMap(mutants).map(nameOf));
const results = before.filter((r) => still.has(nameOf(r)));
const front = [];
let next = 0;
async function worker(id) {
  let w = null;
  let used = 0;
  let answer = () => {};
  while (next < todo.length) {
    const m = todo[next++];
    if (w === null || used++ === 150) { // the modules of old mutants stay in memory
      await w?.terminate();
      w = new Worker(fileURLToPath(import.meta.url), { argv: args, workerData: { run, id, memo, front, compiled } });
      used = 1;
      w.on('message', (x) => answer(x)); // one set of listeners for the life of the worker
      for (const e of ['error', 'exit']) w.on(e, () => answer('KILLED the worker stopped'));
    }
    const said = await new Promise((done) => {
      const timer = setTimeout(() => answer('KILLED no answer in four minutes'), 240_000);
      const full = setInterval(() => process.memoryUsage().rss > 4e9 && answer('KILLED it takes more than 4 GB: the worker stopped'), 1000);
      answer = (x) => { clearTimeout(timer); clearInterval(full); done(x); };
      w.postMessage(m);
    });
    if (said.endsWith('in four minutes') || said.endsWith('worker stopped')) {
      await w.terminate();
      w = null;
    }
    if (said.startsWith('KILLED ')) toFront(front, said.slice('KILLED '.length));
    const short = zkev ? m.file.slice('src/zk/'.length) : m.file.split('/').pop();
    const key = `${short} ${m.what} | ${m.near}`;
    const why = equivalents[key];
    const status = said === 'SURVIVED' ? (why ? 'equivalent' : 'SURVIVED') : why ? 'STALE' : 'killed';
    results.push({ file: m.file, line: m.line, what: m.what, near: m.near, status, by: said.replace(/^KILLED ?/, '') });
    console.log(`${status.padEnd(10)} ${short}:${m.line} ${m.what}   <- ${said}`);
  }
  await w?.terminate();
}
await Promise.all(Array.from({ length: Number(opt('--jobs', '1')) }, (_, i) => worker(i)));
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${results.length} mutants: ${count('killed')} killed, ${count('equivalent')} equivalent, ${count('SURVIVED')} survived, ${count('STALE')} stale`);
if (opt('--out', '')) writeFileSync(opt('--out', ''), JSON.stringify(results, null, 1));
process.exit(count('SURVIVED') + count('STALE') === 0 ? 0 : 1);
}
