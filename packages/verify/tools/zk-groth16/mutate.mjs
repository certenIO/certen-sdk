#!/usr/bin/env node
// Mutation testing of src/zk/groth16 (OV standard V11). Every operator, condition, number, text, call and list element of the code is changed, one at a
// time, and the cases of test/helpers/groth16-cases.ts have to notice. pins.ts is left out: tools/check-pins.mjs compares it with its sources byte for byte.
//   node tools/zk-groth16/mutate.mjs [--jobs 1] [--only <text>] [--out result.json]
// A mutant that nothing notices has to stand in equivalents.json with the reason why it changes no answer. Exit 1 for any other, and for a stale entry.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { deepStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { build, casesOf, read, root, sources } from './build.mjs';

const K = ts.SyntaxKind;
const SWAP = { [K.EqualsEqualsEqualsToken]: ['!=='], [K.ExclamationEqualsEqualsToken]: ['==='], [K.LessThanToken]: ['<=', '>='], [K.LessThanEqualsToken]: ['<', '>'],
  [K.GreaterThanToken]: ['>=', '<='], [K.GreaterThanEqualsToken]: ['>', '<'], [K.PlusToken]: ['-'], [K.MinusToken]: ['+'], [K.AsteriskToken]: ['+'], [K.SlashToken]: ['*'],
  [K.AmpersandAmpersandToken]: ['||'], [K.BarBarToken]: ['&&'], [K.LessThanLessThanToken]: ['>>'], [K.BarToken]: ['&'], [K.QuestionQuestionToken]: ['&&'],
  [K.PlusEqualsToken]: ['-='], [K.MinusEqualsToken]: ['+='] };
const CALLS = { every: 'some', some: 'every', subarray: null, reverse: null, negate: null };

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
    if (!ts.isThrowStatement(n)) ts.forEachChild(n, walk); // the words of a fault are no answer
  };
  walk(src);
  return out;
}

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);

if (args[0] === '--child') { // one mutant: compile it, and stop at the first case that notices
  const { file, text } = JSON.parse(readFileSync(args[2], 'utf8'));
  let name = 'the module does not load';
  try {
    const all = await casesOf(build(args[1], { [file]: text }));
    const last = /^bit in byte|as the contract$/; // the many that look alike
    for (const c of [...all.filter((x) => !last.test(x.name)), ...all.filter((x) => last.test(x.name))]) {
      name = c.name;
      deepStrictEqual(c.got(), c.want);
    }
  } catch {
    console.log('KILLED ' + name);
    process.exit(0);
  }
  console.log('SURVIVED');
  process.exit(0);
}

const equivalents = JSON.parse(readFileSync(new URL('equivalents.json', import.meta.url), 'utf8'));
const only = opt('--only', '');
const todo = sources.filter((f) => !f.endsWith('/pins.ts')).flatMap(mutants).filter((m) => `${m.file}:${m.line} ${m.what}`.includes(only));
{ // the code as it stands has to pass, or every mutant would count as killed. The files must not change while this runs
  const all = await casesOf(build('unchanged'));
  for (const c of all) deepStrictEqual(c.got(), c.want, c.name);
}
const results = [];
let next = 0;
async function worker(id) {
  build('mutant-' + id);
  while (next < todo.length) {
    const m = todo[next++];
    const spec = join(root, 'node_modules', '.zk-groth16', `mutant-${id}.json`);
    writeFileSync(spec, JSON.stringify(m));
    const said = await new Promise((done) => {
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', 'mutant-' + id, spec], { stdio: ['ignore', 'pipe', 'ignore'] });
      let buf = '';
      p.stdout.on('data', (d) => (buf += d));
      const timer = setTimeout(() => p.kill(), 240_000);
      p.on('close', () => { clearTimeout(timer); done(buf.trim() || 'KILLED no answer in four minutes'); });
    });
    const key = `${m.file.split('/').pop()} ${m.what} | ${m.near}`;
    const why = equivalents[key];
    const status = said === 'SURVIVED' ? (why ? 'equivalent' : 'SURVIVED') : why ? 'STALE' : 'killed';
    results.push({ file: m.file, line: m.line, what: m.what, status, by: said.replace(/^KILLED ?/, '') });
    console.log(`${status.padEnd(10)} ${m.file.split('/').pop()}:${m.line} ${m.what}   <- ${said}`);
  }
}
await Promise.all(Array.from({ length: Number(opt('--jobs', '1')) }, (_, i) => worker(i)));
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${results.length} mutants: ${count('killed')} killed, ${count('equivalent')} equivalent, ${count('SURVIVED')} survived, ${count('STALE')} stale`);
if (opt('--out', '')) writeFileSync(opt('--out', ''), JSON.stringify(results, null, 1));
process.exit(count('SURVIVED') + count('STALE') === 0 ? 0 : 1);
