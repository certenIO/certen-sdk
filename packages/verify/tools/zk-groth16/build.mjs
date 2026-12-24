// Compiles src/zk and the shared cases, file by file, for the tools of this folder. The output goes below node_modules/.zk-groth16, which git ignores,
// and where an import of noble finds the same copy as the package does.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CASES = 'test/helpers/groth16-cases.ts';
const ZKEV = 'test/helpers/zkev-cases.ts';
const BESIDE = ['src/s6/rlp.ts', CASES, ZKEV, 'test/helpers/zkev-byte-cases.ts', 'test/helpers/zkev-run-cases.ts', 'test/helpers/zkev-history-cases.ts', 'test/helpers/zkev-files.ts', 'test/helpers/derivation-cases.ts'];
const DOOR = 'test/helpers/zkev-door-cases.ts';
const all = (folder) => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => folder + '/' + f.replaceAll('\\', '/'));
export const sources = readdirSync(join(root, 'src/zk'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => 'src/zk/' + f.replaceAll('\\', '/'));
export const read = (f) => readFileSync(join(root, f), 'utf8');

/** The text of each compiled file. A run hands it to its workers, so that nobody has to keep his hands off the sources meanwhile. */
export const compiled = {};
const compile = (f, text) => ts.transpileModule(text, { fileName: join(root, f), compilerOptions: { target: 'ES2022', module: 'ESNext', inlineSourceMap: true, inlineSources: true } }).outputText;
/** texts: other text for some files. door: with the finality modules too. Returns the folder. */
export function build(name, texts = {}, door = false) {
  const out = join(root, 'node_modules', '.zk-groth16', name);
  for (const f of new Set([...sources, ...BESIDE, ...(door ? [...all('src'), DOOR] : [])])) {
    const to = join(out, f.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, f in texts ? compile(f, texts[f]) : (compiled[f] ??= compile(f, read(f))));
  }
  return out;
}
export const load = (p) => JSON.parse(read(p));
export async function api(out) {
  return import(pathToFileURL(join(out, 'src/zk/groth16/index.js')).href);
}
export async function casesOf(out) {
  const { cases } = await import(pathToFileURL(join(out, CASES.replace(/\.ts$/, '.js'))).href);
  return cases(await api(out), load);
}
/** The cases of the rest of src/zk. prove: the check of both proofs. */
export async function zkevCasesOf(out, prove, kept) {
  const { cases } = await import(pathToFileURL(join(out, ZKEV.replace(/\.ts$/, '.js'))).href);
  return cases(read, prove, kept);
}
/** The cases of the public function and of what it says to the finality modules. */
export async function doorCasesOf(out, prove, kept) {
  const { doorCases } = await import(pathToFileURL(join(out, DOOR.replace(/\.ts$/, '.js'))).href);
  return doorCases(read, (p) => readFileSync(join(root, p)), prove, kept);
}
